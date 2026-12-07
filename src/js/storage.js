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
 * Extrai a URL do Google Apps Script passada via parâmetro ?api=... no link compartilhado.
 * Aceita apenas URLs HTTPS do Google Apps Script (script.google.com).
 * @returns {string}
 */
export function getBackendUrlFromQuery() {
  try {
    const params = new URLSearchParams(window.location.search);
    const api = String(params.get('api') || '').trim();
    if (/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(api)) {
      return api;
    }
  } catch {
    // Ignora ambiente sem window.location
  }
  return '';
}

/**
 * Carrega o estado salvo no localStorage ou cria o estado inicial limpo.
 * @returns {object}
 */
export function loadLocalState() {
  const queryBackendUrl = getBackendUrlFromQuery();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const fresh = createInitialState();
      if (queryBackendUrl) {
        fresh.config.backendUrl = queryBackendUrl;
        saveLocalState(fresh);
      }
      return fresh;
    }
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
      if (queryBackendUrl && state.config.backendUrl !== queryBackendUrl) {
        state.config.backendUrl = queryBackendUrl;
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
  const fallback = createInitialState();
  if (queryBackendUrl) fallback.config.backendUrl = queryBackendUrl;
  return fallback;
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
 * Usa text/plain no POST para evitar preflight CORS bloqueado no GAS Web App.
 */
export async function callGasBackend(backendUrl, action, payload = {}) {
  const url = String(backendUrl || '').trim();
  if (!url) {
    return { ok: false, error: 'URL do Google Apps Script não configurada.' };
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, ...payload }),
    });

    if (!response.ok) {
      return { ok: false, error: `Erro HTTP ${response.status} ao comunicar com o servidor.` };
    }

    const data = await response.json();
    if (!data || typeof data !== 'object') {
      return { ok: false, error: 'Resposta inválida do servidor Google Apps Script.' };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      error: `Não foi possível conectar ao Google Apps Script: ${err.message || err}`,
    };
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
 * Finaliza a resposta do colaborador no backend GAS (trava edições futuras + dispara e-mail de confirmação).
 */
export async function finalizeRemoteRsvp(backendUrl, { email, sessionToken }) {
  return callGasBackend(backendUrl, 'finalizeRsvp', { email, sessionToken });
}

/**
 * Envia atualização administrativa do organizador (validada por PIN no backend GAS).
 */
export async function pushRemoteOrganizerAction(backendUrl, { pin, subAction, data }) {
  return callGasBackend(backendUrl, 'organizerAction', { pin, subAction, data });
}
