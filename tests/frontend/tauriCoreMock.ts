// A complete stand-in for `@tauri-apps/api/core`, for `mock.module`.
//
// Same reason as `tauriEventMock.ts`: bun's `mock.module` is process-wide, and the real
// `@tauri-apps/api/*` modules import more than `invoke` from `./core.js` (`dpi.js` takes
// `SERIALIZE_TO_IPC_FN`, `window.js` takes `Resource` / `Channel`, …). A mock with only `invoke`
// makes a LATER test file that loads one of them die with
// `SyntaxError: Export named 'SERIALIZE_TO_IPC_FN' not found` ("Unhandled error between tests").
// It depends on file order, so it shows only when the whole suite runs.
// Always mock `core` with this, and override only what the test cares about.
import { mock } from "bun:test";

class Resource {
  constructor(readonly rid = 0) {}
  close() {
    return Promise.resolve();
  }
}

class Channel {
  id = 0;
  onmessage: (m: unknown) => void = () => {};
}

class PluginListener {
  constructor(
    readonly plugin = "",
    readonly event = "",
    readonly channelId = 0,
  ) {}
  unregister() {
    return Promise.resolve();
  }
}

export function tauriCoreMock(over: Record<string, unknown> = {}) {
  return {
    SERIALIZE_TO_IPC_FN: "__TAURI_TO_IPC_KEY__",
    Resource,
    Channel,
    PluginListener,
    invoke: mock(() => Promise.resolve(null)),
    addPluginListener: mock(() => Promise.resolve(new PluginListener())),
    checkPermissions: mock(() => Promise.resolve({})),
    requestPermissions: mock(() => Promise.resolve({})),
    convertFileSrc: (path: string) => path,
    isTauri: () => false,
    transformCallback: mock(() => 0),
    ...over,
  };
}
