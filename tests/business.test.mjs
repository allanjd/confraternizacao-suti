import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ATTENDANCE,
  COLLEAGUE_COUNT,
  COMPANION_PRICE,
  COMPANION_STATUS,
  MAX_CAPACITY,
  createInitialState,
} from '../src/js/constants.js';
import {
  attachExtraCompanionReceipt,
  buildNotificationEmailData,
  castAwardsCategoryVote,
  computeAwardsResults,
  computeDashboardMetrics,
  expirePendingExtraCompanions,
  finalizeColleagueRsvp,
  findColleagueByEmail,
  getCompanionStatus,
  getEligibleAwardsNominees,
  getExtraCompanionEligibility,
  replaceCancelledCompanionReceipt,
  reserveExtraCompanion,
  setColleagueFinalizedStatus,
  setCompanionPaymentStatus,
  setExtraCompanionStatus,
  updateAwardsSettings,
  updateColleagueRsvp,
  updateColleaguesDirectory,
  validateAndNormalizeImportedState,
  withdrawColleagueAttendance,
} from '../src/js/business.js';

const FAKE_RECEIPT = {
  name: 'comprovante-pix.png',
  type: 'image/png',
  size: 12345,
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  driveUrl: null,
  uploadedAt: '2026-12-01T12:00:00.000Z',
};

test('Estado inicial reserva 28 vagas para colaboradores e deixa exatamente 7 vagas livres para acompanhantes', () => {
  const state = createInitialState();
  assert.equal(state.colleagues.length, COLLEAGUE_COUNT);
  assert.equal(state.colleagues[0].txId, 'FESTA01');
  assert.equal(state.colleagues[27].txId, 'FESTA28');

  const metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.capacidadeTotal, MAX_CAPACITY);
  assert.equal(metrics.colegasConfirmados, 0);
  assert.equal(metrics.pessoasConfirmadas, 0);
  assert.equal(metrics.desistencias, 0);
  assert.equal(metrics.semResposta, 28);
  assert.equal(metrics.acompanhantesPagos, 0);
  assert.equal(metrics.vagasLivresAcompanhantes, 7);
});

test('Desistência ("Não vou") libera +1 vaga para acompanhante automaticamente', () => {
  let state = createInitialState();

  const res1 = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.NO,
    hasCompanion: false,
    companionName: '',
    receipt: null,
  }, { autoSave: true });
  assert.equal(res1.ok, true);
  state = res1.state;

  const metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.desistencias, 1);
  assert.equal(metrics.semResposta, 27);
  assert.equal(metrics.vagasLivresAcompanhantes, 8);
});

test('Subir comprovante confirma e bloqueia a vaga do acompanhante imediatamente; só o organizador pode cancelar', () => {
  let state = createInitialState();

  // Auto-save parcial: escolheu "Vou" + 1 acompanhante ainda sem comprovante
  const step1 = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Maria Clara Silva', receipt: null },
    { autoSave: true }
  );
  assert.equal(step1.ok, true);
  assert.equal(step1.justConfirmedCompanion, false);
  assert.equal(step1.metrics.vagasLivresAcompanhantes, 7);
  state = step1.state;

  // Subiu comprovante -> confirma e bloqueia a vaga imediatamente!
  const step2 = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Maria Clara Silva', receipt: FAKE_RECEIPT },
    { autoSave: true }
  );
  assert.equal(step2.ok, true);
  assert.equal(step2.justConfirmedCompanion, true);
  assert.equal(step2.companionStatus, COMPANION_STATUS.PAID);
  assert.equal(step2.metrics.acompanhantesPagos, 1);
  assert.equal(step2.metrics.pessoasConfirmadas, 2);
  assert.equal(step2.metrics.vagasLivresAcompanhantes, 6);
  state = step2.state;

  // Colaborador NÃO pode remover comprovante nem cancelar a vaga bloqueada sozinho
  const tryRemove = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  );
  assert.equal(tryRemove.ok, false);
  assert.match(tryRemove.error, /bloqueada/i);

  // Somente o organizador pode cancelar -> devolve +1 vaga imediatamente
  const cancelRes = setCompanionPaymentStatus(state, 1, false, 'Comprovante ilegível');
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.metrics.acompanhantesPagos, 0);
  assert.equal(cancelRes.metrics.vagasLivresAcompanhantes, 7);
  assert.equal(getCompanionStatus(cancelRes.colleague, cancelRes.metrics), COMPANION_STATUS.CANCELLED);
  assert.equal(cancelRes.colleague.companionCancelReason, 'Comprovante ilegível');
});

