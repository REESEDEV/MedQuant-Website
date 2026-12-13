# Contact Worker work record

## Temporary contact integration test page

- **Current status:** The unlinked test page is prepared for review on `dev/contact-worker-phase-1`. It has not been published or tested against the live Worker, Turnstile, or Microsoft Graph. The earlier sections below describe the historical Worker configuration review.
- **Files created:** `contact-test.html`, `assets/js/contact-test.js`, and `contact-worker/test/contact-page.test.js`. The existing website pages, navigation, Contact section, and Worker are unchanged.
- **Implementation:** The standalone page reuses the site's stylesheet and renders an explicit Turnstile widget with the public site key and `contact` action. Each attempt resets and executes the widget before sending a fresh token and UUID as JSON. A 202 means accepted, not delivered. Known client rejections can be retried with a new challenge; network errors, server errors, and duplicate responses block retry on the page until the delivery outcome is investigated.
- **Security:** The form warns against patient information, PHI, and sensitive medical data. Required inputs and lengths are checked, and the fields are disabled during verification and submission. No message is stored in browser storage or logged, and no secret or Microsoft credential is embedded. The browser supplies its normal Origin header. Server-side controls remain unchanged.
- **Local validation:** `npm --prefix contact-worker test` passed 16 tests, including six frontend tests and ten existing Worker tests, using mocked external services. Frontend tests cover required fields, JSON shape, fresh UUIDs and tokens, duplicate prevention, verification failures, 202, rejection, and network failure. A local browser check with external requests blocked and mocked Turnstile and fetch verified native required-field validation, the request, in-flight disabling, and 202 handling. No email was sent. `node --check assets/js/contact-test.js` and `git diff --check` passed.
- **Outstanding dependencies and limitations:** The owner's reported deployed Worker, exact CORS origin, Turnstile hostname/action, Microsoft Graph configuration, and mailbox-scoped RBAC have not been independently verified live. The actual widget and delivery path still require an approved test. Localhost is not the configured production origin or Turnstile hostname; mocks do not validate Cloudflare or Microsoft services. An unlinked page is still publicly accessible if published; `noindex` is not access control.
- **Controlled live testing:** Obtain explicit approval before publishing the page or sending email. Arrange an approved temporary publication at `https://medquantllc.com/contact-test.html`, preserving the configured origin and hostname; do not merge to `main` without separate approval. With permission, submit only a clearly identified non-sensitive test message, check the page's acceptance response, and independently confirm receipt in the Info mailbox. If the result is ambiguous, check delivery before retrying. Remove the temporary page through an approved publication after testing.

## Status

The original implementation is on `dev/contact-worker-phase-1`. This follow-up reviews and corrects its deployment configuration; validation and publication of this review are pending. No deployment, live email, pull request, merge to `main`, DNS change, tenant-permission change, or resource provisioning is authorized.

## Recovery evidence

- Local `git show 46ade0b` failed because the revision is unknown.
- `git fsck --full --no-reflogs --unreachable` found no recoverable commit objects.
- GitHub REST commit lookup for `46ade0b` returned “No commit found”.
- At the time of original recovery, the development branch did not exist remotely. It was subsequently created, pushed, and verified at `0c1e7a5d3072450435167c7aa9592d2c779dd5fa`.

## Configuration review findings

- **Verified in repository before this review:** Wrangler named the script `medquant-contact-worker` and set `workers_dev = false`.
- **Owner-provided infrastructure detail:** the existing hostname is `medquant-contact-api.mireese.workers.dev`. Cloudflare account details were not available for independent verification.
- **Correction:** `wrangler.toml` now names `medquant-contact-api` and enables `workers_dev`. This targets the stated existing script and workers.dev endpoint, assuming the reported account subdomain and deploy-account access are accurate. No additional Worker application or DNS record is required for that workers.dev host.
- **Verified in code:** all four requested secret names are used exactly. Values were not accessed, changed, rotated, or exposed.
- **Verified in config/code:** `SUBMISSION_GUARD` binds `SubmissionGuard`, and `new_sqlite_classes` declares the SQLite-backed migration. A Durable Object resource and migration are required; nothing was provisioned. The `v1` migration is safe only if first for the existing script and the class has no existing namespace; compare the target's migration history/storage backend before deployment.
- **Verified against current Cloudflare public docs:** SQLite-backed Durable Objects are available on Workers Free. Documented Free daily limits are 100,000 DO requests, 13,000 GB-s, 5 million SQLite row reads, 100,000 row writes, and 5 GB storage. Exceeding a Free DO limit can cause further operations to fail, rather than charge. Paid-plan usage can incur overage; current docs list $0.15/million DO requests after 1 million/month, $12.50/million GB-s after 400,000/month, and $0.20/GB-month above the included 5 GB SQLite storage, plus row operation rates. These prices/limits can change.
- **Cloudflare guidance:** `workers.dev` hostname format matches `<worker-name>.<account-subdomain>.workers.dev`; its docs recommend a route/custom domain rather than workers.dev for business-critical production. The user's requested workers.dev configuration is retained, with that production caveat documented.
- **Verified in code:** Graph uses client credentials and `.default`, sends only to `info@medquantllc.com` using that fixed mailbox endpoint, and sets submitter address only as `Reply-To`. This does not grant Graph permissions.
- **Owner-reported, not independently verified:** Exchange Application RBAC tests passed for `info@medquantllc.com` (`InScope=True`) and were false for `michaelreese@medquantllc.com` and `inaelbaar@medquantllc.com`.

