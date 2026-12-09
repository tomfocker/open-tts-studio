from fastapi import APIRouter, HTTPException

from tts_api.projects import get_project_runner, get_project_store
from tts_api.schemas import BatchProject, BatchProjectCreate, BatchProjectUpdate

router = APIRouter()


def _get_project_or_404(project_id: str) -> BatchProject:
    project = get_project_store().get(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail=f"Unknown project: {project_id}")
    return project


@router.get("/v1/projects", response_model=list[BatchProject])
def list_projects() -> list[BatchProject]:
    return get_project_store().list()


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


@router.get("/v1/projects/{project_id}", response_model=BatchProject)
def get_project(project_id: str) -> BatchProject:
    return _get_project_or_404(project_id)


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
