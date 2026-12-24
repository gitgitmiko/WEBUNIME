let movies = [];
let moviesTop = [];
let series = [];
let seriesLatest = [];
let horror = [];
let horrorTop = [];
let marvel = [];
let anime = [];
let animeMovies = [];
let animeLatest = [];
let catalog = [];
let favorites = [];
let watchHistory = [];
const watchedByTitle = new Map();
let activeMovie = null;
/** Slide hero terpisah — jangan timpa activeMovie saat carousel berputar (bisa buka player/modal). */
let heroMovie = null;
let activeEpisode = null;
let playerTimer = null;
let autoNextArmed = false;
let epNavPinTimer = null;
const AUTO_NEXT_STORAGE_KEY = "wu_auto_next_episode";
let modalIsFavorite = false;
let heroSlides = [];
let heroSlideIndex = 0;
let heroTimer = null;
let heroBgActive = "a";

const PAGE_SIZE = 10;
const itemCache = new Map();
const rowState = {};

function cacheKey(collection, slug) {
  return `${collection}:${String(slug || "").toLowerCase()}`;
}

function rememberItems(collection, items) {
  for (const item of items || []) {
    const slug = item?.slug || item?.anime_slug;
    if (!slug) continue;
    const key = cacheKey(collection, slug);
    const prev = itemCache.get(key) || {};
    itemCache.set(key, { ...prev, ...item, catalog: item.catalog || collection });
  }
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function fetchCatalogPage(
  collection,
  { page = 1, limit = PAGE_SIZE, q = "", genre = "", sort = "" } = {}
) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
  });
  if (q) params.set("q", q);
  if (genre) params.set("genre", genre);
  if (sort) params.set("sort", sort);
  const res = await fetch(`/api/v1/catalog/${encodeURIComponent(collection)}?${params}`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Gagal memuat ${collection}`);
  return res.json();
}

async function loadCollectionPage(collection, target, { page = 1, genre = "", sort = "" } = {}) {
  const data = await fetchCatalogPage(collection, { page, genre, sort });
  const items = Array.isArray(data?.items) ? data.items : [];
  rememberItems(collection, items);
  if (page <= 1) {
    target.length = 0;
    target.push(...items);
  } else {
    const seen = new Set(target.map((x) => x.slug || x.anime_slug));
    for (const item of items) {
      const key = item.slug || item.anime_slug;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      target.push(item);
    }
  }
  return {
    items,
    page: Number(data?.page) || page,
    total: Number(data?.total) || target.length,
  };
}

function listForKey(key) {
  const lists = {
    movies,
    moviesTop,
    series,
    seriesLatest,
    horror,
    horrorTop,
    marvel,
    anime,
    animeMovies,
    animeLatest,
  };
  return lists[key];
}

const ROW_CONFIG = {
  trackFeatured: { collection: "movies", listKey: "movies" },
  trackMoviesTop: {
    collection: "movies",
    listKey: "moviesTop",
    sort: "top_random",
    noMore: true,
  },
  trackHorror: { collection: "horror", listKey: "horror" },
  trackHorrorTop: {
    collection: "horror",
    listKey: "horrorTop",
    sort: "top_random",
    noMore: true,
  },
  trackMarvel: { collection: "marvel", listKey: "marvel" },
  trackSeriesLatest: {
    collection: "series-latest",
    listKey: "seriesLatest",
    kind: "episode",
  },
  trackSeries: { collection: "series", listKey: "series" },
  trackAnimeLatest: { collection: "anime-latest", listKey: "animeLatest", kind: "episode" },
  trackAnime: { collection: "anime", listKey: "anime" },
  trackAnimeMovie: { collection: "anime-movies", listKey: "animeMovies" },
};

async function loadHomeCatalog() {
  const entries = Object.entries(ROW_CONFIG);
  await Promise.all(
    entries.map(async ([trackId, cfg]) => {
      const list = listForKey(cfg.listKey);
      try {
        const data = await loadCollectionPage(cfg.collection, list, {
          page: 1,
          genre: cfg.genre || "",
          sort: cfg.sort || "",
        });
        const noMore = Boolean(cfg.noMore) || cfg.sort === "top_random";
        rowState[trackId] = {
          page: 1,
          total: data.total,
          loading: false,
          done: noMore || list.length >= data.total || data.items.length < PAGE_SIZE,
        };
      } catch (err) {
        console.warn(`[catalog] ${cfg.collection}`, err);
        list.length = 0;
        rowState[trackId] = { page: 1, total: 0, loading: false, done: true };
      }
    })
  );
  catalog = dedupeBySlug([
    ...movies,
    ...moviesTop,
    ...horror,
    ...horrorTop,
    ...marvel,
    ...series,
    ...seriesLatest,
    ...anime,
    ...animeMovies,
    ...animeLatest,
  ]);
}

async function hydrateItem(movie, fallbackCollection) {
  if (!movie) return movie;
  const collection =
    fallbackCollection ||
    (movie.type === "anime" || movie.anime_slug ? "anime" : resolveCollection(movie));
  const slug = movie.anime_slug && collection === "anime" ? movie.anime_slug : movie.slug;
  if (!slug) return movie;
  const key = cacheKey(collection, slug);
  const cached = itemCache.get(key);
  const rich =
    cached &&
    ((Array.isArray(cached.players) && cached.players.length) ||
      (Array.isArray(cached.episodes) && cached.episodes.length) ||
      (typeof cached.sinopsis === "string" && cached.sinopsis.length > 320));
  if (rich) return cached;
  try {
    const res = await fetch(
      `/api/v1/catalog/${encodeURIComponent(collection)}/${encodeURIComponent(slug)}`,
      { credentials: "include" }
    );
    if (!res.ok) return cached || movie;
    const full = await res.json();
    rememberItems(collection, [full]);
    return itemCache.get(key) || full;
  } catch {
    return cached || movie;
  }
}

function dedupeBySlug(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = item?.slug || `${item?.type || "movie"}:${item?.nama}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function isSeries(item) {
  return (
    item?.type === "series" ||
    item?.type === "anime" ||
    item?.type === "anime-movie" ||
    Array.isArray(item?.episodes)
  );
}

function resolveCollection(movie) {
  if (!movie) return "movies";
  const cat = String(movie.catalog || "").toLowerCase();
  if (
    [
      "movies",
      "series",
      "horror",
      "marvel",
      "indonesia",
      "anime",
      "anime-movies",
      "anime-latest",
      "series-latest",
    ].includes(cat)
  ) {
    return cat;
  }
  if (movie.type === "series") return "series";
  if (movie.type === "anime") return "anime";
  if (movie.type === "anime-movie") return "anime-movies";
  if (cat.includes("horror") || cat === "horor") return "horror";
  if (cat.includes("marvel")) return "marvel";
  if (cat.includes("indonesia")) return "indonesia";
  const slug = movie.slug;
  if (slug && itemCache.get(cacheKey("horror", slug))) return "horror";
  if (slug && itemCache.get(cacheKey("marvel", slug))) return "marvel";
  if (slug && itemCache.get(cacheKey("indonesia", slug))) return "indonesia";
  if (slug && itemCache.get(cacheKey("series", slug))) return "series";
  if (slug && itemCache.get(cacheKey("anime", slug))) return "anime";
  if (slug && itemCache.get(cacheKey("anime-movies", slug))) return "anime-movies";
  return "movies";
}

function findInCatalog(collection, slug) {
  if (!slug) return null;
  const listKey =
    collection === "anime-movies"
      ? "animeMovies"
      : collection === "anime-latest"
        ? "animeLatest"
        : collection === "series-latest"
          ? "seriesLatest"
          : collection === "movies"
            ? "movies"
            : collection;
  return (
    itemCache.get(cacheKey(collection, slug)) ||
    listForKey(listKey)?.find((x) => x.slug === slug || x.anime_slug === slug || x.series_slug === slug) ||
    null
  );
}

function watchedKey(collection, slug) {
  return `${collection || ""}\t${String(slug || "").toLowerCase()}`;
}

function parseEpisodeNum(slug, fallback) {
  const n = Number(fallback);
  if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  const m = String(slug || "").match(/episode-(\d+)/i);
  return m ? Number(m[1]) : null;
}

function historyForTitle(collection, slug) {
  const key = String(slug || "").toLowerCase();
  return (
    watchHistory.find(
      (item) => item.collection === collection && String(item.slug || "").toLowerCase() === key
    ) || null
  );
}

function watchedSetForTitle(collection, slug) {
  return watchedByTitle.get(watchedKey(collection, slug)) || new Set();
}

async function loadWatchedEpisodes(collection, slug) {
  if (!currentUser || !collection || !slug) return new Set();
  const key = watchedKey(collection, slug);
  try {
    const { res, data } = await libraryFetch(
      `/history/${encodeURIComponent(collection)}/${encodeURIComponent(slug)}/episodes`
    );
    const slugs = new Set(
      (res.ok ? data?.items || [] : [])
        .map((row) => row.episodeSlug)
        .filter(Boolean)
    );
    watchedByTitle.set(key, slugs);
    return slugs;
  } catch {
    return watchedSetForTitle(collection, slug);
  }
}

async function libraryFetch(path, options = {}) {
  const res = await fetch(`/api/v1/me${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { res, data };
}

async function loadUserLibrary() {
  if (!currentUser) {
    favorites = [];
    watchHistory = [];
    watchedByTitle.clear();
    return;
  }
  try {
    const [fav, hist] = await Promise.all([
      libraryFetch("/favorites"),
      libraryFetch("/history"),
    ]);
    favorites = fav.res.ok ? fav.data?.items || [] : [];
    watchHistory = hist.res.ok ? hist.data?.items || [] : [];
  } catch {
    favorites = [];
    watchHistory = [];
    watchedByTitle.clear();
  }
}

function setFavButtonState(on) {
  modalIsFavorite = Boolean(on);
  const btn = $("#modalFav");
  if (!btn) return;
  btn.classList.toggle("is-on", modalIsFavorite);
  btn.setAttribute("aria-pressed", modalIsFavorite ? "true" : "false");
  const icon = $(".btn-fav-icon", btn);
  const text = $(".btn-fav-text", btn);
  if (icon) icon.textContent = modalIsFavorite ? "♥" : "♡";
  if (text) text.textContent = modalIsFavorite ? "Dalam Favorit" : "Favorit";
}

function createLibraryPoster(entry, index = 0, options = {}) {
  const removable = Boolean(options.removable);
  const wrap = document.createElement("div");
  wrap.className = `poster-wrap${removable ? " poster-wrap--continue" : ""}`;
  wrap.style.animationDelay = `${Math.min(index * 40, 400)}ms`;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "poster";
  const title = entry.title || entry.slug;
  btn.setAttribute("aria-label", `Buka ${title}`);
  const epNum = parseEpisodeNum(entry.episodeSlug, entry.episodeNum);
  const ep =
    epNum != null
      ? `<span class="poster-ep-continue">E${epNum}</span>`
      : entry.episodeSlug
        ? `<span class="poster-ep-continue">Lanjut</span>`
        : "";
  const movie = findInCatalog(entry.collection, entry.slug);
  const epFoot =
    epNum != null
      ? `<p class="poster-year">Episode ${epNum}</p>`
      : posterYearHtml(movie || {});
  btn.innerHTML = `
    ${ep}
    <img src="${imgSrc(entry.thumbnail)}" alt="${title}" loading="lazy" width="200" height="300" />
    ${posterBadgesHtml(movie || { rating: null, quality: null })}
    ${posterDurationHtml(movie || {})}
    <div class="poster-foot">
      <p class="poster-label">${title}</p>
      ${epFoot}
    </div>
  `;
  btn.addEventListener("click", async () => {
    const full = await hydrateItem(
      {
        nama: title,
        judul: title,
        slug: entry.slug,
        thumbnail: entry.thumbnail,
        catalog: entry.collection,
        type:
          entry.collection === "series"
            ? "series"
            : entry.collection === "anime"
              ? "anime"
              : entry.collection === "anime-movies"
                ? "anime-movie"
                : undefined,
      },
      entry.collection
    );
    openModal(full || movie || {
      nama: title,
      judul: title,
      slug: entry.slug,
      thumbnail: entry.thumbnail,
      catalog: entry.collection,
      sinopsis: "Item tidak ada di katalog. Coba sync ulang.",
      episodes: [],
    }, { episodeSlug: entry.episodeSlug || null });
  });

  wrap.appendChild(btn);

  if (removable) {
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "poster-remove";
    removeBtn.setAttribute("aria-label", `Hapus ${title} dari Lanjut Menonton`);
    removeBtn.title = "Hapus dari Lanjut Menonton";
    removeBtn.innerHTML = `<span aria-hidden="true">×</span>`;
    removeBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (removeBtn.disabled) return;
      removeBtn.disabled = true;
      wrap.classList.add("is-removing");
      try {
        const ok = await removeWatchHistory(entry);
        if (!ok) {
          wrap.classList.remove("is-removing");
          removeBtn.disabled = false;
        }
      } catch {
        wrap.classList.remove("is-removing");
        removeBtn.disabled = false;
      }
    });
    wrap.appendChild(removeBtn);
  }

  return wrap;
}

async function removeWatchHistory(entry) {
  if (!currentUser || !entry?.collection || !entry?.slug) return false;
  const { res } = await libraryFetch(
    `/history/${encodeURIComponent(entry.collection)}/${encodeURIComponent(entry.slug)}`,
    { method: "DELETE" }
  );
  if (!res.ok) return false;
  watchHistory = watchHistory.filter(
    (item) =>
      !(item.collection === entry.collection && item.slug === entry.slug)
  );
  renderLibraryRows();
  return true;
}

function renderLibraryRows() {
  const continueRow = $("#rowContinue");
  const favRow = $("#rowFavorites");
  const continueTrack = $("#trackContinue");
  const favTrack = $("#trackFavorites");

  if (continueTrack) {
    continueTrack.replaceChildren(
      ...watchHistory.map((e, i) => createLibraryPoster(e, i, { removable: true }))
    );
    requestAnimationFrame(() => syncRowArrows(continueTrack));
  }
  if (favTrack) {
    favTrack.replaceChildren(...favorites.map((e, i) => createLibraryPoster(e, i)));
    requestAnimationFrame(() => syncRowArrows(favTrack));
  }
  continueRow?.classList.toggle("hidden", !watchHistory.length);
  favRow?.classList.toggle("hidden", !favorites.length);
}

async function recordWatchHistory(movie) {
  if (!currentUser || !movie?.slug) return;
  const collection = resolveCollection(movie);
  const episodeSlug = activeEpisode?.slug || null;
  const episodeNum = parseEpisodeNum(episodeSlug, activeEpisode?.episode);
  try {
    await libraryFetch("/history", {
      method: "POST",
      body: JSON.stringify({
        collection,
        slug: movie.slug,
        episodeSlug,
        episodeNum,
        title: movie.nama || movie.judul || movie.slug,
        thumbnail: movie.thumbnail || null,
      }),
    });
    if (episodeSlug) {
      const key = watchedKey(collection, movie.slug);
      const set = watchedByTitle.get(key) || new Set();
      set.add(episodeSlug);
      watchedByTitle.set(key, set);
    }
    await loadUserLibrary();
    renderLibraryRows();
    if (activeMovie?.slug === movie.slug) {
      renderEpisodeList(movie, activeEpisode?.slug || null);
    }
  } catch (err) {
    console.warn("history save failed", err);
  }
}

function parseRating(value) {
  const raw = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!raw || !/\d/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function formatQuality(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  const key = value.toLowerCase().replace(/_/g, "-");
  const map = {
    hd: "HD",
    hdtv: "HDTV",
    fullhd: "FHD",
    "full-hd": "FHD",
    fhd: "FHD",
    cam: "CAM",
    hdcam: "HDCAM",
    ts: "TS",
    sd: "SD",
    bluray: "BluRay",
    "blu-ray": "BluRay",
    webdl: "WEB-DL",
    "web-dl": "WEB-DL",
  };
  return map[key] || value.toUpperCase();
}

function isNewItem(movie) {
  const v = movie?.is_new;
  return v === true || v === 1 || v === "1";
}

function posterBadgesHtml(movie) {
  const rating = parseRating(movie?.rating);
  const quality = formatQuality(movie?.quality);
  const newHtml = isNewItem(movie)
    ? `<span class="poster-badge poster-badge--new" title="Baru">NEW</span>`
    : "";
  const ratingHtml =
    rating != null
      ? `<span class="poster-badge poster-badge--rating" title="Rating"><span class="poster-star" aria-hidden="true">★</span>${rating}</span>`
      : "";
  const qualityHtml = quality
    ? `<span class="poster-badge poster-badge--quality${
        /cam/i.test(quality) ? " is-cam" : ""
      }" title="Kualitas">${quality}</span>`
    : "";
  const start = [newHtml, ratingHtml].filter(Boolean).join("");
  if (!start && !qualityHtml) return "";
  return `<div class="poster-badges">${
    start ? `<span class="poster-badges-start">${start}</span>` : ""
  }${qualityHtml}</div>`;
}

function posterYearHtml(movie) {
  if (!movie?.tahun) return "";
  return `<p class="poster-year">${movie.tahun}</p>`;
}

function posterDurationHtml(movie) {
  if (!movie?.durasi) return "";
  return `<span class="poster-duration" title="Durasi">${movie.durasi}</span>`;
}

function metaLine(movie) {
  const genres = (movie.genre || []).join(" · ");
  const quality = movie.quality ? ` · ${formatQuality(movie.quality)}` : "";
  if (isSeries(movie)) {
    const eps = movie.episodes_count || movie.episodes?.length || "";
    return `${movie.rating ?? "—"} Cocok untukmu · ${movie.tahun}${quality} · ${
      movie.durasi || (eps ? `${eps} eps` : "")
    } · ${genres}`.replace(/\s·\s*$/, "");
  }
  return `${movie.rating ?? "—"} Cocok untukmu · ${movie.tahun}${quality} · ${movie.durasi ?? ""} · ${genres}`;
}

function hasGenre(movie, names) {
  return movie.genre?.some((g) => names.includes(g));
}

function isUsableThumbnail(url) {
  const raw = (url || "").trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const path = (u.pathname || "").trimEnd("/");
    if (path === "" || path === "/") return false;
    const lower = path.toLowerCase();
    return lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") || lower.endsWith(".webp") || lower.endsWith(".gif") || lower.endsWith(".avif") || lower.includes("/uploads/") || lower.includes("/upload/") || lower.includes("/img/");
  } catch { return false; }
}

