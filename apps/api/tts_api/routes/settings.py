from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from tts_api.config import RETIRED_LOCAL_MODEL_IDS, get_settings, save_user_settings, serialize_settings
from tts_api.model_instances import list_model_instances
from tts_api.model_packages import ModelPackageRecord, list_model_packages, replace_model_packages
from tts_api.transcription import get_transcription_runner

router = APIRouter()

MODEL_INSTANCE_SETTING_FIELDS = {
    "indextts2_root": ("indextts2", "root_path"),
    "voxcpm2_root": ("voxcpm2", "root_path"),
    "voxcpm2_api_host": ("voxcpm2", "api_host"),
    "voxcpm2_api_port": ("voxcpm2", "api_port"),
    "breeze_tts2_root": ("breeze_tts2", "root_path"),
    "breeze_tts2_api_host": ("breeze_tts2", "api_host"),
    "breeze_tts2_api_port": ("breeze_tts2", "api_port"),
}

SETTINGS_BACKUP_SCHEMA = "open-tts-studio-settings"
SETTINGS_BACKUP_VERSION = 1


class SettingsBackupValues(BaseModel):
    """The portable subset of settings that is safe to move between PCs."""

    model_config = ConfigDict(extra="forbid")

    api_host: str = Field(min_length=1)
    api_port: int = Field(ge=1024, le=65535)
    output_dir: Path
    indextts2_idle_timeout_seconds: int = Field(ge=30, le=86400)
    local_api_idle_timeout_seconds: int = Field(ge=30, le=86400)
    asr_backend: Literal["sensevoice", "qwen3"] = "sensevoice"
    audio_enhancement_python: Path | None = None
    audio_enhancement_device: Literal["auto", "cuda", "cpu"] = "auto"
    deepfilternet3_root: Path | None = None
    mossformer2_se_root: Path | None = None
    audio_separation_python: Path | None = None
    audio_separation_root: Path | None = None
    audio_separation_device: Literal["auto", "cuda", "cpu"] = "auto"
    default_model_id: Literal["indextts2", "voxcpm2", "breeze_tts2", "doubao-web"] = "indextts2"
    prewarm_default_model_on_startup: bool = False

    @field_validator(
        "audio_enhancement_python",
        "deepfilternet3_root",
        "mossformer2_se_root",
        "audio_separation_python",
        "audio_separation_root",
        mode="before",
    )
    @classmethod
    def _ignore_empty_optional_paths(cls, value: object) -> object:
        if isinstance(value, str) and value.strip() in {"", "."}:
            return None
        return value

    @model_validator(mode="before")
    @classmethod
    def _migrate_retired_default_model(cls, data: object) -> object:
        if isinstance(data, dict) and data.get("default_model_id") in RETIRED_LOCAL_MODEL_IDS:
            migrated = dict(data)
            migrated["default_model_id"] = "voxcpm2"
            migrated["prewarm_default_model_on_startup"] = False
            return migrated
        return data


