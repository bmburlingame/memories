#!/bin/sh
# Signs the Photo Vault AWS profile in through the AWS Console in your browser.
# Temporary credentials stay scoped to this profile.
set -eu
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
. ./scripts/aws-env.sh

aws configure set region "$AWS_REGION" --profile "$AWS_PROFILE"

echo "Signing in profile '$AWS_PROFILE' (region $AWS_REGION)..."
aws login --profile "$AWS_PROFILE"

echo
echo "Signed in as:"
aws sts get-caller-identity --profile "$AWS_PROFILE" --output table
echo "Tip: copy the Account value into AWS_ACCOUNT_ID in .env.aws.local so deploys refuse any other account."
