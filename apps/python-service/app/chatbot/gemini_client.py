import logging
import os
import time

import httpx
from google import genai
from google.genai import types
from google.genai.errors import APIError

from app.chatbot.config import DEFAULT_MODEL, gemini_retries, gemini_timeout_ms, get_gemini_api_key

# Transient Gemini errors worth retrying (#142): saturation, timeout and connection errors
# (httpx.TransportError includes ConnectError, ReadError and timeouts).
# The 429 (quota exhausted) is not retried (#361): the per-minute or per-day quota does not recover in half a
# second, and each retry costs time and another request of the quota.
RETRYABLE_STATUS = {408, 500, 502, 503, 504}
QUOTA_STATUS = 429
RETRY_DELAY_S = 0.5
logger = logging.getLogger(__name__)


# Gemini has not responded after the retries: the chat must give an alternative answer.
class GeminiUnavailableError(RuntimeError):
    pass


# Gemini quota exhausted (429): the alternative answer is given right away, without retrying (#361).
class GeminiQuotaError(GeminiUnavailableError):
    pass


def is_quota_error(exc: Exception) -> bool:
    return isinstance(exc, APIError) and getattr(exc, "code", None) == QUOTA_STATUS


# «Thinking» level of the Gemini 3 models (#361): the minimum on Flash and Flash-Lite, which allow it, and LOW on the
# others (Pro models do not accept MINIMAL). Older models have no thinking_level: they respond to it with a 400.
def thinking_config(model: str) -> types.ThinkingConfig | None:
    name = model.removeprefix("models/")
    if not name.startswith("gemini-3"):
        return None
    return types.ThinkingConfig(thinking_level="MINIMAL" if "flash" in name else "LOW")


# Gemini has responded but without useful text (truncated or empty): the alternative answer is given too.
# It is different from a configuration error (e.g. without GEMINI_API_KEY), which must give a 503.
class GeminiResponseError(RuntimeError):
    pass


def _is_retryable(exc: Exception) -> bool:
    if isinstance(exc, httpx.TransportError):
        return True
    return isinstance(exc, APIError) and getattr(exc, "code", None) in RETRYABLE_STATUS


class GeminiClient:
    def __init__(self, api_key: str | None = None, model: str | None = None):
        if api_key is None:
            key = get_gemini_api_key()
        else:
            key = api_key.strip()
        if not key:
            raise RuntimeError("La clau GEMINI_API_KEY no pot estar buida")
        self.model = model or os.environ.get("GEMINI_MODEL", "").strip() or DEFAULT_MODEL
        self._client = genai.Client(api_key=key, http_options={"timeout": gemini_timeout_ms()})
        self._retries = gemini_retries()
        self._sleep = time.sleep

    def generate(
        self,
        contents: str,
        system_instruction: str | None = None,
        temperature: float = 0.25,
        max_output_tokens: int = 2048,
    ) -> str:
        config = {
            "temperature": temperature,
            "max_output_tokens": max_output_tokens,
        }
        thinking = thinking_config(self.model)
        if thinking:
            config["thinking_config"] = thinking
        if system_instruction:
            config["system_instruction"] = system_instruction
        response = self._generate_with_retries(contents, config)
        finish_reason = None
        candidates = getattr(response, "candidates", None) or []
        if candidates:
            finish_reason = getattr(candidates[0], "finish_reason", None)
            if getattr(finish_reason, "name", None) == "MAX_TOKENS":
                raise GeminiResponseError("Gemini ha truncat la resposta per límit de tokens")
        text = getattr(response, "text", None)
        if not text or not str(text).strip():
            if finish_reason is not None:
                reason = getattr(finish_reason, "name", str(finish_reason))
                raise GeminiResponseError(f"Gemini no ha retornat text (motiu: {reason})")
            raise GeminiResponseError("Gemini no ha retornat text")
        return str(text)

    def _generate_with_retries(self, contents: str, config: dict):
        attempts = self._retries + 1
        for attempt in range(attempts):
            try:
                return self._client.models.generate_content(model=self.model, contents=contents, config=config)
            except Exception as exc:
                if is_quota_error(exc):
                    logger.warning("Quota de Gemini esgotada (%s): no es reintenta", self.model)
                    raise GeminiQuotaError("Quota de Gemini esgotada") from exc
                if not _is_retryable(exc):
                    raise
                logger.warning("Gemini no ha respost (intent %s de %s): %s", attempt + 1, attempts, exc)
                if attempt + 1 == attempts:
                    raise GeminiUnavailableError("Gemini no ha respost després dels reintents") from exc
                self._sleep(RETRY_DELAY_S * 2**attempt)
