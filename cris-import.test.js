"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { decodeFirestoreFields, fetchPublicSheet, mapPublicCharacter, parsePublicCrisUrl } = require("./cris-import.js");

const string = stringValue => ({ stringValue });
const integer = integerValue => ({ integerValue: String(integerValue) });
const map = fields => ({ mapValue: { fields } });
const array = values => ({ arrayValue: { values } });

function firestoreFixture(overrides = {}) {
  return {
    name: string("Ficha de teste"),
    player: string("Jogador de teste"),
    backgroundName: string("Acadêmico"),
    className: string("Especialista"),
    nex: string("5%"),
    currentPv: integer(17), maxPv: integer(17),
    currentPe: integer(5), maxPe: integer(5),
    currentSan: integer(16), maxSan: integer(16),
    evade: integer(11), movement: integer(9),
    currentLoad: integer(1), maxLoad: integer(15),
    attributes: map({ dex: integer(2), str: integer(1), pre: integer(3), int: integer(4), con: integer(2) }),
    skills: array([map({
      name: string("Investigação"),
      bonus: integer(5),
      otherBonus: { doubleValue: -1 },
      trainingDegree: string("treinado"),
      description: string("Texto de regra deve ser descartado.")
    })]),
    attacks: array([map({ name: string("Ataque de teste"), damage: string("1d6"), description: string("Não importar.") })]),
    powers: array([map({ name: string("Habilidade de teste"), cost: integer(1), effectText: string("Não importar.") })]),
    rituals: array([map({ name: string("Ritual de teste"), dt: integer(15), description: string("Não importar.") })]),
    inventory: array([map({ itemName: string("Item de teste"), quantity: integer(2), weight: integer(1), description: string("Não importar.") })]),
    ...overrides
  };
}

test("public C.R.I.S. URL validation accepts only the expected HTTPS profile route", () => {
  assert.deepEqual(parsePublicCrisUrl("https://crisordemparanormal.com/agente/abc-123"), {
    id: "abc-123",
    url: "https://crisordemparanormal.com/agente/abc-123"
  });
  assert.throws(() => parsePublicCrisUrl("http://crisordemparanormal.com/agente/abc"), /HTTPS/);
  assert.throws(() => parsePublicCrisUrl("https://crisordemparanormal.com.evil.test/agente/abc"), /HTTPS/);
  assert.throws(() => parsePublicCrisUrl("https://crisordemparanormal.com/admin/abc"), /formato/);
});

test("Firestore decoding maps only sheet values and omits rule descriptions", () => {
  const profile = mapPublicCharacter(decodeFirestoreFields(firestoreFixture()), {
    id: "abc-123",
    url: "https://crisordemparanormal.com/agente/abc-123"
  });

  assert.equal(profile.nome, "Ficha de teste");
  assert.equal(profile.nex, 5);
  assert.equal(profile.pvAtual, 17);
  assert.deepEqual(profile.atributos, { forca: 1, agilidade: 2, inteligencia: 4, presenca: 3, vigor: 2 });
  assert.deepEqual(profile.pericias, [{ nome: "Investigação", atributo: "", bonus: 4, treinamento: "treinado" }]);
  assert.deepEqual(profile.ataques, [{ nome: "Ataque de teste", damage: "1d6" }]);
  assert.deepEqual(profile.habilidades, [{ nome: "Habilidade de teste", cost: 1 }]);
  assert.deepEqual(profile.rituais, [{ nome: "Ritual de teste", dt: 15 }]);
  assert.deepEqual(profile.inventario, [{ nome: "Item de teste", quantidade: 2, peso: 1 }]);
  assert.equal(JSON.stringify(profile).includes("Texto de regra"), false);
  assert.equal(JSON.stringify(profile).includes("Não importar"), false);
});

test("public reader requests only the referenced Firestore character document", async () => {
  let requestUrl = "";
  let requestOptions;
  const profile = await fetchPublicSheet("https://crisordemparanormal.com/agente/abc-123", "client-key", async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return { ok: true, status: 200, json: async () => ({ fields: firestoreFixture() }) };
  });

  assert.match(requestUrl, /documents\/characters\/abc-123\?key=client-key$/);
  assert.equal(requestOptions.method, "GET");
  assert.equal(requestOptions.credentials, "omit");
  assert.equal(profile.id, "abc-123");
});

test("public reader can use the configured Worker without exposing the Firebase key in the browser request", async () => {
  let requestUrl = "";
  let requestOptions;
  const profile = await fetchPublicSheet(
    "https://crisordemparanormal.com/agente/abc-123",
    "",
    async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return { ok: true, status: 200, json: async () => ({ fields: firestoreFixture() }) };
    },
    "https://cris-proxy.example.workers.dev"
  );

  assert.equal(requestUrl, "https://cris-proxy.example.workers.dev/api/cris-sheet?id=abc-123");
  assert.equal(requestOptions.credentials, "omit");
  assert.equal(profile.id, "abc-123");
});

test("Worker URL validation accepts local development and rejects insecure remote URLs", () => {
  const { normalizeProxyBase } = require("./cris-import.js");

  assert.equal(normalizeProxyBase("http://localhost:8787/"), "http://localhost:8787");
  assert.throws(() => normalizeProxyBase("http://proxy.example.test"), /HTTPS/);
  assert.throws(() => normalizeProxyBase("https://proxy.example.test/path"), /raiz/);
});

test("private sheets and missing required status values fail without producing a profile", () => {
  assert.throws(() => mapPublicCharacter(decodeFirestoreFields(firestoreFixture({ private: { booleanValue: true } })), {
    id: "private",
    url: "https://crisordemparanormal.com/agente/private"
  }), /privada/);
  assert.throws(() => mapPublicCharacter(decodeFirestoreFields(firestoreFixture({ maxPv: undefined })), {
    id: "incomplete",
    url: "https://crisordemparanormal.com/agente/incomplete"
  }), /maxPv/);
});
