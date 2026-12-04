"""Payer Contract Intelligence - Streamlit in Snowflake app."""
import json

import altair as alt
import pandas as pd
import streamlit as st
from snowflake.snowpark.context import get_active_session

st.set_page_config(page_title="Payer Contract Intelligence", layout="wide")
session = get_active_session()
DB = "PAYER_CONTRACTS_DEMO"


def q(sql, params=None):
    return session.sql(sql, params=params).to_pandas()


@st.cache_data(ttl=60)
def agreements():
    return q(f"SELECT * FROM {DB}.CORE.AGREEMENT ORDER BY PAYER_NAME")


st.title("Payer Contract Intelligence")
st.caption("Contract PDFs → Cortex AI extraction → discrete allowed amounts, priced against the CMS 2026 Physician Fee Schedule (RVU26D)")

tabs = st.tabs(["Overview", "Rate Lookup", "Compare Payers", "Payment Policies", "Underpayments", "Review Queue",
                "Medicare What-If", "Contract Documents", "AI Accuracy", "Ask the Agent"])
T_OVERVIEW, T_LOOKUP, T_COMPARE, T_POLICY, T_UNDER, T_REVIEW, T_WHATIF, T_DOCS, T_EVAL, T_AGENT = tabs
st.caption("All payers, providers, contracts, claims and payments in this demo are fictional.")

# ------------------------------------------------------------------ Overview
with T_OVERVIEW:
    k = q(f"""SELECT (SELECT COUNT(*) FROM {DB}.CORE.AGREEMENT) AGREEMENTS,
                     (SELECT COUNT(*) FROM {DB}.CORE.CONTRACT) DOCUMENTS,
                     (SELECT COUNT(*) FROM {DB}.CORE.RATE_TERM) TERMS,
                     (SELECT COUNT(*) FROM {DB}.CORE.ALLOWABLE_V WHERE IS_PUBLISHED AND PRICING_STATUS='PRICED') ALLOWABLES,
                     (SELECT COUNT(*) FROM {DB}.CORE.REVIEW_QUEUE) NEEDS_REVIEW""").iloc[0]
    c = st.columns(5)
    c[0].metric("Agreements", int(k.AGREEMENTS))
    c[1].metric("Documents parsed", int(k.DOCUMENTS))
    c[2].metric("Rate terms extracted", int(k.TERMS))
    c[3].metric("Published allowables", f"{int(k.ALLOWABLES):,}")
    c[4].metric("Terms needing review", int(k.NEEDS_REVIEW))

    st.subheader("Agreements")
    st.dataframe(q(f"""SELECT a.ROOT_CONTRACT_ID, a.PAYER_NAME, a.PROVIDER_NAME, a.LINE_OF_BUSINESS, a.STATE,
                          a.EFFECTIVE_DATE, a.TERM_DATE, a.AMENDMENT_COUNT, a.LESSER_OF_BILLED, a.TIMELY_FILING_DAYS,
                          LISTAGG(DISTINCT t.METHOD, ', ') AS METHODS,
                          DATEDIFF(day, CURRENT_DATE(), a.TERM_DATE) AS DAYS_TO_EXPIRY
                   FROM {DB}.CORE.AGREEMENT a JOIN {DB}.CORE.RATE_TERM t ON t.ROOT_CONTRACT_ID = a.ROOT_CONTRACT_ID
                   GROUP BY ALL ORDER BY DAYS_TO_EXPIRY"""), use_container_width=True, hide_index=True)

    left, right = st.columns(2)
    with left:
        st.subheader("Expected annual revenue vs Medicare")
        rev = q(f"""SELECT PAYER_NAME, SUM(EXPECTED_REVENUE) CONTRACTED, SUM(MEDICARE_EQUIVALENT_REVENUE) MEDICARE
                    FROM {DB}.CORE.EXPECTED_REVENUE GROUP BY 1""")
        rev["PCT_OF_MEDICARE"] = (rev.CONTRACTED / rev.MEDICARE * 100).round(1)
        st.dataframe(rev.style.format({"CONTRACTED": "${:,.0f}", "MEDICARE": "${:,.0f}", "PCT_OF_MEDICARE": "{:.1f}%"}),
                     use_container_width=True, hide_index=True)
        st.caption("Volumes are synthetic sample utilization (CORE.SAMPLE_UTILIZATION).")
    with right:
        st.subheader("Pipeline runs")
        st.dataframe(q(f"""SELECT STARTED_AT, STATUS, ARRAY_TO_STRING(NEW_FILES, ', ') FILES, EXTRACT_RESULT,
                                  DATEDIFF(second, STARTED_AT, FINISHED_AT) SECONDS
                           FROM {DB}.CORE.PIPELINE_RUN_LOG ORDER BY STARTED_AT DESC LIMIT 10"""),
                     use_container_width=True, hide_index=True)

