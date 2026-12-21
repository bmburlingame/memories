#!/bin/sh
# Creates the single Photo Vault Cognito user. Self-registration is off.
# Usage: ./scripts/create-user.sh you@example.com 'a-strong-password'
# Password: at least 10 characters, with uppercase, lowercase, a number, and a symbol.
set -eu
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
. ./scripts/aws-env.sh
verify_aws_account

EMAIL="${1:-}"
PASSWORD="${2:-}"
if [ -z "$EMAIL" ] || [ -z "$PASSWORD" ]; then
  echo "Usage: $0 email password" >&2
  exit 1
fi

POOL_ID="$(terraform -chdir=infra/app output -raw cognito_user_pool_id)"
aws cognito-idp admin-create-user \
  --user-pool-id "$POOL_ID" \
  --username "$EMAIL" \
  --user-attributes Name=email,Value="$EMAIL" Name=email_verified,Value=true \
  --temporary-password "$PASSWORD" \
  --message-action SUPPRESS

aws cognito-idp admin-set-user-password \
  --user-pool-id "$POOL_ID" \
  --username "$EMAIL" \
  --password "$PASSWORD" \
  --permanent

echo "Created Cognito user $EMAIL"
