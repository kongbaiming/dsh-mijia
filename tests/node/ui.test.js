import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  React, loadClientBundle, mountPlugin, mount, installApi, ok, fail, settle, waitFor,
  text, findButton, click, input, press,
} from "./helpers/ui-harness.mjs";

const NEEDS_LOGIN = Object.freeze({
  state: "needs_login", authenticated: false, login_required: true,
  message: "请先连接米家账号。",
});
const CONNECTED = Object.freeze({
  state: "connected", authenticated: true, login_required: false,
  message: "米家账号已连接。",
});
const PENDING = Object.freeze({
  state: "pending", authenticated: false, login_required: true,
  message: "请使用米家 App 扫描二维码并确认。", qrVersion: "qr-1", expiresAt: Date.now() + 60000,
});

const HOMES = [
  { id: "h1", name: "我的家", room_count: 2, device_count: 2, rooms: [{ name: "客厅" }, { name: "卧室" }] },
  { id: "h2", name: "工作室", room_count: 1, device_count: 1, rooms: [] },
];
const DEVICES = [
  {
    did: "d1", name: "客厅吸顶灯", model: "yeelink.light.ceiling", spec_type: "urn:miot-spec-v2:device:light:0000A001:ceiling",
    home_id: "h1", home_name: "我的家", room_name: "客厅", online: true, shared: false,
  },
  {
    did: "d2", name: "卧室温度计", model: "miaomiaoce.sensor_ht", spec_type: "urn:miot-spec-v2:device:temperature-humidity-sensor:0000A00A:sensor",
    home_id: "h1", home_name: "我的家", room_name: "卧室", online: false, shared: true,
  },
  {
    did: "d3", name: "工作室台灯", model: "yeelink.light.lamp", spec_type: "urn:miot-spec-v2:device:light:0000A001:lamp",
    home_id: "h2", home_name: "工作室", room_name: "工作区", online: true, shared: false,
  },
];
const SCENES = [
  { scene_id: "s1", name: "回家模式", home_id: "h1", home_name: "我的家" },
  { scene_id: "s2", name: "睡觉模式", home_id: "h1", home_name: "我的家", enabled: false },
  { scene_id: "s3", name: "工作室专注", home_id: "h2", home_name: "工作室" },
];

function makeDetail() {
  return {
    spec: {
      device: "d1", spec_name: "米家吸顶灯", spec_type: "urn:miot-spec-v2:device:light",
      properties: [
        // mijiaAPI exposes normalized spec types (int/uint/float/bool/string) and "rw"-style access.
        { name: "on", description: "开关", type: "bool", access: "rw", values: [] },
        { name: "brightness", description: "亮度", type: "uint", access: "rw", range: [1, 100, 1], values: [] },
        { name: "mode", description: "模式", type: "uint", access: "rw", values: [{ value: 1, description: "日光" }, { value: 2, description: "月光" }] },
        { name: "color_temperature", description: "色温", type: "uint", access: "r", unit: "kelvin", range: [2700, 6500], values: [] },
        { name: "fault", description: "告警", type: "uint", access: "r", values: [] },
      ],
      actions: [
        { name: "toggle", description: "切换灯光", in: [] },
        { name: "set_brightness", description: "设置亮度", in: ["brightness"] },
      ],
    },
    state: {
      device: "d1",
      results: [
        { property: "on", ok: true, value: true },
        { property: "brightness", ok: true, value: 60 },
        { property: "mode", ok: true, value: 1 },
        { property: "color_temperature", ok: true, value: 4000 },
        { property: "fault", ok: false, code: -4001, message: "设备暂未回报" },
      ],
    },
  };
}

