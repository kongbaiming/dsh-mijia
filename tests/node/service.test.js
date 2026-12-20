import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { AuthStore, MijiaService } from "../../lib/mijia-service.js";
import { BridgeError } from "../../lib/bridge-client.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

class MemoryCredentials {
  constructor() {
    this.records = new Map();
    this.writes = 0;
  }

  async readRecord(key) {
    return structuredClone(this.records.get(key));
  }

  async modifyRecord(key, update) {
    this.writes += 1;
    const next = await update();
    this.records.set(key, structuredClone(next));
    return next;
  }

  async deleteRecord(key) {
    this.records.delete(key);
  }
}

class FakeClient extends EventEmitter {
  constructor(handler) {
    super();
    this.handler = handler;
    this.calls = [];
    this.starts = 0;
    this.stops = 0;
    this.dirty = false;
  }

  async start() {
    this.starts += 1;
  }

  async request(op, params = {}, options = {}) {
    this.calls.push({ op, params: structuredClone(params), options });
    return this.handler(op, params, options);
  }

  stop() {
    this.stops += 1;
  }
}

function storedGrant(auth) {
  return { kind: "grant", payload: { version: 1, updatedAt: new Date().toISOString(), auth } };
}

test("AuthStore round-trips a DSH grant and rejects malformed records", async () => {
  const credentials = new MemoryCredentials();
  const store = new AuthStore(credentials, "dsh-mijia/auth");
  assert.equal(await store.load(), undefined);

  await store.save({ serviceToken: "opaque-test-token", loginToken: "opaque-login-token" });
  const record = await credentials.readRecord("dsh-mijia/auth");
  assert.equal(record.kind, "grant");
  assert.equal(record.payload.version, 1);
  assert.deepEqual(await store.load(), { serviceToken: "opaque-test-token", loginToken: "opaque-login-token" });

  credentials.records.set("dsh-mijia/auth", storedGrant(["not", "an", "object"]));
  assert.equal(await store.load(), undefined);
  credentials.records.set("dsh-mijia/auth", { kind: "grant", payload: { version: 2, auth: { token: "x" } } });
  assert.equal(await store.load(), undefined);
  credentials.records.set("dsh-mijia/auth", { kind: "password", payload: { version: 1, auth: { token: "x" } } });
  assert.equal(await store.load(), undefined);

  await assert.rejects(() => store.save(null), (error) => error.code === "AUTH_EXPORT_FAILED");
  await store.clear();
  assert.equal(await store.load(), undefined);
  await assert.rejects(() => new AuthStore(undefined).load(), (error) => error.code === "CREDENTIAL_STORE_UNAVAILABLE");
});

test("service initializes once with saved credentials and serializes overlapping calls", async () => {
  const credentials = new MemoryCredentials();
  await credentials.modifyRecord("dsh-mijia/auth", async () => storedGrant({ serviceToken: "saved-service-token" }));
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
  const client = new FakeClient(async (op, params) => {
    if (op === "init") return { initialized: true, state: "unchecked" };
    if (op === "slow") { await slowGate; return { slow: true }; }
    if (op === "status") return { state: "connected" };
    throw new Error(`unexpected op ${op}`);
  });
  const service = new MijiaService({ client, credentials, authKey: "dsh-mijia/auth" });

  const slow = service.call("slow");
  const status = service.call("status");
  await settle();
  assert.deepEqual(client.calls.map((call) => call.op), ["init", "slow"]);
  assert.deepEqual(client.calls[0].params, { auth: { serviceToken: "saved-service-token" } });
  assert.equal(client.starts, 1);

  releaseSlow();
  const [slowResult, statusResult] = await Promise.all([slow, status]);
  assert.deepEqual(slowResult, { slow: true });
  assert.equal(statusResult.state, "connected");
  assert.deepEqual(client.calls.map((call) => call.op), ["init", "slow", "status"]);
  assert.equal(client.starts, 1);

  service.stop();
  assert.equal(client.stops, 1);
});

test("refreshed auth is exported and persisted before the bridge call resolves", async () => {
  const credentials = new MemoryCredentials();
  let exports = 0;
  let savedEvents = 0;
  const client = new FakeClient(async (op) => {
    if (op === "init") return { initialized: true };
    if (op === "refresh") {
      client.dirty = true;
      client.emit("dirty");
      return { refreshed: true };
    }
    if (op === "export_auth") {
      exports += 1;
      return { auth: { serviceToken: `fresh-${exports}` } };
    }
    if (op === "status") return { state: "connected" };
    throw new Error(`unexpected op ${op}`);
  });
  const service = new MijiaService({ client, credentials, authKey: "dsh-mijia/auth" });
  service.on("auth_saved", () => { savedEvents += 1; });

  assert.deepEqual(await service.call("refresh"), { refreshed: true });
  assert.equal(exports, 1);
  assert.deepEqual(await service.store.load(), { serviceToken: "fresh-1" });
  assert.equal(service.hasSavedAuth, true);
  assert.ok(savedEvents >= 1);

  await settle();
  await service.call("status");
  assert.equal(exports, 1, "an already-drained dirty flag must not export again");
  assert.equal(client.starts, 1);
});

