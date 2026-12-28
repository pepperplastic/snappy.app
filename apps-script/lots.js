// ═══════════════════════════════════════════════════════════════════════
//  lots.gs — scrap lots sent to a refiner (Dec 28 2026). Builds on items.gs.
//
//  open → shipped → settled, one open lot per kind at a time. An item in a lot
//  is in_lot: off the shelf, out of inventory value, still paid for. Settling
//  splits one typed number across the lot's items and writes a Sales row of
//  type "melt" for each, cost_basis = the item's cost, item_note = the lot id.
//
//  Totals: an item takes the cost it was showing on the Inventory tab with it
//  (itmShipmentView), so shelf + lots always equals what the shelf was before.
//
//  LOT-000 "historical" is backfillMeltedShipments: melted before lots existed.
//  Those items have historical = TRUE and NO Sales rows, so no Sales or ROI
//  figure includes them.
// ═══════════════════════════════════════════════════════════════════════

var LOTS_TAB = 'Lots';
var LOTS_COLS = ['lot_id', 'kind', 'status', 'created_at', 'shipped_at', 'settled_at', 'refiner', 'tracking',
  'expected_payout', 'settlement_amount', 'note'];
var LOT_KINDS = ['gold_scrap', 'scrap'];
var LOT_HISTORICAL = 'LOT-000';

// ── Settlement split ───────────────────────────────────────────────────

// Fraction of the weight that is gold; 0 when it isn't gold or isn't known.
// "14" → 14/24, "585" → .585. No metal but a karat of 24 or less reads as gold.
function lotGoldPurity(metal, karat) {
  var k = _itmNum(karat);
  metal = String(metal || '').trim().toLowerCase();
  if (!(k > 0) || k > 1000) return 0;
  if (metal !== 'gold' && !(metal === '' && k <= 24)) return 0;
  return k <= 24 ? k / 24 : k / 1000;
}

// `amount` shared across `items`, to the cent, always adding up to amount.
//  scrap: by cost (all zero → even).
//  gold_scrap: by fine gold weight. Items with no usable weight or karat take
//  their cost share of the amount first; the rest is split by weight.
function lotSplit(kind, items, amount) {
  var cost = function (x) { return Math.max(0, _itmNum(x.cost)); };
  if (kind !== 'gold_scrap') return itmAllocate(amount, items.map(cost));
  var fine = items.map(function (x) { return Math.max(0, _itmNum(x.weight_g)) * lotGoldPurity(x.metal, x.karat); });
  var weighed = [], blank = [];
  items.forEach(function (x, i) { (fine[i] > 0 ? weighed : blank).push(i); });
  if (!weighed.length) return itmAllocate(amount, items.map(cost));
  var sumCost = function (idx) { return _itmSum(idx, function (i) { return cost(items[i]); }); };
  var wc = sumCost(weighed), bc = sumCost(blank);
  // No cost anywhere means there is no cost share to give: weight takes it all.
  var pools = (wc + bc) > 0 ? itmAllocate(amount, [wc, bc]) : [_itmMoney(amount), 0];
  var out = items.map(function () { return 0; });
  itmAllocate(pools[0], weighed.map(function (i) { return fine[i]; })).forEach(function (v, j) { out[weighed[j]] = v; });
  if (blank.length) itmAllocate(pools[1], blank.map(function (i) { return cost(items[i]); })).forEach(function (v, j) { out[blank[j]] = v; });
  return out;
}

// ── Sheet access ───────────────────────────────────────────────────────

