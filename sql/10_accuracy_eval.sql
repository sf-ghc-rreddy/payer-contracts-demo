-- 11_accuracy_eval.sql : score AI extraction against a hand-written gold answer key
-- Gold = what each PDF actually says (including the $1,850 keying error in the rate letter, which is
-- "correct extraction" - catching it is the validation layer's job, not the extractor's).
-- Scoring unit = one rate fact: contract x method x code x modifier x setting x effective_start, with its value.
--   recall    = gold facts reproduced exactly (key + value) / gold facts
--   precision = extracted facts that exactly match a gold fact / extracted facts
--   value_err = key found but value differs (the dangerous kind of error)
-- Settings: "ANY" is expanded to NON_FACILITY + FACILITY on both sides so either representation scores the same.
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

CREATE OR REPLACE TABLE EVAL.GOLD_TERM (
  FILE_NAME STRING, CONTRACT_ID STRING, METHOD STRING, CODES ARRAY, MODIFIER STRING, SETTING STRING,
  RATE_VALUE NUMBER(12,4), EFFECTIVE_START DATE, DOC_KIND STRING);

INSERT INTO EVAL.GOLD_TERM
SELECT column1, column2, column3, SPLIT(NULLIF(column4, ''), ','), NULLIF(column5, ''), column6, column7, column8::DATE, column9
FROM VALUES
  -- ACM base agreement (clean, digital)
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','PCT_MEDICARE','*','','ANY',125,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','PCT_MEDICARE','*','','ANY',129,'2027-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','FLAT_FEE','99385','','ANY',215,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','FLAT_FEE','99386','','ANY',245,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','FLAT_FEE','99395','','ANY',190,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','FLAT_FEE','99396','','ANY',210,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','FLAT_FEE','90471','','ANY',28,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','PCT_BILLED','','','ANY',60,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','PCT_BILLED','','','ANY',50,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','MULT_PROC_SECOND_PCT','*','','ANY',50,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','MULT_PROC_THIRD_PLUS_PCT','*','','ANY',50,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','BILATERAL_PCT','*','','ANY',150,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','ASSIST_SURG_PCT','*','','ANY',16,'2026-01-01','clean'),
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','CO_SURGEON_PCT','*','','ANY',62.5,'2026-01-01','clean'),
  -- ACM amendment 1
  ('ACM_Commercial_PPO_Velmora_Amendment1.pdf','ACM-COM-2026-0417-A1','PCT_MEDICARE','99212,99213,99214,99215','','ANY',135,'2026-07-01','clean'),
  ('ACM_Commercial_PPO_Velmora_Amendment1.pdf','ACM-COM-2026-0417-A1','FLAT_FEE','G2211','','ANY',22.5,'2026-07-01','clean'),
  ('ACM_Commercial_PPO_Velmora_Amendment1.pdf','ACM-COM-2026-0417-A1','FLAT_FEE','99396','','ANY',225,'2026-07-01','clean'),
  -- ZHP base agreement
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','FIXED_CF','*','','ANY',41.5,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','FLAT_FEE','99211','','ANY',31,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','FLAT_FEE','36415','','ANY',9,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','FLAT_FEE','96372','','ANY',34,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','FLAT_FEE','93000','','ANY',26,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','MULT_PROC_SECOND_PCT','*','','ANY',50,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','MULT_PROC_THIRD_PLUS_PCT','*','','ANY',25,'2026-03-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','BILATERAL_PCT','*','','ANY',150,'2026-03-01','clean'),
  -- ZHP rate letter (live-demo document; value as written)
  ('ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf','ZHP-HMO-26-1182-A1','FLAT_FEE','99204','','ANY',210,'2026-09-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf','ZHP-HMO-26-1182-A1','FLAT_FEE','99215','','ANY',1850,'2026-09-01','clean'),
  ('ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf','ZHP-HMO-26-1182-A1','FLAT_FEE','G2211','','ANY',19,'2026-09-01','clean'),
  -- QSC Medicare Advantage
  ('QSC_MedicareAdvantage_Corvane_2026.pdf','QSC-MA-2026-0093','PCT_MEDICARE','*','','ANY',100,'2026-01-01','clean'),
  ('QSC_MedicareAdvantage_Corvane_2026.pdf','QSC-MA-2026-0093','PCT_MEDICARE','G0438,G0439','','ANY',110,'2026-01-01','clean'),
  ('QSC_MedicareAdvantage_Corvane_2026.pdf','QSC-MA-2026-0093','MEDICARE_PAYMENT_POLICY','*','','ANY',0,'2026-01-01','clean'),
  -- QSC scanned / faxed rate notice (image-only PDF, skewed, noisy)
  ('QSC_MedicareAdvantage_Corvane_ScannedRateNotice_A1.pdf','QSC-MA-2026-0093-A1','PCT_MEDICARE','99497,99498','','ANY',115,'2026-10-01','scanned'),
  -- OCHP Medicaid fee table (separate non-facility / facility columns)
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99202','','NON_FACILITY',52.10,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99202','','FACILITY',34.80,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99203','','NON_FACILITY',80.25,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99203','','FACILITY',58.40,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99204','','NON_FACILITY',120.60,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99204','','FACILITY',95.15,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99212','','NON_FACILITY',41.30,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99212','','FACILITY',27.90,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99213','','NON_FACILITY',66.75,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99213','','FACILITY',48.20,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99214','','NON_FACILITY',94.40,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99214','','FACILITY',71.10,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99215','','NON_FACILITY',131.85,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99215','','FACILITY',104.60,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99381','','ANY',96.00,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99391','','ANY',88.50,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','99392','','ANY',92.00,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','90460','','ANY',21.68,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','96110','','ANY',9.15,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','36415','','ANY',3.00,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','71046','26','ANY',9.40,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','20610','','NON_FACILITY',48.30,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','FLAT_FEE','20610','','FACILITY',31.75,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','PCT_STATE_MEDICAID','','','ANY',100,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','MULT_PROC_SECOND_PCT','*','','ANY',50,'2026-07-01','clean'),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','MULT_PROC_THIRD_PLUS_PCT','*','','ANY',50,'2026-07-01','clean'),
  -- OCHP redline amendment (two-column, struck-through prior fees lost in parsing)
  ('OCHP_Medicaid_Halvern_Amendment1_Redline.pdf','OCHP-MCD-2026-2210-A1','FLAT_FEE','99213','','ANY',72.00,'2026-10-01','redline'),
  ('OCHP_Medicaid_Halvern_Amendment1_Redline.pdf','OCHP-MCD-2026-2210-A1','FLAT_FEE','99214','','ANY',101.50,'2026-10-01','redline'),
  ('OCHP_Medicaid_Halvern_Amendment1_Redline.pdf','OCHP-MCD-2026-2210-A1','FLAT_FEE','99406','','ANY',14.25,'2026-10-01','redline');

