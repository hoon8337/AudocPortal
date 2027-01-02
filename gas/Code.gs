/**
 * AuDoc 통합 공유폴더 포털 — Google Apps Script 백엔드 (Code.gs)
 *
 * v5.4: 계정 정지/차단(password.csv 14열) 즉시 차단 및 활성 세션 강제 종료 지원
 * v6.7.4: 기존 v6.7.3(CI/CD 드라이브 자동업로드) 보존 + 캠프로 구버전(v2.7.0 등) 계정 전환 시 이전 폴더 ID 안전 폴백 및 초기 세션 metaUpdatedMs 기록
 * v6.8.0: 오독포탈 웹·모바일·PC앱 구글 드라이브 OTA 자동 업데이트 API(checkPortalOtaUpdate, getPortalOtaPackage) 추가 (13.1.Patch_AuDocPortal 연동)
 * v6.8.1: 주기업 로고 동적 탐색 API(getCompanyLogo — 12.3. 로고 / 1.기업별로고 / 업체폴더 연동) 및 CloudServer 용어 보안 마스킹
 */

const CONFIG = {
  GOOGLE_CLIENT_ID: '350460207366-bskibraa35j73a1ugfen407o544tfmhk.apps.googleusercontent.com',
  PASSWORD_CSV_FILE_ID: '1rMh7CtJo5b3G4WHc51sI9eW4Zl-o-x7L',

  FOLDERS: {
    DEPLOY: '11TkJJhY2t-XL76nD7m9qahS9Gcux0dz9',        // 12-4.고객배포(다운로드)
    AUDOC_BUYERS: '1Ihh9SvkviB85xsq1bWbHDpxkY34m73qA',  // 1_1.AuDoc 구매업체
    PHOTO_SHARE: '1p2isDohLhGPl5HXnaHhqMiGY6TPtIwwq',   // 5.1.PHOTO(기업체)
    PATCH_PORTAL: '1_-yE5fd653lt36zk1SG7b1GZi3mYG4A4',  // 13.1.Patch_AuDocPortal
    PROGRAM_PORTAL: '1JxvrsuUz8Kha8Y_qX512fdyBrezKqL1m', // 10.Program > 12,AuDocPortal
    LOGO_ROOT: '1aJs8Uiwit85do1uvL6imksKXLlYXwNt3',      // 12.3. 로고
    LOGO_BY_COMPANY: '15g966Uxil2sJuFbLCwHngoTzVu4NhMaj', // 12.3. 로고 > 1.기업별로고
  },

  ADMIN_EMAILS: [
    'getstock2005@gmail.com',
  ],

  PORTAL_EXEC_URL: 'https://script.google.com/macros/s/AKfycbzl--brHEnxL5C4ibuTxVSHm1rf-Zsln83iZSwB9cSi--uVRp-YRIwD-1VwxEGdhkZ6/exec',
  PC_APP_FILE_ID: '',
  MOBILE_APK_FILE_ID: '',

  SESSION_TTL_SECONDS: 21600, // 6시간 (L1 캐시)
  PERSISTENT_SESSION_DAYS: 30, // 자동 로그인 유지 기간 (30일, PropertiesService L2)
  OTP_TTL_SECONDS: 300,       // 5분
  EDITABLE_EXTENSIONS: ['txt', 'csv', 'json', 'md', 'html', 'htm', 'css', 'js', 'xml', 'log', 'ini', 'yaml', 'yml', 'py'],
  MAX_TEXT_EDIT_BYTES: 2 * 1024 * 1024,
};


// ==================== 오독인증서버 활동관리 자동 기록 (v5.1) ====================
const AUTH_SERVER_ACTIVITY_URL = 'https://script.google.com/macros/s/AKfycbz74u4FyfmkkqxtWwmrdr2qPMoHWi_hyZTpydBv3A2Q2CVSZYksgPciFvTg7-1Y4yfZ/exec';

function reportPortalActivity_(session, activityType, targetName, itemCount, detail) {
  if (!AUTH_SERVER_ACTIVITY_URL) return;
  try {
    const uname = (session && session.email) ? String(session.email) : 'portal_user';
    const comp = (session && session.companyName) ? String(session.companyName) : '';
    UrlFetchApp.fetch(AUTH_SERVER_ACTIVITY_URL, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        action: 'record_activity',
        username: uname,
        main_company: comp,
        activity_type: String(activityType || 'other'),
        client_app: 'audoc_portal',
        target_name: String(targetName || ''),
        item_count: Number(itemCount || 1),
        detail: String(detail || '')
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    // 포털 본 기능에 영향 없도록 무중단 무시
  }
}

function doGet(e) {
  const template = HtmlService.createTemplateFromFile('index');
  template.clientId = CONFIG.GOOGLE_CLIENT_ID;
  template.portalUrl = CONFIG.PORTAL_EXEC_URL;
  template.pcAppDownloadUrl = CONFIG.PC_APP_FILE_ID ? ('https://drive.google.com/uc?export=download&id=' + CONFIG.PC_APP_FILE_ID) : '';
  template.mobileApkDownloadUrl = CONFIG.MOBILE_APK_FILE_ID ? ('https://drive.google.com/uc?export=download&id=' + CONFIG.MOBILE_APK_FILE_ID) : '';
  return template
    .evaluate()
    .setTitle('오독포탈')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    const action = body.action;
    let result;

    switch (action) {
      case 'requestEmailOtp':
        result = requestEmailOtp(body.email);
        break;
      case 'verifyEmailOtp':
        result = verifyEmailOtp(body.email, body.code, body.keepLoggedIn !== false);
        break;
      case 'loginWithIdToken':
        result = loginWithIdToken(body.idToken, body.keepLoggedIn !== false);
        break;
      case 'getSessionInfo':
        result = getSessionInfo(body.sessionToken);
        break;
      case 'logout':
        result = logoutSession(body.sessionToken);
        break;
      case 'listFolder':
        result = listFolder(body.sessionToken, body.rootKey, body.folderId);
        break;
      case 'searchInRoot':
        result = searchInRoot(body.sessionToken, body.rootKey, body.keyword);
        break;
      case 'getFileText':
        result = getFileText(body.sessionToken, body.fileId);
        break;
      case 'saveFileText':
        result = saveFileText(body.sessionToken, body.fileId, body.content);
        break;
      case 'uploadFile':
        result = uploadFile(body.sessionToken, body.folderId, body.fileName, body.mimeType, body.base64Data, body.replaceFileId);
        break;
      case 'renameItem':
        result = renameItem(body.sessionToken, body.itemId, body.isFolder, body.newName);
        break;
      case 'createFolder':
        result = createFolder(body.sessionToken, body.parentId, body.folderName);
        break;
      case 'trashItem':
        result = trashItem(body.sessionToken, body.itemId, body.isFolder);
        break;
      case 'batchTrashItems':
        result = batchTrashItems(body.sessionToken, body.items);
        break;
      case 'batchMoveItems':
        result = batchMoveItems(body.sessionToken, body.items, body.targetFolderId);
        break;
      case 'batchCopyItems':
        result = batchCopyItems(body.sessionToken, body.items, body.targetFolderId);
        break;
      case 'listSubfoldersForPicker':
        result = listSubfoldersForPicker(body.sessionToken, body.rootKey, body.folderId);
        break;
      case 'getDownloadData':
        result = getDownloadData(body.sessionToken, body.fileId);
        break;
      case 'getDownloadChunk':
        result = getDownloadChunk(body.sessionToken, body.fileId, body.offset, body.length);
        break;
      case 'getFastPreview':
        result = getFastPreview(body.sessionToken, body.fileId, body.maxWidth);
        break;
      case 'camproDriveProxy':
        result = camproDriveProxy(body.sessionToken, body.method, body.path, body.query, body.bodyJson, !!body.isBinary);
        break;
      case 'camproUploadSingle':
        result = camproUploadSingle(body.sessionToken, body.folderId, body.fileName, body.mimeType, body.base64Data);
        break;
      case 'camproUploadInit':
        result = camproUploadInit(body.sessionToken, body.folderId, body.fileName, body.mimeType, body.totalSize);
        break;
      case 'camproUploadChunk':
        result = camproUploadChunk(body.sessionToken, body.uploadId, body.offset, body.totalSize, body.base64Chunk);
        break;
      case 'checkCamproUpdate':
        result = checkCamproUpdate(body.currentVersion, body.builtinVersion);
        break;
      case 'getCamproOtaPackage':
        result = getCamproOtaPackage(body.version, !!body.acceptGzip);
        break;
      case 'checkPortalOtaUpdate':
        result = checkPortalOtaUpdate(body.currentVersion, !!body.force);
        break;
      case 'getPortalOtaPackage':
        result = getPortalOtaPackage(body.target, body.version, !!body.acceptGzip);
        break;
      case 'getCompanyLogo':
        result = getCompanyLogo(body.sessionToken, body.companyName);
        break;
      case 'listItemsForDownload':
        result = listItemsForDownload(body.sessionToken, body.items);
        break;
      case 'getFileBlobForZip':
        result = getFileBlobForZip(body.sessionToken, body.fileId);
        break;
      case 'getFilesBatchForZip':
        result = getFilesBatchForZip(body.sessionToken, body.files);
        break;
      case 'checkPcAppUpdate':
        result = checkPcAppUpdate(body.currentVersion);
        break;
      case 'downloadPatchChunk':
        result = downloadPatchChunk(body.fileId, body.offset, body.length);
        break;
      case 'ciInitDriveUpload':
        result = ciInitDriveUpload(body.deploySecret, body.target, body.fileName, body.mimeType);
        break;
      case 'getClientPortalInfo':
        result = getClientPortalInfo(body.token, body.pin);
        break;
      case 'downloadClientPortalFile':
        result = downloadClientPortalFile(body.token, body.pin, body.fileId);
        break;
      case 'getClientPortalFilesBatchForZip':
        result = getClientPortalFilesBatchForZip(body.token, body.pin, body.fileIds);
        break;
      case 'ensureSubfolderPath':
        result = ensureSubfolderPath(body.sessionToken, body.parentId, body.relativePath);
        break;
      default:
        throw new Error('지원하지 않는 요청입니다: ' + action);
    }

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, data: result }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: err.message || String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/* ============================================================================
 * 1. 인증 (이메일 6자리 OTP + Google ID Token) 및 password.csv 파싱
 * ============================================================================ */

function normalizeInputEmail_(rawEmail) {
  let email = String(rawEmail || '').trim().toLowerCase();
  if (email && email.indexOf('@') === -1 && /^[a-z0-9._+-]+$/.test(email)) {
    email = email + '@gmail.com';
  }
  return email;
}

function requestEmailOtp(rawEmail) {
  const email = normalizeInputEmail_(rawEmail);
  if (!email || email.indexOf('@') === -1) {
    throw new Error('올바른 CloudServer 이메일 주소 또는 아이디를 입력해 주세요.');
  }

  const isAdmin = CONFIG.ADMIN_EMAILS.indexOf(email) !== -1;
  const accountsMap = loadAllowedAccountsFromCsv_();
  if (!isAdmin && !accountsMap[email]) {
    throw new Error('등록되지 않은 CloudServer 계정입니다 (' + email + '). 관리자에게 등록을 요청하세요.');
  }
  if (!isAdmin && accountsMap[email] && accountsMap[email].suspended) {
    throw new Error('정지된 계정입니다 (' + email + '). 관리자에게 문의하세요.');
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));
  CacheService.getScriptCache().put('OTP_' + email, code, CONFIG.OTP_TTL_SECONDS);

  MailApp.sendEmail({
    to: email,
    subject: '[오독포탈] 로그인 인증번호: ' + code,
    body: '안녕하세요.\n\n오독포탈 로그인 인증번호는 [ ' + code + ' ] 입니다.\n5분 이내에 화면에 입력해 주세요.\n',
  });

  return { sent: true, email: email };
}

function verifyEmailOtp(rawEmail, rawCode, keepLoggedIn) {
  const email = normalizeInputEmail_(rawEmail);
  const code = String(rawCode || '').trim();
  if (!email || !code) {
    throw new Error('이메일과 인증번호 6자리를 모두 입력해 주세요.');
  }

  const cache = CacheService.getScriptCache();
  const saved = cache.get('OTP_' + email);
  if (!saved) throw new Error('인증번호가 만료되었습니다. 인증번호를 다시 요청해 주세요.');
  if (saved !== code) throw new Error('인증번호가 일치하지 않습니다.');

  cache.remove('OTP_' + email);
  return createSessionForEmail_(email, email.split('@')[0], '', keepLoggedIn !== false);
}

function loginWithIdToken(idToken, keepLoggedIn) {
  if (!idToken) throw new Error('CloudServer 인증 토큰이 없습니다.');
  const tokenInfoUrl = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken);
  const res = UrlFetchApp.fetch(tokenInfoUrl, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('CloudServer 계정 인증에 실패했습니다.');

  const payload = JSON.parse(res.getContentText());
  if (CONFIG.GOOGLE_CLIENT_ID && payload.aud !== CONFIG.GOOGLE_CLIENT_ID) {
    throw new Error('클라이언트 ID가 일치하지 않습니다.');
  }
  if (payload.email_verified !== 'true' && payload.email_verified !== true) {
    throw new Error('이메일 인증이 완료되지 않은 CloudServer 계정입니다.');
  }

  const email = String(payload.email || '').trim().toLowerCase();
  return createSessionForEmail_(email, payload.name || email.split('@')[0], payload.picture || '', keepLoggedIn !== false);
}

function createSessionForEmail_(email, displayName, picture, keepLoggedIn) {
  const isAdmin = CONFIG.ADMIN_EMAILS.indexOf(email) !== -1;
  const accountsMap = loadAllowedAccountsFromCsv_();
  const accountRecord = accountsMap[email];

  if (!isAdmin && !accountRecord) {
    throw new Error('등록되지 않은 CloudServer 계정입니다 (' + email + '). 관리자에게 계정 등록을 요청하세요.');
  }
  if (!isAdmin && accountRecord && accountRecord.suspended) {
    throw new Error('정지된 계정입니다 (' + email + '). 관리자에게 문의하세요.');
  }

  const rawCompanyName = accountRecord ? accountRecord.companyName : (isAdmin ? '관리자(전체)' : '');
  const companyName = String(rawCompanyName || '').replace(/\.lnk$/i, '').trim();
  const authMeta = readAuthMetaPortal_();
  const userScope = getEffectivePortalUserScope_(authMeta, email, isAdmin);
  const roots = resolveUserRoots_(companyName, isAdmin, userScope);
  let csvUpdatedMs = 0;
  try {
    csvUpdatedMs = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID).getLastUpdated().getTime();
  } catch (e) {}
  let metaUpdatedMs = 0;
  try {
    metaUpdatedMs = getAuthMetaUpdatedMs_();
  } catch (e) {}

  const sessionToken = Utilities.getUuid();
  const sessionData = {
    email: email,
    name: displayName,
    picture: picture,
    isAdmin: isAdmin,
    companyName: companyName,
    roots: roots,
    csvUpdatedMs: csvUpdatedMs,
    metaUpdatedMs: metaUpdatedMs,
    userScope: userScope,
    fileFilter: userScope ? { allowedExts: userScope.allowedExts || [], nameKeywords: userScope.nameKeywords || [] } : null,
    authPolicyVersion: 'v6.7.0',
    keepLoggedIn: keepLoggedIn !== false,
    createdAt: new Date().toISOString(),
  };

  CacheService.getScriptCache().put(
    'SESSION_' + sessionToken,
    JSON.stringify(sessionData),
    CONFIG.SESSION_TTL_SECONDS
  );
  if (keepLoggedIn !== false) {
    savePersistentSession_(sessionToken, sessionData);
  }

  reportPortalActivity_(sessionData, 'login', 'AuDoc 포털 로그인', 1, '이메일 인증 로그인 성공');
  return { sessionToken: sessionToken, user: sessionData };
}

function savePersistentSession_(sessionToken, sessionData) {
  try {
    const props = PropertiesService.getScriptProperties();
    const now = Date.now();
    const ttlMs = (CONFIG.PERSISTENT_SESSION_DAYS || 30) * 24 * 60 * 60 * 1000;
    const compact = {
      email: sessionData.email,
      name: sessionData.name,
      picture: sessionData.picture || '',
      isAdmin: !!sessionData.isAdmin,
      companyName: sessionData.companyName || '',
      expiresAt: now + ttlMs,
      keepLoggedIn: true
    };
    props.setProperty('PSESS_' + sessionToken, JSON.stringify(compact));
    // 만료된 오래된 영구 세션 정리 (속성 용량 보호)
    const all = props.getProperties();
    Object.keys(all).forEach(function (k) {
      if (k.indexOf('PSESS_') !== 0) return;
      try {
        const obj = JSON.parse(all[k]);
        if (!obj || !obj.expiresAt || obj.expiresAt < now) {
          props.deleteProperty(k);
        }
      } catch (err) {
        props.deleteProperty(k);
      }
    });
  } catch (e) {}
}

function removePersistentSession_(sessionToken) {
  if (!sessionToken) return;
  try {
    PropertiesService.getScriptProperties().deleteProperty('PSESS_' + sessionToken);
  } catch (e) {}
}

function logoutSession(sessionToken) {
  if (sessionToken) {
    try { CacheService.getScriptCache().remove('SESSION_' + sessionToken); } catch (e) {}
    removePersistentSession_(sessionToken);
  }
  return { loggedOut: true };
}

function getSessionInfo(sessionToken) {
  return { user: requireSession_(sessionToken) };
}

function isSuspendedStatus_(statusText) {
  const raw = String(statusText || '').trim();
  if (!raw) return false;
  const upper = raw.toUpperCase();
  return (
    raw.indexOf('정지') !== -1 ||
    raw.indexOf('차단') !== -1 ||
    raw.indexOf('해킹') !== -1 ||
    upper.indexOf('LOCK') !== -1 ||
    upper.indexOf('SUSPEND') !== -1 ||
    upper.indexOf('BLOCK') !== -1 ||
    upper.indexOf('BAN') !== -1
  );
}

function loadAllowedAccountsFromCsv_() {
  const file = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID);
  const blob = file.getBlob();

  let text = '';
  try {
    const utf8Text = blob.getDataAsString('UTF-8');
    text = (utf8Text.indexOf('\uFFFD') === -1) ? utf8Text : blob.getDataAsString('EUC-KR');
  } catch (e) {
    text = blob.getDataAsString('EUC-KR');
  }

  const rows = Utilities.parseCsv(text);
  const accounts = {};
  let afterIdHeader = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;

    const rawCol0 = String(row[0] || '').trim().toLowerCase();
    if (!rawCol0) continue;

    if (rawCol0 === 'id') {
      afterIdHeader = true;
      continue;
    }

    const companyName = row.length > 1 ? String(row[1] || '').trim() : '';
    const col2 = row.length > 2 ? String(row[2] || '').trim() : '';
    const securityStatus = row.length > 13 ? String(row[13] || '').trim() : '';
    const suspended = isSuspendedStatus_(securityStatus);

    if (rawCol0.indexOf('@') > 0 && rawCol0.indexOf('.') > rawCol0.indexOf('@')) {
      accounts[rawCol0] = {
        email: rawCol0,
        companyName: companyName,
        securityStatus: securityStatus,
        suspended: suspended,
      };
      continue;
    }

    if (afterIdHeader && !col2 && /^[a-z0-9._+-]{3,}$/.test(rawCol0)) {
      const fullEmail = rawCol0 + '@gmail.com';
      if (!accounts[fullEmail]) {
        accounts[fullEmail] = {
          email: fullEmail,
          companyName: companyName,
          securityStatus: securityStatus,
          suspended: suspended,
        };
      }
    }
  }
  return accounts;
}

