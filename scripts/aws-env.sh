# Sourced by Photo Vault AWS helper scripts.
# Loads repo-local .env.aws.local so this project stays on its own profile.

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [ -f "$ROOT_DIR/.env.aws.local" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT_DIR/.env.aws.local"
  set +a
fi

if [ -z "${AWS_PROFILE:-}" ]; then
  echo "No AWS_PROFILE set. Copy .env.aws.local.example to .env.aws.local and set AWS_PROFILE and AWS_REGION." >&2
  exit 1
fi

export AWS_PROFILE
AWS_REGION="${AWS_REGION:-us-east-1}"
export AWS_REGION
export AWS_DEFAULT_REGION="$AWS_REGION"

verify_aws_account() {
  if ! CALLER_ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)"; then
    echo "AWS credentials are not active for profile '${AWS_PROFILE}'." >&2
    echo "Run: ./scripts/aws-login.sh" >&2
    exit 1
  fi

  if [ -n "${AWS_ACCOUNT_ID:-}" ] && [ "$CALLER_ACCOUNT" != "$AWS_ACCOUNT_ID" ]; then
    echo "Signed-in account $CALLER_ACCOUNT does not match AWS_ACCOUNT_ID=$AWS_ACCOUNT_ID. Aborting." >&2
    exit 1
  fi

  export CALLER_ACCOUNT
}
