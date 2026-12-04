# Payer Contract Intelligence on Snowflake

Parse healthcare payer contracts with **Cortex AI**, turn them into a governed **payer contract database**, and compute the **discrete allowed amount** for every contract × CPT/HCPCS code × modifier × setting × date of service. Claims are then **repriced line by line**, applying each contract's modifier and multiple-procedure rules, to find underpayments. Every dollar traces back to the contract clause and page it came from.

> **All payers, providers, contracts, claims and payments in this repository are fictional.** See [Disclaimer](#disclaimer).

## Architecture

![architecture](architecture/architecture-overview.png)

## Workflow

How a contract moves through the system: land → read with Cortex AI → price → trust → serve.

![workflow](blog/images/02-workflow.png)

> Interactive walkthrough: `cd architecture && python3 -m http.server 8791`, then open http://localhost:8791/architecture-flow.html (→ / Space to step through, click the "why it matters" pills). Landscape PDF: [architecture/payer-contract-architecture.pdf](architecture/payer-contract-architecture.pdf).

---

## The business problem

Provider groups and health plans hold hundreds of payer agreements as PDFs. The rates that matter are buried in exhibits, amendments, faxed rate notices and redlines, written as:

- **Percent of current Medicare**, e.g. "lesser of billed charges or 125% of the current Medicare RBRVS for the Manhattan locality"
- **Fixed conversion factors**: RVU × GPCI × $41.50
- **Flat fee tables**, with separate facility and non-facility columns
- **Escalators and mid-year amendments** that override earlier terms for specific codes and dates
- **Payment policies**: multiple-procedure reductions (100/50/50 vs 100/50/25), bilateral (150%), assistant surgeon (16%), co-surgeon (62.5%)

Without discrete allowed amounts and these rules, nobody can answer *"what should Acmecare have paid on this three-procedure claim?"*. That blocks underpayment recovery, negotiation prep, patient estimates and the analysis of what a CMS conversion-factor cut costs you.

**Who uses it:** managed care contracting, revenue integrity / revenue cycle, and finance teams at provider groups and health systems. Payers use the same pattern for network contract configuration audits.

## What this demo shows

| Persona | Question | Where |
|---|---|---|
| Contract analyst | What does each contract pay for 99213, and why? | App › Rate Lookup (calculation + verbatim clause + source PDF) |
| Contracting / negotiation | Where are we below Medicare? Who pays best? | App › Compare Payers |
| Revenue integrity | How should this multi-procedure claim be paid? Who deviates from Medicare policy? | App › Payment Policies (claim repricer) |
| Revenue integrity | Which payers underpaid us, and which rule or amendment did they miss? | App › Underpayments (appeal worklist CSV) |
| Finance | What does a −2.5% Medicare CF change do to revenue? | App › Medicare What-If |
| Data steward / compliance | Can we trust the AI? | App › AI Accuracy, Review Queue, Contract Documents |
| Anyone | Plain-English Q&A with the number and the clause | **Snowflake CoWork** or App › Ask the Agent |
| Claims / PM systems | Programmatic lookup | `CORE.GET_ALLOWABLE(contract, cpt, modifier, setting, dos)`, `CORE.REPRICE_CLAIM(claim_id)` |

## Results (clean build in the demo account, ~4 min)

- **7 documents** (4 agreements, 3 amendments, including a **skewed, noisy scanned fax** and a **two-column redline**) → **72 rate terms** → **84,082 discrete allowables** priced against CMS RVU26D (Oct 2026)
- **Extraction accuracy vs a hand-written gold answer key** (`EVAL.SCORECARD`):

  | Document kind | Gold facts | Exact | Wrong value | Missed | Recall | Precision |
  |---|---|---|---|---|---|---|
  | Clean digital PDFs | 100 | 100 | 0 | 0 | 100% | 98.0% |
  | Two-column redline | 6 | 6 | 0 | 0 | 100% | 100% |
  | Scanned fax (image-only) | 4 | 4 | 0 | 0 | 100% | 100% |
  | **All** | **110** | **110** | **0** | **0** | **100%** | **98.2%** |

  Contract headers: 7/7 correct (id, parent, line of business, effective date, locality, lesser-of). The 2 extra facts are an arguable "follows Medicare payment policy" term on one contract; it doesn't change any price because that contract's stated percentages take precedence.
- **Controls:** a redline loses its strikethrough formatting when parsed (`$66.75 $72.00` comes back with no marker of which amount was deleted), so every redline-sourced fee goes to review automatically. The planted **$1,850 99215** in the live-demo rate letter is flagged and held back.
- **Claim repricing:** 2,431 synthetic claims and 2,575 priced lines. **$10.8K** underpaid across 5 planted payer errors, each found with the contract citation:

  | Payer error (planted) | Rule | Variance |
  |---|---|---|
  | Acmecare never loaded Amendment 1 (E&M 135%, G2211) | BASE_RATE | $8,162 |
  | Quillon never loaded the faxed rate notice (99497/99498 at 115%) | BASE_RATE | $978 |
  | Quillon pays bilateral (-50) at 100% instead of 150% | BILATERAL | $399 |
  | Acmecare pays 3rd+ procedures at 25%; the contract says 50% | MULTIPLE_PROCEDURE | $296 |
  | Random ~3% adjudication noise | various | remainder |

  Zephyrine legitimately pays 100/50/25 per its contract, and the repricer correctly flags nothing there.
- New PDF → priced and in the review queue in **about 35 s** of pipeline time (the task polls every minute).

Spot-check against Medicare: 99213 non-facility Manhattan = (1.30×1.064 + 1.46×1.162 + 0.09×1.586) × $33.4009 = **$107.63**. Acmecare at 135% = **$145.31**.

---

## Architecture

```
Contract PDFs ──► @RAW.CONTRACT_STAGE (directory, SSE)
                    │  stream + task (1 min)
                    ▼
               AI_PARSE_DOCUMENT (LAYOUT, OCR for scans) ──► RAW.PARSED_DOCUMENT ──► CORE.CONTRACT_CHUNK (DT) ──► Cortex Search
                    ▼
               AI_COMPLETE + JSON schema (versioned prompt) ──► RAW.EXTRACTION
                    ▼
               CORE.CONTRACT / CORE.RATE_TERM  (quote, page, confidence)   ──► EVAL.* (gold key, scorecard)
                    ▼                          ▲ CORE.TERM_REVIEW (approve / correct / reject)
CMS RVU26D ──► REF.PFS_RVU (+ modifier indicators) / PFS_GPCI / MODIFIER_RULE
                    ▼
               CORE.BUILD_ALLOWABLES()  (precedence + date segments + pricing) ──► CORE.ALLOWABLE_V
               CORE.PAYMENT_POLICY      (contract % or Medicare default)
                    ▼
               CORE.CLAIM_REPRICE ──► CORE.PAYMENT_VARIANCE  (vs 835 remittance)
                    ▼
   APP.PAYER_CONTRACTS_SV (semantic view) ─► APP.PAYER_CONTRACT_AGENT ◄─ APP.CONTRACT_CLAUSE_SEARCH
                    ▼
   Snowflake CoWork  ·  APP.PAYER_CONTRACT_APP (Streamlit)  ·  GET_ALLOWABLE / REPRICE_CLAIM  ·  CSV export
```

### Snowflake objects (`PAYER_CONTRACTS_DEMO`)

| Schema | Object | Purpose |
|---|---|---|
| RAW | `CONTRACT_STAGE`, `CMS_STAGE`, `CONTRACT_STAGE_STREAM` | Encrypted stages, new-file detection |
| RAW | `PARSED_DOCUMENT`, `EXTRACTION`, `EXTRACTION_PROMPT` | Parse output, raw AI JSON, versioned prompt |
| REF | `PFS_RVU`, `PFS_GPCI`, `PFS_CONVERSION_FACTOR`, `MEDICARE_ALLOWABLE` | CMS 2026 Physician Fee Schedule, incl. multiple-procedure / bilateral / assistant / co-surgeon indicators |
| REF | `MODIFIER_RULE` | Medicare default payment-policy percentages |
| CORE | `CONTRACT`, `CONTRACT_V`, `AGREEMENT` | Contract headers (base + amendments) |
| CORE | `RATE_TERM`, `RATE_TERM_EFFECTIVE`, `TERM_VALIDATION`, `REVIEW_QUEUE`, `TERM_REVIEW` | Extracted terms, validation, human review |
| CORE | `ALLOWABLE`, `ALLOWABLE_V`, `GET_ALLOWABLE()` | Discrete allowed amounts + point lookup |
| CORE | `PAYMENT_POLICY` | Per-contract modifier rules, with basis (contract / follows Medicare / contract silent) and citation |
| CORE | `SAMPLE_CLAIM_LINE`, `CLAIM_REPRICE`, `REPRICE_CLAIM()` | Claim-level repricing |
| CORE | `SAMPLE_REMITTANCE`, `PAYMENT_VARIANCE` | 835 vs contract underpayment detection, with root-cause rule and appeal citation |
| CORE | `CF_EXPOSURE`, `EXPECTED_REVENUE`, `SAMPLE_UTILIZATION` | Medicare sensitivity and $ impact |
| CORE | `RUN_PIPELINE` (+ parse / extract / load / build procs), `CONTRACT_PIPELINE_TASK`, `PIPELINE_RUN_LOG` | Automation + run audit |
| CORE | `CONTRACT_CHUNK` (dynamic table) | Contract text chunks for search |
| EVAL | `GOLD_TERM`, `GOLD_HEADER`, `FACT_COMPARE`, `SCORECARD`, `SCORECARD_BY_DOCUMENT`, `HEADER_COMPARE`, `CONTROL_COVERAGE` | Extraction accuracy evaluation |
| APP | `PAYER_CONTRACTS_SV` | Semantic view (agreements, terms, allowables, policies, payments) |
| APP | `CONTRACT_CLAUSE_SEARCH` | Cortex Search over contract language (PDF citations in CoWork) |
| APP | `PAYER_CONTRACT_AGENT` | Cortex Agent "Payer Contract Analyst" (Analyst + Search), registered in CoWork |
| APP | `PAYER_CONTRACT_APP` | Streamlit in Snowflake workbench |

### Pricing rules (`CORE.BUILD_ALLOWABLES`)

1. **Expand** each term to the codes it covers (`ALL_PFS` = every payable code in RVU26D, or the listed codes) and settings.
2. **Segment** by effective dates. For each segment, pick the controlling term: **amendment > base**, **specific code > general rule**, **latest start**.
3. **Price**:
   - `PCT_MEDICARE`: rate% × (wRVU×wGPCI + peRVU×peGPCI + mpRVU×mpGPCI) × CMS CF
   - `FIXED_CF`: geo-adjusted RVU × contract CF
   - `FLAT_FEE`: the fee
   - `PCT_BILLED` / `PCT_STATE_MEDICAID`: stored as rules and **flagged, never guessed**
4. **Lesser-of** contracts: the allowable is a ceiling, and the underpayment check applies `LEAST(expected, billed)`.
5. **Publish** only terms that are `AUTO_APPROVED`, `APPROVED` or `CORRECTED`.

### Claim repricing rules (`CORE.CLAIM_REPRICE`)

1. **Policy per contract** (`CORE.PAYMENT_POLICY`): a contract-stated percentage wins (amendment > base). Otherwise the Medicare default from `REF.MODIFIER_RULE` applies, labeled `CONTRACT_SAYS_FOLLOW_MEDICARE` or `MEDICARE_DEFAULT (contract silent)`.
2. **Eligibility from CMS indicators:** a multiple-procedure reduction applies when `MULT_PROC_IND` is 2 or 3. Bilateral applies at 150% when `BILAT_SURG_IND` = 1. An assistant surgeon is not payable when `ASST_SURG_IND` = 1. Co-surgeon requires `CO_SURG_IND` 1 or 2. `-26`/`TC` lines price from the component RVUs.
3. **Ranking:** eligible lines within a claim are ranked by allowed amount (after the bilateral adjustment). Rank 1 is paid at 100%, rank 2 at the second-procedure %, and rank 3+ at the third-plus %.
4. Every line carries an `ADJUSTMENT_NOTE` (e.g. `base $95.19 x multiple procedure #3 at 50%`) and a `CITE_SECTION` / `CITE_QUOTE` for the appeal.

### Security model

| Role | Created by | Can do |
|---|---|---|
| `PAYER_DEMO_ROLE` | `sql/00_admin_setup.sql` | Owns the database and runs the whole build: CREATE DATABASE, EXECUTE TASK, `SNOWFLAKE.CORTEX_USER`, USAGE on the warehouse. No ACCOUNTADMIN needed after step 00. |
| `PAYER_ANALYST_ROLE` | `sql/12_cowork.sql` | Read-only business persona: SELECT on data, USAGE on the agent, search, semantic view and app, READ on the contract stage (for PDF citations), and INSERT on `TERM_REVIEW` only. |

Only two steps need an admin: `00_admin_setup.sql` (role and grants) and `12_cowork.sql` (adding the agent to the account's CoWork object needs MODIFY on it).

---

## Setup

Prereqs:
- Snowflake CLI (`snow`) with a connection to your account (here `demo`). The user must be able to run `00` and `12` as ACCOUNTADMIN.
- A warehouse `DEMOXS`. To use another, change it in `00_admin_setup.sql`, `12_cowork.sql` and the agent spec.
- Cortex AI access to `claude-sonnet-4-6`.
- Python 3.

```bash
SNOW_CONN=demo bash scripts/deploy_all.sh
```

This script:
- Downloads the CMS RVU26D zip and generates the fictional contract PDFs, including the scanned fax and the redline.
- Creates the role, then builds every object as `PAYER_DEMO_ROLE` (`sql/01` … `sql/10`).
- Runs the first pipeline pass and resumes the task.
- Deploys the Streamlit app, registers the agent in CoWork, and prints the accuracy scorecard.

Files in `sql/` are numbered and can be run individually:

```bash
snow sql -c demo --role PAYER_DEMO_ROLE --enable-templating NONE -f sql/09_search_and_agent.sql
```

> Use `--enable-templating NONE` for files containing `&` (the CLI treats `&{...}` as a template).

- Verify the demo scenarios: `snow sql -c demo --role PAYER_DEMO_ROLE --enable-templating NONE -f sql/11_demo_verification.sql`
- Smoke-test the agent: `snow sql -c demo --role PAYER_DEMO_ROLE --enable-templating NONE --format json -f sql/test_agent.sql > /tmp/a.json && python3 scripts/print_agent_response.py /tmp/a.json`
- Teardown (database, roles, CoWork registration): `snow sql -c demo -f sql/98_teardown.sql`

---

## Show it in Snowflake CoWork

The agent is added to the account's CoWork object (`SNOWFLAKE_INTELLIGENCE_OBJECT_DEFAULT`) by `sql/12_cowork.sql`, so business users never need Snowsight or SQL.

1. Open **Snowflake CoWork** (ai.snowflake.com, or **AI & ML › CoWork** in Snowsight) and sign in to the demo account.
2. In the role/warehouse picker choose **`PAYER_ANALYST_ROLE`** (the business persona) or `PAYER_DEMO_ROLE`, with warehouse **`DEMOXS`**.
3. Select the agent **Payer Contract Analyst**.
4. Ask, in order:
   1. *"What is the allowed amount for 99214 for each payer today?"* → a table by payer with percent of Medicare.
   2. *"How did Acmecare's 99213 rate change after Amendment 1? Quote the amendment."* → $134.54 → $145.31 from 7/1/2026, with the math and the clause. **Click the citation** to open the amendment PDF in CoWork's document viewer.
   3. *"How much has each payer underpaid us, and what rule did they get wrong?"* → Acmecare's missing amendment and its 25% third-procedure reduction, plus Quillon's bilateral at 100% and its unloaded fax, each with the contract section.
   4. *"Compare multiple-procedure and bilateral rules across contracts."* → Zephyrine 100/50/25 vs the others at 100/50/50, and which contracts are silent (Medicare default applies).
   5. *"Which rate terms are waiting for review and why?"* → redline fees, percent-of-billed terms and (after the live upload) the $1,850 99215.
5. Optional: ask for a chart ("chart underpayments by payer and rule"), or save the answer as an artifact and share it.

Switching to `PAYER_ANALYST_ROLE` shows that the same agent respects Snowflake RBAC: the analyst can read and review, but can't change the pipeline.

---

## Demo script (about 15 min)

1. **Set the scene (Overview tab).** Four payers, three lines of business, rates written four different ways, plus a fax and a redline. "Your team re-keys this into the claims system today."
2. **Rate Lookup:** Acmecare, 99213, non-facility, 9/15/2026 → **$145.31**. Show the calculation, the lesser-of note and the verbatim amendment clause, then **Open source PDF**. Change the date to 3/15 → $134.54 (before the amendment).
3. **Compare Payers:** E&M codes side by side as % of Medicare. Orrindale Medicaid is ~71% of Medicare; Acmecare is 135%.
4. **Payment Policies:** the pivot shows Zephyrine's 25% third-procedure tier vs everyone else's 50%. **Reprice a claim:** pick an Acmecare `KNEE_INJ_BIOPSY_LESION` claim. 11102 ranks first at 100%, 20610 at 50%, and 17000 at 50%, but the payer paid 25%.
5. **AI Accuracy:** 110/110 gold facts exact, including the scanned fax and the redline. "Measured, not asserted."
6. **Live upload:** `bash scripts/upload_contract.sh contracts/ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf`. About a minute later the pipeline run appears on Overview.
7. **Review Queue:** the rate letter's 99215 at **$1,850** is flagged (≈1,100% of Medicare) and not published. Choose **CORRECTED → 185** and submit, and it's published from 9/1/2026. Also approve the three redline fees. Until then, Orrindale's 99213 for November returns nothing, because unreviewed rates are never published.
8. **Underpayments:** ~$10.8K, with the root cause by rule: a missing amendment, a missing fax, bilateral at 100%, and the wrong multiple-procedure tier. Download the appeal worklist with the contract language.
9. **Medicare What-If:** slide to −2.5%. Acmecare and Quillon move (they're pegged to *current* Medicare); Zephyrine (fixed CF) and Orrindale (flat fees) don't.
10. **CoWork:** switch to CoWork and ask questions 3 and 4 from the section above, then click a citation to open the PDF.
11. **Close:** everything ran in Snowflake: AI parsing (OCR included), extraction, pricing, repricing, search, the agent and the app. Contracts never left the account.

Reset before the next run: `snow sql -c demo --role PAYER_DEMO_ROLE -f sql/99_demo_reset.sql` (removes the rate letter and review decisions).

---

## Honest caveats (say these up front)

- **Fictional contracts.** Real commercial payer contracts are confidential. The eight PDFs in `contracts/` are invented but model real structures. In a POC, run the customer's own contracts through the same pipeline and extend `EVAL.GOLD_TERM` with a hand-keyed sample of them.
- **Physician fee schedule only.** Hospital terms (OPPS/APC, IPPS/MS-DRG, per diems, case rates, stop-loss) need their own CMS reference files and pricing logic. That's a natural phase 2.
- **Payment policy coverage:** multiple procedure, bilateral, assistant surgeon, co-surgeon, and PC/TC splits. Not modeled: team surgery (66), MPPR for imaging and therapy families, NCCI edits, global-period bundling, and units/MUE limits.
- **Not every term becomes one dollar figure.** Percent-of-billed-charges and state Medicaid schedule terms are kept as rules and flagged. Lesser-of amounts are ceilings.
- **The CMS 2025 RVU file was not loaded.** Contracts tied to a *fixed prior-year* Medicare schedule would need that year's files (`REF.PFS_CONVERSION_FACTOR` already has the 2025 CF).
- **Claims, remittances and utilization are synthetic.** Replace them with real 837/835 data in a POC.
- **AI extraction needs controls.** Structured output occasionally returns NULL, in which case the pipeline falls back to an unstructured call and records it in `EXTRACTION_MODEL`. Redlines lose strikethrough formatting, so those terms always go to review. A 7-document gold set demonstrates the method; it isn't a statistical accuracy claim.

## Disclaimer

- **Fictional data.** All payer, provider, person, address, TIN, NPI, contract, claim and payment data in this repository is invented for demonstration. Any resemblance to real organizations is coincidental. TINs (`00-…`) and NPIs (`000…`) are deliberately invalid.
- **Not legal, billing, coding or reimbursement advice.** The pricing and repricing logic is a simplified illustration of common contract and Medicare payment-policy patterns. Validate any production use with your contracting, coding and compliance teams.
- **CPT®** codes and descriptions are copyright the American Medical Association. CMS Physician Fee Schedule files are public-domain U.S. government works; this repository downloads them from cms.gov at build time and doesn't redistribute them.
- This is a sample, not a supported Snowflake product. It's provided under the [Apache 2.0 license](LICENSE), "as is", without warranty.

## Reference data sources

- CMS PFS Relative Value Files, [RVU26D (Oct 2026)](https://www.cms.gov/medicare/payment/fee-schedules/physician/pfs-relative-value-files/rvu26d): PPRRVU (non-QP, including payment-policy indicators), GPCI 2026, locality file
- 2026 conversion factors: $33.4009 (non-QP), $33.5675 (QP)
- Optional Marketplace benchmarks: [Payerset price transparency](https://app.snowflake.com/marketplace/listing/GZTSZUEI468), [PayerPrice E&M rates](https://app.snowflake.com/marketplace/listing/GZTSZ7R2REIVF), [CMS Data Feeds](https://app.snowflake.com/marketplace/listing/GZT1Z125KDH)

## Repository layout

```
payer-contracts-demo/
├── README.md
├── LICENSE                    Apache 2.0
├── architecture/              interactive diagram (architecture-flow.html) + PDF/PNG export
├── contracts/                 fictional contract PDFs (generated; includes scanned fax + redline)
├── scripts/
│   ├── deploy_all.sh          end-to-end build
│   ├── upload_contract.sh     live-demo upload
│   ├── generate_contracts.py  fictional contract generator
│   └── print_agent_response.py
├── sql/
│   ├── 00_admin_setup.sql     admin: least-privilege role
│   ├── 01_setup.sql … 09_search_and_agent.sql   build, in order
│   ├── 10_accuracy_eval.sql   gold answer key + scorecard
│   ├── 11_demo_verification.sql
│   ├── 12_cowork.sql          admin: CoWork registration + analyst role
│   ├── test_agent.sql
│   ├── 98_teardown.sql
│   └── 99_demo_reset.sql
└── streamlit/                 Streamlit in Snowflake app (snowflake.yml, environment.yml)
```
