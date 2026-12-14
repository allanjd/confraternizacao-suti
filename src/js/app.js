/**
 * Controlador principal da aplicação web — Confraternização da Equipe SUTI.
 * - Atualização automática dos campos em tempo real (sem botão "Salvar").
 * - Confirmação e bloqueio imediato da vaga do acompanhante ao subir comprovante (quando há vaga livre).
 * - Cancelamento de vaga exclusivo do organizador (com notificação por e-mail).
 * - Botão "Finalizar" trava permanentemente a edição do colaborador (alterações apenas com a organização).
 */

import {
  ATTENDANCE,
  COMPANION_PRICE,
  COMPANION_STATUS,
  IS_HOMOLOG,
  MAX_CAPACITY,
  STORAGE_KEY,
  createInitialState,
} from './constants.js';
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
  normalizeAwardsState,
  normalizeEmail,
  replaceCancelledCompanionReceipt,
  reserveExtraCompanion,
  setCompanionPaymentStatus,
  setExtraCompanionStatus,
  updateAwardsSettings,
  updateColleagueRsvp,
  updateColleaguesDirectory,
  validateAndNormalizeImportedState,
  withdrawColleagueAttendance,
} from './business.js';
import { generatePixBrCode, normalizePixText, validatePixBrCode } from './pix.js';
import { renderQrSvg } from './qr.js';
import { exportStateToCsv, parseBulkColleaguesText } from './csv.js';
import {
  attachRemoteExtraCompanionReceipt,
  castRemoteAwardsVote,
  expireRemotePendingExtras,
  fetchRemoteMyAwardsParticipation,
  fetchRemoteState,
  finalizeRemoteRsvp,
  loadColleagueSession,
  loadLocalState,
  pushRemoteOrganizerAction,
  replaceRemoteReceipt,
  requestEmailOtp,
  reserveRemoteExtraCompanion,
  saveColleagueSession,
  saveLocalState,
  submitRemoteRsvp,
  verifyEmailOtp,
  withdrawRemoteAttendance,
} from './storage.js';

// ---------------------------------------------------------------------------
// Estado em memória da interface
// ---------------------------------------------------------------------------
let appState = loadLocalState();
let activeView = 'colleague'; // 'colleague' | 'organizer'
let organizerUnlocked = false;
let activeOrgTab = 'guests'; // 'guests' | 'directory' | 'settings' | 'export'
let orgFilter = 'all';
let orgSearchQuery = '';
let colleagueSession = loadColleagueSession(); // { colleagueId, email, token } | null
let pendingOtpEmail = null;
let draftReceipt = null;
let companionNameDebounceTimer = null;
let activeReceiptModalColleagueId = null;
let activeReceiptModalExtraId = null;
let activeCancelExtraId = null;
let extraModalBusy = false;
let latestAutoSaveSeq = 0;
let remoteWriteQueue = Promise.resolve();
let initialRemoteSyncPromise = null;
let formHasPendingInteraction = false;
let finalizeModalBusy = false;

// ---------------------------------------------------------------------------
// Utilitários de DOM e Formatação
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatDateTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatFileSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SU';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function showToast(message, variant = 'info') {
  const container = $('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${variant}`;
  toast.textContent = message;
  container.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 4500);
}

function setAlert(el, message) {
  if (!message) {
    el.classList.add('is-hidden');
    el.textContent = '';
  } else {
    el.textContent = message;
    el.classList.remove('is-hidden');
  }
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getAttendanceBadgeHtml(attendance) {
  if (attendance === ATTENDANCE.YES) {
    return '<span class="status-badge badge-green">Vou</span>';
  }
  if (attendance === ATTENDANCE.NO) {
    return '<span class="status-badge badge-red">Não vou</span>';
  }
  return '<span class="status-badge badge-yellow">Sem resposta</span>';
}

function getCompanionBadgeHtml(status) {
  switch (status) {
    case COMPANION_STATUS.PAID:
      return '<span class="status-badge badge-green">Confirmado</span>';
    case COMPANION_STATUS.AWAITING_PAYMENT:
      return '<span class="status-badge badge-yellow">Aguardando Compr.</span>';
    case COMPANION_STATUS.WAITLIST:
      return '<span class="status-badge badge-red">Fila de Espera</span>';
    case COMPANION_STATUS.CANCELLED:
      return '<span class="status-badge badge-red">Cancelado</span>';
    default:
      return '<span class="status-badge badge-neutral">Sem acompanhante</span>';
  }
}

function hasRemoteBackend() {
  return Boolean(appState.config.backendUrl && appState.config.backendUrl.trim());
}

// ---------------------------------------------------------------------------
// Persistência e Sincronização
// ---------------------------------------------------------------------------
function commitState(nextState) {
  const saved = saveLocalState(nextState);
  if (!saved.ok) {
    showToast(saved.error, 'danger');
    return false;
  }
  appState = nextState;
  renderAll();
  return true;
}

async function syncFromRemoteIfConfigured(silent = true) {
  if (!hasRemoteBackend()) return;
  const res = await fetchRemoteState(appState.config.backendUrl);
  if (res.ok && res.state) {
    if (formHasPendingInteraction && silent) {
      return;
    }
    const merged = {
      ...res.state,
      config: {
        ...res.state.config,
        backendUrl: res.state.config.backendUrl || appState.config.backendUrl,
      },
    };
    saveLocalState(merged);
    appState = merged;

    // Se OTP por e-mail estiver ativo no servidor, invalida sessões antigas sem token
    if (appState.config.requireEmailOtp && colleagueSession && !colleagueSession.token) {
      colleagueSession = null;
      saveColleagueSession(null);
      showToast('A verificação por código OTP está ativa. Informe seu e-mail para receber o código.', 'info');
    }

    renderAll();
    const active = getActiveColleague();
    if (active && !formHasPendingInteraction) {
      populateColleagueFormFromState(active);
    }
    if (!silent) showToast('Dados sincronizados com a planilha Google Sheets!', 'success');
  } else if (!silent) {
    showToast(res.error || 'Não foi possível sincronizar com o servidor.', 'danger');
  }
}

async function runAsyncExtraExpirationCheck() {
  try {
    const hasAnyPending = appState.colleagues.some(
      (c) =>
        Array.isArray(c.extraCompanions) &&
        c.extraCompanions.some((ec) => ec && !ec.paid && !ec.cancelled && !ec.receipt)
    );
    if (!hasAnyPending) return;

    if (hasRemoteBackend()) {
      const res = await expireRemotePendingExtras(appState.config.backendUrl);
      if (res?.ok && res.expiredCount > 0 && res.state && !formHasPendingInteraction) {
        const validated = validateAndNormalizeImportedState(res.state);
        if (validated.ok) {
          commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
          });
        }
      }
    } else {
      const localRes = expirePendingExtraCompanions(appState);
      if (localRes.expiredCount > 0) {
        commitState(localRes.state);
      }
    }
  } catch {
    // Checagem assíncrona em background não deve interromper a experiência do usuário
  }
}

// ---------------------------------------------------------------------------
// Renderização Global (Cabeçalho, Hero, Dashboard)
// ---------------------------------------------------------------------------
function renderHeaderAndHero() {
  const cfg = appState.config;
  const titleText = IS_HOMOLOG ? `[HOMOLOGAÇÃO] ${cfg.eventTitle}` : cfg.eventTitle;
  document.title = titleText;
  $('header-event-title').textContent = titleText;
  $('hero-title').textContent = cfg.eventTitle;
  $('hero-subtitle').textContent = cfg.eventSubtitle;
  $('hero-date').textContent = cfg.eventDate;
  $('hero-location').textContent = cfg.eventLocation;

  const syncEl = $('sync-indicator');
  const syncText = $('sync-indicator-text');
  if (hasRemoteBackend()) {
    syncEl.classList.add('is-remote');
    syncText.textContent =
      (IS_HOMOLOG ? 'HOMOLOG · ' : '') + (cfg.requireEmailOtp ? 'Google Sheets + OTP' : 'Google Sheets Online');
  } else {
    syncEl.classList.remove('is-remote');
    syncText.textContent = IS_HOMOLOG ? 'HOMOLOG · Modo Local' : 'Modo Local';
  }

  const authHint = $('colleague-auth-mode-hint');
  if (hasRemoteBackend() && cfg.requireEmailOtp) {
    authHint.textContent = 'Um código OTP de 6 dígitos será enviado para o seu e-mail institucional cadastrado.';
  } else {
    authHint.textContent = 'Validação estrita contra a lista oficial dos 28 colaboradores cadastrados.';
  }
}

function renderDashboard() {
  const m = computeDashboardMetrics(appState.colleagues);
  const showOrganizerDashboard = activeView === 'organizer' && organizerUnlocked;

  $('dashboard-public').classList.toggle('is-hidden', showOrganizerDashboard);
  $('dashboard-organizer').classList.toggle('is-hidden', !showOrganizerDashboard);

  // 1) Painel simplificado (visão do colaborador: 3 indicadores essenciais)
  $('metric-pessoas-confirmadas').textContent = String(m.pessoasConfirmadas);
  $('metric-faltam-responder').textContent = String(m.semResposta);
  $('metric-vagas-livres-publico').textContent = String(m.vagasLivresAcompanhantes);

  const publicFreeCard = $('kpi-public-free');
  const publicFreeFoot = $('metric-vagas-livres-publico-foot');
  if (m.capacidadeAtingida) {
    publicFreeCard.classList.remove('is-available');
    publicFreeCard.classList.add('is-full');
    publicFreeFoot.textContent = 'Fila de espera ativa';
  } else {
    publicFreeCard.classList.remove('is-full');
    publicFreeCard.classList.add('is-available');
    publicFreeFoot.textContent =
      m.vagasLivresAcompanhantes === 1 ? '1 vaga disponível' : 'Disponíveis agora';
  }

  // 2) Painel gerencial completo (visão exclusiva do Modo Organizador desbloqueado)
  $('metric-capacidade-total').textContent = String(m.capacidadeTotal);
  $('metric-colegas-confirmados').textContent = String(m.colegasConfirmados);
  $('metric-desistencias').textContent = String(m.desistencias);
  $('metric-desistencias-foot').textContent = `"Não vou" (+${m.vagasLiberadasPorDesistencia} ${
    m.vagasLiberadasPorDesistencia === 1 ? 'vaga liberada' : 'vagas liberadas'
  })`;
  $('metric-sem-resposta').textContent = String(m.semResposta);
  $('metric-acompanhantes-pagos').textContent = String(m.acompanhantesPagos);
  $('metric-arrecadacao-foot').textContent = `${formatCurrency(m.arrecadacaoConfirmada)} confirmados`;
  $('metric-vagas-livres').textContent = String(m.vagasLivresAcompanhantes);

  const freeCard = $('kpi-card-free');
  const freeFoot = $('metric-vagas-livres-foot');
  const statusPill = $('capacity-status-pill');

  if (m.capacidadeAtingida) {
    freeCard.classList.remove('is-available');
    freeCard.classList.add('is-full');
    freeFoot.textContent = 'Capacidade máxima atingida';
    statusPill.textContent = 'Lotação máxima (35/35) · Fila de Espera ativa';
    statusPill.classList.add('is-full');
  } else {
    freeCard.classList.remove('is-full');
    freeCard.classList.add('is-available');
    freeFoot.textContent =
      m.vagasLivresAcompanhantes === 1 ? '1 vaga livre agora' : `${m.vagasLivresAcompanhantes} vagas livres agora`;
    statusPill.textContent = `${m.vagasLivresAcompanhantes} ${
      m.vagasLivresAcompanhantes === 1 ? 'vaga livre' : 'vagas livres'
    } para acompanhantes`;
    statusPill.classList.remove('is-full');
  }

  const toPct = (n) => `${((n / MAX_CAPACITY) * 100).toFixed(2)}%`;
  $('bar-seg-confirmed').style.width = toPct(m.colegasConfirmados);
  $('bar-seg-unanswered').style.width = toPct(m.semResposta);
  $('bar-seg-paid').style.width = toPct(m.acompanhantesPagos);
  $('bar-seg-free').style.width = toPct(m.vagasLivresAcompanhantes);

  const bar = $('occupancy-bar');
  bar.setAttribute('aria-valuenow', String(m.ocupacaoEfetivaEReservada));
  $('occupancy-summary-text').textContent = `${m.ocupacaoEfetivaEReservada} / ${MAX_CAPACITY} ocupadas ou reservadas · ${m.vagasLivresAcompanhantes} livres`;
}

// ---------------------------------------------------------------------------
// Navegação Principal
// ---------------------------------------------------------------------------
function switchMainView(view) {
  activeView = view;
  const isColleague = view === 'colleague';
  const isAwards = view === 'awards';
  const isOrganizer = view === 'organizer';

  $('panel-colleague').classList.toggle('is-hidden', !isColleague);
  $('panel-awards').classList.toggle('is-hidden', !isAwards);
  $('panel-organizer').classList.toggle('is-hidden', !isOrganizer);

  $('nav-tab-colleague').classList.toggle('is-active', isColleague);
  $('nav-tab-colleague').setAttribute('aria-pressed', String(isColleague));
  $('nav-tab-awards').classList.toggle('is-active', isAwards);
  $('nav-tab-awards').setAttribute('aria-pressed', String(isAwards));
  $('nav-tab-organizer').classList.toggle('is-active', isOrganizer);
  $('nav-tab-organizer').setAttribute('aria-pressed', String(isOrganizer));

  renderDashboard();

  if (isOrganizer) {
    renderOrganizerView();
  } else if (isAwards) {
    renderAwardsView();
    syncMyAwardsVotesIfNeeded();
  } else {
    const active = getActiveColleague();
    if (active) populateColleagueFormFromState(active);
    renderColleagueView();
  }
}

// ---------------------------------------------------------------------------
// Visão 1: Área do Colaborador (Auto-Save + Bloqueio Imediato + Finalizar)
// ---------------------------------------------------------------------------
function getActiveColleague() {
  if (!colleagueSession) return null;
  return (
    appState.colleagues.find(
      (c) => c.id === colleagueSession.colleagueId || normalizeEmail(c.email) === normalizeEmail(colleagueSession.email)
    ) || null
  );
}

