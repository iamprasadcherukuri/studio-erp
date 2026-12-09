# Photography Studio ERP development

## Existing application audit

The repository is an npm workspace with a React/Vite client, an Express API and PostgreSQL. The deployment scripts serve the Vite SPA on Vercel and proxy API traffic to Render. The hosted application and production database were not verified during development.

The ERP uses grid, form and detail views for customers, packages, staff, bookings, payments, albums and expenses. Calendar, equipment, invoices, reports and settings have dedicated views. The staff API checks active users and password versions on each request and enforces administrator permissions on privileged routes. The existing role constraint admits admin and staff accounts.

The base schema and migrations 001–009 contain customers, packages, bookings, staff assignments, payments, album workflow, expenses, equipment, invoices, master values and audit logs. The tracked baseline has no enquiries, quotations, customer identities or galleries. Booking writes own pricing and scheduling rules. Payment writes lock bookings, deduplicate submissions and snapshot receipts. The ledger accounts for reversals. Those workflows remain the financial and operational source of truth.

## Phase 1

Migration 010 adds an enquiry table, website settings and a publish flag on existing packages. Staff review website and staff enquiries in the same ERP grid. Administrators manage page sections, contact options and package publishing under **Administration → Website**. Studio identity and contact fields come from the existing Settings module. The public site lives at `/website`. The existing staff workspace keeps its current routes.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/public/website | Public, website enabled | Returns public studio contact details, configured sections and active published packages. Hidden prices are null. |
| POST /api/public/enquiries | Public, website and enquiries enabled | Accepts name, email, mobile, optional ISO event_date and message. Returns 201 with a receipt acknowledgement. Ten attempts per IP per 15 minutes. |
| GET /api/enquiries | Staff | Returns up to 50 enquiries and a next cursor. Pass before to load older records. |
| POST /api/enquiries | Staff | Creates a staff enquiry with the same input fields as public intake. |
| PATCH /api/enquiries/:id | Staff | Sets status to New, Contacted or Closed. |
| GET /api/website-management | Admin | Returns website switches, content and package publishing choices. |
| PUT /api/website-management | Admin | Replaces the website switches, section content and published_package_ids in one transaction. |

Website images use HTTPS URLs supplied by the administrator or bundled images under `/website-media/`. In Website Management, the public name can differ from the ERP studio name, and **Fill empty sections with starter content** adds sample copy and illustrative images to sections with no saved content. Review content before enabling the live website. Both the website and online enquiry switches default to off.

Apply the upgrade with the existing migration workflow, or use the generated `backend/database/upgrade_all.sql` against a verified backup. Use `install_all.sql` for an empty database. Phase 1 introduces no environment variables. Local development uses the existing ignored backend environment and the `studio_erp` database.

To roll back after collecting enquiries, deploy the earlier application and retain migration 010 and its data. The down script refuses to remove published configuration or enquiry records. Test rollback on a staging copy before a production rollout.

## Phase 2

Migration 011 stores quotations linked to existing customers, event types and packages. An optional enquiry link lets staff open the quotation history from an enquiry. Staff add and edit drafts. Administrators issue quotations and record a customer's response received outside the application. Approved quotations convert to confirmed bookings using the existing pricing and booking writer. The quotation and booking update together in one transaction. Repeating conversion returns the existing booking.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/quotations | Staff | Lists quotations with optional before and enquiry_id filters. |
| POST /api/quotations | Staff | Creates a draft using existing customer, event type and optional package IDs, event details, amounts, terms and valid_until. |
| GET /api/quotations/:id | Staff | Returns a quotation and its current version. |
| PUT /api/quotations/:id | Staff | Updates a draft using the same fields and its current version. |
| POST /api/quotations/:id/status | Admin | Accepts status and version. Issues a draft or records approval or decline of an issued quotation. |
| POST /api/quotations/:id/booking | Admin | Converts an approved quotation, returning its booking ID. |

The generated install and upgrade bundles include migration 011. If quotations exist, the rollback script preserves them by refusing to remove the table. Redeploy the earlier application while retaining the newer schema when rolling back a populated database.

## Phase 3

