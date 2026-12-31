from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
import queue
import threading
from pathlib import Path
from typing import Callable
from uuid import uuid4

from tts_api.config import Settings, get_settings
from tts_api.schemas import AlignmentJobInfo, JobInfo, JobStatus, SpeechRequest, SpeechResult, TaskEvent, utc_now


MAX_STORED_JOBS = 200
MAX_STORED_EVENTS = 80
CLOUD_TTS_MODEL_IDS = frozenset({"doubao-web"})


def is_cloud_tts_request(request: SpeechRequest) -> bool:
    """Return whether a request can run without the local GPU queue.

    Cloud providers may still apply their own rate limiting, but they must not
    sit behind an unrelated local model inference just because both jobs are
    visible in the same task center.
    """

    return request.model in CLOUD_TTS_MODEL_IDS


class JobStore:
    """Persistent recent job history with small, human-readable diagnostic logs."""

    def __init__(self, tasks_file: Path, log_dir: Path):
        self.tasks_file = tasks_file
        self.log_dir = log_dir
        self._lock = threading.RLock()

    def list(self, limit: int = 100) -> list[JobInfo]:
        with self._lock:
            jobs = sorted(self._load().values(), key=lambda job: job.created_at, reverse=True)
            return jobs[:limit]

    def get(self, job_id: str) -> JobInfo | None:
        with self._lock:
            return self._load().get(job_id)

    def clear_terminal(self) -> dict[str, int]:
        """Remove finished speech-job records and their diagnostic logs.

        Generated audio files are intentionally retained, and queued/running
        jobs are never removed while the local runner may still reference them.
        """
        with self._lock:
            jobs = self._load()
            terminal_statuses = {JobStatus.succeeded, JobStatus.failed, JobStatus.cancelled}
            removed = [job for job in jobs.values() if job.status in terminal_statuses]
            retained = {job_id: job for job_id, job in jobs.items() if job.status not in terminal_statuses}
            self._save(retained)

            removed_logs = 0
            for job in removed:
                if not job.log_file:
                    continue
                try:
                    log_path = Path(job.log_file)
                    if log_path.is_file():
                        log_path.unlink()
                        removed_logs += 1
                except OSError:
                    continue

            return {
                "removed_jobs": len(removed),
                "removed_logs": removed_logs,
                "retained_active_jobs": len(retained),
            }

    def delete_terminal(self, job_id: str) -> dict[str, int | str]:
        """Remove one finished job record without touching its audio file."""
        with self._lock:
            jobs = self._load()
            job = jobs.get(job_id)
            if job is None:
                raise KeyError(job_id)
            if job.status not in {JobStatus.succeeded, JobStatus.failed, JobStatus.cancelled}:
                raise RuntimeError("进行中的任务不能移除记录。")
            jobs.pop(job_id, None)
            self._save(jobs)
            removed_logs = 0
            if job.log_file:
                try:
                    log_path = Path(job.log_file)
                    if log_path.is_file():
                        log_path.unlink()
                        removed_logs = 1
                except OSError:
                    pass
            return {"job_id": job_id, "removed_logs": removed_logs}

    def create(self, request: SpeechRequest, retry_of: str | None = None, source: str = "speech") -> JobInfo:
        with self._lock:
            job_id = uuid4().hex
            job = JobInfo(
                id=job_id,
                status=JobStatus.queued,
                request=request,
                source=source,
                log_file=str(self.log_dir / f"{job_id}.log"),
                retry_of=retry_of,
            )
            return self._update(
                job,
                TaskEvent(
                    stage="queued",
                    message="任务已进入云端合成队列。" if is_cloud_tts_request(request) else "任务已进入本地串行队列。",
                ),
            )

    def mark_running(self, job_id: str) -> JobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == JobStatus.cancelled:
                return job
            return self._update(
                job.model_copy(update={"status": JobStatus.running, "stage": "validating", "progress_percent": 5, "started_at": utc_now()}),
                TaskEvent(stage="validating", message="正在校验请求、模型能力与本地配置。"),
            )

    def report_progress(self, job_id: str, stage: str, progress_percent: int, message: str) -> JobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status != JobStatus.running:
                return job
            return self._update(
                job.model_copy(update={"stage": stage, "progress_percent": max(0, min(99, progress_percent))}),
                TaskEvent(stage=stage, message=message),
            )

    def mark_succeeded(self, job_id: str, result: SpeechResult) -> JobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == JobStatus.cancelled:
                return job
            return self._update(
                job.model_copy(
                    update={
                        "status": JobStatus.succeeded,
                        "stage": "completed",
                        "progress_percent": 100,
                        "result": result,
                        "error": None,
                        "completed_at": utc_now(),
                    }
                ),
                TaskEvent(stage="completed", message="音频已生成并写入输出目录。"),
            )

    def attach_alignment(self, job_id: str, alignment_job: AlignmentJobInfo) -> JobInfo:
        """Reflect post-TTS alignment progress in the existing speech job.

        Alignment task records stay separate and safe to persist; this method
        copies only the public status/result fields that belong in the normal
        speech response.
        """

        from tts_api.alignment import with_alignment

        with self._lock:
            job = self._require(job_id)
            if job.result is None:
                return job
            updated_result = with_alignment(job.result, alignment_job)
            if alignment_job.status.value == "completed":
                stage, message, level = "alignment_completed", "旁白本地强制对齐已完成。", "info"
            elif alignment_job.status.value == "failed":
                stage, message, level = "alignment_failed", "旁白本地强制对齐失败；音频生成结果仍可用。", "error"
            elif alignment_job.status.value == "cancelled":
                stage, message, level = "alignment_cancelled", "旁白本地强制对齐已取消。", "info"
            else:
                stage, message, level = "alignment_pending", "旁白音频已生成，正在排队进行本地强制对齐。", "info"
            return self._update(job.model_copy(update={"result": updated_result}), TaskEvent(stage=stage, message=message, level=level))

    def mark_failed(self, job_id: str, error: str) -> JobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == JobStatus.cancelled:
                return job
            return self._update(
                job.model_copy(
                    update={
                        "status": JobStatus.failed,
                        "stage": "failed",
                        "error": error,
                        "completed_at": utc_now(),
                    }
                ),
                TaskEvent(stage="failed", message=error, level="error"),
            )

    def cancel(self, job_id: str, force_running: bool = False) -> JobInfo:
        with self._lock:
            job = self._require(job_id)
            if job.status == JobStatus.cancelled:
                return job
            if job.status == JobStatus.running and force_running:
                return self._update(
                    job.model_copy(
                        update={
                            "status": JobStatus.cancelled,
                            "stage": "cancelled",
                            "error": "用户终止了无响应的本地模型任务。",
                            "completed_at": utc_now(),
                        }
                    ),
                    TaskEvent(stage="cancelled", message="已终止当前模型任务，并请求释放显存。", level="error"),
                )
            if job.status != JobStatus.queued:
                raise RuntimeError("任务已经开始执行，不能安全中断当前模型推理。")
            return self._update(
                job.model_copy(
                    update={
                        "status": JobStatus.cancelled,
                        "stage": "cancelled",
                        "completed_at": utc_now(),
                    }
                ),
                TaskEvent(stage="cancelled", message="排队任务已取消。"),
            )

    def recover_after_restart(self) -> list[str]:
        """Resume queued work and make interrupted inference safely retryable."""
        with self._lock:
            jobs = self._load()
            queued_job_ids: list[str] = []
            changed = False
            for job in jobs.values():
                if job.status == JobStatus.queued:
                    queued_job_ids.append(job.id)
                    continue
                if job.status != JobStatus.running:
                    continue
                error = "本地服务已重启，无法确认正在执行的模型推理是否完成，请重试该任务。"
                event = TaskEvent(stage="interrupted", message=error, level="error")
                recovered = job.model_copy(
                    update={
                        "status": JobStatus.failed,
                        "stage": "interrupted",
                        "error": error,
                        "completed_at": event.occurred_at,
                        "events": [*job.events, event][-MAX_STORED_EVENTS:],
                    }
                )
                jobs[recovered.id] = recovered
                self._append_log(recovered, event)
                changed = True
            if changed:
                self._save(jobs)
            return sorted(queued_job_ids, key=lambda job_id: jobs[job_id].created_at)

    def _require(self, job_id: str) -> JobInfo:
        job = self._load().get(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    def _update(self, job: JobInfo, event: TaskEvent | None = None) -> JobInfo:
        events = list(job.events)
        if event is not None:
            events = [*events, event][-MAX_STORED_EVENTS:]
        updated = job.model_copy(update={"events": events})
        jobs = self._load()
        jobs[updated.id] = updated
        self._save(jobs)
        if event is not None:
            self._append_log(updated, event)
        return updated

    def _append_log(self, job: JobInfo, event: TaskEvent) -> None:
        if not job.log_file:
            return
        try:
            log_path = Path(job.log_file)
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as handle:
                handle.write(f"{event.occurred_at.isoformat()} [{event.level}] {event.stage}: {event.message}\n")
        except OSError:
            return

    def _load(self) -> dict[str, JobInfo]:
        if not self.tasks_file.exists():
            return {}
        try:
            payload = json.loads(self.tasks_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        raw_jobs = payload.get("jobs", []) if isinstance(payload, dict) else []
        jobs: dict[str, JobInfo] = {}
        for raw in raw_jobs:
            try:
                job = JobInfo.model_validate(raw)
            except Exception:
                continue
            jobs[job.id] = job
        return jobs

    def _save(self, jobs: dict[str, JobInfo]) -> None:
        recent = sorted(jobs.values(), key=lambda job: job.created_at, reverse=True)[:MAX_STORED_JOBS]
        self.tasks_file.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.tasks_file.with_name(f"{self.tasks_file.name}.{uuid4().hex}.tmp")
        try:
            tmp_path.write_text(
                json.dumps({"jobs": [job.model_dump(mode="json") for job in recent]}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            os.replace(tmp_path, self.tasks_file)
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass


class JobRunner:
    """Keep local GPU work serialized while letting cloud synthesis run separately."""

    def __init__(self, store: JobStore, synthesize: Callable[..., SpeechResult]):
        self.store = store
        self.synthesize = synthesize
        self._queue: queue.Queue[str] = queue.Queue()
        self._lock = threading.Lock()
        self._worker: threading.Thread | None = None
        # Request admission inside the Doubao adapter remains rate-limited and
        # cookie-aware. Two concurrent result workers prevent a slow cloud
        # response from blocking a local GPU job or the next admitted request.
        self._cloud_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="open-tts-cloud-job")
        for job_id in self.store.recover_after_restart():
            job = self.store.get(job_id)
            if job is not None and is_cloud_tts_request(job.request):
                self._cloud_executor.submit(self._run_job, job_id)
            else:
                self._queue.put(job_id)
        if not self._queue.empty():
            self._start_worker_if_needed()

    def enqueue(self, request: SpeechRequest, retry_of: str | None = None, source: str = "speech") -> JobInfo:
        job = self.store.create(request, retry_of=retry_of, source=source)
        if is_cloud_tts_request(request):
            self._cloud_executor.submit(self._run_job, job.id)
        else:
            self._queue.put(job.id)
            self._start_worker_if_needed()

        return job

    def _start_worker_if_needed(self) -> None:
        with self._lock:
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._drain, name="open-tts-job-runner", daemon=True)
                self._worker.start()

    def retry(self, job_id: str) -> JobInfo:
        job = self.store.get(job_id)
        if job is None:
            raise KeyError(job_id)
        if job.status not in {JobStatus.failed, JobStatus.cancelled}:
            raise RuntimeError("仅失败或已取消的任务可以重试。")
        return self.enqueue(job.request, retry_of=job.id, source=job.source)

    def cancel(self, job_id: str, force_running: bool = False) -> JobInfo:
        return self.store.cancel(job_id, force_running=force_running)

    def _drain(self) -> None:
        while True:
            try:
                job_id = self._queue.get_nowait()
            except queue.Empty:
                return
            try:
                self._run_job(job_id)
            finally:
                self._queue.task_done()

    def _run_job(self, job_id: str) -> None:
        job = self.store.get(job_id)
        if job is None or job.status == JobStatus.cancelled:
            return
        self.store.mark_running(job_id)
        try:
            result = self.synthesize(
                job.request,
                progress_reporter=lambda stage, progress, message: self.store.report_progress(
                    job_id, stage, progress, message
                ),
            )
        except Exception as exc:
            self.store.mark_failed(job_id, str(exc))
        else:
            from tts_api.alignment import schedule_alignment

            result, _alignment_job = schedule_alignment(job.request, result, job_id, settings=get_settings())
            self.store.mark_succeeded(job_id, result)
            if _alignment_job is not None:
                from tts_api.alignment import get_alignment_store

                latest = get_alignment_store(get_settings()).get(_alignment_job.id) or _alignment_job
                self.store.attach_alignment(job_id, latest)


_job_stores: dict[str, JobStore] = {}
_job_runners: dict[str, JobRunner] = {}


def get_job_store(settings: Settings | None = None) -> JobStore:
    active_settings = settings or get_settings()
    key = str(active_settings.tasks_file)
    if key not in _job_stores:
        _job_stores[key] = JobStore(active_settings.tasks_file, active_settings.task_log_dir)
    return _job_stores[key]


def get_job_runner(settings: Settings | None = None) -> JobRunner:
    active_settings = settings or get_settings()
    key = str(active_settings.tasks_file)
    if key not in _job_runners:
        from tts_api.routes.speech import synthesize_with_registered_adapter

        _job_runners[key] = JobRunner(get_job_store(active_settings), synthesize_with_registered_adapter)
    return _job_runners[key]


def run_tracked_synthesis(request: SpeechRequest, synthesize: Callable[..., SpeechResult]) -> SpeechResult:
    """Keep synchronous OpenAI-compatible calls visible in the task history too."""

    store = get_job_store()
    job = store.create(request)
    store.mark_running(job.id)
    try:
        result = synthesize(
            request,
            progress_reporter=lambda stage, progress, message: store.report_progress(job.id, stage, progress, message),
        )
    except Exception as exc:
        store.mark_failed(job.id, str(exc))
        raise
    from tts_api.alignment import schedule_alignment

    result, _alignment_job = schedule_alignment(request, result, job.id)
    store.mark_succeeded(job.id, result)
    if _alignment_job is not None:
        from tts_api.alignment import get_alignment_store

        latest = get_alignment_store().get(_alignment_job.id) or _alignment_job
        store.attach_alignment(job.id, latest)
    return result
