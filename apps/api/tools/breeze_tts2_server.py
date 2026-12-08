"""OpenTTS HTTP worker for Breeze TTS 2, run by the model's isolated Python."""

import argparse
from contextlib import asynccontextmanager
from io import BytesIO
import logging
import math
import os
from pathlib import Path
import shutil
import tempfile
from threading import Lock, Thread
from typing import BinaryIO
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from starlette.concurrency import run_in_threadpool
import uvicorn


LOGGER = logging.getLogger("uvicorn.error")
SERVER_ID = "opentts-breeze-tts2"


ALLOWED_REFERENCE_SUFFIXES = {".wav", ".flac", ".ogg", ".mp3"}


def _safe_reference_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    return suffix if suffix in ALLOWED_REFERENCE_SUFFIXES else ".wav"


class BreezeTts2Runtime:
    def __init__(self, model_dir: Path):
        self.model_dir = model_dir
        self._loaded = None
        self._loading = False
        self._sample_rate: int | None = None
        self._error: str | None = None
        self._state_lock = Lock()
        self._infer_lock = Lock()

    def start_loading(self) -> None:
        with self._state_lock:
            if self._loading or self._loaded is not None:
                return
            self._loading = True
            self._error = None
        Thread(target=self._load, name="breeze-tts2-load", daemon=True).start()

    def _load(self) -> None:
        try:
            # Heavy imports and device checks run off the HTTP event loop.
            import torch

            if not torch.cuda.is_available():
                raise RuntimeError("Breeze TTS 2 需要可用的 NVIDIA CUDA。请检查驱动与 PyTorch CUDA wheel。")
            if not torch.cuda.is_bf16_supported(including_emulation=False):
                raise RuntimeError("Breeze TTS 2 需要 GPU 原生 BF16 支持。请检查当前 NVIDIA 显卡。")

            from breeze_infer.runtime import load_runtime, update_generation_config_for_breeze
            from models.fast_streaming import FastBreezeStreamingRuntime, FastStreamingConfig
            import soundfile

            if not self.model_dir.is_dir():
                raise FileNotFoundError(f"Breeze TTS 2 权重目录不存在：{self.model_dir}")

            tokenizer, model, audio_tokenizer = load_runtime(
                self.model_dir, device="cuda:0", attn_implementation="eager"
            )
            update_generation_config_for_breeze(model)
            config = FastStreamingConfig(
                fast_all=False, max_new_tokens=1500, max_seq_len=2048, repetition_penalty=1.1
            )
            runtime = FastBreezeStreamingRuntime(model, audio_tokenizer, config, tokenizer=tokenizer)
            sample_rate = int(runtime.sample_rate)
            if sample_rate <= 0:
                raise ValueError(f"Breeze TTS 2 的模型采样率无效：{sample_rate}")
        except Exception as exc:
            LOGGER.exception("Breeze TTS 2 模型加载失败")
            with self._state_lock:
                self._error = f"{type(exc).__name__}: {exc}"
                self._loading = False
            return

        with self._state_lock:
            self._loaded = (tokenizer, model, audio_tokenizer, runtime, soundfile)
            self._sample_rate = sample_rate
            self._loading = False
        LOGGER.info("Breeze TTS 2 已就绪（eager，%s Hz）", sample_rate)

    def health(self) -> dict:
        with self._state_lock:
            ready = self._loaded is not None
            return {
                "status": "error" if self._error else "ok",
                "managed_server": SERVER_ID,
                "models_loaded": {"tts": ready, "all_ready": ready},
                "loading": self._loading,
                "error": self._error,
                "sample_rate": self._sample_rate,
                "fast_mode": False,
            }

    def synthesize(self, request: dict[str, str], cfg: float, reference: BinaryIO | None) -> bytes:
        with self._state_lock:
            loaded = self._loaded
            error = self._error
        if loaded is None:
            raise HTTPException(status_code=503, detail=error or "Breeze TTS 2 正在加载模型。")

        from breeze_infer.templates import get_template, prepare_inputs, select_template_name

        tokenizer, model, audio_tokenizer, runtime, soundfile = loaded
        libsndfile_error = getattr(soundfile, "LibsndfileError", None)
        audio_read_errors = (libsndfile_error,) if isinstance(libsndfile_error, type) and issubclass(libsndfile_error, BaseException) else ()
        reference_filename = getattr(reference, "_opentts_filename", None) if reference is not None else None
        with self._infer_lock, tempfile.TemporaryDirectory(prefix="opentts-breeze-") as directory:
            if reference is not None:
                ref_path = Path(directory) / f"reference{_safe_reference_suffix(reference_filename)}"
                # Close the file before SoundFile opens it on Windows.
                with ref_path.open("wb") as destination:
                    shutil.copyfileobj(reference, destination)
                request["ref_audio_path"] = str(ref_path)

            template = get_template(select_template_name(request))
            try:
                inputs = prepare_inputs(
                    tokenizer,
                    audio_tokenizer,
                    model,
                    [request],
                    template,
                    guidance_scale=cfg,
                    guidance_scale_ref=None,
                    guidance_scale_ins=None,
                )
            except audio_read_errors as exc:
                raise ValueError(f"Breeze TTS 2 无法读取参考音频：{exc}") from exc

            buffer = BytesIO()
            with soundfile.SoundFile(
                buffer, mode="w", samplerate=runtime.sample_rate, channels=1, format="WAV", subtype="PCM_16"
            ) as wav:
                for chunk in runtime.iter_audio_chunks(inputs, request_id=request["id"]):
                    wav.write(chunk.audio)
                if wav.tell() == 0:
                    raise RuntimeError("Breeze TTS 2 未生成任何音频帧。")
            return buffer.getvalue()


