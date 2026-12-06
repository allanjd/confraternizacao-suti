/**
 * Backend compartilhado em tempo real — Confraternização da Equipe SUTI
 * Plataforma: Google Apps Script + Google Sheets + Google Drive + MailApp (OTP)
 *
 * Como publicar:
 * 1. Crie uma planilha no Google Sheets e abra Extensões > Apps Script.
 * 2. Cole todo este arquivo em Code.gs e salve.
 * 3. Clique em Implantar > Nova implantação > App da Web:
 *    - Executar como: Eu (organizador)
 *    - Quem tem acesso: Qualquer pessoa
 * 4. Copie a URL .../exec gerada e cole no Modo Organizador > Pix & Configurações.
 */

var MAX_CAPACITY = 35;
var COLLEAGUE_COUNT = 28;
var SHEET_GUESTS = 'Convidados';
var SHEET_CONFIG = 'Config';
var RECEIPTS_FOLDER_NAME = 'Comprovantes_Confraternizacao_SUTI';

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'Confraternização SUTI API',
    timestamp: new Date().toISOString(),
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var payload = JSON.parse(e.postData.contents || '{}');
    var action = payload.action;

    if (action === 'getState') {
      return jsonResponse({ ok: true, state: readStateFromSpreadsheet_() });
    }

    if (action === 'requestOtp') {
      return jsonResponse(handleRequestOtp_(payload.email));
    }

    if (action === 'verifyOtp') {
      return jsonResponse(handleVerifyOtp_(payload.email, payload.code));
    }

    // Operações de escrita usam trava atômica para garantir o limite rigoroso de 35 vagas
    lock.waitLock(15000);

    if (action === 'submitRsvp') {
      return jsonResponse(handleSubmitRsvp_(payload));
    }

    if (action === 'organizerAction') {
      return jsonResponse(handleOrganizerAction_(payload));
    }

    return jsonResponse({ ok: false, error: 'Ação desconhecida: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Erro no servidor: ' + err.message });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {}
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ---------------------------------------------------------------------------
// Inicialização e leitura da Planilha Google Sheets
// ---------------------------------------------------------------------------
function ensureSheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var guestsSheet = ss.getSheetByName(SHEET_GUESTS);
  var configSheet = ss.getSheetByName(SHEET_CONFIG);

  if (!configSheet) {
    configSheet = ss.insertSheet(SHEET_CONFIG);
    configSheet.appendRow(['Chave', 'Valor']);
    var defaults = [
      ['eventTitle', 'Confraternização da Equipe SUTI'],
      ['eventSubtitle', 'Lista oficial de presença e controle dinâmico de vagas'],
      ['eventDate', 'Sexta-feira, 18 de Dezembro · 19h00'],
      ['eventLocation', 'Espaço de Eventos · Cuiabá - MT'],
      ['organizerPin', '1234'],
      ['pixKey', 'confraternizacao.suti@exemplo.gov.br'],
      ['pixReceiverName', 'EQUIPE SUTI'],
      ['pixReceiverCity', 'CUIABA'],
      ['requireEmailOtp', 'true'],
    ];
    configSheet.getRange(2, 1, defaults.length, 2).setValues(defaults);
  }

  if (!guestsSheet) {
    guestsSheet = ss.insertSheet(SHEET_GUESTS);
    guestsSheet.appendRow([
      'ID',
      'TxID',
      'Nome',
      'Email',
      'Presenca',
      'TemAcompanhante',
      'NomeAcompanhante',
      'Pago',
      'SolicitadoEm',
      'ComprovanteNome',
      'ComprovanteTipo',
      'ComprovanteDriveUrl',
      'AtualizadoEm',
    ]);

    var rows = [];
    for (var i = 1; i <= COLLEAGUE_COUNT; i++) {
      var pad = i < 10 ? '0' + i : String(i);
      rows.push([
        i,
        'FESTA' + pad,
        'Colaborador SUTI ' + pad,
        'colaborador' + pad + '@suti.gov.br',
        'sem_resposta',
        false,
        '',
        false,
        '',
        '',
        '',
        '',
        '',
      ]);
    }
    guestsSheet.getRange(2, 1, rows.length, 13).setValues(rows);
  }

  return { guestsSheet: guestsSheet, configSheet: configSheet };
}

