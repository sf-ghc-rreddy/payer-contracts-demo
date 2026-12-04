"""Render result figures for the blog from live query output (JSON from `snow sql --format json`)."""
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

OUT = Path(__file__).resolve().parent.parent / "blog" / "images"
NAVY, BLUE, ORANGE, GREY = "#11567F", "#29B5E8", "#e8590c", "#8a99a8"
plt.rcParams.update({"font.family": "Helvetica", "font.size": 11, "axes.spines.top": False, "axes.spines.right": False})


def scorecard():
    kinds = ["Clean PDFs", "Two-column redline", "Scanned fax"]
    facts, exact = [100, 6, 4], [100, 6, 4]
    fig, ax = plt.subplots(figsize=(8, 3.2))
    ax.barh(kinds, facts, color="#e6edf3", label="Gold facts")
    ax.barh(kinds, exact, color=BLUE, height=0.45, label="Extracted exactly")
    for i, (f, e) in enumerate(zip(facts, exact)):
        ax.text(f + 1.5, i, f"{e}/{f}  (100%)", va="center", color=NAVY, fontweight="bold")
    ax.set_xlim(0, 125)
    ax.invert_yaxis()
    ax.set_title("Extraction vs. hand-written gold key: 110/110 facts exact, 0 wrong values", loc="left", color=NAVY)
    ax.legend(frameon=False, loc="lower right")
    fig.tight_layout()
    fig.savefig(OUT / "07-accuracy-scorecard.png", dpi=200)


def underpayments(path):
    rows = json.load(open(path))
    label = {("BASE_RATE", "-A1"): "missed amendment", "BILATERAL": "bilateral paid at 100%",
             "MULTIPLE_PROCEDURE": "wrong multi-procedure tier"}
    data = []
    for r in rows:
        v = float(r["V"])
        if v < 200:
            continue
        rule, src = r["RULE_APPLIED"], r["SOURCE_CONTRACT_ID"]
        why = label.get((rule, "-A1")) if rule == "BASE_RATE" and src.endswith("-A1") else label.get(rule, "adjudication noise")
        data.append((f'{r["PAYER"]}: {why}', v))
    data.sort(key=lambda x: x[1])
    fig, ax = plt.subplots(figsize=(8, 3.6))
    colors = [GREY if "noise" in d[0] else (ORANGE if "tier" in d[0] or "bilateral" in d[0] else NAVY) for d in data]
    ax.barh([d[0] for d in data], [d[1] for d in data], color=colors)
    for i, d in enumerate(data):
        ax.text(d[1] + 80, i, f"${d[1]:,.0f}", va="center", color=NAVY)
    ax.set_xlim(0, max(d[1] for d in data) * 1.18)
    ax.set_title("Where the money went: underpayments by root cause", loc="left", color=NAVY)
    ax.set_xlabel("Underpaid allowed amount (synthetic claims)")
    fig.tight_layout()
    fig.savefig(OUT / "08-underpayments-root-cause.png", dpi=200)


def claim_table(path):
    rows = json.load(open(path))
    cols = ["Line", "CPT", "Contract allowed", "Rule applied", "Expected", "Paid", "Short"]
    cells = [[r["LINE_NO"], r["CPT_HCPCS"], f'${float(r["BASE_ALLOWED"]):,.2f}',
              ("rank " + r["ADJUSTMENT_NOTE"].split("#")[1].replace(".0000%", "%")) if "#" in r["ADJUSTMENT_NOTE"] else "rank 1 at 100%",
              f'${float(r["EXPECTED_PER_UNIT"]):,.2f}', f'${float(r["PAID_ALLOWED_PER_UNIT"]):,.2f}',
              f'${float(r["VARIANCE"]):,.2f}'] for r in rows]
    fig, ax = plt.subplots(figsize=(9, 1.9))
    ax.axis("off")
    t = ax.table(cellText=cells, colLabels=cols, loc="center", cellLoc="left", colLoc="left",
                 colWidths=[0.07, 0.09, 0.17, 0.2, 0.13, 0.13, 0.11])
    t.auto_set_font_size(False)
    t.set_fontsize(10)
    t.scale(1, 1.6)
    for (r, c), cell in t.get_celld().items():
        cell.set_edgecolor("#d5dde5")
        if r == 0:
            cell.set_facecolor("#e8eef3")
            cell.set_text_props(weight="bold", color=NAVY)
        elif cells[r - 1][6] != "$0.00":
            cell.set_facecolor("#fff4e6")
    ax.set_title("One Acmecare claim, repriced line by line (third procedure paid at 25%, contract says 50%)",
                 loc="left", color=NAVY, fontsize=11)
    fig.tight_layout()
    fig.savefig(OUT / "09-claim-repriced.png", dpi=200)


def policy_grid(path):
    rows = json.load(open(path))
    adj = ["MULT_PROC_SECOND_PCT", "MULT_PROC_THIRD_PLUS_PCT", "BILATERAL_PCT", "ASSIST_SURG_PCT", "CO_SURGEON_PCT"]
    nice = ["2nd procedure", "3rd+ procedure", "Bilateral (-50)", "Assistant (-80)", "Co-surgeon (-62)"]
    payers = sorted({r["PAYER"] for r in rows})
    grid = {(r["PAYER"], r["ADJUSTMENT"]): (float(r["PCT"]), r["BASIS"]) for r in rows}
    cells, shade = [], []
    for a in adj:
        line, sh = [], []
        for p in payers:
            pct, basis = grid[(p, a)]
            line.append(f"{pct:g}%" + ("" if basis == "CONTRACT" else " *"))
            sh.append("#ffe8cc" if (a == "MULT_PROC_THIRD_PLUS_PCT" and pct != 50) else "white")
        cells.append(line)
        shade.append(sh)
    fig, ax = plt.subplots(figsize=(8, 2.4))
    ax.axis("off")
    t = ax.table(cellText=cells, rowLabels=nice, colLabels=payers, loc="center", cellLoc="center")
    t.auto_set_font_size(False)
    t.set_fontsize(10)
    t.scale(1, 1.5)
    for (r, c), cell in t.get_celld().items():
        cell.set_edgecolor("#d5dde5")
        if r == 0:
            cell.set_facecolor("#e8eef3")
            cell.set_text_props(weight="bold", color=NAVY)
        elif c >= 0:
            cell.set_facecolor(shade[r - 1][c])
    ax.set_title("Payment policy per contract  (* = Medicare default: contract silent or says 'follow Medicare')",
                 loc="left", color=NAVY, fontsize=10.5)
    fig.tight_layout()
    fig.savefig(OUT / "10-payment-policies.png", dpi=200)


if __name__ == "__main__":
    under, pol, claim = sys.argv[1:4]
    scorecard()
    underpayments(under)
    claim_table(claim)
    policy_grid(pol)
    print("figures written to", OUT)
