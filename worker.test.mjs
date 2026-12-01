import assert from "node:assert/strict";
import test from "node:test";
import worker, { CampaignRoom } from "./worker.mjs";

const origin = "https://mesa.github.io";
const env = {
  ALLOWED_ORIGIN: origin,
  FIREBASE_API_KEY: "test-server-key",
  ALLOWED_ASSET_HOSTS: "assets.example.test",
  ASSET_MAX_BYTES: "64",
  CAMPAIGN_ROOM: {
    idFromName: () => "campaign",
    get: () => ({
      fetch: async input => new URL(input instanceof Request ? input.url : input).pathname === "/asset-hosts"
        ? Response.json({ hosts: [] })
        : new Response("Not found", { status: 404 })
    })
  }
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

test("campaign preflight permits the publishing tab identifier header", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/campaign", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization,content-type,x-campaign-client"
    }
  }), env);
  assert.equal(response.status, 204);
  assert.match(response.headers.get("Access-Control-Allow-Headers"), /X-Campaign-Client/i);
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

test("asset route automatically trusts media hosts from the published campaign only", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const values = new Map();
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => []
  };
  const room = new CampaignRoom(state, env);
  const namespace = {
    idFromName: () => "campaign",
    get: () => ({
      fetch: (input, init) => room.fetch(input instanceof Request ? input : new Request(input, init))
    })
  };
  const campaign = {
    PAGINAS: [
      { tipo: "imagem", src: "https://campaign-assets.example.test/clue.png" },
      { tipo: "texto", conteudo: "https://text-only.example.test/not-media.png" },
      { tipo: "imagem", imagem: "http://insecure.example.test/image.png" }
    ],
    AGENTES: [],
    USUARIOS_PERMITIDOS: ["Mestre"]
  };
  await room.fetch(new Request("https://room.test/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(campaign)
  }));
  let fetchedHost = "";
  globalThis.fetch = async input => {
    fetchedHost = new URL(input).hostname;
    return new Response(new Uint8Array([1]), {
      headers: { "Content-Type": "image/png", "Content-Length": "1" }
    });
  };

  const media = encodeURIComponent("https://campaign-assets.example.test/clue.png");
  const response = await worker.fetch(new Request(`https://worker.test/api/asset?url=${media}`, {
    headers: { Origin: origin }
  }), { ...env, CAMPAIGN_ROOM: namespace });
  assert.equal(response.status, 200);
  assert.equal(fetchedHost, "campaign-assets.example.test");

  const unapproved = await worker.fetch(new Request(
    `https://worker.test/api/asset?url=${encodeURIComponent("https://text-only.example.test/not-media.png")}`,
    { headers: { Origin: origin } }
  ), { ...env, CAMPAIGN_ROOM: namespace });
  assert.equal(unapproved.status, 403);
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

test("campaign room persists published config and notifies connected players", async () => {
  const values = new Map();
  const sent = [];
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [{ send: message => sent.push(JSON.parse(message)) }]
  };
  const room = new CampaignRoom(state, env);
  const campaign = {
    PAGINAS: [{ id: "home" }],
    AGENTES: [{ id: "a" }],
    USUARIOS_PERMITIDOS: ["Mestre"],
    SENHA_MESTRE: "must-not-persist"
  };
  const write = await room.fetch(new Request("https://room.test/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json", "X-Campaign-Client": "master-tab-1" },
    body: JSON.stringify(campaign)
  }));
  assert.equal(write.status, 200);
  assert.equal(write.headers.get("Access-Control-Allow-Origin"), origin);
  assert.deepEqual(sent[0] && sent[0].type, "campaign-updated");
  assert.equal(sent[0].publisherId, "master-tab-1");

  const read = await room.fetch(new Request("https://room.test/campaign", {
    headers: { Origin: origin }
  }));
  const result = await read.json();
  assert.equal(read.status, 200);
  assert.deepEqual(result.campaign.PAGINAS, [{ id: "home" }]);
  assert.equal("SENHA_MESTRE" in result.campaign, false);
});