def create_server_app(runtime: BreezeTts2Runtime) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        runtime.start_loading()
        yield

    app = FastAPI(title="OpenTTS Managed Breeze TTS 2", lifespan=lifespan)

    @app.get("/health")
    async def health() -> dict:
        return runtime.health()

    @app.post("/tts")
    async def tts(
        text: str = Form(...),
        instruction: str | None = Form(None),
        ref_text: str | None = Form(None),
        ref_audio: UploadFile | None = File(None),
        cfg_scale: float | None = Form(None),
    ) -> Response:
        try:
            if not text.strip():
                raise ValueError("待合成文本不能为空。")
            instruction = (instruction or "").strip()
            ref_text = (ref_text or "").strip()
            if (ref_audio is not None) != bool(ref_text):
                raise ValueError("ref_audio 和 ref_text 必须同时提供。")
            if ref_audio is not None and ref_audio.size == 0:
                raise ValueError("ref_audio 不能为空文件。")

            # The upstream instruction templates supply negative prompts for CFG.
            # ref_clone_tata and tts_plain have only their positive branch.
            cfg = cfg_scale if cfg_scale is not None else (4.0 if instruction else 1.0)
            if not instruction and cfg != 1.0:
                raise ValueError("纯克隆和纯文本模式只支持 cfg_scale=1.0。")
            if not math.isfinite(cfg) or not 1.0 <= cfg <= 6.0:
                raise ValueError("cfg_scale 必须是 1.0 到 6.0 之间的有限数值。")

            request = {"id": uuid4().hex, "speaker": "S0", "text": text}
            if instruction:
                request["instruction"] = instruction
            if ref_text:
                request["ref_text"] = ref_text
            reference = ref_audio.file if ref_audio is not None else None
            if reference is not None and ref_audio is not None and ref_audio.filename:
                try:
                    setattr(reference, "_opentts_filename", ref_audio.filename)
                except AttributeError:
                    pass
            audio = await run_in_threadpool(runtime.synthesize, request, cfg, reference)
            return Response(content=audio, media_type="audio/wav")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except HTTPException:
            raise
        except Exception as exc:
            LOGGER.exception("Breeze TTS 2 合成失败")
            raise HTTPException(status_code=500, detail=f"Breeze TTS 2 合成失败：{exc}") from exc
        finally:
            if ref_audio is not None:
                await ref_audio.close()

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=os.environ.get("OPEN_TTS_BREEZE_TTS2_API_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=os.environ.get("OPEN_TTS_BREEZE_TTS2_API_PORT", "8006"))
    parser.add_argument("--model-dir", type=Path, default=os.environ.get("OPEN_TTS_BREEZE_TTS2_MODEL_DIR"))
    args = parser.parse_args()
    if args.model_dir is None:
        parser.error("--model-dir 或 OPEN_TTS_BREEZE_TTS2_MODEL_DIR 必须指定")
    uvicorn.run(create_server_app(BreezeTts2Runtime(args.model_dir)), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