# ------------------------------------------------------------------ Rate Lookup
with T_LOOKUP:
    ag = agreements()
    c1, c2, c3, c4, c5 = st.columns([3, 1.2, 1, 1.4, 1.4])
    contract = c1.selectbox("Contract", ag.ROOT_CONTRACT_ID, format_func=lambda x: f"{x} - {ag.set_index('ROOT_CONTRACT_ID').PAYER_NAME[x]}")
    code = c2.text_input("CPT/HCPCS", "99213").strip().upper()
    modifier = c3.text_input("Modifier", "").strip().upper()
    setting = c4.selectbox("Setting", ["NON_FACILITY", "FACILITY"])
    dos = c5.date_input("Date of service", pd.Timestamp.today())

    r = q(f"""SELECT * FROM {DB}.CORE.ALLOWABLE_V
              WHERE ROOT_CONTRACT_ID = ? AND CPT_HCPCS = ? AND EQUAL_NULL(MODIFIER, NULLIF(?, ''))
                AND SETTING = ? AND ? BETWEEN EFFECTIVE_START AND EFFECTIVE_END""",
          [contract, code, modifier, setting, str(dos)])
    if r.empty:
        st.warning("No contracted rate for this code / date. The code may be outside the contract's fee schedule or the date outside the term.")
    else:
        x = r.iloc[0]
        m = st.columns(4)
        m[0].metric("Allowed amount", f"${x.ALLOWED_AMOUNT:,.2f}" if pd.notna(x.ALLOWED_AMOUNT) else "n/a")
        m[1].metric("Medicare 2026", f"${x.MEDICARE_ALLOWED:,.2f}" if pd.notna(x.MEDICARE_ALLOWED) else "n/a")
        m[2].metric("% of Medicare", f"{x.PCT_OF_MEDICARE:.1f}%" if pd.notna(x.PCT_OF_MEDICARE) else "n/a")
        m[3].metric("Status", "Published" if x.IS_PUBLISHED else "Awaiting review")
        if x.LESSER_OF_BILLED:
            st.info("Lesser-of clause: payment is the lesser of billed charges or this allowed amount.")
        st.markdown(f"**{x.CPT_HCPCS} {x.DESCRIPTION}** · {x.METHOD} · effective {x.EFFECTIVE_START} → {x.EFFECTIVE_END}")
        st.code(x.CALCULATION, language=None)
        st.markdown(f"**Source:** `{x.SOURCE_FILE}` · {x.SECTION_REF} · page {x.PAGE_NUMBER} · term `{x.TERM_ID}` · AI confidence {x.CONFIDENCE:.2f}")
        st.markdown(f"> {x.SOURCE_QUOTE}")
        # GET_PRESIGNED_URL needs the path at compile time, so pass it as an escaped literal, not a bind
        path = str(x.SOURCE_FILE).replace("\\", "\\\\").replace("'", "''")
        url = q(f"SELECT GET_PRESIGNED_URL(@{DB}.RAW.CONTRACT_STAGE, '{path}', 3600) U").iloc[0].U
        st.link_button("Open source PDF", url)

    st.subheader("Rate history for this code")
    st.dataframe(q(f"""SELECT EFFECTIVE_START, EFFECTIVE_END, METHOD, RATE_VALUE, ALLOWED_AMOUNT, PCT_OF_MEDICARE,
                              SOURCE_CONTRACT_ID, SECTION_REF, REVIEW_STATUS
                       FROM {DB}.CORE.ALLOWABLE_V
                       WHERE ROOT_CONTRACT_ID = ? AND CPT_HCPCS = ? AND EQUAL_NULL(MODIFIER, NULLIF(?, '')) AND SETTING = ?
                       ORDER BY EFFECTIVE_START""", [contract, code, modifier, setting]),
                 use_container_width=True, hide_index=True)

    with st.expander("Download this contract's full fee schedule"):
        fs = q(f"""SELECT CPT_HCPCS, MODIFIER, DESCRIPTION, SETTING, EFFECTIVE_START, EFFECTIVE_END, METHOD,
                          ALLOWED_AMOUNT, MEDICARE_ALLOWED, PCT_OF_MEDICARE, REVIEW_STATUS
                   FROM {DB}.CORE.ALLOWABLE_V WHERE ROOT_CONTRACT_ID = ? AND PRICING_STATUS = 'PRICED'
                   ORDER BY CPT_HCPCS, MODIFIER, SETTING, EFFECTIVE_START""", [contract])
        st.write(f"{len(fs):,} rows")
        st.download_button("Download CSV", fs.to_csv(index=False), f"{contract}_fee_schedule.csv", "text/csv")