function renderColleagueView() {
  const colleague = getActiveColleague();
  const loginView = $('colleague-login-view');
  const rsvpView = $('colleague-rsvp-view');

  if (!colleague) {
    loginView.classList.remove('is-hidden');
    rsvpView.classList.add('is-hidden');
    return;
  }

  loginView.classList.add('is-hidden');
  rsvpView.classList.remove('is-hidden');

  const metrics = computeDashboardMetrics(appState.colleagues);
  const compStatus = getCompanionStatus(colleague, metrics);
  const contact = appState.config.organizerContact || 'Organização da Equipe SUTI';

  $('colleague-avatar').textContent = getInitials(colleague.name);
  $('colleague-display-name').textContent = colleague.name;
  $('colleague-display-email').textContent = colleague.email;
  $('colleague-txid-badge').textContent = colleague.txId;

  const badgeEl = $('colleague-current-status-badge');
  badgeEl.className = 'status-badge';
  if (colleague.finalized) {
    badgeEl.classList.add('badge-green');
    badgeEl.textContent = colleague.attendance === ATTENDANCE.NO ? 'Finalizado (Não vou)' : 'Finalizado (Confirmado)';
  } else if (colleague.attendance === ATTENDANCE.YES) {
    badgeEl.classList.add('badge-green');
    badgeEl.textContent = 'Confirmado (Vou)';
  } else if (colleague.attendance === ATTENDANCE.NO) {
    badgeEl.classList.add('badge-red');
    badgeEl.textContent = 'Desistência (Não vou)';
  } else {
    badgeEl.classList.add('badge-yellow');
    badgeEl.textContent = 'Sem resposta';
  }

  // Banner de cancelamento de acompanhante pela organização
  const cancelBanner = $('colleague-cancelled-banner');
  if (colleague.hasCompanion && colleague.companionCancelled) {
    const reasonText = colleague.companionCancelReason
      ? ` Motivo: ${colleague.companionCancelReason}.`
      : '';
    cancelBanner.textContent = `Atenção: a vaga do seu acompanhante foi cancelada pela organização.${reasonText} Entre em contato com ${contact} para regularizar.`;
    cancelBanner.classList.remove('is-hidden');
  } else {
    cancelBanner.classList.add('is-hidden');
  }

  // Alterna entre cartão travado (finalized === true) e formulário com auto-save
  const finalizedCard = $('colleague-finalized-card');
  const rsvpForm = $('colleague-rsvp-form');

  if (colleague.finalized) {
    finalizedCard.classList.remove('is-hidden');
    rsvpForm.classList.add('is-hidden');
    renderFinalizedSummaryCard(colleague, compStatus, contact);
    renderExtraCompanionsSection(colleague);
    return;
  }

  finalizedCard.classList.add('is-hidden');
  rsvpForm.classList.remove('is-hidden');
  renderExtraCompanionsSection(colleague);

  // Trava opções que tentariam remover apenas o acompanhante já bloqueado (mas permite desistência total)
  const companionLocked = Boolean(colleague.hasCompanion && colleague.companionPaid);
  $('rsvp-attendance-no').disabled = false;
  $('companion-count-0').disabled = companionLocked;
  $('btn-remove-my-receipt').classList.toggle('is-hidden', companionLocked);
  $('receipt-status-chip').textContent = companionLocked
    ? 'Vaga confirmada e bloqueada'
    : 'Confirma e bloqueia a vaga';

  if (!formHasPendingInteraction) {
    $('autosave-status-text').textContent = colleague.updatedAt
      ? `Salvo automaticamente às ${formatTime(colleague.updatedAt)}. Ao concluir, clique em "Finalizar Resposta".`
      : 'As alterações são salvas automaticamente conforme você preenche.';
  }

  $('colleague-last-updated').textContent = colleague.updatedAt
    ? `Última atualização: ${formatDateTime(colleague.updatedAt)}`
    : '';

  renderCompanionDynamicBanner(colleague, metrics);
  renderPixBlockForColleague(colleague);
  renderDraftReceiptUI(companionLocked);
}

function renderFinalizedSummaryCard(colleague, compStatus, contact) {
  $('finalized-contact-hint').textContent =
    colleague.attendance === ATTENDANCE.YES
      ? `Caso precise alterar dados ou acompanhante, entre em contato com ${contact}. Se não puder mais ir, você pode desistir abaixo para liberar sua vaga.`
      : `Sua desistência foi registrada e sua vaga já está disponível. Caso queira reverter, entre em contato com ${contact}.`;

  const attendanceLabel =
    colleague.attendance === ATTENDANCE.YES
      ? 'Sim, eu vou! (isento)'
      : colleague.attendance === ATTENDANCE.NO
        ? 'Não vou (vaga liberada)'
        : 'Sem resposta';

  const companionLabel = colleague.hasCompanion
    ? `${escapeHtml(colleague.companionName || 'Acompanhante')} (R$ 45,00)`
    : 'Sem acompanhante';

  $('finalized-summary-grid').innerHTML = `
    <div>
      <dt>Presença</dt>
      <dd>${escapeHtml(attendanceLabel)}</dd>
    </div>
    <div>
      <dt>Finalizado em</dt>
      <dd>${escapeHtml(formatDateTime(colleague.finalizedAt || colleague.updatedAt) || 'Confirmado')}</dd>
    </div>
    <div>
      <dt>Acompanhante</dt>
      <dd>${companionLabel}</dd>
    </div>
    <div>
      <dt>Status do Acompanhante</dt>
      <dd>${getCompanionBadgeHtml(compStatus)}</dd>
    </div>
  `;

  // Exibe caixa para enviar novo comprovante (substituindo o anterior) se o acompanhante foi cancelado
  const reuploadBox = $('cancelled-reupload-box');
  const canReupload = Boolean(colleague.hasCompanion && colleague.companionCancelled);
  reuploadBox.classList.toggle('is-hidden', !canReupload);
  if (canReupload) {
    $('reupload-receipt-input').value = '';
  }

  const actionsEl = $('finalized-extra-actions');
  const buttons = [];
  if (colleague.receipt) {
    buttons.push(
      '<button type="button" class="btn btn-outline btn-sm" id="btn-finalized-view-receipt">Visualizar Comprovante</button>'
    );
  }
  if (colleague.attendance === ATTENDANCE.YES) {
    buttons.push(
      '<button type="button" class="btn btn-danger-outline btn-sm" id="btn-withdraw-attendance">Desistir de ir (liberar minha vaga)</button>'
    );
  }
  actionsEl.innerHTML = buttons.join('');

  const viewBtn = $('btn-finalized-view-receipt');
  if (viewBtn) {
    viewBtn.addEventListener('click', () => {
      openReceiptModal(colleague.receipt, `${colleague.name} (${colleague.txId})`);
    });
  }

  const withdrawBtn = $('btn-withdraw-attendance');
  if (withdrawBtn) {
    withdrawBtn.addEventListener('click', () => {
      handleWithdrawAttendance();
    });
  }
}

function renderExtraCompanionsSection(colleague) {
  const card = $('extra-companions-card');
  const isGoing = colleague && colleague.attendance === ATTENDANCE.YES;
  card.classList.toggle('is-hidden', !isGoing);
  if (!isGoing) return;

  const eligibility = getExtraCompanionEligibility(appState, colleague.id);
  const addBtn = $('btn-open-extra-companion-modal');
  addBtn.disabled = !eligibility.canAdd;

  const hintEl = $('extra-companion-status-hint');
  if (eligibility.canAdd) {
    const cooldownHrs = Number(appState.config?.extraCompanionCooldownHours ?? 23);
    hintEl.className = 'alert alert-info';
    hintEl.textContent =
      cooldownHrs > 0
        ? `Existem ${eligibility.freeSpots} ${
            eligibility.freeSpots === 1 ? 'vaga livre' : 'vagas livres'
          } no momento. Após reservar, o próximo acompanhante extra libera em ${cooldownHrs}h.`
        : `Existem ${eligibility.freeSpots} ${
            eligibility.freeSpots === 1 ? 'vaga livre' : 'vagas livres'
          } no momento. Você pode reservar uma vaga extra agora!`;
  } else {
    hintEl.className = 'alert alert-warning';
    hintEl.textContent = eligibility.reason;
  }

  const extras = Array.isArray(colleague.extraCompanions) ? colleague.extraCompanions : [];
  const listEl = $('extra-companions-list');
  if (extras.length === 0) {
    listEl.innerHTML = '';
    return;
  }

  const cfg = appState.config;
  let pixPayload = '';
  let pixQrSvg = '';
  if (cfg.pixKey && cfg.pixKey.trim()) {
    try {
      pixPayload = generatePixBrCode({
        pixKey: cfg.pixKey,
        receiverName: cfg.pixReceiverName,
        receiverCity: cfg.pixReceiverCity,
        txId: colleague.txId,
        amount: COMPANION_PRICE,
      }).payload;
      pixQrSvg = renderQrSvg(pixPayload);
    } catch {
      pixPayload = '';
      pixQrSvg = '';
    }
  }

  listEl.innerHTML = extras
    .map((ec, idx) => {
      const statusBadge = ec.cancelled
        ? '<span class="status-badge badge-red">Cancelado pela organização</span>'
        : ec.paid
          ? '<span class="status-badge badge-green">Confirmado (Pago)</span>'
          : '<span class="status-badge badge-yellow">Vaga reservada · Aguardando comprovante</span>';

      const statusClass = ec.cancelled ? 'is-cancelled' : ec.paid ? 'is-confirmed' : '';
      const timeLabel = ec.confirmedAt
        ? `Confirmado em ${formatDateTime(ec.confirmedAt)}`
        : ec.reservedAt
          ? `Reservado em ${formatDateTime(ec.reservedAt)}`
          : '';
      const cancelNote =
        ec.cancelled && ec.cancelReason
          ? `<div class="alert alert-danger" style="margin:0; font-size:0.84rem;">Motivo: ${escapeHtml(
              ec.cancelReason
            )}</div>`
          : '';

      const uploadBtn = !ec.paid
        ? `<label class="btn btn-primary btn-sm" style="cursor:pointer;">
             ${ec.cancelled ? 'Enviar Novo Comprovante' : 'Anexar Comprovante'}
             <input type="file" class="is-hidden" data-extra-upload-id="${escapeHtml(
               ec.id
             )}" accept="image/png,image/jpeg,image/webp,application/pdf" />
           </label>`
        : '';

      const copyPixBtn =
        !ec.paid && pixPayload
          ? `<button type="button" class="btn btn-outline btn-sm" data-extra-copy-pix="${escapeHtml(
              pixPayload
            )}">Copiar Pix R$ 45,00</button>`
          : '';

      const qrBox =
        !ec.paid && pixQrSvg
          ? `<div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px 12px;">
               <div style="width:144px; height:144px; flex-shrink:0; background:#fff; padding:6px; border-radius:8px; border:1px solid #e2e8f0; line-height:0;">${pixQrSvg}</div>
               <div style="flex:1; min-width:180px; font-size:0.85rem; color:#475569;">
                 <strong style="display:block; color:#0f172a; margin-bottom:4px;">Pix R$ 45,00 (${escapeHtml(colleague.txId)})</strong>
                 Escaneie o QR Code ou use o botão "Copiar Pix" abaixo e depois anexe o comprovante para confirmar a vaga.
               </div>
             </div>`
          : '';

      const viewReceiptBtn = ec.receipt
        ? `<button type="button" class="btn btn-outline btn-sm" data-extra-view-receipt="${escapeHtml(
            ec.id
          )}">Visualizar Comprovante</button>`
        : '';

      return `
        <article class="extra-companion-item ${statusClass}">
          <div class="extra-companion-top">
            <div>
              <strong>Acompanhante Extra #${idx + 1}: ${escapeHtml(ec.name)}</strong>
              ${timeLabel ? `<div class="extra-companion-meta">${escapeHtml(timeLabel)}</div>` : ''}
            </div>
            ${statusBadge}
          </div>
          ${cancelNote}
          ${qrBox}
          <div class="extra-companion-actions">
            ${copyPixBtn}
            ${uploadBtn}
            ${viewReceiptBtn}
          </div>
        </article>
      `;
    })
    .join('');
}

function showProcessingModal(
  title = 'Processando solicitação...',
  subtitle = 'Atualizando dados na planilha Google Sheets...'
) {
  const modal = $('global-loading-modal');
  if (!modal) return;
  $('global-loading-title').textContent = title;
  $('global-loading-subtitle').textContent = subtitle;
  modal.classList.remove('is-hidden');
  document.body.classList.add('modal-open');
}

function hideProcessingModal() {
  const modal = $('global-loading-modal');
  if (!modal) return;
  modal.classList.add('is-hidden');
  document.body.classList.remove('modal-open');
}

function openExtraCompanionModal() {
  const colleague = getActiveColleague();
  if (!colleague) return;

  const eligibility = getExtraCompanionEligibility(appState, colleague.id);
  if (!eligibility.canAdd) {
    showToast(eligibility.reason, 'warning');
    return;
  }

  extraModalBusy = false;
  $('extra-companion-name-input').value = '';
  setAlert($('extra-companion-modal-error'), '');
  $('extra-companion-modal-form-view').classList.remove('is-hidden');
  $('extra-companion-modal-loading-view').classList.add('is-hidden');
  $('extra-companion-modal').classList.remove('is-hidden');
  document.body.classList.add('modal-open');
  $('extra-companion-name-input').focus();
}

function closeExtraCompanionModal(force = false) {
  if (extraModalBusy && !force) return;
  extraModalBusy = false;
  $('extra-companion-modal').classList.add('is-hidden');
  $('extra-companion-modal-form-view').classList.remove('is-hidden');
  $('extra-companion-modal-loading-view').classList.add('is-hidden');
  document.body.classList.remove('modal-open');
}

async function handleReserveExtraCompanion(event) {
  event.preventDefault();
  if (extraModalBusy) return;

  const colleague = getActiveColleague();
  if (!colleague) {
    closeExtraCompanionModal(true);
    return;
  }

  const name = $('extra-companion-name-input').value.trim();
  setAlert($('extra-companion-modal-error'), '');

  const localRes = reserveExtraCompanion(appState, colleague.id, name);
  if (!localRes.ok) {
    setAlert($('extra-companion-modal-error'), localRes.error);
    showToast(localRes.error, 'danger');
    return;
  }

  extraModalBusy = true;
  $('extra-companion-modal-form-view').classList.add('is-hidden');
  $('extra-companion-modal-loading-view').classList.remove('is-hidden');

  try {
    if (hasRemoteBackend()) {
      const remoteRes = await reserveRemoteExtraCompanion(appState.config.backendUrl, {
        email: colleague.email,
        sessionToken: colleagueSession?.token || null,
        companionName: name,
      });

      if (!remoteRes.ok) {
        const errMsg = remoteRes.error || 'Falha ao reservar vaga extra no servidor.';
        if (handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
          closeExtraCompanionModal(true);
          return;
        }
        $('extra-companion-modal-loading-view').classList.add('is-hidden');
        $('extra-companion-modal-form-view').classList.remove('is-hidden');
        setAlert($('extra-companion-modal-error'), errMsg);
        showToast(errMsg, 'danger');
        return;
      }

      let committed = false;
      if (remoteRes.state) {
        const validated = validateAndNormalizeImportedState(remoteRes.state);
        if (validated.ok) {
          committed = commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
          });
        }
      }
      if (!committed) commitState(localRes.state);
    } else {
      commitState(localRes.state);
    }

    closeExtraCompanionModal(true);
    showToast('Vaga extra reservada! Agora anexe o comprovante Pix de R$ 45,00 para confirmar.', 'success');
  } catch (err) {
    $('extra-companion-modal-loading-view').classList.add('is-hidden');
    $('extra-companion-modal-form-view').classList.remove('is-hidden');
    const msg = err?.message || 'Erro inesperado ao reservar vaga.';
    setAlert($('extra-companion-modal-error'), msg);
    showToast(msg, 'danger');
  } finally {
    extraModalBusy = false;
  }
}

async function handleAttachExtraCompanionReceipt(extraId, file) {
  const colleague = getActiveColleague();
  if (!colleague || !file) return;

  showProcessingModal(
    'Enviando comprovante...',
    'Salvando arquivo no Google Drive e confirmando a vaga do acompanhante extra...'
  );
  try {
    const newReceipt = await prepareReceiptPayload(file);
    if (!newReceipt) return;

    const localRes = attachExtraCompanionReceipt(appState, colleague.id, extraId, newReceipt);
    if (!localRes.ok) {
      showToast(localRes.error, 'danger');
      return;
    }

    if (hasRemoteBackend()) {
      const remoteRes = await attachRemoteExtraCompanionReceipt(appState.config.backendUrl, {
        email: colleague.email,
        sessionToken: colleagueSession?.token || null,
        extraId,
        receipt: newReceipt,
      });
      if (!remoteRes.ok) {
        const errMsg = remoteRes.error || 'Erro ao enviar comprovante para o servidor.';
        if (!handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
          showToast(errMsg, 'danger');
        }
        return;
      }
      let committed = false;
      if (remoteRes.state) {
        const validated = validateAndNormalizeImportedState(remoteRes.state);
        if (validated.ok) {
          committed = commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
          });
        }
      }
      if (!committed) commitState(localRes.state);
    } else {
      commitState(localRes.state);
    }

    showToast('Comprovante recebido! Vaga do acompanhante extra confirmada.', 'success');
  } finally {
    hideProcessingModal();
  }
}

