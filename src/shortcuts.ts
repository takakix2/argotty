// shortcuts.ts: dispatch of the standard terminal actions. Connects the results of keymap.ts to handlers and
// intercepts them in a single capture-phase keydown listener on window (before they reach xterm).
import { sessions, activeSessionId } from "./session";
import { copySelection, pasteToTerminal } from "./clipboard";
import { addTab } from "./tabs";
import { closeActiveTab, focusTabByNumber, focusTabByOffset, moveActiveTab, toggleFooter } from "./panes";
import { adjustFontSize } from "./settings";
import { openSettings } from "./settingsEntry";
import { isGoToTab, resolveShortcut, type ShortcutAction } from "./keymap";
import { keybindOverrides } from "./keybind";
import { toggleSearch } from "./search";
import { isMac } from "./platform";
import { adjustBoardFontSize, focusGit, isPointerOverBoard, toggleBoard } from "./board";
import { spaceTakesShortcut } from "./boardSpace";

/** Do not intercept shortcuts while typing in a form field (inputs and selects in settings). */
function isEditingField(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!node) return false;
  // xterm's hidden helper <textarea> receives the terminal's own keys; it is not a settings form. Without this
  // exception the capture listener would bail out whenever the terminal has focus, and Cmd+C (copy), paste,
  // zoom and tab switching would fall through to xterm.
  if (node.classList?.contains("xterm-helper-textarea")) return false;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable;
}

/** Runs an action. True if it was handled (the caller then calls preventDefault). */
function dispatch(action: ShortcutAction): boolean {
  const session = sessions.get(activeSessionId);
  if (isGoToTab(action)) {
    focusTabByNumber(Number(action.slice("goToTab".length))); // ⌘1〜9 / Alt+1〜9
    return true;
  }
  switch (action) {
    case "copy": {
      // Without a selection, fall through to the default (Ctrl+C reaches the shell as an interrupt).
      if (!session || !session.terminal.getSelection()) return false;
      copySelection(session).catch(console.error);
      return true;
    }
    case "paste":
      if (!session) return false;
      pasteToTerminal(session).catch(console.error);
      return true;
    case "selectAll":
      if (!session) return false;
      session.terminal.selectAll();
      return true;
    case "newTab":
      addTab().catch(console.error);
      return true;
    case "closeTab":
      closeActiveTab();
      return true;
    case "nextTab":
      focusTabByOffset(1);
      return true;
    case "prevTab":
      focusTabByOffset(-1);
      return true;
    case "moveTabLeft":
      moveActiveTab("left");
      return true;
    case "moveTabRight":
      moveActiveTab("right");
      return true;
    case "zoomIn":
      // Over the board, only the board's text; the terminal's is left alone.
      if (isPointerOverBoard()) adjustBoardFontSize(1);
      else adjustFontSize(1);
      return true;
    case "zoomOut":
      if (isPointerOverBoard()) adjustBoardFontSize(-1);
      else adjustFontSize(-1);
      return true;
    case "zoomReset":
      if (isPointerOverBoard()) adjustBoardFontSize("reset");
      else adjustFontSize("reset");
      return true;
    case "find":
      if (!session) return false;
      toggleSearch(session.terminal); // closes it if open
      return true;
    case "toggleBoard":
      toggleBoard();
      return true;
    case "toggleFooter":
      toggleFooter();
      return true;
    case "focusGit":
      focusGit();
      return true;
    case "openSettings":
      openSettings();
      return true;
  }
}

/** Enables the standard shortcuts. Register before installPaneKeybindings in panes.ts. */
export function installShortcuts(): void {
  const mac = isMac();
  window.addEventListener(
    "keydown",
    (e) => {
      if (isEditingField(e.target)) return;
      if (spaceTakesShortcut(e)) return; // copy and paste on the space tab (⌘C / ⌘V / ⌘A) go to the tab, not the terminal (`boardSpace.ts`)
      const action = resolveShortcut(e, mac, keybindOverrides()); // [keybind] in config.toml wins
      if (!action) return;
      if (dispatch(action)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true, // capture: take it before xterm and the panes
  );
}
