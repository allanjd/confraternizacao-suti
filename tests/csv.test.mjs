import test from 'node:test';
import assert from 'node:assert/strict';

import { ATTENDANCE, createInitialState } from '../src/js/constants.js';
import { escapeCsvCell, exportStateToCsv, parseBulkColleaguesText } from '../src/js/csv.js';
import { setCompanionPaymentStatus, updateColleagueRsvp } from '../src/js/business.js';

test('escapeCsvCell neutraliza injeção de fórmula e escapa aspas/ponto-e-vírgula', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('Nome; "Apelido"'), '"Nome; ""Apelido"""');
});

test('exportStateToCsv inclui UTF-8 BOM, 28 linhas e status dinâmico correto', () => {
  let state = createInitialState();
  state = updateColleagueRsvp(state, 1, {
    attendance: ATTENDANCE.YES,
    hasCompanion: true,
    companionName: 'Carlos Alberto',
    receipt: { name: 'pix.png', type: 'image/png', size: 100, dataUrl: 'data:image/png;base64,AA==' },
  }).state;
  state = setCompanionPaymentStatus(state, 1, true).state;

  const csv = exportStateToCsv(state);
  assert.equal(csv.startsWith('\uFEFF'), true);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 29); // 1 cabeçalho + 28 colaboradores
  assert.ok(lines[1].includes('FESTA01'));
  assert.ok(lines[1].includes(';Vou;Não;1;Carlos Alberto;Confirmado (Pago);45,00;Sim;'));
});

test('parseBulkColleaguesText interpreta linhas separadas por ; , ou Tab e ignora cabeçalho', () => {
  const input = [
    'Nome;E-mail',
    'Ana Silva; ana@suti.gov.br',
    'Bruno Costa, bruno@suti.gov.br',
    'camila@suti.gov.br\tCamila Souza',
  ].join('\n');

  const res = parseBulkColleaguesText(input);
  assert.equal(res.ok, true);
  assert.equal(res.entries.length, 3);
  assert.deepEqual(res.entries[0], { name: 'Ana Silva', email: 'ana@suti.gov.br' });
  assert.deepEqual(res.entries[2], { name: 'Camila Souza', email: 'camila@suti.gov.br' });
});
