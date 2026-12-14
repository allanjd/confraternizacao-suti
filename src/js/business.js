/**
 * Regras de negócio puras da Confraternização da Equipe SUTI.
 * - Capacidade máxima travada em 35 vagas (28 colaboradores isentos + acompanhantes pagos R$ 45,00).
 * - Confirmação e bloqueio imediato da vaga do acompanhante ao subir comprovante (quando há vaga livre).
 * - Somente o organizador pode cancelar uma vaga de acompanhante confirmada (devolvendo +1 vaga).
 * - Atualização automática em tempo real + trava definitiva após o colaborador clicar em "Finalizar".
 */

import {
  ATTENDANCE,
  COLLEAGUE_COUNT,
  COMPANION_PRICE,
  COMPANION_STATUS,
  DEFAULT_CONFIG,
  MAX_CAPACITY,
  createInitialAwardsState,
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
  let acompanhantesExtrasOcupados = 0;
  let acompanhantesExtrasConfirmados = 0;
  let totalAcompanhantesSolicitados = 0;
  let acompanhantesCancelados = 0;
  let finalizados = 0;

  for (const c of colleagues) {
    if (c.attendance === ATTENDANCE.YES) {
      colegasConfirmados += 1;
    } else if (c.attendance === ATTENDANCE.NO) {
      desistencias += 1;
    } else {
      semResposta += 1;
    }

    if (c.finalized) {
      finalizados += 1;
    }

    if (c.attendance === ATTENDANCE.YES && c.hasCompanion) {
      totalAcompanhantesSolicitados += 1;
      if (c.companionPaid) {
        acompanhantesPagos += 1;
      } else if (c.companionCancelled) {
        acompanhantesCancelados += 1;
      }
    }

    if (c.attendance === ATTENDANCE.YES && Array.isArray(c.extraCompanions)) {
      for (const ec of c.extraCompanions) {
        if (!ec || ec.cancelled) {
          if (ec?.cancelled) acompanhantesCancelados += 1;
          continue;
        }
        acompanhantesExtrasOcupados += 1;
        if (ec.paid) {
          acompanhantesExtrasConfirmados += 1;
        }
      }
    }
  }

  const totalAcompanhantesConfirmados = acompanhantesPagos + acompanhantesExtrasConfirmados;
  const totalAcompanhantesOcupandoVaga = acompanhantesPagos + acompanhantesExtrasOcupados;
  const pessoasConfirmadas = colegasConfirmados + totalAcompanhantesConfirmados;
  const ocupacaoEfetivaEReservada = colegasConfirmados + semResposta + totalAcompanhantesOcupandoVaga;
  const vagasLivresAcompanhantes = Math.max(0, MAX_CAPACITY - ocupacaoEfetivaEReservada);

  const acompanhantesNaoPagos =
    totalAcompanhantesSolicitados - acompanhantesPagos - (cCancelCount(colleagues));
  const aguardandoPagamento = vagasLivresAcompanhantes > 0 ? Math.max(0, acompanhantesNaoPagos) : 0;
  const filaDeEspera = vagasLivresAcompanhantes === 0 ? Math.max(0, acompanhantesNaoPagos) : 0;

  return {
    capacidadeTotal: MAX_CAPACITY,
    totalColegas: colleagues.length,
    colegasConfirmados,
    pessoasConfirmadas,
    desistencias,
    semResposta,
    finalizados,
    acompanhantesPagos: totalAcompanhantesConfirmados,
    acompanhantesExtrasOcupados,
    acompanhantesExtrasConfirmados,
    acompanhantesCancelados,
    totalAcompanhantesSolicitados: totalAcompanhantesSolicitados + acompanhantesExtrasOcupados,
    aguardandoPagamento,
    filaDeEspera,
    ocupacaoEfetivaEReservada,
    vagasLivresAcompanhantes,
    capacidadeAtingida: vagasLivresAcompanhantes === 0,
    arrecadacaoConfirmada: totalAcompanhantesConfirmados * COMPANION_PRICE,
    vagasLiberadasPorDesistencia: desistencias,
  };
}

function cCancelCount(colleagues) {
  let count = 0;
  for (const c of colleagues) {
    if (c.attendance === ATTENDANCE.YES && c.hasCompanion && c.companionCancelled) {
      count += 1;
    }
  }
  return count;
}

/**
 * Retorna o status dinâmico do acompanhante de um colaborador:
 * - "pago": comprovante enviado com vaga livre ou confirmado pelo organizador (vaga bloqueada)
 * - "cancelado": vaga cancelada pelo organizador (vaga devolvida; colaborador precisa regularizar)
 * - "aguardando_pagamento": sem comprovante ainda e existem vagas livres (> 0)
 * - "fila_de_espera": sem confirmação e vagas livres === 0
 * - "sem_acompanhante": colaborador não vai ou não informou acompanhante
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
  if (colleague.companionCancelled) {
    return COMPANION_STATUS.CANCELLED;
  }
  return metrics.vagasLivresAcompanhantes > 0
    ? COMPANION_STATUS.AWAITING_PAYMENT
    : COMPANION_STATUS.WAITLIST;
}

/**
 * Localiza um colaborador estritamente pelo e-mail institucional cadastrado na lista dos 28.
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
 * Atualiza a resposta de presença e acompanhante de um colaborador:
 * - Impede edições do colaborador após "Finalizar" (somente o organizador pode alterar).
 * - Ao subir o comprovante de pagamento com vaga disponível, confirma e bloqueia imediatamente a vaga do acompanhante.
 * - Uma vez bloqueada a vaga do acompanhante, o colaborador não pode removê-la/cancelá-la sozinho (somente o organizador).
 * - Respeita estritamente a trava máxima de 35 vagas.
 *
 * @param {object} state
 * @param {number} colleagueId
 * @param {object} payload
 * @param {object} [options]
 */
