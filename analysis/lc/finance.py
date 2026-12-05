"""Financial analysis of registrations. Definitions (applied per registration):

  expected_payable = Total Fee  (the form's own computed amount due: discounted registration fee
                     plus accommodation where charged). Blank Total Fee -> unknown, never 0.
  valid_collected  = Payment Amount only when Payment Status == "Completed".
                     VOIDED, failed and "Processing not needed" amounts are NOT collected revenue.
  recorded_not_valid = Payment Amount > 0 under any other status (shown separately, not revenue).
  outstanding      = max(expected_payable - valid_collected, 0); overpayment flagged separately.

Payment Amount = 0 is not treated as unpaid by itself: a registration is "No payment required" when
expected_payable is 0 (e.g. a 100% coupon), and "Not paid" only when something was due.
"""
import numpy as np
import pandas as pd

ACCOMMODATION_CHARGE_OBSERVED = 2000.0  # inferred from the data (see pricing_rule_check), not assumed


def add_financial_columns(reg):
    df = reg.copy()
    status = df["payment_status"].fillna("(blank)")
    paid = df["payment_amount"]
    df["expected_payable"] = df["total_fee"]
    df["valid_collected"] = np.where(status.eq("Completed"), paid.fillna(0), 0.0)
    df["recorded_not_valid"] = np.where(~status.eq("Completed") & paid.fillna(0).gt(0), paid.fillna(0), 0.0)
    df["outstanding"] = np.where(df["expected_payable"].notna(), (df["expected_payable"] - df["valid_collected"]).clip(lower=0), np.nan)
    df["overpaid"] = np.where(df["expected_payable"].notna(), (df["valid_collected"] - df["expected_payable"]).clip(lower=0), np.nan)
    df["has_coupon"] = df["coupon"].notna()
    df["coupon_label"] = df["coupon"].fillna("(no coupon)")
    df["fee_type"] = np.select(
        [df["expected_payable"].isna(), df["expected_payable"].eq(0), df["accommodation"].eq(True)],
        ["Unknown (blank fee fields)", "No charge", "Registration + accommodation"],
        default="Registration only",
    )

    def reconcile(row):
        exp, got = row["expected_payable"], row["valid_collected"]
        if pd.isna(exp):
            return "Expected amount unknown"
        if exp == 0 and got == 0:
            return "No payment required"
        if got == 0:
            return "Not paid (amount due)"
        if got < exp:
            return "Partially paid"
        if got > exp:
            return "Overpaid"
        return "Fully paid"

    df["reconciliation"] = df.apply(reconcile, axis=1)
    df["issues"] = df.apply(_issues, axis=1)
    return df


def _issues(row):
    out = []
    status, paid, exp = row["payment_status"], row["payment_amount"], row["expected_payable"]
    disc_fee, reg_fee, discount = row["discounted_fee"], row["registration_fee"], row["discount"]
    if status == "VOIDED":
        out.append("Payment VOIDED: not collected")
    if status == "Completed" and (paid or 0) == 0:
        out.append("Completed status with zero amount")
    if status == "Processing not needed" and (paid or 0) > 0:
        out.append("Amount recorded but status 'Processing not needed' (not counted as collected)")
    if status == "Processing not needed" and (exp or 0) > 0:
        out.append("Amount due but status 'Processing not needed'")
    if pd.notna(paid) and pd.notna(exp) and paid != exp:
        out.append("Payment Amount differs from Total Fee")
    if pd.notna(paid) and pd.notna(disc_fee) and paid != disc_fee and not (row["accommodation"] and paid == disc_fee + ACCOMMODATION_CHARGE_OBSERVED):
        out.append("Payment Amount differs from Discounted Registration Fee (beyond accommodation)")
    if pd.isna(reg_fee) or pd.isna(discount) or pd.isna(disc_fee):
        out.append("Fee fields blank (earlier form version)")
    if not row["coupon"] and (exp == 0) and pd.notna(exp):
        out.append("No coupon but nothing charged")
    if pd.notna(reg_fee) and pd.notna(discount) and pd.notna(disc_fee) and reg_fee - discount != disc_fee:
        out.append("Registration fee − discount ≠ discounted fee")
    rule = pricing_rule_expected(row)
    if rule is not None and pd.notna(exp) and exp not in rule:
        out.append("Total Fee does not follow the observed pricing rule")
    return "; ".join(out)


