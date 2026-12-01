const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const Gate = require("./gate.js");

const EXPECTED = "c1d2628e54a597217555fd2dd03184cdfe1c9510722d2910011591a8051dcf9f";

function memoryStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    getItem: function (key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem: function (key, value) {
      data[key] = String(value);
    },
  };
}

function createDocument() {
  const elements = {};
  function make(id) {
    const listeners = {};
    const node = {
      id: id,
      hidden: id === "gate-error",
      value: "",
      focused: false,
      addEventListener: function (type, fn) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      dispatch: function (type) {
        const ev = {
          type: type,
          defaultPrevented: false,
          preventDefault: function () { this.defaultPrevented = true; },
        };
        (listeners[type] || []).forEach(function (fn) { fn(ev); });
        return ev;
      },
      focus: function () { node.focused = true; },
    };
    elements[id] = node;
    return node;
  }
  make("gate");
  make("gate-form");
  make("gate-password");
  make("gate-error");
  const classes = new Set();
  return {
    documentElement: {
      classList: {
        add: function (name) { classes.add(name); },
        contains: function (name) { return classes.has(name); },
      },
    },
    getElementById: function (id) { return elements[id] || null; },
  };
}

test("expected digest is the configured comparison target", function () {
  assert.equal(Gate.EXPECTED_SHA256, EXPECTED);
  assert.equal(Gate.STORAGE_KEY, "patent-search-unlock");
});

test("sha256Hex hashes UTF-8 text with crypto.subtle", async function () {
  const sample = "以图";
  const digest = await Gate.sha256Hex(sample);
  const utf8 = crypto.createHash("sha256").update(sample, "utf8").digest("hex");
  const latin1 = crypto.createHash("sha256").update(Buffer.from(sample, "latin1")).digest("hex");
  assert.equal(digest, utf8);
  assert.notEqual(digest, latin1);
});

test("password check rejects strings that are not the configured secret", async function () {
  assert.equal(await Gate.passwordMatches(""), false);
  assert.equal(await Gate.passwordMatches("wrong-password"), false);
  assert.equal(await Gate.passwordMatches(EXPECTED), false);
});

test("unlock flag stores the digest and ignores other stored values", function () {
  const storage = memoryStorage();
  assert.equal(Gate.isUnlocked(storage), false);
  Gate.rememberUnlock(storage);
  assert.equal(storage.getItem(Gate.STORAGE_KEY), EXPECTED);
  assert.equal(Gate.isUnlocked(storage), true);
  storage.setItem(Gate.STORAGE_KEY, EXPECTED.slice(0, -1) + "0");
  assert.equal(Gate.isUnlocked(storage), false);
  storage.setItem(Gate.STORAGE_KEY, "1");
  assert.equal(Gate.isUnlocked(storage), false);
});

test("a wrong form submit shows the error and does not unlock", async function () {
  const doc = createDocument();
  const storage = memoryStorage();
  let opened = 0;
  Gate.attach({
    document: doc,
    storage: storage,
    matches: async function () { return false; },
    onUnlock: function () { opened += 1; },
  });
  const input = doc.getElementById("gate-password");
  input.value = "nope";
  const ev = doc.getElementById("gate-form").dispatch("submit");
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(opened, 0);
  assert.equal(doc.getElementById("gate-error").hidden, false);
  assert.equal(doc.documentElement.classList.contains("gate-open"), false);
  assert.equal(storage.getItem(Gate.STORAGE_KEY), null);
  assert.equal(input.value, "nope");
});

test("a matching submit stores the digest, clears the field, and opens once", async function () {
  const doc = createDocument();
  const storage = memoryStorage();
  let opened = 0;
  Gate.attach({
    document: doc,
    storage: storage,
    matches: async function (value) { return value === "sample-ok"; },
    onUnlock: function () { opened += 1; },
  });
  const input = doc.getElementById("gate-password");
  input.value = "sample-ok";
  doc.getElementById("gate-form").dispatch("submit");
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(opened, 1);
  assert.equal(storage.getItem(Gate.STORAGE_KEY), EXPECTED);
  assert.notEqual(storage.getItem(Gate.STORAGE_KEY), "sample-ok");
  assert.equal(input.value, "");
  assert.equal(doc.getElementById("gate-error").hidden, true);
  assert.equal(doc.documentElement.classList.contains("gate-open"), true);
  doc.getElementById("gate-form").dispatch("submit");
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(opened, 1);
});

test("an existing unlock flag opens without waiting for submit", function () {
  const doc = createDocument();
  const storage = memoryStorage();
  storage.setItem(Gate.STORAGE_KEY, EXPECTED);
  let opened = 0;
  Gate.attach({
    document: doc,
    storage: storage,
    onUnlock: function () { opened += 1; },
  });
  assert.equal(opened, 1);
  assert.equal(doc.documentElement.classList.contains("gate-open"), true);
});

test("index.html shows the gate and defers catalog boot until unlock", function () {
  const html = fs.readFileSync(require("node:path").join(__dirname, "index.html"), "utf8");
  const gateJs = fs.readFileSync(require("node:path").join(__dirname, "gate.js"), "utf8");
  assert.match(gateJs, new RegExp(EXPECTED));
  assert.match(html, /id="gate"/);
  assert.match(html, /id="gate-title"[^>]*>以图搜外观专利</);
  assert.match(html, /id="gate-password"[^>]*type="password"/);
  assert.match(html, /id="gate-form"[\s\S]*type="submit"[^>]*>进入</);
  assert.match(html, /id="gate-error"[^>]*>密码错误</);
  assert.match(html, /PatentGate\.attach\(/);
  assert.match(html, /function beginApp\(\)/);
  assert.match(html, /window\.__patentUnlocked/);
  assert.match(html, /const OFFICIAL_DETAIL_PROXY = "https:\/\/euipo-design\.netlify\.app\/euipo-design\/";/);
  const gateSrc = html.indexOf('src="gate.js"');
  const attachAt = html.indexOf("PatentGate.attach");
  const ortAt = html.indexOf('src="vendor/ort/ort.wasm.min.js"');
  assert.ok(gateSrc >= 0 && attachAt > gateSrc && attachAt < ortAt);
  const def = html.indexOf("function start()");
  const begin = html.indexOf("function beginApp()");
  const call = html.indexOf("start()", begin);
  assert.ok(def >= 0 && begin > def && call > begin);
  assert.equal(html.indexOf("start()", call + "start()".length), -1);
});