test("campaign room syncs token movement without broadcasting a full campaign reload", async () => {
  const values = new Map();
  const sent = [];
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [{ send: message => sent.push(JSON.parse(message)) }]
  };
  const room = new CampaignRoom(state, env);
  const campaign = {
    PAGINAS: [{ id: "map", tipo: "mapa_3d", titulo: "Cena", tokens: [{ participanteId: "agent-1", x: 0, z: 0 }] }],
    AGENTES: [],
    USUARIOS_PERMITIDOS: ["Mestre"]
  };
  const publish = body => room.fetch(new Request("https://room.test/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }));
  await publish(campaign);
  sent.length = 0;
  const moved = structuredClone(campaign);
  moved.PAGINAS[0].tokens[0].x = 2.5;
  moved.PAGINAS[0].tokens[0].z = -1;
  await publish(moved);
  assert.equal(sent[0].type, "token-positions");
  assert.equal(sent[0].publisherId, "");
  assert.ok(Number.isFinite(sent[0].revision));
  assert.deepEqual(sent[0].updates, [{ pageId: "map", participantId: "agent-1", x: 2.5, z: -1 }]);

  sent.length = 0;
  moved.PAGINAS[0].titulo = "Cena atualizada";
  await publish(moved);
  assert.equal(sent[0].type, "campaign-updated");
});

test("live tactical token positions require master auth and are rate-limited", async () => {
  const attachments = new WeakMap();
  const createSocket = () => ({
    messages: [],
    closes: [],
    send(message) { this.messages.push(JSON.parse(message)); },
    close(code, reason) { this.closes.push({ code, reason }); },
    serializeAttachment(value) { attachments.set(this, structuredClone(value)); },
    deserializeAttachment() { return attachments.get(this) || null; }
  });
  const masterSocket = createSocket();
  const playerSocket = createSocket();
  const attackerSocket = createSocket();
  const values = new Map();
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [masterSocket, playerSocket, attackerSocket]
  };
  const securedEnv = {
    ...env,
    MASTER_PASSWORD: "test-master-password",
    SESSION_SECRET: "test-session-secret-long-enough"
  };
  const room = new CampaignRoom(state, securedEnv);
  const namespace = {
    idFromName: name => name,
    get: () => ({
      fetch: (input, init) => room.fetch(input instanceof Request ? input : new Request(input, init))
    })
  };
  const login = await worker.fetch(new Request("https://worker.test/api/master-login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Mestre", password: "test-master-password" })
  }), { ...securedEnv, CAMPAIGN_ROOM: namespace });
  const { token } = await login.json();
  assert.equal(login.status, 200);

  const position = {
    type: "token-position",
    pageId: "tactical-map",
    participantId: "agent-1",
    x: 2.5,
    z: -1.25
  };
  await room.webSocketMessage(attackerSocket, JSON.stringify(position));
  assert.equal(attackerSocket.closes[0].code, 1008);
  assert.equal(playerSocket.messages.length, 0);

  await room.webSocketMessage(masterSocket, JSON.stringify({ type: "authenticate", token }));
  assert.equal(masterSocket.messages[0].type, "live-authenticated");
  await room.webSocketMessage(masterSocket, JSON.stringify(position));
  assert.deepEqual(playerSocket.messages[0], position);
  assert.equal(masterSocket.messages.length, 1);

  const attachment = masterSocket.deserializeAttachment();
  attachment.lastTokenUpdateAt = Date.now();
  masterSocket.serializeAttachment(attachment);
  await room.webSocketMessage(masterSocket, JSON.stringify({ ...position, x: 3 }));
  assert.equal(playerSocket.messages.length, 1);
});

