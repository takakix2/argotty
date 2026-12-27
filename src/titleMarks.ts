// titleMarks.ts — draws the symbols in a title (OSC 2) with the UI's ordinary font instead of Sarasa.
//
// The bundled Sarasa Term J subset (`public/fonts/`) has shapes such as the spinner circles programs put at the
// start of a title at half width (500/1000), so they come out as tiny circles; symbols missing from the subset fall
// back to another font, and the sizes do not match.
// Terminal cells are untouched (half width is correct there); this is only for the footer and pane headers.
// Covered: arrows, shapes, other symbols, dingbats and braille (some programs spin with braille).

const MARK = /[←-⇿⌀-⏿■-➿⠀-⣿⬀-⯿]/u;

export interface TitlePart {
  text: string;
  mark: boolean;
}

/** Split a title into runs of ordinary text and symbols (one entry per symbol). */
export function splitTitleMarks(text: string): TitlePart[] {
  const parts: TitlePart[] = [];
  let plain = "";
  for (const ch of text) {
    if (MARK.test(ch)) {
      if (plain) parts.push({ text: plain, mark: false });
      plain = "";
      parts.push({ text: ch, mark: true });
    } else {
      plain += ch;
    }
  }
  if (plain) parts.push({ text: plain, mark: false });
  return parts;
}

/**
 * Replace the content of `el` with the title (symbols in `.title-mark`). Leaves it alone when unchanged.
 * `suffix` is appended after the title as is (its symbols keep their font; used for git in the footer).
 */
export function renderTitleInto(el: HTMLElement, text: string, prefix: Node[] = [], suffix: Node[] = []): void {
  const key = suffix.length ? `${text}\u0000${suffix.map((n) => n.textContent ?? "").join("")}` : text;
  if (el.dataset.titleText === key && el.childNodes.length > 0) return;
  el.dataset.titleText = key;
  const nodes: Node[] = [...prefix];
  for (const p of splitTitleMarks(text)) {
    if (!p.mark) {
      nodes.push(document.createTextNode(p.text));
      continue;
    }
    const s = document.createElement("span");
    s.className = "title-mark";
    s.textContent = p.text;
    nodes.push(s);
  }
  el.replaceChildren(...nodes, ...suffix);
}
