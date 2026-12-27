// licenses.ts: third-party licenses (the Credits screen opened from Settings → General → Open source licenses).

import { i18n } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { FONT_LICENSE_FILES, fontNoticesIndex } from "./fontNotices";
import { CONPTY_LICENSE_FILE, conptyNoticesIndex } from "./conptyNotice";
import { isWindows } from "./platform";

// ─── Third-party licenses (like Edge's about:credits) ────────────────
//
// Organized by package, one row each (as Edge's about:credits does): the question people have is
// "what is this component and on what terms", not "who shares this license text". The text is shown
// on request.
//
// License texts are not laid out up front. Hundreds of package names are small; the megabytes of
// text stay inside collapsed `<details>`, since laying all of it out froze the view for seconds.
//
// The index is generated together with the `.md` notices (`scripts/gen-notices.sh`). The texts have
// copyright lines removed; each package's `copyright` holds them. If any package has no license
// text the generator writes nothing.

export type NoticesIndex = {
  v: number;
  subject: string;
  counts: { crates: number; npm: number };
  licenses: { id: number; name: string; file: string; text: string }[];
  packages: {
    ecosystem: string; name: string; version: string; spdx: string; url: string;
    licenses: { id: number; path: string }[]; copyright: string[];
  }[];
};

/** Turns the index into DOM. A pure function that only builds DOM, so tests can call it. */
export function renderNotices(doc: NoticesIndex): DocumentFragment {
  const frag = document.createDocumentFragment();
  const byId = new Map(doc.licenses.map((l) => [l.id, l]));

  // No preamble: the overlay's heading (settings.help.licenses_title) says what the list is.

  for (const p of doc.packages) {
    const d = document.createElement("details");
    d.className = "licenses-pkg";

    const sum = document.createElement("summary");
    const nm = document.createElement("span");
    nm.className = "licenses-pkg-name";
    nm.textContent = `${p.name} ${p.version}`;
    sum.appendChild(nm);
    if (p.spdx) {
      const sp = document.createElement("span");
      sp.className = "licenses-pkg-spdx";
      sp.textContent = p.spdx;
      sum.appendChild(sp);
    }
    d.appendChild(sum);

    // Source. Use the opener rather than `href`: navigating inside the WebView would leave no way back to the app.
    if (p.url) {
      const a = document.createElement("button");
      a.type = "button";
      a.className = "licenses-link";
      a.textContent = p.url;
      a.addEventListener("click", () => void invoke("open_link", { url: p.url }).catch(console.error));
      d.appendChild(a);
    }

    // Always show copyright notices (MIT requires them along with the text).
    if (p.copyright.length > 0) {
      const c = document.createElement("pre");
      c.className = "licenses-copyright";
      c.textContent = p.copyright.join("\n");
      d.appendChild(c);
    }

    // There can be several texts (dual licenses ship both LICENSE-MIT and LICENSE-APACHE); showing
    // only the first would drop a notice.
    for (const { id, path } of p.licenses) {
      const l = byId.get(id);
      if (!l) continue; // keep rendering even if the index is broken
      const inner = document.createElement("details");
      inner.className = "licenses-sec";
      const s2 = document.createElement("summary");
      s2.textContent = `Show license — ${l.name} (${path})`;
      inner.appendChild(s2);
      const pre = document.createElement("pre");
      pre.textContent = l.text;
      inner.appendChild(pre);
      d.appendChild(inner);
    }
    frag.appendChild(d);
  }

  return frag;
}

/** The full-screen third-party license view. Texts are inserted per section.
 *
 * The cost of one big `<pre>` is layout, not fetching: well over a megabyte laid out at once freezes
 * the view for seconds. An iframe does not help, since a same-origin iframe is laid out on the same
 * main thread. What works is not laying the text out: one row per package, text collapsed and only
 * drawn when opened (as `chrome://credits` does). Contents of a closed `<details>` are not laid out
 * in any engine, so this needs no newer feature such as `content-visibility`.
 *
 * Nothing is loaded at startup (only when opened; most people never open it). The files are
 * generated: regenerate with `./scripts/gen-notices.sh` when dependencies change.
 */
export function initLicenses(): void {
  const openBtn = document.querySelector<HTMLButtonElement>("#licenses-open");
  const overlay = document.querySelector<HTMLElement>("#licenses-overlay");
  const body = document.querySelector<HTMLElement>("#licenses-body");
  const closeBtn = document.querySelector<HTMLButtonElement>("#licenses-close");
  const status = document.querySelector<HTMLElement>("#licenses-status");
  if (!openBtn || !overlay || !body || !closeBtn || !status) return;

  let loaded = false;

  const close = () => {
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
  };

  openBtn.addEventListener("click", () => {
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    if (loaded) return;
    loaded = true; // avoid double fetching on repeated clicks; reset below on failure
    status.classList.remove("hidden");
    status.textContent = i18n.t("settings.help.licenses_loading");

    // Fetch with an absolute path: `/` resolves to the dist root under Tauri's asset protocol
    // too, as `url("/fonts/…")` in `styles.css` does. Do not switch to a relative path.
    void fetch("/THIRD-PARTY-NOTICES.json")
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<NoticesIndex>;
      })
      .then(async (doc) => {
        body.appendChild(renderNotices(doc));
        // Bundled fonts (Sarasa, Nerd Font symbols): the generator only counts packages, so add them here
        // (`fontNotices.ts`).
        const texts = Object.fromEntries(
          await Promise.all(
            FONT_LICENSE_FILES.map(async (f) => [f, await fetch(`/fonts/${f}`).then((r) => (r.ok ? r.text() : "")).catch(() => "")]),
          ),
        );
        body.appendChild(renderNotices(fontNoticesIndex(texts)));
        // Windows only: the bundled ConPTY (`conpty.dll` + `OpenConsole.exe`, `conptyNotice.ts`).
        if (isWindows()) {
          const conpty = await fetch(`/${CONPTY_LICENSE_FILE}`).then((r) => (r.ok ? r.text() : "")).catch(() => "");
          body.appendChild(renderNotices(conptyNoticesIndex(conpty)));
        }
        status.classList.add("hidden"); // shown, so remove the status line
      })
      .catch(() => {
        // Never show failure as blank (it would read as "no licenses"). Reset so it can be retried.
        loaded = false;
        status.classList.remove("hidden");
        status.textContent = i18n.t("settings.help.licenses_error");
      });
  });

  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !overlay.classList.contains("hidden")) {
      e.stopPropagation(); // do not close the settings sheet too
      close();
    }
  });
}
