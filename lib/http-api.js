import { BridgeError } from "./bridge-client.js";
import { safeUiError } from "./operations.js";

export const API_PATH = "/dsh-mijia/api";
export const QR_PATH = "/dsh-mijia/api/qr";
const MAX_BODY_BYTES = 32 * 1024;
const DRAIN_LIMIT_BYTES = 256 * 1024;

const READ_OPERATIONS = new Set(["status", "homes", "devices", "scenes", "device"]);
const WRITE_OPERATIONS = new Set([
  "login.start", "login.cancel", "login.logout",
  "device.control", "device.action", "scene.run",
]);

class HttpProblem extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function setCommonHeaders(res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  res.statusCode = status;
  setCommonHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", String(bytes.length));
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.end(bytes);
}

function sendEmpty(res, status, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.statusCode = status;
  setCommonHeaders(res);
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.end();
}

function header(req, name) {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function checkSameOrigin(req) {
  const origin = header(req, "origin");
  const host = header(req, "host");
  const site = header(req, "sec-fetch-site");
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  if (origin === undefined) {
    // The DSH desktop renderer reaches the local Host without an Origin
    // header. Its explicit marker is impossible on a cross-site form or
    // simple request; a cross-site script header would require CORS
    // preflight, which this API deliberately does not grant.
    return header(req, "x-mijia-panel") === "1";
  }
  if (typeof host !== "string" || !host) return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.host.toLowerCase() === host.toLowerCase();
}

function requireSameOrigin(req, res) {
  if (checkSameOrigin(req)) return true;
  sendJson(res, 403, { ok: false, error: { code: "BAD_ORIGIN", message: "已拒绝跨站请求，请从 DSH 米家面板操作。" } });
  return false;
}

function validateContentType(req) {
  const value = header(req, "content-type");
  if (typeof value === "string" && value.split(";")[0].trim().toLowerCase() === "application/json") return;
  throw new HttpProblem(415, "UNSUPPORTED_MEDIA_TYPE", "请求必须使用 application/json。");
}

async function readJsonBody(req) {
  const declared = Number(header(req, "content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    req.resume?.();
    throw new HttpProblem(413, "BODY_TOO_LARGE", "请求内容过大。");
  }
  const chunks = [];
  let total = 0;
  let oversized = false;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > MAX_BODY_BYTES) oversized = true;
    if (!oversized) chunks.push(bytes);
    // Do not buffer an unbounded stream. A normal UI request is far smaller.
    if (total > DRAIN_LIMIT_BYTES) break;
  }
  if (oversized || total > MAX_BODY_BYTES) throw new HttpProblem(413, "BODY_TOO_LARGE", "请求内容过大。");
  if (total === 0) throw new HttpProblem(400, "INVALID_ARGUMENT", "请求内容不能为空。");
  let parsed;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {
    throw new HttpProblem(400, "INVALID_ARGUMENT", "请求内容不是有效的 JSON。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpProblem(400, "INVALID_ARGUMENT", "请求内容必须是一个 JSON 对象。");
  }
  return parsed;
}

function callOperation(operations, op, args) {
  switch (op) {
    case "status": return operations.status();
    case "homes": return operations.homes();
    case "devices": return operations.devices(args || {});
    case "scenes": return operations.scenes(args || {});
    case "device": return operations.device(args || {});
    case "login.start": return operations.startLogin();
    case "login.cancel": return operations.cancelLogin();
    case "login.logout": return operations.logout();
    case "device.control": return operations.control(args || {});
    case "device.action": return operations.action(args || {});
    case "scene.run": return operations.runScene(args || {});
    default: throw new BridgeError("INVALID_ARGUMENT", "未知的米家操作。");
  }
}

function reportError(log, error, path) {
  const code = typeof error?.code === "string" ? error.code : typeof error?.name === "string" ? error.name : "Error";
  try { log?.(`ui-api ${path} failed (${code.slice(0, 80)})`); } catch { /* logging must never affect the response */ }
}

/** Register the authenticated JSON API and the QR image stream with DSH. */
export function registerMijiaHttp(ctx, { operations, login, log = () => {} }) {
  if (typeof ctx?.inject !== "function") return;
  ctx.inject(["webServer"], (scoped) => {
    if (!scoped.webServer || typeof scoped.webServer.register !== "function") return;

    async function apiHandler(req, res) {
      let opName = "";
      try {
        const method = String(req.method || "").toUpperCase();
        if (method === "GET") {
          const url = new URL(req.url || API_PATH, "http://127.0.0.1");
          const op = url.searchParams.get("op") || "";
          opName = op;
          if (!READ_OPERATIONS.has(op)) {
            sendJson(res, 400, { ok: false, error: { code: "INVALID_ARGUMENT", message: "未知的米家读取操作。" } });
            return;
          }
          const args = {};
          for (const key of ["device", "home", "room", "query"]) {
            const value = url.searchParams.get(key);
            if (value !== null) args[key] = value;
          }
          const limit = url.searchParams.get("limit");
          if (limit !== null) args.limit = Number(limit);
          if (url.searchParams.has("online_only")) args.online_only = url.searchParams.get("online_only") === "true";
          const data = await callOperation(operations, op, args);
          sendJson(res, 200, { ok: true, data });
          return;
        }
        if (method === "POST") {
          if (!requireSameOrigin(req, res)) return;
          validateContentType(req);
          const body = await readJsonBody(req);
          const { op, ...args } = body;
          if (typeof op !== "string" || !WRITE_OPERATIONS.has(op)) {
            sendJson(res, 400, { ok: false, error: { code: "INVALID_ARGUMENT", message: "未知的米家操作，或该操作不支持此请求方法。" } });
            return;
          }
          opName = op;
          const data = await callOperation(operations, op, args);
          sendJson(res, 200, { ok: true, data }, { "Cross-Origin-Resource-Policy": "same-origin" });
          return;
        }
        sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "此接口仅支持 GET 和 POST。" } }, { Allow: "GET, POST" });
      } catch (error) {
        if (error instanceof HttpProblem) {
          sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof BridgeError) {
          // Expected domain errors are shown to the user without leaking internals.
          sendJson(res, 200, { ok: false, error: safeUiError(error) });
          return;
        }
        reportError(log, error, `${API_PATH} ${opName}`.trim());
        sendJson(res, 500, { ok: false, error: safeUiError(error) });
      }
    }

    async function qrHandler(req, res) {
      try {
        const method = String(req.method || "").toUpperCase();
        if (method !== "GET") {
          sendEmpty(res, 405, { Allow: "GET" });
          return;
        }
        const url = new URL(req.url || QR_PATH, "http://127.0.0.1");
        const bytes = login.qrImage(url.searchParams.get("version"));
        if (bytes === null || bytes === undefined) {
          sendJson(res, 404, { ok: false, error: { code: "QR_NOT_AVAILABLE", message: "二维码已刷新或暂不可用，请稍候。" } });
          return;
        }
        if (res.writableEnded) return;
        res.statusCode = 200;
        setCommonHeaders(res);
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Content-Length", String(bytes.length));
        res.end(bytes);
      } catch (error) {
        reportError(log, error, QR_PATH);
        sendJson(res, 500, { ok: false, error: { code: "INTERNAL_ERROR", message: "二维码暂时无法显示，请稍后重试。" } });
      }
    }

    // DSH's Host gate admits the signed-in browser before invoking `handler`.
    // The default policy is "required"; make that contract explicit for both routes.
    scoped.effect(() => scoped.webServer.register({ kind: "exact", path: API_PATH, auth: "required", handler: apiHandler }), "dsh-mijia: browser API");
    scoped.effect(() => scoped.webServer.register({ kind: "exact", path: QR_PATH, auth: "required", handler: qrHandler }), "dsh-mijia: browser QR image");
  });
}
