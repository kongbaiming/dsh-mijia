import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { spawn } from "node:child_process";

const STYLE = `
:root{color-scheme:dark;--bg:#0b1518;--card:#11262b;--line:#22424a;--text:#eef8f5;--muted:#9ebdb8;--accent:#67e8c3;--warn:#ffcc80;--bad:#ff9b96}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(1000px 620px at 50% -15%,#1b4b4d 0,var(--bg) 56%);color:var(--text);font-family:"Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif}
main{width:min(94vw,560px);background:linear-gradient(160deg,rgba(21,52,56,.97),rgba(12,31,36,.98));border:1px solid var(--line);border-radius:28px;box-shadow:0 28px 90px #0009;padding:34px 36px 28px;position:relative;overflow:hidden}
main:before{content:"";position:absolute;inset:-40% 35% auto -10%;height:280px;background:#47e7cb1a;filter:blur(30px);border-radius:50%;pointer-events:none}
.brand{display:flex;align-items:center;justify-content:space-between;gap:16px;position:relative}.mark{display:flex;align-items:center;gap:11px;font-weight:700;letter-spacing:.04em}.dot{width:13px;height:13px;border-radius:5px;background:var(--accent);box-shadow:0 0 24px var(--accent)}.tag{font-size:12px;color:var(--muted);border:1px solid var(--line);padding:5px 11px;border-radius:99px;letter-spacing:.08em}
h1{font-size:27px;line-height:1.28;margin:24px 0 8px;letter-spacing:.01em}.lead{color:var(--muted);font-size:14px;line-height:1.7;margin:0 0 22px}
.qr-shell{position:relative;width:min(100%,276px);aspect-ratio:1;margin:0 auto 20px;border-radius:22px;background:#fff;padding:14px;box-shadow:0 16px 44px #0006;transition:.35s}.qr-shell img{display:block;width:100%;height:100%;object-fit:contain;border-radius:9px;opacity:0;transition:opacity .25s}.qr-shell img.loaded{opacity:1}.qr-shell:after{content:"";position:absolute;inset:14px;border-radius:9px;background:linear-gradient(110deg,#eef2f2 30%,#fafafa 50%,#eef2f2 70%);background-size:220% 100%;animation:shimmer 1.5s linear infinite;z-index:0}.qr-shell.ready:after{display:none}.qr-shell img{position:relative;z-index:1}.qr-shell.dim img{opacity:.13!important;filter:blur(1px)}
@keyframes shimmer{to{background-position:-220% 0}}
.status{display:flex;align-items:center;justify-content:center;gap:9px;margin:4px 0 8px;font-size:16px;font-weight:650}.pulse{width:8px;height:8px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 0 #67e8c366;animation:pulse 1.7s infinite}@keyframes pulse{70%{box-shadow:0 0 0 9px #67e8c300}100%{box-shadow:0 0 0 0 #67e8c300}}
.message{text-align:center;min-height:44px;font-size:13px;line-height:1.65;color:var(--muted);margin:0 auto 18px;max-width:420px}
.countdown{text-align:center;font-size:13px;color:var(--accent);font-variant-numeric:tabular-nums;min-height:20px;letter-spacing:.02em}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin:24px 0 0;padding:18px 0 0;border-top:1px solid #ffffff12}.step{font-size:12px;color:var(--muted);line-height:1.55}.step b{display:block;color:var(--text);font-size:12px;margin-bottom:3px}.step em{font-style:normal;color:var(--accent);margin-right:5px}
footer{display:flex;justify-content:space-between;gap:12px;margin-top:22px;color:#6e928d;font-size:11px;line-height:1.5}.status[data-state="connected"] .pulse{background:var(--accent);animation:none}.status[data-state="error"] .pulse,.status[data-state="retrying"] .pulse{background:var(--warn);animation:none}.status[data-state="cancelled"] .pulse{background:var(--muted);animation:none}
main[data-state="connected"]{box-shadow:0 28px 90px #0009,0 0 0 1px #67e8c355}main[data-state="connected"] .qr-shell{transform:scale(.93)}
@media(max-width:480px){main{padding:26px 22px 22px;border-radius:22px}h1{font-size:23px}.steps{gap:4px}}
`;

