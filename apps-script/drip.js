// ═══════════════════════════════════════════════════════════════════════
//  drip.gs — pre-registration drip, v3 (Sep 9 2026)
//
//  WHY: the drip trigger (sendFollowUpEmails_v2) has been off since May 4.
//  Root cause of the May 1–4 runaway: v2 built its "already sent" map with
//  y.match(/\|\s*([A-Z_0-9]+)\s*\|/) — no global flag — so it only saw the
//  FIRST stage on each row. Once INCOMPLETE_1 was stamped, INCOMPLETE_2/3 were
//  re-sent on every 10-minute run for the lead's 14-day window (4,618 stamps
//  in four days). v3 fixes that and adds guards so it can never run away again.
//
//  ORDER OF OPERATIONS (all from the editor, this file selected):
//   1. previewDrip()          — what v3 WOULD send right now (no sends)
//   2. drainDripBacklog()     — stamp every lead older than 1h as DRAINED so
//                               the drip only touches registrations from now on
//   3. previewDrip()          — should now be ~0
//   4. createTriggerV3()      — installs the 10-min trigger, removes any v2 one
//
//  Guards in v3: every stage on a row is read; DRAINED rows are skipped; max
//  DRIP_MAX_SENDS per run; a person can receive at most ONE stage per run.
// ═══════════════════════════════════════════════════════════════════════

var DRIP_MAX_SENDS = 25;

// Every stage token stamped on a Y-column string, e.g. "... | INCOMPLETE_1 | msgid || ... | COMPLETE_USPS | msgid"
function _dripStages(y) {
  var out = {}, re = /\|\s*([A-Z_0-9]+)\s*\|/g, m;
  while ((m = re.exec(String(y || ''))) !== null) out[m[1]] = true;
  return out;
}

