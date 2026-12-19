#!/bin/sh
# Initializes both Terraform roots with the remote backend disabled and runs
# validate. Never applies or creates AWS resources.
set -eu
cd "$(dirname "$0")/.."

if [ ! -f dist-lambda/api.zip ]; then
  mkdir -p dist-lambda
  echo placeholder > dist-lambda/placeholder.txt
  (cd dist-lambda && zip -q api.zip placeholder.txt)
fi

terraform fmt -recursive infra

terraform -chdir=infra/backup init -backend=false -input=false
terraform -chdir=infra/backup validate

terraform -chdir=infra/app init -backend=false -input=false
terraform -chdir=infra/app validate

echo "Terraform validate succeeded for infra/backup and infra/app."
