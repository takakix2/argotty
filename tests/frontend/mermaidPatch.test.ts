// The label splitter in the patched mermaid (`patches/mermaid@*.patch`), run as it is in `node_modules`.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Word = { content: string; type: string };

const dir = join(import.meta.dir, "../../node_modules/mermaid/dist/chunks/mermaid.core");
const found = readdirSync(dir)
  .filter((f) => f.endsWith(".mjs"))
  .flatMap((f) => /^function nonMarkdownToLines\([\s\S]*?^}/m.exec(readFileSync(join(dir, f), "utf8")) ?? []);

const split = (label: string): string[][] => {
  const lines = new Function(`${found[0]}; return nonMarkdownToLines;`)()(label) as Word[][];
  return lines.map((line) => line.map((w) => `${w.type}:${w.content}`));
};

test("the function is found once", () => {
  expect(found).toHaveLength(1);
});

test("<b> and <i> set the type of the words inside, and are not words themselves", () => {
  expect(split("<b>接続元の PC</b><br/>nlink")).toEqual([["strong:接続元の", "strong:PC"], ["normal:nlink"]]);
  expect(split("<strong>a</strong> <i>b</i> <EM>c</EM>")).toEqual([["strong:a", "em:b", "em:c"]]);
});

test("a style carries over a line break, and a stray closing tag changes nothing", () => {
  expect(split("<b>a<br/>b</b> c")).toEqual([["strong:a"], ["strong:b", "normal:c"]]);
  expect(split("a</b> <b>b</b>")).toEqual([["normal:a", "strong:b"]]);
});

test("signs and other tags stay as they were", () => {
  expect(split("x >= 50 < 60")).toEqual([["normal:x", "normal:>=", "normal:50", "normal:<", "normal:60"]]);
  expect(split("<br>")).toEqual([[], []]);
  expect(split("Vec<u8>")).toEqual([["normal:Vec", "normal:<u8>"]]);
});
