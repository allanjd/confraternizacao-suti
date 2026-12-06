/**
 * Regras de negócio puras da Confraternização da Equipe SUTI.
 * Garante invariantes de capacidade (máximo 35 vagas), liberação dinâmica por desistências,
 * efetivação de acompanhantes apenas após pagamento confirmado ("Pago") e cálculo de fila de espera.
 */

import {
  ATTENDANCE,
  COLLEAGUE_COUNT,
  COMPANION_PRICE,
  COMPANION_STATUS,
  DEFAULT_CONFIG,
  MAX_CAPACITY,
  formatTxId,
} from './constants.js';

/**
 * Normaliza um e-mail para comparação estrita (minúsculas e sem espaços nas pontas).
 * @param {string} email
 * @returns {string}
 */
export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/**
 * Calcula todos os indicadores do painel em tempo real.
 * Fórmula exata de vagas livres para acompanhantes:
 * Math.max(0, 35 - colegasConfirmados - colegasSemResposta - acompanhantesPagos)
 *
 * @param {Array<object>} colleagues
 */
export function computeDashboardMetrics(colleagues) {
  let colegasConfirmados = 0;
  let desistencias = 0;
  let semResposta = 0;
  let acompanhantesPagos = 0;
  let totalAcompanhantesSolicitados = 0;

  for (const c of colleagues) {
    if (c.attendance === ATTENDANCE.YES) {
      colegasConfirmados += 1;
    } else if (c.attendance === ATTENDANCE.NO) {
      desistencias += 1;
    } else {
      semResposta += 1;
    }

    if (c.attendance === ATTENDANCE.YES && c.hasCompanion) {
      totalAcompanhantesSolicitados += 1;
      if (c.companionPaid) {
        acompanhantesPagos += 1;
      }
    }
  }

  const pessoasConfirmadas = colegasConfirmados + acompanhantesPagos;
  const ocupacaoEfetivaEReservada = colegasConfirmados + semResposta + acompanhantesPagos;
  const vagasLivresAcompanhantes = Math.max(
    0,
    MAX_CAPACITY - colegasConfirmados - semResposta - acompanhantesPagos
  );

  // Conta pendentes conforme a disponibilidade real no momento
  const acompanhantesNaoPagos = totalAcompanhantesSolicitados - acompanhantesPagos;
  const aguardandoPagamento = vagasLivresAcompanhantes > 0 ? acompanhantesNaoPagos : 0;
  const filaDeEspera = vagasLivresAcompanhantes === 0 ? acompanhantesNaoPagos : 0;

  return {
    capacidadeTotal: MAX_CAPACITY,
    totalColegas: colleagues.length,
    colegasConfirmados,
    pessoasConfirmadas,
    desistencias,
    semResposta,
    acompanhantesPagos,
    totalAcompanhantesSolicitados,
    aguardandoPagamento,
    filaDeEspera,
    ocupacaoEfetivaEReservada,
    vagasLivresAcompanhantes,
    capacidadeAtingida: vagasLivresAcompanhantes === 0,
    arrecadacaoConfirmada: acompanhantesPagos * COMPANION_PRICE,
    vagasLiberadasPorDesistencia: desistencias,
  };
}

/**
 * Retorna o status dinâmico do acompanhante de um colega conforme o estado atual das vagas.
 * - "pago": pagamento de R$ 45,00 confirmado pelo organizador (vaga garantida)
 * - "aguardando_pagamento": sem pagamento confirmado e existem vagas livres (> 0)
 * - "fila_de_espera": sem pagamento confirmado e vagas livres === 0
 * - "sem_acompanhante": colega não vai ou não informou acompanhante
 *
 * @param {object} colleague
 * @param {object} metrics
 * @returns {string}
 */
export function getCompanionStatus(colleague, metrics) {
  if (colleague.attendance !== ATTENDANCE.YES || !colleague.hasCompanion) {
    return COMPANION_STATUS.NONE;
  }
  if (colleague.companionPaid) {
    return COMPANION_STATUS.PAID;
  }
  return metrics.vagasLivresAcompanhantes > 0
    ? COMPANION_STATUS.AWAITING_PAYMENT
    : COMPANION_STATUS.WAITLIST;
}

