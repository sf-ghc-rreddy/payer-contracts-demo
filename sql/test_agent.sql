-- Smoke test the agent (run with: snow sql -c demo --role PAYER_DEMO_ROLE --enable-templating NONE --format json -f sql/test_agent.sql)
SELECT TRY_PARSE_JSON(SNOWFLAKE.CORTEX.DATA_AGENT_RUN(
  'PAYER_CONTRACTS_DEMO.APP.PAYER_CONTRACT_AGENT',
  $${"messages":[{"role":"user","content":[{"type":"text","text":"How much has each payer underpaid us on multiple-procedure or bilateral claim lines, and what does each contract say the rule should be?"}]}]}$$,
  TRUE)):content AS RESP;