# ------------------------------------------------------------------ Compare Payers
with T_COMPARE:
    codes = st.text_input("Codes (comma separated)", "99202,99203,99204,99212,99213,99214,99215,36415,93000")
    cl = [c.strip().upper() for c in codes.split(",") if c.strip()]
    cmp_date = st.date_input("As of", pd.Timestamp.today(), key="cmp_date")
    if cl:
        ph = ",".join(["?"] * len(cl))
        cmp_df = q(f"""SELECT PAYER_NAME, LINE_OF_BUSINESS, CPT_HCPCS, ALLOWED_AMOUNT, MEDICARE_ALLOWED, PCT_OF_MEDICARE, METHOD
                       FROM {DB}.CORE.ALLOWABLE_V
                       WHERE CPT_HCPCS IN ({ph}) AND MODIFIER IS NULL AND SETTING = 'NON_FACILITY' AND IS_PUBLISHED
                         AND ? BETWEEN EFFECTIVE_START AND EFFECTIVE_END""", cl + [str(cmp_date)])
        piv = cmp_df.pivot_table(index="CPT_HCPCS", columns="PAYER_NAME", values="ALLOWED_AMOUNT")
        st.dataframe(piv.style.format("${:,.2f}").highlight_min(axis=1, color="#FDE2E1").highlight_max(axis=1, color="#DFF5E3"),
                     use_container_width=True)
        st.altair_chart(alt.Chart(cmp_df).mark_bar().encode(
            x=alt.X("CPT_HCPCS:N", title="Code"), xOffset="PAYER_NAME:N",
            y=alt.Y("PCT_OF_MEDICARE:Q", title="% of Medicare"), color="PAYER_NAME:N",
            tooltip=["PAYER_NAME", "CPT_HCPCS", "ALLOWED_AMOUNT", "PCT_OF_MEDICARE", "METHOD"]
        ) + alt.Chart(pd.DataFrame({"y": [100]})).mark_rule(strokeDash=[4, 4]).encode(y="y:Q"),
            use_container_width=True)
        below = cmp_df[cmp_df.PCT_OF_MEDICARE < 100]
        if not below.empty:
            st.warning(f"{len(below)} payer/code rates are below 100% of Medicare: " +
                       ", ".join(sorted(set(below.PAYER_NAME))))

