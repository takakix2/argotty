// The signed request Rust gets (`src/cloudSpace.ts` `absolute`).
import { describe, expect, test } from "bun:test";
import { absolute } from "../../src/cloudSpace";

describe("absolute", () => {
  const headers = { "content-length": "3" };
  test("a real R2 URL passes through untouched (the signature is in the query)", () => {
    const url = "https://acc.r2.cloudflarestorage.com/argotty-space/u/x?X-Amz-Signature=ab%2Fc";
    expect(absolute({ url, method: "PUT", headers, expires_at: 1 }, "http://192.0.2.3:8797").url).toBe(url);
  });
  test("the dev stand-in's path goes to where this app reached the Worker", () => {
    expect(absolute({ url: "/dev/r2/u/a%20b", method: "GET", headers: {}, expires_at: 1 }, "http://192.0.2.3:8797").url).toBe(
      "http://192.0.2.3:8797/dev/r2/u/a%20b",
    );
  });
});
