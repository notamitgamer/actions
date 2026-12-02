const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64u = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function sign(data: object, secret: string): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(data)));
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body));
  return `${body}.${b64u(mac)}`;
}

export async function verify<T extends { exp: number }>(token: string, secret: string): Promise<T | null> {
  const [body, mac] = token.split(".");
  if (!body || !mac || !secret) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64(mac), enc.encode(body));
    if (!ok) return null;
    const data = JSON.parse(dec.decode(unb64(body))) as T;
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export async function verifyWebhook(body: ArrayBuffer, header: string | null, secret: string): Promise<boolean> {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? "")?.[1];
  if (!hex || !secret) return false;
  const sig = Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, body);
}

export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  return u.reduce((acc, n, i) => acc | (n ^ v[i]), 0) === 0;
}

const derLen = (n: number) => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]);
const der = (tag: number, body: number[]) => [tag, ...derLen(body.length), ...body];

/** GitHub issues PKCS#1 keys; WebCrypto only imports PKCS#8, so wrap when needed. */
export function pemToPkcs8(pem: string): Uint8Array {
  const text = pem.replace(/\\n/g, "\n");
  const raw = Uint8Array.from(atob(text.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  if (!text.includes("BEGIN RSA PRIVATE KEY")) return raw;
  const rsaAlg = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  return new Uint8Array(der(0x30, [0x02, 0x01, 0x00, ...rsaAlg, ...der(0x04, Array.from(raw))]));
}

export async function appJwt(appId: string, pem: string, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const part = (o: object) => b64u(enc.encode(JSON.stringify(o)));
  const input = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: appId })}`;
  return `${input}.${b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(input)))}`;
}
