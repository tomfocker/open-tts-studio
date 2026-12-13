import pytest
from fastapi.testclient import TestClient

from tts_api.main import app
from tts_api.routes import llm


def test_transform_text_builds_a_speech_friendly_request(monkeypatch):
    captured = {}

    def fake_chat_completion(**kwargs):
        captured.update(kwargs)
        return {"content": "今天下雨，请大家注意安全。", "model": "gpt-5.6-luna", "usage": None}

    monkeypatch.setattr(llm, "chat_completion", fake_chat_completion)
    response = TestClient(app).post(
        "/v1/llm/transform-text",
        json={
            "base_url": "https://example.test/v1",
            "model": "gpt-5.6-luna",
            "api_key": "secret",
            "operation": "rewrite_script",
            "text": "今天下雨了，大家注意安全",
        },
    )

    assert response.status_code == 200
    assert response.json()["text"] == "今天下雨，请大家注意安全。"
    assert captured["messages"][0]["role"] == "system"
    assert "适合 TTS 直接朗读" in captured["messages"][0]["content"]
    assert captured["messages"][1]["content"] == "今天下雨了，大家注意安全"


def test_polish_prompt_accepts_structured_json_from_the_model(monkeypatch):
    monkeypatch.setattr(
        llm,
        "chat_completion",
        lambda **_: {"content": '{"prompt":"年轻女性，音色温柔清亮。","summary":"温柔年轻女声","suggestions":["语速稍慢"]}', "model": "gpt-5.6-luna", "usage": None},
    )
    response = TestClient(app).post(
        "/v1/llm/polish-prompt",
        json={
            "base_url": "https://example.test/v1",
            "model": "gpt-5.6-luna",
            "keywords": "温柔 少女",
        },
    )

    assert response.status_code == 200
    assert response.json()["prompt"].startswith("年轻女性")
    assert response.json()["suggestions"] == ["语速稍慢"]


def test_polish_prompt_uses_the_built_in_instruction(monkeypatch):
    captured = {}

    def fake_chat_completion(**kwargs):
        captured.update(kwargs)
        return {"content": '{"prompt":"温柔女声","summary":"温柔女声","suggestions":[]}', "model": "gpt-5.6-luna", "usage": None}

    monkeypatch.setattr(llm, "chat_completion", fake_chat_completion)
    response = TestClient(app).post(
        "/v1/llm/polish-prompt",
        json={
            "base_url": "https://example.test/v1",
            "model": "gpt-5.6-luna",
            "system_prompt": "请用户自己填写的规则",
            "keywords": "温柔 女声",
        },
    )

    assert response.status_code == 200
    assert "专业语音设计提示词编辑" in captured["messages"][0]["content"]
    assert "请用户自己填写的规则" not in captured["messages"][0]["content"]


@pytest.mark.parametrize(
    ("operation", "target_language", "expected_instruction"),
    [
        ("proofread", "中文", "校对 ASR 转写文本"),
        ("summarize", "中文", "总结文本的核心内容"),
        ("translate", "日文", "把文本翻译成日文"),
    ],
)
def test_transform_text_uses_a_built_in_instruction_for_every_operation(monkeypatch, operation, target_language, expected_instruction):
    captured = {}

    def fake_chat_completion(**kwargs):
        captured.update(kwargs)
        return {"content": "处理后的文本", "model": "gpt-5.6-luna", "usage": None}

    monkeypatch.setattr(llm, "chat_completion", fake_chat_completion)
    response = TestClient(app).post(
        "/v1/llm/transform-text",
        json={
            "base_url": "https://example.test/v1",
            "model": "gpt-5.6-luna",
            "system_prompt": "请用户自己填写的规则",
            "operation": operation,
            "target_language": target_language,
            "text": "原始文本",
        },
    )

    assert response.status_code == 200
    assert expected_instruction in captured["messages"][0]["content"]
    assert "请用户自己填写的规则" not in captured["messages"][0]["content"]


def test_llm_test_endpoint_streams_first_token_and_reports_ttft(monkeypatch):
    import httpx
    from tts_api import llm as llm_client

    sse_payload = (
        'data: {"model":"gpt-6.2-sol","choices":[{"delta":{"reasoning_content":"先想一下"}}]}\n\n'
        'data: {"model":"gpt-6.2-sol","choices":[{"delta":{"content":"OK"}}]}\n\n'
        "data: [DONE]\n\n"
    ).encode("utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/chat/completions"
        assert request.headers.get("user-agent", "").startswith("OpenTTS-Studio/")
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=sse_payload)

    orig_client = llm_client.httpx.Client
    monkeypatch.setattr(
        llm_client.httpx,
        "Client",
        lambda **kwargs: orig_client(transport=httpx.MockTransport(handler), **{k: v for k, v in kwargs.items() if k != "transport"}),
    )

    response = TestClient(app).post(
        "/v1/llm/test",
        json={"base_url": "https://relay.example.test/v1", "model": "gpt-6.2-sol", "api_key": "k"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["model"] == "gpt-6.2-sol"
    assert body["reply"] == "OK"
    assert isinstance(body["ttft_ms"], (int, float))
    assert body["slow_for_realtime"] is False


def test_llm_test_endpoint_formats_read_timeout_in_chinese(monkeypatch):
    import httpx
    from tts_api import llm as llm_client

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("The read operation timed out", request=request)

    orig_client = llm_client.httpx.Client
    monkeypatch.setattr(
        llm_client.httpx,
        "Client",
        lambda **kwargs: orig_client(transport=httpx.MockTransport(handler), **{k: v for k, v in kwargs.items() if k != "transport"}),
    )

    response = TestClient(app).post(
        "/v1/llm/test",
        json={"base_url": "https://relay.example.test/v1", "model": "gpt-6.2-sol", "api_key": "k"},
    )
    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "已连上接口" in detail
    assert "未返回内容" in detail
