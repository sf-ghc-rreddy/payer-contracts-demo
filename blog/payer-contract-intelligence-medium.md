# The Contract Says $145.31. They Paid $134.54. Building a Payer Contract Database with Snowflake Cortex AI

## How I turned a pile of payer contract PDFs (including a crooked fax and a redline) into discrete allowed amounts, a claim repricer and an agent you can ask in plain English.

<!-- MEDIUM: cover image -> images/01-architecture.png -->

In my previous articles I spent a lot of time on the plumbing of healthcare data. We built a custom HL7 parser for Openflow so that pipe-delimited clinical messages could land in Snowflake as clean, queryable JSON. That work was about getting data *in*.

This one is about a different kind of healthcare data. It never arrives as a message or a feed. It arrives as a PDF, usually as an attachment to an email someone forwarded three times: **the payer contract**.

Every provider group and health system runs on these documents, and almost none of them can answer a simple question about one without opening the PDF: *what should this payer pay us for this code on this date?*

So I built something to answer it. Everything runs inside Snowflake: parsing, extraction, pricing, claim repricing, search, the agent and the app. The code is on GitHub (link at the end) and deploys into an empty account with one script in about four minutes.

---

## The business problem nobody puts on a slide

A mid-size medical group might have 40 to 200 active payer agreements. Each one has a base agreement, a rate exhibit and a growing stack of amendments. Rates in those exhibits get written in at least four different ways:

- **Percent of Medicare**: "the lesser of billed charges or 125% of the *current* Medicare Physician Fee Schedule for the Manhattan locality"
- **Fixed conversion factor**: RVUs × geographic adjustment × $41.50, frozen for three years
- **Flat fee tables**, often with separate facility and non-facility columns
- **Amendments and rate letters** that override specific codes from a specific date

Then come the payment policies, which rarely get attention until money goes missing. If a surgeon does three procedures in one session, the first is paid at 100%. The second and third get reduced, and the size of that reduction depends on the contract. One payer pays 100/50/50, another pays 100/50/25. Bilateral procedures, assistant surgeons and co-surgeons each have their own percentage.

The practical result: the contracted rate lives in a PDF, while the expected payment lives in someone's spreadsheet, if anywhere. When a payer quietly fails to load an amendment, nobody notices until a revenue integrity analyst stumbles onto it months later.

Several groups care about fixing this:

| Who | What they need |
|---|---|
| **Revenue integrity / RCM** | Know what each claim *should* have paid, find underpayments, and build appeals with the clause attached |
| **Managed care contracting** | Compare payers code by code as % of Medicare before a renegotiation |
| **Finance** | Model what a CMS conversion-factor change does to revenue |
| **Compliance / data stewards** | Trust that the numbers came from the contract, with lineage to the page |

Health plans have the mirror-image problem: auditing that their claims system was configured the way the contract was written.

---

## What I wanted to prove

I set myself a simple bar. A business user should be able to ask:

> *"How did Acmecare's 99213 rate change after Amendment 1? Quote the amendment."*

and get back the exact dollars, the math, and the clause, with a link that opens the PDF. A revenue integrity analyst should then be able to ask:

> *"How much has each payer underpaid us, and what rule did they get wrong?"*

and get an answer that would hold up in an appeal.

> **A note on data:** real payer contracts are confidential, so every contract in this project is fictional. The four payers (Acmecare, Zephyrine, Quillon and Orrindale), their providers, the TINs, NPIs, claims and payments are all invented. The rate *structures* are modeled on real patterns, and the Medicare reference data is the real CMS file.

---

## The architecture

<!-- MEDIUM: image -> images/01-architecture.png -->
*Figure 1. End-to-end architecture. Everything inside the blue boundary runs in one Snowflake account.*

And here is the same thing as a workflow, in the order a document actually moves through it:

<!-- MEDIUM: image -> images/02-workflow.png -->
*Figure 2. Contract lifecycle: land → read with Cortex AI → price → trust → serve.*

The design rests on one decision: **AI reads, SQL calculates.**