function populateColleagueFormFromState(colleague, { clearError = true } = {}) {
  const yesRadio = $('rsvp-attendance-yes');
  const noRadio = $('rsvp-attendance-no');
  yesRadio.checked = colleague.attendance === ATTENDANCE.YES;
  noRadio.checked = colleague.attendance === ATTENDANCE.NO;

  const comp0 = $('companion-count-0');
  const comp1 = $('companion-count-1');
  if (colleague.attendance === ATTENDANCE.YES && colleague.hasCompanion) {
    comp1.checked = true;
    comp0.checked = false;
  } else {
    comp0.checked = true;
    comp1.checked = false;
  }

  $('companion-name-input').value = colleague.companionName || '';
  draftReceipt = colleague.receipt ? { ...colleague.receipt } : null;
  if (clearError) {
    setAlert($('colleague-rsvp-error'), '');
  }
  syncColleagueFormVisibility();
  renderDraftReceiptUI(Boolean(colleague.hasCompanion && colleague.companionPaid));
}

function syncColleagueFormVisibility() {
  const isYes = $('rsvp-attendance-yes').checked;
  const hasComp = $('companion-count-1').checked;

  $('companion-section').classList.toggle('is-hidden', !isYes);
  $('companion-details-block').classList.toggle('is-hidden', !(isYes && hasComp));

  const colleague = getActiveColleague();
  if (colleague && isYes && hasComp) {
    renderCompanionDynamicBanner(colleague, computeDashboardMetrics(appState.colleagues));
    renderPixBlockForColleague(colleague);
  }
}

function renderCompanionDynamicBanner(colleague, metrics) {
  const banner = $('companion-dynamic-status-banner');
  banner.className = 'alert';

  if (colleague.hasCompanion && colleague.companionPaid) {
    banner.classList.add('alert-success');
    banner.textContent =
      'Vaga do acompanhante CONFIRMADA e bloqueada! Apenas a organização pode cancelar essa vaga.';
  } else if (colleague.hasCompanion && colleague.companionCancelled) {
    banner.classList.add('alert-danger');
    const reason = colleague.companionCancelReason ? ` Motivo: ${colleague.companionCancelReason}.` : '';
    banner.textContent = `Sua vaga de acompanhante foi cancelada pela organização.${reason} Envie um novo comprovante válido ou procure a organização.`;
  } else if (metrics.vagasLivresAcompanhantes > 0) {
    banner.classList.add('alert-warning');
    banner.textContent = `Existem ${metrics.vagasLivresAcompanhantes} ${
      metrics.vagasLivresAcompanhantes === 1 ? 'vaga livre' : 'vagas livres'
    } agora. Assim que você anexar o comprovante do Pix de R$ 45,00, a vaga do seu acompanhante será confirmada e bloqueada imediatamente.`;
  } else {
    banner.classList.add('alert-danger');
    banner.textContent =
      'Não há vagas livres para acompanhantes no momento. Ao anexar o comprovante, seu acompanhante entrará na "Fila de Espera" e a organização avisará por e-mail caso surja uma vaga.';
  }
}

function renderPixBlockForColleague(colleague) {
  const cfg = appState.config;
  const warningEl = $('pix-missing-key-warning');
  const contentEl = $('pix-generated-content');

  $('pix-txid-display').textContent = colleague.txId;
  $('pix-meta-txid').textContent = colleague.txId;

  if (!cfg.pixKey || !cfg.pixKey.trim()) {
    warningEl.classList.remove('is-hidden');
    contentEl.classList.add('is-hidden');
    return;
  }

  try {
    const br = generatePixBrCode({
      pixKey: cfg.pixKey,
      receiverName: cfg.pixReceiverName,
      receiverCity: cfg.pixReceiverCity,
      txId: colleague.txId,
      amount: COMPANION_PRICE,
    });

    warningEl.classList.add('is-hidden');
    contentEl.classList.remove('is-hidden');

    $('pix-meta-receiver').textContent = br.normalizedName;
    $('pix-meta-city').textContent = br.normalizedCity;
    $('pix-meta-key').textContent = cfg.pixKey.trim();
    $('pix-payload-output').value = br.payload;
    $('pix-qr-container').innerHTML = renderQrSvg(br.payload);
  } catch (err) {
    warningEl.textContent = err.message || 'Erro ao gerar código Pix.';
    warningEl.classList.remove('is-hidden');
    contentEl.classList.add('is-hidden');
  }
}

function renderDraftReceiptUI(companionLocked = false) {
  const bar = $('receipt-attached-bar');
  const dropzone = $('receipt-dropzone');
  if (draftReceipt) {
    bar.classList.remove('is-hidden');
    dropzone.classList.add('is-hidden');
    $('receipt-file-name').textContent = draftReceipt.name || 'Comprovante anexado';
    $('receipt-file-size').textContent = companionLocked
      ? 'Comprovante recebido · Vaga bloqueada'
      : draftReceipt.size
        ? formatFileSize(draftReceipt.size)
        : 'Comprovante salvo';
    $('btn-remove-my-receipt').classList.toggle('is-hidden', companionLocked);
  } else {
    bar.classList.add('is-hidden');
    dropzone.classList.remove('is-hidden');
    $('receipt-file-input').value = '';
  }
}

/**
 * Se o backend GAS retornar sessão OTP expirada/ausente, redireciona o colaborador para a tela de e-mail
 * com o endereço já preenchido e aviso claro para solicitar novo código de 6 dígitos.
 */
function handleRemoteSessionExpiredIfNeeded(errMsg, colleague) {
  if (!/sessão expirada|otp/i.test(String(errMsg || ''))) {
    return false;
  }
  const lastEmail = colleague?.email || '';
  colleagueSession = null;
  saveColleagueSession(null);
  renderColleagueView();
  if (lastEmail) {
    $('colleague-email-input').value = lastEmail;
  }
  setAlert(
    $('colleague-login-error'),
    'Sua sessão OTP expirou. Clique em "Continuar com meu e-mail" para receber um novo código de 6 dígitos.'
  );
  showToast('Sessão expirada. Solicite um novo código OTP por e-mail.', 'warning');
  return true;
}

/**
 * Persiste automaticamente qualquer alteração feita pelo colaborador em tempo real.
 * Usa fila serializada e controle de sequência para evitar que cliques rápidos se sobrescrevam
 * ou deixem "Salvando alterações..." preso na tela.
 */
async function autoSaveColleagueDraft({ receiptOverride = undefined, silentToast = true } = {}) {
  const colleague = getActiveColleague();
  if (!colleague || colleague.finalized) return { ok: false };

  formHasPendingInteraction = true;
  const reqSeq = ++latestAutoSaveSeq;
  setAlert($('colleague-rsvp-error'), '');

  const attendance = $('rsvp-attendance-yes').checked
    ? ATTENDANCE.YES
    : $('rsvp-attendance-no').checked
      ? ATTENDANCE.NO
      : ATTENDANCE.UNANSWERED;

  const hasCompanion = attendance === ATTENDANCE.YES && $('companion-count-1').checked;
  const companionName = hasCompanion ? $('companion-name-input').value.trim() : '';
  const receiptToSend = receiptOverride !== undefined ? receiptOverride : draftReceipt;

  const payload = {
    attendance,
    hasCompanion,
    companionName,
    receipt: hasCompanion ? receiptToSend : null,
  };

  const result = updateColleagueRsvp(appState, colleague.id, payload, {
    autoSave: true,
    isOrganizer: false,
  });

  if (!result.ok) {
    formHasPendingInteraction = false;
    setAlert($('colleague-rsvp-error'), result.error);
    showToast(result.error, 'danger');
    populateColleagueFormFromState(colleague, { clearError: false });
    $('autosave-status-text').textContent = 'Alteração não permitida — verifique o aviso abaixo.';
    return result;
  }

  if (hasRemoteBackend()) {
    $('autosave-status-text').textContent = 'Salvando alterações...';

    // Serializa chamadas ao GAS para evitar corrida entre cliques rápidos (ex.: Vou -> Não vou)
    const remoteRes = await new Promise((resolve) => {
      remoteWriteQueue = remoteWriteQueue
        .catch(() => {})
        .then(() =>
          submitRemoteRsvp(appState.config.backendUrl, {
            email: colleague.email,
            sessionToken: colleagueSession?.token || null,
            rsvp: payload,
            autoSave: true,
          })
        )
        .then(resolve)
        .catch((err) => resolve({ ok: false, error: err?.message || 'Erro de conexão.' }));
    });

    // Se o usuário já fez uma alteração mais recente enquanto esta estava em voo, ignora a resposta obsoleta
    if (reqSeq !== latestAutoSaveSeq) {
      return { ok: true, superseded: true };
    }

    formHasPendingInteraction = false;

    if (!remoteRes.ok) {
      const errMsg = remoteRes.error || 'Falha ao salvar no servidor.';
      if (handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
        return remoteRes;
      }

      setAlert($('colleague-rsvp-error'), errMsg);
      showToast(errMsg, 'danger');
      const latestColleague = getActiveColleague() || colleague;
      populateColleagueFormFromState(latestColleague, { clearError: false });
      $('autosave-status-text').textContent = 'Erro ao salvar no servidor — tente novamente.';
      return remoteRes;
    }

    let committed = false;
    if (remoteRes.state) {
      const validated = validateAndNormalizeImportedState(remoteRes.state);
      if (validated.ok) {
        committed = commitState({
          ...validated.state,
          config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
        });
      }
    }
    if (!committed) {
      if (!commitState(result.state)) return { ok: false };
    }
  } else {
    formHasPendingInteraction = false;
    if (!commitState(result.state)) return { ok: false };
  }

  const refreshed = getActiveColleague();
  if (refreshed) {
    draftReceipt = refreshed.receipt ? { ...refreshed.receipt } : null;
  }

  if (result.justConfirmedCompanion) {
    showToast('Comprovante recebido! Vaga do acompanhante confirmada e bloqueada.', 'success');
  } else if (!silentToast) {
    if (attendance === ATTENDANCE.NO) {
      showToast('Atualizado automaticamente: "Não vou" (+1 vaga liberada).', 'warning');
    } else if (attendance === ATTENDANCE.YES && hasCompanion && receiptToSend && !refreshed?.companionPaid) {
      showToast('Comprovante salvo! Sem vagas livres agora — acompanhante na Fila de Espera.', 'warning');
    }
  }

  return result;
}

/**
 * Valida, lê e comprime (quando imagem) o arquivo de comprovante selecionado.
 * @param {File} file
 */
async function prepareReceiptPayload(file) {
  if (!file) return null;

  const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
  if (!allowedTypes.includes(file.type)) {
    showToast('Formato não suportado. Envie uma imagem (PNG, JPG, WebP) ou PDF.', 'danger');
    return null;
  }

  const maxPdfSize = hasRemoteBackend() ? 5 * 1024 * 1024 : 1.5 * 1024 * 1024;
  if (file.type === 'application/pdf' && file.size > maxPdfSize) {
    showToast(
      `PDF muito grande (${formatFileSize(file.size)}). Limite máximo: ${formatFileSize(maxPdfSize)}.`,
      'danger'
    );
    return null;
  }

  if (file.type === 'application/pdf') {
    const dataUrl = await readFileAsDataUrl(file);
    return {
      name: file.name,
      type: file.type,
      size: file.size,
      dataUrl,
      driveUrl: null,
      uploadedAt: new Date().toISOString(),
    };
  }

  try {
    const rawDataUrl = await readFileAsDataUrl(file);
    const compressedUrl = await compressImageDataUrl(rawDataUrl, 1200, 0.82);
    return {
      name: file.name,
      type: 'image/jpeg',
      size: Math.round((compressedUrl.length * 3) / 4),
      dataUrl: compressedUrl,
      driveUrl: null,
      uploadedAt: new Date().toISOString(),
    };
  } catch {
    showToast('Não foi possível ler a imagem selecionada.', 'danger');
    return null;
  }
}

/**
 * Lê o comprovante no formulário aberto e já dispara o auto-save + bloqueio imediato.
 */
async function processReceiptFile(file) {
  const newReceipt = await prepareReceiptPayload(file);
  if (!newReceipt) return;
  draftReceipt = newReceipt;
  await autoSaveColleagueDraft({ receiptOverride: newReceipt, silentToast: false });
}

/**
 * Substitui o comprovante de uma vaga de acompanhante cancelada (mesmo após Finalizar).
 */
async function handleReplaceCancelledReceipt(file) {
  const colleague = getActiveColleague();
  if (!colleague || !file) return;

  showProcessingModal(
    'Enviando novo comprovante...',
    'Substituindo comprovante no Google Drive e atualizando a planilha...'
  );
  try {
    const newReceipt = await prepareReceiptPayload(file);
    if (!newReceipt) return;

    const localRes = replaceCancelledCompanionReceipt(appState, colleague.id, newReceipt);
    if (!localRes.ok) {
      showToast(localRes.error, 'danger');
      return;
    }

    if (hasRemoteBackend()) {
      const remoteRes = await replaceRemoteReceipt(appState.config.backendUrl, {
        email: colleague.email,
        sessionToken: colleagueSession?.token || null,
        receipt: newReceipt,
      });
      if (!remoteRes.ok) {
        const errMsg = remoteRes.error || 'Erro ao enviar novo comprovante para o servidor.';
        if (!handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
          showToast(errMsg, 'danger');
        }
        return;
      }
      let committed = false;
      if (remoteRes.state) {
        const validated = validateAndNormalizeImportedState(remoteRes.state);
        if (validated.ok) {
          committed = commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
          });
        }
      }
      if (!committed) {
        commitState(localRes.state);
      }
    } else {
      if (!commitState(localRes.state)) return;
    }

    const refreshed = getActiveColleague();
    if (refreshed) {
      draftReceipt = refreshed.receipt ? { ...refreshed.receipt } : null;
    }

    if (localRes.justConfirmedCompanion) {
      showToast('Novo comprovante recebido! Vaga do acompanhante reconfirmada e bloqueada.', 'success');
    } else {
      showToast(
        'Novo comprovante enviado e substituído! Sem vagas livres no momento — acompanhante na Fila de Espera.',
        'warning'
      );
    }
  } finally {
    hideProcessingModal();
  }
}

/**
 * Permite ao colaborador desistir de comparecer ("Não vou"), mesmo após confirmar/finalizar,
 * liberando imediatamente sua vaga (e a do acompanhante, se houver).
 */
