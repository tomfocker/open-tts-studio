import argparse
from collections import OrderedDict
import json
import os
from pathlib import Path
import sys
import warnings

warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", category=UserWarning)

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

DEFAULT_SPEAKER_CACHE_CAPACITY = 8


def emit(message: dict) -> None:
    print(json.dumps(message, ensure_ascii=False), flush=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Persistent IndexTTS2 (2.0 / 2.5) JSONL worker.")
    parser.add_argument("--source-dir", required=True)
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--config", required=True)
    parser.add_argument("--max-text-tokens-per-segment", type=int, default=120)
    parser.add_argument("--fp16", action="store_true", default=False)
    parser.add_argument("--deepspeed", action="store_true", default=False)
    parser.add_argument("--cuda-kernel", action="store_true", default=False)
    return parser.parse_args()


def require_file(path: Path, label: str) -> None:
    if not path.exists():
        raise FileNotFoundError(f"{label} does not exist: {path}")


def enable_cuda_tf32() -> bool:
    """Enable TF32 matmul/cuDNN on NVIDIA GPUs while keeping cudnn.benchmark disabled.

    IndexTTS 2.5 runs s2mel (25-step diffusion) and BigVGAN in FP32; TF32 speeds up
    s2mel by ~1.5x on RTX 30/40/50 with zero VRAM overhead, whereas enabling
    ``cudnn.benchmark`` causes severe slowdowns and VRAM spikes on variable-length audio.
    """
    try:
        import torch
    except Exception:
        return False
    enabled = False
    backends = getattr(torch, "backends", None)
    cuda_backend = getattr(backends, "cuda", None)
    matmul = getattr(cuda_backend, "matmul", None)
    if matmul is not None and hasattr(matmul, "allow_tf32"):
        try:
            matmul.allow_tf32 = True
            enabled = True
        except Exception:
            pass
    cudnn = getattr(backends, "cudnn", None)
    if cudnn is not None:
        if hasattr(cudnn, "allow_tf32"):
            try:
                cudnn.allow_tf32 = True
                enabled = True
            except Exception:
                pass
        if hasattr(cudnn, "benchmark"):
            try:
                cudnn.benchmark = False
            except Exception:
                pass
    set_precision = getattr(torch, "set_float32_matmul_precision", None)
    if callable(set_precision):
        try:
            set_precision("high")
            enabled = True
        except Exception:
            pass
    return enabled


def configure_bigvgan_cuda_kernel() -> None:
    """Patch BigVGAN's upstream loader for the active Windows CUDA toolchain.

    IndexTTS2 lives outside the desktop package as a user-managed model asset.
    Keeping this small compatibility layer in the packaged worker makes fused
    BigVGAN reproducible without modifying the model checkout.  It compiles a
    cubin for the active GPU only, so Ada cards receive sm_89 rather than the
    upstream loader's fixed sm_70/sm_80 images.
    """
    import pathlib

    import torch
    from torch.utils import cpp_extension
    from indextts.s2mel.modules.bigvgan.alias_free_activation.cuda import load as upstream_loader

    def load_for_active_gpu():
        if not torch.cuda.is_available():
            raise RuntimeError("BigVGAN fused kernel requires an NVIDIA CUDA device.")
        major, minor = torch.cuda.get_device_capability()
        architecture = f"{major}{minor}"
        source_dir = pathlib.Path(upstream_loader.__file__).parent.resolve()
        build_dir = source_dir / "build"
        build_dir.mkdir(parents=True, exist_ok=True)
        return cpp_extension.load(
            name="anti_alias_activation_cuda",
            sources=[source_dir / "anti_alias_activation.cpp", source_dir / "anti_alias_activation_cuda.cu"],
            build_directory=build_dir,
            extra_cflags=["/O2" if os.name == "nt" else "-O3"],
            extra_cuda_cflags=[
                "-O3",
                "--use_fast_math",
                # CUDA 12.1 predates the installed VS 2022 compiler and STL
                # version checks.  The opt-outs are documented by both tools.
                "--allow-unsupported-compiler",
                "-D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH",
                "-U__CUDA_NO_HALF_OPERATORS__",
                "-U__CUDA_NO_HALF_CONVERSIONS__",
                "--expt-relaxed-constexpr",
                "--expt-extended-lambda",
                "-gencode",
                f"arch=compute_{architecture},code=sm_{architecture}",
            ],
            verbose=True,
        )

    upstream_loader.load = load_for_active_gpu


def normalize_v25_language(raw: str | None) -> str:
    if not raw:
        return "zh"
    lowered = raw.strip().lower().replace("_", "-")
    if lowered in {"", "auto", "default", "zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant", "chinese"}:
        return "zh"
    if lowered in {"yue", "cantonese", "zh-hk"}:
        return "yue"
    primary = lowered.split("-")[0]
    if primary in {"zh", "en", "ja", "es", "ar", "yue"}:
        return primary
    return "zh"


class SpeakerConditionCache:
    """Host-RAM LRU cache extending IndexTTS 2.x's single-slot speaker cache to multi-speaker workflows.

    Tensors are stored detached on CPU and moved back to the model device on restore so
    switching between multiple speakers (A -> B -> A) skips repeated w2v-bert, CAMPPlus,
    mel, and length-regulator extraction without increasing persistent GPU VRAM usage.
    """

    _CACHE_FIELDS = (
        "cache_spk_cond",
        "cache_s2mel_style",
        "cache_s2mel_prompt",
        "cache_mel",
    )

    def __init__(self, capacity: int = DEFAULT_SPEAKER_CACHE_CAPACITY):
        self.capacity = max(0, int(capacity))
        self._entries: OrderedDict[tuple[str, int, int], dict] = OrderedDict()
        self.hits = 0
        self.misses = 0

    @staticmethod
    def _file_key(path: Path) -> tuple[str, int, int]:
        stat = path.stat()
        return (str(path), int(stat.st_mtime_ns), int(stat.st_size))

    @classmethod
    def _supports_cache(cls, tts: object) -> bool:
        return all(hasattr(tts, field) for field in (*cls._CACHE_FIELDS, "cache_spk_audio_prompt"))

    @staticmethod
    def _to_cpu(value):
        if value is None:
            return None
        if hasattr(value, "detach") and hasattr(value, "cpu"):
            return value.detach().cpu()
        return value

    @staticmethod
    def _to_device(value, device):
        if value is None or device is None:
            return value
        if hasattr(value, "to"):
            return value.to(device)
        return value

    def restore(self, tts: object, prompt_audio: Path, *, has_separate_emotion_audio: bool) -> bool:
        if self.capacity <= 0 or not self._supports_cache(tts):
            return False
        key = self._file_key(prompt_audio)
        if getattr(tts, "cache_spk_audio_prompt", None) == str(prompt_audio) and getattr(tts, "cache_spk_cond", None) is not None:
            if key in self._entries:
                self._entries.move_to_end(key)
            self.hits += 1
            return True
        entry = self._entries.get(key)
        if entry is None:
            return False
        device = getattr(tts, "device", None)
        for field in self._CACHE_FIELDS:
            setattr(tts, field, self._to_device(entry[field], device))
        setattr(tts, "cache_spk_audio_prompt", str(prompt_audio))
        if not has_separate_emotion_audio and hasattr(tts, "cache_emo_cond") and hasattr(tts, "cache_emo_audio_prompt"):
            setattr(tts, "cache_emo_cond", getattr(tts, "cache_spk_cond"))
            setattr(tts, "cache_emo_audio_prompt", str(prompt_audio))
        self._entries.move_to_end(key)
        self.hits += 1
        return True

    def record(self, tts: object, prompt_audio: Path) -> None:
        if self.capacity <= 0 or not self._supports_cache(tts):
            return
        if getattr(tts, "cache_spk_audio_prompt", None) != str(prompt_audio):
            return
        if getattr(tts, "cache_spk_cond", None) is None:
            return
        key = self._file_key(prompt_audio)
        if key not in self._entries:
            self.misses += 1
        self._entries[key] = {field: self._to_cpu(getattr(tts, field)) for field in self._CACHE_FIELDS}
        self._entries.move_to_end(key)
        while len(self._entries) > self.capacity:
            self._entries.popitem(last=False)


def load_model(args: argparse.Namespace) -> tuple[object, str, bool]:
    source_dir = Path(args.source_dir).resolve()
    model_dir = Path(args.model_dir).resolve()
    config_path = Path(args.config).resolve()

    require_file(config_path, "IndexTTS2 config")
    is_v25 = (model_dir / "codec.pth").is_file() and (source_dir / "indextts" / "infer_v2_5.py").is_file()

    if is_v25:
        require_file(source_dir / "indextts" / "infer_v2_5.py", "IndexTTS2.5 source")
        for filename in [
            "codec.pth",
            "gpt.pth",
            "s2mel.pth",
            "wav2vec2bert_stats.pt",
            "multilingual_zh_ja_yue_char_del.tiktoken",
        ]:
            require_file(model_dir / filename, f"IndexTTS2.5 checkpoint {filename}")
    else:
        require_file(source_dir / "indextts" / "infer_v2.py", "IndexTTS2 source")
        for filename in ["bpe.model", "gpt.pth", "s2mel.pth", "wav2vec2bert_stats.pt"]:
            require_file(model_dir / filename, f"IndexTTS2 checkpoint {filename}")

    sys.path.insert(0, str(source_dir))
    sys.path.insert(0, str(source_dir / "indextts"))
    os.chdir(source_dir)

    tf32_enabled = enable_cuda_tf32()

    if args.cuda_kernel:
        configure_bigvgan_cuda_kernel()

    if is_v25:
        from indextts.infer_v2_5 import IndexTTS2

        use_qwen_emo = (model_dir / "qwen0.6bemo4-merge").is_dir()
        return (
            IndexTTS2(
                model_dir=str(model_dir),
                cfg_path=str(config_path),
                use_bf16=args.fp16,
                use_deepspeed=args.deepspeed,
                use_cuda_kernel=args.cuda_kernel,
                use_qwen_emo=use_qwen_emo,
            ),
            "2.5",
            tf32_enabled,
        )

    from indextts.infer_v2 import IndexTTS2

    return (
        IndexTTS2(
            model_dir=str(model_dir),
            cfg_path=str(config_path),
            use_fp16=args.fp16,
            use_deepspeed=args.deepspeed,
            use_cuda_kernel=args.cuda_kernel,
        ),
        "2.0",
        tf32_enabled,
    )


def synthesize(
    tts,
    request: dict,
    default_max_tokens: int,
    version: str = "2.0",
    speaker_cache: SpeakerConditionCache | None = None,
) -> Path:
    output_path = Path(request["output"]).resolve()
    prompt_audio = Path(request["prompt_audio"]).resolve()
    require_file(prompt_audio, "speaker reference audio")
    output_path.parent.mkdir(parents=True, exist_ok=True)

    has_separate_emotion_audio = bool(request.get("emotion_audio"))
    if speaker_cache is not None:
        speaker_cache.restore(tts, prompt_audio, has_separate_emotion_audio=has_separate_emotion_audio)

    def value_or_default(key: str, default):
        value = request.get(key)
        return default if value is None else value

    top_k = int(value_or_default("top_k", 30))
    common_kwargs = {
        "spk_audio_prompt": str(prompt_audio),
        "text": request["text"],
        "output_path": str(output_path),
        "emo_audio_prompt": request.get("emotion_audio"),
        "emo_alpha": float(request.get("emotion_alpha", 1.0)),
        "use_emo_text": bool(request.get("emotion_text")),
        "emo_text": request.get("emotion_text"),
        "use_random": bool(request.get("emotion_random", False)),
        "verbose": bool(request.get("verbose", False)),
        "max_text_tokens_per_segment": int(request.get("max_text_tokens_per_segment") or default_max_tokens),
        "temperature": float(value_or_default("temperature", 0.8)),
        "top_p": float(value_or_default("top_p", 0.8)),
        "top_k": top_k if top_k > 0 else None,
        "num_beams": int(value_or_default("num_beams", 3)),
        "repetition_penalty": float(value_or_default("repetition_penalty", 10.0)),
        "max_mel_tokens": int(value_or_default("max_mel_tokens", 1500)),
    }
    if version == "2.5":
        speed = float(value_or_default("speed", 1.0))
        duration_factor = max(0.5, min(2.0, round(1.0 / speed, 4))) if speed > 0 else 1.0
        common_kwargs["lang"] = normalize_v25_language(request.get("language"))
        common_kwargs["duration_factor"] = duration_factor

    tts.infer(**common_kwargs)
    if speaker_cache is not None:
        speaker_cache.record(tts, prompt_audio)
    return output_path


def main() -> int:
    args = parse_args()
    try:
        tts, version, tf32_enabled = load_model(args)
        speaker_cache = SpeakerConditionCache()
        emit(
            {
                "type": "ready",
                "version": version,
                "tf32": tf32_enabled,
                "cuda_kernel": bool(getattr(tts, "use_cuda_kernel", False)),
                "speaker_cache_capacity": speaker_cache.capacity,
            }
        )
        for line in sys.stdin:
            if not line.strip():
                continue
            request = json.loads(line)
            if request.get("type") == "shutdown":
                emit({"type": "shutdown"})
                return 0
            if request.get("type") != "synthesize":
                emit({"type": "error", "message": f"Unsupported worker command: {request.get('type')}"})
                continue
            output_path = synthesize(
                tts,
                request,
                args.max_text_tokens_per_segment,
                version=version,
                speaker_cache=speaker_cache,
            )
            emit({"type": "result", "output_path": str(output_path)})
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
