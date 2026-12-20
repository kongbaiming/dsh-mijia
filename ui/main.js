/* dsh-mijia client UI source. scripts/build-ui.mjs bundles this with ui/style.css into lib/client.js. */
const React = require("react");
const h = React.createElement;
const { useState, useEffect, useRef, useMemo, useCallback } = React;

const API_ROUTE = "dsh-mijia/api";
const QR_ROUTE = "dsh-mijia/api/qr";

/* ── Icons (inline SVG paths; no external assets or fonts) ─────────────── */

const ICONS = {
  home: ["M3.5 10.5 12 3.5l8.5 7", "M5.5 9.5V20h13V9.5", "M9.5 20v-5.5h5V20"],
  refresh: ["M20 8v5h-5", "M4 16v-5h5", "M18.4 12A6.8 6.8 0 0 0 6.4 7.8L4 10", "M5.6 12a6.8 6.8 0 0 0 12 4.2L20 14"],
  logout: ["M10 4H5v16h5", "M14.5 8l4 4-4 4", "M18.5 12H9.5"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z", "m16.2 16.2 4.3 4.3"],
  x: ["m6.5 6.5 11 11", "m17.5 6.5-11 11"],
  "chevron-down": ["m6.5 9.5 5.5 5.5 5.5-5.5"],
  "arrow-right": ["M4.5 12h15", "m13.5 6 6 6-6 6"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  alert: ["M10.3 4.2 2.8 17.5A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-2.5L13.7 4.2a2 2 0 0 0-3.4 0Z", "M12 9v4", "M12 16.5h.01"],
  info: ["M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z", "M12 11v5", "M12 7.8h.01"],
  lock: ["M6.5 10.5h11a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5V12a1.5 1.5 0 0 1 1.5-1.5Z", "M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3", "M12 14.8v2.2"],
  shield: ["M12 3.2 19.5 6v5c0 4.5-3.1 7.9-7.5 9.4C7.6 18.9 4.5 15.5 4.5 11V6L12 3.2Z", "m8.7 11.7 2.3 2.3 4.3-4.6"],
  grid: ["M5 4.5h4A1.5 1.5 0 0 1 10.5 6v4A1.5 1.5 0 0 1 9 11.5H5A1.5 1.5 0 0 1 3.5 10V6A1.5 1.5 0 0 1 5 4.5Z", "M15 4.5h4A1.5 1.5 0 0 1 20.5 6v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13.5 10V6A1.5 1.5 0 0 1 15 4.5Z", "M5 12.5h4A1.5 1.5 0 0 1 10.5 14v4A1.5 1.5 0 0 1 9 19.5H5A1.5 1.5 0 0 1 3.5 18v-4A1.5 1.5 0 0 1 5 12.5Z", "M15 12.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-4a1.5 1.5 0 0 1 1.5-1.5Z"],
  sliders: ["M4 7h9m4 0h3M4 17h3m4 0h9", "M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z", "M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"],
  play: ["m8 5.2 11 6.8-11 6.8V5.2Z"],
  qr: ["M4.5 4.5h6v6h-6z", "M13.5 4.5h6v6h-6z", "M4.5 13.5h6v6h-6z", "M8 8h.01M16 8h.01M8 16h.01", "M13.5 13.5h2.5v2.5h-2.5zM18 13.5h1.5M18 16.5h1.5v3H15v-1.5M13.5 18h1.5"],
  power: ["M12 3v9", "M6.3 6.8a8 8 0 1 0 11.4 0"],
  bulb: ["M9 18h6", "M10 21h4", "M8.3 15.2a6 6 0 1 1 7.4 0c-.6.6-1.2 1.3-1.2 2.8h-5c0-1.5-.6-2.2-1.2-2.8Z"],
  thermo: ["M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z", "M12 9v8"],
  wind: ["M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5", "M3 12h15a2.5 2.5 0 1 1-2.5 2.5", "M3 16h6.5a2 2 0 1 1-2 2"],
  droplet: ["M12 3.2S5.8 9.5 5.8 14.3a6.2 6.2 0 0 0 12.4 0C18.2 9.5 12 3.2 12 3.2Z"],
  curtain: ["M4 4h16v16H4z", "M9 4v16M15 4v16", "M4 8h5M15 8h5M4 12h5M15 12h5M4 16h5M15 16h5"],
  video: ["M4.5 7h9A1.5 1.5 0 0 1 15 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 15.5v-7A1.5 1.5 0 0 1 4.5 7Z", "m15 10.5 5.3-2.8v8.6L15 13.5"],
  sensor: ["M12 7a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z", "M5.4 5.4a9 9 0 0 0 0 12.8M18.6 5.4a9 9 0 0 1 0 12.8", "M7.8 7.8a5.8 5.8 0 0 0 0 8M16.2 7.8a5.8 5.8 0 0 1 0 8"],
  plug: ["M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-6 6v0a6 6 0 0 1-6-6V8ZM12 17v4"],
  sparkles: ["m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z", "m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"],
};

function Icon({ name, size = 18, strokeWidth = 1.8, className = "" }) {
  const paths = ICONS[name] || ICONS.sparkles;
  return h("svg", {
    className: `mijia-icon${className ? ` ${className}` : ""}`,
    width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    strokeWidth, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false",
  }, paths.map((d, i) => h("path", { key: i, d })));
}

function BrandMark({ size = 38 }) {
  return h("svg", { width: size, height: size, viewBox: "0 0 40 40", role: "img", "aria-label": "米家", style: { display: "block" } },
    h("rect", { x: 1, y: 1, width: 38, height: 38, rx: 12, fill: "#ff6900" }),
    h("rect", { x: 1, y: 1, width: 38, height: 38, rx: 12, fill: "none", stroke: "rgba(255,255,255,0.22)", strokeWidth: 1 }),
    h("path", { d: "M10 29V15.2c0-1.7 1.9-2.5 3.2-1.4L20 19.2l6.8-5.4c1.3-1.1 3.2-.3 3.2 1.4V29h-4.8V21l-5.2 4-5.2-4v8Z", fill: "#2d1704" }),
    h("circle", { cx: 31.5, cy: 9.3, r: 2.7, fill: "#fff", opacity: 0.82 })
  );
}

function SidebarGlyph() {
  return h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false", style: { display: "inline-block", verticalAlign: "middle" } },
    h("path", { d: "M4 10.4 12 4l8 6.4v8.6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z" }),
    h("path", { d: "m12 9.2.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z", fill: "currentColor", stroke: "none" })
  );
}

function Spinner({ size = 14 }) {
  return h("span", { className: "mijia-spinner", style: { width: size, height: size }, "aria-hidden": "true" });
}

/* ── API helpers ──────────────────────────────────────────────────────── */

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = "ApiError";
    this.code = code || "UNKNOWN";
    this.status = status;
  }
}

function apiPath(route) {
  try {
    return new URL(route, document.baseURI || window.location.href).pathname;
  } catch {
    return `/${route}`;
  }
}

function qrImageUrl(version) {
  return `${apiPath(QR_ROUTE)}?version=${encodeURIComponent(version)}`;
}

async function parseResponse(response) {
  let payload = null;
  try { payload = await response.json(); } catch { /* treated as an unsuccessful response below */ }
  if (!response.ok || !payload || payload.ok !== true) {
    const info = payload && typeof payload === "object" ? payload.error : null;
    const fallback = response.status === 401
      ? "当前浏览器会话未获授权，请刷新 DSH 后重试。"
      : "请求没有成功，请稍后重试。";
    const code = info && typeof info.code === "string" ? info.code : `HTTP_${response.status}`;
    const message = info && typeof info.message === "string" && info.message ? info.message : fallback;
    throw new ApiError(message, code, response.status);
  }
  return payload.data;
}

async function fetchApi(url, init) {
  let response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError("无法连接到 DSH 服务，请确认应用仍在运行后重试。", "NETWORK_ERROR");
  }
  return parseResponse(response);
}

function readApi(op, params = {}) {
  const query = new URLSearchParams({ op });
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  return fetchApi(`${apiPath(API_ROUTE)}?${query.toString()}`, {
    method: "GET", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" },
  });
}

function writeApi(op, args = {}) {
  return fetchApi(apiPath(API_ROUTE), {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Mijia-Panel": "1" },
    body: JSON.stringify({ op, ...args }),
  });
}

function errorMessage(error, fallback = "操作失败，请稍后重试。") {
  return error && typeof error.message === "string" && error.message ? error.message : fallback;
}

/* ── Small presentational building blocks ─────────────────────────────── */

function cx(...parts) {
  return parts.filter(Boolean).join(" ");
}

function Feedback({ value }) {
  if (!value) return null;
  const icon = value.tone === "success" ? "check" : value.tone === "info" ? "info" : "alert";
  return h("div", { className: `mijia-feedback ${value.tone || "info"}`, role: value.tone === "error" ? "alert" : "status" },
    h(Icon, { name: icon, size: 14 }),
    h("span", null, value.text)
  );
}

function Banner({ tone = "info", icon, children, actionLabel, onAction, actionDisabled = false }) {
  const defaultIcon = tone === "success" ? "check" : tone === "error" || tone === "warn" ? "alert" : "info";
  return h("div", { className: `mijia-banner ${tone}`, role: tone === "error" ? "alert" : "status" },
    h(Icon, { name: icon || defaultIcon, size: 16 }),
    h("div", { className: "mijia-banner-body" }, children),
    onAction ? h("button", { type: "button", className: "mijia-banner-action", onClick: onAction, disabled: actionDisabled }, actionLabel || "重试") : null
  );
}