/** Backend fixtures with faithful GET/POST handling and an in-memory device. */
function connectedBackend(overrides = {}) {
  const db = {
    status: CONNECTED, homes: HOMES, devices: DEVICES, scenes: SCENES,
    detail: makeDetail(), ...overrides,
  };
  const handler = async (call) => {
    if (call.pathname === "/dsh-mijia/api/qr") {
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } });
    }
    if (call.pathname !== "/dsh-mijia/api") return fail({ code: "NOT_FOUND", message: "not found" }, 404);
    if (call.method === "GET") {
      switch (call.op) {
        case "status": return ok(typeof db.status === "function" ? db.status(call) : db.status);
        case "homes": return ok({ homes: db.homes, total: db.homes.length });
        case "devices": {
          const list = typeof db.devices === "function" ? db.devices(call) : db.devices;
          const filtered = call.params.home ? list.filter((d) => d.home_id === call.params.home) : list;
          return ok({ devices: filtered, total: filtered.length, returned: filtered.length, truncated: false });
        }
        case "scenes": {
          const list = typeof db.scenes === "function" ? db.scenes(call) : db.scenes;
          return ok({ scenes: call.params.home ? list.filter((s) => s.home_id === call.params.home) : list, warnings: [] });
        }
        case "device": {
          if (typeof db.detail === "function") return ok(db.detail(call));
          return ok(db.detail);
        }
        default: return fail({ code: "BAD_OP", message: `unknown op ${call.op}` });
      }
    }
    if (call.method === "POST") {
      if (typeof db.write === "function") {
        const replacement = await db.write(call);
        if (replacement !== undefined) return replacement;
      }
      switch (call.op) {
        case "device.control": {
          const result = db.detail.state.results.find((item) => item.property === call.body.property);
          if (result) { result.value = call.body.value; result.ok = true; }
          return ok({ device: call.body.device, property: call.body.property, value: call.body.value, confirmed: true });
        }
        case "device.action":
          return ok({ device: call.body.device, action: call.body.action, ...(call.body.args ? { args: call.body.args } : {}), confirmed: true });
        case "scene.run": {
          const scene = db.scenes.find((item) => item.scene_id === call.body.scene);
          return ok({ scene: { scene_id: scene.scene_id, name: scene.name, home_id: scene.home_id, home_name: scene.home_name }, executed: true, confirmed: true });
        }
        default: return fail({ code: "BAD_OP", message: `unknown op ${call.op}` });
      }
    }
    return fail({ code: "BAD_METHOD", message: "method not allowed" }, 405);
  };
  return { db, handler };
}

async function renderMijia() {
  const mounted = mountPlugin();
  const main = mounted.registrations.get("main");
  assert.ok(main, "main slot must be registered");
  const ui = await mount(main.component);
  return {
    ...ui,
    async dispose() {
      await ui.unmount();
      for (const cleanup of [mounted.dispose]) cleanup();
    },
  };
}

test("client bundle registers the main page and sidebar entry, injects scoped style, and cleans up", async () => {
  const client = loadClientBundle();
  assert.equal(client.name, "dsh-mijia/client");
  assert.deepEqual([...client.inject], ["slots"]);
  assert.equal(typeof client.apply, "function");

  const mounted = mountPlugin();
  assert.deepEqual(mounted.injected, ["main", "sidebar.panellist"]);
  const main = mounted.registrations.get("main");
  const sidebar = mounted.registrations.get("sidebar.panellist");
  assert.equal(main.meta.key, "dsh-mijia");
  assert.equal(sidebar.meta.id, "dsh-mijia");
  assert.equal(sidebar.meta.order, 16);
  assert.equal(sidebar.meta.label(), "米家");
  assert.equal(typeof main.component, "function");
  assert.equal(typeof sidebar.component, "function");

  const style = document.getElementById("dsh-mijia-ui-style");
  assert.ok(style, "injected global style exists");
  assert.match(style.textContent, /\.mijia-panel\b/);
  assert.ok(style.textContent.length > 10000);
  const glyph = await mount(sidebar.component);
  assert.ok(glyph.container.querySelector("svg"), "sidebar glyph renders an SVG");
  await glyph.unmount();

  mounted.dispose();
  assert.equal(mounted.registrations.size, 0, "slot registrations are disposed");
  assert.equal(document.getElementById("dsh-mijia-ui-style"), null, "global style is removed");
});

