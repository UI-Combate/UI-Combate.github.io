(function (root) {
  "use strict";

  const ENTITY_TYPES = new Set(["jogador", "npc", "criatura_paranormal", "ameaca_humana"]);
  const SIDES = new Set(["grupo", "ameaca", "neutro"]);
  const ELEMENTS = Object.freeze(["Morte", "Sangue", "Conhecimento", "Energia"]);
  const ELEMENTAL_COUNTERS = Object.freeze({
    morte: "sangue",
    sangue: "conhecimento",
    conhecimento: "energia",
    energia: "morte"
  });
  const ELEMENT_NAMES = Object.freeze({
    morte: "Morte",
    sangue: "Sangue",
    conhecimento: "Conhecimento",
    energia: "Energia"
  });
  const THREAT_LEVELS = Object.freeze({
    normal: { nome: "Normal", proporcao: 0.65, pv: 0.8, defesa: 0, ataque: 0, dano: 0.3, rd: 0, resistencia: 0, extra: 0 },
    miniboss: { nome: "Miniboss", proporcao: 1.1, pv: 1.45, defesa: 2, ataque: 2, dano: 0.55, rd: 2, resistencia: 10, extra: 1 },
    boss: { nome: "Boss", proporcao: 1.65, pv: 2.2, defesa: 4, ataque: 4, dano: 0.8, rd: 5, resistencia: 20, extra: 2 }
  });
  const DEFAULT_STORAGE_KEY = "cris-session-participants-v1";
  const ATTRIBUTE_KEYS = Object.freeze(["inteligencia", "presenca", "vigor", "forca", "agilidade"]);

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function normalizeDamageMap(input) {
    if (input === undefined || input === null) return {};
    if (typeof input !== "object" || Array.isArray(input)) throw new TypeError("Resistências devem ser um objeto tipo-dano:valor.");
    return Object.fromEntries(Object.entries(input).map(([type, value]) => {
      const amount = Number(value);
      if (!type.trim() || !Number.isFinite(amount) || amount < 0) throw new TypeError("Resistência inválida: use um tipo e um valor não negativo.");
      return [type.trim(), amount];
    }));
  }

  function normalizeDamageTypes(input, fieldName) {
    if (input === undefined || input === null) return [];
    const values = Array.isArray(input) ? input : typeof input === "string" ? input.split(",") : null;
    if (!values || !values.every(value => typeof value === "string")) throw new TypeError(`${fieldName} precisa ser uma lista de tipos de dano.`);
    return [...new Set(values.map(value => value.trim()).filter(Boolean))];
  }

  function normalizeAttributes(input) {
    if (input === undefined || input === null) input = {};
    if (typeof input !== "object" || Array.isArray(input)) throw new TypeError("Atributos precisa ser um objeto.");
    const attributes = Object.fromEntries(ATTRIBUTE_KEYS.map(name => [name, 0]));
    Object.entries(input).forEach(([name, value]) => {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new TypeError("Atributos contém um valor inválido.");
      const normalizedName = name.trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const key = normalizedName === "intelecto" ? "inteligencia" : normalizedName;
      if (!ATTRIBUTE_KEYS.includes(key)) throw new TypeError(`Atributo desconhecido: ${name}. Use ${ATTRIBUTE_KEYS.join(", ")}.`);
      attributes[key] = number;
    });
    return attributes;
  }

  function normalizeSheetRecords(input, fieldName) {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new TypeError(`${fieldName} precisa ser uma lista.`);
    return input.map((entry, index) => {
      if (typeof entry === "string" && entry.trim()) return { nome: entry.trim() };
      if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.nome !== "string" || !entry.nome.trim()) {
        throw new TypeError(`${fieldName}[${index}] precisa ter um nome.`);
      }
      return clone(entry);
    });
  }

  function normalizeElement(value) {
    return String(value || "").toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  }

  function calcularInteracaoElemental(elementoAtaque, elementoAlvo) {
    const attack = normalizeElement(elementoAtaque);
    const target = normalizeElement(elementoAlvo);
    if (!ELEMENT_NAMES[attack] || !ELEMENT_NAMES[target]) {
      return { relacao: "neutra", elementoAtaque: elementoAtaque || "", elementoAlvo: elementoAlvo || "", multiplicaDano: false, penalidadeResistenciaD20: 0 };
    }
    if (ELEMENTAL_COUNTERS[attack] === target) {
      return {
        relacao: "opressao",
        elementoAtaque: ELEMENT_NAMES[attack],
        elementoAlvo: ELEMENT_NAMES[target],
        multiplicaDano: true,
        penalidadeResistenciaD20: -2
      };
    }
    if (ELEMENTAL_COUNTERS[target] === attack) {
      return {
        relacao: "oprimido",
        elementoAtaque: ELEMENT_NAMES[attack],
        elementoAlvo: ELEMENT_NAMES[target],
        multiplicaDano: false,
        penalidadeResistenciaD20: 0
      };
    }
    return {
      relacao: "neutra",
      elementoAtaque: ELEMENT_NAMES[attack],
      elementoAlvo: ELEMENT_NAMES[target],
      multiplicaDano: false,
      penalidadeResistenciaD20: 0
    };
  }

  function normalizeParticipant(input) {
    if (!input || typeof input !== "object") throw new TypeError("Participante inválido.");
    const type = input.tipoEntidade || (input.isNPC ? "npc" : "jogador");
    if (!ENTITY_TYPES.has(type)) throw new TypeError(`Tipo de entidade inválido: ${type}.`);
    const side = input.lado || (type === "jogador" || (type === "npc" && input.isNPC !== false) ? "grupo" : "ameaca");
    if (!SIDES.has(side)) throw new TypeError(`Lado inválido: ${side}.`);
    const rd = input.rd === undefined ? 0 : Number(input.rd);
    if (!Number.isFinite(rd) || rd < 0) throw new TypeError("RD precisa ser um número não negativo.");
    const participant = {
      id: String(input.id || "").trim(),
      nome: String(input.nome || "").trim(),
      nex: Math.max(0, Number(input.nex) || 0),
      vd: Math.max(0, Number(input.vd) || 0),
      pvAtual: Math.max(0, Number(input.pvAtual) || 0),
      pvMax: Math.max(0, Number(input.pvMax) || 0),
      peAtual: Math.max(0, Number(input.peAtual) || 0),
      peMax: Math.max(0, Number(input.peMax) || 0),
      sanAtual: Math.max(0, Number(input.sanAtual) || 0),
      sanMax: Math.max(0, Number(input.sanMax) || 0),
      defesa: Math.max(0, Number(input.defesa) || 0),
      iniciativa: Number(input.iniciativa) || 0,
      isNPC: Boolean(input.isNPC || type === "npc" || type === "criatura_paranormal" || type === "ameaca_humana"),
      tipoEntidade: type,
      lado: side,
      ativo: input.ativo !== false,
      elemento: String(input.elemento || ""),
      mochila: Array.isArray(input.mochila) ? input.mochila.map(item => String(item).trim()).filter(Boolean) : [],
      fichaPersonalizada: Boolean(input.fichaPersonalizada),
      jogador: String(input.jogador || ""),
      origem: String(input.origem || ""),
      classe: String(input.classe || ""),
      descricao: String(input.descricao || ""),
      atributos: normalizeAttributes(input.atributos),
      pericias: normalizeSheetRecords(input.pericias, "Perícias"),
      habilidades: normalizeSheetRecords(input.habilidades, "Habilidades"),
      ataques: normalizeSheetRecords(input.ataques, "Ataques"),
      rituais: normalizeSheetRecords(input.rituais, "Rituais"),
      movimento: Math.max(0, Number(input.movimento) || 0),
      pePorTurno: Math.max(0, Number(input.pePorTurno) || 0),
      esquiva: Math.max(0, Number(input.esquiva) || 0),
      bloqueio: Math.max(0, Number(input.bloqueio) || 0),
      protecao: String(input.protecao || ""),
      proficiencias: String(input.proficiencias || ""),
      resistenciasTexto: String(input.resistenciasTexto || ""),
      alvoEngajado: String(input.alvoEngajado || ""),
      motivacao: String(input.motivacao || ""),
      temperamento: String(input.temperamento || ""),
      rd,
      resistencias: normalizeDamageMap(input.resistencias),
      vulnerabilidades: normalizeDamageTypes(input.vulnerabilidades, "Vulnerabilidades"),
      imunidades: normalizeDamageTypes(input.imunidades, "Imunidades"),
      danoMedioSugerido: Math.max(0, Number(input.danoMedioSugerido) || 0),
      bonusAtaqueSugerido: Number(input.bonusAtaqueSugerido) || 0,
      dtHabilidadesSugerida: Math.max(0, Number(input.dtHabilidadesSugerida) || 0)
    };
    if (!participant.id || !participant.nome) throw new TypeError("Participante precisa de id e nome.");
    if (participant.pvMax && participant.pvAtual > participant.pvMax) participant.pvAtual = participant.pvMax;
    if (participant.peMax && participant.peAtual > participant.peMax) participant.peAtual = participant.peMax;
    if (participant.sanMax && participant.sanAtual > participant.sanMax) participant.sanAtual = participant.sanMax;
    return participant;
  }

  class SessaoManager {
    constructor(options = {}) {
      this.storageKey = options.storageKey || DEFAULT_STORAGE_KEY;
      this.storage = options.storage || root.localStorage;
      this.adapter = options.adapter || null;
      this.listeners = new Set();
      this.participantes = this.load(options.initialParticipants || []);
      this.onStorage = event => {
        if (event.key !== this.storageKey || event.newValue === null) return;
        try {
          this.participantes = this.validateList(JSON.parse(event.newValue));
          this.notify("storage");
        } catch (error) {
          console.error("Estado de sessão recebido de outra aba é inválido.", error);
        }
      };
      if (root.addEventListener) root.addEventListener("storage", this.onStorage);
    }

    validateList(input) {
      if (!Array.isArray(input)) throw new TypeError("A lista de participantes precisa ser um array.");
      const entries = input.map(normalizeParticipant);
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new TypeError("IDs de participantes precisam ser únicos.");
      return entries;
    }

    load(initialParticipants) {
      try {
        const saved = this.storage && this.storage.getItem(this.storageKey);
        return saved ? this.validateList(JSON.parse(saved)) : this.validateList(initialParticipants);
      } catch (error) {
        console.error("Não foi possível carregar a sessão; usando a configuração inicial.", error);
        return this.validateList(initialParticipants);
      }
    }

    getParticipantes() {
      return clone(this.participantes);
    }

    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("O listener da sessão precisa ser uma função.");
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }

    notify(source = "local") {
      const snapshot = this.getParticipantes();
      this.listeners.forEach(listener => listener(snapshot, source));
    }

    persist() {
      const serialized = JSON.stringify(this.participantes);
      if (this.storage) this.storage.setItem(this.storageKey, serialized);
      if (this.adapter && typeof this.adapter.save === "function") {
        Promise.resolve(this.adapter.save(clone(this.participantes))).catch(error => {
          console.error("Falha ao sincronizar sessão com o serviço remoto.", error);
        });
      }
      this.notify();
    }

    definirParticipantes(participantes) {
      this.participantes = this.validateList(participantes);
      this.persist();
      return this.getParticipantes();
    }

    adicionar(participante) {
      const normalized = normalizeParticipant(participante);
      if (this.participantes.some(item => item.id === normalized.id)) throw new TypeError(`Já existe um participante com id "${normalized.id}".`);
      this.participantes.push(normalized);
      this.persist();
      return clone(normalized);
    }

    atualizar(id, changes) {
      const index = this.participantes.findIndex(item => item.id === id);
      if (index < 0) throw new Error(`Participante não encontrado: ${id}.`);
      this.participantes[index] = normalizeParticipant({ ...this.participantes[index], ...changes, id });
      this.persist();
      return clone(this.participantes[index]);
    }

    remover(id) {
      const updated = this.participantes.filter(item => item.id !== id);
      if (updated.length === this.participantes.length) return false;
      this.participantes = updated;
      this.persist();
      return true;
    }

    destroy() {
      if (root.removeEventListener) root.removeEventListener("storage", this.onStorage);
      this.listeners.clear();
    }
  }

  function getGroupMembers(participantes) {
    return participantes.filter(person => person.ativo !== false && person.lado === "grupo" &&
      (person.tipoEntidade === "jogador" || person.isNPC));
  }

  function calcularBalanceamento(participantes, nivelAmeaca = "normal", opcoes = {}) {
    if (!Array.isArray(participantes)) throw new TypeError("participantes precisa ser um array.");
    const tier = THREAT_LEVELS[nivelAmeaca];
    if (!tier) throw new TypeError(`Nível de ameaça inválido: ${nivelAmeaca}.`);
    const group = getGroupMembers(participantes);
    if (group.length === 0) throw new Error("Adicione ao menos um jogador ou NPC aliado ativo para calcular o balanceamento.");
    const nixes = group.map(person => Math.max(0, Number(person.nex) || 0));
    const nexMedio = nixes.reduce((sum, nex) => sum + nex, 0) / group.length;
    const poderTotal = nixes.reduce((sum, nex) => sum + nex, 0);
    const inimigos = Math.max(1, Math.floor(Number(opcoes.quantidadeInimigos) || 1));
    const vd = Math.max(1, Math.round(poderTotal * tier.proporcao / inimigos));
    const pv = Math.max(1, Math.round(vd * tier.pv));
    const defesa = Math.max(10, Math.round(10 + nexMedio * 0.18 + tier.defesa));
    const bonusAtaque = Math.max(1, Math.round(3 + nexMedio * 0.16 + tier.ataque));
    const danoMedio = Math.max(1, Math.round(vd * tier.dano));
    const dtHabilidades = Math.max(10, Math.round(10 + nexMedio * 0.2 + tier.ataque));
    return {
      VD_Sugerido: vd,
      PV: pv,
      Defesa: defesa,
      Bonus_Ataque: bonusAtaque,
      Dano_Medio_Por_Turno: danoMedio,
      DT_Habilidades: dtHabilidades,
      RD_Sugerida: tier.rd,
      Resistencia_Dano_Sugerida_Percentual: tier.resistencia,
      Acoes_Extras: tier.extra,
      categoria: nivelAmeaca,
      quantidadeInimigos: inimigos,
      quantidadeAliados: group.length,
      NEX_Medio: Math.round(nexMedio * 10) / 10,
      observacao: nivelAmeaca === "boss"
        ? `Estimativa inicial: considere ${tier.extra} ações/reação(ões) de chefe e resistência/RD temática definidos pelo Mestre.`
        : nivelAmeaca === "miniboss"
          ? "Estimativa inicial: considere uma ação extra ou reação especial."
          : "Estimativa heurística de desgaste; ajuste à ficha, recursos e experiência da equipe."
    };
  }

  function chooseLowestDefense(aliados) {
    return [...aliados].sort((a, b) => (Number(a.defesa) || 0) - (Number(b.defesa) || 0))[0] || null;
  }

  function chooseInstinctTarget(aliados) {
    return [...aliados].sort((a, b) => {
      const aScore = Math.min(Number(a.pvAtual) || 0, Number(a.sanAtual) || 0);
      const bScore = Math.min(Number(b.pvAtual) || 0, Number(b.sanAtual) || 0);
      return aScore - bScore;
    })[0] || chooseLowestDefense(aliados);
  }

  function chooseElementalTarget(element, allies) {
    const counteredTargets = allies.filter(person => calcularInteracaoElemental(element, person.elemento).relacao === "opressao");
    return counteredTargets.length ? chooseInstinctTarget(counteredTargets) : null;
  }

  function chooseCreatureTarget(element, allies, enemyIndex) {
    const counteredTarget = chooseElementalTarget(element, allies);
    if (counteredTarget || allies.length === 0) return counteredTarget || null;
    const normalized = normalizeElement(element);
    if (normalized === "sangue") {
      return [...allies].sort((a, b) => (Number(a.pvAtual) || 0) - (Number(b.pvAtual) || 0))[0];
    }
    if (normalized === "conhecimento") {
      return [...allies].sort((a, b) => (Number(a.sanAtual) || 0) - (Number(b.sanAtual) || 0))[0];
    }
    if (normalized === "energia") return allies[enemyIndex % allies.length];
    return chooseInstinctTarget(allies);
  }

  const CREATURE_BEHAVIORS = Object.freeze({
    morte: {
      posture: "Predação inevitável",
      lutar: "Avance sem pressa, corte rotas de fuga e desgaste o alvo",
      esconder: "Permaneça imóvel e ataque quando a presa estiver isolada",
      proteger: "Guarde o território e puna quem tentar atravessar a área"
    },
    sangue: {
      posture: "Agressão visceral",
      lutar: "Feche distância e pressione o alvo ferido",
      esconder: "Prepare uma emboscada curta e violenta",
      proteger: "Defenda o território com investidas contra quem se aproximar"
    },
    conhecimento: {
      posture: "Controle calculado",
      lutar: "Observe padrões, explore a menor SAN e interrompa ações decisivas",
      esconder: "Observe em silêncio e ataque quem revelar uma fraqueza",
      proteger: "Controle acessos e priorize quem ameaça o objetivo"
    },
    energia: {
      posture: "Caos imprevisível",
      lutar: "Mude de alvo e posição, criando uma ameaça difícil de antecipar",
      esconder: "Altere o ritmo da cena e ataque a partir de um ângulo inesperado",
      proteger: "Use movimentos irregulares para afastar invasores do objetivo"
    }
  });

  function findPackItem(enemy, itemNames) {
    const pack = (enemy.mochila || []).map(value => String(value).toLocaleLowerCase("pt-BR"));
    return itemNames.find(name => pack.some(value => value === name.toLocaleLowerCase("pt-BR") || value.includes(name.toLocaleLowerCase("pt-BR")))) || null;
  }

  function gerarSugestaoTatica(inimigo, todosInimigos, aliadosGrupo, contextoCena = "lutar") {
    if (!inimigo || !Array.isArray(todosInimigos) || !Array.isArray(aliadosGrupo)) {
      throw new TypeError("Informe inimigo, todosInimigos e aliadosGrupo.");
    }
    const context = typeof contextoCena === "string" ? { situacao: contextoCena } : (contextoCena || {});
    const situation = context.situacao || context.objetivo || "lutar";
    if (!["lutar", "proteger", "esconder"].includes(situation)) throw new TypeError(`Contexto de cena inválido: ${situation}.`);
    const enemies = todosInimigos.filter(item => item.ativo !== false);
    const allies = aliadosGrupo.filter(item => item.ativo !== false && (!item.lado || item.lado === "grupo"));
    const numEnemies = Math.max(1, enemies.length);
    const numAllies = allies.length;
    const human = inimigo.tipoEntidade === "ameaca_humana";
    const creature = inimigo.tipoEntidade === "criatura_paranormal";
    const outnumbered = numEnemies < numAllies;
    const index = Math.max(0, enemies.findIndex(item => item.id === inimigo.id));
    const target = creature ? chooseCreatureTarget(inimigo.elemento, allies, index) : chooseLowestDefense(allies);
    const elementalTarget = creature && target &&
      calcularInteracaoElemental(inimigo.elemento, target.elemento).relacao === "opressao" ? target : null;
    const name = target ? target.nome : (context.objetivoNome || "objetivo da cena");
    let posture;
    let action;
    let targetName = name;

    if (situation === "esconder") {
      posture = outnumbered ? "Retirada coberta" : "Emboscada";
      if (human && findPackItem(inimigo, ["Granada de Fumaça"])) {
        action = `Use Granada de Fumaça para romper a linha de visão e reposicionar${outnumbered ? " ou recuar" : " antes da emboscada"}.`;
      } else {
        action = outnumbered
          ? "Busque cobertura, evite confronto aberto e recue para uma posição com rota de saída."
          : "Mantenha-se oculto e prepare uma emboscada contra o alvo isolado.";
      }
    } else if (situation === "proteger") {
      targetName = context.objetivoNome || "alvo/posição protegida";
      if (outnumbered) {
        posture = "Defesa móvel";
        action = "Interponha-se entre a ameaça e o objetivo, use cobertura e recue sem abandonar a posição.";
      } else {
        const role = index % 3;
        posture = ["Guarda territorial", "Interdição / flanco", "Sabotagem do objetivo"][role];
        action = [
          "Mantenha a linha defensiva; ataque quem se aproximar do objetivo e não persiga distrações.",
          `Contorne a linha de frente e intercepte quem tenta alcançar ${targetName}.`,
          context.objetivo
            ? `Tente interromper ou sabotar o objetivo protegido: ${context.objetivo}.`
            : `Pressione o objetivo ${targetName} por uma rota lateral para dividir a defesa.`
        ][role];
      }
    } else if (outnumbered) {
      posture = "Conter e recuar";
      action = "Evite combate aberto; use cobertura e tente isolar um alvo ou recuar para chamar reforços.";
    } else {
      const role = index % 3;
      posture = ["Vanguarda", "Flanqueador", "Sabotador / foco secundário"][role];
      if (role === 0) action = `Avance contra ${name}, priorizando a menor Defesa e mantendo pressão na linha de frente.`;
      if (role === 1) action = `Tente contornar a cobertura e flanquear ${name}; coordene o movimento com a vanguarda.`;
      if (role === 2) {
        targetName = context.objetivoNome || "objetivo da cena";
        action = context.objetivo
          ? `Ignore a linha de frente por um momento e tente interromper/sabotar: ${context.objetivo}.`
          : "Procure uma rota lateral e pressione a retaguarda para dividir a atenção do grupo.";
      }
    }

    if (creature && situation === "lutar") {
      const behavior = CREATURE_BEHAVIORS[normalizeElement(inimigo.elemento)];
      posture = behavior?.posture || "Caçada instintiva";
      action = behavior
        ? `${behavior.lutar} contra ${name}.`
        : `Investida implacável contra ${name}, escolhido por sua vulnerabilidade atual (PV/SAN).`;
      if (elementalTarget) {
        action += ` ${inimigo.elemento} oprime ${elementalTarget.elemento}: se o ataque acertar, o dano elemental dobra; se exigir resistência, aplique -2d20.`;
      }
    } else if (creature && situation === "esconder") {
      const behavior = CREATURE_BEHAVIORS[normalizeElement(inimigo.elemento)];
      posture = behavior?.posture || "Emboscada predatória";
      action = behavior ? `${behavior.esconder}; priorize ${name}.` : `Permaneça fora de vista e ataque ${name} quando estiver isolado.`;
    } else if (creature && situation === "proteger") {
      const behavior = CREATURE_BEHAVIORS[normalizeElement(inimigo.elemento)];
      posture = behavior?.posture || "Guarda territorial";
      targetName = context.objetivoNome || "território";
      action = behavior ? behavior.proteger : "Bloqueie o acesso ao território; avance apenas contra quem cruzar a área protegida.";
    }

    if (human) {
      const injuredEnemy = enemies.find(item => item.id !== inimigo.id && item.ativo !== false && item.pvMax > 0 && item.pvAtual / item.pvMax <= 0.4);
      if (injuredEnemy && findPackItem(inimigo, ["Kit de Medicina"])) {
        posture = "Suporte coordenado";
        targetName = injuredEnemy.nome;
        action = `Use Kit de Medicina para prestar primeiros socorros a ${injuredEnemy.nome}.`;
      } else if (context.luzApagada && findPackItem(inimigo, ["Lanterna Tática"])) {
        posture = "Reconhecimento";
        action = "Ative a Lanterna Tática para iluminar a área e identificar ameaças.";
      } else if (situation === "lutar" && numAllies >= 2 && findPackItem(inimigo, ["Granada de Atordoamento", "Granada de Fragmentação"])) {
        const grouped = allies.filter(person => person.posicao === "agrupado" || person.agrupado === true).length >= 2;
        const grenade = grouped
          ? findPackItem(inimigo, ["Granada de Atordoamento", "Granada de Fragmentação"])
          : null;
        if (grenade) {
          posture = "Ataque de área";
          action = `Arremesse ${grenade} na área onde os agentes estão agrupados; confirme a distância de aliados antes de usar.`;
        }
      } else if (situation === "lutar" && inimigo.alvoEngajado) {
        const engagedTarget = allies.find(person => person.id === inimigo.alvoEngajado || person.nome === inimigo.alvoEngajado);
        if (engagedTarget) {
          targetName = engagedTarget.nome;
          posture = "Fogo de cobertura";
          action = `Dê cobertura ao aliado já engajado com ${engagedTarget.nome}, ou flanqueie esse alvo.`;
        }
      }
    }

    if (allies.length === 0) {
      targetName = context.objetivoNome || "nenhum alvo ativo";
      action = "Aguarde a entrada de alvos ativos ou mantenha a posição.";
    }
    return {
      posturaAtual: posture,
      alvoRecomendado: targetName,
      acaoSugerida: action,
      inimigo: inimigo.nome,
      situacao: situation,
      disparidadeNumerica: numEnemies < numAllies ? "inimigos em menor número" : numEnemies > numAllies ? "inimigos em maior número" : "forças em igualdade",
      lembrete: "Sugestão narrativa para o Mestre; valide alcance, ações, regras e segurança do grupo."
    };
  }

  const RAID_LEVELS = Object.freeze({
    facil: { nome: "Fácil", nexNecessario: 35, minimoNPCs: 1 },
    moderada: { nome: "Moderada", nexNecessario: 65, minimoNPCs: 1 },
    dificil: { nome: "Difícil", nexNecessario: 105, minimoNPCs: 2 },
    extrema: { nome: "Extrema", nexNecessario: 150, minimoNPCs: 3 }
  });

  function normalizeText(value) {
    return String(value || "").toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function gerarRespostaNPC(npc, situacao, resultado = null) {
    if (!npc || typeof npc !== "object" || typeof situacao !== "string" || !situacao.trim()) {
      throw new TypeError("Informe um NPC e descreva a situação.");
    }
    if (!npc.isNPC && !["npc", "criatura_paranormal", "ameaca_humana"].includes(npc.tipoEntidade)) {
      throw new TypeError("A resposta tática exige um NPC ou uma ameaça.");
    }
    if (resultado !== null && !["sucesso", "falha", "neutralidade"].includes(resultado)) {
      throw new TypeError(`Resultado inválido: ${resultado}.`);
    }

    const text = normalizeText(situacao);
    const motive = normalizeText(npc.motivacao || npc.temperamento);
    const identity = normalizeText(`${npc.nome} ${npc.tipoEntidade}`);
    const human = npc.tipoEntidade === "ameaca_humana";
    const elementalBehavior = npc.tipoEntidade === "criatura_paranormal"
      ? CREATURE_BEHAVIORS[normalizeElement(npc.elemento)]
      : null;
    const determinedToKill = /matar|eliminar|executar|letal/.test(motive) ||
      (human && /cultista|culto/.test(identity) && !/poupar|nao letal|capturar/.test(motive));
    const requestsCapture = /algem|prender|captur|imobiliz|conter/.test(text);
    const requestsKill = /matar|executar|eliminar|finalizar/.test(text);
    const requestsNonlethal = /ao inves|em vez|nao matar|sem matar|nao letal/.test(text);
    const unconscious = /desacordad|inconscient|desmai|incapacitad/.test(text);
    const handcuffs = findPackItem(npc, ["Algemas"]);
    const weapon = findPackItem(npc, ["Pistola", "Revólver", "Fuzil de Assalto", "Submetralhadora", "Espingarda", "Faca", "Bastão"]);
    const target = (situacao.match(/(?:homem|mulher|suspeito|suspeita|alvo|criatura|inimigo)\s+(?:desacordad[oa]|inconscient[ea]|desmai[aá]d[oa])?/i) || [])[0] || "situação descrita";
    let posture = "Avaliação da situação";
    let action;
    let targetName = target.trim();

    if (unconscious && handcuffs) {
      posture = "Contenção";
      if (requestsNonlethal || (requestsCapture && !requestsKill)) {
        action = `Use ${handcuffs} para imobilizar e vigiar o alvo inconsciente, preservando a opção de captura não letal.`;
      } else if (determinedToKill || requestsKill) {
        action = `Use ${handcuffs} para incapacitar e controlar o alvo antes de prosseguir com a intenção letal; o Mestre decide se essa intenção muda.`;
      } else {
        action = `Algeme o alvo enquanto está desacordado para impedir fuga ou reação; evite uma ação letal sem necessidade.`;
      }
    } else if (/atacar|ataque|combater|lutar/.test(text)) {
      posture = human ? "Ação coordenada" : "Instinto de combate";
      action = weapon
        ? `Use ${weapon} contra o alvo mais vulnerável, observando alcance, cobertura e aliados próximos.`
        : human
          ? "Avance apenas se houver vantagem; use cobertura e tente flanquear em vez de se expor."
          : elementalBehavior
            ? `${elementalBehavior.lutar}; adapte o alvo à situação.`
            : `Ameace o alvo mais vulnerável${npc.elemento ? ` com uma abordagem ligada a ${npc.elemento}` : ""}.`;
    } else if (/ferid|machucad|sangr|socorro|curar/.test(text) && findPackItem(npc, ["Kit de Medicina"])) {
      posture = "Primeiros socorros";
      targetName = "aliado ferido";
      action = `Use ${findPackItem(npc, ["Kit de Medicina"])} para estabilizar o aliado antes de retomar a tarefa.`;
    } else if (/fugir|recuar|esconder|ocultar/.test(text) && findPackItem(npc, ["Granada de Fumaça"])) {
      posture = "Retirada coberta";
      action = `Use ${findPackItem(npc, ["Granada de Fumaça"])} para romper a linha de visão e reposicionar o grupo.`;
    } else if (/proteger|defender|guardar/.test(text) || /proteger|guarda|defender/.test(motive)) {
      posture = "Proteção";
      action = elementalBehavior
        ? elementalBehavior.proteger
        : "Interponha-se entre a ameaça e o objetivo, priorizando cobertura e retirada segura.";
    } else if (/cultista|culto/.test(identity) && determinedToKill) {
      posture = "Determinação letal";
      action = "Pressione o objetivo até eliminar a ameaça percebida; não abandone a missão para negociar.";
    } else {
      posture = elementalBehavior?.posture || "Decisão situacional";
      action = elementalBehavior && /esconder|ocultar|embosc|furtiv/.test(text)
        ? elementalBehavior.esconder
        : motive
          ? `Priorize ${npc.motivacao || npc.temperamento}; escolha uma ação compatível com essa motivação e com os recursos disponíveis.${elementalBehavior ? ` A criatura tende a ${elementalBehavior.lutar.toLocaleLowerCase("pt-BR")}.` : ""}`
          : elementalBehavior
            ? elementalBehavior.lutar
            : "Avalie risco, objetivo e recursos; escolha uma ação coerente com a personalidade do NPC. A decisão final é do Mestre.";
    }

    const consequences = {
      sucesso: `A ação de ${npc.nome} funciona conforme planejado: ${action}`,
      falha: `${npc.nome} não consegue concluir a ação. A situação piora ou exige outra abordagem, a critério do Mestre.`,
      neutralidade: `A ação não altera significativamente a situação. ${npc.nome} mantém a posição e aguarda uma nova oportunidade.`
    };
    return {
      posturaAtual: posture,
      alvoRecomendado: targetName,
      acaoSugerida: action,
      motivacao: npc.motivacao || npc.temperamento || "Não definida",
      resultado,
      respostaResultado: resultado ? consequences[resultado] : ""
    };
  }

  function calcularRaid(npcs, dificuldade = "moderada") {
    if (!Array.isArray(npcs)) throw new TypeError("NPCs da raid precisam ser informados em uma lista.");
    const tier = RAID_LEVELS[dificuldade];
    if (!tier) throw new TypeError(`Dificuldade de raid inválida: ${dificuldade}.`);
    const team = npcs.map(npc => {
      if (!npc || typeof npc.nome !== "string" || !npc.nome.trim() || !Number.isInteger(Number(npc.nex)) || Number(npc.nex) < 0 || Number(npc.nex) > 100) {
        throw new TypeError("Cada integrante da raid precisa de nome e NEX inteiro entre 0 e 100.");
      }
      return { nome: npc.nome.trim(), nex: Number(npc.nex) };
    });
    const nexTotal = team.reduce((sum, npc) => sum + npc.nex, 0);
    const enoughNex = nexTotal >= tier.nexNecessario;
    const enoughMembers = team.length >= tier.minimoNPCs;
    const verdict = enoughNex && enoughMembers
      ? "FORÇA RECOMENDADA"
      : "REFORÇOS RECOMENDADOS";
    return {
      dificuldade,
      dificuldadeNome: tier.nome,
      nexTotal,
      nexNecessario: tier.nexNecessario,
      quantidadeNPCs: team.length,
      minimoNPCs: tier.minimoNPCs,
      veredito: verdict,
      lacunaNex: Math.max(0, tier.nexNecessario - nexTotal),
      lacunaNPCs: Math.max(0, tier.minimoNPCs - team.length),
      equipe: team,
      observacao: "Estimativa de mesa não oficial; considere também poderes, recursos, objetivos e risco do local."
    };
  }

  function calcularDanoFinal(alvo, danoBruto, tipoDano, elementoAtaque = "", exigeTesteResistencia = false) {
    if (!alvo || typeof alvo !== "object") throw new TypeError("Selecione um alvo válido.");
    const raw = Number(danoBruto);
    const damageType = String(tipoDano || "").trim();
    if (!Number.isFinite(raw) || raw < 0) throw new TypeError("O dano bruto precisa ser um número não negativo.");
    if (!damageType) throw new TypeError("Informe o tipo de dano.");
    const normalizeType = value => String(value).toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const typeKey = normalizeType(damageType);
    const immunity = (alvo.imunidades || []).some(value => normalizeType(value) === typeKey);
    const resistanceEntry = Object.entries(alvo.resistencias || {}).find(([type]) => normalizeType(type) === typeKey);
    const rd = Math.max(0, Number(alvo.rd) || 0);
    const typeResistance = resistanceEntry ? Math.max(0, Number(resistanceEntry[1]) || 0) : 0;
    const vulnerable = (alvo.vulnerabilidades || []).some(value => normalizeType(value) === typeKey);
    const afterReductions = immunity ? 0 : Math.max(0, raw - rd - typeResistance);
    const elemental = calcularInteracaoElemental(elementoAtaque, alvo.elemento);
    const elementalMultiplier = elemental.multiplicaDano ? 2 : 1;
    const finalDamage = immunity ? 0 : afterReductions * (vulnerable ? 2 : 1) * elementalMultiplier;
    const currentHP = Math.max(0, Number(alvo.pvAtual) || 0);
    return {
      alvo: alvo.nome || alvo.id || "Alvo",
      tipoDano: damageType,
      danoBruto: raw,
      rd,
      resistenciaTipo: typeResistance,
      imune: immunity,
      vulneravel: vulnerable,
      interacaoElemental: elemental,
      penalidadeResistenciaD20: exigeTesteResistencia ? elemental.penalidadeResistenciaD20 : 0,
      danoAposReducoes: afterReductions,
      danoFinal: finalDamage,
      pvAtual: currentHP,
      pvDepois: Math.max(0, currentHP - finalDamage),
      regra: immunity
        ? "Imunidade zera o dano deste tipo."
        : "RD e resistência específica são subtraídas; vulnerabilidade e opressão elemental multiplicam o dano restante."
    };
  }

  const api = Object.freeze({
    ENTITY_TYPES: Object.freeze([...ENTITY_TYPES]),
    ELEMENTS,
    ELEMENTAL_COUNTERS,
    THREAT_LEVELS,
    RAID_LEVELS,
    SessaoManager,
    calcularBalanceamento,
    gerarSugestaoTatica,
    gerarRespostaNPC,
    calcularRaid,
    calcularInteracaoElemental,
    calcularDanoFinal,
    normalizeParticipant
  });
  root.CRISTactics = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
