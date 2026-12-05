import test from 'node:test';
import assert from 'node:assert/strict';

import {
  crc16ccitt,
  generatePixBrCode,
  normalizePixText,
  normalizeTxId,
  validatePixBrCode,
} from '../src/js/pix.js';
import { formatTxId } from '../src/js/constants.js';

test('CRC16-CCITT (0x1021, init 0xFFFF) produz o vetor padrão "29B1" para "123456789"', () => {
  assert.equal(crc16ccitt('123456789'), '29B1');
});

test('Normalização remove acentos, caracteres especiais e aplica limites do BACEN', () => {
  assert.equal(normalizePixText('João da Conceição & Equipe SUTI', 25), 'JOAO DA CONCEICAO EQUIPE');
  assert.equal(normalizePixText('Cuiabá - MT', 15), 'CUIABA MT');
  assert.equal(normalizePixText('São José dos Campos', 15), 'SAO JOSE DOS CA');
  assert.equal(normalizeTxId('festa-01!@#'), 'FESTA01');
});

test('Gera payload BR Code EMV válido com valor 45.00, TxID FESTA01..FESTA28 e CRC16 válido', () => {
  for (let i = 1; i <= 28; i += 1) {
    const txId = formatTxId(i);
    const result = generatePixBrCode({
      pixKey: 'confraternizacao.suti@orgao.gov.br',
      receiverName: 'Comissão Confraternização SUTI',
      receiverCity: 'Cuiabá',
      txId,
      amount: 45,
    });

    assert.equal(result.amountFormatted, '45.00');
    assert.equal(result.normalizedTxId, txId);
    assert.equal(result.normalizedCity, 'CUIABA');
    assert.ok(result.normalizedName.length <= 25);
    assert.ok(!/[^\x20-\x7E]/.test(result.payload), 'Payload deve conter apenas caracteres ASCII');

    const validation = validatePixBrCode(result.payload);
    assert.equal(validation.valid, true, validation.error);
    assert.equal(validation.fields['00'], '01');
    assert.equal(validation.fields['52'], '0000');
    assert.equal(validation.fields['53'], '986');
    assert.equal(validation.fields['54'], '45.00');
    assert.equal(validation.fields['58'], 'BR');
    assert.equal(validation.fields['60'], 'CUIABA');
    assert.ok(validation.fields['26'].includes('br.gov.bcb.pix'));
    assert.ok(validation.fields['26'].includes('confraternizacao.suti@orgao.gov.br'));
    assert.equal(validation.fields['62'], `05${String(txId.length).padStart(2, '0')}${txId}`);
    assert.equal(validation.fields['63'], result.crc);
  }
});

test('Validador detecta alteração em qualquer caractere do payload via CRC16', () => {
  const { payload } = generatePixBrCode({
    pixKey: '+5565999999999',
    receiverName: 'EQUIPE SUTI',
    receiverCity: 'CUIABA',
    txId: 'FESTA07',
  });

  assert.equal(validatePixBrCode(payload).valid, true);
  // Altera o valor de 45.00 para 46.00 sem recalcular CRC
  const tampered = payload.replace('45.00', '46.00');
  const check = validatePixBrCode(tampered);
  assert.equal(check.valid, false);
  assert.match(check.error, /CRC16 inválido/);
});
