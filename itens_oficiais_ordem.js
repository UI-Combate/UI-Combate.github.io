(function (root) {
  "use strict";

  // Catálogo auxiliar com nomes e descrições resumidas para uso na mesa.
  // Alcance/dano numéricos devem ser consultados na ficha ou no livro oficial.
  const itens = [
    { id: "pistola", nome: "Pistola", categoria: "Arma", alcance: "curto", efeito: "Arma de fogo compacta para combate próximo." },
    { id: "revolver", nome: "Revólver", categoria: "Arma", alcance: "curto", efeito: "Arma de fogo confiável, adequada a um disparo preciso." },
    { id: "fuzil-de-assalto", nome: "Fuzil de Assalto", categoria: "Arma", alcance: "médio", efeito: "Arma de fogo para manter pressão em uma linha de tiro." },
    { id: "submetralhadora", nome: "Submetralhadora", categoria: "Arma", alcance: "curto", efeito: "Arma de fogo compacta para rajadas em curta distância." },
    { id: "faca", nome: "Faca", categoria: "Arma", alcance: "corpo a corpo", efeito: "Arma leve para combate corpo a corpo." },
    { id: "bastao", nome: "Bastão", categoria: "Arma", alcance: "corpo a corpo", efeito: "Arma contundente para afastar ou conter um alvo." },
    { id: "espingarda", nome: "Espingarda", categoria: "Arma", alcance: "curto", efeito: "Arma de fogo de alto impacto em curta distância." },
    { id: "granada-fragmentacao", nome: "Granada de Fragmentação", categoria: "Explosivo", alcance: "arremesso", efeito: "Explosivo de área; evite aliados próximos e use cobertura." },
    { id: "granada-fumaca", nome: "Granada de Fumaça", categoria: "Tático", alcance: "arremesso", efeito: "Cria uma cortina de fumaça para ocultar movimento ou retirada." },
    { id: "granada-atordoamento", nome: "Granada de Atordoamento", categoria: "Tático", alcance: "arremesso", efeito: "Dispositivo de distração e desorientação em área." },
    { id: "kit-medicina", nome: "Kit de Medicina", categoria: "Equipamento", alcance: "adjacente", efeito: "Permite prestar primeiros socorros a um aliado." },
    { id: "colete-leve", nome: "Colete Leve", categoria: "Proteção", alcance: "pessoal", efeito: "Proteção vestível; consulte a ficha para os valores aplicáveis." },
    { id: "colete-pesado", nome: "Colete Pesado", categoria: "Proteção", alcance: "pessoal", efeito: "Proteção reforçada; consulte a ficha para os valores aplicáveis." },
    { id: "lanterna-tatica", nome: "Lanterna Tática", categoria: "Equipamento", alcance: "pessoal", efeito: "Ilumina uma área escura para facilitar a identificação de alvos." },
    { id: "algemas", nome: "Algemas", categoria: "Equipamento", alcance: "adjacente", efeito: "Contém um alvo imobilizado ou rendido." },
    { id: "pe-de-cabra", nome: "Pé de Cabra", categoria: "Equipamento", alcance: "corpo a corpo", efeito: "Ferramenta para alavancar ou forçar passagens." },
    { id: "corda", nome: "Corda", categoria: "Equipamento", alcance: "variável", efeito: "Auxilia em escalada, contenção ou travessia." },
    { id: "silenciador", nome: "Silenciador", categoria: "Acessório", alcance: "arma compatível", efeito: "Acessório para reduzir o ruído de um disparo compatível." },
    { id: "mira-laser", nome: "Mira Laser", categoria: "Acessório", alcance: "arma compatível", efeito: "Auxilia a apontar uma arma compatível." }
  ].map(item => Object.freeze({
    ...item,
    dano: item.categoria === "Arma" ? "Consultar ficha oficial" : "—"
  }));

  const api = Object.freeze({ ITENS: Object.freeze(itens) });
  root.CRISItensOficiais = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
