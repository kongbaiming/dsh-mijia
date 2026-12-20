import { EventEmitter } from "node:events";
import { BridgeError } from "./bridge-client.js";

/** Owns the opaque login blob inside DSH's credential store. */
export class AuthStore {
  constructor(credentials, key = "dsh-mijia/auth") {
    this.credentials = credentials;
    this.key = key;
  }

  _require() {
    const credentials = typeof this.credentials === "function" ? this.credentials() : this.credentials;
    if (!credentials) {
      throw new BridgeError("CREDENTIAL_STORE_UNAVAILABLE", "DSH 凭据库当前不可用，无法安全保存米家登录。");
    }
    return credentials;
  }

  async load() {
    const record = await this._require().readRecord(this.key);
    if (!record || record.kind !== "grant") return undefined;
    const payload = record.payload;
    if (!payload || typeof payload !== "object" || payload.version !== 1) return undefined;
    if (!payload.auth || typeof payload.auth !== "object" || Array.isArray(payload.auth)) return undefined;
    return payload.auth;
  }

  async save(auth) {
    if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
      throw new BridgeError("AUTH_EXPORT_FAILED", "米家没有返回可保存的登录凭据。");
    }
    await this._require().modifyRecord(this.key, async () => ({
      kind: "grant",
      payload: { version: 1, updatedAt: new Date().toISOString(), auth },
    }));
  }

  async clear() {
    await this._require().deleteRecord(this.key);
  }
}

/**
 * Serializes all bridge calls and persists refreshed credentials before a
 * request is considered complete. Event-originated dirty flags are drained
 * through the same lock.
 */
export class MijiaService extends EventEmitter {
  constructor({ client, credentials, authKey }) {
    super();
    this.client = client;
    this.store = new AuthStore(credentials, authKey);
    this.client.on("dirty", () => {
      this.dirty = true;
      void this.persistSoon();
    });
    // A restarted bridge starts with an empty API object. Re-run initialization
    // so the saved DSH grant is handed back to the new child process.
    this.client.on("exited", () => {
      this.initialized = false;
      this._initPromise = undefined;
    });
    this.dirty = false;
    this.pendingAuth = undefined;
    this.initialized = false;
    this.hasSavedAuth = false;
    this._initPromise = undefined;
    this._lock = Promise.resolve();
  }

  _ensureInitialized() {
    if (this.initialized) return Promise.resolve();
    if (!this._initPromise) {
      this._initPromise = this._doInitialize().catch((error) => {
        this._initPromise = undefined;
        throw error;
      });
    }
    return this._initPromise;
  }

  async _doInitialize() {
    await this.client.start();
    const auth = await this.store.load();
    await this.client.request("init", { auth: auth ?? {} }, { timeoutMs: 30_000 });
    this.hasSavedAuth = Boolean(auth);
    this.initialized = true;
    if (this.dirty) await this._exclusive(() => this._persistIfDirty());
  }

  _exclusive(fn) {
    const run = this._lock.then(fn, fn);
    this._lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Call one bridge op, waiting for any credential refresh to be persisted. */
  async call(op, params = {}, options = {}) {
    await this._ensureInitialized();
    return this._exclusive(async () => {
      const result = await this.client.request(op, params, options);
      await this._persistIfDirty();
      return result;
    });
  }

  async _persistIfDirty() {
    if (!this.dirty && this.pendingAuth === undefined) return;
    if (this.pendingAuth === undefined) {
      const exported = await this.client.request("export_auth", {}, { timeoutMs: 20_000 });
      this.pendingAuth = exported?.auth;
      this.dirty = false;
    }
    try {
      await this.store.save(this.pendingAuth);
    } catch (error) {
      this.lastPersistenceError = error;
      this.emit("persistence_error", error);
      throw error;
    }
    this.pendingAuth = undefined;
    this.lastPersistenceError = undefined;
    this.hasSavedAuth = true;
    this.emit("auth_saved");
  }

  /** Background save triggered by a bridge event. Never throws unhandled. */
  async persistSoon() {
    try {
      await this._ensureInitialized();
      await this._exclusive(() => this._persistIfDirty());
    } catch (error) {
      this.lastPersistenceError = error;
      this.emit("persistence_error", error);
    }
  }

  async logout() {
    await this._ensureInitialized();
    return this._exclusive(async () => {
      const result = await this.client.request("logout", {}, { timeoutMs: 20_000 });
      // Bridge logout clears memory and dirty state; remove the durable copy
      // only after that succeeded.
      await this.store.clear();
      this.pendingAuth = undefined;
      this.dirty = false;
      this.client.dirty = false;
      this.hasSavedAuth = false;
      return result;
    });
  }

  stop() {
    this.client.stop();
  }
}
