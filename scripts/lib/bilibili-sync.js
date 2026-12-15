/**
 * Bilibili.tv (Bstation) → katalog WEBUNIME. API JSON publik, tanpa login/browser.
 *
 * Anime + donghua (anime.json TV + mobile):
 *   /ogv/index/items_v2   → semua judul (±1100)       — impor penuh
 *   /anime/timeline       → judul tayang minggu ini    — sync rutin
 *   /ogv/play/season_info + /ogv/play/episodes → meta + episode
 *   Hanya episode gratis (limit 0); episode Premium biasanya gratis seminggu kemudian
 *   dan terambil di sync berikutnya. Merge memakai aturan Oploverz (server ditambah ke
 *   judul yang sudah ada, judul baru bila belum ada).
 *
 * Film Indonesia (indonesia.json): unggahan user (UGC) lewat /search_v2, disaring:
 *   durasi ≥ 60 menit, judul punya tahun, bukan "sub indo"/episode/trailer, berlabel
 *   Indonesia atau cocok dengan film yang sudah ada di katalog, dan sumbernya minimal 720p.
 *
 * Player = halaman Bstation (/id/play/..., /id/video/...) di iframe; frontend memotongnya
 * ke kotak video (lihat BILIBILI_CROP di src/main.js). CDN video bilibili mewajibkan
 * Referer bilibili.tv, jadi video tidak bisa diputar langsung dari situs ini.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeSeriesIntoCatalogs, readArray, writeCatalog } from "./oploverz-sync.js";
import { buildIndonesiaMovie, indonesiaDedupeKey } from "./kconaz-indonesia.js";

const API = "https://api.bilibili.tv/intl/gateway/web";
const SITE = "https://www.bilibili.tv/id";
const SRC = "bilibili";
const LABEL = "Bstation";
// Bilibili memblokir IP (HTTP 412) bila request terlalu rapat → berurutan + jeda, berhenti saat 412.
const DELAY_MS = 1500;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, params = {}, tries = 3) {
  const qs = new URLSearchParams({ s_locale: "id_ID", platform: "web", ...params });
  const url = `${API}${path}?${qs}`;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Referer: "https://www.bilibili.tv/", Accept: "application/json" },
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 412) throw Object.assign(new Error("HTTP 412 (dibatasi bilibili)"), { rateLimited: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== 0) throw new Error(`code ${json.code} ${json.message || ""}`.trim());
      return json.data || {};
    } catch (err) {
      lastErr = err;
      if (err.rateLimited) break;
      await sleep(1500 * (i + 1));
    }
  }
  throw Object.assign(new Error(`${path}: ${lastErr?.message}`), { rateLimited: Boolean(lastErr?.rateLimited) });
}

/** Berurutan dengan jeda; berhenti (sisanya null) begitu bilibili membalas 412. */
async function politeMap(items, fn, label) {
  const out = [];
  for (const [i, item] of items.entries()) {
    try {
      out.push(await fn(item));
    } catch (err) {
      if (err.rateLimited) {
        console.warn(`[${label}] dibatasi bilibili (412) setelah ${i}/${items.length}; lanjutkan nanti`);
        return { out, stopped: true };
      }
      console.warn(`[${label}] ${item?.aid || item}: ${err.message}`);
      out.push(null);
    }
    if (i < items.length - 1) await sleep(DELAY_MS);
  }
  return { out, stopped: false };
}

export function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function player(url, n = 1, src = SRC, label = LABEL) {
  return { server: src, label: n > 1 ? `${label} ${n}` : label, url, default: false, source: src };
}

// Versi dub = season terpisah di Bstation. Indo → sumber sendiri (tidak menimpa server sub);
// JP/CN = audio asli → versi biasa; bahasa lain (Thai, Inggris, ...) dilewati.
const DUB_SUFFIX_RE =
  /\s*[([][^()[\]]*\bdub[^()[\]]*[)\]]\s*$|\s+(?:dub(?:bing)?(?:\s+versi)?\s+\w+|\w+\s+dub)\s*$/i;
const DUB_SRC = `${SRC}_dub`;

