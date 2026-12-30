// ═══════════════════════════════════════════════════════════════════════
//  items.gs — item-level inventory (Dec 26 2026)
//
//  One row per physical piece on the "Items" tab. TWO RULES:
//   1. Items derive from what's already entered (inspection note, paid amount,
//      bin). Nothing here asks for new typing.
//   2. Skipping any item step never changes a shipment-level total. A shipment
//      with no Items rows behaves as ONE item (cost = paid, value = appraised),
//      and when item figures don't add up to the shipment's own paid/appraised
//      the shipment wins: itmShipmentView scales the items to fit.
//
//  Status: inspected → on_hold (paid) → ready (30 days after the purchase date,
//  same clock as inventory.gs). returned = went back to the sender. in_lot and
//  melted are set by lots.gs. written_off = gifted, lost, etc (writeOffItem).
//  at_retail and sold are reserved; nothing sets them yet.
//
//  item_id is ITM-00001…, except stock that never was a shipment, which keeps
//  its INV-001 id and has a blank shipment_id.
//
//  `bin` is a copy of the shipment's bin (updateShipment calls itemsSyncBin);
//  the shipment row stays the authority on where a box is.
// ═══════════════════════════════════════════════════════════════════════

var ITEMS_TAB = 'Items';
var ITEMS_COLS = ['item_id', 'shipment_id', 'created_at', 'description', 'metal', 'karat', 'weight_g',
  'est_value', 'cost', 'channel', 'status', 'bin', 'lot_id', 'proceeds', 'proceeds_at', 'note',
  'historical',   // TRUE only on lots.gs backfill rows
  'imputed'];     // TRUE = proceeds is a gift's credited value, not money received
var ITM_METALS = ['', 'gold', 'silver', 'platinum', 'plated', 'other'];
var ITM_CHANNELS = ['gold_scrap', 'scrap', 'retail', 'keep', 'unsorted'];
var ITM_LIVE = ['inspected', 'on_hold', 'ready'];          // still here, not in a lot or sold
var ITM_EDITABLE = ['description', 'metal', 'karat', 'weight_g', 'est_value', 'channel', 'note'];
var ITM_PAID_STAGES = ['pending_leadsonline', 'complete']; // Mark Paid has happened

// ── Pure helpers ───────────────────────────────────────────────────────

function _itmNum(v) {
  var n = parseFloat(String(v === null || v === undefined ? '' : v).replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? 0 : n;
}
function _itmMoney(v) { return Math.round(_itmNum(v) * 100) / 100; }
function _itmSum(list, f) { return list.reduce(function (t, x) { return t + f(x); }, 0); }

// Split `total` across `weights`, to the cent, always summing to total. A zero
// weight gets $0; if every weight is zero the split is even.
function itmAllocate(total, weights) {
  var cents = Math.round(_itmNum(total) * 100);
  var w = weights.map(function (x) { return Math.max(0, _itmNum(x)); });
  var sum = _itmSum(w, function (x) { return x; });
  if (!(sum > 0)) { w = w.map(function () { return 1; }); sum = w.length; }
  var parts = w.map(function (x, i) {
    var raw = cents * x / sum;
    return { i: i, c: Math.floor(raw), f: raw - Math.floor(raw), w: x };
  });
  var left = cents - _itmSum(parts, function (p) { return p.c; });
  parts.filter(function (p) { return p.w > 0; })
    .sort(function (a, b) { return b.f - a.f || b.w - a.w; })
    .slice(0, left).forEach(function (p) { p.c++; });
  return parts.map(function (p) { return p.c / 100; });
}

// Inventory plan → channel. ebay/beached → retail, hold → keep, melt → by metal.
function itmChannelFromPlan(plan, metal, description) {
  plan = String(plan || '').trim().toLowerCase();
  if (plan === 'ebay' || plan === 'beached') return 'retail';
  if (plan === 'hold') return 'keep';
  if (plan === 'melt') {
    var m = String(metal || '').toLowerCase();
    if (m) return m === 'gold' ? 'gold_scrap' : 'scrap';
    var d = String(description || '');
    return (/\bgold\b|\b\d{1,2}\s*kt?\b/i.test(d) && !/plated|filled|vermeil/i.test(d)) ? 'gold_scrap' : 'scrap';
  }
  return 'unsorted';
}

// The one definition of the hold: 30 days from the purchase date.
function itmHold(ship, now) {
  var stage = String(ship.stage || '').toLowerCase().trim();
  var purchased = INV_PURCHASED_STAGES.indexOf(stage) !== -1;
  var paidDate = purchased ? (_invDate(ship.purchased_at) || _invDate(ship.paid_at)) : null;
  var clears = paidDate ? new Date(paidDate.getTime() + INV_HOLD_DAYS * 86400000) : null;
  return { purchased: purchased, paid_date: paidDate, clears: clears, ready: !!(clears && clears <= (now || new Date())) };
}

// Stored status with the hold clock applied, so on_hold → ready needs no click.
function itmStatus(item, ship, now) {
  var st = String(item.status || 'inspected').trim();
  return (st === 'on_hold' && ship && itmHold(ship, now).ready) ? 'ready' : st;
}

// What a shipment's items look like on the shelf, always adding up to the
// shipment. t = { purchased, paid, appraised, has_appraised, ratio }, where paid
// and appraised are what's LEFT after partial sales (melt rows aside: melted
// items come off here, as items) and ratio is that fraction. See _invShelfTotals.
// Returns [] when every item has been returned or moved on.
function itmShipmentView(ship, items, t) {
  if (!items.length) {
    return [{ item_id: '', description: String(ship.item || ''), metal: '', karat: '', weight_g: '',
              channel: itmChannelFromPlan(ship.plan, '', ship.item), cost: t.paid, est_value: t.appraised, adjusted: false }];
  }
  var live = items.filter(function (x) { return ITM_LIVE.indexOf(String(x.status || 'inspected')) !== -1; });
  if (!live.length) return [];
  var est = function (x) { return Math.max(0, _itmNum(x.est_value)); };
  var cost = function (x) { return Math.max(0, _itmNum(x.cost)); };

  // Cost: what we paid, less whatever already left with items in a lot / sold.
  var gone = items.filter(function (x) { return live.indexOf(x) === -1 && x.status !== 'returned'; });
  var target = t.purchased ? _itmMoney(Math.max(0, t.paid - _itmSum(gone, cost))) : 0;
  var recorded = _itmSum(live, cost);
  var adjusted = t.purchased && Math.abs(recorded - target) > 0.005;
  var costs = !t.purchased ? live.map(function () { return 0; })
    : !adjusted ? live.map(cost)
    : itmAllocate(target, live.map(recorded > 0 ? cost : est));

  // Value: the shipment's appraisal shared out by est_value; the items' own sum
  // only when the shipment was never appraised.
  var allEst = _itmSum(items, est), liveEst = _itmSum(live, est);
  var value = t.has_appraised
    ? t.appraised * (allEst > 0 ? liveEst / allEst : live.length / items.length)
    : liveEst * (t.ratio === undefined ? 1 : t.ratio);
  var ests = itmAllocate(value, live.map(est));

  return live.map(function (x, i) {
    return { item_id: String(x.item_id), description: String(x.description || ''), metal: String(x.metal || ''),
             karat: String(x.karat || ''), weight_g: x.weight_g, channel: String(x.channel || '') || 'unsorted',
             cost: costs[i], est_value: ests[i], adjusted: adjusted };
  });
}

// ── Sheet access ───────────────────────────────────────────────────────

function _itmSheet(create) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(ITEMS_TAB);
  if (sheet || !create) return sheet;
  sheet = ss.insertSheet(ITEMS_TAB);
  sheet.appendRow(ITEMS_COLS);
  sheet.getRange(1, 1, 1, ITEMS_COLS.length).setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
  sheet.setFrozenRows(1);
  Logger.log('Created ' + ITEMS_TAB + ' tab');
  return sheet;
}

