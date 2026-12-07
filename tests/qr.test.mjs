import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeQrMatrix, renderQrSvg } from '../src/js/qr.js';
import { generatePixBrCode } from '../src/js/pix.js';

test('Codifica payloads de tamanhos variados (Versões 1 a 12) com dimensões e padrões válidos', () => {
  const lengths = [10, 25, 42, 60, 82, 104, 120, 150, 175, 200, 240, 280];
  for (const len of lengths) {
    const sample = 'A'.repeat(len);
    const qr = encodeQrMatrix(sample);
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.equal(qr.modules.length, qr.size);
    assert.equal(qr.modules[0].length, qr.size);

    // Verifica canto superior-esquerdo do finder pattern (7x7 borda escura, centro 3x3 escuro)
    assert.equal(qr.modules[0][0], 1);
    assert.equal(qr.modules[0][6], 1);
    assert.equal(qr.modules[6][0], 1);
    assert.equal(qr.modules[1][1], 0);
    assert.equal(qr.modules[3][3], 1);

    // Verifica dark module fixo em (4*version + 9, 8)
    assert.equal(qr.modules[4 * qr.version + 9][8], 1);

    // Verifica timing pattern na linha 6
    assert.equal(qr.modules[6][8], 1);
    assert.equal(qr.modules[6][9], 0);
    assert.equal(qr.modules[6][10], 1);
  }
});

test('Gera SVG válido e alignment patterns completos (incluindo linha/coluna 6 na Versão 8) para Pix BR Code', () => {
  const { payload } = generatePixBrCode({
    pixKey: 'allan.dellaquila@edu.mt.gov.br',
    receiverName: 'EQUIPESUTI',
    receiverCity: 'CUIABA',
    txId: 'FESTA01',
  });

  const qr = encodeQrMatrix(payload);
  assert.equal(qr.version, 8);
  // Verifica alignment patterns em (6, 24) e (24, 6) na Versão 8 (centro escuro, anel claro, borda escura)
  for (const [r, c] of [[6, 24], [24, 6], [24, 24], [42, 42]]) {
    assert.equal(qr.modules[r][c], 1);
    assert.equal(qr.modules[r - 1][c], 0);
    assert.equal(qr.modules[r - 2][c], 1);
  }

  const svg = renderQrSvg(payload);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('role="img"'));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(svg.endsWith('</svg>'));
});
