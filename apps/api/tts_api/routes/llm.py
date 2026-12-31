from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from tts_api.llm import DEFAULT_SYSTEM_PROMPT, chat_completion, parse_json_content, strip_thinking_tags, test_chat_connection


router = APIRouter(prefix="/v1/llm", tags=["llm"])

DRAMA_SCRIPT_INSTRUCTION = (
    "你是 OpenTTS Studio 的专业广播剧与短剧配音编剧。根据用户的主题与题材，"
    "创作一段适合多角色直接配音朗读的中文短剧脚本。\n"
    "创作规范：\n"
    "1. 台词必须自然口语化、有戏剧张力与情绪起伏，适合直接送入 TTS 语音合成；\n"
    "2. 严禁在 text 正文里夹带括号动作说明（如「（冷笑）」「[叹气]」）、音效词或角色名前缀，情绪和语气请全部写进 emotion 字段；\n"
    "3. 单句台词控制在 15~85 字左右，交替对话紧凑自然，pause_after_ms 表示该句结束后的戏剧停顿毫秒数（150~900）；\n"
    "4. 只输出严格合法的 JSON（不要 Markdown 代码块、不要额外解释），结构如下：\n"
    '{"title":"短剧标题","roles":[{"name":"角色名","persona":"人设与声线建议","suggested_emotion":"默认语气"}],'
    '"lines":[{"speaker":"角色名","emotion":"本句情绪","pause_after_ms":280,"text":"可直接朗读的台词正文"}]}'
)


VOICE_PROMPT_POLISH_INSTRUCTION = (
    "你是 OpenTTS Studio 的专业语音设计提示词编辑。用户只会给出几个关键词，"
    "请把它们整理成适用于指定语音模型的中文控制提示词。保留用户明确表达的性别、年龄、"
    "音色、情绪、语速和角色设定，不编造具体人物、经历或品牌。根据目标模型和生成模式"
    "选择模型能理解的自然描述，避免 Markdown、标签和解释性前缀。"
    "只输出 JSON，不要 Markdown 代码围栏，字段必须为：prompt（单段可直接用于模型的提示词）、"
    "summary（不超过 30 字的概括）、suggestions（最多 3 条简短可选建议）。"
)


TEXT_TRANSFORM_INSTRUCTIONS = {
    "rewrite_script": (
        "把文本改写成自然、顺口、适合 TTS 直接朗读的中文配音稿。保持事实、数字和核心意思，"
        "不添加没有依据的信息；修复明显病句，合理处理口语停顿；只输出改写后的正文。"
    ),
    "proofread": (
        "校对 ASR 转写文本，修正明显的错字、漏字、重复、标点和断句问题。尽量保持原意、"
        "专有名词、时间数字和说话人的语气；无法确定的内容不要凭空补写，只输出校对后的正文。"
    ),
    "summarize": (
        "总结文本的核心内容，保留关键人物、事件、结论和时间。用简洁清晰的中文输出，"
        "不要输出分析过程、标题、Markdown 或文本之外的推断。"
    ),
    "translate": (
        "保留专有名词、数字、时间和原文事实，表达自然。"
        "不要附加解释、译者说明或 Markdown，只输出译文正文。"
    )
}


class LlmRequest(BaseModel):
    base_url: str = Field(min_length=1, max_length=2048)
    model: str = Field(min_length=1, max_length=512)
    api_key: str = Field(default="", max_length=16384)
    system_prompt: str = Field(default=DEFAULT_SYSTEM_PROMPT, max_length=16384)
    temperature: float = Field(default=0.7, ge=0, le=2)
    max_tokens: int = Field(default=512, ge=1, le=8192)


class LlmTestRequest(LlmRequest):
    pass


class PolishPromptRequest(LlmRequest):
    keywords: str = Field(min_length=1, max_length=4000)
    model_name: str = Field(default="VoxCPM2", max_length=120)
    mode: str = Field(default="音色设计", max_length=80)


class TextTransformRequest(LlmRequest):
    operation: str = Field(pattern="^(rewrite_script|proofread|summarize|translate)$")
    text: str = Field(min_length=1, max_length=50000)
    target_language: str = Field(default="中文", max_length=40)
    style: str = Field(default="自然、适合直接朗读", max_length=240)


