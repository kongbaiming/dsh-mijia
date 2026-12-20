import test from "node:test";
import assert from "node:assert/strict";
import { LoginCoordinator } from "../../lib/login-coordinator.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FakePage {
  constructor() {
    this.url = "http://127.0.0.1:43210/qr/test-token";
    this.view = { state: "starting" };
    this.qrPaths = [];
    this.closed = false;
    this.starts = 0;
  }

  async ensureStarted() {
    this.starts += 1;
    return this.url;
  }

  setQrPath(path) {
    if (!path) return;
    this.qrPaths.push(path);
  }

  update(patch) {
    this.view = { ...this.view, ...patch };
  }

  close() {
    this.closed = true;
  }
}

class FakeService {
  constructor(handler) {
    this.handler = handler;
    this.calls = [];
    this.logoutCalls = 0;
  }

  async call(op, params) {
    this.calls.push({ op, params: structuredClone(params) });
    return this.handler(op, params, this);
  }

  async logout() {
    this.logoutCalls += 1;
    return { state: "not_configured", authenticated: false, login_required: true };
  }
}

async function eventually(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not reached in time");
    await sleep(5);
  }
}

test("login start opens a local page once and cancel closes the flow without logging out", async () => {
  const qrPath = "C:\\runtime\\qr\\login-one.png";
  const page = new FakePage();
  let browserCalls = 0;
  const service = new FakeService((op) => {
    if (op === "login_start") {
      return { state: "pending", authenticated: false, login_required: false, qr_path: qrPath, expires_in: 120, qr_url: "https://secret.example/should-not-leak" };
    }
    if (op === "login_cancel") return { state: "unchecked", authenticated: false, login_required: false };
    throw new Error(`unexpected ${op}`);
  });
  const login = new LoginCoordinator({
    service,
    page,
    openBrowser: async (url) => { browserCalls += 1; assert.equal(url, page.url); return true; },
    pollMs: 60_000,
    refreshMarginMs: 7000,
  });

  const snapshot = await login.start();
  assert.equal(snapshot.state, "pending");
  assert.equal(snapshot.authenticated, false);
  assert.equal(snapshot.page_url, page.url);
  assert.equal(snapshot.browser_opened, true);
  assert.equal(snapshot.qr_path, undefined, "file paths must not be exposed by the UI snapshot");
  assert.equal(snapshot.qr_url, undefined, "the raw QR payload must never be returned");
  assert.deepEqual(page.qrPaths, [qrPath]);
  assert.equal(page.view.state, "pending");
  assert.equal(typeof page.view.expiresAt, "number");
  assert.equal(service.calls[0].op, "login_start");
  assert.equal(browserCalls, 1);
  assert.ok(login.timer, "a pending QR should have a scheduled status poll");

  const cancelled = await login.cancel();
  assert.equal(cancelled.state, "cancelled");
  assert.match(cancelled.message, /原有米家登录仍保留/);
  assert.equal(page.view.state, "cancelled");
  assert.equal(login.timer, undefined);
  assert.equal(login.wanted, false);
  assert.equal(service.calls.at(-1).op, "login_cancel");
  assert.equal(service.logoutCalls, 0);
  const countAtCancel = service.calls.length;
  await sleep(30);
  assert.equal(service.calls.length, countAtCancel, "no polls may run after cancel");

  login.dispose();
  assert.equal(page.closed, true);
});

test("polling detects a confirmed login and keeps page and snapshot connected", async () => {
  const page = new FakePage();
  let statusCalls = 0;
  const service = new FakeService((op) => {
    if (op === "login_start") {
      return { state: "pending", authenticated: false, login_required: false, qr_path: "C:\\runtime\\qr\\login-one.png", expires_in: 8 };
    }
    if (op === "status") {
      statusCalls += 1;
      if (statusCalls >= 2) return { state: "connected", authenticated: true, login_required: false, message: "已连接米家账号。" };
      return { state: "pending", authenticated: false, login_required: false, qr_path: "C:\\runtime\\qr\\login-one.png", expires_in: 8 };
    }
    throw new Error(`unexpected ${op}`);
  });
  const login = new LoginCoordinator({ service, page, openBrowser: async () => true, pollMs: 10, refreshMarginMs: 1000 });
  try {
    const first = await login.start();
    assert.equal(first.state, "pending");
    const finished = await login.waitFor(1);
    assert.equal(finished.state, "connected");
    assert.equal(finished.authenticated, true);
    assert.equal(finished.login_required, false);
    assert.equal(finished.page_url, page.url);
    assert.equal(page.view.state, "connected");
    assert.ok(statusCalls >= 2);
    assert.equal(login.timer, undefined);
    assert.equal(login.wanted, false);
    assert.equal(login.snapshot().state, "connected");
    assert.ok(page.qrPaths.length >= 1);
    assert.deepEqual([...new Set(page.qrPaths)], ["C:\\runtime\\qr\\login-one.png"]);
  } finally {
    login.dispose();
  }
});