class SettingsBackupModelInstance(BaseModel):
    """Stable model profile fields; health/runtime history deliberately stays local."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool
    root_path: Path | None = None
    api_host: str | None = None
    api_port: int | None = Field(default=None, ge=1024, le=65535)
    package_label: str | None = Field(default=None, max_length=120)
    user_note: str | None = Field(default=None, max_length=500)


class SettingsBackup(BaseModel):
    """Versioned on-disk backup format for settings and stable model profiles."""

    model_config = ConfigDict(extra="forbid")

    backup_schema: Literal["open-tts-studio-settings"] = Field(alias="schema")
    version: Literal[1]
    created_at: datetime
    settings: SettingsBackupValues
    model_instances: dict[str, SettingsBackupModelInstance] = Field(default_factory=dict)
    model_packages: list[ModelPackageRecord] | None = None


class SettingsUpdate(BaseModel):
    api_host: str | None = None
    api_port: int | None = Field(default=None, ge=1024, le=65535)
    output_dir: Path | None = None
    indextts2_root: Path | None = None
    indextts2_idle_timeout_seconds: int | None = Field(default=None, ge=30, le=86400)
    local_api_idle_timeout_seconds: int | None = Field(default=None, ge=30, le=86400)
    asr_backend: Literal["sensevoice", "qwen3"] | None = None
    qwen_asr_python: Path | None = None
    qwen_asr_capswriter_root: Path | None = None
    qwen_asr_model_dir: Path | None = None
    qwen_asr_device: Literal["auto", "cuda", "dml", "cpu"] | None = None
    audio_enhancement_python: Path | None = None
    audio_enhancement_device: Literal["auto", "cuda", "cpu"] | None = None
    deepfilternet3_root: Path | None = None
    mossformer2_se_root: Path | None = None
    audio_separation_python: Path | None = None
    audio_separation_root: Path | None = None
    audio_separation_device: Literal["auto", "cuda", "cpu"] | None = None
    alignment_device: Literal["auto", "cuda", "dml", "cpu"] | None = None
    voxcpm2_root: Path | None = None
    voxcpm2_api_host: str | None = None
    voxcpm2_api_port: int | None = Field(default=None, ge=1024, le=65535)
    breeze_tts2_root: Path | None = None
    breeze_tts2_api_host: str | None = None
    breeze_tts2_api_port: int | None = Field(default=None, ge=1024, le=65535)
    doubao_timeout_seconds: float | None = Field(default=None, ge=3, le=120)
    doubao_retry_count: int | None = Field(default=None, ge=0, le=5)
    doubao_request_interval_delay_seconds: float | None = Field(default=None, ge=0, le=60)
    legado_timeout_seconds: float | None = Field(default=None, ge=1, le=120)
    book_cache_concurrency: int | None = Field(default=None, ge=1, le=50)
    doubao_data_dir: Path | None = None
    ffmpeg_path: str | None = Field(default=None, min_length=1, max_length=2000)
    default_model_id: Literal["indextts2", "voxcpm2", "breeze_tts2", "doubao-web"] | None = None
    prewarm_default_model_on_startup: bool | None = None

    @field_validator(
        "output_dir",
        "indextts2_root",
        "qwen_asr_python",
        "qwen_asr_capswriter_root",
        "qwen_asr_model_dir",
        "audio_enhancement_python",
        "deepfilternet3_root",
        "mossformer2_se_root",
        "audio_separation_python",
        "audio_separation_root",
        "voxcpm2_root",
        "breeze_tts2_root",
        "doubao_data_dir",
        mode="before",
    )
    @classmethod
    def _ignore_empty_update_paths(cls, value: object) -> object:
        # Empty strings must never coerce into Path(".") and corrupt user-settings.json.
        if isinstance(value, str) and value.strip() in {"", "."}:
            return None
        return value


def build_settings_backup(settings) -> SettingsBackup:
    model_instances: dict[str, SettingsBackupModelInstance] = {}
    for instance in list_model_instances(settings):
        profile = instance.serializable()
        model_instances[instance.model_id] = SettingsBackupModelInstance.model_validate(
            {
                key: profile.get(key)
                for key in ("enabled", "root_path", "api_host", "api_port", "package_label", "user_note")
            }
        )

    return SettingsBackup(
        schema=SETTINGS_BACKUP_SCHEMA,
        version=SETTINGS_BACKUP_VERSION,
        created_at=datetime.now(timezone.utc),
        settings=SettingsBackupValues(
            api_host=settings.api_host,
            api_port=settings.api_port,
            output_dir=settings.output_dir,
            indextts2_idle_timeout_seconds=settings.indextts2_idle_timeout_seconds,
            local_api_idle_timeout_seconds=settings.local_api_idle_timeout_seconds,
            asr_backend=settings.asr_backend,
            audio_enhancement_python=settings.audio_enhancement_python,
            audio_enhancement_device=settings.audio_enhancement_device,
            deepfilternet3_root=settings.deepfilternet3_root,
            mossformer2_se_root=settings.mossformer2_se_root,
            audio_separation_python=settings.audio_separation_python,
            audio_separation_root=settings.audio_separation_root,
            audio_separation_device=settings.audio_separation_device,
            default_model_id=settings.default_model_id,
            prewarm_default_model_on_startup=settings.prewarm_default_model_on_startup,
        ),
        model_instances=model_instances,
        model_packages=list_model_packages(settings),
    )


def sync_model_instance_profiles(settings, values: dict) -> dict | None:
    model_instances = {model_id: dict(profile) for model_id, profile in settings.model_instances.items()}
    touched_model_ids: set[str] = set()
    for setting_key, (model_id, profile_key) in MODEL_INSTANCE_SETTING_FIELDS.items():
        if setting_key not in values:
            continue
        value = values[setting_key]
        profile = model_instances.setdefault(model_id, {})
        profile[profile_key] = str(value) if isinstance(value, Path) else value
        touched_model_ids.add(model_id)

    for model_id in touched_model_ids:
        profile = model_instances[model_id]
        if profile.get("enabled", True):
            profile["status"] = "untested"
            profile["last_health_check_at"] = None
            profile["last_success_at"] = None
            profile["last_error"] = None
    return model_instances if touched_model_ids else None


@router.get("/v1/settings")
def get_runtime_settings() -> dict:
    return serialize_settings(get_settings())


@router.get("/v1/settings/export", response_model=SettingsBackup, response_model_exclude_none=True)
def export_runtime_settings() -> SettingsBackup:
    """Return safe, versioned migration data without credentials or user media."""

    return build_settings_backup(get_settings())


@router.patch("/v1/settings")
def update_runtime_settings(update: SettingsUpdate) -> dict:
    settings = get_settings()
    values = update.model_dump(exclude_none=True)
    payload = {key: str(value) if isinstance(value, Path) else value for key, value in values.items()}
    model_instances = sync_model_instance_profiles(settings, values)
    if model_instances is not None:
        payload["model_instances"] = model_instances
    save_user_settings(settings.settings_file, payload)
    get_settings.cache_clear()
    updated_settings = get_settings()
    get_transcription_runner(updated_settings)
    from tts_api.alignment import get_alignment_runner
    from tts_api.enhancement import get_audio_enhancement_runner
    from tts_api.routes.legado import reset_legado_services
    from tts_api.separation import get_audio_separation_runner

    get_audio_enhancement_runner(updated_settings)
    get_audio_separation_runner(updated_settings)
    get_alignment_runner(updated_settings).settings = updated_settings
    reset_legado_services()
    return serialize_settings(updated_settings)


@router.post("/v1/settings/import")
def import_runtime_settings(backup: SettingsBackup) -> dict:
    """Persist one validated backup, replacing only the portable settings subset."""

    settings = get_settings()
    known_model_ids = {instance.model_id for instance in list_model_instances(settings)}
    allowed_model_ids = known_model_ids | RETIRED_LOCAL_MODEL_IDS
    package_model_ids = {package.model_id for package in backup.model_packages or []}
    unknown_model_ids = sorted((set(backup.model_instances) | package_model_ids) - allowed_model_ids)
    if unknown_model_ids:
        unknown_labels = "、".join(unknown_model_ids)
        raise HTTPException(status_code=422, detail=f"当前版本无法导入未识别的模型档案：{unknown_labels}")

    payload = backup.settings.model_dump(mode="json")
    payload["model_instances"] = {
        model_id: profile.model_dump(mode="json", exclude_none=True)
        for model_id, profile in backup.model_instances.items()
        if model_id not in RETIRED_LOCAL_MODEL_IDS
    }
    save_user_settings(settings.settings_file, payload)
    get_settings.cache_clear()
    imported_settings = get_settings()
    get_transcription_runner(imported_settings)
    from tts_api.alignment import get_alignment_runner
    from tts_api.enhancement import get_audio_enhancement_runner
    from tts_api.routes.legado import reset_legado_services
    from tts_api.separation import get_audio_separation_runner

    get_audio_enhancement_runner(imported_settings)
    get_audio_separation_runner(imported_settings)
    get_alignment_runner(imported_settings).settings = imported_settings
    reset_legado_services()
    if backup.model_packages is not None:
        active_packages = [
            package for package in backup.model_packages if package.model_id not in RETIRED_LOCAL_MODEL_IDS
        ]
        replace_model_packages(active_packages, imported_settings)
    return serialize_settings(imported_settings)