function StatusBadge({ online }) {
  const label = online === true ? "在线" : online === false ? "离线" : "状态未知";
  const mod = online === true ? "is-online" : online === false ? "is-offline" : "is-unknown";
  return h("span", { className: `mijia-status-badge ${mod}` }, label);
}

function locationText(device) {
  const parts = [device.home_name, device.room_name].filter((part) => typeof part === "string" && part.trim());
  return parts.length ? parts.join(" · ") : "位置未知";
}

function EmptyState({ icon = "grid", title, description, children }) {
  return h("div", { className: "mijia-empty" },
    h("div", { className: "mijia-empty-icon" }, h(Icon, { name: icon, size: 26 })),
    h("h3", null, title),
    description ? h("p", null, description) : null,
    children ? h("div", { className: "mijia-empty-actions" }, children) : null
  );
}

function LoadingScreen() {
  return h("div", { className: "mijia-state-screen" },
    h("div", { className: "mijia-loading", role: "status", "aria-live": "polite" },
      h("div", { className: "mijia-loading-orb" }, h(BrandMark, { size: 42 })),
      h("h2", null, "正在整理你的米家"),
      h("p", null, "读取家庭、设备与场景，请稍候…"),
      h("div", { className: "mijia-skeleton-grid", "aria-hidden": "true" },
        [0, 1, 2].map((i) => h("div", { className: "mijia-skeleton-card", key: i },
          h("span", { className: "mijia-skeleton is-circle" }),
          h("span", { className: "mijia-skeleton is-line" }),
          h("span", { className: "mijia-skeleton is-line short" })
        ))
      )
    )
  );
}

function InitialError({ error, onRetry }) {
  return h("div", { className: "mijia-state-screen" },
    h("div", { className: "mijia-state-card", role: "alert" },
      h("div", { className: "mijia-state-icon" }, h(Icon, { name: "alert", size: 28 })),
      h("h1", null, "暂时无法打开米家"),
      h("p", null, errorMessage(error, "无法连接 DSH 服务，请稍后重试。")),
      h("button", { type: "button", className: "mijia-btn primary", onClick: onRetry }, h(Icon, { name: "refresh", size: 16 }), "重新加载")
    )
  );
}

/* ── Accessibility: layered focus trap and Escape handling ─────────────── */

function useFocusLayer(layerRef, onEscape) {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return undefined;
    const previous = document.activeElement;
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const getItems = () => Array.from(layer.querySelectorAll(focusableSelector)).filter((el) => el.getClientRects().length > 0 && el.getAttribute("aria-hidden") !== "true");
    const focusTimer = setTimeout(() => {
      const preferred = layer.querySelector("[data-autofocus]");
      const first = preferred || getItems()[0] || layer;
      try { first.focus(); } catch { /* focus is a progressive enhancement */ }
    }, 30);

    const onKeyDown = (event) => {
      const layers = document.querySelectorAll("[data-mijia-layer]");
      if (!layers.length || layers[layers.length - 1] !== layer) return;
      if (event.key === "Escape") {
        event.preventDefault();
        escapeRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const items = getItems();
      if (items.length === 0) {
        event.preventDefault();
        try { layer.focus(); } catch { /* ignore */ }
        return;
      }
      const index = items.indexOf(document.activeElement);
      if (event.shiftKey && index <= 0) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (!event.shiftKey && (index === -1 || index === items.length - 1)) {
        event.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      if (previous && typeof previous.focus === "function" && document.contains(previous)) {
        setTimeout(() => { try { previous.focus(); } catch { /* ignore */ } }, 0);
      }
    };
  }, [layerRef]);
}

function ConfirmDialog({ title, message, detail, confirmLabel = "确认", cancelLabel = "取消", busy = false, error, onConfirm, onCancel, icon = "logout", tone = "danger" }) {
  const layerRef = useRef(null);
  const requestCancel = () => { if (!busy) onCancel(); };
  useFocusLayer(layerRef, requestCancel);
  return h("div", { className: "mijia-modal-layer", ref: layerRef, "data-mijia-layer": "true" },
    h("div", { className: "mijia-modal-scrim", onClick: requestCancel, "aria-hidden": "true" }),
    h("div", { className: "mijia-modal", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "mijia-confirm-title", "aria-describedby": "mijia-confirm-desc", "aria-busy": busy || undefined },
      h("div", { className: cx("mijia-modal-icon", tone === "danger" && "is-danger") }, h(Icon, { name: icon, size: 23 })),
      h("h2", { id: "mijia-confirm-title" }, title),
      h("p", { id: "mijia-confirm-desc" }, message),
      detail ? h("div", { className: "mijia-modal-detail" }, detail) : null,
      error ? h("div", { className: "mijia-login-error", role: "alert", style: { marginTop: 14, marginBottom: 0 } }, h(Icon, { name: "alert", size: 15 }), h("span", null, error)) : null,
      h("div", { className: "mijia-modal-actions" },
        h("button", { type: "button", className: "mijia-btn secondary", onClick: requestCancel, disabled: busy, "data-autofocus": "true" }, cancelLabel),
        h("button", { type: "button", className: "mijia-btn danger", onClick: onConfirm, disabled: busy },
          busy ? h(React.Fragment, null, h(Spinner, { size: 13 }), "正在退出…") : confirmLabel)
      )
    )
  );
}

/* ── Device presentation and value helpers ──────────────────────────── */

function deviceKind(device) {
  const text = `${device?.name || ""} ${device?.model || ""} ${device?.spec_type || ""}`.toLowerCase();
  if (/curtain|blind|\bcover\b|窗帘|卷帘|开合/.test(text)) return { kind: "curtain", icon: "curtain" };
  if (/camera|doorbell|video|摄像|门铃/.test(text)) return { kind: "camera", icon: "video" };
  if (/humidifier|加湿器|净水|water heater|热水器|花洒|浴霸/.test(text)) return { kind: "droplet", icon: "droplet" };
  if (/light|lamp|bulb|照明|台灯|吊灯|吸顶灯|灯带/.test(text)) return { kind: "light", icon: "bulb" };
  if (/aircondition|acpartner|\bair conditioner\b|空调/.test(text)) return { kind: "climate", icon: "thermo" };
  if (/fan|purifier|fresh air|ventilat|风扇|净化|新风|换气/.test(text)) return { kind: "wind", icon: "wind" };
  if (/sensor|thermostat|温度计|湿度计|传感器|门窗/.test(text)) return { kind: "sensor", icon: "sensor" };
  if (/plug|socket|outlet|switch|插座|排插|开关/.test(text)) return { kind: "plug", icon: "power" };
  return { kind: "generic", icon: "plug" };
}

function propertyKind(prop) {
  if (!prop || !/w/i.test(String(prop.access || ""))) return null;
  if (Array.isArray(prop.values) && prop.values.length > 0) return "enum";
  const type = String(prop.type || "").toLowerCase();
  if (type === "bool" || type === "boolean") return "bool";
  if (["float", "double", "int", "uint", "integer", "number", "num"].includes(type)) return "number";
  if (type === "string" || type === "str") return "string";
  return null;
}

function typeLabel(prop) {
  const kind = propertyKind(prop) || (Array.isArray(prop.values) && prop.values.length ? "enum" : null);
  if (kind === "bool") return "布尔";
  if (kind === "number") return "数值";
  if (kind === "string") return "文本";
  if (kind === "enum") return "枚举";
  return prop.type || "属性";
}

function rangeInfo(prop) {
  const range = Array.isArray(prop.range) ? prop.range : [];
  if (range.length < 2 || !Number.isFinite(range[0]) || !Number.isFinite(range[1]) || range[0] > range[1]) return null;
  const step = Number.isFinite(range[2]) && range[2] > 0 ? range[2] : null;
  return { min: range[0], max: range[1], step };
}

function isIntegerType(prop) {
  return /^(u?int|integer)$/i.test(String(prop.type || ""));
}

function summarizeValue(value) {
  if (value === true) return "开";
  if (value === false) return "关";
  if (value === null) return "空值";
  if (value === undefined) return "暂无数据";
  let text;
  if (typeof value === "string") text = value === "" ? "（空字符串）" : value;
  else if (typeof value === "number") text = Number.isFinite(value) ? String(value) : "非有限数值";
  else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  return text.length > 260 ? `${text.slice(0, 260)}…` : text;
}

function draftFromValue(kind, prop, value) {
  if (kind === "bool") return typeof value === "boolean" ? value : false;
  if (kind === "enum") {
    const values = Array.isArray(prop.values) ? prop.values : [];
    let index = values.findIndex((item) => item && item.value === value);
    if (index < 0) index = values.findIndex((item) => item && String(item.value) === String(value));
    return index >= 0 ? String(index) : "";
  }
  if (kind === "number") return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  if (kind === "string") return typeof value === "string" ? value : "";
  return "";
}

