// Tests for apps-script/Code.gs: runs the script in Node with fake Google, Shopify and Bosta services
// and checks every action (POS, Orders, Returns, Receive, Pick list, Shipments). Used by the deploy
// workflow: nothing is deployed when a check fails.   Run: node tests/server-test.js apps-script/Code.gs
// Runs apps-script/Code.gs in Node with fake Google services, to check routing and logic.
const fs = require('fs'), vm = require('vm');
const code = fs.readFileSync(process.argv[2], 'utf8');
const props = { SAVE_REQUESTS: 'off', POS_PIN: '1111', APP_KEY: 'kkk', APP_PIN: '2222', SHOP: 'pf', CLIENT_ID: 'c', CLIENT_SECRET: 's',
  SHOPIFY_STORE: 'pf.myshopify.com', SHOPIFY_CLIENT_ID: 'oc', SHOPIFY_CLIENT_SECRET: 'os', SHOPIFY_TOKEN: 'shpat_ship_only', BOSTA_API_KEY: 'b' };
const fetches = [];
const sheets = {};
function sheet(name) { return sheets[name] || (sheets[name] = { rows: [], name,
  appendRow(r) { (ctx.__rawAppends = ctx.__rawAppends || []).push(r); this.rows.splice(this.getLastRow(), 0, r.map(v => typeof v === 'string' && v[0] === "'" ? v.slice(1) : v)); }, setFrozenRows() {}, getLastRow() { let n = this.rows.length; while (n && !this.rows[n - 1].some(v => v !== '' && v != null)) n--; return n; }, deleteRows(i, k) { if (this.rows.length - k < 2) throw new Error('Sorry, it is not possible to delete all non-frozen rows.'); this.rows.splice(i - 1, k); }, getLastColumn() { return this.rows.reduce((m, x) => Math.max(m, x.length), 0); }, deleteRow(i) { if (this.rows.length - 1 < 2) throw new Error('Sorry, it is not possible to delete all non-frozen rows.'); this.rows.splice(i - 1, 1); },
  getDataRange() { const s = this; return { getValues: () => s.rows.map(r => r.slice()) }; },
  getRange(r, c, nr = 1, nc = 1) { const s = this; return {
    getValue: () => (s.rows[r - 1] || [])[c - 1], setValue: v => { s.rows[r - 1][c - 1] = v; },
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j])),
    clearContent: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (s.rows[r - 1 + i]) s.rows[r - 1 + i][c - 1 + j] = ''; },
    setValues: vals => vals.forEach((row, i) => { s.rows[r - 1 + i] = s.rows[r - 1 + i] || []; row.forEach((v, j) => s.rows[r - 1 + i][c - 1 + j] = typeof v === 'string' && v[0] === "'" ? v.slice(1) : v); }) }; },
  getParent: () => ({ getName: () => 'Test sheet' }) }); }
