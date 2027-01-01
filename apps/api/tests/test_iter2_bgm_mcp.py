"""Iteration 2 targeted tests: BGM auto-ducking mixer, batch BGM merge, MCP expansion, tasks alignment."""

from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import wave

from fastapi.testclient import TestClient
import numpy as np
import pytest

from tts_api.bgm_mixer import _compute_ducking_envelope, mix_voice_with_bgm
from tts_api.config import get_settings
from tts_api.main import create_app
from tts_api.projects import get_project_store
from tts_api.schemas import BatchProjectCreate, BatchSegmentDraft, SpeechResult


def _write_pcm_wav(path: Path, samples: np.ndarray, sample_rate: int = 24000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype("<i2").tobytes()
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return path


def _make_sine(duration_s: float, freq_hz: float, amplitude: float = 0.5, sample_rate: int = 24000) -> np.ndarray:
    t = np.arange(int(round(duration_s * sample_rate)), dtype=np.float32) / float(sample_rate)
    return (amplitude * np.sin(2.0 * math.pi * freq_hz * t)).astype(np.float32)


def _configure_isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "config" / "app-settings.json"))
    monkeypatch.setenv("OPEN_TTS_VOICE_LIBRARY_FILE", str(tmp_path / "config" / "voices.json"))
    monkeypatch.setenv("OPEN_TTS_VOICE_ASSET_DIR", str(tmp_path / "voices"))
    monkeypatch.setenv("OPEN_TTS_BGM_DIR", str(tmp_path / "bgm"))
    monkeypatch.setenv("OPEN_TTS_BGM_LIBRARY_FILE", str(tmp_path / "config" / "bgm-library.json"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "config" / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_DOUBAO_DATA_DIR", str(tmp_path / "doubao-data"))
    monkeypatch.setenv("OPEN_TTS_FFMPEG_PATH", "")
    get_settings.cache_clear()
    return get_settings()


def _save_test_bgm_clip(client: TestClient, tmp_path: Path, name: str = "测试背景乐") -> dict:
    bgm_wav = _write_pcm_wav(tmp_path / "src_bgm.wav", _make_sine(1.5, 880.0, 0.35))
    with bgm_wav.open("rb") as fh:
        resp = client.post(
            "/v1/bgm",
            files={"file": ("bgm.wav", fh, "audio/wav")},
            data={"name": name, "source_name": "test.wav", "duration_seconds": "1.5"},
        )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_bgm_mixer_numpy_auto_ducking_attenuates_bgm_during_speech(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_isolated_env(monkeypatch, tmp_path)
    sr = 24000
    silent_half = np.zeros(sr, dtype=np.float32)
    speech_half = _make_sine(1.0, 440.0, amplitude=0.6, sample_rate=sr)
    voice = np.concatenate([silent_half, speech_half])
    bgm = _make_sine(2.0, 1000.0, amplitude=0.4, sample_rate=sr)

    # Direct envelope check
    env = _compute_ducking_envelope(voice, sr, ducking_db=14.0)
    assert float(np.mean(env[: int(sr * 0.8)])) > 0.95
    assert float(np.mean(env[int(sr * 1.3) : int(sr * 1.9)])) < 0.30

    voice_path = _write_pcm_wav(tmp_path / "voice.wav", voice, sr)
    bgm_path = _write_pcm_wav(tmp_path / "bgm.wav", bgm, sr)

    res = mix_voice_with_bgm(
        voice_path=voice_path,
        bgm_path=bgm_path,
        settings=settings,
        output_format="wav",
        title_hint="duck-test",
        bgm_volume_db=-6.0,
        ducking_enabled=True,
        ducking_db=14.0,
        fade_in_ms=0,
        fade_out_ms=0,
    )
    assert res["engine"] == "numpy"
    assert res["ducking_applied"] is True
    out_path = Path(str(res["file_path"]))
    assert out_path.is_file()

    # Read mixed PCM and isolate BGM energy by subtracting original voice
    with wave.open(str(out_path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    mixed = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    bgm_residual = mixed - voice[: mixed.size]
    rms_silent_region = float(np.sqrt(np.mean(bgm_residual[int(sr * 0.2) : int(sr * 0.8)] ** 2)))
    rms_speech_region = float(np.sqrt(np.mean(bgm_residual[int(sr * 1.3) : int(sr * 1.9)] ** 2)))
    assert rms_silent_region > rms_speech_region * 2.5


def test_bgm_mix_endpoint_and_validation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_isolated_env(monkeypatch, tmp_path)
    app = create_app()
    client = TestClient(app)

    clip = _save_test_bgm_clip(client, tmp_path, name="温柔钢琴")
    voice_path = _write_pcm_wav(settings.output_dir / "sample_voice.wav", _make_sine(1.0, 320.0, 0.5))

    resp = client.post(
        "/v1/bgm/mix",
        json={
            "bgm_clip_id": clip["id"],
            "voice_audio_url": "/outputs/sample_voice.wav",
            "output_format": "wav",
            "bgm_volume_db": -10.0,
            "ducking_enabled": True,
            "ducking_db": 12.0,
            "title_hint": "接口混音测试",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ducking_applied"] is True
    assert body["audio_url"].startswith("/outputs/")
    assert Path(body["file_path"]).is_file()

    # Missing clip -> 404
    missing = client.post(
        "/v1/bgm/mix",
        json={"bgm_clip_id": "nonexistent-clip", "voice_file_path": str(voice_path)},
    )
    assert missing.status_code == 404

    # Path traversal via /outputs/.. -> 400/422
    traversal = client.post(
        "/v1/bgm/mix",
        json={"bgm_clip_id": clip["id"], "voice_audio_url": "/outputs/../../etc/passwd"},
    )
    assert traversal.status_code in {400, 422}


def test_batch_merge_with_bgm_ducking(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_isolated_env(monkeypatch, tmp_path)
    app = create_app()
    client = TestClient(app)

    clip = _save_test_bgm_clip(client, tmp_path, name="有声书配乐")
    store = get_project_store()
    project = store.create(
        BatchProjectCreate(
            title="有声书混音测试",
            model="indextts2",
            segments=[
                BatchSegmentDraft(text="第一章，雨夜来客。"),
                BatchSegmentDraft(text="门外传来了轻轻的敲门声。"),
            ],
        )
    )
    for idx, seg in enumerate(project.segments):
        seg_wav = _write_pcm_wav(settings.output_dir / f"seg_{idx}.wav", _make_sine(0.6, 300.0 + idx * 80, 0.5))
        store.mark_segment_succeeded(
            project.id,
            seg.id,
            SpeechResult(
                model="indextts2",
                file_path=str(seg_wav),
                audio_url=f"/outputs/{seg_wav.name}",
                sample_rate=24000,
                duration_seconds=0.6,
            ),
        )
    store.mark_finished(project.id)

    resp = client.post(
        f"/v1/projects/{project.id}/merge",
        json={
            "pause_ms": 200,
            "normalize_loudness": False,
            "trim_silence": False,
            "output_format": "wav",
            "generate_srt": True,
            "bgm_clip_id": clip["id"],
            "bgm_volume_db": -14.0,
            "bgm_ducking_enabled": True,
            "bgm_ducking_db": 10.0,
        },
    )
    assert resp.status_code == 200, resp.text
    merged = resp.json()
    assert merged["bgm_mixed"] is True
    assert Path(merged["file_path"]).is_file()
    assert merged["srt_path"] and Path(merged["srt_path"]).is_file()
    assert "第一章" in Path(merged["srt_path"]).read_text(encoding="utf-8")


def _mcp_call(client: TestClient, method: str, params: dict | None = None, req_id: int = 1) -> dict:
    resp = client.post(
        "/mcp/",
        json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_mcp_iter2_tools_end_to_end(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    settings = _configure_isolated_env(monkeypatch, tmp_path)
    app = create_app()
    client = TestClient(app)

    # 1. Verify all 19 tools are listed
    tools_res = _mcp_call(client, "tools/list")
    tool_names = {t["name"] for t in tools_res["result"]["tools"]}
    expected_new = {
        "release_model_runtime",
        "cancel_job",
        "retry_job",
        "create_batch_project",
        "merge_batch_project",
        "clean_voice_sample",
        "list_bgm_clips",
        "mix_audio_with_bgm",
    }
    assert expected_new.issubset(tool_names)
    assert len(tool_names) >= 19

    # 2. release_model_runtime
    rel_res = _mcp_call(client, "tools/call", {"name": "release_model_runtime", "arguments": {"model_id": "all"}})
    assert not rel_res["result"].get("isError")
    rel_data = json.loads(rel_res["result"]["content"][0]["text"])
    assert "workers" in rel_data

    # 3. list_bgm_clips + mix_audio_with_bgm
    clip = _save_test_bgm_clip(client, tmp_path, name="古风笛声")
    list_res = _mcp_call(client, "tools/call", {"name": "list_bgm_clips", "arguments": {"query": "古风"}})
    list_data = json.loads(list_res["result"]["content"][0]["text"])
    assert list_data["total"] == 1
    assert list_data["clips"][0]["id"] == clip["id"]

    voice_path = _write_pcm_wav(settings.output_dir / "mcp_voice.wav", _make_sine(0.8, 360.0, 0.5))
    mix_res = _mcp_call(
        client,
        "tools/call",
        {
            "name": "mix_audio_with_bgm",
            "arguments": {
                "bgm_clip_id": clip["id"],
                "voice_file_path": str(voice_path),
                "output_format": "wav",
                "ducking_enabled": True,
            },
        },
    )
    assert not mix_res["result"].get("isError"), mix_res
    mix_data = json.loads(mix_res["result"]["content"][0]["text"])
    assert Path(mix_data["file_path"]).is_file()
    assert mix_data["ducking_applied"] is True

    # 4. create_batch_project + get_job_status(batch_project) + merge_batch_project
    create_res = _mcp_call(
        client,
        "tools/call",
        {
            "name": "create_batch_project",
            "arguments": {
                "title": "MCP批量项目",
                "model": "doubao-web",
                "auto_start": False,
                "segments": [{"text": "测试段落一"}, {"text": "测试段落二"}],
            },
        },
    )
    assert not create_res["result"].get("isError"), create_res
    proj_data = json.loads(create_res["result"]["content"][0]["text"])
    pid = proj_data["project_id"]

    status_res = _mcp_call(
        client,
        "tools/call",
        {"name": "get_job_status", "arguments": {"kind": "batch_project", "job_id": pid}},
    )
    assert not status_res["result"].get("isError"), status_res
    st_data = json.loads(status_res["result"]["content"][0]["text"])
    assert st_data["id"] == pid
    assert st_data["total_segments"] == 2

    # Populate segment audio so merge_batch_project succeeds
    store = get_project_store()
    proj = store.get(pid)
    assert proj is not None
    for idx, seg in enumerate(proj.segments):
        w = _write_pcm_wav(settings.output_dir / f"mcp_seg_{idx}.wav", _make_sine(0.4, 330.0, 0.4))
        store.mark_segment_succeeded(
            pid,
            seg.id,
            SpeechResult(
                model="doubao-web",
                file_path=str(w),
                audio_url=f"/outputs/{w.name}",
                sample_rate=24000,
                duration_seconds=0.4,
            ),
        )
    store.mark_finished(pid)

    merge_res = _mcp_call(
        client,
        "tools/call",
        {
            "name": "merge_batch_project",
            "arguments": {
                "project_id": pid,
                "output_format": "wav",
                "normalize_loudness": False,
                "trim_silence": False,
                "bgm_clip_id": clip["id"],
            },
        },
    )
    assert not merge_res["result"].get("isError"), merge_res
    merge_data = json.loads(merge_res["result"]["content"][0]["text"])
    assert merge_data["bgm_mixed"] is True
    assert Path(merge_data["file_path"]).is_file()

    # 5. clean_voice_sample (quality inspect mode)
    clean_res = _mcp_call(
        client,
        "tools/call",
        {"name": "clean_voice_sample", "arguments": {"file_path": str(voice_path), "run_clean": False}},
    )
    assert not clean_res["result"].get("isError"), clean_res
    clean_data = json.loads(clean_res["result"]["content"][0]["text"])
    assert "quality" in clean_data


def test_tasks_endpoint_handles_provision_and_ebook_cleanly(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_isolated_env(monkeypatch, tmp_path)
    app = create_app()
    client = TestClient(app)

    resp = client.get("/v1/tasks")
    assert resp.status_code == 200, resp.text
    assert isinstance(resp.json().get("tasks"), list)
