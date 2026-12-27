use super::*;

fn tmp() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

fn put(d: &Path, rel: &str, body: &str) {
    let p = resolve(d, rel).unwrap();
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, body).unwrap();
}

fn read(d: &Path, rel: &str) -> String {
    fs::read_to_string(resolve(d, rel).unwrap()).unwrap()
}

#[test]
fn a_taken_name_is_numbered_case_ignored_and_a_folder_as_a_whole() {
    let t = tmp();
    let d = t.path();
    put(d, "shot.png", "1");
    put(d, "kit.v2/a.txt", "x");
    assert_eq!(unique_rel(d, "free.png", false), "free.png");
    assert_eq!(unique_rel(d, "shot.png", false), "shot (2).png");
    assert_eq!(unique_rel(d, "SHOT.png", false), "SHOT (2).png", "case does not make a second name");
    put(d, "shot (2).png", "2");
    assert_eq!(unique_rel(d, "shot.png", false), "shot (3).png");
    assert_eq!(unique_rel(d, "kit.v2", true), "kit.v2 (2)", "a folder's dot is not an extension");
}

#[test]
fn dropping_a_file_with_a_taken_name_keeps_both() {
    let t = tmp();
    let src = tmp();
    put(t.path(), "shot.png", "old");
    fs::write(src.path().join("shot.png"), "new").unwrap();
    assert_eq!(copy_in(t.path(), &src.path().join("shot.png"), None).unwrap(), ["shot (2).png"]);
    assert_eq!(read(t.path(), "shot.png"), "old", "the one already there was overwritten");
    assert_eq!(read(t.path(), "shot (2).png"), "new");
}

#[test]
fn an_empty_folder_is_listed_but_not_its_parents() {
    let t = tmp();
    let d = t.path();
    fs::create_dir_all(d.join("a/b")).unwrap();
    fs::create_dir_all(d.join("c")).unwrap();
    fs::write(d.join("c/.DS_Store"), "x").unwrap();
    put(d, "full/x.txt", "x");
    assert_eq!(scan(d, &HashCache::new()).unwrap().dirs, ["a/b", "c"]);
    assert_eq!(empty_dirs(d).unwrap(), ["a/b", "c"], "the light walk lists what the scan lists");
    assert_eq!(empty_dirs(&d.join("missing")).unwrap(), Vec::<String>::new());
}

#[test]
fn a_new_folder_and_a_new_note_are_numbered_when_taken() {
    let t = tmp();
    let d = t.path();
    assert_eq!(make_dir(d, "", "New folder").unwrap(), "New folder");
    assert_eq!(make_dir(d, "", "new folder").unwrap(), "new folder (2)");
    assert_eq!(new_note(d, "New folder", "Memo").unwrap(), "New folder/Memo.md");
    assert_eq!(new_note(d, "New folder/", "memo.md").unwrap(), "New folder/memo (2).md");
    assert_eq!(read(d, "New folder/Memo.md"), "");
    assert_eq!(make_dir(d, "", "con").unwrap_err(), "invalid_path");
    assert_eq!(new_note(d, "", "a:b").unwrap_err(), "invalid_path");
}

#[test]
fn moving_keeps_both_and_refuses_a_folder_into_itself() {
    let t = tmp();
    let d = t.path();
    put(d, "shot.png", "top");
    put(d, "store/shot.png", "store");
    put(d, "kit/inner/a.txt", "a");
    let moved = move_into(d, &["shot.png".into(), "kit/".into()], "store").unwrap();
    assert_eq!(moved, ["store/shot (2).png", "store/kit"]);
    assert_eq!(read(d, "store/shot.png"), "store");
    assert_eq!(read(d, "store/shot (2).png"), "top");
    assert_eq!(read(d, "store/kit/inner/a.txt"), "a");
    assert!(!d.join("shot.png").exists() && !d.join("kit").exists());
    assert_eq!(move_into(d, &["store/".into()], "store/kit").unwrap_err(), "into_itself");
    assert_eq!(move_into(d, &["store/kit".into()], "store").unwrap(), ["store/kit"], "same folder: nothing moves");
    assert_eq!(move_into(d, &["gone.txt".into()], "").unwrap_err(), "not_here");
}

