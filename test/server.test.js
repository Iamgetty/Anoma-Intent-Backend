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
  const expected = { bitcoin: { usd: 65000 }, ethereum: { usd: 3200 } };
  setFetchImplementationForTests(async () => ({ ok: true, json: async () => expected }));
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), expected);
});

it("maps upstream failures to a gateway error without exposing provider details", async () => {
  setFetchImplementationForTests(async () => ({ ok: false, status: 429 }));
  const response = await fetch(`${baseUrl}/api/prices`);
  const payload = await response.json();
  assert.equal(response.status, 502);
  assert.equal(payload.error, "Market price provider is unavailable.");
});

it("rejects malformed market-price payloads", async () => {
  setFetchImplementationForTests(async () => ({ ok: true, json: async () => [] }));
  const response = await fetch(`${baseUrl}/api/prices`);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "Market price provider returned an invalid response.");
});