The LLM's only job is to read a contract and write down what it says, as structured JSON, with a verbatim quote and page number for each term. It never computes a dollar amount. All pricing happens in deterministic SQL against the CMS fee schedule, so every number can be recomputed and explained.

Let me walk through each stage.

---

## Step 1: Land the PDFs

Contracts drop into an internal stage with a directory table. A stream on the stage notices new files, and a task runs every minute. The task checks `SYSTEM$STREAM_HAS_DATA` first, so it costs nothing when nothing changed.

For the live demo I hold back one rate letter. I upload it mid-presentation, and about a minute later it's been parsed, extracted, priced and dropped into the review queue.

## Step 2: Read the contract with Cortex AI

This is two calls.

**`AI_PARSE_DOCUMENT`** in `LAYOUT` mode turns each PDF into markdown, keeping tables intact and splitting by page so we can cite page numbers later:

```sql
AI_PARSE_DOCUMENT(
  TO_FILE('@RAW.CONTRACT_STAGE', d.RELATIVE_PATH),
  {'mode': 'LAYOUT', 'page_split': TRUE}
)
```

**`AI_COMPLETE`** with a JSON schema then extracts the contract header and every rate term. The prompt lives in a versioned table, not in code. That matters, because you'll tune it, and you want to know which prompt version produced which terms.

```sql
AI_COMPLETE(
  model => 'claude-sonnet-4-6',
  prompt => CONCAT(prompt_text, '\n\nDOCUMENT FILE: ', file_name, '\n\n', full_text),
  model_parameters => {'temperature': 0, 'max_tokens': 16000},
  response_format => {'type': 'json', 'schema': { ... contract + rate_terms ... }}
)
```

Each extracted term looks like this:

```json
{
  "section_ref": "A.9",
  "method": "MULT_PROC_THIRD_PLUS_PCT",
  "rate_value": 50,
  "code_scope": "ALL_PFS",
  "setting": "ANY",
  "effective_start": "2026-01-01",
  "source_quote": "the second and each subsequent procedure at fifty percent (50%)",
  "page_number": 2,
  "confidence": 0.97
}
```

A practical tip from building this: structured output occasionally comes back NULL on long documents. Rather than fail the run, the pipeline retries without the schema, pulls the JSON out of the response, and records `(unstructured fallback)` against that document. On the final build, 2 of 7 documents took that path. Both extracted perfectly, and you can see which ones did.

### The messy documents

Clean, digitally generated PDFs are the easy case. Real contract folders also contain things like these, so I added two deliberately ugly documents.

<!-- MEDIUM: image -> images/03-scanned-fax.png -->
*Figure 3. A rate notice that was printed, faxed and scanned: image-only, rotated 1.3°, with speckle noise.*

<!-- MEDIUM: image -> images/04-redline.png -->
*Figure 4. A two-column redlined amendment. Old fees are struck through in red; new fees are underlined.*

The scan was the one I worried about. `AI_PARSE_DOCUMENT` read it perfectly, table and all.

The redline taught me something. The parsed text comes back as:

```
| 99213 | Office visit, est., low | $66.75 $72.00 |
```

