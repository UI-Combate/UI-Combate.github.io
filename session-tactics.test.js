"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  calcularBalanceamento,
  calcularDanoFinal,
  calcularInteracaoElemental,
  calcularRaid,
  gerarRespostaNPC,
  gerarSugestaoTatica,
  normalizeParticipant
} = require("./session-tactics.js");

test("NPC motivação and mochila survive session normalization", () => {
  const npc = normalizeParticipant({
    id: "cultista-1",
    nome: "Cultista",
    tipoEntidade: "ameaca_humana",
    motivacao: "Determinado a matar",
    mochila: ["Algemas"]
  });

  assert.equal(npc.motivacao, "Determinado a matar");
  assert.deepEqual(npc.mochila, ["Algemas"]);
});

test("lethal cultist can restrain an unconscious target before killing", () => {
  const response = gerarRespostaNPC({
    nome: "Cultista",
    tipoEntidade: "ameaca_humana",
    isNPC: true,
    motivacao: "Determinado a matar",
    mochila: ["Algemas"]
  }, "Um homem desacordado no chão; algemar para incapacitar antes de matar");

  assert.equal(response.posturaAtual, "Contenção");
  assert.match(response.acaoSugerida, /Algemas/);
  assert.match(response.acaoSugerida, /intenção letal/);
});

test("explicit nonlethal intent overrides a cultist's default lethal drive", () => {
  const response = gerarRespostaNPC({
    nome: "Cultista",
    tipoEntidade: "ameaca_humana",
    isNPC: true,
    motivacao: "Determinado a matar",
    mochila: ["Algemas"]
  }, "Algemar o homem inconsciente em vez de matar");

  assert.match(response.acaoSugerida, /captura não letal/);
});

test("NPC outcome selection returns a distinct narrative consequence", () => {
  const npc = { nome: "Guarda", tipoEntidade: "npc", isNPC: true };

  assert.match(gerarRespostaNPC(npc, "Proteger a porta", "sucesso").respostaResultado, /funciona conforme planejado/);
  assert.match(gerarRespostaNPC(npc, "Proteger a porta", "falha").respostaResultado, /não consegue concluir/);
  assert.match(gerarRespostaNPC(npc, "Proteger a porta", "neutralidade").respostaResultado, /não altera significativamente/);
});

test("raid composition accepts one high-NEX or several low-NEX NPCs, with higher minimums for hard raids", () => {
  assert.equal(calcularRaid([{ nome: "Agente A", nex: 50 }], "facil").veredito, "FORÇA RECOMENDADA");
  assert.equal(calcularRaid([
    { nome: "Agente A", nex: 15 },
    { nome: "Agente B", nex: 15 },
    { nome: "Agente C", nex: 15 }
  ], "facil").veredito, "FORÇA RECOMENDADA");
  assert.equal(calcularRaid([{ nome: "Agente A", nex: 100 }], "dificil").veredito, "REFORÇOS RECOMENDADOS");
  assert.equal(calcularRaid([
    { nome: "Agente A", nex: 55 },
    { nome: "Agente B", nex: 55 }
  ], "dificil").veredito, "FORÇA RECOMENDADA");
});

test("raid rejects invalid NEX values", () => {
  assert.throws(() => calcularRaid([{ nome: "NPC inválido", nex: 101 }], "facil"), /NEX inteiro entre 0 e 100/);
});

test("damage applies global RD and typed resistance before vulnerability", () => {
  const result = calcularDanoFinal({
    id: "vulto",
    nome: "Vulto",
    pvAtual: 50,
    rd: 2,
    resistencias: { Energia: 3 },
    vulnerabilidades: ["energia"]
  }, 20, "ENERGIA");

  assert.equal(result.danoAposReducoes, 15);
  assert.equal(result.danoFinal, 30);
  assert.equal(result.pvDepois, 20);
});

test("damage immunity overrides all other damage modifiers", () => {
  const result = calcularDanoFinal({
    id: "vulto",
    nome: "Vulto",
    pvAtual: 50,
    rd: 4,
    resistencias: { Fogo: 8 },
    vulnerabilidades: ["Fogo"],
    imunidades: ["fogo"]
  }, 30, "Fogo");

  assert.equal(result.imune, true);
  assert.equal(result.danoFinal, 0);
  assert.equal(result.pvDepois, 50);
});

test("the elemental oppression cycle follows the configured direction", () => {
  const cycle = [
    ["Morte", "Sangue"],
    ["Sangue", "Conhecimento"],
    ["Conhecimento", "Energia"],
    ["Energia", "Morte"]
  ];
  for (const [attacker, target] of cycle) {
    const result = calcularInteracaoElemental(attacker, target);
    assert.equal(result.relacao, "opressao");
    assert.equal(result.multiplicaDano, true);
    assert.equal(result.penalidadeResistenciaD20, -2);
  }
});

test("elemental oppression doubles damage after reductions and penalizes resistance tests", () => {
  const result = calcularDanoFinal({
    id: "vulto",
    nome: "Vulto",
    elemento: "Sangue",
    pvAtual: 50,
    rd: 2
  }, 12, "Energia", "Morte", true);

  assert.equal(result.danoAposReducoes, 10);
  assert.equal(result.danoFinal, 20);
  assert.equal(result.penalidadeResistenciaD20, -2);
});

test("an oppressed attack is not given an unspecified damage penalty", () => {
  const result = calcularDanoFinal({
    nome: "Alvo",
    elemento: "Morte",
    pvAtual: 50
  }, 12, "Energia", "Sangue", true);

  assert.equal(result.interacaoElemental.relacao, "oprimido");
  assert.equal(result.danoFinal, 12);
  assert.equal(result.penalidadeResistenciaD20, 0);
});

