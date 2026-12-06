/**
 * Exportação CSV (compatível com Excel pt-BR via UTF-8 BOM e separador ;)
 * e parser de importação rápida em lote para os 28 colegas.
 */

import { ATTENDANCE, COMPANION_PRICE, COMPANION_STATUS } from './constants.js';
import { computeDashboardMetrics, getCompanionStatus } from './business.js';

const ATTENDANCE_LABELS = {
  [ATTENDANCE.YES]: 'Vou',
  [ATTENDANCE.NO]: 'Não vou',
  [ATTENDANCE.UNANSWERED]: 'Sem resposta',
};

const COMPANION_STATUS_LABELS = {
  [COMPANION_STATUS.NONE]: 'Sem acompanhante',
  [COMPANION_STATUS.AWAITING_PAYMENT]: 'Aguardando Comprovante',
  [COMPANION_STATUS.PAID]: 'Confirmado (Pago)',
  [COMPANION_STATUS.WAITLIST]: 'Fila de Espera',
  [COMPANION_STATUS.CANCELLED]: 'Cancelado pela Organização',
};

/**
 * Escapa uma célula CSV segundo RFC 4180 para separador ponto-e-vírgula (;).
 * Também neutraliza injeção de fórmulas em planilhas (=, +, -, @ no início).
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Gera string CSV completa com UTF-8 BOM para abrir corretamente acentos e colunas no Excel.
 * @param {object} state
 * @returns {string}
 */
export function exportStateToCsv(state) {
  const metrics = computeDashboardMetrics(state.colleagues);
  const headers = [
    'Nº',
    'TxID Pix',
    'Colaborador',
    'E-mail Institucional',
    'Presença',
    'Finalizado',
    'Acompanhante (0/1)',
    'Nome do Acompanhante',
    'Status do Acompanhante',
    'Valor Acompanhante (R$)',
    'Comprovante Anexado',
    'Arquivo / Link do Comprovante',
    'Atualizado Em',
  ];

  const rows = [headers.map(escapeCsvCell).join(';')];

  for (const colleague of state.colleagues) {
    const status = getCompanionStatus(colleague, metrics);
    const hasCompanion = colleague.attendance === ATTENDANCE.YES && colleague.hasCompanion;
    const receiptInfo = colleague.receipt
      ? colleague.receipt.driveUrl || colleague.receipt.name || 'Anexado'
      : '';

    const line = [
      colleague.id,
      colleague.txId,
      colleague.name,
      colleague.email,
      ATTENDANCE_LABELS[colleague.attendance] || 'Sem resposta',
      colleague.finalized ? 'Sim' : 'Não',
      hasCompanion ? 1 : 0,
      hasCompanion ? colleague.companionName : '',
      COMPANION_STATUS_LABELS[status] || 'Sem acompanhante',
      hasCompanion ? COMPANION_PRICE.toFixed(2).replace('.', ',') : '0,00',
      colleague.receipt ? 'Sim' : 'Não',
      receiptInfo,
      colleague.updatedAt || '',
    ];

    rows.push(line.map(escapeCsvCell).join(';'));
  }

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/**
 * Faz parsing de uma lista colada pelo organizador (uma linha por colega:
 * "Nome; email@dominio" ou "Nome, email@dominio" ou "Nome\temail@dominio").
 *
 * @param {string} rawText
 * @returns {{ ok: boolean, entries?: Array<{ name: string, email: string }>, error?: string }}
 */
export function parseBulkColleaguesText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { ok: false, error: 'Cole ao menos uma linha no formato "Nome Completo; email@instituicao.gov.br".' };
  }

  const entries = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Ignora cabeçalho comum se colado do Excel
    if (i === 0 && /e-?mail/i.test(line) && /nome/i.test(line)) {
      continue;
    }

    let parts;
    if (line.includes('\t')) {
      parts = line.split('\t');
    } else if (line.includes(';')) {
      parts = line.split(';');
    } else if (line.includes(',')) {
      parts = line.split(',');
    } else {
      return {
        ok: false,
        error: `Linha ${i + 1} sem separador (; , ou Tab): "${line}"`,
      };
    }

    const cleaned = parts.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length < 2) {
      return {
        ok: false,
        error: `Linha ${i + 1} incompleta (esperado Nome e E-mail): "${line}"`,
      };
    }

    // Encontra qual coluna é o e-mail para aceitar tanto "Nome; email" quanto "email; Nome"
    const emailIdx = cleaned.findIndex((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c));
    if (emailIdx === -1) {
      return {
        ok: false,
        error: `Linha ${i + 1} não contém um e-mail válido: "${line}"`,
      };
    }
    const email = cleaned[emailIdx].toLowerCase();
    const name = cleaned.filter((_, idx) => idx !== emailIdx).join(' ').trim();
    if (name.length < 2) {
      return {
        ok: false,
        error: `Linha ${i + 1} sem nome válido: "${line}"`,
      };
    }
    entries.push({ name, email });
  }

  return { ok: true, entries };
}