CREATE OR REPLACE TABLE EVAL.GOLD_HEADER (
  FILE_NAME STRING, CONTRACT_ID STRING, PARENT_CONTRACT_ID STRING, LINE_OF_BUSINESS STRING,
  EFFECTIVE_DATE DATE, MEDICARE_LOCALITY STRING, LESSER_OF_BILLED BOOLEAN);
INSERT INTO EVAL.GOLD_HEADER SELECT column1, column2, NULLIF(column3,''), column4, column5::DATE, NULLIF(column6,''), column7 FROM VALUES
  ('ACM_Commercial_PPO_Velmora_2026.pdf','ACM-COM-2026-0417','','COMMERCIAL','2026-01-01','01',TRUE),
  ('ACM_Commercial_PPO_Velmora_Amendment1.pdf','ACM-COM-2026-0417-A1','ACM-COM-2026-0417','COMMERCIAL','2026-07-01','01',TRUE),
  ('ZHP_Commercial_HMO_Tessaly_2026.pdf','ZHP-HMO-26-1182','','COMMERCIAL','2026-03-01','18',TRUE),
  ('ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf','ZHP-HMO-26-1182-A1','ZHP-HMO-26-1182','COMMERCIAL','2026-09-01','',NULL),
  ('QSC_MedicareAdvantage_Corvane_2026.pdf','QSC-MA-2026-0093','','MEDICARE_ADVANTAGE','2026-01-01','99',FALSE),
  ('QSC_MedicareAdvantage_Corvane_ScannedRateNotice_A1.pdf','QSC-MA-2026-0093-A1','QSC-MA-2026-0093','MEDICARE_ADVANTAGE','2026-10-01','',NULL),
  ('OCHP_Medicaid_Halvern_2026.pdf','OCHP-MCD-2026-2210','','MEDICAID','2026-07-01','',TRUE),
  ('OCHP_Medicaid_Halvern_Amendment1_Redline.pdf','OCHP-MCD-2026-2210-A1','OCHP-MCD-2026-2210','MEDICAID','2026-10-01','',NULL);

