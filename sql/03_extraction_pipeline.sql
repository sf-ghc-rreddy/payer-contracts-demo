-- 03_extraction_pipeline.sql : parse contracts with Cortex AI and extract structured terms
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

-- ---------------------------------------------------------------- landing tables
CREATE TABLE IF NOT EXISTS RAW.PARSED_DOCUMENT (
  FILE_NAME STRING, FILE_URL STRING, PAGE_COUNT INT, PARSED VARIANT, FULL_TEXT STRING,
  PARSED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP());

CREATE TABLE IF NOT EXISTS RAW.EXTRACTION (
  FILE_NAME STRING, MODEL STRING, EXTRACTED VARIANT,
  EXTRACTED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP());

-- ---------------------------------------------------------------- curated contract model
CREATE TABLE IF NOT EXISTS CORE.CONTRACT (
  CONTRACT_ID STRING,               -- agreement number on the document
  DOCUMENT_TYPE STRING,             -- BASE_AGREEMENT | AMENDMENT
  PARENT_CONTRACT_ID STRING,        -- for amendments: agreement it amends
  PAYER_NAME STRING, PROVIDER_NAME STRING, PROVIDER_TIN STRING, PROVIDER_NPI STRING,
  LINE_OF_BUSINESS STRING,          -- COMMERCIAL | MEDICARE_ADVANTAGE | MEDICAID
  PRODUCTS STRING, EFFECTIVE_DATE DATE, TERM_DATE DATE,
  STATE STRING, MEDICARE_LOCALITY STRING,
  LESSER_OF_BILLED BOOLEAN, TIMELY_FILING_DAYS INT,
  SIGNED_BY_PAYER STRING, SIGNED_BY_PROVIDER STRING,
  FILE_NAME STRING, EXTRACTION_MODEL STRING, EXTRACTED_AT TIMESTAMP_LTZ);

CREATE TABLE IF NOT EXISTS CORE.RATE_TERM (
  TERM_ID STRING, CONTRACT_ID STRING, ROOT_CONTRACT_ID STRING, FILE_NAME STRING,
  SECTION_REF STRING, SERVICE_DESCRIPTION STRING,
  CODE_SCOPE STRING,                -- ALL_PFS | CODE_LIST
  CODES ARRAY, MODIFIER STRING,
  METHOD STRING,                    -- PCT_MEDICARE | FIXED_CF | FLAT_FEE | PCT_BILLED | PCT_STATE_MEDICAID
  RATE_VALUE NUMBER(12,4),          -- percent (125 = 125%), $ per RVU, or $ flat
  SETTING STRING,                   -- NON_FACILITY | FACILITY | ANY
  EFFECTIVE_START DATE, EFFECTIVE_END DATE,
  LESSER_OF_BILLED BOOLEAN, SOURCE_QUOTE STRING, PAGE_NUMBER INT, CONFIDENCE FLOAT,
  EXTRACTED_AT TIMESTAMP_LTZ);

-- human review decisions (Streamlit writes here)
CREATE TABLE IF NOT EXISTS CORE.TERM_REVIEW (
  TERM_ID STRING, DECISION STRING,  -- APPROVED | REJECTED | CORRECTED
  CORRECTED_RATE_VALUE NUMBER(12,4), REVIEWER STRING, NOTES STRING,
  REVIEWED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP());

-- ---------------------------------------------------------------- versioned extraction prompt
CREATE TABLE IF NOT EXISTS RAW.EXTRACTION_PROMPT (VERSION INT, PROMPT_TEXT STRING, CREATED_AT TIMESTAMP_LTZ DEFAULT CURRENT_TIMESTAMP());
DELETE FROM RAW.EXTRACTION_PROMPT WHERE VERSION = 1;
INSERT INTO RAW.EXTRACTION_PROMPT (VERSION, PROMPT_TEXT) SELECT 1, $$You are a healthcare payer-contract analyst. Extract the contract header and EVERY reimbursement rate term from the document below.

