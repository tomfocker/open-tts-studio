from __future__ import annotations

import io
from pathlib import Path
import wave

from fastapi.testclient import TestClient

from tts_api.config import Settings, get_settings
from tts_api.main import create_app


def _make_wav_bytes(duration_seconds: float = 1.5, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * int(duration_seconds * sample_rate))
    return buf.getvalue()


def test_bgm_library_save_list_rename_stream_and_delete(tmp_path: Path, monkeypatch):
    bgm_dir = tmp_path / "data" / "bgm"
    bgm_lib = tmp_path / "data" / "config" / "bgm-library.json"
    test_settings = Settings(bgm_dir=bgm_dir, bgm_library_file=bgm_lib)
    monkeypatch.setattr("tts_api.routes.bgm.get_settings", lambda: test_settings)

    client = TestClient(create_app())

    # Empty initially
    res = client.get("/v1/bgm")
    assert res.status_code == 200
    assert res.json() == {"clips": []}

    # Reject invalid WAV payload
    bad = client.post(
        "/v1/bgm",
        files={"file": ("broken.wav", b"not-a-wav", "audio/wav")},
        data={"name": "坏文件"},
    )
    assert bad.status_code == 400

    # Save valid trimmed WAV clip
    wav_bytes = _make_wav_bytes(1.5, 16000)
    created = client.post(
        "/v1/bgm",
        files={"file": ("chorus.wav", wav_bytes, "audio/wav")},
        data={
            "name": "温暖钢琴·副歌",
            "source_name": "warm-piano",
            "source_trim_start_seconds": "10.2",
            "source_trim_end_seconds": "11.7",
        },
    )
    assert created.status_code == 201, created.text
    clip = created.json()
    assert clip["name"] == "温暖钢琴·副歌"
    assert clip["source_name"] == "warm-piano"
    assert clip["duration_seconds"] == 1.5
    assert clip["file_size_bytes"] == len(wav_bytes)
    assert Path(clip["file_path"]).is_file()
    assert Path(clip["file_path"]).parent == bgm_dir

    # List returns saved clip
    listed = client.get("/v1/bgm").json()["clips"]
    assert len(listed) == 1
    assert listed[0]["id"] == clip["id"]

    # Stream returns exact WAV bytes
    streamed = client.get(clip["audio_url"])
    assert streamed.status_code == 200
    assert streamed.content == wav_bytes

    # Rename persists
    renamed = client.patch(f"/v1/bgm/{clip['id']}", json={"name": "暖心片头配乐"})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "暖心片头配乐"

    # Delete removes both metadata and file on disk
    deleted = client.delete(f"/v1/bgm/{clip['id']}")
    assert deleted.status_code == 200
    assert not Path(clip["file_path"]).exists()
    assert client.get("/v1/bgm").json() == {"clips": []}
