import logging
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from google.genai.errors import APIError
from pymongo.errors import PyMongoError

from app.chatbot.intent import MAX_MESSAGE_LENGTH, EventFilters, IntentExtractionError, extract_filters
from app.chatbot.language import detect_conversation_language
from app.chatbot.plan import answer_chat

router = APIRouter(prefix="/chat", tags=["chat"])
logger = logging.getLogger(__name__)


class FiltersRequest(BaseModel):
    message: str


class ChatHistoryMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(max_length=1000)


class MessagesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str
    history: list[ChatHistoryMessage] = Field(default_factory=list, max_length=10)
    # App language (#147): only used when no language can be detected from the message.
    locale: Literal["ca", "es", "en"] | None = None


@router.post("/filters")
def chat_filters(body: FiltersRequest):
    message = body.message.strip()
    if not message:
        return JSONResponse(status_code=400, content={"error": 'Camp "message" obligatori'})
    if len(message) > MAX_MESSAGE_LENGTH:
        return JSONResponse(
            status_code=400,
            content={"error": f'Camp "message" massa llarg (màxim {MAX_MESSAGE_LENGTH} caràcters)'},
        )
    try:
        filters = extract_filters(message)
    except IntentExtractionError as exc:
        return JSONResponse(status_code=503, content={"error": str(exc)})
    return {"filters": filters.to_dict(), "hasFilters": not filters.is_empty()}


@router.post("/messages")
def chat_messages(body: MessagesRequest):
    message = body.message.strip()
    if not message:
        return JSONResponse(status_code=400, content={"error": 'Camp "message" obligatori'})
    if len(message) > MAX_MESSAGE_LENGTH:
        return JSONResponse(
            status_code=400,
            content={"error": f'Camp "message" massa llarg (màxim {MAX_MESSAGE_LENGTH} caràcters)'},
        )
    try:
        history = [item.model_dump() for item in body.history]
        language = detect_conversation_language(message, history, default=body.locale)
        # The filters extracted by answer_chat are kept to return them to the app (#138) without calling
        # Gemini again. If the extraction fails, answer_chat continues without filters and this stays empty.
        interpreted: list[EventFilters] = []

        def capture_filters(text: str, now=None) -> EventFilters:
            filters = extract_filters(text, now=now)
            interpreted.append(filters)
            return filters

        answer = answer_chat(message, history=history, language=language, filter_extractor=capture_filters)
    except (APIError, RuntimeError):
        logger.exception("No s'ha pogut generar la resposta del xatbot")
        return JSONResponse(
            status_code=503,
            content={"error": "El servei de xatbot no està disponible", "code": "CHATBOT_UNAVAILABLE"},
        )
    except PyMongoError:
        logger.exception("No s'han pogut recuperar esdeveniments per al xatbot")
        return JSONResponse(
            status_code=503,
            content={"error": "El servei d'esdeveniments no està disponible", "code": "EVENTS_UNAVAILABLE"},
        )
    # {"type": "text" | "plan" | "fallback", "reply", "events", "plan"?, "filters", "language"}: "events" are
    # the clickable cards (#54), "plan" is what the itinerary widget shows (#140), "fallback" is the
    # alternative answer when Gemini has not responded (#142) and "filters" what was interpreted from the message
    # for the app to show (#138), or null if no filter was interpreted.
    filters = interpreted[-1] if interpreted else None
    return {
        **answer,
        "filters": None if filters is None or filters.is_empty() else filters.to_dict(),
        "language": language,
    }
