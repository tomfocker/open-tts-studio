from pathlib import Path

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel

from tts_api.alignment import get_alignment_store
from tts_api.jobs import get_job_store
from tts_api.projects import get_project_store
from tts_api.schemas import TaskEvent, TaskResult, TaskSummary
from tts_api.transcription import get_transcription_store
from tts_api.enhancement import get_audio_enhancement_store
from tts_api.separation import get_audio_separation_store


router = APIRouter()

ACTIVE_TASK_STATUSES = {"queued", "running", "cancelling", "processing", "pending"}


class ClearTasksRequest(BaseModel):
    task_ids: list[str] | None = None


def _file_result(
    result_id: str,
    kind: str,
    label: str,
    file_path: str,
    url: str | None = None,
    *,
    model: str | None = None,
    text: str | None = None,
    duration_seconds: float | None = None,
) -> TaskResult:
    path = Path(file_path)
    try:
        exists = path.is_file()
        size_bytes = path.stat().st_size if exists else None
    except OSError:
        exists = False
        size_bytes = None
    suffix = path.suffix.lower()
    mime_type = {
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".flac": "audio/flac",
        ".m4a": "audio/mp4",
        ".ogg": "audio/ogg",
        ".txt": "text/plain",
        ".srt": "application/x-subrip",
        ".json": "application/json",
    }.get(suffix)
    return TaskResult(
        id=result_id,
        kind=kind,
        label=label,
        file_name=path.name,
        file_path=str(path),
        url=url,
        mime_type=mime_type,
        size_bytes=size_bytes,
        duration_seconds=duration_seconds,
        model=model,
        text=text,
        exists=exists,
        downloadable=exists,
    )


def _virtual_result(
    result_id: str,
    kind: str,
    label: str,
    file_name: str,
    url: str,
    *,
    text: str | None = None,
    mime_type: str | None = None,
) -> TaskResult:
    return TaskResult(
        id=result_id,
        kind=kind,
        label=label,
        file_name=file_name,
        url=url,
        mime_type=mime_type,
        text=text,
        exists=True,
        downloadable=True,
    )


def _speech_results(job) -> list[TaskResult]:
    if job.result is None:
        return []
    results = [
        _file_result(
            f"speech:{job.id}:audio",
            "audio",
            "实时回复音频" if job.source == "realtime" else "语音成品",
            job.result.file_path,
            job.result.audio_url,
            model=job.result.model,
            text=job.request.input,
            duration_seconds=job.result.duration_seconds,
        )
    ]
    if job.result.alignment_url:
        results.append(
            _virtual_result(
                f"speech:{job.id}:alignment",
                "alignment",
                "强制对齐时间轴",
                f"alignment-{job.id[:8]}.json",
                job.result.alignment_url,
                mime_type="application/json",
            )
        )
    return results


def _project_task_summary(project) -> TaskSummary:
    total = len(project.segments)
    completed = sum(segment.status == "succeeded" for segment in project.segments)
    failed_segments = [segment for segment in project.segments if segment.status == "failed"]
    running_segment = next((segment for segment in project.segments if segment.status == "running"), None)
    if project.status == "queued":
        stage = "waiting_batch_queue"
        message = "项目已进入串行生成队列。"
    elif project.status == "running":
        stage = "batch_segment"
        position = running_segment.position if running_segment else min(total, completed + len(failed_segments) + 1)
        message = f"正在生成第 {position}/{total} 段。"
    elif project.status == "cancelling":
        stage = "stopping_after_segment"
        message = "已收到停止请求；当前段落完成后将安全停止。"
    elif project.status == "cancelled":
        stage = "cancelled"
        message = "项目已安全停止；已完成段落会保留，可继续生成。"
    elif project.status == "failed":
        stage = "failed"
        message = failed_segments[0].error if failed_segments else "项目生成失败。"
    else:
        stage = "completed"
        message = "批量项目已完成。"
    progress = 100 if project.status == "completed" else int(((completed + len(failed_segments)) / total) * 100) if total else 0
    return TaskSummary(
        id=f"project:{project.id}",
        source="batch_project",
        title=project.title,
        status=project.status,
        stage=stage,
        progress_percent=progress,
        created_at=project.created_at,
        updated_at=project.updated_at,
        started_at=project.started_at,
        completed_at=project.completed_at,
        error=failed_segments[0].error if failed_segments else None,
        retryable=project.status.value in {"failed", "cancelled"},
        cancelable=project.status.value in {"queued", "running"},
        events=[TaskEvent(occurred_at=project.updated_at, stage=stage, message=message, level="error" if project.status == "failed" else "info")],
        results=[
            _file_result(
                f"project:{project.id}:segment:{segment.id}",
                "audio",
                f"第 {segment.position} 段",
                segment.result.file_path,
                segment.result.audio_url,
                model=segment.result.model,
                text=segment.text,
                duration_seconds=segment.result.duration_seconds,
            )
            for segment in project.segments
            if segment.result is not None
        ],
    )