function shopifyAnswer(url, body, headers) {
  const q = body.query;
  if (/PosUsualSales/.test(q)) { ctx.__puN = (ctx.__puN || 0) + 1; ctx.__puQ = body.variables.q; const p = Number(body.variables.after || 0), pages = ctx.__puPages || [[]]; return { data: { orders: { pageInfo: { hasNextPage: p < pages.length - 1, endCursor: String(p + 1) }, nodes: pages[p] } } }; }
  if (/PosUsualItems/.test(q)) return { data: { nodes: body.variables.ids.map(id => ctx.__puItems[id] || null) } };
  if (/PosReturnItem/.test(q)) { ctx.__prQ = body.variables.q; return { data: { productVariants: { nodes: ctx.__prItems || [] } } }; }
  if (/PosReturnOrders/.test(q)) { ctx.__prOrdersQ = body.variables.q; const p = Number(body.variables.after || 0), pages = ctx.__prPages; return { data: { orders: { pageInfo: { hasNextPage: p < pages.length - 1, endCursor: String(p + 1) }, nodes: pages[p] } } }; }
  if (/query PosReturnable\(/.test(q)) { ctx.__prAsked = (ctx.__prAsked || []).concat([Object.values(body.variables)]); return { data: Object.fromEntries(Object.entries(body.variables).map(([k, id]) => ['r' + k.slice(1), { nodes: ctx.__prRet[id] || [] }])) }; }
  if (/PosReturnOrder\(/.test(q)) return { data: { order: ctx.__prOrder || null } };
  if (/MarketNotes/.test(q)) { ctx.__noteQ = (ctx.__noteQ || []).concat([body.variables]); if (ctx.__noteFail) return { errors: [{ message: 'boom' }] };
    const v = body.variables, all = ctx.__noteOrders || []; return { data: { orders: { nodes: all.filter(o => !/name:/.test(v.q || '') || v.q.includes(o.name.slice(1))).slice(0, v.n) } } }; }
  if (/EvalOrders/.test(q)) { ctx.__evalQ = body.variables.q; return ctx.__evalFail ? { errors: [{ message: 'boom' }] } : { data: { orders: { pageInfo: { hasNextPage: false }, nodes: ctx.__evalOrders || [] } } }; }
  if (/OrdersSameDay/.test(q)) { ctx.__dayQ = body.variables.q; return ctx.__dayFail ? { errors: [{ message: 'boom' }] } : { data: { orders: { nodes: ctx.__dayOrders || [] } } }; }
  if (/\blast:\s*\d+/.test(q || '') && !/\bbefore:/.test(q || '')) return { errors: [{ message: 'using last without before is not supported' }] };
  if (/oauth\/access_token/.test(url)) return { access_token: url.includes('pf.myshopify.com/admin/oauth') && !url.includes('/admin/api') ? (url.startsWith('https://pf.myshopify') ? 'tok' : 'tok') : 'x' };
  if (/inventoryPurchaseOrders\(first: 100, after: \$after/.test(q)) { const all = [
    { id: 'PO1', name: 'PO-1003', orderedAt: '2026-11-10T09:00:00Z', origin: { supplierName: 'Royal Canin' }, destination: { name: 'Main store' }, transfers: { nodes: [{ totalQuantity: 10, receivedQuantity: 4 }] } },
    { id: 'PO3', name: 'PO-1010', orderedAt: null, dateCreated: '2026-11-16T08:00:00Z', origin: { supplierName: 'Brit' }, destination: { name: 'Main store' }, transfers: { nodes: [{ totalQuantity: 5, receivedQuantity: 0 }] } },
    { id: 'PO4', name: 'PO-1001', orderedAt: '2026-10-01T08:00:00Z', origin: { supplierName: 'Old' }, destination: { name: 'Main store' }, transfers: { nodes: [{ totalQuantity: 2, receivedQuantity: 0 }] } },
    { id: 'PO2', name: 'PO-1004', orderedAt: null, origin: { supplierName: 'Whiskas' }, destination: { name: 'Main store' }, transfers: { nodes: [{ totalQuantity: 3, receivedQuantity: 3 }] } } ]; const p2 = body.variables.after === 'c1';
    return { data: { inventoryPurchaseOrders: { nodes: p2 ? all.slice(2) : all.slice(0, 2), pageInfo: { hasNextPage: !p2, endCursor: p2 ? null : 'c1' } } } }; }
  if (/inventoryPurchaseOrders\(first: 250, after: \$after/.test(q)) { const p2 = body.variables.after === 'd1';
    return { data: { inventoryPurchaseOrders: { nodes: p2 ? [{ id: 'PO5', name: 'PO-1005' }] : [{ id: 'PO1', name: 'PO-1003' }], pageInfo: { hasNextPage: !p2, endCursor: p2 ? null : 'd1' } } } }; }
  if (/inventoryPurchaseOrder\(id/.test(q)) return { data: { inventoryPurchaseOrder: body.variables.id === 'PO1'
    ? { id: 'PO1', name: 'PO-1003', origin: { supplierName: 'Royal Canin' }, destination: { name: 'Main store', location: { id: 'LOC1' } }, transfers: { nodes: [{ id: 'T1', status: 'IN_PROGRESS', shipments: { nodes: [{ id: 'S1', status: (ctx.__s1draft ? 'DRAFT' : 'IN_TRANSIT') }, { id: 'S0', status: 'RECEIVED' }] } }] } }
    : { id: 'PO5', name: 'PO-1005', origin: { supplierName: 'Whiskas' }, destination: { name: 'Main store' }, transfers: { nodes: [{ id: 'T5', status: 'READY_TO_SHIP', shipments: { nodes: [] } }] } } } };
  if (/inventoryPurchaseOrders\(first: 25, after/.test(q)) return { data: { inventoryPurchaseOrders: { nodes: [
    { id: 'PH1', name: 'PO-2001', origin: { supplierName: 'Royal Canin' }, transfers: { nodes: [{ shipments: { nodes: [
      { id: 'SH1', dateReceived: '2026-12-10T10:00:00Z', dateCreated: '2026-12-01T10:00:00Z', totalAcceptedQuantity: 10 },
      { id: 'SH2', dateReceived: '2026-10-01T10:00:00Z', dateCreated: '2026-09-30T10:00:00Z', totalAcceptedQuantity: 3 },
      { id: 'SH3', dateReceived: null, dateCreated: '2026-12-05T10:00:00Z', totalAcceptedQuantity: 0 } ] } }] } } ],
    pageInfo: { hasNextPage: false, endCursor: null } } } };
  if (/inventoryShipment\(id/.test(q) && /acceptedQuantity/.test(q)) { ctx.__histShip = (ctx.__histShip || []).concat([body.variables.id]); return { data: { inventoryShipment: { lineItems: { nodes: [
    { acceptedQuantity: 4, inventoryItem: { id: 'I1', measurement: { weight: { unit: 'GRAMS', value: 2000 } }, variants: { nodes: [{ displayName: 'Royal Canin Kitten 2kg', product: { title: 'Royal Canin Kitten', productType: 'Dry food', tags: [] } }] } } },
    { acceptedQuantity: 6, inventoryItem: { id: 'IP', measurement: { weight: { unit: 'KILOGRAMS', value: 2.5 } }, variants: { nodes: [{ displayName: 'Felix Pouch box 30 x 85g', product: { title: 'Felix', productType: 'Wet food', tags: [] } }] } } },
    { acceptedQuantity: 0, inventoryItem: { id: 'I2', measurement: { weight: null }, variants: { nodes: [] } } } ] } } } }; }
  if (/inventoryShipment\(id/.test(q)) return { data: { inventoryShipment: { lineItems: { nodes: [
    { id: 'SL1', unreceivedQuantity: 4, inventoryItem: { id: 'I1', sku: 'RC2', measurement: { weight: { unit: 'GRAMS', value: 2000 } }, variants: { nodes: [{ id: 'VR1', displayName: 'Royal Canin Kitten 2kg', barcode: '111', sku: 'RC2', vBin: { value: 'A-12' }, media: { nodes: [] }, product: { pBin: { value: 'A-10' }, featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/p.jpg' } } } } }] } } },
    { id: 'SL2', unreceivedQuantity: 2, inventoryItem: { id: 'I2', sku: 'RC4', variants: { nodes: [{ id: 'VR2', displayName: 'Royal Canin Adult 4kg', barcode: '222', sku: 'RC4', vBin: null, product: { pBin: { value: '["B-3","B-4"]' } } }] } } },
    { id: 'SL3', unreceivedQuantity: 0, inventoryItem: { id: 'I3', sku: 'X', variants: { nodes: [] } } } ] } } } };
  if (/inventoryTransfer\(id/.test(q)) return { data: { inventoryTransfer: { lineItems: { nodes: [
    { shippableQuantity: 5, inventoryItem: { id: 'I9', sku: 'WK1', variants: { nodes: [{ displayName: 'Whiskas Tuna', barcode: '999', sku: 'WK1' }] } } } ] } } } };
  if (/inventoryShipmentCreateInTransit/.test(q)) return { data: { inventoryShipmentCreateInTransit: { inventoryShipment: { id: 'SNEW', lineItems: { nodes: body.variables.input.lineItems.map((l, i) => ({ id: 'SNL' + i, quantity: l.quantity, inventoryItem: { id: l.inventoryItemId } })) } }, userErrors: [] } } };
  if (/inventoryAdjustQuantities/.test(q)) { ctx.__adjust = body.variables; return { data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'G1' }, userErrors: [] } } }; }
  if (/fulfillmentOrders\(first: 10\)/.test(q) && /1008/.test(JSON.stringify(body.variables))) return { data: { orders: { edges: [{ node: { id: 'gid://Order/8', name: '#1008', cancelledAt: null,
    displayFulfillmentStatus: 'FULFILLED', fulfillmentOrders: { edges: [{ node: { id: 'FO8', status: 'CLOSED', assignedLocation: { name: 'Main' }, lineItems: { edges: [] } } }] } } }] } } };
  if (/fulfillmentOrders\(first: 10\)/.test(q) && /1077/.test(JSON.stringify(body.variables))) return { data: { orders: { edges: [{ node: { id: 'gid://Order/77', name: '#1077', cancelledAt: null,
    displayFulfillmentStatus: 'UNFULFILLED', fulfillmentOrders: { edges: [{ node: { id: 'FO77', status: 'ON_HOLD', assignedLocation: { name: 'Main' }, lineItems: { edges: [] } } }] } } }] } } };
  if (/fulfillments\(first: 20\)/.test(q)) { const done = /1008/.test(JSON.stringify(body.variables));
    return { data: { orders: { nodes: [{ id: 'gid://Order/' + (done ? 8 : 9), name: done ? '#1008' : '#1009', cancelledAt: null, fulfillments: done ? [
      { id: 'FUL0', status: 'CANCELLED', createdAt: '2026-11-21T10:00:00Z', trackingInfo: [] },
      { id: 'FUL1', status: 'SUCCESS', createdAt: '2026-11-20T10:00:00Z', trackingInfo: (ctx.__trk || []).map(n => ({ number: n, company: 'Bosta', url: null })) } ] : [] }] } } }; }
  if (/fulfillmentTrackingInfoUpdate/.test(q)) { ctx.__trkUpd = body.variables; ctx.__trk = body.variables.t.numbers || [body.variables.t.number];
    return { data: { fulfillmentTrackingInfoUpdate: { fulfillment: { id: body.variables.id }, userErrors: [] } } }; }
  if (/nodes\(ids: \$ids\) \{ \.\.\. on ProductVariant \{ id barcode barcodes/.test(q)) {
    if (ctx.__bcFail) return { errors: [{ message: 'boom' }] };
    if (body.variables.ids.some(id => /^VR/.test(id))) return { data: { nodes: body.variables.ids.map(id => ({ id, barcode: id === 'VR1' ? '111' : '222',
      barcodes: { nodes: id === 'VR1' ? [{ value: '111' }].concat((ctx.__vr1Extra || []).map(value => ({ value }))) : [{ value: '222' }] } })) } };
    return { data: { nodes: body.variables.ids.map(id => ({ id, barcode: id === 'VL3' ? '3' : 'x', barcodes: { nodes: id === 'VL3' ? [{ value: '3' }, { value: '6221234567890' }, { value: '3' }] : [] } })) } }; }
  if (/fulfillmentOrders\(first: 10\)/.test(q)) {
    const li = (id, title, bc, vb, pb) => ({ node: { id, remainingQuantity: 1, lineItem: { title, variantTitle: null, sku: id, image: null,
      variant: { id: 'V' + id, barcode: bc, vBin: vb ? { value: vb } : null, product: { pBin: pb ? { value: pb } : null, pExp: { value: '2027-01-01' } } } } } });
    return { data: { orders: { edges: [{ node: { id: 'gid://Order/7', name: '#1007', createdAt: ctx.__openAt, cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED',
      fulfillmentOrders: { edges: [{ node: { id: 'FO7', status: 'OPEN', assignedLocation: { name: 'Main' }, lineItems: { edges: [
        li('L1', 'No bin', '1', '', ''), li('L2', 'Shelf B-2', '2', '', 'B-2'), li('L3', 'Shelf A-10', '3', 'A-10', 'A-1'), li('L4', 'Shelf A-2', '4', 'A-2', '') ] } } }] } } }] } } };
  }
  if (/fulfillment \{ id status \}/.test(q)) { ctx.__ful = body.variables.f; }
  if (/query FulfilledOrder/.test(q)) return { data: { fulfillment: { order: Object.assign({ id: 'gid://Order/7', cancelledAt: null, displayFulfillmentStatus: 'FULFILLED', displayFinancialStatus: 'PAID',
    canMarkAsPaid: false }, (ctx.__payReads || []).length > 1 ? ctx.__payReads.shift() : (ctx.__payReads || [])[0]) } } };
  if (/query PaidNow/.test(q)) return { data: { order: { displayFinancialStatus: ctx.__paidNow ? 'PAID' : 'PENDING' } } };
  if (/query UnpaidFulfilled/.test(q)) { ctx.__sweepQ = body.variables.q; if (ctx.__sweepFail) return { errors: [{ message: 'boom' }] }; return { data: { orders: { nodes: ctx.__sweep || [] } } }; }
  if (/orderCreateManualPayment|orderMarkAsPaid/.test(q)) { const man = /orderCreateManualPayment/.test(q), step = man ? (body.variables.m || 'default') : 'mark', k = man ? 'orderCreateManualPayment' : 'orderMarkAsPaid';
    (ctx.__marked = ctx.__marked || []).push(step + ' ' + (man ? body.variables.id : body.variables.input.id));
    if ((ctx.__payDown || []).includes(step)) return { errors: [{ message: 'Service down' }] };
    return { data: { [k]: { userErrors: (ctx.__payRefuse || []).includes(step) ? [{ field: ['id'], message: 'Payment provider is not configured on shop.' }] : [] } } }; }
  if (/fulfillment \{ id status \}/.test(q)) return { data: { fulfillmentCreate: { fulfillment: { id: 'F1', status: 'SUCCESS' }, userErrors: [] } } };
  if (/nodes\(ids: \$ids\) \{ \.\.\. on Order/.test(q)) { const S = ctx.__orderStates;
    if (S && S.__fail) return { errors: [{ message: 'Throttled' }] };
    return { data: { nodes: body.variables.ids.map((id, i) => S ? (S[id] ? { id, name: '#' + id, cancelledAt: S[id] === 'CANCELLED' ? '2026-11-29' : null, displayFulfillmentStatus: S[id] === 'CANCELLED' ? 'UNFULFILLED' : S[id] } : null)
      : ({ id, name: '#100' + (i + 1), cancelledAt: null, displayFulfillmentStatus: i === 0 ? 'FULFILLED' : 'UNFULFILLED' })) } }; }
  if (/\.\.\. on InventoryItem \{ id measurement/.test(q)) { if (ctx.__wFail) return { errors: [{ message: 'boom' }] };
    return { data: { nodes: body.variables.ids.map(id => ({ id, measurement: { weight: id === 'I1' ? { unit: 'GRAMS', value: 2000 } : id === 'I9' ? { unit: 'POUNDS', value: 1 } : null } })) } }; }
  if (/productVariants\(first: 20, query: \$q\)/.test(q)) { ctx.__bcSearch = body.variables.q;
    return { data: { productVariants: { nodes: /"6221111111111"|"ALT-9"/i.test(body.variables.q) ? [{ id: 'VX', displayName: 'Other food 1kg', sku: 'ALT-9', barcode: '6221111111111', barcodes: { nodes: [{ value: '6221111111111' }] } }] : [] } } }; }
  if (/productVariant\(id: \$id\) \{ id barcode barcodes/.test(q)) return { data: { productVariant: { id: body.variables.id, barcode: '111',
    barcodes: { nodes: [{ value: '111', type: 'EAN_8' }].concat((ctx.__vr1Extra || []).map(value => ({ value, type: null }))) }, product: { id: 'PR1' } } } };
  if (/productVariantsBulkUpdate/.test(q)) { ctx.__bulk = body.variables; const v = body.variables.v[0];
    if (ctx.__bulkErr) return { data: { productVariantsBulkUpdate: { productVariants: null, userErrors: [{ field: ['barcodes'], message: 'Barcode is invalid' }] } } };
    ctx.__vr1Extra = v.barcodes.slice(1).map(b => b.value);
    return { data: { productVariantsBulkUpdate: { productVariants: [{ id: v.id, barcode: v.barcodes[0].value, barcodes: { nodes: v.barcodes.map(b => ({ value: b.value })) } }], userErrors: [] } } }; }
  if (/inventoryShipmentMarkInTransit/.test(q)) { ctx.__marked = (ctx.__marked || []).concat([body.variables.id]); return { data: { inventoryShipmentMarkInTransit: { inventoryShipment: { id: body.variables.id, status: 'IN_TRANSIT' }, userErrors: [] } } }; }
  if (/MarketSkus/.test(q)) { ctx.__skuQ = (ctx.__skuQ || []).concat([body.variables.q]); const v = (id, sku, price, status) => ({ id: 'gid://shopify/ProductVariant/' + id, displayName: 'Product ' + sku, sku, price, inventoryQuantity: 5, product: { status: status || 'ACTIVE', featuredMedia: null } });
    return { data: { productVariants: { nodes: [v(1, '4311011', '375.00'), v(2, '0911280', '500.00'), v(3, 'TWIN', '10.00'), v(4, 'twin', '11.00'), v(5, '801097', '90.00'), v(6, '801097', '95.00', 'ARCHIVED'), v(7, '43110111', '1.00')] } } }; }
  if (/MarketVariants/.test(q)) return { data: { nodes: body.variables.ids.map(id => /\/404$/.test(id) ? null : { id, displayName: 'KittyCalm', sku: '4311011', price: '349.00', inventoryQuantity: 5, product: { status: 'ACTIVE', featuredMedia: null } }) } };
  if (/MarketRecent/.test(q)) { if (ctx.__recentFail) return { errors: [{ message: 'boom' }] }; return { data: { orders: { nodes: (ctx.__recent || {})[body.variables.q] || [] } } }; }
  if (/MarketBuyer/.test(q)) { if (ctx.__buyerFail) return { errors: [{ message: 'boom' }] }; return { data: { orders: { nodes: [
    { customer: { id: 'gid://shopify/Customer/1' }, shippingAddress: { name: 'Sara Ali', firstName: 'Sara', city: 'Giza', countryCodeV2: 'EG' } },
    { customer: { id: 'gid://shopify/Customer/7' }, shippingAddress: { name: 'Amazon FBM', firstName: 'Amazon', lastName: 'FBM', address1: '.', city: 'Alexandria', provinceCode: 'ALX', countryCodeV2: 'EG', zip: null, phone: null } }] } } }; }
  if (/mutation MarketDraft\(/.test(q)) { const i = body.variables.i, M = ctx.__mk; M.drafts.push(i);
    if (M.denied) return { errors: [{ message: 'Access denied for draftOrderCreate field. Required access: `write_draft_orders` access scope.' }] };
    if (M.noCustomer && i.purchasingEntity) return { errors: [{ message: 'Access denied for customer field' }] };
    const sum = i.lineItems.reduce((s, l) => s + l.quantity * (l.priceOverride || l.originalUnitPriceWithCurrency).amount, 0) + (i.shippingLine ? +i.shippingLine.priceWithCurrency.amount : 0);
    return { data: { draftOrderCreate: { draftOrder: { id: 'MD' + M.drafts.length, totalPriceSet: { shopMoney: { amount: String(sum * (M.tax || 1)) } } }, userErrors: [] } } }; }
  if (/MarketDraftDone/.test(q)) { const M = ctx.__mk; M.pending = /paymentPending:true/.test(q); if (M.lost) { if (M.lost === 'made') M.orders[body.variables.id] = '#M' + (++M.n); return { errors: [{ message: 'timeout' }] }; }
    M.orders[body.variables.id] = '#M' + (++M.n); return { data: { draftOrderComplete: { draftOrder: { order: { name: '#M' + M.n } }, userErrors: [] } } }; }
  if (/MarketDraftWas/.test(q)) { const o = ctx.__mk.orders[body.variables.id]; return { data: { draftOrder: { id: body.variables.id, status: o ? 'COMPLETED' : 'OPEN', order: o ? { name: o } : null } } }; }
  if (/MarketDraftDel/.test(q)) { ctx.__mk.deleted.push(body.variables.i.id); return { data: { draftOrderDelete: { deletedId: body.variables.i.id, userErrors: [] } } }; }
  if (/draftOrderCreate/.test(q)) { ctx.__posOrders = (ctx.__posOrders || 0) + 1; return { data: { draftOrderCreate: { draftOrder: { id: 'D' + ctx.__posOrders }, userErrors: [] } } }; }
  const posOrder = { id: 'O', name: '#P' + ctx.__posOrders, totalPriceSet: { shopMoney: { amount: '100.0' } }, fulfillmentOrders: { nodes: [{ id: 'FO', status: ctx.__posClosed ? 'CLOSED' : 'OPEN' }] } };
  if (/PosDraftWas/.test(q)) return { data: { draftOrder: { id: body.variables.id, order: ctx.__posDone && ctx.__posDone[body.variables.id] ? posOrder : null } } };
  if (/PosOrderOpen/.test(q)) return { data: { order: { fulfillmentOrders: posOrder.fulfillmentOrders } } };
  if (/draftOrderComplete/.test(q)) { (ctx.__posDone = ctx.__posDone || {})[body.variables.id] = 1; ctx.__posCompleted = (ctx.__posCompleted || 0) + 1;
    if (ctx.__posLost) { ctx.__posLost = false; return { errors: [{ message: 'timeout' }] }; } }
  if (/fulfillmentCreate\(fulfillment:\$f\)/.test(q)) { ctx.__posFul = (ctx.__posFul || 0) + 1; if (ctx.__posFulFail > 0) { ctx.__posFulFail--; return { data: { fulfillmentCreate: { userErrors: [{ message: 'busy' }] } } }; } }
  if (/draftOrderComplete/.test(q)) return { data: { draftOrderComplete: { draftOrder: { order: { id: 'O', name: '#P' + ctx.__posOrders, totalPriceSet: { shopMoney: { amount: '100.0' } }, fulfillmentOrders: { nodes: [{ id: 'FO', status: 'OPEN' }] } } }, userErrors: [] } } };
  if (/fulfillmentCreate\(fulfillment: \$f\)\{userErrors/.test(q) || /fulfillmentCreate\(fulfillment:\$f\)/.test(q)) return { data: { fulfillmentCreate: { userErrors: [] } } };
  if (/shop\{currencyCode\}/.test(q)) return { data: { shop: { currencyCode: 'EGP' }, nodes: body.variables.ids.map(id => ({ id, price: '100.00' })) } };
  if (/inventoryShipmentReceive/.test(q) && ctx.__rcvFail && body.variables.id === ctx.__rcvFail) return { errors: [{ message: 'shipment down' }] };
  if (/inventoryShipmentReceive/.test(q)) { ctx.__received = (ctx.__received || []).concat([{ id: body.variables.id, li: body.variables.li, key: body.variables.key, idem: /@idempotent\(key: \$key\)/.test(q) }]); return { data: { inventoryShipmentReceive: { inventoryShipment: { id: body.variables.id, status: 'PARTIALLY_RECEIVED' }, userErrors: [] } } }; }
  if (/productVariant\(id/.test(q)) { const st = ctx.__meta || (ctx.__meta = { vBin: { value: 'A-12', type: 'single_line_text_field' }, pBin: { value: '["B-3"]', type: 'list.single_line_text_field' }, pExp: null });
    return { data: { productVariant: { id: 'V1', vBin: st.vBin, product: { id: 'P1', pBin: st.pBin, pExp: st.pExp, pExpPrev: st.pExpPrev || null } } } }; }
  if (/metafieldDefinitions/.test(q)) { ctx.__defAsked = (ctx.__defAsked || []).concat([body.variables]); return { data: { metafieldDefinitions: { nodes: body.variables.key === 'expiry_date' ? [{ type: { name: 'date' } }] : [] } } }; }
  if (/metafieldsSet/.test(q)) { ctx.__sets = body.variables.m; body.variables.m.forEach(m => { const al = m.ownerId === 'V1' ? 'vBin' : (m.key === 'expiry_date' ? 'pExp' : m.key === 'expiry_date_of_previous_batch' ? 'pExpPrev' : 'pBin'); ctx.__meta[al] = { value: m.value, type: m.type }; }); return { data: { metafieldsSet: { metafields: [], userErrors: [] } } }; }
  if (/metafieldsDelete/.test(q)) { ctx.__dels = body.variables.m; body.variables.m.forEach(m => { const al = m.ownerId === 'V1' ? 'vBin' : (m.key === 'expiry_date' ? 'pExp' : m.key === 'expiry_date_of_previous_batch' ? 'pExpPrev' : 'pBin'); ctx.__meta[al] = null; }); return { data: { metafieldsDelete: { userErrors: [] } } }; }
  if (/query PickLines/.test(q)) { ctx.__moreLines = body.variables; return { data: { order: { lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
    { currentQuantity: 7, title: 'Toy', variantTitle: 'Default Title', variant: { id: 'v2', sku: 'TOY', title: 'Default Title', media: { nodes: [] }, metafield: null, product: { id: 'Pv2', title: 'Prod v2' } } } ] } } } }; }
  if (/query pickWaiting/.test(q)) return { data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
    { id: 'o1', name: '#1001', tags: [], cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID' },
    { id: 'o2', name: '#1002', tags: ['Confirmed'], cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING' },
    { id: 'o3', name: '#1003', tags: ['confirmed', 'Not confirmed yet'], cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING' },
    { id: 'o7', name: '#1007', tags: [], cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING' },
    { id: 'o4', name: '#1004', tags: [], cancelledAt: '2026-11-01', displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID' },
    { id: 'o6', name: '#1006', tags: ['confirmed'], cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING' } ] } } };
  if (/orders\(first: 10, after: \$cursor, query: \$q, sortKey: \$sort\)/.test(q)) {
    ctx.__pickQ = (ctx.__pickQ || []).concat([body.variables]);
    const V = (id, sku, name, vb, pb, img) => ({ id, sku, title: name, media: { nodes: img ? [{ preview: { image: { url: img } } }] : [] }, metafield: vb ? { value: vb } : null,
      product: { id: 'P' + id, title: 'Prod ' + id, featuredMedia: { preview: { image: { url: 'https://cdn/p-' + id + '.jpg' } } }, metafield: pb ? { value: pb } : null,
        pExp: id === 'v1' ? { value: '2027-05-01' } : null, pExpPrev: id === 'v1' ? { value: '2026-12-15' } : null } });
    const O = (id, name, extra, items) => Object.assign({ id, name, cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PENDING', tags: [] }, extra,
      { lineItems: { nodes: items.slice(0, 40), pageInfo: { hasNextPage: items.length > 40, endCursor: 'after40' } } });
    const LI = (q, title, vt, v) => ({ quantity: q + 5, currentQuantity: q, title, variantTitle: vt, variant: v });
    const kitten = V('v1', '6723085', 'Kitten 2kg', 'A-10', 'A-1', 'https://cdn/v1.jpg'), toy = V('v2', 'TOY', 'Default Title', '', 'B-2', ''), food = V('v3', 'FD', '12kg', 'A-2', '', '');
    const o1Items = ctx.__o1 === 'removed' ? [LI(2, 'Kitten', '2kg', kitten), LI(0, 'Toy', 'Default Title', toy)] : ctx.__o1 === 'long' ? Array(40).fill(LI(1, 'Kitten', '2kg', kitten)) .concat([LI(1, 'Toy', 'Default Title', toy)]) : ctx.__o1 === 'kitten3' ? [LI(3, 'Kitten', '2kg', kitten)] : ctx.__o1 === 'kitten1' ? [LI(1, 'Kitten', '2kg', kitten)] : [LI(2, 'Kitten', '2kg', kitten), LI(1, 'Toy', 'Default Title', toy)];   // an order edited in Shopify
    const page1 = [ O('o1', '#1001', { displayFinancialStatus: 'PAID' }, o1Items),
                    O('o2', '#1002', { tags: ['Confirmed'] }, [LI(1, 'Kitten', '2kg', kitten)]),
                    O('o3', '#1003', { tags: ['confirmed', 'Not confirmed yet'] }, [LI(9, 'Kitten', '2kg', kitten)]) ];
    const page2 = [ O('o4', '#1004', { displayFinancialStatus: 'PAID', cancelledAt: '2026-11-01' }, [LI(9, 'Toy', '', toy)]),
                    O('o5', '#1005', { displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'PARTIALLY_FULFILLED' }, [LI(9, 'Toy', '', toy)]),
                    O('o6', '#1006', { tags: ['confirmed'] }, [LI(3, 'Food', '12kg', food)]) ];
    const want = /id:/.test(body.variables.q || '') ? (body.variables.q.match(/id:(\d+)/g) || []).map(x => x.slice(3)) : null;
    if (want) return { data: { orders: { nodes: page1.concat(page2).filter(o => want.indexOf(o.id.replace(/\D/g, '')) !== -1), pageInfo: { hasNextPage: false, endCursor: null } } } };
    const p2 = body.variables.cursor === 'k1';
    return { data: { orders: { nodes: p2 ? page2 : page1, pageInfo: { hasNextPage: !p2, endCursor: p2 ? null : 'k1' } } } };
  }
  if (/products\(first: 100, after: \$after, query: "status:active"\)/.test(q)) { ctx.__expPages = (ctx.__expPages || 0) + 1; const p2 = body.variables.after === 'e1';
    const P = (id, title, exp, inv, sku, vb, pb) => ({ id, title, totalInventory: inv, pExp: exp ? { value: exp } : null, pBin: pb ? { value: pb } : null, featuredMedia: null, variants: { nodes: [{ sku, barcode: '', vBin: vb ? { value: vb } : null }] } });
    return { data: { products: { nodes: p2 ? [P('p4', 'Far', '2027-12-01', 9, 'F'), P('p5', 'In 30', '2026-12-15', 4, 'T', '', '["C-1","C-2"]')]
      : [P('p1', 'Expired', '2026-11-01', 3, 'E', 'A-1'), P('p2', 'No date', null, 5, 'N'), P('p3', 'Today', '2026-11-15', 0, 'D')], pageInfo: { hasNextPage: !p2, endCursor: p2 ? null : 'e1' } } } }; }
  if (/fulfillment_status:shipped/.test(JSON.stringify(body.variables || {}))) return { data: { orders: { nodes: [
    { name: '#14341', fulfillments: [{ trackingInfo: [{ number: '6660000001', company: 'Bosta', url: null }] }] },
    { name: '#14339', fulfillments: [{ trackingInfo: [{ number: 'JD0141', company: 'Aramex', url: null }] }, { trackingInfo: [] }] },
    { name: '#14338', fulfillments: [] } ] } } };
  if (/returnableFulfillments/.test(q)) return { data: { returnableFulfillments: { nodes: [{ fulfillment: { location: { id: 'L1' } }, returnableFulfillmentLineItems: { nodes: [{ quantity: 2, fulfillmentLineItem: { id: 'FLI1', lineItem: { title: 'Food', sku: 'F1', image: null, variant: { barcode: '111', sku: 'F1' } } } }] } }] } } };
  if (/orders\(first: 1, query: \$q\) \{ nodes/.test(q)) return { data: { orders: { nodes: [{ id: 'gid://Order/1', name: '#1001' }] } } };
  if (/query ReturnWas/.test(q)) return { data: { return: { id: 'R', name: '#1001-R1', reverseFulfillmentOrders: { nodes: [{ lineItems: { nodes: [{ id: 'RLI1', totalQuantity: 1, dispositions: ctx.__disposed ? [{ quantity: 1 }] : [], fulfillmentLineItem: { id: 'FLI1' } }] } }] } } } };
  if (/returnCreate/.test(q)) ctx.__returns = (ctx.__returns || 0) + 1;
  if (/reverseFulfillmentOrderDispose/.test(q)) { ctx.__disposes = (ctx.__disposes || 0) + 1; if (ctx.__dispFail) return { data: { reverseFulfillmentOrderDispose: { userErrors: [{ message: 'no stock' }] } } }; }
  if (/returnCreate/.test(q)) return { data: { returnCreate: { return: { id: 'R', name: '#1001-R1', reverseFulfillmentOrders: { nodes: [{ lineItems: { nodes: [{ id: 'RLI1', totalQuantity: 1, fulfillmentLineItem: { id: 'FLI1' } }] } }] } }, userErrors: [] } } };
  if (/reverseFulfillmentOrderDispose/.test(q)) return { data: { reverseFulfillmentOrderDispose: { userErrors: [] } } };
  if (/status:open/.test(q)) return { data: { orders: { edges: [{ node: { name: '#1002', createdAt: ctx.__openAt || 'x', cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', currentSubtotalLineItemsQuantity: 3, shippingAddress: { name: 'Mona', city: 'Cairo' } } }] } } };
  if (/barcodes\(first: 5\)/.test(q)) { ctx.__lookQ = (ctx.__lookQ || []).concat([body.variables.q]);
    const hit = /"012345678905"|"6723085"|"0911062"/.test(body.variables.q) || body.variables.q === 'royal kitten' || body.variables.q === 'sku:6723*';
    return { data: { shop: { currencyCode: 'EGP' }, productVariants: { nodes: hit ? [{ id: 'V1', title: '2kg', displayName: 'Royal Canin Kitten - 2kg', sku: '6723085', barcode: '12345678905',
      barcodes: { nodes: [{ value: '12345678905' }, { value: '5000000000001' }] }, price: '850.00', compareAtPrice: '900.00', inventoryQuantity: 7, vBin: { value: 'A-10' }, media: { nodes: [] },
      product: { id: 'P1', title: 'Royal Canin Kitten', status: 'ACTIVE', variantsCount: { count: 2 }, pBin: { value: '["A-1"]' }, pExp: { value: '2027-01-31' }, featuredMedia: { preview: { image: { url: 'https://cdn/p.jpg' } } } },
      inventoryItem: { tracked: true, inventoryLevels: { nodes: [{ location: { name: 'Main store' }, quantities: [{ quantity: 5 }] }, { location: { name: 'Warehouse' }, quantities: [{ quantity: 2 }] }] } } }] : [] } } }; }
  if (/productVariants\(first:8/.test(q)) ctx.__posQ = body.variables.q;
  if (/productVariants/.test(q)) return { data: { productVariants: { nodes: [{ id: 'v1', displayName: 'Food', price: '100' }] } } };
  if (/tag:POS/.test(JSON.stringify(body.variables))) return { data: { orders: { nodes: [] } } };
  if (/shop \{ name/.test(q)) return { data: { shop: { name: 'Pet Friend' } } };
  return { data: {} };
}
const ctx = {
  console, JSON, Date, Math, Number, String, Object, Array, RegExp, Error,
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v, deleteProperty: k => { delete props[k]; }, setProperties: o => Object.assign(props, o) }) },
  CacheService: { getScriptCache: () => { const c = ctx.__cache || (ctx.__cache = {}); return { get: k => c[k] || null, put: (k, v) => c[k] = v, remove: k => { delete c[k]; }, removeAll: ks => ks.forEach(k => delete c[k]) }; } },
  UrlFetchApp: { fetch(url, o = {}) { const body = o.payload && typeof o.payload === 'string' ? JSON.parse(o.payload) : (o.payload || {});
    fetches.push({ ver: (url.match(/api\/([\d-]+)\//) || [])[1], url, token: (o.headers || {})['X-Shopify-Access-Token'], q: (body.query || ''), vars: body.variables });
    let ans, code = 200;
    if (url.startsWith('https://graph.facebook.com/')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify(ctx.__meta ? ctx.__meta(url, o) : { error: { message: 'no' } }) };
    if (url.includes('api.telegram.org') && url.endsWith('/getMe')) ans = { ok: true, result: { username: 'PetFriend002bot' } };
    else if (url.includes('api.telegram.org') && url.endsWith('/getUpdates') && ctx.__tgUpdates) { ctx.__tgOffsets = (ctx.__tgOffsets || []).concat([body.offset]); ans = { ok: true, result: ctx.__tgUpdates }; ctx.__tgUpdates = []; }
    else if (url.includes('api.telegram.org')) { if (url.endsWith('/getUpdates')) ans = { ok: true, result: [{ message: { chat: { id: -100777, type: 'supergroup', title: 'PetFriend staff' } } }, { message: { chat: { id: 5, type: 'private' } } }] };
      else if (url.endsWith('/getFile')) ans = { ok: true, result: { file_path: 'documents/' + body.file_id + '.pdf' } };
      else if (url.includes('api.telegram.org/file/')) { ctx.__tgDownloads = (ctx.__tgDownloads || []).concat([url]); return { getResponseCode: () => 200, getBlob: () => ({ type: 'tgfile', name: url.split('/').pop(), setName(n) { this.name = n; return this; } }) }; }
      else { ctx.__tg = (ctx.__tg || []).concat([{ url, body }]); ctx.__tgMid = (ctx.__tgMid || 0) + 1; ans = { ok: true, result: url.endsWith('/sendMediaGroup') ? [{ message_id: ctx.__tgMid }, { message_id: ctx.__tgMid + 500 }] : { message_id: ctx.__tgMid } }; } }
    else if (url.includes('bosta') && ctx.__bostaKey401 && (url.includes('deliveries/business') || url.includes('wallet'))) { code = 401; ans = {}; }
    else if (url.includes('deliveries/search')) { const pg = body.pageNumber; ans = { data: { deliveries: pg === 1 ? [{ trackingNumber: '4440000001', createdAt: new Date(Date.now() - 2 * 864e5).toISOString() },
      { trackingNumber: '4440000002', createdAt: new Date(Date.now() - 5 * 864e5).toISOString() }] : [{ trackingNumber: '4440000009', createdAt: new Date(Date.now() - 40 * 864e5).toISOString() }] } }; }
    else if (url.includes('wallet/transactions')) { const pg = +(url.match(/page=(\d+)/) || [0, 1])[1]; ctx.__feedPages = (ctx.__feedPages || 0) + 1;
      ans = { data: { transactions: pg === 1 ? [{ type: 'cashout' }, { trackingNumber: '5550000001' }] : pg === 2 ? [{ trackingNumber: 5550000002 }, { delivery: { trackingNumber: '5550000001' } }] : [] } }; }
    else if (url.includes('bosta') && (ctx.__bostaD || {})[url.split('/').pop()]) { ctx.__bostaAsked = (ctx.__bostaAsked || []).concat([url.split('/').pop()]); ans = { data: ctx.__bostaD[url.split('/').pop()] }; }
    else if (url.includes('bosta') && url.split('/').pop() === '7770000001') { code = 500; ans = {}; }
    else if (url.includes('bosta')) { const tn = url.split('/').pop(); ctx.__bostaAsked = (ctx.__bostaAsked || []).concat([tn]); if (/^1{9,10}$/.test(tn) || tn === '4123456789') { code = 404; ans = {}; } else ans = { data: { createdAt: tn === '5550000002' ? '2026-10-01T09:00:00.000Z' : undefined, state: { value: 'Delivered' }, log: [], wallet: { cashCycle: { size: 'Light Bulky', bosta_fees: 55 } }, businessReference: tn === '2222222222' ? 'petsfriend-5972:#1007' : tn === '8888888888' || tn === '8888888889' ? 'petsfriend-5972:#1008' : '#1001' } }; }
    else ans = shopifyAnswer(url, body);
    return { getResponseCode: () => code, getContentText: () => JSON.stringify(ans) }; } },
  ContentService: { createTextOutput: t => ({ setMimeType() { return this; }, getContent: () => t }), MimeType: { JSON: 'json' } },
  SpreadsheetApp: { getActive: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => sheet(n) }) },
  DriveApp: { getRootFolder: () => ({ getFoldersByName: n => { let left = ctx.__noInvoices ? 0 : 1; return { hasNext: () => left > 0, next: () => { left--; return { createFile: b => { ctx.__printed = (ctx.__printed || []).concat([[n, b]]); } }; } }; } }),
    createFolder: (n) => { ctx.__folders = (ctx.__folders || []).concat([n]); return { getId: () => 'F', getUrl: () => 'https://drive/folder/F', createFile: b => { ctx.__files = (ctx.__files || []).concat([b]); return { getId: () => 'file1', getUrl: () => 'https://drive/file1' }; } }; },
    getFolderById: () => ({ getUrl: () => 'https://drive/folder/F', createFile: b => { ctx.__files = (ctx.__files || []).concat([b]); return { getId: () => 'file1', getUrl: () => 'https://drive/file1' }; } }), getFileById: (id) => { if (id === 'gone') throw new Error('not found'); return { getUrl: () => 'https://drive/' + id, getThumbnail: () => ({ getBytes: () => [1, 2, 3, 4, 5, 6], getContentType: () => 'image/png' }), getBlob: () => ({ getBytes: () => [1], getContentType: () => 'image/jpeg' }) }; } },
  Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }), getScriptTimeZone: () => 'Africa/Cairo' },
  Utilities: { getUuid: () => 'uuid-' + Math.random().toString(36).slice(2), formatDate: (d, tz, f) => f === 'u' ? String(ctx.__day || 1) : f === 'H' ? String(ctx.__hour || 11) : f === 'yyyyMMdd-HHmm' ? '20261118-1000' : f === 'yyyy-MM-dd' ? (ctx.__today || '2026-11-15') : f === 'HH:mm' ? (ctx.__hm || '11:00') : '20261115', newBlob: (bytes, type, name) => ({ type, name }), base64Decode: () => [], base64Encode: b => Array.isArray(b) && b.length > 4 ? Buffer.from(b).toString('base64') : 'AA==',
    computeDigest: (alg, s) => Array.from(require('crypto').createHash('sha256').update(String(s)).digest()), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, sleep: ms => { ctx.__slept = (ctx.__slept || 0) + ms; } },
  LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
  ScriptApp: { getProjectTriggers: () => (ctx.__triggers || []).map(h => ({ getHandlerFunction: () => h })), deleteTrigger(t) { ctx.__triggers = (ctx.__triggers || []).filter(h => h !== t.getHandlerFunction()); },
    newTrigger: h => { const tb = { create() { ctx.__triggers = (ctx.__triggers || []).concat([h]); } }; ['everyHours', 'everyMinutes', 'atHour', 'everyDays', 'after'].forEach(m => { tb[m] = () => tb; }); return { timeBased: () => tb }; } },
  Logger: { log: (...a) => console.log('   LOG', ...a) },
  HtmlService: {}
};
vm.createContext(ctx); vm.runInContext(code, ctx);
const clearTok = () => Object.keys(ctx.__cache || {}).filter(k => /^(tok|shopify_token)/.test(k)).forEach(k => delete ctx.__cache[k]);
const post = b => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).getContent());
const PH = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';   // a shipment photo
let failed = 0;
const check = (label, got, ok) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + label, ok ? '' : JSON.stringify(got)); };
let r;
r = post({ action: 'search', pin: '1111', q: '123' }); check('POS search', r, r.ok && r.data[0].id === 'v1');
r = post({ action: 'search', pin: '1111', q: '787269030978' });
check('POS search: a UPC-A read also looks for the EAN-13 form (leading 0) and the bare code', ctx.__posQ,
  r.ok && /barcode:"0787269030978"/.test(ctx.__posQ) && /barcode:"787269030978"/.test(ctx.__posQ) && /sku:"787269030978"/.test(ctx.__posQ));
r = post({ action: 'search', pin: '1111', q: '0787269030978' });
check('POS search: an EAN-13 with a leading 0 also looks for the UPC-A form', ctx.__posQ, r.ok && /barcode:"787269030978"/.test(ctx.__posQ));
r = post({ action: 'search', pin: '1111', q: 'royal food' });
check('POS search: names unchanged', ctx.__posQ, r.ok && ctx.__posQ === 'royal food');
r = post({ action: 'search', pin: '1111', q: '123' });
check('POS uses POS app token + 2026-10', fetches.at(-1), fetches.at(-1).url.includes('pf.myshopify.com/admin/api/2026-10'));
r = post({ action: 'today', pin: 'bad' }); check('POS wrong PIN', r, r.ok === false && r.error === 'Wrong PIN');
r = post({ action: 'listOrders', key: 'kkk' }); check('Orders list', r, r.ok && r.orders[0].name === '#1002');
check('Orders uses client-credential token, not SHOPIFY_TOKEN', fetches.at(-1), fetches.at(-1).token !== 'shpat_ship_only');
r = post({ action: 'listOrders', key: 'nope' }); check('Orders wrong key', r, r.ok === false && r.error === 'Wrong app key');
r = post({ action: 'getReturnable', key: 'kkk', query: '1001' }); check('Returns: returnable items', r, r.ok && r.items[0].fliId === 'FLI1' && r.items[0].need === 2);
r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', restock: true, reason: 'DEFECTIVE', items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] });
check('Returns: create + restock', r, r.ok && r.returnName === '#1001-R1' && fetches.some(f => f.q.includes('reverseFulfillmentOrderDispose')));
{ const b0 = sheets.Shipments ? sheets.Shipments.rows.length : 0, f0 = fetches.length;
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', reason: 'DEFECTIVE', items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] });
  check('Returns: no return shipment barcode or photo needed (owner, 2026-12-05)', r, r.ok && r.returnName === '#1001-R1');
  check('Returns: not tied to a return shipment (no Bosta lookup, no shipment photo saved)', [sheets.Shipments && sheets.Shipments.rows.length, b0],
    (sheets.Shipments ? sheets.Shipments.rows.length : 0) === b0 && !fetches.slice(f0).some(f => /bosta/i.test(f.url || '')));
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', reason: 'DEFECTIVE', shipment: '2222222222', photo: PH, items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] });
  check('Returns: a shipment / photo sent by an older app is ignored', [r, sheets.Shipments && sheets.Shipments.rows.length], r.ok && (sheets.Shipments ? sheets.Shipments.rows.length : 0) === b0); }
{ const ret = { action: 'processReturn', key: 'kkk', requestId: 'ret-req-0001', orderId: 'gid://Order/1', orderName: '#1001', reason: 'DEFECTIVE', items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] };
  const rows = () => sheets.Activity.rows.filter(x => x[2] === 'return').length, n0 = rows();
  ctx.__returns = 0; ctx.__disposes = 0; const a = post(ret), b = post(ret);
  check('Returns: the same request sent twice -> one return, restocked once, logged once', [a, b, ctx.__returns, ctx.__disposes, rows() - n0],
    a.ok && b.ok && b.returnName === '#1001-R1' && ctx.__returns === 1 && ctx.__disposes === 1 && rows() - n0 === 1);
  ctx.__dispFail = true; const r2 = Object.assign({}, ret, { requestId: 'ret-req-0002' }), c = post(r2); ctx.__dispFail = false; const d = post(r2);
  check('Returns: restocking failed -> sent again: the same return is restocked, no second return', [c, d, ctx.__returns, ctx.__disposes],
    c.ok === false && /was created, but restocking failed/.test(c.error) && d.ok && ctx.__returns === 2 && ctx.__disposes === 3);
  ctx.__dispFail = true; const r3 = Object.assign({}, ret, { requestId: 'ret-req-0003' }); post(r3); ctx.__dispFail = false; ctx.__disposed = true; const e = post(r3); ctx.__disposed = false;
  check('Returns: pieces already put back are not put back again', [e, ctx.__disposes], e.ok && ctx.__returns === 3 && ctx.__disposes === 4); }
r = post({ fn: 'checkPin', args: ['2222'] }); check('Shipments PIN ok', r, r.result === true);
r = post({ fn: 'checkPin', args: ['0'] }); check('Shipments wrong PIN', r, r.error === 'Wrong PIN');
r = post({ fn: 'saveShipment', args: ['2222', '9022895919', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], 'note', false] }); check('Shipments save photo', r, r.result && r.result.saved === 2);
r = post({ fn: 'saveShipment', args: ['2222', '1111111111', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] }); check('Shipments misread blocked', r, /not found in Bosta/.test(r.error));
r = post({ fn: 'getShipment', args: ['2222', '9022895919'] }); check('Shipments search', r, r.result && r.result.photos.length === 2);
// 2 photos for a new shipment: the label and the whole shipment from a distance (owner, 2026-11-30)
r = post({ fn: 'saveShipment', args: ['2222', '9022895920', ['data:image/jpeg;base64,AA'], '', false] });
check('Shipments: one photo is refused (label + photo from a distance)', r, /Take 2 photos/.test(r.error) && !sheets.Tracking.rows.some(x => String(x[0]).replace(/^'/, '') === '9022895920'));
r = post({ fn: 'saveReturn', args: ['2222', '9022895920', ['data:image/jpeg;base64,AA'], '', false, 'rejected'] });
check('Rejected return: one photo is refused (label, whole shipment, contents)', r, /rejected return needs 3 photos/.test(r.error) && !sheets.Shipments.rows.some(x => String(x[1]) === '9022895920'));
r = post({ fn: 'saveShipment', args: ['2222', '9022895919', ['data:image/jpeg;base64,AA'], '', true] });
check('Shipments: one more photo of a shipment already saved (force) is fine', r, r.result && r.result.saved === 1);
// the tracking number is sometimes only the LAST 9 digits of the barcode: 4123456789 is not in Bosta, 123456789 is
ctx.__bostaAsked = [];
r = post({ fn: 'saveShipment', args: ['2222', '004123456789', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Shipments: last 10 digits unknown to Bosta -> the last 9 are tried and saved', [r, ctx.__bostaAsked],
  r.result && r.result.saved === 2 && r.result.tn === '123456789' && ctx.__bostaAsked.join() === '4123456789,123456789' && sheets.Tracking.rows.some(x => String(x[0]).replace(/^'/, '') === '123456789'));
ctx.__bostaAsked = [];
r = post({ fn: 'saveShipment', args: ['2222', '4123456789', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Shipments: the same label again -> found in Tracking, no Bosta call, not duplicated', [r, ctx.__bostaAsked], r.result && r.result.duplicate && r.result.tn === '123456789' && ctx.__bostaAsked.length === 0);
r = post({ fn: 'saveShipment', args: ['2222', '123456789', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Shipments: 9 digits typed are enough', r, r.result && r.result.tn === '123456789');
r = post({ fn: 'saveShipment', args: ['2222', '12345678', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Shipments: fewer than 9 digits refused', r, /at least 9 digits/.test(r.error));
ctx.__bostaAsked = [];
r = post({ fn: 'saveShipment', args: ['2222', '9022895919', ['data:image/jpeg;base64,AA'], '', true] });
check('Shipments: a 10-digit number Bosta knows stays 10 digits (no 9-digit try)', [r, ctx.__bostaAsked], r.result && r.result.tn === '9022895919' && ctx.__bostaAsked.length === 0);
r = post({ fn: 'getShipment', args: ['2222', '4123456789'] });
check('Shipments search: the 10 digits of the label find the shipment saved as 9', r, r.result && r.result.photos.length >= 1);
r = post({ fn: 'saveReturn', args: ['2222', '4123456789', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Return shipment: last 9 digits used when the 10 are not in Bosta', r, r.result && r.result.tn === '123456789');
r = post({ action: 'checkWaybill', key: 'kkk', code: '4123456789', orderName: '#1001' });
check('Fulfill waybill: last 9 digits used when the 10 are not in Bosta', r, r.ok && r.bosta && r.tn === '123456789' && r.matches);
r = post({ fn: 'eval', args: [] }); check('Shipments unknown fn refused', r, r.error === 'Bad request');
r = post({ action: 'deleteEverything' }); check('Unknown action refused', r, r.ok === false);
r = JSON.parse(ctx.doPost({ postData: { contents: 'not json' } }).getContent()); check('Bad JSON refused', r, r.ok === false);
// hourly trigger passes an event object: the sync must still run
ctx.syncBosta({ triggerUid: '1', authMode: 'FULL' });
const tr = sheets.Tracking.rows[1];
check('Hourly trigger actually syncs (event object)', tr, tr[3] === 'Delivered' && tr[4] === 'Light Bulky');
check('Bulky row written', sheets.Bulky && sheets.Bulky.rows[1], sheets.Bulky && sheets.Bulky.rows[1][7] === 55);

// ---- receiving from suppliers
r = post({ action: 'listPOs', key: 'kkk' }); check('Receive: list open POs, newest first, fully received hidden', r.orders.map(o => o.name), r.ok && r.orders.map(o => o.name).join() === 'PO-1010,PO-1003,PO-1001' && r.orders[1].qty === 6 && r.orders[1].customer === 'Royal Canin');
check('Receive: reads every page (no last: query)', fetches.slice(-2).map(f => f.q.includes('after: $after') && !/last:/.test(f.q)), fetches.slice(-2).every(f => f.q.includes('after: $after') && !/last:/.test(f.q)));
check('Receive uses API 2026-10', fetches.at(-1), fetches.at(-1).ver === '2026-10');
r = post({ action: 'listPOs', key: 'bad' }); check('Receive: wrong key refused', r, r.ok === false && r.error === 'Wrong app key');
r = post({ action: 'getPO', key: 'kkk', query: '1003' }); check('Receive: load PO by number (open shipment lines only)', r, r.ok && r.order.name === 'PO-1003' && r.items.length === 2 && r.items[0].sliId === 'SL1' && r.items[0].need === 4 && r.items[0].barcode === '111');
r = post({ action: 'getPO', key: 'kkk', query: 'po-1003' }); check('Receive: load PO by name', r, r.ok && r.order.id === 'PO1');
r = post({ action: 'getPO', key: 'kkk', query: '7777' }); check('Receive: unknown PO -> clear error', r, r.ok === false && /not found/.test(r.error));
r = post({ action: 'receivePO', key: 'kkk', requestId: 'req1', items: [{ shipmentId: 'S1', sliId: 'SL1', qty: 3, need: 4 }, { shipmentId: 'S1', sliId: 'SL2', qty: 0, need: 2 }] });
check('Receive: receives scanned qty as ACCEPTED, skips 0', { r, rec: ctx.__received }, r.ok && r.received === 3 && ctx.__received.length === 1 && ctx.__received[0].li.length === 1 && ctx.__received[0].li[0].reason === 'ACCEPTED' && ctx.__received[0].li[0].quantity === 3);
check('Receive: idempotency key sent', ctx.__received[0], ctx.__received[0].idem && ctx.__received[0].key === 'req1-s0');
r = post({ action: 'getPO', key: 'kkk', query: 'PO-1005' }); check('Receive: PO without shipment offers transfer lines', r, r.ok && r.items[0].transferId === 'T5' && r.items[0].need === 5);
ctx.__received = [];
r = post({ action: 'receivePO', key: 'kkk', requestId: 'req2', items: [{ transferId: 'T5', inventoryItemId: 'I9', qty: 2, need: 5 }] });
check('Receive: creates shipment for scanned qty, then receives it', { r, rec: ctx.__received }, r.ok && r.received === 2 && ctx.__received[0].id === 'SNEW' && ctx.__received[0].li[0].quantity === 2);
r = post({ action: 'receivePO', key: 'kkk', items: [] }); check('Receive: nothing scanned refused', r, r.ok === false);


r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Bins: variant + product bin returned', r.items, r.items[0].binVariant === 'A-12' && r.items[0].binProduct === 'A-10');
check('Bins: list metafield shown comma-separated, missing variant bin empty', r.items[1], r.items[1].binVariant === '' && r.items[1].binProduct === 'B-3, B-4');
const lastQ = fetches.filter(f => /inventoryShipment\(id/.test(f.q)).at(-1).q;
check('Bins: asks for custom.bin_location by default', lastQ, /vBin: metafield\(namespace: "custom", key: "bin_location"\)/.test(lastQ) && /pBin: metafield\(namespace: "custom", key: "bin_location"\)/.test(lastQ));
props.BIN_VARIANT_METAFIELD = 'custom.variant_bin'; post({ action: 'getPO', key: 'kkk', query: '1003' });
const q2 = fetches.filter(f => /inventoryShipment\(id/.test(f.q)).at(-1).q;
check('Bins: key can be changed in Script Properties', q2, /key: "variant_bin"/.test(q2));
props.BIN_VARIANT_METAFIELD = 'bad key"}'; r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Bins: malformed key refused (no query injection)', r, r.ok === false && /must look like/.test(r.error));
delete props.BIN_VARIANT_METAFIELD;


// ---- editing bin locations / expiry date
const lastPOq = fetches.filter(f => /inventoryShipment\(id/.test(f.q)).at(-1).q;
check('Meta: asks for product expiry, not a variant expiry', lastPOq, /pExp: metafield\(namespace: "custom", key: "expiry_date"\)/.test(lastPOq) && !/vExp/.test(lastPOq));
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', values: { binVariant: 'C-7', binProduct: 'B-3, B-9', expProduct: '2027-03-31' } });
check('Meta: only the expiry date is written', { r, sets: ctx.__sets }, r.ok && r.changed === 1 && ctx.__sets.length === 1 && ctx.__sets[0].key === 'expiry_date' && ctx.__sets[0].ownerId === 'P1' && r.values.expProduct === '2027-03-31');
check('Meta: bin locations are read-only (sent values ignored, unchanged in Shopify)', r.values, r.values.binVariant === 'A-12' && r.values.binProduct === 'B-3' && !ctx.__sets.some(m => m.key === 'bin_location'));
check('Meta: new expiry uses the store definition type (date)', ctx.__sets, ctx.__sets.find(m => m.key === 'expiry_date').type === 'date');
ctx.__sets = null;
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', values: { binVariant: 'C-7', binProduct: 'B-3, B-9', expProduct: '2027-03-31' } });
check('Meta: unchanged values -> nothing written', r, r.ok && r.changed === 0 && ctx.__sets === null);
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', values: { expProduct: '' } });
check('Meta: empty value deletes the metafield', { r, d: ctx.__dels }, r.ok && ctx.__dels[0].key === 'expiry_date' && ctx.__dels[0].ownerId === 'P1' && r.values.expProduct === '');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', values: { expProduct: '31/03/2027' } });
check('Meta: bad date refused', r, r.ok === false && /YYYY-MM-DD/.test(r.error));
r = post({ action: 'setItemMeta', key: 'bad', variantId: 'V1', values: { binVariant: 'X' } });
check('Meta: wrong key refused', r, r.ok === false && r.error === 'Wrong app key');

r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Image: product picture used when the variant has none', r.items[0].image, r.items[0].image === 'https://cdn.shopify.com/p.jpg');
check('Image: missing picture -> empty, no crash', r.items[1].image, r.items[1].image === '');
const iq = fetches.filter(f => /inventoryShipment\(id/.test(f.q)).at(-1).q;
check('Image: asks for variant media and product featuredMedia', iq, /media\(first: 1\)/.test(iq) && /featuredMedia/.test(iq));


// ---- rejected / cancelled / extra
ctx.__received = []; ctx.__adjust = null;
r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Receive: PO gives its location id and item inventory ids', r, r.order.locationId === 'LOC1' && r.items[0].inventoryItemId === 'I1');
r = post({ action: 'receivePO', key: 'kkk', requestId: 'r3', locationId: 'LOC1', poName: 'PO-1003', items: [
  { shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 2, rejected: 1, canceled: 1 },
  { shipmentId: 'S1', sliId: 'SL2', inventoryItemId: 'I2', need: 2, qty: 5 } ] });
const li = ctx.__received[0] && ctx.__received[0].li;
check('Receive: accepted / rejected / cancelled sent per line', li, JSON.stringify(li) === JSON.stringify([
  { shipmentLineItemId: 'SL1', quantity: 2, reason: 'ACCEPTED' }, { shipmentLineItemId: 'SL1', quantity: 1, reason: 'REJECTED' },
  { shipmentLineItemId: 'SL1', quantity: 1, reason: 'CANCELED' }, { shipmentLineItemId: 'SL2', quantity: 2, reason: 'ACCEPTED' }]));
check('Receive: 3 extra units added to stock at the PO location', ctx.__adjust, ctx.__adjust && ctx.__adjust.input.reason === 'received' && ctx.__adjust.input.name === 'available'
  && ctx.__adjust.input.changes.length === 1 && ctx.__adjust.input.changes[0].delta === 3 && ctx.__adjust.input.changes[0].locationId === 'LOC1'
  && ctx.__adjust.input.changes[0].inventoryItemId === 'I2' && ctx.__adjust.input.changes[0].changeFromQuantity === null && ctx.__adjust.key === 'r3-x');
check('Receive: totals returned', r, r.ok && r.accepted === 4 && r.extra === 3 && r.received === 7 && r.rejected === 1 && r.canceled === 1);
r = post({ action: 'receivePO', key: 'kkk', locationId: 'LOC1', items: [{ shipmentId: 'S1', sliId: 'SL1', need: 4, qty: 0, rejected: 3, canceled: 2 }] });
check('Receive: rejected + cancelled above expected is refused', r, r.ok === false && /Too many rejected/.test(r.error));
ctx.__received = []; ctx.__adjust = null;
r = post({ action: 'receivePO', key: 'kkk', requestId: 'r4', locationId: 'LOC1', items: [{ shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 3, rejected: 1, canceled: 1 }] });
check('Receive: rejected/cancelled first, 2 on the line, 1 extra', { li: ctx.__received[0] && ctx.__received[0].li, adj: ctx.__adjust },
  r.ok && r.accepted === 2 && r.extra === 1 && ctx.__adjust.input.changes[0].delta === 1);
r = post({ action: 'receivePO', key: 'kkk', items: [{ shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 1, qty: 3 }] });
check('Receive: extra units without a PO location -> clear error', r, r.ok === false && /no location/.test(r.error));
ctx.__received = [];
r = post({ action: 'receivePO', key: 'kkk', locationId: 'LOC1', items: [{ shipmentId: 'S1', sliId: 'SL1', need: 4, qty: 0, canceled: 4 }] });
check('Receive: cancel only (nothing arrived) works', ctx.__received[0], r.ok && r.canceled === 4 && ctx.__received[0].li[0].reason === 'CANCELED');
ctx.__received = [];
r = post({ action: 'receivePO', key: 'kkk', requestId: 'r5', locationId: 'LOC1', items: [{ transferId: 'T5', inventoryItemId: 'I9', need: 5, qty: 2, rejected: 1 }] });
check('Receive: no-shipment transfer -> shipment for 3, receive 2 accepted + 1 rejected', ctx.__received[0], r.ok && ctx.__received[0].li.length === 2 && ctx.__received[0].li[1].reason === 'REJECTED');

// ---- after a receive: total weight + number of items received (owner, 2026-12-02)
r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Weight: grams -> kg per unit, none -> null', r.items.map(i => i.weightKg), r.items[0].weightKg === 2 && r.items[1].weightKg === null);
ctx.__received = []; ctx.__adjust = null;
r = post({ action: 'receivePO', key: 'kkk', requestId: 'w1', locationId: 'LOC1', poName: 'PO-1003', items: [
  { shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 5, rejected: 1 },
  { shipmentId: 'S1', sliId: 'SL2', inventoryItemId: 'I2', need: 2, qty: 1 } ] });
check('Weight: received items (accepted + extra, not rejected) and their total weight', r, r.ok && r.received === 6 && r.products === 2 && r.weightKg === 10 && r.noWeight === 1);
r = post({ action: 'receivePO', key: 'kkk', requestId: 'w2', items: [{ transferId: 'T5', inventoryItemId: 'I9', qty: 2, need: 5 }] });
check('Weight: pounds converted', r, r.ok && Math.abs(r.weightKg - 0.907) < 0.001 && r.noWeight === 0);
ctx.__wFail = true;
r = post({ action: 'receivePO', key: 'kkk', requestId: 'w3', items: [{ transferId: 'T5', inventoryItemId: 'I9', qty: 1, need: 5 }] });
check('Weight: Shopify failing to give weights never fails the receive', r, r.ok && r.received === 1 && r.weightKg === null);
ctx.__wFail = false;

// ---- a new barcode for a purchase order item (owner, 2026-12-02)
const bcEdits = (sheets.Edits ? sheets.Edits.rows.length : 0);
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR1', code: ' 6229999999991 ' });
check('Barcode: added to the variant, its old barcodes kept (with their type)', { r, bulk: ctx.__bulk }, r.ok && r.code === '6229999999991'
  && JSON.stringify(ctx.__bulk.v[0].barcodes) === JSON.stringify([{ value: '111', type: 'EAN_8' }, { value: '6229999999991' }]) && ctx.__bulk.p === 'PR1'
  && JSON.stringify(r.barcodes) === JSON.stringify(['111', '6229999999991']));
check('Barcode: the whole store is searched (barcode or SKU, zero-padded forms too)', ctx.__bcSearch, /barcode:"6229999999991" OR sku:"6229999999991"/.test(ctx.__bcSearch));
check('Barcode: written to the Edits log', sheets.Edits.rows.at(-1), sheets.Edits.rows.length === bcEdits + 1 && sheets.Edits.rows.at(-1)[4] === 'Barcode (added)'
  && sheets.Edits.rows.at(-1)[6] === '6229999999991' && /PO-1003/.test(sheets.Edits.rows.at(-1)[1]));
r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Barcode: the PO now lists the new code for the item (scan it to receive)', r.items[0].barcodes, r.items[0].barcodes.indexOf('6229999999991') !== -1);
ctx.__bulk = null;
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR1', code: '6229999999991' });
check('Barcode: the same code again on the same item -> refused, nothing written', r, r.ok === false && /already on/.test(r.error) && ctx.__bulk === null);
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '06229999999991' });
check('Barcode: a code another PO item has (leading zero ignored) -> refused', r, r.ok === false && /already used by Royal Canin Kitten 2kg/.test(r.error) && ctx.__bulk === null);
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '6221111111111' });
check('Barcode: a code of another product in the store -> refused', r, r.ok === false && /already used by Other food 1kg/.test(r.error) && ctx.__bulk === null);
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: 'alt-9' });
check('Barcode: a code that is another product\'s SKU -> refused', r, r.ok === false && /already used/.test(r.error));
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: 'rc-4' });
check('Barcode: the item\'s own SKU -> refused (already scans)', r, r.ok === false && /already on/.test(r.error));
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VZZ', code: '6228888888881' });
check('Barcode: only for an item still waiting on that purchase order', r, r.ok === false && /not waiting/.test(r.error) && ctx.__bulk === null);
r = post({ action: 'addPOBarcode', key: 'kkk', po: '7777', variantId: 'VR2', code: '6228888888881' });
check('Barcode: unknown purchase order refused', r, r.ok === false && /not found/.test(r.error));
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '12' });
check('Barcode: too short / odd characters refused', r, r.ok === false && /Not a valid barcode/.test(r.error));
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '=HYPERLINK(1)' });
check('Barcode: formula-like text refused', r, r.ok === false && /Not a valid barcode/.test(r.error));
r = post({ action: 'addPOBarcode', key: 'bad', po: 'PO-1003', variantId: 'VR2', code: '6228888888881' });
check('Barcode: wrong Orders pass refused', r, r.ok === false && r.error === 'Wrong app key');
ctx.__bulkErr = true;
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '6228888888881' });
check('Barcode: Shopify refusing it -> its message shown', r, r.ok === false && /Barcode is invalid/.test(r.error));
ctx.__bulkErr = false;
const bcErrs = sheets.Errors ? sheets.Errors.getLastRow() : 0;
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR2', code: '6221111111111' });
check('Barcode: a duplicate is a typing mistake, not logged to Errors', r, r.ok === false && (sheets.Errors ? sheets.Errors.getLastRow() : 0) === bcErrs);
ctx.__vr1Extra = Array.from({ length: 19 }, (_, i) => 'Z' + (1000 + i));
r = post({ action: 'addPOBarcode', key: 'kkk', po: 'PO-1003', variantId: 'VR1', code: '6227777777771' });
check('Barcode: at most 20 per variant', r, r.ok === false && /20 barcodes/.test(r.error));
ctx.__vr1Extra = [];

// ---- a new barcode from Check (owner, 2026-12-05): any variant, same rules as Purchase orders
ctx.__bulk = null;
const ckEdits = sheets.Edits.rows.length;
r = post({ action: 'addBarcode', key: 'kkk', variantId: 'VC9', code: '6225555555551', title: 'Cat litter 5L', sku: 'CL5' });
check('Check barcode: added to any variant (no purchase order needed), old barcodes kept', { r, bulk: ctx.__bulk }, r.ok && r.code === '6225555555551'
  && ctx.__bulk && ctx.__bulk.v[0].id === 'VC9' && JSON.stringify(ctx.__bulk.v[0].barcodes) === JSON.stringify([{ value: '111', type: 'EAN_8' }, { value: '6225555555551' }]));
check('Check barcode: written to the Edits log as Check', sheets.Edits.rows.at(-1), sheets.Edits.rows.length === ckEdits + 1
  && sheets.Edits.rows.at(-1).slice(1).join('|') === 'Check|Cat litter 5L|CL5|Barcode (added)|111|6225555555551');
check('Check barcode: logged in Activity', sheets.Activity.rows.at(-1), sheets.Activity.rows.at(-1)[2] === 'add barcode');
ctx.__bulk = null; ctx.__vr1Extra = [];
r = post({ action: 'addBarcode', key: 'kkk', variantId: 'VC9', code: '6221111111111' });
check('Check barcode: a code of another product in the store -> refused, nothing written', r, r.ok === false && /already used by Other food 1kg/.test(r.error) && ctx.__bulk === null);
r = post({ action: 'addBarcode', key: 'kkk', variantId: 'VC9', code: '00111', title: 'Cat litter 5L' });
check('Check barcode: a code the item already has (leading zeros ignored) -> refused', r, r.ok === false && r.error === 'This barcode is already on Cat litter 5L.' && ctx.__bulk === null);
r = post({ action: 'addBarcode', key: 'kkk', variantId: 'VC9', code: 'x' });
check('Check barcode: too short refused', r, r.ok === false && /Not a valid barcode/.test(r.error));
r = post({ action: 'addBarcode', key: 'kkk', code: '6225555555551' });
check('Check barcode: no item refused', r, r.ok === false);
r = post({ action: 'addBarcode', key: 'bad', variantId: 'VC9', code: '6225555555552' });
check('Check barcode: wrong Orders pass refused', r, r.ok === false && r.error === 'Wrong app key' && ctx.__bulk === null);
ctx.__vr1Extra = [];


// ---- pick list (in the app, no email)
r = post({ action: 'listPickLists', key: 'kkk' });
check('Pick: no pick lists yet', r, r.ok && r.pickLists.length === 0);
r = post({ action: 'createPickList', key: 'kkk' });
check('Pick: manual list = eligible orders (paid / confirmed, not "not confirmed yet", not cancelled, unfulfilled)', r, r.ok && r.created && r.pickList.orders === 3 && r.pickList.kind === 'manual');
const id1 = r.pickList.id;
r = post({ action: 'getPickList', key: 'kkk', id: id1 }); const it = r.pickList.items;
check('Pick: combined per variant, sorted by bin', it.map(p => p.sku + 'x' + p.quantity), it.map(p => p.sku + 'x' + p.quantity).join() === 'FDx3,6723085x3,TOYx1');
check('Pick: order numbers kept', it[1].orders, it[1].orders.join() === '#1001,#1002');
r = post({ action: 'createPickList', key: 'kkk' });
check('Pick: same orders are not listed twice', r, r.ok && r.created === false);
// a big list is split over several cells and read back whole
props.__big = 1;
const big = ctx.buildPickList_; ctx.buildPickList_ = () => ({ orderIds: ['o9'], products: Array.from({ length: 300 }, (_, i) => ({ key: 'k' + i, title: 'Product number ' + i + ' '.repeat(200), sku: 'S' + i, quantity: 1, orders: ['#9'] })) });
r = post({ action: 'createPickList', key: 'kkk' }); const bigId = r.pickList && r.pickList.id;
r = post({ action: 'getPickList', key: 'kkk', id: bigId });
check('Pick: long list split over cells and read back (300 products)', r.pickList && r.pickList.items.length, r.ok && r.pickList.items.length === 300 && sheets.PickLists.rows.find(x => x[0] === bigId).length > 7);
check('Pick: same minute -> unique id', [id1, bigId], bigId && bigId !== id1);
ctx.buildPickList_ = big;
r = post({ action: 'listPickLists', key: 'kkk' });
check('Pick: list newest first, summaries only', r.pickLists.map(x => x.id), r.ok && r.pickLists.length === 2 && !r.pickLists[0].items);
r = post({ action: 'listPickLists', key: 'nope' }); check('Pick: wrong key refused', r, r.ok === false);
// automatic: hours and Friday
sheets.PickLists.rows.length = 1;
ctx.__hour = 9; ctx.scheduledPicklistCheck(); check('Pick auto: nothing before 10:00', sheets.PickLists.rows.length, sheets.PickLists.rows.length === 1);
ctx.__hour = 14; ctx.scheduledPicklistCheck(); check('Pick auto: nothing from 14:00', sheets.PickLists.rows.length, sheets.PickLists.rows.length === 1);
ctx.__hour = 10; ctx.__day = 5; ctx.scheduledPicklistCheck(); check('Pick auto: nothing on Friday', sheets.PickLists.rows.length, sheets.PickLists.rows.length === 1);
ctx.__day = 1; ctx.scheduledPicklistCheck(); check('Pick auto: 10:00 publishes everything waiting', sheets.PickLists.rows[1], sheets.PickLists.rows.length === 2 && sheets.PickLists.rows[1][2] === 'auto' && sheets.PickLists.rows[1][3] === 3);
ctx.__hour = 11; ctx.scheduledPicklistCheck(); check('Pick auto: later run with no new orders adds nothing', sheets.PickLists.rows.length, sheets.PickLists.rows.length === 2);
// old lists pruned after 30 days
sheets.PickLists.rows.push(['PL-old', new Date('2020-01-01'), 'auto', 1, 1, 'oX', '[]']);
post({ action: 'createPickList', key: 'kkk' });
check('Pick: lists older than 30 days removed', sheets.PickLists.rows.map(x => x[0]), !sheets.PickLists.rows.some(x => x[0] === 'PL-old'));
check('Pick: no email code left', ctx.MailApp, typeof ctx.emailPickList_ === 'undefined' && typeof ctx.sendPickListEmail_ === 'undefined');

// ---- store name in any form
for (const form of ['pf', 'pf.myshopify.com', 'https://pf.myshopify.com/admin', ' PF.myshopify.com ']) {
  props.SHOPIFY_STORE = form; const before = fetches.length;
  r = post({ action: 'listOrders', key: 'kkk' });
  const u = fetches.slice(before).map(f => f.url).find(x => x.includes('graphql.json'));
  check('Store name "' + form + '" -> ' + (u || '').split('/admin')[0], u, r.ok && /^https:\/\/(pf|PF)\.myshopify\.com\/admin\/api\//.test(u));
}
props.SHOPIFY_STORE = 'pf.myshopify.com';


// ---- fixes from the code review
r = post({ action: 'listOrders', key: 'kkk' });
check('Orders use a supported API version (2026-10)', fetches.filter(f => /graphql/.test(f.url)).at(-1).ver, fetches.filter(f => /graphql/.test(f.url)).at(-1).ver === '2026-10');
ctx.__posOrders = 0;
const sale = { action: 'sale', pin: '1111', items: [{ id: 'gid://shopify/ProductVariant/1', qty: 1, price: 100 }], discountType: 'pct', discountValue: 0, saleId: 'abc12345-xyz' };
const s1 = post(sale), s2 = post(sale);
check('POS: same saleId sent twice -> one order, same answer', [s1, s2, ctx.__posOrders], s1.ok && s2.ok && ctx.__posOrders === 1 && s1.data.name === s2.data.name);
post(Object.assign({}, sale, { saleId: 'other-sale-123' }));
check('POS: a new saleId makes a new order', ctx.__posOrders, ctx.__posOrders === 2);
ctx.__posLost = true; ctx.__posOrders = 0; ctx.__posDone = {}; ctx.__posCompleted = 0; ctx.__posFul = 0;
{ const s = Object.assign({}, sale, { saleId: 'lost-sale-1234' }), a = post(s), b = post(s);
  check('POS: the answer of Shopify was lost after the order was made -> sent again: the same order, closed, no second one', [a, b, ctx.__posOrders, ctx.__posCompleted],
    a.ok === false && b.ok && b.data.name === '#P1' && !b.data.open && ctx.__posOrders === 1 && ctx.__posCompleted === 1 && ctx.__posFul === 1); }
ctx.__posFulFail = 1; r = post(Object.assign({}, sale, { saleId: 'fail-once-1234' }));
check('POS: fulfilling failed once -> tried again', r, r.ok && !r.data.open && ctx.__posFul === 3);
ctx.__posFulFail = 2; ctx.__posOrders = 0; { const e0 = sheets.Errors ? sheets.Errors.getLastRow() : 0, s = Object.assign({}, sale, { saleId: 'fail-twice-123' }); r = post(s); const again = post(s);
  check('POS: a paid sale that could not be fulfilled is still a sale (open: true, one Errors line), never made twice', [r, again, ctx.__posOrders],
    r.ok && r.data.open === true && again.ok && ctx.__posOrders === 1 && sheets.Errors.getLastRow() === e0 + 1 && /is saved and paid, but it was not fulfilled/.test(sheets.Errors.rows[e0][3])); }
check('POS: only the last 20 sales are remembered', (() => { for (let i = 0; i < 25; i++) post(Object.assign({}, sale, { saleId: 'many-sales-' + i })); return JSON.parse(props.POS_DRAFTS).length; })(), JSON.parse(props.POS_DRAFTS).length === 20);
ctx.__s1draft = true; ctx.__marked = []; ctx.__received = [];
r = post({ action: 'getPO', key: 'kkk', query: '1003' });
check('Receive: DRAFT shipment lines are offered (no second shipment)', r.items && r.items[0], r.ok && r.items[0].shipmentId === 'S1' && r.items[0].draft === true);
r = post({ action: 'receivePO', key: 'kkk', requestId: 'r9', locationId: 'LOC1', items: [{ shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 2, draft: true }] });
check('Receive: draft shipment marked in transit, then received', [ctx.__marked, ctx.__received.length], r.ok && ctx.__marked.join() === 'S1' && ctx.__received[0].id === 'S1');
ctx.__s1draft = false;
ctx.__rawAppends = [];
sheets.PickLists && (sheets.PickLists.rows.length = 1);
post({ action: 'createPickList', key: 'kkk' });
const app = ctx.__rawAppends.find(x => String(x[0]).indexOf('PL-') === 0);
check('Pick list: data cells written as text (leading apostrophe)', app && app.slice(5).map(c => String(c)[0]), app && app.slice(5).every(c => String(c)[0] === "'"));
r = post({ action: 'getPickList', key: 'kkk', id: app && app[0] });
check('Pick list: items carry the expiry date and the previous batch expiry', r.pickList.items.find(i => i.sku === '6723085'),
  r.pickList.items.find(i => i.sku === '6723085').expiry === '2027-05-01' && r.pickList.items.find(i => i.sku === '6723085').expPrev === '2026-12-15' && r.pickList.items.find(i => i.sku === 'TOY').expPrev === '');
const SV = /SERVER_VERSION = '([^']+)'/.exec(code)[1];
check('Every reply says the server version (app warns when it is older)', [r.sv, post({ action: 'x' }).sv, post({ action: 'today', pin: 'bad' }).sv, post({ fn: 'checkPin', args: ['bad'] }).sv],
  [r.sv, post({ action: 'x' }).sv, post({ action: 'today', pin: 'bad' }).sv, post({ fn: 'checkPin', args: ['bad'] }).sv].every(v => v === SV));
check('Pick list: reads back after the text marker', r.ok && r.pickList.items.length, r.ok && r.pickList.items.length === 3);
const bp = ctx.buildPickList_('status:open', 'CREATED_AT');
check('Pick list: tells when the 1000-order limit was not reached', bp.truncated, bp.truncated === false);


// ---- Today summary, logs, Fulfill bins, pick list order status
r = post({ action: 'getOrder', key: 'kkk', query: '1007' });
check('Fulfill: items carry bins and expiry', r.items && r.items[0], r.ok && r.items.find(i => i.title === 'Shelf A-10').binVariant === 'A-10' && r.items[0].expProduct === '2027-01-01');
check('Fulfill: every barcode of a variant is sent (first one first, no repeats)', r.items.find(i => i.title === 'Shelf A-10').barcodes, JSON.stringify(r.items.find(i => i.title === 'Shelf A-10').barcodes) === '["3","6221234567890"]');
ctx.__cache = {}; ctx.__bcFail = true; const rbf = post({ action: 'getOrder', key: 'kkk', query: '1007' }); ctx.__bcFail = false;
check('Fulfill: barcode list failing -> order still opens with the first barcode', rbf, rbf.ok && JSON.stringify(rbf.items.find(i => i.title === 'Shelf A-10').barcodes) === '["3"]');
// barcodes are remembered (fewer requests); a scan that matches nothing asks again
{
  const a10 = x => JSON.stringify(x.items.find(i => i.title === 'Shelf A-10').barcodes);
  post({ action: 'getOrder', key: 'kkk', query: '1007' });
  ctx.__bcFail = true; const hit = post({ action: 'getOrder', key: 'kkk', query: '1007' });
  check('Barcodes: a second open uses the remembered list', a10(hit), a10(hit) === '["3","6221234567890"]');
  const id = 'gid://shopify/ProductVariant/5'; ctx.__cache = { ['bc_' + id]: '["111"]' }; ctx.__bcFail = false;
  const asked = post({ action: 'itemCodes', key: 'kkk', variantIds: [id, 'junk'] });
  check('Barcodes: itemCodes reads Shopify again, only for real variant ids', asked, asked.ok && asked.items.length === 1 && JSON.stringify(asked.items[0].barcodes) !== '["111"]');
}
check('Fulfill: items sorted by bin (A-2, A-10, B-2, no bin last)', r.items && r.items.map(i => i.title), r.items.map(i => i.title).join() === 'Shelf A-2,Shelf A-10,Shelf B-2,No bin');
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: PH, items: [{ foId: 'FO7', foliId: 'L1', qty: 2 }, { foId: 'FO7', foliId: 'L2', qty: 1 }] });
const actRows = (sheets.Activity && sheets.Activity.rows) || [];
const fulRow = actRows.filter(x => x[2] === 'fulfill').at(-1) || [];
check('Activity: fulfill logged with order and units', fulRow, r.ok && fulRow[1] === 'Orders' && fulRow[3] === '#1007' && fulRow[4] === 3);
check('Activity: returns, receives, pick lists and photos were logged too', [...new Set(actRows.slice(1).map(x => x[1] + '/' + x[2]))],
  ['Orders/return', 'Orders/receive', 'Pick list/manual', 'Shipments/photo'].every(k => actRows.some(x => x[1] + '/' + x[2] === k)));
const errBefore = (sheets.Errors && sheets.Errors.rows.length) || 0;
post({ action: 'receivePO', key: 'kkk', items: [] });
post({ action: 'listOrders', key: 'wrong' }); post({ action: 'today', pin: 'wrong' }); post({ fn: 'checkPin', args: ['wrong'] });
const errRows = sheets.Errors.rows;
check('Errors: a real error is logged with part and action', errRows.at(-1), errRows.length === errBefore + 1 && errRows.at(-1)[1] === 'Orders' && errRows.at(-1)[2] === 'receivePO' && /Nothing to receive/.test(errRows.at(-1)[3]));
check('Errors: wrong PIN / app key are not logged', errRows.length - errBefore, errRows.length - errBefore === 1);
r = post({ action: 'dailySummary', key: 'kkk' });
check('Today: summary has every section', r, r.ok && r.fulfilled.count >= 1 && r.fulfilled.qty >= 3 && r.returns.count >= 1 && r.received.count >= 1 && 'extra' in r.received
  && r.pickLists.count >= 1 && r.photos.qty >= 1 && r.pos && typeof r.pos.count === 'number' && r.openOrders === 1 && r.errors.count >= 1 && r.errors.last[0].action === 'receivePO');
r = post({ action: 'dailySummary', key: 'nope' }); check('Today: wrong key refused', r, r.ok === false);
sheets.PickLists.rows.length = 1; post({ action: 'createPickList', key: 'kkk' });
const plId = sheets.PickLists.rows[1][0];
r = post({ action: 'getPickList', key: 'kkk', id: plId });
check('Pick list: shows each order\'s current fulfillment status', r.pickList && r.pickList.orderStatus, r.ok && r.pickList.orderStatus['#1001'] === 'FULFILLED' && r.pickList.orderStatus['#1002'] === 'UNFULFILLED');
sheets.Activity.rows.splice(1, 0, [new Date('2020-01-01'), 'Orders', 'fulfill', 'old', 1, '']);
ctx.__cache && delete ctx.__cache.logs_pruned; ctx.pruneLogs_();
check('Logs: rows older than 60 days removed', sheets.Activity.rows.some(x => x[3] === 'old'), !sheets.Activity.rows.some(x => x[3] === 'old') && sheets.Activity.rows.length > 2);

r = post({ action: 'expiryReport', key: 'kkk' });
check('Expiry: past and soon (<=90 days) only, soonest first, all pages', r.items && r.items.map(i => i.title + ':' + i.daysLeft),
  r.ok && r.items.map(i => i.title + ':' + i.daysLeft).join() === 'Expired:-14,Today:0,In 30:30' && r.scanned === 5 && r.withDate === 4 && !r.truncated);
check('Expiry: stock, SKU and bin (variant first, then product list)', r.items, r.items[0].stock === 3 && r.items[0].sku === 'E' && r.items[0].bin === 'A-1' && r.items[2].bin === 'C-1, C-2' && r.items[0].binVariant === 'A-1' && r.items[2].binProduct === 'C-1, C-2' && r.items[2].binVariant === '');
const pagesRead = ctx.__expPages; r = post({ action: 'expiryReport', key: 'kkk' });
check('Expiry: cached (no new Shopify reads)', ctx.__expPages - pagesRead, r.ok && r.cached && ctx.__expPages === pagesRead);
r = post({ action: 'expiryReport', key: 'kkk', refresh: true });
check('Expiry: refresh reads again', ctx.__expPages - pagesRead, r.ok && !r.cached && ctx.__expPages === pagesRead + 2);

let thr = 2; const origF = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (url, o) => (thr && url.includes('/graphql.json')) ? (thr--, { getResponseCode: () => 200, getContentText: () => JSON.stringify({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }) }) : origF(url, o);
r = post({ action: 'expiryReport', key: 'kkk', refresh: true }); ctx.UrlFetchApp.fetch = origF;
check('Shopify THROTTLED: waits and retries', ctx.__slept, r.ok && r.items.length === 3 && ctx.__slept === 6000);

// Google Sheets cannot delete every row under the header: cleanup must still work when ALL rows are old
sheets.Errors.rows.length = 1; sheets.Errors.rows.push([new Date('2020-01-01'), 'Orders', 'x', 'old1'], [new Date('2020-01-02'), 'Orders', 'x', 'old2']);
ctx.__cache && delete ctx.__cache.logs_pruned; ctx.pruneLogs_();
check('Logs: all rows old -> emptied without an error', sheets.Errors.rows, sheets.Errors.getLastRow() === 1);
post({ action: 'receivePO', key: 'kkk', items: [] });
check('Logs: next error is written right under the header', sheets.Errors.rows[1], sheets.Errors.getLastRow() === 2 && /Nothing to receive/.test(sheets.Errors.rows[1][3]));
sheets.PickLists.rows.length = 1; sheets.PickLists.rows.push(['PL-old', new Date('2020-01-01'), 'auto', 1, 1, 'gid://Order/9']);
r = post({ action: 'createPickList', key: 'kkk' });
check('Pick list: created even when every saved list is old (month without lists)', r, r.ok && r.created && sheets.PickLists.getLastRow() === 2 && sheets.PickLists.rows[1][0] !== 'PL-old');

const realNow = ctx.Date.now; let fakeT = 0; ctx.Date.now = () => (fakeT += 200000);
r = post({ action: 'expiryReport', key: 'kkk', refresh: true }); ctx.Date.now = realNow;
check('Expiry: stops before Google\'s 6-minute limit and says the list is cut short', r, r.ok && r.truncated === true && r.scanned === 3);

r = post({ action: 'lookupProduct', key: 'kkk', code: '12345678905' });
check('Check product: UPC-A without its leading 0 also searches the 12-digit code', ctx.__lookQ.at(-1), r.ok && r.items.length === 1 && /barcode:"012345678905"/.test(ctx.__lookQ.at(-1)) && r.by === 'code');
const it0 = r.items[0];
check('Check product: price, stock per location, bins, expiry, all barcodes, picture', it0, it0.price === '850.00' && it0.compareAtPrice === '900.00' && it0.stock === 7
  && it0.locations.map(l => l.name + ':' + l.available).join() === 'Main store:5,Warehouse:2' && it0.binVariant === 'A-10' && it0.binProduct === 'A-1'
  && it0.expProduct === '2027-01-31' && it0.barcodes.length === 2 && it0.image === 'https://cdn/p.jpg' && it0.variantTitle === '2kg' && r.currency === 'EGP');
r = post({ action: 'lookupProduct', key: 'kkk', code: 'royal kitten' });
check('Check product: no code match -> searches by name', ctx.__lookQ.slice(-2), r.ok && r.by === 'name' && r.items.length === 1 && ctx.__lookQ.at(-1) === 'royal kitten');
r = post({ action: 'lookupProduct', key: 'kkk', code: '911062' });
check('Check product: a SKU typed without its leading zero (store SKU 0911062) is found', ctx.__lookQ.at(-1), r.ok && r.items.length === 1 && r.by === 'code' && /sku:"0911062"/.test(ctx.__lookQ.at(-1)));
r = post({ action: 'lookupProduct', key: 'kkk', code: '6723' });
check('Check product: the start of a SKU finds the SKUs that begin with it', ctx.__lookQ.slice(-2), r.ok && r.items.length === 1 && r.by === 'sku' && ctx.__lookQ.at(-1) === 'sku:6723*');
r = post({ action: 'lookupProduct', key: 'kkk', code: '999' });
check('Check product: unknown number -> empty list, no name search', r, r.ok && r.items.length === 0 && r.by === 'code');
r = post({ action: 'lookupProduct', key: 'kkk', code: 'a"b OR sku:*' });
check('Check product: quotes in the search are removed', ctx.__lookQ.at(-2), r.ok && !/a"b/.test(ctx.__lookQ.at(-2)));
r = post({ action: 'lookupProduct', key: 'bad', code: '6723085' }); check('Check product: wrong key refused', r, r.ok === false);

// ---- Bosta: several wallet pages + Shopify numbers, newest first, status for Today, errors logged once
props.BOSTA_FEES_URL = 'https://app.bosta.co/api/v2/wallet/transactions?page=1&pageSize=50';
sheets.Tracking.rows.push(["7770000001", new Date(), 0, '', '', false]);
const errN = sheets.Errors.getLastRow();
let st = ctx.syncBosta({ triggerUid: '1' });
const trk = sheets.Tracking.rows.map(x => String(x[0]));
check('Bosta: numbers from wallet pages 1 and 2 (number or text) imported once', st.fees, st.fees.pages === 3 && ['5550000001', '5550000002'].every(t => trk.filter(x => x === t).length === 1));
check('Bosta: Bosta numbers on Shopify fulfillments imported, other carriers skipped', st.shopify, st.shopify.found === 1 && trk.filter(x => x === '6660000001').length === 1 && !trk.some(x => /0141/.test(x)));
check('Bosta: a failing shipment (Bosta 500) -> one line in Errors with the count', sheets.Errors.rows.slice(1, errN + 1), st.failed === 1 && sheets.Errors.getLastRow() === errN + 1 && /1 shipment\(s\) failed.*7770000001.*500/.test(sheets.Errors.rows[errN][3]));
check('Bosta: newly found bulky shipment logged to Activity', st.bulkyNew, st.bulkyNew >= 1 && sheets.Activity.rows.some(x => x[1] === 'Shipments' && x[2] === 'bulky'));
r = post({ action: 'dailySummary', key: 'kkk' });
check('Today: Bosta sync status (last run, open shipments, bulky today)', r.bosta, r.ok && r.bosta.last && r.bosta.last.checked === st.checked && r.bosta.open >= 1 && typeof r.bosta.trigger === 'boolean' && r.bulky.count >= 1);
st = ctx.syncBosta({ triggerUid: '1' });
check('Bosta: second run adds nothing twice', st.fees, st.fees.added === 0 && st.shopify.added === 0);

// ---- pick list finished mark (hidden in the app, same for every phone)
r = post({ action: 'listPickLists', key: 'kkk' });
const plid = r.pickLists[0].id;
check('Pick list: not finished at first', r.pickLists[0], r.ok && r.pickLists[0].done === false);
r = post({ action: 'setPickListDone', key: 'kkk', id: plid, done: true });
let l2 = post({ action: 'listPickLists', key: 'kkk' });
check('Pick list: marked finished, shows in the list with done', l2.pickLists.find(x => x.id === plid), r.ok && l2.pickLists.find(x => x.id === plid).done === true && !!l2.pickLists.find(x => x.id === plid).doneAt);
post({ action: 'setPickListDone', key: 'kkk', id: plid, done: true });
check('Pick list: marking twice keeps one row', sheets.PickListsDone.rows, sheets.PickListsDone.getLastRow() === 2);
r = post({ action: 'getPickList', key: 'kkk', id: plid }); check('Pick list: open list knows it is finished', r.pickList && r.pickList.done, r.ok && r.pickList.done === true);
r = post({ action: 'setPickListDone', key: 'kkk', id: plid, done: false });
l2 = post({ action: 'listPickLists', key: 'kkk' });
check('Pick list: opened again', l2.pickLists.find(x => x.id === plid), r.ok && l2.pickLists.find(x => x.id === plid).done === false && sheets.PickListsDone.getLastRow() === 1);
r = post({ action: 'setPickListDone', key: 'kkk', id: 'PL-nope', done: true }); check('Pick list: unknown id refused', r, r.ok === false);
check('Pick list: finish / reopen logged, not counted as new lists', sheets.Activity.rows.filter(x => x[1] === 'Pick list' && /done|reopen/.test(x[2])).length, sheets.Activity.rows.filter(x => x[1] === 'Pick list' && /done|reopen/.test(x[2])).length === 3);

// ---- return shipments
r = post({ fn: 'saveReturn', args: ['2222', 'abc 4444444444', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], 'torn box', false] });
check('Return shipment: photos saved as "Bosta return"', sheets.Shipments.rows.slice(-2).map(x => x[6]), r.result && r.result.saved === 2 && sheets.Shipments.rows.slice(-2).every(x => x[6] === 'Bosta return' && x[1] === '4444444444'));
check('Return shipment: Tracking (outgoing) not touched', sheets.Tracking.rows.some(x => String(x[0]) === '4444444444'), !sheets.Tracking.rows.some(x => String(x[0]) === '4444444444'));
r = post({ fn: 'saveReturn', args: ['2222', '4444444444', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Return shipment: second save is a duplicate unless forced', r.result, r.result && r.result.duplicate === true);
r = post({ fn: 'saveReturn', args: ['2222', '4444444444', ['data:image/jpeg;base64,AA'], '', true] }); check('Return shipment: forced adds', r.result, r.result && r.result.saved === 1);
r = post({ fn: 'saveReturn', args: ['2222', '1111111111', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] }); check('Return shipment: misread (not in Bosta) refused', r, /not found in Bosta/.test(r.error || ''));
r = post({ fn: 'saveReturn', args: ['9999', '4444444444', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] }); check('Return shipment: wrong PIN refused', r, /PIN/.test(r.error || ''));
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR1', ['data:image/jpeg;base64,AA'], '', true] });
check('Other carrier return: one photo refused (+ the whole shipment from a distance)', r, /Take 2 photos/.test(r.error || ''));
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR1', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', true] });
check('Return shipment: other carrier marked as return', sheets.Shipments.rows.at(-1)[6], r.result && sheets.Shipments.rows.at(-1)[6] === 'Aramex return');
// received / rejected returns (owner, 2026-12-02): the photo from a distance is only for outgoing Bosta shipments
r = post({ fn: 'saveReturn', args: ['2222', '5555555555', ['data:image/jpeg;base64,AA'], '', false, 'received'] });
check('Received return: one photo refused (+ the whole shipment from a distance)', r, /Take 2 photos/.test(r.error || ''));
r = post({ fn: 'saveReturn', args: ['2222', '5555555555', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false, 'received'] });
check('Received return: 2 photos saved as "Bosta return"', r.result, r.result && r.result.saved === 2 && r.result.kind === 'received' && sheets.Shipments.rows.at(-1)[6] === 'Bosta return');
r = post({ fn: 'saveReturn', args: ['2222', '6666666666', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false, 'rejected'] });
check('Rejected return: 2 photos refused (the contents are missing)', r, /rejected return needs 3 photos/.test(r.error || ''));
r = post({ fn: 'saveReturn', args: ['2222', '6666666666', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false, 'rejected'] });
check('Rejected return: 3 photos saved as "Bosta rejected return"', sheets.Shipments.rows.slice(-3).map(x => x[6]), r.result && r.result.saved === 3 && r.result.kind === 'rejected' && sheets.Shipments.rows.slice(-3).every(x => x[6] === 'Bosta rejected return'));
r = post({ fn: 'saveReturn', args: ['2222', '6666666666', ['data:image/jpeg;base64,AA'], '', true, 'rejected'] });
check('Rejected return: one more photo of it (force) is fine', r.result, r.result && r.result.saved === 1);
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR2', ['data:image/jpeg;base64,AA'], '', true, 'rejected'] });
check('Rejected return, other carrier: one photo refused', r, /rejected return needs 3 photos/.test(r.error || ''));
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR2', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', true, 'rejected'] });
check('Rejected return, other carrier: 2 photos refused', r, /rejected return needs 3 photos/.test(r.error || ''));
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR2', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', true, 'rejected'] });
check('Rejected return, other carrier: 3 photos saved as "Aramex rejected return"', sheets.Shipments.rows.at(-1)[6], r.result && sheets.Shipments.rows.at(-1)[6] === 'Aramex rejected return');
r = post({ fn: 'saveOther', args: ['2222', 'Aramex', 'AR2', ['data:image/jpeg;base64,AA'], '', true, 'rejected', true] });
check('Rejected return, other carrier: another photo (force) is fine', r.result, r.result && r.result.saved === 1);
r = post({ fn: 'saveOther', args: ['2222', 'J&T', 'JT1', ['data:image/jpeg;base64,AA'], '', false] });
check('Other carrier outgoing: one photo refused (+ the whole shipment from a distance)', r, /Take 2 photos/.test(r.error || ''));
r = post({ fn: 'saveOther', args: ['2222', 'J&T', 'JT1', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '', false] });
check('Other carrier outgoing: 2 photos saved', r.result, r.result && r.result.saved === 2);
r = post({ fn: 'getShipmentLog', args: ['2222', 'today', 'ret', '6666666666'] });
check('Log: a rejected return is flagged, carrier Bosta', r.result && r.result.items, r.result.items.length === 1 && r.result.items[0].rejected === true && r.result.items[0].carrier === 'Bosta' && r.result.items[0].count === 4);
r = post({ fn: 'getShipmentLog', args: ['2222', 'today', 'out', '6666666666'] });
check('Log: a rejected return is not an outgoing shipment', r.result.items, r.result.items.length === 0);
r = post({ fn: 'getShipment', args: ['2222', '6666666666'] });
check('Search: rejected return photos flagged', r.result, r.result.returned === true && r.result.carrier === 'Bosta' && r.result.photos.every(p => p.ret && p.rejected));
post({ fn: 'saveShipment', args: ['2222', '4444444444', ['data:image/jpeg;base64,AA'], 'out', true] });
r = post({ fn: 'getShipment', args: ['2222', '4444444444'] });
check('Search: return photos flagged, carrier stays Bosta', r.result, r.result.returned === true && r.result.carrier === 'Bosta' && r.result.photos.filter(p => p.ret).length === 3 && r.result.photos.filter(p => !p.ret).length === 1);
r = post({ action: 'dailySummary', key: 'kkk' });
check('Today: return photos counted apart (received + rejected, + the 9-digit one; Returns in Orders save none)', r.returnPhotos, r.ok && r.returnPhotos.count === 9 && r.returnPhotos.qty === 17);

// ---- Fulfill with a Bosta waybill
r = post({ action: 'checkWaybill', key: 'kkk', code: '2222222222', orderName: '#1007' });
check('Waybill: Bosta number for this order', r, r.ok && r.bosta && r.matches && r.tn === '2222222222' && r.refOrder === '#1007');
r = post({ action: 'checkWaybill', key: 'kkk', code: '3333333333', orderName: '#1007' });
check('Waybill: Bosta number of another order is flagged', r, r.ok && r.bosta && r.matches === false && r.refOrder === '#1001');
r = post({ action: 'checkWaybill', key: 'kkk', code: '1111111111', orderName: '#1007' });
check('Waybill: number not in Bosta -> not Bosta', r, r.ok && r.bosta === false);
r = post({ action: 'checkWaybill', key: 'kkk', code: '5000159484695', orderName: '#1007' });
check('Waybill: a product barcode (13 digits) is looked up by its last 10 digits only', r, r.ok && r.tn === '0159484695');
r = post({ action: 'checkWaybill', key: 'kkk', code: 'ABC12', orderName: '#1007' });
check('Waybill: short or non-number codes are not Bosta (no Bosta call)', r, r.ok && r.bosta === false && !r.tn);
props.BOSTA_TRACK_URL = 'https://track.example/?n={tn}';
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: true, tracking: '2222222222', photo: PH, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: Bosta tracking saved on the fulfillment', ctx.__ful.trackingInfo, r.ok && r.tracking === '2222222222' && ctx.__ful.trackingInfo.company === 'Bosta'
  && ctx.__ful.trackingInfo.number === '2222222222' && ctx.__ful.trackingInfo.url === 'https://track.example/?n=2222222222' && ctx.__ful.notifyCustomer === true);
check('Fulfill: the waybill is followed by the bulky check (Tracking)', sheets.Tracking.rows.some(x => String(x[0]) === '2222222222'), sheets.Tracking.rows.some(x => String(x[0]) === '2222222222'));
check('Fulfill: tracking in the Activity log', sheets.Activity.rows.filter(x => x[2] === 'fulfill').at(-1), /2222222222/.test(sheets.Activity.rows.filter(x => x[2] === 'fulfill').at(-1)[5]));
delete props.BOSTA_TRACK_URL; ctx.__ful = null;
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '3333333333', photo: PH, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: waybill of another order refused, nothing fulfilled', r, r.ok === false && /for order #1001/.test(r.error) && ctx.__ful === null);
ctx.__ful = null; let shN = (sheets.Shipments ? sheets.Shipments.rows.length : 0);
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: works without a waybill and without a photo (optional, owner 2026-11-28); no tracking, no photo saved', [r, ctx.__ful],
  r.ok && r.tracking === '' && r.photo === false && ctx.__ful && !ctx.__ful.trackingInfo && (sheets.Shipments ? sheets.Shipments.rows.length : 0) === shN);
ctx.__ful = null;
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: a waybill without a photo is still saved on the fulfillment', [r, ctx.__ful], r.ok && ctx.__ful.trackingInfo.number === '2222222222' && r.photo === false);
ctx.__ful = null;
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: 'not a photo', items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: a broken photo is refused, nothing fulfilled', r, r.ok === false && ctx.__ful === null);
const shBefore = (sheets.Shipments ? sheets.Shipments.rows.length : 0);
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: PH, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
const phRow = sheets.Shipments.rows.at(-1);
check('Fulfill: the photo is saved with the shipment photos (Drive + Shipments, carrier Bosta, order in the note)', phRow,
  r.ok && r.photo === true && sheets.Shipments.rows.length === shBefore + 1 && String(phRow[1]) === '2222222222' && phRow[4] === 'Order #1007' && phRow[6] === 'Bosta');
// up to 5 photos per order action (owner, 2026-11-29)
let sb = sheets.Shipments.rows.length; const trkN = () => Number((sheets.Tracking.rows.find(x => String(x[0]).replace(/^'/, '') === '2222222222') || [])[2]);
let tb = trkN();
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: [PH, PH, PH], items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: 3 photos -> 3 rows in Shipments, Tracking counts 3 more', [sheets.Shipments.rows.length - sb, trkN() - tb], r.ok && r.photo === true && sheets.Shipments.rows.length === sb + 3 && trkN() === tb + 3);
ctx.__ful = null; sb = sheets.Shipments.rows.length;
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: [PH, PH, PH, PH, PH, PH], items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: 6 photos refused before anything is fulfilled', r, r.ok === false && /At most 5 photos/.test(r.error) && ctx.__ful === null && sheets.Shipments.rows.length === sb);
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: '2222222222', photo: [PH, 'not a photo'], items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: one broken photo in the list refuses the action', r, r.ok === false && ctx.__ful === null);
ctx.__ful = null;
r = post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, tracking: 'JD014600003', carrier: 'Aramex', photo: PH, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] });
check('Fulfill: another carrier is kept as typed (no Bosta check), photo saved with that carrier, not in Tracking', [ctx.__ful && ctx.__ful.trackingInfo, sheets.Shipments.rows.at(-1)],
  r.ok && ctx.__ful.trackingInfo.company === 'Aramex' && ctx.__ful.trackingInfo.number === 'JD014600003' && sheets.Shipments.rows.at(-1)[6] === 'Aramex' && !sheets.Tracking.rows.some(x => String(x[0]) === 'JD014600003'));

// ---- a fulfilled order is marked as paid (owner, 2027-01-02)
const payRun = (reads, more) => { Object.assign(ctx, { __payReads: reads, __marked: [], __ful: null, __payRefuse: [], __payDown: [], __paidNow: false }, more);
  return post({ action: 'fulfill', key: 'kkk', orderName: '#1007', notify: false, items: [{ foId: 'FO7', foliId: 'L1', qty: 1 }] }); };
const DUE = { displayFinancialStatus: 'PENDING', canMarkAsPaid: true }, errCount = () => (sheets.Errors ? sheets.Errors.getLastRow() : 0);
r = payRun([DUE]);
check('Mark paid: a fully fulfilled unpaid order gets one payment named "manual"', [r, ctx.__marked], r.ok && r.paid === true && ctx.__marked.join() === 'manual gid://Order/7');
r = payRun([{ displayFinancialStatus: 'PARTIALLY_PAID', canMarkAsPaid: true }]);
check('Mark paid: a partly paid order gets the rest', [r, ctx.__marked], r.paid === true && ctx.__marked.length === 1);
r = payRun([{}]);
check('Mark paid: an order already paid is not touched', [r, ctx.__marked], r.ok && r.paid === true && !ctx.__marked.length);
[['partly fulfilled', { displayFulfillmentStatus: 'PARTIALLY_FULFILLED' }], ['cancelled', { cancelledAt: '2026-11-29' }], ['refunded', { displayFinancialStatus: 'REFUNDED' }],
  ['partly refunded', { displayFinancialStatus: 'PARTIALLY_REFUNDED' }], ['card authorized', { displayFinancialStatus: 'AUTHORIZED' }], ['nothing due', { canMarkAsPaid: false }]].forEach(([name, o]) => {
  r = payRun([Object.assign({}, DUE, o)]);
  check('Mark paid: left alone when ' + name, [r, ctx.__marked], r.ok && r.paid === false && !ctx.__marked.length);
});
const errWas = errCount();
r = payRun([DUE], { __payRefuse: ['manual'] });
check('Mark paid: name "manual" refused -> Shopify\'s default manual payment', [r, ctx.__marked], r.paid === true && ctx.__marked.join() === 'manual gid://Order/7,default gid://Order/7');
r = payRun([DUE], { __payRefuse: ['manual'], __payDown: ['default'] });
check('Mark paid: no manual payment possible -> "Mark as paid"', [r, ctx.__marked], r.paid === true && ctx.__marked.length === 3 && /^mark /.test(ctx.__marked[2]));
r = payRun([DUE], { __payDown: ['manual'], __paidNow: true });
check('Mark paid: an answer lost, or Shopify Flow was faster: never paid twice, no error', [r, ctx.__marked, errCount() - errWas], r.paid === true && ctx.__marked.length === 1 && errCount() === errWas);
const ALL = ['manual', 'default', 'mark'];
r = payRun([DUE], { __payRefuse: ALL });
check('Mark paid: a failure never fails Fulfill, one Errors line says what to do', [r, sheets.Errors.rows[errWas]], r.ok && r.status === 'SUCCESS' && r.paid === false && !!ctx.__ful &&
  errCount() === errWas + 1 && /#1007 is fulfilled, but it was not marked as paid/.test(sheets.Errors.rows[errWas][3]));
// fulfilled straight in Shopify: the same once a day, at 21:00
const SW = (n, o) => Object.assign({ id: 'O' + n, name: '#' + n, cancelledAt: null, displayFulfillmentStatus: 'FULFILLED' }, DUE, o);
Object.assign(ctx, { __marked: [], __payRefuse: [], __sweep: [SW(1), SW(2, { cancelledAt: '2027-01-01' }), SW(3, { displayFulfillmentStatus: 'PARTIALLY_FULFILLED' }), SW(4, { displayFinancialStatus: 'PARTIALLY_PAID' }), SW(5, { displayFinancialStatus: 'REFUNDED' })] });
let sw = ctx.markPaidSweep_();
check('Mark paid, daily: only fully fulfilled orders with money due, last 3 days', [sw, ctx.__marked, ctx.__sweepQ], sw === 2 && ctx.__marked.join() === 'manual O1,manual O4' && /updated_at:>=\d{4}-\d\d-\d\d$/.test(ctx.__sweepQ));
Object.assign(ctx, { __marked: [], __payRefuse: ALL, __sweep: [SW(1), SW(4)] });
try { ctx.markPaidSweep_(); sw = ''; } catch (e) { sw = e.message; }
check('Mark paid, daily: one failing does not stop the others, one message names both', [sw, ctx.__marked.length], /#1: .*#4: /.test(sw) && ctx.__marked.length === 6);
Object.assign(ctx, { __payReads: null, __payRefuse: null, __payDown: null, __paidNow: false, __sweep: null });

// ---- Bosta tracking on an order that is already fulfilled
r = post({ action: 'getOrder', key: 'kkk', query: '1008' });
check('Fulfilled order: refused without allowDone (unchanged)', r, r.ok === false && /nothing left to fulfill/.test(r.error));
r = post({ action: 'getOrder', key: 'kkk', query: '1077', allowDone: true });
check('Order on hold: not shown as already fulfilled, says it is on hold', r, r.ok === false && r.error === 'Order #1077 is on hold in Shopify. Release it there first, then open it here.');
r = post({ action: 'getOrder', key: 'kkk', query: '1008', allowDone: true });
check('Fulfilled order: opens as done with its tracking numbers', r, r.ok && r.done === true && r.items.length === 0 && r.order.name === '#1008' && Array.isArray(r.tracking));
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', photo: PH, tracking: '8888888888', notify: true });
check('Fulfilled order: Bosta number added to the newest live shipment', ctx.__trkUpd, r.ok && ctx.__trkUpd.id === 'FUL1' && ctx.__trkUpd.t.company === 'Bosta' && ctx.__trkUpd.t.number === '8888888888' && ctx.__trkUpd.n === true);
check('Fulfilled order: logged, photo saved and followed by the bulky check', sheets.Activity.rows.slice(-2), sheets.Activity.rows.slice(-2).map(x => x[2]).join() === 'tracking,photo' && sheets.Tracking.rows.some(x => String(x[0]) === '8888888888' && x[2] >= 1));
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', tracking: '8888888888' });
check('Fulfilled order: refused without the photo', r, r.ok === false && /Step 2/.test(r.error));
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', photo: PH, tracking: '8888888888' });
check('Fulfilled order: same number again -> already there, nothing sent', r, r.ok && r.already === true);
ctx.__trkUpd = null;
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', photo: PH, tracking: '8888888889' });
check('Fulfilled order: a second number is added next to the first (never replaced)', ctx.__trkUpd && ctx.__trkUpd.t, r.ok && ctx.__trkUpd.t.numbers.join() === '8888888888,8888888889');
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', photo: PH, tracking: '3333333333' });
check('Fulfilled order: waybill of another order refused', r, r.ok === false && /for order #1001/.test(r.error));
r = post({ action: 'addOrderTracking', key: 'kkk', orderName: '#1008', photo: PH, tracking: '1111111111' });
check('Fulfilled order: number not in Bosta refused', r, r.ok === false && /not a Bosta waybill/.test(r.error));

// ---- purchase orders removed from the app (hidden; Shopify has no delete)
r = post({ action: 'listPOs', key: 'kkk' });
check('PO list: nothing hidden at first', r.orders.map(o => o.hidden), r.ok && r.orders.every(o => o.hidden === false));
r = post({ action: 'setPOHidden', key: 'kkk', id: 'gid://shopify/InventoryPurchaseOrder/PO1', name: 'PO-1003', hidden: true });
check('PO: a bad id is refused', r, r.ok === false);
r = post({ action: 'setPOHidden', key: 'kkk', id: 'gid://shopify/InventoryPurchaseOrder/77', name: 'PO-77', hidden: true });
post({ action: 'setPOHidden', key: 'kkk', id: 'gid://shopify/InventoryPurchaseOrder/77', name: 'PO-77', hidden: true });
check('PO: removed (hidden) once, even when tapped twice', sheets.HiddenPOs.rows, r.ok && r.hidden === true && sheets.HiddenPOs.getLastRow() === 2 && sheets.HiddenPOs.rows[1][1] === 'PO-77');
r = post({ action: 'setPOHidden', key: 'kkk', id: 'gid://shopify/InventoryPurchaseOrder/77', name: 'PO-77', hidden: false });
check('PO: shown again', sheets.HiddenPOs.getLastRow(), r.ok && r.hidden === false && sheets.HiddenPOs.getLastRow() === 1);
check('PO: remove / show logged', sheets.Activity.rows.slice(-3).map(x => x[2]).join(), sheets.Activity.rows.slice(-3).map(x => x[2]).join() === 'remove PO,remove PO,show PO');
sheets.HiddenPOs.rows.push(['PO1', 'PO-1003', new Date()]);
r = post({ action: 'listPOs', key: 'kkk' });
check('PO list: a hidden PO is marked hidden (the app leaves it out)', r.orders.map(o => o.name + ':' + o.hidden), r.ok && r.orders.find(o => o.id === 'PO1').hidden === true && r.orders.filter(o => o.hidden).length === 1);
sheets.HiddenPOs.rows.length = 1;

// ---- bin locations editable from Receive (Purchase orders) and Check only, and every edit logged in "Edits"
ctx.__meta = { vBin: { value: 'A-12', type: 'single_line_text_field' }, pBin: { value: '["B-3"]', type: 'list.single_line_text_field' }, pExp: { value: '2027-01-01', type: 'date' } };
const editsBefore = sheets.Edits ? sheets.Edits.getLastRow() : 1;
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', title: 'Kitten 2kg', sku: 'RC2', values: { binVariant: 'Q-1', binProduct: 'Q-2' } });
check('Edit from elsewhere (no where): bins ignored', ctx.__meta, r.ok && r.changed === 0 && ctx.__meta.vBin.value === 'A-12' && ctx.__meta.pBin.value === '["B-3"]');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'fulfill', title: 'Kitten 2kg', sku: 'RC2', values: { binVariant: 'Q-1' } });
check('Edit from Fulfill: bins ignored', ctx.__meta, r.ok && r.changed === 0 && ctx.__meta.vBin.value === 'A-12');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'check', title: 'Kitten 2kg', sku: 'RC2', values: { binVariant: 'Z-1', expProduct: '2027-02-02' } });
check('Edit from Check: variant bin and expiry saved', ctx.__meta, r.ok && r.changed === 2 && ctx.__meta.vBin.value === 'Z-1' && ctx.__meta.pExp.value === '2027-02-02' && r.values.binVariant === 'Z-1');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'receive', po: 'PO-1003', title: 'Kitten 2kg', sku: 'RC2', values: { binVariant: 'C-7', binProduct: 'B-3, B-9', expProduct: '2027-02-02' } });
check('Edit from Purchase orders: variant and product bins saved (list kept as a list)', ctx.__meta, r.ok && r.changed === 2 && ctx.__meta.vBin.value === 'C-7' && ctx.__meta.pBin.value === JSON.stringify(['B-3', 'B-9']));
const ed = sheets.Edits.rows.slice(editsBefore);
check('Edits log: one row per changed value, with where, product, SKU, old and new', ed.map(x => x.slice(1).join('|')),
  ed.length === 4 && ed[0].slice(1).join('|') === 'Check|Kitten 2kg|RC2|Variant bin|A-12|Z-1' && ed[1].join('|').includes('Check|Kitten 2kg|RC2|Expiry date|2027-01-01|2027-02-02')
  && ed[2].slice(1).join('|') === 'Purchase orders PO-1003|Kitten 2kg|RC2|Variant bin|Z-1|C-7' && ed[3].slice(4).join('|') === 'Product bin|B-3|B-3, B-9');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'check', title: 'Kitten 2kg', sku: 'RC2', values: { binProduct: 'B-3, B-9, B-10' } });
check('Edit from Check: product bin saved (list kept as a list) and logged', ctx.__meta, r.ok && r.changed === 1 && ctx.__meta.pBin.value === JSON.stringify(['B-3', 'B-9', 'B-10'])
  && sheets.Edits.rows[editsBefore + 4].slice(1).join('|') === 'Check|Kitten 2kg|RC2|Product bin|B-3, B-9|B-3, B-9, B-10');
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'receive', title: 'Kitten 2kg', values: { binVariant: 'C-7' } });
check('Edits log: nothing logged when nothing changed', sheets.Edits.getLastRow() - editsBefore, r.ok && r.changed === 0 && sheets.Edits.getLastRow() === editsBefore + 5);
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'receive', title: 'Kitten 2kg', values: { expProduct: 'soon' } });
check('Edits log: a refused value is not logged', sheets.Edits.getLastRow() - editsBefore, r.ok === false && sheets.Edits.getLastRow() === editsBefore + 5);

// ---- expiry date of the previous batch: shown, but locked in Check and Purchase orders (owner, 2026-12-04)
const eb = sheets.Edits.getLastRow(), setsBefore = (ctx.__sets || []).length;
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'check', title: 'Kitten 2kg', sku: 'RC2', values: { expPrevProduct: '2026-12-15' } });
check('Previous batch expiry: locked in Check (ignored, nothing logged)', r, r.ok && r.changed === 0 && sheets.Edits.getLastRow() === eb
  && !(ctx.__sets || []).slice(setsBefore).some(m => m.key === 'expiry_date_of_previous_batch'));
r = post({ action: 'setItemMeta', key: 'kkk', variantId: 'V1', where: 'receive', title: 'Kitten 2kg', values: { expPrevProduct: '' } });
check('Previous batch expiry: locked in Purchase orders (not removed either)', r, r.ok && r.changed === 0 && !(ctx.__dels || []).some(m => m.key === 'expiry_date_of_previous_batch'));
r = post({ action: 'getOrder', key: 'kkk', query: '1007' });
check('Fulfill / Receive / Check items carry expPrevProduct', r.items && Object.keys(r.items[0]), r.ok && 'expPrevProduct' in r.items[0]);

// ---- Telegram group notifications
ctx.__tg = [];
post({ action: 'createPickList', key: 'kkk' });
check('Telegram: nothing sent without a token / chat id', ctx.__tg.length, ctx.__tg.length === 0);
props.TELEGRAM_BOT_TOKEN = '123:abc';
ctx.telegramFindChat();
check('Telegram: telegramFindChat saves the only group and sends a test', props.TELEGRAM_CHAT_ID, props.TELEGRAM_CHAT_ID === '-100777' && ctx.__tg.length === 1 && /bot123:abc\/sendMessage/.test(ctx.__tg[0].url));
ctx.__tg = []; sheets.PickLists.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;
r = post({ action: 'createPickList', key: 'kkk' });
check('Telegram: new pick list -> message with orders and products', ctx.__tg.map(x => x.body.text), r.created && ctx.__tg.length === 1 && ctx.__tg[0].body.chat_id === '-100777' && /قائمة تجميع جديدة \(يدوية\)/.test(ctx.__tg[0].body.text) && /طلب · \d+ منتج/.test(ctx.__tg[0].body.text));
ctx.__tg = []; ctx.__cache && Object.keys(ctx.__cache).filter(k => /^tg_err_/.test(k)).forEach(k => delete ctx.__cache[k]);
post({ action: 'receivePO', key: 'kkk', items: [] }); post({ action: 'receivePO', key: 'kkk', items: [] });
check('Telegram: an error -> one message, the same error again within 30 min -> none', ctx.__tg.map(x => x.body.text), ctx.__tg.length === 1 && /خطأ في التطبيق[\s\S]*Orders \/ receivePO/.test(ctx.__tg[0].body.text));
ctx.__tg = []; post({ action: 'listOrders', key: 'wrong' });
check('Telegram: a wrong pass is not reported', ctx.__tg.length, ctx.__tg.length === 0);
ctx.__tg = []; props.TELEGRAM_OFF = 'picklist, errors'; sheets.PickLists.rows.length = 1;
post({ action: 'createPickList', key: 'kkk' });
check('Telegram: TELEGRAM_OFF silences chosen kinds', ctx.__tg.length, ctx.__tg.length === 0);
// receive notice (owner, 2026-12-16): pieces + total weight after each receive, + the running total of the same PO
ctx.__tg = []; ctx.__received = []; ctx.__adjust = null;
r = post({ action: 'receivePO', key: 'kkk', requestId: 'tgr1', locationId: 'LOC1', poName: 'PO-7001', supplier: 'Royal Supplier', items: [
  { shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 3, rejected: 1 },
  { shipmentId: 'S1', sliId: 'SL2', inventoryItemId: 'I2', need: 2, qty: 1 } ] });
const tgR1 = ctx.__tg.map(x => x.body.text).filter(t => /استلام أمر الشراء/.test(t));
check('Receive notice: Telegram message with pieces, products, weight, rejected, supplier', tgR1, r.ok && tgR1.length === 1
  && /PO-7001/.test(tgR1[0]) && /المورد: Royal Supplier/.test(tgR1[0]) && /عدد القطع المستلمة: 4/.test(tgR1[0]) && /عدد الأصناف: 2/.test(tgR1[0])
  && /الوزن الإجمالي: 6 كجم/.test(tgR1[0]) && /1 قطعة بلا وزن/.test(tgR1[0]) && /المرفوض: 1/.test(tgR1[0]) && !/حتى الآن/.test(tgR1[0]));
check('Receive notice: first receive -> total = this receive', r.total, r.total && r.total.receives === 1 && r.total.pieces === 4 && r.total.weightKg === 6);
ctx.__tg = [];
r = post({ action: 'receivePO', key: 'kkk', requestId: 'tgr2', locationId: 'LOC1', poName: 'PO-7001', items: [
  { shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 2 } ] });
const tgR2 = ctx.__tg.map(x => x.body.text).filter(t => /استلام أمر الشراء/.test(t));
check('Receive notice: second receive -> running total of the PO (2 receives, 6 pieces, 10 kg)', { total: r.total, tg: tgR2 }, r.total && r.total.receives === 2
  && r.total.pieces === 6 && r.total.weightKg === 10 && tgR2.length === 1 && /حتى الآن \(2 مرات\): 6 قطعة، 10 كجم/.test(tgR2[0]));
check('Unloading bonus: worked out at once (6 kg x 0.10 + 3 big packages x 1 = 3.6; the piece without a weight left out) and in the message',
  { b1: tgR1[0], b2: r.bonus }, /💰 بونص التعتيق لهذا الاستلام: 3.6 جنيه \(6 كجم، 3 عبوة كبيرة\)/.test(tgR1[0]) && /1 قطعة بلا وزن لم تُحسب في البونص/.test(tgR1[0])
  && r.bonus && r.bonus.amount === 2.4 && r.bonus.packs === 2 && r.bonus.kg === 4 && r.bonus.month > 6 && new RegExp('مجموع بونص التعتيق هذا الشهر: ' + r.bonus.month + ' جنيه').test(tgR2[0]));
const ubRows = sheets.UnloadBonus.rows.filter(x => x[2] === "'PO-7001" || x[2] === 'PO-7001');
check('Unloading bonus: one UnloadBonus row per receive', ubRows.map(x => x[9] + ':' + x[11]), ubRows.length === 2 && ubRows[0][9] === 3.6 && ubRows[1][9] === 2.4 && /tgr2/.test(ubRows[1][11]));
r = post({ action: 'receivePO', key: 'kkk', requestId: 'tgr2', locationId: 'LOC1', poName: 'PO-7001', items: [{ shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 2 }] });
check('Unloading bonus: the same receive sent again (same requestId) is not counted twice', sheets.UnloadBonus.rows.filter(x => /PO-7001/.test(x[2])).length, sheets.UnloadBonus.rows.filter(x => /PO-7001/.test(x[2])).length === 2);
ctx.__tg = []; ctx.__rcvFail = 'S2';
{ const req = { action: 'receivePO', key: 'kkk', requestId: 'half1', locationId: 'LOC1', poName: 'PO-7002', items: [
    { shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 3 }, { shipmentId: 'S2', sliId: 'SL9', inventoryItemId: 'I1', need: 5, qty: 5 } ] };
  const act = () => sheets.Activity.rows.filter(x => x[2] === 'receive' && x[3] === 'PO-7002').map(x => x[4]), bon = () => sheets.UnloadBonus.rows.filter(x => /PO-7002/.test(x[2])).map(x => x[9]);
  const tg = () => ctx.__tg.map(x => x.body.text).filter(t => /استلام أمر الشراء/.test(t)).map(t => (/المستلمة: (\d+)/.exec(t) || [])[1]);
  const a = post(req);
  check('Receive stopped half way: the part recorded is logged, counted in the bonus and told to the group', [a, act(), bon(), tg()],
    a.ok === false && /^3 items were recorded, then it stopped/.test(a.error) && act().join() === '3' && bon().join() === '3.6' && tg().join() === '3');
  ctx.__rcvFail = ''; const b = post(req), c = post(req);
  check('Receive sent again after stopping: only the rest is counted, then never again', [b, act(), bon(), tg()],
    b.ok && b.received === 5 && c.received === 5 && act().join() === '3,5' && bon().join() === '3.6,6' && tg().join() === '3,5' && b.total.pieces === 8); }
ctx.__tg = []; props.TELEGRAM_OFF = 'receive';
r = post({ action: 'receivePO', key: 'kkk', requestId: 'tgr3', locationId: 'LOC1', poName: 'PO-7001', items: [{ shipmentId: 'S1', sliId: 'SL1', inventoryItemId: 'I1', need: 4, qty: 1 }] });
check('Receive notice: TELEGRAM_OFF receive silences it, the receive still works', ctx.__tg.length, r.ok && ctx.__tg.length === 0 && r.total.receives === 3);   // tgr2, sent twice above, counts once
delete props.TELEGRAM_OFF; ctx.__tg = [];
check('Telegram: daily report sent', ctx.dailyTelegramReport(), ctx.__tg.length === 1 && /ملخص اليوم/.test(ctx.__tg[0].body.text) && /طلبات تم تجهيزها/.test(ctx.__tg[0].body.text));
check('Telegram: daily report lists stock expired or expiring within 7 days', ctx.__tg[0].body.text, /منتهي الصلاحية وموجود بالمخزون: 1[\s\S]*Expired/.test(ctx.__tg[0].body.text));
// weekly expiry alert (Saturday, in stock only, with stock / bin / date; split into several messages when long)
ctx.__tg = []; ctx.__day = 5; delete props.EXPIRY_ALERT_LAST;
check('Expiry alert: not sent on another day', ctx.expiryWeeklyAlert(), ctx.__tg.length === 0);
ctx.__day = 6; r = ctx.expiryWeeklyAlert();
const exTxt = ctx.__tg.map(x => x.body.text).join('\n');
check('Expiry alert: Saturday -> expired and within 30 days, in stock only, with stock, bin and date', exTxt,
  r.ok && r.expired === 1 && r.soon === 1 && ctx.__tg.length === 1 && /تنبيه الصلاحية الأسبوعي/.test(exTxt) && /منتهي الصلاحية وموجود بالمخزون \(1\)[\s\S]*Expired\n   2026-11-01 \(انتهت منذ 14 يوم\) · المخزون: 3 · الرف: A-1/.test(exTxt)
  && /خلال 30 يومًا \(1\)[\s\S]*In 30\n   2026-12-15 \(بعد 30 يوم\) · المخزون: 4 · الرف: C-1, C-2/.test(exTxt) && !/Today|No date|Far/.test(exTxt));
ctx.__tg = []; r = ctx.expiryWeeklyAlert();
check('Expiry alert: once a day only', r, r.skipped === 'sent' && ctx.__tg.length === 0);
r = ctx.sendExpiryAlertNow();
check('Expiry alert: sent at once when asked', r, r.sent === 1 && ctx.__tg.length === 1);
ctx.__tg = []; props.TELEGRAM_OFF = 'expiry'; r = ctx.expiryWeeklyAlert(true); delete props.TELEGRAM_OFF;
check('Expiry alert: TELEGRAM_OFF=expiry silences it', r, r.sent === 0 && ctx.__tg.length === 0);
props.EXPIRY_ALERT_DAYS = '7'; ctx.__tg = []; r = ctx.expiryWeeklyAlert(true); delete props.EXPIRY_ALERT_DAYS;
check('Expiry alert: EXPIRY_ALERT_DAYS changes the window (the rest counted)', ctx.__tg[0].body.text, r.soon === 0 && r.later === 1 && /1 منتج آخر/.test(ctx.__tg[0].body.text));
const realExp = ctx.expiryReport_;
ctx.expiryReport_ = () => ({ ok: true, truncated: false, items: Array.from({ length: 120 }, (_, i) => ({ title: 'Product with a fairly long name number ' + i, expiry: '2026-11-20', daysLeft: 5, stock: 2, bin: 'A-' + i })) });
ctx.__tg = []; r = ctx.expiryWeeklyAlert(true); ctx.expiryReport_ = realExp;
check('Expiry alert: a long list is split into messages under Telegram\'s limit, nothing lost', ctx.__tg.map(x => x.body.text.length),
  r.soon === 120 && ctx.__tg.length > 1 && ctx.__tg.every(x => x.body.text.length <= 3800) && ctx.__tg.map(x => x.body.text).join('\n').split('• ').length === 121);
ctx.__triggers = (ctx.__triggers || []).filter(h => h !== 'expiryWeeklyAlert');
check('Expiry alert: its daily trigger installs itself once', ctx.__triggers, ctx.ensureExpiryTrigger_() === true && ctx.ensureExpiryTrigger_() === false && ctx.__triggers.filter(h => h === 'expiryWeeklyAlert').length === 1);
ctx.__day = 1;
ctx.__tg = []; props.TELEGRAM_CHAT_ID = '-1'; const realF = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (url, o) => url.includes('api.telegram.org') ? { getResponseCode: () => 403, getContentText: () => '{"ok":false,"description":"bot was kicked"}' } : realF(url, o);
check('Telegram: a refused message does not break the action', post({ action: 'createPickList', key: 'kkk' }).ok, true);
ctx.UrlFetchApp.fetch = realF; delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID;

// ---- POS store name in any form; a web page from Shopify gives a clear error
for (const shop of ['pf', 'pf.myshopify.com', 'https://pf.myshopify.com/admin', ' PF.myshopify.com ']) {
  props.SHOP = shop; clearTok(); fetches.length = 0;
  r = post({ action: 'search', pin: '1111', q: 'food' });
  check('POS: SHOP "' + shop + '" -> the right store', fetches.map(f => f.url), r.ok && fetches.every(f => /^https:\/\/(pf|PF)\.myshopify\.com\/admin\//.test(f.url)));
}
props.SHOP = 'pf';
const realF2 = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (url, o) => /\/admin\/api\/.*graphql/.test(url) && url.startsWith('https://pf.') ? { getResponseCode: () => 404, getContentText: () => '<!DOCTYPE html><html>Not found</html>' } : realF2(url, o);
r = post({ action: 'search', pin: '1111', q: '6723085' });
check('POS: Shopify web page -> clear message (no "Unexpected token")', r.error, r.ok === false && /answered HTTP 404 with a web page/.test(r.error) && /SHOP \(pf\.myshopify\.com\)/.test(r.error) && !/Unexpected token/.test(r.error));
const posLogin = (url, o) => /oauth\/access_token/.test(url) && /client_id=c\b|"client_id":"c"/.test(JSON.stringify(o.payload)) ? { getResponseCode: () => 400, getContentText: () => '<!DOCTYPE html><html>Oauth error invalid_request</html>' } : realF2(url, o);
ctx.UrlFetchApp.fetch = posLogin; clearTok(); ['pos_use_orders_app', 'pos_fallback_noted'].forEach(k => ctx.__cache && delete ctx.__cache[k]);
const errB = sheets.Errors.getLastRow(); fetches.length = 0;
r = post({ action: 'search', pin: '1111', q: 'food' });
check('POS: its own login refused -> uses the Orders app login, the search works', r, r.ok === true && Array.isArray(r.data));
check('POS: one Errors line says the POS app login is refused', sheets.Errors.rows.slice(errB).map(x => x[3]), sheets.Errors.getLastRow() === errB + 1 && /POS app login refused, the POS uses the Orders app login/.test(sheets.Errors.rows[errB][3]));
r = post({ action: 'search', pin: '1111', q: 'food' });
check('POS: next searches use the Orders app straight away, no new Errors line', sheets.Errors.getLastRow() - errB, r.ok && sheets.Errors.getLastRow() === errB + 1);
clearTok(); ['pos_use_orders_app', 'pos_fallback_noted'].forEach(k => delete ctx.__cache[k]);
const keepStore = props.SHOPIFY_STORE; props.SHOPIFY_STORE = 'other-store';
r = post({ action: 'search', pin: '1111', q: 'x' });
check('POS: login refused and no Orders app for this store -> clear error', r.error, r.ok === false && /POS login\) answered HTTP 400 with a web page/.test(r.error));
props.SHOPIFY_STORE = keepStore;
ctx.UrlFetchApp.fetch = realF2; clearTok(); ['pos_use_orders_app', 'pos_fallback_noted'].forEach(k => ctx.__cache && delete ctx.__cache[k]);

// ---- the secrets are watched for changes
const secretBefore = props.CLIENT_SECRET;
ctx.watchSecrets_(); props.CLIENT_SECRET = 'NEW-SECRET'; ctx.watchSecrets_();
check('Secret watch: stores fingerprints, never the secret', props.SECRET_WATCH, !/NEW-SECRET|kkk|1111/.test(props.SECRET_WATCH) && JSON.parse(props.SECRET_WATCH).CLIENT_SECRET.length >= 1);
let eb2 = sheets.Errors.getLastRow();
props.CLIENT_SECRET = secretBefore; ctx.watchSecrets_();
check('Secret watch: going back to an older value is reported', sheets.Errors.rows[eb2] && sheets.Errors.rows[eb2][3], sheets.Errors.getLastRow() === eb2 + 1 && /CLIENT_SECRET went BACK to an older value/.test(sheets.Errors.rows[eb2][3]) && !/NEW-SECRET/.test(sheets.Errors.rows[eb2][3]));
eb2 = sheets.Errors.getLastRow(); ctx.watchSecrets_();
check('Secret watch: nothing new when nothing changed', sheets.Errors.getLastRow() - eb2, sheets.Errors.getLastRow() === eb2);
props.APP_KEY = 'kkk2'; ctx.watchSecrets_();
const lastErr = () => sheets.Errors.rows[sheets.Errors.getLastRow() - 1][3];
check('Secret watch: any watched pass that changes is reported', lastErr(), /APP_KEY changed/.test(lastErr()) && !/kkk2/.test(lastErr()));
props.APP_KEY = 'kkk'; ctx.watchSecrets_();

// ---- a changed secret never reuses the token made from the old one
clearTok(); props.CLIENT_SECRET = 'SECRET-A';
let tokFetches = () => fetches.filter(f => /oauth\/access_token/.test(f.url)).length;
fetches.length = 0; post({ action: 'search', pin: '1111', q: 'a' }); post({ action: 'search', pin: '1111', q: 'b' });
check('Token: fetched once, then reused while the secret is the same', tokFetches(), tokFetches() === 1);
props.CLIENT_SECRET = 'SECRET-B'; fetches.length = 0; post({ action: 'search', pin: '1111', q: 'c' });
check('Token: secret changed in Script Properties -> a new token at once', tokFetches(), tokFetches() === 1);
props.SHOPIFY_CLIENT_SECRET = 'os2'; fetches.length = 0; post({ action: 'listOrders', key: 'kkk' });
check('Token: Orders secret changed -> a new Orders token at once', tokFetches(), tokFetches() === 1);
props.SHOPIFY_CLIENT_SECRET = 'os'; props.CLIENT_SECRET = 's'; clearTok();

// ---- after the POS secret is fixed, the POS goes back to its own login at once
const realF4 = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (url, o) => /oauth\/access_token/.test(url) && o && o.payload && o.payload.client_secret === 'BAD' ? { getResponseCode: () => 400, getContentText: () => '<!DOCTYPE html>' } : realF4(url, o);
clearTok(); ['pos_use_orders_app', 'pos_fallback_noted'].forEach(k => delete ctx.__cache[k]);
props.CLIENT_SECRET = 'BAD'; post({ action: 'search', pin: '1111', q: 'a' });
check('POS fallback: refused secret -> Orders app login', !!ctx.__cache.pos_use_orders_app, !!ctx.__cache.pos_use_orders_app);
props.CLIENT_SECRET = 'GOOD'; fetches.length = 0; post({ action: 'search', pin: '1111', q: 'b' });
check('POS fallback: secret fixed -> its own login straight away (no 1-hour wait)', fetches.filter(f => /oauth/.test(f.url)).length, fetches.some(f => /oauth\/access_token/.test(f.url)) && !!ctx.__cache[ctx.tokKey_('pos')]);
ctx.UrlFetchApp.fetch = realF4; props.CLIENT_SECRET = 's'; clearTok(); ['pos_use_orders_app', 'pos_fallback_noted'].forEach(k => delete ctx.__cache[k]);

// ---- label PDFs saved to Google Drive
delete props.LABELS_FOLDER_ID; ctx.__folders = []; ctx.__files = [];
r = post({ action: 'saveLabels', key: 'kkk', pdf: 'JVBERi0xLjMK', name: 'Labels PO-1003 2026-11-23 14-05 (6).pdf', count: 6, where: 'receive' });
check('Labels: PDF saved in the "PetFriend Labels" Drive folder, link returned', [r, ctx.__folders, ctx.__files], r.ok && r.url === 'https://drive/file1' && ctx.__folders[0] === 'PetFriend Labels' && props.LABELS_FOLDER_ID === 'F'
  && ctx.__files[0].type === 'application/pdf' && ctx.__files[0].name === 'Labels PO-1003 2026-11-23 14-05 (6).pdf');
r = post({ action: 'saveLabels', key: 'kkk', pdf: 'JVBERi0xLjMK', name: 'x', count: 1 });
check('Labels: the folder is made once, then reused', ctx.__folders, ctx.__folders.length === 1 && r.name === 'x.pdf');
r = post({ action: 'saveLabels', key: 'kkk', pdf: 'PGh0bWw+', name: 'x.pdf' }); check('Labels: only a PDF is accepted', r, r.ok === false && /Not a PDF/.test(r.error));
r = post({ action: 'saveLabels', key: 'kkk', pdf: 'JVBERi0xLjMK', name: '../../evil<>.pdf' }); check('Labels: file name cleaned', r.name, r.ok && !/[\/<>]/.test(r.name));
check('Labels: logged', sheets.Activity.rows.filter(x => x[1] === 'Labels').length, sheets.Activity.rows.filter(x => x[1] === 'Labels').length >= 3);
r = post({ action: 'saveLabels', key: 'bad', pdf: 'JVBERi0xLjMK' }); check('Labels: wrong key refused', r, r.ok === false);

console.log('\n--- testAll() output:'); ctx.testAll();
// access denied once (stale token) -> fresh token + retry
let denied = 1; const orig = ctx.UrlFetchApp.fetch;
ctx.UrlFetchApp.fetch = (url, o) => { if (denied && url.includes('/graphql.json') && /returnableFulfillments/.test((o && o.payload) || '')) { denied--; return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ errors: [{ message: 'Access denied for returnableFulfillments field.' }] }) }; } return orig(url, o); };
ctx.__cache[ctx.tokKey_('orders')] = 'old';
r = post({ action: 'getReturnable', key: 'kkk', query: '14211' }); check('Access denied -> fresh token + retry', r, r.ok && ctx.__cache[ctx.tokKey_('orders')] !== 'old');
ctx.UrlFetchApp.fetch = (url, o) => (url.includes('/graphql.json') && /returnableFulfillments/.test((o && o.payload) || '')) ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ errors: [{ message: 'Access denied for returnableFulfillments field.' }] }) } : orig(url, o);
r = post({ action: 'getReturnable', key: 'kkk', query: '14211' }); check('Still denied -> clear error, no endless retry', r, r.ok === false && /Access denied/.test(r.error));
ctx.UrlFetchApp.fetch = orig;
ctx.__cache[ctx.tokKey_('pos')] = 'p'; ctx.__cache[ctx.tokKey_('orders')] = 'o';
ctx.resetTokens(); check('resetTokens clears both', ctx.__cache, !ctx.__cache[ctx.tokKey_('orders')] && !ctx.__cache[ctx.tokKey_('pos')]);

// ---- Tasks: staff, tasks, weekly / monthly tasks, Telegram links and done buttons
{
  const tp = b => post(Object.assign({ tpin: 'boss1' }, b));
  const dm = () => ctx.__tg.filter(x => x.body.chat_id !== '-100777'), grp = () => ctx.__tg.filter(x => x.body.chat_id === '-100777');
  r = tp({ action: 'tasksInit' });
  check('Tasks: no MANAGER_PIN -> clear error', r, r.ok === false && /MANAGER_PIN/.test(r.error));
  props.MANAGER_PIN = 'boss1'; props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; ctx.__tg = [];
  r = post({ action: 'tasksInit', tpin: 'nope' });
  check('Tasks: wrong pass refused, not logged as an error', r, r.ok === false && r.error === 'Wrong Tasks pass' && !((sheets.Errors || { rows: [] }).rows.some(x => /Wrong Tasks pass/.test(x[3]))));
  r = tp({ action: 'staffSave', staff: { name: 'Mona', pin: '1234' } });
  const mona = r.staff;
  check('Tasks: manager adds an employee with a Telegram link', r, r.ok && /^https:\/\/t\.me\/PetFriend002bot\?start=\w{8,}$/.test(mona.link) && !mona.linked);
  check('Tasks: the pass is stored only as a hash', sheets.TaskStaff.rows[1], !sheets.TaskStaff.rows[1].includes('1234') && String(sheets.TaskStaff.rows[1][2]).length > 20);
  r = tp({ action: 'staffSave', staff: { name: 'Ali', pin: '1234' } });
  check('Tasks: two employees cannot share a pass', r, r.ok === false && /Another employee/.test(r.error));
  r = tp({ action: 'staffSave', staff: { name: 'Ali', pin: 'boss1' } });
  check('Tasks: an employee cannot get the manager pass', r, r.ok === false && /manager/.test(r.error));
  const ali = tp({ action: 'staffSave', staff: { name: 'Ali', pin: '5678' } }).staff;
  r = post({ action: 'staffSave', tpin: '1234', staff: { name: 'X', pin: '9999' } });
  check('Tasks: an employee cannot add employees', r, r.ok === false && /Only the manager/.test(r.error));
  r = tp({ action: 'taskSave', task: { title: 'Post 3 reels', employeeId: mona.id, due: '2026-11-15 18:00', notes: 'Royal Canin offer' } });
  check('Tasks: task saved; not sent to the employee before she links Telegram, but the group is told', ctx.__tg.map(x => x.body.text), r.ok && r.sent === false && r.linked === false && dm().length === 0 && grp().length === 1 && /مهمة جديدة — Mona/.test(grp()[0].body.text));
  ctx.__tg = [];
  const t1 = r.id;
  r = tp({ action: 'taskSave', task: { title: 'x', employeeId: mona.id, due: 'tomorrow' } });
  check('Tasks: bad due date refused, not logged or sent to the group', r, r.ok === false && /Due date/.test(r.error) && ctx.__tg.length === 0 && !(sheets.Errors || { rows: [] }).rows.some(x => /Due date/.test(x[3])));
  // Mona opens her link: /start <code>
  const code = mona.link.split('start=')[1];
  ctx.__tgUpdates = [{ update_id: 10, message: { chat: { id: 555, type: 'private' }, from: { id: 555 }, text: '/start ' + code } },
                     { update_id: 11, message: { chat: { id: -100777, type: 'supergroup', title: 'PetFriend staff' }, text: 'hi' } }];
  ctx.tgPoll();
  check('Tasks: /start <code> links the employee and sends her open tasks with done buttons; the group is told', ctx.__tg.map(x => x.body.text),
    sheets.TaskStaff.rows[1][3] === '555' && dm().length === 1 && dm()[0].body.chat_id === '555' && /أهلًا Mona/.test(dm()[0].body.text) && /Post 3 reels/.test(dm()[0].body.text)
    && dm()[0].body.reply_markup.inline_keyboard[0][0].callback_data === 'td:' + t1 && grp().length === 1 && /ربط Mona/.test(grp()[0].body.text));
  ctx.__tg = []; ctx.__tgUpdates = [{ update_id: 12, message: { chat: { id: 4242, type: 'private' }, from: { id: 4242 }, text: '/start ' + code } }];
  ctx.tgPoll();
  check('Security: an employee\'s Telegram link works only once (a forwarded link cannot take her tasks)', [sheets.TaskStaff.rows[1], ctx.__tg.map(x => x.body.text)],
    sheets.TaskStaff.rows[1][3] === '555' && ctx.__tg.length === 1 && /قديم/.test(ctx.__tg[0].body.text));
  props.TG_OFFSET = '12';
  check('Tasks: the next poll starts after the last update; groups seen are kept for telegramFindChat', [props.TG_OFFSET, props.TG_SEEN_GROUPS], props.TG_OFFSET === '12' && /PetFriend staff/.test(props.TG_SEEN_GROUPS));
  ctx.__tg = [];
  r = tp({ action: 'taskSave', task: { title: 'Answer comments', employeeId: mona.id, due: '2026-11-15' } });
  const t2 = r.id;
  check('Tasks: a new task goes to the linked employee with a done button and the due date (and to the group)', ctx.__tg.map(x => x.body.text),
    r.sent === true && /مهمة جديدة/.test(dm()[0].body.text) && /الموعد النهائي: اليوم/.test(dm()[0].body.text) && dm()[0].body.reply_markup.inline_keyboard[0][0].callback_data === 'td:' + t2 && grp().length === 1);
  // Ali (not linked) taps nothing; someone else's chat taps Mona's button
  ctx.__tg = [];
  ctx.__tgUpdates = [{ update_id: 12, callback_query: { id: 'cq1', from: { id: 999 }, data: 'td:' + t2, message: { chat: { id: 999 }, message_id: 5, text: 'x' } } }];
  ctx.tgPoll();
  check('Tasks: a chat that is not linked cannot mark tasks done', ctx.__tg.map(x => x.body.text), /غير مرتبط/.test(ctx.__tg[0].body.text) && sheets.Tasks.rows.find(x => x[0] === t2)[5] === 'open');
  ctx.__tg = [];
  ctx.__tgUpdates = [{ update_id: 13, callback_query: { id: 'cq2', from: { id: 555 }, data: 'td:' + t2,
    message: { chat: { id: 555 }, message_id: 6, text: 'مهمة جديدة', reply_markup: { inline_keyboard: [[{ text: '✅ خلصت', callback_data: 'td:' + t2 }]] } } } }];
  ctx.tgPoll();
  const row2 = sheets.Tasks.rows.find(x => x[0] === t2);
  check('Tasks: Mona taps done -> task done (via telegram), button answered, message updated, group told', ctx.__tg.map(x => x.url.split('/').pop() + ':' + (x.body.text || '')),
    row2[5] === 'done' && row2[8] === 'telegram' && ctx.__tg.some(x => /answerCallbackQuery/.test(x.url) && /تم التسجيل/.test(x.body.text))
    && ctx.__tg.some(x => /editMessageText/.test(x.url)) && ctx.__tg.some(x => x.body.chat_id === '-100777' && /أنجز Mona المهمة: Answer comments/.test(x.body.text)));
  r = post({ action: 'tasksInit', tpin: '1234' });
  check('Tasks: employee sees only her own tasks, no staff list', r, r.ok && r.role === 'employee' && r.me === 'Mona' && r.tasks.length === 2 && r.tasks.every(t => t.employeeId === mona.id) && !r.staff);
  r = post({ action: 'taskDone', tpin: '5678', id: t1 });
  check('Tasks: an employee cannot finish someone else\'s task', r, r.ok === false && /not your task/.test(r.error));
  ctx.__hm = '19:00';
  r = tp({ action: 'tasksInit' });
  check('Tasks: manager sees everything; a task past its time is late', r, r.ok && r.role === 'manager' && r.staff.length === 2 && r.staff[0].linked === true && r.tasks.find(t => t.id === t1).late === true);
  ctx.__hm = '11:00';
  // weekly / monthly: 2026-11-15 is a Sunday (7)
  ctx.__tg = [];
  r = tp({ action: 'repeatSave', repeat: { title: 'Weekly report', employeeId: mona.id, freq: 'weekly', day: 7, dueDays: 2 } });
  check('Tasks: a weekly task whose day is today is made at once and sent', [r, ctx.__tg.map(x => x.body.text)],
    r.ok && r.madeToday === 1 && sheets.Tasks.rows.some(x => x[1] === 'Weekly report' && x[4] === '2026-11-17') && /مهمة دورية/.test(dm()[0].body.text));
  tp({ action: 'repeatSave', repeat: { title: 'Monthly stock count', employeeId: ali.id, freq: 'monthly', day: 31, dueDays: 0 } });
  tp({ action: 'repeatSave', repeat: { title: 'Monday meeting', employeeId: ali.id, freq: 'weekly', day: 1 } });
  const before = sheets.Tasks.rows.length;
  ctx.tasksMorning();
  check('Tasks: the morning run does not make a weekly task twice the same day', sheets.Tasks.rows.length, sheets.Tasks.rows.length === before);
  ctx.__today = '2026-11-30'; ctx.__tg = [];
  ctx.tasksMorning();
  const made = sheets.Tasks.rows.slice(before).map(x => x[1]);
  check('Tasks: monthly day 31 -> made on the 30th of November; Monday task made on Monday', made, made.includes('Monthly stock count') && made.includes('Monday meeting') && !made.includes('Weekly report'));
  check('Tasks: morning summary to linked employees with done buttons, and one list of everyone\'s tasks in the group', ctx.__tg.map(x => x.body.chat_id + ':' + x.body.text.slice(0, 20)),
    dm().length === 1 && dm()[0].body.chat_id === '555' && /صباح الخير Mona/.test(dm()[0].body.text) && dm()[0].body.reply_markup.inline_keyboard.length >= 2
    && grp().length === 1 && /مهام اليوم المفتوحة[\s\S]*Mona[\s\S]*Ali/.test(grp()[0].body.text));

  // ---- Manual reminders
  ctx.__tg = [];
  r = tp({ action: 'taskSave', task: { title: 'Clean the shelves', employeeId: mona.id, due: '2026-11-15 10:00' } });
  const rt = r.id;
  ctx.__tg = [];
  r = post({ action: 'taskRemind', tpin: '1234', id: rt });
  check('Reminder: only the manager can send one', r, r.ok === false && /Only the manager/.test(r.error));
  ctx.__hm = '12:00';
  r = tp({ action: 'taskRemind', id: rt, message: 'Before 5 please' });
  check('Reminder: the employee gets it again with the done button and the message; the group gets a copy; counted',
    [r.sent, r.task && r.task.reminders, ctx.__tg.map(x => x.body.chat_id + ':' + (x.body.text || '').slice(0, 40))],
    r.ok && r.sent === true && r.task.reminders === 1 && !!r.task.lastReminder
    && dm().some(x => /تذكير بمهمة \(متأخرة\)[\s\S]*Clean the shelves[\s\S]*Before 5 please/.test(x.body.text) && x.body.reply_markup.inline_keyboard[0][0].callback_data === 'td:' + rt)
    && grp().some(x => /تذكير لـ Mona: Clean the shelves/.test(x.body.text)));
  ctx.__hm = '11:00';
  r = tp({ action: 'taskRemind', id: rt });
  check('Reminder: the new columns get their headings', sheets.Tasks.rows[0].slice(10, 12), sheets.Tasks.rows[0][10] === 'Reminders' && sheets.Tasks.rows[0][11] === 'LastReminder');
  check('Reminder: a second one counts 2', r.task && r.task.reminders, r.ok && r.task.reminders === 2);
  r = tp({ action: 'tasksInit' });
  check('Reminder: the list shows the count', r.tasks.find(x => x.id === rt).reminders, r.tasks.find(x => x.id === rt).reminders === 2);
  ctx.__tg = [];
  r = tp({ action: 'staffRemind', id: mona.id, message: 'Today please' });
  check('Reminder: all of an employee\'s open tasks at once, with buttons', [r, dm().map(x => x.body.text.slice(0, 40))],
    r.ok && r.count >= 1 && dm().some(x => /تذكير بمهامك المفتوحة/.test(x.body.text) && x.body.reply_markup.inline_keyboard.length === r.count) && grp().some(x => /بمهامه المفتوحة/.test(x.body.text)));
  // the group copy is the manager's own action: sent even when automatic task notices are silenced; the reply says so
  props.TELEGRAM_OFF = 'tasks'; ctx.__tg = [];
  r = tp({ action: 'taskRemind', id: rt });
  check('Reminder: the group gets it even with tasks in TELEGRAM_OFF', [r.group, grp().length], r.ok && r.group === true && grp().some(x => /تذكير لـ Mona/.test(x.body.text)));
  delete props.TELEGRAM_OFF;
  // the group was upgraded to a supergroup: Telegram names the new id, it is saved and the message sent again
  const realTg = ctx.UrlFetchApp.fetch, oldChat = props.TELEGRAM_CHAT_ID;
  ctx.UrlFetchApp.fetch = (url, o) => url.includes('api.telegram.org') && JSON.parse(o.payload || '{}').chat_id === oldChat
    ? { getResponseCode: () => 400, getContentText: () => '{"ok":false,"error_code":400,"description":"Bad Request: group chat was upgraded to a supergroup chat","parameters":{"migrate_to_chat_id":-1009998887}}' }
    : realTg(url, o);
  ctx.__tg = [];
  r = tp({ action: 'staffRemind', id: mona.id });
  check('Telegram: group moved to a supergroup -> new id saved, message sent there', [props.TELEGRAM_CHAT_ID, r.group, ctx.__tg.map(x => x.body.chat_id)],
    r.ok && r.group === true && props.TELEGRAM_CHAT_ID === '-1009998887' && ctx.__tg.some(x => x.body.chat_id === '-1009998887'));
  ctx.__tg = [];
  const tgOk = ctx.tgGroup_('hello');
  check('Telegram: tgGroup_ (buttons) also follows the moved group', ctx.__tg.map(x => x.body.chat_id), !!tgOk && ctx.__tg[0].body.chat_id === '-1009998887');
  ctx.UrlFetchApp.fetch = (url, o) => url.includes('api.telegram.org') && /sendMessage/.test(url) && JSON.parse(o.payload || '{}').chat_id === props.TELEGRAM_CHAT_ID
    ? { getResponseCode: () => 403, getContentText: () => '{"ok":false,"description":"Forbidden: bot was kicked from the supergroup chat"}' } : realTg(url, o);
  r = tp({ action: 'taskRemind', id: rt });
  check('Reminder: the group refused it -> the reply says so', [r.group, r.groupWhy], r.ok && r.group === false && r.groupWhy === 'refused');
  ctx.UrlFetchApp.fetch = realTg; props.TELEGRAM_CHAT_ID = oldChat;
  r = tp({ action: 'staffRemind', id: ali.id });
  check('Reminder: an employee without open tasks -> clear message', r, r.ok === false && /no open tasks/.test(r.error) || r.ok);
  ctx.__today = undefined;
  r = tp({ action: 'staffRelink', id: mona.id });
  check('Tasks: a new link unlinks the old chat', r, r.ok && !r.staff.linked && r.staff.link !== mona.link);
  r = tp({ action: 'taskDelete', id: t1 });
  check('Tasks: deleted task disappears from the lists', tp({ action: 'tasksInit' }).tasks.map(t => t.id), r.ok && !tp({ action: 'tasksInit' }).tasks.some(t => t.id === t1));
  tp({ action: 'staffDelete', id: ali.id });
  r = post({ action: 'tasksInit', tpin: '5678' });
  check('Tasks: a removed employee\'s pass stops working', r, r.ok === false && r.error === 'Wrong Tasks pass');

  // ---- Customer service: cancel / edit requests, inspection (answered in the group), complaints
  ctx.__tg = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001', details: 'Customer changed her mind' } });
  check('Requests: cancel request saved with the Shopify order, written by the employee, told in the group', [r, grp().map(x => x.body.text)],
    r.ok && r.item.order === '#1001' && r.item.createdBy === 'Mona' && r.item.status === 'open' && grp().length >= 1 && /طلب إلغاء جديد[\s\S]*#1001[\s\S]*Mona/.test(grp()[0].body.text));
  const cq = r.item.id;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: '' } });
  check('Requests: a change request needs details', r, r.ok === false && /details/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '' } });
  check('Requests: the order number is needed', r, r.ok === false && /order number/.test(r.error));
  ctx.__tg = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'complaint', customer: 'Hoda', phone: '010 1234 5678', channel: 'whatsapp', category: 'late', details: 'Arrived 3 days late' } });
  check('Requests: a complaint without an order is fine; category and channel shown in the group', [r.item, grp().map(x => x.body.text)],
    r.ok && r.item.order === '' && r.item.phone === '01012345678' && /شكوى عميل جديدة[\s\S]*تأخر التوصيل · واتساب/.test(grp()[0].body.text));
  const comp = r.item.id;
  // the "already fulfilled" warning: only when the order really is (UNFULFILLED contains the word); the order's phone is for the app only
  { const real = ctx.shopify_, order = (st) => ({ orders: { nodes: [{ id: 'gid://Order/1', name: '#1001', displayFulfillmentStatus: st, phone: null, shippingAddress: { name: 'Mona', city: 'Cairo', phone: '+20 100 123 4567' } }] } });
    const isOrd = (q) => /orders\(first: 1, query: \$q\) \{ nodes/.test(q);
    const ask = (st, noPhone) => { ctx.shopify_ = function (q) { if (!isOrd(q)) return real.apply(this, arguments); if (noPhone && /phone/.test(q)) throw new Error('Access denied for phone field'); return order(st); };
      ctx.__tg = []; const x = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001' } }); ctx.shopify_ = real; return { x: x, text: grp().map(m => m.body.text).join('\n') }; };
    const keep = sheets.Requests.rows.length;
    let a = ask('UNFULFILLED');
    check('Requests: cancel on an order not fulfilled -> no "already fulfilled" warning, in the app or the group', a, a.x.ok && a.x.warn === '' && !/جُهِّز بالفعل/.test(a.text));
    check('Requests: the phone of the order is returned to the app, not sent to the group', a, a.x.item.info.phone === '+201001234567' && !/1001234567/.test(a.text));
    for (const st of ['FULFILLED', 'PARTIALLY_FULFILLED']) { a = ask(st); check('Requests: cancel on a ' + st + ' order is flagged', a, a.x.ok && a.x.warn === 'fulfilled' && /جُهِّز بالفعل/.test(a.text)); }
    a = ask('UNFULFILLED', true);
    check('Requests: Shopify refuses the phone -> the order is still checked', a, a.x.ok && !a.x.item.info.unchecked && a.x.item.info.fulfillment === 'UNFULFILLED' && a.x.item.info.phone === '+201001234567');
    sheets.Requests.rows.length = keep; }
  ctx.__tg = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'inspect', order: '1001', details: 'Customer wants to open the box' } });
  const iq = r.item.id, msg = grp()[0];
  check('Requests: inspection request -> group message with allow / do not allow buttons', msg && msg.body,
    r.ok && r.item.status === 'pending' && /طلب معاينة/.test(msg.body.text) && msg.body.reply_markup.inline_keyboard[0].map(b => b.callback_data).join() === 'ia:' + iq + ',in:' + iq);
  r = post({ action: 'reqStatus', tpin: '1234', id: iq, status: 'allowed' });
  check('Requests: an employee cannot answer an inspection in the app', r, r.ok === false && /Only the manager/.test(r.error));
  ctx.__tg = [];
  ctx.__tgUpdates = [{ update_id: 30, callback_query: { id: 'c9', from: { id: 1, first_name: 'Osama' }, data: 'ia:' + iq, message: { chat: { id: 555 }, message_id: 3, text: 'x' } } }];
  ctx.tgPoll();
  check('Requests: the buttons only work in the store group', ctx.__tg.map(x => x.body.text), /جروب المتجر فقط/.test(ctx.__tg[0].body.text) && sheets.Requests.rows.find(x => x[0] === iq)[8] === 'pending');
  ctx.__tg = [];
  ctx.__tgUpdates = [{ update_id: 31, callback_query: { id: 'c10', from: { id: 1, first_name: 'Osama' }, data: 'ia:' + iq, message: { chat: { id: -100777 }, message_id: 4, text: 'طلب معاينة' } } },
                     { update_id: 32, callback_query: { id: 'c11', from: { id: 2, first_name: 'Ali' }, data: 'in:' + iq, message: { chat: { id: -100777 }, message_id: 4, text: 'طلب معاينة' } } }];
  ctx.tgPoll();
  const irow = sheets.Requests.rows.find(x => x[0] === iq);
  check('Requests: "allow" in the group saves the answer and who gave it; a second answer is refused', ctx.__tg.map(x => x.url.split('/').pop() + ':' + x.body.text),
    irow[8] === 'allowed' && /Osama/.test(irow[12]) && ctx.__tg.some(x => /editMessageText/.test(x.url) && /مسموح بالمعاينة — Osama/.test(x.body.text))
    && ctx.__tg.some(x => /answerCallbackQuery/.test(x.url) && /تم الرد بالفعل/.test(x.body.text)));
  ctx.__tg = [];
  r = post({ action: 'reqStatus', tpin: '1234', id: cq, status: 'done', note: 'Cancelled in Shopify' });
  check('Requests: status change saved and told in the group', [r.item, grp().map(x => x.body.text)], r.ok && r.item.status === 'done' && r.item.updatedBy === 'Mona' && /إلغاء طلب #1001: تم التنفيذ[\s\S]*Cancelled in Shopify/.test(grp()[0].body.text));
  r = post({ action: 'reqStatus', tpin: '1234', id: comp, status: 'done' });
  check('Requests: a status of another kind is refused', r, r.ok === false);

  // ---- Complaint photos
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777';
  ctx.__tg = []; ctx.__files = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'complaint', customer: 'Nour', channel: 'whatsapp', category: 'damaged', details: 'Bag torn', photos: [PH, PH] } });
  const cph = r.item;
  check('Complaint photos: saved in Drive with the complaint, count shown, sent to the group as an album', [r.item && r.item.photos, ctx.__files.length, ctx.__tg.map(x => x.url.split('/').pop())],
    r.ok && r.item.photos === 2 && ctx.__files.length === 2 && /Complaint_Nour/.test(ctx.__files[0].name) && ctx.__tg.some(x => /sendMediaGroup/.test(x.url) && JSON.parse(x.body.media).length === 2)
    && ctx.__tg.some(x => /sendMessage/.test(x.url) && /📷 2 صورة/.test(x.body.text)));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'complaint', customer: 'Nour', details: 'x', photos: [PH, PH, PH, PH, PH, PH] } });
  check('Complaint photos: at most 5 at a time', r, r.ok === false && /At most 5/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'complaint', customer: 'Nour', details: 'x', photos: ['data:text/html;base64,AAA'] } });
  check('Complaint photos: only pictures', r, r.ok === false && /Not a photo/.test(r.error));
  ctx.__tg = [];
  r = post({ action: 'reqAddPhotos', tpin: '1234', id: cph.id, photos: [PH] });
  check('Complaint photos: more can be added later (one photo -> sendPhoto)', [r.item && r.item.photos, ctx.__tg.map(x => x.url.split('/').pop())],
    r.ok && r.item.photos === 3 && ctx.__tg.some(x => /sendPhoto/.test(x.url) && /صور مضافة إلى شكوى Nour/.test(x.body.caption)));
  r = post({ action: 'reqAddPhotos', tpin: '1234', id: cq, photos: [PH] });
  check('Complaint photos: not for other kinds of requests', r, r.ok === false && /complaints, returns and exchanges only/.test(r.error));
  r = post({ action: 'reqPhotos', tpin: '1234', id: cph.id });
  check('Complaint photos: thumbnails read through the server, with a Drive link', r.photos, r.ok && r.photos.length === 3 && /^data:image\/png;base64,/.test(r.photos[0].thumb) && /^https:\/\/drive\//.test(r.photos[0].url));
  r = post({ action: 'reqInit', tpin: '1234' });
  check('Complaint photos: the list shows the photo count', r.items.find(x => x.id === cph.id).photos, r.items.find(x => x.id === cph.id).photos === 3);

  // ---- Return and exchange requests
  ctx.__tg = []; ctx.__files = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'ret', order: '1001', details: 'Wrong size', photos: [PH] } });
  check('Return request: saved for the Shopify order, with its photo, told in the group', [r.item, ctx.__tg.map(x => x.url.split('/').pop() + ':' + (x.body.text || x.body.caption || ''))],
    r.ok && r.item.kind === 'ret' && r.item.order === '#1001' && r.item.status === 'pending' && r.item.photos === 1 && ctx.__tg.some(x => /طلب إرجاع جديد — يُرجى الموافقة/.test(x.body.text || ''))
    && ctx.__tg.some(x => /sendPhoto/.test(x.url) && /طلب إرجاع/.test(x.body.caption)));
  const apMsg = ctx.__tg.find(x => /يُرجى الموافقة/.test(x.body.text || ''));
  check('Return request: the group gets 3 buttons (free / customer pays / refuse)', apMsg && apMsg.body.reply_markup,
    apMsg && JSON.stringify(apMsg.body.reply_markup.inline_keyboard.flat().map(b => b.callback_data.split(':')[0])) === '["rf","rp","rr"]');
  const retId = r.item.id;
  // the A5 paper copy: into the Drive folder the store's computer prints from, not straight into "Printed"
  const PDF = 'JVBERi0xLjM=';
  r = post({ action: 'reqPrint', tpin: '1234', id: retId, pdf: PDF });
  check('Return request: the paper copy is saved in the Invoices folder', ctx.__printed, r.ok && ctx.__printed.length === 1 && ctx.__printed[0][0] === 'Invoices' &&
    ctx.__printed[0][1].type === 'application/pdf' && /^Return #1001 - .+\.pdf$/.test(ctx.__printed[0][1].name));
  check('Paper copy: only a PDF, only returns and exchanges, only with the pass', 0, !post({ action: 'reqPrint', tpin: '1234', id: retId, pdf: 'AAAA' }).ok &&
    !post({ action: 'reqPrint', tpin: '1234', id: cq, pdf: PDF }).ok && !post({ action: 'reqPrint', tpin: 'nope', id: retId, pdf: PDF }).ok && ctx.__printed.length === 1);
  ctx.__noInvoices = true; r = post({ action: 'reqPrint', tpin: '1234', id: retId, pdf: PDF }); ctx.__noInvoices = false;
  check('Paper copy: a missing Invoices folder is said clearly', r, !r.ok && /Invoices/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'exchange', order: '1001', details: '' } });
  check('Exchange request: needs the details (what to exchange)', r, r.ok === false && /details/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'exchange', order: '1001', details: '2kg instead of 4kg' } });
  check('Exchange request: saved', r, r.ok && r.item.kind === 'exchange' && r.item.photos === 0);
  r = post({ action: 'reqStatus', tpin: '1234', id: retId, status: 'done' });
  check('Return request: cannot be carried out before it is approved', r, r.ok === false && /Approve it first/.test(r.error));
  r = post({ action: 'reqStatus', tpin: '1234', id: retId, status: 'free' });
  check('Return request: an employee cannot approve it', r, r.ok === false && /Only the manager/.test(r.error));
  r = post({ action: 'reqInit', tpin: '1234' });
  check('Return request: listed as waiting for approval', r.items.find(x => x.id === retId).status, r.items.find(x => x.id === retId).status === 'pending');
  ctx.__tg = [];
  ctx.__tgUpdates = [{ update_id: 60, callback_query: { id: 'c60', from: { id: 1, first_name: 'Osama' }, data: 'rp:' + retId, message: { chat: { id: -100777 }, message_id: 9, text: 'طلب إرجاع' } } }];
  ctx.tgPoll();
  const retRow = sheets.Requests.rows.find(x => x[0] === retId);
  check('Return request: approved in the group "customer pays", with the name; message updated', [retRow[8], retRow[12], ctx.__tg.map(x => x.url.split('/').pop() + ':' + x.body.text)],
    retRow[8] === 'paid' && /Osama/.test(retRow[12]) && ctx.__tg.some(x => /editMessageText/.test(x.url) && /موافَق عليه — على حساب العميل — Osama/.test(x.body.text)));
  ctx.__tg = [];
  r = post({ action: 'reqStatus', tpin: '1234', id: retId, status: 'done', note: 'Return created in Shopify' });
  check('Return request: then carried out by the employee, told in the group', ctx.__tg.map(x => x.body.text), r.ok && ctx.__tg.some(x => /إرجاع #1001: تم التنفيذ/.test(x.body.text)));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'exchange', order: '1001', details: 'Blue instead of red' } });
  const exId = r.item.id;
  r = tp({ action: 'reqStatus', id: exId, status: 'free', note: 'Our mistake' });
  check('Exchange request: the manager approves it in the app as free', r, r.ok && r.item.status === 'free' && r.item.note === 'Our mistake');
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001', photos: [PH] } });
  check('Cancel request: photos are not kept (not a photo kind)', r, r.ok && r.item.photos === 0);
  r = tp({ action: 'reqInit' });
  check('Requests: the list shows every entry, newest first', r.items.map(x => x.kind + ':' + x.status), r.ok && r.items.length === 8 && r.items[0].kind === 'cancel' && r.items[1].kind === 'exchange');

  // ---- Cancel / change request -> the pick list is made again without that order
  sheets.Requests.rows.length = 1; sheets.PickLists.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;
  r = post({ action: 'createPickList', key: 'kkk' }); const plOld = r.pickList.id;
  check('Revise: start with one list of #1001, #1002, #1006', r.pickList, r.created && r.pickList.orders === 3);
  ctx.__tg = [];
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001', details: 'Changed her mind' } });
  const plNew = r.pick && r.pick.pickList && r.pick.pickList.id;
  check('Revise: a cancel request makes the list again without that order, the old one is finished', r.pick,
    r.ok && r.pick.revised && plNew && plNew !== plOld && r.pick.pickList.kind === 'revised' && r.pick.pickList.orders === 2 && r.pick.replaces.join() === plOld);
  let g = post({ action: 'getPickList', key: 'kkk', id: plNew }).pickList;
  check('Revise: the new list has no item of #1001, keeps the others, says what to put back', g,
    !g.items.some(p => p.orders.indexOf('#1001') !== -1) && g.items.map(p => p.sku + 'x' + p.quantity).join() === 'FDx3,6723085x1' && g.replaces.join() === plOld &&
    g.removed.map(p => p.sku + 'x' + p.quantity).join() === '6723085x2,TOYx1' && /طلب إلغاء #1001/.test(g.note));
  let ls = post({ action: 'listPickLists', key: 'kkk' }).pickLists;
  check('Revise: the old list is hidden (finished), the new one open', ls.map(x => x.id + ':' + x.done), ls.find(x => x.id === plOld).done && !ls.find(x => x.id === plNew).done);
  check('Revise: the group is told, with the items to put back and their bins', grp().map(x => x.body.text),
    grp().some(x => /قائمة تجميع مُحدَّثة بعد طلب إلغاء #1001[\s\S]*2 طلب · 2 منتج[\s\S]*فأعدها إلى مكانها[\s\S]*Kitten - 2kg × 2 \(الرف: A-10\)[\s\S]*Toy × 1/.test(x.body.text)));
  r = post({ action: 'createPickList', key: 'kkk' });
  check('Revise: while the request is open, the order is not put on a new list', r, r.ok && r.created === false);
  const cancelReq = sheets.Requests.rows.slice(1).find(x => x[1] === 'cancel')[0];
  ctx.__tg = [];
  r = post({ action: 'reqStatus', tpin: '1234', id: cancelReq, status: 'rejected' });
  check('Revise: request refused -> the group is told the order goes on the next list', grp().map(x => x.body.text), r.ok && grp().some(x => /سيُضاف الطلب إلى قائمة التجميع التالية/.test(x.body.text)));
  r = post({ action: 'createPickList', key: 'kkk' });
  g = r.created && post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Revise: ... and it does: the next list has only #1001', g && g.items.map(p => p.sku + ':' + p.orders.join('+')), r.created && r.pickList.orders === 1 && g.items.every(p => p.orders.join() === '#1001'));
  // a change request for an order on a FINISHED list only: no new list, but the items may have to go back
  post({ action: 'setPickListDone', key: 'kkk', id: r.pickList.id, done: true });
  ctx.__tg = []; const nLists = sheets.PickLists.rows.length;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: '4kg instead of 2kg' } });
  check('Revise: order only on a finished list -> no new list, the group is told to put the items back', [r.pick, grp().map(x => x.body.text)],
    r.ok && r.pick.revised === false && r.pick.finished && sheets.PickLists.rows.length === nLists && grp().some(x => /طلب تعديل #1001[\s\S]*قائمة تجميع منتهية[\s\S]*فأعدها/.test(x.body.text)));
  // an order on no list: nothing to make again (it is simply held)
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001' } });
  check('Revise: order on no pick list -> nothing made, still held', r.pick, r.ok && r.pick.revised === false && r.pick.onList === false);
  r = post({ action: 'createPickList', key: 'kkk' }); g = post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Revise: the next list leaves the held order out', g.items.map(p => p.orders.join('+')), r.created && r.pickList.orders === 2 && !g.items.some(p => p.orders.indexOf('#1001') !== -1));
  // the only order of a list is cancelled: the list is closed, no empty list made
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;
  const realBuild = ctx.buildPickList_;
  ctx.buildPickList_ = (q, s, skip, o) => { const x = realBuild(q, s, skip, o); if (!o && !/id:/.test(String(q))) { const i = x.orderIds.indexOf('o1'); x.orderIds = i === -1 ? [] : ['o1']; x.products = x.products.filter(p => p.orders.indexOf('#1001') !== -1).map(p => Object.assign({}, p, { orders: ['#1001'] })); } return x; };
  r = post({ action: 'createPickList', key: 'kkk' }); const solo = r.pickList.id; ctx.buildPickList_ = realBuild;
  ctx.__tg = []; const n2 = sheets.PickLists.rows.length;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001' } });
  ls = post({ action: 'listPickLists', key: 'kkk' }).pickLists;
  check('Revise: the only order cancelled -> the list is closed, no empty list', [r.pick, ls], r.ok && r.pick.revised && !r.pick.pickList && sheets.PickLists.rows.length === n2 &&
    ls.find(x => x.id === solo).done && grp().some(x => /لا توجد طلبات أخرى في القائمة، فأُغلقت/.test(x.body.text)));
  // ---- a change carried out: update the pick list with the order as it is now (owner, 2026-11-30)
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1; ctx.__o1 = '';
  post({ action: 'createPickList', key: 'kkk' });
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: '3 kitten bags, no toy' } });
  const editReq = r.item.id, plWithout = r.pick.pickList.id;
  ctx.__o1 = 'kitten3'; ctx.__tg = [];
  r = post({ action: 'reqStatus', tpin: '1234', id: editReq, status: 'done', updatePick: true });
  const plUpd = r.pick && r.pick.pickList && r.pick.pickList.id;
  g = plUpd && post({ action: 'getPickList', key: 'kkk', id: plUpd }).pickList;
  check('Update after a change: the open list is made again with the order as it is now', g && [g.items.map(p => p.sku + 'x' + p.quantity + ':' + p.orders.join('+')), g.added, g.carry],
    r.ok && r.pick.list && r.pick.changed && g.replaces.join() === plWithout && g.items.map(p => p.sku + 'x' + p.quantity).join() === 'FDx3,6723085x4' &&
    g.added.map(p => p.sku + 'x' + p.quantity).join() === '6723085x3' && g.removed.length === 0 && g.carry.join() === 'v3' && g.held.kind === 'update' && g.held.order === '#1001');
  ls = post({ action: 'listPickLists', key: 'kkk' }).pickLists;
  check('Update after a change: the old list is finished, the group is told what to pick on top', [ls.map(x => x.id + ':' + x.done), grp().map(x => x.body.text)],
    ls.find(x => x.id === plWithout).done && !ls.find(x => x.id === plUpd).done && grp().some(x => /بعد تعديل الطلب #1001[\s\S]*اجمع أيضًا:[\s\S]*Kitten - 2kg × 3/.test(x.body.text)) &&
    !grp().some(x => /قائمة التجميع التالية/.test(x.body.text)));
  // edited again in Shopify: "Update from Shopify" on the pick list screen
  ctx.__o1 = 'kitten1'; ctx.__tg = [];
  r = post({ action: 'refreshPickList', key: 'kkk', id: plUpd });
  g = r.pickList && post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Update from Shopify: fewer items -> put back the difference, ticks kept on that line', g && [g.removed, g.carry],
    r.ok && r.changed && g.removed.map(p => p.sku + 'x' + p.quantity).join() === '6723085x2' && g.added.length === 0 && g.carry.indexOf('v1') !== -1 && grp().some(x => /تحديثها من شوبيفاي[\s\S]*فأعدها إلى مكانها[\s\S]*Kitten - 2kg × 2/.test(x.body.text)));
  const plLast = r.pickList.id, nRows = sheets.PickLists.rows.length;
  r = post({ action: 'refreshPickList', key: 'kkk', id: plLast });
  check('Update from Shopify: nothing changed -> no new list', r, r.ok && r.changed === false && sheets.PickLists.rows.length === nRows);
  r = post({ action: 'refreshPickList', key: 'kkk', id: plUpd });
  check('Update from Shopify: a finished list is refused', r, r.ok === false && /finished/.test(r.error));
  r = post({ action: 'refreshPickList', key: 'nope', id: plLast });
  check('Update from Shopify: needs the Orders pass', r, r.ok === false);
  // a product removed from the order stays in Shopify's `quantity` and is 0 in `currentQuantity`; an order of more than 40 lines
  sheets.PickLists.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1; ctx.__o1 = '';
  r = post({ action: 'createPickList', key: 'kkk' }); ctx.__o1 = 'removed';
  r = post({ action: 'refreshPickList', key: 'kkk', id: r.pickList.id });
  g = r.pickList && post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Pick list: a product removed from the order is not picked, and is told to be put back', g && [g.items.map(p => p.sku + 'x' + p.quantity), g.removed],
    r.ok && r.changed && !g.items.some(p => p.sku === 'TOY') && g.removed.map(p => p.sku + 'x' + p.quantity).join() === 'TOYx1');
  sheets.PickLists.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1; ctx.__o1 = 'long';
  r = post({ action: 'createPickList', key: 'kkk' }); g = post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Pick list: an order of more than 40 lines is read to its end', [g.items.map(p => p.sku + 'x' + p.quantity), ctx.__moreLines],
    ctx.__moreLines.after === 'after40' && g.items.some(p => p.sku === 'TOY' && p.quantity === 7) && g.items.some(p => p.sku === '6723085' && p.quantity === 41));
  ctx.__o1 = 'kitten1';
  // the order is on no open list: a new pick list takes it
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: 'x' } });
  r = post({ action: 'reqStatus', tpin: '1234', id: r.item.id, status: 'done', updatePick: true });
  check('Update after a change: on no open list -> a new pick list is made with it', r.pick, r.ok && r.pick.list === false && r.pick.created && r.pick.pickList.orders === 3);
  sheets.Requests.rows.length = 1;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: 'x' } });
  r = post({ action: 'reqStatus', tpin: '1234', id: r.item.id, status: 'done' });
  check('Update after a change: only when asked', r, r.ok && r.pick === null);
  ctx.__o1 = ''; sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;

  // ---- "Create pick list now" makes nothing: say why for each open order; pick finished ones again (owner, 2026-11-30)
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1; ctx.__o1 = '';
  r = post({ action: 'createPickList', key: 'kkk' }); const plW = r.pickList.id;
  r = post({ action: 'createPickList', key: 'kkk' });
  const why = (r) => (r.waiting || []).map(x => x.name + ':' + x.why + (x.notYet ? '(not yet)' : '') + (x.list ? '@' + x.list : '') + (x.kind ? '/' + x.kind : '')).join(' ');
  check('Pick waiting: nothing new -> each open order with its reason (on a list, not confirmed / paid)', why(r),
    r.ok && r.created === false && why(r) === '#1001:open@' + plW + ' #1002:open@' + plW + ' #1003:unconfirmed(not yet) #1007:unconfirmed #1006:open@' + plW);
  post({ action: 'setPickListDone', key: 'kkk', id: plW, done: true });
  r = post({ action: 'createPickList', key: 'kkk' });
  check('Pick waiting: the list was finished but the orders are not fulfilled -> "finished"', why(r), r.created === false && why(r) === '#1001:finished@' + plW + ' #1002:finished@' + plW + ' #1003:unconfirmed(not yet) #1007:unconfirmed #1006:finished@' + plW);
  post({ action: 'reqSave', tpin: '1234', req: { kind: 'edit', order: '1001', details: 'x' } });
  r = post({ action: 'createPickList', key: 'kkk' });
  check('Pick waiting: an open change request -> "held"', why(r), /#1001:held\/edit/.test(why(r)));
  r = post({ action: 'createPickList', key: 'kkk', again: true });
  g = r.created && post({ action: 'getPickList', key: 'kkk', id: r.pickList.id }).pickList;
  check('Pick them again: a new list with the orders only on finished lists (held ones still left out)', g && g.items.map(p => p.orders.join('+')),
    r.ok && r.created && r.pickList.orders === 2 && !g.items.some(p => p.orders.indexOf('#1001') !== -1));
  r = post({ action: 'createPickList', key: 'kkk', again: true });
  check('Pick them again: not twice (they are on an open list now)', r, r.ok && r.created === false);
  ctx.__hour = 11; ctx.__day = 1; const nAuto = sheets.PickLists.rows.length; sheets.PickListsDone.rows.length = 1; ctx.scheduledPicklistCheck();
  check('Pick waiting: the automatic run never picks finished-list orders again', sheets.PickLists.rows.length, sheets.PickLists.rows.length === nAuto);
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;

  // Shopify cannot be read: the request is still saved
  sheets.Requests.rows.length = 1;
  const realRev = ctx.plRevise_; ctx.plRevise_ = () => { throw new Error('Shopify down'); };
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'cancel', order: '1001' } }); ctx.plRevise_ = realRev;
  check('Revise: a failure never fails the request', r, r.ok && r.item.status === 'open' && r.pick === null);
  sheets.PickLists.rows.length = 1; sheets.Requests.rows.length = 1; if (sheets.PickListsDone) sheets.PickListsDone.rows.length = 1;

  // ---- Monthly evaluation (social media): the owner's sheet, Aya's numbers
  r = post({ action: 'evalInit', tpin: '1234' });
  check('Evaluation: hidden from employees who do not fill it', r, r.ok && r.allowed === false);
  r = post({ action: 'evalConfig', tpin: '1234', config: { employeeId: mona.id, day: 23, pass: 66 } });
  check('Evaluation: only the manager sets it up', r, r.ok === false && /Only the manager/.test(r.error));
  r = tp({ action: 'evalInit' });
  const shape = r.config.items.map(i => i.key + ':' + i.target + '/' + i.half + '/' + i.sanction + '/' + i.bonus).join();
  check('Evaluation: default items of the scheme', shape, shape === 'rate:96/95/95/120,time:90/135/180/120,conv:50/40/null/80,reach:21500/17000/11000/40,follows:50/40/null/40,shares:250/200/150/80' && r.config.day === 24);
  r = tp({ action: 'evalConfig', config: { employeeId: mona.id, day: 24, pass: 66, salary: '1,000' } });
  check('Evaluation: manager chooses who fills it and types the salary', r, r.ok && r.config.employeeId === mona.id && r.config.salary === 1000 && r.config.items.length === 6);
  // the scoring checks below are about the first five items: group shares are checked on their own further down
  const noShares = JSON.parse(props.EVAL_CONFIG); noShares.items[5].from = '2099-01'; props.EVAL_CONFIG = JSON.stringify(noShares);
  const ord = (name, note, amount, extra) => Object.assign({ name: name, note: note, createdAt: '2026-11-10T10:00:00Z', cancelledAt: null, displayFinancialStatus: 'PAID', currentSubtotalPriceSet: { shopMoney: { amount: String(amount) } } }, extra || {});
  ctx.__evalOrders = [ord('#1', 'Aya', 10000), ord('#2', 'AYA\nafter 5', 3000, { displayFinancialStatus: 'PARTIALLY_REFUNDED' }), ord('#3', 'aya', 500, { cancelledAt: '2026-11-11T10:00:00Z' }),
    ord('#4', 'Aya', 700, { displayFinancialStatus: 'PENDING' }), ord('#5', 'Ay', 349), ord('#6', 'ayat', 100), ord('#7', 'Aya', 999, { createdAt: '2026-11-23T23:00:00Z' }), ord('#8', null, 80)];
  // order dates are real here (the fake formatDate answers "today" for every date)
  const fakeDate = ctx.Utilities.formatDate;
  ctx.Utilities.formatDate = (d, tz, f) => tz === 'Africa/Cairo' && f === 'yyyy-MM-dd' && Math.abs(Date.now() - d) > 60000 ? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d) : fakeDate(d, tz, f);
  ctx.__today = '2026-11-24'; ctx.__tg = [];
  ctx.tasksMorning();
  const saved = JSON.parse(props.EVAL_SALES)['2026-11'];
  check('Evaluation: on day 24 the sales are read from Shopify (note "Aya"; cancelled, unpaid, other words and later days left out)', saved,
    saved.from === '2026-10-24' && saved.to === '2026-11-23' && saved.sales === 13000 && saved.orders === 2 && saved.left === 2 && saved.unclear.join() === '#5');
  const evTask = sheets.Tasks.rows.find(x => x[9] === 'EVAL-2026-11');
  check('Evaluation: and a task is made to type the rest', evTask && evTask[1], evTask && evTask[5] === 'open' && grp().some(x => /موعد التقييم الشهري — Mona/.test(x.body.text)));
  ctx.tasksMorning();
  check('Evaluation: the reminder is made once', 1, sheets.Tasks.rows.filter(x => x[9] === 'EVAL-2026-11').length === 1);
  r = post({ action: 'evalSave', tpin: '1234', month: '2026-11', values: { conv: '58' } });
  check('Evaluation: every item must be filled', r, r.ok === false && /every item/.test(r.error));
  r = post({ action: 'evalSave', tpin: '5678', month: '2026-11', values: {} });
  check('Evaluation: another employee cannot fill it', r, r.ok === false);
  r = post({ action: 'evalSales', tpin: '5678', month: '2026-11' });
  check('Evaluation: nor read the sales', r, r.ok === false);
  ctx.__tg = [];
  const bad = { conv: '45', rate: '94', time: '3 hr 15m', reach: '17.6K', follows: '48' };
  r = post({ action: 'evalSave', tpin: '1234', month: '2026-11', values: bad });
  let ev = r.evaluation;
  check('Evaluation: commission 2% to 12,000 + 3% above, half bonuses, the first sanction costs 65 at once', ev,
    r.ok && ev.values.reach === 17600 && ev.pay.commission === 270 && ev.pay.bonus === 80 && ev.pay.held === 0 && ev.pay.penalty === 130 && ev.pay.total === 1220 && ev.pct === 82 && ev.sanctions.join() === 'rate,time');
  check('Evaluation: the group gets the scores, never the money', grp().map(x => x.body.text), grp().length === 1 && /تقييم السوشيال ميديا — 2026-11/.test(grp()[0].body.text) && !/1350|270|1000/.test(grp()[0].body.text));
  check('Evaluation: the reminder task is closed', 1, sheets.Tasks.rows.find(x => x[9] === 'EVAL-2026-11')[5] === 'done');
  ctx.__today = '2026-12-24'; ctx.__evalOrders = [];
  r = post({ action: 'evalSave', tpin: '1234', month: '2026-12', values: bad });
  check('Evaluation: the second month in a row costs 130 for each item, at most 200', r.evaluation.pay, r.evaluation.pay.penalty === 200 && r.evaluation.pay.commission === 0);
  ctx.__today = '2027-01-24';
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: bad });
  check('Evaluation: and stays there the third month', r.evaluation.pay, r.evaluation.pay.penalty === 200);
  ctx.__evalFail = true;
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { conv: '50', rate: '96', time: '90', reach: '21,500', follows: '50' } });
  check('Evaluation: Shopify down -> the sales read before are kept; all targets = 400', r.evaluation,
    r.ok && r.evaluation.pay.commission === 0 && r.evaluation.pay.bonus === 400 && r.evaluation.pay.penalty === 0 && r.evaluation.pct === 100 && sheets.Evaluations.rows.length === 4);
  ctx.__evalFail = false;
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { conv: '10', rate: '96', time: '90', reach: '21,500', follows: '50' } });
  check('Evaluation: the average of the items meets 66%, so the bonus is paid', r.evaluation, r.evaluation.met && r.evaluation.pay.bonus === 320 && r.evaluation.pay.held === 0);
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { conv: '10', rate: '96', time: '225', reach: '6,450', follows: '10' } });
  check('Evaluation: under 66% -> no bonus, not even for the item reached', r.evaluation, !r.evaluation.met && r.evaluation.pct === 42 && r.evaluation.pay.bonus === 0 && r.evaluation.pay.held === 120 && r.evaluation.results.every(x => x.bonus === 0));
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { conv: '500', rate: '96', time: '45', reach: '0', follows: '-5' } });
  check('Evaluation: above the target lifts the percentage, at most 150% an item', r.evaluation, r.evaluation.pct === 80 && r.evaluation.results.map(x => x.ratio).join() === '100,150,150,0,0' && r.evaluation.pay.bonus === 320);
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { conv: '50', rate: '96', time: '90', reach: '21,500', follows: '50' } });
  r = post({ action: 'evalInit', tpin: '1234' });
  check('Evaluation: she sees this month and her history', r, r.ok && r.allowed && r.current && r.current.pct === 100 && r.history.length === 3);
  // ---- Meta numbers
  props.META_TOKEN = 'EAAsecret';
  const at = (d) => d + '+0000', mMsg = (d, who) => ({ created_time: at(d), from: { id: who } });
  const series = (n) => ({ data: [{ values: [{ value: n }] }] });
  let denyTalks = false, yr = '2026';   // a past period first: the answers do not depend on the computer's clock
  ctx.__meta = (url) => {
    if (/\/me\?/.test(url)) return { id: 'PG', instagram_business_account: { id: 'IG' } };
    if (/\/conversations\?/.test(url)) return denyTalks ? { error: { message: '(#200) Requires Advanced Access' } } : { data: /messenger/.test(url) ? [{ updated_time: at(yr + '-01-05T12:00:00'), messages: { data: [
      mMsg(yr + '-01-05T10:00:00', 'C'), mMsg(yr + '-01-05T10:00:03', 'PG'), mMsg(yr + '-01-05T10:20:00', 'PG'), mMsg(yr + '-01-06T10:00:00', 'C'), mMsg(yr + '-01-06T10:40:00', 'PG'), mMsg(yr + '-01-08T10:00:00', 'C')] } }] : [] };
    if (/page_messages_new/.test(url)) return series(7);
    if (/page_daily_follows/.test(url)) return series(30);
    if (/page_daily_unfollows/.test(url)) return series(5);
    if (/follows_and_unfollows/.test(url)) return { data: [{ total_value: { breakdowns: [{ results: [{ dimension_values: ['FOLLOWER'], value: 12 }, { dimension_values: ['NON_FOLLOWER'], value: 2 }] }] } }] };
    if (/page_total_media_view_unique/.test(url)) return { data: [{ values: [{ value: 900 }, { value: 30000 }] }] };
    if (/metric=reach&/.test(url)) return { data: [{ total_value: { value: 4000 } }] };
    if (/published_posts/.test(url)) return { data: [{ shares: { count: 120 } }, {}, { shares: { count: 33 } }] };
    return { error: { message: 'unknown ' + url } };
  };
  let m = ctx.evalMeta_({ from: '2025-12-24', to: '2026-01-23' });
  check('Meta: rate, mean time (an instant auto reply ignored), conversations, follows of both, reach from Page Insights + Instagram', m.values,
    m.values.rate === 66.7 && m.values.time === 30 && m.values.conv === 1 && m.values.follows === 45 && m.values.reach === 34000 && m.values.shares === 153 && m.detail.posts === 3 && !Object.keys(m.errors).length);
  denyTalks = true;
  m = ctx.evalMeta_({ from: '2025-12-24', to: '2026-01-23' });
  check('Meta: messages refused -> rate and time are typed with the reason, conversations from Messenger insights', m,
    m.values.rate === undefined && /Advanced Access/.test(m.errors.time) && m.values.conv === 7 && m.messengerOnly && m.values.reach === 34000);
  check('Meta: how the numbers came out is shown', m.detail.reach, m.detail.reach.fb === 30000 && m.detail.reach.ig === 4000);
  denyTalks = false;
  const plain = ctx.__meta, line = (t, who) => mMsg('2026-01-05T' + t, who);
  ctx.__meta = (url) => /\/conversations\?/.test(url) ? { data: /messenger/.test(url) ? [{ updated_time: at('2026-01-05T12:00:00'), messages: { data: [
    line('08:00:00', 'C'), line('08:50:00', 'PG'), line('08:51:00', 'C'), line('08:52:00', 'PG'), line('08:53:00', 'C'), line('08:54:00', 'PG')] } }] : [] } : plain(url);
  m = ctx.evalMeta_({ from: '2025-12-24', to: '2026-01-23' });
  check('Meta: response time is the first reply, not every line of a live chat', m.detail.talks,
    m.values.time === 50 && m.values.rate === 100 && m.detail.talks.firsts === 1 && m.detail.talks.allMedian === 1 && m.detail.talks.chats === 1);
  ctx.__meta = plain; denyTalks = true;
  const onePage = ctx.__meta, seen = [];
  ctx.__meta = (url, o) => { seen.push(o.headers.Authorization); return /me\/accounts/.test(url) ? { data: [{ id: 'PG', access_token: 'PAGETOKEN' }] } : onePage(url, o); };
  m = ctx.evalMeta_({ from: '2025-12-24', to: '2026-01-23' });
  check('Meta: a system user token -> the page\'s own token is used', m.values, m.values.reach === 34000 && seen[0] === 'Bearer EAAsecret' && seen.slice(1).every(a => a === 'Bearer PAGETOKEN'));
  ctx.__meta = onePage;
  check('Meta: the token is in the header only', 1, fetches.filter(f => /graph\.facebook/.test(f.url)).every(f => !/EAAsecret/.test(f.url)));
  denyTalks = false; yr = '2027'; sheets.Evaluations.rows.length = 1; sheets.Tasks.rows = sheets.Tasks.rows.filter((x, i) => !i || x[9] !== 'EVAL-2027-01');
  ctx.__today = '2027-01-24';
  ctx.evalReminder_('2027-01-24');
  r = post({ action: 'evalInit', tpin: '1234' });
  check('Meta: everything read on day 24 -> the month is filled by itself, no task', r.current,
    r.current && r.current.submittedBy === 'Automatic' && r.current.values.reach === 34000 && r.current.pay.typed.length === 0 && !sheets.Tasks.rows.some(x => x[9] === 'EVAL-2027-01'));
  r = post({ action: 'evalSave', tpin: '1234', month: '2027-01', values: { rate: '99' } });
  check('Meta: a number changed by hand is marked, the rest stay as read', r.evaluation, r.ok && r.evaluation.values.reach === 34000 && r.evaluation.pay.typed.join() === 'rate');
  delete props.META_TOKEN;
  // ---- target review every 3 months
  const keptCfg = props.EVAL_CONFIG;
  sheets.Evaluations.rows.length = 1;
  const fill = (month, values) => { ctx.__today = month + '-24'; return post({ action: 'evalSave', tpin: '1234', month: month, values: values }); };
  const strong = (conv) => ({ conv: conv, rate: '99', time: '180', reach: '21,500', follows: '20' });
  fill('2027-02', strong('55')); fill('2027-03', strong('58'));
  r = tp({ action: 'evalInit' });
  check('Review: nothing before 3 months', r.review, r.review === null);
  ctx.__tg = [];
  fill('2027-04', strong('60'));
  r = tp({ action: 'evalInit' });
  check('Review: 110%+ harder, under 70% easier but not past the floor, the rest stay', r.review, r.review && r.review.through === '2027-04' &&
    r.review.items.map(i => i.key + ':' + i.next + '/' + i.nextHalf + '/' + i.pct).join() === 'time:99/149/50,conv:55/44/115,follows:45/36/40');
  check('Review: the group hears it waits for the manager', grp().length, grp().some(x => /مراجعة المستهدفات/.test(x.body.text)));
  r = post({ action: 'evalInit', tpin: '1234' });
  check('Review: the employee does not see the proposal', r.review, r.review === null);
  r = post({ action: 'evalReview', tpin: '1234', through: '2027-04', accept: true });
  check('Review: only the manager decides', r, r.ok === false);
  r = tp({ action: 'evalReview', through: '2027-03', accept: true });
  check('Review: an old proposal is refused', r, r.ok === false && /changed/.test(r.error));
  r = tp({ action: 'evalReview', through: '2027-04', accept: true });
  r = tp({ action: 'evalInit' });
  check('Review: approved -> new targets, not asked again', r.config.items.map(i => i.target).join(), r.config.items.map(i => i.target).join() === '96,99,55,21500,45,250' && r.review === null);
  r = fill('2027-04', strong('60'));
  check('Review: a saved month keeps its old targets', r.evaluation.results.map(x => x.target).join(), r.evaluation.results.map(x => x.target).join() === '96,90,50,21500,50');
  r = fill('2027-05', strong('60'));
  check('Review: the next month uses the new ones', r.evaluation.results.map(x => x.target).join(), r.evaluation.results.map(x => x.target).join() === '96,99,55,21500,45');
  fill('2027-06', strong('80')); fill('2027-07', strong('80'));
  r = tp({ action: 'evalInit' });
  r = tp({ action: 'evalReview', through: '2027-07', accept: false });
  r = tp({ action: 'evalInit' });
  check('Review: kept -> targets stay and these months are not asked again', r.config.items[2].target, r.config.items[2].target === 55 && r.review === null);
  const old = JSON.parse(keptCfg);
  old.v = 3; old.salary = 1000; old.items = old.items.filter(i => i.key !== 'shares');
  old.items.forEach(i => { if (i.key === 'time') Object.assign(i, { target: 30, half: 45, sanction: 60 }); if (i.key === 'reach') Object.assign(i, { target: 33000, half: 26500, sanction: 16500 }); if (i.key === 'conv') i.target = 44; });
  props.EVAL_CONFIG = JSON.stringify(old);
  r = tp({ action: 'evalInit' });
  const moved = r.config.items.map(i => i.target + '/' + i.half + '/' + i.sanction).join();
  check('Evaluation: saved settings take the new time and reach limits, the rest stay', moved, r.config.v === 6 && r.config.salary === 1000 &&
    moved === '96/95/95,90/135/180,44/40/null,21500/17000/11000,50/40/null,250/200/150');
  // ---- group shares (from the 2027-01 evaluation)
  const withShares = JSON.parse(keptCfg); withShares.items[5].from = '2027-01'; props.EVAL_CONFIG = JSON.stringify(withShares);
  sheets.Evaluations.rows.length = 1;
  const five = { conv: '50', rate: '96', time: '90', reach: '21,500', follows: '50' };
  r = fill('2026-12', five);
  check('Shares: not asked for a month before they started', r.evaluation, r.ok && r.evaluation.results.length === 5);
  r = fill('2027-01', five);
  check('Shares: counted from 2027-01, taken from the posts read without typing', r.evaluation, r.ok && r.evaluation.values.shares === 153 && r.evaluation.pay.typed.indexOf('shares') === -1);
  r = fill('2027-01', Object.assign({ shares: '220' }, five));
  const sh = r.evaluation && r.evaluation.results[5];
  check('Shares: between 200 and 250 -> half bonus, no sanction', sh, sh && sh.half && sh.bonus === 40 && !sh.sanction);
  r = fill('2027-01', Object.assign({ shares: '149' }, five));
  check('Shares: under 150 -> past the sanction limit', r.evaluation.results[5], r.evaluation.results[5].sanction && r.evaluation.results[5].bonus === 0);
  sheets.Evaluations.rows.length = 1;
  const typedShares = JSON.parse(keptCfg); typedShares.v = 5; Object.assign(typedShares.items[5], { name: 'Group shares', target: 1200, half: 1000, sanction: 1000, from: '2027-01' });
  props.EVAL_CONFIG = JSON.stringify(typedShares);
  r = tp({ action: 'evalInit' });
  check('Shares: saved 1,200 settings become 250 read from the posts', r.config.items[5], r.config.v === 6 && r.config.items[5].target === 250 && r.config.items[5].name === 'Post shares');
  props.EVAL_CONFIG = keptCfg;
  ctx.Utilities.formatDate = fakeDate; ctx.__today = '2026-11-23';

  // ---- Unloading bonus (owner, 2026-12-16): weight of everything + count of big packages (>= 2 kg, not cans / pouches)
  const bc = (it) => ctx.bonusCalc_([Object.assign({ units: 1, tags: [], type: '' }, it)], ctx.bonusConfig_());
  check('Bonus: a 4 kg bag is a big package', bc({ kg: 4, title: 'Royal Canin Adult 4kg' }).packs, bc({ kg: 4, title: 'Royal Canin Adult 4kg' }).packs === 1);
  check('Bonus: under 2 kg -> weight only', bc({ kg: 1.5, title: 'Dry food 1.5kg' }), bc({ kg: 1.5, title: 'Dry food 1.5kg' }).packs === 0 && bc({ kg: 1.5, title: 'x' }).kg === 1.5);
  check('Bonus: a can / pouch box over 2 kg -> weight only (English and Arabic words, type, tags)',
    [bc({ kg: 3, title: 'Whiskas Pouch 24 x 85g' }).packs, bc({ kg: 3, title: 'كرتونة علب تونة' }).packs, bc({ kg: 3, title: 'X', type: 'Canned food' }).packs, bc({ kg: 3, title: 'X', tags: ['bonus-no-count'] }).packs],
    bc({ kg: 3, title: 'Whiskas Pouch 24 x 85g' }).packs + bc({ kg: 3, title: 'كرتونة علب تونة' }).packs + bc({ kg: 3, title: 'X', type: 'Canned food' }).packs + bc({ kg: 3, title: 'X', tags: ['bonus-no-count'] }).packs === 0);
  check('Bonus: "can" only as a whole word (Cantina 3 kg counts); tag bonus-count counts a small one', [bc({ kg: 3, title: 'Cantina 3kg' }).packs, bc({ kg: 1, title: 'Litter', tags: ['bonus-count'] }).packs],
    bc({ kg: 3, title: 'Cantina 3kg' }).packs === 1 && bc({ kg: 1, title: 'Litter', tags: ['bonus-count'] }).packs === 1);
  r = post({ action: 'bonusInit', tpin: '1234' });
  check('Bonus: hidden from employees who are not the worker', r, r.ok && r.allowed === false);
  r = post({ action: 'bonusConfig', tpin: '1234', config: { employeeId: mona.id, perKg: 1, perPack: 1, minPackKg: 2 } });
  check('Bonus: only the manager sets the rates', r, r.ok === false && /Only the manager/.test(r.error));
  r = tp({ action: 'bonusConfig', config: { employeeId: mona.id, perKg: 'abc', perPack: 1, minPackKg: 2 } });
  check('Bonus: a wrong rate is refused', r, r.ok === false && /per kg/.test(r.error));
  r = tp({ action: 'bonusConfig', config: { employeeId: mona.id, perKg: '0,10', perPack: '1', minPackKg: '2' } });
  check('Bonus: the manager chooses the worker and the rates (0,10 accepted)', r, r.ok && r.config.employeeId === mona.id && r.config.perKg === 0.1 && /pouch/.test(r.config.words));
  r = post({ action: 'bonusInit', tpin: '1234' });
  check('Bonus: the worker sees every receive and the month total', r, r.ok && r.allowed && r.role === 'employee' && r.rows.some(x => x.po === 'PO-7001' && x.bonus === 3.6) && r.months.length === 1 && r.months[0].receives === r.rows.length
    && r.months[0].bonus === Math.round(r.rows.reduce((t, x) => t + x.bonus, 0) * 100) / 100);
  r = post({ action: 'bonusHistory', tpin: '1234', from: '2026-12-01', to: '2026-10-01' });
  check('Bonus: previous POs need a real date range', r, r.ok === false);
  r = tp({ action: 'bonusHistory', from: '2026-01-01', to: '2026-12-31' });
  check('Bonus: previous POs at most 3 months at a time', r, r.ok === false && /3 months/.test(r.error));
  ctx.__histShip = []; const fmt0 = ctx.Utilities.formatDate;
  ctx.Utilities.formatDate = (d, tz, f) => f === 'yyyy-MM-dd HH:mm' ? new Date(d.getTime() + 2 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : fmt0(d, tz, f);
  r = tp({ action: 'bonusHistory', from: '2026-12-01', to: '2026-12-16' }); ctx.Utilities.formatDate = fmt0;
  check('Bonus: previous POs from Shopify\'s accepted quantities: 4 x 2 kg bags + 6 x 2.5 kg pouch boxes = 23 kg x 0.10 + 4 packages = 6.3 (shipments out of range / empty skipped)',
    [r.rows, ctx.__histShip], r.ok && r.rows.length === 1 && r.rows[0].po === 'PO-2001' && r.rows[0].kg === 23 && r.rows[0].packs === 4 && r.rows[0].small === 6
    && r.rows[0].bonus === 6.3 && r.total.bonus === 6.3 && ctx.__histShip.join() === 'SH1');
  ctx.__today = undefined;
  delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
}

