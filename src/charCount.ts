// charCount.ts — number of visible characters ("Copied N characters", `copyOnSelect.ts`). Imports nothing, so
// tests can load it alone.

/** Number of visible characters (graphemes). A line break counts as one, `\r\n` too. */
export function countCharacters(text: string): number {
  // The tsconfig lib lacks Intl.Segmenter (ES2022), so only its type is declared here. WebKitGTK, WebView2
  // and WKWebView all have it.
  const Seg = (Intl as unknown as {
    Segmenter?: new (locale: undefined, o: { granularity: "grapheme" }) => { segment(s: string): Iterable<unknown> };
  }).Segmenter;
  if (Seg) {
    let n = 0;
    for (const _ of new Seg(undefined, { granularity: "grapheme" }).segment(text)) n++;
    return n;
  }
  return [...text].length;
}
