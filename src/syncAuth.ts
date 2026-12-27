// syncAuth.ts — login for cloud sync (Firebase Auth, email and password).
//
// It is heavy, so it is loaded only when the login fields are opened or at startup on a logged-in machine
// (dynamic import from `cloudSync.ts`).
// No popups or redirects, so no page from another domain is loaded into the window.
// The login state stays in the WebView's IndexedDB (main and settings windows share an origin).

import { initializeApp } from "firebase/app";
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User,
} from "firebase/auth";
import { i18n } from "./i18n";
import { signInSecret, withEitherPassword } from "./signInSecret";

// Public identifiers, not secrets (they ship inside the app).
const firebaseConfig = {
  apiKey: "AIzaSyA5Wl1qN5NcCJ5f_tFKGCOWqEeMSHsR0qI",
  authDomain: "argotty-76521.firebaseapp.com",
  projectId: "argotty-76521",
  appId: "1:915538252739:web:a29a0074eafd114f94a376",
};

const auth = initializeAuth(initializeApp(firebaseConfig), {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
});
// Emails sent by Firebase (verification, password reset) use the UI language.
auth.languageCode = i18n.getActiveLanguage();

export type Account = { uid: string; email: string; verified: boolean };

const accountOf = (user: User | null): Account | null =>
  user ? { uid: user.uid, email: user.email ?? "", verified: user.emailVerified } : null;

/** The first call comes once the saved login has been read (null if not logged in). */
export function onAccount(listener: (account: Account | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => listener(accountOf(user)));
}

/** Wait until the saved login has been read. */
export async function currentAccount(): Promise<Account | null> {
  await auth.authStateReady();
  return accountOf(auth.currentUser);
}

/** Token passed to the server (the SDK refreshes it near expiry). Null if not logged in. */
export async function idToken(): Promise<string | null> {
  await auth.authStateReady();
  return auth.currentUser ? auth.currentUser.getIdToken() : null;
}

export async function logIn(email: string, password: string): Promise<void> {
  auth.languageCode = i18n.getActiveLanguage();
  const secret = await signInSecret(email, password);
  const { typed } = await withEitherPassword(secret, password, (given) => signInWithEmailAndPassword(auth, email, given));
  // Logged in either way: if replacing fails, the next login tries again.
  if (typed && auth.currentUser) await updatePassword(auth.currentUser, secret).catch((e) => console.error("[account] password not replaced:", e));
}

/** Firebase only sees the derived value, whose length says nothing: the minimum is checked here. */
const MIN_PASSWORD = 12;

export async function signUp(email: string, password: string): Promise<void> {
  auth.languageCode = i18n.getActiveLanguage();
  if (password.length < MIN_PASSWORD) throw Object.assign(new Error("password too short"), { code: "auth/weak-password" });
  const { user } = await createUserWithEmailAndPassword(auth, email, await signInSecret(email, password));
  await sendEmailVerification(user);
}

export async function resendVerification(): Promise<void> {
  if (auth.currentUser) await sendEmailVerification(auth.currentUser);
}

export async function resetPassword(email: string): Promise<void> {
  auth.languageCode = i18n.getActiveLanguage();
  await sendPasswordResetEmail(auth, email);
}

export const logOut = (): Promise<void> => signOut(auth);

/** Before deleting the account: checks the password again and renews the token, so the server sees a fresh
 *  sign-in. Returns whether the address is confirmed (only then can the server hold anything). */
export async function confirmPassword(password: string): Promise<boolean> {
  const user = auth.currentUser;
  if (!user?.email) throw new Error("not signed in");
  const email = user.email;
  await withEitherPassword(await signInSecret(email, password), password, (given) =>
    reauthenticateWithCredential(user, EmailAuthProvider.credential(email, given)),
  );
  await user.reload(); // it may have been confirmed since this window last looked
  await user.getIdToken(true);
  return user.emailVerified;
}

/** Deletes the sign-in itself (this window and the others are signed out). */
export async function deleteSignIn(): Promise<void> {
  if (auth.currentUser) await deleteUser(auth.currentUser);
}

/** Verification state lives in the token: reload, and if verified, fetch a new token. */
export async function checkVerified(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) return false;
  await user.reload();
  if (!user.emailVerified) return false;
  await user.getIdToken(true);
  return true;
}

const MESSAGES: Record<string, string> = {
  "auth/invalid-credential": "settings.account.error.invalid_credentials",
  "auth/wrong-password": "settings.account.error.invalid_credentials",
  "auth/user-not-found": "settings.account.error.invalid_credentials",
  "auth/too-many-requests": "settings.account.error.too_many_attempts",
  "auth/network-request-failed": "settings.account.error.network",
  "auth/email-already-in-use": "settings.account.error.email_exists",
  "auth/weak-password": "settings.account.error.weak_password",
  "auth/invalid-email": "settings.account.error.invalid_email",
};

export function authMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const key = typeof code === "string" ? MESSAGES[code] : undefined;
  return i18n.t(key ?? "settings.account.error.generic");
}