function _dripCore(dryRun) {
  if (!dryRun && awayHoldsNudges()) { Logger.log('AWAY WINDOW — pre-registration drip held (nothing sent)'); return { sent: 0, skipped: 0, errors: 0, would: [], held: 'away window' }; }
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.LEADS);
  var data  = sheet.getDataRange().getValues();
  var now   = new Date();
  var sent = 0, skipped = 0, errors = 0, would = [];

  var THRESHOLD_1_MIN = 45, THRESHOLD_2_MIN = 24 * 60, THRESHOLD_3_MIN = 72 * 60, MAX_AGE_MIN = 14 * 24 * 60;

  var leads = buildLeadRecords(data);
  var yRange = sheet.getRange(1, COL.AUTO_REPLY + 1, data.length, 1).getValues();
  var yChanged = false;

  // Stages already sent, per email — reads EVERY token, and honours DRAINED.
  var stagesSent = {};
  for (var i = 1; i < data.length; i++) {
    var em = String(data[i][COL.EMAIL] || '').trim().toLowerCase();
    if (!em) continue;
    var y = String(data[i][COL.AUTO_REPLY] || '');
    if (!y) continue;
    var s = stagesSent[em] = stagesSent[em] || {};
    var st = _dripStages(y);
    Object.keys(st).forEach(function (k) { s[k] = true; if (k.indexOf('COMPLETE_') === 0) s._anyComplete = true; });
    if (y.indexOf('DRAINED') !== -1 || y.indexOf('RECOV:') !== -1) s._drained = true;
  }

  var touchedThisRun = {};
  for (var j = 0; j < leads.length; j++) {
    if (sent >= DRIP_MAX_SENDS) break;
    var lead = leads[j];
    if (!lead.email || lead.email.indexOf('@') === -1) { skipped++; continue; }
    var st2 = stagesSent[lead.email] || {};
    if (st2._drained) { skipped++; continue; }
    if (touchedThisRun[lead.email]) { skipped++; continue; }   // one stage per person per run

    var minutesAgo = (now - new Date(lead.timestamp)) / 60000;
    if (minutesAgo > MAX_AGE_MIN || minutesAgo < THRESHOLD_1_MIN) { skipped++; continue; }

    var isComplete = !!(lead.address && lead.shipping);
    var emailType = null;
    if (isComplete) {
      // Sep 9: no "got your request" email. DW reviews each registration
      // (notifyNewRegistrations below) and the label email IS the confirmation.
      skipped++; continue;
    } else {
      if (minutesAgo >= THRESHOLD_3_MIN && !st2.INCOMPLETE_3) emailType = 'INCOMPLETE_3';
      else if (minutesAgo >= THRESHOLD_2_MIN && !st2.INCOMPLETE_2) emailType = 'INCOMPLETE_2';
      else if (minutesAgo >= THRESHOLD_1_MIN && !st2.INCOMPLETE_1) emailType = 'INCOMPLETE_1';
    }
    if (!emailType) { skipped++; continue; }

    // Sep 14: never queue anyone on Do Not Contact or with an implausible address (typo domains are fixed, not skipped)
    var sendTo = isPlausibleEmail(lead.email);
    if (!sendTo) { skipped++; continue; }
    if (isDoNotContact(lead.email) || isDoNotContact(sendTo) || (lead.phone && isDoNotContact(lead.phone))) { skipped++; continue; }

    var rawName = (lead.name || '').replace('(anonymous)', '').trim().split(' ')[0] || '';
    var firstName = rawName ? rawName.charAt(0).toUpperCase() + rawName.slice(1).toLowerCase() : '';

    if (dryRun) { would.push({ stage: emailType, email: sendTo, hours: Math.round(minutesAgo / 60) }); sent++; touchedThisRun[lead.email] = true; continue; }

    var currentShipment = null;
    try {
      var customer = getCustomerByEmail(lead.email);
      if (customer) {
        var cs = getShipmentsLite(customer.customer_id);
        for (var k = 0; k < cs.length; k++) if (!currentShipment || new Date(cs[k].created_at) > new Date(currentShipment.created_at)) currentShipment = cs[k];
      }
    } catch (e) {}

    var template = getTemplate(emailType, firstName, lead.item, lead.estimate, lead.shipping, currentShipment);
    if (!template) { skipped++; continue; }

    COMMS_KIND = 'drip:' + emailType;
    var result = sendViaPostmark(sendTo, template.subject, template.html);
    COMMS_KIND = '';
    var tsStr = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var statusMsg = result.success ? tsStr + ' | ' + emailType + ' | ' + result.messageId
                                   : tsStr + ' | ERROR_' + emailType + ': ' + result.error;
    if (result.success) { sent++; touchedThisRun[lead.email] = true; } else errors++;

    for (var ri = 0; ri < lead.rowIndices.length; ri++) {
      var rowIdx = lead.rowIndices[ri];
      var prev = yRange[rowIdx][0] || '';
      yRange[rowIdx][0] = prev ? (prev + ' || ' + statusMsg) : statusMsg;
    }
    yChanged = true;
    Utilities.sleep(THROTTLE_MS);
  }

  if (yChanged && !dryRun) sheet.getRange(1, COL.AUTO_REPLY + 1, data.length, 1).setValues(yRange);
  if (dryRun) { Logger.log('━━━ DRIP PREVIEW (no sends) — ' + would.length + ' would go out ━━━'); would.forEach(function (w) { Logger.log('  ' + w.stage + ' → ' + w.email + ' (' + w.hours + 'h)'); }); }
  else Logger.log('sendFollowUpEmails_v3: sent=' + sent + ' skipped=' + skipped + ' errors=' + errors + (sent >= DRIP_MAX_SENDS ? '  (hit per-run cap)' : ''));
  return { sent: sent, skipped: skipped, errors: errors, would: would };   // would: dry-run list, read by the CRM Comms tab
}

function sendFollowUpEmails_v3() { return _dripCore(false); }
function previewDrip()          { return _dripCore(true); }

// One-time: stamp every lead row older than 1 hour as DRAINED so the drip
// only ever acts on registrations that happen after re-enable.
function drainDripBacklog() {
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.LEADS);
  var data  = sheet.getDataRange().getValues();
  var yRange = sheet.getRange(1, COL.AUTO_REPLY + 1, data.length, 1).getValues();
  var cutoff = Date.now() - 60 * 60000;
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss') + ' | DRAINED | sep9';
  var n = 0;
  for (var i = 1; i < data.length; i++) {
    var em = String(data[i][COL.EMAIL] || '').trim();
    if (!em || em.indexOf('@') === -1) continue;
    var ts = data[i][COL.TIMESTAMP]; var t = ts instanceof Date ? ts : new Date(ts);
    if (isNaN(t.getTime()) || t.getTime() > cutoff) continue;
    var prev = String(yRange[i][0] || '');
    if (prev.indexOf('DRAINED') !== -1) continue;
    yRange[i][0] = prev ? (prev + ' || ' + stamp) : stamp;
    n++;
  }
  if (n) sheet.getRange(1, COL.AUTO_REPLY + 1, data.length, 1).setValues(yRange);
  Logger.log('drainDripBacklog: stamped ' + n + ' rows as DRAINED. Run previewDrip() — it should now be ~0.');
  return n;
}