Rules:
- contract_id: the agreement/contract number printed on the document. For an amendment use the amendment's own id as <parent id>-A<n> and set parent_contract_id to the agreement it amends.
- line_of_business: one of COMMERCIAL, MEDICARE_ADVANTAGE, MEDICAID.
- medicare_locality: the 2-digit Medicare locality number if stated or clearly implied (Manhattan=01, Los Angeles-Long Beach-Anaheim=18, Rest of Texas=99); otherwise "".
- state: 2-letter state of the service location.
- Dates in YYYY-MM-DD. If a rate term has no explicit end date use "" for effective_end. If no explicit start use the document effective date.
- method: PCT_MEDICARE (percent of Medicare fee schedule), FIXED_CF (RBRVS x GPCI x fixed $ conversion factor), FLAT_FEE (fixed dollar amount), PCT_BILLED (percent of billed charges), PCT_STATE_MEDICAID (percent of a state Medicaid FFS schedule).
- Payment-policy (modifier) terms use these methods instead, with code_scope ALL_PFS, codes [] and setting ANY:
  MULT_PROC_SECOND_PCT (percent paid for the 2nd procedure in a multiple-procedure reduction),
  MULT_PROC_THIRD_PLUS_PCT (percent paid for the 3rd and subsequent procedures; if the contract gives one percent for "second and each subsequent" emit it for both),
  BILATERAL_PCT (modifier 50), ASSIST_SURG_PCT (modifiers 80/82/AS), CO_SURGEON_PCT (modifier 62),
  MEDICARE_PAYMENT_POLICY (rate_value 0; the contract says modifier / multiple-procedure rules follow Medicare without stating percentages).
- rate_value: percent as a number (125 for 125%), conversion factor in dollars (41.50), or flat fee in dollars.
- If a table cell shows more than one amount for the same code, use only the amount that is in force under this document and lower your confidence.
- code_scope: ALL_PFS when the term applies generally to all Medicare Physician Fee Schedule services (the default/general rule), otherwise CODE_LIST with the exact codes in codes[].
- For fee tables emit ONE term per code per setting. If the table has separate Non-Facility and Facility columns emit two terms with setting NON_FACILITY and FACILITY; if a single amount applies to all settings use setting ANY.
- Escalators that change a percentage on a future date must be emitted as their own term with that effective_start (and the earlier term must end the day before).
- Include terms that cannot be priced to a dollar amount (percent of billed charges, laboratory, unlisted codes, state Medicaid schedule) with code_scope "CODE_LIST" and codes [] if no codes are named, and describe the service.
- modifier: e.g. "26" or "" if none.
- source_quote: the shortest verbatim sentence from the document that supports the term. page_number from the [[PAGE n]] markers.
- confidence: 0-1, your confidence that the term is extracted exactly as written.$$;

-- ---------------------------------------------------------------- step 1: parse new PDFs
CREATE OR REPLACE PROCEDURE CORE.PARSE_NEW_DOCUMENTS()
RETURNS STRING LANGUAGE SQL AS
$$
BEGIN
  ALTER STAGE RAW.CONTRACT_STAGE REFRESH;
  CREATE OR REPLACE TEMPORARY TABLE _P AS
    SELECT d.RELATIVE_PATH AS FILE_NAME, d.FILE_URL,
           AI_PARSE_DOCUMENT(TO_FILE('@RAW.CONTRACT_STAGE', d.RELATIVE_PATH),
                             {'mode':'LAYOUT','page_split':TRUE}) AS PARSED
    FROM DIRECTORY(@RAW.CONTRACT_STAGE) d
    WHERE d.RELATIVE_PATH ILIKE '%.pdf'
      AND d.RELATIVE_PATH NOT IN (SELECT FILE_NAME FROM RAW.PARSED_DOCUMENT);
  INSERT INTO RAW.PARSED_DOCUMENT (FILE_NAME, FILE_URL, PAGE_COUNT, PARSED, FULL_TEXT)
  SELECT p.FILE_NAME, ANY_VALUE(p.FILE_URL), ANY_VALUE(p.PARSED:metadata:pageCount::INT), ANY_VALUE(p.PARSED),
         LISTAGG('[[PAGE ' || (f.value:index::INT + 1) || ']]\n' || f.value:content::STRING, '\n\n')
           WITHIN GROUP (ORDER BY f.value:index::INT)
  FROM _P p, LATERAL FLATTEN(input => p.PARSED:pages) f
  WHERE p.FILE_NAME NOT IN (SELECT FILE_NAME FROM RAW.PARSED_DOCUMENT)   -- re-check: another run may have finished first
  GROUP BY p.FILE_NAME;
  RETURN 'parsed ' || SQLROWCOUNT || ' document(s)';