export function updateColleagueRsvp(
  state,
  colleagueId,
  payload,
  options = {}
) {
  const {
    allowOrganizerBypassReceipt = false,
    isOrganizer = false,
    autoSave = false,
  } = options;

  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado na lista oficial dos 28 participantes.' };
  }

  const current = state.colleagues[idx];

  // Trava pós-finalização para o colaborador
  if (current.finalized && !isOrganizer) {
    return {
      ok: false,
      error:
        'Sua resposta já foi finalizada e não pode mais ser editada. Caso queira alterar algo, entre em contato com a organização.',
    };
  }

  const nextAttendance = payload.attendance;
  if (![ATTENDANCE.YES, ATTENDANCE.NO, ATTENDANCE.UNANSWERED].includes(nextAttendance)) {
    return { ok: false, error: 'Opção de presença inválida.' };
  }

  // Se o acompanhante já teve a vaga confirmada/bloqueada, apenas o organizador pode cancelar
  if (current.hasCompanion && current.companionPaid && !isOrganizer) {
    const triesToCancelAttendance = nextAttendance !== ATTENDANCE.YES;
    const triesToRemoveCompanion = payload.hasCompanion === false;
    const triesToRemoveReceipt = payload.receipt === null;
    if (triesToCancelAttendance || triesToRemoveCompanion || triesToRemoveReceipt) {
      return {
        ok: false,
        error:
          'A vaga do acompanhante já está confirmada e bloqueada. Apenas a organização pode cancelar ou alterar essa vaga.',
      };
    }
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);

  // Impede reativação de "Não vou" -> "Vou" se a lotação de 35 vagas já estiver cheia
  const wasOccupyingSpot = current.attendance !== ATTENDANCE.NO;
  const willOccupySpot = nextAttendance !== ATTENDANCE.NO;
  if (!wasOccupyingSpot && willOccupySpot && metricsBefore.ocupacaoEfetivaEReservada >= MAX_CAPACITY) {
    return {
      ok: false,
      error:
        'Capacidade máxima de 35 vagas já atingida (a vaga liberada anteriormente foi preenchida por acompanhante). Procure a organização.',
    };
  }

  let hasCompanion = false;
  let companionName = '';
  let companionPaid = false;
  let companionCancelled = false;
  let companionCancelReason = '';
  let companionRequestedAt = null;
  let receipt = null;
  let justConfirmedCompanion = false;

  if (nextAttendance === ATTENDANCE.YES) {
    hasCompanion = Boolean(payload.hasCompanion);
    if (hasCompanion) {
      companionName = String(payload.companionName ?? current.companionName ?? '').trim();
      if (!autoSave && companionName.length < 3) {
        return {
          ok: false,
          error: 'Informe o nome completo do acompanhante (mínimo de 3 caracteres).',
        };
      }

      receipt = payload.receipt !== undefined ? payload.receipt : current.receipt;
      if (!autoSave && !receipt && !allowOrganizerBypassReceipt) {
        return {
          ok: false,
          error: 'É obrigatório anexar o comprovante de pagamento Pix (imagem ou PDF) para confirmar o acompanhante.',
        };
      }

      const isNewReceiptUploaded = Boolean(
        payload.receipt &&
          (!current.receipt ||
            payload.receipt.uploadedAt !== current.receipt.uploadedAt ||
            payload.receipt.name !== current.receipt.name)
      );

      companionRequestedAt = current.companionRequestedAt || new Date().toISOString();

      if (current.hasCompanion && current.companionPaid) {
        // Mantém vaga bloqueada
        companionPaid = true;
      } else if (receipt && (isNewReceiptUploaded || !current.companionCancelled)) {
        // REGRA PRINCIPAL: subiu comprovante -> confirma e bloqueia a vaga imediatamente se houver vaga livre!
        if (metricsBefore.vagasLivresAcompanhantes > 0) {
          companionPaid = true;
          companionCancelled = false;
          companionCancelReason = '';
          justConfirmedCompanion = true;
        } else {
          // Sem vaga livre no momento -> entra na Fila de Espera (trava de 35 vagas mantida)
          companionPaid = false;
          companionCancelled = false;
          companionCancelReason = '';
        }
      } else {
        companionPaid = false;
        companionCancelled = Boolean(current.companionCancelled);
        companionCancelReason = current.companionCancelReason || '';
      }
    }
  }

  const now = new Date().toISOString();
  const updatedColleague = {
    ...current,
    attendance: nextAttendance,
    hasCompanion,
    companionName,
    companionPaid,
    companionCancelled,
    companionCancelReason,
    companionRequestedAt,
    receipt,
    finalized: isOrganizer && payload.finalized !== undefined ? Boolean(payload.finalized) : current.finalized,
    finalizedAt:
      isOrganizer && payload.finalized === false
        ? null
        : isOrganizer && payload.finalized === true
          ? current.finalizedAt || now
          : current.finalizedAt,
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

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    colleague: updatedColleague,
    metrics: nextMetrics,
    companionStatus: getCompanionStatus(updatedColleague, nextMetrics),
    justConfirmedCompanion,
  };
}

/**
 * Finaliza a resposta do colaborador, travando edições futuras pelo próprio colaborador.
 * Valida presença escolhida e, se houver acompanhante, nome completo + comprovante anexado.
 *
 * @param {object} state
 * @param {number} colleagueId
 */
