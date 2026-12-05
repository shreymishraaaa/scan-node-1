"""Attendance analysis. Definitions:

  attended (registered member) = at least one *valid* check-in (event period 3–6 Dec 2026, matched by
                                 email or phone; same-day repeat scans and pre-event records excluded).
  unique visitor               = one person, however many check-in records they have.
  day-wise attendance          = people with a valid check-in dated that day.

Limitation: the check-in system stores (almost) one record per person, so it shows the day of the
check-in, not every day a person was present. Attendance across several days cannot be determined.
"""
import pandas as pd

from .clean import EVENT_DAYS


def build_members(reg, chk):
    """One row per registration with attendance columns; unmatched visitors returned separately."""
    valid = chk[chk["record_status"].eq("valid check-in")]
    matched = valid.dropna(subset=["reg_id"])
    per_reg = matched.groupby("reg_id").agg(
        first_checkin=("checked_in_at", "min"),
        checkin_days=("event_day", lambda s: sorted({int(d) for d in s.dropna()})),
        n_valid_checkins=("checkin_id", "size"),
        verified_by=("verified_by", "first"),
        welcome_kit=("welcome_kit", lambda s: True if s.eq(True).any() else (False if s.eq(False).any() else None)),
        match_method=("match_method", "first"),
    )
    pre_event = chk[chk["record_status"].str.startswith("pre-event")].dropna(subset=["reg_id"]).groupby("reg_id").size()
    members = reg.merge(per_reg, left_on="reg_id", right_index=True, how="left")
    members["attended"] = members["n_valid_checkins"].fillna(0).gt(0)
    members["pre_event_record_only"] = ~members["attended"] & members["reg_id"].isin(pre_event.index)
    members["checkin_days"] = members["checkin_days"].apply(lambda v: v if isinstance(v, list) else [])
    members["first_checkin_day"] = members["checkin_days"].apply(lambda d: d[0] if d else None)
    for day in EVENT_DAYS:
        members[f"checked_in_day{day}"] = members["checkin_days"].apply(lambda d, day=day: day in d)
    members["attendance_status"] = members.apply(
        lambda r: "Attended" if r["attended"] else ("Pre-event record only" if r["pre_event_record_only"] else "Not checked in"), axis=1)

    unregistered = valid[valid["reg_id"].isna()].copy()
    unregistered = unregistered.sort_values("checked_in_at").drop_duplicates("person_key")
    return members, unregistered


def attendance_kpis(members, unregistered, chk):
    attended = int(members["attended"].sum())
    reg_unique = int(len(members))
    valid = chk[chk["record_status"].eq("valid check-in")]
    return {
        "unique_registered": reg_unique,
        "registered_attended": attended,
        "registered_not_attended": reg_unique - attended,
        "pre_event_only": int(members["pre_event_record_only"].sum()),
        "unregistered_visitors": int(len(unregistered)),
        "unique_visitors": attended + int(len(unregistered)),
        "attendance_rate": attended / reg_unique if reg_unique else None,
        "checkin_records_total": int(len(chk)),
        "checkin_records_valid": int(len(valid)),
        "checkin_records_duplicate": int(chk["record_status"].str.startswith("repeat").sum()),
        "checkin_records_pre_event": int(chk["record_status"].str.startswith("pre-event").sum()),
        "people_checked_in_on_more_than_one_day": int(valid.groupby("person_key")["event_day"].nunique().gt(1).sum()),
    }


def day_table(members, unregistered, valid_chk):
    rows = []
    for day, (date, label) in EVENT_DAYS.items():
        registered_for = int(members[f"day{day}"].sum())
        checked_in = valid_chk[valid_chk["event_day"].eq(day)]
        registered_present = int(checked_in["reg_id"].notna().sum())
        registered_for_and_present = int(members[members[f"day{day}"] & members[f"checked_in_day{day}"]].shape[0])
        rows.append({
            "day": day, "date": date, "label": label,
            "registered_for_day": registered_for,
            "checked_in_people": int(checked_in["person_key"].nunique()),
            "of_which_registered": registered_present,
            "of_which_unregistered": int(checked_in["reg_id"].isna().sum()),
            "registered_for_day_and_checked_in_that_day": registered_for_and_present,
        })
    return pd.DataFrame(rows)


def group_attendance(members, by):
    g = members.groupby(by, dropna=False)
    out = pd.DataFrame({
        "registrations": g.size(),
        "attended": g["attended"].sum().astype(int),
        "revenue_collected": g["valid_collected"].sum(),
        "expected": g["expected_payable"].sum(min_count=1),
        "outstanding": g["outstanding"].sum(min_count=1),
    })
    out["absent"] = out["registrations"] - out["attended"]
    out["attendance_rate"] = out["attended"] / out["registrations"]
    out["avg_payment"] = out["revenue_collected"] / out["registrations"]
    return out.reset_index().sort_values(["registrations", "attended"], ascending=False)
