# Detection of the message language (Catalan, Spanish or English) so the chatbot answers in the same one.
# It is deterministic and dependency-free: frequent words of each language and, as a tiebreaker, specific letters.
# Proper nouns do not count: "¿Hay jazz en Lliçà d'Amunt?" is Spanish even though the town has "ç" and "à".

import re

LANGUAGES = ("ca", "es", "en")
DEFAULT_LANGUAGE = "ca"
LANGUAGE_NAMES = {"ca": "català", "es": "castellà", "en": "anglès"}

# Letters used by only one of the three languages (Catalan has no "á" and Spanish has no "à").
# They only break ties: a lowercase place name ("lliçà") must not weigh more than the rest of the sentence.
LETTERS = {
    "ca": ("à", "è", "ò", "ç", "ï", "l·l"),
    "es": ("á", "ñ"),
}
# Marks used only by Spanish that do not appear in place names: they count as a word.
SPANISH_MARKS = ("¿", "¡")

# Frequent words exclusive to each language (shared ones, like "de", "el", "del" or "hola", do not count).
WORDS = {
    "ca": {
        "amb", "els", "per", "què", "és", "aquest", "aquesta", "aquests", "també", "hi", "dels", "pots", "puc",
        "teu", "vull", "vols", "avui", "demà", "nens", "canalla", "infants", "només", "activitats", "molt",
        "fer", "i", "pel", "als", "cap", "setmana", "tarda", "matí", "nit", "gràcies", "bon", "bona", "dia",
        "quin", "quina", "quins", "quines", "algun", "res", "gratuït", "gratuïtes", "família", "recomanes",
        "m'agradaria", "fill", "fills",
    },
    "es": {
        "con", "los", "para", "qué", "este", "esta", "estos", "también", "hay", "puedes", "puedo",
        "quiero", "quieres", "hoy", "mañana", "niños", "niñas", "peques", "solo", "actividades", "muy",
        "hacer", "y", "pero", "fin", "semana", "tarde", "noche", "gracias", "buenos", "buenas", "días",
        "dónde", "cuál", "cuáles", "algún", "nada", "gratis", "familia", "recomiendas", "gustaría", "hijos",
        "por",
    },
    "en": {
        "the", "and", "with", "for", "is", "you", "this", "there", "are", "can", "your", "today", "tomorrow",
        "kids", "children", "only", "activities", "what", "to", "of", "in", "at", "weekend", "afternoon",
        "morning", "evening", "night", "thanks", "thank", "please", "hello", "good", "where", "which", "any",
        "free", "family", "recommend", "do", "would", "like", "my",
    },
}


TOKEN = re.compile(r"[\w'·]+")
SENTENCE_END = ".!?¿¡:\n"


# Words of the text without proper nouns: those that start with a capital letter and do not open the sentence.
def _words(text: str) -> list[str]:
    words = []
    for match in TOKEN.finditer(text):
        token = match.group()
        before = text[: match.start()].rstrip(" \t\"'«(")
        starts_sentence = not before or before[-1] in SENTENCE_END
        if token[0].isupper() and not starts_sentence:
            continue
        words.append(token.lower())
    return words


# Per language: (own words + ¿ ¡ marks, own letters). They are compared in this order.
def _scores(text: str) -> dict:
    words = _words(text)
    joined = " ".join(words)
    scores = {}
    for lang in LANGUAGES:
        word_score = sum(word in WORDS[lang] for word in words)
        if lang == "es":
            word_score += sum(text.count(mark) for mark in SPANISH_MARKS)
        letter_score = sum(joined.count(letter) for letter in LETTERS.get(lang, ()))
        scores[lang] = (word_score, letter_score)
    return scores


# None if there are not enough clues or there is a tie (e.g. "Girona", "ok" or "hola").
def detect_language(text: str) -> str | None:
    scores = _scores(text or "")
    best = max(LANGUAGES, key=lambda lang: scores[lang])
    if scores[best] == (0, 0) or list(scores.values()).count(scores[best]) > 1:
        return None
    return best


# Ambiguous message ("i demà?"): the language of the user's previous messages is taken; otherwise, `default`, which
# is the app language when it sends it (#147) or Catalan. The message language always takes priority.
def detect_conversation_language(
    message: str,
    history: list[dict] | None = None,
    default: str | None = None,
) -> str:
    language = detect_language(message)
    if language:
        return language
    for item in reversed(history or []):
        if item.get("role") == "user":
            language = detect_language(item.get("content", ""))
            if language:
                return language
    return default if default in LANGUAGES else DEFAULT_LANGUAGE
