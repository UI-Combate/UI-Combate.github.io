const PROJECT_ID = "cris-ordem-paranormal";
const DATABASE = "(default)";
const COLLECTION = "characters";
const CHARACTER_ID = /^[A-Za-z0-9_-]+$/;
const DEFAULT_MAX_ASSET_BYTES = 64 * 1024 * 1024;
const MIN_TOKEN_BROADCAST_INTERVAL_MS = 50;
const MEDIA_TYPES = ["image/", "audio/", "video/"];
const BINARY_MEDIA_TYPES = new Set([
  "application/octet-stream",
  "application/json",
  "model/gltf-binary",
  "model/gltf+json"
]);
const MEDIA_URL_FIELDS = new Set([
  "src", "modelo", "modeloMobile", "imagem", "imagemFrente", "imagemVerso", "video", "audio"
]);

function allowedOriginFrom(env) {
  const configured = String(env.ALLOWED_ORIGIN || "").trim();
  if (!configured) return "";
  try {
    const url = new URL(configured);
    if (!["https:", "http:"].includes(url.protocol) || url.pathname !== "/" ||
        url.username || url.password || url.search || url.hash) return "";
    return url.origin;
  } catch {
    return "";
  }
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Authorization, Content-Type, Range, X-Campaign-Client",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, Content-Type",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Vary": "Origin"
  };
}

function jsonResponse(body, status, origin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders
    }
  });
}

function firestorePrivate(document) {
  const value = document?.fields?.private;
  return value?.booleanValue === true || String(value?.stringValue || "").toLowerCase() === "true";
}

function allowedAssetHosts(env) {
  return new Set(String(env.ALLOWED_ASSET_HOSTS || "")
    .split(",")
    .map(host => host.trim().toLowerCase())
    .filter(Boolean));
}

function safeAssetHostname(hostname) {
  const normalized = hostname.toLowerCase();
  const isIpAddress = normalized.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized);
  return normalized !== "localhost" && !normalized.endsWith(".localhost") && !isIpAddress;
}

function mediaHostsFromCampaign(campaign) {
  const hosts = new Set();
  function visit(value, field = "") {
    if (Array.isArray(value)) {
      value.forEach(item => visit(item));
      return;
    }
    if (value && typeof value === "object") {
      Object.entries(value).forEach(([key, child]) => visit(child, key));
      return;
    }
    if (typeof value !== "string" || !MEDIA_URL_FIELDS.has(field)) return;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
          safeAssetHostname(url.hostname)) hosts.add(url.hostname.toLowerCase());
    } catch {
      return;
    }
  }
  visit(campaign);
  return [...hosts].sort();
}

function tokenPositionUpdates(previous, next) {
  if (!previous || !Array.isArray(previous.PAGINAS) || !Array.isArray(next.PAGINAS)) return null;
  const withoutPositions = campaign => {
    const copy = JSON.parse(JSON.stringify(campaign));
    copy.PAGINAS.forEach(page => {
      if (page && page.tipo === "mapa_3d" && Array.isArray(page.tokens)) page.tokens.forEach(token => {
        if (!token || typeof token !== "object") return;
        delete token.x;
        delete token.z;
      });
    });
    return JSON.stringify(copy);
  };
  if (withoutPositions(previous) !== withoutPositions(next)) return null;

  const updates = [];
  next.PAGINAS.filter(page => page && page.tipo === "mapa_3d" && Array.isArray(page.tokens)).forEach(page => {
    const previousPage = previous.PAGINAS.find(item => item && item.id === page.id);
    if (!previousPage || !Array.isArray(previousPage.tokens)) return;
    page.tokens.forEach(token => {
      if (!token || typeof token !== "object") return;
      const key = token.participanteId || token.id;
      const oldToken = previousPage.tokens.find(item => item && (item.participanteId || item.id) === key);
      const x = Number(token.x);
      const z = Number(token.z);
      if (!key || !oldToken || !Number.isFinite(x) || !Number.isFinite(z) ||
          (Number(oldToken.x) === x && Number(oldToken.z) === z)) return;
      updates.push({ pageId: page.id, participantId: String(key), x, z });
    });
  });
  return updates.length ? updates : null;
}

