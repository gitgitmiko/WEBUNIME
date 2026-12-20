/**
 * Sync inkremental Samehadaku (Playwright — Cloudflare).
 *
 * Anime series: https://v2.samehadaku.how/anime-terbaru/ (halaman 1–5)
 *   → tambah anime baru + episode baru saja (tanpa refresh/backfill player lama)
 *
 * Anime movie: dinonaktifkan sementara (halaman /anime-movie/ tercampur anime terbaru).
 *
 * Jadwal rilis: https://v2.samehadaku.how/jadwal-rilis/
 *   → public/data/anime-schedule.json (overwrite tiap sync)
 *     + salinan yang sama ke extraDirs (public/data/mobile)
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { extractSiteLandscape, plausibleReleaseYear } from "./landscape-utils.js";
import { samehadakuDomain } from "./source-domains.js";

// Domain aktif ditentukan warmupSamehadaku() (lihat source-domains.js).
let BASE = samehadakuDomain.base();
const terbaruUrl = () => `${BASE}/anime-terbaru/`;
const movieUrl = () => `${BASE}/anime-movie/`;
const scheduleUrl = () => `${BASE}/jadwal-rilis/`;
const TERBARU_PAGES = 5;
const MOVIE_PAGES = 2;
const DETAIL_DELAY_MS = 350;
const SCHEDULE_DAY_DELAY_MS = 500;

/** Urutan tab di halaman jadwal-rilis (data-day + label UI). */
const SCHEDULE_DAYS = [
  { day: "monday", label: "Senin" },
  { day: "tuesday", label: "Selasa" },
  { day: "wednesday", label: "Rabu" },
  { day: "thursday", label: "Kamis" },
  { day: "friday", label: "Jumaat" },
  { day: "saturday", label: "Sabtu" },
  { day: "sunday", label: "Minggu" },
];
/** Di bawah ini dianggap belum lengkap → dipakai repair manual saja. */
const PLAYER_AJAX_DELAY_MS = 120;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function stripTags(html) {
  return String(html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(text) {
  return String(text || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function cleanTitle(title) {
  return decodeEntities(stripTags(title))
    .replace(/\s+Subtitle Indonesia.*$/i, "")
    .replace(/\s+Sub Indo.*$/i, "")
    .replace(/\s+–\s*Samehadaku.*$/i, "")
    .trim();
}

function slugFromUrl(url) {
  try {
    const path = new URL(url, BASE).pathname.replace(/\/+$/, "");
    return path.split("/").filter(Boolean).pop() || "";
  } catch {
    return "";
  }
}

function absUrl(href) {
  try {
    return new URL(href, BASE).href;
  } catch {
    return href;
  }
}

function episodeWatchUrl(animeSlug, episode) {
  const n = String(episode).trim();
  if (/special|ova|movie/i.test(n)) {
    return `${BASE}/${animeSlug}-episode-special/`;
  }
  return `${BASE}/${animeSlug}-episode-${n}/`;
}

function isChallenge(title, html) {
  const head = String(html || "").slice(0, 6000);
  return /just a moment|tunggu sebentar|attention required|checking your browser|cf-browser-verification|challenge-platform/i.test(
    `${title}\n${head}`
  );
}

function hasListing(html) {
  return /class=["']dtla["']|class=["']widgetseries["']|class=["']imgseries["']/i.test(html || "");
}

async function waitReady(page, timeoutMs = 90000, { requireListing = false } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const title = await page.title();
    const html = requireListing ? await page.content() : "";
    if (!isChallenge(title, html) && (!requireListing || hasListing(html))) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

async function gotoReady(page, url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      if (await waitReady(page, 12000, { requireListing: true })) return true;
      console.warn(`[samehadaku-sync] ${label} masih Cloudflare, ulang ${attempt}/2`);
    } catch (err) {
      lastError = err;
      console.warn(`[samehadaku-sync] ${label} gagal dibuka (${attempt}/2): ${err.message}`);
    }
    await sleep(1500 * attempt);
  }
  if (lastError && /timeout/i.test(lastError.message)) return false;
  return false;
}

/**
 * Tentukan domain Samehadaku aktif, lalu warmup Cloudflare di page ini.
 * Kandidat domain (selalu tertahan CF untuk fetch biasa) dipastikan di browser:
 * /anime-terbaru/ harus memuat daftar anime.
 */
async function warmupSamehadaku(page) {
  BASE = await samehadakuDomain.resolve({
    verify: async (origin) => {
      await page.goto(`${origin}/anime-terbaru/`, { waitUntil: "domcontentloaded", timeout: 120000 });
      return waitReady(page, 60000, { requireListing: true });
    },
  });
  if (!page.url().startsWith(terbaruUrl())) {
    await page.goto(terbaruUrl(), { waitUntil: "domcontentloaded", timeout: 120000 });
  }
  return waitReady(page);
}

async function launchBrowser() {
  const opts = {
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"],
  };
  try {
    return await chromium.launch({ ...opts, channel: "chrome" });
  } catch {
    return await chromium.launch(opts);
  }
}

async function readJsonArray(filePath) {
  try {
    const data = JSON.parse(await readFile(filePath, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function nextId(list) {
  let max = 0;
  for (const row of list) {
    const n = Number(row?.id) || 0;
    if (n > max) max = n;
  }
  return max + 1;
}

/** Kartu di /anime-terbaru/ → anime slug + nomor episode baru. */

function listingImageUrl(block) {
  const img = String(block || "").match(/<img\b[^>]*>/i)?.[0] || "";
  const cut = img.replace(/\sonerror\s*=\s*(["'])[\s\S]*$/i, "");
  return cut.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1] || "";
}

/** Banner iklan (judi dll.) di situs sumber berupa GIF, poster asli tidak pernah GIF. */
export function isAdThumb(url) {
  return /\.gif(?:[?#]|$)/i.test(String(url || "").trim());
}

export function isBrokenThumb(url) {
  const value = String(url || "").trim().replace(/\/+$/, "");
  return !value || /\/wp-content\/uploads$/i.test(value) || isAdThumb(value);
}

export function ogImageUrl(html) {
  return (
    html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i)?.[1] ||
    ""
  );
}

function needsEpisodeBackfill(anime) {
  if (isBrokenThumb(anime?.thumbnail)) return true;
  const nums = (anime?.episodes || []).map((ep) => Number(ep.episode)).filter((n) => n > 0);
  if (!nums.length) return false;
  const max = Math.max(...nums);
  if (max > 8) return false;
  for (let n = 1; n < max; n += 1) {
    if (!nums.includes(n)) return true;
  }
  return false;
}

/** Lengkapi episode + poster dari halaman detail anime (daftar episode lengkap ada di sana). */
export async function completeFromWatchPage(page, anime) {
  const episodes = anime.episodes || [];
  const url = samehadakuDomain.rewrite(anime.source || `${BASE}/anime/${anime.slug}/`, BASE);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  if (!(await waitReady(page, 12000))) return 0;
  const detail = extractAnimeDetailMeta(await page.content(), { slug: anime.slug, title: anime.judul });
  if (detail.thumbnail && isBrokenThumb(anime.thumbnail)) anime.thumbnail = detail.thumbnail;
  const known = new Set(episodes.map((ep) => Number(ep.episode)));
  let added = 0;
  // shortcut: maks 12 episode per run (anime panjang dicicil di run berikutnya).
  for (const link of detail.episodes.filter((e) => !known.has(e.episode)).slice(-12)) {
    const ep = { ...link, released_at: new Date().toISOString() };
    try {
      await scrapeEpisodePlayers(page, ep);
    } catch (err) {
      console.warn(`[samehadaku-sync] backfill ${anime.slug} ep ${link.episode}: ${err.message}`);
    }
    episodes.push(ep);
    known.add(link.episode);
    added += 1;
    await sleep(DETAIL_DELAY_MS);
  }
  episodes.sort((a, b) => Number(a.episode) - Number(b.episode));
  anime.episodes = episodes;
  anime.episodes_count = episodes.length;
  anime.durasi = episodes.length ? `${episodes.length} eps` : anime.durasi || "";
  anime.players = preferPlayers(episodes);
  return added;
}

export function extractTerbaruListings(html) {
  const items = [];
  const cardRe = /<li[^>]*itemscope[\s\S]*?<\/li>/gi;
  let card;
  while ((card = cardRe.exec(html)) !== null) {
    const block = card[0];
    if (!/class=["']dtla["']/i.test(block)) continue;
    const anime = block.match(/href=["']([^"']*\/anime\/([^/"'?#]+)\/?)["']/i);
    if (!anime) continue;
    const slug = anime[2];
    const titleRaw =
      block.match(/class=["']entry-title["'][\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i)?.[1] ||
      block.match(/href=["'][^"']*\/anime\/[^"']+["'][^>]*title=["']([^"']+)["']/i)?.[1] ||
      "";
    const thumb = listingImageUrl(block);
    const epRaw = stripTags(block.match(/<b>\s*Episode\s*<\/b>\s*([^<]+)/i)?.[1] || "");
    const epNum = Number(epRaw);
    const releasedOn = stripTags(
      block.match(/<b>\s*Released on\s*<\/b>\s*:?\s*([^<]+)/i)?.[1] || ""
    ).trim();
    const watchHref = block.match(/class=["']thumb["'][\s\S]*?href=["']([^"']+)["']/i)?.[1];
    items.push({
      slug,
      source: absUrl(anime[1]),
      title: cleanTitle(titleRaw),
      thumbnail: thumb ? absUrl(thumb) : "",
      episode: Number.isFinite(epNum) && epNum > 0 ? epNum : epRaw || 1,
      episode_source: watchHref ? absUrl(watchHref) : episodeWatchUrl(slug, epRaw || epNum || 1),
      released_on: releasedOn,
    });
  }
  return items;
}

/** Merge feed anime terbaru (episode rilis), urutan descending by released_at. */
async function mergeAnimeLatestFeed(dataDir, listings) {
  const file = join(dataDir, "anime-latest.json");
  const existing = await readJsonArray(file);
  const byKey = new Map(
    existing.map((row) => [`${row.anime_slug}#${row.episode}`, row])
  );
  const now = new Date().toISOString();
  const rank = new Map(); // posisi di feed scrape (lebih kecil = lebih baru)
  listings.forEach((item, idx) => {
    const key = `${item.slug}#${item.episode}`;
    if (!rank.has(key)) rank.set(key, idx);
  });

  for (const item of listings) {
    const key = `${item.slug}#${item.episode}`;
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, {
        ...prev,
        nama: item.title || prev.nama,
        thumbnail: !isBrokenThumb(item.thumbnail) ? item.thumbnail : prev.thumbnail,
        released_on: item.released_on || prev.released_on,
        episode_source: item.episode_source || prev.episode_source,
        source: item.source || prev.source,
        // pertahankan released_at lama agar sort stabil
      });
    } else {
      byKey.set(key, {
        anime_slug: item.slug,
        nama: item.title,
        judul: item.title,
        episode: item.episode,
        episode_slug: `${item.slug}-episode-${item.episode}`,
        episode_source: item.episode_source,
        thumbnail: item.thumbnail,
        source: item.source,
        released_on: item.released_on || "",
        released_at: now,
        feed_rank: rank.get(key) ?? 9999,
        is_new: true,
      });
    }
  }

  const merged = [...byKey.values()]
    .map((row) => ({
      ...row,
      feed_rank: rank.has(`${row.anime_slug}#${row.episode}`)
        ? rank.get(`${row.anime_slug}#${row.episode}`)
        : 9999, // tidak ada di scrape ini → peringkat lama basi, urutkan by released_at saja
    }));
  const out = finalizeFeed(merged);
  await writeFile(file, JSON.stringify(out, null, 2) + "\n", "utf8");
  return out;
}

/**
 * Buang episode yang tercatat lebih baru dari episode berikutnya judul yang sama: itu episode lama
 * yang terbaca ulang dari halaman 2 setelah terpotong batas 80 (released_at = waktu scrape, bukan rilis).
 */
function finalizeFeed(rows) {
  const keep = rows.filter(
    (r) =>
      !rows.some(
        (x) =>
          x.anime_slug === r.anime_slug &&
          Number(x.episode) > Number(r.episode) &&
          String(x.released_at || "") < String(r.released_at || ""),
      ),
  );
  return keep
    .sort(feedOrder)
    .slice(0, 80)
    .map((row, idx) => ({ ...row, id: idx + 1 }));
}

/** Terbaru dulu (released_at); rilis bersamaan (satu scrape) → posisi di feed sumber. */
function feedOrder(a, b) {
  const t = String(b.released_at || "").localeCompare(String(a.released_at || ""));
  return t || (a.feed_rank ?? 9999) - (b.feed_rank ?? 9999);
}

/** Episode terakhir per judul di anime.json: Map<slug, nomor tertinggi>. */
export async function snapshotLatestEpisodes(dataDir) {
  const out = new Map();
  for (const row of await readJsonArray(join(dataDir, "anime.json"))) {
    const nums = (row.episodes || []).map((e) => Number(e.episode)).filter(Number.isFinite);
    out.set(row.slug, nums.length ? Math.max(...nums) : 0);
  }
  return out;
}

/**
 * Episode baru dari sumber selain Samehadaku (Oploverz/Anoboy) → feed "Anime Terbaru".
 * Hanya episode di atas episode terakhir sebelum sync (backfill episode lama tidak masuk feed),
 * satu baris per judul (episode tertinggi).
 */
export async function addCatalogEpisodesToFeed(dataDir, before) {
  const now = new Date().toISOString();
  const fresh = [];
  for (const row of await readJsonArray(join(dataDir, "anime.json"))) {
    if (!row?.slug) continue;
    const prevMax = before.get(row.slug) ?? 0; // judul baru dari sync terbaru: episode tertingginya saja
    const ep = (row.episodes || [])
      .filter((e) => Number(e.episode) > prevMax && e.players?.length)
      .sort((a, b) => Number(b.episode) - Number(a.episode))[0];
    if (ep) fresh.push({ row, ep });
  }
  if (!fresh.length) return 0;
  const file = join(dataDir, "anime-latest.json");
  const feed = await readJsonArray(file);
  const have = new Set(feed.map((r) => `${r.anime_slug}#${Number(r.episode)}`));
  let added = 0;
  for (const { row, ep } of fresh) {
    if (have.has(`${row.slug}#${Number(ep.episode)}`)) continue;
    feed.push({
      anime_slug: row.slug,
      nama: row.nama || row.judul,
      judul: row.judul || row.nama,
      episode: Number(ep.episode),
      episode_slug: ep.slug || `${row.slug}-episode-${ep.episode}`,
      episode_source: ep.source || "",
      thumbnail: row.thumbnail || "",
      source: row.source || "",
      released_on: "",
      released_at: now,
      feed_rank: 9999,
      is_new: true,
    });
    added += 1;
  }
  if (!added) return 0;
  await writeFile(file, JSON.stringify(finalizeFeed(feed), null, 2) + "\n", "utf8");
  return added;
}

/** Daftar anime-movie (sama pola animpost). */
export function extractMovieListings(html) {
  const items = [];
  const seen = new Set();
  const marker = html.search(/Project Movie/i);
  // /anime-movie/ juga menampilkan anime terbaru. Hanya blok Project Movie yang film.
  html = marker >= 0 ? html.slice(marker) : "";
  if (!html) return items;
  const push = (href, title, thumb) => {
    if (!/\/anime\//i.test(href || "")) return;
    const slug = slugFromUrl(href);
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    items.push({
      slug,
      source: absUrl(href),
      title: cleanTitle(title || slug),
      thumbnail: thumb ? absUrl(thumb) : "",
      genre: [],
      tahun: "",
      season_label: "",
    });
  };
  const seriesRe =
    /<div class=["']imgseries["'][\s\S]*?<a[^>]+href=["']([^"']+)["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["'][\s\S]*?<h2>\s*<a[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = seriesRe.exec(html)) !== null) push(m[1], m[3], m[2]);
  if (!items.length) {
    const re =
      /<div class=["']animpost[^"']*["'][\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*title=["']([^"']+)["'][\s\S]*?(?:<img[^>]+src=["']([^"']+)["'][^>]*>)?[\s\S]*?<\/a>/gi;
    while ((m = re.exec(html)) !== null) push(m[1], m[2], m[3]);
  }
  return items;
}

/** Poster di halaman detail anime; "" bila tidak ketemu. */
export function detailPosterUrl(html) {
  // Gambar pertama di .thumb kadang banner iklan GIF → ambil kandidat pertama yang wajar.
  return (
    [
      html.match(/class=["']thumb["'][\s\S]*?<img[^>]+src=["']([^"']+)["']/i)?.[1],
      // Desain Tailwind (Des 2026): poster di kotak aspect-[3/4].
      html.match(/aspect-\[3\/4\][^>]*>\s*<img[^>]+src=["']([^"']+)["']/i)?.[1],
      ogImageUrl(html),
    ].find((u) => u && !isBrokenThumb(u)) || ""
  );
}

/** Genre di desain baru berbahasa Indonesia; katalog memakai nama Inggris. */
const GENRE_ID_EN = {
  aksi: "Action", petualangan: "Adventure", fantasi: "Fantasy", komedi: "Comedy",
  romansa: "Romance", sekolahan: "School", misteri: "Mystery", militer: "Military",
  musik: "Music", olahraga: "Sports", sejarah: "Historical", supranatural: "Supernatural",
  horor: "Horror", antariksa: "Space", psikologis: "Psychological", sihir: "Magic",
};

/** Desain Tailwind (Des 2026): rating, sinopsis, genre, daftar episode. */
function extractTailwindDetail(html) {
  const info = html.match(/aspect-\[3\/4\][\s\S]*?(?=List Episode|<h3)/i)?.[0] || "";
  const rating = info.match(/font-extrabold["'][^>]*>\s*([\d.,]+)\s*</i)?.[1] || null;
  const sinopsis = info.match(/entry-content-single[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
  const genres = [...info.matchAll(/href=["'][^"']*\/genre\/[^"']*["'][^>]*>([^<]+)</gi)].map((m) => {
    const name = decodeEntities(m[1]).trim();
    return GENRE_ID_EN[name.toLowerCase()] || name;
  });
  const episodes = [];
  const epRe =
    /<a href=["']([^"']+)["'][^>]*>\s*([^<]+?)\s*<\/a>\s*<\/div>\s*<div[^>]*>\s*<h4[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>\s*<\/h4>\s*(?:<span[^>]*>([\s\S]*?)<\/span>)?/gi;
  for (const m of html.matchAll(epRe)) {
    const num = Number(String(m[2]).trim());
    episodes.push({
      episode: Number.isFinite(num) && num > 0 ? num : 1,
      title: cleanTitle(m[3]),
      slug: slugFromUrl(m[1]),
      source: absUrl(m[1]),
      date: stripTags(m[4] || ""),
      players: [],
    });
  }
  return { rating, sinopsis, genres, episodes };
}

export function extractAnimeDetailMeta(html, fallback = {}) {
  const h1 = cleanTitle(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "");
  const thumb = detailPosterUrl(html) || (!isBrokenThumb(fallback.thumbnail) ? fallback.thumbnail : "");
  const thumbAbs = absUrl(thumb);
  const tw = extractTailwindDetail(html);
  const rating =
    html.match(/itemprop=["']ratingValue["'][^>]*>([^<]+)/i)?.[1]?.trim() || tw.rating;
  const votes =
    html.match(/itemprop=["']ratingCount["'][^>]*content=["']([^"']+)["']/i)?.[1] || null;
  const genreBlock =
    html.match(/class=["']genre-info["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
  const genres =
    stripTags(genreBlock).match(
      /Action|Adventure|Fantasy|Isekai|Reincarnation|Comedy|Drama|Romance|Horror|Sci-Fi|School|Shounen|Seinen|Supernatural|Historical|Mecha|Ecchi|Sports|Slice of Life|Gore|Samurai|Mystery|Thriller|Military|Music/gi
    ) || tw.genres;
  const sinopsisRaw =
    html.match(/class=["']infox["'][^>]*>[\s\S]*?<p>([\s\S]*?)<\/p>/i)?.[1] ||
    tw.sinopsis ||
    html.match(/property=["']og:description["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
    "";
  const episodes = [];
  const liRe =
    /<li>[\s\S]*?<span class=["']eps["']>[\s\S]*?href=["']([^"']+)["'][^>]*>\s*([^<]+?)\s*<\/a>[\s\S]*?<span class=["']lchx["']>[\s\S]*?href=["'][^"']+["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<span class=["']date["'][^>]*>([\s\S]*?)<\/span>)?/gi;
  let em;
  while ((em = liRe.exec(html)) !== null) {
    const num = Number(String(em[2]).trim());
    episodes.push({
      episode: Number.isFinite(num) && num > 0 ? num : 1,
      title: cleanTitle(em[3]),
      slug: slugFromUrl(em[1]),
      source: absUrl(em[1]),
      date: stripTags(em[4] || ""),
      players: [],
    });
  }
  if (!episodes.length) episodes.push(...tw.episodes);
  episodes.sort((a, b) => a.episode - b.episode);
  const siteLandscape = extractSiteLandscape(html, {
    portraitUrl: thumbAbs || fallback.thumbnail,
    base: BASE,
    slug: fallback.slug,
    nama: fallback.title || fallback.nama,
    judul: h1 || fallback.title,
  });
  return {
    judul: h1 || fallback.title || fallback.slug,
    thumbnail: thumbAbs,
    thumbnail_landscape: siteLandscape || fallback.thumbnail_landscape || null,
    rating: rating ? String(rating).replace(",", ".") : null,
    votes: votes ? Number(String(votes).replace(/,/g, "")) : null,
    sinopsis: decodeEntities(stripTags(sinopsisRaw)) || `Anime ${h1 || fallback.title}.`,
    genre: [...new Set(genres)],
    episodes,
  };
}

function extractMovieDetail(html, fallback = {}) {
  const meta = extractAnimeDetailMeta(html, fallback);
  if (!meta.episodes.length && /east_player_option/i.test(html)) {
    meta.episodes.push({
      episode: 1,
      title: meta.judul || fallback.title,
      slug: fallback.slug,
      source: fallback.source,
      date: "",
      players: [],
      inline: true,
    });
  }
  if (!meta.episodes.length) {
    const watch = [
      ...html.matchAll(
        /href=["'](https?:\/\/v2\.samehadaku\.how\/(?!anime\/)([^"'?#]+-(?:movie|episode[^"'/]*))\/?)["']/gi
      ),
    ];
    for (const w of watch) {
      const href = absUrl(w[1]);
      if (/feed|wp-json/i.test(href)) continue;
      meta.episodes.push({
        episode: 1,
        title: meta.judul || fallback.title,
        slug: slugFromUrl(href),
        source: href,
        date: "",
        players: [],
      });
      break;
    }
  }
  return meta;
}

function embedUrlFromOption(tag) {
  const raw = tag.match(/data-embed=["']([\s\S]*?)["']/i)?.[1] || "";
  if (!raw) return "";
  const decoded = decodeEntities(raw);
  const src =
    decoded.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1] ||
    decoded.match(/src=["']([^"']+)["']/i)?.[1] ||
    "";
  if (!src || /just a moment|tunggu sebentar|challenges\.cloudflare|admin-ajax\.php/i.test(src)) {
    return "";
  }
  return src;
}

export function extractPlayerOptions(html) {
  const options = [];
  // Halaman tonton menaruh iframe tiap server di data-embed.
  // /anime/<slug>/ tidak punya server; tombol play membuka /<slug>/ atau /<slug>-episode-N/.
  const blockRe =
    /<[^>]*class=["'][^"']*east_player_option[^"']*["'][^>]*>[\s\S]*?<span(?:\s[^>]*)?>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const tag = m[0];
    const label = stripTags(m[1]);
    const url = embedUrlFromOption(tag);
    if (/\bdisabled\b/i.test(tag) && !url) continue;
    const post = tag.match(/data-post=["'](\d+)["']/i)?.[1];
    const nume = tag.match(/data-nume=["'](\d+)["']/i)?.[1];
    const type = tag.match(/data-type=["']([^"']+)["']/i)?.[1];
    if (!url && (!post || !nume || !type)) continue;
    options.push({
      post,
      nume,
      type,
      label,
      url,
      server:
        label.replace(/\s+\d+p$/i, "").trim().toLowerCase().replace(/\s+/g, "-") || "server",
    });
  }
  return options;
}

function iframeSrcFromAjax(html) {
  return (
    html.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1] ||
    html.match(/src=["'](https?:\/\/[^"']+)["']/i)?.[1] ||
    ""
  );
}

function inlinePlayerUrl(html) {
  const raw = iframeSrcFromAjax(html);
  if (!raw || /just a moment|tunggu sebentar|challenges\.cloudflare|admin-ajax\.php/i.test(raw)) {
    return "";
  }
  return decodeEntities(raw);
}

let samehadakuAnimePageBlocked = false;

async function resolvePlayers(page, episodeHtml) {
  const options = extractPlayerOptions(episodeHtml);
  const players = [];
  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    if (opt.url) {
      players.push({
        no: players.length + 1,
        server: opt.server,
        label: opt.label,
        url: opt.url,
        default: players.length === 0,
        post: opt.post,
        nume: opt.nume,
      });
      continue;
    }
    try {
      const body = await page.evaluate(
        async ({ post, nume, type }) => {
          const params = new URLSearchParams({
            action: "player_ajax",
            post,
            nume,
            type,
          });
          const res = await fetch("/wp-admin/admin-ajax.php", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            },
            body: params,
            credentials: "same-origin",
          });
          return await res.text();
        },
        { post: opt.post, nume: opt.nume, type: opt.type }
      );
      const url = iframeSrcFromAjax(body);
      if (!url || /just a moment|tunggu sebentar/i.test(body)) {
        console.warn(`[samehadaku-sync] skip player ${opt.label}: ajax kosong/CF`);
        continue;
      }
      players.push({
        no: players.length + 1,
        server: opt.server,
        label: opt.label,
        url,
        default: players.length === 0,
        post: opt.post,
        nume: opt.nume,
      });
    } catch (err) {
      console.warn(`[samehadaku-sync] player ${opt.label}:`, err.message);
    }
    if (i < options.length - 1) await sleep(PLAYER_AJAX_DELAY_MS);
  }
  if (!players.length) {
    const url = inlinePlayerUrl(episodeHtml);
    const opt = options[0];
    if (url) {
      console.warn(`[samehadaku-sync] ajax player diblokir Cloudflare, pakai iframe di halaman`);
      players.push({
        no: 1,
        server: opt?.server || "default",
        label: opt?.label || "Default",
        url,
        default: true,
        post: opt?.post,
        nume: opt?.nume,
      });
    }
  }
  return players;
}

function playerCount(ep) {
  return Array.isArray(ep?.players) ? ep.players.length : 0;
}

function ensureEpisodeSource(anime, ep) {
  if (ep.source) return ep.source;
  if (!anime?.slug || ep.episode == null || ep.episode === "") return "";
  ep.source = episodeWatchUrl(anime.slug, ep.episode);
  return ep.source;
}

/** Cache player per URL episode agar TV + mobile tidak scrape server dua kali. */
const scrapedPlayersBySource = new Map();

function clonePlayers(players) {
  return JSON.parse(JSON.stringify(players || []));
}

async function scrapeEpisodePlayers(page, ep) {
  const cacheKey = String(ep.source || "").trim();
  if (!ep.inline && cacheKey && scrapedPlayersBySource.has(cacheKey)) {
    ep.players = clonePlayers(scrapedPlayersBySource.get(cacheKey));
    return ep;
  }
  if (!ep.inline) {
    await page.goto(samehadakuDomain.rewrite(ep.source, BASE), { waitUntil: "domcontentloaded", timeout: 45000 });
    if (!(await waitReady(page, 15000))) throw new Error("Cloudflare timeout");
    await page.waitForTimeout(500);
  }
  const html = await page.content();
  ep.players = await resolvePlayers(page, await page.content());
  if (cacheKey && ep.players?.length) {
    scrapedPlayersBySource.set(cacheKey, clonePlayers(ep.players));
  }
  return ep;
}

function asDataDirs(dataDirs) {
  const dirs = Array.isArray(dataDirs) ? dataDirs : [dataDirs];
  return [...new Set(dirs.filter(Boolean))];
}

function dirLabel(dataDir) {
  return /[/\\]mobile$/i.test(String(dataDir).replace(/[/\\]+$/, ""))
    ? "mobile"
    : "tv";
}

function preferPlayers(episodes) {
  const latest = [...episodes].reverse().find((e) => e.players?.length);
  if (!latest?.players?.length) return [];
  const preferred =
    latest.players.find((p) => /blogspot/i.test(p.label)) ||
    latest.players.find((p) => /wibufile/i.test(p.label)) ||
    latest.players[0];
  return preferred
    ? [preferred, ...latest.players.filter((p) => p !== preferred)]
    : latest.players;
}

async function collectTerbaruListings(page) {
  const listings = [];
  const seenKey = new Set();
  for (let p = 1; p <= TERBARU_PAGES; p++) {
    const url = p <= 1 ? terbaruUrl() : `${BASE}/anime-terbaru/page/${p}/`;
    process.stdout.write(`[samehadaku-sync] terbaru ${p}/${TERBARU_PAGES} ... `);
    const ready = await gotoReady(page, url, `terbaru ${p}/${TERBARU_PAGES}`);
    if (!ready) {
      if (listings.length) {
        console.warn(`[samehadaku-sync] terbaru halaman ${p} dilewati (Cloudflare)`);
        break;
      }
      throw new Error("Cloudflare timeout (anime-terbaru)");
    }
    await page.waitForTimeout(800);
    const html = await page.content();
    const batch = extractTerbaruListings(html);
    let added = 0;
    for (const item of batch) {
      const key = `${item.slug}#${item.episode}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      listings.push(item);
      added += 1;
    }
    console.log(`${batch.length} kartu, +${added} unik (total ${listings.length})`);
    if (!batch.length && p > 1) break;
    if (p < TERBARU_PAGES) await sleep(DETAIL_DELAY_MS);
  }
  return listings;
}

function detailFromListing(item) {
  const feedEp = Number(item.episode) || 1;
  return {
    judul: item.title,
    thumbnail: item.thumbnail || "",
    thumbnail_landscape: null,
    rating: null,
    votes: null,
    sinopsis: `Anime ${item.title}.`,
    genre: [],
    episodes: [
      {
        episode: feedEp,
        title: `${item.title} Episode ${feedEp}`,
        slug: `${item.slug}-episode-${feedEp}`,
        source: item.episode_source,
        date: item.released_on || "",
        released_at: new Date().toISOString(),
        players: [],
      },
    ],
  };
}

async function applyTerbaruToCatalog(page, dataDir, listings) {
  const file = join(dataDir, "anime.json");
  const existing = await readJsonArray(file);
  const bySlug = new Map(existing.map((a) => [a.slug, a]));
  const label = dirLabel(dataDir);
  console.log(`[samehadaku-sync] terbaru apply → ${label} (${existing.length} judul)`);

  // Simpan feed "Anime Terbaru" (episode rilis, descending)
  await mergeAnimeLatestFeed(dataDir, listings);

  // Grup: slug → episode terbaru yang muncul di feed
  const byAnime = new Map();
  // Semua nomor episode per slug di feed: rilis batch (mis. 10 eps sekaligus) ikut di-scrape.
  const feedNums = new Map();
  for (const item of listings) {
    if (!feedNums.has(item.slug)) feedNums.set(item.slug, new Set());
    feedNums.get(item.slug).add(Number(item.episode));
  }
  for (const item of listings) {
    const cur = byAnime.get(item.slug);
    if (!cur) {
      byAnime.set(item.slug, item);
      continue;
    }
    const a = Number(item.episode) || 0;
    const b = Number(cur.episode) || 0;
    if (a >= b) byAnime.set(item.slug, item);
  }

  let addedAnime = 0;
  let updatedAnime = 0;
  let addedEps = 0;
  const touched = [];
  let changed = false;

  const jobs = [...byAnime.values()];
  for (let i = 0; i < jobs.length; i++) {
    const item = jobs[i];
    const current = bySlug.get(item.slug);

    try {
      if (!current) {
        // Anime baru: ambil meta + daftar eps, isi player hanya utk episode dari feed (+ sisanya kosong dulu)
        console.log(`[samehadaku-sync] anime baru ${item.slug} (ep ${item.episode})`);
        let detail = null;
        if (!samehadakuAnimePageBlocked) {
          try {
            await page.goto(samehadakuDomain.rewrite(item.source, BASE), { waitUntil: "domcontentloaded", timeout: 45000 });
            if (await waitReady(page, 8000)) {
              await page.waitForTimeout(400);
              detail = extractAnimeDetailMeta(await page.content(), item);
            } else {
              samehadakuAnimePageBlocked = true;
            }
          } catch (err) {
            samehadakuAnimePageBlocked = true;
            console.warn(`[samehadaku-sync] ${item.slug} detail: ${err.message}`);
          }
        }
        if (!detail?.episodes?.length) {
          console.warn(`[samehadaku-sync] ${item.slug}: halaman anime kena Cloudflare, pakai kartu + episode`);
          detail = detailFromListing(item);
        }

        // Pastikan episode dari feed ada di daftar
        const feedEp = Number(item.episode);
        let epRow = detail.episodes.find((e) => Number(e.episode) === feedEp);
        if (!epRow) {
          epRow = {
            episode: feedEp,
            title: `${detail.judul || item.title} Episode ${feedEp}`,
            slug: `${item.slug}-episode-${feedEp}`,
            source: item.episode_source,
            date: item.released_on || "",
            released_at: new Date().toISOString(),
            players: [],
          };
          detail.episodes.push(epRow);
          detail.episodes.sort((a, b) => a.episode - b.episode);
        } else if (item.released_on && !epRow.date) {
          epRow.date = item.released_on;
          epRow.released_at = epRow.released_at || new Date().toISOString();
        }

        // Scrape players: semua episode yang muncul di feed + 3 terbaru
        const inFeed = feedNums.get(item.slug);
        const toFetch = detail.episodes
          .filter((e) => e.source)
          .sort((a, b) => b.episode - a.episode)
          .filter((e, idx) => idx < 3 || inFeed.has(Number(e.episode)));
        for (let j = 0; j < toFetch.length; j++) {
          await scrapeEpisodePlayers(page, toFetch[j]);
          if (j < toFetch.length - 1) await sleep(DETAIL_DELAY_MS);
        }
        if (needsEpisodeBackfill({ thumbnail: detail.thumbnail, episodes: detail.episodes, slug: item.slug, judul: detail.judul })) {
          const holder = {
            slug: item.slug,
            judul: detail.judul,
            nama: item.title,
            thumbnail: detail.thumbnail,
            episodes: detail.episodes,
          };
          const filled = await completeFromWatchPage(page, holder);
          detail.episodes = holder.episodes;
          detail.thumbnail = holder.thumbnail;
          if (filled) console.log(`[samehadaku-sync] backfill baru ${item.slug} +${filled} episode`);
        }

        const nama = (detail.judul || item.title).replace(/\s*\(\d{4}\)\s*$/, "").trim();
        const entry = {
          type: "anime",
          source_site: "samehadaku",
          nama,
          judul: detail.judul,
          tahun: plausibleReleaseYear(detail.judul),
          thumbnail: detail.thumbnail || item.thumbnail,
          rating: detail.rating,
          votes: detail.votes,
          durasi: detail.episodes.length ? `${detail.episodes.length} eps` : "",
          episodes_count: detail.episodes.length,
          genre: detail.genre,
          sinopsis: detail.sinopsis,
          related: [],
          slug: item.slug,
          source: item.source,
          season_label: "",
          episodes: detail.episodes,
          players: preferPlayers(detail.episodes),
          id: nextId(existing),
          is_new: true,
        };
        if (detail.thumbnail_landscape) {
          entry.thumbnail_landscape = detail.thumbnail_landscape;
        }

        if (!entry.episodes.some((e) => e.players?.length)) {
          console.warn(`[samehadaku-sync] skip ${item.slug}: tidak ada server`);
        } else {
          existing.unshift(entry);
          bySlug.set(entry.slug, entry);
          addedAnime += 1;
          addedEps += toFetch.filter((e) => e.players?.length).length;
          touched.push(entry.slug);
          changed = true;
        }
      } else {
        // Anime lama: hanya tambah episode baru (tanpa refresh player yang sudah ada)
        const knownNums = new Set((current.episodes || []).map((e) => Number(e.episode)));
        const feedEp = Number(item.episode);
        if (knownNums.has(feedEp)) {
          // Episode feed yang tersimpan tanpa server (mis. dulu di luar batas 3 terbaru): scrape ulang.
          const inFeed = feedNums.get(item.slug);
          const empty = (current.episodes || []).filter(
            (e) => e.source && !e.players?.length && inFeed.has(Number(e.episode))
          );
          let healed = 0;
          for (const ep of empty) {
            try {
              await scrapeEpisodePlayers(page, ep);
              if (ep.players?.length) healed += 1;
            } catch (err) {
              console.warn(`[samehadaku-sync] ${item.slug} #${ep.episode}: ${err.message}`);
            }
            await sleep(DETAIL_DELAY_MS);
          }
          if (healed) {
            current.players = preferPlayers(current.episodes);
            updatedAnime += 1;
            touched.push(item.slug);
            changed = true;
            console.log(`[samehadaku-sync] isi server ${item.slug} ${healed}/${empty.length} episode`);
          }
          if (needsEpisodeBackfill(current)) {
            const filled = await completeFromWatchPage(page, current);
            if (filled || !isBrokenThumb(current.thumbnail)) {
              updatedAnime += 1;
              addedEps += filled;
              touched.push(item.slug);
              changed = true;
              if (filled) console.log(`[samehadaku-sync] backfill ${item.slug} +${filled} episode`);
            }
          }
          continue;
        }
        console.log(`[samehadaku-sync] +ep ${item.slug} #${feedEp}`);
        const ep = {
          episode: feedEp,
          title: `${current.judul || current.nama} Episode ${feedEp}`,
          slug: `${item.slug}-episode-${feedEp}`,
          source: item.episode_source,
          date: item.released_on || "",
          released_at: new Date().toISOString(),
          players: [],
        };
        await scrapeEpisodePlayers(page, ep);
        if (!ep.players?.length) {
          console.warn(`[samehadaku-sync] ep ${feedEp} tanpa server, tetap disimpan`);
        }
        current.episodes = [...(current.episodes || []), ep].sort(
          (a, b) => a.episode - b.episode
        );
        current.episodes_count = current.episodes.length;
        current.durasi = `${current.episodes.length} eps`;
        current.players = preferPlayers(current.episodes);
        if (!isBrokenThumb(item.thumbnail) && isBrokenThumb(current.thumbnail)) {
          current.thumbnail = item.thumbnail;
        }
        updatedAnime += 1;
        addedEps += 1;
        touched.push(item.slug);
        changed = true;
      }
    } catch (err) {
      console.warn(`[samehadaku-sync] ${item.slug}:`, err.message);
    }

    if (i < jobs.length - 1) await sleep(DETAIL_DELAY_MS);
  }

  if (changed) {
    const reindexed = existing.map((row, idx) => ({ ...row, id: idx + 1 }));
    await writeFile(file, JSON.stringify(reindexed, null, 2) + "\n", "utf8");
  }

  return {
    target: dirLabel(dataDir),
    checked: listings.length,
    anime_touched: [...new Set(touched)].length,
    added: addedAnime,
    updated: updatedAnime,
    episodes_added: addedEps,
    players_refreshed: 0,
    slugs: [...new Set(touched)],
  };
}

async function syncAnimeTerbaru(page, dataDirs) {
  const dirs = asDataDirs(dataDirs);
  const listings = await collectTerbaruListings(page);
  const results = [];
  for (const dataDir of dirs) {
    results.push(await applyTerbaruToCatalog(page, dataDir, listings));
  }
  return results.length === 1 ? results[0] : results;
}

async function collectMovieListings(page) {
  const listings = [];
  for (let p = 1; p <= MOVIE_PAGES; p++) {
    const url = p <= 1 ? movieUrl() : `${BASE}/anime-movie/page/${p}/`;
    process.stdout.write(`[samehadaku-sync] movie list ${p}/${MOVIE_PAGES} ... `);
    const ready = await gotoReady(page, url, `movie ${p}/${MOVIE_PAGES}`);
    if (!ready) {
      console.warn(`[samehadaku-sync] movie halaman ${p} dilewati (Cloudflare)`);
      break;
    }
    await page.waitForTimeout(800);
    const html = await page.content();
    const batch = extractMovieListings(html);
    for (const item of batch) {
      if (!listings.some((x) => x.slug === item.slug)) listings.push(item);
    }
    console.log(`${batch.length} kartu (unique ${listings.length})`);
    if (!batch.length && p > 1) break;
    if (p < MOVIE_PAGES) await sleep(DETAIL_DELAY_MS);
  }
  return listings;
}

async function applyMoviesToCatalog(page, dataDir, listings) {
  const file = join(dataDir, "anime-movies.json");
  const existing = await readJsonArray(file);
  const bySlug = new Map(existing.map((a) => [a.slug, a]));
  console.log(
    `[samehadaku-sync] movie apply → ${dirLabel(dataDir)} (${existing.length} judul)`
  );

  const newcomers = listings.filter((l) => !bySlug.has(l.slug));
  const added = [];

  for (let i = 0; i < newcomers.length; i++) {
    const item = newcomers[i];
    console.log(`[samehadaku-sync] movie baru ${item.slug}`);
    try {
      let detail = null;
      if (!samehadakuAnimePageBlocked) {
        try {
          await page.goto(samehadakuDomain.rewrite(item.source, BASE), { waitUntil: "domcontentloaded", timeout: 45000 });
          if (await waitReady(page, 8000)) {
            await page.waitForTimeout(400);
            detail = extractMovieDetail(await page.content(), item);
          } else {
            samehadakuAnimePageBlocked = true;
          }
        } catch (err) {
          samehadakuAnimePageBlocked = true;
          console.warn(`[samehadaku-sync] movie ${item.slug} detail: ${err.message}`);
        }
      }
      if (!detail?.episodes?.length) {
        console.warn(`[samehadaku-sync] movie ${item.slug}: halaman anime kena Cloudflare, coba URL tonton`);
        detail = {
          judul: item.title,
          thumbnail: item.thumbnail || "",
          thumbnail_landscape: null,
          rating: null,
          votes: null,
          sinopsis: `Anime ${item.title}.`,
          genre: item.genre || [],
          episodes: [
            {
              episode: 1,
              title: item.title,
              slug: item.slug,
              source: `${BASE}/${item.slug}/`,
              date: "",
              players: [],
            },
          ],
        };
      }
      for (let j = 0; j < detail.episodes.length; j++) {
        const ep = detail.episodes[j];
        if (ep.inline) {
          ep.players = await resolvePlayers(page, html);
        } else {
          await scrapeEpisodePlayers(page, ep);
        }
        if (j < detail.episodes.length - 1) await sleep(DETAIL_DELAY_MS);
      }
      if (!detail.episodes.some((e) => e.players?.length)) {
        console.warn(`[samehadaku-sync] skip movie ${item.slug}: tanpa server`);
        continue;
      }
      const nama = (detail.judul || item.title).replace(/\s*\(\d{4}\)\s*$/, "").trim();
      const entry = {
        type: "anime-movie",
        source_site: "samehadaku",
        nama,
        judul: detail.judul,
        tahun: plausibleReleaseYear(detail.judul),
        thumbnail: detail.thumbnail || item.thumbnail,
        rating: detail.rating,
        votes: detail.votes,
        durasi: "Movie",
        episodes_count: detail.episodes.length,
        genre: detail.genre,
        sinopsis: detail.sinopsis,
        related: [],
        slug: item.slug,
        source: item.source,
        season_label: "",
        episodes: detail.episodes,
        players: preferPlayers(detail.episodes),
        id: nextId([...existing, ...added]),
        is_new: true,
      };
      if (detail.thumbnail_landscape) {
        entry.thumbnail_landscape = detail.thumbnail_landscape;
      }
      added.push(entry);
      bySlug.set(entry.slug, entry);
    } catch (err) {
      console.warn(`[samehadaku-sync] movie ${item.slug}:`, err.message);
    }
    if (i < newcomers.length - 1) await sleep(DETAIL_DELAY_MS);
  }

  if (added.length) {
    const merged = [...added, ...existing].map((row, idx) => ({ ...row, id: idx + 1 }));
    await writeFile(file, JSON.stringify(merged, null, 2) + "\n", "utf8");
  }

  return {
    target: dirLabel(dataDir),
    checked: listings.length,
    added: added.length,
    updated: 0,
    slugs: added.map((m) => m.slug),
  };
}

async function syncAnimeMovies(_page, dataDirs) {
  const dirs = asDataDirs(dataDirs);
  console.log("[samehadaku-sync] anime movie dinonaktifkan");
  const results = dirs.map((dataDir) => ({
    target: dirLabel(dataDir),
    checked: 0,
    added: 0,
    updated: 0,
    slugs: [],
    skipped: true,
  }));
  return results.length === 1 ? results[0] : results;
}

/**
 * Parse kartu jadwal di tab hari yang sedang aktif.
 * @param {import('playwright').Page} page
 */
async function extractScheduleDayItems(page, rootSel = ".result-schedule") {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return [];
    const posts = [...root.querySelectorAll(".animepost")];
    return posts
      .map((post) => {
        const link =
          post.querySelector("a[href*='/anime/']") ||
          post.querySelector("a[href]");
        const href = link?.href || "";
        const slugMatch = href.match(/\/anime\/([^/?#]+)/i);
        const slug = slugMatch ? slugMatch[1] : "";
        const title =
          post.querySelector(".data .title")?.textContent?.trim() ||
          post.querySelector("img[alt]")?.getAttribute("alt")?.trim() ||
          "";
        const genreText =
          post.querySelector(".data .type")?.textContent?.trim() || "";
        const thumb =
          post.querySelector("img.anmsa")?.getAttribute("src") ||
          post.querySelector("img")?.getAttribute("src") ||
          "";
        const scoreRaw = post.querySelector(".score")?.textContent || "";
        const rating = scoreRaw.replace(/[^\d.]/g, "").trim();
        const type =
          post.querySelector(".content-thumb .type")?.textContent?.trim() ||
          "";
        const timeRaw =
          post.querySelector(".ltseps")?.textContent ||
          post.querySelector(".data_tw")?.textContent ||
          "";
        const timeMatch = String(timeRaw).match(/(\d{1,2}:\d{2})/);
        return {
          slug,
          judul: title,
          nama: title,
          thumbnail: thumb,
          rating,
          type,
          genre: genreText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          time: timeMatch ? timeMatch[1] : "",
          source: href,
        };
      })
      .filter((row) => row.slug);
  }, rootSel);
}

/** Desain lama: klik tab hari (AJAX) lalu baca isinya; null bila tab tidak ada. */
async function scheduleTabItems(page, meta) {
  const tab = page.locator(`.east_days_option[data-day="${meta.day}"]`).first();
  if ((await tab.count()) === 0) {
    console.warn(`[samehadaku-sync] tab ${meta.day} tidak ditemukan`);
    return null;
  }

  await tab.click();
  await page.waitForTimeout(SCHEDULE_DAY_DELAY_MS);
  await page
    .waitForFunction(
      (day) => {
        const on = document.querySelector(
          `.east_days_option.on[data-day="${day}"]`
        );
        const box = document.querySelector(".result-schedule");
        if (!on || !box) return false;
        return (
          box.querySelector(".animepost") != null ||
          box.querySelector(".noschedule") != null ||
          /tidak ada|no schedule/i.test(box.textContent || "")
        );
      },
      meta.day,
      { timeout: 20000 }
    )
    .catch(() => {});
  return extractScheduleDayItems(page);
}

/**
 * Scrape jadwal rilis mingguan → anime-schedule.json
 * @param {import('playwright').Page} page
 * @param {string|string[]} dataDirs
 */
export async function syncAnimeSchedule(page, dataDirs) {
  const dirs = asDataDirs(dataDirs);
  process.stdout.write(`[samehadaku-sync] jadwal-rilis ... `);
  await page.goto(scheduleUrl(), {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  if (!(await waitReady(page, 20000))) {
    throw new Error("Cloudflare timeout (jadwal-rilis)");
  }
  // Desain baru (Alpine.js): semua hari sudah ada di HTML, tanpa tab AJAX.
  const staticDays = (await page.locator(".result-schedule[x-show]").count()) > 0;
  if (!staticDays) await page.waitForSelector(".east_days_option[data-day]", { timeout: 30000 });
  await page.waitForTimeout(600);

  const days = [];
  let totalItems = 0;

  for (const meta of SCHEDULE_DAYS) {
    const rawItems = staticDays
      ? await extractScheduleDayItems(page, `.result-schedule[x-show*="'${meta.day}'"]`)
      : await scheduleTabItems(page, meta);
    if (!rawItems) {
      days.push({ day: meta.day, label: meta.label, items: [] });
      continue;
    }
    const seen = new Set();
    const items = [];
    for (const row of rawItems) {
      if (seen.has(row.slug)) continue;
      seen.add(row.slug);
      items.push({
        slug: row.slug,
        judul: cleanTitle(row.judul || row.nama || row.slug),
        nama: cleanTitle(row.nama || row.judul || row.slug),
        thumbnail: absUrl(row.thumbnail),
        rating: row.rating || "",
        type: row.type || "",
        genre: Array.isArray(row.genre) ? row.genre : [],
        time: row.time || "",
        source: absUrl(row.source || `${BASE}/anime/${row.slug}/`),
      });
    }

    days.push({ day: meta.day, label: meta.label, items });
    totalItems += items.length;
    process.stdout.write(`${meta.label}:${items.length} `);
  }
  // Markup berubah lagi → jangan timpa jadwal lama dengan kosong.
  if (!totalItems) throw new Error("jadwal-rilis kosong (markup berubah?)");

  const payload = {
    source: scheduleUrl(),
    scraped_at: new Date().toISOString(),
    timezone: "Asia/Jakarta",
    days,
  };

  for (const dataDir of dirs) {
    const file = join(dataDir, "anime-schedule.json");
    await writeFile(file, JSON.stringify(payload, null, 2) + "\n", "utf8");
  }
  console.log(
    `→ ${totalItems} item → anime-schedule.json (${dirs.map(dirLabel).join(", ")})`
  );

  return {
    days: days.length,
    items: totalItems,
    file: "anime-schedule.json",
  };
}

/**
 * Hanya scrape jadwal (browser sendiri). Untuk `npm run scrape:anime-schedule`.
 * @param {string} dataDir
 */
export async function scrapeAnimeScheduleOnly(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const browser = await launchBrowser();
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1365, height: 900 },
    locale: "id-ID",
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
  const page = await context.newPage();
  try {
    await warmupSamehadaku(page);
    return await syncAnimeSchedule(page, dataDir);
  } finally {
    await browser.close();
  }
}

/**
 * @param {string} dataDir public/data (TV)
 * @param {string[]} [extraDirs] mis. public/data/mobile
 */
export async function syncSamehadakuCatalog(dataDir, extraDirs = []) {
  const dirs = asDataDirs([dataDir, ...extraDirs]);
  for (const dir of dirs) await mkdir(dir, { recursive: true });
  const browser = await launchBrowser();
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1365, height: 900 },
    locale: "id-ID",
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
  const page = await context.newPage();

  try {
    await warmupSamehadaku(page);
    // URL domain lama di katalog (source/thumbnail) → domain aktif.
    await samehadakuDomain.migrate(dirs);

    const animeAll = await syncAnimeTerbaru(page, dirs);
    const moviesAll = await syncAnimeMovies(page, dirs);
    const animeRows = Array.isArray(animeAll) ? animeAll : [animeAll];
    const movieRows = Array.isArray(moviesAll) ? moviesAll : [moviesAll];
    let schedule = { days: 0, items: 0, error: null };
    try {
      schedule = await syncAnimeSchedule(page, dirs);
    } catch (err) {
      console.warn("[samehadaku-sync] jadwal-rilis:", err.message);
      schedule = { days: 0, items: 0, error: err.message };
    }
    return {
      anime: animeRows[0],
      animeMobile: animeRows[1] || null,
      animeMovies: movieRows[0],
      animeMoviesMobile: movieRows[1] || null,
      schedule,
    };
  } finally {
    await browser.close();
  }
}

/**
 * Legacy: refresh sparse player sudah dinonaktifkan (terlalu lambat di scheduler).
 * Tetap diekspor agar script lama tidak rusak.
 */
export async function refreshSparseAnimePlayers(dataDir, opts = {}) {
  console.log(
    "[samehadaku-sync] refreshSparseAnimePlayers dinonaktifkan (pakai repair:episode bila perlu)"
  );
  return {
    refreshed: 0,
    slugs: [],
    checked: 0,
    skipped: true,
    limit: Number(opts.limit) || 0,
  };
}

function sameEpisode(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) < 1e-9;
  return String(a) === String(b);
}

async function loadAnimeCatalogs(dataDirs) {
  const dirs = asDataDirs(dataDirs);
  const catalogs = [];
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    const file = join(dir, "anime.json");
    catalogs.push({
      dir,
      file,
      label: dirLabel(dir),
      list: await readJsonArray(file),
    });
  }
  return catalogs;
}

/** Episode di halaman detail anime (URL episode tidak bisa ditebak dari slug lagi). */
async function detailEpisode(page, anime, epNum) {
  try {
    const url = samehadakuDomain.rewrite(anime.source || `${BASE}/anime/${anime.slug}/`, BASE);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    if (!(await waitReady(page, 12000))) return null;
    const { episodes } = extractAnimeDetailMeta(await page.content(), anime);
    return episodes.find((e) => sameEpisode(e.episode, epNum)) || null;
  } catch {
    return null;
  }
}

async function repairOneOnPage(page, catalogs, slug, epNum) {
  let found = catalogs.some((cat) => cat.list.some((a) => a.slug === slug));
  if (!found) {
    const detailUrl = `${BASE}/anime/${slug}/`;
    console.log(`[repair] anime belum di katalog, ambil ${detailUrl}`);
    await page.goto(detailUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
    if (!(await waitReady(page))) throw new Error("Cloudflare timeout (detail)");
    await page.waitForTimeout(600);
    const detail = extractAnimeDetailMeta(await page.content(), { slug, source: detailUrl });
    const nama = (detail.judul || slug).replace(/\s*\(\d{4}\)\s*$/, "").trim();
    for (const cat of catalogs) {
      if (cat.list.some((a) => a.slug === slug)) continue;
      cat.list.unshift({
        type: "anime",
        source_site: "samehadaku",
        nama,
        judul: detail.judul,
        tahun: plausibleReleaseYear(detail.judul),
        thumbnail: detail.thumbnail || "",
        rating: detail.rating,
        votes: detail.votes,
        durasi: detail.episodes.length ? `${detail.episodes.length} eps` : "",
        episodes_count: detail.episodes.length,
        genre: detail.genre,
        sinopsis: detail.sinopsis,
        related: [],
        slug,
        source: detailUrl,
        season_label: "",
        episodes: JSON.parse(JSON.stringify(detail.episodes)),
        players: [],
        id: nextId(cat.list),
        is_new: false,
      });
    }
  }

  const primaryRow = catalogs[0].list.find((a) => a.slug === slug);
  const known = primaryRow?.episodes?.find((e) => sameEpisode(e.episode, epNum));
  const fromDetail = primaryRow && !known?.source ? await detailEpisode(page, primaryRow, epNum) : null;

  for (const cat of catalogs) {
    const row = cat.list.find((a) => a.slug === slug);
    if (!row) continue;
    row.episodes = Array.isArray(row.episodes) ? row.episodes : [];
    let ep = row.episodes.find((e) => sameEpisode(e.episode, epNum));
    if (!ep) {
      ep = {
        episode: epNum,
        title: `${row.judul || row.nama || slug} Episode ${epNum}`,
        slug: fromDetail?.slug || `${slug}-episode-${epNum}`,
        source: fromDetail?.source || episodeWatchUrl(slug, epNum),
        date: fromDetail?.date || "",
        released_at: new Date().toISOString(),
        players: [],
      };
      row.episodes.push(ep);
      row.episodes.sort((a, b) => Number(a.episode) - Number(b.episode));
      row.episodes_count = row.episodes.length;
    } else {
      if (!ep.source && fromDetail) ep.source = fromDetail.source;
      ensureEpisodeSource(row, ep);
    }
  }

  const primary = catalogs[0].list.find((a) => a.slug === slug);
  const primaryEp = primary?.episodes?.find((e) => sameEpisode(e.episode, epNum));
  if (!primaryEp) throw new Error(`episode ${epNum} tidak ditemukan`);

  const before = playerCount(primaryEp);
  console.log(`[repair] ${slug} #${epNum} (${before} players) → scrape`);
  await scrapeEpisodePlayers(page, primaryEp);
  const players = clonePlayers(primaryEp.players);
  const after = players.length;

  if (!after) {
    console.warn(`[repair] ${slug} #${epNum}: kosong, katalog tidak diubah`);
    return { slug, episode: epNum, before, after, updated: false };
  }

  for (const cat of catalogs) {
    const row = cat.list.find((a) => a.slug === slug);
    const ep = row?.episodes?.find((e) => sameEpisode(e.episode, epNum));
    if (!row || !ep) continue;
    ep.players = clonePlayers(players);
    ep.source = primaryEp.source || ep.source;
    row.players = preferPlayers(row.episodes);
    row.episodes_count = row.episodes.length;
    const reindexed = cat.list.map((item, idx) => ({ ...item, id: idx + 1 }));
    await writeFile(cat.file, JSON.stringify(reindexed, null, 2) + "\n", "utf8");
    console.log(`[repair] tulis ${cat.label} ${slug} #${epNum}: ${before} → ${after}`);
  }

  return { slug, episode: epNum, before, after, updated: true };
}

async function withRepairBrowser(fn) {
  const browser = await launchBrowser();
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1365, height: 900 },
    locale: "id-ID",
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
  const page = await context.newPage();
  try {
    await warmupSamehadaku(page);
    return await fn(page);
  } finally {
    await browser.close();
  }
}

/**
 * Scrape ulang 1 episode (TV + mobile) dari laporan player HP.
 * Tidak menjalankan sync katalog penuh.
 *
 * @param {string|string[]} dataDirs
 * @param {{ slug: string, episode: number|string }} opts
 */
export async function repairAnimeEpisode(dataDirs, opts = {}) {
  const slug = String(opts.slug || "")
    .trim()
    .toLowerCase();
  const epNum = Number(opts.episode);
  if (!slug || !Number.isFinite(epNum) || epNum <= 0) {
    throw new Error("slug/episode tidak valid");
  }
  const catalogs = await loadAnimeCatalogs(dataDirs);
  return withRepairBrowser((page) => repairOneOnPage(page, catalogs, slug, epNum));
}

/**
 * Proses antrean laporan harian (satu browser).
 * @param {string|string[]} dataDirs
 * @param {{ slug: string, episode: number|string }[]} items
 * @param {{ delayMs?: number, limit?: number }} [opts]
 */
export async function repairAnimeEpisodeBatch(dataDirs, items, opts = {}) {
  const delayMs = Math.max(0, Number(opts.delayMs ?? DETAIL_DELAY_MS) || 0);
  const limit = Math.max(1, Number(opts.limit ?? 40) || 40);
  const jobs = [];
  const seen = new Set();
  for (const raw of items || []) {
    const slug = String(raw?.slug || "")
      .trim()
      .toLowerCase();
    const epNum = Number(raw?.episode);
    if (!slug || !Number.isFinite(epNum) || epNum <= 0) continue;
    const key = `${slug}#${epNum}`;
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push({ slug, episode: epNum, reports: Number(raw.reports) || 1 });
  }
  jobs.sort((a, b) => b.reports - a.reports);
  const batch = jobs.slice(0, limit);
  if (!batch.length) {
    return { processed: 0, updated: 0, failed: [], skipped: jobs.length };
  }

  const catalogs = await loadAnimeCatalogs(dataDirs);
  const results = [];
  await withRepairBrowser(async (page) => {
    for (let i = 0; i < batch.length; i++) {
      const job = batch[i];
      try {
        const row = await repairOneOnPage(page, catalogs, job.slug, job.episode);
        results.push(row);
      } catch (err) {
        console.warn(`[repair] ${job.slug} #${job.episode}:`, err.message);
        results.push({
          slug: job.slug,
          episode: job.episode,
          updated: false,
          error: err.message,
        });
      }
      if (i < batch.length - 1) await sleep(delayMs);
    }
  });

  return {
    processed: results.length,
    updated: results.filter((r) => r.updated).length,
    failed: results.filter((r) => !r.updated),
    leftover: jobs.slice(limit),
    results,
  };
}

/**
 * Cek ringan halaman 1 /anime-terbaru/: ada episode yang belum ada di anime-latest.json?
 * @returns {Promise<{ checked: number, fresh: string[] }>}
 */
export async function checkSamehadakuFirstPage(dataDir) {
  const known = new Set(
    (await readJsonArray(join(dataDir, "anime-latest.json"))).map(
      (row) => `${row.anime_slug}#${row.episode}`
    )
  );
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    BASE = await samehadakuDomain.resolve({
      verify: (origin) => gotoReady(page, `${origin}/anime-terbaru/`, `domain ${origin}`),
    });
    if (!(await gotoReady(page, terbaruUrl(), "cek terbaru"))) {
      throw new Error("Cloudflare timeout (anime-terbaru)");
    }
    await page.waitForTimeout(800);
    const items = extractTerbaruListings(await page.content());
    const fresh = items
      .map((i) => `${i.slug}#${i.episode}`)
      .filter((key) => !known.has(key));
    return { checked: items.length, fresh };
  } finally {
    await browser.close();
  }
}