def pricing_rule_expected(row):
    """Observed rule: Total Fee = discounted fee (+ accommodation charge if requested), or 0 when the
    coupon waives everything. Returns the set of totals consistent with the rule, or None if unknown."""
    disc_fee = row["discounted_fee"]
    if pd.isna(disc_fee):
        return None
    base = disc_fee + (ACCOMMODATION_CHARGE_OBSERVED if row["accommodation"] else 0)
    return {base, 0.0} if row["coupon"] else {base}


def revenue_kpis(df):
    completed = df["payment_status"].eq("Completed")
    known_exp = df["expected_payable"].notna()
    return {
        "registrations": int(len(df)),
        "gross_registration_fees": float(df["registration_fee"].sum(min_count=1) or 0),
        "gross_fee_known_rows": int(df["registration_fee"].notna().sum()),
        "total_discount": float(df["discount"].sum(min_count=1) or 0),
        "discount_known_rows": int(df["discount"].notna().sum()),
        "expected_revenue": float(df.loc[known_exp, "expected_payable"].sum()),
        "expected_unknown_rows": int((~known_exp).sum()),
        "collected": float(df["valid_collected"].sum()),
        "recorded_not_valid": float(df["recorded_not_valid"].sum()),
        "outstanding": float(df["outstanding"].sum(min_count=1) or 0),
        "overpaid": float(df["overpaid"].sum(min_count=1) or 0),
        "completed_payments": int(completed.sum()),
        "voided_payments": int(df["payment_status"].eq("VOIDED").sum()),
        "avg_collected_per_registration": float(df["valid_collected"].mean()) if len(df) else 0.0,
        "avg_collected_per_completed_payment": float(df.loc[completed, "valid_collected"].mean()) if completed.any() else 0.0,
        "avg_registration_fee": float(df["registration_fee"].mean()) if df["registration_fee"].notna().any() else None,
        "avg_expected_per_paying_registration": float(df.loc[df["expected_payable"].gt(0), "expected_payable"].mean()) if df["expected_payable"].gt(0).any() else 0.0,
        "collection_rate": float(df["valid_collected"].sum() / df.loc[known_exp, "expected_payable"].sum()) if df.loc[known_exp, "expected_payable"].sum() else None,
    }


def group_finance(df, by):
    g = df.groupby(by, dropna=False)
    out = pd.DataFrame({
        "registrations": g.size(),
        "expected": g["expected_payable"].sum(min_count=1),
        "collected": g["valid_collected"].sum(),
        "outstanding": g["outstanding"].sum(min_count=1),
        "discount": g["discount"].sum(min_count=1),
        "completed": g["payment_status"].apply(lambda s: int(s.eq("Completed").sum())),
        "needed_payment": g["expected_payable"].apply(lambda s: int(s.gt(0).sum())),
    })
    out["share_of_registrations"] = out["registrations"] / len(df)
    out["completion_rate_when_payment_due"] = np.where(out["needed_payment"] > 0, out["completed"] / out["needed_payment"].replace(0, np.nan), np.nan)
    out["avg_discount"] = out["discount"] / out["registrations"]
    return out.reset_index().sort_values("registrations", ascending=False)


def payment_status_table(df):
    g = df.groupby(df["payment_status"].fillna("(blank)"))
    out = pd.DataFrame({
        "registrations": g.size(),
        "payment_amount_recorded": g["payment_amount"].sum(min_count=1),
        "counted_as_collected": g["valid_collected"].sum(),
    })
    out["share_of_registrations"] = out["registrations"] / len(df)
    meaning = {
        "Completed": "Paid online; counted as collected",
        "VOIDED": "Transaction cancelled; NOT collected",
        "Processing not needed": "No payment processed (usually nothing due); NOT a financial transaction",
    }
    out["interpretation"] = out.index.map(lambda s: meaning.get(s, "Other / unrecognised status"))
    return out.reset_index().rename(columns={"payment_status": "status"})
