# ShopQR — Final Application Audit Report

**Audit date:** 15 December 2026  
**Scope:** Read-only source/configuration review and safe local verification. No application source files were changed.  
**Repository state:** The workspace has no Git metadata, so a commit/revision and clean/dirty source baseline could not be established. Environment files exist; their values were deliberately not read or reproduced. A private upload directory exists; document contents were not inspected.

## 1. Executive Summary

ShopQR is an early print-order MVP built around public shop QR links, customer document submission, server-calculated estimates, a shopkeeper inbox, status tracking, and private document storage. The central workflow is implemented in both API and UI, including multi-document orders and shop-specific ownership checks on shopkeeper downloads.

The code does not support every workflow suggested in the README. PDFs are not previewed in the customer UI; the preview opens a placeholder. There is no AT_SHOP/REMOTE mode, order search/filter/pagination, business analytics, shop profile editing, or customer account. The shopkeeper UI can confirm the estimated price but offers no way to edit it even though the API can accept a final price.

The most serious verified operational risk is document retention. A MongoDB TTL index can remove expired document metadata before the slower application cleanup scheduler finds it. Because cleanup needs that metadata to find and delete the file from local/S3 storage, stored documents can be orphaned and retained beyond the advertised period. The scheduler is also in-process and runs only after its interval elapses.

**Verdict:** Suitable for local development and controlled internal testing after the build/type errors are resolved. Not ready for a real-shop pilot with real customer documents until retention, public upload abuse controls, final-price UI, and deployment operations are addressed and validated. Public production launch is not supported by the evidence reviewed.

## 2. Product Overview

ShopQR aims to replace ad hoc messaging of print files with a QR-linked order workflow. A shopkeeper registers, creates a profile and per-page rates, displays a generated QR code, and receives customer orders in an inbox. Customers open a shop-specific public page, select documents and print options, submit an order, and track status with an order number plus secret token.

This model is relevant to photocopy/print shops, cyber/document service shops, and student-facing services. The code is generic; it contains no specialized canteen, cyber-cafe, or campus workflow. No customer research, adoption, revenue, or market validation was found in the repository.

## 3. Application Features & Completion Matrix

“Implemented” means a corresponding path exists in the code. “Partial” means meaningful code exists but the requested experience/control is incomplete. “Missing” means no supporting implementation was found in the reviewed repository.

