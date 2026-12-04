#!/usr/bin/env bash
# Upload one or more contract PDFs to the stage. The task picks them up within ~1 minute.
# Usage: bash scripts/upload_contract.sh contracts/ZHP_Commercial_HMO_Tessaly_RateLetter_A1.pdf
set -euo pipefail
CONN="${SNOW_CONN:-demo}"
ROLE="PAYER_DEMO_ROLE"
for f in "$@"; do
  snow sql -c "$CONN" --role "$ROLE" -q "PUT 'file://$(cd "$(dirname "$f")" && pwd)/$(basename "$f")' @PAYER_CONTRACTS_DEMO.RAW.CONTRACT_STAGE AUTO_COMPRESS=FALSE OVERWRITE=TRUE"
done
snow sql -c "$CONN" --role "$ROLE" -q "ALTER STAGE PAYER_CONTRACTS_DEMO.RAW.CONTRACT_STAGE REFRESH"
echo "Uploaded. Watch: select * from PAYER_CONTRACTS_DEMO.CORE.PIPELINE_RUN_LOG order by started_at desc;"
