import { describe, expect, test } from "bun:test";
import { signInSecret, withEitherPassword } from "../../src/signInSecret";

describe("sign-in value", () => {
  test("is what navii-sync derives (keybox.rs, the_sign_in_value_is_fixed)", async () => {
    expect(await signInSecret(" Me@Example.com", "correct horse battery")).toBe("LrCKCs7JItQnFoMmDwgEX9yI4qg+qfjUgK9M+99Hygw=");
  });
});

describe("either form of the password", () => {
  const refused = (code: string) => Object.assign(new Error(code), { code });
  const account = (holds: string, sent: string[]) => async (given: string) => {
    sent.push(given);
    if (given !== holds) throw refused("auth/invalid-credential");
  };

  test("an account on the derived value never receives the password", async () => {
    const sent: string[] = [];
    expect(await withEitherPassword("secret", "typed", account("secret", sent))).toEqual({ typed: false });
    expect(sent).toEqual(["secret"]);
  });

  test("an account still holding the password as typed is reported for replacing", async () => {
    const sent: string[] = [];
    expect(await withEitherPassword("secret", "typed", account("typed", sent))).toEqual({ typed: true });
    expect(sent).toEqual(["secret", "typed"]);
  });

  test("a wrong password fails", async () => {
    await expect(withEitherPassword("secret", "typed", account("other", []))).rejects.toThrow("auth/invalid-credential");
  });

  test("another failure does not send the password", async () => {
    const sent: string[] = [];
    const offline = async (given: string) => {
      sent.push(given);
      throw refused("auth/network-request-failed");
    };
    await expect(withEitherPassword("secret", "typed", offline)).rejects.toThrow("auth/network-request-failed");
    expect(sent).toEqual(["secret"]);
  });
});