test('Trava de capacidade máxima (35 vagas): 7 comprovantes bloqueiam as 7 vagas e o 8º entra na Fila de Espera', () => {
  let state = createInitialState();

  // 7 colaboradores sobem comprovante -> todas as 7 vagas ficam bloqueadas imediatamente
  for (let id = 1; id <= 7; id += 1) {
    const r = updateColleagueRsvp(
      state,
      id,
      {
        attendance: ATTENDANCE.YES,
        hasCompanion: true,
        companionName: `Acompanhante ${id}`,
        receipt: FAKE_RECEIPT,
      },
      { autoSave: true }
    );
    assert.equal(r.ok, true);
    assert.equal(r.justConfirmedCompanion, true);
    state = r.state;
  }

  let metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.acompanhantesPagos, 7);
  assert.equal(metrics.vagasLivresAcompanhantes, 0);
  assert.equal(metrics.ocupacaoEfetivaEReservada, 35);
  assert.equal(metrics.arrecadacaoConfirmada, 7 * COMPANION_PRICE);

  // O 8º colaborador sobe comprovante com lotação 35/35 -> entra na Fila de Espera (não ultrapassa 35!)
  const res8 = updateColleagueRsvp(
    state,
    8,
    {
      attendance: ATTENDANCE.YES,
      hasCompanion: true,
      companionName: 'Acompanhante 8',
      receipt: FAKE_RECEIPT,
    },
    { autoSave: true }
  );
  assert.equal(res8.ok, true);
  assert.equal(res8.justConfirmedCompanion, false);
  assert.equal(res8.companionStatus, COMPANION_STATUS.WAITLIST);
  assert.equal(res8.metrics.ocupacaoEfetivaEReservada, 35);
  state = res8.state;

  // Organizador também fica bloqueado de confirmar o 8º sem vaga livre
  const blockedConfirm = setCompanionPaymentStatus(state, 8, true);
  assert.equal(blockedConfirm.ok, false);
  assert.match(blockedConfirm.error, /bloqueada/i);

  // Colaborador #28 desiste ("Não vou") -> libera +1 vaga -> organizador consegue confirmar o 8º!
  state = updateColleagueRsvp(
    state,
    28,
    { attendance: ATTENDANCE.NO, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;

  const confirm8 = setCompanionPaymentStatus(state, 8, true);
  assert.equal(confirm8.ok, true);
  assert.equal(confirm8.metrics.acompanhantesPagos, 8);
  assert.equal(confirm8.metrics.vagasLivresAcompanhantes, 0);
  state = confirm8.state;

  // Colaborador #28 tenta voltar para "Vou" com 35/35 lotado -> bloqueado!
  const rejoinBlocked = updateColleagueRsvp(
    state,
    28,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  );
  assert.equal(rejoinBlocked.ok, false);
  assert.match(rejoinBlocked.error, /35 vagas/i);
});

test('Finalizar valida campos obrigatórios e trava edições futuras pelo colaborador (apenas organizador pode reabrir)', () => {
  let state = createInitialState();

  // Tentar finalizar sem responder presença falha
  const emptyFin = finalizeColleagueRsvp(state, 1);
  assert.equal(emptyFin.ok, false);

  // Auto-save com acompanhante mas sem comprovante ainda
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Carlos Alberto', receipt: null },
    { autoSave: true }
  ).state;

  // Finalizar sem comprovante deve bloquear
  const noReceiptFin = finalizeColleagueRsvp(state, 1);
  assert.equal(noReceiptFin.ok, false);
  assert.match(noReceiptFin.error, /comprovante/i);

  // Anexa comprovante e finaliza
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Carlos Alberto', receipt: FAKE_RECEIPT },
    { autoSave: true }
  ).state;

  const fin = finalizeColleagueRsvp(state, 1);
  assert.equal(fin.ok, true);
  assert.equal(fin.colleague.finalized, true);
  state = fin.state;

  // Após finalizar, colaborador não pode mais editar sua resposta
  const blockedEdit = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Outro Nome', receipt: FAKE_RECEIPT },
    { autoSave: true, isOrganizer: false }
  );
  assert.equal(blockedEdit.ok, false);
  assert.match(blockedEdit.error, /finalizada/i);

  // Organizador pode editar e reabrir
  const reopened = setColleagueFinalizedStatus(state, 1, false);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.state.colleagues[0].finalized, false);
});

