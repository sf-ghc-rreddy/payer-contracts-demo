-- 09_claims_repricing.sql : claim-level repricing (modifier + multiple-procedure rules) and underpayment detection
-- Synthetic claims. Payer errors planted on purpose (everything else is paid correctly, plus ~3% random noise):
--   * Acmecare never loaded Amendment 1  -> E&M paid at 125% (not 135%) and G2211 denied from 7/1/2026
--   * Acmecare pays multiple procedures 100/50/25, but its contract says 100/50/50
--   * Zephyrine pays 100/50/25 and its contract says 100/50/25 -> no false positives expected
--   * Quillon pays bilateral (-50) at 100% instead of Medicare's 150%
--   * Quillon never loaded the faxed rate notice -> 99497/99498 paid at 100% (not 115%) from 10/1/2026
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

-- ---------------------------------------------------------------- claim lines (837P-like)
CREATE OR REPLACE TABLE CORE.SAMPLE_CLAIM_LINE AS
WITH contracts AS (
  SELECT ROOT_CONTRACT_ID, LINE_OF_BUSINESS FROM CORE.AGREEMENT
), days AS (
  SELECT DATEADD(day, SEQ4() * 3, '2026-03-02'::DATE) AS DOS FROM TABLE(GENERATOR(ROWCOUNT => 92))
), em AS (            -- single-line office claims
  SELECT c.ROOT_CONTRACT_ID, d.DOS, x.CODE, NULL::STRING AS MODIFIERS, UNIFORM(1, 3, RANDOM(7)) AS UNITS
  FROM contracts c CROSS JOIN days d
  CROSS JOIN (SELECT column1 CODE FROM VALUES ('99212'),('99213'),('99214'),('99215'),('G2211'),('99396'),('36415'),
                                              ('93000'),('99497'),('99498')) x
  WHERE NOT (c.LINE_OF_BUSINESS <> 'MEDICARE_ADVANTAGE' AND x.CODE IN ('99497','99498'))
), surg_templates AS ( -- multi-line procedure claims
  SELECT * FROM VALUES
    -- template, line_no, code, modifiers
    ('KNEE_INJ_BIOPSY_LESION', 1, '20610', NULL), ('KNEE_INJ_BIOPSY_LESION', 2, '11102', NULL), ('KNEE_INJ_BIOPSY_LESION', 3, '17000', NULL),
    ('BILATERAL_KNEE_INJ',     1, '20610', '50'),
    ('ARTHROSCOPY_PLUS_INJ',   1, '29881', NULL), ('ARTHROSCOPY_PLUS_INJ', 2, '20610', NULL),
    ('TKA_WITH_ASSIST',        1, '27447', NULL), ('TKA_WITH_ASSIST', 2, '27447', '80'),
    ('KNEE_XRAY_READ',         1, '73562', '26')
    AS t(TEMPLATE, LINE_NO, CODE, MODIFIERS)
), occ AS (
  SELECT ROW_NUMBER() OVER (ORDER BY SEQ4()) AS N FROM TABLE(GENERATOR(ROWCOUNT => 12))
), surg AS (          -- 12 claims per template per contract, spread across the year
  SELECT c.ROOT_CONTRACT_ID,
         DATEADD(day, o.N * 22 + ABS(HASH(c.ROOT_CONTRACT_ID, t.TEMPLATE)) % 15, '2026-03-02'::DATE) AS DOS,
         t.TEMPLATE || '#' || o.N AS TEMPLATE_OCC, t.TEMPLATE, t.LINE_NO, t.CODE, t.MODIFIERS
  FROM contracts c CROSS JOIN occ o CROSS JOIN surg_templates t
  WHERE c.LINE_OF_BUSINESS <> 'MEDICAID' OR t.TEMPLATE IN ('KNEE_INJ_BIOPSY_LESION','BILATERAL_KNEE_INJ')
), lines AS (
  SELECT ROOT_CONTRACT_ID, DOS, 'EM' AS TEMPLATE, 1 AS LINE_NO, CODE, MODIFIERS, UNITS,
         ROOT_CONTRACT_ID || '|' || DOS || '|' || CODE AS CLAIM_KEY FROM em
  UNION ALL
  SELECT ROOT_CONTRACT_ID, DOS, TEMPLATE, LINE_NO, CODE, MODIFIERS, 1,
         ROOT_CONTRACT_ID || '|' || TEMPLATE_OCC FROM surg
)
SELECT 'CLM' || LPAD(DENSE_RANK() OVER (ORDER BY CLAIM_KEY), 7, '0') AS CLAIM_ID,
       'CLM' || LPAD(DENSE_RANK() OVER (ORDER BY CLAIM_KEY), 7, '0') || '-' || LINE_NO AS CLAIM_LINE_ID,
       LINE_NO, ROOT_CONTRACT_ID, TEMPLATE, CODE AS CPT_HCPCS, MODIFIERS, 'NON_FACILITY' AS SETTING, DOS, UNITS