test("an expiring QR is replaced through login_start without reopening the browser", async () => {
  const page = new FakePage();
  let starts = 0;
  let browserCalls = 0;
  const service = new FakeService((op) => {
    if (op === "login_start") {
      starts += 1;
      return {
        state: "pending", authenticated: false, login_required: false,
        qr_path: `C:\\runtime\\qr\\login-${starts}.png`, expires_in: 120,
      };
    }
    if (op === "status") {
      return {
        state: "pending", authenticated: false, login_required: false,
        qr_path: `C:\\runtime\\qr\\login-${starts}.png`, expires_in: 2,
      };
    }
    if (op === "login_cancel") return { state: "unchecked" };
    throw new Error(`unexpected ${op}`);
  });
  const login = new LoginCoordinator({
    service,
    page,
    openBrowser: async () => { browserCalls += 1; return true; },
    pollMs: 10,
    refreshMarginMs: 7000,
  });
  try {
    await login.start();
    assert.deepEqual(page.qrPaths, ["C:\\runtime\\qr\\login-1.png"]);
    await eventually(() => starts >= 2 && page.qrPaths.at(-1)?.endsWith("login-2.png"));
    assert.equal(browserCalls, 1);
    assert.equal(page.starts, 1);
    assert.equal(login.snapshot().state, "pending");
    const cancelled = await login.cancel();
    assert.equal(cancelled.state, "cancelled");
  } finally {
    login.dispose();
  }
});

test("unreachable login service becomes a retry state, not an invalid pending QR", async () => {
  const page = new FakePage();
  const service = new FakeService((op) => {
    if (op === "login_start") return { state: "unreachable", message: "米家服务暂时不可达：offline" };
    if (op === "login_cancel") return { state: "unchecked" };
    throw new Error(`unexpected ${op}`);
  });
  const login = new LoginCoordinator({ service, page, openBrowser: async () => false, pollMs: 60_000 });
  try {
    const snapshot = await login.start();
    assert.equal(snapshot.state, "retrying");
    assert.equal(snapshot.authenticated, false);
    assert.match(snapshot.message, /offline/);
    assert.equal(snapshot.browser_opened, false);
    assert.equal(page.view.state, "retrying");
    assert.equal(page.qrPaths.length, 0);
    assert.ok(login.timer, "retry should be scheduled");
    const cancelled = await login.cancel();
    assert.equal(cancelled.state, "cancelled");
  } finally {
    login.dispose();
  }
});

test("a bridge exception during start is retried and never escapes as an unhandled failure", async () => {
  const page = new FakePage();
  const service = new FakeService((op) => {
    if (op === "login_start") throw new Error("socket down");
    if (op === "login_cancel") return { state: "unchecked" };
    throw new Error(`unexpected ${op}`);
  });
  const login = new LoginCoordinator({ service, page, openBrowser: async () => true, pollMs: 60_000 });
  try {
    const snapshot = await login.start();
    assert.equal(snapshot.state, "retrying");
    assert.match(snapshot.message, /socket down/);
    assert.equal(page.view.state, "retrying");
    assert.ok(login.timer);
  } finally {
    login.dispose();
    assert.equal(page.closed, true);
    assert.equal(login.timer, undefined);
  }
});

test("logout clears coordinator state and updates the local page", async () => {
  const page = new FakePage();
  const service = new FakeService(() => { throw new Error("not used"); });
  const login = new LoginCoordinator({ service, page, openBrowser: async () => true, pollMs: 60_000 });
  try {
    const snapshot = await login.logout();
    assert.equal(snapshot.state, "not_configured");
    assert.equal(snapshot.authenticated, false);
    assert.equal(snapshot.login_required, true);
    assert.match(snapshot.message, /已退出米家登录/);
    assert.equal(service.logoutCalls, 1);
    assert.equal(page.view.state, "cancelled");
    assert.equal(page.view.title, "已退出米家");
    assert.equal(login.wanted, false);
    assert.equal(login.timer, undefined);
  } finally {
    login.dispose();
  }
});
