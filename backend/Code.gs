/**
 * Backend compartilhado em tempo real — Confraternização da Equipe SUTI
 * Plataforma: Google Apps Script + Google Sheets + Google Drive + MailApp (OTP e Notificações)
 *
 * Funcionalidades:
 * - Persistência compartilhada em Google Sheets + comprovantes no Google Drive.
 * - Trava atômica de 35 vagas com LockService.getScriptLock().
 * - Confirmação e bloqueio imediato da vaga do acompanhante ao subir comprovante (quando há vaga livre),
 *   com envio automático de e-mail de confirmação via MailApp.
 * - Cancelamento de vaga exclusivo do organizador (devolve +1 vaga), com envio automático de e-mail
 *   de cancelamento orientando o colaborador a entrar em contato para regularizar.
 * - Trava pós-finalização: após clicar em "Finalizar", apenas o organizador pode editar ou reabrir.
 */

var MAX_CAPACITY = 35;
var COLLEAGUE_COUNT = 28;
var SHEET_GUESTS = 'Convidados';
var SHEET_CONFIG = 'Config';
var SHEET_AWARDS_CATS = 'AwardsCategorias';
var SHEET_AWARDS_VOTES = 'AwardsVotos';
var RECEIPTS_FOLDER_NAME = 'Comprovantes_Confraternizacao_SUTI_HOMOLOG';

var DEFAULT_AWARDS_CATEGORIES_GS = [
  ['cat_1', '🔍', 'Troféu Google (Oráculo da SUTI)', 'Quando ninguém sabe onde está o erro, encontra a resposta em segundos.'],
  ['cat_2', '🧠', 'Troféu GPT (Superinteligência Nativa)', 'A prova viva de que nenhuma rede neural supera um cérebro afiado em plena operação.'],
  ['cat_3', '💬', 'Troféu WhatsApp (Mensageiro Sem Limites)', 'Mantém a equipe conectada, mesmo quando o grupo chega a 99+ mensagens!'],
  ['cat_4', '🛡️', 'Troféu Firewall (Guardião Supremo do GLPI)', 'Nenhuma demanda sem chamado aberto passa pela sua barreira.'],
  ['cat_5', '⚡', 'Troféu Processador (Núcleo Multi-Thread)', 'Roda dez projetos, três reuniões e um chamado crítico ao mesmo tempo sem travar.'],
  ['cat_6', '👻', 'Troféu Erro 404 (Entidade Fantasma)', 'Mestre do modo furtivo: some do radar e reaparece na hora certa, pronto para a missão.'],
  ['cat_7', '📞', 'Troféu Alô, SUTI? (Guardião do Ramal)', 'Sempre na linha de frente atendendo, orientando e resolvendo com agilidade no HelpDesk.'],
  ['cat_8', '⌨️', 'Troféu sudo Contestador (Especialista em Override)', 'Abre um pull request até para as ideias da chefia, com argumentos e espírito de equipe.'],
];

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'Confraternização SUTI API v4 (SUTI Awards)',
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

    if (action === 'getMyAwardsVotes') {
      return jsonResponse(handleGetMyAwardsVotes_(payload));
    }

    // Operações de escrita usam trava atômica para garantir integridade
    lock.waitLock(15000);

    if (action === 'submitRsvp') {
      return jsonResponse(handleSubmitRsvp_(payload));
    }

    if (action === 'finalizeRsvp') {
      return jsonResponse(handleFinalizeRsvp_(payload));
    }

    if (action === 'replaceReceipt') {
      return jsonResponse(handleReplaceReceipt_(payload));
    }

    if (action === 'withdrawAttendance') {
      return jsonResponse(handleWithdrawAttendance_(payload));
    }

    if (action === 'submitAwardsVotes') {
      return jsonResponse(handleSubmitAwardsVotes_(payload));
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
// Planilhas Google Sheets (17 colunas em Convidados)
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
      ['eventDate', 'Quinta-feira, 17/12'],
      ['eventLocation', 'Gourmet 02 · Residencial Parque Pantanal 3, Jd. Aclimação, Cuiabá'],
      ['organizerContact', 'Organização da Equipe SUTI'],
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
      'PagoConfirmado',
      'SolicitadoEm',
      'ComprovanteNome',
      'ComprovanteTipo',
      'ComprovanteDriveUrl',
      'AtualizadoEm',
      'Finalizado',
      'FinalizadoEm',
      'AcompCancelado',
      'MotivoCancelamento',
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
        false,
        '',
        false,
        '',
      ]);
    }
    guestsSheet.getRange(2, 1, rows.length, 17).setValues(rows);
  }

  var awardsCatsSheet = ss.getSheetByName(SHEET_AWARDS_CATS);
  if (!awardsCatsSheet) {
    awardsCatsSheet = ss.insertSheet(SHEET_AWARDS_CATS);
    awardsCatsSheet.appendRow(['ID', 'Emoji', 'Titulo', 'Descricao']);
    awardsCatsSheet.getRange(2, 1, DEFAULT_AWARDS_CATEGORIES_GS.length, 4).setValues(DEFAULT_AWARDS_CATEGORIES_GS);
  }

  var awardsVotesSheet = ss.getSheetByName(SHEET_AWARDS_VOTES);
  if (!awardsVotesSheet) {
    awardsVotesSheet = ss.insertSheet(SHEET_AWARDS_VOTES);
    awardsVotesSheet.appendRow(['VoterID', 'VoterEmail', 'Finalizado', 'FinalizadoEm', 'AtualizadoEm', 'VotosJSON']);
  }

  return {
    guestsSheet: guestsSheet,
    configSheet: configSheet,
    awardsCatsSheet: awardsCatsSheet,
    awardsVotesSheet: awardsVotesSheet,
  };
}