@router.get("/v1/tasks")
def list_tasks() -> dict:
    speech_tasks = [
        TaskSummary(
            id=job.id,
            source=job.source,
            title=(f"实时对话 · {job.request.input[:42]}" if job.source == "realtime" else f"{job.request.model} · {job.request.input[:42]}"),
            status=job.status,
            stage=job.stage,
            progress_percent=job.progress_percent,
            created_at=job.created_at,
            updated_at=job.events[-1].occurred_at if job.events else job.completed_at or job.started_at or job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            error=job.error,
            log_file=job.log_file,
            retryable=job.source != "realtime" and job.status.value in {"failed", "cancelled"},
            cancelable=job.source != "realtime" and job.status.value in {"queued", "running"},
            events=job.events,
            results=_speech_results(job),
        )
        for job in get_job_store().list()
    ]
    batch_tasks = [
        _project_task_summary(project)
        for project in get_project_store().list()
        if project.status.value != "draft"
    ]
    alignment_tasks = [
        TaskSummary(
            id=f"alignment:{job.id}",
            source="alignment",
            title="旁白本地 ASR / 强制对齐",
            status=job.status,
            stage=job.status,
            progress_percent=100 if job.status.value == "completed" else 0,
            created_at=job.created_at,
            updated_at=job.completed_at or job.started_at or job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            error=job.error,
            retryable=job.status.value in {"failed", "cancelled"},
            cancelable=job.status.value in {"queued", "running"},
            events=[],
            results=(
                [
                    _virtual_result(
                        f"alignment:{job.id}:timeline",
                        "alignment",
                        "强制对齐时间轴",
                        f"alignment-{job.id[:8]}.json",
                        job.alignment_url,
                        mime_type="application/json",
                    )
                ]
                if job.status.value == "completed"
                else []
            ),
        )
        for job in get_alignment_store().list()
    ]
    transcription_tasks = [
        TaskSummary(
            id=f"transcription:{job.id}",
            source="transcription",
            title=f"音视频转写 · {job.source_file_name}",
            status=job.status,
            stage=job.stage,
            progress_percent=job.progress_percent,
            created_at=job.created_at,
            updated_at=job.completed_at or job.started_at or job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            error=job.error,
            retryable=job.status.value in {"failed", "cancelled"},
            cancelable=job.status.value in {"queued", "running"},
            events=[],
            results=(
                [
                    _virtual_result(
                        f"transcription:{job.id}:export",
                        "subtitle" if job.output_format.value == "srt" else "transcript",
                        "SRT 字幕" if job.output_format.value == "srt" else "TXT 转写",
                        f"{Path(job.source_file_name).stem}.{job.output_format.value}",
                        f"/v1/transcriptions/{job.id}/export.{job.output_format.value}",
                        text=job.text,
                        mime_type="application/x-subrip" if job.output_format.value == "srt" else "text/plain",
                    )
                ]
                if job.status.value == "completed" and job.text
                else []
            ),
        )
        for job in get_transcription_store().list()
    ]
    enhancement_tasks = [
        TaskSummary(
            id=f"audio-enhancement:{job.id}",
            source="audio_enhancement",
            title=f"语音增强 · {job.source_file_name}",
            status=job.status,
            stage=job.stage,
            progress_percent=job.progress_percent,
            created_at=job.created_at,
            updated_at=job.completed_at or job.started_at or job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            error=job.error,
            retryable=job.status.value in {"failed", "cancelled"},
            cancelable=job.status.value in {"queued", "running"},
            events=[],
            results=[
                _file_result(
                    f"audio-enhancement:{job.id}:{index}",
                    "enhancement",
                    f"增强 · {output.model}",
                    output.file_path,
                    output.audio_url,
                    model=output.model,
                    duration_seconds=output.duration_seconds,
                )
                for index, output in enumerate(job.outputs)
            ],
        )
        for job in get_audio_enhancement_store().list()
    ]
    separation_tasks = [
        TaskSummary(
            id=f"audio-separation:{job.id}",
            source="audio_separation",
            title=f"人声伴奏分轨 · {job.source_file_name}",
            status=job.status,
            stage=job.stage,
            progress_percent=job.progress_percent,
            created_at=job.created_at,
            updated_at=job.completed_at or job.started_at or job.created_at,
            started_at=job.started_at,
            completed_at=job.completed_at,
            error=job.error,
            retryable=job.status.value in {"failed", "cancelled"},
            cancelable=job.status.value in {"queued", "running"},
            events=[],
            results=[
                _file_result(
                    f"audio-separation:{job.id}:{output.stem}",
                    "separation",
                    "人声" if output.stem == "vocals" else "伴奏",
                    output.file_path,
                    output.audio_url,
                    model=job.model_display_name,
                    duration_seconds=output.duration_seconds,
                )
                for output in job.outputs
            ],
        )
        for job in get_audio_separation_store().list()
    ]
    tasks = sorted([*speech_tasks, *alignment_tasks, *batch_tasks, *transcription_tasks, *enhancement_tasks, *separation_tasks], key=lambda task: task.updated_at, reverse=True)
    # Include model provisioning jobs and Doubao Legado ebook prefetch jobs for full task visibility.
    provision_tasks: list[TaskSummary] = []
    try:
        from tts_api.model_provisioner import get_provision_store

        for pjob in get_provision_store().list(limit=30):
            provision_tasks.append(
                TaskSummary(
                    id=f"provision:{pjob.id}",
                    source="model_provision",
                    title=f"模型安装 · {pjob.model_id}",
                    status=pjob.status.value if hasattr(pjob.status, "value") else str(pjob.status),
                    stage=getattr(pjob, "stage", None) or getattr(pjob, "message", None),
                    progress_percent=int(getattr(pjob, "progress_percent", 0) or 0),
                    created_at=pjob.created_at,
                    updated_at=getattr(pjob, "completed_at", None) or getattr(pjob, "started_at", None) or pjob.created_at,
                    started_at=getattr(pjob, "started_at", None),
                    completed_at=getattr(pjob, "completed_at", None),
                    error=getattr(pjob, "error", None),
                    retryable=False,
                    cancelable=str(getattr(pjob.status, "value", pjob.status)).lower() in {"queued", "running"},
                    events=[],
                    results=[],
                )
            )
    except Exception:
        pass

    ebook_tasks: list[TaskSummary] = []
    try:
        from tts_api.routes.legado import get_legado_services
        from tts_api.schemas import utc_now

        for etask in get_legado_services().prefetch.list():
            raw_id = str(etask.get("taskId") or etask.get("id") or "").strip()
            if not raw_id:
                continue
            raw_status = str(etask.get("status") or "completed").lower()
            book_name = str(etask.get("bookName") or etask.get("title") or "电子书预制")
            created_at = etask.get("createdAt") or etask.get("updatedAt") or utc_now()
            updated_at = etask.get("updatedAt") or created_at
            ebook_tasks.append(
                TaskSummary(
                    id=f"ebook:{raw_id}",
                    source="ebook_prefetch",
                    title=f"电子书预制 · {book_name}",
                    status=raw_status,
                    stage=str(etask.get("stage") or raw_status),
                    progress_percent=int(etask.get("progress") or 0),
                    created_at=created_at,
                    updated_at=updated_at,
                    error=etask.get("error"),
                    retryable=False,
                    cancelable=raw_status in ACTIVE_TASK_STATUSES,
                    events=[],
                    results=[],
                )
            )
    except Exception:
        pass

    all_tasks = sorted([*tasks, *provision_tasks, *ebook_tasks], key=lambda task: task.updated_at, reverse=True)
    return {"tasks": [task.model_dump(mode="json") for task in all_tasks]}