| Capability | Status | Evidence / limits |
|---|---|---|
| Public shop URL and QR access | Implemented | `shopService.shopUrl/getShopQr`, `publicCodes.ts`, `QrPanel`; route is `/shop/{publicShopCode}`. |
| Public shop details and active-state display | Implemented | `publicShopRoutes.ts`, `frontend/app/shop/[publicShopCode]/page.tsx`; inactive shops reject upload/order creation. |
| Single PDF/image upload | Implemented | `documentRoutes.ts`, `documentService.saveDocument`; PDF/JPEG/PNG, 10 MiB each. |
| Multiple customer uploads | Implemented | Customer selects multiple files; API accepts up to configured file count. UI sends them as separate concurrent requests. |
| PDF preview | Partial | In `PublicShopPage`, PDF preview explicitly displays “PDF preview is not available yet.” |
| Image preview | Implemented | Local object URL preview; browser-side only. |
| Multiple files grouped in one order | Implemented | `orderService.createOrder` resolves and stores document references; inbox populates document metadata. |
| PDF page count | Implemented | `documentService.estimatePageCount` parses PDF with pdf-lib. No explicit maximum page count. |
| Image page count | Partial | Every accepted image is treated as one page; dimensions/layout are not estimated. |
| B&W/colour and copy options | Implemented | Customer UI and API schema support colour choice and copies; one mode/copy count applies to all documents. |
| A4/A3 and duplex options | Partial | Options are captured and displayed, but do not affect price and no print transformation is performed. |
| Server-side estimate | Implemented | `pricingService.calculateOrderPrice`: total pages × shop rate × copies. |
| Order creation and success screen | Implemented | `orderRoutes.ts`, `PublicShopPage.submitOrder`. |
| Customer tracking | Implemented | `orderRoutes.ts` verifies order number plus SHA-256 token hash; UI polls every 15 seconds. |
| Customer final-price display | Implemented | Tracking displays final price if set, otherwise estimate. |
| Friendly upload/order errors | Partial | Input and API errors are surfaced, but upload failures can leave successful concurrent uploads unreferenced. |
| AT_SHOP / REMOTE print mode | Missing | No mode field, UI, API, or model support found. |
| Shopkeeper registration/login/logout | Implemented | `authRoutes.ts`, `authService.ts`, `AuthForm.tsx`. |
| Shop profile create/read | Implemented | `shopRoutes.ts`, `shopService.createShop`; one profile per owner. |
| Shop profile edit | Missing | No update route or UI found. |
| Unique shop code and QR generation | Implemented | Random public code; QR PNG generated from public URL. |
| Inbox and order details | Implemented | `shopOrderRoutes.ts`, `OrdersPanel.tsx`; displays document names, options, price, and status. |
| Order history/search/filter/pagination | Partial | API returns latest 100 orders, with no paging/search/filter controls. No separate history view. |
| Final price confirmation | Partial | API allows setting a final price; dashboard offers “Confirm estimated” only and no edit field. |
| Order status progression | Partial | API validates forward progression and cancellation; UI presents forward actions but no cancel control. Tracking does not render a cancelled state in its step list. |
| Print Now / reprint | Implemented | Authenticated inline document route and per-document print routes; access ends when expiry metadata remains available. |
| Business analytics | Missing | No sales, volume, or performance analytics found. |
| Order-level server pricing and duplicate-document checks | Implemented | `orderService.createOrder`, `pricingService.calculateOrderPrice`; however a legacy `documentIds` payload can omit access tokens (see finding S2). |
| Final-price bounds and lifecycle lock | Partial | API limits price to 0–10,000,000 and prevents changes after READY/COMPLETED/CANCELLED. No explicit audit history for price changes. |
| Private local storage and random keys | Implemented | `storage.ts`, `documentService.saveDocument`; local files have generated keys and mode 0600. |
| S3-compatible storage adapter | Partial | Adapter exists and supports S3-compatible endpoint; no live bucket validation or deployment evidence. |
| Authorized shopkeeper document access | Implemented | Routes scope shop → order → linked document → expiry; reads are authenticated and non-cacheable. |
| Customer private-file route | Missing | Customer receives no file download endpoint; upload response returns only metadata and an access token. |
| Retention metadata and cleanup | Partial / defect | Expiry metadata and scheduler exist, but TTL index can remove metadata ahead of object cleanup; see S1. |
| Storage failure handling | Partial | Upload compensates by deleting stored object if DB write fails. Cleanup catches some delete failures but removes metadata anyway. |

The matrix contains 35 requested capabilities. No aggregate “completion percentage” is reported because capabilities have materially different importance and several are partial in ways that affect privacy or usability.

## 4. Customer Workflow

1. Scan the shop QR or open its public URL.
2. View the shop name, address, phone, and listed per-page rates.
3. Select one or more PDF/JPEG/PNG files (each up to 10 MiB).
4. Review file names and estimated pages; images count as one page.
5. Preview images locally. PDF preview is not implemented beyond a placeholder.
6. Choose B&W/colour, paper size, duplex, and copies. One choice applies to every document.
7. Review the client-side estimate and optionally enter name/phone.
8. Submit the order; the server recalculates the estimate and returns an order number and tracking token.
9. Use the generated tracking link or enter both values on `/track`.

Notes: the tracking token is placed in the query string of the link, so it can appear in browser history and may be copied into logs or referrer context. It is a random UUID and stored server-side only as a hash, but it should be treated as a bearer secret. A customer can upload files without creating an order; there is no immediate customer-triggered deletion path.

## 5. Shopkeeper Workflow

1. Register or log in with email and password.
2. Create a shop profile with contact information and B&W/colour page rates.
3. Display, copy, download, or print the generated QR code.
4. Review the latest 100 orders in an inbox that refreshes every 10 seconds.
5. Review uploaded file names and print options; set estimated price as final or advance order status.
6. Open a per-document print endpoint or download endpoint, while authenticated.
7. Customer checks status through the order number and tracking token.

