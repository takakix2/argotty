# Bundled fonts

| File | Font | Licence |
|---|---|---|
| `SarasaTermJ-Regular.subset.woff2`, `SarasaTermJ-Bold.subset.woff2` | Sarasa Term J (subset), https://github.com/be5invis/Sarasa-Gothic | SIL Open Font License 1.1 — `LICENSE-SarasaGothic.txt` |
| `SymbolsNerdFontMono-Regular.woff2` | Symbols Nerd Font Mono, Nerd Fonts v3.5.1, https://github.com/ryanoasis/nerd-fonts | MIT — `LICENSE-NerdFonts.txt`; each icon set keeps its own licence — the table in `README-NerdFontsSymbols.md` |

## Where they come from

- **Symbols Nerd Font Mono**: `NerdFontsSymbolsOnly.zip` from the v3.5.1 release
  (sha256 `fdca3682534f6f65e1ccb2345b0362ccf67d9b8eca7c8025330946e93e2473bc`, as GitHub lists it).
  `SymbolsNerdFontMono-Regular.ttf` was converted to woff2 with fontTools (`ttLib.woff2 compress`) —
  no glyph removed (10,627 glyphs before and after). sha256 of the woff2: `b9e4e6812ea40d1a4679ecc349a74d38792acc8382f235c30b69a820bfef4109`.
  `LICENSE-NerdFonts.txt` and `README-NerdFontsSymbols.md` are the `LICENSE` and `README.md` from the same zip.
- **Sarasa Term J**: subset kept from the mobile app's split (2026-10-16). `LICENSE-SarasaGothic.txt` is the
  repository's `LICENSE` as of 2026-11-20.

The symbols font holds only Private Use Area code points (icons), so it never changes how letters or
Japanese are drawn: in a font stack it sits between the chosen font and Sarasa.