function readStateFromSpreadsheet_(options) {
  var opts = options || {};
  var includeAllAwardsVotes = Boolean(opts.includeAllAwardsVotes);
  var sheets = ensureSheets_();
  var cfgValues = sheets.configSheet.getDataRange().getValues();
  var config = {
    eventTitle: 'Confraternização da Equipe SUTI',
    eventSubtitle: 'Lista oficial de presença e controle dinâmico de vagas',
    eventDate: 'Quinta-feira, 17/12',
    eventLocation: 'Gourmet 02 · Residencial Parque Pantanal 3, Jd. Aclimação, Cuiabá',
    organizerContact: 'Organização da Equipe SUTI',
    organizerPin: '1234',
    pixKey: '',
    pixReceiverName: 'EQUIPE SUTI',
    pixReceiverCity: 'CUIABA',
    backendUrl: '',
    requireEmailOtp: true,
  };

  var awardsVotingOpen = true;
  var awardsResultsPublished = false;

  for (var r = 1; r < cfgValues.length; r++) {
    var k = String(cfgValues[r][0] || '').trim();
    var v = cfgValues[r][1];
    if (k === 'requireEmailOtp') {
      config[k] = String(v).toLowerCase() === 'true' || v === true;
    } else if (k === 'awardsVotingOpen') {
      awardsVotingOpen = String(v).toLowerCase() !== 'false' && v !== false;
    } else if (k === 'awardsResultsPublished') {
      awardsResultsPublished = String(v).toLowerCase() === 'true' || v === true;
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
      finalized: row[13] === true || String(row[13]).toLowerCase() === 'true',
      finalizedAt: row[14] ? String(row[14]) : null,
      companionCancelled: row[15] === true || String(row[15]).toLowerCase() === 'true',
      companionCancelReason: row[16] ? String(row[16]) : '',
    });
  }

  var catValues = sheets.awardsCatsSheet.getDataRange().getValues();
  var categories = [];
  for (var c = 1; c < catValues.length; c++) {
    var catId = String(catValues[c][0] || '').trim();
    var catTitle = String(catValues[c][2] || '').trim();
    if (!catId || !catTitle) continue;
    categories.push({
      id: catId,
      emoji: String(catValues[c][1] || '🏆').trim() || '🏆',
      title: catTitle,
      description: String(catValues[c][3] || '').trim(),
    });
  }

  var votesByVoter = {};
  if (includeAllAwardsVotes || awardsResultsPublished) {
    var voteValues = sheets.awardsVotesSheet.getDataRange().getValues();
    for (var vr = 1; vr < voteValues.length; vr++) {
      var vId = Number(voteValues[vr][0]);
      if (!vId) continue;
      var parsedChoices = {};
      try {
        parsedChoices = JSON.parse(String(voteValues[vr][5] || '{}')) || {};
      } catch (_) {
        parsedChoices = {};
      }
      votesByVoter[String(vId)] = {
        finalized: voteValues[vr][2] === true || String(voteValues[vr][2]).toLowerCase() === 'true',
        finalizedAt: voteValues[vr][3] ? String(voteValues[vr][3]) : null,
        updatedAt: voteValues[vr][4] ? String(voteValues[vr][4]) : null,
        choices: parsedChoices,
      };
    }
  }

  return {
    version: 2,
    updatedAt: new Date().toISOString(),
    config: config,
    colleagues: colleagues,
    awards: {
      votingOpen: awardsVotingOpen,
      resultsPublished: awardsResultsPublished,
      categories: categories,
      votesByVoter: votesByVoter,
    },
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
      Boolean(c.finalized),
      c.finalizedAt || '',
      Boolean(c.companionCancelled),
      c.companionCancelReason || '',
    ];
  });
  sheets.guestsSheet.getRange(2, 1, rows.length, 17).setValues(rows);
}