function createTriggerV3() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'sendFollowUpEmails' || fn === 'sendFollowUpEmails_v2' || fn === 'sendFollowUpEmails_v3') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendFollowUpEmails_v3').timeBased().everyMinutes(10).create();
  Logger.log('Trigger created: sendFollowUpEmails_v3 every 10 minutes (v2 triggers removed)');
}


// ═══════════════════════════════════════════════════════════════════════
//  NEW-REGISTRATION ALERT (Sep 9) — SMS + email to DW within 5 minutes of a
//  shipment landing in ready_to_fulfill. Nothing goes to the customer; the
//  label email on Outbound Complete is their confirmation.
//  Run createRegAlertTrigger() once. State: Script Property REG_ALERT_LAST_ISO.
// ═══════════════════════════════════════════════════════════════════════
var REG_ALERT_PHONE = '5617026269';
var REG_ALERT_EMAIL = 'davidisaacweiss@yahoo.com';
var REG_ALERT_CRM   = 'https://snappy.gold/crm';

// Nov 19: "flags: notes" when the estimator rated the shipment high risk, else ''.
function _regAlertRisk(s) {
  if (String(s.ai_risk || '').trim().toLowerCase() !== 'high') return '';
  var flags = String(s.ai_risk_flags || '').trim(), notes = String(s.ai_risk_notes || '').trim();
  return (flags || 'no flags') + (notes ? ': ' + notes : '');
}

// ── Dec 1: additions to a shipment whose label is already issued ──────────
// Intake (append mode, stage outbound_complete) calls _regAddedToOpenShipment.
// It always writes a Contact Log entry "added to open shipment". The entry's
// kind is REG_ADDED_KIND.ALERT only when the added item is ai_risk high, or the
// shipment's combined estimate high crosses TRIAGE_EST_HIGH_MAX because of this
// addition; notifyNewRegistrations sends "⚠ ADDED" alerts for those only.
var REG_ADDED_KIND = { LOG: 'auto:reg-added', ALERT: 'auto:reg-added-alert', DUP: 'auto:reg-added-dup' };

// High end of a "$240 – $480" / "$300" string, 0 if none.
function _regEstHigh(est) {
  var nums = (String(est || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(function (n) { return n > 0; });
  return nums.length ? nums[nums.length - 1] : 0;
}

// Shipment estimate high + the high of every "+ Item ($X – $Y)" line intake
// appended to notes.
function _regCombinedHigh(s) {
  var total = _regEstHigh(s.estimate);
  String(s.notes || '').split(/\n+/).forEach(function (line) {
    var m = line.trim().match(/^\+\s*.+?\((\s*\$[^)]*)\)/);
    if (m) total += _regEstHigh(m[1]);
  });
  return total;
}

// Dec 4: an identical item title on the same shipment within this window is a
// duplicate submission — logged, never alerted. (Intake's manifest dedup
// already keeps it off the item column and notes.)
var REG_ADDED_DUP_MIN = 10;

function _regTitleNorm(t) { return String(t || '').trim().toLowerCase().replace(/\s+/g, ' '); }

// True when this title already reached this shipment in the last
// REG_ADDED_DUP_MIN minutes: as the shipment's own item (created that recently)
// or as an earlier "added to open shipment" Contact Log entry.
function _regIsRecentDuplicate(ship, title) {
  var t = _regTitleNorm(title);
  if (!t) return false;
  var since = Date.now() - REG_ADDED_DUP_MIN * 60000;
  var made = ship.created_at ? new Date(ship.created_at).getTime() : 0;
  if (made >= since) {
    var tokens = String(ship.item || '').split(/\s*\+\s*/).map(_regTitleNorm);
    if (tokens.indexOf(t) !== -1) return true;
  }
  var logs = sheetToObjects(SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.CONTACT_LOG));
  for (var i = logs.length - 1; i >= 0; i--) {
    var l = logs[i];
    if (l.shipment_id !== ship.shipment_id) continue;
    if (String(l.kind || '').indexOf('auto:reg-added') !== 0) continue;
    var ts = l.timestamp ? new Date(l.timestamp).getTime() : 0;
    if (!ts || ts < since) continue;
    if (_regTitleNorm(l.notes).indexOf(': ' + t) !== -1) return true;
  }
  return false;
}

