const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const script = fs.readFileSync("assets/js/contact-test.js", "utf8");

function setup({ id = "contact-form", response = 202, uuid = () => "test-uuid" } = {}) {
  const listeners = {};
  const windowListeners = {};
  const values = {
    name: "  Example Name  ",
    email: " person@example.com ",
    organization: " Example Org ",
    subject: " Inquiry ",
    message: " Hello ",
  };
  const elements = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, {
    value,
    required: name !== "organization",
    error: "",
    setCustomValidity(error) { this.error = error; },
  }]));
  const form = {
    id,
    elements,
    addEventListener(name, callback) { listeners[name] = callback; },
    reportValidity() { return Object.values(elements).every((field) => !field.error); },
    reset() { Object.values(elements).forEach((field) => { field.value = ""; }); },
  };
  const fields = { disabled: true };
  const status = { textContent: "" };
  const calls = { resets: 0, executions: 0, requests: [] };
  const turnstile = {
    render(selector, options) { calls.selector = selector; calls.options = options; return "widget"; },
    reset(widget) { assert.equal(widget, "widget"); calls.resets++; },
    execute(widget) { assert.equal(widget, "widget"); calls.executions++; },
  };
  const window = { addEventListener(name, callback) { windowListeners[name] = callback; } };
  const context = {
    window,
    document: { getElementById(name) {
      return name === id ? form : name === "contact-fields" ? fields : name === "form-status" ? status : null;
    } },
    turnstile,
    crypto: { randomUUID: uuid },
    fetch: async (url, options) => {
      calls.requests.push({ url, options });
      if (response instanceof Error) throw response;
      return { status: response };
    },
  };
  vm.runInNewContext(script, context);
  return {
    form, fields, status, calls, window, windowListeners,
    submit() { listeners.submit({ preventDefault() {} }); },
    input(field) { listeners.input({ target: field }); },
  };
}

for (const id of ["contact-form", "contact-test-form"]) {
  test(`${id} verifies and sends a trimmed request`, async () => {
    const app = setup({ id });
    app.window.onContactTurnstileLoad();
    assert.equal(app.fields.disabled, false);
    assert.equal(app.calls.options.action, "contact");
    assert.equal(app.calls.options.size, id === "contact-form" ? "compact" : "normal");
    app.submit();
    assert.equal(app.fields.disabled, true);
    assert.equal(app.calls.resets, 1);
    assert.equal(app.calls.executions, 1);
    await app.calls.options.callback("test-token");
    assert.equal(app.calls.requests.length, 1);
    const { url, options } = app.calls.requests[0];
    assert.equal(url, "https://medquant-contact-api.mireese.workers.dev");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), {
      name: "Example Name", email: "person@example.com", organization: "Example Org",
      subject: "Inquiry", message: "Hello", turnstileToken: "test-token", submissionId: "test-uuid",
    });
    assert.match(app.status.textContent, /accepted.*not been confirmed/i);
    assert.equal(app.fields.disabled, false);
    assert.equal(app.form.elements.message.value, "");
  });
}

test("validates whitespace and email, and clears errors on input", () => {
  const app = setup();
  app.window.onContactTurnstileLoad();
  app.form.elements.name.value = "   ";
  app.form.elements.email.value = "not-an-email";
  app.submit();
  assert.match(app.form.elements.name.error, /fill out/i);
  assert.match(app.form.elements.email.error, /valid email/i);
  assert.equal(app.calls.executions, 0);
  app.input(app.form.elements.name);
  assert.equal(app.form.elements.name.error, "");
});

test("prevents duplicate submissions and refreshes verification after a rejection", async () => {
  let nextId = 0;
  const app = setup({ response: 429, uuid: () => `test-uuid-${++nextId}` });
  app.window.onContactTurnstileLoad();
  app.submit();
  app.submit();
  assert.equal(app.calls.executions, 1);
  await app.calls.options.callback("first-token");
  assert.match(app.status.textContent, /too many/i);
  app.submit();
  assert.equal(app.calls.executions, 2);
  assert.equal(app.calls.resets, 2);
  await app.calls.options.callback("second-token");
  const payloads = app.calls.requests.map((request) => JSON.parse(request.options.body));
  assert.notEqual(payloads[0].submissionId, payloads[1].submissionId);
  assert.notEqual(payloads[0].turnstileToken, payloads[1].turnstileToken);
});

for (const response of [400, 403, 405, 413, 415]) {
  test(`HTTP ${response} reports a rejection`, async () => {
    const app = setup({ response });
    app.window.onContactTurnstileLoad();
    app.submit();
    await app.calls.options.callback("test-token");
    assert.match(app.status.textContent, /rejected/i);
    assert.equal(app.fields.disabled, false);
  });
}

for (const response of [500, new Error("offline")]) {
  test(`uncertain ${response instanceof Error ? "network failure" : "server response"} blocks retries`, async () => {
    const app = setup({ response });
    app.window.onContactTurnstileLoad();
    app.submit();
    await app.calls.options.callback("test-token");
    assert.match(app.status.textContent, /uncertain.*do not retry/i);
    assert.equal(app.fields.disabled, true);
    app.submit();
    assert.equal(app.calls.requests.length, 1);
    assert.equal(app.calls.executions, 1);
  });
}

test("verification failures recover without sending", async () => {
  const app = setup();
  app.window.onContactTurnstileLoad();
  for (const callback of ["error-callback", "expired-callback", "timeout-callback"]) {
    app.submit();
    app.calls.options[callback]();
    assert.equal(app.fields.disabled, false);
    assert.match(app.status.textContent, /verification/i);
  }
  app.submit();
  await app.calls.options.callback("");
  assert.equal(app.fields.disabled, false);
  assert.equal(app.calls.requests.length, 0);
});

test("unavailable verification or secure identifiers cannot send", async () => {
  const loading = setup();
  loading.windowListeners.load();
  assert.match(loading.status.textContent, /could not be loaded/i);
  assert.equal(loading.fields.disabled, true);
  const app = setup({ uuid() { throw new Error("unavailable"); } });
  app.window.onContactTurnstileLoad();
  app.submit();
  await app.calls.options.callback("test-token");
  assert.match(app.status.textContent, /identifier could not be generated/i);
  assert.equal(app.calls.requests.length, 0);
  assert.equal(app.fields.disabled, false);
});