-- ---------------------------------------------------------------- normalized facts (both sides)
CREATE OR REPLACE VIEW EVAL.GOLD_FACT AS
SELECT g.FILE_NAME, g.DOC_KIND, g.METHOD, COALESCE(c.value::STRING, '(none)') AS CODE, COALESCE(g.MODIFIER, '') AS MODIFIER,
       s.SETTING, g.RATE_VALUE, g.EFFECTIVE_START
FROM EVAL.GOLD_TERM g
LEFT JOIN LATERAL FLATTEN(input => g.CODES, outer => TRUE) c
JOIN (SELECT 'NON_FACILITY' SETTING UNION ALL SELECT 'FACILITY') s
  ON g.SETTING IN ('ANY', s.SETTING)
WHERE g.FILE_NAME IN (SELECT FILE_NAME FROM RAW.PARSED_DOCUMENT);   -- score only documents that have been processed

CREATE OR REPLACE VIEW EVAL.EXTRACTED_FACT AS
SELECT t.FILE_NAME, t.TERM_ID, t.METHOD,
       IFF(t.CODE_SCOPE = 'ALL_PFS', '*', COALESCE(c.value::STRING, '(none)')) AS CODE,
       -- payment-policy terms apply to all codes; the modifier they govern (50, 80, 62) is implied by the method
       IFF(t.METHOD IN ('MULT_PROC_SECOND_PCT','MULT_PROC_THIRD_PLUS_PCT','BILATERAL_PCT','ASSIST_SURG_PCT',
                        'CO_SURGEON_PCT','MEDICARE_PAYMENT_POLICY'), '', COALESCE(t.MODIFIER, '')) AS MODIFIER,
       s.SETTING, t.RATE_VALUE, t.EFFECTIVE_START, t.CONFIDENCE
FROM CORE.RATE_TERM t
LEFT JOIN LATERAL FLATTEN(input => IFF(t.CODE_SCOPE = 'ALL_PFS', ARRAY_CONSTRUCT('*'), t.CODES), outer => TRUE) c
JOIN (SELECT 'NON_FACILITY' SETTING UNION ALL SELECT 'FACILITY') s
  ON t.SETTING IN ('ANY', s.SETTING) OR t.SETTING IS NULL;

-- ---------------------------------------------------------------- fact-level comparison
CREATE OR REPLACE VIEW EVAL.FACT_COMPARE AS
WITH g AS (SELECT DISTINCT * FROM EVAL.GOLD_FACT),
     e AS (SELECT FILE_NAME, METHOD, CODE, MODIFIER, SETTING, EFFECTIVE_START, RATE_VALUE,
                  MIN(TERM_ID) TERM_ID, MIN(CONFIDENCE) CONFIDENCE
           FROM EVAL.EXTRACTED_FACT GROUP BY ALL)
SELECT COALESCE(g.FILE_NAME, e.FILE_NAME) AS FILE_NAME,
       COALESCE(g.DOC_KIND, (SELECT MAX(DOC_KIND) FROM EVAL.GOLD_TERM x WHERE x.FILE_NAME = e.FILE_NAME)) AS DOC_KIND,
       COALESCE(g.METHOD, e.METHOD) METHOD, COALESCE(g.CODE, e.CODE) CODE, COALESCE(g.MODIFIER, e.MODIFIER) MODIFIER,
       COALESCE(g.SETTING, e.SETTING) SETTING, COALESCE(g.EFFECTIVE_START, e.EFFECTIVE_START) EFFECTIVE_START,
       g.RATE_VALUE AS GOLD_VALUE, e.RATE_VALUE AS EXTRACTED_VALUE, e.TERM_ID, e.CONFIDENCE,
       CASE WHEN g.METHOD IS NULL THEN 'EXTRA (not in gold)'
            WHEN e.METHOD IS NULL THEN 'MISSED'
            WHEN ABS(g.RATE_VALUE - e.RATE_VALUE) < 0.005 THEN 'EXACT'
            ELSE 'WRONG_VALUE' END AS OUTCOME
FROM g FULL OUTER JOIN e
  ON g.FILE_NAME = e.FILE_NAME AND g.METHOD = e.METHOD AND g.CODE = e.CODE AND g.MODIFIER = e.MODIFIER
 AND g.SETTING = e.SETTING AND g.EFFECTIVE_START = e.EFFECTIVE_START
 AND (g.CODE <> '(none)' OR ABS(g.RATE_VALUE - e.RATE_VALUE) < 0.005);   -- codeless terms match on value