There is no profile edit workflow, order search, pagination, explicit status cancellation in the UI, or dedicated analytics/history area. The shopkeeper backend can set a different final price, but the UI does not provide an amount-edit control.

## 6. Technical Architecture

- **Frontend:** Next.js 15 App Router, React 19, TypeScript, Tailwind CSS. Client-side forms and API calls use `frontend/lib/api.ts`.
- **Backend:** Express 4 and TypeScript. Route modules separate authentication, shops, public shop actions, documents, orders, and shopkeeper order actions.
- **Database:** MongoDB/Mongoose. Models are User, Shop, Order, and Document.
- **Authentication:** JWT signed with HS256, held in an HTTP-only cookie; JWT claims are parsed strictly and optionally check issuer/audience. Bearer Authorization tokens are also accepted by auth middleware.
- **Authorization:** Shopkeeper routes locate a shop by authenticated owner ID, then scope orders/documents to that shop. Public tracking validates a hash of the tracking token.
- **Upload:** Multer memory storage → signature/type checks and PDF parsing → storage adapter → document metadata record. Upload body is fully buffered.
- **Storage:** Private local filesystem by default; S3-compatible adapter available by configuration. Application routes read files through the adapter rather than serving the upload directory statically.
- **Cleanup:** In-process interval from `server.ts`; no queue or independent scheduled worker.
- **Deployment:** README suggests a separate Next host, API host, and MongoDB Atlas. No deployment manifests, CI workflows, release/rollback automation, or production configuration validation were found.

```mermaid
flowchart LR
  C[Customer browser] -->|HTTPS public shop / upload / order| FE[Next.js frontend]
  S[Shopkeeper browser] -->|HTTPS cookie + CSRF| FE
  FE -->|JSON / multipart API| API[Express API]
  API --> AUTH[JWT + CSRF middleware]
  API --> DB[(MongoDB)]
  API --> ST[Storage adapter]
  ST --> FS[Private local files]
  ST --> S3[Private S3-compatible bucket]
  JOB[In-process cleanup interval] --> DB
  JOB --> ST
  API -->|Tracking token checked by hash| C
```

## 7. Database & API Overview

**Models**

- `User`: name, unique normalized email, bcrypt password hash, role.
- `Shop`: owner reference, public profile, pricing, unique public code, active flag.
- `Order`: unique order number, hashed tracking token, shop reference, one or more document references, customer contact/session fields, print options, total pages, estimate/final price, status and status history. It retains legacy single-document fields.
- `Document`: shop reference, unique storage key, sanitized original name, MIME type, size, page count, access-token hash, expiry timestamp.

**Main routes**

- `/api/auth/*`: register, login, logout, current user, CSRF token.
- `/api/shops/*`: shop create/read/QR and authenticated order inbox/status/final-price/document operations.
- `/api/public/shops/:code`: public shop lookup, upload, order creation.
- `/api/public/orders/:orderNumber?trackingToken=...`: customer tracking.

Indexes exist for owner/shop/order/document IDs, unique public code/order number/storage key, and document expiry. Order list retrieval is bounded to 100 but has no page cursor. No API versioning or OpenAPI specification was found.

## 8. Security Audit

Security maturity estimate: **early baseline controls present; not a certification or penetration-test result**.