function readStateFromSpreadsheet_() {
  var sheets = ensureSheets_();
  var cfgValues = sheets.configSheet.getDataRange().getValues();
  var config = {
    eventTitle: 'Confraternização da Equipe SUTI',
    eventSubtitle: 'Lista oficial de presença e controle dinâmico de vagas',
    eventDate: 'Sexta-feira, 18 de Dezembro · 19h00',
    eventLocation: 'Espaço de Eventos · Cuiabá - MT',
    organizerPin: '1234',
    pixKey: '',
    pixReceiverName: 'EQUIPE SUTI',
    pixReceiverCity: 'CUIABA',
    backendUrl: '',
    requireEmailOtp: true,
  };

  for (var r = 1; r < cfgValues.length; r++) {
    var k = String(cfgValues[r][0] || '').trim();
    var v = cfgValues[r][1];
    if (k === 'requireEmailOtp') {
      config[k] = String(v).toLowerCase() === 'true' || v === true;
    } else if (k) {
      config[k] = String(v || '');
    }
  }

  var guestValues = sheets.guestsSheet.getDataRange().getValues();
  var colleagues = [];
  for (var i = 1; i < guestValues.length && colleagues.length < COLLEAGUE_COUNT; i++) {
    var row = guestValues[i];
    var id = Number(row[0]) || colleagues.length + 1;
    var pad = id < 10 ? '0' + id : String(id);
    var driveUrl = String(row[11] || '');
    var receiptName = String(row[9] || '');
    var receiptType = String(row[10] || '');

    colleagues.push({
      id: id,
      txId: String(row[1] || 'FESTA' + pad),
      name: String(row[2] || ''),
      email: String(row[3] || '').trim().toLowerCase(),
      attendance: String(row[4] || 'sem_resposta'),
      hasCompanion: row[5] === true || String(row[5]).toLowerCase() === 'true',
      companionName: String(row[6] || ''),
      companionPaid: row[7] === true || String(row[7]).toLowerCase() === 'true',
      companionRequestedAt: row[8] ? String(row[8]) : null,
      receipt:
        driveUrl || receiptName
          ? {
              name: receiptName || 'comprovante',
              type: receiptType || 'application/octet-stream',
              size: 0,
              dataUrl: null,
              driveUrl: driveUrl || null,
              uploadedAt: row[12] ? String(row[12]) : null,
            }
          : null,
      updatedAt: row[12] ? String(row[12]) : null,
    });
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    config: config,
    colleagues: colleagues,
  };
}

function writeColleaguesToSheet_(colleagues) {
  var sheets = ensureSheets_();
  var rows = colleagues.map(function (c) {
    return [
      c.id,
      c.txId,
      c.name,
      c.email,
      c.attendance,
      Boolean(c.hasCompanion),
      c.companionName || '',
      Boolean(c.companionPaid),
      c.companionRequestedAt || '',
      c.receipt ? c.receipt.name || '' : '',
      c.receipt ? c.receipt.type || '' : '',
      c.receipt ? c.receipt.driveUrl || '' : '',
      c.updatedAt || '',
    ];
  });
  sheets.guestsSheet.getRange(2, 1, rows.length, 13).setValues(rows);
}

function writeConfigToSheet_(config) {
  var sheets = ensureSheets_();
  var keys = [
    'eventTitle',
    'eventSubtitle',
    'eventDate',
    'eventLocation',
    'organizerPin',
    'pixKey',
    'pixReceiverName',
    'pixReceiverCity',
    'requireEmailOtp',
  ];
  var rows = keys.map(function (k) {
    return [k, k === 'requireEmailOtp' ? String(Boolean(config[k])) : String(config[k] || '')];
  });
  sheets.configSheet.getRange(2, 1, rows.length, 2).setValues(rows);
}

function computeOccupancy_(colleagues) {
  var confirmed = 0;
  var unanswered = 0;
  var paid = 0;
  for (var i = 0; i < colleagues.length; i++) {
    var c = colleagues[i];
    if (c.attendance === 'vou') confirmed++;
    else if (c.attendance !== 'nao_vou') unanswered++;
    if (c.attendance === 'vou' && c.hasCompanion && c.companionPaid) paid++;
  }
  return {
    occupied: confirmed + unanswered + paid,
    free: Math.max(0, MAX_CAPACITY - confirmed - unanswered - paid),
  };
}

