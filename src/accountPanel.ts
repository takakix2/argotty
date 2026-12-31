// accountPanel.ts — Settings → Account.
//
// One of three states: signed out (email, password, log in / sign up), waiting for the verification email,
// or signed in (last sync time, sync now, log out). The last two can also delete the account.
// A build without sync (empty `SYNC_URL`) hides the whole section and does not load Firebase. Release builds
// connect to production (`argotty-sync.navii.online`).
// Firebase (`syncAuth.ts`) is loaded only when this page is built (it is heavy, so not on the startup path).

import { invoke } from "@tauri-apps/api/core";
import { SYNC_URL, forgetSyncState, legalPageUrl, loadLastSynced, onSyncStatus, requestSync, syncAvailable, type SyncFailure, type SyncStatus } from "./cloudSync";
import { i18n } from "./i18n";
import { draw as drawMemory, initMemoryPanel } from "./memoryPanel";
import { forgetPlan, initPlanPanel, planIsBought, refreshPlan } from "./planPanel";
import { askSpaceForget, askSpaceSync } from "./spaceAsk";
import { SPACE_ON } from "./spaceGate";

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

type Auth = typeof import("./syncAuth");

function note(text: string): void {
  const row = el("account-note");
  if (!row) return;
  row.textContent = text;
  row.classList.toggle("hidden", text === "");
}

function show(which: "signed-out" | "unverified" | "signed-in"): void {
  for (const id of ["signed-out", "unverified", "signed-in"] as const) {
    const group = el(`account-${id}`);
    if (group) group.hidden = id !== which;
  }
  const del = el("account-delete-row");
  if (del) del.hidden = which === "signed-out";
  // The consent card is shown by "create account": fold it on leaving the signed-out state (hidden on return too).
  const legal = el("account-legal");
  if (legal && which !== "signed-out") legal.hidden = true;
}

/** Failure reason → dictionary key. Keys are spelled out: building them would make the dictionary check count
 *  unused keys. */
const SYNC_ERROR: Record<SyncFailure, string> = {
  network: "settings.account.sync_error.network",
  unauthorized: "settings.account.sync_error.unauthorized",
  email_not_verified: "settings.account.sync_error.email_not_verified",
  too_many_profiles: "settings.account.sync_error.too_many_profiles",
  too_large: "settings.account.sync_error.too_large",
  server: "settings.account.sync_error.server",
  local: "settings.account.sync_error.local",
};

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(i18n.getActiveLanguage(), { dateStyle: "short", timeStyle: "short" });
}

function renderStatus(s: SyncStatus): void {
  const line = el("account-sync-status");
  const button = el<HTMLButtonElement>("btn-account-sync");
  if (!line) return;
  line.classList.toggle("error", s.kind === "error");
  if (button) button.disabled = s.kind === "running";
  if (s.kind === "running") line.textContent = i18n.t("settings.account.syncing");
  else if (s.kind === "error") line.textContent = i18n.t(SYNC_ERROR[s.reason]);
  else if (s.lastSyncedAt > 0) line.textContent = i18n.t("settings.account.last_synced", { time: formatTime(s.lastSyncedAt) });
  else line.textContent = i18n.t("settings.account.never_synced");
}