Migration 012 adds invite-based customer accounts linked to existing customer IDs. The portal is at `/customer`. Administrators enable it and issue invitations under **Administration → Customer Portal**. An invitation must match the email on the ERP customer record. It expires after 24 hours, can be redeemed once, and is displayed to the administrator to share privately. Issuing a replacement revokes prior sessions and passwords. Customers set their own passwords at activation. Portal tokens use separate signing material derived from the existing JWT secret and expire after two hours.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/customer-portal/status | Public | Reports whether the portal is available. |
| POST /api/customer-portal/activate | Public | Redeems an invitation using invitation and password. |
| POST /api/customer-portal/login | Public | Authenticates email and password and returns a customer token. |
| GET /api/customer-portal/me | Customer | Returns the signed-in customer's display name and ID. |
| GET /api/customer-portal/bookings | Customer | Lists owned bookings, package descriptions and ledger-derived balances. Pass before for older items. |
| GET /api/customer-portal/bookings/:id | Customer | Lists payment history, issued invoices and album status for an owned booking. |
| GET /api/customer-portal/quotations | Customer | Lists the customer's issued and historical quotations. Pass before for older items. |
| POST /api/customer-portal/quotations/:id/response | Customer | Accepts version and an Approved or Declined status for an owned, unexpired issued quotation. |
| GET /api/customer-portal/invoices/:id/pdf | Customer | Downloads an owned issued invoice. |
| GET /api/customer-portal/payments/:id/receipt | Customer | Downloads a receipt for an owned booking. |
| GET /api/customer-portal-management | Admin | Lists portal accounts and the portal switch. |
| PUT /api/customer-portal-management/settings | Admin | Accepts enabled to turn portal access on or off. |
| POST /api/customer-portal-management/invite | Admin | Accepts customer_id and the current email, then issues a one-use invitation code. |
| PATCH /api/customer-portal-management/accounts/:id | Admin | Accepts active to suspend or restore a customer account. |

The portal defaults to disabled and needs no new environment variables. When rolling back application code after provisioning customers, keep migration 012 and its data. The down script refuses to remove provisioned accounts or an enabled portal.

## Phase 4

Migration 013 adds a private gallery per booking, individual photo records, proof revisions linked to existing albums, and switches for downloads, photo selection and album approval. Configure these under **Studio → Photo Galleries**. Staff can upload multiple files, publish or unpublish a gallery, review selections and publish an album proof image. Customers can save their selections before submitting a final list. They can approve a proof or send it back to Design with feedback. An album with an outstanding proof cannot advance to printing or delivery while online approval is enabled.

Configure a private Supabase Storage bucket using [the backend environment template](../backend/.env.gallery.example). Set the project HTTPS origin, private bucket name and backend-only Supabase secret key. The API verifies the bucket is private before uploading or signing URLs. It accepts JPEG, PNG and WebP uploads up to 12 MB and 40 megapixels, normalizes them to JPEG without embedded metadata and generates separate thumbnails. Signed links expire after ten minutes. Unpublishing a gallery blocks new links. Previously issued links remain valid until their expiry.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/gallery-management | Staff | Lists booking galleries with publication and selection counts. |
| POST /api/gallery-management | Staff | Creates a gallery with booking_id and title. |
| GET /api/gallery-management/:id/photos | Staff | Returns image thumbnails with optional after cursor. |
| POST /api/gallery-management/:id/photos | Staff | Uploads an image body with a filename query parameter. |
| PATCH /api/gallery-management/:id/publication | Staff | Publishes or unpublishes the gallery using published. |
| GET /api/gallery-management/bookings/:id/albums | Staff | Lists albums and the latest proof response for a booking. |
| POST /api/gallery-management/albums/:id/proofs | Staff | Publishes an image body as the latest album design proof. |
| PUT /api/gallery-management/settings | Admin | Sets photo_downloads_enabled, photo_selection_enabled and album_approval_enabled. |
| GET /api/customer-portal/bookings/:id/gallery | Customer | Returns published thumbnails and saved selections for an owned booking. Optional after cursor. |
| GET /api/customer-portal/bookings/:id/gallery/photos/:photo/download | Customer | Returns a time-limited download URL when enabled. |
| PUT /api/customer-portal/bookings/:id/gallery/selection | Customer | Accepts photo_ids and submit. A final submission locks the selection. |
| GET /api/customer-portal/albums/:id/proof | Customer | Returns the latest proof and time-limited URL when album approval is enabled. |
| POST /api/customer-portal/albums/:id/proofs/:proof/response | Customer | Records Approved or Changes Requested. A request for changes requires feedback. |