#[test]
fn only_an_empty_folder_is_removed_by_itself() {
    let t = tmp();
    let d = t.path();
    fs::create_dir_all(d.join("a/b")).unwrap();
    fs::write(d.join("a/b/.DS_Store"), "x").unwrap();
    put(d, "full/x.txt", "x");
    assert_eq!(remove_empty_dir(d, "full").unwrap_err(), "not_empty");
    assert!(d.join("full/x.txt").exists());
    remove_empty_dir(d, "a/b/").unwrap();
    assert!(!d.join("a").exists(), "the parent it left empty went too");
    assert!(d.exists(), "never the space itself");
    remove_empty_dir(d, "a/b").unwrap();
}

#[test]
fn something_from_outside_goes_into_the_folder_asked_for() {
    let t = tmp();
    let space = t.path().join("space");
    let out = t.path().join("out");
    fs::create_dir_all(out.join("empty")).unwrap();
    fs::write(out.join("shot.png"), "p").unwrap();
    fs::create_dir_all(space.join("store")).unwrap();
    assert_eq!(copy_in_to(&space, &out.join("shot.png"), "store/").unwrap(), ["store/shot.png"]);
    assert_eq!(copy_in_to(&space, &out.join("shot.png"), "store").unwrap(), ["store/shot (2).png"]);
    assert_eq!(copy_in_to(&space, &out.join("empty"), "").unwrap(), ["empty"]);
    assert!(space.join("empty").is_dir());
    assert_eq!(copy_in_to(&space, &out.join("shot.png"), "../x").unwrap_err(), "invalid_path");
}

#[test]
fn a_cut_from_outside_moves_in_and_leaves_what_the_space_does_not_carry() {
    for try_rename in [true, false] {
        let t = tmp();
        let space = t.path().join("space");
        let out = t.path().join("out");
        fs::create_dir_all(out.join("shots/sub")).unwrap();
        fs::write(out.join("shots/a.png"), "a").unwrap();
        fs::write(out.join("shots/sub/b.png"), "b").unwrap();
        fs::write(out.join("one.png"), "1").unwrap();
        put(&space, "one.png", "taken");
        let mut placed = move_in(&space, &out.join("shots"), "store", try_rename).unwrap();
        placed.sort();
        assert_eq!(placed, ["store/shots/a.png", "store/shots/sub/b.png"], "rename: {try_rename}");
        assert_eq!(read(&space, "store/shots/sub/b.png"), "b");
        assert!(!out.join("shots").exists(), "the source is gone (rename: {try_rename})");
        assert_eq!(move_in(&space, &out.join("one.png"), "", try_rename).unwrap(), ["one (2).png"]);
        assert_eq!(read(&space, "one.png"), "taken");
        assert!(!out.join("one.png").exists());
    }
}

#[test]
fn across_disks_only_what_was_copied_is_removed_from_the_source() {
    let t = tmp();
    let space = t.path().join("space");
    let out = t.path().join("out");
    fs::create_dir_all(out.join("d")).unwrap();
    fs::write(out.join("d/a.txt"), "a").unwrap();
    fs::write(out.join("d/.DS_Store"), "x").unwrap();
    assert_eq!(move_in(&space, &out.join("d"), "", false).unwrap(), ["d/a.txt"]);
    assert!(!out.join("d/a.txt").exists());
    assert!(out.join("d/.DS_Store").exists(), "what the space does not carry stays, with its folder");
}

#[cfg(unix)]
#[test]
fn a_refused_move_leaves_the_source_alone() {
    let t = tmp();
    let space = t.path().join("space");
    let out = t.path().join("out");
    fs::create_dir_all(out.join("d")).unwrap();
    fs::write(out.join("d/a.txt"), "a").unwrap();
    std::os::unix::fs::symlink(out.join("d/a.txt"), out.join("d/link")).unwrap();
    assert!(move_in_to(&space, &out.join("d"), "").is_err());
    assert!(out.join("d/a.txt").exists() && out.join("d/link").exists());
    assert!(!space.join("d").exists());
}

