import { readFileSync, statSync } from "node:fs";
import { QrPageServer, openInBrowser } from "./qr-page.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drives QR login in the background, refreshing the QR image before expiry,
 * updating the local page, and stopping once DSH confirms credentials saved.
 */
export class LoginCoordinator {
  constructor({ service, page = new QrPageServer(), openBrowser = openInBrowser, pollMs = 1500, refreshMarginMs = 7000, now = Date.now }) {
    this.service = service;
    this.page = page;
    this.openBrowser = openBrowser;
    this.pollMs = pollMs;
    this.refreshMarginMs = refreshMarginMs;
    this.now = now;
    this.wanted = false;
    this.epoch = 0;
    this.timer = undefined;
    this.inflight = undefined;
    this.pageUrl = "";
    this.browserOpened = false;
    this.lastStatus = undefined;
    this.expiresAt = 0;
    this.nextDelay = pollMs;
  }

  _clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  _snapshot({ includePage = true } = {}) {
    const status = this.lastStatus ?? {
      state: "not_configured",
      authenticated: false,
      login_required: true,
      message: "尚未登录米家账号，请用 mijia_login 开始扫码登录。",
    };
    const result = { ...status };
    if (includePage && this.pageUrl) {
      result.page_url = this.pageUrl;
      result.browser_opened = this.browserOpened;
    }
    return result;
  }

  _still(epoch) {
    return this.wanted && epoch === this.epoch;
  }

  _showPending(result, epoch) {
    const expiresIn = Number(result.expires_in) || 0;
    this.expiresAt = this.now() + expiresIn * 1000;
    this.lastStatus = {
      state: "pending",
      authenticated: false,
      login_required: false,
      expires_in: expiresIn,
      message: "请用米家 App 扫描二维码并在手机上确认。二维码过期后会自动刷新。",
    };
    if (!this._still(epoch)) return;
    this.page.setQrPath(result.qr_path);
    this.page.update({
      state: "pending",
      title: "等待扫码确认",
      message: "打开米家 App 扫一扫，然后在手机上确认登录。请保持此页面打开。",
      expiresAt: this.expiresAt,
    });
  }

  _markConnected(epoch) {
    if (epoch !== this.epoch) return;
    this.wanted = false;
    this.lastStatus = {
      state: "connected",
      authenticated: true,
      login_required: false,
      message: "米家登录成功，凭据已保存到 DSH 凭据库。",
    };
    this.expiresAt = 0;
    this.page.update({
      state: "connected",
      title: "登录成功",
      message: "米家账号已连接，凭据已保存在本机 DSH 中。现在可以关闭此页面并让助手控制设备。",
      expiresAt: 0,
    });
  }

  _markRetrying(error, epoch) {
    if (!this._still(epoch)) return;
    const detail = error?.message ? String(error.message) : "未知错误";
    this.lastStatus = {
      state: "retrying",
      authenticated: false,
      login_required: false,
      message: `暂时无法连接米家登录服务，正在自动重试：${detail}`,
    };
    this.expiresAt = 0;
    this.page.update({
      state: "retrying",
      title: "连接暂时中断",
      message: `未能获取或刷新登录状态，正在自动重试：${detail}`,
      expiresAt: 0,
    });
  }

  _accept(result, epoch) {
    if (!this._still(epoch)) return null;
    if (result.state === "pending") {
      this._showPending(result, epoch);
      const remainingMs = Number(result.expires_in) * 1000;
      return Math.max(250, Math.min(this.pollMs, remainingMs - this.refreshMarginMs));
    }
    if (result.state === "connected" || result.authenticated === true) {
      this._markConnected(epoch);
      return null;
    }
    if (result.state === "unreachable") {
      this._markRetrying({ message: result.message || result.detail || "米家服务暂时不可达" }, epoch);
      return 4000;
    }
    // Other non-terminal states mean no usable QR image was returned yet.
    this._markRetrying({ message: result.message || "暂时没有取得可用的登录二维码" }, epoch);
    return 3000;
  }

