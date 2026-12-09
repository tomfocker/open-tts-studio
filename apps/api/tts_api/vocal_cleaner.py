"""On-demand clean vocal extraction pipeline for media sampling and voice management.

Reuses the existing opt-in local MDX-Net separation runtime (BGM removal) and
DeepFilterNet3 / MossFormer2_SE_48K enhancement runtimes (denoising), with a
built-in FFmpeg speech cleanup fallback so every installation can extract clean
reference vocals without polluting the main 成果中心 outputs directory.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException

from tts_api.audio import probe_audio_metadata
from tts_api.config import Settings
from tts_api.enhancement import AudioEnhancementError, _model_dir_for_backend
from tts_api.runtime_memory import local_gpu_generation_lock, release_conflicting_runtimes
from tts_api.schemas import (
    AudioEnhancementBackend,
    AudioEnhancementPreset,
    CleanSampleResult,
    VocalCleanCapabilities,
    VocalCleanMode,
)
from tts_api.separation import AudioSeparationError, AudioSeparationModel, _model_files, _runtime_python


_CLEAN_ID_RE = re.compile(r"^[a-f0-9]{32}$")
_DRIVE_PATH_RE = re.compile(r"[A-Za-z]:[\\/][^\s]+")
_MAX_CACHED_PREVIEWS = 30
_SUBPROCESS_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
_ALLOWED_AUDIO_SUFFIXES = {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".mp4", ".mkv", ".mov", ".webm"}


class VocalCleanError(RuntimeError):
    """A safe, user-visible failure while extracting clean vocals."""


def _safe_error(error: Exception | str) -> str:
    value = str(error).replace("\r", " ").replace("\n", " ").strip()
    value = _DRIVE_PATH_RE.sub("<本地路径>", value)
    return value[:1000] or "提取干净人声失败。"


def clean_preview_dir(settings: Settings) -> Path:
    return settings.output_dir.parent / "vocal-clean"


def _has_native_deepfilter_binary(settings: Settings) -> tuple[bool, Path | None, Path | None]:
    executable_name = "deep-filter.exe" if os.name == "nt" else "deep-filter"
    executable = settings.deepfilternet3_root / executable_name
    archive = settings.deepfilternet3_root / "DeepFilterNet3_onnx.tar.gz"
    if executable.is_file() and archive.is_file():
        return True, executable, archive
    return False, None, None


def _separation_model_ready(model: AudioSeparationModel, settings: Settings) -> bool:
    if not _runtime_python(settings).is_file():
        return False
    try:
        _model_files(model, settings)
        return True
    except AudioSeparationError:
        return False


def _enhancement_backend_ready(backend: AudioEnhancementBackend, settings: Settings) -> bool:
    if backend == AudioEnhancementBackend.deepfilternet3:
        native_ready, _, _ = _has_native_deepfilter_binary(settings)
        if native_ready:
            return True
    if not settings.audio_enhancement_python.is_file():
        return False
    try:
        _model_dir_for_backend(backend, settings)
        return True
    except AudioEnhancementError:
        return False


def get_vocal_clean_capabilities(settings: Settings) -> VocalCleanCapabilities:
    separation_models: list[str] = []
    for candidate in (AudioSeparationModel.mdx_vocals, AudioSeparationModel.mdx23c_instvoc_hq):
        if _separation_model_ready(candidate, settings):
            separation_models.append(candidate.value)

    enhancement_backends: list[str] = []
    for candidate in (AudioEnhancementBackend.deepfilternet3, AudioEnhancementBackend.mossformer2_se_48k):
        if _enhancement_backend_ready(candidate, settings):
            enhancement_backends.append(candidate.value)

    native_df_ready, _, _ = _has_native_deepfilter_binary(settings)
    separation_ready = len(separation_models) > 0
    enhancement_ready = len(enhancement_backends) > 0
    ffmpeg_available = bool(settings.ffmpeg_path and (Path(settings.ffmpeg_path).is_file() or shutil.which(settings.ffmpeg_path)))

    if separation_ready and enhancement_ready:
        recommended_mode = VocalCleanMode.separate_and_denoise
    elif separation_ready:
        recommended_mode = VocalCleanMode.separate_vocals
    elif enhancement_ready:
        recommended_mode = VocalCleanMode.denoise
    else:
        recommended_mode = VocalCleanMode.ffmpeg_basic

    return VocalCleanCapabilities(
        separation_ready=separation_ready,
        separation_models=separation_models,
        enhancement_ready=enhancement_ready,
        enhancement_backends=enhancement_backends,
        native_deepfilter_ready=native_df_ready,
        ffmpeg_available=ffmpeg_available,
        recommended_mode=recommended_mode,
    )


def validate_allowed_sample_source(
    source_path: str,
    settings: Settings,
    extra_allowed_files: set[Path] | None = None,
) -> Path:
    raw = (source_path or "").strip()
    if not raw:
        raise HTTPException(status_code=422, detail="需要指定待净化的音频文件路径。")
    try:
        candidate = Path(raw).expanduser().resolve()
    except OSError as exc:
        raise HTTPException(status_code=422, detail="音频路径无效。") from exc

    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="找不到待净化的音频文件。")
    if candidate.suffix.lower() not in _ALLOWED_AUDIO_SUFFIXES:
        raise HTTPException(status_code=422, detail="不支持净化该文件格式。")

    data_root = settings.output_dir.parent.resolve()
    allowed_roots = [
        settings.output_dir.resolve(),
        settings.voice_asset_dir.resolve(),
        (data_root / "bilibili").resolve(),
        (data_root / "inputs" / "bilibili").resolve(),
        clean_preview_dir(settings).resolve(),
    ]
    if any(root in candidate.parents for root in allowed_roots):
        return candidate
    if extra_allowed_files and candidate in extra_allowed_files:
        return candidate
    raise HTTPException(status_code=403, detail="只能净化应用托管目录或采样目录内的音频文件。")


def resolve_clean_preview_path(clean_id: str, settings: Settings) -> Path:
    if not _CLEAN_ID_RE.fullmatch(clean_id or ""):
        raise HTTPException(status_code=404, detail="净化预览音频不存在。")
    root = clean_preview_dir(settings).resolve()
    candidate = (root / f"{clean_id}.wav").resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="净化预览音频不存在。") from exc
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="净化预览音频已过期或不存在。")
    return candidate


def _prune_old_previews(root: Path, keep: int = _MAX_CACHED_PREVIEWS) -> None:
    if not root.is_dir():
        return
    try:
        files = sorted(
            (path for path in root.glob("*.wav") if path.is_file()),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        )
    except OSError:
        return
    for stale in files[keep:]:
        try:
            stale.unlink(missing_ok=True)
        except OSError:
            pass


def _run_ffmpeg(settings: Settings, args: list[str], *, error_message: str, timeout: int = 180) -> None:
    try:
        completed = subprocess.run(
            [settings.ffmpeg_path, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=_SUBPROCESS_FLAGS,
        )
    except FileNotFoundError as exc:
        raise VocalCleanError("找不到 FFmpeg，无法处理音频。") from exc
    except subprocess.TimeoutExpired as exc:
        raise VocalCleanError("音频处理超时，请缩短片段后重试。") from exc
    if completed.returncode != 0:
        detail = _safe_error(completed.stderr or error_message)
        raise VocalCleanError(f"{error_message}：{detail}")


def _run_mdx_vocals(
    source: Path,
    work_dir: Path,
    settings: Settings,
    requested_model: AudioSeparationModel | None,
) -> tuple[Path, str]:
    runtime = _runtime_python(settings)
    if not runtime.is_file():
        raise VocalCleanError("未找到音频分轨运行时，无法去除背景音乐。")

    model_candidates: list[AudioSeparationModel] = []
    if requested_model is not None:
        model_candidates.append(requested_model)
    for fallback in (AudioSeparationModel.mdx_vocals, AudioSeparationModel.mdx23c_instvoc_hq):
        if fallback not in model_candidates:
            model_candidates.append(fallback)

    chosen: tuple[AudioSeparationModel, object, Path, Path] | None = None
    last_error: str | None = None
    for candidate in model_candidates:
        try:
            spec, model_file, model_config = _model_files(candidate, settings)
            chosen = (candidate, spec, model_file, model_config)
            break
        except AudioSeparationError as exc:
            last_error = str(exc)

    if chosen is None:
        raise VocalCleanError(last_error or "本地人声分轨模型未安装。")

    _model_enum, spec, model_file, model_config = chosen
    worker = Path(__file__).resolve().parents[1] / "tools" / "run_audio_separation.py"
    if not worker.is_file():
        raise VocalCleanError("音频分轨脚本缺失，请检查软件安装。")

    canonical_stereo = work_dir / "sep-input-44k-stereo.wav"
    _run_ffmpeg(
        settings,
        ["-i", str(source), "-vn", "-map", "0:a:0", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", str(canonical_stereo)],
        error_message="无法准备人声分离所需的立体声音频",
    )

    sep_out_dir = work_dir / "sep-out"
    sep_out_dir.mkdir(parents=True, exist_ok=True)
    command = [
        str(runtime),
        str(worker),
        "--backend",
        spec.backend,
        "--input",
        str(canonical_stereo),
        "--output-dir",
        str(sep_out_dir),
        "--model-file",
        str(model_file),
        "--model-config",
        str(model_config),
        "--device",
        settings.audio_separation_device,
    ]
    with local_gpu_generation_lock:
        try:
            release_conflicting_runtimes("audio_separation", settings)
        except RuntimeError as exc:
            raise VocalCleanError(str(exc)) from exc
        try:
            completed = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
                creationflags=_SUBPROCESS_FLAGS,
            )
        except subprocess.TimeoutExpired as exc:
            raise VocalCleanError("人声分离超时，请缩短选区片段后重试。") from exc

    if completed.returncode != 0:
        raise VocalCleanError(_safe_error(completed.stderr or completed.stdout or "人声分离进程退出异常。"))

    payload = next((line for line in reversed(completed.stdout.splitlines()) if line.lstrip().startswith("{")), "")
    try:
        stems = json.loads(payload).get("stems", {})
    except json.JSONDecodeError as exc:
        raise VocalCleanError("人声分离模型未返回有效输出。") from exc

    vocals_path = Path(str(stems.get("vocals", "")))
    try:
        vocals_path.resolve().relative_to(sep_out_dir.resolve())
    except ValueError as exc:
        raise VocalCleanError("人声分离输出路径无效。") from exc
    if not vocals_path.is_file() or vocals_path.stat().st_size <= 44:
        raise VocalCleanError("未能从音频中提取出有效人声轨。")

    return vocals_path, spec.display_name


def _run_enhancement_denoise(
    source: Path,
    work_dir: Path,
    settings: Settings,
    requested_backend: AudioEnhancementBackend | None,
    preset: AudioEnhancementPreset,
) -> tuple[Path, str]:
    backend_candidates: list[AudioEnhancementBackend] = []
    if requested_backend is not None:
        backend_candidates.append(requested_backend)
    for fallback in (AudioEnhancementBackend.deepfilternet3, AudioEnhancementBackend.mossformer2_se_48k):
        if fallback not in backend_candidates:
            backend_candidates.append(fallback)

    selected_backend: AudioEnhancementBackend | None = None
    for candidate in backend_candidates:
        if _enhancement_backend_ready(candidate, settings):
            selected_backend = candidate
            break
    if selected_backend is None:
        raise VocalCleanError("未检测到可用的本地语音降噪模型。")

    prepared_48k = work_dir / "enh-input-48k-mono.wav"
    _run_ffmpeg(
        settings,
        ["-i", str(source), "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", str(prepared_48k)],
        error_message="无法准备语音降噪所需的 48kHz 音频",
    )
    denoised_path = work_dir / "enh-output.wav"

    # Prefer the zero-VRAM native deep-filter binary when available so denoising
    # does not evict an already-warmed local TTS engine from GPU memory.
    if selected_backend == AudioEnhancementBackend.deepfilternet3:
        native_ready, executable, archive = _has_native_deepfilter_binary(settings)
        if native_ready and executable is not None and archive is not None:
            df_out_dir = work_dir / "df-native"
            df_out_dir.mkdir(parents=True, exist_ok=True)
            command = [
                str(executable),
                "--model",
                str(archive),
                "--compensate-delay",
                "--output-dir",
                str(df_out_dir),
            ]
            if preset == AudioEnhancementPreset.strong:
                command.append("--pf")
            elif preset == AudioEnhancementPreset.light:
                command.extend(("--atten-lim-db", "8"))
            command.append(str(prepared_48k))
            try:
                completed = subprocess.run(
                    command,
                    check=False,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=180,
                    creationflags=_SUBPROCESS_FLAGS,
                )
            except subprocess.TimeoutExpired as exc:
                raise VocalCleanError("DeepFilterNet3 降噪超时。") from exc
            generated = df_out_dir / prepared_48k.name
            if completed.returncode != 0 or not generated.is_file() or generated.stat().st_size <= 44:
                raise VocalCleanError(_safe_error(completed.stderr or completed.stdout or "DeepFilterNet3 降噪失败。"))
            shutil.copyfile(generated, denoised_path)
            return denoised_path, f"DeepFilterNet3（{preset.value}）"

    worker = Path(__file__).resolve().parents[1] / "tools" / "run_audio_enhancement.py"
    if not worker.is_file():
        raise VocalCleanError("语音增强脚本缺失，请检查软件安装。")
    try:
        model_dir = _model_dir_for_backend(selected_backend, settings)
    except AudioEnhancementError as exc:
        raise VocalCleanError(str(exc)) from exc

    command = [
        str(settings.audio_enhancement_python),
        str(worker),
        "--backend",
        selected_backend.value,
        "--input",
        str(prepared_48k),
        "--output",
        str(denoised_path),
        "--model-dir",
        str(model_dir),
        "--preset",
        preset.value,
        "--device",
        settings.audio_enhancement_device,
    ]
    with local_gpu_generation_lock:
        try:
            release_conflicting_runtimes("audio_enhancement", settings)
        except RuntimeError as exc:
            raise VocalCleanError(str(exc)) from exc
        try:
            completed = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
                creationflags=_SUBPROCESS_FLAGS,
            )
        except subprocess.TimeoutExpired as exc:
            raise VocalCleanError("语音降噪超时，请缩短片段后重试。") from exc

    if completed.returncode != 0 or not denoised_path.is_file() or denoised_path.stat().st_size <= 44:
        raise VocalCleanError(_safe_error(completed.stderr or completed.stdout or "语音降噪进程退出异常。"))

    label = "MossFormer2_SE_48K" if selected_backend == AudioEnhancementBackend.mossformer2_se_48k else f"DeepFilterNet3（{preset.value}）"
    return denoised_path, label


def _finalize_vocal_wav(
    source: Path,
    destination: Path,
    work_dir: Path,
    settings: Settings,
    *,
    basic_filter: bool,
    trim_silence: bool,
) -> list[str]:
    notes: list[str] = []
    filters = ["highpass=f=75"]
    if basic_filter:
        filters.append("afftdn=nf=-25")
    filters.append("alimiter=limit=0.95:attack=5:release=50")

    normalized = work_dir / "final-normalized.wav"
    _run_ffmpeg(
        settings,
        [
            "-i",
            str(source),
            "-vn",
            "-map",
            "0:a:0",
            "-map_metadata",
            "-1",
            "-af",
            ",".join(filters),
            "-ac",
            "1",
            "-ar",
            "48000",
            "-c:a",
            "pcm_s16le",
            str(normalized),
        ],
        error_message="无法封装标准干净人声 WAV",
    )

    selected_output = normalized
    if trim_silence:
        trimmed = work_dir / "final-trimmed.wav"
        try:
            _run_ffmpeg(
                settings,
                [
                    "-i",
                    str(normalized),
                    "-af",
                    "silenceremove=start_periods=1:start_duration=0.08:start_threshold=-45dB:detection=peak,areverse,silenceremove=start_periods=1:start_duration=0.08:start_threshold=-45dB:detection=peak,areverse",
                    "-ac",
                    "1",
                    "-ar",
                    "48000",
                    "-c:a",
                    "pcm_s16le",
                    str(trimmed),
                ],
                error_message="静音裁剪失败",
            )
            _, trimmed_duration = probe_audio_metadata(trimmed, settings.ffmpeg_path)
            if trimmed_duration >= 0.5:
                selected_output = trimmed
                notes.append("已裁剪首尾静音")
            else:
                notes.append("静音裁剪后片段过短，已保留未裁剪版本")
        except Exception:
            notes.append("静音裁剪未生效，已保留完整有效音频")

    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".incoming.wav")
    try:
        shutil.copyfile(selected_output, temporary)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    return notes


def clean_vocal_sample(
    source_path: Path,
    *,
    settings: Settings,
    mode: VocalCleanMode = VocalCleanMode.separate_and_denoise,
    separation_model: AudioSeparationModel | None = None,
    enhancement_backend: AudioEnhancementBackend | None = None,
    enhancement_preset: AudioEnhancementPreset = AudioEnhancementPreset.light,
    trim_silence: bool = False,
) -> CleanSampleResult:
    if not source_path.is_file():
        raise VocalCleanError("待净化的音频文件不存在。")

    capabilities = get_vocal_clean_capabilities(settings)
    steps_applied: list[str] = []
    warnings: list[str] = []

    preview_root = clean_preview_dir(settings)
    preview_root.mkdir(parents=True, exist_ok=True)
    clean_id = uuid4().hex
    destination = preview_root / f"{clean_id}.wav"

    with tempfile.TemporaryDirectory(prefix="open-tts-vocal-clean-") as temp_root:
        work_dir = Path(temp_root)
        current = source_path
        use_basic_filter = False

        if mode in {VocalCleanMode.separate_vocals, VocalCleanMode.separate_and_denoise}:
            if not capabilities.separation_ready:
                raise VocalCleanError("未检测到本地人声分离模型（MDX-Net），请改选「仅轻量降噪」或「基础滤镜」。")
            current, sep_label = _run_mdx_vocals(current, work_dir, settings, separation_model)
            steps_applied.append(f"人声分离：{sep_label}")

        if mode in {VocalCleanMode.denoise, VocalCleanMode.separate_and_denoise}:
            if capabilities.enhancement_ready:
                current, enh_label = _run_enhancement_denoise(
                    current,
                    work_dir,
                    settings,
                    enhancement_backend,
                    enhancement_preset,
                )
                steps_applied.append(f"语音降噪：{enh_label}")
            elif mode == VocalCleanMode.denoise:
                use_basic_filter = True
                steps_applied.append("基础降噪：FFmpeg 语音频谱滤镜")
                warnings.append("未检测到 DeepFilterNet3 / MossFormer2 模型，已自动回退至 FFmpeg 基础降噪。")
            else:
                warnings.append("未检测到本地语音降噪模型，本次仅执行了 MDX-Net 人声分离。")

        if mode == VocalCleanMode.ffmpeg_basic:
            use_basic_filter = True
            steps_applied.append("基础净化：FFmpeg 高通与频谱降噪")

        post_notes = _finalize_vocal_wav(
            current,
            destination,
            work_dir,
            settings,
            basic_filter=use_basic_filter,
            trim_silence=trim_silence,
        )
        steps_applied.extend(post_notes)

    sample_rate, duration_seconds = probe_audio_metadata(destination, settings.ffmpeg_path)
    if duration_seconds <= 0.05:
        destination.unlink(missing_ok=True)
        raise VocalCleanError("净化后的音频为空，可能该选区中几乎没有人声。")

    _prune_old_previews(preview_root)
    return CleanSampleResult(
        clean_id=clean_id,
        mode=mode,
        audio_path=str(destination),
        audio_url=f"/v1/tts/voices/clean-preview/{clean_id}",
        sample_rate=sample_rate,
        duration_seconds=duration_seconds,
        steps_applied=steps_applied,
        warnings=warnings,
    )