function _regAddedToOpenShipment(ship, data, aiRisk, wasDuplicate) {
  var item = String(data.item || '').trim() || '(no item text)';
  var est = String(data.offerRange || '').trim();
  var base = { customer_id: ship.customer_id, shipment_id: ship.shipment_id, type: 'note', direction: '', source: 'auto' };

  if (String(data.item || '').trim() && _regIsRecentDuplicate(ship, data.item)) {
    var dupNote = 'Duplicate submission (same item within ' + REG_ADDED_DUP_MIN + ' min) on open shipment (label issued): ' + item + (est ? ' (' + est + ')' : '');
    addContactLog(Object.assign({}, base, { kind: REG_ADDED_KIND.DUP, notes: dupNote.slice(0, 300) }));
    Logger.log(dupNote);
    return;
  }

  var before = _regCombinedHigh(ship);
  var after = before + (wasDuplicate ? 0 : _regEstHigh(est));
  var rules = [];   // which exception fired: RISK and/or VALUE $x → $y
  if (aiRisk && String(aiRisk.ai_risk || '').toLowerCase() === 'high') rules.push('RISK');
  if (before < TRIAGE_EST_HIGH_MAX && after >= TRIAGE_EST_HIGH_MAX) rules.push('VALUE $' + before.toLocaleString() + ' → $' + after.toLocaleString());
  var sentAt = String(ship.added_alert_sent_at || '').trim();
  var alert = rules.length > 0 && !sentAt;   // at most one ⚠ ADDED per shipment
  var notes = (alert ? '⚠ ADDED [' + rules.join('; ') + '] to open shipment (label issued): ' : 'Added to open shipment (label issued): ') +
    item + (est ? ' (' + est + ')' : '') + (wasDuplicate ? ' — same item as before' : '') +
    ' · combined high $' + after.toLocaleString() +
    (rules.length && aiRisk && aiRisk.ai_risk_flags ? ' · risk flags: ' + aiRisk.ai_risk_flags : '') +
    (rules.length && !alert ? ' · would alert [' + rules.join('; ') + '] but ⚠ ADDED already sent ' + sentAt : '');
  addContactLog(Object.assign({}, base, { kind: alert ? REG_ADDED_KIND.ALERT : REG_ADDED_KIND.LOG, notes: notes.slice(0, 300) }));
  Logger.log(notes);
}

