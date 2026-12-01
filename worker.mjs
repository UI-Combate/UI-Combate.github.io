const PROJECT_ID = "cris-ordem-paranormal";
const DATABASE = "(default)";
const COLLECTION = "characters";
const CHARACTER_ID = /^[A-Za-z0-9_-]+$/;
const DEFAULT_MAX_ASSET_BYTES = 64 * 1024 * 1024;
const MEDIA_TYPES = ["image/", "audio/", "video/"];
const BINARY_MEDIA_TYPES = new Set([
  "application/octet-stream",
  "application/json",
  "model/gltf-binary",
  "model/gltf+json"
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
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Content-Type, Range",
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

function isAllowedMediaType(value) {
  const type = String(value || "").split(";")[0].trim().toLowerCase();
  return MEDIA_TYPES.some(prefix => type.startsWith(prefix)) || BINARY_MEDIA_TYPES.has(type);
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

async function handleAsset(request, env, origin) {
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
  const isIpAddress = hostname.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
  if (assetUrl.protocol !== "https:" || assetUrl.username || assetUrl.password || assetUrl.port ||
      hostname === "localhost" || hostname.endsWith(".localhost") || isIpAddress ||
      !hostAllowlist.has(hostname)) {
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
    if (request.method !== "GET") return jsonResponse({ error: "Método não permitido." }, 405, allowedOrigin);

    if (pathname === "/api/cris-sheet") return handleSheet(request, env, allowedOrigin);
    if (pathname === "/api/asset") return handleAsset(request, env, allowedOrigin);
    return jsonResponse({ error: "Rota não encontrada." }, 404, allowedOrigin);
  }
};