test("unauthenticated start page shows the login flow, POSTs login.start, renders the QR through the authenticated route, and cancels with login.cancel", async () => {
  const state = { status: NEEDS_LOGIN };
  const calls = installApi(async (call) => {
    if (call.op === "status") return ok(state.status);
    if (call.op === "login.start") {
      state.status = { ...PENDING, qrVersion: "qr-first", expiresAt: Date.now() + 60000 };
      return ok(state.status);
    }
    if (call.op === "login.cancel") {
      state.status = { ...NEEDS_LOGIN, state: "cancelled", message: "已取消本次登录。" };
      return ok(state.status);
    }
    throw new Error(`unexpected API call ${call.method} ${call.op}`);
  });
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /你的米家.*就在这里/));
    assert.match(text(ui.container), /直接控制/);
    assert.match(text(ui.container), /本地凭据/);
    assert.match(text(ui.container), /生成登录二维码/);
    assert.doesNotMatch(text(ui.container), /已连接/);
    assert.equal(ui.container.querySelector('[aria-label="退出米家登录"]'), null);
    assert.ok(calls.some((c) => c.method === "GET" && c.op === "status"));
    assert.equal(calls.some((c) => c.method === "POST"), false, "opening the panel never starts login by itself");

    await click(findButton(ui.container, "生成登录二维码"));
    await waitFor(() => assert.match(text(ui.container), /扫一扫，连接米家/));
    const start = calls.find((c) => c.op === "login.start");
    assert.equal(start.method, "POST");
    assert.equal(start.pathname, "/dsh-mijia/api");
    assert.deepEqual(start.body, { op: "login.start" });
    const qr = ui.container.querySelector('img[alt="米家登录二维码"]');
    assert.ok(qr, "QR image is rendered inside the panel");
    assert.equal(qr.getAttribute("src"), "/dsh-mijia/api/qr?version=qr-first");
    assert.match(text(ui.container), /取消登录/);
    assert.match(text(ui.container), /约 \d+ 秒后自动刷新/);

    await click(findButton(ui.container, "取消登录"));
    await waitFor(() => assert.equal(findButton(ui.container, "生成登录二维码").disabled, false));
    const cancel = calls.find((c) => c.op === "login.cancel");
    assert.equal(cancel.method, "POST");
    assert.deepEqual(cancel.body, { op: "login.cancel" });
    assert.match(text(ui.container), /已取消本次登录/);
    assert.equal(ui.container.querySelector('img[alt="米家登录二维码"]'), null);
  } finally {
    await ui.dispose();
  }
});

test("pending QR status is polled with GET; a confirmed login transitions to the connected workspace", async () => {
  const state = { status: PENDING };
  let statusPolls = 0;
  const calls = installApi(async (call) => {
    if (call.op === "status") {
      statusPolls += 1;
      return ok(state.status);
    }
    if (call.op === "homes") return ok({ homes: HOMES, total: HOMES.length });
    if (call.op === "devices") return ok({ devices: DEVICES, total: DEVICES.length, returned: DEVICES.length, truncated: false });
    if (call.op === "scenes") return ok({ scenes: SCENES, warnings: [] });
    throw new Error(`unexpected API call ${call.method} ${call.op}`);
  });
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /扫一扫，连接米家/));
    assert.ok(ui.container.querySelector('img[alt="米家登录二维码"]'));
    assert.equal(calls.filter((c) => c.op === "status").length, 1);
    state.status = CONNECTED;
    await waitFor(() => assert.match(text(ui.container), /客厅吸顶灯/), { timeout: 3200, label: "authenticated workspace after polling" });
    const statusCalls = calls.filter((c) => c.op === "status");
    assert.ok(statusCalls.length >= 2);
    assert.ok(statusCalls.every((c) => c.method === "GET" && !c.body));
    assert.match(text(ui.container), /已连接/);
    assert.ok(ui.container.querySelector('[aria-label="退出米家登录"]'));
  } finally {
    await ui.dispose();
  }
});

