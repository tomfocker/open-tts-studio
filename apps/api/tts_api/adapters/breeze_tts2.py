"""OpenTTS adapter and process manager for the standalone Breeze TTS 2 worker."""

from contextlib import nullcontext
import math
import os
from pathlib import Path
import subprocess
import threading
import time
from typing import Callable

import httpx

from tts_api.adapters.base import TtsAdapter
from tts_api.adapters.local_http import LOCAL_HTTP_CLIENT
from tts_api.audio import create_output_path, probe_audio_metadata
from tts_api.config import Settings, get_settings
from tts_api.model_layouts import (
    BREEZE_TTS2_CHECKPOINT_FILES as CHECKPOINT_FILES,
    BreezeTts2Layout,
    resolve_breeze_tts2_layout,
)
from tts_api.schemas import SpeechRequest, SpeechResult


MODEL_ID = "breeze_tts2"
SERVER_ID = "opentts-breeze-tts2"
_DEFAULT_MANAGER = object()
_OUTPUT_LOCK = threading.Lock()


def _service_location(settings: Settings) -> tuple[str, int, Path]:
    fields_set = getattr(settings, "model_fields_set", set())
    model_store_env = os.environ.get("OPEN_TTS_MODEL_STORE_ROOT", "").strip()
    model_store = Path(model_store_env) if model_store_env else (settings.storage_root / "models")
    if "breeze_tts2_root" in fields_set:
        root: str | Path = settings.breeze_tts2_root
    elif os.environ.get("OPEN_TTS_BREEZE_TTS2_ROOT"):
        root = os.environ["OPEN_TTS_BREEZE_TTS2_ROOT"]
    elif model_store_env or "storage_root" in fields_set:
        root = model_store / "Breeze-TTS-2"
    else:
        root = getattr(settings, "breeze_tts2_root", None) or (model_store / "Breeze-TTS-2")

    if "breeze_tts2_api_host" in fields_set:
        host = settings.breeze_tts2_api_host
    else:
        host = os.environ.get("OPEN_TTS_BREEZE_TTS2_API_HOST") or getattr(settings, "breeze_tts2_api_host", None) or "127.0.0.1"

    if "breeze_tts2_api_port" in fields_set:
        port = int(settings.breeze_tts2_api_port)
    else:
        port = int(
            os.environ.get("OPEN_TTS_BREEZE_TTS2_API_PORT")
            or getattr(settings, "breeze_tts2_api_port", None)
            or 8006
        )
    if not 1 <= port <= 65535:
        raise ValueError("Breeze TTS 2 监听端口必须在 1 到 65535 之间。")
    return host, port, Path(root).expanduser().resolve()


def _api_base(host: str, port: int) -> str:
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return f"http://{host}:{port}"


def _is_breeze_health(payload: dict) -> bool:
    return payload.get("managed_server", SERVER_ID) == SERVER_ID and isinstance(payload.get("models_loaded"), dict)


def _is_ready(payload: dict) -> bool:
    return _is_breeze_health(payload) and not payload.get("error") and payload["models_loaded"].get("all_ready") is True


