// The part of the board's ```mermaid support (`src/boardMermaid.ts`) that is decided before drawing.
import { describe, expect, mock, test } from "bun:test";

// i18n reads localStorage on load (bun test has none).
mock.module("../../src/i18n", () => ({ i18n: { t: (k: string) => k } }));

const { blockedReason, hasMermaid, mermaidThemeVariables } = await import("../../src/boardMermaid");

describe("hasMermaid", () => {
  test("finds a mermaid fence, also inside a list or a quote", () => {
    expect(hasMermaid("text\n```mermaid\nflowchart TD\n```")).toBe(true);
    expect(hasMermaid("- a\n  ~~~ mermaid\n  flowchart TD\n  ~~~")).toBe(true);
    expect(hasMermaid("> ```mermaid\n> flowchart TD\n> ```")).toBe(true);
  });
  test("is not set off by the word alone", () => {
    expect(hasMermaid("mermaid is a tool\n```sh\nmermaid\n```")).toBe(false);
  });
});

describe("blockedReason: the board never fetches anything", () => {
  test("refuses the ways a diagram can load from outside", () => {
    for (const s of [
      'A@{ img: "https://example.com/x.png" }',
      'A@{ "img": "https://example.com/x.png" }',
      'A["<img src=https://example.com/x.png>"]',
      'A["`![x](https://example.com/x.png)`"]',
      "classDef x fill:url(https://example.com/x.svg)",
      "%%{init: {'themeCSS': '@import \"https://example.com/x.css\"'}}%%",
    ]) {
      expect(blockedReason(s)).not.toBeNull();
    }
  });
  test("lets ordinary diagrams through", () => {
    expect(blockedReason('flowchart TD\n  A["受付（Python）<br/>検査"] -->|"緑"| B{Builder}\n  click A "https://example.com"')).toBeNull();
    expect(blockedReason("sequenceDiagram\n  Img->>Url: curl (x)")).toBeNull();
  });
});

describe("mermaidThemeVariables", () => {
  test("mixes the scheme's own colours, opaque", () => {
    const v = mermaidThemeVariables({ fg: "#ffffff", bg: "#000000", accent: "#00ff00", dark: true });
    expect(v.primaryTextColor).toBe("#ffffff");
    expect(v.primaryColor).toBe("rgb(31, 31, 31)");
    expect(v.darkMode).toBe(true);
  });
});
