import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import worker from "../src/index.js";
import { SubmissionGuard } from "../src/submission-guard.js";

const ORIGIN = "https://medquantllc.com";

function validPayload(overrides = {}) {
  return {
    name: "Ada Example",
    email: "ada@example.com",
    organization: "Example Health",
    subject: "Integration question",
    message: "Please contact me.",
    turnstileToken: "mock-turnstile-token",
    submissionId: randomUUID(),
    ...overrides,
  };
}

function request(payload, options = {}) {
  const headers = new Headers({
    Origin: options.origin ?? ORIGIN,
    "Content-Type": options.contentType ?? "application/json",
    "CF-Connecting-IP": options.ip ?? "192.0.2.10",
  });
  return new Request("https://worker.example/contact", {
    method: options.method ?? "POST",
    headers,
    body: options.body ?? JSON.stringify(payload),
  });
}

function envWithGuard(guardFetch) {
  return {
    ALLOWED_ORIGINS: ORIGIN,
    TURNSTILE_SECRET_KEY: "test-turnstile-secret",
    AZURE_TENANT_ID: "tenant-id",
    AZURE_CLIENT_ID: "client-id",
    AZURE_CLIENT_SECRET: "test-client-secret",
    SUBMISSION_GUARD: {
      idFromName(name) {
        return name;
      },
      get(id) {
        return { fetch: (input, init) => guardFetch(id, input, init) };
      },
    },
  };
}

function installFetch(t, implementation) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = implementation;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

function successfulServiceFetch(t, { onGraph } = {}) {
  const calls = [];
  installFetch(t, async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "medquantllc.com", action: "contact" });
    }
    if (url.includes("/oauth2/v2.0/token")) {
      return Response.json({ access_token: "mock-access-token" });
    }
    if (url === "https://graph.microsoft.com/v1.0/users/info%40medquantllc.com/sendMail") {
      onGraph?.(JSON.parse(init.body), init);
      return new Response(null, { status: 202 });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  });
  return calls;
}

test("accepts a verified contact submission and sends only through the fixed mailbox", async (t) => {
  const submission = validPayload();
  let sentMessage;
  let guardCalls = 0;
  const env = envWithGuard(async () => {
    guardCalls += 1;
    return Response.json({ reserved: true });
  });
  const calls = successfulServiceFetch(t, {
    onGraph(message, init) {
      sentMessage = message;
      assert.equal(init.headers.Authorization, "Bearer mock-access-token");
    },
  });

  const response = await worker.fetch(request(submission), env);

  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: "accepted" });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(guardCalls, 1);
  assert.equal(calls.length, 3);
  assert.deepEqual(sentMessage.message.toRecipients, [
    { emailAddress: { address: "info@medquantllc.com" } },
  ]);
  assert.deepEqual(sentMessage.message.replyTo, [
    { emailAddress: { address: "ada@example.com" } },
  ]);
  assert.equal(new URLSearchParams(calls[1].init.body).get("client_secret"), "test-client-secret");
});

test("rejects a disallowed origin before contacting external services", async (t) => {
  let externalCalls = 0;
  installFetch(t, async () => {
    externalCalls += 1;
    throw new Error("external service should not be called");
  });

  const response = await worker.fetch(
    request(validPayload(), { origin: "https://attacker.example" }),
    envWithGuard(async () => {
      throw new Error("guard should not be called");
    }),
  );

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
  assert.equal(externalCalls, 0);
});

test("rejects invalid input without calling external services", async (t) => {
  let externalCalls = 0;
  installFetch(t, async () => {
    externalCalls += 1;
    throw new Error("external service should not be called");
  });

  const response = await worker.fetch(
    request(validPayload({ email: "not-an-email" })),
    envWithGuard(async () => {
      throw new Error("guard should not be called");
    }),
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_request" });
  assert.equal(externalCalls, 0);
});

test("does not deliver when Turnstile verification fails", async (t) => {
  let graphCalls = 0;
  installFetch(t, async (input) => {
    if (String(input) === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: false });
    }
    graphCalls += 1;
    throw new Error("Graph should not be called");
  });

  const response = await worker.fetch(
    request(validPayload()),
    envWithGuard(async () => {
      throw new Error("guard should not be called");
    }),
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "captcha_failed" });
  assert.equal(graphCalls, 0);
});

