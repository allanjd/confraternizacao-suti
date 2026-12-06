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
  computeDashboardMetrics,
  findColleagueByEmail,
  getCompanionStatus,
  setCompanionPaymentStatus,
  updateColleagueRsvp,
  updateColleaguesDirectory,
  validateAndNormalizeImportedState,
} from '../src/js/business.js';

const FAKE_RECEIPT = {
  name: 'comprovante-pix.png',
  type: 'image/png',
  size: 12345,
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  driveUrl: null,
  uploadedAt: '2026-12-01T12:00:00.000Z',
};

test('Estado inicial reserva 28 vagas para colegas e deixa exatamente 7 vagas livres para acompanhantes', () => {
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
  });
  assert.equal(res1.ok, true);
  state = res1.state;

  const metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.desistencias, 1);
  assert.equal(metrics.semResposta, 27);
  assert.equal(metrics.vagasLivresAcompanhantes, 8);
});

test('Confirmar presença ("Vou") sem acompanhante mantém a mesma vaga (de Sem Resposta para Vou)', () => {
  let state = createInitialState();

  const res = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.YES,
    hasCompanion: false,
    companionName: '',
    receipt: null,
  });
  assert.equal(res.ok, true);
  const metrics = computeDashboardMetrics(res.state.colleagues);
  assert.equal(metrics.colegasConfirmados, 1);
  assert.equal(metrics.semResposta, 27);
  assert.equal(metrics.vagasLivresAcompanhantes, 7);
});

test('Exige comprovante de pagamento e nome completo ao registrar acompanhante', () => {
  const state = createInitialState();

  const missingName = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.YES,
    hasCompanion: true,
    companionName: 'Al',
    receipt: FAKE_RECEIPT,
  });
  assert.equal(missingName.ok, false);
  assert.match(missingName.error, /nome completo/i);

  const missingReceipt = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.YES,
    hasCompanion: true,
    companionName: 'Maria Clara Silva',
    receipt: null,
  });
  assert.equal(missingReceipt.ok, false);
  assert.match(missingReceipt.error, /comprovante/i);

  const valid = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.YES,
    hasCompanion: true,
    companionName: 'Maria Clara Silva',
    receipt: FAKE_RECEIPT,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.companionStatus, COMPANION_STATUS.AWAITING_PAYMENT);
  // Vaga ainda NÃO é consumida antes da confirmação de pagamento ("Pago")
  assert.equal(valid.metrics.acompanhantesPagos, 0);
  assert.equal(valid.metrics.vagasLivresAcompanhantes, 7);
});

test('Trava de capacidade máxima (35 vagas): bloqueia 8º acompanhante pago e coloca pendentes na Fila de Espera', () => {
  let state = createInitialState();

  // 8 colegas confirmam presença com acompanhante
  for (let id = 1; id <= 8; id += 1) {
    const r = updateColleagueRsvp(state, id, {
      attendance: ATTENDANCE.YES,
      hasCompanion: true,
      companionName: `Acompanhante ${id}`,
      receipt: FAKE_RECEIPT,
    });
    assert.equal(r.ok, true);
    state = r.state;
  }

  // Confirma pagamento dos primeiros 7 acompanhantes (28 colegas + 7 pagos = 35 vagas)
  for (let id = 1; id <= 7; id += 1) {
    const p = setCompanionPaymentStatus(state, id, true);
    assert.equal(p.ok, true);
    state = p.state;
  }

  let metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.acompanhantesPagos, 7);
  assert.equal(metrics.vagasLivresAcompanhantes, 0);
  assert.equal(metrics.ocupacaoEfetivaEReservada, 35);
  assert.equal(metrics.arrecadacaoConfirmada, 7 * COMPANION_PRICE);

  // O 8º acompanhante (ainda não pago) deve estar automaticamente em "Fila de Espera"
  assert.equal(getCompanionStatus(state.colleagues[7], metrics), COMPANION_STATUS.WAITLIST);

  // Tentar confirmar pagamento do 8º acompanhante deve ser BLOQUEADO
  const blockedPay = setCompanionPaymentStatus(state, 8, true);
  assert.equal(blockedPay.ok, false);
  assert.match(blockedPay.error, /bloqueada/i);

  // Agora o colega #28 desiste ("Não vou") -> libera +1 vaga!
  const drop = updateColleagueRsvp(state, 28, {
    attendance: ATTENDANCE.NO,
    hasCompanion: false,
    companionName: '',
    receipt: null,
  });
  assert.equal(drop.ok, true);
  state = drop.state;

  metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.vagasLivresAcompanhantes, 1);
  // O 8º acompanhante transita automaticamente de "Fila de Espera" para "Aguardando Pagamento"
  assert.equal(getCompanionStatus(state.colleagues[7], metrics), COMPANION_STATUS.AWAITING_PAYMENT);

  // Agora o organizador consegue confirmar o pagamento do 8º acompanhante!
  const paid8 = setCompanionPaymentStatus(state, 8, true);
  assert.equal(paid8.ok, true);
  state = paid8.state;

  metrics = computeDashboardMetrics(state.colleagues);
  assert.equal(metrics.acompanhantesPagos, 8);
  assert.equal(metrics.desistencias, 1);
  assert.equal(metrics.ocupacaoEfetivaEReservada, 35);
  assert.equal(metrics.vagasLivresAcompanhantes, 0);

  // Se o colega #28 (que desistiu) tentar voltar para "Vou" com 35/35 ocupadas, também é bloqueado!
  const rejoinBlocked = updateColleagueRsvp(state, 28, {
    attendance: ATTENDANCE.YES,
    hasCompanion: false,
    companionName: '',
    receipt: null,
  });
  assert.equal(rejoinBlocked.ok, false);
  assert.match(rejoinBlocked.error, /35 vagas/i);

  // Se o organizador estornar o 8º acompanhante, libera 1 vaga novamente
  const refund = setCompanionPaymentStatus(state, 8, false);
  assert.equal(refund.ok, true);
  assert.equal(refund.metrics.vagasLivresAcompanhantes, 1);
});

test('Validação estrita de e-mail institucional contra a lista dos 28 colegas', () => {
  const state = createInitialState();
  const found = findColleagueByEmail(state, '  ANA.SILVA@SUTI.GOV.BR ');
  assert.ok(found);
  assert.equal(found.id, 1);
  assert.equal(found.txId, 'FESTA01');

  const notFound = findColleagueByEmail(state, 'externo@gmail.com');
  assert.equal(notFound, null);
});

test('Edição da lista dos 28 colegas impede e-mails duplicados e mantém TxID FESTA01..FESTA28', () => {
  const state = createInitialState();
  const updates = state.colleagues.map((c) => ({ id: c.id, name: c.name, email: c.email }));
  updates[0].name = 'Ana Paula SUTI';
  updates[0].email = 'anapaula.suti@orgao.gov.br';

  const okRes = updateColleaguesDirectory(state, updates);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.state.colleagues[0].txId, 'FESTA01');
  assert.equal(okRes.state.colleagues[0].email, 'anapaula.suti@orgao.gov.br');

  // Duplicado
  updates[1].email = 'anapaula.suti@orgao.gov.br';
  const dupRes = updateColleaguesDirectory(state, updates);
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.error, /duplicado/i);
});

test('Importação JSON bloqueia estados inválidos que ultrapassem 35 vagas ocupadas/reservadas', () => {
  const state = createInitialState();
  // Força 8 acompanhantes pagos com 28 colegas reservados (total = 36 > 35)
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