function normalizePortalFolderPolicy_(rawFolder, fallbackVisible, fallbackRole, fallbackSubs, fallbackExts, fallbackKws) {
  const f = (rawFolder && typeof rawFolder === 'object') ? rawFolder : {};
  const visible = (typeof f.visible === 'boolean') ? f.visible : Boolean(fallbackVisible);
  const role = (String(f.role || fallbackRole || 'editor').trim().toLowerCase() === 'viewer') ? 'viewer' : 'editor';
  const rawSubs = Array.isArray(f.subCompanies) ? f.subCompanies : (Array.isArray(fallbackSubs) ? fallbackSubs : []);
  const subCompanies = [];
  rawSubs.forEach(function (s) {
    const t = String(s || '').trim();
    if (t && subCompanies.indexOf(t) === -1) subCompanies.push(t);
  });
  const rawExts = Array.isArray(f.allowedExts) ? f.allowedExts : (Array.isArray(fallbackExts) ? fallbackExts : []);
  const allowedExts = [];
  rawExts.forEach(function (x) {
    const t = String(x || '').trim().replace(/^\./, '').toLowerCase();
    if (t && allowedExts.indexOf(t) === -1) allowedExts.push(t);
  });
  const rawKws = Array.isArray(f.nameKeywords) ? f.nameKeywords : (Array.isArray(fallbackKws) ? fallbackKws : []);
  const nameKeywords = [];
  rawKws.forEach(function (k) {
    const t = String(k || '').trim();
    if (t && nameKeywords.indexOf(t) === -1) nameKeywords.push(t);
  });
  // 하위기업을 1개도 선택하지 않으면(미선택) 주기업 하위 전체 허용(신규 하위기업 자동 표시)
  const scopeMode = subCompanies.length > 0 ? 'sub_only' : 'all';
  return {
    visible: visible,
    role: role,
    scopeMode: scopeMode,
    subCompanies: subCompanies,
    allowedExts: allowedExts,
    nameKeywords: nameKeywords,
  };
}

function normalizePortalUserScope_(userScope) {
  if (!userScope || typeof userScope !== 'object' || userScope.enabled === false) {
    return {
      deploy: { visible: true, role: 'viewer', allowedExts: [] },
      buyer: { visible: true, role: 'editor', scopeMode: 'all', subCompanies: [], allowedExts: [], nameKeywords: [] },
      photo: { visible: true, role: 'editor', scopeMode: 'all', subCompanies: [], allowedExts: [], nameKeywords: [] },
    };
  }
  const legacyRole = (String(userScope.role || 'editor').trim().toLowerCase() === 'viewer') ? 'viewer' : 'editor';
  const legacySubs = (userScope.scopeMode === 'sub_only' && Array.isArray(userScope.subCompanies)) ? userScope.subCompanies : [];
  const legacyExts = Array.isArray(userScope.allowedExts) ? userScope.allowedExts : [];
  const legacyKws = Array.isArray(userScope.nameKeywords) ? userScope.nameKeywords : [];
  const legacyTabs = (Array.isArray(userScope.visibleTabs) && userScope.visibleTabs.length > 0)
    ? userScope.visibleTabs.map(function (t) { return String(t || '').trim().toLowerCase(); })
    : (userScope.hideDeploy ? ['buyer', 'photo'] : ['deploy', 'buyer', 'photo']);

  const deployVisible = (userScope.deploy && typeof userScope.deploy.visible === 'boolean')
    ? userScope.deploy.visible
    : (legacyTabs.indexOf('deploy') !== -1);
  const rawDeployExts = (userScope.deploy && Array.isArray(userScope.deploy.allowedExts)) ? userScope.deploy.allowedExts : [];
  const deployAllowedExts = [];
  rawDeployExts.forEach(function (x) {
    const t = String(x || '').trim().replace(/^\./, '').toLowerCase();
    if (t && deployAllowedExts.indexOf(t) === -1) deployAllowedExts.push(t);
  });

  const buyer = normalizePortalFolderPolicy_(
    userScope.buyer,
    legacyTabs.indexOf('buyer') !== -1,
    legacyRole,
    legacySubs,
    legacyExts,
    legacyKws
  );
  const photo = normalizePortalFolderPolicy_(
    userScope.photo,
    legacyTabs.indexOf('photo') !== -1,
    legacyRole,
    legacySubs,
    legacyExts,
    legacyKws
  );

  return {
    deploy: { visible: deployVisible, role: 'viewer', allowedExts: deployAllowedExts },
    buyer: buyer,
    photo: photo,
  };
}

function getFolderFileFilter_(session, rootKey) {
  if (!session || session.isAdmin) return null;
  const rk = String(rootKey || '').trim().toLowerCase();
  const r = (session.roots && session.roots[rk]) ? session.roots[rk] : null;
  if (r && r.fileFilter && typeof r.fileFilter === 'object') {
    const exts = Array.isArray(r.fileFilter.allowedExts) ? r.fileFilter.allowedExts : [];
    const kws = Array.isArray(r.fileFilter.nameKeywords) ? r.fileFilter.nameKeywords : [];
    if (exts.length > 0 || kws.length > 0) return r.fileFilter;
    return null;
  }
  if (rk === 'deploy') return null;
  return session.fileFilter || null;
}

function matchesAllowedExtsOnly_(fileName, allowedExts) {
  const exts = Array.isArray(allowedExts) ? allowedExts.filter(Boolean) : [];
  if (exts.length === 0) return true;
  const lower = String(fileName || '').trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : '';
  return exts.some(function (e) { return String(e || '').replace(/^\./, '').toLowerCase() === ext; });
}

function resolveUserRoots_(companyName, isAdmin, userScope) {
  const deployFolder = DriveApp.getFolderById(CONFIG.FOLDERS.DEPLOY);
  const buyersRoot = DriveApp.getFolderById(CONFIG.FOLDERS.AUDOC_BUYERS);
  const photoRoot = DriveApp.getFolderById(CONFIG.FOLDERS.PHOTO_SHARE);

  const norm = normalizePortalUserScope_(isAdmin ? null : userScope);
  const buyerPolicy = norm.buyer;
  const photoPolicy = norm.photo;
  const deployPolicy = norm.deploy;

  let buyerTarget = null;
  let photoTarget = null;
  let buyerAllowedSubIds = null;
  let photoAllowedSubIds = null;

  const isBuyerSubOnly = (!isAdmin && buyerPolicy.subCompanies.length > 0);
  const isPhotoSubOnly = (!isAdmin && photoPolicy.subCompanies.length > 0);

  if (isAdmin) {
    buyerTarget = buyersRoot;
    photoTarget = photoRoot;
  } else if (companyName) {
    buyerTarget = findCompanySubfolder_(buyersRoot, companyName);
    photoTarget = findCompanySubfolder_(photoRoot, companyName);

    // 주기업 공유폴더: 하위기업 선택 시에만 격리, 미선택(0개) 시 주기업 하위 전체(신규 하위기업 포함) 허용
    if (isBuyerSubOnly && buyerTarget) {
      const matchedBuyerSubs = [];
      buyerPolicy.subCompanies.forEach(function (subName) {
        const sf = findCompanySubfolder_(buyerTarget, subName);
        if (sf && matchedBuyerSubs.every(function (x) { return x.getId() !== sf.getId(); })) matchedBuyerSubs.push(sf);
      });
      if (matchedBuyerSubs.length === 1) {
        buyerTarget = matchedBuyerSubs[0];
      } else if (matchedBuyerSubs.length > 1) {
        buyerAllowedSubIds = matchedBuyerSubs.map(function (f) { return f.getId(); });
      } else {
        buyerTarget = null;
      }
    }

    // 사진공유폴더(포탈 사진탭 + 캠프로): 하위기업 선택 시에만 격리, 미선택(0개) 시 주기업 하위 전체(신규 하위기업 포함) 허용
    if (isPhotoSubOnly && photoTarget) {
      const matchedPhotoSubs = [];
      photoPolicy.subCompanies.forEach(function (subName) {
        const sf = findCompanySubfolder_(photoTarget, subName);
        if (sf && matchedPhotoSubs.every(function (x) { return x.getId() !== sf.getId(); })) matchedPhotoSubs.push(sf);
      });
      if (matchedPhotoSubs.length === 1) {
        photoTarget = matchedPhotoSubs[0];
      } else if (matchedPhotoSubs.length > 1) {
        photoAllowedSubIds = matchedPhotoSubs.map(function (f) { return f.getId(); });
      } else {
        photoTarget = null;
      }
    }
  }

  const showDeploy = isAdmin || deployPolicy.visible !== false;
  const showBuyer = isAdmin || buyerPolicy.visible !== false;
  const showPhoto = isAdmin || photoPolicy.visible !== false;

  const buyerLabel = isBuyerSubOnly
    ? buildSubCompanyDisplayLabel_(buyerTarget, buyerAllowedSubIds, buyerPolicy.subCompanies, '주기업 공유폴더')
    : '주기업 공유폴더';
  const photoLabel = isPhotoSubOnly
    ? buildSubCompanyDisplayLabel_(photoTarget, photoAllowedSubIds, photoPolicy.subCompanies, '사진공유폴더')
    : '사진공유폴더';

  return {
    deploy: {
      key: 'deploy',
      label: '배포폴더',
      folderId: showDeploy ? deployFolder.getId() : '',
      folderName: showDeploy ? deployFolder.getName() : '',
      canEdit: isAdmin, // 배포폴더는 일반 사용자 항상 다운로드 전용
      locked: !showDeploy,
      hidden: !showDeploy,
      fileFilter: isAdmin ? null : {
        allowedExts: (deployPolicy && Array.isArray(deployPolicy.allowedExts)) ? deployPolicy.allowedExts : [],
        nameKeywords: [],
      },
    },
    buyer: {
      key: 'buyer',
      label: buyerLabel,
      folderId: (showBuyer && buyerTarget) ? buyerTarget.getId() : '',
      folderName: (showBuyer && buyerTarget) ? buyerTarget.getName() : '',
      canEdit: showBuyer && !!buyerTarget && (isAdmin || buyerPolicy.role !== 'viewer'),
      locked: !showBuyer || !buyerTarget,
      hidden: !showBuyer,
      allowedSubFolderIds: showBuyer ? buyerAllowedSubIds : null,
      fileFilter: isAdmin ? null : {
        allowedExts: buyerPolicy.allowedExts || [],
        nameKeywords: buyerPolicy.nameKeywords || [],
      },
    },
    photo: {
      key: 'photo',
      label: photoLabel,
      folderId: (showPhoto && photoTarget) ? photoTarget.getId() : '',
      folderName: (showPhoto && photoTarget) ? photoTarget.getName() : '',
      canEdit: showPhoto && !!photoTarget && (isAdmin || photoPolicy.role !== 'viewer'),
      locked: !showPhoto || !photoTarget,
      hidden: !showPhoto,
      allowedSubFolderIds: showPhoto ? photoAllowedSubIds : null,
      fileFilter: isAdmin ? null : {
        allowedExts: photoPolicy.allowedExts || [],
        nameKeywords: photoPolicy.nameKeywords || [],
      },
    },
  };
}

function stripLeadingNumberPrefix_(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const cleaned = raw
    .replace(/^\s*\d+(?:[\-\.]\d+)*\s*[\.\,\-\_\)\]]+\s*/, '')
    .replace(/^\s*\d+\s+/, '')
    .trim();
  return cleaned || raw;
}

function buildSubCompanyDisplayLabel_(targetFolder, allowedSubIds, subCompanies, fallbackLabel) {
  const names = [];
  if (targetFolder && (!Array.isArray(allowedSubIds) || allowedSubIds.length === 0)) {
    const pure = stripLeadingNumberPrefix_(targetFolder.getName());
    if (pure) names.push(pure);
  } else if (Array.isArray(subCompanies) && subCompanies.length > 0) {
    subCompanies.forEach(function (s) {
      const pure = stripLeadingNumberPrefix_(s);
      if (pure && names.indexOf(pure) === -1) names.push(pure);
    });
  }
  if (names.length === 1) return names[0];
  if (names.length === 2) return names[0] + ' · ' + names[1];
  if (names.length > 2) return names[0] + ' 외 ' + (names.length - 1) + '개';
  return fallbackLabel || '공유폴더';
}

function findCompanySubfolder_(parentFolder, companyName) {
  const target = normalizeName_(companyName);
  if (!target) return null;

  // 1) Drive REST API v3로 일반 폴더 + 구글 드라이브 바로가기(.lnk / shortcut) 모두 조회 (공유 드라이브 포함)
  try {
    const parentId = parentFolder.getId();
    const q = "'" + parentId + "' in parents and trashed = false and (mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/vnd.google-apps.shortcut')";
    const fields = 'files(id,name,mimeType,shortcutDetails(targetId,targetMimeType))';
    const url = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q)
      + '&fields=' + encodeURIComponent(fields)
      + '&pageSize=500&supportsAllDrives=true&includeItemsFromAllDrives=true';
    const resp = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: driveApiHeaders_(),
      muteHttpExceptions: true,
    });
    if (resp.getResponseCode() === 200) {
      const parsed = JSON.parse(resp.getContentText());
      const items = parsed.files || [];
      let exactId = '';
      let partialId = '';
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        let resolvedId = it.id;
        if (it.mimeType === 'application/vnd.google-apps.shortcut') {
          const sd = it.shortcutDetails || {};
          if (sd.targetMimeType !== 'application/vnd.google-apps.folder' || !sd.targetId) continue;
          resolvedId = sd.targetId;
        }
        const fname = normalizeName_(it.name);
        if (!fname) continue;
        if (fname === target) {
          exactId = resolvedId;
          break;
        }
        if (fname.indexOf(target) !== -1 || target.indexOf(fname) !== -1) {
          if (!partialId) partialId = resolvedId;
        }
      }
      const matchedId = exactId || partialId;
      if (matchedId) return DriveApp.getFolderById(matchedId);
      return null;
    }
  } catch (e) {}

  // 2) 폴백: DriveApp 일반 폴더 순회
  const folders = parentFolder.getFolders();
  let partialMatch = null;
  while (folders.hasNext()) {
    const f = folders.next();
    const fname = normalizeName_(f.getName());
    if (fname === target) return f;
    if (fname.indexOf(target) !== -1 || target.indexOf(fname) !== -1) {
      if (!partialMatch) partialMatch = f;
    }
  }
  return partialMatch;
}

function normalizeName_(str) {
  return String(str || '')
    .replace(/\.lnk$/i, '')
    .replace(/^\d+[\.\-_\s]*/, '')
    .replace(/[\s\(\)\[\]주식회사㈜]/g, '')
    .toLowerCase();
}

/* ============================================================================
 * 2. 보안 검증 (password.csv 주기업 변경 즉시 반영)
 * ============================================================================ */

function requireSession_(sessionToken) {
  if (!sessionToken) throw new Error('로그인이 필요합니다.');
  const cache = CacheService.getScriptCache();
  const cacheKey = 'SESSION_' + sessionToken;
  let raw = cache.get(cacheKey);
  let session = null;
  let restoredFromPersistent = false;

  if (raw) {
    session = JSON.parse(raw);
  } else {
    // 6시간 L1 캐시가 만료되었더라도 30일 영구 세션(자동 로그인)이 유효하면 자동 복원
    try {
      const pRaw = PropertiesService.getScriptProperties().getProperty('PSESS_' + sessionToken);
      if (pRaw) {
        const pObj = JSON.parse(pRaw);
        if (pObj && pObj.email && pObj.expiresAt && Date.now() < pObj.expiresAt) {
          session = {
            email: pObj.email,
            name: pObj.name || pObj.email.split('@')[0],
            picture: pObj.picture || '',
            isAdmin: !!pObj.isAdmin,
            companyName: pObj.companyName || '',
            roots: null,
            csvUpdatedMs: 0,
            userScope: null,
            fileFilter: null,
            authPolicyVersion: '',
            keepLoggedIn: true,
            createdAt: new Date().toISOString()
          };
          restoredFromPersistent = true;
        } else {
          removePersistentSession_(sessionToken);
        }
      }
    } catch (e) {}
  }

  if (!session) throw new Error('세션이 만료되었습니다. 다시 로그인해 주세요.');

  // password.csv 또는 audoc_auth_meta.json 수정 시각을 45초 단기 캐싱하여 다운로드/청크 요청당 Drive API 왕복 제거
  try {
    let csvUpdatedMs = Number(cache.get('META_CSV_UPD_MS_V666') || 0);
    if (!csvUpdatedMs) {
      csvUpdatedMs = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID).getLastUpdated().getTime();
      try { cache.put('META_CSV_UPD_MS_V666', String(csvUpdatedMs), 45); } catch (_) {}
    }
    let metaUpdatedMs = Number(cache.get('META_AUTH_UPD_MS_V666') || -1);
    if (metaUpdatedMs < 0) {
      metaUpdatedMs = getAuthMetaUpdatedMs_();
      try { cache.put('META_AUTH_UPD_MS_V666', String(metaUpdatedMs), 45); } catch (_) {}
    }
    const needRefresh = restoredFromPersistent
      || session.authPolicyVersion !== 'v6.7.0'
      || !session.csvUpdatedMs
      || session.csvUpdatedMs !== csvUpdatedMs
      || session.metaUpdatedMs !== metaUpdatedMs
      || !session.roots;
    if (needRefresh) {
      const accountsMap = loadAllowedAccountsFromCsv_();
      const accountRecord = accountsMap[session.email];
      if (!session.isAdmin && !accountRecord) {
        cache.remove(cacheKey);
        removePersistentSession_(sessionToken);
        throw new Error('계정 권한이 변경되었거나 해제되었습니다. 세션이 종료되었으니 다시 로그인해 주세요.');
      }
      if (!session.isAdmin && accountRecord && accountRecord.suspended) {
        cache.remove(cacheKey);
        removePersistentSession_(sessionToken);
        throw new Error('정지된 계정입니다. 세션이 종료되었으니 관리자에게 문의하세요.');
      }
      const rawCompany = accountRecord ? accountRecord.companyName : (session.isAdmin ? '관리자(전체)' : '');
      const latestCompany = String(rawCompany || '').replace(/\.lnk$/i, '').trim();
      session.companyName = latestCompany;
      const latestAuthMeta = readAuthMetaPortal_();
      const latestScope = getEffectivePortalUserScope_(latestAuthMeta, session.email, session.isAdmin);
      session.userScope = latestScope;
      session.fileFilter = latestScope ? { allowedExts: latestScope.allowedExts || [], nameKeywords: latestScope.nameKeywords || [] } : null;
      session.roots = resolveUserRoots_(latestCompany, session.isAdmin, latestScope);
      session.csvUpdatedMs = csvUpdatedMs;
      session.metaUpdatedMs = metaUpdatedMs;
      session.authPolicyVersion = 'v6.7.0';
      cache.put(cacheKey, JSON.stringify(session), CONFIG.SESSION_TTL_SECONDS);
      if (session.keepLoggedIn) savePersistentSession_(sessionToken, session);
    }
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (
      msg.indexOf('계정 권한이 변경') !== -1 ||
      msg.indexOf('정지된 계정') !== -1 ||
      msg.indexOf('세션이 종료') !== -1
    ) {
      throw e;
    }
  }

  return session;
}

function isRootFolderId_(session, itemId) {
  if (!itemId) return false;
  return Object.keys(session.roots).some(function (k) {
    return session.roots[k].folderId && session.roots[k].folderId === itemId;
  });
}

/* ============================================================================
 * 2-B. 초고속 Drive REST API v3 병렬 배치 엔진 (v4.9)
 * ============================================================================ */
var ACCESS_VERIFY_CACHE_ = {};

function driveApiHeaders_() {
  return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
}

function driveApiFetchAllChunked_(requests, chunkSize) {
  const size = chunkSize || 15;
  const results = [];
  for (let i = 0; i < requests.length; i += size) {
    const slice = requests.slice(i, i + size);
    const resList = UrlFetchApp.fetchAll(slice);
    for (let j = 0; j < resList.length; j++) results.push(resList[j]);
  }
  return results;
}

function driveApiListChildrenFast_(folderId, onlyFolders) {
  const baseUrl = 'https://www.googleapis.com/drive/v3/files';
  const headers = driveApiHeaders_();
  const qParts = ["'" + folderId + "' in parents", 'trashed = false'];
  if (onlyFolders) qParts.push("mimeType = 'application/vnd.google-apps.folder'");
  const q = qParts.join(' and ');
  const fields = onlyFolders
    ? 'nextPageToken,files(id,name,modifiedTime,webViewLink)'
    : 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink)';

  const allFiles = [];
  let pageToken = '';
  let pageGuard = 0;
  while (pageGuard < 10) {
    pageGuard++;
    let url = baseUrl + '?q=' + encodeURIComponent(q)
      + '&fields=' + encodeURIComponent(fields)
      + '&pageSize=500&supportsAllDrives=true&includeItemsFromAllDrives=true';
    if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);
    const resp = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) {
      throw new Error('CloudServer 목록 조회 실패: ' + resp.getResponseCode());
    }
    const json = JSON.parse(resp.getContentText() || '{}');
    const items = json.files || [];
    for (let i = 0; i < items.length; i++) allFiles.push(items[i]);
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return allFiles;
}

