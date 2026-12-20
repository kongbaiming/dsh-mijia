import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QrPageServer } from "../../lib/qr-page.js";

test("QR page is loopback-only, token-scoped, no-store and never exposes the image path", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dsh-mijia-qr-test-"));
  const page = new QrPageServer();
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3, 255]);
  const imagePath = join(directory, "login-123.png");
  writeFileSync(imagePath, png);
  let closedUrl;
  try {
    const url = await page.ensureStarted();
    closedUrl = url;
    const parsed = new URL(url);
    assert.equal(parsed.protocol, "http:");
    assert.equal(parsed.hostname, "127.0.0.1");
    assert.equal(page.server.address().address, "127.0.0.1");
    assert.notEqual(page.server.address().port, 0);
    assert.equal(parsed.pathname, `/qr/${page.token}`);
    assert.equal(page.token.length, 36);
    assert.equal(url, await page.ensureStarted(), "starting again must reuse the same local page");

    page.setQrPath(imagePath);
    page.update({ state: "pending", title: "等待扫码确认", message: "请扫描", expiresAt: 123456789 });

    const htmlResponse = await fetch(url);
    assert.equal(htmlResponse.status, 200);
    assert.match(htmlResponse.headers.get("content-type"), /^text\/html/);
    assert.match(htmlResponse.headers.get("cache-control"), /no-store/);
    assert.equal(htmlResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(htmlResponse.headers.get("referrer-policy"), "no-referrer");
    const csp = htmlResponse.headers.get("content-security-policy");
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    const html = await htmlResponse.text();
    assert.match(html, new RegExp(`<script src="/qr/${page.token}/app\\.js"></script>`));
    assert.doesNotMatch(html, /qr-token\/app\.js/);
    assert.match(html, /本地安全登录/);
    assert.doesNotMatch(html, /123456789|login-123\.png/);

    const scriptResponse = await fetch(`${url}/app.js`);
    assert.equal(scriptResponse.status, 200);
    assert.match(scriptResponse.headers.get("content-type"), /^text\/javascript/);
    assert.match(await scriptResponse.text(), /fetch\(base \+ "\/status"/);

    const statusResponse = await fetch(`${url}/status?cache=bust`);
    assert.equal(statusResponse.status, 200);
    assert.match(statusResponse.headers.get("content-type"), /^application\/json/);
    assert.match(statusResponse.headers.get("cache-control"), /no-store/);
    const status = await statusResponse.json();
    assert.deepEqual(status, {
      state: "pending",
      title: "等待扫码确认",
      message: "请扫描",
      qrId: "login-123.png",
      expiresAt: 123456789,
    });
    assert.equal("qrPath" in status, false);
    assert.equal(JSON.stringify(status).includes(directory), false);

    const imageResponse = await fetch(`${url}/img?v=${status.qrId}`);
    assert.equal(imageResponse.status, 200);
    assert.equal(imageResponse.headers.get("content-type"), "image/png");
    assert.equal(imageResponse.headers.get("cache-control"), "no-store, max-age=0");
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), png);

    const head = await fetch(`${url}/status`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    for (const target of [
      `http://127.0.0.1:${parsed.port}/`,
      `http://127.0.0.1:${parsed.port}/qr/not-the-token`,
      `http://127.0.0.1:${parsed.port}/qr/not-the-token/status`,
      `${url}/unknown`,
      `${url}/status/extra`,
    ]) {
      const response = await fetch(target);
      assert.equal(response.status, 404, target);
    }

    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const response = await fetch(url, { method, body: method === "OPTIONS" ? undefined : "ignored" });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get("allow"), "GET, HEAD");
      await response.arrayBuffer();
    }

    writeFileSync(imagePath, Buffer.from([1]));
    page.setQrPath(join(directory, "missing.png"));
    const missing = await fetch(`${url}/img`);
    assert.equal(missing.status, 404);
    await missing.arrayBuffer();
    page.setQrPath(undefined);
    const absent = await fetch(`${url}/img`);
    assert.equal(absent.status, 404);
    await absent.arrayBuffer();
  } finally {
    page.close();
    rmSync(directory, { recursive: true, force: true });
  }
  await assert.rejects(() => fetch(closedUrl), /fetch failed|ECONNREFUSED/);
  assert.equal(page.server, undefined);
  const nextUrl = await page.ensureStarted();
  assert.notEqual(new URL(nextUrl).pathname, new URL(closedUrl).pathname);
  page.close();
});