-- ---------------------------------------------------------------- scorecards
CREATE OR REPLACE VIEW EVAL.SCORECARD_BY_DOCUMENT AS
SELECT FILE_NAME, DOC_KIND,
       COUNT_IF(OUTCOME IN ('EXACT','WRONG_VALUE','MISSED')) AS GOLD_FACTS,
       COUNT_IF(OUTCOME = 'EXACT') AS EXACT,
       COUNT_IF(OUTCOME = 'WRONG_VALUE') AS WRONG_VALUE,
       COUNT_IF(OUTCOME = 'MISSED') AS MISSED,
       COUNT_IF(OUTCOME = 'EXTRA (not in gold)') AS EXTRA,
       ROUND(COUNT_IF(OUTCOME = 'EXACT') / NULLIF(COUNT_IF(OUTCOME IN ('EXACT','WRONG_VALUE','MISSED')), 0) * 100, 1) AS RECALL_PCT,
       ROUND(COUNT_IF(OUTCOME = 'EXACT') / NULLIF(COUNT_IF(OUTCOME IN ('EXACT','WRONG_VALUE','EXTRA (not in gold)')), 0) * 100, 1) AS PRECISION_PCT
FROM EVAL.FACT_COMPARE GROUP BY ALL ORDER BY DOC_KIND, FILE_NAME;

CREATE OR REPLACE VIEW EVAL.SCORECARD AS
SELECT DOC_KIND, SUM(GOLD_FACTS) GOLD_FACTS, SUM(EXACT) EXACT, SUM(WRONG_VALUE) WRONG_VALUE, SUM(MISSED) MISSED, SUM(EXTRA) EXTRA,
       ROUND(SUM(EXACT) / NULLIF(SUM(GOLD_FACTS), 0) * 100, 1) AS RECALL_PCT,
       ROUND(SUM(EXACT) / NULLIF(SUM(EXACT) + SUM(WRONG_VALUE) + SUM(EXTRA), 0) * 100, 1) AS PRECISION_PCT
FROM EVAL.SCORECARD_BY_DOCUMENT GROUP BY ROLLUP (DOC_KIND)
ORDER BY DOC_KIND NULLS LAST;

CREATE OR REPLACE VIEW EVAL.HEADER_COMPARE AS
SELECT g.FILE_NAME,
       EQUAL_NULL(g.CONTRACT_ID, c.CONTRACT_ID) AS CONTRACT_ID_OK,
       EQUAL_NULL(g.PARENT_CONTRACT_ID, c.PARENT_CONTRACT_ID) AS PARENT_OK,
       EQUAL_NULL(g.LINE_OF_BUSINESS, c.LINE_OF_BUSINESS) AS LOB_OK,
       EQUAL_NULL(g.EFFECTIVE_DATE, c.EFFECTIVE_DATE) AS EFFECTIVE_DATE_OK,
       g.MEDICARE_LOCALITY IS NULL OR EQUAL_NULL(g.MEDICARE_LOCALITY, c.MEDICARE_LOCALITY) AS LOCALITY_OK,
       g.LESSER_OF_BILLED IS NULL OR EQUAL_NULL(g.LESSER_OF_BILLED, c.LESSER_OF_BILLED) AS LESSER_OF_OK,
       c.CONTRACT_ID AS EXTRACTED_CONTRACT_ID, c.PARENT_CONTRACT_ID AS EXTRACTED_PARENT, c.EFFECTIVE_DATE AS EXTRACTED_EFFECTIVE
FROM EVAL.GOLD_HEADER g JOIN CORE.CONTRACT c ON c.FILE_NAME = g.FILE_NAME;

-- Do the controls catch what extraction gets wrong? (every non-EXACT fact should be in the review queue)
CREATE OR REPLACE VIEW EVAL.CONTROL_COVERAGE AS
SELECT f.FILE_NAME, f.METHOD, f.CODE, f.SETTING, f.GOLD_VALUE, f.EXTRACTED_VALUE, f.OUTCOME,
       v.REVIEW_STATUS, ARRAY_TO_STRING(v.ISSUES, '; ') AS ISSUES,
       v.REVIEW_STATUS = 'NEEDS_REVIEW' AS CAUGHT_BY_CONTROLS
FROM EVAL.FACT_COMPARE f LEFT JOIN CORE.TERM_VALIDATION v ON v.TERM_ID = f.TERM_ID
WHERE f.OUTCOME IN ('WRONG_VALUE','EXTRA (not in gold)')
   OR (f.FILE_NAME LIKE '%RateLetter%' AND f.CODE = '99215');
