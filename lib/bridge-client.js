import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

/** A safe, structured error returned by the local Python bridge. */
export class BridgeError extends Error {
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = "BridgeError";
    this.code = code || "BRIDGE_ERROR";
    this.extra = extra && typeof extra === "object" ? extra : {};
  }
}

/**
 * Supervises the single Python bridge process and its JSON-lines protocol.
 * Bridge credentials stay in the child's memory; this class never logs frames.
 */
export class BridgeClient extends EventEmitter {
  constructor({ python, script, cwd, env = process.env, log = () => {} }) {
    super();
    this.python = python;
    this.script = script;
    this.cwd = cwd;
    this.env = env;
    this.log = log;
    this.proc = undefined;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = false;
    this.dirty = false;
    this._starting = undefined;
    this._stderrTail = "";
    this._stopping = false;
  }

  async start() {
    if (this.ready && this.proc && this.proc.exitCode === null) return;
    if (this._starting) return this._starting;
    this._starting = this._launch();
    try {
      await this._starting;
    } finally {
      this._starting = undefined;
    }
  }

  async _launch() {
    if (!existsSync(this.python)) {
      throw new BridgeError(
        "RUNTIME_MISSING",
        "米家插件运行时尚未安装。请在插件目录运行安装脚本，或设置 DSH_MIJIA_PYTHON 指向可用的 Python。",
      );
    }
    if (!existsSync(this.script)) {
      throw new BridgeError("BRIDGE_MISSING", "找不到米家桥接程序，请重新安装 dsh-mijia 插件。");
    }
    this._stopping = false;
    const proc = spawn(this.python, ["-X", "utf8", "-u", this.script], {
      cwd: this.cwd,
      env: { ...this.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = proc;
    this.ready = false;
    this._stderrTail = "";

    let resolveReady;
    let rejectReady;
    const readySignal = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const timer = setTimeout(() => {
      rejectReady(new BridgeError("BRIDGE_TIMEOUT", "米家桥接程序启动超时。"));
    }, 25_000);
    timer.unref?.();

    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        this.log("bridge emitted a non-JSON stdout line");
        return;
      }
      if (!frame || typeof frame !== "object") return;
      if (frame.event === "ready") {
        this.ready = true;
        clearTimeout(timer);
        this.log(`bridge ready (version ${String(frame.version ?? "unknown")})`);
        resolveReady();
        return;
      }
      // The login worker announces a fresh token independently of polling.
      // Queue one export through the service; duplicate announcements coalesce.
      if (frame.event === "auth_changed") {
        this._markDirty();
        return;
      }
      if (frame.id === undefined || frame.id === null) return;
      const waiter = this.pending.get(frame.id);
      if (!waiter) return;
      this.pending.delete(frame.id);
      clearTimeout(waiter.timer);
      waiter.abortListener && waiter.signal?.removeEventListener("abort", waiter.abortListener);
      if (frame.auth_changed) this._markDirty();
      if (frame.ok === true) {
        waiter.resolve(frame.result);
      } else {
        const error = frame.error && typeof frame.error === "object" ? frame.error : {};
        const extra = { ...error };
        delete extra.code;
        delete extra.message;
        waiter.reject(new BridgeError(String(error.code || "BRIDGE_ERROR"), String(error.message || "米家桥接操作失败。"), extra));
      }
    });

    // Do not persist raw stderr: upstream libraries can include request data.
    proc.stderr.on("data", (chunk) => {
      this._stderrTail = (this._stderrTail + String(chunk)).slice(-4000);
    });
    proc.on("error", (error) => {
      this.log(`bridge process error: ${error.code || error.name || "unknown"}`);
      clearTimeout(timer);
      rejectReady(new BridgeError("BRIDGE_START_FAILED", `无法启动米家桥接程序：${error.message}`));
      this._handleExit(proc, null, null);
    });
    proc.on("exit", (code, signal) => {
      this.log(`bridge exited (code ${String(code)}, signal ${String(signal)})`);
      clearTimeout(timer);
      rejectReady(new BridgeError("BRIDGE_EXITED", "米家桥接程序在就绪前意外退出。"));
      this._handleExit(proc, code, signal);
    });

    try {
      await readySignal;
    } catch (error) {
      clearTimeout(timer);
      if (this.proc === proc) {
        this.ready = false;
        try { proc.kill(); } catch { /* already gone */ }
      }
      throw error;
    } finally {
      timer.unref?.();
    }
  }

