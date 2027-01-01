from __future__ import annotations

import json
import queue
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from uuid import uuid4

from fastapi import HTTPException

from tts_api.config import Settings, get_settings
from tts_api.schemas import (
    BatchChapterSummary,
    BatchConsistencySummary,
    BatchProject,
    BatchProjectCreate,
    BatchProjectStatus,
    BatchProjectSummary,
    BatchProjectUpdate,
    BatchRoleVoiceConfig,
    BatchSegment,
    BatchSegmentConsistency,
    BatchSegmentPageResponse,
    BatchSegmentStatus,
    SpeechRequest,
    SpeechResult,
    utc_now,
)

_SYNTHESIS_PARAM_FIELDS = (
    "model",
    "reference_audio",
    "reference_text",
    "emotion",
    "voice_prompt",
    "voice",
    "pitch",
    "response_format",
    "speed",
    "cfg",
    "inference_steps",
    "temperature",
    "top_p",
    "top_k",
    "num_beams",
    "repetition_penalty",
    "max_mel_tokens",
    "normalize",
    "denoise",
)

_CLOUD_AUTH_MARKERS = (
    "未检测到豆包",
    "请先登录",
    "cookie 已失效",
    "登录已失效",
    "账号失效",
    "未授权",
    "401",
    "403",
)


def build_chapter_summaries(project: BatchProject) -> list[BatchChapterSummary]:
    grouped: dict[int, list[BatchSegment]] = {}
    for seg in project.segments:
        ch_idx = int(seg.chapter_index or 0)
        grouped.setdefault(ch_idx, []).append(seg)

    multi = len(grouped) > 1
    summaries: list[BatchChapterSummary] = []
    for ch_idx in sorted(grouped.keys()):
        segs = grouped[ch_idx]
        first_title = next((s.chapter_title.strip() for s in segs if s.chapter_title and s.chapter_title.strip()), None)
        ch_title = first_title or (f"第 {ch_idx + 1} 章" if multi else "正文")
        succeeded = sum(1 for s in segs if s.status == BatchSegmentStatus.succeeded)
        failed = sum(1 for s in segs if s.status == BatchSegmentStatus.failed)
        pending = len(segs) - succeeded - failed
        drift = sum(1 for s in segs if s.consistency is not None and s.consistency.status == "drift")
        warning = sum(1 for s in segs if s.consistency is not None and s.consistency.status == "warning")
        total_chars = sum(len(s.text) for s in segs)
        summaries.append(
            BatchChapterSummary(
                chapter_index=ch_idx,
                chapter_title=ch_title,
                total_segments=len(segs),
                succeeded_segments=succeeded,
                failed_segments=failed,
                pending_segments=pending,
                drift_segments=drift,
                warning_segments=warning,
                total_chars=total_chars,
            )
        )
    return summaries


def build_project_summary(project: BatchProject) -> BatchProjectSummary:
    chapters = build_chapter_summaries(project)
    completed = sum(1 for seg in project.segments if seg.status == BatchSegmentStatus.succeeded)
    failed = sum(1 for seg in project.segments if seg.status == BatchSegmentStatus.failed)
    running = sum(1 for seg in project.segments if seg.status == BatchSegmentStatus.running)
    total_chars = sum(len(seg.text) for seg in project.segments)
    return BatchProjectSummary(
        id=project.id,
        title=project.title,
        model=project.model,
        project_mode=project.project_mode,
        roles=project.roles,
        reference_audio=project.reference_audio,
        reference_text=project.reference_text,
        emotion=project.emotion,
        voice_prompt=project.voice_prompt,
        voice=project.voice,
        pitch=project.pitch,
        response_format=project.response_format,
        speed=project.speed,
        cfg=project.cfg,
        inference_steps=project.inference_steps,
        normalize=project.normalize,
        denoise=project.denoise,
        source_file_name=project.source_file_name,
        auto_reroll_drift=project.auto_reroll_drift,
        max_drift_rerolls=project.max_drift_rerolls,
        max_retries=project.max_retries,
        status=project.status,
        pause_reason=project.pause_reason,
        segment_count=len(project.segments),
        completed_count=completed,
        failed_count=failed,
        running_count=running,
        total_chars=total_chars,
        chapter_count=max(1, len(chapters)),
        chapters=chapters,
        consistency_summary=project.consistency_summary,
        created_at=project.created_at,
        updated_at=project.updated_at,
        started_at=project.started_at,
        completed_at=project.completed_at,
    )


def _summarize_segment_consistencies(
    segments: list[BatchSegment],
    *,
    reference_checked: bool = False,
) -> BatchConsistencySummary | None:
    checked = [seg for seg in segments if seg.consistency is not None]
    if not checked:
        return None
    consistent_count = 0
    warning_count = 0
    drift_count = 0
    flagged_ids: list[str] = []
    score_sum = 0.0
    for seg in checked:
        cons = seg.consistency
        assert cons is not None
        score_sum += float(cons.score)
        if cons.status == "drift":
            drift_count += 1
            flagged_ids.append(seg.id)
        elif cons.status == "warning":
            warning_count += 1
            flagged_ids.append(seg.id)
        else:
            consistent_count += 1
    return BatchConsistencySummary(
        checked_count=len(checked),
        consistent_count=consistent_count,
        warning_count=warning_count,
        drift_count=drift_count,
        average_score=round(score_sum / len(checked), 1),
        flagged_segment_ids=flagged_ids,
        reference_checked=reference_checked,
        checked_at=datetime.now(timezone.utc).isoformat(),
    )