def _delete_single_task_record(task_id: str) -> dict[str, int | str]:
    """Delete one finished task history record from its owning store without deleting output files."""
    if task_id.startswith("project:"):
        get_project_store().delete_terminal(task_id.removeprefix("project:"))
        return {"task_id": task_id, "removed_logs": 0}
    if task_id.startswith("alignment:"):
        get_alignment_store().delete_terminal(task_id.removeprefix("alignment:"))
        return {"task_id": task_id, "removed_logs": 0}
    if task_id.startswith("transcription:"):
        get_transcription_store().delete_terminal(task_id.removeprefix("transcription:"))
        return {"task_id": task_id, "removed_logs": 0}
    if task_id.startswith("audio-enhancement:"):
        get_audio_enhancement_store().delete_terminal(task_id.removeprefix("audio-enhancement:"))
        return {"task_id": task_id, "removed_logs": 0}
    if task_id.startswith("audio-separation:"):
        get_audio_separation_store().delete_terminal(task_id.removeprefix("audio-separation:"))
        return {"task_id": task_id, "removed_logs": 0}
    if task_id.startswith("ebook:"):
        from tts_api.routes.legado import get_legado_services

        raw_id = task_id.removeprefix("ebook:")
        prefetch = get_legado_services().prefetch
        task = prefetch.get(raw_id)
        if task is None:
            raise KeyError(task_id)
        if str(task.get("status") or "").lower() in ACTIVE_TASK_STATUSES:
            raise RuntimeError("进行中的电子书预制任务不能移除记录。")
        if not prefetch.delete_task(raw_id):
            raise KeyError(task_id)
        return {"task_id": task_id, "removed_logs": 0}

    result = get_job_store().delete_terminal(task_id)
    return {"task_id": task_id, "removed_logs": int(result.get("removed_logs", 0))}


@router.delete("/v1/tasks/{task_id:path}")
def delete_task_record(task_id: str) -> dict[str, int | str]:
    try:
        return _delete_single_task_record(task_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown task: {task_id}") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/v1/tasks/clear")
def clear_task_records(payload: ClearTasksRequest | None = Body(default=None)) -> dict:
    requested_ids = payload.task_ids if payload and payload.task_ids is not None else None
    if requested_ids is None:
        target_ids = [
            item["id"]
            for item in list_tasks()["tasks"]
            if str(item.get("status", "")).lower() not in ACTIVE_TASK_STATUSES
        ]
    else:
        target_ids = list(dict.fromkeys(requested_ids))

    removed_ids: list[str] = []
    skipped_ids: list[str] = []
    removed_logs = 0
    for task_id in target_ids:
        try:
            outcome = _delete_single_task_record(task_id)
            removed_ids.append(task_id)
            removed_logs += int(outcome.get("removed_logs", 0))
        except (KeyError, RuntimeError):
            skipped_ids.append(task_id)
    return {
        "removed_tasks": len(removed_ids),
        "removed_logs": removed_logs,
        "skipped_tasks": len(skipped_ids),
        "removed_ids": removed_ids,
    }