async function handleWithdrawAttendance() {
  const colleague = getActiveColleague();
  if (!colleague || colleague.attendance === ATTENDANCE.NO) return;

  const hasPaidCompanion = Boolean(colleague.hasCompanion && colleague.companionPaid);
  const contact = appState.config.organizerContact || 'Organização da Equipe SUTI';
  const confirmMessage = hasPaidCompanion
    ? `Tem certeza que deseja desistir de ir à confraternização?\n\nSua vaga e a vaga do seu acompanhante (${colleague.companionName || 'Acompanhante'}) serão liberadas imediatamente (+2 vagas). Entre em contato com ${contact} para tratar o estorno do Pix de R$ 45,00.`
    : 'Tem certeza que deseja desistir de ir à confraternização?\n\nSua vaga será liberada imediatamente (+1 vaga disponível) e essa alteração não poderá ser desfeita por aqui.';

  if (!window.confirm(confirmMessage)) {
    populateColleagueFormFromState(colleague);
    return;
  }

  const localRes = withdrawColleagueAttendance(appState, colleague.id);
  if (!localRes.ok) {
    showToast(localRes.error, 'danger');
    return;
  }

  if (hasRemoteBackend()) {
    showToast('Registrando desistência...', 'info');
    const remoteRes = await withdrawRemoteAttendance(appState.config.backendUrl, {
      email: colleague.email,
      sessionToken: colleagueSession?.token || null,
    });
    if (!remoteRes.ok) {
      const errMsg = remoteRes.error || 'Erro ao registrar desistência no servidor.';
      if (!handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
        showToast(errMsg, 'danger');
        populateColleagueFormFromState(colleague);
      }
      return;
    }
    let committed = false;
    if (remoteRes.state) {
      const validated = validateAndNormalizeImportedState(remoteRes.state);
      if (validated.ok) {
        committed = commitState({
          ...validated.state,
          config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
        });
      }
    }
    if (!committed) {
      commitState(localRes.state);
    }
  } else {
    if (!commitState(localRes.state)) return;
  }

  draftReceipt = null;
  showToast(
    localRes.releasedSpots === 2
      ? 'Desistência registrada. Sua vaga e a do acompanhante foram liberadas (+2 vagas). Procure a organização para o estorno do Pix.'
      : 'Desistência registrada. Sua vaga foi liberada imediatamente (+1 vaga disponível).',
    'warning'
  );
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'));
    reader.readAsDataURL(file);
  });
}

function compressImageDataUrl(dataUrl, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Imagem inválida'));
    img.src = dataUrl;
  });
}

async function handleColleagueEmailSubmit(event) {
  event.preventDefault();
  setAlert($('colleague-login-error'), '');

  if (initialRemoteSyncPromise) {
    const btn = $('btn-colleague-continue');
    btn.disabled = true;
    btn.textContent = 'Carregando lista...';
    await initialRemoteSyncPromise;
    btn.disabled = false;
    btn.textContent = 'Continuar com meu e-mail';
  }

  const rawEmail = $('colleague-email-input').value;
  const colleague = findColleagueByEmail(appState, rawEmail);

  if (!colleague) {
    setAlert(
      $('colleague-login-error'),
      'E-mail institucional não encontrado na lista oficial dos 28 colaboradores da equipe SUTI. Verifique a digitação ou solicite inclusão ao organizador.'
    );
    return;
  }

  if (hasRemoteBackend() && appState.config.requireEmailOtp) {
    const btn = $('btn-colleague-continue');
    btn.disabled = true;
    btn.textContent = 'Enviando código OTP...';
    const res = await requestEmailOtp(appState.config.backendUrl, colleague.email);
    btn.disabled = false;
    btn.textContent = 'Continuar com meu e-mail';

    if (!res.ok) {
      setAlert($('colleague-login-error'), res.error || 'Falha ao enviar código OTP.');
      return;
    }

    pendingOtpEmail = colleague.email;
    $('otp-target-email').textContent = colleague.email;
    $('colleague-email-form').classList.add('is-hidden');
    $('colleague-otp-form').classList.remove('is-hidden');
    $('colleague-otp-input').value = '';
    $('colleague-otp-input').focus();
    showToast('Código OTP enviado para o seu e-mail institucional!', 'info');
    return;
  }

  colleagueSession = { colleagueId: colleague.id, email: colleague.email, token: null };
  saveColleagueSession(colleagueSession);
  populateColleagueFormFromState(colleague);
  renderColleagueView();
  showToast(`Bem-vindo(a), ${colleague.name}!`, 'success');
}

async function handleColleagueOtpSubmit(event) {
  event.preventDefault();
  setAlert($('colleague-otp-error'), '');
  const code = $('colleague-otp-input').value.trim();

  if (!/^\d{6}$/.test(code)) {
    setAlert($('colleague-otp-error'), 'Informe o código numérico de 6 dígitos recebido no e-mail.');
    return;
  }

  const btn = $('btn-verify-otp');
  btn.disabled = true;
  btn.textContent = 'Validando...';
  const res = await verifyEmailOtp(appState.config.backendUrl, pendingOtpEmail, code);
  btn.disabled = false;
  btn.textContent = 'Validar código';

  if (!res.ok) {
    setAlert($('colleague-otp-error'), res.error || 'Código OTP inválido ou expirado.');
    return;
  }

  const colleague = findColleagueByEmail(appState, pendingOtpEmail);
  if (!colleague) return;

  colleagueSession = { colleagueId: colleague.id, email: colleague.email, token: res.sessionToken || null };
  saveColleagueSession(colleagueSession);
  pendingOtpEmail = null;
  $('colleague-otp-form').classList.add('is-hidden');
  $('colleague-email-form').classList.remove('is-hidden');
  populateColleagueFormFromState(colleague);
  renderColleagueView();
  showToast('E-mail institucional autenticado com sucesso!', 'success');
}

function getCurrentColleagueDraftPayload(receiptOverride = undefined) {
  const attendance = $('rsvp-attendance-yes').checked
    ? ATTENDANCE.YES
    : $('rsvp-attendance-no').checked
      ? ATTENDANCE.NO
      : ATTENDANCE.UNANSWERED;

  const hasCompanion = attendance === ATTENDANCE.YES && $('companion-count-1').checked;
  const companionName = hasCompanion ? $('companion-name-input').value.trim() : '';
  const receiptToSend = receiptOverride !== undefined ? receiptOverride : draftReceipt;

  return {
    attendance,
    hasCompanion,
    companionName,
    receipt: hasCompanion ? receiptToSend : null,
  };
}

function doesDraftDifferFromColleague(colleague, payload) {
  if (!colleague) return true;
  if (colleague.attendance !== payload.attendance) return true;
  if (Boolean(colleague.hasCompanion) !== Boolean(payload.hasCompanion)) return true;
  if (payload.hasCompanion) {
    if ((colleague.companionName || '').trim() !== (payload.companionName || '').trim()) return true;
    const savedKey = colleague.receipt
      ? `${colleague.receipt.name || ''}|${colleague.receipt.uploadedAt || ''}|${colleague.receipt.driveUrl || ''}`
      : '';
    const draftKey = payload.receipt
      ? `${payload.receipt.name || ''}|${payload.receipt.uploadedAt || ''}|${payload.receipt.driveUrl || ''}`
      : '';
    if (savedKey !== draftKey) return true;
  }
  return false;
}

function openFinalizeConfirmModal(colleaguePreview, companionStatus) {
  finalizeModalBusy = false;

  const attendanceBadge =
    colleaguePreview.attendance === ATTENDANCE.YES
      ? '<span class="status-badge badge-green">Sim, eu vou! (isento)</span>'
      : '<span class="status-badge badge-red">Não vou (vaga liberada)</span>';

  const companionHtml = colleaguePreview.hasCompanion
    ? `${escapeHtml(colleaguePreview.companionName || 'Acompanhante')} ${getCompanionBadgeHtml(companionStatus)}`
    : 'Sem acompanhante';

  $('finalize-modal-summary').innerHTML = `
    <div class="finalize-modal-summary-row">
      <dt>Colaborador</dt>
      <dd>${escapeHtml(colleaguePreview.name)}</dd>
    </div>
    <div class="finalize-modal-summary-row">
      <dt>Presença</dt>
      <dd>${attendanceBadge}</dd>
    </div>
    <div class="finalize-modal-summary-row">
      <dt>Acompanhante</dt>
      <dd>${companionHtml}</dd>
    </div>
  `;

  const contact = appState.config.organizerContact || 'Organização da Equipe SUTI';
  $('finalize-modal-note').textContent =
    colleaguePreview.attendance === ATTENDANCE.YES
      ? `Após finalizar, seus dados não poderão mais ser editados por aqui (caso precise alterar algo, procure ${contact}). Se mudar de ideia e não puder ir, você ainda poderá desistir pela tela final para liberar sua vaga.`
      : `Após finalizar, sua vaga ficará liberada imediatamente e não poderá mais ser reaberta por aqui. Caso precise reverter, procure ${contact}.`;

  $('finalize-modal-confirm-view').classList.remove('is-hidden');
  $('finalize-modal-loading-view').classList.add('is-hidden');
  $('finalize-confirm-modal').classList.remove('is-hidden');
  document.body.classList.add('modal-open');
  $('btn-confirm-finalize-modal').focus();
}

function setFinalizeModalLoading(title, subtitle) {
  finalizeModalBusy = true;
  $('finalize-loading-title').textContent = title;
  $('finalize-loading-subtitle').textContent = subtitle;
  $('finalize-modal-confirm-view').classList.add('is-hidden');
  $('finalize-modal-loading-view').classList.remove('is-hidden');
  $('finalize-confirm-modal').classList.remove('is-hidden');
  document.body.classList.add('modal-open');
}

function closeFinalizeConfirmModal(force = false) {
  if (finalizeModalBusy && !force) return;
  finalizeModalBusy = false;
  $('finalize-confirm-modal').classList.add('is-hidden');
  $('finalize-modal-confirm-view').classList.remove('is-hidden');
  $('finalize-modal-loading-view').classList.add('is-hidden');
  document.body.classList.remove('modal-open');
}

/**
 * Botão "Finalizar Resposta": valida instantaneamente no cliente e abre imediatamente
 * o modal de confirmação bloqueando a tela toda (sem atraso de rede antes da confirmação).
 */
function handleFinalizeRsvp(event) {
  event.preventDefault();
  if (finalizeModalBusy) return;
  setAlert($('colleague-rsvp-error'), '');

  if (companionNameDebounceTimer) {
    window.clearTimeout(companionNameDebounceTimer);
    companionNameDebounceTimer = null;
  }

  const colleague = getActiveColleague();
  if (!colleague || colleague.finalized) return;

  // Pré-validação instantânea usando os valores atuais do formulário (sem aguardar rede)
  const draftPayload = getCurrentColleagueDraftPayload();
  const draftCheck = updateColleagueRsvp(appState, colleague.id, draftPayload, {
    autoSave: true,
    isOrganizer: false,
  });
  if (!draftCheck.ok) {
    setAlert($('colleague-rsvp-error'), draftCheck.error);
    showToast(draftCheck.error, 'danger');
    return;
  }

  const finalizeCheck = finalizeColleagueRsvp(draftCheck.state, colleague.id);
  if (!finalizeCheck.ok) {
    setAlert($('colleague-rsvp-error'), finalizeCheck.error);
    showToast(finalizeCheck.error, 'danger');
    return;
  }

  openFinalizeConfirmModal(draftCheck.colleague, draftCheck.companionStatus);
}

/**
 * Executado ao confirmar no modal: mantém a tela toda bloqueada com indicador de carregamento
 * até sincronizar quaisquer alterações pendentes e finalizar na planilha Google Sheets.
 */
async function executeFinalizeRsvp() {
  if (finalizeModalBusy) return;

  const initialColleague = getActiveColleague();
  if (!initialColleague) {
    closeFinalizeConfirmModal(true);
    return;
  }

  const btn = $('btn-finalize-rsvp');
  if (btn) btn.disabled = true;

  setFinalizeModalLoading(
    'Finalizando sua resposta...',
    hasRemoteBackend()
      ? 'Sincronizando e atualizando sua confirmação na planilha...'
      : 'Confirmando e travando sua resposta...'
  );

  try {
    // Aguarda qualquer gravação de auto-save que já esteja em voo
    await remoteWriteQueue.catch(() => {});

    const currentAfterQueue = getActiveColleague();
    if (!currentAfterQueue) {
      closeFinalizeConfirmModal(true);
      return;
    }

    // Só dispara um novo auto-save se o formulário divergir do último estado salvo
    const currentPayload = getCurrentColleagueDraftPayload();
    if (doesDraftDifferFromColleague(currentAfterQueue, currentPayload)) {
      setFinalizeModalLoading(
        'Salvando alterações...',
        'Enviando seus dados preenchidos para a planilha antes de finalizar...'
      );
      const syncRes = await autoSaveColleagueDraft({ silentToast: true });
      if (syncRes && syncRes.ok === false) {
        closeFinalizeConfirmModal(true);
        return;
      }
    }

    const colleague = getActiveColleague();
    if (!colleague) {
      closeFinalizeConfirmModal(true);
      return;
    }

    const previewResult = finalizeColleagueRsvp(appState, colleague.id);
    if (!previewResult.ok) {
      closeFinalizeConfirmModal(true);
      setAlert($('colleague-rsvp-error'), previewResult.error);
      showToast(previewResult.error, 'danger');
      return;
    }

    if (hasRemoteBackend()) {
      setFinalizeModalLoading(
        'Finalizando sua resposta...',
        'Atualizando sua situação na planilha Google Sheets...'
      );
      const remoteRes = await finalizeRemoteRsvp(appState.config.backendUrl, {
        email: colleague.email,
        sessionToken: colleagueSession?.token || null,
      });

      if (!remoteRes.ok) {
        closeFinalizeConfirmModal(true);
        const errMsg = remoteRes.error || 'Erro ao finalizar no servidor.';
        if (!handleRemoteSessionExpiredIfNeeded(errMsg, colleague)) {
          setAlert($('colleague-rsvp-error'), errMsg);
          showToast(errMsg, 'danger');
        }
        return;
      }

      let committed = false;
      if (remoteRes.state) {
        const validated = validateAndNormalizeImportedState(remoteRes.state);
        if (validated.ok) {
          committed = commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
          });
        }
      }
      if (!committed) {
        commitState(previewResult.state);
      }
    } else {
      if (!commitState(previewResult.state)) {
        closeFinalizeConfirmModal(true);
        return;
      }
    }

    closeFinalizeConfirmModal(true);
    showToast(
      'Resposta finalizada com sucesso! Você pode voltar aqui sempre que quiser para consultar sua confirmação.',
      'success'
    );
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Finalizar Resposta';
    }
  }
}

async function handleCopyPixCode() {
  const payload = $('pix-payload-output').value;
  if (!payload) return;

  try {
    await navigator.clipboard.writeText(payload);
  } catch {
    $('pix-payload-output').select();
    document.execCommand('copy');
  }

  const labelEl = $('btn-copy-pix-label');
  labelEl.textContent = 'Código Pix copiado!';
  showToast('Código Pix Copia e Cola copiado para a área de transferência!', 'success');
  window.setTimeout(() => {
    labelEl.textContent = 'Copiar Código Pix';
  }, 2400);
}

// ---------------------------------------------------------------------------
// Visão 2: Modo Organizador
// ---------------------------------------------------------------------------
function renderOrganizerView() {
  $('organizer-lock-view').classList.toggle('is-hidden', organizerUnlocked);
  $('organizer-unlocked-view').classList.toggle('is-hidden', !organizerUnlocked);

  if (!organizerUnlocked) return;

  document.querySelectorAll('[data-org-tab]').forEach((tab) => {
    const active = tab.dataset.orgTab === activeOrgTab;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });

  $('org-panel-guests').classList.toggle('is-hidden', activeOrgTab !== 'guests');
  $('org-panel-directory').classList.toggle('is-hidden', activeOrgTab !== 'directory');
  $('org-panel-settings').classList.toggle('is-hidden', activeOrgTab !== 'settings');
  $('org-panel-awards').classList.toggle('is-hidden', activeOrgTab !== 'awards');
  $('org-panel-export').classList.toggle('is-hidden', activeOrgTab !== 'export');

  if (activeOrgTab === 'guests') {
    renderOrganizerGuestsTable();
  } else if (activeOrgTab === 'directory') {
    renderOrganizerDirectoryEditor();
  } else if (activeOrgTab === 'settings') {
    populateSettingsForms();
  } else if (activeOrgTab === 'awards') {
    renderOrganizerAwardsPanel();
  }
}

