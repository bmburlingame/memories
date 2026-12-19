# Photo Vault Terraform

Two roots, applied only after explicit approval:

1. `infra/backup` in `us-west-2` — Object Lock backup bucket, own state.
2. `infra/app` in `us-east-1` — site, originals, derived, CloudFront, Cognito, API, DynamoDB, processing, replication.

S3 remote state is documented in each `versions.tf` and is **not** created by this repo. Local state is used for `fmt` / `validate` / optional `plan`.

This tree has not been applied. See the project README for deploy steps.
