# Argotty plugins (API 1)

A plugin is a folder you put on your own machine. Argotty reads it only when you turn it on.
This page is the whole contract: what is written here stays as it is; later versions only add to it.

> **A plugin runs inside Argotty's terminal window and can do anything Argotty can**, including typing
> into your shells. There is no store and nothing is downloaded: write plugins yourself (or have your
> agent write them) and turn on only what you put there.

## Where it goes

```
~/.argo/plugins/<name>/
  plugin.toml
  main.js
```

`<name>` is the folder's name: no `/ \ : * ? " < > |`, not starting with `.`.
The folder may be a symbolic link, so a plugin can live in a repository of yours and be linked from here.

`plugin.toml`:

```toml
description = "One line shown in Settings"   # optional
api = 1                                      # required; a plugin with another number is not loaded
```

`main.js` is an ES module, at most 1 MB, with a default export that receives the entrance:

```js
export default function (argotty) {
  // set things up here
}
```

It is called when the plugin is loaded. If it throws, that plugin is skipped, the reason is shown in
Settings → Plugins, and everything else runs.

### Cleaning up

A plugin can be unloaded at any time: when you turn it off, and before every reload. Argotty then removes
everything the plugin registered through `argotty` (its listeners, its screen effects, its live
backgrounds, a pulse in progress), whether or not the plugin does anything about it.

What the plugin made by itself — a timer, an element it added to the page — is the plugin's to remove.
Return a function for that, and it is called once when the plugin is unloaded:

```js
export default function (argotty) {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}
```

The default export may be `async`; Argotty does not wait for it. A cleanup function that arrives after
the plugin was already unloaded is called right then.

## Turning it on

Plugins come with Argotty's support plan: sign in under Settings → Account first. Once the plan has been
confirmed, plugins keep working offline for up to 30 days. When the plan ends they are no longer loaded;
your files and settings stay as they are.

Settings → Plugins: turn on **Enable** (off by default), then the plugin itself. Both take effect at
once. Plugins are loaded when Argotty starts, when you change these switches, and when you press
**Reload** — which is what to press after editing `main.js`. Argotty does not watch the folder.

Loading is always the same thing: every plugin is unloaded, then the ones that are on are loaded again.

In `~/.argo/config.toml` this is `pluginsEnabled = true` and `plugins = ["<name>", …]`.

## The entrance: `argotty`

| | |
|---|---|
| `argotty.api` | `1` |
| `argotty.plugin` | this plugin's name |

### `argotty.effect` — Screen Effects

A screen effect lays lines over the terminal, and can turn the picture into one colour. One is these values:

| field | range | meaning |
|---|---|---|
| `scanline` | 0–1 | how dark the horizontal lines are |
| `scanlineSize` | 1–12 (px) | height of one line pair |
| `mask` | 0–1 | strength of the vertical R/G/B grille |
| `maskSize` | 1–24 (px) | width of one R/G/B triple |
| `vignette` | 0–1 | how dark the corners get |
| `tint` | 0–1 | how far the picture is turned into one colour (each pixel keeps its brightness). 1 is exact; below 1 is an approximation (the colour is drawn with CSS's built-in filters, which cannot mix the picture with its original) |
| `tintColor` | `#rrggbb` | that colour |

A number outside its range is held to the range, and a colour in any other form is ignored; a field you
leave out draws nothing. The colour is applied to the terminal only: a background image behind it keeps
its colours.

- `argotty.effect.addPreset(name, values, label?)` → `boolean`
  Adds an effect to the list in Settings → Screen Effects. `name` is lower-case letters, digits and `-`
  (at most 32, and not a built-in one: `scanlines`, `phosphor-green`, `phosphor-amber`); `label` is what the list shows:
  one string for every language, or one per language — `{ en: "CRT", ja: "ブラウン管" }` (a language not given
  shows `en`; without `en`, the name). Returns `false` when the
  name is refused — including when another plugin already added a preset of that name. The preset exists
  while the plugin is loaded: with the plugin off, a setting that names it draws nothing, and Settings says why.
- `argotty.effect.values()` → the values in effect (all zero-like when screen effects are off).
- `argotty.effect.pulse(values, ms)`
  Lays `values` over the current ones for `ms` milliseconds (at most 5000), then goes back to the setting.

### `argotty.backdrop` — Live Backgrounds

A live background is small things falling slowly behind the text: over the background image, under the
dimming that keeps the text readable. One is these values; Argotty does the drawing:

| field | range | meaning |
|---|---|---|
| `shape` | `"petal"`, `"dot"`, `"streak"` | what falls, and how it moves: a petal drifts sideways and turns, a dot sways from side to side, a streak falls straight |
| `color` | `#rrggbb` | its colour |
| `count` | 1–60 | how many |
| `size` | [1–40, 1–40] (px) | how big; for a streak, how long |
| `duration` | [0.3–60, 0.3–60] (s) | how long one takes from top to bottom |
| `drift` | [−300–300, −300–300] (px) | how far it moves sideways (a dot: how far it sways; a streak: unused) |
| `spin` | [0–1080, 0–1080] (degrees) | how far a petal turns; each one picks its own direction |
| `opacity` | [0–0.8, 0–0.8] | how strong |

A field written `[smallest, largest]` gives each piece its own value from that range; a single number
means exactly that. A number outside its range is held to the range, a pair given the wrong way round is
turned round, and a field in any other form is ignored. A field you leave out takes the default: white
dots, `count` 20, `size` [3, 5], `duration` [12, 20], no `drift` or `spin`, `opacity` [0.3, 0.5].

Where the pieces fall is decided by the preset's name, so they do not jump when the window is opened
again. Live backgrounds stop while the window is hidden, and do not appear at all when the system is set
to reduce motion — Argotty handles both.

- `argotty.backdrop.addPreset(name, values, label?)` → `boolean`
  Adds a live background to the list in Settings → Screen Effects → Live Background. The rules for
  `name` and `label` are those of `argotty.effect.addPreset` (the built-in one is `sakura`). The preset
  exists while the plugin is loaded: with the plugin off, a setting that names it shows nothing, and
  Settings says why.

### `argotty.on(name, fn)` — things the terminal tells you

Returns a function that stops listening.

| name | `fn` receives | when |
|---|---|---|
| `"bell"` | `{ pane }` | a pane rang the bell (BEL) |
| `"notify"` | `{ pane, text }` | a program in a pane sent a notification (OSC 9 / 777 / 99) |
| `"cwd"` | `{ pane, cwd }` | a pane's directory changed |
| `"tab"` | `{ number }` | another tab was selected |

`pane` is an id like `shell-1`; treat it as an opaque string.
A handler that throws does not stop the other handlers.

## Samples

`docs/plugins/` in the repository — copy a folder into `~/.argo/plugins/`:

- `bell-glitch` — the scanlines flare for a moment on a bell.
- `crt-on` — the screen switches on like an old tube when Argotty starts.
- `ink-splash` — India ink is thrown at the screen on a bell, or when you ask (`printf '\e]9;ink\a'`).

A look that is only values does not need a plugin: see [EFFECTS.md](EFFECTS.md) (`crt`, `snow` and `rain` are there).

## Not in API 1

Footer items, panels in the sidebar, a start-up or closing screen, commands and keys. They are planned;
nothing here promises their shape.

Typing into a pane is **not planned**. What a plugin types would reach the shell exactly like what you
type, so nothing — not the shell, not an audit log — could tell the two apart. To run something when a
shell starts, use the shell's own start-up file.

Reaching into Argotty's own modules or DOM from a plugin works today and is outside this contract:
it breaks whenever Argotty changes inside.