function renderOrganizerGuestsTable() {
  const metrics = computeDashboardMetrics(appState.colleagues);
  const query = orgSearchQuery.trim().toLowerCase();

  const filtered = appState.colleagues.filter((c) => {
    const compStatus = getCompanionStatus(c, metrics);

    if (orgFilter === 'vou' && c.attendance !== ATTENDANCE.YES) return false;
    if (orgFilter === 'nao_vou' && c.attendance !== ATTENDANCE.NO) return false;
    if (orgFilter === 'sem_resposta' && c.attendance !== ATTENDANCE.UNANSWERED) return false;
    if (orgFilter === 'aguardando_pagamento' && compStatus !== COMPANION_STATUS.AWAITING_PAYMENT) return false;
    if (orgFilter === 'pago' && compStatus !== COMPANION_STATUS.PAID) return false;
    if (orgFilter === 'fila_de_espera' && compStatus !== COMPANION_STATUS.WAITLIST) return false;
    if (orgFilter === 'cancelado' && compStatus !== COMPANION_STATUS.CANCELLED) return false;

    if (query) {
      const haystack = `${c.txId} ${c.name} ${c.email} ${c.companionName || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  $('org-table-count').textContent = `Exibindo ${filtered.length} de ${appState.colleagues.length} colaboradores · Finalizados: ${metrics.finalizados} · Arrecadado: ${formatCurrency(
    metrics.arrecadacaoConfirmada
  )}`;

  const guardNote = $('org-capacity-guard-note');
  if (metrics.capacidadeAtingida) {
    guardNote.innerHTML =
      '<span class="status-badge badge-red">Trava ativa: 35/35 vagas ocupadas — novas vagas bloqueadas</span>';
  } else {
    guardNote.innerHTML = `<span class="status-badge badge-green">${metrics.vagasLivresAcompanhantes} ${
      metrics.vagasLivresAcompanhantes === 1 ? 'vaga livre' : 'vagas livres'
    } para acompanhantes</span>`;
  }

  const tbody = $('org-guests-tbody');
  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="7" class="empty-table-cell">Nenhum registro encontrado para o filtro selecionado.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((c) => {
      const compStatus = getCompanionStatus(c, metrics);
      const hasCompanion = c.attendance === ATTENDANCE.YES && c.hasCompanion;
      const extras = c.attendance === ATTENDANCE.YES && Array.isArray(c.extraCompanions) ? c.extraCompanions : [];

      const firstCompanionHtml = hasCompanion
        ? `<strong>${escapeHtml(c.companionName || '(nome pendente)')}</strong>${
            c.companionRequestedAt
              ? `<span class="companion-cell-time">Registrado: ${escapeHtml(formatDateTime(c.companionRequestedAt))}</span>`
              : ''
          }`
        : extras.length === 0
          ? '<span class="colleague-cell-email">—</span>'
          : '';

      const extrasNamesHtml = extras
        .map(
          (ec, i) => `
          <div style="margin-top:${hasCompanion || i > 0 ? '6px' : '0'};">
            <strong>Extra #${i + 1}: ${escapeHtml(ec.name)}</strong>
            <span class="companion-cell-time">${escapeHtml(
              ec.confirmedAt
                ? `Confirmado: ${formatDateTime(ec.confirmedAt)}`
                : ec.reservedAt
                  ? `Reservado: ${formatDateTime(ec.reservedAt)}`
                  : ''
            )}</span>
          </div>`
        )
        .join('');

      const extrasStatusHtml = extras
        .map((ec) => {
          const badge = ec.cancelled
            ? '<span class="status-badge badge-red">Extra Cancelado</span>'
            : ec.paid
              ? '<span class="status-badge badge-green">Extra Confirmado</span>'
              : '<span class="status-badge badge-yellow">Extra Reservado</span>';
          return `<div style="margin-top:6px;">${badge}</div>`;
        })
        .join('');

      const extrasReceiptHtml = extras
        .map((ec, i) =>
          ec.receipt
            ? `<div style="margin-top:6px;"><button type="button" class="btn btn-outline btn-sm" data-action="view-extra-receipt" data-id="${c.id}" data-extra-id="${escapeHtml(
                ec.id
              )}">Ver Extra #${i + 1}</button></div>`
            : !ec.cancelled
              ? `<div style="margin-top:6px; display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                   <span class="colleague-cell-email">Extra #${i + 1} s/ anexo</span>
                   <button type="button" class="btn btn-danger-outline btn-sm" data-action="cancel-extra-no-receipt" data-id="${c.id}" data-extra-id="${escapeHtml(
                     ec.id
                   )}">Cancelar Extra #${i + 1}</button>
                 </div>`
              : `<div style="margin-top:6px;"><span class="colleague-cell-email">Extra #${i + 1} s/ anexo</span></div>`
        )
        .join('');

      const firstReceiptHtml = c.receipt
        ? `<button type="button" class="btn btn-outline btn-sm" data-action="view-receipt" data-id="${c.id}">Ver anexo</button>`
        : extras.length === 0
          ? '<span class="colleague-cell-email">Sem anexo</span>'
          : '';

      const finalizedTag = c.finalized
        ? '<span class="companion-cell-time">🔒 Finalizado</span>'
        : '';

      let payButtonHtml = '';
      if (hasCompanion && !c.companionPaid) {
        const disabled = metrics.vagasLivresAcompanhantes <= 0;
        const title = disabled
          ? 'Bloqueado: 35/35 vagas ocupadas ou reservadas'
          : 'Confirmar vaga do acompanhante';
        payButtonHtml = `<button type="button" class="btn btn-success btn-sm" data-action="confirm-companion" data-id="${c.id}" ${
          disabled ? 'disabled' : ''
        } title="${escapeHtml(title)}">Confirmar Vaga</button>`;
      }

      return `
        <tr>
          <td><span class="mono-pill">${escapeHtml(c.txId)}</span></td>
          <td>
            <div class="colleague-cell-name">${escapeHtml(c.name)}</div>
            <div class="colleague-cell-email">${escapeHtml(c.email)}</div>
          </td>
          <td>${getAttendanceBadgeHtml(c.attendance)}${finalizedTag}</td>
          <td>${firstCompanionHtml}${extrasNamesHtml}</td>
          <td>${hasCompanion || extras.length === 0 ? getCompanionBadgeHtml(compStatus) : ''}${extrasStatusHtml}</td>
          <td>${firstReceiptHtml}${extrasReceiptHtml}</td>
          <td class="col-actions">
            <div class="table-actions">
              ${payButtonHtml}
              <button type="button" class="btn btn-ghost btn-sm" data-action="edit-guest" data-id="${c.id}">Editar</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

async function handleConfirmCompanion(colleagueId) {
  const res = setCompanionPaymentStatus(appState, colleagueId, true);
  if (!res.ok) {
    showToast(res.error, 'danger');
    return;
  }

  if (hasRemoteBackend()) {
    const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'setCompanionPaid',
      data: { colleagueId, markAsPaid: true },
    });
    if (!remote.ok) {
      showToast(remote.error || 'Erro ao confirmar vaga no Google Sheets.', 'danger');
      return;
    }
  }

  if (commitState(res.state)) {
    showToast('Vaga do acompanhante confirmada e bloqueada!', 'success');
  }
}

function openCancelCompanionModal(colleagueId, extraId = null) {
  const colleague = appState.colleagues.find((c) => c.id === colleagueId);
  if (!colleague) return;

  activeCancelExtraId = extraId;
  const targetExtra = extraId
    ? (colleague.extraCompanions || []).find((ec) => ec.id === extraId)
    : null;

  const targetName = targetExtra
    ? targetExtra.name
    : colleague.companionName || 'Acompanhante';

  $('cancel-companion-id').value = String(colleague.id);
  $('cancel-companion-summary').textContent = `Você está cancelando a vaga do acompanhante "${targetName}" de ${colleague.name} (${colleague.email}). A vaga voltará imediatamente para a disponibilidade geral (+1 vaga livre).`;
  $('cancel-companion-reason').value = '';
  $('cancel-companion-modal').classList.remove('is-hidden');
  $('cancel-companion-reason').focus();
}

function closeCancelCompanionModal() {
  activeCancelExtraId = null;
  $('cancel-companion-modal').classList.add('is-hidden');
}

async function handleCancelCompanionSubmit(event) {
  event.preventDefault();
  const colleagueId = Number($('cancel-companion-id').value);
  const reason = $('cancel-companion-reason').value.trim();
  const extraId = activeCancelExtraId;

  const res = extraId
    ? setExtraCompanionStatus(appState, colleagueId, extraId, false, reason)
    : setCompanionPaymentStatus(appState, colleagueId, false, reason);

  if (!res.ok) {
    showToast(res.error, 'danger');
    return;
  }

  let emailSentByServer = false;
  if (hasRemoteBackend()) {
    showProcessingModal(
      'Cancelando vaga do acompanhante...',
      'Atualizando planilha e enviando notificação por e-mail...'
    );
    try {
      const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
        pin: appState.config.organizerPin,
        subAction: extraId ? 'setExtraCompanionStatus' : 'setCompanionPaid',
        data: extraId
          ? { colleagueId, extraId, markAsPaid: false, cancelReason: reason }
          : { colleagueId, markAsPaid: false, cancelReason: reason },
      });
      if (!remote.ok) {
        showToast(remote.error || 'Erro ao cancelar vaga no Google Sheets.', 'danger');
        return;
      }
      emailSentByServer = Boolean(remote.emailSent);
    } finally {
      hideProcessingModal();
    }
  }

  if (commitState(res.state)) {
    closeCancelCompanionModal();
    const updated = appState.colleagues.find((c) => c.id === colleagueId);
    if (emailSentByServer) {
      showToast(`Vaga cancelada (+1 vaga devolvida) e e-mail enviado para ${updated.email}!`, 'warning');
    } else {
      showToast('Vaga cancelada e devolvida (+1 vaga livre). Envie o aviso por e-mail ao colaborador.', 'warning');
      if (updated) openEmailNoticeModal('cancellation', updated, reason);
    }
  }
}

function openEmailNoticeModal(type, colleague, reason = '') {
  const mail = buildNotificationEmailData(type, colleague, appState.config, { reason });
  $('email-notice-modal-title').textContent =
    type === 'cancellation'
      ? 'Enviar E-mail de Cancelamento'
      : 'Enviar E-mail de Confirmação';
  $('email-notice-lead').textContent =
    type === 'cancellation'
      ? `Destinatário: ${mail.to}. Como o app está em Modo Local (sem Google Apps Script conectado), clique abaixo para abrir a mensagem pronta no seu e-mail e avisar o colaborador.`
      : `Destinatário: ${mail.to}. Clique abaixo para enviar o e-mail de confirmação pronto (ou conecte o Google Apps Script para envio 100% automático).`;
  $('email-notice-subject').value = mail.subject;
  $('email-notice-body').value = mail.body;
  $('email-notice-mailto').href = mail.mailtoUrl;
  $('email-notice-modal').classList.remove('is-hidden');
}

function closeEmailNoticeModal() {
  $('email-notice-modal').classList.add('is-hidden');
}

// Sub-aba 2: Editar 28 Colaboradores
function renderOrganizerDirectoryEditor() {
  const container = $('org-directory-list');
  container.innerHTML = appState.colleagues
    .map(
      (c, idx) => `
      <div class="directory-row" data-dir-index="${idx}">
        <span class="mono-pill">${escapeHtml(c.txId)}</span>
        <input
          type="text"
          class="dir-name-input"
          value="${escapeHtml(c.name)}"
          placeholder="Nome completo do colaborador #${c.id}"
          aria-label="Nome do colaborador ${c.txId}"
          required
        />
        <input
          type="email"
          class="dir-email-input"
          value="${escapeHtml(c.email)}"
          placeholder="email@suti.gov.br"
          aria-label="E-mail institucional do colaborador ${c.txId}"
          required
        />
      </div>
    `
    )
    .join('');
}

async function handleDirectorySave(event) {
  event.preventDefault();
  setAlert($('org-directory-error'), '');

  const rows = Array.from(document.querySelectorAll('#org-directory-list .directory-row'));
  const updates = rows.map((row, idx) => ({
    id: idx + 1,
    name: row.querySelector('.dir-name-input').value,
    email: row.querySelector('.dir-email-input').value,
  }));

  const res = updateColleaguesDirectory(appState, updates);
  if (!res.ok) {
    setAlert($('org-directory-error'), res.error);
    return;
  }

  if (hasRemoteBackend()) {
    const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'updateDirectory',
      data: { updates },
    });
    if (!remote.ok) {
      setAlert($('org-directory-error'), remote.error || 'Erro ao salvar lista na planilha.');
      return;
    }
  }

  if (commitState(res.state)) {
    showToast('Lista dos 28 colaboradores atualizada com sucesso!', 'success');
  }
}

function handleApplyBulkImport() {
  setAlert($('bulk-import-error'), '');
  const raw = $('bulk-colleagues-textarea').value;
  const parsed = parseBulkColleaguesText(raw);
  if (!parsed.ok) {
    setAlert($('bulk-import-error'), parsed.error);
    return;
  }

  const rows = Array.from(document.querySelectorAll('#org-directory-list .directory-row'));
  const limit = Math.min(rows.length, parsed.entries.length);
  for (let i = 0; i < limit; i += 1) {
    rows[i].querySelector('.dir-name-input').value = parsed.entries[i].name;
    rows[i].querySelector('.dir-email-input').value = parsed.entries[i].email;
  }

  showToast(`${limit} colaborador(es) preenchidos nos campos abaixo. Clique em "Salvar Lista" para confirmar.`, 'info');
  $('bulk-import-drawer').classList.add('is-hidden');
}

// Sub-aba 3: Configurações
function populateSettingsForms() {
  const cfg = appState.config;
  $('cfg-pix-key').value = cfg.pixKey || '';
  $('cfg-pix-name').value = cfg.pixReceiverName || '';
  $('cfg-pix-city').value = cfg.pixReceiverCity || 'CUIABA';
  updatePixSettingsLivePreview();

  $('cfg-event-title').value = cfg.eventTitle || '';
  $('cfg-event-subtitle').value = cfg.eventSubtitle || '';
  $('cfg-event-date').value = cfg.eventDate || '';
  $('cfg-event-location').value = cfg.eventLocation || '';
  $('cfg-organizer-contact').value = cfg.organizerContact || 'Organização da Equipe SUTI';
  $('cfg-organizer-pin').value = cfg.organizerPin || '1234';
  $('cfg-extra-cooldown-hours').value = String(cfg.extraCompanionCooldownHours ?? 23);

  $('cfg-backend-url').value = cfg.backendUrl || '';
  $('cfg-require-otp').checked = Boolean(cfg.requireEmailOtp);
  updateShareLinkPreview();
}

function updateShareLinkPreview() {
  const url = $('cfg-backend-url').value.trim();
  const box = $('cfg-share-link-box');
  if (!url) {
    box.classList.add('is-hidden');
    $('cfg-share-link-output').value = '';
    return;
  }
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  $('cfg-share-link-output').value = baseUrl;
  box.classList.remove('is-hidden');
}

function updatePixSettingsLivePreview() {
  const key = $('cfg-pix-key').value.trim();
  const normName = normalizePixText($('cfg-pix-name').value, 25) || 'EQUIPE SUTI';
  const normCity = normalizePixText($('cfg-pix-city').value, 15) || 'CUIABA';

  $('cfg-pix-name-preview').textContent = normName;
  $('cfg-pix-name-len').textContent = String(normName.length);
  $('cfg-pix-city-preview').textContent = normCity;
  $('cfg-pix-city-len').textContent = String(normCity.length);

  const previewEl = $('cfg-pix-test-preview');
  if (!key) {
    previewEl.classList.add('is-error');
    previewEl.textContent = 'Informe uma Chave Pix para validar a geração do BR Code.';
    return;
  }

  try {
    const br = generatePixBrCode({
      pixKey: key,
      receiverName: normName,
      receiverCity: normCity,
      txId: 'FESTA01',
      amount: COMPANION_PRICE,
    });
    const check = validatePixBrCode(br.payload);
    if (check.valid) {
      previewEl.classList.remove('is-error');
      previewEl.textContent = `BR Code válido (R$ 45,00 · TxID FESTA01 · CRC16 ${br.crc}): ${br.payload}`;
    } else {
      previewEl.classList.add('is-error');
      previewEl.textContent = check.error;
    }
  } catch (err) {
    previewEl.classList.add('is-error');
    previewEl.textContent = err.message;
  }
}

async function handleSavePixSettings(event) {
  event.preventDefault();
  const pixKey = $('cfg-pix-key').value.trim();
  const pixReceiverName = normalizePixText($('cfg-pix-name').value, 25) || 'EQUIPE SUTI';
  const pixReceiverCity = normalizePixText($('cfg-pix-city').value, 15) || 'CUIABA';

  if (!pixKey) {
    showToast('Informe a Chave Pix do recebedor.', 'danger');
    return;
  }

  const nextState = {
    ...appState,
    updatedAt: new Date().toISOString(),
    config: {
      ...appState.config,
      pixKey,
      pixReceiverName,
      pixReceiverCity,
    },
  };

  if (hasRemoteBackend()) {
    await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'updateConfig',
      data: { config: nextState.config },
    });
  }

  if (commitState(nextState)) {
    populateSettingsForms();
    showToast('Configurações do Pix BR Code salvas!', 'success');
  }
}

async function handleSaveEventSettings(event) {
  event.preventDefault();
  const newPin = $('cfg-organizer-pin').value.trim();
  if (newPin.length < 4) {
    showToast('O PIN ou senha do organizador deve ter pelo menos 4 caracteres.', 'danger');
    return;
  }

  const rawCooldown = Number($('cfg-extra-cooldown-hours').value);
  const extraCompanionCooldownHours =
    Number.isFinite(rawCooldown) && rawCooldown >= 0 ? Math.min(168, Math.floor(rawCooldown)) : 23;

  const oldPin = appState.config.organizerPin;
  const nextState = {
    ...appState,
    updatedAt: new Date().toISOString(),
    config: {
      ...appState.config,
      eventTitle: $('cfg-event-title').value.trim() || appState.config.eventTitle,
      eventSubtitle: $('cfg-event-subtitle').value.trim() || appState.config.eventSubtitle,
      eventDate: $('cfg-event-date').value.trim() || appState.config.eventDate,
      eventLocation: $('cfg-event-location').value.trim() || appState.config.eventLocation,
      organizerContact: $('cfg-organizer-contact').value.trim() || 'Organização da Equipe SUTI',
      organizerPin: newPin,
      extraCompanionCooldownHours,
    },
  };

  if (hasRemoteBackend()) {
    await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: oldPin,
      subAction: 'updateConfig',
      data: { config: nextState.config },
    });
  }

  if (commitState(nextState)) {
    showToast('Dados do evento, contato e PIN/senha atualizados!', 'success');
  }
}

async function handleSaveBackendSettings(event) {
  event.preventDefault();
  const backendUrl = $('cfg-backend-url').value.trim();
  const requireEmailOtp = Boolean($('cfg-require-otp').checked && backendUrl);

  const nextState = {
    ...appState,
    updatedAt: new Date().toISOString(),
    config: {
      ...appState.config,
      backendUrl,
      requireEmailOtp,
    },
  };

  if (commitState(nextState)) {
    showToast(
      backendUrl
        ? 'Integração com Google Apps Script salva!'
        : 'Integração removida. Operando em Modo Local (localStorage).',
      'success'
    );
    if (backendUrl) {
      await syncFromRemoteIfConfigured(false);
    }
  }
}

// ---------------------------------------------------------------------------
// Modais (Comprovante e Edição Rápida pelo Organizador)
// ---------------------------------------------------------------------------
function openReceiptModal(receipt, titleSuffix = '', options = {}) {
  if (!receipt) return;
  const modal = $('receipt-modal');
  const body = $('receipt-modal-body');
  const downloadBtn = $('receipt-modal-download');
  const cancelBtn = $('btn-cancel-from-receipt-modal');

  const colleagueId = options.colleagueId ?? null;
  const extraId = options.extraId ?? null;
  const colleague = colleagueId ? appState.colleagues.find((c) => c.id === colleagueId) : null;
  const extra = colleague && extraId && Array.isArray(colleague.extraCompanions)
    ? colleague.extraCompanions.find((ec) => ec.id === extraId)
    : null;
  const canCancelFromModal = Boolean(
    options.allowCancel && colleague && (
      extra
        ? (extra.paid || !extra.cancelled)
        : (colleague.hasCompanion && colleague.companionPaid)
    )
  );
  activeReceiptModalColleagueId = canCancelFromModal ? colleagueId : null;
  activeReceiptModalExtraId = canCancelFromModal && extra ? extra.id : null;
  cancelBtn.classList.toggle('is-hidden', !canCancelFromModal);

  $('receipt-modal-title').textContent = titleSuffix
    ? `Comprovante — ${titleSuffix}`
    : 'Comprovante de Pagamento';

  const sourceUrl = receipt.driveUrl || receipt.dataUrl;
  if (!sourceUrl) {
    body.innerHTML = '<div class="alert alert-warning">Arquivo do comprovante indisponível.</div>';
    downloadBtn.classList.add('is-hidden');
  } else if (receipt.driveUrl && !receipt.dataUrl) {
    body.innerHTML = `<p style="margin-bottom:12px;">Comprovante hospedado no Google Drive: <strong>${escapeHtml(
      receipt.name
    )}</strong></p><a href="${escapeHtml(receipt.driveUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Abrir no Google Drive</a>`;
    downloadBtn.classList.add('is-hidden');
  } else if (receipt.type === 'application/pdf' || sourceUrl.startsWith('data:application/pdf')) {
    body.innerHTML = `<iframe class="receipt-preview-pdf" src="${escapeHtml(sourceUrl)}" title="Prévia do comprovante PDF"></iframe>`;
    downloadBtn.href = sourceUrl;
    downloadBtn.download = receipt.name || 'comprovante.pdf';
    downloadBtn.classList.remove('is-hidden');
  } else {
    body.innerHTML = `<img class="receipt-preview-img" src="${escapeHtml(sourceUrl)}" alt="Comprovante de pagamento Pix" />`;
    downloadBtn.href = sourceUrl;
    downloadBtn.download = receipt.name || 'comprovante.jpg';
    downloadBtn.classList.remove('is-hidden');
  }

  modal.classList.remove('is-hidden');
}

