import { describe, expect, it } from "vitest";
import {
  b64url, base32Decode, base32Encode, fromB64url, hashPassword, safeEqual, totpNow, verifyPassword, verifyTotp,
} from "../../worker/lib/crypto";

// RFC 6238 test secret: ASCII "12345678901234567890"
const SECRET = base32Encode(new TextEncoder().encode("12345678901234567890"));

describe("TOTP (RFC 6238 test vectors, 6 digits)", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("t=%i → %s", async (t, code) => {
    expect(await totpNow(SECRET, t * 1000)).toBe(code);
  });

  it("accepts the previous and next 30-second step, rejects older ones", async () => {
    const now = 1111111109 * 1000;
    expect(await verifyTotp(SECRET, await totpNow(SECRET, now - 30_000), now)).not.toBeNull();
    expect(await verifyTotp(SECRET, await totpNow(SECRET, now + 30_000), now)).not.toBeNull();
    expect(await verifyTotp(SECRET, await totpNow(SECRET, now - 90_000), now)).toBeNull();
  });

  it("rejects malformed codes", async () => {
    expect(await verifyTotp(SECRET, "12345", 0)).toBeNull();
    expect(await verifyTotp(SECRET, "abcdef", 0)).toBeNull();
  });
});

describe("passwords and PINs", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const h = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", h.hash, h.salt, h.iter)).toBe(true);
    expect(await verifyPassword("correct horse batterY", h.hash, h.salt, h.iter)).toBe(false);
  });
  it("uses a random salt (same password, different hash)", async () => {
    const [a, b] = await Promise.all([hashPassword("x"), hashPassword("x")]);
    expect(a.hash).not.toBe(b.hash);
  });
  it("supports a lighter iteration count for PINs", async () => {
    const h = await hashPassword("135790", undefined, 5_000);
    expect(h.iter).toBe(5_000);
    expect(await verifyPassword("135790", h.hash, h.salt, h.iter)).toBe(true);
  });
});

describe("encoding helpers", () => {
  it("base32 and base64url round-trip", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(37));
    expect(Array.from(base32Decode(base32Encode(bytes)))).toEqual(Array.from(bytes));
    expect(Array.from(fromB64url(b64url(bytes)))).toEqual(Array.from(bytes));
  });
  it("safeEqual compares exactly", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
