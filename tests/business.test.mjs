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
  buildNotificationEmailData,
  computeAwardsResults,
  computeDashboardMetrics,
  finalizeColleagueRsvp,
  findColleagueByEmail,
  getCompanionStatus,
  replaceCancelledCompanionReceipt,
  setColleagueFinalizedStatus,
  setCompanionPaymentStatus,
  submitAwardsVotes,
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

test('SUTI AWARDS impede autovoto, permite editar antes de finalizar, trava após finalizar e apura ranking', () => {
  let state = createInitialState();
  const catIds = state.awards.categories.map((c) => c.id);

  // Colaborador #1 tenta votar em si mesmo -> bloqueado
  const selfVote = submitAwardsVotes(state, 1, { [catIds[0]]: 1 });
  assert.equal(selfVote.ok, false);
  assert.match(selfVote.error, /si mesmo/i);

  // Colaborador #1 vota parcialmente e depois altera seu voto antes de finalizar
  const draft1 = submitAwardsVotes(state, 1, { [catIds[0]]: 2 });
  assert.equal(draft1.ok, true);
  state = draft1.state;

  const draft2 = submitAwardsVotes(state, 1, { [catIds[0]]: 3 });
  assert.equal(draft2.ok, true);
  assert.equal(draft2.voterRecord.choices[catIds[0]], 3);
  state = draft2.state;

  // Tentar finalizar sem votar em todas as categorias -> falha
  const incompleteFinalize = submitAwardsVotes(state, 1, { [catIds[0]]: 3 }, { finalize: true });
  assert.equal(incompleteFinalize.ok, false);
  assert.match(incompleteFinalize.error, /todas as categorias/i);

  // Preenche todas as categorias e finaliza
  const fullChoices1 = {};
  for (const id of catIds) fullChoices1[id] = 3;
  const fin1 = submitAwardsVotes(state, 1, fullChoices1, { finalize: true });
  assert.equal(fin1.ok, true);
  assert.equal(fin1.voterRecord.finalized, true);
  state = fin1.state;

  // Tentar alterar após finalizar -> bloqueado
  const afterFin = submitAwardsVotes(state, 1, { [catIds[0]]: 4 });
  assert.equal(afterFin.ok, false);
  assert.match(afterFin.error, /finalizados/i);

  // Colaborador #2 também vota no #3 e finaliza -> #3 fica com 2 votos (100%)
  const fullChoices2 = {};
  for (const id of catIds) fullChoices2[id] = 3;
  state = submitAwardsVotes(state, 2, fullChoices2, { finalize: true }).state;

  const tally = computeAwardsResults(state);
  assert.equal(tally.totalVotersFinalized, 2);
  assert.equal(tally.categories[0].ranking[0].colleagueId, 3);
  assert.equal(tally.categories[0].ranking[0].votes, 2);
  assert.equal(tally.categories[0].ranking[0].percentage, 100);

  // Organizador pode revelar resultados e encerrar votação
  const upd = updateAwardsSettings(state, { votingOpen: false, resultsPublished: true });
  assert.equal(upd.ok, true);
  assert.equal(upd.state.awards.votingOpen, false);
  assert.equal(upd.state.awards.resultsPublished, true);
});