/** While a button is busy, disable all buttons of its group (no double sign-up). */
async function busy(group: string, work: () => Promise<void>): Promise<void> {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(`#account-${group} button`)];
  for (const b of buttons) b.disabled = true;
  try {
    await work();
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

/** Deleting the account: a dialog that asks for the password. The server goes first (it ends the support plan and
 *  refuses this account from then on, so no computer syncs an empty space), then the sign-in. If it stops in
 *  between, doing it again finishes it. Files on this computer are not touched. */
function wireDelete(auth: Auth): void {
  const dialog = el<HTMLDialogElement>("account-delete-dialog");
  const password = el<HTMLInputElement>("account-delete-password");
  const error = el("account-delete-error");
  const confirm = el<HTMLButtonElement>("btn-account-delete-confirm");
  const cancel = el<HTMLButtonElement>("btn-account-delete-cancel");
  if (!dialog || !password || !error || !confirm || !cancel) return;
  let working = false;
  const say = (text: string): void => {
    error.textContent = text;
    error.hidden = text === "";
  };
  const close = (): void => {
    if (!working) dialog.close();
  };
  el("btn-account-delete")?.addEventListener("click", () => {
    say("");
    note("");
    password.placeholder = i18n.t("settings.account.password");
    const plan = el("account-delete-plan");
    if (plan) plan.hidden = !planIsBought();
    dialog.showModal();
    password.focus();
  });
  cancel.addEventListener("click", close);
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener("cancel", (e) => {
    if (working) e.preventDefault(); // Esc
  });
  dialog.addEventListener("close", () => (password.value = ""));
  password.addEventListener("keydown", (e) => {
    if (!e.isComposing && e.key === "Enter") {
      e.preventDefault();
      confirm.click();
    }
  });

  const run = async (): Promise<void> => {
    let verified: boolean;
    try {
      verified = await auth.confirmPassword(password.value);
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      const wrong = code === "auth/invalid-credential" || code === "auth/wrong-password";
      return say(wrong ? i18n.t("settings.account.delete_wrong_password") : auth.authMessage(e));
    }
    try {
      if (verified) {
        const res = await fetch(`${SYNC_URL}/v1/account`, { method: "DELETE", headers: { Authorization: `Bearer ${await auth.idToken()}` } });
        if (!res.ok) throw new Error(`DELETE /v1/account: ${res.status}`);
        await invoke("memory_delete", { email: (await auth.currentAccount())?.email ?? "", idToken: await auth.idToken() });
      }
      await auth.deleteSignIn();
    } catch (e) {
      console.error("[account] not deleted:", e);
      return say(i18n.t("settings.account.delete_failed"));
    }
    await forgetSyncState();
    await askSpaceForget();
    dialog.close();
    note(i18n.t("settings.account.deleted"));
  };
  confirm.addEventListener("click", () => {
    if (working) return;
    if (password.value === "") return password.focus();
    say("");
    working = true;
    confirm.disabled = cancel.disabled = password.disabled = true;
    void run()
      .catch((e) => (console.error(e), say(i18n.t("settings.account.delete_failed"))))
      .finally(() => {
        working = false;
        confirm.disabled = cancel.disabled = password.disabled = false;
      });
  });
}

/** Once, when the settings screen is built. Does nothing without sync. */
export function initAccountPanel(onProfilesSynced: () => void): void {
  const section = el("account-section");
  if (!section || !syncAvailable()) return;
  section.hidden = false;
  const nav = el("settings-nav-account");
  if (nav) nav.hidden = false; // the "Account" entry in the left list, only in builds with sync
  // Terms and privacy: the language is taken at click time (so it matches after switching in the settings window).
  for (const page of ["terms", "privacy"] as const) {
    el(`btn-account-${page}`)?.addEventListener("click", () => {
      void invoke("open_link", { url: legalPageUrl(page, i18n.getActiveLanguage()) }).catch(console.error);
    });
  }
  void import("./syncAuth").then((auth) => {
    initPlanPanel(auth.idToken);
    if (import.meta.env.DEV) void import("./planPreview").then((m) => m.addPlanPreview(section));
    initMemoryPanel(async () => (await auth.currentAccount())?.email ?? null);
    wire(auth, onProfilesSynced);
  });
}

function wire(auth: Auth, onProfilesSynced: () => void): void {
  const email = el<HTMLInputElement>("account-email");
  const password = el<HTMLInputElement>("account-password");

  /** If a field is empty, focus it and return null. No message: what is missing is visible. */
  const credentials = (): { email: string; password: string } | null => {
    const e = email?.value.trim() ?? "";
    const p = password?.value ?? "";
    if (e === "") {
      email?.focus();
      return null;
    }
    if (p === "") {
      password?.focus();
      return null;
    }
    return { email: e, password: p };
  };

  const placeholders = (): void => {
    if (email) email.placeholder = i18n.t("settings.account.email");
    if (password) password.placeholder = i18n.t("settings.account.password");
  };
  placeholders();
  email?.addEventListener("focus", placeholders); // so they match after a language switch
  password?.addEventListener("focus", placeholders);

  // Eye button: show / hide on each press. Focus stays in the field (so typing can continue).
  const toggle = el<HTMLButtonElement>("btn-account-password-toggle");
  const reveal = (shown: boolean): void => {
    if (password) password.type = shown ? "text" : "password";
    toggle?.setAttribute("aria-pressed", String(shown));
  };
  toggle?.addEventListener("mousedown", (e) => e.preventDefault());
  toggle?.addEventListener("click", () => reveal(password?.type === "password"));

  // Log in: first undo what "create account" showed (visible password, consent card).
  el("btn-account-login")?.addEventListener("click", () => {
    reveal(false);
    const legal = el("account-legal");
    if (legal) legal.hidden = true;
    const c = credentials();
    if (!c) return;
    void busy("signed-out", async () => {
      try {
        await auth.logIn(c.email, c.password);
        // Not waited for: the memory row says how it goes.
        const account = await auth.currentAccount();
        if (account?.verified) void invoke("memory_resume", { email: account.email, password: c.password }).catch((e) => console.error("[memory] not resumed:", e));
        if (password) password.value = "";
        reveal(false);
        note("");
      } catch (e) {
        note(auth.authMessage(e));
      }
    });
  });
  password?.addEventListener("keydown", (e) => {
    if (!e.isComposing && e.key === "Enter") el("btn-account-login")?.click();
  });

  // Create account: shows the consent text (terms and privacy). If a field is empty, show it and focus the
  // empty field.
  el("btn-account-signup")?.addEventListener("click", () => {
    const legal = el("account-legal");
    if (legal) legal.hidden = false;
    reveal(true); // seen once before creating (instead of a confirmation field)
    note("");
    const c = credentials();
    if (!c) return;
    void busy("signed-out", async () => {
      try {
        await auth.signUp(c.email, c.password);
        if (password) password.value = "";
        reveal(false);
        note("");
      } catch (e) {
        note(auth.authMessage(e));
      }
    });
  });

  el("btn-account-reset")?.addEventListener("click", () => {
    const e = email?.value.trim() ?? "";
    if (e === "") {
      email?.focus();
      return;
    }
    void busy("signed-out", async () => {
      try {
        await auth.resetPassword(e);
        note(i18n.t("settings.account.reset_sent", { email: e }));
      } catch (err) {
        note(auth.authMessage(err));
      }
    });
  });

  el("btn-account-resend")?.addEventListener("click", () => {
    void busy("unverified", async () => {
      try {
        await auth.resendVerification();
        note(i18n.t("settings.account.resent"));
      } catch (e) {
        note(auth.authMessage(e));
      }
    });
  });

  el("btn-account-verified")?.addEventListener("click", () => {
    void busy("unverified", async () => {
      try {
        if (await auth.checkVerified()) {
          note("");
          await signedIn();
        } else {
          note(i18n.t("settings.account.not_verified_yet"));
        }
      } catch (e) {
        note(auth.authMessage(e));
      }
    });
  });

  const logOut = (): void => {
    void (async () => {
      await auth.logOut();
      await invoke("memory_logout").catch(console.error);
      await forgetSyncState();
      await askSpaceForget(); // the main window forgets (`spaceAsk.ts`)
      note("");
    })();
  };
  el("btn-account-logout")?.addEventListener("click", logOut);
  el("btn-account-logout-unverified")?.addEventListener("click", logOut);

  wireDelete(auth);

  el("btn-account-sync")?.addEventListener("click", () => {
    void requestSync().then(onProfilesSynced);
  });

  let shownUid: string | null = null;
  const signedIn = async (): Promise<void> => {
    show("signed-in");
    const account = await auth.currentAccount();
    if (!account) return;
    const shown = el("account-email-shown");
    if (shown) shown.textContent = account.email;
    await loadLastSynced(account.uid);
    void refreshPlan();
    if (shownUid !== account.uid) {
      shownUid = account.uid;
      void drawMemory().catch(console.error); // it depends on whose account this is
      await requestSync(); // right after logging in, or opening this screen
      onProfilesSynced();
      // Space once too: the main window runs it (`spaceAsk.ts`; running it here would make two).
      if (SPACE_ON) void askSpaceSync();
    }
  };

  onSyncStatus(renderStatus);
  auth.onAccount((account) => {
    if (!account) {
      shownUid = null;
      forgetPlan();
      show("signed-out");
      return;
    }
    if (!account.verified) {
      show("unverified");
      const text = el("account-unverified-text");
      if (text) text.textContent = i18n.t("settings.account.check_mail", { email: account.email });
      return;
    }
    void signedIn();
  });
}