  /** One background poll. Never throws; returns the next delay or null. */
  async _runOnce(mode) {
    const epoch = this.epoch;
    try {
      let result;
      if (mode === "start") {
        result = await this.service.call("login_start", {});
        if (!this._still(epoch)) return null;
        return this._accept(result, epoch);
      }
      result = await this.service.call("status", { wait_seconds: 0 });
      if (!this._still(epoch)) return null;
      if (result.state === "connected" || result.authenticated === true) {
        this._markConnected(epoch);
        return null;
      }
      if (result.state === "pending") {
        const remainingMs = (Number(result.expires_in) || 0) * 1000;
        if (remainingMs <= this.refreshMarginMs) {
          result = await this.service.call("login_start", {});
          if (!this._still(epoch)) return null;
          return this._accept(result, epoch);
        }
        this._showPending(result, epoch);
        return Math.max(250, Math.min(this.pollMs, remainingMs - this.refreshMarginMs));
      }
      if (result.state === "unreachable") {
        this._markRetrying({ message: result.message || result.detail || "米家服务暂时不可达" }, epoch);
        return 4000;
      }
      // needs_login / not_configured / expired: request a fresh QR code.
      result = await this.service.call("login_start", {});
      if (!this._still(epoch)) return null;
      return this._accept(result, epoch);
    } catch (error) {
      if (this._still(epoch)) {
        this._markRetrying(error, epoch);
        return 3000;
      }
      return null;
    }
  }

