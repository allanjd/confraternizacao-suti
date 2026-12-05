/**
 * Gerador e validador de Pix Copia e Cola (BR Code estático — padrão EMV / Banco Central do Brasil).
 * Inclui normalização de caracteres ASCII, TxID curto (FESTA01..FESTA28) e cálculo CRC16-CCITT (0x1021).
 */

import { COMPANION_PRICE } from './constants.js';

/**
 * Remove acentos, caracteres especiais fora do padrão ASCII alfanumérico/espaço,
 * converte para maiúsculas e limita ao tamanho máximo exigido pelo BACEN.
 *
 * @param {string} value
 * @param {number} maxLength
 * @returns {string}
 */
export function normalizePixText(value, maxLength) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLength)
    .trim();
}

/**
 * Normaliza o TxID para conter apenas caracteres alfanuméricos [A-Za-z0-9] (máx. 25 chars).
 * @param {string} txId
 * @returns {string}
 */
export function normalizeTxId(txId) {
  const cleaned = String(txId || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 25);
  return cleaned || '***';
}

/**
 * Monta um campo EMV no formato ID (2 dígitos) + Tamanho (2 dígitos) + Valor.
 * @param {string} id
 * @param {string} value
 * @returns {string}
 */
export function formatEmvField(id, value) {
  const strValue = String(value);
  const byteLength = new TextEncoder().encode(strValue).length;
  if (byteLength > 99) {
    throw new Error(`Campo EMV ${id} excede 99 bytes (${byteLength}).`);
  }
  const lengthStr = String(byteLength).padStart(2, '0');
  return `${id}${lengthStr}${strValue}`;
}

/**
 * Calcula CRC16-CCITT (polinômio 0x1021, valor inicial 0xFFFF, sem reflexão e sem XOR final),
 * conforme especificação EMVCo / Banco Central do Brasil para Pix BR Code.
 *
 * @param {string} payload - String completa até "6304" inclusive.
 * @returns {string} 4 dígitos hexadecimais em maiúsculas.
 */
export function crc16ccitt(payload) {
  const bytes = new TextEncoder().encode(payload);
  let crc = 0xFFFF;

  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xFFFF;
      } else {
        crc = (crc << 1) & 0xFFFF;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Gera payload Pix Copia e Cola (BR Code estático válido) com valor padrão R$ 45,00.
 *
 * @param {object} params
 * @param {string} params.pixKey - Chave Pix do recebedor (CPF, CNPJ, e-mail, telefone ou EVP)
 * @param {string} params.receiverName - Nome do recebedor (normalizado, máx. 25 chars)
 * @param {string} params.receiverCity - Cidade do recebedor (normalizada, máx. 15 chars, padrão CUIABA)
 * @param {string} params.txId - Identificador único (ex.: FESTA01..FESTA28)
 * @param {number} [params.amount=45] - Valor da transação em reais
 * @returns {{ payload: string, normalizedName: string, normalizedCity: string, normalizedTxId: string, amountFormatted: string, crc: string }}
 */
export function generatePixBrCode({
  pixKey,
  receiverName,
  receiverCity,
  txId,
  amount = COMPANION_PRICE,
}) {
  const cleanKey = String(pixKey || '').trim();
  if (!cleanKey) {
    throw new Error('Chave Pix não configurada. Solicite ao organizador o cadastro da Chave Pix.');
  }
  if (cleanKey.length > 77) {
    throw new Error('A Chave Pix excede o limite de 77 caracteres do padrão BR Code.');
  }

  const normalizedName = normalizePixText(receiverName, 25) || 'EQUIPE SUTI';
  const normalizedCity = normalizePixText(receiverCity, 15) || 'CUIABA';
  const normalizedTxId = normalizeTxId(txId);
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new Error('Valor do Pix inválido.');
  }
  const amountFormatted = numericAmount.toFixed(2);

  // 00: Payload Format Indicator = "01"
  const field00 = formatEmvField('00', '01');

  // 26: Merchant Account Information (GUI br.gov.bcb.pix + Chave Pix)
  const merchantAccountInfo =
    formatEmvField('00', 'br.gov.bcb.pix') +
    formatEmvField('01', cleanKey);
  const field26 = formatEmvField('26', merchantAccountInfo);

  // 52: Merchant Category Code = "0000"
  const field52 = formatEmvField('52', '0000');

  // 53: Transaction Currency = "986" (BRL)
  const field53 = formatEmvField('53', '986');

  // 54: Transaction Amount = "45.00"
  const field54 = formatEmvField('54', amountFormatted);

  // 58: Country Code = "BR"
  const field58 = formatEmvField('58', 'BR');

  // 59: Merchant Name (máx. 25 chars sem acentos)
  const field59 = formatEmvField('59', normalizedName);

  // 60: Merchant City (máx. 15 chars sem acentos)
  const field60 = formatEmvField('60', normalizedCity);

  // 62: Additional Data Field Template -> 05: Reference Label (TxID)
  const additionalData = formatEmvField('05', normalizedTxId);
  const field62 = formatEmvField('62', additionalData);

  // 63: CRC16 (cabeçalho "6304" incluído no cálculo)
  const payloadWithoutCrc =
    field00 +
    field26 +
    field52 +
    field53 +
    field54 +
    field58 +
    field59 +
    field60 +
    field62 +
    '6304';

  const crc = crc16ccitt(payloadWithoutCrc);
  const payload = payloadWithoutCrc + crc;

  return {
    payload,
    normalizedName,
    normalizedCity,
    normalizedTxId,
    amountFormatted,
    crc,
  };
}

/**
 * Valida a integridade de um payload BR Code (estrutura TLV + CRC16-CCITT).
 * @param {string} payload
 * @returns {{ valid: boolean, fields: Record<string, string>, error?: string }}
 */
export function validatePixBrCode(payload) {
  const str = String(payload || '').trim();
  if (str.length < 12) {
    return { valid: false, fields: {}, error: 'Payload muito curto.' };
  }

  const fields = {};
  let pos = 0;

  while (pos < str.length) {
    if (pos + 4 > str.length) {
      return { valid: false, fields, error: `Cabeçalho TLV truncado na posição ${pos}.` };
    }
    const id = str.slice(pos, pos + 2);
    const lenStr = str.slice(pos + 2, pos + 4);
    if (!/^\d{2}$/.test(lenStr)) {
      return { valid: false, fields, error: `Tamanho inválido no campo ${id}.` };
    }
    const len = parseInt(lenStr, 10);
    const startVal = pos + 4;
    const endVal = startVal + len;
    if (endVal > str.length) {
      return { valid: false, fields, error: `Valor truncado no campo ${id}.` };
    }
    fields[id] = str.slice(startVal, endVal);
    pos = endVal;
  }

  if (!fields['63'] || fields['63'].length !== 4) {
    return { valid: false, fields, error: 'Campo CRC16 (63) ausente ou inválido.' };
  }

  const expectedCrc = crc16ccitt(str.slice(0, -4));
  if (fields['63'] !== expectedCrc) {
    return {
      valid: false,
      fields,
      error: `CRC16 inválido: esperado ${expectedCrc}, recebido ${fields['63']}.`,
    };
  }

  return { valid: true, fields };
}
