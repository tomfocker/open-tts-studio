"""Small OpenAI-compatible LLM client shared by desktop features.

The desktop keeps credentials locally; this module only receives them for the
duration of a request and never logs request headers or payloads.
"""

from __future__ import annotations

import json
from time import perf_counter
from typing import Any
from urllib.parse import urlparse

import httpx


DEFAULT_LLM_USER_AGENT = "OpenTTS-Studio/0.17"
SLOW_REALTIME_TTFT_MS = 3000.0
DEFAULT_SYSTEM_PROMPT = (
    "你是 OpenTTS Studio 的实时中文语音助手。用自然、友好、简洁的口语直接回答。"
    "避免 Markdown、标题、列表符号、代码块、表情和括号说明。每次优先一到三句，"
    "需要补充时用短句说明；不要复述用户的问题。"
)


def normalize_base_url(value: object) -> str:
    raw = str(value or "").strip().rstrip("/")
    if not raw:
        return ""
    parsed = urlparse(raw)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
        raise ValueError("LLM 地址必须是完整的 http(s) OpenAI 兼容地址，例如 http://127.0.0.1:11434/v1。")
    if parsed.query or parsed.fragment:
        raise ValueError("LLM 地址不能包含查询参数或片段。")
    return raw


def _headers(api_key: str, *, accept: str = "application/json") -> dict[str, str]:
    headers = {
        "Accept": accept,
        "Content-Type": "application/json",
        "User-Agent": DEFAULT_LLM_USER_AGENT,
    }
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"
    return headers


def _format_httpx_error(exc: Exception, *, timeout_seconds: float) -> str:
    if isinstance(exc, httpx.ReadTimeout):
        return (
            f"已连上接口，但上游模型超过 {int(round(timeout_seconds))} 秒未返回内容"
            "（可能是中转站排队、模型过慢或当前模型通道暂不可用；实时对话建议换更快的模型或本地 Ollama）。"
        )
    if isinstance(exc, httpx.ConnectTimeout):
        return "连接 LLM 服务器超时，请检查接口地址、网络连通性或本机代理设置。"
    if isinstance(exc, httpx.ConnectError):
        return f"无法连接到 LLM 服务器（{exc}），请确认地址正确且服务已启动。"
    return f"无法连接 LLM：{exc}"