function _lotSheet(create) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(LOTS_TAB);
  if (sheet || !create) return sheet;
  sheet = ss.insertSheet(LOTS_TAB);
  sheet.appendRow(LOTS_COLS);
  sheet.getRange(1, 1, 1, LOTS_COLS.length).setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
  sheet.setFrozenRows(1);
  Logger.log('Created ' + LOTS_TAB + ' tab');
  return sheet;
}
function _lotAll() {
  var sheet = _lotSheet(false);
  if (!sheet) return [];
  return sheetToObjects(sheet).map(function (o, i) { o._row = i + 2; return o; })
    .filter(function (o) { return String(o.lot_id || '').trim(); });
}
function _lotFind(lotId) {
  return _lotAll().filter(function (l) { return String(l.lot_id) === String(lotId || ''); })[0] || null;
}
function _lotWrite(lot) {
  var sheet = _lotSheet(true);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  // Plain text, or Sheets rounds a 20-digit tracking number.
  var t = headers.indexOf('tracking');
  if (t >= 0) sheet.getRange(lot._row, t + 1).setNumberFormat('@');
  sheet.getRange(lot._row, 1, 1, headers.length).setValues([headers.map(function (h) { return lot[h] === undefined ? '' : lot[h]; })]);
}
function _lotCreate(lots, fields) {
  var sheet = _lotSheet(true), max = 0;
  lots.forEach(function (l) { var m = String(l.lot_id).match(/^LOT-(\d+)$/); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  var lot = { lot_id: 'LOT-' + String(max + 1).padStart(3, '0'), status: 'open', created_at: new Date().toISOString() };
  Object.keys(fields).forEach(function (k) { lot[k] = fields[k]; });
  lot._row = sheet.getLastRow() + 1;
  _lotWrite(lot);
  lots.push(lot);
  return lot;
}
function _lotText(v) { return String(v === undefined || v === null ? '' : v).trim().replace(/^[=+]+\s*/, '').slice(0, 120); }

// ── Read ───────────────────────────────────────────────────────────────

// Every lot with its manifest. success:true also tells the CRM this version of
// the backend has lots; it never POSTs a lot action before seeing it.
function getLots() {
  var lots = _lotAll();
  if (!lots.length) return { success: true, lots: [] };
  var shipById = _salesShipById(), custName = {}, byLot = {};
  getCustomers().forEach(function (c) { if (c.customer_id) custName[c.customer_id] = String(c.name || '').trim() || String(c.email || ''); });
  _itmAll().forEach(function (x) {
    var id = String(x.lot_id || '');
    if (!id) return;
    var ship = shipById[x.shipment_id] || {};
    (byLot[id] = byLot[id] || []).push({
      item_id: String(x.item_id), shipment_id: String(x.shipment_id || ''),
      customer: custName[ship.customer_id] || '', description: String(x.description || ''),
      metal: String(x.metal || ''), karat: String(x.karat || ''), weight_g: x.weight_g === undefined ? '' : x.weight_g,
      cost: _itmMoney(x.cost), proceeds: x.proceeds === undefined ? '' : x.proceeds, status: String(x.status || ''),
    });
  });
  return { success: true, lots: lots.map(function (l) {
    var o = {};
    LOTS_COLS.forEach(function (c) { o[c] = l[c] === undefined ? '' : l[c]; });
    ['created_at', 'shipped_at', 'settled_at'].forEach(function (c) { o[c] = _invIso(_invDate(o[c])); });
    o.tracking = String(o.tracking);
    o.historical = o.lot_id === LOT_HISTORICAL;
    o.items = byLot[o.lot_id] || [];
    return o;
  }) };
}

// Paid for, sitting in a lot, not settled yet. Shown in the ROI tooltip only.
function lotsInTransit() {
  var xs = _itmAll().filter(function (x) { return x.status === 'in_lot'; });
  return { count: xs.length, cost: _itmMoney(_itmSum(xs, function (x) { return _itmNum(x.cost); })) };
}

// ── Actions ────────────────────────────────────────────────────────────

// items = [{item_id, shipment_id}] as the Inventory tab lists them; a shipment
// nobody split has a blank item_id and gets its one Items row here. Each item
// goes to the open lot of its channel's kind. All or nothing.
function addToLot(parsed) {
  var refs = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, 200);
  if (!refs.length) return { success: false, error: 'no items selected' };
  var converted = _itmConvertManual();
  if (converted.length) { SpreadsheetApp.flush(); _itmMirror(converted); }

  var now = new Date(), all = _itmAll(), byShip = _itmByShipment(all), byId = {};
  all.forEach(function (x) { byId[x.item_id] = x; });
  var shipById = _salesShipById(), sales = _salesStateIndex(getSales(), shipById);
  var views = {}, seen = {}, picked = [], problems = [];
  // The cost each piece shows on the shelf right now, partial sales included.
  var shelfCost = function (shipId, itemId) {
    if (!views[shipId]) views[shipId] = itmShipmentView(shipById[shipId], byShip[shipId] || [], _invShelfTotals(shipById[shipId], sales[shipId], now));
    var v = views[shipId].filter(function (y) { return y.item_id === itemId; })[0];
    return v ? v.cost : 0;
  };

  refs.forEach(function (ref) {
    var itemId = String(ref.item_id || '').trim(), shipId = String(ref.shipment_id || '').trim();
    var label = itemId || shipId;
    if (!label || seen[label]) return;
    seen[label] = true;
    var x = itemId ? byId[itemId] : null;
    if (itemId ? !x : (!shipById[shipId] || byShip[shipId])) { problems.push(label + ' changed, refresh and try again'); return; }
    if (x) shipId = String(x.shipment_id || '').trim();
    var ship = shipId ? shipById[shipId] : null;
    if (shipId && !ship) { problems.push(label + ': shipment not found'); return; }
    var row = x || _itmFromShipment(ship);
    var st = itmStatus(row, ship, now), kind = String(row.channel || '');
    if (st !== 'ready') problems.push(label + ' is ' + st.replace(/_/g, ' ') + ', not ready');
    else if (LOT_KINDS.indexOf(kind) === -1) problems.push(label + ' is not in a scrap channel');
    else if (shipId && sales[shipId] && sales[shipId].closed) problems.push(label + ' is already sold');
    else picked.push({ row: row, isNew: !x, kind: kind, shipment_id: shipId, cost: shipId ? shelfCost(shipId, itemId) : _itmMoney(row.cost) });
  });
  if (problems.length) return { success: false, error: problems.slice(0, 5).join('; ') };

  var lots = _lotAll(), used = [], fresh = [], changed = [];
  LOT_KINDS.forEach(function (kind) {
    var mine = picked.filter(function (p) { return p.kind === kind; });
    if (!mine.length) return;
    var lot = lots.filter(function (l) { return l.kind === kind && l.status === 'open'; })[0] || _lotCreate(lots, { kind: kind });
    mine.forEach(function (p) {
      var patch = { lot_id: lot.lot_id, status: 'in_lot', bin: '', cost: p.cost };
      if (p.isNew) { Object.keys(patch).forEach(function (k) { p.row[k] = patch[k]; }); fresh.push(p.row); }
      else { _itmPatch(p.row, patch); changed.push(p.row); }
    });
    used.push({ lot_id: lot.lot_id, kind: kind, added: mine.length });
  });
  _itmAppend(fresh, all);
  _itmMirror(changed.concat(fresh));

  // A shipment gives up its bin once nothing of it is left on the shelf.
  var clear = {};
  picked.forEach(function (p) {
    if (p.shipment_id && !(byShip[p.shipment_id] || []).some(function (x) { return ITM_LIVE.indexOf(x.status) !== -1; })) clear[p.shipment_id] = true;
  });
  Logger.log('addToLot: ' + JSON.stringify(used));
  return { success: true, lots: used, clear_bins: Object.keys(clear) };
}

function markLotShipped(parsed) {
  var lot = _lotFind(parsed.lot_id);
  if (!lot) return { success: false, error: 'lot ' + parsed.lot_id + ' not found' };
  if (lot.status !== 'open') return { success: false, error: lot.lot_id + ' is already ' + lot.status };
  if (!_itmAll().some(function (x) { return x.lot_id === lot.lot_id; })) return { success: false, error: lot.lot_id + ' is empty' };
  lot.status = 'shipped';
  lot.shipped_at = new Date().toISOString();
  lot.refiner = _lotText(parsed.refiner);
  lot.tracking = _lotText(parsed.tracking);
  if (_itmNum(parsed.expected_payout) > 0) lot.expected_payout = _itmMoney(parsed.expected_payout);
  _lotWrite(lot);
  return { success: true, lot_id: lot.lot_id };
}

// One number in; proceeds per item, a melt Sales row each, lot settled. The lot
// is marked settled last, so a run that dies halfway can be repeated: Sales rows
// already written are found again, never written twice.
function settleLot(parsed) {
  var raw = String(parsed.amount === undefined || parsed.amount === null ? '' : parsed.amount).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(raw)) return { success: false, error: 'enter the settlement amount' };
  var amount = _itmMoney(raw);
  var lot = _lotFind(parsed.lot_id);
  if (!lot) return { success: false, error: 'lot ' + parsed.lot_id + ' not found' };
  if (lot.status === 'settled') return { success: false, error: lot.lot_id + ' is already settled' };
  var all = _itmAll();
  var mine = all.filter(function (x) { return x.lot_id === lot.lot_id; });
  if (!mine.length) return { success: false, error: lot.lot_id + ' is empty' };

  var allSales = getSales(), done = {};
  allSales.forEach(function (s) {
    if (String(s.sale_type) === 'melt' && String(s.item_note) === lot.lot_id) done[String(s.notes).split(' ')[0]] = true;
  });
  if (Object.keys(done).length && _itmMoney(lot.settlement_amount) !== amount) {
    return { success: false, error: lot.lot_id + ' was part-way settled at $' + _itmMoney(lot.settlement_amount).toFixed(2) + '. Enter that amount to finish it.' };
  }
  lot.settlement_amount = amount;
  if (String(lot.expected_payout || '') === '' && _itmNum(parsed.expected_payout) > 0) lot.expected_payout = _itmMoney(parsed.expected_payout);
  _lotWrite(lot);

  var now = new Date(), nowIso = now.toISOString();
  var parts = lotSplit(lot.kind, mine, amount);
  var state = _salesStateIndex(allSales, _salesShipById()), shipById = _salesShipById();
  var left = {}, lastOf = {}, byShip = _itmByShipment(all);
  mine.forEach(function (x) { if (x.shipment_id) lastOf[x.shipment_id] = x.item_id; });
  var rows = [];
  mine.forEach(function (x, i) {
    if (done[x.item_id]) return;
    var id = String(x.shipment_id || ''), cost = _itmMoney(x.cost), closes = '';
    if (id) {
      // Never more than the shipment has left: a sale may have closed it since.
      if (left[id] === undefined) left[id] = state[id] ? state[id].remaining_cost : _itmMoney((shipById[id] || {}).purchase_price);
      cost = Math.min(cost, left[id]);
      left[id] = _itmMoney(left[id] - cost);
      // Closed when nothing else of the shipment is on the shelf or in a lot.
      var open = (byShip[id] || []).some(function (y) {
        return y.lot_id !== lot.lot_id && (y.status === 'in_lot' || ITM_LIVE.indexOf(y.status) !== -1);
      });
      closes = !open && lastOf[id] === x.item_id ? 'TRUE' : 'FALSE';
    }
    rows.push({
      shipment_ids: id, buyer_name: lot.refiner || 'Refiner', amount: parts[i],
      sale_date: Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM-dd'),
      notes: x.item_id + ' ' + x.description, created_at: nowIso, sale_type: 'melt',
      manual_cost: id ? '' : cost, cost_basis: cost, closes_shipment: closes, item_note: lot.lot_id,
    });
  });
  _lotAppendSales(rows);
  mine.forEach(function (x, i) { _itmPatch(x, { proceeds: parts[i], proceeds_at: nowIso, status: 'melted' }); });
  _itmMirror(mine);
  lot.status = 'settled';
  lot.settled_at = nowIso;
  _lotWrite(lot);
  Logger.log('settleLot ' + lot.lot_id + ': $' + amount + ' over ' + mine.length + ' item(s)');
  return { success: true, lot_id: lot.lot_id, items: mine.length, sales_rows: rows.length };
}

