"""Reusable cleaning functions. Raw values are never modified: every cleaned column sits next to
its raw counterpart, and blanks stay blank (None/NaN), never 0 or False."""
import re
from datetime import datetime

import pandas as pd
from rapidfuzz import fuzz, process

EVENT_DAYS = {
    1: ("2026-12-03", "Day 1 – School Visit"),
    2: ("2026-12-04", "Day 2 – Conference"),
    3: ("2026-12-05", "Day 3 – Conference"),
    4: ("2026-12-06", "Day 4 – Ayodhya Visit"),
}
DATE_TO_DAY = {date: day for day, (date, _) in EVENT_DAYS.items()}
SALUTATIONS = r"(mr|mrs|ms|miss|dr|prof|er|sri|shri|smt|sh|kumari|km)\.?"


def blank_to_none(value):
    if value is None:
        return None
    if isinstance(value, float) and pd.isna(value):
        return None
    text = str(value).strip()
    return text or None


# ----------------------------------------------------------------- people identifiers

def clean_email(value):
    text = blank_to_none(value)
    if not text:
        return None
    text = text.lower().replace(" ", "")
    return text if re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", text) else None


def clean_phone(value):
    """Indian mobile numbers to 10 digits; other lengths kept as digits (flagged by caller)."""
    text = blank_to_none(value)
    if not text:
        return None
    digits = re.sub(r"\D", "", text)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits or None


def clean_name(value):
    """Display name: salutations removed, spacing fixed, Title Case."""
    text = blank_to_none(value)
    if not text:
        return None
    text = re.sub(r"\s+", " ", text.replace(".", ". ")).strip()
    text = re.sub(rf"^(?:{SALUTATIONS}\s+)+", "", text, flags=re.I)
    return " ".join(part.capitalize() if part.isupper() or part.islower() else part for part in text.split()) or None


def name_key(value):
    """Matching key: lower-case letters only, salutations removed."""
    text = clean_name(value)
    return re.sub(r"[^a-z ]", "", text.lower()).strip() if text else None


def join_zoho_name(name_obj):
    if not isinstance(name_obj, dict):
        return blank_to_none(name_obj)
    parts = [name_obj.get(k) for k in ("Name_First", "Name_Middle", "Name_Last")]
    return " ".join(p.strip() for p in parts if p and p.strip()) or None


# ----------------------------------------------------------------- organisations

ORG_NOISE = r"\b(the|pvt|private|ltd|limited|school|schools|sr|senior|sec|secondary|inter|college|academy|public|international|convent|vidyalaya|institute|of|and|&)\b"


def org_display(value):
    text = blank_to_none(value)
    if not text or re.fullmatch(r"[-.\s0na/]*", text, flags=re.I):
        return None
    text = re.sub(r"\s+", " ", text).strip(" ,.-")
    return text.title() if (text.isupper() or text.islower()) else text


def org_key(value):
    text = org_display(value)
    if not text:
        return None
    key = re.sub(r"[^a-z0-9& ]", " ", text.lower())
    key = re.sub(r"\s+", " ", key).strip()
    return key or None


def standardise_orgs(values, threshold=92):
    """Groups spelling variants of the same organisation (token-sort similarity >= threshold).
    Returns {raw display value -> standard display value}; the most frequent spelling wins."""
    displays = [org_display(v) for v in values]
    counts = pd.Series([d for d in displays if d]).value_counts()
    canon, mapping = [], {}
    for display in counts.index:  # most frequent first
        key = org_key(display)
        match = process.extractOne(key, [org_key(c) for c in canon], scorer=fuzz.token_sort_ratio) if canon else None
        if match and match[1] >= threshold:
            mapping[display] = canon[match[2]]
        else:
            canon.append(display)
            mapping[display] = display
    return mapping


# ----------------------------------------------------------------- designations