test('Após cancelamento pelo organizador, colaborador pode enviar novo comprovante (substituindo o anterior) mesmo já tendo finalizado', () => {
  let state = createInitialState();

  // Colaborador #1 sobe comprovante e finaliza
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Carlos Alberto', receipt: FAKE_RECEIPT },
    { autoSave: true }
  ).state;
  state = finalizeColleagueRsvp(state, 1).state;
  assert.equal(state.colleagues[0].finalized, true);
  assert.equal(state.colleagues[0].companionPaid, true);

  // Tentar substituir comprovante sem estar cancelado deve falhar
  const notCancelled = replaceCancelledCompanionReceipt(state, 1, {
    ...FAKE_RECEIPT,
    name: 'novo.png',
    uploadedAt: '2026-12-07T10:00:00.000Z',
  });
  assert.equal(notCancelled.ok, false);

  // Organizador cancela vaga -> devolve +1 vaga
  state = setCompanionPaymentStatus(state, 1, false, 'Comprovante ilegível').state;
  assert.equal(state.colleagues[0].companionCancelled, true);
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 7);

  // Colaborador (mesmo finalizado!) envia novo comprovante -> substitui o anterior e rebloqueia a vaga!
  const newReceipt = {
    name: 'comprovante-corrigido.png',
    type: 'image/png',
    size: 54321,
    dataUrl: 'data:image/png;base64,NEWDATA==',
    driveUrl: null,
    uploadedAt: '2026-12-07T12:00:00.000Z',
  };
  const replaced = replaceCancelledCompanionReceipt(state, 1, newReceipt);
  assert.equal(replaced.ok, true);
  assert.equal(replaced.justConfirmedCompanion, true);
  assert.equal(replaced.colleague.receipt.name, 'comprovante-corrigido.png');
  assert.equal(replaced.colleague.companionPaid, true);
  assert.equal(replaced.colleague.companionCancelled, false);
  assert.equal(replaced.colleague.finalized, true);
  assert.equal(replaced.metrics.vagasLivresAcompanhantes, 6);
});

test('Colaborador pode desistir de ir ("Não vou") mesmo após confirmar e finalizar, liberando sua vaga imediatamente', () => {
  let state = createInitialState();

  // Caso 1: Colaborador #1 confirma sozinho e finaliza -> depois desiste -> libera +1 vaga (7 -> 8)
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;
  state = finalizeColleagueRsvp(state, 1).state;
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 7);

  const w1 = withdrawColleagueAttendance(state, 1);
  assert.equal(w1.ok, true);
  assert.equal(w1.releasedSpots, 1);
  assert.equal(w1.colleague.attendance, ATTENDANCE.NO);
  assert.equal(w1.colleague.finalized, true);
  assert.equal(w1.metrics.vagasLivresAcompanhantes, 8);
  assert.equal(w1.metrics.pessoasConfirmadas, 0);
  state = w1.state;

  // Caso 2: Colaborador #2 confirma com acompanhante pago e finaliza -> vagas = 7 -> desiste -> libera +2 vagas (7 -> 9)
  state = updateColleagueRsvp(
    state,
    2,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Maria Souza', receipt: FAKE_RECEIPT },
    { autoSave: true }
  ).state;
  state = finalizeColleagueRsvp(state, 2).state;
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 7);

  const w2 = withdrawColleagueAttendance(state, 2);
  assert.equal(w2.ok, true);
  assert.equal(w2.releasedSpots, 2);
  assert.equal(w2.colleague.attendance, ATTENDANCE.NO);
  assert.equal(w2.colleague.hasCompanion, false);
  assert.equal(w2.colleague.companionPaid, false);
  assert.equal(w2.metrics.vagasLivresAcompanhantes, 9);
});

test('Gerador de e-mails monta mensagens corretas para confirmação e cancelamento com motivo', () => {
  let state = createInitialState();
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: true, companionName: 'Carlos Alberto', receipt: FAKE_RECEIPT },
    { autoSave: true }
  ).state;

  const confirmMail = buildNotificationEmailData('confirmation', state.colleagues[0], state.config);
  assert.equal(confirmMail.to, 'ana.silva@suti.gov.br');
  assert.match(confirmMail.subject, /confirmada/i);
  assert.match(confirmMail.body, /Carlos Alberto/);
  assert.ok(confirmMail.mailtoUrl.startsWith('mailto:'));

  const cancelMail = buildNotificationEmailData('cancellation', state.colleagues[0], state.config, {
    reason: 'Valor divergente',
  });
  assert.match(cancelMail.subject, /cancelada/i);
  assert.match(cancelMail.body, /Valor divergente/);
  assert.match(cancelMail.body, /contato/i);
});

