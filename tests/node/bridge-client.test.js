import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeClient, BridgeError } from "../../lib/bridge-client.js";

const python = process.env.DSH_MIJIA_PYTHON
  || join(homedir(), ".dsh", "mijia", "runtime", "Scripts", "python.exe");

const fakeBridge = [
  "import json, os, sys, time",
  "def send(value):",
  "    print(json.dumps(value, ensure_ascii=False), flush=True)",
  "print('SECRET_STDERR_MARKER should never reach logs', file=sys.stderr, flush=True)",
  "send({'event': 'ready', 'version': 'test-1'})",
  "for raw in sys.stdin:",
  "    frame = json.loads(raw)",
  "    op, ident, params = frame.get('op'), frame.get('id'), frame.get('params', {})",
  "    if op == 'echo':",
  "        send({'id': ident, 'ok': True, 'result': params})",
  "    elif op == 'problem':",
  "        send({'id': ident, 'ok': False, 'error': {'code': 'BAD_INPUT', 'message': 'invalid test input', 'detail': 'extra context'}})",
  "    elif op == 'dirty_response':",
  "        send({'id': ident, 'ok': True, 'result': {'seen': True}, 'auth_changed': True})",
  "    elif op == 'dirty_event':",
  "        send({'event': 'auth_changed'})",
  "        send({'id': ident, 'ok': True, 'result': {'seen': True}})",
  "    elif op == 'delay':",
  "        time.sleep(float(params.get('seconds', 0.25)))",
  "        send({'id': ident, 'ok': True, 'result': {'delayed': True}})",
  "    elif op == 'crash':",
  "        os._exit(7)",
  "    else:",
  "        send({'id': ident, 'ok': False, 'error': {'code': 'UNKNOWN', 'message': 'unknown fake op'}})",
].join("\n");

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("BridgeClient supervises the JSON-lines child, errors, dirty events, timeout and abort", { skip: !existsSync(python) }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "dsh-mijia-bridge-test-"));
  const script = join(directory, "fake_bridge.py");
  writeFileSync(script, fakeBridge, "utf8");
  const logs = [];
  const client = new BridgeClient({
    python,
    script,
    cwd: directory,
    env: process.env,
    log: (message) => logs.push(message),
  });
  const exited = [];
  client.on("exited", (event) => exited.push(event));
  try {
    await client.start();
    assert.equal(client.ready, true);
    assert.deepEqual(await client.request("echo", { text: "你好", number: 7 }), { text: "你好", number: 7 });
    assert.match(logs.join("\n"), /bridge ready \(version test-1\)/);
    assert.doesNotMatch(logs.join("\n"), /SECRET_STDERR_MARKER/);

    let dirtyEvents = 0;
    client.on("dirty", () => { dirtyEvents += 1; });
    assert.deepEqual(await client.request("dirty_response", {}), { seen: true });
    await settle();
    assert.equal(client.dirty, true);
    assert.equal(dirtyEvents, 1);

    client.dirty = false;
    dirtyEvents = 0;
    assert.deepEqual(await client.request("dirty_event", {}), { seen: true });
    await settle();
    assert.equal(client.dirty, true);
    assert.equal(dirtyEvents, 1, "an unsolicited auth_changed event must mark credentials dirty");

    await assert.rejects(
      () => client.request("problem", {}),
      (error) => error instanceof BridgeError
        && error.code === "BAD_INPUT"
        && error.message === "invalid test input"
        && error.extra.detail === "extra context"
        && !("code" in error.extra),
    );
    await assert.rejects(
      () => client.request("delay", { seconds: 0.4 }, { timeoutMs: 30 }),
      (error) => error instanceof BridgeError && error.code === "TIMEOUT",
    );

    const controller = new AbortController();
    const aborted = client.request("delay", { seconds: 0.15 }, { signal: controller.signal });
    setImmediate(() => controller.abort());
    await assert.rejects(aborted, (error) => error instanceof BridgeError && error.code === "ABORTED");

    const restartPromise = client.request("crash", {});
    await assert.rejects(restartPromise, (error) => error instanceof BridgeError && error.code === "BRIDGE_EXITED");
    await settle();
    assert.equal(client.ready, false);
    assert.equal(exited.at(-1).code, 7);
    assert.deepEqual(await client.request("echo", { after: "restart" }), { after: "restart" });
    assert.equal(client.ready, true);

    const proc = client.proc;
    const ended = once(proc, "exit");
    client.stop();
    await ended;
    assert.equal(client.ready, false);
  } finally {
    const proc = client.proc;
    if (proc && proc.exitCode === null) {
      try { proc.kill(); } catch { /* already gone */ }
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test("BridgeClient reports a missing runtime without spawning", async () => {
  const client = new BridgeClient({
    python: join(tmpdir(), "dsh-mijia-definitely-missing", "python.exe"),
    script: join(tmpdir(), "not-needed.py"),
    cwd: tmpdir(),
  });
  await assert.rejects(() => client.start(), (error) => error instanceof BridgeError && error.code === "RUNTIME_MISSING");
});
