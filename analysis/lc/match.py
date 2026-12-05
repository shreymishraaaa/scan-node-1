"""Links check-in records to registrations.

Order of evidence: 1) email, 2) phone, 3) fuzzy name (secondary only, flagged for review).
A registration can be matched by several check-in records (repeat scans / several days)."""
import pandas as pd
from rapidfuzz import fuzz, process

FUZZY_NAME_MIN = 90      # token_sort_ratio on salutation-free names
FUZZY_ORG_MIN = 60       # organisation must also look alike when both are present


def match_checkins(reg, chk):
    by_email = reg.dropna(subset=["email"]).set_index("email")["reg_id"].to_dict()
    by_phone = reg.dropna(subset=["phone"]).set_index("phone")["reg_id"].to_dict()
    names = reg.dropna(subset=["name_key"])
    name_keys, name_ids = names["name_key"].tolist(), names["reg_id"].tolist()
    org_by_id = reg.set_index("reg_id")["org"].to_dict()

    present = lambda v: isinstance(v, str) and v.strip() != ""
    results = []
    for row in chk.itertuples(index=False):
        reg_id, method, score = None, "unmatched", None
        if present(row.email) and row.email in by_email:
            reg_id, method = by_email[row.email], "email"
        elif present(row.phone) and row.phone in by_phone:
            reg_id, method = by_phone[row.phone], "phone"
        elif present(row.name_key) and name_keys:
            best = process.extractOne(row.name_key, name_keys, scorer=fuzz.token_sort_ratio)
            if best and best[1] >= FUZZY_NAME_MIN:
                candidate = name_ids[best[2]]
                reg_org, chk_org = org_by_id.get(candidate), (row.org if present(row.org) else None)
                org_ok = not reg_org or not chk_org or fuzz.token_set_ratio(reg_org.lower(), chk_org.lower()) >= FUZZY_ORG_MIN
                if org_ok:
                    reg_id, method, score = candidate, "fuzzy name (review)", round(best[1], 1)
        results.append({"checkin_id": row.checkin_id, "reg_id": reg_id, "match_method": method, "match_score": score})
    return chk.merge(pd.DataFrame(results), on="checkin_id", how="left")


def possible_matches(reg, chk, min_score=75):
    """Unmatched check-ins whose name resembles a registrant: listed for manual review, never counted."""
    keys, ids = reg["name_key"].fillna("").tolist(), reg["reg_id"].tolist()
    regi = reg.set_index("reg_id")
    rows = []
    for row in chk[chk["match_method"] == "unmatched"].itertuples(index=False):
        if not isinstance(row.name_key, str) or not row.name_key:
            continue
        best = process.extractOne(row.name_key, keys, scorer=fuzz.token_sort_ratio)
        if best and best[1] >= min_score:
            candidate = regi.loc[ids[best[2]]]
            rows.append({
                "checkin_id": row.checkin_id, "checkin_name": row.name, "checkin_email": row.email,
                "checkin_phone": row.phone, "checkin_org": row.org,
                "candidate_reg_id": ids[best[2]], "candidate_name": candidate["name"],
                "candidate_email": candidate["email"], "candidate_phone": candidate["phone"],
                "candidate_org": candidate["org"], "name_similarity": round(best[1], 1),
                "why_not_matched": "email and phone differ; name similarity alone is not proof",
            })
    return pd.DataFrame(rows)


def classify_checkin_records(chk):
    """Marks each check-in record: valid event-day check-in, same-day repeat, or pre-event record.
    Person key: matched registration, else email, else phone, else name."""
    chk = chk.copy()

    def key(row):
        # pd.notna guards: a missing email is NaN (truthy), which must never become a shared "email:nan" key.
        for prefix, value in (("reg", row["reg_id"]), ("email", row["email"]), ("phone", row["phone"]), ("name", row["name_key"])):
            if pd.notna(value) and str(value).strip():
                return f"{prefix}:{value}"
        return f"record:{row['checkin_id']}"

    chk["person_key"] = chk.apply(key, axis=1)
    chk = chk.sort_values("checked_in_at")
    status = []
    seen_days = set()
    for row in chk.itertuples(index=False):
        if not row.is_event_period:
            status.append("pre-event record (not counted as attendance)")
            continue
        key = (row.person_key, row.event_day)
        if key in seen_days:
            status.append("repeat scan same day (duplicate)")
        else:
            seen_days.add(key)
            status.append("valid check-in")
    chk["record_status"] = status
    return chk.sort_index()