END;
$$;

-- ---------------------------------------------------------------- step 2: AI extraction to JSON
CREATE OR REPLACE PROCEDURE CORE.EXTRACT_NEW_DOCUMENTS(MODEL STRING DEFAULT 'claude-sonnet-4-6')
RETURNS STRING LANGUAGE SQL AS
$$
DECLARE
  n INT;
BEGIN
  INSERT INTO RAW.EXTRACTION (FILE_NAME, MODEL, EXTRACTED)
  SELECT p.FILE_NAME, :MODEL,
    AI_COMPLETE(
      model => :MODEL,
      prompt => CONCAT(pr.PROMPT_TEXT, '\n\nDOCUMENT FILE: ', p.FILE_NAME, '\n\n', p.FULL_TEXT),
      model_parameters => {'temperature': 0, 'max_tokens': 16000},
      response_format => {'type':'json','schema':{
        'type':'object',
        'properties':{
          'contract':{'type':'object','properties':{
            'contract_id':{'type':'string'}, 'document_type':{'type':'string'},
            'parent_contract_id':{'type':'string'}, 'payer_name':{'type':'string'}, 'provider_name':{'type':'string'},
            'provider_tin':{'type':'string'}, 'provider_npi':{'type':'string'},
            'line_of_business':{'type':'string'},
            'products':{'type':'string'}, 'effective_date':{'type':'string'}, 'term_date':{'type':'string'},
            'state':{'type':'string'}, 'medicare_locality':{'type':'string'},
            'lesser_of_billed':{'type':'boolean'}, 'timely_filing_days':{'type':'integer'},
            'signed_by_payer':{'type':'string'}, 'signed_by_provider':{'type':'string'}}},
          'rate_terms':{'type':'array','items':{'type':'object','properties':{
            'section_ref':{'type':'string'}, 'service_description':{'type':'string'},
            'code_scope':{'type':'string'},
            'codes':{'type':'array','items':{'type':'string'}}, 'modifier':{'type':'string'},
            'method':{'type':'string'},
            'rate_value':{'type':'number'}, 'setting':{'type':'string'},
            'effective_start':{'type':'string'}, 'effective_end':{'type':'string'},
            'lesser_of_billed':{'type':'boolean'}, 'source_quote':{'type':'string'},
            'page_number':{'type':'integer'}, 'confidence':{'type':'number'}}}}},
        'required':['contract','rate_terms']}}
    )
  FROM RAW.PARSED_DOCUMENT p
  JOIN (SELECT PROMPT_TEXT FROM RAW.EXTRACTION_PROMPT QUALIFY ROW_NUMBER() OVER (ORDER BY VERSION DESC)=1) pr
  WHERE p.FILE_NAME NOT IN (SELECT FILE_NAME FROM RAW.EXTRACTION);
  n := SQLROWCOUNT;
  -- AI_COMPLETE returns NULL when structured output fails validation.
  -- Fallback: ask again without the schema constraint and parse the JSON from the response.
  UPDATE RAW.EXTRACTION e
     SET EXTRACTED = TRY_PARSE_JSON(REGEXP_SUBSTR(
           AI_COMPLETE(model => :MODEL,
                       prompt => CONCAT(pr.PROMPT_TEXT,
                         '\n\nReturn ONLY one JSON object: {"contract": {contract_id, document_type, parent_contract_id, payer_name, provider_name, provider_tin, provider_npi, line_of_business, products, effective_date, term_date, state, medicare_locality, lesser_of_billed, timely_filing_days, signed_by_payer, signed_by_provider}, "rate_terms": [{section_ref, service_description, code_scope, codes, modifier, method, rate_value, setting, effective_start, effective_end, lesser_of_billed, source_quote, page_number, confidence}]}',
                         '\n\nDOCUMENT FILE: ', p.FILE_NAME, '\n\n', p.FULL_TEXT),
                       model_parameters => {'temperature': 0, 'max_tokens': 16000}),
           '\\{.*\\}', 1, 1, 's')),
         MODEL = :MODEL || ' (unstructured fallback)'
    FROM RAW.PARSED_DOCUMENT p,
         (SELECT PROMPT_TEXT FROM RAW.EXTRACTION_PROMPT QUALIFY ROW_NUMBER() OVER (ORDER BY VERSION DESC)=1) pr
   WHERE e.FILE_NAME = p.FILE_NAME AND e.EXTRACTED IS NULL;
  -- anything still NULL is dropped so the next run retries it
  DELETE FROM RAW.EXTRACTION WHERE EXTRACTED IS NULL;
  RETURN 'extracted ' || (n - SQLROWCOUNT)::INT || ' of ' || n || ' document(s)';
