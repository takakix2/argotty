// notifyRules.ts: reads notifications sent by the terminal (`attention.ts`). Imports nothing, so tests can
// load it alone.
//
// Notifications come from pane output, so also from `cat` of a crafted file or from an ssh host. Control
// characters are dropped and the length is capped (same care as `reportedCwd.ts`).

const MAX = 200;

function clean(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX);
}

/** Takes the notification text out of an OSC payload; `null` if it is not a notification.
 *  - `OSC 9;<text>`. Payloads starting with a number, such as `9;4;…` (progress) or `9;9;…` (working
 *    directory, `reportedCwd.ts`), are not notifications.
 *  - `OSC 777;notify;<title>;<body>` (Ghostty and rxvt)
 *  - `OSC 99;<key=value:…>;<body>` (kitty; only the body is taken) */
export function notificationText(ident: 9 | 777 | 99, data: string): string | null {
  if (ident === 9) {
    if (/^\d+(;|$)/.test(data)) return null;
    const t = clean(data);
    return t || null;
  }
  if (ident === 777) {
    const [kind, title = "", ...body] = data.split(";");
    if (kind !== "notify") return null;
    const t = clean([title, body.join(";")].filter(Boolean).join(": "));
    return t || null;
  }
  const i = data.indexOf(";");
  const t = clean(i < 0 ? "" : data.slice(i + 1));
  return t || null;
}