# ------------------------------------------------------------------ Payment Policies
with T_POLICY:
    st.caption("Modifier and multiple-procedure rules per contract. A contract-stated percentage wins; when the contract is "
               "silent or says 'follow Medicare', the Medicare default applies (REF.MODIFIER_RULE).")
    pol = q(f"""SELECT PAYER_NAME, ADJUSTMENT, PCT, MEDICARE_DEFAULT_PCT, BASIS, SECTION_REF, SOURCE_QUOTE
                FROM {DB}.CORE.PAYMENT_POLICY ORDER BY ADJUSTMENT, PAYER_NAME""")
    piv = pol.pivot_table(index="ADJUSTMENT", columns="PAYER_NAME", values="PCT", aggfunc="max")
    piv["MEDICARE DEFAULT"] = pol.groupby("ADJUSTMENT").MEDICARE_DEFAULT_PCT.max()
    st.dataframe(piv.style.format("{:g}%"), use_container_width=True)
    off = pol[(pol.PCT != pol.MEDICARE_DEFAULT_PCT)]
    if not off.empty:
        st.warning("Contracts that deviate from Medicare policy: " +
                   "; ".join(f"{r.PAYER_NAME} {r.ADJUSTMENT} = {r.PCT:g}%" for r in off.itertuples()))
    st.dataframe(pol, use_container_width=True, hide_index=True)

    st.subheader("Reprice a claim")
    claims = q(f"""SELECT DISTINCT CLAIM_ID, PAYER_NAME, CLAIM_TYPE, DOS FROM {DB}.CORE.PAYMENT_VARIANCE
                   WHERE CLAIM_TYPE <> 'EM' ORDER BY PAYER_NAME, CLAIM_TYPE, DOS""")
    pick = st.selectbox("Procedure claim", claims.CLAIM_ID,
                        format_func=lambda c: " · ".join(str(v) for v in claims.set_index("CLAIM_ID").loc[c]))
    st.dataframe(q(f"SELECT * FROM TABLE({DB}.CORE.REPRICE_CLAIM(?)) ORDER BY LINE_NO", [pick]),
                 use_container_width=True, hide_index=True)

# ------------------------------------------------------------------ Underpayments
with T_UNDER:
    st.caption("Paid claim lines (835 remittance) compared to the contracted allowed amount, with the lesser-of rule applied. "
               "Sample remittances are synthetic (CORE.SAMPLE_REMITTANCE).")
    pv = q(f"""SELECT PAYER_NAME, ROOT_CONTRACT_ID, COUNT(*) LINES,
                      COUNT_IF(VARIANCE_STATUS IN ('UNDERPAID','DENIED_OR_ZERO_PAID')) FLAGGED_LINES,
                      SUM(IFF(VARIANCE > 0, VARIANCE, 0)) UNDERPAID_DOLLARS
               FROM {DB}.CORE.PAYMENT_VARIANCE GROUP BY ALL ORDER BY UNDERPAID_DOLLARS DESC""")
    c = st.columns(3)
    c[0].metric("Claim lines checked", f"{int(pv.LINES.sum()):,}")
    c[1].metric("Lines paid wrong", f"{int(pv.FLAGGED_LINES.sum()):,}")
    c[2].metric("Recovery opportunity", f"${pv.UNDERPAID_DOLLARS.sum():,.2f}")
    st.dataframe(pv.style.format({"UNDERPAID_DOLLARS": "${:,.2f}"}), use_container_width=True, hide_index=True)

    st.subheader("Root cause: which rule or document the payer got wrong")
    rc = q(f"""SELECT PAYER_NAME, RULE_APPLIED, SOURCE_CONTRACT_ID, VARIANCE_STATUS,
                      COUNT(*) LINES, SUM(VARIANCE) VARIANCE, MIN(DOS) FIRST_DOS,
                      LISTAGG(DISTINCT CPT_HCPCS, ', ') CODES, ANY_VALUE(CITE_SECTION) CITE_SECTION, ANY_VALUE(CITE_QUOTE) CONTRACT_LANGUAGE
               FROM {DB}.CORE.PAYMENT_VARIANCE WHERE VARIANCE_STATUS <> 'PAID_CORRECTLY'
               GROUP BY ALL HAVING SUM(VARIANCE) > 50 ORDER BY VARIANCE DESC""")
    st.dataframe(rc.style.format({"VARIANCE": "${:,.2f}"}), use_container_width=True, hide_index=True)
    st.info("Patterns to look for: variance concentrated on one amendment starting on its effective date means the payer "
            "never loaded it; variance on MULTIPLE_PROCEDURE or BILATERAL lines means the payer applies a different "
            "reduction than the contract. The contract language column is the appeal citation.")
    appeal = q(f"""SELECT CLAIM_ID, CLAIM_LINE_ID, PAYER_NAME, CPT_HCPCS, MODIFIERS, DOS, UNITS, RULE_APPLIED, ADJUSTMENT_NOTE,
                          PAID_ALLOWED_PER_UNIT, EXPECTED_PER_UNIT, VARIANCE, SOURCE_CONTRACT_ID, CITE_SECTION, CITE_QUOTE
                   FROM {DB}.CORE.PAYMENT_VARIANCE WHERE VARIANCE > 0 ORDER BY PAYER_NAME, DOS""")
    st.download_button("Download appeal worklist (CSV)", appeal.to_csv(index=False), "underpayment_appeals.csv", "text/csv")

