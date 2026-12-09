from __future__ import annotations

import os
from pathlib import Path
import time

import pytest

from tts_api.audio import write_sine_wav
from tts_api.config import (
    WORKSPACE_ROOT,
    Settings,
    resolve_deepfilternet3_native,
    serialize_settings,
)
from tts_api.enhancement import (
    AudioEnhancementError,
    _model_dir_for_backend,
    get_audio_enhancement_runner,
    get_audio_enhancement_store,
)
from tts_api.schemas import (
    AudioEnhancementBackend,
    AudioEnhancementJobRequest,
    AudioEnhancementPreset,
)
from tts_api.vocal_cleaner import get_vocal_clean_capabilities


def _exe_name() -> str:
    return "deep-filter.exe" if os.name == "nt" else "deep-filter"


def _wait_terminal(settings: Settings, job_id: str, timeout: float = 15.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = get_audio_enhancement_store(settings).get(job_id)
        if job and job.status.value not in {"queued", "running"}:
            return job
        time.sleep(0.03)
    raise AssertionError("audio enhancement job did not finish in time")


def test_resolve_deepfilternet3_native_prefers_user_dir_and_falls_back_to_bundled(tmp_path: Path):
    user_root = tmp_path / "user-models" / "DeepFilterNet3"
    bundled_root = tmp_path / "bundled"
    bundled_df = bundled_root / "DeepFilterNet3"
    bundled_df.mkdir(parents=True)
    (bundled_df / _exe_name()).write_bytes(b"bundled-exe")
    (bundled_df / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"bundled-tar")

    settings = Settings(
        audio_enhancement_python=tmp_path / "missing-python.exe",
        deepfilternet3_root=user_root,
        mossformer2_se_root=tmp_path / "missing-moss",
        bundled_models_root=bundled_root,
    )

    exe, archive, is_bundled = resolve_deepfilternet3_native(settings)
    assert exe == bundled_df / _exe_name()
    assert archive == bundled_df / "DeepFilterNet3_onnx.tar.gz"
    assert is_bundled is True

    # serialize_settings marks DeepFilterNet3 & overall enhancement ready without MossFormer2 or Python runtime.
    payload = serialize_settings(settings)
    assert payload["audio_enhancement_runtime_installed"] is False
    assert payload["deepfilternet3_native_ready"] is True
    assert payload["deepfilternet3_bundled"] is True
    assert payload["deepfilternet3_model_installed"] is True
    assert payload["deepfilternet3_ready"] is True
    assert payload["mossformer2_ready"] is False
    assert payload["audio_enhancement_ready"] is True

    # vocal_cleaner inherits the bundled fallback automatically.
    caps = get_vocal_clean_capabilities(settings)
    assert caps.enhancement_ready is True
    assert caps.native_deepfilter_ready is True
    assert "deepfilternet3" in caps.enhancement_backends

    # User-installed native DeepFilterNet3 takes precedence over bundled copy.
    user_root.mkdir(parents=True)
    (user_root / _exe_name()).write_bytes(b"user-exe")
    (user_root / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"user-tar")

    exe2, archive2, is_bundled2 = resolve_deepfilternet3_native(settings)
    assert exe2 == user_root / _exe_name()
    assert archive2 == user_root / "DeepFilterNet3_onnx.tar.gz"
    assert is_bundled2 is False
    assert serialize_settings(settings)["deepfilternet3_bundled"] is False


def test_model_dir_for_backend_accepts_native_and_bundled_deepfilternet3(tmp_path: Path):
    bundled_root = tmp_path / "bundled"
    bundled_df = bundled_root / "DeepFilterNet3"
    bundled_df.mkdir(parents=True)
    (bundled_df / _exe_name()).write_bytes(b"exe")
    (bundled_df / "DeepFilterNet3_onnx.tar.gz").write_bytes(b"tar")

    settings = Settings(
        audio_enhancement_python=tmp_path / "missing-python.exe",
        deepfilternet3_root=tmp_path / "missing-user-df3",
        mossformer2_se_root=tmp_path / "missing-moss",
        bundled_models_root=bundled_root,
    )

    assert _model_dir_for_backend(AudioEnhancementBackend.deepfilternet3, settings) == bundled_df
    with pytest.raises(AudioEnhancementError):
        _model_dir_for_backend(AudioEnhancementBackend.mossformer2_se_48k, settings)


def test_enhancement_runner_executes_native_deepfilternet3_without_python_runtime(tmp_path: Path, monkeypatch):
    bundled_root = tmp_path / "bundled"
    bundled_df = bundled_root / "DeepFilterNet3"
    bundled_df.mkdir(parents=True)
    fake_exe = bundled_df / _exe_name()
    fake_archive = bundled_df / "DeepFilterNet3_onnx.tar.gz"
    fake_exe.write_bytes(b"exe")
    fake_archive.write_bytes(b"tar")

    settings = Settings(
        output_dir=tmp_path / "outputs",
        audio_enhancement_jobs_file=tmp_path / "config" / "audio-enhancements.json",
        audio_enhancement_input_dir=tmp_path / "inputs",
        audio_enhancement_work_dir=tmp_path / "work",
        audio_enhancement_python=tmp_path / "nonexistent-python.exe",
        deepfilternet3_root=tmp_path / "missing-user-df3",
        mossformer2_se_root=tmp_path / "missing-moss",
        bundled_models_root=bundled_root,
    )
    input_id = "c" * 32
    settings.audio_enhancement_input_dir.mkdir(parents=True)
    write_sine_wav(settings.audio_enhancement_input_dir / f"{input_id}.wav", sample_rate=48000, duration_seconds=0.3)

    runner = get_audio_enhancement_runner(settings)
    captured_commands: list[list[str]] = []

    def fake_convert(_source, destination, _settings):
        destination.parent.mkdir(parents=True, exist_ok=True)
        write_sine_wav(destination, sample_rate=48000, duration_seconds=0.3)

    class FakePopen:
        def __init__(self, command, **_kwargs):
            captured_commands.append(list(command))
            out_dir = Path(command[command.index("--output-dir") + 1])
            src = Path(command[-1])
            write_sine_wav(out_dir / src.name, sample_rate=48000, duration_seconds=0.3)
            self.returncode = 0

        def communicate(self):
            return "", ""

        def poll(self):
            return self.returncode

    monkeypatch.setattr(runner, "_convert_to_canonical_wav", fake_convert)
    monkeypatch.setattr("tts_api.enhancement.subprocess.Popen", FakePopen)

    # Light preset passes --atten-lim-db 8 without touching Python runtime.
    job_light = runner.enqueue(
        AudioEnhancementJobRequest(
            input_id=input_id,
            source_file_name="clip-light.wav",
            backends=[AudioEnhancementBackend.deepfilternet3],
            preset=AudioEnhancementPreset.light,
        )
    )
    finished_light = _wait_terminal(settings, job_light.id)
    assert finished_light.status.value == "completed", finished_light.error
    assert len(finished_light.outputs) == 1
    assert captured_commands[-1][0] == str(fake_exe)
    assert "--compensate-delay" in captured_commands[-1]
    assert "--atten-lim-db" in captured_commands[-1]
    assert "8" in captured_commands[-1]
    assert "--pf" not in captured_commands[-1]

    # Strong preset passes --pf.
    job_strong = runner.enqueue(
        AudioEnhancementJobRequest(
            input_id=input_id,
            source_file_name="clip-strong.wav",
            backends=[AudioEnhancementBackend.deepfilternet3],
            preset=AudioEnhancementPreset.strong,
        )
    )
    finished_strong = _wait_terminal(settings, job_strong.id)
    assert finished_strong.status.value == "completed", finished_strong.error
    assert "--pf" in captured_commands[-1]
    assert "--atten-lim-db" not in captured_commands[-1]

    # Requesting MossFormer2 still validates audio_enhancement_python and fails cleanly when absent.
    job_moss = runner.enqueue(
        AudioEnhancementJobRequest(
            input_id=input_id,
            source_file_name="clip-moss.wav",
            backends=[AudioEnhancementBackend.mossformer2_se_48k],
            preset=AudioEnhancementPreset.standard,
        )
    )
    finished_moss = _wait_terminal(settings, job_moss.id)
    assert finished_moss.status.value == "failed"
    assert "语音增强 Python 运行时" in (finished_moss.error or "")


def test_real_bundled_deepfilternet3_binary_end_to_end_smoke(tmp_path: Path, monkeypatch):
    """Run the real prepared bundled deep-filter.exe end-to-end when present."""

    bundled_root = WORKSPACE_ROOT / "apps" / "desktop" / ".runtime" / "bundled-models"
    real_exe = bundled_root / "DeepFilterNet3" / _exe_name()
    real_archive = bundled_root / "DeepFilterNet3" / "DeepFilterNet3_onnx.tar.gz"
    if not (real_exe.is_file() and real_archive.is_file()):
        pytest.skip("Bundled DeepFilterNet3 binary not prepared in .runtime/bundled-models")

    monkeypatch.setenv("OPEN_TTS_BUNDLED_MODELS_ROOT", str(bundled_root))
    settings = Settings(
        output_dir=tmp_path / "outputs",
        audio_enhancement_jobs_file=tmp_path / "config" / "audio-enhancements.json",
        audio_enhancement_input_dir=tmp_path / "inputs",
        audio_enhancement_work_dir=tmp_path / "work",
        audio_enhancement_python=tmp_path / "missing-python.exe",
        deepfilternet3_root=tmp_path / "empty-user-df3",
        mossformer2_se_root=tmp_path / "missing-moss",
        bundled_models_root=bundled_root,
    )
    input_id = "d" * 32
    settings.audio_enhancement_input_dir.mkdir(parents=True)
    source_wav = settings.audio_enhancement_input_dir / f"{input_id}.wav"
    write_sine_wav(source_wav, sample_rate=48000, duration_seconds=0.5)

    runner = get_audio_enhancement_runner(settings)
    # Bypass ffmpeg conversion so the test depends strictly on the native deep-filter binary.
    monkeypatch.setattr(
        runner,
        "_convert_to_canonical_wav",
        lambda src, dst, _cfg: (dst.parent.mkdir(parents=True, exist_ok=True), dst.write_bytes(src.read_bytes())),
    )

    job = runner.enqueue(
        AudioEnhancementJobRequest(
            input_id=input_id,
            source_file_name="real-smoke.wav",
            backends=[AudioEnhancementBackend.deepfilternet3],
            preset=AudioEnhancementPreset.light,
        )
    )
    completed = _wait_terminal(settings, job.id, timeout=30.0)
    assert completed.status.value == "completed", completed.error
    assert len(completed.outputs) == 1
    out_file = Path(completed.outputs[0].file_path)
    assert out_file.is_file() and out_file.stat().st_size > 1000
    assert completed.outputs[0].sample_rate == 48000
    assert completed.outputs[0].duration_seconds == pytest.approx(0.5, abs=0.1)
