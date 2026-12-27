//! Carrying UTF-8 split at a chunk boundary over to the next chunk.
//!
//! Without it, valid UTF-8 made only of 3-byte characters shows replacement characters when read in fixed-size
//! chunks. Since `8192 mod 3 = 2`, the boundary always falls inside a character, so it reproduces without
//! relying on chance. Encodings and platform play no part.

use crate::terminal_io::Utf8Carry;

/// A fixed chunk size for the specimen.
const CHUNK: usize = 8192;

/// The test input (3,146 characters x 3 bytes = 9,438 bytes).
fn specimen() -> Vec<u8> {
    "日".repeat(3146).into_bytes()
}

/// Decodes in the same order as the production `emit_output` in `pty/io_loop.rs` (through the carry).
fn decode_with_carry(bytes: &[u8], chunk: usize) -> String {
    let mut carry = Utf8Carry::default();
    let mut out = String::new();
    for part in bytes.chunks(chunk) {
        let complete = carry.feed(part);
        if !complete.is_empty() {
            out.push_str(&String::from_utf8_lossy(&complete));
        }
    }
    // End of stream.
    if carry.take_leftover() {
        out.push('\u{FFFD}');
    }
    out
}

/// The behavior without the carry: pass each chunk straight to `from_utf8_lossy`.
fn decode_without_carry(bytes: &[u8], chunk: usize) -> String {
    bytes
        .chunks(chunk)
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect()
}

fn count_replacements(s: &str) -> usize {
    s.chars().filter(|c| *c == '\u{FFFD}').count()
}

/// Under test: with the carry, the original comes back even when split.
#[test]
fn boundary_split_survives_with_carry() {
    let bytes = specimen();
    assert_eq!(bytes.len(), 9_438, "size of the sample");

    let decoded = decode_with_carry(&bytes, CHUNK);

    assert_eq!(count_replacements(&decoded), 0, "no replacement characters");
    assert_eq!(
        decoded.as_bytes(),
        bytes.as_slice(),
        "must equal the original byte for byte"
    );
}

/// Positive control: removing the carry breaks it.
///
/// Without this, the test under test would pass even if the instrument were broken.
///
/// The count depends on how the input is split (a real `read()` may split it otherwise); what is measured is
/// the mechanism: since `8192 mod 3 = 2`, (1) the end of the first chunk holds a 2-byte fragment (1
/// replacement) and (2) the start of the second holds one orphan continuation byte (1 replacement), 2 in all.
#[test]
fn boundary_split_corrupts_without_carry() {
    let bytes = specimen();
    let decoded = decode_without_carry(&bytes, CHUNK);

    assert_eq!(
        count_replacements(&decoded),
        2,
        "one character is broken on each side of the boundary"
    );
    assert_ne!(decoded.as_bytes(), bytes.as_slice());
}

/// Negative control: truly invalid bytes are not hoarded but become U+FFFD.
///
/// Mistaking invalid data for a fragment and hoarding it would silently lose it (the worst case).
#[test]
fn genuinely_invalid_bytes_are_not_hoarded() {
    let mut carry = Utf8Carry::default();
    // `0xFF` can never be a UTF-8 lead byte.
    let complete = carry.feed(&[b'a', 0xFF, b'b']);
    assert_eq!(complete.len(), 3, "not a single byte is carried over");
    assert!(!carry.take_leftover(), "nothing is held back as a fragment");
    assert_eq!(String::from_utf8_lossy(&complete), "a\u{FFFD}b");
}

/// If the stream ends with a fragment left, emit U+FFFD rather than drop it silently.
#[test]
fn trailing_fragment_becomes_replacement_at_end_of_stream() {
    let mut carry = Utf8Carry::default();
    // Ends with only the first 2 bytes of U+65E5 (E6 97 A5).
    let complete = carry.feed(&[0xE6, 0x97]);
    assert!(complete.is_empty(), "no complete character yet");
    assert!(carry.take_leftover(), "a remaining fragment is reported");
    assert!(!carry.take_leftover(), "it is not reported twice");
}

/// 4-byte characters (outside the BMP) are carried too, not only 3-byte ones.
#[test]
fn four_byte_char_split_survives() {
    let bytes = "🍣".repeat(10).into_bytes(); // 40 bytes
    for chunk in 1..bytes.len() {
        let decoded = decode_with_carry(&bytes, chunk);
        assert_eq!(
            decoded.as_bytes(),
            bytes.as_slice(),
            "broken with chunk={chunk}"
        );
    }
}

/// Splitting anywhere does not break it (walks every boundary).
#[test]
fn every_split_point_survives() {
    let bytes = "日本語abcあ".repeat(7).into_bytes();
    for chunk in 1..=bytes.len() {
        assert_eq!(
            decode_with_carry(&bytes, chunk).as_bytes(),
            bytes.as_slice(),
            "broken with chunk={chunk}"
        );
    }
}