function closeReceiptModal() {
  activeReceiptModalColleagueId = null;
  activeReceiptModalExtraId = null;
  $('btn-cancel-from-receipt-modal').classList.add('is-hidden');
  $('receipt-modal').classList.add('is-hidden');
  $('receipt-modal-body').innerHTML = '';
}

function openEditGuestModal(colleagueId) {
  const colleague = appState.colleagues.find((c) => c.id === colleagueId);
  if (!colleague) return;

  $('edit-guest-id').value = String(colleague.id);
  $('edit-guest-summary').innerHTML = `<strong>${escapeHtml(colleague.name)}</strong> · <code>${escapeHtml(
    colleague.txId
  )}</code><br/><small>${escapeHtml(colleague.email)}</small>`;
  $('edit-guest-attendance').value = colleague.attendance;
  $('edit-guest-has-companion').value = colleague.hasCompanion ? '1' : '0';
  $('edit-guest-companion-name').value = colleague.companionName || '';
  $('edit-guest-finalized').checked = Boolean(colleague.finalized);
  setAlert($('edit-guest-error'), '');

  syncEditGuestModalFields();
  $('edit-guest-modal').classList.remove('is-hidden');
}

function syncEditGuestModalFields() {
  const isYes = $('edit-guest-attendance').value === ATTENDANCE.YES;
  const hasComp = $('edit-guest-has-companion').value === '1';
  $('edit-guest-companion-fields').classList.toggle('is-hidden', !isYes);
  $('edit-guest-companion-name-group').classList.toggle('is-hidden', !(isYes && hasComp));
}

function closeEditGuestModal() {
  $('edit-guest-modal').classList.add('is-hidden');
}

async function handleEditGuestModalSubmit(event) {
  event.preventDefault();
  setAlert($('edit-guest-error'), '');

  const colleagueId = Number($('edit-guest-id').value);
  const attendance = $('edit-guest-attendance').value;
  const hasCompanion = attendance === ATTENDANCE.YES && $('edit-guest-has-companion').value === '1';
  const companionName = hasCompanion ? $('edit-guest-companion-name').value.trim() : '';
  const finalized = Boolean($('edit-guest-finalized').checked);

  const res = updateColleagueRsvp(
    appState,
    colleagueId,
    { attendance, hasCompanion, companionName, finalized },
    { allowOrganizerBypassReceipt: true, isOrganizer: true }
  );

  if (!res.ok) {
    setAlert($('edit-guest-error'), res.error);
    return;
  }

  if (hasRemoteBackend()) {
    const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'editColleagueRsvp',
      data: { colleagueId, attendance, hasCompanion, companionName, finalized },
    });
    if (!remote.ok) {
      setAlert($('edit-guest-error'), remote.error || 'Erro ao salvar no Google Sheets.');
      return;
    }
  }

  if (commitState(res.state)) {
    closeEditGuestModal();
    showToast('Registro atualizado pelo organizador!', 'success');
  }
}

// ---------------------------------------------------------------------------
// Exportação / Importação JSON e CSV
// ---------------------------------------------------------------------------
function handleExportCsv() {
  const csv = exportStateToCsv(appState);
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerDownload(`confraternizacao-suti-${dateTag}.csv`, csv, 'text/csv;charset=utf-8');
  showToast('Planilha CSV exportada com sucesso!', 'success');
}

function handleExportJson() {
  const json = JSON.stringify(appState, null, 2);
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerDownload(`confraternizacao-suti-backup-${dateTag}.json`, json, 'application/json;charset=utf-8');
  showToast('Backup JSON exportado com sucesso!', 'success');
}

async function handleImportJsonFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const validated = validateAndNormalizeImportedState(parsed);
    if (!validated.ok) {
      showToast(validated.error, 'danger');
      return;
    }

    if (commitState(validated.state)) {
      showToast('Backup JSON importado e validado com sucesso!', 'success');
    }
  } catch {
    showToast('Arquivo JSON corrompido ou em formato inválido.', 'danger');
  }
}

function handleResetState() {
  const confirmed = window.confirm(
    'Tem certeza que deseja reiniciar todos os dados locais? Todas as confirmações e comprovantes salvos neste navegador serão apagados.'
  );
  if (!confirmed) return;

  const fresh = createInitialState();
  colleagueSession = null;
  saveColleagueSession(null);
  if (commitState(fresh)) {
    showToast('Estado inicial restaurado (28 colaboradores sem resposta · 7 vagas livres).', 'warning');
  }
}

// ---------------------------------------------------------------------------
// Módulo SUTI AWARDS (Votação Anônima por Categoria & Apuração)
// ---------------------------------------------------------------------------
let awardsDraftCategories = null;
let activeAwardsModalCategoryId = null;
let selectedAwardsModalNomineeId = null;
let awardsModalBusy = false;

