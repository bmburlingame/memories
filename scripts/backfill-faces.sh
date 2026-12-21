#!/bin/sh
# Looks for faces in library items that were scanned before face matching existed.
# Runs one at a time so photos of the same individual land in the same group. Safe to run again.
set -eu
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
. ./scripts/aws-env.sh
verify_aws_account

TABLE="${TABLE_NAME:-photovault}"
OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT

aws dynamodb query --table-name "$TABLE" --index-name gsi1 \
  --key-condition-expression 'gsi1pk = :p' \
  --expression-attribute-values '{":p":{"S":"LIVE#ALL"}}' \
  --query 'Items[].assetId.S' --output text | tr '\t' '\n' | while read -r id; do
  [ -n "$id" ] || continue
  error="$(aws lambda invoke --function-name photovault-processing --cli-binary-format raw-in-base64-out \
    --payload "{\"step\":\"scan_faces\",\"assetId\":\"$id\"}" --query FunctionError --output text "$OUT")"
  if [ "$error" = "None" ]; then cat "$OUT"; else printf 'FAILED %s: ' "$id"; cat "$OUT"; fi
  echo
done
