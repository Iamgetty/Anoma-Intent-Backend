// Production API boundary for the Anoma Intent application.
// This service intentionally does not maintain a custodial or simulated wallet ledger.
const express = require("express");
const cors = require("cors");

let fetchImpl = (...args) =>
  import("node-fetch").then(({ default: fetch }) => fetch(...args));

const PRICE_CACHE_TTL_MS = 15000;
const PRICE_IDS = ["bitcoin", "ethereum", "binancecoin", "solana", "tron", "tether", "usd-coin"];
let cachedPrices = null;
let cachedPricesAt = 0;
let pendingPriceRequest = null;

const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cache-Control": "no-store",
  });
  next();
});
const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || "https://anoma-intent-wallet.vercel.app")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed by CORS."));
  },
  methods: ["GET", "HEAD", "OPTIONS"],
  credentials: false,
}));
app.use(express.json({ limit: "16kb", strict: true }));

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    env: process.env.NODE_ENV || "dev",
    capabilities: {
      marketPrices: true,
      walletBalances: false,
      transactionSubmission: false,
      transactionHistory: false,
      intentExecution: false,
      demoLedger: false,
    },
  });
});

async function retrieveMarketPrices() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const url = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,binancecoin,solana,tron,tether,usd-coin&vs_currencies=usd";
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      const error = new Error("Market price provider is unavailable.");
      error.code = "UPSTREAM_UNAVAILABLE";
      throw error;
    }

    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        PRICE_IDS.some((id) => !data[id] || typeof data[id] !== "object" ||
          typeof data[id].usd !== "number" || !Number.isFinite(data[id].usd) || data[id].usd <= 0)) {
      const error = new Error("Market price provider returned an invalid response.");
      error.code = "INVALID_UPSTREAM_PAYLOAD";
      throw error;
    }

    cachedPrices = data;
    cachedPricesAt = Date.now();
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

app.get("/api/prices", async (_req, res) => {
  if (cachedPrices && Date.now() - cachedPricesAt < PRICE_CACHE_TTL_MS) {
    res.set("Cache-Control", "public, max-age=15");
    return res.json(cachedPrices);
  }

  try {
    if (!pendingPriceRequest) {
      pendingPriceRequest = retrieveMarketPrices().finally(() => {
        pendingPriceRequest = null;
      });
    }
    const data = await pendingPriceRequest;
    res.set("Cache-Control", "public, max-age=15, stale-while-revalidate=30");
    return res.json(data);
  } catch (error) {
    const timedOut = error && error.name === "AbortError";
    if (timedOut) return res.status(504).json({ error: "Market price request timed out." });
    if (error && error.code === "INVALID_UPSTREAM_PAYLOAD") {
      return res.status(502).json({ error: "Market price provider returned an invalid response." });
    }
    return res.status(502).json({ error: "Market price provider is unavailable." });
  }
});

const unavailableMessage = "This wallet capability is not available yet. No funds or transactions were changed.";
const disabledRoutes = [
  ["get", "/api/balance"],
  ["get", "/api/txs"],
  ["get", "/api/intents"],
  ["get", "/api/faucet"],
  ["post", "/api/send"],
  ["post", "/api/intent"],
];

for (const [method, route] of disabledRoutes) {
  app[method](route, (_req, res) => res.status(410).json({
    error: unavailableMessage,
    code: "CAPABILITY_NOT_AVAILABLE",
  }));
}

app.use((error, _req, res, _next) => {
  if (error && error.message === "Origin is not allowed by CORS.") {
    return res.status(403).json({ error: "Origin is not allowed." });
  }
  if (error instanceof SyntaxError && Object.prototype.hasOwnProperty.call(error, "body")) {
    return res.status(400).json({ error: "Request body must contain valid JSON." });
  }
  if (error && error.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body exceeds the 16kb limit." });
  }
  return res.status(500).json({ error: "Internal server error." });
});

const PORT = process.env.PORT || 4000;
if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Anoma API listening on port ${PORT}`);
  });
}

module.exports = {
  app,
  setFetchImplementationForTests(implementation) {
    if (typeof implementation !== "function") throw new TypeError("Fetch implementation must be a function.");
    cachedPrices = null;
    cachedPricesAt = 0;
    pendingPriceRequest = null;
    fetchImpl = implementation;
  },
  resetFetchImplementation() {
    cachedPrices = null;
    cachedPricesAt = 0;
    pendingPriceRequest = null;
    fetchImpl = (...args) =>
      import("node-fetch").then(({ default: fetch }) => fetch(...args));
  },
};