class BatchProjectStore:
    def __init__(self, projects_file: Path):
        self.projects_file = projects_file
        self.index_file = projects_file.with_name(f"{projects_file.stem}-index.json")
        self.projects_dir = projects_file.parent / projects_file.stem
        self._lock = threading.RLock()

    def _atomic_write_json(self, path: Path, payload: object) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(payload, ensure_ascii=False, indent=2)
        tmp_path = path.with_name(f".{path.name}.{threading.get_ident()}.{uuid4().hex[:6]}.tmp")
        try:
            tmp_path.write_text(serialized, encoding="utf-8")
            last_exc: OSError | None = None
            for attempt in range(5):
                try:
                    tmp_path.replace(path)
                    last_exc = None
                    break
                except PermissionError as exc:
                    last_exc = exc
                    time.sleep(0.02 * (attempt + 1))
            if last_exc is not None:
                raise last_exc
        finally:
            tmp_path.unlink(missing_ok=True)

    @staticmethod
    def _backup_corrupt_file(path: Path) -> Path | None:
        if not path.exists():
            return None
        target = path.with_name(f"{path.name}.corrupt")
        if target.exists():
            target = path.with_name(f"{path.name}.{int(time.time())}.{uuid4().hex[:4]}.corrupt")
        try:
            path.replace(target)
            return target
        except OSError:
            try:
                shutil.copy2(path, target)
                return target
            except OSError:
                return None

    def _project_path(self, project_id: str) -> Path:
        safe_id = Path(project_id).name
        return self.projects_dir / f"{safe_id}.json"

    def _ensure_migrated(self) -> None:
        if not self.projects_file.exists():
            return
        try:
            raw_text = self.projects_file.read_text(encoding="utf-8")
            payload = json.loads(raw_text)
        except json.JSONDecodeError:
            self._backup_corrupt_file(self.projects_file)
            return
        except OSError:
            return

        raw_projects = payload.get("projects", []) if isinstance(payload, dict) else []
        existing_index = self._read_index_file_raw()
        self.projects_dir.mkdir(parents=True, exist_ok=True)
        for raw in raw_projects:
            try:
                project = BatchProject.model_validate(raw)
            except Exception:
                continue
            target = self._project_path(project.id)
            if not target.exists():
                self._atomic_write_json(target, project.model_dump(mode="json"))
            existing_index.setdefault(project.id, build_project_summary(project))
        self._write_index(existing_index)
        migrated_path = self.projects_file.with_name(f"{self.projects_file.name}.migrated")
        try:
            self.projects_file.replace(migrated_path)
        except OSError:
            pass

    def _read_index_file_raw(self) -> dict[str, BatchProjectSummary]:
        if not self.index_file.exists():
            return {}
        try:
            payload = json.loads(self.index_file.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            self._backup_corrupt_file(self.index_file)
            return {}
        except OSError:
            return {}
        entries = payload.get("projects", {}) if isinstance(payload, dict) else {}
        summaries: dict[str, BatchProjectSummary] = {}
        if isinstance(entries, dict):
            for pid, raw in entries.items():
                try:
                    summary = BatchProjectSummary.model_validate(raw)
                    summaries[summary.id] = summary
                except Exception:
                    continue
        return summaries

    def _write_index(self, summaries: dict[str, BatchProjectSummary]) -> None:
        self._atomic_write_json(
            self.index_file,
            {
                "version": 2,
                "projects": {pid: summary.model_dump(mode="json") for pid, summary in summaries.items()},
            },
        )

    def _rebuild_index_from_dir(self) -> dict[str, BatchProjectSummary]:
        summaries: dict[str, BatchProjectSummary] = {}
        if not self.projects_dir.is_dir():
            return summaries
        for file_path in sorted(self.projects_dir.glob("*.json")):
            if file_path.name.startswith("."):
                continue
            try:
                raw = json.loads(file_path.read_text(encoding="utf-8"))
                project = BatchProject.model_validate(raw)
                summaries[project.id] = build_project_summary(project)
            except json.JSONDecodeError:
                self._backup_corrupt_file(file_path)
            except Exception:
                continue
        if summaries:
            self._write_index(summaries)
        return summaries

    def _load_index(self) -> dict[str, BatchProjectSummary]:
        self._ensure_migrated()
        if self.index_file.exists():
            summaries = self._read_index_file_raw()
            if summaries or not self.projects_dir.is_dir():
                return summaries
        return self._rebuild_index_from_dir()

    def _load_one(self, project_id: str) -> BatchProject | None:
        self._ensure_migrated()
        path = self._project_path(project_id)
        if not path.is_file():
            return None
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return BatchProject.model_validate(raw)
        except json.JSONDecodeError:
            self._backup_corrupt_file(path)
            summaries = self._read_index_file_raw()
            if project_id in summaries:
                summaries.pop(project_id, None)
                self._write_index(summaries)
            return None
        except Exception:
            return None

    def _save_one(self, project: BatchProject) -> None:
        self._ensure_migrated()
        self._atomic_write_json(self._project_path(project.id), project.model_dump(mode="json"))
        summaries = self._read_index_file_raw() if self.index_file.exists() else self._rebuild_index_from_dir()
        summaries[project.id] = build_project_summary(project)
        self._write_index(summaries)

    def _delete_one(self, project_id: str) -> None:
        self._ensure_migrated()
        self._project_path(project_id).unlink(missing_ok=True)
        summaries = self._read_index_file_raw()
        if project_id in summaries:
            summaries.pop(project_id, None)
            self._write_index(summaries)

    def list(self) -> list[BatchProject]:
        with self._lock:
            return sorted(self._load().values(), key=lambda project: project.updated_at, reverse=True)

    def list_summaries(self) -> list[BatchProjectSummary]:
        with self._lock:
            summaries = list(self._load_index().values())
            return sorted(summaries, key=lambda summary: summary.updated_at, reverse=True)

    def get(self, project_id: str) -> BatchProject | None:
        with self._lock:
            return self._load_one(project_id)

    def get_summary(self, project_id: str) -> BatchProjectSummary | None:
        with self._lock:
            summary = self._load_index().get(project_id)
            if summary is not None:
                return summary
            project = self._load_one(project_id)
            return build_project_summary(project) if project is not None else None

    def query_segments(
        self,
        project_id: str,
        *,
        chapter_index: int | None = None,
        status_filter: str | None = None,
        consistency_filter: str | None = None,
        q: str | None = None,
        offset: int = 0,
        limit: int = 30,
    ) -> BatchSegmentPageResponse:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            chapters = build_chapter_summaries(project)
            filtered: list[BatchSegment] = []
            query_clean = (q or "").strip().casefold()
            for seg in project.segments:
                if chapter_index is not None and int(seg.chapter_index or 0) != chapter_index:
                    continue
                if status_filter and status_filter != "all":
                    if seg.status.value != status_filter:
                        continue
                if consistency_filter and consistency_filter != "all":
                    if consistency_filter == "flagged":
                        if seg.consistency is None or seg.consistency.status not in {"drift", "warning"}:
                            continue
                    elif seg.consistency is None or seg.consistency.status != consistency_filter:
                        continue
                if query_clean:
                    haystack = f"{seg.chapter_title or ''} {seg.text}".casefold()
                    if query_clean not in haystack:
                        continue
                filtered.append(seg)
            safe_offset = max(0, int(offset))
            safe_limit = max(1, min(100, int(limit)))
            page_items = filtered[safe_offset : safe_offset + safe_limit]
            return BatchSegmentPageResponse(
                project_id=project.id,
                total_segments=len(project.segments),
                filtered_total=len(filtered),
                offset=safe_offset,
                limit=safe_limit,
                segments=page_items,
                chapters=chapters,
            )

    def create(self, payload: BatchProjectCreate) -> BatchProject:
        with self._lock:
            project = BatchProject(
                id=uuid4().hex,
                title=payload.title.strip(),
                model=payload.model,
                project_mode=payload.project_mode,
                roles=list(payload.roles),
                segments=self._build_segments(payload.segments),
                reference_audio=payload.reference_audio,
                reference_text=payload.reference_text,
                emotion=payload.emotion,
                voice_prompt=payload.voice_prompt,
                voice=payload.voice,
                pitch=payload.pitch,
                response_format=payload.response_format,
                speed=payload.speed,
                cfg=payload.cfg,
                inference_steps=payload.inference_steps,
                temperature=payload.temperature,
                top_p=payload.top_p,
                top_k=payload.top_k,
                num_beams=payload.num_beams,
                repetition_penalty=payload.repetition_penalty,
                max_mel_tokens=payload.max_mel_tokens,
                normalize=payload.normalize,
                denoise=payload.denoise,
                source_file_name=payload.source_file_name,
                auto_reroll_drift=payload.auto_reroll_drift,
                max_drift_rerolls=payload.max_drift_rerolls,
                max_retries=payload.max_retries,
            )
            self._save_one(project)
            return project

    @staticmethod
    def _role_voice_signature(role: BatchRoleVoiceConfig | None) -> tuple | None:
        if role is None:
            return None
        return (
            role.voice or "",
            role.reference_audio or "",
            role.reference_text or "",
            (role.emotion or "").strip(),
            round(float(role.speed), 3),
            int(role.pitch),
        )

    def _diff_changed_roles(
        self,
        old_roles: list[BatchRoleVoiceConfig],
        new_roles: list[BatchRoleVoiceConfig],
    ) -> set[str]:
        old_map = {r.role_name.strip(): r for r in old_roles if r.role_name.strip()}
        new_map = {r.role_name.strip(): r for r in new_roles if r.role_name.strip()}
        changed: set[str] = set()
        for name in set(old_map.keys()) | set(new_map.keys()):
            if self._role_voice_signature(old_map.get(name)) != self._role_voice_signature(new_map.get(name)):
                changed.add(name)
        return changed

    def update(self, project_id: str, values: BatchProjectUpdate) -> BatchProject:
        with self._lock:
            project = self._require_editable_one(project_id)
            payload = values.model_dump(exclude_unset=True)
            params_changed = any(
                field in payload and payload[field] != getattr(project, field)
                for field in _SYNTHESIS_PARAM_FIELDS
            )
            if "project_mode" in payload and payload["project_mode"] != project.project_mode:
                params_changed = True

            changed_roles: set[str] = set()
            if "roles" in payload and values.roles is not None:
                changed_roles = self._diff_changed_roles(project.roles, values.roles)
                payload["roles"] = list(values.roles)

            if "segments" in payload:
                payload["segments"] = self._merge_updated_segments(
                    project.segments,
                    values.segments or [],
                    preserve_succeeded=not params_changed,
                    invalid_roles=changed_roles,
                )
            elif params_changed:
                payload["segments"] = [
                    segment.model_copy(
                        update={
                            "status": BatchSegmentStatus.pending,
                            "result": None,
                            "error": None,
                            "consistency": None,
                        }
                    )
                    for segment in project.segments
                ]
            elif changed_roles:
                payload["segments"] = [
                    segment.model_copy(
                        update={
                            "status": BatchSegmentStatus.pending,
                            "result": None,
                            "error": None,
                            "consistency": None,
                        }
                    )
                    if (segment.speaker_name or "").strip() in changed_roles
                    else segment
                    for segment in project.segments
                ]

            next_segments = payload.get("segments", project.segments)
            all_done = bool(next_segments) and all(
                seg.status == BatchSegmentStatus.succeeded for seg in next_segments
            )
            payload["status"] = BatchProjectStatus.completed if all_done else BatchProjectStatus.draft
            payload["pause_reason"] = None
            if not all_done:
                payload["started_at"] = None
                payload["completed_at"] = None
                if params_changed:
                    payload["consistency_summary"] = None
                else:
                    ref_checked = bool(project.consistency_summary and project.consistency_summary.reference_checked)
                    payload["consistency_summary"] = _summarize_segment_consistencies(
                        next_segments, reference_checked=ref_checked
                    )
            payload["updated_at"] = utc_now()
            updated = project.model_copy(update=payload)
            self._save_one(updated)
            return updated

    def update_single_segment_text(
        self,
        project_id: str,
        segment_id: str,
        text: str,
        *,
        speaker_name: str | None = None,
        emotion: str | None = None,
        pause_after_ms: int | None = None,
    ) -> BatchSegment:
        """Edit one paragraph in place without re-uploading a whole multi-thousand-segment novel."""
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("段落正文不能为空。")
        with self._lock:
            project = self._require_editable_one(project_id)
            next_segments: list[BatchSegment] = []
            updated_segment: BatchSegment | None = None
            needs_resynth = False
            for seg in project.segments:
                if seg.id != segment_id:
                    next_segments.append(seg)
                    continue
                next_speaker = (speaker_name.strip() or None) if speaker_name is not None else seg.speaker_name
                next_emotion = (emotion.strip() or None) if emotion is not None else seg.emotion
                needs_resynth = (
                    seg.text.strip() != clean_text
                    or (seg.speaker_name or "") != (next_speaker or "")
                    or (seg.emotion or "") != (next_emotion or "")
                )
                seg_patch: dict[str, object] = {
                    "text": clean_text,
                    "speaker_name": next_speaker,
                    "emotion": next_emotion,
                }
                if pause_after_ms is not None:
                    seg_patch["pause_after_ms"] = max(0, min(3000, int(pause_after_ms)))
                if needs_resynth:
                    seg_patch.update(
                        {
                            "status": BatchSegmentStatus.pending,
                            "result": None,
                            "error": None,
                            "consistency": None,
                        }
                    )
                updated_segment = seg.model_copy(update=seg_patch)
                next_segments.append(updated_segment)
            if updated_segment is None:
                raise KeyError(segment_id)
            proj_patch: dict[str, object] = {
                "segments": next_segments,
                "updated_at": utc_now(),
            }
            if needs_resynth:
                ref_checked = bool(project.consistency_summary and project.consistency_summary.reference_checked)
                proj_patch.update(
                    {
                        "status": BatchProjectStatus.draft,
                        "completed_at": None,
                        "pause_reason": None,
                        "consistency_summary": _summarize_segment_consistencies(
                            next_segments, reference_checked=ref_checked
                        ),
                    }
                )
            self._save_one(project.model_copy(update=proj_patch))
            return updated_segment

    def reset_segments(self, project_id: str, segment_ids: list[str]) -> BatchProject:
        """Reset selected segments back to pending so only those paragraphs regenerate."""
        target_ids = {sid for sid in segment_ids if sid}
        if not target_ids:
            raise RuntimeError("请至少选择一个需要重新生成的段落。")
        with self._lock:
            project = self._require_editable_one(project_id)
            matched = 0
            next_segments: list[BatchSegment] = []
            for segment in project.segments:
                if segment.id in target_ids:
                    matched += 1
                    next_segments.append(
                        segment.model_copy(
                            update={
                                "status": BatchSegmentStatus.pending,
                                "error": None,
                                "result": None,
                                "consistency": None,
                            }
                        )
                    )
                else:
                    next_segments.append(segment)
            if matched == 0:
                raise KeyError(next(iter(target_ids)))
            updated = project.model_copy(
                update={
                    "segments": next_segments,
                    "status": BatchProjectStatus.draft,
                    "pause_reason": None,
                    "completed_at": None,
                    "updated_at": utc_now(),
                }
            )
            self._save_one(updated)
            return updated

    def save_consistency_results(
        self,
        project_id: str,
        segment_results: dict[str, BatchSegmentConsistency],
        summary: BatchConsistencySummary,
    ) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            next_segments = [
                segment.model_copy(update={"consistency": segment_results.get(segment.id)})
                for segment in project.segments
            ]
            updated = project.model_copy(
                update={
                    "segments": next_segments,
                    "consistency_summary": summary,
                    "updated_at": utc_now(),
                }
            )
            self._save_one(updated)
            return updated

    def remove_segment_result_history(self, project_id: str, segment_id: str) -> BatchProject:
        """Forget one batch result after its entity file was removed manually."""
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status in {BatchProjectStatus.queued, BatchProjectStatus.running, BatchProjectStatus.cancelling}:
                raise RuntimeError("批量任务正在执行，不能移除当前成果记录。")
            segment = next((item for item in project.segments if item.id == segment_id), None)
            if segment is None:
                raise KeyError(segment_id)
            if segment.result is None:
                raise RuntimeError("该批量成果记录已经移除。")
            updated_segments = [
                item.model_copy(update={"result": None}) if item.id == segment_id else item
                for item in project.segments
            ]
            updated = project.model_copy(update={"segments": updated_segments, "updated_at": utc_now()})
            self._save_one(updated)
            return updated

    def delete_terminal(
        self,
        project_id: str,
        *,
        delete_files: bool = False,
        output_dir: Path | None = None,
    ) -> dict[str, object]:
        """Remove one finished batch project record, optionally cleaning managed output audio files."""
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status in {BatchProjectStatus.queued, BatchProjectStatus.running, BatchProjectStatus.cancelling}:
                raise RuntimeError("进行中的批量项目不能删除记录。")
            deleted_files = 0
            if delete_files and output_dir is not None:
                root = output_dir.expanduser().resolve()
                seen_paths: set[Path] = set()
                for seg in project.segments:
                    if seg.result is None or not seg.result.file_path:
                        continue
                    try:
                        cand = Path(seg.result.file_path).expanduser().resolve()
                        cand.relative_to(root)
                    except (OSError, ValueError):
                        continue
                    if cand in seen_paths or not cand.is_file():
                        continue
                    seen_paths.add(cand)
                    try:
                        cand.unlink(missing_ok=True)
                        deleted_files += 1
                    except OSError:
                        pass
            self._delete_one(project_id)
            return {"project_id": project_id, "deleted_files": deleted_files}

    def queue(self, project_id: str) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status == BatchProjectStatus.queued:
                raise RuntimeError("项目已在生成队列中。")
            if project.status in {BatchProjectStatus.running, BatchProjectStatus.cancelling}:
                raise RuntimeError("项目正在生成或等待安全停止。")
            if project.status == BatchProjectStatus.cancelled:
                raise RuntimeError("项目已停止，请使用继续生成。")
            if not project.segments:
                raise RuntimeError("项目没有可生成的片段。")
            queued = project.model_copy(
                update={
                    "status": BatchProjectStatus.queued,
                    "pause_reason": None,
                    "updated_at": utc_now(),
                    "completed_at": None,
                }
            )
            self._save_one(queued)
            return queued

    def reset_failed(self, project_id: str) -> BatchProject:
        with self._lock:
            project = self._require_editable_one(project_id)
            if project.status != BatchProjectStatus.failed:
                raise RuntimeError("只有包含失败片段的项目可以重试。")
            segments = [
                segment.model_copy(update={"status": BatchSegmentStatus.pending, "error": None, "result": None})
                if segment.status == BatchSegmentStatus.failed
                else segment
                for segment in project.segments
            ]
            updated = project.model_copy(
                update={
                    "segments": segments,
                    "status": BatchProjectStatus.draft,
                    "pause_reason": None,
                    "completed_at": None,
                    "updated_at": utc_now(),
                }
            )
            self._save_one(updated)
            return updated

    def cancel(self, project_id: str) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status in {BatchProjectStatus.cancelling, BatchProjectStatus.cancelled}:
                return project
            if project.status == BatchProjectStatus.queued:
                cancelled = project.model_copy(
                    update={
                        "status": BatchProjectStatus.cancelled,
                        "updated_at": utc_now(),
                        "completed_at": utc_now(),
                    }
                )
            elif project.status == BatchProjectStatus.running:
                cancelled = project.model_copy(
                    update={
                        "status": BatchProjectStatus.cancelling,
                        "updated_at": utc_now(),
                    }
                )
            else:
                raise RuntimeError("当前项目不在可停止状态。")
            self._save_one(cancelled)
            return cancelled

    def pause_with_reason(self, project_id: str, reason: str) -> BatchProject:
        """Pause a running project cleanly (e.g. cloud circuit breaker) while preserving progress."""
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            segments = [
                seg.model_copy(update={"status": BatchSegmentStatus.pending})
                if seg.status == BatchSegmentStatus.running
                else seg
                for seg in project.segments
            ]
            paused = project.model_copy(
                update={
                    "segments": segments,
                    "status": BatchProjectStatus.cancelled,
                    "pause_reason": reason.strip()[:300],
                    "completed_at": utc_now(),
                    "updated_at": utc_now(),
                }
            )
            self._save_one(paused)
            return paused

    def resume(self, project_id: str) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status != BatchProjectStatus.cancelled:
                raise RuntimeError("只有已停止的项目可以继续生成。")
            segments = [
                segment.model_copy(update={"status": BatchSegmentStatus.pending, "error": None})
                if segment.status in {BatchSegmentStatus.running, BatchSegmentStatus.failed}
                else segment
                for segment in project.segments
            ]
            resumed = project.model_copy(
                update={
                    "segments": segments,
                    "status": BatchProjectStatus.queued,
                    "pause_reason": None,
                    "started_at": None,
                    "completed_at": None,
                    "updated_at": utc_now(),
                }
            )
            self._save_one(resumed)
            return resumed

    def mark_running(self, project_id: str) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status != BatchProjectStatus.queued:
                return project
            running = project.model_copy(
                update={
                    "status": BatchProjectStatus.running,
                    "pause_reason": None,
                    "started_at": utc_now(),
                    "completed_at": None,
                    "updated_at": utc_now(),
                }
            )
            self._save_one(running)
            return running

    def mark_segment_running(self, project_id: str, segment_id: str) -> BatchProject | None:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status != BatchProjectStatus.running:
                return None
            return self._update_segment(
                project_id,
                segment_id,
                {"status": BatchSegmentStatus.running, "attempts": "increment", "error": None},
            )

    def mark_segment_pending(self, project_id: str, segment_id: str) -> BatchProject:
        return self._update_segment(
            project_id,
            segment_id,
            {"status": BatchSegmentStatus.pending},
        )

    def mark_segment_succeeded(
        self,
        project_id: str,
        segment_id: str,
        result: SpeechResult,
        *,
        consistency: BatchSegmentConsistency | None = None,
        reference_checked: bool = False,
        extra_attempts: int = 0,
    ) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            segments: list[BatchSegment] = []
            found = False
            for segment in project.segments:
                if segment.id != segment_id:
                    segments.append(segment)
                    continue
                found = True
                patch: dict[str, object] = {
                    "status": BatchSegmentStatus.succeeded,
                    "result": result,
                    "error": None,
                    "attempts": segment.attempts + max(0, int(extra_attempts)),
                }
                if consistency is not None:
                    patch["consistency"] = consistency
                segments.append(segment.model_copy(update=patch))
            if not found:
                raise KeyError(segment_id)
            proj_patch: dict[str, object] = {"segments": segments, "updated_at": utc_now()}
            if consistency is not None:
                proj_patch["consistency_summary"] = _summarize_segment_consistencies(
                    segments, reference_checked=reference_checked
                )
            updated = project.model_copy(update=proj_patch)
            self._save_one(updated)
            return updated

    def mark_segment_failed(
        self,
        project_id: str,
        segment_id: str,
        error: str,
        *,
        extra_attempts: int = 0,
    ) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            segments: list[BatchSegment] = []
            found = False
            for segment in project.segments:
                if segment.id != segment_id:
                    segments.append(segment)
                    continue
                found = True
                segments.append(
                    segment.model_copy(
                        update={
                            "status": BatchSegmentStatus.failed,
                            "error": error,
                            "attempts": segment.attempts + max(0, int(extra_attempts)),
                        }
                    )
                )
            if not found:
                raise KeyError(segment_id)
            updated = project.model_copy(update={"segments": segments, "updated_at": utc_now()})
            self._save_one(updated)
            return updated

    def mark_finished(self, project_id: str, *, partial_scope: bool = False) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            if project.status == BatchProjectStatus.cancelled:
                return project
            has_failed = any(segment.status == BatchSegmentStatus.failed for segment in project.segments)
            all_succeeded = bool(project.segments) and all(
                segment.status == BatchSegmentStatus.succeeded for segment in project.segments
            )
            if project.status == BatchProjectStatus.cancelling:
                status = BatchProjectStatus.cancelled
                completed_at = utc_now()
            elif has_failed:
                status = BatchProjectStatus.failed
                completed_at = utc_now()
            elif partial_scope and not all_succeeded:
                status = BatchProjectStatus.draft
                completed_at = None
            else:
                status = BatchProjectStatus.completed
                completed_at = utc_now()
            finished = project.model_copy(
                update={"status": status, "completed_at": completed_at, "updated_at": utc_now()}
            )
            self._save_one(finished)
            return finished

    def recover_after_restart(self) -> list[str]:
        """Resume untouched queued projects and make interrupted work user-controlled."""
        with self._lock:
            projects = self._load()
            queued_project_ids: list[str] = []
            for project in projects.values():
                if project.status == BatchProjectStatus.queued:
                    queued_project_ids.append(project.id)
                    continue
                if project.status not in {BatchProjectStatus.running, BatchProjectStatus.cancelling}:
                    continue
                segments = [
                    segment.model_copy(update={"status": BatchSegmentStatus.pending})
                    if segment.status == BatchSegmentStatus.running
                    else segment
                    for segment in project.segments
                ]
                recovered = project.model_copy(
                    update={
                        "segments": segments,
                        "status": BatchProjectStatus.cancelled,
                        "completed_at": utc_now(),
                        "updated_at": utc_now(),
                    }
                )
                self._save_one(recovered)
            return sorted(queued_project_ids, key=lambda project_id: projects[project_id].created_at)

    def _update_project(self, project_id: str, values: dict) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            updated = project.model_copy(update={**values, "updated_at": utc_now()})
            self._save_one(updated)
            return updated

    def _update_segment(self, project_id: str, segment_id: str, values: dict) -> BatchProject:
        with self._lock:
            project = self._load_one(project_id)
            if project is None:
                raise KeyError(project_id)
            segments: list[BatchSegment] = []
            found = False
            for segment in project.segments:
                if segment.id != segment_id:
                    segments.append(segment)
                    continue
                found = True
                payload = dict(values)
                if payload.get("attempts") == "increment":
                    payload["attempts"] = segment.attempts + 1
                segments.append(segment.model_copy(update=payload))
            if not found:
                raise KeyError(segment_id)
            updated = project.model_copy(update={"segments": segments, "updated_at": utc_now()})
            self._save_one(updated)
            return updated

    def _require_editable_one(self, project_id: str) -> BatchProject:
        project = self._load_one(project_id)
        if project is None:
            raise KeyError(project_id)
        if project.status in {BatchProjectStatus.queued, BatchProjectStatus.running, BatchProjectStatus.cancelling}:
            raise RuntimeError("项目已进入队列，暂不能编辑。")
        return project

    def _build_segments(self, drafts) -> list[BatchSegment]:
        return [
            BatchSegment(
                id=(draft.id or uuid4().hex),
                position=index,
                text=draft.text.strip(),
                chapter_index=int(getattr(draft, "chapter_index", 0) or 0),
                chapter_title=getattr(draft, "chapter_title", None),
                speaker_name=getattr(draft, "speaker_name", None),
                emotion=getattr(draft, "emotion", None),
                pause_after_ms=getattr(draft, "pause_after_ms", None),
            )
            for index, draft in enumerate(drafts, start=1)
            if draft.text.strip()
        ]

    def _merge_updated_segments(
        self,
        existing_segments: list[BatchSegment],
        drafts,
        *,
        preserve_succeeded: bool,
        invalid_roles: set[str] | None = None,
    ) -> list[BatchSegment]:
        if not preserve_succeeded:
            return self._build_segments(drafts)

        invalid_role_set = invalid_roles or set()
        by_id = {seg.id: seg for seg in existing_segments}
        unused_by_key: dict[tuple[str, str, str], list[BatchSegment]] = {}
        for seg in existing_segments:
            if seg.status == BatchSegmentStatus.succeeded and seg.result is not None:
                key = (seg.text.strip(), (seg.speaker_name or "").strip(), (seg.emotion or "").strip())
                unused_by_key.setdefault(key, []).append(seg)

        used_ids: set[str] = set()
        merged: list[BatchSegment] = []
        position = 0
        for draft in drafts:
            clean_text = draft.text.strip()
            if not clean_text:
                continue
            position += 1
            ch_idx = int(getattr(draft, "chapter_index", 0) or 0)
            ch_title = getattr(draft, "chapter_title", None)
            speaker = getattr(draft, "speaker_name", None)
            speaker_clean = (speaker or "").strip()
            emotion = getattr(draft, "emotion", None)
            emotion_clean = (emotion or "").strip()
            pause_after_ms = getattr(draft, "pause_after_ms", None)

            reused: BatchSegment | None = None
            if speaker_clean not in invalid_role_set:
                if draft.id and draft.id in by_id and draft.id not in used_ids:
                    candidate = by_id[draft.id]
                    if (
                        candidate.status == BatchSegmentStatus.succeeded
                        and candidate.result is not None
                        and candidate.text.strip() == clean_text
                        and (candidate.speaker_name or "").strip() == speaker_clean
                        and (candidate.emotion or "").strip() == emotion_clean
                    ):
                        reused = candidate
                if reused is None:
                    key_bucket = unused_by_key.get((clean_text, speaker_clean, emotion_clean)) or []
                    while key_bucket:
                        candidate = key_bucket.pop(0)
                        if candidate.id not in used_ids:
                            reused = candidate
                            break

            if reused is not None:
                used_ids.add(reused.id)
                merged.append(
                    reused.model_copy(
                        update={
                            "position": position,
                            "text": clean_text,
                            "chapter_index": ch_idx if ch_title is not None or ch_idx > 0 else reused.chapter_index,
                            "chapter_title": ch_title if ch_title is not None else reused.chapter_title,
                            "speaker_name": speaker if speaker is not None else reused.speaker_name,
                            "emotion": emotion if emotion is not None else reused.emotion,
                            "pause_after_ms": pause_after_ms if pause_after_ms is not None else reused.pause_after_ms,
                        }
                    )
                )
            else:
                new_id = draft.id if (draft.id and draft.id not in used_ids) else uuid4().hex
                used_ids.add(new_id)
                merged.append(
                    BatchSegment(
                        id=new_id,
                        position=position,
                        text=clean_text,
                        chapter_index=ch_idx,
                        chapter_title=ch_title,
                        speaker_name=speaker,
                        emotion=emotion,
                        pause_after_ms=pause_after_ms,
                    )
                )
        return merged

    def _load(self) -> dict[str, BatchProject]:
        summaries = self._load_index()
        projects: dict[str, BatchProject] = {}
        for pid in list(summaries.keys()):
            project = self._load_one(pid)
            if project is not None:
                projects[project.id] = project
        return projects

    def _save(self, projects: dict[str, BatchProject]) -> None:
        self._ensure_migrated()
        self.projects_dir.mkdir(parents=True, exist_ok=True)
        summaries: dict[str, BatchProjectSummary] = {}
        for pid, project in projects.items():
            self._atomic_write_json(self._project_path(pid), project.model_dump(mode="json"))
            summaries[pid] = build_project_summary(project)
        self._write_index(summaries)


def _is_cloud_model(model_id: str | None) -> bool:
    cleaned = (model_id or "").strip().casefold()
    return cleaned == "doubao-web" or cleaned.startswith("cloud-")


def _is_cloud_auth_error(error_text: str) -> bool:
    lowered = (error_text or "").casefold()
    return any(marker in lowered for marker in _CLOUD_AUTH_MARKERS)


def _is_non_retryable_error(exc: Exception) -> bool:
    if isinstance(exc, HTTPException) and exc.status_code in {400, 404, 422}:
        return True
    if _is_cloud_auth_error(str(exc)):
        return True
    return False


def _safe_unlink_distinct(candidate_path: str | None, keep_path: str | None) -> None:
    if not candidate_path:
        return
    try:
        cand = Path(candidate_path)
        if not cand.is_file():
            return
        if keep_path and cand.resolve() == Path(keep_path).resolve():
            return
        cand.unlink(missing_ok=True)
    except OSError:
        pass


class BatchProjectRunner:
    def __init__(
        self,
        store: BatchProjectStore,
        synthesize: Callable[[SpeechRequest], SpeechResult],
        *,
        retry_backoff_seconds: tuple[float, ...] = (1.5, 3.5),
    ):
        self.store = store
        self.synthesize = synthesize
        self.retry_backoff_seconds = retry_backoff_seconds
        self._local_queue: queue.Queue[str] = queue.Queue()
        self._cloud_queue: queue.Queue[str] = queue.Queue()
        self._queue = self._local_queue
        self._lock = threading.Lock()
        self._local_worker: threading.Thread | None = None
        self._cloud_worker: threading.Thread | None = None
        self._run_scopes: dict[str, tuple[set[int] | None, set[str] | None]] = {}
        for project_id in self.store.recover_after_restart():
            proj = self.store.get(project_id)
            if proj is not None and _is_cloud_model(proj.model):
                self._cloud_queue.put(project_id)
            else:
                self._local_queue.put(project_id)
        if not self._local_queue.empty():
            self._start_worker_if_needed(is_cloud=False)
        if not self._cloud_queue.empty():
            self._start_worker_if_needed(is_cloud=True)

    def enqueue(
        self,
        project_id: str,
        *,
        chapter_indices: list[int] | None = None,
        segment_ids: list[str] | None = None,
    ) -> BatchProject:
        project = self.store.queue(project_id)
        with self._lock:
            if chapter_indices is not None or segment_ids is not None:
                self._run_scopes[project_id] = (
                    {int(idx) for idx in chapter_indices} if chapter_indices is not None else None,
                    {str(sid) for sid in segment_ids if sid} if segment_ids is not None else None,
                )
            else:
                self._run_scopes.pop(project_id, None)
        is_cloud = _is_cloud_model(project.model)
        if is_cloud:
            self._cloud_queue.put(project_id)
        else:
            self._local_queue.put(project_id)
        self._start_worker_if_needed(is_cloud=is_cloud)
        return project

    def cancel(self, project_id: str) -> BatchProject:
        with self._lock:
            self._run_scopes.pop(project_id, None)
        return self.store.cancel(project_id)

    def resume(self, project_id: str) -> BatchProject:
        project = self.store.resume(project_id)
        with self._lock:
            self._run_scopes.pop(project_id, None)
        is_cloud = _is_cloud_model(project.model)
        if is_cloud:
            self._cloud_queue.put(project_id)
        else:
            self._local_queue.put(project_id)
        self._start_worker_if_needed(is_cloud=is_cloud)
        return project

    def _start_worker_if_needed(self, *, is_cloud: bool = False) -> None:
        with self._lock:
            if is_cloud:
                if self._cloud_worker is None or not self._cloud_worker.is_alive():
                    self._cloud_worker = threading.Thread(
                        target=self._drain,
                        args=(self._cloud_queue,),
                        name="open-tts-batch-cloud-runner",
                        daemon=True,
                    )
                    self._cloud_worker.start()
            else:
                if self._local_worker is None or not self._local_worker.is_alive():
                    self._local_worker = threading.Thread(
                        target=self._drain,
                        args=(self._local_queue,),
                        name="open-tts-batch-local-runner",
                        daemon=True,
                    )
                    self._local_worker.start()

    def _sleep_interruptible(self, project_id: str, seconds: float) -> bool:
        if seconds <= 0:
            cur = self.store.get(project_id)
            return cur is not None and cur.status == BatchProjectStatus.running
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            cur = self.store.get(project_id)
            if cur is None or cur.status != BatchProjectStatus.running:
                return False
            time.sleep(min(0.1, max(0.0, deadline - time.monotonic())))
        cur = self.store.get(project_id)
        return cur is not None and cur.status == BatchProjectStatus.running

    def run_project(
        self,
        project_id: str,
        *,
        chapter_indices: list[int] | None = None,
        segment_ids: list[str] | None = None,
    ) -> BatchProject:
        with self._lock:
            queued_scope = self._run_scopes.pop(project_id, None)
        target_chapters: set[int] | None = (
            {int(idx) for idx in chapter_indices}
            if chapter_indices is not None
            else (queued_scope[0] if queued_scope else None)
        )
        target_seg_ids: set[str] | None = (
            {str(sid) for sid in segment_ids if sid}
            if segment_ids is not None
            else (queued_scope[1] if queued_scope else None)
        )
        partial_scope = bool(target_chapters is not None or target_seg_ids is not None)

        project = self.store.mark_running(project_id)
        if project.status != BatchProjectStatus.running:
            return project

        from tts_api.batch_audio import (
            SegmentAcousticFeatures,
            evaluate_project_timbre_consistency,
            evaluate_single_segment_online,
            extract_segment_features,
        )

        ffmpeg_path = get_settings().ffmpeg_path
        role_map = {r.role_name.strip(): r for r in project.roles if r.role_name.strip()}
        is_multi_role = project.project_mode == "drama" or len(role_map) > 1 or len(
            {(seg.speaker_name or "").strip() for seg in project.segments if (seg.speaker_name or "").strip()}
        ) > 1

        default_ref_features: SegmentAcousticFeatures | None = None
        if project.reference_audio:
            ref_path = Path(project.reference_audio)
            if ref_path.is_file():
                try:
                    default_ref_features = extract_segment_features(ref_path, text="", ffmpeg_path=ffmpeg_path)
                except Exception:
                    default_ref_features = None

        role_ref_features: dict[str, SegmentAcousticFeatures | None] = {}
        for role_name, role_cfg in role_map.items():
            if role_cfg.reference_audio:
                rp = Path(role_cfg.reference_audio)
                if rp.is_file():
                    try:
                        role_ref_features[role_name] = extract_segment_features(rp, text="", ffmpeg_path=ffmpeg_path)
                    except Exception:
                        role_ref_features[role_name] = None

        any_ref_checked = (
            (default_ref_features is not None and default_ref_features.timbre_vector is not None)
            or any(f is not None and f.timbre_vector is not None for f in role_ref_features.values())
        )

        # Preload recent succeeded segments per speaker key so resumed runs & multi-role scripts keep isolated baselines
        prior_features_by_speaker: dict[str, list[SegmentAcousticFeatures]] = {}
        prior_succeeded = [
            seg
            for seg in project.segments
            if seg.status == BatchSegmentStatus.succeeded and seg.result and seg.result.file_path
        ]
        for prev_seg in prior_succeeded[-48:]:
            assert prev_seg.result is not None
            prev_path = Path(prev_seg.result.file_path)
            if prev_path.is_file():
                try:
                    pf = extract_segment_features(prev_path, text=prev_seg.text, ffmpeg_path=ffmpeg_path)
                    if pf is not None:
                        s_key = (prev_seg.speaker_name or "").strip() if is_multi_role else "__default__"
                        bucket = prior_features_by_speaker.setdefault(s_key, [])
                        bucket.append(pf)
                        if len(bucket) > 24:
                            prior_features_by_speaker[s_key] = bucket[-24:]
                except Exception:
                    pass

        consecutive_failures = 0
        paused_by_circuit_breaker = False
        max_retries = max(0, min(5, int(project.max_retries or 0)))
        max_rerolls = max(0, min(3, int(project.max_drift_rerolls or 0))) if project.auto_reroll_drift else 0

        for segment in project.segments:
            if segment.status == BatchSegmentStatus.succeeded:
                continue
            if target_chapters is not None and int(segment.chapter_index or 0) not in target_chapters:
                continue
            if target_seg_ids is not None and segment.id not in target_seg_ids:
                continue
            if self.store.mark_segment_running(project_id, segment.id) is None:
                break

            seg_speaker = (segment.speaker_name or "").strip()
            role_cfg = role_map.get(seg_speaker) if seg_speaker else None
            role_has_own_ref = bool(role_cfg is not None and role_cfg.reference_audio)
            eff_ref_audio = role_cfg.reference_audio if role_has_own_ref else project.reference_audio
            if role_has_own_ref:
                # Never fall back to the project's default reference_text when a role
                # uses a distinct reference_audio — mismatched text causes hallucination.
                eff_ref_text = (
                    role_cfg.reference_text
                    if role_cfg.reference_text is not None
                    else (project.reference_text if role_cfg.reference_audio == project.reference_audio else None)
                )
            else:
                eff_ref_text = project.reference_text
            eff_voice = role_cfg.voice if (role_cfg is not None and role_cfg.voice) else project.voice
            eff_emotion = (
                (segment.emotion or "").strip()
                or ((role_cfg.emotion or "").strip() if role_cfg is not None else "")
                or (project.emotion or "").strip()
                or None
            )
            eff_speed = role_cfg.speed if role_cfg is not None else project.speed
            eff_pitch = role_cfg.pitch if role_cfg is not None else project.pitch

            speaker_key = seg_speaker if is_multi_role else "__default__"
            seg_ref_features = role_ref_features.get(seg_speaker, default_ref_features) if is_multi_role else default_ref_features
            seg_prior_features = prior_features_by_speaker.setdefault(speaker_key, [])

            breeze_session_id = (
                f"batch-{project.id}-{speaker_key}"
                if project.model == "breeze_tts2"
                else None
            )

            request = SpeechRequest(
                model=project.model,
                input=segment.text,
                reference_audio=eff_ref_audio,
                reference_text=eff_ref_text,
                emotion=eff_emotion,
                voice_prompt=project.voice_prompt,
                voice=eff_voice,
                pitch=eff_pitch,
                response_format=project.response_format,
                speed=eff_speed,
                cfg=project.cfg,
                inference_steps=project.inference_steps,
                temperature=project.temperature,
                top_p=project.top_p,
                top_k=project.top_k,
                num_beams=project.num_beams,
                repetition_penalty=project.repetition_penalty,
                max_mel_tokens=project.max_mel_tokens,
                normalize=project.normalize,
                denoise=project.denoise,
                session_id=breeze_session_id,
                continuation=True if breeze_session_id else None,
                project_id=project.id,
            )

            result: SpeechResult | None = None
            last_error: str | None = None
            extra_attempts = 0
            aborted_for_cancel = False

            for attempt_idx in range(1 + max_retries):
                try:
                    result = self.synthesize(request)
                    last_error = None
                    break
                except Exception as exc:
                    last_error = str(exc)
                    if attempt_idx >= max_retries or _is_non_retryable_error(exc):
                        break
                    wait_sec = (
                        self.retry_backoff_seconds[min(attempt_idx, len(self.retry_backoff_seconds) - 1)]
                        if self.retry_backoff_seconds
                        else 0.0
                    )
                    if not self._sleep_interruptible(project_id, wait_sec):
                        aborted_for_cancel = True
                        break
                    extra_attempts += 1

            if aborted_for_cancel:
                self.store.mark_segment_pending(project_id, segment.id)
                break

            if result is None:
                self.store.mark_segment_failed(
                    project_id,
                    segment.id,
                    last_error or "语音合成失败",
                    extra_attempts=extra_attempts,
                )
                consecutive_failures += 1
                if project.model == "doubao-web":
                    if _is_cloud_auth_error(last_error or ""):
                        self.store.pause_with_reason(
                            project_id,
                            "云端账号认证失效或未登录，已自动暂停保护进度，重新登录后可从断点继续。",
                        )
                        paused_by_circuit_breaker = True
                        break
                    if consecutive_failures >= 3:
                        self.store.pause_with_reason(
                            project_id,
                            "云端接口连续失败 3 次（可能已限流或网络异常），已自动暂停保护进度，恢复后可从断点继续。",
                        )
                        paused_by_circuit_breaker = True
                        break
            else:
                consecutive_failures = 0
                best_result = result
                best_consistency: BatchSegmentConsistency | None = None
                best_feats: SegmentAcousticFeatures | None = None

                if best_result.file_path and Path(best_result.file_path).is_file():
                    try:
                        best_consistency, best_feats = evaluate_single_segment_online(
                            Path(best_result.file_path),
                            text=segment.text,
                            ref_features=seg_ref_features,
                            prior_features=seg_prior_features,
                            ffmpeg_path=ffmpeg_path,
                        )
                    except Exception:
                        best_consistency, best_feats = None, None

                if max_rerolls > 0 and best_consistency is not None and best_consistency.status == "drift":
                    for _ in range(max_rerolls):
                        latest_state = self.store.get(project_id)
                        if latest_state is None or latest_state.status != BatchProjectStatus.running:
                            break
                        try:
                            reroll_res = self.synthesize(request)
                            extra_attempts += 1
                        except Exception:
                            break
                        reroll_cons: BatchSegmentConsistency | None = None
                        reroll_feats: SegmentAcousticFeatures | None = None
                        if reroll_res.file_path and Path(reroll_res.file_path).is_file():
                            try:
                                reroll_cons, reroll_feats = evaluate_single_segment_online(
                                    Path(reroll_res.file_path),
                                    text=segment.text,
                                    ref_features=seg_ref_features,
                                    prior_features=seg_prior_features,
                                    ffmpeg_path=ffmpeg_path,
                                )
                            except Exception:
                                reroll_cons, reroll_feats = None, None

                        if reroll_cons is not None and reroll_cons.score > best_consistency.score:
                            _safe_unlink_distinct(best_result.file_path, reroll_res.file_path)
                            best_result = reroll_res
                            best_consistency = reroll_cons
                            best_feats = reroll_feats
                        else:
                            _safe_unlink_distinct(reroll_res.file_path, best_result.file_path)

                        if best_consistency.status != "drift":
                            break

                self.store.mark_segment_succeeded(
                    project_id,
                    segment.id,
                    best_result,
                    consistency=best_consistency,
                    reference_checked=any_ref_checked,
                    extra_attempts=extra_attempts,
                )
                if best_feats is not None and (
                    best_consistency is None or best_consistency.status != "drift" or len(seg_prior_features) < 2
                ):
                    seg_prior_features.append(best_feats)
                    if len(seg_prior_features) > 40:
                        prior_features_by_speaker[speaker_key] = seg_prior_features[-40:]

            project = self.store.get(project_id) or project
            if project.status == BatchProjectStatus.cancelling:
                break

        if paused_by_circuit_breaker:
            finished = self.store.get(project_id) or project
        else:
            finished = self.store.mark_finished(project_id, partial_scope=partial_scope)

        succeeded_total = sum(1 for seg in finished.segments if seg.status == BatchSegmentStatus.succeeded)
        if 0 < succeeded_total <= 400:
            try:
                seg_reports, summary = evaluate_project_timbre_consistency(finished, ffmpeg_path=ffmpeg_path)
                if summary.checked_count > 0:
                    finished = self.store.save_consistency_results(project_id, seg_reports, summary)
            except Exception:
                pass
        return finished

    def _drain(self, target_queue: queue.Queue[str] | None = None) -> None:
        q = target_queue or self._local_queue
        while True:
            try:
                project_id = q.get_nowait()
            except queue.Empty:
                return
            try:
                self.run_project(project_id)
            finally:
                q.task_done()


_project_stores: dict[str, BatchProjectStore] = {}
_project_runners: dict[str, BatchProjectRunner] = {}


def get_project_store(settings: Settings | None = None) -> BatchProjectStore:
    active_settings = settings or get_settings()
    key = str(active_settings.projects_file)
    if key not in _project_stores:
        _project_stores[key] = BatchProjectStore(active_settings.projects_file)
    return _project_stores[key]


def get_project_runner(settings: Settings | None = None) -> BatchProjectRunner:
    active_settings = settings or get_settings()
    key = str(active_settings.projects_file)
    if key not in _project_runners:
        from tts_api.routes.speech import synthesize_with_registered_adapter

        _project_runners[key] = BatchProjectRunner(get_project_store(active_settings), synthesize_with_registered_adapter)
    return _project_runners[key]