// All rows in one write, so a settlement can't be half-recorded in Sales.
function _lotAppendSales(rows) {
  if (!rows.length) return;
  var sheet = _ensureSalesTab();
  var n = parseInt(nextId(sheet, 'SALE-', 0).replace('SALE-', ''), 10);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows.map(function (r, i) {
    r.sale_id = 'SALE-' + String(n + i).padStart(3, '0');
    return headers.map(function (h) { return r[h] === undefined ? '' : r[h]; });
  }));
}

function handleGetLots() {
  try { return getLots(); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}
function handleAddToLot(parsed) {
  var r = _itmHandle(addToLot, parsed);
  // Outside the lock: updateShipment takes it again to sync item bins. If this
  // fails the shipment is off the Inventory tab anyway (no live items).
  (r.clear_bins || []).forEach(function (id) {
    try { updateShipment(id, { bin_number: '' }); } catch (e) { Logger.log('lot bin clear ' + id + ' (non-fatal): ' + e); }
  });
  if (r.success) _roiCacheBust();
  return r;
}
function handleMarkLotShipped(parsed) { return _itmHandle(markLotShipped, parsed); }
function handleSettleLot(parsed) {
  var r = _itmHandle(settleLot, parsed);
  if (r.success) _roiCacheBust();
  return r;
}

// ── Backfill ───────────────────────────────────────────────────────────
// Shipments melted before lots existed. Nothing on the row says "melted"; the
// sign is the one inventory.gs uses: we paid for it, it has no bin, and no
// Sales row names it. Left out, and counted: anything still inside the 30-day
// hold (can't have been melted), anything listed or planned for eBay / Beached
// Gold / hold (it may be out on consignment), and anything with Items rows.
// Run from the editor, preview first. Idempotent.
function previewBackfillMeltedShipments() { return _lotBackfill(true); }
function backfillMeltedShipments() { return _lotBackfill(false); }

function _lotBackfill(dryRun) {
  var out = _itmLocked(function () {
    var before = getInventoryByBin().summary;
    var shipById = _salesShipById(), now = new Date();
    var sales = _salesStateIndex(getSales(), shipById);
    var all = _itmAll(), byShip = _itmByShipment(all);
    var c = { created: 0, total_cost: 0, no_purchase_date: 0, already_backfilled: 0,
              skipped_in_hold: 0, skipped_listed_or_planned: 0, skipped_has_items: 0, skipped_partly_sold: 0 };
    var rows = [];
    Object.keys(shipById).forEach(function (id) {
      var s = shipById[id];
      if (ITM_PAID_STAGES.indexOf(String(s.stage || '').toLowerCase().trim()) === -1 || _invBinKey(s.bin_number)) return;
      if (byShip[id]) { c[byShip[id].some(function (x) { return x.lot_id === LOT_HISTORICAL; }) ? 'already_backfilled' : 'skipped_has_items']++; return; }
      if (sales[id]) { if (!sales[id].closed) c.skipped_partly_sold++; return; }
      var bought = itmHold(s, now).paid_date, from = bought || _invDate(s.created_at);
      if (from && _invDays(from, now) < INV_HOLD_DAYS) { c.skipped_in_hold++; return; }
      var plan = String(s.plan || '').trim();
      if ((plan && plan !== 'melt') || String(s.listed_on || '').trim()) { c.skipped_listed_or_planned++; return; }
      if (!bought) c.no_purchase_date++;
      var row = _itmFromShipment(s, 'melted');
      row.cost = _itmMoney(s.purchase_price);
      row.proceeds = row.cost;
      row.lot_id = LOT_HISTORICAL;
      row.historical = 'TRUE';
      row.note = 'historical';
      rows.push(row);
      Logger.log('  ' + id + ' · $' + row.cost + ' · ' + _invItem(s.item) + (bought ? '' : ' · no purchase date'));
    });
    c.created = rows.length;
    c.total_cost = _itmMoney(_itmSum(rows, function (r) { return r.cost; }));
    if (dryRun || !rows.length) return c;

    _lotEnsureHistoricalColumn();
    _itmAppend(rows, all);
    var lots = _lotAll();
    var lot = lots.filter(function (l) { return l.lot_id === LOT_HISTORICAL; })[0] ||
      _lotCreate(lots, { lot_id: LOT_HISTORICAL, kind: 'scrap', status: 'settled', note: 'historical' });
    SpreadsheetApp.flush();
    lot.settlement_amount = _itmMoney(_itmSum(_itmAll().filter(function (x) { return x.lot_id === LOT_HISTORICAL; }),
      function (x) { return _itmNum(x.proceeds); }));
    _lotWrite(lot);
    SpreadsheetApp.flush();
    c.inventory_unchanged = JSON.stringify(before) === JSON.stringify(getInventoryByBin().summary);
    return c;
  });
  Logger.log((dryRun ? '[DRY RUN] ' : '') + 'backfillMeltedShipments: ' + JSON.stringify(out));
  if (!dryRun && out.created) pgReconcileItems();
  return out;
}

function _lotEnsureHistoricalColumn() {
  var sheet = _itmSheet(true);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (headers.indexOf('historical') !== -1) return;
  sheet.getRange(1, headers.length + 1).setValue('historical').setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
}
