import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { embedProxyMiddleware } from "../plugins/embed-proxy.js";
import { createAuthRouter, createLoginGuard, ensureUsersSchema } from "./auth.js";
import {
  catalogSyncAuthMiddleware,
  createCatalogAdminRouter,
} from "./catalog-admin.js";
import { createCatalogReadRouter } from "./catalog-api.js";
import { catalogBackend } from "./catalog-source.js";
import { createImageCacheRouter } from "./image-cache.js";
import { createPlayerHealthRouter } from "./player-health.js";
import { createUserLibraryRouter } from "./user-library-api.js";
import { ensureUserLibrarySchema } from "./user-library.js";
import { createWatchPartyRouter, initWatchParty } from "./watch-party.js";
import { securityHeadersMiddleware } from "./security-headers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");
const port = Number(process.env.PORT) || 4173;
const host = process.env.HOST || "127.0.0.1";

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(securityHeadersMiddleware);
app.use(cookieParser());
// Poster katalog: publik & sebelum login guard (tidak ikut kuota anti-abuse).
app.use(createImageCacheRouter());

// Auth JSON kecil
app.use("/api/auth", express.json({ limit: "32kb" }), createAuthRouter());

// Sync katalog: auth header dulu, baru parse body besar
app.use(
  "/api/admin/catalog",
  catalogSyncAuthMiddleware,
  express.json({ limit: "80mb" }),
  createCatalogAdminRouter()
);

// Jangan parse JSON untuk /__px__ dll — body harus tetap mentah ke upstream (Cast captcha).
const jsonApi = express.json({ limit: "32kb" });
app.use((req, res, next) => {
  const path = (req.url || "").split("?")[0] || "";
  if (
    path.startsWith("/__px__/") ||
    path.startsWith("/__vid__") ||
    path.startsWith("/__hydrax__") ||
    path === "/__wu_sw.js"
  ) {
    return next();
  }
  return jsonApi(req, res, next);
});
app.use(createLoginGuard());
app.use("/api/v1", createCatalogReadRouter());
app.use("/api/v1", createUserLibraryRouter());
app.use("/api/v1", createWatchPartyRouter());
app.use("/api/v1", createPlayerHealthRouter());
app.use(embedProxyMiddleware);

app.use(
  express.static(dist, {
    index: false,
    fallthrough: true,
    maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
  })
);

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const accept = String(req.headers.accept || "");
  if (accept && !accept.includes("text/html") && accept !== "*/*") {
    return res.status(404).end();
  }
  res.sendFile(path.join(dist, "index.html"), (err) => {
    if (err) next(err);
  });
});

app.use((err, _req, res, _next) => {
  console.error("[server]", err);
  if (!res.headersSent) {
    res.status(500).json({ error: "Kesalahan server." });
  }
});

async function start() {
  try {
    await ensureUsersSchema();
    console.log("Users schema ready");
  } catch (err) {
    // Katalog publik tetap jalan; login akun saja yang gagal sampai DB pulih.
    console.error("Users schema failed:", err.message);
  }
  try {
    await ensureUserLibrarySchema();
    console.log("User library schema ready");
  } catch (err) {
    console.error("User library schema failed:", err.message);
  }
  await initWatchParty();
  app.listen(port, host, () => {
    console.log(`WEBUNIME listening on http://${host}:${port} (katalog: ${catalogBackend})`);
  });
}

start();