| ID / severity | Current implementation and evidence | Potential impact | Recommended remediation |
|---|---|---|---|
| **S1 — High: object expiry can be bypassed by TTL metadata deletion** | `Document.ts` declares a Mongo TTL index on `expiresAt`. `server.ts` runs `cleanupExpiredDocuments` every configured interval (default 6h). The cleanup needs each document record’s storage key to delete the object. Mongo TTL deletion can remove that record first. | Local/S3 files can be left orphaned and retained indefinitely, including sensitive identity documents. | Remove the metadata TTL index and make storage deletion the authoritative first step. Delete metadata only after successful object deletion (or retain retryable tombstones). Run cleanup immediately at startup and on a durable shared scheduler; alert on errors and reconcile orphaned objects. |
| **S2 — Medium: alternate order payload weakens document capability check** | `orderRoutes.ts` accepts legacy `documentIds` without per-document tokens. `orderService.createOrder` only adds `accessTokenHash` to the DB filter when a token is truthy. The current UI uses the stronger `documents: [{id, accessToken}]` form. | Anyone who obtains a document ID and shop public code can attach the document to a new order without its access token, increasing unauthorized order/document exposure. | Require a token for all public document references; remove or migrate the tokenless legacy form. Add regression tests for every accepted payload shape. |
| **S3 — High: public upload resource exhaustion risk** | `documentRoutes.ts` uses Multer memory storage and allows up to configured file count (default 10), each up to 10 MiB. Global rate limiting is 250 requests/15 minutes; no upload-specific per-IP or per-shop quota is applied. | Concurrent large uploads can consume substantial RAM and storage; public endpoint can be abused to exhaust service resources. | Add strict upload rate/quota controls, total bytes per request/order, concurrency limits, backpressure/streaming to storage, and abuse monitoring. Enforce per-file and total request bounds in validated config. |
| **S4 — Medium: document validation is not comprehensive** | `documentService.ts` checks MIME allowlist and leading signatures; PDF is parsed, images are accepted from short magic-byte checks. PDF page count has no cap. | Crafted/polyglot files and extremely complex PDFs may cause parser or viewer resource issues. | Validate images with a real decoder, cap page count and parsing work, consider malware scanning/sandboxing, and serve with safe headers. Test malformed and resource-intensive samples. |
| **S5 — Medium: tracking secret in URL** | `PublicShopPage` creates a `/track?orderNumber=...&trackingToken=...` link; `track/page.tsx` reads it from query parameters. | Token can remain in browser history and be captured by telemetry, screenshots, or URL logs. | Prefer fragment-to-session exchange or a POST flow; redact query strings from logs/analytics and apply a restrictive Referrer-Policy. |
| **S6 — Medium: customer-uploaded originals remain accessible to shop staff** | Authenticated shopkeeper download/print routes return the original file inline/attachment until expiry. No access audit log or per-document authorization policy beyond shop/order ownership was found. | Staff or compromised shopkeeper accounts can view/download highly sensitive documents. | Minimize retained data, add access audit events and least-privilege controls, communicate intended access/retention clearly, and do not invite Aadhaar/PAN uploads without an approved privacy and retention process. |
| **S7 — Low/Medium: no application-enforced encryption-at-rest policy** | Local adapter writes files with mode 0600; S3 adapter requests private ACL, but encryption policy is not validated/enforced by application configuration. | Disk snapshots, backups, or misconfigured buckets could expose documents. | Require encrypted volumes/backups and provider-side encryption; validate private bucket and encryption settings in deployment checks. Avoid ACL-dependent S3 configuration where bucket ownership settings reject ACLs. |
| **S8 — Low: security operations and error telemetry are basic** | `errorHandler.ts` logs unhandled errors to console; no structured redaction, alerting, audit log, or monitoring integration found. | Incidents and cleanup/storage failures may be missed; diagnostic logs can accumulate sensitive internal details. | Use structured redacted logs, metrics and alerts for auth abuse, upload failures, cleanup backlog, storage errors, and API health. |
| **S9 — Low/Medium: login throttles are process-local** | Login IP/account limits in `authRoutes.ts`; global API limit in `app.ts`. | Limits reset on restart and are not shared across replicas; distributed brute force can bypass them. | Use a shared rate-limit store, proxy-aware IP configuration, and alerting before multi-instance deployment. |

**Controls verified:** bcryptjs cost 12 password hashing; HTTP-only session cookie; secure flag in production or SameSite=None; HS256-only JWT verification; strict required claims; optional issuer/audience; trusted-origin and double-submit CSRF for cookie-authenticated mutations; Helmet, CORS restricted to configured frontend origin; Zod schemas; hashed tracking/access tokens; shop/order ownership checks; no static serving of private uploads.

**Controls not established:** CSRF coverage is intended for cookie-authenticated mutations. Public customer mutations rely on public-shop capability checks rather than customer authentication. No formal penetration test, malware scanning, user verification, MFA, account recovery, or independent security review was found.

## 9. Document Privacy & Retention