export function finalizeColleagueRsvp(state, colleagueId) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const current = state.colleagues[idx];
  if (current.finalized) {
    return {
      ok: true,
      alreadyFinalized: true,
      state,
      colleague: current,
      metrics: computeDashboardMetrics(state.colleagues),
      companionStatus: getCompanionStatus(current, computeDashboardMetrics(state.colleagues)),
    };
  }

  if (current.attendance !== ATTENDANCE.YES && current.attendance !== ATTENDANCE.NO) {
    return {
      ok: false,
      error: 'Selecione primeiro se você vai ("Sim, eu vou!") ou se não vai ("Não vou") antes de finalizar.',
    };
  }

  if (current.attendance === ATTENDANCE.YES && current.hasCompanion) {
    if (String(current.companionName || '').trim().length < 3) {
      return {
        ok: false,
        error: 'Informe o nome completo do acompanhante (mínimo de 3 caracteres) antes de finalizar.',
      };
    }
    if (!current.receipt) {
      return {
        ok: false,
        error: 'Anexe o comprovante de pagamento Pix (imagem ou PDF) do acompanhante antes de finalizar.',
      };
    }
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);
  let companionPaid = Boolean(current.hasCompanion && current.companionPaid);
  let justConfirmedCompanion = false;

  if (
    current.attendance === ATTENDANCE.YES &&
    current.hasCompanion &&
    current.receipt &&
    !companionPaid &&
    !current.companionCancelled &&
    metricsBefore.vagasLivresAcompanhantes > 0
  ) {
    companionPaid = true;
    justConfirmedCompanion = true;
  }

  const now = new Date().toISOString();
  const updatedColleague = {
    ...current,
    companionPaid,
    finalized: true,
    finalizedAt: now,
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);

  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return {
      ok: false,
      error: 'Operação bloqueada: excede a capacidade máxima de 35 vagas.',
    };
  }

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    colleague: updatedColleague,
    metrics: nextMetrics,
    companionStatus: getCompanionStatus(updatedColleague, nextMetrics),
    justConfirmedCompanion,
  };
}

/**
 * Permite ao organizador reabrir ou travar a edição de um colaborador.
 */
export function setColleagueFinalizedStatus(state, colleagueId, finalized) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) return { ok: false, error: 'Colaborador não encontrado.' };

  const now = new Date().toISOString();
  const target = Boolean(finalized);
  const nextColleagues = state.colleagues.map((c, i) =>
    i === idx
      ? {
          ...c,
          finalized: target,
          finalizedAt: target ? c.finalizedAt || now : null,
          updatedAt: now,
        }
      : c
  );

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    metrics: computeDashboardMetrics(nextColleagues),
  };
}

/**
 * Permite que um colaborador que confirmou presença ("Vou") desista de ir ("Não vou"),
 * mesmo após já ter finalizado sua resposta, liberando imediatamente sua vaga (e a do acompanhante, se houver).
 *
 * @param {object} state
 * @param {number} colleagueId
 */
export function withdrawColleagueAttendance(state, colleagueId) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const current = state.colleagues[idx];
  if (current.attendance === ATTENDANCE.NO) {
    return { ok: false, error: 'Sua desistência já está registrada.' };
  }

  const hadPaidCompanion = Boolean(
    current.attendance === ATTENDANCE.YES && current.hasCompanion && current.companionPaid
  );
  const activeExtras = Array.isArray(current.extraCompanions)
    ? current.extraCompanions.filter((ec) => ec && !ec.cancelled)
    : [];
  const now = new Date().toISOString();

  const updatedColleague = {
    ...current,
    attendance: ATTENDANCE.NO,
    hasCompanion: false,
    companionName: '',
    companionPaid: false,
    companionCancelled: false,
    companionCancelReason: '',
    companionRequestedAt: null,
    receipt: null,
    extraCompanions: (current.extraCompanions || []).map((ec) =>
      ec && !ec.cancelled
        ? {
            ...ec,
            paid: false,
            cancelled: true,
            cancelReason: 'Desistência do colaborador titular',
          }
        : ec
    ),
    finalized: true,
    finalizedAt: current.finalizedAt || now,
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    colleague: updatedColleague,
    metrics: nextMetrics,
    releasedSpots: 1 + (hadPaidCompanion ? 1 : 0) + activeExtras.length,
  };
}

/**
 * Permite que um colaborador cuja vaga de acompanhante foi cancelada pela organização
 * envie um novo comprovante (substituindo o anterior), mesmo que já tenha finalizado.
 * - Se houver vaga livre, reconfirma e bloqueia a vaga imediatamente.
 * - Se as 35 vagas já estiverem ocupadas, coloca na Fila de Espera (respeitando a trava).
 *
 * @param {object} state
 * @param {number} colleagueId
 * @param {object} newReceipt
 */
export function replaceCancelledCompanionReceipt(state, colleagueId, newReceipt) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const current = state.colleagues[idx];
  if (current.attendance !== ATTENDANCE.YES || !current.hasCompanion || !current.companionCancelled) {
    return {
      ok: false,
      error: 'O reenvio de comprovante só está disponível quando a vaga do acompanhante foi cancelada pela organização.',
    };
  }

  if (!newReceipt || typeof newReceipt !== 'object') {
    return { ok: false, error: 'Selecione um arquivo válido de comprovante (imagem ou PDF).' };
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);
  const canConfirmNow = metricsBefore.vagasLivresAcompanhantes > 0;
  const now = new Date().toISOString();

  const updatedColleague = {
    ...current,
    receipt: newReceipt,
    companionPaid: canConfirmNow,
    companionCancelled: false,
    companionCancelReason: '',
    companionRequestedAt: now,
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);

  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return { ok: false, error: 'Operação bloqueada: excede o limite máximo de 35 vagas.' };
  }

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
    colleague: updatedColleague,
    metrics: nextMetrics,
    companionStatus: getCompanionStatus(updatedColleague, nextMetrics),
    justConfirmedCompanion: canConfirmNow,
  };
}

/**
 * Confirma ou cancela a vaga de um acompanhante (Modo Organizador).
 * - Confirmar ("Pago"): bloqueia 1 vaga (respeitando o limite rigoroso de 35 vagas).
 * - Cancelar: libera +1 vaga imediatamente e registra o motivo para o colaborador regularizar.
 *
 * @param {object} state
 * @param {number} colleagueId
 * @param {boolean} markAsPaid
 * @param {string} [cancelReason='']
 */
