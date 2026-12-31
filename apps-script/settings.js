// ═══════════════════════════════════════════════════════════════════════
//  settings.gs — small key/value store for CRM-wide settings (Sep 11 2026)
//
//  Backed by Script Properties, so a value set on one device shows on every
//  device. First use: the Sales-tab inventory estimate, which used to live in
//  the browser's localStorage and read $0 on any other phone/laptop.
//
//  Code.gs: add 'getSetting','setSetting' to CRM_WRITE_ACTIONS and route:
//    if (action === 'getSetting') return jsonResponse(handleGetSetting(parsed));
//    if (action === 'setSetting') return jsonResponse(handleSetSetting(parsed));
//  api/crm-proxy.js: add 'getSetting','setSetting' to WRITE_ACTIONS. Redeploy.
// ═══════════════════════════════════════════════════════════════════════

var SETTING_KEYS = ['inventory_estimate'];   // allowlist — nothing else is readable/writable this way

// ── "Settings" sheet tab (Dec 31) ──────────────────────────────────────
// key | value rows, edited by hand in the spreadsheet; the CRM only reads them.
// The tab, and any key below missing from it, is added on first read.
var SETTINGS_TAB = 'Settings';
var SETTINGS_SHEET_DEFAULTS = {
  EXCLUDED_CUSTOMERS: 'CUST-1509',   // comma-separated customer_ids behind the "Exclude …" toggle on ROI and Sales
};

function _settingsSheetGet(key) {
  var find = function () {
    var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(SETTINGS_TAB);
    var rows = sheet && sheet.getLastRow() ? sheet.getDataRange().getValues() : [];
    for (var r = 0; r < rows.length; r++) if (String(rows[r][0]).trim() === key) return { value: String(rows[r][1] === undefined ? '' : rows[r][1]).trim() };
    return null;
  };
  var hit = find();
  if (hit) return hit.value;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    hit = find();   // another request may have just added it
    if (hit) return hit.value;
    var ss = SpreadsheetApp.openById(SHEET_ID), sheet = ss.getSheetByName(SETTINGS_TAB);
    if (!sheet) { sheet = ss.insertSheet(SETTINGS_TAB); sheet.appendRow(['key', 'value']); sheet.setFrozenRows(1); }
    sheet.appendRow([key, SETTINGS_SHEET_DEFAULTS[key]]);
    SpreadsheetApp.flush();
    return SETTINGS_SHEET_DEFAULTS[key];
  } finally { lock.releaseLock(); }
}

// 'CUST-1, CUST-2' → { 'CUST-1': true, 'CUST-2': true }
function customerIdSet(text) {
  var out = {};
  String(text || '').split(',').forEach(function (x) { x = x.trim(); if (x) out[x] = true; });
  return out;
}

function handleGetSetting(parsed) {
  var key = String(parsed && parsed.key_name || '');
  if (SETTINGS_SHEET_DEFAULTS.hasOwnProperty(key)) {
    try { return { success: true, key_name: key, value: { value: _settingsSheetGet(key) } }; }
    catch (e) { return { success: false, error: String(e && e.message || e) }; }
  }
  if (SETTING_KEYS.indexOf(key) === -1) return { success: false, error: 'unknown setting' };
  var raw = PropertiesService.getScriptProperties().getProperty('SETTING_' + key);
  var val = null;
  try { val = raw ? JSON.parse(raw) : null; } catch (e) { val = null; }
  return { success: true, key_name: key, value: val };
}

function handleSetSetting(parsed) {
  var key = String(parsed && parsed.key_name || '');
  if (SETTING_KEYS.indexOf(key) === -1) return { success: false, error: 'unknown setting' };
  var rec = { value: parsed.value, updated: new Date().toISOString() };
  PropertiesService.getScriptProperties().setProperty('SETTING_' + key, JSON.stringify(rec));
  return { success: true, key_name: key, value: rec };
}

// One-time: seed from a number you read off the Sales tab, e.g. seedInventoryEstimate(2500)
function seedInventoryEstimate(n) {
  n = (typeof n === 'number') ? n : 2500;
  var r = handleSetSetting({ key_name: 'inventory_estimate', value: n });
  Logger.log('inventory_estimate = $' + n + ' (' + r.value.updated + ')');
}
function seedInventory2500() { return seedInventoryEstimate(1800); }