function notifyNewRegistrations() {
  var props = PropertiesService.getScriptProperties();
  var lastIso = props.getProperty('REG_ALERT_LAST_ISO') || new Date(Date.now() - 15 * 60000).toISOString();
  var last = new Date(lastIso);
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var ships = sheetToObjects(ss.getSheetByName(TAB.SHIPMENTS));
  var custs = {}; getCustomers().forEach(function (c) { if (c.customer_id) custs[c.customer_id] = c; });
  var fresh = ships.filter(function (s) {
    var c = s.created_at ? new Date(s.created_at) : null;
    return c && !isNaN(c.getTime()) && c > last && String(s.stage || '').toLowerCase() === 'ready_to_fulfill';
  }).sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
  var newest = last;
  fresh.forEach(function (s) {
    var cu = custs[s.customer_id] || {};
    var name = cu.name || '(no name)';
    var item = String(s.item || '').trim() || '(no item text)';
    var est  = String(s.estimate || '').trim();
    var type = normalizeShipType(s.shipping_type) || 'no type set';
    var risk = _regAlertRisk(s);
    var sms  = (risk ? '⚠ SUS ' : '') + 'New reg: ' + name + ' — ' + item.slice(0, 60) + (est ? ' (' + est + ')' : '') + ' · ' + type +
               (s.customer_message ? ' · "' + String(s.customer_message).slice(0, 60) + '"' : '') +
               (risk ? ' · RISK: ' + risk.slice(0, 140) : '') + ' · ' + REG_ALERT_CRM + '?shp=' + s.shipment_id;
    try { sendSms(REG_ALERT_PHONE, 'David', sms); } catch (e) { Logger.log('reg alert sms: ' + e); }
    try {
      var body = 'Name: ' + name + '\nEmail: ' + (cu.email || '') + '\nPhone: ' + (cu.phone || '') +
        '\nItem: ' + item + '\nEstimate: ' + (est || '—') + '\nShipping: ' + type + '\nAddress: ' + (cu.address || '') +
        (s.customer_message ? '\nMessage: ' + s.customer_message : '') +
        (s.ai_rationale ? '\nAI notes: ' + s.ai_rationale : '') +
        (risk ? '\n\n⚠ HIGH RISK (estimator) — triage will hold this.\nFlags: ' + (String(s.ai_risk_flags || '').trim() || '—') +
                '\nRisk notes: ' + (String(s.ai_risk_notes || '').trim() || '—') : '') +
        '\n\n' + s.shipment_id + ' → ' + REG_ALERT_CRM + '?shp=' + s.shipment_id;
      MailApp.sendEmail(REG_ALERT_EMAIL, (risk ? '⚠ SUS ' : '📥 ') + 'New registration: ' + name + ' — ' + item.slice(0, 50), body);
    } catch (e) { Logger.log('reg alert email: ' + e); }
    var c = new Date(s.created_at); if (c > newest) newest = c;
  });
  props.setProperty('REG_ALERT_LAST_ISO', newest.toISOString());

  // SEP 23: appends. When a customer adds to a shipment that is already in
  // Fulfill, intake writes to the existing row and nothing ever fired — SHP-1140
  // sat at the bottom of the queue with the Aug 4 rows. Same two channels,
  // prefixed UPDATED:, with its own watermark so an append alerts once.
  var lastActIso = props.getProperty('REG_ALERT_LAST_APPEND_ISO') || lastIso;
  var lastAct = new Date(lastActIso), newestAct = lastAct;
  var updated = ships.filter(function (s) {
    if (String(s.stage || '').toLowerCase() !== 'ready_to_fulfill') return false;
    var act = s.last_activity_at ? new Date(s.last_activity_at) : null;
    if (!act || isNaN(act.getTime()) || !(act > lastAct)) return false;
    var made = s.created_at ? new Date(s.created_at) : null;
    // Within a minute of creation that IS the create stamp — already alerted as new.
    if (made && !isNaN(made.getTime()) && (act.getTime() - made.getTime()) < 60000) return false;
    return true;
  }).sort(function (a, b) { return String(a.last_activity_at).localeCompare(String(b.last_activity_at)); });

  updated.forEach(function (s) {
    var cu = custs[s.customer_id] || {};
    var name = cu.name || '(no name)';
    var item = String(s.item || '').trim() || '(no item text)';
    var risk = _regAlertRisk(s);
    var sms = (risk ? '⚠ SUS ' : '') + 'UPDATED: ' + s.shipment_id + ' — ' + name + ' added to an open registration · ' + item.slice(0, 60) +
              (risk ? ' · RISK: ' + risk.slice(0, 140) : '') + ' · ' + REG_ALERT_CRM + '?shp=' + s.shipment_id;
    try { sendSms(REG_ALERT_PHONE, 'David', sms); } catch (e) { Logger.log('update alert sms: ' + e); }
    try {
      MailApp.sendEmail(REG_ALERT_EMAIL, '✏️ UPDATED registration: ' + name + ' — ' + s.shipment_id,
        'Name: ' + name + '\nEmail: ' + (cu.email || '') + '\nPhone: ' + (cu.phone || '') +
        '\nItems now: ' + item + '\nEstimate: ' + (String(s.estimate || '').trim() || '—') +
        (s.customer_message ? '\nMessage: ' + s.customer_message : '') +
        (risk ? '\n\n⚠ HIGH RISK (estimator)\nFlags: ' + (String(s.ai_risk_flags || '').trim() || '—') +
                '\nRisk notes: ' + (String(s.ai_risk_notes || '').trim() || '—') : '') +
        '\n\nAlready in Fulfill — the customer added to it rather than registering again.\n' +
        s.shipment_id + ' → ' + REG_ALERT_CRM + '?shp=' + s.shipment_id);
    } catch (e) { Logger.log('update alert email: ' + e); }
    var a = new Date(s.last_activity_at);
    if (a > newestAct) newestAct = a;
  });
  props.setProperty('REG_ALERT_LAST_APPEND_ISO', newestAct.toISOString());

  // Dec 1: additions to shipments whose label is already issued. Intake logs
  // every one to the Contact Log; only REG_ADDED_KIND.ALERT entries alert here.
  var lastAddIso = props.getProperty('REG_ALERT_LAST_ADDED_ISO') || lastIso;
  var lastAdd = new Date(lastAddIso), newestAdd = lastAdd;
  var shipById = {}; ships.forEach(function (s) { shipById[s.shipment_id] = s; });
  var added = sheetToObjects(ss.getSheetByName(TAB.CONTACT_LOG)).filter(function (l) {
    if (String(l.kind || '') !== REG_ADDED_KIND.ALERT) return false;
    var t = l.timestamp ? new Date(l.timestamp) : null;
    return t && !isNaN(t.getTime()) && t > lastAdd;
  }).sort(function (a, b) { return String(a.timestamp).localeCompare(String(b.timestamp)); });
  // Dec 4: at most one ⚠ ADDED per shipment, ever — added_alert_sent_at on the
  // shipment is set when it sends; later entries for that shipment are skipped.
  var sentAdded = 0, skippedAdded = 0;
  if (added.length) _ensureCols(ss.getSheetByName(TAB.SHIPMENTS), ['added_alert_sent_at']);
  added.forEach(function (l) {
    var t = new Date(l.timestamp); if (t > newestAdd) newestAdd = t;
    var s = shipById[l.shipment_id] || {};
    if (String(s.added_alert_sent_at || '').trim()) { skippedAdded++; return; }
    var cu = custs[l.customer_id] || {};
    var name = cu.name || '(no name)';
    var m = String(l.notes || '').match(/^⚠ ADDED \[([^\]]+)\] to open shipment \(label issued\):\s*/);
    var rule = m ? m[1] : 'RULE?';
    var note = m ? String(l.notes).slice(m[0].length) : String(l.notes || '');
    var sentIso = new Date().toISOString();
    try { updateShipment(l.shipment_id, { added_alert_sent_at: sentIso }); s.added_alert_sent_at = sentIso; }
    catch (e) { Logger.log('added_alert_sent_at write: ' + e); }
    sentAdded++;
    var sms = '⚠ ADDED [' + rule + ']: ' + l.shipment_id + ' — ' + name + ' added to a shipment with a label issued · ' + note.slice(0, 200) +
              ' · ' + REG_ALERT_CRM + '?shp=' + l.shipment_id;
    try { sendSms(REG_ALERT_PHONE, 'David', sms); } catch (e) { Logger.log('added alert sms: ' + e); }
    try {
      MailApp.sendEmail(REG_ALERT_EMAIL, '⚠ ADDED [' + rule + '] to labeled shipment: ' + name + ' — ' + l.shipment_id,
        'Rule: ' + rule + '\nName: ' + name + '\nEmail: ' + (cu.email || '') + '\nPhone: ' + (cu.phone || '') +
        '\nAdded: ' + note + '\nItems now: ' + (String(s.item || '').trim() || '—') + '\nEstimate: ' + (String(s.estimate || '').trim() || '—') +
        '\nStage: ' + (s.stage || '—') + (s.outbound_tracking ? ' · tracking ' + s.outbound_tracking : '') +
        (s.customer_message ? '\nMessage: ' + s.customer_message : '') +
        '\n\nThe label was already issued — the customer added to this shipment instead of registering again.\n' +
        l.shipment_id + ' → ' + REG_ALERT_CRM + '?shp=' + l.shipment_id);
    } catch (e) { Logger.log('added alert email: ' + e); }
  });
  props.setProperty('REG_ALERT_LAST_ADDED_ISO', newestAdd.toISOString());

  Logger.log('notifyNewRegistrations: ' + fresh.length + ' new since ' + lastIso + ' · ' + updated.length + ' updated since ' + lastActIso +
             ' · ⚠ added since ' + lastAddIso + ': ' + sentAdded + ' sent, ' + skippedAdded + ' skipped (already alerted)');
  return fresh.length + updated.length + sentAdded;
}

function createRegAlertTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'notifyNewRegistrations') ScriptApp.deleteTrigger(t); });
  PropertiesService.getScriptProperties().setProperty('REG_ALERT_LAST_ISO', new Date().toISOString());  // start from now, no backlog
  ScriptApp.newTrigger('notifyNewRegistrations').timeBased().everyMinutes(5).create();
  Logger.log('Trigger created: notifyNewRegistrations every 5 min (starting from now)');
}
