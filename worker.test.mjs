import assert from "node:assert/strict";
import test from "node:test";
import worker from "./worker.mjs";

const origin = "https://mesa.github.io";
const env = {
  ALLOWED_ORIGIN: origin,
  FIREBASE_API_KEY: "test-server-key",
  ALLOWED_ASSET_HOSTS: "assets.example.test",
  ASSET_MAX_BYTES: "64"
};

test("C.R.I.S. route fetches only the fixed public character document", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let upstreamUrl;
  globalThis.fetch = async input => {
    upstreamUrl = new URL(input);
    return new Response(JSON.stringify({ fields: { name: { stringValue: "Ficha" } } }), {
      headers: { "Content-Type": "application/json" }
    });
  };

  const response = await worker.fetch(new Request("https://worker.test/api/cris-sheet?id=character_1", {
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(upstreamUrl.hostname, "firestore.googleapis.com");
  assert.match(upstreamUrl.pathname, /documents\/characters\/character_1$/);
  assert.equal(upstreamUrl.searchParams.get("key"), env.FIREBASE_API_KEY);
});

test("C.R.I.S. route rejects invalid IDs and private documents", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response(JSON.stringify({
    fields: { private: { booleanValue: true } }
  }), { headers: { "Content-Type": "application/json" } });

  const invalid = await worker.fetch(new Request("https://worker.test/api/cris-sheet?id=../other", {
    headers: { Origin: origin }
  }), env);
  assert.equal(invalid.status, 400);

  const privateSheet = await worker.fetch(new Request("https://worker.test/api/cris-sheet?id=character_2", {
    headers: { Origin: origin }
  }), env);
  assert.equal(privateSheet.status, 403);
  assert.match((await privateSheet.json()).error, /privada/);
});

test("all routes reject unconfigured origins before contacting upstreams", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => { throw new Error("upstream must not be called"); };

  const response = await worker.fetch(new Request("https://worker.test/api/cris-sheet?id=character_1", {
    headers: { Origin: "https://other.example.test" }
  }), env);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("asset route proxies allowlisted media and supports byte ranges", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let upstreamRange;
  globalThis.fetch = async (input, options) => {
    assert.equal(new URL(input).hostname, "assets.example.test");
    upstreamRange = options.headers.Range;
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 206,
      headers: {
        "Content-Type": "image/png",
        "Content-Length": "3",
        "Content-Range": "bytes 0-2/10",
        "Accept-Ranges": "bytes"
      }
    });
  };

  const media = encodeURIComponent("https://assets.example.test/clue.png");
  const response = await worker.fetch(new Request(`https://worker.test/api/asset?url=${media}`, {
    headers: { Origin: origin, Range: "bytes=0-2" }
  }), env);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(response.headers.get("Content-Range"), "bytes 0-2/10");
  assert.equal(upstreamRange, "bytes=0-2");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
});

test("asset route permits no-Origin media requests while keeping the host allowlist", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response(new Uint8Array([9]), {
    headers: { "Content-Type": "image/png", "Content-Length": "1" }
  });

  const media = encodeURIComponent("https://assets.example.test/clue.png");
  const response = await worker.fetch(new Request(`https://worker.test/api/asset?url=${media}`), env);
  assert.equal(response.status, 200);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [9]);

  const sheet = await worker.fetch(new Request("https://worker.test/api/cris-sheet?id=character_1"), env);
  assert.equal(sheet.status, 403);
});

test("asset route blocks unlisted hosts, unsupported content, and oversized files", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("html", {
      headers: { "Content-Type": "text/html", "Content-Length": "4" }
    });
  };

  const blockedHost = await worker.fetch(new Request(
    `https://worker.test/api/asset?url=${encodeURIComponent("https://not-allowed.example.test/file.png")}`,
    { headers: { Origin: origin } }
  ), env);
  assert.equal(blockedHost.status, 403);
  assert.equal(upstreamCalls, 0);

  const unsupported = await worker.fetch(new Request(
    `https://worker.test/api/asset?url=${encodeURIComponent("https://assets.example.test/page.html")}`,
    { headers: { Origin: origin } }
  ), env);
  assert.equal(unsupported.status, 415);

  globalThis.fetch = async () => new Response(new Uint8Array(65), {
    headers: { "Content-Type": "image/png", "Content-Length": "65" }
  });
  const tooLarge = await worker.fetch(new Request(
    `https://worker.test/api/asset?url=${encodeURIComponent("https://assets.example.test/large.png")}`,
    { headers: { Origin: origin } }
  ), env);
  assert.equal(tooLarge.status, 413);
});
