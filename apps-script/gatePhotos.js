// ═══════════════════════════════════════════════════════════════════════
//  GATE PHOTO CLAIM (Nov 28)
//
//  A photo estimate lands in Lead Intake as a photo_browse row with no email.
//  When the same session later gives an email — the Variant B gate, the lead
//  form, or the shipping step — the email is stamped onto those photo_browse
//  rows, so a gate-only lead that never reaches shipping still has its photos
//  tied to the email. Type stays 'photo_browse'; only the Email cell is filled.
//
//  When a shipment is created or appended to, the shipment claims the
//  customer's unlinked photo_browse photos: same session, or stamped with the
//  same email within PHOTO_CLAIM_EMAIL_DAYS.
//
//  Matching is by exact session ID only (never IP). Photos tab writes are
//  deduped by drive_url, so every path here is safe to re-run.
//
//  Manual: dryRunGatePhotoBackfill() / runGatePhotoBackfill() — last 30 days
//  of variant_b_gate rows.
// ═══════════════════════════════════════════════════════════════════════

var PHOTO_CLAIM_EMAIL_DAYS = 30;

function _gpEmail(v) {
  var e = String(v || '').trim().toLowerCase();
  return e.indexOf('@') > 0 ? e : '';
}
function _gpIsDrive(u) { return String(u || '').indexOf('drive.google.com') !== -1; }
function _gpDate(v) {
  if (v instanceof Date) return v;
  var d = new Date(String(v || '').replace(' ', 'T'));
  return isNaN(d.getTime()) ? null : d;
}

// Stamp `email` onto this session's photo_browse rows that have no email.
// `leadAll` is optional (a fresh read of Lead Intake values). Returns count.
function _stampSessionPhotoEmail(leadSheet, sessionId, email, leadAll) {
  var sid = String(sessionId || '').trim();
  var em = _gpEmail(email);
  if (!sid || !em) return 0;
  var data = leadAll || leadSheet.getDataRange().getValues();
  var n = 0;
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][COL.SESSION_ID] || '').trim() !== sid) continue;
    if (String(data[r][COL.TYPE] || '').trim() !== 'photo_browse') continue;
    if (String(data[r][COL.EMAIL] || '').trim()) continue;
    if (!_gpIsDrive(data[r][COL.PHOTO])) continue;
    leadSheet.getRange(r + 1, COL.EMAIL + 1).setValue(em);
    data[r][COL.EMAIL] = em;
    n++;
  }
  if (n) Logger.log('Stamped email on ' + n + ' photo_browse row(s) for session ' + sid);
  return n;
}

// Email already given in this session (any emailed row), or ''.
function _sessionEmail(leadAll, sessionId) {
  var sid = String(sessionId || '').trim();
  if (!sid) return '';
  for (var r = leadAll.length - 1; r >= 1; r--) {
    if (String(leadAll[r][COL.SESSION_ID] || '').trim() !== sid) continue;
    if (String(leadAll[r][COL.TYPE] || '').trim() === 'photo_browse') continue;
    var em = _gpEmail(leadAll[r][COL.EMAIL]);
    if (em) return em;
  }
  return '';
}

// Attach unlinked photo_browse photos to `shipId`: same session, or stamped
// with `email` within PHOTO_CLAIM_EMAIL_DAYS of `asOf`. Skips `skipUrl` (the
// submission's own photo, already written). Returns count claimed.
function _claimLeadPhotosToShipment(shipId, email, sessionId, skipUrl, asOf) {
  if (!shipId) return 0;
  var sid = String(sessionId || '').trim();
  var em = _gpEmail(email);
  if (!sid && !em) return 0;
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var leadAll = ss.getSheetByName(TAB.LEADS).getDataRange().getValues();
  var linked = {};
  sheetToObjects(ss.getSheetByName(TAB.PHOTOS)).forEach(function (p) {
    if (p.drive_url) linked[String(p.drive_url).trim()] = true;
  });
  var ref = asOf ? _gpDate(asOf) : new Date();
  var since = new Date(ref.getTime() - PHOTO_CLAIM_EMAIL_DAYS * 86400000);
  var claimed = 0;
  for (var r = 1; r < leadAll.length; r++) {
    var row = leadAll[r];
    if (String(row[COL.TYPE] || '').trim() !== 'photo_browse') continue;
    var url = String(row[COL.PHOTO] || '').trim();
    if (!_gpIsDrive(url) || linked[url] || url === String(skipUrl || '').trim()) continue;
    var sameSession = sid && String(row[COL.SESSION_ID] || '').trim() === sid;
    var sameEmail = false;
    if (!sameSession && em && _gpEmail(row[COL.EMAIL]) === em) {
      var ts = _gpDate(row[COL.TIMESTAMP]);
      sameEmail = !!ts && ts >= since && ts <= ref;
    }
    if (!sameSession && !sameEmail) continue;
    addPhoto({ shipment_id: shipId, drive_url: url, source: sameSession ? 'lead_intake_sessionmatch' : 'lead_intake_emailmatch' });
    linked[url] = true;
    claimed++;
  }
  if (claimed) Logger.log('Claimed ' + claimed + ' lead photo(s) for ' + shipId);
  return claimed;
}

