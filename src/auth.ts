// Passkey (WebAuthn) ceremonies: Face ID on iPhone, Touch ID on MacBook.
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { req } from "./api";

export const passkeysSupported = () => browserSupportsWebAuthn();

export function biometricLabel() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "Face ID";
  if (/Macintosh/.test(ua)) return "Touch ID";
  if (/Android/.test(ua)) return "fingerprint";
  if (/Windows/.test(ua)) return "Windows Hello";
  return "passkey";
}

export function defaultPasskeyName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Macintosh/.test(ua)) return "MacBook";
  if (/Android/.test(ua)) return "Android";
  return "This device";
}

export async function loginWithPasskey() {
  const options = await req<any>("/auth/login/passkey/options", { method: "POST", json: {} });
  const response = await startAuthentication({ optionsJSON: options });
  await req("/auth/login/passkey/verify", { method: "POST", json: response });
}

export async function registerPasskey(name: string) {
  const options = await req<any>("/auth/me/passkeys/options", { method: "POST", json: {} });
  const response = await startRegistration({ optionsJSON: options });
  await req("/auth/me/passkeys/verify", { method: "POST", json: { response, name } });
}

export async function loginWithPassword(password: string, code: string) {
  await req("/auth/login/password", { method: "POST", json: { password, code } });
}
