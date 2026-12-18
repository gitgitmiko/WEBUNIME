/**
 * Cache gambar katalog di disk: situs sumber sering pindah domain / hapus upload,
 * salinan lokal tetap bisa disajikan. GET /img/p?u=<url asli>
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { listImageUrls } from "./catalog-source.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CACHE_DIR = process.env.IMG_CACHE_DIR || path.join(root, "data", "img-cache");
const MAX_BYTES = 5 * 1024 * 1024;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
const ALLOW_REFRESH_MS = 60 * 1000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Jenis gambar dari byte awal; null bila bukan gambar. */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  const ascii = (a, b) => buf.subarray(a, b).toString("latin1");
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && /^avi[fs]$/.test(ascii(8, 12))) return "image/avif";
  return null;
}

const fileFor = (url) => path.join(CACHE_DIR, createHash("sha1").update(url).digest("hex"));

async function readCached(file) {
  try {
    const buf = await readFile(file);
    const type = sniffImage(buf);
    return type ? { buf, type } : null;
  } catch {
    return null;
  }
}

async function recentMiss(file) {
  try {
    return Date.now() - (await stat(`${file}.miss`)).mtimeMs < MISS_TTL_MS;
  } catch {
    return false;
  }
}

async function download(url, file) {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
      signal: AbortSignal.timeout(20000),
    });
    const size = Number(res.headers.get("content-length") || 0);
    if (!res.ok || size > MAX_BYTES) {
      res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const type = buf.length <= MAX_BYTES ? sniffImage(buf) : null;
    if (!type) throw new Error("bukan gambar");
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(`${file}.tmp`, buf);
    await rename(`${file}.tmp`, file);
    return { buf, type };
  } catch {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(`${file}.miss`, "").catch(() => {});
    return null;
  }
}

const pending = new Map();

/** Gambar dari cache; unduh dulu bila belum ada. null bila gagal (dicatat 24 jam). */
export async function cachedImage(url, { retryMiss = false } = {}) {
  const file = fileFor(url);
  const hit = await readCached(file);
  if (hit) return hit;
  if (!retryMiss && (await recentMiss(file))) return null;
  if (!pending.has(file)) {
    pending.set(file, download(url, file).finally(() => pending.delete(file)));
  }
  return pending.get(file);
}

let allowed = new Set();
let allowedAt = 0;
let allowLoading = null;

/** Hanya URL yang memang ada di katalog boleh diunduh (cegah server dipakai jadi proxy bebas). */
async function isAllowed(url) {
  if (allowed.has(url)) return true;
  if (Date.now() - allowedAt < ALLOW_REFRESH_MS) return false;
  allowLoading ||= listImageUrls()
    .then((urls) => {
      allowed = new Set(urls.filter((u) => /^https?:\/\//i.test(u || "")));
      allowedAt = Date.now();
    })
    .catch((err) => {
      allowedAt = Date.now();
      console.error("[img-cache] allowlist:", err.message);
    })
    .finally(() => {
      allowLoading = null;
    });
  await allowLoading;
  return allowed.has(url);
}

export function createImageCacheRouter() {
  const router = express.Router();
  router.get("/img/p", async (req, res) => {
    const url = typeof req.query.u === "string" ? req.query.u : "";
    if (!/^https?:\/\//i.test(url) || url.length > 2048) return res.status(400).end();
    let img = await readCached(fileFor(url));
    if (!img && (await isAllowed(url))) img = await cachedImage(url);
    if (!img) return res.status(404).end();
    res.setHeader("Content-Type", img.type);
    // Isi per URL tidak berubah (URL baru = file baru).
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.end(img.buf);
  });
  return router;
}