// ---------------------------------------------------------------------------
// Autenticação OTP por E-mail Institucional (MailApp + CacheService)
// ---------------------------------------------------------------------------
function handleRequestOtp_(rawEmail) {
  var email = String(rawEmail || '').trim().toLowerCase();
  var state = readStateFromSpreadsheet_();
  var found = null;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      found = state.colleagues[i];
      break;
    }
  }
  if (!found) {
    return { ok: false, error: 'E-mail institucional não encontrado na lista oficial dos 28 colaboradores.' };
  }

  var code = String(Math.floor(100000 + Math.random() * 900000));
  var cache = CacheService.getScriptCache();
  cache.put('otp:' + email, code, 600); // 10 minutos

  MailApp.sendEmail({
    to: email,
    subject: 'Código de acesso (' + code + ') — ' + state.config.eventTitle,
    body:
      'Olá, ' +
      found.name +
      '!\n\nSeu código de verificação para confirmar presença na ' +
      state.config.eventTitle +
      ' é:\n\n' +
      code +
      '\n\nEste código expira em 10 minutos.\nIdentificador Pix individual: ' +
      found.txId,
  });

  return { ok: true };
}

function handleVerifyOtp_(rawEmail, rawCode) {
  var email = String(rawEmail || '').trim().toLowerCase();
  var code = String(rawCode || '').trim();
  var cache = CacheService.getScriptCache();
  var expected = cache.get('otp:' + email);

  if (!expected || expected !== code) {
    return { ok: false, error: 'Código OTP inválido ou expirado.' };
  }

  cache.remove('otp:' + email);
  var token = Utilities.getUuid();
  cache.put('session:' + email, token, 7200); // 2 horas
  return { ok: true, sessionToken: token };
}