// ── CRM: photo estimates tied to an email (for customers with no shipment) ──
function handleGetLeadPhotos(p) {
  var em = _gpEmail(p && p.email);
  if (!em) return { success: false, error: 'email required' };
  var leadAll = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.LEADS).getDataRange().getValues();
  var seen = {}, photos = [];
  for (var r = 1; r < leadAll.length; r++) {
    var row = leadAll[r];
    if (_gpEmail(row[COL.EMAIL]) !== em) continue;
    var url = String(row[COL.PHOTO] || '').trim();
    if (!_gpIsDrive(url) || seen[url]) continue;
    seen[url] = true;
    var ts = _gpDate(row[COL.TIMESTAMP]);
    var m = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
    photos.push({
      drive_url: url,
      thumb_url: m ? 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w400' : url,
      item: String(row[COL.ITEM] || ''),
      estimate: String(row[COL.ESTIMATE] || ''),
      type: String(row[COL.TYPE] || ''),
      ts: ts ? ts.toISOString() : '',
    });
  }
  photos.sort(function (a, b) { return a.ts < b.ts ? 1 : -1; });
  return { success: true, photos: photos };
}

// ── Backfill: last `daysBack` days of variant_b_gate rows ──
function dryRunGatePhotoBackfill() { return _gatePhotoBackfill(30, false); }
function runGatePhotoBackfill()    { return _gatePhotoBackfill(30, true); }

function _gatePhotoBackfill(daysBack, commit) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var leadSheet = ss.getSheetByName(TAB.LEADS);
  var leadAll = leadSheet.getDataRange().getValues();
  var cutoff = new Date(Date.now() - daysBack * 86400000);

  // session → {email, ts} from gate rows in the window
  var gate = {}, gateRows = 0;
  for (var r = 1; r < leadAll.length; r++) {
    if (String(leadAll[r][COL.TYPE] || '').trim() !== 'variant_b_gate') continue;
    var ts = _gpDate(leadAll[r][COL.TIMESTAMP]);
    if (!ts || ts < cutoff) continue;
    var sid = String(leadAll[r][COL.SESSION_ID] || '').trim();
    var em = _gpEmail(leadAll[r][COL.EMAIL]);
    if (!sid || !em) continue;
    gateRows++;
    if (!gate[sid] || ts < gate[sid].ts) gate[sid] = { email: em, ts: ts };
  }

  // Stamp email-less photo_browse rows of those sessions
  var stamped = 0, sessionsHit = {}, emailsHit = {};
  for (var r2 = 1; r2 < leadAll.length; r2++) {
    var row = leadAll[r2];
    var sid2 = String(row[COL.SESSION_ID] || '').trim();
    if (!gate[sid2]) continue;
    if (String(row[COL.TYPE] || '').trim() !== 'photo_browse') continue;
    if (String(row[COL.EMAIL] || '').trim()) continue;
    if (!_gpIsDrive(row[COL.PHOTO])) continue;
    if (commit) leadSheet.getRange(r2 + 1, COL.EMAIL + 1).setValue(gate[sid2].email);
    row[COL.EMAIL] = gate[sid2].email;
    stamped++;
    sessionsHit[sid2] = true;
    emailsHit[gate[sid2].email] = true;
  }

  // Attach to a shipment created after the gate, if the customer has one
  var custByEmail = {};
  sheetToObjects(ss.getSheetByName(TAB.CUSTOMERS)).forEach(function (c) {
    var e = _gpEmail(c.email); if (e) custByEmail[e] = c.customer_id;
  });
  var shipsByCust = {};
  sheetToObjects(ss.getSheetByName(TAB.SHIPMENTS)).forEach(function (s) {
    if (!shipsByCust[s.customer_id]) shipsByCust[s.customer_id] = [];
    shipsByCust[s.customer_id].push(s);
  });
  var linked = {};
  sheetToObjects(ss.getSheetByName(TAB.PHOTOS)).forEach(function (p) {
    if (p.drive_url) linked[String(p.drive_url).trim()] = true;
  });
  var attached = 0, shipsTouched = {};
  Object.keys(gate).forEach(function (sid3) {
    var g = gate[sid3];
    var ships = (shipsByCust[custByEmail[g.email]] || []).filter(function (s) {
      var c = _gpDate(s.created_at);
      return c && c.getTime() >= g.ts.getTime() - 3600000;
    }).sort(function (a, b) { return _gpDate(a.created_at) - _gpDate(b.created_at); });
    if (!ships.length) return;
    var target = ships[0].shipment_id;
    for (var r3 = 1; r3 < leadAll.length; r3++) {
      var row3 = leadAll[r3];
      if (String(row3[COL.SESSION_ID] || '').trim() !== sid3) continue;
      if (String(row3[COL.TYPE] || '').trim() !== 'photo_browse') continue;
      var url = String(row3[COL.PHOTO] || '').trim();
      if (!_gpIsDrive(url) || linked[url]) continue;
      if (commit) addPhoto({ shipment_id: target, drive_url: url, source: 'gate_backfill' });
      linked[url] = true;
      attached++;
      shipsTouched[target] = true;
    }
  });

  var summary = {
    mode: commit ? 'COMMIT' : 'dry run', daysBack: daysBack,
    gateRows: gateRows, gateSessions: Object.keys(gate).length,
    photoRowsStamped: stamped, sessionsWithPhotos: Object.keys(sessionsHit).length,
    emails: Object.keys(emailsHit).length,
    photosAttachedToShipments: attached, shipmentsTouched: Object.keys(shipsTouched).length,
  };
  Logger.log('Gate photo backfill: ' + JSON.stringify(summary) + (commit ? '' : '  (nothing written — run runGatePhotoBackfill() to apply)'));
  return summary;
}
