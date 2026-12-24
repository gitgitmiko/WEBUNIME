#!/usr/bin/env node
/**
 * Cek lebih dulu link server episode anime terbaru (anime-latest.json), supaya saat
 * pengguna membuka episode itu, link mati sudah ditandai dan pemilihan server instan.
 * Hasil ditulis ke data/player-health.json (dibaca server/player-health.js).
 *
 *   node scripts/check-player-health.js [--limit 80]
 *
 * Film/series LK21 tidak dicek: link videonode selalu 200, statusnya baru ketahuan saat resolve.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkUrls, saveHealth } from "../server/player-health.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) || 80 : 80;
const CONCURRENCY = 8;

const readJson = async (name) => JSON.parse(await readFile(path.join(root, "public", "data", name), "utf8"));
const [latest, anime] = await Promise.all([readJson("anime-latest.json"), readJson("anime.json")]);
const bySlug = new Map(anime.map((a) => [a.slug, a]));

const urls = new Set();
for (const row of latest.slice(0, LIMIT)) {
  const ep = (bySlug.get(row.anime_slug)?.episodes || []).find((e) => e.slug === row.episode_slug);
  for (const p of ep?.players || []) if (p?.url) urls.add(p.url);
}

const list = [...urls];
const counts = {};
for (let i = 0; i < list.length; i += CONCURRENCY) {
  const res = await checkUrls(list.slice(i, i + CONCURRENCY));
  for (const s of Object.values(res)) counts[s] = (counts[s] || 0) + 1;
}
await saveHealth();
console.log(`[player-health] ${list.length} link dicek:`, counts);