// ---------------------------------------------------------------------------
// Upload de Comprovante para o Google Drive
// ---------------------------------------------------------------------------
function saveReceiptToDrive_(txId, receipt) {
  if (!receipt || !receipt.dataUrl) {
    return receipt;
  }
  var match = String(receipt.dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return receipt;

  var mimeType = match[1];
  var bytes = Utilities.base64Decode(match[2]);
  var ext = mimeType === 'application/pdf' ? '.pdf' : '.jpg';
  var fileName = txId + '_comprovante_' + new Date().getTime() + ext;

  var folders = DriveApp.getFoldersByName(RECEIPTS_FOLDER_NAME);
  var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(RECEIPTS_FOLDER_NAME);
  var file = folder.createFile(Utilities.newBlob(bytes, mimeType, fileName));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  return {
    name: receipt.name || fileName,
    type: mimeType,
    size: bytes.length,
    dataUrl: null,
    driveUrl: file.getUrl(),
    uploadedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Submissão do Colega (Atômica)
// ---------------------------------------------------------------------------
function handleSubmitRsvp_(payload) {
  var state = readStateFromSpreadsheet_();
  var email = String(payload.email || '').trim().toLowerCase();

  if (state.config.requireEmailOtp) {
    var cache = CacheService.getScriptCache();
    var validToken = cache.get('session:' + email);
    if (!validToken || validToken !== payload.sessionToken) {
      return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
    }
  }

  var idx = -1;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      idx = i;
      break;
    }
  }
  if (idx === -1) {
    return { ok: false, error: 'E-mail institucional não cadastrado.' };
  }

  var current = state.colleagues[idx];
  var rsvp = payload.rsvp || {};
  var nextAttendance = rsvp.attendance;
  if (nextAttendance !== 'vou' && nextAttendance !== 'nao_vou') {
    return { ok: false, error: 'Presença inválida.' };
  }

  var occBefore = computeOccupancy_(state.colleagues);
  if (current.attendance === 'nao_vou' && nextAttendance === 'vou' && occBefore.occupied >= MAX_CAPACITY) {
    return { ok: false, error: 'Capacidade máxima de 35 vagas já atingida.' };
  }

  var hasCompanion = nextAttendance === 'vou' && Boolean(rsvp.hasCompanion);
  var companionName = hasCompanion ? String(rsvp.companionName || '').trim() : '';
  var receipt = null;

  if (hasCompanion) {
    if (companionName.length < 3) {
      return { ok: false, error: 'Informe o nome completo do acompanhante.' };
    }
    if (!rsvp.receipt && !current.receipt) {
      return { ok: false, error: 'Comprovante de pagamento obrigatório.' };
    }
    receipt = rsvp.receipt && rsvp.receipt.dataUrl
      ? saveReceiptToDrive_(current.txId, rsvp.receipt)
      : current.receipt;
  }

  var now = new Date().toISOString();
  state.colleagues[idx] = {
    id: current.id,
    txId: current.txId,
    name: current.name,
    email: current.email,
    attendance: nextAttendance,
    hasCompanion: hasCompanion,
    companionName: companionName,
    companionPaid: hasCompanion ? Boolean(current.hasCompanion && current.companionPaid) : false,
    companionRequestedAt: hasCompanion ? current.companionRequestedAt || now : null,
    receipt: receipt,
    updatedAt: now,
  };

  if (computeOccupancy_(state.colleagues).occupied > MAX_CAPACITY) {
    return { ok: false, error: 'Operação bloqueada: excede 35 vagas.' };
  }

  writeColleaguesToSheet_(state.colleagues);
  return { ok: true, state: readStateFromSpreadsheet_() };
}

// ---------------------------------------------------------------------------
// Ações do Organizador (Validadas por PIN + Trava Atômica)
// ---------------------------------------------------------------------------
function handleOrganizerAction_(payload) {
  var state = readStateFromSpreadsheet_();
  if (String(payload.pin || '') !== String(state.config.organizerPin || '1234')) {
    return { ok: false, error: 'PIN do organizador incorreto.' };
  }

  var sub = payload.subAction;
  var data = payload.data || {};
  var now = new Date().toISOString();

  if (sub === 'setCompanionPaid') {
    var idx = -1;
    for (var i = 0; i < state.colleagues.length; i++) {
      if (state.colleagues[i].id === Number(data.colleagueId)) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return { ok: false, error: 'Colaborador não encontrado.' };

    var targetPaid = Boolean(data.markAsPaid);
    var occ = computeOccupancy_(state.colleagues);
    if (targetPaid && !state.colleagues[idx].companionPaid && occ.free <= 0) {
      return { ok: false, error: 'Bloqueado: 35/35 vagas ocupadas ou reservadas.' };
    }

    state.colleagues[idx].companionPaid = targetPaid;
    state.colleagues[idx].updatedAt = now;
    writeColleaguesToSheet_(state.colleagues);
    return { ok: true, state: readStateFromSpreadsheet_() };
  }

  if (sub === 'updateDirectory') {
    var updates = data.updates || [];
    if (updates.length !== COLLEAGUE_COUNT) {
      return { ok: false, error: 'A lista deve conter exatamente 28 colaboradores.' };
    }
    for (var j = 0; j < COLLEAGUE_COUNT; j++) {
      state.colleagues[j].name = String(updates[j].name || '').trim();
      state.colleagues[j].email = String(updates[j].email || '').trim().toLowerCase();
    }
    writeColleaguesToSheet_(state.colleagues);
    return { ok: true, state: readStateFromSpreadsheet_() };
  }

  if (sub === 'updateConfig') {
    writeConfigToSheet_(data.config || state.config);
    return { ok: true, state: readStateFromSpreadsheet_() };
  }

  if (sub === 'editColleagueRsvp') {
    var cIdx = -1;
    for (var k = 0; k < state.colleagues.length; k++) {
      if (state.colleagues[k].id === Number(data.colleagueId)) {
        cIdx = k;
        break;
      }
    }
    if (cIdx === -1) return { ok: false, error: 'Colaborador não encontrado.' };
    var cur = state.colleagues[cIdx];
    var occNow = computeOccupancy_(state.colleagues);
    if (cur.attendance === 'nao_vou' && data.attendance !== 'nao_vou' && occNow.occupied >= MAX_CAPACITY) {
      return { ok: false, error: 'Bloqueado: capacidade máxima de 35 vagas atingida.' };
    }
    cur.attendance = data.attendance;
    cur.hasCompanion = data.attendance === 'vou' && Boolean(data.hasCompanion);
    cur.companionName = cur.hasCompanion ? String(data.companionName || '').trim() : '';
    if (!cur.hasCompanion) {
      cur.companionPaid = false;
      cur.receipt = null;
    }
    cur.updatedAt = now;
    writeColleaguesToSheet_(state.colleagues);
    return { ok: true, state: readStateFromSpreadsheet_() };
  }

  return { ok: false, error: 'Subação administrativa desconhecida.' };
}