function isAllowedMediaType(value) {
  const type = String(value || "").split(";")[0].trim().toLowerCase();
  return MEDIA_TYPES.some(prefix => type.startsWith(prefix)) || BINARY_MEDIA_TYPES.has(type);
}

function bytesToBase64Url(bytes) {
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function signSession(payload, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return `${body}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function verifySession(request, secret) {
  const token = (request.headers.get("Authorization") || "").match(/^Bearer (.+)$/)?.[1];
  if (!token || !secret) return false;
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length) return false;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(body)));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, base64UrlToBytes(signature), new TextEncoder().encode(body));
    return valid && payload.user === "Mestre" && Number(payload.exp) > Date.now();
  } catch {
    return false;
  }
}

async function handleMasterLogin(request, env, origin) {
  if (!env.MASTER_PASSWORD || !env.SESSION_SECRET) {
    return jsonResponse({ error: "Configure os segredos MASTER_PASSWORD e SESSION_SECRET no Worker." }, 503, origin);
  }
  const room = env.CAMPAIGN_ROOM.get(env.CAMPAIGN_ROOM.idFromName("campaign"));
  const ip = String(request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 64);
  const rateLimitUrl = new URL(`https://campaign-room/auth/check?ip=${encodeURIComponent(ip)}`);
  const rateCheck = await room.fetch(new Request(rateLimitUrl));
  if (rateCheck.status === 429) return jsonResponse({ error: "Muitas tentativas de login. Aguarde 15 minutos e tente novamente." }, 429, origin);
  let body;
  try {
    body = await request.json();
  } catch {
    await room.fetch(new Request(`https://campaign-room/auth/failure?ip=${encodeURIComponent(ip)}`, { method: "POST" }));
    return jsonResponse({ error: "Corpo JSON inválido." }, 400, origin);
  }
  if (body?.username !== "Mestre" || typeof body.password !== "string" || body.password !== env.MASTER_PASSWORD) {
    await room.fetch(new Request(`https://campaign-room/auth/failure?ip=${encodeURIComponent(ip)}`, { method: "POST" }));
    return jsonResponse({ error: "Identificação ou senha do Mestre inválida." }, 401, origin);
  }
  await room.fetch(new Request(`https://campaign-room/auth/reset?ip=${encodeURIComponent(ip)}`, { method: "POST" }));
  const token = await signSession({ user: "Mestre", exp: Date.now() + 8 * 60 * 60 * 1000 }, env.SESSION_SECRET);
  return jsonResponse({ token }, 200, origin);
}

async function handleSheet(request, env, origin) {
  if (!env.FIREBASE_API_KEY) return jsonResponse({ error: "Worker sem FIREBASE_API_KEY." }, 500, origin);
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!CHARACTER_ID.test(id)) return jsonResponse({ error: "ID de ficha inválido." }, 400, origin);
  const documentUrl = new URL(
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${encodeURIComponent(DATABASE)}/documents/${COLLECTION}/${encodeURIComponent(id)}`
  );
  documentUrl.searchParams.set("key", env.FIREBASE_API_KEY);
  let upstream;
  try {
    upstream = await fetch(documentUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error"
    });
  } catch {
    return jsonResponse({ error: "Não foi possível consultar a ficha pública no Firestore." }, 502, origin);
  }
  if (upstream.status === 404) return jsonResponse({ error: "Ficha não encontrada." }, 404, origin);
  if (upstream.status === 401 || upstream.status === 403) {
    return jsonResponse({ error: "O Firestore não autorizou a leitura desta ficha pública." }, 403, origin);
  }
  if (!upstream.ok) return jsonResponse({ error: `O Firestore respondeu com HTTP ${upstream.status}.` }, 502, origin);

  const contentLength = Number(upstream.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > 1024 * 1024) {
    return jsonResponse({ error: "A ficha excede o limite de tamanho permitido." }, 413, origin);
  }
  let document;
  try {
    document = await upstream.json();
  } catch {
    return jsonResponse({ error: "O Firestore retornou JSON inválido." }, 502, origin);
  }
  if (!document?.fields) return jsonResponse({ error: "O Firestore não retornou uma ficha válida." }, 502, origin);
  if (firestorePrivate(document)) return jsonResponse({ error: "Esta ficha está marcada como privada." }, 403, origin);
  return jsonResponse(document, 200, origin);
}

async function handleAsset(request, env, origin, campaignHosts = []) {
  const requestUrl = new URL(request.url);
  const source = requestUrl.searchParams.get("url");
  if (!source) return jsonResponse({ error: "Informe a URL HTTPS da mídia." }, 400, origin);

  let assetUrl;
  try {
    assetUrl = new URL(source);
  } catch {
    return jsonResponse({ error: "URL de mídia inválida." }, 400, origin);
  }
  const hostAllowlist = allowedAssetHosts(env);
  const hostname = assetUrl.hostname.toLowerCase();
  if (assetUrl.protocol !== "https:" || assetUrl.username || assetUrl.password || assetUrl.port ||
      !safeAssetHostname(hostname) || (!hostAllowlist.has(hostname) && !campaignHosts.includes(hostname))) {
    return jsonResponse({ error: "O domínio da mídia não está na lista permitida do Worker." }, 403, origin);
  }

  const range = request.headers.get("Range");
  if (range && !/^bytes=\d*-\d*$/.test(range)) {
    return jsonResponse({ error: "Intervalo de mídia inválido." }, 416, origin);
  }
  const headers = { Accept: "image/*,audio/*,video/*,model/gltf-binary,model/gltf+json,application/octet-stream" };
  if (range) headers.Range = range;
  let upstream;
  try {
    upstream = await fetch(assetUrl, { method: "GET", headers, redirect: "error" });
  } catch {
    return jsonResponse({ error: "O servidor da mídia não pôde ser acessado pelo Worker." }, 502, origin);
  }
  if (upstream.status === 416) {
    const responseHeaders = { ...corsHeaders(origin), "Cache-Control": "no-store" };
    const contentRange = upstream.headers.get("Content-Range");
    if (contentRange) responseHeaders["Content-Range"] = contentRange;
    return new Response(null, { status: 416, headers: responseHeaders });
  }
  if (![200, 206].includes(upstream.status)) {
    return jsonResponse({ error: `O servidor da mídia respondeu com HTTP ${upstream.status}.` }, 502, origin);
  }

  const contentType = upstream.headers.get("Content-Type") || "";
  if (!isAllowedMediaType(contentType)) {
    return jsonResponse({ error: "O tipo de conteúdo não é permitido pelo proxy de mídia." }, 415, origin);
  }
  const contentLength = Number(upstream.headers.get("Content-Length"));
  const maxBytes = Number(env.ASSET_MAX_BYTES) || DEFAULT_MAX_ASSET_BYTES;
  if (!Number.isFinite(contentLength) || contentLength < 0) {
    return jsonResponse({ error: "O servidor da mídia não informou um tamanho verificável." }, 502, origin);
  }
  if (contentLength > maxBytes) {
    return jsonResponse({ error: "A mídia excede o limite de tamanho do Worker." }, 413, origin);
  }

  const responseHeaders = {
    ...corsHeaders(origin),
    "Cache-Control": "public, max-age=3600",
    "Content-Type": contentType,
    "Content-Length": String(contentLength)
  };
  for (const header of ["Accept-Ranges", "Content-Range"]) {
    const value = upstream.headers.get(header);
    if (value) responseHeaders[header] = value;
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

export class CampaignRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async webSocketMessage(socket, message) {
    if (typeof message !== "string" || message.length > 1024) return;
    let data;
    try { data = JSON.parse(message); } catch { return; }

    if (data.type === "authenticate-player" && typeof data.username === "string" &&
        typeof data.participantId === "string") {
      const campaign = await this.state.storage.get("campaign");
      const agent = campaign?.AGENTES?.find(item =>
        item.id === data.participantId && item.nome === data.username);
      if (!campaign?.USUARIOS_PERMITIDOS?.includes(data.username) ||
          data.username === "Mestre" || !agent) {
        socket.close(1008, "Identidade de jogador inválida.");
        return;
      }
      socket.serializeAttachment({
        master: false,
        username: data.username,
        participantId: data.participantId,
        lastFlashlightUpdateAt: 0
      });
      socket.send(JSON.stringify({ type: "player-authenticated", participantId: data.participantId }));
      return;
    }

    if (data.type === "authenticate" && typeof data.token === "string") {
      const request = new Request("https://campaign-room/auth", {
        headers: { Authorization: `Bearer ${data.token}` }
      });
      if (!await verifySession(request, this.env.SESSION_SECRET)) {
        socket.close(1008, "Autenticação do Mestre inválida.");
        return;
      }
      socket.serializeAttachment({
        master: true,
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
        lastTokenUpdateAt: 0
      });
      socket.send(JSON.stringify({ type: "live-authenticated" }));
      return;
    }

    const attachment = socket.deserializeAttachment();
    const authenticated = attachment?.master === true &&
      Number.isFinite(attachment.expiresAt) && attachment.expiresAt > Date.now();
    const playerAuthenticated = attachment?.master === false &&
      typeof attachment.username === "string" && typeof attachment.participantId === "string";
    if (data.type === "flashlight-toggle" && (authenticated || playerAuthenticated)) {
      if (typeof data.pageId !== "string" || !data.pageId || data.pageId.length > 128 ||
          typeof data.participantId !== "string" || data.participantId.length > 128 ||
          typeof data.active !== "boolean") return;
      if (playerAuthenticated && data.participantId !== attachment.participantId) {
        socket.close(1008, "Jogador só pode controlar a própria lanterna.");
        return;
      }
      const now = Date.now();
      if (now - (Number(attachment.lastFlashlightUpdateAt) || 0) < MIN_TOKEN_BROADCAST_INTERVAL_MS) return;
      const campaign = await this.state.storage.get("campaign");
      const agent = campaign?.AGENTES?.find(item => item.id === data.participantId);
      const page = campaign?.PAGINAS?.find(item => item.id === data.pageId && item.tipo === "mapa_3d");
      if (!agent || (playerAuthenticated && agent.nome !== attachment.username) || !page) return;
      page.tokens ||= [];
      let token = page.tokens.find(item => item.participanteId === data.participantId);
      if (!token) {
        if (!Number.isFinite(data.x) || !Number.isFinite(data.z) ||
            Math.abs(data.x) > 10000 || Math.abs(data.z) > 10000) return;
        token = {
          participanteId: data.participantId,
          x: data.x,
          z: data.z,
          cor: "#79b58a",
          luzRaio: 0
        };
        page.tokens.push(token);
      }
      token.lanterna = { ...(token.lanterna || {}), ativa: data.active };
      await this.state.storage.put("campaign", campaign);
      attachment.lastFlashlightUpdateAt = now;
      socket.serializeAttachment(attachment);
      const update = JSON.stringify({
        type: "flashlight-toggle",
        pageId: data.pageId,
        participantId: data.participantId,
        active: data.active
      });
      this.state.getWebSockets().forEach(client => {
        if (client === socket) return;
        try { client.send(update); }
        catch { client.close(1011, "Falha ao transmitir estado da lanterna."); }
      });
      return;
    }
    if (data.type === "handout-present" || data.type === "handout-close") {
      if (!authenticated) {
        socket.close(1008, "Autenticação do Mestre necessária para transmitir handouts.");
        return;
      }
      let handoutId;
      if (data.type === "handout-present") {
        if (typeof data.handoutId !== "string" || !data.handoutId || data.handoutId.length > 128) return;
        const campaign = await this.state.storage.get("campaign");
        const handout = campaign?.HANDOUTS?.find(item => item.id === data.handoutId);
        if (!handout) return;
        await this.state.storage.put("active-handout", data.handoutId);
        campaign.SESSION_STATE ||= {};
        const released = Array.isArray(campaign.SESSION_STATE.releasedHandouts)
          ? campaign.SESSION_STATE.releasedHandouts
          : [];
        if (!released.includes(data.handoutId)) {
          campaign.SESSION_STATE.releasedHandouts = [...released, data.handoutId].slice(-500);
          await this.state.storage.put("campaign", campaign);
        }
        handoutId = data.handoutId;
      } else {
        await this.state.storage.delete("active-handout");
      }
      const update = JSON.stringify(data.type === "handout-present"
        ? { type: "handout-present", handoutId }
        : { type: "handout-close" });
      this.state.getWebSockets().forEach(client => {
        if (client === socket) return;
        try { client.send(update); }
        catch { client.close(1011, "Falha ao transmitir handout."); }
      });
      return;
    }
    if (data.type !== "token-position" || !authenticated) {
      if (data.type === "token-position") socket.close(1008, "Autenticação do Mestre necessária.");
      return;
    }
    if (typeof data.pageId !== "string" || !data.pageId || data.pageId.length > 128 ||
        typeof data.participantId !== "string" || !data.participantId || data.participantId.length > 128 ||
        !Number.isFinite(data.x) || !Number.isFinite(data.z) ||
        Math.abs(data.x) > 10000 || Math.abs(data.z) > 10000) return;

    const now = Date.now();
    if (now - (Number(attachment.lastTokenUpdateAt) || 0) < MIN_TOKEN_BROADCAST_INTERVAL_MS) return;
    attachment.lastTokenUpdateAt = now;
    socket.serializeAttachment(attachment);
    const update = JSON.stringify({
      type: "token-position",
      pageId: data.pageId,
      participantId: data.participantId,
      x: data.x,
      z: data.z
    });
    this.state.getWebSockets().forEach(client => {
      if (client === socket) return;
      try { client.send(update); }
      catch { client.close(1011, "Falha ao transmitir posição do token."); }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const headers = origin === this.env.ALLOWED_ORIGIN
      ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" }
      : {};
    if (url.pathname === "/auth/check" && request.method === "GET") {
      const failures = (await this.state.storage.get(`auth:${url.searchParams.get("ip") || "unknown"}`) || [])
        .filter(timestamp => timestamp > Date.now() - 15 * 60 * 1000);
      return Response.json({ allowed: failures.length < 5 }, { status: failures.length < 5 ? 200 : 429 });
    }
    if (url.pathname === "/auth/failure" && request.method === "POST") {
      const ip = url.searchParams.get("ip") || "unknown";
      const key = `auth:${ip}`;
      const failures = (await this.state.storage.get(key) || []).filter(timestamp => timestamp > Date.now() - 15 * 60 * 1000);
      failures.push(Date.now());
      await this.state.storage.put(key, failures);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/auth/reset" && request.method === "POST") {
      await this.state.storage.delete(`auth:${url.searchParams.get("ip") || "unknown"}`);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/campaign" && request.method === "GET") {
      const campaign = await this.state.storage.get("campaign");
      if (!campaign) return new Response(JSON.stringify({ error: "Campanha ainda não publicada." }), {
        status: 404,
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8" }
      });
      return new Response(JSON.stringify({ campaign }), {
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    if (url.pathname === "/handout/active" && request.method === "GET") {
      const requestedId = url.searchParams.get("id");
      const activeId = await this.state.storage.get("active-handout");
      if (!requestedId || requestedId !== activeId) {
        return Response.json({ error: "Nenhum handout ativo com esse identificador." }, {
          status: 404,
          headers: { ...headers, "Cache-Control": "no-store" }
        });
      }
      const campaign = await this.state.storage.get("campaign");
      const handout = campaign?.HANDOUTS?.find(item => item.id === activeId);
      if (!handout) {
        return Response.json({ error: "O handout ativo não existe mais na campanha." }, {
          status: 404,
          headers: { ...headers, "Cache-Control": "no-store" }
        });
      }
      return Response.json({ handout }, {
        headers: { ...headers, "Cache-Control": "no-store" }
      });
    }
    if (url.pathname === "/asset-hosts" && request.method === "GET") {
      const campaign = await this.state.storage.get("campaign");
      return Response.json({ hosts: mediaHostsFromCampaign(campaign) }, {
        headers: { "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === "/campaign" && request.method === "PUT") {
      let campaign;
      try {
        const body = await request.text();
        if (new TextEncoder().encode(body).byteLength > 4 * 1024 * 1024) {
          return new Response(JSON.stringify({ error: "A campanha excede o limite de publicação (4 MiB)." }), {
            status: 413,
            headers: { ...headers, "Content-Type": "application/json; charset=utf-8" }
          });
        }
        campaign = JSON.parse(body);
      } catch {
        return new Response(JSON.stringify({ error: "Corpo JSON inválido." }), {
          status: 400,
          headers: { ...headers, "Content-Type": "application/json; charset=utf-8" }
        });
      }
      if (!campaign || typeof campaign !== "object" || !Array.isArray(campaign.PAGINAS) ||
          !Array.isArray(campaign.AGENTES) || !Array.isArray(campaign.USUARIOS_PERMITIDOS) ||
          !campaign.USUARIOS_PERMITIDOS.includes("Mestre")) {
        return new Response(JSON.stringify({ error: "Configuração de campanha inválida." }), {
          status: 400,
          headers: { ...headers, "Content-Type": "application/json; charset=utf-8" }
        });
      }
      delete campaign.SENHA_MESTRE;
      const previousCampaign = await this.state.storage.get("campaign");
      await this.state.storage.put("campaign", campaign);
      await this.state.storage.put("asset-hosts", mediaHostsFromCampaign(campaign));
      const revision = Date.now();
      const publisherId = String(request.headers.get("X-Campaign-Client") || "").slice(0, 128);
      const positionUpdates = tokenPositionUpdates(previousCampaign, campaign);
      const message = JSON.stringify(positionUpdates
        ? { type: "token-positions", revision, publisherId, updates: positionUpdates }
        : { type: "campaign-updated", revision, publisherId });
      this.state.getWebSockets().forEach(socket => {
        try { socket.send(message); } catch { socket.close(1011, "Falha ao notificar atualização"); }
      });
      return new Response(JSON.stringify({ saved: true, revision }), {
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === "/campaign/live" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client, headers });
    }
    return new Response("Rota não encontrada.", { status: 404, headers });
  }
}

export default {
  async fetch(request, env) {
    const allowedOrigin = allowedOriginFrom(env);
    if (!allowedOrigin) return new Response("Worker sem ALLOWED_ORIGIN válido.", { status: 500 });
    const origin = request.headers.get("Origin");
    const pathname = new URL(request.url).pathname;
    const originRequired = pathname !== "/api/asset";
    if ((origin && origin !== allowedOrigin) || (!origin && originRequired)) {
      return new Response("Origem não permitida.", { status: 403 });
    }

    if (request.method === "OPTIONS") {
      if (!origin) return new Response("Origem não permitida.", { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) });
    }
    if (pathname === "/api/master-login" && request.method === "POST") return handleMasterLogin(request, env, allowedOrigin);
    if (pathname === "/api/campaign" && request.method === "GET") {
      const id = env.CAMPAIGN_ROOM.idFromName("campaign");
      const roomRequest = new Request("https://campaign-room/campaign", { headers: { Origin: allowedOrigin } });
      const response = await env.CAMPAIGN_ROOM.get(id).fetch(roomRequest);
      if (!response.ok) return response;
      const authenticatedMaster = await verifySession(request, env.SESSION_SECRET);
      if (request.headers.has("Authorization") && !authenticatedMaster) {
        return jsonResponse({ error: "Sessão do Mestre inválida ou expirada. Entre novamente." }, 401, allowedOrigin);
      }
      if (authenticatedMaster) return response;
      const result = await response.json();
      if (result.campaign && typeof result.campaign === "object") {
        delete result.campaign.HANDOUTS;
        if (result.campaign.SESSION_STATE && typeof result.campaign.SESSION_STATE === "object") {
          delete result.campaign.SESSION_STATE.releasedHandouts;
        }
      }
      return jsonResponse(result, response.status, allowedOrigin);
    }
    if (pathname === "/api/handout/active" && request.method === "GET") {
      const id = env.CAMPAIGN_ROOM.idFromName("campaign");
      const roomUrl = new URL("https://campaign-room/handout/active");
      roomUrl.search = new URL(request.url).search;
      const roomRequest = new Request(roomUrl, { headers: { Origin: allowedOrigin } });
      return env.CAMPAIGN_ROOM.get(id).fetch(roomRequest);
    }
    if (pathname === "/api/campaign" && request.method === "PUT") {
      if (!await verifySession(request, env.SESSION_SECRET)) {
        return jsonResponse({ error: "Sessão do Mestre inválida ou expirada. Entre novamente." }, 401, allowedOrigin);
      }
      const contentLength = Number(request.headers.get("Content-Length"));
      if (Number.isFinite(contentLength) && contentLength > 4 * 1024 * 1024) {
        return jsonResponse({ error: "A campanha excede o limite de publicação (4 MiB)." }, 413, allowedOrigin);
      }
      const id = env.CAMPAIGN_ROOM.idFromName("campaign");
      return env.CAMPAIGN_ROOM.get(id).fetch("https://campaign-room/campaign", request);
    }
    if (pathname === "/api/campaign/live" && request.method === "GET" &&
        request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const id = env.CAMPAIGN_ROOM.idFromName("campaign");
      const liveUrl = new URL("https://campaign-room/campaign/live");
      return env.CAMPAIGN_ROOM.get(id).fetch(new Request(liveUrl, request));
    }
    if (request.method !== "GET") return jsonResponse({ error: "Método não permitido." }, 405, allowedOrigin);
    if (pathname === "/api/cris-sheet") return handleSheet(request, env, allowedOrigin);
    if (pathname === "/api/asset") {
      const id = env.CAMPAIGN_ROOM.idFromName("campaign");
      let hostResponse;
      try {
        hostResponse = await env.CAMPAIGN_ROOM.get(id).fetch("https://campaign-room/asset-hosts");
      } catch {
        return jsonResponse({ error: "Não foi possível consultar os hosts de mídia autorizados pela campanha." }, 502, allowedOrigin);
      }
      if (!hostResponse.ok) {
        return jsonResponse({ error: "O Worker não conseguiu carregar os hosts de mídia da campanha." }, 502, allowedOrigin);
      }
      let campaignHosts;
      try {
        const result = await hostResponse.json();
        if (!Array.isArray(result.hosts) || !result.hosts.every(host => typeof host === "string")) {
          throw new TypeError("Lista de hosts inválida.");
        }
        campaignHosts = result.hosts;
      } catch {
        return jsonResponse({ error: "O Worker retornou uma lista de hosts de mídia inválida." }, 502, allowedOrigin);
      }
      return handleAsset(request, env, allowedOrigin, campaignHosts);
    }
    return jsonResponse({ error: "Rota não encontrada." }, 404, allowedOrigin);
  }
};