test("full NPC sheets are normalized and invalid sheet JSON shapes are rejected", () => {
  const npc = normalizeParticipant({
    id: "criatura",
    nome: "Criatura",
    tipoEntidade: "criatura_paranormal",
    atributos: { vigor: 4 },
    pericias: [{ nome: "Fortitude", bonus: 8 }],
    ataques: [{ nome: "Golpe", dano: "2d6" }],
    habilidades: [{ nome: "Rugido", descricao: "Exemplo" }],
    rituais: [{ nome: "Ritual de exemplo" }],
    movimento: 9,
    pePorTurno: 2,
    esquiva: 16,
    bloqueio: 5,
    protecao: "Colete",
    proficiencias: "Armas simples",
    resistenciasTexto: "Fogo 5"
  });

  assert.deepEqual(npc.atributos, {
    inteligencia: 0, presenca: 0, vigor: 4, forca: 0, agilidade: 0
  });
  assert.equal(npc.pericias[0].bonus, 8);
  assert.equal(npc.ataques[0].nome, "Golpe");
  assert.equal(npc.habilidades[0].nome, "Rugido");
  assert.equal(npc.rituais[0].nome, "Ritual de exemplo");
  assert.equal(npc.movimento, 9);
  assert.equal(npc.pePorTurno, 2);
  assert.equal(npc.esquiva, 16);
  assert.equal(npc.bloqueio, 5);
  assert.equal(npc.protecao, "Colete");
  assert.equal(npc.resistenciasTexto, "Fogo 5");
  assert.throws(() => normalizeParticipant({
    id: "invalido",
    nome: "Inválido",
    tipoEntidade: "npc",
    atributos: ["não é um objeto"]
  }), /Atributos precisa ser um objeto/);
  assert.throws(() => normalizeParticipant({
    id: "atributo-invalido",
    nome: "Atributo inválido",
    tipoEntidade: "npc",
    atributos: { destreza: 2 }
  }), /Atributo desconhecido/);
});

test("NPC attributes use the five canonical names and accept legacy intellecto data", () => {
  const npc = normalizeParticipant({
    id: "npc-legado",
    nome: "NPC legado",
    tipoEntidade: "npc",
    atributos: { intelecto: 3, "Presença": 2, vigor: 1, forca: 4, agilidade: 5 }
  });

  assert.deepEqual(npc.atributos, {
    inteligencia: 3, presenca: 2, vigor: 1, forca: 4, agilidade: 5
  });
});

test("elemental creatures prioritize an oppressed target and use their element-specific posture", () => {
  const allies = [
    { id: "agent-1", nome: "Sem elemento", elemento: "", lado: "grupo", ativo: true, pvAtual: 2, sanAtual: 1 },
    { id: "agent-2", nome: "Alvo de Sangue", elemento: "Sangue", lado: "grupo", ativo: true, pvAtual: 15, sanAtual: 20 }
  ];
  const enemy = { id: "death", nome: "Criatura", tipoEntidade: "criatura_paranormal", elemento: "Morte", lado: "ameaca", ativo: true };
  const suggestion = gerarSugestaoTatica(enemy, [enemy], allies, "lutar");

  assert.equal(suggestion.alvoRecomendado, "Alvo de Sangue");
  assert.equal(suggestion.posturaAtual, "Predação inevitável");
  assert.match(suggestion.acaoSugerida, /-2d20/);
});

test("creature elements choose distinct tactical prey", () => {
  const allies = [
    { id: "agent-1", nome: "Ferido", lado: "grupo", ativo: true, pvAtual: 5, sanAtual: 60 },
    { id: "agent-2", nome: "Abalado", lado: "grupo", ativo: true, pvAtual: 30, sanAtual: 10 }
  ];
  const suggestionFor = enemyList => {
    const enemy = enemyList[enemyList.length - 1];
    return gerarSugestaoTatica(enemy, enemyList, allies, "lutar");
  };
  const blood = { id: "blood", nome: "Sangue", tipoEntidade: "criatura_paranormal", elemento: "Sangue", lado: "ameaca", ativo: true };
  const knowledge = { id: "knowledge", nome: "Conhecimento", tipoEntidade: "criatura_paranormal", elemento: "Conhecimento", lado: "ameaca", ativo: true };

  assert.equal(suggestionFor([blood]).alvoRecomendado, "Ferido");
  assert.equal(suggestionFor([knowledge]).alvoRecomendado, "Abalado");
});

test("allied NPCs count toward the balancing group even when they have creature types", () => {
  const result = calcularBalanceamento([
    { id: "agent", nome: "Agente", tipoEntidade: "jogador", lado: "grupo", nex: 25 },
    { id: "ally", nome: "Criatura aliada", tipoEntidade: "criatura_paranormal", isNPC: true, lado: "grupo", nex: 35 }
  ], "normal");

  assert.equal(result.quantidadeAliados, 2);
  assert.equal(result.VD_Sugerido, 39);
});

test("balance suggestions account for the number of active hostile threats supplied", () => {
  const group = [{ id: "agent", nome: "Agente", tipoEntidade: "jogador", lado: "grupo", nex: 100 }];

  const oneThreat = calcularBalanceamento(group, "normal", { quantidadeInimigos: 1 });
  const fourThreats = calcularBalanceamento(group, "normal", { quantidadeInimigos: 4 });
  assert.equal(oneThreat.quantidadeInimigos, 1);
  assert.equal(fourThreats.quantidadeInimigos, 4);
  assert.ok(fourThreats.VD_Sugerido < oneThreat.VD_Sugerido);
});
