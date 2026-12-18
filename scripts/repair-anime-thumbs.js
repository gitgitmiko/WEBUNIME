#!/usr/bin/env node
/**
 * Ganti poster anime Samehadaku yang sudah 404 (situs pindah domain/hapus upload lama)
 * dengan poster dari halaman detail anime saat ini. Ganti teks URL di semua JSON public/data.
 *   node scripts/repair-anime-thumbs.js [--dry]
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { detailPosterUrl } from "./lib/samehadaku-sync.js";
import { samehadakuDomain } from "./lib/source-domains.js";

const DIRS = ["public/data", "public/data/mobile"];
const SCAN = ["anime.json", "anime-movies.json", "anime-latest.json", "anime-schedule.json"];
// .li = domain lama yang masih me-redirect slug lama + punya og:image.
const PAGE_BASES = [await samehadakuDomain.resolve(), "https://samehadaku.li"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";
const dry = process.argv.includes("--dry");

async function get(url) {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
    return res;
  } catch {
    return null;
  }
}
const getText = async (url) => {
  const res = await get(url);
  return res?.ok ? res.text().catch(() => "") : "";
};
const isImage = async (url) => {
  const res = await get(url);
  res?.body?.cancel();
  return !!res?.ok && /^image\//.test(res.headers.get("content-type") || "");
};

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) await fn(items[i++]); }));
}

const norm = (t) => String(t || "").toLowerCase().replace(/&#0?39;|&amp;/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Slug di situs baru sering beda → cari judul, terima hanya poster yang judulnya sama persis. */
async function posterBySearch(titles) {
  const want = new Set(titles.map(norm).filter(Boolean));
  for (const title of want) {
    const html = await getText(`${PAGE_BASES[0]}/?s=${encodeURIComponent(title)}`);
    for (const m of html.matchAll(/<img[^>]+src=["']([^"']+)["'][^>]*title=["']([^"']+)["']/gi)) {
      if (want.has(norm(m[2])) && (await isImage(m[1]))) return m[1];
    }
  }
  return "";
}

/** Porsi kata query yang ada di kandidat (angka season ikut dihitung). */
export function titleOverlap(query, candidate) {
  const expand = (t) => norm(t).replace(/\bs(\d+)\b/g, "season $1").replace(/\b(\d+)(?:st|nd|rd|th) season\b/g, "season $1");
  const q = expand(query).split(" ").filter(Boolean);
  const c = new Set(expand(candidate).split(" "));
  if (q.some((w) => /^\d+$/.test(w) && !c.has(w))) return 0; // season/movie beda nomor
  return q.length ? q.filter((w) => c.has(w)).length / q.length : 0;
}

let anilistGate = Promise.resolve();
/** Cadangan: cover AniList bila judul cocok kuat. Antre 2,2 dtk/request (rate-limit AniList). */
async function posterByAnilist(titles) {
  const title = titles.find(Boolean);
  if (!title) return "";
  const turn = anilistGate.then(() => new Promise((r) => setTimeout(r, 2200)));
  anilistGate = turn;
  await turn;
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        query: `query($s:String){Page(perPage:5){media(search:$s,type:ANIME){title{romaji english}synonyms coverImage{large}}}}`,
        variables: { s: title },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const media = (await res.json())?.data?.Page?.media || [];
    const hit = media.find((m) =>
      [m.title?.romaji, m.title?.english, ...(m.synonyms || [])].some(
        (c) => c && titleOverlap(title, c) >= 0.7 && titleOverlap(c, title) >= 0.7
      )
    );
    return hit?.coverImage?.large || "";
  } catch {
    return "";
  }
}

// 1. URL poster Samehadaku → slug + judul anime
const slugByThumb = new Map();
for (const name of SCAN) {
  const rows = JSON.parse(await readFile(join(DIRS[0], name), "utf8"));
  for (const row of Array.isArray(rows) ? rows : Object.values(rows).flat()) {
    const thumb = row?.thumbnail;
    const slug = row?.slug || row?.anime_slug;
    if (thumb && slug && samehadakuDomain.isSiteUrl(thumb) && !slugByThumb.has(thumb))
      slugByThumb.set(thumb, { slug, titles: [row.judul, row.nama] });
  }
}

// 2. yang mati → cari poster baru
const fixes = new Map();
const failed = [];
await pool([...slugByThumb], 3, async ([oldUrl, { slug, titles }]) => {
  if (await isImage(oldUrl)) return;
  for (const base of PAGE_BASES) {
    const poster = detailPosterUrl(await getText(`${base}/anime/${slug}/`));
    if (poster && (await isImage(poster))) return void fixes.set(oldUrl, poster);
  }
  const found = (await posterBySearch(titles)) || (await posterByAnilist(titles));
  if (found) fixes.set(oldUrl, found);
  else failed.push(slug);
});
console.log(`poster samehadaku: ${slugByThumb.size}, diperbaiki: ${fixes.size}, gagal: ${failed.length}`);
if (failed.length) console.log("gagal:", failed.join(", "));
if (dry || !fixes.size) process.exit(0);

// 3. ganti teks di semua JSON (termasuk index/mobile turunan)
for (const dir of DIRS) {
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json"))) {
    const path = join(dir, name);
    const text = await readFile(path, "utf8");
    let next = text;
    for (const [from, to] of fixes) next = next.split(from).join(to);
    if (next !== text) {
      await writeFile(path, next);
      console.log("tulis", path);
    }
  }
}
