"""Helpers for OpenAI-compatible / Ollama chat bodies and reasoning split."""

from __future__ import annotations

import re
from typing import Any

REASONING_EFFORTS = ("low", "medium", "high")

# Qwen3 / Qwen3.5 / Qwen3.8 (incl. Dirk-Qwen3.8 GGUF), o-series, GPT-OSS, R1, etc.
_REASONING_MODEL_RE = re.compile(
    r"qwen3|qwen[-_.]?3|qwq|deepseek-?r1|\br1[-_.]|o1\b|o3\b|o4\b|gpt-5|gpt-oss|"
    r"kimi|grok-3|reasoning|thinking",
    re.I,
)

_THINK_TAG_RE = re.compile(r"<think\b[^>]*>(.*?)</think>", re.I | re.S)


def normalize_reasoning_effort(value: Any) -> str:
    v = str(value or "").strip().lower()
    if v in REASONING_EFFORTS:
        return v
    return ""


def model_supports_reasoning_effort(model: str | None) -> bool:
    return bool(model and _REASONING_MODEL_RE.search(str(model)))


def split_reasoning_from_message(message: dict | None, content: str | None) -> tuple[str, list[str]]:
    bits: list[str] = []
    if isinstance(message, dict):
        for key in ("reasoning_content", "reasoning"):
            val = message.get(key)
            if isinstance(val, str) and val.strip():
                bits.append(val.strip())
                break
    text = content or ""
    found = _THINK_TAG_RE.findall(text)
    if found:
        bits.extend(s.strip() for s in found if str(s).strip())
        text = _THINK_TAG_RE.sub("", text)
    return text.strip(), bits


def strip_reasoning_markup(content: str | None) -> str:
    text, _ = split_reasoning_from_message(None, content or "")
    return text


def build_chat_request(payload: dict) -> dict[str, Any]:
    """Build URL / JSON body / headers for one chat completion.

    Does not validate required fields — caller (proxy_llm_chat) does that.
    """
    provider = (payload.get("provider") or "openai").strip().lower()
    base = (payload.get("baseUrl") or "").rstrip("/")
    api_key = payload.get("apiKey") or ""
    model = payload.get("model") or ""
    messages = payload.get("messages")
    effort = normalize_reasoning_effort(
        payload.get("reasoningEffort") if payload.get("reasoningEffort") is not None else payload.get("reasoning_effort")
    )

    if provider == "ollama":
        url = f"{base}/api/chat"
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": False,
        }
        if effort:
            body["think"] = effort
        headers = {"Content-Type": "application/json"}
        return {"url": url, "body": body, "headers": headers, "provider": provider, "model": model}

    url = f"{base}/chat/completions" if base.endswith("/v1") else f"{base}/v1/chat/completions"
    if base.endswith("/chat/completions"):
        url = base
    body = {"model": model, "messages": messages}
    # OpenAI o-series rejects temperature together with reasoning_effort.
    if provider == "local" or not effort:
        body["temperature"] = 0.3
    if effort:
        body["reasoning_effort"] = effort
        if provider == "local":
            body["chat_template_kwargs"] = {
                "enable_thinking": True,
                "reasoning_effort": effort,
            }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return {"url": url, "body": body, "headers": headers, "provider": provider, "model": model}


def _self_check() -> None:
    assert model_supports_reasoning_effort("Dirk-Qwen3.8-27B-UD-Q4_K_XL")
    assert model_supports_reasoning_effort("qwen3")
    assert not model_supports_reasoning_effort("gpt-4o-mini")
    assert not model_supports_reasoning_effort("granite-4.1-8b")
    assert normalize_reasoning_effort("High") == "high"
    assert normalize_reasoning_effort("off") == ""
    text, bits = split_reasoning_from_message(
        {"reasoning_content": "plan"},
        "<think>inner</think>\nHello",
    )
    assert text == "Hello"
    assert bits == ["plan", "inner"]
    local = build_chat_request(
        {
            "provider": "local",
            "baseUrl": "http://127.0.0.1:8000/v1",
            "model": "Dirk-Qwen3.8-27B-UD-Q4_K_XL",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoningEffort": "medium",
        }
    )
    assert local["body"]["reasoning_effort"] == "medium"
    assert local["body"]["chat_template_kwargs"]["enable_thinking"] is True
    assert local["body"]["temperature"] == 0.3
    openai_body = build_chat_request(
        {
            "provider": "openai",
            "baseUrl": "https://api.openai.com/v1",
            "model": "o3-mini",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "low",
        }
    )["body"]
    assert openai_body["reasoning_effort"] == "low"
    assert "temperature" not in openai_body
    ollama = build_chat_request(
        {
            "provider": "ollama",
            "baseUrl": "http://127.0.0.1:11434",
            "model": "qwen3",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoningEffort": "high",
        }
    )["body"]
    assert ollama["think"] == "high"
    off = build_chat_request(
        {
            "provider": "local",
            "baseUrl": "http://127.0.0.1:8000/v1",
            "model": "Dirk-Qwen3.8-27B-UD-Q4_K_XL",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoningEffort": "off",
        }
    )["body"]
    assert "reasoning_effort" not in off
    print("llm_chat self-check ok")


if __name__ == "__main__":
    _self_check()

