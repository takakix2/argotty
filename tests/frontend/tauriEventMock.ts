// A complete stand-in for `@tauri-apps/api/event`, for `mock.module`.
//
// bun's `mock.module` is process-wide: it outlives the test file that made it. The real
// `@tauri-apps/api/window` does `import { listen, once, emit, emitTo, TauriEvent } from "./event.js"`,
// so a mock that only has `listen` makes every LATER test file that loads the real window module
// die with `SyntaxError: Export named 'TauriEvent' not found` ("Unhandled error between tests").
// It depends on file order, so it shows only when the whole suite runs, never one file at a time.
// Always mock `event` with this, and override only what the test cares about.
import { mock } from "bun:test";

export function tauriEventMock(over: Record<string, unknown> = {}) {
  return {
    TauriEvent: new Proxy({}, { get: (_t, k) => String(k) }),
    listen: mock(() => Promise.resolve(() => {})),
    once: mock(() => Promise.resolve(() => {})),
    emit: mock(() => Promise.resolve()),
    emitTo: mock(() => Promise.resolve()),
    ...over,
  };
}
