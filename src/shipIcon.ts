// shipIcon.ts — the Argo (provisional). Shown on a tab whose location is not known yet (`tabs.ts`).
//
// The ship icon is not covered by the source license (see README).
// The color is currentColor, i.e. the tab's text color.
// The viewBox is shifted up by 4.5: the drawing spans y 1.3–19 and would otherwise sit high in the frame.
// It sits below the frame's middle, so the hull lands around the bottom of the neighboring tab's text.
// The drawing's bottom is only 0.5 from the frame's bottom, so it cannot go lower (enlarge the frame instead).

export const SHIP_SVG =
  `<svg viewBox="0 -4.5 24 24" width="1.35em" height="1.35em" aria-hidden="true">` +
  `<path fill="currentColor" fill-rule="evenodd" d="M3.6 15.9H20.4C20 17.8 18.7 19 16.6 19H7.4C5.3 19 4 17.8 3.6 15.9ZM6.9 18.2a.85.85 0 1 0 0-1.7.85.85 0 0 0 0 1.7Z"/>` +
  `<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M19.5 16.6C21.2 15.8 22 14.4 21.6 13.2 21.3 12.5 20.5 12.5 20.2 13.1M4.6 16.6C3.5 15.9 3 14.6 3.2 13"/>` +
  `<circle cx="20.2" cy="13.3" r="0.95" fill="currentColor"/>` +
  `<path fill="currentColor" d="M6.8 3.7 17 2.7C18.1 6 17.9 10 16.4 13.3 13.3 12.2 10.3 12.4 7.5 13.7 6 10.5 5.8 6.9 6.8 3.7Z"/>` +
  `<path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M12 1.3V15.9"/>` +
  `</svg>`;
