import { existsSync, mkdirSync, appendFileSync, statSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient, BridgeError } from "./bridge-client.js";
import { MijiaService } from "./mijia-service.js";
import { LoginCoordinator } from "./login-coordinator.js";
import { QrPageServer } from "./qr-page.js";
import { createMijiaOperations, errorText } from "./operations.js";
import { registerMijiaHttp } from "./http-api.js";

export const name = "dsh-mijia";
export const inject = ["tools", "systemPrompt"];

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.length > 0 ? process.env.DSH_HOME : join(homedir(), ".dsh");
const LOG_DIR = join(DSH_HOME, "mijia", "logs");
const LOG_FILE = join(LOG_DIR, "bridge.log");

function log(message) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    try {
      if (statSync(LOG_FILE).size > 1_000_000) renameSync(LOG_FILE, `${LOG_FILE}.old`);
    } catch { /* no existing log */ }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`, "utf8");
  } catch { /* logging must never break a device call */ }
}

function defaultPython() {
  if (process.env.DSH_MIJIA_PYTHON) return process.env.DSH_MIJIA_PYTHON;
  return join(DSH_HOME, "mijia", "runtime", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]));
}

const homeParam = {
  type: "string",
  description: "可选：家庭名称或家庭 ID；共享设备请传 'shared'。家庭重名时用 ID。",
};

function withHome(args, extra = {}) {
  const out = { ...extra };
  if (typeof args.home === "string" && args.home.trim() !== "") out.home = args.home;
  return out;
}

function jsonScalar(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

function renderStatus(args, v) {
  const lines = [`米家状态：${v.message || v.state}`];
  if (v.state === "connected") lines.push("已连接，可以查询或控制设备。");
  else if (v.state === "pending") {
    lines.push("扫码登录进行中；请用户在浏览器打开的本地二维码页面用米家 App 扫描并确认。");
    if (v.page_url) lines.push(v.page_url);
    if (v.browser_opened === false) lines.push("未能自动打开浏览器，请让用户手动打开上面的本地页面。");
    lines.push("之后可用 mijia_login action=wait 等待结果，或 action=cancel 取消。");
  } else if (v.detail) lines.push(`详情：${v.detail}`);
  if (["not_configured", "needs_login"].includes(v.state)) lines.push("下一步：调用 mijia_login action=start 发起扫码登录。");
  return [{ type: "text", text: lines.join("\n") }];
}

function renderLogin(args, v) {
  const lines = [];
  if (v.state === "pending") {
    lines.push("米家扫码登录进行中。");
    lines.push(v.message || "请用米家 App 扫描二维码并确认。");
    if (v.page_url) lines.push(`本地二维码页面：${v.page_url}`);
    lines.push(v.browser_opened ? "已在默认浏览器打开二维码页面，请让用户扫描并确认。" : "未能自动打开浏览器，请让用户手动打开上面的本地二维码页面。");
    lines.push("页面会在二维码过期前自动刷新。登录完成后会自动保存凭据；可用 mijia_login action=wait 等待。");
  } else if (v.state === "connected") {
    lines.push(v.message || "已连接米家账号。");
    lines.push("凭据仅保存在 DSH 凭据库中，不要在回复或日志中要求用户粘贴 token。");
  } else if (v.state === "retrying") {
    lines.push(v.message || "米家登录服务暂时不可用，正在自动重试。");
    if (v.page_url) lines.push(`二维码页面保持打开即可：${v.page_url}`);
  } else {
    lines.push(v.message || "米家登录状态已更新。");
    if (v.state === "cancelled") lines.push("当前没有进行中的扫码登录。");
  }
  if (v.detail) lines.push(`详情：${v.detail}`);
  return [{ type: "text", text: lines.join("\n") }];
}

function renderHomes(args, v) {
  const lines = [`米家家庭（${v.total} 个）：`];
  for (const h of v.homes || []) {
    lines.push(`- ${h.name}（ID: ${h.id}）· ${h.room_count} 个房间 · ${h.device_count} 台设备`);
    if (Array.isArray(h.rooms) && h.rooms.length > 0) lines.push(`  房间：${h.rooms.map((r) => `${r.name}(${r.device_count})`).join("、")}`);
  }
  if (!v.homes?.length) lines.push("（没有可用家庭；共享设备可用 home='shared' 查询。）");
  return [{ type: "text", text: lines.join("\n") }];
}

function renderDevices(args, v) {
  const lines = [`找到 ${v.total} 台设备，返回 ${v.returned} 台。`];
  for (const d of v.devices || []) {
    const where = d.shared ? "共享设备" : [d.home_name, d.room_name].filter(Boolean).join(" / ");
    const online = d.online === true ? "在线" : d.online === false ? "离线" : "在线状态未知";
    lines.push(`- ${d.name} | did=${d.did} | ${online} | ${where}${d.model ? ` | 型号 ${d.model}` : ""}`);
  }
  if (v.truncated) lines.push("结果已截断；可用 home/room/query 缩小范围，或提高 limit。");
  if (v.hint) lines.push(v.hint);
  return [{ type: "text", text: lines.join("\n") }];
}

function renderSpec(args, v) {
  const d = v.device;
  const lines = [`设备「${d.name}」did=${d.did}${v.spec_name ? ` · ${v.spec_name}` : ""}`];
  lines.push(`属性（${v.properties?.length || 0}）：`);
  for (const p of v.properties || []) {
    const access = p.access === "rw" ? "可读写" : p.access === "w" ? "只写" : "只读";
    let detail = `  - ${p.name}（${p.description || "无描述"}）| 类型 ${p.type} | ${access}`;
    if (Array.isArray(p.range) && p.range.length >= 2) detail += ` | 范围 ${p.range[0]}–${p.range[1]}${p.range[2] !== undefined ? `，步长 ${p.range[2]}` : ""}`;
    if (Array.isArray(p.values) && p.values.length > 0) detail += ` | 可选值：${p.values.map((x) => `${jsonScalar(x.value)}${x.description ? `=${x.description}` : ""}`).join("、")}`;
    lines.push(detail);
  }
  lines.push(`动作（${v.actions?.length || 0}）：`);
  if (!v.actions?.length) lines.push("  （无）");
  for (const a of v.actions || []) lines.push(`  - ${a.name}（${a.description || "无描述"}）| 可传参数数组 args`);
  lines.push("读写设备时优先传 did；写属性前确认类型、范围和枚举；动作参数按设备规范传入数组。");
  return [{ type: "text", text: lines.join("\n") }];
}

function renderState(args, v) {
  const d = v.device;
  const lines = [`设备「${d.name}」did=${d.did} 当前状态：`];
  const items = Array.isArray(v.results) ? v.results : Array.isArray(v.properties) ? v.properties : [];
  for (const item of items) {
    if (item.ok) {
      lines.push(`- ${item.property} = ${jsonScalar(item.value)}${item.updated ? `（更新于 ${item.updated}）` : ""}`);
    } else {
      lines.push(`- ${item.property}：读取失败${item.code ? `（${item.code}）` : ""} ${item.message || ""}`.trim());
    }
  }
  if (!items.length) lines.push("（没有可读取的属性）");
  return [{ type: "text", text: lines.join("\n") }];
}

function renderControl(args, v) {
  const d = v.device;
  const lines = [];
  if (v.confirmed) lines.push(`已确认：设备「${d.name}」的 ${v.property} = ${jsonScalar(v.value)}。`);
  else {
    lines.push(`米家已接收命令但未确认：设备「${d.name}」的 ${v.property} = ${jsonScalar(v.value)}。`);
    lines.push("这不等同于已生效；请稍后读取设备状态确认，并向用户说明尚未确认。");
  }
  if (v.warning) lines.push(`提示：${v.warning}`);
  if (v.code !== undefined) lines.push(`米家返回码：${v.code}`);
  return [{ type: "text", text: lines.join("\n") }];
}

function renderAction(args, v) {
  const d = v.device;
  const lines = [];
  if (v.confirmed) lines.push(`已确认：设备「${d.name}」执行了动作 ${v.action}${Array.isArray(v.args) && v.args.length ? `，参数 ${JSON.stringify(v.args)}` : ""}。`);
  else {
    lines.push(`米家已接收但不确认动作 ${v.action} 已执行：设备「${d.name}」。`);
    lines.push("不能报告为已生效；请稍后读取相关状态确认并向用户说明。");
  }
  if (v.warning) lines.push(`提示：${v.warning}`);
  if (v.code !== undefined) lines.push(`米家返回码：${v.code}`);
  return [{ type: "text", text: lines.join("\n") }];
}

function renderScenes(args, v) {
  const lines = [`找到 ${v.total} 个米家场景：`];
  for (const s of v.scenes || []) {
    lines.push(`- ${s.name} | scene_id=${s.scene_id} | 家庭 ${s.home_name}${s.enabled === false ? " | 已停用" : ""}`);
  }
  if (!v.scenes?.length) lines.push("（没有可用场景。）");
  for (const w of v.warnings || []) lines.push(`注意：家庭「${w.home_name}」加载场景失败：${w.message}`);
  if (v.hint) lines.push(v.hint);
  return [{ type: "text", text: lines.join("\n") }];
}

function renderScene(args, v) {
  return [{ type: "text", text: `已确认发起米家场景「${v.scene.name}」（scene_id=${v.scene.scene_id}，家庭 ${v.scene.home_name}）。` }];
}

/** A compact authoring wrapper for the host's tools.register contract. */
function makeTool({ name: toolName, description, parameters = {}, handler, render }) {
  return {
    name: toolName,
    description,
    parameters: { type: "object", properties: parameters },
    output: {
      schema: {},
      render(_args, value) { return render(_args, value); },
    },
    async execute(args, _exec) {
      try {
        return await handler(args && typeof args === "object" ? args : {});
      } catch (error) {
        throw new Error(errorText(error));
      }
    },
  };
}

const READ_ONLY = "只读操作，不改动设备。";
const WRITE_RULE = "仅在用户明确要求执行这一具体操作时调用；用户只是询问能力或泛泛授权时不要调用。";

const USAGE_PROMPT = `米家设备控制（dsh-mijia 插件）：
- 用户也可以从 DSH 左侧栏的「米家」面板直接查看设备、控制属性、执行动作和场景；面板内操作同样需要用户亲自点击确认。不要仅在文字里声称已完成面板操作。
- 用户要查看、控制或自动化米家设备时使用 mijia_* 工具。先 mijia_status；未登录或登录失效时用 mijia_login action=start 自动打开本地二维码页面，让用户用米家 App 扫描并确认；不要索要或回显密码、token、cookie 或二维码内容。页面自动刷新，可用 mijia_login action=wait 等结果。
- 设备用 mijia_list_devices 查找（重名时用 did 或 home 限定）；改属性或执行动作前可先用 mijia_get_device_spec 查看准确的属性名、类型、范围、枚举和动作；mijia_read_device 只读实时状态。不要凭空猜测设备能力或状态。
- 写入类工具 mijia_control_device、mijia_run_action、mijia_run_scene 只能在用户明确要求时调用。不要因为用户说“帮我做个插件/你可以控制米家”就操作实体设备。若目标或期望效果不明确，先问清楚。
- confirmed=false 只表示米家已接收但未确认，不能宣称成功，应如实说明并稍后读取状态确认。遇到离线、权限不足、范围限制或认证失效，报告真实错误并给出下一步，不编造成功。
- 登录凭据由插件存入 DSH 凭据库，绝不写入项目文件、命令、日志或对话。`;

export function apply(ctx) {
  const client = new BridgeClient({
    python: defaultPython(),
    script: join(PACKAGE_ROOT, "bridge", "mijia_bridge.py"),
    cwd: PACKAGE_ROOT,
    log,
  });
  const service = new MijiaService({
    client,
    credentials: () => (typeof ctx.get === "function" ? ctx.get("credentials") : undefined),
    authKey: "dsh-mijia/auth",
  });
  service.on("persistence_error", (error) => log(`credential persistence failed (${error?.name || "Error"})`));
  const login = new LoginCoordinator({ service, page: new QrPageServer({ log }) });
  const operations = createMijiaOperations({ service, login });
  registerMijiaHttp(ctx, { operations, login, log });

  const tools = [
    makeTool({
      name: "mijia_status",
      description: `查看米家登录/连接状态，不修改设备。${READ_ONLY}`,
      handler: async () => {
        const raw = await service.call("status", { wait_seconds: 0 });
        if (raw.state === "pending") {
          const snap = login.snapshot();
          return {
            state: "pending", authenticated: false, login_required: false,
            message: "扫码登录进行中，等待用户在手机上确认。",
            expires_in: snap.expires_in, ...(snap.page_url ? { page_url: snap.page_url, browser_opened: snap.browser_opened } : {}),
          };
        }
        return {
          state: raw.state, authenticated: raw.authenticated === true, login_required: raw.login_required === true,
          message: raw.message || "米家状态未知。", ...(raw.detail ? { detail: raw.detail } : {}),
        };
      },
      render: renderStatus,
    }),
    makeTool({
      name: "mijia_login",
      description: "管理米家账号登录。action=start：发起二维码登录并在默认浏览器打开仅本机可访问的自动刷新页面（推荐）；action=wait：等待扫码完成，最多 60 秒；action=cancel：取消正在进行的扫码，保留已有登录；action=logout：退出登录并删除 DSH 凭据库中的米家凭据。绝不返回 token、cookie 或二维码载荷。",
      parameters: {
        action: { type: "string", enum: ["start", "wait", "cancel", "logout"], description: "登录操作：start（默认）、wait、cancel 或 logout。" },
        timeout_seconds: { type: "integer", description: "仅 wait 使用，1–60 秒，默认 30。" },
      },
      handler: async (args) => {
        const action = args.action ?? "start";
        if (action === "start") return login.start();
        if (action === "wait") return login.waitFor(args.timeout_seconds ?? 30);
        if (action === "cancel") return login.cancel();
        if (action === "logout") return login.logout();
        throw new BridgeError("INVALID_ARGUMENT", "action 只能是 start、wait、cancel 或 logout。");
      },
      render: renderLogin,
    }),
    makeTool({
      name: "mijia_list_homes",
      description: `列出米家账号中的家庭及房间。${READ_ONLY}`,
      handler: async () => service.call("list_homes", {}),
      render: renderHomes,
    }),
    makeTool({
      name: "mijia_list_devices",
      description: `列出米家设备，可按家庭、房间、名称关键词、是否在线过滤。返回 did、名称、型号、位置、在线状态。${READ_ONLY}`,
      parameters: {
        home: homeParam,
        room: { type: "string", description: "可选：房间名称，例如 客厅。与 home 一起使用最精确。" },
        query: { type: "string", description: "可选：按设备名称或 did 模糊筛选的关键词。" },
        online_only: { type: "boolean", description: "可选：仅返回在线设备。" },
        limit: { type: "integer", description: "可选：最多返回多少台，1–300，默认 100。" },
      },
      handler: async (args) => service.call("list_devices", {
        ...withHome(args),
        ...(typeof args.room === "string" ? { room: args.room } : {}),
        ...(typeof args.query === "string" ? { query: args.query } : {}),
        ...(typeof args.online_only === "boolean" ? { online_only: args.online_only } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      }),
      render: renderDevices,
    }),
    makeTool({
      name: "mijia_get_device_spec",
      description: `读取一个米家设备的规格：可读/可写属性、数据类型、取值范围、枚举以及可执行动作。改属性或执行动作前先查。${READ_ONLY}`,
      parameters: { device: { type: "string", description: "设备名称或 did（推荐 did）。" }, home: homeParam },
      handler: async (args) => {
        if (typeof args.device !== "string" || !args.device.trim()) throw new BridgeError("INVALID_ARGUMENT", "device 必须是非空的设备名称或 did。");
        return service.call("get_device_spec", withHome(args, { device: args.device }));
      },
      render: renderSpec,
    }),
    makeTool({
      name: "mijia_read_device",
      description: `读取一个米家设备的实时属性状态；可读取全部可读属性，或只读取指定属性列表。${READ_ONLY}`,
      parameters: {
        device: { type: "string", description: "设备名称或 did（推荐 did）。" },
        properties: { type: "array", items: { type: "string" }, description: "可选：要读取的属性名列表，如 ['on','brightness']；省略则读取全部可读属性。" },
        home: homeParam,
      },
      handler: async (args) => {
        if (typeof args.device !== "string" || !args.device.trim()) throw new BridgeError("INVALID_ARGUMENT", "device 必须是非空的设备名称或 did。");
        return service.call("get_device_state", withHome(args, { device: args.device, ...(Array.isArray(args.properties) ? { properties: args.properties } : {}) }));
      },
      render: renderState,
    }),
    makeTool({
      name: "mijia_control_device",
      description: `${WRITE_RULE} 修改米家设备的一个属性，如开关、亮度、模式、温度。属性必须来自设备规格；插件会按规格校验类型、范围与枚举。返回是否已确认。`,
      parameters: {
        device: { type: "string", description: "设备名称或 did（推荐 did）。" },
        property: { type: "string", description: "要修改的属性名，例如 on、brightness、target-temperature。" },
        value: { description: "新的值，类型须匹配属性规格：布尔开关传 true/false，数值传 number，模式传 string。" },
        home: homeParam,
      },
      handler: async (args) => {
        return operations.control(args);
      },
      render: renderControl,
    }),
    makeTool({
      name: "mijia_run_action",
      description: `${WRITE_RULE} 让米家设备执行规格中定义的一个动作，可带参数数组。不确定动作名或有副作用时先用 mijia_get_device_spec 查看。返回是否已确认。`,
      parameters: {
        device: { type: "string", description: "设备名称或 did（推荐 did）。" },
        action: { type: "string", description: "规格中的动作名。" },
        args: { type: "array", items: { description: "动作参数，类型和顺序遵循设备规格。" }, description: "可选：动作参数数组；无参数时省略。" },
        home: homeParam,
      },
      handler: async (args) => {
        return operations.action(args);
      },
      render: renderAction,
    }),
    makeTool({
      name: "mijia_list_scenes",
      description: `列出米家智能场景（场景名称、scene_id、所属家庭），可限定一个家庭。${READ_ONLY}`,
      parameters: { home: homeParam },
      handler: async (args) => service.call("list_scenes", withHome(args)),
      render: renderScenes,
    }),
    makeTool({
      name: "mijia_run_scene",
      description: `${WRITE_RULE} 执行米家智能场景，可能同时改变多个设备。优先用 mijia_list_scenes 取得 scene_id；按名称执行时重名会报错并要求澄清。`,
      parameters: {
        scene: { type: "string", description: "场景名称或 scene_id（推荐 scene_id）。" },
        home: { type: "string", description: "可选：场景所在家庭名称或 ID，用于消除同名歧义。" },
      },
      handler: async (args) => {
        return operations.runScene(args);
      },
      render: renderScene,
    }),
  ];

  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `dsh-mijia: tool ${tool.name}`);
  }
  ctx.effect(() => ctx.systemPrompt.section({ name: "dsh-mijia:usage", order: 190, text: USAGE_PROMPT }), "dsh-mijia: usage section");
  ctx.effect(() => () => {
    login.dispose();
    service.stop();
  }, "dsh-mijia: bridge cleanup");
}
