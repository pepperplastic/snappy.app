// ═══════════════════════════════════════════════════════════════════════
//  inventory.gs — what is physically on the shelf, by bin (Sep 28 2026)
//
//  getInventoryByBin: read-only. Everything we're holding that hasn't been
//  sold — any stage, because a bin means the box is here whether it's still
//  being inspected, out for an offer, waiting on a return, or bought and
//  sitting out its 30-day hold.
//
//  A BIN IS THE TEST. A shipment with no bin is not inventory, bought or not:
//  a blank bin on something we own means it was cleared to the refiner.
//
//  SOLD = CLOSED (Dec 14): a Sales row naming the shipment with
//  closes_shipment TRUE (rows from before partial sales count as closing).
//  A shipment with only partial sales stays, at its remaining cost and
//  remaining appraised, with partial_sales = its count of sale rows. A refiner
//  lot with no ids named can't release anything, so its items stay listed
//  until they're linked.
//
//  ROWS ARE ITEMS (Dec 26): each shipment is laid out as its Items rows
//  (items.gs, itmShipmentView), which always add up to the shipment's own paid
//  and appraised; no Items rows = one row, as before. summary still counts
//  shipments, so ROI's inventory figures don't move.
//
//  The FL 538 hold runs from the purchase date (purchased_at, stamped when a
//  shipment reaches pending_payment — see the stampMap in updateShipment).
// ═══════════════════════════════════════════════════════════════════════

var INV_PURCHASED_STAGES = ['pending_payment', 'pending_leadsonline', 'complete'];
// The physical shelf: bins 1..N always render, empty ones included, so a bin
// that should be empty can be seen to be empty. Script Property
// INVENTORY_BIN_COUNT overrides it without a deploy.
var INV_BIN_COUNT = 67;
var INV_HOLD_DAYS = 30;
var INV_ITEM_CHARS = 60;

// The bin column is read off the live header row, never assumed: the schema
// calls it bin_number today, and a rename shouldn't silently empty this tab.
function _invBinColumn(headers) {
  var preferred = ['bin_number', 'bin', 'bin_id', 'bin_no'];
  for (var i = 0; i < preferred.length; i++) {
    if (headers.indexOf(preferred[i]) !== -1) return preferred[i];
  }
  for (var h = 0; h < headers.length; h++) {
    if (/(^|_)bins?(_|$)/i.test(String(headers[h] || ''))) return headers[h];
  }
  return '';
}

function _invBinCount() {
  try {
    var v = parseInt(PropertiesService.getScriptProperties().getProperty('INVENTORY_BIN_COUNT'), 10);
    if (!isNaN(v) && v > 0 && v <= 500) return v;
  } catch (e) {}
  return INV_BIN_COUNT;
}
// "1", "01" and "Bin 1" are the same shelf. Anything non-numeric keeps its own
// label, uppercased, so A1 and a1 don't split into two bins either.
function _invBinKey(raw) {
  var t = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!t) return '';
  var m = t.match(/^(?:bin\s*)?(\d+)$/i);
  if (m) return String(parseInt(m[1], 10));
  return t.toUpperCase();
}