/**
 * Localiza um colega estritamente pelo e-mail institucional cadastrado na lista dos 28 colegas.
 * @param {object} state
 * @param {string} email
 * @returns {object|null}
 */
export function findColleagueByEmail(state, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return state.colleagues.find((c) => normalizeEmail(c.email) === normalized) || null;
}

/**
 * Atualiza a resposta de presença e acompanhante de um colega, aplicando rigorosamente:
 * - Validação de presença ('vou' | 'nao_vou')
 * - Trava de capacidade máxima de 35 vagas (impede reativação de 'nao_vou' -> 'vou' se lotação já estiver em 35)
 * - Máximo 1 acompanhante por colega (0 ou 1)
 * - Nome completo obrigatório e comprovante obrigatório quando acompanhante = 1
 *
 * @param {object} state
 * @param {number} colleagueId
 * @param {object} payload
 * @param {'vou'|'nao_vou'|'sem_resposta'} payload.attendance
 * @param {boolean} payload.hasCompanion
 * @param {string} payload.companionName
 * @param {object|null} payload.receipt
 * @param {boolean} [options.allowOrganizerBypassReceipt=false]
 * @returns {{ ok: boolean, state?: object, error?: string, companionStatus?: string }}
 */
export function updateColleagueRsvp(
  state,
  colleagueId,
  payload,
  options = { allowOrganizerBypassReceipt: false }
) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado na lista oficial dos 28 participantes.' };
  }

  const current = state.colleagues[idx];
  const nextAttendance = payload.attendance;

  if (![ATTENDANCE.YES, ATTENDANCE.NO, ATTENDANCE.UNANSWERED].includes(nextAttendance)) {
    return { ok: false, error: 'Opção de presença inválida.' };
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);

  // Se o colaborador estava em "Não vou" (vaga já liberada) e tenta ocupar vaga novamente ("Vou" ou "Sem resposta"),
  // verifica se a soma não ultrapassará 35 vagas.
  const wasOccupyingSpot = current.attendance !== ATTENDANCE.NO;
  const willOccupySpot = nextAttendance !== ATTENDANCE.NO;
  if (!wasOccupyingSpot && willOccupySpot && metricsBefore.ocupacaoEfetivaEReservada >= MAX_CAPACITY) {
    return {
      ok: false,
      error:
        'Capacidade máxima de 35 vagas já atingida (a vaga liberada anteriormente foi preenchida por acompanhante pago). Procure o organizador.',
    };
  }

  let hasCompanion = false;
  let companionName = '';
  let companionPaid = false;
  let companionRequestedAt = null;
  let receipt = null;

  if (nextAttendance === ATTENDANCE.YES) {
    hasCompanion = Boolean(payload.hasCompanion);
    if (hasCompanion) {
      companionName = String(payload.companionName || '').trim();
      if (companionName.length < 3) {
        return {
          ok: false,
          error: 'Informe o nome completo do acompanhante (mínimo de 3 caracteres).',
        };
      }

      receipt = payload.receipt !== undefined ? payload.receipt : current.receipt;
      if (!receipt && !options.allowOrganizerBypassReceipt) {
        return {
          ok: false,
          error: 'É obrigatório anexar o comprovante de pagamento Pix (imagem ou PDF) para registrar acompanhante.',
        };
      }

      // Mantém status de pagamento já confirmado caso o colaborador apenas edite dados
      companionPaid = Boolean(current.hasCompanion && current.companionPaid);
      companionRequestedAt = current.companionRequestedAt || new Date().toISOString();
    }
  }

  const now = new Date().toISOString();
  const updatedColleague = {
    ...current,
    attendance: nextAttendance,
    hasCompanion,
    companionName,
    companionPaid,
    companionRequestedAt,
    receipt,
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);

  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return {
      ok: false,
      error: 'Operação bloqueada: excede a capacidade máxima de 35 vagas da festa.',
    };
  }

  const nextState = {
    ...state,
    updatedAt: now,
    colleagues: nextColleagues,
  };

  return {
    ok: true,
    state: nextState,
    colleague: updatedColleague,
    metrics: nextMetrics,
    companionStatus: getCompanionStatus(updatedColleague, nextMetrics),
  };
}