/** → { title, kind: "sub" | "dub" | "skip" } */
export function dubInfo(rawTitle) {
  const title = String(rawTitle || "").trim();
  const m = title.match(DUB_SUFFIX_RE);
  if (!m || !/dub/i.test(m[0])) return { title, kind: "sub" };
  const clean = title.slice(0, m.index).trim();
  if (/indo/i.test(m[0])) return { title: clean, kind: "dub" };
  if (/\b(jp|jpn|jepang|japan|cn|china|mandarin)\b/i.test(m[0])) return { title: clean, kind: "sub" };
  return { title: clean, kind: "skip" };
}

/**
 * Judul Bstation berbahasa Inggris/Indonesia, katalog memakai romaji → cari romaji/Inggris di
 * AniList dari judul asli. Hanya nama tambahan untuk pencocokan (season tetap wajib sama).
 * Dipakai hanya bila judul asli AniList sama persis: pencarian AniList longgar dan bisa jatuh
 * ke season lain ("桃源暗鬼 日光編" → Tougen Anki S1), sedangkan judul Bstation sering tanpa nomor season.
 */
const nativeKey = (t) => String(t || "").normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Sama, atau beda ≤10% huruf (partikel kana) dengan angka/penanda season identik. */
export function sameNative(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const marks = (t) => (t.match(/[0-9①-⑳]|期|季|章|編|篇|部/g) || []).join("");
  if (marks(a) !== marks(b)) return false;
  return editDistance(a, b) <= Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.1));
}

const isLatin = (x) => Boolean(x) && /^[\u0000-\u024f\s]+$/.test(x);
const titleKey = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");

/** Satu pencarian AniList (90 request/menit → jeda 700 ms, tunggu bila 429). */
async function anilistSearch(search) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: "query($s:String){Media(search:$s,type:ANIME){title{romaji english native} synonyms}}",
          variables: { s: search },
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 429) {
        await sleep((Number(res.headers.get("retry-after")) || 30) * 1000);
        continue;
      }
      const media = (await res.json())?.data?.Media || null;
      await sleep(700);
      return media;
    } catch {
      await sleep(1500);
    }
  }
  return null; // AniList opsional
}

const namesOf = (m) => [m.title.romaji, m.title.english, ...(m.synonyms || [])].filter(isLatin);

