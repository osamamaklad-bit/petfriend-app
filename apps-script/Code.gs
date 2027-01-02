/**
 * Pet Friend: ONE Apps Script server for all three tabs of the app.
 *
 *   POS        search, sale, today                       body {action, pin, ...}       -> {ok, data} / {ok:false, error}
 *   Orders     listOrders, getOrder, fulfill,            body {action, key, ...}       -> {ok, ...}  / {ok:false, error}
 *              getReturnable, processReturn,
 *              listPOs, getPO, receivePO (receiving supplier purchase orders),
 *              setItemMeta (edit an item's bin locations / expiry dates),
 *              listPickLists, getPickList, createPickList (pick lists of the orders ready to pick),
 *              dailySummary (today's numbers for the Today tab)
 *   Permissions  myAccess, permsInit, permsSave, sharedPasses   body {action, tpin, ...}  (what each employee may open)
 *   Tasks      tasksInit, taskSave, taskDone, staffSave, repeatSave ... body {action, tpin, ...}  (staff tasks + Telegram)
 *   Shipments  saveShipment, saveOther, getShipment,     body {fn, args: [pin, ...]}   -> {result}   / {error}
 *              checkPin
 *
 * Each part keeps its own login (POS_PIN, APP_KEY, APP_PIN) and answers in the same format as
 * before, so the app only needs this script's URL.
 *
 * Script Properties (Project Settings > Script properties). Values are never in this file.
 *   Shared
 *     SHOPIFY_STORE          xxx.myshopify.com (or just xxx, or the full https:// link)
 *     SHOPIFY_CLIENT_ID      Orders' Shopify app (Dev Dashboard): client ID   } used for Orders, Returns and
 *     SHOPIFY_CLIENT_SECRET  Orders' Shopify app: client secret               } Shipments' item lists
 *     SHOPIFY_TOKEN          (optional) permanent shpat_ token, used only if the two above are not set
 *   POS
 *     POS_PIN                the POS PIN
 *     SHOP                   store handle, e.g. petfriendstores (without .myshopify.com)
 *     CLIENT_ID, CLIENT_SECRET   the POS Shopify app (can be the same app as Orders)
 *   Orders
 *     APP_KEY                the Orders app key
 *     SHOPIFY_LOCATION_ID    (optional) where returns are restocked if the original location is unknown
 *     BIN_VARIANT_METAFIELD  (optional) variant bin-location metafield shown in Receive, default custom.bin_location
 *     BIN_PRODUCT_METAFIELD  (optional) product bin-location metafield shown in Receive, default custom.bin_location
 *     EXPIRY_METAFIELD       (optional) product expiry-date metafield, default custom.expiry_date
 *     LABELS_FOLDER_ID       (made automatically) the Drive folder for label PDFs
 *     MANAGER_PIN            the manager's Tasks pass (each employee's own pass is set in the app)
 *     SHARED_PASSES          (set from the app: Settings > Employee permissions) 'off' = POS_PIN, APP_KEY and APP_PIN no longer open anything
 *     TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (optional) Telegram group notifications; TELEGRAM_OFF to silence kinds
 *     EXPIRY_PREV_METAFIELD  (optional) expiry date of the previous batch, default custom.expiry_date_of_previous_batch
 *     EXPIRY_ALERT_DAYS      (optional) the weekly Telegram expiry alert lists stock expiring within this many days, default 30
 *   Shipments
 *     APP_PIN                the Shipments PIN
 *     SHEET_ID               the Google Sheet's ID (only if this script is NOT opened from that sheet)
 *     PHOTO_FOLDER_ID        (optional; created on first photo)
 *     BOSTA_API_KEY, BOSTA_AUTH_HEADER_NAME, BOSTA_DELIVERY_URL (optional), BOSTA_FEES_URL (optional)
 *     BOSTA_TRACK_URL        (optional) tracking page put on fulfillments, with {tn} for the number
 *     FLAG_REGEX             (optional, default "bulky")
 *
 * Shopify scopes for the Orders app: read_orders, write_orders (marks fulfilled orders as paid), read_products,
 *   read_merchant_managed_fulfillment_orders, write_merchant_managed_fulfillment_orders,
 *   read_returns, write_returns (and read_locations for restocking),
 *   and for receiving from suppliers: read_inventory_purchase_orders, read_inventory_transfers,
 *   read_inventory, write_inventory (extra units beyond the PO), write_inventory_shipments_received_items, write_inventory_shipments,
 *   and write_products to edit bin locations / expiry dates.
 *
 * Deploy: Deploy > Manage deployments (or New deployment) > Web app, Execute as: Me, Who has access: Anyone.
 * Run installTrigger() once for the hourly Bosta sync. Run testAll() to check the setup.
 */

const P = PropertiesService.getScriptProperties();

/* =====================================================================================
 * Entry points
 * ===================================================================================== */

// Shown when the web-app URL is opened in a browser: tells which version of this file is deployed.
const SERVER_VERSION = '2027-01-02.1';

function doGet() {
  return json_({ ok: true, service: 'petfriend', version: SERVER_VERSION, parts: ['pos', 'orders', 'shipments'] });
}

function doPost(e) {
  let q;
  try { q = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Bad request' }); }
  if (q && q.action === 'mailOrders') return json_(mailOrders_(q));              // the e-mail reader (mail-reader/Code.gs)
  if (q && q.fn) return json_(shipmentsApi_(q));                                // Shipments: {fn, args}
  if (q && Object.prototype.hasOwnProperty.call(POS_ACTIONS, q.action)) return json_(posApi_(q));
  if (q && Object.prototype.hasOwnProperty.call(ORDER_ACTIONS, q.action)) return json_(ordersApi_(q));
  if (q && Object.prototype.hasOwnProperty.call(TASK_ACTIONS, q.action)) return json_(tasksApi_(q));
  return json_({ ok: false, error: 'Unknown action' });
}

function json_(obj) {
  // every reply says which server version answered: the app warns when it is older than the app needs
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) obj.sv = SERVER_VERSION;
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* =====================================================================================
 * Shopify (Orders, Returns, Shipments)
 * ===================================================================================== */

const SHOPIFY_API = '2026-10';   // keep on a supported Admin API version (2025-01 was retired)

// SHOPIFY_STORE may be written as "petfriendstores", "petfriendstores.myshopify.com" or a full https:// link
function storeHost_() {
  const raw = String(P.getProperty('SHOPIFY_STORE') || '').trim()
    .replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/\.myshopify\.com$/i, '');
  if (!raw) throw new Error('Set SHOPIFY_STORE in Script Properties');
  return raw + '.myshopify.com';
}

// Admin API token. Client credentials (tokens last 24h, cached); a fixed SHOPIFY_TOKEN only if no client ID is set.
function getToken_() {
  const id = P.getProperty('SHOPIFY_CLIENT_ID'), secret = P.getProperty('SHOPIFY_CLIENT_SECRET');
  if (!id || !secret) {
    const fixed = P.getProperty('SHOPIFY_TOKEN');
    if (fixed) return fixed;
    throw new Error('Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in Script Properties');
  }
  // the saved token belongs to this Client ID + secret: a changed secret never reuses a token made from the old one
  const cache = CacheService.getScriptCache(), key = tokKey_('orders');
  const cached = cache.get(key);
  if (cached) return cached;
  const res = UrlFetchApp.fetch('https://' + storeHost_() + '/admin/oauth/access_token', {
    method: 'post',
    payload: { grant_type: 'client_credentials', client_id: id, client_secret: secret },
    muteHttpExceptions: true
  });
  const j = JSON.parse(res.getContentText());
  if (!j.access_token) throw new Error('Token request failed: ' + res.getContentText());
  cache.put(key, j.access_token, 20 * 60 * 60); // 20h, token lives 24h
  return j.access_token;
}

function shopify_(query, variables) { return shopifyAt_(SHOPIFY_API, query, variables); }

function shopifyAt_(version, query, variables, retried) {
  let res, j;
  for (let tries = 0; ; tries++) {
    res = UrlFetchApp.fetch('https://' + storeHost_() + '/admin/api/' + version + '/graphql.json', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Shopify-Access-Token': getToken_() },
      payload: JSON.stringify({ query: query, variables: variables || {} }),
      muteHttpExceptions: true
    });
    j = JSON.parse(res.getContentText());
    // Too many requests at once (e.g. the expiry report reading every product): wait and try again
    const throttled = res.getResponseCode() === 429 || /THROTTLED/.test(JSON.stringify(j.errors || ''));
    if (!throttled || tries >= 4) break;
    Utilities.sleep(2000 * (tries + 1));
  }
  // A cached token keeps the permissions it was issued with: after adding scopes to the Shopify app,
  // "Access denied" means it is out of date, so get a fresh one and try once more.
  if (!retried && (res.getResponseCode() === 401 || /access denied/i.test(JSON.stringify(j.errors || '')))) {
    CacheService.getScriptCache().remove(tokKey_('orders'));
    return shopifyAt_(version, query, variables, true);
  }
  if (j.errors) throw new Error('Shopify: ' + (Array.isArray(j.errors) ? j.errors.map(function (x) { return x.message; }).join('; ') : JSON.stringify(j.errors)));
  return j.data;
}

function userErrors_(errs) {
  if (errs && errs.length) throw new Error(errs.map(function (x) { return x.message; }).join('; '));
}

/* =====================================================================================
 * POS
 * ===================================================================================== */

const POS_ACTIONS = { search: posSearch_, sale: posSale_, today: posToday_, returnFind: posReturnFind_, returnMake: posReturnMake_, prices: posPrices_ };
const POS_API = '2026-10';
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100; // Shopify accepts at most 2 decimals

function posApi_(r) {
  try {
    const who = sectionWho_('POS', 'POS_PIN', r.pin);
    if (!who) throw new Error('Wrong PIN');
    needPerm_(who, 'pos');
    if (/^return/.test(r.action)) needPerm_(who, 'returns');   // an employee's own pass needs both
    if (r.action === 'sale') { const d = posSaleOnce_(r); posPricesStale_(); return { ok: true, data: d }; }
    return { ok: true, data: POS_ACTIONS[r.action](r) };
  } catch (err) {
    if (!err.user) logError_('POS', r.action, err);
    return { ok: false, error: String(err.message || err) };
  }
}

// POS Shopify app token (client credentials grant, token lasts 24h), cached
// The POS store: SHOP may be written as "petfriendstores", "petfriendstores.myshopify.com" or a full https:// link
// (like SHOPIFY_STORE). Before, only the short name worked: anything else made a wrong address and Shopify answered
// with a web page ("Unexpected token '<' ... is not valid JSON").
function posHost_() {
  const raw = String(P.getProperty('SHOP') || P.getProperty('SHOPIFY_STORE') || '').trim()
    .replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/\.myshopify\.com$/i, '');
  if (!raw) throw new Error('Set SHOP in Script Properties (the store name, e.g. petfriendstores)');
  return raw + '.myshopify.com';
}
/** Shopify's answer as JSON, or a clear error when it is a web page (wrong store name, app not installed, outage). */
function posJson_(res, what) {
  const t = res.getContentText();
  try { return JSON.parse(t); } catch (e) {
    throw new Error('Shopify (POS ' + what + ') answered HTTP ' + res.getResponseCode() + ' with a web page, not data. ' +
      'Check SHOP (' + posHost_() + '), CLIENT_ID and CLIENT_SECRET in Script Properties, and that the POS app is installed in Shopify.');
  }
}
// When the POS app's own login is refused (wrong / regenerated CLIENT_ID / CLIENT_SECRET, app removed), the POS uses
// the Orders app's login for the same store instead of stopping. Remembered for an hour, then the POS login is tried again.
function posToken_(force) {
  const cache = CacheService.getScriptCache();
  const own = cache.get(tokKey_('pos'));
  if (!force && own) return own;
  // the Orders app login is used only while the POS secret is still the one that was refused
  if (!force && cache.get('pos_use_orders_app') === tokKey_('pos')) return getToken_();
  try { return posOwnToken_(cache); } catch (e) {
    const sameStore = (function () { try { return storeHost_().toLowerCase() === posHost_().toLowerCase(); } catch (x) { return false; } })();
    if (!sameStore || !(P.getProperty('SHOPIFY_CLIENT_ID') || P.getProperty('SHOPIFY_TOKEN'))) throw e;
    console.warn('POS login refused, using the Orders app login: ' + e.message);
    try { watchSecrets_(); } catch (x) {}
    if (!cache.get('pos_fallback_noted')) { cache.put('pos_fallback_noted', '1', 6 * 3600); logError_('POS', 'login', new Error('POS app login refused, the POS uses the Orders app login for now. ' + e.message)); }
    cache.put('pos_use_orders_app', tokKey_('pos'), 3600);
    if (force) cache.remove(tokKey_('orders'));
    return getToken_();
  }
}
function posOwnToken_(cache) {
  const res = UrlFetchApp.fetch('https://' + posHost_() + '/admin/oauth/access_token', {
    method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'client_credentials', client_id: P.getProperty('CLIENT_ID'), client_secret: P.getProperty('CLIENT_SECRET') }
  });
  const j = posJson_(res, 'login');
  if (!j.access_token) throw new Error('POS login to Shopify failed (HTTP ' + res.getResponseCode() + '): ' + String(j.error_description || j.error || j.errors || '').slice(0, 200));
  cache.put(tokKey_('pos'), j.access_token, 21000); // ~5.8h, safely under the 24h expiry
  return j.access_token;
}

function posGql_(query, variables, retried) {
  const res = UrlFetchApp.fetch('https://' + posHost_() + '/admin/api/' + POS_API + '/graphql.json', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Shopify-Access-Token': posToken_(retried) },
    payload: JSON.stringify({ query, variables })
  });
  // an old or revoked token: get a fresh one once (Shopify can answer 401 / 403, sometimes with a web page)
  if ((res.getResponseCode() === 401 || res.getResponseCode() === 403) && !retried) return posGql_(query, variables, true);
  const j = posJson_(res, 'request');
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}

function posChk_(errs, step) { if (errs && errs.length) throw new Error('[v2 ' + step + '] ' + errs.map(x => x.message).join('; ')); }

function posSearch_(r) {
  const q = String(r.q).trim();
  // numbers: every form the code may be stored in, like Check (owner, 2026-12-14: an EAN-13 label "0787269030978" read
  // by the camera as UPC-A "787269030978" found nothing in the POS but was found in Check)
  const query = /^\d+$/.test(q) ? codeForms_(q).map(c => `barcode:"${c}" OR sku:"${c}"`).join(' OR ') : q;
  return posGql_(`query($q:String!){productVariants(first:8,query:$q){nodes{id displayName sku barcode price inventoryQuantity}}}`, { q: query }).productVariants.nodes;
}

// A repeated "Complete cash sale" (e.g. the answer was lost on a weak connection) returns the sale
// already made for that saleId instead of creating a second order.
function posSaleOnce_(r) {
  const id = String(r.saleId || '');
  if (!/^[\w-]{8,80}$/.test(id)) return posSale_(r);          // older app without saleId
  const cache = CacheService.getScriptCache(), key = 'pos_sale_' + id;
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const done = cache.get(key);
    if (done) return JSON.parse(done);
    const res = posSale_(r, id);
    cache.put(key, JSON.stringify(res), 6 * 60 * 60);
    return res;
  } finally { lock.releaseLock(); }
}

/* The draft order of each of the last sales, saved before it is completed: a sale that stopped half way and is sent
 * again (same saleId) goes on with the SAME draft, and Shopify never completes a draft twice, so never a second order. */
const POS_ORDER = 'order{id name totalPriceSet{shopMoney{amount}} fulfillmentOrders(first:5){nodes{id status}}}';
function posDrafts_() { try { return JSON.parse(P.getProperty('POS_DRAFTS') || '[]') || []; } catch (e) { return []; } }
function posSale_(r, saleId) {
  const was = saleId && posDrafts_().filter(function (x) { return x[0] === saleId; })[0];
  const d = was && posGql_(`query PosDraftWas($id:ID!){draftOrder(id:$id){id ${POS_ORDER}}}`, { id: was[1] }).draftOrder;
  let o = d && d.order;
  if (!o) {
    const id = d ? d.id : posDraft_(r);
    if (!d && saleId) P.setProperty('POS_DRAFTS', JSON.stringify(posDrafts_().filter(function (x) { return x[0] !== saleId; }).concat([[saleId, id]]).slice(-20)));
    const c = posGql_(`mutation($id:ID!){draftOrderComplete(id:$id,paymentPending:false){draftOrder{${POS_ORDER}} userErrors{message}}}`, { id: id }).draftOrderComplete;
    posChk_(c.userErrors, 'complete');
    o = c.draftOrder.order;
  }
  const out = { name: o.name, total: o.totalPriceSet.shopMoney.amount };
  // The sale is made and paid from here on: a problem closing it never fails it (the cashier would sell it again)
  try { posFulfill_(o); } catch (e) {
    out.open = true;
    logError_('POS', 'fulfill', new Error('Sale ' + o.name + ' is saved and paid, but it was not fulfilled, so its stock was not deducted. Fulfill it from Orders. ' + e.message));
  }
  return out;
}
/** Fulfills a sale immediately, so stock is deducted and the order closes. A failure is tried once more, with what is still open. */
function posFulfill_(o) {
  const run = function (list) {
    const open = list.filter(function (n) { return n.status !== 'CLOSED' && n.status !== 'CANCELLED'; });
    if (!open.length) return;
    const f = posGql_(`mutation($f:FulfillmentInput!){fulfillmentCreate(fulfillment:$f){userErrors{message}}}`,
      { f: { notifyCustomer: false, lineItemsByFulfillmentOrder: open.map(n => ({ fulfillmentOrderId: n.id })) } });
    posChk_(f.fulfillmentCreate.userErrors, 'fulfill');
  };
  try { run(o.fulfillmentOrders.nodes); } catch (e) {
    run(posGql_(`query PosOrderOpen($id:ID!){order(id:$id){fulfillmentOrders(first:5){nodes{id status}}}}`, { id: o.id }).order.fulfillmentOrders.nodes);
  }
}
/** Makes the draft order of a sale; returns its id. */
function posDraft_(r) {
  // Verify listed prices on the server, then set any lower price as an exact price override (no % rounding issues)
  const lp = {};
  const v = posGql_(`query($ids:[ID!]!){shop{currencyCode} nodes(ids:$ids){... on ProductVariant{id price}}}`, { ids: r.items.map(i => i.id) });
  v.nodes.forEach(n => lp[n.id] = Number(n.price));
  const cur = v.shop.currencyCode;
  const edits = [];
  const lineItems = r.items.map(i => {
    const li = { variantId: i.id, quantity: i.qty }, list = lp[i.id], p = r2(i.price);
    if (!(p >= 0) || p > list) throw new Error('Price must be between 0 and the listed price');
    if (p < list) {
      li.priceOverride = { amount: p.toFixed(2), currencyCode: cur };
      edits.push(i.id.split('/').pop() + ': ' + list + ' -> ' + p);
    }
    return li;
  });
  const input = { tags: ['POS'], note: 'POS cash sale' + (edits.length ? ' | price changed: ' + edits.join(', ') : ''), lineItems };
  const dv = r2(r.discountValue || 0);
  if (dv > 0) {
    if (r.discountType !== 'amount' && dv > 100) throw new Error('Discount cannot exceed 100%');
    input.appliedDiscount = { valueType: r.discountType === 'amount' ? 'FIXED_AMOUNT' : 'PERCENTAGE', value: dv, title: 'POS discount' };
  }

  const d = posGql_(`mutation($i:DraftOrderInput!){draftOrderCreate(input:$i){draftOrder{id} userErrors{message}}}`, { i: input }).draftOrderCreate;
  posChk_(d.userErrors, 'create');
  return d.draftOrder.id;
}

function posToday_() {
  const day = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd');
  return posGql_(`query($q:String!){orders(first:100,query:$q){nodes{name createdAt totalPriceSet{shopMoney{amount}}}}}`, { q: `tag:POS created_at:>=${day}` })
    .orders.nodes.map(o => ({ name: o.name, time: o.createdAt, total: o.totalPriceSet.shopMoney.amount }));
}

/* Returns in the POS (owner, 2026-12-28): the returned item is scanned, the orders of the last 14 days it can still be
 * returned from are listed (POS sales and every other order), and the cashier picks one. The return itself is the Orders
 * one (processReturn_): restocked, made once per requestId, no refund in Shopify. Uses the Orders app login, which has the
 * returns permissions. */
const POS_RETURN_DAYS = 14;
const RETURNABLE_BATCH = 5;     // orders asked about in one request (Shopify refuses a query costing over 1000)
function posReturnFind_(r) {
  const code = String(r.code || '').trim().slice(0, 60), n = codeNorm_(code);
  if (!n) throw uerr_('Scan the returned item');
  const q = function (v) { return '"' + String(v).replace(/["\\]/g, '') + '"'; };
  const hits = shopify_('query PosReturnItem($q: String!) { productVariants(first: 20, query: $q) { nodes { id sku barcode barcodes(first: 20) { nodes { value } } } } }',
    { q: codeForms_(code).map(function (c) { return 'barcode:' + q(c) + ' OR sku:' + q(c); }).join(' OR ') }).productVariants.nodes
    .filter(function (v) { return barcodes_(v).concat([v.sku]).some(function (c) { return c && codeNorm_(c) === n; }); });
  if (!hits.length) throw uerr_('No product found for "' + code + '"');
  const is = {}; hits.forEach(function (v) { is[v.id] = true; });

  const since = Utilities.formatDate(new Date(Date.now() - POS_RETURN_DAYS * 86400000), 'Africa/Cairo', 'yyyy-MM-dd');
  const orders = [];
  let after = null, partial = false;
  for (let page = 0; ; page++) {
    if (page === 10) { partial = true; break; }              // 500 orders: the newest ones are listed, and the app says so
    const d = shopify_('query PosReturnOrders($q: String!, $after: String) { orders(first: 50, after: $after, sortKey: CREATED_AT, reverse: true, query: $q) {' +
      ' pageInfo { hasNextPage endCursor } nodes { id name createdAt cancelledAt tags displayFinancialStatus shippingAddress { name }' +
      ' lineItems(first: 40) { pageInfo { hasNextPage } nodes { variant { id } } } } } }',
      { q: 'created_at:>=' + since + ' AND (fulfillment_status:fulfilled OR fulfillment_status:partial)', after: after }).orders;
    d.nodes.forEach(function (o) {
      // an order longer than 40 lines is asked about anyway: what can be returned is read in full below
      if (!o.cancelledAt && (o.lineItems.pageInfo.hasNextPage || o.lineItems.nodes.some(function (l) { return l.variant && is[l.variant.id]; }))) orders.push(o);
    });
    if (!d.pageInfo.hasNextPage) break;
    after = d.pageInfo.endCursor;
  }

  const out = [];
  for (let k = 0; k < orders.length; k += RETURNABLE_BATCH) {
    const part = orders.slice(k, k + RETURNABLE_BATCH), vars = {};
    part.forEach(function (o, i) { vars['o' + i] = o.id; });
    const d = shopify_('query PosReturnable(' + part.map(function (o, i) { return '$o' + i + ': ID!'; }).join(', ') + ') {' +
      part.map(function (o, i) { return ' r' + i + ': returnableFulfillments(orderId: $o' + i + ', first: 10) { nodes { ...R } }'; }).join('') + ' }' +
      ' fragment R on ReturnableFulfillment { fulfillment { location { id } } returnableFulfillmentLineItems(first: 100) { nodes { quantity' +
      ' fulfillmentLineItem { id lineItem { title variantTitle variant { id } discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } } } } } }', vars);
    part.forEach(function (o, i) {
      const rows = {};                                        // one row per variant (a code can be on two of them)
      d['r' + i].nodes.forEach(function (f) {
        f.returnableFulfillmentLineItems.nodes.forEach(function (x) {
          const li = x.fulfillmentLineItem.lineItem || {}, v = li.variant && li.variant.id;
          if (!x.quantity || !is[v]) return;
          const row = rows[v] || (rows[v] = { id: o.id, name: o.name, at: o.createdAt, pos: (o.tags || []).indexOf('POS') !== -1,
            customer: (o.shippingAddress && o.shippingAddress.name) || '', paid: o.displayFinancialStatus || '',
            title: (li.title || 'Item') + (li.variantTitle ? ' - ' + li.variantTitle : ''), need: 0, lines: [] });
          row.need += x.quantity;
          row.lines.push({ fliId: x.fulfillmentLineItem.id, locationId: (f.fulfillment && f.fulfillment.location && f.fulfillment.location.id) || '',
            need: x.quantity, price: r2(li.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount) });
        });
      });
      Object.keys(rows).forEach(function (v) { out.push(rows[v]); });
    });
  }
  return { orders: out, days: POS_RETURN_DAYS, partial: partial };
}
function posReturnMake_(r) {
  const items = (Array.isArray(r.items) ? r.items : []).map(function (i) {
    return { fliId: String((i && i.fliId) || ''), qty: Math.floor(Number(i && i.qty) || 0), locationId: String((i && i.locationId) || '') };
  }).filter(function (i) { return i.fliId && i.qty > 0; });
  if (!r.orderId || !items.length) throw uerr_('Nothing to return');
  const o = shopify_('query PosReturnOrder($id: ID!) { order(id: $id) { name createdAt } }', { id: String(r.orderId) }).order;
  if (!o) throw uerr_('Order not found');
  // a day more than the list shows: it starts at midnight, and may have been opened just before it
  if (Date.now() - new Date(o.createdAt).getTime() > (POS_RETURN_DAYS + 2) * 86400000) throw uerr_('This order is older than ' + POS_RETURN_DAYS + ' days');
  const d = processReturn_({ orderId: String(r.orderId), orderName: o.name, items: items, reason: r.reason, requestId: r.requestId }, 'POS');
  posPricesStale_();
  return { returnName: d.returnName, order: o.name };
}

/* The POS price list (owner, 2026-12-29): the items sold in the POS several times, each with the price it is usually sold at
 * THERE (often lower than its Shopify price). Worked out from the sales, never typed, and nothing is changed in Shopify.
 * - Usual = sold in USUAL_MIN sales or more (sales, not pieces: one sale of 10 is one). Cancelled and fully returned lines
 *   and gifts (price 0) do not count. The price = the one used in most of the last USUAL_LAST sales; equal = the newest.
 * - A discount on the whole sale is part of the price when the sale has one product (rounded to a whole pound: 33.3% of 105
 *   is 70.04). With several products nobody knows which one it was for, so that sale says nothing about their prices.
 * - The Shopify price of the day of each sale is known (the sale's note keeps it when the price was changed). Once it changes,
 *   only the sales since then count; until there are enough, the item is `old`: shown, not used by the POS.
 * - Shopify gives apps the orders of the last 60 days only, so the sales read are kept in the sheet PosSales. */
const POS_SALES_SHEET = 'PosSales', POS_SALES_HEAD = ['Order', 'Variant', 'At', 'Qty', 'Price', 'List'];
const USUAL_MIN = 2, USUAL_LAST = 10, USUAL_CACHE = 'pos_usual';
function posPricesStale_() { try { CacheService.getScriptCache().remove(USUAL_CACHE); } catch (e) {} }
function posPrices_() {
  const cache = CacheService.getScriptCache(), was = cache.get(USUAL_CACHE);
  if (was) return JSON.parse(was);
  const out = { items: posUsual_(posSalesKeep_(posSalesRead_())), min: USUAL_MIN };
  try { cache.put(USUAL_CACHE, JSON.stringify(out), 3600); } catch (e) { /* too long to keep: worked out again next time */ }
  return out;
}
/** The lines of the POS sales Shopify still gives: [order, variant id, time, pieces kept, price or '', Shopify price that day]. */
function posSalesRead_() {
  const since = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), 'Africa/Cairo', 'yyyy-MM-dd'), rows = [];
  let after = null;
  for (let page = 0; page < 40; page++) {
    const d = posGql_('query PosUsualSales($q: String!, $after: String) { orders(first: 50, after: $after, sortKey: CREATED_AT, reverse: true, query: $q) {' +
      ' pageInfo { hasNextPage endCursor } nodes { name createdAt cancelledAt note lineItems(first: 20) { pageInfo { hasNextPage } nodes { currentQuantity variant { id }' +
      ' originalUnitPriceSet { shopMoney { amount } } discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } } } } } }',
      { q: 'tag:POS created_at:>=' + since, after: after }).orders;
    d.nodes.forEach(function (o) {
      const list = {}, one = o.lineItems.nodes.length === 1 && !o.lineItems.pageInfo.hasNextPage;
      String(o.note || '').replace(/(\d+): ([\d.]+) -> [\d.]+/g, function (m, id, p) { list[id] = Number(p); return m; });
      o.lineItems.nodes.forEach(function (l) {
        if (!l.variant) return;                               // deleted from Shopify since
        const set = Number(l.originalUnitPriceSet.shopMoney.amount), paid = Number(l.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount);
        const cut = set - paid > 0.004;
        rows.push([o.name, l.variant.id, o.createdAt, o.cancelledAt ? 0 : l.currentQuantity, !cut ? r2(set) : one ? Math.round(paid) : '',
          list[l.variant.id.split('/').pop()] || r2(set)]);
      });
    });
    if (!d.pageInfo.hasNextPage) break;
    after = d.pageInfo.endCursor;
  }
  return rows;
}
/** Saves the sales read (a return changes a row saved before) and gives every sale known, older ones too. */
function posSalesKeep_(fresh) {
  const key = function (r) { return r[0] + '|' + r[1]; }, now = {};
  fresh.forEach(function (r) { now[key(r)] = r; });
  const lock = LockService.getScriptLock(), mine = lock.tryLock(5000);     // busy: the answer is right anyway, saved next time
  try {
    const s = marketBook_(POS_SALES_SHEET, POS_SALES_HEAD), n = s.getLastRow() - 1;
    const old = n > 0 ? s.getRange(2, 1, n, 6).getValues() : [], seen = {};
    const all = old.map(function (r) {
      const k = key(r); seen[k] = 1;
      return now[k] || [String(r[0]), String(r[1]), r[2] instanceof Date ? r[2].toISOString() : String(r[2]), Number(r[3]) || 0, r[4] === '' ? '' : Number(r[4]), Number(r[5]) || 0];
    }).concat(Object.keys(now).filter(function (k) { return !seen[k]; }).map(function (k) { return now[k]; }));
    const text = function (r) { return [sheetText_(r[0]), sheetText_(r[1]), "'" + r[2], r[3], r[4], r[5]]; };
    if (mine && all.length) s.getRange(2, 1, all.length, 6).setValues(all.map(text));
    return all;
  } finally { if (mine) lock.releaseLock(); }
}
/** The usual items, the most sold first: [{ id, displayName, sku, price (usual), list (Shopify now), times, old, others: [[price, times]] }]. */
function posUsual_(rows) {
  const by = {};
  rows.forEach(function (r) { if (r[3] > 0 && r[4] > 0) (by[r[1]] = by[r[1]] || []).push({ at: r[2], price: r[4], list: r[5] }); });
  const ids = Object.keys(by).filter(function (id) { return by[id].length >= USUAL_MIN; }), out = [];
  for (let i = 0; i < ids.length; i += 100) {
    posGql_('query PosUsualItems($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id displayName sku price } } }', { ids: ids.slice(i, i + 100) }).nodes.forEach(function (v) {
      if (!v || !v.id) return;
      const list = Number(v.price), all = by[v.id].sort(function (a, b) { return a.at < b.at ? 1 : -1; });
      const cur = all.filter(function (x) { return x.list === list; }), old = cur.length < USUAL_MIN, count = {};
      const use = (old ? all : cur).slice(0, USUAL_LAST);
      use.forEach(function (x) { count[x.price] = (count[x.price] || 0) + 1; });
      let best = use[0].price;                                // the newest first, so equal counts keep the newest
      use.forEach(function (x) { if (count[x.price] > count[best]) best = x.price; });
      out.push({ id: v.id, displayName: v.displayName, sku: v.sku || '', price: Math.min(best, list), list: list, times: all.length, old: old,
        others: Object.keys(count).filter(function (p) { return Number(p) !== best; }).map(function (p) { return [Number(p), count[p]]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 3) });
    });
  }
  return out.sort(function (a, b) { return b.times - a.times || (a.displayName < b.displayName ? -1 : 1); });
}

/* =====================================================================================
 * Orders: fulfill + returns
 * ===================================================================================== */

const ORDER_ACTIONS = {
  listOrders: function () { return listOrders_(); },
  getOrder: function (r) { return getOrder_(r.query, r.allowDone, r.fresh); },
  itemCodes: function (r) { return itemCodes_(r); },
  addOrderTracking: function (r) { return addOrderTracking_(r.orderName, r.tracking, r.notify, r.photo); },
  fulfill: function (r) { return fulfill_(r.items, r.notify, r.orderName, r.tracking, r.photo, r.carrier); },
  checkWaybill: function (r) { return checkWaybill_(r.code, r.orderName); },
  getReturnable: function (r) { return getReturnable_(r); },
  processReturn: function (r) { return processReturn_(r); },
  listPOs: function () { return listPOs_(); },
  setPOHidden: function (r) { return setPOHidden_(r); },
  getPO: function (r) { return getPO_(r); },
  receivePO: function (r) { return receivePO_(r); },
  addPOBarcode: function (r) { return addPOBarcode_(r); },
  addBarcode: function (r) { return addCheckBarcode_(r); },
  setItemMeta: function (r) { return setItemMeta_(r); },
  listPickLists: function () { return listPickLists_(); },
  getPickList: function (r) { return getPickList_(r.id); },
  createPickList: function (r) { return createPickList_('manual', { again: !!(r && r.again) }); },
  setPickListDone: function (r) { return setPickListDone_(r); },
  refreshPickList: function (r) { return plRefresh_(r.id); },
  dailySummary: function () { return dailySummary_(); },
  expiryReport: function (r) { return expiryReport_(r); },
  lookupProduct: function (r) { return lookupProduct_(r); },
  saveLabels: function (r) { return saveLabels_(r); },
  bulkyList: function (r) { return Object.assign(bulkyRecent_(r.days), { job: bulkyJobState_() }); },
  bulkyCheck: function (r) { return bulkyBackfill_(r.days); },
  findMarketOrder: function (r) { return findMarketOrder_(r); },
  setMarketNumber: function (r) { return setMarketNumber_(r); },
  marketPreview: function (r) { return marketPreview_(r); },
  marketCreate: function (r) { return marketCreate_(r); },
  setMarketSku: function (r) { return setMarketSku_(r); },
  marketMailList: function () { return marketMailList_(); },
  marketMailHide: function (r) { return marketMailHide_(r); },
  noonPrices: function () { return noonPrices_(); },
  setNoonPrices: function (r) { return setNoonPrices_(r); }
};

/* The permission each Orders action needs (any one of a list). An action missing here is refused to employees who log in
 * with their own pass, so a new action is never open by accident: add it here too (a test checks it). */
const ORDER_PERMS = {
  listOrders: 'fulfill', getOrder: 'fulfill', itemCodes: ['fulfill', 'returns', 'receive'], addOrderTracking: 'fulfill', fulfill: 'fulfill', checkWaybill: 'fulfill',
  findMarketOrder: ['fulfill', 'returns'], setMarketNumber: 'fulfill', marketPreview: 'market', marketCreate: 'market',
  setMarketSku: 'market', marketMailList: 'market', marketMailHide: 'market', noonPrices: 'market', setNoonPrices: 'market',
  getReturnable: 'returns', processReturn: 'returns',
  listPOs: 'receive', setPOHidden: 'receive', getPO: 'receive', receivePO: 'receive',
  addPOBarcode: 'edit', addBarcode: 'edit', setItemMeta: 'edit',
  listPickLists: 'picklist', getPickList: 'picklist', createPickList: 'picklist', setPickListDone: 'picklist', refreshPickList: 'picklist',
  lookupProduct: ['check', 'market'], saveLabels: ['check', 'receive', 'dashboard'],
  dailySummary: 'dashboard', expiryReport: 'dashboard', bulkyList: 'dashboard', bulkyCheck: 'dashboard'
};

function ordersApi_(r) {
  try {
    const who = sectionWho_('Orders', 'APP_KEY', r.key);
    if (!who) return { ok: false, error: 'Wrong app key' };
    needPerm_(who, ORDER_PERMS[r.action]);
    return ORDER_ACTIONS[r.action](r, who);
  } catch (err) {
    if (!err.user) logError_('Orders', r.action, err);    // typing mistakes are shown in the app, not logged
    return { ok: false, error: String(err.message || err) };
  }
}

// Open orders that still need fulfilling (unfulfilled or partially fulfilled), oldest first
function listOrders_() {
  const data = shopify_(
    `query {
      orders(first: 100, sortKey: CREATED_AT, reverse: false,
             query: "status:open AND (fulfillment_status:unshipped OR fulfillment_status:partial)") {
        edges { node {
          name createdAt cancelledAt displayFulfillmentStatus
          currentSubtotalLineItemsQuantity
          shippingAddress { name city }
        } }
      }
    }`
  );
  const orders = data.orders.edges
    .map(function (e) { return e.node; })
    .filter(function (o) { return !o.cancelledAt; })
    .map(function (o) {
      return {
        name: o.name,
        createdAt: o.createdAt,
        status: o.displayFulfillmentStatus,
        qty: o.currentSubtotalLineItemsQuantity,
        customer: o.shippingAddress ? o.shippingAddress.name : '',
        city: o.shippingAddress ? o.shippingAddress.city : ''
      };
    });
  try {                                           // possible duplicates: same customer, same day (owner, 2026-12-16)
    const dup = dupOrders_(orders.map(function (o) { return o.createdAt; }));
    orders.forEach(function (o) { if (dup[o.name]) o.dup = dup[o.name]; });
  } catch (err) { /* never stops the list */ }
  const market = orders.length ? marketOf_(orders.map(function (o) { return o.name; }), 'status:open AND (fulfillment_status:unshipped OR fulfillment_status:partial)') : {};
  orders.forEach(function (o) { if (market[o.name]) o.market = market[o.name]; });
  let mailNew = 0;                                // orders waiting from e-mails: a number on the button
  try { mailNew = marketMailWaiting_().length; } catch (e) { /* never stops the list */ }
  return { ok: true, orders: orders, mailNew: mailNew };
}

/* =====================================================================================
 * Noon / Amazon order numbers (owner, 2026-12-23): a marketplace order is typed into Shopify by hand, so its own number
 * (Noon "NEGIA0030805541", Amazon "405-1234567-1234567") is linked to the Shopify order here, and typing or scanning it
 * opens that order. Links made in the app are kept in the sheet MarketOrders (no Shopify permission needed); a number
 * written in the Shopify order's note or PO number counts too. One order can hold several numbers, a number belongs to
 * one order only.
 * ===================================================================================== */
const MARKET_SHEET = 'MarketOrders';
const MARKET_RECENT = 250;   // newest Shopify orders whose note / PO number is read when a number is not in the sheet
/** Every marketplace number in a text: [{number, kind}]. Amazon needs its dashes here (17 plain digits can be a waybill). */
function marketNumbers_(text) {
  const t = String(text || '').toUpperCase(), out = [];
  const add = function (number, kind) { if (!out.some(function (x) { return x.number === number; })) out.push({ number: number, kind: kind }); };
  (t.match(/(^|[^A-Z0-9])N[A-Z]{3,5}\d{8,14}(?![A-Z0-9])/g) || []).forEach(function (m) { add(m.replace(/^[^A-Z0-9]/, ''), 'noon'); });
  (t.match(/(^|[^0-9-])\d{3}-\d{7}-\d{7}(?![0-9-])/g) || []).forEach(function (m) { add(m.replace(/^[^0-9]/, ''), 'amazon'); });
  return out;
}
/** One number as a person types it (spaces, small letters, Amazon without dashes), or null. */
function marketNumber_(raw) {
  let t = String(raw || '').toUpperCase().replace(/\s/g, '');
  if (/^\d{17}$/.test(t)) t = t.slice(0, 3) + '-' + t.slice(3, 10) + '-' + t.slice(10);
  const m = marketNumbers_(t);
  return m.length === 1 && m[0].number === t ? m[0] : null;
}
function marketBare_(v) { return String(v || '').replace(/\D/g, '').replace(/^0+/, ''); }
function marketSheet_() {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(MARKET_SHEET);
  if (!s) { s = ss.insertSheet(MARKET_SHEET); s.appendRow(['Number', 'Order', 'Kind', 'At']); s.setFrozenRows(1); }
  return s;
}
function marketRows_() {
  const s = marketSheet_(), n = s.getLastRow();
  return n < 2 ? [] : s.getRange(2, 1, n - 1, 3).getValues().map(function (r, i) {
    return { row: i + 2, number: String(r[0]), order: String(r[1]), kind: String(r[2]) };
  });
}
/** Orders with the numbers written in their note / PO number: [{name, cancelled, numbers}]. */
function marketNotes_(q, first) {
  return shopify_('query MarketNotes($q: String, $n: Int!) { orders(first: $n, sortKey: CREATED_AT, reverse: true, query: $q) { nodes { name cancelledAt note poNumber } } }',
    { q: q, n: first }).orders.nodes.map(function (o) {
    return { name: o.name, cancelled: !!o.cancelledAt, numbers: marketNumbers_((o.note || '') + '\n' + (o.poNumber || '')) };
  });
}
/** The numbers of some orders: { '#1234': [{number, kind, saved}] }; saved = linked in the app (can be removed there).
 *  Never throws: the order list and Fulfill work without it. A number linked in the app to another order counts only there. */
function marketOf_(names, q) {
  const out = {}; let rows = [], notes = [];
  try { rows = marketRows_(); } catch (e) { /* no sheet */ }
  try { notes = marketNotes_(q, names.length > 1 ? 100 : 5); } catch (e) { /* no notes */ }
  names.forEach(function (name) {
    const list = rows.filter(function (r) { return r.order === name; }).map(function (r) { return { number: r.number, kind: r.kind, saved: true }; });
    notes.filter(function (o) { return o.name === name; }).forEach(function (o) {
      o.numbers.forEach(function (x) { if (!rows.some(function (r) { return r.number === x.number; })) list.push({ number: x.number, kind: x.kind, saved: false }); });
    });
    if (list.length) out[name] = list;
  });
  return out;
}
/** The Shopify order of a marketplace number, '' when none. Digits alone (8+, the phone's number keyboard) match too. */
function marketFind_(raw) {
  const one = marketNumber_(raw), bare = marketBare_(raw);
  if (!one && !(/^[\d\s-]+$/.test(String(raw)) && bare.length >= 8)) return '';
  const pick = function (list) {       // [{number, order}] -> the one order, the exact number first
    const exact = one ? list.filter(function (x) { return x.number === one.number; }) : list.filter(function (x) { return marketBare_(x.number) === bare; });
    const names = exact.map(function (x) { return x.order; }).filter(function (n, i, a) { return a.indexOf(n) === i; });
    if (names.length > 1) throw uerr_('This number is on more than one Shopify order: ' + names.join(', '));
    return names[0] || '';
  };
  const linked = pick(marketRows_());
  if (linked) return linked;
  const list = [];
  marketNotes_(null, MARKET_RECENT).forEach(function (o) { if (!o.cancelled) o.numbers.forEach(function (x) { list.push({ number: x.number, order: o.name }); }); });
  return pick(list);
}
function findMarketOrder_(r) {
  const name = marketFind_(r && r.number);
  if (!name) throw uerr_('No Shopify order is linked to this number yet: ' + String((r && r.number) || '').slice(0, 40));
  return { ok: true, order: name };
}
/** Links a number to a Shopify order (remove: takes it off). Already on another order: refused with `other`, unless move. */
function setMarketNumber_(r) {
  const one = marketNumber_(r && r.number), num = String((r && r.orderName) || '').replace(/[^0-9a-z-]/gi, '');
  if (!one) throw uerr_('Not a Noon or Amazon order number: ' + String((r && r.number) || '').slice(0, 40));
  if (!num) throw new Error('Missing order number');
  const found = marketNotes_('name:#' + num + ' OR name:' + num, 5).filter(function (o) { return o.name.replace(/^#/, '') === num; })[0];
  if (!found) throw uerr_('Order ' + num + ' not found');
  const name = found.name;
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (!r.remove && !r.move) {
      const other = marketFind_(one.number);
      if (other && other !== name) return { ok: true, other: other, number: one.number };
    }
    const mine = marketRows_().filter(function (x) { return x.number === one.number; });
    if (r.remove ? mine.some(function (x) { return x.order === name; }) : !mine.some(function (x) { return x.order === name; }) || mine.length > 1) {
      const s = marketSheet_();
      mine.reverse().forEach(function (x) { deleteDataRows_(s, x.row, 1); });
      if (!r.remove) s.appendRow([sheetText_(one.number), sheetText_(name), one.kind, new Date()]);
      logActivity_('Orders', r.remove ? 'unlink number' : 'link number', name, 0, { number: one.number });
    }
  } finally { lock.releaseLock(); }
  return { ok: true, order: name, market: marketOf_([name], 'name:#' + num + ' OR name:' + num)[name] || [] };
}
/* =====================================================================================
 * Shopify orders made from a Noon / Amazon file (owner, 2026-12-23): the app reads the file on the phone / computer and
 * sends only order numbers, SKUs, quantities and prices (never the buyers' names, addresses or phones).
 *   marketPreview  finds each SKU in Shopify and says which numbers are already on a Shopify order. Changes nothing.
 *   marketCreate   makes ONE order: the products at the marketplace's price, custom items (Amazon "COD fee"), a custom
 *                  shipping line ("Amazon Shipping"), the note, the customer and the address of the last such order.
 * The orders go through the POS app (it may create draft orders). They are created with payment pending and the tag
 * "confirmed", so they go on the pick list and the money is not counted before the marketplace pays.
 * Never twice: one at a time (lock), the number is looked for in the sheet and in the notes first, and a draft whose
 * answer was lost is remembered (MARKET_DRAFTS) and asked about before anything new is made.
 * ===================================================================================== */
const MARKET_FILE_MAX = 200;   // orders in one marketPreview
const MARKET_CUSTOMER = { noon: ['Noon', 'FBP'], amazon: ['Amazon', 'FBM'] };
/** The variants of some SKUs: { sku: {variantId, title, sku, price, stock, image} | {error: 'missing' | 'many', names} }. */
function marketSkus_(skus) {
  const out = {}, found = [], seen = {};
  const q = function (v) { return 'sku:"' + String(v).replace(/["\\]/g, '') + '"'; };
  for (let i = 0; i < skus.length; i += 12) {
    const text = skus.slice(i, i + 12).map(function (s) { return codeForms_(s).map(q).join(' OR '); }).join(' OR ');
    shopify_('query MarketSkus($q: String!) { productVariants(first: 100, query: $q) { nodes { ' + MARKET_VARIANT + ' } } }', { q: text })
      .productVariants.nodes.forEach(function (v) { if (!seen[v.id]) { seen[v.id] = 1; found.push(v); } });
  }
  skus.forEach(function (sku) {
    let hit = found.filter(function (v) { return v.sku && codeNorm_(v.sku) === codeNorm_(sku); });   // Shopify's search is loose: compared again
    const active = hit.filter(function (v) { return v.product && v.product.status === 'ACTIVE'; });
    if (active.length) hit = active;
    const v = hit[0];
    if (!v) out[sku] = { error: 'missing' };
    else if (hit.length > 1) out[sku] = { error: 'many', names: hit.slice(0, 3).map(function (x) { return x.displayName; }) };
    else out[sku] = marketVariant_(v);
  });
  return out;
}
/** Which of these numbers are on a Shopify order already: { number: '#1234' }. Throws when Shopify can't be read:
 *  creating without knowing could make an order twice. */
function marketExisting_(numbers) {
  const at = {}, off = {};      // a cancelled order does not count: it can be made again
  marketNotes_(null, MARKET_RECENT).forEach(function (o) { if (o.cancelled) off[o.name] = 1; else o.numbers.forEach(function (x) { at[x.number] = o.name; }); });
  marketRows_().forEach(function (r) { if (!off[r.order]) at[r.number] = r.order; });
  const out = {};
  numbers.forEach(function (n) { if (at[n]) out[n] = at[n]; });
  return out;
}
function marketPreview_(r) {
  const uniq = function (list) { return list.filter(function (x, i, a) { return x && a.indexOf(x) === i; }); };
  const numbers = uniq((Array.isArray(r.numbers) ? r.numbers : []).map(function (n) { const m = marketNumber_(n); return m ? m.number : ''; }));
  const skus = uniq((Array.isArray(r.skus) ? r.skus : []).map(function (s) { return String(s || '').trim().slice(0, 100); }));
  if (!numbers.length) throw uerr_('No Noon or Amazon orders were found in the file.');
  if (numbers.length > MARKET_FILE_MAX || skus.length > MARKET_FILE_MAX * 2) throw uerr_('Too many orders at once: choose a later date (at most ' + MARKET_FILE_MAX + ' orders).');
  const kinds = uniq(numbers.map(function (n) { return marketNumber_(n).kind; }));
  return Object.assign({ ok: true, orders: marketExisting_(numbers), skus: marketResolve_(skus), prices: kinds.indexOf('noon') !== -1 ? noonPricesOf_(skus) : {} }, marketRecent_(kinds));
}

/* A marketplace SKU that is not the Shopify SKU (Amazon "eyada00125457675" = our 4311011): the person chooses the product
 * once in the review, and it is remembered in the sheet MarketSkus. Noon's prefixes (FBN-911280 = 911280) are taken off. */
const MARKET_SKU_SHEET = 'MarketSkus';
/** Known from the start (owner, 2026-12-24): KittyCalm has two identifiers, Amazon's and ours. A choice in the sheet wins. */
const MARKET_SKU_ALIAS = { eyada00125457675: '4311011' };
function marketBook_(name, heads) {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(name);
  if (!s && heads) { s = ss.insertSheet(name); s.appendRow(heads); s.setFrozenRows(1); }
  return s;
}
function marketSkuRows_() {
  const s = marketBook_(MARKET_SKU_SHEET), n = s ? s.getLastRow() : 0;
  return n < 2 ? [] : s.getRange(2, 1, n - 1, 2).getValues().map(function (r, i) { return { row: i + 2, sku: String(r[0]), variantId: String(r[1]) }; });
}
const MARKET_VARIANT = 'id displayName sku price inventoryQuantity product { status featuredMedia { preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } } } }';
function marketVariant_(v) {
  const m = v.product && v.product.featuredMedia, img = m && m.preview && m.preview.image;
  return { variantId: v.id, title: v.displayName, sku: v.sku, price: Number(v.price), stock: v.inventoryQuantity, image: (img && img.url) || '' };
}
function marketVariants_(ids) {
  const out = {};
  if (ids.length) shopify_('query MarketVariants($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { ' + MARKET_VARIANT + ' } } }', { ids: ids })
    .nodes.forEach(function (v) { if (v && v.id) out[v.id] = marketVariant_(v); });
  return out;
}
/** Each SKU's variant: the one chosen by a person, else the same SKU, else MARKET_SKU_ALIAS, else the SKU without Noon's prefix. */
function marketResolve_(skus) {
  const chosen = {}, out = {};
  marketSkuRows_().forEach(function (r) { if (skus.indexOf(r.sku) !== -1) chosen[r.sku] = r.variantId; });
  const live = marketVariants_(Object.keys(chosen).map(function (k) { return chosen[k]; }).filter(function (x, i, a) { return a.indexOf(x) === i; }));
  skus.forEach(function (k) { if (chosen[k] && live[chosen[k]]) out[k] = Object.assign({ chosen: true }, live[chosen[k]]); });
  Object.assign(out, marketSkus_(skus.filter(function (k) { return !out[k]; })));
  const bare = {};
  skus.forEach(function (k) { if (MARKET_SKU_ALIAS.hasOwnProperty(k) && out[k].error === 'missing') bare[k] = MARKET_SKU_ALIAS[k]; });
  skus.forEach(function (k) { const m = /^(?:FBN|FBP|PF)-(.*\d.*)$/i.exec(k); if (m && out[k].error === 'missing') bare[k] = m[1]; });
  const found = marketSkus_(Object.keys(bare).map(function (k) { return bare[k]; }).filter(function (x, i, a) { return a.indexOf(x) === i; }));
  Object.keys(bare).forEach(function (k) { if (!found[bare[k]].error) out[k] = Object.assign(MARKET_SKU_ALIAS.hasOwnProperty(k) ? { chosen: true } : { guessed: true }, found[bare[k]]); });
  return out;
}
function setMarketSku_(r) {
  const sku = String((r && r.sku) || '').trim().slice(0, 100), id = String((r && r.variantId) || '');
  if (!sku || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(id)) throw new Error('Missing item');
  const v = marketVariants_([id])[id];
  if (!v) throw uerr_('This product is no longer in Shopify');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = marketBook_(MARKET_SKU_SHEET, ['Sku', 'VariantId', 'Product', 'At']);
    marketSkuRows_().filter(function (x) { return x.sku === sku; }).reverse().forEach(function (x) { deleteDataRows_(s, x.row, 1); });
    s.appendRow([sheetText_(sku), sheetText_(id), sheetText_(v.title), new Date()]);
  } finally { lock.releaseLock(); }
  logActivity_('Orders', 'link sku', sku, 0, { product: v.title });
  return { ok: true, item: Object.assign({ chosen: true }, v) };
}
/** From the newest orders of each marketplace: last = the last price of each variant (Noon's e-mails have none), loose =
 *  orders without a marketplace number (typed by hand), so the review can say "maybe already made". Never throws. */
function marketRecent_(kinds) {
  const last = { noon: {}, amazon: {} }, loose = [];
  try {
    const linked = {};
    marketRows_().forEach(function (r) { linked[r.order] = 1; });
    kinds.forEach(function (kind) {
      shopify_('query MarketRecent($q: String!) { orders(first: 50, sortKey: CREATED_AT, reverse: true, query: $q) { nodes { name createdAt cancelledAt note poNumber' +
        ' lineItems(first: 8) { nodes { quantity discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } variant { id } } } } } }', { q: kind === 'noon' ? 'Noon' : 'Amazon' })
        .orders.nodes.forEach(function (o) {
          if (o.cancelledAt) return;
          const qty = {};
          o.lineItems.nodes.forEach(function (l) {
            if (!l.variant) return;
            qty[l.variant.id] = (qty[l.variant.id] || 0) + l.quantity;
            if (!(l.variant.id in last[kind])) last[kind][l.variant.id] = Number(l.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount);
          });
          if (!linked[o.name] && !marketNumbers_((o.note || '') + '\n' + (o.poNumber || '')).length) loose.push({ name: o.name, kind: kind, createdAt: o.createdAt, qty: qty });
        });
    });
  } catch (e) { /* only hints */ }
  return { last: last, loose: loose };
}

/* Noon's selling prices (owner, 2026-12-24): Noon's e-mails have no price, so its price file is uploaded in the app and kept in
 * the sheet NoonPrices (one row per product; the last file replaces all). New prices are only made into a file for a person to
 * upload on Noon (orders/noon-prices.js): nothing here changes a price on Noon or in Shopify. */
const NOON_PRICE_SHEET = 'NoonPrices', NOON_PRICE_MAX = 3000;
function noonPriceRows_() {
  const s = marketBook_(NOON_PRICE_SHEET), n = s ? s.getLastRow() : 0;
  if (n < 2) return [];
  return s.getRange(2, 1, n - 1, 2).getValues().map(function (r) { try { return JSON.parse(String(r[1])); } catch (e) { return null; } }).filter(function (x) { return x && x.sku; });
}
function noonPriceInfo_() { try { return JSON.parse(P.getProperty('NOON_PRICES') || '{}'); } catch (e) { return {}; } }
function noonPrices_() { const i = noonPriceInfo_(); return { ok: true, at: i.at || '', heads: i.heads || [], items: i.at ? noonPriceRows_() : [] }; }
function setNoonPrices_(r) {
  const text = function (v) { return String(v == null ? '' : v).slice(0, 300); }, price = function (v) { const n = Number(v); return v !== null && v !== '' && n > 0 && n <= 1e6 ? r2(n) : null; };
  const day = function (v) { return /^\d{4}-\d\d-\d\d$/.test(String(v || '')) ? String(v) : ''; };
  const heads = (Array.isArray(r.heads) ? r.heads : []).slice(0, 60).map(function (h) { return text(h).slice(0, 60); }), seen = {};
  if (Array.isArray(r.items) && r.items.length > NOON_PRICE_MAX) throw uerr_('The file is too large: at most ' + NOON_PRICE_MAX + ' products.');
  const items = (Array.isArray(r.items) ? r.items : []).map(function (x) {
    const it = { sku: text(x && x.sku).trim().slice(0, 100), title: text(x && x.title), price: price(x && x.price), sale: price(x && x.sale), from: day(x && x.from), to: day(x && x.to), cells: (Array.isArray(x && x.cells) ? x.cells : []).slice(0, heads.length).map(text) };
    if (it.sale === null || !it.from || !it.to) { it.sale = null; it.from = it.to = ''; }
    return it;
  }).filter(function (x) { if (!x.sku || x.price === null || seen[x.sku]) return false; seen[x.sku] = 1; return true; });
  if (!heads.length || !items.length) throw uerr_('No products with a price were found in this file.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let at;
  try {
    if ((noonPriceInfo_().at || '') !== String(r.base || '')) throw uerr_('The Noon prices were changed on another device. Open them again.');
    at = new Date().toISOString();
    const s = marketBook_(NOON_PRICE_SHEET, ['Sku', 'Data', 'Product', 'Price', 'SalePrice', 'SaleFrom', 'SaleTo']), had = s.getLastRow() - 1;
    s.getRange(2, 1, items.length, 7).setValues(items.map(function (x) { return [sheetText_(x.sku), JSON.stringify(x), sheetText_(x.title), x.price, x.sale === null ? '' : x.sale, sheetText_(x.from), sheetText_(x.to)]; }));
    if (had > items.length) deleteDataRows_(s, items.length + 2, had - items.length);
    P.setProperty('NOON_PRICES', JSON.stringify({ at: at, heads: heads }));
  } finally { lock.releaseLock(); }
  logActivity_('Orders', 'noon prices', '', items.length, {});
  return { ok: true, at: at };
}
/** The Noon price of each SKU: { sku: {price, sale, from, to, at} }: the same SKU, else the same without FBN- / FBP- / PF- and
 *  leading zeros when only one product has it. Never throws: without it the last order's price is suggested. */
function noonPricesOf_(skus) {
  const out = {};
  try {
    const at = noonPriceInfo_().at, rows = at ? noonPriceRows_() : [], bare = function (s) { return codeNorm_(String(s).trim().replace(/^(?:FBN|FBP|PF)-(?=.*\d)/i, '')); };
    skus.forEach(function (k) {
      let hit = rows.filter(function (x) { return x.sku.toUpperCase() === k.toUpperCase(); });
      if (!hit.length) hit = rows.filter(function (x) { return bare(x.sku) === bare(k); });
      if (hit.length === 1) out[k] = { price: hit[0].price, sale: hit[0].sale, from: hit[0].from, to: hit[0].to, at: at };
    });
  } catch (e) { /* only a suggestion */ }
  return out;
}

/* Orders read from e-mails (owner, 2026-12-24). A SEPARATE small script (mail-reader/Code.gs) has the permission to read the
 * mailbox and sends only number, date, SKU, name, quantity and amounts here, with its own key (MARKET_MAIL_KEY, saved in
 * the app's Settings). They wait in the sheet MarketMail until a person reviews them; nothing is made in Shopify by itself. */
const MARKET_MAIL_SHEET = 'MarketMail', MARKET_MAIL_DAYS = 14;
function mailOrders_(q) {
  try {
    const key = String(P.getProperty('MARKET_MAIL_KEY') || '');
    if (key.length < 32 || String(q.key || '') !== key) return { ok: false, error: 'Wrong key' };
    const list = (Array.isArray(q.orders) ? q.orders : []).slice(0, 100).map(marketMailClean_).filter(Boolean);
    let added = 0;
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const have = {}, s = list.length ? marketBook_(MARKET_MAIL_SHEET, ['Number', 'Kind', 'At', 'Data', 'Hidden']) : null, rows = s ? marketMailRows_() : [];
      rows.forEach(function (r) { have[r.number] = 1; });
      list.forEach(function (o) {
        if (have[o.number]) return;
        have[o.number] = 1; added++;
        s.appendRow([sheetText_(o.number), o.kind, new Date(), JSON.stringify(o), '']);
      });
      rows.filter(function (r) { return r.at < Date.now() - 60 * 864e5; }).reverse().forEach(function (r) { deleteDataRows_(s, r.row, 1); });
      P.setProperty('MARKET_MAIL_LAST', new Date().toISOString());
    } finally { lock.releaseLock(); }
    return { ok: true, added: added };
  } catch (err) { logError_('Orders', 'mailOrders', err); return { ok: false, error: String(err.message || err) }; }
}
function marketMailClean_(o) {
  const one = marketNumber_(o && o.number), text = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
  if (!one) return null;
  const money = function (v) { const n = Number(v); return v === null || v === undefined || v === '' || !(n >= 0 && n <= 1e6) ? null : r2(n); };
  return {
    number: one.number, kind: one.kind, date: /^\d{4}-\d\d-\d\d$/.test(o.date) ? o.date : '', check: !!o.check, ship: money(o.ship), codFee: money(o.codFee),
    lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 50).map(function (l) {
      const q = Math.floor(Number(l && l.qty));
      return { sku: text(l && l.sku, 100).trim(), name: text(l && l.name, 200), qty: q >= 1 && q <= 999 ? q : 1, price: money(l && l.price) };
    }),
    extras: (Array.isArray(o.extras) ? o.extras : []).slice(0, 5).map(function (x) { return { title: text(x && x.title, 100), price: money(x && x.price) }; }).filter(function (x) { return x.title && x.price; })
  };
}
function marketMailRows_() {
  const s = marketBook_(MARKET_MAIL_SHEET), n = s ? s.getLastRow() : 0;
  return n < 2 ? [] : s.getRange(2, 1, n - 1, 5).getValues().map(function (r, i) {
    return { row: i + 2, number: String(r[0]), at: new Date(r[2]).getTime(), data: String(r[3]), hidden: !!r[4] };
  }).filter(function (r) { return r.number; });
}
/** The e-mail orders of the last days with no Shopify order linked in the app, not taken off the list. */
function marketMailWaiting_() {
  const rows = marketMailRows_().filter(function (r) { return !r.hidden && r.at > Date.now() - MARKET_MAIL_DAYS * 864e5; });
  if (!rows.length) return [];
  const linked = {};
  marketRows_().forEach(function (r) { linked[r.number] = 1; });
  return rows.filter(function (r) { return !linked[r.number]; });
}
function marketMailList_() {
  const orders = [];
  marketMailWaiting_().forEach(function (r) { try { orders.push(JSON.parse(r.data)); } catch (e) { /* a row changed by hand */ } });
  return { ok: true, orders: orders.reverse(), last: P.getProperty('MARKET_MAIL_LAST') || '', connected: !!P.getProperty('MARKET_MAIL_KEY') };
}
function marketMailHide_(r) {
  const one = marketNumber_(r && r.number);
  if (!one) throw uerr_('Not a Noon or Amazon order number: ' + String((r && r.number) || '').slice(0, 40));
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const row = marketMailRows_().filter(function (x) { return x.number === one.number; })[0];
    if (row) { marketBook_(MARKET_MAIL_SHEET).getRange(row.row, 5).setValue('yes'); logActivity_('Orders', 'hide e-mail order', one.number, 0, {}); }
  } finally { lock.releaseLock(); }
  return { ok: true };
}
/** Settings > Order e-mail reader (the manager): the live script is not attached to the spreadsheet, so its menu never shows
 *  there (owner, 2026-12-24). The key itself is never sent back to the app. */
function mailKeyState_() { return { ok: true, connected: !!P.getProperty('MARKET_MAIL_KEY'), last: P.getProperty('MARKET_MAIL_LAST') || '' }; }
function mailKeySave_(r, who) {
  needManager_(who);
  const key = String(r.key || '').trim();
  if (!/^[\w-]{32,100}$/.test(key)) throw uerr_('This is not the whole key. Copy it again from the execution log.');
  if (key !== P.getProperty('MARKET_MAIL_KEY')) { P.setProperty('MARKET_MAIL_KEY', key); P.deleteProperty('MARKET_MAIL_LAST'); }
  logActivity_('Tasks', 'e-mail reader key', '', 0);
  return mailKeyState_();
}
/** The customer and address of the newest order of that marketplace, so the new ones look the same in Shopify. */
function marketBuyer_(kind) {
  const cache = CacheService.getScriptCache(), key = 'market_buyer_' + kind;
  try { const c = cache.get(key); if (c) return JSON.parse(c); } catch (e) { /* read again */ }
  const n = MARKET_CUSTOMER[kind];
  const plain = { customerId: '', address: { firstName: n[0], lastName: n[1], address1: n.join(' '), city: 'Cairo', countryCode: 'EG' } };
  try {
    const re = kind === 'noon' ? /noon|نون/i : /amazon|[أا]مازون/i;
    const o = shopify_('query MarketBuyer { orders(first: 100, sortKey: CREATED_AT, reverse: true) { nodes { customer { id }' +
      ' shippingAddress { name firstName lastName address1 address2 city provinceCode countryCodeV2 zip phone } } } }')
      .orders.nodes.filter(function (x) { return x.shippingAddress && marketName_(x.shippingAddress.name) && re.test(x.shippingAddress.name); })[0];
    if (!o) return plain;
    const a = o.shippingAddress, address = { countryCode: a.countryCodeV2 || 'EG' };
    ['firstName', 'lastName', 'address1', 'address2', 'city', 'provinceCode', 'zip', 'phone'].forEach(function (k) { if (a[k]) address[k] = a[k]; });
    const out = { customerId: (o.customer && o.customer.id) || '', address: address };
    cache.put(key, JSON.stringify(out), 6 * 3600);
    return out;
  } catch (e) { return plain; }
}
function marketDrafts_() { try { return JSON.parse(P.getProperty('MARKET_DRAFTS') || '{}') || {}; } catch (e) { return {}; } }
function marketDraftSet_(number, id) {
  const all = marketDrafts_(), keep = {};
  delete all[number];
  Object.keys(all).slice(-20).forEach(function (k) { keep[k] = all[k]; });
  if (id) keep[number] = id;
  P.setProperty('MARKET_DRAFTS', JSON.stringify(keep));
}
/** A shown amount: 0 up, at most 2 decimals. */
function marketMoney_(v, what) {
  const n = v === '' || v === null || v === undefined ? NaN : Number(v);
  if (!(n >= 0) || n > 1e6) throw uerr_('Enter a price: ' + String(what).slice(0, 80));
  return r2(n);
}
function marketDraft_(input) {
  const run = function (i) {
    const d = posGql_('mutation MarketDraft($i:DraftOrderInput!){draftOrderCreate(input:$i){draftOrder{id totalPriceSet{shopMoney{amount}}} userErrors{message}}}', { i: i }).draftOrderCreate;
    posChk_(d.userErrors, 'create');
    return d.draftOrder;
  };
  try { return run(input); } catch (e) {
    if (!input.purchasingEntity || !/customer|purchasing/i.test(e.message)) throw e;   // refused only because of the customer: without it
    const i = Object.assign({}, input); delete i.purchasingEntity;
    return run(i);
  }
}
function marketCreate_(r) {
  const one = marketNumber_(r && r.number);
  if (!one) throw uerr_('Not a Noon or Amazon order number: ' + String((r && r.number) || '').slice(0, 40));
  const lines = Array.isArray(r.lines) ? r.lines : [], custom = Array.isArray(r.custom) ? r.custom : [];
  if (!lines.length || lines.length > 50 || custom.length > 10) throw uerr_('This order has no products: ' + one.number);
  const items = lines.map(function (l) {
    const qty = Number(l.qty);
    if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(String(l.variantId || ''))) throw new Error('Missing item');
    if (!(qty >= 1 && qty <= 999 && qty === Math.floor(qty))) throw uerr_('Check the quantity: ' + String(l.title || l.sku || '').slice(0, 80));
    return { id: String(l.variantId), qty: qty, price: marketMoney_(l.price, l.title || l.sku || '') };
  });
  const extras = custom.map(function (c) {
    const title = String((c && c.title) || '').trim().slice(0, 100);
    if (!title) throw uerr_('Write the name of the custom item');
    return { title: title, price: marketMoney_(c.price, title) };
  });
  const ship = r.shipping && String(r.shipping.title || '').trim() ? { title: String(r.shipping.title).trim().slice(0, 100), price: marketMoney_(r.shipping.price, r.shipping.title) } : null;
  const total = r2(items.reduce(function (s, i) { return s + i.price * i.qty; }, 0) + extras.reduce(function (s, c) { return s + c.price; }, 0) + (ship ? ship.price : 0));

  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const there = marketExisting_([one.number])[one.number];
    if (there) return { ok: true, order: there, existed: true };
    const link = function (name) {
      const s = marketSheet_();
      marketRows_().filter(function (x) { return x.number === one.number; }).reverse().forEach(function (x) { deleteDataRows_(s, x.row, 1); });   // was on a cancelled order
      s.appendRow([sheetText_(one.number), sheetText_(name), one.kind, new Date()]);
      marketDraftSet_(one.number, '');
    };
    const old = marketDrafts_()[one.number];
    if (old) {     // an earlier try stopped half way: was the order made?
      const d = posGql_('query MarketDraftWas($id:ID!){draftOrder(id:$id){id status order{name}}}', { id: old }).draftOrder;
      if (d && d.order) { link(d.order.name); return { ok: true, order: d.order.name, existed: true }; }
      if (d) posGql_('mutation MarketDraftDel($i:DraftOrderDeleteInput!){draftOrderDelete(input:$i){deletedId userErrors{message}}}', { i: { id: old } });
      marketDraftSet_(one.number, '');
    }
    const cur = posGql_('query($ids:[ID!]!){shop{currencyCode} nodes(ids:$ids){... on ProductVariant{id price}}}', { ids: items.map(function (i) { return i.id; }) });
    items.forEach(function (i) { if (!cur.nodes.some(function (n) { return n && n.id === i.id; })) throw uerr_('A product of this order is no longer in Shopify. Read the file again.'); });
    const money = function (n) { return { amount: n.toFixed(2), currencyCode: cur.shop.currencyCode }; };
    const buyer = marketBuyer_(one.kind), label = one.kind === 'noon' ? 'Noon' : 'Amazon';
    const input = {
      note: label + ' order ' + one.number, poNumber: one.number, tags: ['confirmed', label], shippingAddress: buyer.address,
      lineItems: items.map(function (i) { return { variantId: i.id, quantity: i.qty, priceOverride: money(i.price) }; })
        .concat(extras.map(function (c) { return { title: c.title, quantity: 1, originalUnitPriceWithCurrency: money(c.price) }; }))
    };
    if (ship) input.shippingLine = { title: ship.title, priceWithCurrency: money(ship.price) };
    if (buyer.customerId) input.purchasingEntity = { customerId: buyer.customerId };
    let draft;
    try { draft = marketDraft_(input); } catch (e) {
      if (/access denied|write_draft_orders/i.test(e.message)) throw new Error('Shopify did not allow the app to create orders: the POS app needs the permission write_draft_orders');
      throw e;
    }
    marketDraftSet_(one.number, draft.id);
    const got = r2(draft.totalPriceSet.shopMoney.amount);
    if (Math.abs(got - total) > 0.01) {     // taxes or a rule in Shopify changed the amount: not what was approved
      posGql_('mutation MarketDraftDel($i:DraftOrderDeleteInput!){draftOrderDelete(input:$i){deletedId userErrors{message}}}', { i: { id: draft.id } });
      marketDraftSet_(one.number, '');
      throw uerr_('Not created: Shopify worked out a total of ' + got.toFixed(2) + ' instead of ' + total.toFixed(2) + ' (taxes?)');
    }
    const done = posGql_('mutation MarketDraftDone($id:ID!){draftOrderComplete(id:$id,paymentPending:true){draftOrder{order{name}} userErrors{message}}}', { id: draft.id }).draftOrderComplete;
    posChk_(done.userErrors, 'complete');
    const name = done.draftOrder.order.name;
    link(name);
    try { logActivity_('Orders', 'create order', name, items.reduce(function (s, i) { return s + i.qty; }, 0), { number: one.number, total: total }); } catch (e) { /* the order is made */ }
    return { ok: true, order: name, total: total };
  } finally { lock.releaseLock(); }
}
/** "Noon FBP" / "Amazon FBM": one customer name in Shopify for many real customers. */
function marketName_(name) { return /(^|\s)(noon|amazon|نون|[أا]مازون)(\s|$)/i.test(String(name || '')); }

/* Possible duplicate orders (owner, 2026-12-16): the same customer ordering again on the same day (Cairo time). Every
 * order of that customer on that day is flagged, the first one too. Same customer = same Shopify customer, or the
 * same phone (last 10 digits, so 01xx / +201xx match) or e-mail. Cancelled orders do not count. Read in a separate
 * light query, so a failure never stops the order list or Fulfill. Returns { '#1234': [{ name, at }, ...] }. */
function cairoDay_(t) { return Utilities.formatDate(new Date(t), 'Africa/Cairo', 'yyyy-MM-dd'); }
function custKeys_(o) {
  const keys = [];
  if (marketName_(o.shippingAddress && o.shippingAddress.name)) return keys;   // "Noon FBP" / "Amazon FBM": a marketplace, not one customer
  if (o.customer && o.customer.id) keys.push('c:' + o.customer.id);
  [o.phone, o.shippingAddress && o.shippingAddress.phone, o.customer && o.customer.phone].forEach(function (p) {
    const d = String(p || '').replace(/\D/g, '');
    if (d.length >= 8) keys.push('p:' + d.slice(-10));
  });
  [o.email, o.customer && o.customer.email].forEach(function (e) {
    e = String(e || '').trim().toLowerCase();
    if (/@/.test(e)) keys.push('e:' + e);
  });
  return keys;
}
function dupOrders_(times) {
  const ms = (times || []).map(function (t) { return new Date(t).getTime(); }).filter(function (n) { return !isNaN(n); });
  if (!ms.length) return {};
  // from the start of the oldest day (Cairo is UTC+2 / +3: start 3 h early, the day is checked below), at most 14 days back
  const from = Math.max(Math.min.apply(null, ms), Date.now() - 14 * 864e5);
  const since = new Date(Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth(), new Date(from).getUTCDate()) - 3 * 3600e3);
  const nodes = shopify_(
    `query OrdersSameDay($q: String!) {
      orders(first: 250, sortKey: CREATED_AT, reverse: true, query: $q) {
        nodes { name createdAt cancelledAt email phone customer { id } shippingAddress { name phone } }
      }
    }`,
    { q: "created_at:>='" + since.toISOString().replace(/\.\d+Z$/, 'Z') + "'" }
  ).orders.nodes.filter(function (o) { return !o.cancelledAt; });
  const list = nodes.map(function (o) { return { name: o.name, at: o.createdAt, day: cairoDay_(o.createdAt), keys: custKeys_(o) }; });
  // group per day; orders sharing any key are one customer, also through a third order (account + phone on one,
  // phone only on another)
  const group = list.map(function (a, i) { return i; });
  const root = function (i) { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
  const seen = {};
  list.forEach(function (a, i) {
    a.keys.forEach(function (k) {
      const id = a.day + '|' + k;
      if (seen[id] === undefined) seen[id] = i; else group[root(i)] = root(seen[id]);
    });
  });
  const out = {};
  list.forEach(function (a, i) {
    if (!a.keys.length) return;
    const same = list.filter(function (b, j) { return j !== i && b.keys.length && root(j) === root(i); });
    if (same.length) out[a.name] = same.sort(function (x, y) { return String(x.at).localeCompare(String(y.at)); })
      .map(function (b) { return { name: b.name, at: b.at }; });
  });
  return out;
}

/** A custom line that is only money (Amazon "COD fee"), not a thing to put in the parcel. */
function feeName_(title) { return /(^|\s)fees?(\s|$)|رسوم/i.test(String(title || '')); }
function getOrder_(raw, allowDone, fresh) {
  const q = String(raw || '').trim().replace(/^#/, '');
  if (!q) return { ok: false, error: 'Enter an order number' };

  const data = shopify_(
    `query($q: String!) {
      orders(first: 1, query: $q) {
        edges { node {
          id name createdAt cancelledAt displayFulfillmentStatus shippingAddress { name }
          fulfillmentOrders(first: 10) { edges { node {
            id status
            assignedLocation { name }
            lineItems(first: 100) { edges { node {
              id remainingQuantity
              lineItem {
                title variantTitle sku
                image { url }
                variant { id barcode ${metaQuery_('variant')} product { ${metaQuery_('product')} } }
              }
            } } }
          } } }
        } }
      }
    }`,
    { q: 'name:' + q }
  );

  const edge = data.orders.edges[0];
  if (!edge) return { ok: false, error: 'Order ' + q + ' not found' };
  const order = edge.node;
  if (order.cancelledAt) return { ok: false, error: 'Order ' + order.name + ' is cancelled' };

  const market = marketOf_([order.name], 'name:' + q)[order.name] || [], isMarket = market.length > 0 || marketName_(order.shippingAddress && order.shippingAddress.name);
  const items = [];
  order.fulfillmentOrders.edges.forEach(function (fe) {
    const fo = fe.node;
    if (fo.status !== 'OPEN' && fo.status !== 'IN_PROGRESS') return;
    fo.lineItems.edges.forEach(function (le) {
      const li = le.node;
      if (li.remainingQuantity < 1) return;
      items.push({
        foId: fo.id,
        foliId: li.id,
        need: li.remainingQuantity,
        title: li.lineItem.title + (li.lineItem.variantTitle ? ' - ' + li.lineItem.variantTitle : ''),
        sku: li.lineItem.sku || '',
        barcode: (li.lineItem.variant && li.lineItem.variant.barcode) || '',
        variantId: (li.lineItem.variant && li.lineItem.variant.id) || '',
        fee: !li.lineItem.variant && feeName_(li.lineItem.title),   // Amazon "COD fee": nothing to pack
        image: li.lineItem.image ? li.lineItem.image.url : '',
        binVariant: binValue_(li.lineItem.variant && li.lineItem.variant.vBin),
        binProduct: binValue_(li.lineItem.variant && li.lineItem.variant.product && li.lineItem.variant.product.pBin),
        expProduct: binValue_(li.lineItem.variant && li.lineItem.variant.product && li.lineItem.variant.product.pExp),
        expPrevProduct: binValue_(li.lineItem.variant && li.lineItem.variant.product && li.lineItem.variant.product.pExpPrev)
      });
    });
  });
  // walk the shelves in order: sort by variant bin, else product bin (items without a bin last)
  items.sort(function (a, b) {
    const x = a.binVariant || a.binProduct, y = b.binVariant || b.binProduct;
    if (!x !== !y) return x ? -1 : 1;
    return String(x || '').localeCompare(String(y || ''), undefined, { numeric: true, sensitivity: 'base' });
  });

  if (!items.length) {
    // Fulfill can still add a Bosta tracking number to an order that is already fulfilled
    // (the whole status is compared: 'UNFULFILLED' also contains the word FULFILLED)
    if (allowDone && ['FULFILLED', 'PARTIALLY_FULFILLED'].indexOf(order.displayFulfillmentStatus) !== -1) {
      const t = orderFulfillments_(order.name);
      return { ok: true, order: { id: order.id, name: order.name, market: market, isMarket: isMarket }, items: [], done: true, status: order.displayFulfillmentStatus,
        tracking: t.target ? t.target.numbers : [] };
    }
    if (order.fulfillmentOrders.edges.some(function (fe) { return fe.node.status === 'ON_HOLD' || fe.node.status === 'SCHEDULED'; }))
      return { ok: false, error: 'Order ' + order.name + ' is on hold in Shopify. Release it there first, then open it here.' };
    return { ok: false, error: 'Order ' + order.name + ' has nothing left to fulfill (' + order.displayFulfillmentStatus + ')' };
  }
  addBarcodes_(items, fresh);
  const out = { id: order.id, name: order.name, market: market, isMarket: isMarket };
  try { const dup = dupOrders_([order.createdAt])[order.name]; if (dup) out.dup = dup; } catch (err) { /* never stops Fulfill */ }
  return { ok: true, order: out, items: items };
}

/** Fulfill: is this scanned code a Bosta waybill, and is it for this order? Bosta keeps the Shopify order with the
 *  shipment (businessReference, e.g. "petsfriend-5972:#14071"). Only a Bosta waybill whose order matches (or that has
 *  no order on it) can be put on the fulfillment. */
function checkWaybill_(code, orderName) {
  const digits = String(code || '').replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 20) return { ok: true, bosta: false };
  if (!P.getProperty('BOSTA_API_KEY')) throw new Error('Bosta is not set up (BOSTA_API_KEY)');
  const b = bostaTn_(digits), tn = b.tn;        // last 10 digits, or the last 9
  if (b.found === false) return { ok: true, bosta: false, tn: tn };
  if (b.error) throw new Error(b.error);
  const d = b.data;
  const ref = String((d && d.businessReference) || ''), refNum = (ref.match(/#?\s*(\d+)\s*$/) || [])[1] || '';
  const want = String(orderName || '').replace(/\D/g, '');
  return { ok: true, bosta: true, tn: tn, ref: ref, refOrder: refNum ? '#' + refNum : '',
    matches: !refNum || !want || refNum === want, state: (d && d.state && d.state.value) || '' };
}
/** The order's shipments (fulfillments) and the one a tracking number is added to: the newest that is not cancelled. */
function orderFulfillments_(orderName) {
  const num = String(orderName || '').replace(/\D/g, '');
  if (!num) throw new Error('Missing order number');
  const o = shopify_('query($q: String!) { orders(first: 1, query: $q) { nodes { id name cancelledAt ' +
    'fulfillments(first: 20) { id status createdAt trackingInfo(first: 10) { number company url } } } } }', { q: 'name:#' + num + ' OR name:' + num }).orders.nodes[0];
  if (!o) throw new Error('Order ' + orderName + ' not found');
  const live = (o.fulfillments || []).filter(function (f) { return f.status !== 'CANCELLED' && f.status !== 'FAILURE' && f.status !== 'ERROR'; })
    .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
  const f = live[0];
  return { order: o, target: f ? { id: f.id, info: f.trackingInfo || [], numbers: (f.trackingInfo || []).map(function (t) { return t.number; }).filter(Boolean) } : null };
}
/** Adds a Bosta tracking number to an order that is already fulfilled (its newest shipment). Same checks as Fulfill:
 *  the number must be a Bosta waybill for this order. Numbers already on the shipment are kept, never replaced. */
function addOrderTracking_(orderName, code, notify, photo) {
  needShipmentPhoto_(code, photo);
  const w = checkWaybill_(code, orderName);
  if (!w.bosta) throw new Error(String(code) + ' is not a Bosta waybill');
  if (!w.matches) throw new Error('Waybill ' + w.tn + ' is for order ' + w.refOrder + ' in Bosta, not ' + orderName);
  const of = orderFulfillments_(orderName);
  if (of.order.cancelledAt) throw new Error('Order ' + of.order.name + ' is cancelled');
  if (!of.target) throw new Error('Order ' + of.order.name + ' has no shipment yet: fulfill it first');
  if (of.target.numbers.indexOf(w.tn) !== -1) return { ok: true, already: true, tracking: w.tn, order: of.order.name };
  const all = of.target.numbers.concat([w.tn]), url = bostaTrackingUrl_(w.tn);
  const input = all.length === 1 ? { company: 'Bosta', number: w.tn } : { company: 'Bosta', numbers: all };
  if (url && all.length === 1) input.url = url;
  const r = shopify_('mutation($id: ID!, $t: FulfillmentTrackingInput!, $n: Boolean) { fulfillmentTrackingInfoUpdate(fulfillmentId: $id, ' +
    'trackingInfoInput: $t, notifyCustomer: $n) { fulfillment { id } userErrors { field message } } }', { id: of.target.id, t: input, n: !!notify })
    .fulfillmentTrackingInfoUpdate;
  userErrors_(r.userErrors);
  logActivity_('Orders', 'tracking', of.order.name, 0, { tracking: w.tn });
  const saved = saveOrderPhoto_({ tn: w.tn, photo: photo, order: of.order.name, carrier: 'Bosta' });
  return { ok: true, tracking: w.tn, order: of.order.name, numbers: all, photo: saved };
}

function bostaTrackingUrl_(tn) {
  const t = P.getProperty('BOSTA_TRACK_URL');          // optional, e.g. a Bosta tracking page with {tn} in it
  return t && /^https:\/\//.test(t) ? t.replace('{tn}', encodeURIComponent(tn)) : '';
}

/* Fulfill and Returns need the shipment: its barcode scanned (step 1) and a photo of it (step 2), owner's rule. The
 * photo is saved like a Shipments photo (Drive + sheet "Shipments"; a Bosta one is also followed by the bulky check). */
/* The shipment photos sent with an order action: one photo (older app) or a list of up to ORDER_PHOTOS_MAX
 * (owner, 2026-11-29). Each must be a real photo of at most 8 MB. */
const ORDER_PHOTOS_MAX = 5;
function orderPhotos_(photo) {
  const list = (Array.isArray(photo) ? photo : [photo]).filter(function (p) { return p; });
  if (list.length > ORDER_PHOTOS_MAX) throw uerr_('At most 5 photos');
  list.forEach(function (p) {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(String(p))) throw uerr_('The photo could not be read: take it again');
    if (String(p).length > 8 * 1024 * 1024) throw uerr_('The photo is too large: take it again');
  });
  return list;
}
function needShipmentPhoto_(code, photo) {
  if (!String(code || '').trim()) throw uerr_('Step 1: scan the shipment barcode first');
  if (!(Array.isArray(photo) ? photo : [photo]).some(function (p) { return /^data:image\/(jpeg|png|webp);base64,/.test(String(p || '')); })) throw uerr_('Step 2: take the shipment photo first');
  orderPhotos_(photo);
}
/** Saves the shipment photo of an order (after Shopify accepted the fulfillment). Never fails the action:
 *  a problem is reported back as photo: false. */
function saveOrderPhoto_(o) {
  try {
    const tn = String(o.tn), now = new Date(), user = Session.getActiveUser().getEmail() || 'app', photos = orderPhotos_(o.photo);
    if (!photos.length) return false;
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      photos.forEach(function (ph, i) {
        const mime = (/^data:(image\/\w+);/.exec(ph) || [])[1] || 'image/jpeg';
        const file = folder_().createFile(Utilities.newBlob(Utilities.base64Decode(String(ph).split(',')[1]), mime,
          tn.replace(/[^\w-]/g, '_') + '_' + Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss') + '_' + (i + 1) + '.jpg'));
        carrierCol_().appendRow([now, "'" + tn, file.getId(), file.getUrl(), sheetText_('Order ' + (o.order || '')), user, sheetText_(o.carrier)]);
      });
      if (o.carrier === 'Bosta') {                       // followed by the bulky check, like a Shipments photo
        const r = findRow_('Tracking', tn), t = sh_('Tracking');
        if (r) t.getRange(r, 3).setValue(Number(t.getRange(r, 3).getValue()) + photos.length);
        else t.appendRow(["'" + tn, now, photos.length, '', '', false]);
      }
    } finally { lock.releaseLock(); }
    logActivity_('Shipments', 'photo', tn, photos.length, { order: o.order || '', carrier: o.carrier });
    return true;
  } catch (e) { logError_('Shipments', 'order photo', e); return false; }
}

function fulfill_(items, notify, orderName, tracking, photo, carrier) {
  if (!items || !items.length) return { ok: false, error: 'No items' };
  // the waybill and the photo are optional in Fulfill (owner, 2026-11-28); a photo sent must be a real photo
  if (!orderPhotos_(photo).length) photo = null;    // checks each photo sent (up to 5)
  // a Bosta waybill scanned with the order: checked again here, so only a real Bosta number for this order is saved
  let track = null;
  carrier = String(carrier || '').trim().slice(0, 40);
  if (carrier) track = { company: carrier, number: String(tracking).trim().slice(0, 60) };   // another carrier: kept as typed
  else if (tracking) {
    const w = checkWaybill_(tracking, orderName);
    if (!w.bosta) throw uerr_(String(tracking) + ' is not a Bosta waybill');
    if (!w.matches) throw new Error('Waybill ' + w.tn + ' is for order ' + w.refOrder + ' in Bosta, not ' + orderName);
    track = { company: 'Bosta', number: w.tn };
    const url = bostaTrackingUrl_(w.tn);
    if (url) track.url = url;
  }

  const grouped = {};
  items.forEach(function (it) {
    (grouped[it.foId] = grouped[it.foId] || []).push({ id: it.foliId, quantity: it.qty });
  });
  const lineItemsByFulfillmentOrder = Object.keys(grouped).map(function (foId) {
    return { fulfillmentOrderId: foId, fulfillmentOrderLineItems: grouped[foId] };
  });

  const data = shopify_(
    `mutation($f: FulfillmentInput!) {
      fulfillmentCreate(fulfillment: $f) {
        fulfillment { id status }
        userErrors { field message }
      }
    }`,
    { f: Object.assign({ notifyCustomer: !!notify, lineItemsByFulfillmentOrder: lineItemsByFulfillmentOrder }, track ? { trackingInfo: track } : {}) }
  );

  const r = data.fulfillmentCreate;
  if (r.userErrors && r.userErrors.length) {
    return { ok: false, error: r.userErrors.map(function (u) { return u.message; }).join('; ') };
  }
  logActivity_('Orders', 'fulfill', orderName || '', items.reduce(function (t, i) { return t + (Number(i.qty) || 0); }, 0), track ? { tracking: track.number } : null);
  // the photo (and, for Bosta, the hourly bulky check) follows this shipment
  const saved = track && photo ? saveOrderPhoto_({ tn: track.number, photo: photo, order: orderName, carrier: carrier || 'Bosta' }) : false;
  const paid = markPaid_(r.fulfillment.id, orderName);
  return { ok: true, status: r.fulfillment.status, tracking: track ? track.number : '', photo: saved, paid: paid };
}
/* A fulfilled order is marked as paid at once (owner, 2027-01-02), and the payment is recorded as "manual", cash on
 * delivery orders too. Only when the whole order is fulfilled and money is still due; cancelled, refunded, voided and
 * card-authorized orders are left alone. */
const PAY_FIELDS = 'id name cancelledAt displayFulfillmentStatus displayFinancialStatus canMarkAsPaid';
function payDue_(o) {
  return !o.cancelledAt && o.displayFulfillmentStatus === 'FULFILLED' && !!o.canMarkAsPaid && ['PENDING', 'PARTIALLY_PAID'].indexOf(o.displayFinancialStatus) !== -1;
}
/** Records the payment; throws when the order is still not paid. "Mark as paid" (orderMarkAsPaid) keeps the order's own
 *  gateway ("Cash on Delivery (COD)"), so a manual payment is tried first: by the name "manual", then Shopify's default
 *  one. No `amount` is sent (only for Shopify Plus): Shopify takes what is due. "Mark as paid" is the last resort. */
function payOrder_(id) {
  const paid = function () {
    return shopify_('query PaidNow($id: ID!) { order(id: $id) { displayFinancialStatus } }', { id: id }).order.displayFinancialStatus === 'PAID';
  };
  const manual = ['manual', null];
  for (let i = 0; i < manual.length; i++) {
    let errs;
    try {
      errs = shopify_('mutation ManualPaid($id: ID!, $m: String) { orderCreateManualPayment(id: $id, paymentMethodName: $m) { userErrors { field message } } }',
        { id: id, m: manual[i] }).orderCreateManualPayment.userErrors;
    } catch (e) { errs = [{ message: e.message }]; }
    if (!errs.length || paid()) return;          // paid meanwhile (an answer lost, or the store's hourly Shopify Flow) is fine
  }
  const last = shopify_('mutation MarkPaid($input: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $input) { userErrors { field message } } }',
    { input: { id: id } }).orderMarkAsPaid.userErrors;
  if (last.length && !paid()) userErrors_(last);
}
/** After Fulfill. Returns true when the order is paid. The fulfillment is already made, so a problem here is only logged. */
function markPaid_(fulfillmentId, orderName) {
  try {
    const o = shopify_('query FulfilledOrder($id: ID!) { fulfillment(id: $id) { order { ' + PAY_FIELDS + ' } } }', { id: fulfillmentId }).fulfillment.order;
    if (o.displayFinancialStatus === 'PAID') return true;
    if (!payDue_(o)) return false;
    payOrder_(o.id);
    return true;
  } catch (e) {
    logError_('Orders', 'mark paid', new Error('Order ' + (orderName || '') + ' is fulfilled, but it was not marked as paid. Mark it as paid in Shopify. ' + e.message));
    return false;
  }
}
/** Once a day (21:00, from syncBosta): the same for orders of the last 3 days fulfilled outside the app (straight in Shopify).
 *  One request when there are none.
 *  One Errors line per run for the orders that failed. */
function markPaidSweep_() {
  const day = Utilities.formatDate(new Date(Date.now() - 3 * 864e5), 'UTC', 'yyyy-MM-dd');
  const list = shopify_('query UnpaidFulfilled($q: String!) { orders(first: 50, query: $q, sortKey: UPDATED_AT, reverse: true) { nodes { ' + PAY_FIELDS + ' } } }',
    { q: 'fulfillment_status:fulfilled AND (financial_status:pending OR financial_status:partially_paid) AND updated_at:>=' + day }).orders.nodes.filter(payDue_);
  const bad = [];
  let n = 0;
  list.forEach(function (o) { try { payOrder_(o.id); n++; } catch (e) { bad.push(o.name + ': ' + e.message); } });
  if (bad.length) throw new Error('Fulfilled, but not marked as paid. Mark them as paid in Shopify. ' + bad.join('; '));
  return n;
}

/** Returns: fulfilled items on an order that can still be returned. */
function getReturnable_(body) {
  const num = String(body.query || '').replace(/[^0-9a-z]/gi, '');
  if (!num) throw new Error('Missing order number');

  const found = shopify_(
    'query($q: String!) { orders(first: 1, query: $q) { nodes { id name } } }',
    { q: 'name:#' + num + ' OR name:' + num }
  );
  const order = found.orders.nodes[0];
  if (!order) throw new Error('Order ' + num + ' not found');

  const data = shopify_(
    'query($id: ID!) {' +
    '  returnableFulfillments(orderId: $id, first: 25) { nodes {' +
    '    fulfillment { location { id } }' +
    '    returnableFulfillmentLineItems(first: 100) { nodes {' +
    '      quantity' +
    '      fulfillmentLineItem { id lineItem { title sku image { url } variant { id barcode sku } } }' +
    '    } }' +
    '  } }' +
    '}',
    { id: order.id }
  );

  const items = [];
  data.returnableFulfillments.nodes.forEach(function (rf) {
    const locationId = rf.fulfillment && rf.fulfillment.location ? rf.fulfillment.location.id : '';
    rf.returnableFulfillmentLineItems.nodes.forEach(function (n) {
      if (!n.quantity) return;
      const li = n.fulfillmentLineItem.lineItem || {};
      const v = li.variant || {};
      items.push({
        fliId: n.fulfillmentLineItem.id,
        locationId: locationId,
        title: li.title || 'Item',
        sku: v.sku || li.sku || '',
        barcode: v.barcode || '',
        variantId: v.id || '',
        image: li.image ? li.image.url : '',
        need: n.quantity            // how many can be returned
      });
    });
  });

  addBarcodes_(items, body.fresh);
  return { ok: true, order: { id: order.id, name: order.name }, items: items };
}

/** Returns: creates the return in Shopify and ALWAYS restocks the items returned (owner, 2026-12-03). No refund is
 *  made here. A partial return is fine (only the items scanned). Damaged pieces (`damaged`) are NOT returned at all:
 *  left on the order as if they never came back, never restocked; the group is told (kind `returns`) with the
 *  optional photos (`damagedPhotos`, never required).
 *  requestId (the app sends the same one when the same return is sent again): the return is made once. A return whose
 *  answer was lost gives the same answer; one that stopped before restocking goes on from there. */
function processReturn_(body, from) {
  const items = (body.items || []).filter(function (i) { return i.fliId && i.qty > 0; });
  const damaged = (Array.isArray(body.damaged) ? body.damaged : []).map(function (i) {
    return i && { title: String(i.title || ''), sku: String(i.sku || ''), qty: Math.min(999, Math.floor(Number(i.qty) || 0)) };
  }).filter(function (i) { return i && i.qty > 0; }).slice(0, 100);
  if (!body.orderId || (!items.length && !damaged.length)) throw new Error('Nothing to return');
  const dmgPhotos = orderPhotos_(body.damagedPhotos || []);
  // not tied to a return shipment (owner, 2026-12-05): no shipment barcode / photo; those go to Return shipments
  const reason = body.reason || 'UNKNOWN';
  const orderName = String(body.orderName || '').slice(0, 40);
  const rid = /^[\w-]{8,80}$/.test(String(body.requestId || '')) ? String(body.requestId) : '';   // older app: none
  const cache = CacheService.getScriptCache(), key = 'ret_done_' + rid;
  const out = { ok: true, returnName: '', damaged: damaged.length, told: false };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const before = rid && cache.get(key);
    if (before) return JSON.parse(before);
    if (items.length) {
      out.returnName = returnMake_(body, items, reason, rid);
      logActivity_('Orders', 'return', out.returnName, items.reduce(function (t, i) { return t + (Number(i.qty) || 0); }, 0), { restock: true, reason: reason, damaged: damaged.length || undefined, from: from });
    }
    if (rid) cache.put(key, JSON.stringify(out), 6 * 3600);
  } finally { lock.releaseLock(); }
  if (damaged.length) {                         // told once, after the return is saved (only damaged pieces: no return in Shopify)
    out.told = returnDamaged_(orderName || out.returnName, damaged, dmgPhotos, out.returnName);
    logActivity_('Orders', 'damaged', orderName || out.returnName, damaged.reduce(function (t, i) { return t + Number(i.qty); }, 0), { photos: dmgPhotos.length });
    if (rid) cache.put(key, JSON.stringify(out), 6 * 3600);
  }
  return out;
}
/** Creates the return and restocks it; returns its name. The return is remembered by rid as soon as it exists. */
function returnMake_(body, items, reason, rid) {
  const cache = CacheService.getScriptCache(), key = 'ret_made_' + rid, was = rid && cache.get(key);
  let ret = was && shopify_('query ReturnWas($id: ID!) { return(id: $id) { id name reverseFulfillmentOrders(first: 10) { nodes {' +
    ' lineItems(first: 100) { nodes { id totalQuantity dispositions { quantity } fulfillmentLineItem { id } } } } } } }', { id: was }).return;
  if (!ret) {
    ret = returnCreate_(body, items, reason);
    if (rid) cache.put(key, ret.id, 6 * 3600);
  }
  try { returnRestock_(ret, items); }           // always restocked (owner, 2026-12-03: not a choice any more)
  catch (e) { throw new Error('Return ' + ret.name + ' was created, but restocking failed: ' + e.message); }   // it exists already, so say so
  return ret.name;
}
function returnCreate_(body, items, reason) {
  const created = shopify_(
    'mutation($input: ReturnInput!) {' +
    '  returnCreate(returnInput: $input) {' +
    '    return { id name reverseFulfillmentOrders(first: 10) { nodes {' +
    '      lineItems(first: 100) { nodes { id totalQuantity fulfillmentLineItem { id } } }' +
    '    } } }' +
    '    userErrors { field message }' +
    '  }' +
    '}',
    {
      input: {
        orderId: body.orderId,
        notifyCustomer: !!body.notify,
        returnLineItems: items.map(function (i) {
          // returnReason still works in 2026-10 (deprecated); the note keeps the reason readable if it is removed later
          return { fulfillmentLineItemId: i.fliId, quantity: Number(i.qty), returnReason: reason, returnReasonNote: 'Reason: ' + reason };
        })
      }
    }
  );
  userErrors_(created.returnCreate.userErrors);
  return created.returnCreate.return;
}
/** Puts the pieces of a return back into stock (only those not put back yet, when it is tried again). */
function returnRestock_(ret, items) {
  const locByFli = {}, inputs = [];
  items.forEach(function (i) { locByFli[i.fliId] = i.locationId; });
  let fallbackLoc = null;
  ret.reverseFulfillmentOrders.nodes.forEach(function (rfo) {
    rfo.lineItems.nodes.forEach(function (li) {
      const left = li.totalQuantity - (li.dispositions || []).reduce(function (t, d) { return t + d.quantity; }, 0);
      if (left < 1) return;
      const loc = li.fulfillmentLineItem && locByFli[li.fulfillmentLineItem.id];
      inputs.push({
        reverseFulfillmentOrderLineItemId: li.id,
        quantity: left,
        dispositionType: 'RESTOCKED',
        locationId: loc || fallbackLoc || (fallbackLoc = defaultLocation_())
      });
    });
  });
  if (!inputs.length) return;
  const disp = shopify_(
    'mutation($d: [ReverseFulfillmentOrderDisposeInput!]!) {' +
    '  reverseFulfillmentOrderDispose(dispositionInputs: $d) { userErrors { field message } }' +
    '}',
    { d: inputs }
  );
  userErrors_(disp.reverseFulfillmentOrderDispose.userErrors);
}

/** Damaged pieces in a return shipment: told in the group (kind `returns`), with the photos when taken. Never fails
 *  the return. */
function returnDamaged_(orderName, damaged, photos, returnName) {
  try {
    const off = String(P.getProperty('TELEGRAM_OFF') || '').toLowerCase().split(/[\s,]+/);
    if (off.indexOf('returns') !== -1) return false;
    const lines = damaged.map(function (i) {
      const sku = String(i.sku || '').slice(0, 60);
      return '• ' + Number(i.qty) + ' × ' + String(i.title || 'منتج').slice(0, 120) + (sku ? ' (SKU ' + sku + ')' : '');
    });
    const text = '⚠️ قطع تالفة في مرتجع الطلب ' + (orderName || '') + '\n' + lines.join('\n') +
      '\nلم تُرتجع ولم تُضف إلى المخزون، وتبقى على الطلب.' +
      (returnName ? '\nالمرتجع: ' + returnName + ' (القطع السليمة فقط)' : '\nلا مرتجع في Shopify: كل القطع العائدة تالفة.') +
      (photos.length ? '' : '\n(بدون صور)');
    if (!photos.length) return tgSend_(text);
    const blobs = photos.map(function (d, k) {
      const mime = (/^data:(image\/\w+);/.exec(d) || [])[1] || 'image/jpeg';
      return Utilities.newBlob(Utilities.base64Decode(String(d).split(',')[1]), mime, 'damaged_' + (k + 1) + '.jpg');
    });
    if (text.length > 1000) { tgSend_(text); return tgGroupPhotos_(blobs, '📷 القطع التالفة — ' + (orderName || '')); }
    return tgGroupPhotos_(blobs, text);
  } catch (e) { console.error('damaged notice', e.message); return false; }
}

function defaultLocation_() {
  const id = P.getProperty('SHOPIFY_LOCATION_ID');
  if (id) return id;
  const d = shopify_('{ locations(first: 1) { nodes { id } } }');
  if (!d.locations.nodes.length) throw new Error('No Shopify location found for restocking');
  return d.locations.nodes[0].id;
}

/* =====================================================================================
 * Orders: receiving stock from suppliers (Shopify purchase orders)
 *
 * A purchase order (PO) that is ORDERED has one or more inventory transfers; the goods arrive on
 * the transfers' shipments. Receiving = inventoryShipmentReceive on those shipment lines (ACCEPTED),
 * which adds the stock at the PO's destination location. Anything not scanned stays open on the PO.
 * If a transfer has no shipment yet, one is created for exactly what was scanned, then received.
 * Needs API 2026-10 or later (purchase orders became readable there).
 * ===================================================================================== */

const RECEIVE_API = '2026-10';
// Item metafields shown (and editable) in Receive: bin location on the variant and on the product,
// expiry date on the product. Each is "namespace.key"; defaults below (they match the store's
// definitions), change with the Script Properties named here.
const ITEM_META = {
  // the expiry date can be edited anywhere; bin locations only in Receive (Purchase orders tab) and Check (owner, 2026-12-04)
  binVariant: { prop: 'BIN_VARIANT_METAFIELD',    def: 'custom.bin_location', owner: 'variant', alias: 'vBin', type: 'single_line_text_field', editable: ['receive', 'check'], label: 'Variant bin' },
  binProduct: { prop: 'BIN_PRODUCT_METAFIELD',    def: 'custom.bin_location', owner: 'product', alias: 'pBin', type: 'single_line_text_field', editable: ['receive', 'check'], label: 'Product bin' },
  expProduct: { prop: 'EXPIRY_METAFIELD',         def: 'custom.expiry_date',  owner: 'product', alias: 'pExp', type: 'date', editable: true, label: 'Expiry date' },
  // the expiry date of the batch before the current one (stock of both can be on the shelf): shown, never edited from
  // the app (owner, 2026-12-04: locked in Check and Purchase orders; edit it in Shopify)
  expPrevProduct: { prop: 'EXPIRY_PREV_METAFIELD', def: 'custom.expiry_date_of_previous_batch', owner: 'product', alias: 'pExpPrev', type: 'date', editable: false, label: 'Expiry date of previous batch' }
};
function metaKey_(name) {
  const f = ITEM_META[name];
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(P.getProperty(f.prop) || f.def);
  if (!m) throw new Error(f.prop + ' must look like ' + f.def);
  return { namespace: m[1], key: m[2] };
}
function metaQuery_(owner) {   // "vBin: metafield(...) { value type } vExp: ..." for the variant or the product
  return Object.keys(ITEM_META).filter(function (n) { return ITEM_META[n].owner === owner; }).map(function (n) {
    const k = metaKey_(n);
    return ITEM_META[n].alias + ': metafield(namespace: "' + k.namespace + '", key: "' + k.key + '") { value type }';
  }).join(' ');
}
function poItemFields_() {
  // image: the variant's own picture, else the product's main picture
  const img = 'preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } }';
  return 'inventoryItem { id sku measurement { weight { unit value } } variants(first: 1) { nodes { id displayName barcode sku ' + metaQuery_('variant') +
    ' media(first: 1) { nodes { ' + img + ' } }' +
    ' product { id ' + metaQuery_('product') + ' featuredMedia { ' + img + ' } } } } }';
}
function metaValues_(variant) {
  const out = {};
  Object.keys(ITEM_META).forEach(function (n) {
    const f = ITEM_META[n], host = f.owner === 'variant' ? variant : (variant && variant.product);
    out[n] = binValue_(host && host[f.alias]);
  });
  return out;
}

function poItem_(inv, extra) {
  const v = (inv && inv.variants && inv.variants.nodes[0]) || {};
  return Object.assign({
    title: v.displayName || 'Item', sku: v.sku || (inv && inv.sku) || '', barcode: v.barcode || '', image: mediaUrl_(v),
    variantId: v.id || '', productId: (v.product && v.product.id) || '', inventoryItemId: (inv && inv.id) || '',
    weightKg: weightKg_(inv && inv.measurement)
  }, metaValues_(v), extra);
}
/** Weight of one unit in kg (Shopify: inventoryItem.measurement.weight), or null when it is not set (or 0). */
function weightKg_(m) {
  const w = m && m.weight, v = w ? Number(w.value) : 0;
  if (!w || !(v > 0)) return null;
  const k = { GRAMS: 0.001, KILOGRAMS: 1, OUNCES: 0.028349523125, POUNDS: 0.45359237 }[w.unit];
  return k ? Math.round(v * k * 100000) / 100000 : null;
}
function mediaUrl_(v) {
  const pick = function (m) { return m && m.preview && m.preview.image && m.preview.image.url || ''; };
  return pick(v.media && v.media.nodes && v.media.nodes[0]) || pick(v.product && v.product.featuredMedia);
}
// Metafield values come as text; list-type metafields come as JSON arrays: show them comma-separated
function binValue_(mf) {
  if (!mf || mf.value == null) return '';
  const v = String(mf.value);
  try { const j = JSON.parse(v); if (Array.isArray(j)) return j.join(', '); } catch (e) {}
  return v;
}

/** Saves the bin locations and expiry dates of one item (body.values). Bins only with where 'receive' / 'check'.
 *  An empty value removes the metafield. Uses the type of the store's metafield definition when there is one. */
function setItemMeta_(body) {
  if (!body.variantId) throw new Error('Missing item');
  const vals = body.values || {};
  const cur = shopifyAt_(RECEIVE_API, 'query($id: ID!) { productVariant(id: $id) { id ' + metaQuery_('variant') +
    ' product { id ' + metaQuery_('product') + ' } } }', { id: body.variantId }).productVariant;
  if (!cur) throw new Error('Item not found in Shopify');
  const sets = [], dels = [], changes = [];
  Object.keys(ITEM_META).forEach(function (n) {
    if (!Object.prototype.hasOwnProperty.call(vals, n)) return;
    const ed = ITEM_META[n].editable;
    if (!ed || (ed !== true && ed.indexOf(String(body.where || '')) < 0)) return;   // bin locations: only from Receive and Check
    const f = ITEM_META[n], k = metaKey_(n), host = f.owner === 'variant' ? cur : cur.product;
    const existing = host[f.alias], v = String(vals[n] == null ? '' : vals[n]).trim();
    if (v === binValue_(existing)) return;                        // unchanged
    changes.push({ field: f.label, from: binValue_(existing), to: v });
    if (!v) { if (existing) dels.push({ ownerId: host.id, namespace: k.namespace, key: k.key }); return; }
    const type = (existing && existing.type) || metaDefType_(f.owner, k) || f.type;
    let value = v;
    if (/^list\./.test(type)) value = JSON.stringify(v.split(',').map(function (x) { return x.trim(); }).filter(Boolean));
    if (type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(f.label + ' must be a date (YYYY-MM-DD)');
    sets.push({ ownerId: host.id, namespace: k.namespace, key: k.key, type: type, value: value });
  });
  if (sets.length) {
    const r = shopifyAt_(RECEIVE_API, 'mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { key } userErrors { field message } } }', { m: sets });
    userErrors_(r.metafieldsSet.userErrors);
  }
  if (dels.length) {
    const r = shopifyAt_(RECEIVE_API, 'mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }', { m: dels });
    userErrors_(r.metafieldsDelete.userErrors);
  }
  const now = shopifyAt_(RECEIVE_API, 'query($id: ID!) { productVariant(id: $id) { id ' + metaQuery_('variant') +
    ' product { id ' + metaQuery_('product') + ' } } }', { id: body.variantId }).productVariant;
  if (changes.length) logEdits_(body, changes);
  return { ok: true, values: metaValues_(now), changed: sets.length + dels.length };
}

/* Change log of bin locations and expiry dates edited from the app: one row per changed value, with the old and the
 * new value (sheet "Edits", kept like the other logs). */
const EDITS_HEAD = ['Time', 'Where', 'Product', 'SKU', 'Field', 'Old value', 'New value'];
function logEdits_(body, changes) {
  try {
    const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
    let s = ss.getSheetByName('Edits');
    if (!s) { s = ss.insertSheet('Edits'); s.appendRow(EDITS_HEAD); s.setFrozenRows(1); }
    const where = body.where === 'receive' ? 'Purchase orders' + (body.po ? ' ' + String(body.po).slice(0, 30) : '') : body.where === 'check' ? 'Check' : 'App';
    const now = new Date(), txt = function (v) { return "'" + String(v == null ? '' : v).slice(0, 200); };
    const rows = changes.map(function (c) { return [now, where, txt(body.title || ''), txt(body.sku || ''), c.field, txt(c.from), txt(c.to)]; });
    s.getRange(s.getLastRow() + 1, 1, rows.length, EDITS_HEAD.length).setValues(rows);
  } catch (e) { console.error('logEdits_', e.message); }
}
// Type of the store's metafield definition (e.g. "date", "single_line_text_field", "list.single_line_text_field")
function metaDefType_(owner, k) {
  const d = shopifyAt_(RECEIVE_API, 'query($o: MetafieldOwnerType!, $ns: String!, $key: String!) {' +
    ' metafieldDefinitions(first: 1, ownerType: $o, namespace: $ns, key: $key) { nodes { type { name } } } }',
    { o: owner === 'variant' ? 'PRODUCTVARIANT' : 'PRODUCT', ns: k.namespace, key: k.key });
  const n = d.metafieldDefinitions.nodes[0];
  return n ? n.type.name : '';
}
/** Every barcode of a variant (Shopify 2026 allows several; `barcode` is the first), first one first, no repeats. */
function barcodes_(v) {
  if (!v) return [];
  return [v.barcode].concat(((v.barcodes && v.barcodes.nodes) || []).map(function (b) { return b && b.value; }))
    .map(function (b) { return String(b || '').trim(); }).filter(function (b, i, a) { return b && a.indexOf(b) === i; });
}
/* Barcodes are remembered for 2 hours (owner, 2026-12-24: fewer requests). Only the barcode list: stock, orders and weights
 * are always read live. A remembered list is not used when the variant's first barcode changed, it is dropped when the app
 * adds a barcode, and a scan that matches nothing asks Shopify again (`itemCodes`). */
const BARCODE_CACHE_SECONDS = 2 * 60 * 60;
/** A scan matched no item: these variants' barcodes, read from Shopify now. */
function itemCodes_(r) {
  const items = (Array.isArray(r.variantIds) ? r.variantIds : []).slice(0, 250)
    .filter(function (id) { return /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(String(id)); }).map(function (id) { return { variantId: String(id) }; });
  addBarcodes_(items, true);
  return { ok: true, items: items };
}
/** Adds `barcodes` (all of the variant's barcodes) to items that have a variantId. Asked separately, 50 variants at a
 *  time, so the big order / purchase order queries stay under Shopify's query-cost limit. If it fails, scanning still
 *  works with the first barcode. */
function addBarcodes_(items, fresh) {
  const cache = CacheService.getScriptCache(), by = {}, first = {};
  items.forEach(function (i) { if (i.variantId) first[i.variantId] = i.barcode; });
  const ids = items.map(function (i) { return i.variantId; }).filter(function (id, k, a) { return id && a.indexOf(id) === k; })
    .filter(function (id) {
      if (fresh) return true;
      let hit = null;
      try { hit = JSON.parse(cache.get('bc_' + id) || 'null'); } catch (e) {}
      if (!hit || (first[id] && hit[0] !== String(first[id]).trim())) return true;
      by[id] = hit;
      return false;
    });
  try {
    for (let k = 0; k < ids.length; k += 50) {
      shopifyAt_(RECEIVE_API, 'query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id barcode barcodes(first: 10) { nodes { value } } } } }',
        { ids: ids.slice(k, k + 50) }).nodes.forEach(function (n) {
          if (!n || !n.id) return;
          by[n.id] = barcodes_(n);
          if (by[n.id].length) cache.put('bc_' + n.id, JSON.stringify(by[n.id]), BARCODE_CACHE_SECONDS);
          else cache.remove('bc_' + n.id);
        });
    }
  } catch (e) { console.warn('addBarcodes_', e.message); }
  items.forEach(function (i) { i.barcodes = by[i.variantId] || (i.barcode ? [i.barcode] : []); });
  return items;
}
function digits_(s) { return String(s || '').replace(/\D/g, ''); }

/** All ORDERED purchase orders, page by page (Shopify lists them oldest first and has no sort option). */
function allPOs_(fields, pageSize, maxPages) {
  const out = [];
  let after = null;
  for (let page = 0; page < maxPages; page++) {
    const d = shopifyAt_(RECEIVE_API,
      'query($after: String) { inventoryPurchaseOrders(first: ' + pageSize + ', after: $after, query: "status:ORDERED") {' +
      ' nodes { ' + fields + ' } pageInfo { hasNextPage endCursor } } }', { after: after }).inventoryPurchaseOrders;
    Array.prototype.push.apply(out, d.nodes);
    if (!d.pageInfo || !d.pageInfo.hasNextPage) break;
    after = d.pageInfo.endCursor;
  }
  return out;
}

/** Purchase orders still waiting for stock (status ORDERED, not fully received), newest first. */
/* Purchase orders removed from the app's list ("Remove"): Shopify has no way to delete a purchase order through its
 * API, so the app only hides it, on every phone. It stays in Shopify unchanged, can still be opened by its number,
 * and "Show hidden" brings it back. */
const HIDDEN_PO_SHEET = 'HiddenPOs';
function hiddenPOSheet_() {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(HIDDEN_PO_SHEET);
  if (!s) { s = ss.insertSheet(HIDDEN_PO_SHEET); s.appendRow(['Id', 'Name', 'HiddenAt']); s.setFrozenRows(1); }
  return s;
}
function hiddenPOs_() {
  const s = hiddenPOSheet_(), n = s.getLastRow(), out = {};
  if (n < 2) return out;
  s.getRange(2, 1, n - 1, 1).getValues().forEach(function (r) { if (r[0]) out[String(r[0])] = 1; });
  return out;
}
function setPOHidden_(r) {
  const id = String((r && r.id) || ''), name = String((r && r.name) || '').slice(0, 50), hide = r.hidden !== false;
  if (!/^gid:\/\/shopify\/[A-Za-z]*PurchaseOrder\/\d+$/.test(id)) throw new Error('Unknown purchase order');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = hiddenPOSheet_(), n = s.getLastRow(), col = n > 1 ? s.getRange(2, 1, n - 1, 1).getValues() : [];
    for (let i = col.length - 1; i >= 0; i--) if (String(col[i][0]) === id) deleteDataRows_(s, i + 2, 1);
    if (hide) s.appendRow([id, "'" + name, new Date()]);
  } finally { lock.releaseLock(); }
  logActivity_('Orders', hide ? 'remove PO' : 'show PO', name || id, 0);
  return { ok: true, id: id, hidden: hide };
}

function listPOs_() {
  const hidden = hiddenPOs_();
  const nodes = allPOs_('id name orderedAt dateCreated origin { supplierName } destination { name }' +
    ' transfers(first: 3) { nodes { totalQuantity receivedQuantity } }', 100, 10);
  const orders = nodes.map(function (po) {
    const total = po.transfers.nodes.reduce(function (s, t) { return s + t.totalQuantity; }, 0);
    const received = po.transfers.nodes.reduce(function (s, t) { return s + t.receivedQuantity; }, 0);
    return {
      id: po.id, name: po.name, status: 'ORDERED',
      customer: po.origin && po.origin.supplierName || '',      // shown where the customer is for orders
      city: po.destination && po.destination.name || '',
      createdAt: po.orderedAt || po.dateCreated,
      qty: Math.max(0, total - received),
      hidden: !!hidden[po.id]
    };
  }).filter(function (po) { return po.qty > 0; })
    .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); }); // newest first
  return { ok: true, orders: orders };
}

/** One purchase order with everything still to receive, line by line. */
function getPO_(body) {
  const q = String(body.query || '').trim().toUpperCase(), num = digits_(q);
  if (!num) throw new Error('Enter a purchase order number');
  const list = allPOs_('id name', 250, 20);
  const found = list.filter(function (po) { return po.name.toUpperCase() === q; })[0] ||
                list.filter(function (po) { return digits_(po.name) === num; })[0];
  if (!found) throw uerr_('Purchase order ' + q + ' not found (or not marked as ordered)');

  const po = shopifyAt_(RECEIVE_API,
    'query($id: ID!) { inventoryPurchaseOrder(id: $id) { id name origin { supplierName } destination { name location { id } }' +
    '  transfers(first: 5) { nodes { id status shipments(first: 10) { nodes { id status } } } }' +
    '} }', { id: found.id }).inventoryPurchaseOrder;

  const items = [];
  po.transfers.nodes.forEach(function (t) {
    // DRAFT shipments count too: they are marked in transit when received (no second shipment is created)
    const open = t.shipments.nodes.filter(function (sh) { return sh.status === 'IN_TRANSIT' || sh.status === 'PARTIALLY_RECEIVED' || sh.status === 'DRAFT'; });
    open.forEach(function (sh) {
      const lines = shopifyAt_(RECEIVE_API,
        'query($id: ID!) { inventoryShipment(id: $id) { lineItems(first: 250) { nodes { id unreceivedQuantity ' + poItemFields_() + ' } } } }',
        { id: sh.id }).inventoryShipment.lineItems.nodes;
      lines.forEach(function (l) {
        if (l.unreceivedQuantity > 0) items.push(poItem_(l.inventoryItem, { shipmentId: sh.id, sliId: l.id, need: l.unreceivedQuantity, draft: sh.status === 'DRAFT' }));
      });
    });
    if (!open.length && t.status !== 'TRANSFERRED' && t.status !== 'CANCELED') {
      // No incoming shipment yet: offer what has not been shipped; a shipment is created when receiving
      const lines = shopifyAt_(RECEIVE_API,
        'query($id: ID!) { inventoryTransfer(id: $id) { lineItems(first: 250) { nodes { shippableQuantity ' + poItemFields_() + ' } } } }',
        { id: t.id }).inventoryTransfer.lineItems.nodes;
      lines.forEach(function (l) {
        if (l.shippableQuantity > 0 && l.inventoryItem) items.push(poItem_(l.inventoryItem, { transferId: t.id, inventoryItemId: l.inventoryItem.id, need: l.shippableQuantity }));
      });
    }
  });
  if (!items.length) throw uerr_('Purchase order ' + po.name + ' has nothing left to receive');
  addBarcodes_(items, body.fresh);
  return {
    ok: true,
    order: { id: po.id, name: po.name, supplier: po.origin && po.origin.supplierName || '', location: po.destination && po.destination.name || '',
      locationId: po.destination && po.destination.location && po.destination.location.id || '' },
    items: items
  };
}

/** Receives a purchase order's items. Per item: qty = units accepted into stock (may be MORE than expected),
 *  rejected / canceled = units refused or not coming, need = units expected on that line.
 *  Up to `need`: accepted / rejected / canceled are recorded on the shipment (inventoryShipmentReceive).
 *  Above `need`: the extra accepted units are added to stock at the PO's location (inventoryAdjustQuantities,
 *  reason "received"). requestId makes a repeated tap safe (Shopify idempotency keys; a finished receive sent again gives
 *  the same answer). When it stops half way, what was recorded is still logged, counted in the bonus and told to the
 *  group (receiveFinish_); the same request sent again then counts only the rest. */
function receivePO_(body) {
  const items = (body.items || []).map(function (i) {
    const need = Math.max(0, Number(i.need) || 0), qty = Math.max(0, Number(i.qty) || 0);
    const rej = Math.max(0, Number(i.rejected) || 0), can = Math.max(0, Number(i.canceled) || 0);
    if (rej + can > need) throw new Error('Too many rejected / cancelled for one item (more than expected)');
    const acc = Math.min(qty, need - rej - can);     // what fits on the purchase order line; the rest is extra
    return { i: i, acc: acc, rej: rej, can: can, extra: qty - acc };
  }).filter(function (x) { return x.acc + x.rej + x.can + x.extra > 0; });
  if (!items.length) throw new Error('Nothing to receive');
  const rid = String(body.requestId || Utilities.getUuid());
  const cache = CacheService.getScriptCache(), doneKey = 'rcv_done_' + rid, partKey = 'rcv_part_' + rid;
  const before = cache.get(doneKey);
  if (before) return JSON.parse(before);
  const lines = function (id, x) {   // receive entries for one shipment line
    const out = [];
    byLine[id] = x;
    if (x.acc) out.push({ shipmentLineItemId: id, quantity: x.acc, reason: 'ACCEPTED' });
    if (x.rej) out.push({ shipmentLineItemId: id, quantity: x.rej, reason: 'REJECTED' });
    if (x.can) out.push({ shipmentLineItemId: id, quantity: x.can, reason: 'CANCELED' });
    return out;
  };
  const byShip = {}, byTransfer = {}, extras = [], byLine = {};
  items.forEach(function (x) {
    const i = x.i;
    if (x.extra) {
      if (!body.locationId || !i.inventoryItemId) throw new Error('Cannot add extra units: the purchase order has no location');
      extras.push({ inventoryItemId: i.inventoryItemId, delta: x.extra });
    }
    if (!(x.acc + x.rej + x.can)) return;
    if (i.shipmentId && i.sliId) byShip[i.shipmentId] = (byShip[i.shipmentId] || []).concat(lines(i.sliId, x));
    else if (i.transferId && i.inventoryItemId) (byTransfer[i.transferId] = byTransfer[i.transferId] || []).push(x);
  });

  let step = 0;
  try {
    // Transfers without a shipment yet: create one for exactly what is handled now, then receive it
    Object.keys(byTransfer).forEach(function (tid) {
      const xs = byTransfer[tid];
      const c = shopifyAt_(RECEIVE_API,
        'mutation($input: InventoryShipmentCreateInput!, $key: String!) {' +
        '  inventoryShipmentCreateInTransit(input: $input) @idempotent(key: $key) {' +
        '    inventoryShipment { id lineItems(first: 250) { nodes { id quantity inventoryItem { id } } } }' +
        '    userErrors { field message }' +
        '  }' +
        '}', { input: { movementId: tid, lineItems: xs.map(function (x) { return { inventoryItemId: x.i.inventoryItemId, quantity: x.acc + x.rej + x.can }; }) },
               key: rid + '-t' + (step++) });
      userErrors_(c.inventoryShipmentCreateInTransit.userErrors);
      const sh = c.inventoryShipmentCreateInTransit.inventoryShipment;
      xs.forEach(function (x) {
        const l = sh.lineItems.nodes.filter(function (n) { return n.inventoryItem && n.inventoryItem.id === x.i.inventoryItemId; })[0];
        if (l) byShip[sh.id] = (byShip[sh.id] || []).concat(lines(l.id, x));
      });
    });
    // Draft shipments must be in transit before they can be received
    const drafts = {};
    items.forEach(function (x) { if (x.i.draft && x.i.shipmentId) drafts[x.i.shipmentId] = 1; });
    Object.keys(drafts).forEach(function (sid) {
      const m = shopifyAt_(RECEIVE_API,
        'mutation($id: ID!, $key: String!) { inventoryShipmentMarkInTransit(id: $id) @idempotent(key: $key) {' +
        ' inventoryShipment { id status } userErrors { field message } } }', { id: sid, key: rid + '-m' + sid.split('/').pop() });
      userErrors_(m.inventoryShipmentMarkInTransit.userErrors);
    });
    Object.keys(byShip).forEach(function (sid) {
      const res = shopifyAt_(RECEIVE_API,
        'mutation($id: ID!, $li: [InventoryShipmentReceiveItemInput!], $key: String!) {' +
        '  inventoryShipmentReceive(id: $id, lineItems: $li) @idempotent(key: $key) {' +
        '    inventoryShipment { id status }' +
        '    userErrors { field message }' +
        '  }' +
        '}', { id: sid, li: byShip[sid], key: rid + '-s' + (step++) });
      userErrors_(res.inventoryShipmentReceive.userErrors);
      byShip[sid].forEach(function (l) { const x = byLine[l.shipmentLineItemId]; x.got = { acc: x.acc, rej: x.rej, can: x.can }; });
    });
    // Units beyond what the purchase order expected: add them to stock at the PO's location
    if (extras.length) {
      const a = shopifyAt_(RECEIVE_API,
        'mutation($input: InventoryAdjustQuantitiesInput!, $key: String!) {' +
        '  inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {' +
        '    inventoryAdjustmentGroup { id }' +
        '    userErrors { field message }' +
        '  }' +
        '}', { input: { name: 'available', reason: 'received',
                 referenceDocumentUri: 'petfriend://purchase-order/' + encodeURIComponent(String(body.poName || 'PO')),
                 changes: extras.map(function (e) { return { inventoryItemId: e.inventoryItemId, locationId: body.locationId, delta: e.delta, changeFromQuantity: null }; }) },
               key: rid + '-x' });
      userErrors_(a.inventoryAdjustQuantities.userErrors);
      items.forEach(function (x) { x.gotExtra = x.extra; });
    }
  } catch (e) {
    const n = items.reduce(function (t, x) { return t + (x.got ? x.got.acc + x.got.rej + x.got.can : 0); }, 0);
    if (!n) throw e;
    receiveFinish_(body, items, rid, partKey);
    throw new Error(n + ' items were recorded, then it stopped: ' + e.message + '. Load the purchase order again to see what is left.');
  }
  const out = receiveFinish_(body, items, rid, partKey);
  cache.put(doneKey, JSON.stringify(out), 6 * 3600);
  return out;
}
/** After a receive, or the part of it that was recorded before it stopped: Activity, running total, bonus and the group.
 *  What an earlier try of the same request already counted (partKey) is left out. */
function receiveFinish_(body, all, rid, partKey) {
  const cache = CacheService.getScriptCache(), was = JSON.parse(cache.get(partKey) || '[]'), again = was.length > 0;
  const now = all.map(function (x) { const g = x.got || { acc: 0, rej: 0, can: 0 }; return [g.acc, g.rej, g.can, x.gotExtra || 0]; });
  cache.put(partKey, JSON.stringify(now), 6 * 3600);
  const items = now.map(function (n, k) {
    const w = was[k] || [0, 0, 0, 0];
    return { i: all[k].i, acc: n[0] - w[0], rej: n[1] - w[1], can: n[2] - w[2], extra: n[3] - w[3] };
  });
  const units = now.reduce(function (t, n) { return t + n[0] + n[1] + n[2] + n[3]; }, 0);      // grows with each part: its own bonus row
  const add = function (k) { return items.reduce(function (t, x) { return t + x[k]; }, 0); };
  const done = { accepted: add('acc'), rejected: add('rej'), canceled: add('can'), extra: add('extra') };
  const sum = receivedSummary_(items), poName = String(body.poName || '').slice(0, 50);
  logActivity_('Orders', 'receive', poName, done.accepted + done.extra, { extra: done.extra, rejected: done.rejected, canceled: done.canceled,
    products: sum.products, weightKg: sum.weightKg, noWeight: sum.noWeight });
  const out = { ok: true, received: done.accepted + done.extra, accepted: done.accepted, extra: done.extra, rejected: done.rejected, canceled: done.canceled,
    products: sum.products, weightKg: sum.weightKg, noWeight: sum.noWeight };
  if (poName) { try { out.total = poReceivedTotal_(poName); } catch (e) { console.warn('poReceivedTotal_', e.message); } }
  if (sum.bonus && sum.bonus.pieces) {           // unloading bonus (owner, 2026-12-16): worked out at once
    out.bonus = { amount: sum.bonus.bonus, kg: sum.bonus.kg, packs: sum.bonus.packs, small: sum.bonus.small, noWeight: sum.bonus.noWeight };
    try { out.bonus.month = bonusRecord_(poName, String(body.supplier || '').slice(0, 80), sum.bonus, again ? rid + '-' + units : rid); }
    catch (e) { console.warn('bonusRecord_', e.message); logError_('Orders', 'bonus', e); }
  }
  receiveNotify_(poName, String(body.supplier || '').slice(0, 80), out);
  return out;
}
/* Everything received so far from one purchase order (owner, 2026-12-16), added up from the Activity log ("receive"
 * lines of that PO, this one included; kept 60 days): receives, pieces, kg. weightKg is null when no receive had
 * weights; partial = some receive had no weights from Shopify (its pieces are not in the kg). */
function poReceivedTotal_(poName) {
  const s = logSheet_('Activity'), n = s.getLastRow(), t = { receives: 0, pieces: 0, weightKg: null, noWeight: 0, partial: false };
  if (n < 2) return t;
  let kg = 0, anyKg = false;
  s.getRange(2, 3, n - 1, 4).getValues().forEach(function (r) {
    if (r[0] !== 'receive' || String(r[1]).replace(/^'/, '') !== poName) return;
    let d = {};
    try { d = JSON.parse(String(r[3] || '{}').replace(/^'/, '')) || {}; } catch (e) { d = {}; }
    const q = Number(r[2]) || 0;
    if (!q) return;                                  // only rejected / cancelled: nothing came into stock
    t.receives++; t.pieces += q;
    if (d.weightKg == null) t.partial = true;
    else { anyKg = true; kg += Number(d.weightKg) || 0; t.noWeight += Number(d.noWeight) || 0; }
  });
  t.weightKg = anyKg ? Math.round(kg * 1000) / 1000 : null;
  return t;
}
function kgAr_(kg) {
  if (kg == null) return 'غير معروف (تعذرت قراءة الأوزان من شوبيفاي)';
  if (kg < 1) return Math.round(kg * 1000) + ' جم';
  return (Math.round(kg * 100) / 100) + ' كجم';
}
/* Telegram (kind `receive`, owner 2026-12-16): after each receive, the pieces received into stock and their total
 * weight, + what came from the same PO so far when it was received more than once. Never fails the receive. */
function receiveNotify_(poName, supplier, d) {
  try {
    if (!d.received && !d.rejected && !d.canceled) return;
    const L = ['📦 استلام أمر الشراء ' + (poName || '')];
    if (supplier) L.push('المورد: ' + supplier);
    L.push('عدد القطع المستلمة: ' + (d.received || 0) + (d.extra ? ' (منها ' + d.extra + ' زيادة على المطلوب)' : ''));
    if (d.products) L.push('عدد الأصناف: ' + d.products);
    if (d.received) L.push('الوزن الإجمالي: ' + kgAr_(d.weightKg));
    if (d.received && d.weightKg != null && d.noWeight) L.push('⚠️ ' + d.noWeight + ' قطعة بلا وزن في شوبيفاي (لم تُحسب في الوزن)');
    if (d.rejected) L.push('المرفوض: ' + d.rejected);
    if (d.canceled) L.push('الملغى: ' + d.canceled);
    const b = d.bonus;
    if (b) {
      L.push('', '💰 بونص التعتيق لهذا الاستلام: ' + b.amount + ' جنيه (' + kgAr_(b.kg) + '، ' + b.packs + ' عبوة كبيرة' +
        (b.small ? '، ' + b.small + ' قطعة صغيرة أو علب لا تدخل في العدد' : '') + ')');
      if (b.month != null) L.push('مجموع بونص التعتيق هذا الشهر: ' + b.month + ' جنيه');
      if (b.noWeight) L.push('⚠️ ' + b.noWeight + ' قطعة بلا وزن لم تُحسب في البونص');
    } else if (d.received && d.weightKg == null) L.push('', '⚠️ تعذر حساب بونص التعتيق (لم تُقرأ الأوزان من شوبيفاي)');
    const t = d.total;
    if (t && t.receives > 1) L.push('', 'الإجمالي المستلم من هذا الأمر حتى الآن (' + t.receives + ' مرات): ' + t.pieces + ' قطعة، ' + kgAr_(t.weightKg) +
      (t.partial ? ' (بعض الاستلامات بلا أوزان)' : ''));
    tgNotify_('receive', L.join('\n'));
  } catch (e) { console.warn('receiveNotify_', e.message); }
}
/* After each receive (owner, 2026-12-02): the total weight and the number of items received into stock from the
 * purchase order this time (accepted + extra; rejected / cancelled not counted). Weights are read fresh from Shopify
 * (inventoryItem.measurement.weight, per unit); units of items without a weight are counted in noWeight. A failure
 * never fails the receive: weightKg is null then. */
function receivedSummary_(items) {
  const units = {};
  items.forEach(function (x) {
    const n = x.acc + x.extra, id = String(x.i.inventoryItemId || '');
    if (n > 0) units[id || ('?' + Object.keys(units).length)] = (units[id] || 0) + n;
  });
  const ids = Object.keys(units).filter(function (id) { return id.charAt(0) !== '?'; });
  const info = {};
  let failed = false;
  try {
    for (let k = 0; k < ids.length; k += 100) {
      shopifyAt_(RECEIVE_API, 'query($ids: [ID!]!) { nodes(ids: $ids) { ... on InventoryItem { id measurement { weight { unit value } } ' + BONUS_ITEM_FIELDS + ' } } }',
        { ids: ids.slice(k, k + 100) }).nodes.forEach(function (n) { if (n && n.id) info[n.id] = bonusItemInfo_(n); });
    }
  } catch (e) { failed = true; console.warn('receivedSummary_', e.message); }
  let total = 0, noWeight = 0;
  Object.keys(units).forEach(function (id) { const kg = info[id] && info[id].kg; if (kg != null) total += kg * units[id]; else noWeight += units[id]; });
  return { products: Object.keys(units).length, weightKg: failed ? null : Math.round(total * 1000) / 1000, noWeight: failed ? 0 : noWeight,
    bonus: failed ? null : bonusCalc_(Object.keys(units).map(function (id) { return Object.assign({ units: units[id] }, info[id] || { kg: null }); })) };
}

/** The forms a code may be stored in: as typed, and for numbers also without / with leading zeros (UPC-A 12 digits =
 *  EAN-13 with a leading 0, 14-digit cartons). */
function codeForms_(text) {
  const codes = [text];
  if (/^\d+$/.test(text)) {
    const bare = text.replace(/^0+/, '');
    [bare, ('0000000000000' + bare).slice(-12), ('0000000000000' + bare).slice(-13), ('00000000000000' + bare).slice(-14)].forEach(function (c) {
      if (bare.length >= 6 && c.length >= bare.length && codes.indexOf(c) === -1) codes.push(c);
    });
    // store SKUs are short numbers, some kept with leading zeros ("0911062"): typed with or without them (owner, 2026-12-05)
    if (bare.length >= 4 && bare.length <= 10) [bare, '0' + bare, '00' + bare].forEach(function (c) { if (codes.indexOf(c) === -1) codes.push(c); });
  }
  return codes;
}
/** Same matching as the app's scanner: spaces, dashes, case and leading zeros ignored. */
function codeNorm_(c) { return String(c || '').replace(/[\s-]/g, '').toUpperCase().replace(/^0+(?=.)/, ''); }

/* A new barcode for an item of a purchase order that is still to be received (owner, 2026-12-02): products often
 * arrive with a barcode the store does not know yet (new packaging, another supplier). Receive ("＋ Barcode" on the
 * item) adds it to the variant's barcodes (Shopify 2026: up to 20 per variant; the ones it had are kept), then the
 * item is received by scanning that code. Only for items still open on the purchase order (checked here again), and a
 * code already used anywhere in the store (barcode or SKU of any variant, this one included) is refused: no duplicates.
 * Every addition is written to the Edits log. */
const BARCODES_MAX = 20;
function barcodeCode_(r) {
  const code = String((r && r.code) || '').trim();
  if (!code) throw uerr_('Scan or type the new barcode');
  if (!/^[A-Za-z0-9][A-Za-z0-9\-.]{3,47}$/.test(code)) throw uerr_('Not a valid barcode: ' + code.slice(0, 50) + ' (4 to 48 letters or digits)');
  if (!String(r.variantId || '')) throw new Error('Missing item');
  return code;
}
function addPOBarcode_(r) {
  const code = barcodeCode_(r), vid = String(r.variantId);
  if (!r.po) throw new Error('Missing purchase order');
  // only an item still waiting on this purchase order
  const po = getPO_({ query: r.po, fresh: true });
  const line = po.items.filter(function (i) { return i.variantId === vid; })[0];
  if (!line) throw uerr_('This item is not waiting to be received on ' + po.order.name);
  return addVariantBarcode_(vid, code, { where: 'receive', po: po.order.name, title: line.title, sku: line.sku || '',
    // the purchase order's own items (their barcode lists were read in full by getPO_)
    others: po.items.map(function (i) { return { id: i.variantId, name: i.title, codes: i.barcodes || [i.barcode], sku: i.sku }; }),
    mine: 'This barcode is already on ' + line.title + ': scan it to receive.' });
}
/* Check (owner, 2026-12-05): "＋ Barcode" on a product found in Check adds a barcode to that variant, with the same
 * rules as Purchase orders (no duplicates in the whole store, 20 at most, logged in Edits). */
function addCheckBarcode_(r) {
  const code = barcodeCode_(r);
  return addVariantBarcode_(String(r.variantId), code, { where: 'check', title: String(r.title || '').slice(0, 200), sku: String(r.sku || '').slice(0, 100), others: [] });
}
function addVariantBarcode_(vid, code, o) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const n = codeNorm_(code);
    // 1. anywhere in the store (Shopify search: barcode or SKU, also in the other zero-padded forms)
    const q = function (v) { return '"' + String(v).replace(/["\\]/g, '') + '"'; };
    const hits = shopifyAt_(RECEIVE_API, 'query($q: String!) { productVariants(first: 20, query: $q) { nodes { id displayName sku barcode barcodes(first: 20) { nodes { value } } } } }',
      { q: codeForms_(code).map(function (c) { return 'barcode:' + q(c) + ' OR sku:' + q(c); }).join(' OR ') }).productVariants.nodes;
    // 2. the variant itself as it is now (its whole barcode list and SKU), and the caller's own items
    const cur = shopifyAt_(RECEIVE_API, 'query($id: ID!) { productVariant(id: $id) { id barcode barcodes(first: 20) { nodes { value type } } displayName sku product { id } } }', { id: vid }).productVariant;
    if (!cur) throw new Error('Item not found in Shopify');
    const title = o.title || cur.displayName || 'Item', sku = o.sku || cur.sku || '';
    let list = ((cur.barcodes && cur.barcodes.nodes) || []).map(function (b) { return b.type ? { value: b.value, type: b.type } : { value: b.value }; });
    if (!list.length && cur.barcode) list = [{ value: cur.barcode }];
    const all = hits.map(function (v) { return { id: v.id, name: v.displayName, codes: barcodes_(v), sku: v.sku }; })
      .concat(o.others || []).concat([{ id: vid, name: title, codes: list.map(function (b) { return b.value; }), sku: cur.sku }]);
    const dup = all.filter(function (v) { return v.codes.concat([v.sku]).some(function (c) { return c && codeNorm_(c) === n; }); })[0];
    if (dup) throw uerr_(dup.id === vid ? (o.mine || 'This barcode is already on ' + title + '.')
      : 'Barcode ' + code + ' is already used by ' + (dup.name || 'another product') + '. Not saved: a barcode can belong to one product only.');
    // 3. add it to the variant's barcodes (the whole list is sent: Shopify replaces it)
    if (list.length >= BARCODES_MAX) throw uerr_(title + ' already has ' + BARCODES_MAX + ' barcodes (the most Shopify allows)');
    const before = list.map(function (b) { return b.value; });
    list.push({ value: code });
    const m = shopifyAt_(RECEIVE_API, 'mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) {' +
      ' productVariants { id barcode barcodes(first: 20) { nodes { value } } } userErrors { field message } } }',
      { p: cur.product.id, v: [{ id: vid, barcodes: list }] }).productVariantsBulkUpdate;
    userErrors_(m.userErrors);
    CacheService.getScriptCache().remove('bc_' + vid);
    const saved = (m.productVariants || []).filter(function (v) { return v.id === vid; })[0];
    const now = saved ? barcodes_(saved) : before.concat([code]);
    logEdits_({ where: o.where, po: o.po, title: title, sku: sku }, [{ field: 'Barcode (added)', from: before.join(', '), to: code }]);
    logActivity_('Orders', 'add barcode', o.po || 'Check', 1, { code: code, item: title });
    return { ok: true, code: code, barcodes: now, barcode: (saved && saved.barcode) || now[0] || '' };
  } finally { lock.releaseLock(); }
}

/* =====================================================================================
 * Pick list: products of the orders ready to pick, combined per variant and sorted by bin
 *
 * Eligible order: open, not cancelled, UNFULFILLED, and either PAID, or tagged "confirmed"
 * without "not confirmed yet". Same variant in several orders = one line with the total
 * quantity and the order numbers. Sorted by variant bin, else product bin (numeric order).
 *
 * Pick lists are published IN THE APP only (no email). Each one is a snapshot of the eligible
 * orders that were not on an earlier pick list, saved in the "PickLists" sheet:
 *   - automatic (scheduledPicklistCheck, every 10 min): from 10:00 (the 10:00 one collects everything
 *     waiting since the last list) until 14:00, not on Fridays, a new list whenever new orders qualify;
 *   - manual: the app's "Create pick list now" button (any time), or createPickListNow() in the editor.
 * Run createPicklistTrigger() once. The sheet is this script's spreadsheet (or SHEET_ID).
 * ===================================================================================== */

const PICK_API = RECEIVE_API;   // 2026-10

/** currentQuantity = what is on the order now; `quantity` still counts pieces removed or refunded after it was placed. */
function pickLineFields_() {
  const img = 'preview { image { url(transform: { maxWidth: 200, maxHeight: 200 }) } }';
  const bv = metaKey_('binVariant'), bp = metaKey_('binProduct'), ex = metaKey_('expProduct'), ep = metaKey_('expPrevProduct');
  return '{ pageInfo { hasNextPage endCursor } nodes { currentQuantity title variantTitle' +
    ' variant { id sku title media(first: 1) { nodes { ' + img + ' } }' +
    '  metafield(namespace: "' + bv.namespace + '", key: "' + bv.key + '") { value }' +
    '  product { id title featuredMedia { ' + img + ' } metafield(namespace: "' + bp.namespace + '", key: "' + bp.key + '") { value }' +
    '   pExp: metafield(namespace: "' + ex.namespace + '", key: "' + ex.key + '") { value } pExpPrev: metafield(namespace: "' + ep.namespace + '", key: "' + ep.key + '") { value } } } } }';
}
function pickOrdersQuery_() {
  // small pages keep each request under Shopify's query-cost limit (1000)
  return 'query($cursor: String, $q: String, $sort: OrderSortKeys) { orders(first: 10, after: $cursor, query: $q, sortKey: $sort) {' +
    ' pageInfo { hasNextPage endCursor }' +
    ' nodes { id name cancelledAt displayFulfillmentStatus displayFinancialStatus tags' +
    '  lineItems(first: 40) ' + pickLineFields_() + ' } } }';
}
/** The lines of an order after its first 40. */
function pickMoreLines_(orderId, cursor) {
  const out = [];
  for (let k = 0; cursor && k < 10; k++) {
    const o = shopifyAt_(PICK_API, 'query PickLines($id: ID!, $after: String) { order(id: $id) { lineItems(first: 100, after: $after) ' + pickLineFields_() + ' } }', { id: orderId, after: cursor }).order;
    if (!o) break;
    o.lineItems.nodes.forEach(function (l) { out.push(l); });
    cursor = o.lineItems.pageInfo.hasNextPage ? o.lineItems.pageInfo.endCursor : null;
  }
  return out;
}

function pickEligible_(order) {
  if (order.cancelledAt || order.displayFulfillmentStatus !== 'UNFULFILLED') return false;
  const tags = (order.tags || []).map(function (t) { return String(t).trim().toLowerCase(); });
  const confirmed = tags.indexOf('confirmed') !== -1 && tags.indexOf('not confirmed yet') === -1;
  return confirmed || order.displayFinancialStatus === 'PAID';
}

/** Collects eligible orders matching `q` (one search text, or a list of them) and combines their products.
 *  skip(orderId, orderName) -> true leaves an order out. opts.all: every order found, eligible or not. */
function buildPickList_(q, sort, skip, opts) {
  const products = {}, orderIds = [], qs = Array.isArray(q) ? q : [q], all = !!(opts && opts.all);
  let cursor = null, pages = 0, qi = 0;
  do {
    const d = shopifyAt_(PICK_API, pickOrdersQuery_(), { cursor: cursor, q: qs[qi], sort: sort }).orders;
    d.nodes.forEach(function (order) {
      if ((!all && !pickEligible_(order)) || (skip && skip(order.id, order.name)) || orderIds.indexOf(order.id) !== -1) return;
      orderIds.push(order.id);
      const page = order.lineItems.pageInfo;
      order.lineItems.nodes.concat(page.hasNextPage ? pickMoreLines_(order.id, page.endCursor) : []).forEach(function (li) {
        const v = li.variant, qty = Number(li.currentQuantity) || 0;
        if (!v || qty < 1) return;      // a custom item, or a product removed from the order
        const prod = v.product || {};
        const title = li.title || prod.title || v.title || 'Unknown Product';
        const rawVar = li.variantTitle || v.title || '';
        const variantName = rawVar && rawVar !== 'Default Title' ? rawVar : '';
        const pick = function (m) { return m && m.preview && m.preview.image && m.preview.image.url || ''; };
        const image = pick(v.media && v.media.nodes && v.media.nodes[0]) || pick(prod.featuredMedia);
        const productBin = binValue_(prod.metafield), variantBin = binValue_(v.metafield);
        const expiry = binValue_(prod.pExp), expPrev = binValue_(prod.pExpPrev);   // the previous batch is picked first
        const e = products[v.id];
        if (!e) products[v.id] = { key: v.id, image: image, title: title, variantName: variantName, sku: v.sku || '', quantity: qty,
          productBin: productBin, variantBin: variantBin, expiry: expiry, expPrev: expPrev, orders: [order.name || ''] };
        else {
          e.quantity += qty;
          if (e.orders.indexOf(order.name) === -1) e.orders.push(order.name);
          if (!e.image && image) e.image = image;
          if (!e.productBin && productBin) e.productBin = productBin;
          if (!e.variantBin && variantBin) e.variantBin = variantBin;
          if (!e.variantName && variantName) e.variantName = variantName;
        }
      });
    });
    cursor = d.pageInfo.hasNextPage ? d.pageInfo.endCursor : null;
    if (!cursor && qi < qs.length - 1) { qi++; cursor = undefined; }   // next search text
  } while (cursor !== null && ++pages < 100);
  if (cursor === undefined) cursor = null;
  const truncated = !!cursor;   // more than 1000 open orders: the rest is left for the next pick list
  if (truncated) console.warn('Pick list: stopped after 1000 orders; the rest goes on the next list');
  const list = Object.keys(products).map(function (k) { return products[k]; });
  list.sort(function (a, b) {
    return String(a.variantBin || a.productBin || '').localeCompare(String(b.variantBin || b.productBin || ''), undefined, { numeric: true, sensitivity: 'base' });
  });
  return { orderIds: orderIds, products: list, truncated: truncated };
}

const PL_SHEET = 'PickLists';
const PL_HEAD = ['Id', 'CreatedAt', 'Kind', 'Orders', 'Products', 'OrderIds', 'Data'];
const PL_KEEP_DAYS = 30;          // older pick lists are removed from the sheet
const PL_CHUNK = 45000;           // a sheet cell holds at most 50,000 characters: long lists use several cells

function plSheet_() {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(PL_SHEET);
  if (!s) { s = ss.insertSheet(PL_SHEET); s.appendRow(PL_HEAD); s.setFrozenRows(1); }
  return s;
}
function plRows_() {
  const s = plSheet_(), n = s.getLastRow();
  if (n < 2) return [];
  return s.getRange(2, 1, n - 1, s.getLastColumn()).getValues();
}
function plSummary_(row) {
  return { id: String(row[0]), createdAt: new Date(row[1]).toISOString(), kind: String(row[2]), orders: Number(row[3]), products: Number(row[4]) };
}

/** Eligible open orders that are not on an earlier pick list. */
function newPickOrders_(again) {
  const done = {}, fin = again ? plDone_() : {};
  // again (the app's "Pick them again"): orders that are only on FINISHED lists are taken too
  plRows_().forEach(function (row) { if (fin[String(row[0])]) return; String(row[5] || '').replace(/^'/, '').split(',').forEach(function (id) { if (id) done[id] = 1; }); });
  const held = plHeld_();
  return buildPickList_('status:open fulfillment_status:unfulfilled', 'CREATED_AT', function (id, name) { return !!done[id] || !!held[name]; });
}

/* =====================================================================================
 * Cancel / change requests and the pick list (owner, 2026-11-29)
 * An order with an OPEN cancel or change request (Customer service) is held: it is left out of every new pick list.
 * When such a request is saved, the unfinished pick lists that have this order are made again without it (kind
 * "revised"): the orders of those lists that still qualify, minus the held ones. The old lists are marked finished
 * (hidden), the new one carries `replaces` (the app keeps the ticks already made) and `removed` (the held order's items,
 * to put back if they were already picked), and the group is told. The held order is taken off the old lists' order
 * ids, so once the request is closed (change done, or refused) the order goes on the next pick list again; a cancelled
 * order no longer qualifies. Never fails the request itself.
 * ===================================================================================== */
const PL_HOLD_KINDS = { cancel: 1, edit: 1 };
/** Order names with an open cancel / change request: { '#1001': 'cancel', ... } */
function plHeld_() {
  const out = {};
  try { tRows_('Requests').forEach(function (x) { if (PL_HOLD_KINDS[x.Kind] && x.Status === 'open' && x.Order) out[x.Order] = x.Kind; }); }
  catch (e) { console.warn('plHeld_', e.message); }
  return out;
}
function plData_(row) {
  const data = row.slice(6).filter(function (c) { return c !== '' && c != null; }).join('').replace(/^'/, '');
  const d = data ? JSON.parse(data) : [];
  return Array.isArray(d) ? { items: d } : d;      // older lists: just the items
}
/** Saves a pick list row. extra (revised lists): { replaces, removed, note } kept with the items. */
function plAppend_(kind, pl, extra) {
  const now = new Date(), tz = Session.getScriptTimeZone(), s = plSheet_();
  let id = 'PL-' + Utilities.formatDate(now, tz, 'yyyyMMdd-HHmm');
  const ids = {}; plRows_().forEach(function (row) { ids[String(row[0])] = 1; });
  for (let k = 2; ids[id]; k++) id = 'PL-' + Utilities.formatDate(now, tz, 'yyyyMMdd-HHmm') + '-' + k;
  const data = JSON.stringify(extra ? Object.assign({ items: pl.products }, extra) : pl.products), chunks = [];
  for (let i = 0; i < data.length; i += PL_CHUNK) chunks.push(data.slice(i, i + PL_CHUNK));
  // the leading apostrophe makes Sheets keep each chunk as plain text (it is not part of the stored value)
  s.appendRow([id, now, kind, pl.orderIds.length, pl.products.length, "'" + pl.orderIds.join(',')].concat(chunks.map(function (c) { return "'" + c; })));
  return { id: id, createdAt: now.toISOString(), kind: kind, orders: pl.orderIds.length, products: pl.products.length };
}
/** A cancel / change request was saved for `info` (reqOrder_): makes the pick lists again without that order. */
function plRevise_(info, kind) {
  if (!info || !info.name || info.unchecked || info.cancelled || (info.fulfillment && info.fulfillment !== 'UNFULFILLED')) return { revised: false };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const s = plSheet_(), rows = plRows_(), done = plDone_(), cutoff = Date.now() - 7 * 864e5, held = plHeld_();
    held[info.name] = kind;
    const hit = [];   // [rowNo, row, data] of the recent lists with this order
    rows.forEach(function (row, i) {
      if (new Date(row[1]).getTime() < cutoff) return;
      const d = plData_(row);
      if (d.items.some(function (p) { return (p.orders || []).indexOf(info.name) !== -1; })) hit.push([i + 2, row, d]);
    });
    if (!hit.length) return { revised: false, onList: false };
    // the held order's own items, for "put back"
    let removed = [];
    const num = String(info.id || '').replace(/^.*?(\d+)$/, '$1');
    try { removed = buildPickList_(num ? 'id:' + num : 'name:' + info.name.replace('#', ''), null, function (id, name) { return name !== info.name; }, { all: true }).products; }
    catch (e) { console.warn('plRevise_ removed', e.message); }
    // take the order off the old lists' order ids (so it is picked again once the request is closed)
    const open = hit.filter(function (h) { return !done[String(h[1][0])]; });
    const keep = {};
    hit.forEach(function (h) {
      const ids = String(h[1][5] || '').replace(/^'/, '').split(',').filter(Boolean);
      ids.forEach(function (x) { if (!done[String(h[1][0])]) keep[x] = 1; });
      const rest = ids.filter(function (x) { return !num || String(x).replace(/^.*?(\d+)$/, '$1') !== num; });
      if (rest.length !== ids.length) s.getRange(h[0], 6).setValue("'" + rest.join(','));
    });
    const why = (kind === 'cancel' ? 'طلب إلغاء' : 'طلب تعديل') + ' ' + info.name;
    const put = removed.length ? '\n↩️ إذا جمعت منتجات الطلب ' + info.name + ' فأعدها إلى مكانها:\n' + removed.map(function (p) {
      return '  • ' + p.title + (p.variantName ? ' - ' + p.variantName : '') + ' × ' + p.quantity + ((p.variantBin || p.productBin) ? ' (الرف: ' + (p.variantBin || p.productBin) + ')' : '');
    }).join('\n') : '';
    if (!open.length) {   // only on finished lists: nothing to make again, but the items may have to go back
      tgNotify_('picklist', '🔁 ' + why + '\nالطلب موجود في قائمة تجميع منتهية، ولم تُنشأ قائمة جديدة.' + put);
      logActivity_('Pick list', 'held', info.name, 0, { kind: kind });
      return { revised: false, onList: true, finished: true };
    }
    // the orders of the unfinished lists that still qualify, without the held ones
    const nums = Object.keys(keep).map(function (x) { return String(x).replace(/^.*?(\d+)$/, '$1'); }).filter(function (x) { return x && x !== num; });
    const qs = [];
    for (let i = 0; i < nums.length; i += 50) qs.push(nums.slice(i, i + 50).map(function (x) { return 'id:' + x; }).join(' OR '));
    const pl = qs.length ? buildPickList_(qs, 'CREATED_AT', function (id, name) { return !!held[name]; }) : { orderIds: [], products: [], truncated: false };
    const replaces = open.map(function (h) { return String(h[1][0]); });
    let made = null;
    if (pl.orderIds.length) made = plAppend_('revised', pl, { replaces: replaces, removed: removed, note: why, held: { kind: kind, order: info.name } });
    // the old lists are finished (hidden): the new one replaces them
    const ds = plDoneSheet_();
    replaces.forEach(function (id) { ds.appendRow([id, new Date()]); });
    logActivity_('Pick list', 'revised', made ? made.id : '-', pl.orderIds.length, { without: info.name, replaces: replaces.join(',') });
    tgNotify_('picklist', '🔁 قائمة تجميع مُحدَّثة بعد ' + why + '\n' + (made ? pl.orderIds.length + ' طلب · ' + pl.products.length + ' منتج\nافتح التطبيق ← قائمة التجميع'
      : 'لا توجد طلبات أخرى في القائمة، فأُغلقت.') + put);
    return { revised: true, pickList: made, replaces: replaces, removed: removed.length };
  } finally { lock.releaseLock(); }
}

/* =====================================================================================
 * Updating a pick list after an order was changed (owner, 2026-11-30)
 * - Customer service: a change request marked "Carried out" can update the pick list at once (reqStatus with
 *   updatePick): plUpdateOrder_ finds the newest unfinished list (last 7 days) that has the order, or that it was taken
 *   off for this request (held.order), and makes it again with the order as it is now in Shopify. If none, a new pick
 *   list is made (like "Create pick list now"), which takes the order.
 * - Pick list screen: "Update from Shopify" (refreshPickList) makes an open list again from its orders as they are now.
 * The new list (kind "revised") replaces the old one (finished): `added` = what to pick on top, `removed` = what to put
 * back, `carry` = lines whose ticks stay (their quantity did not grow). Nothing changed = no new list.
 * ===================================================================================== */
const gidNum_ = function (x) { return String(x || '').replace(/^.*?(\d+)$/, '$1'); };
function plItemsLine_(p) {
  return '  • ' + p.title + (p.variantName ? ' - ' + p.variantName : '') + ' × ' + p.quantity + ((p.variantBin || p.productBin) ? ' (الرف: ' + (p.variantBin || p.productBin) + ')' : '');
}
/** Makes list `row` (sheet row rowNo) again from Shopify, with extra order ids (numbers) added. Caller holds the lock. */
function plRebuild_(rowNo, row, addNums, why, held) {
  const old = plData_(row), oldQ = {};
  old.items.forEach(function (p) { oldQ[p.key] = p; });
  const nums = {};
  String(row[5] || '').replace(/^'/, '').split(',').filter(Boolean).forEach(function (x) { nums[gidNum_(x)] = 1; });
  (addNums || []).forEach(function (n) { if (n) nums[n] = 1; });
  const list = Object.keys(nums), qs = [], hold = plHeld_();
  for (let i = 0; i < list.length; i += 50) qs.push(list.slice(i, i + 50).map(function (x) { return 'id:' + x; }).join(' OR '));
  const pl = qs.length ? buildPickList_(qs, 'CREATED_AT', function (id, name) { return !!hold[name]; }) : { orderIds: [], products: [] };
  const added = [], removed = [], carry = [], newQ = {};
  pl.products.forEach(function (p) {
    newQ[p.key] = p;
    const was = oldQ[p.key] ? oldQ[p.key].quantity : 0;
    if (p.quantity > was) added.push(Object.assign({}, p, { quantity: p.quantity - was }));
    else carry.push(p.key);
  });
  old.items.forEach(function (p) {
    const now = newQ[p.key] ? newQ[p.key].quantity : 0;
    if (p.quantity > now) removed.push(Object.assign({}, p, { quantity: p.quantity - now }));
  });
  if (!added.length && !removed.length) return { changed: false };
  const id = String(row[0]);
  let made = null;
  if (pl.orderIds.length) made = plAppend_('revised', pl, { replaces: [id], removed: removed, added: added, carry: carry, note: why, held: held });
  plDoneSheet_().appendRow([id, new Date()]);
  logActivity_('Pick list', 'updated', made ? made.id : '-', pl.orderIds.length, { replaces: id, added: added.length, removed: removed.length });
  tgNotify_('picklist', '🔁 قائمة تجميع مُحدَّثة بعد ' + why + '\n' + (made ? pl.orderIds.length + ' طلب · ' + pl.products.length + ' منتج' : 'لا توجد طلبات أخرى في القائمة، فأُغلقت.') +
    (added.length ? '\n➕ اجمع أيضًا:\n' + added.map(plItemsLine_).join('\n') : '') +
    (removed.length ? '\n↩️ إذا جمعت هذه المنتجات فأعدها إلى مكانها:\n' + removed.map(plItemsLine_).join('\n') : '') +
    (made ? '\nافتح التطبيق ← قائمة التجميع' : ''));
  return { changed: true, pickList: made, replaces: id, added: added.length, removed: removed.length };
}
/** Pick list screen: "Update from Shopify" on an open list. */
function plRefresh_(id) {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const rows = plRows_(), i = rows.findIndex(function (r) { return String(r[0]) === String(id); });
    if (i === -1) throw uerr_('Pick list not found');
    if (plDone_()[String(id)]) throw uerr_('This pick list is finished: open it again first');
    return Object.assign({ ok: true }, plRebuild_(i + 2, rows[i], [], 'تحديثها من شوبيفاي', { kind: 'refresh' }));
  } finally { lock.releaseLock(); }
}
/** Customer service: the change to order `name` is done; put it on the pick list as it is now. */
function plUpdateOrder_(name, orderId) {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let rows, target = -1;
  try {
    rows = plRows_();
    const done = plDone_(), cutoff = Date.now() - 7 * 864e5;
    for (let i = rows.length - 1; i >= 0 && target === -1; i--) {   // newest first
      const row = rows[i];
      if (done[String(row[0])] || new Date(row[1]).getTime() < cutoff) continue;
      const d = plData_(row);
      if ((d.held && d.held.order === name) || d.items.some(function (p) { return (p.orders || []).indexOf(name) !== -1; })) target = i;
    }
    if (target !== -1) {
      let num = gidNum_(orderId);
      if (!num) { try { num = gidNum_(reqOrder_(name).id); } catch (e) { num = ''; } }
      return Object.assign({ ok: true, list: true }, plRebuild_(target + 2, rows[target], [num], 'تعديل الطلب ' + name, { kind: 'update', order: name }));
    }
  } finally { lock.releaseLock(); }
  const r = createPickList_('manual');   // on no open list: a new pick list takes it (with any other order waiting)
  return { ok: true, list: false, created: !!r.created, pickList: r.pickList || null };
}

/* Why open orders are not on a new pick list (owner, 2026-11-30: "2 open orders, and no new pick list"): for the
 * app, when "Create pick list now" makes nothing. Each open, unfulfilled order gets a reason: 'unconfirmed' (not paid
 * and no "confirmed" tag, or "not confirmed yet"), 'held' (open cancel / change request), 'open' (on an unfinished
 * pick list: open it) or 'finished' (only on finished lists: "Pick them again" makes a list with them). */
function pickWaiting_() {
  const lists = plRows_(), done = plDone_(), onOpen = {}, onFin = {};
  lists.forEach(function (row) {
    const id = String(row[0]), when = new Date(row[1]).toISOString();
    String(row[5] || '').replace(/^'/, '').split(',').filter(Boolean).forEach(function (o) {
      if (done[id]) { if (!onFin[o] || onFin[o].at < when) onFin[o] = { id: id, at: when }; }
      else if (!onOpen[o] || onOpen[o].at < when) onOpen[o] = { id: id, at: when };
    });
  });
  const held = plHeld_(), out = [];
  let cursor = null, pages = 0;
  do {
    const d = shopifyAt_(PICK_API, 'query pickWaiting($cursor: String) { orders(first: 100, after: $cursor, sortKey: CREATED_AT, query: "status:open fulfillment_status:unfulfilled") {' +
      ' pageInfo { hasNextPage endCursor } nodes { id name tags cancelledAt displayFulfillmentStatus displayFinancialStatus } } }', { cursor: cursor }).orders;
    d.nodes.forEach(function (o) {
      if (o.cancelledAt || o.displayFulfillmentStatus !== 'UNFULFILLED') return;
      const tags = (o.tags || []).map(function (t) { return String(t).trim().toLowerCase(); });
      const x = { name: o.name };
      if (!pickEligible_(o)) { x.why = 'unconfirmed'; x.notYet = tags.indexOf('not confirmed yet') !== -1; }
      else if (held[o.name]) { x.why = 'held'; x.kind = held[o.name]; }
      else if (onOpen[o.id]) { x.why = 'open'; x.list = onOpen[o.id].id; x.listAt = onOpen[o.id].at; }
      else if (onFin[o.id]) { x.why = 'finished'; x.list = onFin[o.id].id; x.listAt = onFin[o.id].at; }
      else x.why = 'new';
      out.push(x);
    });
    cursor = d.pageInfo.hasNextPage ? d.pageInfo.endCursor : null;
  } while (cursor && ++pages < 5);
  return out;
}

/** Makes a new pick list of the eligible orders not listed before. kind: 'auto' | 'manual'.
 *  opts.again: also orders that are only on finished lists (picked before, still not fulfilled). */
function createPickList_(kind, opts) {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    plPrune_();                                   // drop pick lists older than PL_KEEP_DAYS
    const pl = newPickOrders_(!!(opts && opts.again));
    if (!pl.orderIds.length) {
      let waiting = null;                         // the app says why (the automatic run does not need it)
      if (kind === 'manual') { try { waiting = pickWaiting_(); } catch (e) { console.warn('pickWaiting_', e.message); } }
      return { ok: true, created: false, waiting: waiting };
    }
    const made = plAppend_(kind, pl), id = made.id;
    logActivity_('Pick list', kind, id, pl.orderIds.length, { products: pl.products.length });
    tgNotify_('picklist', '🧾 قائمة تجميع جديدة (' + (kind === 'manual' ? 'يدوية' : 'تلقائية') + ')\n' + pl.orderIds.length + ' طلب · ' + pl.products.length + ' منتج' +
      (pl.truncated ? '\n⚠️ يوجد أكثر من 1000 طلب في الانتظار: أنشئ قائمة أخرى للباقي' : '') + '\nافتح التطبيق ← قائمة التجميع');
    return { ok: true, created: true, truncated: pl.truncated, pickList: made };
  } finally { lock.releaseLock(); }
}

function plPrune_() {
  const s = plSheet_(), rows = plRows_(), cutoff = Date.now() - PL_KEEP_DAYS * 864e5;
  for (let i = rows.length - 1; i >= 0; i--) if (new Date(rows[i][1]).getTime() < cutoff) deleteDataRows_(s, i + 2, 1);
}
/** Deletes sheet rows. Google Sheets refuses to delete every row under the frozen header, so when that is what
 *  is asked (all rows old), the rows are emptied instead: blank rows at the end are ignored and reused. */
function deleteDataRows_(s, from, count) {
  try { s.deleteRows(from, count); }
  catch (e) { s.getRange(from, 1, count, Math.max(1, s.getLastColumn())).clearContent(); }
}

/** For the app: the pick lists of the last 7 days, newest first (summaries only). */
function listPickLists_() {
  const cutoff = Date.now() - 7 * 864e5, done = plDone_();
  const lists = plRows_().map(plSummary_).filter(function (x) { return new Date(x.createdAt).getTime() >= cutoff; })
    .sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); }).slice(0, 50)
    .map(function (x) { return Object.assign(x, { done: !!done[x.id], doneAt: done[x.id] || '' }); });
  return { ok: true, pickLists: lists };
}

/* Finished pick lists: the app hides them. Kept in their own sheet (one row per finished list), so every phone
 * sees the same thing; rows of lists that no longer exist are removed. */
const PL_DONE_SHEET = 'PickListsDone';
function plDoneSheet_() {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(PL_DONE_SHEET);
  if (!s) { s = ss.insertSheet(PL_DONE_SHEET); s.appendRow(['Id', 'DoneAt']); s.setFrozenRows(1); }
  return s;
}
function plDone_() {
  const s = plDoneSheet_(), n = s.getLastRow(), out = {};
  if (n < 2) return out;
  s.getRange(2, 1, n - 1, 2).getValues().forEach(function (r) { if (r[0]) out[String(r[0])] = new Date(r[1]).toISOString(); });
  return out;
}
/** done = true: mark the pick list finished (hidden in the app); false: open it again. */
function setPickListDone_(r) {
  // one list ({id}) or several at once ({ids}: "Finish selected" in the app, owner 2026-11-29)
  const many = Array.isArray(r && r.ids);
  const want = (many ? r.ids : [r && r.id]).map(function (x) { return String(x || ''); }).filter(Boolean);
  if (!want.length) throw uerr_('Choose at least one pick list');
  if (want.length > 200) throw uerr_('Too many pick lists at once');
  const ids = {}; plRows_().forEach(function (x) { ids[String(x[0])] = 1; });
  const list = want.filter(function (id, i) { return ids[id] && want.indexOf(id) === i; });
  if (!list.length) throw uerr_('Pick list not found');
  const done = r.done !== false, on = {}; list.forEach(function (id) { on[id] = 1; });
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = plDoneSheet_(), n = s.getLastRow();
    const col = n > 1 ? s.getRange(2, 1, n - 1, 1).getValues() : [];
    // drop these lists' old marks and marks of lists that no longer exist (bottom up, so row numbers stay right)
    for (let i = col.length - 1; i >= 0; i--) {
      const v = String(col[i][0]);
      if (on[v] || !ids[v]) deleteDataRows_(s, i + 2, 1);
    }
    if (done) { const now = new Date(); s.getRange(s.getLastRow() + 1, 1, list.length, 2).setValues(list.map(function (id) { return [id, now]; })); }
  } finally { lock.releaseLock(); }
  list.forEach(function (id) { logActivity_('Pick list', done ? 'done' : 'reopen', id, 0, r.auto ? { auto: true } : many ? { bulk: list.length } : null); });
  if (!done) plReopened_(list);         // opened again by hand: the automatic finish leaves it alone
  return many ? { ok: true, ids: list, done: done, count: list.length } : { ok: true, id: list[0], done: done };
}

/* Automatic finish (owner, 2026-11-29): every hour (from syncBosta) an UNFINISHED pick list of the last 7 days whose
 * orders are ALL fulfilled or cancelled in Shopify is marked finished, and the group gets one message. A list opened
 * again by hand ("Open again", kept in PL_REOPENED) is left alone; a list with no orders, or an order Shopify did not
 * answer for, is never finished. */
function plReopened_(add) {
  let m = {}; try { m = JSON.parse(P.getProperty('PL_REOPENED') || '{}'); } catch (e) { m = {}; }
  if (add) {
    const cut = Date.now() - 8 * 864e5;
    add.forEach(function (id) { m[id] = Date.now(); });
    Object.keys(m).forEach(function (id) { if (m[id] < cut) delete m[id]; });
    try { P.setProperty('PL_REOPENED', JSON.stringify(m)); } catch (e) {}
  }
  return m;
}
function plAutoFinish_() {
  const cutoff = Date.now() - 7 * 864e5, done = plDone_(), skip = plReopened_();
  const open = plRows_().filter(function (row) {
    const id = String(row[0]);
    return id && !done[id] && !skip[id] && new Date(row[1]).getTime() >= cutoff && String(row[5] || '').replace(/^'/, '').split(',').filter(Boolean).length;
  });
  if (!open.length) return { checked: 0, finished: [] };
  const idsOf = function (row) { return String(row[5] || '').replace(/^'/, '').split(',').filter(Boolean); };
  const all = {}; open.forEach(function (row) { idsOf(row).forEach(function (id) { all[id] = 1; }); });
  const list = Object.keys(all), state = {};
  for (let i = 0; i < list.length; i += 100) {       // a failure stops here: nothing is finished on a guess
    shopify_('query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { id cancelledAt displayFulfillmentStatus } } }', { ids: list.slice(i, i + 100) })
      .nodes.forEach(function (n) { if (n && n.id) state[n.id] = n.cancelledAt ? 'CANCELLED' : n.displayFulfillmentStatus; });
  }
  const fin = open.filter(function (row) { return idsOf(row).every(function (id) { return state[id] === 'FULFILLED' || state[id] === 'CANCELLED'; }); });
  if (!fin.length) return { checked: open.length, finished: [] };
  setPickListDone_({ ids: fin.map(function (row) { return String(row[0]); }), done: true, auto: true });
  const tz = 'Africa/Cairo', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const line = function (row) {
    const t = new Date(row[1]), n = idsOf(row).length;
    return '• ' + (Utilities.formatDate(t, tz, 'yyyy-MM-dd') === today ? '' : Utilities.formatDate(t, tz, 'dd/MM') + ' ') + Utilities.formatDate(t, tz, 'HH:mm') +
      ' — ' + n + (n === 1 ? ' طلب' : n === 2 ? ' طلبان' : n <= 10 ? ' طلبات' : ' طلبًا');
  };
  tgNotify_('picklist', '✅ انتهت ' + (fin.length === 1 ? 'قائمة تجميع' : fin.length + ' من قوائم التجميع') + ' تلقائيًا، لأن كل طلباتها جُهِّزت أو أُلغيت:\n' +
    fin.slice(0, 20).map(line).join('\n') + (fin.length > 20 ? '\n…' : ''));
  return { checked: open.length, finished: fin.map(function (row) { return String(row[0]); }) };
}

/** For the app: one pick list with its products. */
function getPickList_(id) {
  const row = plRows_().filter(function (r) { return String(r[0]) === String(id); })[0];
  if (!row) throw new Error('Pick list not found');
  const d = plData_(row), done = plDone_();
  return { ok: true, pickList: Object.assign(plSummary_(row), { items: d.items, orderStatus: orderStatus_(String(row[5] || '')),
    replaces: d.replaces || [], removed: d.removed || [], added: d.added || [], carry: d.carry || null, note: d.note || '', held: d.held || null, done: !!done[String(id)], doneAt: done[String(id)] || '' }) };
}

/** Current fulfillment status of a pick list's orders: { '#1001': 'FULFILLED', ... } (empty if Shopify can't be read). */
function orderStatus_(idsCsv) {
  const ids = idsCsv.replace(/^'/, '').split(',').filter(Boolean), out = {};
  try {
    for (let i = 0; i < ids.length; i += 100) {
      shopify_('query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { id name displayFulfillmentStatus cancelledAt } } }', { ids: ids.slice(i, i + 100) })
        .nodes.forEach(function (n) { if (n && n.name) out[n.name] = n.cancelledAt ? 'CANCELLED' : n.displayFulfillmentStatus; });
    }
  } catch (e) { console.warn('orderStatus_', e.message); }
  return out;
}

/** Editor: make a pick list now (same as the app's button). */
function createPickListNow() {
  const r = createPickList_('manual');
  Logger.log(r.created ? 'Pick list ' + r.pickList.id + ': ' + r.pickList.orders + ' order(s), ' + r.pickList.products + ' product(s)' : 'No new eligible orders.');
}

/** Time trigger: every 10 minutes, 10:00 to before 14:00, not on Fridays (script time zone). */
/* Fewer daily requests (owner, 2026-12-19). Time triggers (a trigger passes an event object) slow themselves down:
 * the Telegram inbox every 5 min by day and every 15 min at night (23:00-08:00 Cairo), the automatic pick list check every
 * 20 min, the Bosta check only 08:00-23:00 with a lighter read (2 fee pages, 2 days of Shopify fulfillments, and a shipment
 * Bosta already answered for is asked again only every 3rd hour). Script Property SAVE_REQUESTS = off turns all of this off. */
function saveOn_() { return String(P.getProperty('SAVE_REQUESTS') || '').toLowerCase() !== 'off'; }
function cairoHour_() { return Number(Utilities.formatDate(new Date(), 'Africa/Cairo', 'H')); }
function quietHour_(h) { return h >= 23 || h < 8; }
function isTrigger_(e) { return !!(e && typeof e === 'object' && e.triggerUid); }
/** True when this timed run should be skipped: the last one was less than `seconds` ago (one cache flag per name). */
function throttled_(name, seconds) {
  const c = CacheService.getScriptCache();
  if (c.get('thr_' + name)) return true;
  c.put('thr_' + name, '1', seconds);
  return false;
}
function scheduledPicklistCheck(e) {
  const tz = Session.getScriptTimeZone(), now = new Date();
  const day = Number(Utilities.formatDate(now, tz, 'u')), hour = Number(Utilities.formatDate(now, tz, 'H'));
  if (day === 5) { Logger.log('Friday - Picklist is disabled.'); return; }
  if (hour < 10 || hour >= 14) { Logger.log('Outside Picklist working hours.'); return; }
  if (isTrigger_(e) && saveOn_() && throttled_('picklist', 15 * 60)) return;   // every 20 min instead of 10
  pruneLogs_();
  let r;
  try { r = createPickList_('auto'); } catch (e) { logError_('Pick list', 'auto', e); throw e; }
  Logger.log(r.created ? 'Pick list ' + r.pickList.id + ' published: ' + r.pickList.orders + ' order(s)' : 'No new eligible orders.');
}

/** Run once: installs the 10-minute trigger. */
function createPicklistTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'scheduledPicklistCheck') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('scheduledPicklistCheck').timeBased().everyMinutes(10).create();
}

/* =====================================================================================
 * Activity log, error log and the Today summary
 *
 * Sheet "Activity": every fulfill, return, receive, pick list and shipment photo done through the app.
 * Sheet "Errors":   every error the script hits (wrong PIN / app key are not logged), so problems show up
 *                   in the Today tab before staff report them.
 * Rows older than 60 days are removed once a day (by the pick list trigger).
 * ===================================================================================== */

const LOG_KEEP_DAYS = 60;
const LOG_HEAD = { Activity: ['Time', 'Part', 'Action', 'Ref', 'Qty', 'Details'], Errors: ['Time', 'Part', 'Action', 'Message'] };

function logSheet_(name) {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(name);
  if (!s) { s = ss.insertSheet(name); s.appendRow(LOG_HEAD[name]); s.setFrozenRows(1); }
  return s;
}
function logActivity_(part, action, ref, qty, details) {
  try { logSheet_('Activity').appendRow([new Date(), part, action, "'" + String(ref || ''), Number(qty) || 0, details ? "'" + JSON.stringify(details) : '']); }
  catch (e) { console.error('logActivity_', e.message); }
}
/* Wrong passes: the web-app address is public, so passes could be guessed one after another. After LOGIN_MAX wrong
 * tries in 15 minutes a login (POS / Orders / Shipments / Tasks) is locked for 15 minutes (the right pass too) and the
 * group is told once. ok = whether this try was right; final = false for a first check that another check follows. */
const LOGIN_MAX = 30;
function loginOk_(kind, ok, final) {
  const c = CacheService.getScriptCache(), k = 'badlogin_' + kind, n = Number(c.get(k)) || 0;
  if (n >= LOGIN_MAX) { const e = new Error('Too many wrong passes: this login is locked for 15 minutes'); e.user = true; throw e; }
  if (ok || final === false) return ok;
  c.put(k, String(n + 1), 900);
  if (n + 1 === LOGIN_MAX) tgNotify_('errors', '🔒 ' + LOGIN_MAX + ' محاولة دخول خاطئة إلى ' + kind + ' خلال 15 دقيقة: أُوقف هذا الدخول 15 دقيقة. إن لم تكن من الموظفين فغيِّر كلمة المرور.');
  return false;
}
function logError_(part, action, err) {
  const msg = String((err && err.message) || err || '');
  if (/^Wrong (PIN|app key|Tasks pass)$|^Too many wrong passes/.test(msg)) return;     // someone typing a wrong login is not a fault
  try { logSheet_('Errors').appendRow([new Date(), part, action || '', "'" + msg.slice(0, 1000)]); }
  catch (e) { console.error('logError_', e.message); }
  // Telegram: at most one message per part / action every 30 minutes, so a repeating error does not flood the group
  try {
    const c = CacheService.getScriptCache(), k = 'tg_err_' + String(part + '_' + (action || '')).slice(0, 200);
    if (!c.get(k)) { c.put(k, '1', 1800); tgNotify_('errors', '⚠️ خطأ في التطبيق\n' + part + (action ? ' / ' + action : '') + '\n' + msg.slice(0, 500)); }
  } catch (e) { console.error('tg error notice', e.message); }
}
/** The last `max` rows of a log sheet (newest last). */
function logRows_(name, max) {
  const s = logSheet_(name), n = s.getLastRow();
  if (n < 2) return [];
  const from = Math.max(2, n - (max || 3000) + 1);
  return s.getRange(from, 1, n - from + 1, LOG_HEAD[name].length).getValues();
}
/** Removes log rows older than LOG_KEEP_DAYS, at most once a day. */
function pruneLogs_() {
  const cache = CacheService.getScriptCache();
  if (cache.get('logs_pruned')) return;
  const cutoff = Date.now() - LOG_KEEP_DAYS * 864e5;
  ['Activity', 'Errors', 'Edits'].forEach(function (name) {
    try {
      const s = name === 'Edits' ? (SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'))).getSheetByName('Edits') : logSheet_(name);
      if (!s) return;
      const n = s.getLastRow();
      if (n < 2) return;
      const times = s.getRange(2, 1, n - 1, 1).getValues();
      let old = 0;
      while (old < times.length && new Date(times[old][0]).getTime() < cutoff) old++;
      if (old) deleteDataRows_(s, 2, old);
    } catch (e) { console.error('pruneLogs_', name, e.message); }
  });
  cache.put('logs_pruned', '1', 20 * 60 * 60);
}

/** Today's numbers for the Today tab (script time zone). */
function dailySummary_() {
  const tz = Session.getScriptTimeZone(), day = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const isToday = function (d) { return d && Utilities.formatDate(new Date(d), tz, 'yyyy-MM-dd') === day; };
  const acts = logRows_('Activity').filter(function (x) { return isToday(x[0]); });
  const pick = function (part, actions) { return acts.filter(function (x) { return x[1] === part && actions.indexOf(x[2]) !== -1; }); };
  const tally = function (rows) { return { count: rows.length, qty: rows.reduce(function (t, x) { return t + (Number(x[4]) || 0); }, 0) }; };
  const detail = function (x) { try { return JSON.parse(String(x[5] || '{}').replace(/^'/, '')); } catch (e) { return {}; } };

  const recv = pick('Orders', ['receive']);
  const received = tally(recv);
  ['extra', 'rejected', 'canceled'].forEach(function (k) { received[k] = recv.reduce(function (t, x) { return t + (Number(detail(x)[k]) || 0); }, 0); });

  let pos;
  try { const t = posToday_(); pos = { count: t.length, total: Math.round(t.reduce(function (s, o) { return s + Number(o.total); }, 0) * 100) / 100 }; }
  catch (e) { pos = { error: String(e.message || e) }; }
  let openOrders = null;
  try { openOrders = listOrders_().orders.length; } catch (e) { /* shown as "?" */ }

  const errs = logRows_('Errors', 500).filter(function (x) { return isToday(x[0]); });
  return {
    ok: true, date: day, generatedAt: new Date().toISOString(),
    pos: pos,
    fulfilled: tally(pick('Orders', ['fulfill'])),
    returns: tally(pick('Orders', ['return'])),
    received: received,
    pickLists: tally(pick('Pick list', ['auto', 'manual'])),
    photos: tally(pick('Shipments', ['photo'])),
    returnPhotos: tally(pick('Shipments', ['return photo'])),
    openOrders: openOrders,
    bosta: (function () { try { return bostaStatus_(); } catch (e) { return { error: e.message }; } })(),
    bulky: tally(pick('Shipments', ['bulky'])),
    errors: { count: errs.length, last: errs.slice(-10).reverse().map(function (x) {
      return { time: new Date(x[0]).toISOString(), part: String(x[1]), action: String(x[2]), message: String(x[3]).replace(/^'/, '') };
    }) }
  };
}

/* =====================================================================================
 * Barcode labels: the app makes the PDF (one 50 x 25 mm page per label) and this saves it in the Google Drive folder
 * "PetFriend Labels" (LABELS_FOLDER_ID), to open and print from the computer.
 * ===================================================================================== */
function labelsFolder_() {
  const id = P.getProperty('LABELS_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* deleted: make a new one */ } }
  const f = DriveApp.createFolder('PetFriend Labels');
  P.setProperty('LABELS_FOLDER_ID', f.getId());
  return f;
}
function saveLabels_(r) {
  const b64 = String((r && r.pdf) || '');
  if (!/^JVBERi0/.test(b64)) throw new Error('Not a PDF');                 // "%PDF-" in base64
  if (b64.length > 14 * 1024 * 1024) throw new Error('Too many labels in one file: print fewer at a time');
  const name = (String(r.name || 'Labels.pdf').replace(/[^\w\- ().]/g, '').slice(0, 120) || 'Labels') .replace(/(\.pdf)?$/i, '.pdf');
  const folder = labelsFolder_();
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', name));
  logActivity_('Labels', 'pdf', name, Number(r.count) || 0, { where: String(r.where || '') });
  let folderUrl = '';
  try { folderUrl = folder.getUrl(); } catch (e) {}
  return { ok: true, url: file.getUrl(), name: name, folderUrl: folderUrl };
}

/* =====================================================================================
 * Check a product (Orders tab, "Check" mode): scan or type a barcode, SKU or name and see the
 * picture, price, stock per location, bin locations and expiry date. Read-only.
 * ===================================================================================== */
function lookupProduct_(r) {
  const text = String((r && r.code) || '').trim().slice(0, 100);
  if (!text) throw new Error('Scan or type a barcode, SKU or name');
  const q = function (v) { return '"' + String(v).replace(/["\\]/g, '') + '"'; };
  // the same code may be stored with or without leading zeros (UPC-A 12 digits = EAN-13 with a leading 0)
  const codes = codeForms_(text);
  const byCode = codes.map(function (c) { return 'barcode:' + q(c) + ' OR sku:' + q(c); }).join(' OR ');
  const img = 'preview { image { url(transform: { maxWidth: 600, maxHeight: 600 }) } }';
  const query = 'query($q: String!) { shop { currencyCode } productVariants(first: 10, query: $q) { nodes {' +
    ' id title displayName sku barcode barcodes(first: 5) { nodes { value } } price compareAtPrice inventoryQuantity ' + metaQuery_('variant') +
    ' media(first: 1) { nodes { ' + img + ' } }' +
    ' product { id title status variantsCount { count } ' + metaQuery_('product') + ' featuredMedia { ' + img + ' } }' +
    ' inventoryItem { tracked inventoryLevels(first: 10) { nodes { location { name } quantities(names: ["available"]) { quantity } } } } } } }';
  let d = shopifyAt_(RECEIVE_API, query, { q: byCode }), how = 'code';
  if (!d.productVariants.nodes.length && /^[A-Za-z0-9][A-Za-z0-9.-]{3,47}$/.test(text)) {   // part of a SKU (4+ characters): SKUs that start with it
    d = shopifyAt_(RECEIVE_API, query, { q: 'sku:' + text + '*' }); how = 'sku';
  }
  if (!d.productVariants.nodes.length && /[^\d\s-]/.test(text)) {          // nothing by code: try the name
    d = shopifyAt_(RECEIVE_API, query, { q: text.replace(/["\\:()]/g, ' ') }); how = 'name';
  }
  const items = d.productVariants.nodes.map(function (v) {
    const meta = metaValues_(v), levels = (v.inventoryItem && v.inventoryItem.inventoryLevels && v.inventoryItem.inventoryLevels.nodes) || [];
    return {
      variantId: v.id, productId: v.product && v.product.id, title: v.displayName || v.title,
      variantTitle: (v.product && v.product.variantsCount && v.product.variantsCount.count > 1) ? v.title : '',
      sku: v.sku || '', barcode: v.barcode || '',
      // a variant can now have several barcodes (Shopify 2026): list them all, first one first
      barcodes: ((v.barcodes && v.barcodes.nodes) || []).map(function (b) { return b.value; }).filter(function (b, i, a) { return b && a.indexOf(b) === i; }), price: v.price, compareAtPrice: v.compareAtPrice || '',
      stock: v.inventoryQuantity, tracked: !(v.inventoryItem && v.inventoryItem.tracked === false),
      locations: levels.map(function (l) {
        const a = (l.quantities || []).filter(function (x) { return x; })[0];
        return { name: l.location && l.location.name, available: a ? a.quantity : 0 };
      }),
      status: v.product && v.product.status, image: mediaUrl_(v),
      binVariant: meta.binVariant, binProduct: meta.binProduct, expProduct: meta.expProduct, expPrevProduct: meta.expPrevProduct
    };
  });
  return { ok: true, query: text, by: how, currency: d.shop && d.shop.currencyCode, items: items };
}

/* =====================================================================================
 * Shopify logins, and watching the secrets for changes
 * The Project Settings page of Apps Script saves ALL Script Properties at once, with the values it showed when it was
 * opened: saving from a stale page (or a second tab) puts old secrets back. So watchSecrets_ (every hour, with the
 * Bosta check, and when a login is refused) keeps a short fingerprint of each secret (never the secret) and logs to
 * Errors (and Telegram) when one changes, or goes back to an older value.
 * ===================================================================================== */
const LOGINS = {
  pos:    { id: 'CLIENT_ID',         secret: 'CLIENT_SECRET',         cache: 'tok' },
  orders: { id: 'SHOPIFY_CLIENT_ID', secret: 'SHOPIFY_CLIENT_SECRET', cache: 'shopify_token' }
};
/** Cache key of a saved Shopify token: tied to a fingerprint of its Client ID + secret, so when the secret changes in
 *  Script Properties the token made from the old secret is never used again (a new one is fetched at once). */
function tokKey_(kind) {
  const L = LOGINS[kind];
  return L.cache + '_' + fingerprint_(String(P.getProperty(L.id) || '') + ':' + String(P.getProperty(L.secret) || ''));
}
const WATCHED_SECRETS = ['CLIENT_ID', 'CLIENT_SECRET', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'APP_KEY', 'POS_PIN', 'APP_PIN', 'MANAGER_PIN', 'BOSTA_API_KEY', 'TELEGRAM_BOT_TOKEN'];
/** Short fingerprint of a secret (FNV-1a, 8 hex characters): shows that a value changed, never what it is. */
function fingerprint_(v) {
  let h = 2166136261; const s = String(v);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}
function watchSecrets_() {
  let seen = {};
  try { seen = JSON.parse(P.getProperty('SECRET_WATCH') || '{}'); } catch (e) { seen = {}; }
  const now = new Date().toISOString(), notes = [];
  WATCHED_SECRETS.forEach(function (k) {
    const v = P.getProperty(k), fp = v ? fingerprint_(v) : '-', h = seen[k] || (seen[k] = []);
    if (!h.length) { h.push({ fp: fp, at: now }); return; }
    if (h[h.length - 1].fp === fp) return;
    const older = h.slice(0, -1).filter(function (x) { return x.fp === fp; })[0];
    notes.push(k + (older ? ' went BACK to an older value (first seen ' + older.at.slice(0, 16).replace('T', ' ') + ' UTC)' : fp === '-' ? ' was deleted' : ' changed'));
    h.push({ fp: fp, at: now });
    if (h.length > 6) h.shift();
  });
  try { P.setProperty('SECRET_WATCH', JSON.stringify(seen)); } catch (e) {}
  if (notes.length) logError_('Settings', 'secret changed', new Error(notes.join('; ') + '. Did someone save the Project Settings page? Reload that page before changing anything on it.'));
  return notes;
}

/* =====================================================================================
 * Telegram notifications to the store's group
 * Script Properties: TELEGRAM_BOT_TOKEN (from @BotFather, secret: never in the code), TELEGRAM_CHAT_ID (the group,
 * found with telegramFindChat), TELEGRAM_OFF (optional, comma list of kinds to silence: picklist, bulky, errors,
 * daily, tasks, requests, expiry, returns, receive). Without a token or chat id nothing is sent. Run installTelegramTrigger once for the 9 pm daily report.
 * ===================================================================================== */
function tgNotify_(kind, text) {
  const off = String(P.getProperty('TELEGRAM_OFF') || '').toLowerCase().split(/[\s,]+/);
  if (off.indexOf(kind) !== -1) return false;
  return tgSend_(text);
}
function tgSend_(text) {
  const token = P.getProperty('TELEGRAM_BOT_TOKEN'), chat = P.getProperty('TELEGRAM_CHAT_ID');
  if (!token || !chat) return false;
  try {
    const go = function (id) {
      return UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify({ chat_id: id, text: String(text).slice(0, 4000), disable_web_page_preview: true })
      });
    };
    let res = go(chat);
    const moved = res.getResponseCode() !== 200 && tgMigrated_(chat, res.getContentText());
    if (moved) res = go(moved);
    if (res.getResponseCode() !== 200) { console.error('Telegram ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('Telegram', e.message); return false; }   // never logError_ here: it would notify again
}
/** The group was upgraded to a supergroup: Telegram refuses the old id and names the new one (migrate_to_chat_id).
 *  Saves it as TELEGRAM_CHAT_ID (only when the refused id is the saved group) and returns it, else ''. */
function tgMigrated_(chat, body) {
  let j = null; try { j = JSON.parse(body); } catch (e) {}
  const to = j && j.parameters && j.parameters.migrate_to_chat_id;
  if (!to || String(chat) !== String(P.getProperty('TELEGRAM_CHAT_ID') || '')) return '';
  P.setProperty('TELEGRAM_CHAT_ID', String(to));
  console.warn('Telegram group moved to ' + to + ': TELEGRAM_CHAT_ID updated');
  return String(to);
}
/** Editor, once: after adding the bot to the group and writing any message there, finds the group and saves its id. */
function telegramFindChat() {
  const token = P.getProperty('TELEGRAM_BOT_TOKEN');
  if (!token) { Logger.log('Set TELEGRAM_BOT_TOKEN in Script Properties first (the token @BotFather gave you).'); return; }
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getUpdates', { muteHttpExceptions: true });
  const j = JSON.parse(res.getContentText());
  if (!j.ok) { Logger.log('Telegram refused the token: ' + (j.description || res.getResponseCode())); return; }
  const chats = {};
  (j.result || []).forEach(function (u) {
    const m = u.message || u.my_chat_member || u.channel_post || {}, c = m.chat;
    if (c && (c.type === 'group' || c.type === 'supergroup')) chats[c.id] = c.title || String(c.id);
  });
  // once the Tasks inbox runs (tgPoll), it reads the bot's messages first and keeps the groups it saw
  try { const g = JSON.parse(P.getProperty('TG_SEEN_GROUPS') || '{}'); Object.keys(g).forEach(function (id) { chats[id] = g[id] || id; }); } catch (e) {}
  const ids = Object.keys(chats);
  if (!ids.length) { Logger.log('No group found. Add the bot to the group, write any message in the group, then run this again.'); return; }
  ids.forEach(function (id) { Logger.log('Group: ' + chats[id] + '  id: ' + id); });
  if (ids.length === 1) {
    P.setProperty('TELEGRAM_CHAT_ID', ids[0]);
    Logger.log('Saved TELEGRAM_CHAT_ID. Sending a test message...');
    Logger.log(tgSend_('✅ بتفريند: الإشعارات تعمل في هذه المجموعة.') ? 'Test message sent.' : 'Test message failed: see the log above.');
  } else Logger.log('More than one group: copy the right id into TELEGRAM_CHAT_ID yourself.');
}
/** Editor: sends a test message to the group. */
function testTelegram() { Logger.log(tgSend_('✅ بتفريند: رسالة تجريبية.') ? 'Sent.' : 'Not sent: check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.'); }
/** Editor, once: the daily report at 21:00 (script time zone). */
function installTelegramTrigger() {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'dailyTelegramReport'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyTelegramReport').timeBased().atHour(21).everyDays(1).create();
  Logger.log('Daily Telegram report: every day around 21:00.');
}
/** Time trigger: the day in one message (same numbers as the Today tab) + products expired / expiring in 7 days. */
function dailyTelegramReport() {
  const d = dailySummary_(), L = [];
  L.push('📊 ملخص اليوم ' + d.date);
  if (d.pos && !d.pos.error) L.push('🛒 الكاشير: ' + d.pos.count + ' عملية · ' + d.pos.total + ' جنيه');
  L.push('✅ طلبات تم تجهيزها: ' + d.fulfilled.count + ' (' + d.fulfilled.qty + ' قطعة)');
  if (d.openOrders != null) L.push('⏳ طلبات مفتوحة: ' + d.openOrders);
  L.push('↩️ مرتجعات: ' + d.returns.count + ' (' + d.returns.qty + ' قطعة)');
  L.push('📥 استلام من الموردين: ' + d.received.qty + ' قطعة' + (d.received.extra ? ' · زيادة: ' + d.received.extra : '') +
    (d.received.rejected ? ' · مرفوض: ' + d.received.rejected : ''));
  L.push('🧾 قوائم التجميع: ' + d.pickLists.count);
  L.push('📷 صور الشحنات: ' + d.photos.qty + (d.returnPhotos && d.returnPhotos.qty ? ' · صور المرتجعات: ' + d.returnPhotos.qty : ''));
  if (d.bulky && d.bulky.count) L.push('📦 شحنات كبيرة الحجم: ' + d.bulky.count);
  try {
    const ex = expiryReport_({}).items.filter(function (x) { return x.stock > 0 && x.daysLeft <= 7; });
    const past = ex.filter(function (x) { return x.daysLeft < 0; }), soon = ex.filter(function (x) { return x.daysLeft >= 0; });
    if (past.length) L.push('⛔ منتهي الصلاحية وموجود بالمخزون: ' + past.length + '\n' + past.slice(0, 5).map(function (x) { return '  • ' + x.title + ' (' + x.expiry + ')'; }).join('\n'));
    if (soon.length) L.push('⚠️ تنتهي صلاحيته خلال 7 أيام: ' + soon.length + '\n' + soon.slice(0, 5).map(function (x) { return '  • ' + x.title + ' (' + x.expiry + ')'; }).join('\n'));
  } catch (e) { L.push('⚠️ تعذر فحص الصلاحية'); }
  L.push(d.errors.count ? '❗ أخطاء اليوم: ' + d.errors.count : '👍 لا توجد أخطاء اليوم');
  return tgNotify_('daily', L.join('\n'));
}

/* Weekly expiry alert (Telegram group, kind "expiry"): every Saturday around 10:00 (Friday is the day off), the
 * products still in stock that have expired or expire within EXPIRY_ALERT_DAYS (default 30), with stock, bin and
 * date, so the staff can pull them; plus how many expire within 90 days. The daily trigger is installed by itself
 * (ensureExpiryTrigger_, from the hourly syncBosta); sendExpiryAlertNow (editor) sends it at once. */
const EXPIRY_ALERT_WEEKDAY = 6;   // Utilities 'u': 1 = Monday .. 6 = Saturday .. 7 = Sunday
function ensureExpiryTrigger_() {
  const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'expiryWeeklyAlert'; });
  if (!has) ScriptApp.newTrigger('expiryWeeklyAlert').timeBased().atHour(10).everyDays(1).create();
  return !has;
}
/** Time trigger (daily at 10): sends only on Saturday, once a day. force = send now. */
function expiryWeeklyAlert(force) {
  force = force === true;
  const tz = Session.getScriptTimeZone(), now = new Date(), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  if (!force) {
    if (Number(Utilities.formatDate(now, tz, 'u')) !== EXPIRY_ALERT_WEEKDAY) return { skipped: 'not today' };
    if (P.getProperty('EXPIRY_ALERT_LAST') === today) return { skipped: 'sent' };
  }
  const days = Math.max(1, Math.min(EXPIRY_DAYS, Number(P.getProperty('EXPIRY_ALERT_DAYS')) || 30));
  const rep = expiryReport_({ refresh: true });
  const inStock = rep.items.filter(function (x) { return x.stock > 0; });
  const past = inStock.filter(function (x) { return x.daysLeft < 0; });
  const soon = inStock.filter(function (x) { return x.daysLeft >= 0 && x.daysLeft <= days; });
  const later = inStock.filter(function (x) { return x.daysLeft > days; }).length;
  const line = function (x) {
    const when = x.daysLeft < 0 ? 'انتهت منذ ' + (-x.daysLeft) + ' يوم' : x.daysLeft === 0 ? 'تنتهي اليوم' : 'بعد ' + x.daysLeft + ' يوم';
    return '• ' + x.title + '\n   ' + x.expiry + ' (' + when + ') · المخزون: ' + x.stock + (x.bin ? ' · الرف: ' + x.bin : '');
  };
  const parts = ['⏰ تنبيه الصلاحية الأسبوعي ' + today];
  if (past.length) parts.push('⛔ منتهي الصلاحية وموجود بالمخزون (' + past.length + '): اسحبه من الرفوف ولا ترسله\n' + past.map(line).join('\n'));
  if (soon.length) parts.push('⚠️ تنتهي صلاحيته خلال ' + days + ' يومًا (' + soon.length + '): بِعه أولًا أو أعِده إلى المورد\n' + soon.map(line).join('\n'));
  if (!past.length && !soon.length) parts.push('✅ لا توجد منتجات بالمخزون منتهية الصلاحية أو تنتهي خلال ' + days + ' يومًا.');
  if (later) parts.push('📅 تنتهي خلال ' + EXPIRY_DAYS + ' يومًا: ' + later + ' منتج آخر (التفاصيل في «أرقام اليوم»).');
  if (rep.truncated) parts.push('ℹ️ القائمة غير كاملة: المنتجات كثيرة، وتُعرض القائمة كاملة في «أرقام اليوم».');
  // Telegram takes up to 4096 characters per message: split between lines
  const msgs = [];
  let cur = '';
  parts.join('\n\n').split('\n').forEach(function (l) {
    if (cur && (cur + '\n' + l).length > 3800) { msgs.push(cur); cur = l; } else cur = cur ? cur + '\n' + l : l;
  });
  if (cur) msgs.push(cur);
  let sent = 0;
  msgs.forEach(function (m) { if (tgNotify_('expiry', m)) sent++; });
  if (!force) P.setProperty('EXPIRY_ALERT_LAST', today);
  return { ok: true, expired: past.length, soon: soon.length, later: later, messages: msgs.length, sent: sent };
}
/** Run from the editor: sends the expiry alert now. */
function sendExpiryAlertNow() { return expiryWeeklyAlert(true); }

/* =====================================================================================
 * Tasks: jobs for the staff, reminders and done buttons on Telegram
 *
 * Tab "Tasks" in the app. Login "Tasks pass": the manager's pass (MANAGER_PIN in Script Properties) sees and edits
 * everything; each employee has their own pass (set by the manager in the app, stored only as a hash) and sees only
 * their own tasks, and can mark them done.
 * Sheets: TaskStaff (employees), Tasks (every task), TaskRepeats (weekly / monthly tasks that are made on their day).
 * Telegram (same bot as the group notices): each employee opens the bot once from their link in the app
 * (t.me/<bot>?start=<code>); after that every new task comes to them with a "done" button, and every morning a summary.
 * tgPoll (every minute) reads the bot's messages and button taps. Run installTasksTriggers once.
 * ===================================================================================== */
const TASK_SHEETS = {
  TaskStaff: ['Id', 'Name', 'PassHash', 'ChatId', 'LinkCode', 'Active', 'CreatedAt', 'Perms'],
  Tasks: ['Id', 'Title', 'Notes', 'EmployeeId', 'Due', 'Status', 'CreatedAt', 'DoneAt', 'DoneVia', 'RepeatId', 'Reminders', 'LastReminder'],
  TaskRepeats: ['Id', 'Title', 'Notes', 'EmployeeId', 'Freq', 'Day', 'DueDays', 'Active', 'LastMade', 'CreatedAt']
};
const TASK_ACTIONS = {
  tasksInit: function (r, who) { return tasksInit_(who); },
  taskSave: function (r, who) { return taskSave_(r, who); },
  taskDone: function (r, who) { return taskDone_(r, who); },
  taskDelete: function (r, who) { return taskDelete_(r, who); },
  staffSave: function (r, who) { return staffSave_(r, who); },
  staffDelete: function (r, who) { return staffDelete_(r, who); },
  staffRelink: function (r, who) { return staffRelink_(r, who); },
  repeatSave: function (r, who) { return repeatSave_(r, who); },
  repeatDelete: function (r, who) { return repeatDelete_(r, who); },
  taskRemind: function (r, who) { return taskRemind_(r, who); },
  staffRemind: function (r, who) { return staffRemind_(r, who); }
};
const WEEKDAYS_AR = ['', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد'];

function tasksApi_(r) {
  try {
    const who = taskWho_(r.tpin);
    if (/^req/.test(r.action)) needPerm_(who, 'customers');   // customer service; an employee's own tasks are always open
    return TASK_ACTIONS[r.action](r, who);
  } catch (err) {
    if (!err.user) logError_('Tasks', r.action, err);         // typing mistakes are shown in the app, not logged
    return { ok: false, error: String(err.message || err) };
  }
}
/** A mistake in what was typed (shown in the app; not an app fault, so not logged / sent to Telegram). */
function uerr_(msg) { const e = new Error(msg); e.user = true; return e; }
function passHash_(pin) {
  let salt = P.getProperty('TASK_SALT');
  if (!salt) { salt = Utilities.getUuid(); P.setProperty('TASK_SALT', salt); }
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8));
}
/** The employee with this pass (perms: null = the manager has not chosen their permissions yet), or null. */
function staffWho_(pin) {
  if (!pin) return null;
  const h = passHash_(pin), e = tRows_('TaskStaff').filter(function (x) { return x.Active !== false && x.PassHash === h; })[0];
  return e ? { manager: false, id: e.Id, name: e.Name, perms: permsOf_(e) } : null;
}
/** The manager (MANAGER_PIN) or one employee (their own pass). */
function taskWho_(pin) {
  pin = String(pin || '').trim();
  const mgr = P.getProperty('MANAGER_PIN');
  if (!mgr) throw uerr_('Set MANAGER_PIN in Script Properties (the manager\'s Tasks pass)');
  if (!loginOk_('Tasks', !!pin && pin === mgr, false)) {     // not the manager: maybe an employee
    const e = staffWho_(pin);
    if (!loginOk_('Tasks', !!e, true)) throw uerr_('Wrong Tasks pass');
    return e;
  }
  return { manager: true, name: 'Manager' };
}
function needManager_(who) { if (!who.manager) throw uerr_('Only the manager can do this'); }

// ---- sheets as lists of objects (row numbers kept in _row)
function tSheet_(name) {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID') || P.getProperty('SPREADSHEET_ID'));
  let s = ss.getSheetByName(name);
  if (!s) { s = ss.insertSheet(name); s.appendRow(TASK_SHEETS[name]); s.setFrozenRows(1); }
  else if (!tHeadOk_[name]) {         // a sheet made by an older version: add the headings of new columns (once per run)
    const head = TASK_SHEETS[name], have = s.getRange(1, 1, 1, head.length).getValues()[0];
    head.forEach(function (h, i) { if (!have[i]) s.getRange(1, i + 1).setValue(h); });
  }
  tHeadOk_[name] = true;
  return s;
}
const tHeadOk_ = {};
function tRows_(name) {
  const s = tSheet_(name), n = s.getLastRow(), head = TASK_SHEETS[name];
  if (n < 2) return [];
  return s.getRange(2, 1, n - 1, head.length).getValues().map(function (v, i) {
    const o = { _row: i + 2 };
    head.forEach(function (h, k) { o[h] = typeof v[k] === 'string' ? v[k].replace(/^'/, '') : v[k]; });
    return o;
  }).filter(function (o) { return o.Id; });
}
function tCell_(v) {
  if (v === true || v === false || typeof v === 'number' || v instanceof Date) return v;
  return v == null || v === '' ? '' : "'" + String(v);        // text stays text (dates, ids, chat ids)
}
function tPut_(name, o) {
  const s = tSheet_(name), head = TASK_SHEETS[name], row = head.map(function (h) { return tCell_(o[h]); });
  if (o._row) s.getRange(o._row, 1, 1, head.length).setValues([row]);
  else { s.getRange(s.getLastRow() + 1, 1, 1, head.length).setValues([row]); o._row = s.getLastRow(); }
  return o;
}
/* A new row id. Two ids made in the same millisecond (one run saving several rows, e.g. the morning tasks) once matched
 * (1 in 1296): a counter for this run + 4 random characters keep them apart. */
let tIdSeq_ = 0;
function tId_(prefix) {
  tIdSeq_ = (tIdSeq_ + 1) % 1296;
  return prefix + Date.now().toString(36) + ('0' + tIdSeq_.toString(36)).slice(-2) +
    ('000' + Math.floor(Math.random() * 1679616).toString(36)).slice(-4);
}
function withTaskLock_(fn) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { throw uerr_('The app is busy right now. Try again in a minute.'); }
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---- dates (script time zone): "yyyy-MM-dd" and "yyyy-MM-dd HH:mm" texts
function taskToday_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function taskNow_() { return taskToday_() + ' ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm'); }
function dayInfo_(ymd) {   // weekday 1 = Monday .. 7 = Sunday, day of month, days in the month
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd), d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return { wd: d.getUTCDay() || 7, day: +m[3], last: new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate() };
}
function addDays_(ymd, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd), d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}
function cleanDue_(v) {
  v = String(v || '').trim().replace('T', ' ');
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(v)) throw uerr_('Due date must be a date (and optional time)');
  return v;
}
function isLate_(due) { return !!due && (due.length > 10 ? due : due + ' 23:59') < taskNow_(); }

// ---- what the app shows
function staffOut_(e, bot) {
  return { id: e.Id, name: e.Name, active: e.Active !== false, linked: !!e.ChatId, link: bot && e.LinkCode ? 'https://t.me/' + bot + '?start=' + e.LinkCode : '' };
}
function taskOut_(t, names) {
  return { id: t.Id, title: t.Title, notes: t.Notes, employeeId: t.EmployeeId, employee: names[t.EmployeeId] || '', due: t.Due, status: t.Status,
    late: t.Status === 'open' && isLate_(t.Due), createdAt: t.CreatedAt ? new Date(t.CreatedAt).toISOString() : '',
    doneAt: t.DoneAt ? new Date(t.DoneAt).toISOString() : '', doneVia: t.DoneVia || '', repeatId: t.RepeatId || '',
    reminders: Number(t.Reminders) || 0, lastReminder: t.LastReminder ? new Date(t.LastReminder).toISOString() : '' };
}
function tasksInit_(who) {
  const staff = tRows_('TaskStaff'), names = {};
  staff.forEach(function (e) { names[e.Id] = e.Name; });
  const since = Date.now() - (who.manager ? 30 : 7) * 864e5;
  const tasks = tRows_('Tasks').filter(function (t) {
    if (t.Status === 'cancelled') return false;
    if (!who.manager && t.EmployeeId !== who.id) return false;
    return t.Status === 'open' || (t.DoneAt && new Date(t.DoneAt).getTime() >= since);
  }).map(function (t) { return taskOut_(t, names); })
    .sort(function (a, b) { return (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || String(a.due).localeCompare(String(b.due)); });
  const out = { ok: true, role: who.manager ? 'manager' : 'employee', me: who.name, today: taskToday_(), tasks: tasks };
  if (who.manager) {
    let bot = '';
    try { bot = tgBotName_(); } catch (e) {}
    out.bot = bot;
    out.telegram = !!P.getProperty('TELEGRAM_BOT_TOKEN');
    out.staff = staff.map(function (e) { return staffOut_(e, bot); }).filter(function (e) { return e.active; });
    out.repeats = tRows_('TaskRepeats').filter(function (x) { return x.Active !== false; }).map(function (x) {
      return { id: x.Id, title: x.Title, notes: x.Notes, employeeId: x.EmployeeId, employee: names[x.EmployeeId] || '', freq: x.Freq, day: Number(x.Day), dueDays: Number(x.DueDays) || 0, lastMade: x.LastMade || '' };
    });
  }
  return out;
}

// ---- tasks
function taskSave_(r, who) {
  needManager_(who);
  const t = r.task || {}, title = String(t.title || '').trim().slice(0, 300);
  if (!title) throw uerr_('Write the task');
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === t.employeeId && e.Active !== false; })[0];
  if (!emp) throw uerr_('Choose the employee');
  const due = cleanDue_(t.due);
  return withTaskLock_(function () {
    let row = t.id ? tRows_('Tasks').filter(function (x) { return x.Id === t.id; })[0] : null;
    if (t.id && !row) throw uerr_('Task not found');
    const isNew = !row, moved = row && (row.EmployeeId !== emp.Id || row.Due !== due || row.Title !== title);
    row = Object.assign(row || { Id: tId_('T'), Status: 'open', CreatedAt: new Date(), DoneAt: '', DoneVia: '', RepeatId: '' },
      { Title: title, Notes: String(t.notes || '').trim().slice(0, 1000), EmployeeId: emp.Id, Due: due });
    tPut_('Tasks', row);
    logActivity_('Tasks', isNew ? 'new' : 'edit', title, 0, { employee: emp.Name, due: due });
    let sent = false;
    if ((isNew || moved) && row.Status === 'open') sent = sendTask_(row, emp, isNew ? '' : '✏️ تعديل على مهمة');
    return { ok: true, id: row.Id, sent: sent, linked: !!emp.ChatId };
  });
}
function taskDone_(r, who) {
  return withTaskLock_(function () {
    const t = tRows_('Tasks').filter(function (x) { return x.Id === r.id; })[0];
    if (!t || t.Status === 'cancelled') throw uerr_('Task not found');
    if (!who.manager && t.EmployeeId !== who.id) throw uerr_('This is not your task');
    const done = r.done !== false;
    markTask_(t, done, who.manager ? 'manager' : 'app');
    return { ok: true, id: t.Id, status: t.Status };
  });
}
function markTask_(t, done, via) {
  t.Status = done ? 'done' : 'open'; t.DoneAt = done ? new Date() : ''; t.DoneVia = done ? via : '';
  tPut_('Tasks', t);
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === t.EmployeeId; })[0] || {};
  logActivity_('Tasks', done ? 'done' : 'reopen', t.Title, 0, { employee: emp.Name || '', via: via });
  if (done) tgNotify_('tasks', '✅ أنجز ' + (emp.Name || '') + ' المهمة: ' + t.Title + (isLate_(t.Due) ? ' (متأخرة، كان موعدها ' + t.Due + ')' : ''));
}
/* Manual reminders (manager): one open task again to its employee (with the done button and an optional short message),
 * or all of an employee's open tasks at once. The group gets a copy. The notice sent when the task was made is unchanged. */
function taskRemind_(r, who) {
  needManager_(who);
  const msg = String(r.message || '').trim().slice(0, 300);
  const t = tRows_('Tasks').filter(function (x) { return x.Id === r.id; })[0];
  if (!t || t.Status === 'cancelled') throw uerr_('Task not found');
  if (t.Status !== 'open') throw uerr_('This task is already done');
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === t.EmployeeId && e.Active !== false; })[0];
  if (!emp) throw uerr_('Employee not found');
  const late = isLate_(t.Due);
  const sent = emp.ChatId ? !!tgApi_('sendMessage', { chat_id: emp.ChatId,
    text: ('🔔 تذكير بمهمة' + (late ? ' (متأخرة)' : '') + '\n\n' + t.Title + (t.Notes ? '\n\n📝 ' + t.Notes : '') + '\n\n⏰ الموعد النهائي: ' + dueText_(t.Due) +
      (msg ? '\n\n💬 ' + msg : '')).slice(0, 4000),
    reply_markup: { inline_keyboard: [[{ text: '✅ أنجزت', callback_data: 'td:' + t.Id }]] } }) : false;
  const group = tgRemindGroup_('🔔 تذكير لـ ' + emp.Name + ': ' + t.Title + '\n⏰ ' + dueText_(t.Due) + (late ? ' (متأخرة)' : '') + (msg ? '\n💬 ' + msg : ''));
  withTaskLock_(function () {
    const cur = tRows_('Tasks').filter(function (x) { return x.Id === t.Id; })[0];
    cur.Reminders = (Number(cur.Reminders) || 0) + 1; cur.LastReminder = new Date(); tPut_('Tasks', cur);
    t.Reminders = cur.Reminders; t.LastReminder = cur.LastReminder;
  });
  logActivity_('Tasks', 'reminder', t.Title, 1, { employee: emp.Name, sent: sent, group: group.sent });
  const names = {}; names[emp.Id] = emp.Name;
  return { ok: true, sent: sent, linked: !!emp.ChatId, group: group.sent, groupWhy: group.why, task: taskOut_(t, names) };
}
function staffRemind_(r, who) {
  needManager_(who);
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === r.id && e.Active !== false; })[0];
  if (!emp) throw uerr_('Employee not found');
  const open = tRows_('Tasks').filter(function (t) { return t.EmployeeId === emp.Id && t.Status === 'open'; });
  if (!open.length) throw uerr_('This employee has no open tasks');
  const msg = String(r.message || '').trim().slice(0, 300);
  const sent = emp.ChatId ? !!sendOpenList_(emp, '🔔 تذكير بمهامك المفتوحة (' + open.length + ')' + (msg ? '\n💬 ' + msg : '')) : false;
  const group = tgRemindGroup_('🔔 تذكير لـ ' + emp.Name + ' بمهامه المفتوحة: ' + open.length + (msg ? '\n💬 ' + msg : ''));
  withTaskLock_(function () {
    tRows_('Tasks').forEach(function (t) {
      if (t.EmployeeId === emp.Id && t.Status === 'open') { t.Reminders = (Number(t.Reminders) || 0) + 1; t.LastReminder = new Date(); tPut_('Tasks', t); }
    });
  });
  logActivity_('Tasks', 'reminder all', emp.Name, open.length, { sent: sent, group: group.sent });
  return { ok: true, sent: sent, linked: !!emp.ChatId, group: group.sent, groupWhy: group.why, count: open.length };
}
/** The group copy of a manual reminder: the manager asked for it, so it is sent even when `tasks` is in TELEGRAM_OFF
 *  (that switch silences the automatic task notices). Returns {sent, why}: why = 'setup' (no bot token / group id) or
 *  'refused' (Telegram refused it: bot removed from the group, wrong group id). */
function tgRemindGroup_(text) {
  if (!P.getProperty('TELEGRAM_BOT_TOKEN') || !P.getProperty('TELEGRAM_CHAT_ID')) return { sent: false, why: 'setup' };
  return tgSend_(text) ? { sent: true, why: '' } : { sent: false, why: 'refused' };
}
function taskDelete_(r, who) {
  needManager_(who);
  return withTaskLock_(function () {
    const t = tRows_('Tasks').filter(function (x) { return x.Id === r.id; })[0];
    if (!t) throw uerr_('Task not found');
    t.Status = 'cancelled'; tPut_('Tasks', t);
    logActivity_('Tasks', 'delete', t.Title, 0);
    return { ok: true };
  });
}

// ---- employees
function staffSave_(r, who) {
  needManager_(who);
  const e = r.staff || {}, name = String(e.name || '').trim().slice(0, 60), pin = String(e.pin || '').trim();
  if (!name) throw uerr_('Write the employee\'s name');
  if (pin && pin.length < 4) throw uerr_('The pass must be at least 4 characters');
  return withTaskLock_(function () {
    const all = tRows_('TaskStaff');
    let row = e.id ? all.filter(function (x) { return x.Id === e.id; })[0] : null;
    if (e.id && !row) throw uerr_('Employee not found');
    if (!row && !pin) throw uerr_('Choose a pass for the employee');
    if (pin) {
      if (pin === P.getProperty('MANAGER_PIN')) throw uerr_('This pass is the manager\'s: choose another');
      if (isSectionPass_(pin)) throw uerr_('This is the shared pass of a section: choose another');
      const h = passHash_(pin);
      if (all.some(function (x) { return x.Active !== false && x.PassHash === h && x.Id !== (row && row.Id); })) throw uerr_('Another employee has this pass: choose another');
    }
    row = Object.assign(row || { Id: tId_('E'), ChatId: '', LinkCode: tLinkCode_(), Active: true, CreatedAt: new Date() }, { Name: name });
    if (pin) row.PassHash = passHash_(pin);
    tPut_('TaskStaff', row);
    logActivity_('Tasks', e.id ? 'edit employee' : 'new employee', name, 0);
    let bot = ''; try { bot = tgBotName_(); } catch (x) {}
    return { ok: true, staff: staffOut_(row, bot) };
  });
}
function tLinkCode_() { return Utilities.getUuid().replace(/[^a-z0-9]/gi, '').slice(0, 16); }
function staffDelete_(r, who) {
  needManager_(who);
  return withTaskLock_(function () {
    const e = tRows_('TaskStaff').filter(function (x) { return x.Id === r.id; })[0];
    if (!e) throw uerr_('Employee not found');
    e.Active = false; e.PassHash = ''; e.ChatId = ''; e.LinkCode = ''; e.Perms = '';
    tPut_('TaskStaff', e);
    logActivity_('Tasks', 'remove employee', e.Name, 0);
    return { ok: true };
  });
}
/** A new Telegram link for an employee (e.g. new phone): the old chat stops getting tasks until the link is opened. */
function staffRelink_(r, who) {
  needManager_(who);
  return withTaskLock_(function () {
    const e = tRows_('TaskStaff').filter(function (x) { return x.Id === r.id && x.Active !== false; })[0];
    if (!e) throw uerr_('Employee not found');
    e.ChatId = ''; e.LinkCode = tLinkCode_(); tPut_('TaskStaff', e);
    let bot = ''; try { bot = tgBotName_(); } catch (x) {}
    return { ok: true, staff: staffOut_(e, bot) };
  });
}

// ---- weekly / monthly tasks
function repeatSave_(r, who) {
  needManager_(who);
  const x = r.repeat || {}, title = String(x.title || '').trim().slice(0, 300);
  if (!title) throw uerr_('Write the task');
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === x.employeeId && e.Active !== false; })[0];
  if (!emp) throw uerr_('Choose the employee');
  const freq = x.freq === 'monthly' ? 'monthly' : 'weekly', day = Math.round(Number(x.day));
  if (freq === 'weekly' ? !(day >= 1 && day <= 7) : !(day >= 1 && day <= 31)) throw uerr_('Choose the day');
  const dueDays = Math.max(0, Math.min(60, Math.round(Number(x.dueDays) || 0)));
  const res = withTaskLock_(function () {
    let row = x.id ? tRows_('TaskRepeats').filter(function (y) { return y.Id === x.id; })[0] : null;
    if (x.id && !row) throw uerr_('Not found');
    row = Object.assign(row || { Id: tId_('R'), Active: true, LastMade: '', CreatedAt: new Date() },
      { Title: title, Notes: String(x.notes || '').trim().slice(0, 1000), EmployeeId: emp.Id, Freq: freq, Day: day, DueDays: dueDays });
    tPut_('TaskRepeats', row);
    logActivity_('Tasks', x.id ? 'edit repeat' : 'new repeat', title, 0, { employee: emp.Name, freq: freq, day: day });
    return row;
  });
  // its day is today: make today's task now (after the morning run it would wait a week / month)
  const made = makeRepeats_(taskToday_(), true, res.Id);
  return { ok: true, id: res.Id, madeToday: made };
}
function repeatDelete_(r, who) {
  needManager_(who);
  return withTaskLock_(function () {
    const x = tRows_('TaskRepeats').filter(function (y) { return y.Id === r.id; })[0];
    if (!x) throw uerr_('Not found');
    x.Active = false; tPut_('TaskRepeats', x);
    logActivity_('Tasks', 'delete repeat', x.Title, 0);
    return { ok: true };
  });
}
/** Makes today's tasks from the weekly / monthly list (each once a day). notify: send each to its employee now. */
function makeRepeats_(ymd, notify, onlyId) {
  const di = dayInfo_(ymd), staff = {};
  tRows_('TaskStaff').forEach(function (e) { staff[e.Id] = e; });
  let made = 0;
  withTaskLock_(function () {
    tRows_('TaskRepeats').forEach(function (x) {
      if (x.Active === false || (onlyId && x.Id !== onlyId) || x.LastMade === ymd) return;
      const day = Number(x.Day), due = x.Freq === 'monthly' ? (di.day === day || (day > di.last && di.day === di.last)) : di.wd === day;
      const emp = staff[x.EmployeeId];
      if (!due || !emp || emp.Active === false) return;
      const t = tPut_('Tasks', { Id: tId_('T'), Title: x.Title, Notes: x.Notes, EmployeeId: x.EmployeeId, Due: addDays_(ymd, Number(x.DueDays) || 0),
        Status: 'open', CreatedAt: new Date(), DoneAt: '', DoneVia: '', RepeatId: x.Id });
      x.LastMade = ymd; tPut_('TaskRepeats', x); made++;
      if (notify) sendTask_(t, emp, '🔁 مهمة دورية');
    });
  });
  return made;
}

// ---- Telegram: messages to one employee, the bot's inbox (every minute), the morning summary
function tgApi_(method, payload, retried) {
  const token = P.getProperty('TELEGRAM_BOT_TOKEN');
  if (!token) return null;
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(payload || {}) });
  let j = null; try { j = JSON.parse(res.getContentText()); } catch (e) {}
  if ((!j || !j.ok) && payload && payload.chat_id && !retried) {
    const to = tgMigrated_(payload.chat_id, res.getContentText());
    if (to) return tgApi_(method, Object.assign({}, payload, { chat_id: to }), true);
  }
  if (!j || !j.ok) { console.error('Telegram ' + method + ' ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300)); return null; }
  return j.result;
}
function tgBotName_() {
  const c = CacheService.getScriptCache(), hit = c.get('tg_bot_name');
  if (hit) return hit;
  const me = tgApi_('getMe');
  if (!me || !me.username) return '';
  c.put('tg_bot_name', me.username, 6 * 3600);
  return me.username;
}
function dueText_(due) {
  if (!due) return '';
  const di = dayInfo_(due), today = taskToday_();
  const when = due.slice(0, 10) === today ? 'اليوم' : due.slice(0, 10) === addDays_(today, 1) ? 'غدًا' : WEEKDAYS_AR[di.wd] + ' ' + due.slice(0, 10);
  return when + (due.length > 10 ? ' الساعة ' + due.slice(11) : '');
}
function taskLine_(t) {
  return (isLate_(t.Due) ? '⛔ ' : '▫️ ') + t.Title + '\n   ⏰ ' + dueText_(t.Due) + (isLate_(t.Due) ? ' (متأخرة)' : '');
}
function doneButton_(t) { return { text: '✅ أنجزت: ' + String(t.Title).slice(0, 40), callback_data: 'td:' + t.Id }; }
/** One task to its employee, with a "done" button. False when the employee has not linked Telegram (or no bot). */
function sendTask_(t, emp, head) {
  if (!emp) return false;
  // the group sees every task given out (also to employees who have not linked Telegram yet)
  tgNotify_('tasks', (head || '📌 مهمة جديدة') + ' — ' + emp.Name + '\n' + t.Title + '\n⏰ ' + dueText_(t.Due));
  if (!emp.ChatId) return false;
  const text = (head || '📌 مهمة جديدة') + '\n\n' + t.Title + (t.Notes ? '\n\n📝 ' + t.Notes : '') + '\n\n⏰ الموعد النهائي: ' + dueText_(t.Due);
  return !!tgApi_('sendMessage', { chat_id: emp.ChatId, text: text.slice(0, 4000), reply_markup: { inline_keyboard: [[{ text: '✅ أنجزت', callback_data: 'td:' + t.Id }]] } });
}
function sendOpenList_(emp, head) {
  const open = tRows_('Tasks').filter(function (t) { return t.EmployeeId === emp.Id && t.Status === 'open'; })
    .sort(function (a, b) { return String(a.Due).localeCompare(String(b.Due)); });
  if (!open.length) return tgApi_('sendMessage', { chat_id: emp.ChatId, text: (head ? head + '\n\n' : '') + 'لا توجد مهام مفتوحة 👍' });
  const shown = open.slice(0, 25);
  return tgApi_('sendMessage', { chat_id: emp.ChatId,
    text: ((head ? head + '\n\n' : '') + shown.map(taskLine_).join('\n') + (open.length > 25 ? '\n… و' + (open.length - 25) + ' مهام أخرى في التطبيق' : '')).slice(0, 4000),
    reply_markup: { inline_keyboard: shown.map(function (t) { return [doneButton_(t)]; }) } });
}
/** Time trigger, every minute (it skips itself, see saveOn_): the bot's new messages (employees linking with /start <code>, /tasks) and "done" taps. */
function tgPoll(e) {
  if (!P.getProperty('TELEGRAM_BOT_TOKEN')) return;
  if (isTrigger_(e) && saveOn_() && throttled_('tgpoll', quietHour_(cairoHour_()) ? 14 * 60 : 270)) return;   // 5 min by day, 15 min at night
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return;                       // the previous run is still busy
  let ups;
  try {
    const offset = Number(P.getProperty('TG_OFFSET')) || 0;
    ups = tgApi_('getUpdates', { offset: offset, timeout: 0, allowed_updates: ['message', 'callback_query'] }) || [];
    if (ups.length) P.setProperty('TG_OFFSET', String(ups[ups.length - 1].update_id + 1));
  } finally { lock.releaseLock(); }
  ups.forEach(function (u) { try { tgHandle_(u); } catch (e) { console.error('tgHandle_', e.message); } });
}
function tgHandle_(u) {
  const staff = tRows_('TaskStaff').filter(function (e) { return e.Active !== false; });
  if (u.callback_query) {
    const qa = /^(ia|in|rf|rp|rr):(\w+)$/.exec(u.callback_query.data || '');
    if (qa) { reqAnswer_(u.callback_query, qa); return; }        // inspection answer in the group
    const q = u.callback_query, m = /^td:(\w+)$/.exec(q.data || ''), chat = String(q.from && q.from.id);
    const emp = staff.filter(function (e) { return String(e.ChatId) === chat; })[0];
    let say = '';
    if (!m) say = '؟';
    else if (!emp) say = 'حسابك غير مرتبط: افتح رابط الربط الذي يرسله المدير';
    else withTaskLock_(function () {
      const t = tRows_('Tasks').filter(function (x) { return x.Id === m[1]; })[0];
      if (!t || t.Status === 'cancelled') say = 'تم إلغاء هذه المهمة';
      else if (t.EmployeeId !== emp.Id) say = 'هذه المهمة ليست لك';
      else if (t.Status === 'done') say = 'سُجِّلت منجزة من قبل ✅';
      else { markTask_(t, true, 'telegram'); say = 'تم التسجيل ✅'; }
    });
    tgApi_('answerCallbackQuery', { callback_query_id: q.id, text: say });
    if (q.message && /تم التسجيل|من قبل/.test(say) && q.message.reply_markup) {
      // take the tapped button off the message (others stay)
      const rows = (q.message.reply_markup.inline_keyboard || []).filter(function (row) { return !row.some(function (b) { return b.callback_data === q.data; }); });
      if (rows.length === (q.message.reply_markup.inline_keyboard || []).length - 1 && rows.length === 0)
        tgApi_('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: String(q.message.text || '').slice(0, 3900) + '\n\n✅ أُنجزت' });
      else tgApi_('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: rows } });
    }
    return;
  }
  const msg = u.message;
  if (!msg || !msg.chat) return;
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {   // for telegramFindChat: the bot reads its messages here now
    if (msg.reply_to_message) { try { noteTgReply_(msg, staff); } catch (e) { console.error('note reply', e.message); } }   // a reply to a note
    try { const g = JSON.parse(P.getProperty('TG_SEEN_GROUPS') || '{}'); g[msg.chat.id] = msg.chat.title || ''; P.setProperty('TG_SEEN_GROUPS', JSON.stringify(g)); } catch (e) {}
    return;
  }
  if (msg.chat.type !== 'private') return;
  const text = String(msg.text || '').trim(), chat = String(msg.chat.id);
  const start = /^\/start(?:\s+(\w+))?/.exec(text);
  if (start && start[1]) {
    const emp = staff.filter(function (e) { return e.LinkCode && e.LinkCode === start[1]; })[0];
    if (!emp) { tgApi_('sendMessage', { chat_id: chat, text: 'هذا الرابط قديم أو غير صحيح. اطلب رابطًا جديدًا من المدير.' }); return; }
    withTaskLock_(function () {
      // one chat = one employee: an older link of the same chat is removed
      staff.forEach(function (e) { if (String(e.ChatId) === chat && e.Id !== emp.Id) { e.ChatId = ''; tPut_('TaskStaff', e); } });
      emp.ChatId = chat; emp.LinkCode = tLinkCode_(); tPut_('TaskStaff', emp);   // the used link stops working
    });
    logActivity_('Tasks', 'telegram linked', emp.Name, 0);
    tgNotify_('tasks', '🔗 ربط ' + emp.Name + ' حسابه على تيليجرام بمهامه.');
    sendOpenList_(emp, 'أهلًا ' + emp.Name + ' 👋\nتم ربط حسابك بمهامك في بتفريند. ستصلك هنا كل مهمة جديدة، وملخص كل صباح.\nاكتب /tasks في أي وقت لعرض مهامك.');
    return;
  }
  const emp = staff.filter(function (e) { return String(e.ChatId) === chat; })[0];
  if (!emp) { tgApi_('sendMessage', { chat_id: chat, text: 'أهلًا 👋 افتح رابط الربط الذي سيرسله إليك المدير من تطبيق بتفريند.' }); return; }
  if (/^\/(tasks|start)\b|مهام/.test(text)) sendOpenList_(emp, '📋 مهامك المفتوحة');
}
/** Time trigger, every morning: makes today's weekly / monthly tasks, then sends each employee their open tasks. */
function tasksMorning() {
  const today = taskToday_();
  try { makeRepeats_(today, false); } catch (e) { logError_('Tasks', 'repeats', e); }
  try { evalReminder_(today); } catch (e) { logError_('Tasks', 'evaluation reminder', e); }
  // the group: one message with everyone's open tasks
  try {
    const open = tRows_('Tasks').filter(function (t) { return t.Status === 'open'; }), L = [];
    tRows_('TaskStaff').forEach(function (e) {
      if (e.Active === false) return;
      const mine = open.filter(function (t) { return t.EmployeeId === e.Id; }).sort(function (a, b) { return String(a.Due).localeCompare(String(b.Due)); });
      if (mine.length) L.push('👤 ' + e.Name + ' (' + mine.length + ')\n' + mine.slice(0, 10).map(taskLine_).join('\n'));
    });
    if (L.length) tgNotify_('tasks', ('☀️ مهام اليوم المفتوحة\n\n' + L.join('\n\n')).slice(0, 4000));
  } catch (e) { console.error('morning group', e.message); }
  tRows_('TaskStaff').forEach(function (e) {
    if (e.Active === false || !e.ChatId) return;
    try { sendOpenList_(e, '☀️ صباح الخير ' + e.Name + '\nمهامك اليوم:'); } catch (x) { console.error('morning', e.Name, x.message); }
  });
}
/** Run from the editor, once: the bot inbox (every minute) and the morning summary (around 9:00). */
function installTasksTriggers() {
  ScriptApp.getProjectTriggers().filter(function (t) { return ['tgPoll', 'tasksMorning'].indexOf(t.getHandlerFunction()) !== -1; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tgPoll').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('tasksMorning').timeBased().atHour(9).everyDays(1).create();
  Logger.log('Tasks: bot inbox every minute, morning summary around 9:00.');
  try { SpreadsheetApp.getUi().alert('✅ تم تشغيل نظام المهام: يقرأ البوت الرسائل كل دقيقة، ويُرسَل الملخص كل صباح نحو الساعة 9.'); } catch (e) {}
}

/* =====================================================================================
 * Customer service (tab "Customer service"): order cancel / change requests, delivery inspection requests and
 * customer complaints. Login: the Tasks pass (manager or employee), so each entry records who wrote it.
 * Every new entry and every change is announced in the Telegram group (kind "requests"). An inspection request
 * carries two buttons in the group (allow / do not allow); the answer and who gave it are saved and shown in the app.
 * Sheet "Requests" (one row per entry).
 * ===================================================================================== */
TASK_SHEETS.Requests = ['Id', 'Kind', 'Order', 'Customer', 'Phone', 'Channel', 'Category', 'Details', 'Status', 'CreatedAt', 'CreatedBy',
  'UpdatedAt', 'UpdatedBy', 'Note', 'OrderInfo', 'Photos', 'Replies', 'Files', 'TgMsg'];
const REQ_KINDS = { cancel: 'إلغاء طلب', edit: 'تعديل طلب', ret: 'إرجاع', exchange: 'استبدال', inspect: 'معاينة', complaint: 'شكوى' };
const REQ_PHOTO_KINDS = { complaint: 1, ret: 1, exchange: 1 };   // the kinds that can carry photos
const REQ_STATUS = {   // the statuses each kind can have; the first is the starting one
  cancel: ['open', 'done', 'rejected'], edit: ['open', 'done', 'rejected'], ret: ['pending', 'free', 'paid', 'rejected', 'done'], exchange: ['pending', 'free', 'paid', 'rejected', 'done'],
  inspect: ['pending', 'allowed', 'denied'], complaint: ['open', 'working', 'resolved']
};
const REQ_STATUS_AR = { open: 'مفتوح', done: 'تم التنفيذ', rejected: 'مرفوض', pending: 'في انتظار الرد', allowed: 'مسموح بالمعاينة',
  denied: 'غير مسموح بالمعاينة', working: 'قيد المتابعة', resolved: 'تم الحل', free: 'موافَق عليه — مجانًا', paid: 'موافَق عليه — على حساب العميل' };
// still to handle (shown under "Open" in the app, kept in the list whatever their age)
const REQ_OPEN = { open: 1, pending: 1, working: 1, free: 1, paid: 1 };
// return / exchange: the approval (free, customer pays, or refused) is the manager's (app) or the group's (Telegram)
const REQ_DECISIONS = { free: 1, paid: 1, rejected: 1 };
function reqApprovalButtons_(id) {
  return { inline_keyboard: [[{ text: '✅ موافقة — مجاني', callback_data: 'rf:' + id }, { text: '✅ موافقة — على حساب العميل', callback_data: 'rp:' + id }],
    [{ text: '❌ رفض', callback_data: 'rr:' + id }]] };
}
const COMPLAINT_CATS = { quality: 'جودة المنتج', late: 'تأخر التوصيل', wrong: 'منتج خطأ أو ناقص', damaged: 'منتج تالف', staff: 'تعامل الموظفين',
  price: 'السعر', delivery: 'شركة الشحن', other: 'أخرى' };
const COMPLAINT_CHANNELS = { phone: 'مكالمة', whatsapp: 'واتساب', facebook: 'فيسبوك', instagram: 'إنستجرام', store: 'في المحل', other: 'أخرى' };
Object.assign(TASK_ACTIONS, {
  reqInit: function (r, who) { return reqInit_(r, who); },
  reqSave: function (r, who) { return reqSave_(r, who); },
  reqStatus: function (r, who) { return reqStatus_(r, who); },
  reqAddPhotos: function (r, who) { return reqAddPhotos_(r, who); },
  reqPhotos: function (r, who) { return reqPhotos_(r, who); },
  reqPrint: function (r, who) { return reqPrint_(r, who); },
  reqReply: function (r, who) { return noteReply_(r, who); },
  reqFiles: function (r, who) { return noteFiles_(r, who); },
  reqFile: function (r, who) { return noteFile_(r, who); },
  reqShipments: function () { return followList_(); },
  reqShipmentCheck: function (r) { return followCheck_(r); },
  reqShipmentMark: function (r, who) { return followMark_(r, who); },
  reqOrderCard: function (r) { return orderCard_(r); },
  reqOrderPhotos: function (r) { return orderPhotosOf_(r); }
});

function reqOut_(x) {
  let info = null; try { info = x.OrderInfo ? JSON.parse(x.OrderInfo) : null; } catch (e) {}
  return { id: x.Id, kind: x.Kind, order: x.Order, customer: x.Customer, phone: x.Phone, channel: x.Channel, category: x.Category,
    details: x.Details, status: x.Status, createdAt: x.CreatedAt ? new Date(x.CreatedAt).toISOString() : '', createdBy: x.CreatedBy,
    updatedAt: x.UpdatedAt ? new Date(x.UpdatedAt).toISOString() : '', updatedBy: x.UpdatedBy || '', note: x.Note || '', info: info,
    photos: reqPhotoIds_(x).length, topic: x.Kind === 'note' ? x.Category : undefined,
    replies: x.Kind === 'note' ? noteJson_(x.Replies).map(function (y) { return { at: y.at, by: y.by, text: y.text, via: y.via, files: (y.files || []).length }; }) : undefined,
    files: x.Kind === 'note' ? noteAllFiles_(x).length : undefined };
}

/* ---- Complaint photos: saved in the Drive folder "Complaint Photos" (COMPLAINT_FOLDER_ID), their ids in the row's
 * Photos column (JSON list). Shown in the app as small thumbnails read through the server (Drive files are private),
 * and sent to the Telegram group. At most 5 photos per save, 10 per complaint. */
const REQ_MAX_PHOTOS = 10;
function reqPhotoIds_(x) { try { const a = JSON.parse(x.Photos || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function reqPhotoFolder_() {
  const id = P.getProperty('COMPLAINT_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* deleted: make a new one */ } }
  const f = DriveApp.createFolder('Customer Service Photos');
  P.setProperty('COMPLAINT_FOLDER_ID', f.getId());
  return f;
}
function reqCheckPhotos_(photos) {
  photos = (photos || []).filter(Boolean);
  if (photos.length > 5) throw uerr_('At most 5 photos at a time');
  photos.forEach(function (d) {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(String(d))) throw uerr_('Not a photo');
    if (String(d).length > 8 * 1024 * 1024) throw uerr_('The photo is too large: take it again');
  });
  return photos;
}
/** Saves the photos in Drive; returns their blobs (for Telegram) and ids. */
function reqSavePhotoFiles_(x, photos) {
  const folder = reqPhotoFolder_(), now = new Date(), blobs = [], ids = [];
  const base = ('Complaint_' + (x.Order || x.Customer || x.Id)).replace(/[^\w\u0600-\u06FF#-]+/g, '_').slice(0, 60) + '_' +
    Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss');
  photos.forEach(function (d, i) {
    const mime = (/^data:(image\/\w+);/.exec(d) || [])[1] || 'image/jpeg';
    const blob = Utilities.newBlob(Utilities.base64Decode(String(d).split(',')[1]), mime, base + '_' + (i + 1) + '.jpg');
    ids.push(folder.createFile(blob).getId()); blobs.push(blob);
  });
  return { ids: ids, blobs: blobs };
}
/** Photos to the Telegram group (one album, the caption on the first). Never fails the action. */
function tgGroupPhotos_(blobs, caption) {
  const token = P.getProperty('TELEGRAM_BOT_TOKEN'), chat = P.getProperty('TELEGRAM_CHAT_ID');
  if (!token || !chat || !blobs.length) return false;
  try {
    if (blobs.length === 1) {
      const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendPhoto', { method: 'post', muteHttpExceptions: true,
        payload: { chat_id: chat, caption: String(caption || '').slice(0, 1000), photo: blobs[0] } });
      return res.getResponseCode() === 200;
    }
    const payload = { chat_id: chat };
    payload.media = JSON.stringify(blobs.slice(0, 10).map(function (b, i) {
      return Object.assign({ type: 'photo', media: 'attach://p' + i }, i === 0 && caption ? { caption: String(caption).slice(0, 1000) } : {});
    }));
    blobs.slice(0, 10).forEach(function (b, i) { payload['p' + i] = b; });
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMediaGroup', { method: 'post', muteHttpExceptions: true, payload: payload });
    return res.getResponseCode() === 200;
  } catch (e) { console.error('Telegram photos', e.message); return false; }
}
/** Adds photos to a complaint already saved. */
function reqAddPhotos_(r, who) {
  const photos = reqCheckPhotos_(r.photos);
  if (!photos.length) throw uerr_('Choose at least one photo');
  const x = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
  if (!x) throw uerr_('Not found');
  if (!REQ_PHOTO_KINDS[x.Kind]) throw uerr_('Photos can be added to complaints, returns and exchanges only');
  if (reqPhotoIds_(x).length + photos.length > REQ_MAX_PHOTOS) throw uerr_('At most 10 photos per complaint');
  const saved = reqSavePhotoFiles_(x, photos);
  withTaskLock_(function () {
    const cur = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
    cur.Photos = JSON.stringify(reqPhotoIds_(cur).concat(saved.ids)); cur.UpdatedAt = new Date(); cur.UpdatedBy = who.name;
    tPut_('Requests', cur); x.Photos = cur.Photos;
  });
  logActivity_('Customers', 'complaint photos', x.Order || x.Customer, saved.ids.length, { by: who.name });
  tgGroupPhotos_(saved.blobs, '📷 صور مضافة إلى ' + (x.Kind === 'complaint' ? 'شكوى' : 'طلب ' + REQ_KINDS[x.Kind]) + ' ' + (x.Customer || '') + (x.Order ? ' — ' + x.Order : '') + '\n✍️ ' + who.name);
  return { ok: true, item: reqOut_(x), added: saved.ids.length };
}
/** The complaint's photos as small thumbnails (Drive files are private), with a link to open each in Drive. */
function reqPhotos_(r, who) {
  const x = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
  if (!x) throw uerr_('Not found');
  return { ok: true, photos: reqPhotoIds_(x).map(function (id) {
    try {
      const f = DriveApp.getFileById(id);
      let b = null; try { b = f.getThumbnail(); } catch (e) {}
      if (!b) b = f.getBlob();
      return { id: id, url: f.getUrl(), thumb: 'data:' + (b.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(b.getBytes()) };
    } catch (e) { return { id: id, url: '', thumb: '', missing: true }; }
  }) };
}
/** The A5 paper copy of a return / exchange request (owner, 2026-12-28): the app makes the PDF, it is saved in the Drive folder
 *  "Invoices" (My Drive; INVOICES_FOLDER_ID to use another). The store's computer prints every PDF there with SumatraPDF
 *  (autoprint.ps1) and moves it to Invoices/Printed. Saved straight in "Printed" it would never be printed. */
function reqPrint_(r, who) {
  const x = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
  if (!x) throw uerr_('Not found');
  if (x.Kind !== 'ret' && x.Kind !== 'exchange') throw uerr_('Only return and exchange requests are printed');
  const b64 = String(r.pdf || '');
  if (!/^JVBERi0/.test(b64) || b64.length > 6 * 1024 * 1024) throw uerr_('Not a PDF');   // "%PDF-" in base64
  const id = P.getProperty('INVOICES_FOLDER_ID'), found = id ? null : DriveApp.getRootFolder().getFoldersByName('Invoices');
  if (found && !found.hasNext()) throw new Error('The "Invoices" folder is not in Google Drive');
  const folder = id ? DriveApp.getFolderById(id) : found.next();
  const name = (x.Kind === 'ret' ? 'Return ' : 'Exchange ') + String(x.Order).replace(/[^\w#-]/g, '') + ' - ' +
    Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyyMMdd-HHmmss') + '.pdf';   // the time: a second copy never replaces the first
  folder.createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', name));
  logActivity_('Customers', 'print copy', x.Order, 1, { by: who.name });
  return { ok: true, name: name };
}
/** Open entries, and closed ones of the last 30 days (90 for complaints), newest first. */
function reqInit_(r, who) {
  const since = Date.now() - 30 * 864e5, sinceC = Date.now() - 90 * 864e5;
  const list = tRows_('Requests').filter(function (x) {
    const first = (REQ_STATUS[x.Kind] || [])[0], t = new Date(x.UpdatedAt || x.CreatedAt).getTime();
    return x.Status === first || REQ_OPEN[x.Status] || t >= (x.Kind === 'complaint' || x.Kind === 'note' ? sinceC : since);
  }).sort(function (a, b) { return (new Date(b.CreatedAt) - new Date(a.CreatedAt)) || (b._row - a._row); })   // same time: the lower row is newer
    .map(reqOut_);
  return { ok: true, role: who.manager ? 'manager' : 'employee', me: who.name, items: list };
}
/** The Shopify order behind a request: checked so a mistyped number is caught, and shown in the group message. */
function reqOrder_(raw) {
  const num = String(raw || '').replace(/[^0-9a-z-]/gi, '');
  if (!num) throw uerr_('Write the order number');
  let o;
  const ask = function (phone) {
    return shopify_('query($q: String!) { orders(first: 1, query: $q) { nodes { id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus ' +
      'totalPriceSet { shopMoney { amount currencyCode } } ' + (phone ? 'phone shippingAddress { name city phone }' : 'shippingAddress { name city }') + ' } } }',
      { q: 'name:#' + num + ' OR name:' + num }).orders.nodes[0];
  };
  try {
    try { o = ask(true); } catch (e) { o = ask(false); }           // the phone refused by Shopify: the order is still checked
  } catch (e) { return { name: '#' + num, unchecked: true }; }     // Shopify unreachable: keep the request anyway
  if (!o) throw uerr_('Order ' + num + ' not found in Shopify');
  return { id: o.id, name: o.name, customer: o.shippingAddress && o.shippingAddress.name || '', city: o.shippingAddress && o.shippingAddress.city || '',
    total: o.totalPriceSet ? o.totalPriceSet.shopMoney.amount + ' ' + o.totalPriceSet.shopMoney.currencyCode : '',
    phone: String(o.shippingAddress && o.shippingAddress.phone || o.phone || '').replace(/[^\d+]/g, '').slice(0, 20),   // shown in the app only
    paid: o.displayFinancialStatus, fulfillment: o.displayFulfillmentStatus, cancelled: !!o.cancelledAt, createdAt: o.createdAt };
}
const FUL_AR = { UNFULFILLED: 'لم يُجهَّز', PARTIALLY_FULFILLED: 'مُجهَّز جزئيًا', FULFILLED: 'تم تجهيزه', IN_PROGRESS: 'قيد التجهيز', ON_HOLD: 'معلّق' };
/** Fulfilled, all or part of it ('UNFULFILLED' also contains the word FULFILLED: compare the whole status). */
function reqShipped_(info) { return !!info && (info.fulfillment === 'FULFILLED' || info.fulfillment === 'PARTIALLY_FULFILLED'); }
function reqText_(x, head) {
  let info = null; try { info = x.OrderInfo ? JSON.parse(x.OrderInfo) : null; } catch (e) {}
  const L = [head];
  if (x.Order) L.push('🧾 الطلب: ' + x.Order + (info && info.customer ? ' — ' + info.customer : '') + (info && info.city ? ' (' + info.city + ')' : ''));
  if (info && info.total) L.push('💰 ' + info.total + (info.fulfillment ? ' · ' + (FUL_AR[info.fulfillment] || info.fulfillment) : '') + (info.cancelled ? ' · ملغى بالفعل' : ''));
  if (reqShipped_(info) && (x.Kind === 'cancel' || x.Kind === 'edit')) L.push('⚠️ تنبيه: الطلب جُهِّز بالفعل');
  if (info && info.fulfillment === 'UNFULFILLED' && (x.Kind === 'ret' || x.Kind === 'exchange')) L.push('⚠️ تنبيه: الطلب لم يُجهَّز بعد');
  if (x.Customer) L.push('👤 ' + x.Customer + (x.Phone ? ' · ' + x.Phone : ''));
  if (x.Kind === 'complaint') L.push('🏷️ ' + (COMPLAINT_CATS[x.Category] || 'أخرى') + ' · ' + (COMPLAINT_CHANNELS[x.Channel] || ''));
  if (x.Details) L.push('📝 ' + x.Details);
  L.push('✍️ ' + x.CreatedBy);
  return L.join('\n').slice(0, 3800);
}
function reqSave_(r, who) {
  const x = r.req || {}, kind = x.kind;
  if (kind === 'note') return noteSave_(x, who);
  if (!REQ_KINDS[kind]) throw uerr_('Choose the type');
  const details = String(x.details || '').trim().slice(0, 1500);
  if ((kind === 'edit' || kind === 'exchange' || kind === 'complaint') && !details) throw uerr_('Write the details');
  let info = null, order = String(x.order || '').trim();
  if (kind !== 'complaint' || order) { info = reqOrder_(order); order = info.name; }
  const row = { Id: tId_('Q'), Kind: kind, Order: order, Customer: String(x.customer || (info && info.customer) || '').trim().slice(0, 80),
    Phone: String(x.phone || '').replace(/[^\d+]/g, '').slice(0, 20), Channel: kind === 'complaint' ? (COMPLAINT_CHANNELS[x.channel] ? x.channel : 'other') : '',
    Category: kind === 'complaint' ? (COMPLAINT_CATS[x.category] ? x.category : 'other') : '', Details: details, Status: REQ_STATUS[kind][0],
    CreatedAt: new Date(), CreatedBy: who.name, UpdatedAt: '', UpdatedBy: '', Note: '', OrderInfo: info ? JSON.stringify(info) : '' };
  const photos = REQ_PHOTO_KINDS[kind] ? reqCheckPhotos_(x.photos) : [];
  let saved = { ids: [], blobs: [] };
  if (photos.length) { saved = reqSavePhotoFiles_(row, photos); row.Photos = JSON.stringify(saved.ids); }
  withTaskLock_(function () {
    tPut_('Requests', row);
  });
  logActivity_('Customers', kind, order || row.Customer, 0, { by: who.name });
  const icon = { cancel: '🛑', edit: '✏️', ret: '↩️', exchange: '🔄', inspect: '🔍', complaint: '📣' }[kind];
  const head = icon + ' ' + (kind === 'inspect' ? 'طلب معاينة — يُرجى الرد' : kind === 'complaint' ? 'شكوى عميل جديدة' : 'طلب ' + REQ_KINDS[kind].replace('طلب', '').trim() + ' جديد');
  let sent;
  if (kind === 'ret' || kind === 'exchange') sent = tgGroup_(reqText_(row, head + ' — يُرجى الموافقة') + (saved.ids.length ? '\n📷 ' + saved.ids.length + ' صورة' : ''), reqApprovalButtons_(row.Id));
  else if (kind === 'inspect') sent = tgGroup_(reqText_(row, head), { inline_keyboard: [[{ text: '✅ يُسمح بالمعاينة', callback_data: 'ia:' + row.Id }, { text: '❌ لا يُسمح', callback_data: 'in:' + row.Id }]] });
  else sent = tgNotify_('requests', reqText_(row, head) + (saved.ids.length ? '\n📷 ' + saved.ids.length + ' صورة' : ''));
  if (saved.blobs.length && sent) tgGroupPhotos_(saved.blobs, '📷 صور ' + (kind === 'complaint' ? 'الشكوى' : 'طلب ' + REQ_KINDS[kind]) + ' — ' + (row.Customer || '') + (row.Order ? ' — ' + row.Order : ''));
  let pick = null;   // cancel / change: the pick lists are made again without this order
  if (PL_HOLD_KINDS[kind]) { try { pick = plRevise_(info, kind); } catch (e) { logError_('Pick list', 'revise for ' + order, e); } }
  return { ok: true, item: reqOut_(row), sent: !!sent, pick: pick, warn: reqShipped_(info) && (kind === 'cancel' || kind === 'edit') ? 'fulfilled'
    : info && info.fulfillment === 'UNFULFILLED' && (kind === 'ret' || kind === 'exchange') ? 'notshipped' : info && info.cancelled ? 'cancelled' : '' };
}
/** Change the status (and note) of an entry. Inspection answers: the manager only (or the group buttons). */
function reqStatus_(r, who) {
  const res = withTaskLock_(function () {
    const x = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
    if (!x) throw uerr_('Not found');
    if ((REQ_STATUS[x.Kind] || []).indexOf(r.status) === -1) throw uerr_('Choose the status');
    if (x.Kind === 'inspect' && !who.manager) throw uerr_('Only the manager can do this');
    const rx = x.Kind === 'ret' || x.Kind === 'exchange';
    if (rx && (REQ_DECISIONS[r.status] || r.status === 'pending') && !who.manager) throw uerr_('Only the manager can do this');
    if (rx && r.status === 'done' && x.Status !== 'free' && x.Status !== 'paid') throw uerr_('Approve it first (free or paid by the customer)');
    const changed = x.Status !== r.status;
    x.Status = r.status; x.Note = String(r.note == null ? x.Note : r.note).trim().slice(0, 1000);
    x.UpdatedAt = new Date(); x.UpdatedBy = who.name;
    tPut_('Requests', x);
    return { x: x, changed: changed };
  });
  const x = res.x;
  logActivity_('Customers', x.Kind + ' ' + x.Status, x.Order || x.Customer, 0, { by: who.name });
  if (res.changed && x.Kind !== 'note') tgNotify_('requests', (x.Status === 'rejected' || x.Status === 'denied' ? '❌ ' : x.Status === 'working' ? '⏳ ' : '✅ ') +
    REQ_KINDS[x.Kind] + (x.Order ? ' ' + x.Order : '') + ': ' + REQ_STATUS_AR[x.Status] + '\n✍️ ' + who.name + (x.Note ? '\n📝 ' + x.Note : '') +
    (PL_HOLD_KINDS[x.Kind] && x.Order && !r.updatePick && (x.Status === 'rejected' || (x.Kind === 'edit' && x.Status === 'done')) ? '\n🧾 سيُضاف الطلب إلى قائمة التجميع التالية' : ''));
  let pick = null;   // a change carried out: update the pick list now, if asked (owner, 2026-11-30)
  if (r.updatePick && x.Kind === 'edit' && x.Status === 'done' && x.Order) {
    let info = null; try { info = JSON.parse(x.OrderInfo || 'null'); } catch (e) {}
    try { pick = plUpdateOrder_(x.Order, info && info.id); } catch (e) { logError_('Pick list', 'update for ' + x.Order, e); pick = { ok: false, error: e.message }; }
  }
  return { ok: true, item: reqOut_(x), pick: pick };
}
/** An inspection button pressed in the group. Anyone in the store's group can answer; the name is saved. */
function reqAnswer_(q, m) {
  const name = [q.from && q.from.first_name, q.from && q.from.last_name].filter(Boolean).join(' ') || 'تيليجرام';
  let say = '', x;
  if (String(q.message && q.message.chat && q.message.chat.id) !== String(P.getProperty('TELEGRAM_CHAT_ID'))) say = 'يتم الرد من جروب المتجر فقط';
  else withTaskLock_(function () {
    x = tRows_('Requests').filter(function (y) { return y.Id === m[2]; })[0];
    if (!x) { say = 'الطلب غير موجود'; return; }
    if (x.Status !== 'pending') { say = 'تم الرد بالفعل: ' + REQ_STATUS_AR[x.Status]; return; }
    x.Status = { ia: 'allowed', in: 'denied', rf: 'free', rp: 'paid', rr: 'rejected' }[m[1]]; x.UpdatedAt = new Date(); x.UpdatedBy = name + ' (تيليجرام)';
    tPut_('Requests', x); say = 'تم: ' + REQ_STATUS_AR[x.Status];
  });
  tgApi_('answerCallbackQuery', { callback_query_id: q.id, text: say });
  if (x && /^تم:/.test(say)) {
    logActivity_('Customers', x.Kind + ' ' + x.Status, x.Order, 0, { by: name });
    tgApi_('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id,
      text: String(q.message.text || '').slice(0, 3700) + '\n\n' + (/^(allowed|free|paid)$/.test(x.Status) ? '✅ ' : '❌ ') + REQ_STATUS_AR[x.Status] + ' — ' + name });
  }
}
/** A message to the store's group (with optional buttons). */
function tgGroup_(text, markup) {
  const chat = P.getProperty('TELEGRAM_CHAT_ID');
  if (!chat) return null;
  const p = { chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: true };
  if (markup) p.reply_markup = markup;
  return tgApi_('sendMessage', p);
}

/* ---- Notes to the group (owner, 2026-12-03): customer service writes a note (address change, rush a shipment, change
 * the delivery date, a discount asked for, a question it is not sure about, a product photo asked for, other), with
 * optional photos / documents. It goes to the Telegram group and is kept in `Requests` (kind `note`, topic in
 * Category) as a log. We answer it from the app ("Reply") or by replying to the bot's message in the group (`tgPoll`):
 * every reply (text, photos, documents) is kept in the row (`Replies`, JSON), files in Drive (`Files` / reply files).
 * open (waiting for a reply) → answered (someone else replied) → closed (by hand). `TgMsg`: the group message ids of the
 * note and its replies, so a reply to any of them is matched. */
REQ_KINDS.note = 'ملاحظة';
REQ_STATUS.note = ['open', 'answered', 'closed'];
REQ_STATUS_AR.answered = 'تم الرد'; REQ_STATUS_AR.closed = 'مغلقة';
REQ_OPEN.answered = 1;
const NOTE_TOPICS = { address: 'تغيير العنوان', rush: 'استعجال الشحنة', reschedule: 'تغيير موعد الشحن', discount: 'طلب خصم',
  question: 'استفسار من عميل', photo: 'طلب صورة توضيحية لمنتج', other: 'أخرى' };
const NOTE_ORDER_TOPICS = { address: 1, rush: 1, reschedule: 1 };   // these need the order number
const NOTE_DOCS = { 'application/pdf': 'pdf', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'text/plain': 'txt', 'text/csv': 'csv' };
const NOTE_MAX_FILES = 20, NOTE_MAX_REPLIES = 40;
function noteJson_(v) { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function noteAllFiles_(x) {
  let all = noteJson_(x.Files).map(function (f) { return Object.assign({ by: x.CreatedBy, at: x.CreatedAt ? new Date(x.CreatedAt).toISOString() : '' }, f); });
  noteJson_(x.Replies).forEach(function (y) { all = all.concat((y.files || []).map(function (f) { return Object.assign({ by: y.by, at: y.at }, f); })); });
  return all;
}
/** Files sent from the app: [{name, data}] (data URL), at most 5 at a time: photos (jpeg / png / webp, ≤ 8 MB) or
 *  documents (PDF, Word, Excel, text, ≤ 10 MB). */
function noteCheckFiles_(files) {
  files = (Array.isArray(files) ? files : []).filter(function (f) { return f && f.data; });
  if (files.length > 5) throw uerr_('At most 5 files at a time');
  return files.map(function (f) {
    const m = /^data:([\w.+\/-]+);base64,/.exec(String(f.data)), mime = m ? m[1] : '';
    const img = /^image\/(jpeg|png|webp)$/.test(mime);
    if (!img && !NOTE_DOCS[mime]) throw uerr_('Only photos, PDF, Word, Excel or text files can be attached');
    if (String(f.data).length > (img ? 8 : 14) * 1024 * 1024) throw uerr_('The file is too large (10 MB at most)');
    let name = String(f.name || '').replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 80);
    const ext = img ? mime.split('/')[1].replace('jpeg', 'jpg') : NOTE_DOCS[mime];
    if (!name) name = img ? 'photo' : 'file';
    if (!new RegExp('\\.' + ext + '$', 'i').test(name)) name += '.' + ext;
    return { name: name, mime: mime, data: String(f.data) };
  });
}
/** Saves the files in Drive; returns [{id, name, mime, blob}]. */
function noteSaveFiles_(files) {
  if (!files.length) return [];
  const folder = reqPhotoFolder_(), stamp = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyyMMdd-HHmmss');
  return files.map(function (f) {
    const blob = f.blob || Utilities.newBlob(Utilities.base64Decode(f.data.split(',')[1]), f.mime, 'Note_' + stamp + '_' + f.name);
    if (f.blob && blob.setName) blob.setName('Note_' + stamp + '_' + f.name);
    const file = folder.createFile(blob);
    return { id: file.getId(), name: f.name, mime: f.mime, blob: blob };
  });
}
function noteOff_() { return String(P.getProperty('TELEGRAM_OFF') || '').toLowerCase().split(/[\s,]+/).indexOf('requests') !== -1; }
/** Text + files to the group, as a reply to `replyTo` when given. Returns the message ids sent. Never fails the action. */
function noteSendGroup_(text, files, replyTo) {
  const token = P.getProperty('TELEGRAM_BOT_TOKEN'), chat = P.getProperty('TELEGRAM_CHAT_ID'), ids = [];
  if (!token || !chat || noteOff_()) return ids;
  const rp = replyTo ? JSON.stringify({ message_id: Number(replyTo), allow_sending_without_reply: true }) : '';
  const add = function (res) { (Array.isArray(res) ? res : [res]).forEach(function (m) { if (m && m.message_id) ids.push(m.message_id); }); };
  try {
    const p = { chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: true };
    if (rp) p.reply_parameters = JSON.parse(rp);
    add(tgApi_('sendMessage', p));
    const reply2 = ids[0] ? JSON.stringify({ message_id: ids[0], allow_sending_without_reply: true }) : rp;   // the files under the text
    const photos = files.filter(function (f) { return /^image\//.test(f.mime); }), docs = files.filter(function (f) { return !/^image\//.test(f.mime); });
    const up = function (method, payload) {
      if (reply2) payload.reply_parameters = reply2;
      const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, { method: 'post', muteHttpExceptions: true, payload: payload });
      let j = null; try { j = JSON.parse(res.getContentText()); } catch (e) {}
      if (j && j.ok) add(j.result); else console.error('Telegram ' + method + ' ' + res.getResponseCode());
    };
    if (photos.length === 1) up('sendPhoto', { chat_id: chat, photo: photos[0].blob });
    else if (photos.length > 1) {
      const pl = { chat_id: chat, media: JSON.stringify(photos.slice(0, 10).map(function (f, i) { return { type: 'photo', media: 'attach://p' + i }; })) };
      photos.slice(0, 10).forEach(function (f, i) { pl['p' + i] = f.blob; });
      up('sendMediaGroup', pl);
    }
    docs.forEach(function (f) { up('sendDocument', { chat_id: chat, document: f.blob }); });
  } catch (e) { console.error('note to group', e.message); }
  return ids;
}
function noteKeepIds_(x, ids) { if (ids.length) x.TgMsg = JSON.stringify(noteJson_(x.TgMsg).concat(ids).slice(-80)); }
function noteHead_(x) {
  return (NOTE_TOPICS[x.Category] || 'ملاحظة') + (x.Order ? ' — ' + x.Order : x.Customer ? ' — ' + x.Customer : '');
}
function noteSave_(x, who) {
  const topic = NOTE_TOPICS[x.topic] ? x.topic : 'other';
  const details = String(x.details || '').trim().slice(0, 1500);
  if (!details) throw uerr_('Write the note');
  let info = null, order = String(x.order || '').trim();
  if (NOTE_ORDER_TOPICS[topic] && !order) throw uerr_('Write the order number');
  if (order) { info = reqOrder_(order); order = info.name; }
  const files = noteCheckFiles_(x.files);
  const row = { Id: tId_('N'), Kind: 'note', Order: order, Customer: String(x.customer || (info && info.customer) || '').trim().slice(0, 80),
    Phone: String(x.phone || '').replace(/[^\d+]/g, '').slice(0, 20), Channel: '', Category: topic, Details: details, Status: 'open',
    CreatedAt: new Date(), CreatedBy: who.name, UpdatedAt: '', UpdatedBy: '', Note: '', OrderInfo: info ? JSON.stringify(info) : '', Photos: '', Replies: '[]', Files: '[]', TgMsg: '[]' };
  const saved = noteSaveFiles_(files);
  row.Files = JSON.stringify(saved.map(function (f) { return { id: f.id, name: f.name, mime: f.mime }; }));
  const text = reqText_(row, '🗒️ ملاحظة جديدة: ' + NOTE_TOPICS[topic]) + (saved.length ? '\n📎 ' + saved.length + ' مرفق' : '') +
    '\n\n↩️ للرد: اضغط «رد» على هذه الرسالة، أو ردّ من التطبيق.';
  const ids = noteSendGroup_(text, saved, null);
  noteKeepIds_(row, ids);
  withTaskLock_(function () { tPut_('Requests', row); });
  logActivity_('Customers', 'note', order || row.Customer || NOTE_TOPICS[topic], saved.length, { by: who.name, topic: topic });
  return { ok: true, item: reqOut_(row), sent: ids.length > 0 };
}
/** A reply written in the app (text and / or files). Someone other than the writer → "answered"; the writer's own
 *  follow-up → waiting again ("open"). */
function noteReply_(r, who) {
  const text = String(r.text || '').trim().slice(0, 1000), files = noteCheckFiles_(r.files);
  if (!text && !files.length) throw uerr_('Write the reply or attach a file');
  const x0 = tRows_('Requests').filter(function (y) { return y.Id === r.id && y.Kind === 'note'; })[0];
  if (!x0) throw uerr_('Not found');
  if (noteJson_(x0.Replies).length >= NOTE_MAX_REPLIES) throw uerr_('Too many replies on this note: write a new note');
  if (noteAllFiles_(x0).length + files.length > NOTE_MAX_FILES) throw uerr_('At most 20 files per note');
  const saved = noteSaveFiles_(files);
  const reply = { at: new Date().toISOString(), by: who.name, text: text, via: 'app', files: saved.map(function (f) { return { id: f.id, name: f.name, mime: f.mime }; }) };
  const first = noteJson_(x0.TgMsg)[0];
  const ids = noteSendGroup_('💬 ' + who.name + ' — ' + noteHead_(x0) + (text ? '\n' + text : '') + (saved.length ? '\n📎 ' + saved.length + ' مرفق' : ''), saved, first);
  const x = withTaskLock_(function () {
    const cur = tRows_('Requests').filter(function (y) { return y.Id === r.id; })[0];
    cur.Replies = JSON.stringify(noteJson_(cur.Replies).concat([reply]));
    cur.Status = who.name === cur.CreatedBy ? 'open' : 'answered';
    cur.UpdatedAt = new Date(); cur.UpdatedBy = who.name;
    noteKeepIds_(cur, ids);
    tPut_('Requests', cur);
    return cur;
  });
  logActivity_('Customers', 'note reply', x.Order || x.Customer || NOTE_TOPICS[x.Category], saved.length, { by: who.name });
  return { ok: true, item: reqOut_(x), sent: ids.length > 0 };
}
/** A reply in the store's group to the bot's message of a note (or of one of its replies): kept with the note. */
function noteTgReply_(msg, staff) {
  if (String(msg.chat.id) !== String(P.getProperty('TELEGRAM_CHAT_ID'))) return false;
  const to = msg.reply_to_message.message_id;
  const x0 = tRows_('Requests').filter(function (y) { return y.Kind === 'note' && noteJson_(y.TgMsg).indexOf(to) !== -1; })[0];
  if (!x0) return false;
  const emp = (staff || []).filter(function (e) { return msg.from && String(e.ChatId) === String(msg.from.id); })[0];
  const name = emp ? emp.Name : [msg.from && msg.from.first_name, msg.from && msg.from.last_name].filter(Boolean).join(' ') || 'تيليجرام';
  const text = String(msg.text || msg.caption || '').trim().slice(0, 1000);
  // a photo (the largest size) or a document: downloaded from Telegram and kept in Drive
  let files = [];
  const tf = msg.photo && msg.photo.length ? { id: msg.photo[msg.photo.length - 1].file_id, name: 'photo.jpg', mime: 'image/jpeg' }
    : msg.document ? { id: msg.document.file_id, name: msg.document.file_name || 'file', mime: msg.document.mime_type || 'application/octet-stream' } : null;
  if (tf) {
    try {
      const info = tgApi_('getFile', { file_id: tf.id });
      if (info && info.file_path) {
        const res = UrlFetchApp.fetch('https://api.telegram.org/file/bot' + P.getProperty('TELEGRAM_BOT_TOKEN') + '/' + info.file_path, { muteHttpExceptions: true });
        if (res.getResponseCode() === 200) files = noteSaveFiles_([{ name: String(tf.name).replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 80), mime: tf.mime, blob: res.getBlob() }]);
      }
    } catch (e) { console.error('note file from Telegram', e.message); }
  }
  if (!text && !files.length && !tf) return false;
  const x = withTaskLock_(function () {
    const cur = tRows_('Requests').filter(function (y) { return y.Id === x0.Id; })[0];
    const list = noteJson_(cur.Replies), last = list[list.length - 1];
    const fl = files.map(function (f) { return { id: f.id, name: f.name, mime: f.mime }; });
    // the photos of one album come as separate messages: kept as one reply
    if (msg.media_group_id && last && last.mg === msg.media_group_id) { last.files = (last.files || []).concat(fl); if (text) last.text = (last.text ? last.text + '\n' : '') + text; }
    else if (list.length < NOTE_MAX_REPLIES) list.push({ at: new Date((msg.date || Date.now() / 1000) * 1000).toISOString(), by: name, text: text || (tf && !files.length ? '(مرفق لم يُحفظ)' : ''),
      via: 'telegram', files: fl, mg: msg.media_group_id || undefined });
    cur.Replies = JSON.stringify(list);
    cur.Status = name === cur.CreatedBy ? 'open' : 'answered';
    cur.UpdatedAt = new Date(); cur.UpdatedBy = name + ' (تيليجرام)';
    noteKeepIds_(cur, [msg.message_id]);
    tPut_('Requests', cur);
    return cur;
  });
  logActivity_('Customers', 'note reply', x.Order || x.Customer || NOTE_TOPICS[x.Category], files.length, { by: name, via: 'telegram' });
  tgApi_('setMessageReaction', { chat_id: msg.chat.id, message_id: msg.message_id, reaction: [{ type: 'emoji', emoji: '👍' }] });   // "saved"
  return true;
}
/** Every file of a note (its own and its replies'): small thumbnails for photos, names for documents. */
function noteFiles_(r, who) {
  const x = tRows_('Requests').filter(function (y) { return y.Id === r.id && y.Kind === 'note'; })[0];
  if (!x) throw uerr_('Not found');
  return { ok: true, files: noteAllFiles_(x).map(function (f) {
    const o = { id: f.id, name: f.name, mime: f.mime, by: f.by, at: f.at, url: '', thumb: '' };
    try {
      const d = DriveApp.getFileById(f.id); o.url = d.getUrl();
      if (/^image\//.test(f.mime)) { let b = null; try { b = d.getThumbnail(); } catch (e) {} if (!b) b = d.getBlob();
        o.thumb = 'data:' + (b.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(b.getBytes()); }
    } catch (e) { o.missing = true; }
    return o;
  }) };
}
/** One file of a note, to open or save on the phone (Drive files are private). Only ids kept in that note. */
function noteFile_(r, who) {
  const x = tRows_('Requests').filter(function (y) { return y.Id === r.id && y.Kind === 'note'; })[0];
  if (!x) throw uerr_('Not found');
  const f = noteAllFiles_(x).filter(function (y) { return y.id === r.file; })[0];
  if (!f) throw uerr_('Not found');
  let b;
  try { b = DriveApp.getFileById(f.id).getBlob(); } catch (e) { throw uerr_('The file is no longer in Drive'); }
  const bytes = b.getBytes();
  if (bytes.length > 15 * 1024 * 1024) throw uerr_('The file is too large to open here: open it in Drive');
  return { ok: true, name: f.name, mime: f.mime, data: 'data:' + f.mime + ';base64,' + Utilities.base64Encode(bytes) };
}

/* =====================================================================================
 * Employee permissions (owner, 2026-12-23): Settings > Employee permissions, the manager only
 *
 * Each employee has their own pass (sheet TaskStaff). Once the manager has chosen their permissions (column Perms, a JSON
 * list of PERMS names), that pass also opens the sections allowed, and nothing else: every action is checked here, not
 * only hidden in the app. The manager's pass opens everything, always.
 * Perms empty = not chosen yet: the employee's pass opens only what it always did (Tasks and Customer service).
 * The shared section passes (POS_PIN, APP_KEY, APP_PIN) keep working with full access, so nobody is stopped on the day
 * this ships, until the manager turns them off (SHARED_PASSES = 'off'); they can be turned on again at any time.
 * The owner cannot be locked out: the manager's pass is set in Script Properties (MANAGER_PIN).
 * ===================================================================================== */
const PERMS = ['fulfill', 'market', 'returns', 'picklist', 'check', 'receive', 'edit', 'pos', 'shipments', 'retships', 'customers', 'dashboard'];
const SECTION_PASSES = ['POS_PIN', 'APP_KEY', 'APP_PIN'];
function sharedOff_() { return P.getProperty('SHARED_PASSES') === 'off'; }
function isSectionPass_(pin) { return SECTION_PASSES.some(function (k) { const v = P.getProperty(k); return !!v && String(v).trim() === String(pin).trim(); }); }
function permsOf_(e) {
  if (!e.Perms) return null;
  let a = []; try { a = JSON.parse(e.Perms); } catch (x) { /* unreadable: nothing allowed */ }
  return PERMS.filter(function (k) { return Array.isArray(a) && a.indexOf(k) !== -1; });
}
/** Who opens a section: its shared pass ({shared}), the manager's pass, or an employee's own pass; null = wrong pass. */
function sectionWho_(kind, prop, pass) {
  const shared = P.getProperty(prop), own = String(pass == null ? '' : pass).trim();
  const isShared = !!shared && String(pass) === shared;
  if (isShared && !sharedOff_()) { loginOk_(kind, true); return { shared: true }; }
  loginOk_(kind, false, false);                                // a locked login stops here
  // an old phone that still sends the shared pass is not someone guessing: it must not lock the section for everyone
  if (isShared) throw uerr_('The section passes are turned off. Enter your own pass in Settings (Tasks pass).');
  // Wrong tries of ALL sections together also count for the employees' and manager's passes, so that having several
  // sections does not give a guesser more tries at them.
  const c = CacheService.getScriptCache(), n = Number(c.get('badlogin_own')) || 0;
  const mgr = P.getProperty('MANAGER_PIN');
  if (own && n < LOGIN_MAX) {
    if (mgr && own === mgr) return { manager: true, name: 'Manager' };
    const e = staffWho_(own);
    if (e && !e.perms) throw uerr_('The manager has not chosen your permissions yet');
    if (e) return e;
    c.put('badlogin_own', String(n + 1), 900);
  }
  loginOk_(kind, false);
  return null;
}
/** need: a permission, or a list of which any one is enough. */
function needPerm_(who, need) {
  if (who.shared || who.manager) return;
  if (!who.perms && need === 'customers') return;              // permissions not chosen yet: Customer service as before
  if (![].concat(need || []).some(function (k) { return (who.perms || []).indexOf(k) !== -1; })) throw uerr_('You do not have permission for this. Ask the manager.');
}
Object.assign(TASK_ACTIONS, {
  myAccess: function (r, who) { return myAccess_(who); },
  permsInit: function (r, who) { return permsInit_(who); },
  permsSave: function (r, who) { return permsSave_(r, who); },
  sharedPasses: function (r, who) { return sharedPasses_(r, who); },
  mailKeyInit: function (r, who) { needManager_(who); return mailKeyState_(); },
  mailKeySave: function (r, who) { return mailKeySave_(r, who); }
});
/** What the app shows this person. perms null = everything (the manager), or not chosen yet (role employee: the shared passes). */
function myAccess_(who) {
  return { ok: true, role: who.manager ? 'manager' : 'employee', name: who.name,
    perms: who.manager ? null : who.perms || (sharedOff_() ? ['customers'] : null) };
}
function permsInit_(who) {
  needManager_(who);
  return { ok: true, perms: PERMS, shared: !sharedOff_(), staff: tRows_('TaskStaff').filter(function (e) { return e.Active !== false; })
    .map(function (e) { return { id: e.Id, name: e.Name, perms: permsOf_(e) }; }) };
}
/** perms: the list allowed, or null to go back to "not chosen yet". */
function permsSave_(r, who) {
  needManager_(who);
  if (r.perms !== null && !Array.isArray(r.perms)) throw uerr_('Choose the permissions');
  return withTaskLock_(function () {
    const e = tRows_('TaskStaff').filter(function (x) { return x.Id === r.id && x.Active !== false; })[0];
    if (!e) throw uerr_('Employee not found');
    if (r.perms && SECTION_PASSES.some(function (k) { const v = P.getProperty(k); return v && passHash_(String(v).trim()) === e.PassHash; }))
      throw uerr_('This employee\'s pass is the same as a shared section pass. Change it first in Tasks.');
    e.Perms = r.perms ? JSON.stringify(PERMS.filter(function (k) { return r.perms.indexOf(k) !== -1; })) : '';
    tPut_('TaskStaff', e);
    logActivity_('Tasks', 'permissions', e.Name, 0, { perms: permsOf_(e) });
    return { ok: true, id: e.Id, perms: permsOf_(e) };
  });
}
/** Turns the shared section passes on / off. */
function sharedPasses_(r, who) {
  needManager_(who);
  if (r.on !== true && r.on !== false) throw uerr_('Choose on or off');
  if (!r.on && isSectionPass_(P.getProperty('MANAGER_PIN'))) throw uerr_('The manager\'s pass is the same as a shared section pass. Change MANAGER_PIN first in Script Properties.');
  if (r.on) P.deleteProperty('SHARED_PASSES'); else P.setProperty('SHARED_PASSES', 'off');
  logActivity_('Tasks', r.on ? 'section passes on' : 'section passes off', '', 0);
  return { ok: true, shared: !sharedOff_() };
}

/* =====================================================================================
 * Supplies (Purchase orders tab, "Receive supplies"; owner, 2026-12-28): packing materials received from suppliers, not products
 * for sale (packaging for Bosta / Amazon / Noon, bags, flyers, tape, cartons, bubble wrap). Nothing goes to Shopify,
 * its stock or the unloading bonus: only what came in is kept, one row per material, in the sheet Supplies.
 * The first list of materials is SUPPLY_FIRST; those added or removed in the app are in the sheet SupplyItems.
 * What is used up is not recorded, so the app never shows a stock balance.
 * ===================================================================================== */
Object.assign(TASK_SHEETS, {
  SupplyItems: ['Id', 'Name', 'Unit', 'Hidden', 'CreatedAt'],
  Supplies: ['Id', 'ReceiptId', 'At', 'ItemId', 'Name', 'Qty', 'Unit', 'Supplier', 'Note', 'By', 'Cancelled']
});
Object.assign(ORDER_ACTIONS, {
  supplyList: function () { return supplyState_(); },
  supplyReceive: function (r, who) { return supplyReceive_(r, who); },
  supplyCancel: function (r, who) { return supplyCancel_(r, who); },
  supplyItemSave: function (r) { return supplyItemSave_(r); },
  supplyItemRemove: function (r) { return supplyItemRemove_(r); }
});
Object.assign(ORDER_PERMS, { supplyList: 'receive', supplyReceive: 'receive', supplyCancel: 'receive', supplyItemSave: 'receive', supplyItemRemove: 'receive' });
const SUPPLY_UNITS = { piece: 'قطعة', roll: 'لفة', pack: 'عبوة', carton: 'كرتونة', kg: 'كجم', metre: 'متر' };
const SUPPLY_FIRST = [
  // Bosta: the sizes the owner uses (2026-12-30)
  { id: 'bosta-fs', group: 'bosta', name: 'فلاير بوسطة صغير', en: 'Bosta flyer, small', unit: 'piece' },
  { id: 'bosta-fl', group: 'bosta', name: 'فلاير بوسطة كبير L', en: 'Bosta flyer, large (L)', unit: 'piece' },
  { id: 'bosta-fxl', group: 'bosta', name: 'فلاير بوسطة كبير XL', en: 'Bosta flyer, X-large (XL)', unit: 'piece' },
  { id: 'bosta-fxxl', group: 'bosta', name: 'فلاير بوسطة كبير XXL', en: 'Bosta flyer, XX-large (XXL)', unit: 'piece' },
  { id: 'bosta-bs', group: 'bosta', name: 'صندوق بوسطة صغير', en: 'Bosta box, small', unit: 'piece' },
  { id: 'bosta-bl', group: 'bosta', name: 'صندوق بوسطة كبير', en: 'Bosta box, large', unit: 'piece' },
  // Amazon Egypt: bags in three sizes and stickers, no cartons (what sellers write in the amazon.eg seller forum)
  { id: 'amazon-s', group: 'amazon', name: 'كيس أمازون صغير', en: 'Amazon bag, small', unit: 'piece' },
  { id: 'amazon-m', group: 'amazon', name: 'كيس أمازون متوسط', en: 'Amazon bag, medium', unit: 'piece' },
  { id: 'amazon-l', group: 'amazon', name: 'كيس أمازون كبير', en: 'Amazon bag, large', unit: 'piece' },
  { id: 'amazon-fragile', group: 'amazon', name: 'ملصق أمازون «قابل للكسر»', en: 'Amazon "fragile" sticker', unit: 'piece' },
  { id: 'amazon-liquid', group: 'amazon', name: 'ملصق أمازون «سوائل»', en: 'Amazon "liquid" sticker', unit: 'piece' },
  // Noon: the series of its packing guide for sellers (one guide for all its countries; it gives no sizes)
  { id: 'noon-p', group: 'noon', name: 'كيس نون عادي (P)', en: 'Noon tamper-proof bag (P series)', unit: 'piece' },
  { id: 'noon-q', group: 'noon', name: 'كيس نون مبطن بالفقاعات (Q)', en: 'Noon bubble bag (Q series)', unit: 'piece' },
  { id: 'noon-e', group: 'noon', name: 'صندوق نون (E)', en: 'Noon box (E series)', unit: 'piece' },
  { id: 'noon-tape', group: 'noon', name: 'شريط لاصق نون', en: 'Noon tape', unit: 'roll' },
  { id: 'noon-qr', group: 'noon', name: 'ملصق QR نون (بوليصة الشحن)', en: 'Noon QR sticker (air waybill)', unit: 'piece' },
  { id: 'noon-fragile', group: 'noon', name: 'ملصق نون «قابل للكسر»', en: 'Noon "fragile" sticker', unit: 'piece' },
  { id: 'noon-liquid', group: 'noon', name: 'ملصق نون «سوائل»', en: 'Noon "liquid" sticker', unit: 'piece' },
  { id: 'bags', name: 'أكياس', en: 'Bags', unit: 'piece' },
  { id: 'flyers', name: 'أكياس شحن (فلايرات)', en: 'Shipping bags (flyers)', unit: 'piece' },
  { id: 'tape', name: 'شريط لاصق (سكوتش)', en: 'Packing tape', unit: 'roll' },
  { id: 'cartons', name: 'كراتين', en: 'Cartons', unit: 'piece' },
  { id: 'bubble', name: 'غلاف فقاعات (بابلز)', en: 'Bubble wrap', unit: 'roll' },
  // before the sizes (2026-12-28 to 30): off the list, kept so that what was received under them stays readable
  { id: 'bosta', group: 'bosta', name: 'مواد تغليف بوسطة', en: 'Bosta packaging', unit: 'piece', hidden: true },
  { id: 'amazon', group: 'amazon', name: 'مواد تغليف أمازون', en: 'Amazon packaging', unit: 'piece', hidden: true },
  { id: 'noon', group: 'noon', name: 'مواد تغليف نون', en: 'Noon packaging', unit: 'piece', hidden: true }
];
const SUPPLY_SHOWN = 30;                            // newest receives shown in the app; the sheet keeps all of them

function supplyItems_() {                           // hidden ones too
  const list = SUPPLY_FIRST.map(function (x) { return Object.assign({ hidden: false }, x); });
  tRows_('SupplyItems').forEach(function (r) {
    const x = { id: String(r.Id), name: String(r.Name), en: '', unit: String(r.Unit), hidden: r.Hidden === true, _row: r._row, at: r.CreatedAt };
    const k = list.map(function (y) { return y.id; }).indexOf(x.id);
    if (k === -1) list.push(x); else list[k] = Object.assign(x, { en: list[k].en, group: list[k].group });      // a first one removed in the app
  });
  return list;
}
function supplyState_() {
  const rows = tRows_('Supplies'), items = supplyItems_(), en = {}, last = {}, by = {}, out = [];
  items.forEach(function (x) { en[x.id] = x.en; });
  rows.forEach(function (r) {
    if (r.Cancelled) return;
    const at = new Date(r.At).toISOString();
    if (!last[r.ItemId] || at >= last[r.ItemId].at) last[r.ItemId] = { at: at, qty: Number(r.Qty), unit: r.Unit };
    let g = by[r.ReceiptId];
    if (!g) { g = by[r.ReceiptId] = { id: r.ReceiptId, at: at, supplier: r.Supplier, note: r.Note, by: r.By, lines: [] }; out.push(g); }
    g.lines.push({ itemId: r.ItemId, name: r.Name, en: en[r.ItemId] || '', qty: Number(r.Qty), unit: r.Unit });
  });
  return { ok: true,
    items: items.filter(function (x) { return !x.hidden; }).map(function (x) { return { id: x.id, name: x.name, en: x.en, group: x.group || '', unit: x.unit, last: last[x.id] || null }; }),
    receipts: out.sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, SUPPLY_SHOWN) };
}
function supplyText_(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }
function supplyLines_(lines) { return lines.map(function (l) { return '• ' + l.name + ': ' + l.qty + ' ' + (SUPPLY_UNITS[l.unit] || l.unit); }); }

/** lines: [{itemId, qty, unit}]. The same requestId sent again (the answer was lost) is saved once. */
function supplyReceive_(r, who) {
  const rid = String(r.requestId || '');
  if (!/^[\w-]{8,80}$/.test(rid)) throw uerr_('Bad request');
  const supplier = supplyText_(r.supplier, 80), note = supplyText_(r.note, 300);
  let saved = null;
  const state = withTaskLock_(function () {
    const items = supplyItems_(), seen = {};
    const lines = (Array.isArray(r.lines) ? r.lines : []).map(function (l) {
      const it = items.filter(function (x) { return x.id === String(l && l.itemId); })[0], q = Math.round(Number(l && l.qty) * 100) / 100;
      if (!it) throw uerr_('This material is not on the list any more. Open the window again.');
      if (!(q > 0 && q <= 1000000)) throw uerr_('The quantity must be a number above 0');
      if (!Object.prototype.hasOwnProperty.call(SUPPLY_UNITS, l.unit)) throw uerr_('Choose the unit');
      if (seen[it.id]) throw uerr_('Bad request');
      seen[it.id] = 1;
      return { itemId: it.id, name: it.name, qty: q, unit: l.unit };
    });
    if (!lines.length) throw uerr_('Type the quantity of at least one material');
    const key = function (a) { return JSON.stringify(a.map(function (l) { return [l.itemId, l.qty, l.unit]; })); };
    const before = tRows_('Supplies').filter(function (x) { return x.ReceiptId === rid; });
    if (before.length) {
      if (key(before.map(function (x) { return { itemId: x.ItemId, qty: Number(x.Qty), unit: x.Unit }; })) !== key(lines))
        throw uerr_('This receive was already saved with other quantities. Open the window again and check the previous receives.');
      return supplyState_();
    }
    const at = new Date(), by = who.shared ? '' : who.name, s = tSheet_('Supplies'), head = TASK_SHEETS.Supplies;
    const rows = lines.map(function (l) {
      const o = { Id: tId_('su'), ReceiptId: rid, At: at, ItemId: l.itemId, Name: l.name, Qty: l.qty, Unit: l.unit, Supplier: supplier, Note: note, By: by, Cancelled: '' };
      return head.map(function (h) { return tCell_(o[h]); });
    });
    s.getRange(s.getLastRow() + 1, 1, rows.length, head.length).setValues(rows);         // all the lines at once
    saved = { lines: lines, by: by };
    return supplyState_();
  });
  if (saved) {
    logActivity_('Orders', 'receive supplies', supplier, saved.lines.length, { lines: saved.lines.map(function (l) { return [l.name, l.qty, l.unit]; }) });
    tgNotify_('receive', ['🧰 استلام مواد تغليف'].concat(supplier ? ['المورد: ' + supplier] : [], supplyLines_(saved.lines), note ? ['ملاحظة: ' + note] : [],
      saved.by ? ['سجّله: ' + (who.manager ? 'المدير' : saved.by)] : []).join('\n'));
  }
  return state;
}
/** A receive saved by mistake: taken off the app, its rows stay in the sheet with the time and the name in Cancelled. */
function supplyCancel_(r, who) {
  let gone = null;
  const state = withTaskLock_(function () {
    const rows = tRows_('Supplies').filter(function (x) { return x.ReceiptId === String(r.id || ''); });
    if (!rows.length) throw uerr_('This receive was not found');
    if (!rows[0].Cancelled) {
      gone = rows;
      rows.forEach(function (x) { x.Cancelled = taskNow_() + (who.shared ? '' : ' ' + who.name); tPut_('Supplies', x); });
    }
    return supplyState_();
  });
  if (gone) {
    logActivity_('Orders', 'cancel supplies', gone[0].Supplier, gone.length);
    tgNotify_('receive', ['↩️ أُلغي تسجيل استلام مواد تغليف'].concat(gone[0].Supplier ? ['المورد: ' + gone[0].Supplier] : [],
      supplyLines_(gone.map(function (x) { return { name: x.Name, qty: Number(x.Qty), unit: x.Unit }; }))).join('\n'));
  }
  return state;
}
/** A new material. One removed before comes back with its history. */
function supplyItemSave_(r) {
  const name = supplyText_(r.name, 60), low = function (s) { return String(s).toLowerCase(); };
  if (name.length < 2) throw uerr_('Type the name of the material');
  if (!Object.prototype.hasOwnProperty.call(SUPPLY_UNITS, r.unit)) throw uerr_('Choose the unit');
  return withTaskLock_(function () {
    const all = supplyItems_(), was = all.filter(function (x) { return low(x.name) === low(name) || (x.en && low(x.en) === low(name)); })[0];
    if (was && !was.hidden) throw uerr_('This material is already on the list');
    if (!was && all.length >= 200) throw uerr_('The list of materials is full');
    tPut_('SupplyItems', was ? { _row: was._row, Id: was.id, Name: was.name, Unit: r.unit, Hidden: false, CreatedAt: was.at }
      : { Id: tId_('si'), Name: name, Unit: r.unit, Hidden: false, CreatedAt: new Date() });
    return supplyState_();
  });
}
function supplyItemRemove_(r) {
  return withTaskLock_(function () {
    const it = supplyItems_().filter(function (x) { return x.id === String(r.id || ''); })[0];
    if (!it) throw uerr_('This material is not on the list any more. Open the window again.');
    if (!it.hidden) tPut_('SupplyItems', { _row: it._row, Id: it.id, Name: it.name, Unit: it.unit, Hidden: true, CreatedAt: it.at || new Date() });
    return supplyState_();
  });
}

/* =====================================================================================
 * Monthly evaluation (Tasks tab, "Evaluation"; scheme of owner, 2026-12-25): the social media employee's month.
 * - Filled automatically on the evaluation day (24): the sales of their orders, read from Shopify (orders whose note
 *   starts with their code, "Aya"), for the period from that day of the month before to the day before it.
 * - Typed in the app (Meta has these numbers, the app does not): conversations, response rate, response time, reach,
 *   net follows. Each item pays its bonus at the target, half of it at the "half" limit; an item past its sanction limit
 *   costs step1 EGP the first month (no warning month: owner, 2026-12-26), then step2 for each month in a row, at most cap a month.
 * - Commission: rate1 % of sales up to tier, rate2 % above it. Pay = salary + commission + bonus - penalty.
 * Settings are edited by the manager in the app (Script Property EVAL_CONFIG; the salary is never in the code).
 * Money stays in the app: the group gets the scores only. Sheet "Evaluations": one row per month.
 * ===================================================================================== */
TASK_SHEETS.Evaluations = ['Id', 'Month', 'EmployeeId', 'Name', 'SubmittedAt', 'SubmittedBy', 'Values', 'Results', 'Pct', 'Met', 'Sanctions', 'Pay'];
const EVAL_DEFAULT = { v: 6, employeeId: '', day: 24, pass: 66, code: 'Aya', salary: 0, rate1: 2, tier: 12000, rate2: 3, step1: 65, step2: 130, cap: 200, items: [
  { key: 'rate', name: 'Response rate', nameAr: 'معدل الرد', unit: 'percent', better: 'higher', target: 96, half: 95, sanction: 95, bonus: 120 },
  { key: 'time', name: 'Response time', nameAr: 'زمن الرد', unit: 'minutes', better: 'lower', target: 90, half: 135, sanction: 180, bonus: 120 },
  { key: 'conv', name: 'Conversations started', nameAr: 'المحادثات الجديدة', unit: 'count', better: 'higher', target: 50, half: 40, sanction: null, bonus: 80 },
  { key: 'reach', name: 'Reach', nameAr: 'الوصول', unit: 'count', better: 'higher', target: 21500, half: 17000, sanction: 11000, bonus: 40 },
  { key: 'follows', name: 'Net follows', nameAr: 'صافي المتابعين الجدد', unit: 'count', better: 'higher', target: 50, half: 40, sanction: null, bonus: 40 },
  // shares of the page's posts of the period, by anyone, read from Meta (owner, 2026-12-26: it gives neither who shared
  // nor where, so the employee's own group shares cannot be counted). It starts with the 2027-01 evaluation.
  { key: 'shares', name: 'Post shares', nameAr: 'مشاركات المنشورات', unit: 'count', better: 'higher', target: 250, half: 200, sanction: 150, bonus: 80, from: '2027-01' }
] };
const EVAL_MONEY = ['salary', 'rate1', 'tier', 'rate2', 'step1', 'step2', 'cap'];
/* The targets are reviewed every 3 saved months (owner, 2026-12-25): an item reached 110% or more on average gets a target
 * 10% harder, under 70% 10% easier but never easier than its floor. The response rate stays (it cannot pass 100%). The
 * manager approves before anything changes. */
const EVAL_REVIEW = { months: 3, up: 110, down: 70, step: 0.1, floor: { time: 135, conv: 40, reach: 17000, follows: 40, shares: 200 } };
Object.assign(TASK_ACTIONS, {
  evalInit: function (r, who) { return evalInit_(who); },
  evalSave: function (r, who) { return evalSave_(r, who); },
  evalSales: function (r, who) { return evalSalesNow_(r, who); },
  evalConfig: function (r, who) { return evalConfigSave_(r, who); },
  evalReview: function (r, who) { return evalDecide_(r, who); }
});
function evalConfig_() {
  const d = JSON.parse(JSON.stringify(EVAL_DEFAULT));
  try {
    const c = JSON.parse(P.getProperty('EVAL_CONFIG') || 'null');
    if (c && c.v === 2) { c.v = 3; if (c.rate1 == 3 && c.rate2 == 5) { c.rate1 = d.rate1; c.rate2 = d.rate2; } }   // commission is now 2% and 3% (owner, 2026-12-25)
    // response time is judged by the mean: its limits and reach's changed with it (owner, 2026-12-25)
    if (c && c.v === 3) {
      c.v = 4;
      (c.items || []).forEach(function (it) {
        d.items.forEach(function (x) { if (x.key === it.key && (x.key === 'time' || x.key === 'reach')) { it.target = x.target; it.half = x.half; it.sanction = x.sanction; } });
      });
    }
    if (c && c.v === 4) {
      c.v = 5;
      c.items = (c.items || []).concat(d.items.filter(function (x) { return x.key === 'shares'; }));
    }
    // group shares typed by hand (1,200) became the posts' shares read from Meta (250)
    if (c && c.v === 5) {
      c.v = d.v;
      c.items = (c.items || []).map(function (it) {
        return it.key === 'shares' ? d.items.filter(function (x) { return x.key === 'shares'; })[0] : it;
      });
    }
    if (c && c.v === d.v) {
      // the names are the app's (reach is no longer "unpaid"), the numbers are the manager's
      (c.items || []).forEach(function (it) {
        d.items.forEach(function (x) { if (x.key === it.key) { it.name = x.name; it.nameAr = x.nameAr; } });
      });
      return c;
    }
    if (c) { d.employeeId = c.employeeId || ''; d.pass = c.pass || d.pass; }   // settings of the old scheme: keep who and the pass mark
  } catch (e) {}
  return d;
}
/** "75", "1:15", "1 hr 15m", "1h15", "90 min" -> minutes; "95.2%" -> 95.2; "27.6K" -> 27600 */
function evalNumber_(v, unit) {
  let s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  if (unit === 'count') s = s.replace(/,(?=\d{3}(\D|$))/g, '');   // "33,000" is thirty-three thousand
  s = s.replace(/,/g, '.');
  if (unit === 'minutes') {
    let m = /^(\d+):(\d{1,2})$/.exec(s);
    if (m) return +m[1] * 60 + +m[2];
    m = /^(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|ساعة|ساعات|س))?\s*(?:(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|د|دقيقة|دقائق)?)?$/.exec(s);
    if (m && (m[1] || m[2])) return Math.round((+(m[1] || 0)) * 60 + (+(m[2] || 0)));
    return NaN;
  }
  let times = 1;
  if (unit === 'count' && /k$/.test(s)) { times = 1000; s = s.slice(0, -1); }
  const n = Number(s.replace(/%$/, '').trim()) * times;
  return isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
function evalMonth_(ymd) { return String(ymd || taskToday_()).slice(0, 7); }
function evalMonthBefore_(month) { return addDays_(month + '-01', -1).slice(0, 7); }
/** The sales period of a month: from the evaluation day of the month before to the day before it. */
function evalPeriod_(cfg, month) {
  const day = ('0' + Math.min(Math.max(Number(cfg.day) || 24, 1), 28)).slice(-2);
  return { from: evalMonthBefore_(month) + '-' + day, to: addDays_(month + '-' + day, -1) };
}
/** The employee's orders of the period: the note starts with their code ("Aya", "AYA", "Aya + a remark"). Counted: not
 *  cancelled and paid (what was refunded or removed is already out of the current subtotal; shipping is not in it).
 *  Notes that are only "A" / "Ay" are not counted but listed, so they can be corrected in Shopify. */
function evalSales_(cfg, month) {
  const per = evalPeriod_(cfg, month), code = String(cfg.code || 'Aya').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mine = new RegExp('^\\s*' + code + '(?![a-z\\u0600-\\u06ff])', 'i'), unclear = /^\s*(a|ay)\s*$/i;
  const out = { from: per.from, to: per.to, sales: 0, orders: 0, left: 0, unclear: [], at: new Date().toISOString() };
  let cursor = null;
  for (let page = 0; ; page++) {
    if (page === 30) throw new Error('Too many orders in one period');
    const d = shopify_('query EvalOrders($cursor: String, $q: String!) { orders(first: 100, after: $cursor, query: $q, sortKey: CREATED_AT) {' +
      ' pageInfo { hasNextPage endCursor } nodes { name note createdAt cancelledAt displayFinancialStatus currentSubtotalPriceSet { shopMoney { amount } } } } }',
      { cursor: cursor, q: 'created_at:>=' + addDays_(per.from, -1) + ' created_at:<=' + addDays_(per.to, 2) });
    d.orders.nodes.forEach(function (o) {
      const day = cairoDay_(o.createdAt);
      if (day < per.from || day > per.to) return;
      const note = String(o.note || '');
      if (!mine.test(note)) { if (!o.cancelledAt && unclear.test(note)) out.unclear.push(o.name); return; }
      const amount = Number(o.currentSubtotalPriceSet.shopMoney.amount) || 0;
      if (o.cancelledAt || ['PAID', 'PARTIALLY_REFUNDED'].indexOf(o.displayFinancialStatus) === -1 || !amount) { out.left++; return; }
      out.sales += amount; out.orders++;
    });
    if (!d.orders.pageInfo.hasNextPage) break;
    cursor = d.orders.pageInfo.endCursor;
  }
  out.sales = Math.round(out.sales * 100) / 100;
  return out;
}
/* ---- Meta (Facebook page + Instagram) numbers for the evaluation (owner, 2026-12-25: "all of it connected").
 * Script Property META_TOKEN (typed only in the project's Script Properties) = a Page access token, or a token that lists
 * the page in me/accounts (a business "system user" token, which never expires; META_PAGE_ID chooses among several
 * pages). Each number is read
 * on its own: what Meta refuses stays to be typed, and the app shows why. Reach and follows come from Page Insights
 * (owner, 2026-12-25) and Instagram's insights. Page Insights has no response rate or time: those are worked out from
 * the messages, which needs Meta's "Advanced Access" (app review). */
const META_API = 'https://graph.facebook.com/v25.0/';
let metaPageToken_ = '';   // the page's own token, when META_TOKEN is a user's / system user's
function metaUsePage_() {
  metaPageToken_ = '';
  let pages = [];
  try { pages = metaGet_('me/accounts', { fields: 'id,access_token' }).data || []; } catch (e) { return; }   // a Page token has no accounts
  if (!pages.length) return;
  const id = P.getProperty('META_PAGE_ID'), page = id ? pages.filter(function (x) { return x.id === id; })[0] : pages.length === 1 && pages[0];
  if (!page) throw new Error('Meta: several pages, or META_PAGE_ID is not one of them: ' + pages.map(function (x) { return x.id; }).join(', '));
  metaPageToken_ = page.access_token;
}
function metaGet_(path, params) {
  const q = Object.keys(params || {}).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  const url = /^https:/.test(path) ? path : META_API + path + (q ? '?' + q : '');
  let j;
  try {
    j = JSON.parse(UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + (metaPageToken_ || P.getProperty('META_TOKEN')) }, muteHttpExceptions: true }).getContentText());
  } catch (e) { throw new Error('Meta did not answer'); }   // never the address: a "next page" one carries the token
  if (j.error) throw new Error('Meta: ' + String(j.error.message).slice(0, 200));
  return j;
}
/** Every row of a list, page after page, until `stop(row)` or `max` pages. */
function metaList_(path, params, stop, max) {
  const out = [];
  let j = metaGet_(path, params);
  for (let page = 1; ; page++) {
    for (let i = 0; i < (j.data || []).length; i++) { if (stop && stop(j.data[i])) return out; out.push(j.data[i]); }
    if (!(j.paging && j.paging.next)) return out;
    if (page >= (max || 40)) throw new Error('Meta: too much to read for one period');
    j = metaGet_(j.paging.next);
  }
}
function metaTime_(s) { return Date.parse(String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')); }
function metaSum_(id, metric, since, until) {
  const d = metaGet_(id + '/insights', { metric: metric, period: 'day', since: since, until: until }).data;
  if (!d || !d.length) throw new Error('Meta: no data for ' + metric);
  return d[0].values.reduce(function (n, v) { return n + (Number(v.value) || 0); }, 0);
}
/** Instagram: followed minus unfollowed (at most 30 days in one request; needs 100 followers). */
function metaIgFollows_(ig, since, until) {
  let net = 0;
  for (let a = since; a < until; a += 30 * 86400) {
    const d = metaGet_(ig + '/insights', { metric: 'follows_and_unfollows', period: 'day', metric_type: 'total_value', breakdown: 'follow_type', since: a, until: Math.min(a + 30 * 86400, until) }).data;
    const b = d && d[0] && d[0].total_value && d[0].total_value.breakdowns;
    if (!b) throw new Error('Meta: no Instagram follow numbers');
    (b[0].results || []).forEach(function (x) { net += (x.dimension_values[0] === 'FOLLOWER' ? 1 : -1) * Number(x.value); });
  }
  return net;
}
/** Messenger + Instagram messages of the period (comments are not read; the last 20 messages of each conversation).
 *  A customer's turn is answered when the page replies within 24 hours; replies sent within 10 seconds are automatic ones
 *  and do not count. Response rate = turns answered. Response time (owner, 2026-12-25) = the MEAN wait of the FIRST
 *  message of an exchange (nobody wrote for 6 hours): counting every line of a live chat gave 4 minutes, and Meta's own
 *  figure is an average too (the median came far under it). A conversation
 *  starts after 7 quiet days. `detail` shows how the numbers came out. */
function metaTalks_(page, ig, from, to) {
  const ours = [page, ig], waits = [], firsts = [];
  let turns = 0, started = 0, ignored = 0, chats = 0;
  ['messenger', 'instagram'].forEach(function (platform) {
    if (platform === 'instagram' && !ig) return;
    metaList_(page + '/conversations', { platform: platform, fields: 'updated_time,messages.limit(20){created_time,from}', limit: 25 },
      function (c) { return metaTime_(c.updated_time) < from; }, 80).forEach(function (c) {
      const m = ((c.messages && c.messages.data) || []).map(function (x) { return { at: metaTime_(x.created_time), us: ours.indexOf(x.from && x.from.id) !== -1 }; })
        .sort(function (a, b) { return a.at - b.at; });
      let open = null, last = null, first = false, read = false;
      const close = function (reply) {
        if (open !== null && open >= from && open < to) {
          read = true;
          if (reply !== null && reply - open <= 86400e3) {
            turns++; waits.push((reply - open) / 60000);
            if (first) firsts.push((reply - open) / 60000);
          } else if (Date.now() - open > 86400e3) turns++;       // still within its 24 hours: not judged yet
        }
        open = null;
      };
      m.forEach(function (x, i) {
        // the oldest of 20 messages: what came before it is not known
        const after = last === null ? (i === 0 && m.length < 20 ? Infinity : 0) : x.at - last;
        if (!x.us && x.at >= from && x.at < to && after > 7 * 86400e3) started++;
        if (!x.us && open === null) { open = x.at; first = after > 6 * 3600e3; }
        else if (x.us && open !== null) { if (x.at - open > 10000) close(x.at); else ignored++; }
        last = x.at;
      });
      close(null);
      if (read) chats++;
    });
  });
  if (!turns) throw new Error('Meta: no customer messages found');
  const median = function (list) {
    const v = list.slice().sort(function (a, b) { return a - b; }), half = Math.floor(v.length / 2);
    return !v.length ? 24 * 60 : v.length % 2 ? v[half] : (v[half - 1] + v[half]) / 2;
  };
  const average = function (list) { return !list.length ? 24 * 60 : list.reduce(function (n, w) { return n + w; }, 0) / list.length; };
  const of = firsts.length ? firsts : waits;   // no new exchange in the period: every reply
  return { rate: Math.round(waits.length / turns * 1000) / 10, time: Math.round(average(of)), conv: started,
    detail: { chats: chats, turns: turns, answered: waits.length, ignored: ignored, firsts: firsts.length,
      firstMedian: Math.round(median(of)), allMedian: Math.round(median(waits)) } };
}
/** Page Insights: the people who saw anything of the page in the 28 days ending with the period, and the Instagram
 *  accounts reached in it (at most 30 days). Ads and automatic posts are inside: Meta does not take them out here. */
function metaReach_(page, ig, from, to) {
  const d = metaGet_(page + '/insights', { metric: 'page_total_media_view_unique', period: 'days_28', since: to / 1000 - 2 * 86400, until: to / 1000 }).data;
  const v = d && d[0] && d[0].values;
  if (!v || !v.length) throw new Error('Meta: no data for page_total_media_view_unique');
  const out = { fb: Number(v[v.length - 1].value) || 0, ig: 0 };
  if (ig) {
    const i = metaGet_(ig + '/insights', { metric: 'reach', period: 'day', metric_type: 'total_value', since: Math.max(from, to - 30 * 86400e3) / 1000, until: to / 1000 }).data;
    const n = i && i[0] && i[0].total_value && i[0].total_value.value;
    if (n === undefined) throw new Error('Meta: no Instagram reach');
    out.ig = Number(n) || 0;
  }
  return out;
}
/** Every number Meta gives for the period: { values, errors: { item: why }, messengerOnly, at }. */
function evalMeta_(per) {
  const from = Date.parse(per.from + 'T00:00:00+02:00'), to = Date.parse(addDays_(per.to, 1) + 'T00:00:00+02:00');
  const out = { values: {}, errors: {}, detail: {}, messengerOnly: false, at: new Date().toISOString() };
  const step = function (keys, fn) { try { fn(); } catch (e) { keys.forEach(function (k) { out.errors[k] = e.message; }); } };
  let page = '', ig = '';
  step(['rate', 'time', 'conv', 'reach', 'follows', 'shares'], function () {
    metaUsePage_();
    const me = metaGet_('me', { fields: 'id,instagram_business_account' });
    page = me.id; ig = (me.instagram_business_account && me.instagram_business_account.id) || '';
  });
  if (!page) return out;
  step(['rate', 'time'], function () {
    const t = metaTalks_(page, ig, from, to);
    out.values.rate = t.rate; out.values.time = t.time; out.values.conv = t.conv; out.detail.talks = t.detail;
  });
  if (out.values.conv === undefined) step(['conv'], function () {   // no permission for the messages: Meta's own count, Messenger only
    out.values.conv = metaSum_(page, 'page_messages_new_conversations_unique', from / 1000, to / 1000); out.messengerOnly = true;
  });
  step(['follows'], function () {
    let n = metaSum_(page, 'page_daily_follows_unique', from / 1000, to / 1000) - metaSum_(page, 'page_daily_unfollows_unique', from / 1000, to / 1000);
    if (ig) n += metaIgFollows_(ig, from / 1000, to / 1000);
    out.values.follows = n;
  });
  step(['reach'], function () {
    const n = metaReach_(page, ig, from, to);
    out.values.reach = n.fb + n.ig; out.detail.reach = n;
  });
  step(['shares'], function () {
    const posts = metaList_(page + '/published_posts', { fields: 'created_time,shares', since: from / 1000, until: to / 1000, limit: 100 });
    if (!posts.length) throw new Error('Meta: no posts found in the period');
    // a post nobody shared has no "shares" field
    out.values.shares = posts.reduce(function (n, p) { return n + ((p.shares && Number(p.shares.count)) || 0); }, 0);
    out.detail.posts = posts.length;
  });
  return out;
}
function evalSaved_(key) { try { return JSON.parse(P.getProperty(key) || '{}') || {}; } catch (e) { return {}; } }
function evalKeep_(key, month, value) {
  const all = evalSaved_(key); all[month] = value;
  // a property holds 9 KB: the details are kept for this month only
  if (key === 'EVAL_META') Object.keys(all).forEach(function (k) { if (k !== month) delete all[k].detail; });
  Object.keys(all).sort().slice(0, -13).forEach(function (k) { delete all[k]; });
  P.setProperty(key, JSON.stringify(all));
}
/** Reads Meta's numbers of the month and keeps them; null when Meta is not connected. */
function evalMetaFetch_(cfg, month) {
  if (!P.getProperty('META_TOKEN')) return null;
  const m = evalMeta_(evalPeriod_(cfg, month));
  withTaskLock_(function () { evalKeep_('EVAL_META', month, m); });
  return m;
}

function evalSalesSaved_() { return evalSaved_('EVAL_SALES'); }
/** Reads the month's sales from Shopify and keeps them (13 months); an evaluation already saved gets the new commission. */
function evalSalesFetch_(cfg, month) {
  const s = evalSales_(cfg, month);
  withTaskLock_(function () {
    evalKeep_('EVAL_SALES', month, s);
    const row = tRows_('Evaluations').filter(function (x) { return x.Month === month; })[0];
    if (row && row.Pay) {
      const pay = JSON.parse(row.Pay);
      row.Pay = JSON.stringify(evalTotal_(cfg, pay, s)); tPut_('Evaluations', row);
    }
  });
  return s;
}
function evalCommission_(cfg, sales) {
  return Math.round((Math.min(sales, cfg.tier) * cfg.rate1 + Math.max(0, sales - cfg.tier) * cfg.rate2) / 100);
}
function evalTotal_(cfg, pay, sales) {
  pay.sales = sales || null;
  pay.commission = sales ? evalCommission_(cfg, sales.sales) : null;
  pay.total = Math.round(pay.salary + (pay.commission || 0) + pay.bonus - pay.penalty);
  return pay;
}
/** How many months in a row, this one included, the item was past its sanction limit (counted under this scheme only). */
function evalStreak_(rows, month, key) {
  let n = 1;
  for (let m = evalMonthBefore_(month); n < 24; m = evalMonthBefore_(m), n++) {
    const x = rows.filter(function (r) { return r.month === m && r.pay; })[0];
    if (!x || x.sanctions.indexOf(key) === -1) break;
  }
  return n;
}
function evalScore_(cfg, values, rows, month) {
  let bonus = 0, penalty = 0;
  const results = cfg.items.map(function (it) {
    const v = values[it.key], set = function (x) { return x != null && x !== ''; };
    const reaches = function (limit) { return it.better === 'lower' ? v <= limit : v >= limit; };
    const ok = reaches(it.target), half = !ok && set(it.half) && reaches(Number(it.half));
    const sanction = set(it.sanction) && (it.better === 'lower' ? v > Number(it.sanction) : v < Number(it.sanction));
    const out = { key: it.key, value: v, target: it.target, achieved: ok, half: half, sanction: sanction,
      bonus: ok ? Number(it.bonus) || 0 : half ? (Number(it.bonus) || 0) / 2 : 0, penalty: 0, streak: 0 };
    if (sanction) {
      out.streak = evalStreak_(rows, month, it.key);
      out.penalty = Number(out.streak === 1 ? cfg.step1 : cfg.step2) || 0;
    }
    // how far the item got, for the month's percentage: above the target lifts it, up to 150% (owner, 2026-12-25)
    const t = Number(it.target), r = !(t > 0) ? (ok ? 1 : 0) : it.better === 'lower' ? (v > 0 ? t / v : 1.5) : v / t;
    out.ratio = Math.round(Math.max(0, Math.min(1.5, r)) * 100);
    bonus += out.bonus; penalty += out.penalty;
    return out;
  });
  const pct = Math.round(results.reduce(function (n, x) { return n + x.ratio; }, 0) / results.length);
  const met = pct >= Number(cfg.pass || 66);
  // the bonus is paid only when the month meets the target (owner, 2026-12-25); commission and penalty do not depend on it
  let held = 0;
  if (!met) { held = bonus; bonus = 0; results.forEach(function (x) { x.bonus = 0; }); }
  return { results: results, pct: pct, met: met, bonus: bonus, held: held, penalty: Math.min(penalty, Number(cfg.cap) || 0),
    sanctions: results.filter(function (x) { return x.sanction; }).map(function (x) { return x.key; }) };
}
/** The proposal of new targets, or null: the last full block of 3 months saved since the last decision. */
function evalReview_(cfg, rows) {
  const R = EVAL_REVIEW;
  const got = function (x, key) { return x.results.filter(function (y) { return y.key === key && y.ratio != null; })[0]; };
  const months = rows.filter(function (x) { return x.pay && x.month > (cfg.reviewed || '') && got(x, 'reach'); })   // the current scheme only
    .sort(function (a, b) { return a.month.localeCompare(b.month); });
  const n = Math.floor(months.length / R.months);
  if (!n) return null;
  const block = months.slice((n - 1) * R.months, n * R.months), items = [];
  cfg.items.forEach(function (it) {
    const floor = R.floor[it.key], t = Number(it.target), lower = it.better === 'lower';
    if (floor === undefined || !(t > 0)) return;
    const values = block.map(function (x) { const y = got(x, it.key); return y ? Number(y.value) : null; }).filter(function (v) { return v !== null; });
    if (values.length < R.months) return;
    const average = values.reduce(function (a, v) { return a + v; }, 0) / values.length;
    const pct = Math.round(values.reduce(function (a, v) { return a + Math.max(0, Math.min(1.5, lower ? (v > 0 ? t / v : 1.5) : v / t)); }, 0) / values.length * 100);
    const harder = pct >= R.up;
    if (!harder && pct >= R.down) return;
    const unit = it.key === 'reach' ? 100 : 1;
    let next = Math.round(t * (harder === lower ? 1 - R.step : 1 + R.step) / unit) * unit;
    if (!harder) next = lower ? Math.min(next, floor) : Math.max(next, floor);
    if (harder ? (lower ? next >= t : next <= t) : (lower ? next <= t : next >= t)) return;   // already at the floor
    // the half bonus moves with the target and stays on the safe side of the sanction limit, which does not move
    let half = it.half == null || it.half === '' ? it.half : Math.round(it.half * next / t / unit) * unit;
    if (half != null && half !== '' && it.sanction != null && it.sanction !== '') half = lower ? Math.min(half, it.sanction) : Math.max(half, it.sanction);
    items.push({ key: it.key, name: it.name, unit: it.unit, average: Math.round(average * 10) / 10, pct: pct, target: t, next: next, half: it.half, nextHalf: half });
  });
  return items.length ? { months: block.map(function (x) { return x.month; }), through: block[block.length - 1].month, items: items } : null;
}
/** The manager approves the new targets or keeps the current ones; either way these months are not asked about again. */
function evalDecide_(r, who) {
  needManager_(who);
  withTaskLock_(function () {
    const cfg = evalConfig_(), rows = tRows_('Evaluations').map(evalOut_), p = evalReview_(cfg, rows);
    if (!p || p.through !== r.through) throw uerr_('The proposal changed. Open the evaluation again');
    if (r.accept === true) {
      // months already saved keep the targets they were judged by, also when saved again
      cfg.prev = { through: rows.map(function (x) { return x.month; }).sort().pop(), items: cfg.items };
      cfg.items = cfg.items.map(function (it) {
        const c = p.items.filter(function (x) { return x.key === it.key; })[0];
        return c ? Object.assign({}, it, { target: c.next, half: c.nextHalf }) : it;
      });
    }
    cfg.reviewed = p.through;
    P.setProperty('EVAL_CONFIG', JSON.stringify(cfg));
  });
  logActivity_('Tasks', r.accept === true ? 'new evaluation targets' : 'evaluation targets kept', r.through, 0);
  return { ok: true };
}
/** The settings a month is judged by. */
function evalFor_(cfg, month) {
  const items = cfg.prev && month <= cfg.prev.through ? cfg.prev.items : cfg.items;
  // an item added later does not count for the months before it
  return Object.assign({}, cfg, { items: items.filter(function (it) { return !it.from || it.from <= month; }) });
}
function evalOut_(x) {
  const j = function (v) { try { return JSON.parse(v || 'null'); } catch (e) { return null; } };
  return { id: x.Id, month: x.Month, employeeId: x.EmployeeId, name: x.Name, submittedAt: x.SubmittedAt ? new Date(x.SubmittedAt).toISOString() : '',
    submittedBy: x.SubmittedBy, values: j(x.Values) || {}, results: j(x.Results) || [], pct: Number(x.Pct), met: x.Met === true || x.Met === 'TRUE', sanctions: j(x.Sanctions) || [], pay: j(x.Pay) };
}
function evalMine_(cfg, who) { return who.manager || cfg.employeeId === who.id; }
function evalInit_(who) {
  const cfg = evalConfig_();
  if (!evalMine_(cfg, who)) return { ok: true, allowed: false };
  const month = evalMonth_();
  let sales = evalSalesSaved_()[month] || null, salesError = false;
  // the morning run did not get them (Shopify down, no trigger): read them now that the period has ended
  if (cfg.employeeId && evalPeriod_(cfg, month).to < taskToday_() && (!sales || cairoDay_(sales.at) <= sales.to)) {
    try { sales = evalSalesFetch_(cfg, month); } catch (e) { salesError = true; logError_('Tasks', 'evaluation sales', e); }
  }
  let meta = evalSaved_('EVAL_META')[month] || null;
  if (cfg.employeeId && evalPeriod_(cfg, month).to < taskToday_() && (!meta || cairoDay_(meta.at) <= evalPeriod_(cfg, month).to)) meta = evalMetaFetch_(cfg, month) || meta;
  const rows = tRows_('Evaluations').map(evalOut_).sort(function (a, b) { return b.month.localeCompare(a.month); });
  return { ok: true, allowed: true, role: who.manager ? 'manager' : 'employee', config: cfg, month: month, period: evalPeriod_(cfg, month), sales: sales, salesError: salesError, meta: meta, metaConnected: !!P.getProperty('META_TOKEN'),
    current: rows.filter(function (x) { return x.month === month; })[0] || null, history: rows.slice(0, 24),
    review: who.manager ? evalReview_(cfg, rows) : null };
}
function evalAskMonth_(r) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(r.month || '')) ? r.month : evalMonth_(); }
/** "Update sales from Shopify". Shopify gives only the last 60 days, so only this month and the one before. */
function evalSalesNow_(r, who) {
  const cfg = evalConfig_(), month = evalAskMonth_(r);
  if (!evalMine_(cfg, who)) throw uerr_('Only the manager can do this');
  if (month !== evalMonth_() && month !== evalMonthBefore_(evalMonth_())) throw uerr_('Sales can be read for this month and the month before only');
  return { ok: true, sales: evalSalesFetch_(cfg, month), meta: evalMetaFetch_(cfg, month) };
}
function evalSave_(r, who) {
  const cfg = evalConfig_();
  if (!evalMine_(cfg, who)) throw uerr_('Only the manager can do this');
  if (!cfg.employeeId) throw uerr_('Choose who fills the evaluation first');
  const month = evalAskMonth_(r), items = evalFor_(cfg, month).items;
  const values = {}, auto = (evalSaved_('EVAL_META')[month] || {}).values || {}, typed = [];
  items.forEach(function (it) {
    let n = evalNumber_((r.values || {})[it.key], it.unit);
    if (n == null && auto[it.key] !== undefined) n = auto[it.key];
    if (n == null) throw uerr_('Fill in every item');
    // follows can go down (more unfollows than follows)
    if (isNaN(n) || (n < 0 && it.key !== 'follows')) throw uerr_('Not a number: ' + it.name);
    values[it.key] = n;
    if (auto[it.key] !== n) typed.push(it.key);
  });
  let sales = evalSalesSaved_()[month] || null;
  if (month === evalMonth_() || month === evalMonthBefore_(evalMonth_())) {
    try { sales = evalSalesFetch_(cfg, month); } catch (e) { logError_('Tasks', 'evaluation sales', e); }
  }
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === cfg.employeeId; })[0] || {};
  let sc;
  const row = withTaskLock_(function () {
    const all = tRows_('Evaluations'), old = all.filter(function (x) { return x.Month === month; })[0];
    sc = evalScore_(evalFor_(cfg, month), values, all.map(evalOut_), month);
    const pay = evalTotal_(cfg, { salary: Number(cfg.salary) || 0, bonus: sc.bonus, held: sc.held, penalty: sc.penalty, typed: typed }, sales);
    const x = Object.assign(old || { Id: tId_('V') }, { Month: month, EmployeeId: cfg.employeeId, Name: emp.Name || '', SubmittedAt: new Date(), SubmittedBy: who.name,
      Values: JSON.stringify(values), Results: JSON.stringify(sc.results), Pct: sc.pct, Met: sc.met, Sanctions: JSON.stringify(sc.sanctions), Pay: JSON.stringify(pay) });
    tPut_('Evaluations', x);
    // the reminder task of this month is done now
    tRows_('Tasks').forEach(function (t) { if (t.RepeatId === 'EVAL-' + month && t.Status === 'open') { t.Status = 'done'; t.DoneAt = new Date(); t.DoneVia = 'evaluation'; tPut_('Tasks', t); } });
    return x;
  });
  logActivity_('Tasks', 'evaluation', month, sc.pct, { met: sc.met, by: who.name });
  const fmt = function (it, v) { return it.unit === 'percent' ? v + '%' : it.unit === 'minutes' ? v + ' دقيقة' : String(v); };
  const L = ['📊 تقييم السوشيال ميديا — ' + month + (emp.Name ? '\n👤 ' + emp.Name : ''), ''];
  items.forEach(function (it, i) {
    const x = sc.results[i];
    L.push((x.achieved ? '✅ ' : '❌ ') + it.nameAr + ': ' + fmt(it, x.value) + ' / المستهدف ' + fmt(it, it.target) + (x.sanction ? ' ⚠️ تجاوز حد العقوبة' : ''));
  });
  L.push('', 'النتيجة: ' + sc.pct + '% — ' + (sc.met ? '✅ حقّق المستهدف' : '❌ لم يحقّق المستهدف') + ' (الحد ' + (cfg.pass || 66) + '%)');
  if (sc.sanctions.length) L.push('⚠️ بنود تجاوزت حد العقوبة: ' + sc.sanctions.length);
  const review = evalReview_(cfg, tRows_('Evaluations').map(evalOut_));
  if (review && review.through === month) L.push('📈 مراجعة المستهدفات جاهزة لاعتماد المدير في التطبيق');
  tgNotify_('tasks', L.join('\n'));
  return { ok: true, evaluation: evalOut_(row) };
}
function evalConfigSave_(r, who) {
  needManager_(who);
  const c = r.config || {}, cur = evalConfig_();
  const emp = c.employeeId ? tRows_('TaskStaff').filter(function (e) { return e.Id === c.employeeId && e.Active !== false; })[0] : null;
  if (c.employeeId && !emp) throw uerr_('Choose the employee');
  const day = Math.round(Number(c.day)), pass = Math.round(Number(c.pass));
  if (!(day >= 1 && day <= 28)) throw uerr_('Choose a day from 1 to 28');
  if (!(pass >= 1 && pass <= 100)) throw uerr_('The pass mark must be between 1 and 100');
  // a value not sent keeps the saved one; an empty "half" or sanction limit switches it off
  const num = function (v, unit, name, old, mayBeEmpty) {
    if (v === undefined) return old;
    if (mayBeEmpty && (v === '' || v === null)) return null;
    const n = evalNumber_(v, unit);
    if (n == null || isNaN(n) || n < 0) throw uerr_('Not a number: ' + name);
    return n;
  };
  const items = cur.items.map(function (it) {
    const n = (c.items || []).filter(function (x) { return x.key === it.key; })[0] || {};
    return Object.assign({}, it, { target: num(n.target, it.unit, it.name, it.target), half: num(n.half, it.unit, it.name, it.half, true),
      sanction: num(n.sanction, it.unit, it.name, it.sanction, true), bonus: num(n.bonus, 'count', it.name, it.bonus) });
  });
  const cfg = { v: EVAL_DEFAULT.v, employeeId: emp ? emp.Id : '', day: day, pass: pass, code: cur.code, items: items };
  EVAL_MONEY.forEach(function (k) { cfg[k] = num(c[k], 'count', k, cur[k]); });
  if (cur.reviewed) cfg.reviewed = cur.reviewed;
  if (cur.prev && JSON.stringify(items) === JSON.stringify(cur.items)) cfg.prev = cur.prev;   // targets typed by hand apply as before
  P.setProperty('EVAL_CONFIG', JSON.stringify(cfg));
  logActivity_('Tasks', 'evaluation settings', emp ? emp.Name : '-', 0);
  return { ok: true, config: cfg };
}
/** Morning, on the evaluation day: the sales of the period are read from Shopify, and the employee gets a task to type
 *  the other numbers. */
function evalReminder_(ymd) {
  const cfg = evalConfig_();
  if (!cfg.employeeId) return false;
  if (dayInfo_(ymd).day !== (Number(cfg.day) || 24)) return false;
  const month = evalMonth_(ymd);
  let sales = null;
  try { sales = evalSalesFetch_(cfg, month); } catch (e) { logError_('Tasks', 'evaluation sales', e); }
  const meta = evalMetaFetch_(cfg, month);
  if (tRows_('Evaluations').some(function (x) { return x.Month === month; })) return false;
  // everything read by itself: the month is filled, nothing to type
  if (sales && meta && evalFor_(cfg, month).items.every(function (it) { return meta.values[it.key] !== undefined; })) {
    evalSave_({ month: month, values: {} }, { manager: true, name: 'Automatic' });
    return true;
  }
  if (tRows_('Tasks').some(function (t) { return t.RepeatId === 'EVAL-' + month; })) return false;
  const emp = tRows_('TaskStaff').filter(function (e) { return e.Id === cfg.employeeId && e.Active !== false; })[0];
  if (!emp) return false;
  const t = withTaskLock_(function () {
    return tPut_('Tasks', { Id: tId_('T'), Title: 'تعبئة تقييم السوشيال ميديا لشهر ' + month,
      Notes: (sales ? 'المبيعات سُجِّلت تلقائيًا من Shopify. ' : '') + 'أدخِل باقي الأرقام من تطبيق PFOP: تبويب المهام ← التقييم الشهري.',
      EmployeeId: emp.Id, Due: ymd, Status: 'open', CreatedAt: new Date(), DoneAt: '', DoneVia: '', RepeatId: 'EVAL-' + month });
  });
  sendTask_(t, emp, '📊 موعد التقييم الشهري');
  return true;
}

/* =====================================================================================
 * Unloading bonus (owner, 2026-12-16; Tasks tab "Bonus"): the worker who unloads the goods (تعتيق) earns a bonus at
 * once on every purchase-order receive: perKg EGP for every kg received (all pieces, cans / pouches / small packs
 * included) + perPack EGP for every BIG package (one unit of at least minPackKg kg that is not a can or pouch).
 * Can / pouch: a word of `words` in the product title, type or tags; tag `bonus-no-count` leaves a product out of the
 * count, `bonus-count` counts it. Only pieces taken into stock (accepted + extra) count, never rejected / cancelled.
 * Weights are Shopify's (inventoryItem.measurement.weight); a piece without one counts for nothing (listed).
 * Each receive is one row of the sheet UnloadBonus (kept). Previous POs: bonusHistory works the same out of the
 * accepted quantities Shopify keeps on each received shipment (current weights and rates; extras not included).
 * Settings in the Script Property BONUS_CONFIG (manager, in the app).
 * ===================================================================================== */
TASK_SHEETS.UnloadBonus = ['Id', 'At', 'PO', 'Supplier', 'Pieces', 'Kg', 'Packs', 'Small', 'NoWeight', 'Bonus', 'Rates', 'Key'];
const BONUS_DEFAULT = { employeeId: '', perKg: 0.1, perPack: 1, minPackKg: 2,
  words: 'can, cans, canned, tin, tins, pouch, pouches, wet, علبة, علب, معلب, معلبات, باوتش, بوتش' };
const BONUS_ITEM_FIELDS = 'variants(first: 1) { nodes { displayName product { title productType tags } } }';
Object.assign(TASK_ACTIONS, {
  bonusInit: function (r, who) { return bonusInit_(who); },
  bonusConfig: function (r, who) { return bonusConfigSave_(r, who); },
  bonusHistory: function (r, who) { return bonusHistory_(r, who); }
});
function bonusConfig_() {
  let c = null;
  try { c = JSON.parse(P.getProperty('BONUS_CONFIG') || 'null'); } catch (e) { c = null; }
  return Object.assign({}, BONUS_DEFAULT, c || {});
}
/** One inventory item (InventoryItem node with measurement + BONUS_ITEM_FIELDS) -> {kg, title, type, tags}. */
function bonusItemInfo_(n) {
  const v = (n && n.variants && n.variants.nodes && n.variants.nodes[0]) || {}, p = v.product || {};
  return { kg: weightKg_(n && n.measurement), title: v.displayName || p.title || '', type: p.productType || '', tags: p.tags || [] };
}
/** Does one unit count as a big package? (>= minPackKg and not a can / pouch) */
function bonusIsPack_(it, cfg) {
  const tags = (it.tags || []).map(function (t) { return String(t).trim().toLowerCase(); });
  if (tags.indexOf('bonus-no-count') !== -1) return false;
  if (tags.indexOf('bonus-count') !== -1) return true;
  if (!(it.kg >= Number(cfg.minPackKg || 2))) return false;
  const text = (String(it.title || '') + ' ' + String(it.type || '') + ' ' + tags.join(' ')).toLowerCase();
  return !String(cfg.words || '').split(/[,،\n]+/).some(function (w) {
    w = w.trim().toLowerCase();
    if (!w) return false;
    if (/^[a-z0-9 ]+$/.test(w)) return new RegExp('(^|[^a-z0-9])' + w + '($|[^a-z0-9])').test(text);
    return text.indexOf(w) !== -1;
  });
}
/** list of {units, kg, title, type, tags} -> {pieces, kg, packs, small, noWeight, bonus} with the rates of cfg. */
function bonusCalc_(list, cfg) {
  cfg = cfg || bonusConfig_();
  const o = { pieces: 0, kg: 0, packs: 0, small: 0, noWeight: 0, bonus: 0, perKg: Number(cfg.perKg) || 0, perPack: Number(cfg.perPack) || 0 };
  list.forEach(function (it) {
    const u = Number(it.units) || 0;
    if (!u) return;
    o.pieces += u;
    if (it.kg == null) { o.noWeight += u; return; }
    o.kg += it.kg * u;
    if (bonusIsPack_(it, cfg)) o.packs += u; else o.small += u;
  });
  o.kg = Math.round(o.kg * 1000) / 1000;
  o.bonus = Math.round((o.kg * o.perKg + o.packs * o.perPack) * 100) / 100;
  return o;
}
/** After a receive: one UnloadBonus row (once per requestId), + this month's total so far. Never fails the receive. */
function bonusRecord_(poName, supplier, b, key) {
  const month = taskToday_().slice(0, 7);
  return withTaskLock_(function () {
    const rows = tRows_('UnloadBonus');
    if (!(key && rows.some(function (x) { return x.Key === key; }))) {
      const x = { Id: tId_('B'), At: taskNow_(), PO: poName, Supplier: supplier, Pieces: b.pieces, Kg: b.kg, Packs: b.packs, Small: b.small,
        NoWeight: b.noWeight, Bonus: b.bonus, Rates: JSON.stringify({ perKg: b.perKg, perPack: b.perPack }), Key: key || '' };
      tPut_('UnloadBonus', x); rows.push(x);
    }
    return Math.round(rows.filter(function (x) { return String(x.At).slice(0, 7) === month; })
      .reduce(function (t, x) { return t + (Number(x.Bonus) || 0); }, 0) * 100) / 100;
  });
}
function bonusRowOut_(x) {
  return { at: String(x.At), po: String(x.PO || ''), supplier: String(x.Supplier || ''), pieces: Number(x.Pieces) || 0, kg: Number(x.Kg) || 0,
    packs: Number(x.Packs) || 0, small: Number(x.Small) || 0, noWeight: Number(x.NoWeight) || 0, bonus: Number(x.Bonus) || 0 };
}
function bonusAllowed_(who, cfg) { return who.manager || (!!cfg.employeeId && cfg.employeeId === who.id); }
function bonusInit_(who) {
  const cfg = bonusConfig_();
  if (!bonusAllowed_(who, cfg)) return { ok: true, allowed: false };
  const rows = tRows_('UnloadBonus').map(bonusRowOut_).sort(function (a, b) { return b.at.localeCompare(a.at); });
  const months = {};
  rows.forEach(function (x) {
    const m = x.at.slice(0, 7), t = months[m] = months[m] || { month: m, receives: 0, pieces: 0, kg: 0, packs: 0, small: 0, noWeight: 0, bonus: 0 };
    t.receives++; ['pieces', 'kg', 'packs', 'small', 'noWeight', 'bonus'].forEach(function (k) { t[k] += x[k]; });
  });
  const list = Object.keys(months).sort().reverse().slice(0, 12).map(function (m) {
    const t = months[m]; t.kg = Math.round(t.kg * 1000) / 1000; t.bonus = Math.round(t.bonus * 100) / 100; return t;
  });
  const emp = cfg.employeeId ? tRows_('TaskStaff').filter(function (e) { return e.Id === cfg.employeeId; })[0] : null;
  return { ok: true, allowed: true, role: who.manager ? 'manager' : 'employee', config: cfg, worker: emp ? emp.Name : '',
    month: taskToday_().slice(0, 7), today: taskToday_(), months: list, rows: rows.slice(0, 150) };
}
function bonusConfigSave_(r, who) {
  needManager_(who);
  const c = r.config || {}, num = function (v) { const n = Number(String(v == null ? '' : v).replace(',', '.').trim()); return String(v == null ? '' : v).trim() === '' ? NaN : n; };
  const emp = c.employeeId ? tRows_('TaskStaff').filter(function (e) { return e.Id === c.employeeId && e.Active !== false; })[0] : null;
  if (c.employeeId && !emp) throw uerr_('Choose the employee');
  const perKg = num(c.perKg), perPack = num(c.perPack), minPackKg = num(c.minPackKg);
  if (!(perKg >= 0 && perKg <= 100)) throw uerr_('Bonus per kg: a number from 0 to 100');
  if (!(perPack >= 0 && perPack <= 1000)) throw uerr_('Bonus per big package: a number from 0 to 1000');
  if (!(minPackKg > 0 && minPackKg <= 100)) throw uerr_('Big package from (kg): a number above 0');
  const cfg = { employeeId: emp ? emp.Id : '', perKg: perKg, perPack: perPack, minPackKg: minPackKg,
    words: String(c.words == null ? bonusConfig_().words : c.words).slice(0, 600) };
  P.setProperty('BONUS_CONFIG', JSON.stringify(cfg));
  logActivity_('Tasks', 'bonus settings', emp ? emp.Name : '-', 0, { perKg: perKg, perPack: perPack, minPackKg: minPackKg });
  return { ok: true, config: cfg };
}
/* Previous purchase orders (owner, 2026-12-16): every shipment of a PO received between from and to (Cairo days, at
 * most 93 days), worked out from Shopify's accepted quantities with today's rates and weights. Read-only. */
const BONUS_HISTORY_MAX = 120;
function bonusHistory_(r, who) {
  const cfg = bonusConfig_();
  if (!bonusAllowed_(who, cfg)) throw uerr_('Only the manager can do this');
  const from = String(r.from || ''), to = String(r.to || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw uerr_('Choose the dates (from, to)');
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > 93) throw uerr_('At most 3 months at a time');
  const tz = Session.getScriptTimeZone();
  const pos = allPOs_('id name origin { supplierName } transfers(first: 3) { nodes { shipments(first: 5) { nodes { id dateReceived dateCreated totalAcceptedQuantity } } } }', 25, 40);
  const ships = [];
  pos.forEach(function (po) {
    ((po.transfers && po.transfers.nodes) || []).forEach(function (t) {
      ((t.shipments && t.shipments.nodes) || []).forEach(function (sh) {
        const when = sh.dateReceived || sh.dateCreated;
        if (!(sh.totalAcceptedQuantity > 0) || !when) return;
        const at = Utilities.formatDate(new Date(when), tz, 'yyyy-MM-dd HH:mm');
        if (at.slice(0, 10) >= from && at.slice(0, 10) <= to) ships.push({ id: sh.id, at: at, po: po.name, supplier: po.origin && po.origin.supplierName || '' });
      });
    });
  });
  ships.sort(function (a, b) { return b.at.localeCompare(a.at); });
  const more = ships.length > BONUS_HISTORY_MAX, rows = [];
  ships.slice(0, BONUS_HISTORY_MAX).forEach(function (sh) {
    const lines = shopifyAt_(RECEIVE_API, 'query($id: ID!) { inventoryShipment(id: $id) { lineItems(first: 250) { nodes { acceptedQuantity' +
      ' inventoryItem { id measurement { weight { unit value } } ' + BONUS_ITEM_FIELDS + ' } } } } }', { id: sh.id }).inventoryShipment.lineItems.nodes;
    const b = bonusCalc_(lines.filter(function (l) { return l.acceptedQuantity > 0; })
      .map(function (l) { return Object.assign({ units: l.acceptedQuantity }, bonusItemInfo_(l.inventoryItem)); }), cfg);
    rows.push({ at: sh.at, po: sh.po, supplier: sh.supplier, pieces: b.pieces, kg: b.kg, packs: b.packs, small: b.small, noWeight: b.noWeight, bonus: b.bonus });
  });
  const total = { receives: rows.length, pieces: 0, kg: 0, packs: 0, small: 0, noWeight: 0, bonus: 0 };
  rows.forEach(function (x) { ['pieces', 'kg', 'packs', 'small', 'noWeight', 'bonus'].forEach(function (k) { total[k] += x[k]; }); });
  total.kg = Math.round(total.kg * 1000) / 1000; total.bonus = Math.round(total.bonus * 100) / 100;
  return { ok: true, from: from, to: to, rows: rows, total: total, more: more, perKg: Number(cfg.perKg) || 0, perPack: Number(cfg.perPack) || 0 };
}

/* =====================================================================================
 * Expiry report (Today tab): active products whose expiry date (custom.expiry_date) is past
 * or within EXPIRY_DAYS days, soonest first. Shopify cannot filter on the date, so every
 * active product is read (100 per page); the result is cached for an hour.
 * ===================================================================================== */
const EXPIRY_DAYS = 90, EXPIRY_MAX_PAGES = 80, EXPIRY_MAX_ITEMS = 300;
function expiryReport_(r) {
  const cache = CacheService.getScriptCache(), ck = 'expiry_report_v1';
  if (!(r && r.refresh)) {
    const hit = cache.get(ck);
    if (hit) { const o = JSON.parse(hit); o.cached = true; return o; }
  }
  const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const dayNo = function (iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : null; };
  const t0 = dayNo(today);
  const img = 'preview { image { url(transform: { maxWidth: 120, maxHeight: 120 }) } }';
  const k = metaKey_('expProduct'), kb = metaKey_('binProduct'), kv = metaKey_('binVariant');
  const query = 'query($after: String) { products(first: 100, after: $after, query: "status:active") { pageInfo { hasNextPage endCursor } nodes {' +
    ' id title totalInventory pExp: metafield(namespace: "' + k.namespace + '", key: "' + k.key + '") { value }' +
    ' pBin: metafield(namespace: "' + kb.namespace + '", key: "' + kb.key + '") { value }' +
    ' featuredMedia { ' + img + ' }' +
    ' variants(first: 1) { nodes { sku barcode vBin: metafield(namespace: "' + kv.namespace + '", key: "' + kv.key + '") { value } } } } } }';
  const items = [];
  let after = null, pages = 0, scanned = 0, withDate = 0, more = true;
  const started = Date.now();   // Google stops a run after 6 minutes: return what was read after 4
  while (more && pages < EXPIRY_MAX_PAGES && Date.now() - started < 240000) {
    const page = shopifyAt_(RECEIVE_API, query, { after: after }).products;
    pages++;
    page.nodes.forEach(function (p) {
      scanned++;
      const exp = p.pExp && String(p.pExp.value || ''), d = dayNo(exp);
      if (d == null) return;
      withDate++;
      const left = d - t0;
      if (left > EXPIRY_DAYS) return;
      const v = (p.variants && p.variants.nodes[0]) || {};
      items.push({ productId: p.id, title: p.title, expiry: exp.slice(0, 10), daysLeft: left, stock: Number(p.totalInventory) || 0,
        sku: v.sku || '', barcode: v.barcode || '', bin: binValue_(v.vBin) || binValue_(p.pBin),
        binVariant: binValue_(v.vBin), binProduct: binValue_(p.pBin),
        image: (p.featuredMedia && p.featuredMedia.preview && p.featuredMedia.preview.image && p.featuredMedia.preview.image.url) || '' });
    });
    more = page.pageInfo.hasNextPage; after = page.pageInfo.endCursor;
  }
  items.sort(function (a, b) { return a.daysLeft - b.daysLeft || (b.stock - a.stock); });
  const out = { ok: true, today: today, days: EXPIRY_DAYS, generatedAt: new Date().toISOString(), scanned: scanned, withDate: withDate,
    truncated: more || items.length > EXPIRY_MAX_ITEMS, items: items.slice(0, EXPIRY_MAX_ITEMS) };
  try { cache.put(ck, JSON.stringify(out), 3600); } catch (e) { /* too big to cache: fine */ }
  return out;
}

/* =====================================================================================
 * Shipments: photos + Bosta bulky tracker
 * ===================================================================================== */

const SHIP_FNS = { saveShipment: saveShipment, saveReturn: saveReturn, saveOther: saveOther, getShipment: getShipment, checkPin: checkPin,
  getShipmentLog: getShipmentLog, getShipmentThumbs: getShipmentThumbs };
const DEFAULT_URL = 'https://app.bosta.co/api/v2/deliveries/business/{tn}';
const HEAD = {
  Shipments: ['Time', 'Tracking', 'FileId', 'PhotoURL', 'Note', 'ScannedBy', 'Carrier'],
  Tracking: ['Tracking', 'FirstScanned', 'Photos', 'BostaState', 'Size', 'Done', 'Info'],
  Bulky: ['Tracking', 'Order', 'Size', 'ExpectedFeeVAT', 'ShippingFee', 'SizeCost', 'MaterialFee',
    'FinalBostaFees', 'State', 'Items', 'PhotoLinks', 'DetectedAt', 'FinalizedAt', 'Status', 'ShipmentDate']
};

/** Shipments JSON API (body {fn, args}) */
function shipmentsApi_(q) {
  try {
    if (!Object.prototype.hasOwnProperty.call(SHIP_FNS, q.fn) || (q.args != null && !Array.isArray(q.args))) return { error: 'Bad request' };
    return { result: SHIP_FNS[q.fn].apply(null, q.args || []) };
  } catch (err) { if (!err.user) logError_('Shipments', q.fn, err); return { error: err.message }; }   // scanning mistakes: shown, not logged
}

function checkPin(pin) { pin_(pin, ['shipments', 'retships']); return true; }
/** Text typed in the app, written to a sheet: kept as text (a leading = + - @ would otherwise run as a formula). */
function sheetText_(v) { v = String(v == null ? '' : v).slice(0, 500); return v ? "'" + v : ''; }
function sh_(name) {
  const ss = SpreadsheetApp.getActive() || SpreadsheetApp.openById(P.getProperty('SHEET_ID'));
  let s = ss.getSheetByName(name);
  if (!s) { s = ss.insertSheet(name); s.appendRow(HEAD[name]); s.setFrozenRows(1); }
  return s;
}
/** The login of every Shipments function, and the permission it needs. */
function pin_(p, need) {
  const who = sectionWho_('Shipments', 'APP_PIN', p);
  if (!who) throw new Error('Wrong PIN');
  needPerm_(who, need);
}
function folder_() {
  let id = P.getProperty('PHOTO_FOLDER_ID');
  if (!id) { id = DriveApp.createFolder('Shipment Photos').getId(); P.setProperty('PHOTO_FOLDER_ID', id); }
  return DriveApp.getFolderById(id);
}
function carrierCol_() { const s = sh_('Shipments'); if (!s.getRange(1, 7).getValue()) s.getRange(1, 7).setValue('Carrier'); return s; }
function rows_(name) { const v = sh_(name).getDataRange().getValues(); v.shift(); return v; }
function findRow_(name, tn) {
  const v = sh_(name).getRange(1, 1, sh_(name).getLastRow(), 1).getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][0]) === tn) return i + 1;
  return 0;
}

/** photos: array of data URLs (jpeg) */
/* Photos needed to save a new shipment (owner, 2026-12-02), every carrier, outgoing and returns:
 *  - 2: the label (taken when the barcode is read) and the whole shipment from a distance;
 *  - a REJECTED return: 3, the label, the whole shipment from a distance, then its contents (opened).
 * force (more photos of a shipment already saved) may send one. */
const SHIP_MIN_PHOTOS = 2, REJECTED_MIN_PHOTOS = 3;
function needShipPhotos_(photos, force, why) {
  if (!photos || !photos.length) throw uerr_('Add at least one photo');
  if (force) return;
  if (why === 'rejected' && photos.length < REJECTED_MIN_PHOTOS)
    throw uerr_('A rejected return needs 3 photos: the label, the whole shipment from a distance, then its contents');
  if (photos.length < SHIP_MIN_PHOTOS) throw uerr_('Take 2 photos: the label, then the whole shipment from a distance');
}
/** Kind of a return shipment: 'rejected' (refused / sent back) or 'received' (the default, also for older app copies). */
function retKind_(k) { return String(k || '').toLowerCase() === 'rejected' ? 'rejected' : 'received'; }
const RET_LABEL = { received: ' return', rejected: ' rejected return' };   // added to the carrier in the Shipments sheet
function saveShipment(pin, tn, photos, note, force) {
  pin_(pin, 'shipments');
  if (String(tn).replace(/\D/g, '').length < 9) throw uerr_('Need at least 9 digits of the barcode');
  needShipPhotos_(photos, force, 'far');
  // last 10 digits, or the last 9; block misreads: the number must exist in Bosta (or already be ours)
  const b = bostaTn_(tn, { force: force, known: function (x) { return !!findRow_('Tracking', x); } });
  tn = b.tn;
  if (b.found === false) throw uerr_(tn + ' not found in Bosta. Misread, scan again.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const r0 = findRow_('Tracking', tn);
    if (r0 && !force && Number(sh_('Tracking').getRange(r0, 3).getValue()) > 0) {
      const first = rows_('Shipments').find(x => String(x[1]) === tn);
      return { duplicate: true, tn: tn, at: first ? Utilities.formatDate(new Date(first[0]), 'Africa/Cairo', 'dd MMM HH:mm') : '' };
    }
    const user = Session.getActiveUser().getEmail() || 'app', now = new Date(), f = folder_();
    photos.forEach((d, i) => {
      const blob = Utilities.newBlob(Utilities.base64Decode(d.split(',')[1]), 'image/jpeg',
        tn + '_' + Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss') + '_' + (i + 1) + '.jpg');
      const file = f.createFile(blob);
      carrierCol_().appendRow([now, "'" + tn, file.getId(), file.getUrl(), sheetText_(note), user, 'Bosta']);
    });
    const r = findRow_('Tracking', tn), t = sh_('Tracking');
    if (r) t.getRange(r, 3).setValue(Number(t.getRange(r, 3).getValue()) + photos.length);
    else t.appendRow(["'" + tn, now, photos.length, '', '', false]);
    logActivity_('Shipments', 'photo', tn, photos.length);
    return { saved: photos.length, tn: tn };
  } finally { lock.releaseLock(); }
}

/** A shipment coming BACK: photos saved to Shipments with carrier "Bosta return" (received) or "Bosta rejected return"
 *  (kind 'rejected': 2 photos, the shipment and its contents). Does not touch Tracking (that sheet follows outgoing
 *  shipments and their fees). */
function saveReturn(pin, tn, photos, note, force, kind) {
  pin_(pin, 'retships');
  kind = retKind_(kind);
  if (String(tn).replace(/\D/g, '').length < 9) throw uerr_('Need at least 9 digits of the barcode');
  needShipPhotos_(photos, force, kind === 'rejected' ? 'rejected' : 'far');
  const b = bostaTn_(tn, { force: force });     // last 10 digits, or the last 9; block misreads
  tn = b.tn;
  if (b.found === false) throw uerr_(tn + ' not found in Bosta. Misread, scan again.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (!force) {
      const first = rows_('Shipments').find(x => String(x[1]) === tn && /return$/i.test(String(x[6] || '')));
      if (first) return { duplicate: true, tn: tn, at: Utilities.formatDate(new Date(first[0]), 'Africa/Cairo', 'dd MMM HH:mm') };
    }
    const user = Session.getActiveUser().getEmail() || 'app', now = new Date(), f = folder_(), s = carrierCol_();
    photos.forEach((d, i) => {
      const file = f.createFile(Utilities.newBlob(Utilities.base64Decode(d.split(',')[1]), 'image/jpeg',
        'RETURN_' + tn + '_' + Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss') + '_' + (i + 1) + '.jpg'));
      s.appendRow([now, "'" + tn, file.getId(), file.getUrl(), sheetText_(note), user, 'Bosta' + RET_LABEL[kind]]);
    });
    logActivity_('Shipments', 'return photo', tn, photos.length, { kind: kind });
    return { saved: photos.length, tn: tn, kind: kind };
  } finally { lock.releaseLock(); }
}

/** Other carriers / no tracking: saved to Shipments only (never to Tracking, so Bosta sync ignores it). */
function saveOther(pin, carrier, ref, photos, note, isReturn, kind, force) {
  pin_(pin, isReturn ? 'retships' : 'shipments'); carrier = String(carrier || '').trim() || 'Other';
  kind = retKind_(kind);
  if (isReturn) carrier += RET_LABEL[kind];
  needShipPhotos_(photos, force, isReturn && kind === 'rejected' ? 'rejected' : 'far');
  const now = new Date();
  ref = String(ref || '').trim().toUpperCase().replace(/\s+/g, '') ||
    'OTH-' + Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const user = Session.getActiveUser().getEmail() || 'app', f = folder_(), s = carrierCol_();
    photos.forEach((d, i) => {
      const file = f.createFile(Utilities.newBlob(Utilities.base64Decode(d.split(',')[1]), 'image/jpeg',
        ref.replace(/[^\w-]/g, '_') + '_' + Utilities.formatDate(now, 'Africa/Cairo', 'yyyyMMdd-HHmmss') + '_' + (i + 1) + '.jpg'));
      s.appendRow([now, sheetText_(ref), file.getId(), file.getUrl(), sheetText_(note), user, sheetText_(carrier)]);
    });
    logActivity_('Shipments', isReturn ? 'return photo' : 'photo', ref, photos.length, { carrier: carrier });
    return { saved: photos.length, ref: ref, kind: isReturn ? kind : '' };
  } finally { lock.releaseLock(); }
}

/** The photo log (Shipments tab: outgoing, Return shipments tab: returns): one entry per tracking number in the period,
 *  newest first: number, carrier, when it was photographed (first and last), how many photos, notes (e.g. "Order #1234")
 *  and who. period: 'today' | 'yesterday' | '7' | '30'. text: part of a number or a note. The photos come with
 *  getShipmentThumbs (small thumbnails), only when an entry is opened. */
function getShipmentLog(pin, period, kind, text) {
  pin_(pin, kind === 'ret' ? 'retships' : 'shipments');
  const tz = 'Africa/Cairo', day = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  const now = new Date(), today = day(now), yest = day(new Date(now.getTime() - 864e5));
  const from = period === 'yesterday' ? yest : period === '30' ? day(new Date(now.getTime() - 29 * 864e5)) : period === '7' ? day(new Date(now.getTime() - 6 * 864e5)) : today;
  const to = period === 'yesterday' ? yest : today;
  const q = String(text || '').trim().toUpperCase().replace(/\s+/g, ''), wantRet = kind === 'ret';
  const groups = {}, order = [];
  rows_('Shipments').forEach(function (r) {
    if (!r[0] || !r[1]) return;
    const t = new Date(r[0]), d = day(t);
    if (d < from || d > to) return;
    const carrier = String(r[6] || 'Bosta'), isRet = /return$/i.test(carrier);
    if (isRet !== wantRet) return;
    const tn = String(r[1]).replace(/^'/, ''), note = String(r[4] || '');
    if (q && tn.toUpperCase().indexOf(q) === -1 && note.toUpperCase().replace(/\s+/g, '').indexOf(q) === -1) return;
    const k = tn + '|' + carrier;
    let g = groups[k];
    if (!g) { g = groups[k] = { tn: tn, carrier: carrier.replace(/\s*(rejected\s+)?return$/i, '') || 'Bosta', rejected: /rejected\s+return$/i.test(carrier),
      first: t, last: t, count: 0, notes: [], by: [], files: [] }; order.push(k); }
    g.count++; if (t < g.first) g.first = t; if (t > g.last) g.last = t;
    if (note && g.notes.indexOf(note) === -1) g.notes.push(note);
    const who = String(r[5] || ''); if (who && who !== 'app' && g.by.indexOf(who) === -1) g.by.push(who);
    if (r[2]) g.files.push(String(r[2]));
  });
  const list = order.map(function (k) { return groups[k]; }).sort(function (a, b) { return b.last - a.last; });
  const fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd HH:mm'); };
  return { from: from, to: to, total: list.length, photos: list.reduce(function (t, g) { return t + g.count; }, 0),
    items: list.slice(0, 300).map(function (g) {
      return { tn: g.tn, carrier: g.carrier, rejected: g.rejected, first: fmt(g.first), last: fmt(g.last), count: g.count, notes: g.notes.slice(0, 3), by: g.by.slice(0, 2), files: g.files.slice(-12) };
    }) };
}
/** Small thumbnails of up to 12 photos of the log (Drive files are private), with their Drive links. */
function getShipmentThumbs(pin, ids) {
  pin_(pin, ['shipments', 'retships']);
  // only shipment photos (their ids are in the Shipments sheet): any other Drive file of the owner is refused
  const known = {};
  rows_('Shipments').forEach(function (r) { known[String(r[2])] = 1; });
  return (Array.isArray(ids) ? ids : []).slice(0, 12).map(function (id) {
    return known[String(id)] ? shipThumb_(id) : { id: id, missing: true };
  });
}
function shipThumb_(id) {                                // only for ids read from the Shipments sheet
  try {
    const f = DriveApp.getFileById(String(id));
    let b = null; try { b = f.getThumbnail(); } catch (e) {}
    if (!b) b = f.getBlob();
    return { id: id, url: f.getUrl(), thumb: 'data:' + (b.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(b.getBytes()) };
  } catch (e) { return { id: id, missing: true }; }
}

/** q = Bosta tracking (last 10 digits used) or any other-carrier reference / OTH- code. */
function getShipment(pin, q) {
  pin_(pin, ['shipments', 'retships']); q = String(q).trim().toUpperCase().replace(/\s+/g, '');
  const d = q.replace(/\D/g, ''), t10 = d.length >= 10 ? d.slice(-10) : '', t9 = d.length >= 9 ? d.slice(-9) : '';
  // a Bosta number is the last 10 digits of the barcode, or sometimes the last 9
  const rows = rows_('Shipments').filter(r => { const s = String(r[1]).toUpperCase(); return s === q || (t10 && s === t10) || (t9 && s === t9); });
  const isRet = r => /return$/i.test(String(r[6] || ''));
  const photos = rows.slice(-8).map(r => ({
    time: Utilities.formatDate(new Date(r[0]), 'Africa/Cairo', 'dd MMM HH:mm'), note: r[4], url: r[3], ret: isRet(r), rejected: /rejected\s+return$/i.test(String(r[6] || '')),
    img: (function () { try { return 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(r[2]).getBlob().getBytes()); } catch (e) { return ''; } })()
  })).filter(function (p) { return p.img; });
  const out = rows.filter(r => !isRet(r)), retRows = rows.filter(isRet);
  const carrier = out.length ? String(out[out.length - 1][6] || 'Bosta')
    : retRows.length ? String(retRows[retRows.length - 1][6]).replace(/\s*(rejected\s+)?return$/i, '') || 'Bosta' : (t10 || t9 ? 'Bosta' : '');
  const t = t10 && carrier === 'Bosta' ? rows_('Tracking').find(r => String(r[0]) === t10) : null;
  const b = t ? rows_('Bulky').find(r => String(r[0]) === t10) : null;
  return { tn: t ? t10 : q, carrier, photos, returned: retRows.length > 0, state: t ? t[3] : '', size: t ? t[4] : '',
    bulky: b ? { size: b[2], expected: b[3], final: b[7], status: b[13], items: b[9] } : null };
}

/* ---------- Bosta sync (hourly) ---------- */
function installTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'syncBosta').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncBosta').timeBased().everyHours(1).create();
}
function bosta_(tn) {
  const url = (P.getProperty('BOSTA_DELIVERY_URL') || DEFAULT_URL).replace('{tn}', tn), h = {};
  h[P.getProperty('BOSTA_AUTH_HEADER_NAME') || 'Authorization'] = P.getProperty('BOSTA_API_KEY');
  const res = UrlFetchApp.fetch(url, { headers: h, muteHttpExceptions: true }), code = res.getResponseCode();
  if (code === 401 || code === 403) { bostaKeyBad_(code); const e = new Error('Bosta ' + code + ' for ' + tn + ': the Bosta API key was refused'); e.keyBad = true; throw e; }
  if (code !== 200) throw new Error('Bosta ' + code + ' for ' + tn);
  bostaKeyOk_();
  return JSON.parse(res.getContentText()).data;
}
/* Bosta refused BOSTA_API_KEY (401 / 403 on a shipment lookup, the documented endpoint): kept in BOSTA_KEY_BAD
 * ({since, last, code, told}), the group is told once a day, the Dashboard shows a red bar, and the hourly check
 * stops at the first refusal instead of trying every shipment. The first accepted lookup clears it (group told). */
function bostaKeyState_() { try { return JSON.parse(P.getProperty('BOSTA_KEY_BAD') || 'null'); } catch (e) { return null; } }
function bostaKeyBad_(code) {
  const now = new Date(), day = Utilities.formatDate(now, 'Africa/Cairo', 'yyyy-MM-dd'), st = bostaKeyState_() || { since: now.toISOString() };
  st.last = now.toISOString(); st.code = code;
  const tell = st.told !== day;
  st.told = day;
  try { P.setProperty('BOSTA_KEY_BAD', JSON.stringify(st)); } catch (e) {}
  if (tell) tgNotify_('errors', '🔑 رفضت بوسطة مفتاح الربط (BOSTA_API_KEY)، فتوقف فحص الشحنات كبيرة الحجم واستيراد الرسوم والتحقق من البوالص.\n' +
    'الحل: أنشئ مفتاحًا جديدًا من لوحة بوسطة (الإعدادات ← API) وضعه في BOSTA_API_KEY في إعدادات مشروع Apps Script.');
}
function bostaKeyOk_() {
  if (!P.getProperty('BOSTA_KEY_BAD')) return;
  P.deleteProperty('BOSTA_KEY_BAD');   // never '': the Project Settings page cannot save an empty value
  tgNotify_('errors', '✅ عاد مفتاح بوسطة إلى العمل، واستُؤنف فحص الشحنات.');
}
/* A Bosta tracking number is the LAST 10 digits of the label's barcode, but sometimes only the last 9 (owner,
 * 2026-11-29). bostaTn_ tries the last 10 digits, then the last 9: a number we already have (known(tn), e.g. in
 * Tracking) wins, else the one Bosta knows. Returns { tn, found }: found false = Bosta knows neither (tn = the
 * 10-digit try); found null = not checked (no BOSTA_API_KEY, force, or Bosta could not be reached). */
function bostaTnCands_(raw) {
  const d = String(raw || '').replace(/\D/g, ''), c = [];
  if (d.length >= 10) c.push(d.slice(-10));
  if (d.length >= 9) c.push(d.slice(-9));
  return c;
}
function bostaTn_(raw, opts) {
  opts = opts || {};
  const c = bostaTnCands_(raw);
  if (!c.length) return { tn: '', found: false };
  for (let i = 0; i < c.length; i++) if (opts.known && opts.known(c[i])) return { tn: c[i], found: true, known: true };
  if (opts.force || !P.getProperty('BOSTA_API_KEY')) return { tn: c[0], found: null };
  for (let i = 0; i < c.length; i++) {
    try { return { tn: c[i], found: true, data: bosta_(c[i]) }; }
    catch (e) { if (!/Bosta (400|404)/.test(e.message)) return { tn: c[0], found: null, error: e.message }; }   // Bosta down: keep the 10 digits
  }
  return { tn: c[0], found: false };
}
/** Walk the delivery log oldest->newest; the last pricing values win. */
function pricing_(d) {
  const o = { size: '', ship: '', sizeCost: '', material: '', vat: '' };
  (d.log || []).forEach(e => {
    const a = e.actionsList || {};
    if (a.pricingPackageSize && a.pricingPackageSize.after) o.size = a.pricingPackageSize.after.name;
    if (a.pricing_size_name) o.size = a.pricing_size_name.after;
    const p = a.pricing && a.pricing.after;
    if (p) { o.ship = p.shippingFee; o.sizeCost = p.size && p.size.cost; o.vat = p.priceAfterVat;
      o.material = p.bostaMaterialFee ? p.bostaMaterialFee.amount : ''; }
    if (a.pricing_shippingFee) o.ship = a.pricing_shippingFee.after;
    if (a.pricing_size_cost) o.sizeCost = a.pricing_size_cost.after;
    if (a.pricing_priceAfterVat) o.vat = a.pricing_priceAfterVat.after;
    if (a.pricing_bostaMaterialFee) o.material = a.pricing_bostaMaterialFee.after.amount;
  });
  const cc = d.wallet && d.wallet.cashCycle;
  if (cc && cc.size) o.size = cc.size;           // final word after delivery
  o.final = cc ? Number(cc.bosta_fees) : '';
  return o;
}
/** Item list for the Bulky sheet: from Shopify (same Shopify login as Orders), else from Bosta's package details. */
function items_(d) {
  const store = P.getProperty('SHOPIFY_STORE') ? storeHost_() : '';
  if (store && d.shopifyOrderId) try {
    const r = UrlFetchApp.fetch('https://' + store + '/admin/api/' + SHOPIFY_API + '/orders/' + d.shopifyOrderId + '.json?fields=name,line_items',
      { headers: { 'X-Shopify-Access-Token': getToken_() }, muteHttpExceptions: true });
    const o = JSON.parse(r.getContentText()).order;
    return o.line_items.map(l => (l.sku || '-') + ' | ' + l.title + ' x' + l.quantity).join('\n');
  } catch (e) { /* fall back below */ }
  const pd = d.specs && d.specs.packageDetails;
  return pd ? pd.description + ' (items: ' + pd.itemsCount + ')' : '';
}
/** Pull tracking numbers of ALL shipments from the same Bosta fees feed your fees script uses
 *  (BOSTA_FEES_URL, e.g. .../wallet/transactions?page=1&pageSize=50) and add unseen ones to Tracking with
 *  0 photos. Reads up to BOSTA_FEES_PAGES pages (default 5): page 1 alone holds only the newest 50 entries,
 *  and payouts and other entries without a shipment take room there too. */
function importFromFees(pagesWanted) {
  const url = P.getProperty('BOSTA_FEES_URL'); if (!url) return { pages: 0, found: 0, added: 0, skipped: 'no BOSTA_FEES_URL' };
  const h = {}; h[P.getProperty('BOSTA_AUTH_HEADER_NAME') || 'Authorization'] = P.getProperty('BOSTA_API_KEY');
  const maxPages = /[?&]page=\d+/.test(url) ? Math.max(1, Number(pagesWanted) || Number(P.getProperty('BOSTA_FEES_PAGES')) || 5) : 1;
  const found = {};
  let pages = 0;
  for (let n = 1; n <= maxPages; n++) {
    const res = UrlFetchApp.fetch(maxPages > 1 ? url.replace(/([?&]page=)\d+/, '$1' + n) : url, { headers: h, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { if (n === 1) throw new Error('Fees feed ' + res.getResponseCode()); break; }
    pages++;
    const before = Object.keys(found).length;
    let entries = 0;
    (function walk(o) {
      if (Array.isArray(o)) { entries += o.length; return o.forEach(walk); }
      if (o && typeof o === 'object') Object.keys(o).forEach(k => {
        if (/tracking/i.test(k) && /^\d{6,}$/.test(String(o[k]))) found[String(o[k]).slice(-10)] = 1; else walk(o[k]);
      });
    })(JSON.parse(res.getContentText()));
    if (!entries || Object.keys(found).length === before && n > 1) break;   // an empty page: the end
  }
  const added = addTracking_(Object.keys(found));
  return { pages: pages, found: Object.keys(found).length, added: added };
}
/** Adds tracking numbers that are not in Tracking yet (0 photos, not done). Returns how many were added. */
function addTracking_(list) {
  const T = sh_('Tracking'), have = {};
  T.getDataRange().getValues().forEach(r => have[String(r[0])] = 1);
  const seen = {}, add = list.filter(tn => tn && !have[tn] && !seen[tn] && (seen[tn] = 1)).map(tn => ["'" + tn, new Date(), 0, '', '', false]);
  if (add.length) T.getRange(T.getLastRow() + 1, 1, add.length, 6).setValues(add);
  return add.length;
}
/** Second source: Bosta tracking numbers written on Shopify fulfillments (e.g. by Bosta's Shopify app) in the
 *  last `days` days (7 by default; up to 10 pages of 100 orders). A number from another carrier is harmless: Bosta
 *  answers 404 and the row is marked NOT IN BOSTA. */
function importFromShopify_(days) {
  if (!P.getProperty('SHOPIFY_STORE')) return { found: 0, added: 0, skipped: 'no SHOPIFY_STORE' };
  const since = Utilities.formatDate(new Date(Date.now() - (Number(days) || 7) * 864e5), 'UTC', "yyyy-MM-dd'T'HH:mm:ss'Z'");
  const found = [];
  let after = null, pages = 0;
  do {
    const d = shopify_('query($q: String!, $after: String) { orders(first: 100, after: $after, query: $q, sortKey: UPDATED_AT, reverse: true) { ' +
      'pageInfo { hasNextPage endCursor } nodes { name fulfillments(first: 5) { trackingInfo(first: 3) { number company url } } } } }',
      { q: "updated_at:>='" + since + "' fulfillment_status:shipped", after: after }).orders;
    d.nodes.forEach(o => (o.fulfillments || []).forEach(f => (f.trackingInfo || []).forEach(t => {
      const num = String(t.number || '').replace(/\D/g, ''), isBosta = /bosta/i.test((t.company || '') + ' ' + (t.url || ''));
      if (num.length >= 8 && (isBosta || (!t.company && num.length <= 10))) found.push(num.slice(-10));
    })));
    after = d.pageInfo && d.pageInfo.hasNextPage ? d.pageInfo.endCursor : null;
  } while (after && ++pages < 10);
  return { found: found.length, added: addTracking_(found) };
}
function syncBosta(only, opts) {
  const fromTrigger = isTrigger_(only);           // a time trigger passes an event object here
  if (typeof only !== 'string') only = '';
  opts = opts && typeof opts === 'object' && !opts.triggerUid ? opts : {};
  if (fromTrigger && saveOn_()) {
    const h = cairoHour_();
    if (quietHour_(h)) return { skipped: 'night' };
    opts = Object.assign({ feePages: 2, days: 2, lazy: h % 3 !== 0 }, opts);
  }
  if (!only) { try { ensureExpiryTrigger_(); } catch (e) { console.error('expiry trigger', e.message); } }   // weekly expiry alert, no setup step
  // finished pick lists close by themselves (all their orders fulfilled or cancelled); not part of the Bosta check
  if (!only && !opts.skipImport) { try { plAutoFinish_(); } catch (e) { logError_('Pick list', 'auto finish', e); } }
  // once a day, at 21:00, to save requests (owner, 2027-01-02)
  if (fromTrigger && cairoHour_() === 21) { try { markPaidSweep_(); } catch (e) { logError_('Orders', 'mark paid', e); } }
  // the hourly run: not while the 14-day job (or another run) is checking; the job holds the flag itself
  const own = !only && !opts.skipImport;
  if (own && !bostaBusy_(true)) return { skipped: 'busy' };
  try { return syncBostaRun_(only, opts); } finally { if (own) bostaBusy_(false); }
}
function syncBostaRun_(only, opts) {
  if (!only) watchSecrets_();
  let feeErr = null;
  const st = { at: new Date().toISOString(), fees: null, shopify: null, checked: 0, bulkyNew: 0, bulkyUpdated: 0, failed: 0, firstError: '' };
  if (!only && !opts.skipImport) {
    try { st.fees = importFromFees(opts.feePages); } catch (e) { st.fees = { error: e.message }; feeErr = e; }   // logged after the check (below)
    try { st.shopify = importFromShopify_(opts.days); } catch (e) { st.shopify = { error: e.message }; logError_('Shipments', 'Bosta numbers from Shopify', e); }
  }
  const t0 = Date.now(), limit = opts.limitMs || 300000, flag = new RegExp(P.getProperty('FLAG_REGEX') || 'bulky', 'i');
  const T = sh_('Tracking'), data = T.getDataRange().getValues();
  if (!T.getRange(1, 7).getValue()) T.getRange(1, 7).setValue('Info');   // a sheet made before 2026-12-28
  // newest first, so new shipments are checked even when an old backlog does not fit in one run
  let lastI = 0;
  const from = opts.from ? Math.min(data.length - 1, Number(opts.from)) : data.length - 1;   // a later round goes on where the last stopped
  for (let i = from; i >= 1; i--) {
    if (Date.now() - t0 >= limit) { lastI = i; break; }
    if (data[i][5] === true && !only) continue;
    if (opts.lazy && !only && String(data[i][3] || '') !== '') continue;   // already answered by Bosta: asked again every 3rd hour
    const tn = String(data[i][0]);
    if (only && tn !== only) continue;
    try {
      st.checked++;
      const d = bosta_(tn), p = pricing_(d), old = (Date.now() - new Date(data[i][1])) > 60 * 864e5;
      followSave_(T, i + 1, data[i], d, p, old);
      if (!flag.test(p.size || '')) continue;
      const B = sh_('Bulky'), r = findRow_('Bulky', tn), now = new Date();
      if (!B.getRange(1, 15).getValue()) B.getRange(1, 15).setValue('ShipmentDate');
      const links = rows_('Shipments').filter(x => String(x[1]) === tn).map(x => x[3]).join('\n');
      const row = [ "'" + tn, d.businessReference, p.size, p.vat, p.ship, p.sizeCost, p.material, p.final,
        d.state && d.state.value, items_(d), links, now, p.final !== '' ? now : '', p.final !== '' ? 'Charged' : 'Flagged', bostaDate_(d) ];
      if (r) { const cur = B.getRange(r, 1, 1, 15).getValues()[0]; row[11] = cur[11]; if (!row[12]) row[12] = cur[12]; if (!row[14]) row[14] = cur[14];
        B.getRange(r, 1, 1, 15).setValues([row]); st.bulkyUpdated++; }
      else { B.appendRow(row); st.bulkyNew++; logActivity_('Shipments', 'bulky', tn, 1, { size: p.size, order: d.businessReference });
        tgNotify_('bulky', '📦 شحنة كبيرة الحجم (Bulky)\nالبوليصة: ' + tn + '\nالطلب: ' + (d.businessReference || '-') + '\nالمقاس: ' + p.size +
          '\nالرسوم: ' + (p.final !== '' ? p.final + ' جنيه (خُصمت)' : (p.vat || '?') + ' جنيه (متوقعة)')); }
    } catch (e) {
      console.error(tn, e.message);
      if (e.keyBad) { st.keyBad = true; lastI = i; break; }   // the key is refused: every other shipment would fail too
      if (/Bosta (400|404)/.test(e.message))             // not a Bosta shipment (misread): mark & stop retrying
        T.getRange(i + 1, 4, 1, 3).setValues([['NOT IN BOSTA', '', true]]);
      else { st.failed++; if (!st.firstError) st.firstError = tn + ': ' + e.message; }
    }
  }
  st.more = false; st.stoppedAt = lastI;
  for (let k = data.length - 1; k >= 1; k--) if (data[k][5] !== true && k <= lastI) { st.more = true; break; }   // time ran out first
  // e.g. an expired Bosta key fails every shipment: one line in Errors per run, not one per shipment
  if (st.failed) logError_('Shipments', 'Bosta sync', new Error(st.failed + ' shipment(s) failed. First: ' + st.firstError));
  if (st.keyBad) st.more = false;          // nothing more can be checked until the key is fixed
  // a fee feed refused because the whole key is refused is not a second problem: the key notice covers it
  if (feeErr && !(st.keyBad || (bostaKeyState_() && /40[13]/.test(feeErr.message)))) logError_('Shipments', 'Bosta fees import', feeErr);
  if (!only && !opts.skipImport) try { P.setProperty('BOSTA_LAST_SYNC', JSON.stringify(st)); } catch (e) {}
  return st;
}
/* ---------- Shipment tracking (owner, 2026-12-28): customer service follows every shipment until it is delivered ----------
 * Every carrier except Amazon and Noon. Bosta: the status comes from the hourly check above, which already reads each
 * shipment, so the screen adds no Bosta request (only "Check with Bosta now", one shipment). What the screen needs is kept
 * in the Info column of Tracking (JSON): c state code, t type, at when the change was seen, ord, name, tel, city, cod, n
 * attempts, wc / why the reason of a failed attempt. Other carriers: listed from the Shipments sheet as handed over, then
 * the status customer service records by hand (sheet ShipmentMarks, one row per shipment; owner, 2026-12-28 for Aramex). */
TASK_SHEETS.ShipmentMarks = ['Id', 'Status', 'Why', 'At', 'By'];
const FOLLOW_MARKS = ['way', 'out', 'bad', 'done', 'back'], FOLLOW_MARK_MAX = 50;
/** Aramex's own page for one shipment; '' when it was saved without a number (an automatic OTH- code). */
function followUrl_(carrier, tn) {
  return /aramex|أرامكس|ارامكس/i.test(carrier) && !/^OTH-/.test(tn) ? 'https://www.aramex.com/us/en/track/results?mode=0&ShipmentNumber=' + encodeURIComponent(tn) : '';
}
const FOLLOW_OPEN_DAYS = 60, FOLLOW_DONE_DAYS = 30;
/* Bosta's state codes (docs.bosta.co, "Get Shipment Status via Webhook"); the text is used when there is no code. */
const FOLLOW_CODES = { 10: 'wait', 11: 'wait', 20: 'wait', 21: 'way', 22: 'way', 23: 'way', 24: 'way', 25: 'way', 30: 'way', 40: 'way', 41: 'out',
  45: 'done', 46: 'back', 47: 'bad', 48: 'stop', 49: 'stop', 60: 'back', 100: 'bad', 101: 'bad', 102: 'bad', 103: 'bad', 104: 'stop', 105: 'bad' };
const FOLLOW_FINAL = { done: 1, back: 1, stop: 1 };
/** wait (not picked up yet) | way | out (for delivery) | bad (needs attention) | done | back (returned) | stop (cancelled);
 *  '' = not read yet. A shipment going back to the store is on its way, not out for delivery to a customer. */
function followGroup_(code, text, type) {
  text = String(text || '');
  const g = FOLLOW_CODES[code] || (!text ? '' : /returned to/i.test(text) ? 'back' : /^deliver(ed|y confirmed)/i.test(text) ? 'done'
    : /cancel|terminat|archiv/i.test(text) ? 'stop' : /exception|lost|damag|investigat|hold|action/i.test(text) ? 'bad'
    : /out for delivery|delivering|arrived at customer/i.test(text) ? 'out' : /requested|waiting|route assigned/i.test(text) ? 'wait' : 'way');
  return g === 'out' && /rto|return.*pickup|crp/i.test(String(type || '')) ? 'way' : g;
}
function followInfo_(v) { try { return JSON.parse(String(v || '').replace(/^'/, '')) || {}; } catch (e) { return {}; } }
/** What Bosta's answer says, in the Info form. was: the row's old values, to know when the status changed. */
function followRead_(d, was) {
  const st = d.state || {}, old = followInfo_(was[6]), r = d.receiver || {}, a = d.dropOffAddress || {}, o = {};
  const txt = function (v, n) { return v == null || typeof v === 'object' ? '' : String(v).trim().slice(0, n); };
  const put = function (k, v) { if (v !== '' && v != null) o[k] = v; };
  put('c', Number(st.code) || '');
  put('t', txt(d.type && typeof d.type === 'object' ? d.type.value : d.type, 40));
  const before = String(was[3] || ''), same = before === String(st.value || '') && (!old.c || !o.c || old.c === o.c);
  put('at', same ? old.at : new Date().toISOString());         // unknown for a status first seen before this column existed
  const ref = String(d.businessReference || ''), num = (ref.match(/#?\s*(\d+)\s*$/) || [])[1];
  put('ord', num ? '#' + num : txt(ref, 40));
  put('name', txt(r.fullName, 80) || txt([txt(r.firstName, 40), txt(r.lastName, 40)].join(' '), 80));
  put('tel', txt(r.phone, 20).replace(/[^\d+]/g, ''));
  put('city', txt(a.city && typeof a.city === 'object' ? a.city.name : a.city, 40));
  if (Number(d.cod) > 0) o.cod = Number(d.cod);
  put('n', Number(d.numberOfAttempts) || Number(d.attemptsCount) || '');
  // the reason of the last failed attempt: on the state, on the shipment, or the last one of its history
  const ex = [].concat(st.exception || []).pop() || {};
  const h = (Array.isArray(d.history) ? d.history : []).filter(function (x) { return x && (x.exceptionCode || x.exceptionReason); }).pop() || {};
  put('wc', Number(ex.code || d.exceptionCode || h.exceptionCode) || '');
  put('why', txt(ex.reason || d.exceptionReason || h.exceptionReason, 160));
  return o;
}
/** Saves one Bosta answer on its Tracking row. Done (not asked again) = charged and at its end, or older than 60 days. */
function followSave_(T, row, was, d, p, old) {
  const state = (d.state && d.state.value) || '', info = followRead_(d, was), g = followGroup_(info.c, state, info.t);
  const vals = [state, p.size, (p.final !== '' && (!g || !!FOLLOW_FINAL[g])) || old, JSON.stringify(info)];
  T.getRange(row, 4, 1, 4).setValues([vals]);
  return [was[0], was[1], was[2]].concat(vals);
}
function followIso_(v) { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString() : ''; }
/** One Tracking row as the app shows it. */
function followOut_(r, note) {
  const i = followInfo_(r[6]), tn = String(r[0]).replace(/^'/, '');
  return { tn: tn, carrier: 'Bosta', group: followGroup_(i.c, r[3], i.t) || 'new', code: i.c || 0, state: String(r[3] || ''), type: i.t || '',
    order: i.ord || note || '', name: i.name || '', phone: i.tel || '', city: i.city || '', cod: i.cod || 0, tries: i.n || 0,
    whyCode: i.wc || 0, why: i.why || '', sent: followIso_(r[1]), at: i.at || '', url: bostaTrackingUrl_(tn) || '' };
}
function followNote_(v) { return (String(v || '').match(/#[\w-]*\d/) || [''])[0]; }
function followAge_(v) { return (Date.now() - new Date(v).getTime()) / 864e5; }
/** The Shipments sheet: { notes: order by Bosta number, others: shipments of the other carriers with their recorded status }. */
function followOthers_() {
  const age = followAge_, notes = {}, others = {}, marks = {};
  tRows_('ShipmentMarks').forEach(function (m) { marks[m.Id] = m; });
  rows_('Shipments').forEach(function (r) {
    const tn = String(r[1] || '').replace(/^'/, ''), carrier = String(r[6] || 'Bosta').replace(/^'/, '').trim();
    if (!tn || !r[0] || /return$/i.test(carrier) || /amazon|noon|أمازون|امازون|نون/i.test(carrier) || age(r[0]) > FOLLOW_OPEN_DAYS) return;
    const note = followNote_(r[4]);
    if (/^bosta$/i.test(carrier)) { if (note) notes[tn] = note; return; }
    const k = carrier.toLowerCase() + '|' + tn, o = others[k], m = marks[k];
    // never recorded: only the recent ones; delivered / returned: 30 days after it was recorded
    if (m ? FOLLOW_FINAL[m.Status] && age(m.At) > FOLLOW_DONE_DAYS : age(r[0]) > FOLLOW_DONE_DAYS) return;
    if (o) { if (note) o.order = note; return; }
    others[k] = { tn: tn, carrier: carrier, group: m ? m.Status : 'sent', code: 0, state: '', type: '', order: note, name: '', phone: '', city: '', cod: 0, tries: 0,
      whyCode: 0, why: m ? m.Why : '', sent: followIso_(r[0]), at: m ? followIso_(m.At) : '', by: m ? m.By : '', url: followUrl_(carrier, tn) };
  });
  return { notes: notes, others: others };
}
function followList_() {
  const o = followOthers_(), notes = o.notes, others = o.others, age = followAge_;
  const list = rows_('Tracking').filter(function (r) { return r[0] && String(r[3]) !== 'NOT IN BOSTA' && age(r[1]) <= FOLLOW_OPEN_DAYS; })
    .map(function (r) { return followOut_(r, notes[String(r[0]).replace(/^'/, '')]); })
    .filter(function (x) { return !FOLLOW_FINAL[x.group] || age(x.at || x.sent) <= FOLLOW_DONE_DAYS; });
  let last = null; try { last = JSON.parse(P.getProperty('BOSTA_LAST_SYNC') || 'null'); } catch (e) {}
  return { ok: true, items: list.concat(Object.keys(others).map(function (k) { return others[k]; })), checkedAt: (last && last.at) || '',
    keyBad: !!bostaKeyState_() };
}
/** The status of a shipment that is not Bosta's, recorded by hand. Any of them can be recorded again (a mistake). */
function followMark_(r, who) {
  if (FOLLOW_MARKS.indexOf(r.status) === -1) throw uerr_('Choose the status');
  // one shipment (carrier, tn), or several at once with the same status (list; owner, 2026-12-28)
  const many = Array.isArray(r.list), asked = many ? r.list : [r];
  if (!asked.length) throw uerr_('Choose the shipments first');
  if (asked.length > FOLLOW_MARK_MAX) throw uerr_('At most 50 shipments at a time');
  return withTaskLock_(function () {
    const all = followOthers_().others, rows = {}, why = r.status === 'bad' ? String(r.why || '').trim().slice(0, 160) : '';
    tRows_('ShipmentMarks').forEach(function (y) { rows[y.Id] = y; });
    const seen = {}, found = [];
    let missing = 0;
    asked.forEach(function (y) {
      const k = String(y && y.carrier || '').trim().toLowerCase() + '|' + String(y && y.tn || '');
      if (seen[k]) return; seen[k] = 1;
      if (Object.prototype.hasOwnProperty.call(all, k)) found.push(k); else missing++;
    });
    if (!found.length || (missing && !many)) throw uerr_('This shipment is not in the list any more. Refresh the page.');
    const items = found.map(function (k) {
      const x = all[k], m = Object.prototype.hasOwnProperty.call(rows, k) ? rows[k] : { Id: k };
      if (m.Status !== r.status) m.At = new Date();              // the same status with another reason keeps its date
      m.Status = r.status; m.Why = why; m.By = who.name;
      tPut_('ShipmentMarks', m);
      return Object.assign({}, x, { group: m.Status, why: why, at: followIso_(m.At), by: m.By });
    });
    // one line in the log, however many there are (a line each would keep the others waiting)
    logActivity_('Customers', 'shipment status', items.map(function (x) { return x.tn; }).join(', '), items.length, { carrier: items[0].carrier, status: r.status, by: who.name });
    return many ? { ok: true, items: items, missing: missing } : { ok: true, item: items[0] };
  });
}
/* ---------- One order search on the home screen (owner, 2026-12-28) ----------
 * reqOrderCard: the order in Shopify + its shipments, their photos and its customer service requests, in one answer.
 * Customer service permission (it shows the customer). Bosta is not asked: the statuses are the ones of Shipment tracking. */
function orderKey_(v) { return String(v || '').toUpperCase().replace(/[^0-9A-Z-]/g, ''); }
function orderCard_(r) {
  const info = reqOrder_(r.order), key = orderKey_(info.name), nums = {}, ships = {}, tns = {}, photos = {};
  let partial = !!info.unchecked;
  if (!info.unchecked) try {                              // numbers saved on the order in Shopify, also without a photo note
    (orderFulfillments_(info.name).order.fulfillments || []).forEach(function (f) { if (f.status !== 'CANCELLED') (f.trackingInfo || []).forEach(function (t) { if (t.number) nums[String(t.number)] = 1; }); });
  } catch (e) { partial = true; }
  const o = followOthers_();
  rows_('Tracking').forEach(function (t) {
    const tn = String(t[0] || '').replace(/^'/, ''); if (!tn || String(t[3]) === 'NOT IN BOSTA') return;
    const x = followOut_(t, o.notes[tn]);
    if (nums[tn] || orderKey_(x.order) === key) { ships['bosta|' + tn] = x; tns['bosta|' + tn] = 1; }
  });
  Object.keys(o.others).forEach(function (k) { const x = o.others[k]; if (nums[x.tn] || orderKey_(x.order) === key) { ships[k] = x; tns[k] = 1; } });
  rows_('Shipments').forEach(function (s) {
    const tn = String(s[1] || '').replace(/^'/, ''), carrier = String(s[6] || 'Bosta').replace(/^'/, '').trim(), k = carrier.toLowerCase() + '|' + tn;
    if (!tn || !s[0] || !s[2] || !(tns[k] || nums[tn] || orderKey_(followNote_(s[4])) === key)) return;
    const g = photos[k] || (photos[k] = { tn: tn, carrier: carrier, count: 0, at: followIso_(s[0]) });
    g.count++;
  });
  const list = function (m) { return Object.keys(m).map(function (k) { return m[k]; }); };
  return { ok: true, order: info, partial: partial, shipments: list(ships).slice(0, 10), photos: list(photos).slice(0, 10),
    requests: tRows_('Requests').filter(function (x) { return x.Order && orderKey_(x.Order) === key; }).reverse().slice(0, 20).map(reqOut_) };
}
/** The photos of one shipment of the card, by its number and carrier; never by a file id the app sends. */
function orderPhotosOf_(r) {
  const tn = String(r.tn || ''), carrier = String(r.carrier || '').trim().toLowerCase();
  const ids = !tn ? [] : rows_('Shipments').filter(function (s) {
    return s[2] && String(s[1] || '').replace(/^'/, '') === tn && String(s[6] || 'Bosta').replace(/^'/, '').trim().toLowerCase() === carrier; }).map(function (s) { return String(s[2]); });
  return { ok: true, photos: ids.slice(-6).map(shipThumb_) };
}
/** "Check with Bosta now": one shipment of ours, asked at once. */
function followCheck_(r) {
  const tn = String(r.tn || '').replace(/\D/g, ''), row = tn ? findRow_('Tracking', tn) : 0;
  if (!row) throw uerr_('This shipment is not in the list any more. Refresh the page.');
  const T = sh_('Tracking'), was = T.getRange(row, 1, 1, 7).getValues()[0];
  let d;
  try { d = bosta_(tn); } catch (e) {
    throw uerr_(e.keyBad ? 'Bosta refused the API key. Tell the manager.' : /Bosta (400|404)/.test(e.message) ? 'Bosta does not know this shipment.' : 'Bosta did not answer. Try again later.');
  }
  if (!d) throw uerr_('Bosta did not answer. Try again later.');
  const saved = followSave_(T, row, was, d, pricing_(d), was[5] === true);
  const s = rows_('Shipments').filter(function (x) { return String(x[1]).replace(/^'/, '') === tn && followNote_(x[4]); }).pop();
  return { ok: true, item: followOut_(saved, s ? followNote_(s[4]) : '') };
}
/** The day Bosta created the shipment (its own date), else ''. */
function bostaDate_(d) {
  const v = d && (d.createdAt || (d.creationTimestamp && new Date(d.creationTimestamp).toISOString()) || '');
  return v ? "'" + String(v).slice(0, 10) : '';
}
/** Bulky shipments of the last `days` days (by Bosta's shipment date, else the day it was found), newest first. */
function bulkyRecent_(days) {
  days = Math.max(1, Math.min(60, Number(days) || 14));
  const cutoff = Utilities.formatDate(new Date(Date.now() - days * 864e5), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const day = function (v) { return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(v || '').replace(/^'/, '').slice(0, 10); };
  const list = rows_('Bulky').map(function (r) {
    return { tn: String(r[0]).replace(/^'/, ''), order: String(r[1] || ''), size: String(r[2] || ''), expected: r[3] === '' ? null : Number(r[3]),
      final: r[7] === '' || r[7] == null ? null : Number(r[7]), state: String(r[8] || ''), items: String(r[9] || ''), status: String(r[13] || ''),
      date: day(r[14]) || day(r[11]), found: day(r[11]) };
  }).filter(function (x) { return x.tn && x.date >= cutoff; })
    .sort(function (a, b) { return b.date.localeCompare(a.date); });
  const fees = list.reduce(function (t, x) { return t + (x.final != null ? x.final : x.expected || 0); }, 0);
  return { ok: true, days: days, since: cutoff, count: list.length, fees: Math.round(fees * 100) / 100, items: list };
}
/* Bulky shipments of the last N days, as a background job (started by the app's button, or bulkyLast14Days in the editor):
 * 1. brings in the Bosta numbers of those days from every source: Bosta's own shipment list (deliveries/search),
 *    the wallet feed (more pages) and Shopify fulfillments;
 * 2. checks every shipment not finished yet with Bosta (syncBosta), in rounds of 4.5 minutes: when time runs out the
 *    job starts itself again a minute later (Google stops any run after 6 minutes);
 * 3. at the end: the list of bulky shipments goes to the Telegram group, and the Today tab shows it.
 * State in Script Property BULKY_JOB (what each source brought, how many checked, done or not). */
const BULKY_JOB_MAX_ROUNDS = 8;
function bulkyJobState_() { try { return JSON.parse(P.getProperty('BULKY_JOB') || 'null'); } catch (e) { return null; } }
function bulkyBackfill_(days) {
  days = Math.max(1, Math.min(60, Number(days) || 14));
  const job = bulkyJobState_();
  if (job && job.state === 'running' && Date.now() - new Date(job.updatedAt || job.startedAt).getTime() < 15 * 60000)
    return Object.assign(bulkyRecent_(days), { job: job, already: true });
  const now = new Date().toISOString();
  const fresh = { state: 'running', days: days, startedAt: now, updatedAt: now, step: 'import', rounds: 0, checked: 0, failed: 0, sources: {} };
  P.setProperty('BULKY_JOB', JSON.stringify(fresh));
  bulkyJobTrigger_(1);
  logActivity_('Shipments', 'bulky check started', days + ' days', 0);
  return Object.assign(bulkyRecent_(days), { job: fresh, started: true });
}
function bulkyJobTrigger_(minutes) {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'bulkyJob'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('bulkyJob').timeBased().after(Math.max(1, minutes) * 60000).create();
}
/** The long Bosta runs (hourly check, bulky job) never run together: a flag in the cache (6 min at most), set and
 *  checked under a short script lock. take = true: take the flag (false if already taken); false: give it back. */
function bostaBusy_(take) {
  const c = CacheService.getScriptCache();
  if (!take) { c.remove('bosta_busy'); return true; }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try { if (c.get('bosta_busy')) return false; c.put('bosta_busy', String(Date.now()), 360); return true; }
  finally { lock.releaseLock(); }
}
/** Time trigger (one-off): one round of the bulky job. */
function bulkyJob() {
  const job = bulkyJobState_();
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'bulkyJob'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  if (!job || job.state !== 'running') return;
  // its own "busy" flag, NOT the script lock: a round takes minutes, and the script lock would block every other action
  if (!bostaBusy_(true)) { bulkyJobTrigger_(2); return; }      // the hourly check is busy: try again shortly
  const save = function () { job.updatedAt = new Date().toISOString(); P.setProperty('BULKY_JOB', JSON.stringify(job)); };
  let st;
  try {
    if (job.step === 'import') {
      const src = function (name, fn) { try { job.sources[name] = fn(); } catch (e) { job.sources[name] = { error: String(e.message || e).slice(0, 200) }; } };
      src('bosta', function () { return importFromBostaList_(job.days); });
      src('fees', function () { return importFromFees(Math.max(5, Math.ceil(job.days / 2) + 3)); });
      src('shopify', function () { return importFromShopify_(job.days); });
      job.step = 'check'; save();
    }
    st = syncBosta('', { skipImport: true, limitMs: 270000, from: job.from || 0 });
    job.from = st.stoppedAt || 0;
  } catch (e) {
    job.state = 'failed'; job.error = String(e.message || e).slice(0, 300); save();
    logError_('Shipments', 'bulky check', e);
    return;
  } finally { bostaBusy_(false); }
  job.rounds++; job.checked += st.checked; job.failed += st.failed;
  if (st.more && job.rounds < BULKY_JOB_MAX_ROUNDS) { save(); bulkyJobTrigger_(1); return; }
  job.state = 'done'; job.more = !!st.more; save();
  const r = bulkyRecent_(job.days), s = job.sources || {};
  const srcLine = function (name, label) {
    const x = s[name] || {};
    return '• ' + label + ': ' + (x.error ? 'خطأ (' + x.error.slice(0, 80) + ')' : x.skipped ? 'غير مُعدّ' : (x.found || 0) + ' رقمًا، منها ' + (x.added || 0) + ' جديدًا');
  };
  logActivity_('Shipments', 'bulky check ' + job.days + ' days', '', r.count, { checked: job.checked, rounds: job.rounds,
    bosta: s.bosta && (s.bosta.added != null ? s.bosta.added : s.bosta.error || s.bosta.skipped), fees: s.fees && (s.fees.added != null ? s.fees.added : s.fees.error || s.fees.skipped),
    shopify: s.shopify && (s.shopify.added != null ? s.shopify.added : s.shopify.error || s.shopify.skipped) });
  tgNotify_('bulky', ('📦 الشحنات كبيرة الحجم في آخر ' + job.days + ' يومًا: ' + r.count + (r.count ? ' شحنة · الرسوم ' + r.fees + ' جنيه' : '') +
    (r.items.length ? '\n' + r.items.slice(0, 20).map(function (x) { return '• ' + x.tn + ' · ' + (x.order || '-') + ' · ' + x.size + ' · ' + x.date; }).join('\n') : '') +
    '\n\nمصادر الشحنات:\n' + srcLine('bosta', 'قائمة شحنات بوسطة') + '\n' + srcLine('fees', 'سجل محفظة بوسطة') + '\n' + srcLine('shopify', 'شوبيفاي') +
    '\nتم فحص ' + job.checked + ' شحنة' + (job.failed ? '، وفشل ' + job.failed : '') + (job.more ? '\n⚠️ بقيت شحنات لم تُفحص: ستُفحص في الفحص التلقائي كل ساعة.' : '')).slice(0, 4000));
}
/** Bosta's own list of the business's shipments (newest first), kept to the last `days` days. The endpoint can be
 *  changed with BOSTA_SEARCH_URL. A shape that is not understood is reported, never guessed. */
function importFromBostaList_(days) {
  if (!P.getProperty('BOSTA_API_KEY')) return { skipped: 'no BOSTA_API_KEY' };
  const url = P.getProperty('BOSTA_SEARCH_URL') || 'https://app.bosta.co/api/v2/deliveries/search';
  const h = {}; h[P.getProperty('BOSTA_AUTH_HEADER_NAME') || 'Authorization'] = P.getProperty('BOSTA_API_KEY');
  const cutoff = Date.now() - (Number(days) || 14) * 864e5, found = {};
  let pages = 0, sawDates = false;
  for (let page = 1; page <= 40; page++) {
    const res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: h, muteHttpExceptions: true,
      payload: JSON.stringify({ pageNumber: page, pageLimit: 50, limit: 50, page: page }) });
    if (res.getResponseCode() !== 200) {
      if (page === 1) throw new Error('Bosta list HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 120));
      break;
    }
    let j; try { j = JSON.parse(res.getContentText()); } catch (e) { throw new Error('Bosta list: not JSON'); }
    const d = j && (j.data || j), list = (d && (d.deliveries || d.list || d.results || d.data)) || (Array.isArray(d) ? d : null);
    if (!Array.isArray(list)) { if (page === 1) throw new Error('Bosta list: unknown answer (' + Object.keys(d || {}).slice(0, 6).join(', ') + ')'); break; }
    pages++;
    if (!list.length) break;
    let recent = 0;
    list.forEach(function (x) {
      const tn = String(x.trackingNumber || x.tracking_number || '').replace(/\D/g, '');
      const t = x.createdAt ? new Date(x.createdAt).getTime() : NaN;
      if (!isNaN(t)) sawDates = true;
      if (tn && (isNaN(t) || t >= cutoff)) { found[tn.slice(-10)] = 1; if (!isNaN(t)) recent++; }
    });
    if (sawDates && !recent) break;                       // newest first: this page is older than the window
  }
  return { pages: pages, found: Object.keys(found).length, added: addTracking_(Object.keys(found)) };
}
/** Run from the editor: starts the check of the last 14 days (result on Telegram and in the Today tab). */
function bulkyLast14Days() {
  const r = bulkyBackfill_(14);
  const msg = r.already ? 'يوجد فحص قيد التشغيل بالفعل. ستصل النتيجة إلى مجموعة تيليجرام وتظهر في تبويب اليوم.'
    : 'بدأ فحص الشحنات كبيرة الحجم لآخر 14 يومًا. قد يستغرق بضع دقائق، وستصل النتيجة إلى مجموعة تيليجرام وتظهر في تبويب اليوم.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return r;
}
/** For the Today tab: the last automatic Bosta sync, and the open (not finished) shipments. */
function bostaStatus_() {
  let last = null;
  try { last = JSON.parse(P.getProperty('BOSTA_LAST_SYNC') || 'null'); } catch (e) {}
  const trig = (function () { try { return ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'syncBosta'); } catch (e) { return null; } })();
  let open = 0, tracked = 0;
  try { rows_('Tracking').forEach(r => { tracked++; if (r[5] !== true) open++; }); } catch (e) {}
  return { last: last, trigger: trig, tracked: tracked, open: open, keyBad: bostaKeyState_() };
}

/* =====================================================================================
 * Tests: run from the Apps Script editor (select the function, Run, then View > Logs)
 * ===================================================================================== */

/** Checks every Script Property and that each part can log in. Changes nothing. */
function testAll() {
  Logger.log('Script version in the editor: ' + SERVER_VERSION + ' (open the web-app URL to see the deployed one)');
  const need = {
    'Shared (Orders/Shipments)': ['SHOPIFY_STORE', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'],
    'POS': ['POS_PIN', 'SHOP', 'CLIENT_ID', 'CLIENT_SECRET'],
    'Orders': ['APP_KEY'],
    'Shipments': ['APP_PIN', 'BOSTA_API_KEY']
  };
  Object.keys(need).forEach(function (part) {
    need[part].forEach(function (k) { Logger.log((P.getProperty(k) ? 'OK       ' : 'MISSING  ') + part + ': ' + k); });
  });
  Logger.log((SpreadsheetApp.getActive() || P.getProperty('SHEET_ID') ? 'OK       ' : 'MISSING  ') + 'Shipments: sheet (open from the sheet, or set SHEET_ID)');
  Logger.log('Hourly Bosta sync trigger: ' + (ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'syncBosta') ? 'installed' : 'NOT installed, run installTrigger()'));
  Logger.log('Telegram: ' + (!P.getProperty('TELEGRAM_BOT_TOKEN') ? 'off (no TELEGRAM_BOT_TOKEN)' : !P.getProperty('TELEGRAM_CHAT_ID') ? 'token set, no group yet: run telegramFindChat()'
    : 'on' + (P.getProperty('TELEGRAM_OFF') ? ' (silenced: ' + P.getProperty('TELEGRAM_OFF') + ')' : '')) +
    ' | daily report trigger: ' + (ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'dailyTelegramReport') ? 'installed' : 'NOT installed, run installTelegramTrigger()'));

  try { Logger.log('Orders Shopify: ' + shopify_('{ shop { name } }').shop.name); } catch (e) { Logger.log('Orders Shopify FAILED: ' + e.message); }
  try { Logger.log('Receiving: ' + listPOs_().orders.length + ' purchase order(s) waiting'); } catch (e) { Logger.log('Receiving FAILED (scopes?): ' + e.message); }
  try { Logger.log('POS Shopify: ' + posGql_('{ shop { name } }').shop.name); } catch (e) { Logger.log('POS Shopify FAILED: ' + e.message); }
  try { Logger.log('Shipments sheet: ' + sh_('Tracking').getParent().getName()); } catch (e) { Logger.log('Shipments sheet FAILED: ' + e.message); }

  // Routing and logins through doPost (wrong logins must be refused)
  const call = function (body) { return JSON.parse(doPost({ postData: { contents: JSON.stringify(body) } }).getContent()); };
  Logger.log('POS wrong PIN refused: ' + (call({ action: 'today', pin: 'x' }).ok === false));
  Logger.log('Orders wrong key refused: ' + (call({ action: 'listOrders', key: 'x' }).ok === false));
  Logger.log('Shipments wrong PIN refused: ' + !!call({ fn: 'checkPin', args: ['x'] }).error);
  Logger.log('POS today with real PIN ok: ' + call({ action: 'today', pin: P.getProperty('POS_PIN') }).ok);
  Logger.log('Orders list with real key ok: ' + call({ action: 'listOrders', key: P.getProperty('APP_KEY') }).ok);
}

/** Run after changing a Shopify app's scopes: forgets the saved Shopify tokens so new ones are fetched. */
function resetTokens() {
  CacheService.getScriptCache().removeAll([tokKey_('orders'), tokKey_('pos'), 'pos_use_orders_app']);
  Logger.log('Saved Shopify tokens cleared. The next request gets fresh ones.');
}

/** Returns: read-only check that the Shopify app may read returns (needs read_returns). */
function testReturns() {
  const r = getReturnable_({ query: TEST_ORDER });
  Logger.log('Returnable items on ' + r.order.name + ': ' + r.items.length);
  r.items.forEach(function (i) { Logger.log('  ' + i.need + ' x ' + i.title + ' | barcode: ' + (i.barcode || '-')); });
}

/** Orders: read-only check of one real order. */
const TEST_ORDER = '1001'; // <-- put a real open order number here
function testOrders() {
  const r = getOrder_(TEST_ORDER);
  if (!r.ok) { Logger.log('getOrder FAILED: ' + r.error); return; }
  Logger.log('Order ' + r.order.name + ' - ' + r.items.length + ' line(s) to fulfill');
  r.items.forEach(function (i) {
    Logger.log('  ' + i.need + ' x ' + i.title + ' | SKU: ' + (i.sku || '-') + ' | barcode: ' + (i.barcode || 'MISSING'));
  });
  const list = listOrders_();
  Logger.log('Open orders list: ' + (list.ok ? list.orders.length + ' order(s)' : 'FAILED'));
}