def _extract_non_stream_content(result: object, fallback_model: str) -> dict[str, Any]:
    choices = result.get("choices") if isinstance(result, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise RuntimeError("LLM 返回中没有 choices。")
    message = choices[0].get("message")
    content = message.get("content") if isinstance(message, dict) else None
    reasoning = (
        (message.get("reasoning_content") or message.get("reasoning"))
        if isinstance(message, dict)
        else None
    )
    if isinstance(content, str) and content.strip():
        return {
            "content": content.strip(),
            "model": (result.get("model") if isinstance(result, dict) else None) or fallback_model,
            "usage": result.get("usage") if isinstance(result, dict) else None,
        }
    if isinstance(reasoning, str) and reasoning.strip():
        return {
            "content": f"（模型输出了思考内容，连通正常）{reasoning.strip()[:60]}",
            "model": (result.get("model") if isinstance(result, dict) else None) or fallback_model,
            "usage": result.get("usage") if isinstance(result, dict) else None,
            "reasoning_only": True,
        }
    raise RuntimeError("LLM 返回了空内容。")


def chat_completion(
    *,
    base_url: str,
    model: str,
    api_key: str = "",
    messages: list[dict[str, str]],
    temperature: float | None = 0.7,
    max_tokens: int = 512,
    timeout_seconds: float = 90.0,
) -> dict[str, Any]:
    endpoint = f"{normalize_base_url(base_url)}/chat/completions"
    model_name = model.strip()
    if not model_name:
        raise ValueError("请先填写 LLM 模型名。")
    payload: dict[str, Any] = {
        "model": model_name,
        "messages": messages,
        "stream": False,
        "max_tokens": max(1, min(int(max_tokens), 8192)),
    }
    if temperature is not None:
        payload["temperature"] = max(0.0, min(float(temperature), 2.0))
    timeout = httpx.Timeout(connect=12.0, read=timeout_seconds, write=20.0, pool=20.0)
    try:
        with httpx.Client(timeout=timeout) as client:
            response = client.post(endpoint, json=payload, headers=_headers(api_key))
            response.raise_for_status()
            result = response.json()
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:500].strip()
        raise RuntimeError(f"LLM 返回 HTTP {exc.response.status_code}{': ' + detail if detail else ''}") from exc
    except (httpx.HTTPError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(_format_httpx_error(exc, timeout_seconds=timeout_seconds)) from exc
    parsed = _extract_non_stream_content(result, model_name)
    if parsed.get("reasoning_only"):
        raise RuntimeError("LLM 仅返回了思考过程而未输出正文（可能是 max_tokens 偏小被推理耗尽）。")
    return parsed


def test_chat_connection(
    *,
    base_url: str,
    model: str,
    api_key: str = "",
    timeout_seconds: float = 30.0,
) -> dict[str, Any]:
    """Stream-first connectivity & TTFT probe compatible with reasoning and relay models."""
    endpoint = f"{normalize_base_url(base_url)}/chat/completions"
    model_name = model.strip()
    if not model_name:
        raise ValueError("请先填写 LLM 模型名。")

    payload: dict[str, Any] = {
        "model": model_name,
        "messages": [{"role": "user", "content": "只回复：OK"}],
        "stream": True,
        "max_tokens": 64,
    }
    timeout = httpx.Timeout(connect=12.0, read=timeout_seconds, write=15.0, pool=15.0)
    started = perf_counter()
    ttft_ms: float | None = None
    first_token_at: float | None = None
    actual_model = model_name
    content_parts: list[str] = []
    reasoning_parts: list[str] = []

    try:
        with httpx.Client(timeout=timeout) as client:
            with client.stream(
                "POST",
                endpoint,
                json=payload,
                headers=_headers(api_key, accept="text/event-stream, application/json"),
            ) as response:
                if response.status_code >= 400:
                    detail = response.read().decode("utf-8", errors="replace").strip()[:500]
                    # Rare gateways reject stream=true with HTTP 400: fall back once to non-streaming.
                    if response.status_code == 400 and "stream" in detail.lower():
                        fallback = chat_completion(
                            base_url=base_url,
                            model=model_name,
                            api_key=api_key,
                            messages=[{"role": "user", "content": "只回复：OK"}],
                            temperature=None,
                            max_tokens=64,
                            timeout_seconds=timeout_seconds,
                        )
                        elapsed_ms = round((perf_counter() - started) * 1000.0, 1)
                        return {
                            "ok": True,
                            "model": fallback["model"],
                            "reply": fallback["content"],
                            "ttft_ms": elapsed_ms,
                            "slow_for_realtime": elapsed_ms >= SLOW_REALTIME_TTFT_MS,
                        }
                    raise RuntimeError(f"LLM 返回 HTTP {response.status_code}{': ' + detail if detail else ''}")

                content_type = (response.headers.get("content-type") or "").lower()
                if "application/json" in content_type and "text/event-stream" not in content_type:
                    body = json.loads(response.read().decode("utf-8", errors="replace"))
                    parsed = _extract_non_stream_content(body, model_name)
                    elapsed_ms = round((perf_counter() - started) * 1000.0, 1)
                    return {
                        "ok": True,
                        "model": parsed["model"],
                        "reply": parsed["content"],
                        "ttft_ms": elapsed_ms,
                        "slow_for_realtime": elapsed_ms >= SLOW_REALTIME_TTFT_MS,
                    }

                for line in response.iter_lines():
                    if not line:
                        continue
                    value = line[5:].strip() if line.startswith("data:") else line.strip()
                    if value == "[DONE]":
                        break
                    try:
                        item = json.loads(value)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(item, dict):
                        continue
                    if isinstance(item.get("model"), str) and item["model"].strip():
                        actual_model = item["model"].strip()
                    choices = item.get("choices")
                    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                        continue
                    delta = choices[0].get("delta")
                    if not isinstance(delta, dict):
                        # Some relays return full message object inside stream chunks.
                        delta = choices[0].get("message") if isinstance(choices[0].get("message"), dict) else {}
                    chunk_text = delta.get("content")
                    chunk_reason = delta.get("reasoning_content") or delta.get("reasoning")
                    if isinstance(chunk_text, str) and chunk_text:
                        if ttft_ms is None:
                            first_token_at = perf_counter()
                            ttft_ms = round((first_token_at - started) * 1000.0, 1)
                        content_parts.append(chunk_text)
                    elif isinstance(chunk_reason, str) and chunk_reason:
                        if ttft_ms is None:
                            first_token_at = perf_counter()
                            ttft_ms = round((first_token_at - started) * 1000.0, 1)
                        reasoning_parts.append(chunk_reason)

                    # Stop early once we have a crisp preview or 2s after first token arrived.
                    joined = "".join(content_parts).strip()
                    if len(joined) >= 24 or (first_token_at is not None and perf_counter() - first_token_at >= 2.0):
                        break
    except RuntimeError:
        raise
    except (httpx.HTTPError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(_format_httpx_error(exc, timeout_seconds=timeout_seconds)) from exc

    elapsed_ms = round((perf_counter() - started) * 1000.0, 1)
    effective_ttft = ttft_ms if ttft_ms is not None else elapsed_ms
    reply = "".join(content_parts).strip()
    if not reply and reasoning_parts:
        reply = f"已收到首字响应（思考模型）"
    if not reply:
        raise RuntimeError("LLM 已连通但未返回文本内容，请确认模型名是否可用。")
    return {
        "ok": True,
        "model": actual_model,
        "reply": reply[:80],
        "ttft_ms": effective_ttft,
        "slow_for_realtime": effective_ttft >= SLOW_REALTIME_TTFT_MS,
    }


def strip_thinking_tags(content: str) -> str:
    """Remove <think>/<thought> reasoning blocks emitted by reasoning models."""
    if not content:
        return ""
    from tts_api.realtime_text_segmenter import ThinkingTagStripper

    stripper = ThinkingTagStripper()
    return (stripper.feed(content) + stripper.flush()).strip()


def parse_json_content(content: str) -> dict[str, Any] | None:
    stripped = strip_thinking_tags(content) or content
    candidate = stripped.strip()
    if candidate.startswith("```"):
        candidate = candidate.split("\n", 1)[1] if "\n" in candidate else candidate
        candidate = candidate.rsplit("```", 1)[0].strip()
    try:
        value = json.loads(candidate)
    except json.JSONDecodeError:
        start, end = candidate.find("{"), candidate.rfind("}")
        if start < 0 or end <= start:
            return None
        try:
            value = json.loads(candidate[start : end + 1])
        except json.JSONDecodeError:
            return None
    return value if isinstance(value, dict) else None