const BROWSER_JS = `
(() => {
  const token = location.pathname.split("/").filter(Boolean).pop();
  const base = "/qr/" + encodeURIComponent(token);
  const shell = document.getElementById("shell");
  const main = document.querySelector("main");
  const title = document.getElementById("status");
  const message = document.getElementById("message");
  const countdown = document.getElementById("countdown");
  const img = document.getElementById("qr");
  let lastQr = "";
  let expiresAt = 0;
  let current = "starting";
  const labels = { starting: "正在获取二维码", pending: "等待扫码确认", connected: "登录成功", retrying: "连接暂时中断", error: "需要处理", cancelled: "登录已取消" };
  img.addEventListener("load", () => { img.classList.add("loaded"); shell.classList.add("ready"); });
  img.addEventListener("error", () => { img.classList.remove("loaded"); shell.classList.remove("ready"); });
  function tick() {
    if (current !== "pending" || !expiresAt) { countdown.textContent = current === "connected" ? "米家凭据已安全保存到 DSH" : ""; return; }
    const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    countdown.textContent = left > 0 ? "二维码剩余 " + left + " 秒 · 过期后自动刷新" : "正在刷新二维码…";
  }
  function render(s) {
    current = s.state || "starting";
    main.dataset.state = current;
    title.dataset.state = current;
    title.querySelector("span:last-child").textContent = s.title || labels[current] || "米家登录";
    message.textContent = s.message || "";
    expiresAt = Number(s.expiresAt) || 0;
    const dim = current !== "pending";
    shell.classList.toggle("dim", dim);
    if (s.qrId && s.qrId !== lastQr) {
      lastQr = s.qrId;
      img.classList.remove("loaded");
      shell.classList.remove("ready");
      img.src = base + "/img?v=" + encodeURIComponent(s.qrId);
    }
    tick();
  }
  async function poll() {
    try {
      const response = await fetch(base + "/status", { cache: "no-store" });
      if (!response.ok) throw new Error("status " + response.status);
      render(await response.json());
    } catch (_) {
      main.dataset.state = "retrying";
      title.dataset.state = "retrying";
      title.querySelector("span:last-child").textContent = labels.retrying;
      message.textContent = "本地二维码页面暂时无法获取状态，正在自动重试。请保持此窗口打开。";
    }
  }
  render({ state: "starting", message: "正在连接米家登录服务并生成二维码…" });
  poll();
  setInterval(poll, 1500);
  setInterval(tick, 500);
})();
`;

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>米家 · 扫码登录</title><style>${STYLE}</style></head>
<body><main data-state="starting">
  <div class="brand"><div class="mark"><span class="dot"></span>米家 × DSH</div><span class="tag">本地安全登录</span></div>
  <h1>用米家 App 扫码连接</h1>
  <p class="lead">打开手机上的米家 App，扫描下方二维码并确认登录。这个页面只在本机运行，登录凭据会直接保存到 DSH 凭据库。</p>
  <div class="qr-shell" id="shell"><img id="qr" alt="米家登录二维码" draggable="false"></div>
  <div class="status" id="status" data-state="starting"><span class="pulse"></span><span>正在获取二维码</span></div>
  <p class="message" id="message">正在连接米家登录服务并生成二维码…</p>
  <div class="countdown" id="countdown"></div>
  <div class="steps"><div class="step"><b><em>01</em>打开米家 App</b>点击右上角“+”</div><div class="step"><b><em>02</em>扫一扫</b>允许相机后扫描二维码</div><div class="step"><b><em>03</em>确认登录</b>回到此页等待成功提示</div></div>
  <footer><span>dsh-mijia · 第三方米家桥接，非小米官方产品</span><span>请勿分享二维码</span></footer>
</main><script src="qr-token/app.js"></script></body></html>`;

/** Launch a URL with the platform's default browser handler. */
export function openInBrowser(url, platform = process.platform) {
  let command;
  let args;
  if (platform === "win32") {
    command = "cmd.exe";
    args = ["/d", "/s", "/c", "start", "", url];
  } else if (platform === "darwin") {
    command = "open";
    args = [url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        detached: platform !== "win32",
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    child.once("error", () => done(false));
    if (platform === "win32") {
      // cmd.exe exits after handing the URL to the shell; a zero exit is the
      // strongest portable confirmation available without UI automation.
      child.once("exit", (code) => done(code === 0));
    } else {
      child.unref();
      done(true);
    }
  });
}

/** Tiny loopback-only server for the QR image and its auto-refreshing page. */
export class QrPageServer {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.server = undefined;
    this.token = "";
    this.url = "";
    this.view = { state: "starting", title: "正在获取二维码", message: "正在连接米家登录服务…", qrPath: undefined, qrId: undefined, expiresAt: 0 };
  }

  async ensureStarted() {
    if (this.server?.listening) return this.url;
    this.token = randomBytes(18).toString("hex");
    const server = createServer((req, res) => this._handle(req, res));
    this.server = server;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    }).catch((error) => {
      this.server = undefined;
      throw error;
    });
    const address = server.address();
    this.url = `http://127.0.0.1:${address.port}/qr/${this.token}`;
    this.log("local QR page started");
    return this.url;
  }

  update(patch) {
    this.view = { ...this.view, ...patch };
  }

  setQrPath(qrPath) {
    if (!qrPath) return;
    this.update({ qrPath, qrId: basename(qrPath) });
  }

  close() {
    const server = this.server;
    this.server = undefined;
    this.url = "";
    if (!server) return;
    try { server.closeAllConnections?.(); server.close(); } catch { /* already closed */ }
  }

  _security(res, contentType) {
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  }

  _handle(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Allow": "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }
    let pathname;
    try { pathname = new URL(req.url, "http://127.0.0.1").pathname; } catch { pathname = ""; }
    const prefix = `/qr/${this.token}`;
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const leaf = pathname.slice(prefix.length);
    if (leaf === "" || leaf === "/") {
      this._security(res, "text/html; charset=utf-8");
      res.writeHead(200);
      res.end(req.method === "HEAD" ? undefined : PAGE.replace('src="qr-token/app.js"', `src="/qr/${this.token}/app.js"`));
      return;
    }
    if (leaf === "/app.js") {
      this._security(res, "text/javascript; charset=utf-8");
      res.writeHead(200);
      res.end(req.method === "HEAD" ? undefined : BROWSER_JS);
      return;
    }
    if (leaf === "/status") {
      this._security(res, "application/json; charset=utf-8");
      const v = this.view;
      const body = JSON.stringify({ state: v.state, title: v.title, message: v.message, qrId: v.qrId ?? null, expiresAt: v.expiresAt ?? 0 });
      res.writeHead(200);
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    if (leaf === "/img") {
      this._security(res, "image/png");
      if (!this.view.qrPath) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        const image = readFileSync(this.view.qrPath);
        res.writeHead(200, { "Content-Length": image.length });
        res.end(req.method === "HEAD" ? undefined : image);
      } catch {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  }
}
