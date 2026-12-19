# Photo Vault

Private photo and video vault. Phase 1 is an installable PWA: sign in, upload, browse a date-sorted timeline, view an item, and move items to Trash without destroying originals.

**Apply and deploy have not been run.** This repository contains the application and Terraform, but no AWS resources were created.

## What Phase 1 includes

- Single user, Cognito email and password, self-registration off, no app MFA
- Timeline, full-screen viewer, upload queue, trash
- Soft delete only. Originals stay in S3. There is no permanent-delete control
- Processing placeholders on the timeline until a thumbnail exists
- Folders UI, themes, search, AI, sharing, and multi-user are out of scope. Every asset is `folderId=UNFILED`, and the enrich step is present but disabled

## Local review (no AWS)

```bash
npm install
npm run dev
```

Open http://localhost:5173. Local review mode accepts any email and password. The local API keeps metadata in memory.

```bash
npm test
npm run tf:validate
```

## Repository layout

```
apps/web           React + Vite PWA
apps/api           HTTP API Lambda
apps/processing    Step Functions worker (container image, sharp + libheif)
packages/shared    Shared types and key helpers
infra/backup       us-west-2 Object Lock backup bucket (own state)
infra/app          us-east-1 application stack
scripts/           AWS login, user creation, Terraform validate
tests/             Duplicate, trash, timeline, IAM policy tests
```

## AWS deploy (do this only after you approve apply)

Deploy style matches the other apps: repo-local `.env.aws.local`, `AWS_PROFILE`, optional `AWS_ACCOUNT_ID` guard, and `./scripts/aws-login.sh`.

1. Copy `.env.aws.local.example` to `.env.aws.local` and set `AWS_PROFILE` (and `AWS_ACCOUNT_ID` once you know it).
2. `./scripts/aws-login.sh`
3. Bootstrap remote state only after you approve it. The S3 backend blocks in `infra/*/versions.tf` are commented out. Do not create the state bucket until then.
4. Backup root first (`us-west-2`):

```bash
cd infra/backup
cp terraform.tfvars.example terraform.tfvars   # fill in account IDs
terraform init
terraform plan
# terraform apply   # wait for explicit approval
```

5. App root (`us-east-1`), using backup outputs:

```bash
cd infra/app
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
# terraform apply   # wait for explicit approval
```

6. Build and publish artifacts only after apply is approved: API zip, processing image, PWA files to the site bucket, CloudFront invalidation.
7. Set `cookie_domain` and `cors_origins` to the CloudFront domain and apply again if those values were empty on the first pass.

Nothing in this README has been applied.

## Create your user

Self-registration is disabled. After the app stack exists:

```bash
./scripts/create-user.sh you@example.com 'a-strong-password'
```

Sign in with that email and password. Phase 1 does not use TOTP or passkeys.

## Break-glass

Application roles cannot delete originals or backup versions. The originals and backup bucket policies deny `s3:DeleteObject` and `s3:DeleteObjectVersion` to every principal except `photovault-break-glass`.

That role:

- Trusts the account root
- Requires MFA (`aws:MultiFactorAuthPresent = true`)
- Can read, list, and delete original or backup versions, and can bypass governance retention on the backup bucket

App sign-in MFA stays off. Break-glass AWS MFA stays on. Use this role only to recover from an operational mistake, then stop using it.

## Restore a file from backup

Backup copies live in `us-west-2`, Glacier Deep Archive, with Object Lock governance retention of 365 days. They are not instantly viewable.

1. Find the original key, for example `originals/2026/12/<assetId>.heic`. Keys use the upload month and never change.
2. Start a restore of that object version from Deep Archive (standard retrieval is hours, not seconds).
3. After the restore finishes, copy the object back to the originals bucket with the same key if the live object is missing. Do not invent a new key.
4. If the catalog row is in Trash, restore it in the app. If the row is missing, recreate metadata only after the original is back.

Delete-marker replication is off, so hiding or versioning accidents on the live bucket do not automatically punch through to backup.

## Storage rules

- Originals: versioned, Intelligent-Tiering, `originals/{yyyy}/{mm}/{assetId}.{ext}` from the upload date, `If-None-Match` so objects are not overwritten
- Backup: separate Terraform root, Object Lock, Deep Archive, cross-region replication
- Derived: thumbs, previews, posters, proxies. Regenerable. Not backed up
- App delete sets `deletedAt` and rewrites listing keys from `LIVE#…` to `TRASH#…`. S3 is untouched
