# Contact Worker implementation

## Scope and request contract

This directory contains a standalone Cloudflare Worker API. It does not modify the static website, add a browser form, deploy a Worker, or send messages during tests. The website currently has no contact form; a future frontend integration must submit to the deployed Worker using the contract below.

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

`wrangler.toml` defines the Worker entry point, exact allowed origin, SQLite-backed Durable Object binding, and first migration. It deliberately sets `workers_dev = false`; configure an approved Worker route or custom domain before any deployment.

From `contact-worker/`, set the four secret values in the Cloudflare Worker environment without placing them in source control:

```sh
npx wrangler secret put AZURE_TENANT_ID
npx wrangler secret put AZURE_CLIENT_ID
npx wrangler secret put AZURE_CLIENT_SECRET
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Run locally from `contact-worker/`:

```sh
npm test
npx wrangler dev
```

`npm test` uses mocked Turnstile, token, Graph, and Durable Object services. It does not make network requests or send email. Before enabling the endpoint, provision the Turnstile widget for `medquantllc.com` with action `contact`, verify that the existing Exchange Application RBAC scope remains restricted to the designated mailbox, and configure the intended Worker route. Deployment and tenant configuration are intentionally outside this implementation.
