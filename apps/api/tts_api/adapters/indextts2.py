import os
from pathlib import Path
from typing import Callable, Protocol

from tts_api.adapters.base import TtsAdapter
from tts_api.adapters.indextts2_worker import get_indextts2_worker_client
from tts_api.audio import create_output_path, probe_audio_metadata
from tts_api.config import Settings, get_settings
from tts_api.model_layouts import resolve_indextts2_python
from tts_api.schemas import SpeechRequest, SpeechResult


class IndexTts2Worker(Protocol):
    def synthesize(self, request: SpeechRequest, output_path: Path, prompt_audio: str) -> Path:
        ...


class IndexTts2Adapter(TtsAdapter):
    def __init__(
        self,
        settings: Settings | None = None,
        python_executable: str | None = None,
        worker_client: IndexTts2Worker | None = None,
    ):
        self.settings = settings or get_settings()
        self.lazy_pack_root = self.settings.indextts2_root
        self.python_executable = python_executable or str(resolve_indextts2_python(self.lazy_pack_root))
        self.worker_client = worker_client
        self.on_inference_started: Callable[[], None] | None = None

    @property
    def python_dir(self) -> Path:
        exe = resolve_indextts2_python(self.lazy_pack_root)
        return exe.parent.parent if exe.parent.name.lower() in {"scripts", "bin"} else exe.parent

    @property
    def ffmpeg_dir(self) -> Path:
        return self.lazy_pack_root / "ffmpeg"

    @property
    def source_dir(self) -> Path:
        return self.lazy_pack_root / "Index-TTS"

    @property
    def model_dir(self) -> Path:
        return self.source_dir / "checkpoints"

    @property
    def default_prompt_audio(self) -> Path:
        return self.source_dir / "examples" / "voice_01.wav"

    @property
    def runner_script(self) -> Path:
        workspace_candidate = self.settings.workspace_root / "apps" / "api" / "tools" / "run_indextts2.py"
        if workspace_candidate.is_file():
            return workspace_candidate
        return Path(__file__).resolve().parents[2] / "tools" / "run_indextts2.py"

    def build_environment(self) -> dict[str, str]:
        environment = os.environ.copy()
        environment["HF_HOME"] = str(self.lazy_pack_root / "models")
        environment["XDG_CACHE_HOME"] = str(self.lazy_pack_root / "models")
        hf_cache = self.model_dir / "hf_cache"
        if hf_cache.is_dir():
            environment["HF_HUB_CACHE"] = str(hf_cache)
        environment["HF_ENDPOINT"] = "https://hf-mirror.com"
        environment["HF_HUB_OFFLINE"] = "1"
        environment["TRANSFORMERS_OFFLINE"] = "1"
        environment["PYTHONIOENCODING"] = "utf-8"
        prepend_paths = [
            str(self.python_dir / "Lib" / "site-packages" / "torch" / "lib"),
            str(self.python_dir),
            str(self.python_dir / "Scripts"),
            str(self.ffmpeg_dir),
        ]
        ffmpeg_parent = Path(self.settings.ffmpeg_path).parent
        if ffmpeg_parent.is_dir():
            prepend_paths.append(str(ffmpeg_parent))
        environment["PATH"] = os.pathsep.join(prepend_paths + [environment.get("PATH", "")])
        return environment

    def build_command(self, request: SpeechRequest) -> tuple[list[str], Path]:
        output_path = create_output_path(self.settings.output_dir, ".wav", request.input, first_sentence=True)
        prompt_audio = request.reference_audio or str(self.default_prompt_audio)
        command = [
            self.python_executable,
            str(self.runner_script),
            "--source-dir",
            str(self.source_dir),
            "--model-dir",
            str(self.model_dir),
            "--config",
            str(self.model_dir / "config.yaml"),
            "--text",
            request.input,
            "--prompt-audio",
            prompt_audio,
            "--output",
            str(output_path),
            "--max-text-tokens-per-segment",
            "120",
            "--temperature",
            str(request.temperature if request.temperature is not None else 0.8),
            "--top-p",
            str(request.top_p if request.top_p is not None else 0.8),
            "--top-k",
            str(request.top_k if request.top_k is not None else 30),
            "--num-beams",
            str(request.num_beams if request.num_beams is not None else 3),
            "--repetition-penalty",
            str(request.repetition_penalty if request.repetition_penalty is not None else 10.0),
            "--max-mel-tokens",
            str(request.max_mel_tokens if request.max_mel_tokens is not None else 1500),
            "--fp16",
        ]
        if request.emotion:
            command.extend(["--emotion-text", request.emotion])
        return command, output_path

    def synthesize(self, request: SpeechRequest) -> SpeechResult:
        _, output_path = self.build_command(request)
        prompt_audio = request.reference_audio or str(self.default_prompt_audio)
        worker_client = self.worker_client or get_indextts2_worker_client(self.settings)
        if callable(self.on_inference_started):
            try:
                worker_client.synthesize(
                    request,
                    output_path,
                    prompt_audio,
                    on_inference_started=self.on_inference_started,
                )
            except TypeError:
                self.on_inference_started()
                worker_client.synthesize(request, output_path, prompt_audio)
        else:
            worker_client.synthesize(request, output_path, prompt_audio)
        if not output_path.exists():
            raise RuntimeError("IndexTTS2 completed but did not create an output file.")
        sample_rate, duration_seconds = probe_audio_metadata(output_path, self.settings.ffmpeg_path)
        return SpeechResult(
            audio_url=f"/outputs/{output_path.name}",
            file_path=str(output_path),
            model=request.model,
            sample_rate=sample_rate,
            duration_seconds=duration_seconds,
        )