function writeConfigToSheet_(config) {
  var sheets = ensureSheets_();
  var keys = [
    'eventTitle',
    'eventSubtitle',
    'eventDate',
    'eventLocation',
    'organizerContact',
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
// Envio automático de e-mails de confirmação e cancelamento (MailApp)
// ---------------------------------------------------------------------------
function sendNotificationEmail_(type, colleague, config, reason) {
  try {
    var eventTitle = config.eventTitle || 'Confraternização da Equipe SUTI';
    var contact = config.organizerContact || 'Organização da Equipe SUTI';
    var subject = '';
    var body = '';

    if (type === 'cancellation') {
      subject = 'Atenção: Vaga de acompanhante cancelada — ' + eventTitle + ' (' + colleague.txId + ')';
      body =
        'Olá, ' +
        colleague.name +
        '!\n\n' +
        'Informamos que a vaga do seu acompanhante (' +
        (colleague.companionName || 'Acompanhante') +
        ') na ' +
        eventTitle +
        ' foi CANCELADA pela organização e retornou para a disponibilidade geral.\n' +
        'Motivo: ' +
        (reason || 'pendência na validação do comprovante de pagamento Pix.') +
        '\n\nIdentificador Pix (TxID): ' +
        colleague.txId +
        '\n\nPor favor, entre em contato com ' +
        contact +
        ' o quanto antes para verificar o ocorrido e regularizar sua situação.';
    } else {
      subject = 'Vaga confirmada — ' + eventTitle + ' (' + colleague.txId + ')';
      var statusMsg = colleague.hasCompanion
        ? colleague.companionPaid
          ? 'Sua vaga e a vaga do seu acompanhante (' + (colleague.companionName || 'Acompanhante') + ') estão CONFIRMADAS e bloqueadas!'
          : 'Sua presença está confirmada e o seu acompanhante está registrado na Fila de Espera.'
        : colleague.attendance === 'nao_vou'
          ? 'Registramos que você não poderá comparecer nesta edição.'
          : 'Sua presença (isenta) está CONFIRMADA!';

      body =
        'Olá, ' +
        colleague.name +
        '!\n\n' +
        statusMsg +
        '\n\nEvento: ' +
        eventTitle +
        '\nData/Horário: ' +
        (config.eventDate || '') +
        '\nLocal: ' +
        (config.eventLocation || '') +
        '\nIdentificador Pix (TxID): ' +
        colleague.txId +
        '\n\nCaso precise alterar qualquer informação após a finalização, entre em contato com ' +
        contact +
        '.';
    }

    MailApp.sendEmail({
      to: colleague.email,
      subject: subject,
      body: body,
    });
    return true;
  } catch (err) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Autenticação OTP por E-mail Institucional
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
  cache.put('otp:' + email, code, 600);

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
  cache.put('session:' + email, token, 7200);
  return { ok: true, sessionToken: token };
}

function validateColleagueSession_(state, email, sessionToken) {
  if (!state.config.requireEmailOtp) return true;
  var cache = CacheService.getScriptCache();
  var validToken = cache.get('session:' + email);
  return Boolean(validToken && validToken === sessionToken);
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
// Submissão / Auto-Save do Colaborador (Atômica)
// ---------------------------------------------------------------------------
function handleSubmitRsvp_(payload) {
  var state = readStateFromSpreadsheet_();
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var idx = -1;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return { ok: false, error: 'E-mail institucional não cadastrado.' };

  var current = state.colleagues[idx];
  if (current.finalized) {
    return {
      ok: false,
      error: 'Sua resposta já foi finalizada e não pode mais ser editada. Entre em contato com a organização.',
    };
  }

  var rsvp = payload.rsvp || {};
  var autoSave = Boolean(payload.autoSave);
  var nextAttendance = rsvp.attendance;
  if (nextAttendance !== 'vou' && nextAttendance !== 'nao_vou' && nextAttendance !== 'sem_resposta') {
    return { ok: false, error: 'Presença inválida.' };
  }

  if (current.hasCompanion && current.companionPaid) {
    if (nextAttendance !== 'vou' || rsvp.hasCompanion === false || rsvp.receipt === null) {
      return {
        ok: false,
        error: 'A vaga do acompanhante já está confirmada e bloqueada. Apenas a organização pode cancelar essa vaga.',
      };
    }
  }

  var occBefore = computeOccupancy_(state.colleagues);
  if (current.attendance === 'nao_vou' && nextAttendance !== 'nao_vou' && occBefore.occupied >= MAX_CAPACITY) {
    return { ok: false, error: 'Capacidade máxima de 35 vagas já atingida.' };
  }

  var hasCompanion = nextAttendance === 'vou' && Boolean(rsvp.hasCompanion);
  var companionName = hasCompanion ? String(rsvp.companionName || '').trim() : '';
  var receipt = null;
  var companionPaid = false;
  var companionCancelled = false;
  var companionCancelReason = '';
  var justConfirmed = false;

  if (hasCompanion) {
    if (!autoSave && companionName.length < 3) {
      return { ok: false, error: 'Informe o nome completo do acompanhante.' };
    }
    var hasIncomingReceipt = Boolean(rsvp.receipt && rsvp.receipt.dataUrl);
    receipt = hasIncomingReceipt ? saveReceiptToDrive_(current.txId, rsvp.receipt) : rsvp.receipt !== undefined ? rsvp.receipt : current.receipt;

    if (!autoSave && !receipt) {
      return { ok: false, error: 'Comprovante de pagamento obrigatório.' };
    }

    if (current.hasCompanion && current.companionPaid) {
      companionPaid = true;
    } else if (receipt && (hasIncomingReceipt || !current.companionCancelled)) {
      if (occBefore.free > 0) {
        companionPaid = true;
        justConfirmed = true;
      }
    } else {
      companionCancelled = Boolean(current.companionCancelled);
      companionCancelReason = current.companionCancelReason || '';
    }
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
    companionPaid: companionPaid,
    companionCancelled: companionCancelled,
    companionCancelReason: companionCancelReason,
    companionRequestedAt: hasCompanion ? current.companionRequestedAt || now : null,
    receipt: receipt,
    finalized: false,
    finalizedAt: null,
    updatedAt: now,
  };

  if (computeOccupancy_(state.colleagues).occupied > MAX_CAPACITY) {
    return { ok: false, error: 'Operação bloqueada: excede 35 vagas.' };
  }

  writeColleaguesToSheet_(state.colleagues);

  return { ok: true, justConfirmedCompanion: justConfirmed, state: readStateFromSpreadsheet_() };
}

// ---------------------------------------------------------------------------
// Finalização do Colaborador (Trava definitiva — sem envio de e-mail)
// ---------------------------------------------------------------------------
function handleFinalizeRsvp_(payload) {
  var state = readStateFromSpreadsheet_();
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var idx = -1;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return { ok: false, error: 'Colaborador não encontrado.' };

  var c = state.colleagues[idx];
  if (c.attendance !== 'vou' && c.attendance !== 'nao_vou') {
    return { ok: false, error: 'Selecione sua presença antes de finalizar.' };
  }
  if (c.attendance === 'vou' && c.hasCompanion) {
    if (!c.companionName || c.companionName.trim().length < 3) {
      return { ok: false, error: 'Informe o nome completo do acompanhante antes de finalizar.' };
    }
    if (!c.receipt) {
      return { ok: false, error: 'Anexe o comprovante de pagamento antes de finalizar.' };
    }
  }

  var now = new Date().toISOString();
  c.finalized = true;
  c.finalizedAt = now;
  c.updatedAt = now;
  writeColleaguesToSheet_(state.colleagues);

  return { ok: true, state: readStateFromSpreadsheet_() };
}

// ---------------------------------------------------------------------------
// Reenvio / Substituição de Comprovante após Cancelamento (Atômica)
// ---------------------------------------------------------------------------
function handleReplaceReceipt_(payload) {
  var state = readStateFromSpreadsheet_();
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var idx = -1;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return { ok: false, error: 'Colaborador não encontrado.' };

  var c = state.colleagues[idx];
  if (c.attendance !== 'vou' || !c.hasCompanion || !c.companionCancelled) {
    return {
      ok: false,
      error: 'O reenvio de comprovante só está disponível quando a vaga do acompanhante foi cancelada.',
    };
  }

  if (!payload.receipt || !payload.receipt.dataUrl) {
    return { ok: false, error: 'Envie um novo arquivo de comprovante válido (imagem ou PDF).' };
  }

  var occBefore = computeOccupancy_(state.colleagues);
  var canConfirmNow = occBefore.free > 0;
  var savedReceipt = saveReceiptToDrive_(c.txId, payload.receipt);
  var now = new Date().toISOString();

  c.receipt = savedReceipt;
  c.companionPaid = canConfirmNow;
  c.companionCancelled = false;
  c.companionCancelReason = '';
  c.companionRequestedAt = now;
  c.updatedAt = now;

  if (computeOccupancy_(state.colleagues).occupied > MAX_CAPACITY) {
    return { ok: false, error: 'Operação bloqueada: excede 35 vagas.' };
  }

  writeColleaguesToSheet_(state.colleagues);
  return { ok: true, justConfirmedCompanion: canConfirmNow, state: readStateFromSpreadsheet_() };
}

// ---------------------------------------------------------------------------
// Desistência do Colaborador (mesmo após Finalizar — libera a vaga imediatamente)
// ---------------------------------------------------------------------------
function handleWithdrawAttendance_(payload) {
  var state = readStateFromSpreadsheet_();
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var idx = -1;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return { ok: false, error: 'Colaborador não encontrado.' };

  var c = state.colleagues[idx];
  if (c.attendance === 'nao_vou') {
    return { ok: false, error: 'Sua desistência já está registrada.' };
  }

  var now = new Date().toISOString();
  c.attendance = 'nao_vou';
  c.hasCompanion = false;
  c.companionName = '';
  c.companionPaid = false;
  c.companionCancelled = false;
  c.companionCancelReason = '';
  c.companionRequestedAt = null;
  c.receipt = null;
  c.finalized = true;
  c.finalizedAt = c.finalizedAt || now;
  c.updatedAt = now;

  writeColleaguesToSheet_(state.colleagues);
  return { ok: true, state: readStateFromSpreadsheet_() };
}

// ---------------------------------------------------------------------------
// Ações do Organizador (Validadas por PIN + Trava Atômica + E-mail no cancelamento)
// ---------------------------------------------------------------------------
function handleOrganizerAction_(payload) {
  var state = readStateFromSpreadsheet_();
  if (String(payload.pin || '') !== String(state.config.organizerPin || '1234')) {
    return { ok: false, error: 'PIN ou senha do organizador incorretos.' };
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
    var reason = String(data.cancelReason || '').trim();
    var occ = computeOccupancy_(state.colleagues);
    if (targetPaid && !state.colleagues[idx].companionPaid && occ.free <= 0) {
      return { ok: false, error: 'Bloqueado: 35/35 vagas ocupadas ou reservadas.' };
    }

    state.colleagues[idx].companionPaid = targetPaid;
    state.colleagues[idx].companionCancelled = !targetPaid;
    state.colleagues[idx].companionCancelReason = targetPaid ? '' : reason;
    state.colleagues[idx].updatedAt = now;
    writeColleaguesToSheet_(state.colleagues);

    // Envia e-mail SOMENTE quando o organizador cancela a vaga do acompanhante
    var emailSent = false;
    if (!targetPaid) {
      emailSent = sendNotificationEmail_('cancellation', state.colleagues[idx], state.config, reason);
    }
    return { ok: true, emailSent: emailSent, state: readStateFromSpreadsheet_() };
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
      cur.companionCancelled = false;
      cur.companionCancelReason = '';
      cur.receipt = null;
    }
    if (data.finalized !== undefined) {
      cur.finalized = Boolean(data.finalized);
      cur.finalizedAt = cur.finalized ? cur.finalizedAt || now : null;
    }
    cur.updatedAt = now;
    writeColleaguesToSheet_(state.colleagues);
    return { ok: true, state: readStateFromSpreadsheet_() };
  }

  if (sub === 'getAwardsState') {
    return { ok: true, state: readStateFromSpreadsheet_({ includeAllAwardsVotes: true }) };
  }

  if (sub === 'updateAwardsSettings') {
    if (data.votingOpen !== undefined) {
      upsertConfigKey_('awardsVotingOpen', String(Boolean(data.votingOpen)));
    }
    if (data.resultsPublished !== undefined) {
      upsertConfigKey_('awardsResultsPublished', String(Boolean(data.resultsPublished)));
    }
    if (Array.isArray(data.categories) && data.categories.length > 0) {
      var sheets = ensureSheets_();
      var catSheet = sheets.awardsCatsSheet;
      catSheet.clearContents();
      catSheet.appendRow(['ID', 'Emoji', 'Titulo', 'Descricao']);
      var catRows = data.categories.map(function (c) {
        return [
          String(c.id || '').trim(),
          String(c.emoji || '🏆').trim() || '🏆',
          String(c.title || '').trim(),
          String(c.description || '').trim(),
        ];
      });
      catSheet.getRange(2, 1, catRows.length, 4).setValues(catRows);
    }
    return { ok: true, state: readStateFromSpreadsheet_({ includeAllAwardsVotes: true }) };
  }

  return { ok: false, error: 'Subação administrativa desconhecida.' };
}

function upsertConfigKey_(key, value) {
  var sheets = ensureSheets_();
  var cfgValues = sheets.configSheet.getDataRange().getValues();
  for (var r = 1; r < cfgValues.length; r++) {
    if (String(cfgValues[r][0] || '').trim() === key) {
      sheets.configSheet.getRange(r + 1, 2).setValue(String(value));
      return;
    }
  }
  sheets.configSheet.appendRow([key, String(value)]);
}

function handleGetMyAwardsVotes_(payload) {
  var state = readStateFromSpreadsheet_({ includeAllAwardsVotes: true });
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var voter = null;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      voter = state.colleagues[i];
      break;
    }
  }
  if (!voter) return { ok: false, error: 'Colaborador não encontrado.' };

  var rec = state.awards.votesByVoter[String(voter.id)] || {
    finalized: false,
    finalizedAt: null,
    updatedAt: null,
    choices: {},
  };

  return { ok: true, voterRecord: rec };
}