export function setCompanionPaymentStatus(state, colleagueId, markAsPaid, cancelReason = '') {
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
  if (current.companionPaid === targetPaid && (!targetPaid ? current.companionCancelled : true)) {
    return { ok: true, state, colleague: current, metrics: computeDashboardMetrics(state.colleagues) };
  }

  const metricsBefore = computeDashboardMetrics(state.colleagues);

  if (targetPaid && !current.companionPaid && metricsBefore.vagasLivresAcompanhantes <= 0) {
    return {
      ok: false,
      error:
        'Confirmação bloqueada: não há vaga livre disponível no momento (35/35 vagas ocupadas ou reservadas). Aguarde uma desistência ou cancele outra vaga.',
    };
  }

  const now = new Date().toISOString();
  const updatedColleague = {
    ...current,
    companionPaid: targetPaid,
    companionCancelled: !targetPaid,
    companionCancelReason: targetPaid ? '' : String(cancelReason || '').trim(),
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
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
    colleague: updatedColleague,
    metrics: nextMetrics,
  };
}

/**
 * Monta assunto, corpo e link mailto: padronizados para notificações de confirmação e cancelamento de vaga.
 *
 * @param {'confirmation'|'cancellation'} type
 * @param {object} colleague
 * @param {object} config
 * @param {{ reason?: string }} [extra]
 */
export function buildNotificationEmailData(type, colleague, config, extra = {}) {
  const eventTitle = config?.eventTitle || DEFAULT_CONFIG.eventTitle;
  const eventDate = config?.eventDate || DEFAULT_CONFIG.eventDate;
  const eventLocation = config?.eventLocation || DEFAULT_CONFIG.eventLocation;
  const contact = config?.organizerContact || DEFAULT_CONFIG.organizerContact;
  const companionText = colleague.hasCompanion
    ? `Acompanhante: ${colleague.companionName || '(não informado)'} (R$ 45,00 · TxID ${colleague.txId})`
    : 'Acompanhante: Nenhum';

  let subject = '';
  let body = '';

  if (type === 'cancellation') {
    const reason = String(extra.reason || colleague.companionCancelReason || '').trim();
    subject = `Atenção: Vaga de acompanhante cancelada — ${eventTitle} (${colleague.txId})`;
    body = [
      `Olá, ${colleague.name}!`,
      '',
      `Informamos que a vaga do seu acompanhante (${colleague.companionName || 'Acompanhante'}) na ${eventTitle} foi CANCELADA pela organização e retornou para a disponibilidade geral.`,
      reason ? `Motivo informado: ${reason}` : 'Motivo: pendência na validação do comprovante de pagamento Pix.',
      '',
      `Identificador Pix (TxID): ${colleague.txId}`,
      '',
      `Por favor, entre em contato com ${contact} o quanto antes para verificar o ocorrido e regularizar sua situação.`,
    ].join('\n');
  } else {
    subject = `Vaga confirmada — ${eventTitle} (${colleague.txId})`;
    const statusLine = colleague.hasCompanion
      ? colleague.companionPaid
        ? 'Sua vaga e a vaga do seu acompanhante estão CONFIRMADAS e reservadas!'
        : 'Sua presença está confirmada e o seu acompanhante está registrado na Fila de Espera.'
      : colleague.attendance === ATTENDANCE.NO
        ? 'Registramos que você não poderá comparecer nesta edição.'
        : 'Sua presença (isenta) está CONFIRMADA!';

    body = [
      `Olá, ${colleague.name}!`,
      '',
      statusLine,
      '',
      `Evento: ${eventTitle}`,
      `Data/Horário: ${eventDate}`,
      `Local: ${eventLocation}`,
      companionText,
      '',
      `Caso precise alterar qualquer informação após a finalização, entre em contato com ${contact}.`,
    ].join('\n');
  }

  const mailtoUrl = `mailto:${encodeURIComponent(colleague.email)}?subject=${encodeURIComponent(
    subject
  )}&body=${encodeURIComponent(body)}`;

  return {
    to: colleague.email,
    subject,
    body,
    mailtoUrl,
  };
}

