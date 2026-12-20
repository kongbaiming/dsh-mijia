import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { BridgeError } from "../../lib/bridge-client.js";
import { API_PATH, QR_PATH, registerMijiaHttp } from "../../lib/http-api.js";

const JSON_TYPE = "application/json";
const MAX_BODY_BYTES = 32 * 1024;

async function harness(t, overrides = {}) {
  const routes = new Map();
  const calls = [];
  const disposers = [];
  let cleanupCount = 0;
  const record = (op, args) => {
    const entry = args === undefined ? { op } : { op, args };
    calls.push(entry);
    if (Object.hasOwn(overrides.fail ?? {}, op)) throw overrides.fail[op];
    return entry;
  };
  // Deliberately explicit: an accidental extra route in the dispatcher must fail.
  const operations = {
    status: () => record("status"),
    homes: () => record("homes"),
    devices: (args) => record("devices", args),
    scenes: (args) => record("scenes", args),
    device: (args) => record("device", args),
    startLogin: () => record("startLogin"),
    cancelLogin: () => record("cancelLogin"),
    logout: () => record("logout"),
    control: (args) => record("control", args),
    action: (args) => record("action", args),
    runScene: (args) => record("runScene", args),
  };
  const login = {
    qrImage(version) {
      calls.push({ op: "qrImage", args: version });
      if (Object.hasOwn(overrides, "qrImage")) throw overrides.qrImage;
      if (Object.hasOwn(overrides, "qrBytes")) return overrides.qrBytes;
      return Buffer.from([137, 80, 78, 71, 1, 2, 3, 255]);
    },
  };
  const logs = [];
  let injectedWith = [];
  registerMijiaHttp({
    inject(name, setup) {
      injectedWith.push(name);
      setup({
        webServer: {
          register(route) {
            routes.set(route.path, route);
            return () => {
              if (routes.delete(route.path)) cleanupCount += 1;
            };
          },
        },
        effect(setupEffect) {
          const dispose = setupEffect();
          if (typeof dispose === "function") disposers.push(dispose);
        },
      });
    },
  }, { operations, login, log: (line) => logs.push(line) });

  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url, "http://127.0.0.1").pathname);
    if (!route) {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    Promise.resolve(route.handler(req, res)).catch(() => {
      res.statusCode = 500;
      res.end("unhandled handler rejection");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, routes, calls, logs, injectedWith,
    cleanup() {
      for (const dispose of disposers.splice(0)) dispose();
      return cleanupCount;
    },
  };
}

function post(base, body, headers = { "content-type": JSON_TYPE, origin: base }) {
  return fetch(`${base}${API_PATH}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function assertSafeHeaders(response) {
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(response.headers.get("pragma"), "no-cache");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(response.headers.get("access-control-allow-origin"), null);
}

test("HTTP API registers only two exact, auth-required DSH routes", async (t) => {
  const h = await harness(t);
  assert.deepEqual(h.injectedWith, [["webServer"]]);
  assert.deepEqual([...h.routes.keys()].sort(), [API_PATH, QR_PATH].sort());
  for (const route of h.routes.values()) {
    assert.equal(route.kind, "exact");
    assert.equal(route.auth, "required");
    assert.equal(typeof route.handler, "function");
  }
  const response = await fetch(`${h.base}${API_PATH}?op=status`);
  assert.equal(response.status, 200);
  assert.equal(h.calls.length, 1);
  assert.equal(h.cleanup(), 2);
  assert.equal(h.routes.size, 0);
  assert.equal(await (await fetch(`${h.base}${API_PATH}?op=status`)).status, 404);
});

test("GET only dispatches read operations and always returns no-store responses", async (t) => {
  const h = await harness(t);
  for (const op of ["status", "homes", "scenes", "device"]) {
    const query = new URLSearchParams({ op });
    if (op === "scenes") query.set("home", "家/一层");
    if (op === "device") query.set("device", "did-1");
    const response = await fetch(`${h.base}${API_PATH}?${query}`);
    assert.equal(response.status, 200);
    assertSafeHeaders(response);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.data.op, op);
  }
  const query = new URLSearchParams({
    op: "devices", device: "did-1", home: "家 1", room: "卧室", query: "台灯",
    limit: "5", online_only: "true", ignored: "not forwarded",
  });
  const response = await fetch(`${h.base}${API_PATH}?${query}`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.args, {
    device: "did-1", home: "家 1", room: "卧室", query: "台灯", limit: 5, online_only: true,
  });
  const n = h.calls.length;
  for (const op of ["login.logout", "device.control", "scene.run", "", "toString"]) {
    const bad = await fetch(`${h.base}${API_PATH}?${new URLSearchParams({ op })}`);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, "INVALID_ARGUMENT");
    assertSafeHeaders(bad);
  }
  assert.equal(h.calls.length, n, "GET must never dispatch a write operation");
});

test("every supported POST operation is dispatched once with its arguments only", async (t) => {
  const h = await harness(t);
  const cases = [
    ["login.start", {}, "startLogin", undefined],
    ["login.cancel", {}, "cancelLogin", undefined],
    ["login.logout", {}, "logout", undefined],
    ["device.control", { device: "did-1", property: "on", value: true }, "control", { device: "did-1", property: "on", value: true }],
    ["device.action", { device: "did-1", action: "toggle", args: [1] }, "action", { device: "did-1", action: "toggle", args: [1] }],
    ["scene.run", { scene: "离家", home: "家 1" }, "runScene", { scene: "离家", home: "家 1" }],
  ];
  for (const [op, args, method, expectedArgs] of cases) {
    const before = h.calls.length;
    const response = await post(h.base, { op, ...args });
    assert.equal(response.status, 200, op);
    assertSafeHeaders(response);
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    const expectedEntry = expectedArgs === undefined ? { op: method } : { op: method, args: expectedArgs };
    assert.deepEqual(await response.json(), { ok: true, data: expectedEntry });
    assert.deepEqual(h.calls.slice(before), [expectedEntry], op);
  }
  const n = h.calls.length;
  for (const op of ["status", "homes", "devices", "scenes", "device", "login.wait", "__proto__", "constructor"]) {
    const response = await post(h.base, { op });
    assert.equal(response.status, 400, op);
    assert.equal((await response.json()).error.code, "INVALID_ARGUMENT");
  }
  assert.equal(h.calls.length, n);
});

test("writes reject missing, cross-origin and cross-site requests before dispatch", async (t) => {
  const h = await harness(t);
  const jsonOnly = { "content-type": JSON_TYPE };
  const attempts = [
    jsonOnly, // no Origin, no desktop marker
    { ...jsonOnly, "x-mijia-panel": "0" },
    { ...jsonOnly, origin: "http://example.invalid", "x-mijia-panel": "1" },
    { ...jsonOnly, origin: "http://127.0.0.1.evil.invalid", "x-mijia-panel": "1" },
    { ...jsonOnly, origin: "null", "x-mijia-panel": "1" },
    { ...jsonOnly, origin: "file:///tmp/attack.html", "x-mijia-panel": "1" },
    { ...jsonOnly, origin: h.base, "sec-fetch-site": "cross-site", "x-mijia-panel": "1" },
    { ...jsonOnly, "x-mijia-panel": "1", "sec-fetch-site": "cross-site" },
    { ...jsonOnly, origin: "http://example.invalid", "sec-fetch-site": "same-origin" },
  ];
  for (const headers of attempts) {
    const before = h.calls.length;
    const response = await post(h.base, { op: "device.control", device: "did-1", property: "on", value: true }, headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assertSafeHeaders(response);
    assert.equal((await response.json()).error.code, "BAD_ORIGIN");
    assert.equal(h.calls.length, before, "a rejected request must never reach device operations");
  }
  for (const headers of [
    { ...jsonOnly, origin: h.base },
    { ...jsonOnly, origin: h.base, "sec-fetch-site": "same-origin" },
    { ...jsonOnly, "x-mijia-panel": "1" },
    { ...jsonOnly, "x-mijia-panel": "1", "sec-fetch-site": "none" },
  ]) {
    const response = await post(h.base, { op: "login.start" }, headers);
    assert.equal(response.status, 200, JSON.stringify(headers));
    assert.deepEqual((await response.json()).data, { op: "startLogin" });
  }
});

test("POST requires JSON, rejects malformed and oversized bodies, and does not allow other methods", async (t) => {
  const h = await harness(t);
  const invalid = [
    [{ body: { op: "login.start" }, headers: { origin: h.base } }, 415, "UNSUPPORTED_MEDIA_TYPE"],
    [{ body: { op: "login.start" }, headers: { "content-type": "text/plain", origin: h.base } }, 415, "UNSUPPORTED_MEDIA_TYPE"],
    [{ body: "{broken", headers: { "content-type": JSON_TYPE, origin: h.base } }, 400, "INVALID_ARGUMENT"],
    [{ body: "", headers: { "content-type": JSON_TYPE, origin: h.base } }, 400, "INVALID_ARGUMENT"],
    [{ body: "[]", headers: { "content-type": JSON_TYPE, origin: h.base } }, 400, "INVALID_ARGUMENT"],
    [{ body: "null", headers: { "content-type": JSON_TYPE, origin: h.base } }, 400, "INVALID_ARGUMENT"],
    [{ body: "x".repeat(MAX_BODY_BYTES + 1), headers: { "content-type": JSON_TYPE, origin: h.base } }, 413, "BODY_TOO_LARGE"],
  ];
  for (const [input, status, code] of invalid) {
    const response = await post(h.base, input.body, input.headers);
    assert.equal(response.status, status, `${status} ${code}`);
    assert.equal((await response.json()).error.code, code);
    assertSafeHeaders(response);
  }
  assert.equal(h.calls.length, 0, "invalid bodies must never be dispatched");
  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const response = await fetch(`${h.base}${API_PATH}`, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, POST");
    assert.equal((await response.json()).error.code, "METHOD_NOT_ALLOWED");
  }
});

test("the QR route returns PNG bytes only, with no token leakage or cross-origin access", async (t) => {
  const h = await harness(t);
  const response = await fetch(`${h.base}${QR_PATH}?version=qr-version/1`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("cross-origin-resource-policy"), null);
  assertSafeHeaders(response);
  assert.deepEqual(h.calls, [{ op: "qrImage", args: "qr-version/1" }]);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([137, 80, 78, 71, 1, 2, 3, 255]));
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await fetch(`${h.base}${QR_PATH}`, { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET");
    assert.equal(await res.text(), "");
  }
  assert.equal(h.calls.length, 1);
});

test("the QR route reports an unavailable or unreadable image without exposing its path", async (t) => {
  const missing = await harness(t, { qrBytes: null });
  const res = await fetch(`${missing.base}${QR_PATH}?version=x`);
  assert.equal(res.status, 404);
  assertSafeHeaders(res);
  assert.equal((await res.json()).error.code, "QR_NOT_AVAILABLE");

  for (const failure of [
    new BridgeError("MIJIA_ERROR", "secret filesystem path C:/private/qr.png"),
    new Error("secret filesystem path C:/private/qr.png"),
  ]) {
    const h = await harness(t, { qrImage: failure });
    const response = await fetch(`${h.base}${QR_PATH}`);
    assert.equal(response.status, 500);
    const text = await response.text();
    assert.equal(JSON.parse(text).error.code, "INTERNAL_ERROR");
    assert.doesNotMatch(text, /secret|private|qr\.png/);
  }
});

test("operation failures become safe responses and unexpected errors are logged without exposing details", async (t) => {
  const bridgeError = new BridgeError("DEVICE_OFFLINE", "设备当前离线，请稍后重试。");
  const h = await harness(t, { fail: { devices: bridgeError, homes: new Error("token=very-secret") } });
  const domain = await fetch(`${h.base}${API_PATH}?op=devices`);
  assert.equal(domain.status, 200);
  assertSafeHeaders(domain);
  assert.deepEqual(await domain.json(), { ok: false, error: { code: "DEVICE_OFFLINE", message: "设备当前离线，请稍后重试。\n错误码：DEVICE_OFFLINE" } });
  const unexpected = await fetch(`${h.base}${API_PATH}?op=homes`);
  assert.equal(unexpected.status, 500);
  const unexpectedText = await unexpected.text();
  assert.equal(JSON.parse(unexpectedText).error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(unexpectedText, /token|very-secret|stack/i);
  assert.ok(h.logs.length >= 1);
  assert.doesNotMatch(h.logs.join("\n"), /token|very-secret/);
});
