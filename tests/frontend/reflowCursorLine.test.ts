// The cursor's own line when the width changes (`reflowCursorLine`, added to xterm.js by `patches/`).
import { expect, test } from "bun:test";
import { Terminal } from "@xterm/xterm";

const PROMPT = "PS C:\\Users\\someone\\projects\\a-long-directory\\app> ";

async function resized(reflowCursorLine: boolean, text: string, widths: number[]) {
  const term = new Terminal({ cols: 80, rows: 10, allowProposedApi: true, reflowCursorLine } as ConstructorParameters<typeof Terminal>[0]);
  await new Promise<void>((done) => term.write(text, done));
  for (const cols of widths) term.resize(cols, 10);
  const b = term.buffer.active;
  const lines = Array.from({ length: 10 }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? "");
  while (lines[lines.length - 1] === "") lines.pop();
  return { lines, x: b.cursorX, y: b.cursorY };
}

test("a prompt is rewrapped, and the cursor stays after it", async () => {
  expect(await resized(true, PROMPT, [40])).toEqual({ lines: [PROMPT.slice(0, 40), PROMPT.slice(40)], x: 11, y: 1 });
});
test("and comes back when the pane is wide again", async () => {
  expect(await resized(true, `one\r\n${PROMPT}`, [40, 17, 80])).toEqual({ lines: ["one", PROMPT], x: 51, y: 1 });
});
test("a prompt that exactly fills the width stays on its line", async () => {
  expect(await resized(true, "x".repeat(40), [40])).toEqual({ lines: ["x".repeat(40)], x: 40, y: 0 });
});
test("without the option the line is cut, as upstream does (Unix shells redraw it)", async () => {
  expect((await resized(false, PROMPT, [40])).lines).toEqual([PROMPT.slice(0, 40)]);
});