// Every Items row as an object; _row is its sheet row number.
function _itmAll() {
  var sheet = _itmSheet(false);
  if (!sheet) return [];
  return sheetToObjects(sheet).map(function (o, i) { o._row = i + 2; return o; })
    .filter(function (o) { return String(o.item_id || '').trim(); });
}
function _itmByShipment(all) {
  var m = {};
  all.forEach(function (x) { var id = String(x.shipment_id || ''); if (id) (m[id] = m[id] || []).push(x); });
  return m;
}
function _itmShip(shipmentId) {
  return _sheetRowByValue(TAB.SHIPMENTS, 'shipment_id', shipmentId);
}
function _itmShipBin(ship) { return String(ship.bin_number === undefined || ship.bin_number === null ? '' : ship.bin_number).trim(); }

// Adds a column the live sheet predates.
function _itmEnsureColumn(col) {
  var sheet = _itmSheet(true);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (headers.indexOf(col) !== -1) return;
  sheet.getRange(1, headers.length + 1).setValue(col).setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
}

// All writes are serialized: two quick saves must not hand out the same id or
// shift rows under each other. The web app, triggers and editor all run as the
// owner, so the user lock covers them, and it stays clear of the script lock
// triage.gs holds.
function _itmLocked(fn) {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(20000)) return { success: false, error: 'items are busy, try again' };
  try { return fn(); }
  finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

