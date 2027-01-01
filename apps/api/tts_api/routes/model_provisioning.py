"""REST API for cross-environment local model provisioning."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from tts_api.config import get_settings
from tts_api.model_provisioner import (
    ProvisionCatalogItem,
    ProvisionCategory,
    ProvisionEnvironment,
    ProvisionError,
    ProvisionJobInfo,
    ProvisionJobRequest,
    clean_model_provision_cache,
    detect_provision_environment,
    get_provision_runner,
    get_provision_store,
    list_provision_catalog,
)


router = APIRouter(prefix="/v1/model-provisioning", tags=["model-provisioning"])


@router.get("/environment", response_model=ProvisionEnvironment)
def get_provision_environment() -> ProvisionEnvironment:
    return detect_provision_environment(get_settings())


@router.get("/catalog", response_model=list[ProvisionCatalogItem])
def get_provision_catalog(category: ProvisionCategory | None = None) -> list[ProvisionCatalogItem]:
    return list_provision_catalog(get_settings(), category=category)


@router.get("/jobs", response_model=list[ProvisionJobInfo])
def list_provision_jobs() -> list[ProvisionJobInfo]:
    return get_provision_store(get_settings()).list()


@router.get("/jobs/{job_id}", response_model=ProvisionJobInfo)
def get_provision_job(job_id: str) -> ProvisionJobInfo:
    job = get_provision_store(get_settings()).get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Unknown provision job: {job_id}")
    return job


@router.post("/jobs", response_model=ProvisionJobInfo, status_code=202)
def create_provision_job(request: ProvisionJobRequest) -> ProvisionJobInfo:
    try:
        return get_provision_runner(get_settings()).enqueue(request)
    except ProvisionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/cancel", response_model=ProvisionJobInfo)
def cancel_provision_job(job_id: str) -> ProvisionJobInfo:
    try:
        return get_provision_runner(get_settings()).cancel(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown provision job: {job_id}") from exc
    except ProvisionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/retry", response_model=ProvisionJobInfo)
def retry_provision_job(job_id: str) -> ProvisionJobInfo:
    try:
        return get_provision_runner(get_settings()).retry(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown provision job: {job_id}") from exc
    except ProvisionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/models/{model_id}/clean-cache")
def clean_provision_model_cache(model_id: str) -> dict[str, object]:
    try:
        return clean_model_provision_cache(model_id, get_settings())
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown provision model: {model_id}") from exc
    except ProvisionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