/* Kartu mengikuti rasio poster asli: poster landscape (mis. anime) dapat kartu landscape. */
document.addEventListener(
  "load",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const card = img.closest(".poster");
    if (!card || !img.naturalWidth || !img.naturalHeight) return;
    const ar = img.naturalWidth / img.naturalHeight;
    if (ar <= 1.05) return;
    card.classList.add("is-landscape");
    // clamp: thumbnail ekstrem (banner tipis/panjang) tidak bikin kartu aneh
    card.style.setProperty("--poster-ar", Math.min(Math.max(ar, 1.3), 2.2).toFixed(3));
  },
  true
);

function createPoster(movie, index = 0) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "poster";
  btn.style.animationDelay = `${Math.min(index * 40, 400)}ms`;
  btn.setAttribute("aria-label", `Detail ${movie.nama}`);
  const thumb = isUsableThumbnail(movie.thumbnail) ? imgSrc(movie.thumbnail) : "";
  btn.innerHTML = `
    <img src="${thumb}" alt="${movie.judul || movie.nama}" loading="lazy" width="200" height="300" />
    ${posterBadgesHtml(movie)}
    ${posterDurationHtml(movie)}
    <div class="poster-foot">
    <p class="poster-label">${movie.nama}</p>
      ${posterYearHtml(movie)}
    </div>
  `;
  btn.addEventListener("click", () => openModal(movie));
  return btn;
}

/** Poster episode rilis terbaru (Anime). */
function createLatestEpisodePoster(item, index = 0) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "poster poster--episode";
  btn.style.animationDelay = `${Math.min(index * 40, 400)}ms`;
  const isSeries = Boolean(item.series_slug) && !item.anime_slug;
  const parentCollection = isSeries ? "series" : "anime";
  const parentSlug = isSeries ? item.series_slug : item.anime_slug;
  const epLabel =
    item.episode != null
      ? isSeries && item.season_label
        ? `${item.season_label} E${item.episode}`
        : `Episode ${item.episode}`
      : "Episode baru";
  btn.setAttribute("aria-label", `${item.nama} ${epLabel}`);
  const show = parentSlug ? itemCache.get(cacheKey(parentCollection, parentSlug)) : null;
  const metaSource = {
    rating: show?.rating || item.rating,
    quality: show?.quality || item.quality,
    tahun: show?.tahun || item.tahun,
    durasi: item.episode != null ? `E${item.episode}` : show?.durasi || item.durasi,
    is_new: item.is_new ?? show?.is_new,
  };
  btn.innerHTML = `
    <img src="${imgSrc(item.thumbnail)}" alt="${item.nama}" loading="lazy" width="200" height="300" />
    <span class="poster-ep">${epLabel}</span>
    ${posterBadgesHtml(metaSource)}
    ${posterDurationHtml(metaSource)}
    <div class="poster-foot">
    <p class="poster-label">${item.nama}</p>
      ${posterYearHtml(metaSource)}
    </div>
  `;
  btn.addEventListener("click", async () => {
    const show = await hydrateItem(
      {
        type: isSeries ? "series" : "anime",
        nama: item.nama,
        judul: item.judul || item.nama,
        thumbnail: item.thumbnail,
        slug: parentSlug,
        anime_slug: isSeries ? undefined : item.anime_slug,
        series_slug: isSeries ? item.series_slug : undefined,
        source: item.source,
        catalog: parentCollection,
      },
      parentCollection
    );
    const epSlug =
      item.episode_slug ||
      (isSeries
        ? `${item.series_slug}-episode-${item.episode}`
        : `${item.anime_slug}-episode-${item.episode}`);
    openModal(show, { episodeSlug: epSlug });
  });
  return btn;
}

function fillTrack(id, list, { append = false, startIndex = 0 } = {}) {
  const track = document.getElementById(id);
  if (!track) return;
  const makePoster =
    ROW_CONFIG[id]?.kind === "episode" ? createLatestEpisodePoster : createPoster;
  const nodes = list.map((m, i) => makePoster(m, startIndex + i));
  if (append) track.append(...nodes);
  else track.replaceChildren(...nodes);
  requestAnimationFrame(() => syncRowArrows(track));
}

function renderRows() {
  renderLibraryRows();
  fillTrack("trackFeatured", movies);
  fillTrack("trackMoviesTop", moviesTop);
  fillTrack("trackHorror", horror);
  fillTrack("trackHorrorTop", horrorTop);
  fillTrack("trackMarvel", marvel);
  fillTrack("trackSeriesLatest", seriesLatest);
  fillTrack("trackSeries", series);
  fillTrack("trackAnimeLatest", animeLatest);
  fillTrack("trackAnime", anime);
  fillTrack("trackAnimeMovie", animeMovies);
}

function shortSinopsis(text) {
  if (!text) return "";
  const first = String(text).split(/\n\n+/)[0].trim();
  return first.length > 360 ? `${first.slice(0, 357)}…` : first;
}

function cleanFactValue(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/,(\s*,)+/g, ",")
    .replace(/^[,\s]+|[,\s]+$/g, "")
    .trim();
}

