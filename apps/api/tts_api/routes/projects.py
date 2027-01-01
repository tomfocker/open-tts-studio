from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile

from tts_api.batch_audio import (
    evaluate_project_timbre_consistency,
    export_project_chapters,
    export_project_folder,
    merge_project_audio,
)
from tts_api.batch_book import MAX_BOOK_UPLOAD_BYTES, parse_batch_source_file
from tts_api.config import get_settings
from tts_api.projects import build_project_summary, get_project_runner, get_project_store
from tts_api.schemas import (
    BatchProject,
    BatchProjectCreate,
    BatchProjectExportChaptersRequest,
    BatchProjectExportChaptersResult,
    BatchProjectExportFolderRequest,
    BatchProjectExportFolderResult,
    BatchProjectImportFileResponse,
    BatchProjectMergeRequest,
    BatchProjectMergeResult,
    BatchProjectRegenerateFlaggedRequest,
    BatchProjectSummary,
    BatchProjectUpdate,
    BatchSegment,
    BatchSegmentDraft,
    BatchSegmentPageResponse,
    BatchSegmentPatchRequest,
)

router = APIRouter()


def _clean_optional_form_str(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def _get_project_or_404(project_id: str) -> BatchProject:
    project = get_project_store().get(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    return project


@router.get("/v1/projects", response_model=list[BatchProject])
def list_projects() -> list[BatchProject]:
    return get_project_store().list()


@router.get("/v1/projects/summaries", response_model=list[BatchProjectSummary])
def list_project_summaries() -> list[BatchProjectSummary]:
    return get_project_store().list_summaries()


def _validate_project_model_parameters(model_id: str, cfg: float | None) -> None:
    if model_id == "voxcpm2" and cfg is not None and cfg > 3.0:
        raise HTTPException(status_code=422, detail="VoxCPM2 的 cfg 必须小于或等于 3.0。")


@router.post("/v1/projects", response_model=BatchProject)
def create_project(payload: BatchProjectCreate) -> BatchProject:
    if not any(segment.text.strip() for segment in payload.segments):
        raise HTTPException(status_code=422, detail="项目至少需要一个非空片段。")
    _validate_project_model_parameters(payload.model, payload.cfg)
    project = get_project_store().create(payload)
    return project


@router.post("/v1/projects/import-file", response_model=BatchProjectImportFileResponse)
async def import_project_file(
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    model: str = Form(default="voxcpm2"),
    split_preset: Literal["paragraph_balanced", "paragraph_long", "paragraph_strict", "subtitle_lines"] = Form(
        default="paragraph_balanced"
    ),
    voice: str | None = Form(default=None),
    reference_audio: str | None = Form(default=None),
    reference_text: str | None = Form(default=None),
    emotion: str | None = Form(default=None),
    speed: float = Form(default=1.0),
    pitch: int = Form(default=0),
    response_format: str = Form(default="wav"),
    cfg: float | None = Form(default=None),
    inference_steps: int | None = Form(default=None),
    normalize: bool | None = Form(default=None),
    denoise: bool | None = Form(default=None),
    auto_reroll_drift: bool = Form(default=True),
    max_drift_rerolls: int = Form(default=2),
    max_retries: int = Form(default=2),
    include_chapter_heading: bool = Form(default=True),
    auto_run: bool = Form(default=False),
) -> BatchProjectImportFileResponse:
    _validate_project_model_parameters(model, cfg)
    raw_bytes = await file.read(MAX_BOOK_UPLOAD_BYTES + 1)
    if len(raw_bytes) > MAX_BOOK_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="文件超过 25 MB 限制，请分卷后再导入。")
    if not raw_bytes:
        raise HTTPException(status_code=422, detail="上传文件为空。")

    try:
        parsed = parse_batch_source_file(
            data=raw_bytes,
            filename=file.filename or "未命名文稿.txt",
            preset=split_preset,
            is_cloud=(model == "doubao-web"),
            include_chapter_heading_in_speech=include_chapter_heading,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    clean_title = (_clean_optional_form_str(title) or parsed.title)[:120]
    payload = BatchProjectCreate(
        title=clean_title,
        model=model,
        segments=[
            BatchSegmentDraft(
                text=seg.text,
                chapter_index=seg.chapter_index,
                chapter_title=seg.chapter_title,
            )
            for seg in parsed.segments
        ],
        voice=_clean_optional_form_str(voice),
        reference_audio=_clean_optional_form_str(reference_audio),
        reference_text=_clean_optional_form_str(reference_text),
        emotion=_clean_optional_form_str(emotion),
        speed=max(0.25, min(4.0, float(speed))),
        pitch=max(-12, min(12, int(pitch))),
        response_format=(response_format or ("mp3" if model == "doubao-web" else "wav")).strip(),
        cfg=cfg,
        inference_steps=inference_steps,
        normalize=normalize,
        denoise=denoise,
        source_file_name=parsed.source_name[:260],
        auto_reroll_drift=bool(auto_reroll_drift),
        max_drift_rerolls=max(0, min(3, int(max_drift_rerolls))),
        max_retries=max(0, min(5, int(max_retries))),
    )
    project = get_project_store().create(payload)
    if auto_run:
        project = get_project_runner().enqueue(project.id)

    return BatchProjectImportFileResponse(
        project=build_project_summary(project),
        encoding=parsed.encoding,
        chapter_count=parsed.chapter_count,
        segment_count=len(parsed.segments),
        total_chars=parsed.total_chars,
        truncated=parsed.truncated,
        warnings=parsed.warnings,
    )


@router.get("/v1/projects/{project_id}", response_model=BatchProject)
def get_project(project_id: str) -> BatchProject:
    return _get_project_or_404(project_id)


@router.get("/v1/projects/{project_id}/summary", response_model=BatchProjectSummary)
def get_project_summary(project_id: str) -> BatchProjectSummary:
    summary = get_project_store().get_summary(project_id)
    if summary is None:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    return summary


@router.get("/v1/projects/{project_id}/segments", response_model=BatchSegmentPageResponse)
def list_project_segments(
    project_id: str,
    chapter_index: int | None = Query(default=None, ge=0),
    status: str | None = Query(default=None),
    consistency: str | None = Query(default=None),
    q: str | None = Query(default=None),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=30, ge=1, le=100),
) -> BatchSegmentPageResponse:
    try:
        return get_project_store().query_segments(
            project_id,
            chapter_index=chapter_index,
            status_filter=status,
            consistency_filter=consistency,
            q=q,
            offset=offset,
            limit=limit,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}") from exc


@router.patch("/v1/projects/{project_id}/segments/{segment_id}", response_model=BatchSegment)
def patch_project_segment(
    project_id: str,
    segment_id: str,
    payload: BatchSegmentPatchRequest,
) -> BatchSegment:
    try:
        return get_project_store().update_single_segment_text(
            project_id,
            segment_id,
            payload.text,
            speaker_name=payload.speaker_name,
            emotion=payload.emotion,
            pause_after_ms=payload.pause_after_ms,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown project or segment: {exc.args[0]}") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.delete("/v1/projects/{project_id}")
def delete_project(project_id: str) -> dict[str, str]:
    try:
        return get_project_store().delete_terminal(project_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.delete("/v1/projects/{project_id}/segments/{segment_id}/history")
def remove_project_segment_history(project_id: str, segment_id: str) -> dict[str, str]:
    try:
        get_project_store().remove_segment_result_history(project_id, segment_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown project or segment: {exc.args[0]}") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"project_id": project_id, "segment_id": segment_id}


@router.patch("/v1/projects/{project_id}", response_model=BatchProject)
def update_project(project_id: str, payload: BatchProjectUpdate) -> BatchProject:
    if payload.segments is not None and not any(segment.text.strip() for segment in payload.segments):
        raise HTTPException(status_code=422, detail="项目至少需要一个非空片段。")
    existing = _get_project_or_404(project_id)
    updates = payload.model_dump(exclude_unset=True)
    effective_model = updates.get("model", existing.model)
    effective_cfg = updates.get("cfg", existing.cfg)
    _validate_project_model_parameters(effective_model, effective_cfg)
    try:
        return get_project_store().update(project_id, payload)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/run", response_model=BatchProject)
def run_project(project_id: str) -> BatchProject:
    try:
        return get_project_runner().enqueue(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/retry", response_model=BatchProject)
def retry_project(project_id: str) -> BatchProject:
    store = get_project_store()
    try:
        store.reset_failed(project_id)
        return get_project_runner().enqueue(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/cancel", response_model=BatchProject)
def cancel_project(project_id: str) -> BatchProject:
    try:
        return get_project_runner().cancel(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/resume", response_model=BatchProject)
def resume_project(project_id: str) -> BatchProject:
    try:
        return get_project_runner().resume(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/segments/{segment_id}/regenerate", response_model=BatchProject)
def regenerate_project_segment(project_id: str, segment_id: str) -> BatchProject:
    store = get_project_store()
    try:
        store.reset_segments(project_id, [segment_id])
        return get_project_runner().enqueue(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown project or segment: {segment_id}")
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/regenerate-flagged", response_model=BatchProject)
def regenerate_flagged_segments(
    project_id: str,
    payload: BatchProjectRegenerateFlaggedRequest | None = None,
) -> BatchProject:
    project = _get_project_or_404(project_id)
    include_warnings = bool(payload.include_warnings) if payload else False
    target_statuses = {"drift", "warning"} if include_warnings else {"drift"}
    flagged_ids = [
        seg.id
        for seg in project.segments
        if seg.consistency is not None and seg.consistency.status in target_statuses
    ]
    if not flagged_ids:
        raise HTTPException(status_code=422, detail="当前没有需要重抽的音色异常段落。")
    store = get_project_store()
    try:
        store.reset_segments(project_id, flagged_ids)
        return get_project_runner().enqueue(project_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/v1/projects/{project_id}/check-consistency", response_model=BatchProject)
def check_project_consistency(project_id: str) -> BatchProject:
    project = _get_project_or_404(project_id)
    settings = get_settings()
    seg_reports, summary = evaluate_project_timbre_consistency(project, ffmpeg_path=settings.ffmpeg_path)
    return get_project_store().save_consistency_results(project_id, seg_reports, summary)


@router.post("/v1/projects/{project_id}/merge", response_model=BatchProjectMergeResult)
def merge_project(project_id: str, payload: BatchProjectMergeRequest) -> BatchProjectMergeResult:
    project = _get_project_or_404(project_id)
    settings = get_settings()
    try:
        merged = merge_project_audio(
            project,
            settings,
            pause_ms=payload.pause_ms,
            normalize_loudness=payload.normalize_loudness,
            trim_silence=payload.trim_silence,
            output_format=payload.output_format,
            generate_srt=payload.generate_srt,
            include_speaker_in_srt=payload.include_speaker_in_srt,
            chapter_index=payload.chapter_index,
            bgm_clip_id=payload.bgm_clip_id,
            bgm_volume_db=payload.bgm_volume_db,
            bgm_ducking_enabled=payload.bgm_ducking_enabled,
            bgm_ducking_db=payload.bgm_ducking_db,
            bgm_fade_in_ms=payload.bgm_fade_in_ms,
            bgm_fade_out_ms=payload.bgm_fade_out_ms,
        )
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"合并导出失败：{exc}") from exc
    return BatchProjectMergeResult(**merged)


@router.post("/v1/projects/{project_id}/export-chapters", response_model=BatchProjectExportChaptersResult)
def export_project_by_chapters(
    project_id: str,
    payload: BatchProjectExportChaptersRequest,
) -> BatchProjectExportChaptersResult:
    project = _get_project_or_404(project_id)
    settings = get_settings()
    try:
        exported = export_project_chapters(
            project,
            settings,
            pause_ms=payload.pause_ms,
            normalize_loudness=payload.normalize_loudness,
            trim_silence=payload.trim_silence,
            output_format=payload.output_format,
            generate_srt=payload.generate_srt,
            include_speaker_in_srt=payload.include_speaker_in_srt,
            bgm_clip_id=payload.bgm_clip_id,
            bgm_volume_db=payload.bgm_volume_db,
            bgm_ducking_enabled=payload.bgm_ducking_enabled,
            bgm_ducking_db=payload.bgm_ducking_db,
            bgm_fade_in_ms=payload.bgm_fade_in_ms,
            bgm_fade_out_ms=payload.bgm_fade_out_ms,
        )
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"按章节导出失败：{exc}") from exc
    return BatchProjectExportChaptersResult(**exported)


@router.post("/v1/projects/{project_id}/export-folder", response_model=BatchProjectExportFolderResult)
def export_project_to_folder(
    project_id: str,
    payload: BatchProjectExportFolderRequest,
) -> BatchProjectExportFolderResult:
    project = _get_project_or_404(project_id)
    settings = get_settings()
    try:
        exported = export_project_folder(
            project,
            settings,
            include_merged=payload.include_merged,
            pause_ms=payload.pause_ms,
            normalize_loudness=payload.normalize_loudness,
            trim_silence=payload.trim_silence,
            output_format=payload.output_format,
            generate_srt=payload.generate_srt,
            include_speaker_in_srt=payload.include_speaker_in_srt,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"导出分轨目录失败：{exc}") from exc
    return BatchProjectExportFolderResult(**exported)


@router.get("/v1/projects/{project_id}/export")
def export_project_manifest(project_id: str) -> dict:
    project = _get_project_or_404(project_id)
    return {
        "project_id": project.id,
        "title": project.title,
        "status": project.status,
        "items": [
            {
                "position": segment.position,
                "text": segment.text,
                "status": segment.status,
                "audio_url": segment.result.audio_url if segment.result else None,
                "file_path": segment.result.file_path if segment.result else None,
                "error": segment.error,
            }
            for segment in project.segments
        ],
    }
