"""Pronunciation lexicon & text replacement preprocessing engine.

Supports global rules and optional batch-project-scoped overrides, plain text or
regex matching, and per-engine scoping (e.g. ``all``, ``indextts2``,
``voxcpm2``, ``breeze_tts2``, ``doubao-web``).
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from uuid import uuid4

from pydantic import BaseModel, Field

from tts_api.config import Settings, get_settings

_LEXICON_LOCK = threading.RLock()
_MAX_PATTERN_LEN = 200
_MAX_REPLACEMENT_LEN = 400
_VALID_ENGINES = frozenset({"all", "indextts2", "voxcpm2", "breeze_tts2", "doubao-web"})


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class LexiconRule(BaseModel):
    id: str = Field(default_factory=lambda: uuid4().hex[:12])
    pattern: str = Field(min_length=1, max_length=_MAX_PATTERN_LEN)
    replacement: str = Field(default="", max_length=_MAX_REPLACEMENT_LEN)
    is_regex: bool = False
    case_sensitive: bool = False
    enabled: bool = True
    engines: list[str] = Field(default_factory=lambda: ["all"])
    project_id: str | None = None
    note: str = Field(default="", max_length=240)
    created_at: str = Field(default_factory=_utc_now)
    updated_at: str = Field(default_factory=_utc_now)


class LexiconRuleCreate(BaseModel):
    pattern: str = Field(min_length=1, max_length=_MAX_PATTERN_LEN)
    replacement: str = Field(default="", max_length=_MAX_REPLACEMENT_LEN)
    is_regex: bool = False
    case_sensitive: bool = False
    enabled: bool = True
    engines: list[str] = Field(default_factory=lambda: ["all"])
    project_id: str | None = None
    note: str = Field(default="", max_length=240)


class LexiconRuleUpdate(BaseModel):
    pattern: str | None = Field(default=None, min_length=1, max_length=_MAX_PATTERN_LEN)
    replacement: str | None = Field(default=None, max_length=_MAX_REPLACEMENT_LEN)
    is_regex: bool | None = None
    case_sensitive: bool | None = None
    enabled: bool | None = None
    engines: list[str] | None = None
    project_id: str | None = None
    note: str | None = Field(default=None, max_length=240)


class LexiconPreviewRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)
    engine: str = "all"
    project_id: str | None = None


class LexiconAppliedMatch(BaseModel):
    rule_id: str
    pattern: str
    replacement: str
    count: int


class LexiconPreviewResponse(BaseModel):
    original: str
    transformed: str
    applied_rules: list[LexiconAppliedMatch] = Field(default_factory=list)


def _normalize_engines(raw: list[str] | None) -> list[str]:
    if not raw:
        return ["all"]
    cleaned: list[str] = []
    for item in raw:
        key = str(item or "").strip().lower()
        if key in _VALID_ENGINES and key not in cleaned:
            cleaned.append(key)
    return cleaned or ["all"]


def _validate_pattern(pattern: str, is_regex: bool, case_sensitive: bool) -> None:
    if not pattern:
        raise ValueError("匹配词条不能为空。")
    if is_regex:
        flags = 0 if case_sensitive else re.IGNORECASE
        try:
            re.compile(pattern, flags)
        except re.error as exc:
            raise ValueError(f"正则表达式语法无效：{exc}") from exc


def lexicon_file_path(settings: Settings | None = None) -> Path:
    active = settings or get_settings()
    return active.settings_file.parent / "lexicon.json"


def _load_rules_unlocked(path: Path) -> list[LexiconRule]:
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    items = raw.get("rules", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
    rules: list[LexiconRule] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            rules.append(LexiconRule.model_validate(item))
        except Exception:
            continue
    return rules


def _save_rules_unlocked(path: Path, rules: list[LexiconRule]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"rules": [rule.model_dump(mode="json") for rule in rules]}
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


def list_lexicon_rules(
    *,
    settings: Settings | None = None,
    project_id: str | None = None,
    include_global: bool = True,
) -> list[LexiconRule]:
    path = lexicon_file_path(settings)
    with _LEXICON_LOCK:
        rules = _load_rules_unlocked(path)
    if project_id is None:
        return rules
    cleaned_pid = project_id.strip() or None
    return [
        rule
        for rule in rules
        if (cleaned_pid and rule.project_id == cleaned_pid)
        or (include_global and not rule.project_id)
    ]


def create_lexicon_rule(payload: LexiconRuleCreate, *, settings: Settings | None = None) -> LexiconRule:
    pattern = payload.pattern
    _validate_pattern(pattern, payload.is_regex, payload.case_sensitive)
    rule = LexiconRule(
        pattern=pattern,
        replacement=payload.replacement,
        is_regex=payload.is_regex,
        case_sensitive=payload.case_sensitive,
        enabled=payload.enabled,
        engines=_normalize_engines(payload.engines),
        project_id=(payload.project_id or "").strip() or None,
        note=payload.note.strip(),
    )
    path = lexicon_file_path(settings)
    with _LEXICON_LOCK:
        rules = _load_rules_unlocked(path)
        rules.insert(0, rule)
        _save_rules_unlocked(path, rules)
    return rule


def update_lexicon_rule(rule_id: str, payload: LexiconRuleUpdate, *, settings: Settings | None = None) -> LexiconRule:
    path = lexicon_file_path(settings)
    with _LEXICON_LOCK:
        rules = _load_rules_unlocked(path)
        for idx, existing in enumerate(rules):
            if existing.id != rule_id:
                continue
            patch = payload.model_dump(exclude_unset=True)
            if "engines" in patch:
                patch["engines"] = _normalize_engines(patch["engines"])
            if "project_id" in patch:
                patch["project_id"] = (patch["project_id"] or "").strip() or None
            if "note" in patch and patch["note"] is not None:
                patch["note"] = str(patch["note"]).strip()
            candidate = existing.model_copy(update={**patch, "updated_at": _utc_now()})
            _validate_pattern(candidate.pattern, candidate.is_regex, candidate.case_sensitive)
            rules[idx] = candidate
            _save_rules_unlocked(path, rules)
            return candidate
    raise KeyError(rule_id)


def delete_lexicon_rule(rule_id: str, *, settings: Settings | None = None) -> bool:
    path = lexicon_file_path(settings)
    with _LEXICON_LOCK:
        rules = _load_rules_unlocked(path)
        remaining = [rule for rule in rules if rule.id != rule_id]
        if len(remaining) == len(rules):
            return False
        _save_rules_unlocked(path, remaining)
        return True


def apply_lexicon(
    text: str,
    *,
    engine: str = "all",
    project_id: str | None = None,
    settings: Settings | None = None,
) -> tuple[str, list[LexiconAppliedMatch]]:
    """Apply enabled project-scoped then global pronunciation lexicon rules."""
    if not text:
        return text, []
    path = lexicon_file_path(settings)
    with _LEXICON_LOCK:
        all_rules = _load_rules_unlocked(path)
    if not all_rules:
        return text, []

    engine_key = (engine or "all").strip().lower()
    cleaned_pid = (project_id or "").strip() or None

    # Project overrides run first, followed by global rules.
    project_rules: list[LexiconRule] = []
    global_rules: list[LexiconRule] = []
    for rule in all_rules:
        if not rule.enabled or not rule.pattern:
            continue
        engines = set(rule.engines or ["all"])
        if "all" not in engines and engine_key != "all" and engine_key not in engines:
            continue
        if cleaned_pid and rule.project_id == cleaned_pid:
            project_rules.append(rule)
        elif not rule.project_id:
            global_rules.append(rule)

    ordered = [*project_rules, *global_rules]
    if not ordered:
        return text, []

    current = text
    applied: list[LexiconAppliedMatch] = []
    for rule in ordered:
        flags = 0 if rule.case_sensitive else re.IGNORECASE
        try:
            if rule.is_regex:
                compiled = re.compile(rule.pattern, flags)
                new_text, count = compiled.subn(rule.replacement, current)
            elif rule.case_sensitive:
                count = current.count(rule.pattern)
                new_text = current.replace(rule.pattern, rule.replacement) if count else current
            else:
                compiled = re.compile(re.escape(rule.pattern), re.IGNORECASE)
                new_text, count = compiled.subn(lambda _m: rule.replacement, current)
        except re.error:
            continue
        if count > 0:
            current = new_text
            applied.append(
                LexiconAppliedMatch(
                    rule_id=rule.id,
                    pattern=rule.pattern,
                    replacement=rule.replacement,
                    count=count,
                )
            )
    return current, applied