function isPhotoMeta_(f) {
  const mime = String(f.mimeType || '').toLowerCase();
  if (mime.indexOf('image/') === 0) return true;
  const name = String(f.name || '');
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'tif', 'tiff'].indexOf(ext) !== -1;
}

function countPhotosParallelFast_(folderItems, maxDepth) {
  if (!folderItems || !folderItems.length) return {};
  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files';
  const fields = encodeURIComponent('files(id,name,mimeType)');
  const counts = {};
  const subFolderJobs = []; // { rootId, subId }

  // 1단계: 모든 대상 폴더의 직하 파일 및 하위 폴더를 병렬 1회 배치 조회
  const reqs1 = folderItems.map(function (it) {
    counts[it.id] = 0;
    const q = "'" + it.id + "' in parents and trashed = false";
    return {
      url: baseUrl + '?q=' + encodeURIComponent(q) + '&fields=' + fields + '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true',
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    };
  });

  const res1 = driveApiFetchAllChunked_(reqs1, 15);
  for (let i = 0; i < res1.length; i++) {
    const r = res1[i];
    if (r.getResponseCode() < 200 || r.getResponseCode() >= 300) throw new Error('Parallel count step1 failed');
    const json = JSON.parse(r.getContentText() || '{}');
    const children = json.files || [];
    const ownerId = folderItems[i].id;
    for (let j = 0; j < children.length; j++) {
      const ch = children[j];
      if (ch.mimeType === 'application/vnd.google-apps.folder') {
        if (maxDepth > 0 && !isExcludedPhotoCountFolder_(ch.name)) {
          subFolderJobs.push({ ownerId: ownerId, folderId: ch.id });
        }
      } else if (isPhotoMeta_(ch)) {
        counts[ownerId]++;
      }
    }
  }

  // 2단계: 점검항목 폴더들(하위 폴더)의 사진을 병렬 배치 조회
  if (subFolderJobs.length > 0 && maxDepth > 0) {
    const subReqs = subFolderJobs.map(function (job) {
      const q = "'" + job.folderId + "' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'";
      return {
        url: baseUrl + '?q=' + encodeURIComponent(q) + '&fields=' + fields + '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true',
        method: 'get',
        headers: headers,
        muteHttpExceptions: true,
      };
    });
    const subRes = driveApiFetchAllChunked_(subReqs, 15);
    for (let i = 0; i < subRes.length; i++) {
      const r = subRes[i];
      if (r.getResponseCode() < 200 || r.getResponseCode() >= 300) continue;
      const json = JSON.parse(r.getContentText() || '{}');
      const files = json.files || [];
      const ownerId = subFolderJobs[i].ownerId;
      for (let j = 0; j < files.length; j++) {
        if (isPhotoMeta_(files[j])) counts[ownerId]++;
      }
    }
  }
  return counts;
}

function serializeDriveApiFile_(f, allowDirectUrls) {
  const id = f.id;
  const name = f.name || '';
  const mime = f.mimeType || 'application/octet-stream';
  const ext = name.indexOf('.') !== -1 ? name.split('.').pop().toLowerCase() : '';
  const isImage = mime.indexOf('image/') === 0;
  const isGoogleDoc = mime.indexOf('application/vnd.google-apps.') === 0;
  const isTextEditable = !isGoogleDoc && CONFIG.EDITABLE_EXTENSIONS.indexOf(ext) !== -1;
  const expose = !!allowDirectUrls;

  return {
    id: id,
    name: name,
    isFolder: false,
    mimeType: mime,
    ext: ext,
    size: Number(f.size || 0),
    updatedAt: f.modifiedTime || '',
    webUrl: expose ? (f.webViewLink || ('https://drive.google.com/file/d/' + id + '/view')) : '',
    downloadUrl: expose ? getDirectDownloadUrl_(id, mime) : '',
    thumbnailUrl: (expose && isImage) ? ('https://drive.google.com/thumbnail?id=' + id + '&sz=w400') : '',
    previewUrl: expose ? ('https://drive.google.com/file/d/' + id + '/preview') : '',
    isImage: isImage,
    isGoogleDoc: isGoogleDoc,
    isTextEditable: isTextEditable,
  };
}

function fetchParentsBatchFast_(items) {
  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files/';
  const reqs = items.map(function (it) {
    return {
      url: baseUrl + encodeURIComponent(it.id) + '?fields=id,name,parents&supportsAllDrives=true',
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    };
  });
  const resList = driveApiFetchAllChunked_(reqs, 15);
  const map = {};
  for (let i = 0; i < resList.length; i++) {
    const r = resList[i];
    if (r.getResponseCode() >= 200 && r.getResponseCode() < 300) {
      const json = JSON.parse(r.getContentText() || '{}');
      map[items[i].id] = { name: json.name || items[i].name || '', parents: json.parents || [] };
    }
  }
  return map;
}

function makeShortAccessCacheKey_(session, itemId, isFolder) {
  const raw = [
    session.email || '',
    itemId,
    isFolder ? 'D' : 'F',
    String(session.csvUpdatedMs || 0),
    String(session.metaUpdatedMs || 0)
  ].join('|');
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw);
  const hex = digest.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
  return 'ACC670_' + hex;
}

function saveAccessCacheL2_(l2Key, rootInfo, blockDirectRootWrite) {
  try {
    if (!rootInfo) return;
    CacheService.getScriptCache().put(l2Key, JSON.stringify({
      key: rootInfo.key || '',
      folderId: rootInfo.folderId || '',
      canEdit: !!rootInfo.canEdit,
      blockDirectRootWrite: !!blockDirectRootWrite
    }), 60);
  } catch (_) {}
}

function assertAccessAllowed_(session, itemId, isFolder, requireWrite) {
  if (!itemId) throw new Error('접근 권한이 없는 폴더 또는 파일입니다.');
  const cacheKey = (session.email || '') + ':' + itemId + ':' + (isFolder ? 'D' : 'F');
  if (ACCESS_VERIFY_CACHE_[cacheKey]) {
    const cachedRoot = ACCESS_VERIFY_CACHE_[cacheKey];
    if (requireWrite && cachedRoot.blockDirectRootWrite) throw new Error('하위기업 전용 계정은 상위 주기업 루트에 직접 쓰기할 수 없습니다.');
    if (requireWrite && !cachedRoot.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
    return cachedRoot;
  }
  const l2Key = makeShortAccessCacheKey_(session, itemId, isFolder);
  try {
    const l2Raw = CacheService.getScriptCache().get(l2Key);
    if (l2Raw) {
      const l2Obj = JSON.parse(l2Raw);
      ACCESS_VERIFY_CACHE_[cacheKey] = l2Obj;
      if (requireWrite && l2Obj.blockDirectRootWrite) throw new Error('하위기업 전용 계정은 상위 주기업 루트에 직접 쓰기할 수 없습니다.');
      if (requireWrite && !l2Obj.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
      return l2Obj;
    }
  } catch (e) {
    if (e && e.message && (e.message.indexOf('읽기/다운로드 전용') >= 0 || e.message.indexOf('직접 쓰기할 수 없습니다') >= 0)) throw e;
  }
  const allowedRootIds = {};
  Object.keys(session.roots).forEach(function (k) {
    const r = session.roots[k];
    if (r && r.folderId) allowedRootIds[r.folderId] = r;
  });

  const allowedSubRootIds = {};
  Object.keys(session.roots).forEach(function (k) {
    const r = session.roots[k];
    if (r && Array.isArray(r.allowedSubFolderIds) && r.allowedSubFolderIds.length > 0) {
      r.allowedSubFolderIds.forEach(function (sid) { allowedSubRootIds[sid] = r; });
    }
  });

  if (isFolder && allowedSubRootIds[itemId]) {
    const subRootInfo = allowedSubRootIds[itemId];
    ACCESS_VERIFY_CACHE_[cacheKey] = subRootInfo;
    saveAccessCacheL2_(l2Key, subRootInfo);
    if (requireWrite && !subRootInfo.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
    return subRootInfo;
  }

  if (isFolder && allowedRootIds[itemId]) {
    const rootInfo = allowedRootIds[itemId];
    const hasSubLimit = Array.isArray(rootInfo.allowedSubFolderIds) && rootInfo.allowedSubFolderIds.length > 0;
    if (requireWrite && hasSubLimit) {
      throw new Error('하위기업 전용 계정은 상위 주기업 루트에 직접 쓰기할 수 없습니다.');
    }
    ACCESS_VERIFY_CACHE_[cacheKey] = hasSubLimit ? Object.assign({}, rootInfo, { blockDirectRootWrite: true }) : rootInfo;
    saveAccessCacheL2_(l2Key, rootInfo, hasSubLimit);
    if (requireWrite && !rootInfo.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
    return rootInfo;
  }

  let currentParents = isFolder
    ? DriveApp.getFolderById(itemId).getParents()
    : DriveApp.getFileById(itemId).getParents();

  const visited = {};
  const queue = [];
  while (currentParents.hasNext()) queue.push(currentParents.next());

  let depth = 0;
  while (queue.length > 0 && depth < 50) {
    const parent = queue.shift();
    const pid = parent.getId();
    if (visited[pid]) continue;
    visited[pid] = true;
    depth++;

    if (allowedSubRootIds[pid]) {
      const subRootInfo = allowedSubRootIds[pid];
      ACCESS_VERIFY_CACHE_[cacheKey] = subRootInfo;
      saveAccessCacheL2_(l2Key, subRootInfo, false);
      if (requireWrite && !subRootInfo.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
      return subRootInfo;
    }
    if (allowedRootIds[pid]) {
      const rootInfo = allowedRootIds[pid];
      if (Array.isArray(rootInfo.allowedSubFolderIds) && rootInfo.allowedSubFolderIds.length > 0) {
        throw new Error('허용되지 않은 하위기업 폴더 또는 파일입니다.');
      }
      ACCESS_VERIFY_CACHE_[cacheKey] = rootInfo;
      saveAccessCacheL2_(l2Key, rootInfo, false);
      if (requireWrite && !rootInfo.canEdit) throw new Error('이 폴더는 읽기/다운로드 전용입니다.');
      return rootInfo;
    }

    const gp = parent.getParents();
    while (gp.hasNext()) queue.push(gp.next());
  }

  throw new Error('접근 권한이 없는 폴더 또는 파일입니다.');
}

function isFolderDescendantOf_(candidateFolderId, ancestorFolderId) {
  if (candidateFolderId === ancestorFolderId) return true;
  const visited = {};
  const queue = [];
  const parents = DriveApp.getFolderById(candidateFolderId).getParents();
  while (parents.hasNext()) queue.push(parents.next());

  let guard = 0;
  while (queue.length > 0 && guard < 40) {
    guard++;
    const p = queue.shift();
    const pid = p.getId();
    if (pid === ancestorFolderId) return true;
    if (visited[pid]) continue;
    visited[pid] = true;
    const gp = p.getParents();
    while (gp.hasNext()) queue.push(gp.next());
  }
  return false;
}

/* ============================================================================
 * 3. 폴더 조회, 검색, 폴더 선택기
 * ============================================================================ */

function isInspectionFolderName_(name) {
  return /^(?:A-)?.*_[유성정현]+(?:$|_|\d)/i.test(String(name || '').trim());
}

function isExcludedPhotoCountFolder_(name) {
  const n = String(name || '').trim();
  return /^_?휴지통/i.test(n) || n.indexOf('삭제대기') !== -1;
}

function isPhotoFile_(file) {
  const mime = String(file.getMimeType() || '').toLowerCase();
  if (mime.indexOf('image/') === 0) return true;
  const name = String(file.getName() || '');
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'tif', 'tiff'].indexOf(ext) !== -1;
}

function countPhotosInFolder_(folder, maxDepth) {
  let total = 0;
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (!f.isTrashed() && isPhotoFile_(f)) total++;
  }
  if (maxDepth > 0) {
    const subFolders = folder.getFolders();
    while (subFolders.hasNext()) {
      const sf = subFolders.next();
      if (sf.isTrashed() || isExcludedPhotoCountFolder_(sf.getName())) continue;
      total += countPhotosInFolder_(sf, maxDepth - 1);
    }
  }
  return total;
}

// 숫자 자연 정렬 (1, 2, 3, ..., 10, 16, 19 순 — 배포/주기업/사진공유폴더 공통)
function naturalCompare_(a, b) {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  const re = /(\d+|\D+)/g;
  const pa = sa.match(re) || [];
  const pb = sb.match(re) || [];
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const ca = pa[i];
    const cb = pb[i];
    if (ca === cb) continue;
    const na = /^\d+$/.test(ca);
    const nb = /^\d+$/.test(cb);
    if (na && nb) {
      const diff = Number(ca) - Number(cb);
      if (diff !== 0) return diff;
      if (ca.length !== cb.length) return ca.length - cb.length;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else {
      const cmp = ca.localeCompare(cb, 'ko', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
    }
  }
  return pa.length - pb.length;
}

function listFolder(sessionToken, rootKey, folderId) {
  const session = requireSession_(sessionToken);
  const rootInfo = session.roots[rootKey];
  if (!rootInfo) throw new Error('유효하지 않은 폴더 탭입니다.');
  if (!rootInfo.folderId) {
    throw new Error('배정된 ' + rootInfo.label + '가 없습니다. 관리자에게 소속 기업 및 저장소 권한 확인을 요청하세요.');
  }

  const targetId = folderId || rootInfo.folderId;
  assertAccessAllowed_(session, targetId, true, false);

  const folder = DriveApp.getFolderById(targetId);
  const breadcrumbs = (targetId === rootInfo.folderId)
    ? [{ id: rootInfo.folderId, name: rootInfo.label }]
    : buildBreadcrumbs_(folder, rootInfo.folderId, rootInfo.label);

  // 사진공유폴더의 대상설비 폴더(점검폴더 직하) 또는 점검항목 폴더(대상설비 직하)에만 사진 개수 집계
  let photoCountDepth = -1;
  if (rootKey === 'photo' && breadcrumbs.length >= 2) {
    const currName = breadcrumbs[breadcrumbs.length - 1].name;
    const parentName = breadcrumbs[breadcrumbs.length - 2].name;
    if (isInspectionFolderName_(currName)) {
      photoCountDepth = 2; // 현재 위치 = 점검 폴더 -> 자식 폴더 = 대상설비 폴더
    } else if (isInspectionFolderName_(parentName)) {
      photoCountDepth = 1; // 현재 위치 = 대상설비 폴더 -> 자식 폴더 = 점검항목 폴더
    }
  }

  let folders = [];
  let files = [];

  try {
    // 초고속 Drive REST API v3 단일 쿼리 (최대 500개 1회 호출)
    const rawItems = driveApiListChildrenFast_(targetId, false);
    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (it.mimeType === 'application/vnd.google-apps.folder') {
        folders.push({
          id: it.id,
          name: it.name || '',
          isFolder: true,
          updatedAt: it.modifiedTime || '',
          webUrl: session.isAdmin ? (it.webViewLink || ('https://drive.google.com/drive/folders/' + it.id)) : '',
        });
      } else {
        files.push(serializeDriveApiFile_(it, !!session.isAdmin));
      }
    }

    if (photoCountDepth >= 0 && folders.length > 0) {
      const countable = folders.filter(function (f) { return !isExcludedPhotoCountFolder_(f.name); });
      if (countable.length > 0) {
        try {
          const countMap = countPhotosParallelFast_(countable, photoCountDepth === 2 ? 1 : 0);
          for (let i = 0; i < countable.length; i++) {
            countable[i].photoCount = countMap[countable[i].id] || 0;
          }
        } catch (eCount) {
          for (let i = 0; i < countable.length; i++) {
            countable[i].photoCount = countPhotosInFolder_(DriveApp.getFolderById(countable[i].id), photoCountDepth);
          }
        }
      }
    }
  } catch (restErr) {
    // REST API 일시 오류 시 기존 DriveApp 폴백
    folders.length = 0;
    files.length = 0;
    const subFolders = folder.getFolders();
    while (subFolders.hasNext()) {
      const sf = subFolders.next();
      if (sf.isTrashed()) continue;
      const sfName = sf.getName();
      const itemObj = {
        id: sf.getId(),
        name: sfName,
        isFolder: true,
        updatedAt: sf.getLastUpdated().toISOString(),
        webUrl: session.isAdmin ? sf.getUrl() : '',
      };
      if (photoCountDepth >= 0 && !isExcludedPhotoCountFolder_(sfName)) {
        itemObj.photoCount = countPhotosInFolder_(sf, photoCountDepth);
      }
      folders.push(itemObj);
    }
    const subFiles = folder.getFiles();
    while (subFiles.hasNext()) {
      const f = subFiles.next();
      if (f.isTrashed()) continue;
      files.push(serializeFile_(f, !!session.isAdmin));
    }
  }

  if (rootInfo && Array.isArray(rootInfo.allowedSubFolderIds) && rootInfo.allowedSubFolderIds.length > 0 && targetId === rootInfo.folderId) {
    folders = folders.filter(function (f) { return rootInfo.allowedSubFolderIds.indexOf(f.id) !== -1; });
    files = [];
  }
  const activeFilter = getFolderFileFilter_(session, rootKey);
  if (activeFilter) {
    files = files.filter(function (f) { return matchesFileFilter_(f.name, activeFilter); });
  }
  folders.sort(function (a, b) { return naturalCompare_(a.name, b.name); });
  files.sort(function (a, b) { return naturalCompare_(a.name, b.name); });

  return {
    rootKey: rootKey,
    canEdit: rootInfo.canEdit,
    currentFolder: { id: folder.getId(), name: folder.getName() },
    breadcrumbs: breadcrumbs,
    folders: folders,
    files: files,
  };
}

function listSubfoldersForPicker(sessionToken, rootKey, folderId) {
  const session = requireSession_(sessionToken);
  const rootInfo = session.roots[rootKey];
  if (!rootInfo) throw new Error('유효하지 않은 폴더 탭입니다.');
  if (!rootInfo.folderId) throw new Error('배정된 ' + rootInfo.label + '가 없습니다.');
  if (!rootInfo.canEdit) throw new Error('이 폴더에는 이동/복사할 수 없습니다.');

  const targetId = folderId || rootInfo.folderId;
  assertAccessAllowed_(session, targetId, true, true);

  const folder = DriveApp.getFolderById(targetId);
  let folders = [];
  try {
    const rawFolders = driveApiListChildrenFast_(targetId, true);
    folders = rawFolders.map(function (sf) { return { id: sf.id, name: sf.name || '' }; });
  } catch (e) {
    const sfs = folder.getFolders();
    while (sfs.hasNext()) {
      const sf = sfs.next();
      if (sf.isTrashed()) continue;
      folders.push({ id: sf.getId(), name: sf.getName() });
    }
  }
  if (rootInfo && Array.isArray(rootInfo.allowedSubFolderIds) && rootInfo.allowedSubFolderIds.length > 0 && targetId === rootInfo.folderId) {
    folders = folders.filter(function (f) { return rootInfo.allowedSubFolderIds.indexOf(f.id) !== -1; });
  }
  folders.sort(function (a, b) { return naturalCompare_(a.name, b.name); });

  return {
    rootKey: rootKey,
    currentFolder: { id: folder.getId(), name: folder.getName() },
    breadcrumbs: (targetId === rootInfo.folderId) ? [{ id: rootInfo.folderId, name: rootInfo.label }] : buildBreadcrumbs_(folder, rootInfo.folderId, rootInfo.label),
    folders: folders,
  };
}

function searchInRoot(sessionToken, rootKey, keyword) {
  const session = requireSession_(sessionToken);
  const rootInfo = session.roots[rootKey];
  if (!rootInfo) throw new Error('유효하지 않은 폴더 탭입니다.');
  if (!rootInfo.folderId) {
    throw new Error('배정된 ' + rootInfo.label + '가 없습니다. 관리자에게 소속 기업 등록을 요청하세요.');
  }

  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return listFolder(sessionToken, rootKey, rootInfo.folderId);

  const matchedFiles = [];
  const matchedFolders = [];
  const maxResults = 60;

  const allowedSubIds = (rootInfo && Array.isArray(rootInfo.allowedSubFolderIds) && rootInfo.allowedSubFolderIds.length > 0)
    ? rootInfo.allowedSubFolderIds : null;

  function walk_(folder, depth) {
    if (depth > 4 || matchedFiles.length + matchedFolders.length >= maxResults) return;
    const isRestrictedRoot = (depth === 0 && allowedSubIds !== null);
    const sfs = folder.getFolders();
    while (sfs.hasNext()) {
      const sf = sfs.next();
      if (sf.isTrashed()) continue;
      if (isRestrictedRoot && allowedSubIds.indexOf(sf.getId()) === -1) continue;
      if (sf.getName().toLowerCase().indexOf(q) !== -1) {
        matchedFolders.push({
          id: sf.getId(),
          name: sf.getName(),
          isFolder: true,
          updatedAt: sf.getLastUpdated().toISOString(),
          webUrl: session.isAdmin ? sf.getUrl() : '',
          parentName: folder.getName(),
        });
      }
      walk_(sf, depth + 1);
    }

    if (isRestrictedRoot) return;
    const fs = folder.getFiles();
    while (fs.hasNext()) {
      if (matchedFiles.length >= maxResults) break;
      const f = fs.next();
      if (f.isTrashed()) continue;
      const fname = f.getName();
      const searchFilter = getFolderFileFilter_(session, rootKey);
      if (searchFilter && !matchesFileFilter_(fname, searchFilter)) continue;
      if (fname.toLowerCase().indexOf(q) !== -1) {
        const item = serializeFile_(f, !!session.isAdmin);
        item.parentName = folder.getName();
        matchedFiles.push(item);
      }
    }
  }

  walk_(DriveApp.getFolderById(rootInfo.folderId), 0);

  matchedFolders.sort(function (a, b) { return naturalCompare_(a.name, b.name); });
  matchedFiles.sort(function (a, b) { return naturalCompare_(a.name, b.name); });

  return {
    rootKey: rootKey,
    canEdit: rootInfo.canEdit,
    isSearchResult: true,
    keyword: keyword,
    breadcrumbs: [{ id: rootInfo.folderId, name: rootInfo.label }],
    folders: matchedFolders,
    files: matchedFiles,
  };
}

function buildBreadcrumbs_(folder, rootId, rootLabel) {
  const crumbs = [];
  let curr = folder;
  let guard = 0;
  while (curr && guard < 15) {
    guard++;
    const cid = curr.getId();
    if (cid === rootId) {
      crumbs.unshift({ id: cid, name: rootLabel });
      break;
    }
    crumbs.unshift({ id: cid, name: curr.getName() });
    const parents = curr.getParents();
    curr = parents.hasNext() ? parents.next() : null;
  }
  if (crumbs.length === 0 || crumbs[0].id !== rootId) {
    crumbs.unshift({ id: rootId, name: rootLabel });
  }
  return crumbs;
}

function serializeFile_(file, allowDirectUrls) {
  const id = file.getId();
  const name = file.getName();
  const mime = file.getMimeType();
  const ext = name.indexOf('.') !== -1 ? name.split('.').pop().toLowerCase() : '';
  const isImage = mime.indexOf('image/') === 0;
  const isGoogleDoc = mime.indexOf('application/vnd.google-apps.') === 0;
  const isTextEditable = !isGoogleDoc && CONFIG.EDITABLE_EXTENSIONS.indexOf(ext) !== -1;
  const expose = !!allowDirectUrls;

  return {
    id: id,
    name: name,
    isFolder: false,
    mimeType: mime,
    ext: ext,
    size: file.getSize(),
    updatedAt: file.getLastUpdated().toISOString(),
    webUrl: expose ? file.getUrl() : '',
    downloadUrl: expose ? getDirectDownloadUrl_(id, mime) : '',
    thumbnailUrl: (expose && isImage) ? ('https://drive.google.com/thumbnail?id=' + id + '&sz=w400') : '',
    previewUrl: expose ? ('https://drive.google.com/file/d/' + id + '/preview') : '',
    isImage: isImage,
    isGoogleDoc: isGoogleDoc,
    isTextEditable: isTextEditable,
  };
}

function getDirectDownloadUrl_(fileId, mimeType) {
  if (mimeType === 'application/vnd.google-apps.document') return 'https://docs.google.com/document/d/' + fileId + '/export?format=docx';
  if (mimeType === 'application/vnd.google-apps.spreadsheet') return 'https://docs.google.com/spreadsheets/d/' + fileId + '/export?format=xlsx';
  if (mimeType === 'application/vnd.google-apps.presentation') return 'https://docs.google.com/presentation/d/' + fileId + '/export/pptx';
  return 'https://drive.google.com/uc?export=download&id=' + fileId;
}

/* ============================================================================
 * 4. 다운로드 / 편집 / 업로드 / 이름변경 / 폴더생성 / 삭제 / 일괄 이동·복사·삭제
 * ============================================================================ */

function getDownloadData(sessionToken, fileId) {
  const session = requireSession_(sessionToken);
  const accessRoot = assertAccessAllowed_(session, fileId, false, false);
  const file = DriveApp.getFileById(fileId);
  const dlFilter = getFolderFileFilter_(session, accessRoot && accessRoot.key);
  if (dlFilter && !matchesFileFilter_(file.getName(), dlFilter)) {
    throw new Error('허용되지 않은 파일 형식 또는 문서입니다.');
  }
  const mime = file.getMimeType();
  const size = file.getSize();

  reportPortalActivity_(session, 'file_download', file.getName(), 1, '포털 파일 다운로드 (' + Math.round(size / 1024) + 'KB)');
  if (mime.indexOf('application/vnd.google-apps.') === 0) {
    const expMap = {
      'application/vnd.google-apps.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: '.docx' },
      'application/vnd.google-apps.spreadsheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: '.xlsx' },
      'application/vnd.google-apps.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: '.pptx' },
    };
    const spec = expMap[mime] || { mime: 'application/pdf', ext: '.pdf' };
    const expRes = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '/export?mimeType=' + encodeURIComponent(spec.mime),
      { method: 'get', headers: driveApiHeaders_(), muteHttpExceptions: true }
    );
    if (expRes.getResponseCode() >= 200 && expRes.getResponseCode() < 300) {
      const bytes = expRes.getContent();
      const baseName = file.getName();
      const outName = baseName.toLowerCase().endsWith(spec.ext) ? baseName : (baseName + spec.ext);
      return {
        mode: 'base64',
        fileName: outName,
        mimeType: spec.mime,
        base64: Utilities.base64Encode(bytes),
      };
    }
    if (session.isAdmin) {
      return { mode: 'url', fileName: file.getName(), downloadUrl: getDirectDownloadUrl_(fileId, mime) };
    }
    throw new Error('CloudServer 문서 변환 다운로드에 실패했습니다.');
  }
  if (size > 15 * 1024 * 1024) {
    return {
      mode: 'chunked',
      fileId: fileId,
      fileName: file.getName(),
      mimeType: mime || 'application/octet-stream',
      size: size,
      chunkSize: 8 * 1024 * 1024,
    };
  }

  const blob = file.getBlob();
  return {
    mode: 'base64',
    fileName: file.getName(),
    mimeType: blob.getContentType() || 'application/octet-stream',
    base64: Utilities.base64Encode(blob.getBytes()),
  };
}


function getFastPreview(sessionToken, fileId, maxWidth) {
  const session = requireSession_(sessionToken);
  const accessRoot = assertAccessAllowed_(session, fileId, false, false);
  const cache = CacheService.getScriptCache();
  const targetW = Math.min(1400, Math.max(480, Number(maxWidth || 1100)));
  const prevCacheKey = 'PREV668_' + fileId + '_' + targetW;
  try {
    const hit = cache.get(prevCacheKey);
    if (hit) return JSON.parse(hit);
  } catch (_) {}

  const headers = driveApiHeaders_();
  const metaUrl = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId)
    + '?fields=id,name,mimeType,size,thumbnailLink&supportsAllDrives=true';
  const mResp = UrlFetchApp.fetch(metaUrl, { method: 'get', headers: headers, muteHttpExceptions: true });
  if (mResp.getResponseCode() < 200 || mResp.getResponseCode() >= 300) {
    throw new Error('파일 정보를 불러올 수 없습니다 (HTTP ' + mResp.getResponseCode() + ')');
  }
  const meta = JSON.parse(mResp.getContentText() || '{}');
  const fileName = String(meta.name || 'file');
  const mime = String(meta.mimeType || 'application/octet-stream');
  const size = Number(meta.size || 0);

  const prevFilter = getFolderFileFilter_(session, accessRoot && accessRoot.key);
  if (prevFilter && !matchesFileFilter_(fileName, prevFilter)) {
    throw new Error('허용되지 않은 파일 형식 또는 문서입니다.');
  }

  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1).toLowerCase() : '';
  const isImage = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'dng'].indexOf(ext) >= 0 || mime.indexOf('image/') === 0;
  const isPdf = ext === 'pdf' || mime === 'application/pdf';
  const isVideo = ['mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv'].indexOf(ext) >= 0 || mime.indexOf('video/') === 0;
  const isText = ['txt', 'csv', 'json', 'md', 'log', 'xml', 'ini', 'py', 'js', 'css', 'html', 'htm', 'bat', 'yml', 'yaml'].indexOf(ext) >= 0 || mime.indexOf('text/') === 0;
  const isHwpx = ext === 'hwpx';

  function savePreviewCache_(obj) {
    try {
      const s = JSON.stringify(obj);
      if (s.length < 95000) cache.put(prevCacheKey, s, 120);
    } catch (_) {}
    return obj;
  }

  // 1) 텍스트/코드 파일: Range 헤더로 최대 64KB만 초고속 수신
  if (isText) {
    const tHeaders = driveApiHeaders_();
    tHeaders['Range'] = 'bytes=0-65535';
    const tResp = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true',
      { method: 'get', headers: tHeaders, muteHttpExceptions: true }
    );
    const tc = tResp.getResponseCode();
    if (tc === 200 || tc === 206) {
      const txt = String(tResp.getContentText('UTF-8') || '').slice(0, 60000);
      return savePreviewCache_({
        ok: true,
        mode: 'text',
        fileName: fileName,
        mimeType: mime,
        size: size,
        text: txt,
        truncated: size > 65536
      });
    }
  }

  // 2) HWPX 한글 문서: 서버 내부(Google 내부망)에서 ZIP 해제 후 Preview/PrvImage + PrvText(~45KB)만 초경량 추출
  if (isHwpx && size > 0 && size <= 45 * 1024 * 1024) {
    try {
      const hResp = UrlFetchApp.fetch(
        'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true',
        { method: 'get', headers: headers, muteHttpExceptions: true }
      );
      if (hResp.getResponseCode() >= 200 && hResp.getResponseCode() < 300) {
        const zipBlob = hResp.getBlob().setContentType('application/zip');
        const entries = Utilities.unzip(zipBlob);
        let imgBase64 = '';
        let imgMime = 'image/png';
        let txt = '';
        for (let i = 0; i < entries.length; i++) {
          const en = entries[i];
          const nm = String(en.getName() || '').replace(/\\/g, '/');
          const low = nm.toLowerCase();
          if (!imgBase64 && (low === 'preview/prvimage.png' || low === 'preview/prvimage.jpg' || low === 'preview/prvimage.jpeg' || low === 'preview/prvimage.gif')) {
            imgBase64 = Utilities.base64Encode(en.getBytes());
            imgMime = low.endsWith('.png') ? 'image/png' : (low.endsWith('.gif') ? 'image/gif' : 'image/jpeg');
          } else if (!txt && low === 'preview/prvtext.txt') {
            txt = String(en.getDataAsString('UTF-8') || '').trim().slice(0, 10000);
          }
        }
        if (imgBase64 || txt) {
          return savePreviewCache_({
            ok: true,
            mode: 'hwpx',
            fileName: fileName,
            mimeType: mime,
            size: size,
            imgBase64: imgBase64,
            imgMime: imgMime,
            text: txt
          });
        }
      }
    } catch (_) {
      // HWPX 내부 추출 실패 시 아래 thumbnailLink 폴백으로 진행
    }
  }

  // 3) 고화질 Drive 썸네일 프록시 (사진·PDF·HWP·DOCX·XLSX·동영상 첫 화면 — 원본 대비 95% 이상 경량화)
  if (meta.thumbnailLink) {
    try {
      const thumbUrl = String(meta.thumbnailLink).replace(/=s\d+[^&]*$/i, '=s' + targetW);
      const thResp = UrlFetchApp.fetch(thumbUrl, {
        method: 'get',
        headers: headers,
        muteHttpExceptions: true
      });
      if (thResp.getResponseCode() >= 200 && thResp.getResponseCode() < 300) {
        const thBytes = thResp.getContent();
        const thMime = thResp.getHeaders()['Content-Type'] || thResp.getHeaders()['content-type'] || 'image/jpeg';
        if (thBytes && thBytes.length > 100) {
          return savePreviewCache_({
            ok: true,
            mode: 'thumb',
            fileName: fileName,
            mimeType: mime,
            size: size,
            imgMime: String(thMime).split(';')[0].trim() || 'image/jpeg',
            base64: Utilities.base64Encode(thBytes),
            isImage: isImage,
            isPdf: isPdf,
            isVideo: isVideo
          });
        }
      }
    } catch (_) {}
  }

  // 4) 썸네일이 없는 소용량 이미지(<= 3MB)는 직접 반환
  if (isImage && size > 0 && size <= 3 * 1024 * 1024) {
    const iResp = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true',
      { method: 'get', headers: headers, muteHttpExceptions: true }
    );
    if (iResp.getResponseCode() >= 200 && iResp.getResponseCode() < 300) {
      return savePreviewCache_({
        ok: true,
        mode: 'thumb',
        fileName: fileName,
        mimeType: mime,
        size: size,
        imgMime: mime || 'image/jpeg',
        base64: Utilities.base64Encode(iResp.getContent()),
        isImage: true,
        isPdf: false,
        isVideo: false
      });
    }
  }

  return {
    ok: true,
    mode: 'unsupported',
    fileName: fileName,
    mimeType: mime,
    size: size,
    isPdf: isPdf,
    isVideo: isVideo
  };
}