The automated gallery test uses a local storage stand-in with the real storage client and image decoder. Validate upload, access and expiry against an actual private bucket before production. Keep the database migration and bucket during application rollback to preserve gallery files and responses.

For local previews, set `NODE_ENV=development` and `GALLERY_STORAGE_LOCAL=true` in the ignored backend environment. With a local PostgreSQL connection, the API writes normalized JPEGs under the ignored `.phase1-local/erp-gallery-storage` directory and serves expiring signed links through the local API proxy. Use a dedicated local database for this mode. Keep filesystem demo media and its database metadata out of staging and production.

## Phase 5

Migration 014 adds Razorpay-hosted payment links and a refund reconciliation queue. Enable checkout under **Administration → Online Payments** after adding [the backend credentials](../backend/.env.razorpay.example). In Razorpay test mode, subscribe to `payment_link.paid` and `refund.processed` at the backend HTTPS endpoint `/api/webhooks/razorpay`. Configure a separate webhook secret for each environment. The backend verifies the signature over the raw request body and checks the Razorpay account, link reference, currency and amount before posting.

Customers can choose an installment amount up to their outstanding balance. The existing ledger classifies a posted amount as advance, partial or final and generates a receipt. If a captured payment can no longer be applied, it appears in the reconciliation grid. Resolve that case in Razorpay and retain the verified refund record. Issue refunds for posted online payments in Razorpay. The processed refund webhook writes the ERP reversal. Duplicate events and a refund arriving before capture are covered by the automated tests.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/customer-portal/bookings/:id/online-payments | Customer | Lists recent owned checkout attempts and available resume links. |
| POST /api/customer-portal/bookings/:id/online-payments | Customer | Accepts amount_paise and opens or resumes checkout. |
| POST /api/webhooks/razorpay | Razorpay | Verifies the raw body signature and processes captured payments or refunds. |
| GET /api/online-payment-management | Admin | Lists reconciliation status and the checkout switch. |
| PUT /api/online-payment-management/settings | Admin | Accepts enabled to allow new checkouts. |

Migration 015 adds in-app notifications, support requests, email and WhatsApp preferences, and a switch for invitation-based customer registration. Administrators review tickets and enable external channels under **Administration → Portal Communications**. [The backend environment template](../backend/.env.notifications.example) lists Resend and WhatsApp Cloud API settings. Verify a sender with Resend. Create and approve a WhatsApp utility template without dynamic parameters that tells customers to check their portal. Set the Graph API version appropriate for the WhatsApp Business account. The server sends a generic notice only when both the administrator and the customer enable the channel. It keeps support messages, balances and private photo links inside the portal.

| Method and path | Access | Behavior |
| --- | --- | --- |
| GET /api/customer-portal/notifications | Customer | Lists the customer's notifications. Optional before cursor. |
| PATCH /api/customer-portal/notifications/:id/read | Customer | Marks an owned notification read. |
| GET or PUT /api/customer-portal/notification-preferences | Customer | Reads or saves notify_email and notify_whatsapp. |
| GET or POST /api/customer-portal/support | Customer | Lists or creates a support request. Creation accepts subject, message and optional booking_id. |
| GET or PUT /api/portal-communications-management/settings | Admin | Reads delivery counts and enables configured channels. |
| GET /api/portal-communications-management/support | Admin | Lists support requests. Optional before cursor. |
| POST /api/portal-communications-management/support/:id/resolve | Admin | Sends a response and resolves the request. |

The delivery worker claims queued records with database row locks. It records failures for review and avoids automatically sending again after an ambiguous provider response. Payment and notification delivery were tested against local provider mocks. Test with real providers in staging before enabling them for customers.

## Deployment and rollback