END;
$$;

-- ---------------------------------------------------------------- step 3: JSON -> relational
CREATE OR REPLACE PROCEDURE CORE.LOAD_CONTRACT_MODEL()
RETURNS STRING LANGUAGE SQL AS
$$
BEGIN
  -- latest extraction per file
  CREATE OR REPLACE TEMPORARY TABLE _X AS
  SELECT FILE_NAME, MODEL, EXTRACTED_AT,
         IFF(IS_OBJECT(EXTRACTED), EXTRACTED, TRY_PARSE_JSON(EXTRACTED::STRING)) J
  FROM RAW.EXTRACTION
  QUALIFY ROW_NUMBER() OVER (PARTITION BY FILE_NAME ORDER BY EXTRACTED_AT DESC) = 1;

  DELETE FROM CORE.CONTRACT WHERE FILE_NAME IN (SELECT FILE_NAME FROM _X);
  INSERT INTO CORE.CONTRACT
  SELECT J:contract:contract_id::STRING, J:contract:document_type::STRING,
         NULLIF(J:contract:parent_contract_id::STRING,''),
         J:contract:payer_name::STRING, J:contract:provider_name::STRING,
         J:contract:provider_tin::STRING, J:contract:provider_npi::STRING,
         J:contract:line_of_business::STRING, J:contract:products::STRING,
         TRY_TO_DATE(J:contract:effective_date::STRING), TRY_TO_DATE(J:contract:term_date::STRING),
         UPPER(J:contract:state::STRING), NULLIF(LPAD(J:contract:medicare_locality::STRING,2,'0'),'00'),
         TRY_TO_BOOLEAN(J:contract:lesser_of_billed::STRING), TRY_TO_NUMBER(J:contract:timely_filing_days::STRING),
         J:contract:signed_by_payer::STRING, J:contract:signed_by_provider::STRING,
         FILE_NAME, MODEL, EXTRACTED_AT
  FROM _X;

  DELETE FROM CORE.RATE_TERM WHERE FILE_NAME IN (SELECT FILE_NAME FROM _X);
  INSERT INTO CORE.RATE_TERM
  SELECT x.J:contract:contract_id::STRING || '-T' || LPAD(t.index + 1, 3, '0'),
         x.J:contract:contract_id::STRING,
         COALESCE(NULLIF(x.J:contract:parent_contract_id::STRING,''), x.J:contract:contract_id::STRING),
         x.FILE_NAME,
         t.value:section_ref::STRING, t.value:service_description::STRING,
         UPPER(t.value:code_scope::STRING), IFF(IS_ARRAY(t.value:codes), t.value:codes::ARRAY, ARRAY_CONSTRUCT()), NULLIF(t.value:modifier::STRING,''),
         UPPER(t.value:method::STRING), TRY_TO_NUMBER(t.value:rate_value::STRING, 12, 4), UPPER(t.value:setting::STRING),
         COALESCE(TRY_TO_DATE(t.value:effective_start::STRING), TRY_TO_DATE(x.J:contract:effective_date::STRING)),
         TRY_TO_DATE(NULLIF(t.value:effective_end::STRING,'')),
         COALESCE(TRY_TO_BOOLEAN(t.value:lesser_of_billed::STRING), TRY_TO_BOOLEAN(x.J:contract:lesser_of_billed::STRING)),
         t.value:source_quote::STRING, TRY_TO_NUMBER(t.value:page_number::STRING), TRY_TO_DOUBLE(t.value:confidence::STRING),
         x.EXTRACTED_AT
  FROM _X x, TABLE(FLATTEN(x.J:rate_terms)) t;
  RETURN 'loaded contract model';
END;
$$;
