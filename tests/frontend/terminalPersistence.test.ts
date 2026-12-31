import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  dropTerminalBuffer,
  installTerminalBufferPersistence,
  restoreTerminalBuffer,
  sweepLegacyPersistedBuffers,
} from "../../src/terminalPersistence";

type TimerCallback = () => void;

/** Where screen buffers go (`sessionStorage`). */
const storage = new Map<string, string>();
/** What stays on disk (`localStorage`). A screen landing here counts as failure. */
const diskStorage = new Map<string, string>();
let timeoutCallbacks: TimerCallback[] = [];
/** Switch that simulates running out of quota. */
let setItemThrows = false;
let diskSetItem: ReturnType<typeof mock>;

function keyedStorage(map: Map<string, string>) {
  return {
    get length() {
      return map.size;
    },
    key: mock((i: number) => [...map.keys()][i] ?? null),
    getItem: mock((key: string) => map.get(key) ?? null),
    setItem: mock((key: string, value: string) => {
      if (setItemThrows) throw new Error("QuotaExceededError");
      map.set(key, value);
    }),
    // Without `removeItem` in this mock, the "drop the old value on failure" path is swallowed by the
    // implementation's catch and passes unchecked.
    removeItem: mock((key: string) => {
      map.delete(key);
    }),
  };
}

function installBrowserStorageMocks(): void {
  const disk = keyedStorage(diskStorage);
  diskSetItem = disk.setItem;

  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: keyedStorage(storage),
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: disk,
  });

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      clearTimeout: mock(() => {}),
      setTimeout: mock((callback: TimerCallback) => {
        timeoutCallbacks.push(callback);
        return timeoutCallbacks.length;
      }),
    },
  });
}