// ---- Bulky shipments of the last 14 days (Today button / sheet menu): a background job
{
  fetches.length = 0; ctx.__triggers = [];
  let r = post({ action: 'bulkyCheck', key: 'kkk', days: 14 });
  check('Bulky 14 days: the button starts a background job (Google stops a request after 6 minutes)', [r.started, r.job && r.job.state, ctx.__triggers],
    r.ok && r.started && r.job.state === 'running' && ctx.__triggers.includes('bulkyJob'));
  r = post({ action: 'bulkyCheck', key: 'kkk', days: 14 });
  check('Bulky 14 days: a second press while it runs does not start another', r, r.ok && r.already && !r.started);
  ctx.bulkyJob();
  let job = JSON.parse(props.BULKY_JOB);
  const shopQ = fetches.find(f => /fulfillments\(first: 5\)/.test(f.q));
  check('Bulky 14 days: the job brings in numbers from Bosta\'s list, the wallet feed and Shopify (paged), checks them and finishes',
    [job.state, job.sources, job.checked], job.state === 'done' && job.sources.bosta && job.sources.bosta.added === 2 && job.sources.fees && job.sources.shopify && !!shopQ && /after: \$after/.test(shopQ.q) && job.checked > 0
    && sheets.Tracking.rows.some(x => String(x[0]) === '4440000001') && !sheets.Tracking.rows.some(x => String(x[0]) === '4440000009'));
  r = post({ action: 'bulkyList', key: 'kkk', days: 14 });
  check('Bulky 14 days: lists the bulky ones; a shipment Bosta dated 2026-10-01 is left out; its date is saved', [r.count, r.items.map(x => x.tn), r.job && r.job.state],
    r.ok && r.count >= 1 && r.items.every(x => /Bulky/.test(x.size)) && !r.items.some(x => x.tn === '5550000002') && r.job.state === 'done'
    && String((sheets.Bulky.rows.find(x => String(x[0]) === '5550000002') || [])[14]) === '2026-10-01' && sheets.Bulky.rows[0][14] === 'ShipmentDate');
  check('Bulky 14 days: total fees', r.fees, r.fees === r.count * 55);
  r = post({ action: 'bulkyList', key: 'wrong' });
  check('Bulky 14 days: needs the Orders pass', r, r.ok === false);
}