// Never reuses an id, even after the newest rows are deleted.
function _itmNextNumber(all, count) {
  var props = PropertiesService.getScriptProperties();
  var max = parseInt(props.getProperty('ITEMS_LAST_ID'), 10) || 0;
  all.forEach(function (x) {
    var m = String(x.item_id).match(/^ITM-(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  props.setProperty('ITEMS_LAST_ID', String(max + count));
  return max + 1;
}
function _itmId(n) { return 'ITM-' + String(n).padStart(5, '0'); }

function _itmClean(col, v) {
  if (v === undefined || v === null) return '';
  if (col === 'est_value' || col === 'cost') return String(v).trim() === '' ? '' : Math.max(0, _itmMoney(v));
  if (col === 'weight_g') { var w = _itmNum(v); return w > 0 ? Math.round(w * 100) / 100 : ''; }
  if (col === 'metal') { var m = String(v).trim().toLowerCase(); return ITM_METALS.indexOf(m) !== -1 ? m : 'other'; }
  if (col === 'karat') return String(v).trim().slice(0, 8);
  if (col === 'channel') { var c = String(v).trim(); return ITM_CHANNELS.indexOf(c) !== -1 ? c : 'unsorted'; }
  // A leading = or + would be read as a formula by Sheets.
  if (col === 'description') return String(v).replace(/\s+/g, ' ').trim().replace(/^[=+]+\s*/, '').slice(0, 300);
  if (col === 'note') return String(v).trim().replace(/^[=+]+\s*/, '').slice(0, 1000);
  return v;
}

// rows: objects without item_id get the next ITM- id. Returns the rows written.
function _itmAppend(rows, all) {
  if (!rows.length) return [];
  var sheet = _itmSheet(true);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var need = rows.filter(function (r) { return !r.item_id; }).length;
  var n = need ? _itmNextNumber(all, need) : 0;
  var nowIso = new Date().toISOString();
  rows.forEach(function (r) {
    if (!r.item_id) r.item_id = _itmId(n++);
    if (!r.created_at) r.created_at = nowIso;
    if (!r.channel) r.channel = 'unsorted';
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows.map(function (r) {
    return headers.map(function (h) { return r[h] === undefined ? '' : r[h]; });
  }));
  return rows;
}

function _itmPatch(item, patch) {
  var sheet = _itmSheet(true);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  Object.keys(patch).forEach(function (k) { item[k] = patch[k]; });
  sheet.getRange(item._row, 1, 1, headers.length).setValues([headers.map(function (h) { return item[h] === undefined ? '' : item[h]; })]);
}

function _itmDelete(items) {
  var sheet = _itmSheet(true);
  items.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (x) { sheet.deleteRow(x._row); });
}

// One item standing for a whole shipment.
function _itmFromShipment(ship, status) {
  var hold = itmHold(ship);
  return {
    shipment_id: ship.shipment_id,
    description: _itmClean('description', ship.item) || String(ship.shipment_id),
    metal: '', karat: '', weight_g: '',
    est_value: _itmClean('est_value', ship.appraised_value),
    cost: hold.purchased ? _itmMoney(ship.purchase_price) : '',
    channel: itmChannelFromPlan(ship.plan, '', ship.item),
    status: status || (!hold.purchased ? 'inspected' : hold.ready ? 'ready' : 'on_hold'),
    bin: _itmShipBin(ship),
  };
}

function _itmOut(shipmentId, ship) {
  var items = _itmAll().filter(function (x) { return String(x.shipment_id) === String(shipmentId); });
  ship = ship || (items.length ? _itmShip(shipmentId) : null);
  return items.map(function (x) {
    var o = {};
    ITEMS_COLS.forEach(function (c) { o[c] = x[c] === undefined ? '' : x[c]; });
    o.karat = String(o.karat); o.bin = String(o.bin);
    o.status = itmStatus(x, ship);
    return o;
  });
}

// ── Actions ────────────────────────────────────────────────────────────

// success:true is also how the CRM knows this version of the backend is live;
// it never POSTs an item action until it has seen it. write_off is the same
// signal for writeOffItem, which came later.
function getItems(shipmentId) {
  if (!shipmentId) return { success: false, error: 'shipment_id required' };
  return { success: true, write_off: true, items: _itmOut(shipmentId) };
}

// From an appraise run: one item per line, replacing items still "inspected".
// No lines → one item from the shipment itself.
function upsertItems(parsed) {
  var id = String(parsed.shipment_id || '').trim();
  var ship = id && _itmShip(id);
  if (!ship) return { success: false, error: 'shipment ' + id + ' not found' };
  var all = _itmAll();
  var mine = all.filter(function (x) { return String(x.shipment_id) === id; });
  // Once anything has been paid for or moved on, the split is settled: adding
  // the note's lines again would count the same pieces twice.
  if (mine.some(function (x) { return x.status !== 'inspected' && x.status !== 'returned'; })) {
    return { success: true, skipped: 'items already past inspection', items: _itmOut(id, ship) };
  }
  if (!mine.length && shipmentSaleState(id).closed) return { success: true, skipped: 'already sold', items: [] };
  // A channel picked before this run carries over: to the same piece, or from the
  // one item standing for the whole box to its parts (scrap goes by metal).
  var before = mine.filter(function (x) { return x.status === 'inspected' && x.channel && x.channel !== 'unsorted'; });
  var whole = mine.length === 1 && before.length === 1 ? before[0].channel : '';
  var channelFor = function (metal, desc, weight) {
    var was = before.filter(function (x) { return String(x.description).toLowerCase() === desc.toLowerCase() && _itmNum(x.weight_g) === _itmNum(weight); })[0];
    if (was) return was.channel;
    if (whole) return LOT_KINDS.indexOf(whole) !== -1 ? itmChannelFromPlan('melt', metal, desc) : whole;
    return itmChannelFromPlan(ship.plan, metal, desc);
  };
  var lines = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, 30);
  var rows = lines.map(function (l) {
    var metal = _itmClean('metal', l.metal), desc = _itmClean('description', l.description) || 'Item';
    return {
      shipment_id: id, description: desc, metal: metal, karat: _itmClean('karat', l.karat),
      weight_g: _itmClean('weight_g', l.weight_g), est_value: _itmClean('est_value', l.est_value) || 0,
      cost: '', channel: channelFor(metal, desc, l.weight_g), status: 'inspected', bin: _itmShipBin(ship),
    };
  });
  // A piece already sent back is still in the note; don't bring it back.
  var returned = mine.filter(function (x) { return x.status === 'returned'; });
  returned.forEach(function (x) {
    var same = function (r) {
      return r.description.toLowerCase() === String(x.description).toLowerCase() && _itmNum(r.weight_g) === _itmNum(x.weight_g);
    };
    for (var i = 0; i < rows.length; i++) if (same(rows[i])) { rows.splice(i, 1); break; }
  });
  if (!lines.length && !returned.length) { rows = [_itmFromShipment(ship, 'inspected')]; if (whole) rows[0].channel = whole; }

  var old = mine.filter(function (x) { return x.status === 'inspected'; });
  if (old.length) _itmDelete(old);
  var added = _itmAppend(rows, all);
  _itmMirror(added, old.map(function (x) { return x.item_id; }));
  Logger.log('upsertItems ' + id + ': ' + old.length + ' replaced, ' + added.length + ' written');
  return { success: true, items: _itmOut(id, ship) };
}

function addItem(parsed) {
  var id = String(parsed.shipment_id || '').trim();
  var ship = id && _itmShip(id);
  if (!ship) return { success: false, error: 'shipment ' + id + ' not found' };
  var all = _itmAll(), data = parsed.data || {};
  var first = !all.some(function (x) { return String(x.shipment_id) === id; });
  // The first item is the shipment; later ones start blank, at $0.
  var row = first ? _itmFromShipment(ship, 'inspected')
    : { shipment_id: id, description: '', metal: '', karat: '', weight_g: '', est_value: 0, cost: '',
        channel: 'unsorted', status: 'inspected', bin: _itmShipBin(ship) };
  ITM_EDITABLE.forEach(function (k) { if (data[k] !== undefined) row[k] = _itmClean(k, data[k]); });
  if (!row.description) row.description = 'Item';
  var added = _itmAppend([row], all);
  _itmMirror(added);
  return { success: true, item_id: added[0].item_id, items: _itmOut(id, ship) };
}

function _itmFind(itemId) {
  return _itmAll().filter(function (x) { return String(x.item_id) === String(itemId || ''); })[0] || null;
}

// A shipment nobody has split has no item yet: with shipment_id in place of
// item_id it gets its one Items row here, with the updates applied.
function updateItem(parsed) {
  var shipId = String(parsed.shipment_id || '').trim();
  if (!String(parsed.item_id || '').trim() && shipId) {
    var ship = _itmShip(shipId), all = _itmAll();
    if (!ship) return { success: false, error: 'shipment ' + shipId + ' not found' };
    if (all.some(function (y) { return String(y.shipment_id) === shipId; })) return { success: false, error: shipId + ' changed, refresh and try again' };
    if (shipmentSaleState(shipId).closed) return { success: false, error: shipId + ' is already sold' };
    var row = _itmFromShipment(ship), u0 = parsed.updates || {};
    ITM_EDITABLE.forEach(function (k) { if (u0[k] !== undefined) row[k] = _itmClean(k, u0[k]) || row[k]; });
    _itmMirror(_itmAppend([row], all));
    return { success: true, items: _itmOut(shipId, ship) };
  }
  var x = _itmFind(parsed.item_id);
  if (!x) return { success: false, error: 'item ' + parsed.item_id + ' not found' };
  if (ITM_LIVE.indexOf(x.status) === -1) return { success: false, error: x.item_id + ' is ' + x.status + ' and can\'t be edited' };
  var patch = {}, u = parsed.updates || {};
  ITM_EDITABLE.forEach(function (k) { if (u[k] !== undefined) patch[k] = _itmClean(k, u[k]); });
  if (patch.description === '') delete patch.description;
  _itmPatch(x, patch);
  _itmMirror([x]);
  return { success: true, items: _itmOut(x.shipment_id) };
}

function deleteItem(parsed) {
  var x = _itmFind(parsed.item_id);
  if (!x) return { success: false, error: 'item ' + parsed.item_id + ' not found' };
  if (x.status !== 'inspected') return { success: false, error: 'only inspected items can be deleted; ' + x.item_id + ' is ' + x.status };
  _itmDelete([x]);
  _itmMirror([], [x.item_id]);
  return { success: true, items: _itmOut(x.shipment_id) };
}

function returnItem(parsed) {
  var x = _itmFind(parsed.item_id);
  if (!x) return { success: false, error: 'item ' + parsed.item_id + ' not found' };
  var ship = _itmShip(x.shipment_id) || {};
  var st = itmStatus(x, ship);
  if (st !== 'inspected' && st !== 'on_hold') return { success: false, error: x.item_id + ' is ' + st + ' and can\'t be returned' };
  _itmPatch(x, { status: 'returned', cost: 0 });
  _itmMirror([x]);
  Logger.log('returnItem ' + x.item_id + ' (' + x.shipment_id + ')');
  // Costs are NOT re-allocated here; the CRM warns and opens the cost editor.
  return { success: true, paid: ITM_PAID_STAGES.indexOf(String(ship.stage || '').toLowerCase().trim()) !== -1,
           items: _itmOut(x.shipment_id, ship) };
}

// Mark Paid / adjust costs. items = [{item_id, cost, channel}] covering every
// live item and summing to paid. No Items rows at all → one is created.
function confirmItems(parsed) {
  var id = String(parsed.shipment_id || '').trim();
  var ship = id && _itmShip(id);
  if (!ship) return { success: false, error: 'shipment ' + id + ' not found' };
  var all = _itmAll();
  var mine = all.filter(function (x) { return String(x.shipment_id) === id; });
  if (!mine.length) {
    var added = _itmAppend([_itmFromShipment(ship, 'on_hold')], all);
    _itmMirror(added);
    return { success: true, created: true, items: _itmOut(id, ship) };
  }
  var live = mine.filter(function (x) { return ITM_LIVE.indexOf(x.status) !== -1; });
  if (!live.length) return { success: true, items: _itmOut(id, ship) };
  var given = {};
  (Array.isArray(parsed.items) ? parsed.items : []).forEach(function (g) { given[String(g.item_id)] = g; });
  if (live.some(function (x) { return !given[x.item_id]; }) || Object.keys(given).length !== live.length) {
    return { success: false, error: 'the item list changed, reopen and try again' };
  }
  var gone = mine.filter(function (x) { return live.indexOf(x) === -1 && x.status !== 'returned'; });
  var paid = _itmMoney(_itmMoney(ship.purchase_price) - _itmSum(gone, function (x) { return _itmNum(x.cost); }));
  var sum = _itmMoney(_itmSum(live, function (x) { return _itmMoney(given[x.item_id].cost); }));
  if (Math.abs(sum - paid) > 0.005) {
    return { success: false, error: 'item costs add up to $' + sum.toFixed(2) + ', paid is $' + paid.toFixed(2) };
  }
  live.forEach(function (x) {
    var g = given[x.item_id];
    _itmPatch(x, { cost: Math.max(0, _itmMoney(g.cost)), channel: _itmClean('channel', g.channel || x.channel),
                   status: x.status === 'inspected' ? 'on_hold' : x.status, bin: _itmShipBin(ship) });
  });
  _itmMirror(live);
  Logger.log('confirmItems ' + id + ': ' + live.length + ' item(s), $' + sum);
  return { success: true, items: _itmOut(id, ship) };
}

// Gift / write off one item: status written_off, off the shelf. A gift is
// credited at parsed.value (its est_value when not given): that is its proceeds,
// imputed = TRUE, and the amount of its discretionary Sales row. Every other
// reason is proceeds 0 and a $0 loss row. Manual (INV-) stock gets a Sales row
// for a gift only: ROI counts gross from Sales, so the value has to be there.
// The 538 hold does not block it; the CRM warns. A shipment nobody
// split has a blank item_id and gets its one Items row here.
var ITM_WRITE_OFF_REASONS = ['gift', 'loss', 'returned to customer', 'other'];
function writeOffItem(parsed) {
  var reason = String(parsed.reason || '').trim().toLowerCase();
  if (ITM_WRITE_OFF_REASONS.indexOf(reason) === -1) return { success: false, error: 'pick a reason' };
  var typed = _itmClean('note', parsed.note).replace(/\s+/g, ' ').slice(0, 300);
  var why = reason + (typed ? ': ' + typed : ''), gift = reason === 'gift';
  var rawValue = String(parsed.value === undefined || parsed.value === null ? '' : parsed.value).replace(/[$,\s]/g, '');
  if (gift && rawValue && !/^\d*\.?\d+$|^\d+\.$/.test(rawValue)) return { success: false, error: 'value to credit must be a number' };

  var converted = _itmConvertManual();
  if (converted.length) { SpreadsheetApp.flush(); _itmMirror(converted); }
  var now = new Date(), nowIso = now.toISOString(), all = _itmAll();
  var itemId = String(parsed.item_id || '').trim(), shipId = String(parsed.shipment_id || '').trim();
  var x = itemId ? all.filter(function (y) { return String(y.item_id) === itemId; })[0] : null;
  if (itemId && !x) return { success: false, error: 'item ' + itemId + ' not found' };
  if (x) shipId = String(x.shipment_id || '').trim();
  var shipById = _salesShipById(), ship = shipId ? shipById[shipId] : null;
  if (!x && !ship) return { success: false, error: 'shipment ' + shipId + ' not found' };
  if (shipId && !ship) return { success: false, error: 'shipment ' + shipId + ' not found' };
  var mine = shipId ? all.filter(function (y) { return String(y.shipment_id) === shipId; }) : [];
  if (!x && mine.length) return { success: false, error: shipId + ' changed, refresh and try again' };
  if (x && ITM_LIVE.indexOf(x.status) === -1) return { success: false, error: x.item_id + ' is ' + String(x.status).replace(/_/g, ' ') + ' and can\'t be written off' };
  if (ship && ITM_PAID_STAGES.indexOf(String(ship.stage || '').toLowerCase().trim()) === -1) {
    return { success: false, error: shipId + ' isn\'t marked paid yet' };
  }

  var cost = x ? _itmMoney(x.cost) : 0, closes = false;
  var value = !gift ? 0 : _itmMoney(parsed.value === undefined || parsed.value === null ? (x || { est_value: ship.appraised_value }).est_value : rawValue);
  // A run that died after the Sales row was written picks up from there.
  var allSales = getSales(), prior = itemId ? _itmWriteOffSale(allSales, itemId) : null;
  if (prior) value = _itmMoney(prior.amount);
  _itmEnsureColumn('imputed');
  var patch = { status: 'written_off', proceeds: value, proceeds_at: nowIso, bin: '', imputed: gift ? 'TRUE' : '' };
  if (ship) {
    var state = _salesStateIndex(allSales, shipById)[shipId];
    if (!prior && state && state.closed) return { success: false, error: shipId + ' is already sold' };
    closes = !mine.some(function (y) { return y !== x && (y.status === 'in_lot' || ITM_LIVE.indexOf(y.status) !== -1); });
    if (prior) cost = _itmMoney(prior.cost_basis);
    else {
      // The cost it shows on the shelf, partial sales included, so shelf plus
      // written off always equals what the shelf was before.
      var shown = itmShipmentView(ship, mine, _invShelfTotals(ship, state, now)).filter(function (y) { return y.item_id === itemId; })[0];
      cost = Math.min(shown ? _itmMoney(shown.cost) : 0, state ? state.remaining_cost : _itmMoney(ship.purchase_price));
    }
    patch.cost = cost;
  }
  if (!x) {
    x = _itmFromShipment(ship);
    Object.keys(patch).forEach(function (k) { x[k] = patch[k]; });
    // Off the shelf only once the Sales row is in: until then it is a plain item.
    x.status = 'on_hold'; x.bin = _itmShipBin(ship); x.proceeds = ''; x.proceeds_at = ''; x.imputed = '';
    _itmAppend([x], all);
    SpreadsheetApp.flush();
    x = _itmFind(x.item_id);
  }
  if ((ship || gift) && !prior) _lotAppendSales([_itmWriteOffRow(x, shipId, gift, value, cost, closes, why, now)]);
  // Manual stock may have no Sales row, so the item itself has to say why.
  var oldNote = String(x.note || '').trim();
  patch.note = _itmClean('note', oldNote ? oldNote + ' | ' + why : why);
  _itmPatch(x, patch);
  _itmMirror([x]);
  Logger.log('writeOffItem ' + x.item_id + ' (' + (shipId || 'manual') + '): ' + why + ', cost $' + cost + (gift ? ', credited $' + value : '') + (closes ? ', closes ' + shipId : ''));
  return { success: true, item_id: x.item_id, proceeds: value, closed: closes, clear_bins: closes || (ship && !mine.some(function (y) { return y.item_id !== x.item_id && ITM_LIVE.indexOf(y.status) !== -1; })) ? [shipId] : [],
           items: shipId ? _itmOut(shipId, ship) : [] };
}

function _itmWriteOffSale(sales, itemId) {
  return sales.filter(function (s) { return _saleIsItemWriteOff(s) && String(s.notes).split(' ')[0] === String(itemId); })[0] || null;
}
function _itmWriteOffRow(x, shipId, gift, value, cost, closes, why, when) {
  return {
    shipment_ids: shipId, buyer_name: gift ? 'Gift' : 'Write-off', amount: value,
    sale_date: Utilities.formatDate(when, Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    notes: x.item_id + ' ' + x.description, created_at: new Date().toISOString(), sale_type: gift ? 'discretionary' : 'loss',
    manual_cost: shipId ? '' : cost, cost_basis: cost, closes_shipment: !shipId ? '' : closes ? 'TRUE' : 'FALSE',
    item_note: why + (gift ? ' · imputed' : ''),
  };
}

// Run from the editor. Gifts written off before they carried a value: proceeds =
// est_value, imputed TRUE, and the same amount on the item's Sales row (added if
// it has none, as manual stock didn't). Idempotent: imputed items are skipped.
function fixGiftProceeds() {
  var out = _itmLocked(function () {
    _itmEnsureColumn('imputed');
    var c = { fixed: 0, credited: 0, sales_updated: 0, sales_added: 0, no_est_value: 0, already_imputed: 0 };
    var allSales = getSales(), changed = [];
    _itmAll().forEach(function (x) {
      if (x.status !== 'written_off') return;
      // The note ends with the reason writeOffItem was given.
      var said = String(x.note || '').match(/(?:^| \| )(gift|loss|returned to customer|other)(?=:| \||$)/g) || [];
      if (!/gift$/.test(said[said.length - 1] || '')) return;
      if (_saleTrue(x.imputed)) { c.already_imputed++; return; }
      if (_itmNum(x.proceeds) !== 0) return;
      var value = Math.max(0, _itmMoney(x.est_value)), shipId = String(x.shipment_id || '').trim();
      if (!value) { c.no_est_value++; Logger.log('  ' + x.item_id + ' skipped: no est_value'); return; }
      var sale = _itmWriteOffSale(allSales, x.item_id);
      if (sale) {
        var note = String(sale.item_note || '');
        var r = updateSale(sale.sale_id, { amount: value, item_note: /imputed/.test(note) ? note : note + ' · imputed' });
        if (!r.success) { Logger.log('  ' + x.item_id + ' skipped: ' + r.error); return; }
        c.sales_updated++;
      } else if (!shipId) {
        var why = String(x.note).slice(String(x.note).lastIndexOf(said[said.length - 1])).replace(/^ \| /, '');
        _lotAppendSales([_itmWriteOffRow(x, '', true, value, _itmMoney(x.cost), false, why, _invDate(x.proceeds_at) || new Date())]);
        c.sales_added++;
      } else { Logger.log('  ' + x.item_id + ' (' + shipId + ') skipped: its Sales row is missing'); return; }
      _itmPatch(x, { proceeds: value, imputed: 'TRUE' });
      changed.push(x);
      c.fixed++;
      c.credited = _itmMoney(c.credited + value);
      Logger.log('  ' + x.item_id + ' · $' + value + ' · ' + x.description);
    });
    _itmMirror(changed);
    return c;
  });
  Logger.log('fixGiftProceeds: ' + JSON.stringify(out));
  if (out.fixed) _roiCacheBust();
  return out;
}

function _itmHandle(fn, parsed) {
  try { return _itmLocked(function () { return fn(parsed || {}); }); }
  catch (e) { Logger.log(fn.name + ' failed: ' + e); return { success: false, error: String(e && e.message || e) }; }
}
function handleGetItems(shipmentId) {
  try { return getItems(shipmentId); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}
function handleUpsertItems(parsed)  { return _itmHandle(upsertItems, parsed); }
function handleAddItem(parsed)      { return _itmHandle(addItem, parsed); }
function handleUpdateItem(parsed)   { return _itmHandle(updateItem, parsed); }
function handleDeleteItem(parsed)   { return _itmHandle(deleteItem, parsed); }
function handleReturnItem(parsed)   { return _itmHandle(returnItem, parsed); }
function handleConfirmItems(parsed) { return _itmHandle(confirmItems, parsed); }
function handleWriteOffItem(parsed) {
  var r = _itmHandle(writeOffItem, parsed);
  // Outside the lock, like handleAddToLot: updateShipment takes it again.
  (r.clear_bins || []).forEach(function (id) {
    try { updateShipment(id, { bin_number: '' }); } catch (e) { Logger.log('write-off bin clear ' + id + ' (non-fatal): ' + e); }
  });
  if (r.success) _roiCacheBust();
  return r;
}

// ── Hooks from the shipment writers ────────────────────────────────────

// patchFor(item) → fields to change, on every live item of one shipment.
function _itmPatchLive(shipmentId, patchFor) {
  return _itmLocked(function () {
    var changed = _itmAll().filter(function (x) {
      if (String(x.shipment_id) !== String(shipmentId) || ITM_LIVE.indexOf(x.status) === -1) return false;
      var p = patchFor(x);
      if (Object.keys(p).every(function (k) { return String(x[k]) === String(p[k]); })) return false;
      _itmPatch(x, p);
      return true;
    });
    _itmMirror(changed);
    return { success: true, changed: changed.length };
  });
}
function itemsSyncBin(shipmentId, bin) {
  var b = String(bin === null || bin === undefined ? '' : bin).trim();
  return _itmPatchLive(shipmentId, function () { return { bin: b }; });
}
function itemsSetPlanChannel(shipmentId, plan) {
  return _itmPatchLive(shipmentId, function (x) { return { channel: itmChannelFromPlan(plan, x.metal, x.description) }; });
}

// Writes the on_hold → ready flip to the sheet. Every reader already applies
// the clock, so this only keeps the stored column honest. Runs nightly from
// pgReconcile.
function itemsRefreshHold() {
  return _itmLocked(function () {
    var shipById = _salesShipById(), now = new Date();
    var changed = _itmAll().filter(function (x) {
      var st = itmStatus(x, shipById[x.shipment_id], now);
      if (st === x.status) return false;
      _itmPatch(x, { status: st });
      return true;
    });
    _itmMirror(changed);
    Logger.log('itemsRefreshHold: ' + changed.length + ' item(s) on_hold → ready');
    return { success: true, changed: changed.length };
  });
}

// ── Manual stock (INV-) ────────────────────────────────────────────────
// Copies any "Inventory Items" row not yet on the Items tab. The old tab is
// left in place, untouched and no longer written to. Caller holds the lock.
function _itmConvertManual() {
  var all = _itmAll(), have = {};
  all.forEach(function (x) { have[x.item_id] = true; });
  var rows = _invLegacyItems().filter(function (m) { return !have[String(m.id).trim()]; }).map(function (m) {
    var when = _invDate(m.acquired_date) || _invDate(m.created_at);
    return {
      item_id: String(m.id).trim(), shipment_id: '', created_at: _invIso(when), description: _itmClean('description', m.description),
      metal: '', karat: '', weight_g: '', est_value: _itmClean('est_value', m.appraised), cost: _itmClean('cost', m.cost),
      channel: 'unsorted', status: 'ready', bin: String(m.bin === undefined ? '' : m.bin).trim(), note: _itmClean('note', m.note),
    };
  });
  return _itmAppend(rows, all);
}

// ── Migration ──────────────────────────────────────────────────────────
// Run from the editor. Idempotent: a shipment that has any Items row is
// skipped. previewMigrateShipmentsToItems() counts without writing.
function previewMigrateShipmentsToItems() { return _itmMigrate(true); }
function migrateShipmentsToItems() { return _itmMigrate(false); }

function _itmMigrate(dryRun) {
  var out = _itmLocked(function () {
    var before = getInventoryByBin().summary;
    var shipById = _salesShipById();
    var sales = _salesStateIndex(getSales(), shipById);
    var all = _itmAll(), byShip = _itmByShipment(all);
    var c = { created: 0, by_status: {}, by_channel: {}, already_had_items: 0, no_bin: 0, sold: 0, manual_converted: 0 };
    var rows = [];
    Object.keys(shipById).forEach(function (id) {
      var s = shipById[id];
      if (sales[id] && sales[id].closed) { c.sold++; return; }
      if (!_invBinKey(s.bin_number)) { c.no_bin++; return; }
      if (byShip[id]) { c.already_had_items++; return; }
      var row = _itmFromShipment(s);
      c.by_status[row.status] = (c.by_status[row.status] || 0) + 1;
      c.by_channel[row.channel] = (c.by_channel[row.channel] || 0) + 1;
      rows.push(row);
    });
    c.created = rows.length;
    if (dryRun) {
      var have = {};
      all.forEach(function (x) { have[x.item_id] = true; });
      c.manual_converted = _invLegacyItems().filter(function (m) { return !have[String(m.id).trim()]; }).length;
    } else {
      _itmAppend(rows, all);
      c.manual_converted = _itmConvertManual().length;
      SpreadsheetApp.flush();
      // Rule 2, checked: the shipment-level totals must not have moved.
      var after = getInventoryByBin().summary;
      c.totals_unchanged = ['owned_count', 'owned_paid', 'owned_appraised', 'unpurchased_count', 'unpurchased_appraised',
        'manual_count', 'manual_cost', 'manual_appraised'].every(function (k) { return Math.abs(before[k] - after[k]) < 0.01; });
      if (!c.totals_unchanged) Logger.log('⚠ totals moved. before ' + JSON.stringify(before) + ' after ' + JSON.stringify(after));
    }
    return c;
  });
  Logger.log((dryRun ? '[DRY RUN] ' : '') + 'migrateShipmentsToItems: ' + JSON.stringify(out));
  if (!dryRun && out.success !== false) pgReconcileItems();
  return out;
}

// ── Postgres mirror ────────────────────────────────────────────────────
// Same route and kill switch as pgsync.gs, batched so one save is one request.
// Until docs/items-table.sql has been run the endpoint refuses, so a refusal
// pauses mirroring for an hour; pgReconcileItems catches the table up nightly.
function _itmPgPost(rows, deletes) {
  var cfg = _pgCfg();
  if (!cfg.enabled) return false;
  var res = UrlFetchApp.fetch(PG_MIRROR_ENDPOINT, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ key: cfg.key, table: 'items', rows: rows, deletes: deletes }),
  });
  if (res.getResponseCode() === 200) return true;
  Logger.log('pgsync: items HTTP ' + res.getResponseCode() + ' — ' + res.getContentText().slice(0, 200));
  return false;
}
function _itmPgRow(x) {
  var o = {};
  ITEMS_COLS.forEach(function (c) { o[c] = x[c] === undefined ? '' : x[c]; });
  return o;
}
function _itmMirror(items, deletedIds) {
  try {
    if (!items.length && !(deletedIds || []).length) return;
    var cache = CacheService.getScriptCache();
    if (cache.get('items_pg_paused')) return;
    if (!_itmPgPost(items.map(_itmPgRow), deletedIds || [])) cache.put('items_pg_paused', '1', 3600);
  } catch (e) { Logger.log('items mirror (non-fatal): ' + e); }
}
// Makes the Postgres table match the sheet: pushes every row, drops extras.
function pgReconcileItems() {
  try {
    var pg = _pgFingerprint('items', ['status']);
    if (!pg) { Logger.log('  items: not in Postgres yet (docs/items-table.sql), skipping'); return; }
    var rows = _itmAll().map(_itmPgRow), have = {};
    rows.forEach(function (r) { have[r.item_id] = true; });
    var extra = Object.keys(pg).filter(function (id) { return !have[id]; });
    var ok = true;
    for (var i = 0; i < rows.length; i += 200) ok = _itmPgPost(rows.slice(i, i + 200), []) && ok;
    if (extra.length) ok = _itmPgPost([], extra) && ok;
    if (ok) CacheService.getScriptCache().remove('items_pg_paused');
    Logger.log('  items: ' + rows.length + ' pushed, ' + extra.length + ' removed' + (ok ? '' : ' (with errors)'));
  } catch (e) { Logger.log('pgReconcileItems (non-fatal): ' + e); }
}