function getDownloadChunk(sessionToken, fileId, offset, length) {
  const session = requireSession_(sessionToken);
  const accessRoot = assertAccessAllowed_(session, fileId, false, false);
  const cache = CacheService.getScriptCache();
  const fMetaKey = 'FMETA666_' + fileId;
  let fMeta = null;
  try {
    const rawMeta = cache.get(fMetaKey);
    if (rawMeta) fMeta = JSON.parse(rawMeta);
  } catch (_) {}
  if (!fMeta) {
    const file = DriveApp.getFileById(fileId);
    fMeta = { name: file.getName(), size: Number(file.getSize() || 0) };
    try { cache.put(fMetaKey, JSON.stringify(fMeta), 60); } catch (_) {}
  }
  const chunkFilter = getFolderFileFilter_(session, accessRoot && accessRoot.key);
  if (chunkFilter && !matchesFileFilter_(fMeta.name, chunkFilter)) {
    throw new Error('허용되지 않은 파일 형식 또는 문서입니다.');
  }
  const totalSize = Number(fMeta.size || 0);
  const start = Math.max(0, Number(offset || 0));
  const reqLen = Math.min(10 * 1024 * 1024, Math.max(1024, Number(length || (8 * 1024 * 1024))));
  if (start >= totalSize) {
    return { ok: true, base64: '', offset: start, length: 0, totalSize: totalSize, done: true };
  }
  const end = Math.min(totalSize - 1, start + reqLen - 1);
  const headers = driveApiHeaders_();
  headers['Range'] = 'bytes=' + start + '-' + end;
  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true',
    { method: 'get', headers: headers, muteHttpExceptions: true }
  );
  const code = res.getResponseCode();
  if (code !== 200 && code !== 206) {
    throw new Error('청크 다운로드 실패 (HTTP ' + code + ')');
  }
  const bytes = res.getContent();
  return {
    ok: true,
    base64: Utilities.base64Encode(bytes),
    offset: start,
    length: bytes.length,
    totalSize: totalSize,
    done: (start + bytes.length) >= totalSize,
  };
}

function getFileText(sessionToken, fileId) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, fileId, false, false);

  const file = DriveApp.getFileById(fileId);
  if (file.getSize() > CONFIG.MAX_TEXT_EDIT_BYTES) {
    throw new Error('2MB를 초과하는 텍스트 파일은 인라인 편집을 지원하지 않습니다.');
  }

  const blob = file.getBlob();
  let content = blob.getDataAsString('UTF-8');
  let encoding = 'UTF-8';
  if (content.indexOf('\uFFFD') !== -1) {
    content = blob.getDataAsString('EUC-KR');
    encoding = 'EUC-KR';
  }
  return { id: file.getId(), name: file.getName(), encoding: encoding, content: content };
}

function saveFileText(sessionToken, fileId, content) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, fileId, false, true);

  const file = DriveApp.getFileById(fileId);
  file.setContent(String(content || ''));
  return serializeFile_(file, !!session.isAdmin);
}

function uploadFile(sessionToken, folderId, fileName, mimeType, base64Data, replaceFileId) {
  const session = requireSession_(sessionToken);
  const bytes = Utilities.base64Decode(base64Data);
  const safeName = String(fileName || 'unnamed').trim();
  const blob = Utilities.newBlob(bytes, mimeType || 'application/octet-stream', safeName);

  if (replaceFileId) {
    const repRoot = assertAccessAllowed_(session, replaceFileId, false, true);
    const repFilter = getFolderFileFilter_(session, repRoot && repRoot.key);
    if (repFilter && repFilter.allowedExts && repFilter.allowedExts.length > 0 && !matchesAllowedExtsOnly_(safeName, repFilter.allowedExts)) {
      throw new Error('이 폴더에서 허용되지 않은 파일 확장자입니다. (허용: ' + repFilter.allowedExts.join(', ') + ')');
    }
    const oldFile = DriveApp.getFileById(replaceFileId);
    const parents = oldFile.getParents();
    if (!parents.hasNext()) throw new Error('대상 파일의 상위 폴더를 찾을 수 없습니다.');
    const newFile = parents.next().createFile(blob);
    oldFile.setTrashed(true);
    const isPhotoRep = /^image\/|video\//i.test(mimeType || '') || /\.(jpg|jpeg|png|webp|heic|mp4|mov)$/i.test(safeName);
    reportPortalActivity_(session, isPhotoRep ? 'photo_upload' : 'file_upload', safeName, 1, '포털 파일 덮어쓰기 업로드');
    return serializeFile_(newFile, !!session.isAdmin);
  }

  const upRoot = assertAccessAllowed_(session, folderId, true, true);
  const upFilter = getFolderFileFilter_(session, upRoot && upRoot.key);
  if (upFilter && upFilter.allowedExts && upFilter.allowedExts.length > 0 && !matchesAllowedExtsOnly_(safeName, upFilter.allowedExts)) {
    throw new Error('이 폴더에서 허용되지 않은 파일 확장자입니다. (허용: ' + upFilter.allowedExts.join(', ') + ')');
  }
  const created = DriveApp.getFolderById(folderId).createFile(blob);
  const isPhotoNew = /^image\/|video\//i.test(mimeType || '') || /\.(jpg|jpeg|png|webp|heic|mp4|mov)$/i.test(safeName);
  reportPortalActivity_(session, isPhotoNew ? 'photo_upload' : 'file_upload', safeName, 1, '포털 파일 업로드');
  return serializeFile_(created, !!session.isAdmin);
}