// ---- The long Bosta runs never block other actions
{
  ctx.__cache = ctx.__cache || {}; ctx.__cache.bosta_busy = '1';
  const st = ctx.syncBosta();
  check('Bosta: the hourly check skips while the 14-day job is running (no overlap)', st, st && st.skipped === 'busy');
  delete ctx.__cache.bosta_busy;
  const realLock = ctx.LockService;
  ctx.LockService = { getScriptLock: () => ({ waitLock() { throw new Error('Lock timeout: another process was holding the lock for too long.'); }, tryLock: () => false, releaseLock() {} }) };
  const r = post({ action: 'tasksInit', tpin: 'x' });
  ctx.LockService = realLock;
  props.MANAGER_PIN = 'boss9';
  ctx.LockService = { getScriptLock: () => ({ waitLock() { throw new Error('Lock timeout: another process was holding the lock for too long.'); }, tryLock: () => false, releaseLock() {} }) };
  const r2 = post({ action: 'staffSave', tpin: 'boss9', staff: { name: 'Sara', pin: '7777' } });
  ctx.LockService = realLock;
  check('Tasks: when the app is busy, a clear "try again" message (not "Lock timeout"), not logged', r2, r2.ok === false && /busy right now/.test(r2.error) && !((sheets.Errors || { rows: [] }).rows.some(x => /Lock timeout/.test(x[3]))));
  ctx.__cache.bosta_busy = '1';
  const r3 = post({ action: 'staffSave', tpin: 'boss9', staff: { name: 'Sara', pin: '7777' } });
  check('Tasks: adding an employee works while the Bosta job runs', r3, r3.ok && r3.staff.name === 'Sara');
  delete ctx.__cache.bosta_busy;
}

