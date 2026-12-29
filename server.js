// Production API boundary for the Anoma Intent application.
// This service intentionally does not maintain a custodial or simulated wallet ledger.
const express = require("express");
const cors = require("cors");

let fetchImpl = (...args) =>
  import("node-fetch").then(({ default: fetch }) => fetch(...args));

const app = express();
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

app.get("/api/prices", async (_req, res) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const url = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,binancecoin,solana,tron,tether,usd-coin&vs_currencies=usd";
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      return res.status(502).json({ error: "Market price provider is unavailable." });
    }

    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return res.status(502).json({ error: "Market price provider returned an invalid response." });
    }
    return res.json(data);
  } catch (error) {
    const timedOut = error && error.name === "AbortError";
    return res.status(timedOut ? 504 : 502).json({
      error: timedOut ? "Market price request timed out." : "Unable to retrieve market prices.",
    });
  } finally {
    clearTimeout(timeout);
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
    fetchImpl = implementation;
  },
  resetFetchImplementation() {
    fetchImpl = (...args) =>
      import("node-fetch").then(({ default: fetch }) => fetch(...args));
  },
};