function renameItem(sessionToken, itemId, isFolder, newName) {
  const session = requireSession_(sessionToken);
  const rnRoot = assertAccessAllowed_(session, itemId, isFolder, true);
  const trimmed = String(newName || '').trim();
  if (!trimmed) throw new Error('새 이름을 입력해 주세요.');
  if (!isFolder) {
    const rnFilter = getFolderFileFilter_(session, rnRoot && rnRoot.key);
    if (rnFilter && rnFilter.allowedExts && rnFilter.allowedExts.length > 0 && !matchesAllowedExtsOnly_(trimmed, rnFilter.allowedExts)) {
      throw new Error('이 폴더에서 허용되지 않은 파일 확장자입니다. (허용: ' + rnFilter.allowedExts.join(', ') + ')');
    }
  }

  if (isFolder) {
    const f = DriveApp.getFolderById(itemId);
    const currentName = String(f.getName() || '').trim();
    if (/_(mc|fc|pc)$/i.test(trimmed) && /^A-/i.test(currentName)) {
      throw new Error('"' + currentName + '" 폴더는 이미 서류 생성이 완료(A-)된 상태입니다.');
    }
    f.setName(trimmed);
    if (/_(mc|fc|pc)$/i.test(trimmed)) {
      reportPortalActivity_(session, 'review_submit', trimmed, 1, '포털 검토완료 제출');
    }
    return { id: f.getId(), name: f.getName(), isFolder: true };
  }
  const f = DriveApp.getFileById(itemId);
  f.setName(trimmed);
  return serializeFile_(f, !!session.isAdmin);
}

function createFolder(sessionToken, parentId, folderName) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, parentId, true, true);
  const trimmed = String(folderName || '').trim();
  if (!trimmed) throw new Error('폴더 이름을 입력해 주세요.');

  const created = DriveApp.getFolderById(parentId).createFolder(trimmed);
  return {
    id: created.getId(),
    name: created.getName(),
    isFolder: true,
    updatedAt: created.getLastUpdated().toISOString(),
    webUrl: session.isAdmin ? created.getUrl() : '',
  };
}

function trashItem(sessionToken, itemId, isFolder) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, itemId, isFolder, true);
  if (isRootFolderId_(session, itemId)) {
    throw new Error('최상위 공유폴더는 삭제할 수 없습니다.');
  }
  if (isFolder) DriveApp.getFolderById(itemId).setTrashed(true);
  else DriveApp.getFileById(itemId).setTrashed(true);
  return { deletedId: itemId };
}

/**
 * 다중 항목 일괄 삭제 (휴지통 이동 - 병렬 고속 처리)
 */
function batchTrashItems(sessionToken, items) {
  const session = requireSession_(sessionToken);
  if (!items || !items.length) throw new Error('삭제할 항목이 없습니다.');

  const validItems = items.filter(function (it) { return it && it.id && !isRootFolderId_(session, it.id); });
  if (!validItems.length) return { deletedCount: 0 };

  // 부모 ID를 배치 조회해 고유 부모만 1회씩 권한 검증
  let parentMap = {};
  try { parentMap = fetchParentsBatchFast_(validItems); } catch (e) {}

  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files/';
  const reqs = [];
  const reqItems = [];

  for (let i = 0; i < validItems.length; i++) {
    const it = validItems[i];
    const meta = parentMap[it.id];
    if (meta && meta.parents && meta.parents.length) {
      assertAccessAllowed_(session, meta.parents[0], true, true);
    } else {
      assertAccessAllowed_(session, it.id, !!it.isFolder, true);
    }
    reqs.push({
      url: baseUrl + encodeURIComponent(it.id) + '?supportsAllDrives=true',
      method: 'patch',
      contentType: 'application/json',
      headers: headers,
      payload: JSON.stringify({ trashed: true }),
      muteHttpExceptions: true,
    });
    reqItems.push(it);
  }

  let count = 0;
  try {
    const resList = driveApiFetchAllChunked_(reqs, 15);
    for (let i = 0; i < resList.length; i++) {
      const code = resList[i].getResponseCode();
      if (code >= 200 && code < 300) {
        count++;
      } else {
        const it = reqItems[i];
        if (it.isFolder) DriveApp.getFolderById(it.id).setTrashed(true);
        else DriveApp.getFileById(it.id).setTrashed(true);
        count++;
      }
    }
  } catch (e) {
    for (let i = 0; i < reqItems.length; i++) {
      const it = reqItems[i];
      if (it.isFolder) DriveApp.getFolderById(it.id).setTrashed(true);
      else DriveApp.getFileById(it.id).setTrashed(true);
      count++;
    }
  }
  return { deletedCount: count };
}

/**
 * 다중 항목 일괄 이동 (Drive REST API v3 병렬 고속 처리)
 */
function batchMoveItems(sessionToken, items, targetFolderId) {
  const session = requireSession_(sessionToken);
  if (!items || !items.length) throw new Error('이동할 항목이 없습니다.');
  if (!targetFolderId) throw new Error('이동할 대상 폴더를 선택해 주세요.');

  assertAccessAllowed_(session, targetFolderId, true, true);

  let parentMap = {};
  try { parentMap = fetchParentsBatchFast_(items); } catch (e) {}

  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files/';
  const reqs = [];
  const reqMeta = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (isRootFolderId_(session, it.id)) {
      throw new Error('최상위 공유폴더는 이동할 수 없습니다.');
    }
    const meta = parentMap[it.id];
    if (meta && meta.parents && meta.parents.length) {
      assertAccessAllowed_(session, meta.parents[0], true, true);
    } else {
      assertAccessAllowed_(session, it.id, !!it.isFolder, true);
    }
    if (it.isFolder && isFolderDescendantOf_(targetFolderId, it.id)) {
      throw new Error('폴더를 자기 자신이나 하위 폴더 안으로 이동할 수 없습니다.');
    }

    const oldParents = (meta && meta.parents && meta.parents.length) ? meta.parents.join(',') : '';
    if (oldParents === targetFolderId) continue;

    if (oldParents) {
      reqs.push({
        url: baseUrl + encodeURIComponent(it.id)
          + '?addParents=' + encodeURIComponent(targetFolderId)
          + '&removeParents=' + encodeURIComponent(oldParents)
          + '&supportsAllDrives=true&fields=id',
        method: 'patch',
        contentType: 'application/json',
        headers: headers,
        payload: '{}',
        muteHttpExceptions: true,
      });
      reqMeta.push(it);
    } else {
      // 부모 메타 미획득 항목은 DriveApp 직접 이동
      const tf = DriveApp.getFolderById(targetFolderId);
      if (it.isFolder) DriveApp.getFolderById(it.id).moveTo(tf);
      else DriveApp.getFileById(it.id).moveTo(tf);
    }
  }

  let movedCount = items.length - reqs.length;
  if (reqs.length > 0) {
    const resList = driveApiFetchAllChunked_(reqs, 15);
    let fallbackTarget = null;
    for (let i = 0; i < resList.length; i++) {
      const code = resList[i].getResponseCode();
      if (code >= 200 && code < 300) {
        movedCount++;
      } else {
        if (!fallbackTarget) fallbackTarget = DriveApp.getFolderById(targetFolderId);
        const it = reqMeta[i];
        if (it.isFolder) DriveApp.getFolderById(it.id).moveTo(fallbackTarget);
        else DriveApp.getFileById(it.id).moveTo(fallbackTarget);
        movedCount++;
      }
    }
  }
  return { movedCount: movedCount };
}

/**
 * 다중 항목 일괄 복사 (Drive REST API v3 병렬 고속 처리 + 폴더 내부 병렬 복사)
 */
function batchCopyItems(sessionToken, items, targetFolderId) {
  const session = requireSession_(sessionToken);
  if (!items || !items.length) throw new Error('복사할 항목이 없습니다.');
  if (!targetFolderId) throw new Error('복사할 대상 폴더를 선택해 주세요.');

  assertAccessAllowed_(session, targetFolderId, true, true);

  let parentMap = {};
  try { parentMap = fetchParentsBatchFast_(items); } catch (e) {}

  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files/';
  const fileCopyReqs = [];
  const fileCopyMeta = [];
  const folderItems = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const meta = parentMap[it.id];
    if (meta && meta.parents && meta.parents.length) {
      assertAccessAllowed_(session, meta.parents[0], true, false);
    } else {
      assertAccessAllowed_(session, it.id, !!it.isFolder, false);
    }

    const sameParent = !!(meta && meta.parents && meta.parents.indexOf(targetFolderId) !== -1);
    const origName = (meta && meta.name) ? meta.name : (it.name || '');

    if (it.isFolder) {
      if (isFolderDescendantOf_(targetFolderId, it.id)) {
        throw new Error('폴더를 자기 자신이나 하위 폴더 안으로 복사할 수 없습니다.');
      }
      folderItems.push({ id: it.id, name: origName, sameParent: sameParent });
    } else {
      const copyName = sameParent ? appendCopySuffix_(origName) : origName;
      fileCopyReqs.push({
        url: baseUrl + encodeURIComponent(it.id) + '/copy?supportsAllDrives=true&fields=id',
        method: 'post',
        contentType: 'application/json',
        headers: headers,
        payload: JSON.stringify({ name: copyName, parents: [targetFolderId] }),
        muteHttpExceptions: true,
      });
      fileCopyMeta.push({ id: it.id, copyName: copyName });
    }
  }

  let copiedCount = 0;

  // 1) 선택된 파일들을 15개씩 병렬 복사
  if (fileCopyReqs.length > 0) {
    const resList = driveApiFetchAllChunked_(fileCopyReqs, 15);
    let fallbackTarget = null;
    for (let i = 0; i < resList.length; i++) {
      const code = resList[i].getResponseCode();
      if (code >= 200 && code < 300) {
        copiedCount++;
      } else {
        if (!fallbackTarget) fallbackTarget = DriveApp.getFolderById(targetFolderId);
        const m = fileCopyMeta[i];
        DriveApp.getFileById(m.id).makeCopy(m.copyName, fallbackTarget);
        copiedCount++;
      }
    }
  }

  // 2) 선택된 폴더들을 내부 파일 병렬 복사 엔진으로 고속 복사
  for (let i = 0; i < folderItems.length; i++) {
    const fi = folderItems[i];
    const copyName = fi.sameParent ? (fi.name + ' (사본)') : fi.name;
    copyFolderRecursiveFast_(fi.id, targetFolderId, copyName, 0);
    copiedCount++;
  }

  return { copiedCount: copiedCount };
}

function isSameParent_(driveItem, targetFolderId) {
  const parents = driveItem.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === targetFolderId) return true;
  }
  return false;
}

function appendCopySuffix_(fileName) {
  const dot = fileName.lastIndexOf('.');
  if (dot > 0) return fileName.substring(0, dot) + ' (사본)' + fileName.substring(dot);
  return fileName + ' (사본)';
}

function copyFolderRecursiveFast_(srcFolderId, destParentId, newName, depth) {
  if (depth > 5) return;
  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files';

  // 새 대상 폴더 생성 (REST API)
  const createResp = UrlFetchApp.fetch(baseUrl + '?supportsAllDrives=true&fields=id', {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify({
      name: newName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [destParentId],
    }),
    muteHttpExceptions: true,
  });

  if (createResp.getResponseCode() < 200 || createResp.getResponseCode() >= 300) {
    // 폴백: DriveApp
    copyFolderRecursive_(DriveApp.getFolderById(srcFolderId), DriveApp.getFolderById(destParentId), newName, depth);
    return;
  }
  const newFolderId = JSON.parse(createResp.getContentText() || '{}').id;
  if (!newFolderId) return;

  // 원본 폴더 내부 항목 1회 조회
  const children = driveApiListChildrenFast_(srcFolderId, false);
  const subFolders = [];
  const fileCopyReqs = [];
  const fileCopyMeta = [];

  for (let i = 0; i < children.length; i++) {
    const ch = children[i];
    if (ch.mimeType === 'application/vnd.google-apps.folder') {
      subFolders.push(ch);
    } else {
      fileCopyReqs.push({
        url: baseUrl + '/' + encodeURIComponent(ch.id) + '/copy?supportsAllDrives=true&fields=id',
        method: 'post',
        contentType: 'application/json',
        headers: headers,
        payload: JSON.stringify({ name: ch.name, parents: [newFolderId] }),
        muteHttpExceptions: true,
      });
      fileCopyMeta.push(ch);
    }
  }

  // 폴더 내 모든 파일을 15개씩 병렬 복사
  if (fileCopyReqs.length > 0) {
    const resList = driveApiFetchAllChunked_(fileCopyReqs, 15);
    let fallbackFolder = null;
    for (let i = 0; i < resList.length; i++) {
      if (resList[i].getResponseCode() < 200 || resList[i].getResponseCode() >= 300) {
        if (!fallbackFolder) fallbackFolder = DriveApp.getFolderById(newFolderId);
        DriveApp.getFileById(fileCopyMeta[i].id).makeCopy(fileCopyMeta[i].name, fallbackFolder);
      }
    }
  }

  for (let i = 0; i < subFolders.length; i++) {
    copyFolderRecursiveFast_(subFolders[i].id, newFolderId, subFolders[i].name, depth + 1);
  }
}

function copyFolderRecursive_(srcFolder, destParent, newName, depth) {
  if (depth > 5) return;
  const newFolder = destParent.createFolder(newName);
  const files = srcFolder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (!f.isTrashed()) f.makeCopy(f.getName(), newFolder);
  }
  const subFolders = srcFolder.getFolders();
  while (subFolders.hasNext()) {
    const sf = subFolders.next();
    if (!sf.isTrashed()) copyFolderRecursive_(sf, newFolder, sf.getName(), depth + 1);
  }
}
/* ============================================================================
 * 5. v5.6 폴더 통째로 ZIP 다운로드 및 폴더 구조 드래그앤드롭 업로드 지원
 * ============================================================================ */

function sanitizeZipSegment_(name) {
  const cleaned = String(name || 'unnamed').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'unnamed';
  return cleaned;
}

function getExportInfoForGoogleMime_(mimeType, fileName) {
  const safe = sanitizeZipSegment_(fileName);
  if (mimeType === 'application/vnd.google-apps.document') {
    return {
      exportMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      exportName: /\.docx$/i.test(safe) ? safe : (safe + '.docx')
    };
  }
  if (mimeType === 'application/vnd.google-apps.spreadsheet') {
    return {
      exportMime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      exportName: /\.xlsx$/i.test(safe) ? safe : (safe + '.xlsx')
    };
  }
  if (mimeType === 'application/vnd.google-apps.presentation') {
    return {
      exportMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      exportName: /\.pptx$/i.test(safe) ? safe : (safe + '.pptx')
    };
  }
  return null;
}

function ensureUniqueZipPath_(usedSet, relPath) {
  const lower = relPath.toLowerCase();
  if (!usedSet[lower]) {
    usedSet[lower] = true;
    return relPath;
  }
  const slashIdx = relPath.lastIndexOf('/');
  const dir = slashIdx !== -1 ? relPath.slice(0, slashIdx + 1) : '';
  const base = slashIdx !== -1 ? relPath.slice(slashIdx + 1) : relPath;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let n = 2;
  while (true) {
    const candidate = dir + stem + ' (' + n + ')' + ext;
    if (!usedSet[candidate.toLowerCase()]) {
      usedSet[candidate.toLowerCase()] = true;
      return candidate;
    }
    n++;
  }
}

function listItemsForDownload(sessionToken, items) {
  const session = requireSession_(sessionToken);
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('다운로드할 항목을 선택해 주세요.');
  }

  const MAX_FILES = 500;
  const MAX_DEPTH = 10;
  const files = [];
  const emptyFolders = [];
  const usedPaths = {};
  let totalSize = 0;
  let truncated = false;

  const queue = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || !it.id) continue;
    const isFolder = !!it.isFolder;
    assertAccessAllowed_(session, it.id, isFolder, false);

    if (isFolder) {
      let folderName = it.name;
      if (!folderName) {
        folderName = DriveApp.getFolderById(it.id).getName();
      }
      queue.push({ id: it.id, prefix: sanitizeZipSegment_(folderName), depth: 0 });
    } else {
      const f = DriveApp.getFileById(it.id);
      const mime = f.getMimeType();
      const rawName = f.getName();
      const exp = getExportInfoForGoogleMime_(mime, rawName);
      if (mime.indexOf('application/vnd.google-apps.') === 0 && !exp) {
        continue;
      }
      const size = f.getSize();
      const relPath = ensureUniqueZipPath_(usedPaths, exp ? exp.exportName : sanitizeZipSegment_(rawName));
      files.push({
        id: it.id,
        name: exp ? exp.exportName : rawName,
        path: relPath,
        size: size,
        mimeType: mime,
        downloadUrl: session.isAdmin ? getDirectDownloadUrl_(it.id, mime) : ''
      });
      totalSize += size;
    }
  }

  // BFS 레벨별 Drive REST API 병렬 스캔
  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files';
  const fields = 'nextPageToken,files(id,name,mimeType,size)';

  let currentLevel = queue;
  while (currentLevel.length > 0 && !truncated) {
    const nextLevel = [];
    const reqs = currentLevel.map(function (node) {
      const q = "'" + node.id + "' in parents and trashed = false";
      const url = baseUrl + '?q=' + encodeURIComponent(q)
        + '&fields=' + encodeURIComponent(fields)
        + '&pageSize=500&supportsAllDrives=true&includeItemsFromAllDrives=true';
      return { url: url, method: 'get', headers: headers, muteHttpExceptions: true };
    });

    const responses = driveApiFetchAllChunked_(reqs, 15);
    for (let i = 0; i < responses.length; i++) {
      const node = currentLevel[i];
      const resp = responses[i];
      let children = [];
      if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) {
        const json = JSON.parse(resp.getContentText() || '{}');
        children = json.files || [];
        // 500개 초과 폴더는 추가 페이지 로드
        let nextPage = json.nextPageToken || '';
        let guard = 0;
        while (nextPage && guard < 5) {
          guard++;
          const q = "'" + node.id + "' in parents and trashed = false";
          const nextUrl = baseUrl + '?q=' + encodeURIComponent(q)
            + '&fields=' + encodeURIComponent(fields)
            + '&pageSize=500&supportsAllDrives=true&includeItemsFromAllDrives=true&pageToken=' + encodeURIComponent(nextPage);
          const nResp = UrlFetchApp.fetch(nextUrl, { method: 'get', headers: headers, muteHttpExceptions: true });
          if (nResp.getResponseCode() < 200 || nResp.getResponseCode() >= 300) break;
          const nJson = JSON.parse(nResp.getContentText() || '{}');
          children = children.concat(nJson.files || []);
          nextPage = nJson.nextPageToken || '';
        }
      }

      if (children.length === 0) {
        emptyFolders.push(node.prefix);
        continue;
      }

      for (let j = 0; j < children.length; j++) {
        const ch = children[j];
        const chMime = ch.mimeType || '';
        if (chMime === 'application/vnd.google-apps.folder') {
          if (node.depth + 1 <= MAX_DEPTH) {
            nextLevel.push({
              id: ch.id,
              prefix: node.prefix + '/' + sanitizeZipSegment_(ch.name),
              depth: node.depth + 1
            });
          }
        } else {
          if (files.length >= MAX_FILES) {
            truncated = true;
            break;
          }
          const exp = getExportInfoForGoogleMime_(chMime, ch.name);
          if (chMime.indexOf('application/vnd.google-apps.') === 0 && !exp) {
            continue;
          }
          const size = Number(ch.size || 0);
          const rawPath = node.prefix + '/' + (exp ? exp.exportName : sanitizeZipSegment_(ch.name));
          const uniquePath = ensureUniqueZipPath_(usedPaths, rawPath);
          files.push({
            id: ch.id,
            name: exp ? exp.exportName : (ch.name || 'unnamed'),
            path: uniquePath,
            size: size,
            mimeType: chMime,
            downloadUrl: session.isAdmin ? getDirectDownloadUrl_(ch.id, chMime) : ''
          });
          totalSize += size;
        }
      }
      if (truncated) break;
    }
    currentLevel = nextLevel;
  }

  let zipBaseName = 'AuDoc_다운로드';
  if (items.length === 1 && items[0].name) {
    zipBaseName = sanitizeZipSegment_(items[0].name);
  } else if (items.length > 1) {
    const first = sanitizeZipSegment_(items[0].name || '선택항목');
    zipBaseName = first + '_외_' + (items.length - 1) + '건';
  }

  reportPortalActivity_(
    session,
    'folder_download',
    zipBaseName,
    files.length,
    '포털 폴더/일괄 ZIP 다운로드 (' + files.length + '개 파일, ' + Math.round(totalSize / 1024) + 'KB)'
  );

  return {
    zipName: zipBaseName + '.zip',
    files: files,
    emptyFolders: emptyFolders,
    totalSize: totalSize,
    truncated: truncated
  };
}

