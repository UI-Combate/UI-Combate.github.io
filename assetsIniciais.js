(function () {
  "use strict";

  function texture(id, title, base, accent, pattern) {
    const patterns = {
      cracked: `<path d="M12 8l12 15-8 12 13 14-9 13M24 23l-9 5m14 7 11-6m-20 8-8 8" fill="none" stroke="${accent}" stroke-width="3"/><circle cx="47" cy="17" r="2" fill="${accent}"/>`,
      wet: `<path d="M5 14h36M17 29h30M3 47h28" stroke="${accent}" stroke-width="2" opacity=".8"/><path d="M12 10l-3 9m30 7-4 12M25 42l-2 8" stroke="#d1d8d1" stroke-width="2" opacity=".45"/>`,
      checker: `<path d="M0 0h24v24H0zm24 24h24v24H24z" fill="${accent}" opacity=".72"/><path d="M24 0h24v24H24zM0 24h24v24H0z" fill="#141916"/>`,
      grate: `<path d="M4 4h40v40H4zM4 14h40M4 24h40M4 34h40M14 4v40M24 4v40M34 4v40" fill="none" stroke="${accent}" stroke-width="3"/><circle cx="24" cy="24" r="5" fill="#080b09"/>`,
      sigil: `<circle cx="24" cy="24" r="18" fill="none" stroke="${accent}" stroke-width="2"/><path d="M24 8l5 13 13 3-13 4-5 14-5-14-13-4 13-3z" fill="none" stroke="${accent}" stroke-width="2"/><circle cx="24" cy="24" r="4" fill="${accent}"/>`,
      brick: `<path d="M0 0h48v24H0zm-24 24h48v24h-48zm48 0h48v24H24z" fill="none" stroke="${accent}" stroke-width="3"/><path d="M22 0v24m28 0v24" stroke="${accent}" stroke-width="2"/>`,
      tile: `<path d="M0 0h48v48H0z" fill="none" stroke="${accent}" stroke-width="3"/><path d="M5 5h38v38H5z" fill="none" stroke="${accent}" opacity=".5" stroke-width="2"/><path d="M8 16h7m20 19 6-7" stroke="#6b554e" stroke-width="3"/>`,
      concrete: `<path d="M8 0v48M30 0v48M0 17h48M0 38h48" stroke="${accent}" stroke-width="2"/><path d="M11 8l5 3m17 24 6-5" stroke="#111512" stroke-width="3"/>`,
      wood: `<path d="M0 12h48M0 25h48M0 38h48" stroke="${accent}" stroke-width="3"/><path d="M8 2v10m29 0v13M18 25v13m23 0v10" stroke="#171512" stroke-width="2"/>`
    };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" fill="${base}"/>${patterns[pattern]}</svg>`;
    return { id, titulo: title, imagem: `data:image/svg+xml,${encodeURIComponent(svg)}` };
  }

  window.CRIS_ASSETS_INICIAIS = {
    pisos: [
      texture("concreto-rachado", "Concreto rachado / sujo", "#3b403b", "#202521", "cracked"),
      texture("asfalto-molhado", "Asfalto molhado", "#171d1b", "#4b5c58", "wet"),
      texture("piso-xadrez", "Piso xadrez encardido", "#55544b", "#b3ad98", "checker"),
      texture("grades-ferro", "Grades de ferro / bueiro", "#343b37", "#858c83", "grate"),
      texture("pedras-rituais", "Pedras rituais com símbolos", "#37352e", "#8a7952", "sigil")
    ],
    paredes: [
      texture("tijolos-desgastados", "Tijolos aparentes desgastados", "#633d32", "#a46d58", "brick"),
      texture("azulejos-hospital", "Azulejos quebrados de hospital", "#81877c", "#b8bbaa", "tile"),
      texture("concreto-bunker", "Concreto armado com piche", "#414542", "#656c66", "concrete"),
      texture("madeira-podre", "Madeira podre", "#45392d", "#80694f", "wood")
    ],
    props: [
      { id: "altar", titulo: "Altar ritualístico de pedra", impactaLuz: true, emiteLuz: false },
      { id: "caixas", titulo: "Caixas / engradados", impactaLuz: true, emiteLuz: false },
      { id: "velas", titulo: "Velas no chão", impactaLuz: false, emiteLuz: true },
      { id: "sarcofago", titulo: "Sarcófago / urna ocultista", impactaLuz: true, emiteLuz: false },
      { id: "entulho", titulo: "Lixeira metálica / entulho", impactaLuz: true, emiteLuz: false }
    ]
  };
})();
