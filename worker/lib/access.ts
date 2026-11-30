// Optional Cloudflare Access JWT verification (defense in depth).
// When ACCESS_TEAM_DOMAIN and ACCESS_AUD are set, every /api request must carry a valid
// Cf-Access-Jwt-Assertion, so even a misconfigured route can't bypass Access.
import { fromB64url } from "./crypto";

type Jwk = JsonWebKey & { kid: string };
let jwksCache: { at: number; keys: Jwk[] } | null = null;

async function getKeys(teamDomain: string): Promise<Jwk[]> {
  if (jwksCache && Date.now() - jwksCache.at < 60 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error("Could not fetch Access certs");
  const body = (await res.json()) as { keys: Jwk[] };
  jwksCache = { at: Date.now(), keys: body.keys };
  return body.keys;
}

export async function verifyAccessJwt(token: string, teamDomain: string, aud: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const dec = new TextDecoder();
  const header = JSON.parse(dec.decode(fromB64url(parts[0])));
  const payload = JSON.parse(dec.decode(fromB64url(parts[1])));
  if (header.alg !== "RS256") return false;
  const jwk = (await getKeys(teamDomain)).find((k) => k.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    fromB64url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return false;
  const now = Math.floor(Date.now() / 1000);
  const audOk = Array.isArray(payload.aud) ? payload.aud.includes(aud) : payload.aud === aud;
  return audOk && payload.exp > now && payload.iss === `https://${teamDomain}`;
}