function parseSinopsisDetail(sinopsis) {
  const blocks = String(sinopsis || "")
    .split(/\n\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const facts = {};
  const story = [];
  const canonical = {
    subtitle: "subtitle",
    sutradara: "sutradara",
    direksi: "sutradara",
    "bintang film": "bintang film",
    pemain: "bintang film",
    negara: "negara",
    votes: "votes",
    release: "release",
    rilis: "release",
    updated: "updated",
    "worldwide gross": "worldwide gross",
    pendapatan: "worldwide gross",
    bahasa: "bahasa",
  };
  const stripOnly = new Set([
    "oleh",
    "diposting pada",
    "genre",
    "tahun",
    "durasi",
    "rating",
    "anggaran",
  ]);
  const labelRe =
    /^(Subtitle|Sutradara|Direksi|Bintang Film|Pemain|Negara|Votes|Release|Rilis|Updated|Worldwide Gross|Pendapatan|Bahasa|Oleh|Diposting pada|Genre|Tahun|Durasi|Rating|Anggaran):\s*([\s\S]+)$/i;

  for (const block of blocks) {
    const m = block.match(labelRe);
    if (!m) {
      story.push(block);
      continue;
    }
    const rawKey = m[1].toLowerCase();
    if (stripOnly.has(rawKey)) continue;
    const key = canonical[rawKey];
    const value = cleanFactValue(m[2]);
    if (key && value) facts[key] = value;
  }
  return { story: story.join("\n\n"), facts };
}

function setModalFact(rowId, valueId, value) {
  const row = $(`#${rowId}`);
  const valueEl = $(`#${valueId}`);
  if (!row || !valueEl) return;
  if (value) {
    valueEl.textContent = value;
    row.hidden = false;
  } else {
    valueEl.textContent = "";
    row.hidden = true;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function genreTone(genre) {
  const g = String(genre || "").toLowerCase();
  if (/horror|horor|slasher|gore/.test(g)) return "horror";
  if (/romance|romantic|romantis/.test(g)) return "romance";
  if (/action|aksi|martial|samurai|super power/.test(g)) return "action";
  if (/adventure|petualangan/.test(g)) return "adventure";
  if (/comedy|komedi|parody|gag humor/.test(g)) return "comedy";
  if (/thriller|suspense/.test(g)) return "thriller";
  if (/psychological|psikologi/.test(g)) return "psychological";
  if (/drama/.test(g)) return "drama";
  if (/sci-?fi|science fiction|fiksi ilmiah/.test(g)) return "scifi";
  if (/isekai|reincarnation|time travel|villainess/.test(g)) return "isekai";
  if (/urban fantasy/.test(g)) return "fantasy";
  if (/fantasy|fantasi/.test(g)) return "fantasy";
  if (/slice of life/.test(g)) return "slice";
  if (/school|sekolah/.test(g)) return "school";
  if (/animation|anime|animasi/.test(g)) return "animation";
  if (/mecha/.test(g)) return "mecha";
  if (/military|militer/.test(g)) return "military";
  if (/police|kriminal|crime/.test(g)) return "crime";
  if (/mystery|misteri/.test(g)) return "mystery";
  if (/supernatural|demons|vampire|mythology|magic|mahou/.test(g)) return "supernatural";
  if (/ecchi|harem|adult cast/.test(g)) return "ecchi";
  if (/boys love|girls love|shoujo ai|shounen ai/.test(g)) return "bl";
  if (/shounen/.test(g)) return "shounen";
  if (/shoujo/.test(g)) return "shoujo";
  if (/seinen/.test(g)) return "seinen";
  if (/josei/.test(g)) return "josei";
  if (/kids|anak/.test(g)) return "kids";
  if (/family|keluarga/.test(g)) return "family";
  if (/music|musik|musical|idols|performing arts/.test(g)) return "music";
  if (/gourmet|kuliner/.test(g)) return "gourmet";
  if (/game|racing|strategy/.test(g)) return "game";
  if (/space|angkasa/.test(g)) return "space";
  if (/historical|history|sejarah|biography/.test(g)) return "history";
  if (/war|perang/.test(g)) return "war";
  if (/documentary|dokumenter/.test(g)) return "documentary";
  if (/sport|olahraga|wrestling/.test(g)) return "sport";
  if (/western/.test(g)) return "western";
  if (/short|tv movie|talk-?show|reality|game-?show/.test(g)) return "media";
  let hash = 0;
  for (let i = 0; i < g.length; i += 1) hash = (hash * 31 + g.charCodeAt(i)) >>> 0;
  return `hue${hash % 12}`;
}

const COUNTRY_ISO = {
  indonesia: "id",
  japan: "jp",
  jepang: "jp",
  korea: "kr",
  "south korea": "kr",
  "korea selatan": "kr",
  "north korea": "kp",
  usa: "us",
  us: "us",
  "u.s.a": "us",
  "united states": "us",
  "united states of america": "us",
  america: "us",
  amerika: "us",
  "amerika serikat": "us",
  malaysia: "my",
  singapore: "sg",
  singapura: "sg",
  taiwan: "tw",
  china: "cn",
  cina: "cn",
  tiongkok: "cn",
  "hong kong": "hk",
  hongkong: "hk",
  thailand: "th",
  vietnam: "vn",
  philippines: "ph",
  filipina: "ph",
  cambodia: "kh",
  kamboja: "kh",
  france: "fr",
  prancis: "fr",
  netherlands: "nl",
  belanda: "nl",
  norway: "no",
  norwegia: "no",
  "saudi arabia": "sa",
  "arab saudi": "sa",
  uk: "gb",
  "united kingdom": "gb",
  england: "gb",
  inggris: "gb",
  germany: "de",
  jerman: "de",
  italy: "it",
  italia: "it",
  spain: "es",
  spanyol: "es",
  india: "in",
  australia: "au",
  canada: "ca",
  brazil: "br",
  brasil: "br",
  mexico: "mx",
  meksiko: "mx",
  russia: "ru",
  rusia: "ru",
  turkey: "tr",
  turki: "tr",
  belgium: "be",
  belgia: "be",
  ireland: "ie",
  irlandia: "ie",
  sweden: "se",
  swedia: "se",
  denmark: "dk",
  poland: "pl",
  polandia: "pl",
  "new zealand": "nz",
  "selandia baru": "nz",
  argentina: "ar",
  "south africa": "za",
  "afrika selatan": "za",
  switzerland: "ch",
  swiss: "ch",
  finland: "fi",
  finlandia: "fi",
  "czech republic": "cz",
  "czechia": "cz",
  "republik ceko": "cz",
  ceko: "cz",
  austria: "at",
  osterreich: "at",
  romania: "ro",
  greece: "gr",
  yunani: "gr",
  iran: "ir",
  israel: "il",
  portugal: "pt",
  hungary: "hu",
  hungaria: "hu",
  egypt: "eg",
  mesir: "eg",
  ukraine: "ua",
  ukraina: "ua",
  colombia: "co",
  kolombia: "co",
  chile: "cl",
  nigeria: "ng",
  pakistan: "pk",
  bangladesh: "bd",
  "united arab emirates": "ae",
  uae: "ae",
  "uni emirat arab": "ae",
};

function countryIso(name) {
  const key = String(name || "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  return COUNTRY_ISO[key] || "";
}

function resolveMovieCountry(movie) {
  const direct = String(movie?.negara || movie?.country || "").trim();
  if (direct) return direct;
  const sino = String(movie?.sinopsis || "");
  const match = sino.match(/(?:^|\n)\s*(?:Negara|Country)\s*:\s*([^\n]+)/i);
  if (match) {
    const value = match[1]
      .replace(/\s+/g, " ")
      .replace(/^[,\s]+|[,\s]+$/g, "")
      .trim();
    if (value) return value;
  }
  const cat = String(movie?.catalog || movie?.type || "").toLowerCase();
  if (cat === "indonesia") return "Indonesia";
  if (cat.includes("anime")) return "Japan";
  return "";
}

function countryFlagHtml(name) {
  const iso = countryIso(name);
  if (!iso) return "";
  return `<img class="hero-chip-flag" src="https://flagcdn.com/w40/${iso}.png" width="18" height="13" alt="" loading="lazy" />`;
}

function countryChipsHtml(raw) {
  const names = String(raw || "")
    .split(/[,/|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return names.map((name) => {
    const iso = countryIso(name) || "default";
    const flag = countryFlagHtml(name);
    return `<span class="hero-chip hero-chip--country is-${iso}">${flag}${escapeHtml(name)}</span>`;
  });
}

function heroMetaHtml(movie) {
  if (!movie) return "";
  const chips = [];
  const rating = parseRating(movie.rating);
  if (rating != null) {
    chips.push(
      `<span class="hero-chip hero-chip--rating"><span class="poster-star" aria-hidden="true">★</span>${escapeHtml(rating)}</span>`
    );
  }
  const quality = formatQuality(movie.quality);
  if (quality) {
    chips.push(
      `<span class="hero-chip hero-chip--quality is-${qualityTone(quality)}">${escapeHtml(quality)}</span>`
    );
  }
  if (movie.tahun) {
    chips.push(
      `<span class="hero-chip hero-chip--year">${escapeHtml(movie.tahun)}</span>`
    );
  }
  if (movie.durasi) {
    chips.push(
      `<span class="hero-chip hero-chip--duration">${escapeHtml(movie.durasi)}</span>`
    );
  }
  chips.push(...countryChipsHtml(resolveMovieCountry(movie)));
  for (const genre of movie.genre || []) {
    if (!genre) continue;
    chips.push(
      `<span class="hero-chip hero-chip--genre is-${genreTone(genre)}">${escapeHtml(genre)}</span>`
    );
  }
  return chips.join("");
}

function qualityTone(quality) {
  if (/cam|ts|sd/i.test(quality)) return "cam";
  if (/blu|web|fhd|hd|uhd|4k/i.test(quality)) return "hd";
  return "default";
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/** Info ukuran gambar (w/h) per URL — dipakai untuk memilih mode hero ambient vs lebar. */
const artInfoCache = new Map();
const artProbePending = new Map();
let heroRenderToken = 0;

/** Gambar katalog lewat cache server (situs sumber sering hapus/pindah gambar). */
function imgSrc(url) {
  const raw = String(url || "");
  // TMDB stabil & backdrop-nya besar; hdArtUrl juga mengubah URL-nya → tidak di-cache.
  if (!/^https?:\/\//i.test(raw) || /image\.tmdb\.org/i.test(raw)) return raw;
  return `/img/p?u=${encodeURIComponent(raw)}`;
}

/* Cache gagal (belum ada / sumber mati sementara) → coba URL asli sekali. */
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const m = img.getAttribute("src")?.match(/^\/img\/p\?u=([^&]+)/);
    if (m) img.src = decodeURIComponent(m[1]);
  },
  true
);

function cssUrl(url) {
  return url ? `url("${String(url).replace(/"/g, "%22")}")` : "";
}

/** Backdrop TMDB: minta versi lebih besar untuk tampilan layar penuh. */
function hdArtUrl(url) {
  return String(url || "").replace(/(image\.tmdb\.org\/t\/p\/)w\d+\//, "$1w1280/");
}

function probeArt(url) {
  if (!url) return Promise.resolve(null);
  if (artInfoCache.has(url)) return Promise.resolve(artInfoCache.get(url));
  if (artProbePending.has(url)) return artProbePending.get(url);
  const job = new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    const done = (info) => {
      artInfoCache.set(url, info);
      artProbePending.delete(url);
      resolve(info);
    };
    img.onload = () => done({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => done(null);
    img.src = url;
  });
  artProbePending.set(url, job);
  return job;
}

/** Gambar landscape cukup besar untuk ditampilkan tajam selebar layar. */
function isWideArt(info) {
  return Boolean(info && info.w >= 1000 && info.h > 0 && info.w / info.h >= 1.4);
}

function heroArtFor(movie) {
  const poster = imgSrc(movie?.thumbnail || movie?.thumbnail_landscape || "");
  const landscape = movie?.thumbnail_landscape ? imgSrc(hdArtUrl(movie.thumbnail_landscape)) : "";
  return { poster, landscape };
}

function preloadHeroArt(movie) {
  if (!movie) return;
  const { poster, landscape } = heroArtFor(movie);
  probeArt(poster);
  probeArt(landscape);
}

function applyHeroLayer(layer, { poster, landscape }, wide) {
  if (!layer) return;
  layer.style.backgroundImage = cssUrl(wide ? landscape : poster);
  layer.classList.toggle("is-ambient", !wide);
}

function setHero(movie, { animate = false, direction = 1 } = {}) {
  if (!movie) return;
  heroMovie = movie;
  const token = ++heroRenderToken;
  const hero = $("#hero");
  const layerA = $("#heroBgA");
  const layerB = $("#heroBgB");
  const content = $(".hero-content");
  const art = heroArtFor(movie);
  const knownWide = art.landscape ? isWideArt(artInfoCache.get(art.landscape)) : false;

  hero?.classList.toggle("is-dir-next", direction >= 0);
  hero?.classList.toggle("is-dir-prev", direction < 0);
  hero?.classList.toggle("is-wide", knownWide);

  const current = heroBgActive === "a" ? layerA : layerB;
  const incoming = heroBgActive === "a" ? layerB : layerA;
  const canAnimate =
    animate &&
    !prefersReducedMotion() &&
    current?.classList.contains("is-show") &&
    incoming;

  let shown = layerA;
  if (canAnimate) {
    applyHeroLayer(incoming, art, knownWide);
    incoming.classList.remove("is-show", "is-leave");
    incoming.style.transition = "none";
    void incoming.offsetWidth;
    incoming.style.transition = "";
    incoming.classList.add("is-show");
    current.classList.add("is-leave");
    current.classList.remove("is-show");
    heroBgActive = heroBgActive === "a" ? "b" : "a";
    shown = incoming;
  } else if (layerA) {
    applyHeroLayer(layerA, art, knownWide);
    layerA.classList.add("is-show");
    layerA.classList.remove("is-leave");
    layerB?.classList.remove("is-show", "is-leave");
    if (layerB) layerB.style.backgroundImage = "";
    heroBgActive = "a";
  }

  // Landscape belum pernah dicek: tampil ambient dulu, naikkan ke mode lebar bila gambarnya besar.
  if (art.landscape && !artInfoCache.has(art.landscape)) {
    probeArt(art.landscape).then((info) => {
      if (token !== heroRenderToken || !isWideArt(info)) return;
      applyHeroLayer(shown, art, true);
      hero?.classList.add("is-wide");
    });
  }

  const posterWrap = $("#heroPosterWrap");
  const posterImg = $("#heroPoster");
  if (posterWrap && posterImg) {
    posterWrap.style.setProperty("--poster", cssUrl(art.poster));
    posterWrap.setAttribute("aria-label", `Lihat detail ${movie.nama || ""}`.trim());
    if (art.poster) posterImg.src = art.poster;
    else posterImg.removeAttribute("src");
    if (!prefersReducedMotion()) {
      posterWrap.classList.remove("is-swap");
      void posterWrap.offsetWidth;
      posterWrap.classList.add("is-swap");
    }
  }

  $("#heroTitle").textContent = movie.nama;
  const meta = $("#heroMeta");
  if (meta) meta.innerHTML = heroMetaHtml(movie);
  $("#heroDesc").textContent = shortSinopsis(movie.sinopsis);

  if (content && !prefersReducedMotion()) {
    content.classList.remove("is-swap");
    void content.offsetWidth;
    content.classList.add("is-swap");
  }
}

function shuffleCopy(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickHeroSlides(pool, limit = 10) {
  const eligible = pool.filter((item) => {
    const rating = parseRating(item?.rating);
    return rating != null && rating > 8 && (item.thumbnail || item.thumbnail_landscape);
  });
  return shuffleCopy(eligible).slice(0, limit);
}

function renderHeroDots() {
  const dots = $("#heroDots");
  if (!dots) return;
  dots.replaceChildren(
    ...heroSlides.map((_, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `hero-dot${i === heroSlideIndex ? " is-active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-label", `Slide ${i + 1}`);
      btn.setAttribute("aria-selected", i === heroSlideIndex ? "true" : "false");
      btn.addEventListener("click", () => showHeroSlide(i, true));
      return btn;
    })
  );
}

function showHeroSlide(index, userTriggered = false) {
  if (!heroSlides.length) return;
  const next = ((index % heroSlides.length) + heroSlides.length) % heroSlides.length;
  const prev = heroSlideIndex;
  let direction = 1;
  if (heroSlides.length > 1) {
    if (next === (prev + 1) % heroSlides.length) direction = 1;
    else if (next === (prev - 1 + heroSlides.length) % heroSlides.length) direction = -1;
    else direction = next > prev ? 1 : -1;
  }
  heroSlideIndex = next;
  setHero(heroSlides[heroSlideIndex], {
    animate: Boolean(heroMovie) && next !== prev,
    direction,
  });
  renderHeroDots();
  if (heroSlides.length > 1) preloadHeroArt(heroSlides[(heroSlideIndex + 1) % heroSlides.length]);
  if (userTriggered) startHeroCarousel();
}

function stopHeroCarousel() {
  $("#hero")?.classList.add("is-paused");
  if (heroTimer) {
    clearInterval(heroTimer);
    heroTimer = null;
  }
}

function startHeroCarousel() {
  stopHeroCarousel();
  if (heroSlides.length < 2) return;
  const hero = $("#hero");
  hero?.classList.remove("is-paused");
  // Mulai ulang animasi progress di dot aktif agar sinkron dengan timer.
  const activeDot = $("#heroDots .hero-dot.is-active");
  if (activeDot) {
    activeDot.classList.remove("is-active");
    void activeDot.offsetWidth;
    activeDot.classList.add("is-active");
  }
  heroTimer = setInterval(() => {
    showHeroSlide(heroSlideIndex + 1);
  }, 7000);
}

async function initHeroCarousel() {
  let items = [];
  try {
    const res = await fetch("/api/v1/hero?limit=10", { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      items = Array.isArray(data?.items) ? data.items : [];
    }
  } catch {
    /* pakai katalog halaman 1 */
  }
  if (items.length) {
    for (const item of items) {
      rememberItems(item.catalog || resolveCollection(item), [item]);
    }
    heroSlides = items.slice(0, 10);
  } else {
    heroSlides = pickHeroSlides(catalog, 10);
  }
  if (!heroSlides.length) {
    heroSlides = pickHeroSlides(
      (catalog || []).filter((item) => item.thumbnail || item.thumbnail_landscape),
      10
    );
  }
  if (!heroSlides.length) {
    const fallback =
      movies[0] ||
      marvel[0] ||
      anime[0] ||
      animeMovies[0] ||
      horror[0] ||
      series[0];
    if (fallback) heroSlides = [fallback];
  }
  heroSlideIndex = 0;
  showHeroSlide(0);
  startHeroCarousel();
  const hero = $("#hero");
  if (hero && !hero.dataset.carouselBound) {
    hero.dataset.carouselBound = "1";
    hero.addEventListener("mouseenter", stopHeroCarousel);
    hero.addEventListener("mouseleave", startHeroCarousel);
    hero.addEventListener("focusin", stopHeroCarousel);
    hero.addEventListener("focusout", (e) => {
      if (!hero.contains(e.relatedTarget)) startHeroCarousel();
    });
    $("#heroPrev")?.addEventListener("click", () => showHeroSlide(heroSlideIndex - 1, true));
    $("#heroNext")?.addEventListener("click", () => showHeroSlide(heroSlideIndex + 1, true));
    document.addEventListener("keydown", (e) => {
      if (!$("#hero") || document.body.classList.contains("is-modal-open")) return;
      const tag = String(e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "ArrowLeft") showHeroSlide(heroSlideIndex - 1, true);
      if (e.key === "ArrowRight") showHeroSlide(heroSlideIndex + 1, true);
    });
  }
}

function episodeOptions(item) {
  const eps = (item?.episodes || []).filter((e) => e?.slug);
  // Dedup nomor episode (mis. one-piece-episode-586 vs -586-2): pilih yang punya lebih banyak server.
  const best = new Map();
  for (const ep of eps) {
    const n = Number(ep.episode);
    const key = Number.isFinite(n) && n > 0 ? `n:${n}` : `s:${ep.slug}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, ep);
      continue;
    }
    const score = (x) => {
      const players = Array.isArray(x.players) ? x.players.length : 0;
      const canonical = /episode-\d+$/i.test(String(x.slug || "")) ? 1 : 0;
      const hasAnoboy = (x.players || []).some((p) =>
        /anoboy/i.test(`${p.server || ""} ${p.label || ""}`)
      )
        ? 2
        : 0;
      return players * 10 + hasAnoboy + canonical;
    };
    if (score(ep) > score(prev)) best.set(key, ep);
  }
  return [...best.values()];
}

function episodeLabel(ep) {
  if (!ep) return "—";
  if (ep.title) return ep.title;
  if (ep.season != null && ep.season !== "") {
    return `S${ep.season} E${ep.episode}`;
  }
  return ep.episode != null ? `Episode ${ep.episode}` : "—";
}

/** Suffix judul player: series LK21 pakai SxEy; anime tanpa season. */
function playerEpisodeSuffix(ep, item = activeMovie) {
  if (!ep) return "";
  if (item?.type === "anime-movie") return "";
  if (item?.type === "anime") {
    return ep.episode != null ? ` · E${ep.episode}` : "";
  }
  if (ep.season != null && ep.season !== "" && ep.episode != null) {
    return ` · S${ep.season}E${ep.episode}`;
  }
  if (ep.episode != null) return ` · E${ep.episode}`;
  return ep.title ? ` · ${ep.title}` : "";
}

/** Label ringkas dropdown player: judul series sudah ada di bar atas. */
function playerEpisodeLabel(ep) {
  if (ep?.episode == null) return episodeLabel(ep);
  return ep.season != null && ep.season !== "" ? `S${ep.season} · Episode ${ep.episode}` : `Episode ${ep.episode}`;
}

function episodeListCopy(ep) {
  const primary = ep.episode != null ? `Episode ${ep.episode}` : episodeLabel(ep);
  const raw = String(ep.title || "")
    .replace(/\s*\[end\]\s*$/i, "")
    .trim();
  if (!raw) return { primary, secondary: "" };
  const generic = new RegExp(
    `^(?:.*\\s)?episode\\s*${ep.episode != null ? ep.episode : ""}\\s*$`,
    "i"
  );
  if (!ep.episode || generic.test(raw) || raw === primary) {
    return { primary, secondary: "" };
  }
  return { primary, secondary: raw };
}

function syncEpisodeListActive(slug) {
  $$("#modalEpisodeList .episode-row, #modalEpisodeList .episode-tile").forEach((row) => {
    const on = row.dataset.slug === slug;
    row.classList.toggle("is-active", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  });
}

/* Judul dengan banyak episode (mis. One Piece) memakai grid nomor + rentang + lompat. */
const EP_COMPACT_MIN = 25;
const EP_PAGE_SIZE = 50;
let episodeUi = { key: "", page: 0, desc: false };

function episodeNumberLabel(ep, fallback) {
  const n = Number(ep?.episode);
  return Number.isFinite(n) && n > 0 ? String(n) : String(fallback);
}

function orderedEpisodes(item) {
  const eps = episodeOptions(item);
  return episodeUi.desc ? [...eps].reverse() : eps;
}

function drawEpisodeGrid(item, selectedSlug) {
  const list = $("#modalEpisodeList");
  const ranges = $("#episodeRanges");
  if (!list || !ranges) return;
  const eps = orderedEpisodes(item);
  const pages = Math.max(1, Math.ceil(eps.length / EP_PAGE_SIZE));
  episodeUi.page = Math.min(Math.max(episodeUi.page, 0), pages - 1);
  const selectedIdx = eps.findIndex((ep) => ep.slug === selectedSlug);
  const selectedPage = selectedIdx >= 0 ? Math.floor(selectedIdx / EP_PAGE_SIZE) : -1;

  ranges.replaceChildren(
    ...Array.from({ length: pages }, (_, i) => {
      const first = eps[i * EP_PAGE_SIZE];
      const lastIdx = Math.min((i + 1) * EP_PAGE_SIZE, eps.length) - 1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "episode-range";
      btn.dataset.page = String(i);
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", i === episodeUi.page ? "true" : "false");
      if (i === episodeUi.page) btn.classList.add("is-active");
      if (i === selectedPage) btn.classList.add("has-selected");
      btn.textContent = `${episodeNumberLabel(first, i * EP_PAGE_SIZE + 1)}–${episodeNumberLabel(
        eps[lastIdx],
        lastIdx + 1
      )}`;
      return btn;
    })
  );
  // Geser chip aktif ke tengah — hanya scroll horizontal milik baris chip.
  const activeChip = ranges.querySelector(".episode-range.is-active");
  if (activeChip) {
    ranges.scrollLeft = activeChip.offsetLeft - (ranges.clientWidth - activeChip.offsetWidth) / 2;
  }

  const collection = resolveCollection(item);
  const watched = watchedSetForTitle(collection, item?.slug);
  const last = historyForTitle(collection, item?.slug)?.episodeSlug || "";
  const start = episodeUi.page * EP_PAGE_SIZE;
  list.replaceChildren(
    ...eps.slice(start, start + EP_PAGE_SIZE).map((ep, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "episode-tile";
      btn.dataset.slug = ep.slug;
      btn.setAttribute("role", "option");
      const on = ep.slug === selectedSlug;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      if (on) btn.classList.add("is-active");
      if (watched.has(ep.slug)) btn.classList.add("is-watched");
      if (last && ep.slug === last) btn.classList.add("is-last-watched");
      const label = episodeNumberLabel(ep, start + i + 1);
      btn.textContent = label;
      btn.title = `Putar episode ${label}`;
      btn.setAttribute("aria-label", `Episode ${label}`);
      return btn;
    })
  );
  const sortLabel = $("#episodeSortLabel");
  if (sortLabel) sortLabel.textContent = episodeUi.desc ? "Terbaru" : "Terlama";
}

function currentEpisodeSlug() {
  return $("#modalEpisodeSelect")?.value || activeEpisode?.slug || null;
}

function bindEpisodeTools() {
  $("#episodeRanges")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".episode-range");
    if (!chip || !activeMovie) return;
    episodeUi.page = Number(chip.dataset.page) || 0;
    drawEpisodeGrid(activeMovie, currentEpisodeSlug());
  });
  $("#episodeSort")?.addEventListener("click", () => {
    if (!activeMovie) return;
    episodeUi.desc = !episodeUi.desc;
    episodeUi.page = 0;
    drawEpisodeGrid(activeMovie, currentEpisodeSlug());
  });
  $("#episodeJump")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#episodeJumpInput");
    const n = Number(input?.value);
    if (!activeMovie || !input || !Number.isFinite(n)) return;
    const eps = orderedEpisodes(activeMovie);
    const idx = eps.findIndex((ep) => Number(ep.episode) === n);
    if (idx < 0) {
      input.classList.remove("is-error");
      void input.offsetWidth;
      input.classList.add("is-error");
      return;
    }
    input.classList.remove("is-error");
    episodeUi.page = Math.floor(idx / EP_PAGE_SIZE);
    drawEpisodeGrid(activeMovie, currentEpisodeSlug());
    const tile = [...$$("#modalEpisodeList .episode-tile")].find(
      (el) => el.dataset.slug === eps[idx].slug
    );
    if (tile) {
      tile.classList.add("is-flash");
      input.blur();
      tile.focus({ preventScroll: true });
    }
  });
}

function renderEpisodeList(item, selectedSlug) {
  const list = $("#modalEpisodeList");
  const count = $("#modalEpisodeCount");
  const tools = $("#episodeTools");
  const eps = episodeOptions(item);
  if (count) count.textContent = `${eps.length} Episode`;
  if (!list) return;
  const compact = eps.length >= EP_COMPACT_MIN;
  tools?.classList.toggle("hidden", !compact);
  list.classList.toggle("is-grid", compact);
  if (compact) {
    const key = `${resolveCollection(item)}:${item?.slug || ""}`;
    if (episodeUi.key !== key) episodeUi = { key, page: 0, desc: false };
    // Buka rentang yang memuat episode terpilih (lanjut tonton / terbaru).
    const idx = orderedEpisodes(item).findIndex((ep) => ep.slug === selectedSlug);
    if (idx >= 0) episodeUi.page = Math.floor(idx / EP_PAGE_SIZE);
    const input = $("#episodeJumpInput");
    if (input) {
      input.value = "";
      input.classList.remove("is-error");
    }
    drawEpisodeGrid(item, selectedSlug);
    return;
  }
  const collection = resolveCollection(item);
  const watched = watchedSetForTitle(collection, item?.slug);
  const last = historyForTitle(collection, item?.slug)?.episodeSlug || "";
  list.replaceChildren(
    ...eps.map((ep) => {
      const { primary, secondary } = episodeListCopy(ep);
      const seen = watched.has(ep.slug);
      const lastWatched = last && ep.slug === last;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "episode-row";
      if (seen) btn.classList.add("is-watched");
      if (lastWatched) btn.classList.add("is-last-watched");
      btn.dataset.slug = ep.slug;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", ep.slug === selectedSlug ? "true" : "false");
      const seenLabel = lastWatched ? "Terakhir ditonton" : seen ? "Ditonton" : "";
      btn.innerHTML = `
        <span class="episode-row-num">${ep.episode ?? "–"}</span>
        <span class="episode-row-copy">
          <span class="episode-row-title"></span>
          ${secondary ? `<span class="episode-row-sub"></span>` : ""}
          ${seenLabel ? `<span class="episode-row-seen"></span>` : ""}
        </span>
        <span class="episode-row-play" title="Putar episode" aria-label="Putar episode">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
        </span>
      `;
      $(".episode-row-title", btn).textContent = primary;
      const sub = $(".episode-row-sub", btn);
      if (sub) sub.textContent = secondary;
      const seenEl = $(".episode-row-seen", btn);
      if (seenEl) seenEl.textContent = seenLabel;
      if (ep.slug === selectedSlug) btn.classList.add("is-active");
      return btn;
    })
  );
  const active = [...list.querySelectorAll(".episode-row")].find(
    (row) => row.dataset.slug === selectedSlug
  );
  // Hanya geser daftar episode itu sendiri (bila punya scroll), jangan panel modal/halaman.
  if (active && list.scrollHeight > list.clientHeight + 1) {
    const listBox = list.getBoundingClientRect();
    const rowBox = active.getBoundingClientRect();
    if (rowBox.top < listBox.top || rowBox.bottom > listBox.bottom) {
      list.scrollTop += rowBox.top - listBox.top - (list.clientHeight - rowBox.height) / 2;
    }
  }
}

function fillEpisodeSelect(selectEl, item, selectedSlug = null) {
  const eps = episodeOptions(item);
  selectEl.replaceChildren(
    ...eps.map((ep) => {
      const opt = document.createElement("option");
      opt.value = ep.slug;
      opt.textContent = episodeLabel(ep);
      return opt;
    })
  );
  if (!eps.length) return null;
  const pick =
    eps.find((e) => e.slug === selectedSlug) ||
    // slug feed terbaru (x-episode-3) beda dengan katalog (x-episode-3-subtitle-indonesia)
    (selectedSlug && eps.find((e) => Number(e.episode) === parseEpisodeNum(selectedSlug))) ||
    [...eps].reverse().find((e) => e.players?.length) ||
    eps[eps.length - 1];
  selectEl.value = pick.slug;
  renderEpisodeList(item, pick.slug);
  return pick;
}

function getEpisodeBySlug(item, slug) {
  return episodeOptions(item).find((e) => e.slug === slug) || null;
}

function currentPlayers(item = activeMovie) {
  if (isSeries(item) && activeEpisode?.players?.length) {
    return activeEpisode.players;
  }
  if (isSeries(item)) {
    const latest = [...episodeOptions(item)]
      .reverse()
      .find((e) => e.players?.length);
    if (latest) return latest.players;
  }
  return item?.players || [];
}

function closeNfDropdowns(except = null) {
  $$(".nf-dropdown.is-open").forEach((root) => {
    if (except && root === except) return;
    root.classList.remove("is-open");
    const btn = $(".nf-dropdown-toggle", root);
    const menu = $(".nf-dropdown-menu", root);
    if (btn) btn.setAttribute("aria-expanded", "false");
    if (menu) menu.hidden = true;
  });
}

function setNfDropdownValue(root, valueId, items, selectedValue) {
  const valueEl = $(`#${valueId}`);
  const menu = $(".nf-dropdown-menu", root);
  if (valueEl) {
    const selected = items.find((i) => i.value === selectedValue) || items[0];
    valueEl.textContent = selected?.label || "—";
  }
  if (menu) {
    $$(".nf-dropdown-option", menu).forEach((opt) => {
      opt.classList.toggle("is-active", opt.dataset.value === selectedValue);
    });
  }
}

function populateNfDropdown(root, { valueId, items, selectedValue, onSelect }) {
  const menu = $(".nf-dropdown-menu", root);
  const valueEl = $(`#${valueId}`);
  if (!menu || !valueEl) return;

  root._nfItems = items;
  root._nfValueId = valueId;
  root._nfOnSelect = onSelect;

  menu.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      li.setAttribute("role", "none");
      const option = document.createElement("button");
      option.type = "button";
      option.className = "nf-dropdown-option";
      option.setAttribute("role", "option");
      option.dataset.value = item.value;
      if (item.value === selectedValue) option.classList.add("is-active");
      option.innerHTML = `<span></span><svg class="nf-dropdown-check" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>`;
      option.querySelector("span").textContent = item.label;
      option.addEventListener("click", (e) => {
        e.stopPropagation();
        closeNfDropdowns();
        setNfDropdownValue(root, valueId, items, item.value);
        onSelect?.(item.value, item);
      });
      li.appendChild(option);
      return li;
    })
  );

  setNfDropdownValue(root, valueId, items, selectedValue);
}

function bindNfDropdown(root) {
  if (!root || root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const btn = $(".nf-dropdown-toggle", root);
  const menu = $(".nf-dropdown-menu", root);
  if (!btn || !menu) return;

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = !root.classList.contains("is-open");
    closeNfDropdowns();
    if (willOpen) {
      root.classList.add("is-open");
      btn.setAttribute("aria-expanded", "true");
      menu.hidden = false;
    }
  });
}