/**
 * Atualiza nomes e e-mails institucionais da lista dos 28 colaboradores (Modo Organizador).
 * Valida unicidade de e-mails e mantém rigorosamente 28 registros com TxID FESTA01..FESTA28.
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
    const companionCancelled = hasCompanion && !companionPaid && Boolean(item.companionCancelled);

    normalizedColleagues.push({
      id: i + 1,
      txId: formatTxId(i + 1),
      name,
      email,
      attendance,
      hasCompanion,
      companionName,
      companionPaid,
      companionCancelled,
      companionCancelReason: companionCancelled ? String(item.companionCancelReason || '').trim() : '',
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
      extraCompanions: attendance === ATTENDANCE.YES ? normalizeExtraCompanions(item.extraCompanions) : [],
      finalized: Boolean(item.finalized),
      finalizedAt: item.finalized ? item.finalizedAt || null : null,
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
  const parsedCooldown = Number(rawCfg.extraCompanionCooldownHours);
  const normalizedConfig = {
    ...DEFAULT_CONFIG,
    eventTitle: String(rawCfg.eventTitle || DEFAULT_CONFIG.eventTitle).trim(),
    eventSubtitle: String(rawCfg.eventSubtitle || DEFAULT_CONFIG.eventSubtitle).trim(),
    eventDate: String(rawCfg.eventDate || DEFAULT_CONFIG.eventDate).trim(),
    eventLocation: String(rawCfg.eventLocation || DEFAULT_CONFIG.eventLocation).trim(),
    organizerContact: String(rawCfg.organizerContact || DEFAULT_CONFIG.organizerContact).trim(),
    organizerPin: String(rawCfg.organizerPin || DEFAULT_CONFIG.organizerPin).trim() || DEFAULT_CONFIG.organizerPin,
    pixKey: String(rawCfg.pixKey ?? DEFAULT_CONFIG.pixKey).trim(),
    pixReceiverName: String(rawCfg.pixReceiverName || DEFAULT_CONFIG.pixReceiverName).trim(),
    pixReceiverCity: String(rawCfg.pixReceiverCity || DEFAULT_CONFIG.pixReceiverCity).trim(),
    backendUrl: String(rawCfg.backendUrl ?? DEFAULT_CONFIG.backendUrl ?? '').trim(),
    requireEmailOtp: Boolean(rawCfg.requireEmailOtp),
    extraCompanionCooldownHours:
      Number.isFinite(parsedCooldown) && parsedCooldown >= 0
        ? parsedCooldown
        : DEFAULT_CONFIG.extraCompanionCooldownHours,
  };

  return {
    ok: true,
    state: {
      version: 2,
      updatedAt: rawData.updatedAt || new Date().toISOString(),
      config: normalizedConfig,
      colleagues: normalizedColleagues,
      awards: normalizeAwardsState(rawData.awards, normalizedColleagues),
    },
  };
}

// ---------------------------------------------------------------------------
// Módulo SUTI AWARDS (Votação entre Colaboradores)
// ---------------------------------------------------------------------------

/**
 * Normaliza o estado do módulo SUTI AWARDS mantendo retrocompatibilidade
 * com estados antigos que ainda não possuíam a propriedade `awards`.
 */
export function normalizeAwardsState(rawAwards, colleagues = []) {
  const defaults = createInitialAwardsState();
  if (!rawAwards || typeof rawAwards !== 'object') {
    return defaults;
  }

  const validColleagueIds = new Set(colleagues.map((c) => Number(c.id)));
  const rawCats = Array.isArray(rawAwards.categories) ? rawAwards.categories : defaults.categories;
  const seenCatIds = new Set();
  const categories = [];

  for (const cat of rawCats) {
    if (!cat || typeof cat !== 'object') continue;
    const id = String(cat.id || '').trim() || `cat_${categories.length + 1}`;
    const title = String(cat.title || '').trim();
    if (!title || seenCatIds.has(id)) continue;
    seenCatIds.add(id);
    categories.push({
      id,
      emoji: String(cat.emoji || '🏆').trim() || '🏆',
      title,
      description: String(cat.description || '').trim(),
    });
  }

  const validCatIds = new Set(categories.map((c) => c.id));

  const rawCounts =
    rawAwards.countsByCategory && typeof rawAwards.countsByCategory === 'object' ? rawAwards.countsByCategory : {};
  const countsByCategory = {};
  for (const [catId, nomineeMap] of Object.entries(rawCounts)) {
    if (!validCatIds.has(catId) || !nomineeMap || typeof nomineeMap !== 'object') continue;
    const cleanMap = {};
    for (const [rawNomId, rawQty] of Object.entries(nomineeMap)) {
      const nomId = Number(rawNomId);
      const qty = Math.floor(Number(rawQty) || 0);
      if (!Number.isInteger(nomId) || qty <= 0) continue;
      if (validColleagueIds.size > 0 && !validColleagueIds.has(nomId)) continue;
      cleanMap[String(nomId)] = qty;
    }
    if (Object.keys(cleanMap).length > 0) {
      countsByCategory[catId] = cleanMap;
    }
  }

  const rawParticipation =
    rawAwards.votedCategoriesByVoter && typeof rawAwards.votedCategoriesByVoter === 'object'
      ? rawAwards.votedCategoriesByVoter
      : {};
  const votedCategoriesByVoter = {};
  for (const [rawVoterId, catTimestamps] of Object.entries(rawParticipation)) {
    const voterId = Number(rawVoterId);
    if (!Number.isInteger(voterId) || (validColleagueIds.size > 0 && !validColleagueIds.has(voterId))) continue;
    if (!catTimestamps || typeof catTimestamps !== 'object') continue;
    const cleanCats = {};
    for (const [catId, ts] of Object.entries(catTimestamps)) {
      if (!validCatIds.has(catId) || !ts) continue;
      cleanCats[catId] = String(ts);
    }
    if (Object.keys(cleanCats).length > 0) {
      votedCategoriesByVoter[String(voterId)] = cleanCats;
    }
  }

  return {
    votingOpen: rawAwards.votingOpen !== undefined ? Boolean(rawAwards.votingOpen) : true,
    resultsPublished: Boolean(rawAwards.resultsPublished),
    categories,
    countsByCategory,
    votedCategoriesByVoter,
  };
}

/**
 * Retorna a lista de colegas elegíveis para receber voto de um votante:
 * - Apenas quem confirmou presença ("vou").
 * - Exclui o próprio votante (sem autovoto).
 */