test("workspace loads over GET, filters devices locally and by home, and keeps room filters in sync", async () => {
  const backend = connectedBackend();
  const calls = installApi(backend.handler);
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /客厅吸顶灯/));
    assert.match(text(ui.container), /卧室温度计/);
    assert.match(text(ui.container), /工作室台灯/);
    assert.match(text(ui.container), /我的家/);
    assert.match(text(ui.container), /工作室/);
    const reads = calls.filter((c) => c.pathname === "/dsh-mijia/api");
    assert.deepEqual([...new Set(reads.map((c) => c.op))].sort(), ["devices", "homes", "scenes", "status"]);
    assert.ok(reads.every((c) => c.method === "GET" && c.body === undefined));
    const devicesRead = reads.find((c) => c.op === "devices");
    assert.equal(devicesRead.params.limit, "300");
    assert.equal(devicesRead.params.home, undefined);

    const search = ui.container.querySelector('input[aria-label="搜索设备"]');
    assert.ok(search);
    await input(search, "温度");
    assert.match(text(ui.container), /卧室温度计/);
    assert.doesNotMatch(text(ui.container), /客厅吸顶灯/);
    await input(search, "yeelink");
    assert.match(text(ui.container), /客厅吸顶灯/);
    assert.match(text(ui.container), /工作室台灯/);
    assert.doesNotMatch(text(ui.container), /卧室温度计/);
    await input(search, "nothing-matches-this");
    assert.match(text(ui.container), /没有找到匹配的设备/);
    await click(findButton(ui.container, "清除筛选"));
    assert.match(text(ui.container), /卧室温度计/);

    const online = ui.container.querySelector(".mijia-filter-online");
    await click(online);
    assert.equal(ui.container.querySelector(".mijia-filter-online").getAttribute("aria-pressed"), "true");
    assert.doesNotMatch(text(ui.container), /卧室温度计/);
    assert.match(text(ui.container), /客厅吸顶灯/);
    await click(ui.container.querySelector(".mijia-filter-online"));

    // Room chips fall back to device room names when no home is selected.
    const rooms = [...ui.container.querySelectorAll(".mijia-room-chip")].map((b) => text(b));
    assert.ok(rooms.includes("全部房间") && rooms.includes("客厅") && rooms.includes("卧室"));
    await click([...ui.container.querySelectorAll(".mijia-room-chip")].find((b) => text(b) === "客厅"));
    assert.match(text(ui.container), /客厅吸顶灯/);
    assert.doesNotMatch(text(ui.container), /卧室温度计/);

    const homeSelect = ui.container.querySelector(".mijia-home-select select");
    assert.ok(homeSelect, "home selector is present");
    await input(homeSelect, "h2");
    await waitFor(() => {
      const lastDevices = calls.filter((c) => c.op === "devices").at(-1);
      assert.equal(lastDevices.params.home, "h2");
      assert.match(text(ui.container), /工作室台灯/);
    });
    assert.doesNotMatch(text(ui.container), /客厅吸顶灯/);
    assert.equal(calls.some((c) => c.method === "POST"), false, "filters and navigation are read-only");
    const lastScenes = calls.filter((c) => c.op === "scenes").at(-1);
    assert.equal(lastScenes.params.home, "h2");
    assert.ok(ui.container.querySelector(".mijia-room-chip"), "rooms are derived from the selected home's devices");
  } finally {
    await ui.dispose();
  }
});