#[test]
fn copying_into_the_same_folder_makes_a_numbered_copy() {
    let t = tmp();
    let d = t.path();
    put(d, "kit/a.txt", "a");
    fs::create_dir_all(d.join("empty")).unwrap();
    assert_eq!(copy_within(d, &["kit/a.txt".into()], "kit").unwrap(), ["kit/a (2).txt"]);
    assert_eq!(copy_within(d, &["kit/".into()], "").unwrap(), ["kit (2)/a (2).txt", "kit (2)/a.txt"]);
    assert_eq!(copy_within(d, &["empty/".into()], "kit").unwrap(), ["kit/empty"]);
    assert!(d.join("kit/empty").is_dir());
    assert_eq!(copy_within(d, &["kit/".into()], "kit").unwrap_err(), "into_itself");
    assert_eq!(read(d, "kit/a.txt"), "a", "the original stays");
}

#[test]
fn names_follow_the_server_rule() {
    for ok in ["shot.png", "assets/logo.svg", "メモ/デプロイ.md", "a b/c-d_e.txt"] {
        assert!(valid_path(ok), "{ok}");
    }
    for bad in ["", ".DS_Store", "a/.git/x", "a//b", "/a", "a/", "con", "CON.txt", "com1.log", "a:b", "what?", "end.", "end ", " lead", "tab\there", "a\\b"] {
        assert!(!valid_path(bad), "{bad:?}");
    }
    assert!(valid_path(&"あ".repeat(85)));
    assert!(!valid_path(&"あ".repeat(86)));
}

#[test]
fn text_is_told_as_git_tells_it_even_when_a_character_is_cut_between_pieces() {
    let whole = |b: &[u8]| {
        let mut c = TextCheck::default();
        c.feed(b);
        c.finish()
    };
    assert!(whole("fn main() {}\n日本語".as_bytes()));
    assert!(whole(b""));
    assert!(!whole(b"a\0b"));
    assert!(!whole(&[0x66, 0xff, 0x66]));
    assert!(!whole(&[0xe6, 0x97])); // ends inside a character
    let jp = "日本".as_bytes();
    for cut in 1..jp.len() {
        let mut c = TextCheck::default();
        c.feed(&jp[..cut]);
        c.feed(&jp[cut..]);
        assert!(c.finish(), "cut at {cut}");
    }
}

#[test]
fn scan_says_which_files_are_text_and_reads_old_cache_lines_again() {
    let t = tmp();
    fs::write(t.path().join("main.rs"), "fn main() {}").unwrap();
    fs::write(t.path().join("shot.png"), [0x89, b'P', b'N', b'G', 0, 0]).unwrap();
    let s = scan(t.path(), &HashCache::new()).unwrap();
    let text: Vec<_> = s.files.iter().map(|f| (f.path.as_str(), f.text)).collect();
    assert_eq!(text, [("main.rs", true), ("shot.png", false)]);
    assert_eq!(s.cache["shot.png"].text, Some(false));

    // A line kept before `text` existed is read again (its hash is not trusted without the flag).
    let f = t.path().join("main.rs");
    let old = CacheLine { size: 12, mtime_ms: mtime_ms(&fs::metadata(&f).unwrap()), sha256: "from-cache".into(), text: None };
    let cache: HashCache = [("main.rs".to_owned(), old)].into();
    let again = scan(t.path(), &cache).unwrap();
    assert_eq!(again.files[0].sha256, sha256_bytes(b"fn main() {}"));
    assert!(again.files[0].text);
}

#[test]
fn a_small_markdown_file_is_a_note_and_anything_else_a_file() {
    assert_eq!(kind_for("deploy.md", 10), Kind::Note);
    assert_eq!(kind_for("Deploy.MD", MAX_NOTE_BYTES), Kind::Note);
    assert_eq!(kind_for("big.md", MAX_NOTE_BYTES + 1), Kind::File);
    assert_eq!(kind_for("shot.png", 10), Kind::File);
}

