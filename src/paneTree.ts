// paneTree.ts: the types of the tree of tabs and recursive splits, and helpers that do not touch state.

// ─── Tree Model ───────────────────────────────────────
export type SplitDir = "row" | "col"; // row = side by side (vertical divider), col = stacked (horizontal divider)

export interface LeafNode {
  kind: "leaf";
  el: HTMLElement; // .pane-leaf
  body: HTMLElement; // .pane-body (where xterm mounts)
  header: HTMLElement; // .pane-header .pane-title
  sessionId: string;
  parent: SplitNode | null;
}

export interface SplitNode {
  kind: "split";
  el: HTMLElement; // .pane-split
  dir: SplitDir;
  a: PaneNode;
  b: PaneNode;
  gutter: HTMLElement;
  parent: SplitNode | null;
  frac: number; // share of side a (0..1, default 0.5)
}

export type PaneNode = LeafNode | SplitNode;

/** One tab = one split tree. */
export interface PaneTab {
  id: string; // tab id (reuses the session id of its first pane)
  number: number; // display number (Shell N)
  wrapper: HTMLElement; // .pane-tabroot
  root: PaneNode;
  activeLeaf: LeafNode; // the leaf last focused in this tab
}

// ─── Helpers ──────────────────────────────────────────
export function getHost(): HTMLElement | null {
  return document.getElementById("terminal-container");
}

/** Applies a split's share `frac` to the flex of its children. */
export function applySplitFrac(split: SplitNode): void {
  const f = Math.max(0.1, Math.min(0.9, split.frac));
  split.a.el.style.flexGrow = String(f);
  split.b.el.style.flexGrow = String(1 - f);
  split.a.el.style.flexBasis = "0";
  split.b.el.style.flexBasis = "0";
}

export function collectLeaves(node: PaneNode | null, acc: LeafNode[] = []): LeafNode[] {
  if (!node) return acc;
  if (node.kind === "leaf") {
    acc.push(node);
  } else {
    collectLeaves(node.a, acc);
    collectLeaves(node.b, acc);
  }
  return acc;
}

export function firstLeaf(node: PaneNode): LeafNode {
  let cur = node;
  while (cur.kind === "split") cur = cur.a;
  return cur;
}

export function replaceChildInParent(parent: SplitNode, oldChild: PaneNode, newChild: PaneNode): void {
  if (parent.a === oldChild) parent.a = newChild;
  else parent.b = newChild;
}
