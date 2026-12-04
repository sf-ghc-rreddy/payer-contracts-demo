-- 06_semantic_view.sql : business-friendly model for Cortex Analyst / Agents
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

CREATE OR REPLACE SEMANTIC VIEW APP.PAYER_CONTRACTS_SV
  TABLES (
    agreements AS CORE.AGREEMENT PRIMARY KEY (ROOT_CONTRACT_ID)
      WITH SYNONYMS = ('contracts', 'payer agreements')
      COMMENT = 'One row per payer-provider agreement (base agreement with amendments rolled up)',
    terms AS CORE.TERM_VALIDATION PRIMARY KEY (TERM_ID)
      WITH SYNONYMS = ('rate terms', 'contract terms', 'clauses')
      COMMENT = 'Reimbursement terms extracted by Cortex AI from contract PDFs, with validation issues and review status',
    allowables AS CORE.ALLOWABLE_V
      WITH SYNONYMS = ('allowed amounts', 'contracted rates', 'fee schedule', 'rates')
      COMMENT = 'Discrete allowed amount per contract, CPT/HCPCS code, modifier, setting and effective date range',
    payments AS CORE.PAYMENT_VARIANCE PRIMARY KEY (CLAIM_LINE_ID)
      WITH SYNONYMS = ('remittances', 'claims', 'claim lines', 'payments', '835')
      COMMENT = 'Paid claim lines repriced against the contract (modifier and multiple-procedure rules, lesser-of applied) to find underpayments',
    policies AS CORE.PAYMENT_POLICY PRIMARY KEY (ROOT_CONTRACT_ID, ADJUSTMENT)
      WITH SYNONYMS = ('payment policy', 'modifier rules', 'multiple procedure rules')
      COMMENT = 'Per-contract modifier and multiple-procedure percentages, from the contract or the Medicare default'
  )
  RELATIONSHIPS (
    allowable_agreement AS allowables (ROOT_CONTRACT_ID) REFERENCES agreements,
    allowable_term AS allowables (TERM_ID) REFERENCES terms,
    payment_agreement AS payments (ROOT_CONTRACT_ID) REFERENCES agreements,
    policy_agreement AS policies (ROOT_CONTRACT_ID) REFERENCES agreements
  )
  FACTS (
    allowables.allowed_amount_fact AS ALLOWED_AMOUNT,
    allowables.medicare_allowed_fact AS MEDICARE_ALLOWED,
    allowables.pct_of_medicare_fact AS PCT_OF_MEDICARE,
    terms.confidence_fact AS CONFIDENCE,
    payments.variance_fact AS VARIANCE,
    payments.paid_per_unit_fact AS PAID_ALLOWED_PER_UNIT,
    payments.expected_per_unit_fact AS EXPECTED_PER_UNIT,
    payments.units_fact AS UNITS,
    policies.policy_pct_fact AS PCT
  )
  DIMENSIONS (
    agreements.contract_id AS ROOT_CONTRACT_ID WITH SYNONYMS = ('contract number', 'agreement id')
      COMMENT = 'Agreement number, e.g. ACM-COM-2026-0417',
    agreements.payer AS PAYER_NAME WITH SYNONYMS = ('payer', 'health plan', 'insurer'),
    agreements.provider AS PROVIDER_NAME WITH SYNONYMS = ('provider group', 'practice'),
    agreements.provider_tin AS PROVIDER_TIN,
    agreements.line_of_business AS LINE_OF_BUSINESS WITH SYNONYMS = ('LOB', 'product line')
      COMMENT = 'COMMERCIAL, MEDICARE_ADVANTAGE or MEDICAID',
    agreements.state AS STATE,
    agreements.contract_effective_date AS EFFECTIVE_DATE,
    agreements.contract_term_date AS TERM_DATE WITH SYNONYMS = ('expiration date', 'contract end'),
    agreements.timely_filing_days AS TIMELY_FILING_DAYS,
    agreements.amendment_count AS AMENDMENT_COUNT,

    allowables.cpt_code AS CPT_HCPCS WITH SYNONYMS = ('CPT', 'HCPCS', 'procedure code', 'code')
      COMMENT = 'CPT or HCPCS procedure code, e.g. 99213',
    allowables.modifier AS MODIFIER COMMENT = 'Procedure modifier such as 26 or TC; null when none',
    allowables.code_description AS DESCRIPTION,
    allowables.place_of_service_setting AS SETTING WITH SYNONYMS = ('setting', 'facility or non-facility')
      COMMENT = 'NON_FACILITY (office) or FACILITY (hospital/ASC)',
    allowables.rate_effective_start AS EFFECTIVE_START,
    allowables.rate_effective_end AS EFFECTIVE_END,
    allowables.reimbursement_method AS METHOD WITH SYNONYMS = ('pricing method', 'methodology')
      COMMENT = 'PCT_MEDICARE, FIXED_CF (fixed conversion factor), FLAT_FEE',
    allowables.rate_value AS RATE_VALUE COMMENT = 'Percent of Medicare, $ conversion factor, or $ flat fee as written in the contract',
    allowables.pricing_status AS PRICING_STATUS,
    allowables.lesser_of_billed AS LESSER_OF_BILLED COMMENT = 'True when payment is the lesser of billed charges or the allowed amount',
    allowables.calculation AS CALCULATION COMMENT = 'Human-readable calculation showing how the allowed amount was derived',
    allowables.source_section AS SECTION_REF,
    allowables.source_quote AS SOURCE_QUOTE COMMENT = 'Verbatim contract language supporting the rate',
    allowables.source_file AS SOURCE_FILE,
    allowables.source_document_id AS SOURCE_CONTRACT_ID COMMENT = 'Base agreement or amendment the rate came from',
    allowables.is_current AS IS_CURRENT COMMENT = 'True when today falls within the rate effective dates',
    allowables.is_published AS IS_PUBLISHED COMMENT = 'True when the rate passed validation or human review',
    allowables.rate_review_status AS REVIEW_STATUS,

    terms.term_id AS TERM_ID,
    terms.term_method AS METHOD,
    terms.term_review_status AS REVIEW_STATUS WITH SYNONYMS = ('review status', 'approval status'),
    terms.term_section AS SECTION_REF,
    terms.term_description AS SERVICE_DESCRIPTION,

    payments.claim_id AS CLAIM_ID COMMENT = 'Claim number, e.g. CLM0000123; a claim has one or more lines',
    payments.claim_line_id AS CLAIM_LINE_ID,
    payments.claim_line_no AS LINE_NO,
    payments.claim_type AS CLAIM_TYPE COMMENT = 'EM (office visit) or a procedure template such as BILATERAL_KNEE_INJ, TKA_WITH_ASSIST',
    payments.claim_cpt_code AS CPT_HCPCS,
    payments.claim_modifiers AS MODIFIERS COMMENT = 'Line modifier: 50 bilateral, 80 assistant surgeon, 62 co-surgeon, 26 professional component',
    payments.rule_applied AS RULE_APPLIED
      COMMENT = 'BASE_RATE, MULTIPLE_PROCEDURE, BILATERAL, ASSISTANT_SURGEON or CO_SURGEON',
    payments.adjustment_note AS ADJUSTMENT_NOTE COMMENT = 'How the expected payment was derived, e.g. base $63.12 x multiple procedure #3 at 50%',
    payments.date_of_service AS DOS WITH SYNONYMS = ('DOS', 'service date'),
    payments.variance_status AS VARIANCE_STATUS
      COMMENT = 'PAID_CORRECTLY, UNDERPAID, OVERPAID or DENIED_OR_ZERO_PAID',
    payments.governing_document AS SOURCE_CONTRACT_ID COMMENT = 'Contract document whose rate should have applied',

    policies.adjustment AS ADJUSTMENT
      COMMENT = 'MULT_PROC_SECOND_PCT, MULT_PROC_THIRD_PLUS_PCT, BILATERAL_PCT, ASSIST_SURG_PCT, CO_SURGEON_PCT',
    policies.policy_basis AS BASIS COMMENT = 'CONTRACT, CONTRACT_SAYS_FOLLOW_MEDICARE, or MEDICARE_DEFAULT (contract silent)',
    policies.policy_section AS SECTION_REF,
    policies.policy_quote AS SOURCE_QUOTE
  )
  METRICS (
    allowables.contracted_allowed_amount AS MAX(allowables.allowed_amount_fact)
      WITH SYNONYMS = ('allowable', 'allowed', 'rate', 'contracted rate', 'reimbursement')
      COMMENT = 'Contracted allowed amount in USD. Filter to one code, setting and date for a single rate',
    allowables.avg_contracted_allowed_amount AS AVG(allowables.allowed_amount_fact),
    allowables.medicare_benchmark_amount AS MAX(allowables.medicare_allowed_fact)
      WITH SYNONYMS = ('medicare rate', 'medicare fee', 'medicare benchmark'),
    allowables.avg_pct_of_medicare AS ROUND(AVG(allowables.pct_of_medicare_fact), 1)
      WITH SYNONYMS = ('percent of medicare', 'relativity to medicare'),
    allowables.priced_code_count AS COUNT(DISTINCT allowables.cpt_code),
    terms.term_count AS COUNT(terms.term_id),
    terms.terms_needing_review AS COUNT_IF(terms.term_review_status = 'NEEDS_REVIEW'),
    terms.avg_extraction_confidence AS ROUND(AVG(terms.confidence_fact), 3),
    agreements.agreement_count AS COUNT(agreements.contract_id),
    payments.total_underpayment AS SUM(IFF(payments.variance_fact > 0, payments.variance_fact, 0))
      WITH SYNONYMS = ('underpayment', 'money owed', 'recovery opportunity', 'short paid')
      COMMENT = 'Dollars the payer underpaid versus contract (positive variance)',
    payments.claim_line_count AS COUNT(payments.claim_line_id),
    payments.claim_count AS COUNT(DISTINCT payments.claim_id),
    payments.underpaid_line_count AS COUNT_IF(payments.variance_status IN ('UNDERPAID','DENIED_OR_ZERO_PAID')),
    policies.policy_percent AS MAX(policies.policy_pct_fact)
      WITH SYNONYMS = ('percent paid', 'reduction percent')
  )
  COMMENT = 'Payer contract database built by parsing contract PDFs with Cortex AI. For a single rate, filter on contract or payer, CPT code, setting (default NON_FACILITY for office visits), modifier null, and a date between rate_effective_start and rate_effective_end (default today). Prefer is_published = TRUE.';
