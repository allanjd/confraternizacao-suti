/**
 * Constantes e dados iniciais da Confraternização da Equipe SUTI.
 */

export const IS_HOMOLOG =
  typeof window !== 'undefined' && /\/homolog(\/|$)/.test(window.location.pathname);
export const MAX_CAPACITY = 35;
export const COLLEAGUE_COUNT = 28;
export const COMPANION_PRICE = 45.0;
export const DEFAULT_ORGANIZER_PIN = '1234';
export const STORAGE_KEY = IS_HOMOLOG
  ? 'suti_confraternizacao_state_homolog_v1'
  : 'suti_confraternizacao_state_v1';
export const SESSION_STORAGE_KEY = IS_HOMOLOG
  ? 'suti_confraternizacao_session_homolog_v1'
  : 'suti_confraternizacao_session_v1';

export const ATTENDANCE = Object.freeze({
  UNANSWERED: 'sem_resposta',
  YES: 'vou',
  NO: 'nao_vou',
});

export const COMPANION_STATUS = Object.freeze({
  NONE: 'sem_acompanhante',
  AWAITING_PAYMENT: 'aguardando_pagamento',
  PAID: 'pago',
  WAITLIST: 'fila_de_espera',
  CANCELLED: 'cancelado',
});

/**
 * Formata o TxID único e curto de cada colaborador: FESTA01 .. FESTA28.
 * @param {number} index - Número de 1 a 28
 * @returns {string}
 */
export function formatTxId(index) {
  return `FESTA${String(index).padStart(2, '0')}`;
}

/**
 * Lista pré-cadastrada editável dos 28 colaboradores prioritários e isentos da equipe SUTI.
 * O organizador pode editar nomes e e-mails institucionais diretamente no Modo Organizador.
 */
export const DEFAULT_COLLEAGUES_SEED = [
  { id: 1, name: 'Ana Paula Silva', email: 'ana.silva@suti.gov.br' },
  { id: 2, name: 'Bruno Henrique Costa', email: 'bruno.costa@suti.gov.br' },
  { id: 3, name: 'Camila Ferreira Souza', email: 'camila.souza@suti.gov.br' },
  { id: 4, name: 'Daniel Augusto Lima', email: 'daniel.lima@suti.gov.br' },
  { id: 5, name: 'Eduarda Martins Rocha', email: 'eduarda.rocha@suti.gov.br' },
  { id: 6, name: 'Felipe Almeida Santos', email: 'felipe.santos@suti.gov.br' },
  { id: 7, name: 'Gabriela Oliveira Pereira', email: 'gabriela.pereira@suti.gov.br' },
  { id: 8, name: 'Henrique Carvalho Gomes', email: 'henrique.gomes@suti.gov.br' },
  { id: 9, name: 'Isabela Ribeiro Mendes', email: 'isabela.mendes@suti.gov.br' },
  { id: 10, name: 'João Pedro Araújo', email: 'joao.araujo@suti.gov.br' },
  { id: 11, name: 'Karina Nascimento Dias', email: 'karina.dias@suti.gov.br' },
  { id: 12, name: 'Lucas Rodrigues Barbosa', email: 'lucas.barbosa@suti.gov.br' },
  { id: 13, name: 'Mariana Teixeira Cardoso', email: 'mariana.cardoso@suti.gov.br' },
  { id: 14, name: 'Nathan Vieira Correia', email: 'nathan.correia@suti.gov.br' },
  { id: 15, name: 'Olívia Castro Moreira', email: 'olivia.moreira@suti.gov.br' },
  { id: 16, name: 'Paulo César Nogueira', email: 'paulo.nogueira@suti.gov.br' },
  { id: 17, name: 'Rafaela Duarte Azevedo', email: 'rafaela.azevedo@suti.gov.br' },
  { id: 18, name: 'Rodrigo Monteiro Freitas', email: 'rodrigo.freitas@suti.gov.br' },
  { id: 19, name: 'Sabrina Lopes Cavalcanti', email: 'sabrina.cavalcanti@suti.gov.br' },
  { id: 20, name: 'Thiago Borges Pinto', email: 'thiago.pinto@suti.gov.br' },
  { id: 21, name: 'Vanessa Rezende Moura', email: 'vanessa.moura@suti.gov.br' },
  { id: 22, name: 'Vinícius Andrade Farias', email: 'vinicius.farias@suti.gov.br' },
  { id: 23, name: 'Wagner Peixoto Batista', email: 'wagner.batista@suti.gov.br' },
  { id: 24, name: 'Yasmin Queiroz Tavares', email: 'yasmin.tavares@suti.gov.br' },
  { id: 25, name: 'André Luiz Siqueira', email: 'andre.siqueira@suti.gov.br' },
  { id: 26, name: 'Beatriz Fonseca Aguiar', email: 'beatriz.aguiar@suti.gov.br' },
  { id: 27, name: 'Carlos Eduardo Ramos', email: 'carlos.ramos@suti.gov.br' },
  { id: 28, name: 'Débora Santana Machado', email: 'debora.machado@suti.gov.br' },
];

