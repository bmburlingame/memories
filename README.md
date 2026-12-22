# Photo Vault

Private photo and video vault. Phase 1 includes an installable web app and a React Native app: sign in, upload from the phone, browse a date-sorted timeline, view an item, and move items to Trash without destroying originals.

The web app stays at https://dbiyqheqrj3oo.cloudfront.net. The mobile app talks to the same API and Cognito account.

## What Phase 1 includes

- Single user, Cognito email and password, self-registration off, no app MFA
- Timeline, albums, search, favorites, and full-screen viewer on web and mobile
- Upload from the mobile app
- Trash and duplicate review on the web app
- People on the web app: faces found by the scan are grouped, and a name applies to matching photos now and later
- Delete moves items to Trash. On the web app, Trash can also delete them forever; the locked backup copy is kept
- Processing placeholders on the timeline until a thumbnail exists
- Uploads are scanned for labels, objects, and text. Local review uses a labeled development scan; deployed processing uses Amazon Rekognition
- A file that is already in the vault, including Trash, is refused before it is sent. Near-duplicates are stored, linked to a canonical image, and hidden from the timeline
- The vault remembers which files each phone uploaded (name and time taken), so the Upload page can hide or mark them
- Themes, sharing, and multi-user chooser UI are out of scope. Assets start as `folderId=UNFILED` until added to an album

## Mobile app

The web app stays available. The React Native app reads photos and videos stored on the phone, including items saved from Google Photos into the device library.

```bash
npm run dev:mobile
```

Open the project in Expo Go, or press `i` for the iOS simulator. Sign in with the same Cognito account as the web app. The first Upload visit asks for photo-library permission.

A paid Apple Developer account is only required later for a TestFlight or App Store build. Expo Go is enough to test on your phone now.

Cloud-only Google Photos items that were never saved to the phone still need to be downloaded or shared into the device library first.

## Local review (no AWS)

```bash
npm install
npm run dev
```

Open http://localhost:5173, or http://localhost:5174 if 5173 is already taken. Local review mode accepts any email and password. The local API keeps metadata in memory.

```bash
npm test
npm run tf:validate
```

## Repository layout

```
apps/web           React + Vite PWA
apps/mobile        Expo React Native app for iPhone and Android
apps/api           HTTP API Lambda
apps/processing    Step Functions worker (container image, sharp + libheif)
packages/shared    Shared types and key helpers
infra/backup       us-west-2 Object Lock backup bucket (own state)
infra/app          us-east-1 application stack
scripts/           AWS login, user creation, Terraform validate
tests/             Duplicate, trash, timeline, IAM policy tests
```

## People

The scan indexes faces in an Amazon Rekognition collection (`photovault-faces`) and matches each new face against the ones already seen. The collection holds face signatures, not images. Giving two groups the same name combines them. Names are part of each asset's search text, so search finds them on web and mobile.

After deploying face matching for the first time, run `./scripts/backfill-faces.sh` to check photos that were scanned earlier. It is safe to run again.

There is no face detector in local review. File names stand in for one: `person-a-person-b-beach.jpg` has two faces, and `person-a` matches in every other file.

## Uploading

Upload from the mobile app. The web app has no Upload page. The earlier web upload, Google Photos picker, and Android share-target modules are still in `apps/web/src` with their tests, but nothing in the web app uses them.

## AWS deploy

The backup and app stacks are already applied. Redeploy only after you approve the change.

Deploy style matches the other apps: repo-local `.env.aws.local`, `AWS_PROFILE`, optional `AWS_ACCOUNT_ID` guard, and `./scripts/aws-login.sh`.

1. Copy `.env.aws.local.example` to `.env.aws.local` and set `AWS_PROFILE` (and `AWS_ACCOUNT_ID` once you know it).
2. `./scripts/aws-login.sh`
3. State is still local. The S3 backend blocks in `infra/*/versions.tf` are commented out.
4. Backup root first (`us-west-2`), then the app root (`us-east-1`).
5. Build and publish artifacts: API zip, processing image, PWA files to the site bucket, CloudFront invalidation.
6. The mobile app needs the API build that returns signed derived URLs. CloudFront cookies are enough for the web app, but the native app loads thumbs and previews from those signed URLs.

## Create your user

Self-registration is disabled. After the app stack exists:

```bash
./scripts/create-user.sh you@example.com 'a-strong-password'
```

The password must be at least 10 characters and include uppercase, lowercase, a number, and a symbol. Sign in with that email and password. Phase 1 does not use TOTP or passkeys.

## Break-glass

Application roles cannot delete backup versions. The backup bucket policy denies `s3:DeleteObject` and `s3:DeleteObjectVersion` to every principal except `photovault-break-glass`. On the originals bucket, only the API role and break-glass can erase object versions, and the API does so only for items already in Trash.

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
- "Delete forever" erases every version of the original and derived files, the face signatures, and the catalog rows. The backup copy stays under Object Lock, does not expire, and can only be removed with break-glass. DynamoDB point-in-time recovery holds the old rows for up to 35 days
