# Argotty

**A terminal, not a shell.** Argotty owns a PTY and draws it with xterm.js — your own
shell (`hsh`, `bash`, `zsh`, `fish`, …) runs inside it. macOS, Linux and Windows.

## Features

- **A real PTY.** New panes start your `$SHELL` (`portable-pty`; ConPTY on Windows).
  Full-screen TUIs (`vim`, `htop`, `top`) work. `exit` closes the pane, and the window when it
  is the last one — the same as any other terminal. Set `defaultShell` in
  `~/.argo/config.toml` to start something other than `$SHELL`.
- **No in-app ssh.** Type `ssh` in the PTY like you would anywhere else.
- **Sessions that outlive the window** are [`berthd`](https://github.com/takakix2/berthd)'s
  job, not the app's — install it separately and run `berth` inside a pane. Closing Argotty
  then leaves the session running.
- **Panes and tabs** — split, focus, resize, zoom, rotate.
  📌 **The key bindings are listed in the app**: Settings → **Help**. They are not copied
  here on purpose — the wiring lives in `src/keymap.ts` and `src/panes.ts`, and a third
  hand-written copy would be the one that rots.
- **What runs where** — each tab shows its pane's directory; OSC 2 titles and the foreground
  process name show in the pane header and the footer.
- **A board beside the panes** — a sidebar showing the active pane's section of `~/.argo/BOARD.md` (its key
  is in Settings → Help, like the others). Output scrolls away; the board stays. See [The board](#the-board).
- **Themes and fonts** — Lethe, Light, Classic, Nord, Tokyo Night (`src/themes.ts`).

## The board

One file, `~/.argo/BOARD.md`, with a section per pane. Argotty keeps each section's heading (the pane's
number and place); what goes under it is written with **`argotty-board`**, which ships with the app and is
on the `PATH` of every pane:

```sh
argotty-board set      # replace this pane's section with stdin
argotty-board get      # print it
argotty-board clear    # empty it (the heading stays)
argotty-board path     # the board file in use
```

- **Write state, not a log.** `set` replaces the whole section: what is being done, what was decided, what
  is needed from the person. A board that is only appended to scrolls away like the output it replaces.
- **A command for the person to run** goes in a ```` ```sh ```` block; the board gives it a **Copy**
  button, which leaves out the trailing newline so pasting never runs it.
- **A diagram** goes in a ```` ```mermaid ```` block and is drawn in the terminal's colours; its Copy button
  copies the source. The board never loads anything from outside, so a diagram with images or `url()` stays text.
- **A picture** on this computer is shown with `![what it is](/full/path.png)` (`~/` works too; put a path with
  spaces in `<...>`). PNG, JPEG, WebP and GIF, up to 30 MB. Click it to enlarge; made again under the same name, it
  is shown again. Pictures from the web are not loaded: the text stays, with the reason.
- Agents and people both write this way. Every writer takes a lock and touches only its own pane's section,
  so two agents writing at once both keep what they wrote. Do not edit `BOARD.md` in an editor while
  Argotty is running: an editor does not take the lock.
- Each pane gets `ARGOTTY_PANE` (its section) and `ARGOTTY_BOARD` (the file). Asking an agent is one line:
  *"keep your status in the board with `argotty-board set`."*

## Tabs that follow the directory

A tab shows its pane's directory. On macOS and Linux Argotty reads it from the shell's process, so there is
nothing to set up. Windows gives no way to read it, and tabs there show a ship and a number — unless the shell says
where it is. Argotty listens for the two usual ways (OSC 7, and the OSC 9;9 form Windows Terminal
documents) and puts nothing into your shell: add the line yourself if you want it. The same line is in
the app, in Settings → Help, with a Copy button.

PowerShell — `$PROFILE`:

```powershell
function prompt { $loc = $executionContext.SessionState.Path.CurrentLocation; $osc = if ($loc.Provider.Name -eq "FileSystem") { "$([char]27)]9;9;`"$($loc.ProviderPath)`"$([char]27)\" }; "${osc}PS $loc$('>' * ($nestedPromptLevel + 1)) " }
```

fish sends it on its own. Where Argotty can read the process (macOS, Linux), that stays the source and
this line changes nothing.

## Windows: PowerShell 7 rather than Windows PowerShell 5.1

On Windows a new pane starts `powershell.exe` — Windows PowerShell 5.1, which Microsoft has deprecated
(Windows 11 26H2 and Windows Server 2025 are the last to include it by default). Its line editor,
PSReadLine 2.0.0, remembers where the prompt was and does not move it when a change of width rewraps the lines
above: widen the window and press ↑, and the recalled line is drawn in the wrong place, over earlier output.
This happens with Windows' own console host too, so it is not Argotty's to fix. PowerShell 7 (`pwsh`, PSReadLine 2.4) redraws correctly. To start it in every new
pane, put this in `~/.argo/config.toml`:

```toml
defaultShell = "pwsh.exe"
```

⚠️ PowerShell 7 reads a different profile from Windows PowerShell 5.1 (`Documents\PowerShell\` rather than
`Documents\WindowsPowerShell\`). If you added the `prompt` line from [Tabs that follow the directory](#tabs-that-follow-the-directory)
for 5.1, add it again to pwsh's `$PROFILE` — run `$PROFILE` inside pwsh to see where that is. Without it the
tabs go back to `Shell N` and the board's git tabs say the pane is outside a repository.

## Development

Requires [Bun](https://bun.sh/) and [Rust](https://www.rust-lang.org/).

```bash
bun install

# dev server (fixed at port 1428)
bun tauri dev

# Rust tests
cargo test --manifest-path src-tauri/Cargo.toml --workspace

# frontend tests, type check + build
bun test
bun run build

# release bundle (.deb / .rpm / .AppImage, .app / .dmg, .msi / .exe), without the key that signs updates
bun tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

## Support

Argotty is supportware: the terminal is free, and support keeps it going.

- **[Support plan](https://argotty.navii.online/#pricing)** ($3 a month or $30 a year, ¥300 or ¥3,000 in Japan, from Settings → Account):
  plugins, and 20 GB of space.
- **[GitHub Sponsors](https://github.com/sponsors/takakix2)**: a way to support the work. It does
  not unlock anything in the app.

## License

The source code is licensed under the [Apache License 2.0](LICENSE). The name "Argotty" and the ship
icon are treated separately: the license does not grant their use (section 6), so give a modified build
its own name and icon.

Third-party software, fonts and sample pictures keep their own terms: see
`public/THIRD-PARTY-NOTICES.md`, `public/fonts/` and `docs/BACKGROUNDS.md`.