test("device drawer shows live state and spec, validates input, writes properties with POST, confirms refresh, and handles action args", async () => {
  const backend = connectedBackend();
  const calls = installApi(backend.handler);
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /客厅吸顶灯/));
    await click(ui.container.querySelector('[aria-label^="打开 客厅吸顶灯"]'));
    await waitFor(() => assert.match(text(ui.container), /设备控制/));
    const detailCall = calls.find((c) => c.op === "device");
    assert.ok(detailCall);
    assert.equal(detailCall.method, "GET");
    assert.equal(detailCall.params.device, "d1");
    assert.equal(detailCall.params.home, "h1");

    await waitFor(() => assert.match(text(ui.container), /按设备规格写入/));
    assert.match(text(ui.container), /米家吸顶灯|客厅吸顶灯/);
    assert.match(text(ui.container), /色温/);
    // The failed property read is reported separately instead of inventing a value.
    assert.match(text(ui.container), /暂无可用读数/);
    const toggle = ui.container.querySelector('button[role="switch"][aria-label="开关"]');
    assert.ok(toggle);
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    assert.match(text(ui.container), /已开启/);

    await click(toggle);
    await waitFor(() => {
      const control = calls.find((c) => c.op === "device.control");
      assert.ok(control);
      assert.equal(control.method, "POST");
      assert.deepEqual(control.body, { op: "device.control", device: "d1", home: "h1", property: "on", value: false });
      assert.equal(ui.container.querySelector('button[role="switch"][aria-label="开关"]').getAttribute("aria-checked"), "false");
      assert.match(text(ui.container), /已应用，并读取了设备最新状态。/);
    });
    assert.ok(calls.filter((c) => c.op === "device").length >= 2, "live state is reloaded after a write");
    assert.ok(calls.filter((c) => c.op === "devices").length >= 2, "device list refresh is requested after a write");

    const brightness = ui.container.querySelector('input[type="number"][aria-label="亮度，新数值"]');
    assert.ok(brightness, `number inputs: ${[...ui.container.querySelectorAll("input")].map((el) => `${el.type}:${el.getAttribute("aria-label")}`).join(" | ")}; drawer=${text(ui.container.querySelector(".mijia-drawer") || ui.container).slice(0, 500)}`);
    assert.equal(brightness.value, "60");
    await input(brightness, "101");
    await click(brightness.closest("form").querySelector('button[type="submit"]'));
    assert.match(text(ui.container), /数值需要在 1 到 100 之间。/);
    assert.equal(calls.filter((c) => c.op === "device.control").length, 1, "invalid range must not POST");

    await input(ui.container.querySelector('input[aria-label="亮度，新数值"]'), "75");
    const brightnessForm = ui.container.querySelector('input[aria-label="亮度，新数值"]').closest("form");
    await click(brightnessForm.querySelector('button[type="submit"]'));
    await waitFor(() => assert.equal(calls.filter((c) => c.op === "device.control").at(-1).body.value, 75));
    assert.match(text(ui.container), /已应用，并读取了设备最新状态。/);

    const mode = ui.container.querySelector('select[aria-label="模式，选择新值"]');
    assert.ok(mode);
    await input(mode, "1");
    const modeForm = ui.container.querySelector('select[aria-label="模式，选择新值"]').closest("form");
    await click(modeForm.querySelector('button[type="submit"]'));
    await waitFor(() => assert.equal(calls.filter((c) => c.op === "device.control").at(-1).body.value, 2));
    assert.equal(calls.filter((c) => c.op === "device.control").at(-1).body.property, "mode");

    const argsToggle = ui.container.querySelector('[aria-label="设置亮度：填写参数（可选）"]');
    assert.ok(argsToggle);
    assert.equal(argsToggle.getAttribute("aria-expanded"), "false");
    await click(argsToggle);
    assert.equal(ui.container.querySelector('[aria-label="设置亮度：填写参数（可选）"]').getAttribute("aria-expanded"), "true");
    const argsInput = ui.container.querySelector('input[aria-label="设置亮度的参数 JSON 数组"]');
    assert.ok(argsInput);
    await input(argsInput, "not-json");
    await click(findButton(ui.container, "带参数执行"));
    assert.match(text(ui.container), /参数必须是有效的 JSON 数组/);
    assert.equal(calls.some((c) => c.op === "device.action"), false);

    // An action acknowledged without a confirmed effect is surfaced as unconfirmed, not as success.
    backend.db.write = async (call) => call.op === "device.action" ? ok({
      device: "d1", action: "set_brightness", args: [80], confirmed: false, warning: "动作已发送，等待设备回报。",
    }) : undefined;
    const argsInput2 = ui.container.querySelector('input[aria-label="设置亮度的参数 JSON 数组"]');
    await input(argsInput2, "[80]");
    await click(findButton(ui.container, "带参数执行"));
    await waitFor(() => assert.match(text(ui.container), /动作已发送，等待设备回报。/));
    const action = calls.find((c) => c.op === "device.action");
    assert.ok(action);
    assert.equal(action.method, "POST");
    assert.deepEqual(action.body, { op: "device.action", device: "d1", home: "h1", action: "set_brightness", args: [80] });
  } finally {
    await ui.dispose();
  }
});

