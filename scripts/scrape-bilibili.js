#!/usr/bin/env node
/**
 * Bilibili.tv (Bstation) → anime.json (TV + mobile) + indonesia.json.
 *
 * Impor penuh anime/donghua (±1100 judul, judul baru di akhir tanpa tanda baru):
 *   node scripts/scrape-bilibili.js --anime
 * Film Indonesia unggahan user (sumber minimal 720p), 5 halaman pencarian per kata kunci:
 *   node scripts/scrape-bilibili.js --films --pages 5
 * Sync rutin (jadwal anime minggu ini + 1 halaman film; juga dijalankan sync:catalog):
 *   node scripts/scrape-bilibili.js --latest
 * Impor penuh bisa diulang: season yang sudah ada dilewati (--refresh untuk ambil ulang semua).
 * Bilibili membalas 412 bila request terlalu rapat: run berhenti, jalankan lagi nanti.
 * Tambahan: --limit N (anime), --dry-run, --bulk
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { syncBilibiliAnime, syncBilibiliFilms, writeBstationCatalog } from "./lib/bilibili-sync.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const argVal = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};

const dataDir = join(ROOT, "public", "data");
const latest = has("--latest");
// Tanpa --anime/--films: keduanya.
const doAnime = has("--anime") || !has("--films");
const doFilms = has("--films") || !has("--anime");
const common = { dryRun: has("--dry-run"), ...(has("--bulk") ? { bulk: true } : {}) };

const out = {};
if (doAnime) {
  out.anime = await syncBilibiliAnime([dataDir, join(dataDir, "mobile")], {
    ...common,
    latest,
    refresh: has("--refresh"),
    limit: Number(argVal("--limit", "0")) || 0,
  });
  if (!has("--verbose")) {
    out.anime.addedSlugs = `${out.anime.addedSlugs.length} judul`;
    out.anime.matches = `${out.anime.matches.length} pasangan`;
  }
}
if (doFilms) {
  out.films = await syncBilibiliFilms(dataDir, {
    ...common,
    bulk: common.bulk ?? !latest,
    pages: Number(argVal("--pages", latest ? "1" : "5")) || 1,
  });
  if (!common.dryRun) out.bstation = await writeBstationCatalog(dataDir);
}
console.log(JSON.stringify(out, null, 2));
if (common.dryRun) console.log("[bilibili] dry-run: katalog tidak ditulis");