// Put the real globals back: these mocks are read-only, and a test file that runs later may assign its own.
const mocked = ["sessionStorage", "localStorage", "window"] as const;
const originals = mocked.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
afterAll(() => {
  mocked.forEach((name, i) => {
    const original = originals[i];
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
});

beforeEach(() => {
  storage.clear();
  diskStorage.clear();
  timeoutCallbacks = [];
  setItemThrows = false;
  installBrowserStorageMocks();
});

describe("terminalPersistence", () => {
  // ─── Storage is sessionStorage, to match the lifetime under which it is used ───

  /// The point of the storage choice: screen buffers must not reach disk (localStorage). Changing
  /// `sessionStorage` to `localStorage` would still work, so behavior tests would not catch it. Watch the place
  /// that must not be written, by name.
  test("the screen never reaches localStorage (it must not outlive the process)", () => {
    const renderHandlers: TimerCallback[] = [];
    const terminal = {
      onRender: mock((callback: TimerCallback) => {
        renderHandlers.push(callback);
      }),
      onData: mock(() => {}),
      write: mock(() => {}),
    };
    const serializeAddon = { serialize: mock(() => "serialized terminal") };

    installTerminalBufferPersistence(
      "session-a",
      terminal as never,
      serializeAddon as never,
      () => false,
    );
    renderHandlers[0]();
    timeoutCallbacks[0]();

    // Positive control: it is really in sessionStorage (an empty localStorage proves nothing if nothing was
    // saved).
    expect(storage.get("hsh-buffer-session-a")).toBe("serialized terminal");
    expect(diskStorage.size).toBe(0);
    expect(diskSetItem).not.toHaveBeenCalled();
  });

  /// Switching storage alone does not help existing installs: screens an older version wrote to localStorage
  /// would stay on disk unread (harmless, so never noticed). Sweep them at startup.
  test("buffers left in localStorage by an older version are swept", () => {
    diskStorage.set("hsh-buffer-old-1", "stale screen");
    diskStorage.set("hsh-buffer-old-2", "stale screen");
    diskStorage.set("argo-something-else", "keep me");

    sweepLegacyPersistedBuffers();

    expect(diskStorage.has("hsh-buffer-old-1")).toBe(false);
    expect(diskStorage.has("hsh-buffer-old-2")).toBe(false);
    // Only `hsh-buffer-` is swept; workspaces and such are not caught.
    expect(diskStorage.get("argo-something-else")).toBe("keep me");
  });

  test("restores a saved terminal buffer", () => {
    storage.set("hsh-buffer-session-a", "saved buffer");
    const terminal = {
      write: mock(() => {}),
    };

    restoreTerminalBuffer("session-a", terminal as never);

    expect(terminal.write).toHaveBeenCalledWith("saved buffer");
  });

  test("persists serialized terminal state after render or data events", () => {
    const renderHandlers: TimerCallback[] = [];
    const dataHandlers: TimerCallback[] = [];
    const terminal = {
      onRender: mock((callback: TimerCallback) => {
        renderHandlers.push(callback);
      }),
      onData: mock((callback: TimerCallback) => {
        dataHandlers.push(callback);
      }),
    };
    const serializeAddon = {
      serialize: mock(() => "serialized terminal"),
    };

    installTerminalBufferPersistence(
      "session-a",
      terminal as never,
      serializeAddon as never,
      () => false, // isDisposed
    );

    renderHandlers[0]();
    timeoutCallbacks[0]();
    dataHandlers[0]();
    timeoutCallbacks[1]();

    expect(storage.get("hsh-buffer-session-a")).toBe("serialized terminal");
    expect(serializeAddon.serialize).toHaveBeenCalledTimes(2);
  });

  test("does not serialize after the session is disposed", () => {
    const renderHandlers: TimerCallback[] = [];
    const terminal = {
      onRender: mock((callback: TimerCallback) => {
        renderHandlers.push(callback);
      }),
      onData: mock(() => {}),
    };
    const serializeAddon = {
      serialize: mock(() => "serialized terminal"),
    };

    installTerminalBufferPersistence(
      "session-a",
      terminal as never,
      serializeAddon as never,
      () => true, // isDisposed
    );

    renderHandlers[0]();
    timeoutCallbacks[0]();

    expect(storage.has("hsh-buffer-session-a")).toBe(false);
    expect(serializeAddon.serialize).not.toHaveBeenCalled();
  });
  // ─── Failed saves, closed panes and the size limit ───

  /// If the quota runs out and saving silently stops while the old value remains, the next warm restore draws an
  /// old screen that looks current. "Not restored" is noticeable; "restored something old" is not.
  test("a failed save drops the stale buffer and says so once", () => {
    const renderHandlers: TimerCallback[] = [];
    const terminal = {
      onRender: mock((callback: TimerCallback) => {
        renderHandlers.push(callback);
      }),
      onData: mock(() => {}),
      write: mock(() => {}),
    };
    const serializeAddon = { serialize: mock(() => "serialized terminal") };

    installTerminalBufferPersistence(
      "session-a",
      terminal as never,
      serializeAddon as never,
      () => false,
    );

    // Succeeds once.
    renderHandlers[0]();
    timeoutCallbacks[0]();
    expect(storage.get("hsh-buffer-session-a")).toBe("serialized terminal");

    // Over quota from now on.
    setItemThrows = true;
    renderHandlers[0]();
    timeoutCallbacks[1]();

    expect(storage.has("hsh-buffer-session-a")).toBe(false); // do not leave the old value
    expect(terminal.write).toHaveBeenCalledTimes(1); // report, don't swallow

    // Report only once (writing every time would fill the terminal).
    renderHandlers[0]();
    timeoutCallbacks[2]();
    expect(terminal.write).toHaveBeenCalledTimes(1);
  });

  /// Closing a tab drops its saved screen too; otherwise `hsh-buffer-<id>` of closed tabs piles up as orphans.
  test("closing a pane drops its saved screen", () => {
    storage.set("hsh-buffer-session-a", "saved buffer");
    dropTerminalBuffer("session-a");
    expect(storage.has("hsh-buffer-session-a")).toBe(false);
  });

  /// Saves are capped. Never save truncated: serialize output is ANSI sequences and cutting it mid-way garbles
  /// the restore. Not saving is safer.
  test("an oversized screen is not saved, and does not leave a stale one behind", () => {
    const renderHandlers: TimerCallback[] = [];
    const terminal = {
      onRender: mock((callback: TimerCallback) => {
        renderHandlers.push(callback);
      }),
      onData: mock(() => {}),
      write: mock(() => {}),
    };
    let payload = "small";
    const serializeAddon = { serialize: mock(() => payload) };

    installTerminalBufferPersistence(
      "session-a",
      terminal as never,
      serializeAddon as never,
      () => false,
    );

    renderHandlers[0]();
    timeoutCallbacks[0]();
    expect(storage.get("hsh-buffer-session-a")).toBe("small");

    payload = "x".repeat(256 * 1024 + 1);
    renderHandlers[0]();
    timeoutCallbacks[1]();
    expect(storage.has("hsh-buffer-session-a")).toBe(false);

    // The scrollback limit is passed too (no unbounded serialize).
    expect(serializeAddon.serialize).toHaveBeenLastCalledWith({ scrollback: 500 });
  });
});
