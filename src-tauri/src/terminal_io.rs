use std::borrow::Cow;

/// Holds an incomplete UTF-8 sequence (at most 3 bytes) split at a `write()` boundary until the next one.
///
/// # Why
///
/// PTY output is read in chunks (up to 4096 bytes), so a chunk boundary can fall in the middle of a
/// multi-byte character even though the stream is valid UTF-8. Decoding each chunk alone would show
/// U+FFFD. This happens on every platform.
///
/// # The decision is [`crate::atomic_io::incomplete_utf8_tail`] alone
///
/// Do not duplicate its table here. The rule is that bytes must never vanish silently: whatever is left at
/// `flush` is emitted as U+FFFD (see `take_leftover`).
#[derive(Default)]
pub(crate) struct Utf8Carry {
    buf: [u8; 4],
    len: usize,
}

impl Utf8Carry {
    /// Join with the previous fragment and return only what is complete. The incomplete tail is held for the next [`Self::feed`].
    ///
    /// With no fragment held, the input is returned borrowed (no copy, so the common path costs nothing).
    pub(crate) fn feed<'a>(&mut self, buf: &'a [u8]) -> Cow<'a, [u8]> {
        if self.len == 0 {
            let tail = crate::atomic_io::incomplete_utf8_tail(buf);
            if tail == 0 {
                return Cow::Borrowed(buf);
            }
            let (complete, rest) = buf.split_at(buf.len() - tail);
            self.buf[..rest.len()].copy_from_slice(rest);
            self.len = rest.len();
            return Cow::Borrowed(complete);
        }
        let mut v = Vec::with_capacity(self.len + buf.len());
        v.extend_from_slice(&self.buf[..self.len]);
        v.extend_from_slice(buf);
        self.len = 0;
        let tail = crate::atomic_io::incomplete_utf8_tail(&v);
        if tail > 0 {
            let start = v.len() - tail;
            self.buf[..tail].copy_from_slice(&v[start..]);
            self.len = tail;
            v.truncate(start);
        }
        Cow::Owned(v)
    }

    /// Drop any held fragment and return `true` (a signal to emit U+FFFD).
    ///
    /// Never drop it silently: bytes that vanish are the worst outcome.
    pub(crate) fn take_leftover(&mut self) -> bool {
        let had = self.len > 0;
        self.len = 0;
        had
    }
}



