function _invDate(v) {
  if (v === null || v === undefined || v === '') return null;
  var d = (v instanceof Date) ? v : new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
function _invIso(d) { return d ? d.toISOString() : ''; }
function _invDays(from, to) {
  if (!from) return null;
  return Math.floor(((to || new Date()).getTime() - from.getTime()) / 86400000);
}
// Everything after the first " — " is the AI's description, not the item name.
function _invItem(v) {
  var t = String(v || '').replace(/\s+/g, ' ').trim().split(/\s+[—–]\s+/)[0].trim();
  if (t.length <= INV_ITEM_CHARS) return t;
  var cut = t.slice(0, INV_ITEM_CHARS), sp = cut.lastIndexOf(' ');
  return (sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,;:.\-–—'"]+$/, '') + '…';
}
// "A1" before "A10" before "B2"; a plain number before a letter.
function _invBinSort(a, b) {
  var ra = String(a).match(/^(\D*)(\d*)/), rb = String(b).match(/^(\D*)(\d*)/);
  var pa = (ra[1] || '').toUpperCase(), pb = (rb[1] || '').toUpperCase();
  if (pa !== pb) return pa < pb ? -1 : 1;
  var na = ra[2] === '' ? null : parseInt(ra[2], 10), nb = rb[2] === '' ? null : parseInt(rb[2], 10);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  return String(a).localeCompare(String(b));
}

// What itmShipmentView divides up: the shipment's paid and appraised less its
// ordinary partial sales. Melt and item write-off rows are NOT taken off here,
// because those items themselves come off in the view; doing both would count
// them twice.
function _invShelfTotals(s, ss8, now) {
  var purchased = itmHold(s, now).purchased;
  var fullPaid = purchased ? (parseFloat(s.purchase_price) || 0) : 0;
  var partial = !!(ss8 && ss8.sales.length);
  var paid = partial && purchased ? ss8.shelf_cost : fullPaid;
  return {
    purchased: purchased, paid: paid,
    appraised: partial ? ss8.shelf_appraised : (parseFloat(s.appraised_value) || 0),
    has_appraised: String(s.appraised_value === undefined || s.appraised_value === null ? '' : s.appraised_value).trim() !== '',
    ratio: (partial && fullPaid > 0) ? paid / fullPaid : 1,
  };
}

// `exclude` (customer_id → true) leaves those customers' shipments out; ROI's
// inventory value uses it. The Inventory tab itself never does.
function getInventoryByBin(exclude) {
  var ss = SpreadsheetApp.openById(SHEET_ID);

  var shipSheet = ss.getSheetByName(TAB.SHIPMENTS);
  var shipRows = sheetToObjects(shipSheet);

  // ── Dec 14: closed, not merely sold. A shipment leaves inventory when a
  //    Sales row closes it out (shipmentSaleState / _salesStateIndex in
  //    Code.gs); one with partial sales stays, at its remaining cost/appraised.
  var saleState = {};
  try {
    var salesSheet = ss.getSheetByName(TAB.SALES);
    if (salesSheet) {
      var shipById = {};
      shipRows.forEach(function (s) { if (s.shipment_id) shipById[s.shipment_id] = s; });
      saleState = _salesStateIndex(sheetToObjects(salesSheet), shipById);
    }
  } catch (e) { Logger.log('getInventoryByBin: sales read failed — ' + e); }

  var custName = {};
  getCustomers().forEach(function (c) {
    if (c.customer_id) custName[c.customer_id] = String(c.name || '').trim() || String(c.email || '');
  });

  var headers = shipSheet.getRange(1, 1, 1, shipSheet.getLastColumn()).getValues()[0];
  var binCol = _invBinColumn(headers);
  if (!binCol) return { success: false, error: 'no bin column found on the Shipments sheet' };

  var now = new Date();
  var itemsByShip = _itmByShipment(_itmAll());
  var bins = {};
  var summary = { owned_count: 0, owned_paid: 0, owned_appraised: 0,
                  unpurchased_count: 0, unpurchased_appraised: 0, ready: 0, hold: 0,
                  // Manual items (Inventory Items tab) are kept apart from the
                  // shipment totals above so nothing shipment-based moves.
                  manual_count: 0, manual_cost: 0, manual_appraised: 0 };

  shipRows.forEach(function (s) {
    var id = String(s.shipment_id || '');
    var ss8 = saleState[id];
    if (!id || (ss8 && ss8.closed)) return;
    if (exclude && exclude[String(s.customer_id || '')]) return;
    var partialSales = ss8 ? ss8.sales.length : 0;
    var stage = String(s.stage || '').toLowerCase().trim();
    var hold = itmHold(s, now);
    var purchased = hold.purchased;
    var bin = _invBinKey(s[binCol]);
    // A bin means it's on the shelf, whatever the stage; no bin means it isn't
    // here any more.
    if (!bin) return;
    var key = bin;

    var arrived = _invDate(s.received_at);
    var paidDate = hold.paid_date, holdClears = hold.clears;
    var ready = hold.ready;
    var holdDaysLeft = (purchased && holdClears) ? Math.max(0, Math.ceil((holdClears.getTime() - now.getTime()) / 86400000)) : null;

    // Partly sold: what's left of it, not the whole shipment.
    var view = itmShipmentView(s, itemsByShip[id] || [], _invShelfTotals(s, ss8, now));
    if (!view.length) return;   // every item went back or moved on
    var paid = _itmSum(view, function (x) { return x.cost; });
    var appraised = _itmSum(view, function (x) { return x.est_value; });

    view.forEach(function (it) { (bins[key] = bins[key] || []).push({
      bin: key,
      shipment_id: id,
      item_id: it.item_id,
      items_in_shipment: view.length,
      channel: it.channel,
      status: !purchased ? 'inspected' : ready ? 'ready' : 'on_hold',
      metal: it.metal, karat: it.karat, weight_g: it.weight_g,
      cost_adjusted: it.adjusted,   // recorded item costs didn't add up to paid; shown scaled to fit
      customer: custName[s.customer_id] || String(s.customer_id || ''),
      item: _invItem(it.description),
      stage: stage,
      arrived_at: _invIso(arrived),
      days_since_arrival: _invDays(arrived, now),
      purchased: purchased,
      paid: it.cost,
      appraised: it.est_value,
      paid_at: _invIso(paidDate),
      hold_clears_on: _invIso(holdClears),
      hold_days_left: holdDaysLeft,
      ready: ready,
      listed_on: String(s.listed_on || '').trim(),
      listed_price: parseFloat(s.listed_price) || 0,
      listed_at: _invIso(_invDate(s.listed_at)),
      listed_url: String(s.listed_url || '').trim(),
      plan: String(s.plan || '').trim(),
      partial_sales: partialSales,   // Dec 14: count of sale rows on an open shipment (0 = none)
    }); });

    if (purchased) {
      summary.owned_count++; summary.owned_paid += paid; summary.owned_appraised += appraised;
      if (ready) summary.ready++; else summary.hold++;
    } else {
      summary.unpurchased_count++; summary.unpurchased_appraised += appraised;
    }
  });

  // ── Manual items: owned outright, no 538 hold, so always READY ──
  try {
    getInventoryItems().forEach(function (m) {
      var bin = _invBinKey(m.bin);
      if (!bin) return;
      var acquired = _invDate(m.acquired_date) || _invDate(m.created_at);
      var cost = parseFloat(m.cost) || 0;
      var appraised = parseFloat(m.appraised) || 0;
      var id = String(m.id).trim();
      (bins[bin] = bins[bin] || []).push({
        kind: 'manual',
        bin: bin,
        shipment_id: id,
        item_id: id,
        channel: m.channel || 'unsorted',
        status: 'ready',
        customer: '',
        item: _invItem(m.description),
        description: String(m.description || ''),
        note: String(m.note || ''),
        cost: cost,
        acquired_date: _invDay(m.acquired_date),
        stage: '',
        arrived_at: _invIso(acquired),
        days_since_arrival: _invDays(acquired, now),
        purchased: true,
        paid: cost,
        appraised: appraised,
        paid_at: _invIso(acquired),
        hold_clears_on: '',
        hold_days_left: null,
        ready: true,
        listed_on: '', listed_price: 0, listed_at: '', listed_url: '',
        plan: '',
      });
      summary.manual_count++; summary.manual_cost += cost; summary.manual_appraised += appraised;
    });
  } catch (e) { Logger.log('getInventoryByBin: manual items read failed — ' + e); }

  var keys = Object.keys(bins).sort(_invBinSort);
  var out = keys.map(function (k) {
    var items = bins[k].sort(function (a, b) {
      if (!a.arrived_at) return 1;
      if (!b.arrived_at) return -1;
      return a.arrived_at < b.arrived_at ? -1 : a.arrived_at > b.arrived_at ? 1 : 0;
    });
    return { bin: k, items: items };
  });

  ['owned_paid', 'owned_appraised', 'unpurchased_appraised', 'manual_cost', 'manual_appraised'].forEach(function (k) {
    summary[k] = Math.round(summary[k] * 100) / 100;
  });

  // Every shelf, not just the occupied ones — the frontend renders the empties
  // too, and any bin found in the data outside 1..N is appended.
  var count = _invBinCount();
  var universe = [];
  for (var n = 1; n <= count; n++) universe.push(String(n));
  keys.forEach(function (k) { if (universe.indexOf(k) === -1) universe.push(k); });

  return {
    success: true, generated_at: now.toISOString(), hold_days: INV_HOLD_DAYS,
    bin_column: binCol, bin_count: count, all_bins: universe,
    bins: out, summary: summary,
    write_off: true,   // this version has writeOffItem
    channel_edit: true,   // ...and updateItem takes a shipment nobody has split
  };
}

function handleGetInventoryByBin(parsed) {
  try { return getInventoryByBin(); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}

// ── Editor check ──
function testInventoryByBin() {
  var r = getInventoryByBin();
  if (!r.success) { Logger.log('FAILED: ' + r.error); return; }
  Logger.log('═══ INVENTORY BY BIN (bin column: ' + r.bin_column + ') ═══');
  r.bins.forEach(function (b) {
    var owned = b.items.filter(function (x) { return x.purchased; }).length;
    Logger.log('─ bin ' + b.bin + ' · ' + b.items.length + ' item(s) · ' + owned + ' owned');
    b.items.forEach(function (x) {
      Logger.log('   ' + x.shipment_id + ' · ' + x.customer + ' · ' + x.item + ' · ' + x.stage +
        (x.purchased ? (' · paid $' + x.paid + (x.ready ? ' · READY' : ' · hold ' + x.hold_days_left + 'd')) : '') +
        ' · ' + (x.days_since_arrival === null ? 'no arrival date' : x.days_since_arrival + 'd since arrival'));
    });
  });
  var s = r.summary;
  Logger.log('');
  Logger.log('  owned: ' + s.owned_count + ' · paid $' + s.owned_paid + ' · appraised $' + s.owned_appraised);
  Logger.log('  not yet purchased: ' + s.unpurchased_count + ' · appraised $' + s.unpurchased_appraised);
  Logger.log('  ' + s.ready + ' ready · ' + s.hold + ' on hold');
}


// ═══════════════════════════════════════════════════════════════════════
//  LISTING — where an item is up for sale, at what price, since when.
//  Lives on the shipment row so the Inventory tab needs no second read; the
//  write goes through updateShipment, which maps by header name and mirrors to
//  Postgres. None of these four are in ACTIVITY_FIELDS, so listing something
//  doesn't reorder the Fulfill queue.
// ═══════════════════════════════════════════════════════════════════════
var INV_LISTING_COLS = ['listed_on', 'listed_price', 'listed_at', 'listed_url'];

// Same idempotent header add ensureAllColumns() does, narrowed to these four so
// the action works on a sheet that predates them without a separate migration.
function _invEnsureListingColumns() {
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.SHIPMENTS);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var added = [];
  INV_LISTING_COLS.forEach(function (col) {
    if (headers.indexOf(col) >= 0) return;
    var next = sheet.getLastColumn() + 1;
    sheet.getRange(1, next).setValue(col).setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
    headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    added.push(col);
  });
  if (added.length) Logger.log('setListing: added column(s) ' + added.join(', ') + ' to ' + TAB.SHIPMENTS);
  return added;
}

function setListing(parsed) {
  parsed = parsed || {};
  var id = String(parsed.shipment_id || '').trim();
  if (!id) return { success: false, error: 'shipment_id required' };
  _invEnsureListingColumns();

  var where = String(parsed.listed_on || '').trim();
  var updates;
  if (!where) {
    // Unlisting clears all four — a stale price or URL on an unlisted item is
    // worse than none.
    updates = { listed_on: '', listed_price: '', listed_at: '', listed_url: '' };
  } else {
    var price = parseFloat(parsed.listed_price);
    updates = {
      listed_on: where.slice(0, 40),
      listed_price: isNaN(price) ? '' : String(Math.round(price * 100) / 100),
      listed_at: new Date().toISOString(),
      listed_url: String(parsed.listed_url || '').trim().slice(0, 500),
    };
  }
  var ok = updateShipment(id, updates);
  if (ok === false) return { success: false, error: 'shipment ' + id + ' not found' };
  Logger.log('setListing ' + id + ' → ' + (where ? (where + ' $' + updates.listed_price) : 'unlisted'));
  return { success: true, shipment_id: id, listed: !!where, listing: updates };
}

function handleSetListing(parsed) {
  try { return setListing(parsed); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}


// ═══════════════════════════════════════════════════════════════════════
//  PLAN — what we intend to do with an item: list it on eBay, melt it, send
//  it to Beached Gold, or hold it. One `plan` column on the shipment row,
//  written through updateShipment exactly like the listing fields.
//  Dec 30: the CRM sets each item's channel instead (updateItem) and no longer
//  calls setInventoryPlan. It stays only so an old open tab keeps working; plans
//  already on file still give never-split shipments their channel.
// ═══════════════════════════════════════════════════════════════════════
var INV_PLANS = ['', 'ebay', 'melt', 'beached', 'hold'];

function _invEnsurePlanColumn() {
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB.SHIPMENTS);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (headers.indexOf('plan') >= 0) return false;
  var next = sheet.getLastColumn() + 1;
  sheet.getRange(1, next).setValue('plan').setFontWeight('bold').setBackground('#1A1816').setFontColor('#C8953C');
  Logger.log('setInventoryPlan: added column plan to ' + TAB.SHIPMENTS);
  return true;
}

function setInventoryPlan(parsed) {
  parsed = parsed || {};
  var id = String(parsed.shipment_id || '').trim();
  if (!id) return { success: false, error: 'shipment_id required' };
  var plan = String(parsed.plan || '').trim().toLowerCase();
  if (INV_PLANS.indexOf(plan) === -1) return { success: false, error: 'unknown plan: ' + plan };
  _invEnsurePlanColumn();

  var ok = updateShipment(id, { plan: plan });
  if (ok === false) return { success: false, error: 'shipment ' + id + ' not found' };
  // Shortcut: the plan sets the channel on all of the shipment's items.
  try { itemsSetPlanChannel(id, plan); } catch (e) { Logger.log('items channel (non-fatal): ' + e); }
  Logger.log('setInventoryPlan ' + id + ' → ' + (plan || 'none'));
  return { success: true, shipment_id: id, plan: plan };
}

function handleSetInventoryPlan(parsed) {
  try { return setInventoryPlan(parsed); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}


// ═══════════════════════════════════════════════════════════════════════
//  MANUAL ITEMS — stock that didn't arrive as a shipment (bought over the
//  counter, kept from a lot, etc). Dec 26: these live on the Items tab with a
//  blank shipment_id, keeping their INV- ids; the old "Inventory Items" tab is
//  read only for rows not converted yet (_itmConvertManual). getInventoryByBin
//  merges them in as owned and READY (no 538 hold applies), kind "manual". They are never shipments, so they never reach
//  registrations / fulfilled / arrived / purchased or the ROI Paid card; the
//  only place they count is inventory value. Same bin rule as shipments:
//  blank the bin and the item is off the shelf.
// ═══════════════════════════════════════════════════════════════════════
var INV_ITEMS_TAB = 'Inventory Items';
var INV_ITEMS_EDITABLE = ['description', 'cost', 'appraised', 'bin', 'acquired_date', 'note', 'channel'];

// Sheets turns "2026-11-10" into a Date; hand it back as the same plain day.
function _invDay(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v).trim().slice(0, 10);
}

// Rows of the old "Inventory Items" tab.
function _invLegacyItems() {
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheetByName(INV_ITEMS_TAB);
  if (!sheet) return [];
  return sheetToObjects(sheet).filter(function (r) { return String(r.id || '').trim(); });
}

// Manual stock on hand, in the shape this tab has always used.
function getInventoryItems() {
  var have = {}, out = [];
  _itmAll().forEach(function (x) {
    if (String(x.shipment_id || '').trim()) return;
    have[x.item_id] = true;
    if (ITM_LIVE.indexOf(x.status) === -1) return;
    out.push({ id: x.item_id, description: x.description, cost: x.cost, appraised: x.est_value, bin: x.bin,
               acquired_date: _invDate(x.created_at) || '', note: x.note, created_at: x.created_at, channel: x.channel });
  });
  return out.concat(_invLegacyItems().filter(function (r) { return !have[String(r.id).trim()]; }));
}

// The form's fields → Items columns. The acquired date is the item's created_at.
function _invToItem(data) {
  var out = {};
  INV_ITEMS_EDITABLE.forEach(function (k) {
    if (data[k] === undefined) return;
    if (k === 'acquired_date') {
      var day = _invDay(data[k]);
      if (day) out.created_at = day + 'T12:00:00.000Z';
    } else if (k === 'appraised') out.est_value = _itmClean('est_value', data[k]);
    else if (k === 'bin') out.bin = String(data[k] === null ? '' : data[k]).trim().slice(0, 20);
    else out[k] = _itmClean(k, data[k]);
  });
  return out;
}

function addInventoryItem(data) {
  data = data || {};
  if (!String(data.description || '').trim()) return { success: false, error: 'description required' };
  return _itmLocked(function () {
    var converted = _itmConvertManual();
    var all = _itmAll(), max = 0;
    all.forEach(function (x) { var m = String(x.item_id).match(/^INV-(\d+)$/); if (m) max = Math.max(max, parseInt(m[1], 10)); });
    var row = _invToItem(data);
    row.item_id = 'INV-' + String(max + 1).padStart(3, '0');
    row.shipment_id = '';
    row.status = 'ready';
    _itmAppend([row], all);
    _itmMirror(converted.concat([row]));
    Logger.log('addInventoryItem ' + row.item_id + ' · bin ' + row.bin);
    return { success: true, id: row.item_id };
  });
}

function updateInventoryItem(id, updates) {
  id = String(id || '').trim();
  if (!id) return { success: false, error: 'id required' };
  return _itmLocked(function () {
    var converted = _itmConvertManual();
    if (converted.length) SpreadsheetApp.flush();
    var x = _itmFind(id);
    if (!x || String(x.shipment_id || '').trim()) return { success: false, error: 'item ' + id + ' not found' };
    var patch = _invToItem(updates || {});
    if (patch.description === '') delete patch.description;
    _itmPatch(x, patch);
    _itmMirror(converted.filter(function (c) { return c.item_id !== id; }).concat([x]));
    Logger.log('updateInventoryItem ' + id + ' → ' + Object.keys(patch).join(', '));
    return { success: true, id: id, updated: Object.keys(patch) };
  });
}

function handleAddInventoryItem(parsed) {
  try { return addInventoryItem(parsed.data); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}
function handleUpdateInventoryItem(parsed) {
  try { return updateInventoryItem(parsed.id, parsed.updates); }
  catch (e) { return { success: false, error: String(e && e.message || e) }; }
}
