/**
 * Controlador principal da aplicação web — Confraternização da Equipe SUTI.
 */

import {
  ATTENDANCE,
  COMPANION_PRICE,
  COMPANION_STATUS,
  MAX_CAPACITY,
  STORAGE_KEY,
  createInitialState,
} from './constants.js';
import {
  computeDashboardMetrics,
  findColleagueByEmail,
  getCompanionStatus,
  normalizeEmail,
  setCompanionPaymentStatus,
  updateColleagueRsvp,
  updateColleaguesDirectory,
  validateAndNormalizeImportedState,
} from './business.js';
import { generatePixBrCode, normalizePixText, validatePixBrCode } from './pix.js';
import { renderQrSvg } from './qr.js';
import { exportStateToCsv, parseBulkColleaguesText } from './csv.js';
import {
  fetchRemoteState,
  loadColleagueSession,
  loadLocalState,
  pushRemoteOrganizerAction,
  requestEmailOtp,
  saveColleagueSession,
  saveLocalState,
  submitRemoteRsvp,
  verifyEmailOtp,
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
let draftReceipt = null; // Comprovante em edição no formulário do colega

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
  }, 4200);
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
      return '<span class="status-badge badge-green">Pago</span>';
    case COMPANION_STATUS.AWAITING_PAYMENT:
      return '<span class="status-badge badge-yellow">Aguardando Pagamento</span>';
    case COMPANION_STATUS.WAITLIST:
      return '<span class="status-badge badge-red">Fila de Espera</span>';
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
    // Mantém URL configurada localmente caso o backend ainda não a retorne
    const merged = {
      ...res.state,
      config: {
        ...res.state.config,
        backendUrl: res.state.config.backendUrl || appState.config.backendUrl,
      },
    };
    saveLocalState(merged);
    appState = merged;
    renderAll();
    if (!silent) showToast('Dados sincronizados com a planilha Google Sheets!', 'success');
  } else if (!silent) {
    showToast(res.error || 'Não foi possível sincronizar com o servidor.', 'danger');
  }
}

// ---------------------------------------------------------------------------
// Renderização Global (Cabeçalho, Hero, Dashboard em Tempo Real)
// ---------------------------------------------------------------------------
function renderHeaderAndHero() {
  const cfg = appState.config;
  $('header-event-title').textContent = cfg.eventTitle;
  $('hero-title').textContent = cfg.eventTitle;
  $('hero-subtitle').textContent = cfg.eventSubtitle;
  $('hero-date').textContent = cfg.eventDate;
  $('hero-location').textContent = cfg.eventLocation;

  const syncEl = $('sync-indicator');
  const syncText = $('sync-indicator-text');
  if (hasRemoteBackend()) {
    syncEl.classList.add('is-remote');
    syncText.textContent = cfg.requireEmailOtp ? 'Google Sheets + OTP' : 'Google Sheets Online';
  } else {
    syncEl.classList.remove('is-remote');
    syncText.textContent = 'Modo Local';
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

  // Barra proporcional das 35 vagas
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

  $('panel-colleague').classList.toggle('is-hidden', !isColleague);
  $('panel-organizer').classList.toggle('is-hidden', isColleague);

  $('nav-tab-colleague').classList.toggle('is-active', isColleague);
  $('nav-tab-colleague').setAttribute('aria-pressed', String(isColleague));
  $('nav-tab-organizer').classList.toggle('is-active', !isColleague);
  $('nav-tab-organizer').setAttribute('aria-pressed', String(!isColleague));

  renderDashboard();

  if (!isColleague) {
    renderOrganizerView();
  } else {
    renderColleagueView();
  }
}

// ---------------------------------------------------------------------------
// Visão 1: Área do Colega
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

  $('colleague-avatar').textContent = getInitials(colleague.name);
  $('colleague-display-name').textContent = colleague.name;
  $('colleague-display-email').textContent = colleague.email;
  $('colleague-txid-badge').textContent = colleague.txId;

  const badgeEl = $('colleague-current-status-badge');
  badgeEl.className = 'status-badge';
  if (colleague.attendance === ATTENDANCE.YES) {
    badgeEl.classList.add('badge-green');
    badgeEl.textContent = 'Confirmado (Vou)';
  } else if (colleague.attendance === ATTENDANCE.NO) {
    badgeEl.classList.add('badge-red');
    badgeEl.textContent = 'Desistência (Não vou)';
  } else {
    badgeEl.classList.add('badge-yellow');
    badgeEl.textContent = 'Sem resposta';
  }

  // Preenche opções de presença conforme estado salvo (sem sobrescrever se usuário já está digitando?
  // Carregamos ao autenticar e ao salvar; aqui sincronizamos banners dinâmicos)
  $('colleague-last-updated').textContent = colleague.updatedAt
    ? `Última atualização: ${formatDateTime(colleague.updatedAt)}`
    : 'Nenhuma resposta enviada ainda';

  renderCompanionDynamicBanner(colleague, metrics);
  renderPixBlockForColleague(colleague);
  renderDraftReceiptUI();
}

