# Contact Worker implementation

## Scope and request contract

This directory contains a standalone Cloudflare Worker API. It does not modify the static website, add a browser form, or send messages during tests. The website currently has no contact form; a future frontend integration must submit to the deployed Worker using the contract below.

The endpoint accepts `POST` requests with `Content-Type: application/json` from the exact origin configured by `ALLOWED_ORIGINS`. The production default is `https://medquantllc.com`. The request body is:

```json
{
  "name": "Jane Example",
  "email": "jane@example.com",
  "organization": "Example Health",
  "subject": "Integration inquiry",
  "message": "Please contact me.",
  "turnstileToken": "<fresh Turnstile response token>",
  "submissionId": "<new UUID for this submission>"
}
```

`organization` is optional. The other fields are required. The Turnstile widget must use the `contact` action, and its hostname must be `medquantllc.com`. Generate a fresh UUID for each new submission. Do not retry a failed submission with the same Turnstile token; obtain a fresh token. Successful requests return `202` with `{"status":"accepted"}`. Errors use generic codes and never include upstream response details.

## Security and delivery

- Turnstile is verified server-side with `TURNSTILE_SECRET_KEY`; a challenge succeeds only when Cloudflare reports success, the expected hostname, and the `contact` action.
- Request size, content type, field lengths, email shape, and control characters are checked before external service calls.
- The Durable Object tracks a rolling limit of five submissions per client IP per 15 minutes and rejects a repeated UUID for 24 hours. State is reserved before Graph delivery, so an ambiguous delivery failure cannot cause an automatic duplicate send. Do not retry with a new UUID until the delivery outcome is understood.
- Microsoft Graph uses the client-credentials flow with `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET`. These are Cloudflare secrets, not checked-in variables.
- The sender and sole recipient are fixed in code to `info@medquantllc.com`. The submitter address is only used as `Reply-To`; callers cannot select another sender or recipient.
- The repository contains no Exchange Application RBAC configuration to modify. Configure/retain the existing Exchange Application RBAC assignment scoped to the `info@medquantllc.com` mailbox and do not grant tenant-wide mailbox access. This Worker does not request or configure Graph permissions itself; the existing tenant-side restriction remains authoritative.
- The Worker requires the Cloudflare-provided `CF-Connecting-IP` header and fails closed if the Durable Object binding or upstream verification/authentication/delivery service is unavailable.
- CORS allows only the configured site origin. CORS is not an authentication mechanism; Turnstile, validation, the Durable Object, and mailbox-scoped RBAC remain necessary.

## Cloudflare configuration

`wrangler.toml` targets the reported existing Worker name, `medquant-contact-api`, and sets `workers_dev = true`. Cloudflare documents the URL format as `<worker-name>.<account-subdomain>.workers.dev`; with the owner-reported `mireese` subdomain, the URL is `medquant-contact-api.mireese.workers.dev`. This requires no DNS change or separate Worker application, assuming the existing Worker and account subdomain are accurate and available to the deploy identity. They were not independently checked in Cloudflare.

Cloudflare describes workers.dev as intended for personal/hobby projects and recommends a Worker route or custom domain rather than workers.dev for business-critical production workloads. This configuration preserves the owner's requested architecture, but that documented production caveat should be considered before deployment. No route or domain is added here.

The configuration also defines the entry point, exact allowed origin, SQLite-backed Durable Object binding, and first migration. `SUBMISSION_GUARD` binds `SubmissionGuard`; `new_sqlite_classes = ["SubmissionGuard"]` declares the SQLite-backed class. Applying this migration on first deployment creates/activates an additional Durable Object resource for this Worker. No KV, R2, Queue, route, or other Cloudflare resource is configured here.