/*
 * Di HP, detail tampil sebagai "halaman" biasa yang di-scroll oleh dokumen (bukan
 * lapisan fixed yang punya scroll sendiri) — paling andal untuk gestur sentuh di
 * semua browser HP. Posisi scroll beranda disimpan lalu dikembalikan saat ditutup.
 */
const mobileDetailQuery = window.matchMedia("(max-width: 720px)");
let modalReturnScroll = null;

function enterModalPage() {
  if (!mobileDetailQuery.matches) return false;
  if (!document.body.classList.contains("is-modal-page")) {
    modalReturnScroll = window.scrollY;
    document.body.classList.add("is-modal-page");
  }
  window.scrollTo(0, 0);
  return true;
}

function leaveModalPage() {
  if (!document.body.classList.contains("is-modal-page")) return;
  document.body.classList.remove("is-modal-page");
  if (modalReturnScroll != null) window.scrollTo(0, modalReturnScroll);
  modalReturnScroll = null;
}

async function openModal(movie, opts = {}) {
  movie = (await hydrateItem(movie)) || movie;
  activeMovie = movie;
  activeEpisode = null;
  prefetchPlayerHealth(movie);
  const modal = $("#modal");
  const { story, facts } = parseSinopsisDetail(movie.sinopsis);

  {
    const art = heroArtFor(movie);
    const wide = art.landscape ? isWideArt(artInfoCache.get(art.landscape)) : false;
    const banner = $("#modalBanner");
    banner.style.backgroundImage = cssUrl(wide ? art.landscape : art.poster);
    banner.classList.toggle("is-ambient", !wide);
    $(".modal-hero")?.classList.toggle("is-wide", wide);
    const modalPoster = $("#modalPoster");
    if (modalPoster) {
      if (art.poster) modalPoster.src = art.poster;
      else modalPoster.removeAttribute("src");
    }
  }
  $("#modalTitle").textContent = movie.nama;
  $("#modalMatch").textContent = `${movie.rating ?? "—"} Cocok untukmu`;
  $("#modalYear").textContent = movie.tahun || "";
  $("#modalDuration").textContent = movie.durasi || "";
  $("#modalDesc").textContent = story || shortSinopsis(movie.sinopsis) || "";
  $("#modalGenres").textContent = (movie.genre || []).join(", ") || "—";

  setModalFact("factCast", "modalCast", movie.pemain || facts["bintang film"]);
  setModalFact("factDirector", "modalDirector", movie.direksi || facts.sutradara);
  setModalFact("factStudio", "modalStudio", movie.studio);
  setModalFact("factSumber", "modalSumber", movie.sumber);
  setModalFact("factSubtitle", "modalSubtitle", facts.subtitle);
  setModalFact("factCountry", "modalCountry", movie.negara || facts.negara);
  setModalFact("factLanguage", "modalLanguage", cleanFactValue(movie.bahasa || facts.bahasa));
  setModalFact("factGross", "modalGross", movie.pendapatan || facts["worldwide gross"]);
  setModalFact("factRelease", "modalRelease", movie.rilis || facts.release);

  const epWrap = $("#modalEpisodes");
  const epSelect = $("#modalEpisodeSelect");
  const collection = resolveCollection(movie);
  if (isSeries(movie) && episodeOptions(movie).length) {
    const resumeSlug =
      opts.episodeSlug || historyForTitle(collection, movie.slug)?.episodeSlug || null;
    activeEpisode = fillEpisodeSelect(epSelect, movie, resumeSlug);
    epWrap.classList.remove("hidden");
    loadWatchedEpisodes(collection, movie.slug).then(() => {
      if (activeMovie?.slug === movie.slug) {
        renderEpisodeList(movie, activeEpisode?.slug || resumeSlug);
      }
    });
  } else {
    epSelect.replaceChildren();
    $("#modalEpisodeList")?.replaceChildren();
    const count = $("#modalEpisodeCount");
    if (count) count.textContent = "";
    epWrap.classList.add("hidden");
  }

  const favored = favorites.some(
    (f) => f.collection === collection && f.slug === movie.slug
  );
  setFavButtonState(favored);
  // refresh from server in background
  libraryFetch(
    `/favorites/check?collection=${encodeURIComponent(collection)}&slug=${encodeURIComponent(movie.slug || "")}`
  ).then(({ res, data }) => {
    if (res.ok && activeMovie?.slug === movie.slug) {
      setFavButtonState(Boolean(data?.favorite));
    }
  });

  modal.classList.remove("hidden");
  enterModalPage();
  modal.scrollTop = 0;
  const panel = $(".modal-panel", modal);
  if (panel) panel.scrollTop = 0;
  document.body.style.overflow = "hidden";
}

function closeModal() {
  $("#modal").classList.add("hidden");
  leaveModalPage();
  if ($("#player").classList.contains("hidden")) {
    document.body.style.overflow = "";
  }
}

let currentServerUrl = null;
let embedRequestId = 0;
let embedLoadTimer = null;

function serverLabel(url) {
  const p = currentPlayers().find((x) => x.url === url);
  return p ? formatServerName(p) : "server";
}

/** Label server untuk dropdown (LK21: tanpa GANTI PLAYER; anime: label asli). */
function formatServerName(player) {
  const label = String(player?.label || "").trim();
  if (label && !/^ganti\s*player/i.test(label)) {
    return label.replace(/\s+/g, " ").trim();
  }
  const raw = String(player?.server || label || "Server");
  const cleaned = raw
    .replace(/^ganti\s*player\s*/i, "")
    .replace(/^player\s*/i, "")
    .trim();
  const name = cleaned || raw;
  return name.toUpperCase();
}

