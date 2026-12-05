"""Runs the full Leadership Circle analysis on the raw files in data/raw/.

Outputs (all git-ignored, they contain personal data):
  data/clean/*.csv                         cleaned + integrated datasets
  analysis/output/Leadership_Circle_Analysis.xlsx
  analysis/output/results.json             everything the dashboard and report use

Usage: analysis/.venv/bin/python analysis/run_analysis.py
"""
import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from lc import attendance as att
from lc import clean as c
from lc import datasets, finance, match

ROOT = Path(__file__).resolve().parents[1]
CLEAN = ROOT / "data" / "clean"
OUT = ROOT / "analysis" / "output"


def records(df, cols=None):
    df = df[cols] if cols else df
    return json.loads(df.to_json(orient="records", date_format="iso", default_handler=str))


def main():
    CLEAN.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)

    # ---------------------------------------------------------------- load, clean, match
    reg, fetched_at = datasets.load_registrations()
    raw_records = json.loads((datasets.RAW / "registrations_raw.json").read_text())["records"]
    gazetteer = c.build_city_gazetteer([r.get("Address") for r in raw_records])
    chk = datasets.load_checkins(city_gazetteer=gazetteer)
    chk = match.classify_checkin_records(match.match_checkins(reg, chk))
    review = match.possible_matches(reg, chk)

    reg = finance.add_financial_columns(reg)
    members, unregistered = att.build_members(reg, chk)
    valid_chk = chk[chk["record_status"].eq("valid check-in")]

    # ---------------------------------------------------------------- financial
    fin = finance.revenue_kpis(members)
    status_tbl = finance.payment_status_table(members)
    mode_tbl = finance.group_finance(members.assign(payment_mode=members["payment_mode"].fillna("(none – no payment processed)")), "payment_mode")
    coupon_tbl = finance.group_finance(members, "coupon_label")
    feetype_tbl = finance.group_finance(members, "fee_type")
    recon_tbl = members.groupby("reconciliation").agg(
        registrations=("reg_id", "size"), expected=("expected_payable", "sum"),
        collected=("valid_collected", "sum"), outstanding=("outstanding", "sum")).reset_index()
    issues = members[members["issues"].ne("")][[
        "reg_id", "name", "email", "phone", "org_std", "coupon", "registration_fee", "discount", "discounted_fee",
        "accommodation", "total_fee", "payment_amount", "payment_status", "payment_mode", "valid_collected",
        "outstanding", "reconciliation", "issues", "attendance_status"]]
    issue_counts = (members["issues"].str.split("; ").explode().loc[lambda s: s.ne("")].value_counts()
                    .rename_axis("issue").reset_index(name="registrations"))
    daily_rev = members.assign(date=members["registered_date"].astype(str)).groupby("date").agg(
        registrations=("reg_id", "size"), expected=("expected_payable", "sum"), collected=("valid_collected", "sum")).reset_index()
    daily_rev["cumulative_registrations"] = daily_rev["registrations"].cumsum()
    daily_rev["cumulative_collected"] = daily_rev["collected"].cumsum()

    # ---------------------------------------------------------------- attendance
    att_kpi = att.attendance_kpis(members, unregistered, chk)
    day_tbl = att.day_table(members, unregistered, valid_chk)
    desig_tbl = att.group_attendance(members, "designation")
    org_tbl = att.group_attendance(members, "org_std")
    state_tbl = att.group_attendance(members, members["state"].fillna("(not given)"))
    city_tbl = att.group_attendance(members, members["city"].fillna("(not determinable)"))
    country_tbl = att.group_attendance(members, members["country"].fillna("(not given)"))
    reg_days = members.assign(pattern=members["days"].apply(lambda d: " + ".join(f"D{x}" for x in d) or "(none)")).groupby("pattern").size().reset_index(name="registrations").sort_values("registrations", ascending=False)

    # Unregistered visitors' geography from their check-in address (registered members use registration address).
    visitor_city = pd.concat([members.loc[members["attended"], "city"], unregistered["city"]]).fillna("(not determinable)").value_counts().rename_axis("city").reset_index(name="visitors")
    visitor_state_from_reg = members.loc[members["attended"], "state"].fillna("(not given)").value_counts().rename_axis("state").reset_index(name="registered_visitors")

    # ---------------------------------------------------------------- accommodation
    acc = members["accommodation"]
    accom = {
        "required": int(acc.eq(True).sum()), "not_required": int(acc.eq(False).sum()), "not_answered": int(acc.isna().sum()),
        "required_share": float(acc.eq(True).mean()),
        "required_and_charged": int((acc.eq(True) & members["expected_payable"].gt(0)).sum()),
        "required_but_no_charge": int((acc.eq(True) & members["expected_payable"].eq(0)).sum()),
        "required_and_paid": int((acc.eq(True) & members["payment_status"].eq("Completed")).sum()),
        "required_and_attended": int((acc.eq(True) & members["attended"]).sum()),
        "required_not_attended": int((acc.eq(True) & ~members["attended"]).sum()),
    }
    accom_by = {
        key: members[acc.eq(True)].groupby(members[col].fillna(fill)).size().sort_values(ascending=False).rename_axis(key).reset_index(name="required")
        for key, col, fill in [("organisation", "org_std", "(not given)"), ("city", "city", "(not determinable)"),
                               ("designation", "designation", "(not given)"), ("coupon", "coupon_label", "")]
    }

    # ---------------------------------------------------------------- verification & welcome kits (per valid check-in record)
    kit = valid_chk["welcome_kit"]
    verification = {
        "valid_checkins": int(len(valid_chk)),
        "verified": int(valid_chk["verified_by"].notna().sum()),
        "verifier_missing": int(valid_chk["verified_by"].isna().sum()),
        "kits_given": int(kit.eq(True).sum()), "kits_not_given": int(kit.eq(False).sum()), "kit_unknown": int(kit.isna().sum()),
        "kit_share": float(kit.eq(True).sum() / kit.notna().sum()) if kit.notna().any() else None,
    }
    staff_tbl = valid_chk.groupby(valid_chk["verified_by"].fillna("(not recorded)")).agg(
        checkins=("checkin_id", "size"),
        kits_given=("welcome_kit", lambda s: int(s.eq(True).sum())),
        kits_not_given=("welcome_kit", lambda s: int(s.eq(False).sum())),
        unregistered_visitors=("reg_id", lambda s: int(s.isna().sum())),
        days_active=("event_day", lambda s: ", ".join(f"Day {int(d)}" for d in sorted(s.dropna().unique()))),
    ).reset_index().sort_values("checkins", ascending=False)
    staff_tbl["share_of_checkins"] = staff_tbl["checkins"] / len(valid_chk)
    staff_tbl["kit_rate"] = staff_tbl["kits_given"] / staff_tbl["checkins"]
    staff_hour = valid_chk.assign(hour=valid_chk["checked_in_at"].dt.strftime("%d-%b %H:00")).groupby(["hour"]).size().rename("checkins").reset_index()

    # ---------------------------------------------------------------- finance x attendance
    m = members
    fa = {
        "completed_and_attended": int((m["payment_status"].eq("Completed") & m["attended"]).sum()),
        "completed_not_attended": int((m["payment_status"].eq("Completed") & ~m["attended"]).sum()),
        "attended_zero_payment": int((m["attended"] & m["valid_collected"].eq(0)).sum()),
        "attended_with_coupon": int((m["attended"] & m["has_coupon"]).sum()),
        "attended_with_outstanding": int((m["attended"] & m["outstanding"].gt(0)).sum()),
        "revenue_from_attendees": float(m.loc[m["attended"], "valid_collected"].sum()),
        "revenue_from_non_attendees": float(m.loc[~m["attended"], "valid_collected"].sum()),
    }
    fa_tbl = m.groupby(["reconciliation", "attendance_status"]).agg(
        registrations=("reg_id", "size"), expected=("expected_payable", "sum"),
        collected=("valid_collected", "sum"), outstanding=("outstanding", "sum")).reset_index()
    coupon_att = m.groupby("coupon_label").agg(registrations=("reg_id", "size"), attended=("attended", "sum")).reset_index()
    coupon_att["attendance_rate"] = coupon_att["attended"] / coupon_att["registrations"]
    coupon_tbl = coupon_tbl.merge(coupon_att[["coupon_label", "attended", "attendance_rate"]], on="coupon_label", how="left")

    # ---------------------------------------------------------------- data quality
    quality = {
        "registrations_missing": {col: int(members[col].isna().sum()) for col in
                                  ["email", "phone", "org", "designation", "state", "city", "accommodation", "total_fee", "registration_fee", "discount", "discounted_fee", "payment_status"]},
        "registrations_phone_not_10_digits": int(members["phone"].str.len().ne(10).sum()),
        "registrations_no_days_selected": int(members["n_days_registered"].eq(0).sum()),
        "registration_duplicates_by_email": int(members["email"].duplicated(keep=False).sum()),
        "registration_duplicates_by_phone": int(members["phone"].duplicated(keep=False).sum()),
        "checkins_missing_email": int(chk["email"].isna().sum()),
        "checkins_missing_org": int(chk["org"].isna().sum()),
        "city_resolution": members["city_method"].value_counts().to_dict(),
        "org_spellings_merged": int((members["org"] != members["org_std"]).sum()),
        "match_methods": chk["match_method"].value_counts().to_dict(),
        "record_status": chk["record_status"].value_counts().to_dict(),
        "possible_matches_for_review": int(len(review)),
        "proxy_or_notes": int(chk["description"].notna().sum()),
    }

    # ---------------------------------------------------------------- write cleaned data + Excel
    list_cols = ["days", "checkin_days", "registered_days_on_checkin"]
    flat = lambda df: df.assign(**{col: df[col].apply(lambda v: ", ".join(map(str, v)) if isinstance(v, list) else v) for col in list_cols if col in df})
    flat(reg).to_csv(CLEAN / "registrations_clean.csv", index=False)
    flat(chk).to_csv(CLEAN / "checkins_clean.csv", index=False)
    flat(members).to_csv(CLEAN / "members_integrated.csv", index=False)
    flat(unregistered).to_csv(CLEAN / "unregistered_visitors.csv", index=False)
    review.to_csv(CLEAN / "possible_matches_review.csv", index=False)

    definitions = pd.DataFrame([
        ("Total registrations", "Count of Zoho Forms registration records (one per submission; no duplicates found by email or phone)."),
        ("Expected revenue", "Sum of Total Fee: the form's computed amount due (discounted registration fee + ₹2,000 accommodation where charged). Blank Total Fee counted as unknown, not 0."),
        ("Collected revenue", "Sum of Payment Amount for Payment Status = Completed only. VOIDED and 'Processing not needed' amounts are excluded."),
        ("Outstanding", "Per registration: max(Expected − Collected, 0), summed."),
        ("Total discount", "Sum of the Discount field (registration fee only; it does not include waived accommodation)."),
        ("Attended", "Registration matched (email, then phone) to ≥1 check-in dated 3–6 Dec 2026. Same-day repeat scans and pre-event records excluded."),
        ("Unregistered visitor", "Valid check-in whose email and phone match no registration (one per person)."),
        ("Attendance rate", "Registered members who attended ÷ total registrations."),
        ("Day-wise attendance", "People with a valid check-in dated that day. The system records ~one check-in per person, so presence on later days is not captured."),
        ("Welcome kit share", "Kits marked given ÷ valid check-ins with a recorded kit value (blank is not treated as 'not given')."),
        ("Snapshot", f"Data fetched {fetched_at}. Day 3 (5 Dec) was in progress and Day 4 (6 Dec) had not started."),
    ], columns=["metric", "definition"])

    kpi_rows = [("Financial", k, v) for k, v in fin.items()] + [("Attendance", k, v) for k, v in att_kpi.items()] + \
               [("Accommodation", k, v) for k, v in accom.items()] + [("Verification", k, v) for k, v in verification.items()] + \
               [("Finance x attendance", k, v) for k, v in fa.items()]
    sheets = {
        "Definitions": definitions, "KPIs": pd.DataFrame(kpi_rows, columns=["area", "metric", "value"]),
        "Payment status": status_tbl, "Payment mode": mode_tbl, "Coupons": coupon_tbl, "Fee type": feetype_tbl,
        "Reconciliation": recon_tbl, "Finance x attendance": fa_tbl, "Payment issues": issues, "Issue counts": issue_counts,
        "Daily registrations": daily_rev, "Days": day_tbl, "Registered day patterns": reg_days,
        "Designation": desig_tbl, "Organisation": org_tbl, "State": state_tbl, "City": city_tbl, "Country": country_tbl,
        "Visitor cities": visitor_city, "Accommodation by org": accom_by["organisation"], "Accommodation by city": accom_by["city"],
        "Accommodation by designation": accom_by["designation"], "Verification staff": staff_tbl, "Check-ins by hour": staff_hour,
        "Members (integrated)": flat(members), "Check-ins (clean)": flat(chk), "Unregistered visitors": flat(unregistered),
        "Possible matches - review": review,
    }
    with pd.ExcelWriter(OUT / "Leadership_Circle_Analysis.xlsx", engine="openpyxl") as xl:
        for name, frame in sheets.items():
            frame.to_excel(xl, sheet_name=name[:31], index=False)

    # ---------------------------------------------------------------- results.json for dashboard + report
    member_cols = ["reg_id", "name", "email", "phone", "org_std", "designation", "state", "city", "country", "registered_date",
                   "days", "accommodation", "coupon_label", "reference", "registration_fee", "discount", "discounted_fee",
                   "total_fee", "payment_amount", "payment_status", "payment_mode", "expected_payable", "valid_collected",
                   "recorded_not_valid", "outstanding", "fee_type", "reconciliation", "issues", "attended",
                   "attendance_status", "first_checkin_day", "checkin_days", "verified_by", "welcome_kit", "match_method"]
    chk_cols = ["checkin_id", "name", "email", "phone", "org", "designation", "verified_by", "welcome_kit", "checked_in_at",
                "checkin_date", "event_day", "record_status", "match_method", "reg_id", "registered_days_on_checkin", "city", "description"]
    results = {
        "generated_at": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "fetched_at": fetched_at,
        "event_days": {str(k): {"date": v[0], "label": v[1]} for k, v in c.EVENT_DAYS.items()},
        "finance": fin, "attendance": att_kpi, "accommodation": accom, "verification": verification, "finance_attendance": fa,
        "quality": quality,
        "tables": {name: records(frame) for name, frame in sheets.items() if name not in ("Members (integrated)", "Check-ins (clean)", "Unregistered visitors")},
        "members": records(members.assign(registered_date=members["registered_date"].astype(str)), member_cols),
        "checkins": records(chk, chk_cols),
        "unregistered": records(unregistered, chk_cols),
    }
    (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1, default=str))
    return results


if __name__ == "__main__":
    r = main()
    print(json.dumps({k: r[k] for k in ("finance", "attendance", "accommodation", "verification", "finance_attendance")}, indent=1, default=str))