export function getEligibleAwardsNominees(state, voterId) {
  return state.colleagues
    .filter((c) => c.attendance === ATTENDANCE.YES && c.id !== voterId)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Registra o voto anônimo de um colaborador em UMA categoria específica.
 * Regras:
 * - Todos os 28 colaboradores cadastrados podem votar (independente de ir ou não).
 * - Só podem receber votos colegas que confirmaram presença ("vou"), excluindo autovoto.
 * - Não grava quem votou em quem: incrementa apenas a contagem da categoria/indicado e
 *   registra o timestamp de participação do votante naquela categoria para impedir voto duplicado.
 */
export function castAwardsCategoryVote(state, voterId, categoryId, nomineeId) {
  const voter = state.colleagues.find((c) => c.id === voterId);
  if (!voter) {
    return { ok: false, error: 'Colaborador não encontrado na lista oficial.' };
  }

  const awards = normalizeAwardsState(state.awards, state.colleagues);
  if (!awards.votingOpen) {
    return { ok: false, error: 'A votação do SUTI AWARDS está encerrada pela organização.' };
  }

  const category = awards.categories.find((c) => c.id === categoryId);
  if (!category) {
    return { ok: false, error: 'Categoria não encontrada.' };
  }

  const voterKey = String(voterId);
  const existingParticipation = awards.votedCategoriesByVoter[voterKey] || {};
  if (existingParticipation[categoryId]) {
    return {
      ok: false,
      error: `Você já registrou seu voto em "${category.title}". Não é permitido votar mais de uma vez na mesma categoria.`,
    };
  }

  const targetId = Number(nomineeId);
  const nominee = state.colleagues.find((c) => c.id === targetId);
  if (!nominee) {
    return { ok: false, error: 'Indicado selecionado não pertence à lista oficial dos 28 colaboradores.' };
  }
  if (nominee.id === voterId) {
    return { ok: false, error: 'Você não pode votar em si mesmo! Escolha um colega confirmado.' };
  }
  if (nominee.attendance !== ATTENDANCE.YES) {
    return {
      ok: false,
      error: 'Só podem receber votos colegas que confirmaram presença na confraternização.',
    };
  }

  const now = new Date().toISOString();
  const prevCatCounts = awards.countsByCategory[categoryId] || {};
  const nomineeKey = String(targetId);

  const nextCountsByCategory = {
    ...awards.countsByCategory,
    [categoryId]: {
      ...prevCatCounts,
      [nomineeKey]: (prevCatCounts[nomineeKey] || 0) + 1,
    },
  };

  const nextVotedByVoter = {
    ...awards.votedCategoriesByVoter,
    [voterKey]: {
      ...existingParticipation,
      [categoryId]: now,
    },
  };

  return {
    ok: true,
    votedAt: now,
    voterParticipation: nextVotedByVoter[voterKey],
    state: {
      ...state,
      updatedAt: now,
      awards: {
        ...awards,
        countsByCategory: nextCountsByCategory,
        votedCategoriesByVoter: nextVotedByVoter,
      },
    },
  };
}

/**
 * Calcula a apuração completa do SUTI AWARDS por categoria (apenas contagens anônimas).
 */
export function computeAwardsResults(state) {
  const awards = normalizeAwardsState(state.awards, state.colleagues);
  const colleagueById = new Map(state.colleagues.map((c) => [c.id, c]));

  const participantKeys = Object.keys(awards.votedCategoriesByVoter).filter(
    (k) => Object.keys(awards.votedCategoriesByVoter[k] || {}).length > 0
  );

  const categoriesResults = awards.categories.map((cat) => {
    const catCounts = awards.countsByCategory[cat.id] || {};
    let totalVotes = 0;

    for (const [nomKey, qty] of Object.entries(catCounts)) {
      if (!colleagueById.has(Number(nomKey))) continue;
      totalVotes += Number(qty) || 0;
    }

    const ranking = Object.entries(catCounts)
      .filter(([nomKey, qty]) => colleagueById.has(Number(nomKey)) && Number(qty) > 0)
      .map(([nomKey, qty]) => {
        const nomId = Number(nomKey);
        const person = colleagueById.get(nomId);
        const votes = Number(qty);
        return {
          colleagueId: nomId,
          name: person.name,
          txId: person.txId,
          votes,
          percentage: totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0,
        };
      })
      .sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name, 'pt-BR'));

    return {
      ...cat,
      totalVotes,
      ranking,
    };
  });

  return {
    votingOpen: awards.votingOpen,
    resultsPublished: awards.resultsPublished,
    totalVotersParticipated: participantKeys.length,
    categories: categoriesResults,
  };
}

/**
 * Atualiza configurações e categorias do SUTI AWARDS (exclusivo do Organizador).
 */
export function updateAwardsSettings(state, updates = {}) {
  const awards = normalizeAwardsState(state.awards, state.colleagues);

  let nextCategories = awards.categories;
  if (updates.categories !== undefined) {
    if (!Array.isArray(updates.categories) || updates.categories.length === 0) {
      return { ok: false, error: 'Mantenha pelo menos 1 categoria ativa no SUTI AWARDS.' };
    }
    const seen = new Set();
    const cleaned = [];
    for (let i = 0; i < updates.categories.length; i += 1) {
      const item = updates.categories[i];
      const title = String(item?.title || '').trim();
      if (title.length < 3) {
        return { ok: false, error: `Informe um título com pelo menos 3 caracteres para a categoria #${i + 1}.` };
      }
      let id = String(item?.id || '').trim() || `cat_${Date.now()}_${i + 1}`;
      while (seen.has(id)) {
        id = `${id}_${i + 1}`;
      }
      seen.add(id);
      cleaned.push({
        id,
        emoji: String(item?.emoji || '🏆').trim() || '🏆',
        title,
        description: String(item?.description || '').trim(),
      });
    }
    nextCategories = cleaned;
  }

  const now = new Date().toISOString();
  const nextAwards = normalizeAwardsState(
    {
      ...awards,
      votingOpen: updates.votingOpen !== undefined ? Boolean(updates.votingOpen) : awards.votingOpen,
      resultsPublished:
        updates.resultsPublished !== undefined ? Boolean(updates.resultsPublished) : awards.resultsPublished,
      categories: nextCategories,
    },
    state.colleagues
  );

  return {
    ok: true,
    state: {
      ...state,
      updatedAt: now,
      awards: nextAwards,
    },
  };
}

// ---------------------------------------------------------------------------
// Módulo de Acompanhantes Extras (Reserva + Cooldown Parametrizável)
// ---------------------------------------------------------------------------