test("an export is retained across credential-store failure and saved without re-export", async () => {
  const credentials = new MemoryCredentials();
  let exports = 0;
  let attempts = 0;
  let rejectWrites = true;
  const originalModify = credentials.modifyRecord.bind(credentials);
  credentials.modifyRecord = async (key, update) => {
    attempts += 1;
    if (rejectWrites) throw new Error("vault temporarily locked");
    return originalModify(key, update);
  };
  const client = new FakeClient(async (op) => {
    if (op === "init") return { initialized: true };
    if (op === "refresh") {
      client.dirty = true;
      client.emit("dirty");
      return { refreshed: true };
    }
    if (op === "export_auth") {
      exports += 1;
      return { auth: { serviceToken: `retry-${exports}` } };
    }
    if (op === "status") return { state: "connected" };
    throw new Error(`unexpected op ${op}`);
  });
  const service = new MijiaService({ client, credentials, authKey: "dsh-mijia/auth" });
  let persistenceErrors = 0;
  service.on("persistence_error", () => { persistenceErrors += 1; });

  await assert.rejects(() => service.call("refresh"), /vault temporarily locked/);
  await settle();
  assert.equal(exports, 1);
  assert.ok(attempts >= 1);
  assert.ok(persistenceErrors >= 1);
  assert.deepEqual(service.pendingAuth, { serviceToken: "retry-1" });
  assert.equal(await service.store.load(), undefined);

  rejectWrites = false;
  await service.call("status");
  assert.equal(exports, 1, "the pending in-memory export should be reused");
  assert.deepEqual(await service.store.load(), { serviceToken: "retry-1" });
  assert.equal(service.pendingAuth, undefined);
  assert.equal(service.lastPersistenceError, undefined);
});

test("logout clears durable credentials only after the bridge confirms", async () => {
  const credentials = new MemoryCredentials();
  await credentials.modifyRecord("dsh-mijia/auth", async () => storedGrant({ serviceToken: "saved-service-token" }));
  let failLogout = true;
  const client = new FakeClient(async (op) => {
    if (op === "init") return { initialized: true };
    if (op === "logout") {
      if (failLogout) throw new BridgeError("BRIDGE_IO", "bridge unavailable during logout");
      return { state: "not_configured", authenticated: false };
    }
    throw new Error(`unexpected op ${op}`);
  });
  const service = new MijiaService({ client, credentials, authKey: "dsh-mijia/auth" });

  await assert.rejects(() => service.logout(), /bridge unavailable during logout/);
  assert.deepEqual(await service.store.load(), { serviceToken: "saved-service-token" });

  failLogout = false;
  assert.equal((await service.logout()).state, "not_configured");
  assert.equal(await service.store.load(), undefined);
  assert.equal(service.hasSavedAuth, false);
  assert.equal(service.dirty, false);
});

test("a failed initialization is retried and bridge restart replays the saved grant", async () => {
  const credentials = new MemoryCredentials();
  await credentials.modifyRecord("dsh-mijia/auth", async () => storedGrant({ serviceToken: "restart-token" }));
  let initAttempts = 0;
  let failInit = true;
  const client = new FakeClient(async (op, params) => {
    if (op === "init") {
      initAttempts += 1;
      if (failInit) throw new BridgeError("BRIDGE_EXITED", "first init did not complete");
      assert.deepEqual(params.auth, { serviceToken: "restart-token" });
      return { initialized: true };
    }
    if (op === "status") return { state: "connected" };
    throw new Error(`unexpected op ${op}`);
  });
  const service = new MijiaService({ client, credentials, authKey: "dsh-mijia/auth" });

  await assert.rejects(() => service.call("status"), /first init did not complete/);
  assert.equal(service.initialized, false);
  failInit = false;
  assert.equal((await service.call("status")).state, "connected");
  assert.equal(initAttempts, 2);
  assert.equal(client.starts, 2);

  client.emit("exited", { code: 7, signal: null });
  assert.equal(service.initialized, false);
  assert.equal((await service.call("status")).state, "connected");
  assert.equal(initAttempts, 3, "the restarted bridge must receive the grant again");
  assert.equal(client.calls.filter((call) => call.op === "init").at(-1).params.auth.serviceToken, "restart-token");
});