#[test]
fn scan_lists_what_is_carried_and_says_what_is_not() {
    let t = tmp();
    let d = t.path();
    fs::create_dir_all(d.join("assets")).unwrap();
    fs::write(d.join("assets/logo.svg"), "<svg/>").unwrap();
    fs::write(d.join("deploy.md"), "```sh\nbun run deploy\n```\n").unwrap();
    fs::write(d.join(".DS_Store"), "x").unwrap();
    fs::write(d.join("draft.tmp"), "x").unwrap();
    fs::write(d.join("what?.txt"), "x").unwrap_or(()); // cannot be created on Windows itself
    #[cfg(unix)]
    std::os::unix::fs::symlink("/etc/hostname", d.join("link")).unwrap();

    let scan = scan(d, &HashCache::new()).unwrap();
    let paths: Vec<_> = scan.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["assets/logo.svg", "deploy.md"]);
    assert_eq!(scan.files[0].sha256, sha256_bytes(b"<svg/>"));
    assert_eq!(scan.files[0].kind, Kind::File);
    assert_eq!(scan.files[1].kind, Kind::Note);
    assert_eq!(scan.files[1].body.as_deref(), Some("```sh\nbun run deploy\n```\n"));
    #[cfg(unix)]
    {
        assert!(scan.skipped.contains(&Skipped { path: "link".into(), reason: "link" }));
        assert!(scan.skipped.contains(&Skipped { path: "what?.txt".into(), reason: "invalid_name" }));
    }
}

#[test]
fn folders_a_tool_can_fill_again_are_left_out_whole() {
    let t = tmp();
    let d = t.path().join("space");
    for f in ["app/main.js", "app/node_modules/left-pad/index.js", "py/__pycache__/a.pyc", "rs/target/CACHEDIR.TAG", "rs/target/debug/app", "rs/target.txt", "node_modules.md"] {
        fs::create_dir_all(d.join(f).parent().unwrap()).unwrap();
        fs::write(d.join(f), "x").unwrap();
    }
    let found = scan(&d, &HashCache::new()).unwrap();
    let paths: Vec<_> = found.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["app/main.js", "node_modules.md", "rs/target.txt"]);
    let left: Vec<_> = found.skipped.iter().map(|s| (s.path.as_str(), s.reason)).collect();
    assert_eq!(left, [("app/node_modules", "rebuilt"), ("py/__pycache__", "rebuilt"), ("rs/target", "rebuilt")]);
    assert!(found.dirs.is_empty());
    assert!(empty_dirs(&d).unwrap().is_empty());

    // Dropping a project into the space copies the project, not what it can install again.
    let other = t.path().join("other");
    assert_eq!(copy_in(&other, &d.join("app"), None).unwrap(), ["app/main.js"]);
    assert!(copy_in(&other, &d.join("app/node_modules"), None).unwrap_err().contains("nothing to copy"));
}

#[test]
fn a_missing_folder_is_an_empty_space() {
    let t = tmp();
    assert!(scan(&t.path().join("nope"), &HashCache::new()).unwrap().files.is_empty());
}

#[test]
fn an_unchanged_file_is_not_read_again_but_a_fresh_one_is() {
    let t = tmp();
    let f = t.path().join("a.bin");
    fs::write(&f, "one").unwrap();
    let meta = fs::metadata(&f).unwrap();
    let line = CacheLine { size: 3, mtime_ms: mtime_ms(&meta), sha256: "from-cache".into(), text: Some(true) };
    let cache: HashCache = [("a.bin".to_owned(), line)].into();
    // Just written: within FRESH_MS, so it is hashed for real.
    assert_eq!(scan(t.path(), &cache).unwrap().files[0].sha256, sha256_bytes(b"one"));
    // Old enough: the cache is trusted.
    let old = SystemTime::now() - std::time::Duration::from_secs(60);
    fs::File::options().write(true).open(&f).unwrap().set_modified(old).unwrap();
    let line = CacheLine { size: 3, mtime_ms: mtime_ms(&fs::metadata(&f).unwrap()), sha256: "from-cache".into(), text: Some(true) };
    let cache: HashCache = [("a.bin".to_owned(), line)].into();
    assert_eq!(scan(t.path(), &cache).unwrap().files[0].sha256, "from-cache");
}