function getFileBlobForZip(sessionToken, fileId) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, fileId, false, false);

  const file = DriveApp.getFileById(fileId);
  const mime = file.getMimeType();
  const size = file.getSize();
  const rawName = file.getName();

  const exp = getExportInfoForGoogleMime_(mime, rawName);
  if (exp) {
    const exportUrl = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId)
      + '/export?mimeType=' + encodeURIComponent(exp.exportMime);
    const resp = UrlFetchApp.fetch(exportUrl, {
      method: 'get',
      headers: driveApiHeaders_(),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) {
      return { mode: 'url', fileName: exp.exportName, downloadUrl: getDirectDownloadUrl_(fileId, mime), tooLarge: false };
    }
    return {
      mode: 'base64',
      fileName: exp.exportName,
      mimeType: exp.exportMime,
      base64: Utilities.base64Encode(resp.getContent())
    };
  }

  if (mime.indexOf('application/vnd.google-apps.') === 0 || size > 30 * 1024 * 1024) {
    return {
      mode: 'url',
      fileName: rawName,
      downloadUrl: getDirectDownloadUrl_(fileId, mime),
      tooLarge: size > 30 * 1024 * 1024,
      size: size
    };
  }

  const blob = file.getBlob();
  return {
    mode: 'base64',
    fileName: rawName,
    mimeType: blob.getContentType() || 'application/octet-stream',
    base64: Utilities.base64Encode(blob.getBytes())
  };
}

function ensureSubfolderPath(sessionToken, parentId, relativePath) {
  const session = requireSession_(sessionToken);
  assertAccessAllowed_(session, parentId, true, true);

  const segments = String(relativePath || '')
    .split('/')
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s && s !== '.' && s !== '..'; });

  let cur = DriveApp.getFolderById(parentId);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const it = cur.getFoldersByName(seg);
    let found = null;
    while (it.hasNext()) {
      const cand = it.next();
      if (!cand.isTrashed()) {
        found = cand;
        break;
      }
    }
    cur = found || cur.createFolder(seg);
  }
  return {
    folderId: cur.getId(),
    folderName: cur.getName()
  };
}
function getFilesBatchForZip(sessionToken, fileItems) {
  const session = requireSession_(sessionToken);
  if (!Array.isArray(fileItems) || fileItems.length === 0) {
    return { results: [] };
  }

  const headers = driveApiHeaders_();
  const baseUrl = 'https://www.googleapis.com/drive/v3/files/';

  // 1) 배치 내 파일 메타데이터(parents, mimeType, size, name)를 Drive REST API로 병렬 1회 조회
  const metaReqs = fileItems.map(function (it) {
    return {
      url: baseUrl + encodeURIComponent(it.id) + '?fields=id,name,mimeType,size,parents&supportsAllDrives=true',
      method: 'get',
      headers: headers,
      muteHttpExceptions: true
    };
  });
  const metaResponses = driveApiFetchAllChunked_(metaReqs, 15);

  // 2) 고유 parentId 기준으로 assertAccessAllowed_ 1회씩만 검증 (타 업체 폴더 접근 엄격 차단 + 속도 6배 향상)
  const verifiedParents = {};
  const downloadJobs = [];
  const results = [];

  for (let i = 0; i < fileItems.length; i++) {
    const reqItem = fileItems[i];
    const mResp = metaResponses[i];
    if (mResp.getResponseCode() < 200 || mResp.getResponseCode() >= 300) {
      results.push({ id: reqItem.id, mode: 'error', error: '파일 메타 조회 실패' });
      continue;
    }
    const meta = JSON.parse(mResp.getContentText() || '{}');
    const parents = meta.parents || [];
    let allowed = false;
    for (let p = 0; p < parents.length; p++) {
      const pid = parents[p];
      if (verifiedParents[pid] === true) {
        allowed = true;
        break;
      }
      try {
        assertAccessAllowed_(session, pid, true, false);
        verifiedParents[pid] = true;
        allowed = true;
        break;
      } catch (e) {
        // 다른 parent 확인
      }
    }
    if (!allowed) {
      // 최후 안전망: 파일 자체 기준 검증
      assertAccessAllowed_(session, reqItem.id, false, false);
    }

    const mime = meta.mimeType || '';
    const rawName = meta.name || reqItem.name || 'unnamed';
    const size = Number(meta.size || 0);
    const exp = getExportInfoForGoogleMime_(mime, rawName);

    if (exp) {
      downloadJobs.push({
        id: reqItem.id,
        fileName: exp.exportName,
        mimeType: exp.exportMime,
        url: baseUrl + encodeURIComponent(reqItem.id) + '/export?mimeType=' + encodeURIComponent(exp.exportMime),
        fallbackUrl: getDirectDownloadUrl_(reqItem.id, mime)
      });
    } else if (mime.indexOf('application/vnd.google-apps.') === 0) {
      results.push({
        id: reqItem.id,
        mode: 'url',
        fileName: rawName,
        downloadUrl: session.isAdmin ? getDirectDownloadUrl_(reqItem.id, mime) : '',
        tooLarge: false,
        size: size
      });
    } else if (size > 15 * 1024 * 1024) {
      results.push({
        id: reqItem.id,
        mode: 'chunked',
        fileId: reqItem.id,
        fileName: rawName,
        mimeType: mime || 'application/octet-stream',
        size: size,
        chunkSize: 8 * 1024 * 1024
      });
    } else {
      downloadJobs.push({
        id: reqItem.id,
        fileName: rawName,
        mimeType: mime || 'application/octet-stream',
        url: baseUrl + encodeURIComponent(reqItem.id) + '?alt=media&supportsAllDrives=true',
        fallbackUrl: getDirectDownloadUrl_(reqItem.id, mime)
      });
    }
  }

  // 3) 실제 파일 바이너리를 Google 내부망 병렬 fetchAll로 한 번에 다운로드
  if (downloadJobs.length > 0) {
    const binReqs = downloadJobs.map(function (job) {
      return {
        url: job.url,
        method: 'get',
        headers: headers,
        muteHttpExceptions: true
      };
    });
    const binResponses = driveApiFetchAllChunked_(binReqs, 10);
    for (let i = 0; i < downloadJobs.length; i++) {
      const job = downloadJobs[i];
      const bResp = binResponses[i];
      if (bResp.getResponseCode() >= 200 && bResp.getResponseCode() < 300) {
        results.push({
          id: job.id,
          mode: 'base64',
          fileName: job.fileName,
          mimeType: job.mimeType,
          base64: Utilities.base64Encode(bResp.getContent())
        });
      } else {
        results.push({
          id: job.id,
          mode: 'url',
          fileName: job.fileName,
          downloadUrl: job.fallbackUrl,
          tooLarge: false
        });
      }
    }
  }

  return { results: results };
}
/* ============================================================================
 * 6. v6.0 PC 실행기(.exe) 자동 패치 API (13.1.Patch_AuDocPortal 연동)
 * ============================================================================ */

function compareSemver_(vA, vB) {
  const a = String(vA || '0').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  const b = String(vB || '0').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const na = a[i] || 0;
    const nb = b[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function extractVersionFromName_(name) {
  const m = String(name || '').match(/v?(\d+\.\d+(?:\.\d+)?)/i);
  return m ? m[1] : '0.0';
}

function checkPcAppUpdate(currentVersion) {
  const patchFolderId = CONFIG.FOLDERS.PATCH_PORTAL;
  if (!patchFolderId) {
    throw new Error('CloudServer 업데이트 저장소가 설정되지 않았습니다.');
  }

  const children = driveApiListChildrenFast_(patchFolderId, false);
  let manifest = null;
  const exeFiles = [];

  for (let i = 0; i < children.length; i++) {
    const f = children[i];
    const name = String(f.name || '');
    const lower = name.toLowerCase();
    if (lower === 'patch_manifest.json' || lower === 'version.json') {
      try {
        const resp = UrlFetchApp.fetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(f.id) + '?alt=media&supportsAllDrives=true',
          { method: 'get', headers: driveApiHeaders_(), muteHttpExceptions: true }
        );
        if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) {
          manifest = JSON.parse(resp.getContentText('UTF-8') || '{}');
        }
      } catch (e) {}
    } else if (/\.exe$/i.test(name)) {
      exeFiles.push({
        id: f.id,
        name: name,
        size: Number(f.size || 0),
        updatedAt: f.modifiedTime || '',
        version: extractVersionFromName_(name)
      });
    }
  }

  if (exeFiles.length === 0) {
    return {
      hasUpdate: false,
      currentVersion: String(currentVersion || '0.0'),
      latestVersion: manifest && manifest.version ? String(manifest.version) : String(currentVersion || '0.0'),
      notes: '13.1.Patch_AuDocPortal 폴더에 등록된 .exe 패치 파일이 아직 없습니다.',
      fileId: '',
      fileName: '',
      size: 0,
      downloadUrl: ''
    };
  }

  // manifest에 지정된 exeFileName이 있으면 최우선 선택, 없으면 버전·수정일 최신순 선택
  let targetExe = null;
  if (manifest && manifest.exeFileName) {
    for (let i = 0; i < exeFiles.length; i++) {
      if (exeFiles[i].name.toLowerCase() === String(manifest.exeFileName).toLowerCase()) {
        targetExe = exeFiles[i];
        break;
      }
    }
  }
  if (!targetExe) {
    exeFiles.sort(function (a, b) {
      const cmp = compareSemver_(b.version, a.version);
      if (cmp !== 0) return cmp;
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
    targetExe = exeFiles[0];
  }

  const latestVersion = (manifest && manifest.version) ? String(manifest.version) : targetExe.version;
  const hasUpdate = compareSemver_(latestVersion, currentVersion || '0.0') > 0;

  return {
    hasUpdate: hasUpdate,
    currentVersion: String(currentVersion || '0.0'),
    latestVersion: latestVersion,
    notes: (manifest && manifest.notes) ? String(manifest.notes) : (targetExe.name + ' 최신 버전 패치'),
    forceUpdate: !!(manifest && manifest.forceUpdate),
    fileId: targetExe.id,
    fileName: targetExe.name,
    size: targetExe.size,
    updatedAt: targetExe.updatedAt,
    downloadUrl: 'https://drive.google.com/uc?export=download&id=' + targetExe.id
  };
}

function downloadPatchChunk(fileId, offset, length) {
  if (!fileId) throw new Error('패치 파일 ID가 누락되었습니다.');
  const patchFolderId = CONFIG.FOLDERS.PATCH_PORTAL;

  // 보안 검증: 반드시 13.1.Patch_AuDocPortal 직하의 .exe 파일만 허용
  const metaUrl = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId)
    + '?fields=id,name,size,parents&supportsAllDrives=true';
  const metaResp = UrlFetchApp.fetch(metaUrl, {
    method: 'get',
    headers: driveApiHeaders_(),
    muteHttpExceptions: true
  });
  if (metaResp.getResponseCode() < 200 || metaResp.getResponseCode() >= 300) {
    throw new Error('패치 파일 정보를 읽을 수 없습니다.');
  }
  const meta = JSON.parse(metaResp.getContentText() || '{}');
  const parents = meta.parents || [];
  if (parents.indexOf(patchFolderId) === -1 || !/\.exe$/i.test(String(meta.name || ''))) {
    throw new Error('허용되지 않은 패치 파일 접근입니다.');
  }

  const totalSize = Number(meta.size || 0);
  const start = Math.max(0, Number(offset || 0));
  const chunkLen = Math.min(5 * 1024 * 1024, Math.max(65536, Number(length || (4 * 1024 * 1024))));
  if (start >= totalSize) {
    return { fileId: fileId, offset: start, totalSize: totalSize, bytesRead: 0, eof: true, base64: '' };
  }
  const end = Math.min(totalSize - 1, start + chunkLen - 1);

  const headers = driveApiHeaders_();
  headers.Range = 'bytes=' + start + '-' + end;
  const binResp = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true',
    { method: 'get', headers: headers, muteHttpExceptions: true }
  );
  const code = binResp.getResponseCode();
  if (code !== 200 && code !== 206) {
    throw new Error('패치 청크 다운로드 실패 (HTTP ' + code + ')');
  }
  const bytes = binResp.getContent();
  return {
    fileId: fileId,
    fileName: meta.name,
    offset: start,
    totalSize: totalSize,
    bytesRead: bytes.length,
    eof: (start + bytes.length) >= totalSize,
    base64: Utilities.base64Encode(bytes)
  };
}


/* ============================================================================
 * 8. v6.1.0: audoc_auth_meta.json 공유 로더 · 파일 필터 · 고객사 전용 결과서 포털
 * ============================================================================ */

function getAuthMetaUpdatedMs_() {
  try {
    const csvFile = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID);
    const parents = csvFile.getParents();
    if (!parents.hasNext()) return 0;
    const it = parents.next().getFilesByName('audoc_auth_meta.json');
    if (!it.hasNext()) return 0;
    return it.next().getLastUpdated().getTime();
  } catch (e) {
    return 0;
  }
}

function getEffectivePortalUserScope_(authMeta, email, isAdmin) {
  if (isAdmin) return null;
  const key = String(email || '').trim().toLowerCase();
  if (!key || !authMeta || !authMeta.userAccessScopes || typeof authMeta.userAccessScopes !== 'object') return null;
  const sc = authMeta.userAccessScopes[key];
  if (!sc || typeof sc !== 'object') return null;
  if (sc.enabled === false) return null;
  return sc;
}

function readAuthMetaPortal_() {
  try {
    const csvFile = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID);
    const parents = csvFile.getParents();
    if (!parents.hasNext()) return {};
    const parent = parents.next();
    const it = parent.getFilesByName('audoc_auth_meta.json');
    if (!it.hasNext()) return {};
    const parsed = JSON.parse(it.next().getBlob().getDataAsString('UTF-8'));
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) {
    return {};
  }
}

function appendClientDownloadActivity_(linkObj, fileName, itemCount, detail) {
  try {
    const csvFile = DriveApp.getFileById(CONFIG.PASSWORD_CSV_FILE_ID);
    const parents = csvFile.getParents();
    if (!parents.hasNext()) return;
    const parent = parents.next();
    const it = parent.getFilesByName('audoc_auth_activity_db.json');
    let db = { retentionDays: 90, activities: [] };
    if (it.hasNext()) {
      try {
        const parsed = JSON.parse(it.next().getBlob().getDataAsString('UTF-8'));
        if (parsed && Array.isArray(parsed.activities)) db = parsed;
      } catch (e) {}
    }
    const nowStr = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
    db.activities.unshift({
      id: 'act_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      timestamp: nowStr,
      username: '고객사링크(' + (linkObj.title || (linkObj.subCompanies || []).join(',')) + ')',
      main_company: linkObj.mainCompany || '',
      app: 'AuDocClientPortal',
      action: 'file_download',
      target: fileName || '',
      count: Number(itemCount || 1),
      detail: detail || '고객사 전용 결과서 홈페이지 다운로드',
    });
    if (db.activities.length > 2000) db.activities = db.activities.slice(0, 2000);
    const text = JSON.stringify(db, null, 2);
    const it2 = parent.getFilesByName('audoc_auth_activity_db.json');
    if (it2.hasNext()) it2.next().setContent(text);
    else parent.createFile('audoc_auth_activity_db.json', text, MimeType.PLAIN_TEXT);
  } catch (e) {}
}

function matchesFileFilter_(fileName, fileFilter) {
  if (!fileFilter || typeof fileFilter !== 'object') return true;
  const name = String(fileName || '').trim();
  const lower = name.toLowerCase();
  const exts = Array.isArray(fileFilter.allowedExts) ? fileFilter.allowedExts.filter(Boolean) : [];
  if (exts.length > 0) {
    const dotIdx = lower.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : '';
    if (exts.indexOf(ext) === -1) return false;
  }
  const kws = Array.isArray(fileFilter.nameKeywords) ? fileFilter.nameKeywords.filter(Boolean) : [];
  if (kws.length > 0) {
    const matched = kws.some(function (kw) {
      return lower.indexOf(String(kw).trim().toLowerCase()) !== -1;
    });
    if (!matched) return false;
  }
  return true;
}

function validateClientLinkAccess_(token, pin, requirePinMatch) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) throw new Error('유효하지 않은 고객사 링크입니다.');
  const authMeta = readAuthMetaPortal_();
  const links = (authMeta && authMeta.clientLinks && typeof authMeta.clientLinks === 'object') ? authMeta.clientLinks : {};
  const link = links[cleanToken];
  if (!link) throw new Error('존재하지 않거나 삭제된 결과서 링크입니다.');
  if (link.active === false) throw new Error('현재 중지된 링크입니다. 담당자에게 문의해 주세요.');
  if (link.expiresAt) {
    const todayKst = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    if (todayKst > String(link.expiresAt).trim()) {
      throw new Error('열람 기한(' + link.expiresAt + ')이 만료된 링크입니다. 담당자에게 새 링크를 요청해 주세요.');
    }
  }
  const requiredPin = String(link.pin || '').trim();
  const inputPin = String(pin || '').trim();
  const pinMatched = (!requiredPin) || (inputPin === requiredPin);
  if (requirePinMatch && !pinMatched) {
    throw new Error('비밀번호(PIN)가 일치하지 않습니다.');
  }
  return { link: link, requiresPin: Boolean(requiredPin), pinMatched: pinMatched };
}

function resolveClientLinkFolders_(link) {
  const buyersRoot = DriveApp.getFolderById(CONFIG.FOLDERS.AUDOC_BUYERS);
  const mainBuyerFolder = findCompanySubfolder_(buyersRoot, link.mainCompany);
  const photoRoot = link.allowPhoto ? DriveApp.getFolderById(CONFIG.FOLDERS.PHOTO_SHARE) : null;
  const mainPhotoFolder = (photoRoot && link.mainCompany) ? findCompanySubfolder_(photoRoot, link.mainCompany) : null;

  const targets = [];
  const subNames = Array.isArray(link.subCompanies) ? link.subCompanies : [];
  subNames.forEach(function (subName) {
    if (mainBuyerFolder) {
      const sf = findCompanySubfolder_(mainBuyerFolder, subName);
      if (sf) targets.push({ subCompany: subName, source: '문서', folder: sf, folderId: sf.getId() });
    }
    if (mainPhotoFolder) {
      const pf = findCompanySubfolder_(mainPhotoFolder, subName);
      if (pf) targets.push({ subCompany: subName, source: '사진', folder: pf, folderId: pf.getId() });
    }
  });
  return { mainBuyerFolder: mainBuyerFolder, targets: targets };
}

function findAutoLogoDataUrl_(targets, mainBuyerFolder) {
  const searchFolders = [];
  targets.forEach(function (t) { if (t.source === '문서' && t.folder) searchFolders.push(t.folder); });
  if (mainBuyerFolder) searchFolders.push(mainBuyerFolder);

  for (let i = 0; i < searchFolders.length; i++) {
    try {
      const files = searchFolders[i].getFiles();
      while (files.hasNext()) {
        const f = files.next();
        const nm = String(f.getName() || '').toLowerCase();
        const isImg = /\.(png|jpe?g|webp|svg)$/i.test(nm);
        if (isImg && (nm.indexOf('logo') !== -1 || nm.indexOf('로고') !== -1)) {
          if (f.getSize() <= 2 * 1024 * 1024) {
            const blob = f.getBlob();
            const mime = blob.getContentType() || 'image/png';
            return 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
          }
        }
      }
    } catch (e) {}
  }
  return '';
}

