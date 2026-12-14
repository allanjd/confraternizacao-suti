/**
 * Camada de persistência híbrida:
 * 1) LocalStorage (nativo, instantâneo, sincronizado entre abas via evento 'storage')
 * 2) Google Apps Script Web App (Google Sheets + Drive + MailApp OTP) quando configurado pelo organizador.
 */

import { DEFAULT_CONFIG, SESSION_STORAGE_KEY, STORAGE_KEY, createInitialState } from './constants.js';
import { validateAndNormalizeImportedState } from './business.js';

const LEGACY_PLACEHOLDER_DATE = 'Sexta-feira, 18 de Dezembro · 19h00';
const LEGACY_PLACEHOLDER_LOCATION = 'Espaço de Eventos · Cuiabá - MT';

/**
 * Carrega o estado salvo no localStorage ou cria o estado inicial limpo.
 * @returns {object}
 */
export function loadLocalState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const parsed = JSON.parse(raw);
    const validated = validateAndNormalizeImportedState(parsed);
    if (validated.ok) {
      const state = validated.state;
      let migrated = false;
      if (state.config.eventDate === LEGACY_PLACEHOLDER_DATE) {
        state.config.eventDate = DEFAULT_CONFIG.eventDate;
        migrated = true;
      }
      if (state.config.eventLocation === LEGACY_PLACEHOLDER_LOCATION) {
        state.config.eventLocation = DEFAULT_CONFIG.eventLocation;
        migrated = true;
      }
      if (!state.config.backendUrl && DEFAULT_CONFIG.backendUrl) {
        state.config.backendUrl = DEFAULT_CONFIG.backendUrl;
        migrated = true;
      }
      if (migrated) {
        saveLocalState(state);
      }
      return state;
    }
  } catch (err) {
    console.warn('Falha ao ler localStorage, restaurando estado inicial:', err);
  }
  return createInitialState();
}

/**
 * Salva o estado completo no localStorage.
 * @param {object} state
 * @returns {{ ok: boolean, error?: string }}
 */
export function saveLocalState(state) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        'Limite de armazenamento do navegador atingido (comprovantes muito grandes). Tente anexar uma imagem menor ou conecte o Google Sheets/Drive no Modo Organizador.',
    };
  }
}

/**
 * Salva sessão autenticada do colega na aba atual (sessionStorage).
 */
export function loadColleagueSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveColleagueSession(session) {
  try {
    if (!session) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignora falhas de sessionStorage em modos restritos
  }
}

/**
 * Cliente HTTP para o backend Google Apps Script (backend/Code.gs).
 * Usa text/plain e credentials: 'omit' para evitar preflight CORS e conflito de múltiplas contas Google.
 */
export async function callGasBackend(backendUrl, action, payload = {}) {
  const url = String(backendUrl || '').trim();
  if (!url) {
    return { ok: false, error: 'URL do Google Apps Script não configurada.' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 25000) : null;

  try {
    const response = await fetch(url, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, ...payload }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!response.ok) {
      return { ok: false, error: `Erro HTTP ${response.status} ao comunicar com o servidor.` };
    }

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ok: false,
        error:
          'O Apps Script retornou uma página HTML em vez de JSON. Verifique se a implantação está publicada com "Quem tem acesso: Qualquer pessoa".',
      };
    }

    if (!data || typeof data !== 'object') {
      return { ok: false, error: 'Resposta inválida do servidor Google Apps Script.' };
    }
    return data;
  } catch (err) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        error: 'Tempo limite esgotado ao aguardar resposta do Google Apps Script. Tente novamente.',
      };
    }
    return {
      ok: false,
      error: `Não foi possível conectar ao Google Apps Script (${err.message || err}). Verifique em Implantar > Gerenciar implantações se "Quem tem acesso" está definido como "Qualquer pessoa".`,
    };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

/**
 * Sincroniza estado completo a partir do Google Apps Script (leitura pública).
 */