/** Bangun path reverse-proxy /__px__/host/path dari URL absolut. */
function toProxyPath(absoluteUrl) {
  try {
    const u = new URL(absoluteUrl);
    return `/__px__/${u.host}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

/**
 * Resolve URL player iframe dalam (skip wrapper playeriframe + iklan dobel).
 * Hydrax/Abyss → wrapper /__hydrax__.
 * Anime:
 *   - Blogger (Anoboy) + Mega + YourUpload → embed langsung (proxy merusak playback)
 *   - Wibufile MP4 / Pixeldrain → /__vid__ (auto-next OK)
 *   - Filedon/Pucuk + embed lain yang aman → /__px__/ (auto-next via shim)
 * Cast/Turbo → /__px__/...
 */
/** Host yang WAJIB iframe langsung (jangan proxy). */
const ANIME_DIRECT_EMBED_RE = /blogger\.com|mega\.(nz|io)|yourupload\.com/i;
/** Host anime yang aman di-proxy untuk deteksi video ended. */
const ANIME_ENDED_PROXY_RE =
  /wibufile\.com|filedon\.co|file\.fm|gdriveplayer\.|krakenfiles\.com|dood\.(to|watch|so|la|ws|pm|wf|sh)|doodstream\.|stream\.coeg\.me|suzihaza\.com|wibuu\.info|pixeldrain\.com/i;

async function resolveEmbedPath(sourceUrl) {
  try {
    const u = new URL(sourceUrl);
    const host = u.hostname;

    // Anoboy/Blogspot + Mega: wajib direct (proxy → not found / layar hitam)
    if (ANIME_DIRECT_EMBED_RE.test(host)) {
      return sourceUrl;
    }

    // Pixeldrain /u/ID → stream API langsung (HTML5) supaya ended reliable
    const pd = u.pathname.match(/^\/u\/([a-zA-Z0-9_-]+)/i);
    if (/pixeldrain\.com/i.test(host) && pd) {
      return `/__vid__?u=${encodeURIComponent(`https://pixeldrain.com/api/file/${pd[1]}`)}`;
    }

    if (ANIME_ENDED_PROXY_RE.test(host)) {
      // MP4/WebM langsung → <video> same-origin wrapper
      if (/\.(mp4|webm|m4v)(\?|$)/i.test(u.pathname)) {
        return `/__vid__?u=${encodeURIComponent(u.href)}`;
      }
      return toProxyPath(sourceUrl) || sourceUrl;
    }

    // Film Indonesia (p2pplay/barplay): SPA baca video id dari hash (#...).
    if (/p2pplay\.|barplay\.|p2pstream\./i.test(host)) {
      return sourceUrl;
    }

    // Player sudah di-resolve (bukan wrapper videonode) → proxy langsung.
    if (
      /emturbovid|turbovidhls|turboviplay|abyssplayer|abyss\.to|short\.icu|gn1r5n|mfw09|playcdn\.de/i.test(
        host,
      )
    ) {
      if (/abyssplayer|abyss\.to|short\.icu|abysscdn/i.test(host)) {
        return `/__hydrax__?u=${encodeURIComponent(sourceUrl)}`;
      }
      return toProxyPath(sourceUrl) || sourceUrl;
    }
  } catch {
    /* lanjut resolve */
  }

  const res = await fetch(`/api/resolve?url=${encodeURIComponent(sourceUrl)}`);
  if (!res.ok) throw new Error(`Resolve gagal (${res.status})`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);

  const play = data.play || sourceUrl;
  try {
    const playUrl = new URL(play);
    const host = playUrl.hostname;
    if (/abyssplayer|abyss\.to|short\.icu|abysscdn/i.test(host)) {
      return `/__hydrax__?u=${encodeURIComponent(play)}`;
    }
    if (ANIME_DIRECT_EMBED_RE.test(host)) {
      return play;
    }
    if (ANIME_ENDED_PROXY_RE.test(host)) {
      if (/\.(mp4|webm|m4v)(\?|$)/i.test(playUrl.pathname)) {
        return `/__vid__?u=${encodeURIComponent(play)}`;
      }
      return toProxyPath(play) || data.embed || play;
    }
  } catch {
    /* fallback proxy */
  }
  return data.embed || toProxyPath(play);
}

function clearEmbed() {
  const frame = $("#playerFrame");
  if (!frame) return;
  frame.src = "about:blank";
  frame.classList.add("hidden");
}

/** Sandbox iframe dimatikan: memicu error TurboVIP/Cast/P2P (klik play & kode 233429).
 *  Clickunder tetap diblokir oleh shim window.open di dalam proxy. */
function applyPlayerFramePolicy(embedPath) {
  const frame = $("#playerFrame");
  if (!frame) return;
    frame.removeAttribute("sandbox");
}

async function showEmbed(url) {
  const reqId = ++embedRequestId;
  const player = $("#player");
  const frame = $("#playerFrame");
  const overlay = $(".player-overlay", player);
  const progress = $("#playerProgress");

  $("#playerHint").textContent = `Memuat server: ${serverLabel(url)}…`;
  $("#playerPoster").classList.remove("hidden");
  overlay.classList.remove("hidden");
  progress.classList.add("hidden");
  frame.classList.add("hidden");
  frame.src = "about:blank";

  try {
    const embedPath = await resolveEmbedPath(url);
    if (reqId !== embedRequestId || currentServerUrl !== url) return;

    applyPlayerFramePolicy(embedPath);
    clearTimeout(embedLoadTimer);
    frame.onload = () => {
      if (reqId !== embedRequestId) return;
      try {
        // load milik about:blank (reset sebelumnya), bukan server baru
        if (frame.contentWindow?.location?.href === "about:blank") return;
      } catch {
        /* lintas origin = halaman server sudah termuat */
      }
      clearTimeout(embedLoadTimer);
      autoServerQueue = []; // sudah termuat: jangan pindah server sendiri lagi
    };
    embedLoadTimer = setTimeout(() => {
      if (reqId === embedRequestId) tryNextAutoServer(url);
    }, EMBED_LOAD_TIMEOUT_MS);
    frame.src = embedPath;
    frame.classList.remove("hidden");
    $("#playerPoster").classList.add("hidden");
    overlay.classList.add("hidden");
    player.classList.add("is-playing", "is-embed");
    $("#playerHint").textContent = `Server: ${serverLabel(url)}`;
    armAutoNext();
  } catch (err) {
    if (reqId !== embedRequestId) return;
    console.error(err);
    if (tryNextAutoServer(url)) return;
    $("#playerHint").textContent = `Gagal memuat player — coba ganti server. (${err.message})`;
    overlay.classList.remove("hidden");
    frame.classList.add("hidden");
  }
}

function selectServer(url) {
  currentServerUrl = url || null;
  pushRoomMedia();
  if (!url) {
    clearEmbed();
    $("#playerHint").textContent = "Mode demo — preview poster cinematic";
    return;
  }
  showEmbed(url);
}

function playerMatchText(player) {
  return `${player?.server || ""} ${player?.label || ""} ${player?.url || ""}`.toLowerCase();
}

/** Urutan resolusi: 1080 dulu (4K paling belakang di antara yang berlabel — berat untuk HP). */
const RESOLUTION_ORDER = [1080, 720, 480, 360, 240, 2160];

function playerResolution(player) {
  const t = `${player?.label || ""} ${player?.server || ""}`.toLowerCase();
  if (/\b4k\b|2160/.test(t)) return 2160;
  const m = t.match(/\b(1080|720|480|360|240)\s*p?\b/);
  if (m) return Number(m[1]);
  if (/full\s*hd|\bfhd\b/.test(t)) return 1080;
  return 0;
}

/** Host stabil sebagai penentu bila resolusi sama (film LK21 tidak berlabel resolusi). */
function hostRank(movie, player) {
  const text = playerMatchText(player);
  if ((player?.server || "").toLowerCase() === "p2p") return 99;
  const isAnimeType = movie?.type === "anime" || movie?.type === "anime-movie";
  const order = isAnimeType
    ? [/wibufile/, /blogspot|blogger/, /vip/]
    : [/hydrax|abyss/, /turbovip/, /cast/];
  const i = order.findIndex((re) => re.test(text));
  return i < 0 ? order.length + (player?.default ? 0 : 1) : i;
}

/** Server diurutkan: hidup dulu, lalu resolusi terbaik, lalu host paling stabil. */
function rankPlayers(movie, players) {
  const resRank = (p) => {
    const i = RESOLUTION_ORDER.indexOf(playerResolution(p));
    return i < 0 ? RESOLUTION_ORDER.length : i;
  };
  return (players || [])
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        (playerHealth.get(a.p.url) === "dead") - (playerHealth.get(b.p.url) === "dead") ||
        resRank(a.p) - resRank(b.p) ||
        hostRank(movie, a.p) - hostRank(movie, b.p) ||
        a.i - b.i,
    )
    .map(({ p }) => p);
}

function pickPreferredPlayer(movie, players) {
  if (!players?.length) return null;
  const forced = room?.media?.serverUrl && players.find((p) => p.url === room.media.serverUrl);
  return forced || rankPlayers(movie, players)[0];
}

/* ---------- Pilih server otomatis + cek server hidup ---------- */
const playerHealth = new Map(); // url -> ok | dead | slow | unknown (dari /api/v1/player-health)
const healthInflight = new Map();
/** Tunggu hasil cek paling lama segini; lewat dari itu langsung putar urutan teratas. */
const AUTO_HEALTH_WAIT_MS = 1200;
/** Iframe tidak selesai dimuat dalam waktu ini → coba server berikutnya. */
const EMBED_LOAD_TIMEOUT_MS = 15000;
let autoServerQueue = [];
let autoServerReq = 0;

function defaultPlayerEpisode(movie) {
  if (!isSeries(movie)) return null;
  if (activeEpisode?.players?.length) return activeEpisode;
  return [...episodeOptions(movie)].reverse().find((e) => e.players?.length) || null;
}

/** Cek beberapa kandidat teratas di server (hasil di-cache server & klien). */
function fetchPlayerHealth(movie, episode, players) {
  const urls = rankPlayers(movie, players)
    .slice(0, 6)
    .map((p) => p.url)
    .filter((u) => u && !playerHealth.has(u));
  if (!movie?.slug || !urls.length) return Promise.resolve();
  const key = urls.join("|");
  if (!healthInflight.has(key)) {
    const req = fetch("/api/v1/player-health", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        collection: resolveCollection(movie),
        slug: movie.slug,
        episodeSlug: episode?.slug || null,
        urls,
      }),
    })
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => {
        for (const [u, st] of Object.entries(d?.status || {})) playerHealth.set(u, st);
      })
      .catch(() => {})
      .finally(() => healthInflight.delete(key));
    healthInflight.set(key, req);
  }
  return healthInflight.get(key);
}

/** Cek lebih dulu saat detail dibuka, supaya tombol Putar langsung jalan. */
function prefetchPlayerHealth(movie) {
  const ep = defaultPlayerEpisode(movie);
  fetchPlayerHealth(movie, ep, ep?.players || movie?.players || []);
}

function setServerDropdownValue(url) {
  const players = currentPlayers(activeMovie);
  setNfDropdownValue(
    $("#playerServerDropdown"),
    "playerServerValue",
    players.map((p) => ({ value: p.url, label: formatServerName(p) })),
    url,
  );
}

function fillServerDropdown(players, selectedUrl) {
  const wrap = $("#playerServerDropdown");
  populateNfDropdown(wrap, {
    valueId: "playerServerValue",
    selectedValue: selectedUrl,
    items: players.map((p) => ({ value: p.url, label: formatServerName(p) })),
    onSelect: (url) => {
      autoServerReq += 1; // batalkan pilihan otomatis yang masih menunggu
      autoServerQueue = [];
      selectServer(url);
    },
  });
  wrap.classList.remove("hidden");
}

/** Pilih & putar server terbaik yang hidup; sisanya jadi antrean cadangan. */
async function autoStartServer(movie, players, preferred = null) {
  const reqId = ++autoServerReq;
  autoServerQueue = [];
  if (room) {
    const pick = preferred || pickPreferredPlayer(movie, players);
    setServerDropdownValue(pick.url);
    selectServer(pick.url);
    return;
  }
  const unchecked = players.some((p) => !playerHealth.has(p.url));
  if (unchecked) {
    $("#playerHint").textContent = "Mencari server terbaik…";
    await Promise.race([
      fetchPlayerHealth(movie, defaultPlayerEpisode(movie), players),
      new Promise((r) => setTimeout(r, AUTO_HEALTH_WAIT_MS)),
    ]);
    if (reqId !== autoServerReq) return;
  }
  let ranked = rankPlayers(movie, players);
  if (preferred && playerHealth.get(preferred.url) !== "dead") {
    ranked = [preferred, ...ranked.filter((p) => p !== preferred)];
  }
  const alive = ranked.filter((p) => playerHealth.get(p.url) !== "dead");
  const list = alive.length ? alive : ranked;
  autoServerQueue = list.slice(1).map((p) => p.url);
  setServerDropdownValue(list[0].url);
  selectServer(list[0].url);
}

/** Server sekarang gagal → lanjut ke cadangan berikutnya (hanya saat dipilih otomatis). */
function tryNextAutoServer(failedUrl) {
  if (room || currentServerUrl !== failedUrl || !autoServerQueue.length) return false;
  const next = autoServerQueue.shift();
  setServerDropdownValue(next);
  selectServer(next);
  $("#playerHint").textContent = `${serverLabel(failedUrl)} gagal — mencoba ${serverLabel(next)}…`;
  return true;
}

function setupServers(movie) {
  const wrap = $("#playerServerDropdown");
  const players = roomPlayers(currentPlayers(movie));

  if (!players.length) {
    wrap.classList.add("hidden");
    currentServerUrl = null;
    clearEmbed();
    return false;
  }

  const ranked = rankPlayers(movie, players);
  fillServerDropdown(ranked, pickPreferredPlayer(movie, players).url);
  autoStartServer(movie, ranked);
  return true;
}

function isAutoNextEnabled() {
  try {
    return localStorage.getItem(AUTO_NEXT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function setAutoNextEnabled(on) {
  try {
    localStorage.setItem(AUTO_NEXT_STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function currentServerKey(movie = activeMovie) {
  const players = currentPlayers(movie);
  const hit = players.find((p) => p.url === currentServerUrl);
  return String(hit?.server || "").toLowerCase();
}

function pickContinuityPlayer(players, preferredUrl, preferredServer) {
  if (!players?.length) return null;
  if (preferredUrl) {
    const sameUrl = players.find((p) => p.url === preferredUrl);
    if (sameUrl) return sameUrl;
  }
  const key = String(preferredServer || "").toLowerCase();
  if (key) {
    // Host sama (mis. "mega") punya beberapa resolusi: ambil yang terbaik.
    const sameServer = rankPlayers(
      activeMovie,
      players.filter((p) => (p.server || "").toLowerCase() === key),
    )[0];
    if (sameServer) return sameServer;
  }
  return pickPreferredPlayer(activeMovie, players);
}

function adjacentEpisode(delta) {
  const eps = episodeOptions(activeMovie);
  if (!eps.length || !activeEpisode) return null;
  const idx = eps.findIndex((e) => e.slug === activeEpisode.slug);
  if (idx < 0) return null;
  return eps[idx + delta] || null;
}

function syncEpisodeDropdown(slug) {
  const wrap = $("#playerEpisodeDropdown");
  if (!wrap || wrap.classList.contains("hidden")) return;
  const valueEl = $("#playerEpisodeValue");
  const ep = getEpisodeBySlug(activeMovie, slug);
  if (valueEl) valueEl.textContent = playerEpisodeLabel(ep);
  $$("#playerEpisodeMenu .nf-dropdown-option").forEach((btn) => {
    const on = btn.dataset.value === slug;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
}

function pinEpisodeNav(ms = 4200) {
  const nav = $("#playerEpNav");
  if (!nav || nav.classList.contains("hidden")) return;
  nav.classList.add("is-pinned");
  clearTimeout(epNavPinTimer);
  epNavPinTimer = setTimeout(() => nav.classList.remove("is-pinned"), ms);
}

function updateEpisodeNavUi() {
  const nav = $("#playerEpNav");
  const prevBtn = $("#playerEpPrev");
  const nextBtn = $("#playerEpNext");
  const auto = $("#playerAutoNext");
  if (!nav || !prevBtn || !nextBtn) return;

  const eps = episodeOptions(activeMovie);
  const show = isSeries(activeMovie) && eps.length > 1;
  nav.classList.toggle("hidden", !show);
  if (!show) {
    nav.classList.remove("is-pinned");
    return;
  }

  const on = isAutoNextEnabled();
  if (auto) {
    auto.checked = on;
    auto.closest(".player-auto-next")?.classList.toggle("is-on", on);
  }
  prevBtn.disabled = !adjacentEpisode(-1);
  nextBtn.disabled = !adjacentEpisode(1);
  pinEpisodeNav();
}

function goToEpisode(slug, { auto = false } = {}) {
  const show = activeMovie;
  if (!show || !slug) return false;
  const ep = getEpisodeBySlug(show, slug);
  if (!ep) return false;

  const preferredUrl = currentServerUrl;
  const preferredServer = currentServerKey(show);

  activeEpisode = ep;
  autoNextArmed = false;
  $("#playerTitle").textContent = `${show.nama}${playerEpisodeSuffix(activeEpisode, show)}`;
  syncEpisodeDropdown(ep.slug);
  updateEpisodeNavUi();

  const players = roomPlayers(currentPlayers(show));
  if (!players.length) {
    clearEmbed();
    $("#playerHint").textContent = auto
      ? "Episode berikutnya tanpa server — pilih manual."
      : "Episode ini belum punya server.";
    recordWatchHistory(show);
    return false;
  }

  const pick = pickContinuityPlayer(players, preferredUrl, preferredServer);
  fillServerDropdown(rankPlayers(show, players), pick.url);
  autoStartServer(show, players, pick);
  if (auto) {
    $("#playerHint").textContent = `Auto next → ${episodeLabel(ep)}`;
  }
  recordWatchHistory(show);
  renderEpisodeList(show, ep.slug);
  return true;
}

function goAdjacentEpisode(delta, { auto = false } = {}) {
  if (room?.role === "viewer") return false;
  const next = adjacentEpisode(delta);
  if (!next) return false;
  return goToEpisode(next.slug, { auto });
}

function armAutoNext() {
  autoNextArmed = Boolean(
    isAutoNextEnabled() &&
      isSeries(activeMovie) &&
      episodeOptions(activeMovie).length > 1 &&
      adjacentEpisode(1)
  );
}

function tryAutoNextEpisode() {
  if (room?.role === "viewer") return;
  if (!autoNextArmed || !isAutoNextEnabled()) return;
  if ($("#player")?.classList.contains("hidden")) return;
  if (Date.now() < (tryAutoNextEpisode._lockUntil || 0)) return;
  autoNextArmed = false;
  tryAutoNextEpisode._lockUntil = Date.now() + 10000;
  goAdjacentEpisode(1, { auto: true });
}

function isWebunimeEndedMessage(data, origin = "") {
  if (!data) return false;
  if (typeof data === "string") {
    if (/webunime:ended/i.test(data)) return true;
    if (/\"event\"\s*:\s*\"onStateChange\"/.test(data) && /\"info\"\s*:\s*0\b/.test(data)) {
      return true;
    }
    if (
      /mega\.(nz|io)|file\.fm|gdriveplayer|krakenfiles|dood/i.test(origin) &&
      /ended|complete|finished/i.test(data)
    ) {
      return true;
    }
    return false;
  }
  if (typeof data !== "object") return false;
  const type = String(data.type || data.event || data.name || data.action || "").toLowerCase();
  const source = String(data.source || data.origin || "");
  if (source === "webunime" && (type === "ended" || type === "complete")) return true;
  if (type === "webunime:ended") return true;
  // YouTube IFrame API: info 0 = ended
  if (data.event === "onStateChange" && (data.info === 0 || data.info === "0")) return true;
  if (/^(ended|complete|finished|playbackended|videoended|onvideocomplete)$/.test(type)) {
    if (source === "webunime" || data.webunime === true) return true;
    if (/mega\.(nz|io)|file\.fm|gdriveplayer|krakenfiles|dood|blogger/i.test(origin)) {
      return true;
    }
  }
  return false;
}

function setupPlayerEpisodes(movie) {
  const wrap = $("#playerEpisodeDropdown");
  const eps = episodeOptions(movie);
  if (!isSeries(movie) || !eps.length) {
    wrap.classList.add("hidden");
    updateEpisodeNavUi();
    return;
  }

  const pick =
    eps.find((e) => e.slug === activeEpisode?.slug) ||
    [...eps].reverse().find((e) => e.players?.length) ||
    eps[eps.length - 1];
  activeEpisode = pick;

  populateNfDropdown(wrap, {
    valueId: "playerEpisodeValue",
    selectedValue: pick.slug,
    items: eps.map((ep) => ({
      value: ep.slug,
      label: playerEpisodeLabel(ep),
    })),
    onSelect: (slug) => goToEpisode(slug),
  });

  wrap.classList.remove("hidden");
  updateEpisodeNavUi();
}

async function openPlayer(movie) {
  movie = (await hydrateItem(movie)) || movie;
  activeMovie = movie;
  if (!isSeries(movie)) {
    activeEpisode = null;
  } else if (!activeEpisode) {
    activeEpisode =
      [...episodeOptions(movie)].reverse().find((e) => e.players?.length) ||
      episodeOptions(movie).at(-1) ||
      null;
  }
  closeModal();
  const player = $("#player");
  $("#playerTitle").textContent = `${movie.nama}${playerEpisodeSuffix(activeEpisode, movie)}`;
  $("#playerPoster").style.backgroundImage = cssUrl(imgSrc(movie.thumbnail));
  $("#playerInfoTitle").textContent = movie.judul || movie.nama || "";
  $("#playerInfoMeta").textContent = metaLine(movie).replace(/^.*?Cocok untukmu · /, movie.rating ? `★ ${movie.rating} · ` : "");
  $("#playerInfoDesc").textContent = parseSinopsisDetail(movie.sinopsis).story || shortSinopsis(movie.sinopsis);
  $("#playerPoster").classList.remove("hidden");
  $(".player-overlay", player).classList.remove("hidden");
  $("#playerProgress").classList.remove("hidden");
  $("#playerBar").style.width = "0%";
  player.classList.remove("hidden", "is-playing", "is-embed");
  $(".icon-play", player).classList.remove("hidden");
  $(".icon-pause", player).classList.add("hidden");
  document.body.style.overflow = "hidden";

  setupPlayerEpisodes(movie);
  const hasServers = setupServers(movie);
  if (!hasServers) {
    $("#playerHint").textContent = "Mode demo — preview poster cinematic";
  }
  updateEpisodeNavUi();
  stopHeroCarousel();
  recordWatchHistory(movie);
}

function closePlayer() {
  leaveRoom();
  const player = $("#player");
  player.classList.add("hidden");
  player.classList.remove("is-playing", "is-embed");
  currentServerUrl = null;
  autoNextArmed = false;
  autoServerReq += 1;
  autoServerQueue = [];
  clearTimeout(embedLoadTimer);
  clearTimeout(epNavPinTimer);
  clearEmbed();
  clearInterval(playerTimer);
  closeNfDropdowns();
  $("#playerEpNav")?.classList.add("hidden");
  $("#playerEpNav")?.classList.remove("is-pinned");
  document.body.style.overflow = $("#modal").classList.contains("hidden") ? "" : "hidden";
  startHeroCarousel();
}

function togglePlay() {
  // Film dengan server nyata sudah auto-play via iframe embed.
  if (currentServerUrl) return;

  const player = $("#player");
  const playing = player.classList.toggle("is-playing");
  $(".icon-play", player).classList.toggle("hidden", playing);
  $(".icon-pause", player).classList.toggle("hidden", !playing);
  $("#playerHint").textContent = playing
    ? `Memutar ${activeMovie?.nama ?? "film"}…`
    : "Dijeda — ketuk lagi untuk lanjut";
}

function clearSearchUi() {
  const input = $("#searchInput");
  const section = $("#searchResults");
  const rows = $("#koleksi");
  if (input) input.value = "";
  section?.classList.add("hidden");
  rows?.classList.remove("hidden");
}

function setActiveNavLink(hash) {
  const target = hash || "#hero";
  $$("#navMenu a").forEach((link) => {
    const href = link.getAttribute("href") || "";
    link.classList.toggle("is-active", href === target);
  });
  $$(".nav-group").forEach((group) => {
    const on = Boolean($(".nav-group-menu a.is-active", group));
    group.classList.toggle("is-active", on);
  });
}

function isMobileNav() {
  return window.matchMedia("(max-width: 720px)").matches;
}

function closeNavGroup(group) {
  if (!group) return;
  group.classList.remove("is-open");
  const btn = $(".nav-group-btn", group);
  btn?.setAttribute("aria-expanded", "false");
  btn?.blur();
}

function closeNavMenus() {
  $("#nav")?.classList.remove("is-menu-open");
  const toggle = $("#navToggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", "Buka menu");
  }
  $$(".nav-group").forEach((group) => closeNavGroup(group));
}

function scrollToNavTarget(hash) {
  const id = String(hash || "").replace(/^#/, "");
  if (!id || id === "beranda" || id === "hero") {
    window.scrollTo({ top: 0, behavior: "smooth" });
    setActiveNavLink("#hero");
    return true;
  }
  const el = document.getElementById(id);
  if (!el) return false;
  clearSearchUi();
  const nav = $("#nav");
  const navH = nav ? nav.getBoundingClientRect().height : 84;
  const top = window.scrollY + el.getBoundingClientRect().top - navH - 12;
  window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  setActiveNavLink(`#${id}`);
  return true;
}

function bindNav() {
  const nav = $("#nav");
  const toggle = $("#navToggle");
  const onScroll = () => nav.classList.toggle("is-solid", window.scrollY > 40);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Tinggi navbar nyata (di mobile bisa terlipat 2–3 baris) untuk offset konten.
  const syncNavHeight = () =>
    document.documentElement.style.setProperty("--nav-real", `${Math.round(nav.offsetHeight)}px`);
  syncNavHeight();
  if ("ResizeObserver" in window) new ResizeObserver(syncNavHeight).observe(nav);
  else window.addEventListener("resize", syncNavHeight);

  toggle?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = !nav.classList.contains("is-menu-open");
    if (!open) {
      closeNavMenus();
      return;
    }
    nav.classList.add("is-menu-open");
    toggle.setAttribute("aria-expanded", "true");
    toggle.setAttribute("aria-label", "Tutup menu");
  });

  $$(".nav-group-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const group = btn.closest(".nav-group");
      if (!group) return;
      if (!isMobileNav()) {
        closeNavGroup(group);
        return;
      }
      const willOpen = !group.classList.contains("is-open");
      $$(".nav-group").forEach((other) => {
        if (other === group) return;
        closeNavGroup(other);
      });
      group.classList.toggle("is-open", willOpen);
      btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });
  });

  $$(".nav-group").forEach((group) => {
    group.addEventListener("mouseleave", () => {
      if (!isMobileNav()) closeNavGroup(group);
    });
  });

  $$("#navMenu a").forEach((link) => {
    link.addEventListener("click", (e) => {
      const href = link.getAttribute("href") || "";
      if (!href.startsWith("#")) return;
      e.preventDefault();
      closeNavMenus();
      const search = $("#searchInput");
      if (search?.value) {
        search.value = "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }
      scrollToNavTarget(href);
      history.replaceState(null, "", href === "#hero" ? location.pathname : href);
    });
  });

  document.addEventListener("click", (e) => {
    if (!nav.contains(e.target)) closeNavMenus();
  });

  const sectionIds = [
    "film-terbaru",
    "top-film",
    "horor",
    "top-horor",
    "marvel",
    "series-latest",
    "series",
    "anime",
    "series-anime",
    "anime-movie",
  ];
  const sections = sectionIds
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  if (sections.length && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (!visible.length) {
          if (window.scrollY < 180) setActiveNavLink("#hero");
          return;
        }
        setActiveNavLink(`#${visible[0].target.id}`);
      },
      {
        rootMargin: "-20% 0px -55% 0px",
        threshold: [0.15, 0.35, 0.55],
      }
    );
    sections.forEach((section) => observer.observe(section));
  }

  if (location.hash) {
    requestAnimationFrame(() => scrollToNavTarget(location.hash));
  }
}