export function normalizeExtraCompanions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const cleaned = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim();
    if (!name) continue;
    const paid = Boolean(item.paid);
    const cancelled = !paid && Boolean(item.cancelled);
    cleaned.push({
      id: String(item.id || `ext_${i + 1}`).trim(),
      name,
      paid,
      cancelled,
      cancelReason: cancelled ? String(item.cancelReason || '').trim() : '',
      reservedAt: item.reservedAt || null,
      confirmedAt: paid ? item.confirmedAt || item.reservedAt || null : null,
      receipt:
        item.receipt && typeof item.receipt === 'object'
          ? {
              name: String(item.receipt.name || 'comprovante'),
              type: String(item.receipt.type || 'application/octet-stream'),
              size: Number(item.receipt.size || 0),
              dataUrl: item.receipt.dataUrl ? String(item.receipt.dataUrl) : null,
              driveUrl: item.receipt.driveUrl ? String(item.receipt.driveUrl) : null,
              uploadedAt: item.receipt.uploadedAt || null,
            }
          : null,
    });
  }
  return cleaned;
}

/**
 * Verifica se o colaborador pode adicionar um novo acompanhante extra agora:
 * - Precisa ter confirmado presença ("vou").
 * - Precisa haver ao menos 1 vaga livre no totalizador (35 vagas).
 * - Não pode ter adicionado nenhum acompanhante ativo (confirmado/reservado, não cancelado)
 *   dentro da janela de `extraCompanionCooldownHours` (padrão 23h; 0 desativa a trava).
 */
export function getExtraCompanionEligibility(state, colleagueId, nowMs = Date.now()) {
  const colleague = state.colleagues.find((c) => c.id === colleagueId);
  if (!colleague) {
    return { canAdd: false, reason: 'Colaborador não encontrado.', freeSpots: 0, remainingMs: 0, nextAllowedAt: null };
  }

  const metrics = computeDashboardMetrics(state.colleagues);
  const freeSpots = metrics.vagasLivresAcompanhantes;

  if (colleague.attendance !== ATTENDANCE.YES) {
    return {
      canAdd: false,
      reason: 'Confirme sua presença ("Sim, eu vou!") para poder adicionar acompanhantes.',
      freeSpots,
      remainingMs: 0,
      nextAllowedAt: null,
    };
  }

  if (freeSpots <= 0) {
    return {
      canAdd: false,
      reason: 'Todas as 35 vagas da confraternização já estão ocupadas ou reservadas no momento.',
      freeSpots: 0,
      remainingMs: 0,
      nextAllowedAt: null,
    };
  }

  const rawCooldown = Number(state.config?.extraCompanionCooldownHours);
  const cooldownHours = Number.isFinite(rawCooldown) && rawCooldown >= 0 ? rawCooldown : 23;

  if (cooldownHours > 0) {
    const timestamps = [];
    if (colleague.hasCompanion && colleague.companionPaid) {
      const ts = Date.parse(colleague.companionRequestedAt || colleague.updatedAt || '');
      if (Number.isFinite(ts)) timestamps.push(ts);
    }
    if (Array.isArray(colleague.extraCompanions)) {
      for (const ec of colleague.extraCompanions) {
        if (!ec || ec.cancelled) continue;
        const ts = Date.parse(ec.confirmedAt || ec.reservedAt || '');
        if (Number.isFinite(ts)) timestamps.push(ts);
      }
    }

    if (timestamps.length > 0) {
      const latestTs = Math.max(...timestamps);
      const cooldownMs = cooldownHours * 3600 * 1000;
      const elapsed = nowMs - latestTs;
      if (elapsed < cooldownMs) {
        const remainingMs = cooldownMs - elapsed;
        const nextAllowedAt = new Date(latestTs + cooldownMs).toISOString();
        const totalMins = Math.ceil(remainingMs / 60000);
        const hrs = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        const waitLabel = hrs > 0 ? `${hrs}h ${mins}min` : `${mins}min`;
        return {
          canAdd: false,
          reason: `Você adicionou um acompanhante recentemente. Próxima liberação em ${waitLabel}.`,
          freeSpots,
          remainingMs,
          nextAllowedAt,
        };
      }
    }
  }

  return {
    canAdd: true,
    reason: '',
    freeSpots,
    remainingMs: 0,
    nextAllowedAt: null,
  };
}

/**
 * Reserva imediatamente 1 vaga extra para o colaborador (ocupando a vaga no totalizador),
 * aguardando a confirmação pelo envio do comprovante Pix (R$ 45,00).
 */
export function reserveExtraCompanion(state, colleagueId, companionName, nowIso = new Date().toISOString()) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const cleanName = String(companionName || '').trim();
  if (cleanName.length < 3) {
    return { ok: false, error: 'Informe o nome completo do acompanhante (mínimo de 3 caracteres).' };
  }

  const nowMs = Date.parse(nowIso) || Date.now();
  const eligibility = getExtraCompanionEligibility(state, colleagueId, nowMs);
  if (!eligibility.canAdd) {
    return { ok: false, error: eligibility.reason };
  }

  const current = state.colleagues[idx];
  const extras = Array.isArray(current.extraCompanions) ? current.extraCompanions : [];
  const newExtra = {
    id: `ext_${nowMs}_${extras.length + 1}`,
    name: cleanName,
    paid: false,
    cancelled: false,
    cancelReason: '',
    reservedAt: nowIso,
    confirmedAt: null,
    receipt: null,
  };

  const updatedColleague = {
    ...current,
    extraCompanions: [...extras, newExtra],
    updatedAt: nowIso,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);
  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return { ok: false, error: 'Capacidade máxima de 35 vagas atingida.' };
  }

  return {
    ok: true,
    extraCompanion: newExtra,
    colleague: updatedColleague,
    metrics: nextMetrics,
    state: {
      ...state,
      updatedAt: nowIso,
      colleagues: nextColleagues,
    },
  };
}

/**
 * Anexa o comprovante Pix de um acompanhante extra reservado (ou reenvia após cancelamento),
 * confirmando a vaga imediatamente.
 */
