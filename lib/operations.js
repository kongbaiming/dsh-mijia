import { BridgeError } from "./bridge-client.js";

const WRITE_TIMEOUT_MS = 35_000;

/** Convert bridge/plugin failures into a concise, secret-free user-facing error. */
export function errorText(error) {
  if (error instanceof BridgeError) {
    const lines = [error.message];
    const extra = error.extra || {};
    if (Array.isArray(extra.candidates) && extra.candidates.length > 0) {
      lines.push("候选：");
      for (const c of extra.candidates) {
        if (!c || typeof c !== "object") continue;
        const label = c.name ? `「${c.name}」` : "";
        const id = c.did ? ` did=${c.did}` : c.id ? ` id=${c.id}` : c.scene_id ? ` scene_id=${c.scene_id}` : "";
        const home = c.home_name ? ` 家庭=${c.home_name}${c.home_id ? `(${c.home_id})` : ""}` : "";
        const room = c.room_name ? ` 房间=${c.room_name}` : "";
        lines.push(`- ${label}${id}${home}${room}`.trim());
      }
    }
    if (Array.isArray(extra.available) && extra.available.length > 0) lines.push(`可用项：${extra.available.join("、")}`);
    if (Array.isArray(extra.allowed) && extra.allowed.length > 0) lines.push(`允许值：${extra.allowed.map((v) => JSON.stringify(v)).join("、")}`);
    if (extra.upstream_code !== undefined) lines.push(`米家返回码：${extra.upstream_code}`);
    if (extra.detail) lines.push(`详情：${extra.detail}`);
    if (error.code) lines.push(`错误码：${error.code}`);
    return lines.join("\n");
  }
  if (error instanceof Error) return `米家操作失败：${error.message}`;
  return "米家操作失败：未知错误";
}

/** Error envelope for the browser UI. Unknown errors stay generic. */
export function safeUiError(error) {
  if (error instanceof BridgeError) {
    return { code: error.code || "MIJIA_ERROR", message: errorText(error) };
  }
  return { code: "INTERNAL_ERROR", message: "米家服务暂时不可用，请稍后重试。" };
}

const invalid = (message) => new BridgeError("INVALID_ARGUMENT", message);

function requiredString(args, key, label = key) {
  const value = args?.[key];
  if (typeof value !== "string" || value.trim() === "") throw invalid(`${label} 必须是非空字符串。`);
  if (value.length > 512) throw invalid(`${label} 过长。`);
  return value;
}

function optionalHome(args) {
  const home = args?.home;
  if (home === undefined || home === null || home === "") return undefined;
  if (typeof home !== "string") throw invalid("home 必须是家庭名称或 ID 字符串。");
  if (home.length > 512) throw invalid("home 过长。");
  return home.trim() || undefined;
}

function withHome(base, args) {
  const home = optionalHome(args);
  return home === undefined ? base : { ...base, home };
}

