// colorPicker.ts: a color picker of our own (hue slider, saturation/value area, hex input).
//
// Why not the native `<input type=color>`: macOS WebKit shows a grid popover with too few steps,
// the system Colors panel cannot be opened from the web, and it differs between platforms. This
// gives continuous gradation and one look everywhere.
//
// The color space is HSV (it matches "this color, a bit darker"). Values are stored as hex (`#RRGGBB`).

export interface ColorPicker {
  /** Sets the value from outside (theme change, reset). Does not call onChange. */
  setValue(hex: string): void;
}

interface Hsv {
  h: number; // 0–360
  s: number; // 0–1
  v: number; // 0–1
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function hexToHsv(hex: string): Hsv {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return { h: 0, s: 0, v: 0 };
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const seg = Math.floor(h / 60) % 6;
  const [r, g, b] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][seg < 0 ? 0 : seg];
  const to255 = (n: number) => Math.round((n + m) * 255);
  const hh = (n: number) => to255(n).toString(16).padStart(2, "0");
  return `#${hh(r)}${hh(g)}${hh(b)}`;
}

/**
 * A text color (white or black) readable on top of `hex`: the hex field doubles as the swatch, so
 * dark colors need white text and light ones black.
 *
 * Uses relative luminance (WCAG coefficients: the eye is sensitive to green, dull to blue). A plain
 * average would allow white text on bright yellow.
 */
function readableOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#fff";
  const n = parseInt(m[1], 16);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const l =
    0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.35 ? "#0f172a" : "#f8fafc"; // light color: black text / dark color: white text
}

/**
 * Builds a picker in `container`.
 *
 * - `onChange(hex)`: every change, including while dragging. For showing the result.
 * - `onCommit(hex)`: when settled (area or hue released, hex typed). Save here, so a drag does not
 *   write the settings file dozens of times.
 */
export function createColorPicker(
  container: HTMLElement,
  initial: string,
  onChange: (hex: string) => void,
  onCommit: (hex: string) => void = onChange,
): ColorPicker {
  let hsv = hexToHsv(initial);

  container.classList.add("color-picker");
  container.replaceChildren();

  // Saturation (x) by value (y) area. The hue is swapped through a CSS variable (no redraw).
  const sv = document.createElement("div");
  sv.className = "cp-sv";
  const dot = document.createElement("div");
  dot.className = "cp-dot";
  sv.appendChild(dot);

  // Hue slider (0-360).
  const hue = document.createElement("input");
  hue.type = "range";
  hue.className = "cp-hue";
  hue.min = "0";
  hue.max = "360";
  hue.step = "1";

  // The hex field is itself the swatch (the chosen color as its background), which saves space and
  // shows the current color once rather than twice. Text color flips with luminance.
  const hex = document.createElement("input");
  hex.type = "text";
  hex.className = "cp-hex";
  hex.spellcheck = false;
  hex.setAttribute("aria-label", "hex color");

  container.append(sv, hue, hex);

  const render = (): void => {
    const pure = hsvToHex({ h: hsv.h, s: 1, v: 1 });
    sv.style.setProperty("--cp-hue", pure);
    dot.style.left = `${hsv.s * 100}%`;
    dot.style.top = `${(1 - hsv.v) * 100}%`;
    const value = hsvToHex(hsv);
    dot.style.background = value;
    // The hex field is the swatch: chosen color behind, text flipped to stay readable.
    hex.style.background = value;
    hex.style.color = readableOn(value);
    hue.value = String(Math.round(hsv.h));
    if (document.activeElement !== hex) hex.value = value; // do not overwrite what someone is typing
  };

  const emit = (): void => {
    render();
    onChange(hsvToHex(hsv));
  };

  // Dragging in the SV area. Pointer capture follows outside the area.
  const pickFromEvent = (e: PointerEvent): void => {
    const r = sv.getBoundingClientRect();
    hsv.s = clamp01((e.clientX - r.left) / r.width);
    hsv.v = 1 - clamp01((e.clientY - r.top) / r.height);
    emit();
  };
  const commit = (): void => onCommit(hsvToHex(hsv));

  sv.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    sv.setPointerCapture(e.pointerId);
    pickFromEvent(e);
  });
  sv.addEventListener("pointermove", (e) => {
    if (sv.hasPointerCapture(e.pointerId)) pickFromEvent(e);
  });
  // Release commits. pointercancel too (released outside, or taken over by scrolling).
  sv.addEventListener("pointerup", commit);
  sv.addEventListener("pointercancel", commit);

  hue.addEventListener("input", () => {
    hsv.h = parseInt(hue.value, 10);
    emit();
  });
  hue.addEventListener("change", commit); // a range's change fires on release

  hex.addEventListener("input", () => {
    const v = hex.value.trim();
    if (!/^#?[0-9a-f]{6}$/i.test(v)) return; // ignore half-typed values
    hsv = hexToHsv(v);
    emit();
  });
  hex.addEventListener("change", commit); // commit on Enter / focus out
  hex.addEventListener("blur", () => {
    hex.value = hsvToHex(hsv); // revert invalid input to the current value
  });

  render();

  return {
    setValue(next: string): void {
      hsv = hexToHsv(next);
      render();
    },
  };
}
