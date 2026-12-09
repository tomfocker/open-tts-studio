import time
from pathlib import Path

from fastapi.testclient import TestClient

from tts_api.config import get_settings
from tts_api.jobs import JobStore
from tts_api.main import create_app
from tts_api.projects import get_project_store
from tts_api.schemas import JobStatus, SpeechRequest


def make_tasks_client(tmp_path: Path, monkeypatch) -> TestClient:
    monkeypatch.setenv("OPEN_TTS_SETTINGS_FILE", str(tmp_path / "settings.json"))
    monkeypatch.setenv("OPEN_TTS_TASKS_FILE", str(tmp_path / "tasks.json"))
    monkeypatch.setenv("OPEN_TTS_TASK_LOG_DIR", str(tmp_path / "task-logs"))
    monkeypatch.setenv("OPEN_TTS_PROJECTS_FILE", str(tmp_path / "projects.json"))
    monkeypatch.setenv("OPEN_TTS_OUTPUT_DIR", str(tmp_path / "outputs"))
    get_settings.cache_clear()
    return TestClient(create_app())


def wait_for_task(client: TestClient, task_id: str) -> dict:
    for _ in range(100):
        tasks = client.get("/v1/tasks").json()["tasks"]
        task = next((item for item in tasks if item["id"] == task_id), None)
        if task and task["status"] in {"succeeded", "failed", "cancelled", "completed"}:
            return task
        time.sleep(0.01)
    raise AssertionError(f"Timed out waiting for task {task_id}")


def test_sync_speech_is_recorded_in_persistent_task_history(tmp_path: Path, monkeypatch):
    client = make_tasks_client(tmp_path, monkeypatch)

    response = client.post("/v1/audio/speech", json={"model": "mock-tts", "input": "同步任务记录"})

    assert response.status_code == 200
    tasks = client.get("/v1/tasks").json()["tasks"]
    speech_task = next(item for item in tasks if item["source"] == "speech")
    assert speech_task["status"] == "succeeded"
    assert speech_task["stage"] == "completed"
    assert speech_task["events"][-1]["stage"] == "completed"
    assert Path(speech_task["log_file"]).exists()
    assert len(speech_task["results"]) == 1
    assert speech_task["results"][0]["kind"] == "audio"
    assert speech_task["results"][0]["exists"] is True


def test_task_center_includes_completed_batch_projects(tmp_path: Path, monkeypatch):
    client = make_tasks_client(tmp_path, monkeypatch)
    create_response = client.post(
        "/v1/projects",
        json={
            "title": "任务中心旁白",
            "model": "mock-tts",
            "segments": [{"text": "第一段"}, {"text": "第二段"}],
        },
    )
    assert create_response.status_code == 200
    project_id = create_response.json()["id"]
    run_response = client.post(f"/v1/projects/{project_id}/run")
    assert run_response.status_code == 200

    task = wait_for_task(client, f"project:{project_id}")

    assert task["source"] == "batch_project"
    assert task["status"] == "completed"
    assert task["progress_percent"] == 100
    assert len(task["results"]) == 2
    assert all(item["kind"] == "audio" and item["exists"] for item in task["results"])


def test_failed_job_can_be_retried_from_task_api(tmp_path: Path, monkeypatch):
    client = make_tasks_client(tmp_path, monkeypatch)
    create_response = client.post("/v1/tts/jobs", json={"model": "missing-model", "input": "失败后重试"})
    assert create_response.status_code == 200
    original_id = create_response.json()["id"]
    failed = wait_for_task(client, original_id)
    assert failed["status"] == "failed"
    assert failed["retryable"] is True

    retry_response = client.post(f"/v1/tts/jobs/{original_id}/retry")

    assert retry_response.status_code == 200
    assert retry_response.json()["retry_of"] == original_id
    assert retry_response.json()["status"] in {"queued", "running", "failed"}


def test_task_center_reports_a_stopped_batch_project_as_resumable(tmp_path: Path, monkeypatch):
    client = make_tasks_client(tmp_path, monkeypatch)
    create_response = client.post(
        "/v1/projects",
        json={
            "title": "停止后继续",
            "model": "mock-tts",
            "segments": [{"text": "保留的片段"}],
        },
    )
    assert create_response.status_code == 200
    project_id = create_response.json()["id"]
    store = get_project_store()
    store.queue(project_id)
    store.cancel(project_id)

    tasks = client.get("/v1/tasks").json()["tasks"]
    task = next(item for item in tasks if item["id"] == f"project:{project_id}")

    assert task["status"] == "cancelled"
    assert task["stage"] == "cancelled"
    assert task["retryable"] is True
    assert task["cancelable"] is False


def test_force_cancelled_running_job_stays_cancelled_when_model_process_exits(tmp_path: Path):
    store = JobStore(tmp_path / "tasks.json", tmp_path / "task-logs")
    job = store.create(SpeechRequest(model="mock-tts", input="终止卡住的本地任务"))
    store.mark_running(job.id)

    cancelled = store.cancel(job.id, force_running=True)
    after_worker_error = store.mark_failed(job.id, "模型子进程已退出")

    assert cancelled.status == JobStatus.cancelled
    assert after_worker_error.status == JobStatus.cancelled
    assert after_worker_error.error == "用户终止了无响应的本地模型任务。"


