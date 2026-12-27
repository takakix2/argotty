# Effect files

A screen effect or a live background can be one small file of values:
`~/.argo/space/argotty/effects/<name>.toml` (`$ARGOTTY_SPACE/argotty/effects/` in a pane). The folder is in the
space, so the file reaches your other computers when you are signed in. Argotty does the drawing: a file holds no
code and no CSS.

- The file name is the preset's name: lower-case letters, digits and `-`, at most 32. A built-in name is ignored.
- `type` is `"effect"` or `"backdrop"`. `label` is the name the list shows: a string, or `{ en = "…", ja = "…" }`.
- The other keys are the values of `argotty.effect` / `argotty.backdrop` in [PLUGINS.md](PLUGINS.md), with the same
  ranges. A range is `[smallest, largest]`.
- Argotty picks up a new or changed file while it is running. Choose it in Settings → Screen Effects.
- A live background can bring its picture — a scene:
  - `image` is the name of a picture in `argotty/backgrounds/` ([BACKGROUNDS.md](BACKGROUNDS.md)). It is shown instead of
    the one chosen in Settings, and stays when the system is set to reduce motion. If this computer does not have it,
    the one chosen in Settings is shown.
  - `dim` (0–1) is how much the picture is covered with the terminal's background colour, instead of Background Dim.
    What falls is drawn over the cover, so snow can be seen on a bright picture. It works without `image` too.
- If a plugin adds a preset of the same name, the file wins.

Samples in [`docs/effects/`](effects/): `crt`, `snow`, `rain`, and the scenes `snowy-woods` and `blossom-canopy`, which use the
sample pictures. Argotty writes them into the folder the first time, when there is no folder yet; one you remove stays
removed.

```toml
type = "effect"
label = { en = "CRT", ja = "ブラウン管" }
scanline = 0.25
mask = 0.16
vignette = 0.18
```