test("live flashlight updates are limited to the authenticated participant token", async () => {
  const attachments = new WeakMap();
  const createSocket = () => ({
    messages: [],
    closes: [],
    send(message) { this.messages.push(JSON.parse(message)); },
    close(code, reason) { this.closes.push({ code, reason }); },
    serializeAttachment(value) { attachments.set(this, structuredClone(value)); },
    deserializeAttachment() { return attachments.get(this) || null; }
  });
  const playerSocket = createSocket();
  const otherSocket = createSocket();
  const values = new Map([["campaign", {
    AGENTES: [{ id: "agent-1", nome: "Alice" }, { id: "agent-2", nome: "Bob" }],
    USUARIOS_PERMITIDOS: ["Mestre", "Alice", "Bob"],
    PAGINAS: [{ id: "map", tipo: "mapa_3d", tokens: [
      { participanteId: "agent-1", x: 1, z: 2 },
      { participanteId: "agent-2", x: 3, z: 4 }
    ] }]
  }]]);
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [playerSocket, otherSocket]
  };
  const room = new CampaignRoom(state, env);
  await room.webSocketMessage(playerSocket, JSON.stringify({
    type: "authenticate-player", username: "Alice", participantId: "agent-1"
  }));
  assert.deepEqual(playerSocket.messages[0], { type: "player-authenticated", participantId: "agent-1" });

  await room.webSocketMessage(playerSocket, JSON.stringify({
    type: "flashlight-toggle", pageId: "map", participantId: "agent-2", active: true
  }));
  assert.equal(playerSocket.closes[0].code, 1008);
  assert.equal(otherSocket.messages.length, 0);

  const validPlayer = createSocket();
  state.getWebSockets = () => [validPlayer, otherSocket];
  await room.webSocketMessage(validPlayer, JSON.stringify({
    type: "authenticate-player", username: "Alice", participantId: "agent-1"
  }));
  await room.webSocketMessage(validPlayer, JSON.stringify({
    type: "flashlight-toggle", pageId: "map", participantId: "agent-1", active: true
  }));
  assert.deepEqual(otherSocket.messages[0], {
    type: "flashlight-toggle", pageId: "map", participantId: "agent-1", active: true
  });
  assert.equal(values.get("campaign").PAGINAS[0].tokens[0].lanterna.ativa, true);
  assert.equal(values.get("campaign").PAGINAS[0].tokens[1].lanterna, undefined);
});

test("authenticated master can broadcast and globally close published handouts", async () => {
  const attachments = new WeakMap();
  const createSocket = () => ({
    messages: [],
    closes: [],
    send(message) { this.messages.push(JSON.parse(message)); },
    close(code, reason) { this.closes.push({ code, reason }); },
    serializeAttachment(value) { attachments.set(this, structuredClone(value)); },
    deserializeAttachment() { return attachments.get(this) || null; }
  });
  const masterSocket = createSocket();
  const playerSocket = createSocket();
  const anonymousSocket = createSocket();
  const campaign = {
    HANDOUTS: [{ id: "clue-1", titulo: "Foto do local", midia: "./foto.jpg" }],
    SESSION_STATE: { releasedHandouts: [] }
  };
  const values = new Map([["campaign", campaign]]);
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [masterSocket, playerSocket, anonymousSocket]
  };
  const room = new CampaignRoom(state, env);
  masterSocket.serializeAttachment({ master: true, expiresAt: Date.now() + 60_000 });

  await room.webSocketMessage(masterSocket, JSON.stringify({
    type: "handout-present", handoutId: "clue-1"
  }));
  assert.deepEqual(playerSocket.messages[0], { type: "handout-present", handoutId: "clue-1" });
  assert.deepEqual(values.get("campaign").SESSION_STATE.releasedHandouts, ["clue-1"]);

  await room.webSocketMessage(masterSocket, JSON.stringify({ type: "handout-close" }));
  assert.deepEqual(playerSocket.messages[1], { type: "handout-close" });

  await room.webSocketMessage(anonymousSocket, JSON.stringify({
    type: "handout-present", handoutId: "clue-1"
  }));
  assert.equal(anonymousSocket.closes[0].code, 1008);
  assert.equal(playerSocket.messages.length, 2);
});