def test_unified_task_delete_and_clear_cover_all_sources_while_preserving_outputs(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("OPEN_TTS_ALIGNMENT_JOBS_FILE", str(tmp_path / "alignments.json"))
    monkeypatch.setenv("OPEN_TTS_TRANSCRIPTION_JOBS_FILE", str(tmp_path / "transcriptions.json"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_ENHANCEMENT_JOBS_FILE", str(tmp_path / "enhancements.json"))
    monkeypatch.setenv("OPEN_TTS_AUDIO_SEPARATION_JOBS_FILE", str(tmp_path / "separations.json"))
    client = make_tasks_client(tmp_path, monkeypatch)

    # 1. Speech job (produces real WAV in outputs/)
    speech_resp = client.post("/v1/audio/speech", json={"model": "mock-tts", "input": "保留音频删记录"})
    assert speech_resp.status_code == 200
    speech_wav = Path(speech_resp.json()["file_path"])
    assert speech_wav.is_file()

    # 2. Batch project (cancelled terminal state)
    proj_resp = client.post(
        "/v1/projects",
        json={"title": "可清理批量项目", "model": "mock-tts", "segments": [{"text": "段落一"}]},
    )
    assert proj_resp.status_code == 200
    project_id = proj_resp.json()["id"]
    proj_store = get_project_store()
    proj_store.queue(project_id)
    proj_store.cancel(project_id)

    # 3. Transcription, alignment, enhancement, separation finished jobs
    from tts_api.alignment import AlignmentWork, get_alignment_store
    from tts_api.enhancement import AudioEnhancementWork, get_audio_enhancement_store
    from tts_api.schemas import (
        AlignmentRequest,
        AudioEnhancementBackend,
        AudioEnhancementJobRequest,
        AudioEnhancementOutput,
        TranscriptionJobRequest,
    )
    from tts_api.separation import AudioSeparationJobRequest, AudioSeparationOutput, _Work as SepWork, get_audio_separation_store
    from tts_api.transcription import TranscriptionWork, get_transcription_store

    align_store = get_alignment_store()
    align_job = align_store.create(
        AlignmentWork(
            audio_path=speech_wav,
            audio_url=speech_resp.json()["audio_url"],
            transcript="对齐文本",
            language="zh",
            granularity=AlignmentRequest(enabled=True),
            duration_seconds=1.0,
            sample_rate=24000,
            audio_sha256="a" * 64,
            transcript_sha256="b" * 64,
            cache_key="c" * 64,
            speech_job_id=None,
        ),
        get_settings(),
    )
    align_store.mark_failed(align_job.id, "模拟对齐失败")

    trans_store = get_transcription_store()
    trans_job = trans_store.create(
        TranscriptionWork(
            request=TranscriptionJobRequest(input_id="media-000001", source_file_name="sample.wav", output_format="txt"),
            input_path=speech_wav,
            file_size_bytes=128,
        )
    )
    trans_store.mark_failed(trans_job.id, "模拟转写失败")

    enh_output = tmp_path / "outputs" / "enhanced.wav"
    enh_output.write_bytes(b"RIFFdemo")
    enh_store = get_audio_enhancement_store()
    enh_job = enh_store.create(
        AudioEnhancementWork(
            request=AudioEnhancementJobRequest(
                input_id="media-000002",
                source_file_name="noisy.wav",
                backends=[AudioEnhancementBackend.deepfilternet3],
            ),
            input_path=speech_wav,
            file_size_bytes=128,
        )
    )
    enh_store.mark_completed(
        enh_job.id,
        [
            AudioEnhancementOutput(
                backend=AudioEnhancementBackend.deepfilternet3,
                model="DeepFilterNet3",
                file_path=str(enh_output),
                audio_url="/outputs/enhanced.wav",
                duration_seconds=1.0,
                sample_rate=48000,
            )
        ],
    )

    sep_output = tmp_path / "outputs" / "vocals.wav"
    sep_output.write_bytes(b"RIFFdemo")
    sep_store = get_audio_separation_store()
    sep_job = sep_store.create(
        SepWork(
            request=AudioSeparationJobRequest(input_id="media-000003", source_file_name="song.wav"),
            input_path=speech_wav,
            file_size_bytes=128,
        )
    )
    sep_store.mark_completed(
        sep_job.id,
        [
            AudioSeparationOutput(
                stem="vocals",
                file_path=str(sep_output),
                audio_url="/outputs/vocals.wav",
                duration_seconds=1.0,
                sample_rate=44100,
            )
        ],
        [],
    )

    # Also add one active queued speech job to verify it is PROTECTED from deletion!
    from tts_api.jobs import get_job_store

    active_job = get_job_store().create(SpeechRequest(model="mock-tts", input="进行中保护"))

    all_before = client.get("/v1/tasks").json()["tasks"]
    sources_before = {item["source"] for item in all_before}
    assert {"speech", "batch_project", "alignment", "transcription", "audio_enhancement", "audio_separation"} <= sources_before

    # Single delete via percent-encoded colon works on transcription & active returns 409
    del_trans = client.delete(f"/v1/tasks/transcription%3A{trans_job.id}")
    assert del_trans.status_code == 200
    del_active = client.delete(f"/v1/tasks/{active_job.id}")
    assert del_active.status_code == 409

    # Batch clear removes all remaining finished tasks across every source, skips active job
    clear_resp = client.post("/v1/tasks/clear", json={})
    assert clear_resp.status_code == 200
    clear_payload = clear_resp.json()
    assert clear_payload["removed_tasks"] == 5
    assert clear_payload["skipped_tasks"] == 0

    remaining = client.get("/v1/tasks").json()["tasks"]
    assert [item["id"] for item in remaining] == [active_job.id]

    # CRITICAL: Output audio files remain intact on disk AND visible in 成果中心 (/v1/audio-assets)!
    assert speech_wav.is_file()
    assert enh_output.is_file()
    assert sep_output.is_file()
    asset_paths = {item["file_path"] for item in client.get("/v1/audio-assets").json()["assets"]}
    assert str(speech_wav.resolve()) in asset_paths
    assert str(enh_output.resolve()) in asset_paths
    assert str(sep_output.resolve()) in asset_paths