function stringOr(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function countOr(value, fallback = 0) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sanitizeDeviceRef(device, fallbackName = "设备") {
  if (!device || typeof device !== "object") return { name: stringOr(device, fallbackName) || fallbackName };
  const out = { did: stringOr(device.did), name: stringOr(device.name, fallbackName) || fallbackName };
  if (typeof device.home_id === "string") out.home_id = device.home_id;
  return out;
}

function sanitizeHome(home) {
  return {
    id: stringOr(home?.id),
    name: stringOr(home?.name, "未命名家庭") || "未命名家庭",
    room_count: countOr(home?.room_count),
    device_count: countOr(home?.device_count),
    rooms: Array.isArray(home?.rooms) ? home.rooms.map((room) => ({
      id: stringOr(room?.id),
      name: stringOr(room?.name, "未命名房间") || "未命名房间",
      device_count: countOr(room?.device_count),
    })) : [],
  };
}

function sanitizeDevice(device) {
  const online = device?.online === true ? true : device?.online === false ? false : null;
  return {
    did: stringOr(device?.did),
    name: stringOr(device?.name, "未命名设备") || "未命名设备",
    model: stringOr(device?.model),
    spec_type: stringOr(device?.spec_type),
    home_id: stringOr(device?.home_id),
    home_name: stringOr(device?.home_name),
    room_name: stringOr(device?.room_name),
    online,
    shared: device?.shared === true,
  };
}

function sanitizeProperty(property) {
  const out = {
    name: stringOr(property?.name),
    description: stringOr(property?.description),
    type: stringOr(property?.type),
    access: stringOr(property?.access),
  };
  if (Array.isArray(property?.range)) out.range = property.range.filter((v) => typeof v === "number" && Number.isFinite(v)).slice(0, 3);
  if (Array.isArray(property?.values)) out.values = property.values.map((item) => ({ value: item?.value, description: stringOr(item?.description) }));
  return out;
}

function sanitizeActions(actions) {
  return (Array.isArray(actions) ? actions : []).map((action) => ({
    name: stringOr(action?.name),
    description: stringOr(action?.description),
  }));
}

function sanitizeStateResults(results) {
  return results.map((item) => item?.ok ? {
    property: stringOr(item.property), ok: true, value: item.value,
    ...(item.updated !== undefined ? { updated: item.updated } : {}),
  } : {
    property: stringOr(item?.property), ok: false,
    ...(item?.code !== undefined ? { code: item.code } : {}),
    ...(typeof item?.message === "string" ? { message: item.message } : {}),
  });
}

function writeOutcome(result, input, kind) {
  const out = {
    device: sanitizeDeviceRef(result?.device, input.device),
    property: stringOr(result?.property, input.property),
    value: result?.value !== undefined ? result.value : input.value,
    confirmed: result?.confirmed === true,
  };
  if (result?.code !== undefined) out.code = result.code;
  if (typeof result?.warning === "string" && result.warning) out.warning = result.warning;
  return out;
}

/**
 * Shared, explicitly-shaped operations for the browser UI.
 * No operation here can read or return credentials or login URLs.
 */
export function createMijiaOperations({ service, login }) {
  async function status() {
    // While a login attempt is owned by the coordinator, its state is more
    // recent than a separate status probe and never includes page_url.
    if (login.wanted) {
      const current = login.uiSnapshot();
      if (current.state === "pending" || current.state === "retrying") return current;
    }
    const raw = await service.call("status", { wait_seconds: 0 });
    if (raw.state === "pending") {
      return {
        ...login.uiSnapshot(),
        state: "pending", authenticated: false, login_required: false,
        message: "扫码登录进行中，请在米家面板中完成确认。",
      };
    }
    const state = raw.state || (raw.authenticated === true ? "connected" : "not_configured");
    const fallback = state === "connected"
      ? "米家账号已连接。"
      : "尚未登录米家账号，在界面中扫码连接后即可查看和控制设备。";
    return {
      state,
      authenticated: raw.authenticated === true,
      login_required: raw.login_required === true,
      message: stringOr(raw.message, fallback) || fallback,
      ...(typeof raw.detail === "string" && raw.detail ? { detail: raw.detail } : {}),
    };
  }

  async function startLogin() {
    await login.start({ openBrowser: false });
    return status();
  }

  async function cancelLogin() {
    await login.cancel();
    return status();
  }

  async function logout() {
    await login.logout();
    return status();
  }

  async function homes() {
    const raw = await service.call("list_homes", {});
    const list = (Array.isArray(raw?.homes) ? raw.homes : []).map(sanitizeHome);
    return { homes: list, total: countOr(raw?.total, list.length) };
  }

  async function devices(args = {}) {
    const params = {};
    const home = optionalHome(args);
    if (home !== undefined) params.home = home;
    if (typeof args.room === "string" && args.room.trim()) params.room = args.room.trim();
    if (typeof args.query === "string" && args.query.trim()) params.query = args.query.trim();
    if (typeof args.online_only === "boolean") params.online_only = args.online_only;
    if (args.limit !== undefined) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 300) throw invalid("limit 必须是 1–300 的整数。");
      params.limit = args.limit;
    } else {
      params.limit = 300;
    }
    const raw = await service.call("list_devices", params);
    const list = (Array.isArray(raw?.devices) ? raw.devices : []).map(sanitizeDevice);
    return {
      devices: list,
      total: countOr(raw?.total, list.length),
      returned: countOr(raw?.returned, list.length),
      truncated: raw?.truncated === true || (countOr(raw?.total, list.length) > list.length && raw?.truncated !== false),
      ...(typeof raw?.hint === "string" && raw.hint ? { hint: raw.hint } : {}),
    };
  }

  async function scenes(args = {}) {
    const raw = await service.call("list_scenes", withHome({}, args));
    const list = (Array.isArray(raw?.scenes) ? raw.scenes : []).map((scene) => ({
      scene_id: stringOr(scene?.scene_id),
      name: stringOr(scene?.name, "未命名场景") || "未命名场景",
      home_id: stringOr(scene?.home_id),
      home_name: stringOr(scene?.home_name),
      ...(scene?.enabled === false ? { enabled: false } : {}),
    }));
    return {
      scenes: list,
      total: countOr(raw?.total, list.length),
      ...(Array.isArray(raw?.warnings) ? { warnings: raw.warnings.map((warning) => ({
        home_id: stringOr(warning?.home_id), home_name: stringOr(warning?.home_name), message: stringOr(warning?.message),
      })) } : {}),
      ...(typeof raw?.hint === "string" && raw.hint ? { hint: raw.hint } : {}),
    };
  }

  async function device(args = {}) {
    const selector = withHome({ device: requiredString(args, "device", "device") }, args);
    const [specOutcome, stateOutcome] = await Promise.allSettled([
      service.call("get_device_spec", selector),
      service.call("get_device_state", selector),
    ]);
    if (specOutcome.status === "rejected") throw specOutcome.reason;
    const specRaw = specOutcome.value || {};
    const spec = {
      device: sanitizeDevice(specRaw.device),
      spec_name: stringOr(specRaw.spec_name),
      spec_type: stringOr(specRaw.spec_type),
      properties: (Array.isArray(specRaw.properties) ? specRaw.properties : []).map(sanitizeProperty).filter((property) => property.name),
      actions: sanitizeActions(specRaw.actions).filter((action) => action.name),
    };
    if (stateOutcome.status === "rejected") {
      return { spec, state: null, stateError: safeUiError(stateOutcome.reason) };
    }
    const stateRaw = stateOutcome.value || {};
    return {
      spec,
      state: {
        device: sanitizeDevice(stateRaw.device),
        results: sanitizeStateResults(Array.isArray(stateRaw.results) ? stateRaw.results : []),
        count: countOr(stateRaw.count, Array.isArray(stateRaw.results) ? stateRaw.results.length : 0),
      },
    };
  }

  async function control(args = {}) {
    const device = requiredString(args, "device", "device");
    const property = requiredString(args, "property", "property");
    if (!Object.prototype.hasOwnProperty.call(args, "value")) throw invalid("缺少 value。");
    const value = args.value;
    if (!(typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.length <= 4096))) {
      throw invalid("value 必须是布尔值、有限数值或字符串。");
    }
    const input = withHome({ device, property, value }, args);
    const result = await service.call("set_device_state", input, { timeoutMs: WRITE_TIMEOUT_MS });
    return writeOutcome(result, input, "control");
  }

  async function action(args = {}) {
    const device = requiredString(args, "device", "device");
    const actionName = requiredString(args, "action", "action");
    let suppliedArgs;
    if (args.args !== undefined && args.args !== null) {
      if (!Array.isArray(args.args)) throw invalid("args 必须是动作参数数组。");
      suppliedArgs = args.args;
    }
    const base = { device, action: actionName, ...(suppliedArgs !== undefined ? { args: suppliedArgs } : {}) };
    const input = withHome(base, args);
    const result = await service.call("run_action", input, { timeoutMs: WRITE_TIMEOUT_MS });
    const out = {
      device: sanitizeDeviceRef(result?.device, device),
      action: stringOr(result?.action, actionName),
      confirmed: result?.confirmed === true,
    };
    if (Array.isArray(result?.args)) out.args = result.args;
    else if (suppliedArgs !== undefined) out.args = suppliedArgs;
    if (result?.code !== undefined) out.code = result.code;
    if (typeof result?.warning === "string" && result.warning) out.warning = result.warning;
    return out;
  }

  async function runScene(args = {}) {
    const scene = requiredString(args, "scene", "scene");
    const input = withHome({ scene }, args);
    const result = await service.call("run_scene", input, { timeoutMs: WRITE_TIMEOUT_MS });
    const sceneInfo = result?.scene && typeof result.scene === "object" ? {
      scene_id: stringOr(result.scene.scene_id),
      name: stringOr(result.scene.name, "场景") || "场景",
      home_id: stringOr(result.scene.home_id),
      home_name: stringOr(result.scene.home_name),
    } : { scene_id: scene, name: "场景", home_id: "", home_name: "" };
    return { scene: sceneInfo, executed: result?.executed === true, confirmed: result?.confirmed === true };
  }

  return { status, startLogin, cancelLogin, logout, homes, devices, scenes, device, control, action, runScene };
}
