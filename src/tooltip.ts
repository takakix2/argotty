// tooltip.ts: draws the hover tooltip ourselves.
//
// With a plain `title`, WebKitGTK shows a GTK chip that is a black box regardless of the app theme. The look
// matches the "?" popover in settings (`.help-tip`).
//
// Callers keep writing `el.title = "…"` (and `data-i18n-title`): on hover the `title` is moved to `data-tip`
// and removed so the native tooltip does not show. A `title` set again later is picked up on the next hover.

/** Delay from hover to showing (about that of the native tooltip). */
const SHOW_AFTER_MS = 500;
/** Gap from the element (px). */
const GAP = 6;
/** Minimum gap from the window edge (px). */
const EDGE = 4;

let tip: HTMLDivElement | null = null;
let current: HTMLElement | null = null;
let timer: number | undefined;

/** Moves `title` to `data-tip` (stops the native tooltip). Buttons without text also get `aria-label`, so
 *  they keep a name for screen readers. */
export function adoptTitle(el: HTMLElement): string | null {
  const title = el.getAttribute("title");
  if (title !== null) {
    el.removeAttribute("title");
    if (title) el.dataset.tip = title;
    else delete el.dataset.tip;
    if (title && !el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
  }
  return el.dataset.tip || null;
}

/** Where to put the tooltip (pure): centered below the element, above if it does not fit, kept inside the
 *  window sideways. */
export function placeTip(
  target: { left: number; top: number; bottom: number; width: number },
  tipSize: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  let top = target.bottom + GAP;
  if (top + tipSize.height > viewport.height - EDGE) top = Math.max(EDGE, target.top - GAP - tipSize.height);
  const centred = target.left + target.width / 2 - tipSize.width / 2;
  const left = Math.min(Math.max(EDGE, centred), Math.max(EDGE, viewport.width - EDGE - tipSize.width));
  return { left: Math.round(left), top: Math.round(top) };
}

function hide(): void {
  if (timer !== undefined) window.clearTimeout(timer);
  timer = undefined;
  current = null;
  tip?.classList.remove("visible");
}

function show(el: HTMLElement): void {
  const text = el.dataset.tip;
  if (!tip || !text || !el.isConnected) return;
  tip.textContent = text;
  tip.classList.add("visible");
  const r = el.getBoundingClientRect();
  const { left, top } = placeTip(
    r,
    { width: tip.offsetWidth, height: tip.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
  );
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

/** Once per window (main and settings). */
export function installTooltips(): void {
  if (tip) return;
  tip = document.createElement("div");
  tip.id = "tooltip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");
  document.body.appendChild(tip);

  document.addEventListener(
    "mouseover",
    (e) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>("[title], [data-tip]") ?? null;
      if (el === current) return;
      hide();
      if (!el || !adoptTitle(el)) return;
      current = el;
      timer = window.setTimeout(() => show(el), SHOW_AFTER_MS);
    },
    true,
  );
  document.addEventListener(
    "mouseout",
    (e) => {
      if (current && !current.contains(e.relatedTarget as Node | null)) hide();
    },
    true,
  );
  // Hide on click, key, wheel and on leaving the window (like the native tooltip).
  for (const type of ["mousedown", "keydown", "wheel", "blur"] as const) {
    window.addEventListener(type, hide, true);
  }
}