test("rejects a Turnstile challenge from an unexpected hostname", async (t) => {
  let guardCalls = 0;
  installFetch(t, async () =>
    Response.json({ success: true, hostname: "attacker.example", action: "contact" }),
  );

  const response = await worker.fetch(
    request(validPayload()),
    envWithGuard(async () => {
      guardCalls += 1;
      return Response.json({ reserved: true });
    }),
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "captcha_failed" });
  assert.equal(guardCalls, 0);
});

test("returns a generic error when Graph delivery fails", async (t) => {
  installFetch(t, async (input) => {
    const url = String(input);
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "medquantllc.com", action: "contact" });
    }
    if (url.includes("/oauth2/v2.0/token")) {
      return Response.json({ access_token: "mock-access-token" });
    }
    if (url === "https://graph.microsoft.com/v1.0/users/info%40medquantllc.com/sendMail") {
      return Response.json({ error_description: "private-upstream-detail" }, { status: 403 });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  });

  const response = await worker.fetch(
    request(validPayload()),
    envWithGuard(async () => Response.json({ reserved: true })),
  );
  const body = await response.text();

  assert.equal(response.status, 502);
  assert.equal(body, '{"error":"temporarily_unavailable"}');
  assert.equal(body.includes("private-upstream-detail"), false);
});

test("returns rate-limit and replay outcomes from the Durable Object", async (t) => {
  const retryResponse = Response.json({ error: "rate_limited" }, {
    status: 429,
    headers: { "Retry-After": "42" },
  });
  const rateLimited = envWithGuard(async () => retryResponse);
  successfulServiceFetch(t);
  const rateResponse = await worker.fetch(request(validPayload()), rateLimited);
  assert.equal(rateResponse.status, 429);
  assert.equal(rateResponse.headers.get("Retry-After"), "42");

  const duplicate = envWithGuard(async () => Response.json({ error: "duplicate_submission" }, { status: 409 }));
  const duplicateResponse = await worker.fetch(request(validPayload()), duplicate);
  assert.equal(duplicateResponse.status, 409);
  assert.deepEqual(await duplicateResponse.json(), { error: "duplicate_submission" });
});

function createGuardContext() {
  const values = new Map();
  return {
    storage: {
      async get(key) {
        return values.get(key);
      },
      async put(key, value) {
        values.set(key, structuredClone(value));
      },
    },
    blockConcurrencyWhile(callback) {
      return callback();
    },
  };
}

test("Durable Object limits each key to five submissions in a rolling 15-minute window", async () => {
  const guard = new SubmissionGuard(createGuardContext());
  const reserve = (submissionId) =>
    guard.fetch(
      new Request("https://submission-guard/reserve", {
        method: "POST",
        body: JSON.stringify({ submissionId }),
      }),
    );

  for (let count = 0; count < 5; count += 1) {
    assert.equal((await reserve(randomUUID())).status, 200);
  }
  const limited = await reserve(randomUUID());
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);
});

test("Durable Object rejects replayed submission identifiers", async () => {
  const guard = new SubmissionGuard(createGuardContext());
  const submissionId = randomUUID();
  const reserve = () =>
    guard.fetch(
      new Request("https://submission-guard/reserve", {
        method: "POST",
        body: JSON.stringify({ submissionId }),
      }),
    );

  assert.equal((await reserve()).status, 200);
  assert.equal((await reserve()).status, 409);
});

test("rejects oversized request bodies", async (t) => {
  let externalCalls = 0;
  installFetch(t, async () => {
    externalCalls += 1;
    throw new Error("external service should not be called");
  });
  const response = await worker.fetch(
    request(null, { body: JSON.stringify({ data: "x".repeat(17 * 1024) }) }),
    envWithGuard(async () => {
      throw new Error("guard should not be called");
    }),
  );

  assert.equal(response.status, 413);
  assert.equal(externalCalls, 0);
});
