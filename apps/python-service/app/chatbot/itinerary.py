# Itinerary of chained events (#139, HU #13): from the candidate events, it builds
# a list of non-overlapping steps, sorted by time and, on equal time, by distance.
# It is pure logic (does not touch the database or Gemini): it receives the documents as they come out of Mongo.

import math
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from app.chatbot.catalog import TIMEZONE

TZ = ZoneInfo(TIMEZONE)

MAX_STEPS = 5
# Two events starting closer together than this are considered to be at the same time: the nearest one wins.
SAME_TIME = timedelta(minutes=30)
# Maximum wait between the end of one step and the start of the next one (it does not apply to the first step: an
# itinerary for another day starts at 00:00).
MAX_WAIT = timedelta(hours=3)
# Maximum distance between consecutive steps: a chained itinerary must be close by.
MAX_LEG_KM = 15
# Approximate average speed to estimate travel (on foot and by public transport).
TRAVEL_SPEED_KMH = 20
# A longer event has open hours (exhibition, fair...): a visit of this length is made,
# entirely within the opening window (local time). The data does not include the real opening hours.
LONG_EVENT = timedelta(hours=6)
DEFAULT_VISIT = timedelta(minutes=90)
OPEN_FROM = time(10, 0)
OPEN_UNTIL = time(20, 0)


# Mongo returns dates without a time zone (in UTC).
def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def _coordinates(event: dict) -> tuple[float, float] | None:
    coords = (event.get("location") or {}).get("coordinates")
    if isinstance(coords, (list, tuple)) and len(coords) == 2 and all(isinstance(c, (int, float)) for c in coords):
        return float(coords[0]), float(coords[1])  # [lng, lat]
    return None


def distance_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    lng1, lat1, lng2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


# Window in which the event can be done when arriving at `arrival`, or None if it no longer can.
def _visit(event: dict, arrival: datetime) -> tuple[datetime, datetime, bool] | None:
    start = _utc(event["startDate"])
    end = _utc(event.get("endDate") or event["startDate"])
    if end - start > LONG_EVENT:
        day = arrival.astimezone(TZ).date()
        visit_start = max(start, arrival, datetime.combine(day, OPEN_FROM, TZ))
        if visit_start >= end or visit_start + DEFAULT_VISIT > datetime.combine(day, OPEN_UNTIL, TZ):
            return None
        return visit_start, min(end, visit_start + DEFAULT_VISIT), True
    # A short event (concert, guided tour) must be done in full: arriving late is not possible.
    if arrival > start:
        return None
    return start, max(end, start), False  # data with endDate < startDate: lasts 0


# True if, after the `option` visit, the start of `fixed` can still be reached (travel included).
def _arrives_in_time(option, fixed) -> bool:
    here, there = _coordinates(option[3]), _coordinates(fixed[3])
    travel = timedelta(hours=distance_km(here, there) / TRAVEL_SPEED_KMH) if here and there else timedelta()
    return option[0][1] + travel <= fixed[0][0]


def _step(order: int, event: dict, visit_start, visit_end, leg_km, travel) -> dict:
    coords = _coordinates(event)
    return {
        "order": order,
        "id": str(event["_id"]) if event.get("_id") is not None else None,
        "title": event.get("title", ""),
        "start": visit_start.astimezone(TZ).isoformat(),
        "end": visit_end.astimezone(TZ).isoformat(),
        "venue": event.get("venue", ""),
        "address": event.get("address", ""),
        "municipality": event.get("municipality", ""),
        "coordinates": list(coords) if coords else None,
        "distanceKm": round(leg_km, 1) if leg_km is not None else None,
        "travelMinutes": math.ceil(travel.total_seconds() / 60) if leg_km is not None else None,
        "url": event.get("url", ""),
    }


# Itinerary steps from `start` (and, optionally, from an `origin` point [lng, lat]) until `until`
# (by default, the end of the day). If there are not enough events, it returns only the possible steps.
def build_itinerary(
    events: list[dict],
    start: datetime,
    origin: tuple[float, float] | None = None,
    until: datetime | None = None,
    max_steps: int = MAX_STEPS,
) -> list[dict]:
    start = _utc(start)
    until = _utc(until) if until else datetime.combine(start.astimezone(TZ).date(), time(23, 59, 59), TZ)
    remaining, seen = [], set()
    for event in events:
        key = event.get("_id") or id(event)
        if event.get("startDate") and key not in seen:
            seen.add(key)
            remaining.append(event)

    steps, now, position = [], start, origin
    while remaining and len(steps) < max_steps:
        options = []
        for event in remaining:
            coords = _coordinates(event)
            leg = distance_km(position, coords) if position and coords else None
            if leg is not None and leg > MAX_LEG_KM:
                continue
            travel = timedelta(hours=leg / TRAVEL_SPEED_KMH) if leg is not None else timedelta()
            visit = _visit(event, now + travel)
            if not visit or visit[1] > until or (steps and visit[0] - (now + travel) > MAX_WAIT):
                continue
            options.append((visit, leg, travel, event))
        if not options:
            break

        # An open-hours event is only chosen if the next fixed-time one can still be reached on time afterwards.
        fixed = [o for o in options if not o[0][2]]
        next_fixed = min(fixed, key=lambda o: o[0][0]) if fixed else None
        options = [o for o in options if not o[0][2] or next_fixed is None or _arrives_in_time(o, next_fixed)]

        earliest = min(visit[0] for visit, *_ in options)
        same_time = [o for o in options if o[0][0] - earliest < SAME_TIME]
        visit, leg, travel, event = min(
            same_time,
            key=lambda o: (o[1] if o[1] is not None else math.inf, o[0][0], o[3].get("title", "")),
        )
        steps.append(_step(len(steps) + 1, event, visit[0], visit[1], leg, travel))
        remaining.remove(event)
        now = visit[1]
        position = _coordinates(event) or position
    return steps