function syncRowArrows(track) {
  if (!track) return;
  const wrap = track.closest(".row-track-wrap");
  if (!wrap) return;
  const prev = wrap.querySelector(".row-arrow.prev");
  const next = wrap.querySelector(".row-arrow.next");
  const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
  const canScroll = maxScroll > 12;
  const atStart = track.scrollLeft <= 12;
  const atEnd = track.scrollLeft >= maxScroll - 12;
  const more = Boolean(rowState[track.id] && !rowState[track.id].done);

  if (prev) prev.classList.toggle("is-hidden", !canScroll || atStart);
  if (next) next.classList.toggle("is-hidden", (!canScroll && !more) || (atEnd && !more));
}

async function loadMoreTrack(trackId) {
  const cfg = ROW_CONFIG[trackId];
  const state = rowState[trackId];
  if (!cfg || !state || state.loading || state.done) return false;
  const list = listForKey(cfg.listKey);
  if (!list) return false;
  state.loading = true;
  try {
    const nextPage = state.page + 1;
    const before = list.length;
    const data = await loadCollectionPage(cfg.collection, list, {
      page: nextPage,
      genre: cfg.genre || "",
      sort: cfg.sort || "",
    });
    const added = list.slice(before);
    state.page = nextPage;
    state.total = data.total;
    if (!data.items.length || list.length >= data.total) state.done = true;
    if (added.length) fillTrack(trackId, added, { append: true, startIndex: before });
    return added.length > 0;
  } catch (err) {
    console.warn(`[catalog] load more ${trackId}`, err);
    return false;
  } finally {
    state.loading = false;
    syncRowArrows(document.getElementById(trackId));
  }
}

function bindRows() {
  $$(".row-track").forEach((track) => {
    const updateArrows = () => syncRowArrows(track);
    track.addEventListener(
      "scroll",
      () => {
        updateArrows();
        const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
        // Hanya prefetch jika baris memang overflow dan user sudah geser ke ujung.
        if (maxScroll > 12 && track.scrollLeft >= maxScroll - 80) {
          loadMoreTrack(track.id);
        }
      },
      { passive: true }
    );

    updateArrows();
    requestAnimationFrame(updateArrows);
    setTimeout(updateArrows, 100);
    setTimeout(updateArrows, 500);
  });

  $$(".row-arrow").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const track = document.getElementById(btn.dataset.row);
      if (!track) return;
      if (btn.classList.contains("next")) {
        const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
        if (track.scrollLeft >= maxScroll - 12 || maxScroll <= 12) {
          await loadMoreTrack(track.id);
        }
      }
      const delta =
        Math.max(240, Math.round(track.clientWidth * 0.85)) *
        (btn.classList.contains("next") ? 1 : -1);
      track.scrollBy({ left: delta, behavior: "smooth" });
      requestAnimationFrame(() => syncRowArrows(track));
      setTimeout(() => syncRowArrows(track), 400);
    });
  });

  window.addEventListener(
    "resize",
    () => $$(".row-track").forEach((track) => syncRowArrows(track)),
    { passive: true }
  );
}

function bindSearch() {
  const input = $("#searchInput");
  const section = $("#searchResults");
  const grid = $("#searchGrid");
  const rows = $("#koleksi");
  let timer = 0;
  let seq = 0;

  const meta = $("#searchMeta");

  const showResults = (q, hits, failed = false) => {
    grid.replaceChildren(...hits.map((m, i) => createPoster(m, i)));
    if (meta) {
      meta.textContent = failed
        ? "Pencarian gagal. Coba lagi sebentar."
        : hits.length
          ? `${hits.length} judul untuk “${q}”`
          : `Tidak ada judul yang cocok dengan “${q}”.`;
    }
    section.classList.toggle("is-empty", !hits.length);
    section.classList.remove("hidden");
    rows.classList.add("hidden");
    if (!document.body.classList.contains("is-searching")) {
      document.body.classList.add("is-searching");
      stopHeroCarousel();
      window.scrollTo({ top: 0 });
    }
  };

  const clearResults = () => {
    section.classList.add("hidden");
    rows.classList.remove("hidden");
    if (document.body.classList.contains("is-searching")) {
      document.body.classList.remove("is-searching");
      startHeroCarousel();
    }
  };

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(timer);
    if (!q) {
      seq += 1;
      clearResults();
      return;
    }
    timer = setTimeout(async () => {
      const n = ++seq;
      try {
        const res = await fetch(`/api/v1/search?q=${encodeURIComponent(q)}&limit=40`, {
          credentials: "include",
        });
        if (n !== seq) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const hits = Array.isArray(data?.items) ? data.items : [];
        for (const item of hits) {
          rememberItems(item.catalog || resolveCollection(item), [item]);
        }
        if (n !== seq) return;
        showResults(q, hits);
      } catch {
        if (n !== seq) return;
        showResults(q, [], true);
      }
    }, 250);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

function bindActions() {
  $("#heroPlay").addEventListener("click", () => heroMovie && openPlayer(heroMovie));
  $("#heroInfo").addEventListener("click", () => heroMovie && openModal(heroMovie));
  $("#heroPosterWrap")?.addEventListener("click", () => heroMovie && openModal(heroMovie));
  $("#modalPlay").addEventListener("click", () => {
    if (!activeMovie) return;
    if (isSeries(activeMovie)) {
      const slug = $("#modalEpisodeSelect")?.value;
      activeEpisode = getEpisodeBySlug(activeMovie, slug) || activeEpisode;
    }
    openPlayer(activeMovie);
  });
  $("#modalFav")?.addEventListener("click", async () => {
    if (!currentUser || !activeMovie?.slug) return;
    const collection = resolveCollection(activeMovie);
    const slug = activeMovie.slug;
    const btn = $("#modalFav");
    if (btn) btn.disabled = true;
    try {
      if (modalIsFavorite) {
        const { res } = await libraryFetch(
          `/favorites/${encodeURIComponent(collection)}/${encodeURIComponent(slug)}`,
          { method: "DELETE" }
        );
        if (res.ok) setFavButtonState(false);
      } else {
        const { res } = await libraryFetch("/favorites", {
          method: "POST",
          body: JSON.stringify({
            collection,
            slug,
            title: activeMovie.nama || activeMovie.judul || slug,
            thumbnail: activeMovie.thumbnail || null,
          }),
        });
        if (res.ok) setFavButtonState(true);
      }
      await loadUserLibrary();
      renderLibraryRows();
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $("#modalEpisodeSelect")?.addEventListener("change", (e) => {
    if (!activeMovie) return;
    activeEpisode = getEpisodeBySlug(activeMovie, e.target.value);
    syncEpisodeListActive(e.target.value);
  });
  $("#modalEpisodeList")?.addEventListener("click", (e) => {
    const tile = e.target.closest(".episode-tile");
    if (tile && activeMovie) {
      const select = $("#modalEpisodeSelect");
      if (select) {
        select.value = tile.dataset.slug || "";
        select.dispatchEvent(new Event("change"));
      }
      openPlayer(activeMovie);
      return;
    }
    const row = e.target.closest(".episode-row");
    if (!row || !activeMovie) return;
    const select = $("#modalEpisodeSelect");
    if (!select) return;
    select.value = row.dataset.slug || "";
    select.dispatchEvent(new Event("change"));
    if (e.target.closest(".episode-row-play")) {
      openPlayer(activeMovie);
    }
  });
  bindEpisodeTools();
  $("#playerBack").addEventListener("click", requestClosePlayer);
  $("#playerToggle").addEventListener("click", togglePlay);
  $("#playerEpPrev")?.addEventListener("click", () => {
    pinEpisodeNav();
    goAdjacentEpisode(-1);
  });
  $("#playerEpNext")?.addEventListener("click", () => {
    pinEpisodeNav();
    goAdjacentEpisode(1);
  });
  $("#playerAutoNext")?.addEventListener("change", (e) => {
    const on = Boolean(e.target.checked);
    setAutoNextEnabled(on);
    e.target.closest(".player-auto-next")?.classList.toggle("is-on", on);
    pinEpisodeNav();
    if (on) armAutoNext();
    else autoNextArmed = false;
  });
  $("#playerEpNav")?.addEventListener("pointerenter", () => pinEpisodeNav(8000));
  $(".player-stage")?.addEventListener("mousemove", () => {
    if (!$("#playerEpNav")?.classList.contains("hidden")) pinEpisodeNav(2500);
  });
  window.addEventListener("message", (e) => {
    if ($("#player")?.classList.contains("hidden")) return;
    if (!isWebunimeEndedMessage(e.data, e.origin || "")) return;
    tryAutoNextEpisode();
  });
  document.addEventListener("keydown", (e) => {
    if ($("#player")?.classList.contains("hidden")) return;
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (e.key === "n" || e.key === "N") {
      e.preventDefault();
      goAdjacentEpisode(1);
    } else if (e.key === "p" || e.key === "P") {
      e.preventDefault();
      goAdjacentEpisode(-1);
    }
  });

  bindNfDropdown($("#playerEpisodeDropdown"));
  bindNfDropdown($("#playerServerDropdown"));
  document.addEventListener("click", () => closeNfDropdowns());

  $$("[data-close]").forEach((el) => el.addEventListener("click", closeModal));

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("#usersModal")?.classList.contains("hidden")) {
      if (isUsersConfirmOpen()) closeUsersConfirm(false);
      else if (isUsersSheetOpen()) closeUsersSheet();
      else closeUsersModal();
      return;
    }
    if (!$("#authModal")?.classList.contains("hidden")) {
      closeAuthModal();
      return;
    }
    if ($$(".nf-dropdown.is-open").length) {
      closeNfDropdowns();
      return;
    }
    if ($("#nav")?.classList.contains("is-menu-open")) {
      closeNavMenus();
      return;
    }
    if (!$("#roomsModal")?.classList.contains("hidden")) closeRoomsModal();
    else if (!$("#player").classList.contains("hidden")) requestClosePlayer();
    else closeModal();
  });
}

let currentUser = null;
let appBooted = false;
let authBindingsReady = false;
/** Tindakan yang tertunda sampai login berhasil. */
let afterAuth = null;

async function authFetch(path, options = {}) {
  const res = await fetch(`/api/auth${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { res, data };
}

function setAuthError(msg) {
  const el = $("#authError");
  const ok = $("#authSuccess");
  ok?.classList.add("hidden");
  if (ok) ok.textContent = "";
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function setAuthSuccess(msg) {
  const el = $("#authSuccess");
  const err = $("#authError");
  err?.classList.add("hidden");
  if (err) err.textContent = "";
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function canInviteUsers() {
  return Boolean(currentUser?.isAdmin || currentUser?.canInvite);
}

function setUsersError(msg) {
  const el = $("#usersError");
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function setUsersSuccess(msg) {
  const el = $("#usersSuccess");
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function setUsersSheetError(msg) {
  const el = $("#usersSheetError");
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function resetUsersForm() {
  const form = $("#usersForm");
  if (!form) return;
  form.reset();
  form.elements.id.value = "";
  const userInput = form.elements.username;
  if (userInput) userInput.disabled = false;
  const pass = form.elements.password;
  if (pass) pass.required = true;
  const label = $("#usersPasswordLabel");
  if (label) label.textContent = "Password (min. 10, huruf + angka)";
  const submitLabel = $("#usersSubmit .auth-submit-label");
  if (submitLabel) submitLabel.textContent = "Simpan";
  const title = $("#usersSheetTitle");
  if (title) title.textContent = "Tambah pengguna";
  setAuthFormLoading(form, false, "Simpan");
  setUsersSheetError("");
}

function fillUsersForm(user) {
  const form = $("#usersForm");
  if (!form || !user) return;
  form.elements.id.value = String(user.id || "");
  form.elements.displayName.value = user.displayName || "";
  form.elements.username.value = user.username || "";
  form.elements.username.disabled = true;
  form.elements.email.value = user.email || "";
  form.elements.password.value = "";
  form.elements.password.required = false;
  const label = $("#usersPasswordLabel");
  if (label) label.textContent = "Password baru (kosongkan jika tidak diubah)";
  const submitLabel = $("#usersSubmit .auth-submit-label");
  if (submitLabel) submitLabel.textContent = "Simpan perubahan";
  const title = $("#usersSheetTitle");
  if (title) title.textContent = "Ubah pengguna";
}

function isUsersSheetOpen() {
  return Boolean($("#usersSheet") && !$("#usersSheet").classList.contains("hidden"));
}

function openUsersSheet() {
  $("#usersSheet")?.classList.remove("hidden");
  requestAnimationFrame(() => {
    $("#usersForm")?.elements.displayName?.focus();
  });
}

function closeUsersSheet() {
  $("#usersSheet")?.classList.add("hidden");
  resetUsersForm();
  setUsersSheetError("");
}

let usersConfirmResolver = null;
const USERS_REFRESH_MS = 15000;
let usersRefreshTimer = null;

function isUsersConfirmOpen() {
  return Boolean($("#usersConfirm") && !$("#usersConfirm").classList.contains("hidden"));
}

function closeUsersConfirm(result = false) {
  $("#usersConfirm")?.classList.add("hidden");
  const resolve = usersConfirmResolver;
  usersConfirmResolver = null;
  if (resolve) resolve(Boolean(result));
}

function askUsersConfirm({ title, body, confirmLabel, tone = "play" }) {
  closeUsersConfirm(false);
  const dialog = $("#usersConfirm");
  const ok = $("#usersConfirmOk");
  if (!dialog || !ok) return Promise.resolve(false);
  $("#usersConfirmTitle").textContent = title || "Konfirmasi";
  $("#usersConfirmBody").textContent = body || "";
  ok.textContent = confirmLabel || "Lanjut";
  ok.classList.toggle("is-danger", tone === "danger");
  ok.classList.toggle("is-off", tone === "off");
  dialog.classList.remove("hidden");
  requestAnimationFrame(() => ok.focus());
  return new Promise((resolve) => {
    usersConfirmResolver = resolve;
  });
}

function formatUserDate(value) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return String(value);
  }
}

function formatUserDateTime(value) {
  try {
    return new Date(value).toLocaleString("id-ID", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(value);
  }
}

function renderUsersTable(users) {
  const body = $("#usersTableBody");
  if (!body) return;
  if (!users.length) {
    body.replaceChildren();
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="6">Belum ada pengguna.</td>`;
    body.append(tr);
    return;
  }
  body.replaceChildren(
    ...users.map((user) => {
      const tr = document.createElement("tr");
      tr.dataset.id = String(user.id);
      tr.dataset.username = user.username || "";
      tr.dataset.email = user.email || "";
      tr.dataset.displayName = user.displayName || "";
      const locked = Boolean(user.isAdmin);
      const active = user.isActive !== false;
      tr.dataset.locked = locked ? "1" : "";
      tr.dataset.active = active ? "1" : "0";
      if (!active) tr.classList.add("is-inactive");
      tr.innerHTML = `
        <td>
          <span class="users-name"></span>
          <span class="users-handle"></span>
        </td>
        <td></td>
        <td><span class="users-status"></span><span class="users-watching"></span></td>
        <td></td>
        <td></td>
        <td class="users-col-actions"><div class="users-row-actions"></div></td>
      `;
      $(".users-name", tr).textContent = user.displayName || user.username;
      if (locked) {
        const badge = document.createElement("span");
        badge.className = "users-badge";
        badge.textContent = "Admin";
        $(".users-name", tr).append(badge);
      }
      if (!active) {
        const off = document.createElement("span");
        off.className = "users-badge is-off";
        off.textContent = "Nonaktif";
        $(".users-name", tr).append(off);
      }
      $(".users-handle", tr).textContent = `@${user.username} · ${formatUserDate(user.createdAt)}`;
      tr.children[1].textContent = user.email || "";
      const status = $(".users-status", tr);
      status.classList.toggle("is-online", Boolean(user.online));
      status.textContent = user.online
        ? "Online"
        : user.lastSeenAt
          ? `Terakhir ${formatUserDateTime(user.lastSeenAt)}`
          : "Belum aktif";
      if (user.watching) {
        const role = user.watching.role === "host" ? "Host" : "Nonton";
        $(".users-watching", tr).textContent = `${role}: ${user.watching.title}`;
      }
      tr.children[3].textContent = user.lastLoginAt ? formatUserDateTime(user.lastLoginAt) : "—";
      tr.children[4].textContent = String(user.activeSessions ?? 0);
      const actions = $(".users-row-actions", tr);
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "btn-user";
      edit.dataset.userAction = "edit";
      edit.textContent = "Ubah";
      actions.append(edit);
      if (!locked) {
        const kick = document.createElement("button");
        kick.type = "button";
        kick.className = "btn-user";
        kick.dataset.userAction = "force-logout";
        kick.textContent = "Keluarkan";
        kick.disabled = !user.activeSessions;
        actions.append(kick);
      }
      if (locked) {
        const toggleSlot = document.createElement("span");
        toggleSlot.className = "btn-user btn-user-slot";
        toggleSlot.setAttribute("aria-hidden", "true");
        toggleSlot.textContent = "Nonaktifkan";
        const delSlot = document.createElement("span");
        delSlot.className = "btn-user btn-user-slot";
        delSlot.setAttribute("aria-hidden", "true");
        delSlot.textContent = "Hapus";
        actions.append(toggleSlot, delSlot);
      } else {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = active ? "btn-user is-off" : "btn-user";
        toggle.dataset.userAction = "toggle-active";
        toggle.textContent = active ? "Nonaktifkan" : "Aktifkan";
        const del = document.createElement("button");
        del.type = "button";
        del.className = "btn-user is-danger";
        del.dataset.userAction = "delete";
        del.textContent = "Hapus";
        actions.append(toggle, del);
      }
      return tr;
    })
  );
}

async function loadAdminUsers() {
  if (!canInviteUsers()) return;
  const { res, data } = await authFetch("/users");
  if (!res.ok) {
    setUsersError(data?.error || "Gagal memuat pengguna.");
    return;
  }
  const users = Array.isArray(data?.users) ? data.users : [];
  renderUsersTable(users);
  const dashboard = data?.dashboardOnline ? " (termasuk akun dasbor)" : "";
  $("#usersSummary").textContent =
    `${data?.online ?? 0} sedang login${dashboard} · ${users.length} akun terdaftar`;
}

async function openUsersModal() {
  if (!canInviteUsers()) return;
  closeAuthModal();
  closeUsersSheet();
  setUsersError("");
  setUsersSuccess("");
  $("#usersModal")?.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  clearInterval(usersRefreshTimer);
  usersRefreshTimer = setInterval(() => {
    loadAdminUsers().catch((err) => console.error(err));
  }, USERS_REFRESH_MS);
  try {
    await loadAdminUsers();
  } catch (err) {
    console.error(err);
    setUsersError("Gagal memuat pengguna.");
  }
}

function closeUsersModal() {
  const modal = $("#usersModal");
  if (!modal || modal.classList.contains("hidden")) return;
  clearInterval(usersRefreshTimer);
  modal.classList.add("hidden");
  closeUsersConfirm(false);
  closeUsersSheet();
  setUsersError("");
  setUsersSuccess("");
  if (
    $("#authModal")?.classList.contains("hidden") &&
    $("#modal")?.classList.contains("hidden") &&
    $("#player")?.classList.contains("hidden")
  ) {
    document.body.style.overflow = "";
  }
}

function syncAuthGateChrome() {
  const modal = $("#authModal");
  const closeBtn = $("#authCloseBtn");
  const lead = $("#authLead");
  const checking = document.body.classList.contains("is-auth-checking");
  const locked = !currentUser && !checking;

  document.body.classList.toggle("is-auth-locked", locked);
  modal?.classList.toggle("is-gate", locked && !modal.classList.contains("hidden"));
  closeBtn?.classList.toggle("hidden", locked || checking);
  if (lead && locked) {
    lead.classList.remove("hidden");
    lead.textContent = "Login untuk mulai menonton";
  }
}

function endAuthBoot() {
  document.body.classList.remove("is-auth-checking");
  const boot = $("#authBoot");
  if (boot) {
    boot.setAttribute("aria-busy", "false");
    boot.classList.remove("is-visible");
    boot.classList.add("hidden");
  }
}

function showAuthBoot(message = "Memuat…") {
  const boot = $("#authBoot");
  const msg = $("#authBootMsg");
  if (msg) msg.textContent = message;
  if (boot) {
    boot.classList.remove("hidden");
    boot.classList.add("is-visible");
    boot.setAttribute("aria-busy", "true");
  }
  document.body.classList.add("is-auth-checking");
}

function setAuthFormLoading(form, loading, labelWhenIdle) {
  if (!form) return;
  const btn = form.querySelector(".auth-submit");
  const label = btn?.querySelector(".auth-submit-label");
  const spin = btn?.querySelector(".auth-submit-spinner");
  form.classList.toggle("is-loading", loading);
  btn?.classList.toggle("is-loading", loading);
  if (btn) btn.disabled = Boolean(loading);
  spin?.classList.toggle("hidden", !loading);
  if (label && loading) label.textContent = "Memuat…";
  if (label && !loading && labelWhenIdle) label.textContent = labelWhenIdle;
}

function resetAuthForms() {
  const login = $("#authLoginForm");
  login?.reset();
  setAuthFormLoading(login, false, "Login");
  const register = $("#authRegisterForm");
  register?.reset();
  setAuthFormLoading(register, false, "Daftar");
  resetUsersForm();
}

function enterAuthGate(mode = "login") {
  closePlayer();
  closeModal();
  endAuthBoot();
  resetAuthForms();
  showAuthPane(mode);
  const modal = $("#authModal");
  modal.classList.remove("hidden");
  modal.classList.add("is-gate");
  document.body.classList.add("is-auth-locked");
  document.body.style.overflow = "hidden";
  $("#authCloseBtn")?.classList.add("hidden");
  syncAuthGateChrome();
}

function leaveAuthGate() {
  endAuthBoot();
  document.body.classList.remove("is-auth-locked");
  $("#authModal").classList.remove("is-gate");
  $("#authCloseBtn")?.classList.remove("hidden");
}

function renderAuthChrome() {
  const openBtn = $("#authOpenBtn");
  const usersBtn = $("#authUsersBtn");
  const chip = $("#authChip");
  const name = $("#authChipName");
  const avatar = $("#authAvatar");
  const tabLogin = $("#authTabLogin");
  const tabProfile = $("#authTabProfile");

  if (currentUser) {
    openBtn.classList.add("hidden");
    chip.classList.remove("hidden");
    name.textContent = currentUser.displayName || currentUser.username;
    avatar.textContent = (currentUser.displayName || currentUser.username || "?").slice(0, 1).toUpperCase();
    tabLogin?.classList.add("hidden");
    $("#authTabRegister")?.classList.add("hidden");
    tabProfile.classList.remove("hidden");
    usersBtn?.classList.toggle("hidden", !canInviteUsers());
  } else {
    openBtn.classList.remove("hidden");
    chip.classList.add("hidden");
    usersBtn?.classList.add("hidden");
    tabLogin?.classList.remove("hidden");
    $("#authTabRegister")?.classList.remove("hidden");
    tabProfile.classList.add("hidden");
    closeUsersModal();
  }
  syncAuthGateChrome();
}

function showAuthPane(mode) {
  const nextMode = mode === "register" && currentUser ? "profile" : mode;

  const login = $("#authLoginForm");
  const register = $("#authRegisterForm");
  const profile = $("#authProfileForm");
  const title = $("#authModalTitle");
  const lead = $("#authLead");
  const tabs = {
    login: $("#authTabLogin"),
    register: $("#authTabRegister"),
    profile: $("#authTabProfile"),
  };

  login.classList.toggle("hidden", nextMode !== "login");
  register.classList.toggle("hidden", nextMode !== "register");
  profile.classList.toggle("hidden", nextMode !== "profile");

  Object.entries(tabs).forEach(([key, el]) => {
    if (!el) return;
    const visible =
      ((key === "login" || key === "register") && !currentUser) ||
      (key === "profile" && Boolean(currentUser));
    el.classList.toggle("hidden", !visible);
    el.classList.toggle("is-active", key === nextMode);
    el.setAttribute("aria-selected", key === nextMode ? "true" : "false");
  });

  if (nextMode === "login") title.textContent = "Login ke WEBUNIME";
  else if (nextMode === "register") title.textContent = "Daftar akun WEBUNIME";
  else title.textContent = "Profil saya";

  if (lead) {
    if (!currentUser) {
      lead.classList.remove("hidden");
      lead.textContent = "Login untuk mulai menonton";
    } else if (nextMode === "profile") {
      lead.classList.remove("hidden");
      lead.textContent = "Kelola profil akun Anda";
    } else {
      lead.classList.add("hidden");
    }
  }

  if (nextMode === "profile" && currentUser) {
    $("#authProfileMeta").textContent = `@${currentUser.username} · ${currentUser.email}`;
    const input = $("#authProfileForm")?.querySelector('[name="displayName"]');
    if (input) input.value = currentUser.displayName || "";
  }
  setAuthError("");
  setAuthSuccess("");
}

function openAuthModal(mode = currentUser ? "profile" : "login") {
  if (!currentUser) {
    enterAuthGate(mode === "profile" ? "login" : mode);
    return;
  }
  showAuthPane(mode);
  $("#authModal").classList.remove("hidden");
  $("#authModal").classList.remove("is-gate");
  $("#authCloseBtn")?.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeAuthModal() {
  if (!currentUser) return;
  $("#authModal").classList.add("hidden");
  $("#authModal").classList.remove("is-gate");
  setAuthError("");
  if ($("#modal").classList.contains("hidden") && $("#player").classList.contains("hidden")) {
    document.body.style.overflow = "";
  }
}

const HEARTBEAT_MS = 30000;
const ONLINE_TOAST_MS = 6000;
let heartbeatTimer = null;
let onlineToastTimer = null;

async function sendHeartbeat() {
  const { res, data } = await authFetch("/heartbeat", { method: "POST", body: "{}" });
  if (res.status === 401 && currentUser) {
    // Sesi diakhiri admin atau kedaluwarsa.
    stopPresence();
    currentUser = null;
    renderAuthChrome();
    return null;
  }
  if (!res.ok) return null;
  const chip = $("#onlineChip");
  chip.textContent = `${data.online} login`;
  chip.classList.remove("hidden");
  return data.online;
}

function startPresence() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    sendHeartbeat().catch((err) => console.error(err));
  }, HEARTBEAT_MS);
  return sendHeartbeat();
}