DESIGNATION_RULES = [
    (r"vice\s*-?\s*principal", "Vice Principal"),
    (r"principal", "Principal"),
    (r"co\s*-?\s*founder|founder", "Founder"),
    (r"director|chairman|chairperson|managing|correspondent|correspondence|manager|owner|secretary", "Director"),
    (r"professor|lecturer|faculty", "Professor"),
    (r"assistant\s*teacher|asst\.?\s*teacher", "Assistant Teacher"),
    (r"teacher|educator|tgt|pgt|prt", "Teacher"),
    (r"co\s*-?\s*ordinat|coordinat", "Coordinator"),
    (r"\bhod\b|head|in\s*-?\s*charge|incharge", "Department Head"),
    (r"research", "Researcher"),
]


def normalise_designation(value):
    text = blank_to_none(value)
    if not text:
        return None
    lower = text.lower()
    for pattern, label in DESIGNATION_RULES:
        if re.search(pattern, lower):
            return label
    return "Other"


# ----------------------------------------------------------------- days, money, booleans, dates

def parse_days(value):
    """Event days as a sorted list of ints from Zoho checkbox values (list or comma string)."""
    if value is None:
        return []
    items = value if isinstance(value, list) else re.split(r",(?=\s*Day)", str(value))
    days = set()
    for item in items:
        match = re.search(r"Day\s*([1-4])", str(item), flags=re.I)
        if match:
            days.add(int(match.group(1)))
    return sorted(days)


def to_money(value):
    text = blank_to_none(value)
    if text is None:
        return None
    try:
        return float(text.replace(",", "").replace("₹", ""))
    except ValueError:
        return None


def to_bool(value):
    text = blank_to_none(value)
    if text is None:
        return None
    return {"true": True, "yes": True, "false": False, "no": False}.get(text.lower())


def to_datetime(value):
    text = blank_to_none(value)
    if not text:
        return None
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%d-%b-%Y"):
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            continue
    return None


# ----------------------------------------------------------------- geography

CITY_ALIASES = {
    "kanpur nagar": "Kanpur", "kanpur uttar pradesh": "Kanpur", "old delhi": "Delhi", "new delhi": "Delhi",
    "hanmakonda warangal": "Warangal", "hanmakonda": "Warangal", "dewa shareef barabanki": "Barabanki",
    "bateilly": "Bareilly", "lko": "Lucknow",
}


def _city_token(text):
    key = re.sub(r"[^a-z ]", " ", text.lower())
    key = re.sub(r"\s+", " ", key).strip()
    return CITY_ALIASES.get(key, text.strip().title() if key else None)


def build_city_gazetteer(registration_addresses):
    """City names that registrants typed as a city on their own (alphabetic, 1-3 words)."""
    names = set()
    for address in registration_addresses:
        for field in ("Address_City", "Address_ZipCode"):
            value = blank_to_none((address or {}).get(field))
            if value and re.fullmatch(r"[A-Za-z .()-]{3,30}", value) and len(value.split()) <= 3:
                token = _city_token(value)
                if token:
                    names.add(token)
    return sorted(names, key=len, reverse=True)


def derive_city(address, gazetteer, extra_text=None):
    """Returns (city, method). Never guesses from PIN codes."""
    address = address or {}
    city_field = blank_to_none(address.get("Address_City"))
    if city_field and re.fullmatch(r"[A-Za-z .()-]{3,30}", city_field) and len(city_field.split()) <= 3:
        return _city_token(city_field), "city field"
    texts = [blank_to_none(address.get(k)) for k in ("Address_ZipCode", "Address_City", "Address_AddressLine2", "Address_AddressLine1")]
    texts.append(blank_to_none(extra_text))
    for text in texts:
        if not text:
            continue
        if re.fullmatch(r"[A-Za-z .()-]{3,30}", text) and len(text.split()) <= 3:
            return _city_token(text), "single place name in address"
        for city in gazetteer:
            if re.search(rf"\b{re.escape(city)}\b", text, flags=re.I):
                return city, "known city found in address text"
    return None, "not determinable"


def pin_from_address(address, extra_text=None):
    for value in list((address or {}).values()) + [extra_text]:
        match = re.search(r"\b(\d{6})\b", str(value or ""))
        if match:
            return match.group(1)
    return None