export function attachExtraCompanionReceipt(state, colleagueId, extraId, receipt, nowIso = new Date().toISOString()) {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }
  if (!receipt || typeof receipt !== 'object') {
    return { ok: false, error: 'Selecione um comprovante válido.' };
  }

  const current = state.colleagues[idx];
  const extras = Array.isArray(current.extraCompanions) ? current.extraCompanions : [];
  const ecIdx = extras.findIndex((e) => e.id === extraId);
  if (ecIdx === -1) {
    return { ok: false, error: 'Acompanhante extra não encontrado.' };
  }

  const target = extras[ecIdx];
  const metricsBefore = computeDashboardMetrics(state.colleagues);
  if (target.cancelled && metricsBefore.vagasLivresAcompanhantes <= 0) {
    return {
      ok: false,
      error: 'Não há vaga livre disponível no momento para reconfirmar este acompanhante (35/35 vagas ocupadas).',
    };
  }

  const updatedExtra = {
    ...target,
    paid: true,
    cancelled: false,
    cancelReason: '',
    confirmedAt: target.confirmedAt || nowIso,
    receipt,
  };

  const updatedColleague = {
    ...current,
    extraCompanions: extras.map((e, i) => (i === ecIdx ? updatedExtra : e)),
    updatedAt: nowIso,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);
  if (nextMetrics.ocupacaoEfetivaEReservada > MAX_CAPACITY) {
    return { ok: false, error: 'Operação bloqueada: excede 35 vagas.' };
  }

  return {
    ok: true,
    extraCompanion: updatedExtra,
    colleague: updatedColleague,
    metrics: nextMetrics,
    state: {
      ...state,
      updatedAt: nowIso,
      colleagues: nextColleagues,
    },
  };
}

/**
 * Confirma ou cancela a vaga de um acompanhante extra (Modo Organizador).
 * Cancelar libera +1 vaga imediatamente para ser usada por qualquer colega.
 */
export function setExtraCompanionStatus(state, colleagueId, extraId, markAsPaid, cancelReason = '') {
  const idx = state.colleagues.findIndex((c) => c.id === colleagueId);
  if (idx === -1) {
    return { ok: false, error: 'Colaborador não encontrado.' };
  }

  const current = state.colleagues[idx];
  const extras = Array.isArray(current.extraCompanions) ? current.extraCompanions : [];
  const ecIdx = extras.findIndex((e) => e.id === extraId);
  if (ecIdx === -1) {
    return { ok: false, error: 'Acompanhante extra não encontrado.' };
  }

  const target = extras[ecIdx];
  const targetPaid = Boolean(markAsPaid);
  const metricsBefore = computeDashboardMetrics(state.colleagues);

  if (targetPaid && target.cancelled && metricsBefore.vagasLivresAcompanhantes <= 0) {
    return {
      ok: false,
      error: 'Confirmação bloqueada: 35/35 vagas ocupadas ou reservadas.',
    };
  }

  const now = new Date().toISOString();
  const updatedExtra = {
    ...target,
    paid: targetPaid,
    cancelled: !targetPaid,
    cancelReason: targetPaid ? '' : String(cancelReason || '').trim(),
    confirmedAt: targetPaid ? target.confirmedAt || now : target.confirmedAt,
  };

  const updatedColleague = {
    ...current,
    extraCompanions: extras.map((e, i) => (i === ecIdx ? updatedExtra : e)),
    updatedAt: now,
  };

  const nextColleagues = state.colleagues.map((c, i) => (i === idx ? updatedColleague : c));
  const nextMetrics = computeDashboardMetrics(nextColleagues);

  return {
    ok: true,
    extraCompanion: updatedExtra,
    colleague: updatedColleague,
    metrics: nextMetrics,
    state: {
      ...state,
      updatedAt: now,
      colleagues: nextColleagues,
    },
  };
}

export const EXTRA_RESERVATION_EXPIRATION_MS = 60 * 60 * 1000; // 1 hora

/**
 * Cancela automaticamente reservas de acompanhantes extras que ficaram mais de 1 hora
 * sem envio do comprovante Pix, devolvendo as vagas para a disponibilidade geral.
 */
export function expirePendingExtraCompanions(state, nowMs = Date.now()) {
  let expiredCount = 0;
  const nowIso = new Date(nowMs).toISOString();

  const nextColleagues = state.colleagues.map((colleague) => {
    if (!Array.isArray(colleague.extraCompanions) || colleague.extraCompanions.length === 0) {
      return colleague;
    }

    let colleagueChanged = false;
    const nextExtras = colleague.extraCompanions.map((ec) => {
      if (!ec || ec.paid || ec.cancelled || ec.receipt || !ec.reservedAt) {
        return ec;
      }
      const reservedMs = Date.parse(ec.reservedAt);
      if (!Number.isFinite(reservedMs)) return ec;
      if (nowMs - reservedMs >= EXTRA_RESERVATION_EXPIRATION_MS) {
        expiredCount += 1;
        colleagueChanged = true;
        return {
          ...ec,
          paid: false,
          cancelled: true,
          cancelReason: 'Reserva expirada automaticamente após 1 hora sem envio do comprovante Pix.',
        };
      }
      return ec;
    });

    if (!colleagueChanged) return colleague;
    return {
      ...colleague,
      extraCompanions: nextExtras,
      updatedAt: nowIso,
    };
  });

  if (expiredCount === 0) {
    return {
      ok: true,
      expiredCount: 0,
      metrics: computeDashboardMetrics(state.colleagues),
      state,
    };
  }

  return {
    ok: true,
    expiredCount,
    metrics: computeDashboardMetrics(nextColleagues),
    state: {
      ...state,
      updatedAt: nowIso,
      colleagues: nextColleagues,
    },
  };
}