function stopPresence() {
  clearInterval(heartbeatTimer);
  $("#onlineChip")?.classList.add("hidden");
}

function showOnlineToast(online) {
  const toast = $("#onlineToast");
  toast.textContent = `Login berhasil · ${online} user sedang login`;
  toast.classList.remove("hidden");
  clearTimeout(onlineToastTimer);
  onlineToastTimer = setTimeout(() => toast.classList.add("hidden"), ONLINE_TOAST_MS);
}

async function refreshAuthSession() {
  try {
    const { res, data } = await authFetch("/me");
    currentUser = res.ok ? data?.user || null : null;
  } catch {
    currentUser = null;
  }
  renderAuthChrome();
}

async function bootApp() {
  if (appBooted) {
    await loadUserLibrary();
    renderLibraryRows();
    leaveAuthGate();
    closeAuthModal();
    return;
  }
  await loadHomeCatalog();
  await initHeroCarousel();
    bindNav();
    bindRows();
    bindSearch();
    bindActions();
  await loadUserLibrary();
  renderRows();
  appBooted = true;
  leaveAuthGate();
  closeAuthModal();
}

async function onAuthSuccess(user, bootMessage = "Menyiapkan beranda…") {
  currentUser = user;
  renderAuthChrome();
  showAuthBoot(bootMessage);
  $("#authModal")?.classList.add("hidden");
  try {
    await bootApp();
    const online = await startPresence().catch(() => null);
    if (online != null) showOnlineToast(online);
    const next = afterAuth;
    afterAuth = null;
    next?.();
  } catch (err) {
    console.error(err);
    setAuthError("Login berhasil, tetapi katalog gagal dimuat. Muat ulang halaman.");
    enterAuthGate("login");
  }
}

function bindAuth() {
  if (authBindingsReady) return;
  authBindingsReady = true;

  $("#authOpenBtn")?.addEventListener("click", () => openAuthModal("login"));
  $("#authAccountBtn")?.addEventListener("click", () => openAuthModal("profile"));
  $$("[data-auth-close]").forEach((el) =>
    el.addEventListener("click", () => {
      if (!currentUser) return;
      closeAuthModal();
    })
  );
  $("#authTabLogin")?.addEventListener("click", () => showAuthPane("login"));
  $("#authTabRegister")?.addEventListener("click", () => showAuthPane("register"));
  $("#authTabProfile")?.addEventListener("click", () => {
    if (currentUser) showAuthPane("profile");
  });
  $("#authUsersBtn")?.addEventListener("click", () => {
    if (!canInviteUsers()) return;
    openUsersModal();
  });
  $$("[data-users-close]").forEach((el) =>
    el.addEventListener("click", () => {
      if (el.classList.contains("auth-modal-backdrop") && isUsersConfirmOpen()) {
        closeUsersConfirm(false);
        return;
      }
      if (el.classList.contains("auth-modal-backdrop") && isUsersSheetOpen()) {
        closeUsersSheet();
        return;
      }
      closeUsersModal();
    })
  );
  $("#usersAddBtn")?.addEventListener("click", () => {
    setUsersError("");
    setUsersSuccess("");
    resetUsersForm();
    openUsersSheet();
  });
  $$("[data-users-sheet-close]").forEach((el) =>
    el.addEventListener("click", () => closeUsersSheet())
  );
  $$("[data-users-confirm-close]").forEach((el) =>
    el.addEventListener("click", () => closeUsersConfirm(false))
  );
  $("#usersConfirmOk")?.addEventListener("click", () => closeUsersConfirm(true));

  $("#authLoginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    setAuthError("");
    setAuthSuccess("");
    setAuthFormLoading(form, true, "Login");
    try {
      const fd = new FormData(form);
      const { res, data } = await authFetch("/login", {
        method: "POST",
        body: JSON.stringify({
          login: String(fd.get("login") || ""),
          password: String(fd.get("password") || ""),
        }),
      });
      if (!res.ok) {
        setAuthError(data?.error || "Gagal login.");
        return;
      }
      await onAuthSuccess(data.user, "Login berhasil, memuat katalog…");
    } catch (err) {
      console.error(err);
      setAuthError("Gagal login. Coba lagi.");
    } finally {
      setAuthFormLoading(form, false, "Login");
    }
  });

  $("#usersForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    setUsersSheetError("");
    setUsersSuccess("");
    if (!canInviteUsers()) {
      setUsersSheetError("Khusus admin.");
      return;
    }
    const fd = new FormData(form);
    const editingId = String(fd.get("id") || "").trim();
    const payload = {
      displayName: String(fd.get("displayName") || ""),
      username: String(fd.get("username") || "").toLowerCase(),
      email: String(fd.get("email") || "").toLowerCase(),
      password: String(fd.get("password") || ""),
    };
    const idleLabel = editingId ? "Simpan perubahan" : "Simpan";
    setAuthFormLoading(form, true, idleLabel);
    try {
      const { res, data } = editingId
        ? await authFetch(`/users/${encodeURIComponent(editingId)}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          })
        : await authFetch("/users", {
            method: "POST",
            body: JSON.stringify(payload),
          });
      if (!res.ok) {
        setUsersSheetError(data?.error || "Gagal menyimpan pengguna.");
        return;
      }
      closeUsersSheet();
      setUsersSuccess(
        editingId ? "Perubahan pengguna disimpan." : `Akun @${payload.username} berhasil dibuat.`
      );
      await loadAdminUsers();
    } catch (err) {
      console.error(err);
      setUsersSheetError("Gagal menyimpan pengguna.");
    } finally {
      const idle = String(form.elements.id.value || "") ? "Simpan perubahan" : "Simpan";
      setAuthFormLoading(form, false, idle);
    }
  });

  $("#usersTableBody")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-user-action]");
    if (!btn) return;
    const row = btn.closest("tr");
    const id = row?.dataset.id;
    if (!id || !canInviteUsers()) return;
    const action = btn.dataset.userAction;
    if (action === "delete" && row.dataset.locked === "1") return;
    if (action === "edit") {
      fillUsersForm({
        id,
        displayName: row.dataset.displayName || "",
        username: row.dataset.username || "",
        email: row.dataset.email || "",
      });
      setUsersError("");
      setUsersSuccess("");
      openUsersSheet();
      return;
    }
    if (action === "delete") {
      const handle = row.dataset.username || "";
      const ok = await askUsersConfirm({
        title: "Hapus pengguna",
        body: `Hapus akun @${handle}? Sesi login pengguna itu juga berakhir.`,
        confirmLabel: "Hapus",
        tone: "danger",
      });
      if (!ok) return;
      setUsersError("");
      setUsersSuccess("");
      try {
        const { res, data } = await authFetch(`/users/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          setUsersError(data?.error || "Gagal menghapus pengguna.");
          return;
        }
        closeUsersSheet();
        setUsersSuccess(`Akun @${handle} dihapus.`);
        await loadAdminUsers();
      } catch (err) {
        console.error(err);
        setUsersError("Gagal menghapus pengguna.");
      }
      return;
    }
    if (action === "force-logout") {
      const handle = row.dataset.username || "";
      const ok = await askUsersConfirm({
        title: "Keluarkan pengguna",
        body: `Akhiri semua sesi login @${handle}? Pengguna itu bisa login lagi.`,
        confirmLabel: "Keluarkan",
        tone: "off",
      });
      if (!ok) return;
      setUsersError("");
      setUsersSuccess("");
      try {
        const { res, data } = await authFetch(`/users/${encodeURIComponent(id)}/logout`, {
          method: "POST",
          body: "{}",
        });
        if (!res.ok) {
          setUsersError(data?.error || "Gagal mengeluarkan pengguna.");
          return;
        }
        setUsersSuccess(`Akun @${handle} dikeluarkan.`);
        await loadAdminUsers();
      } catch (err) {
        console.error(err);
        setUsersError("Gagal mengeluarkan pengguna.");
      }
      return;
    }
    if (action === "toggle-active") {
      if (row.dataset.locked === "1") return;
      const handle = row.dataset.username || "";
      const nextActive = row.dataset.active !== "1";
      const ok = await askUsersConfirm(
        nextActive
          ? {
              title: "Aktifkan pengguna",
              body: `Aktifkan akun @${handle}? Pengguna itu bisa login lagi.`,
              confirmLabel: "Aktifkan",
              tone: "play",
            }
          : {
              title: "Nonaktifkan pengguna",
              body: `Nonaktifkan akun @${handle}? Pengguna itu tidak bisa login sampai diaktifkan lagi.`,
              confirmLabel: "Nonaktifkan",
              tone: "off",
            }
      );
      if (!ok) return;
      setUsersError("");
      setUsersSuccess("");
      try {
        const { res, data } = await authFetch(`/users/${encodeURIComponent(id)}/active`, {
          method: "PATCH",
          body: JSON.stringify({ isActive: nextActive }),
        });
        if (!res.ok) {
          setUsersError(data?.error || "Gagal mengubah status pengguna.");
          return;
        }
        setUsersSuccess(nextActive ? `Akun @${handle} diaktifkan.` : `Akun @${handle} dinonaktifkan.`);
        await loadAdminUsers();
      } catch (err) {
        console.error(err);
        setUsersError("Gagal mengubah status pengguna.");
      }
    }
  });

  $("#authRegisterForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    setAuthError("");
    setAuthSuccess("");
    setAuthFormLoading(form, true, "Daftar");
    try {
      const fd = new FormData(form);
      const { res, data } = await authFetch("/register", {
        method: "POST",
        body: JSON.stringify({
          displayName: String(fd.get("displayName") || ""),
          username: String(fd.get("username") || ""),
          email: String(fd.get("email") || ""),
          password: String(fd.get("password") || ""),
        }),
      });
      if (!res.ok) {
        setAuthError(data?.error || "Gagal mendaftar.");
        return;
      }
      await onAuthSuccess(data.user, "Akun dibuat, memuat katalog…");
    } catch (err) {
      console.error(err);
      setAuthError("Gagal mendaftar. Coba lagi.");
    } finally {
      setAuthFormLoading(form, false, "Daftar");
    }
  });

  $("#authProfileForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { res, data } = await authFetch("/profile", {
      method: "PATCH",
      body: JSON.stringify({ displayName: String(fd.get("displayName") || "") }),
    });
    if (!res.ok) {
      setAuthError(data?.error || "Gagal menyimpan profil.");
      return;
    }
    currentUser = data.user;
    renderAuthChrome();
    setAuthError("");
    showAuthPane("profile");
  });

  $("#authLogoutBtn")?.addEventListener("click", async () => {
    stopPresence();
    await authFetch("/logout", { method: "POST", body: "{}" });
    currentUser = null;
    favorites = [];
    watchHistory = [];
    watchedByTitle.clear();
    renderLibraryRows();
    renderAuthChrome();
    enterAuthGate("login");
  });
}

