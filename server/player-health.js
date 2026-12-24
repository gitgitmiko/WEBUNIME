/**
 * Cek cepat apakah link server player masih hidup, supaya web bisa melewati link mati
 * sebelum memuat iframe. Hasil di-cache (memori + data/player-health.json) dan dipakai
 * bersama oleh semua pengguna serta cron (scripts/check-player-health.js).
 *
 * Status: ok | dead | slow | unknown. Hanya "dead" yang dilewati klien; 403/Cloudflare/
 * timeout tidak dianggap mati karena bisa jadi cuma IP server kita yang diblokir.
 */
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { rateLimit } from "./auth.js";
import { isItemCollection } from "./catalog-meta.js";
import { getItem } from "./catalog-source.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HEALTH_FILE = process.env.PLAYER_HEALTH_FILE || path.join(root, "data", "player-health.json");
const TTL_MS = { ok: 6 * 3600_000, dead: 12 * 3600_000, slow: 3600_000, unknown: 3600_000 };
const TIMEOUT_MS = 2500;
const MAX_URLS = 6;
const MAX_ENTRIES = 50_000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const cache = new Map(); // url -> { s, at }
const inflight = new Map();
let fileMtime = 0;
let lastStat = 0;
let saveTimer = null;

function fresh(entry) {
  return entry && Date.now() - entry.at < (TTL_MS[entry.s] || TTL_MS.unknown);
}

/** Tolak IP literal / localhost: URL katalog berasal dari situs luar. */
function isPublicHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h.endsWith(".local") || h === "localhost") return false;
    if (/^[\d.]+$/.test(h) || h.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

/** Status dari kode HTTP. Hanya 404/410 yang pasti "file sudah tidak ada". */
export function statusFromHttp(code) {
  if (code === 404 || code === 410) return "dead";
  if (code >= 200 && code < 400) return "ok";
  return "unknown";
}

/** Status dari error fetch: domain hilang / ditolak = mati; timeout = lambat. */
export function statusFromError(err) {
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "slow";
  const code = err?.cause?.code || err?.code || "";
  if (code === "ENOTFOUND" || code === "ECONNREFUSED") return "dead";
  return "unknown";
}

/** Jawaban API Mega: -9 = tidak ada, -16 = diblokir/takedown. */
export function statusFromMega(body) {
  const v = Array.isArray(body) ? body[0] : body;
  if (v === -9 || v === -16) return "dead";
  if (v && typeof v === "object") return "ok";
  return "unknown";
}

async function timedFetch(url, init = {}) {
  return fetch(url, {
    redirect: "follow",
    ...init,
    headers: { "user-agent": UA, ...(init.headers || {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function probe(url) {
  if (!isPublicHttpUrl(url)) return "unknown";
  const u = new URL(url);
  try {
    const mega = u.hostname.endsWith("mega.nz") && u.pathname.match(/^\/(?:embed|file)\/([\w-]+)/);
    if (mega) {
      const res = await timedFetch("https://g.api.mega.co.nz/cs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ a: "g", p: mega[1] }]),
      });
      return statusFromMega(await res.json().catch(() => null));
    }
    const pd = u.hostname.endsWith("pixeldrain.com") && u.pathname.match(/^\/u\/([\w-]+)/);
    const target = pd ? `https://pixeldrain.com/api/file/${pd[1]}/info` : url;
    const res = await timedFetch(target, { headers: { referer: `${u.origin}/` } });
    res.body?.cancel().catch(() => {});
    return statusFromHttp(res.status);
  } catch (err) {
    return statusFromError(err);
  }
}

async function reloadIfChanged() {
  if (Date.now() - lastStat < 60_000) return;
  lastStat = Date.now();
  try {
    const { mtimeMs } = await stat(HEALTH_FILE);
    if (mtimeMs === fileMtime) return;
    fileMtime = mtimeMs;
    mergeEntries(JSON.parse(await readFile(HEALTH_FILE, "utf8")));
  } catch {
    /* file belum ada */
  }
}

function mergeEntries(obj) {
  for (const [url, e] of Object.entries(obj || {})) {
    if (!e || typeof e.at !== "number") continue;
    const cur = cache.get(url);
    if (!cur || cur.at < e.at) cache.set(url, { s: e.s, at: e.at });
  }
}

/** Tulis cache ke disk (gabung dengan isi file terbaru supaya hasil cron tidak tertimpa). */
export async function saveHealth() {
  try {
    mergeEntries(JSON.parse(await readFile(HEALTH_FILE, "utf8")));
  } catch {
    /* belum ada */
  }
  const entries = [...cache.entries()].filter(([, e]) => fresh(e));
  entries.sort((a, b) => b[1].at - a[1].at);
  const out = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
  const tmp = `${HEALTH_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(out));
  await rename(tmp, HEALTH_FILE);
  fileMtime = (await stat(HEALTH_FILE)).mtimeMs;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveHealth().catch((err) => console.error("[player-health] simpan gagal:", err.message));
  }, 30_000);
  saveTimer.unref?.();
}

/** { url: status } untuk daftar URL; pakai cache, cek paralel yang belum ada. */
export async function checkUrls(urls, { force = false } = {}) {
  await reloadIfChanged();
  const out = {};
  await Promise.all(
    urls.map(async (url) => {
      const hit = cache.get(url);
      if (!force && fresh(hit)) {
        out[url] = hit.s;
        return;
      }
      if (!inflight.has(url)) {
        inflight.set(
          url,
          probe(url).then((s) => {
            cache.set(url, { s, at: Date.now() });
            inflight.delete(url);
            scheduleSave();
            return s;
          }),
        );
      }
      out[url] = await inflight.get(url);
    }),
  );
  return out;
}

/** Status dari cache saja, tanpa cek jaringan (untuk URL yang tidak sempat dicek). */
export function cachedStatus(url) {
  const hit = cache.get(url);
  return fresh(hit) ? hit.s : null;
}

export function createPlayerHealthRouter() {
  const router = Router();
  router.post("/player-health", async (req, res) => {
    const ip = req.ip || "anon";
    if (!rateLimit(`player-health:${ip}`, 60, 60_000)) {
      return res.status(429).json({ error: "Terlalu banyak permintaan." });
    }
    const body = req.body || {};
    const collection = String(body.collection || "").trim();
    const slug = String(body.slug || "").trim().toLowerCase();
    const episodeSlug = body.episodeSlug ? String(body.episodeSlug) : null;
    const urls = Array.isArray(body.urls) ? body.urls.map(String).slice(0, MAX_URLS) : [];
    if (!isItemCollection(collection) || !slug || slug.length > 191 || !urls.length) {
      return res.status(400).json({ error: "Permintaan tidak valid." });
    }
    const item = await getItem(collection, slug);
    if (!item) return res.status(404).json({ error: "Judul tidak ditemukan." });
    const episode = episodeSlug ? (item.episodes || []).find((ep) => ep?.slug === episodeSlug) : null;
    // Hanya cek URL yang memang ada di katalog judul ini (bukan proxy fetch bebas).
    const known = new Set((episode?.players || item.players || []).map((p) => p?.url));
    const status = await checkUrls(urls.filter((u) => known.has(u)));
    res.setHeader("Cache-Control", "no-store");
    return res.json({ status });
  });
  return router;
}
