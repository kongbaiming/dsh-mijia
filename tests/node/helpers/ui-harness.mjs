// A real React + jsdom harness for the built browser bundle. The network layer
// is replaced by fetch stubs so these tests never touch a DSH or Mijia account.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const nodeRequire = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
  url: "http://dsh.test/", pretendToBeVisual: true, runScripts: "outside-only",
});
const win = dom.window;

for (const key of [
  "window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLSelectElement",
  "HTMLIFrameElement", "Node", "Element", "Event", "MouseEvent", "KeyboardEvent", "CustomEvent",
  "localStorage", "sessionStorage", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true, writable: true });
}
win.Response = globalThis.Response;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const React = nodeRequire("react");
export const ReactDOMClient = nodeRequire("react-dom/client");
const { act } = React;

let cachedModule = null;

/** Execute the generated bundle in jsdom and return its exported client module. */
export function loadClientBundle() {
  if (cachedModule) return cachedModule;
  let registration = null;
  win.__ModuleLoader__ = { load(spec) { registration = spec; } };
  win.eval(readFileSync(new URL("../../../lib/client.js", import.meta.url), "utf8"));
  if (!registration || typeof registration.factory !== "function") throw new Error("client bundle did not register a factory");
  cachedModule = registration.factory((id) => {
    if (id !== "react") throw new Error(`unexpected client require: ${id}`);
    return React;
  });
  return cachedModule;
}

/** Register the client into a fake slots context; returns controls for assertions and cleanup. */
export function mountPlugin() {
  const client = loadClientBundle();
  const registrations = new Map();
  const injected = [];
  const disposers = [];
  const effects = [];
  const ctx = {
    slots: {
      inject(name, register) {
        injected.push(name);
        return register();
      },
      register(meta, component) {
        registrations.set(meta.name, { meta, component });
        return () => { registrations.delete(meta.name); };
      },
    },
    effect(setup) {
      effects.push(setup());
    },
  };
  client.apply(ctx);
  return {
    client, registrations, injected, ctx,
    dispose() {
      for (const cleanup of effects) cleanup?.();
      for (const dispose of disposers) dispose?.();
    },
    registrationsBeforeCleanup: registrations.size,
  };
}

/** Record same-origin API calls and serve the handler's {ok, data} or Response. */
export function installApi(handler) {
  const calls = [];
  async function fakeFetch(input, init = {}) {
    const url = new URL(String(input), win.location.href);
    const method = String(init.method || "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const params = Object.fromEntries(url.searchParams);
    const call = { method, url, pathname: url.pathname, params, op: method === "GET" ? params.op : body?.op, body, init };
    calls.push(call);
    const output = await handler(call, calls);
    if (output instanceof Response) return output;
    return new Response(JSON.stringify(output), { status: 200, headers: { "content-type": "application/json" } });
  }
  globalThis.fetch = fakeFetch;
  win.fetch = fakeFetch;
  return calls;
}

export const ok = (data) => ({ ok: true, data });
export const fail = (error, status = 200) => new Response(JSON.stringify({ ok: false, error }), {
  status, headers: { "content-type": "application/json" },
});

/** Drain pending promises and timers while keeping React updates inside act(). */
export async function settle(ms = 0) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

export async function mount(Component) {
  const container = document.createElement("div");
  container.id = "mijia-test-root";
  document.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);
  await act(async () => { root.render(React.createElement(Component)); });
  await settle();
  return {
    container, root,
    async unmount() {
      await act(async () => { root.unmount(); });
      container.remove();
    },
  };
}

export async function waitFor(assertion, { timeout = 2500, interval = 20, label = "condition" } = {}) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeout) {
    await settle(interval);
    try { return assertion(); } catch (error) { lastError = error; }
  }
  throw new Error(`Timed out waiting for ${label}: ${lastError?.message || "unknown"}`, { cause: lastError });
}

export function text(root) {
  return String(root.textContent || "").replace(/\s+/g, " ");
}

export function findButton(root, label) {
  const buttons = [...root.querySelectorAll("button")];
  const exact = buttons.find((button) => text(button) === label || button.getAttribute("aria-label") === label);
  if (!exact) throw new Error(`Button not found: ${label}. Available: ${buttons.map((b) => text(b) || b.getAttribute("aria-label")).join(" | ")}`);
  return exact;
}

export async function click(element) {
  if (!element) throw new Error("click target is missing");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await settle();
}

export async function input(control, value) {
  const proto = control instanceof win.HTMLSelectElement ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  await act(async () => {
    setter.call(control, String(value));
    control.dispatchEvent(new Event(control instanceof win.HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await settle();
}

export async function press(control, key) {
  await act(async () => {
    control.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await settle();
}