export const DEFAULT_CONFIG = Object.freeze({
  eventTitle: 'Confraternização da Equipe SUTI',
  eventSubtitle: 'Lista oficial de presença e controle dinâmico de vagas',
  eventDate: 'Quinta-feira, 17/12',
  eventLocation: 'Gourmet 02 · Residencial Parque Pantanal 3, Jd. Aclimação, Cuiabá',
  organizerContact: 'Organização da Equipe SUTI',
  organizerPin: DEFAULT_ORGANIZER_PIN,
  pixKey: 'confraternizacao.suti@exemplo.gov.br',
  pixReceiverName: 'EQUIPESUTI',
  pixReceiverCity: 'CUIABA',
  backendUrl: 'https://script.google.com/macros/s/AKfycbyAw5wsFYhdFWPZCY0_hk92hleTbZ_0kVp2p8kMul6obgQLCQPM6J2z1-kbIBQwurdWeQ/exec',
  requireEmailOtp: false,
  extraCompanionCooldownHours: 23,
});

export const DEFAULT_AWARDS_CATEGORIES = [
  {
    id: 'cat_1',
    emoji: '🔍',
    title: 'Troféu Google (Oráculo da SUTI)',
    description: 'Quando ninguém sabe onde está o erro, encontra a resposta em segundos.',
  },
  {
    id: 'cat_2',
    emoji: '🛡️',
    title: 'Troféu Firewall (Guardião Supremo do GLPI)',
    description: 'Nenhuma demanda sem chamado aberto passa pela sua barreira.',
  },
  {
    id: 'cat_3',
    emoji: '⚡',
    title: 'Troféu Processador (Núcleo Multi-Thread)',
    description: 'Roda dez projetos, três reuniões e um chamado crítico ao mesmo tempo sem travar.',
  },
  {
    id: 'cat_4',
    emoji: '👻',
    title: 'Troféu Erro 404 (Entidade Fantasma)',
    description: 'Mestre do modo furtivo: some do radar e reaparece quando ninguém espera, pronto para a missão.',
  },
  {
    id: 'cat_5',
    emoji: '📞',
    title: 'Troféu Alô, SUTI? (Guardião do Ramal)',
    description: 'Sempre na linha de frente atendendo, orientando e resolvendo com agilidade no HelpDesk.',
  },
  {
    id: 'cat_6',
    emoji: '⌨️',
    title: 'Troféu sudo Contestador (Especialista em Override)',
    description: 'Abre um pull request até para as ideias da chefia, com argumentos e espírito de equipe.',
  },
  {
    id: 'cat_7',
    emoji: '🎥',
    title: 'Troféu Google Meet (Senhor das Videoconferências)',
    description: 'Campeão de chamadas no Meet: sempre tem um link pronto e a clássica pergunta: Estão me ouvindo?',
  },
  {
    id: 'cat_8',
    emoji: '☕',
    title: 'Troféu Java (Entidade Movida a Cafeína)',
    description: 'Enquanto os servidores precisam de energia elétrica, seu combustível oficial é o café.',
  },
  {
    id: 'cat_9',
    emoji: '⏰',
    title: 'Troféu 24/7 (Sentinela Ininterrupta)',
    description: 'Sempre conectado e pronto para ajudar. Até hoje ninguém encontrou seu botão de desligar.',
  },
  {
    id: 'cat_10',
    emoji: '😂',
    title: 'Troféu GIF & Meme (Mestre do Caos Cômico)',
    description: 'Tem uma figurinha, meme ou GIF para qualquer situação. Seu acervo é patrimônio da SUTI.',
  },
  {
    id: 'cat_11',
    emoji: '📑',
    title: 'Troféu SIGADOC (Arquimago dos Processos)',
    description: 'Domina despachos, assinaturas e tramitações. Nenhum processo se perde sob sua supervisão.',
  },
  {
    id: 'cat_12',
    emoji: '🔗',
    title: 'Troféu Bluetooth (Conector Supremo de Equipes)',
    description: 'Conhece todo mundo e consegue realizar um pareamento com praticamente qualquer setor da SEDUC.',
  },
];

export function createInitialAwardsState() {
  return {
    votingOpen: true,
    resultsPublished: false,
    categories: DEFAULT_AWARDS_CATEGORIES.map((c) => ({ ...c })),
    countsByCategory: {}, // { [categoryId]: { [nomineeId]: number } }
    votedCategoriesByVoter: {}, // { [voterId]: { [categoryId]: isoTimestamp } }
  };
}

/**
 * Cria um objeto de estado inicial limpo com os 28 colaboradores sem resposta
 * (28 vagas reservadas + 7 vagas livres iniciais para acompanhantes = 35).
 */
export function createInitialState() {
  return {
    version: 2,
    updatedAt: new Date().toISOString(),
    config: { ...DEFAULT_CONFIG },
    colleagues: DEFAULT_COLLEAGUES_SEED.map((item) => ({
      id: item.id,
      txId: formatTxId(item.id),
      name: item.name,
      email: item.email,
      attendance: ATTENDANCE.UNANSWERED,
      hasCompanion: false,
      companionName: '',
      companionPaid: false,
      companionCancelled: false,
      companionCancelReason: '',
      companionRequestedAt: null,
      receipt: null,
      finalized: false,
      finalizedAt: null,
      updatedAt: null,
      extraCompanions: [],
    })),
    awards: createInitialAwardsState(),
  };
}