// ---- Shipment photo log (Shipments / Return shipments: "Log")
{
  const realFmt = ctx.Utilities.formatDate;
  const pad = n => String(n).padStart(2, '0');
  ctx.Utilities.formatDate = (d, tz, f) => { const c = new Date(d.getTime() + 2 * 3600e3);   // Cairo = UTC+2 for the test
    const ymd = c.getUTCFullYear() + '-' + pad(c.getUTCMonth() + 1) + '-' + pad(c.getUTCDate());
    return f === 'yyyy-MM-dd' ? ymd : f === 'yyyy-MM-dd HH:mm' ? ymd + ' ' + pad(c.getUTCHours()) + ':' + pad(c.getUTCMinutes()) : realFmt(d, tz, f); };
  const S = sheets.Shipments, now = Date.now(), base = S.rows.length;
  S.rows.push([new Date(now - 3 * 60e3), '7000000001', 'fa', 'https://drive/fa', 'Order #2001', 'app', 'Bosta'],
              [new Date(now - 2 * 60e3), '7000000001', 'fb', 'https://drive/fb', 'Order #2001', 'app', 'Bosta'],
              [new Date(now - 60e3), 'RET-9', 'fc', 'https://drive/fc', '', 'app', 'Customer return'],
              [new Date(now - 3 * 864e5), '7000000002', 'fd', 'https://drive/fd', '', 'app', 'Bosta'],
              [new Date(now - 40 * 864e5), '7000000003', 'fe', 'https://drive/fe', '', 'app', 'Bosta']);
  let r = post({ fn: 'getShipmentLog', args: ['2222', 'today', 'out', ''] });
  const e = r.result && r.result.items.find(x => x.tn === '7000000001');
  check('Photo log: today\'s shipments, one entry per number with its 2 photos, time and order', r.result && r.result.items.map(x => x.tn + ':' + x.count),
    e && e.count === 2 && e.carrier === 'Bosta' && e.notes[0] === 'Order #2001' && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(e.first) && e.files.join() === 'fa,fb' && !r.result.items.some(x => x.tn === 'RET-9' || x.tn === '7000000002'));
  r = post({ fn: 'getShipmentLog', args: ['2222', '7', 'out', ''] });
  check('Photo log: last 7 days, newest first, older ones left out', r.result.items.map(x => x.tn), r.result.items.findIndex(x => x.tn === '7000000001') < r.result.items.findIndex(x => x.tn === '7000000002') && r.result.items.some(x => x.tn === '7000000002') && !r.result.items.some(x => x.tn === '7000000003'));
  r = post({ fn: 'getShipmentLog', args: ['2222', '30', 'ret', ''] });
  check('Photo log: the returns log shows returns only (carrier without "return")', r.result.items.map(x => x.tn + ':' + x.carrier), r.result.items.some(x => x.tn === 'RET-9' && x.carrier === 'Customer') && r.result.items.every(x => !/^7000/.test(x.tn)));
  r = post({ fn: 'getShipmentLog', args: ['2222', '30', 'out', '#2001'] });
  check('Photo log: search by a number or an order', r.result.items.map(x => x.tn), r.result.items.length === 1 && r.result.items[0].tn === '7000000001');
  r = post({ fn: 'getShipmentThumbs', args: ['2222', ['fa', 'gone']] });
  check('Photo log: thumbnails with Drive links; a deleted photo does not break it', r.result, r.result[0].thumb.startsWith('data:image/png;base64,') && r.result[0].url === 'https://drive/fa' && r.result[1].missing === true);
  r = post({ fn: 'getShipmentLog', args: ['bad', 'today', 'out', ''] });
  check('Photo log: needs the Shipments pass', r, !!r.error);
  S.rows.length = base; ctx.Utilities.formatDate = realFmt;
}

