-- 07_search_and_agent.sql : clause search over contract text + Cortex Agent
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

-- ---------------------------------------------------------------- contract text chunks (one per page section)
CREATE OR REPLACE DYNAMIC TABLE CORE.CONTRACT_CHUNK
  TARGET_LAG = '5 minutes' WAREHOUSE = DEMOXS
AS
SELECT p.FILE_NAME AS RELATIVE_PATH,
       c.CONTRACT_ID, c.ROOT_CONTRACT_ID, c.PAYER_NAME, c.PROVIDER_NAME, c.LINE_OF_BUSINESS, c.DOCUMENT_TYPE,
       pg.value:index::INT + 1 AS PAGE_NUMBER,
       ch.index AS CHUNK_INDEX,
       c.CONTRACT_ID || ' p' || (pg.value:index::INT + 1) || ' - ' || c.PAYER_NAME AS TITLE,
       ch.value::STRING AS CHUNK
FROM RAW.PARSED_DOCUMENT p
JOIN CORE.CONTRACT_V c ON c.FILE_NAME = p.FILE_NAME,
LATERAL FLATTEN(input => p.PARSED:pages) pg,
LATERAL FLATTEN(input => SNOWFLAKE.CORTEX.SPLIT_TEXT_RECURSIVE_CHARACTER(pg.value:content::STRING, 'markdown', 1200, 150)) ch;

CREATE OR REPLACE CORTEX SEARCH SERVICE APP.CONTRACT_CLAUSE_SEARCH
  ON CHUNK
  ATTRIBUTES ROOT_CONTRACT_ID, CONTRACT_ID, PAYER_NAME, LINE_OF_BUSINESS, DOCUMENT_TYPE
  WAREHOUSE = DEMOXS
  TARGET_LAG = '5 minutes'
AS SELECT CHUNK, RELATIVE_PATH, TITLE, PAGE_NUMBER, CONTRACT_ID, ROOT_CONTRACT_ID, PAYER_NAME,
          PROVIDER_NAME, LINE_OF_BUSINESS, DOCUMENT_TYPE
   FROM CORE.CONTRACT_CHUNK;

-- ---------------------------------------------------------------- agent
CREATE OR REPLACE AGENT APP.PAYER_CONTRACT_AGENT
  COMMENT = 'Answers questions about payer contracts, contracted rates and contract language'
  PROFILE = '{"display_name": "Payer Contract Analyst", "color": "blue"}'
  FROM SPECIFICATION
$$
models:
  orchestration: auto

orchestration:
  budget:
    seconds: 90
    tokens: 32000

instructions:
  response: >
    You support managed care contracting, revenue cycle and finance analysts.
    Always state the contract id, payer, CPT code, setting and effective dates behind any rate.
    Show dollars with 2 decimals. When a rate comes from a percent-of-Medicare or fixed conversion factor term,
    show the calculation. When the contract has a lesser-of clause, say the amount is a ceiling
    (payment is the lesser of billed charges or the allowed amount). Mention when a rate is not yet published
    because it is awaiting human review. Never invent rates; if a code is not covered, say so.
    For claim or underpayment questions, show each claim line with its modifier, the rule applied
    (multiple procedure rank, bilateral, assistant surgeon), expected vs paid, and the contract section that sets the rule.
    All payers, providers and contracts in this dataset are fictional demo data.
  orchestration: >
    Use PayerRates for any question about allowed amounts, rates, percent of Medicare, comparisons across payers,
    effective dates, amendments, review status, payment policies (multiple procedure, bilateral, assistant surgeon,
    co-surgeon percentages), claims, underpayments or counts. Default to setting NON_FACILITY, modifier null,
    and rates effective today unless the user specifies otherwise.
    Use ContractLanguage for questions about what a contract says: clauses, terms, timely filing, termination,
    lesser-of language, escalators, carve-outs, or to quote supporting text. Use both when a user asks for a rate
    and the contract language behind it.
  sample_questions:
    - question: "What is the allowed amount for 99214 for each payer today?"
    - question: "How did Acmecare's 99213 rate change after Amendment 1? Quote the amendment."
    - question: "How much has each payer underpaid us, and what rule did they get wrong?"
    - question: "Compare multiple-procedure and bilateral rules across contracts."
    - question: "What does the Zephyrine contract say about the conversion factor?"
    - question: "Which rate terms are waiting for review and why?"

tools:
  - tool_spec:
      type: "cortex_analyst_text_to_sql"
      name: "PayerRates"
      description: >
        Structured payer contract database: agreements (payer, provider, line of business, dates),
        extracted rate terms with review status, and discrete allowed amounts per contract, CPT/HCPCS code,
        modifier, setting (NON_FACILITY/FACILITY) and effective date range, with Medicare benchmark and
        percent of Medicare; per-contract payment policies (modifier and multiple-procedure percentages); and
        repriced claim lines with expected vs paid and underpayment variance. Do not use for contract wording.
  - tool_spec:
      type: "cortex_search"
      name: "ContractLanguage"
      description: >
        Full-text semantic search over the original contract PDFs and amendments (parsed by AI_PARSE_DOCUMENT).
        Returns verbatim passages with contract id and page. Filter by ROOT_CONTRACT_ID (e.g. ACM-COM-2026-0417)
        or PAYER_NAME when the user names a contract or payer. Do not use for computing rates.

tool_resources:
  PayerRates:
    semantic_view: "PAYER_CONTRACTS_DEMO.APP.PAYER_CONTRACTS_SV"
    execution_environment:
      type: "warehouse"
      warehouse: "DEMOXS"
      query_timeout: 120
  ContractLanguage:
    search_service: "PAYER_CONTRACTS_DEMO.APP.CONTRACT_CLAUSE_SEARCH"
    max_results: "6"
    title_column: "TITLE"
    id_column: "RELATIVE_PATH"
    stage_path: "@PAYER_CONTRACTS_DEMO.RAW.CONTRACT_STAGE"
    relative_path_column: "RELATIVE_PATH"
$$;
