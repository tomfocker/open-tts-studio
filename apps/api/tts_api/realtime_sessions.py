"""Lightweight persistent conversation archive & exporter for realtime sessions."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile
import threading
import time
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, Field

from tts_api.config import Settings, get_settings

_SESSIONS_LOCK = threading.RLock()
_MAX_SESSIONS = 60


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class RealtimeSessionMessage(BaseModel):
    id: str = Field(default_factory=lambda: uuid4().hex[:10])
    role: Literal["user", "assistant"]
    text: str
    timestamp: str = Field(default_factory=_utc_now)
    engine: str | None = None
    voice_name: str | None = None


class RealtimeSessionRecord(BaseModel):
    id: str = Field(default_factory=lambda: uuid4().hex[:12])
    title: str = Field(default="实时对话记录", max_length=160)
    mode: Literal["local", "cloud"] = "local"
    engine: str = ""
    voice_name: str = ""
    persona_name: str = ""
    messages: list[RealtimeSessionMessage] = Field(default_factory=list)
    created_at: str = Field(default_factory=_utc_now)
    updated_at: str = Field(default_factory=_utc_now)


class RealtimeSessionSaveRequest(BaseModel):
    id: str | None = None
    title: str | None = Field(default=None, max_length=160)
    mode: Literal["local", "cloud"] = "local"
    engine: str = ""
    voice_name: str = ""
    persona_name: str = ""
    messages: list[RealtimeSessionMessage] = Field(default_factory=list)


def sessions_file_path(settings: Settings | None = None) -> Path:
    active = settings or get_settings()
    return active.settings_file.parent / "realtime-sessions.json"


def _load_sessions_unlocked(path: Path) -> list[RealtimeSessionRecord]:
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    items = raw.get("sessions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
    records: list[RealtimeSessionRecord] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            records.append(RealtimeSessionRecord.model_validate(item))
        except Exception:
            continue
    return records


def _save_sessions_unlocked(path: Path, records: list[RealtimeSessionRecord]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"sessions": [r.model_dump(mode="json") for r in records[:_MAX_SESSIONS]]}
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(payload, ensure_ascii=False, indent=2))
        last_err: OSError | None = None
        for attempt in range(6):
            try:
                os.replace(tmp_name, path)
                last_err = None
                break
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.02 * (attempt + 1))
        if last_err is not None:
            raise last_err
    finally:
        Path(tmp_name).unlink(missing_ok=True)


def list_realtime_sessions(
    *,
    mode: Literal["local", "cloud"] | None = None,
    settings: Settings | None = None,
) -> list[RealtimeSessionRecord]:
    path = sessions_file_path(settings)
    with _SESSIONS_LOCK:
        records = _load_sessions_unlocked(path)
    if mode is not None:
        records = [r for r in records if r.mode == mode]
    records.sort(key=lambda r: r.updated_at, reverse=True)
    return records


def get_realtime_session(session_id: str, *, settings: Settings | None = None) -> RealtimeSessionRecord | None:
    path = sessions_file_path(settings)
    with _SESSIONS_LOCK:
        records = _load_sessions_unlocked(path)
    return next((r for r in records if r.id == session_id), None)


def save_realtime_session(
    payload: RealtimeSessionSaveRequest,
    *,
    settings: Settings | None = None,
) -> RealtimeSessionRecord:
    now = _utc_now()
    first_user = next((m.text.strip() for m in payload.messages if m.role == "user" and m.text.strip()), "")
    default_title = (first_user[:28] + ("…" if len(first_user) > 28 else "")) if first_user else "实时对话记录"
    title = (payload.title or "").strip() or default_title
    path = sessions_file_path(settings)
    with _SESSIONS_LOCK:
        records = _load_sessions_unlocked(path)
        if payload.id:
            for idx, existing in enumerate(records):
                if existing.id == payload.id:
                    updated = existing.model_copy(
                        update={
                            "title": title,
                            "mode": payload.mode,
                            "engine": payload.engine or existing.engine,
                            "voice_name": payload.voice_name or existing.voice_name,
                            "persona_name": payload.persona_name or existing.persona_name,
                            "messages": payload.messages,
                            "updated_at": now,
                        }
                    )
                    records.pop(idx)
                    records.insert(0, updated)
                    _save_sessions_unlocked(path, records)
                    return updated
        created = RealtimeSessionRecord(
            id=payload.id or uuid4().hex[:12],
            title=title,
            mode=payload.mode,
            engine=payload.engine,
            voice_name=payload.voice_name,
            persona_name=payload.persona_name,
            messages=payload.messages,
            created_at=now,
            updated_at=now,
        )
        records.insert(0, created)
        _save_sessions_unlocked(path, records)
        return created


def delete_realtime_session(session_id: str, *, settings: Settings | None = None) -> bool:
    path = sessions_file_path(settings)
    with _SESSIONS_LOCK:
        records = _load_sessions_unlocked(path)
        remaining = [r for r in records if r.id != session_id]
        if len(remaining) == len(records):
            return False
        _save_sessions_unlocked(path, remaining)
        return True


def export_realtime_session_text(record: RealtimeSessionRecord, fmt: Literal["md", "txt"] = "md") -> str:
    mode_label = "本地流式实时" if record.mode == "local" else "云端实时对话"
    if fmt == "txt":
        lines = [
            f"标题：{record.title}",
            f"通道：{mode_label}",
        ]
        if record.engine:
            lines.append(f"引擎：{record.engine}")
        if record.voice_name:
            lines.append(f"音色：{record.voice_name}")
        if record.persona_name:
            lines.append(f"人设：{record.persona_name}")
        lines.append(f"更新时间：{record.updated_at}")
        lines.append("")
        for msg in record.messages:
            speaker = "我" if msg.role == "user" else (msg.voice_name or record.voice_name or "AI")
            lines.append(f"[{speaker}] {msg.text}")
        return "\n".join(lines).strip() + "\n"

    lines = [
        f"# {record.title}",
        "",
        f"- **通道**：{mode_label}",
    ]
    if record.engine:
        lines.append(f"- **引擎**：`{record.engine}`")
    if record.voice_name:
        lines.append(f"- **音色**：{record.voice_name}")
    if record.persona_name:
        lines.append(f"- **人设**：{record.persona_name}")
    lines.append(f"- **更新时间**：{record.updated_at}")
    lines.append("")
    lines.append("---")
    lines.append("")
    for msg in record.messages:
        speaker = "我" if msg.role == "user" else (msg.voice_name or record.voice_name or "AI")
        lines.append(f"### {speaker}")
        lines.append("")
        lines.append(msg.text)
        lines.append("")
    return "\n".join(lines).strip() + "\n"