export async function anilistNames(native) {
  const want = nativeKey(native);
  const tries = [native, native.split(/[\s　【（(〜~]/)[0]].filter((q, i, a) => q && q.length >= 2 && a.indexOf(q) === i);
  for (const q of tries) {
    const m = await anilistSearch(q);
    if (m && sameNative(nativeKey(m.title.native), want)) return namesOf(m);
  }
  return [];
}

/**
 * Judul Inggris Bstation ("Demon Slayer: … Swordsmith Village Arc") → romaji AniList, hanya bila
 * judul Inggris/romaji/sinonim AniList sama persis (pencarian AniList longgar, bisa jatuh ke season lain).
 */
export async function anilistNamesByTitle(title) {
  const m = await anilistSearch(title);
  if (!m) return [];
  const want = titleKey(title);
  return [m.title.romaji, m.title.english, ...(m.synonyms || [])].some((x) => titleKey(x) === want) ? namesOf(m) : [];
}

/** Judul asli (Jepang/Mandarin) satu season Bstation. */
export async function seasonOriginName(seasonId) {
  const s = (await api("/v2/ogv/play/season_info", { season_id: seasonId })).season;
  return String(s?.origin_name || "").trim();
}

/* ---------------- anime + donghua ---------------- */

async function listIndexSeasonIds(limit = 0) {
  const ids = [];
  for (let pn = 1; ; pn++) {
    const data = await api("/v2/ogv/index/items_v2", { pn, ps: 20, season_type: "1,4" });
    for (const c of data.cards || []) if (c.season_id && !ids.includes(c.season_id)) ids.push(c.season_id);
    if (!data.has_next || !data.cards?.length || (limit && ids.length >= limit)) break;
    await sleep(DELAY_MS);
  }
  return limit ? ids.slice(0, limit) : ids;
}

async function listTimelineSeasonIds() {
  const data = await api("/v2/anime/timeline");
  const ids = [];
  for (const day of data.items || []) {
    for (const c of day.cards || []) if (c.season_id && !ids.includes(c.season_id)) ids.push(c.season_id);
  }
  return ids;
}

/** Satu season → bentuk yang sama dengan fetchSeries Oploverz (meta, episodes, href). */
export async function fetchSeason(seasonId) {
  const info = await api("/v2/ogv/play/season_info", { season_id: seasonId });
  await sleep(DELAY_MS / 3);
  const eps = await api("/v2/ogv/play/episodes", { season_id: seasonId });
  const s = info.season;
  if (!s?.title) throw new Error(`season kosong: ${seasonId}`);
  const { title, kind } = dubInfo(s.title);
  const dub = kind === "dub";
  const genre = (s.styles || []).map((x) => String(x.title || "").trim()).filter(Boolean);
  if (/china/i.test(s.area_names || "")) genre.push("Donghua");
  const native = String(s.origin_name || "").trim();
  let altTitles = native ? await anilistNames(native) : [];
  if (!altTitles.length) altTitles = await anilistNamesByTitle(title);
  const meta = {
    title,
    japaneseTitle: String(s.origin_name || "").trim(),
    altTitles,
    slug: slugify(title),
    sinopsis: String(s.description || "").trim(),
    genre,
    rating: "",
    tahun: String(s.player_date || "").match(/(\d{4})$/)?.[1] || "",
    studio: "",
    season_label: "",
    thumb: s.vertical_cover || s.horizontal_cover || "",
  };
  const episodes = new Map();
  for (const sec of eps.sections || []) {
    for (const e of sec.episodes || []) {
      // "E12" saja; PV, retake, spesial dilewati. limit≠0 = Premium (iframe tamu tidak bisa putar).
      const m = String(e.short_title_display || "").match(/^E(\d+(?:\.\d+)?)$/);
      if (kind === "skip" || !m || e.limit !== 0 || !e.episode_id) continue;
      const n = Number(m[1]);
      if (episodes.has(n)) continue;
      const url = `${SITE}/play/${seasonId}/${e.episode_id}`;
      const p = dub ? player(url, 1, DUB_SRC, `${LABEL} Dub Indo`) : player(url);
      episodes.set(n, { players: [p], released_at: e.publish_time || "", source: url });
    }
  }
  return { meta, episodes, href: `${SITE}/play/${seasonId}`, src: dub ? DUB_SRC : SRC };
}

/** season_id yang sudah punya server Bstation di katalog (dari URL player /play/<season>/). */
function seasonsInCatalog(items) {
  const ids = new Set();
  for (const row of items) {
    if (!row?.bilibili_slugs && !row?.[`${DUB_SRC}_slugs`]) continue;
    for (const ep of row.episodes || []) {
      for (const p of ep.players || []) {
        const m = String(p.source).startsWith(SRC) && String(p.url).match(/\/play\/(\d+)\//);
        if (m) ids.add(m[1]);
      }
    }
  }
  return ids;
}

/**
 * opts.latest: hanya judul di jadwal minggu ini (sync rutin), selain itu seluruh index.
 * Impor penuh melewati season yang sudah ada (bisa dilanjutkan setelah 412), kecuali opts.refresh.
 * opts.limit, opts.dryRun, opts.bulk (default: impor penuh = bulk).
 */
export async function syncBilibiliAnime(dirs, opts = {}) {
  const packs = await Promise.all(
    dirs.map(async (dir) => {
      const file = join(dir, "anime.json");
      return { file, items: await readArray(file) };
    }),
  );
  let targets = opts.latest ? await listTimelineSeasonIds() : await listIndexSeasonIds();
  if (!opts.latest && !opts.refresh) {
    const have = seasonsInCatalog(packs[0].items);
    targets = targets.filter((id) => !have.has(String(id)));
  }
  if (opts.limit) targets = targets.slice(0, opts.limit);
  const bulk = opts.bulk ?? !opts.latest;
  console.log(`[bilibili] ${targets.length} judul anime/donghua akan diambil`);

  const { out: fetched, stopped } = await politeMap(targets, fetchSeason, "bilibili");
  const result = {
    targets: targets.length,
    stopped,
    fetched: 0,
    failed: fetched.filter((s) => !s).length,
    noFree: 0,
    matched: 0,
    added: 0,
    addedEps: 0,
    updatedEps: 0,
    addedSlugs: [],
    matches: [],
  };
  const touched = new WeakSet();
  for (const s of fetched) {
    if (!s) continue;
    result.fetched += 1;
    if (!s.episodes.size) {
      result.noFree += 1;
      continue;
    }
    // Hanya cocok penuh: aturan "subset" Oploverz memasangkan cour lanjutan bersubjudul
    // ("BLEACH ... - The Calamity") ke baris cour pertama.
    const r = mergeSeriesIntoCatalogs(packs, s, touched, bulk, s.src, 100);
    if (r.matched) {
      result.matched += 1;
      result.matches.push(`${s.meta.title} → ${r.row}`);
    }
    if (r.addedAnime) {
      result.added += 1;
      result.addedSlugs.push(s.meta.slug);
    }
    result.addedEps += r.addedEps;
    result.updatedEps += r.updatedEps;
  }
  if (!opts.dryRun) for (const pack of packs) await writeCatalog(pack.file, pack.items);
  return result;
}

/* ---------------- film Indonesia (unggahan user) ---------------- */

export const FILM_KEYWORDS = [
  "film indonesia",
  "film indonesia terbaru",
  "film bioskop indonesia",
  "film horor indonesia",
  "film komedi indonesia",
  "film drama indonesia",
  "film action indonesia",
];
const MIN_FILM_SECONDS = 60 * 60;
// 720p = kualitas maksimal yang didapat penonton tanpa login Bstation (1080p butuh Premium).
const QN_MIN = 64;
// Bukan film utuh / bukan film Indonesia (film asing bersubtitle, potongan, ulasan).
const REJECT_RE =
  /malaysia|\bmalay\b|tagalog|dubb|episode|\beps?\s*\d|trailer|teaser|review|recap|alur\s*cerita|rangkuman|reaction|\bpart\s*\d|bagian\s*\d|\bseries\b/i;
// "Sub Indo" = film asing bersubtitle, kecuali judulnya tegas "film ... indonesia".
const SUB_INDO_RE = /sub(title)?\s*indo/i;
const FILM_INDO_RE = /\bfilm\b[\w\s]*\bindonesia\b/i;

function secondsOf(duration) {
  return String(duration || "")
    .split(":")
    .reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
}

function viewsOf(text) {
  const m = String(text || "").match(/([\d.]+)\s*([KMB]?)/i);
  if (!m) return 0;
  return Number(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()] || 1);
}

function titleCase(text) {
  if (text !== text.toUpperCase()) return text;
  return text.toLowerCase().replace(/(^|[\s:(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}

/**
 * "QODRAT ( 2022 ) 1080P FILM HOROR INDONESIA" → { nama: "Qodrat", tahun: "2022" }.
 * null bila tidak ada tahun atau nama kosong setelah kata-kata promosi dibuang.
 */
const NOISE_WORD =
  /^(film|filmhoror|movie|bioskop|horor|horror|komedi|drama|action|romantis|keluarga|indonesia|indo|terbaru|lengkap|full|hd|fhd|uhd|nonton|1080p?|720p?)$/i;
const isNoiseWord = (w) => NOISE_WORD.test(w.replace(/[^\p{L}\d]/gu, ""));
const isNoise = (text) => text.split(/\s+/).filter(Boolean).every(isNoiseWord);

export function parseFilmTitle(raw, maxYear = new Date().getFullYear() + 1) {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  if (REJECT_RE.test(text) || (SUB_INDO_RE.test(text) && !FILM_INDO_RE.test(text))) return null;
  // Tahun dalam kurung = tahun rilis ("KADET 1947 (2021)"); tanpa kurung → tahun pertama.
  const m =
    text.match(/^(.*?)\s*[([]\s*((?:19|20)\d{2})\s*[)\]]/) || text.match(/^(.*?)[\s([{]*\b((?:19|20)\d{2})\b/);
  if (!m || Number(m[2]) > maxYear) return null;
  // "FILM || SAMPAI TITIK TERAKHIRMU || FILM BIOSKOP…" → segmen pertama yang bukan promosi.
  const segs = m[1]
    .replace(/\[[^\]]*\]/g, " ")
    // " I "/" II " (huruf besar) dipakai pengunggah sebagai pemisah; "Cinta II (2016)" tetap utuh.
    .split(/\s*\|+\s*|\s[-–—]\s|\s+I{1,2}\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  let nama = segs.find((x) => !isNoise(x)) || "";
  // "Film Horor Indonesia Terbaru: Kuyang" → "Kuyang" ("Sekawan Limo 2: Gunung Klawih" tetap utuh).
  const colon = nama.split(/:\s/);
  if (colon.length > 1 && isNoise(colon[0])) nama = colon.slice(1).join(": ");
  const words = nama.split(/\s+/).filter(Boolean);
  // Awalan promosi hanya bila diawali "film/movie" (judul seperti "Horor Kampus" tetap utuh).
  if (words.length && /^(film|filmhoror|movie)$/i.test(words[0].replace(/[^\p{L}]/gu, ""))) {
    while (words.length > 1 && isNoiseWord(words[0])) words.shift();
  }
  while (words.length > 1 && isNoiseWord(words.at(-1))) words.pop();
  nama = words
    .join(" ")
    .replace(/[\s([{|:\-–—]+$/g, "")
    .replace(/^[\s|:\-–—]+/g, "")
    .trim();
  if (nama.length < 2 || isNoise(nama)) return null;
  return { nama: titleCase(nama), tahun: m[2] };
}

async function searchFilms(keyword, pn) {
  const data = await api("/v2/search_v2", {
    keyword,
    highlight: 0,
    pn,
    ps: 20,
    qid: "",
    sort: 0,
    duration_type: 3,
  });
  return (data.modules || []).find((m) => m.type === "ugc")?.items || [];
}

async function maxQuality(aid) {
  const data = await api("/playurl", { aid, qn: 120, type: 0, device: "wap", tf: 0 });
  return Math.max(0, ...(data.playurl?.video || []).map((v) => Number(v.video_resource?.quality) || 0));
}

async function readObject(file) {
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function durasiOf(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h}j ${m}m` : `${m}m`;
}

/** Tambah player Bstation (tanpa duplikat URL); film tanpa server lain → Bstation jadi default. */
function addFilmPlayers(list, urls) {
  const out = [...(list || [])];
  let n = out.filter((p) => p.source === SRC).length;
  for (const url of urls) {
    if (out.some((p) => p.url === url)) continue;
    out.push(player(url, ++n));
  }
  const hasDefault = out.some((p) => p.default);
  return out.map((p, i) => ({ ...p, no: i + 1, default: hasDefault ? Boolean(p.default) : i === 0 }));
}

/**
 * opts.pages: halaman pencarian per kata kunci (sync rutin 1, impor penuh lebih).
 * opts.perFilm: maksimal unggahan Bstation per film (default 2, urut jumlah tonton).
 */
export async function syncBilibiliFilms(dataDir, opts = {}) {
  const pages = Number(opts.pages) || 1;
  const perFilm = Number(opts.perFilm) || 2;
  const bulk = Boolean(opts.bulk);
  const file = join(dataDir, "indonesia.json");
  const playersFile = join(dataDir, "indonesia-players.json");
  const globalPlayersFile = join(dataDir, "players.json");
  const catalog = await readArray(file);
  const byKey = new Map(catalog.map((r) => [indonesiaDedupeKey(r.nama || r.judul, r.tahun), r]));

  // 1. Kumpulkan kandidat (unik per aid) yang lolos saringan judul/durasi.
  const seen = new Set();
  const candidates = [];
  for (const keyword of opts.keywords || FILM_KEYWORDS) {
    for (let pn = 1; pn <= pages; pn++) {
      let items;
      if (seen.size) await sleep(DELAY_MS);
      try {
        items = await searchFilms(keyword, pn);
      } catch (err) {
        console.warn(`[bilibili-film] cari "${keyword}" hlm ${pn}: ${err.message}`);
        if (err.rateLimited) return { searched: seen.size, stopped: true, matched: 0, added: 0, updated: 0, slugs: [] };
        break;
      }
      for (const it of items) {
        if (!it.aid || seen.has(it.aid)) continue;
        seen.add(it.aid);
        const seconds = secondsOf(it.duration);
        const parsed = seconds >= MIN_FILM_SECONDS && parseFilmTitle(it.title);
        if (!parsed) continue;
        const key = indonesiaDedupeKey(parsed.nama, parsed.tahun);
        const labeledIndo = /indonesia|\bindo\b/i.test(it.title);
        if (!labeledIndo && !byKey.has(key)) continue;
        candidates.push({ ...parsed, key, aid: String(it.aid), seconds, views: viewsOf(it.view), cover: it.cover, raw: it.title });
      }
      if (items.length < 20) break;
    }
  }

  // 2. Cek kualitas (1 request per kandidat): hanya sumber minimal 720p.
  const checked = await politeMap(candidates, async (c) => ((await maxQuality(c.aid)) >= QN_MIN ? c : null), "bilibili-film");
  const hd = checked.out.filter(Boolean);

  // 3. Kelompokkan per film, simpan unggahan paling banyak ditonton.
  const films = new Map();
  for (const c of hd.sort((a, b) => b.views - a.views)) {
    const list = films.get(c.key) || [];
    if (list.length < perFilm) list.push(c);
    films.set(c.key, list);
  }

  const result = { searched: seen.size, candidates: candidates.length, stopped: checked.stopped, hd: hd.length, matched: 0, added: 0, updated: 0, slugs: [], titles: [] };
  const playersIndo = await readObject(playersFile);
  const playersAll = await readObject(globalPlayersFile);
  const slugs = new Set(catalog.map((r) => r.slug));
  let nextId = Math.max(0, ...catalog.map((r) => Number(r.id) || 0)) + 1;
  const now = new Date().toISOString();

  for (const [key, uploads] of films) {
    const urls = uploads.map((u) => `${SITE}/video/${u.aid}`);
    let row = byKey.get(key);
    if (row) {
      result.matched += 1;
      const merged = addFilmPlayers(row.players, urls);
      if (merged.length === (row.players || []).length) continue;
      row.players = merged;
      result.updated += 1;
    } else {
      const top = uploads[0];
      let slug = `${slugify(top.nama)}-${top.tahun}`;
      if (slugs.has(slug)) slug += "-bstation";
      const genre = /horor|horror|hantu|setan|kuntilanak|pocong/i.test(top.raw) ? ["Horror", "Indonesia"] : ["Indonesia"];
      row = buildIndonesiaMovie(
        { title: top.nama, tahun: top.tahun, slug, source: urls[0], thumbnail: top.cover, durasi: durasiOf(top.seconds), genre },
        { judul: `${top.nama} (${top.tahun})`, tahun: top.tahun, sinopsis: "", genre, players: addFilmPlayers([], urls) },
        nextId++,
      );
      row.source_site = SRC;
      if (!bulk) row.is_new = true;
      if (bulk) catalog.push(row);
      else catalog.unshift(row);
      byKey.set(key, row);
      slugs.add(slug);
      result.added += 1;
      result.slugs.push(slug);
      result.titles.push(`${top.raw} → ${slug}`);
    }
    const entry = playersIndo[row.slug] || { slug: row.slug, film: row.judul, source: row.source, catalog: "indonesia" };
    entry.players = row.players;
    entry.scraped_at = now;
    playersIndo[row.slug] = entry;
    playersAll[row.slug] = entry;
  }

  if (!opts.dryRun && (result.added || result.updated)) {
    await writeFile(file, JSON.stringify(catalog, null, 2) + "\n", "utf8");
    await writeFile(playersFile, JSON.stringify(playersIndo, null, 2) + "\n", "utf8");
    await writeFile(globalPlayersFile, JSON.stringify(playersAll, null, 2) + "\n", "utf8");
  }
  return result;
}

/**
 * bstation.json = film Indonesia yang punya server Bstation, player Bstation saja
 * (endpoint /api/v1/catalog/bstation untuk web + app). Turunan indonesia.json, ditulis ulang tiap sync.
 */
export async function writeBstationCatalog(dataDir) {
  const rows = (await readArray(join(dataDir, "indonesia.json")))
    .map((row) => {
      const players = (row.players || []).filter((p) => String(p.source || p.server).startsWith(SRC));
      if (!players.length) return null;
      return {
        ...row,
        catalog: "bstation",
        players: players.map((p, i) => ({ ...p, no: i + 1, default: i === 0 })),
      };
    })
    .filter(Boolean);
  const file = join(dataDir, "bstation.json");
  await writeFile(file, JSON.stringify(rows, null, 2) + "\n", "utf8");
  return { file: "bstation.json", count: rows.length };
}