test('Validação estrita de e-mail institucional contra a lista dos 28 colaboradores', () => {
  const state = createInitialState();
  const found = findColleagueByEmail(state, '  ANA.SILVA@SUTI.GOV.BR ');
  assert.ok(found);
  assert.equal(found.id, 1);
  assert.equal(found.txId, 'FESTA01');

  const notFound = findColleagueByEmail(state, 'externo@gmail.com');
  assert.equal(notFound, null);
});

test('Edição da lista dos 28 colaboradores impede e-mails duplicados e mantém TxID FESTA01..FESTA28', () => {
  const state = createInitialState();
  const updates = state.colleagues.map((c) => ({ id: c.id, name: c.name, email: c.email }));
  updates[0].name = 'Ana Paula SUTI';
  updates[0].email = 'anapaula.suti@orgao.gov.br';

  const okRes = updateColleaguesDirectory(state, updates);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.state.colleagues[0].txId, 'FESTA01');
  assert.equal(okRes.state.colleagues[0].email, 'anapaula.suti@orgao.gov.br');

  updates[1].email = 'anapaula.suti@orgao.gov.br';
  const dupRes = updateColleaguesDirectory(state, updates);
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.error, /duplicado/i);
});

test('Importação JSON bloqueia estados inválidos que ultrapassem 35 vagas ocupadas/reservadas', () => {
  const state = createInitialState();
  for (let i = 0; i < 8; i += 1) {
    state.colleagues[i].attendance = ATTENDANCE.YES;
    state.colleagues[i].hasCompanion = true;
    state.colleagues[i].companionName = `Acomp ${i}`;
    state.colleagues[i].companionPaid = true;
  }

  const res = validateAndNormalizeImportedState(state);
  assert.equal(res.ok, false);
  assert.match(res.error, /excedendo o máximo de 35/i);
});

test('SUTI AWARDS permite voto anônimo por categoria, aceita apenas indicados confirmados e trava voto duplicado por timestamp', () => {
  let state = createInitialState();
  const catIds = state.awards.categories.map((c) => c.id);

  // Colaborador #3 confirma presença ("vou"); #2 marca "nao_vou"; #1 fica "sem_resposta"
  state = updateColleagueRsvp(
    state,
    3,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;
  state = updateColleagueRsvp(
    state,
    2,
    { attendance: ATTENDANCE.NO, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;

  // Lista de elegíveis para #1 contém APENAS o #3 (confirmado), excluindo #1 e #2
  const eligibleFor1 = getEligibleAwardsNominees(state, 1);
  assert.deepEqual(
    eligibleFor1.map((c) => c.id),
    [3]
  );

  // Tentar votar em quem NÃO confirmou (#2) -> bloqueado
  const unconfirmedVote = castAwardsCategoryVote(state, 1, catIds[0], 2);
  assert.equal(unconfirmedVote.ok, false);
  assert.match(unconfirmedVote.error, /confirmaram presença/i);

  // Tentar votar em si mesmo (#3 votando em #3) -> bloqueado
  const selfVote = castAwardsCategoryVote(state, 3, catIds[0], 3);
  assert.equal(selfVote.ok, false);
  assert.match(selfVote.error, /si mesmo/i);

  // Colaborador #2 (que marcou "nao_vou") PODE votar normalmente em #3 (confirmado) na categoria 0
  const v2 = castAwardsCategoryVote(state, 2, catIds[0], 3);
  assert.equal(v2.ok, true);
  assert.ok(v2.votedAt);
  state = v2.state;

  // Colaborador #1 ("sem_resposta") também vota em #3 na categoria 0
  const v1 = castAwardsCategoryVote(state, 1, catIds[0], 3);
  assert.equal(v1.ok, true);
  state = v1.state;

  // Tentar votar novamente na MESMA categoria -> bloqueado pelo timestamp
  const dupVote = castAwardsCategoryVote(state, 1, catIds[0], 3);
  assert.equal(dupVote.ok, false);
  assert.match(dupVote.error, /já registrou seu voto/i);

  // Votação é opcional por categoria: não precisa votar nas outras 7 para contabilizar
  const tally = computeAwardsResults(state);
  assert.equal(tally.totalVotersParticipated, 2);
  assert.equal(tally.categories[0].ranking[0].colleagueId, 3);
  assert.equal(tally.categories[0].ranking[0].votes, 2);
  assert.equal(tally.categories[0].ranking[0].percentage, 100);
  assert.equal(tally.categories[1].totalVotes, 0);

  // Garante que não existe nenhum campo ligando votante a indicado
  assert.equal(state.awards.votesByVoter, undefined);
  assert.ok(state.awards.votedCategoriesByVoter['1'][catIds[0]]);

  // Organizador pode revelar resultados e encerrar votação
  const upd = updateAwardsSettings(state, { votingOpen: false, resultsPublished: true });
  assert.equal(upd.ok, true);
  assert.equal(upd.state.awards.votingOpen, false);
  assert.equal(upd.state.awards.resultsPublished, true);
});

test('Smoke test: src/js/app.js inicializa sem ReferenceError ou IDs ausentes no DOM', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const noop = () => {};
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    type: 'text',
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    addEventListener: noop,
    focus: noop,
    select: noop,
    querySelector: () => makeEl('q'),
    querySelectorAll: () => [],
  });
  const els = new Map();
  globalThis.window = {
    location: {
      pathname: '/confraternizacao-suti/homolog/',
      origin: 'https://allanjd.github.io',
      href: 'https://allanjd.github.io/confraternizacao-suti/homolog/',
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    addEventListener: noop,
    setTimeout: () => 1,
    clearTimeout: noop,
    confirm: () => true,
  };
  globalThis.document = {
    title: '',
    body: { classList: { add: noop, remove: noop, toggle: noop } },
    getElementById: (id) => {
      if (!ids.has(id)) return null;
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    },
    querySelectorAll: () => [],
    addEventListener: noop,
    createElement: () => makeEl('created'),
  };
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ ok: false, error: 'stub' }) });

  await import('../src/js/app.js');
  assert.ok(globalThis.document.title.includes('Confraternização da Equipe SUTI'));
  assert.ok(els.get('sync-indicator-text').textContent.length > 0);
});

