import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { nextRun, parseCron } from "../src/cron.ts";
import { appJwt, safeEqual, sign, verify, verifyWebhook } from "../src/crypto.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => new Date(ms!).toISOString();

test("cron: every 15 minutes in UTC", () => {
  assert.equal(iso(nextRun("*/15 * * * *", at("2026-12-02T10:07:30Z"), 0)), "2026-12-02T10:15:00.000Z");
  assert.equal(iso(nextRun("*/15 * * * *", at("2026-12-02T10:45:00Z"), 0)), "2026-12-02T11:00:00.000Z");
});
test("cron: IST offset (+330) daily 09:00", () => {
  // 09:00 IST == 03:30 UTC
  assert.equal(iso(nextRun("0 9 * * *", at("2026-12-02T00:00:00Z"), 330)), "2026-12-02T03:30:00.000Z");
  assert.equal(iso(nextRun("0 9 * * *", at("2026-12-02T03:30:00Z"), 330)), "2026-12-03T03:30:00.000Z");
});
test("cron: weekdays only, skips weekend", () => {
  // 2026-12-04 is Friday; next after Friday 09:00 is Monday
  assert.equal(iso(nextRun("0 9 * * 1-5", at("2026-12-04T09:00:00Z"), 0)), "2026-12-07T09:00:00.000Z");
});
test("cron: 7 means Sunday, ranges and lists", () => {
  assert.ok(parseCron("0 0 * * 7").dow.has(0));
  assert.equal(iso(nextRun("5,35 * * * *", at("2026-12-02T10:10:00Z"), 0)), "2026-12-02T10:35:00.000Z");
});
test("cron: dom and dow both set means either", () => {
  // 15th or Monday: after Wed Dec 2 the next is Mon Dec 7
  assert.equal(iso(nextRun("0 0 15 * 1", at("2026-12-02T00:00:00Z"), 0)), "2026-12-07T00:00:00.000Z");
});
test("cron: impossible date returns null, bad input throws", () => {
  assert.equal(nextRun("0 0 31 2 *", at("2026-12-02T00:00:00Z"), 0), null);
  assert.throws(() => parseCron("* * * *"));
  assert.throws(() => parseCron("61 * * * *"));
  assert.throws(() => parseCron("*/0 * * * *"));
});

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