FROM lines
QUALIFY ROW_NUMBER() OVER (PARTITION BY CLAIM_KEY, LINE_NO ORDER BY DOS) = 1;

-- ---------------------------------------------------------------- repricer: what the contract says each line should pay
CREATE OR REPLACE VIEW CORE.CLAIM_REPRICE AS
WITH pol AS (
  SELECT ROOT_CONTRACT_ID,
         MAX(IFF(ADJUSTMENT = 'MULT_PROC_SECOND_PCT', PCT, NULL))     AS MP2,
         MAX(IFF(ADJUSTMENT = 'MULT_PROC_THIRD_PLUS_PCT', PCT, NULL)) AS MP3,
         MAX(IFF(ADJUSTMENT = 'BILATERAL_PCT', PCT, NULL))            AS BILAT,
         MAX(IFF(ADJUSTMENT = 'ASSIST_SURG_PCT', PCT, NULL))          AS ASSIST,
         MAX(IFF(ADJUSTMENT = 'CO_SURGEON_PCT', PCT, NULL))           AS COSURG,
         ARRAY_AGG(DISTINCT BASIS)                                     AS POLICY_BASIS
  FROM CORE.PAYMENT_POLICY GROUP BY 1
), base AS (
  SELECT l.*, a.ALLOWED_AMOUNT AS BASE_ALLOWED, a.METHOD, a.TERM_ID, a.SOURCE_CONTRACT_ID, a.SECTION_REF, a.SOURCE_QUOTE,
         a.LESSER_OF_BILLED, a.DESCRIPTION,
         r.MULT_PROC_IND, r.BILAT_SURG_IND, r.ASST_SURG_IND, r.CO_SURG_IND,
         COALESCE(l.MODIFIERS, '') AS M,
         p.MP2, p.MP3, p.BILAT, p.ASSIST, p.COSURG, p.POLICY_BASIS
  FROM CORE.SAMPLE_CLAIM_LINE l
  JOIN CORE.ALLOWABLE_V a
    ON a.ROOT_CONTRACT_ID = l.ROOT_CONTRACT_ID AND a.CPT_HCPCS = l.CPT_HCPCS AND a.SETTING = l.SETTING
   AND EQUAL_NULL(a.MODIFIER, IFF(l.MODIFIERS IN ('26','TC'), l.MODIFIERS, NULL))
   AND l.DOS BETWEEN a.EFFECTIVE_START AND a.EFFECTIVE_END AND a.IS_PUBLISHED AND a.PRICING_STATUS = 'PRICED'
  LEFT JOIN REF.PFS_RVU r ON r.CPT_HCPCS = l.CPT_HCPCS AND EQUAL_NULL(r.MODIFIER, IFF(l.MODIFIERS IN ('26','TC'), l.MODIFIERS, NULL))
  JOIN pol p ON p.ROOT_CONTRACT_ID = l.ROOT_CONTRACT_ID
), adj AS (
  SELECT b.*,
         CASE WHEN M = '50' AND BILAT_SURG_IND = '1' THEN BILAT / 100 ELSE 1 END AS BILAT_FACTOR,
         CASE WHEN M IN ('80','81','82','AS') THEN IFF(ASST_SURG_IND = '1', 0, ASSIST / 100) ELSE 1 END AS ASSIST_FACTOR,
         CASE WHEN M = '62' AND CO_SURG_IND IN ('1','2') THEN COSURG / 100 ELSE 1 END AS COSURG_FACTOR,
         -- lines eligible for the multiple-procedure reduction (assistant lines are ranked separately)
         MULT_PROC_IND IN ('2','3') AND M NOT IN ('80','81','82','AS') AS MP_ELIGIBLE
  FROM base b
), ranked AS (
  SELECT a.*,
         IFF(MP_ELIGIBLE, ROW_NUMBER() OVER (PARTITION BY CLAIM_ID, MP_ELIGIBLE
                                             ORDER BY BASE_ALLOWED * BILAT_FACTOR DESC, LINE_NO), NULL) AS MP_RANK
  FROM adj a
)
SELECT CLAIM_ID, CLAIM_LINE_ID, LINE_NO, ROOT_CONTRACT_ID, TEMPLATE, CPT_HCPCS, MODIFIERS, DESCRIPTION, SETTING, DOS, UNITS,
       BASE_ALLOWED, METHOD, TERM_ID, SOURCE_CONTRACT_ID, SECTION_REF, SOURCE_QUOTE, LESSER_OF_BILLED,
       MULT_PROC_IND, BILAT_SURG_IND, ASST_SURG_IND, MP_RANK,
       CASE WHEN MP_RANK = 2 THEN MP2 / 100 WHEN MP_RANK >= 3 THEN MP3 / 100 ELSE 1 END AS MP_FACTOR,
       BILAT_FACTOR, ASSIST_FACTOR, COSURG_FACTOR,
       ROUND(BASE_ALLOWED * BILAT_FACTOR * ASSIST_FACTOR * COSURG_FACTOR
             * CASE WHEN MP_RANK = 2 THEN MP2 / 100 WHEN MP_RANK >= 3 THEN MP3 / 100 ELSE 1 END, 2) AS EXPECTED_PER_UNIT,
       ARRAY_TO_STRING(ARRAY_CONSTRUCT_COMPACT(
         'base $' || BASE_ALLOWED,
         IFF(BILAT_FACTOR <> 1, 'bilateral ' || BILAT || '%', NULL),
         IFF(M IN ('80','81','82','AS'), IFF(ASST_SURG_IND = '1', 'assistant not payable (Medicare indicator 1)', 'assistant ' || ASSIST || '%'), NULL),
         IFF(COSURG_FACTOR <> 1, 'co-surgeon ' || COSURG || '%', NULL),
         IFF(MP_RANK = 2, 'multiple procedure #2 at ' || MP2 || '%', NULL),
         IFF(MP_RANK >= 3, 'multiple procedure #' || MP_RANK || ' at ' || MP3 || '%', NULL)), ' x ') AS ADJUSTMENT_NOTE,
       POLICY_BASIS