test('Acompanhante extra reserva vaga imediatamente, exige comprovante para confirmar e respeita cooldown de 23h (ou 0h para liberar)', () => {
  let state = createInitialState();
  const t0 = Date.parse('2026-12-14T10:00:00.000Z');
  const iso0 = new Date(t0).toISOString();

  // Colaborador #1 confirma presença (sem primeiro acompanhante)
  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;

  const beforeMetrics = computeDashboardMetrics(state.colleagues);
  assert.equal(beforeMetrics.vagasLivresAcompanhantes, 7);

  // Reserva 1º acompanhante extra -> ocupa vaga imediatamente
  const res1 = reserveExtraCompanion(state, 1, 'Ana Extra', iso0);
  assert.equal(res1.ok, true);
  assert.equal(res1.metrics.acompanhantesExtrasOcupados, 1);
  assert.equal(res1.metrics.acompanhantesExtrasConfirmados, 0);
  assert.equal(res1.metrics.vagasLivresAcompanhantes, 6);
  assert.equal(res1.metrics.arrecadacaoConfirmada, 0);
  state = res1.state;

  const extra1Id = state.colleagues[0].extraCompanions[0].id;

  // Anexa comprovante -> confirma pagamento e arrecadação
  const att1 = attachExtraCompanionReceipt(
    state,
    1,
    extra1Id,
    FAKE_RECEIPT,
    new Date(t0 + 60_000).toISOString()
  );
  assert.equal(att1.ok, true);
  assert.equal(att1.metrics.acompanhantesExtrasConfirmados, 1);
  assert.equal(att1.metrics.arrecadacaoConfirmada, COMPANION_PRICE);
  state = att1.state;

  // Antes de 23h, adicionar outro extra fica bloqueado pelo cooldown
  const eligBlocked = getExtraCompanionEligibility(state, 1, t0 + 5 * 3600_000);
  assert.equal(eligBlocked.canAdd, false);
  assert.match(eligBlocked.reason, /recentemente/i);
  const res2Blocked = reserveExtraCompanion(
    state,
    1,
    'Bruno Extra',
    new Date(t0 + 5 * 3600_000).toISOString()
  );
  assert.equal(res2Blocked.ok, false);

  // Após 23h do último evento (confirmação foi t0 + 60s), libera novamente
  const after23h = t0 + 60_000 + 23 * 3600_000 + 5000;
  const eligOk = getExtraCompanionEligibility(state, 1, after23h);
  assert.equal(eligOk.canAdd, true);
  const res2Ok = reserveExtraCompanion(state, 1, 'Bruno Extra', new Date(after23h).toISOString());
  assert.equal(res2Ok.ok, true);
  assert.equal(res2Ok.metrics.vagasLivresAcompanhantes, 5);
  state = res2Ok.state;

  // Cooldown = 0 permite adicionar imediatamente sem espera
  state = {
    ...state,
    config: { ...state.config, extraCompanionCooldownHours: 0 },
  };
  const roundTrip = validateAndNormalizeImportedState(state);
  assert.equal(roundTrip.ok, true);
  assert.equal(roundTrip.state.config.extraCompanionCooldownHours, 0);
  assert.equal(roundTrip.state.colleagues[0].extraCompanions.length, 2);

  const res3Immediate = reserveExtraCompanion(
    roundTrip.state,
    1,
    'Carla Extra',
    new Date(after23h + 1000).toISOString()
  );
  assert.equal(res3Immediate.ok, true);
  assert.equal(res3Immediate.metrics.vagasLivresAcompanhantes, 4);
});