1. Back up PostgreSQL and verify restoration. Keep the private bucket and its objects in the backup plan.
2. Create separate ERP staging resources. In Render, use the ERP blueprint and set `FRONTEND_URL` to the intended Vercel ERP origin. Set the ERP PostgreSQL URL, verified CA and application secrets on the backend. Leave provider features disabled until their staging credentials are configured.
3. Apply the version-matched `upgrade_all.sql` using the ERP database connection. Deploy the API and check `/api/health`, then deploy the Vercel frontend. Set the Vercel environment's `VITE_API_URL` to its corresponding ERP backend origin. Browser requests use the Vercel origin and its generated `/api/*` forwarding rule. Check the direct and proxied health endpoints and refresh `/website` and `/customer` from the browser.
4. Walk through the enquiry, quotation, booking, gateway payment and refund, gallery, approval and delivery workflows with staging credentials. Verify a second customer cannot access the first customer's records. Verify notifications on opted-in test accounts.
5. Enable features from the administration panel after staging verification. Apply the same environment configuration to the live backend with production-only provider credentials.
6. To roll back application code, turn off new checkout creation and external delivery. Continue processing Razorpay webhooks for already issued links until all captures and refunds are reconciled. Keep the database migrations and private storage if feature records exist. The original API checks for an exact migration history, so test a rollback build with a readiness check compatible with the retained schema. Reverting application files does not reverse completed provider transactions or messages.

The GitHub ERP repository was seeded with a clean snapshot because earlier local Git history contains historical credentials and backups. Base any release commit on the clean ERP import. Keep local dumps and environment files out of the release.

## Implementation sequence

1. Public website, existing-package publishing and enquiry intake.
2. Quotation history, customer approval and conversion through the existing booking workflow.
3. Customer identities linked to existing records, scoped schedules, balances and document downloads.
4. Private booking galleries, selections and album design approvals using object storage.
5. Online payments and notifications with provider sandbox testing, server-side webhook verification and ledger reconciliation.
6. Full workflow and existing-module regression, accessibility, mobile, authorization, performance and production deployment verification.

Run `npm test`, `npm run build` and `node backend/scripts/verify-website.js` from the workspace root. The website check creates and removes a uniquely named test schema inside local `studio_erp`.

## Local test results

- Backend unit suite passed 21 tests, including expiry, tamper rejection and production isolation for development gallery links. The frontend production build passed.
- PostgreSQL regression checks passed for clean installs, upgrades from earlier schema versions, setup and roles, ERP records, equipment, scheduling, invoices and receipts, reversals, masters and financial integrity.
- Chromium regression passed for the existing desktop and mobile workspace flows, invoice and receipt downloads, equipment, first-login password changes, and the public enquiry and customer sign-in flows at 390 px. The browser reported no runtime errors.
- The full integration workflow passed from public enquiry to quotation, booking, payment and refund, event completion, gallery selection, album proof approval and delivery. Separate customer identities were used to verify access restrictions. Provider calls used local mocks.
- The small local fixture measured HTTP p95s of 1.6 ms for public website content, 3.2 ms for customer bookings and 2.7 ms for customer notifications, with 20 requests per endpoint. These figures describe local PostgreSQL and app execution. Validate representative traffic and provider latency in staging.
- Release checks rebuilt the Vercel artifact with a test backend origin and verified the proxy order, direct SPA routes, static entry point and same-origin browser API configuration. The same checks run in CI.
- A local PostgreSQL backup restored into a disposable database with matching table counts, validated constraints and a verified checksum. A separate rehearsal upgraded from migration 009, confirmed each ERP down script refused to discard feature data, and rolled back and reapplied the empty ERP migrations while preserving a legacy receipt. The existing CLI refused rollback on the fixture with that receipt, as designed.
- The npm dependency audit reported zero known vulnerabilities when checked. The provider environment variables are still required for real staging tests.

## Local demo recovery

The local demo uses `studio_erp` and the Vite proxy at `http://127.0.0.1:5173`. Booking #1 contains the converted quotation, simulated payments, invoice, receipts, gallery selection, approved album proof and resolved support request. The admin and demo customer credentials are stored separately in ignored backend environment files.

A local demo checkpoint contains the verified PostgreSQL dump, its table-count and checksum metadata, and a `media` directory with the gallery originals, thumbnails and album proofs. The manifest lists the database SHA-256 and each media file's SHA-256. Restore the dump into a fresh local database, verify the counts and checksums, and copy the contents of `media` into the configured development storage directory while retaining its relative paths. Restart the API so it can issue fresh signed gallery URLs. Keep the checkpoint outside Git.