Documents are stored under generated keys scoped to shop ID. Original filenames are sanitized and metadata records retain the filename, MIME, size, and expiry. Shopkeeper print/download requests are authenticated, scoped to the owner’s shop and order, and set `Cache-Control: private, no-store`.

Retention is **not reliably enforced** because of the TTL/cleanup conflict described in S1. The local adapter uses a private folder and restrictive file mode, but application-level encryption at rest is not present. The S3 adapter marks objects private, but no live bucket policy, encryption, lifecycle, or access-log validation was possible.

Treat all submitted documents as potentially containing Aadhaar/PAN or other personal data. Before handling real identity documents, establish data minimization, user notice/consent, access logging, deletion verification, backup deletion policy, and incident handling. Current evidence does not justify claims that downloads, screenshots, malware, or data breaches are prevented.

## 10. Testing & Quality Results

Commands were run locally. Results are actual observed output; no test cases were added or modified.

| Check | Result |
|---|---|
| Root `npm run build` | **Failed.** One run compiled frontend, then Next reported circular ESLint config and `PageNotFoundError: /_document`; a clean rerun stopped with `EPERM` opening `frontend/.next/trace`. Backend build did not run through the root script because it is chained after frontend. |
| Backend `npm run build` | **Failed.** TypeScript error in `src/routes/shopOrderRoutes.ts:118`: `number | null | undefined` is not assignable to `number | undefined`. |
| Frontend TypeScript `npx tsc --noEmit --incremental false` | **Passed**, exit code 0. |
| Initial frontend typecheck `npx tsc --noEmit` | Failed to write `tsconfig.tsbuildinfo` with EPERM while another build was running; the non-incremental rerun passed. |
| Frontend `npm run lint` | **Failed.** `next lint` reported “Converting circular structure to JSON” referencing `frontend/.eslintrc.json` and the React plugin. |
| Root `npm test` | **Failed before executing tests.** MongoMemoryServer could not download MongoDB 7.0.24 from fastdl.mongodb.org (EACCES/network restriction). The suite reported 11 skipped tests and a teardown error because the memory server never initialized. This is an environment-blocked run, not evidence that application assertions passed or failed. |
| Frontend unit / browser E2E / integration / security tests | No frontend or browser test suite/configuration was found. Backend integration suite exists but could not run without MongoDB binary download. |

The backend test source covers registration, CSRF, shop creation, QR, public lookup, upload validation, single/multi-document pricing, tracking, download/print, ownership, status, and final-price API behavior. Test coverage is not equivalent to successful execution.

## 11. Performance & Reliability

- **Uploads:** Full files are buffered in memory. Ten concurrent 10 MiB files can produce a large memory peak per request; multiple requests compound it. Frontend uploads each selected file concurrently.
- **Multiple documents:** Grouping works, but each file is a separate request. If one upload rejects, already successful uploads may not be reflected in the UI and remain orphan candidates.
- **PDF parsing:** Work is synchronous from the request workflow and has no page/resource cap.
- **Database:** Useful uniqueness and lookup indexes are present. Inbox is capped at 100, with no pagination. Customer tracking makes an additional shop lookup.
- **Polling:** Inbox polls at 10 seconds and tracking at 15 seconds; no backoff, push updates, or visibility pause.
- **Cleanup:** In-process timer is not distributed, has no immediate initial run, may overlap if a run is slow, and returns per-item errors that are not logged by the scheduler. TTL race is the primary retention risk.
- **Reliability/operations:** No graceful shutdown handling, backup/restore evidence, metrics, alerts, deployment health checks beyond a simple `/health`, or rollback procedure found. `/health` does not verify database or storage health.
- **Memory and storage failures:** Upload compensates for database-create failure by deleting the object. Cleanup can delete metadata even when object deletion returns false, preventing a later retry.

## 12. Known Issues & Technical Debt

