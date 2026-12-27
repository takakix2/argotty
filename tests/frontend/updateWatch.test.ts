// The check at launch can finish between "ask the status" and "start listening"; then the status says nothing and
// the event reaches no one (the ⚙ dot misses an update the Settings row shows). `watchUpdate` listens first. The
// test puts the check exactly in that gap.
import { expect, test } from "bun:test";
import { watchUpdate } from "../../src/updateWatch";

type V = { available: string | null };

/** A fake of the Rust side: the state, and an event that only reaches handlers already registered. */
function fakeUpdater() {
  let state: V = { available: null };
  const handlers: ((v: V) => void)[] = [];
  return {
    finishCheck(found: string) {
      state = { available: found };
      for (const h of handlers) h(state); // not kept for later listeners, like a Tauri event
    },
    status: async (): Promise<V> => state, // read when the call is handled
    // Registration takes a round trip; `onCall` runs when the request leaves, before it lands.
    listen(onCall: () => void) {
      return async (h: (v: V) => void) => {
        onCall();
        await Promise.resolve();
        handlers.push(h);
      };
    },
  };
}

test("a check that finishes while the listener is being registered still shows", async () => {
  const u = fakeUpdater();
  const seen: (string | null)[] = [];
  await watchUpdate<V>(u.listen(() => u.finishCheck("0.2.33")), u.status, (v) => seen.push(v.available));
  expect(seen[seen.length - 1]).toBe("0.2.33");
});

// Negative control: the other order (status, then listen) loses the same check; otherwise the test above would
// pass without measuring the order.
test("control: asking first, then listening, loses that check", async () => {
  const u = fakeUpdater();
  const seen: (string | null)[] = [];
  const apply = (v: V) => seen.push(v.available);
  const status = u.status().then(apply); // answers "nothing yet"
  await status;
  await u.listen(() => u.finishCheck("0.2.33"))(apply); // the event leaves before the handler lands
  expect(seen[seen.length - 1]).toBe(null);
});

test("an update found later arrives through the event", async () => {
  const u = fakeUpdater();
  const seen: (string | null)[] = [];
  await watchUpdate<V>(u.listen(() => {}), u.status, (v) => seen.push(v.available));
  expect(seen[seen.length - 1]).toBe(null);
  u.finishCheck("0.2.34");
  expect(seen[seen.length - 1]).toBe("0.2.34");
});

test("if listening fails, the status is still shown", async () => {
  const u = fakeUpdater();
  u.finishCheck("0.2.33");
  const seen: (string | null)[] = [];
  await watchUpdate<V>(async () => { throw new Error("no events"); }, u.status, (v) => seen.push(v.available));
  expect(seen).toEqual(["0.2.33"]);
});