function walkClientPortalFiles_(folder, subCompany, source, relPath, depth, fileFilter, outList) {
  if (depth > 4 || outList.length >= 400) return;
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    const nm = f.getName();
    if (!matchesFileFilter_(nm, fileFilter)) continue;
    const lower = nm.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const ext = dot >= 0 ? lower.slice(dot + 1) : '';
    outList.push({
      id: f.getId(),
      name: nm,
      size: f.getSize(),
      mimeType: f.getMimeType(),
      modifiedTime: Utilities.formatDate(f.getLastUpdated(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'),
      ext: ext,
      subCompany: subCompany,
      source: source,
      relPath: relPath || '',
    });
    if (outList.length >= 400) return;
  }
  const subs = folder.getFolders();
  while (subs.hasNext()) {
    const sf = subs.next();
    const nextRel = relPath ? (relPath + ' / ' + sf.getName()) : sf.getName();
    walkClientPortalFiles_(sf, subCompany, source, nextRel, depth + 1, fileFilter, outList);
  }
}

function isFileInsideTargets_(fileId, targets) {
  const allowedIds = {};
  targets.forEach(function (t) { allowedIds[t.folderId] = true; });
  const file = DriveApp.getFileById(fileId);
  const queue = [];
  const visited = {};
  const ps = file.getParents();
  while (ps.hasNext()) queue.push(ps.next());
  let depth = 0;
  while (queue.length > 0 && depth < 30) {
    const p = queue.shift();
    const pid = p.getId();
    if (visited[pid]) continue;
    visited[pid] = true;
    depth++;
    if (allowedIds[pid]) return file;
    const gp = p.getParents();
    while (gp.hasNext()) queue.push(gp.next());
  }
  return null;
}

function getClientPortalInfo(token, pin) {
  const check = validateClientLinkAccess_(token, pin, false);
  const link = check.link;
  const resolved = resolveClientLinkFolders_(link);

  let logoDataUrl = '';
  if (link.logoMode === 'data' || link.logoMode === 'url') {
    logoDataUrl = link.logoValue || '';
  } else {
    logoDataUrl = findAutoLogoDataUrl_(resolved.targets, resolved.mainBuyerFolder);
  }

  const branding = {
    title: link.title || ((link.subCompanies || [])[0] ? (link.subCompanies[0] + ' 결과서 다운로드') : '결과서 다운로드 센터'),
    subtitle: link.subtitle || '정보통신설비 유지보수·성능점검 결과서 다운로드 센터',
    mainCompany: link.mainCompany || '',
    subCompanies: link.subCompanies || [],
    contactInfo: link.contactInfo || '',
    logoDataUrl: logoDataUrl,
    expiresAt: link.expiresAt || '',
    allowedExts: link.allowedExts || [],
    nameKeywords: link.nameKeywords || [],
    allowPhoto: Boolean(link.allowPhoto),
  };

  if (check.requiresPin && !check.pinMatched) {
    return {
      requiresPin: true,
      verified: false,
      pinError: Boolean(String(pin || '').trim()),
      branding: branding,
      files: [],
    };
  }

  const fileFilter = { allowedExts: link.allowedExts || [], nameKeywords: link.nameKeywords || [] };
  const files = [];
  resolved.targets.forEach(function (t) {
    walkClientPortalFiles_(t.folder, t.subCompany, t.source, '', 0, fileFilter, files);
  });
  files.sort(function (a, b) {
    return String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')) || naturalCompare_(a.name, b.name);
  });

  return {
    requiresPin: check.requiresPin,
    verified: true,
    pinError: false,
    branding: branding,
    files: files,
  };
}

function downloadClientPortalFile(token, pin, fileId) {
  const check = validateClientLinkAccess_(token, pin, true);
  const link = check.link;
  const resolved = resolveClientLinkFolders_(link);
  const file = isFileInsideTargets_(fileId, resolved.targets);
  if (!file) throw new Error('접근 권한이 없는 파일입니다.');

  const fileFilter = { allowedExts: link.allowedExts || [], nameKeywords: link.nameKeywords || [] };
  if (!matchesFileFilter_(file.getName(), fileFilter)) {
    throw new Error('이 링크에서 허용되지 않은 파일 형식입니다.');
  }

  const blob = file.getBlob();
  const base64 = Utilities.base64Encode(blob.getBytes());
  appendClientDownloadActivity_(link, file.getName(), 1, '고객사 전용 홈페이지 개별 다운로드');
  return {
    id: file.getId(),
    name: file.getName(),
    mimeType: blob.getContentType() || file.getMimeType() || 'application/octet-stream',
    size: file.getSize(),
    base64: base64,
  };
}

function getClientPortalFilesBatchForZip(token, pin, fileIds) {
  const check = validateClientLinkAccess_(token, pin, true);
  const link = check.link;
  const resolved = resolveClientLinkFolders_(link);
  const fileFilter = { allowedExts: link.allowedExts || [], nameKeywords: link.nameKeywords || [] };
  const ids = Array.isArray(fileIds) ? fileIds.slice(0, 20) : [];
  const results = [];
  ids.forEach(function (fid) {
    try {
      const file = isFileInsideTargets_(fid, resolved.targets);
      if (!file) return;
      if (!matchesFileFilter_(file.getName(), fileFilter)) return;
      const blob = file.getBlob();
      results.push({
        id: file.getId(),
        name: file.getName(),
        mimeType: blob.getContentType() || file.getMimeType() || 'application/octet-stream',
        size: file.getSize(),
        base64: Utilities.base64Encode(blob.getBytes()),
      });
    } catch (e) {}
  });
  if (results.length > 0) {
    appendClientDownloadActivity_(link, results.map(function (r) { return r.name; }).slice(0, 3).join(', '), results.length, '고객사 전용 홈페이지 일괄 ZIP 다운로드');
  }
  return { files: results };
}


/* ============================================================================
 * 10. DriveCam Pro (캠프로) GAS 보안 프록시 & 분할 업로드 (v6.5.0)
 *     - 5.1.PHOTO(기업체) 폴더를 '제한됨(비공개)'으로 잠궈도 캠프로 100% 정상 작동
 *     - 세션 + 주기업/하위기업 격리(assertAccessAllowed_) 엄격 적용
 * ============================================================================ */

function getCamproPhotoRoot_(session) {
  const roots = (session && session.roots) || {};
  const photo = roots.photo;
  if (!photo || !photo.folderId) {
    throw new Error('사진공유폴더(5.1.PHOTO) 접근 권한이 없습니다. 관리자에게 문의하세요.');
  }
  return photo;
}

function assertCamproItemAccess_(session, itemId, isFolderHint, requireWrite) {
  const photoRoot = getCamproPhotoRoot_(session);
  const resolvedId = (itemId === 'root' || !itemId) ? photoRoot.folderId : String(itemId);
  let matchedRoot = null;
  if (isFolderHint === true || isFolderHint === false) {
    matchedRoot = assertAccessAllowed_(session, resolvedId, isFolderHint, !!requireWrite);
  } else {
    try {
      matchedRoot = assertAccessAllowed_(session, resolvedId, true, !!requireWrite);
    } catch (e1) {
      matchedRoot = assertAccessAllowed_(session, resolvedId, false, !!requireWrite);
    }
  }
  if (!session.isAdmin && matchedRoot) {
    const isPhotoKey = matchedRoot.key === 'photo';
    const isPhotoFolder = matchedRoot.folderId ? (matchedRoot.folderId === photoRoot.folderId) : isPhotoKey;
    if (!isPhotoKey && !isPhotoFolder) {
      throw new Error('캠프로는 배정된 사진공유폴더(5.1.PHOTO) 내에서만 접근할 수 있습니다.');
    }
  }
  return { resolvedId: resolvedId, photoRoot: photoRoot, matchedRoot: matchedRoot };
}

function camproDriveProxy(sessionToken, method, path, query, bodyJson, isBinary) {
  const session = requireSession_(sessionToken);
  const photoRoot = getCamproPhotoRoot_(session);
  const upperMethod = String(method || 'GET').toUpperCase();
  const cleanPath = String(path || '').replace(/^\/+/, '');
  const qObj = (query && typeof query === 'object') ? Object.assign({}, query) : {};
  const headers = driveApiHeaders_();

  // 1) GET /files (목록 조회 및 검색)
  if (upperMethod === 'GET' && cleanPath === 'files') {
    let qStr = String(qObj.q || '');
    // 'root' in parents -> 배정된 사진 루트 폴더로 자동 매핑
    qStr = qStr.replace(/'root'\s+in\s+parents/gi, "'" + photoRoot.folderId + "' in parents");
    let targetParentId = null;
    const parentMatch = qStr.match(/'([^']+)'\s+in\s+parents/i);
    if (parentMatch && parentMatch[1]) {
      targetParentId = parentMatch[1];
      try {
        assertCamproItemAccess_(session, targetParentId, true, false);
      } catch (permErr) {
        // v6.7.4: 계정 전환 직후 구버전 앱이 이전 계정의 폴더 ID를 요청할 때 강제 로그아웃되지 않도록 본인 사진 루트로 안전 폴백
        qStr = qStr.replace("'" + targetParentId + "' in parents", "'" + photoRoot.folderId + "' in parents");
        targetParentId = photoRoot.folderId;
      }
    } else if (/sharedWithMe\s*=\s*true/i.test(qStr)) {
      // 공유폴더 탭: 비공개 잠금 환경에서는 배정된 사진 루트 자체의 하위 폴더를 표시
      qStr = "'" + photoRoot.folderId + "' in parents and trashed = false";
      targetParentId = photoRoot.folderId;
    } else if (/trashed\s*=\s*true/i.test(qStr) || /starred\s*=\s*true/i.test(qStr)) {
      // 휴지통/즐겨찾기 검색 시 사용자 사진 루트 하위 항목만 필터링하도록 표시
      targetParentId = null;
    } else {
      // 부모 지정 없는 일반 검색은 사진 루트 하위로 강제 제한
      qStr = qStr ? ("'" + photoRoot.folderId + "' in parents and (" + qStr + ")") : ("'" + photoRoot.folderId + "' in parents and trashed = false");
      targetParentId = photoRoot.folderId;
    }

    qObj.q = qStr;
    qObj.supportsAllDrives = 'true';
    qObj.includeItemsFromAllDrives = 'true';

    const qs = Object.keys(qObj).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(String(qObj[k]));
    }).join('&');

    const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files?' + qs, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    let parsed = {};
    try { parsed = JSON.parse(res.getContentText() || '{}'); } catch (e) {}

    if (code >= 200 && code < 300 && Array.isArray(parsed.files)) {
      // 하위기업 격리 계정이 사진 루트를 조회할 때 허용된 하위기업 폴더만 필터링
      const allowedSubs = Array.isArray(photoRoot.allowedSubFolderIds) ? photoRoot.allowedSubFolderIds : [];
      if (targetParentId === photoRoot.folderId && allowedSubs.length > 0 && !session.isAdmin) {
        const allowSet = {};
        allowedSubs.forEach(function (sid) { allowSet[sid] = true; });
        parsed.files = parsed.files.filter(function (f) { return !!allowSet[f.id]; });
      } else if (!targetParentId && !session.isAdmin) {
        // 전역 쿼리(휴지통 등) 결과 중 권한 범위 밖 항목 제거
        parsed.files = parsed.files.filter(function (f) {
          try {
            const isDir = f.mimeType === 'application/vnd.google-apps.folder';
            assertCamproItemAccess_(session, f.id, isDir, false);
            return true;
          } catch (e) {
            return false;
          }
        });
      }
      // 사진공유폴더 확장자 정책이 지정된 경우 일반 파일에만 적용 (폴더는 항상 노출)
      const photoFileFilter = getFolderFileFilter_(session, 'photo');
      if (photoFileFilter && !session.isAdmin) {
        parsed.files = parsed.files.filter(function (f) {
          if (f.mimeType === 'application/vnd.google-apps.folder') return true;
          return matchesFileFilter_(f.name || '', photoFileFilter);
        });
      }
    }
    return { ok: code >= 200 && code < 300, status: code, data: parsed };
  }

  // 2) POST /files (폴더 생성 등 메타데이터 생성)
  if (upperMethod === 'POST' && cleanPath === 'files') {
    let bodyObj = {};
    try { bodyObj = typeof bodyJson === 'string' ? JSON.parse(bodyJson || '{}') : (bodyJson || {}); } catch (e) {}
    if (!Array.isArray(bodyObj.parents) || bodyObj.parents.length === 0) {
      bodyObj.parents = [photoRoot.folderId];
    } else {
      bodyObj.parents = bodyObj.parents.map(function (pid) {
        return pid === 'root' ? photoRoot.folderId : pid;
      });
    }
    assertCamproItemAccess_(session, bodyObj.parents[0], true, true);
    qObj.supportsAllDrives = 'true';
    const qs = Object.keys(qObj).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(String(qObj[k]));
    }).join('&');
    const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files?' + qs, {
      method: 'post',
      contentType: 'application/json',
      headers: headers,
      payload: JSON.stringify(bodyObj),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    let parsed = {};
    try { parsed = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
    return { ok: code >= 200 && code < 300, status: code, data: parsed };
  }

  // 3) POST /files/<id>/copy (파일 복사)
  const copyMatch = cleanPath.match(/^files\/([^\/]+)\/copy$/);
  if (upperMethod === 'POST' && copyMatch) {
    const srcId = decodeURIComponent(copyMatch[1]);
    assertCamproItemAccess_(session, srcId, false, false);
    let bodyObj = {};
    try { bodyObj = typeof bodyJson === 'string' ? JSON.parse(bodyJson || '{}') : (bodyJson || {}); } catch (e) {}
    if (Array.isArray(bodyObj.parents) && bodyObj.parents.length > 0) {
      bodyObj.parents = bodyObj.parents.map(function (pid) { return pid === 'root' ? photoRoot.folderId : pid; });
      assertCamproItemAccess_(session, bodyObj.parents[0], true, true);
    }
    qObj.supportsAllDrives = 'true';
    const qs = Object.keys(qObj).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(String(qObj[k]));
    }).join('&');
    const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(srcId) + '/copy?' + qs, {
      method: 'post',
      contentType: 'application/json',
      headers: headers,
      payload: JSON.stringify(bodyObj),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    let parsed = {};
    try { parsed = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
    return { ok: code >= 200 && code < 300, status: code, data: parsed };
  }

  // 4) GET / PATCH / DELETE /files/<id>
  const itemMatch = cleanPath.match(/^files\/([^\/]+)$/);
  if (itemMatch) {
    const rawId = decodeURIComponent(itemMatch[1]);
    const requireWrite = (upperMethod === 'PATCH' || upperMethod === 'DELETE');
    let targetId = photoRoot.folderId;
    if (upperMethod === 'GET' && !isBinary) {
      try {
        const checked = assertCamproItemAccess_(session, rawId, null, false);
        targetId = checked.resolvedId;
      } catch (permErr) {
        targetId = photoRoot.folderId;
      }
    } else {
      const checked = assertCamproItemAccess_(session, rawId, null, requireWrite);
      targetId = checked.resolvedId;
    }

    if (upperMethod === 'PATCH' && qObj.addParents) {
      const addList = String(qObj.addParents).split(',').map(function (p) {
        return p.trim() === 'root' ? photoRoot.folderId : p.trim();
      });
      addList.forEach(function (pid) { assertCamproItemAccess_(session, pid, true, true); });
      qObj.addParents = addList.join(',');
    }
    if (upperMethod === 'PATCH' && qObj.removeParents) {
      qObj.removeParents = String(qObj.removeParents).split(',').map(function (p) {
        return p.trim() === 'root' ? photoRoot.folderId : p.trim();
      }).join(',');
    }

    qObj.supportsAllDrives = 'true';
    const qs = Object.keys(qObj).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(String(qObj[k]));
    }).join('&');
    const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(targetId) + '?' + qs;

    if (upperMethod === 'GET' && (isBinary || qObj.alt === 'media')) {
      const res = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code < 200 || code >= 300) {
        return { ok: false, status: code, error: '파일 다운로드 실패 (HTTP ' + code + ')' };
      }
      const bytes = res.getContent();
      const ct = (res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || 'application/octet-stream');
      return {
        ok: true,
        status: code,
        isBinary: true,
        mimeType: ct,
        base64: Utilities.base64Encode(bytes),
      };
    }

    const fetchOpts = {
      method: upperMethod.toLowerCase(),
      headers: headers,
      muteHttpExceptions: true,
    };
    if (upperMethod === 'PATCH' && bodyJson) {
      fetchOpts.contentType = 'application/json';
      fetchOpts.payload = typeof bodyJson === 'string' ? bodyJson : JSON.stringify(bodyJson);
    }
    const res = UrlFetchApp.fetch(url, fetchOpts);
    const code = res.getResponseCode();
    let parsed = {};
    try { parsed = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
    return { ok: code >= 200 && code < 300, status: code, data: parsed };
  }

  throw new Error('허용되지 않은 CloudServer API 요청입니다: ' + upperMethod + ' /' + cleanPath);
}

function camproUploadSingle(sessionToken, folderId, fileName, mimeType, base64Data) {
  const session = requireSession_(sessionToken);
  const checked = assertCamproItemAccess_(session, folderId || 'root', true, true);
  const targetFolderId = checked.resolvedId;
  const cleanName = String(fileName || ('IMG_' + Date.now() + '.jpg')).trim();
  const cleanMime = String(mimeType || 'image/jpeg').trim();
  const photoUpFilter = getFolderFileFilter_(session, 'photo');
  if (photoUpFilter && photoUpFilter.allowedExts && photoUpFilter.allowedExts.length > 0 && !matchesAllowedExtsOnly_(cleanName, photoUpFilter.allowedExts)) {
    throw new Error('사진공유폴더에서 허용되지 않은 파일 확장자입니다. (허용: ' + photoUpFilter.allowedExts.join(', ') + ')');
  }

  const bytes = Utilities.base64Decode(String(base64Data || ''));
  if (!bytes || bytes.length <= 0) {
    throw new Error('업로드할 파일 데이터가 비어 있습니다.');
  }

  const boundary = 'campro_mp_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  const meta = {
    name: cleanName,
    mimeType: cleanMime,
    parents: [targetFolderId],
  };
  const headStr =
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(meta) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + cleanMime + '\r\n\r\n';
  const tailStr = '\r\n--' + boundary + '--';

  const headBytes = Utilities.newBlob(headStr, 'text/plain').getBytes();
  const tailBytes = Utilities.newBlob(tailStr, 'text/plain').getBytes();
  const payloadBytes = headBytes.concat(bytes, tailBytes);

  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,thumbnailLink,parents',
    {
      method: 'post',
      contentType: 'multipart/related; boundary=' + boundary,
      headers: driveApiHeaders_(),
      payload: payloadBytes,
      muteHttpExceptions: true,
    }
  );
  const code = res.getResponseCode();
  if (code === 200 || code === 201) {
    let fileObj = {};
    try { fileObj = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
    return { ok: true, done: true, file: fileObj };
  }
  throw new Error('원샷 업로드 실패 (HTTP ' + code + '): ' + res.getContentText().slice(0, 200));
}

function camproUploadInit(sessionToken, folderId, fileName, mimeType, totalSize) {
  const session = requireSession_(sessionToken);
  const checked = assertCamproItemAccess_(session, folderId || 'root', true, true);
  const targetFolderId = checked.resolvedId;
  const cleanName = String(fileName || ('IMG_' + Date.now() + '.jpg')).trim();
  const cleanMime = String(mimeType || 'application/octet-stream').trim();
  const sizeNum = Number(totalSize || 0);
  if (sizeNum <= 0) throw new Error('업로드할 파일 크기가 올바르지 않습니다.');
  const photoUpFilter = getFolderFileFilter_(session, 'photo');
  if (photoUpFilter && photoUpFilter.allowedExts && photoUpFilter.allowedExts.length > 0 && !matchesAllowedExtsOnly_(cleanName, photoUpFilter.allowedExts)) {
    throw new Error('사진공유폴더에서 허용되지 않은 파일 확장자입니다. (허용: ' + photoUpFilter.allowedExts.join(', ') + ')');
  }

  const headers = driveApiHeaders_();
  headers['X-Upload-Content-Type'] = cleanMime;
  headers['X-Upload-Content-Length'] = String(sizeNum);

  const meta = {
    name: cleanName,
    mimeType: cleanMime,
    parents: [targetFolderId],
  };

  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,thumbnailLink,parents',
    {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: headers,
      payload: JSON.stringify(meta),
      muteHttpExceptions: true,
    }
  );
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('업로드 세션 초기화 실패 (HTTP ' + code + '): ' + res.getContentText().slice(0, 200));
  }
  const respHeaders = res.getAllHeaders ? res.getAllHeaders() : res.getHeaders();
  const uploadUrl = respHeaders['Location'] || respHeaders['location'] || '';
  if (!uploadUrl) throw new Error('CloudServer 업로드 세션을 초기화하지 못했습니다.');

  const uploadId = 'cu_' + Utilities.getUuid().replace(/-/g, '');
  const cacheVal = JSON.stringify({
    uploadUrl: uploadUrl,
    folderId: targetFolderId,
    fileName: cleanName,
    mimeType: cleanMime,
    totalSize: sizeNum,
    email: session.email,
  });
  CacheService.getScriptCache().put(uploadId, cacheVal, 21600);
  return { ok: true, uploadId: uploadId, chunkSize: 2 * 1024 * 1024 };
}

