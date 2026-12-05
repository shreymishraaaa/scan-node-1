"""Download the raw Leadership Circle datasets from their public Zoho report links.

Raw files are written unchanged to data/raw/ (git-ignored: it contains personal data).
  - registrations_raw.json : Zoho Forms public report (all pages of /records)
  - checkins_raw.json / .csv: Zoho Creator public report export

Usage: analysis/.venv/bin/python analysis/fetch_data.py
"""
import json
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"

FORMS_REPORT = (
    "https://forms.zohopublic.com/globalclassroomprivatelimited1/report/LeadershipCircle/"
    "reportperma/Z6k5gDHB_Guw57JxRRra6z5t9F16b9t-RQFrWF_1hQc"
)
CREATOR_BASE = "https://creatorapp.zohopublic.com/getilearn/event-management"
CREATOR_REPORT = "Check_In_Form_Report"
CREATOR_KEY = (
    "7S4TayqhYA0D4htWuhStyDRb7SR0EJmXCCtvd0D9tkwyJqbxPqF6yBUPPGHRtpHhvhe6Nyfu9bPzV6tDFB8YXw2Cn6bghNBpGzyH"
)
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"
PAGE_SIZE = 100


def http(url, data=None, accept="application/json"):
    headers = {"User-Agent": UA, "Accept": accept, "Referer": FORMS_REPORT, "X-Requested-With": "XMLHttpRequest"}
    body = None
    if data is not None:
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method="POST" if body else "GET")
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def fetch_forms():
    first = json.loads(http(f"{FORMS_REPORT}/records"))
    report = first["report"]
    total = int(report["total_records"])
    records, by_id = [], {}

    def add(batch):
        for rec in batch:
            rid = rec.get("RECORD_LINK_ID")
            if rid not in by_id:
                by_id[rid] = True
                records.append(rec)

    # Page through with the same POST the public report page uses.
    start = 1
    while len(records) < total and start <= total + PAGE_SIZE:
        payload = {"entries": {"range": {"startindex": start, "pagesize": PAGE_SIZE}}}
        try:
            page = json.loads(http(f"{FORMS_REPORT}/records", data=payload))
        except Exception as exc:  # noqa: BLE001
            print(f"  POST page at {start} failed: {exc}", file=sys.stderr)
            break
        batch = page.get("records", [])
        if not batch:
            break
        add(batch)
        start += len(batch)
        time.sleep(0.4)

    if len(records) < total:
        add(first.get("records", []))
    print(f"Zoho Forms: {len(records)} of {total} records")
    if len(records) != total:
        raise SystemExit(f"Incomplete download: got {len(records)} of {total} registrations; not writing a partial file.")
    out = {"report": report, "records": records, "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    (RAW / "registrations_raw.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))


def fetch_creator():
    for fmt in ("json", "csv"):
        data = http(f"{CREATOR_BASE}/{fmt}/{CREATOR_REPORT}/{CREATOR_KEY}", accept="*/*")
        (RAW / f"checkins_raw.{fmt}").write_bytes(data)
    rows = json.loads((RAW / "checkins_raw.json").read_text())[CREATOR_REPORT]
    print(f"Zoho Creator: {len(rows)} check-in records")


if __name__ == "__main__":
    RAW.mkdir(parents=True, exist_ok=True)
    fetch_forms()
    fetch_creator()
