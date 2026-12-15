#!/usr/bin/env node
/**
 * Gabungkan judul anime buatan Bstation (judul Inggris/Indonesia) ke judul katalog yang sama
 * (romaji dari Samehadaku/Oploverz/Anoboy). Nama romaji dicari di AniList (judul Inggris harus
 * sama persis; bila gagal lewat judul asli Jepang), lalu dicocokkan dengan aturan merge biasa
 * (skor penuh, season sama). Server Bstation pindah ke baris asli, baris duplikat dihapus,
 * slug lama di feed anime-latest & data/library.json (favorit/riwayat) dialihkan.
 *
 *   node scripts/merge-bilibili-duplicates.js            # lihat pasangan saja
 *   node scripts/merge-bilibili-duplicates.js --write    # tulis
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findRow, mergeSeriesIntoCatalogs, readArray, writeCatalog } from "./lib/oploverz-sync.js";
import { anilistNames, anilistNamesByTitle, seasonOriginName } from "./lib/bilibili-sync.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const write = process.argv.includes("--write");
const dataDir = join(ROOT, "public", "data");
const dirs = [dataDir, join(dataDir, "mobile")];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const packs = await Promise.all(dirs.map(async (dir) => ({ file: join(dir, "anime.json"), items: await readArray(join(dir, "anime.json")) })));
const dups = packs[0].items.filter((r) => String(r.source_site || "").startsWith("bilibili"));
console.log(`[merge] ${dups.length} judul buatan Bstation diperiksa`);

const renames = new Map(); // slug lama → slug tujuan
let checked = 0;
for (const row of dups) {
  checked += 1;
  if (checked % 50 === 0) console.log(`[merge] ${checked}/${dups.length}, ${renames.size} cocok`);
  const src = row.source_site;
  let alt = await anilistNamesByTitle(row.nama);
  if (!alt.length) {
    const seasonId = String(row[`${src}_source`] || row.source || "").match(/\/play\/(\d+)/)?.[1];
    if (seasonId) {
      try {
        const native = await seasonOriginName(seasonId);
        if (native) alt = await anilistNames(native);
      } catch (err) {
        if (err.rateLimited) {
          console.warn("[merge] dibatasi bilibili (412), berhenti; jalankan lagi nanti");
          break;
        }
      }
      await sleep(1500);
    }
  }
  if (!alt.length) continue;

  const episodes = new Map();
  for (const ep of row.episodes || []) {
    const players = (ep.players || []).filter((p) => String(p.source || "").startsWith("bilibili"));
    if (players.length) episodes.set(Number(ep.episode), { players, released_at: ep.released_at || "", source: ep.source });
  }
  const series = {
    meta: {
      title: row.nama,
      japaneseTitle: "",
      altTitles: alt,
      slug: row.slug,
      sinopsis: row.sinopsis || "",
      genre: row.genre || [],
      rating: "",
      tahun: row.tahun || "",
      studio: "",
      season_label: "",
      thumb: row.thumbnail || "",
    },
    episodes,
    href: row[`${src}_source`] || row.source,
  };
  // Cek tujuan dulu (merge langsung mengubah baris tujuan), tanpa baris duplikat itu sendiri.
  const trial = packs.map((p) => ({ ...p, items: p.items.filter((r) => r.slug !== row.slug) }));
  const target = findRow(trial[0].items, series, src, 100);
  if (!target) continue;
  // Tujuan harus judul katalog asli, bukan judul buatan Bstation lain (mis. season 1-nya).
  if (String(target.source_site || "").startsWith("bilibili")) continue;
  // Tujuan "part/cour N" → salah satu nama kandidat wajib menyebut part/cour N yang sama.
  const part = (t) => String(t || "").replace(/-/g, " ").match(/\b(?:part|cour)\s*(\d+)/i)?.[1];
  const tPart = part(target.slug) || part(target.nama);
  if (tPart && ![row.nama, ...alt].some((n) => part(n) === tPart)) continue;
  const r = mergeSeriesIntoCatalogs(trial, series, new WeakSet(), true, src, 100);
  if (!r.matched || r.row !== target.slug) throw new Error(`tujuan berubah: ${row.slug} → ${r.row}`);
  for (const [i, p] of packs.entries()) p.items = trial[i].items;
  renames.set(row.slug, r.row);
  console.log(`  ${row.nama} → ${r.row}`);
}
console.log(`[merge] ${renames.size} duplikat digabung dari ${checked} diperiksa`);

if (write && renames.size) {
  for (const p of packs) await writeCatalog(p.file, p.items);
  for (const dir of dirs) {
    const file = join(dir, "anime-latest.json");
    const feed = await readArray(file);
    for (const it of feed) if (renames.has(it.anime_slug)) it.anime_slug = renames.get(it.anime_slug);
    await writeFile(file, JSON.stringify(feed, null, 2) + "\n", "utf8");
  }
  // Favorit/riwayat pengguna (file dibaca server tiap request).
  const libFile = join(ROOT, "data", "library.json");
  const lib = JSON.parse(await readFile(libFile, "utf8"));
  let moved = 0;
  for (const key of ["favorites", "history"]) {
    const list = lib[key] || [];
    for (const it of list) {
      if (it.collection === "anime" && renames.has(it.slug)) {
        it.slug = renames.get(it.slug);
        moved += 1;
      }
    }
    // Satu entri per (user, koleksi, slug); riwayat → simpan yang terakhir ditonton.
    const best = new Map();
    for (const it of list) {
      const k = `${it.userId}|${it.collection}|${it.slug}`;
      const prev = best.get(k);
      if (!prev || String(it.lastWatchedAt || "") > String(prev.lastWatchedAt || "")) best.set(k, it);
    }
    lib[key] = list.filter((it) => best.get(`${it.userId}|${it.collection}|${it.slug}`) === it);
  }
  await writeFile(libFile, JSON.stringify(lib, null, 2) + "\n", "utf8");
  console.log(`[merge] ditulis; ${moved} favorit/riwayat dialihkan`);
}
if (!write) console.log("[merge] mode lihat saja (tambah --write untuk menyimpan)");