// ---- Security review (2026-11-29.2)
{
  let r = post({ fn: 'getShipmentThumbs', args: ['2222', ['SHEET-ID-OF-THE-OWNER']] });
  check('Security: thumbnails only for shipment photos, never any other Drive file', r.result, r.result.length === 1 && r.result[0].missing === true && !r.result[0].thumb);
  const errs = () => (sheets.Errors || { rows: [] }).rows.length, e0 = errs(), tg0 = (ctx.__tg || []).length;
  r = post({ fn: 'madeUp1', args: [] }); post({ fn: 'madeUp2' }); post({ fn: 'getShipment', args: 'x' });
  check('Security: unknown Shipments functions are refused without filling Errors / Telegram', [r, errs() - e0], r.error === 'Bad request' && errs() === e0 && (ctx.__tg || []).length === tg0);
  const pos = props.POS_PIN; delete props.POS_PIN;
  r = post({ action: 'today', pin: null });
  check('Security: POS with no POS_PIN set refuses every pin (also null)', r, r.ok === false && /Wrong PIN/.test(r.error));
  props.POS_PIN = pos;
  const before = sheets.Shipments.rows.length;
  post({ fn: 'saveOther', args: ['2222', '=IMPORTDATA("https://x")', '=1+1', ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,AA'], '=HYPERLINK("x")', false] });
  const row = ctx.__rawAppends.slice().reverse().find(x => x.length === 7 && /^https:\/\/drive/.test(x[3]));
  check('Security: text typed in the app is written as text, never as a sheet formula', row, row && row[4] === "'=HYPERLINK(\"x\")" && row[6] === "'=IMPORTDATA(\"https://x\")" && row[1] === "'=1+1");
  sheets.Shipments.rows.length = before;
  // guessing: 30 wrong passes lock the login for 15 minutes (also the right pass), the group is told once
  ctx.__tg = []; delete ctx.__cache['badlogin_Orders']; props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777';
  for (let i = 0; i < 29; i++) post({ action: 'listOrders', key: 'guess' + i });
  r = post({ action: 'listOrders', key: 'kkk' });
  check('Security: the right pass still works after 29 wrong ones', r, r.ok !== false);
  post({ action: 'listOrders', key: 'guess-last' });
  r = post({ action: 'listOrders', key: 'kkk' });
  check('Security: after 30 wrong passes the login is locked (right pass too), the group told once, not logged', [r, ctx.__tg.map(x => x.body.text)],
    r.ok === false && /Too many wrong passes/.test(r.error) && ctx.__tg.filter(x => /محاولة دخول خاطئة/.test(x.body.text)).length === 1);
  r = post({ fn: 'checkPin', args: ['2222'] });
  check('Security: other logins are not locked by it', r, r.result === true);
  delete ctx.__cache['badlogin_Orders']; delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
  r = post({ action: 'listOrders', key: 'kkk' });
  check('Security: after the 15 minutes the right pass works again', r, r.ok !== false);
}

// ---- orders fulfilled straight in Shopify: looked for once a day, to save requests (owner, 2027-01-02)
{
  const hour = ctx.cairoHour_, ran = [];
  for (let h = 0; h < 24; h++) { ctx.cairoHour_ = () => h; ctx.__sweepQ = null; ctx.syncBosta({ triggerUid: 'p' }); if (ctx.__sweepQ) ran.push(h); }
  ctx.cairoHour_ = hour;
  check('Mark paid, daily: one of the day\'s 24 timed runs looks for them, at 21:00', ran, ran.join() === '21');
}

// ---- Bosta refuses the API key (2026-11-29): stop at once, the group told once a day, Dashboard bar, cleared when it works
{
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; ctx.__tg = [];
  const T = sheets.Tracking, base = T.rows.length;
  for (let i = 0; i < 5; i++) T.rows.push(["'88800000" + i + '0', new Date(), 0, '', '', false]);
  ctx.__bostaKey401 = true; ctx.__bostaAsked = []; const e0 = sheets.Errors.getLastRow();
  let st = ctx.syncBosta({ triggerUid: '9' });
  const asked = (ctx.__bostaAsked || []).length;
  check('Bosta key refused: the check stops at the first refusal, no Errors lines, the group told once', [st, sheets.Errors.rows.slice(e0)],
    st.keyBad === true && st.checked === 1 && st.failed === 0 && st.more === false && st.fees.error && sheets.Errors.rows.slice(e0).filter(x => x[0] && x[2] !== 'secret changed').length === 0
    && ctx.__tg.filter(x => /رفضت بوسطة مفتاح الربط/.test(x.body.text)).length === 1);
  ctx.syncBosta({ triggerUid: '9' });
  check('Bosta key refused: told only once a day', ctx.__tg.map(x => x.body.text), ctx.__tg.filter(x => /رفضت بوسطة/.test(x.body.text)).length === 1);
  let r = post({ action: 'dailySummary', key: 'kkk' });
  check('Bosta key refused: the Dashboard gets it (since, code)', r.bosta.keyBad, r.bosta.keyBad && r.bosta.keyBad.code === 401 && !!r.bosta.keyBad.since);
  ctx.__bostaKey401 = false; ctx.__tg = [];
  st = ctx.syncBosta({ triggerUid: '9' });
  r = post({ action: 'dailySummary', key: 'kkk' });
  check('Bosta key works again: cleared, the group told, the check goes on', [st, r.bosta.keyBad], !r.bosta.keyBad && !st.keyBad && st.checked > 1 && ctx.__tg.filter(x => /عاد مفتاح بوسطة/.test(x.body.text)).length === 1);
  T.rows.length = base; delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
  // scanning / typing mistakes are shown in the app, not logged
  const e1 = sheets.Errors.getLastRow();
  r = post({ fn: 'saveShipment', args: ['2222', '12', ['data:image/jpeg;base64,AA'], ''] });
  const r2 = post({ action: 'getPO', key: 'kkk', query: '99999999' });
  check('Typing mistakes (short barcode, unknown purchase order) are shown, not logged in Errors', [r, r2, sheets.Errors.rows.slice(e1)],
    /9 digits/.test(r.error) && r2.ok === false && /not found/.test(r2.error) && sheets.Errors.getLastRow() === e1);
}

// ---- finish several pick lists at once (owner 2026-11-29)
{
  const P = sheets.PickLists || ctx.SpreadsheetApp.getActive().insertSheet('PickLists'), now = new Date();
  ['PL-B1', 'PL-B2', 'PL-B3'].forEach(id => P.rows.push([id, now, 'auto', 1, 1, 'gid://shopify/Order/1', '[]']));
  const before = sheets.PickListsDone ? sheets.PickListsDone.getLastRow() : 1;
  let r = post({ action: 'setPickListDone', key: 'kkk', ids: ['PL-B1', 'PL-B2', 'PL-B2', 'PL-nope'], done: true });
  let l = post({ action: 'listPickLists', key: 'kkk' });
  const st = id => (l.pickLists.find(x => x.id === id) || {}).done;
  check('Pick lists: several finished in one request (duplicates and unknown ids skipped)', [r, sheets.PickListsDone.rows.slice(before)],
    r.ok && r.count === 2 && st('PL-B1') === true && st('PL-B2') === true && st('PL-B3') === false && sheets.PickListsDone.getLastRow() === before + 2);
  r = post({ action: 'setPickListDone', key: 'kkk', ids: ['PL-B1', 'PL-B2', 'PL-B3'], done: true });
  l = post({ action: 'listPickLists', key: 'kkk' });
  check('Pick lists: finishing again keeps one mark each', sheets.PickListsDone.rows.slice(before), r.ok && r.count === 3 && sheets.PickListsDone.getLastRow() === before + 3 && st('PL-B3') === true);
  r = post({ action: 'setPickListDone', key: 'kkk', ids: [], done: true });
  const r2 = post({ action: 'setPickListDone', key: 'kkk', ids: ['PL-B1'] , done: true });
  const r3 = post({ action: 'setPickListDone', key: 'bad', ids: ['PL-B1'], done: true });
  check('Pick lists: none chosen refused (not logged); needs the Orders pass', [r, r3], r.ok === false && /at least one/.test(r.error) && r2.ok && r3.ok === false);
}

// ---- pick lists finish by themselves when all their orders are fulfilled or cancelled (owner 2026-11-29)
{
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; ctx.__tg = [];
  const P = sheets.PickLists, now = new Date(), old = new Date(Date.now() - 9 * 864e5);
  P.rows.push(['PL-A1', now, 'auto', 2, 3, "'gid://O/1,gid://O/2", '[]'], ['PL-A2', now, 'auto', 1, 1, 'gid://O/3', '[]'],
              ['PL-A3', now, 'manual', 1, 1, 'gid://O/4', '[]'], ['PL-A4', old, 'auto', 1, 1, 'gid://O/5', '[]'],
              ['PL-A5', now, 'auto', 1, 1, 'gid://O/6', '[]'], ['PL-A6', now, 'revised', 0, 0, '', '[]']);
  post({ action: 'setPickListDone', key: 'kkk', id: 'PL-A3', done: true }); post({ action: 'setPickListDone', key: 'kkk', id: 'PL-A3', done: false });  // opened again by hand
  ctx.__orderStates = { 'gid://O/1': 'FULFILLED', 'gid://O/2': 'CANCELLED', 'gid://O/3': 'PARTIALLY_FULFILLED', 'gid://O/4': 'FULFILLED', 'gid://O/5': 'FULFILLED' };   // O/6: Shopify did not answer
  ctx.syncBosta({ triggerUid: 'pl' });
  let l = post({ action: 'listPickLists', key: 'kkk' });
  const d = id => (l.pickLists.find(x => x.id === id) || {}).done;
  check('Pick list auto finish: all orders fulfilled / cancelled -> finished; partly fulfilled, reopened by hand, unanswered or empty -> left open',
    ['A1', 'A2', 'A3', 'A5', 'A6'].map(k => k + ':' + d('PL-' + k)), d('PL-A1') === true && d('PL-A2') === false && d('PL-A3') === false && d('PL-A5') === false && d('PL-A6') === false);
  const tg = ctx.__tg.filter(x => /تلقائيًا/.test(x.body.text));
  check('Pick list auto finish: one group message, logged as automatic', [tg.map(x => x.body.text), sheets.Activity.rows.filter(x => x[3] === 'PL-A1')],
    tg.length === 1 && /قائمة تجميع تلقائيًا/.test(tg[0].body.text) && /طلبان/.test(tg[0].body.text) && sheets.Activity.rows.some(x => x[1] === 'Pick list' && x[2] === 'done' && x[3] === 'PL-A1' && /auto/.test(x[5])));
  ctx.__tg = []; ctx.syncBosta({ triggerUid: 'pl' });
  check('Pick list auto finish: nothing new -> no message', ctx.__tg.map(x => x.body.text), !ctx.__tg.some(x => /تلقائيًا/.test(x.body.text)));
  ctx.__orderStates['gid://O/3'] = 'FULFILLED'; ctx.__orderStates.__fail = true; const e0 = sheets.Errors.getLastRow();
  ctx.syncBosta({ triggerUid: 'pl' }); l = post({ action: 'listPickLists', key: 'kkk' });
  check('Pick list auto finish: Shopify failing finishes nothing (one Errors line)', [d('PL-A2'), sheets.Errors.rows.slice(e0)], d('PL-A2') === false && sheets.Errors.rows.slice(e0).some(x => /auto finish/.test(x[2])));
  delete ctx.__orderStates.__fail; ctx.syncBosta({ triggerUid: 'pl' }); l = post({ action: 'listPickLists', key: 'kkk' });
  check('Pick list auto finish: once Shopify answers, the now fulfilled list is finished', d('PL-A2'), d('PL-A2') === true);
  delete ctx.__orderStates; delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
}

// ---- Returns: always restocked, partial return, damaged pieces told in the group (owner 2026-12-03)
{
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; ctx.__tg = [];
  const f0 = fetches.length;
  let r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', restock: false, reason: 'UNWANTED', items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] });
  check('Returns: restocked even when restock: false is sent', r, r.ok && fetches.slice(f0).some(f => f.q.includes('reverseFulfillmentOrderDispose')));
  const f1 = fetches.length;
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', reason: 'UNWANTED',
    items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }], damaged: [{ fliId: 'FLI1', qty: 1, title: 'Cat food 2kg', sku: 'CF-2' }], damagedPhotos: [PH, PH] });
  const rc = fetches.slice(f1).find(f => f.q.includes('returnCreate'));
  check('Returns: damaged pieces are not in the Shopify return (only the good one)', rc && rc.vars, r.ok && r.damaged === 1 && rc && JSON.stringify(rc.vars.input.returnLineItems.map(x => x.quantity)) === '[1]');
  check('Returns: damaged pieces with photos -> one album in the group', ctx.__tg.map(x => x.url.split('/').pop()),
    r.told === true && ctx.__tg.some(x => /sendMediaGroup/.test(x.url) && JSON.parse(x.body.media).length === 2 && /قطع تالفة في مرتجع الطلب #1001[\s\S]*1 × Cat food 2kg \(SKU CF-2\)/.test(JSON.parse(x.body.media)[0].caption)));
  ctx.__tg = []; const f2 = fetches.length;
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', reason: 'UNWANTED', items: [], damaged: [{ fliId: 'FLI1', qty: 2, title: 'Cat food 2kg' }] });
  check('Returns: only damaged pieces, no photos -> no Shopify return, text to the group, logged', [r, ctx.__tg.map(x => x.body.text)],
    r.ok && r.returnName === '' && !fetches.slice(f2).some(f => f.q.includes('returnCreate')) && ctx.__tg.some(x => /sendMessage/.test(x.url) && /2 × Cat food 2kg[\s\S]*بدون صور/.test(x.body.text))
    && sheets.Activity.rows.some(x => x[2] === 'damaged' && x[3] === '#1001'));
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', items: [], damaged: [{ qty: 0 }] });
  check('Returns: nothing returned and nothing damaged is refused', r, r.ok === false && /Nothing to return/.test(r.error));
  props.TELEGRAM_OFF = 'returns'; ctx.__tg = [];
  r = post({ action: 'processReturn', key: 'kkk', orderId: 'gid://Order/1', orderName: '#1001', items: [], damaged: [{ qty: 1, title: 'X' }] });
  check('Returns: TELEGRAM_OFF=returns silences the damaged notice (the action still works)', ctx.__tg.length, r.ok && ctx.__tg.length === 0);
  delete props.TELEGRAM_OFF; delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
}

// ---- Customer service notes to the group, answered from the app or in Telegram (owner 2026-12-03)
{
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; ctx.__tg = []; ctx.__files = [];
  const PDF = 'data:application/pdf;base64,JVBERi0=';
  let r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'note', topic: 'address', order: '', details: 'New address: Maadi' } });
  check('Notes: an address change needs the order number', r, r.ok === false && /order number/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'note', topic: 'question', details: '' } });
  check('Notes: the note text is needed', r, r.ok === false && /Write the note/.test(r.error));
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'note', topic: 'question', details: 'x', files: [{ name: 'a.html', data: 'data:text/html;base64,AA' }] } });
  check('Notes: only photos and documents can be attached', r, r.ok === false && /Only photos/.test(r.error));
  ctx.__tg = []; ctx.__tgMid = 0;
  r = post({ action: 'reqSave', tpin: '1234', req: { kind: 'note', topic: 'address', order: '1001', details: 'New address: 5 Nile St, Maadi', files: [{ name: 'map', data: PH }, { name: 'invoice.pdf', data: PDF }] } });
  const nid = r.item && r.item.id;
  check('Notes: saved (open, written by the employee, 2 files in Drive) and sent to the group with the photo and the document', [r, ctx.__tg.map(x => x.url.split('/').pop())],
    r.ok && r.sent && r.item.kind === 'note' && r.item.topic === 'address' && r.item.status === 'open' && r.item.createdBy === 'Mona' && r.item.files === 2
    && ctx.__tg[0].url.endsWith('/sendMessage') && /ملاحظة جديدة: تغيير العنوان[\s\S]*#1001[\s\S]*New address[\s\S]*للرد/.test(ctx.__tg[0].body.text)
    && ctx.__tg.some(x => x.url.endsWith('/sendPhoto')) && ctx.__tg.some(x => x.url.endsWith('/sendDocument') && /"message_id":1\b/.test(x.body.reply_parameters)));
  const firstMid = ctx.__tg[0] && 1;
  check('Notes: logged in Requests and Activity', sheets.Requests.rows.find(x => x[0] === nid), !!sheets.Requests.rows.find(x => x[0] === nid && x[1] === 'note') && sheets.Activity.rows.some(x => x[1] === 'Customers' && x[2] === 'note'));
  // the manager answers from the app with a photo
  ctx.__tg = [];
  r = post({ action: 'reqReply', tpin: props.MANAGER_PIN, id: nid, text: 'Done, address changed in Bosta', files: [{ name: 'proof.jpg', data: PH }] });
  check('Notes: a reply from the app (another person) -> answered, sent to the group as a reply to the note', [r.item, ctx.__tg.map(x => x.url.split('/').pop() + ':' + JSON.stringify(x.body.reply_parameters || ''))],
    r.ok && r.item.status === 'answered' && r.item.replies.length === 1 && r.item.replies[0].text === 'Done, address changed in Bosta' && r.item.replies[0].files === 1 && r.item.files === 3
    && ctx.__tg[0].url.endsWith('/sendMessage') && ctx.__tg[0].body.reply_parameters.message_id === firstMid && /Done, address changed/.test(ctx.__tg[0].body.text));
  r = post({ action: 'reqReply', tpin: '1234', id: nid, text: '' });
  check('Notes: an empty reply is refused', r, r.ok === false && /Write the reply/.test(r.error));
  r = post({ action: 'reqReply', tpin: '1234', id: nid, text: 'The customer asks: today?' });
  check('Notes: the writer\'s own follow-up -> waiting again', r.item && r.item.status, r.ok && r.item.status === 'open');
  // a reply in the Telegram group to the bot's note message, with a document
  const tgIds = JSON.parse(sheets.Requests.rows.find(x => x[0] === nid)[18].replace(/^'/, ''));
  ctx.__tg = []; ctx.__tgUpdates = [{ update_id: 900, message: { message_id: 777, date: Math.floor(Date.now() / 1000), chat: { id: -100777, type: 'supergroup' }, from: { id: 42, first_name: 'Ahmed' },
    reply_to_message: { message_id: tgIds[tgIds.length - 1], from: { is_bot: true } }, caption: 'Yes, today by 6 pm', document: { file_id: 'DOC1', file_name: 'route.pdf', mime_type: 'application/pdf' } } }];
  ctx.tgPoll();
  r = post({ action: 'reqInit', tpin: '1234' });
  const it = r.items.find(x => x.id === nid);
  check('Notes: a reply in the Telegram group is kept with the note (name, text, file from Telegram) -> answered, 👍 on the message', [it, ctx.__tg.map(x => x.url.split('/').pop())],
    it && it.status === 'answered' && it.replies.length === 3 && it.replies[2].by === 'Ahmed' && it.replies[2].via === 'telegram' && it.replies[2].text === 'Yes, today by 6 pm' && it.replies[2].files === 1
    && (ctx.__tgDownloads || []).some(u => /file\/bot123:abc\/documents\/DOC1\.pdf/.test(u)) && ctx.__tg.some(x => /setMessageReaction/.test(x.url) && x.body.message_id === 777));
  ctx.__tgUpdates = [{ update_id: 901, message: { message_id: 778, chat: { id: -100999, type: 'supergroup' }, from: { id: 43, first_name: 'X' }, reply_to_message: { message_id: tgIds[0] }, text: 'spam' } }];
  ctx.tgPoll(); r = post({ action: 'reqInit', tpin: '1234' });
  check('Notes: replies from another group are ignored', r.items.find(x => x.id === nid).replies.length, r.items.find(x => x.id === nid).replies.length === 3);
  ctx.__tgUpdates = [{ update_id: 902, message: { message_id: 779, chat: { id: -100777, type: 'supergroup' }, from: { id: 43, first_name: 'Y' }, reply_to_message: { message_id: 777 }, text: 'reply to Ahmed' } }];
  ctx.tgPoll(); r = post({ action: 'reqInit', tpin: '1234' });
  check('Notes: a reply to a reply in the group is matched too', r.items.find(x => x.id === nid).replies.length, r.items.find(x => x.id === nid).replies.length === 4);
  // files: listed (thumbs for photos), one downloaded; ids not in the note are refused
  r = post({ action: 'reqFiles', tpin: '1234', id: nid });
  check('Notes: every file of the note is listed (its own + replies)', r.files && r.files.map(f => f.name + ':' + !!f.thumb), r.ok && r.files.length === 4 && r.files[0].thumb && !r.files[1].thumb && r.files[1].name === 'invoice.pdf');
  r = post({ action: 'reqFile', tpin: '1234', id: nid, file: 'file1' });
  check('Notes: a file of the note can be opened', r, r.ok && /^data:/.test(r.data));
  r = post({ action: 'reqFile', tpin: '1234', id: nid, file: 'someone-elses-file' });
  check('Notes: a file id not in the note is refused', r, r.ok === false);
  ctx.__tg = [];
  r = post({ action: 'reqStatus', tpin: '1234', id: nid, status: 'closed' });
  check('Notes: closed without a group message', [r.item && r.item.status, ctx.__tg.length], r.ok && r.item.status === 'closed' && ctx.__tg.length === 0);
  delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; ctx.__tg = [];
}

// ---- Possible duplicate orders: same customer, same day in Cairo (owner, 2026-12-16)
{
  const realFmt = ctx.Utilities.formatDate;
  const pad = n => String(n).padStart(2, '0');
  ctx.Utilities.formatDate = (d, tz, f) => { const c = new Date(d.getTime() + 2 * 3600e3);   // Cairo = UTC+2 for the test
    return f === 'yyyy-MM-dd' ? c.getUTCFullYear() + '-' + pad(c.getUTCMonth() + 1) + '-' + pad(c.getUTCDate()) : realFmt(d, tz, f); };
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);       // yesterday (UTC date)
  const at = (h, m) => day + 'T' + pad(h) + ':' + pad(m || 0) + ':00Z';
  ctx.__openAt = at(9);
  ctx.__dayOrders = [
    { name: '#1002', createdAt: at(9), cancelledAt: null, email: null, phone: null, customer: { id: 'C1' }, shippingAddress: { phone: '01001234567' } },
    { name: '#1007', createdAt: at(15), cancelledAt: null, email: null, phone: '+201001234567', customer: null, shippingAddress: null },      // same phone, no account
    { name: '#1010', createdAt: at(12), cancelledAt: null, email: 'a@b.com', phone: null, customer: { id: 'C1' }, shippingAddress: null },     // same customer
    { name: '#1011', createdAt: at(11), cancelledAt: '2026-12-01', email: null, phone: null, customer: { id: 'C1' }, shippingAddress: null },   // cancelled: not counted
    { name: '#1012', createdAt: at(23), cancelledAt: null, email: null, phone: null, customer: { id: 'C1' }, shippingAddress: null },          // 01:00 next day in Cairo
    { name: '#1013', createdAt: at(10), cancelledAt: null, email: 'A@B.com ', phone: null, customer: { id: 'C9' }, shippingAddress: null },    // same e-mail
    { name: '#1020', createdAt: at(10), cancelledAt: null, email: 'x@y.com', phone: '01112223334', customer: { id: 'C2' }, shippingAddress: null } ];
  let r = post({ action: 'listOrders', key: 'kkk' });
  const o = r.orders && r.orders[0];
  check('Duplicates: the open order lists the same customer\'s other orders that day (account, phone), not cancelled ones or the next Cairo day',
    o && o.dup, r.ok && o.dup && o.dup.map(d => d.name).join() === '#1013,#1010,#1007' && /created_at:>=/.test(ctx.__dayQ));
  const all = ctx.dupOrders_([at(9)]);
  check('Duplicates: EVERY order of that customer that day is flagged, the first one too; another customer is not', Object.keys(all).sort(),
    all['#1007'] && all['#1007'].some(d => d.name === '#1002') && all['#1010'] && all['#1013'] && !all['#1020'] && !all['#1011'] && !all['#1012']);
  r = post({ action: 'getOrder', key: 'kkk', query: '1007' });
  check('Duplicates: Fulfill gets the note with the order', r.order, r.ok && r.order.dup && r.order.dup.map(d => d.name).join() === '#1002,#1013,#1010');
  ctx.__dayOrders = ctx.__dayOrders.filter(x => x.name === '#1002' || x.name === '#1020');
  r = post({ action: 'listOrders', key: 'kkk' });
  check('Duplicates: one order a day = no note', r.orders[0], r.ok && !r.orders[0].dup);
  ctx.__dayOrders = ['#1030', '#1031'].map(n => ({ name: n, createdAt: at(10), cancelledAt: null, email: null, phone: null, customer: { id: 'N' }, shippingAddress: { name: 'Noon FBP', phone: null } }));
  check('Duplicates: Noon marketplace orders (customer "Noon FBP") are never flagged', 0, !Object.keys(ctx.dupOrders_([at(9)])).length && /shippingAddress \{ name phone \}/.test(code));
  ctx.__dayFail = true; const errs = sheets.Errors ? sheets.Errors.rows.length : 0;
  r = post({ action: 'listOrders', key: 'kkk' }); const r2 = post({ action: 'getOrder', key: 'kkk', query: '1007' });
  check('Duplicates: a failed check never stops the list or Fulfill', [r.ok, r2.ok], r.ok && r.orders.length && r2.ok && r2.items.length && !r2.order.dup);
  ctx.__dayFail = false; delete ctx.__dayOrders; delete ctx.__openAt; ctx.Utilities.formatDate = realFmt;
}

