"""REST routes for the pronunciation lexicon & text replacement engine."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from tts_api.lexicon import (
    LexiconPreviewRequest,
    LexiconPreviewResponse,
    LexiconRule,
    LexiconRuleCreate,
    LexiconRuleUpdate,
    apply_lexicon,
    create_lexicon_rule,
    delete_lexicon_rule,
    list_lexicon_rules,
    update_lexicon_rule,
)

router = APIRouter(prefix="/v1/lexicon", tags=["lexicon"])


@router.get("", response_model=list[LexiconRule])
def get_lexicon_rules(
    project_id: str | None = Query(default=None),
    include_global: bool = Query(default=True),
) -> list[LexiconRule]:
    return list_lexicon_rules(project_id=project_id, include_global=include_global)


@router.post("", response_model=LexiconRule, status_code=201)
def post_lexicon_rule(payload: LexiconRuleCreate) -> LexiconRule:
    try:
        return create_lexicon_rule(payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.patch("/{rule_id}", response_model=LexiconRule)
def patch_lexicon_rule(rule_id: str, payload: LexiconRuleUpdate) -> LexiconRule:
    try:
        return update_lexicon_rule(rule_id, payload)
    except KeyError:
        raise HTTPException(status_code=404, detail="找不到指定的发音词典规则。")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.delete("/{rule_id}")
def remove_lexicon_rule(rule_id: str) -> dict[str, object]:
    deleted = delete_lexicon_rule(rule_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="找不到指定的发音词典规则。")
    return {"deleted": True, "id": rule_id}


@router.post("/preview", response_model=LexiconPreviewResponse)
def preview_lexicon(payload: LexiconPreviewRequest) -> LexiconPreviewResponse:
    transformed, applied = apply_lexicon(
        payload.text,
        engine=payload.engine,
        project_id=payload.project_id,
    )
    return LexiconPreviewResponse(
        original=payload.text,
        transformed=transformed,
        applied_rules=applied,
    )