function camproUploadChunk(sessionToken, uploadId, offset, totalSize, base64Chunk) {
  const session = requireSession_(sessionToken);
  const raw = CacheService.getScriptCache().get(String(uploadId || ''));
  if (!raw) throw new Error('업로드 세션이 만료되었습니다. 재업로드를 시도해 주세요.');
  const meta = JSON.parse(raw);
  if (meta.email !== session.email) throw new Error('업로드 세션 권한이 일치하지 않습니다.');

  const bytes = Utilities.base64Decode(String(base64Chunk || ''));
  const start = Number(offset || 0);
  const total = Number(totalSize || meta.totalSize || bytes.length);
  const end = start + bytes.length - 1;

  const res = UrlFetchApp.fetch(meta.uploadUrl, {
    method: 'put',
    contentType: meta.mimeType || 'application/octet-stream',
    headers: {
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
    },
    payload: bytes,
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 308) {
    return { ok: true, done: false, nextOffset: end + 1 };
  }
  if (code === 200 || code === 201) {
    CacheService.getScriptCache().remove(String(uploadId));
    let fileObj = {};
    try { fileObj = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
    // v6.7.1: 업로드 응답 지연(+1~1.5초) 제거를 위해 건별 동기 활동로그 호출 제거 (클라이언트 비동기 배치 보고 사용)
    return { ok: true, done: true, file: fileObj };
  }
  throw new Error('청크 업로드 실패 (HTTP ' + code + '): ' + res.getContentText().slice(0, 200));
}


/* ============================================================================
 * 11. DriveCam Pro (캠프로) 자체 OTA 자동 업데이트 엔드포인트 (v6.5.1)
 *     - 구글 드라이브 캠프로 배포 폴더(비공개 가능)에서 최신 manifest/HTML 제공
 *     - SHA-256 무결성 해시 자동 계산 및 반환
 * ============================================================================ */

const CAMPRO_OTA_FOLDER_ID_ = '1BnLPp69XvQZM7y4eDmUYiLEJwPf4KbmW';

function sha256Hex_(text) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text || ''), Utilities.Charset.UTF_8);
  return digest.map(function (b) {
    const v = b < 0 ? b + 256 : b;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function findLatestFileByNameInFolder_(folder, exactName) {
  const it = folder.getFilesByName(exactName);
  let latest = null;
  while (it.hasNext()) {
    const f = it.next();
    if (!latest || f.getLastUpdated().getTime() > latest.getLastUpdated().getTime()) {
      latest = f;
    }
  }
  return latest;
}

function checkCamproUpdate(currentVersion, builtinVersion) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'CAMPRO_OTA_MANIFEST_V2';
  try {
    const cached = cache.get(cacheKey);
    if (cached) {
      const obj = JSON.parse(cached);
      if (obj && obj.ok) return obj;
    }
  } catch (e) {}

  const folder = DriveApp.getFolderById(CAMPRO_OTA_FOLDER_ID_);
  const manifestFile = findLatestFileByNameInFolder_(folder, 'campro_ota_manifest.json');
  if (!manifestFile) {
    return {
      ok: true,
      available: false,
      version: String(currentVersion || '0.0.0'),
      message: '등록된 캠프로 OTA 매니페스트가 없습니다.',
    };
  }
  let manifest = {};
  try {
    manifest = JSON.parse(manifestFile.getBlob().getDataAsString('UTF-8') || '{}');
  } catch (e) {
    throw new Error('campro_ota_manifest.json 형식이 올바르지 않습니다.');
  }
  const remoteVer = String(manifest.version || '').replace(/^v/i, '').trim();
  if (!remoteVer) {
    throw new Error('campro_ota_manifest.json에 version 필드가 없습니다.');
  }
  const out = {
    ok: true,
    available: true,
    source: 'gas',
    version: remoteVer,
    minApkVersion: String(manifest.minApkVersion || '').replace(/^v/i, '').trim(),
    sha256: String(manifest.sha256 || '').trim().toLowerCase(),
    appFileName: String(manifest.appFileName || 'campro_app.html').trim(),
    notes: String(manifest.notes || '').trim(),
    releasedAt: String(manifest.releasedAt || manifestFile.getLastUpdated().toISOString().slice(0, 10)),
    apkUrl: String(manifest.apkUrl || '').trim(),
  };
  try { cache.put(cacheKey, JSON.stringify(out), 60); } catch (e) {}
  return out;
}

function getCamproOtaPackage(requestedVersion, acceptGzip) {
  const folder = DriveApp.getFolderById(CAMPRO_OTA_FOLDER_ID_);
  const manifestFile = findLatestFileByNameInFolder_(folder, 'campro_ota_manifest.json');
  let manifest = {};
  if (manifestFile) {
    try { manifest = JSON.parse(manifestFile.getBlob().getDataAsString('UTF-8') || '{}'); } catch (e) {}
  }
  const appFileName = String(manifest.appFileName || 'campro_app.html').trim();
  const htmlFile = findLatestFileByNameInFolder_(folder, appFileName);
  if (!htmlFile) {
    throw new Error('OTA 앱 패키지 파일(' + appFileName + ')을 찾을 수 없습니다.');
  }
  const htmlText = htmlFile.getBlob().getDataAsString('UTF-8');
  if (!htmlText || htmlText.length < 50000 || htmlText.indexOf('appScreen') === -1 || htmlText.indexOf('</html>') === -1) {
    throw new Error('서버의 OTA 앱 파일이 손상되었거나 불완전합니다.');
  }
  const computedSha256 = sha256Hex_(htmlText);
  const expectedSha256 = String(manifest.sha256 || '').trim().toLowerCase();
  if (expectedSha256 && expectedSha256 !== computedSha256) {
    throw new Error('서버 OTA 파일의 SHA-256 무결성 해시가 일치하지 않습니다.');
  }
  const verStr = String(manifest.version || requestedVersion || '').replace(/^v/i, '').trim();
  if (acceptGzip) {
    try {
      const gzBlob = Utilities.gzip(Utilities.newBlob(htmlText, 'text/html; charset=UTF-8', 'campro_app.html'));
      const gzB64 = Utilities.base64Encode(gzBlob.getBytes());
      return {
        ok: true,
        version: verStr,
        sha256: computedSha256,
        size: htmlText.length,
        encoding: 'gzip-base64',
        htmlGzipBase64: gzB64,
      };
    } catch (gzErr) {}
  }
  return {
    ok: true,
    version: verStr,
    sha256: computedSha256,
    size: htmlText.length,
    html: htmlText,
  };
}

/* ============================================================================
 * CI/CD (GitHub Actions) 전용 구글 드라이브 직통 업로드 세션 발급 (v6.7.3)
 * - rclone/Google Cloud OAuth 없이 기존 GAS 계정 권한으로 Resumable Upload URL 발급
 * - 스크립트 속성 'CI_DEPLOY_SECRET'과 GitHub Secret 'AUDOC_DEPLOY_SECRET' 일치 검증
 * ============================================================================ */
function ciInitDriveUpload(deploySecret, target, fileName, mimeType) {
  const expected = String(PropertiesService.getScriptProperties().getProperty('CI_DEPLOY_SECRET') || '').trim();
  if (!expected) {
    throw new Error('GAS 스크립트 속성(CI_DEPLOY_SECRET)이 아직 설정되지 않았습니다.');
  }
  const provided = String(deploySecret || '').trim();
  if (!provided || provided !== expected) {
    throw new Error('배포 비밀번호(AUDOC_DEPLOY_SECRET)가 일치하지 않습니다.');
  }

  const targetKey = String(target || '').trim().toLowerCase();
  const folderMap = {
    program: CONFIG.FOLDERS.PROGRAM_PORTAL, // 10.Program > 12,AuDocPortal
    patch: CONFIG.FOLDERS.PATCH_PORTAL,     // 13.1.Patch_AuDocPortal
  };
  const folderId = folderMap[targetKey];
  if (!folderId) {
    throw new Error('허용되지 않은 업로드 대상 폴더입니다: ' + targetKey);
  }

  const safeName = String(fileName || '').replace(/[\\/]+/g, '').trim();
  if (!safeName || safeName.indexOf('..') !== -1) {
    throw new Error('유효하지 않은 파일명입니다.');
  }
  if (!/\.(exe|json|apk|zip)$/i.test(safeName)) {
    throw new Error('허용되지 않은 파일 확장자입니다: ' + safeName);
  }

  const contentType = String(mimeType || 'application/octet-stream').trim();

  // 동일 파일명이 이미 있으면 덮어쓰기(PATCH), 없으면 신규 생성(POST)
  let existingId = '';
  try {
    const children = driveApiListChildrenFast_(folderId, false);
    for (let i = 0; i < children.length; i++) {
      if (String(children[i].name || '').toLowerCase() === safeName.toLowerCase()) {
        existingId = children[i].id;
        break;
      }
    }
  } catch (e) {}

  let initUrl = '';
  let method = 'post';
  let metaPayload = {};
  if (existingId) {
    initUrl = 'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(existingId) + '?uploadType=resumable&supportsAllDrives=true';
    method = 'patch';
    metaPayload = { name: safeName };
  } else {
    initUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true';
    method = 'post';
    metaPayload = { name: safeName, parents: [folderId] };
  }

  const headers = driveApiHeaders_();
  headers['X-Upload-Content-Type'] = contentType;

  const resp = UrlFetchApp.fetch(initUrl, {
    method: method,
    contentType: 'application/json; charset=UTF-8',
    headers: headers,
    payload: JSON.stringify(metaPayload),
    muteHttpExceptions: true,
  });

  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Drive 업로드 세션 발급 실패 (HTTP ' + code + '): ' + resp.getContentText().slice(0, 300));
  }

  const respHeaders = resp.getAllHeaders ? resp.getAllHeaders() : resp.getHeaders();
  let uploadUrl = '';
  for (const k in respHeaders) {
    if (String(k).toLowerCase() === 'location') {
      uploadUrl = Array.isArray(respHeaders[k]) ? respHeaders[k][0] : String(respHeaders[k]);
      break;
    }
  }
  if (!uploadUrl) {
    throw new Error('Drive Resumable Upload URL(Location 헤더)을 받지 못했습니다.');
  }

  return {
    uploadUrl: uploadUrl,
    folderId: folderId,
    fileName: safeName,
    mode: existingId ? 'update' : 'create',
  };
}


/* ============================================================================
 * 오독포탈 구글 드라이브 OTA 자동 업데이트 API (v6.8.0)
 * - 13.1.Patch_AuDocPortal 폴더의 portal_ota_manifest.json, portal_app.html,
 *   portal_client_app.html을 읽어 Gzip + SHA-256 무결성 검증 후 전송
 * ============================================================================ */
function checkPortalOtaUpdate(currentVersion, force) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'PORTAL_OTA_MANIFEST_V1';
  if (!force) {
    try {
      const cached = cache.get(cacheKey);
      if (cached) {
        const obj = JSON.parse(cached);
        if (obj && obj.ok) return obj;
      }
    } catch (e) {}
  }

  const folder = DriveApp.getFolderById(CONFIG.FOLDERS.PATCH_PORTAL);
  const manifestFile = findLatestFileByNameInFolder_(folder, 'portal_ota_manifest.json');
  if (!manifestFile) {
    return {
      ok: true,
      available: false,
      version: String(currentVersion || '0.0.0'),
      message: '등록된 CloudServer 업데이트 정보가 없습니다.',
    };
  }

  let manifest = {};
  try {
    manifest = JSON.parse(manifestFile.getBlob().getDataAsString('UTF-8') || '{}');
  } catch (e) {
    throw new Error('portal_ota_manifest.json 형식이 올바르지 않습니다.');
  }

  const remoteVer = String(manifest.version || '').replace(/^v/i, '').trim();
  if (!remoteVer) {
    throw new Error('portal_ota_manifest.json에 version 필드가 없습니다.');
  }

  const out = {
    ok: true,
    available: true,
    source: 'cloudserver',
    version: remoteVer,
    sha256: String(manifest.sha256 || '').trim().toLowerCase(),
    appFileName: String(manifest.appFileName || 'portal_app.html').trim(),
    clientVersion: String(manifest.clientVersion || remoteVer).replace(/^v/i, '').trim(),
    clientSha256: String(manifest.clientSha256 || '').trim().toLowerCase(),
    clientFileName: String(manifest.clientFileName || 'portal_client_app.html').trim(),
    notes: String(manifest.notes || '').trim(),
    releasedAt: String(manifest.releasedAt || manifestFile.getLastUpdated().toISOString().slice(0, 10)),
  };

  try { cache.put(cacheKey, JSON.stringify(out), 60); } catch (e) {}
  return out;
}

function getPortalOtaPackage(target, requestedVersion, acceptGzip) {
  const isClient = String(target || 'portal').trim().toLowerCase() === 'client';
  const folder = DriveApp.getFolderById(CONFIG.FOLDERS.PATCH_PORTAL);
  const manifestFile = findLatestFileByNameInFolder_(folder, 'portal_ota_manifest.json');
  let manifest = {};
  if (manifestFile) {
    try { manifest = JSON.parse(manifestFile.getBlob().getDataAsString('UTF-8') || '{}'); } catch (e) {}
  }

  const fileName = isClient
    ? String(manifest.clientFileName || 'portal_client_app.html').trim()
    : String(manifest.appFileName || 'portal_app.html').trim();

  const htmlFile = findLatestFileByNameInFolder_(folder, fileName);
  if (!htmlFile) {
    throw new Error('CloudServer 업데이트 패키지를 찾을 수 없습니다.');
  }

  const htmlText = htmlFile.getBlob().getDataAsString('UTF-8');
  const minBytes = isClient ? 5000 : 50000;
  if (!htmlText || htmlText.length < minBytes || htmlText.indexOf('</html>') === -1) {
    throw new Error('CloudServer 업데이트 패키지가 손상되었거나 불완전합니다.');
  }

  const computedSha256 = sha256Hex_(htmlText);
  const expectedSha256 = String(isClient ? (manifest.clientSha256 || '') : (manifest.sha256 || '')).trim().toLowerCase();
  if (expectedSha256 && expectedSha256 !== computedSha256) {
    throw new Error('CloudServer 업데이트 패키지 무결성 검증에 실패했습니다.');
  }

  const verStr = String(
    isClient ? (manifest.clientVersion || manifest.version || requestedVersion || '') : (manifest.version || requestedVersion || '')
  ).replace(/^v/i, '').trim();

  if (acceptGzip) {
    try {
      const gzBlob = Utilities.gzip(Utilities.newBlob(htmlText, 'text/html; charset=UTF-8', fileName));
      const gzB64 = Utilities.base64Encode(gzBlob.getBytes());
      return {
        ok: true,
        target: isClient ? 'client' : 'portal',
        version: verStr,
        sha256: computedSha256,
        size: htmlText.length,
        encoding: 'gzip-base64',
        htmlGzipBase64: gzB64,
      };
    } catch (gzErr) {}
  }

  return {
    ok: true,
    target: isClient ? 'client' : 'portal',
    version: verStr,
    sha256: computedSha256,
    size: htmlText.length,
    encoding: 'plain',
    html: htmlText,
  };
}


/* ============================================================================
 * 주기업 로고 동적 탐색 API (v6.8.1 — CamPro 12.3. 로고 / 1.기업별로고 연동)
 * ============================================================================ */
function cleanCompanyNameForLogo_(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^\d+\s*[.\-_)\s]+/, '');
  s = s.replace(/\((?:사진|구|주|주식회사|정보통신|공유|폴더)\)/gi, '');
  s = s.replace(/주식회사|㈜/g, '');
  return s.replace(/^\s+|\s+$/g, '');
}

function scoreLogoFileName_(name) {
  const nm = String(name || '').toLowerCase();
  if (!/\.(png|jpe?g|webp|svg)$/i.test(nm)) return -1;
  if (/도장|서명|명함|stamp|sign/i.test(nm)) return -1;
  let sc = 10;
  if (nm.indexOf('투명') !== -1) sc += 40;
  if (nm.indexOf('로고') !== -1 || nm.indexOf('logo') !== -1) sc += 30;
  if (nm.endsWith('.png') || nm.endsWith('.webp')) sc += 15;
  return sc;
}

function pickBestLogoInFolder_(folder, matchToken) {
  if (!folder) return null;
  let best = null;
  let bestScore = -1;
  const tok = String(matchToken || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
  try {
    const it = folder.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      const nm = f.getName();
      let sc = scoreLogoFileName_(nm);
      if (sc < 0) continue;
      if (tok) {
        const normNm = nm.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
        if (normNm.indexOf(tok) === -1) continue;
        sc += 25;
      }
      if (f.getSize() > 1500 * 1024) continue;
      if (sc > bestScore) {
        bestScore = sc;
        best = f;
      }
    }
  } catch (e) {}
  return best;
}

function getCompanyLogo(sessionToken, requestedCompany) {
  const session = requireSession_(sessionToken);
  if (session.isAdmin) {
    return { ok: true, found: false, reason: 'admin' };
  }
  const cleanName = cleanCompanyNameForLogo_(requestedCompany || session.companyName);
  const normKey = cleanName.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
  if (!cleanName || !normKey) {
    return { ok: true, found: false };
  }

  const cache = CacheService.getScriptCache();
  const cacheKey = 'PORTAL_COMP_LOGO_V1_' + normKey.slice(0, 60);
  try {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  let foundFile = null;
  const logoParents = [CONFIG.FOLDERS.LOGO_BY_COMPANY, CONFIG.FOLDERS.LOGO_ROOT];

  // 1) 12.3. 로고 / 1.기업별로고 하위 기업 폴더 탐색
  for (let p = 0; p < logoParents.length && !foundFile; p++) {
    try {
      const parent = DriveApp.getFolderById(logoParents[p]);
      const subs = parent.getFolders();
      while (subs.hasNext() && !foundFile) {
        const sf = subs.next();
        const sNorm = cleanCompanyNameForLogo_(sf.getName()).toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
        if (sNorm && (sNorm.indexOf(normKey) !== -1 || normKey.indexOf(sNorm) !== -1)) {
          foundFile = pickBestLogoInFolder_(sf, '');
        }
      }
    } catch (e) {}
  }

  // 2) 12.3. 로고 / 1.기업별로고 직속 파일 중 기업명 포함 로고 탐색
  for (let p = 0; p < logoParents.length && !foundFile; p++) {
    try {
      const parent = DriveApp.getFolderById(logoParents[p]);
      foundFile = pickBestLogoInFolder_(parent, normKey);
    } catch (e) {}
  }

  // 3) 사용자의 주기업 폴더(구매업체 / 사진폴더) 직속 로고 파일 탐색
  if (!foundFile && session.roots) {
    const candidateIds = [];
    if (session.roots.buyer && session.roots.buyer.folderId && session.roots.buyer.folderId !== CONFIG.FOLDERS.AUDOC_BUYERS) {
      candidateIds.push(session.roots.buyer.folderId);
    }
    if (session.roots.photo && session.roots.photo.folderId && session.roots.photo.folderId !== CONFIG.FOLDERS.PHOTO_SHARE) {
      candidateIds.push(session.roots.photo.folderId);
    }
    for (let i = 0; i < candidateIds.length && !foundFile; i++) {
      try {
        const fld = DriveApp.getFolderById(candidateIds[i]);
        const f = pickBestLogoInFolder_(fld, '');
        if (f && /로고|logo/i.test(f.getName())) {
          foundFile = f;
        }
      } catch (e) {}
    }
  }

  if (!foundFile) {
    const miss = { ok: true, found: false };
    try { cache.put(cacheKey, JSON.stringify(miss), 1800); } catch (e) {}
    return miss;
  }

  try {
    const blob = foundFile.getBlob();
    const mime = blob.getContentType() || 'image/png';
    const b64 = Utilities.base64Encode(blob.getBytes());
    const dataUri = 'data:' + mime + ';base64,' + b64;
    const out = {
      ok: true,
      found: true,
      companyName: cleanName,
      dataUri: dataUri,
    };
    // CacheService 100KB 제한 고려
    if (dataUri.length < 90000) {
      try { cache.put(cacheKey, JSON.stringify(out), 21600); } catch (e) {}
    }
    return out;
  } catch (e) {
    return { ok: true, found: false };
  }
}
