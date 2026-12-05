"""Loads the raw Zoho exports into tidy DataFrames with raw and cleaned columns side by side."""
import json
from pathlib import Path

import pandas as pd

from . import clean as c

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw"


def load_registrations(path=RAW / "registrations_raw.json"):
    payload = json.loads(Path(path).read_text())
    records = payload["records"]
    gazetteer = c.build_city_gazetteer([r.get("Address") for r in records])
    rows = []
    for r in records:
        address = r.get("Address") or {}
        city, city_method = c.derive_city(address, gazetteer)
        days = c.parse_days(r.get("Checkbox"))
        rows.append({
            "reg_id": r.get("RECORD_LINK_ID"),
            # raw
            "name_raw": c.join_zoho_name(r.get("Name")),
            "email_raw": r.get("Email"),
            "phone_raw": r.get("PhoneNumber"),
            "org_raw": r.get("SingleLine"),
            "designation_raw": r.get("Dropdown"),
            "days_raw": " | ".join(r.get("Checkbox") or []),
            "accommodation_raw": r.get("DecisionBox"),
            "total_fee_raw": r.get("Formula"),
            "reference_raw": r.get("Dropdown1"),
            "registration_fee_raw": r.get("Formula1"),
            "coupon_raw": r.get("SingleLine1"),
            "discount_raw": r.get("Formula2"),
            "discounted_fee_raw": r.get("Formula3"),
            "country_raw": r.get("COUNTRY"),
            "added_time_raw": r.get("ADDED_TIME"),
            "payment_amount_raw": r.get("PaymentAmount"),
            "payment_status_raw": r.get("PaymentStatus"),
            "payment_mode_raw": r.get("PaymentMode"),
            "state_raw": address.get("Address_Region"),
            # cleaned
            "name": c.clean_name(c.join_zoho_name(r.get("Name"))),
            "name_key": c.name_key(c.join_zoho_name(r.get("Name"))),
            "email": c.clean_email(r.get("Email")),
            "phone": c.clean_phone(r.get("PhoneNumber")),
            "org": c.org_display(r.get("SingleLine")),
            "designation": c.normalise_designation(r.get("Dropdown")),
            "days": days,
            "day1": 1 in days, "day2": 2 in days, "day3": 3 in days, "day4": 4 in days,
            "n_days_registered": len(days),
            "accommodation": c.to_bool(r.get("DecisionBox")),
            "total_fee": c.to_money(r.get("Formula")),
            "registration_fee": c.to_money(r.get("Formula1")),
            "discount": c.to_money(r.get("Formula2")),
            "discounted_fee": c.to_money(r.get("Formula3")),
            "payment_amount": c.to_money(r.get("PaymentAmount")),
            "payment_status": c.blank_to_none(r.get("PaymentStatus")),
            "payment_mode": c.blank_to_none(r.get("PaymentMode")),
            "coupon": c.blank_to_none(r.get("SingleLine1")),
            "reference": c.blank_to_none(r.get("Dropdown1")),
            "country": c.blank_to_none(r.get("COUNTRY")) or c.blank_to_none(address.get("Address_Country")),
            "state": c.blank_to_none(address.get("Address_Region")),
            "city": city,
            "city_method": city_method,
            "pin": c.pin_from_address(address),
            "registered_at": c.to_datetime(r.get("ADDED_TIME")),
        })
    df = pd.DataFrame(rows)
    mapping = c.standardise_orgs(df["org"].dropna().tolist())
    df["org_std"] = df["org"].map(mapping)
    df["registered_date"] = pd.to_datetime(df["registered_at"]).dt.date
    return df, payload.get("fetched_at")


def load_checkins(path=RAW / "checkins_raw.json", city_gazetteer=None):
    rows = json.loads(Path(path).read_text())["Check_In_Form_Report"]
    out = []
    for r in rows:
        at = c.to_datetime(r.get("Added_Time"))
        date = at.strftime("%Y-%m-%d") if at else None
        days = c.parse_days(r.get("Registration_For1"))
        city = None
        if city_gazetteer:
            city, _ = c.derive_city({}, city_gazetteer, extra_text=r.get("Address"))
        out.append({
            "checkin_id": r.get("ID"),
            "name_raw": r.get("Name"), "email_raw": r.get("Email"), "phone_raw": r.get("Phone_Number"),
            "verified_by_raw": r.get("Verified_By"), "welcome_kit_raw": r.get("Welcome_Kit_Given"),
            "description_raw": r.get("Check_In_Description"), "added_time_raw": r.get("Added_Time"),
            "designation_raw": r.get("Designation"), "address_raw": r.get("Address"),
            "registration_for_raw": r.get("Registration_For1"), "org_raw": r.get("Organisation_Name"),
            "name": c.clean_name(r.get("Name")), "name_key": c.name_key(r.get("Name")),
            "email": c.clean_email(r.get("Email")), "phone": c.clean_phone(r.get("Phone_Number")),
            "org": c.org_display(r.get("Organisation_Name")),
            "designation": c.normalise_designation(r.get("Designation")),
            "verified_by": c.blank_to_none(r.get("Verified_By")),
            "welcome_kit": c.to_bool(r.get("Welcome_Kit_Given")),
            "description": c.blank_to_none(r.get("Check_In_Description")),
            "checked_in_at": at, "checkin_date": date,
            "event_day": c.DATE_TO_DAY.get(date),
            "registered_days_on_checkin": days,
            "city": city,
        })
    df = pd.DataFrame(out)
    df["is_event_period"] = df["event_day"].notna()
    return df
