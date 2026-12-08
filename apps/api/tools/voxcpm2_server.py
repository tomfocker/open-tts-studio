"""OpenTTS-managed HTTP inference server for official OpenBMB/VoxCPM2.

Runs inside the engine's isolated ``.venv`` without depending on any third-party
Windows lazy-pack ``api.py`` or regex startup patches. Exposes the exact
``GET /health`` and ``POST /tts`` contract expected by ``VoxCpm2Adapter``.
"""

from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
from io import BytesIO
import os
from pathlib import Path
import tempfile
import threading
import traceback
import wave

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
import uvicorn


class _ManagedVoxCpm2Runtime:
    def __init__(self, model_dir: str, device: str = "auto", optimize: bool = False):
        self.model_dir = model_dir
        self.device = device
        self.optimize = optimize
        self.model = None
        self.sample_rate: int | None = None
        self.ready = False
        self.loading = False
        self.error: str | None = None
        self._infer_lock = threading.Lock()
        self._load_lock = threading.Lock()

    def load(self) -> None:
        with self._load_lock:
            if self.ready and self.model is not None:
                return
            self.loading = True
            self.error = None
            try:
                from voxcpm import VoxCPM

                device_arg = None if self.device in {"", "auto"} else self.device
                try:
                    self.model = VoxCPM.from_pretrained(
                        self.model_dir,
                        load_denoiser=False,
                        local_files_only=True,
                        optimize=self.optimize,
                        device=device_arg,
                    )
                except TypeError:
                    # Older voxcpm builds may omit ``device`` or ``optimize``.
                    self.model = VoxCPM.from_pretrained(
                        self.model_dir,
                        load_denoiser=False,
                        local_files_only=True,
                    )
                tts_model = getattr(self.model, "tts_model", None)
                self.sample_rate = int(getattr(tts_model, "sample_rate", 48000) or 48000)
                self.ready = True
                print(
                    f"[OpenTTS-VoxCPM2] Ready (sample_rate={self.sample_rate}, device={self.device}, optimize={self.optimize})",
                    flush=True,
                )
            except Exception as exc:
                self.error = f"{type(exc).__name__}: {exc}"
                traceback.print_exc()
            finally:
                self.loading = False

    def synthesize(
        self,
        *,
        text: str,
        control_instruction: str = "",
        prompt_audio_path: str | None = None,
        prompt_text: str | None = None,
        cfg_value: float = 2.0,
        inference_timesteps: int = 10,
        normalize: bool = True,
        denoise: bool = False,
    ) -> bytes:
        if not self.ready or self.model is None:
            if self.error:
                raise RuntimeError(f"VoxCPM2 模型加载失败：{self.error}")
            raise RuntimeError("VoxCPM2 模型仍在预热中，请稍候。")

        cleaned_text = text.strip()
        if not cleaned_text:
            raise ValueError("待合成文本不能为空。")

        cleaned_instruction = (control_instruction or "").strip()
        cleaned_prompt_text = (prompt_text or "").strip()
        is_ultimate_clone = bool(prompt_audio_path and cleaned_prompt_text)

        target_text = cleaned_text
        if not is_ultimate_clone and cleaned_instruction:
            target_text = f"({cleaned_instruction}) {cleaned_text}"

        kwargs: dict = {
            "text": target_text,
            "cfg_value": float(cfg_value),
            "inference_timesteps": int(inference_timesteps),
            "normalize": bool(normalize),
            "denoise": bool(denoise),
        }
        if is_ultimate_clone:
            kwargs["prompt_wav_path"] = prompt_audio_path
            kwargs["prompt_text"] = cleaned_prompt_text
            kwargs["reference_wav_path"] = prompt_audio_path
        elif prompt_audio_path:
            kwargs["reference_wav_path"] = prompt_audio_path

        with self._infer_lock:
            try:
                wav = self.model.generate(**kwargs)
            except TypeError:
                # Fallback if an older voxcpm version does not accept reference_wav_path.
                kwargs.pop("reference_wav_path", None)
                wav = self.model.generate(**kwargs)

        samples = np.asarray(wav, dtype=np.float32).reshape(-1)
        pcm16 = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
        sample_rate = self.sample_rate or 48000
        buffer = BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes(pcm16)
        return buffer.getvalue()


def _parse_bool(value: str | bool | None, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    lowered = str(value).strip().lower()
    if lowered in {"1", "true", "yes", "on"}:
        return True
    if lowered in {"0", "false", "no", "off"}:
        return False
    return default


def create_server_app(runtime: _ManagedVoxCpm2Runtime) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        loader = threading.Thread(target=runtime.load, name="opentts-voxcpm2-preload", daemon=True)
        loader.start()
        yield

    app = FastAPI(title="OpenTTS Managed VoxCPM2 Server", lifespan=lifespan)

    @app.get("/health")
    def health() -> dict:
        return {
            "status": "ok" if not runtime.error else "error",
            "managed_server": "opentts",
            "models_loaded": {
                "tts": runtime.ready,
                "all_ready": runtime.ready,
            },
            "loading": runtime.loading,
            "sample_rate": runtime.sample_rate,
            "device": runtime.device,
            "error": runtime.error,
        }

    @app.post("/tts")
    async def synthesize_tts(
        text: str = Form(...),
        control_instruction: str = Form(default=""),
        prompt_text: str | None = Form(default=None),
        cfg_value: float = Form(default=2.0),
        inference_timesteps: int = Form(default=10),
        normalize: str = Form(default="true"),
        denoise: str = Form(default="false"),
        prompt_audio: UploadFile | None = File(default=None),
    ) -> Response:
        temp_path: Path | None = None
        try:
            if prompt_audio is not None:
                suffix = Path(prompt_audio.filename or "prompt.wav").suffix or ".wav"
                raw = await prompt_audio.read()
                if raw:
                    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
                        handle.write(raw)
                        temp_path = Path(handle.name)
            wav_bytes = runtime.synthesize(
                text=text,
                control_instruction=control_instruction,
                prompt_audio_path=str(temp_path) if temp_path else None,
                prompt_text=prompt_text,
                cfg_value=cfg_value,
                inference_timesteps=inference_timesteps,
                normalize=_parse_bool(normalize, True),
                denoise=_parse_bool(denoise, False),
            )
            return Response(content=wav_bytes, media_type="audio/wav")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"VoxCPM2 推理失败：{exc}") from exc
        finally:
            if prompt_audio is not None:
                await prompt_audio.close()
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)

    return app


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenTTS managed VoxCPM2 HTTP server.")
    parser.add_argument("--host", default=os.environ.get("OPEN_TTS_VOXCPM2_API_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("OPEN_TTS_VOXCPM2_API_PORT", "8000")))
    parser.add_argument("--model-dir", default=os.environ.get("OPEN_TTS_VOXCPM2_MODEL_DIR", ""))
    parser.add_argument("--device", default=os.environ.get("OPEN_TTS_VOXCPM2_DEVICE", "auto"))
    parser.add_argument(
        "--optimize",
        action="store_true",
        default=_parse_bool(os.environ.get("OPEN_TTS_VOXCPM2_OPTIMIZE"), False),
    )
    args = parser.parse_args()

    model_dir = args.model_dir.strip()
    if not model_dir or not Path(model_dir).is_dir():
        raise SystemExit(f"VoxCPM2 模型权重目录不存在：{model_dir or '<empty>'}")

    runtime = _ManagedVoxCpm2Runtime(
        model_dir=model_dir,
        device=args.device,
        optimize=bool(args.optimize),
    )
    app = create_server_app(runtime)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
