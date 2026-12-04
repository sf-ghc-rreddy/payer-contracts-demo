-- 99_demo_reset.sql : put the demo back to its "before live upload" state.
-- Removes the Zephyrine rate letter (the live-demo document) and all review decisions,
-- so you can upload it again in front of the audience.
-- Run: snow sql -c demo -f sql/99_demo_reset.sql
USE ROLE PAYER_DEMO_ROLE;
USE WAREHOUSE DEMOXS;
USE DATABASE PAYER_CONTRACTS_DEMO;

SET F = 'ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf';

REMOVE @RAW.CONTRACT_STAGE/ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf;
ALTER STAGE RAW.CONTRACT_STAGE REFRESH;

DELETE FROM CORE.TERM_REVIEW;
DELETE FROM CORE.RATE_TERM WHERE FILE_NAME = $F;
DELETE FROM CORE.CONTRACT  WHERE FILE_NAME = $F;
DELETE FROM RAW.EXTRACTION WHERE FILE_NAME = $F;
DELETE FROM RAW.PARSED_DOCUMENT WHERE FILE_NAME = $F;

-- drain the stream so the REMOVE event does not trigger the task
CREATE OR REPLACE TEMPORARY TABLE _DRAIN AS SELECT * FROM RAW.CONTRACT_STAGE_STREAM;
INSERT INTO _DRAIN SELECT * FROM RAW.CONTRACT_STAGE_STREAM;

CALL CORE.BUILD_ALLOWABLES();

SELECT 'reset complete' AS STATUS,
       (SELECT COUNT(*) FROM CORE.CONTRACT) AS DOCUMENTS,
       (SELECT COUNT(*) FROM CORE.REVIEW_QUEUE) AS NEEDS_REVIEW;