# ------------------------------------------------------------------ Review Queue
with T_REVIEW:
    st.caption("Terms that failed automated validation (confidence, benchmark ratio, or cannot be priced to a fixed $). "
               "Rates from these terms are withheld from published allowables until reviewed.")
    rq = q(f"""SELECT TERM_ID, ROOT_CONTRACT_ID, FILE_NAME, SECTION_REF, SERVICE_DESCRIPTION,
                      ARRAY_TO_STRING(CODES, ', ') CODES, METHOD, RATE_VALUE, EFFECTIVE_START,
                      ARRAY_TO_STRING(ISSUES, '; ') ISSUES, SOURCE_QUOTE, PAGE_NUMBER, CONFIDENCE
               FROM {DB}.CORE.REVIEW_QUEUE ORDER BY ROOT_CONTRACT_ID, TERM_ID""")
    if rq.empty:
        st.success("Nothing waiting for review.")
    for _, t in rq.iterrows():
        with st.container(border=True):
            a, b = st.columns([3, 2])
            a.markdown(f"**{t.TERM_ID}** · {t.SERVICE_DESCRIPTION}  \n`{t.METHOD}` = **{t.RATE_VALUE:g}** · codes: {t.CODES or 'n/a'} · from {t.EFFECTIVE_START}")
            a.error(t.ISSUES)
            a.markdown(f"> {t.SOURCE_QUOTE}  \n_{t.FILE_NAME}, {t.SECTION_REF}, page {t.PAGE_NUMBER}_")
            with b.form(f"f_{t.TERM_ID}"):
                decision = st.radio("Decision", ["APPROVED", "CORRECTED", "REJECTED"], horizontal=True)
                corrected = st.number_input("Corrected value (if CORRECTED)", value=float(t.RATE_VALUE), step=1.0)
                notes = st.text_input("Notes", "")
                if st.form_submit_button("Submit"):
                    session.sql(f"""INSERT INTO {DB}.CORE.TERM_REVIEW (TERM_ID, DECISION, CORRECTED_RATE_VALUE, REVIEWER, NOTES)
                                    SELECT ?, ?, ?, CURRENT_USER(), ?""",
                                params=[t.TERM_ID, decision, corrected if decision == "CORRECTED" else None, notes]).collect()
                    session.sql(f"CALL {DB}.CORE.BUILD_ALLOWABLES()").collect()
                    st.success("Saved and allowables rebuilt.")
                    st.rerun()
    st.subheader("Review history")
    st.dataframe(q(f"SELECT * FROM {DB}.CORE.TERM_REVIEW ORDER BY REVIEWED_AT DESC"), use_container_width=True, hide_index=True)