1. Expiry TTL index can remove object metadata before storage cleanup (S1).
2. Public API accepts a tokenless legacy document ID list (S2).
3. Upload buffering and public request limits expose resource-exhaustion risk (S3).
4. PDF customer preview is a placeholder; image is browser-local only.
5. Shopkeeper cannot edit final price in the UI although API supports it.
6. Backend TypeScript build fails on nullable populated page count.
7. Frontend lint configuration fails; root build fails in Next build/page collection (including EPERM on rerun).
8. Backend tests cannot run in the current network-restricted environment; test suite tears down unsafely when MongoMemoryServer startup fails.
9. Inbox is a latest-100 list without search/filter/pagination or explicit history.
10. No front-end integration/E2E or security test suite found.
11. Local disk is the default storage provider; no deployment artifact proves production settings.
12. Configuration has numeric defaults but does not visibly enforce sensible upper bounds for retention, cleanup cadence, upload-count environment values, or download URL TTL.
13. Cleanup/object reconciliation and S3 behavior are not validated against a live provider.
14. A real shop pilot would need operational policy for customer contact details, print access, document expiry, deletion, backups, and incident response.

## 13. Production Readiness Assessment

| Stage | Verdict | Evidence and blockers |
|---|---|---|
| Local development | **Mostly suitable** | README documents setup and local storage. Requires valid MongoDB/environment setup. Build/lint defects should be resolved for a repeatable developer workflow. Existing upload directory may contain private test/user documents; handle it as sensitive data. |
| Internal testing | **Conditionally suitable** | Core paths and backend test source exist. Current automated tests are blocked by Mongo binary download; backend build fails. Use synthetic documents and verify cleanup manually. |
| Controlled real-shop pilot | **Not ready** | Fix retention ordering, upload abuse controls, final-price UI, customer disclosure/privacy, backup/restore, monitoring, production HTTPS and private storage. Validate full upload/print/delete lifecycle under deployed conditions. |
| Public production launch | **Not ready** | No successful combined build/test, no proven production environment/database/storage/HTTPS configuration, no alerting/backup/rollback evidence, and significant privacy/resource risks remain. |
| Large-scale usage | **Not ready** | Memory-buffer uploads, process-local limits/scheduler, polling, bounded but unpaginated inbox, no queue/object reconciliation/observability, and no load testing. |

The presence of an uninspected backend `.env` file does not establish that values are safe or production-ready. No secret values are included in this report.

## 14. Risk Register

| Risk | Likelihood / impact | Priority | Main mitigation |
|---|---|---|---|
| Expired document objects survive metadata TTL deletion | Likely / High privacy impact | P0 | Make cleanup object-first, remove conflicting TTL behavior, reconcile and alert. |
| Public uploads exhaust memory/storage | Possible / High availability impact | P0 | Upload quotas, concurrency/rate limits, total bytes cap, streaming, monitoring. |
| Unauthorized association of a leaked document ID | Possible / Medium privacy impact | P1 | Require capability token for every accepted payload. |
| Sensitive customer document exposure through staff account/device | Possible / High privacy impact | P1 | Minimize collection/retention, audit access, secure deployment and shopkeeper accounts. |
| Build/lint defects block reliable release | Confirmed / Medium delivery impact | P1 | Fix type mismatch, lint config, Next build failure, and repeat in clean environment. |
| Tracking token leaks through URL handling | Possible / Medium privacy impact | P1 | Remove bearer token from query/referrer/log paths. |
| Storage/provider misconfiguration | Unknown / High privacy/availability impact | P1 | Deployment checks and live private upload/read/delete validation. |
| No tested backup/restore or incident alerts | Unknown / High recovery impact | P1 | Document and rehearse restore; configure alerts and runbooks. |

## 15. Prioritized Development Roadmap

