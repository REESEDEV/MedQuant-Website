import { SubmissionGuard } from "./submission-guard.js";

const SENDER = "info@medquantllc.com";
const SITE_HOSTNAME = "medquantllc.com";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const GRAPH_TOKEN_SCOPE = "https://graph.microsoft.com/.default";
const MAX_BODY_BYTES = 16 * 1024;
const SERVICE_TIMEOUT_MS = 10_000;

class ClientError extends Error {
  constructor(status, code, headers = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

class ServiceError extends Error {}

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function responseHeaders(origin, env) {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  });

  if (origin && allowedOrigins(env).includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
  }

  return headers;
}

function jsonResponse(body, status, origin, env, extraHeaders = {}) {
  const headers = responseHeaders(origin, env);
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function validateOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigins(env).includes(origin)) {
    throw new ClientError(403, "origin_not_allowed");
  }
  return origin;
}

async function readRequestBody(request) {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new ClientError(415, "unsupported_media_type");
  }

  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new ClientError(413, "request_too_large");
  }

  if (!request.body) {
    throw new ClientError(400, "invalid_request");
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new ClientError(413, "request_too_large");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ClientError(400, "invalid_request");
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new ClientError(400, "invalid_request");
  }
}

function textField(value, maximum, { allowNewlines = false } = {}) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum) return null;
  const controls = allowNewlines ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  return controls.test(normalized) ? null : normalized;
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ClientError(400, "invalid_request");
  }

  const name = textField(payload.name, 100);
  const email = textField(payload.email, 254);
  const organization =
    payload.organization === undefined || payload.organization === ""
      ? ""
      : textField(payload.organization, 120);
  const subject = textField(payload.subject, 150);
  const message = textField(payload.message, 5000, { allowNewlines: true });
  const turnstileToken = textField(payload.turnstileToken, 2048);
  const submissionId = textField(payload.submissionId, 36);

  if (
    !name ||
    !email ||
    !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/u.test(email) ||
    organization === null ||
    !subject ||
    !message ||
    !turnstileToken ||
    !submissionId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)
  ) {
    throw new ClientError(400, "invalid_request");
  }

  return { name, email, organization, subject, message, turnstileToken, submissionId };
}

function clientIp(request) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (ip.length > 45 || !/^[0-9a-f:.]+$/i.test(ip)) {
    throw new ClientError(400, "invalid_request");
  }
  return ip;
}

async function fetchWithTimeout(url, init) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SERVICE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new ServiceError("upstream_unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

async function jsonFrom(response) {
  try {
    return await response.json();
  } catch {
    throw new ServiceError("invalid_upstream_response");
  }
}

async function verifyTurnstile(token, ip, submissionId, secret) {
  const form = new URLSearchParams({
    secret,
    response: token,
    remoteip: ip,
    idempotency_key: submissionId,
  });
  const response = await fetchWithTimeout(TURNSTILE_VERIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!response.ok) throw new ServiceError("turnstile_unavailable");

  const result = await jsonFrom(response);
  return (
    result?.success === true &&
    result.hostname === SITE_HOSTNAME &&
    result.action === "contact"
  );
}

async function reserveSubmission(binding, ip, submissionId) {
  if (!binding) throw new ServiceError("submission_guard_unavailable");

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const name = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const id = binding.idFromName(name);
  const stub = binding.get(id);
  let response;
  try {
    response = await stub.fetch("https://submission-guard/reserve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submissionId }),
    });
  } catch {
    throw new ServiceError("submission_guard_unavailable");
  }

  if (response.status === 429) {
    const retryAfter = response.headers.get("Retry-After") ?? "1";
    throw new ClientError(429, "rate_limited", { "Retry-After": retryAfter });
  }
  if (response.status === 409) throw new ClientError(409, "duplicate_submission");
  if (!response.ok) throw new ServiceError("submission_guard_unavailable");

  const result = await jsonFrom(response);
  if (result?.reserved !== true) throw new ServiceError("submission_guard_unavailable");
}

async function sendEmail(env, submission) {
  const { AZURE_TENANT_ID: tenantId, AZURE_CLIENT_ID: clientId, AZURE_CLIENT_SECRET: clientSecret } = env;
  if (![tenantId, clientId, clientSecret].every((value) => typeof value === "string" && value.trim())) {
    throw new ServiceError("graph_configuration_unavailable");
  }

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
  const tokenForm = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope: GRAPH_TOKEN_SCOPE,
  });
  const tokenResponse = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenForm,
  });
  if (!tokenResponse.ok) throw new ServiceError("graph_authentication_failed");

  const tokenResult = await jsonFrom(tokenResponse);
  if (typeof tokenResult?.access_token !== "string" || !tokenResult.access_token) {
    throw new ServiceError("graph_authentication_failed");
  }

  const bodyLines = [
    `Name: ${submission.name}`,
    `Email: ${submission.email}`,
    ...(submission.organization ? [`Organization: ${submission.organization}`] : []),
    `Subject: ${submission.subject}`,
    "",
    submission.message,
  ];
  const graphUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(SENDER)}/sendMail`;
  const graphResponse = await fetchWithTimeout(graphUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenResult.access_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: {
        subject: `Website contact: ${submission.subject}`,
        body: { contentType: "Text", content: bodyLines.join("\n") },
        toRecipients: [{ emailAddress: { address: SENDER } }],
        replyTo: [{ emailAddress: { address: submission.email } }],
      },
    }),
  });
  if (!graphResponse.ok) throw new ServiceError("graph_delivery_failed");
}

async function handleRequest(request, env) {
  let origin;
  try {
    origin = validateOrigin(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: responseHeaders(origin, env) });
    }
    if (request.method !== "POST") {
      throw new ClientError(405, "method_not_allowed", { Allow: "POST, OPTIONS" });
    }

    const ip = clientIp(request);
    const submission = validatePayload(await readRequestBody(request));
    if (
      typeof env.TURNSTILE_SECRET_KEY !== "string" ||
      !env.TURNSTILE_SECRET_KEY.trim()
    ) {
      throw new ServiceError("turnstile_configuration_unavailable");
    }
    const turnstileValid = await verifyTurnstile(
      submission.turnstileToken,
      ip,
      submission.submissionId,
      env.TURNSTILE_SECRET_KEY,
    );
    if (!turnstileValid) throw new ClientError(400, "captcha_failed");

    await reserveSubmission(env.SUBMISSION_GUARD, ip, submission.submissionId);
    await sendEmail(env, submission);
    return jsonResponse({ status: "accepted" }, 202, origin, env);
  } catch (error) {
    if (error instanceof ClientError) {
      return jsonResponse({ error: error.code }, error.status, origin, env, error.headers);
    }
    if (error instanceof ServiceError) {
      return jsonResponse({ error: "temporarily_unavailable" }, 502, origin, env);
    }
    return jsonResponse({ error: "internal_error" }, 500, origin, env);
  }
}

export { SubmissionGuard };

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
