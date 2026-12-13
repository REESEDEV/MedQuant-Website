import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const script = await readFile(new URL("../../assets/js/contact-test.js", import.meta.url), "utf8");
const html = await readFile(new URL("../../contact-test.html", import.meta.url), "utf8");

function setup(fetch) {
  const handlers = {};
  const elements = Object.fromEntries([
    ["name", " Jane Example "], ["email", " jane@example.com "], ["organization", ""],
    ["subject", " Test "], ["message", " Hello "],
  ].map(([name, value]) => [name, {
    value, required: name !== "organization", error: "",
    setCustomValidity(error) { this.error = error; },
  }]));
  const fields = { disabled: true };
  const status = { textContent: "" };
  let resets = 0;
  let executes = 0;
  let options;
  const form = {
    elements,
    addEventListener(name, callback) { handlers[name] = callback; },
    reportValidity() { return Object.values(elements).every((field) => !field.error); },
    reset() { for (const field of Object.values(elements)) field.value = ""; },
  };
  const window = { addEventListener(name, callback) { handlers[`window:${name}`] = callback; } };
  const document = { getElementById(id) {
    return { "contact-test-form": form, "contact-fields": fields, "form-status": status }[id];
  } };
  const turnstile = {
    render(selector, config) { assert.equal(selector, "#turnstile-widget"); options = config; return "widget"; },
    reset(id) { assert.equal(id, "widget"); resets++; },
    execute(id) { assert.equal(id, "widget"); executes++; },
  };
  vm.runInNewContext(script, { document, window, turnstile, fetch, crypto: { randomUUID } });
  return {
    window, fields, status, elements, handlers,
    get options() { return options; },
    get resets() { return resets; },
    get executes() { return executes; },
    submit() { handlers.submit({ preventDefault() {} }); },
  };
}

test("page declares required fields, limits and a privacy warning", () => {
  for (const [name, max] of [["name", 100], ["email", 254], ["subject", 150], ["message", 5000]]) {
    assert.match(html, new RegExp(`<${name === "message" ? "textarea" : "input"}[^>]*name="${name}"[^>]*maxlength="${max}"[^>]*required`));
  }
  assert.match(html, /name="organization"[^>]*maxlength="120"/);
  assert.match(html, /patient information, PHI, or other sensitive medical data/i);
  assert.match(html, /<fieldset id="contact-fields" disabled>/);
});

test("required and email validation prevent verification and requests", () => {
  const page = setup(() => assert.fail("unexpected request"));
  page.window.onContactTurnstileLoad();
  for (const name of ["name", "email", "subject", "message"]) {
    const original = page.elements[name].value;
    page.elements[name].value = "   ";
    page.submit();
    assert.ok(page.elements[name].error);
    page.elements[name].value = original;
  }
  page.elements.email.value = "not-an-email";
  page.submit();
  assert.ok(page.elements.email.error);
  assert.equal(page.executes, 0);
});

test("each submission uses a fresh challenge and UUID and handles 202 without claiming delivery", async () => {
  const requests = [];
  let resolveFirst;
  const page = setup((url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    if (requests.length === 1) return new Promise((resolve) => { resolveFirst = resolve; });
    return Promise.resolve({ status: 202 });
  });
  page.window.onContactTurnstileLoad();
  assert.equal(page.options.sitekey, "0x4AAAAAAGso1QXqSYXFbELF");
  assert.equal(page.options.action, "contact");
  assert.equal(page.options.execution, "execute");
  page.submit();
  page.submit();
  assert.equal(page.executes, 1);
  assert.equal(page.fields.disabled, true);
  const first = page.options.callback("token-one");
  page.submit();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://medquant-contact-api.mireese.workers.dev");
  assert.equal(requests[0].init.method, "POST");
  assert.deepEqual(requests[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(Object.keys(requests[0].body).sort(), ["email", "message", "name", "organization", "subject", "submissionId", "turnstileToken"].sort());
  assert.equal(requests[0].body.name, "Jane Example");
  assert.equal(requests[0].body.organization, "");
  assert.equal(requests[0].body.turnstileToken, "token-one");
  assert.match(requests[0].body.submissionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  resolveFirst({ status: 202 });
  await first;
  assert.match(page.status.textContent, /accepted.*delivery has not been confirmed/i);
  assert.equal(page.fields.disabled, false);
  assert.equal(page.elements.message.value, "");
  for (const [name, value] of Object.entries({ name: "Jane", email: "jane@example.com", subject: "Again", message: "Hello" })) page.elements[name].value = value;
  page.submit();
  await page.options.callback("token-two");
  assert.equal(page.resets, 2);
  assert.equal(page.executes, 2);
  assert.equal(requests[1].body.turnstileToken, "token-two");
  assert.notEqual(requests[0].body.submissionId, requests[1].body.submissionId);
});

test("verification errors and expiration do not send a request and require a new challenge", async () => {
  const page = setup(() => assert.fail("unexpected request"));
  page.window.onContactTurnstileLoad();
  for (const callback of ["error-callback", "expired-callback", "timeout-callback"]) {
    page.submit();
    page.options[callback]();
    assert.equal(page.fields.disabled, false);
    assert.match(page.status.textContent, /verification/i);
    await page.options.callback("late-token");
  }
  page.submit();
  await page.options.callback("");
  assert.equal(page.fields.disabled, false);
  assert.equal(page.resets, 4);
});

test("rejections permit a fresh attempt, while uncertain outcomes block retries", async () => {
  for (const [result, expected, blocked] of [
    [{ status: 400 }, /rejected/i, false],
    [{ status: 429 }, /too many/i, false],
    [{ status: 408 }, /outcome is uncertain/i, true],
    [{ status: 409 }, /outcome is uncertain/i, true],
    [{ status: 502 }, /outcome is uncertain/i, true],
    [new Error("offline"), /network error.*outcome is uncertain/i, true],
  ]) {
    let requests = 0;
    const page = setup(async () => { requests++; if (result instanceof Error) throw result; return result; });
    page.window.onContactTurnstileLoad();
    page.submit();
    await page.options.callback("token");
    assert.match(page.status.textContent, expected);
    assert.equal(page.fields.disabled, blocked);
    page.submit();
    assert.equal(page.executes, blocked ? 1 : 2);
    assert.equal(requests, 1);
  }
});

test("unavailable verification leaves the form disabled", () => {
  const page = setup(() => assert.fail("unexpected request"));
  page.handlers["window:load"]();
  page.submit();
  assert.equal(page.fields.disabled, true);
  assert.match(page.status.textContent, /could not be loaded/i);
  assert.equal(page.executes, 0);
});