FROM ranked;

-- ---------------------------------------------------------------- synthetic remittances (835-like) with planted payer errors
CREATE OR REPLACE TABLE CORE.SAMPLE_REMITTANCE AS
SELECT c.CLAIM_ID, c.CLAIM_LINE_ID, c.ROOT_CONTRACT_ID, c.CPT_HCPCS, c.MODIFIERS, c.DOS, c.UNITS,
       ROUND(c.BASE_ALLOWED * 1.9 * IFF(c.MODIFIERS = '50', 1.5, 1), 2) AS BILLED_PER_UNIT,
       ROUND(CASE
         WHEN c.SOURCE_CONTRACT_ID = 'ACM-COM-2026-0417-A1' AND c.CPT_HCPCS LIKE '992%'
           THEN c.EXPECTED_PER_UNIT * 125 / 135                                      -- amendment not loaded
         WHEN c.SOURCE_CONTRACT_ID = 'ACM-COM-2026-0417-A1' AND c.CPT_HCPCS = 'G2211' THEN 0  -- carve-out not loaded
         WHEN c.ROOT_CONTRACT_ID = 'ACM-COM-2026-0417' AND c.MP_RANK >= 3
           THEN c.EXPECTED_PER_UNIT * 25 / 50                                        -- payer applies 100/50/25
         WHEN c.ROOT_CONTRACT_ID = 'QSC-MA-2026-0093' AND c.MODIFIERS = '50'
           THEN c.EXPECTED_PER_UNIT / c.BILAT_FACTOR                                  -- bilateral paid at 100%
         WHEN c.ROOT_CONTRACT_ID = 'QSC-MA-2026-0093' AND c.SOURCE_CONTRACT_ID = 'QSC-MA-2026-0093-A1'
           THEN c.EXPECTED_PER_UNIT * 100 / 115                                      -- faxed notice not loaded
         WHEN UNIFORM(0, 100, RANDOM(11)) < 3 THEN c.EXPECTED_PER_UNIT * 0.9            -- random adjudication noise
         ELSE c.EXPECTED_PER_UNIT
       END, 2) AS PAID_ALLOWED_PER_UNIT
FROM CORE.CLAIM_REPRICE c;