function populateColleagueFormFromState(colleague) {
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
  setAlert($('colleague-rsvp-error'), '');
  syncColleagueFormVisibility();
  renderDraftReceiptUI();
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
      'Pagamento de R$ 45,00 confirmado pelo organizador! A vaga do seu acompanhante está garantida.';
  } else if (metrics.vagasLivresAcompanhantes > 0) {
    banner.classList.add('alert-warning');
    banner.textContent = `Existem ${metrics.vagasLivresAcompanhantes} ${
      metrics.vagasLivresAcompanhantes === 1 ? 'vaga livre' : 'vagas livres'
    } no momento. Ao anexar o comprovante e salvar, seu acompanhante ficará em "Aguardando Pagamento" até a confirmação do organizador.`;
  } else {
    banner.classList.add('alert-danger');
    banner.textContent =
      'Não há vagas livres para acompanhantes no momento. Seu acompanhante será registrado na "Fila de Espera" e liberado assim que surgir uma vaga.';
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

function renderDraftReceiptUI() {
  const bar = $('receipt-attached-bar');
  const dropzone = $('receipt-dropzone');
  if (draftReceipt) {
    bar.classList.remove('is-hidden');
    dropzone.classList.add('is-hidden');
    $('receipt-file-name').textContent = draftReceipt.name || 'Comprovante anexado';
    $('receipt-file-size').textContent = draftReceipt.size
      ? formatFileSize(draftReceipt.size)
      : 'Arquivo pronto para envio';
  } else {
    bar.classList.add('is-hidden');
    dropzone.classList.remove('is-hidden');
    $('receipt-file-input').value = '';
  }
}

/**
 * Lê e comprime (quando imagem grande) o comprovante de pagamento (PNG/JPG/WebP ou PDF).
 */
async function processReceiptFile(file) {
  if (!file) return;

  const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
  if (!allowedTypes.includes(file.type)) {
    showToast('Formato não suportado. Envie uma imagem (PNG, JPG, WebP) ou PDF.', 'danger');
    return;
  }

  const maxPdfSize = hasRemoteBackend() ? 5 * 1024 * 1024 : 1.5 * 1024 * 1024;
  if (file.type === 'application/pdf' && file.size > maxPdfSize) {
    showToast(
      `PDF muito grande (${formatFileSize(file.size)}). Limite máximo: ${formatFileSize(maxPdfSize)}.`,
      'danger'
    );
    return;
  }

  if (file.type === 'application/pdf') {
    const dataUrl = await readFileAsDataUrl(file);
    draftReceipt = {
      name: file.name,
      type: file.type,
      size: file.size,
      dataUrl,
      driveUrl: null,
      uploadedAt: new Date().toISOString(),
    };
    renderDraftReceiptUI();
    showToast('Comprovante PDF anexado!', 'success');
    return;
  }

  // Para imagens, redimensiona/comprime suavemente para manter o localStorage leve
  try {
    const rawDataUrl = await readFileAsDataUrl(file);
    const compressedUrl = await compressImageDataUrl(rawDataUrl, 1200, 0.82);
    draftReceipt = {
      name: file.name,
      type: 'image/jpeg',
      size: Math.round((compressedUrl.length * 3) / 4),
      dataUrl: compressedUrl,
      driveUrl: null,
      uploadedAt: new Date().toISOString(),
    };
    renderDraftReceiptUI();
    showToast('Comprovante de imagem anexado!', 'success');
  } catch {
    showToast('Não foi possível ler a imagem selecionada.', 'danger');
  }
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

  const rawEmail = $('colleague-email-input').value;
  const colleague = findColleagueByEmail(appState, rawEmail);

  if (!colleague) {
    setAlert(
      $('colleague-login-error'),
      'E-mail institucional não encontrado na lista oficial dos 28 colaboradores da equipe SUTI. Verifique a digitação ou solicite inclusão ao organizador.'
    );
    return;
  }

  // Se o backend Google Apps Script com OTP estiver ativo, envia código por e-mail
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

  // Autenticação direta validada contra a lista dos 28 e-mails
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

async function handleColleagueRsvpSubmit(event) {
  event.preventDefault();
  setAlert($('colleague-rsvp-error'), '');

  const colleague = getActiveColleague();
  if (!colleague) return;

  const selectedAttendance = $('rsvp-attendance-yes').checked
    ? ATTENDANCE.YES
    : $('rsvp-attendance-no').checked
      ? ATTENDANCE.NO
      : null;

  if (!selectedAttendance) {
    setAlert($('colleague-rsvp-error'), 'Selecione se você vai ("Sim, eu vou!") ou se não vai ("Não vou").');
    return;
  }

  // Aviso amigável se o colega já tinha acompanhante pago e marcou "Não vou"
  if (
    selectedAttendance === ATTENDANCE.NO &&
    colleague.hasCompanion &&
    colleague.companionPaid &&
    !window.confirm(
      'Seu acompanhante já consta como PAGO. Ao registrar "Não vou", sua vaga e a do acompanhante serão liberadas. Confirme com o organizador o estorno do Pix. Deseja continuar?'
    )
  ) {
    return;
  }

  const hasCompanion = selectedAttendance === ATTENDANCE.YES && $('companion-count-1').checked;
  const companionName = hasCompanion ? $('companion-name-input').value.trim() : '';

  const payload = {
    attendance: selectedAttendance,
    hasCompanion,
    companionName,
    receipt: hasCompanion ? draftReceipt : null,
  };

  const result = updateColleagueRsvp(appState, colleague.id, payload, {
    allowOrganizerBypassReceipt: false,
  });

  if (!result.ok) {
    setAlert($('colleague-rsvp-error'), result.error);
    return;
  }

  // Se conectado ao Google Apps Script, envia para o backend atômico primeiro
  if (hasRemoteBackend()) {
    const btn = $('btn-save-rsvp');
    btn.disabled = true;
    btn.textContent = 'Salvando na planilha...';
    const remoteRes = await submitRemoteRsvp(appState.config.backendUrl, {
      email: colleague.email,
      sessionToken: colleagueSession?.token || null,
      rsvp: payload,
    });
    btn.disabled = false;
    btn.textContent = 'Salvar Confirmação';

    if (!remoteRes.ok) {
      setAlert($('colleague-rsvp-error'), remoteRes.error || 'Falha ao salvar no servidor.');
      return;
    }

    if (remoteRes.state) {
      const validated = validateAndNormalizeImportedState(remoteRes.state);
      if (validated.ok) {
        commitState({
          ...validated.state,
          config: { ...validated.state.config, backendUrl: appState.config.backendUrl },
        });
      }
    } else {
      commitState(result.state);
    }
  } else {
    if (!commitState(result.state)) return;
  }

  const refreshed = getActiveColleague();
  if (refreshed) populateColleagueFormFromState(refreshed);

  if (selectedAttendance === ATTENDANCE.NO) {
    showToast('Desistência registrada. Sua vaga foi liberada automaticamente (+1 vaga para acompanhante).', 'warning');
  } else if (hasCompanion) {
    const statusLabel =
      result.companionStatus === COMPANION_STATUS.PAID
        ? 'Pago (vaga garantida)'
        : result.companionStatus === COMPANION_STATUS.WAITLIST
          ? 'Fila de Espera (lotação máxima atingida no momento)'
          : 'Aguardando Pagamento (comprovante encaminhado ao organizador)';
    showToast(`Presença confirmada! Status do acompanhante: ${statusLabel}.`, 'success');
  } else {
    showToast('Sua presença foi confirmada com sucesso (vaga isenta garantida)!', 'success');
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
  $('org-panel-export').classList.toggle('is-hidden', activeOrgTab !== 'export');

  if (activeOrgTab === 'guests') {
    renderOrganizerGuestsTable();
  } else if (activeOrgTab === 'directory') {
    renderOrganizerDirectoryEditor();
  } else if (activeOrgTab === 'settings') {
    populateSettingsForms();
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

    if (query) {
      const haystack = `${c.txId} ${c.name} ${c.email} ${c.companionName || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  $('org-table-count').textContent = `Exibindo ${filtered.length} de ${appState.colleagues.length} colaboradores · Arrecadado: ${formatCurrency(
    metrics.arrecadacaoConfirmada
  )}`;

  const guardNote = $('org-capacity-guard-note');
  if (metrics.capacidadeAtingida) {
    guardNote.innerHTML =
      '<span class="status-badge badge-red">Trava ativa: 35/35 vagas ocupadas — novos pagamentos bloqueados</span>';
  } else {
    guardNote.innerHTML = `<span class="status-badge badge-green">${metrics.vagasLivresAcompanhantes} ${
      metrics.vagasLivresAcompanhantes === 1 ? 'vaga disponível' : 'vagas disponíveis'
    } para confirmar pagamento</span>`;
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
      const companionHtml = hasCompanion
        ? `<strong>${escapeHtml(c.companionName)}</strong>${
            c.companionRequestedAt
              ? `<span class="companion-cell-time">Solicitado: ${escapeHtml(formatDateTime(c.companionRequestedAt))}</span>`
              : ''
          }`
        : '<span class="colleague-cell-email">—</span>';

      const receiptHtml = c.receipt
        ? `<button type="button" class="btn btn-outline btn-sm" data-action="view-receipt" data-id="${c.id}">Ver anexo</button>`
        : '<span class="colleague-cell-email">Sem anexo</span>';

      let payButtonHtml = '';
      if (hasCompanion) {
        if (c.companionPaid) {
          payButtonHtml = `<button type="button" class="btn btn-danger-outline btn-sm" data-action="toggle-paid" data-id="${c.id}" data-target="false">Estornar</button>`;
        } else {
          const disabled = metrics.vagasLivresAcompanhantes <= 0;
          const title = disabled
            ? 'Bloqueado: 35/35 vagas ocupadas ou reservadas'
            : 'Confirmar pagamento de R$ 45,00 e efetivar vaga';
          payButtonHtml = `<button type="button" class="btn btn-success btn-sm" data-action="toggle-paid" data-id="${c.id}" data-target="true" ${
            disabled ? 'disabled' : ''
          } title="${escapeHtml(title)}">Confirmar Pago</button>`;
        }
      }

      return `
        <tr>
          <td><span class="mono-pill">${escapeHtml(c.txId)}</span></td>
          <td>
            <div class="colleague-cell-name">${escapeHtml(c.name)}</div>
            <div class="colleague-cell-email">${escapeHtml(c.email)}</div>
          </td>
          <td>${getAttendanceBadgeHtml(c.attendance)}</td>
          <td>${companionHtml}</td>
          <td>${getCompanionBadgeHtml(compStatus)}</td>
          <td>${receiptHtml}</td>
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

async function handleTogglePaid(colleagueId, markAsPaid) {
  const res = setCompanionPaymentStatus(appState, colleagueId, markAsPaid);
  if (!res.ok) {
    showToast(res.error, 'danger');
    return;
  }

  if (hasRemoteBackend()) {
    const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'setCompanionPaid',
      data: { colleagueId, markAsPaid },
    });
    if (!remote.ok) {
      showToast(remote.error || 'Erro ao atualizar pagamento no Google Sheets.', 'danger');
      return;
    }
  }

  if (commitState(res.state)) {
    showToast(
      markAsPaid
        ? 'Pagamento confirmado ("Pago")! Vaga do acompanhante garantida.'
        : 'Pagamento estornado. A vaga foi liberada novamente.',
      markAsPaid ? 'success' : 'warning'
    );
  }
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
  $('cfg-organizer-pin').value = cfg.organizerPin || '1234';

  $('cfg-backend-url').value = cfg.backendUrl || '';
  $('cfg-require-otp').checked = Boolean(cfg.requireEmailOtp);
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
    showToast('O PIN do organizador deve ter pelo menos 4 caracteres.', 'danger');
    return;
  }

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
      organizerPin: newPin,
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
    showToast('Dados do evento e PIN atualizados!', 'success');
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
function openReceiptModal(receipt, titleSuffix = '') {
  if (!receipt) return;
  const modal = $('receipt-modal');
  const body = $('receipt-modal-body');
  const downloadBtn = $('receipt-modal-download');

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

  const res = updateColleagueRsvp(
    appState,
    colleagueId,
    { attendance, hasCompanion, companionName },
    { allowOrganizerBypassReceipt: true }
  );

  if (!res.ok) {
    setAlert($('edit-guest-error'), res.error);
    return;
  }

  if (hasRemoteBackend()) {
    const remote = await pushRemoteOrganizerAction(appState.config.backendUrl, {
      pin: appState.config.organizerPin,
      subAction: 'editColleagueRsvp',
      data: { colleagueId, attendance, hasCompanion, companionName },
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
// Renderização Completa & Registro de Eventos
// ---------------------------------------------------------------------------
function renderAll() {
  renderHeaderAndHero();
  renderDashboard();
  if (activeView === 'colleague') {
    renderColleagueView();
  } else {
    renderOrganizerView();
  }
}

function bindEvents() {
  // Navegação principal
  $('nav-tab-colleague').addEventListener('click', () => switchMainView('colleague'));
  $('nav-tab-organizer').addEventListener('click', () => switchMainView('organizer'));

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

  // Formulário RSVP do Colaborador
  $('rsvp-attendance-yes').addEventListener('change', syncColleagueFormVisibility);
  $('rsvp-attendance-no').addEventListener('change', syncColleagueFormVisibility);
  $('companion-count-0').addEventListener('change', syncColleagueFormVisibility);
  $('companion-count-1').addEventListener('change', syncColleagueFormVisibility);
  $('colleague-rsvp-form').addEventListener('submit', handleColleagueRsvpSubmit);
  $('btn-copy-pix').addEventListener('click', handleCopyPixCode);

  // Upload e drag-and-drop de comprovante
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
  $('btn-remove-my-receipt').addEventListener('click', () => {
    draftReceipt = null;
    renderDraftReceiptUI();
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

  // Delegação de eventos nas ações da tabela
  $('org-guests-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.action;

    if (action === 'toggle-paid') {
      handleTogglePaid(id, btn.dataset.target === 'true');
    } else if (action === 'view-receipt') {
      const colleague = appState.colleagues.find((c) => c.id === id);
      if (colleague?.receipt) {
        openReceiptModal(colleague.receipt, `${colleague.name} (${colleague.txId})`);
      }
    } else if (action === 'edit-guest') {
      openEditGuestModal(id);
    }
  });

  // Editor dos 28 colegas + importação em lote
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
  $('org-backend-settings-form').addEventListener('submit', handleSaveBackendSettings);
  $('btn-sync-from-backend').addEventListener('click', () => syncFromRemoteIfConfigured(false));

  // Exportação / Importação / Reset
  $('btn-export-csv').addEventListener('click', handleExportCsv);
  $('btn-export-json').addEventListener('click', handleExportJson);
  $('btn-import-json').addEventListener('click', () => $('import-json-input').click());
  $('import-json-input').addEventListener('change', handleImportJsonFile);
  $('btn-reset-state').addEventListener('click', handleResetState);

  // Modais
  $('btn-close-receipt-modal').addEventListener('click', closeReceiptModal);
  $('btn-close-receipt-modal-footer').addEventListener('click', closeReceiptModal);
  $('receipt-modal').addEventListener('click', (e) => {
    if (e.target === $('receipt-modal')) closeReceiptModal();
  });

  $('btn-close-edit-modal').addEventListener('click', closeEditGuestModal);
  $('btn-cancel-edit-modal').addEventListener('click', closeEditGuestModal);
  $('edit-guest-modal').addEventListener('click', (e) => {
    if (e.target === $('edit-guest-modal')) closeEditGuestModal();
  });
  $('edit-guest-attendance').addEventListener('change', syncEditGuestModalFields);
  $('edit-guest-has-companion').addEventListener('change', syncEditGuestModalFields);
  $('org-edit-guest-form').addEventListener('submit', handleEditGuestModalSubmit);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeReceiptModal();
      closeEditGuestModal();
    }
  });

  // Sincronização em tempo real entre múltiplas abas do navegador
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
  syncFromRemoteIfConfigured(true);
}

init();
