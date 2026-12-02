// CONFIGURAÇÃO DA CAMPANHA
// Edite este arquivo para adicionar usuários, agentes, páginas e conteúdo.
// O motor genérico fica em app.js; valores de status são mantidos no navegador.
// Personagens jogadores em AGENTES podem ter fichaUrl:"https://..."; NPCs não precisam desse link.
window.CRIS_CONFIG = {
  // Para adicionar jogadores: inclua o nome em USUARIOS_PERMITIDOS.
  // Em AGENTES, fichaUrl pode guardar o link público. No painel Mestre, leia a ficha e escolha o agente local de destino.
  // A importação consulta somente characters/{id} público no Firestore e descarta descrições textuais extensas.
  // Opcional: URL raiz do Cloudflare Worker após o deploy, por exemplo "https://cris-proxy.seu-nome.workers.dev".
  // Com o Worker definido, fichas C.R.I.S., mídias externas e a campanha publicada usam o Worker.
  // O Mestre autentica no Worker; alterações salvas no DEV e na mesa tática são enviadas automaticamente aos jogadores conectados.
  // Sem o Worker, fichas usam a chave pública abaixo e mídias são carregadas diretamente do servidor de origem.
  CRIS_API_PROXY_URL: "https://cris-campaign-proxy.ui-combate.workers.dev",
  // Fallback sem Worker: a chave de cliente é pública; restrinja-a ao domínio do Pages e à API do Firestore.
  // Para usar o Worker, configure FIREBASE_API_KEY como segredo do Cloudflare; não coloque segredos neste arquivo.
  CRIS_PUBLIC_API_KEY: "AIzaSyADXkE6U5j_hlSRxK3nfqyylmPXgUeGWsQ",
  // URLs HTTPS usadas como imagem/áudio/vídeo/modelo no DEV têm o hostname autorizado automaticamente após a sincronização do Mestre.
  // ALLOWED_ASSET_HOSTS no wrangler.jsonc continua como allowlist fixa opcional; assets locais do repositório não precisam dela.
  // O Worker aceita imagens, áudio, vídeo e modelos GLB até o limite configurado; use GLB autocontido para modelos 3D remotos.
  // Iframes/sites arbitrários e bibliotecas externas continuam sujeitos às políticas próprias do navegador e do servidor.
  // NPCs da cena podem ter rd (redução global), resistencias:{Físico:5}, vulnerabilidades:["Energia"] e imunidades:["Veneno"].
  // A calculadora zera imunidades, subtrai RD + resistência do tipo e dobra o restante em vulnerabilidades ou vantagem elemental.
  // Ciclo elemental: Morte oprime Sangue, Sangue oprime Conhecimento, Conhecimento oprime Energia, Energia oprime Morte.
  // Uma opressão dobra o dano elemental após as reduções e aplica -2d20 ao teste de resistência, quando houver.
  // NPCs usam os cinco atributos: inteligencia, presenca, vigor, forca e agilidade. Valores ausentes viram zero.
  // Fichas podem preencher pericias/ataques/habilidades (listas de objetos com nome).
  // Exemplo: ataques:[{nome:"Golpe",bonusAtaque:8,dano:"2d6",tipoDano:"físico",alcance:"curto"}].
  USUARIOS_PERMITIDOS: ["Mestre", "AgenteX", "AgenteY", "AgenteZ"],
  // A senha do Mestre é configurada como segredo MASTER_PASSWORD no Cloudflare Worker.
  PAGINA_PADRAO: "inicio",
  PROTOCOLO_ATIVO: {
    titulo: "PROTOCOLO ATIVO",
    texto: "Registre evidências, confira os sinais vitais da equipe e mantenha atenção aos detalhes que não deveriam estar aqui."
  },
  // Sessões agrupam pistas. Oculto:true esconde todas as páginas e pistas dessa sessão para jogadores.
  SESSOES: [],
  SESSION_CANVAS: {},
  HANDOUTS: [],
  SESSION_STATE: { releasedHandouts: [] },
  AGENTES: [
    { id: "agente-x", nome: "AgenteX", fichaUrl: "", pv: 12, pvMax: 15, pe: 4, peMax: 5, san: 65, sanMax: 80, condicoes: ["Machucado"], pesoAtual: 6, pesoMax: 10, inventario: [{ nome: "Pistola", quantidade: 1, peso: 1 }, { nome: "Lanterna Tática", quantidade: 1, peso: 1 }] },
    { id: "agente-y", nome: "AgenteY", fichaUrl: "", pv: 18, pvMax: 18, pe: 6, peMax: 8, san: 72, sanMax: 80, condicoes: [], pesoAtual: 4, pesoMax: 12, inventario: [{ nome: "Kit de Medicina", quantidade: 1, peso: 2 }] },
    { id: "agente-z", nome: "AgenteZ", fichaUrl: "", pv: 8, pvMax: 14, pe: 3, peMax: 5, san: 41, sanMax: 70, condicoes: ["Enlouquecendo"], pesoAtual: 5, pesoMax: 8, inventario: [{ nome: "Revólver", quantidade: 1, peso: 1 }] }
  ],
  // Participantes da cena: lado pode ser "grupo", "ameaca" ou "neutro".
  // NPCs aliados entram no cálculo; ameaças humanas/criaturas ficam no lado "ameaca".
  PARTICIPANTES_SESSAO: [
    { id: "agente-x", nome: "AgenteX", tipoEntidade: "jogador", lado: "grupo", nex: 25, pvAtual: 12, pvMax: 15, peAtual: 4, peMax: 5, sanAtual: 65, sanMax: 80, defesa: 15, iniciativa: 4 },
    { id: "agente-y", nome: "AgenteY", tipoEntidade: "jogador", lado: "grupo", nex: 25, pvAtual: 18, pvMax: 18, peAtual: 6, peMax: 8, sanAtual: 72, sanMax: 80, defesa: 17, iniciativa: 2 },
    { id: "agente-z", nome: "AgenteZ", tipoEntidade: "jogador", lado: "grupo", nex: 25, pvAtual: 8, pvMax: 14, peAtual: 3, peMax: 5, sanAtual: 41, sanMax: 70, defesa: 13, iniciativa: 6 },
    {
      id: "cultista-01", nome: "Cultista", tipoEntidade: "ameaca_humana", lado: "ameaca", isNPC: true,
      nex: 20, pvAtual: 18, pvMax: 18, peAtual: 0, peMax: 0, sanAtual: 0, sanMax: 0,
      defesa: 14, iniciativa: 3, descricao: "Ficha humana caseira de demonstração; ajuste à sua campanha.",
      atributos: { inteligencia: 1, presenca: 1, vigor: 2, forca: 2, agilidade: 2 },
      pericias: [{ nome: "Pontaria", bonus: 5 }, { nome: "Furtividade", bonus: 5 }],
      ataques: [{ nome: "Pistola", bonusAtaque: 5, dano: "1d10", tipoDano: "balístico", alcance: "curto" }],
      habilidades: [{ nome: "Ordem do culto", descricao: "Mantém a intenção da missão sob pressão; efeito narrativo de exemplo." }],
      motivacao: "Determinado a matar; pode conter um alvo antes de concluir a missão.",
      mochila: ["Pistola", "Granada de Fumaça", "Kit de Medicina", "Algemas"]
    },
    {
      id: "criatura-01", nome: "Vulto", tipoEntidade: "criatura_paranormal", lado: "ameaca", isNPC: true,
      elemento: "Morte", nex: 25, vd: 40, pvAtual: 40, pvMax: 40, peAtual: 0, peMax: 0, sanAtual: 0, sanMax: 0,
      defesa: 16, iniciativa: 5, rd: 0, descricao: "Ficha de exemplo preenchida pelo Mestre.",
      atributos: { inteligencia: 1, presenca: 2, vigor: 3, forca: 3, agilidade: 2 },
      pericias: [{ nome: "Fortitude", bonus: 8 }],
      ataques: [{ nome: "Investida", bonusAtaque: 8, dano: "2d6", tipoDano: "físico", alcance: "curto" }],
      habilidades: [{ nome: "Passo silencioso", descricao: "Ajuste o efeito e a DT conforme a ficha da sua campanha." }]
    }
  ],
  // Página de texto: { id:"arquivo", tipo:"texto", titulo:"Arquivo", conteudo:"<p>Texto...</p>", bloqueio:null }
  // Texto protegido: acrescente bloqueio:{ tipo:"senha", senha:"chave", dica:"Dica" }.
  // Para sequência 3x3: bloqueio:{ tipo:"cliques_sequencia", zonas:["topo-esquerda","centro","baixo-direita"] }
  // Restrição nominal: bloqueio:{ tipo:"restrito_usuarios", permitidos:["Mestre","AgenteX"] }
  // Classifique páginas e pistas com sessao:"Sessão 01". O DEV agrupa páginas por sessão e permite editar cada item.
  // Marque oculto:true em uma página ou pista para removê-la da visualização dos jogadores até o Mestre reexibi-la.
  // Para ocultar uma informação até o Mestre revelar no DEV: informacoes:[{id:"pista",titulo:"Pista",conteudo:"<p>...</p>",oculto:true}].
  // A mesma flag oculto:true funciona em blocos, hotspots, pontosInterativos, elementos/zones de física e tokens mapa_3d.
  // Pontos visuais: hotspots em imagem/modelo guardam x/y ou coordenadas 3D; use marcadorOculto:true para deixar o clique invisível.
  // Em qualquer tipo de página, pontosInterativos:[{id:"ponto-1",titulo:"Examinar",marcadorOculto:true,acao:{tipo:"pagina",pagina:"outra-pista"}}]
  // pode mostrar uma mensagem ou abrir qualquer outra página, inclusive do mesmo tipo. A resolução do telefone usa acaoAoAcertar.
  // O progresso de revelação é salvo localmente e sincroniza abas deste navegador.
  // Para usar um áudio real em um bloco log: { tipo:"log", titulo:"Transcrição", src:"./audios/transcricao.mp3", texto:"..." }.
  // Coloque o arquivo de áudio na pasta indicada (mp3, wav, ogg ou formato compatível com o navegador).
  // Modelo 3D: { id:"reliquia", tipo:"modelo3d", titulo:"Relíquia", modelo:"https://.../modelo.glb", modeloMobile:"./modelos/reliquia-mobile.glb", hotspots:[], bloqueio:null }.
  // Modelos GLB e seus arquivos de mídia usam o Worker quando configurado e o hostname de origem estiver na allowlist.
  // O exemplo "reliquia" abaixo usa um GLB público de demonstração e aceita órbita/zoom.
  // Site com puzzle: configure paginaAoResolver:"reliquia" e, ao resolver, envie window.parent.postMessage({type:"cris:puzzle-solved"},"*").
  // Mapa 3D: tokens usam x/z na grade, lanterna.ativa/excecaoBlecaute e vídeo opcional .webm/.mp4.
  // Um token pode usar imagem:"./tokens/agente.png" e imagemAltura:1.45; PNGs ficam sempre voltados para a câmera.
  // Piso do mapa: piso:{modo:"tile"|"mapa",imagem:"./mapas/piso.png",celulas:[{gx:2,gz:3,imagem:"./mapas/lama.png"}]}.
  // Estruturas: paredes:[{id:"parede-1",x:0.5,z:1.5,orientacao:"x"|"z",tipo:"parede"|"porta"|"janela",aberta:false,altura:2.4,imagem:"./mapas/parede.png",fundoPreto:0.15}].
  // Paredes/portas fechadas e props3d com impactaLuz:true bloqueiam luz; porta aberta e janela deixam a luz passar.
  // Iluminações usam excecaoBlecaute:true para permanecerem ativas quando page.blecaute estiver ligado.
  // Névoa persistente: nevoa:{ativa:true,tipo:"baixa"|"espessa",cor:"#87938b",densidade:0.025,altura:0.65}.
  // Fumaças pontuais removíveis pelo Mestre: fumacas:[{id:"granada-1",x:2,z:-1,raio:1.8,altura:0.8,cor:"#a3aaa1"}].
  PAGINAS: [
    {
      id: "inicio",
      tipo: "texto",
      titulo: "TERMINAL DE INVESTIGAÇÃO",
      subtitulo: "NÚCLEO DE OPERAÇÕES // ACESSO AUTORIZADO",
      conteudo: "<p>Bem-vindo ao S.I.O.R., <strong>{{usuario}}</strong>.</p><p>Sistema Integrado da Ordo Realitas // Selecione um arquivo no índice para consultar os materiais da investigação. Dados de agentes sincronizam entre abas deste navegador.</p><div class=\"callout\">{{PROTOCOLO_ATIVO}}</div>",
      blocos: [
        { tipo: "log", titulo: "TRANSCRIÇÃO // GRAVAÇÃO 07", duracao: "00:18", texto: "«A porta estava trancada por dentro. Mesmo assim, ouvimos alguém chamar nosso nome do corredor.»" },
        { tipo: "imagem", titulo: "EVIDÊNCIA FOTOGRÁFICA // 01", src: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1200&q=80", alt: "Floresta escura sob neblina", legenda: "Localização aproximada: Estrada municipal 13 // 02:14" }
      ],
      informacoes: [{ id: "adendo-lacrado", titulo: "ADENDO LACRADO // MESTRE", conteudo: "<p>As marcas no batente foram feitas antes da equipe chegar. O relatório oficial omitiu esse detalhe.</p>", oculto: true }],
      bloqueio: null
    },
    {
      id: "relatorio-ocorrencia",
      tipo: "relatorio",
      titulo: "RELATÓRIO DE OCORRÊNCIA // 014-B",
      subtitulo: "CLASSIFICAÇÃO: RESTRITO",
      conteudo: "<p><strong>LOCAL:</strong> Fazenda Santa Águeda, km 42.</p><p><strong>RESUMO:</strong> Equipe de busca encontrou sinais de luta na residência. Nenhuma vítima localizada. Moradores relatam ruídos de arranhões vindos do porão após o pôr do sol.</p><p><strong>OBSERVAÇÃO:</strong> As marcas na porta foram feitas do lado de dentro.</p>",
      bloqueio: { tipo: "senha", senha: "santaagueda", dica: "O nome da fazenda, sem espaços." }
    },
    {
      id: "porao",
      tipo: "texto",
      titulo: "CÂMARA SUBTERRÂNEA",
      subtitulo: "ACESSO RECUPERADO // EVIDÊNCIA NOVA",
      conteudo: "<p>O mecanismo cede com um estalo. Degraus estreitos descem até uma câmara de pedra. No chão, há marcas recentes arrastando-se até uma parede coberta de símbolos.</p>",
      bloqueio: { tipo: "senha", senha: "santaagueda", dica: "O nome da fazenda, sem espaços. A chave física também libera este arquivo." }
    },
    {
      id: "mapa-subsolo",
      tipo: "mapa_interativo",
      titulo: "PLANTA // SUBSOLO",
      subtitulo: "CLIQUE NAS ÁREAS SINALIZADAS",
      imagem: "https://images.unsplash.com/photo-1519608487953-e999c86e7455?auto=format&fit=crop&w=1600&q=85",
      alt: "Mapa noturno de uma região rural",
      hotspots: [
        { x: 28, y: 58, titulo: "ENTRADA LATERAL", acao: { tipo: "mensagem", texto: "A terra está remexida. Há marcas recentes de botas levando ao bosque." } },
        { x: 72, y: 37, titulo: "ESTRUTURA ANEXA", acao: { tipo: "mensagem", texto: "O cadeado foi rompido por dentro. O metal ainda está morno." } }
      ],
      bloqueio: { tipo: "cliques_sequencia", zonas: ["topo-esquerda", "centro", "baixo-direita"] }
    },
    {
      id: "reliquia",
      tipo: "modelo3d",
      titulo: "EVIDÊNCIA // RELÍQUIA 09",
      subtitulo: "INSPECIONE O OBJETO // ARRASTE PARA ROTACIONAR",
      modelo: "https://modelviewer.dev/shared-assets/models/Astronaut.glb",
      hotspots: [],
      bloqueio: null
    },
    {
      id: "mapa-3d",
      tipo: "mapa_3d",
      titulo: "CENA TÁTICA // GALPÃO",
      subtitulo: "MESTRE: ARRASTE OS TOKENS PARA POSICIONÁ-LOS",
      largura: 820,
      altura: 520,
      grade: { largura: 14, profundidade: 10, tamanho: 1 },
      blecaute: false,
      piso: { modo: "tile", imagem: "", celulas: [] },
      paredes: [],
      props3d: [],
      nevoa: { ativa: false, tipo: "baixa", cor: "#87938b", densidade: 0.025, altura: 0.65 },
      fumacas: [],
      iluminacoes: [
        { id: "luz-central", tipo: "ambiente", x: 0, z: 0, altura: 2.8, cor: "#d0d5aa", intensidade: 1.2, alcance: 5 },
        { id: "foco-corredor", tipo: "feixe", x: 5, z: -2, altura: 1.7, cor: "#f1d38a", intensidade: 2.5, alcance: 6, angulo: 0.48, direcao: 3.14 }
      ],
      tokens: [
        { participanteId: "agente-x", x: -3, z: 2, cor: "#79b58a", luzRaio: 2.4, lanterna: { ativa: true, direcao: 0.5, alcance: 6, angulo: 0.55 } },
        { participanteId: "agente-y", x: -2, z: 3, cor: "#8ba6cf", luzRaio: 1.8 },
        { participanteId: "agente-z", x: -4, z: 3, cor: "#bd8fc7", luzRaio: 1.4 },
        { participanteId: "cultista-01", x: 3, z: -1, cor: "#c27b68", luzRaio: 1.1, lanterna: { ativa: false, direcao: 3.14, alcance: 5, angulo: 0.65 } },
        { id: "vulto-oculto", participanteId: "criatura-01", nome: "Presença não identificada", oculto: true, x: 4, z: 2, cor: "#8f5365", luzRaio: 0.5, video: "" }
      ],
      bloqueio: null
    },
    {
      id: "mesa-do-delegado",
      tipo: "fisica_interativa",
      titulo: "MESA DE TRABALHO // SALA 03",
      subtitulo: "ARRASTE AS EVIDÊNCIAS. O QUE SE ENCAIXA NA FECHADURA?",
      largura: 820,
      altura: 470,
      elementos: [
        { id: "chave", rotulo: "CHAVE", tipo: "retangulo", x: 150, y: 190, largura: 88, altura: 30, cor: "#c5a35b", acaoAoEncostar: "porao" },
        { id: "papel", rotulo: "NOTA", tipo: "retangulo", x: 330, y: 115, largura: 145, altura: 94, cor: "#d4c8a4", conteudoTexto: "«Sob o relógio, onde o tempo parou.»" },
        { id: "moeda", rotulo: "SÍMBOLO", tipo: "circulo", x: 560, y: 190, raio: 32, cor: "#8d332d", conteudoTexto: "Um símbolo irregular, gravado na moeda: uma espiral que termina em três riscos." }
      ],
      zonas: [
        { id: "fechadura", rotulo: "FECHADURA", x: 665, y: 315, largura: 105, altura: 74, aceita: "chave", acao: { tipo: "mensagem", texto: "A chave gira. Do outro lado, um mecanismo pesado começa a se mover." } }
      ],
      bloqueio: null
    }
  ]
};
