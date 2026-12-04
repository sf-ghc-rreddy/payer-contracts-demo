-- 00_admin_setup.sql : one-time account setup, run by an administrator.
-- Creates a least-privilege role that owns everything in this demo. Everything after this file runs as that role.
-- Run: snow sql -c demo -f sql/00_admin_setup.sql
USE ROLE ACCOUNTADMIN;

CREATE ROLE IF NOT EXISTS PAYER_DEMO_ROLE COMMENT = 'Owns the PAYER_CONTRACTS_DEMO database and its pipeline';
GRANT ROLE PAYER_DEMO_ROLE TO ROLE SYSADMIN;

-- object creation + scheduled pipeline
GRANT CREATE DATABASE ON ACCOUNT TO ROLE PAYER_DEMO_ROLE;
GRANT EXECUTE TASK ON ACCOUNT TO ROLE PAYER_DEMO_ROLE;

-- compute (change DEMOXS if you use a different warehouse)
GRANT USAGE, OPERATE ON WAREHOUSE DEMOXS TO ROLE PAYER_DEMO_ROLE;

-- Cortex AI functions, Cortex Search and Cortex Agents
GRANT DATABASE ROLE SNOWFLAKE.CORTEX_USER TO ROLE PAYER_DEMO_ROLE;

-- let the person running the demo use the role
SET ME = CURRENT_USER();
GRANT ROLE PAYER_DEMO_ROLE TO USER IDENTIFIER($ME);