#[test]
fn copy_in_copies_files_and_folders_and_leaves_the_original() {
    let src = tmp();
    let space = tmp();
    fs::create_dir_all(src.path().join("kit/img")).unwrap();
    fs::write(src.path().join("kit/img/a.png"), "a").unwrap();
    fs::write(src.path().join("kit/.hidden"), "h").unwrap();
    fs::write(src.path().join("one.txt"), "1").unwrap();

    assert_eq!(copy_in(space.path(), &src.path().join("one.txt"), None).unwrap(), ["one.txt"]);
    assert_eq!(copy_in(space.path(), &src.path().join("kit"), Some("shared/kit")).unwrap(), ["shared/kit/img/a.png"]);
    assert_eq!(fs::read_to_string(space.path().join("shared/kit/img/a.png")).unwrap(), "a");
    assert!(src.path().join("one.txt").exists());
    // No part files are left behind.
    let leftovers: Vec<_> = fs::read_dir(space.path()).unwrap().filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().starts_with('.')).collect();
    assert!(leftovers.is_empty());
}

#[test]
fn copy_in_refuses_before_writing_anything() {
    let src = tmp();
    let space = tmp();
    fs::create_dir_all(src.path().join("kit")).unwrap();
    fs::write(src.path().join("kit/ok.txt"), "x").unwrap();
    fs::write(src.path().join("kit/con.txt"), "x").unwrap();
    assert!(copy_in(space.path(), &src.path().join("kit"), None).unwrap_err().contains("con.txt"));
    assert!(!space.path().join("kit").exists());
}

#[test]
fn write_streamed_replaces_whole_and_hashes_what_it_wrote() {
    let t = tmp();
    let dest = t.path().join("deep/a.txt");
    assert_eq!(write_streamed(&dest, &mut "one".as_bytes()).unwrap(), sha256_bytes(b"one"));
    assert_eq!(write_streamed(&dest, &mut "two!".as_bytes()).unwrap(), sha256_bytes(b"two!"));
    assert_eq!(fs::read_to_string(&dest).unwrap(), "two!");
}

#[test]
fn remove_takes_the_empty_folders_with_it_but_never_the_space() {
    let t = tmp();
    fs::create_dir_all(t.path().join("a/b")).unwrap();
    fs::write(t.path().join("a/b/x.txt"), "x").unwrap();
    fs::write(t.path().join("a/keep.txt"), "k").unwrap();
    remove(t.path(), "a/b/x.txt").unwrap();
    assert!(!t.path().join("a/b").exists());
    assert!(t.path().join("a/keep.txt").exists());
    remove(t.path(), "a/keep.txt").unwrap();
    assert!(!t.path().join("a").exists());
    assert!(t.path().exists());
    remove(t.path(), "a/keep.txt").unwrap(); // already gone
    assert!(remove(t.path(), "../escape").is_err());
}

#[test]
fn requests_are_taken_once_and_asking_twice_is_one() {
    let t = tmp();
    request_download(t.path(), "big.mp4").unwrap();
    request_download(t.path(), "BIG.mp4").unwrap();
    request_download(t.path(), "b/c.bin").unwrap();
    let taken = take_requests(t.path());
    assert_eq!(taken.paths.len(), 2);
    assert!(taken.paths.contains(&"b/c.bin".to_owned()));
    assert!(!taken.sync);
    assert_eq!(take_requests(t.path()), Requests::default());
}

#[test]
fn a_sync_request_is_taken_once_alongside_paths() {
    let t = tmp();
    request_sync(t.path()).unwrap();
    request_sync(t.path()).unwrap();
    request_download(t.path(), "x.bin").unwrap();
    assert_eq!(take_requests(t.path()), Requests { paths: vec!["x.bin".into()], sync: true });
    assert_eq!(take_requests(t.path()), Requests::default());
}
