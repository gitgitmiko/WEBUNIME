// node --test server/player-health.test.js
import assert from "node:assert/strict";
import { test } from "node:test";
import { statusFromError, statusFromHttp, statusFromMega } from "./player-health.js";

test("hanya 404/410 dianggap mati; 403 Cloudflare tidak", () => {
  assert.equal(statusFromHttp(404), "dead");
  assert.equal(statusFromHttp(410), "dead");
  assert.equal(statusFromHttp(200), "ok");
  assert.equal(statusFromHttp(403), "unknown");
  assert.equal(statusFromHttp(503), "unknown");
});

test("domain hilang = mati, timeout = lambat", () => {
  assert.equal(statusFromError({ cause: { code: "ENOTFOUND" } }), "dead");
  assert.equal(statusFromError({ name: "TimeoutError" }), "slow");
  assert.equal(statusFromError({ cause: { code: "ECONNRESET" } }), "unknown");
});

test("API Mega: -9 mati, objek hidup, -6 tidak pasti", () => {
  assert.equal(statusFromMega([-9]), "dead");
  assert.equal(statusFromMega([{ s: 1 }]), "ok");
  assert.equal(statusFromMega([-6]), "unknown");
});