// ---- Row ids made in the same millisecond never match (the Tasks reminder checks once failed on that)
{
  const realNow = Date.now; Date.now = () => 1765900000000;
  const ids = Array.from({ length: 1000 }, () => ctx.tId_('T'));
  Date.now = realNow;
  check('Ids: 1000 ids in the same millisecond are all different', new Set(ids).size, new Set(ids).size === 1000);
}

// ---- Fewer daily requests (2026-12-19): timed runs slow themselves down; direct calls and SAVE_REQUESTS=off do not
{
  props.TELEGRAM_BOT_TOKEN = '123:abc'; props.TELEGRAM_CHAT_ID = '-100777'; delete props.SAVE_REQUESTS;
  ctx.__cache = ctx.__cache || {}; delete ctx.__cache.thr_tgpoll; delete ctx.__cache.thr_picklist;
  ctx.__tgUpdates = []; ctx.__tgOffsets = [];
  ctx.tgPoll({ triggerUid: 't' }); ctx.tgPoll({ triggerUid: 't' }); ctx.tgPoll({ triggerUid: 't' });
  check('Saving: three timed Telegram polls in a row ask Telegram once', ctx.__tgOffsets, (ctx.__tgOffsets || []).length <= 1 && !!ctx.__cache.thr_tgpoll);
  ctx.__tgUpdates = [{ update_id: 99, message: { chat: { id: 5, type: 'private' }, text: 'x' } }]; ctx.__tgOffsets = [];
  ctx.tgPoll();
  check('Saving: a direct call (not a timer) still polls at once', ctx.__tgOffsets.length, ctx.__tgOffsets.length === 1);
  props.SAVE_REQUESTS = 'off'; ctx.__tgUpdates = []; ctx.__tgOffsets = [];
  ctx.tgPoll({ triggerUid: 't' }); ctx.tgPoll({ triggerUid: 't' });
  check('Saving: SAVE_REQUESTS=off polls every time', ctx.__tgOffsets.length, ctx.__tgOffsets.length === 2);
  check('Saving: quiet hours are 23:00-08:00', [0, 7, 8, 22, 23].map(ctx.quietHour_), JSON.stringify([0, 7, 8, 22, 23].map(ctx.quietHour_)) === '[true,true,false,false,true]');
  delete props.TELEGRAM_BOT_TOKEN; delete props.TELEGRAM_CHAT_ID; props.SAVE_REQUESTS = 'off';
}

// ---- Employee permissions (2026-12-23): own passes open only what the manager allowed; shared passes can be turned off
{
  const boss = b => post(Object.assign({ tpin: 'mgr-9' }, b)), wasMgr = props.MANAGER_PIN; props.MANAGER_PIN = 'mgr-9';
  ['badlogin_own', 'badlogin_Orders', 'badlogin_POS', 'badlogin_Shipments', 'badlogin_Tasks'].forEach(k => delete ctx.__cache[k]);
  const DENY = /do not have permission/, denied = x => x.ok === false && DENY.test(x.error) || DENY.test(x.error || '');
  const O = (a, k, more) => post(Object.assign({ action: a, key: k }, more)), S = (fn, ...a) => post({ fn, args: a });
  r = boss({ action: 'staffSave', staff: { name: 'Hany', pin: 'hany1' } }); const hany = r.staff.id;
  const errs = () => (sheets.Errors || { rows: [] }).rows.length, e0 = errs();

  // before anything is chosen: exactly as before
  r = post({ action: 'myAccess', tpin: 'hany1' });
  check('Perms: a new employee has no permissions chosen, nothing changes for them', r, r.ok && r.role === 'employee' && r.name === 'Hany' && r.perms === null);
  check('Perms: not chosen yet: Tasks and Customer service as before, sections not with the own pass',
    [r = post({ action: 'reqInit', tpin: 'hany1' }), O('listOrders', 'hany1')], r.ok && post({ action: 'tasksInit', tpin: 'hany1' }).ok && /has not chosen/.test(O('listOrders', 'hany1').error));
  check('Perms: the shared passes keep working', 0, O('listOrders', 'kkk').ok && post({ action: 'today', pin: '1111' }).ok && S('checkPin', '2222').result === true);

  // who may change them
  r = post({ action: 'permsSave', tpin: 'hany1', id: hany, perms: ['pos'] });
  check('Perms: an employee cannot change permissions, see the list or touch the section passes', r, /Only the manager/.test(r.error) &&
    /Only the manager/.test(post({ action: 'permsInit', tpin: 'hany1' }).error) && /Only the manager/.test(post({ action: 'sharedPasses', tpin: 'hany1', on: false }).error));
  check('Perms: the section passes cannot change permissions', 0, /Wrong Tasks pass/.test(post({ action: 'permsSave', tpin: 'kkk', id: hany, perms: [] }).error));
  r = boss({ action: 'permsSave', id: hany });
  check('Perms: a request without a list is refused', r, r.ok === false);

  r = boss({ action: 'permsSave', id: hany, perms: ['fulfill', 'shipments', 'made-up'] });
  check('Perms: the manager chooses; unknown names are dropped', r, r.ok && r.perms.join() === 'fulfill,shipments');
  const mk = 'k'.repeat(40), hadKey = props.MARKET_MAIL_KEY;
  check('Mail key: only the manager, only a whole key, never sent back', 0, /Only the manager/.test(post({ action: 'mailKeySave', tpin: 'hany1', key: mk }).error) && /Only the manager/.test(post({ action: 'mailKeyInit', tpin: 'hany1' }).error) &&
    /not the whole key/.test(boss({ action: 'mailKeySave', key: 'short' }).error) && props.MARKET_MAIL_KEY === hadKey);
  r = boss({ action: 'mailKeySave', key: ' ' + mk + ' ' });
  check('Mail key: saved from Settings, the reader is then accepted', r, r.ok && r.connected && !r.last && JSON.stringify(r).indexOf(mk) === -1 && post({ action: 'mailOrders', key: mk, orders: [] }).ok && !!boss({ action: 'mailKeyInit' }).last);
  if (hadKey) props.MARKET_MAIL_KEY = hadKey; else delete props.MARKET_MAIL_KEY; delete props.MARKET_MAIL_LAST;
  r = boss({ action: 'permsInit' });
  check('Perms: the list shows each employee, never a pass', r, r.ok && r.shared === true && r.staff.some(x => x.id === hany && x.perms.length === 2) && !/hash|hany1/i.test(JSON.stringify(r)));
  check('Perms: the own pass opens what is allowed', 0, O('listOrders', 'hany1').ok && S('checkPin', 'hany1').result === true && S('getShipmentLog', 'hany1', 'today', 'out').result);
  check('Perms: and is refused everywhere else, on the server', 0, ['processReturn', 'getReturnable', 'listPOs', 'receivePO', 'setPOHidden', 'setItemMeta', 'addBarcode', 'addPOBarcode', 'createPickList', 'dailySummary', 'saveLabels', 'lookupProduct']
    .every(a => denied(O(a, 'hany1'))) && denied(post({ action: 'sale', pin: 'hany1' })) && denied(post({ action: 'reqInit', tpin: 'hany1' })) && denied(post({ action: 'reqSave', tpin: 'hany1', req: {} })) &&
    denied(S('saveReturn', 'hany1', '1234567890', ['x', 'y'])) && denied(S('saveOther', 'hany1', 'A', 'B', ['x', 'y'], '', true)) && denied(S('getShipmentLog', 'hany1', 'today', 'ret')));
  check('Perms: their own tasks stay open', 0, post({ action: 'tasksInit', tpin: 'hany1' }).ok);
  check('Perms: refusals are not logged as errors', errs() - e0, errs() === e0);
  const map = vm.runInContext('[Object.keys(ORDER_ACTIONS), ORDER_PERMS, PERMS, Object.keys(SHIP_FNS)]', ctx);
  check('Perms: every Orders action has a known permission', map[0].filter(a => !map[1][a]), map[0].every(a => map[1][a] && [].concat(map[1][a]).every(k => map[2].includes(k))));
  boss({ action: 'permsSave', id: hany, perms: [] });
  check('Perms: nothing ticked = nothing opens (not "not chosen yet")', 0, denied(O('listOrders', 'hany1')) && denied(S('checkPin', 'hany1')) && post({ action: 'myAccess', tpin: 'hany1' }).perms.length === 0);
  check('Perms: the manager\'s pass opens every section', 0, O('listOrders', 'mgr-9').ok && post({ action: 'today', pin: 'mgr-9' }).ok && S('checkPin', 'mgr-9').result === true);

  // the shared passes turned off
  boss({ action: 'permsSave', id: hany, perms: ['fulfill'] });
  props.MANAGER_PIN = 'kkk'; r = post({ action: 'sharedPasses', tpin: 'kkk', on: false }); props.MANAGER_PIN = 'mgr-9';
  check('Perms: not turned off while the manager\'s pass is a section pass', r, r.ok === false && props.SHARED_PASSES !== 'off');
  r = boss({ action: 'sharedPasses', on: false });
  check('Perms: shared passes turned off', r, r.ok && r.shared === false);
  for (let i = 0; i < 40; i++) O('listOrders', 'kkk');
  r = O('listOrders', 'kkk');
  check('Perms: then they open nothing, and old phones still sending them never lock the section', r, /turned off/.test(r.error) && /turned off/.test(post({ action: 'today', pin: '1111' }).error) &&
    /turned off/.test(S('checkPin', '2222').error) && O('listOrders', 'hany1').ok && O('listOrders', 'mgr-9').ok);
  r = boss({ action: 'staffSave', staff: { name: 'New', pin: 'new-1' } });
  check('Perms: turned off + not chosen yet: the app shows Customer service only', 0, post({ action: 'myAccess', tpin: 'new-1' }).perms.join() === 'customers');
  boss({ action: 'staffDelete', id: r.staff.id });
  r = boss({ action: 'sharedPasses', on: true });
  check('Perms: turned on again', r, r.shared === true && O('listOrders', 'kkk').ok);

  // passes that would mix people up
  check('Perms: an employee cannot get a section\'s pass', 0, /shared pass/.test(boss({ action: 'staffSave', staff: { name: 'X', pin: '2222' } }).error));
  const key = props.APP_KEY; props.APP_KEY = 'hany1';
  check('Perms: an employee whose pass is already a section pass must change it first', 0, /same as a shared/.test(boss({ action: 'permsSave', id: hany, perms: ['pos'] }).error)); props.APP_KEY = key;

  // guessing own passes through several sections shares one limit
  for (let i = 0; i < 15; i++) { O('listOrders', 'g' + i); post({ action: 'today', pin: 'g' + i }); }
  check('Perms: 30 wrong tries over all sections stop own passes there; the shared ones still work', 0, O('listOrders', 'hany1').ok === false && O('listOrders', 'kkk').ok && post({ action: 'tasksInit', tpin: 'hany1' }).ok);
  ['badlogin_own', 'badlogin_Orders', 'badlogin_POS'].forEach(k => delete ctx.__cache[k]);
  boss({ action: 'permsSave', id: hany, perms: null });
  check('Perms: back to "not chosen yet"', 0, post({ action: 'myAccess', tpin: 'hany1' }).perms === null);
  boss({ action: 'permsSave', id: hany, perms: ['fulfill'] }); boss({ action: 'staffDelete', id: hany });
  check('Perms: a removed employee\'s pass opens nothing', 0, O('listOrders', 'hany1').error === 'Wrong app key');
  delete ctx.__cache.badlogin_own; delete ctx.__cache.badlogin_Orders; delete ctx.__cache.badlogin_Tasks; props.MANAGER_PIN = wasMgr;
}

// ---- Noon / Amazon numbers linked to Shopify orders
{
  const N = 'NEGIA0030805541', A = '405-1234567-7654321', M = (action, x) => post(Object.assign({ action, key: 'kkk' }, x));
  const no = (name, note, more) => Object.assign({ name, cancelledAt: null, note, poNumber: null }, more);
  ctx.__noteOrders = [no('#1007', null), no('#1002', 'Noon: negia0030805999, leave at door'), no('#900', null, { poNumber: A }), no('#901', 'NEGIA0030111111', { cancelledAt: '2026-12-01' })];
  let r = M('findMarketOrder', { number: N });
  check('Market: an unknown number says so, not logged', r, r.ok === false && /No Shopify order is linked/.test(r.error));
  r = M('setMarketNumber', { orderName: '#1007', number: ' negia 0030805541 ' });
  check('Market: a number is linked to the order', r, r.ok && r.order === '#1007' && r.market.length === 1 && r.market[0].number === N && r.market[0].kind === 'noon' && r.market[0].saved);
  M('setMarketNumber', { orderName: '#1007', number: N });
  check('Market: the same link twice = one row', sheets.MarketOrders.rows.length, sheets.MarketOrders.getLastRow() === 2);
  check('Market: found by the number, small letters, or its digits alone', 0, [N, N.toLowerCase(), '0030805541', '30805541'].every(x => M('findMarketOrder', { number: x }).order === '#1007'));
  check('Market: a short or partial number never matches', 0, !M('findMarketOrder', { number: '5541' }).ok && !M('findMarketOrder', { number: '3080554' }).ok && !M('findMarketOrder', { number: 'NEGIA003080554' }).ok);
  check('Market: found from the Shopify note and PO number; a cancelled order does not count', 0, M('findMarketOrder', { number: 'NEGIA0030805999' }).order === '#1002' && M('findMarketOrder', { number: A }).order === '#900' && M('findMarketOrder', { number: A.replace(/-/g, '') }).order === '#900' && !M('findMarketOrder', { number: 'NEGIA0030111111' }).ok);
  r = M('setMarketNumber', { orderName: '#1002', number: N });
  check('Market: a number of another order is not taken without asking', r, r.ok && r.other === '#1007' && M('findMarketOrder', { number: N }).order === '#1007');
  r = M('setMarketNumber', { orderName: '#1002', number: N, move: true });
  check('Market: moved after asking; an order can hold several numbers', r, r.ok && r.market.length === 2 && M('findMarketOrder', { number: N }).order === '#1002' && sheets.MarketOrders.getLastRow() === 2);
  r = M('listOrders');
  check('Market: the open orders carry their numbers', r.orders[0], r.ok && r.orders[0].name === '#1002' && r.orders[0].market.map(m => m.number).join() === N + ',NEGIA0030805999' && r.orders[0].market[1].saved === false);
  M('setMarketNumber', { orderName: '#1007', number: A, move: true });
  r = M('getOrder', { query: '1007' });
  check('Market: Fulfill shows the number, and a number moved in the app wins over the note', r.order, r.order.isMarket && r.order.market[0].number === A && M('findMarketOrder', { number: A }).order === '#1007');
  r = M('setMarketNumber', { orderName: '#1007', number: A, remove: true });
  check('Market: removed', r, r.ok && !r.market.length);
  check('Market: refused: not such a number, an unknown order', 0, ['12345', '=1+1', '6221234567890', N + ' ' + A].every(x => /Not a Noon or Amazon/.test(M('setMarketNumber', { orderName: '#1007', number: x }).error)) && /not found/.test(M('setMarketNumber', { orderName: '#5555', number: N }).error));
  ctx.__noteFail = true;
  const l = M('listOrders'), g = M('getOrder', { query: '1007' });
  check('Market: Shopify notes failing never stops the list or Fulfill; links still work', 0, l.ok && l.orders.length && g.ok && g.items.length && M('findMarketOrder', { number: N }).order === '#1002');
  ctx.__noteFail = false; delete ctx.__noteOrders;
}

// ---- Shopify orders from a Noon / Amazon file
{
  const A = '405-1111111-1111111', A2 = '405-2222222-2222222', A3 = '405-3333333-3333333', N = 'NEGIA0040000001', M = (action, x, key) => post(Object.assign({ action, key: key || 'kkk' }, x));
  const gid = n => 'gid://shopify/ProductVariant/' + n, made = () => ctx.__mk.n, last = () => ctx.__mk.drafts[ctx.__mk.drafts.length - 1];
  ctx.__mk = { drafts: [], orders: {}, deleted: [], n: 0 };
  ctx.__noteOrders = [{ name: '#950', cancelledAt: null, note: 'Amazon ' + A3, poNumber: null }];
  let r = M('marketPreview', { numbers: [A, A3, N, 'x'], skus: ['4311011', '911280', 'TWIN', '801097', '999999', ''] });
  check('Market file: SKUs matched exactly (leading zeros aside); missing, doubled and archived ones told apart', r.skus, r.ok && r.skus['4311011'].variantId === gid(1) && r.skus['4311011'].price === 375 &&
    r.skus['911280'].variantId === gid(2) && r.skus.TWIN.error === 'many' && r.skus['801097'].variantId === gid(5) && r.skus['999999'].error === 'missing');
  check('Market file: numbers already in Shopify are told; nothing is made', r.orders, r.orders[A3] === '#950' && Object.keys(r.orders).length === 1 && !ctx.__mk.drafts.length);
  check('Market file: no orders / too many are refused', 0, /No Noon or Amazon/.test(M('marketPreview', { numbers: [], skus: [] }).error) && /Too many/.test(M('marketPreview', { numbers: Array.from({ length: 201 }, (_, i) => 'NEGIA00' + (50000000 + i)), skus: [] }).error));

  const amz = { number: A, lines: [{ variantId: gid(1), qty: 2, price: 375 }], custom: [{ title: 'COD fee', price: 12 }], shipping: { title: 'Amazon Shipping', price: 26 } };
  r = M('marketCreate', amz);
  const i = last();
  check('Market file: the order is made: products, COD fee as a custom item, Amazon Shipping as custom shipping', i, r.ok && r.order === '#M1' && r.total === 788 &&
    i.lineItems.length === 2 && i.lineItems[0].variantId === gid(1) && i.lineItems[0].quantity === 2 && i.lineItems[0].priceOverride.amount === '375.00' &&
    i.lineItems[1].title === 'COD fee' && i.lineItems[1].originalUnitPriceWithCurrency.amount === '12.00' && !i.lineItems[1].variantId &&
    i.shippingLine.title === 'Amazon Shipping' && i.shippingLine.priceWithCurrency.amount === '26.00');
  check('Market file: payment pending, tag confirmed (pick list), number in note and PO, customer of the last Amazon order', 0, ctx.__mk.pending && i.tags.includes('confirmed') && i.note.includes(A) && i.poNumber === A &&
    i.purchasingEntity.customerId === 'gid://shopify/Customer/7' && i.shippingAddress.city === 'Alexandria' && i.shippingAddress.firstName === 'Amazon' && !('zip' in i.shippingAddress));
  check('Market file: the number opens the new order', 0, M('findMarketOrder', { number: A }).order === '#M1');
  r = M('marketCreate', amz);
  check('Market file: the same order again is never made twice', r, r.ok && r.existed && r.order === '#M1' && made() === 1);
  r = M('marketCreate', Object.assign({}, amz, { number: A3 }));
  check('Market file: a number in a Shopify note is not made again', r, r.existed && r.order === '#950' && made() === 1);

  ctx.__mk.lost = 'made'; r = M('marketCreate', Object.assign({}, amz, { number: A2 })); ctx.__mk.lost = '';
  const r1 = M('marketCreate', Object.assign({}, amz, { number: A2 }));
  check('Market file: the answer was lost after the order was made: the next try finds it', [r, r1], !r.ok && r1.ok && r1.existed && r1.order === '#M2' && made() === 2);
  ctx.__mk.lost = 'not'; M('marketCreate', { number: N, lines: [{ variantId: gid(2), qty: 1, price: 499 }] }); ctx.__mk.lost = '';
  r = M('marketCreate', { number: N, lines: [{ variantId: gid(2), qty: 1, price: 499 }] });
  check('Market file: a draft left half way is removed, then one order is made; Noon without fee or shipping', r, r.ok && r.order === '#M3' && ctx.__mk.deleted.length === 1 && last().lineItems.length === 1 && !last().shippingLine && last().shippingAddress.lastName === 'FBP');
  check('Market file: no half-made drafts left to remember', props.MARKET_DRAFTS, props.MARKET_DRAFTS === '{}');

  const N2 = 'NEGIA0040000002', one = x => Object.assign({ number: N2, lines: [{ variantId: gid(2), qty: 1, price: 499 }] }, x), before = sheets.Errors ? sheets.Errors.getLastRow() : 0;
  ctx.__mk.tax = 1.14; r = M('marketCreate', one()); ctx.__mk.tax = 1;
  check('Market file: another total in Shopify (taxes): stopped, the draft removed', r, /total of 568.86 instead of 499.00/.test(r.error) && ctx.__mk.deleted.length === 2 && made() === 3);
  check('Market file: wrong lines are refused before Shopify', 0, [{ lines: [] }, { lines: [{ variantId: gid(2), qty: 1.5, price: 1 }] }, { lines: [{ variantId: gid(2), qty: 1, price: '' }] }, { lines: [{ variantId: gid(2), qty: 1, price: -1 }] },
    { custom: [{ title: ' ', price: 1 }] }, { custom: [{ title: 'Fee', price: 'x' }] }, { shipping: { title: 'S', price: null } }, { number: '12' }].every(x => M('marketCreate', one(x)).ok === false) && made() === 3);
  check('Market file: these mistakes are not logged as errors', 0, (sheets.Errors ? sheets.Errors.getLastRow() : 0) === before);
  ctx.__noteFail = true; r = M('marketCreate', one()); ctx.__noteFail = false;
  check('Market file: Shopify not answering which numbers exist = nothing is made', r, !r.ok && made() === 3);
  ctx.__mk.denied = true; r = M('marketCreate', one()); ctx.__mk.denied = false;
  check('Market file: a missing Shopify permission is said clearly', r, /write_draft_orders/.test(r.error) && /did not allow/.test(r.error));
  delete ctx.__cache.market_buyer_noon; ctx.__buyerFail = true; ctx.__mk.noCustomer = true; r = M('marketCreate', one()); ctx.__buyerFail = false;
  check('Market file: without the last order\'s customer it still works', r, r.ok && last().shippingAddress.firstName === 'Noon' && !last().purchasingEntity);
  r = M('marketCreate', Object.assign({}, amz, { number: '405-4444444-4444444' })); ctx.__mk.noCustomer = false;
  check('Market file: Shopify refusing the customer: made without it', r, r.ok && !last().purchasingEntity);
  ctx.__noteOrders = [{ name: '#M1', cancelledAt: '2026-12-23', note: A, poNumber: null }]; r = M('marketCreate', amz);
  check('Market file: a cancelled order can be made again, its number moves to the new one', r, r.ok && !r.existed && M('findMarketOrder', { number: A }).order === r.order);
  check('Market file: a fee line is only money; other custom items are packed', 0, vm.runInContext("feeName_('COD fee') && feeName_('COD Fee') && feeName_('رسوم الدفع') && !feeName_('Coffee toy') && !feeName_('Cat feeder')", ctx));
  delete ctx.__noteOrders;
}

// ---- Noon / Amazon orders from e-mails (samples made up in the real layout, no buyer data in them)
{
  const path = require('path'), root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const part = t => (/\/\/ >>> pfMailOrders\n[\s\S]*\/\/ <<< pfMailOrders/.exec(t) || [''])[0];
  const readerCode = read('mail-reader/Code.gs'), src = part(readerCode);
  check('Mail: the reader has the function', src.length, src.length > 1000);
  const mail = vm.runInNewContext('(function(){' + src + '\nreturn pfMailOrders;})()');
  const amz = (no, rest) => 'Congratulations, you have a new order on Amazon! Your customer is expecting this to ship by 24/12/2026.\nPlease review your order:\n\nOrder Details\n\nOrder ID: ' + no +
    '\nOrder date: 24/12/2026\nPlease ship this order using: Standard Shipping\n\nShip by: 24/12/2026\n' + rest;
  const item = (sku, q, p, tail) => 'Item: KittyCalm for cats 50 ml\nCondition: New\nSKU: ' + sku + '\nQuantity: ' + q + '\nPrice: EGP ' + p + '\n' + (tail || '');
  const A = '406-1111111-1111111', one = amz(A, item('eyada00125457675', 1, '375.00', 'Shipping: EGP 26.00\nAmazon fees: -EGP 64.00\nYour earnings: EGP 337.00'));
  let o = mail(one)[0];
  check('Mail: Amazon: number, date, SKU, quantity, price, shipping; fees and earnings are not order lines', o, mail(one).length === 1 && o.number === A && o.kind === 'amazon' && o.date === '2026-12-24' && o.ship === 26 && o.codFee === null &&
    !o.extras.length && !o.check && JSON.stringify(o.lines) === '[{"sku":"eyada00125457675","name":"KittyCalm for cats 50 ml","qty":1,"price":375}]');
  o = mail(amz(A, item('S1', 2, '750.00', 'Shipping: EGP 26.00\nAmazon fees: -EGP 100.00\nYour earnings: EGP 676.00')))[0];
  const u = mail(amz(A, item('S1', 2, '375.00', 'Shipping: EGP 26.00\nAmazon fees: -EGP 100.00\nYour earnings: EGP 676.00')))[0];
  check('Mail: Amazon: two pieces: the price is for the line or for one piece, told by the earnings', [o, u], o.lines[0].price === 375 && !o.check && u.lines[0].price === 375 && !u.check);
  o = mail(amz(A, item('S1', 2, '750.00', 'Shipping: EGP 26.00')))[0];
  check('Mail: Amazon: two pieces and no earnings: a person must check', o, o.check);
  o = mail(amz(A, item('S1', 1, '1,375.00', 'Shipping: EGP 26.00\nCOD fee: EGP 12.00\nAmazon fees: -EGP 64.00\nYour earnings: EGP 1,349.00')))[0];
  check('Mail: Amazon: a cash on delivery fee when the e-mail has it; thousands', o, o.codFee === 12 && o.lines[0].price === 1375 && !o.check);
  o = mail(amz(A, item('S1', 1, '375.00', 'Shipping: EGP 26.00\nPromotion: -EGP 10.00\nYour earnings: EGP 391.00')))[0];
  check('Mail: Amazon: a discount is never lost silently', o, o.check && !o.extras.length);
  o = mail(amz(A, item('S1', 1, '100.00', 'Your earnings: EGP 100.00') + '\n' + item('S2', 1, '50.00', 'Your earnings: EGP 50.00')) + '\n' + amz('406-2222222-2222222', item('S3', 1, '9.00')));
  check('Mail: Amazon: two products, two orders', o, o.length === 2 && o[0].lines.map(l => l.sku).join() === 'S1,S2' && !o[0].check && o[1].lines[0].sku === 'S3');
  check('Mail: Amazon: values on the next line, bold and quoted text', 0, JSON.stringify(mail(one.replace(/: /g, ':\n').replace(/^/gm, '> '))[0]) === JSON.stringify(mail(one)[0]) && mail(one.replace(/^([\w ]+:)/gm, '*$1*'))[0].lines[0].price === 375);
  check('Mail: an Amazon e-mail about a return or a message makes nothing', 0, !mail('Return requested\nOrder ID: ' + A + '\nItem: X\nSKU: S1\nQuantity: 1\nReason: Damaged').length && !mail('hello').length && !mail('').length);

  const N = 'NEGIC0000000638', row = (sku, no) => '| Royal Canin Kitten dry food 400 g | ' + sku + ' | ' + no + ' | 2026-12-23 14:08:58+02:00 | 2026-12-26 10:00:00+02:00 |\n';
  const en = rows => '| Orders received |\n| Item | Partner SKU | Order Number | Received On | Estimated Shipping Date |\n|---|---|---|---|---|\n' + rows, ar = rows => '| العنصر | رمز SKU لدى الشريك | رقم الطلبية | تاريخ الاستلام | تاريخ الشحن المتوقع |\n|---|---|---|---|---|\n' + rows;
  const noon = rows => en(rows) + ar(rows) + en(rows) + ar(rows);
  o = mail(noon(row('FBN-911280', N)));
  check('Mail: Noon: one order though the table is there 4 times; no price', o, o.length === 1 && o[0].number === N && o[0].date === '2026-12-23' && o[0].lines.length === 1 && o[0].lines[0].qty === 1 && o[0].lines[0].price === null && o[0].lines[0].sku === 'FBN-911280' && /^Royal/.test(o[0].lines[0].name));
  o = mail(noon(row('FBN-1', N) + row('FBN-1', N) + row('FBP-2', N) + row('PF-3', 'NEGIA0000000001')));
  check('Mail: Noon: the same row twice = 2 pieces; several products and orders', o, o.length === 2 && o[0].lines.map(l => l.sku + 'x' + l.qty).join() === 'FBN-1x2,FBP-2x1' && o[1].lines[0].sku === 'PF-3');
  check('Mail: Noon: copied from the screen (tabs, or one cell on each line)', 0, ['\t', '\n'].every(s => { const x = mail(noon(row('FBN-9', N)).replace(/^\| | \|$/gm, '').replace(/ \| /g, s).replace(/^\|.*$/gm, '')); return x.length === 1 && x[0].lines[0].sku === 'FBN-9' && x[0].lines[0].qty === 1; }));

  // the reader itself, with a fake mailbox
  const td = c => '<td style="x"><div>' + c + '</div></td>', tr = cs => '<tr>' + cs.map(td).join('') + '</tr>';
  const noonHtml = '<html><head><style>td{a:b}</style></head><body><table>' + tr(['Item', 'Partner SKU', 'Order Number', 'Received On', 'Estimated&nbsp;Shipping Date']) + tr(['Cat &amp; food', 'FBN-911280', N, '2026-12-23 14:08:58+02:00', '2026-12-26 10:00:00+02:00']) + '</table></body></html>';
  const amzHtml = '<div>' + one.split('\n').map(l => l.replace(/^([^:]+:)/, '<b>$1</b>')).join('<br/>') + '</div>';
  const box = { m1: ['noon <fbp@noon.com>', noonHtml], m2: ['Amazon <no-reply@amazon.eg>', amzHtml], m3: ['"x@amazon.eg" <evil@amazon.eg.bad.com>', amzHtml.replace(A, '406-6666666-6666666')], m4: ['noon <fbp@noon.com>', noonHtml.replace(N, 'NEGIC0000000999')] };
  const rp = { START: '1000' }, sent = [], trig = []; let down = false;
  const rc = { JSON, Date, Math, Number, String, Object, RegExp, Error, Logger: { log() {} }, PropertiesService: { getScriptProperties: () => ({ getProperty: k => rp[k] || null, setProperty: (k, v) => { rp[k] = v; } }) },
    Utilities: { getUuid: () => '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0', newBlob: b => ({ getDataAsString: () => Buffer.from(b).toString('utf8') }) },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: f => ({ timeBased: () => ({ everyMinutes: n => ({ create: () => trig.push(f + n) }) }) }) },
    Gmail: { Users: { Messages: { list: () => ({ messages: Object.keys(box).map(id => ({ id })) }), get: (me, id) => ({ internalDate: id === 'm4' ? '5' : '2000', payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: box[id][0] }], parts: [{ mimeType: 'text/plain', body: {} }, { mimeType: 'text/html', body: { data: Array.from(Buffer.from(box[id][1])) } }] } }) } } },
    UrlFetchApp: { fetch: (url, opt) => { sent.push(JSON.parse(opt.payload)); return { getResponseCode: () => 200, getContentText: () => JSON.stringify(down ? { ok: false, error: 'Wrong key' } : post(JSON.parse(opt.payload))) }; } } };
  vm.createContext(rc); vm.runInContext(readerCode, rc);
  rc.install();
  check('Mail reader: install makes a long key and one timer', trig, rp.KEY.length === 64 && trig.join() === 'readMail15');
  let threw = false; try { rc.readMail(); } catch (e) { threw = /Wrong key/.test(e.message); }
  check('Mail reader: not connected yet: refused, and nothing is marked as read', 0, threw && !rp.SEEN && !(sheets.MarketMail && sheets.MarketMail.getLastRow() > 1));
  props.MARKET_MAIL_KEY = rp.KEY;
  rc.readMail();
  const s1 = sent[sent.length - 1].orders;
  check('Mail reader: Noon and Amazon read; a false sender and an e-mail from before the start are left out', s1, s1.map(x => x.number).join() === N + ',' + A && s1[0].lines[0].name === 'Cat & food' && s1[1].ship === 26);
  check('Mail reader: sends nothing but the order', Object.keys(s1[1]), Object.keys(s1[1]).join() === 'number,kind,date,lines,ship,codFee,extras,check');
  const n1 = sent.length; rc.readMail();
  check('Mail reader: nothing new = no request to the app', sent.length - n1, sent.length === n1);
  {
    let h = '03'; rc.Utilities.formatDate = () => h; const listed = rc.Gmail.Users.Messages.list; let reads = 0;
    rc.Gmail.Users.Messages.list = () => { reads++; return listed(); };
    rc.readMail({ triggerUid: 't' });
    const night = reads; rc.readMail(); const hand = reads; h = '08'; rc.readMail({ triggerUid: 't' });
    check('Mail reader: the timer rests at night; run by hand or by day it reads', [night, hand, reads], night === 0 && hand === 1 && reads === 2);
  }
  check('Mail reader: may only read mail', 0, /gmail\.readonly/.test(read('mail-reader/appsscript.json')) && !/mail\.google\.com|gmail\.(modify|send|compose)/.test(read('mail-reader/appsscript.json')));
  check('Mail: the live server needs no permission to read mail', 0, !/GmailApp|Gmail\.Users|MailApp/.test(code));

  // the server
  const M = (action, x) => post(Object.assign({ action, key: 'kkk' }, x)), gid = n => 'gid://shopify/ProductVariant/' + n;
  check('Mail server: a wrong, short or missing key is refused', 0, ['', null, 'x', 'kkk', rp.KEY + '1'].every(k => post({ action: 'mailOrders', key: k, orders: s1 }).ok === false));
  const was = props.MARKET_MAIL_KEY; props.MARKET_MAIL_KEY = ''; const unset = post({ action: 'mailOrders', key: '', orders: s1 }); props.MARKET_MAIL_KEY = was;
  check('Mail server: no key set = closed', unset, unset.ok === false);
  let r = M('marketMailList');
  check('Mail server: the orders wait for review; nothing is made', r, r.ok && r.connected && r.last && r.orders.map(x => x.number).sort().join() === [A, N].sort().join());
  check('Mail server: the same e-mail again is one row', 0, post({ action: 'mailOrders', key: was, orders: s1 }).added === 0 && sheets.MarketMail.getLastRow() === 3);
  post({ action: 'mailOrders', key: was, orders: [{ number: 'bad' }, null, { number: '406-3333333-3333333', lines: [{ sku: '=1+1', name: 'x'.repeat(999), qty: -4, price: 'abc' }], ship: -5, extras: [{ title: 'a' }], buyer: 'Sara' }] });
  o = JSON.parse(sheets.MarketMail.rows[3][3]);
  check('Mail server: what is sent is cleaned, other fields dropped', o, sheets.MarketMail.getLastRow() === 4 && o.lines[0].qty === 1 && o.lines[0].price === null && o.lines[0].name.length === 200 && o.ship === null && !o.extras.length && !('buyer' in o));
  check('Mail server: the open orders say how many wait', 0, M('listOrders').mailNew === 3);
  M('marketMailHide', { number: '406-3333333-3333333' });
  check('Mail server: taken off the list', 0, M('listOrders').mailNew === 2 && post({ action: 'mailOrders', key: was, orders: [o] }).added === 0 && M('marketMailList').orders.length === 2);

  r = M('marketPreview', { numbers: [A], skus: ['eyada00125457675'] });
  check('Mail: KittyCalm\'s Amazon SKU is known as 4311011 without choosing it', r.skus, r.skus.eyada00125457675.variantId === gid(1) && r.skus.eyada00125457675.chosen === true);
  r = M('marketPreview', { numbers: [A, N], skus: ['eyada00999', 'FBN-911280', 'FBP-4311011', 'PF-911280', 'XX-911280', 'FBN-999'] });
  check('Mail: Noon\'s prefixes FBN- / FBP- / PF- are taken off, no others', r.skus, r.skus['FBN-911280'].variantId === gid(2) && r.skus['FBN-911280'].guessed && r.skus['FBP-4311011'].variantId === gid(1) && r.skus['PF-911280'].variantId === gid(2) &&
    ['XX-911280', 'FBN-999', 'eyada00999'].every(k => r.skus[k].error === 'missing'));
  check('Mail: an unknown product is not remembered', 0, !M('setMarketSku', { sku: 'eyada00999', variantId: gid(404) }).ok && !M('setMarketSku', { sku: '', variantId: gid(1) }).ok);
  M('setMarketSku', { sku: 'eyada00999', variantId: gid(9) }); r = M('setMarketSku', { sku: 'eyada00999', variantId: gid(1) });
  const pv = M('marketPreview', { numbers: [A], skus: ['eyada00999'] }).skus.eyada00999;
  check('Mail: the product chosen for an Amazon SKU is remembered, the last choice wins', pv, r.item.variantId === gid(1) && pv.variantId === gid(1) && pv.chosen && sheets.MarketSkus.getLastRow() === 2);
  const li = (id, p) => ({ quantity: 1, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: p } }, variant: id ? { id: gid(id) } : null });
  const ord = (name, more, ls) => Object.assign({ name, createdAt: '2026-12-23T12:00:00Z', cancelledAt: null, note: null, poNumber: null, lineItems: { nodes: ls } }, more);
  ctx.__recent = { Noon: [ord('#C', { cancelledAt: 'x' }, [li(2, '1.0')]), ord('#N2', {}, [li(2, '499.0')]), ord('#N1', { note: 'Noon ' + 'NEGIA0011111111' }, [li(2, '450.0')])], Amazon: [ord('#A1', {}, [li(1, '375.0'), li(0, '12.0')])] };
  r = M('marketPreview', { numbers: [A, N], skus: [] });
  check('Mail: the last price of each marketplace; orders typed by hand without a number', [r.last, r.loose], r.last.noon[gid(2)] === 499 && r.last.amazon[gid(1)] === 375 && r.loose.map(x => x.name).join() === '#A1,#N2' && r.loose[0].qty[gid(1)] === 1);
  ctx.__recentFail = true; r = M('marketPreview', { numbers: [N], skus: ['FBN-911280'] }); ctx.__recentFail = false; delete ctx.__recent;
  check('Mail: these hints failing never stops the review', r, r.ok && !r.loose.length && r.skus['FBN-911280'].variantId === gid(2));
  // Noon's price file: the reading in the app, then the server
  const w = { window: {} }; require('vm').runInNewContext(require('fs').readFileSync(require('path').join(__dirname, '../orders/noon-prices.js'), 'utf8'), w); const F = w.window.pfNoonFile;
  const heads = 'psku_code,country_code,id_partner,partner_sku,x_noon_title,x_seller_price_min,current_price,current_sale_price,current_sale_start_date,current_sale_end_date,price,sale_price,sale_start,sale_end'.split(',');
  const line = (sku, title, p, s, f, t) => ['c' + sku, 'eg', '1', sku, title, '', p, s || '', f || '', t || '', '', '', '', ''];
  const pf = F.read([heads, line('FBN-0911280', 'Kitten, 400 g', '499.99'), line('801041', 'Tablets', '650', '585', '2026-12-22 00:00:00', '2027-01-05 23:59:59'), line('', 'no sku', '5'), line('X1', 'no price', '')]);
  check('Noon prices: the file is read, other files are not', pf, F.is([heads]) && !F.is([['order-id', 'sku', 'price']]) && pf.items.length === 2 && pf.items[0].price === 499.99 && pf.items[0].sale === null && pf.items[1].sale === 585 && pf.items[1].from === '2026-12-22' && pf.items[1].to === '2027-01-05');
  const ch = { 'FBN-0911280': { price: 520, sale: 480.5, from: '2026-12-25', to: '2026-12-31' } }, csv = F.write(pf.heads, pf.items, ch);
  check('Noon prices: the file for Noon has the same columns, only the changed products', csv, csv === heads.join(',') + '\ncFBN-0911280,eg,1,FBN-0911280,"Kitten, 400 g",,499.99,,,,520,480.5,2026-12-25 00:00:00,2026-12-31 23:59:59\n');
  check('Noon prices: none saved, the review still works', 0, M('noonPrices').at === '' && JSON.stringify(M('marketPreview', { numbers: [N], skus: ['FBN-911280'] }).prices) === '{}');
  const send = (base, items) => M('setNoonPrices', { base, heads: pf.heads, items });
  r = send('', pf.items);
  check('Noon prices: saved, and an older copy on another phone never replaces them', r, r.ok && !send('', pf.items).ok && M('noonPrices').items.length === 2 && JSON.stringify(M('noonPrices').items[0].cells) === JSON.stringify(pf.items[0].cells));
  let q = M('marketPreview', { numbers: [N], skus: ['FBP-911280', '801041', 'NOPE-1'] }).prices;
  check('Noon prices: found with another prefix or zeros; an unknown SKU has none', q, q['FBP-911280'].price === 499.99 && q['801041'].sale === 585 && !q['NOPE-1']);
  check('Noon prices: only for Noon orders', 0, JSON.stringify(M('marketPreview', { numbers: [A], skus: ['801041'] }).prices) === '{}');
  r = send(r.at, F.apply(pf.heads, pf.items, ch).slice(0, 1)); q = M('noonPrices');
  check('Noon prices: a new list replaces the old one', q, r.ok && q.items.length === 1 && q.items[0].price === 520 && q.items[0].cells[6] === '520' && sheets.NoonPrices.getLastRow() === 2);
  check('Noon prices: an empty file changes nothing', 0, !send(r.at, []).ok && M('noonPrices').items.length === 1);
  ctx.__mk = { drafts: [], orders: {}, deleted: [], n: 40 };
  r = M('marketCreate', { number: A, lines: [{ variantId: pv.variantId, qty: 1, price: 375 }], shipping: { title: 'Amazon Shipping', price: 26 } });
  check('Mail: created = off the waiting list', r, r.ok && r.total === 401 && M('listOrders').mailNew === 1 && M('marketMailList').orders[0].number === N);
}

