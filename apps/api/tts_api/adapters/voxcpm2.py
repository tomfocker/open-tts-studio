import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Callable

import httpx

from tts_api.adapters.base import TtsAdapter
from tts_api.adapters.local_http import LOCAL_HTTP_CLIENT
from tts_api.audio import create_output_path, probe_audio_metadata, read_wav_metadata
from tts_api.config import Settings, get_settings
from tts_api.model_layouts import VoxCpm2Layout, resolve_voxcpm2_layout
from tts_api.schemas import SpeechRequest, SpeechResult
from tts_api.voxcpm2_patch import ensure_voxcpm2_asr_detached, ensure_voxcpm2_windows_compile_safe


_DEFAULT_SERVICE_MANAGER = object()


class VoxCpm2ServiceManager:
    def __init__(
        self,
        settings: Settings | None = None,
        popen: Callable[..., subprocess.Popen] = subprocess.Popen,
        http_client=LOCAL_HTTP_CLIENT,
        startup_timeout_seconds: float = 600.0,
        timer_factory: Callable[[float, Callable[[], None]], threading.Timer] = threading.Timer,
        now_factory: Callable[[], float] = time.time,
        monotonic_factory: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.settings = settings or get_settings()
        self.popen = popen
        self.http_client = http_client
        self.startup_timeout_seconds = startup_timeout_seconds
        self.timer_factory = timer_factory
        self.now_factory = now_factory
        self.monotonic_factory = monotonic_factory
        self.sleep = sleep
        self.process: subprocess.Popen | None = None
        self._ready = False
        self.started_at: float | None = None
        self.last_used_at: float | None = None
        self.active_requests = 0
        self._idle_timer = None
        self._lock = threading.Lock()
        self._process_log_handle = None

    @property
    def api_base(self) -> str:
        return f"http://{self.settings.voxcpm2_api_host}:{self.settings.voxcpm2_api_port}"

    @property
    def layout(self) -> VoxCpm2Layout:
        return resolve_voxcpm2_layout(self.settings.voxcpm2_root)

    @property
    def managed_server_script(self) -> Path:
        workspace_candidate = self.settings.workspace_root / "apps" / "api" / "tools" / "voxcpm2_server.py"
        if workspace_candidate.is_file():
            return workspace_candidate
        return Path(__file__).resolve().parents[2] / "tools" / "voxcpm2_server.py"

    @property
    def python_executable(self) -> Path:
        layout = self.layout
        if layout.python_executable is not None:
            return layout.python_executable
        return self.settings.voxcpm2_root / "MWAI" / "python.exe"

    @property
    def api_script(self) -> Path:
        layout = self.layout
        if layout.mode == "managed":
            return self.managed_server_script
        return self.settings.voxcpm2_root / "api.py"

    @property
    def log_path(self) -> Path:
        return self.settings.task_log_dir.parent / "models" / "voxcpm2.log"

    def build_environment(self) -> dict[str, str]:
        environment = os.environ.copy()
        root = self.settings.voxcpm2_root
        layout = self.layout
        python_root = layout.python_root or (root / "MWAI")
        prepend_paths = [
            str(python_root / "Lib" / "site-packages" / "torch" / "lib"),
            str(python_root / "Scripts"),
            str(python_root / "ffmpeg" / "bin"),
        ]
        ffmpeg_parent = Path(self.settings.ffmpeg_path).parent
        if ffmpeg_parent.is_dir():
            prepend_paths.append(str(ffmpeg_parent))
        environment["PATH"] = os.pathsep.join(prepend_paths + [environment.get("PATH", "")])
        cache_root = root / ("weights" if layout.mode == "managed" else "models")
        environment["HF_HOME"] = str(cache_root)
        environment["TORCH_HOME"] = str(cache_root)
        environment["MODELSCOPE_CACHE"] = str(root)
        environment["HF_HUB_OFFLINE"] = "1"
        environment["TRANSFORMERS_OFFLINE"] = "1"
        environment["PYTHONIOENCODING"] = "utf-8"
        environment["OPEN_TTS_VOXCPM2_API_HOST"] = self.settings.voxcpm2_api_host
        environment["OPEN_TTS_VOXCPM2_API_PORT"] = str(self.settings.voxcpm2_api_port)
        if layout.mode == "managed" and layout.weights_dir is not None:
            environment["OPEN_TTS_VOXCPM2_MODEL_DIR"] = str(layout.weights_dir)
            # Persist TorchInductor & Triton compiled kernels alongside the managed model so
            # restarts stay fast and survive Windows Temp cleanup.
            cache_dir = root / ".cache"
            environment.setdefault("TORCHINDUCTOR_CACHE_DIR", str(cache_dir / "torchinductor"))
            environment.setdefault("TRITON_CACHE_DIR", str(cache_dir / "triton"))
        # Keep the ordinary Vox path on the same Windows-safe TorchInductor
        # launcher as the tested realtime worker. The upstream model still
        # owns its compile and warm-up sequence.
        if os.name == "nt":
            environment["TORCHINDUCTOR_USE_STATIC_CUDA_LAUNCHER"] = "0"
        return environment

    def is_healthy(self, timeout_seconds: float = 2.0) -> bool:
        try:
            response = self.http_client.get(f"{self.api_base}/health", timeout=timeout_seconds)
            response.raise_for_status()
            return True
        except Exception:
            return False

    def is_ready(self, timeout_seconds: float = 2.0) -> bool:
        """VoxCPM2 returns HTTP 200 before its background model preload finishes."""
        try:
            response = self.http_client.get(f"{self.api_base}/health", timeout=timeout_seconds)
            response.raise_for_status()
            payload = response.json()
            models_loaded = payload.get("models_loaded") if isinstance(payload, dict) else None
            ready = bool(isinstance(models_loaded, dict) and models_loaded.get("all_ready"))
            if ready and self.process is not None and self.process.poll() is None:
                self._ready = True
            return ready
        except Exception:
            return False

    def ensure_started(self) -> None:
        if self.is_ready():
            return
        healthy = self.is_healthy()
        if not healthy and (self.process is None or self.process.poll() is not None):
            self.start()
        deadline = self.monotonic_factory() + self.startup_timeout_seconds
        while self.monotonic_factory() < deadline:
            if self.is_ready():
                return
            if self.process is None:
                raise RuntimeError("VoxCPM2 服务在模型预热期间被释放。")
            if self.process is not None and self.process.poll() is not None:
                raise RuntimeError("VoxCPM2 服务在模型预热期间异常退出。")
            self.sleep(0.8)
        raise TimeoutError("VoxCPM2 模型预热超时：服务已启动，但 TTS 模型仍未完成加载。请查看模型日志。")

    def start(self) -> None:
        if self.process is not None and self.process.poll() is None:
            return
        self._ready = False
        layout = self.layout
        if not self.python_executable.exists():
            raise FileNotFoundError(f"VoxCPM2 Python not found: {self.python_executable}")
        if not self.api_script.exists():
            raise FileNotFoundError(f"VoxCPM2 API script not found: {self.api_script}")
        if layout.mode == "managed":
            if layout.weights_dir is None or not (layout.weights_dir / "config.json").is_file():
                raise FileNotFoundError(f"VoxCPM2 weights directory not found under: {self.settings.voxcpm2_root}")
            command = [
                str(self.python_executable),
                str(self.managed_server_script),
                "--host",
                self.settings.voxcpm2_api_host,
                "--port",
                str(self.settings.voxcpm2_api_port),
                "--model-dir",
                str(layout.weights_dir),
            ]
        else:
            ensure_voxcpm2_asr_detached(self.settings.voxcpm2_root)
            ensure_voxcpm2_windows_compile_safe(self.settings.voxcpm2_root)
            command = [
                str(self.python_executable),
                "-m",
                "uvicorn",
                "api:app",
                "--host",
                self.settings.voxcpm2_api_host,
                "--port",
                str(self.settings.voxcpm2_api_port),
            ]

        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._close_process_log()
        self._process_log_handle = self.log_path.open("a", encoding="utf-8")
        popen_kwargs: dict = {
            "cwd": str(self.settings.voxcpm2_root),
            "env": self.build_environment(),
            "stdin": subprocess.DEVNULL,
            "stdout": self._process_log_handle,
            "stderr": subprocess.STDOUT,
            "text": True,
        }
        if self.popen is subprocess.Popen and os.name == "nt":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            self.process = self.popen(command, **popen_kwargs)
        except Exception:
            self._close_process_log()
            raise
        self.started_at = self.now_factory()
        self.last_used_at = self.started_at
        self._schedule_idle_release()

    def begin_request(self) -> None:
        with self._lock:
            self.active_requests += 1
            self._cancel_idle_release()

    def finish_request(self) -> None:
        with self._lock:
            self.active_requests = max(0, self.active_requests - 1)
            self.last_used_at = self.now_factory()
            self._schedule_idle_release()

    def status(self, probe_timeout_seconds: float | None = None) -> dict:
        """Return a local snapshot without blocking desktop monitoring by default."""
        managed = self.process is not None and self.process.poll() is None
        healthy = self.is_healthy(timeout_seconds=probe_timeout_seconds) if probe_timeout_seconds is not None else None
        idle_timeout = self.settings.local_api_idle_timeout_seconds
        idle_seconds = int(self.now_factory() - self.last_used_at) if self.last_used_at else None
        if healthy is True:
            state = "loaded" if managed else "external"
        elif managed:
            state = "unresponsive" if self.active_requests > 0 else "starting"
        else:
            state = "released"
        return {
            "model": "voxcpm2",
            "loaded": managed if healthy is None else healthy,
            "state": state,
            "health": "ok" if healthy is True else "unresponsive" if healthy is False else "not_checked",
            "layout_mode": self.layout.mode,
            "api_base": self.api_base,
            "root": str(self.settings.voxcpm2_root),
            "last_started_at": self.started_at,
            "last_used_at": self.last_used_at,
            "idle_timeout_seconds": idle_timeout,
            "idle_seconds": idle_seconds,
            "release_in_seconds": max(0, idle_timeout - idle_seconds) if managed and idle_seconds is not None else None,
            "managed": managed,
            "can_stop": managed and self.active_requests == 0,
            "active_requests": self.active_requests,
        }

    def shutdown(self) -> bool:
        self._cancel_idle_release()
        process = self.process
        if process is None or process.poll() is not None:
            self._close_process_log()
            return False
        if self.active_requests > 0:
            return False
        try:
            process.terminate()
            wait = getattr(process, "wait", None)
            if callable(wait):
                try:
                    wait(timeout=5)
                except Exception:
                    kill = getattr(process, "kill", None)
                    if callable(kill):
                        try:
                            kill()
                            wait(timeout=3)
                        except Exception:
                            pass
        finally:
            self.process = None
            self._ready = False
            self.last_used_at = None
            self._close_process_log()
        return True

    def force_shutdown(self) -> bool:
        """Stop only this managed child process, including a stuck inference request."""
        self._cancel_idle_release()
        process = self.process
        if process is None or process.poll() is not None:
            self._close_process_log()
            return False
        try:
            process.terminate()
            wait = getattr(process, "wait", None)
            if callable(wait):
                wait(timeout=5)
        except Exception:
            kill = getattr(process, "kill", None)
            if callable(kill):
                try:
                    kill()
                except Exception:
                    pass
        finally:
            self.process = None
            self._ready = False
            self.last_used_at = None
            self.active_requests = 0
            self._close_process_log()
        return True

    def _close_process_log(self) -> None:
        if self._process_log_handle is not None:
            self._process_log_handle.close()
            self._process_log_handle = None

    def _cancel_idle_release(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _schedule_idle_release(self) -> None:
        timeout_seconds = self.settings.local_api_idle_timeout_seconds
        if timeout_seconds <= 0 or self.process is None or self.process.poll() is not None:
            return
        self._cancel_idle_release()
        self._idle_timer = self.timer_factory(timeout_seconds, self._release_if_idle)
        self._idle_timer.daemon = True
        self._idle_timer.start()

    def _release_if_idle(self) -> None:
        with self._lock:
            if self.active_requests > 0:
                self._schedule_idle_release()
                return
            if self.last_used_at is None:
                return
            if self.now_factory() - self.last_used_at < self.settings.local_api_idle_timeout_seconds:
                self._schedule_idle_release()
                return
            self.shutdown()


_service_managers: dict[tuple[str, int, str], VoxCpm2ServiceManager] = {}


def get_voxcpm2_service_manager(settings: Settings) -> VoxCpm2ServiceManager:
    key = (settings.voxcpm2_api_host, settings.voxcpm2_api_port, str(settings.voxcpm2_root))
    if key not in _service_managers:
        _service_managers[key] = VoxCpm2ServiceManager(settings=settings)
    else:
        _service_managers[key].settings = settings
    return _service_managers[key]


def get_voxcpm2_status(settings: Settings, probe_timeout_seconds: float | None = None) -> dict:
    key = (settings.voxcpm2_api_host, settings.voxcpm2_api_port, str(settings.voxcpm2_root))
    manager = _service_managers.get(key)
    if manager is None:
        return {
            "model": "voxcpm2",
            "loaded": False,
            "state": "released",
            "layout_mode": resolve_voxcpm2_layout(settings.voxcpm2_root).mode,
            "api_base": f"http://{settings.voxcpm2_api_host}:{settings.voxcpm2_api_port}",
            "root": str(settings.voxcpm2_root),
            "last_started_at": None,
            "last_used_at": None,
            "idle_timeout_seconds": settings.local_api_idle_timeout_seconds,
            "idle_seconds": None,
            "release_in_seconds": None,
            "managed": False,
            "can_stop": False,
            "active_requests": 0,
        }
    return manager.status(probe_timeout_seconds=probe_timeout_seconds)


def shutdown_voxcpm2_services() -> None:
    for manager in list(_service_managers.values()):
        manager.force_shutdown()
    _service_managers.clear()


def release_voxcpm2_service(settings: Settings, force: bool = False) -> bool:
    key = (settings.voxcpm2_api_host, settings.voxcpm2_api_port, str(settings.voxcpm2_root))
    manager = _service_managers.get(key)
    if manager is None:
        return False
    return manager.force_shutdown() if force else manager.shutdown()


class VoxCpm2Adapter(TtsAdapter):
    def __init__(
        self,
        settings: Settings | None = None,
        python_executable: str = "python",
        http_client=LOCAL_HTTP_CLIENT,
        service_manager=_DEFAULT_SERVICE_MANAGER,
        request_timeout_seconds: float = 180.0,
    ):
        self.settings = settings or get_settings()
        self.python_executable = python_executable
        self.http_client = http_client
        self.request_timeout_seconds = request_timeout_seconds
        self.on_inference_started: Callable[[], None] | None = None
        self.service_manager = (
            get_voxcpm2_service_manager(self.settings)
            if service_manager is _DEFAULT_SERVICE_MANAGER
            else service_manager
        )

    @property
    def api_base(self) -> str:
        return f"http://{self.settings.voxcpm2_api_host}:{self.settings.voxcpm2_api_port}"

    def build_command(self, request: SpeechRequest) -> tuple[list[str], Path]:
        output_path = create_output_path(self.settings.output_dir, ".wav", request.input, first_sentence=True)
        command = [
            self.python_executable,
            "tools/run_voxcpm2.py",
            "--text",
            request.input,
            "--output",
            str(output_path),
        ]
        if request.voice_prompt:
            command.extend(["--voice-prompt", request.voice_prompt])
        if request.reference_audio:
            command.extend(["--reference-audio", request.reference_audio])
        if request.reference_text:
            command.extend(["--reference-text", request.reference_text])
        return command, output_path

    def synthesize(self, request: SpeechRequest) -> SpeechResult:
        if self.service_manager is not None:
            self.service_manager.ensure_started()
            self.service_manager.begin_request()
        if callable(self.on_inference_started):
            self.on_inference_started()

        output_path = create_output_path(self.settings.output_dir, ".wav", request.input, first_sentence=True)
        is_ultimate_clone = bool(request.reference_audio and (request.reference_text or "").strip())
        data = {
            "text": request.input,
            # The upstream WebUI disables its control-instruction field in
            # transcript-guided cloning. Leaving it enabled prefixes the target
            # text with a second, unrelated voice-design instruction.
            "control_instruction": "" if is_ultimate_clone else request.emotion or request.voice_prompt or "",
            "prompt_text": request.reference_text,
            "cfg_value": str(request.cfg if request.cfg is not None else 2.0),
            "inference_timesteps": str(request.inference_steps if request.inference_steps is not None else 10),
            "normalize": str(request.normalize if request.normalize is not None else True).lower(),
            "denoise": str(request.denoise if request.denoise is not None else True).lower(),
        }
        files = None
        file_handle = None
        try:
            if request.reference_audio:
                reference_path = Path(request.reference_audio)
                file_handle = reference_path.open("rb")
                files = {"prompt_audio": (reference_path.name, file_handle, "audio/wav")}
            try:
                response = self.http_client.post(
                    f"{self.api_base}/tts",
                    data=data,
                    files=files,
                    timeout=self.request_timeout_seconds,
                )
            except httpx.TimeoutException as exc:
                log_hint = ""
                if self.service_manager is not None:
                    self.service_manager.force_shutdown()
                    log_hint = f"模型日志：{self.service_manager.log_path}"
                raise RuntimeError(
                    f"VoxCPM2 推理超过 {int(self.request_timeout_seconds)} 秒未返回，已停止无响应的模型服务并释放显存。"
                    f"{log_hint}"
                ) from exc
            response.raise_for_status()
        finally:
            if file_handle is not None:
                file_handle.close()
            if self.service_manager is not None:
                self.service_manager.finish_request()

        output_path.write_bytes(response.content)
        sample_rate, duration_seconds = probe_audio_metadata(output_path, self.settings.ffmpeg_path)
        return SpeechResult(
            audio_url=f"/outputs/{output_path.name}",
            file_path=str(output_path),
            model=request.model,
            sample_rate=sample_rate,
            duration_seconds=duration_seconds,
        )
