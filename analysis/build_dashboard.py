"""Builds analysis/output/dashboard.html from dashboard_template.html + output/results.json.
The output embeds personal data: it is git-ignored and should be shared only with authorised staff."""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
data = json.loads((HERE / "output" / "results.json").read_text())
payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
html = (HERE / "dashboard_template.html").read_text().replace("__DATA__", payload)
(HERE / "output" / "dashboard.html").write_text(html)
print("wrote", HERE / "output" / "dashboard.html", f"({len(html) // 1024} KB)")