  _markDirty() {
    this.dirty = true;
    // Defer so a request waiter can resolve and the service can serialize the
    // export. Event-originated dirty flags are also drained by the service.
    queueMicrotask(() => this.emit("dirty"));
  }

  _handleExit(proc, code, signal) {
    if (this.proc !== proc) return;
    this.ready = false;
    const error = new BridgeError(
      "BRIDGE_EXITED",
      `米家桥接程序已退出（code ${String(code)}, signal ${String(signal)}）。请重试；若持续失败请重新启动 DSH。`,
    );
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.abortListener && waiter.signal?.removeEventListener("abort", waiter.abortListener);
      waiter.reject(error);
    }
    this.pending.clear();
    this.emit("exited", { code, signal });
    if (!this._stopping && code !== 0 && code !== null) {
      this.log(`bridge exited unexpectedly with code ${String(code)}`);
    }
  }

  /**
   * Send one request. `op` and `params` are transport data, never logged here.
   * @returns {Promise<any>} the bridge's result payload.
   */
  async request(op, params = {}, { timeoutMs = 30_000, signal } = {}) {
    if (signal?.aborted) throw new BridgeError("ABORTED", "操作已取消。");
    await this.start();
    const proc = this.proc;
    if (!proc || proc.exitCode !== null || !this.ready) {
      throw new BridgeError("BRIDGE_NOT_RUNNING", "米家桥接程序当前未运行，请重试。");
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: undefined, signal, abortListener: undefined };
      waiter.timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        signal?.removeEventListener("abort", waiter.abortListener);
        reject(new BridgeError("TIMEOUT", "米家服务响应超时，请稍后重试。"));
      }, timeoutMs);
      waiter.timer.unref?.();
      if (signal) {
        waiter.abortListener = () => {
          if (!this.pending.delete(id)) return;
          clearTimeout(waiter.timer);
          reject(new BridgeError("ABORTED", "操作已取消。"));
        };
        signal.addEventListener("abort", waiter.abortListener, { once: true });
      }
      this.pending.set(id, waiter);
      try {
        proc.stdin.write(`${JSON.stringify({ id, op, params })}\n`, (error) => {
          if (!error || !this.pending.delete(id)) return;
          clearTimeout(waiter.timer);
          signal?.removeEventListener("abort", waiter.abortListener);
          reject(new BridgeError("BRIDGE_IO", "向米家桥接程序发送请求失败，请重试。"));
        });
      } catch {
        this.pending.delete(id);
        clearTimeout(waiter.timer);
        signal?.removeEventListener("abort", waiter.abortListener);
        reject(new BridgeError("BRIDGE_IO", "向米家桥接程序发送请求失败，请重试。"));
      }
    });
  }

  /** Best-effort graceful stop; never blocks plugin disposal for long. */
  stop() {
    const proc = this.proc;
    if (!proc) return;
    this._stopping = true;
    this.ready = false;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.abortListener && waiter.signal?.removeEventListener("abort", waiter.abortListener);
      waiter.reject(new BridgeError("ABORTED", "米家插件正在停止。"));
    }
    this.pending.clear();
    try { proc.stdin.end(); } catch { /* already closed */ }
    const timer = setTimeout(() => {
      if (this.proc === proc && proc.exitCode === null) {
        try { proc.kill(); } catch { /* already gone */ }
      }
    }, 1800);
    timer.unref?.();
  }
}
