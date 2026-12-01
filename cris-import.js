(function (root) {
  "use strict";

  const PROJECT_ID = "cris-ordem-paranormal";
  const FIRESTORE_DATABASE = "(default)";
  const CHARACTER_COLLECTION = "characters";
  const OMITTED_TEXT_FIELDS = /description|descricao|effect|efeito|text|texto|content|conteudo|rule|regra|detail|detalhe/i;

  function parsePublicCrisUrl(value) {
    let url;
    try {
      url = new URL(String(value || "").trim());
    } catch {
      throw new TypeError("Informe um link público válido do C.R.I.S.");
    }
    if (url.protocol !== "https:" || !["crisordemparanormal.com", "www.crisordemparanormal.com"].includes(url.hostname)) {
      throw new TypeError("A importação aceita somente links HTTPS de crisordemparanormal.com.");
    }
    const match = url.pathname.match(/^\/agente\/([A-Za-z0-9_-]+)\/?$/);
    if (!match) throw new TypeError("O link precisa apontar para uma ficha no formato /agente/ID.");
    return { id: match[1], url: `https://crisordemparanormal.com/agente/${match[1]}` };
  }

  function decodeFirestoreValue(value) {
    if (!value || typeof value !== "object") return null;
    if (Object.prototype.hasOwnProperty.call(value, "stringValue")) return value.stringValue;
    if (Object.prototype.hasOwnProperty.call(value, "integerValue")) return Number(value.integerValue);
    if (Object.prototype.hasOwnProperty.call(value, "doubleValue")) return Number(value.doubleValue);
    if (Object.prototype.hasOwnProperty.call(value, "booleanValue")) return value.booleanValue;
    if (Object.prototype.hasOwnProperty.call(value, "timestampValue")) return value.timestampValue;
    if (Object.prototype.hasOwnProperty.call(value, "referenceValue")) return value.referenceValue;
    if (Object.prototype.hasOwnProperty.call(value, "nullValue")) return null;
    if (value.arrayValue) return (value.arrayValue.values || []).map(decodeFirestoreValue);
    if (value.mapValue) return decodeFirestoreFields(value.mapValue.fields || {});
    return null;
  }

  function decodeFirestoreFields(fields) {
    return Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, decodeFirestoreValue(value)]));
  }

  function numberOrZero(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  }

  function finiteNumberOrZero(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function requiredNumber(fields, name) {
    const number = Number(fields[name]);
    if (fields[name] === undefined || fields[name] === null ||
        (typeof fields[name] === "string" && !fields[name].trim()) || !Number.isFinite(number) || number < 0) {
      throw new TypeError(`A ficha não contém um valor válido para ${name}.`);
    }
    return number;
  }

  function parseNex(value) {
    const match = String(value || "").match(/\d+(?:[.,]\d+)?/);
    return match ? numberOrZero(match[0].replace(",", ".")) : 0;
  }

  function cleanRecord(record) {
    if (typeof record === "string" && record.trim()) return { nome: record.trim() };
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const name = String(record.name || record.nome || record.itemName || record.item_name ||
      (record.item && (record.item.name || record.item.nome)) || "").trim();
    if (!name) return null;
    const safe = { nome: name };
    Object.entries(record).forEach(([key, value]) => {
      if (key === "name" || key === "nome" || OMITTED_TEXT_FIELDS.test(key)) return;
      if (typeof value === "number" || typeof value === "boolean" ||
          (typeof value === "string" && value.length <= 180)) safe[key] = value;
    });
    return safe;
  }

  function nameList(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map(item => {
      if (typeof item === "string") return item.trim();
      if (item && typeof item === "object") return String(item.name || item.nome || "").trim();
      return "";
    }).filter(Boolean))];
  }

  function mapInventory(value) {
    if (!Array.isArray(value)) return [];
    return value.map(item => {
      const clean = cleanRecord(item);
      if (!clean) return null;
      const quantity = numberOrZero(item.quantity ?? item.amount ?? item.count ?? item.quantidade) || 1;
      const weight = numberOrZero(item.weight ?? item.peso ?? (item.item && item.item.weight));
      return { nome: clean.nome, quantidade: quantity, peso: weight };
    }).filter(Boolean);
  }

  function mapResistanceMap(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([name, amount]) => {
      const number = Number(amount);
      return name.trim() && Number.isFinite(number) && number >= 0 ? [[name.trim(), number]] : [];
    }));
  }

  function mapPublicCharacter(fields, source) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new TypeError("A ficha pública não contém dados reconhecíveis.");
    if (fields.private === true) throw new Error("Esta ficha está marcada como privada no C.R.I.S.");
    const currentPv = requiredNumber(fields, "currentPv");
    const maxPv = requiredNumber(fields, "maxPv");
    const currentPe = requiredNumber(fields, "currentPe");
    const maxPe = requiredNumber(fields, "maxPe");
    const currentSan = requiredNumber(fields, "currentSan");
    const maxSan = requiredNumber(fields, "maxSan");
    const rawAttributes = fields.attributes && typeof fields.attributes === "object" ? fields.attributes : {};
    const skills = (Array.isArray(fields.skills) ? fields.skills : []).map(skill => {
      if (!skill || typeof skill !== "object") return null;
      const name = String(skill.name || skill.nome || "").trim();
      if (!name) return null;
      return {
        nome: name,
        atributo: String(skill.attribute || skill.atributo || ""),
        bonus: finiteNumberOrZero(skill.bonus) + finiteNumberOrZero(skill.otherBonus),
        treinamento: String(skill.trainingDegree || skill.treinamento || "")
      };
    }).filter(Boolean);
    const profile = {
      id: source.id,
      url: source.url,
      nome: String(fields.name || "Personagem C.R.I.S."),
      jogador: String(fields.player || ""),
      origem: String(fields.backgroundName || ""),
      classe: String(fields.className || ""),
      nex: parseNex(fields.nex || fields.nexString),
      pvAtual: currentPv,
      pvMax: maxPv,
      peAtual: currentPe,
      peMax: maxPe,
      pePorTurno: parseNex(fields.peTurn),
      sanAtual: currentSan,
      sanMax: maxSan,
      defesa: numberOrZero(fields.evade) + numberOrZero(fields.bonusDefense) + numberOrZero(fields.protectionDefense),
      esquiva: numberOrZero(fields.evade),
      bloqueio: numberOrZero(fields.block),
      movimento: numberOrZero(fields.movement),
      pesoAtual: numberOrZero(fields.currentLoad),
      pesoMax: numberOrZero(fields.maxLoad),
      atributos: {
        forca: numberOrZero(rawAttributes.str),
        agilidade: numberOrZero(rawAttributes.dex),
        inteligencia: numberOrZero(rawAttributes.int),
        presenca: numberOrZero(rawAttributes.pre),
        vigor: numberOrZero(rawAttributes.con)
      },
      pericias: skills,
      ataques: (Array.isArray(fields.attacks) ? fields.attacks : []).map(cleanRecord).filter(Boolean),
      habilidades: (Array.isArray(fields.powers) ? fields.powers : []).map(cleanRecord).filter(Boolean),
      rituais: (Array.isArray(fields.rituals) ? fields.rituals : []).map(cleanRecord).filter(Boolean),
      inventario: mapInventory(fields.inventory),
      resistencias: mapResistanceMap(fields.resistencias),
      resistenciasTexto: String(fields.resistances || ""),
      imunidades: nameList(fields.imunidades),
      vulnerabilidades: nameList(fields.vulnerabilidades),
      protecao: String(fields.currentProtection || ""),
      proficiencias: String(fields.proficiencies || "")
    };
    if (profile.pvAtual > profile.pvMax && profile.pvMax > 0) profile.pvAtual = profile.pvMax;
    if (profile.peAtual > profile.peMax && profile.peMax > 0) profile.peAtual = profile.peMax;
    if (profile.sanAtual > profile.sanMax && profile.sanMax > 0) profile.sanAtual = profile.sanMax;
    return profile;
  }

  function normalizeProxyBase(value) {
    let url;
    try {
      url = new URL(String(value || "").trim());
    } catch {
      throw new TypeError("CRIS_API_PROXY_URL precisa ser a URL HTTPS do Cloudflare Worker.");
    }
    const localDevelopment = ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(localDevelopment && url.protocol === "http:")) ||
        url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
      throw new TypeError("CRIS_API_PROXY_URL precisa apontar para a raiz HTTPS do Worker.");
    }
    return url.origin;
  }

  async function fetchPublicSheet(value, apiKey, fetchFunction = root.fetch && root.fetch.bind(root), proxyUrl = "") {
    const source = parsePublicCrisUrl(value);
    const proxyBase = String(proxyUrl || "").trim() ? normalizeProxyBase(proxyUrl) : "";
    if (!proxyBase && !String(apiKey || "").trim()) {
      throw new Error("Configure CRIS_PUBLIC_API_KEY ou CRIS_API_PROXY_URL em config.js para ativar a leitura pública.");
    }
    if (typeof fetchFunction !== "function") throw new Error("Este navegador não oferece suporte à leitura de fichas públicas.");
    const documentPath = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${encodeURIComponent(FIRESTORE_DATABASE)}/documents/${CHARACTER_COLLECTION}/${encodeURIComponent(source.id)}`;
    const requestUrl = proxyBase
      ? `${proxyBase}/api/cris-sheet?id=${encodeURIComponent(source.id)}`
      : `${documentPath}?key=${encodeURIComponent(apiKey)}`;
    let response;
    try {
      response = await fetchFunction(requestUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        mode: "cors",
        credentials: "omit"
      });
    } catch (error) {
      const route = proxyBase ? "Worker" : "rede/CORS";
      throw new Error(`Falha ao acessar a ficha pública (${route}): ${error.message}`);
    }
    if (response.status === 404) throw new Error("Ficha não encontrada. Confira o link público do C.R.I.S.");
    if (response.status === 401 || response.status === 403) throw new Error("O C.R.I.S. ou o Worker não autorizou a leitura; confira se a ficha é pública e se ALLOWED_ORIGIN está correto.");
    if (!response.ok) throw new Error(`${proxyBase ? "O Worker" : "O C.R.I.S."} respondeu com erro HTTP ${response.status}.`);
    const document = await response.json();
    if (!document || !document.fields) throw new Error("A resposta do C.R.I.S. não contém uma ficha válida.");
    return mapPublicCharacter(decodeFirestoreFields(document.fields), source);
  }

  const api = Object.freeze({ parsePublicCrisUrl, decodeFirestoreFields, mapPublicCharacter, fetchPublicSheet, normalizeProxyBase });
  root.CRISImport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