## Original implementation architecture (unchanged in this review)

- Keep the standalone API under `contact-worker/`; leave website HTML and CSS unchanged.
- Use a Durable Object for a rolling limit of 5 submissions per client IP per 15 minutes and 24-hour submission-ID replay rejection.
- Use only the requested existing secret names and a fixed sender/recipient of `info@medquantllc.com`.
- Keep Exchange Application RBAC configuration outside the repository; document the existing mailbox-restricted assignment as an invariant to retain.

## Unknowns

- The repository does not contain Exchange Application RBAC assignments or a Cloudflare account configuration, so the tenant-side mailbox scope cannot be inspected here.
- At the time of this earlier review, no approved Worker route or Turnstile site key was configured in this static-site repository; the temporary integration page above now uses the owner-provided public site key and endpoint.

## Security checks

- [x] No real credentials are included; test credentials are nonfunctional mock values.
- [x] Graph sender and sole recipient are fixed to `info@medquantllc.com`; mailbox-scoped Exchange Application RBAC is documented as an existing tenant-side invariant.
- [x] Request bounds and field validation, Turnstile hostname/action checks, rate limiting, and replay checks are implemented and covered by tests.
- [x] Upstream errors return generic responses without provider details or credentials.

## Files changed in this review

- `contact-worker/wrangler.toml`: rename deployment target to `medquant-contact-api` and enable `workers_dev`.
- `contact-worker/IMPLEMENTATION.md`: document Worker target, Free/Paid DO availability and limits, workers.dev caveat, migration prerequisites, security evidence, assumptions, and external verification boundaries.
- `contact-worker/WORK_RECORD.md`: record findings, evidence, decisions, security checks, unknowns, and validation status.

## Validation and remote publication

- `npm --prefix contact-worker test`: 10 tests passed; all external services are mocked.
- Python `tomllib` parsed `wrangler.toml`; Worker name, workers.dev setting, binding, and SQLite migration were asserted.
- `node --check` passed for Worker source and tests; `git diff --check` passed.
- Strengthened mocked Graph assertions cover the exact mailbox endpoint, POST method, text body, and fixed recipient.
- Wrangler is not installed. Attempting to run an ephemeral Wrangler dry-run was denied by the permission gate; no runtime dry-run was performed.
- Cloudflare plan/hostname/bindings and Microsoft 365 RBAC/permissions were not checked live. No real email or deployment occurred.
- No website HTML/CSS or unrelated files were changed.
- Automated tests: passed (10/10).
- Syntax/config checks: passed.
- Commit, push, and remote SHA verification for this follow-up: pending.

### Public source evidence

- Cloudflare docs source `src/content/docs/workers/configuration/routing/workers-dev.mdx`: workers.dev hostname structure, workers.dev enable/disable, and production guidance.
- Cloudflare docs source `src/content/changelog/durable-objects/2025-04-07-durable-objects-free-tier.mdx`: Durable Objects available on Workers Free with plan limits.
- Cloudflare docs source `src/content/partials/durable-objects/do-plans-note.mdx`: Free supports SQLite-backed Durable Objects.
- Cloudflare docs source `src/content/partials/durable-objects/durable-objects-pricing.mdx` and `src/content/docs/durable-objects/platform/pricing.mdx`: compute and SQLite read/write/storage quotas/rates and Free-limit behavior.
- Cloudflare docs source `src/content/docs/durable-objects/reference/durable-object-class-migrations-legacy.mdx`: `new_sqlite_classes` migration requirements.