export async function fetchRemoteState(backendUrl) {
  const res = await callGasBackend(backendUrl, 'getState');
  if (!res.ok) return res;
  const validated = validateAndNormalizeImportedState(res.state);
  if (!validated.ok) return validated;
  return { ok: true, state: validated.state };
}

/**
 * Solicita envio de código OTP (6 dígitos) para o e-mail institucional via GAS MailApp.
 */
export async function requestEmailOtp(backendUrl, email) {
  return callGasBackend(backendUrl, 'requestOtp', { email });
}

/**
 * Valida código OTP enviado por e-mail e obtém token de sessão autenticado.
 */
export async function verifyEmailOtp(backendUrl, email, code) {
  return callGasBackend(backendUrl, 'verifyOtp', { email, code });
}

/**
 * Envia confirmação/auto-save de presença do colaborador (com comprovante opcional para upload no Drive).
 */
export async function submitRemoteRsvp(backendUrl, { email, sessionToken, rsvp, autoSave = false }) {
  return callGasBackend(backendUrl, 'submitRsvp', { email, sessionToken, rsvp, autoSave });
}

/**
 * Finaliza a resposta do colaborador no backend GAS (trava edições futuras).
 */
export async function finalizeRemoteRsvp(backendUrl, { email, sessionToken }) {
  return callGasBackend(backendUrl, 'finalizeRsvp', { email, sessionToken });
}

/**
 * Substitui o comprovante de um acompanhante cancelado no backend GAS (upload no Drive + reconfirmação).
 */
export async function replaceRemoteReceipt(backendUrl, { email, sessionToken, receipt }) {
  return callGasBackend(backendUrl, 'replaceReceipt', { email, sessionToken, receipt });
}

/**
 * Registra desistência ("Não vou") do colaborador no backend GAS, mesmo após finalizar, liberando sua vaga.
 */
export async function withdrawRemoteAttendance(backendUrl, { email, sessionToken }) {
  return callGasBackend(backendUrl, 'withdrawAttendance', { email, sessionToken });
}

/**
 * Registra voto anônimo em uma categoria no SUTI AWARDS (backend GAS).
 */
export async function castRemoteAwardsVote(backendUrl, { email, sessionToken, categoryId, nomineeId }) {
  return callGasBackend(backendUrl, 'castAwardsVote', { email, sessionToken, categoryId, nomineeId });
}

/**
 * Busca apenas os timestamps das categorias em que o colaborador já votou (voto anônimo).
 */
export async function fetchRemoteMyAwardsParticipation(backendUrl, { email, sessionToken }) {
  return callGasBackend(backendUrl, 'getMyAwardsParticipation', { email, sessionToken });
}

/**
 * Reserva 1 vaga de acompanhante extra no backend GAS (com trava de cooldown e 35 vagas).
 */
export async function reserveRemoteExtraCompanion(backendUrl, { email, sessionToken, companionName }) {
  return callGasBackend(backendUrl, 'reserveExtraCompanion', {
    email,
    sessionToken,
    companionName,
    name: companionName,
  });
}

/**
 * Envia comprovante Pix de um acompanhante extra reservado (ou cancelado) no backend GAS.
 */
export async function attachRemoteExtraCompanionReceipt(backendUrl, { email, sessionToken, extraId, receipt }) {
  return callGasBackend(backendUrl, 'attachExtraCompanionReceipt', { email, sessionToken, extraId, receipt });
}

/**
 * Dispara checagem no servidor para expirar reservas extras sem comprovante há mais de 1 hora.
 */
export async function expireRemotePendingExtras(backendUrl) {
  return callGasBackend(backendUrl, 'expirePendingExtras', {});
}

/**
 * Envia atualização administrativa do organizador (validada por PIN no backend GAS).
 */
export async function pushRemoteOrganizerAction(backendUrl, { pin, subAction, data }) {
  return callGasBackend(backendUrl, 'organizerAction', { pin, subAction, data });
}