function valueKey(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function validateDraft(kind, prop, draft) {
  if (kind === "bool") return { ok: true, value: draft === true };
  if (kind === "enum") {
    const values = Array.isArray(prop.values) ? prop.values : [];
    const index = Number(draft);
    if (draft === "" || !Number.isInteger(index) || index < 0 || index >= values.length) {
      return { ok: false, error: "请选择一个可用选项。" };
    }
    return { ok: true, value: values[index].value };
  }
  if (kind === "number") {
    const text = String(draft ?? "").trim();
    if (text === "") return { ok: false, error: "请输入一个数值。" };
    const value = Number(text);
    if (!Number.isFinite(value)) return { ok: false, error: "请输入有效的数字。" };
    if (isIntegerType(prop) && !Number.isInteger(value)) return { ok: false, error: "此属性只能设置为整数。" };
    const range = rangeInfo(prop);
    if (range && (value < range.min || value > range.max)) {
      return { ok: false, error: `数值需要在 ${range.min} 到 ${range.max} 之间。` };
    }
    return { ok: true, value };
  }
  if (kind === "string") {
    const value = String(draft ?? "");
    if (value.length > 4096) return { ok: false, error: "文本不能超过 4096 个字符。" };
    return { ok: true, value };
  }
  return { ok: false, error: "此属性不支持在面板中编辑。" };
}

function readErrorText(result) {
  const parts = [];
  if (result?.code !== undefined && result.code !== null) parts.push(`错误码 ${result.code}`);
  if (typeof result?.message === "string" && result.message) parts.push(result.message);
  return parts.length ? parts.join("：") : "读取失败，请稍后刷新重试。";
}

/* ── Property editor (one isolated draft per property) ────────────────── */

function PropertyEditor({ kind, prop, deviceId, scopeHome, liveResult, liveOk, blocked, onReload, onChanged, onAuthNotice, onWriteStart }) {
  const values = Array.isArray(prop.values) ? prop.values : [];
  const range = rangeInfo(prop);
  const label = prop.description || prop.name || "属性";
  const liveKey = liveOk ? valueKey(liveResult.value) : "__missing__";
  const [draft, setDraft] = useState(() => draftFromValue(kind, prop, liveOk ? liveResult.value : undefined));
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [fieldError, setFieldError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    if (!liveOk) return;
    setDraft(draftFromValue(kind, prop, liveResult.value));
    setFieldError(null);
  }, [liveKey, kind]);

  function updateDraft(next) {
    setDraft(next);
    setFieldError(null);
    setFeedback(null);
  }

  async function apply(override) {
    if (busyRef.current) return;
    const next = override !== undefined ? { ok: true, value: override } : validateDraft(kind, prop, draft);
    if (!next.ok) {
      setFieldError(next.error);
      return;
    }
    busyRef.current = true;
    const release = onWriteStart();
    setBusy(true);
    setFieldError(null);
    setFeedback(null);
    try {
      const result = await writeApi("device.control", {
        device: deviceId, ...(scopeHome ? { home: scopeHome } : {}), property: prop.name, value: next.value,
      });
      const refreshed = await onReload();
      if (typeof onChanged === "function") onChanged();
      const confirmed = result?.confirmed === true;
      let text;
      if (confirmed) {
        text = refreshed ? "已应用，并读取了设备最新状态。" : "米家已确认指令，但最新状态暂时未读取成功，可点击刷新状态核对。";
      } else {
        text = (typeof result?.warning === "string" && result.warning) || "米家已接收指令，但尚未确认。请稍后刷新状态核对实际效果。";
      }
      setFeedback({ tone: confirmed ? "success" : "warn", text });
    } catch (error) {
      setFeedback({ tone: "error", text: errorMessage(error) });
      onAuthNotice?.(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
      release();
    }
  }

  function submit(event) {
    if (event) event.preventDefault();
    apply();
  }

  const locked = busy || blocked;
  const errorText = fieldError;

  let control;
  if (kind === "bool") {
    control = h("div", { className: "mijia-editor-row" },
      h("div", { className: "mijia-switch-wrap" },
        h("button", {
          type: "button", className: "mijia-switch", role: "switch", "aria-checked": draft === true, "aria-label": label,
          disabled: locked, onClick: () => apply(draft !== true), title: draft === true ? "切换为关闭" : "切换为开启",
        }),
        h("span", { className: cx("mijia-switch-label", draft !== true && "is-off") },
          busy ? "正在下发…" : draft === true ? "已开启" : "已关闭")
      )
    );
  } else if (kind === "enum") {
    control = h("div", { className: "mijia-editor-row" },
      h("div", { className: "mijia-select-editor", style: { flex: 1, minWidth: 0 } },
        h("div", { className: "mijia-select-wrap" },
          h("select", { value: draft, disabled: locked, "aria-label": `${label}，选择新值`, "aria-invalid": errorText ? "true" : undefined, onChange: (event) => updateDraft(event.target.value) },
            h("option", { value: "" }, "请选择一个选项…"),
            values.map((item, index) => {
              const raw = String(item.value);
              const desc = item.description || raw;
              return h("option", { key: index, value: String(index) }, desc === raw ? raw : `${desc}（${raw}）`);
            })
          ),
          h(Icon, { name: "chevron-down", size: 15, className: "mijia-select-arrow" })
        )
      ),
      h("div", { className: "mijia-editor-actions" },
        h("button", { type: "submit", className: "mijia-btn primary small", disabled: locked },
          busy ? h(React.Fragment, null, h(Spinner, { size: 11 }), "下发中") : "应用")
      )
    );
  } else if (kind === "number") {
    let sliderValue = Number(draft);
    if (draft === "" || !Number.isFinite(sliderValue)) sliderValue = liveOk && typeof liveResult.value === "number" ? liveResult.value : range ? range.min : 0;
    if (range) sliderValue = Math.min(range.max, Math.max(range.min, sliderValue));
    const sliderStep = range ? range.step || (isIntegerType(prop) ? 1 : Math.max((range.max - range.min) / 100, 0.0001)) : 1;
    control = h(React.Fragment, null,
      range && range.min < range.max ? h("input", {
        type: "range", className: "mijia-range", min: range.min, max: range.max, step: sliderStep,
        value: sliderValue, disabled: locked, "aria-label": `${label}，滑块`, onChange: (event) => updateDraft(event.target.value),
      }) : null,
      h("div", { className: "mijia-number-row" },
        h("div", { className: cx("mijia-field", errorText && "is-invalid") },
          h("input", {
            type: "number", inputMode: "decimal", value: draft, disabled: locked, step: range?.step || (isIntegerType(prop) ? 1 : "any"),
            min: range ? range.min : undefined, max: range ? range.max : undefined,
            placeholder: liveOk && typeof liveResult.value === "number" ? String(liveResult.value) : range ? `${range.min} – ${range.max}` : "输入数值",
            "aria-label": `${label}，新数值`, "aria-invalid": errorText ? "true" : undefined,
            onChange: (event) => updateDraft(event.target.value),
          })
        ),
        range ? h("div", { className: "mijia-range-limits", "aria-hidden": "true" }, h("span", null, `最小 ${range.min}`), h("span", null, `最大 ${range.max}`)) : null,
        h("div", { className: "mijia-editor-actions" },
          h("button", { type: "submit", className: "mijia-btn primary small", disabled: locked },
            busy ? h(React.Fragment, null, h(Spinner, { size: 11 }), "下发中") : "应用"))
      )
    );
  } else {
    control = h("div", { className: "mijia-editor-row" },
      h("div", { className: cx("mijia-field", errorText && "is-invalid") },
        h("input", {
          type: "text", value: draft, maxLength: 4096, disabled: locked, placeholder: "输入新的文本值", autoComplete: "off",
          "aria-label": `${label}，新文本`, "aria-invalid": errorText ? "true" : undefined,
          onChange: (event) => updateDraft(event.target.value),
        })
      ),
      h("div", { className: "mijia-editor-actions" },
        h("button", { type: "submit", className: "mijia-btn primary small", disabled: locked },
          busy ? h(React.Fragment, null, h(Spinner, { size: 11 }), "下发中") : "应用"))
    );
  }

  return h("form", { className: "mijia-editor", onSubmit: submit, noValidate: true },
    control,
    errorText ? h("p", { className: "mijia-field-error", role: "alert" }, h(Icon, { name: "alert", size: 13 }), h("span", null, errorText)) : null,
    feedback ? h(Feedback, { value: feedback }) : null
  );
}

/* ── Device action runner (optional JSON array arguments) ─────────────── */

function ActionRunner({ action, deviceId, scopeHome, blocked, onReload, onChanged, onAuthNotice, onWriteStart }) {
  const [argsOpen, setArgsOpen] = useState(false);
  const [argsText, setArgsText] = useState("");
  const [argsError, setArgsError] = useState(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [feedback, setFeedback] = useState(null);
  const label = action.description || action.name || "未命名动作";
  const argsId = `mijia-action-args-${String(action.name || "action").replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const locked = busy || blocked;

  async function execute() {
    if (busyRef.current) return;
    let args = null;
    if (argsText.trim()) {
      try {
        args = JSON.parse(argsText);
        if (!Array.isArray(args)) throw new Error("not an array");
      } catch {
        setArgsError("参数必须是有效的 JSON 数组，例如 [true, 30]。");
        setArgsOpen(true);
        return;
      }
    }
    busyRef.current = true;
    const release = onWriteStart();
    setBusy(true);
    setArgsError(null);
    setFeedback(null);
    try {
      const result = await writeApi("device.action", {
        device: deviceId, ...(scopeHome ? { home: scopeHome } : {}), action: action.name, ...(args !== null ? { args } : {}),
      });
      const refreshed = await onReload();
      if (typeof onChanged === "function") onChanged();
      const confirmed = result?.confirmed === true;
      const text = confirmed
        ? (refreshed ? "已执行，并读取了设备最新状态。" : "米家已确认执行动作，但最新状态暂时未读取成功，可点击刷新状态核对。")
        : ((typeof result?.warning === "string" && result.warning) || "米家已接收动作请求，但尚未确认。请稍后刷新状态核对实际效果。");
      setFeedback({ tone: confirmed ? "success" : "warn", text });
    } catch (error) {
      setFeedback({ tone: "error", text: errorMessage(error) });
      onAuthNotice?.(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
      release();
    }
  }

  return h("div", { className: "mijia-action" },
    h("div", { className: "mijia-action-row" },
      h("div", { className: "mijia-action-icon" }, h(Icon, { name: "play", size: 16 })),
      h("div", { className: "mijia-action-info" },
        h("p", { className: "mijia-action-name" }, label),
        h("div", { className: "mijia-action-meta" }, h("span", { className: "mijia-code" }, action.name))
      ),
      h("div", { className: "mijia-action-controls" },
        h("button", {
          type: "button", className: "mijia-icon-btn", onClick: () => { setArgsOpen((open) => !open); setArgsError(null); }, disabled: locked,
          "aria-expanded": argsOpen, "aria-controls": argsId, title: "填写参数（可选）", "aria-label": `${label}：填写参数（可选）`,
        }, h(Icon, { name: "sliders", size: 16 })),
        h("button", { type: "button", className: "mijia-btn secondary small", onClick: execute, disabled: locked },
          busy ? h(React.Fragment, null, h(Spinner, { size: 11 }), "执行中") : "执行")
      )
    ),
    argsOpen ? h("div", { className: "mijia-action-args", id: argsId },
      h("div", { className: cx("mijia-field", argsError && "is-invalid") },
        h("input", {
          type: "text", value: argsText, disabled: locked, placeholder: '无参数可留空；也可输入 JSON 数组，例如 [true, 30]',
          "aria-label": `${label}的参数 JSON 数组`, "aria-invalid": argsError ? "true" : undefined, autoComplete: "off", spellCheck: false,
          onChange: (event) => { setArgsText(event.target.value); setArgsError(null); setFeedback(null); },
        })
      ),
      argsError ? h("p", { className: "mijia-field-error", role: "alert" }, h(Icon, { name: "alert", size: 13 }), h("span", null, argsError))
        : h("p", { className: "mijia-action-args-hint" }, "动作参数按米家规格的顺序传入；不确定时留空执行，让米家返回所需参数。"),
      h("div", { className: "mijia-editor-actions", style: { marginTop: 8, justifyContent: "flex-end" } },
        h("button", { type: "button", className: "mijia-btn primary small", onClick: execute, disabled: locked },
          busy ? h(React.Fragment, null, h(Spinner, { size: 11 }), "执行中") : "带参数执行"))
    ) : null,
    feedback ? h(Feedback, { value: feedback }) : null
  );
}

/* ── Property row presentation ───────────────────────────────────────── */

function PropertyView({ prop, deviceId, scopeHome, liveResult, blocked, onReload, onChanged, onAuthNotice, onWriteStart }) {
  const kind = propertyKind(prop);
  const liveOk = liveResult?.ok === true;
  const label = prop.description || prop.name || "未命名属性";
  return h("div", { className: cx("mijia-property", kind && "is-writable") },
    h("div", { className: "mijia-property-top" },
      h("div", { className: "mijia-property-info" },
        h("div", { className: "mijia-property-name" }, label),
        h("div", { className: "mijia-property-meta" }, h("span", { className: "mijia-code" }, prop.name), h("span", null, "·"), h("span", null, typeLabel(prop)))
      )
    ),
    liveOk
      ? h("div", { className: "mijia-property-value" }, summarizeValue(liveResult.value))
      : h("div", { className: "mijia-property-value is-muted" }, liveResult ? "暂无可用读数" : "暂无状态数据"),
    liveResult && !liveOk ? h("div", { className: "mijia-read-error", role: "alert" }, h(Icon, { name: "alert", size: 13 }), h("span", null, readErrorText(liveResult))) : null,
    kind ? h(PropertyEditor, {
      kind, prop, deviceId, scopeHome, liveResult, liveOk, blocked, onReload, onChanged, onAuthNotice, onWriteStart,
    }) : null
  );
}

/* ── Device detail drawer ───────────────────────────────────────────── */

function DeviceDrawer({ device, scopeHome, onClose, onChanged, onAuthNotice }) {
  const identity = `${device.did}|${scopeHome || ""}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const aliveRef = useRef(true);
  const requestSeq = useRef(0);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [activeWrites, setActiveWrites] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const layerRef = useRef(null);
  const busyLock = activeWrites > 0;

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    const seq = ++requestSeq.current;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setRefreshNote(null);
    setRefreshing(false);
    setDetail(null);
    const params = { device: device.did, ...(scopeHome ? { home: scopeHome } : {}) };
    readApi("device", params).then((data) => {
      if (cancelled || seq !== requestSeq.current) return;
      setDetail(data);
      setUpdatedAt(Date.now());
      setLoadError(null);
    }).catch((error) => {
      if (cancelled || seq !== requestSeq.current) return;
      setLoadError(error);
      onAuthNotice?.(error);
    }).finally(() => {
      if (!cancelled && seq === requestSeq.current) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [identity, reloadKey]);

  async function reloadDetail({ quiet = false } = {}) {
    const seq = ++requestSeq.current;
    if (quiet) setRefreshing(false);
    else setRefreshing(true);
    setRefreshNote(null);
    const params = { device: device.did, ...(scopeHome ? { home: scopeHome } : {}) };
    try {
      const data = await readApi("device", params);
      if (!aliveRef.current || seq !== requestSeq.current || identityRef.current !== identity) return false;
      setDetail(data);
      setUpdatedAt(Date.now());
      setLoadError(null);
      setRefreshNote(null);
      return true;
    } catch (error) {
      if (aliveRef.current && seq === requestSeq.current) {
        setRefreshNote(error);
        onAuthNotice?.(error);
      }
      return false;
    } finally {
      if (!quiet && aliveRef.current) setRefreshing(false);
    }
  }

  function beginWrite() {
    if (!aliveRef.current) return () => {};
    setActiveWrites((count) => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (aliveRef.current) setActiveWrites((count) => Math.max(0, count - 1));
    };
  }

  const requestClose = () => { if (!busyLock) onClose(); };
  useFocusLayer(layerRef, requestClose);

  const presentation = deviceKind(device);
  const spec = detail?.spec;
  const properties = Array.isArray(spec?.properties) ? spec.properties : [];
  const writableProperties = properties.filter((prop) => propertyKind(prop) !== null);
  const readonlyProperties = properties.filter((prop) => propertyKind(prop) === null);
  const actions = Array.isArray(spec?.actions) ? spec.actions : [];
  const results = Array.isArray(detail?.state?.results) ? detail.state.results : [];
  const propProps = {
    deviceId: device.did, scopeHome, blocked: busyLock, onReload: () => reloadDetail({ quiet: true }),
    onChanged, onAuthNotice, onWriteStart: beginWrite,
  };

  let content;
  if (loading) {
    content = h("div", { className: "mijia-drawer-loading", role: "status", "aria-live": "polite" },
      h("span", { className: "mijia-sr-only" }, "正在读取设备规格和实时状态…"),
      h("div", { className: "mijia-skeleton is-intro" }),
      [0, 1, 2, 3].map((i) => h("div", { className: "mijia-skeleton", key: i }))
    );
  } else if (loadError) {
    content = h("div", { className: "mijia-drawer-error", role: "alert" },
      h(Icon, { name: "alert", size: 28 }),
      h("strong", null, "未能读取设备详情"),
      h("p", null, errorMessage(loadError)),
      h("button", { type: "button", className: "mijia-btn secondary small", onClick: () => setReloadKey((key) => key + 1) }, h(Icon, { name: "refresh", size: 14 }), "重新读取")
    );
  } else if (!detail) {
    content = h("div", { className: "mijia-drawer-error" }, h("strong", null, "暂无设备详情"), h("button", { type: "button", className: "mijia-btn secondary small", onClick: () => setReloadKey((key) => key + 1) }, "重新读取"));
  } else {
    content = h(React.Fragment, null,
      h("div", { className: "mijia-drawer-summary" },
        h("div", { className: "mijia-summary-facts" },
          h(StatusBadge, { online: device.online }),
          h("span", null, locationText(device)),
          device.model ? h("span", { className: "mijia-summary-model", title: device.model }, device.model) : null
        ),
        h("button", {
          type: "button", className: "mijia-refresh-state", onClick: () => reloadDetail(), disabled: loading || refreshing || busyLock,
          title: updatedAt ? `上次读取：${new Date(updatedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "读取设备实时状态",
        }, h(Icon, { name: "refresh", size: 14, className: refreshing ? "mijia-spin" : "" }), refreshing ? "读取中…" : "刷新状态")
      ),
      refreshNote ? h("div", { style: { marginBottom: 14 } },
        h(Banner, { tone: "error", actionLabel: "重试", onAction: () => reloadDetail({ quiet: true }), actionDisabled: refreshing || busyLock },
          `刷新状态失败：${errorMessage(refreshNote)}`)) : null,
      detail.stateError ? h("div", { style: { marginBottom: 14 } },
        h(Banner, { tone: "warn" }, `未能读取实时状态：${errorMessage(detail.stateError, "设备暂时没有返回状态。")}。仍可查看规格并下发指令。`)) : null,
      !properties.length && !actions.length
        ? h(Banner, { tone: "info" }, "这台设备的规格没有返回可显示的属性或动作。你仍可以刷新状态重试。")
        : null,
      writableProperties.length > 0 ? h("section", { className: "mijia-section" },
        h("div", { className: "mijia-section-head" },
          h("h3", null, h(Icon, { name: "sliders", size: 16 }), "可控制", h("span", { className: "mijia-section-count" }, writableProperties.length)),
          h("p", { className: "mijia-section-head-note" }, "按设备规格写入")
        ),
        h("div", { className: "mijia-property-list" }, writableProperties.map((prop) => h(PropertyView, {
          key: prop.name, prop, liveResult: results.find((item) => item && item.property === prop.name), ...propProps,
        })))
      ) : null,
      readonlyProperties.length > 0 ? h("section", { className: "mijia-section" },
        h("div", { className: "mijia-section-head" },
          h("h3", null, h(Icon, { name: "sensor", size: 16 }), "状态信息", h("span", { className: "mijia-section-count" }, readonlyProperties.length)),
          h("p", { className: "mijia-section-head-note" }, "只读属性")
        ),
        h("div", { className: "mijia-property-list" }, readonlyProperties.map((prop) => h(PropertyView, {
          key: prop.name, prop, liveResult: results.find((item) => item && item.property === prop.name), ...propProps,
        })))
      ) : null,
      actions.length > 0 ? h("section", { className: "mijia-section" },
        h("div", { className: "mijia-section-head" },
          h("h3", null, h(Icon, { name: "play", size: 15 }), "设备动作", h("span", { className: "mijia-section-count" }, actions.length)),
          h("p", { className: "mijia-section-head-note" }, "规格允许的附加操作")
        ),
        h("div", { className: "mijia-action-list" }, actions.map((action) => h(ActionRunner, {
          key: action.name, action, ...propProps,
        })))
      ) : null,
      h("p", { className: "mijia-drawer-note" }, h(Icon, { name: "info", size: 13 }),
        h("span", null, "面板操作会直接作用于真实设备。状态与确认结果由米家返回，写入确认与状态刷新可能需要一点时间。"))
    );
  }

  return h("div", { className: "mijia-drawer-layer", ref: layerRef, "data-mijia-layer": "true" },
    h("div", { className: "mijia-drawer-scrim", onClick: requestClose, "aria-hidden": "true" }),
    h("section", { className: "mijia-drawer", role: "dialog", "aria-modal": "true", "aria-labelledby": "mijia-drawer-title", tabIndex: -1, "aria-busy": busyLock || loading || undefined },
      h("header", { className: "mijia-drawer-head" },
        h("div", { className: "mijia-drawer-glyph", "data-kind": presentation.kind }, h(Icon, { name: presentation.icon, size: 24 })),
        h("div", { className: "mijia-drawer-title-wrap" },
          h("p", { className: "mijia-drawer-eyebrow" }, "设备控制"),
          h("h2", { className: "mijia-drawer-title", id: "mijia-drawer-title" }, device.name || "未命名设备"),
          h("p", { className: "mijia-drawer-meta" }, h(StatusBadge, { online: device.online }), h("span", { className: "mijia-meta-sep" }, "·"), h("span", null, locationText(device)))
        ),
        h("button", {
          type: "button", className: "mijia-drawer-close", onClick: requestClose, disabled: busyLock,
          "aria-label": "关闭设备详情", title: busyLock ? "正在执行操作，请稍候…" : "关闭", "data-autofocus": "true",
        }, h(Icon, { name: "x", size: 19 }))
      ),
      h("div", { className: "mijia-drawer-body" }, content)
    )
  );
}

/* ── Login screen ───────────────────────────────────────────────────── */

function QrSection({ status }) {
  const version = typeof status?.qrVersion === "string" ? status.qrVersion : null;
  const expiresAt = Number(status?.expiresAt) || 0;
  const [imageState, setImageState] = useState("loading");
  const [nonce, setNonce] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => { setImageState("loading"); }, [version, nonce]);
  useEffect(() => {
    if (!expiresAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const remaining = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
  const expired = remaining !== null && remaining <= 0;

  if (!version) {
    return h("div", { className: "mijia-wait-state", role: "status" },
      h(Spinner, { size: 22 }), h("strong", null, "正在生成登录二维码"), h("span", null, "请稍候，二维码准备好后会自动显示。")
    );
  }

  let caption = "请使用米家 App 扫一扫并在手机上确认";
  if (expired) caption = "二维码已过期，正在获取新的二维码…";
  else if (remaining !== null) caption = `约 ${remaining} 秒后自动刷新 · 请使用米家 App 扫一扫`;

  return h("div", { className: "mijia-qr-shell" },
    h("div", { className: "mijia-qr-frame" },
      h("img", {
        key: `${version}-${nonce}`, src: `${qrImageUrl(version)}${nonce ? `&r=${nonce}` : ""}`, alt: "米家登录二维码",
        className: cx(imageState === "ready" && !expired && "is-ready", imageState === "failed" && "is-failed"), draggable: false,
        onLoad: () => setImageState("ready"), onError: () => setImageState("failed"),
      }),
      (imageState === "loading" || expired) && imageState !== "failed"
        ? h("div", { className: "mijia-qr-placeholder" }, expired ? "正在刷新二维码…" : "二维码加载中…")
        : null,
      imageState === "failed"
        ? h("div", { className: "mijia-qr-failed" },
          h(Icon, { name: "qr", size: 30 }),
          h("span", null, expired ? "二维码已过期" : "二维码暂时无法显示"),
          h("button", { type: "button", className: "mijia-btn secondary small", onClick: () => { setImageState("loading"); setNonce((value) => value + 1); setNow(Date.now()); } }, "重新加载")
        ) : null
    ),
    h("p", { className: "mijia-qr-caption" }, h("span", { className: "mijia-live-dot", "aria-hidden": "true" }), caption)
  );
}

function LoginScreen({ status, statusError, onStatus, onApiIssue }) {
  const state = status?.state || "not_configured";
  const pending = state === "pending";
  const retrying = state === "retrying";
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const [actionError, setActionError] = useState(null);

  useEffect(() => { setActionError(null); }, [state]);

  async function run(kind, work) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    setActionError(null);
    try {
      const next = await work();
      onStatus(next);
    } catch (error) {
      setActionError(errorMessage(error, "操作没有成功，请稍后重试。"));
      onApiIssue?.(error);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const startLogin = () => run("start", () => writeApi("login.start"));
  const cancelLogin = () => run("cancel", () => writeApi("login.cancel"));

  let title = "连接米家账号";
  let step = "步骤 1 / 2 · 连接账号";
  let description = "打开米家 App，使用当前账号扫码并在手机上确认。连接后，这个面板就可以查看设备、调整状态和执行场景。";
  if (pending) {
    title = "扫一扫，连接米家";
    step = "步骤 2 / 2 · 等待确认";
    description = "打开米家 App，扫描下方二维码，并在手机上确认登录。二维码到期后会自动刷新。";
  } else if (retrying) {
    title = "连接暂时中断";
    step = "登录连接中";
    description = status?.message || "暂时无法连接米家登录服务，正在自动重试。";
  }

  const notice = actionError || (statusError ? errorMessage(statusError) : null) || (state === "error" ? status?.message : null);
  const detail = state === "error" && typeof status?.detail === "string" && status.detail ? `${notice}\n${status.detail}` : notice;

  const cancelButton = h("button", { type: "button", className: "mijia-btn secondary wide", onClick: cancelLogin, disabled: busy !== null },
    busy === "cancel" ? h(React.Fragment, null, h(Spinner, { size: 14 }), "正在取消…") : "取消登录");

  let body;
  if (pending) {
    body = h(React.Fragment, null,
      h("p", { className: "mijia-login-desc" }, description),
      h(QrSection, { status }),
      h("div", { className: "mijia-login-actions" }, cancelButton)
    );
  } else if (retrying) {
    body = h(React.Fragment, null,
      h("p", { className: "mijia-login-desc" }, description),
      h("div", { className: "mijia-wait-state", role: "status" },
        h(Spinner, { size: 22 }), h("strong", null, "正在自动重试"),
        h("span", null, "请保持面板打开。连接恢复后会继续显示登录二维码，无需重复操作。")
      ),
      h("div", { className: "mijia-login-actions" }, cancelButton)
    );
  } else {
    body = h(React.Fragment, null,
      h("p", { className: "mijia-login-desc" }, description),
      state === "cancelled" ? h("div", { style: { marginBottom: 16 } },
        h(Banner, { tone: "info" }, status?.message || "已取消扫码，原有米家登录仍保留。")) : null,
      h("button", { type: "button", className: "mijia-btn primary wide", onClick: startLogin, disabled: busy !== null },
        busy === "start" ? h(React.Fragment, null, h(Spinner, { size: 15 }), "正在生成二维码…")
          : h(React.Fragment, null, h(Icon, { name: "qr", size: 17 }), "生成登录二维码"))
    );
  }

  const feature = (icon, heading, text) => h("div", { className: "mijia-feature" },
    h("div", { className: "mijia-feature-icon" }, h(Icon, { name: icon, size: 17 })),
    h("div", null, h("h3", null, heading), h("p", null, text))
  );

  return h("main", { className: "mijia-login-main" },
    h("div", { className: "mijia-login-grid" },
      h("section", { className: "mijia-login-hero", "aria-label": "米家面板介绍" },
        h("div", { className: "mijia-eyebrow" }, "DSH × MIJIA"),
        h("h1", null, "你的米家，", h("br"), h("em", null, "就在这里。")),
        h("p", null, "连接米家账号，在 DeepSeek Harness 里查看设备状态、调整参数，也可以让助手按你的要求协同操作。"),
        h("div", { className: "mijia-features" },
          feature("grid", "一眼掌握", "家庭、房间、在线状态与常用场景"),
          feature("sliders", "直接控制", "在面板中调整可写属性、执行设备动作"),
          feature("shield", "本地凭据", "扫码登录，凭据只保存在 DSH 凭据库")
        ),
        h("p", { className: "mijia-login-note" }, h(Icon, { name: "lock", size: 14 }),
          h("span", null, "面板操作直达米家，不经过对话。你始终决定是否下发每一条指令。"))
      ),
      h("section", { className: "mijia-login-side" },
        h("div", { className: "mijia-login-card", "aria-labelledby": "mijia-login-title" },
          h("div", { className: "mijia-login-head" },
            h("div", { className: "mijia-login-icon" }, h(Icon, { name: retrying ? "refresh" : "qr", size: 24, className: retrying ? "mijia-spin" : "" })),
            h("div", { className: "mijia-login-head-copy" },
              h("p", { className: "mijia-login-step" }, step),
              h("h2", { id: "mijia-login-title" }, title)
            )
          ),
          detail ? h("div", { className: "mijia-login-error", role: "alert" }, h(Icon, { name: "alert", size: 15 }), h("span", null, detail)) : null,
          body,
          h("p", { className: "mijia-login-security" }, h(Icon, { name: "shield", size: 15 }),
            h("span", null, "登录凭据由本机 DSH 保管并加密存储，不会显示在页面、对话或项目文件中。"))
        )
      )
    )
  );
}

/* ── Workspace: devices, scenes and filters ───────────────────────────── */

function Workspace({ onAuthNotice }) {
  const [homes, setHomes] = useState(null);
  const [homesError, setHomesError] = useState(null);
  const [homesLoading, setHomesLoading] = useState(true);
  const [devicesData, setDevicesData] = useState(null);
  const [devicesError, setDevicesError] = useState(null);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [scenesData, setScenesData] = useState(null);
  const [scenesError, setScenesError] = useState(null);
  const [scenesLoading, setScenesLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [homeFilter, setHomeFilter] = useState("all");
  const [roomFilter, setRoomFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [tab, setTab] = useState("devices");
  const [selected, setSelected] = useState(null);
  const [runningScene, setRunningScene] = useState(null);
  const [sceneFeedback, setSceneFeedback] = useState(null);
  const sceneBusyRef = useRef(false);

  const refresh = () => setReloadNonce((value) => value + 1);

  useEffect(() => {
    let cancelled = false;
    setHomesLoading(true);
    readApi("homes").then((data) => {
      if (cancelled) return;
      setHomes(Array.isArray(data?.homes) ? data.homes : []);
      setHomesError(null);
    }).catch((error) => {
      if (cancelled) return;
      setHomesError(error);
      onAuthNotice?.(error);
    }).finally(() => { if (!cancelled) setHomesLoading(false); });
    return () => { cancelled = true; };
  }, [reloadNonce]);

  useEffect(() => {
    let cancelled = false;
    setDevicesLoading(true);
    readApi("devices", { ...(homeFilter !== "all" ? { home: homeFilter } : {}), limit: 300 }).then((data) => {
      if (cancelled) return;
      const list = Array.isArray(data?.devices) ? data.devices : [];
      setDevicesData({
        devices: list, total: Number.isFinite(data?.total) ? data.total : list.length,
        returned: Number.isFinite(data?.returned) ? data.returned : list.length, truncated: data?.truncated === true,
        hint: typeof data?.hint === "string" ? data.hint : "",
      });
      setDevicesError(null);
    }).catch((error) => {
      if (cancelled) return;
      setDevicesError(error);
      onAuthNotice?.(error);
    }).finally(() => { if (!cancelled) setDevicesLoading(false); });
    return () => { cancelled = true; };
  }, [reloadNonce, homeFilter]);

  useEffect(() => {
    let cancelled = false;
    setScenesLoading(true);
    readApi("scenes", homeFilter !== "all" ? { home: homeFilter } : {}).then((data) => {
      if (cancelled) return;
      setScenesData({
        scenes: Array.isArray(data?.scenes) ? data.scenes : [],
        warnings: Array.isArray(data?.warnings) ? data.warnings : [],
        hint: typeof data?.hint === "string" ? data.hint : "",
      });
      setScenesError(null);
    }).catch((error) => {
      if (cancelled) return;
      setScenesError(error);
      onAuthNotice?.(error);
    }).finally(() => { if (!cancelled) setScenesLoading(false); });
    return () => { cancelled = true; };
  }, [reloadNonce, homeFilter]);

  const devices = devicesData ? devicesData.devices : null;
  const scenes = scenesData ? scenesData.scenes : null;
  const busy = homesLoading || devicesLoading || scenesLoading;

  useEffect(() => {
    if (Array.isArray(homes) && homeFilter !== "all" && !homes.some((home) => home.id === homeFilter)) {
      setHomeFilter("all");
      setRoomFilter("all");
      setSceneFeedback(null);
    }
  }, [homes, homeFilter]);

  const selectedHome = useMemo(() => {
    if (homeFilter === "all" || !Array.isArray(homes)) return null;
    return homes.find((home) => home.id === homeFilter) || null;
  }, [homes, homeFilter]);

  const rooms = useMemo(() => {
    const fromHome = selectedHome && Array.isArray(selectedHome.rooms) ? selectedHome.rooms.map((room) => room?.name) : [];
    const source = fromHome.some((name) => typeof name === "string" && name.trim()) ? fromHome : (devices || []).map((device) => device.room_name);
    return Array.from(new Set(source.filter((name) => typeof name === "string" && name.trim())));
  }, [selectedHome, devices]);

  useEffect(() => {
    if (roomFilter !== "all" && !rooms.includes(roomFilter)) setRoomFilter("all");
  }, [rooms, roomFilter]);

  const filteredDevices = useMemo(() => {
    if (!devices) return [];
    const needle = query.trim().toLowerCase();
    return devices.filter((device) => {
      if (roomFilter !== "all" && device.room_name !== roomFilter) return false;
      if (onlineOnly && device.online !== true) return false;
      if (!needle) return true;
      const haystack = [device.name, device.model, device.spec_type, device.room_name, device.home_name, device.did].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [devices, roomFilter, onlineOnly, query]);

  const onlineCount = (devices || []).filter((device) => device.online === true).length;
  const offlineCount = (devices || []).filter((device) => device.online === false).length;
  const unknownCount = (devices || []).length - onlineCount - offlineCount;
  const filtersActive = query.trim() !== "" || onlineOnly || roomFilter !== "all";

  function chooseHome(event) {
    setHomeFilter(event.target.value);
    setRoomFilter("all");
    setSceneFeedback(null);
  }

  function resetFilters() {
    setQuery("");
    setOnlineOnly(false);
    setRoomFilter("all");
  }

  function switchTab(next) {
    setTab(next);
    setSceneFeedback(null);
    setTimeout(() => {
      try { document.getElementById(`mijia-${next}-tab`)?.focus(); } catch { /* ignore */ }
    }, 0);
  }

  function onTabKeyDown(event) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    switchTab(tab === "devices" ? "scenes" : "devices");
  }

  async function runScene(scene) {
    if (sceneBusyRef.current) return;
    const sceneId = scene.scene_id;
    sceneBusyRef.current = true;
    setRunningScene(sceneId);
    setSceneFeedback(null);
    try {
      const result = await writeApi("scene.run", {
        scene: sceneId,
        ...(homeFilter !== "all" ? { home: homeFilter } : scene.home_id ? { home: scene.home_id } : {}),
      });
      const name = scene.name || "场景";
      let feedback;
      if (result?.executed === true && result?.confirmed === true) feedback = { tone: "success", text: `已执行「${name}」，米家已确认。` };
      else if (result?.executed === true) feedback = { tone: "warn", text: `已向米家发送「${name}」的执行请求，但尚未确认执行结果。请稍后查看设备状态。` };
      else feedback = { tone: "warn", text: `米家尚未确认「${name}」是否执行。请稍后重试或查看设备状态。` };
      setSceneFeedback(feedback);
      refresh();
    } catch (error) {
      setSceneFeedback({ tone: "error", text: `执行「${scene.name || "场景"}」失败：${errorMessage(error)}` });
      onAuthNotice?.(error);
    } finally {
      sceneBusyRef.current = false;
      setRunningScene(null);
    }
  }

  const activeDevice = selected ? ((devices || []).find((device) => device.did === selected.did) || selected) : null;
  const drawerHome = activeDevice ? (activeDevice.home_id || (homeFilter !== "all" ? homeFilter : undefined)) : undefined;

  const tabButton = (id, label, icon, count) => h("button", {
    type: "button", role: "tab", id: `mijia-${id}-tab`, "aria-selected": tab === id ? "true" : "false",
    "aria-controls": `mijia-${id}-panel`, tabIndex: tab === id ? 0 : -1, className: "mijia-tab",
    onClick: () => { if (tab !== id) switchTab(id); }, onKeyDown: onTabKeyDown,
  }, h(Icon, { name: icon, size: 16 }), label, h("span", { className: "mijia-tab-count" }, count === null || count === undefined ? "–" : count));

  let devicesContent;
  if (devices === null && !devicesError) {
    devicesContent = h("div", { className: "mijia-empty", role: "status" },
      h("div", { className: "mijia-empty-icon" }, h(Spinner, { size: 23 })),
      h("h3", null, "正在读取设备列表"), h("p", null, "请稍候，米家正在返回这个范围内的设备。")
    );
  } else if (devices === null && devicesError) {
    devicesContent = h(EmptyState, {
      icon: "alert", title: "未能读取设备列表", description: errorMessage(devicesError),
    }, h("button", { type: "button", className: "mijia-btn secondary small", onClick: refresh }, h(Icon, { name: "refresh", size: 14 }), "重试"));
  } else if (devices.length === 0) {
    devicesContent = h(EmptyState, {
      icon: "home", title: filtersActive ? "没有符合条件的设备" : homeFilter !== "all" ? "这个家庭还没有设备" : "还没有发现米家设备",
      description: filtersActive ? "换个关键词、房间，或者关闭“仅在线”筛选再试试。" : "如果米家 App 里已经有设备，请检查账号是否属于同一个家庭，然后刷新列表。",
    }, filtersActive
      ? h("button", { type: "button", className: "mijia-btn secondary small", onClick: resetFilters }, "清除筛选")
      : h("button", { type: "button", className: "mijia-btn secondary small", onClick: refresh }, h(Icon, { name: "refresh", size: 14 }), "刷新设备"));
  } else if (filteredDevices.length === 0) {
    devicesContent = h(EmptyState, {
      icon: "search", title: "没有找到匹配的设备",
      description: "试试更短的关键词或更换筛选条件。面板只显示当前家中已加载的设备。",
    }, h("button", { type: "button", className: "mijia-btn secondary small", onClick: resetFilters }, "清除筛选"));
  } else {
    devicesContent = h("div", { className: "mijia-device-grid" },
      filteredDevices.map((device) => {
        const presentation = deviceKind(device);
        return h("button", {
          type: "button", className: "mijia-device-card", key: device.did,
          onClick: () => setSelected(device), "aria-label": `打开 ${device.name || "未命名设备"}，${device.online === true ? "在线" : device.online === false ? "离线" : "状态未知"}`,
        },
          h("div", { className: "mijia-device-card-top" },
            h("div", { className: "mijia-device-glyph", "data-kind": presentation.kind }, h(Icon, { name: presentation.icon, size: 23 })),
            h(StatusBadge, { online: device.online })
          ),
          h("span", { className: "mijia-device-name", title: device.name }, device.name || "未命名设备"),
          h("span", { className: "mijia-device-location", title: locationText(device) }, locationText(device)),
          h("span", { className: "mijia-device-model", title: device.model || device.spec_type || "" }, device.model || device.spec_type || "米家设备"),
          h("div", { className: "mijia-device-footer" },
            h("span", { className: "mijia-device-open" }, "查看与控制", h(Icon, { name: "arrow-right", size: 14 })),
            device.did ? h("span", { className: "mijia-device-id", title: device.did }, device.did.length > 14 ? `…${device.did.slice(-10)}` : device.did) : null
          )
        );
      })
    );
  }

  let scenesContent;
  if (scenes === null && !scenesError) {
    scenesContent = h("div", { className: "mijia-empty", role: "status" },
      h("div", { className: "mijia-empty-icon" }, h(Spinner, { size: 23 })),
      h("h3", null, "正在读取手动场景"), h("p", null, "请稍候，米家正在返回这个范围内的场景。")
    );
  } else if (scenes === null && scenesError) {
    scenesContent = h(EmptyState, { icon: "alert", title: "未能读取场景列表", description: errorMessage(scenesError) },
      h("button", { type: "button", className: "mijia-btn secondary small", onClick: refresh }, h(Icon, { name: "refresh", size: 14 }), "重试"));
  } else if (scenes.length === 0) {
    scenesContent = h(EmptyState, {
      icon: "sparkles", title: "还没有可执行的场景",
      description: "在米家 App 的“智能”里添加手动场景后回到这里刷新，就可以在面板中执行它。",
    }, h("button", { type: "button", className: "mijia-btn secondary small", onClick: refresh }, h(Icon, { name: "refresh", size: 14 }), "刷新场景"));
  } else {
    scenesContent = h("div", { className: "mijia-scene-grid" },
      scenes.map((scene) => {
        const running = runningScene === scene.scene_id;
        const disabled = scene.enabled === false;
        return h("div", { className: cx("mijia-scene-card", disabled && "is-disabled"), key: scene.scene_id },
          h("div", { className: "mijia-scene-icon" }, h(Icon, { name: "sparkles", size: 21 })),
          h("div", { className: "mijia-scene-info" },
            h("p", { className: "mijia-scene-name" },
              h("span", { className: "mijia-scene-name-text", title: scene.name }, scene.name || "未命名场景"),
              disabled ? h("span", { className: "mijia-tag" }, "已停用") : null
            ),
            h("p", { className: "mijia-scene-home" }, h(Icon, { name: "home", size: 12 }), h("span", null, scene.home_name || "米家场景"))
          ),
          h("button", {
            type: "button", className: "mijia-btn primary small", disabled: disabled || runningScene !== null,
            onClick: () => runScene(scene), "aria-label": disabled ? `${scene.name}，已停用` : `执行场景 ${scene.name}`,
            title: disabled ? "此场景已停用" : running ? "正在执行…" : `执行场景 ${scene.name}`,
          }, running ? h(React.Fragment, null, h(Spinner, { size: 11 }), "执行中") : h(React.Fragment, null, h(Icon, { name: "play", size: 12 }), disabled ? "已停用" : "执行"))
        );
      })
    );
  }

  const statChip = (label, count, tone) => h("span", { className: "mijia-stat-chip" }, h("span", { className: `mijia-stat-dot ${tone}` }), `${count} ${label}`);

  return h(React.Fragment, null,
    h("div", { className: "mijia-scroll" },
      h("main", { className: "mijia-workspace" },
        h("div", { className: "mijia-topbar" },
          h("div", { className: "mijia-tabs", role: "tablist", "aria-label": "米家内容" },
            tabButton("devices", "设备", "grid", devices ? devices.length : null),
            tabButton("scenes", "场景", "sparkles", scenes ? scenes.length : null)
          ),
          h("div", { className: "mijia-stat-chips", "aria-label": "设备状态统计" },
            statChip("台设备", devices ? devices.length : "–", ""),
            statChip("在线", devices ? onlineCount : "–", "is-online"),
            statChip("离线", devices ? offlineCount : "–", "is-offline"),
            unknownCount > 0 ? statChip("未知", unknownCount, "is-unknown") : null
          )
        ),
        homesError ? h("div", { style: { marginBottom: 15 } },
          h(Banner, { tone: "warn", actionLabel: "重试", onAction: refresh, actionDisabled: busy },
            `部分家庭信息刷新失败：${errorMessage(homesError)}。仍可使用上一次读取的家庭或设备信息。`)) : null,
        tab === "devices" ? h("section", { id: "mijia-devices-panel", role: "tabpanel", "aria-labelledby": "mijia-devices-tab", tabIndex: 0 },
          devicesError ? h("div", { style: { marginBottom: 15 } },
            h(Banner, { tone: "error", actionLabel: "重试", onAction: refresh, actionDisabled: devicesLoading },
              devices ? `刷新设备列表失败：${errorMessage(devicesError)}。当前仍显示上次读取的结果。` : `读取设备列表失败：${errorMessage(devicesError)}`)) : null,
          devicesData?.hint ? h("div", { style: { marginBottom: 15 } }, h(Banner, { tone: "info" }, devicesData.hint)) : null,
          devicesData?.truncated ? h("div", { style: { marginBottom: 15 } },
            h(Banner, { tone: "warn" }, `米家返回的设备超过 300 台，当前只加载前 ${devices.length} 台。请使用家庭筛选来缩小范围。`)) : null,
          h("div", { className: "mijia-filters", role: "search", "aria-label": "筛选设备" },
            h("div", { className: "mijia-search" },
              h(Icon, { name: "search", size: 17 }),
              h("input", {
                type: "text", role: "searchbox", value: query, placeholder: "搜索名称、型号、房间或设备 ID…",
                "aria-label": "搜索设备", autoComplete: "off", spellCheck: false, onChange: (event) => setQuery(event.target.value),
              }),
              query ? h("button", { type: "button", className: "mijia-search-clear", onClick: () => setQuery(""), "aria-label": "清空搜索", title: "清空搜索" }, h(Icon, { name: "x", size: 15 })) : null
            ),
            h("div", { className: "mijia-select-wrap has-leading mijia-home-select" },
              h(Icon, { name: "home", size: 16, className: "mijia-leading" }),
              h("select", { value: homeFilter, onChange: chooseHome, "aria-label": "筛选家庭" },
                h("option", { value: "all" }, "全部家庭"),
                (Array.isArray(homes) ? homes : []).map((home) => h("option", { key: home.id, value: home.id }, home.name || "未命名家庭"))
              ),
              h(Icon, { name: "chevron-down", size: 15, className: "mijia-select-arrow" })
            ),
            h("button", { type: "button", className: "mijia-filter-online", "aria-pressed": onlineOnly ? "true" : "false", onClick: () => setOnlineOnly((value) => !value), title: "只显示在线的设备" },
              h("span", { className: "mijia-online-dot", "aria-hidden": "true" }), "仅在线")
          ),
          rooms.length > 0 ? h("div", { className: "mijia-room-chips", role: "group", "aria-label": "按房间筛选" },
            h("button", { type: "button", className: "mijia-room-chip", "aria-pressed": roomFilter === "all" ? "true" : "false", onClick: () => setRoomFilter("all") }, "全部房间"),
            rooms.map((room) => h("button", {
              key: room, type: "button", className: "mijia-room-chip", "aria-pressed": roomFilter === room ? "true" : "false", onClick: () => setRoomFilter(room),
            }, room))
          ) : null,
          devicesLoading && devices !== null ? h("div", { className: "mijia-sr-only", role: "status" }, "正在刷新设备列表") : null,
          devicesContent
        ) : h("section", { id: "mijia-scenes-panel", role: "tabpanel", "aria-labelledby": "mijia-scenes-tab", tabIndex: 0 },
          scenesError ? h("div", { style: { marginBottom: 15 } },
            h(Banner, { tone: "error", actionLabel: "重试", onAction: refresh, actionDisabled: scenesLoading },
              scenes ? `刷新场景列表失败：${errorMessage(scenesError)}。当前仍显示上次读取的结果。` : `读取场景列表失败：${errorMessage(scenesError)}`)) : null,
          scenesData?.hint ? h("div", { style: { marginBottom: 15 } }, h(Banner, { tone: "info" }, scenesData.hint)) : null,
          scenesData?.warnings?.length ? h("div", { style: { marginBottom: 15 } },
            h(Banner, { tone: "warn" }, `部分家庭返回了提示：${scenesData.warnings.map((warning) => warning.message || [warning.home_name, warning.home_id].filter(Boolean).join(" ")).filter(Boolean).join("；") || "请稍后重试。"}`)) : null,
          h("div", { className: "mijia-banner info", style: { marginBottom: 17 } },
            h(Icon, { name: "sparkles", size: 16 }),
            h("div", { className: "mijia-banner-body" }, "在这里执行的是你在米家中手动配置的智能场景。点击“执行”会立即作用于真实设备。")),
          sceneFeedback ? h("div", { className: "mijia-scene-feedback" }, h(Feedback, { value: sceneFeedback })) : null,
          scenesLoading && scenes !== null ? h("div", { className: "mijia-sr-only", role: "status" }, "正在刷新场景列表") : null,
          scenesContent
        )
      )
    ),
    activeDevice ? h(DeviceDrawer, {
      key: `${activeDevice.did}|${drawerHome || ""}`, device: activeDevice, scopeHome: drawerHome,
      onClose: () => setSelected(null), onChanged: refresh, onAuthNotice,
    }) : null
  );
}

/* ── Root application state: status, auth routing, logout confirmation ── */

function MijiaApp() {
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [booting, setBooting] = useState(true);
  const [bootKey, setBootKey] = useState(0);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState(null);
  const logoutBusyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setBooting(true);
    readApi("status").then((data) => {
      if (cancelled) return;
      setStatus(data);
      setStatusError(null);
    }).catch((error) => {
      if (cancelled) return;
      setStatusError(error);
    }).finally(() => { if (!cancelled) setBooting(false); });
    return () => { cancelled = true; };
  }, [bootKey]);

  const stateKey = status?.state || "";
  const authenticated = status?.authenticated === true;

  useEffect(() => {
    if (booting || authenticated || !status) return undefined;
    let stopped = false;
    let timer = null;
    const delay = stateKey === "pending" ? 1000 : stateKey === "retrying" ? 1800 : 3500;
    const schedule = () => { if (!stopped) timer = setTimeout(tick, delay); };
    async function tick() {
      try {
        const fresh = await readApi("status");
        if (stopped) return;
        setStatus(fresh);
        setStatusError(null);
      } catch (error) {
        if (stopped) return;
        setStatusError(error);
      }
      schedule();
    }
    schedule();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [booting, authenticated, stateKey, status === null]);

  const handleApiIssue = useCallback(async (error) => {
    if (error?.code === "DSH_AUTH_REQUIRED") {
      setStatusError(error);
      return;
    }
    try {
      const fresh = await readApi("status");
      if (!fresh.authenticated) setStatus(fresh);
    } catch (probeError) {
      if (probeError?.code === "DSH_AUTH_REQUIRED") setStatusError(probeError);
    }
  }, []);

  function openLogout() {
    setLogoutError(null);
    setLogoutOpen(true);
  }

  function closeLogout() {
    if (logoutBusyRef.current) return;
    setLogoutOpen(false);
    setLogoutError(null);
  }

  async function confirmLogout() {
    if (logoutBusyRef.current) return;
    logoutBusyRef.current = true;
    setLogoutBusy(true);
    setLogoutError(null);
    try {
      const next = await writeApi("login.logout");
      if (next?.authenticated === true) {
        setLogoutError("米家仍显示为已连接，退出登录可能没有完成。请稍后重试。");
        return;
      }
      setLogoutOpen(false);
      setStatus(next);
      setStatusError(null);
    } catch (error) {
      setLogoutError(errorMessage(error, "退出登录失败，请稍后重试。"));
    } finally {
      logoutBusyRef.current = false;
      setLogoutBusy(false);
    }
  }

  let page;
  if (booting) page = h(LoadingScreen);
  else if (authenticated) page = h(Workspace, { onAuthNotice: handleApiIssue });
  else if (status) page = h(LoginScreen, { status, statusError, onStatus: (next) => { setStatus(next); setStatusError(null); }, onApiIssue: handleApiIssue });
  else page = h(InitialError, { error: statusError, onRetry: () => setBootKey((key) => key + 1) });

  return h("div", { className: "mijia-panel" },
    h("header", { className: "mijia-header" },
      h("div", { className: "mijia-brand" },
        h("span", { className: "mijia-brand-mark" }, h(BrandMark, { size: 37 })),
        h("div", { className: "mijia-brand-copy" },
          h("span", { className: "mijia-brand-name" }, "米家"),
          h("span", { className: "mijia-brand-sub" }, "智能设备控制")
        )
      ),
      h("div", { className: "mijia-header-actions" },
        authenticated ? h("span", { className: "mijia-conn-pill", title: status?.message || "已连接米家账号" }, h("span", { className: "mijia-conn-dot", "aria-hidden": "true" }), "已连接") : null,
        authenticated ? h("span", { className: "mijia-local-badge", title: "登录凭据加密保存在本机 DSH 凭据库" }, h(Icon, { name: "lock", size: 13 }), "本机凭据") : null,
        authenticated ? h("button", { type: "button", className: "mijia-icon-btn mijia-danger", onClick: openLogout, "aria-label": "退出米家登录", title: "退出米家登录" }, h(Icon, { name: "logout", size: 18 })) : null
      )
    ),
    page,
    logoutOpen ? h(ConfirmDialog, {
      title: "退出米家登录？", message: "退出后将清除保存在 DSH 凭据库中的米家登录凭据，并停止使用当前账号。你需要重新扫码才能继续控制设备。",
      detail: "不会删除你的米家账号、设备或智能场景。", confirmLabel: "退出登录", busy: logoutBusy, error: logoutError,
      onConfirm: confirmLogout, onCancel: closeLogout,
    }) : null
  );
}

/* ── Error boundary + DSH client registration ───────────────────────── */

class MijiaErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return h("div", { className: "mijia-panel" },
      h("div", { className: "mijia-state-screen" },
        h("div", { className: "mijia-state-card", role: "alert" },
          h("div", { className: "mijia-state-icon" }, h(Icon, { name: "alert", size: 28 })),
          h("h1", null, "米家界面遇到了问题"),
          h("p", null, "界面暂时无法正常显示。你可以重试，或刷新 DSH 页面后再打开米家面板。"),
          h("button", { type: "button", className: "mijia-btn primary", onClick: () => this.setState({ failed: false }) }, "重新显示界面")
        )
      )
    );
  }
}

function MijiaPanel() {
  return h(MijiaErrorBoundary, null, h(MijiaApp));
}

function apply(ctx) {
  const existing = document.getElementById("dsh-mijia-ui-style");
  if (existing) existing.remove();
  const style = document.createElement("style");
  style.id = "dsh-mijia-ui-style";
  style.textContent = __MJ_CSS__;
  document.head.appendChild(style);
  const disposers = [];
  const inject = (name, register) => {
    const dispose = ctx.slots.inject(name, register);
    if (typeof dispose === "function") disposers.push(dispose);
  };
  inject("main", () => ctx.slots.register({ name: "main", key: "dsh-mijia" }, MijiaPanel));
  inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist", id: "dsh-mijia", order: 16, label: () => "米家",
  }, SidebarGlyph));
  ctx.effect(() => () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose(); } catch { /* disposed */ }
    }
    if (style.parentNode) style.parentNode.removeChild(style);
  }, "dsh-mijia: panel UI");
}

module.exports = { name: "dsh-mijia/client", inject: ["slots"], apply };
