# ShopQR

ShopQR lets printing shops display a unique QR code that routes customers to a digital print-order page. The current milestones cover shopkeeper onboarding, public shop discovery, and the first secure customer document upload step.

## Architecture

- `frontend/` — Next.js 15, React, TypeScript, Tailwind CSS
- `backend/` — Express, TypeScript, MongoDB/Mongoose, JWT cookie authentication
- QR values point to `NEXT_PUBLIC_APP_URL/shop/{publicShopCode}`. Public codes are random, non-sequential identifiers; MongoDB IDs are never placed in shop links.

## Features in this milestone

- Shopkeeper registration, login, logout, and protected dashboard
- bcrypt password hashing and HTTP-only JWT session cookie
- Validated one-shop-per-owner profile creation
- Secure random public shop codes and server-side QR PNG generation
- Copy, download, and print-friendly QR actions
- Public mobile shop page at `/shop/{publicShopCode}` with shop details, pricing, and active status
- Customer uploads for PDF, JPG, JPEG, and PNG files up to 10 MB, with signature validation, sanitized metadata, private local storage, and 24-hour expiry metadata
- Customer print options and order creation with human-friendly order numbers, secure tracking tokens, and `PENDING` status
- Shopkeeper order inbox with automatic refresh and status progression through `ACCEPTED`, `PRINTING`, `READY`, and `COMPLETED`
- Authenticated shopkeeper document downloads with shop/order ownership checks and private no-cache responses
- Customer order tracking at `/track` using the secure order number and tracking token
- Persisted order status history with timestamps for reliable tracking updates and future notifications
- Cookie-authenticated mutations protected by double-submit CSRF tokens and trusted-origin validation
- JWT claims validated with HS256, required identity claims, optional issuer/audience, and consistent cookie lifetime
- Login-specific IP and account throttling for repeated failed attempts
- Helmet, CORS, rate limiting, Zod request validation, central error responses

## Object storage and document retention

The document service now uses a storage abstraction so the application does not depend on direct filesystem calls across the codebase. The default local development adapter keeps uploads in a private folder under the backend. Production startup requires `STORAGE_PROVIDER=s3`, a bucket and region, and a private S3-compatible bucket; a configured custom endpoint must use HTTPS. Configure bucket public access blocking and least-privilege service credentials (or an instance role). Objects are uploaded private, and the application does not return signed download URLs to customers.

Files are stored with generated object keys such as `documents/{shopId}/{randomUuid}.pdf`. Original filenames are retained only as metadata in MongoDB, while the actual object key remains private. Uploads accept up to 10 PDF/JPEG/PNG files, with a 10 MB per-file limit, a 25 MB aggregate file payload limit, and at most two uploads being buffered concurrently by default. The retention window defaults to 24 hours and the cleanup scheduler runs hourly. A successful, caught-up cleanup run targets deletion within 25 hours of upload; provider errors, outages, or backlog can extend that time and must be monitored.

The document cleanup job is idempotent: it scans expired document metadata in batches, deletes the matching storage object, removes the Mongo document, and retries failures after the lease expires. Failures emit structured error logs without storage paths; configure host log alerting for `document_cleanup_item_failed` and `document_storage_legacy_key_requires_manual_repair`. Legacy storage names are migrated only when they match the current generated key format; other records require a verified manual mapping. In a multi-instance deployment, a shared scheduler or cron job should be used instead of relying solely on an in-process timer.

## Local setup

1. Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env.local`.
2. Set `MONGODB_URI` to a local MongoDB or Atlas connection string and replace `JWT_SECRET` with a random 32+ character secret.
3. Set `STORAGE_PROVIDER=local` for local development and optionally configure S3 values only for production.
4. Install packages: `npm install`
5. In separate terminals run `npm run dev:backend` and `npm run dev:frontend`.
6. Open `http://localhost:3000/shopkeeper/register`.

Required environment variables are documented in both `.env.example` files. Keep real environment files out of source control.

## API overview

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/shops`, `GET /api/shops/me`, `GET /api/shops/me/qr`
- `GET /api/public/shops/:publicShopCode`
- `POST /api/public/shops/:publicShopCode/documents` using multipart field `document`
- `POST /api/public/shops/:publicShopCode/orders`
- Authenticated shopkeeper endpoints: `GET /api/shops/me/orders` and `PATCH /api/shops/me/orders/:orderNumber/status`
- Authenticated document endpoint: `GET /api/shops/me/orders/:orderNumber/document`
- Customer tracking endpoint: `GET /api/public/orders/:orderNumber?trackingToken=...`
- CSRF token endpoint: `GET /api/auth/csrf`; the frontend sends the returned token in `X-CSRF-Token` for authenticated mutations

All success responses use `{ "success": true, "data": ... }`; failures use `{ "success": false, "message": "..." }`.

## Tests and deployment

Run `npm test` to exercise registration, session authorization, shop creation, public shop lookup and privacy filtering, document upload validation, order creation, shopkeeper inbox access, status updates, unique-code shape, and QR URL generation. MongoDB Memory Server downloads a MongoDB test binary on its first run.

Deploy the frontend to Vercel and the API to Render. Use MongoDB Atlas in production, set both public URLs to their deployed HTTPS origins, configure `TRUST_PROXY_HOPS=2` for Render's Cloudflare and load-balancer path, and set `STORAGE_PROVIDER=s3` with private bucket settings. Production startup fails if those storage and proxy settings are missing. Configure `JWT_ISSUER`, `JWT_AUDIENCE`, and `COOKIE_SAME_SITE` consistently, and use a strong production JWT secret. Set `COOKIE_SAME_SITE=none` only when frontend and API are on different sites and HTTPS is enabled. Rate-limit counters use process memory; the pilot requires one backend instance. If scaling to multiple instances, configure a shared rate-limit store and shared cleanup scheduler first.
