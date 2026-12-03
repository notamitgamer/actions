import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { appJwt, safeEqual, sign, verify, verifyWebhook } from "../src/crypto.ts";

test("session tokens: valid, tampered, expired", async () => {
  const t = await sign({ id: "1", exp: Date.now() + 5000 }, "s3cret");
  assert.equal((await verify<{ id: string; exp: number }>(t, "s3cret"))?.id, "1");
  assert.equal(await verify(t, "other"), null);
  assert.equal(await verify(t.replace(/^./, "x"), "s3cret"), null);
  assert.equal(await verify(await sign({ id: "1", exp: Date.now() - 1 }, "s3cret"), "s3cret"), null);
});

test("webhook signature", async () => {
  const body = new TextEncoder().encode('{"a":1}');
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("hook"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hex = Buffer.from(await crypto.subtle.sign("HMAC", key, body)).toString("hex");
  assert.equal(await verifyWebhook(body.buffer as ArrayBuffer, "sha256=" + hex, "hook"), true);
  assert.equal(await verifyWebhook(body.buffer as ArrayBuffer, "sha256=" + hex, "nope"), false);
  assert.equal(await verifyWebhook(body.buffer as ArrayBuffer, null, "hook"), false);
  assert.equal(await verifyWebhook(body.buffer as ArrayBuffer, "sha256=zz", "hook"), false);
});

test("safeEqual", async () => {
  assert.equal(await safeEqual("a", "a"), true);
  assert.equal(await safeEqual("a", "b"), false);
});

for (const type of ["pkcs1", "pkcs8"] as const) {
  test(`GitHub App JWT from ${type} key`, async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
      privateKeyEncoding: { type, format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const pem = (privateKey as string).replace(/\n/g, "\\n"); // how it looks pasted into a secret
    const jwt = await appJwt("123", pem, 1_000_000);
    const [h, p, s] = jwt.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    assert.equal(claims.iss, "123");
    assert.equal(claims.exp - claims.iat, 600);
    const { createVerify } = await import("node:crypto");
    assert.ok(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey as string, Buffer.from(s, "base64url")));
  });
}
