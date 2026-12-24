// node --test server/catalog.test.js
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedSlugs } from "./catalog.js";

const rows = [
  { slug: "a", payload: { nama: "A", rating: 8 } },
  { slug: "b", payload: '{"nama":"B"}' },
];
const next = (...items) => new Map(items);

test("isi sama tidak ditulis, walau urutan kunci JSON berbeda", () => {
  assert.deepEqual(changedSlugs(rows, next(["a", { rating: 8, nama: "A", kosong: undefined }], ["b", { nama: "B" }])), []);
});

test("hanya judul yang isinya berubah yang ditulis", () => {
  assert.deepEqual(changedSlugs(rows, next(["a", { nama: "A", rating: 8 }], ["b", { nama: "B", quality: "HD" }])), ["b"]);
});

test("judul baru, hilang, atau pindah urutan = tulis ulang", () => {
  const a = ["a", rows[0].payload], b = ["b", { nama: "B" }];
  assert.equal(changedSlugs(rows, next(["baru", {}], a, b)), null);
  assert.equal(changedSlugs(rows, next(a)), null);
  assert.equal(changedSlugs(rows, next(b, a)), null);
});
