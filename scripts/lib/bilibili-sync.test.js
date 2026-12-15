import test from "node:test";
import assert from "node:assert/strict";
import { dubInfo, parseFilmTitle, sameNative } from "./bilibili-sync.js";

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
    ["FILM HOROR INDONESIA TERBARU JANJI DARAH (2024)", { nama: "Janji Darah", tahun: "2024" }],
    ["KALIAN PANTAS MATI FILM HOROR INDONESIA TERBARU (2023)", { nama: "Kalian Pantas Mati", tahun: "2023" }],
    ["FILM || SAMPAI TITIK TERAKHIRMU || FILM BIOSKOP INDONESIA TERBARU (2025)", { nama: "Sampai Titik Terakhirmu", tahun: "2025" }],
    ["FILMHOROR || MENJELANG AJAL (2024)", { nama: "Menjelang Ajal", tahun: "2024" }],
    ["JIN DAN JUN FILM BIOSKOP INDONESIA (2023)", { nama: "Jin Dan Jun", tahun: "2023" }],
    ["PULANG BIOSKOP INDONESIA (2023)", { nama: "Pulang", tahun: "2023" }],
    ["KADET 1947 (2021)", { nama: "Kadet 1947", tahun: "2021" }],
    ["Horor Kampus (2022)", { nama: "Horor Kampus", tahun: "2022" }],
    ["#filmhoror II MENJELANG AJAL 2024 II FILM HOROR BIOSKOP INDONESIA TERBARU 2024 I DIMENSI LAIN.mp4", { nama: "Menjelang Ajal", tahun: "2024" }],
    ["Ada Apa Dengan Cinta II (2016)", { nama: "Ada Apa Dengan Cinta II", tahun: "2016" }],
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
    "ROMANTIS INDONESIA (2024)",
    "MALAYSIA MOVIE BIOSKOP TERBARU (2023)",
  ]) {
    assert.equal(parseFilmTitle(raw, 2027), null, raw);
  }
});

test("judul asli: toleran partikel, ketat pada season", () => {
  assert.equal(sameNative("塩対応の佐藤さん俺にだけ甘い", "塩対応の佐藤さんが俺にだけ甘い"), true);
  assert.equal(sameNative("転生貴族鑑定スキルで成り上がる③", "転生貴族鑑定スキルで成り上がる"), false);
  assert.equal(sameNative("桃源暗鬼日光華厳の滝編", "桃源暗鬼"), false);
});

test("versi dub: Indo dipisah, JP/CN biasa, bahasa lain dilewati", () => {
  assert.deepEqual(dubInfo("Pernikahan Kunang-kunang(Indo Dub)"), { title: "Pernikahan Kunang-kunang", kind: "dub" });
  assert.deepEqual(dubInfo("Kesatria Kelas Berat (Dub Indo)"), { title: "Kesatria Kelas Berat", kind: "dub" });
  assert.deepEqual(dubInfo("SPY x FAMILY Season 2 (Thai Dub)"), { title: "SPY x FAMILY Season 2", kind: "skip" });
  assert.deepEqual(dubInfo("Dr. STONE (Season 3) (Dub Thailand)"), { title: "Dr. STONE (Season 3)", kind: "skip" });
  assert.deepEqual(dubInfo("Yao-Chinese Folktales (Dub Eng)"), { title: "Yao-Chinese Folktales", kind: "skip" });
  assert.equal(dubInfo("SPY x FAMILY Dubbing Versi Inggris").kind, "skip");
  assert.deepEqual(dubInfo("To Be Hero X Dub CN"), { title: "To Be Hero X", kind: "sub" });
  assert.deepEqual(dubInfo("Black Clover Season 2"), { title: "Black Clover Season 2", kind: "sub" });
});