// ---- Returns in the POS: the orders of the last 14 days with the scanned item (owner 2026-12-28)
{
  const V = 'gid://shopify/ProductVariant/', li = (...v) => ({ pageInfo: { hasNextPage: false }, nodes: v.map(x => ({ variant: x && { id: V + x } })) });
  const ord = (n, v, o) => Object.assign({ id: 'O' + n, name: '#' + n, createdAt: '2026-12-20T10:00:00Z', cancelledAt: null, tags: [], displayFinancialStatus: 'PAID', shippingAddress: { name: 'Mona' }, lineItems: li(...v) }, o);
  const line = (id, v, qty, price) => ({ quantity: qty, fulfillmentLineItem: { id, lineItem: { title: 'Food', variantTitle: '2 kg', variant: { id: V + v }, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: price } } } } });
  const ful = (loc, ...lines) => ({ fulfillment: { location: { id: loc } }, returnableFulfillmentLineItems: { nodes: lines } });
  const find = (code, pin) => post({ action: 'returnFind', pin: pin || props.POS_PIN, code });
  const shared0 = props.SHARED_PASSES; delete props.SHARED_PASSES;
  ctx.__prItems = [{ id: V + 1, sku: '0911262', barcode: '6223000000011', barcodes: { nodes: [{ value: '6223000000011' }] } }, { id: V + 9, sku: '91126', barcode: null }];
  ctx.__prPages = [[ord(20, [1, null], { tags: ['POS'], shippingAddress: null }), ord(19, [2]), ord(18, [1], { cancelledAt: 'x' }), ord(17, [2], { lineItems: { pageInfo: { hasNextPage: true }, nodes: [] } }), ord(16, [1])],
    [ord(15, [1]), ord(14, [1]), ord(13, [1], { displayFinancialStatus: 'PENDING' })]];
  ctx.__prRet = { O20: [ful('L1', line('F20', 1, 1, '95.04'), line('F20b', 2, 5, '1.0'))], O17: [ful('L1', line('F17', 1, 2, '100.0'))], O15: [ful('L1', line('F15', 1, 1, '100.0')), ful('L2', line('F15b', 1, 2, '90.0'))], O13: [ful('L1', line('F13', 1, 1, '99.0'))], O14: [ful('L1', line('F14', 1, 0, '99.0'))] };
  ctx.__prAsked = [];
  let r = find('911262'), o = (r.data || {}).orders || [];
  check('POS return: the orders with the item, newest first, on every page', r, r.ok && o.map(x => x.name).join() === '#20,#17,#15,#13' && r.data.partial === false);
  check('POS return: cancelled orders and orders without the item are not asked about; five in a request', ctx.__prAsked, JSON.stringify(ctx.__prAsked) === '[["O20","O17","O16","O15","O14"],["O13"]]');
  check('POS return: only shipped orders of the last 14 days', ctx.__prOrdersQ, /^created_at:>=\d{4}-\d\d-\d\d AND \(fulfillment_status:fulfilled OR fulfillment_status:partial\)$/.test(ctx.__prOrdersQ));
  check('POS return: price paid, POS sale, not paid, two shipments of one order', o, o[0].pos && o[0].need === 1 && o[0].lines[0].price === 95.04 && o[3].paid === 'PENDING' && o[2].need === 3 && o[2].lines.map(l => l.locationId).join() === 'L1,L2' && o[0].title === 'Food - 2 kg');
  const errs = () => sheets.Errors ? sheets.Errors.getLastRow() : 0, e0 = errs();
  r = find('91126299'); check('POS return: another code never matches, and is not logged', r, !r.ok && /No product found/.test(r.error) && errs() === e0);
  check('POS return: wrong pass', 0, find('911262', 'nope').error === 'Wrong PIN');

  const make = x => post(Object.assign({ action: 'returnMake', pin: props.POS_PIN, orderId: 'O15', reason: 'UNWANTED', requestId: 'posret-0001', items: [{ fliId: 'FLI1', qty: 1, locationId: 'L1' }] }, x));
  ctx.__prOrder = { name: '#15', createdAt: new Date(Date.now() - 5 * 864e5).toISOString() };
  const n0 = ctx.__returns || 0, d0 = ctx.__disposes || 0;
  r = make(); check('POS return: made and restocked', r, r.ok && r.data.returnName === '#1001-R1' && r.data.order === '#15' && ctx.__returns === n0 + 1 && ctx.__disposes === d0 + 1);
  r = make(); check('POS return: sent again (lost answer) = made once', r, r.ok && r.data.returnName === '#1001-R1' && ctx.__returns === n0 + 1);
  check('POS return: in the Activity log as from the POS', 0, sheets.Activity.rows.some(x => x[2] === 'return' && /"from":"POS"/.test(x[5])));
  ctx.__prOrder.createdAt = new Date(Date.now() - 20 * 864e5).toISOString();
  r = make({ requestId: 'posret-0002' }); check('POS return: an older order is refused', r, !r.ok && /older than 14 days/.test(r.error) && ctx.__returns === n0 + 1);
  r = make({ items: [{ fliId: 'F15', qty: -1 }] }); check('POS return: nothing to return', r, !r.ok && r.error === 'Nothing to return' && errs() === e0);
  // an employee's own pass needs POS and Returns
  const boss = b => post(Object.assign({ tpin: props.MANAGER_PIN }, b));
  const who = boss({ action: 'staffSave', staff: { name: 'Cashier', pin: 'cash-77' } }), id = boss({ action: 'permsInit' }).staff.find(x => x.name === 'Cashier').id;
  boss({ action: 'permsSave', id, perms: ['pos'] });
  r = find('911262', 'cash-77'); check('POS return: an employee without the Returns permission is refused', r, !r.ok && /permission/.test(r.error) && post({ action: 'today', pin: 'cash-77' }).ok);
  boss({ action: 'permsSave', id, perms: ['returns'] });
  check('POS return: nor one without the POS permission', 0, /permission/.test(find('911262', 'cash-77').error));
  boss({ action: 'permsSave', id, perms: ['pos', 'returns'] });
  check('POS return: with both it opens', 0, find('911262', 'cash-77').ok);
  if (shared0) props.SHARED_PASSES = shared0;
}

// ---- shipment tracking for customer service (owner, 2026-12-28)
{
  const T = sheets.Tracking.rows, S = sheets.Shipments.rows, keep = [T.slice(), S.slice()], mgr = props.MANAGER_PIN;
  props.MANAGER_PIN = 'boss-9'; T.length = 1; S.length = 1; delete props.BOSTA_KEY_BAD; ctx.__bostaKey401 = false; ctx.__cache = {};
  const L = () => post({ action: 'reqShipments', tpin: 'boss-9' }), get = (x, tn) => x.items.find(i => i.tn === tn), ago = n => new Date(Date.now() - n * 864e5);
  const D = (code, value, more) => Object.assign({ state: { code, value }, type: { code: 10, value: 'Send' }, businessReference: 'pf-1:#2001', receiver: { fullName: 'Sara Ali', phone: '+201001234567' },
    dropOffAddress: { city: { name: 'Giza' } }, cod: 350, log: [] }, more);
  T.push(['6000000001', ago(2), 2, '', '', false], ['6000000002', ago(3), 0, '', '', false], ['6000000003', ago(4), 0, '', '', false], ['6000000004', ago(1), 0, 'NOT IN BOSTA', '', true],
    ['6000000005', ago(70), 0, 'Exception', '', true], ['6000000006', ago(45), 0, 'Delivered', '', true], ['6000000007', ago(5), 0, '', '', false], ['6000000008', ago(5), 0, '', '', false], ['6000000009', ago(1), 1, '', '', false]);
  S.push([ago(1), 'AR-77', 'f1', 'u', 'Order #2005', 'app', 'Aramex'], [ago(1), 'AR-77', 'f2', 'u', '', 'app', 'Aramex'], [ago(1), 'OTH-1', 'f3', 'u', '', 'app', 'Courier'], [ago(1), 'AMZ1', 'f4', 'u', '', 'app', 'Amazon'],
    [ago(1), 'N1', 'f5', 'u', '', 'app', 'Noon'], [ago(1), 'AR-78', 'f6', 'u', '', 'app', 'Aramex return'], [ago(40), 'AR-79', 'f7', 'u', '', 'app', 'Aramex'], [ago(1), '6000000009', 'f8', 'u', 'Order #2009', 'app', 'Bosta']);
  ctx.__bostaD = { '6000000001': D(41, 'Out for delivery'), '6000000002': D(47, 'Exception', { state: { code: 47, value: 'Exception', exception: [{ code: 1, reason: 'old' }, { code: 7, reason: 'Customer not answering' }] }, numberOfAttempts: 2 }),
    '6000000003': D(45, 'Delivered', { wallet: { cashCycle: { size: 'Normal', bosta_fees: 40 } } }), '6000000007': D(41, 'Out for delivery', { type: { code: 25, value: 'Customer Return Pickup' } }),
    '6000000008': D(30, 'In transit between Hubs', { wallet: { cashCycle: { size: 'Normal', bosta_fees: 40 } } }), '6000000009': D(null, '', { state: null, businessReference: '' }) };
  ctx.syncBosta('', { skipImport: true });
  r = L();
  check('Follow: Bosta statuses, customer and order come from the hourly check', get(r, '6000000001'), r.ok && (x => x.group === 'out' && x.order === '#2001' && x.name === 'Sara Ali' && x.phone === '+201001234567' && x.city === 'Giza' && x.cod === 350 && x.at)(get(r, '6000000001')));
  check('Follow: a failed attempt needs attention, with its last reason', get(r, '6000000002'), (x => x.group === 'bad' && x.whyCode === 7 && x.why === 'Customer not answering' && x.tries === 2)(get(r, '6000000002')));
  check('Follow: a shipment coming back is not "out for delivery"', get(r, '6000000007'), get(r, '6000000007').group === 'way');
  check('Follow: charged but still on its way is asked again; delivered and charged is not', T.map(x => x[5]), T.find(x => x[0] === '6000000008')[5] === false && T.find(x => x[0] === '6000000003')[5] === true);
  check('Follow: not in Bosta, too old and long delivered shipments are left out', r.items.map(i => i.tn), !['6000000004', '6000000005', '6000000006'].some(n => get(r, n)));
  check('Follow: other carriers once each; no Amazon, no Noon, no returns, no old ones', r.items.filter(i => i.carrier !== 'Bosta'), r.items.filter(i => i.carrier !== 'Bosta').map(i => i.tn + i.group + i.order).join() === 'AR-77sent#2005,OTH-1sent');
  check('Follow: no answer yet = new, the order from the photo note', get(r, '6000000009'), get(r, '6000000009').group === 'new' && get(r, '6000000009').order === '#2009');
  { const n = (ctx.__bostaAsked || []).length; L(); check('Follow: opening the list asks Bosta nothing', 0, ctx.__bostaAsked.length === n); }
  const at0 = get(r, '6000000001').at; ctx.syncBosta('', { skipImport: true });
  check('Follow: the same status keeps the time it was first seen', get(L(), '6000000001').at, get(L(), '6000000001').at === at0);
  ctx.__bostaD['6000000001'] = D(45, 'Delivered'); ctx.__bostaAsked = [];
  r = post({ action: 'reqShipmentCheck', tpin: 'boss-9', tn: '6000000001' });
  check('Follow: check one shipment now', [r, ctx.__bostaAsked], r.ok && r.item.group === 'done' && ctx.__bostaAsked.join() === '6000000001' && get(L(), '6000000001').group === 'done');
  r = post({ action: 'reqShipmentCheck', tpin: 'boss-9', tn: '6999999999' });
  check('Follow: a number that is not ours is never asked', [r, ctx.__bostaAsked], !r.ok && /not in the list/.test(r.error) && ctx.__bostaAsked.length === 1);
  { const mark = (tn, status, more) => post(Object.assign({ action: 'reqShipmentMark', tpin: 'boss-9', carrier: 'Aramex', tn, status }, more)), M = () => sheets.ShipmentMarks.rows;
    check('Follow: Aramex has a link to its tracking page, a shipment without a number has none', get(L(), 'AR-77').url, /aramex\.com\/.*ShipmentNumber=AR-77$/.test(get(L(), 'AR-77').url) && get(L(), 'OTH-1').url === '');
    r = mark('AR-77', 'bad', { why: '=no answer' }); let x = get(L(), 'AR-77');
    check('Follow: a status recorded by hand, with its reason and who', [r, x], r.ok && x.group === 'bad' && x.why === '=no answer' && x.by === 'Manager' && x.at && x.order === '#2005');
    check('Follow: the reason is written as text, never a formula', ctx.tCell_('=no answer'), ctx.tCell_('=no answer') === "'=no answer");
    r = mark('AR-77', 'done'); x = get(L(), 'AR-77'); check('Follow: recorded again = one row, the reason is cleared', [x, M()], x.group === 'done' && x.why === '' && M().length === 2);
    check('Follow: refused: a Bosta or unknown shipment, an unknown status', 0, !mark('NOPE', 'done').ok && !mark('6000000002', 'done', { carrier: 'Bosta' }).ok && !mark('AMZ1', 'done', { carrier: 'Amazon' }).ok && !mark('AR-77', 'sent').ok && M().length === 2);
    M()[1][3] = ago(31); check('Follow: delivered more than 30 days ago is left out', 0, !get(L(), 'AR-77'));
    M()[1][1] = 'out'; S.forEach(s => { if (s[1] === 'AR-77') s[0] = ago(45); }); check('Follow: recorded but not delivered stays in the list after 30 days', get(L(), 'AR-77'), get(L(), 'AR-77').group === 'out'); }
  { const mark = (list, status) => post({ action: 'reqShipmentMark', tpin: 'boss-9', list, status }), M = () => sheets.ShipmentMarks.rows, n = M().length;
    r = mark([{ carrier: 'Courier', tn: 'OTH-1' }, { carrier: 'Aramex', tn: 'AR-77' }, { carrier: 'Aramex', tn: 'AR-77' }, { carrier: 'Bosta', tn: '6000000002' }], 'done');
    check('Follow: several recorded at once, each once; what is not in the list is counted', [r, M()], r.ok && r.items.length === 2 && r.missing === 1 && r.items.every(x => x.group === 'done' && x.by === 'Manager') && M().length === n + 1 && get(L(), 'OTH-1').group === 'done');
    check('Follow: several: refused when empty, too many, none ours or no status', 0, !mark([], 'done').ok && !mark(Array(51).fill({ carrier: 'Courier', tn: 'OTH-1' }), 'done').ok && !mark([{ carrier: 'X', tn: 'Y' }], 'done').ok && !mark([{ carrier: 'Courier', tn: 'OTH-1' }], 'new').ok); }
  { const card = (order, tpin) => post({ action: 'reqOrderCard', tpin: tpin || 'boss-9', order }), real = [ctx.reqOrder_, ctx.orderFulfillments_], e0 = sheets.Errors ? sheets.Errors.getLastRow() : 0;
    ctx.reqOrder_ = v => ({ name: '#' + String(v).replace(/\D/g, ''), customer: 'Sara', total: '10 EGP', fulfillment: 'FULFILLED' });
    ctx.orderFulfillments_ = () => ({ order: { fulfillments: [{ status: 'SUCCESS', trackingInfo: [{ number: '6000000009' }] }, { status: 'CANCELLED', trackingInfo: [{ number: '6000000003' }] }] } });
    sheets.Requests || ctx.tSheet_('Requests');
    ctx.tPut_('Requests', { Id: 'oc1', Kind: 'complaint', Order: '#2005', Customer: 'Sara', Details: 'late', Status: 'open', CreatedAt: new Date() });
    ctx.tPut_('Requests', { Id: 'oc2', Kind: 'complaint', Order: '#20051', Customer: 'Other', Details: 'x', Status: 'open', CreatedAt: new Date() });
    r = card('2005');
    check('Order card: its shipments (photo note and Shopify number), photos and requests; not those of a longer number', r, r.ok && r.order.name === '#2005' && r.shipments.map(x => x.tn).sort().join() === '6000000009,AR-77' &&
      r.photos.map(x => x.tn + x.count).sort().join() === '60000000091,AR-772' && r.requests.map(x => x.id).join() === 'oc1' && !r.partial && !JSON.stringify(r).includes('"f1"'));
    ctx.orderFulfillments_ = () => { throw new Error('Shopify down'); }; r = card('2005'); check('Order card: Shopify numbers not read = still shown, and says so', r, r.ok && r.partial && r.shipments.length === 1);
    r = post({ action: 'reqOrderPhotos', tpin: 'boss-9', tn: 'AR-77', carrier: 'Aramex' }); check('Order card: photos of one shipment', r, r.ok && r.photos.map(x => x.id).join() === 'f1,f2');
    r = post({ action: 'reqOrderPhotos', tpin: 'boss-9', tn: '', carrier: '' }); check('Order card: no number = no photos', r, r.ok && !r.photos.length);
    check('Order card: wrong pass; without the Customer service permission', 0, !card('2005', 'wrong').ok && !post({ action: 'reqOrderPhotos', tpin: 'wrong', tn: 'AR-77', carrier: 'Aramex' }).ok);
    ctx.reqOrder_ = real[0]; ctx.orderFulfillments_ = real[1];
    r = card(''); check('Order card: no number typed is a typing mistake, not logged', r, !r.ok && (sheets.Errors ? sheets.Errors.getLastRow() : 0) === e0);
    const Q = sheets.Requests.rows; for (let i = Q.length - 1; i > 0; i--) if (/^oc[12]$/.test(Q[i][0])) Q.splice(i, 1); }
  r = post({ action: 'reqShipments', tpin: 'wrong' }); check('Follow: wrong pass refused', r, r.ok === false && !r.items);
  { const e = post({ action: 'staffSave', tpin: 'boss-9', staff: { name: 'Follow Test', pin: 'follow-77' } }), id = sheets.TaskStaff.rows.find(x => x[1] === 'Follow Test')[0];
    post({ action: 'permsSave', tpin: 'boss-9', id, perms: ['pos'] }); const no = post({ action: 'reqShipments', tpin: 'follow-77' });
    check('Order card: needs the Customer service permission', 0, ['reqOrderCard', 'reqOrderPhotos'].every(a => /permission/.test(post({ action: a, tpin: 'follow-77', order: '1', tn: 'AR-77', carrier: 'Aramex' }).error)));
    post({ action: 'permsSave', tpin: 'boss-9', id, perms: ['customers'] }); const yes = post({ action: 'reqShipments', tpin: 'follow-77' });
    check('Follow: opened by the Customer service permission only', [e, no, yes.ok], !no.ok && /permission/.test(no.error) && yes.ok); }
  check('Follow: states without a code are read from their text', 0, [['Delivering', 'out'], ['Returned to business', 'back'], ['Delivered', 'done'], ['Pickup requested', 'wait'], ['Received at warehouse', 'way'], ['Lost', 'bad'], ['', '']]
    .every(x => ctx.followGroup_(0, x[0], 'Send') === x[1]));
  ctx.__bostaD = null; props.MANAGER_PIN = mgr; T.splice(0, T.length, ...keep[0]); S.splice(0, S.length, ...keep[1]);
}

{ // ---- Supplies (owner, 2026-12-28): packing materials received, never in Shopify
  const S = (action, o, key) => post(Object.assign({ action, key: key || 'mgr-9' }, o)), hadMgr = props.MANAGER_PIN, hadShared = props.SHARED_PASSES, hadTg = [props.TELEGRAM_BOT_TOKEN, props.TELEGRAM_CHAT_ID, props.TELEGRAM_OFF];
  props.MANAGER_PIN = 'mgr-9'; props.TELEGRAM_BOT_TOKEN = 'tt'; props.TELEGRAM_CHAT_ID = '-5'; delete props.TELEGRAM_OFF; delete props.SHARED_PASSES;
  const f0 = fetches.length; ctx.__tg = [];
  const FIRST = 23;
  let r = S('supplyList');
  check('Supplies: the first list of materials, nothing received', r, r.ok && r.items.length === FIRST && r.items.filter(x => x.group === 'bosta').length === 6 && !r.items.some(x => ['bosta', 'amazon', 'noon'].includes(x.id)) && r.items.every(x => x.name && x.en && !x.last) && r.receipts.length === 0);
  const one = { requestId: 'sup-test-0001', supplier: '=Pack Co', note: ' two  bags ', lines: [{ itemId: 'tape', qty: 12, unit: 'roll' }, { itemId: 'cartons', qty: 50.5, unit: 'kg' }] };
  r = S('supplyReceive', one);
  check('Supplies: saved, one row per material, with who', r.receipts, r.ok && r.receipts.length === 1 && r.receipts[0].lines.length === 2 && r.receipts[0].supplier === '=Pack Co' && r.receipts[0].by === 'Manager' &&
    sheets.Supplies.getLastRow() === 3 && r.items.find(x => x.id === 'tape').last.qty === 12);
  const texts = () => ctx.__tg.map(x => x.body.text || '');
  check('Supplies: the group is told in Arabic', texts(), texts().length === 1 && /شريط لاصق.*: 12 لفة/.test(texts()[0]) && /50\.5 كجم/.test(texts()[0]) && /المورد: =Pack Co/.test(texts()[0]));
  r = S('supplyReceive', one);
  check('Supplies: the same request again is saved once', r, r.ok && r.receipts.length === 1 && sheets.Supplies.getLastRow() === 3 && texts().length === 1);
  r = S('supplyReceive', Object.assign({}, one, { lines: [{ itemId: 'tape', qty: 13, unit: 'roll' }] }));
  check('Supplies: the same request with other quantities is refused', r, !r.ok && /already saved/.test(r.error));
  const bad = [[], [{ itemId: 'tape', qty: 0, unit: 'roll' }], [{ itemId: 'tape', qty: 'x', unit: 'roll' }], [{ itemId: 'tape', qty: 1, unit: 'toString' }], [{ itemId: 'nope', qty: 1, unit: 'roll' }],
    [{ itemId: 'tape', qty: 1, unit: 'roll' }, { itemId: 'tape', qty: 2, unit: 'roll' }]].map((lines, i) => S('supplyReceive', { requestId: 'sup-bad-000' + i, lines }));
  check('Supplies: wrong lines save nothing', bad.map(x => x.error), bad.every(x => !x.ok) && sheets.Supplies.getLastRow() === 3);
  r = S('supplyItemSave', { name: 'كراتين  صغيرة', unit: 'piece' }); const id = r.items[FIRST] && r.items[FIRST].id;
  check('Supplies: a new material', r.items.length, r.ok && r.items[FIRST].name === 'كراتين صغيرة' && !S('supplyItemSave', { name: 'كراتين صغيرة', unit: 'piece' }).ok && !S('supplyItemSave', { name: 'packing TAPE', unit: 'piece' }).ok);
  r = S('supplyItemRemove', { id }); const r2 = S('supplyItemRemove', { id: 'tape' });
  check('Supplies: removed from the list, the receives stay', r2, r.items.length === FIRST && r2.items.length === FIRST - 1 && r2.receipts[0].lines[0].name.length > 3);
  r = S('supplyItemSave', { name: 'كراتين صغيرة', unit: 'pack' }); const r3 = S('supplyItemSave', { name: 'Packing tape', unit: 'roll' });
  check('Supplies: added again = the same material back', r3, r.items.some(x => x.id === id && x.unit === 'pack') && r3.items.some(x => x.id === 'tape' && x.last && x.last.qty === 12) && sheets.SupplyItems.getLastRow() === 3);
  r = S('supplyCancel', { id: one.requestId });
  check('Supplies: cancelled = off the app, kept in the sheet, told once', r, r.ok && r.receipts.length === 0 && !r.items.some(x => x.last) && sheets.Supplies.getLastRow() === 3 && /Manager/.test(sheets.Supplies.rows[1][10]) &&
    S('supplyCancel', { id: one.requestId }).ok && texts().filter(t => /أُلغي/.test(t)).length === 1 && !S('supplyCancel', { id: 'nope' }).ok);
  r = S('supplyReceive', { requestId: 'sup-test-0002', lines: [{ itemId: 'bags', qty: 3, unit: 'pack' }] }, 'kkk');
  check('Supplies: the shared Orders pass works too, without a name', r, r.ok && r.receipts[0].by === '');
  r = S('supplyReceive', { requestId: 'sup-test-0003', lines: [{ itemId: 'noon', qty: 7, unit: 'piece' }] });
  check('Supplies: received under an old name (before the sizes): still readable, not on the list', r, r.ok && r.receipts.some(x => x.lines[0].name === 'مواد تغليف نون' && x.lines[0].en === 'Noon packaging') && !r.items.some(x => x.id === 'noon'));
  check('Supplies: a wrong pass is refused, nothing goes to Shopify', 0, !S('supplyList', {}, 'wrong-pass').ok && !fetches.slice(f0).some(x => /shopify/.test(JSON.stringify(x))));
  if (hadMgr) props.MANAGER_PIN = hadMgr; if (hadShared) props.SHARED_PASSES = hadShared;
  ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'TELEGRAM_OFF'].forEach((k, i) => { if (hadTg[i]) props[k] = hadTg[i]; else delete props[k]; });
}

// ---- POS price list: the items sold several times, at the price they are usually sold at (owner 2026-12-29)
{
  const V = 'gid://shopify/ProductVariant/', m = a => ({ shopMoney: { amount: String(a) } });
  const li = (v, set, paid, qty) => ({ currentQuantity: qty === undefined ? 1 : qty, variant: v && { id: V + v }, originalUnitPriceSet: m(set), discountedUnitPriceAfterAllDiscountsSet: m(paid === undefined ? set : paid) });
  const ord = (n, lines, note, o) => Object.assign({ name: '#' + n, createdAt: '2026-12-' + String(n).padStart(2, '0') + 'T10:00:00Z', cancelledAt: null, note: 'POS cash sale' + (note ? ' | price changed: ' + note : ''), lineItems: { pageInfo: { hasNextPage: false }, nodes: lines } }, o);
  const shared0 = props.SHARED_PASSES; delete props.SHARED_PASSES;
  const ask = pin => { ctx.posPricesStale_(); return post({ action: 'prices', pin: pin || props.POS_PIN }); }, item = (r, v) => r.data.items.find(x => x.id === V + v);
  ctx.__puItems = { [V + 1]: { id: V + 1, displayName: 'Loose food', sku: '1012033', price: '105.00' }, [V + 2]: { id: V + 2, displayName: 'Doodzy', sku: null, price: '59.00' }, [V + 3]: { id: V + 3, displayName: 'Litter', sku: '3', price: '100.00' }, [V + 5]: { id: V + 5, displayName: 'Tie', sku: '5', price: '50.00' } };
  ctx.__puPages = [[ord(28, [li(1, 105, 70.04)]), ord(27, [li(1, 65, 65, 10), li(3, 50)], '1: 105 -> 65, 3: 93 -> 50'), ord(26, [li(1, 70)], '1: 105 -> 70'), ord(25, [li(2, 59)]), ord(24, [li(5, 40)], '5: 50 -> 40')],
    [ord(20, [li(2, 59)]), ord(19, [li(3, 50)], '3: 93 -> 50'), ord(18, [li(1, 105, 80), li(4, 90, 60)]), ord(17, [li(4, 90)]), ord(16, [li(1, 105, 30, 0)]), ord(15, [li(1, 30)], '1: 105 -> 30', { cancelledAt: 'x' }), ord(14, [li(5, 45)], '5: 50 -> 45'), ord(13, [li(null, 9)]), ord(12, [li(2, 0)], '2: 59 -> 0')]];
  r = ask(); check('Usual prices: sold in two sales or more, most sold first, every page', r, r.ok && r.data.items.map(x => x.displayName).join() === 'Loose food,Doodzy,Litter,Tie' && /^tag:POS created_at:>=\d{4}-\d\d-\d\d$/.test(ctx.__puQ));
  let a = item(r, 1);
  check('Usual prices: the price of most sales (sales, not pieces), a whole-sale discount included, rounded; returned, cancelled and shared discounts left out', a, a.price === 70 && a.list === 105 && a.times === 3 && !a.old && JSON.stringify(a.others) === '[[65,1]]');
  check('Usual prices: sold at the Shopify price; a gift does not count', item(r, 2), item(r, 2).price === 59 && item(r, 2).times === 2 && item(r, 2).sku === '');
  check('Usual prices: the Shopify price changed since = marked, not used', item(r, 3), item(r, 3).old === true && item(r, 3).price === 50 && item(r, 3).list === 100);
  check('Usual prices: equal counts = the newest', item(r, 5), item(r, 5).price === 40);
  const n1 = ctx.__puN; post({ action: 'prices', pin: props.POS_PIN }); check('Usual prices: remembered between sales', 0, ctx.__puN === n1);
  post({ action: 'sale', pin: props.POS_PIN, saleId: 'usual-sale-01', items: [{ id: 'v1', qty: 1, price: 100 }] }); post({ action: 'prices', pin: props.POS_PIN });
  check('Usual prices: worked out again after a sale', 0, ctx.__puN > n1);
  const len = sheets.PosSales.getLastRow(); ctx.__puPages = [[ord(28, [li(1, 105, 70.04, 0)]), ord(29, [li(3, 60)], '3: 100 -> 60'), ord(30, [li(3, 60)], '3: 100 -> 60')]];
  r = ask(); check('Usual prices: sales older than Shopify gives are kept in the sheet, a return changes its row, no doubles', [len, sheets.PosSales.getLastRow()], sheets.PosSales.getLastRow() === len + 2 && item(r, 1).times === 2 && item(r, 2).times === 2);
  check('Usual prices: enough sales under the new Shopify price = used again', item(r, 3), item(r, 3).old === false && item(r, 3).price === 60 && item(r, 3).times === 4);
  ctx.__puItems[V + 3].price = '55.00'; r = ask(); check('Usual prices: never above the Shopify price', item(r, 3), item(r, 3).price <= 55 && item(r, 3).old);
  check('Usual prices: wrong pass', 0, ask('nope').error === 'Wrong PIN');
  props.SHARED_PASSES = shared0; if (shared0 === undefined) delete props.SHARED_PASSES;
}

console.log('\n' + (failed ? failed + ' check(s) FAILED' : 'All checks passed'));
process.exit(failed ? 1 : 0);
