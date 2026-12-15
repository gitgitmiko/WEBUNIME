import test from "node:test";
import assert from "node:assert/strict";
import { parseFilmTitle, sameNative } from "./bilibili-sync.js";

test("nama + tahun dari judul unggahan Bstation", () => {
  const cases = [
    ["QODRAT ( 2022 ) 1080P FILM HOROR INDONESIA", { nama: "Qodrat", tahun: "2022" }],
    ["Selepas Tahlil (2025) - Film HD Horor Indonesia", { nama: "Selepas Tahlil", tahun: "2025" }],
    ["ANAK KUNTI (2025) - FILM BIOSKOP INDONESIA TERBARU HOROR HD", { nama: "Anak Kunti", tahun: "2025" }],
    ["WAKTU MAGRIB (2023) I FILM HOROR INDONESIA SUB INDONESIA", { nama: "Waktu Magrib", tahun: "2023" }],
    ["PULAU HANTU (2026) HD", { nama: "Pulau Hantu", tahun: "2026" }],
    ["SEKAWAN LIMO 2: GUNUNG KLAWIH (2026)", { nama: "Sekawan Limo 2: Gunung Klawih", tahun: "2026" }],
    ["Film Horor Indonesia Terbaru: KUYANG (2024)", { nama: "Kuyang", tahun: "2024" }],
    ["Senin Harga Naik (2026)", { nama: "Senin Harga Naik", tahun: "2026" }],
  ];
  for (const [raw, want] of cases) assert.deepEqual(parseFilmTitle(raw, 2027), want, raw);
});

test("menolak judul tanpa tahun, film asing bersubtitle, dan potongan", () => {
  for (const raw of [
    "Film horor Indonesia",
    "RUMAH BELANDA - FILM HOROR INDONESIA",
    "Swapped (2026) Sub Indo",
    "Let's Fight Ghost Episode 1 Tagalog Dubbed (2016)",
    "KKN Di Desa Penari (2022) Part 2",
    "Film Horor Indonesia (2024)",
  ]) {
    assert.equal(parseFilmTitle(raw, 2027), null, raw);
  }
});

test("judul asli: toleran partikel, ketat pada season", () => {
  assert.equal(sameNative("塩対応の佐藤さん俺にだけ甘い", "塩対応の佐藤さんが俺にだけ甘い"), true);
  assert.equal(sameNative("転生貴族鑑定スキルで成り上がる③", "転生貴族鑑定スキルで成り上がる"), false);
  assert.equal(sameNative("桃源暗鬼日光華厳の滝編", "桃源暗鬼"), false);
});
