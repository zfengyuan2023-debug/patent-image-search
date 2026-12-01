/* Client-side gate. The comparison target is a SHA-256 digest, not a password. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PatentGate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const EXPECTED_SHA256 = "c1d2628e54a597217555fd2dd03184cdfe1c9510722d2910011591a8051dcf9f";
  const STORAGE_KEY = "patent-search-unlock";

  function sha256Hex(text) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle || typeof subtle.digest !== "function") {
      return Promise.reject(new Error("SHA-256 is not available"));
    }
    const bytes = new TextEncoder().encode(text == null ? "" : String(text));
    return subtle.digest("SHA-256", bytes).then(function (buf) {
      const view = new Uint8Array(buf);
      let hex = "";
      for (let i = 0; i < view.length; i++) {
        const b = view[i];
        hex += (b < 16 ? "0" : "") + b.toString(16);
      }
      return hex;
    });
  }

  function hexEqual(a, b) {
    a = String(a || "").toLowerCase();
    b = String(b || "").toLowerCase();
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function isUnlocked(storage) {
    try {
      return hexEqual(storage.getItem(STORAGE_KEY), EXPECTED_SHA256);
    } catch (e) {
      return false;
    }
  }

  function rememberUnlock(storage) {
    storage.setItem(STORAGE_KEY, EXPECTED_SHA256);
  }

  function passwordMatches(password) {
    return sha256Hex(password).then(function (digest) {
      return hexEqual(digest, EXPECTED_SHA256);
    });
  }

  function attach(options) {
    const doc = options.document;
    const storage = options.storage;
    const onUnlock = typeof options.onUnlock === "function" ? options.onUnlock : function () {};
    const matches = typeof options.matches === "function" ? options.matches : passwordMatches;
    let started = false;

    function open() {
      if (started) return;
      started = true;
      const input = doc.getElementById("gate-password");
      if (input) input.value = "";
      const error = doc.getElementById("gate-error");
      if (error) error.hidden = true;
      doc.documentElement.classList.add("gate-open");
      onUnlock();
    }

    if (isUnlocked(storage)) {
      open();
      return;
    }

    const form = doc.getElementById("gate-form");
    const input = doc.getElementById("gate-password");
    const error = doc.getElementById("gate-error");
    if (!form || !input || !error) return;

    input.addEventListener("input", function () {
      error.hidden = true;
    });
    if (typeof input.focus === "function") input.focus();

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (started) return;
      const value = input.value;
      Promise.resolve()
        .then(function () { return matches(value); })
        .then(function (ok) {
          if (started) return;
          if (!ok) {
            error.hidden = false;
            if (typeof input.focus === "function") input.focus();
            return;
          }
          try { rememberUnlock(storage); } catch (e) {}
          open();
        })
        .catch(function () {
          if (!started) error.hidden = false;
        });
    });
  }

  return {
    EXPECTED_SHA256: EXPECTED_SHA256,
    STORAGE_KEY: STORAGE_KEY,
    sha256Hex: sha256Hex,
    isUnlocked: isUnlocked,
    rememberUnlock: rememberUnlock,
    passwordMatches: passwordMatches,
    attach: attach,
  };
});
