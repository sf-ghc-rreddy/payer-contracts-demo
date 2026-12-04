#!/usr/bin/env bash
# Build the whole demo from scratch in a Snowflake account.
# Usage: SNOW_CONN=demo bash scripts/deploy_all.sh
# Admin steps (00, 12) run as ACCOUNTADMIN; everything else runs as the least-privilege PAYER_DEMO_ROLE.
set -euo pipefail
cd "$(dirname "$0")/.."
CONN="${SNOW_CONN:-demo}"
ROLE="PAYER_DEMO_ROLE"
run()       { echo "==> $1"; snow sql -c "$CONN" --role "$ROLE" --enable-templating NONE -f "$1" > /dev/null; }
run_admin() { echo "==> $1 (admin)"; snow sql -c "$CONN" --role ACCOUNTADMIN --enable-templating NONE -f "$1" > /dev/null; }
put()       { snow sql -c "$CONN" --role "$ROLE" -q "PUT 'file://$PWD/$1' $2 AUTO_COMPRESS=FALSE OVERWRITE=TRUE" > /dev/null; }

# 0. local assets: CMS RVU26D file + fictional contract PDFs
if [ ! -f data/rvu26d/PPRRVU2026_Oct_nonQPP.csv ]; then
  mkdir -p data/rvu26d
  curl -sSL -A "Mozilla/5.0" -o data/rvu26d.zip https://www.cms.gov/files/zip/rvu26d-updated-08-26-2026.zip
  unzip -o -q data/rvu26d.zip -d data/rvu26d
fi
[ -d .venv ] || { python3 -m venv .venv && .venv/bin/pip install -q reportlab pypdfium2 pillow; }
.venv/bin/python scripts/generate_contracts.py

# 1. admin: least-privilege role
run_admin sql/00_admin_setup.sql

# 2. objects + reference data
run sql/01_setup.sql
for f in PPRRVU2026_Oct_nonQPP.csv GPCI2026.csv; do put "data/rvu26d/$f" @PAYER_CONTRACTS_DEMO.RAW.CMS_STAGE; done
run sql/02_reference_data.sql

# 3. contracts (the Zephyrine rate letter is held back for the live demo)
for f in contracts/*.pdf; do
  case "$f" in *RateLetter*) continue ;; esac
  put "$f" @PAYER_CONTRACTS_DEMO.RAW.CONTRACT_STAGE
done

# 4. pipeline objects, then a first full run (parse + extract + price)
run sql/03_extraction_pipeline.sql
run sql/04_allowable_engine.sql
run sql/05_automation.sql
echo "==> first pipeline run"
snow sql -c "$CONN" --role "$ROLE" -q "CALL PAYER_CONTRACTS_DEMO.CORE.RUN_PIPELINE()"
snow sql -c "$CONN" --role "$ROLE" -q "ALTER TASK PAYER_CONTRACTS_DEMO.CORE.CONTRACT_PIPELINE_TASK RESUME" > /dev/null

# 5. sample data, claims repricing, consumption layer, eval
run sql/06_sample_utilization.sql
run sql/07_claims_repricing.sql
run sql/08_semantic_view.sql
run sql/09_search_and_agent.sql
run sql/10_accuracy_eval.sql
(cd streamlit && snow streamlit deploy -c "$CONN" --role "$ROLE" --replace > /dev/null && echo "==> streamlit deployed")

# 6. admin: CoWork visibility + read-only analyst persona
run_admin sql/12_cowork.sql

echo
snow sql -c "$CONN" --role "$ROLE" -q "SELECT * FROM PAYER_CONTRACTS_DEMO.EVAL.SCORECARD"
echo "Done. Live demo: bash scripts/upload_contract.sh contracts/ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf"