@router.get("/status")
def llm_status() -> dict[str, str]:
    return {"protocol": "openai-compatible", "status": "ready"}


@router.post("/test")
def test_llm(request: LlmTestRequest) -> dict:
    try:
        result = test_chat_connection(
            base_url=request.base_url,
            model=request.model,
            api_key=request.api_key,
            timeout_seconds=30,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "ok": True,
        "model": result["model"],
        "reply": result["reply"],
        "ttft_ms": result.get("ttft_ms"),
        "slow_for_realtime": bool(result.get("slow_for_realtime")),
    }


@router.post("/polish-prompt")
def polish_prompt(request: PolishPromptRequest) -> dict:
    user_content = f"目标模型：{request.model_name}\n生成模式：{request.mode}\n用户关键词：{request.keywords.strip()}"
    try:
        result = chat_completion(
            base_url=request.base_url,
            model=request.model,
            api_key=request.api_key,
            messages=[
                {"role": "system", "content": VOICE_PROMPT_POLISH_INSTRUCTION},
                {"role": "user", "content": user_content},
            ],
            temperature=request.temperature,
            max_tokens=max(request.max_tokens, 256),
            timeout_seconds=90,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    cleaned_content = strip_thinking_tags(result["content"]) or result["content"]
    parsed = parse_json_content(cleaned_content)
    if not parsed:
        parsed = {"prompt": cleaned_content, "summary": "已根据关键词整理", "suggestions": []}
    prompt = str(parsed.get("prompt") or cleaned_content).strip()
    summary = str(parsed.get("summary") or "已根据关键词整理").strip()
    raw_suggestions = parsed.get("suggestions")
    suggestions = [str(item).strip() for item in raw_suggestions if str(item).strip()][:3] if isinstance(raw_suggestions, list) else []
    return {"prompt": prompt, "summary": summary, "suggestions": suggestions, "model": result["model"]}


@router.post("/transform-text")
def transform_text(request: TextTransformRequest) -> dict:
    instruction = TEXT_TRANSFORM_INSTRUCTIONS[request.operation]
    if request.operation == "translate":
        instruction = f"把文本翻译成{request.target_language}。{instruction}"
    system = f"你是 OpenTTS Studio 的文本处理助手。{instruction}"
    if request.style.strip() and request.operation == "rewrite_script":
        system += f"\n额外风格要求：{request.style.strip()}。"
    try:
        result = chat_completion(
            base_url=request.base_url,
            model=request.model,
            api_key=request.api_key,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": request.text.strip()},
            ],
            temperature=request.temperature,
            max_tokens=max(request.max_tokens, 1024 if request.operation in {"translate", "rewrite_script"} else 512),
            timeout_seconds=120,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    cleaned_text = strip_thinking_tags(result["content"]) or result["content"]
    return {"text": cleaned_text, "operation": request.operation, "target_language": request.target_language, "model": result["model"]}


class GenerateDramaRequest(LlmRequest):
    topic: str = Field(min_length=1, max_length=3000)
    genre: str = Field(default="现代情感对话", max_length=60)
    roles: list[str] = Field(default_factory=list, max_length=12)
    line_count: int = Field(default=10, ge=4, le=30)
    include_narrator: bool = True


_PLAIN_LINE_RE = re.compile(
    r"^\s*(?:[\[【]\s*([^\]】]{1,24})\s*[\]】]|([^\s：:()（）【】\[\]]{1,16}))\s*(?:[（(]([^）)]{1,30})[）)])?\s*[：:]\s*(.+?)\s*$"
)


def _strip_leading_speaker(speaker: str, text: str) -> str:
    clean = (text or "").strip()
    if not clean or not speaker:
        return clean
    prefix_re = re.compile(rf"^(?:[\[【]?\s*{re.escape(speaker)}\s*[\]】]?\s*[：:]\s*)")
    return prefix_re.sub("", clean).strip() or clean


def _parse_plain_drama_fallback(raw: str) -> tuple[list[dict], list[dict]]:
    roles_seen: dict[str, dict] = {}
    lines: list[dict] = []
    for row in (raw or "").splitlines():
        m = _PLAIN_LINE_RE.match(row.strip())
        if not m:
            continue
        speaker = (m.group(1) or m.group(2) or "").strip()
        emotion = (m.group(3) or "").strip()
        body = (m.group(4) or "").strip()
        if not speaker or not body:
            continue
        if speaker not in roles_seen:
            roles_seen[speaker] = {"name": speaker, "persona": "", "suggested_emotion": emotion}
        lines.append({"speaker": speaker, "emotion": emotion, "pause_after_ms": 300, "text": body})
    return list(roles_seen.values()), lines


@router.post("/generate-drama")
def generate_drama_script(request: GenerateDramaRequest) -> dict:
    clean_roles = [r.strip()[:24] for r in request.roles if r and r.strip()]
    prompt_parts = [
        f"题材风格：{request.genre.strip() or '现代情感对话'}",
        f"剧情主题与设定：{request.topic.strip()}",
        f"台词总轮次：约 {request.line_count} 句（控制在 {max(4, request.line_count - 2)}~{min(32, request.line_count + 2)} 句之间）",
        f"是否包含旁白：{'包含「旁白」交代场景与转折' if request.include_narrator else '纯角色对话，不需要旁白'}",
    ]
    if clean_roles:
        prompt_parts.append(f"优先使用以下角色名：{'、'.join(clean_roles)}")
    else:
        prompt_parts.append("角色数量建议 2~4 位，性格与声线区分明显。")

    try:
        result = chat_completion(
            base_url=request.base_url,
            model=request.model,
            api_key=request.api_key,
            messages=[
                {"role": "system", "content": DRAMA_SCRIPT_INSTRUCTION},
                {"role": "user", "content": "\n".join(prompt_parts)},
            ],
            temperature=request.temperature,
            max_tokens=max(request.max_tokens, 2048),
            timeout_seconds=120,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    parsed = parse_json_content(result["content"])
    title = ""
    raw_roles: list[dict] = []
    raw_lines: list[dict] = []

    if isinstance(parsed, dict):
        title = str(parsed.get("title") or "").strip()[:60]
        if isinstance(parsed.get("roles"), list):
            for item in parsed["roles"][:12]:
                if isinstance(item, dict):
                    name = str(item.get("name") or item.get("role") or "").strip()[:24]
                    if name:
                        raw_roles.append(
                            {
                                "name": name,
                                "persona": str(item.get("persona") or "").strip()[:80],
                                "suggested_emotion": str(item.get("suggested_emotion") or item.get("emotion") or "").strip()[:40],
                            }
                        )
                elif isinstance(item, str) and item.strip():
                    raw_roles.append({"name": item.strip()[:24], "persona": "", "suggested_emotion": ""})
        if isinstance(parsed.get("lines"), list):
            for item in parsed["lines"][:40]:
                if not isinstance(item, dict):
                    continue
                speaker = str(item.get("speaker") or item.get("role") or "").strip()[:24]
                text = _strip_leading_speaker(speaker, str(item.get("text") or item.get("content") or ""))
                if not speaker or not text:
                    continue
                emotion = str(item.get("emotion") or "").strip()[:60]
                raw_pause = item.get("pause_after_ms")
                try:
                    pause_ms = max(0, min(2500, int(raw_pause))) if raw_pause is not None else 300
                except (TypeError, ValueError):
                    pause_ms = 300
                raw_lines.append(
                    {
                        "speaker": speaker,
                        "emotion": emotion,
                        "pause_after_ms": pause_ms,
                        "text": text[:1000],
                    }
                )

    if not raw_lines:
        raw_roles, raw_lines = _parse_plain_drama_fallback(result["content"])

    if not raw_lines:
        raise HTTPException(status_code=502, detail="大模型未能返回可解析的剧情对话脚本，请调整主题或重试。")

    # Ensure every speaker appearing in lines is registered in roles
    role_index: dict[str, dict] = {}
    ordered_roles: list[dict] = []
    for role in raw_roles:
        name = role["name"]
        if name not in role_index:
            role_index[name] = role
            ordered_roles.append(role)
    for line in raw_lines:
        sp = line["speaker"]
        if sp not in role_index:
            entry = {"name": sp, "persona": "", "suggested_emotion": line["emotion"]}
            role_index[sp] = entry
            ordered_roles.append(entry)

    return {
        "title": title or request.topic.strip()[:20] or "AI 短剧配音",
        "genre": request.genre.strip(),
        "roles": ordered_roles[:12],
        "lines": raw_lines[:40],
        "model": result["model"],
    }