test('Cancelamento pelo organizador e desistência do colaborador liberam vagas de acompanhantes extras e desbloqueiam cooldown do slot cancelado', () => {
  let state = createInitialState();
  const t0 = Date.parse('2026-12-14T10:00:00.000Z');

  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;

  // Reserva e confirma um extra
  state = reserveExtraCompanion(state, 1, 'Extra Cancelável', new Date(t0).toISOString()).state;
  const extraId = state.colleagues[0].extraCompanions[0].id;
  state = attachExtraCompanionReceipt(
    state,
    1,
    extraId,
    FAKE_RECEIPT,
    new Date(t0 + 1000).toISOString()
  ).state;
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 6);

  // Organizador cancela o extra -> vaga volta (+1) e cooldown daquele slot cancelado não bloqueia mais
  const cancelRes = setExtraCompanionStatus(state, 1, extraId, false, 'Comprovante ilegível');
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.metrics.vagasLivresAcompanhantes, 7);
  assert.equal(cancelRes.metrics.acompanhantesExtrasOcupados, 0);
  state = cancelRes.state;

  const eligAfterCancel = getExtraCompanionEligibility(state, 1, t0 + 2000);
  assert.equal(eligAfterCancel.canAdd, true);

  // Adiciona novo extra e depois colaborador desiste -> libera vaga própria + extra
  state = reserveExtraCompanion(
    state,
    1,
    'Extra Desistência',
    new Date(t0 + 3000).toISOString()
  ).state;
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 6);

  const withdrawRes = withdrawColleagueAttendance(state, 1);
  assert.equal(withdrawRes.ok, true);
  assert.equal(withdrawRes.metrics.acompanhantesExtrasOcupados, 0);
  assert.equal(withdrawRes.metrics.vagasLivresAcompanhantes, 8);
});

test('Reservas de acompanhantes extras sem comprovante por mais de 1 hora expiram automaticamente e devolvem a vaga', () => {
  let state = createInitialState();
  const t0 = Date.parse('2026-12-14T10:00:00.000Z');

  state = updateColleagueRsvp(
    state,
    1,
    { attendance: ATTENDANCE.YES, hasCompanion: false, companionName: '', receipt: null },
    { autoSave: true }
  ).state;

  // Reserva 1 sem comprovante
  state = reserveExtraCompanion(state, 1, 'Sem Comprovante', new Date(t0).toISOString()).state;
  assert.equal(computeDashboardMetrics(state.colleagues).vagasLivresAcompanhantes, 6);

  // Com 59 minutos ainda não expira
  const check59m = expirePendingExtraCompanions(state, t0 + 59 * 60_000);
  assert.equal(check59m.expiredCount, 0);
  assert.equal(check59m.metrics.vagasLivresAcompanhantes, 6);

  // Com 61 minutos expira automaticamente e devolve a vaga (+1)
  const check61m = expirePendingExtraCompanions(state, t0 + 61 * 60_000);
  assert.equal(check61m.expiredCount, 1);
  assert.equal(check61m.metrics.vagasLivresAcompanhantes, 7);
  assert.equal(check61m.state.colleagues[0].extraCompanions[0].cancelled, true);
  assert.match(check61m.state.colleagues[0].extraCompanions[0].cancelReason, /1 hora/i);
});