/**
 * Alterna ou define o status de pagamento de um acompanhante (Modo Organizador).
 * Bloqueia estritamente a confirmação de pagamento ("Pago") quando não há vaga livre disponível.
 *
 * @param {object} state
 * @param {number} colleagueId
 * @param {boolean} markAsPaid
 * @returns {{ ok: boolean, state?: object, error?: string, metrics?: object }}
 */
export function setCompanionPaymentStatus(state, colleagueId, markAsPaid) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const current = state.colleagues[idx];
  if (current.attendance !== ATTENDANCE.YES || !current.hasCompanion) {
    return {
      ok: false,
      error: 'Este colaborador não possui acompanhante registrado com presença confirmada.',
    };
  }

  const targetPaid = Boolean(markAsPaid);
  if (current.companionPaid === targetPaid) {
    return { ok: true, state, metrics: computeDashboardMetrics(state.colleagues) };
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);

  // Trava rigorosa de capacidade máxima ao efetivar vaga de acompanhante
  if (targetPaid && metricsBefore.vagasLivresAcompanhantes <= 0) {
    return {
      ok: false,
      error:
        'Confirmação bloqueada: não há vaga livre disponível no momento (35/35 vagas ocupadas ou reservadas). Aguarde uma desistência ou estorne outro pagamento.',
    };
  }

  const now = new Date().toISOString();
  const nextColleagues = state.colleagues.map((c, i) =>
    i === idx ? { ...c, companionPaid: targetPaid, updatedAt: now } : c
  );

  const nextMetrics = computeDashboardMetrics(nextColleagues);
  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return {
      ok: false,
      error: 'Confirmação bloqueada: limite máximo de 35 vagas excedido.',
    };
  }

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    metrics: nextMetrics,
  };
}

/**
 * Atualiza nomes e e-mails institucionais da lista dos 28 colaboradores (Modo Organizador).
 * Valida unicidade de e-mails e mantém rigorosamente 28 registros com TxID FESTA01..FESTA28.
 *
 * @param {object} state
 * @param {Array<{ id: number, name: string, email: string }>} updates
 */
export function updateColleaguesDirectory(state, updates) {
  if (!Array.isArray(updates) || updates.length !== COLLEAGUE_COUNT) {
    return {
      ok: false,
      error: `A lista deve conter exatamente ${COLLEAGUE_COUNT} colaboradores.`,
    };
  }

  const seenEmails = new Set();
  const nextColleagues = [];

  for (let i = 0; i < COLLEAGUE_COUNT; i += 1) {
    const existing = state.colleagues[i];
    const incoming = updates[i];
    const name = String(incoming.name || '').trim();
    const email = normalizeEmail(incoming.email);

    if (name.length < 2) {
      return { ok: false, error: `Informe um nome válido para o colaborador #${i + 1}.` };
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: `E-mail institucional inválido para o colaborador #${i + 1} (${name}).` };
    }
    if (seenEmails.has(email)) {
      return { ok: false, error: `E-mail duplicado encontrado: ${email}. Cada colaborador deve ter um e-mail único.` };
    }
    seenEmails.add(email);

    nextColleagues.push({
      ...existing,
      id: i + 1,
      txId: formatTxId(i + 1),
      name,
      email,
    });
  }

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: new Date().toISOString(),
      colleagues: nextColleagues,
    },
  };
}

/**
 * Valida e sanitiza um objeto de estado importado via JSON,
 * garantindo integridade dos 28 colaboradores e a trava de capacidade máxima de 35 vagas.
 *
 * @param {unknown} rawData
 * @returns {{ ok: boolean, state?: object, error?: string }}
 */
