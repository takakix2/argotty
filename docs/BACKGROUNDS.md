# Background pictures

Argotty shows the pictures in `~/.argo/space/argotty/backgrounds/` (jpg, png, gif, webp) in
Settings → Terminal. Add your own with + there, or put files in the folder. On a Mac, + also
takes HEIC and writes it as a JPEG; a HEIC put in the folder by hand is not listed, because the other systems cannot
show it. Three samples are written the first time, when there is no folder yet:

| File | Source | Terms |
|---|---|---|
| `deep-field.jpg` | <https://images.nasa.gov/details/hubble-sees-a-legion-of-galaxies_25608651281_o> — credit: NASA / ESA (Hubble) | NASA media |
| `sakura-canopy.jpg` | <https://commons.wikimedia.org/wiki/File:Sakura_in_Yoyogi_Park_Tokyo_20170403.jpg> | CC0 |
| `snow-branches.jpg` | <https://commons.wikimedia.org/wiki/File:Lots_of_trees_with_snow.jpg> | CC0 |

The copies that ship are in `src-tauri/backgrounds/`, cropped or resized to at most 1920px wide. They are
placeholders: replacing one is the file, its name in `background_images.rs` and this table.