class BreezeTts2ServiceManager:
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
        self.settings = settings if settings is not None else get_settings()
        self.host, self.port, self.root = _service_location(self.settings)
        self.popen = popen
        self.http_client = http_client
        self.startup_timeout_seconds = startup_timeout_seconds
        self.timer_factory = timer_factory
        self.now_factory = now_factory
        self.monotonic_factory = monotonic_factory
        self.sleep = sleep
        self.process: subprocess.Popen | None = None
        self.started_at: float | None = None
        self.last_used_at: float | None = None
        self.active_requests = 0
        self._last_used_tick: float | None = None
        self._ready = False
        self._idle_timer = None
        self._process_log_handle = None
        self._lock = threading.Lock()
        self._startup_lock = threading.Lock()

    @property
    def api_base(self) -> str:
        return _api_base(self.host, self.port)

    @property
    def layout(self) -> BreezeTts2Layout:
        return resolve_breeze_tts2_layout(self.root)

    @property
    def managed_server_script(self) -> Path:
        candidate = self.settings.workspace_root / "apps" / "api" / "tools" / "breeze_tts2_server.py"
        return candidate if candidate.is_file() else Path(__file__).resolve().parents[2] / "tools" / candidate.name

    @property
    def log_path(self) -> Path:
        return self.settings.task_log_dir.parent / "models" / "breeze_tts2.log"

    @property
    def idle_timeout_seconds(self) -> float:
        configured = getattr(self.settings, "breeze_tts2_idle_timeout_seconds", None)
        return float(self.settings.local_api_idle_timeout_seconds if configured is None else configured)

    def build_environment(self, layout: BreezeTts2Layout | None = None) -> dict[str, str]:
        layout = layout if layout is not None else self.layout
        environment = os.environ.copy()
        # Avoid inheriting the launcher Python's modules into the model's venv.
        environment.pop("PYTHONHOME", None)
        environment.pop("PYTHONPATH", None)
        repo = self.root / "repo"
        if (repo / "breeze_infer" / "runtime.py").is_file() and (repo / "models" / "fast_streaming.py").is_file():
            environment["PYTHONPATH"] = str(repo)

        python_root = self.root / ".venv"
        paths = [python_root / "Lib" / "site-packages" / "torch" / "lib", python_root / "Scripts"]
        if layout.python_executable is not None and layout.python_executable.parent not in paths:
            paths.append(layout.python_executable.parent)
        paths.append(python_root / "ffmpeg" / "bin")
        ffmpeg_path = Path(self.settings.ffmpeg_path)
        if ffmpeg_path.is_absolute() or ffmpeg_path.parent != Path("."):
            paths.append(ffmpeg_path.resolve().parent)

        environment.update(
            PATH=os.pathsep.join([*(str(path) for path in paths), environment.get("PATH", "")]),
            HF_HOME=str(self.root / ".cache" / "huggingface"),
            TORCH_HOME=str(self.root / ".cache" / "torch"),
            MODELSCOPE_CACHE=str(self.root / ".cache" / "modelscope"),
            HF_HUB_OFFLINE="1",
            TRANSFORMERS_OFFLINE="1",
            PYTHONIOENCODING="utf-8",
            PYTHONNOUSERSITE="1",
            OPEN_TTS_BREEZE_TTS2_API_HOST=self.host,
            OPEN_TTS_BREEZE_TTS2_API_PORT=str(self.port),
        )
        if layout.weights_dir is not None:
            environment["OPEN_TTS_BREEZE_TTS2_MODEL_DIR"] = str(layout.weights_dir)
        return environment

    def _probe_health(self, timeout_seconds: float) -> tuple[bool, dict]:
        try:
            response = self.http_client.get(f"{self.api_base}/health", timeout=timeout_seconds)
        except httpx.HTTPError:
            return False, {}
        try:
            payload = response.json()
        except ValueError:
            return True, {}
        return True, payload if isinstance(payload, dict) else {}

    def is_healthy(self, timeout_seconds: float = 2.0) -> bool:
        return self._probe_health(timeout_seconds)[0]

    def is_ready(self, timeout_seconds: float = 2.0) -> bool:
        return _is_ready(self._probe_health(timeout_seconds)[1])

    def ensure_started(self) -> None:
        # Serialize cold starts while leaving status and forced release responsive.
        with self._startup_lock:
            self.begin_request()
            with self._lock:
                process = self.process
            try:
                deadline = self.monotonic_factory() + self.startup_timeout_seconds
                healthy, payload = self._probe_health(2.0)
                if not healthy:
                    process = self.start()

                while True:
                    with self._lock:
                        if process is not None and self.process is not process:
                            raise RuntimeError("Breeze TTS 2 服务在加载期间被释放。")
                        if process is not None and (returncode := process.poll()) is not None:
                            raise RuntimeError(f"Breeze TTS 2 服务异常退出（退出码 {returncode}）。日志：{self.log_path}")
                        if healthy:
                            if not _is_breeze_health(payload):
                                raise RuntimeError(f"{self.api_base} 已被其他 HTTP 服务占用。")
                            if payload.get("error"):
                                raise RuntimeError(f"Breeze TTS 2 模型加载失败：{payload['error']}。日志：{self.log_path}")
                            if _is_ready(payload):
                                self._ready = process is not None
                                return

                    remaining = deadline - self.monotonic_factory()
                    if remaining <= 0:
                        raise TimeoutError(f"Breeze TTS 2 模型加载超时。日志：{self.log_path}")
                    self.sleep(min(0.8, remaining))
                    remaining = max(0.01, deadline - self.monotonic_factory())
                    healthy, payload = self._probe_health(min(2.0, remaining))
            except (RuntimeError, TimeoutError) as exc:
                with self._lock:
                    if process is not None and self.process is process:
                        try:
                            self._stop_child()
                        except (OSError, subprocess.SubprocessError) as stop_error:
                            exc.add_note(f"无法关闭 Breeze TTS 2 进程：{stop_error}")
                raise
            finally:
                self.finish_request()

    def start(self) -> subprocess.Popen:
        with self._lock:
            if self.process is not None and self.process.poll() is None:
                return self.process
            self._forget_child()
            layout = self.layout
            if layout.python_executable is None:
                raise FileNotFoundError(f"Breeze TTS 2 独立 Python 不存在：{self.root / '.venv'}")
            if layout.weights_dir is None:
                raise FileNotFoundError(f"Breeze TTS 2 权重快照不完整：{self.root / 'weights'}")
            server = self.managed_server_script
            if not server.is_file():
                raise FileNotFoundError(f"Breeze TTS 2 服务脚本不存在：{server}")

            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            self._process_log_handle = self.log_path.open("a", encoding="utf-8")
            try:
                self.process = self.popen(
                    [
                        str(layout.python_executable), str(server), "--model-dir", str(layout.weights_dir),
                        "--host", self.host, "--port", str(self.port),
                    ],
                    cwd=str(self.root),
                    env=self.build_environment(layout),
                    stdin=subprocess.DEVNULL,
                    stdout=self._process_log_handle,
                    stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
            except Exception:
                self._forget_child()
                raise
            self.started_at = self.now_factory()
            self._mark_used()
            self._schedule_idle_release()
            return self.process

    def begin_request(self) -> None:
        with self._lock:
            self.active_requests += 1
            self._cancel_idle_timer()

    def finish_request(self) -> None:
        with self._lock:
            if self.active_requests == 0:
                return
            self.active_requests -= 1
            if self.process is not None:
                if self.process.poll() is None:
                    self._mark_used()
                    self._schedule_idle_release()
                else:
                    self._forget_child()

    def status(self, probe_timeout_seconds: float | None = None) -> dict:
        healthy, payload = (
            self._probe_health(probe_timeout_seconds) if probe_timeout_seconds is not None else (None, {})
        )
        layout = self.layout
        with self._lock:
            managed = self.process is not None and self.process.poll() is None
            if healthy is None:
                loaded = managed and self._ready
            else:
                loaded = _is_ready(payload)
            error = payload.get("error") if _is_breeze_health(payload) else None
            if error:
                state = "error"
            elif managed:
                state = "loaded" if loaded else ("unresponsive" if healthy is False and self._ready else "starting")
            else:
                state = "external" if _is_breeze_health(payload) else "released"
            idle_seconds = None if self._last_used_tick is None else int(
                max(0.0, self.monotonic_factory() - self._last_used_tick)
            )
            timeout = self.idle_timeout_seconds
            release_in = None
            if managed and self.active_requests == 0 and idle_seconds is not None and timeout > 0:
                release_in = max(0.0, timeout - idle_seconds)
            return {
                "model": MODEL_ID,
                "loaded": loaded,
                "state": state,
                "health": "not_checked" if healthy is None else ("ok" if healthy else "unresponsive"),
                "error": error,
                "layout_mode": layout.mode,
                "manifest_path": str(layout.manifest_path) if layout.manifest_path else None,
                "api_base": self.api_base,
                "root": str(self.root),
                "last_started_at": self.started_at,
                "last_used_at": self.last_used_at,
                "idle_timeout_seconds": timeout,
                "idle_seconds": idle_seconds,
                "release_in_seconds": release_in,
                "managed": managed,
                "can_stop": managed and self.active_requests == 0,
                "active_requests": self.active_requests,
            }

    def shutdown(self) -> bool:
        with self._lock:
            if self.active_requests > 0:
                return False
            return self._stop_child()

    def force_shutdown(self) -> bool:
        with self._lock:
            return self._stop_child()

    def _stop_child(self) -> bool:
        self._cancel_idle_timer()
        process = self.process
        if process is None or process.poll() is not None:
            self._forget_child()
            return False
        try:
            process.terminate()
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        except ProcessLookupError:
            # The child can exit between poll() and terminate().
            pass
        self._forget_child()
        return True

    def _forget_child(self) -> None:
        self._cancel_idle_timer()
        self.process = None
        self._ready = False
        self.last_used_at = None
        self._last_used_tick = None
        if self._process_log_handle is not None:
            self._process_log_handle.close()
            self._process_log_handle = None
        # In-flight callers still own their request counts until their finally blocks run.

    def _mark_used(self) -> None:
        self.last_used_at = self.now_factory()
        self._last_used_tick = self.monotonic_factory()

    def _cancel_idle_timer(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _schedule_idle_release(self) -> None:
        self._cancel_idle_timer()
        timeout = self.idle_timeout_seconds
        if self.active_requests or timeout <= 0 or self._last_used_tick is None:
            return
        delay = max(0.0, timeout - (self.monotonic_factory() - self._last_used_tick))
        timer = self.timer_factory(delay, lambda: self._release_if_idle(timer))
        timer.daemon = True
        self._idle_timer = timer
        timer.start()

    def _release_if_idle(self, timer: threading.Timer) -> None:
        with self._lock:
            if self._idle_timer is not timer or self.active_requests > 0:
                return
            self._idle_timer = None
            if self._last_used_tick is None or self.idle_timeout_seconds <= 0:
                return
            if self.monotonic_factory() - self._last_used_tick < self.idle_timeout_seconds:
                self._schedule_idle_release()
                return
            self._stop_child()


_service_managers: dict[tuple[str, int, Path], BreezeTts2ServiceManager] = {}
_managers_lock = threading.Lock()


def get_breeze_tts2_service_manager(settings: Settings) -> BreezeTts2ServiceManager:
    key = _service_location(settings)
    with _managers_lock:
        manager = _service_managers.get(key)
        if manager is None:
            manager = BreezeTts2ServiceManager(settings)
            _service_managers[key] = manager
        else:
            manager.settings = settings
        return manager


def get_breeze_tts2_status(settings: Settings, probe_timeout_seconds: float | None = None) -> dict:
    with _managers_lock:
        manager = _service_managers.get(_service_location(settings))
    if manager is None:
        manager = BreezeTts2ServiceManager(settings)
    return manager.status(probe_timeout_seconds)


def release_breeze_tts2_service(settings: Settings, force: bool = False) -> bool:
    with _managers_lock:
        manager = _service_managers.get(_service_location(settings))
    if manager is None:
        return False
    return manager.force_shutdown() if force else manager.shutdown()


def shutdown_breeze_tts2_services() -> None:
    with _managers_lock:
        for manager in _service_managers.values():
            manager.force_shutdown()
        _service_managers.clear()


class BreezeTts2Adapter(TtsAdapter):
    def __init__(
        self,
        settings: Settings | None = None,
        http_client=LOCAL_HTTP_CLIENT,
        service_manager=_DEFAULT_MANAGER,
        request_timeout_seconds: float = 180.0,
    ):
        self.settings = settings if settings is not None else get_settings()
        self.http_client = http_client
        self.request_timeout_seconds = request_timeout_seconds
        self.on_inference_started: Callable[[], None] | None = None
        self.service_manager = (
            get_breeze_tts2_service_manager(self.settings)
            if service_manager is _DEFAULT_MANAGER
            else service_manager
        )

    @property
    def api_base(self) -> str:
        host, port, _ = _service_location(self.settings)
        return _api_base(host, port)

    def synthesize(self, request: SpeechRequest) -> SpeechResult:
        if not request.input.strip():
            raise ValueError("待合成文本不能为空。")
        ref_text = (request.reference_text or "").strip()
        has_reference = bool((request.reference_audio or "").strip())
        if has_reference != bool(ref_text):
            raise ValueError("reference_audio 和 reference_text 必须同时提供。")
        instruction = "\n".join(
            value.strip() for value in (request.voice_prompt, request.emotion) if value and value.strip()
        )
        if request.cfg is not None:
            # No negative prompt is defined for ref_clone_tata or tts_plain.
            if not instruction and request.cfg != 1.0:
                raise ValueError("Breeze TTS 2 纯克隆和纯文本模式只支持 cfg=1.0。")
            if not math.isfinite(request.cfg) or not 1.0 <= request.cfg <= 6.0:
                raise ValueError("Breeze TTS 2 的 cfg 必须是 1.0 到 6.0 之间的有限数值。")

        fields = {"text": (None, request.input)}
        if instruction:
            fields["instruction"] = (None, instruction)
        if ref_text:
            fields["ref_text"] = (None, ref_text)
        if request.cfg is not None:
            fields["cfg_scale"] = (None, str(request.cfg))
        if request.session_id and request.session_id.strip():
            fields["session_id"] = (None, request.session_id.strip())
        if request.continuation is not None:
            fields["continuation"] = (None, "true" if request.continuation else "false")
        if request.seed is not None:
            fields["seed"] = (None, str(int(request.seed)))
        if request.temperature is not None:
            fields["temperature"] = (None, str(float(request.temperature)))
        if request.top_p is not None:
            fields["top_p"] = (None, str(float(request.top_p)))
        if request.top_k is not None:
            fields["top_k"] = (None, str(int(request.top_k)))
        # Passing filename=None for text parts keeps all four modes multipart.
        path = Path(request.reference_audio) if has_reference else None
        if path is not None and not path.is_file():
            raise ValueError("reference_audio 必须是可访问的本地音频文件。")
        with (path.open("rb") if path is not None else nullcontext()) as reference:
            if reference is not None:
                if os.fstat(reference.fileno()).st_size == 0:
                    raise ValueError("reference_audio 不能为空文件。")
                fields["ref_audio"] = (path.name, reference, "application/octet-stream")

            manager = self.service_manager
            if manager is not None:
                manager.begin_request()
            try:
                if manager is not None:
                    manager.ensure_started()
                if callable(self.on_inference_started):
                    self.on_inference_started()
                url = f"{self.api_base}/tts"
                try:
                    response = self.http_client.post(url, files=fields, timeout=self.request_timeout_seconds)
                except httpx.TimeoutException as exc:
                    stopped = manager is not None and manager.force_shutdown()
                    detail = f"已关闭自管进程。日志：{manager.log_path}" if stopped else "请检查 Breeze TTS 2 服务状态。"
                    raise RuntimeError(f"Breeze TTS 2 推理超过 {self.request_timeout_seconds:g} 秒。{detail}") from exc
                response.raise_for_status()
            finally:
                if manager is not None:
                    manager.finish_request()

        with _OUTPUT_LOCK:
            output_path = create_output_path(self.settings.output_dir, ".wav", request.input, first_sentence=True)
            with output_path.open("xb") as output:
                try:
                    output.write(response.content)
                except OSError:
                    output.close()
                    output_path.unlink(missing_ok=True)
                    raise
        try:
            sample_rate, duration_seconds = probe_audio_metadata(output_path, self.settings.ffmpeg_path)
            if sample_rate <= 0 or duration_seconds <= 0:
                raise ValueError("Breeze TTS 2 返回了无效或空的 WAV 音频。")
        except Exception:
            output_path.unlink(missing_ok=True)
            raise
        return SpeechResult(
            audio_url=f"/outputs/{output_path.name}",
            file_path=str(output_path),
            model=request.model,
            sample_rate=sample_rate,
            duration_seconds=duration_seconds,
        )