-- ---------------------------------------------------------------- variance per claim line
CREATE OR REPLACE VIEW CORE.PAYMENT_VARIANCE AS
SELECT c.CLAIM_LINE_ID, c.CLAIM_ID, c.LINE_NO, c.ROOT_CONTRACT_ID, g.PAYER_NAME, c.TEMPLATE AS CLAIM_TYPE,
       c.CPT_HCPCS, c.MODIFIERS, c.DESCRIPTION, c.DOS, c.UNITS,
       r.PAID_ALLOWED_PER_UNIT,
       IFF(c.LESSER_OF_BILLED, LEAST(c.EXPECTED_PER_UNIT, r.BILLED_PER_UNIT), c.EXPECTED_PER_UNIT) AS EXPECTED_PER_UNIT,
       ROUND((IFF(c.LESSER_OF_BILLED, LEAST(c.EXPECTED_PER_UNIT, r.BILLED_PER_UNIT), c.EXPECTED_PER_UNIT)
              - r.PAID_ALLOWED_PER_UNIT) * c.UNITS, 2) AS VARIANCE,
       c.ADJUSTMENT_NOTE, c.MP_RANK, c.METHOD, c.SOURCE_CONTRACT_ID, c.SECTION_REF, c.SOURCE_QUOTE, c.TERM_ID,
       CASE WHEN r.PAID_ALLOWED_PER_UNIT = 0 AND c.EXPECTED_PER_UNIT > 0 THEN 'DENIED_OR_ZERO_PAID'
            WHEN ABS(IFF(c.LESSER_OF_BILLED, LEAST(c.EXPECTED_PER_UNIT, r.BILLED_PER_UNIT), c.EXPECTED_PER_UNIT)
                     - r.PAID_ALLOWED_PER_UNIT) < 0.01 THEN 'PAID_CORRECTLY'
            WHEN r.PAID_ALLOWED_PER_UNIT < c.EXPECTED_PER_UNIT THEN 'UNDERPAID'
            ELSE 'OVERPAID' END AS VARIANCE_STATUS,
       CASE WHEN c.MP_RANK >= 2 THEN 'MULTIPLE_PROCEDURE'
            WHEN c.MODIFIERS = '50' THEN 'BILATERAL'
            WHEN c.MODIFIERS IN ('80','81','82','AS') THEN 'ASSISTANT_SURGEON'
            WHEN c.MODIFIERS = '62' THEN 'CO_SURGEON'
            ELSE 'BASE_RATE' END AS RULE_APPLIED,
       pp.BASIS AS RULE_BASIS, pp.SECTION_REF AS RULE_SECTION, pp.SOURCE_QUOTE AS RULE_QUOTE,
       -- what to cite in an appeal: the payment-policy clause for modifier rules, else the rate clause
       COALESCE(IFF(pp.ADJUSTMENT IS NOT NULL, COALESCE(pp.SECTION_REF, 'Medicare payment policy (contract silent)'), NULL), c.SECTION_REF) AS CITE_SECTION,
       COALESCE(IFF(pp.ADJUSTMENT IS NOT NULL, COALESCE(pp.SOURCE_QUOTE, 'Medicare default: ' || pp.DESCRIPTION || ' ' || pp.PCT || '%'), NULL), c.SOURCE_QUOTE) AS CITE_QUOTE
FROM CORE.CLAIM_REPRICE c
JOIN CORE.SAMPLE_REMITTANCE r ON r.CLAIM_LINE_ID = c.CLAIM_LINE_ID
JOIN CORE.AGREEMENT g ON g.ROOT_CONTRACT_ID = c.ROOT_CONTRACT_ID
LEFT JOIN CORE.PAYMENT_POLICY pp
  ON pp.ROOT_CONTRACT_ID = c.ROOT_CONTRACT_ID
 AND pp.ADJUSTMENT = CASE WHEN c.MP_RANK = 2 THEN 'MULT_PROC_SECOND_PCT' WHEN c.MP_RANK >= 3 THEN 'MULT_PROC_THIRD_PLUS_PCT'
                          WHEN c.MODIFIERS = '50' THEN 'BILATERAL_PCT' WHEN c.MODIFIERS IN ('80','81','82','AS') THEN 'ASSIST_SURG_PCT'
                          WHEN c.MODIFIERS = '62' THEN 'CO_SURGEON_PCT' END;

-- ---------------------------------------------------------------- one claim, repriced line by line (app + agent)
CREATE OR REPLACE FUNCTION CORE.REPRICE_CLAIM(P_CLAIM_ID STRING)
RETURNS TABLE (LINE_NO INT, CPT_HCPCS STRING, MODIFIERS STRING, BASE_ALLOWED NUMBER(12,2), ADJUSTMENT_NOTE STRING,
               EXPECTED_PER_UNIT NUMBER(12,2), PAID_ALLOWED_PER_UNIT NUMBER(12,2), VARIANCE NUMBER(12,2), SECTION_REF STRING)
AS
$$
  SELECT c.LINE_NO, c.CPT_HCPCS, c.MODIFIERS, c.BASE_ALLOWED, c.ADJUSTMENT_NOTE,
         v.EXPECTED_PER_UNIT, v.PAID_ALLOWED_PER_UNIT, v.VARIANCE, c.SECTION_REF
  FROM CORE.CLAIM_REPRICE c JOIN CORE.PAYMENT_VARIANCE v ON v.CLAIM_LINE_ID = c.CLAIM_LINE_ID
  WHERE c.CLAIM_ID = P_CLAIM_ID
$$;