# ------------------------------------------------------------------ Medicare What-If
with T_WHATIF:
    st.caption("Contracts that pay a percent of the *current* Medicare schedule reprice automatically when CMS changes the "
               "conversion factor. Fixed conversion factor and flat-fee terms do not move.")
    chg = st.slider("Change in Medicare conversion factor", -10.0, 10.0, -2.5, 0.5, format="%.1f%%")
    wf = q(f"""SELECT PAYER_NAME, LINE_OF_BUSINESS, METHOD, SUM(EXPECTED_REVENUE) REV
               FROM {DB}.CORE.EXPECTED_REVENUE GROUP BY ALL""")
    wf["IMPACT"] = wf.apply(lambda r: r.REV * chg / 100 if r.METHOD == "PCT_MEDICARE" else 0.0, axis=1)
    summ = wf.groupby(["PAYER_NAME", "LINE_OF_BUSINESS"], as_index=False).agg(REVENUE=("REV", "sum"), IMPACT=("IMPACT", "sum"))
    summ["IMPACT_PCT"] = (summ.IMPACT / summ.REVENUE * 100).round(2)
    c = st.columns(2)
    c[0].metric("Total expected revenue", f"${summ.REVENUE.sum():,.0f}")
    c[1].metric("Revenue impact", f"${summ.IMPACT.sum():,.0f}", f"{summ.IMPACT.sum() / summ.REVENUE.sum() * 100:.2f}%")
    st.dataframe(summ.style.format({"REVENUE": "${:,.0f}", "IMPACT": "${:,.0f}", "IMPACT_PCT": "{:.2f}%"}),
                 use_container_width=True, hide_index=True)
    st.altair_chart(alt.Chart(wf).mark_bar().encode(
        x=alt.X("sum(REV):Q", title="Expected annual revenue"), y=alt.Y("PAYER_NAME:N", title=None),
        color=alt.Color("METHOD:N", title="Rate method")), use_container_width=True)
    exp = q(f"SELECT * FROM {DB}.CORE.CF_EXPOSURE ORDER BY PCT_ROWS_TIED_TO_MEDICARE DESC")
    st.dataframe(exp, use_container_width=True, hide_index=True)

# ------------------------------------------------------------------ Contract Documents
with T_DOCS:
    docs = q(f"""SELECT c.CONTRACT_ID, c.DOCUMENT_TYPE, c.ROOT_CONTRACT_ID, c.FILE_NAME, p.PAGE_COUNT, p.PARSED_AT,
                        c.EXTRACTION_MODEL, c.SIGNED_BY_PAYER, c.SIGNED_BY_PROVIDER
                 FROM {DB}.CORE.CONTRACT_V c JOIN {DB}.RAW.PARSED_DOCUMENT p ON p.FILE_NAME = c.FILE_NAME
                 ORDER BY c.ROOT_CONTRACT_ID, c.DOCUMENT_TYPE DESC""")
    st.dataframe(docs, use_container_width=True, hide_index=True)
    f = st.selectbox("Document", docs.FILE_NAME)
    left, right = st.columns(2)
    with left:
        st.subheader("Parsed text (AI_PARSE_DOCUMENT)")
        st.markdown(q(f"SELECT FULL_TEXT FROM {DB}.RAW.PARSED_DOCUMENT WHERE FILE_NAME = ?", [f]).iloc[0].FULL_TEXT)
    with right:
        st.subheader("Extracted rate terms (AI_COMPLETE)")
        st.dataframe(q(f"""SELECT TERM_ID, SECTION_REF, CODE_SCOPE, ARRAY_TO_STRING(CODES, ', ') CODES, METHOD, RATE_VALUE,
                                  SETTING, EFFECTIVE_START, EFFECTIVE_END, CONFIDENCE, REVIEW_STATUS
                           FROM {DB}.CORE.TERM_VALIDATION WHERE FILE_NAME = ? ORDER BY TERM_ID""", [f]),
                     use_container_width=True, hide_index=True)
        st.subheader("Contract header")
        st.json(q(f"SELECT OBJECT_CONSTRUCT(*) H FROM {DB}.CORE.CONTRACT WHERE FILE_NAME = ?", [f]).iloc[0].H)

