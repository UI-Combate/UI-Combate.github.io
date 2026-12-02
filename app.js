(async () => {
  "use strict";

  let config = window.CRIS_CONFIG;
  if (!config || !Array.isArray(config.PAGINAS) || !Array.isArray(config.USUARIOS_PERMITIDOS)) {
    throw new Error("Configuração S.I.O.R. inválida. Verifique config.js.");
  }
  const campaignSync = {
    base: "", token: "", socket: null, error: "", reconnectTimer: null,
    autoPublishTimer: null, applyingRemote: false, loaded: false, ready: false,
    lastTokenBroadcastAt: 0, playerAuthenticated: false, pendingFlashlights: new Map(),
    clientId: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
  };
  const LIVE_TOKEN_BROADCAST_INTERVAL_MS = 100;
  const storageKeys = { status: "cris-agent-status-v1", sound: "cris-sound-enabled", protocol: "cris-home-protocol-v1" };
  const mapNameStorageKey = "cris-map-token-names-v1";
  if (String(config.CRIS_API_PROXY_URL || "").trim()) {
    try {
      campaignSync.base = window.CRISImport.normalizeProxyBase(config.CRIS_API_PROXY_URL);
      const response = await fetch(`${campaignSync.base}/api/campaign`, {
        headers: { Accept: "application/json" },
        credentials: "omit"
      });
      if (response.ok) {
        const result = await response.json();
        if (!result.campaign || typeof result.campaign !== "object") throw new Error("O Worker retornou uma campanha inválida.");
        Object.keys(config).forEach(key => delete config[key]);
        Object.assign(config, result.campaign, { CRIS_API_PROXY_URL: campaignSync.base });
        if (!Array.isArray(config.PAGINAS) || !Array.isArray(config.AGENTES) ||
            !Array.isArray(config.USUARIOS_PERMITIDOS) || !config.USUARIOS_PERMITIDOS.includes("Mestre")) {
          throw new Error("A campanha publicada não contém uma configuração válida.");
        }
        campaignSync.loaded = true;
        localStorage.setItem(storageKeys.status, JSON.stringify(Object.fromEntries(config.AGENTES.map(agent => [agent.id, agent]))));
      } else if (response.status !== 404) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
      }
    } catch (error) {
      campaignSync.error = `Não foi possível carregar a campanha publicada: ${error.message}`;
      console.error(campaignSync.error);
    }
  }

  const configProxyCache = new WeakMap();
  const configProxyTargets = new WeakMap();
  function makeReactiveConfig(value) {
    if (!value || typeof value !== "object" || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) return value;
    if (configProxyCache.has(value)) return configProxyCache.get(value);
    const proxy = new Proxy(value, {
      get(target, property, receiver) {
        return makeReactiveConfig(Reflect.get(target, property, receiver));
      },
      set(target, property, nextValue) {
        const rawValue = configProxyTargets.get(nextValue) || nextValue;
        const changed = !Object.is(target[property], rawValue);
        const result = Reflect.set(target, property, rawValue, target);
        if (result && changed) scheduleCampaignPublish();
        return result;
      },
      deleteProperty(target, property) {
        if (!Object.prototype.hasOwnProperty.call(target, property)) return true;
        const result = Reflect.deleteProperty(target, property);
        if (result) scheduleCampaignPublish();
        return result;
      }
    });
    configProxyCache.set(value, proxy);
    configProxyTargets.set(proxy, value);
    return proxy;
  }
  config = makeReactiveConfig(config);
  window.CRIS_CONFIG = config;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = config.PAGINAS;
  const isFocusedPage = page => ["mapa_3d", "modelo3d"].includes(page.tipo) || Boolean(page.origemDedicada);
  function ensureTerminalPage() {
    let terminalPage = pages.find(page => !isFocusedPage(page));
    if (!terminalPage) {
      let id = "terminal-recuperacao";
      let suffix = 1;
      while (pages.some(page => page.id === id)) id = `terminal-recuperacao-${suffix++}`;
      terminalPage = {
        id,
        tipo: "texto",
        titulo: "TERMINAL DE INVESTIGAÇÃO",
        subtitulo: "NÚCLEO DE OPERAÇÕES // ACESSO AUTORIZADO",
        conteudo: "<p>Bem-vindo ao S.I.O.R., <strong>{{usuario}}</strong>.</p><div class=\"callout\">Esta campanha não possui uma página inicial. Use o modo DEV para restaurar o conteúdo do terminal.</div>"
      };
      pages.unshift(terminalPage);
    }
    const defaultPage = pages.find(page => page.id === config.PAGINA_PADRAO);
    if (!defaultPage || isFocusedPage(defaultPage)) config.PAGINA_PADRAO = terminalPage.id;
  }
  ensureTerminalPage();
  config.HANDOUTS = Array.isArray(config.HANDOUTS) ? config.HANDOUTS : [];
  config.SESSION_STATE = config.SESSION_STATE && typeof config.SESSION_STATE === "object"
    ? config.SESSION_STATE
    : {};
  config.SESSOES = Array.isArray(config.SESSOES) ? config.SESSOES.map(item =>
    typeof item === "string" ? { id: `sessao-${item}`, nome: item, oculto: false } : item
  ).filter(item => item && typeof item.nome === "string") : [];
  config.SESSION_CANVAS = config.SESSION_CANVAS && typeof config.SESSION_CANVAS === "object" && !Array.isArray(config.SESSION_CANVAS)
    ? config.SESSION_CANVAS
    : {};
  const revealStorageKey = "cris-revealed-content-v1";
  const raidStorageKey = "cris-raid-plan-v1";
  const npcHistoryStorageKey = "cris-npc-response-history-v1";
  const sessionManager = new window.CRISTactics.SessaoManager({
    initialParticipants: config.PARTICIPANTES_SESSAO || []
  });
  const session = { user: null, master: false, pageId: null, previousPageId: null, imageSide: "frente", dev: false, builder: false, mapPlacingLight: false, unlocked: new Set(), sequence: [], patternVisited: new Set() };
  const sessionCanvasUi = { sessionId: "", connecting: false, selectedNodeId: "", drag: null, ignoreClick: false, pendingNodeId: null, message: "" };
  let historicoSamuel = [];
  let historicoVerissimo = [];
  let resumoMestreSamuel = "";
  let rulebookIndexing = false;
  let rulebookIndexController = null;
  let rulebookSources = [];
  let assistenteRpgAtivo = "samuel";
  let mensagemSamuelPendente = "";
  let requisicaoSamuel = null;
  const audio = { enabled: localStorage.getItem(storageKeys.sound) !== "false", context: null };
  const revealedContent = loadRevealedContent();
  if (Array.isArray(config.SESSION_STATE.revealedContent)) {
    revealedContent.clear();
    config.SESSION_STATE.revealedContent
      .filter(value => typeof value === "string")
      .forEach(value => revealedContent.add(value));
    localStorage.setItem(revealStorageKey, JSON.stringify([...revealedContent]));
  }
  if (Array.isArray(config.SESSION_STATE.unlockedPages)) {
    config.SESSION_STATE.unlockedPages
      .filter(value => typeof value === "string")
      .forEach(value => session.unlocked.add(value));
  }
  let raidPlan = loadRaidPlan();
  let npcResponseHistory = loadNpcResponseHistory();
  let currentNpcProposal = null;
  let pendingDamage = null;
  let pendingClueEdit = null;
  let pendingClueDelete = null;
  const dedicatedSources = new Map();
  const clueRegistry = new Map();
  const liveTokenPositions = new Map();
  let pendingHotspot = null;
  let pendingImagePage = null;
  let pendingCreatureBalance = null;
  let pendingCrisProfile = null;
  let pendingAudioEdit = null;
  let presentedHandoutId = null;
  let handoutZoom = 1;
  let physicsFrame = null;
  let mapRuntime = null;
  let sequenceTimeout = null;
  let sequenceCountdown = null;
  let agents;

  // Adaptador local: pode ser substituído por uma implementação Firebase/Supabase.
  const statusService = {
    load() {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKeys.status) || "{}");
        const configuredIds = new Set(config.AGENTES.map(agent => agent.id));
        const configured = config.AGENTES.map(agent => ({ ...agent, ...(saved[agent.id] || {}), inventario: (saved[agent.id] || {}).inventario || agent.inventario || [] }));
        const additional = Object.values(saved).filter(agent =>
          agent && typeof agent.id === "string" && agent.id && typeof agent.nome === "string" &&
          !configuredIds.has(agent.id)
        );
        return [...configured, ...additional];
      } catch (error) {
        console.error("Não foi possível ler o estado local dos agentes.", error);
        return config.AGENTES.map(agent => ({ ...agent }));
      }
    },
    save(nextAgents) {
      const state = Object.fromEntries(nextAgents.map(agent => [agent.id, agent]));
      localStorage.setItem(storageKeys.status, JSON.stringify(state));
      agents = nextAgents;
      if (session.master && campaignSync.token) config.AGENTES = nextAgents.map(agent => ({ ...agent }));
      renderAgents();
      const currentParticipants = sessionManager.getParticipantes();
      const syncedParticipants = currentParticipants.map(participant => {
        const agent = nextAgents.find(item => item.id === participant.id);
        return agent ? { ...participant, pvAtual: agent.pv, pvMax: agent.pvMax, peAtual: agent.pe, peMax: agent.peMax, sanAtual: agent.san, sanMax: agent.sanMax } : participant;
      });
      if (JSON.stringify(currentParticipants) !== JSON.stringify(syncedParticipants)) sessionManager.definirParticipantes(syncedParticipants);
    }
  };

  agents = loadAgents();
  const configuredParticipants = new Map((config.PARTICIPANTES_SESSAO || []).map(participant => [participant.id, participant]));
  sessionManager.definirParticipantes(sessionManager.getParticipantes().map(participant => {
    const defaults = configuredParticipants.get(participant.id) || {};
    const agent = agents.find(item => item.id === participant.id);
    const hasSheetContent = Boolean(participant.descricao) || Object.keys(participant.atributos || {}).length > 0 ||
      ["pericias", "ataques", "habilidades"].some(field => (participant[field] || []).length > 0);
    const fichaPersonalizada = participant.fichaPersonalizada || hasSheetContent;
    return {
      ...defaults,
      ...participant,
      motivacao: participant.motivacao || defaults.motivacao || "",
      temperamento: participant.temperamento || defaults.temperamento || "",
      fichaPersonalizada,
      descricao: fichaPersonalizada ? participant.descricao : defaults.descricao || participant.descricao,
      atributos: fichaPersonalizada ? participant.atributos : defaults.atributos || participant.atributos,
      pericias: fichaPersonalizada ? participant.pericias : defaults.pericias || participant.pericias,
      ataques: fichaPersonalizada ? participant.ataques : defaults.ataques || participant.ataques,
      habilidades: fichaPersonalizada ? participant.habilidades : defaults.habilidades || participant.habilidades,
      mochila: [...new Set([...(defaults.mochila || []), ...(participant.mochila || [])])],
      ...(agent ? { pvAtual: agent.pv, pvMax: agent.pvMax, peAtual: agent.pe, peMax: agent.peMax, sanAtual: agent.san, sanMax: agent.sanMax } : {})
    };
  }));
  function loadAgents() { return statusService.load(); }
  function loadSavedProtocol() {
    if (campaignSync.loaded) {
      config.PROTOCOLO_ATIVO ||= { titulo: "PROTOCOLO ATIVO", texto: "" };
      return;
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storageKeys.protocol) || "null");
      if (saved && typeof saved.titulo === "string" && typeof saved.texto === "string") config.PROTOCOLO_ATIVO = saved;
    } catch (error) {
      console.error("Não foi possível carregar o protocolo da página inicial.", error);
    }
    config.PROTOCOLO_ATIVO ||= { titulo: "PROTOCOLO ATIVO", texto: "" };
  }
  loadSavedProtocol();
  function loadRevealedContent() {
    try {
      const saved = JSON.parse(localStorage.getItem(revealStorageKey) || "[]");
      return new Set(Array.isArray(saved) ? saved.filter(value => typeof value === "string") : []);
    } catch (error) {
      console.error("Não foi possível carregar as informações reveladas.", error);
      return new Set();
    }
  }
  function loadRaidPlan() {
    try {
      const saved = JSON.parse(localStorage.getItem(raidStorageKey) || "null");
      if (!saved) return { local: "", dificuldade: "moderada", npcs: [] };
      if (typeof saved !== "object" || !Array.isArray(saved.npcs)) throw new TypeError("Plano de raid inválido.");
      return {
        local: typeof saved.local === "string" ? saved.local : "",
        dificuldade: window.CRISTactics.RAID_LEVELS[saved.dificuldade] ? saved.dificuldade : "moderada",
        npcs: saved.npcs.map(npc => {
          if (!npc || typeof npc.id !== "string" || typeof npc.nome !== "string" || !Number.isInteger(Number(npc.nex)) || Number(npc.nex) < 0 || Number(npc.nex) > 100) {
            throw new TypeError("Integrante inválido no plano de raid.");
          }
          return { id: npc.id, nome: npc.nome, nex: Number(npc.nex), enviado: npc.enviado !== false };
        })
      };
    } catch (error) {
      console.error("Não foi possível carregar o plano de raid salvo.", error);
      return { local: "", dificuldade: "moderada", npcs: [] };
    }
  }
  function loadNpcResponseHistory() {
    try {
      const saved = JSON.parse(localStorage.getItem(npcHistoryStorageKey) || "[]");
      if (!Array.isArray(saved)) throw new TypeError("Histórico de NPC inválido.");
      return saved.filter(item => item && typeof item.npc === "string" && typeof item.situacao === "string" &&
        typeof item.resultado === "string" && typeof item.horario === "string").slice(0, 8);
    } catch (error) {
      console.error("Não foi possível carregar o histórico de respostas dos NPCs.", error);
      return [];
    }
  }
  function saveRaidPlan() {
    localStorage.setItem(raidStorageKey, JSON.stringify(raidPlan));
  }
  function saveNpcResponseHistory() {
    localStorage.setItem(npcHistoryStorageKey, JSON.stringify(npcResponseHistory));
  }
  function secretKey(pageId, itemId) { return `${pageId}::${itemId}`; }
  function isSecretRevealed(pageId, itemId) { return revealedContent.has(secretKey(pageId, itemId)); }
  function canManageSecrets() { return session.master && session.dev; }
  function saveInvestigationProgress() {
    localStorage.setItem(revealStorageKey, JSON.stringify([...revealedContent]));
    if (!session.master) return;
    config.SESSION_STATE = {
      ...(config.SESSION_STATE || {}),
      revealedContent: [...revealedContent],
      unlockedPages: [...session.unlocked],
      releasedHandouts: Array.isArray(config.SESSION_STATE?.releasedHandouts)
        ? [...new Set(config.SESSION_STATE.releasedHandouts.filter(value => typeof value === "string"))]
        : []
    };
  }
  function scheduleCampaignPublish() {
    if (!campaignSync.ready || !session.master || !campaignSync.token || campaignSync.applyingRemote) return;
    clearTimeout(campaignSync.autoPublishTimer);
    setCampaignSyncMessage("ALTERAÇÕES DETECTADAS. SALVANDO PARA OS JOGADORES...");
    campaignSync.autoPublishTimer = setTimeout(async () => {
      try {
        await publishCampaign();
      } catch (error) {
        setCampaignSyncMessage(`FALHA NO SALVAMENTO AUTOMÁTICO: ${error.message}`);
      }
    }, 700);
  }
  function broadcastLiveTokenPosition(pageId, participantId, x, z, force = false) {
    const socket = campaignSync.socket;
    if (!session.master || !session.dev || !campaignSync.token || socket?.readyState !== 1) return;
    const now = performance.now();
    if (!force && now - campaignSync.lastTokenBroadcastAt < LIVE_TOKEN_BROADCAST_INTERVAL_MS) return;
    campaignSync.lastTokenBroadcastAt = now;
    try {
      socket.send(JSON.stringify({ type: "token-position", pageId, participantId, x, z }));
    } catch (error) {
      console.warn("Não foi possível transmitir a posição temporária do token.", error);
    }
  }
  function applyLiveTokenPosition(message) {
    if (message.pageId !== session.pageId || typeof message.participantId !== "string" ||
        !Number.isFinite(message.x) || !Number.isFinite(message.z)) return;
    if (!liveTokenPositions.has(message.pageId)) liveTokenPositions.set(message.pageId, new Map());
    liveTokenPositions.get(message.pageId).set(message.participantId, { x: message.x, z: message.z });
    if (mapRuntime?.pageId === message.pageId && mapRuntime.updateTokenPosition) {
      mapRuntime.updateTokenPosition(message.participantId, message.x, message.z);
      liveTokenPositions.get(message.pageId).delete(message.participantId);
    }
  }
  function applyTokenPositionUpdates(updates) {
    if (!Array.isArray(updates)) return;
    campaignSync.applyingRemote = true;
    try {
      updates.forEach(update => {
        if (!update || typeof update.pageId !== "string" || typeof update.participantId !== "string" ||
            !Number.isFinite(update.x) || !Number.isFinite(update.z)) return;
        const page = pages.find(item => item.id === update.pageId && item.tipo === "mapa_3d");
        if (!page) return;
        page.tokens ||= [];
        let token = page.tokens.find(item => item.participanteId === update.participantId);
        if (!token) {
          token = { participanteId: update.participantId, cor: "#79b58a", luzRaio: 0.8 };
          page.tokens.push(token);
        }
        function applyFlashlightUpdate(message) {
          if (!message || typeof message.pageId !== "string" ||
              typeof message.participantId !== "string" || typeof message.active !== "boolean") return;
          const page = pages.find(item => item.id === message.pageId && item.tipo === "mapa_3d");
          if (!page) return;
          campaignSync.applyingRemote = true;
          try {
            page.tokens ||= [];
            let token = page.tokens.find(item => item.participanteId === message.participantId);
            if (!token) {
              const participant = sessionManager.getParticipantes().find(item => item.id === message.participantId);
              const position = mapRuntime?.pageId === page.id
                ? mapRuntime.getTokenPosition?.(message.participantId)
                : null;
              token = {
                participanteId: message.participantId,
                nome: participant?.nome || message.participantId,
                x: position?.x || 0,
                z: position?.z || 0,
                cor: "#79b58a",
                luzRaio: 0
              };
              page.tokens.push(token);
            }
            token.lanterna = { ...(token.lanterna || {}), ativa: message.active };
            if (mapRuntime?.pageId === page.id) mapRuntime.setFlashlight?.(message.participantId, message.active);
          } finally {
            campaignSync.applyingRemote = false;
          }
        }
        function sendFlashlightToggle(page, token, active) {
          const participantId = token.participanteId;
          token.lanterna = { ...(token.lanterna || {}), ativa: Boolean(active) };
          mapRuntime?.setFlashlight?.(participantId, Boolean(active));
          if (session.master) {
            scheduleCampaignPublish();
            return;
          }
          campaignSync.pendingFlashlights.set(participantId, {
            type: "flashlight-toggle",
            pageId: page.id,
            participantId,
            active: Boolean(active),
            x: Number(token.x) || 0,
            z: Number(token.z) || 0
          });
          if (campaignSync.playerAuthenticated && campaignSync.socket?.readyState === 1) {
            campaignSync.socket.send(JSON.stringify(campaignSync.pendingFlashlights.get(participantId)));
            campaignSync.pendingFlashlights.delete(participantId);
          }
        }
        token.x = update.x;
        token.z = update.z;
        if (mapRuntime?.pageId === page.id) mapRuntime.updateTokenPosition(update.participantId, update.x, update.z);
      });
    } finally {
      campaignSync.applyingRemote = false;
    }
  }
  function applyQueuedLiveTokenPositions(pageId) {
    const queued = liveTokenPositions.get(pageId);
    if (!queued || mapRuntime?.pageId !== pageId || !mapRuntime.updateTokenPosition) return;
    queued.forEach((position, participantId) =>
      mapRuntime.updateTokenPosition(participantId, position.x, position.z));
    liveTokenPositions.delete(pageId);
  }
  function sessionBadge(label) { return label ? `<span class="session-tag">SESSÃO // ${escapeHtml(label)}</span>` : ""; }
  function slugify(value) {
    return String(value || "").toLocaleLowerCase("pt-BR").normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
  function ensureSessionRecord(name) {
    const normalized = String(name || "").trim();
    if (!normalized) return null;
    let record = config.SESSOES.find(item => item.nome === normalized);
    if (!record) {
      record = { id: `sessao-${slugify(normalized) || Date.now()}`, nome: normalized, oculto: false };
      config.SESSOES.push(record);
    }
    return record;
  }
  function syncSessionRecordsFromPages() {
    pages.forEach(page => {
      ensureSessionRecord(page.sessao);
      ["informacoes", "blocos", "hotspots", "pontosInterativos", "tokens", "iluminacoes", "elementos", "zonas"].forEach(key => {
        (page[key] || []).forEach(item => ensureSessionRecord(item.sessao));
      });
    });
  }
  const sessionCanvasBoardSize = { width: 1800, height: 1100, nodeWidth: 250, nodeHeight: 140 };
  function getSessionCanvasData(sessionId) {
    if (!sessionId) throw new TypeError("Selecione uma sessão para abrir o canvas.");
    let canvas = config.SESSION_CANVAS[sessionId];
    if (canvas == null) {
      canvas = { nodes: [], edges: [] };
      config.SESSION_CANVAS[sessionId] = canvas;
    }
    if (typeof canvas !== "object" || Array.isArray(canvas)) throw new TypeError("Os dados do canvas desta sessão são inválidos.");
    if (canvas.nodes == null) canvas.nodes = [];
    if (canvas.edges == null) canvas.edges = [];
    if (!Array.isArray(canvas.nodes) || !Array.isArray(canvas.edges)) {
      throw new TypeError("Os cartões ou as ramificações do canvas são inválidos.");
    }
    return canvas;
  }
  function setSessionCanvasMessage(message) {
    sessionCanvasUi.message = message;
    const element = $("#session-canvas-message");
    if (element) element.textContent = message;
  }
  function sessionCanvasPosition(node) {
    const x = Number(node.x);
    const y = Number(node.y);
    return {
      x: Math.max(12, Math.min(sessionCanvasBoardSize.width - sessionCanvasBoardSize.nodeWidth - 12, Number.isFinite(x) ? x : 40)),
      y: Math.max(12, Math.min(sessionCanvasBoardSize.height - sessionCanvasBoardSize.nodeHeight - 12, Number.isFinite(y) ? y : 40))
    };
  }
  function renderSessionCanvasEdges(canvas, override = null) {
    const svg = $("#session-canvas-edges");
    if (!svg) return;
    const nodes = new Map(canvas.nodes.filter(node => node && typeof node.id === "string").map(node => [node.id, node]));
    const edges = canvas.edges.filter(edge => edge && nodes.has(edge.from) && nodes.has(edge.to) && edge.from !== edge.to);
    svg.innerHTML = `<defs><marker id="session-canvas-arrow" markerWidth="10" markerHeight="10" viewBox="0 0 10 10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 10 5 L 0 10 z"></path></marker></defs>${edges.map(edge => {
      const source = nodes.get(edge.from);
      const destination = nodes.get(edge.to);
      const sourcePosition = override?.[source.id] || sessionCanvasPosition(source);
      const destinationPosition = override?.[destination.id] || sessionCanvasPosition(destination);
      const x1 = sourcePosition.x + sessionCanvasBoardSize.nodeWidth;
      const y1 = sourcePosition.y + sessionCanvasBoardSize.nodeHeight / 2;
      const x2 = destinationPosition.x;
      const y2 = destinationPosition.y + sessionCanvasBoardSize.nodeHeight / 2;
      const bend = Math.max(70, Math.abs(x2 - x1) * 0.45) * (x2 >= x1 ? 1 : -1);
      const path = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
      const label = typeof edge.label === "string" && edge.label
        ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 8}">${escapeHtml(edge.label)}</text>`
        : "";
      return `<path d="${path}" marker-end="url(#session-canvas-arrow)"></path>${label}`;
    }).join("")}`;
  }
  function renderSessionCanvas() {
    if (!session.master) {
      if ($("#session-canvas-dialog").open) $("#session-canvas-dialog").close();
      return;
    }
    syncSessionRecordsFromPages();
    const sessionSelect = $("#session-canvas-session");
    const sessions = config.SESSOES.filter(item => item && typeof item.id === "string" && typeof item.nome === "string");
    sessionSelect.innerHTML = sessions.length
      ? sessions.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.nome)}</option>`).join("")
      : '<option value="">NENHUMA SESSÃO CADASTRADA</option>';
    if (!sessions.some(item => item.id === sessionCanvasUi.sessionId)) {
      sessionCanvasUi.sessionId = sessions[0]?.id || "";
      sessionCanvasUi.selectedNodeId = "";
      sessionCanvasUi.connecting = false;
    }
    sessionSelect.value = sessionCanvasUi.sessionId;

    const board = $("#session-canvas-board");
    const nodeRoot = $("#session-canvas-nodes");
    const pageSelect = $("#session-canvas-page");
    if (!sessionCanvasUi.sessionId) {
      pageSelect.innerHTML = '<option value="">NENHUMA SESSÃO DISPONÍVEL</option>';
      pageSelect.disabled = true;
      $("#session-canvas-edges").innerHTML = "";
      nodeRoot.innerHTML = "";
      $("#session-canvas-add-event").disabled = true;
      $("#session-canvas-add-page").disabled = true;
      $("#session-canvas-connect").disabled = true;
      $("#session-canvas-edit-node").disabled = true;
      $("#session-canvas-open-page").disabled = true;
      $("#session-canvas-delete-node").disabled = true;
      setSessionCanvasMessage("Crie uma sessão no modo DEV para começar a organizar os acontecimentos.");
      return;
    }

    const sessionRecord = sessions.find(item => item.id === sessionCanvasUi.sessionId);
    const canvas = getSessionCanvasData(sessionCanvasUi.sessionId);
    const linkedPageIds = new Set(canvas.nodes.filter(node => node?.tipo === "pista").map(node => node.pageId));
    const availablePages = pages.filter(page =>
      String(page.sessao || "").trim() === sessionRecord.nome && !linkedPageIds.has(page.id)
    );
    pageSelect.innerHTML = availablePages.length
      ? `<option value="">SELECIONE UMA PISTA</option>${availablePages.map(page => `<option value="${escapeHtml(page.id)}">${escapeHtml(page.titulo)} // ${escapeHtml(page.tipo)}</option>`).join("")}`
      : '<option value="">NENHUMA PISTA NESTA SESSÃO</option>';
    pageSelect.disabled = !availablePages.length;
    $("#session-canvas-add-event").disabled = false;
    $("#session-canvas-add-page").disabled = !availablePages.length;
    $("#session-canvas-connect").disabled = canvas.nodes.length < 2;
    $("#session-canvas-connect").textContent = sessionCanvasUi.connecting ? "[ CANCELAR RAMIFICAÇÃO ]" : "CRIAR RAMIFICAÇÃO";

    nodeRoot.innerHTML = canvas.nodes.filter(node => node && typeof node.id === "string").map(node => {
      const position = sessionCanvasPosition(node);
      const page = node.tipo === "pista" ? pages.find(item => item.id === node.pageId) : null;
      const title = page?.titulo || node.titulo || "PISTA REMOVIDA";
      const details = node.tipo === "pista"
        ? page ? `${page.tipo.toUpperCase()} // PISTA DA SESSÃO` : "PÁGINA NÃO ENCONTRADA"
        : node.texto || "ACONTECIMENTO";
      return `<button type="button" class="session-canvas-node ${node.tipo === "pista" ? "clue-node" : "event-node"} ${sessionCanvasUi.selectedNodeId === node.id ? "selected" : ""} ${sessionCanvasUi.connecting && sessionCanvasUi.selectedNodeId === node.id ? "connection-source" : ""}" data-canvas-node="${escapeHtml(node.id)}" style="left:${position.x}px;top:${position.y}px" aria-pressed="${sessionCanvasUi.selectedNodeId === node.id}" aria-label="${escapeHtml(`${node.tipo === "pista" ? "Pista" : "Acontecimento"}: ${title}`)}"><span>${node.tipo === "pista" ? "PISTA" : "ACONTECIMENTO"}</span><b>${escapeHtml(title)}</b><p>${escapeHtml(details)}</p></button>`;
    }).join("");
    renderSessionCanvasEdges(canvas);
    const selectedNode = canvas.nodes.find(node => node.id === sessionCanvasUi.selectedNodeId);
    const selectedPage = selectedNode?.tipo === "pista" && pages.some(page => page.id === selectedNode.pageId);
    $("#session-canvas-edit-node").disabled = !selectedNode || selectedNode.tipo !== "acontecimento";
    $("#session-canvas-open-page").disabled = !selectedPage;
    $("#session-canvas-delete-node").disabled = !selectedNode;
    if (!sessionCanvasUi.message) {
      setSessionCanvasMessage("Arraste os cartões para organizar. As ramificações são visuais e não alteram a navegação.");
    } else {
      setSessionCanvasMessage(sessionCanvasUi.message);
    }
    bindSessionCanvasBoard();
  }
  function openSessionCanvas() {
    if (!session.master) return;
    sessionCanvasUi.message = "";
    renderSessionCanvas();
    const dialog = $("#session-canvas-dialog");
    if (!dialog.open) dialog.showModal();
  }
  function addSessionCanvasSession() {
    if (!session.master) return;
    try {
      const record = addClueSession();
      if (!record) return;
      sessionCanvasUi.sessionId = record.id;
      sessionCanvasUi.selectedNodeId = "";
      sessionCanvasUi.connecting = false;
      sessionCanvasUi.message = "";
      renderSessionCanvas();
    } catch (error) {
      showNotice("SESSÃO NÃO CRIADA", error.message);
    }
  }
  function openSessionCanvasEvent(node = null) {
    if (!session.master || !sessionCanvasUi.sessionId) return;
    sessionCanvasUi.pendingNodeId = node?.id || null;
    $("#session-canvas-event-form").reset();
    $("#session-canvas-event-heading").textContent = node ? "EDITAR ACONTECIMENTO" : "ADICIONAR ACONTECIMENTO";
    $("#session-canvas-event-title").value = node?.titulo || "";
    $("#session-canvas-event-text").value = node?.texto || "";
    $("#session-canvas-event-dialog").showModal();
    $("#session-canvas-event-title").focus();
  }
  function saveSessionCanvasEvent(event) {
    event.preventDefault();
    if (!session.master || !sessionCanvasUi.sessionId) return;
    const title = $("#session-canvas-event-title").value.trim();
    if (!title) {
      $("#session-canvas-event-title").setCustomValidity("Informe um título para o acontecimento.");
      $("#session-canvas-event-title").reportValidity();
      return;
    }
    $("#session-canvas-event-title").setCustomValidity("");
    const canvas = getSessionCanvasData(sessionCanvasUi.sessionId);
    const existing = canvas.nodes.find(node => node.id === sessionCanvasUi.pendingNodeId);
    if (existing) {
      existing.titulo = title;
      existing.texto = $("#session-canvas-event-text").value.trim();
    } else {
      const position = { x: 40 + (canvas.nodes.length % 5) * 285, y: 40 + Math.floor(canvas.nodes.length / 5) * 210 };
      canvas.nodes.push({
        id: `evento-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tipo: "acontecimento",
        titulo: title,
        texto: $("#session-canvas-event-text").value.trim(),
        ...position
      });
    }
    $("#session-canvas-event-dialog").close();
    sessionCanvasUi.pendingNodeId = null;
    setSessionCanvasMessage(`Acontecimento salvo na sessão "${config.SESSOES.find(item => item.id === sessionCanvasUi.sessionId)?.nome || ""}".`);
    renderSessionCanvas();
  }
  function addSessionCanvasPage() {
    if (!session.master || !sessionCanvasUi.sessionId) return;
    const pageId = $("#session-canvas-page").value;
    const page = pages.find(item => item.id === pageId);
    if (!page) {
      setSessionCanvasMessage("Selecione uma pista desta sessão para adicionar ao canvas.");
      return;
    }
    const canvas = getSessionCanvasData(sessionCanvasUi.sessionId);
    if (canvas.nodes.some(node => node.tipo === "pista" && node.pageId === page.id)) {
      setSessionCanvasMessage("Esta pista já está no canvas.");
      return;
    }
    canvas.nodes.push({
      id: `pista-${page.id}`,
      tipo: "pista",
      pageId: page.id,
      titulo: page.titulo,
      x: 40 + (canvas.nodes.length % 5) * 285,
      y: 40 + Math.floor(canvas.nodes.length / 5) * 210
    });
    sessionCanvasUi.selectedNodeId = `pista-${page.id}`;
    setSessionCanvasMessage(`Pista "${page.titulo}" adicionada ao canvas.`);
    renderSessionCanvas();
  }
  function toggleSessionCanvasConnection() {
    if (!session.master || !sessionCanvasUi.sessionId) return;
    sessionCanvasUi.connecting = !sessionCanvasUi.connecting;
    sessionCanvasUi.selectedNodeId = "";
    setSessionCanvasMessage(sessionCanvasUi.connecting
      ? "Selecione o cartão de origem e depois o cartão de destino da ramificação."
      : "Criação de ramificação cancelada.");
    renderSessionCanvas();
  }
  function handleSessionCanvasBoardClick(event) {
    if (sessionCanvasUi.ignoreClick) {
      sessionCanvasUi.ignoreClick = false;
      return;
    }
    const card = event.target.closest("[data-canvas-node]");
    if (!card || !session.master || !sessionCanvasUi.sessionId) return;
    const nodeId = card.dataset.canvasNode;
    const canvas = getSessionCanvasData(sessionCanvasUi.sessionId);
    if (sessionCanvasUi.connecting) {
      if (!sessionCanvasUi.selectedNodeId) {
        sessionCanvasUi.selectedNodeId = nodeId;
        setSessionCanvasMessage("Origem selecionada. Agora selecione o destino.");
      } else if (sessionCanvasUi.selectedNodeId === nodeId) {
        sessionCanvasUi.selectedNodeId = "";
        setSessionCanvasMessage("Origem desmarcada. Selecione o cartão de origem.");
      } else {
        const duplicate = canvas.edges.some(edge => edge.from === sessionCanvasUi.selectedNodeId && edge.to === nodeId);
        if (!duplicate) {
          canvas.edges.push({
            id: `ramificacao-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            from: sessionCanvasUi.selectedNodeId,
            to: nodeId
          });
          setSessionCanvasMessage("Ramificação criada. Para criar outro caminho, selecione “Criar ramificação” novamente.");
        } else {
          setSessionCanvasMessage("Essa ramificação já existe.");
        }
        sessionCanvasUi.connecting = false;
        sessionCanvasUi.selectedNodeId = nodeId;
      }
    } else {
      sessionCanvasUi.selectedNodeId = nodeId;
      const selectedNode = canvas.nodes.find(node => node.id === nodeId);
      setSessionCanvasMessage(selectedNode?.tipo === "pista"
        ? "Pista selecionada. Use “Abrir pista” para consultá-la ou “Remover cartão” para tirá-la do canvas."
        : "Acontecimento selecionado. Use “Editar acontecimento” para alterar suas anotações.");
    }
    renderSessionCanvas();
  }
  function handleSessionCanvasPointerDown(event) {
    if (!session.master || sessionCanvasUi.connecting || event.button !== 0) return;
    const card = event.target.closest("[data-canvas-node]");
    if (!card) return;
    const node = getSessionCanvasData(sessionCanvasUi.sessionId).nodes.find(item => item.id === card.dataset.canvasNode);
    if (!node) return;
    const position = sessionCanvasPosition(node);
    sessionCanvasUi.drag = {
      node,
      element: card,
      startX: event.clientX,
      startY: event.clientY,
      x: position.x,
      y: position.y,
      moved: false
    };
    $("#session-canvas-board").setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function handleSessionCanvasPointerMove(event) {
    const drag = sessionCanvasUi.drag;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    const x = Math.max(12, Math.min(sessionCanvasBoardSize.width - sessionCanvasBoardSize.nodeWidth - 12, drag.x + dx));
    const y = Math.max(12, Math.min(sessionCanvasBoardSize.height - sessionCanvasBoardSize.nodeHeight - 12, drag.y + dy));
    drag.element.style.left = `${x}px`;
    drag.element.style.top = `${y}px`;
    renderSessionCanvasEdges(getSessionCanvasData(sessionCanvasUi.sessionId), { [drag.node.id]: { x, y } });
  }
  function handleSessionCanvasPointerUp() {
    const drag = sessionCanvasUi.drag;
    if (!drag) return;
    if (drag.moved) {
      drag.node.x = Number.parseFloat(drag.element.style.left);
      drag.node.y = Number.parseFloat(drag.element.style.top);
      sessionCanvasUi.ignoreClick = true;
      setTimeout(() => { sessionCanvasUi.ignoreClick = false; }, 0);
    }
    sessionCanvasUi.drag = null;
  }
  function bindSessionCanvasBoard() {
    const board = $("#session-canvas-board");
    board.onclick = handleSessionCanvasBoardClick;
    board.onpointerdown = handleSessionCanvasPointerDown;
    board.onpointermove = handleSessionCanvasPointerMove;
    board.onpointerup = handleSessionCanvasPointerUp;
    board.onpointercancel = handleSessionCanvasPointerUp;
  }
  function makeRulebookChunks(rawText, sourceId) {
    const text = rawText.replace(/^\uFEFF/, "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim();
    if (!text) throw new Error("O arquivo TXT está vazio ou não contém texto legível.");
    const pages = text.split(/\f|\n--- TRECHO ---\n/g);
    const hasPageBreaks = pages.length > 1 || pages.some(page => /^Página\s+\d+\b/i.test(page.trim()));
    const chunks = [];
    pages.forEach((pageText, pageIndex) => {
      const content = pageText.trim();
      const pageMarker = content.match(/^Página\s+(\d+)\b/i);
      const pageNumber = pageMarker ? Number(pageMarker[1]) : pageIndex + 1;
      let offset = 0;
      while (offset < content.length) {
        let end = Math.min(offset + 2200, content.length);
        if (end < content.length) {
          const boundary = Math.max(content.lastIndexOf("\n", end), content.lastIndexOf(". ", end), content.lastIndexOf(" ", end));
          if (boundary > offset + 1500) end = boundary + 1;
        }
        const excerpt = content.slice(offset, end).trim();
        if (excerpt) {
          chunks.push({
            id: `op13-${sourceId}-${chunks.length}`,
            text: excerpt,
            location: hasPageBreaks ? `Página ${pageNumber}` : `Trecho ${chunks.length + 1}`
          });
        }
        if (end >= content.length) break;
        offset = Math.max(end - 180, offset + 1);
      }
    });
    if (!chunks.length) throw new Error("Não foi possível separar o texto em trechos para indexação.");
    if (chunks.length > 5000) throw new Error("O TXT gerou mais de 5.000 trechos. Use uma versão menor ou mais compacta.");
    return chunks;
  }
  async function getRulebookSourceId(fileName) {
    const bytes = new TextEncoder().encode(fileName.trim().toLocaleLowerCase("pt-BR"));
    const digest = new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes));
    const suffix = Array.from(digest.slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
    return `src-${suffix}`;
  }
  async function postRulebookIndexAction(body, signal) {
    if (!campaignSync.base) throw new Error("O Worker da campanha não está configurado.");
    if (!campaignSync.token) throw new Error("A sessão do Mestre expirou. Entre novamente.");
    const response = await fetch(`${campaignSync.base}/api/rules/index`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${campaignSync.token}`
      },
      credentials: "omit",
      signal,
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
    return result;
  }
  async function refreshSamuelRulebookSources(force = false) {
    if (!session.master || (rulebookIndexing && !force)) return;
    const status = $("#rpg-rulebook-status");
    try {
      const result = await postRulebookIndexAction({ action: "list" });
      if (!session.master) return;
      rulebookSources = Array.isArray(result.sources) ? result.sources : [];
      $("#rpg-rulebook-sources").innerHTML = rulebookSources.map(source =>
        `<option value="${escapeHtml(source.id)}">${escapeHtml(source.name)} (${Number(source.count) || 0} trechos)</option>`
      ).join("");
      $("#rpg-rulebook-remove").disabled = !rulebookSources.length;
      status.textContent = rulebookSources.length
        ? `${rulebookSources.length} fonte(s) disponíveis para consulta.`
        : "Nenhuma fonte indexada ainda.";
    } catch (error) {
      status.textContent = `Não foi possível carregar as fontes indexadas: ${error.message}`;
      console.error("Falha ao carregar fontes do índice de regras.", error);
    }
  }
  async function indexSamuelRulebook() {
    if (!session.master || rulebookIndexing) return;
    const files = Array.from($("#rpg-rulebook-file").files || []);
    const status = $("#rpg-rulebook-status");
    if (!files.length) {
      status.textContent = "Selecione um ou mais arquivos TXT autorizados para indexar.";
      return;
    }
    if (files.some(file => !file.name.toLowerCase().endsWith(".txt") || file.size > 6 * 1024 * 1024)) {
      status.textContent = "Use arquivos .txt de até 6 MiB cada.";
      return;
    }
    if (files.reduce((total, file) => total + file.size, 0) > 12 * 1024 * 1024) {
      status.textContent = "O tamanho total dos arquivos selecionados deve ser de até 12 MiB.";
      return;
    }
    const normalizedNames = files.map(file => file.name.trim().toLocaleLowerCase("pt-BR"));
    if (new Set(normalizedNames).size !== normalizedNames.length) {
      status.textContent = "Renomeie os arquivos repetidos antes de indexar.";
      return;
    }
    rulebookIndexing = true;
    rulebookIndexController = new AbortController();
    const controller = rulebookIndexController;
    renderRpgAssistant();
    status.textContent = `Lendo ${files.length} arquivo(s) TXT localmente...`;
    try {
      const batchSize = 12;
      let totalChunks = 0;
      const preparedSources = [];
      for (const file of files) {
        const sourceId = await getRulebookSourceId(file.name);
        const chunks = makeRulebookChunks(await file.text(), sourceId);
        preparedSources.push({ file, sourceId, chunks });
        totalChunks += chunks.length;
      }
      const replacingIds = new Set(preparedSources.map(source => source.sourceId));
      const retainedChunks = rulebookSources
        .filter(source => !replacingIds.has(source.id))
        .reduce((total, source) => total + (Number(source.count) || 0), 0);
      if (retainedChunks + totalChunks > 5000) {
        throw new Error("O índice comporta até 5.000 trechos. Remova fontes antigas ou selecione arquivos menores.");
      }
      totalChunks = 0;
      for (let fileIndex = 0; fileIndex < preparedSources.length; fileIndex += 1) {
        const { file, sourceId, chunks } = preparedSources[fileIndex];
        status.textContent = `Atualizando fonte ${fileIndex + 1} de ${files.length}: ${file.name} (${chunks.length} trechos)...`;
        await postRulebookIndexAction({ action: "remove", sourceId }, controller.signal);
        for (let offset = 0; offset < chunks.length; offset += batchSize) {
          if (controller.signal.aborted || !session.master) throw new DOMException("Indexação cancelada.", "AbortError");
          const batch = chunks.slice(offset, offset + batchSize);
          await postRulebookIndexAction({
            action: "upsert",
            sourceId,
            sourceName: file.name,
            chunks: batch
          }, controller.signal);
          totalChunks += batch.length;
          status.textContent = `Indexando ${file.name}: ${Math.min(offset + batch.length, chunks.length)} de ${chunks.length} trechos...`;
        }
      }
      await refreshSamuelRulebookSources(true);
      status.textContent = `${files.length} fonte(s) atualizada(s), ${totalChunks} trechos indexados. A busca pode levar alguns segundos para atualizar.`;
      $("#rpg-rulebook-file").value = "";
    } catch (error) {
      status.textContent = error.name === "AbortError"
        ? "Indexação cancelada; o índice pode estar incompleto. Reindexe o livro para restaurá-lo."
        : `Não foi possível indexar o livro: ${error.message}`;
      if (error.name !== "AbortError") console.error("Falha ao indexar o livro de regras autorizado.", error);
    } finally {
      if (rulebookIndexController === controller) {
        rulebookIndexController = null;
        rulebookIndexing = false;
        if (session.user) renderRpgAssistant();
      }
    }
  }
  async function removeSamuelRulebookSource() {
    if (!session.master || rulebookIndexing) return;
    const sourceId = $("#rpg-rulebook-sources").value;
    const source = rulebookSources.find(item => item.id === sourceId);
    if (!source) return;
    if (!window.confirm(`Remover a fonte "${source.name}" do índice de regras?`)) return;
    rulebookIndexing = true;
    rulebookIndexController = new AbortController();
    const controller = rulebookIndexController;
    const status = $("#rpg-rulebook-status");
    renderRpgAssistant();
    status.textContent = `Removendo "${source.name}" do índice...`;
    try {
      const result = await postRulebookIndexAction({ action: "remove", sourceId }, controller.signal);
      rulebookSources = rulebookSources.filter(item => item.id !== sourceId);
      $("#rpg-rulebook-sources").innerHTML = rulebookSources.map(item =>
        `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} (${Number(item.count) || 0} trechos)</option>`
      ).join("");
      status.textContent = `Solicitada a remoção de ${result.deleted || 0} trechos de "${source.name}". Pode levar alguns segundos para atualizar.`;
    } catch (error) {
      status.textContent = `Não foi possível remover o índice: ${error.message}`;
      console.error("Falha ao remover o índice do livro de regras.", error);
    } finally {
      if (rulebookIndexController === controller) {
        rulebookIndexController = null;
        rulebookIndexing = false;
        if (session.user) renderRpgAssistant();
      }
    }
  }
  function renderRpgAssistant() {
    const history = assistenteRpgAtivo === "samuel" ? historicoSamuel : historicoVerissimo;
    const name = assistenteRpgAtivo === "samuel" ? "SAMUEL" : "SENHOR VERÍSSIMO";
    const introduction = assistenteRpgAtivo === "samuel"
      ? '<div class="rpg-chat-intro">Fala, sou o Samuel, da TI. Me conta o que tá rolando na cena que eu te ajudo a pensar em umas possibilidades.</div>'
      : "";
    const messages = history.map(item =>
      `<div class="rpg-chat-message ${item.role === "user" ? "from-user" : "from-assistant"}"><b>${item.role === "user" ? "VOCÊ" : name}</b><p>${escapeHtml(item.content)}</p></div>`
    ).join("");
    const pending = assistenteRpgAtivo === "samuel" && mensagemSamuelPendente
      ? `<div class="rpg-chat-message from-user"><b>VOCÊ</b><p>${escapeHtml(mensagemSamuelPendente)}</p></div>`
      : "";
    $("#rpg-chat-log").innerHTML = `${introduction}${messages}${pending}`;
    $("#rpg-chat-log").scrollTop = $("#rpg-chat-log").scrollHeight;
    $("#rpg-master-summary-panel").classList.toggle("hidden", !session.master || assistenteRpgAtivo !== "samuel");
    $("#rpg-master-summary").disabled = !session.master;
    $("#rpg-rulebook-file").disabled = !session.master || rulebookIndexing;
    $("#rpg-rulebook-index").disabled = !session.master || rulebookIndexing;
    $("#rpg-rulebook-sources").disabled = !session.master || rulebookIndexing || !rulebookSources.length;
    $("#rpg-rulebook-remove").disabled = !session.master || rulebookIndexing || !rulebookSources.length;
    if ($("#rpg-master-summary").value !== resumoMestreSamuel) {
      $("#rpg-master-summary").value = resumoMestreSamuel;
    }
    $("#assistant-mode-samuel").setAttribute("aria-pressed", String(assistenteRpgAtivo === "samuel"));
    $("#assistant-mode-verissimo").setAttribute("aria-pressed", String(assistenteRpgAtivo === "verissimo"));
    $("#rpg-chat-input").placeholder = assistenteRpgAtivo === "samuel"
      ? "Descreva a situação da cena e pergunte quais ações pode tentar..."
      : "Digite sua solicitação...";
    $("#rpg-chat-input").disabled = Boolean(requisicaoSamuel) || rulebookIndexing;
    $("#rpg-chat-send").disabled = Boolean(requisicaoSamuel) || rulebookIndexing;
  }
  function selectRpgAssistant(name) {
    if (!session.user) return;
    assistenteRpgAtivo = name;
    if (name === "verissimo" && !historicoVerissimo.length) {
      historicoVerissimo.push({ role: "assistant", content: "Você não tem permissão para isso." });
    }
    $("#rpg-chat-status").textContent = "";
    renderRpgAssistant();
  }
  function openRpgAssistant() {
    if (!session.user) return;
    renderRpgAssistant();
    const dialog = $("#rpg-assistant-dialog");
    if (!dialog.open) dialog.showModal();
    if (session.master) refreshSamuelRulebookSources();
    $("#rpg-chat-input").focus();
  }
  async function sendRpgAssistantMessage(event) {
    event.preventDefault();
    if (!session.user || requisicaoSamuel) return;
    const input = $("#rpg-chat-input");
    const message = input.value.trim();
    if (!message) return;
    if (assistenteRpgAtivo === "verissimo") {
      historicoVerissimo.push(
        { role: "user", content: message },
        { role: "assistant", content: "Você não tem permissão para isso." }
      );
      if (historicoVerissimo.length > 20) historicoVerissimo.splice(0, historicoVerissimo.length - 20);
      input.value = "";
      $("#rpg-chat-status").textContent = "";
      renderRpgAssistant();
      input.focus();
      return;
    }

    if (!campaignSync.base) {
      $("#rpg-chat-status").textContent = "Configure o Worker para usar o assistente de RPG.";
      return;
    }
    mensagemSamuelPendente = message;
    $("#rpg-chat-status").textContent = "Samuel está pensando numa resposta...";
    renderRpgAssistant();
    const controller = new AbortController();
    requisicaoSamuel = controller;
    renderRpgAssistant();
    try {
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      if (session.master && campaignSync.token) headers.Authorization = `Bearer ${campaignSync.token}`;
      const response = await fetch(`${campaignSync.base}/api/samuel-chat`, {
        method: "POST",
        headers,
        credentials: "omit",
        signal: controller.signal,
        body: JSON.stringify({
          message,
          history: historicoSamuel.slice(-8),
          ...(session.master && resumoMestreSamuel.trim() ? { summary: resumoMestreSamuel.trim() } : {})
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
      if (typeof result.reply !== "string" || !result.reply.trim()) {
        throw new Error("O Worker retornou uma resposta inválida.");
      }
      if (!session.user || requisicaoSamuel !== controller) return;
      historicoSamuel.push(
        { role: "user", content: message },
        { role: "assistant", content: result.reply.trim() }
      );
      if (historicoSamuel.length > 20) historicoSamuel.splice(0, historicoSamuel.length - 20);
      input.value = "";
      mensagemSamuelPendente = "";
      $("#rpg-chat-status").textContent = "";
    } catch (error) {
      if (controller.signal.aborted || !session.user) return;
      mensagemSamuelPendente = "";
      $("#rpg-chat-status").textContent = `Não foi possível conversar com Samuel: ${error.message}`;
    } finally {
      if (requisicaoSamuel === controller) {
        requisicaoSamuel = null;
        renderRpgAssistant();
        input.focus();
      }
    }
  }
  function isSessionHidden(name) {
    return Boolean(config.SESSOES.find(item => item.nome === String(name || "").trim())?.oculto);
  }
  function isAllowedForPlayer(permitidos) {
    return session.master || !Array.isArray(permitidos) || permitidos.length === 0 || permitidos.includes(session.user);
  }
  function isAllowedContent(permitidos, sessao) {
    return isAllowedForPlayer(permitidos) && (session.master || !isSessionHidden(sessao));
  }
  function toggleSecret(pageId, itemId) {
    const key = secretKey(pageId, itemId);
    if (revealedContent.has(key)) revealedContent.delete(key);
    else revealedContent.add(key);
    saveInvestigationProgress();
    syncDedicatedPages(pageId, itemId);
    renderNavigation();
    const currentPage = pages.find(page => page.id === session.pageId);
    if (session.pageId === pageId) openPage(pageId);
    else if (currentPage?.origemDedicada?.paginaId === pageId && currentPage?.origemDedicada?.itemId === itemId) openPage(currentPage.id);
    else renderAgents();
  }
  function syncDedicatedPages(pageId, itemId) {
    pages.filter(page => page.origemDedicada?.paginaId === pageId && page.origemDedicada?.itemId === itemId)
      .forEach(page => {
        const origin = page.origemDedicada;
        const allowed = origin.permitidos?.length ? ["Mestre", ...origin.permitidos.filter(user => user !== "Mestre")] : null;
        page.sessao = origin.sessao || "";
        page.bloqueio = origin.oculto && !isSecretRevealed(pageId, itemId)
          ? { tipo: "restrito_usuarios", permitidos: ["Mestre"] }
          : allowed ? { tipo: "restrito_usuarios", permitidos: allowed } : null;
      });
  }
  function renderDedicatedControl(pageId, itemId, title, content, options = {}) {
    const key = secretKey(pageId, itemId);
    dedicatedSources.set(key, { pageId, itemId, title, content, oculto: Boolean(options.oculto), permitidos: options.permitidos || [], sessao: options.sessao || "" });
    return canManageSecrets()
      ? `<div class="dedicated-control-row"><span>${escapeHtml(title || "INFORMAÇÃO")}${sessionBadge(options.sessao)}</span><button type="button" class="secret-toggle dedicated-page-button" data-dedicated-source="${escapeHtml(key)}">[ USAR PÁGINA DEDICADA ]</button></div>`
      : "";
  }
  function renderSecretContent(pageId, itemId, title, content, options = {}) {
    const revealed = isSecretRevealed(pageId, itemId);
    const revealControl = canManageSecrets()
      ? `<button type="button" class="secret-toggle" data-secret-page="${escapeHtml(pageId)}" data-secret-id="${escapeHtml(itemId)}">${revealed ? "[ OCULTAR ]" : "[ REVELAR PARA A MESA ]"}</button>`
      : "";
    if (!isAllowedContent(options.permitidos, options.sessao)) return "";
    const dedicatedControl = options.dedicated ? renderDedicatedControl(pageId, itemId, title, content, options) : "";
    if (!revealed && !canManageSecrets()) return "";
    if (!revealed) return `<section class="redacted-content"><div><b>INFORMAÇÃO OCULTA</b><span>${escapeHtml(title || "ARQUIVO LACRADO")}</span></div><div class="secret-actions">${revealControl}${dedicatedControl}</div></section>`;
    return `<section class="revealed-content">${content}<div class="secret-actions">${revealControl}${dedicatedControl}</div></section>`;
  }
  function renderConfiguredSecrets(page) {
    return (page.informacoes || []).map((item, index) => {
      const itemId = item.id || `informacao-${index + 1}`;
      const content = `${sessionBadge(item.sessao)}<h3>${escapeHtml(item.titulo || "INFORMAÇÃO")}</h3><div>${item.conteudo || ""}</div>`;
      if (!isAllowedContent(item.permitidos, item.sessao)) return "";
      return item.oculto
        ? renderSecretContent(page.id, itemId, item.titulo, content, { dedicated: true, oculto: true, permitidos: item.permitidos, sessao: item.sessao })
        : `<section class="revealed-content">${content}${renderDedicatedControl(page.id, itemId, item.titulo, content, { permitidos: item.permitidos, sessao: item.sessao })}</section>`;
    }).join("");
  }
  function createDedicatedPage(source) {
    const slug = `${source.pageId}-${source.itemId}`.toLocaleLowerCase("pt-BR")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const id = `pista-${slug}`;
    const restricted = source.oculto && !isSecretRevealed(source.pageId, source.itemId);
    const allowedUsers = source.permitidos.length ? ["Mestre", ...source.permitidos.filter(user => user !== "Mestre")] : null;
    const pageData = {
      id,
      tipo: "texto",
      titulo: `PISTA // ${source.title || source.itemId}`,
      subtitulo: "ARQUIVO INDIVIDUAL // INVESTIGAÇÃO",
      sessao: source.sessao || "",
      conteudo: source.content,
      origemDedicada: { paginaId: source.pageId, itemId: source.itemId, oculto: source.oculto, permitidos: source.permitidos, sessao: source.sessao || "" },
      bloqueio: restricted ? { tipo: "restrito_usuarios", permitidos: ["Mestre"] } : allowedUsers ? { tipo: "restrito_usuarios", permitidos: allowedUsers } : null
    };
    const existing = pages.find(page => page.id === id);
    if (existing) Object.assign(existing, pageData);
    else pages.push(pageData);
    session.builder = false;
    renderNavigation();
    openPage(id);
    showNotice("PÁGINA DEDICADA", "Página criada. O salvamento automático enviará a alteração aos jogadores.");
  }
  function escapeHtml(value = "") {
    return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  }
  function normalizePublicUrl(value) {
    const candidate = String(value || "").trim();
    if (!candidate) return "";
    try {
      const url = new URL(candidate);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }
  function mediaUrl(value) {
    const source = String(value || "").trim();
    const proxySetting = String(config.CRIS_API_PROXY_URL || "").trim();
    if (!source || !proxySetting) return source;
    const target = new URL(source, window.location.href);
    if (target.origin === window.location.origin || target.protocol !== "https:") return source;
    const proxyBase = window.CRISImport.normalizeProxyBase(proxySetting);
    return `${proxyBase}/api/asset?url=${encodeURIComponent(target.href)}`;
  }
  function beep(frequency = 660, duration = 0.045) {
    if (!audio.enabled) return;
    try {
      audio.context ||= new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = audio.context.createOscillator();
      const gain = audio.context.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.035, audio.context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.context.currentTime + duration);
      oscillator.connect(gain).connect(audio.context.destination);
      oscillator.start();
      oscillator.stop(audio.context.currentTime + duration);
    } catch (error) {
      console.warn("Áudio do terminal indisponível neste navegador.", error);
    }
  }
  function playBusyTone() {
    if (!audio.enabled) return;
    try {
      audio.context ||= new (window.AudioContext || window.webkitAudioContext)();
      const context = audio.context;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime;
      oscillator.type = "sine";
      oscillator.frequency.value = 425;
      oscillator.connect(gain);
      gain.connect(context.destination);
      gain.gain.setValueAtTime(0, start);
      for (let pulse = 0; pulse < 3; pulse++) {
        gain.gain.setValueAtTime(0.12, start + pulse * 0.8);
        gain.gain.setValueAtTime(0, start + pulse * 0.8 + 0.38);
      }
      oscillator.start(start);
      oscillator.stop(start + 2.2);
    } catch (error) {
      console.warn("Não foi possível reproduzir o sinal da linha telefônica.", error);
    }
  }
  function showNotice(title, text) {
    $("#notice-title").textContent = title || "DESCOBERTA";
    $("#notice-body").textContent = text || "";
    $("#notice-dialog").showModal();
    beep(790);
  }
  function openPage(id) {
    const page = pages.find(item => item.id === id);
    if (!page) return;
    if ((!session.master && (page.oculto || isSessionHidden(page.sessao))) || (page.bloqueio?.tipo === "restrito_usuarios" && !page.bloqueio.permitidos.includes(session.user))) {
      const fallback = pages.find(candidate => candidate.id !== id && (session.master || !candidate.oculto) &&
        (!candidate.bloqueio || candidate.bloqueio.tipo !== "restrito_usuarios" || candidate.bloqueio.permitidos.includes(session.user)));
      if (fallback) openPage(fallback.id);
      return;
    }
    if (session.pageId && session.pageId !== id) session.previousPageId = session.pageId;
    if (session.pageId !== id) session.imageSide = "frente";
    clearSequenceTimers();
    session.mapPlacingLight = false;
    if (physicsFrame !== null) cancelAnimationFrame(physicsFrame);
    physicsFrame = null;
    if (mapRuntime) { mapRuntime.dispose(); mapRuntime = null; }
    session.pageId = id;
    const focusedPage = ["mapa_3d", "modelo3d"].includes(page.tipo) || Boolean(page.origemDedicada);
    document.body.classList.toggle("dedicated-focus", focusedPage);
    document.body.classList.toggle("tactical-focus", page.tipo === "mapa_3d");
    document.body.classList.toggle("model-focus", page.tipo === "modelo3d");
    session.sequence = [];
    $("#crumb").textContent = page.titulo;
    $("#page-content").innerHTML = "";
    renderNavigation();
    renderPage(page);
    beep(520);
  }
  function exitFocusedPage() {
    const target = session.previousPageId && session.previousPageId !== session.pageId
      ? session.previousPageId
      : pages.find(page => page.id !== session.pageId)?.id || config.PAGINA_PADRAO;
    openPage(target);
  }
  function renderNavigation() {
    const nav = $("#page-nav");
    const available = pages.filter(page => {
      const lock = page.bloqueio;
      return (session.master || (!page.oculto && !isSessionHidden(page.sessao))) &&
        !(lock && lock.tipo === "restrito_usuarios" && !lock.permitidos.includes(session.user));
    });
    $("#page-count").textContent = String(available.length).padStart(2, "0");
    let previousSession = null;
    let lockedContentNumber = 0;
    nav.innerHTML = available.map(page => {
      const sessionName = page.sessao?.trim() || "SEM SESSÃO";
      const locked = page.bloqueio && page.bloqueio.tipo !== "restrito_usuarios" && !session.unlocked.has(page.id);
      const active = page.id === session.pageId;
      const title = locked && !session.master
        ? `CONTEÚDO BLOQUEADO // NÚMERO (${++lockedContentNumber})`
        : page.titulo;
      const heading = sessionName !== previousSession ? `<div class="nav-session-heading">${escapeHtml(sessionName)}</div>` : "";
      previousSession = sessionName;
      return `${heading}<button class="nav-item ${active ? "active" : ""}" data-page="${escapeHtml(page.id)}"><span class="nav-icon">${locked ? "▣" : "›"}</span><span>${escapeHtml(title)}</span>${locked ? '<span class="lock-mark">LOCK</span>' : ""}</button>`;
    }).join("");
    nav.onclick = event => {
      const button = event.target.closest("[data-page]");
      if (button) requestPage(button.dataset.page);
    };
  }
  function requestPage(id) {
    const page = pages.find(item => item.id === id);
    if (!page) return;
    if (!session.master && (page.oculto || isSessionHidden(page.sessao))) return;
    if (session.pageId !== id) clearSequenceTimers();
    const lock = page.bloqueio;
    if (!lock) return openPage(id);
    if (lock.tipo === "restrito_usuarios") {
      if (lock.permitidos.includes(session.user)) openPage(id);
      return;
    }
    if (session.unlocked.has(id)) return openPage(id);
    if (lock.tipo === "senha") {
      const answer = prompt(`ARQUIVO BLOQUEADO\nDICA: ${lock.dica || "Nenhuma dica disponível."}\n\nINSIRA A PALAVRA-CHAVE:`);
      if (answer === null) return;
      if (answer.trim().toLocaleLowerCase("pt-BR") === String(lock.senha).toLocaleLowerCase("pt-BR")) {
        session.unlocked.add(id);
        saveInvestigationProgress();
        openPage(id);
      } else showNotice("ACESSO NEGADO", "Chave inválida. A tentativa foi registrada.");
      return;
    }
    if (lock.tipo === "cliques_sequencia") {
      session.pageId = id;
      session.sequence = [];
      renderNavigation();
      renderSequenceLock(page);
    }
  }
  function renderSequenceLock(page) {
    session.sequence = [];
    session.patternVisited = new Set();
    $("#crumb").textContent = page.titulo;
    $("#page-content").innerHTML = `<div class="page-heading"><div class="eyebrow">ARQUIVO CRIPTOGRAFADO // PADRÃO 3×3</div><h1>${escapeHtml(page.titulo)}</h1><p>INSIRA A SEQUÊNCIA DE ACESSO</p></div><div class="sequence-grid" aria-label="Grade de desbloqueio">${["topo-esquerda", "topo-centro", "topo-direita", "meio-esquerda", "centro", "meio-direita", "baixo-esquerda", "baixo-centro", "baixo-direita"].map(zone => `<button data-zone="${zone}" aria-label="${zone}"></button>`).join("")}</div><p id="sequence-feedback" class="message">PADRÃO AGUARDANDO // ERRO SÓ É INDICADO APÓS A TENTATIVA</p>`;
    const feedback = $("#sequence-feedback");
    const failAttempt = () => {
      clearSequenceTimers();
      session.sequence = [];
      session.patternVisited.clear();
      $$(".sequence-grid button").forEach(item => item.classList.remove("selected"));
      feedback.textContent = "PADRÃO INCORRETO // TENTE NOVAMENTE";
      beep(180, 0.12);
    };
    $(".sequence-grid").onclick = event => {
      const button = event.target.closest("[data-zone]");
      if (!button) return;
      if (session.patternVisited.has(button.dataset.zone)) return;
      if (sequenceTimeout === null) {
        const startedAt = Date.now();
        feedback.textContent = "PADRÃO EM ANÁLISE // 5S";
        sequenceTimeout = setTimeout(failAttempt, 5000);
        sequenceCountdown = setInterval(() => {
          const remaining = Math.max(0, Math.ceil(5 - (Date.now() - startedAt) / 1000));
          feedback.textContent = `PADRÃO EM ANÁLISE // ${remaining}S`;
        }, 200);
      }
      const expected = page.bloqueio.zonas;
      session.patternVisited.add(button.dataset.zone);
      session.sequence.push(button.dataset.zone);
      button.classList.add("selected");
      const isCorrectPrefix = session.sequence.every((zone, index) => zone === expected[index]);
      if (isCorrectPrefix && session.sequence.length === expected.length) {
        clearSequenceTimers();
        session.unlocked.add(page.id);
        saveInvestigationProgress();
        feedback.textContent = "PADRÃO ACEITO // ACESSO LIBERADO";
        setTimeout(() => openPage(page.id), 300);
        return;
      }
      feedback.textContent = `PADRÃO EM ANÁLISE // ${session.patternVisited.size}/9 QUADRADOS`;
      beep(640);
      if (session.patternVisited.size === 9) failAttempt();
    };
  }
  function clearSequenceTimers() {
    if (sequenceTimeout !== null) clearTimeout(sequenceTimeout);
    if (sequenceCountdown !== null) clearInterval(sequenceCountdown);
    sequenceTimeout = null;
    sequenceCountdown = null;
  }
  function renderPage(page) {
    if (physicsFrame !== null) cancelAnimationFrame(physicsFrame);
    physicsFrame = null;
    if (mapRuntime) { mapRuntime.dispose(); mapRuntime = null; }
    dedicatedSources.clear();
    const content = $("#page-content");
    const focusedPage = ["mapa_3d", "modelo3d"].includes(page.tipo) || Boolean(page.origemDedicada);
    const visualHotspots = ["mapa_interativo", "imagem_clicavel", "modelo3d"].includes(page.tipo);
    const builderTools = session.master && session.dev && !focusedPage
      ? `<div class="builder-toolbar">${visualHotspots ? `<button id="builder-toggle" class="secondary-button">${session.builder ? "[ SAIR DO CONSTRUTOR ]" : "[+ ADICIONAR PONTO INTERATIVO]"}</button><span>Modo construtor: clique na imagem ou no modelo para posicionar.</span>` : '<button type="button" class="secondary-button" data-add-interactive-point>[+ ADICIONAR PONTO DE CLIQUE]</button>'}${["mapa_interativo", "imagem_clicavel"].includes(page.tipo) ? '<button id="image-sides-edit" class="secondary-button">[ EDITAR FRENTE / VERSO ]</button>' : ""}${["texto", "relatorio"].includes(page.tipo) ? '<button id="audio-manager" class="secondary-button">[+ ADICIONAR / EDITAR ÁUDIO]</button>' : ""}<button id="export-config" class="secondary-button">[ EXPORTAR CONFIG.JS ]</button></div>` : "";
    const terminalTools = session.master && session.dev && page.id === config.PAGINA_PADRAO && !focusedPage
      ? '<div class="builder-toolbar terminal-dev-actions" aria-label="Gerenciar pistas e sessões"><span>GERENCIAR TERMINAL:</span><button type="button" class="secondary-button" data-clue-add>[+ ADICIONAR PISTA]</button><button type="button" class="secondary-button" data-session-add>[+ ADICIONAR SESSÃO]</button></div>'
      : "";
    const header = `<div class="page-heading"><div class="eyebrow">${escapeHtml(page.subtitulo || `ARQUIVO // ${page.tipo.toUpperCase()}`)}${sessionBadge(page.sessao)}</div><h1>${escapeHtml(page.titulo)}</h1><div class="heading-rule"></div></div>`;
    let body = "";
    if (page.tipo === "texto" || page.tipo === "relatorio") {
      const protocol = config.PROTOCOLO_ATIVO;
      const protocolMarkup = `<b>${escapeHtml(protocol.titulo)}</b><br>${escapeHtml(protocol.texto)}`;
      const text = (page.conteudo || "").replaceAll("{{usuario}}", escapeHtml(session.user)).replaceAll("{{PROTOCOLO_ATIVO}}", protocolMarkup);
      const documentContent = `<article class="document ${page.tipo === "relatorio" ? "report" : ""}">${text}</article>`;
      body = `${page.conteudoOculto ? renderSecretContent(page.id, "conteudo", page.titulo, documentContent) : documentContent}${(page.blocos || []).map((block, index) => renderBlock(block, page, index)).join("")}`;
    } else if (page.tipo === "modelo3d") body = renderModel(page);
    else if (page.tipo === "mapa_3d") body = renderMap3D(page);
    else if (page.tipo === "mapa_interativo" || page.tipo === "imagem_clicavel") body = renderImage(page);
    else if (page.tipo === "site_investigativo") body = renderSiteClue(page);
    else if (page.tipo === "telefone_interativo") body = renderPhonePuzzle(page);
    else if (page.tipo === "fisica_interativa") body = renderPhysics(page);
    else body = `<div class="callout">TIPO DE PÁGINA NÃO SUPORTADO: ${escapeHtml(page.tipo)}</div>`;
    if (["mapa_3d", "modelo3d"].includes(page.tipo)) {
      content.innerHTML = body;
    } else {
      const exit = page.origemDedicada ? '<button type="button" class="focus-exit" data-focus-exit>[ VOLTAR AO TERMINAL ]</button>' : "";
      content.innerHTML = `${exit}${header}${terminalTools}${builderTools}${renderConfiguredSecrets(page)}${body}${renderInteractivePoints(page)}`;
    }
    bindPageInteractions(page);
  }
  function renderBlock(block, page, index) {
    if (!isAllowedContent(block.permitidos, block.sessao)) return "";
    let markup = "";
    let audioEditor = "";
    if (block.tipo === "log") {
      const player = block.src
        ? `<div class="audio-player" data-audio-player data-duration="${escapeHtml(block.duracao || "")}"><audio class="audio-media" preload="metadata" src="${escapeHtml(mediaUrl(block.src))}"></audio><button type="button" class="audio-play" data-audio-play aria-label="Reproduzir áudio">▶</button><input class="audio-seek" data-audio-seek type="range" min="0" max="1000" step="1" value="0" aria-label="Posição do áudio" disabled><span class="audio-time" data-audio-time>00:00 / ${escapeHtml(block.duracao || "--:--")}</span><span class="audio-player-message" data-audio-message aria-live="polite"></span></div>`
        : `<div class="audio-wave" aria-hidden="true">${Array.from({ length: 42 }, (_, i) => `<i style="--h:${20 + ((i * 17 + 13) % 70)}%"></i>`).join("")}</div>`;
      markup = `<div class="audio-log"><div class="audio-icon">▶</div><div class="audio-meta"><b>${escapeHtml(block.titulo)}</b><span>ÁUDIO RECUPERADO // ${escapeHtml(block.duracao || "00:00")}</span>${player}${block.texto ? `<p>${escapeHtml(block.texto)}</p>` : ""}</div></div>`;
      if (canManageSecrets()) audioEditor = `<button type="button" class="audio-edit-icon" data-audio-edit="${index}" aria-label="Editar áudio" title="Editar áudio">▧</button>`;
    }
    if (block.tipo === "imagem") markup = `<figure class="evidence-image"><figcaption>${escapeHtml(block.titulo)}${canManageSecrets() ? `<button type="button" class="image-edit-icon" data-edit-image-block="${escapeHtml(block.id || `bloco-${index + 1}`)}" aria-label="Alterar imagem" title="Alterar imagem">▧</button>` : ""}</figcaption><img src="${escapeHtml(mediaUrl(block.src))}" alt="${escapeHtml(block.alt)}"><small>${escapeHtml(block.legenda || "")}</small></figure>`;
    if (!markup) return "";
    const blockId = block.id || `bloco-${index + 1}`;
    const content = `${sessionBadge(block.sessao)}${markup}`;
    const visibleContent = audioEditor ? content.replace("</b>", `</b>${audioEditor}`) : content;
    if (!block.oculto) return `${visibleContent}${renderDedicatedControl(page.id, blockId, block.titulo, content, { permitidos: block.permitidos, sessao: block.sessao })}`;
    return renderSecretContent(page.id, blockId, block.titulo, content, { dedicated: true, oculto: true, permitidos: block.permitidos, sessao: block.sessao });
  }
  function setupAudioPlayer(container) {
    const media = $(".audio-media", container);
    const playButton = $("[data-audio-play]", container);
    const seek = $("[data-audio-seek]", container);
    const timeLabel = $("[data-audio-time]", container);
    const message = $("[data-audio-message]", container);
    const durationParts = String(container.dataset.duration || "").split(":").map(Number);
    const fallbackDuration = durationParts.every(Number.isFinite)
      ? durationParts.reduce((total, part) => total * 60 + part, 0)
      : 0;
    const formatTime = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
      const total = Math.floor(seconds);
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const remaining = total % 60;
      return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}` : `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
    };
    const getDuration = () => Number.isFinite(media.duration) && media.duration > 0 ? media.duration : fallbackDuration;
    const update = () => {
      const duration = getDuration();
      const progress = duration > 0 ? Math.min(1, Math.max(0, media.currentTime / duration)) : 0;
      seek.value = String(Math.round(progress * 1000));
      seek.style.setProperty("--audio-progress", `${progress * 100}%`);
      seek.disabled = !(Number.isFinite(media.duration) && media.duration > 0);
      timeLabel.textContent = `${formatTime(media.currentTime)} / ${formatTime(duration)}`;
      playButton.textContent = media.paused ? "▶" : "Ⅱ";
      playButton.setAttribute("aria-label", media.paused ? "Reproduzir áudio" : "Pausar áudio");
    };
    playButton.onclick = () => {
      message.textContent = "";
      if (media.paused) {
        try {
          const playback = media.play();
          if (playback && typeof playback.catch === "function") {
            playback.catch(error => {
              message.textContent = `Não foi possível reproduzir o áudio: ${error.message}`;
              update();
            });
          }
        } catch (error) {
          message.textContent = `Não foi possível reproduzir o áudio: ${error.message}`;
          update();
        }
      } else media.pause();
    };
    seek.oninput = () => {
      if (!Number.isFinite(media.duration) || media.duration <= 0) return;
      media.currentTime = (Number(seek.value) / 1000) * media.duration;
      update();
    };
    ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "seeked"].forEach(type => media.addEventListener(type, update));
    media.addEventListener("error", () => {
      message.textContent = "ARQUIVO DE ÁUDIO INDISPONÍVEL OU EM FORMATO NÃO SUPORTADO.";
      update();
    });
    update();
  }
  function renderImage(page) {
    const side = session.imageSide || "frente";
    const imageSrc = side === "frente"
      ? (Object.prototype.hasOwnProperty.call(page, "imagemFrente") ? page.imagemFrente : page.imagem || page.src || "")
      : page.imagemVerso || "";
    const imageAlt = side === "frente"
      ? page.altFrente || page.alt || page.titulo
      : page.altVerso || page.alt || `${page.titulo} // VERSO`;
    const spots = (page.hotspots || []).map((spot, index) => ({ spot, index }))
      .filter(({ spot }) => (spot.lado || "frente") === side);
    const permittedSpots = spots.filter(({ spot }) => isAllowedContent(spot.permitidos, spot.sessao));
    const visibleSpots = permittedSpots.filter(({ spot, index }) => !spot.oculto || isSecretRevealed(page.id, spot.id || `hotspot-${index + 1}`));
    const hiddenSpots = permittedSpots.filter(({ spot, index }) => spot.oculto && !isSecretRevealed(page.id, spot.id || `hotspot-${index + 1}`));
    const hiddenContent = hiddenSpots.map(({ spot, index }) => renderSecretContent(page.id, spot.id || `hotspot-${index + 1}`, spot.titulo || `PONTO ${index + 1}`, `<p>${escapeHtml(spot.acao?.texto || "Pista interativa lacrada.")}</p>`, { dedicated: true, oculto: true, permitidos: spot.permitidos, sessao: spot.sessao })).join("");
    const dedicatedControls = permittedSpots.filter(({ spot, index }) => !spot.oculto || isSecretRevealed(page.id, spot.id || `hotspot-${index + 1}`))
      .map(({ spot, index }) => renderDedicatedControl(page.id, spot.id || `hotspot-${index + 1}`, spot.titulo || `PONTO ${index + 1}`, `<p>${escapeHtml(spot.acao?.texto || "Pista interativa.")}</p>`, { permitidos: spot.permitidos, sessao: spot.sessao }))
      .join("");
    const image = imageSrc
      ? `<img src="${escapeHtml(mediaUrl(imageSrc))}" alt="${escapeHtml(imageAlt)}">`
      : `<div class="image-side-empty">${side === "verso" ? "VERSO SEM IMAGEM" : "FRENTE SEM IMAGEM"}${canManageSecrets() ? " // CONFIGURE NO MODO DEV" : ""}</div>`;
    return `<div class="image-side-switcher"><button type="button" class="${side === "frente" ? "active" : ""}" data-image-side="frente">FRENTE</button><button type="button" class="${side === "verso" ? "active" : ""}" data-image-side="verso">VERSO</button><span>${session.builder ? "CLIQUE EM UM PONTO PARA EDITÁ-LO OU NO DOCUMENTO PARA ADICIONAR." : "CLIQUE NA IMAGEM PARA LER A TRANSCRIÇÃO."}</span></div><div class="image-stage ${session.builder ? "builder-active" : ""}" id="image-stage">${image}${visibleSpots.map(({ spot, index }) => `<button class="hotspot ${spot.marcadorOculto ? "invisible-spot" : ""}" style="left:${Number(spot.x)}%;top:${Number(spot.y)}%" data-hotspot="${index}" aria-label="${escapeHtml(spot.titulo || "Investigar")}">${spot.marcadorOculto ? "" : `<span>${escapeHtml(spot.titulo || `PONTO ${index + 1}`)}</span>`}</button>`).join("")}<div class="image-coordinates hidden" id="image-coordinates"></div></div>${hiddenContent}${dedicatedControls}<p class="caption">EVIDÊNCIA DOCUMENTAL // FRENTE E VERSO</p>`;
  }
  function renderModel(page) {
    const mobileDevice = window.matchMedia("(max-width: 700px)").matches || navigator.maxTouchPoints > 1;
    const modelSource = mediaUrl(mobileDevice && page.modeloMobile ? page.modeloMobile : page.modelo || page.src || "");
    const spots = page.hotspots || [];
    const markerHtml = spots.map((spot, index) => {
      if (!isAllowedContent(spot.permitidos, spot.sessao)) return "";
      if (spot.oculto && !isSecretRevealed(page.id, spot.id || `hotspot-${index + 1}`)) return "";
      if (!spot.position || !spot.normal) return "";
      return `<button slot="hotspot-hs-${index}" class="model-hotspot ${spot.marcadorOculto ? "invisible-spot" : ""}" data-hotspot="${index}" data-position="${escapeHtml(spot.position)}" data-normal="${escapeHtml(spot.normal)}" aria-label="${escapeHtml(spot.titulo || "Investigar")}">${spot.marcadorOculto ? "" : escapeHtml(spot.titulo || `PONTO ${index + 1}`)}</button>`;
    }).join("");
    const builder = session.master && session.dev
      ? `<button id="builder-toggle" class="secondary-button">${session.builder ? "SAIR DO CONSTRUTOR" : "+ ADICIONAR PONTO"}</button><button id="export-config" class="secondary-button">EXPORTAR CONFIG.JS</button>`
      : "";
    return `<div class="model-focus-view"><div class="model-focus-toolbar"><button type="button" class="secondary-button" data-focus-exit>[ VOLTAR AO TERMINAL ]</button><strong>${escapeHtml(page.titulo)}</strong>${builder}</div><div class="model-frame"><model-viewer id="model-viewer" src="${escapeHtml(modelSource)}" alt="${escapeHtml(page.titulo)}" loading="eager" reveal="auto" camera-controls interaction-prompt="auto" touch-action="none" shadow-intensity="0.35" exposure="0.8" auto-rotate>${markerHtml}</model-viewer><div class="model-overlay">ARRASTE PARA ROTACIONAR <span>ROLE PARA ZOOM</span></div><div id="model-load-error" class="model-load-error hidden" role="alert"><b>MODELO 3D INDISPONÍVEL</b><span></span></div></div>${renderInteractivePoints(page)}</div>`;
  }
  function renderMap3D(page) {
    const participants = sessionManager.getParticipantes();
    const showNames = localStorage.getItem(mapNameStorageKey) !== "false";
    const rosterParticipants = participants.filter(person => {
      const tokens = page.tokens || [];
      const tokenIndex = tokens.findIndex(item => item.participanteId === person.id);
      const token = tokens[tokenIndex];
      return !token || (isAllowedContent(token.permitidos, token.sessao) &&
        (!token.oculto || isSecretRevealed(page.id, token.id || `token-${token.participanteId || tokenIndex + 1}`)));
    });
    const roster = rosterParticipants.map(person => {
      const maximum = Math.max(1, Number(person.pvMax) || 1);
      const current = Math.max(0, Math.min(maximum, Number(person.pvAtual) || 0));
      const side = person.lado === "ameaca" ? "threat" : "ally";
      const token = (page.tokens || []).find(item => item.participanteId === person.id);
      const flashlightControl = !session.master && person.tipoEntidade === "jogador" && person.nome === session.user
        ? `<button type="button" class="map3d-flashlight-toggle" data-map-flashlight="${escapeHtml(person.id)}" aria-pressed="${Boolean(token?.lanterna?.ativa)}">${token?.lanterna?.ativa ? "LANTERNA: LIGADA" : "LANTERNA: APAGADA"}</button>`
        : "";
      return `<div class="map3d-roster-row"><button type="button" class="map3d-roster-entry ${side}" data-map-focus="${escapeHtml(person.id)}" title="Centralizar câmera em ${escapeHtml(person.nome)}"><i></i><span><b>${escapeHtml(person.nome)}</b><small>${escapeHtml(person.ativo === false ? "INATIVO" : person.lado === "ameaca" ? "AMEAÇA" : "EQUIPE")}</small></span><strong>${current}<small>/${maximum}</small></strong><em><i style="width:${100 * current / maximum}%"></i></em></button>${flashlightControl}</div>`;
    }).join("");
    const tokenTargets = [...new Map([
      ...participants.map(person => [person.id, person.nome]),
      ...(page.tokens || []).map(token => [token.participanteId, token.nome || token.participanteId])
    ]).entries()];
    const lightTargets = [
      ...tokenTargets.map(([id, name]) => `<option value="token:${escapeHtml(id)}">${escapeHtml(name)} // PERSONAGEM</option>`),
      ...(page.iluminacoes || []).map((light, index) => `<option value="light:${escapeHtml(light.id || index)}">${escapeHtml(light.id || `LUZ ${index + 1}`)} // FONTE</option>`)
    ].join("");
    const builder = session.master && session.dev ? `
      <button type="button" class="secondary-button" data-add-interactive-point>+ PONTO DE CLIQUE</button>
      <button id="map3d-editor-toggle" class="secondary-button">CONSTRUTOR DE CENA</button>
      <button id="map3d-add-light" class="secondary-button">${session.mapPlacingLight ? "CANCELAR LUZ" : "+ POSICIONAR LUZ"}</button>
      <button id="map3d-blackout" class="secondary-button" aria-pressed="${Boolean(page.blecaute)}">${page.blecaute ? "DESATIVAR BLECAUTE" : "BLECAUTE"}</button>
      <button id="map3d-export" class="secondary-button">EXPORTAR CONFIG.JS</button>` : "";
    const editor = session.master && session.dev ? `
      <section id="map3d-editor-panel" class="map3d-editor-panel hidden" aria-label="Construtor visual do mapa">
        <div class="map3d-editor-heading"><b>CONSTRUTOR DE CENA</b><button type="button" id="map3d-editor-close" aria-label="Fechar construtor">×</button></div>
        <div class="map3d-editor-section">
          <b>GRADE MODULAR</b>
          <div class="map3d-grid-controls"><span>LARGURA</span><button type="button" data-map3d-grid="largura:-1">−</button><button type="button" data-map3d-grid="largura:1">+</button><span>PROFUNDIDADE</span><button type="button" data-map3d-grid="profundidade:-1">−</button><button type="button" data-map3d-grid="profundidade:1">+</button></div>
        </div>
        <div class="map3d-editor-section">
          <b>FERRAMENTA DE CENA</b>
          <div class="map3d-tool-grid">
            <button type="button" data-map3d-tool="select" class="active">SELECIONAR</button>
            <button type="button" data-map3d-tool="parede">PAREDE</button>
            <button type="button" data-map3d-tool="porta">PORTA</button>
            <button type="button" data-map3d-tool="janela">JANELA</button>
            <button type="button" data-map3d-tool="fumaca">FUMAÇA</button>
            <button type="button" data-map3d-tool="prop">PROP 3D</button>
            <button type="button" data-map3d-tool="piso">SELECIONAR PISO</button>
          </div>
          <label>ORIENTAÇÃO DA PAREDE<select id="map3d-wall-axis"><option value="x">EIXO X</option><option value="z">EIXO Z</option></select></label>
          <label>TEXTURA INICIAL<select id="map3d-wall-preset"><option value="">PERSONALIZADA</option>${(window.CRIS_ASSETS_INICIAIS?.paredes || []).map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.titulo)}</option>`).join("")}</select></label>
          <label>PNG DE PAREDE / PORTA<input id="map3d-wall-image" type="text" placeholder="./mapas/parede.png"></label>
          <label>FUNDO PRETO // LARGURA <input id="map3d-wall-back" type="range" min="0" max="0.8" step="0.05" value="0.15"></label>
          <button type="button" id="map3d-structure-apply" class="secondary-button">APLICAR À ESTRUTURA SELECIONADA</button>
          <button type="button" id="map3d-door-toggle" class="secondary-button" disabled>ABRIR / FECHAR PORTA</button>
          <p id="map3d-structure-status" class="map3d-editor-status">Clique numa célula para adicionar estrutura; selecione uma estrutura para editar.</p>
        </div>
        <div class="map3d-editor-section">
          <b>PROPS 3D</b>
          <label>OBJETO<select id="map3d-prop-kind">${(window.CRIS_ASSETS_INICIAIS?.props || []).map(prop => `<option value="${escapeHtml(prop.id)}">${escapeHtml(prop.titulo)}</option>`).join("")}</select></label>
          <label class="inline-check"><input id="map3d-prop-blocks-light" type="checkbox" checked> BLOQUEIA LUZ E VISÃO</label>
          <label class="inline-check"><input id="map3d-prop-blackout-exempt" type="checkbox"> LUZ DO PROP IGNORA BLECAUTE</label>
          <button type="button" id="map3d-prop-remove" class="secondary-button" disabled>REMOVER PROP SELECIONADO</button>
          <p id="map3d-prop-status" class="map3d-editor-status">Ative PROP 3D e clique no piso para posicionar.</p>
        </div>
        <div class="map3d-editor-section">
          <b>PINTURA DE PISO</b>
          <label>TEXTURA INICIAL<select id="map3d-floor-preset"><option value="">PERSONALIZADA</option>${(window.CRIS_ASSETS_INICIAIS?.pisos || []).map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.titulo)}</option>`).join("")}</select></label>
          <label>IMAGEM DO PISO<input id="map3d-floor-image" type="text" placeholder="./mapas/piso.png"></label>
          <label>MODO<select id="map3d-floor-mode"><option value="tile">REPETIR POR CÉLULA</option><option value="mapa">IMAGEM ÚNICA NO MAPA</option></select></label>
          <div class="map3d-tool-grid"><button type="button" id="map3d-floor-apply" class="secondary-button" disabled>PINTAR CÉLULAS SELECIONADAS</button><button type="button" id="map3d-floor-set-map" class="secondary-button">APLICAR AO MAPA INTEIRO</button><button type="button" id="map3d-floor-clear" class="secondary-button">LIMPAR PINTURA LOCAL</button></div>
          <p id="map3d-floor-status" class="map3d-editor-status">Ative SELECIONAR PISO e arraste pelas células.</p>
        </div>
        <div class="map3d-editor-section">
          <b>ILUMINAÇÃO DINÂMICA</b>
          <label>PERSONAGEM / FONTE<select id="map3d-light-target">${lightTargets}</select></label>
          <label class="inline-check"><input id="map3d-light-blackout-exempt" type="checkbox"> MANTER ACESA NO BLECAUTE</label>
          <label class="inline-check" id="map3d-flashlight-active-wrap"><input id="map3d-flashlight-active" type="checkbox"> LANTERNA LIGADA</label>
          <label>TIPO DA FONTE<select id="map3d-light-kind"><option value="feixe">FEIXE DIRECIONAL</option><option value="ambiente">LUZ PONTUAL</option></select></label>
          <label>ALCANCE <input id="map3d-light-range" type="range" min="0.5" max="20" step="0.5" value="6"></label>
          <label>INTENSIDADE <input id="map3d-light-intensity" type="range" min="0" max="20" step="0.5" value="9"></label>
          <label>ABERTURA DO FEIXE <input id="map3d-light-angle" type="range" min="0.08" max="1.3" step="0.02" value="0.55"></label>
          <label>DIREÇÃO <input id="map3d-light-direction" type="range" min="-3.14" max="3.14" step="0.05" value="0"></label>
          <button type="button" id="map3d-light-apply" class="secondary-button">SALVAR PARÂMETROS DA LUZ</button>
        </div>
        <div class="map3d-editor-section">
          <b>NÉVOA AMBIENTAL</b>
          <label class="inline-check"><input id="map3d-fog-enabled" type="checkbox"> ATIVAR NÉVOA PERSISTENTE</label>
          <label>TIPO<select id="map3d-fog-type"><option value="baixa">BAIXA // CAMADA DE NÉVOA</option><option value="espessa">ESPESSA // NÉVOA GLOBAL</option></select></label>
          <div class="map3d-fog-fields"><label>COR<input id="map3d-fog-color" type="color" value="#87938b"></label><label>DENSIDADE<input id="map3d-fog-density" type="range" min="0.005" max="0.08" step="0.005" value="0.025"></label><label>ALTURA<input id="map3d-fog-height" type="range" min="0.2" max="1.4" step="0.05" value="0.65"></label></div>
          <button type="button" id="map3d-fog-save" class="secondary-button">SALVAR CONFIGURAÇÃO DA NÉVOA</button>
          <p class="map3d-editor-status">Clique numa fumaça pontual para removê-la enquanto o construtor está aberto.</p>
        </div>
      </section>` : "";
    return `<div class="map3d-focus-view"><div class="map3d-toolbar"><span class="map3d-scene-title"><small>CENA TÁTICA</small><b>${escapeHtml(page.titulo)}</b><i>ARRASTE PARA GIRAR · SCROLL PARA ZOOM</i></span><div aria-label="Ferramentas da cena"><button type="button" id="map3d-roster-toggle" class="secondary-button" aria-expanded="true">EQUIPE</button><button type="button" id="map3d-names-toggle" class="secondary-button" aria-pressed="${showNames}" title="Mostrar ou ocultar nomes dos tokens">${showNames ? "NOMES: VISÍVEIS" : "NOMES: OCULTOS"}</button>${builder}<button id="map3d-reset" class="secondary-button">CENTRALIZAR CÂMERA</button><button type="button" class="secondary-button" data-focus-exit>[ VOLTAR AO TERMINAL ]</button></div></div>${editor}<aside id="map3d-roster" class="map3d-roster" aria-label="Participantes da cena"><header><b>NA CENA</b><span>${rosterParticipants.length}</span></header><div>${roster || '<p class="map3d-roster-empty">Nenhum participante visível nesta cena.</p>'}</div><small>Selecione um agente para centralizar a câmera.</small></aside><div id="map3d-view" class="map3d-view" style="height:${Math.max(360, Number(page.altura) || 520)}px"><div class="map3d-loading">CARREGANDO CENA...</div></div><p id="map3d-distance" class="map3d-distance" aria-live="polite">CTRL + ARRASTE NO MAPA PARA MEDIR // 6 QUADRADOS = 9 M</p>${renderInteractivePoints(page)}</div>`;
  }
  function renderInteractivePoints(page) {
    const points = (page.pontosInterativos || []).map((point, index) => ({ point, index }))
      .filter(({ point }) => isAllowedContent(point.permitidos, point.sessao))
      .filter(({ point, index }) => !point.oculto || isSecretRevealed(page.id, point.id || `ponto-${index + 1}`));
    if (!points.length) return "";
    const controls = points.map(({ point, index }) => {
      const title = point.titulo || `PONTO ${index + 1}`;
      const markerClass = point.marcadorOculto ? "invisible-spot" : "";
      const edit = canManageSecrets()
        ? `<button type="button" class="interactive-point-edit" data-edit-interactive-point="${index}">EDITAR</button>`
        : "";
      return `<div class="interactive-point-entry"><button type="button" class="interactive-point ${markerClass}" data-interactive-point="${index}" aria-label="${escapeHtml(title)}" title="${point.marcadorOculto ? "" : escapeHtml(title)}">${point.marcadorOculto ? "" : escapeHtml(title)}</button>${edit}</div>`;
    }).join("");
    const hiddenOnly = !canManageSecrets() && points.every(({ point }) => point.marcadorOculto);
    const heading = hiddenOnly ? "" : "<h2>PONTOS DE INVESTIGAÇÃO</h2>";
    return `<section class="interactive-points ${canManageSecrets() ? "dev-points" : ""} ${hiddenOnly ? "hidden-only-points" : ""}" aria-label="Pontos de investigação">${heading}<div class="interactive-point-list">${controls}</div></section>`;
  }
  function renderSiteClue(page) {
    const source = page.codigoSite || "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><title>Arquivo</title><body><h1>ARQUIVO NÃO CONFIGURADO</h1></body></html>";
    return `<iframe class="site-clue-frame" title="${escapeHtml(page.titulo)}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" srcdoc="${escapeHtml(source)}"></iframe>`;
  }
  function renderPhonePuzzle(page) {
    const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
    return `<section class="phone-puzzle" aria-label="Telefone fixo interativo"><div class="phone-puzzle-display"><span>LINHA // TERMINAL ANALÓGICO</span><output id="phone-number" aria-live="polite"></output><p id="phone-feedback">ARRASTE SOBRE OS DÍGITOS PARA DISCÁ-LOS</p></div><div id="phone-keypad" class="phone-keypad">${digits.map(digit => `<button type="button" class="phone-digit" data-phone-digit="${digit}" aria-label="Discar ${digit}">${digit}</button>`).join("")}</div><div class="phone-actions"><button type="button" id="phone-reset" class="secondary-button">LIMPAR NÚMERO</button></div></section>`;
  }
  function setupPhonePuzzle(page) {
    const keypad = $("#phone-keypad");
    const numberDisplay = $("#phone-number");
    const feedback = $("#phone-feedback");
    const correctNumber = String(page.numeroCorreto || "").replace(/\D/g, "");
    if (!correctNumber) {
      feedback.textContent = "LINHA DESCONECTADA";
      keypad.setAttribute("aria-disabled", "true");
      return;
    }
    let entered = "";
    let selectedDigit = "";
    let dragging = false;
    let locked = false;
    const buttons = $$(".phone-digit", keypad);
    const updateDisplay = () => { numberDisplay.textContent = entered.replace(/./g, "•"); };
    const reset = () => {
      entered = "";
      selectedDigit = "";
      dragging = false;
      locked = false;
      buttons.forEach(button => { button.disabled = false; button.classList.remove("selected"); });
      updateDisplay();
      feedback.textContent = "ARRASTE SOBRE OS DÍGITOS PARA DISCÁ-LOS";
    };
    const finishCall = () => {
      locked = true;
      buttons.forEach(button => { button.disabled = true; });
      const action = page.acaoAoAcertar || { tipo: "mensagem", texto: "A linha conecta por alguns segundos." };
      if (entered !== correctNumber) {
        feedback.textContent = "A LINHA CAI // SINAL DE OCUPADO";
        playBusyTone();
        const currentFeedback = feedback;
        setTimeout(() => { if (currentFeedback.isConnected) reset(); }, 2300);
        return;
      }
      feedback.textContent = "CONEXÃO ESTABELECIDA";
      beep(780);
      if (action.tipo === "pagina" && action.pagina) {
        setTimeout(() => requestPage(action.pagina), 450);
      } else {
        if (action.tipo === "audio" && action.audio) {
          const player = new window.Audio(mediaUrl(action.audio));
          player.play().catch(error => showNotice("ÁUDIO INDISPONÍVEL", `Não foi possível reproduzir a pista: ${error.message}`));
        }
        showNotice(action.titulo || "LINHA CONECTADA", action.texto || (action.tipo === "audio" ? "Uma gravação começa a tocar." : "A linha conecta, mas não há mensagem registrada."));
      }
    };
    const dial = digit => {
      if (locked) return;
      if (!/^\d$/.test(digit)) {
        beep(220, 0.035);
        return;
      }
      entered += digit;
      updateDisplay();
      beep(540 + Number(digit) * 24, 0.035);
      if (entered.length === correctNumber.length) finishCall();
    };
    keypad.addEventListener("pointerdown", event => {
      const button = event.target.closest("[data-phone-digit]");
      if (!button || locked) return;
      dragging = true;
      selectedDigit = button.dataset.phoneDigit;
      button.classList.add("selected");
      keypad.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    keypad.addEventListener("pointermove", event => {
      if (!dragging) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-phone-digit]");
      if (target && keypad.contains(target)) {
        selectedDigit = target.dataset.phoneDigit;
        buttons.forEach(button => button.classList.toggle("selected", button === target));
      }
    });
    keypad.addEventListener("pointerup", () => {
      if (!dragging) return;
      const digit = selectedDigit;
      dragging = false;
      buttons.forEach(button => button.classList.remove("selected"));
      dial(digit);
    });
    keypad.addEventListener("pointercancel", () => {
      dragging = false;
      selectedDigit = "";
      buttons.forEach(button => button.classList.remove("selected"));
    });
    keypad.addEventListener("click", event => {
      const button = event.target.closest("[data-phone-digit]");
      if (button && event.detail === 0) dial(button.dataset.phoneDigit);
    });
    $("#phone-reset").onclick = reset;
  }
  async function setupMap3D(page) {
    liveTokenPositions.delete(page.id);
    const mount = $("#map3d-view");
    const nameLabels = [];
    let showNames = localStorage.getItem(mapNameStorageKey) !== "false";
    const grade = page.grade || {};
    const gridWidth = Math.max(4, Number(grade.largura) || 14);
    const gridDepth = Math.max(4, Number(grade.profundidade) || 10);
    const cell = Math.max(0.5, Number(grade.tamanho) || 1);
    const participants = sessionManager.getParticipantes();
    const configuredTokens = (page.tokens || []).filter(token => isAllowedContent(token.permitidos, token.sessao)).map(token => ({ ...token }));
    const blackout = Boolean(page.blecaute);
    const configuredLights = (page.iluminacoes || []).filter((light, index) =>
      isAllowedContent(light.permitidos, light.sessao) &&
      (!light.oculto || isSecretRevealed(page.id, light.id || `luz-${index + 1}`)) &&
      (!blackout || light.excecaoBlecaute === true));
    const configuredProps = (page.props3d || []).filter(prop =>
      isAllowedContent(prop.permitidos, prop.sessao));
    const configuredWalls = Array.isArray(page.paredes) ? page.paredes : [];
    const configuredSmoke = Array.isArray(page.fumacas) ? page.fumacas : [];
    const assigned = new Set((page.tokens || []).map(token => token.participanteId));
    const baseTokens = configuredTokens.filter((token, index) => !token.oculto || isSecretRevealed(page.id, token.id || `token-${token.participanteId || index + 1}`));
    participants.filter(person => !assigned.has(person.id)).forEach((person, index) => {
      baseTokens.push({ participanteId: person.id, x: (index % 5) - 2, z: Math.floor(index / 5) - 1, cor: person.lado === "ameaca" ? "#bd695d" : "#79b58a", luzRaio: 0.8 });
    });
    let savedPositions = {};
    if (!campaignSync.loaded) {
      try { savedPositions = JSON.parse(localStorage.getItem(`cris-map-positions-${page.id}`) || "{}"); }
      catch (error) { console.warn("Posições salvas do mapa são inválidas; usando a configuração.", error); }
    }
    const tokens = baseTokens.map(token => ({ ...token, ...(savedPositions[token.participanteId] || {}) }));
    const tokenInfo = tokens.map(token => ({
      ...token,
      participant: participants.find(person => person.id === token.participanteId) || {
        id: token.participanteId, nome: token.nome || token.participanteId, tipoEntidade: "npc", lado: "neutro"
      }
    }));
    const canMove = session.master && session.dev;
    $("#map3d-reset").onclick = () => {
      if (mapRuntime && mapRuntime.resetCamera) mapRuntime.resetCamera();
    };

    function saveTokenPositions() {
      const positions = Object.fromEntries(tokenInfo.map(token => [token.participanteId, { x: token.x, z: token.z }]));
      localStorage.setItem(`cris-map-positions-${page.id}`, JSON.stringify(positions));
      page.tokens ||= [];
      tokenInfo.forEach(token => {
        const existing = page.tokens.find(item => item.participanteId === token.participanteId);
        if (existing) { existing.x = token.x; existing.z = token.z; }
        else page.tokens.push({ participanteId: token.participanteId, x: token.x, z: token.z, cor: token.cor, luzRaio: token.luzRaio });
      });
    }
    function updateRuntimeTokenPosition(participantId, x, z) {
      const token = tokenInfo.find(item => item.participanteId === participantId);
      if (!token) return;
      token.x = x;
      token.z = z;
    }

    function showDistance(squares) {
      const meters = squares * 1.5;
      const format = value => value.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
      $("#map3d-distance").textContent = `DISTÂNCIA // ${format(squares)} QUADRADOS = ${format(meters)} M`;
    }

    function renderFallback(reason) {
      if (!mount.isConnected) return;
      mount.innerHTML = `<div class="map3d-fallback ${showNames ? "" : "hide-token-names"}" style="--map-columns:${gridWidth}"><div class="fallback-grid">${tokenInfo.map(token => `<button class="fallback-token" data-map-token="${escapeHtml(token.participanteId)}" aria-label="${escapeHtml(token.participant.nome)}" style="--token-color:${escapeHtml(token.cor || "#86ad8b")};left:${Math.max(3, Math.min(97, 50 + token.x / gridWidth * 100))}%;top:${Math.max(3, Math.min(97, 50 + token.z / gridDepth * 100))}%"><span>${escapeHtml(token.participant.nome)}</span></button>`).join("")}</div><div class="map3d-fallback-note">GRADE 2D // Three.js indisponível: ${escapeHtml(reason)}${canMove ? " // arraste tokens para posicionar" : ""}</div></div>`;
      let activeToken = null;
      let dragStartPosition = null;
      let measureStart = null;
      const gridPoint = event => {
        const rect = mount.getBoundingClientRect();
        return {
          x: ((event.clientX - rect.left) / rect.width - 0.5) * gridWidth,
          z: ((event.clientY - rect.top) / rect.height - 0.5) * gridDepth
        };
      };
      mount.onpointerdown = event => {
        if (event.ctrlKey) {
          measureStart = gridPoint(event);
          mount.setPointerCapture(event.pointerId);
          event.preventDefault();
          showDistance(0);
          return;
        }
        if (!canMove) return;
        activeToken = event.target.closest("[data-map-token]");
        if (activeToken) {
          const token = tokenInfo.find(item => item.participanteId === activeToken.dataset.mapToken);
          dragStartPosition = token ? { x: token.x, z: token.z } : null;
          campaignSync.lastTokenBroadcastAt = 0;
          mount.setPointerCapture(event.pointerId);
          event.preventDefault();
        }
      };
      mount.onpointermove = event => {
        if (measureStart) {
          const point = gridPoint(event);
          showDistance(Math.hypot(point.x - measureStart.x, point.z - measureStart.z));
          return;
        }
        if (!activeToken) return;
        const rect = mount.getBoundingClientRect();
        activeToken.style.left = `${100 * (event.clientX - rect.left) / rect.width}%`;
        activeToken.style.top = `${100 * (event.clientY - rect.top) / rect.height}%`;
        const point = gridPoint(event);
        broadcastLiveTokenPosition(page.id, activeToken.dataset.mapToken,
          Number(point.x.toFixed(2)), Number(point.z.toFixed(2)));
      };
      mount.onpointerup = event => {
        if (measureStart) {
          const point = gridPoint(event);
          showDistance(Math.hypot(point.x - measureStart.x, point.z - measureStart.z));
          measureStart = null;
          return;
        }
        if (!activeToken) return;
        const token = tokenInfo.find(item => item.participanteId === activeToken.dataset.mapToken);
        const rect = mount.getBoundingClientRect();
        token.x = ((event.clientX - rect.left) / rect.width - 0.5) * gridWidth;
        token.z = ((event.clientY - rect.top) / rect.height - 0.5) * gridDepth;
        token.x = Number(token.x.toFixed(2));
        token.z = Number(token.z.toFixed(2));
        broadcastLiveTokenPosition(page.id, token.participanteId, token.x, token.z, true);
        activeToken = null;
        dragStartPosition = null;
        saveTokenPositions();
      };
      mount.onpointercancel = () => {
        if (activeToken && dragStartPosition) {
          activeToken.style.left = `${Math.max(3, Math.min(97, 50 + dragStartPosition.x / gridWidth * 100))}%`;
          activeToken.style.top = `${Math.max(3, Math.min(97, 50 + dragStartPosition.z / gridDepth * 100))}%`;
          broadcastLiveTokenPosition(page.id, activeToken.dataset.mapToken,
            dragStartPosition.x, dragStartPosition.z, true);
        }
        measureStart = null;
        activeToken = null;
        dragStartPosition = null;
      };
      mount.onclick = event => {
        if (event.ctrlKey || !session.master || !session.dev || !session.mapPlacingLight || event.target.closest("[data-map-token]")) return;
        const rect = mount.getBoundingClientRect();
        addMapLight(page, ((event.clientX - rect.left) / rect.width - 0.5) * gridWidth, ((event.clientY - rect.top) / rect.height - 0.5) * gridDepth);
      };
      mapRuntime = {
        pageId: page.id,
        updateTokenPosition(participantId, x, z) {
          updateRuntimeTokenPosition(participantId, x, z);
          const token = tokenInfo.find(item => item.participanteId === participantId);
          if (token) { token.x = x; token.z = z; }
          const element = $$(".fallback-token", mount).find(item => item.dataset.mapToken === participantId);
          if (element) {
            element.style.left = `${Math.max(3, Math.min(97, 50 + x / gridWidth * 100))}%`;
            element.style.top = `${Math.max(3, Math.min(97, 50 + z / gridDepth * 100))}%`;
          }
        },
        getTokenPosition(participantId) {
          const token = tokenInfo.find(item => item.participanteId === participantId);
          return token ? { x: token.x, z: token.z } : null;
        },
        setFlashlight(participantId, active) {
          const token = tokenInfo.find(item => item.participanteId === participantId);
          if (token) token.lanterna = { ...(token.lanterna || {}), ativa: Boolean(active) };
        },
        focusToken(participantId) {
          const element = $$(".fallback-token", mount).find(item => item.dataset.mapToken === participantId);
          if (element) element.scrollIntoView({ block: "nearest", inline: "nearest" });
        },
        setNameVisibility(visible) { mount.classList.toggle("hide-token-names", !visible); },
        dispose() {
          mount.onpointerdown = null;
          mount.onpointermove = null;
          mount.onpointerup = null;
          mount.onpointercancel = null;
          mount.onclick = null;
        }
      };
      applyQueuedLiveTokenPositions(page.id);
    }

    try {
      const threeUrl = "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";
      const controlsUrl = "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js";
      const [THREE, controlsModule] = await Promise.all([import(threeUrl), import(controlsUrl)]);
      if (!mount.isConnected) return;
      const { OrbitControls } = controlsModule;
      mount.innerHTML = "";
      mount.onpointerdown = null; mount.onpointermove = null; mount.onpointerup = null;
      const scene3d = new THREE.Scene();
      scene3d.background = new THREE.Color("#090e0c");
      const fogSettings = page.nevoa || {};
      const fogDensity = Number(fogSettings.densidade);
      const normalizedFogDensity = Number.isFinite(fogDensity) ? Math.max(0.001, Math.min(0.12, fogDensity)) : 0.025;
      if (fogSettings.ativa && fogSettings.tipo === "espessa") {
        scene3d.fog = new THREE.FogExp2(fogSettings.cor || "#87938b", normalizedFogDensity);
      }
      const camera = new THREE.PerspectiveCamera(48, mount.clientWidth / mount.clientHeight, 0.1, 100);
      camera.position.set(0, Math.max(gridWidth, gridDepth) * 0.8, Math.max(gridWidth, gridDepth) * 0.95);
      const mobileDevice = window.matchMedia("(max-width: 700px)").matches || navigator.maxTouchPoints > 1;
      const renderer = new THREE.WebGLRenderer({ antialias: !mobileDevice, alpha: false, powerPreference: mobileDevice ? "low-power" : "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobileDevice ? 1 : 2));
      renderer.setSize(mount.clientWidth, mount.clientHeight);
      const hasLightBlockers = configuredWalls.some(item => item.tipo === "parede" || (item.tipo === "porta" && !item.aberta)) ||
        configuredProps.some(item => item.impactaLuz !== false);
      renderer.shadowMap.enabled = !mobileDevice || hasLightBlockers;
      renderer.shadowMap.type = mobileDevice ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
      mount.append(renderer.domElement);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, 0, 0);
      controls.enableDamping = true;
      controls.maxPolarAngle = Math.PI * 0.48;
      controls.minDistance = 5;
      controls.maxDistance = 35;
      scene3d.add(new THREE.HemisphereLight("#b5c5b2", "#18201b", blackout ? 0.035 : 1.5));
      const ambient = new THREE.AmbientLight("#829284", blackout ? 0.015 : 0.45);
      scene3d.add(ambient);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(gridWidth * cell, gridDepth * cell),
        new THREE.MeshStandardMaterial({ color: "#171e1a", roughness: 0.92, metalness: 0.05 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.035;
      floor.receiveShadow = true;
      scene3d.add(floor);
      const sceneTextureLoader = new THREE.TextureLoader();
      const loadTexture = (source, onLoad, label) => {
        if (typeof source !== "string" || !source.trim()) return;
        sceneTextureLoader.load(mediaUrl(source.trim()), texture => {
          if (!mount.isConnected) {
            texture.dispose();
            return;
          }
          texture.colorSpace = THREE.SRGBColorSpace;
          onLoad(texture);
        }, undefined, error => {
          const status = /piso/i.test(label) ? $("#map3d-floor-status") : $("#map3d-structure-status");
          if (status) status.textContent = `${label.toUpperCase()} FALHOU // VERIFIQUE URL, ALLOWLIST E LIMITE DO PROXY DE MÍDIA.`;
          console.warn(`${label} não pôde ser carregada; verifique a URL, a allowlist e o limite do proxy de mídia.`, error);
        });
      };
      const floorSettings = page.piso || {};
      const floorPreset = window.CRIS_ASSETS_INICIAIS?.pisos?.find(item => item.id === floorSettings.preset);
      const floorImage = floorSettings.imagem || floorPreset?.imagem;
      if (floorImage) {
        loadTexture(floorImage, texture => {
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          texture.repeat.set(floorSettings.modo === "tile" ? gridWidth : 1, floorSettings.modo === "tile" ? gridDepth : 1);
          floor.material.map = texture;
          floor.material.color.set("#ffffff");
          floor.material.needsUpdate = true;
        }, "Textura global do piso");
      }
      (floorSettings.celulas || []).forEach(tileData => {
        const x = Number(tileData.gx);
        const z = Number(tileData.gz);
        const worldX = Number.isFinite(Number(tileData.x)) ? Number(tileData.x) : Number.isInteger(x) ? x + 0.5 - gridWidth / 2 : NaN;
        const worldZ = Number.isFinite(Number(tileData.z)) ? Number(tileData.z) : Number.isInteger(z) ? z + 0.5 - gridDepth / 2 : NaN;
        if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return;
        const tile = new THREE.Mesh(
          new THREE.PlaneGeometry(cell, cell),
          new THREE.MeshStandardMaterial({ color: tileData.cor || "#171e1a", roughness: 0.92, metalness: 0.05 })
        );
        tile.rotation.x = -Math.PI / 2;
        tile.position.set(worldX * cell, 0.002, worldZ * cell);
        tile.receiveShadow = true;
        scene3d.add(tile);
        if (tileData.imagem) loadTexture(tileData.imagem, texture => {
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          tile.material.map = texture;
          tile.material.color.set("#ffffff");
          tile.material.needsUpdate = true;
        }, "Textura de piso selecionada");
      });
      const grid = new THREE.GridHelper(Math.max(gridWidth, gridDepth) * cell, Math.max(gridWidth, gridDepth), "#566b59", "#2c382e");
      grid.position.y = 0.006;
      scene3d.add(grid);
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.48);
      const intersectPoint = new THREE.Vector3();
      const tokenMeshes = new Map();
      const lanternRuntime = new Map();
      const lightSources = [];
      const lightBlockers = [];
      const propHitTargets = [];
      const videoElements = [];
      const tokenImageLoader = new THREE.TextureLoader();
      const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const structureHitTargets = [];
      const smokeHitTargets = [];
      const fogClouds = [];
      const selectedFloorCells = new Set();
      const floorSelectionMeshes = new Map();
      let fogTexture = null;
      let activeTool = "select";
      let paintSelecting = false;
      let selectingStructure = false;
      let selectedStructureId = null;
      let selectedPropId = null;
      let visibilityDirty = true;

      function ensureFogTexture() {
        if (fogTexture) return fogTexture;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 128;
        const context = canvas.getContext("2d");
        const gradient = context.createRadialGradient(64, 64, 4, 64, 64, 62);
        gradient.addColorStop(0, "rgba(255,255,255,0.72)");
        gradient.addColorStop(0.35, "rgba(255,255,255,0.36)");
        gradient.addColorStop(1, "rgba(255,255,255,0)");
        context.fillStyle = gradient;
        context.fillRect(0, 0, 128, 128);
        fogTexture = new THREE.CanvasTexture(canvas);
        fogTexture.colorSpace = THREE.SRGBColorSpace;
        return fogTexture;
      }

      function addCloud(id, x, z, radius, height, color, density = 1) {
        const group = new THREE.Group();
        group.position.set(x, height, z);
        group.userData.smokeId = id || "";
        const texture = ensureFogTexture();
        const puffs = id ? 9 : 1;
        for (let index = 0; index < puffs; index += 1) {
          const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: texture,
            color: color || "#a3aaa1",
            transparent: true,
            opacity: (id ? 0.18 : 0.075) * density,
            depthWrite: false
          }));
          const phase = index * 2.399;
          const spread = id ? radius * (0.18 + (index % 4) * 0.14) : 0;
          sprite.position.set(Math.cos(phase) * spread, id ? ((index % 3) - 1) * 0.13 : 0, Math.sin(phase) * spread);
          const puffSize = radius * (id ? 0.95 + (index % 3) * 0.28 : 1.8);
          sprite.scale.set(puffSize, puffSize * (id ? 0.72 : 0.48), 1);
          sprite.userData.smokeId = id || "";
          group.add(sprite);
          if (id) smokeHitTargets.push(sprite);
        }
        scene3d.add(group);
        fogClouds.push({ group, baseY: height, phase: fogClouds.length * 0.9 });
        return group;
      }

      function addWallStructure(structure, index) {
        const type = ["parede", "porta", "janela"].includes(structure.tipo) ? structure.tipo : "parede";
        const orientation = structure.orientacao === "z" ? "z" : "x";
        const height = Math.max(0.8, Number(structure.altura) || 2.4);
        const backing = Math.max(0, Math.min(0.8, Number(structure.fundoPreto) || 0));
        const id = structure.id || `estrutura-${index + 1}`;
        const group = new THREE.Group();
        group.position.set((Number(structure.x) || 0) * cell, 0, (Number(structure.z) || 0) * cell);
        group.rotation.y = orientation === "z" ? -Math.PI / 2 : 0;
        group.userData.structureId = id;
        const markStructure = mesh => {
          mesh.userData.structureId = id;
          structureHitTargets.push(mesh);
          return mesh;
        };
        const addPanel = (width, panelHeight, y, opacity = 1, castShadow = false) => {
          const panel = new THREE.Mesh(
            new THREE.BoxGeometry(width, panelHeight, 0.12),
            new THREE.MeshStandardMaterial({ color: "#070a08", roughness: 0.95, transparent: opacity < 1, opacity, depthWrite: opacity === 1 })
          );
          panel.position.y = y;
          panel.castShadow = castShadow;
          panel.receiveShadow = castShadow;
          markStructure(panel);
          if (castShadow) lightBlockers.push(panel);
          group.add(panel);
          return panel;
        };

        if (type === "janela") {
          const openingHeight = Math.min(1.05, height * 0.55);
          const openingBase = Math.max(0.45, (height - openingHeight) * 0.55);
          const frameWidth = 0.12;
          const vertical = new THREE.Mesh(new THREE.BoxGeometry(frameWidth, openingHeight, 0.16), new THREE.MeshStandardMaterial({ color: "#171d19" }));
          const verticalFar = vertical.clone();
          vertical.position.set(-cell / 2 + frameWidth / 2, openingBase + openingHeight / 2, 0);
          verticalFar.position.set(cell / 2 - frameWidth / 2, openingBase + openingHeight / 2, 0);
          const horizontal = new THREE.Mesh(new THREE.BoxGeometry(cell, frameWidth, 0.16), new THREE.MeshStandardMaterial({ color: "#171d19" }));
          const horizontalFar = horizontal.clone();
          horizontal.position.y = openingBase;
          horizontalFar.position.y = openingBase + openingHeight;
          const frame = new THREE.Group();
          frame.add(vertical, verticalFar, horizontal, horizontalFar);
          frame.children.forEach(mesh => { mesh.castShadow = false; mesh.receiveShadow = false; markStructure(mesh); });
          group.add(frame);
          const glass = new THREE.Mesh(
            new THREE.PlaneGeometry(Math.max(0.2, cell - frameWidth * 2), openingHeight),
            new THREE.MeshBasicMaterial({ color: "#718c88", transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false })
          );
          glass.position.y = openingBase + openingHeight / 2;
          glass.position.z = 0.09;
          markStructure(glass);
          group.add(glass);
        } else {
          const closedDoor = type === "porta" && !structure.aberta;
          const doorOpen = type === "porta" && structure.aberta;
          const wallPanel = addPanel(doorOpen ? 0.14 : cell + backing * 2, height, height / 2, 1, type === "parede" || closedDoor);
          if (doorOpen) wallPanel.position.x = -cell / 2 + 0.07;
          if (structure.imagem && !doorOpen) {
            const imagePlane = new THREE.Mesh(
              new THREE.PlaneGeometry(cell, height),
              new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false })
            );
            imagePlane.position.y = height / 2;
            imagePlane.position.z = 0.071;
            markStructure(imagePlane);
            group.add(imagePlane);
            loadTexture(structure.imagem, texture => {
              imagePlane.material.map = texture;
              imagePlane.material.needsUpdate = true;
            }, `Imagem da ${type}`);
          }
          if (type === "porta" && !structure.aberta) wallPanel.castShadow = true;
        }
        scene3d.add(group);
      }

      function addSceneProp(prop, index) {
        const kind = prop.tipo || prop.assetId || "caixas";
        const id = prop.id || `prop-${index + 1}`;
        const blocksLight = prop.impactaLuz !== false;
        const group = new THREE.Group();
        group.position.set((Number(prop.x) || 0) * cell, 0, (Number(prop.z) || 0) * cell);
        group.rotation.y = Number(prop.rotacao) || 0;
        group.userData.propId = id;
        const stone = new THREE.MeshStandardMaterial({ color: "#68685c", roughness: 0.94 });
        const wood = new THREE.MeshStandardMaterial({ color: "#654b35", roughness: 0.88 });
        const metal = new THREE.MeshStandardMaterial({ color: "#444b47", roughness: 0.64, metalness: 0.35 });
        const part = (geometry, material, x, y, z) => {
          const mesh = new THREE.Mesh(geometry, material);
          mesh.position.set(x, y, z);
          mesh.castShadow = blocksLight;
          mesh.receiveShadow = true;
          mesh.userData.propId = id;
          propHitTargets.push(mesh);
          if (blocksLight) lightBlockers.push(mesh);
          group.add(mesh);
          return mesh;
        };
        if (kind === "altar") {
          part(new THREE.BoxGeometry(1.7, 0.22, 0.9), stone, 0, 0.88, 0);
          part(new THREE.BoxGeometry(0.2, 0.82, 0.2), stone, -0.62, 0.41, -0.28);
          part(new THREE.BoxGeometry(0.2, 0.82, 0.2), stone, 0.62, 0.41, -0.28);
          part(new THREE.BoxGeometry(0.2, 0.82, 0.2), stone, -0.62, 0.41, 0.28);
          part(new THREE.BoxGeometry(0.2, 0.82, 0.2), stone, 0.62, 0.41, 0.28);
        } else if (kind === "caixas") {
          part(new THREE.BoxGeometry(0.85, 0.8, 0.8), wood, -0.35, 0.4, 0);
          part(new THREE.BoxGeometry(0.82, 0.75, 0.82), wood, 0.38, 0.375, -0.04);
          part(new THREE.BoxGeometry(0.78, 0.72, 0.8), wood, 0.02, 1.16, 0.02);
        } else if (kind === "velas") {
          const flameMaterial = new THREE.MeshBasicMaterial({ color: "#ffc46b" });
          [-0.38, 0, 0.38].forEach((x, candleIndex) => {
            part(new THREE.CylinderGeometry(0.08, 0.1, 0.4 + (candleIndex % 2) * 0.1, 10), stone, x, 0.22, candleIndex === 1 ? 0.18 : -0.08);
            const flame = part(new THREE.SphereGeometry(0.055, 8, 6), flameMaterial, x, 0.48 + (candleIndex % 2) * 0.1, candleIndex === 1 ? 0.18 : -0.08);
            flame.visible = !blackout || prop.excecaoBlecaute === true;
          });
          if (prop.emiteLuz !== false && (!blackout || prop.excecaoBlecaute === true)) {
            const candleLight = new THREE.PointLight("#ffc879", 0.45, 2.2, 2);
            candleLight.position.set(group.position.x, 0.7, group.position.z);
            scene3d.add(candleLight);
            lightSources.push({ kind: "point", x: Number(prop.x) || 0, z: Number(prop.z) || 0, range: 2.2, light: candleLight });
          }
        } else if (kind === "sarcofago") {
          part(new THREE.BoxGeometry(1.5, 0.45, 0.75), stone, 0, 0.25, 0);
          part(new THREE.BoxGeometry(1.35, 0.28, 0.65), stone, 0, 0.6, 0);
          part(new THREE.BoxGeometry(0.38, 0.08, 0.16), metal, 0, 0.77, 0);
        } else {
          part(new THREE.BoxGeometry(0.9, 0.85, 0.8), metal, 0, 0.43, 0);
          part(new THREE.BoxGeometry(1.05, 0.1, 0.92), metal, 0, 0.88, 0);
          part(new THREE.BoxGeometry(0.28, 0.4, 0.22), stone, -0.62, 0.18, 0.28);
          part(new THREE.BoxGeometry(0.38, 0.3, 0.28), stone, 0.52, 0.15, -0.3);
        }
        scene3d.add(group);
      }

      function addFloorSelectionCell(gx, gz) {
        const key = `${gx},${gz}`;
        if (selectedFloorCells.has(key)) return;
        selectedFloorCells.add(key);
        const highlight = new THREE.Mesh(
          new THREE.PlaneGeometry(cell, cell),
          new THREE.MeshBasicMaterial({ color: "#9fcf91", transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
        );
        highlight.rotation.x = -Math.PI / 2;
        highlight.position.set((gx + 0.5 - gridWidth / 2) * cell, 0.025, (gz + 0.5 - gridDepth / 2) * cell);
        scene3d.add(highlight);
        floorSelectionMeshes.set(key, highlight);
        const applyButton = $("#map3d-floor-apply");
        if (applyButton) applyButton.disabled = selectedFloorCells.size === 0;
        const status = $("#map3d-floor-status");
        if (status) status.textContent = `${selectedFloorCells.size} CÉLULA(S) SELECIONADA(S). INFORME UMA IMAGEM E APLIQUE.`;
      }

      configuredWalls.forEach(addWallStructure);
      configuredProps.forEach(addSceneProp);
      if (fogSettings.ativa && fogSettings.tipo === "baixa") {
        const cloudCount = 28;
        const lowFogDensity = Math.max(0.1, Math.min(1.8, normalizedFogDensity / 0.025));
        for (let index = 0; index < cloudCount; index += 1) {
          const x = ((index * 37) % gridWidth - gridWidth / 2 + 0.5) * cell;
          const z = ((index * 23) % gridDepth - gridDepth / 2 + 0.5) * cell;
          addCloud("", x, z, Math.max(gridWidth, gridDepth) * 0.12, Number(fogSettings.altura) || 0.65, fogSettings.cor || "#87938b", lowFogDensity);
        }
      }
      configuredSmoke.forEach((smoke, index) => {
        addCloud(smoke.id || `fumaca-${index + 1}`, Number(smoke.x) || 0, Number(smoke.z) || 0,
          Math.max(0.35, Number(smoke.raio) || 1.8), Math.max(0.2, Number(smoke.altura) || 0.8), smoke.cor || "#a3aaa1");
      });

      function addNameLabel(parent, text, height = 1.65) {
        const canvas = document.createElement("canvas");
        canvas.width = 512; canvas.height = 96;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#07100de8"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.font = "600 38px IBM Plex Mono, monospace";
        ctx.fillStyle = "#d1d9d2"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(text.slice(0, 22), canvas.width / 2, canvas.height / 2);
        const texture = new THREE.CanvasTexture(canvas);
        const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
        label.scale.set(1.7, 0.32, 1);
        label.position.set(0, height, 0);
        label.visible = showNames;
        nameLabels.push(label);
        parent.add(label);
        return label;
      }

      tokenInfo.forEach(token => {
        const group = new THREE.Group();
        group.position.set(Number(token.x) * cell, 0, Number(token.z) * cell);
        group.userData.participantId = token.participanteId;
        const color = new THREE.Color(token.cor || (token.participant.lado === "ameaca" ? "#bd695d" : "#79b58a"));
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.4, 0.18, 24), new THREE.MeshStandardMaterial({ color, roughness: 0.52, emissive: color, emissiveIntensity: 0.16 }));
        base.position.y = 0.12; base.castShadow = true; base.receiveShadow = true; base.userData.participantId = token.participanteId;
        const marker = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35 }));
        marker.position.y = 0.55; marker.castShadow = true; marker.userData.participantId = token.participanteId;
        group.add(base, marker);
        const label = addNameLabel(group, token.participant.nome);
        if (typeof token.imagem === "string" && token.imagem.trim()) {
          tokenImageLoader.load(mediaUrl(token.imagem.trim()), texture => {
            if (!mount.isConnected) {
              texture.dispose();
              return;
            }
            texture.colorSpace = THREE.SRGBColorSpace;
            const image = texture.image;
            const aspectRatio = image.height > 0 ? image.width / image.height : 1;
            const configuredHeight = Number(token.imagemAltura);
            const spriteHeight = Number.isFinite(configuredHeight) && configuredHeight > 0 ? configuredHeight : 1.45;
            const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
              map: texture,
              transparent: true,
              alphaTest: 0.08,
              depthWrite: false
            }));
            sprite.scale.set(spriteHeight * aspectRatio, spriteHeight, 1);
            sprite.position.set(0, spriteHeight / 2 + 0.16, 0);
            sprite.userData.participantId = token.participanteId;
            group.remove(marker);
            group.add(sprite);
            label.position.y = spriteHeight + 0.28;
          }, undefined, error => {
            const status = $("#map3d-structure-status");
            if (status) status.textContent = `PNG DE ${token.participant.nome.toUpperCase()} FALHOU // VERIFIQUE URL, ALLOWLIST E LIMITE DO PROXY.`;
            console.warn(`Imagem PNG do token ${token.participant.nome} não pôde ser carregada; verifique a URL, a allowlist e o limite do proxy.`, error);
          });
        }
        const tokenGlowActive = !blackout || token.excecaoBlecaute === true;
        const glowRange = Math.max(0, Number(token.luzRaio) || 0);
        const glow = new THREE.PointLight(color, tokenGlowActive ? 1.35 : 0, glowRange, 2);
        glow.position.set(0, 0.7, 0);
        group.add(glow);
        if (blackout && token.excecaoBlecaute === true && glowRange > 0) {
          lightSources.push({ kind: "point", token, range: glowRange, light: glow });
        }

        const lanternSettings = token.lanterna || {};
        const direction = Number(lanternSettings.direcao) || 0;
        const range = Math.max(0.5, Number(lanternSettings.alcance) || 5);
        const angle = Math.max(0.08, Math.min(1.2, Number(lanternSettings.angulo) || 0.5));
        const target = new THREE.Object3D();
        target.position.set(Math.sin(direction) * range, 0.05, Math.cos(direction) * range);
        group.add(target);
        const configuredIntensity = Number(lanternSettings.intensidade);
        const baseIntensity = Number.isFinite(configuredIntensity) ? Math.max(0, configuredIntensity) : 9;
        const lanternActive = Boolean(lanternSettings.ativa) && (!blackout || lanternSettings.excecaoBlecaute === true);
        const flashlight = new THREE.SpotLight("#ffe5a7", lanternActive ? baseIntensity : 0, range, angle, 0.55, 1.5);
        flashlight.position.set(0, 0.65, 0);
        flashlight.target = target;
        flashlight.castShadow = true;
        flashlight.shadow.mapSize.set(mobileDevice ? 256 : 512, mobileDevice ? 256 : 512);
        group.add(flashlight);
        const shape = new THREE.Shape();
        shape.moveTo(0, 0);
        for (let step = 0; step <= 16; step += 1) {
          const theta = direction - angle + (2 * angle * step) / 16;
          shape.lineTo(Math.sin(theta) * range, Math.cos(theta) * range);
        }
        shape.closePath();
        const beam = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: "#f3d994", transparent: true, opacity: 0.075, side: THREE.DoubleSide, depthWrite: false }));
        beam.rotation.x = -Math.PI / 2;
        beam.position.y = 0.018;
        beam.visible = lanternActive;
        group.add(beam);
        lanternRuntime.set(token.participanteId, { light: flashlight, beam, baseIntensity, token });
        lightSources.push({ kind: "spot", token, range, angle, direction, light: flashlight });

        if (token.video) {
          const video = document.createElement("video");
          video.crossOrigin = "anonymous";
          video.src = mediaUrl(token.video); video.loop = true; video.muted = true; video.autoplay = true; video.playsInline = true;
          video.addEventListener("error", () => {
            const status = $("#map3d-structure-status");
            if (status) status.textContent = `VÍDEO DE ${token.participant.nome.toUpperCase()} FALHOU // VERIFIQUE URL, ALLOWLIST E LIMITE DO PROXY.`;
            console.warn(`Vídeo do token ${token.participant.nome} não pôde ser carregado; verifique a URL, a allowlist e o limite do proxy.`);
          }, { once: true });
          videoElements.push(video);
          const videoTexture = new THREE.VideoTexture(video);
          const videoMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 1.2), new THREE.MeshBasicMaterial({ map: videoTexture, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
          videoMesh.position.set(0, 0.92, 0);
          group.add(videoMesh);
          video.play().catch(error => console.warn(`Vídeo do token ${token.participant.nome} não pôde iniciar.`, error));
        }
        scene3d.add(group);
        tokenMeshes.set(token.participanteId, group);
      });

      configuredLights.forEach(light => {
        const x = Number(light.x) * cell;
        const z = Number(light.z) * cell;
        const height = Math.max(0.35, Number(light.altura) || 2);
        const color = new THREE.Color(light.cor || "#e6d79a");
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(0.11, 12, 8),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 })
        );
        marker.position.set(x, height, z);
        scene3d.add(marker);
        const range = Math.max(0, Number(light.alcance) || 0);
        if (light.tipo === "feixe") {
          const direction = Number(light.direcao) || 0;
          const angle = Math.max(0.08, Math.min(1.3, Number(light.angulo) || 0.5));
          const target = new THREE.Object3D();
          target.position.set(x + Math.sin(direction) * range, 0, z + Math.cos(direction) * range);
          scene3d.add(target);
          const configuredIntensity = Number(light.intensidade);
          const intensity = Number.isFinite(configuredIntensity) ? Math.max(0, configuredIntensity) : 1;
          const spotlight = new THREE.SpotLight(color, intensity, range, angle, 0.65, 1.5);
          spotlight.position.set(x, height, z);
          spotlight.target = target;
          spotlight.castShadow = true;
          scene3d.add(spotlight);
          lightSources.push({ kind: "spot", x: Number(light.x) || 0, z: Number(light.z) || 0, range, angle, direction, light: spotlight });
          const shape = new THREE.Shape();
          shape.moveTo(0, 0);
          for (let step = 0; step <= 18; step += 1) {
            const theta = direction - angle + (2 * angle * step) / 18;
            shape.lineTo(Math.sin(theta) * range, Math.cos(theta) * range);
          }
          shape.closePath();
          const cone = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }));
          cone.rotation.x = -Math.PI / 2;
          cone.position.set(x, 0.02, z);
          scene3d.add(cone);
        } else {
          const configuredIntensity = Number(light.intensidade);
          const intensity = Number.isFinite(configuredIntensity) ? Math.max(0, configuredIntensity) : 1;
          const pointLight = new THREE.PointLight(color, intensity, range, 2);
          pointLight.position.set(x, height, z);
          pointLight.castShadow = hasLightBlockers;
          if (hasLightBlockers) pointLight.shadow.mapSize.set(mobileDevice ? 64 : 128, mobileDevice ? 64 : 128);
          scene3d.add(pointLight);
          lightSources.push({ kind: "point", x: Number(light.x) || 0, z: Number(light.z) || 0, range, light: pointLight });
        }
      });

      function refreshTokenVisibility() {
        if (!visibilityDirty) return;
        visibilityDirty = false;
        if (!blackout) return;
        scene3d.updateMatrixWorld(true);
        const target = new THREE.Vector3();
        const origin = new THREE.Vector3();
        const directionVector = new THREE.Vector3();
        tokenInfo.forEach(token => {
          const group = tokenMeshes.get(token.participanteId);
          if (!group || token.participant.tipoEntidade === "jogador") {
            if (group) group.visible = true;
            return;
          }
          target.set(group.position.x, 0.62, group.position.z);
          const illuminated = lightSources.some(source => {
            if (!source.light || source.light.intensity <= 0 || source.range <= 0) return false;
            source.light.getWorldPosition(origin);
            directionVector.subVectors(target, origin);
            const distance = directionVector.length();
            if (distance > source.range * cell) return false;
            if (source.kind === "spot") {
              const targetX = source.token ? Number(source.token.x) * cell : Number(source.x) * cell;
              const targetZ = source.token ? Number(source.token.z) * cell : Number(source.z) * cell;
              const dx = target.x - targetX;
              const dz = target.z - targetZ;
              const horizontalLength = Math.hypot(dx, dz) || 1;
              const alignment = (dx * Math.sin(source.direction) + dz * Math.cos(source.direction)) / horizontalLength;
              if (alignment < Math.cos(source.angle)) return false;
            }
            const rayDirection = directionVector.normalize();
            raycaster.set(origin, rayDirection);
            raycaster.far = Math.max(0, distance - 0.08);
            const blocked = raycaster.intersectObjects(lightBlockers, false).length > 0;
            raycaster.far = Infinity;
            return !blocked;
          });
          group.visible = illuminated;
        });
      }

      let dragged = null;
      let draggedStartPosition = null;
      let measureStart = null;
      let measureLine = null;
      let animationFrame = null;
      const resizeObserver = new ResizeObserver(() => {
        if (!mount.clientWidth || !mount.clientHeight) return;
        camera.aspect = mount.clientWidth / mount.clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(mount.clientWidth, mount.clientHeight);
      });
      resizeObserver.observe(mount);
      function pointerPosition(event) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
      }
      function updateMeasurement(point) {
        const squares = Math.hypot((point.x - measureStart.x) / cell, (point.z - measureStart.z) / cell);
        showDistance(squares);
        const oldGeometry = measureLine.geometry;
        measureLine.geometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(measureStart.x, 0.035, measureStart.z),
          new THREE.Vector3(point.x, 0.035, point.z)
        ]);
        oldGeometry.dispose();
      }
      function getGridCell() {
        const gx = Math.max(0, Math.min(gridWidth - 1, Math.floor(intersectPoint.x / cell + gridWidth / 2)));
        const gz = Math.max(0, Math.min(gridDepth - 1, Math.floor(intersectPoint.z / cell + gridDepth / 2)));
        return {
          gx,
          gz,
          x: (gx + 0.5 - gridWidth / 2),
          z: (gz + 0.5 - gridDepth / 2)
        };
      }
      function selectStructure(id) {
        selectedStructureId = id;
        const structure = configuredWalls.find(item => (item.id || `estrutura-${configuredWalls.indexOf(item) + 1}`) === id);
        const panel = $("#map3d-editor-panel");
        panel?.classList.remove("hidden");
        if (!structure) return;
        $("#map3d-wall-axis").value = structure.orientacao === "z" ? "z" : "x";
        $("#map3d-wall-image").value = structure.imagem || "";
        $("#map3d-wall-back").value = String(Number(structure.fundoPreto) || 0);
        $("#map3d-door-toggle").disabled = structure.tipo !== "porta";
        $("#map3d-door-toggle").textContent = structure.aberta ? "FECHAR PORTA" : "ABRIR PORTA";
        $("#map3d-structure-status").textContent = `${String(structure.tipo || "parede").toUpperCase()} SELECIONADA // AJUSTE O PNG OU A LARGURA DO FUNDO PRETO.`;
      }
      function placeStructure(type) {
        const cellPosition = getGridCell();
        page.paredes ||= [];
        const axis = $("#map3d-wall-axis").value;
        const existing = page.paredes.find(item =>
          Math.abs(Number(item.x) - cellPosition.x) < 0.02 &&
          Math.abs(Number(item.z) - cellPosition.z) < 0.02 &&
          (item.orientacao || "x") === axis
        );
        if (existing && type === "porta" && existing.tipo === "porta") {
          existing.aberta = !existing.aberta;
        } else if (existing && type === "parede" && existing.tipo === "parede") {
          page.paredes = page.paredes.filter(item => item !== existing);
        } else if (existing) {
          existing.tipo = type;
          existing.aberta = false;
          existing.imagem = $("#map3d-wall-image").value.trim();
          existing.fundoPreto = Number($("#map3d-wall-back").value);
        } else {
          page.paredes.push({
            id: `estrutura-${Date.now()}`,
            x: cellPosition.x,
            z: cellPosition.z,
            orientacao: axis,
            tipo: type,
            aberta: false,
            altura: 2.4,
            imagem: $("#map3d-wall-image").value.trim(),
            fundoPreto: Number($("#map3d-wall-back").value)
          });
        }
        renderPage(page);
      }
      function placeProp() {
        const point = getGridCell();
        const kind = $("#map3d-prop-kind").value || "caixas";
        const definition = window.CRIS_ASSETS_INICIAIS?.props?.find(item => item.id === kind);
        page.props3d ||= [];
        page.props3d.push({
          id: `prop-${Date.now()}`,
          tipo: kind,
          x: point.x,
          z: point.z,
          impactaLuz: $("#map3d-prop-blocks-light").checked,
          emiteLuz: Boolean(definition?.emiteLuz),
          excecaoBlecaute: $("#map3d-prop-blackout-exempt").checked
        });
        renderPage(page);
      }
      function selectProp(id) {
        selectedPropId = id;
        const prop = page.props3d?.find(item => item.id === id);
        $("#map3d-prop-remove").disabled = !prop;
        $("#map3d-prop-status").textContent = prop
          ? `${String(prop.tipo || "PROP").toUpperCase()} SELECIONADO // ${prop.impactaLuz === false ? "DECORATIVO, NÃO BLOQUEIA LUZ" : "BLOQUEIA LUZ E VISÃO"}.`
          : "Ative PROP 3D e clique no piso para posicionar.";
      }
      function addSmokeAtPoint() {
        const point = getGridCell();
        page.fumacas ||= [];
        page.fumacas.push({
          id: `fumaca-${Date.now()}`,
          x: point.x,
          z: point.z,
          raio: 1.8,
          altura: 0.8,
          cor: "#a3aaa1"
        });
        renderPage(page);
      }
      renderer.domElement.addEventListener("pointerdown", event => {
        pointerPosition(event);
        if (event.ctrlKey) {
          if (!raycaster.ray.intersectPlane(groundPlane, intersectPoint)) return;
          measureStart = intersectPoint.clone();
          if (measureLine) {
            scene3d.remove(measureLine);
            measureLine.geometry.dispose();
            measureLine.material.dispose();
          }
          measureLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(measureStart.x, 0.035, measureStart.z),
              new THREE.Vector3(measureStart.x, 0.035, measureStart.z)
            ]),
            new THREE.LineBasicMaterial({ color: "#e1c26e", depthTest: false })
          );
          measureLine.renderOrder = 5;
          scene3d.add(measureLine);
          controls.enabled = false;
          renderer.domElement.setPointerCapture(event.pointerId);
          showDistance(0);
          event.preventDefault();
          return;
        }
        if (session.master && session.dev && session.mapPlacingLight && raycaster.ray.intersectPlane(groundPlane, intersectPoint)) {
          addMapLight(page, intersectPoint.x / cell, intersectPoint.z / cell);
          return;
        }
        if (canMove && activeTool === "piso" && raycaster.ray.intersectPlane(groundPlane, intersectPoint)) {
          selectedFloorCells.clear();
          floorSelectionMeshes.forEach(mesh => { scene3d.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); });
          floorSelectionMeshes.clear();
          paintSelecting = true;
          controls.enabled = false;
          renderer.domElement.setPointerCapture(event.pointerId);
          const point = getGridCell();
          addFloorSelectionCell(point.gx, point.gz);
          event.preventDefault();
          return;
        }
        if (canMove && ["parede", "porta", "janela", "fumaca", "prop"].includes(activeTool) &&
            raycaster.ray.intersectPlane(groundPlane, intersectPoint)) {
          if (activeTool === "fumaca") addSmokeAtPoint();
          else if (activeTool === "prop") placeProp();
          else placeStructure(activeTool);
          event.preventDefault();
          return;
        }
        if (canMove && activeTool === "select") {
          const smokeHit = raycaster.intersectObjects(smokeHitTargets, false)[0];
          if (smokeHit && smokeHit.object.userData.smokeId) {
            const smokeId = smokeHit.object.userData.smokeId;
            page.fumacas = (page.fumacas || []).filter(smoke => smoke.id !== smokeId);
            renderPage(page);
            showNotice("FUMAÇA REMOVIDA", "A fumaça pontual foi retirada da cena.");
            event.preventDefault();
            return;
          }
          const propHit = raycaster.intersectObjects(propHitTargets, false)[0];
          const propId = propHit?.object.userData.propId;
          if (propId) {
            selectProp(propId);
            event.preventDefault();
            return;
          }
          const structureHit = raycaster.intersectObjects(structureHitTargets, false)[0];
          const structureId = structureHit?.object.userData.structureId;
          if (structureId) {
            selectStructure(structureId);
            selectingStructure = true;
            controls.enabled = false;
            renderer.domElement.setPointerCapture(event.pointerId);
            event.preventDefault();
            return;
          }
        }
        if (!canMove) return;
        const hits = raycaster.intersectObjects([...tokenMeshes.values()], true);
        const targetId = hits.map(hit => hit.object.userData.participantId || hit.object.parent?.userData.participantId).find(Boolean);
        if (!targetId || !raycaster.ray.intersectPlane(dragPlane, intersectPoint)) return;
        dragged = tokenMeshes.get(targetId);
        const token = tokenInfo.find(item => item.participanteId === targetId);
        draggedStartPosition = { x: token.x, z: token.z, worldX: dragged.position.x, worldZ: dragged.position.z };
        campaignSync.lastTokenBroadcastAt = 0;
        controls.enabled = false;
        renderer.domElement.setPointerCapture(event.pointerId);
      });
      renderer.domElement.addEventListener("pointermove", event => {
        if (measureStart) {
          pointerPosition(event);
          if (raycaster.ray.intersectPlane(groundPlane, intersectPoint)) updateMeasurement(intersectPoint);
          return;
        }
        if (paintSelecting) {
          pointerPosition(event);
          if (raycaster.ray.intersectPlane(groundPlane, intersectPoint)) {
            const point = getGridCell();
            addFloorSelectionCell(point.gx, point.gz);
          }
          return;
        }
        if (!dragged) return;
        pointerPosition(event);
        if (raycaster.ray.intersectPlane(dragPlane, intersectPoint)) {
          dragged.position.x = Math.max(-gridWidth * cell / 2, Math.min(gridWidth * cell / 2, intersectPoint.x));
          dragged.position.z = Math.max(-gridDepth * cell / 2, Math.min(gridDepth * cell / 2, intersectPoint.z));
          visibilityDirty = true;
          broadcastLiveTokenPosition(page.id, dragged.userData.participantId,
            Number((dragged.position.x / cell).toFixed(2)),
            Number((dragged.position.z / cell).toFixed(2)));
        }
      });
      renderer.domElement.addEventListener("pointerup", event => {
        if (measureStart) {
          pointerPosition(event);
          if (raycaster.ray.intersectPlane(groundPlane, intersectPoint)) updateMeasurement(intersectPoint);
          measureStart = null;
          controls.enabled = true;
          return;
        }
        if (paintSelecting) {
          paintSelecting = false;
          controls.enabled = true;
          return;
        }
        if (selectingStructure) {
          selectingStructure = false;
          controls.enabled = true;
          return;
        }
        if (!dragged) return;
        const data = tokenInfo.find(token => token.participanteId === dragged.userData.participantId);
        data.x = Number((dragged.position.x / cell).toFixed(2));
        data.z = Number((dragged.position.z / cell).toFixed(2));
        broadcastLiveTokenPosition(page.id, data.participanteId, data.x, data.z, true);
        saveTokenPositions();
        dragged = null;
        draggedStartPosition = null;
        controls.enabled = true;
      });
      renderer.domElement.addEventListener("pointercancel", () => {
        measureStart = null;
        paintSelecting = false;
        selectingStructure = false;
        if (dragged && draggedStartPosition) {
          dragged.position.x = draggedStartPosition.worldX;
          dragged.position.z = draggedStartPosition.worldZ;
          const token = tokenInfo.find(item => item.participanteId === dragged.userData.participantId);
          if (token) {
            token.x = draggedStartPosition.x;
            token.z = draggedStartPosition.z;
            broadcastLiveTokenPosition(page.id, token.participanteId, token.x, token.z, true);
          }
        }
        dragged = null;
        draggedStartPosition = null;
        controls.enabled = true;
      });
      const editorPanel = $("#map3d-editor-panel");
      if (editorPanel) {
        $$("#map3d-editor-panel [data-map3d-tool]").forEach(button => {
          button.onclick = () => {
            activeTool = button.dataset.map3dTool;
            $$("#map3d-editor-panel [data-map3d-tool]").forEach(tool => tool.classList.toggle("active", tool === button));
            $("#map3d-structure-status").textContent = activeTool === "select"
              ? "Selecione paredes/portas; clique em props ou fumaças para editar/remover."
              : activeTool === "piso"
                ? "Arraste sobre o mapa para selecionar células de piso."
                : activeTool === "prop"
                  ? "Clique no piso para adicionar o prop selecionado."
                  : `Clique numa célula para adicionar ${activeTool.toUpperCase()}.`;
          };
        });
        $$("[data-map3d-grid]").forEach(button => {
          button.onclick = () => {
            const [field, rawDelta] = button.dataset.map3dGrid.split(":");
            page.grade ||= { largura: gridWidth, profundidade: gridDepth, tamanho: cell };
            const previousWidth = Number(page.grade.largura) || gridWidth;
            const previousDepth = Number(page.grade.profundidade) || gridDepth;
            (page.piso?.celulas || []).forEach(tile => {
              if (!Number.isFinite(Number(tile.x)) && Number.isInteger(Number(tile.gx))) tile.x = Number(tile.gx) + 0.5 - previousWidth / 2;
              if (!Number.isFinite(Number(tile.z)) && Number.isInteger(Number(tile.gz))) tile.z = Number(tile.gz) + 0.5 - previousDepth / 2;
            });
            const current = Number(page.grade[field]) || (field === "largura" ? gridWidth : gridDepth);
            page.grade[field] = Math.max(4, Math.min(80, current + Number(rawDelta)));
            if (Number(rawDelta) < 0) {
              const nextWidth = field === "largura" ? page.grade.largura : gridWidth;
              const nextDepth = field === "profundidade" ? page.grade.profundidade : gridDepth;
              const inBounds = (value, size) => Number(value) >= -(size - 1) / 2 && Number(value) <= (size - 1) / 2;
              page.paredes = (page.paredes || []).filter(item => inBounds(item.x, nextWidth) && inBounds(item.z, nextDepth));
              page.fumacas = (page.fumacas || []).filter(item => inBounds(item.x, nextWidth) && inBounds(item.z, nextDepth));
              if (page.piso?.celulas) {
                page.piso.celulas = page.piso.celulas.filter(item => {
                  const x = Number.isFinite(Number(item.x)) ? Number(item.x) : Number(item.gx) + 0.5 - gridWidth / 2;
                  const z = Number.isFinite(Number(item.z)) ? Number(item.z) : Number(item.gz) + 0.5 - gridDepth / 2;
                  return inBounds(x, nextWidth) && inBounds(z, nextDepth);
                });
              }
              tokenInfo.forEach(token => {
                token.x = Math.max(-(nextWidth - 1) / 2, Math.min((nextWidth - 1) / 2, Number(token.x) || 0));
                token.z = Math.max(-(nextDepth - 1) / 2, Math.min((nextDepth - 1) / 2, Number(token.z) || 0));
              });
              saveTokenPositions();
            }
            renderPage(page);
          };
        });
        $("#map3d-structure-apply").onclick = () => {
          const structure = page.paredes?.find(item => (item.id || `estrutura-${page.paredes.indexOf(item) + 1}`) === selectedStructureId);
          if (!structure) {
            $("#map3d-structure-status").textContent = "SELECIONE UMA ESTRUTURA NO MAPA ANTES DE APLICAR.";
            return;
          }
          structure.imagem = $("#map3d-wall-image").value.trim();
          structure.fundoPreto = Number($("#map3d-wall-back").value);
          structure.orientacao = $("#map3d-wall-axis").value;
          renderPage(page);
        };
        $("#map3d-door-toggle").onclick = () => {
          const door = page.paredes?.find(item => (item.id || `estrutura-${page.paredes.indexOf(item) + 1}`) === selectedStructureId && item.tipo === "porta");
          if (!door) return;
          door.aberta = !door.aberta;
          renderPage(page);
        };
        $("#map3d-prop-remove").onclick = () => {
          if (!selectedPropId) return;
          page.props3d = (page.props3d || []).filter(item => item.id !== selectedPropId);
          selectedPropId = null;
          renderPage(page);
        };
        const propPreset = $("#map3d-prop-kind");
        const propDefinition = window.CRIS_ASSETS_INICIAIS?.props?.find(item => item.id === propPreset.value);
        $("#map3d-prop-blocks-light").checked = propDefinition?.impactaLuz !== false;
        propPreset.onchange = () => {
          const definition = window.CRIS_ASSETS_INICIAIS?.props?.find(item => item.id === propPreset.value);
          $("#map3d-prop-blocks-light").checked = definition?.impactaLuz !== false;
          $("#map3d-prop-blackout-exempt").checked = false;
        };
        const floorPreset = $("#map3d-floor-preset");
        floorPreset.onchange = () => {
          const preset = window.CRIS_ASSETS_INICIAIS?.pisos?.find(item => item.id === floorPreset.value);
          if (preset) $("#map3d-floor-image").value = preset.imagem;
        };
        const wallPreset = $("#map3d-wall-preset");
        wallPreset.onchange = () => {
          const preset = window.CRIS_ASSETS_INICIAIS?.paredes?.find(item => item.id === wallPreset.value);
          if (preset) $("#map3d-wall-image").value = preset.imagem;
        };
        $("#map3d-floor-apply").onclick = () => {
          const image = $("#map3d-floor-image").value.trim();
          if (!image) {
            $("#map3d-floor-status").textContent = "INFORME UMA IMAGEM DE PISO ANTES DE PINTAR.";
            return;
          }
          page.piso ||= { modo: "tile", imagem: "", celulas: [] };
          page.piso.celulas ||= [];
          selectedFloorCells.forEach(key => {
            const [gx, gz] = key.split(",").map(Number);
            const x = gx + 0.5 - gridWidth / 2;
            const z = gz + 0.5 - gridDepth / 2;
            const tile = page.piso.celulas.find(item => Number(item.x) === x && Number(item.z) === z);
            if (tile) tile.imagem = image;
            else page.piso.celulas.push({ gx, gz, x, z, imagem: image });
          });
          renderPage(page);
        };
        $("#map3d-floor-set-map").onclick = () => {
          const image = $("#map3d-floor-image").value.trim();
          if (!image) {
            $("#map3d-floor-status").textContent = "INFORME UMA IMAGEM PARA APLICÁ-LA AO MAPA.";
            return;
          }
          page.piso ||= { modo: "tile", imagem: "", celulas: [] };
          page.piso.imagem = image;
          page.piso.modo = $("#map3d-floor-mode").value;
          renderPage(page);
        };
        $("#map3d-floor-clear").onclick = () => {
          if (!page.piso) return;
          page.piso.celulas = [];
          renderPage(page);
        };

        const lightTarget = $("#map3d-light-target");
        const numericSetting = (value, fallback) =>
          value !== undefined && value !== null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : fallback;
        const syncLightInputs = () => {
          const [targetType, ...targetParts] = lightTarget.value.split(":");
          const targetId = targetParts.join(":");
          const isToken = targetType === "token";
          const token = isToken ? page.tokens?.find(item => item.participanteId === targetId) : null;
          const lightIndex = !isToken ? (page.iluminacoes || []).findIndex((item, index) => String(item.id || index) === targetId) : -1;
          const light = lightIndex >= 0 ? page.iluminacoes[lightIndex] : null;
          const settings = isToken ? (token?.lanterna || {}) : (light || {});
          $("#map3d-light-kind").disabled = isToken;
          $("#map3d-flashlight-active-wrap").classList.toggle("hidden", !isToken);
          $("#map3d-flashlight-active").checked = isToken ? Boolean(settings.ativa) : false;
          $("#map3d-light-blackout-exempt").checked = Boolean(isToken ? settings.excecaoBlecaute : light?.excecaoBlecaute);
          $("#map3d-light-kind").value = settings.tipo === "feixe" || isToken ? "feixe" : "ambiente";
          $("#map3d-light-range").value = String(numericSetting(settings.alcance, isToken ? 6 : 4));
          $("#map3d-light-intensity").value = String(numericSetting(settings.intensidade, isToken ? 9 : 1.4));
          $("#map3d-light-angle").value = String(numericSetting(settings.angulo, 0.55));
          $("#map3d-light-direction").value = String(numericSetting(settings.direcao, 0));
        };
        lightTarget.onchange = syncLightInputs;
        if (lightTarget.options.length) syncLightInputs();
        $("#map3d-light-apply").onclick = () => {
          const [targetType, ...targetParts] = lightTarget.value.split(":");
          const targetId = targetParts.join(":");
          const lightConfig = {
            alcance: Number($("#map3d-light-range").value),
            intensidade: Number($("#map3d-light-intensity").value),
            angulo: Number($("#map3d-light-angle").value),
            direcao: Number($("#map3d-light-direction").value)
          };
          if (targetType === "token") {
            page.tokens ||= [];
            let token = page.tokens.find(item => item.participanteId === targetId);
            if (!token) {
              const runtimeToken = tokenInfo.find(item => item.participanteId === targetId);
              token = { participanteId: targetId, x: runtimeToken ? runtimeToken.x : 0, z: runtimeToken ? runtimeToken.z : 0, cor: runtimeToken?.cor || "#79b58a" };
              page.tokens.push(token);
            }
            token.lanterna = {
              ...(token.lanterna || {}),
              ...lightConfig,
              ativa: $("#map3d-flashlight-active").checked,
              excecaoBlecaute: $("#map3d-light-blackout-exempt").checked
            };
          } else {
            const index = (page.iluminacoes || []).findIndex((item, itemIndex) => String(item.id || itemIndex) === targetId);
            if (index < 0) return;
            page.iluminacoes[index] = {
              ...page.iluminacoes[index],
              ...lightConfig,
              tipo: $("#map3d-light-kind").value,
              excecaoBlecaute: $("#map3d-light-blackout-exempt").checked
            };
          }
          renderPage(page);
        };
        $("#map3d-fog-save").onclick = () => {
          page.nevoa = {
            ...(page.nevoa || {}),
            ativa: $("#map3d-fog-enabled").checked,
            tipo: $("#map3d-fog-type").value,
            cor: $("#map3d-fog-color").value,
            densidade: Number($("#map3d-fog-density").value),
            altura: Number($("#map3d-fog-height").value)
          };
          renderPage(page);
        };
        const fog = page.nevoa || {};
        $("#map3d-fog-enabled").checked = Boolean(fog.ativa);
        $("#map3d-fog-type").value = fog.tipo === "espessa" ? "espessa" : "baixa";
        $("#map3d-fog-color").value = fog.cor || "#87938b";
        $("#map3d-fog-density").value = String(Number(fog.densidade) || 0.025);
        $("#map3d-fog-height").value = String(Number(fog.altura) || 0.65);
        $("#map3d-floor-image").value = page.piso?.imagem || "";
        $("#map3d-floor-mode").value = page.piso?.modo === "mapa" ? "mapa" : "tile";
      }
      function animate() {
        animationFrame = requestAnimationFrame(animate);
        const time = performance.now() * 0.00035;
        fogClouds.forEach(cloud => {
          cloud.group.position.y = cloud.baseY + Math.sin(time + cloud.phase) * 0.035;
          cloud.group.rotation.y = Math.sin(time * 0.7 + cloud.phase) * 0.025;
        });
        refreshTokenVisibility();
        controls.update();
        renderer.render(scene3d, camera);
      }
      animate();
      mapRuntime = {
        pageId: page.id,
        updateTokenPosition(participantId, x, z) {
          updateRuntimeTokenPosition(participantId, x, z);
          const mesh = tokenMeshes.get(participantId);
          if (mesh) {
            mesh.position.x = x * cell;
            mesh.position.z = z * cell;
          }
          visibilityDirty = true;
        },
        getTokenPosition(participantId) {
          const token = tokenInfo.find(item => item.participanteId === participantId);
          return token ? { x: token.x, z: token.z } : null;
        },
        setFlashlight(participantId, active) {
          const token = tokenInfo.find(item => item.participanteId === participantId);
          const runtime = lanternRuntime.get(participantId);
          if (token) token.lanterna = { ...(token.lanterna || {}), ativa: Boolean(active) };
          if (runtime) {
            runtime.token.lanterna = { ...(runtime.token.lanterna || {}), ativa: Boolean(active) };
            const enabled = Boolean(active) && (!blackout || runtime.token.lanterna.excecaoBlecaute === true);
            runtime.light.intensity = enabled ? runtime.baseIntensity : 0;
            runtime.beam.visible = enabled;
          }
          visibilityDirty = true;
        },
        resetCamera() { camera.position.set(0, Math.max(gridWidth, gridDepth) * 0.8, Math.max(gridWidth, gridDepth) * 0.95); controls.target.set(0, 0, 0); controls.update(); },
        setNameVisibility(visible) {
          showNames = Boolean(visible);
          nameLabels.forEach(label => { label.visible = showNames; });
        },
        focusToken(participantId) {
          const token = tokenInfo.find(item => item.participanteId === participantId);
          if (!token) return;
          const target = new THREE.Vector3(token.x * cell, 0, token.z * cell);
          const offset = camera.position.clone().sub(controls.target);
          controls.target.copy(target);
          camera.position.copy(target).add(offset);
          controls.update();
        },
        dispose() {
          cancelAnimationFrame(animationFrame); resizeObserver.disconnect(); controls.dispose();
          videoElements.forEach(video => { video.pause(); video.removeAttribute("src"); video.load(); });
          scene3d.traverse(object => {
            if (object.geometry) object.geometry.dispose();
            if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach(material => {
              if (material.map) material.map.dispose();
              material.dispose();
            });
          });
          renderer.dispose();
        }
      };
      applyQueuedLiveTokenPositions(page.id);
    } catch (error) {
      console.warn("Three.js não carregou; exibindo a grade tática alternativa.", error);
      renderFallback(error.message || "biblioteca 3D indisponível");
      if (!mapRuntime || mapRuntime.pageId !== page.id) {
        mapRuntime = {
          pageId: page.id,
          updateTokenPosition() {},
          resetCamera() {},
          setNameVisibility(visible) { mount.classList.toggle("hide-token-names", !visible); },
          dispose() {}
        };
      }
    }
    mapRuntime?.setNameVisibility?.(localStorage.getItem(mapNameStorageKey) !== "false");
    const editorPanel = $("#map3d-editor-panel");
    const editorToggle = $("#map3d-editor-toggle");
    const rosterPanel = $("#map3d-roster");
    const rosterToggle = $("#map3d-roster-toggle");
    if (editorPanel && editorToggle) editorToggle.onclick = () => {
      const opening = editorPanel.classList.contains("hidden");
      editorPanel.classList.toggle("hidden", !opening);
      rosterPanel?.classList.toggle("hidden", opening);
      rosterToggle?.setAttribute("aria-expanded", String(!opening));
    };
    const editorClose = $("#map3d-editor-close");
    if (editorClose) editorClose.onclick = () => {
      editorPanel.classList.add("hidden");
      rosterPanel?.classList.remove("hidden");
      rosterToggle?.setAttribute("aria-expanded", "true");
    };
    const addLightButton = $("#map3d-add-light");
    if (addLightButton) addLightButton.onclick = () => {
      session.mapPlacingLight = !session.mapPlacingLight;
      addLightButton.textContent = session.mapPlacingLight ? "CANCELAR POSIÇÃO DA LUZ" : "+ POSICIONAR LUZ NO MAPA";
    };
    const exportButton = $("#map3d-export");
    if (exportButton) exportButton.onclick = exportConfig;
  }

  function addMapLight(page, x, z) {
    page.iluminacoes ||= [];
    page.iluminacoes.push({
      id: `luz-${Date.now()}`, tipo: "ambiente",
      x: Number(x.toFixed(2)), z: Number(z.toFixed(2)), altura: 2,
      cor: "#e6d79a", intensidade: 1.4, alcance: 4
    });
    session.mapPlacingLight = false;
    renderPage(page);
    showNotice("LUZ POSICIONADA", "Fonte de luz adicionada ao mapa. O salvamento automático enviará a alteração aos jogadores.");
  }
  function renderPhysics(page) {
    const evidence = [...(page.elementos || []).map((item, index) => ({ item, id: item.id || `elemento-${index + 1}`, title: item.rotulo || item.id || "EVIDÊNCIA", text: item.conteudoTexto })),
      ...(page.zonas || []).map((item, index) => ({ item, id: item.id || `zona-${index + 1}`, title: item.rotulo || item.id || "ZONA", text: item.acao?.texto }))];
    const permittedEvidence = evidence.filter(({ item }) => isAllowedContent(item.permitidos, item.sessao));
    const hiddenEvidence = permittedEvidence
      .filter(({ item, id }) => item.oculto && !isSecretRevealed(page.id, id));
    const redacted = hiddenEvidence.map(({ id, title, text, item }) => renderSecretContent(page.id, id, title, `<p>${escapeHtml(text || "Informação da evidência.")}</p>`, { dedicated: true, oculto: true, sessao: item.sessao })).join("");
    const dedicatedControls = permittedEvidence.filter(({ item, id }) => !item.oculto || isSecretRevealed(page.id, id))
      .map(({ item, id, title, text }) => renderDedicatedControl(page.id, id, title, `<p>${escapeHtml(text || "Informação da evidência.")}</p>`, { permitidos: item.permitidos, sessao: item.sessao })).join("");
    return `${redacted}${dedicatedControls}<div class="physics-wrap"><canvas id="physics-canvas" width="${Number(page.largura) || 820}" height="${Number(page.altura) || 470}" aria-label="Mesa com objetos físicos interativos"></canvas><div class="physics-hint">SEGURE E ARRASTE AS EVIDÊNCIAS</div></div><p class="caption">FÍSICA DE CAMPO // ARRASTE OBJETOS PARA INVESTIGAR</p>`;
  }
  function bindPageInteractions(page) {
    $$("[data-audio-player]", $("#page-content")).forEach(setupAudioPlayer);
    $$("img", $("#page-content")).forEach(image => image.addEventListener("error", () => {
      const message = config.CRIS_API_PROXY_URL
        ? "IMAGEM INDISPONÍVEL // VERIFIQUE ALLOWLIST E LIMITE DO WORKER."
        : "IMAGEM INDISPONÍVEL // VERIFIQUE O CAMINHO E O CORS DO SERVIDOR.";
      image.alt = message;
      image.title = message;
    }, { once: true }));
    $("#page-content").onclick = event => {
      if (event.target.closest("[data-session-add], [data-clue-add]")) {
        if (session.master && session.dev) handleClueOrganizerClick(event);
        return;
      }
      const flashlightButton = event.target.closest("[data-map-flashlight]");
      if (flashlightButton && !session.master) {
        const participantId = flashlightButton.dataset.mapFlashlight;
        const participant = sessionManager.getParticipantes().find(item =>
          item.id === participantId && item.nome === session.user && item.tipoEntidade === "jogador");
        if (!participant) return;
        page.tokens ||= [];
        let token = page.tokens.find(item => item.participanteId === participantId);
        if (!token) {
          const position = mapRuntime?.getTokenPosition?.(participantId) || { x: 0, z: 0 };
          token = { participanteId, x: position.x, z: position.z, cor: "#79b58a", luzRaio: 0 };
          page.tokens.push(token);
        }
        const active = !token.lanterna?.ativa;
        sendFlashlightToggle(page, token, active);
        flashlightButton.setAttribute("aria-pressed", String(active));
        flashlightButton.textContent = active ? "LANTERNA: LIGADA" : "LANTERNA: APAGADA";
        return;
      }
      if (event.target.closest("#map3d-blackout") && session.master && session.dev) {
        page.blecaute = !page.blecaute;
        renderPage(page);
        return;
      }
      const namesToggle = event.target.closest("#map3d-names-toggle");
      if (namesToggle) {
        const visible = namesToggle.getAttribute("aria-pressed") !== "true";
        localStorage.setItem(mapNameStorageKey, String(visible));
        namesToggle.setAttribute("aria-pressed", String(visible));
        namesToggle.textContent = visible ? "NOMES: VISÍVEIS" : "NOMES: OCULTOS";
        mapRuntime?.setNameVisibility?.(visible);
        return;
      }
      const rosterToggle = event.target.closest("#map3d-roster-toggle");
      if (rosterToggle) {
        const roster = $("#map3d-roster");
        const expanded = rosterToggle.getAttribute("aria-expanded") !== "false";
        roster.classList.toggle("hidden", expanded);
        rosterToggle.setAttribute("aria-expanded", String(!expanded));
        return;
      }
      const mapFocus = event.target.closest("[data-map-focus]");
      if (mapFocus) {
        mapRuntime?.focusToken?.(mapFocus.dataset.mapFocus);
        $$(".map3d-roster-entry", $("#map3d-roster")).forEach(entry =>
          entry.classList.toggle("focused", entry === mapFocus));
        return;
      }
      if (event.target.closest("[data-focus-exit]")) {
        exitFocusedPage();
        return;
      }
      if (event.target.closest("[data-add-interactive-point]") && canManageSecrets()) {
        openHotspotDialog(null, page, null, -1, "pontosInterativos");
        return;
      }
      const pointEditButton = event.target.closest("[data-edit-interactive-point]");
      if (pointEditButton && canManageSecrets()) {
        const index = Number(pointEditButton.dataset.editInteractivePoint);
        const point = page.pontosInterativos?.[index];
        if (point) openHotspotDialog(null, page, point, index, "pontosInterativos");
        return;
      }
      const pointButton = event.target.closest("[data-interactive-point]");
      if (pointButton) {
        activateHotspot(page.pontosInterativos?.[Number(pointButton.dataset.interactivePoint)]);
        return;
      }
      const sideButton = event.target.closest("[data-image-side]");
      if (sideButton) {
        session.imageSide = sideButton.dataset.imageSide;
        renderPage(page);
        return;
      }
      if (event.target.closest("#image-sides-edit") && canManageSecrets()) {
        openImageSidesDialog(page);
        return;
      }
      if (event.target.closest("#audio-manager") && canManageSecrets()) {
        openAudioEditor(page);
        return;
      }
      const audioEditButton = event.target.closest("[data-audio-edit]");
      if (audioEditButton && canManageSecrets()) {
        const index = Number(audioEditButton.dataset.audioEdit);
        if (page.blocos?.[index]?.tipo === "log") openAudioEditor(page, page.blocos[index], index);
        return;
      }
      const imageBlockButton = event.target.closest("[data-edit-image-block]");
      if (imageBlockButton && canManageSecrets()) {
        const block = (page.blocos || []).find((item, index) => (item.id || `bloco-${index + 1}`) === imageBlockButton.dataset.editImageBlock);
        if (block) openImageEditDialog(page, block);
        return;
      }
      const dedicatedButton = event.target.closest("[data-dedicated-source]");
      if (dedicatedButton && canManageSecrets()) {
        const source = dedicatedSources.get(dedicatedButton.dataset.dedicatedSource);
        if (source) createDedicatedPage(source);
        return;
      }
      const control = event.target.closest("[data-secret-page][data-secret-id]");
      if (control && canManageSecrets()) toggleSecret(control.dataset.secretPage, control.dataset.secretId);
    };
    $$(".hotspot[data-hotspot]", $("#page-content")).forEach(button => button.addEventListener("click", event => {
      event.stopPropagation();
      const index = Number(button.dataset.hotspot);
      const spot = page.hotspots[index];
      if (canManageSecrets() && session.builder) openHotspotDialog({ x: Number(spot.x), y: Number(spot.y) }, page, spot, index);
      else activateHotspot(spot);
    }));
    const builderButton = $("#builder-toggle");
    if (builderButton) builderButton.onclick = () => {
      session.builder = !session.builder;
      renderPage(page);
    };
    const exportButton = $("#export-config");
    if (exportButton) exportButton.onclick = exportConfig;
    const imageEditButton = $("#image-edit");
    if (imageEditButton) imageEditButton.onclick = () => openImageEditDialog(page);
    const stage = $("#image-stage");
    if (stage) {
      stage.addEventListener("pointermove", event => {
        if (!session.builder) return;
        const rect = stage.getBoundingClientRect();
        const marker = $("#image-coordinates");
        marker.classList.remove("hidden");
        marker.textContent = `X ${(100 * (event.clientX - rect.left) / rect.width).toFixed(1)}% // Y ${(100 * (event.clientY - rect.top) / rect.height).toFixed(1)}%`;
      });
      stage.addEventListener("click", event => {
        if (event.target.closest(".hotspot")) return;
        if (session.builder && canManageSecrets()) {
          const rect = stage.getBoundingClientRect();
          openHotspotDialog({ x: Number((100 * (event.clientX - rect.left) / rect.width).toFixed(2)), y: Number((100 * (event.clientY - rect.top) / rect.height).toFixed(2)) }, page);
        } else openImageTranscriptDialog(page, session.imageSide);
      });
    }
    const model = $("#model-viewer");
    if (model) {
      $$(".model-hotspot", $("#page-content")).forEach(button => button.addEventListener("click", event => {
        event.stopPropagation();
        const index = Number(button.dataset.hotspot);
        const spot = page.hotspots[index];
        if (canManageSecrets() && session.builder) openHotspotDialog({ position: spot.position, normal: spot.normal }, page, spot, index);
        else activateHotspot(spot);
      }));
      model.addEventListener("click", event => {
        if (!session.builder || event.target.closest(".model-hotspot")) return;
        const point = model.positionAndNormalFromPoint(event.clientX, event.clientY);
        if (point && canManageSecrets()) openHotspotDialog({ position: point.position.toString(), normal: point.normal.toString() }, page);
      });
      model.addEventListener("error", () => {
        if (!model.isConnected || session.pageId !== page.id || !pages.includes(page)) return;
        const detail = config.CRIS_API_PROXY_URL
          ? "Não foi possível carregar o modelo. Verifique se a campanha já foi sincronizada, se o host permite mídia e se o arquivo respeita o limite do Worker."
          : "Não foi possível carregar o modelo. Verifique a URL, a conexão e se o servidor libera acesso CORS ao arquivo GLB.";
        const errorPanel = $("#model-load-error");
        if (errorPanel) {
          $("span", errorPanel).textContent = detail;
          errorPanel.classList.remove("hidden");
        }
      });
    }
    if (page.tipo === "fisica_interativa") setupPhysics(page);
    if (page.tipo === "telefone_interativo") setupPhonePuzzle(page);
    if (page.tipo === "mapa_3d") setupMap3D(page);
  }
  function activateHotspot(spot) {
    if (!spot) return;
    const action = spot.acao || {};
    if (action.tipo === "pagina") requestPage(action.pagina);
    else if (action.tipo === "status") {
      if (action.agente && action.atributo && Number.isFinite(Number(action.valor))) updateAgent(action.agente, action.atributo, Number(action.valor));
      beep(880);
      if (action.texto) showNotice(spot.titulo || "SINAL DETECTADO", action.texto);
    } else showNotice(spot.titulo || "EVIDÊNCIA", action.texto || spot.texto || "Não há mais informações registradas.");
  }
  function openHotspotDialog(coords, page, spot = null, index = -1, collection = "hotspots") {
    pendingHotspot = { coords, page, spot, index, collection };
    $("#hotspot-form").reset();
    $("#hotspot-players").innerHTML = config.USUARIOS_PERMITIDOS.filter(user => user !== "Mestre").map(user => `<label class="inline-check"><input type="checkbox" value="${escapeHtml(user)}"> ${escapeHtml(user)}</label>`).join("");
    $("#hotspot-page").innerHTML = `<option value="">SELECIONE UMA PISTA</option>${pages.filter(item => item.id !== page.id).map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.titulo)} // ${escapeHtml(item.tipo)}</option>`).join("")}`;
    $("#hotspot-status-agent").innerHTML = agents.map(agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.nome)}</option>`).join("");
    const genericPoint = collection === "pontosInterativos";
    $("#hotspot-eyebrow").textContent = genericPoint ? "MODO DEV // PONTO DE CLIQUE" : spot ? "CONSTRUTOR VISUAL // EDITAR PONTO" : "CONSTRUTOR VISUAL // NOVO PONTO";
    $("#hotspot-heading").textContent = spot ? "EDITAR PONTO DE INVESTIGAÇÃO" : genericPoint ? "ADICIONAR PONTO DE CLIQUE" : "CONFIGURAR HOTSPOT";
    $("#hotspot-save").textContent = spot ? "[ SALVAR ALTERAÇÕES ]" : "[ SALVAR PONTO ]";
    $("#hotspot-form-message").textContent = "";
    if (spot) {
      $("#hotspot-title").value = spot.titulo || "";
      $("#hotspot-hidden").checked = Boolean(spot.oculto);
      $("#hotspot-marker-hidden").checked = Boolean(spot.marcadorOculto);
      $$("#hotspot-players input").forEach(input => { input.checked = (spot.permitidos || []).includes(input.value); });
      $("#hotspot-action").value = spot.acao?.tipo || "mensagem";
      $("#hotspot-message").value = spot.acao?.texto || "";
      if (spot.acao?.pagina) $("#hotspot-page").value = spot.acao.pagina;
      if (spot.acao?.agente) $("#hotspot-status-agent").value = spot.acao.agente;
      if (spot.acao?.atributo) $("#hotspot-status-stat").value = spot.acao.atributo;
      if (spot.acao?.valor !== undefined) $("#hotspot-status-value").value = spot.acao.valor;
    }
    $("#hotspot-action").dispatchEvent(new Event("change"));
    $("#hotspot-dialog").showModal();
  }
  function syncHotspotFields() {
    const action = $("#hotspot-action").value;
    $("#hotspot-message-fields").classList.toggle("hidden", action !== "mensagem");
    $("#hotspot-page-fields").classList.toggle("hidden", action !== "pagina");
    $("#hotspot-status-fields").classList.toggle("hidden", action !== "status");
    $("#hotspot-page").required = action === "pagina";
  }
  function saveHotspot(event) {
    event.preventDefault();
    if (!pendingHotspot) return;
    const { coords, page, spot: previous, index, collection = "hotspots" } = pendingHotspot;
    const title = $("#hotspot-title").value.trim();
    const actionType = $("#hotspot-action").value;
    if (actionType === "pagina" && !pages.some(item => item.id === $("#hotspot-page").value && item.id !== page.id)) {
      $("#hotspot-form-message").textContent = "SELECIONE OUTRA PISTA COMO DESTINO.";
      return;
    }
    const oculto = $("#hotspot-hidden").checked;
    const marcadorOculto = $("#hotspot-marker-hidden").checked;
    const permitidos = $$("#hotspot-players input:checked").map(input => input.value);
    const spot = {
      ...(previous || {}),
      id: previous?.id || `${collection === "hotspots" ? "hotspot" : "ponto"}-${Date.now()}`,
      ...(coords || {}),
      ...(collection === "hotspots" && (page.tipo === "mapa_interativo" || page.tipo === "imagem_clicavel") ? { lado: previous?.lado || session.imageSide } : {}),
      titulo: title, oculto, marcadorOculto,
      ...(permitidos.length ? { permitidos } : {})
    };
    if (!permitidos.length) delete spot.permitidos;
    if (actionType === "mensagem") spot.acao = { tipo: "mensagem", texto: $("#hotspot-message").value.trim() };
    if (actionType === "pagina") spot.acao = { tipo: "pagina", pagina: $("#hotspot-page").value };
    if (actionType === "status") {
      const value = $("#hotspot-status-value").value;
      spot.acao = { tipo: "status", agente: $("#hotspot-status-agent").value, atributo: $("#hotspot-status-stat").value, ...(value === "" ? {} : { valor: Number(value) }), texto: value === "" ? "Sinal de investigação detectado." : "" };
    }
    page[collection] ||= [];
    if (previous && index >= 0) page[collection][index] = spot;
    else page[collection].push(spot);
    $("#hotspot-dialog").close();
    pendingHotspot = null;
    renderPage(page);
    showNotice(previous ? "PONTO ATUALIZADO" : "PONTO REGISTRADO", "Ponto salvo. O salvamento automático enviará a alteração aos jogadores.");
  }
  function openImageEditDialog(page, block = null) {
    pendingImagePage = { page, block };
    $("#image-edit-source").value = block ? block.src || "" : page.imagem || page.src || "";
    $("#image-edit-alt").value = block ? block.alt || "" : page.alt || "";
    $("#image-edit-dialog").showModal();
  }
  function saveImageEdit(event) {
    event.preventDefault();
    if (!pendingImagePage) return;
    const source = $("#image-edit-source").value.trim();
    if (!source) return;
    const { page, block } = pendingImagePage;
    if (block) {
      block.src = source;
      block.alt = $("#image-edit-alt").value.trim();
    } else {
      const property = Object.prototype.hasOwnProperty.call(page, "imagem") ? "imagem" : "src";
      page[property] = source;
      page.alt = $("#image-edit-alt").value.trim();
    }
    $("#image-edit-dialog").close();
    const updatedPage = page;
    pendingImagePage = null;
    renderPage(updatedPage);
    showNotice("IMAGEM ATUALIZADA", "A imagem foi substituída. O salvamento automático enviará a alteração aos jogadores.");
  }
  function openAudioEditor(page, block = null, index = -1) {
    pendingAudioEdit = { page, block, index };
    $("#audio-edit-form").reset();
    $("#audio-edit-heading").textContent = block ? "EDITAR ÁUDIO" : "ADICIONAR ÁUDIO";
    $("#audio-edit-title").value = block?.titulo || "";
    $("#audio-edit-source").value = block?.src || "";
    $("#audio-edit-source").required = !block;
    $("#audio-edit-duration").value = block?.duracao || "";
    $("#audio-edit-session").value = block?.sessao || "";
    $("#audio-edit-transcript").value = block?.texto || "";
    $("#audio-edit-hidden").checked = Boolean(block?.oculto);
    $("#audio-edit-players").innerHTML = config.USUARIOS_PERMITIDOS.filter(user => user !== "Mestre")
      .map(user => `<label class="inline-check"><input type="checkbox" value="${escapeHtml(user)}" ${(block?.permitidos || []).includes(user) ? "checked" : ""}> ${escapeHtml(user)}</label>`).join("");
    $("#audio-edit-message").textContent = "";
    $("#audio-edit-dialog").showModal();
  }
  function saveAudioEdit(event) {
    event.preventDefault();
    if (!pendingAudioEdit) return;
    const source = $("#audio-edit-source").value.trim();
    const title = $("#audio-edit-title").value.trim();
    if (!title) {
      $("#audio-edit-message").textContent = "INFORME UM TÍTULO PARA O ÁUDIO.";
      return;
    }
    if (!source && pendingAudioEdit.index < 0) {
      $("#audio-edit-message").textContent = "INFORME O CAMINHO OU A URL DO ARQUIVO DE ÁUDIO.";
      return;
    }
    if (source && !isValidAudioSource(source)) {
      $("#audio-edit-message").textContent = "Use uma URL HTTPS ou caminho relativo para um arquivo de áudio.";
      return;
    }
    const { page, block, index } = pendingAudioEdit;
    const permitidos = $$("#audio-edit-players input:checked").map(input => input.value);
    const nextBlock = {
      ...(block || {}),
      id: block?.id || `audio-${Date.now()}`,
      tipo: "log",
      titulo: title,
      src: source,
      duracao: $("#audio-edit-duration").value.trim(),
      sessao: $("#audio-edit-session").value.trim(),
      texto: $("#audio-edit-transcript").value,
      oculto: $("#audio-edit-hidden").checked
    };
    if (permitidos.length) nextBlock.permitidos = permitidos;
    else delete nextBlock.permitidos;
    page.blocos ||= [];
    if (index >= 0) page.blocos[index] = nextBlock;
    else page.blocos.push(nextBlock);
    $("#audio-edit-dialog").close();
    pendingAudioEdit = null;
    renderPage(page);
    showNotice(block ? "ÁUDIO ATUALIZADO" : "ÁUDIO ADICIONADO", "O bloco foi salvo. O salvamento automático enviará a alteração aos jogadores.");
  }
  function isValidAudioSource(source) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
      try { return new URL(source).protocol === "https:"; }
      catch { return false; }
    }
    try {
      const resolved = new URL(source, window.location.href);
      return ["https:", "http:", "file:"].includes(resolved.protocol);
    } catch {
      return false;
    }
  }
  function openImageSidesDialog(page) {
    $("#image-front-source").value = Object.prototype.hasOwnProperty.call(page, "imagemFrente") ? page.imagemFrente || "" : page.imagem || page.src || "";
    $("#image-front-alt").value = page.altFrente || page.alt || "";
    $("#image-front-transcript").value = page.transcricaoFrente ?? page.transcricao ?? "";
    $("#image-back-source").value = page.imagemVerso || "";
    $("#image-back-alt").value = page.altVerso || "";
    $("#image-back-transcript").value = page.transcricaoVerso || "";
    $("#image-sides-message").textContent = "";
    pendingImagePage = { page, sides: true };
    $("#image-sides-dialog").showModal();
  }
  function saveImageSides(event) {
    event.preventDefault();
    if (!pendingImagePage?.sides) return;
    const { page } = pendingImagePage;
    page.imagemFrente = $("#image-front-source").value.trim();
    page.altFrente = $("#image-front-alt").value.trim();
    page.transcricaoFrente = $("#image-front-transcript").value;
    page.imagemVerso = $("#image-back-source").value.trim();
    page.altVerso = $("#image-back-alt").value.trim();
    page.transcricaoVerso = $("#image-back-transcript").value;
    $("#image-sides-dialog").close();
    pendingImagePage = null;
    renderPage(page);
    showNotice("FRENTE E VERSO ATUALIZADOS", "Imagens e transcrições salvas. O salvamento automático enviará a alteração aos jogadores.");
  }
  function openImageTranscriptDialog(page, side) {
    const transcript = side === "frente" ? page.transcricaoFrente ?? page.transcricao ?? "" : page.transcricaoVerso || "";
    pendingImagePage = { page, side, transcript: true };
    $("#image-transcript-title").textContent = side === "frente" ? "TRANSCRIÇÃO // FRENTE" : "TRANSCRIÇÃO // VERSO";
    $("#image-transcript-readable").textContent = transcript || "Nenhuma transcrição disponível.";
    $("#image-transcript-editor").value = transcript;
    $("#image-transcript-readable").classList.toggle("hidden", canManageSecrets());
    $("#image-transcript-editor").classList.toggle("hidden", !canManageSecrets());
    $("#image-transcript-save").classList.toggle("hidden", !canManageSecrets());
    $("#image-transcript-message").textContent = "";
    $("#image-transcript-dialog").showModal();
  }
  function saveImageTranscript(event) {
    event.preventDefault();
    if (!pendingImagePage?.transcript || !canManageSecrets()) return;
    const { page, side } = pendingImagePage;
    page[side === "frente" ? "transcricaoFrente" : "transcricaoVerso"] = $("#image-transcript-editor").value;
    $("#image-transcript-readable").textContent = $("#image-transcript-editor").value || "Nenhuma transcrição disponível.";
    $("#image-transcript-message").textContent = "TRANSCRIÇÃO SALVA. O SALVAMENTO AUTOMÁTICO ENVIARÁ A ALTERAÇÃO AOS JOGADORES.";
  }
  async function exportConfig() {
    const output = `window.CRIS_CONFIG = ${JSON.stringify(config, null, 2)};`;
    try {
      await navigator.clipboard.writeText(output);
      showNotice("CONFIGURAÇÃO COPIADA", "Configuração completa copiada para a área de transferência.");
    } catch (error) {
      const field = document.createElement("textarea");
      field.value = output;
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (!copied) throw new Error("Não foi possível copiar. Verifique a permissão de área de transferência.", { cause: error });
      showNotice("CONFIGURAÇÃO COPIADA", "Configuração completa copiada para a área de transferência.");
    }
  }

  function setCampaignSyncMessage(text) {
    const message = $("#campaign-sync-message");
    if (message) message.textContent = text;
  }
  async function fetchPublishedCampaign() {
    if (session.master && !campaignSync.token) {
      throw new Error("A sessão do Mestre expirou. Autentique novamente para atualizar a campanha.");
    }
    const headers = { Accept: "application/json" };
    if (session.master && campaignSync.token) headers.Authorization = `Bearer ${campaignSync.token}`;
    const response = await fetch(`${campaignSync.base}/api/campaign`, {
      headers,
      credentials: "omit"
    });
    if (response.status === 404) return null;
    if (response.status === 401) campaignSync.token = "";
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
    }
    const result = await response.json();
    if (!result.campaign || typeof result.campaign !== "object") throw new Error("O Worker retornou uma campanha inválida.");
    return result.campaign;
  }
  function applyPublishedCampaign(incoming) {
    if (!Array.isArray(incoming.PAGINAS) || !Array.isArray(incoming.AGENTES) ||
        !Array.isArray(incoming.USUARIOS_PERMITIDOS) || !incoming.USUARIOS_PERMITIDOS.includes("Mestre")) {
      throw new TypeError("A configuração publicada é inválida.");
    }
    campaignSync.applyingRemote = true;
    try {
      pages.length = 0;
      incoming.PAGINAS.forEach(page => pages.push(page));
      Object.keys(config).forEach(key => { if (key !== "PAGINAS") delete config[key]; });
      Object.assign(config, incoming, {
        PAGINAS: pages,
        HANDOUTS: Array.isArray(incoming.HANDOUTS) ? incoming.HANDOUTS : [],
        SESSION_STATE: incoming.SESSION_STATE || config.SESSION_STATE || {},
          CRIS_API_PROXY_URL: campaignSync.base || incoming.CRIS_API_PROXY_URL || config.CRIS_API_PROXY_URL || ""
      });
      ensureTerminalPage();
      config.SESSION_CANVAS = config.SESSION_CANVAS && typeof config.SESSION_CANVAS === "object" && !Array.isArray(config.SESSION_CANVAS)
        ? config.SESSION_CANVAS
        : {};
      config.SESSOES = Array.isArray(config.SESSOES) ? config.SESSOES : [];
      config.PARTICIPANTES_SESSAO = Array.isArray(config.PARTICIPANTES_SESSAO) ? config.PARTICIPANTES_SESSAO : [];
      if (Array.isArray(config.SESSION_STATE.revealedContent)) {
        revealedContent.clear();
        config.SESSION_STATE.revealedContent
          .filter(value => typeof value === "string")
          .forEach(value => revealedContent.add(value));
        localStorage.setItem(revealStorageKey, JSON.stringify([...revealedContent]));
      }
      if (Array.isArray(config.SESSION_STATE.unlockedPages)) {
        session.unlocked.clear();
        config.SESSION_STATE.unlockedPages
          .filter(value => typeof value === "string")
          .forEach(value => session.unlocked.add(value));
      }
      campaignSync.loaded = true;
      configuredParticipants.clear();
      config.PARTICIPANTES_SESSAO.forEach(participant => configuredParticipants.set(participant.id, participant));
      sessionManager.definirParticipantes(config.PARTICIPANTES_SESSAO);
      const currentUser = $("#username").value;
      $("#username").innerHTML = `<option value="">SELECIONE SEU IDENTIFICADOR</option>${config.USUARIOS_PERMITIDOS.map(user => `<option value="${escapeHtml(user)}">${escapeHtml(user)}</option>`).join("")}`;
      $("#username").value = config.USUARIOS_PERMITIDOS.includes(currentUser) ? currentUser : "";
      syncSessionRecordsFromPages();
      localStorage.setItem(storageKeys.status, JSON.stringify(Object.fromEntries(config.AGENTES.map(agent => [agent.id, agent]))));
      localStorage.setItem(storageKeys.protocol, JSON.stringify(config.PROTOCOLO_ATIVO || { titulo: "PROTOCOLO ATIVO", texto: "" }));
      agents = loadAgents();
      renderNavigation();
      renderAgents();
      renderTacticalPanel();
      if (session.master && session.dev) {
        renderProtocolEditor();
        renderClueOrganizer();
        renderHandoutPanel();
      }
      if (session.master && $("#session-canvas-dialog").open) renderSessionCanvas();
      if (session.pageId && pages.some(page => page.id === session.pageId)) openPage(session.pageId);
      else if (session.user) openPage(pages.find(page => page.id === config.PAGINA_PADRAO)?.id || pages[0]?.id);
      if (session.user && session.user !== "Mestre" && !config.USUARIOS_PERMITIDOS.includes(session.user)) {
        $("#logout").click();
        $("#login-message").textContent = "SEU ACESSO FOI REMOVIDO DA CAMPANHA.";
      }
    } finally {
      campaignSync.applyingRemote = false;
    }
  }
  async function publishCampaign() {
    if (!campaignSync.base) throw new Error("Configure CRIS_API_PROXY_URL em config.js com a URL do Worker.");
    if (!session.master || !campaignSync.token) throw new Error("Entre como Mestre para publicar.");
    campaignSync.applyingRemote = true;
    try {
      config.PARTICIPANTES_SESSAO = sessionManager.getParticipantes();
      config.AGENTES = agents.map(agent => ({ ...agent }));
    } finally {
      campaignSync.applyingRemote = false;
    }
    setCampaignSyncMessage("PUBLICANDO CAMPANHA...");
    const response = await fetch(`${campaignSync.base}/api/campaign`, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${campaignSync.token}`,
        "X-Campaign-Client": campaignSync.clientId
      },
      credentials: "omit",
      body: JSON.stringify(config)
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) campaignSync.token = "";
    if (!response.ok) throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
    setCampaignSyncMessage("ALTERAÇÕES SALVAS. JOGADORES CONECTADOS ATUALIZADOS.");
  }
  function connectCampaignLive() {
    if (!campaignSync.base || campaignSync.socket) return;
    if (typeof WebSocket !== "function") {
      setCampaignSyncMessage("ESTE NAVEGADOR NÃO SUPORTA SINCRONIZAÇÃO AO VIVO.");
      return;
    }
    let socket;
    try {
      const socketUrl = `${campaignSync.base.replace(/^http/, "ws")}/api/campaign/live`;
      socket = new WebSocket(socketUrl);
    } catch (error) {
      setCampaignSyncMessage(`NÃO FOI POSSÍVEL CONECTAR: ${error.message}`);
      return;
    }
    campaignSync.socket = socket;
    socket.onopen = async () => {
      setCampaignSyncMessage("SINCRONIZAÇÃO AO VIVO CONECTADA.");
      if (session.master && campaignSync.token) {
        socket.send(JSON.stringify({ type: "authenticate", token: campaignSync.token }));
      } else {
        const player = config.AGENTES.find(agent => agent.nome === session.user);
        if (player) {
          campaignSync.playerAuthenticated = false;
          socket.send(JSON.stringify({
            type: "authenticate-player",
            username: session.user,
            participantId: player.id
          }));
        }
      }
      try {
        const latest = await fetchPublishedCampaign();
        if (latest) applyPublishedCampaign(latest);
      } catch (error) {
        setCampaignSyncMessage(`FALHA AO ATUALIZAR CAMPANHA: ${error.message}`);
      }
    };
    socket.onmessage = async event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === "token-position") {
        applyLiveTokenPosition(message);
        return;
      }
      if (message.type === "token-positions") {
        if (message.publisherId !== campaignSync.clientId) applyTokenPositionUpdates(message.updates);
        return;
      }
      if (message.type === "flashlight-toggle") {
        applyFlashlightUpdate(message);
        return;
      }
      if (message.type === "handout-present") {
        try { await showBroadcastHandout(message.handoutId); }
        catch (error) {
          setCampaignSyncMessage(`NÃO FOI POSSÍVEL ABRIR O HANDOUT: ${error.message}`);
        }
        return;
      }
      if (message.type === "handout-close") {
        const handoutDialog = $("#handout-dialog");
        if (handoutDialog.open) handoutDialog.close();
        return;
      }
      if (message.type === "player-authenticated") {
        campaignSync.playerAuthenticated = true;
        campaignSync.pendingFlashlights.forEach(update => {
          if (update.participantId !== message.participantId || socket.readyState !== 1) return;
          socket.send(JSON.stringify(update));
          campaignSync.pendingFlashlights.delete(update.participantId);
        });
        return;
      }
      if (message.type === "live-authenticated") return;
      if (message.type !== "campaign-updated") return;
      if (message.publisherId === campaignSync.clientId) return;
      try {
        applyPublishedCampaign(await fetchPublishedCampaign());
        setCampaignSyncMessage("CAMPANHA ATUALIZADA PELO MESTRE.");
      } catch (error) {
        setCampaignSyncMessage(`FALHA AO ATUALIZAR: ${error.message}`);
      }
    };
    socket.onerror = () => socket.close();
    socket.onclose = event => {
      campaignSync.playerAuthenticated = false;
      if (event.code === 1008 && event.reason) {
        setCampaignSyncMessage(`SINCRONIZAÇÃO RECUSADA: ${event.reason}`);
      }
      if (campaignSync.socket === socket) campaignSync.socket = null;
      if (session.user) {
        clearTimeout(campaignSync.reconnectTimer);
        campaignSync.reconnectTimer = setTimeout(connectCampaignLive, 5000);
      }
    };
  }
  function disconnectCampaignLive() {
    clearTimeout(campaignSync.reconnectTimer);
    campaignSync.reconnectTimer = null;
    campaignSync.playerAuthenticated = false;
    campaignSync.pendingFlashlights.clear();
    if (campaignSync.socket) campaignSync.socket.close();
    campaignSync.socket = null;
  }

  function setupPhysics(page) {
    const canvas = $("#physics-canvas");
    const context = canvas.getContext("2d");
    const worldWidth = canvas.width;
    const worldHeight = canvas.height;
    const objects = (page.elementos || []).filter((item, index) => isAllowedContent(item.permitidos, item.sessao) && (!item.oculto || isSecretRevealed(page.id, item.id || `elemento-${index + 1}`))).map(item => ({ ...item, vx: 0, vy: 0, x: Number(item.x), y: Number(item.y) }));
    const Matter = window.Matter;
    const matterEngine = Matter ? Matter.Engine.create() : null;
    let grabbed = null;
    let lastPointer = null;
    let dragDistance = 0;
    const triggered = new Set();
    const zones = (page.zonas || []).filter((item, index) => isAllowedContent(item.permitidos, item.sessao) && (!item.oculto || isSecretRevealed(page.id, item.id || `zona-${index + 1}`)));
    if (matterEngine) {
      const { Bodies, Composite } = Matter;
      objects.forEach(item => {
        item.body = item.tipo === "circulo"
          ? Bodies.circle(item.x, item.y, Number(item.raio) || 24, { label: item.id, restitution: 0.45, friction: 0.16 })
          : Bodies.rectangle(item.x, item.y, Number(item.largura) || 60, Number(item.altura) || 32, { label: item.id, restitution: 0.35, friction: 0.18 });
      });
      const walls = [
        Bodies.rectangle(worldWidth / 2, worldHeight + 20, worldWidth, 40, { isStatic: true }),
        Bodies.rectangle(worldWidth / 2, -20, worldWidth, 40, { isStatic: true }),
        Bodies.rectangle(-20, worldHeight / 2, 40, worldHeight, { isStatic: true }),
        Bodies.rectangle(worldWidth + 20, worldHeight / 2, 40, worldHeight, { isStatic: true })
      ];
      zones.forEach(zone => {
        zone.body = Bodies.rectangle(zone.x + zone.largura / 2, zone.y + zone.altura / 2, zone.largura, zone.altura, {
          isStatic: true, isSensor: true, label: zone.id
        });
      });
      matterEngine.gravity.y = 1;
      Composite.add(matterEngine.world, [...walls, ...objects.map(item => item.body), ...zones.map(zone => zone.body)]);
    }
    function draw() {
      if (matterEngine) {
        Matter.Engine.update(matterEngine, 1000 / 60);
        objects.forEach(item => {
          item.x = item.body.position.x;
          item.y = item.body.position.y;
          item.angle = item.body.angle;
        });
      }
      context.clearRect(0, 0, worldWidth, worldHeight);
      context.fillStyle = "#101716";
      context.fillRect(0, 0, worldWidth, worldHeight);
      context.strokeStyle = "rgba(109, 138, 119, .11)";
      context.lineWidth = 1;
      for (let x = 20; x < worldWidth; x += 32) for (let y = 16; y < worldHeight; y += 32) {
        context.beginPath(); context.arc(x, y, 1, 0, Math.PI * 2); context.stroke();
      }
      zones.forEach(zone => {
        context.save();
        context.setLineDash([6, 6]);
        context.strokeStyle = "rgba(190, 87, 67, .7)";
        context.fillStyle = "rgba(190, 87, 67, .08)";
        context.fillRect(zone.x, zone.y, zone.largura, zone.altura);
        context.strokeRect(zone.x, zone.y, zone.largura, zone.altura);
        context.fillStyle = "#c87968";
        context.font = "11px IBM Plex Mono, monospace";
        context.fillText(zone.rotulo || zone.id, zone.x, zone.y - 8);
        context.restore();
      });
      objects.forEach(item => {
        context.save();
        context.translate(item.x, item.y);
        context.rotate(item.angle || 0);
        context.fillStyle = item.cor || "#b3a27c";
        context.strokeStyle = grabbed === item ? "#d7c88c" : "#59665a";
        context.lineWidth = 2;
        if (item.tipo === "circulo") {
          context.beginPath(); context.arc(0, 0, Number(item.raio) || 24, 0, Math.PI * 2); context.fill(); context.stroke();
        } else {
          context.fillRect(-(item.largura || 60) / 2, -(item.altura || 32) / 2, item.largura || 60, item.altura || 32);
          context.strokeRect(-(item.largura || 60) / 2, -(item.altura || 32) / 2, item.largura || 60, item.altura || 32);
        }
        context.fillStyle = item.tipo === "retangulo" && item.cor === "#d4c8a4" ? "#24251d" : "#121613";
        context.font = "600 10px IBM Plex Mono, monospace";
        context.textAlign = "center"; context.textBaseline = "middle";
        context.fillText(item.rotulo || item.id, 0, 0);
        context.restore();
      });
      objects.forEach(item => {
        if (matterEngine) {
          zones.forEach(zone => {
            if (triggered.has(`${item.id}:${zone.id}`) || !Matter.Collision.collides(item.body, zone.body)) return;
            firePhysicsTrigger(item, zone);
          });
        } else {
          if (item !== grabbed) {
            item.vy += 0.12;
            item.x += item.vx; item.y += item.vy;
            item.vx *= 0.985; item.vy *= 0.985;
            const radius = item.tipo === "circulo" ? item.raio : Math.max(item.largura, item.altura) / 2;
            if (item.x < radius || item.x > worldWidth - radius) item.vx *= -0.55;
            if (item.y > worldHeight - radius) { item.y = worldHeight - radius; item.vy *= -0.45; }
            if (item.y < radius) { item.y = radius; item.vy *= -0.45; }
            item.x = Math.max(radius, Math.min(worldWidth - radius, item.x));
            item.vx = Math.max(-12, Math.min(12, item.vx));
            item.vy = Math.max(-12, Math.min(12, item.vy));
          }
          for (let otherIndex = objects.indexOf(item) + 1; otherIndex < objects.length; otherIndex += 1) {
            const other = objects[otherIndex];
            const dx = other.x - item.x, dy = other.y - item.y;
            const distance = Math.hypot(dx, dy) || 0.001;
            const radiusA = item.tipo === "circulo" ? Number(item.raio) || 24 : Math.hypot(item.largura || 60, item.altura || 32) / 2;
            const radiusB = other.tipo === "circulo" ? Number(other.raio) || 24 : Math.hypot(other.largura || 60, other.altura || 32) / 2;
            const overlap = radiusA + radiusB - distance;
            if (overlap <= 0) continue;
            const nx = dx / distance, ny = dy / distance;
            const movableA = item === grabbed ? 0 : 1, movableB = other === grabbed ? 0 : 1;
            const movableTotal = movableA + movableB;
            if (!movableTotal) continue;
            item.x -= nx * overlap * movableA / movableTotal;
            item.y -= ny * overlap * movableA / movableTotal;
            other.x += nx * overlap * movableB / movableTotal;
            other.y += ny * overlap * movableB / movableTotal;
            const relativeVelocity = (other.vx - item.vx) * nx + (other.vy - item.vy) * ny;
            if (relativeVelocity < 0) {
              const impulse = relativeVelocity * 0.65;
              item.vx += impulse * nx * movableA / movableTotal;
              item.vy += impulse * ny * movableA / movableTotal;
              other.vx -= impulse * nx * movableB / movableTotal;
              other.vy -= impulse * ny * movableB / movableTotal;
            }
          }
        }
        zones.forEach(zone => {
          if (matterEngine || triggered.has(`${item.id}:${zone.id}`)) return;
          const inside = item.x > zone.x && item.x < zone.x + zone.largura && item.y > zone.y && item.y < zone.y + zone.altura;
          if (inside) firePhysicsTrigger(item, zone);
        });
      });
      physicsFrame = requestAnimationFrame(draw);
    }
    function firePhysicsTrigger(item, zone) {
      if (zone.aceita !== item.id && zone.id !== item.acaoAoEncostar) return;
      triggered.add(`${item.id}:${zone.id}`);
      const destination = pages.find(candidate => candidate.id === item.acaoAoEncostar);
      if (destination) {
        session.unlocked.add(destination.id);
        saveInvestigationProgress();
        renderNavigation();
        showNotice("PUZZLE RESOLVIDO", `Mecanismo acionado. Abrindo pista: ${destination.titulo}.`);
        setTimeout(() => requestPage(destination.id), 450);
      } else {
        activateHotspot({ titulo: zone.rotulo || "MECANISMO ATIVADO", acao: zone.acao || { tipo: "mensagem", texto: "O mecanismo foi acionado." } });
      }
    }
    function canvasPoint(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: (event.clientX - rect.left) * worldWidth / rect.width, y: (event.clientY - rect.top) * worldHeight / rect.height };
    }
    canvas.onpointerdown = event => {
      const point = canvasPoint(event);
      grabbed = [...objects].reverse().find(item => {
        if (matterEngine) return Matter.Query.point([item.body], point).length > 0;
        const dx = point.x - item.x, dy = point.y - item.y;
        return item.tipo === "circulo" ? dx * dx + dy * dy <= item.raio * item.raio : Math.abs(dx) <= item.largura / 2 && Math.abs(dy) <= item.altura / 2;
      });
      if (grabbed) { canvas.setPointerCapture(event.pointerId); lastPointer = point; grabbed.vx = grabbed.vy = 0; }
      if (grabbed) dragDistance = 0;
    };
    canvas.onpointermove = event => {
      if (!grabbed) return;
      const point = canvasPoint(event);
      dragDistance += Math.hypot(point.x - lastPointer.x, point.y - lastPointer.y);
      grabbed.vx = point.x - lastPointer.x; grabbed.vy = point.y - lastPointer.y;
      if (matterEngine) Matter.Body.setPosition(grabbed.body, point);
      else { grabbed.x = point.x; grabbed.y = point.y; }
      lastPointer = point;
    };
    canvas.onpointerup = () => {
      if (grabbed && dragDistance < 6 && grabbed.conteudoTexto) showNotice(grabbed.rotulo || "EVIDÊNCIA", grabbed.conteudoTexto);
      if (grabbed && matterEngine) Matter.Body.setVelocity(grabbed.body, { x: grabbed.vx, y: grabbed.vy });
      grabbed = null; lastPointer = null;
    };
    draw();
  }

  function renderAgents() {
    const list = $("#agent-list");
    if (!list) return;
    list.innerHTML = agents.map(agent => {
      const fields = ["pv", "pe", "san"];
      const stats = fields.map(key => {
        const max = Number(agent[`${key}Max`]) || 1;
        const value = Math.max(0, Math.min(max, Number(agent[key]) || 0));
        return `<div class="stat-row"><span>${key.toUpperCase()}</span><div class="meter"><i class="${key}" style="width:${100 * value / max}%"></i></div><b>${value}<small>/${max}</small></b></div>`;
      }).join("");
      const conditions = (agent.condicoes || []).map(condition => `<span class="condition">${escapeHtml(condition)}</span>`).join("") || '<span class="condition stable">ESTÁVEL</span>';
      const inventory = Array.isArray(agent.inventario) ? agent.inventario : [];
      const inventoryRows = inventory.length
        ? inventory.map(item => `<li><span>${escapeHtml(item.nome)}</span><b>×${Math.max(1, Number(item.quantidade) || 1)}</b></li>`).join("")
        : '<li class="empty-inventory">NENHUM ITEM REGISTRADO</li>';
      const inventoryContent = `<div class="inventory-weight">PESO <b>${Number(agent.pesoAtual) || 0}</b> / ${Number(agent.pesoMax) || 0}</div><ul>${inventoryRows}</ul>`;
      const inventoryView = agent.inventarioOculto
        ? renderSecretContent(`agente-${agent.id}`, "inventario", `INVENTÁRIO // ${agent.nome}`, inventoryContent)
        : inventoryContent;
      const importedSheet = agent.fichaCris && typeof agent.fichaCris === "object" ? agent.fichaCris : null;
      const sheetRows = importedSheet ? [
        ["JOGADOR", importedSheet.jogador],
        ["ORIGEM / CLASSE", [importedSheet.origem, importedSheet.classe].filter(Boolean).join(" / ")],
        ["NEX", `${Number(importedSheet.nex) || 0}%`],
        ["DEFESA / ESQUIVA / BLOQUEIO", `${importedSheet.defesa} / ${importedSheet.esquiva} / ${importedSheet.bloqueio}`],
        ["ATRIBUTOS", Object.entries(importedSheet.atributos || {}).map(([name, value]) => `${name}: ${value}`).join(" · ")],
        ["PERÍCIAS", (importedSheet.pericias || []).map(item => `${item.nome} +${item.bonus}`).join(" · ")],
        ["ATAQUES", (importedSheet.ataques || []).map(item => item.nome).join(" · ")],
        ["HABILIDADES", (importedSheet.habilidades || []).map(item => item.nome).join(" · ")],
        ["RITUAIS", (importedSheet.rituais || []).map(item => item.nome).join(" · ")],
        ["MOVIMENTO / PE POR TURNO", `${importedSheet.movimento} / ${importedSheet.pePorTurno}`]
      ].filter(([, value]) => value !== undefined && value !== "") : [];
      const importedSheetUrl = importedSheet ? normalizePublicUrl(importedSheet.url) : "";
      const importedSheetView = importedSheet
        ? `<dl class="imported-sheet">${sheetRows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`).join("")}${importedSheetUrl ? `<a class="sheet-link" href="${escapeHtml(importedSheetUrl)}" target="_blank" rel="noopener noreferrer">FONTE PÚBLICA C.R.I.S. ↗</a>` : ""}</dl>`
        : "";
      const sheetUrl = normalizePublicUrl(agent.fichaUrl);
      const sheetLink = sheetUrl ? `<a class="sheet-link" href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer">ABRIR FICHA C.R.I.S. ↗</a>` : "";
      const editor = session.master && session.dev ? `<div class="agent-editor"><label class="condition-input">NOME DO AGENTE<input type="text" maxlength="60" required data-agent-name="${escapeHtml(agent.id)}" value="${escapeHtml(agent.nome)}"></label>${fields.map(key => `<label>${key.toUpperCase()}<input type="number" min="0" max="${Number(agent[`${key}Max`]) || 999}" value="${Number(agent[key]) || 0}" data-agent="${escapeHtml(agent.id)}" data-stat="${key}"></label>`).join("")}<label class="condition-input">CONDIÇÕES<input type="text" data-conditions="${escapeHtml(agent.id)}" value="${escapeHtml((agent.condicoes || []).join(", "))}" placeholder="Separadas por vírgula"></label><label class="condition-input">ITENS (NOME xQUANTIDADE)<input type="text" data-inventory="${escapeHtml(agent.id)}" value="${escapeHtml(inventory.map(item => `${item.nome} x${item.quantidade || 1}`).join(", "))}" placeholder="Pistola x1, Kit de Medicina x1"></label><label>PESO ATUAL<input type="number" min="0" step="0.1" data-weight="${escapeHtml(agent.id)}" value="${Number(agent.pesoAtual) || 0}"></label><label class="condition-input">LINK PÚBLICO DA FICHA C.R.I.S.<input type="url" data-sheet-url="${escapeHtml(agent.id)}" value="${escapeHtml(agent.fichaUrl || "")}" placeholder="https://..."></label><button type="button" class="agent-remove-button" data-remove-agent="${escapeHtml(agent.id)}">REMOVER AGENTE</button></div>` : "";
      return `<article class="agent-card" data-agent-card="${escapeHtml(agent.id)}"><div class="agent-name"><i></i>${escapeHtml(agent.nome)}</div>${sheetLink}<div class="agent-tabs"><button type="button" class="active" data-agent-view="status">STATUS</button><button type="button" data-agent-view="inventory">INVENTÁRIO</button>${importedSheet ? '<button type="button" data-agent-view="sheet">FICHA</button>' : ""}</div><div class="agent-status-view" data-agent-content="status">${stats}<div class="conditions">${conditions}</div></div><div class="agent-inventory-view hidden" data-agent-content="inventory">${inventoryView}</div>${importedSheet ? `<div class="agent-sheet-view hidden" data-agent-content="sheet">${importedSheetView}</div>` : ""}${editor}</article>`;
    }).join("");
    list.onclick = event => {
      const removeButton = event.target.closest("[data-remove-agent]");
      if (removeButton && session.master && session.dev) {
        removeAgent(removeButton.dataset.removeAgent);
        return;
      }
      const secretControl = event.target.closest("[data-secret-page][data-secret-id]");
      if (secretControl && canManageSecrets()) {
        toggleSecret(secretControl.dataset.secretPage, secretControl.dataset.secretId);
        return;
      }
      const button = event.target.closest("[data-agent-view]");
      if (!button) return;
      const card = button.closest("[data-agent-card]");
      card.querySelectorAll("[data-agent-content]").forEach(view => view.classList.toggle("hidden", view.dataset.agentContent !== button.dataset.agentView));
      card.querySelectorAll("[data-agent-view]").forEach(tab => tab.classList.toggle("active", tab === button));
    };
    list.onchange = event => {
      const target = event.target;
      if (target.dataset.agentName) {
        try {
          renameAgent(target.dataset.agentName, target.value);
          $("#agent-management-message").textContent = "NOME E IDENTIFICADOR DE ACESSO ATUALIZADOS.";
        } catch (error) {
          target.setCustomValidity(error.message);
          target.reportValidity();
          $("#agent-management-message").textContent = error.message;
        }
        return;
      }
      if (target.dataset.agent && target.dataset.stat) updateAgent(target.dataset.agent, target.dataset.stat, Number(target.value));
      if (target.dataset.conditions) {
        const agent = agents.find(item => item.id === target.dataset.conditions);
        agent.condicoes = target.value.split(",").map(value => value.trim()).filter(Boolean);
        statusService.save(agents);
      }
      if (target.dataset.inventory) {
        const agent = agents.find(item => item.id === target.dataset.inventory);
        const original = agent.inventario || [];
        const knownItems = new Set([
          ...(window.CRISItensOficiais?.ITENS || []).map(item => item.nome),
          ...original.map(item => item.nome)
        ].map(name => name.toLocaleLowerCase("pt-BR")));
        agent.inventario = target.value.split(",").map(entry => {
          const match = entry.trim().match(/^(.*?)(?:\s+x(\d+))?$/i);
          const name = (match && match[1] || "").trim();
          if (!name) return null;
          if (!knownItems.has(name.toLocaleLowerCase("pt-BR"))) throw new Error(`Item fora do catálogo: ${name}.`);
          const previous = original.find(item => item.nome.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"));
          return { nome: name, quantidade: Number(match[2]) || 1, peso: previous ? Number(previous.peso) || 0 : 0 };
        }).filter(Boolean);
        statusService.save(agents);
      }
      if (target.dataset.weight) {
        const agent = agents.find(item => item.id === target.dataset.weight);
        const weight = Number(target.value);
        if (Number.isFinite(weight) && weight >= 0) {
          agent.pesoAtual = weight;
          statusService.save(agents);
        }
      }
      if (target.dataset.sheetUrl) {
        const agent = agents.find(item => item.id === target.dataset.sheetUrl);
        const value = target.value.trim();
        const normalized = normalizePublicUrl(value);
        if (value && !normalized) {
          target.setCustomValidity("Informe um endereço público HTTP ou HTTPS.");
          target.reportValidity();
          return;
        }
        target.setCustomValidity("");
        agent.fichaUrl = normalized;
        statusService.save(agents);
      }
    };
  }
  function refreshLoginUsers() {
    const select = $("#username");
    const currentUser = select.value;
    select.innerHTML = `<option value="">SELECIONE SEU IDENTIFICADOR</option>${config.USUARIOS_PERMITIDOS.map(user => `<option value="${escapeHtml(user)}">${escapeHtml(user)}</option>`).join("")}`;
    select.value = config.USUARIOS_PERMITIDOS.includes(currentUser) ? currentUser : "";
  }
  function renameAgent(id, inputName) {
    const agent = agents.find(item => item.id === id);
    const name = String(inputName || "").trim();
    if (!agent) throw new Error("Agente não encontrado.");
    if (!name || name.toLocaleLowerCase("pt-BR") === "mestre") throw new Error("Informe um nome válido, diferente de Mestre.");
    if (agents.some(item => item.id !== id && item.nome.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR")) ||
        config.USUARIOS_PERMITIDOS.some(user => user !== agent.nome && user.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
      throw new Error("Este nome já está sendo usado.");
    }
    const oldName = agent.nome;
    agent.nome = name;
    config.USUARIOS_PERMITIDOS = [...new Set(config.USUARIOS_PERMITIDOS.map(user => user === oldName ? name : user))];
    const participants = sessionManager.getParticipantes();
    const participant = participants.find(item => item.id === id);
    if (participant) {
      participant.nome = name;
      sessionManager.definirParticipantes(participants);
    }
    config.PARTICIPANTES_SESSAO = sessionManager.getParticipantes();
    statusService.save(agents);
    refreshLoginUsers();
  }
  function addAgent(event) {
    event.preventDefault();
    const message = $("#agent-management-message");
    const name = $("#agent-add-name").value.trim();
    if (!name || name.toLocaleLowerCase("pt-BR") === "mestre") {
      message.textContent = "Informe um nome válido, diferente de Mestre.";
      return;
    }
    if (agents.some(agent => agent.nome.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR")) ||
        config.USUARIOS_PERMITIDOS.some(user => user.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
      message.textContent = "Este nome já está sendo usado.";
      return;
    }
    const slug = name.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "novo";
    const usedIds = new Set([...agents.map(agent => agent.id), ...sessionManager.getParticipantes().map(person => person.id)]);
    let id = `agente-${slug}`;
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `agente-${slug}-${suffix}`;
    const agent = {
      id, nome: name, fichaUrl: "", pv: 10, pvMax: 10, pe: 5, peMax: 5,
      san: 50, sanMax: 50, condicoes: [], pesoAtual: 0, pesoMax: 10, inventario: []
    };
    try {
      sessionManager.adicionar({
        id, nome: name, tipoEntidade: "jogador", lado: "grupo", isNPC: false,
        nex: 0, pvAtual: agent.pv, pvMax: agent.pvMax, peAtual: agent.pe, peMax: agent.peMax,
        sanAtual: agent.san, sanMax: agent.sanMax, defesa: 10, iniciativa: 0
      });
      agents = [...agents, agent];
      config.USUARIOS_PERMITIDOS = [...config.USUARIOS_PERMITIDOS, name];
      config.PARTICIPANTES_SESSAO = sessionManager.getParticipantes();
      statusService.save(agents);
      refreshLoginUsers();
      $("#agent-add-form").reset();
      message.textContent = `AGENTE ${name.toLocaleUpperCase("pt-BR")} ADICIONADO.`;
    } catch (error) {
      message.textContent = `NÃO FOI POSSÍVEL ADICIONAR: ${error.message}`;
    }
  }
  function removeAgent(id) {
    const agent = agents.find(item => item.id === id);
    if (!agent || !window.confirm(`Remover ${agent.nome}? O acesso e a participação na cena também serão removidos.`)) return;
    agents = agents.filter(item => item.id !== id);
    config.USUARIOS_PERMITIDOS = config.USUARIOS_PERMITIDOS.filter(user => user !== agent.nome || user === "Mestre");
    sessionManager.definirParticipantes(sessionManager.getParticipantes().filter(item => item.id !== id));
    config.PARTICIPANTES_SESSAO = sessionManager.getParticipantes();
    pages.forEach(page => {
      if (Array.isArray(page.tokens)) page.tokens = page.tokens.filter(token => token.participanteId !== id);
    });
    statusService.save(agents);
    refreshLoginUsers();
    $("#agent-management-message").textContent = `AGENTE ${agent.nome.toLocaleUpperCase("pt-BR")} REMOVIDO.`;
  }
  function updateAgent(id, stat, value) {
    const agent = agents.find(item => item.id === id);
    if (!agent || !["pv", "pe", "san"].includes(stat) || !Number.isFinite(value)) return;
    agent[stat] = Math.max(0, Math.min(Number(agent[`${stat}Max`]) || 999, value));
    statusService.save(agents);
  }
  function validateAndImport(payload) {
    if (!payload || !Array.isArray(payload.agentes)) throw new Error('O JSON deve conter uma lista "agentes".');
    const next = agents.map(agent => ({ ...agent, condicoes: [...(agent.condicoes || [])] }));
    for (const update of payload.agentes) {
      const agent = next.find(item => item.id === update.id || item.nome === update.nome);
      if (!agent) throw new Error(`Agente não encontrado: ${update.id || update.nome || "(sem identificador)"}.`);
      for (const stat of ["pv", "pe", "san"]) {
        if (Object.prototype.hasOwnProperty.call(update, stat)) {
          const value = Number(update[stat]);
          if (!Number.isFinite(value) || value < 0 || value > (Number(agent[`${stat}Max`]) || 999)) throw new Error(`Valor inválido para ${agent.nome} / ${stat.toUpperCase()}.`);
          agent[stat] = value;
        }
      }
      if (Object.prototype.hasOwnProperty.call(update, "condicoes")) {
        if (!Array.isArray(update.condicoes) || !update.condicoes.every(item => typeof item === "string")) throw new Error(`Condições inválidas para ${agent.nome}.`);
        agent.condicoes = update.condicoes;
      }
      if (Object.prototype.hasOwnProperty.call(update, "inventario")) {
        const catalog = new Set((window.CRISItensOficiais?.ITENS || []).map(item => item.nome.toLocaleLowerCase("pt-BR")));
        if (!Array.isArray(update.inventario) || !update.inventario.every(item => item && typeof item.nome === "string" && Number.isFinite(Number(item.quantidade)) && Number(item.quantidade) > 0 && catalog.has(item.nome.toLocaleLowerCase("pt-BR")))) {
          throw new Error(`Inventário inválido ou com item fora do catálogo para ${agent.nome}.`);
        }
        agent.inventario = update.inventario.map(item => ({ nome: item.nome, quantidade: Number(item.quantidade), peso: Math.max(0, Number(item.peso) || 0) }));
      }
      if (Object.prototype.hasOwnProperty.call(update, "pesoAtual")) {
        const weight = Number(update.pesoAtual);
        if (!Number.isFinite(weight) || weight < 0) throw new Error(`Peso carregado inválido para ${agent.nome}.`);
        agent.pesoAtual = weight;
      }
      if (Object.prototype.hasOwnProperty.call(update, "fichaUrl")) {
        const value = String(update.fichaUrl || "").trim();
        const url = normalizePublicUrl(value);
        if (value && !url) throw new Error(`Link público inválido para ${agent.nome}; use HTTP ou HTTPS.`);
        agent.fichaUrl = url;
      }
    }
    statusService.save(next);
  }

  function renderCrisImportTargets(profile = null) {
    const select = $("#cris-import-target");
    if (!select) return;
    const importedAgent = profile && agents.find(agent => agent.fichaCris?.id === profile.id || agent.fichaUrl === profile.url);
    const addOption = profile && !importedAgent
      ? `<option value="__new__">+ ADICIONAR NOVO // ${escapeHtml(profile.nome)}</option>`
      : "";
    select.innerHTML = `<option value="">SELECIONE UM DESTINO</option>${addOption}${agents.map(agent => `<option value="${escapeHtml(agent.id)}">${escapeHtml(importedAgent?.id === agent.id ? `ATUALIZAR // ${agent.nome}` : agent.nome)}</option>`).join("")}`;
    select.value = importedAgent ? importedAgent.id : profile ? "__new__" : "";
  }

  function renderCrisProfilePreview(profile) {
    const preview = $("#cris-profile-preview");
    const inventory = profile.inventario.length ? profile.inventario.map(item => `${item.nome} ×${item.quantidade}`).join(", ") : "Nenhum item listado";
    const rows = [
      ["PERSONAGEM", profile.nome],
      ["JOGADOR", profile.jogador || "Não informado"],
      ["ORIGEM / CLASSE", [profile.origem, profile.classe].filter(Boolean).join(" / ") || "Não informado"],
      ["NEX", `${profile.nex}%`],
      ["PV / PE / SAN", `${profile.pvAtual}/${profile.pvMax} · ${profile.peAtual}/${profile.peMax} · ${profile.sanAtual}/${profile.sanMax}`],
      ["DEFESA", profile.defesa],
      ["PERÍCIAS", profile.pericias.length],
      ["ATAQUES / HABILIDADES / RITUAIS", `${profile.ataques.length} / ${profile.habilidades.length} / ${profile.rituais.length}`],
      ["INVENTÁRIO", inventory]
    ];
    preview.innerHTML = `<strong>PRÉVIA DA FICHA PÚBLICA</strong><dl>${rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`).join("")}</dl>`;
    preview.classList.remove("hidden");
  }

  async function readCrisPublicProfile() {
    const message = $("#cris-profile-message");
    const url = $("#cris-profile-url").value.trim();
    message.textContent = "";
    $("#cris-profile-preview").classList.add("hidden");
    $("#cris-profile-apply").classList.add("hidden");
    pendingCrisProfile = null;
    try {
      if (!session.master) throw new Error("Somente o Mestre pode importar fichas públicas.");
      if (!url) throw new Error("Informe o link público da ficha.");
      const profile = await window.CRISImport.fetchPublicSheet(url, config.CRIS_PUBLIC_API_KEY, undefined, config.CRIS_API_PROXY_URL);
      if ($("#cris-profile-url").value.trim() !== url) return;
      pendingCrisProfile = profile;
      renderCrisImportTargets(profile);
      renderCrisProfilePreview(profile);
      $("#cris-profile-apply").classList.remove("hidden");
      message.textContent = "LEITURA CONCLUÍDA. CONFIRA A PRÉVIA E ESCOLHA O DESTINO.";
      beep(720);
    } catch (error) {
      message.textContent = error.message;
      beep(180, 0.12);
    }
  }

  function applyCrisPublicProfile() {
    if (!session.master) throw new Error("Somente o Mestre pode aplicar fichas.");
    if (!pendingCrisProfile) throw new Error("Leia uma ficha pública antes de aplicar.");
    const targetId = $("#cris-import-target").value;
    const profile = pendingCrisProfile;
    const adding = targetId === "__new__";
    const target = agents.find(agent => agent.id === targetId);
    if (!adding && !target) throw new Error("Selecione explicitamente um agente ou a opção de adicionar novo.");
    if (adding && agents.some(agent => agent.fichaCris?.id === profile.id || agent.fichaUrl === profile.url)) {
      throw new Error("Esta ficha já está associada a um agente. Selecione-o para atualizar em vez de duplicar.");
    }
    if (!window.confirm(adding
      ? `Adicionar "${profile.nome}" como novo agente usando o nome da ficha do C.R.I.S.?`
      : `Atualizar "${target.nome}" com a ficha C.R.I.S. de "${profile.nome}"? O agente passará a usar o nome da ficha.`)) return;

    const agentId = adding ? createCrisAgentId(profile) : target.id;
    const baseAgent = target || { id: agentId, nome: profile.nome, condicoes: [] };
    const importedAgent = {
      ...baseAgent,
      id: agentId,
      nome: profile.nome,
      pv: profile.pvAtual, pvMax: profile.pvMax,
      pe: profile.peAtual, peMax: profile.peMax,
      san: profile.sanAtual, sanMax: profile.sanMax,
      pesoAtual: profile.pesoAtual, pesoMax: profile.pesoMax,
      inventario: profile.inventario.map(item => ({ ...item })),
      fichaUrl: profile.url,
      fichaCris: profile
    };
    const next = adding ? [...agents, importedAgent] : agents.map(agent => agent.id === target.id ? importedAgent : agent);
    statusService.save(next);

    const currentParticipants = sessionManager.getParticipantes();
    const existing = currentParticipants.find(participant => participant.id === agentId);
    const updatedParticipant = {
      ...(existing || { id: agentId, nome: profile.nome, tipoEntidade: "jogador", lado: "grupo", isNPC: false }),
      id: agentId,
      nome: profile.nome,
      jogador: profile.jogador,
      origem: profile.origem,
      classe: profile.classe,
      nex: profile.nex,
      pvAtual: profile.pvAtual, pvMax: profile.pvMax,
      peAtual: profile.peAtual, peMax: profile.peMax,
      sanAtual: profile.sanAtual, sanMax: profile.sanMax,
      defesa: profile.defesa,
      esquiva: profile.esquiva,
      bloqueio: profile.bloqueio,
      movimento: profile.movimento,
      pePorTurno: profile.pePorTurno,
      protecao: profile.protecao,
      proficiencias: profile.proficiencias,
      resistenciasTexto: profile.resistenciasTexto,
      atributos: profile.atributos,
      pericias: profile.pericias,
      ataques: profile.ataques,
      habilidades: profile.habilidades,
      rituais: profile.rituais,
      resistencias: profile.resistencias,
      mochila: profile.inventario.map(item => item.nome),
      fichaPersonalizada: true
    };
    const participants = existing
      ? currentParticipants.map(participant => participant.id === agentId ? updatedParticipant : participant)
      : [...currentParticipants, updatedParticipant];
    sessionManager.definirParticipantes(participants);
    const configAgentIndex = config.AGENTES.findIndex(agent => agent.id === agentId);
    if (configAgentIndex >= 0) config.AGENTES[configAgentIndex] = { ...importedAgent };
    else config.AGENTES.push({ ...importedAgent });
    config.PARTICIPANTES_SESSAO ||= [];
    const configParticipantIndex = config.PARTICIPANTES_SESSAO.findIndex(participant => participant.id === agentId);
    const savedParticipant = sessionManager.getParticipantes().find(participant => participant.id === agentId);
    if (configParticipantIndex >= 0) config.PARTICIPANTES_SESSAO[configParticipantIndex] = { ...savedParticipant };
    else config.PARTICIPANTES_SESSAO.push({ ...savedParticipant });
    pendingCrisProfile = null;
    $("#cris-profile-apply").classList.add("hidden");
    $("#cris-profile-message").textContent = adding
      ? `AGENTE ADICIONADO // ${profile.nome}.`
      : `FICHA APLICADA // ${profile.nome}.`;
    beep(780);
  }

  function createCrisAgentId(profile) {
    const stem = `cris-${profile.id.toLocaleLowerCase("en-US").replace(/[^a-z0-9_-]/g, "-")}`;
    let id = stem;
    let suffix = 2;
    while (agents.some(agent => agent.id === id)) id = `${stem}-${suffix++}`;
    return id;
  }

  function formatResistanceMap(resistencias = {}) {
    return Object.entries(resistencias).map(([type, value]) => `${type}=${value}`).join(", ");
  }
  function parseResistanceMap(value) {
    const resistencias = {};
    const seen = new Set();
    for (const entry of String(value || "").split(",").map(item => item.trim()).filter(Boolean)) {
      const separator = entry.lastIndexOf("=");
      if (separator <= 0) throw new TypeError(`Resistência inválida: "${entry}". Use Tipo=valor.`);
      const type = entry.slice(0, separator).trim();
      const amount = Number(entry.slice(separator + 1).trim());
      const key = type.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      if (!type || !Number.isFinite(amount) || amount < 0 || seen.has(key)) {
        throw new TypeError(`Resistência inválida: "${entry}". Use tipo único e valor não negativo.`);
      }
      resistencias[type] = amount;
      seen.add(key);
    }
    return resistencias;
  }
  function parseDamageTypes(value) {
    const types = String(value || "").split(",").map(item => item.trim()).filter(Boolean);
    const unique = new Set();
    for (const type of types) {
      const key = type.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      if (unique.has(key)) throw new TypeError(`Tipo de dano repetido: "${type}".`);
      unique.add(key);
    }
    return types;
  }

  function parseOfficialInventory(value) {
    const catalog = window.CRISItensOficiais.ITENS;
    const itemLookup = new Map(catalog.map(item => [item.nome.toLocaleLowerCase("pt-BR"), item.nome]));
    const rawInventory = String(value || "").split(",").map(item => item.trim()).filter(Boolean);
    return [...new Set(rawInventory.map(rawName => {
      const canonical = itemLookup.get(rawName.toLocaleLowerCase("pt-BR"));
      if (!canonical) throw new TypeError(`Item fora do catálogo: ${rawName}.`);
      return canonical;
    }))];
  }

  function parseJsonValue(value, label, fallback) {
    const source = String(value || "").trim();
    if (!source) return fallback;
    try {
      return JSON.parse(source);
    } catch (error) {
      throw new TypeError(`${label}: JSON inválido (${error.message}).`);
    }
  }

  function renderParticipantSheet(person) {
    if (!person.isNPC) return "";
    const id = escapeHtml(person.id);
    const textField = (label, field, value, type = "text") =>
      `<label>${label}<input type="${type}" value="${escapeHtml(value ?? "")}" data-sheet-id="${id}" data-sheet-field="${field}"${type === "number" ? ' data-sheet-number="true"' : ""}></label>`;
    const jsonField = (label, field, value) =>
      `<label>${label}<textarea rows="2" data-sheet-id="${id}" data-sheet-json="${field}">${escapeHtml(JSON.stringify(value ?? (field === "atributos" ? {} : [])))}</textarea></label>`;
    return `<details class="participant-defenses"><summary>FICHA COMPLETA // ${escapeHtml(person.nome)}</summary>
      <label class="inline-check"><input type="checkbox" data-sheet-id="${id}" data-sheet-active ${person.ativo ? "checked" : ""}> ATIVO NA CENA</label>
      <div class="form-grid three">
        ${textField("NEX", "nex", person.nex, "number")}${textField("VD", "vd", person.vd, "number")}${textField("DEFESA", "defesa", person.defesa, "number")}
        ${textField("PV ATUAL", "pvAtual", person.pvAtual, "number")}${textField("PV MÁX.", "pvMax", person.pvMax, "number")}${textField("INICIATIVA", "iniciativa", person.iniciativa, "number")}
        ${textField("PE ATUAL", "peAtual", person.peAtual, "number")}${textField("PE MÁX.", "peMax", person.peMax, "number")}${textField("ELEMENTO", "elemento", person.elemento)}
        ${textField("SAN ATUAL", "sanAtual", person.sanAtual, "number")}${textField("SAN MÁX.", "sanMax", person.sanMax, "number")}${textField("RD GLOBAL", "rd", person.rd, "number")}
      </div>
      ${textField("BÔNUS DE ATAQUE SUGERIDO", "bonusAtaqueSugerido", person.bonusAtaqueSugerido, "number")}
      ${textField("DANO MÉDIO SUGERIDO", "danoMedioSugerido", person.danoMedioSugerido, "number")}
      ${textField("DT DE HABILIDADES SUGERIDA", "dtHabilidadesSugerida", person.dtHabilidadesSugerida, "number")}
      ${textField("MOTIVAÇÃO", "motivacao", person.motivacao)}
      ${textField("TEMPERAMENTO", "temperamento", person.temperamento)}
      <label>DESCRIÇÃO / OBSERVAÇÕES<textarea rows="2" data-sheet-id="${id}" data-sheet-field="descricao">${escapeHtml(person.descricao)}</textarea></label>
      <label>MOCHILA // ITENS DO CATÁLOGO<input value="${escapeHtml((person.mochila || []).join(", "))}" data-sheet-id="${id}" data-sheet-inventory></label>
      <label>RESISTÊNCIAS // TIPO=VALOR<input value="${escapeHtml(formatResistanceMap(person.resistencias))}" data-sheet-id="${id}" data-sheet-defense="resistencias" placeholder="Físico=5, Fogo=10"></label>
      <label>VULNERABILIDADES<input value="${escapeHtml((person.vulnerabilidades || []).join(", "))}" data-sheet-id="${id}" data-sheet-defense="vulnerabilidades"></label>
      <label>IMUNIDADES<input value="${escapeHtml((person.imunidades || []).join(", "))}" data-sheet-id="${id}" data-sheet-defense="imunidades"></label>
      ${jsonField("ATRIBUTOS // JSON DE VALORES NUMÉRICOS", "atributos", person.atributos)}
      ${jsonField("PERÍCIAS // JSON", "pericias", person.pericias)}
      ${jsonField("ATAQUES // JSON", "ataques", person.ataques)}
      ${jsonField("HABILIDADES // JSON", "habilidades", person.habilidades)}
    </details>`;
  }

  function renderTacticalPanel() {
    const participants = sessionManager.getParticipantes();
    const list = $("#participant-list");
    const enemySelect = $("#tactical-enemy");
    if (!list || !enemySelect) return;
    list.innerHTML = participants.map(person => `<div class="participant-row"><span><b>${escapeHtml(person.nome)}</b><small>${escapeHtml(person.tipoEntidade.replaceAll("_", " "))} // ${escapeHtml(person.lado)}${person.isNPC ? " // NPC" : ""}${person.elemento ? ` // ${escapeHtml(person.elemento)}` : ""}</small></span><button type="button" data-remove-participant="${escapeHtml(person.id)}" aria-label="Remover ${escapeHtml(person.nome)}">×</button></div>${renderParticipantSheet(person)}`).join("") || '<p class="empty-inventory">NENHUM PARTICIPANTE NA CENA</p>';
    const enemies = participants.filter(person => person.ativo && person.lado === "ameaca");
    const selected = enemySelect.value;
    enemySelect.innerHTML = enemies.map(person => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.nome)} // ${escapeHtml(person.tipoEntidade.replaceAll("_", " "))}</option>`).join("") || '<option value="">Sem ameaças na cena</option>';
    if (enemies.some(person => person.id === selected)) enemySelect.value = selected;
    const balanceTarget = $("#balance-target");
    if (balanceTarget) {
      const selectedTarget = balanceTarget.value;
      balanceTarget.innerHTML = enemies.map(person => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.nome)} // ${escapeHtml(person.tipoEntidade.replaceAll("_", " "))}</option>`).join("") || '<option value="">Sem ameaças ativas</option>';
      if (enemies.some(person => person.id === selectedTarget)) balanceTarget.value = selectedTarget;
    }
    const npcSelect = $("#npc-response-participant");
    if (npcSelect) {
      const selectedNpc = npcSelect.value;
      const npcs = participants.filter(person => person.ativo && person.isNPC);
      npcSelect.innerHTML = npcs.map(person => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.nome)} // ${escapeHtml(person.tipoEntidade.replaceAll("_", " "))}</option>`).join("") || '<option value="">Nenhum NPC ativo</option>';
      if (npcs.some(person => person.id === selectedNpc)) npcSelect.value = selectedNpc;
    }
    const damageSelect = $("#damage-npc");
    if (damageSelect) {
      const selectedTarget = damageSelect.value;
      const npcs = participants.filter(person => person.ativo && person.isNPC);
      damageSelect.innerHTML = npcs.map(person => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.nome)} // PV ${person.pvAtual}</option>`).join("") || '<option value="">Nenhum NPC ativo</option>';
      if (npcs.some(person => person.id === selectedTarget)) damageSelect.value = selectedTarget;
    }
  }

  function renderNpcResponseHistory() {
    const root = $("#npc-response-history");
    if (!root) return;
    root.innerHTML = npcResponseHistory.length
      ? `<h4>ÚLTIMOS DESFECHOS</h4>${npcResponseHistory.map(entry => `<div class="npc-history-entry"><b>${escapeHtml(entry.npc)} // ${escapeHtml(entry.resultado.toUpperCase())}</b><small>${escapeHtml(entry.horario)} · ${escapeHtml(entry.situacao)}</small></div>`).join("")}`
      : "";
  }

  function generateNpcResponse() {
    const npc = sessionManager.getParticipantes().find(person => person.id === $("#npc-response-participant").value);
    const situation = $("#npc-response-situation").value.trim();
    const card = $("#npc-response-card");
    if (!npc || !situation) {
      card.textContent = "Selecione um NPC ativo e descreva a situação.";
      return;
    }
    try {
      const suggestion = window.CRISTactics.gerarRespostaNPC(npc, situation);
      currentNpcProposal = { npc, situation, suggestion };
      card.innerHTML = `<div class="tactic-posture">${escapeHtml(suggestion.posturaAtual)}</div><div><span>ALVO / SITUAÇÃO</span><b>${escapeHtml(suggestion.alvoRecomendado)}</b></div><div><span>AÇÃO SUGERIDA</span><p>${escapeHtml(suggestion.acaoSugerida)}</p></div><small>MOTIVAÇÃO: ${escapeHtml(suggestion.motivacao)}</small><div class="npc-outcome-actions"><span>COMO A AÇÃO SE RESOLVEU?</span><button type="button" data-npc-outcome="sucesso">SUCESSO</button><button type="button" data-npc-outcome="falha">FALHA</button><button type="button" data-npc-outcome="neutralidade">NEUTRALIDADE</button></div>`;
    } catch (error) {
      currentNpcProposal = null;
      card.textContent = error.message;
    }
  }

  function recordNpcOutcome(outcome) {
    if (!currentNpcProposal) return;
    try {
      const { npc, situation } = currentNpcProposal;
      const resolution = window.CRISTactics.gerarRespostaNPC(npc, situation, outcome);
      const labels = { sucesso: "SUCESSO", falha: "FALHA", neutralidade: "NEUTRALIDADE" };
      const entry = {
        npc: npc.nome,
        situacao: situation,
        resultado: labels[outcome],
        resposta: resolution.respostaResultado,
        horario: new Date().toLocaleString("pt-BR")
      };
      npcResponseHistory = [entry, ...npcResponseHistory].slice(0, 8);
      let saveWarning = "";
      try {
        saveNpcResponseHistory();
      } catch (error) {
        console.error("Não foi possível salvar o histórico de respostas dos NPCs.", error);
        saveWarning = ` O histórico não foi salvo: ${error.message}`;
      }
      $("#npc-response-card").innerHTML = `<div class="tactic-posture">${escapeHtml(entry.resultado)} // ${escapeHtml(npc.nome)}</div><p>${escapeHtml(resolution.respostaResultado)}</p><small>Desfecho narrativo registrado; nenhum atributo é alterado automaticamente.${escapeHtml(saveWarning)}</small>`;
      renderNpcResponseHistory();
      currentNpcProposal = null;
    } catch (error) {
      $("#npc-response-card").textContent = error.message;
    }
  }

  function renderRaidPanel() {
    const location = $("#raid-location");
    const difficulty = $("#raid-difficulty");
    const roster = $("#raid-roster");
    if (!location || !difficulty || !roster) return;
    location.value = raidPlan.local;
    difficulty.value = raidPlan.dificuldade;
    roster.innerHTML = raidPlan.npcs.map(npc => `<div class="raid-member"><label class="inline-check"><input type="checkbox" data-raid-selected="${escapeHtml(npc.id)}" ${npc.enviado ? "checked" : ""}> <b>${escapeHtml(npc.nome)}</b></label><span>NEX</span><input type="number" min="0" max="100" value="${npc.nex}" data-raid-nex="${escapeHtml(npc.id)}"><button type="button" data-raid-remove="${escapeHtml(npc.id)}" aria-label="Remover ${escapeHtml(npc.nome)}">×</button></div>`).join("") || '<p class="empty-inventory">NENHUM NPC CADASTRADO</p>';
  }

  function addRaidNpc(event) {
    event.preventDefault();
    const name = $("#raid-npc-name").value.trim();
    const nex = Number($("#raid-npc-nex").value);
    if (!name || !Number.isInteger(nex) || nex < 0 || nex > 100) {
      $("#raid-result").textContent = "Informe um nome e um NEX inteiro entre 0 e 100.";
      return;
    }
    const baseId = name.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "npc";
    let id = `${baseId}-${Date.now()}`;
    while (raidPlan.npcs.some(npc => npc.id === id)) id = `${baseId}-${Date.now()}-${raidPlan.npcs.length}`;
    raidPlan.npcs.push({ id, nome: name, nex, enviado: true });
    $("#raid-add-form").reset();
    renderRaidPanel();
    try {
      saveRaidPlan();
      $("#raid-result").textContent = `${name} adicionado à equipe disponível.`;
    } catch (error) {
      $("#raid-result").textContent = `Falha ao salvar o NPC da raid: ${error.message}`;
    }
  }

  function evaluateRaid() {
    const card = $("#raid-result");
    raidPlan.local = $("#raid-location").value.trim();
    raidPlan.dificuldade = $("#raid-difficulty").value;
    const selected = raidPlan.npcs.filter(npc => npc.enviado);
    try {
      const result = window.CRISTactics.calcularRaid(selected, raidPlan.dificuldade);
      const candidates = raidPlan.npcs.filter(npc => !npc.enviado).sort((a, b) => b.nex - a.nex);
      const projected = [...selected];
      const additions = [];
      let projectedResult = result;
      for (const npc of candidates) {
        if (projectedResult.veredito === "FORÇA RECOMENDADA") break;
        projected.push(npc);
        additions.push(npc.nome);
        projectedResult = window.CRISTactics.calcularRaid(projected, raidPlan.dificuldade);
      }
      const recommendation = result.veredito === "FORÇA RECOMENDADA"
        ? "A composição selecionada atinge a faixa sugerida."
        : projectedResult.veredito === "FORÇA RECOMENDADA"
          ? `Considere enviar também: ${additions.map(escapeHtml).join(", ")}.`
          : `Ainda faltam ${result.lacunaNex} NEX e ${result.lacunaNPCs} NPC(s) para a referência; cadastre ou selecione reforços.`;
      card.innerHTML = `<b>${escapeHtml(result.veredito)} // RAID ${escapeHtml(result.dificuldadeNome.toUpperCase())}</b><div class="balance-stats">LOCAL: ${escapeHtml(raidPlan.local || "NÃO DEFINIDO")}<br>NEX ENVIADO: ${result.nexTotal} / ${result.nexNecessario}<br>EQUIPE: ${result.quantidadeNPCs} / mínimo ${result.minimoNPCs}</div><p>${recommendation}</p><small>${escapeHtml(result.observacao)}</small>`;
      saveRaidPlan();
    } catch (error) {
      card.textContent = error.message;
    }
  }

  function renderBalanceCard() {
    const card = $("#balance-card");
    try {
      const participants = sessionManager.getParticipantes();
      const activeHostiles = participants.filter(person => person.ativo && person.lado === "ameaca").length;
      const additionalHostiles = Number($("#enemy-count").value);
      if (!Number.isInteger(additionalHostiles) || additionalHostiles < 0) {
        throw new TypeError("A quantidade adicional de ameaças precisa ser um inteiro não negativo.");
      }
      const result = window.CRISTactics.calcularBalanceamento(
        participants,
        $("#threat-level").value,
        { quantidadeInimigos: activeHostiles + additionalHostiles }
      );
      card.innerHTML = `<b>${escapeHtml(result.categoria.toUpperCase())} // VD ${result.VD_Sugerido} POR AMEAÇA</b><div class="balance-stats">PV ${result.PV} · DEF ${result.Defesa} · ATAQUE +${result.Bonus_Ataque}<br>DANO/TURNO ${result.Dano_Medio_Por_Turno} · DT ${result.DT_Habilidades}<br>RD ${result.RD_Sugerida} · RESIST. SUGERIDA ${result.Resistencia_Dano_Sugerida_Percentual}% · AÇÕES EXTRAS ${result.Acoes_Extras}</div><small>${result.quantidadeAliados} aliados // ${activeHostiles} ameaças ativas + ${additionalHostiles} adicionais // NEX médio ${result.NEX_Medio} // ${escapeHtml(result.observacao)}</small>`;
    } catch (error) {
      card.textContent = error.message;
    }
  }

  function calculateCreatureBalance() {
    const card = $("#creature-balance-result");
    const id = $("#balance-target").value;
    const participants = sessionManager.getParticipantes();
    const target = participants.find(person => person.id === id && person.ativo && person.lado === "ameaca");
    if (!target) {
      pendingCreatureBalance = null;
      $("#creature-balance-apply").classList.add("hidden");
      card.textContent = "Selecione uma ameaça ativa para balancear.";
      return;
    }
    try {
      const activeHostiles = participants.filter(person => person.ativo && person.lado === "ameaca").length;
      const additionalHostiles = Number($("#enemy-count").value);
      if (!Number.isInteger(additionalHostiles) || additionalHostiles < 0) {
        throw new TypeError("A quantidade adicional de ameaças precisa ser um inteiro não negativo.");
      }
      const result = window.CRISTactics.calcularBalanceamento(participants, $("#threat-level").value, {
        quantidadeInimigos: activeHostiles + additionalHostiles
      });
      pendingCreatureBalance = { id: target.id, result };
      card.innerHTML = `<b>${escapeHtml(target.nome)} // SUGESTÃO ${escapeHtml(result.categoria.toUpperCase())}</b><div class="balance-stats">VD ${result.VD_Sugerido} · PV ${result.PV} · DEF ${result.Defesa} · RD ${result.RD_Sugerida}<br>ATAQUE +${result.Bonus_Ataque} · DANO MÉDIO ${result.Dano_Medio_Por_Turno} · DT ${result.DT_Habilidades}<br>AÇÕES EXTRAS ${result.Acoes_Extras} · ${result.quantidadeInimigos} ameaças consideradas</div><small>Ajuste heurístico baseado em ${result.quantidadeAliados} aliados, NEX médio ${result.NEX_Medio}. A ficha só muda após confirmação.</small>`;
      $("#creature-balance-apply").classList.remove("hidden");
    } catch (error) {
      pendingCreatureBalance = null;
      $("#creature-balance-apply").classList.add("hidden");
      card.textContent = error.message;
    }
  }

  function invalidateCreatureBalance() {
    if (!pendingCreatureBalance) return;
    pendingCreatureBalance = null;
    $("#creature-balance-apply").classList.add("hidden");
    $("#creature-balance-result").textContent = "Parâmetros alterados. Calcule novamente para gerar uma sugestão atual.";
  }

  function applyCreatureBalance() {
    if (!pendingCreatureBalance) return;
    const { id, result } = pendingCreatureBalance;
    const target = sessionManager.getParticipantes().find(person => person.id === id && person.ativo && person.lado === "ameaca");
    if (!target) {
      pendingCreatureBalance = null;
      $("#creature-balance-apply").classList.add("hidden");
      $("#creature-balance-result").textContent = "A ameaça deixou de estar ativa. Calcule novamente antes de aplicar.";
      return;
    }
    try {
      sessionManager.atualizar(id, {
        vd: result.VD_Sugerido,
        pvMax: result.PV,
        pvAtual: Math.min(target.pvAtual, result.PV),
        defesa: result.Defesa,
        rd: result.RD_Sugerida,
        bonusAtaqueSugerido: result.Bonus_Ataque,
        danoMedioSugerido: result.Dano_Medio_Por_Turno,
        dtHabilidadesSugerida: result.DT_Habilidades
      });
      $("#creature-balance-result").innerHTML = `<b>FICHA ATUALIZADA // ${escapeHtml(target.nome)}</b><div class="balance-stats">VD ${result.VD_Sugerido} · PV ${Math.min(target.pvAtual, result.PV)}/${result.PV} · DEF ${result.Defesa} · RD ${result.RD_Sugerida}<br>ATAQUE +${result.Bonus_Ataque} · DANO MÉDIO ${result.Dano_Medio_Por_Turno} · DT ${result.DT_Habilidades}</div><small>PV atual foi preservado, limitado ao novo máximo. Abra FICHA COMPLETA para editar os valores.</small>`;
      pendingCreatureBalance = null;
      $("#creature-balance-apply").classList.add("hidden");
    } catch (error) {
      $("#creature-balance-result").textContent = `Não foi possível aplicar o balanceamento: ${error.message}`;
    }
  }

  function renderProtocolEditor() {
    $("#protocol-title").value = config.PROTOCOLO_ATIVO.titulo;
    $("#protocol-text").value = config.PROTOCOLO_ATIVO.texto;
  }

  function renderHandoutPanel() {
    const root = $("#handout-list");
    if (!root) return;
    const released = new Set(config.SESSION_STATE?.releasedHandouts || []);
    root.innerHTML = (config.HANDOUTS || []).map(handout => `
      <article class="handout-list-entry">
        <b>${escapeHtml(handout.titulo || "HANDOUT SEM TÍTULO")}</b>
        <small>${escapeHtml(String(handout.descricao || handout.texto || handout.midia || "SEM DESCRIÇÃO").slice(0, 120))}</small>
        <div>
          <button type="button" class="secondary-button" data-handout-present="${escapeHtml(handout.id)}">APRESENTAR PARA A MESA${released.has(handout.id) ? " // JÁ LIBERADO" : ""}</button>
          <button type="button" class="handout-delete" data-handout-delete="${escapeHtml(handout.id)}">REMOVER</button>
        </div>
      </article>`).join("") || '<p class="handout-empty">NENHUM HANDOUT CADASTRADO.</p>';
  }

  function safeHandoutMediaSource(value) {
    const source = String(value || "").trim();
    if (!source) return "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
      const url = new URL(source);
      if (!["http:", "https:"].includes(url.protocol)) throw new TypeError("O arquivo do handout precisa usar HTTP ou HTTPS.");
    } else if (source.startsWith("//")) {
      throw new TypeError("Use uma URL HTTPS completa para o arquivo do handout.");
    }
    return source;
  }

  function renderBroadcastHandout(handout) {
    const dialog = $("#handout-dialog");
    if (!dialog || !handout) return;
    $("#handout-display-title").textContent = handout.titulo || "HANDOUT";
    $("#handout-display-description").textContent = handout.descricao || "";
    const mediaRoot = $("#handout-display-media");
    const source = safeHandoutMediaSource(handout.midia);
    if (!source) mediaRoot.innerHTML = "";
    else {
      const src = escapeHtml(mediaUrl(source));
      const pathname = new URL(source, window.location.href).pathname;
      if (/\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(pathname)) {
        mediaRoot.innerHTML = `<img src="${src}" alt="${escapeHtml(handout.titulo || "Handout")}">`;
      } else if (/\.(?:mp3|wav|ogg|m4a|aac|opus)$/i.test(pathname)) {
        mediaRoot.innerHTML = `<audio controls preload="metadata" src="${src}">Seu navegador não consegue reproduzir este áudio.</audio>`;
      } else if (/\.(?:mp4|webm|mov)$/i.test(pathname)) {
        mediaRoot.innerHTML = `<video controls playsinline preload="metadata" src="${src}">Seu navegador não consegue reproduzir este vídeo.</video>`;
      } else if (/\.pdf$/i.test(pathname)) {
        mediaRoot.innerHTML = `<iframe title="${escapeHtml(handout.titulo || "Documento")}" sandbox="" src="${src}"></iframe>`;
      } else {
        mediaRoot.innerHTML = `<a href="${src}" target="_blank" rel="noopener noreferrer">ABRIR ARQUIVO DO HANDOUT ↗</a>`;
      }
    }
    const textRoot = $("#handout-display-text");
    textRoot.textContent = handout.texto || "";
    textRoot.classList.toggle("code", handout.formato === "codigo");
    handoutZoom = 1;
    updateHandoutZoom();
    if (!dialog.open) dialog.showModal();
  }

  function updateHandoutZoom() {
    const image = $("#handout-display-media img");
    if (image) image.style.transform = `scale(${handoutZoom})`;
    $("#handout-zoom-reset").textContent = `${Math.round(handoutZoom * 100)}%`;
  }

  async function showBroadcastHandout(handoutId) {
    if (typeof handoutId !== "string" || !handoutId) return;
    const response = await fetch(`${campaignSync.base}/api/handout/active?id=${encodeURIComponent(handoutId)}`, {
      headers: { Accept: "application/json" },
      credentials: "omit"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.handout) {
      throw new Error(result.error || `O Worker respondeu com HTTP ${response.status}.`);
    }
    renderBroadcastHandout(result.handout);
  }

  async function presentHandout(handoutId) {
    const message = $("#handout-message");
    if (!session.master || !session.dev) throw new Error("Entre no modo DEV como Mestre para transmitir handouts.");
    if (campaignSync.socket?.readyState !== 1) throw new Error("A sincronização ao vivo não está conectada.");
    const handout = config.HANDOUTS.find(item => item.id === handoutId);
    if (!handout) throw new Error("Handout não encontrado.");
    config.SESSION_STATE = {
      ...(config.SESSION_STATE || {}),
      releasedHandouts: [...new Set([...(config.SESSION_STATE?.releasedHandouts || []), handoutId])]
    };
    clearTimeout(campaignSync.autoPublishTimer);
    await publishCampaign();
    campaignSync.socket.send(JSON.stringify({ type: "handout-present", handoutId }));
    presentedHandoutId = handoutId;
    renderHandoutPanel();
    message.textContent = `HANDOUT "${handout.titulo}" ENVIADO PARA A MESA.`;
  }

  async function closeHandoutForAll() {
    if (!session.master || !session.dev) throw new Error("Entre no modo DEV como Mestre para recolher handouts.");
    if (campaignSync.socket?.readyState !== 1) throw new Error("A sincronização ao vivo não está conectada.");
    campaignSync.socket.send(JSON.stringify({ type: "handout-close" }));
    presentedHandoutId = null;
    $("#handout-message").textContent = "HANDOUT FECHADO PARA TODOS OS JOGADORES CONECTADOS.";
  }

  function collectSessionTokenPositions(campaign) {
    const positions = {};
    campaign.PAGINAS.filter(page => page.tipo === "mapa_3d").forEach(page => {
      const pagePositions = {};
      try {
        const stored = JSON.parse(localStorage.getItem(`cris-map-positions-${page.id}`) || "{}");
        if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
          throw new TypeError(`Posições salvas inválidas para o mapa "${page.titulo}".`);
        }
        Object.entries(stored).forEach(([participantId, position]) => {
          if (position && Number.isFinite(position.x) && Number.isFinite(position.z)) {
            pagePositions[participantId] = { x: position.x, z: position.z };
          }
        });
      } catch (error) {
        throw new Error(`Não foi possível exportar posições do mapa "${page.titulo}": ${error.message}`);
      }
      (page.tokens || []).forEach(token => {
        if (typeof token.participanteId !== "string") return;
        if (!pagePositions[token.participanteId] && Number.isFinite(Number(token.x)) && Number.isFinite(Number(token.z))) {
          pagePositions[token.participanteId] = { x: Number(token.x), z: Number(token.z) };
        }
        const current = pagePositions[token.participanteId];
        if (current) { token.x = current.x; token.z = current.z; }
      });
      positions[page.id] = pagePositions;
    });
    return positions;
  }

  function exportSessionSave() {
    if (!session.master || !session.dev) throw new Error("Entre no modo DEV como Mestre para exportar a sessão.");
    const campaign = JSON.parse(JSON.stringify(config));
    campaign.AGENTES = agents.map(agent => ({ ...agent }));
    campaign.PARTICIPANTES_SESSAO = sessionManager.getParticipantes();
    delete campaign.SENHA_MESTRE;
    delete campaign.CRIS_PUBLIC_API_KEY;
    const tokenPositions = collectSessionTokenPositions(campaign);
    campaign.SESSION_STATE = {
      ...(campaign.SESSION_STATE || {}),
      revealedContent: [...revealedContent],
      unlockedPages: [...session.unlocked],
      releasedHandouts: Array.isArray(campaign.SESSION_STATE?.releasedHandouts)
        ? [...campaign.SESSION_STATE.releasedHandouts]
        : []
    };
    const save = {
      format: "sior-session-save",
      version: 1,
      exportedAt: new Date().toISOString(),
      campaign,
      agents: campaign.AGENTES,
      participants: campaign.PARTICIPANTES_SESSAO,
      tokenPositions,
      raidPlan,
      npcResponseHistory
    };
    const json = JSON.stringify(save, null, 2);
    const bytes = new TextEncoder().encode(json).byteLength;
    if (bytes > 4 * 1024 * 1024) throw new Error("O save excede 4 MiB. Remova mídias incorporadas grandes e use URLs.");
    const date = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `sessao-ordem-${date}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("#session-save-message").textContent = "SAVE EXPORTADO COM AGENTES, CENA E PROGRESSO DA INVESTIGAÇÃO.";
  }

  function validateSessionSave(save) {
    if (!save || save.format !== "sior-session-save" || save.version !== 1 ||
        !save.campaign || !Array.isArray(save.campaign.PAGINAS) ||
        !Array.isArray(save.campaign.AGENTES) ||
        !Array.isArray(save.campaign.USUARIOS_PERMITIDOS) ||
        !save.campaign.USUARIOS_PERMITIDOS.includes("Mestre")) {
      throw new TypeError("Arquivo de save inválido ou incompatível com esta versão.");
    }
    if (!Array.isArray(save.agents) || !Array.isArray(save.participants) ||
        !save.tokenPositions || typeof save.tokenPositions !== "object" || Array.isArray(save.tokenPositions)) {
      throw new TypeError("O save não contém todos os dados de sessão necessários.");
    }
    if (!save.raidPlan || typeof save.raidPlan !== "object" || Array.isArray(save.raidPlan) ||
        !Array.isArray(save.raidPlan.npcs) || !Array.isArray(save.npcResponseHistory)) {
      throw new TypeError("O save não contém o estado tático completo.");
    }
    if (save.campaign.SESSION_STATE != null &&
        (typeof save.campaign.SESSION_STATE !== "object" || Array.isArray(save.campaign.SESSION_STATE))) {
      throw new TypeError("O estado de progresso do save é inválido.");
    }
    if (save.campaign.HANDOUTS != null && !Array.isArray(save.campaign.HANDOUTS)) {
      throw new TypeError("A biblioteca de handouts do save é inválida.");
    }
    save.campaign.PAGINAS.forEach(page => {
      if (!page || typeof page !== "object" || typeof page.id !== "string" ||
          !page.id || typeof page.tipo !== "string") {
        throw new TypeError("O save contém uma página de campanha inválida.");
      }
      if (page.tipo === "mapa_3d" && page.tokens != null && !Array.isArray(page.tokens)) {
        throw new TypeError(`Os tokens do mapa "${page.titulo || page.id}" são inválidos.`);
      }
    });
    (save.campaign.HANDOUTS || []).forEach(handout => {
      if (!handout || typeof handout.id !== "string" || !handout.id || typeof handout.titulo !== "string") {
        throw new TypeError("O save contém um handout inválido.");
      }
    });
    ["revealedContent", "unlockedPages", "releasedHandouts"].forEach(key => {
      const values = save.campaign.SESSION_STATE?.[key];
      if (values != null && (!Array.isArray(values) || values.some(value => typeof value !== "string"))) {
        throw new TypeError(`A lista "${key}" do save é inválida.`);
      }
    });
    if (!window.CRISTactics.RAID_LEVELS[save.raidPlan.dificuldade]) {
      throw new TypeError("A dificuldade do plano tático do save é inválida.");
    }
    save.agents.forEach(agent => {
      if (!agent || typeof agent.id !== "string" || !agent.id || typeof agent.nome !== "string") {
        throw new TypeError("O save contém um agente inválido.");
      }
    });
    save.participants.forEach(participant => {
      if (!participant || typeof participant.id !== "string" || !participant.id || typeof participant.nome !== "string") {
        throw new TypeError("O save contém um participante inválido.");
      }
    });
    save.raidPlan.npcs.forEach(npc => {
      if (!npc || typeof npc.id !== "string" || typeof npc.nome !== "string" ||
          !Number.isInteger(Number(npc.nex)) || Number(npc.nex) < 0 || Number(npc.nex) > 100) {
        throw new TypeError("O save contém um integrante inválido no plano tático.");
      }
    });
    if (save.npcResponseHistory.some(item => !item || typeof item.npc !== "string" ||
        typeof item.situacao !== "string" || typeof item.resultado !== "string" || typeof item.horario !== "string")) {
      throw new TypeError("O save contém um histórico tático inválido.");
    }
  }

  async function importSessionSave(file) {
    const message = $("#session-save-message");
    if (!session.master || !session.dev) throw new Error("Entre no modo DEV como Mestre para importar uma sessão.");
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) throw new Error("O arquivo excede o limite de 4 MiB.");
    let save;
    try { save = JSON.parse(await file.text()); }
    catch (error) { throw new Error(`Não foi possível ler o JSON do save: ${error.message}`); }
    validateSessionSave(save);
    if (!window.confirm("Importar esta sessão substituirá os dados atuais de campanha, agentes, participantes e progresso. Continuar?")) return;

    const campaign = JSON.parse(JSON.stringify(save.campaign));
    campaign.AGENTES = JSON.parse(JSON.stringify(save.agents));
    campaign.PARTICIPANTES_SESSAO = JSON.parse(JSON.stringify(save.participants));
    if (config.CRIS_API_PROXY_URL) campaign.CRIS_API_PROXY_URL = config.CRIS_API_PROXY_URL;
    else delete campaign.CRIS_API_PROXY_URL;
    if (config.CRIS_PUBLIC_API_KEY) campaign.CRIS_PUBLIC_API_KEY = config.CRIS_PUBLIC_API_KEY;
    campaign.HANDOUTS = Array.isArray(campaign.HANDOUTS) ? campaign.HANDOUTS : [];
    const positionsToStore = [];
    campaign.PAGINAS.filter(page => page.tipo === "mapa_3d").forEach(page => {
      const savedPositions = save.tokenPositions[page.id] || {};
      if (!savedPositions || typeof savedPositions !== "object" || Array.isArray(savedPositions)) {
        throw new TypeError(`Posições inválidas no mapa "${page.titulo}".`);
      }
      if (page.tokens != null && !Array.isArray(page.tokens)) {
        throw new TypeError(`Tokens inválidos no mapa "${page.titulo}".`);
      }
      page.tokens ||= [];
      Object.entries(savedPositions).forEach(([participantId, position]) => {
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.z)) {
          throw new TypeError(`Posição inválida para o participante "${participantId}".`);
        }
        let token = page.tokens.find(item => item.participanteId === participantId);
        if (!token) {
          token = { participanteId, cor: "#79b58a", luzRaio: 0 };
          page.tokens.push(token);
        }
        token.x = position.x;
        token.z = position.z;
      });
      positionsToStore.push([`cris-map-positions-${page.id}`, JSON.stringify(savedPositions)]);
    });
    campaign.SESSION_STATE = {
      ...(campaign.SESSION_STATE || {}),
      revealedContent: Array.isArray(campaign.SESSION_STATE?.revealedContent) ? campaign.SESSION_STATE.revealedContent : [],
      unlockedPages: Array.isArray(campaign.SESSION_STATE?.unlockedPages) ? campaign.SESSION_STATE.unlockedPages : [],
      releasedHandouts: Array.isArray(campaign.SESSION_STATE?.releasedHandouts) ? campaign.SESSION_STATE.releasedHandouts : []
    };
    applyPublishedCampaign(campaign);
    positionsToStore.forEach(([key, value]) => localStorage.setItem(key, value));
    localStorage.setItem(revealStorageKey, JSON.stringify(campaign.SESSION_STATE.revealedContent));
    localStorage.setItem(storageKeys.status, JSON.stringify(Object.fromEntries(save.agents.map(agent => [agent.id, agent]))));
    localStorage.setItem(raidStorageKey, JSON.stringify(save.raidPlan));
    localStorage.setItem(npcHistoryStorageKey, JSON.stringify(save.npcResponseHistory));
    raidPlan = loadRaidPlan();
    npcResponseHistory = loadNpcResponseHistory();
    saveInvestigationProgress();
    renderNavigation();
    renderTacticalPanel();
    renderClueOrganizer();
    renderHandoutPanel();
    if (session.pageId) openPage(session.pageId);
    message.textContent = "SESSÃO RESTAURADA. PUBLICANDO PARA OS JOGADORES...";
    if (campaignSync.base && campaignSync.token) {
      await publishCampaign();
      message.textContent = "SESSÃO RESTAURADA E SINCRONIZADA COM OS JOGADORES.";
    } else {
      message.textContent = "SESSÃO RESTAURADA NESTE NAVEGADOR. CONFIGURE E AUTENTIQUE O WORKER PARA SINCRONIZAR.";
    }
  }

  function renderClueOrganizer() {
    const root = $("#clue-organizer");
    if (!root) return;
    syncSessionRecordsFromPages();
    clueRegistry.clear();
    const entries = [];
    const addEntry = (page, kind, itemId, title, source, getHidden, setHidden) => {
      const key = `${page.id}::${kind}::${itemId}`;
      const hidden = getHidden();
      clueRegistry.set(key, { page, source, itemId, kind, getHidden, setHidden });
      entries.push({
        key, page, kind, itemId, title: title || "PISTA SEM TÍTULO",
        sessao: String(source.sessao || "").trim(), hidden
      });
    };
    pages.forEach(page => {
      addEntry(page, "PÁGINA", page.id, page.titulo, page, () => Boolean(page.oculto), value => { page.oculto = value; });
      if (page.conteudo) {
        addEntry(page, "TEXTO", "conteudo", page.titulo, page,
          () => Boolean(page.conteudoOculto), value => { page.conteudoOculto = value; });
      }
      const collections = [
        ["INFORMAÇÃO", page.informacoes, (item, index) => item.id || `informacao-${index + 1}`, item => item.titulo],
        ["BLOCO", page.blocos, (item, index) => item.id || `bloco-${index + 1}`, item => item.titulo || item.rotulo],
        ["HOTSPOT", page.hotspots, (item, index) => item.id || `hotspot-${index + 1}`, (item, index) => item.titulo || `PONTO ${index + 1}`],
        ["PONTO", page.pontosInterativos, (item, index) => item.id || `ponto-${index + 1}`, (item, index) => item.titulo || `PONTO ${index + 1}`],
        ["TOKEN", page.tokens, (item, index) => item.id || `token-${item.participanteId || index + 1}`, item => item.nome || item.participanteId],
        ["ILUMINAÇÃO", page.iluminacoes, (item, index) => item.id || `luz-${index + 1}`, (item, index) => item.nome || `LUZ ${index + 1}`],
        ["OBJETO FÍSICO", page.elementos, (item, index) => item.id || `elemento-${index + 1}`, item => item.rotulo || item.id],
        ["ZONA", page.zonas, (item, index) => item.id || `zona-${index + 1}`, item => item.rotulo || item.id]
      ];
      collections.forEach(([kind, collection, getId, getTitle]) => {
        (collection || []).forEach((item, index) => {
          addEntry(page, kind, getId(item, index), getTitle(item, index), item,
            () => Boolean(item.oculto), value => { item.oculto = value; });
        });
      });
    });
    entries.sort((a, b) => (a.sessao || "SEM SESSÃO").localeCompare(b.sessao || "SEM SESSÃO", "pt-BR") ||
      a.page.titulo.localeCompare(b.page.titulo, "pt-BR") || a.title.localeCompare(b.title, "pt-BR"));
    const sessions = [...new Set([
      ...config.SESSOES.map(item => item.nome),
      ...entries.map(entry => entry.sessao).filter(Boolean)
    ])].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const groups = new Map();
    entries.forEach(entry => {
      const name = entry.sessao || "SEM SESSÃO";
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(entry);
    });
    sessions.forEach(name => { if (!groups.has(name)) groups.set(name, []); });
    root.innerHTML = `<datalist id="clue-session-options">${sessions.map(name => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>${[...groups].map(([name, group]) => {
      const sessionRecord = config.SESSOES.find(item => item.nome === name);
      const sessionControl = sessionRecord
        ? `<button type="button" class="clue-session-toggle" data-session-toggle="${escapeHtml(name)}">${sessionRecord.oculto ? "[ REEXIBIR SESSÃO ]" : "[ OCULTAR SESSÃO ]"}</button>`
        : "";
      return `<section class="clue-session-group"><header><h4>${escapeHtml(name)}</h4>${sessionControl}</header>${group.map(entry => {
        const editControl = entry.kind === "PÁGINA"
          ? `<button type="button" class="clue-edit-button" data-clue-edit="${escapeHtml(entry.key)}">EDITAR PISTA</button>`
          : entry.kind === "HOTSPOT"
            ? `<button type="button" class="clue-edit-button" data-clue-edit="${escapeHtml(entry.key)}">EDITAR PONTO</button>`
            : entry.kind === "PONTO"
              ? `<button type="button" class="clue-edit-button" data-clue-edit="${escapeHtml(entry.key)}">EDITAR PONTO DE CLIQUE</button>`
            : entry.kind === "BLOCO" && entry.source?.tipo === "log"
              ? `<button type="button" class="clue-edit-button" data-clue-edit="${escapeHtml(entry.key)}">EDITAR ÁUDIO</button>`
              : "";
        const deleteControl = entry.kind === "PÁGINA"
          ? `<button type="button" class="clue-delete-button" data-clue-delete="${escapeHtml(entry.key)}">EXCLUIR PISTA</button>`
          : "";
        return `<div class="clue-entry" data-clue-entry="${escapeHtml(entry.key)}"><div class="clue-entry-title"><b>${escapeHtml(entry.title)}</b><small>${escapeHtml(entry.page.titulo)} // ${escapeHtml(entry.kind)}</small>${editControl}${deleteControl}</div><label>SESSÃO<input data-clue-session="${escapeHtml(entry.key)}" list="clue-session-options" value="${escapeHtml(entry.sessao)}" placeholder="Ex.: Sessão 01"></label><label class="inline-check clue-visibility"><input type="checkbox" data-clue-hidden="${escapeHtml(entry.key)}" ${entry.hidden ? "checked" : ""}> OCULTAR DOS JOGADORES</label></div>`;
      }).join("")}</section>`;
    }).join("")}`;
  }

  function confirmClueDelete(page) {
    pendingClueDelete = page;
    $("#clue-delete-message").textContent = `Excluir "${page.titulo}" e todos os pontos associados? Essa alteração será sincronizada com os jogadores.`;
    $("#clue-delete-dialog").showModal();
    $("#clue-delete-confirm").focus();
  }

  function deleteClue(event) {
    event.preventDefault();
    const page = pendingClueDelete;
    pendingClueDelete = null;
    if (!page || !pages.includes(page)) {
      $("#clue-delete-dialog").close();
      return;
    }

    const removedIds = new Set([page.id, ...pages
      .filter(candidate => candidate.origemDedicada?.paginaId === page.id)
      .map(candidate => candidate.id)]);
    if (!pages.some(candidate => !removedIds.has(candidate.id))) {
      $("#clue-delete-dialog").close();
      showNotice("PISTA PRESERVADA", "O terminal precisa manter pelo menos uma pista para continuar funcionando.");
      return;
    }
    for (let index = pages.length - 1; index >= 0; index -= 1) {
      if (removedIds.has(pages[index].id)) pages.splice(index, 1);
    }
    ensureTerminalPage();
    const fallback = pages.find(candidate => candidate.id === config.PAGINA_PADRAO) || pages[0];
    if (removedIds.has(config.PAGINA_PADRAO)) config.PAGINA_PADRAO = fallback?.id || "";
    $("#clue-delete-dialog").close();

    if (removedIds.has(session.pageId)) {
      session.pageId = null;
      session.previousPageId = null;
      if (fallback) openPage(fallback.id);
      else {
        document.body.classList.remove("dedicated-focus", "tactical-focus", "model-focus");
        $("#crumb").textContent = "NENHUMA PISTA";
        $("#page-content").innerHTML = "";
        renderNavigation();
      }
    } else {
      renderNavigation();
    }
    renderClueOrganizer();
    beep(320);
  }

  function addClueSession() {
    const name = window.prompt("NOME DA NOVA SESSÃO");
    if (name === null) return;
    const normalized = name.trim();
    if (!normalized) throw new TypeError("Informe um nome para a sessão.");
    if (config.SESSOES.some(item => item.nome.toLocaleLowerCase("pt-BR") === normalized.toLocaleLowerCase("pt-BR"))) {
      throw new TypeError("Já existe uma sessão com esse nome.");
    }
    const record = ensureSessionRecord(normalized);
    renderClueOrganizer();
    renderNavigation();
    return record;
  }

  function openClueEditor(page = null) {
    pendingClueEdit = page;
    $("#clue-create-form").reset();
    $("#clue-create-heading").textContent = page ? "EDITAR PISTA" : "ADICIONAR PISTA";
    $("#clue-create-save").textContent = page ? "[ SALVAR ALTERAÇÕES ]" : "[ SALVAR PISTA ]";
    $("#clue-create-type").disabled = Boolean(page);
    const options = [...new Set(config.SESSOES.map(item => item.nome))];
    if (page?.sessao && !options.includes(page.sessao)) options.push(page.sessao);
    $("#clue-create-session").innerHTML = `<option value="">SEM SESSÃO</option>${options.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`;
    const destinations = pages.filter(item => item.id !== page?.id);
    const destinationOptions = `<option value="">SELECIONE UMA PISTA</option>${destinations.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.titulo)} // ${escapeHtml(item.tipo)}</option>`).join("")}`;
    $("#clue-phone-page").innerHTML = destinationOptions;
    $("#clue-site-success-page").innerHTML = `<option value="">NENHUMA // NÃO NAVEGAR</option>${destinations.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.titulo)} // ${escapeHtml(item.tipo)}</option>`).join("")}`;
    $("#clue-create-title").value = page?.titulo || "";
    $("#clue-create-session").value = page?.sessao || "";
    $("#clue-create-hidden").checked = Boolean(page?.oculto);
    const type = page ? ({
      mapa_interativo: "imagem",
      imagem_clicavel: "imagem",
      site_investigativo: "site",
      telefone_interativo: "telefone",
      modelo3d: "modelo3d",
      mapa_3d: "mapa3d",
      fisica_interativa: "fisica"
    }[page.tipo] || page.tipo) : "texto";
    $("#clue-create-type").value = type;
    $("#clue-create-content").value = page?.conteudo || "";
    $("#clue-image-front").value = page ? (page.imagemFrente ?? page.imagem ?? page.src ?? "") : "";
    $("#clue-image-front-text").value = page?.transcricaoFrente ?? page?.transcricao ?? "";
    $("#clue-image-back").value = page?.imagemVerso || "";
    $("#clue-image-back-text").value = page?.transcricaoVerso || "";
    const audioBlock = page?.blocos?.find(block => block.tipo === "log");
    $("#clue-audio-source").value = audioBlock?.src || "";
    $("#clue-audio-duration").value = audioBlock?.duracao || "";
    $("#clue-audio-transcript").value = audioBlock?.texto || "";
    $("#clue-site-code").value = page?.codigoSite || "";
    $("#clue-site-success-page").value = page?.paginaAoResolver || "";
    $("#clue-phone-number").value = page?.numeroCorreto || "";
    $("#clue-phone-action").value = page?.acaoAoAcertar?.tipo || "mensagem";
    $("#clue-phone-message").value = page?.acaoAoAcertar?.texto || "";
    $("#clue-phone-audio").value = page?.acaoAoAcertar?.audio || "";
    if (page?.acaoAoAcertar?.pagina) $("#clue-phone-page").value = page.acaoAoAcertar.pagina;
    $("#clue-model-source").value = page?.modelo || page?.src || "";
    $("#clue-model-mobile").value = page?.modeloMobile || "";
    $("#clue-map-width").value = page?.grade?.largura || 14;
    $("#clue-map-depth").value = page?.grade?.profundidade || 10;
    $("#clue-create-message").textContent = "";
    syncClueCreateFields();
    $("#clue-create-dialog").showModal();
  }

  function syncClueCreateFields() {
    const type = $("#clue-create-type").value;
    $("#clue-fields-text").classList.toggle("hidden", !["texto", "relatorio"].includes(type));
    $("#clue-fields-image").classList.toggle("hidden", type !== "imagem");
    $("#clue-fields-audio").classList.toggle("hidden", type !== "audio");
    $("#clue-fields-site").classList.toggle("hidden", type !== "site");
    $("#clue-fields-phone").classList.toggle("hidden", type !== "telefone");
    $("#clue-fields-model").classList.toggle("hidden", type !== "modelo3d");
    $("#clue-fields-map3d").classList.toggle("hidden", type !== "mapa3d");
    $("#clue-fields-physics").classList.toggle("hidden", type !== "fisica");
  }

  function saveClue(event) {
    event.preventDefault();
    const type = $("#clue-create-type").value;
    const title = $("#clue-create-title").value.trim();
    const sessionName = $("#clue-create-session").value.trim();
    const hidden = $("#clue-create-hidden").checked;
    const message = $("#clue-create-message");
    if (!title) {
      message.textContent = "INFORME UM TÍTULO PARA A PISTA.";
      return;
    }
    const page = pendingClueEdit;
    const id = page?.id || `pista-${slugify(title) || "nova"}-${Date.now().toString(36)}`;
    const data = {
      id,
      titulo: title,
      subtitulo: page?.subtitulo || "ARQUIVO INDIVIDUAL // INVESTIGAÇÃO",
      sessao: sessionName,
      oculto: hidden,
      bloqueio: page?.bloqueio || null
    };
    if (type === "texto" || type === "relatorio") {
      data.tipo = type;
      data.conteudo = $("#clue-create-content").value;
    } else if (type === "imagem") {
      data.tipo = "mapa_interativo";
      data.imagemFrente = $("#clue-image-front").value.trim();
      data.altFrente = title;
      data.transcricaoFrente = $("#clue-image-front-text").value;
      data.imagemVerso = $("#clue-image-back").value.trim();
      data.altVerso = `${title} // VERSO`;
      data.transcricaoVerso = $("#clue-image-back-text").value;
      data.hotspots = page?.hotspots || [];
    } else if (type === "audio") {
      const source = $("#clue-audio-source").value.trim();
      if (!source || !isValidAudioSource(source)) {
        message.textContent = "INFORME UMA URL HTTPS OU CAMINHO RELATIVO DE ÁUDIO VÁLIDO.";
        return;
      }
      data.tipo = "texto";
      data.conteudo = "";
      data.blocos = [{ id: `${id}-audio`, tipo: "log", titulo: title, src: source, duracao: $("#clue-audio-duration").value.trim(), texto: $("#clue-audio-transcript").value, sessao: sessionName, oculto: hidden }];
    } else if (type === "site") {
      data.tipo = "site_investigativo";
      data.codigoSite = $("#clue-site-code").value || "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><body><h1>ARQUIVO EM BRANCO</h1></body></html>";
      data.paginaAoResolver = $("#clue-site-success-page").value || null;
    } else if (type === "telefone") {
      const number = $("#clue-phone-number").value.replace(/\D/g, "");
      const actionType = $("#clue-phone-action").value;
      if (!/^\d{1,20}$/.test(number)) {
        message.textContent = "O NÚMERO PRECISA TER DE 1 A 20 DÍGITOS.";
        return;
      }
      if (actionType === "audio" && !isValidAudioSource($("#clue-phone-audio").value.trim())) {
        message.textContent = "INFORME UM ÁUDIO HTTPS OU CAMINHO RELATIVO VÁLIDO.";
        return;
      }
      if (actionType === "pagina" && !pages.some(item => item.id === $("#clue-phone-page").value && item.id !== page?.id)) {
        message.textContent = "SELECIONE OUTRA PISTA COMO DESTINO.";
        return;
      }
      data.tipo = "telefone_interativo";
      data.numeroCorreto = number;
      data.acaoAoAcertar = actionType === "pagina"
        ? { tipo: "pagina", pagina: $("#clue-phone-page").value }
        : { tipo: actionType, texto: $("#clue-phone-message").value, audio: $("#clue-phone-audio").value.trim() };
    } else if (type === "modelo3d") {
      const source = $("#clue-model-source").value.trim();
      if (!source) {
        message.textContent = "INFORME O CAMINHO OU A URL DO MODELO 3D.";
        return;
      }
      data.tipo = "modelo3d";
      data.modelo = source;
      data.modeloMobile = $("#clue-model-mobile").value.trim();
      data.hotspots = page?.hotspots || [];
    } else if (type === "mapa3d") {
      data.tipo = "mapa_3d";
      data.grade = { largura: Number($("#clue-map-width").value) || 14, profundidade: Number($("#clue-map-depth").value) || 10, tamanho: 1 };
      data.tokens = page?.tokens || [];
      data.iluminacoes = page?.iluminacoes || [];
    } else {
      data.tipo = "fisica_interativa";
      data.largura = page?.largura || 820;
      data.altura = page?.altura || 470;
      data.elementos = page?.elementos || [];
      data.zonas = page?.zonas || [];
    }
    if (page) Object.assign(page, data);
    else pages.push(data);
    ensureSessionRecord(sessionName);
    syncSessionRecordsFromPages();
    $("#clue-create-dialog").close();
    pendingClueEdit = null;
    renderNavigation();
    renderClueOrganizer();
    openPage(id);
    if (!["mapa_3d", "modelo3d"].includes(data.tipo)) {
      $("#status-user").textContent = `OPERADOR: ${String(session.user || "").toUpperCase()} // PISTA SALVA`;
    }
    beep(740);
  }

  function updateClueMetadata(event) {
    const target = event.target;
    const key = target.dataset.clueSession || target.dataset.clueHidden;
    if (!key) return;
    const entry = clueRegistry.get(key);
    if (!entry) return;
    if (target.hasAttribute("data-clue-session")) {
      entry.source.sessao = target.value.trim();
      if (entry.kind !== "PÁGINA") {
        const dedicated = pages.find(page => page.origemDedicada?.paginaId === entry.page.id && page.origemDedicada?.itemId === entry.itemId);
        if (dedicated) {
          dedicated.sessao = entry.source.sessao;
          dedicated.origemDedicada.sessao = entry.source.sessao;
        }
      }
    } else {
      entry.setHidden(target.checked);
      if (target.checked) {
        const hiddenKey = secretKey(entry.page.id, entry.itemId);
        revealedContent.delete(hiddenKey);
        localStorage.setItem(revealStorageKey, JSON.stringify([...revealedContent]));
      }
      if (entry.kind !== "PÁGINA") {
        const dedicated = pages.find(page => page.origemDedicada?.paginaId === entry.page.id && page.origemDedicada?.itemId === entry.itemId);
        if (dedicated) {
          dedicated.origemDedicada.oculto = target.checked;
          syncDedicatedPages(entry.page.id, entry.itemId);
        }
      }
    }
    renderClueOrganizer();
    renderNavigation();
    if (session.pageId === entry.page.id) openPage(entry.page.id);
  }

  function handleClueOrganizerClick(event) {
    if (!session.master || !session.dev) return;
    const addSessionButton = event.target.closest("[data-session-add]");
    if (addSessionButton) {
      try { addClueSession(); }
      catch (error) { showNotice("SESSÃO NÃO CRIADA", error.message); }
      return;
    }
    const addClueButton = event.target.closest("[data-clue-add]");
    if (addClueButton) {
      openClueEditor();
      return;
    }
    const sessionButton = event.target.closest("[data-session-toggle]");
    if (sessionButton) {
      const record = config.SESSOES.find(item => item.nome === sessionButton.dataset.sessionToggle);
      if (!record) return;
      record.oculto = !record.oculto;
      renderClueOrganizer();
      renderNavigation();
      return;
    }
    const deleteButton = event.target.closest("[data-clue-delete]");
    if (deleteButton) {
      const entry = clueRegistry.get(deleteButton.dataset.clueDelete);
      if (entry?.kind === "PÁGINA") confirmClueDelete(entry.page);
      return;
    }
    const editButton = event.target.closest("[data-clue-edit]");
    if (!editButton) return;
    const entry = clueRegistry.get(editButton.dataset.clueEdit);
    if (!entry) return;
    if (entry.kind === "PÁGINA") openClueEditor(entry.page);
    else if (entry.kind === "HOTSPOT") {
      const index = entry.page.hotspots.indexOf(entry.source);
      if (index >= 0) {
        session.imageSide = entry.source.lado || "frente";
        openHotspotDialog({ x: Number(entry.source.x), y: Number(entry.source.y) }, entry.page, entry.source, index);
      }
    } else if (entry.kind === "PONTO") {
      const index = entry.page.pontosInterativos.indexOf(entry.source);
      if (index >= 0) openHotspotDialog(null, entry.page, entry.source, index, "pontosInterativos");
    } else if (entry.kind === "BLOCO" && entry.source?.tipo === "log") {
      const index = entry.page.blocos?.indexOf(entry.source) ?? -1;
      if (index >= 0) openAudioEditor(entry.page, entry.source, index);
    }
  }

  function calculateNpcDamage() {
    const card = $("#damage-result");
    const targetId = $("#damage-npc").value;
    const raw = Number($("#damage-raw").value);
    const type = $("#damage-type").value.trim();
    const element = $("#damage-element").value;
    const resistanceTest = $("#damage-resistance-test").checked;
    const target = sessionManager.getParticipantes().find(person => person.id === targetId && person.isNPC);
    if (!target || !Number.isFinite(raw) || raw < 0 || !type) {
      pendingDamage = null;
      $("#damage-apply").classList.add("hidden");
      card.textContent = "Selecione um NPC, informe dano bruto não negativo e tipo de dano.";
      return;
    }
    try {
      const result = window.CRISTactics.calcularDanoFinal(target, raw, type, element, resistanceTest);
      pendingDamage = { targetId, raw, type, element, resistanceTest };
      const format = value => Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
      const relation = result.interacaoElemental;
      const elementalLine = relation.relacao === "opressao"
        ? `OPRESSÃO ELEMENTAL // ${escapeHtml(relation.elementoAtaque)} > ${escapeHtml(relation.elementoAlvo)} · DANO ×2`
        : relation.relacao === "oprimido"
          ? `ATAQUE OPRIMIDO // ${escapeHtml(relation.elementoAtaque)} < ${escapeHtml(relation.elementoAlvo)} · SEM BÔNUS DE DANO`
          : element ? `SEM VANTAGEM ELEMENTAL // ${escapeHtml(relation.elementoAtaque)} vs ${escapeHtml(relation.elementoAlvo || "alvo sem elemento")}` : "SEM ELEMENTO DE ORIGEM";
      const multiplierLine = `${result.vulneravel ? " ×2 (VULNERABILIDADE)" : ""}${relation.multiplicaDano ? " ×2 (ELEMENTAL)" : ""}`;
      const resistanceLine = result.penalidadeResistenciaD20 ? `<br>TESTE DE RESISTÊNCIA DO ALVO ${result.penalidadeResistenciaD20}d20` : "";
      card.innerHTML = `<b>DANO FINAL // ${escapeHtml(result.alvo)}</b><div class="balance-stats">BRUTO ${format(result.danoBruto)} · RD ${format(result.rd)} · RESIST. ${format(result.resistenciaTipo)}<br>${result.imune ? "IMUNIDADE // DANO ZERADO" : `APÓS REDUÇÕES ${format(result.danoAposReducoes)}${multiplierLine}`}<br>${elementalLine}${resistanceLine}<br>DANO REAL ${format(result.danoFinal)} · PV ${format(result.pvAtual)} → ${format(result.pvDepois)}</div><small>${escapeHtml(result.regra)}</small>`;
      $("#damage-apply").classList.toggle("hidden", result.danoFinal <= 0 || result.pvAtual <= 0);
    } catch (error) {
      pendingDamage = null;
      $("#damage-apply").classList.add("hidden");
      card.textContent = error.message;
    }
  }

  function clearPendingDamage() {
    pendingDamage = null;
    $("#damage-apply").classList.add("hidden");
  }

  function applyNpcDamage() {
    const card = $("#damage-result");
    if (!pendingDamage) return;
    const target = sessionManager.getParticipantes().find(person => person.id === pendingDamage.targetId && person.isNPC);
    if (!target) {
      card.textContent = "O alvo não está mais ativo na sessão. Recalcule o dano.";
      pendingDamage = null;
      $("#damage-apply").classList.add("hidden");
      return;
    }
    try {
      const result = window.CRISTactics.calcularDanoFinal(target, pendingDamage.raw, pendingDamage.type, pendingDamage.element, pendingDamage.resistanceTest);
      sessionManager.atualizar(target.id, { pvAtual: result.pvDepois });
      card.innerHTML = `<b>DANO APLICADO // ${escapeHtml(result.alvo)}</b><div class="balance-stats">DANO REAL ${result.danoFinal} · PV ${result.pvAtual} → ${result.pvDepois}</div>`;
      pendingDamage = null;
      $("#damage-apply").classList.add("hidden");
    } catch (error) {
      card.textContent = `Não foi possível aplicar o dano: ${error.message}`;
    }
  }

  function renderTacticCard() {
    const card = $("#tactic-card");
    const participants = sessionManager.getParticipantes();
    const enemies = participants.filter(person => person.ativo && person.lado === "ameaca");
    const allies = participants.filter(person => person.ativo && person.lado === "grupo");
    const enemy = enemies.find(person => person.id === $("#tactical-enemy").value);
    if (!enemy) {
      card.textContent = "ADICIONE UMA AMEAÇA AO LADO INIMIGO PARA GERAR UMA SUGESTÃO.";
      return;
    }
    try {
      const suggestion = window.CRISTactics.gerarSugestaoTatica(enemy, enemies, allies, {
        situacao: $("#scene-context").value,
        objetivo: $("#scene-objective").value.trim(),
        objetivoNome: $("#scene-objective").value.trim() || undefined,
        luzApagada: $("#scene-dark").checked
      });
      card.innerHTML = `<div class="tactic-posture">${escapeHtml(suggestion.posturaAtual)}</div><div><span>ALVO RECOMENDADO</span><b>${escapeHtml(suggestion.alvoRecomendado)}</b></div><div><span>AÇÃO SUGERIDA</span><p>${escapeHtml(suggestion.acaoSugerida)}</p></div><small>${escapeHtml(suggestion.disparidadeNumerica)} // ${escapeHtml(suggestion.lembrete)}</small>`;
    } catch (error) {
      card.textContent = error.message;
    }
  }

  function parseCurrentMax(value) {
    const parts = String(value || "").split("/");
    const current = Number(parts[0]) || 0;
    const max = Number(parts[1]) || current;
    return { current, max };
  }

  function addParticipant(event) {
    event.preventDefault();
    const message = $("#participant-message");
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("nome") || "").trim();
    const type = String(data.get("tipoEntidade") || "jogador");
    const side = String(data.get("lado") || "grupo");
    const idBase = name.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "participante";
    const ids = new Set(sessionManager.getParticipantes().map(person => person.id));
    let id = idBase;
    for (let suffix = 2; ids.has(id); suffix += 1) id = `${idBase}-${suffix}`;
    const pv = parseCurrentMax($("#participant-pv").value);
    const pe = parseCurrentMax($("#participant-pe").value);
    const san = parseCurrentMax($("#participant-san").value);
    try {
      sessionManager.adicionar({
        id, nome: name, tipoEntidade: type, lado, isNPC: $("#participant-is-npc").checked || type !== "jogador",
        nex: Number($("#participant-nex").value), vd: Number($("#participant-vd").value),
        defesa: Number($("#participant-defense").value), iniciativa: Number(data.get("iniciativa")) || 0,
        pvAtual: pv.current, pvMax: pv.max, peAtual: pe.current, peMax: pe.max,
        sanAtual: san.current, sanMax: san.max, elemento: $("#participant-element").value.trim(),
        motivacao: $("#participant-motivation").value.trim(), temperamento: $("#participant-temperament").value.trim(),
        descricao: $("#participant-description").value.trim(),
        atributos: parseJsonValue($("#participant-attributes").value, "Atributos", {}),
        pericias: parseJsonValue($("#participant-skills").value, "Perícias", []),
        ataques: parseJsonValue($("#participant-attacks").value, "Ataques", []),
        habilidades: parseJsonValue($("#participant-abilities").value, "Habilidades", []),
        mochila: parseOfficialInventory($("#participant-inventory").value),
        rd: Number($("#participant-rd").value),
        resistencias: parseResistanceMap($("#participant-resistances").value),
        vulnerabilidades: parseDamageTypes($("#participant-vulnerabilities").value),
        imunidades: parseDamageTypes($("#participant-immunities").value)
      });
      form.reset();
      $("#participant-nex").value = "0";
      $("#participant-vd").value = "0";
      $("#participant-defense").value = "10";
      message.textContent = "PARTICIPANTE ADICIONADO À CENA.";
      $("#participant-dialog").close();
      beep(720);
    } catch (error) {
      message.textContent = error.message;
      beep(180, 0.12);
    }
  }

  function init() {
    syncSessionRecordsFromPages();
    $("#username").innerHTML = `<option value="">SELECIONE SEU IDENTIFICADOR</option>${config.USUARIOS_PERMITIDOS.map(user => `<option value="${escapeHtml(user)}">${escapeHtml(user)}</option>`).join("")}`;
    if (campaignSync.error) $("#login-message").textContent = campaignSync.error;
    $("#official-item-list").innerHTML = window.CRISItensOficiais.ITENS.map(item => `<option value="${escapeHtml(item.nome)}"></option>`).join("");
    renderTacticalPanel();
    renderRaidPanel();
    renderNpcResponseHistory();
    let participantSignature = JSON.stringify(sessionManager.getParticipantes().map(person => [person.id, person.lado, person.ativo]));
    sessionManager.subscribe(participants => {
      renderTacticalPanel();
      renderBalanceCard();
      if (pendingCreatureBalance) {
        pendingCreatureBalance = null;
        $("#creature-balance-apply").classList.add("hidden");
        $("#creature-balance-result").textContent = "A cena mudou. Calcule novamente para aplicar uma sugestão atualizada.";
      }
      const signature = JSON.stringify(participants.map(person => [person.id, person.lado, person.ativo]));
      if (signature !== participantSignature && pages.find(page => page.id === session.pageId)?.tipo === "mapa_3d") openPage(session.pageId);
      participantSignature = signature;
      scheduleCampaignPublish();
    });
    $("#username").addEventListener("change", () => {
      const isMaster = $("#username").value.trim() === "Mestre";
      $("#password-wrap").classList.toggle("hidden", !isMaster);
      $("#password").required = isMaster;
    });
    $("#login-form").onsubmit = async event => {
      event.preventDefault();
      const username = $("#username").value.trim();
      const message = $("#login-message");
      if (!config.USUARIOS_PERMITIDOS.includes(username)) {
        message.textContent = "IDENTIFICAÇÃO NÃO AUTORIZADA.";
        beep(180, 0.12);
        return;
      }
      if (username === "Mestre") {
        if (!campaignSync.base) {
          message.textContent = "CONFIGURE A URL DO WORKER E OS SEGREDOS NO CLOUDFLARE PARA AUTENTICAR O MESTRE.";
          beep(180, 0.12);
          return;
        }
        message.textContent = "VALIDANDO ACESSO DO MESTRE...";
        try {
          const response = await fetch(`${campaignSync.base}/api/master-login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            credentials: "omit",
            body: JSON.stringify({ username, password: $("#password").value })
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || typeof result.token !== "string") {
            throw new Error(result.error || "Identificação ou senha do Mestre inválida.");
          }
          campaignSync.token = result.token;
        } catch (error) {
          message.textContent = error.message;
          beep(180, 0.12);
          return;
        }
      }
      session.user = username;
      session.master = username === "Mestre";
      $("#login-screen").classList.add("hidden");
      $("#terminal").classList.remove("hidden");
      $("#current-user").textContent = `// ${username.toUpperCase()}`;
      $("#status-user").textContent = `OPERADOR: ${username.toUpperCase()}`;
      $("#rpg-chat-open").classList.toggle("hidden", !session.user);
      $("#master-mode").classList.toggle("hidden", !session.master);
      $("#session-canvas-open").classList.toggle("hidden", !session.master);
      renderAgents();
      renderTacticalPanel();
      renderNavigation();
      openPage(pages.find(page => page.id === config.PAGINA_PADRAO)?.id || pages[0].id);
      connectCampaignLive();
      beep(740);
    };
    $("#master-mode").onclick = () => {
      session.dev = !session.dev;
      session.builder = false;
      $("#master-mode").classList.toggle("active", session.dev);
      $("#session-panel").classList.toggle("hidden", !session.dev);
      renderAgents();
      renderTacticalPanel();
      if (session.dev) {
        renderProtocolEditor();
        renderClueOrganizer();
        renderHandoutPanel();
      }
      if (session.pageId) openPage(session.pageId);
    };
    $("#logout").onclick = () => {
      session.user = null; session.master = false; session.dev = false;
      session.builder = false;
      pendingCrisProfile = null;
      requisicaoSamuel?.abort();
      requisicaoSamuel = null;
      rulebookIndexController?.abort();
      rulebookIndexController = null;
      rulebookIndexing = false;
      historicoSamuel = [];
      historicoVerissimo = [];
      resumoMestreSamuel = "";
      $("#rpg-master-summary").value = "";
      rulebookSources = [];
      $("#rpg-rulebook-file").value = "";
      $("#rpg-rulebook-sources").innerHTML = "";
      assistenteRpgAtivo = "samuel";
      mensagemSamuelPendente = "";
      $("#rpg-assistant-dialog").close();
      $("#rpg-chat-open").classList.add("hidden");
      $("#session-canvas-dialog").close();
      $("#session-canvas-event-dialog").close();
      $("#session-canvas-open").classList.add("hidden");
      document.body.classList.remove("dedicated-focus", "tactical-focus", "model-focus");
      $("#cris-public-import").classList.add("hidden");
      $("#session-panel").classList.add("hidden");
      $("#terminal").classList.add("hidden");
      $("#login-screen").classList.remove("hidden");
      $("#login-form").reset();
      $("#password-wrap").classList.add("hidden");
      $("#password").required = false;
      $("#login-message").textContent = "";
      campaignSync.token = "";
      disconnectCampaignLive();
    };
    $("#home-link").onclick = event => { event.preventDefault(); openPage(config.PAGINA_PADRAO); };
    $("#rpg-chat-open").onclick = openRpgAssistant;
    $("#assistant-mode-samuel").onclick = () => selectRpgAssistant("samuel");
    $("#assistant-mode-verissimo").onclick = () => selectRpgAssistant("verissimo");
    $("#rpg-chat-form").onsubmit = sendRpgAssistantMessage;
    $("#rpg-rulebook-index").onclick = indexSamuelRulebook;
    $("#rpg-rulebook-remove").onclick = removeSamuelRulebookSource;
    $("#rpg-master-summary").addEventListener("input", event => {
      if (!session.master) return;
      resumoMestreSamuel = event.target.value.slice(0, 4000);
    });
    $("#session-canvas-open").onclick = openSessionCanvas;
    $("#session-canvas-session").onchange = event => {
      sessionCanvasUi.sessionId = event.target.value;
      sessionCanvasUi.selectedNodeId = "";
      sessionCanvasUi.connecting = false;
      sessionCanvasUi.message = "";
      renderSessionCanvas();
    };
    $("#session-canvas-dialog").addEventListener("close", () => {
      sessionCanvasUi.connecting = false;
      sessionCanvasUi.drag = null;
      sessionCanvasUi.ignoreClick = false;
    });
    $("#session-canvas-add-session").onclick = addSessionCanvasSession;
    $("#session-canvas-add-event").onclick = () => openSessionCanvasEvent();
    $("#session-canvas-event-form").onsubmit = saveSessionCanvasEvent;
    $("#session-canvas-event-dialog").addEventListener("close", () => { sessionCanvasUi.pendingNodeId = null; });
    $("#session-canvas-add-page").onclick = addSessionCanvasPage;
    $("#session-canvas-connect").onclick = toggleSessionCanvasConnection;
    $("#session-canvas-edit-node").onclick = () => {
      if (!session.master) return;
      const node = getSessionCanvasData(sessionCanvasUi.sessionId).nodes.find(item => item.id === sessionCanvasUi.selectedNodeId);
      if (node?.tipo === "acontecimento") openSessionCanvasEvent(node);
    };
    $("#session-canvas-open-page").onclick = () => {
      if (!session.master) return;
      const node = getSessionCanvasData(sessionCanvasUi.sessionId).nodes.find(item => item.id === sessionCanvasUi.selectedNodeId);
      const page = node?.tipo === "pista" ? pages.find(item => item.id === node.pageId) : null;
      if (!page) {
        setSessionCanvasMessage("A pista associada a este cartão não existe mais.");
        return;
      }
      $("#session-canvas-dialog").close();
      openPage(page.id);
    };
    $("#session-canvas-delete-node").onclick = () => {
      if (!session.master || !sessionCanvasUi.selectedNodeId) return;
      const canvas = getSessionCanvasData(sessionCanvasUi.sessionId);
      const node = canvas.nodes.find(item => item.id === sessionCanvasUi.selectedNodeId);
      if (!node || !window.confirm(`Remover o cartão "${node.titulo || "sem título"}" e suas ramificações do canvas?`)) return;
      canvas.nodes = canvas.nodes.filter(item => item.id !== node.id);
      canvas.edges = canvas.edges.filter(edge => edge.from !== node.id && edge.to !== node.id);
      sessionCanvasUi.selectedNodeId = "";
      setSessionCanvasMessage("Cartão removido do canvas.");
      renderSessionCanvas();
    };
    $("#sync-open").onclick = () => {
      $("#sync-message").textContent = "";
      $("#cris-public-import").classList.toggle("hidden", !session.master);
      $("#cris-profile-message").textContent = "";
      $("#cris-profile-preview").classList.add("hidden");
      $("#cris-profile-apply").classList.add("hidden");
      $("#cris-profile-url").value = "";
      pendingCrisProfile = null;
      renderCrisImportTargets();
      $("#sync-dialog").showModal();
    };
    $("#cris-profile-read").onclick = readCrisPublicProfile;
    $("#cris-profile-url").addEventListener("input", () => {
      pendingCrisProfile = null;
      $("#cris-profile-preview").classList.add("hidden");
      $("#cris-profile-apply").classList.add("hidden");
      $("#cris-profile-message").textContent = "";
      renderCrisImportTargets();
    });
    $("#cris-profile-apply").onclick = () => {
      try {
        applyCrisPublicProfile();
      } catch (error) {
        $("#cris-profile-message").textContent = error.message;
        beep(180, 0.12);
      }
    };
    $("#sync-import").onclick = () => {
      const message = $("#sync-message");
      try {
        validateAndImport(JSON.parse($("#sync-json").value));
        message.textContent = "SINCRONIZAÇÃO CONCLUÍDA.";
        beep(780);
      } catch (error) {
        message.textContent = error.message;
        beep(180, 0.12);
      }
    };
    $("#sync-copy-example").onclick = () => {
      $("#sync-json").value = JSON.stringify({ agentes: agents.map(agent => ({ id: agent.id, pv: agent.pv, pe: agent.pe, san: agent.san, condicoes: agent.condicoes, inventario: agent.inventario, pesoAtual: agent.pesoAtual, fichaUrl: agent.fichaUrl })) }, null, 2);
    };
    $("#participant-add-open").onclick = () => {
      $("#participant-message").textContent = "";
      $("#participant-dialog").showModal();
    };
    $("#participant-form").onsubmit = addParticipant;
    $("#agent-add-form").onsubmit = addAgent;
    $("#image-edit-form").onsubmit = saveImageEdit;
    $("#image-edit-dialog .close-button").onclick = () => { pendingImagePage = null; };
    $("#audio-edit-form").onsubmit = saveAudioEdit;
    $("#audio-edit-dialog .close-button").onclick = () => { pendingAudioEdit = null; };
    $("#image-sides-form").onsubmit = saveImageSides;
    $("#image-sides-dialog .close-button").onclick = () => { pendingImagePage = null; };
    $("#image-transcript-form").onsubmit = saveImageTranscript;
    $("#image-transcript-dialog .close-button").onclick = () => { pendingImagePage = null; };
    $("#clue-create-dialog .close-button").onclick = () => { pendingClueEdit = null; };
    $("#clue-delete-form").onsubmit = deleteClue;
    $("#clue-delete-cancel").onclick = () => {
      pendingClueDelete = null;
      $("#clue-delete-dialog").close();
    };
    $("#clue-delete-dialog .close-button").onclick = () => { pendingClueDelete = null; };
    $("#clue-delete-dialog").onclose = () => { pendingClueDelete = null; };
    $("#clue-add").onclick = () => openClueEditor();
    $("#session-add").onclick = () => {
      try { addClueSession(); }
      catch (error) { showNotice("SESSÃO NÃO CRIADA", error.message); }
    };
    $("#clue-organizer").onclick = handleClueOrganizerClick;
    $("#clue-create-type").onchange = syncClueCreateFields;
    $("#clue-create-form").onsubmit = saveClue;
    $("#protocol-save").onclick = () => {
      const titulo = $("#protocol-title").value.trim();
      const texto = $("#protocol-text").value.trim();
      if (!titulo || !texto) {
        $("#protocol-message").textContent = "INFORME TÍTULO E MENSAGEM PARA SALVAR.";
        return;
      }
      try {
        config.PROTOCOLO_ATIVO = { titulo, texto };
        localStorage.setItem(storageKeys.protocol, JSON.stringify(config.PROTOCOLO_ATIVO));
        $("#protocol-message").textContent = "PROTOCOLO SALVO. O SALVAMENTO AUTOMÁTICO ENVIARÁ A ALTERAÇÃO AOS JOGADORES.";
        if (session.pageId) openPage(session.pageId);
      } catch (error) {
        $("#protocol-message").textContent = `FALHA AO SALVAR: ${error.message}`;
      }
    };
    $("#handout-form").onsubmit = event => {
      event.preventDefault();
      const message = $("#handout-message");
      try {
        const titulo = $("#handout-title-input").value.trim();
        if (!titulo) throw new TypeError("Informe um título para o handout.");
        const media = safeHandoutMediaSource($("#handout-media-input").value);
        config.HANDOUTS ||= [];
        config.HANDOUTS.push({
          id: window.crypto?.randomUUID?.() || `handout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          titulo,
          descricao: $("#handout-description-input").value.trim(),
          texto: $("#handout-text-input").value,
          formato: $("#handout-format-input").value === "codigo" ? "codigo" : "texto",
          midia: media
        });
        event.currentTarget.reset();
        renderHandoutPanel();
        message.textContent = "HANDOUT CADASTRADO. A CAMPANHA SERÁ SALVA AUTOMATICAMENTE.";
      } catch (error) {
        message.textContent = error.message;
      }
    };
    $("#handout-list").onclick = async event => {
      const presentButton = event.target.closest("[data-handout-present]");
      if (presentButton) {
        try { await presentHandout(presentButton.dataset.handoutPresent); }
        catch (error) { $("#handout-message").textContent = `FALHA AO APRESENTAR: ${error.message}`; }
        return;
      }
      const deleteButton = event.target.closest("[data-handout-delete]");
      if (!deleteButton || !window.confirm("Remover este handout cadastrado?")) return;
      try {
        if (presentedHandoutId === deleteButton.dataset.handoutDelete) await closeHandoutForAll();
        config.HANDOUTS = config.HANDOUTS.filter(item => item.id !== deleteButton.dataset.handoutDelete);
        renderHandoutPanel();
        $("#handout-message").textContent = "HANDOUT REMOVIDO.";
      } catch (error) {
        $("#handout-message").textContent = `FALHA AO REMOVER: ${error.message}`;
      }
    };
    $("#handout-close-all").onclick = async () => {
      try { await closeHandoutForAll(); }
      catch (error) { $("#handout-message").textContent = `FALHA AO FECHAR HANDOUT: ${error.message}`; }
    };
    $("#handout-display-close").onclick = () => $("#handout-dialog").close();
    $("#handout-zoom-in").onclick = () => { handoutZoom = Math.min(3, handoutZoom + 0.25); updateHandoutZoom(); };
    $("#handout-zoom-out").onclick = () => { handoutZoom = Math.max(0.5, handoutZoom - 0.25); updateHandoutZoom(); };
    $("#handout-zoom-reset").onclick = () => { handoutZoom = 1; updateHandoutZoom(); };
    $("#handout-dialog").onclose = () => {
      $("#handout-display-media").querySelectorAll("audio, video").forEach(media => media.pause());
    };
    $("#session-save-export").onclick = () => {
      try { exportSessionSave(); }
      catch (error) { $("#session-save-message").textContent = `FALHA AO EXPORTAR: ${error.message}`; }
    };
    $("#session-save-import-open").onclick = () => {
      $("#session-save-message").textContent = "";
      $("#session-save-file").click();
    };
    $("#session-save-file").onchange = async event => {
      const [file] = event.currentTarget.files;
      if (!file) return;
      try { await importSessionSave(file); }
      catch (error) { $("#session-save-message").textContent = `FALHA AO IMPORTAR: ${error.message}`; }
      finally { event.currentTarget.value = ""; }
    };
    $("#campaign-publish").onclick = async () => {
      try {
        await publishCampaign();
      } catch (error) {
        setCampaignSyncMessage(`FALHA AO PUBLICAR: ${error.message}`);
      }
    };
    $("#clue-organizer").onchange = updateClueMetadata;
    $("#participant-list").onclick = event => {
      const button = event.target.closest("[data-remove-participant]");
      if (!button) return;
      sessionManager.remover(button.dataset.removeParticipant);
      beep(430);
    };
    $("#participant-list").onchange = event => {
      const target = event.target;
      const id = target.dataset.sheetId;
      if (!id) return;
      try {
        const changes = {};
        if (target.dataset.sheetActive !== undefined) changes.ativo = target.checked;
        else if (target.dataset.sheetNumber) {
          const value = Number(target.value);
          const field = target.dataset.sheetField;
          if (!Number.isFinite(value) || (field !== "iniciativa" && value < 0)) throw new TypeError("Informe um número válido e não negativo (exceto para iniciativa).");
          changes[field] = value;
        } else if (target.dataset.sheetField) changes[target.dataset.sheetField] = target.value.trim();
        else if (target.dataset.sheetJson) changes[target.dataset.sheetJson] = parseJsonValue(target.value, target.dataset.sheetJson, target.dataset.sheetJson === "atributos" ? {} : []);
        else if (target.dataset.sheetInventory !== undefined) changes.mochila = parseOfficialInventory(target.value);
        else if (target.dataset.sheetDefense === "resistencias") changes.resistencias = parseResistanceMap(target.value);
        else if (target.dataset.sheetDefense === "vulnerabilidades") changes.vulnerabilidades = parseDamageTypes(target.value);
        else if (target.dataset.sheetDefense === "imunidades") changes.imunidades = parseDamageTypes(target.value);
        else return;
        changes.fichaPersonalizada = true;
        target.setCustomValidity("");
        sessionManager.atualizar(id, changes);
      } catch (error) {
        target.setCustomValidity(error.message);
        target.reportValidity();
      }
    };
    $("#calculate-balance").onclick = renderBalanceCard;
    $("#threat-level").onchange = () => { renderBalanceCard(); invalidateCreatureBalance(); };
    $("#enemy-count").onchange = () => { renderBalanceCard(); invalidateCreatureBalance(); };
    $("#balance-creature").onclick = calculateCreatureBalance;
    $("#creature-balance-apply").onclick = applyCreatureBalance;
    $("#balance-target").onchange = () => {
      invalidateCreatureBalance();
    };
    $("#suggest-tactic").onclick = renderTacticCard;
    $("#damage-calculate").onclick = calculateNpcDamage;
    $("#damage-apply").onclick = applyNpcDamage;
    $("#damage-npc").onchange = clearPendingDamage;
    $("#damage-raw").oninput = clearPendingDamage;
    $("#damage-type").oninput = clearPendingDamage;
    $("#damage-element").onchange = clearPendingDamage;
    $("#damage-resistance-test").onchange = clearPendingDamage;
    $("#npc-response-generate").onclick = generateNpcResponse;
    $("#npc-response-card").onclick = event => {
      const button = event.target.closest("[data-npc-outcome]");
      if (button) recordNpcOutcome(button.dataset.npcOutcome);
    };
    $("#raid-add-form").onsubmit = addRaidNpc;
    $("#raid-location").onchange = () => {
      raidPlan.local = $("#raid-location").value.trim();
      try { saveRaidPlan(); }
      catch (error) { $("#raid-result").textContent = `Falha ao salvar o local da raid: ${error.message}`; }
    };
    $("#raid-difficulty").onchange = () => {
      raidPlan.dificuldade = $("#raid-difficulty").value;
      try { saveRaidPlan(); }
      catch (error) { $("#raid-result").textContent = `Falha ao salvar a dificuldade: ${error.message}`; }
    };
    $("#raid-roster").onchange = event => {
      const target = event.target;
      const npc = raidPlan.npcs.find(item => item.id === (target.dataset.raidSelected || target.dataset.raidNex));
      if (!npc) return;
      if (target.dataset.raidSelected) npc.enviado = target.checked;
      if (target.dataset.raidNex) {
        const nex = Number(target.value);
        if (!Number.isInteger(nex) || nex < 0 || nex > 100) {
          target.setCustomValidity("O NEX precisa ser inteiro entre 0 e 100.");
          target.reportValidity();
          return;
        }
        target.setCustomValidity("");
        npc.nex = nex;
      }
      try { saveRaidPlan(); }
      catch (error) { $("#raid-result").textContent = `Falha ao salvar a equipe da raid: ${error.message}`; }
    };
    $("#raid-roster").onclick = event => {
      const button = event.target.closest("[data-raid-remove]");
      if (!button) return;
      raidPlan.npcs = raidPlan.npcs.filter(npc => npc.id !== button.dataset.raidRemove);
      renderRaidPanel();
      try {
        saveRaidPlan();
      } catch (error) {
        $("#raid-result").textContent = `Falha ao remover NPC da raid: ${error.message}`;
      }
    };
    $("#raid-calculate").onclick = evaluateRaid;
    $("#sound-toggle").onclick = () => {
      audio.enabled = !audio.enabled;
      localStorage.setItem(storageKeys.sound, String(audio.enabled));
      $("#sound-toggle").classList.toggle("muted", !audio.enabled);
      if (audio.enabled) beep();
    };
    $("#sound-toggle").classList.toggle("muted", !audio.enabled);
    $("#hotspot-action").onchange = syncHotspotFields;
    $("#hotspot-form").onsubmit = saveHotspot;
    window.addEventListener("message", event => {
      const iframe = $("#page-content .site-clue-frame");
      const currentPage = pages.find(page => page.id === session.pageId);
      if (!iframe || event.source !== iframe.contentWindow ||
          event.data?.type !== "cris:puzzle-solved" ||
          currentPage?.tipo !== "site_investigativo") return;
      if (!currentPage.paginaAoResolver) {
        showNotice("PUZZLE RESOLVIDO", "O Mestre ainda não configurou a pista de destino deste site.");
        return;
      }
      requestPage(currentPage.paginaAoResolver);
    });
    window.addEventListener("storage", event => {
      if (event.key === storageKeys.status) { agents = loadAgents(); renderAgents(); }
      if (event.key === storageKeys.protocol) {
        loadSavedProtocol();
        if (session.pageId === config.PAGINA_PADRAO) openPage(session.pageId);
        if (session.master && session.dev) renderProtocolEditor();
      }
      if (event.key === revealStorageKey) {
        revealedContent.clear();
        loadRevealedContent().forEach(key => revealedContent.add(key));
        if (session.pageId) openPage(session.pageId);
        renderAgents();
      }
      if (event.key === mapNameStorageKey && session.pageId &&
          pages.find(page => page.id === session.pageId)?.tipo === "mapa_3d") {
        const visible = event.newValue !== "false";
        const toggle = $("#map3d-names-toggle");
        if (toggle) {
          toggle.setAttribute("aria-pressed", String(visible));
          toggle.textContent = visible ? "NOMES: VISÍVEIS" : "NOMES: OCULTOS";
        }
        mapRuntime?.setNameVisibility?.(visible);
      }
      if (session.pageId && event.key === `cris-map-positions-${session.pageId}` && pages.find(page => page.id === session.pageId)?.tipo === "mapa_3d") {
        try {
          const positions = JSON.parse(event.newValue || "{}");
          applyTokenPositionUpdates(Object.entries(positions).map(([participantId, position]) => ({
            pageId: session.pageId, participantId, x: Number(position.x), z: Number(position.z)
          })));
        } catch (error) {
          console.warn("Posições sincronizadas do mapa são inválidas.", error);
        }
      }
    });
    setInterval(() => { $("#clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour12: false }); }, 1000);
  }

  init();
  campaignSync.ready = true;
})().catch(error => {
  console.error("Falha ao iniciar o S.I.O.R.", error);
  const message = document.querySelector("#login-message");
  if (message) message.textContent = `FALHA AO INICIAR: ${error.message}`;
});
