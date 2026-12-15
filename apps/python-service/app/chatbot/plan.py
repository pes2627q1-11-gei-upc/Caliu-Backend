# "plan" chatbot answer (#140, HU #13): when the user asks for an itinerary, a list of
# chained steps is returned (build_itinerary, #139) that the app shows with a widget inside the chat. The other
# messages are still a Gemini text answer.

import logging
from dataclasses import replace
from datetime import datetime, time

from app.chatbot.fallback import fallback_reply
from app.chatbot.intent import TZ
from app.chatbot.itinerary import build_itinerary
from app.chatbot.language import DEFAULT_LANGUAGE, LANGUAGE_NAMES
from app.chatbot.rag import (
    AnswerUnavailableError,
    answer_with_events_and_cards,
    extract_message_filters,
    retrieve_upcoming_events,
)

logger = logging.getLogger(__name__)

# Text accompanying the plan. Without a second Gemini call: the plan can be shown even if it fails.
TEXTS = {
    "ca": {
        "plan": "Aquí tens un itinerari de {n} passos per al {date}:",
        "single": "Només he trobat una activitat que encaixi per al {date}:",
        "empty": "No he trobat activitats per encadenar en un itinerari per al {date}. "
                 "Prova amb una altra data, franja o zona.",
    },
    "es": {
        "plan": "Aquí tienes un itinerario de {n} pasos para el {date}:",
        "single": "Solo he encontrado una actividad que encaje para el {date}:",
        "empty": "No he encontrado actividades para encadenar en un itinerario para el {date}. "
                 "Prueba con otra fecha, franja o zona.",
    },
    "en": {
        "plan": "Here is a {n}-step itinerary for {date}:",
        "single": "I only found one activity that fits on {date}:",
        "empty": "I couldn't find activities to chain into an itinerary on {date}. "
                 "Try another date, time of day or area.",
    },
}


def _hour(iso: str) -> str:
    return datetime.fromisoformat(iso).strftime("%H:%M")


def plan_reply(steps: list[dict], day: datetime, language: str = DEFAULT_LANGUAGE) -> str:
    texts = TEXTS.get(language, TEXTS[DEFAULT_LANGUAGE])
    date = day.strftime("%d/%m")
    if not steps:
        return texts["empty"].format(date=date)
    header = texts["single" if len(steps) == 1 else "plan"].format(n=len(steps), date=date)
    lines = []
    for step in steps:
        place = f" ({step['municipality']})" if step.get("municipality") else ""
        lines.append(f"{step['order']}. {_hour(step['start'])}–{_hour(step['end'])} · {step['title']}{place}")
    return "\n".join([header, *lines])


# Chat answer: {"type": "plan", "reply", "events": [], "plan": {"date", "steps"}} if an
# itinerary is requested, {"type": "text", "reply", "events"} for the rest (also if the itinerary has no step), or
# {"type": "fallback", "reply", "events": []} if Gemini could not respond after the retries (#142).
# `events` are the clickable cards of the events the answer mentions (#54).
def answer_chat(
    message: str,
    now: datetime | None = None,
    client=None,
    collection=None,
    filter_extractor=None,
    history: list[dict] | None = None,
    language: str = DEFAULT_LANGUAGE,
) -> dict:
    now = (now or datetime.now(TZ)).astimezone(TZ)
    filters = extract_message_filters(message, now, history, filter_extractor)
    # A past date is answered by the normal text, which already explains that it has passed.
    if not filters.itinerary or filters.date_passed:
        try:
            reply, cards = answer_with_events_and_cards(
                message, now=now, client=client, collection=collection, history=history,
                language_name=LANGUAGE_NAMES.get(language), filters=filters,
            )
        except AnswerUnavailableError as exc:
            # Retries exhausted, connection error or answer without text. Mongo and
            # configuration errors (e.g. without GEMINI_API_KEY) are propagated and give a 503.
            logger.exception("Gemini no ha pogut respondre; es retorna la resposta alternativa")
            reply = fallback_reply(exc.events, exc.alternatives, now, language)
            return {"type": "fallback", "reply": reply, "events": []}
        return {"type": "text", "reply": reply, "events": cards}

    # An itinerary is for a single day: the first requested day, from now if it is today.
    start = max(filters.from_ or now, now).astimezone(TZ)
    end_of_day = datetime.combine(start.date(), time(23, 59, 59), TZ)
    until = min(filters.to, end_of_day) if filters.to else end_of_day
    events, _ = retrieve_upcoming_events(
        now=now, filters=replace(filters, from_=start, to=until), collection=collection,
    )
    steps = build_itinerary(events, start, until=until) if until > start else []
    reply = plan_reply(steps, start, language)
    # Without cards (#54): the plan steps already carry the id and the data of each event.
    if not steps:
        return {"type": "text", "reply": reply, "events": []}
    return {"type": "plan", "reply": reply, "events": [],
            "plan": {"date": start.date().isoformat(), "steps": steps}}
