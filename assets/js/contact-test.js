(() => {
  const form = document.getElementById("contact-form") || document.getElementById("contact-test-form");
  const fields = document.getElementById("contact-fields");
  const status = document.getElementById("form-status");
  const names = ["name", "email", "organization", "subject", "message"];
  let widget;
  let phase = "loading";

  function setStatus(message) {
    status.textContent = message;
  }

  function challengeFailed(message) {
    if (phase !== "challenge") return;
    phase = "idle";
    fields.disabled = false;
    setStatus(message);
  }

  async function send(token) {
    if (phase !== "challenge") return;
    if (!token) {
      challengeFailed("Verification failed. Please try again.");
      return;
    }
    phase = "sending";
    setStatus("Submitting message...");
    const payload = Object.fromEntries(names.map((name) => [name, form.elements[name].value.trim()]));
    payload.turnstileToken = token;
    try {
      payload.submissionId = crypto.randomUUID();
    } catch {
      phase = "idle";
      fields.disabled = false;
      setStatus("A secure submission identifier could not be generated. Reload the page to try again.");
      return;
    }

    try {
      const response = await fetch("https://medquant-contact-api.mireese.workers.dev", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (response.status === 202) {
        form.reset();
        setStatus("Request accepted. Email delivery has not been confirmed.");
      } else if ([400, 403, 405, 413, 415, 429].includes(response.status)) {
        setStatus(response.status === 429
          ? "Too many submissions. Wait before trying again."
          : "The request was rejected. Check your details and verification before trying again.");
      } else {
        phase = "blocked";
        setStatus("The outcome is uncertain. Do not retry until the delivery outcome has been checked.");
        return;
      }
      phase = "idle";
      fields.disabled = false;
    } catch {
      phase = "blocked";
      setStatus("A network error occurred and the outcome is uncertain. Do not retry until the delivery outcome has been checked.");
    }
  }

  window.onContactTurnstileLoad = () => {
    try {
      widget = turnstile.render("#turnstile-widget", {
        sitekey: "0x4AAAAAAGso1QXqSYXFbELF",
        action: "contact",
        size: form.id === "contact-form" ? "compact" : "normal",
        execution: "execute",
        appearance: "interaction-only",
        retry: "never",
        "refresh-expired": "never",
        callback: send,
        "error-callback": () => challengeFailed("Verification failed. Please try again."),
        "expired-callback": () => challengeFailed("Verification expired. Please try again."),
        "timeout-callback": () => challengeFailed("Verification timed out. Please try again."),
      });
      phase = "idle";
      fields.disabled = false;
      setStatus("Ready to verify and submit.");
    } catch {
      setStatus("Verification could not be loaded. Reload the page to try again.");
    }
  };

  window.addEventListener("load", () => {
    if (phase === "loading") setStatus("Verification could not be loaded. Reload the page to try again.");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (phase !== "idle") return;

    for (const name of names) {
      const field = form.elements[name];
      const value = field.value.trim();
      let error = field.required && !value ? "Please fill out this field." : "";
      if (name === "email" && value && !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/u.test(value)) {
        error = "Enter a valid email address.";
      }
      field.setCustomValidity(error);
    }
    if (!form.reportValidity()) return;

    phase = "challenge";
    fields.disabled = true;
    setStatus("Complete verification to submit.");
    try {
      turnstile.reset(widget);
      turnstile.execute(widget);
    } catch {
      challengeFailed("Verification could not start. Please try again.");
    }
  });

  form.addEventListener("input", (event) => {
    if (typeof event.target.setCustomValidity === "function") event.target.setCustomValidity("");
  });
})();
