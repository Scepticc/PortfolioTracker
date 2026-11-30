// Verifies our Web Push implementation against an independent one (Node's crypto),
// exactly as a browser would decrypt it (RFC 8291) and a push service would check it (RFC 8292).
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptPayload, generateVapidKeys, vapidAuthHeader } from "../../worker/lib/webpush";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

describe("Web Push payload encryption (aes128gcm)", () => {
  it("can be decrypted by the subscriber", async () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const auth = randomBytes(16);
    const sub = { endpoint: "https://web.push.apple.com/x", keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
    const msg = JSON.stringify({ title: "SOL: quant Strong buy signal", body: "score 62" });
    const body = Buffer.from(await encryptPayload(sub, new TextEncoder().encode(msg)));

    const salt = body.subarray(0, 16);
    expect(body.readUInt32BE(16)).toBe(4096);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const ct = body.subarray(21 + idlen);
    const ecdh = ua.computeSecret(asPublic);
    const ikm = Buffer.from(hkdfSync("sha256", ecdh, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(pt[pt.length - 1]).toBe(2); // last-record delimiter
    expect(pt.subarray(0, -1).toString()).toBe(msg);
  });
});

describe("VAPID", () => {
  it("produces an ES256 JWT that verifies with the public key", async () => {
    const keys = await generateVapidKeys();
    const header = await vapidAuthHeader("https://fcm.googleapis.com/fcm/send/abc", keys, "https://vantage.example");
    const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
    const [h, p, s] = jwt.split(".");
    const raw = Buffer.from(k, "base64url");
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(payload.aud).toBe("https://fcm.googleapis.com");
    expect(payload.sub).toBe("https://vantage.example");
    expect(payload.exp).toBeGreaterThan(Date.now() / 1000);
  });
});
