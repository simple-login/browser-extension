/**
 * Regression test for the Firefox for Android guards in src/background/index.js.
 *
 * Firefox for Android (Fenix) implements neither `browser.contextMenus` nor
 * `browser.commands` (MDN BCD `firefox_android.version_added: false`). Before the
 * guards, evaluating the background bundle on Android threw
 *   TypeError: can't access property "create", o.a.contextMenus is undefined
 * and aborted the remainder of the script's top level, so `APIService.initService()`
 * and `Onboarding.initService()` never ran.
 *
 * This test drives the real built artifact (dist/background.js) inside `node:vm`
 * with a fabricated global modelled on Firefox for Android: no browser, no adb,
 * no emulator, no network.
 *
 * Run:  npm run build:firefox && npm test   (or: node --test test/)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATH = path.join(REPO_ROOT, "dist", "background.js");
const MANIFEST_PATH = path.join(REPO_ROOT, "dist", "manifest.json");

function assertBuiltArtifacts() {
  const missing = [BUNDLE_PATH, MANIFEST_PATH]
    .filter((file) => !fs.existsSync(file))
    .map((file) => path.relative(REPO_ROOT, file));
  assert.equal(
    missing.length,
    0,
    `missing built artifact(s): ${missing.join(", ")}; run \`npm run build:firefox\` before \`npm test\``
  );
}

/**
 * Fabricates the Firefox for Android global. API objects are created inside the vm
 * realm on purpose: `Object.getPrototypeOf(globalThis.browser) === Object.prototype`
 * is what makes webextension-polyfill re-export the native `browser` object instead
 * of wrapping `chrome` (Firefox exposes both).
 */
const ANDROID_SURFACE = `
(() => {
  const calls = globalThis.__calls;

  const event = (bucket) => ({
    addListener(listener) {
      calls[bucket].push(listener);
    },
  });

  const api = {
    runtime: {
      id: "addon@simplelogin",
      getManifest: () => globalThis.__manifest,
      onMessage: event("messageListeners"),
      onInstalled: event("installedListeners"),
    },
    storage: {
      sync: {
        get: () => Promise.resolve({ apiUrl: "https://app.simplelogin.io" }),
        set: () => Promise.resolve(),
        remove: () => Promise.resolve(),
        clear: () => Promise.resolve(),
      },
      onChanged: event("storageChangedListeners"),
    },
    tabs: {
      query: () => Promise.resolve([]),
      create: () => Promise.resolve({ id: 1 }),
      update: () => Promise.resolve({ id: 1 }),
    },
    scripting: {
      executeScript: () => Promise.resolve([]),
    },
    // Firefox for Android has no contextMenus and no commands.
  };

  globalThis.chrome = api;
  globalThis.browser = api;

  globalThis.window = globalThis;
  globalThis.self = globalThis;
  globalThis.navigator = { platform: "Linux x86_64" };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
})();
`;

/** Adds the two APIs the guards look for, i.e. the Firefox desktop surface. */
const DESKTOP_APIS = `
(() => {
  const calls = globalThis.__calls;
  const api = globalThis.browser;

  const event = (bucket) => ({
    addListener(listener) {
      calls[bucket].push(listener);
    },
  });

  api.contextMenus = {
    create(item) {
      calls.contextMenuItems.push(item);
    },
    onClicked: event("contextMenuListeners"),
  };
  api.commands = {
    onCommand: event("commandListeners"),
  };
})();
`;

function loadBundleSource() {
  assertBuiltArtifacts();
  return fs.readFileSync(BUNDLE_PATH, "utf8");
}

function loadManifest() {
  assertBuiltArtifacts();
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
}

