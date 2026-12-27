# navii-sync (client)

The library and its command. The command keeps one folder
of Markdown in step between machines, end-to-end encrypted, with no window.

```sh
navii-sync setup <folder> --create   # first time: new account, then the folder
navii-sync setup <folder>            # other machines: asks for the recovery phrase
navii-sync status                    # where things stand (does not ask the server)
navii-sync sync                      # one round
navii-sync run                       # keep in step
navii-sync service install           # have `run` start at login
```

The first machine's `setup` prints the recovery phrase; the others ask for it. `--server <url>` points
somewhere else than the default. One process at a time writes the record (`run` and `sync` exclude each other).

The work is in the library (`src/lib.rs`), which neither prints nor prompts and reports through `Event`;
`src/main.rs` is only the command. A window would sit on the same calls.

- To move to another folder: `folder <folder>` shows how it differs from what was synced and changes
  nothing; add `--keep-folder` or `--keep-synced` to say which side wins.
- `MEMORY*.md` (an index each machine builds itself) is never sent, received or deleted.
- **Do not point it at a folder another sync already handles.** Try it on a copy first.
- Only `*.md` outside hidden directories. Symlinks are not followed.
- Settings, refresh token and phrase: `~/.config/tabula-memory-sync/` (owner-only on Unix).
- On a conflict the local copy goes to `<folder>/.tabula/conflicts/` and the received one is written.
- When most files vanish at once nothing is sent (`sync --allow-mass-delete` to send it anyway).
- A new machine only signs in: the recovery phrase is kept on the server, locked with the password
  (Argon2id). If that does not open (the password was reset), it asks for the phrase.
- `logout` forgets the sign-in, the phrase and the sync record; `delete-account` also removes what the
  server holds. Files stay on every machine.
