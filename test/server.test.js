const assert = require("node:assert/strict");
const { after, before, test: it } = require("node:test");
const { app, setFetchImplementationForTests, resetFetchImplementation } = require("../server");

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  resetFetchImplementation();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

it("reports only capabilities that are actually implemented", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.status, "ok");
  assert.equal(payload.capabilities.marketPrices, true);
  for (const capability of ["walletBalances", "transactionSubmission", "transactionHistory", "intentExecution", "demoLedger"]) {
    assert.equal(payload.capabilities[capability], false);
  }
});

it("rejects all legacy simulated wallet routes without mutating anything", async () => {
  const requests = [
    ["GET", "/api/balance?user=alice"],
    ["GET", "/api/txs"],
    ["GET", "/api/intents"],
    ["GET", "/api/faucet?user=alice"],
    ["POST", "/api/send"],
    ["POST", "/api/intent"],
  ];
  for (const [method, path] of requests) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    const payload = await response.json();
    assert.equal(response.status, 410, `${method} ${path}`);
    assert.equal(payload.code, "CAPABILITY_NOT_AVAILABLE");
    assert.match(payload.error, /No funds or transactions were changed/);
  }
});

it("returns validated market-price provider data", async () => {
  const expected = { bitcoin: { usd: 65000 }, ethereum: { usd: 3200 }, binancecoin: { usd: 600 }, solana: { usd: 150 }, tron: { usd: 0.1 }, tether: { usd: 1 }, "usd-coin": { usd: 1 } };
  setFetchImplementationForTests(async () => ({ ok: true, json: async () => expected }));
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), expected);
});


it("coalesces concurrent market-price requests and serves the short-lived cache", async () => {
  let calls = 0;
  const expected = {
    bitcoin: { usd: 65000 },
    ethereum: { usd: 3200 },
    binancecoin: { usd: 600 },
    solana: { usd: 150 },
    tron: { usd: 0.1 },
    tether: { usd: 1 },
    "usd-coin": { usd: 1 },
  };
  setFetchImplementationForTests(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, json: async () => expected };
  });

  const [first, second] = await Promise.all([
    fetch(`${baseUrl}/api/prices`),
    fetch(`${baseUrl}/api/prices`),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(calls, 1);
  const cached = await fetch(`${baseUrl}/api/prices`);
  assert.equal(cached.status, 200);
  assert.equal(calls, 1);
  assert.match(cached.headers.get("cache-control"), /max-age=15/);
});


it("refreshes the market-price cache after its 15-second TTL", async () => {
  const originalNow = Date.now;
  let now = 100000;
  let calls = 0;
  Date.now = () => now;
  try {
    const expected = {
      bitcoin: { usd: 65000 },
      ethereum: { usd: 3200 },
      binancecoin: { usd: 600 },
      solana: { usd: 150 },
      tron: { usd: 0.1 },
      tether: { usd: 1 },
      "usd-coin": { usd: 1 },
    };
    setFetchImplementationForTests(async () => {
      calls += 1;
      return { ok: true, json: async () => expected };
    });
    const first = await fetch(`${baseUrl}/api/prices`);
    assert.equal(first.status, 200);
    now += 15001;
    const second = await fetch(`${baseUrl}/api/prices`);
    assert.equal(second.status, 200);
    assert.equal(calls, 2);
  } finally {
    Date.now = originalNow;
  }
});

it("rejects incomplete or non-positive required market-price quotes", async () => {
  setFetchImplementationForTests(async () => ({
    ok: true,
    json: async () => ({
      bitcoin: { usd: 65000 },
      ethereum: { usd: 0 },
      binancecoin: { usd: 600 },
      solana: { usd: 150 },
      tron: { usd: 0.1 },
      tether: { usd: 1 },
      "usd-coin": { usd: 1 },
    }),
  }));
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "Market price provider returned an invalid response.");
});

it("maps upstream failures to a gateway error without exposing provider details", async () => {
  setFetchImplementationForTests(async () => ({ ok: false, status: 429 }));
  const response = await fetch(`${baseUrl}/api/prices`);
  const payload = await response.json();
  assert.equal(response.status, 502);
  assert.equal(payload.error, "Market price provider is unavailable.");
});

it("rejects requests from origins outside the configured allowlist", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://untrusted.example" },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "Origin is not allowed.");
});


it("sets baseline API security headers and hides the Express signature", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(response.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-powered-by"), null);
});

it("rejects oversized JSON request bodies with HTTP 413", async () => {
  const response = await fetch(`${baseUrl}/api/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: "x".repeat(17000) }),
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "Request body exceeds the 16kb limit.");
});

it("rejects malformed JSON before a disabled write route is reached", async () => {
  const response = await fetch(`${baseUrl}/api/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Request body must contain valid JSON.");
});

it("maps upstream request timeouts to a gateway timeout", async () => {
  setFetchImplementationForTests(async () => {
    const error = new Error("upstream timeout details must not leak");
    error.name = "AbortError";
    throw error;
  });
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, "Market price request timed out.");
});

it("rejects malformed market-price payloads", async () => {
  setFetchImplementationForTests(async () => ({ ok: true, json: async () => [] }));
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "Market price provider returned an invalid response.");
});