| Priority / item | Reason | Complexity | Dependencies | Acceptance criteria |
|---|---|---:|---|---|
| **P0 — Correct document expiry and cleanup** | Prevents files persisting indefinitely after metadata TTL deletion. | Medium | Storage adapter and Document model | No TTL metadata deletion ahead of object cleanup; cleanup retries failures, runs immediately and on a durable schedule; expired local and S3 test objects are confirmed gone; metrics/alerts report failures. |
| **P0 — Add public upload abuse controls** | Public memory-buffer upload can exhaust RAM/storage. | High | Hosting/proxy limits; shared rate store for multi-instance | Per-IP/shop rate and storage quotas, strict total request bytes/count, concurrency limits; large/concurrent abuse tests do not exceed resource budget. |
| **P0 — Enforce document access tokens on all order payloads** | Tokenless legacy path bypasses capability validation. | Low | API compatibility decision | All accepted order payload forms require valid per-document token; invalid/missing token tests return rejection. |
| **P0 — Establish production document privacy policy** | Users may submit identity and education records. | Medium | Product/legal/operations review; retention fix | Clear upload notice and retention period; documented access and deletion policy; deletion verified across primary storage and backups; no unsupported privacy claims. |
| **P1 — Fix build and lint gates** | Current backend compilation and frontend lint/root build fail. | Medium | Type/API cleanup, Next/ESLint compatibility | Backend build, frontend typecheck/lint, and root production build pass in a clean checkout/environment. |
| **P1 — Complete final-price interaction** | Shopkeeper currently cannot enter a corrected final price from UI. | Low | Existing final-price API | Shopkeeper can edit/set final price before lock; customer sees update; validation and status lock behavior covered by tests. |
| **P1 — Protect tracking credential from URL leakage** | Query token is a bearer secret. | Medium | Frontend/API tracking flow change | Token absent from server-facing query/logs/referrer after exchange; existing order tracking remains authenticated and functional. |
| **P1 — Production storage, monitoring, backups, rollback** | No live readiness evidence exists. | High | Hosting/cloud account and operations | HTTPS enforced; MongoDB production config checked; private encrypted bucket verified; live upload/print/delete test passes; alerts and restore/rollback drills documented. |
| **P1 — Run backend integration tests in a reproducible environment** | Current test run never reached assertions. | Medium | Locally cached/CI MongoDB binary or service | CI uses a pinned reachable MongoDB service/binary; test suite executes with zero skipped tests and safe teardown. |
| **P2 — Add pagination/search/history** | Latest 100 orders limits operational usefulness. | Medium | Query/index design | Shopkeeper can page and search by order number/customer/status/date; response size remains bounded. |
| **P2 — Improve preview and file validation** | PDF placeholder and weak image parsing reduce usability/safety. | Medium | Browser PDF viewer/decoder selection | Supported PDF preview works; images are decoder-validated; page/resource caps and malformed-file tests pass. |
| **P2 — Add customer self-service cancellation/deletion policy** | Uploads can be abandoned and remain until scheduled expiry. | Medium | Ownership/capability design | Customer can safely cancel/delete unsubmitted uploads where supported; deletion is verified and idempotent. |
| **P3 — Analytics and multi-shop workflows** | Useful only after core pilot reliability is established. | Medium/High | Stable order lifecycle and product feedback | Metrics are accurate and privacy-preserving; no analytics claims until data is validated. |
| **P3 — Remote-print mode, notifications, integrations** | Not required to prove core QR ordering value. | High | Product decision, payment/notification design | Scope is defined from pilot needs and security/privacy reviewed before implementation. |

## 16. Final Verdict

ShopQR has a coherent MVP foundation: shop QR onboarding, customer uploads, multi-document order grouping, server-side estimates, tracking, shopkeeper order handling, and ownership-scoped print/download access. Its current maturity is **early MVP / prototype**, with core workflows implemented but significant gaps in retention correctness, upload abuse resistance, test execution, build health, and production operations.

Do not use the current deployment for real customer documents or describe it as production-ready. A controlled pilot becomes reasonable after P0 items are completed, build/test gates pass, and the deployed storage and deletion lifecycle is validated end to end.

### Audit summary

- **Verified feature checks:** 35 requested capabilities reviewed and assigned an implementation status in Section 3.
- **Critical/high-risk findings:** Two High findings (retention/TTL ordering; public upload resource exhaustion), plus a Medium access-token bypass path and other privacy/security risks. No Critical issue was confirmed from the inspected code.
- **Build/test results:** Frontend TypeScript check passed with incremental output disabled. Backend build failed on a nullable type mismatch. Root production build failed in Next build/page collection/EPERM. Frontend lint failed on circular ESLint config. Backend tests were blocked before execution by MongoDB binary download EACCES; 11 tests were skipped.
- **Overall MVP maturity:** Early MVP / prototype.
- **Production readiness:** Not ready for pilot with real documents or public launch until P0/P1 items are addressed and verified.