The strikethrough formatting is gone, so nothing in the text says which of the two amounts was deleted. The model picked the right one every time ($72.00, because the amendment's own text explains the convention). But "every time" on a handful of rows isn't a control. So there's a validation rule: **any fee from a redlined document goes to human review, always.** That's a cheap rule to write once you know the failure mode exists.

---

## Step 3: Price the terms into discrete allowables

This is where the CMS data comes in. I loaded the **CMS 2026 Physician Fee Schedule relative value file (RVU26D, October 2026)**: about 19,000 codes with work, practice expense and malpractice RVUs, the geographic adjustment factors (GPCI) for 109 Medicare localities, and the conversion factor of **$33.4009**.

The Medicare allowable for a code is:

```
(work RVU × work GPCI + PE RVU × PE GPCI + MP RVU × MP GPCI) × conversion factor
```

Sanity check: for 99213, non-facility, Manhattan, that's (1.30 × 1.064 + 1.46 × 1.162 + 0.09 × 1.586) × $33.4009 = **$107.63**, which matches CMS.

The pricing engine (`CORE.BUILD_ALLOWABLES`) then does three things:

1. **Expands** each term to the codes and settings it covers. "125% of Medicare" means every payable code in the fee schedule.
2. **Splits time into segments** and picks the controlling term for each. Amendment beats base agreement, a specific code beats a general rule, and the latest start date wins.
3. **Prices** each segment by method:

```sql
CASE METHOD
  WHEN 'PCT_MEDICARE' THEN ROUND(GEO_RVU * MEDICARE_CF * RATE_VALUE / 100, 2)
  WHEN 'FIXED_CF'     THEN ROUND(GEO_RVU * RATE_VALUE, 2)
  WHEN 'FLAT_FEE'     THEN ROUND(RATE_VALUE, 2)
END
```

Terms that can't become one honest dollar figure, like "60% of billed charges" or "100% of the state Medicaid schedule", are kept as rules and flagged. They're never guessed.

The output is **84,082 discrete allowed amounts**. Each is keyed by contract × code × modifier × setting × date range and carries the formula, the source quote and the page. That gets us to the title of this post:

<!-- MEDIUM: screenshot -> Streamlit "Rate Lookup" tab: Acmecare, 99213, non-facility, 9/15/2026 showing $145.31, calculation and amendment quote -->
*Figure 5. Rate Lookup for 99213 on 9/15/2026: $145.31 (135% of Medicare under Amendment 1). Change the date to 3/15 and it drops to $134.54 (125% under the base agreement).*

### Payment policies and the claim repricer

Per-code prices are only half the job. Claims arrive as multiple lines, and payment policy rules decide how those lines interact.

The CMS file already carries the indicators that say which codes are eligible for multiple-procedure reduction, bilateral adjustment, assistant-at-surgery and co-surgery. The contract supplies the percentages. When the contract is silent, the Medicare default applies, and the system labels that explicitly:

<!-- MEDIUM: image -> images/10-payment-policies.png -->
*Figure 6. Payment policy per contract. Zephyrine is the only one paying 25% on the third procedure. The asterisk marks percentages inherited from Medicare policy rather than stated in the contract.*

The claim repricer (`CORE.CLAIM_REPRICE`) ranks eligible lines within each claim by allowed amount and applies the contract's percentages. It explains every line:

<!-- MEDIUM: image -> images/09-claim-repriced.png -->
*Figure 7. One claim, three procedures. The contract says 100/50/50, the payer paid 100/50/25, and line 3 is $23.80 short.*

Twenty-four dollars doesn't sound like much until you multiply it by every multi-procedure claim the payer has processed since January.

---

## Step 4: Trust (where most AI demos go quiet)

Extraction errors in this domain are expensive. If a $185 office visit gets keyed as $1,850 and nobody catches it, the system tells you you've been underpaid by a fortune and you send a very embarrassing appeal.

So nothing is published without passing through three layers.

**1. Auto-validation.** Every term is checked against the Medicare benchmark and sensible ranges. Is a percent-of-Medicare between 80% and 250%? Is a flat fee within a plausible range of the Medicare rate? Is a multiple-procedure percentage between 25% and 100%? Did the term come from a redline?

**2. Analyst review.** Anything flagged goes to a review queue where an analyst can approve, correct or reject it. Only approved, corrected or auto-approved terms become published allowables, and `GET_ALLOWABLE()` returns nothing for a rate still under review. In the live demo, the uploaded rate letter contains exactly that $1,850 typo for 99215. It lands in the queue at roughly 1,100% of Medicare, the analyst corrects it to $185, and it publishes.

<!-- MEDIUM: screenshot -> Streamlit "Review Queue" tab with the $1,850 99215 flagged and the CORRECTED action -->
*Figure 8. The review queue catching the $1,850 keying error before it reaches anyone downstream.*

**3. A measured accuracy score.** I hand-wrote a gold answer key with every rate fact in every document, 110 of them, and scored the extraction against it. One fact is contract × method × code × modifier × setting × effective date, with its value.

<!-- MEDIUM: image -> images/07-accuracy-scorecard.png -->
*Figure 9. Extraction accuracy against the gold key.*

| Document kind | Gold facts | Exact | Wrong value | Missed | Recall | Precision |
|---|---|---|---|---|---|---|
| Clean PDFs | 100 | 100 | 0 | 0 | 100% | 98.0% |
| Two-column redline | 6 | 6 | 0 | 0 | 100% | 100% |
| Scanned fax | 4 | 4 | 0 | 0 | 100% | 100% |
| **All** | **110** | **110** | **0** | **0** | **100%** | **98.2%** |

All seven contract headers (id, parent agreement, line of business, effective date, locality, lesser-of clause) were correct too.

I want to be careful with this result. Seven fictional documents demonstrate the *method*, not a production accuracy figure. The point is that the eval lives in the same database as the pipeline, as plain SQL views. When you run this on a customer's real contracts, you hand-key a sample, drop it into `EVAL.GOLD_TERM`, and get your own scorecard. Ask for that before you trust any number.

---

## Step 5: Serve it to the people who need it

### Snowflake CoWork

The agent ("Payer Contract Analyst") combines two tools:

- **Cortex Analyst** over a semantic view of agreements, rate terms, allowables, payment policies and repriced claims, for anything involving numbers.
- **Cortex Search** over the contract text, for anything involving wording.

Because the search service is configured with the stage path, citations in CoWork open the original PDF in the document viewer.

Registering the agent with CoWork takes one statement (the repo wraps it in a check, because adding the same agent twice errors):

```sql
ALTER SNOWFLAKE INTELLIGENCE SNOWFLAKE_INTELLIGENCE_OBJECT_DEFAULT
  ADD AGENT PAYER_CONTRACTS_DEMO.APP.PAYER_CONTRACT_AGENT;
```

<!-- MEDIUM: screenshot -> CoWork: "How did Acmecare's 99213 rate change after Amendment 1? Quote the amendment." with answer + citation -->
*Figure 10. Asking CoWork about the amendment. The answer gives the before and after rate, the math, and a citation that opens the PDF.*

Here is what the agent said when I asked about multiple-procedure and bilateral underpayments, lightly trimmed:

> Payers underpaid **$705.35** across 29 multiple-procedure and bilateral claim lines…
> **Quillon, QSC-MA-2026-0093: $405.16.** Section B.5 says these rules "shall follow Original Medicare payment policy," which means bilateral at 150%. On 12 lines of 20610-50, Quillon paid the single-side rate…
> **Acmecare, ACM-COM-2026-0417: $295.50.** Section A.9 sets "the second and each subsequent procedure at fifty percent (50%)." On 12 lines of 17000, Acmecare paid 25% of the base, which looks like a third-procedure tier their contract doesn't have…
> **Zephyrine: $4.69.** Section S1.6 sets 50% for the second procedure and 25% for the third and later, so their 25% payments are correct…

Two things in that answer impressed me. First, it didn't flag Zephyrine's 25% payments, because their contract actually says 25%. Second, it closed with: *"The contract wording above comes from the payment rules recorded for each contract. I didn't separately pull the passages from the contract PDFs."* I'd rather have an agent that tells me where its evidence came from than one that sounds confident.

The CoWork view uses a read-only `PAYER_ANALYST_ROLE`. The same agent respects Snowflake RBAC, so the analyst can query and submit reviews but can't touch the pipeline.

### The Streamlit workbench

For analysts who live in a screen all day, there's a Streamlit in Snowflake app with ten tabs: Overview, Rate Lookup, Compare Payers, Payment Policies, Underpayments, Review Queue, Medicare What-If, Contract Documents, AI Accuracy and Ask the Agent.

<!-- MEDIUM: screenshot -> Streamlit "Compare Payers" tab (E&M as % of Medicare) -->
*Figure 11. E&M rates side by side as % of Medicare. Acmecare is at 135%, Orrindale Medicaid at about 71%.*

<!-- MEDIUM: screenshot -> Streamlit "Medicare What-If" tab at −2.5% -->
*Figure 12. Medicare What-If. A −2.5% conversion-factor change moves the contracts pegged to current Medicare (Acmecare, Quillon) and leaves the fixed-CF and flat-fee contracts alone.*

---

## The payoff: underpayments with receipts

I generated about 2,400 synthetic claims across the four payers and planted five payer errors, the kind that happen in real life:

1. Acmecare never loaded Amendment 1: E&M paid at 125% instead of 135%, and the G2211 add-on denied.
2. Quillon never loaded the faxed rate notice for advance care planning codes.
3. Quillon paid bilateral procedures at 100% instead of 150%.
4. Acmecare applied a 25% third-procedure tier its contract doesn't have.
5. About 3% random adjudication noise on top.

<!-- MEDIUM: image -> images/08-underpayments-root-cause.png -->
*Figure 13. Underpayments by root cause. Every bar links back to a contract section the analyst can cite.*

All five were found, about **$10.8K** in total. Zephyrine's legitimate 25% tier produced zero false positives. The Underpayments tab exports an appeal worklist where every line carries the governing document, section and verbatim clause.

<!-- MEDIUM: screenshot -> Streamlit "Underpayments" tab, root-cause table + "Download appeal worklist" -->
*Figure 14. Root cause by rule, with the clause to cite.*

---

## Run it yourself

```bash
git clone https://github.com/<your-org>/payer-contracts-demo.git
cd payer-contracts-demo
SNOW_CONN=<your-connection> bash scripts/deploy_all.sh
```

The script downloads the CMS file, generates the fictional PDFs (including the scan and the redline), creates a least-privilege role, builds everything, deploys the app, registers the agent in CoWork and prints the accuracy scorecard. Only two steps need an admin: creating the role and adding the agent to CoWork. Everything else runs as `PAYER_DEMO_ROLE`.

Prereqs: the Snowflake CLI, a warehouse, and access to Cortex AI (`claude-sonnet-4-6`).

---

## What this doesn't do (yet)

I'd rather list the limits than have someone discover them in a meeting:

- **Physician fee schedule only.** Hospital contracts (DRGs, APCs, per diems, case rates, stop-loss) need their own CMS reference data and pricing logic. That's the natural next chapter.
- **Payment policies covered:** multiple procedure, bilateral, assistant surgeon, co-surgeon and professional/technical splits. **Not covered:** team surgery, imaging and therapy reductions, NCCI edits and global-period bundling.
- **Some terms stay as rules.** Percent-of-billed-charges and state Medicaid schedule terms need inputs this demo doesn't have.
- **Synthetic claims.** In a real project you'd point the repricer at actual 837/835 data.
- **Seven documents is a demo, not a benchmark.** Build a gold sample from your own contracts.

---

## Wrapping up

The HL7 work was about turning a dense, machine-hostile format into structure. This project is the same idea pointed at documents written for lawyers instead of interfaces. The lesson that carried over: **structure is only valuable if you can trust it.** That's why most of this project isn't the AI call. It's the validation rules, the review queue, the lineage back to the page and the eval that measures the extraction.

Snowflake turned out to be a good place to do all of it at once. The contracts never leave the account: parsing, extraction, the fee schedule math, the repricer, search, the agent and the app all sit next to each other under the same governance.

If you work in revenue integrity or managed care contracting, I'd love to know what your contract folder looks like. What's the ugliest rate exhibit you've had to work with? Let me know in the comments.

**Code:** [GitHub repo here](https://github.com/<your-org>/payer-contracts-demo)

---

## Disclaimer

The opinions and views expressed in this article are my own and do not necessarily reflect those of my employer. All payers, providers, contracts, claims and payments shown are fictional. This is not legal, billing, coding or reimbursement advice. CPT® is a registered trademark of the American Medical Association. CMS fee schedule data is public and downloaded from cms.gov.

*Tags: Snowflake · Healthcare · Snowflake Cortex · Revenue Cycle Management · Generative AI*
