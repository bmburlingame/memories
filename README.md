# Photo Vault

Private photo and video vault. Phase 1 includes an installable web app and a React Native app: sign in, upload, browse a date-sorted timeline, view an item, and move items to Trash without destroying originals.

The web app stays at https://dbiyqheqrj3oo.cloudfront.net. The mobile app talks to the same API and Cognito account.

## What Phase 1 includes

- Single user, Cognito email and password, self-registration off, no app MFA
- Timeline, full-screen viewer, upload queue, trash
- Soft delete only. Originals stay in S3. There is no permanent-delete control
- Processing placeholders on the timeline until a thumbnail exists
- Uploads are scanned for labels, objects, and text. Local review uses a labeled development scan; deployed processing uses Amazon Rekognition
- Exact and near-duplicate uploads are stored, linked to a canonical image, and hidden from the timeline
- Folders UI, themes, sharing, and multi-user chooser UI are out of scope. Every asset is `folderId=UNFILED`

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

## Upload from Google Photos on your phone

The Upload page still has **Add photos and videos** for files already on the device.

**Android:** install Photo Vault, open Google Photos, select items, tap Share, and choose Photo Vault. The share sheet delivers the files into the same upload queue (waiting, uploading, saved, duplicate, failed/retry).

**iPhone:** the system file picker does not show the Google Photos library, and the share-target path is not reliable. Tap **Google Photos** on the Upload page, pick items in Google Photos, and Photo Vault downloads those items into the same queue. After AWS deploy, files larger than about 5.5 MB cannot come through that download path because of the API response limit. For large videos, share them from the Google Photos app on Android, or upload the original file.

### One-time Google Cloud setup

The in-app button needs a browser OAuth client. Local file upload and Android sharing work without it. If `VITE_GOOGLE_PHOTOS_CLIENT_ID` is missing, the button stays visible and says setup is not configured yet.

1. In [Google Cloud Console](https://console.cloud.google.com/), create or select a project.
2. Enable **Photos Picker API**. Do not use the deprecated Library API for listing the whole library. The similarly named “Google Picker API” is a different product.
3. Configure the OAuth consent screen. Add the scope `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`.
4. Create an OAuth client of type **Web application**.
5. Add Authorized JavaScript origins:
   - `http://localhost:5173`
   - `http://localhost:5174`
   - the future CloudFront origin, for example `https://dxxxxx.cloudfront.net`
6. Add Authorized redirect URIs for the phone OAuth fallback:
   - `http://localhost:5173/upload`
   - `http://localhost:5174/upload`
   - `https://dxxxxx.cloudfront.net/upload`
7. Copy the client ID into `apps/web/.env.local` as `VITE_GOOGLE_PHOTOS_CLIENT_ID=...` and restart the web app. See `.env.example`.

App sign-in MFA stays off. This Google consent is only for picking Photos items.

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
