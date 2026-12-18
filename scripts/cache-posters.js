#!/usr/bin/env node
/**
 * Unduh semua gambar katalog (poster + landscape) ke cache server (data/img-cache),
 * supaya tetap tampil walau situs sumber menghapusnya. Yang sudah ada dilewati.
 *   node scripts/cache-posters.js [--retry-miss]
 */
import "dotenv/config";
import { listImageUrls } from "../server/catalog-source.js";
import { cachedImage, CACHE_DIR } from "../server/image-cache.js";

const retryMiss = process.argv.includes("--retry-miss");
const urls = [...new Set((await listImageUrls()).filter((u) => /^https?:\/\//i.test(u || "")))];
let ok = 0;
let fail = 0;
let i = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (i < urls.length) {
      const url = urls[i++];
      if (await cachedImage(url, { retryMiss })) ok++;
      else fail++;
    }
  })
);
console.log(`[cache-posters] ${urls.length} gambar → ${CACHE_DIR}: tersimpan ${ok}, gagal ${fail}`);
process.exit(0);