  _schedule(delay, epoch) {
    if (!this.wanted || epoch !== this.epoch || this.timer || this.inflight) return;
    this.nextDelay = delay;
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      if (!this.wanted || epoch !== this.epoch || this.inflight) return;
      const work = this._runOnce("status");
      this.inflight = work;
      let next = null;
      try { next = await work; } finally {
        if (this.inflight === work) this.inflight = undefined;
      }
      if (this.wanted && epoch === this.epoch && next !== null) this._schedule(next, epoch);
    }, Math.max(0, delay));
    this.timer.unref?.();
  }

  async _runNow(mode, delay) {
    // A previous request may still be finishing. Wait for it rather than
    // issuing overlapping login requests; it will schedule its own successor.
    if (this.inflight) {
      try { await this.inflight; } catch { /* handled in _runOnce */ }
      return;
    }
    const epoch = this.epoch;
    if (this.timer) this._clearTimer();
    const work = this._runOnce(mode);
    this.inflight = work;
    let next = delay;
    try { next = await work; } finally {
      if (this.inflight === work) this.inflight = undefined;
    }
    if (this.wanted && epoch === this.epoch && next !== null && next !== undefined) {
      this._schedule(typeof next === "number" ? next : this.pollMs, epoch);
    }
  }

  /**
   * Explicitly start (or re-open) QR login. The embedded UI opts out of the
   * external browser page because it displays the same QR code itself.
   */
  async start({ openBrowser = true } = {}) {
    if (!this.wanted) {
      this.epoch += 1;
      this.lastStatus = undefined;
      this.browserOpened = false;
    }
    this.wanted = true;
    this.pageUrl = await this.page.ensureStarted();
    this.browserOpened = openBrowser
      ? await Promise.resolve().then(() => this.openBrowser(this.pageUrl)).then((ok) => Boolean(ok)).catch(() => false)
      : false;
    // Re-opening an already pending login must not invalidate its QR code.
    if (!this.inflight && !this.timer) await this._runNow("start");
    else if (this.lastStatus?.state === "connected") {
      // Credentials may already be valid; validate them on an explicit start.
      await this._runNow("start");
    }
    return this._snapshot();
  }

  async waitFor(seconds) {
    const timeoutMs = Math.max(1, Math.min(60, Number(seconds) || 30)) * 1000;
    if (!this.wanted && this.lastStatus?.state !== "connected") await this.start();
    const deadline = this.now() + timeoutMs;
    while (this.wanted && this.lastStatus?.state !== "connected" && this.now() < deadline) {
      await sleep(Math.min(350, Math.max(1, deadline - this.now())));
    }
    return this._snapshot();
  }

  async cancel() {
    this.wanted = false;
    this.epoch += 1;
    this._clearTimer();
    let raw;
    try {
      raw = await this.service.call("login_cancel", {});
    } catch (error) {
      this.lastStatus = { state: "error", authenticated: false, login_required: true, message: error?.message || "取消登录失败。" };
      this.page.update({ state: "error", title: "取消登录失败", message: this.lastStatus.message, expiresAt: 0 });
      return this._snapshot();
    }
    if (raw.state === "connected") {
      this.lastStatus = { state: "connected", authenticated: true, login_required: false, message: "米家账号仍处于已连接状态。" };
    } else {
      this.lastStatus = { state: "cancelled", authenticated: false, login_required: raw.state !== "unchecked", message: raw.state === "unchecked" ? "已取消扫码；原有米家登录仍保留。" : "已取消扫码登录。" };
    }
    this.expiresAt = 0;
    this.page.update({ state: "cancelled", title: "登录已取消", message: "可以关闭此页面。需要连接时再次让助手发起米家登录。", expiresAt: 0 });
    return this._snapshot();
  }

  async logout() {
    this.wanted = false;
    this.epoch += 1;
    this._clearTimer();
    try {
      const raw = await this.service.logout();
      this.lastStatus = { state: raw.state || "not_configured", authenticated: false, login_required: true, message: "已退出米家登录，并清除 DSH 中保存的米家凭据。" };
      this.expiresAt = 0;
      this.page.update({ state: "cancelled", title: "已退出米家", message: "保存的米家凭据已清除。可以关闭此页面。", expiresAt: 0 });
    } catch (error) {
      this.lastStatus = { state: "error", authenticated: false, login_required: true, message: `退出登录失败：${error?.message || "未知错误"}` };
      this.page.update({ state: "error", title: "退出登录失败", message: this.lastStatus.message, expiresAt: 0 });
    }
    return this._snapshot();
  }

  /** UI-facing status, without exposing QR file paths or QR payloads. */
  snapshot() {
    return this._snapshot({ includePage: true });
  }

  /**
   * Status safe to send to the embedded UI: deliberately excludes page_url,
   * the local page token, QR file paths and the browser launch flag.
   */
  uiSnapshot() {
    const view = this.page?.view || {};
    const status = this.lastStatus;
    const state = status?.state || "not_configured";
    const pending = state === "pending" && view.state === "pending";
    const messages = {
      not_configured: "尚未登录米家账号，连接后即可查看和控制设备。",
      needs_login: "登录已失效，请重新扫码连接米家账号。",
      expired: "登录已过期，请重新扫码连接米家账号。",
      connected: "米家账号已连接。",
      cancelled: "已取消扫码。需要连接时再次点击连接米家。",
    };
    return {
      state,
      authenticated: status?.authenticated === true,
      login_required: status?.login_required === true,
      message: status?.message || messages[state] || "米家状态未知。",
      ...(typeof view.title === "string" ? { title: view.title } : {}),
      ...(pending ? {
        qrVersion: typeof view.qrId === "string" ? view.qrId : null,
        expiresAt: Number(this.expiresAt) || Number(view.expiresAt) || 0,
      } : {}),
      ...(typeof status?.detail === "string" && status.detail ? { detail: status.detail } : {}),
    };
  }

  /** Read only the current, known PNG. The caller supplies an opaque version, never a path. */
  qrImage(version) {
    const view = this.page?.view;
    if (!this.wanted || !view || view.state !== "pending" || typeof version !== "string" || version.length === 0 || version.length > 256) return null;
    if (typeof view.qrPath !== "string" || typeof view.qrId !== "string" || version !== view.qrId) return null;
    try {
      const stat = statSync(view.qrPath);
      if (!stat.isFile() || stat.size === 0 || stat.size > 2_000_000) return null;
      return readFileSync(view.qrPath);
    } catch {
      return null;
    }
  }

  dispose() {
    this.wanted = false;
    this.epoch += 1;
    this._clearTimer();
    this.page.close();
  }
}