function handleSubmitAwardsVotes_(payload) {
  var state = readStateFromSpreadsheet_({ includeAllAwardsVotes: true });
  var email = String(payload.email || '').trim().toLowerCase();

  if (!validateColleagueSession_(state, email, payload.sessionToken)) {
    return { ok: false, error: 'Sessão expirada. Solicite um novo código OTP por e-mail.' };
  }

  var voter = null;
  for (var i = 0; i < state.colleagues.length; i++) {
    if (state.colleagues[i].email === email) {
      voter = state.colleagues[i];
      break;
    }
  }
  if (!voter) return { ok: false, error: 'Colaborador não encontrado.' };

  if (!state.awards.votingOpen) {
    return { ok: false, error: 'A votação do SUTI AWARDS está encerrada pela organização.' };
  }

  var existing = state.awards.votesByVoter[String(voter.id)];
  if (existing && existing.finalized) {
    return { ok: false, error: 'Seus votos no SUTI AWARDS já foram finalizados e não podem mais ser alterados.' };
  }

  var validCats = {};
  for (var c = 0; c < state.awards.categories.length; c++) {
    validCats[state.awards.categories[c].id] = true;
  }
  var validColleagues = {};
  for (var j = 0; j < state.colleagues.length; j++) {
    validColleagues[state.colleagues[j].id] = true;
  }

  var rawChoices = payload.choices || {};
  var nextChoices = {};
  for (var catId in rawChoices) {
    if (!Object.prototype.hasOwnProperty.call(rawChoices, catId)) continue;
    if (!validCats[catId]) continue;
    var nomId = Number(rawChoices[catId]);
    if (!nomId || !validColleagues[nomId]) continue;
    if (nomId === voter.id) {
      return { ok: false, error: 'Você não pode votar em si mesmo! Escolha um colega da equipe.' };
    }
    nextChoices[catId] = nomId;
  }

  var finalize = Boolean(payload.finalize);
  if (finalize) {
    for (var k = 0; k < state.awards.categories.length; k++) {
      var reqCat = state.awards.categories[k];
      if (!nextChoices[reqCat.id]) {
        return { ok: false, error: 'Vote em todas as categorias antes de finalizar (falta: ' + reqCat.title + ').' };
      }
    }
  }

  var now = new Date().toISOString();
  var voterRecord = {
    finalized: finalize,
    finalizedAt: finalize ? now : null,
    updatedAt: now,
    choices: nextChoices,
  };

  var sheets = ensureSheets_();
  var voteValues = sheets.awardsVotesSheet.getDataRange().getValues();
  var targetRow = -1;
  for (var vr = 1; vr < voteValues.length; vr++) {
    if (Number(voteValues[vr][0]) === voter.id) {
      targetRow = vr + 1;
      break;
    }
  }

  var rowData = [
    voter.id,
    voter.email,
    finalize,
    finalize ? now : '',
    now,
    JSON.stringify(nextChoices),
  ];

  if (targetRow > 0) {
    sheets.awardsVotesSheet.getRange(targetRow, 1, 1, 6).setValues([rowData]);
  } else {
    sheets.awardsVotesSheet.appendRow(rowData);
  }

  return {
    ok: true,
    voterRecord: voterRecord,
    state: readStateFromSpreadsheet_(),
  };
}