test("scene execution uses POST scene.run, reports confirmation, and disables scenes marked as stopped", async () => {
  const backend = connectedBackend();
  const calls = installApi(backend.handler);
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /客厅吸顶灯/));
    const scenesTab = ui.container.querySelector('button[role="tab"]#mijia-scenes-tab');
    assert.ok(scenesTab);
    await click(scenesTab);
    await waitFor(() => assert.match(text(ui.container), /回家模式/));
    assert.match(text(ui.container), /睡觉模式/);
    assert.match(text(ui.container), /工作室专注/);
    const disabled = ui.container.querySelector('[aria-label="睡觉模式，已停用"]');
    assert.ok(disabled);
    assert.equal(disabled.disabled, true);

    await click(ui.container.querySelector('[aria-label="执行场景 回家模式"]'));
    await waitFor(() => assert.match(text(ui.container), /已执行「回家模式」，米家已确认。/));
    const scene = calls.find((c) => c.op === "scene.run");
    assert.ok(scene);
    assert.equal(scene.method, "POST");
    assert.deepEqual(scene.body, { op: "scene.run", scene: "s1", home: "h1" });
    const countDevicesAfter = calls.filter((c) => c.op === "devices").length;
    await waitFor(() => assert.ok(calls.filter((c) => c.op === "devices").length >= countDevicesAfter));
    assert.equal(calls.some((c) => c.method === "POST" && c.op !== "scene.run"), false);
    assert.match(text(ui.container), /执行会立即作用于真实设备|执行”会立即作用于真实设备/);
  } finally {
    await ui.dispose();
  }
});

test("logout asks for confirmation, calls login.logout by POST, and returns to the login page; a failed logout stays open", async () => {
  const backend = connectedBackend();
  const calls = installApi(backend.handler);
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /客厅吸顶灯/));
    const logout = ui.container.querySelector('[aria-label="退出米家登录"]');
    assert.ok(logout);
    await click(logout);
    await waitFor(() => assert.ok(ui.container.querySelector('[role="alertdialog"]')));

    backend.db.write = async (call) => {
      if (call.op === "login.logout") return fail({ code: "BRIDGE_ERROR", message: "米家暂时没有响应，请稍后重试。" });
      return undefined;
    };
    await click(findButton(ui.container.querySelector('[role="alertdialog"]'), "退出登录"));
    await waitFor(() => assert.match(text(ui.container), /米家暂时没有响应，请稍后重试。/));
    assert.ok(ui.container.querySelector('[role="alertdialog"]'), "dialog remains open after failure");
    assert.equal(calls.find((c) => c.op === "login.logout").method, "POST");
    assert.match(text(ui.container), /已连接/);

    backend.db.write = async (call) => {
      if (call.op === "login.logout") return ok({ ...NEEDS_LOGIN, message: "已退出米家登录。" });
      return undefined;
    };
    await click(findButton(ui.container.querySelector('[role="alertdialog"]'), "退出登录"));
    await waitFor(() => assert.match(text(ui.container), /你的米家/));
    assert.equal(ui.container.querySelector('[role="alertdialog"]'), null);
    assert.equal(calls.filter((c) => c.op === "login.logout").length, 2);
    assert.equal(calls.filter((c) => c.op === "login.logout").every((c) => c.method === "POST"), true);
    assert.doesNotMatch(text(ui.container), /已连接/);
  } finally {
    await ui.dispose();
  }
});

test("initial auth failure shows a retryable error instead of a blank panel; retry recovers", async () => {
  let attempts = 0;
  installApi(async (call) => {
    if (call.op !== "status") throw new Error(`unexpected API call ${call.op}`);
    attempts += 1;
    if (attempts === 1) return fail({ code: "DSH_AUTH_REQUIRED", message: "浏览器会话尚未授权。" }, 401);
    return ok(NEEDS_LOGIN);
  });
  const ui = await renderMijia();
  try {
    await waitFor(() => assert.match(text(ui.container), /暂时无法打开米家/));
    assert.match(text(ui.container), /重新加载/);
    assert.ok(ui.container.querySelector('.mijia-header .mijia-brand'));
    await click(findButton(ui.container, "重新加载"));
    await waitFor(() => assert.match(text(ui.container), /生成登录二维码/));
    assert.equal(attempts, 2);
  } finally {
    await ui.dispose();
  }
});