function renderAwardsRankingGrid(container, results, { showCounts = true, emptyMessage = 'Nenhum voto registrado ainda.' } = {}) {
  if (!results.categories.length) {
    container.innerHTML = '<p class="text-muted">Nenhuma categoria cadastrada.</p>';
    return;
  }

  container.innerHTML = results.categories
    .map((cat) => {
      const topHtml = cat.ranking.length
        ? `<ol class="awards-ranking-list">
            ${cat.ranking
              .slice(0, showCounts ? 5 : 3)
              .map((entry, idx) => {
                const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}º`;
                const voteLabel = entry.votes === 1 ? '1 voto' : `${entry.votes} votos`;
                return `
                  <li class="awards-ranking-item ${idx === 0 ? 'is-leader' : ''}">
                    <div class="awards-ranking-row">
                      <span class="awards-ranking-name">${medal} ${escapeHtml(entry.name)}</span>
                      ${
                        showCounts
                          ? `<span class="awards-ranking-votes">${voteLabel} (${entry.percentage}%)</span>`
                          : ''
                      }
                    </div>
                    ${
                      showCounts
                        ? `<div class="awards-ranking-bar-track">
                            <div class="awards-ranking-bar-fill" style="width: ${entry.percentage}%;"></div>
                          </div>`
                        : ''
                    }
                  </li>
                `;
              })
              .join('')}
          </ol>`
        : `<p class="text-muted" style="margin:0; font-size:0.86rem;">${escapeHtml(emptyMessage)}</p>`;

      return `
        <article class="awards-result-card">
          <div class="awards-result-head">
            <div class="awards-result-title-wrap">
              <span class="awards-cat-emoji" aria-hidden="true">${escapeHtml(cat.emoji)}</span>
              <div>
                <h4 class="awards-cat-title">${escapeHtml(cat.title)}</h4>
                <p class="awards-cat-desc">${escapeHtml(cat.description)}</p>
              </div>
            </div>
            ${
              showCounts
                ? `<span class="status-badge badge-neutral">${cat.totalVotes} ${cat.totalVotes === 1 ? 'voto' : 'votos'}</span>`
                : ''
            }
          </div>
          ${topHtml}
        </article>
      `;
    })
    .join('');
}

async function syncMyAwardsVotesIfNeeded() {
  const voter = getActiveColleague();
  if (!voter || !hasRemoteBackend()) return;

  const res = await fetchRemoteMyAwardsParticipation(appState.config.backendUrl, {
    email: voter.email,
    sessionToken: colleagueSession?.token || null,
  });
  if (!res.ok) return;

  if (res.participation && typeof res.participation === 'object') {
    const awards = normalizeAwardsState(appState.awards, appState.colleagues);
    const nextState = {
      ...appState,
      awards: {
        ...awards,
        votedCategoriesByVoter: {
          ...awards.votedCategoriesByVoter,
          [String(voter.id)]: res.participation,
        },
      },
    };
    saveLocalState(nextState);
    appState = nextState;
    if (activeView === 'awards') renderAwardsView();
  }
}

function renderAwardsView() {
  const awards = normalizeAwardsState(appState.awards, appState.colleagues);
  const globalBadge = $('awards-global-status-badge');
  if (awards.resultsPublished) {
    globalBadge.className = 'status-badge badge-green';
    globalBadge.textContent = 'Resultados Liberados';
  } else if (awards.votingOpen) {
    globalBadge.className = 'status-badge badge-blue';
    globalBadge.textContent = 'Votação Aberta';
  } else {
    globalBadge.className = 'status-badge badge-red';
    globalBadge.textContent = 'Votação Encerrada';
  }

  const voter = getActiveColleague();
  $('awards-login-prompt').classList.toggle('is-hidden', Boolean(voter));
  $('awards-main-view').classList.toggle('is-hidden', !voter);
  if (!voter) return;

  const participation = awards.votedCategoriesByVoter[String(voter.id)] || {};
  $('awards-voter-avatar').textContent = getInitials(voter.name);
  $('awards-voter-name').textContent = voter.name;
  $('awards-voter-email').textContent = voter.email;

  const totalCats = awards.categories.length;
  const votedCount = awards.categories.filter((c) => Boolean(participation[c.id])).length;
  $('awards-progress-badge').textContent = `${votedCount} de ${totalCats} votadas`;

  const statusBadge = $('awards-voter-status-badge');
  if (!awards.votingOpen) {
    statusBadge.className = 'status-badge badge-red';
    statusBadge.textContent = 'Votação Encerrada';
  } else if (votedCount === totalCats && totalCats > 0) {
    statusBadge.className = 'status-badge badge-green';
    statusBadge.textContent = 'Todas votadas';
  } else {
    statusBadge.className = 'status-badge badge-blue';
    statusBadge.textContent = 'Votação aberta';
  }

  $('awards-closed-banner').classList.toggle('is-hidden', awards.votingOpen);
  $('awards-secret-card').classList.toggle('is-hidden', awards.resultsPublished);

  $('awards-categories-buttons').innerHTML = awards.categories
    .map((cat) => {
      const votedAt = participation[cat.id];
      const isVoted = Boolean(votedAt);
      const isDisabled = isVoted || !awards.votingOpen;
      const actionHtml = isVoted
        ? `<span class="status-badge badge-green">✓ Voto registrado (${escapeHtml(formatDateTime(votedAt))})</span>`
        : awards.votingOpen
          ? '<span class="btn btn-primary btn-sm">Votar nesta categoria →</span>'
          : '<span class="status-badge badge-neutral">Encerrada</span>';

      return `
        <button
          type="button"
          class="awards-cat-btn ${isVoted ? 'is-voted' : ''}"
          data-awards-cat-id="${escapeHtml(cat.id)}"
          ${isDisabled ? 'disabled' : ''}
        >
          <div class="awards-cat-btn-main">
            <span class="awards-cat-emoji" aria-hidden="true">${escapeHtml(cat.emoji)}</span>
            <div>
              <h3 class="awards-cat-title">${escapeHtml(cat.title)}</h3>
              <p class="awards-cat-desc">${escapeHtml(cat.description)}</p>
            </div>
          </div>
          <div class="awards-cat-btn-action">${actionHtml}</div>
        </button>
      `;
    })
    .join('');

  const publicCard = $('awards-public-results-card');
  publicCard.classList.toggle('is-hidden', !awards.resultsPublished);
  if (awards.resultsPublished) {
    const results = computeAwardsResults(appState);
    renderAwardsRankingGrid($('awards-public-results-grid'), results, { showCounts: false });
  }
}

function openAwardsVoteModal(categoryId) {
  const voter = getActiveColleague();
  if (!voter) return;

  const awards = normalizeAwardsState(appState.awards, appState.colleagues);
  if (!awards.votingOpen) {
    showToast('A votação do SUTI AWARDS está encerrada pela organização.', 'warning');
    return;
  }

  const category = awards.categories.find((c) => c.id === categoryId);
  if (!category) return;

  if (awards.votedCategoriesByVoter[String(voter.id)]?.[categoryId]) {
    showToast(`Você já votou em "${category.title}".`, 'info');
    return;
  }

  activeAwardsModalCategoryId = categoryId;
  selectedAwardsModalNomineeId = null;
  awardsModalBusy = false;

  $('awards-modal-emoji').textContent = category.emoji || '🏆';
  $('awards-modal-title').textContent = category.title;
  $('awards-modal-desc').textContent = category.description || '';
  setAlert($('awards-modal-error'), '');

  const confirmBtn = $('btn-confirm-awards-vote');
  confirmBtn.disabled = true;
  confirmBtn.textContent = 'Confirmar Voto';

  const nominees = getEligibleAwardsNominees(appState, voter.id);
  const listEl = $('awards-modal-candidates-list');

  if (nominees.length === 0) {
    listEl.innerHTML =
      '<div class="alert alert-info" style="margin:0;">Ainda não há outros colegas com presença confirmada disponíveis para receber voto.</div>';
  } else {
    listEl.innerHTML = nominees
      .map(
        (person) => `
        <button
          type="button"
          class="awards-candidate-option"
          data-nominee-id="${person.id}"
          role="radio"
          aria-checked="false"
        >
          <span>${escapeHtml(person.name)}</span>
          <span class="awards-candidate-check" aria-hidden="true"></span>
        </button>
      `
      )
      .join('');
  }

  $('awards-modal-selection-view').classList.remove('is-hidden');
  $('awards-modal-loading-view').classList.add('is-hidden');
  $('awards-vote-modal').classList.remove('is-hidden');
  document.body.classList.add('modal-open');
}

function closeAwardsVoteModal(force = false) {
  if (awardsModalBusy && !force) return;
  awardsModalBusy = false;
  activeAwardsModalCategoryId = null;
  selectedAwardsModalNomineeId = null;
  $('awards-vote-modal').classList.add('is-hidden');
  $('awards-modal-selection-view').classList.remove('is-hidden');
  $('awards-modal-loading-view').classList.add('is-hidden');
  document.body.classList.remove('modal-open');
}

async function confirmAwardsVote() {
  if (awardsModalBusy || !activeAwardsModalCategoryId || !selectedAwardsModalNomineeId) return;

  const voter = getActiveColleague();
  if (!voter) {
    closeAwardsVoteModal(true);
    return;
  }

  const categoryId = activeAwardsModalCategoryId;
  const nomineeId = selectedAwardsModalNomineeId;

  setAlert($('awards-modal-error'), '');
  const localRes = castAwardsCategoryVote(appState, voter.id, categoryId, nomineeId);
  if (!localRes.ok) {
    setAlert($('awards-modal-error'), localRes.error);
    showToast(localRes.error, 'danger');
    return;
  }

  awardsModalBusy = true;
  $('awards-modal-selection-view').classList.add('is-hidden');
  $('awards-modal-loading-view').classList.remove('is-hidden');

  try {
    if (hasRemoteBackend()) {
      const remoteRes = await castRemoteAwardsVote(appState.config.backendUrl, {
        email: voter.email,
        sessionToken: colleagueSession?.token || null,
        categoryId,
        nomineeId,
      });

      if (!remoteRes.ok) {
        const errMsg = remoteRes.error || 'Falha ao registrar voto no servidor.';
        if (handleRemoteSessionExpiredIfNeeded(errMsg, voter)) {
          closeAwardsVoteModal(true);
          switchMainView('colleague');
          return;
        }
        $('awards-modal-loading-view').classList.add('is-hidden');
        $('awards-modal-selection-view').classList.remove('is-hidden');
        setAlert($('awards-modal-error'), errMsg);
        showToast(errMsg, 'danger');
        return;
      }

      let committed = false;
      if (remoteRes.state) {
        const validated = validateAndNormalizeImportedState(remoteRes.state);
        if (validated.ok) {
          const mergedAwards = normalizeAwardsState(validated.state.awards, validated.state.colleagues);
          mergedAwards.votedCategoriesByVoter = {
            ...mergedAwards.votedCategoriesByVoter,
            [String(voter.id)]: remoteRes.voterParticipation || localRes.voterParticipation,
          };
          committed = commitState({
            ...validated.state,
            config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
            awards: mergedAwards,
          });
        }
      }
      if (!committed) {
        commitState(localRes.state);
      }
    } else {
      if (!commitState(localRes.state)) {
        $('awards-modal-loading-view').classList.add('is-hidden');
        $('awards-modal-selection-view').classList.remove('is-hidden');
        return;
      }
    }

    closeAwardsVoteModal(true);
    showToast('Voto registrado com sucesso! 🏆', 'success');
  } catch (err) {
    $('awards-modal-loading-view').classList.add('is-hidden');
    $('awards-modal-selection-view').classList.remove('is-hidden');
    const msg = err?.message || 'Erro inesperado ao registrar voto. Tente novamente.';
    setAlert($('awards-modal-error'), msg);
    showToast(msg, 'danger');
  } finally {
    awardsModalBusy = false;
  }
}

function renderOrganizerAwardsPanel() {
  const awards = normalizeAwardsState(appState.awards, appState.colleagues);
  const results = computeAwardsResults(appState);

  $('org-awards-participation').textContent = `${results.totalVotersParticipated} de ${
    appState.colleagues.length
  } colaboradores já registraram pelo menos 1 voto.`;

  const openBtn = $('btn-toggle-awards-open');
  openBtn.textContent = awards.votingOpen ? 'Encerrar Votação' : 'Reabrir Votação';

  const pubBtn = $('btn-toggle-awards-publish');
  pubBtn.textContent = awards.resultsPublished ? 'Ocultar Resultados (Manter Secreto)' : 'Revelar Resultados p/ Todos';

  renderAwardsRankingGrid($('org-awards-results-grid'), results, { showCounts: true });
  awardsDraftCategories = awards.categories.map((c) => ({ ...c }));
  renderOrganizerAwardsCategoriesList();
}

function renderOrganizerAwardsCategoriesList() {
  const list = awardsDraftCategories || [];
  $('org-awards-categories-list').innerHTML = list
    .map(
      (cat, idx) => `
      <div class="awards-cat-editor-row" data-cat-index="${idx}">
        <input type="text" data-field="emoji" value="${escapeHtml(cat.emoji)}" maxlength="8" aria-label="Emoji da categoria ${idx + 1}" />
        <input type="text" data-field="title" value="${escapeHtml(cat.title)}" maxlength="80" placeholder="Título do prêmio" aria-label="Título da categoria ${idx + 1}" />
        <input type="text" data-field="description" value="${escapeHtml(cat.description)}" maxlength="160" placeholder="Descrição divertida..." aria-label="Descrição da categoria ${idx + 1}" />
        <button type="button" class="btn btn-danger-outline btn-xs" data-remove-cat="${idx}">Remover</button>
      </div>
    `
    )
    .join('');
}

function syncDraftCategoriesFromDom() {
  if (!awardsDraftCategories) return [];
  const rows = document.querySelectorAll('#org-awards-categories-list .awards-cat-editor-row');
  rows.forEach((row, idx) => {
    if (!awardsDraftCategories[idx]) return;
    awardsDraftCategories[idx].emoji = row.querySelector('[data-field="emoji"]').value.trim() || '🏆';
    awardsDraftCategories[idx].title = row.querySelector('[data-field="title"]').value.trim();
    awardsDraftCategories[idx].description = row.querySelector('[data-field="description"]').value.trim();
  });
  return awardsDraftCategories;
}

async function pushOrganizerAwardsUpdate(updates, successMessage) {
  const res = updateAwardsSettings(appState, updates);
  if (!res.ok) {
    setAlert($('org-awards-categories-error'), res.error);
    showToast(res.error, 'danger');
    return;
  }

  if (hasRemoteBackend()) {
    const remoteRes = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'updateAwardsSettings',
      data: {
        votingOpen: res.state.awards.votingOpen,
        resultsPublished: res.state.awards.resultsPublished,
        categories: res.state.awards.categories,
      },
    });
    if (!remoteRes.ok) {
      setAlert($('org-awards-categories-error'), remoteRes.error || 'Erro ao salvar SUTI AWARDS no servidor.');
      showToast(remoteRes.error || 'Erro ao salvar no servidor.', 'danger');
      return;
    }
    if (remoteRes.state) {
      const validated = validateAndNormalizeImportedState(remoteRes.state);
      if (validated.ok) {
        commitState({
          ...validated.state,
          config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
        });
        showToast(successMessage, 'success');
        return;
      }
    }
  }

  if (commitState(res.state)) {
    showToast(successMessage, 'success');
  }
}

// ---------------------------------------------------------------------------
// Renderização Completa & Registro de Eventos
// ---------------------------------------------------------------------------
function renderAll() {
  renderHeaderAndHero();
  renderDashboard();
  if (activeView === 'colleague') {
    renderColleagueView();
  } else if (activeView === 'awards') {
    renderAwardsView();
  } else {
    renderOrganizerView();
  }
}

function bindEvents() {
  // Navegação principal
  $('nav-tab-colleague').addEventListener('click', () => switchMainView('colleague'));
  $('nav-tab-awards').addEventListener('click', () => switchMainView('awards'));
  $('nav-tab-organizer').addEventListener('click', () => switchMainView('organizer'));

  // SUTI Awards (Colaborador — botões que abrem modal de participantes confirmados)
  $('btn-awards-go-login').addEventListener('click', () => {
    switchMainView('colleague');
    $('colleague-email-input').focus();
  });
  $('awards-categories-buttons').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-awards-cat-id]');
    if (!btn || btn.disabled) return;
    openAwardsVoteModal(btn.dataset.awardsCatId);
  });
  $('awards-modal-candidates-list').addEventListener('click', (e) => {
    const option = e.target.closest('button[data-nominee-id]');
    if (!option) return;
    selectedAwardsModalNomineeId = Number(option.dataset.nomineeId);
    document.querySelectorAll('#awards-modal-candidates-list .awards-candidate-option').forEach((el) => {
      const isSel = el === option;
      el.classList.toggle('is-selected', isSel);
      el.setAttribute('aria-checked', String(isSel));
      el.querySelector('.awards-candidate-check').textContent = isSel ? '✓' : '';
    });
    $('btn-confirm-awards-vote').disabled = !selectedAwardsModalNomineeId;
    setAlert($('awards-modal-error'), '');
  });
  $('btn-confirm-awards-vote').addEventListener('click', confirmAwardsVote);
  $('btn-close-awards-modal').addEventListener('click', () => closeAwardsVoteModal());
  $('btn-cancel-awards-modal').addEventListener('click', () => closeAwardsVoteModal());
  $('awards-vote-modal').addEventListener('click', (e) => {
    if (e.target === $('awards-vote-modal')) closeAwardsVoteModal();
  });

  // SUTI Awards (Organizador)
  $('btn-toggle-awards-open').addEventListener('click', () => {
    const current = normalizeAwardsState(appState.awards, appState.colleagues);
    const nextOpen = !current.votingOpen;
    pushOrganizerAwardsUpdate(
      { votingOpen: nextOpen },
      nextOpen ? 'Votação do SUTI AWARDS reaberta!' : 'Votação do SUTI AWARDS encerrada!'
    );
  });
  $('btn-toggle-awards-publish').addEventListener('click', () => {
    const current = normalizeAwardsState(appState.awards, appState.colleagues);
    const nextPub = !current.resultsPublished;
    pushOrganizerAwardsUpdate(
      { resultsPublished: nextPub },
      nextPub
        ? 'Resultados do SUTI AWARDS liberados para todos os colaboradores! 🏆'
        : 'Resultados ocultados novamente (modo voto secreto).'
    );
  });
  $('btn-add-awards-category').addEventListener('click', () => {
    syncDraftCategoriesFromDom();
    if (!awardsDraftCategories) awardsDraftCategories = [];
    awardsDraftCategories.push({
      id: `cat_${Date.now()}`,
      emoji: '🏆',
      title: '',
      description: '',
    });
    renderOrganizerAwardsCategoriesList();
  });
  $('org-awards-categories-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-cat]');
    if (!btn) return;
    syncDraftCategoriesFromDom();
    const idx = Number(btn.dataset.removeCat);
    if (awardsDraftCategories.length <= 1) {
      showToast('Mantenha pelo menos 1 categoria ativa.', 'warning');
      return;
    }
    awardsDraftCategories.splice(idx, 1);
    renderOrganizerAwardsCategoriesList();
  });
  $('org-awards-categories-form').addEventListener('submit', (e) => {
    e.preventDefault();
    setAlert($('org-awards-categories-error'), '');
    const categories = syncDraftCategoriesFromDom();
    pushOrganizerAwardsUpdate({ categories }, 'Categorias do SUTI AWARDS atualizadas!');
  });

  // Login do Colaborador & OTP
  $('colleague-email-form').addEventListener('submit', handleColleagueEmailSubmit);
  $('colleague-otp-form').addEventListener('submit', handleColleagueOtpSubmit);
  $('btn-back-to-email').addEventListener('click', () => {
    pendingOtpEmail = null;
    $('colleague-otp-form').classList.add('is-hidden');
    $('colleague-email-form').classList.remove('is-hidden');
  });

  $('btn-colleague-logout').addEventListener('click', () => {
    colleagueSession = null;
    draftReceipt = null;
    saveColleagueSession(null);
    $('colleague-email-input').value = '';
    setAlert($('colleague-login-error'), '');
    renderColleagueView();
  });

  // Atualização automática em tempo real dos campos do Colaborador
  $('rsvp-attendance-yes').addEventListener('change', () => {
    syncColleagueFormVisibility();
    autoSaveColleagueDraft({ silentToast: false });
  });
  $('rsvp-attendance-no').addEventListener('change', () => {
    const colleague = getActiveColleague();
    if (colleague?.hasCompanion && colleague?.companionPaid) {
      handleWithdrawAttendance();
      return;
    }
    syncColleagueFormVisibility();
    autoSaveColleagueDraft({ silentToast: false });
  });
  $('companion-count-0').addEventListener('change', () => {
    syncColleagueFormVisibility();
    autoSaveColleagueDraft({ silentToast: true });
  });
  $('companion-count-1').addEventListener('change', () => {
    syncColleagueFormVisibility();
    autoSaveColleagueDraft({ silentToast: true });
  });

  $('companion-name-input').addEventListener('input', () => {
    if (companionNameDebounceTimer) window.clearTimeout(companionNameDebounceTimer);
    companionNameDebounceTimer = window.setTimeout(() => {
      companionNameDebounceTimer = null;
      autoSaveColleagueDraft({ silentToast: true });
    }, 450);
  });
  $('companion-name-input').addEventListener('blur', () => {
    if (companionNameDebounceTimer) {
      window.clearTimeout(companionNameDebounceTimer);
      companionNameDebounceTimer = null;
      autoSaveColleagueDraft({ silentToast: true });
    }
  });

  // Botão Finalizar Resposta (trava edição futura)
  $('colleague-rsvp-form').addEventListener('submit', handleFinalizeRsvp);
  $('btn-copy-pix').addEventListener('click', handleCopyPixCode);

  // Upload e drag-and-drop de comprovante (confirma e bloqueia vaga imediatamente)
  const dropzone = $('receipt-dropzone');
  $('receipt-file-input').addEventListener('change', (e) => processReceiptFile(e.target.files?.[0]));
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    processReceiptFile(e.dataTransfer?.files?.[0]);
  });

  $('btn-preview-my-receipt').addEventListener('click', () => {
    const colleague = getActiveColleague();
    openReceiptModal(draftReceipt, colleague ? `${colleague.name} (${colleague.txId})` : '');
  });
  $('btn-remove-my-receipt').addEventListener('click', async () => {
    const colleague = getActiveColleague();
    if (colleague?.hasCompanion && colleague?.companionPaid) {
      showToast('A vaga já foi confirmada e bloqueada. Apenas a organização pode cancelar.', 'danger');
      return;
    }
    draftReceipt = null;
    await autoSaveColleagueDraft({ receiptOverride: null, silentToast: true });
  });

  // Desbloqueio PIN / Senha do Organizador
  $('btn-toggle-pin-visibility').addEventListener('click', () => {
    const input = $('organizer-pin-input');
    const btn = $('btn-toggle-pin-visibility');
    const willShow = input.type === 'password';
    input.type = willShow ? 'text' : 'password';
    btn.textContent = willShow ? 'Ocultar' : 'Mostrar';
    btn.setAttribute('aria-pressed', String(willShow));
    btn.setAttribute('aria-label', willShow ? 'Ocultar senha' : 'Mostrar senha');
    input.focus();
  });

  $('organizer-pin-form').addEventListener('submit', (e) => {
    e.preventDefault();
    setAlert($('organizer-pin-error'), '');
    const entered = $('organizer-pin-input').value.trim();
    if (entered !== appState.config.organizerPin) {
      setAlert($('organizer-pin-error'), 'PIN ou senha incorretos. Tente novamente (padrão inicial: 1234).');
      return;
    }
    organizerUnlocked = true;
    const pinInput = $('organizer-pin-input');
    pinInput.value = '';
    pinInput.type = 'password';
    $('btn-toggle-pin-visibility').textContent = 'Mostrar';
    $('btn-toggle-pin-visibility').setAttribute('aria-pressed', 'false');
    renderDashboard();
    renderOrganizerView();
    showToast('Modo Organizador desbloqueado!', 'success');

    if (hasRemoteBackend()) {
      pushRemoteOrganizerAction(appState.config.backendUrl, {
        pin: entered,
        subAction: 'getAwardsState',
      }).then((remoteRes) => {
        if (remoteRes?.ok && remoteRes.state) {
          const validated = validateAndNormalizeImportedState(remoteRes.state);
          if (validated.ok) {
            commitState({
              ...validated.state,
              config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
            });
          }
        }
      });
    }
  });

  $('btn-lock-organizer').addEventListener('click', () => {
    organizerUnlocked = false;
    renderDashboard();
    renderOrganizerView();
    showToast('Modo Organizador bloqueado.', 'info');
  });

  // Sub-abas do Organizador
  document.querySelectorAll('[data-org-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeOrgTab = tab.dataset.orgTab;
      renderOrganizerView();
    });
  });

  // Filtros e busca na tabela de convidados
  $('org-search-input').addEventListener('input', (e) => {
    orgSearchQuery = e.target.value;
    renderOrganizerGuestsTable();
  });

  $('org-filter-pills').addEventListener('click', (e) => {
    const pill = e.target.closest('[data-filter]');
    if (!pill) return;
    orgFilter = pill.dataset.filter;
    document.querySelectorAll('#org-filter-pills .filter-pill').forEach((btn) => {
      btn.classList.toggle('is-active', btn === pill);
    });
    renderOrganizerGuestsTable();
  });

  // Reenvio de comprovante após cancelamento (cartão finalizado)
  const reuploadDropzone = $('reupload-receipt-dropzone');
  $('reupload-receipt-input').addEventListener('change', (e) => {
    handleReplaceCancelledReceipt(e.target.files?.[0]);
  });
  reuploadDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    reuploadDropzone.classList.add('is-dragover');
  });
  reuploadDropzone.addEventListener('dragleave', () => reuploadDropzone.classList.remove('is-dragover'));
  reuploadDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    reuploadDropzone.classList.remove('is-dragover');
    handleReplaceCancelledReceipt(e.dataTransfer?.files?.[0]);
  });

  // Delegação de eventos nas ações da tabela
  $('org-guests-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.action;

    if (action === 'confirm-companion') {
      handleConfirmCompanion(id);
    } else if (action === 'view-receipt') {
      const colleague = appState.colleagues.find((c) => c.id === id);
      if (colleague?.receipt) {
        openReceiptModal(colleague.receipt, `${colleague.name} (${colleague.txId})`, {
          allowCancel: true,
          colleagueId: colleague.id,
        });
      }
    } else if (action === 'view-extra-receipt') {
      const colleague = appState.colleagues.find((c) => c.id === id);
      const extraId = btn.dataset.extraId;
      const extra = colleague?.extraCompanions?.find((ec) => ec.id === extraId);
      if (extra?.receipt) {
        openReceiptModal(extra.receipt, `${colleague.name} · Extra: ${extra.name}`, {
          allowCancel: true,
          colleagueId: colleague.id,
          extraId: extra.id,
        });
      }
    } else if (action === 'cancel-extra-no-receipt') {
      const extraId = btn.dataset.extraId;
      if (extraId) openCancelCompanionModal(id, extraId);
    } else if (action === 'edit-guest') {
      openEditGuestModal(id);
    }
  });

  // Editor dos 28 colaboradores + importação em lote
  $('org-directory-form').addEventListener('submit', handleDirectorySave);
  $('btn-toggle-bulk-import').addEventListener('click', () => {
    $('bulk-import-drawer').classList.toggle('is-hidden');
  });
  $('btn-cancel-bulk-import').addEventListener('click', () => {
    $('bulk-import-drawer').classList.add('is-hidden');
  });
  $('btn-apply-bulk-import').addEventListener('click', handleApplyBulkImport);

  // Configurações Pix, Evento, PIN e Backend GAS
  $('cfg-pix-key').addEventListener('input', updatePixSettingsLivePreview);
  $('cfg-pix-name').addEventListener('input', updatePixSettingsLivePreview);
  $('cfg-pix-city').addEventListener('input', updatePixSettingsLivePreview);
  $('org-pix-settings-form').addEventListener('submit', handleSavePixSettings);
  $('org-event-settings-form').addEventListener('submit', handleSaveEventSettings);
  $('cfg-backend-url').addEventListener('input', updateShareLinkPreview);
  $('org-backend-settings-form').addEventListener('submit', handleSaveBackendSettings);
  $('btn-sync-from-backend').addEventListener('click', () => syncFromRemoteIfConfigured(false));
  $('btn-copy-share-link').addEventListener('click', async () => {
    const link = $('cfg-share-link-output').value;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      $('cfg-share-link-output').select();
      document.execCommand('copy');
    }
    showToast('Link da festa copiado! Pode enviar para os 28 colaboradores.', 'success');
  });

  // Exportação / Importação / Reset
  $('btn-export-csv').addEventListener('click', handleExportCsv);
  $('btn-export-json').addEventListener('click', handleExportJson);
  $('btn-import-json').addEventListener('click', () => $('import-json-input').click());
  $('import-json-input').addEventListener('change', handleImportJsonFile);
  $('btn-reset-state').addEventListener('click', handleResetState);

  // Modais
  $('btn-cancel-from-receipt-modal').addEventListener('click', () => {
    const targetId = activeReceiptModalColleagueId;
    const targetExtraId = activeReceiptModalExtraId;
    closeReceiptModal();
    if (targetId) openCancelCompanionModal(targetId, targetExtraId);
  });
  $('btn-close-receipt-modal').addEventListener('click', closeReceiptModal);
  $('btn-close-receipt-modal-footer').addEventListener('click', closeReceiptModal);
  $('receipt-modal').addEventListener('click', (e) => {
    if (e.target === $('receipt-modal')) closeReceiptModal();
  });

  // Acompanhantes extras (área do colaborador)
  $('btn-open-extra-companion-modal')?.addEventListener('click', openExtraCompanionModal);
  $('extra-companion-form')?.addEventListener('submit', handleReserveExtraCompanion);
  $('btn-close-extra-modal')?.addEventListener('click', closeExtraCompanionModal);
  $('btn-cancel-extra-modal')?.addEventListener('click', closeExtraCompanionModal);
  $('extra-companion-modal')?.addEventListener('click', (e) => {
    if (e.target === $('extra-companion-modal')) closeExtraCompanionModal();
  });
  $('extra-companions-list')?.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('button[data-extra-copy-pix]');
    if (copyBtn) {
      const code = copyBtn.dataset.extraCopyPix || '';
      if (code) {
        try {
          await navigator.clipboard.writeText(code);
          showToast('Pix Copia e Cola copiado!', 'success');
        } catch {
          showToast('Não foi possível copiar o código Pix automaticamente.', 'warning');
        }
      }
      return;
    }

    const viewBtn = e.target.closest('button[data-extra-view-receipt]');
    if (viewBtn) {
      const colleague = appState.colleagues.find((c) => c.id === currentColleagueId);
      const extra = colleague?.extraCompanions?.find((ec) => ec.id === viewBtn.dataset.extraViewReceipt);
      if (extra?.receipt) {
        openReceiptModal(extra.receipt, `${extra.name} (Extra)`);
      }
    }
  });
  $('extra-companions-list')?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-extra-upload-id]');
    if (!input) return;
    const extraId = input.dataset.extraUploadId;
    const file = input.files?.[0];
    input.value = '';
    if (extraId && file) {
      handleAttachExtraCompanionReceipt(extraId, file);
    }
  });

  $('btn-close-edit-modal').addEventListener('click', closeEditGuestModal);
  $('btn-cancel-edit-modal').addEventListener('click', closeEditGuestModal);
  $('edit-guest-modal').addEventListener('click', (e) => {
    if (e.target === $('edit-guest-modal')) closeEditGuestModal();
  });
  $('edit-guest-attendance').addEventListener('change', syncEditGuestModalFields);
  $('edit-guest-has-companion').addEventListener('change', syncEditGuestModalFields);
  $('org-edit-guest-form').addEventListener('submit', handleEditGuestModalSubmit);

  $('btn-close-cancel-modal').addEventListener('click', closeCancelCompanionModal);
  $('btn-abort-cancel-modal').addEventListener('click', closeCancelCompanionModal);
  $('cancel-companion-modal').addEventListener('click', (e) => {
    if (e.target === $('cancel-companion-modal')) closeCancelCompanionModal();
  });
  $('org-cancel-companion-form').addEventListener('submit', handleCancelCompanionSubmit);

  $('btn-close-email-modal').addEventListener('click', closeEmailNoticeModal);
  $('btn-close-email-modal-footer').addEventListener('click', closeEmailNoticeModal);
  $('email-notice-modal').addEventListener('click', (e) => {
    if (e.target === $('email-notice-modal')) closeEmailNoticeModal();
  });
  $('btn-copy-email-body').addEventListener('click', async () => {
    const text = `${$('email-notice-subject').value}\n\n${$('email-notice-body').value}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Texto do e-mail copiado!', 'success');
    } catch {
      $('email-notice-body').select();
      document.execCommand('copy');
      showToast('Texto do e-mail copiado!', 'success');
    }
  });

  $('btn-close-finalize-modal').addEventListener('click', () => closeFinalizeConfirmModal());
  $('btn-cancel-finalize-modal').addEventListener('click', () => closeFinalizeConfirmModal());
  $('btn-confirm-finalize-modal').addEventListener('click', executeFinalizeRsvp);
  $('finalize-confirm-modal').addEventListener('click', (e) => {
    if (e.target === $('finalize-confirm-modal')) closeFinalizeConfirmModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAwardsVoteModal();
      closeFinalizeConfirmModal();
      closeExtraCompanionModal();
      closeReceiptModal();
      closeEditGuestModal();
      closeCancelCompanionModal();
      closeEmailNoticeModal();
    }
  });

  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      appState = loadLocalState();
      renderAll();
    }
  });
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
function init() {
  bindEvents();
  const activeColleague = getActiveColleague();
  if (activeColleague) {
    populateColleagueFormFromState(activeColleague);
  }
  renderAll();
  initialRemoteSyncPromise = syncFromRemoteIfConfigured(true).finally(() => {
    initialRemoteSyncPromise = null;
    runAsyncExtraExpirationCheck();
  });
}

init();