# ------------------------------------------------------------------ AI Accuracy
with T_EVAL:
    st.caption("Extraction scored against a hand-written gold answer key (EVAL.GOLD_TERM). One fact = contract x method x "
               "code x modifier x setting x effective date, with its value. Includes a scanned fax and a two-column redline.")
    sc = q(f"SELECT * FROM {DB}.EVAL.SCORECARD")
    tot = sc[sc.DOC_KIND.isna()].iloc[0] if sc.DOC_KIND.isna().any() else None
    if tot is not None:
        c = st.columns(4)
        c[0].metric("Gold facts", int(tot.GOLD_FACTS))
        c[1].metric("Recall (exact)", f"{tot.RECALL_PCT:.1f}%")
        c[2].metric("Precision", f"{tot.PRECISION_PCT:.1f}%")
        c[3].metric("Wrong values", int(tot.WRONG_VALUE))
    st.dataframe(sc.fillna({"DOC_KIND": "ALL"}), use_container_width=True, hide_index=True)
    st.subheader("By document")
    st.dataframe(q(f"SELECT * FROM {DB}.EVAL.SCORECARD_BY_DOCUMENT"), use_container_width=True, hide_index=True)
    st.subheader("Every miss, wrong value or extra fact")
    st.dataframe(q(f"""SELECT FILE_NAME, METHOD, CODE, SETTING, EFFECTIVE_START, GOLD_VALUE, EXTRACTED_VALUE, OUTCOME
                       FROM {DB}.EVAL.FACT_COMPARE WHERE OUTCOME <> 'EXACT' ORDER BY FILE_NAME, CODE"""),
                 use_container_width=True, hide_index=True)
    st.subheader("Did the controls catch them?")
    st.caption("Wrong or extra values should land in the Review Queue so they are never published unreviewed.")
    st.dataframe(q(f"SELECT * FROM {DB}.EVAL.CONTROL_COVERAGE"), use_container_width=True, hide_index=True)

# ------------------------------------------------------------------ Ask the Agent
with T_AGENT:
    st.caption("Cortex Agent PAYER_CONTRACT_AGENT: Cortex Analyst over the contract database + Cortex Search over contract language.")
    samples = ["What is the allowed amount for 99214 for each payer today?",
               "How much has each payer underpaid us, and what rule did they get wrong?",
               "Compare multiple-procedure and bilateral rules across contracts.",
               "What does the Zephyrine contract say about the conversion factor?",
               "Which rate terms are waiting for review and why?",
               "What is the timely filing limit for each contract?"]
    pick = st.selectbox("Sample questions", [""] + samples)
    question = st.text_area("Question", pick)
    if st.button("Ask", type="primary") and question.strip():
        body = json.dumps({"messages": [{"role": "user", "content": [{"type": "text", "text": question}]}]})
        with st.spinner("Agent is working..."):
            raw = session.sql("SELECT SNOWFLAKE.CORTEX.DATA_AGENT_RUN(?, ?, TRUE) R",
                              params=[f"{DB}.APP.PAYER_CONTRACT_AGENT", body]).collect()[0].R
        resp = json.loads(raw)
        for item in resp.get("content", []):
            if item.get("type") == "text":
                st.markdown(item["text"])
            elif item.get("type") == "tool_use":
                st.caption(f"tool: {item['tool_use'].get('name')}")
            elif item.get("type") == "tool_result":
                for c in item["tool_result"].get("content", []):
                    j = c.get("json") or {}
                    if j.get("sql"):
                        with st.expander("SQL generated by Cortex Analyst"):
                            st.code(j["sql"], language="sql")