The code uses exactly the existing secret names `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and `TURNSTILE_SECRET_KEY`. Secret values were not accessed, changed, rotated, or printed. Keep them configured as secrets on the target Worker.

### Durable Object plan and cost

The Durable Object uses Workers runtime APIs (`blockConcurrencyWhile`, storage `get`/`put`) and stores a timestamp list and submission UUIDs by hashed client-IP key. It allows five reservations in a rolling 15-minute window and rejects the same UUID for 24 hours. Old entries are pruned on the next reservation for that object. Submitted message bodies are not persisted.

Cloudflare documents SQLite-backed Durable Objects as available on Workers Free; the Free plan only supports the SQLite storage backend. Documented Free limits are 100,000 Durable Object requests/day, 13,000 GB-seconds/day, 5 million SQLite row reads/day, 100,000 row writes/day, and 5 GB of SQLite storage. If any Free limit is exceeded, further Durable Object operations may fail until the daily limit resets; Cloudflare states Workers Free users are not charged for SQLite storage. On Workers Paid, current documented included allowances and overage rates include 1 million DO requests/month then $0.15/million, 400,000 GB-s/month then $12.50/million, and SQLite storage beyond 5 GB-month at $0.20/GB-month; row-read/write rates also apply beyond their included allowances. These published values can change; confirm the target plan before deployment.

The Durable Object class/namespace and SQLite storage are required Cloudflare resources; the declared migration must be applied. No external paid service is introduced by this design. The code only stores rate/replay metadata, but stale timestamps and UUIDs are pruned on the next request for a given IP; if an IP never submits again, its expired metadata can remain stored. This is not message content, but it can contribute to persistent SQLite usage on a Paid account. Nothing was provisioned during this review.

The `v1` migration is appropriate only if it is the target Worker’s first migration and `SubmissionGuard` has no existing namespace. Before deployment, inspect the existing Worker’s migration history and class storage backend. Use a new unique migration tag if earlier migrations exist; an existing key-value-backed `SubmissionGuard` cannot be converted in place by declaring it in `new_sqlite_classes`.

The Worker uses standard Workers Web APIs and Durable Object APIs. Wrangler is not installed in the repository. No Wrangler dry-run or Cloudflare runtime simulation was performed; Node tests are mocked and do not substitute for a live Cloudflare runtime check.

Keep the four existing secret bindings on the target Cloudflare Worker; do not replace or rotate them. The implementation uses the established variable names listed above. This review did not read or write Cloudflare secrets, and no secret commands are needed for this configuration correction.

Run locally from `contact-worker/`:

```sh
npm test
npx wrangler dev
```

`npm test` uses mocked Turnstile, token, Graph, and Durable Object services. It does not make network requests or send email. Before enabling the endpoint, confirm access to the existing Worker and account subdomain, plan quotas/billing for Durable Objects, the existing secret bindings, the Turnstile widget hostname/action, and the tenant’s existing Exchange Application RBAC scope.

### Microsoft Graph authorization

The Worker uses the existing client-credentials flow with the `.default` scope, which uses only app permissions already configured in Entra. It does not configure or grant `Mail.Send` or any other permission. The Graph request targets `/users/info%40medquantllc.com/sendMail`, sends only to `info@medquantllc.com`, and uses the submitter address only as `Reply-To`, matching the intended mailbox-scoped RBAC use. The owner-reported `InScope=True` for `info@medquantllc.com` and `False` for `michaelreese@medquantllc.com` and `inaelbaar@medquantllc.com` were not independently verified; live authorization requires tenant access.

## Cloudflare documentation references

- [Workers `workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) — hostname format, `workers_dev` behavior, and production guidance.
- [Durable Objects pricing and limits](https://developers.cloudflare.com/durable-objects/platform/pricing/) — Free/Paid compute and SQLite storage allowances.
- [Durable Objects Free plan availability](https://developers.cloudflare.com/changelog/2025-04-07-durable-objects-free-tier/) — SQLite-backed Durable Objects on Workers Free.
- [Durable Object migrations](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/) — `new_sqlite_classes` migration behavior and storage constraints.

### Security review

- Server-side Turnstile validation checks `success`, hostname `medquantllc.com`, and action `contact`.
- Request size is capped at 16 KiB, and type, field lengths, email shape, UUID format, and control characters are checked.
- Exact-origin CORS is enforced; it is not treated as authentication.
- No request/message content is logged by Worker source. Only rate/replay metadata is stored in the Durable Object.
- Generic error responses do not reveal upstream response content, credentials, or tokens.
- Secret variable names match the requested names; actual binding values were not accessed.

### Validation boundaries

The test suite mocks Turnstile, Entra token, Graph, and Durable Object services; it sends no real email. Configuration syntax, JavaScript syntax, and the request construction are locally testable. Cloudflare plan, deployed Worker identity/URL, secret bindings, and Microsoft 365 RBAC/app permissions cannot be verified without access to those accounts. No deployment, DNS change, tenant-permission change, email, or resource provisioning was performed.
