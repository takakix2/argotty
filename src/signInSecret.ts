// signInSecret.ts — what Firebase is given as the password.
//
// Not the password itself: Argon2id over it, salted with the address, then HMAC-SHA256 of "sign-in" under
// that key. The same derivation as `navii-sync` (client/src/keybox.rs), byte for byte, so that one account
// can later lock end-to-end encrypted data with a key the sign-in service never sees.

import { argon2idAsync } from "@noble/hashes/argon2.js";

const utf8 = new TextEncoder();

export async function signInSecret(email: string, password: string): Promise<string> {
  const owner = `keybox:${email.trim().toLowerCase()}`;
  // The defaults of the Rust `argon2` crate.
  const master = await argon2idAsync(utf8.encode(password), utf8.encode(owner), { m: 19456, t: 2, p: 1, dkLen: 32 });
  const key = await crypto.subtle.importKey("raw", new Uint8Array(master), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8.encode("sign-in")));
  return btoa(String.fromCharCode(...mac));
}

/** Firebase's answers that mean "not this password". Anything else says nothing about which form to send. */
const NOT_THIS_PASSWORD = new Set(["auth/invalid-credential", "auth/wrong-password"]);

/**
 * Signs in with the derived value, then with the password as typed: that is what an account holds until its
 * first sign-in with this version, and again after Firebase's reset page. `typed` tells the caller to
 * replace it with `secret`.
 */
export async function withEitherPassword(
  secret: string,
  password: string,
  attempt: (given: string) => Promise<unknown>,
): Promise<{ typed: boolean }> {
  try {
    await attempt(secret);
    return { typed: false };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code !== "string" || !NOT_THIS_PASSWORD.has(code)) throw error;
  }
  await attempt(password);
  return { typed: true };
}