function newSurface({ desktop = false } = {}) {
  const calls = {
    messageListeners: [],
    installedListeners: [],
    contextMenuItems: [],
    contextMenuListeners: [],
    commandListeners: [],
    storageChangedListeners: [],
  };
  const sandbox = {
    __calls: calls,
    __manifest: loadManifest(),
    console,
    setTimeout,
    clearTimeout,
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(ANDROID_SURFACE, context, { filename: "firefox-android-surface.js" });
  if (desktop) {
    vm.runInContext(DESKTOP_APIS, context, { filename: "firefox-desktop-apis.js" });
  }
  return { context, calls };
}

/**
 * Objects that cross the vm boundary keep their own realm's prototypes, so
 * node:assert/strict (deepStrictEqual) rejects them until they are re-created here.
 */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const guardPattern = (api) =>
  new RegExp(`([A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*)\\.${api}&&`, "g");

test("evaluates the background bundle on an Android-like surface without throwing", () => {
  const { context, calls } = newSurface();
  vm.runInContext(loadBundleSource(), context, { filename: "dist/background.js" });

  // Reaching both initService() calls at the end of the top level is the point:
  // that is what the pre-fix TypeError prevented.
  assert.equal(calls.messageListeners.length, 1, "runtime.onMessage listener must be registered");
  assert.equal(
    calls.installedListeners.length,
    1,
    "runtime.onInstalled must be registered (Onboarding.initService() ran)"
  );
  assert.equal(calls.contextMenuItems.length, 0, "no desktop context menu may be created on Android");
  assert.equal(calls.commandListeners.length, 0, "no desktop command listener may be added on Android");
});

test("answers EXTENSION_INSTALLED_QUERY on Android, which is what the content script needs", async () => {
  const { context, calls } = newSurface();
  vm.runInContext(loadBundleSource(), context, { filename: "dist/background.js" });

  const [listener] = calls.messageListeners;
  assert.equal(typeof listener, "function", "background must register an onMessage listener");

  const response = await listener(
    { tag: "EXTENSION_INSTALLED_QUERY" },
    { url: "https://app.simplelogin.io/" }
  );

  assert.deepEqual(plain(response), {
    tag: "EXTENSION_INSTALLED_RESPONSE",
    data: { version: loadManifest().version },
  });
});

test("keeps desktop behaviour: context menu item created and command listener added", () => {
  const { context, calls } = newSurface({ desktop: true });
  vm.runInContext(loadBundleSource(), context, { filename: "dist/background.js" });

  assert.equal(calls.contextMenuItems.length, 1, "desktop must create the context menu item");
  const item = plain(calls.contextMenuItems[0]);
  assert.equal(item.id, "sl-random");
  assert.deepEqual(item.contexts, ["all"]);
  assert.equal(calls.contextMenuListeners.length, 1, "desktop must subscribe to menu clicks");
  assert.equal(calls.commandListeners.length, 1, "desktop must subscribe to keyboard commands");
  assert.equal(typeof calls.commandListeners[0], "function");
});

test("regression demo: the same bundle without the guards aborts on Android", () => {
  const source = loadBundleSource();

  // Strip only the two `&&` feature tests; minification keeps the API property names.
  const contextMenuGuards = source.match(guardPattern("contextMenus")) ?? [];
  const commandGuards = source.match(guardPattern("commands")) ?? [];
  assert.equal(contextMenuGuards.length, 1, "expected one contextMenus feature test in dist/background.js");
  assert.equal(commandGuards.length, 1, "expected one commands feature test in dist/background.js");

  const unguarded = source
    .replace(guardPattern("contextMenus"), "")
    .replace(guardPattern("commands"), "");
  assert.notEqual(unguarded, source, "stripping the guards must change the bundle");

  const { context, calls } = newSurface();
  assert.throws(
    () => vm.runInContext(unguarded, context, { filename: "dist/background.js (guards stripped)" }),
    (error) => {
      assert.match(String(error.message), /undefined|contextMenus|commands|not a function/);
      return true;
    },
    "without the guards the Android surface must make the bundle throw"
  );

  // Same failure shape as measured on device: the throw happens after onMessage was
  // registered but before the two initService() calls, so the script ends early.
  assert.equal(calls.messageListeners.length, 1, "onMessage was registered before the throw");
  assert.equal(calls.installedListeners.length, 0, "boot aborted before Onboarding.initService()");
});