export function validateAndNormalizeImportedState(rawData) {
  if (!rawData || typeof rawData !== 'object') {
    return { ok: false, error: 'Arquivo JSON inválido: estrutura principal ausente.' };
  }

  if (!Array.isArray(rawData.colleagues) || rawData.colleagues.length !== COLLEAGUE_COUNT) {
    return {
      ok: false,
      error: `O arquivo JSON deve conter exatamente ${COLLEAGUE_COUNT} colaboradores cadastrados.`,
    };
  }

  const seenEmails = new Set();
  const normalizedColleagues = [];

  for (let i = 0; i < COLLEAGUE_COUNT; i += 1) {
    const item = rawData.colleagues[i];
    if (!item || typeof item !== 'object') {
      return { ok: false, error: `Registro do colaborador #${i + 1} inválido.` };
    }
    const name = String(item.name || '').trim();
    const email = normalizeEmail(item.email);
    if (!name || !email) {
      return { ok: false, error: `Nome ou e-mail ausente no colaborador #${i + 1}.` };
    }
    if (seenEmails.has(email)) {
      return { ok: false, error: `E-mail duplicado no JSON: ${email}.` };
    }
    seenEmails.add(email);

    const attendance = [ATTENDANCE.YES, ATTENDANCE.NO, ATTENDANCE.UNANSWERED].includes(item.attendance)
      ? item.attendance
      : ATTENDANCE.UNANSWERED;

    const hasCompanion = attendance === ATTENDANCE.YES && Boolean(item.hasCompanion);
    const companionName = hasCompanion ? String(item.companionName || '').trim() : '';
    const companionPaid = hasCompanion && Boolean(item.companionPaid);

    normalizedColleagues.push({
      id: i + 1,
      txId: formatTxId(i + 1),
      name,
      email,
      attendance,
      hasCompanion,
      companionName,
      companionPaid,
      companionRequestedAt: hasCompanion ? item.companionRequestedAt || null : null,
      receipt:
        hasCompanion && item.receipt && typeof item.receipt === 'object'
          ? {
              name: String(item.receipt.name || 'comprovante'),
              type: String(item.receipt.type || 'application/octet-stream'),
              size: Number(item.receipt.size || 0),
              dataUrl: item.receipt.dataUrl ? String(item.receipt.dataUrl) : null,
              driveUrl: item.receipt.driveUrl ? String(item.receipt.driveUrl) : null,
              uploadedAt: item.receipt.uploadedAt || null,
            }
          : null,
      updatedAt: item.updatedAt || null,
    });
  }

  const metrics = computeDashboardMetrics(normalizedColleagues);
  if (metrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return {
      ok: false,
      error: `Importação bloqueada: o arquivo soma ${metrics.ocupacaoEfetivaEReservada} vagas ocupadas/reservadas, excedendo o máximo de ${MAX_CAPACITY}.`,
    };
  }

  const rawCfg = rawData.config && typeof rawData.config === 'object' ? rawData.config : {};
  const normalizedConfig = {
    ...DEFAULT_CONFIG,
    eventTitle: String(rawCfg.eventTitle || DEFAULT_CONFIG.eventTitle).trim(),
    eventSubtitle: String(rawCfg.eventSubtitle || DEFAULT_CONFIG.eventSubtitle).trim(),
    eventDate: String(rawCfg.eventDate || DEFAULT_CONFIG.eventDate).trim(),
    eventLocation: String(rawCfg.eventLocation || DEFAULT_CONFIG.eventLocation).trim(),
    organizerPin: String(rawCfg.organizerPin || DEFAULT_CONFIG.organizerPin).trim() || DEFAULT_CONFIG.organizerPin,
    pixKey: String(rawCfg.pixKey ?? DEFAULT_CONFIG.pixKey).trim(),
    pixReceiverName: String(rawCfg.pixReceiverName || DEFAULT_CONFIG.pixReceiverName).trim(),
    pixReceiverCity: String(rawCfg.pixReceiverCity || DEFAULT_CONFIG.pixReceiverCity).trim(),
    backendUrl: String(rawCfg.backendUrl || '').trim(),
    requireEmailOtp: Boolean(rawCfg.requireEmailOtp),
  };

  return {
    ok: true,
    state: {
      version: 1,
      updatedAt: rawData.updatedAt || new Date().toISOString(),
      config: normalizedConfig,
      colleagues: normalizedColleagues,
    },
  };
}