test("handout content is hidden until broadcast and only the active handout is retrievable", async () => {
  const attachments = new WeakMap();
  const masterSocket = {
    messages: [],
    send(message) { this.messages.push(JSON.parse(message)); },
    serializeAttachment(value) { attachments.set(this, structuredClone(value)); },
    deserializeAttachment() { return attachments.get(this) || null; }
  };
  const playerSocket = { send() {} };
  const values = new Map();
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => [masterSocket, playerSocket]
  };
  const securedEnv = {
    ...env,
    MASTER_PASSWORD: "test-master-password",
    SESSION_SECRET: "test-session-secret-long-enough"
  };
  const room = new CampaignRoom(state, securedEnv);
  const namespace = {
    idFromName: () => "campaign",
    get: () => ({
      fetch: (input, init) => room.fetch(input instanceof Request ? input : new Request(input, init))
    })
  };
  const runtime = { ...securedEnv, CAMPAIGN_ROOM: namespace };
  const login = await worker.fetch(new Request("https://worker.test/api/master-login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Mestre", password: "test-master-password" })
  }), runtime);
  const { token } = await login.json();
  await room.fetch(new Request("https://room.test/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      PAGINAS: [],
      AGENTES: [],
      USUARIOS_PERMITIDOS: ["Mestre"],
      HANDOUTS: [{ id: "clue-1", titulo: "Reservado", texto: "conteúdo privado" }],
      SESSION_STATE: { releasedHandouts: ["clue-1"] }
    })
  }));

  const publicCampaign = await worker.fetch(new Request("https://worker.test/api/campaign", {
    headers: { Origin: origin }
  }), runtime);
  const publicData = await publicCampaign.json();
  assert.equal("HANDOUTS" in publicData.campaign, false);
  assert.equal("releasedHandouts" in publicData.campaign.SESSION_STATE, false);

  const expiredMaster = await worker.fetch(new Request("https://worker.test/api/campaign", {
    headers: { Origin: origin, Authorization: "Bearer expired-token" }
  }), runtime);
  assert.equal(expiredMaster.status, 401);

  const masterCampaign = await worker.fetch(new Request("https://worker.test/api/campaign", {
    headers: { Origin: origin, Authorization: `Bearer ${token}` }
  }), runtime);
  assert.equal((await masterCampaign.json()).campaign.HANDOUTS[0].texto, "conteúdo privado");

  const inactive = await worker.fetch(new Request("https://worker.test/api/handout/active?id=clue-1", {
    headers: { Origin: origin }
  }), runtime);
  assert.equal(inactive.status, 404);

  masterSocket.serializeAttachment({ master: true, expiresAt: Date.now() + 60_000 });
  await room.webSocketMessage(masterSocket, JSON.stringify({
    type: "handout-present", handoutId: "clue-1"
  }));
  const active = await worker.fetch(new Request("https://worker.test/api/handout/active?id=clue-1", {
    headers: { Origin: origin }
  }), runtime);
  assert.equal((await active.json()).handout.texto, "conteúdo privado");

  await room.webSocketMessage(masterSocket, JSON.stringify({ type: "handout-close" }));
  const closed = await worker.fetch(new Request("https://worker.test/api/handout/active?id=clue-1", {
    headers: { Origin: origin }
  }), runtime);
  assert.equal(closed.status, 404);
});

test("master login returns a signed token required to publish a campaign", async () => {
  const values = new Map();
  const state = {
    storage: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, value),
      delete: key => values.delete(key)
    },
    getWebSockets: () => []
  };
  const room = new CampaignRoom(state, env);
  const securedEnv = {
    ...env,
    MASTER_PASSWORD: "test-master-password",
    SESSION_SECRET: "test-session-secret-long-enough"
  };
  const namespace = {
    idFromName: name => name,
    get: () => ({
      fetch: (input, init) => room.fetch(input instanceof Request ? input : new Request(input, init))
    })
  };
  const runtime = { ...securedEnv, CAMPAIGN_ROOM: namespace };
  const login = await worker.fetch(new Request("https://worker.test/api/master-login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Mestre", password: "test-master-password" })
  }), runtime);
  const { token } = await login.json();
  assert.equal(login.status, 200);
  assert.equal(typeof token, "string");

  const unauthorized = await worker.fetch(new Request("https://worker.test/api/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ PAGINAS: [], AGENTES: [], USUARIOS_PERMITIDOS: [] })
  }), runtime);
  assert.equal(unauthorized.status, 401);

  const authorized = await worker.fetch(new Request("https://worker.test/api/campaign", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ PAGINAS: [{ id: "home" }], AGENTES: [], USUARIOS_PERMITIDOS: ["Mestre"] })
  }), runtime);
  assert.equal(authorized.status, 200);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalidPassword = await worker.fetch(new Request("https://worker.test/api/master-login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "Mestre", password: "wrong" })
    }), runtime);
    assert.equal(invalidPassword.status, 401);
  }
  const rateLimited = await worker.fetch(new Request("https://worker.test/api/master-login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Mestre", password: "wrong" })
  }), runtime);
  assert.equal(rateLimited.status, 429);
});