/* ---------- Nonton bareng ---------- */

const ROOM_MSG = "webunime-room";
const ROOM_PARAM = "nobar";
const ROOM_TICK_MS = 1500;
const ROOM_HEARTBEAT_MS = 5000;
const ROOM_NO_SYNC_HINT_MS = 20000;
/** Embed lintas-origin tidak bisa dikendalikan/dibaca dari luar. */
const UNSYNCABLE_HOST_RE = /blogger\.com|mega\.(nz|io)|p2pplay\.|barplay\.|p2pstream\./i;

/** { code, role, media, playback, playbackAt, source, tick, ... } */
let room = null;

function isSyncableServer(url) {
  try {
    return !UNSYNCABLE_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function roomPlayers(players) {
  return room ? players.filter((p) => isSyncableServer(p.url)) : players;
}

async function roomFetch(path, options = {}) {
  const res = await fetch(`/api/v1/rooms${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { res, data };
}

function roomPosition() {
  if (!room?.playback) return 0;
  const { playing, time } = room.playback;
  return playing ? time + (Date.now() - room.playbackAt) / 1000 : time;
}

function setRoomPlayback(playback) {
  room.playback = playback;
  room.playbackAt = Date.now();
}

function roomLink(code) {
  return `${location.origin}/?${ROOM_PARAM}=${code}`;
}

function setRoomUrl(code) {
  const url = new URL(location.href);
  if (code) url.searchParams.set(ROOM_PARAM, code);
  else url.searchParams.delete(ROOM_PARAM);
  history.replaceState(null, "", url);
}

function postToPlayer(msg) {
  $("#playerFrame")?.contentWindow?.postMessage({ source: ROOM_MSG, ...msg }, location.origin);
}

/** Kirim status ruang ke player; idempoten, agen di iframe yang menyesuaikan. */
function syncPlayerFrame() {
  if (!room) return;
  const msg = { cmd: "sync", role: room.role };
  if (room.role === "viewer") {
    msg.playback = { playing: room.playback.playing, time: roomPosition() };
  } else {
    msg.resumeAt = room.resumeAt;
    msg.resumeToken = room.resumeToken;
  }
  postToPlayer(msg);
  renderRoomStatus();
}

function renderRoomStatus() {
  if (!room) return;
  const isHost = room.role === "host";
  const count = room.viewers?.length || 0;
  $("#roomBadgeRole").textContent = isHost ? "Host" : `Host: ${room.hostName}`;
  $("#roomBadgeCount").textContent = `${count} penonton`;

  const noPlayer = !room.frameReady && Date.now() - room.frameLoadedAt > ROOM_NO_SYNC_HINT_MS;
  const hint = $("#roomHostHint");
  hint.classList.toggle("hidden", !(isHost && noPlayer));
  if (isHost && noPlayer) {
    hint.textContent = "Video belum terdeteksi. Tekan play di pemutar, atau ganti server.";
  }

  if (isHost) return;
  // Server seperti Cast minta klik verifikasi di dalam pemutar: kunci baru aktif setelah video ada.
  $("#roomLock").classList.toggle("is-passthrough", !room.frameReady);
  let text = "";
  if (!room.frameReady) text = "Memuat video… tekan play di pemutar bila diminta";
  else if (room.needsTap) text = "Ketuk untuk menyalakan suara";
  else if (!room.hostOnline) text = "Host terputus, menunggu host kembali…";
  else if (!room.playback.playing) text = "Dijeda oleh host";
  const msgEl = $("#roomLockMsg");
  msgEl.textContent = text;
  msgEl.classList.toggle("hidden", !text);
}

function applyRoomChrome() {
  const player = $("#player");
  player.classList.toggle("in-room", Boolean(room));
  player.classList.toggle("is-room-viewer", room?.role === "viewer");
  $("#roomBadge").classList.toggle("hidden", !room);
  $("#roomLock").classList.toggle("hidden", room?.role !== "viewer");
  if (!room) $("#roomHostHint").classList.add("hidden");
}

/** Host mengganti server/episode → semua penonton ikut. */
function pushRoomMedia() {
  if (room?.role !== "host" || !currentServerUrl || !activeMovie) return;
  const collection = resolveCollection(activeMovie);
  const slug = activeMovie.anime_slug && collection === "anime" ? activeMovie.anime_slug : activeMovie.slug;
  const episodeSlug = activeEpisode?.slug || null;
  const prev = room.media;
  const sameEpisode = prev.slug === slug && prev.episodeSlug === episodeSlug;
  if (sameEpisode && prev.serverUrl === currentServerUrl) return;

  room.media = { ...prev, collection, slug, episodeSlug, serverUrl: currentServerUrl };
  room.frameReady = false;
  room.frameLoadedAt = Date.now();
  room.resumeAt = sameEpisode ? roomPosition() : 0;
  room.resumeToken = Date.now();
  if (!sameEpisode) setRoomPlayback({ playing: room.playback.playing, time: 0 });
  roomFetch(`/${room.code}/media`, {
    method: "POST",
    body: JSON.stringify({ collection, slug, episodeSlug, serverUrl: currentServerUrl }),
  })
    .then(({ res, data }) => {
      if (!res.ok) $("#playerHint").textContent = data?.error || "Gagal mengganti media ruang.";
    })
    .catch((err) => console.error(err));
}

function pushRoomPlayback(report) {
  if (room?.role !== "host") return;
  const flipped = report.playing !== room.playback.playing;
  const jumped = Math.abs(report.time - roomPosition()) > 2;
  const due = Date.now() - (room.lastPushAt || 0) >= ROOM_HEARTBEAT_MS;
  if (!flipped && !jumped && !due) return;
  room.lastPushAt = Date.now();
  setRoomPlayback({ playing: report.playing, time: report.time });
  roomFetch(`/${room.code}/playback`, {
    method: "POST",
    body: JSON.stringify({ playing: report.playing, time: report.time }),
  }).catch((err) => console.error(err));
}

async function loadRoomMedia(media) {
  const item = await hydrateItem({ slug: media.slug, nama: media.title }, media.collection);
  if (!room) return;
  activeEpisode = media.episodeSlug ? getEpisodeBySlug(item, media.episodeSlug) : null;
  await openPlayer(item);
  room.frameReady = false;
  room.frameLoadedAt = Date.now();
}

function onRoomEvent(event) {
  if (!room) return;
  if (event.type === "state") {
    room.hostName = event.room.hostName;
    room.hostOnline = event.room.hostOnline;
    room.viewers = event.room.viewers;
    setRoomPlayback(event.room.playback);
    // Tersambung ulang: media bisa berubah selama koneksi putus.
    if (room.role === "viewer" && event.room.media.serverUrl !== room.media.serverUrl) {
      room.media = event.room.media;
      loadRoomMedia(room.media).catch((err) => console.error(err));
    }
  } else if (event.type === "presence") {
    room.viewers = event.viewers;
    room.hostOnline = event.hostOnline;
  } else if (event.type === "playback") {
    if (room.role === "viewer") setRoomPlayback(event.playback);
  } else if (event.type === "media") {
    if (room.role === "viewer") {
      room.media = event.media;
      setRoomPlayback(event.playback);
      loadRoomMedia(event.media).catch((err) => console.error(err));
    }
  } else if (event.type === "closed") {
    const ownEnd = room.role === "host";
    closePlayer();
    if (!ownEnd) alert("Nonton bareng sudah berakhir.");
    return;
  }
  syncPlayerFrame();
}

function connectRoomEvents() {
  const source = new EventSource(`/api/v1/rooms/${room.code}/events`);
  room.source = source;
  source.onmessage = (e) => {
    try {
      onRoomEvent(JSON.parse(e.data));
    } catch (err) {
      console.error(err);
    }
  };
  source.onerror = async () => {
    // Putus biasa disambung ulang browser; CLOSED berarti ditolak server (mis. ruang habis).
    if (!room || source !== room.source || source.readyState !== EventSource.CLOSED) return;
    const { res } = await roomFetch(`/${room.code}`).catch(() => ({ res: null }));
    if (!room || source !== room.source) return;
    if (res?.status === 404) {
      closePlayer();
      alert("Nonton bareng sudah berakhir.");
    } else {
      setTimeout(() => {
        if (room && source === room.source) connectRoomEvents();
      }, 3000);
    }
  };
}

async function enterRoom(snapshot) {
  leaveRoom();
  room = {
    code: snapshot.code,
    role: snapshot.hostId === currentUser?.id ? "host" : "viewer",
    hostName: snapshot.hostName,
    hostOnline: snapshot.hostOnline,
    media: snapshot.media,
    viewers: snapshot.viewers,
    resumeAt: snapshot.playback.time,
    resumeToken: Date.now(),
    frameReady: false,
    frameLoadedAt: Date.now(),
    needsTap: false,
  };
  setRoomPlayback(snapshot.playback);
  setRoomUrl(room.code);
  closeRoomsModal();
  applyRoomChrome();
  connectRoomEvents();
  room.tick = setInterval(syncPlayerFrame, ROOM_TICK_MS);
  await loadRoomMedia(room.media);
  renderRoomStatus();
}

/** Lepas dari ruang di browser ini. Ruang tetap hidup untuk yang lain. */
function leaveRoom() {
  if (!room) return;
  room.source?.close();
  clearInterval(room.tick);
  room = null;
  setRoomUrl(null);
  applyRoomChrome();
}

function requestClosePlayer() {
  if (room?.role !== "host") return closePlayer();
  if (!confirm("Akhiri nonton bareng untuk semua penonton?")) return;
  const code = room.code;
  closePlayer();
  roomFetch(`/${code}`, { method: "DELETE" }).catch((err) => console.error(err));
}

function requireLoginThen(action) {
  if (currentUser) return action();
  afterAuth = action;
  openAuthModal("login");
}

async function startRoomFromPlayer() {
  const movie = activeMovie;
  const episode = activeEpisode;
  if (!currentUser) {
    requireLoginThen(() => {
      activeEpisode = episode;
      openPlayer(movie);
    });
    return;
  }
  const players = currentPlayers(movie);
  const pick = isSyncableServer(currentServerUrl)
    ? currentServerUrl
    : players.find((p) => isSyncableServer(p.url))?.url;
  if (!pick) {
    alert("Server judul ini tidak mendukung nonton bareng.");
    return;
  }
  const collection = resolveCollection(movie);
  const slug = movie.anime_slug && collection === "anime" ? movie.anime_slug : movie.slug;
  const { res, data } = await roomFetch("", {
    method: "POST",
    body: JSON.stringify({ collection, slug, episodeSlug: episode?.slug || null, serverUrl: pick }),
  });
  if (!res.ok) {
    alert(data?.error || "Gagal membuat ruang.");
    return;
  }
  await enterRoom(data.room);
}

async function joinRoom(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  const { res, data } = await roomFetch(`/${encodeURIComponent(code)}`);
  if (!res.ok) throw new Error(data?.error || "Gagal bergabung.");
  await enterRoom(data.room);
}

function closeRoomsModal() {
  $("#roomsModal")?.classList.add("hidden");
}

async function openRoomsModal() {
  const modal = $("#roomsModal");
  const list = $("#roomsList");
  $("#roomsError").classList.add("hidden");
  modal.classList.remove("hidden");
  list.innerHTML = "";
  const { res, data } = await roomFetch("");
  const rooms = res.ok ? data?.rooms || [] : [];
  if (!rooms.length) {
    list.innerHTML = '<li class="rooms-list-empty">Belum ada ruang aktif.</li>';
    return;
  }
  list.innerHTML = rooms
    .map(
      (r) => `<li><button type="button" class="rooms-item" data-room-code="${escapeHtml(r.code)}">
        <span>${escapeHtml(r.media.title)}${r.media.episodeLabel ? ` · Ep ${escapeHtml(r.media.episodeLabel)}` : ""}</span>
        <small>Host: ${escapeHtml(r.hostName)} · ${r.viewers.length} penonton</small>
      </button></li>`
    )
    .join("");
}

function showRoomsError(err) {
  const el = $("#roomsError");
  el.textContent = err.message || "Gagal bergabung.";
  el.classList.remove("hidden");
}

function bindRooms() {
  // Server dipilih otomatis; daftar server disembunyikan kecuali pengguna membukanya.
  $("#playerServerToggle")?.addEventListener("click", (e) => {
    const on = $("#player").classList.toggle("show-servers");
    e.currentTarget.setAttribute("aria-pressed", on ? "true" : "false");
    e.currentTarget.title = on ? "Sembunyikan pilihan server" : "Tampilkan pilihan server";
    if (!on) closeNfDropdowns();
  });

  $("#playerPartyBtn")?.addEventListener("click", () => {
    startRoomFromPlayer().catch((err) => {
      console.error(err);
      alert("Gagal membuat ruang.");
    });
  });
  $("#roomsOpenBtn")?.addEventListener("click", () => requireLoginThen(openRoomsModal));
  $$("[data-rooms-close]").forEach((el) => el.addEventListener("click", closeRoomsModal));
  $("#roomsJoinForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    joinRoom(new FormData(e.target).get("code")).catch(showRoomsError);
  });
  $("#roomsList")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-room-code]");
    if (btn) joinRoom(btn.dataset.roomCode).catch(showRoomsError);
  });
  $("#roomCopyBtn")?.addEventListener("click", async (e) => {
    if (!room) return;
    const link = roomLink(room.code);
    try {
      await navigator.clipboard.writeText(link);
      e.target.textContent = "Tersalin";
      setTimeout(() => {
        e.target.textContent = "Salin tautan";
      }, 1500);
    } catch {
      prompt("Salin tautan ini:", link);
    }
  });

  const sendVolume = () => {
    const volume = Number($("#roomVolume").value);
    const muted = Boolean(room?.muted);
    $("#roomMuteBtn").textContent = muted ? "Nyalakan suara" : "Bisukan";
    postToPlayer({ cmd: "volume", muted, volume });
  };
  $("#roomMuteBtn")?.addEventListener("click", () => {
    if (!room) return;
    room.muted = !room.muted;
    sendVolume();
  });
  $("#roomVolume")?.addEventListener("input", () => {
    if (!room) return;
    room.muted = false;
    sendVolume();
  });
  $("#roomLockMsg")?.addEventListener("click", () => {
    if (!room?.needsTap) return;
    room.needsTap = false;
    room.muted = false;
    sendVolume();
    syncPlayerFrame();
  });
  $("#roomFullscreenBtn")?.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $(".player-stage")?.requestFullscreen?.();
  });

  window.addEventListener("message", (e) => {
    if (!room || e.origin !== location.origin) return;
    if (e.source !== $("#playerFrame")?.contentWindow) return;
    const d = e.data;
    if (!d || d.source !== ROOM_MSG) return;
    if (d.status === "ready") room.frameReady = true;
    if (d.status === "muted" || d.status === "blocked") room.needsTap = true;
    if (d.report) {
      room.frameReady = true;
      pushRoomPlayback(d.report);
    }
    renderRoomStatus();
  });
}

/** Tautan undangan /?nobar=KODE. */
function joinRoomFromUrl() {
  const code = new URLSearchParams(location.search).get(ROOM_PARAM);
  if (!code) return;
  requireLoginThen(() => {
    joinRoom(code).catch((err) => {
      setRoomUrl(null);
      alert(err.message || "Gagal bergabung.");
    });
  });
}

async function init() {
  try {
    bindAuth();
    bindRooms();
    await refreshAuthSession();
    await bootApp();
    if (currentUser) startPresence().catch((err) => console.error(err));
    joinRoomFromUrl();
  } catch (err) {
    console.error(err);
    endAuthBoot();
  }
}

init();
