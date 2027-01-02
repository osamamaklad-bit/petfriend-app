# PetFriend app: notes for Claude

Installable web app (PWA) for the Pet Friend store, hosted on GitHub Pages from `main`.
The owner writes in Arabic (Egyptian); answer in the language they use. **All Arabic in the app and in Telegram
messages is Modern Standard Arabic (فصحى), never colloquial** (owner's rule): e.g. كلمة المرور not باسورد, الخادم not السيرفر.

## Layout

- `index.html`: main page with the tab bar. Each tab is its own page in an iframe:
  `pos/`, `tasks/` (staff tasks), `customers/` (customer service), `check` (= `orders/index.html?only=check`: Check mode only), `orders/` (Fulfill · Returns · Check),
  `receive` (= `orders/index.html?only=receive`: purchase orders),
  `picklist/`, `shipments/` (outgoing: Save + Search), `returns` (= `shipments/index.html?only=returns`: Save return +
  Search), `today/`.
  The main page passes messages between tabs: `pf-hide` (camera off), `pf-show` (refresh) and `pf-open-order`
  (from the Pick list, opens an order in Fulfill).
- Pages put `[hidden] { display: none !important; }` first in their CSS, so `hidden` beats classes that set display.
- Empty screens (owner, 2026-11-28): a list with nothing to show never stays blank. `pfEmpty(box, {icon, text, button,
  onClick, kind})` (settings.js) draws one card: no pass yet (🔑 + "Enter the pass" opening Settings: Orders, Purchase
  orders, Pick list, Tasks, Customer service, Shipments), loading, could not load (+ "Try again"), or really empty (what it
  means and what to do next, e.g. "No orders with this status" + "Show all orders"). Two-line texts: i18n.js translates
  each line on its own, so add each line to `EXACT`.
- `tracking/` (Shipment tracking; owner, 2026-12-28): customer service follows every shipment except Amazon and Noon until it
  is delivered. Home button, Tasks pass, `customers` permission; actions `reqShipments` (list) and `reqShipmentCheck` (one Bosta
  shipment now). Opening it never asks Bosta: statuses come from `syncBosta`, which keeps them in the `Info` column of
  `Tracking` (`followRead_`), so they are up to 3 hours old. Bosta codes → groups in `FOLLOW_CODES`, texts and failure reasons in
  the page. A charged shipment is asked again until it is delivered / returned / cancelled. Other carriers come from the
  `Shipments` sheet as "Handed over"; customer service records their status by hand (`reqShipmentMark`, sheet `ShipmentMarks`;
  the owner chose this for Aramex over its API, and for couriers over a WhatsApp link or Telegram buttons, 2026-12-28), with a link to Aramex's own tracking page.
  Short page (owner, 2026-12-28): one line of filters that moves sideways, the carrier as a list, rarely used parts of a card behind
  "More". A failed delivery's WhatsApp button opens a ready Arabic message (`failedText`: order number + Bosta's reason; a reason typed by
  hand is never sent to the customer). "☑ Select" (hand-recorded carriers only) records one status for up to 50 shipments
  (`reqShipmentMark` with `list`). Status words are in `tracking/status.js` (`pfShip`), shared with the order card.
- One order search on the home screen (owner, 2026-12-28; `today/order.js`, `pfOrderCard`): `reqOrderCard` answers with the Shopify order, its
  shipments (Shopify tracking numbers + photo notes), photos (counts; `reqOrderPhotos` takes a shipment number, never a file id) and requests.
  Tasks pass + `customers` permission. Its buttons open the page with that order (`pf-go` with view `find:#…`).
- `pfChoices(select)` (settings.js; owner, 2026-12-28): a few choices as buttons over a hidden `<select>`: the request kind and note topic in
  Customer service, the return reason in the POS.
- Dark mode follows the phone (`prefers-color-scheme`), on every page: colours are named in the page's `:root` with a dark value for
  each; never write a fixed colour (`#fff`) in a rule. The POS had none until 2026-12-30.
- `i18n.js`: English → Arabic dictionary (`EXACT`, `PATTERNS`). Screens are written in English and translated
  live. Data (product names, customers, codes, bins, dates) must carry `data-no-i18n` and `dir="ltr"`.
- `config.js`: the server URL (`PF_API_URL`), used by every tab. Don't copy the URL into pages. Every server reply
  carries `sv` (SERVER_VERSION); `PF_MIN_SERVER` is the oldest server the app works with: when the live server is older
  (or sends no `sv`), every tab shows a warning bar. **Raise `PF_MIN_SERVER` whenever the app needs a new server change.**
- `settings.js`: the Settings window (PIN / app key, and the English / Arabic choice), shared by every tab, and the
  branded `pfConfirm` / `pfAlert` windows. Never use the browser's `confirm()` / `alert()` / `prompt()`. The tab bar
  has no language button; Today is the HOME screen with no tab button: the app opens on it, Android Back returns to it
  (one history entry above home; Back from ANY page, the Dashboard too, goes to the big-buttons home, never closes the
  app: Android Chrome ignores a history step pushed without a real tap (swipes, taps inside a page frame), so `go` pushes
  only while `navigator.userActivation.isActive`, else `ensureStep` adds it at the next tap: pages send `pf-act` on
  pointerup, see settings.js; settings.js also sets `html{touch-action:pan-y pinch-zoom}` so a sideways swipe is not a
  browser scroll and counts as a real touch), and a tab's header logo, the desktop side-bar logo or tapping the open tab again go
  home. The main page's body is `position: fixed; inset: 0` with `overflow: hidden` and `history.scrollRestoration =
  'manual'` (owner, 2026-12-02: after a refresh on Android the tab bar hid below the screen until scrolled up). Tab bar: POS · Check · Orders · Purchase orders · Pick list · Shipments · Return shipments (7, a bit larger;
  Customers and Tasks moved to big home buttons at the owner's request; all fit from 320px). Swipe left / right on any page moves to the next / previous page (mirrored in Arabic): `settings.js` sends
  `pf-swipe` (quick, mostly sideways, not from text boxes / sideways-scrolling lists / the camera / open windows), the main
  page follows `ORDER` = home, then the tab bar's own order (read from `#tabs`: pos, check, orders, receive, picklist,
  shipments, returns), then customers, tasks, dashboard; a swipe goes to the neighbour on the bar's side (mirrored in Arabic), with a
  slide-in. Home buttons: the one pressed LAST stays red (`.last`, remembered in `pf_home_last`), the others plain. App name: PFOP (owner, 2026-12-14), the same in English and Arabic (store-facing texts such as the POS receipt still say Pet Friend / بتفريند). The logo (icons `pfop-*.png`, renamed so installed apps fetch the new icon; Shipments' inline logo) reads "PFOP" in the original lettering above the unchanged symbol. Page headers show only the section name (e.g. "الطلبات"); the app name ("PFOP") is only in the home header (owner's rule).
- One Settings window for every pass (owner, 2026-12-23): `pfSettings({title: 'Settings'})` shows the page's own pass first
  (`{key, pass: 'appKey'}`, a name of `PASSES` in settings.js), then the passes of the other sections (`pin` POS, `appKey`
  Orders, `pfs_pin` Shipments, `pf_tpin` Tasks), saved by settings.js. Pages already loaded hear of a change with
  `pfOnPass(name, fn)` (the `storage` event); a hidden page never opens its camera then. Save / Cancel stay in sight.
- ✕ on every window (owner, 2026-12-28): `addCloseX` (settings.js) adds it whenever a `<dialog>` is opened with `showModal()`,
  so never add one by hand. It fires the window's `cancel` event (like Esc): a window that must ask before closing, or stay open
  while busy, listens to `cancel` and calls `preventDefault()`. Put the window's content in a `<form>` right inside the `<dialog>`.
- Employee permissions (owner, 2026-12-23; `access.js`, loaded by the main page and every page before `settings.js`):
  Settings → "Employee permissions" (manager only). Once the manager has chosen an employee's permissions (`Perms` column of
  `TaskStaff`, names in `PERMS`: fulfill, market, returns, picklist, check, receive, edit, pos, shipments, retships, customers,
  dashboard), the employee's OWN pass (`pf_tpin`) also opens those sections and nothing else; own tasks are always open.
  Empty `Perms` = not chosen yet: as before (shared section passes; Tasks + Customer service with the own pass).
  - The SERVER checks every action: `sectionWho_` (shared pass / manager / employee) + `needPerm_`. **A new Orders action
    must be added to `ORDER_PERMS`** (a test checks it), a Shipments function passes its permission to `pin_(pin, need)`,
    a customer-service action starts with `req`. Hiding buttons (`pfCan`, `pfCanTab`) is only for clarity.
  - The shared passes keep full access until the manager turns them off there (`SHARED_PASSES` = `off`, can be turned on
    again). Then an old phone gets "The section passes are turned off" and is not counted as a wrong try. The manager's pass
    always opens everything and is reset in Script Properties (`MANAGER_PIN`), so the owner cannot be locked out. A pass of a person can
    never equal a section pass.
  - Pages send `pfPass('appKey' | 'pin' | 'pfs_pin')`, never the saved value: it is the own pass when that opens the
    sections. Who it is comes from `myAccess`, kept in `pf_me`, asked again after 10 min, when a pass is saved or when the
    server refuses. `pfOnPass` / `pfOnAccess` tell the pages.
- Search by typed names: `pfFind(typed, [texts])` / `pfNorm` (settings.js): أ إ آ ا, ة ه, ى ي, Arabic digits and capitals match.
- `labels.js`: barcode labels, always 50 mm wide x 25 mm tall (owner's paper), used by Purchase orders, Check and Today.
  Each label shows values only, no captions (no "SKU", "EXP", "V:", "P:"): the product / variant name on ONE line (when
  too long: its start + "... " + its end, the end being the variant part after " - ", e.g. "... 100 ml"), SKU and expiry
  date (`custom.expiry_date`, never the previous batch's), the item's **barcode** as Code 128 bars + number, and
  "variant bin | product bin". Every item must have a barcode, otherwise nothing is printed and the items without one are
  listed; bins are optional (owner, 2026-12-14: an item without a bin prints with the bin line left empty). Arabic text (names, bins) is drawn by the browser with the Cairo font shipped in `fonts/Cairo-Bold.ttf` (OFL)
  and put in the PDF as a ~400 dpi picture (jsPDF's own Arabic shaping breaks words and mixed text); Latin text stays real
  PDF text. Bars (owner, 2026-12-28; Xprinter XP-370B, 203 dpi = 8 dots per mm): `barLayout` makes every bar a whole number of
  printer dots, starting on a dot, in the PDF and in "Print here" (never stretch the barcode to a width: equal bars come out
  unequal); digits are packed in Code 128 set C, so an EAN-13 fits at 2 dots per module. The PDF asks for its real size
  (`PrintScaling: None`). A label printed upright is turned by SumatraPDF / the driver (paper read as taller than wide), not by the PDF. Purchase orders (owner, 2026-12-02): the window lists every variant (lines of the same variant added up)
  with a tick box (none ticked at first; "Select all" / "Clear") and an editable number that starts at the PO quantity;
  ONLY the ticked items are printed / saved, with the numbers typed (typing a number ticks the item). An item without a
  barcode cannot be ticked and says so (`pick` option of `pfLabels.open`; Check keeps the old all-or-nothing rule). "Save PDF to Drive" builds the PDF in the browser (jsPDF from `vendor/`,
  one 50x25 mm page per label) and `saveLabels` stores it in the Drive folder "PetFriend Labels" (`LABELS_FOLDER_ID`);
  "Print here" uses the browser. Tests decode the printed barcodes with html5-qrcode.
- Splash screen (owner, 2026-12-29: black bars around the icon): an installed app's splash draws the maskable icon in Android's rounded
  shape, and any gap is black. Every icon in the manifest must be in `SHELL` (sw.js): when Chrome refreshes the installed app and cannot
  get the maskable icon, it can reuse its own shrunk copy, which leaves the gap. The maskable icon is opaque to its edges and
  `background_color` is its blue (`#8ef5fc`). A changed icon gets a new file name; the old file stays for phones with the old manifest.
- `sw.js`: offline cache. **Bump `CACHE` on every release.** Fast open (owner, 2026-11-30): our files are served from the
  saved copy (`vendor/` and `fonts/` from the phone only, never re-checked: they never change within a release) at once and refreshed in the background; a release (new `CACHE`) saves the whole new version, takes over,
  and the main page shows "A new version of the app is ready. Tap to update." (`#pfNew`, index.html; the SW is checked
  again whenever the app comes back to the foreground). Without a `CACHE` bump phones only get changed files a open later.
- Barcode scanner gun (owner, 2026-12-02): it works without clicking the box first. `pfWedge` / `pfOnScan(fn)`
  (settings.js) catch fast keys (< 80 ms apart, 3+ characters, ended by Enter) typed while NO text box has the focus and
  no window is open, and hand the code to the page (Orders / Check / Purchase orders: the order box; POS: search;
  Shipments: the tracking number (Save), the reference (Other carrier), Search or Log). The main page catches the same
  when its tab bar has the focus and forwards `{type: 'pf-scan', code}` to the open page; on a computer it also gives
  the focus to the page it shows. Typing in a box works as before.
- Camera by default on phones (owner, 2026-12-02; `pfMobile()` = touch screen without hover): POS, Check (also Check
  mode in Orders), Shipments (Save) and Return shipments (once Received / Rejected is chosen) open the scanner camera by
  themselves when shown (load, `pf-show`, pass just entered), never while photos of a shipment are being taken or in
  Other carrier. Fulfill, Returns and Purchase orders do not. `pf-hide` still turns it off.
- Camera choice (owner, 2026-12-22): every Settings window has "Open the barcode camera automatically" On / Off
  (`pf_cam_auto` on the device, all tabs, applies at once, default On). Pages ask `pfAutoCam()` (= `pfMobile()` and not
  Off) before opening the camera by themselves; its button always works.
- Long lists fold (owner, 2026-12-22): `pfFold(list, name)` (settings.js) puts a button above and below a list of more than
  8 rows: "Fold the list (n)" keeps its first 3 rows, "Show the whole list (n)" opens it. Lists start open; the choice is
  remembered per list on the device, except the items of an open order / pick list (no name; `pfUnfold` when another
  one opens). `pfReveal` opens a folded list to show a hidden row; printing always shows every row. Used for: open orders, purchase
  orders, order items, Check results, pick lists and their products, tasks (open, done, recurring, employees), customer
  service, the shipment logs, Dashboard (errors, bulky, expiry).
- No instructions message in Returns (Orders tab: no idle line in the banner) nor at the top of Return shipments (owner,
  2026-12-22). Results, errors and step messages still show.
- Results come into view (owner, 2026-12-02): after a scan or an action the result is never left below the screen.
  `pfReveal(el, kind, block)` (settings.js) flashes the element (ok / warn / bad) and scrolls it into view; `pfToast(text,
  kind)` shows a floating ✓ / ✗ message when the page's own message line is off screen (`pfInView`). Used for the Check
  card, scanned items, Fulfill / Returns / tracking / receive results (the received card), shipment saves, POS cart lines
  and sales, and the other tabs' messages. Status lines of a refresh pass `quiet` (no toast).
- Speed (owner, 2026-11-30): the camera library (`vendor/html5-qrcode`) is NOT in the pages' `<script>` tags: `await
  pfScanner()` (settings.js) loads it on the first camera use (Orders, POS, Shipments). Lists (open orders, purchase
  orders, pick lists, tasks, customer service) show the last copy saved on the phone at once (`pfCache`, settings.js,
  per pass fingerprint), with "Updating..." / "Saved copy (time)" when the server can't be reached; actions always wait
  for the server.
- `apps-script/Code.gs`: the ONE Google Apps Script server for every tab. Bump `SERVER_VERSION` on every change.
- `tests/server-test.js`: runs `Code.gs` in Node with fake Google, Shopify and Bosta services:
  `node tests/server-test.js apps-script/Code.gs`. Add a check for every server change.

## Deploying

- App: push to `main`, and GitHub Pages publishes it. Bump `CACHE` in `sw.js` and `PF_APP_VERSION` (`YYYY-MM-DD.N`) in `config.js`.
  The version is shown only at the bottom of every Settings window ("Version: app … · server …", the server's `sv` from the
  last reply), never in page headers (owner, 2026-11-28).
- Server: pushing a change to `apps-script/**` runs `.github/workflows/deploy-apps-script.yml`. It runs the tests,
  pushes `Code.gs` with clasp to the live project (Script ID and Deployment ID are repo variables, the login is the
  `CLASPRC_JSON` secret), publishes a new version on the same web-app URL, and checks the URL reports the new
  `SERVER_VERSION`. Never paste secrets into code: the repository is public.
- Edits made in the Apps Script editor are overwritten by the next deploy unless saved to GitHub first:
  `sync` / `tools\pull-apps-script.cmd` (Windows: clasp pull, copy to apps-script/Code.gs, run the tests, commit, push).

## Rules agreed with the owner

- Logins: each tab has its own pass, entered in Settings and named after its section: "POS pass" (`POS_PIN`),
  "Orders pass" (`APP_KEY`: Orders, Check, Purchase orders, Pick list, Today), "Shipments pass" (`APP_PIN`: Shipments,
  Return shipments). Every tab header has a language button (English / العربية) next to Settings (added by settings.js).
- Scanning (Fulfill, Returns, Receive): an item's + / − buttons stay locked until **that item's own code** is
  scanned (camera or USB/Bluetooth scanner). A code matches the item's barcode **or SKU** (store labels carry
  the SKU). Matching is exact (ignoring spaces, dashes, case and leading zeros); real GTINs (valid check digit) also
  match across EAN-13 / UPC-A / UPC-E / ITF-14 / GS1 (01). Different codes must never match.
  A variant can have several barcodes (Shopify 2026 `barcodes`): every one of them matches. `getOrder`, `getReturnable`
  and `getPO` add them with `addBarcodes_` (a separate light query, so the big queries stay under the cost limit; if it
  fails, the first barcode still works).
  Custom items (owner, 2026-12-13): a Fulfill line with no variant (added by hand in Shopify, nothing to scan) is
  unlocked from the start (`customItem`, orders/index.html) and counted with + / − ("Custom item (no barcode)").
- Receive (supplier purchase orders, Admin API 2026-10):
  - POs are listed newest first. No visible remove button: a long press on a PO selects it and shows Remove /
    Cancel. "Remove" only hides a PO in the app (`setPOHidden`, sheet `HiddenPOs`): Shopify's API
    cannot delete or cancel a purchase order. "Show removed purchase orders" brings it back.
  - A receive that stops half way (2026-12-24): what was recorded is still logged, counted in the bonus and told to the group
    (`receiveFinish_`); the same `requestId` sent again counts only the rest, and a finished one gives its saved answer.
  - Over-receiving is allowed: the extra is added with `inventoryAdjustQuantities`, reason `received`.
  - New barcode on arrival (owner, 2026-12-02): "＋ Barcode" on each item of an open PO (`addPOBarcode`: `po`,
    `variantId`, `code`) ADDS the code to the variant's barcodes (`productVariantsBulkUpdate` with the whole `barcodes`
    list, old ones kept with their type, max 20), then the item is received by scanning it (+ / − stay locked until
    then). The new code is SCANNED, never typed (owner, 2026-12-14; `armBarcode`, shared with Check): a code just scanned
    (camera / scanner gun, not typed) that is on no item is offered with a confirm; otherwise "＋ Barcode" shows a "Scan the
    new barcode" bar (`#bcArm`, Cancel), opens the camera on a phone, and the next scan (after a confirm showing it) is the
    new barcode; text typed in the box meanwhile is refused (a gun typing into the box is told apart by its speed,
    `boxGun`: every key < 80 ms apart). Refused (`uerr_`): an item not still open on that PO
    (`getPO_` again), a code (4-48 letters / digits / `-` `.`) already used as barcode OR SKU by any variant in the
    store (Shopify search in the zero-padded forms + the PO's own barcode lists, compared like the scanner), this item
    included. Logged in `Edits` ("Barcode (added)") and Activity (`add barcode`).
  - After each receive (owner, 2026-12-02): a green card "Received from PO-…" with the items received (accepted +
    extra, not rejected / cancelled), the number of products and their total weight (`receivedSummary_`: weights read
    fresh from `inventoryItem.measurement.weight`, converted to kg; `noWeight` = units without a weight; `weightKg`
    null if Shopify fails, never failing the receive). `getPO` items also carry `weightKg` per unit.
    Running total + Telegram (owner, 2026-12-16): the reply carries `total` (`poReceivedTotal_`: receives, pieces, kg of
    every "receive" line of that PO in Activity, so 60 days; `partial` when a receive had no weights); the card adds
    "Pieces received so far" / "Weight received so far" when the PO was received more than once. Each receive is sent to
    the group (`receiveNotify_`, kind `receive`: PO, supplier, pieces, products, weight, pieces without weight,
    rejected / cancelled, running total); a failed send never fails the receive.
  - Unloading bonus (owner, 2026-12-16; the تعتيق worker): worked out AT ONCE on every receive (not monthly):
    `perKg` EGP per kg of every piece taken into stock (accepted + extra; cans, pouches, small packs included) +
    `perPack` EGP per BIG package (one unit >= `minPackKg`, 2 kg, and not a can / pouch: a word of `words` in the
    product title / type / tags; tags `bonus-no-count` / `bonus-count` override). Defaults 0.10 / 1 / 2 kg, set by the
    manager in the Tasks tab (Script Property `BONUS_CONFIG`, `bonusConfig`). `receivedSummary_` reads weights + product
    data and returns `bonus` (`bonusCalc_`); `receivePO` replies `bonus` {amount, kg, packs, small, noWeight, month}, saves
    one `UnloadBonus` row per requestId (`bonusRecord_`, kept), and the Telegram receive message adds the bonus and the
    month total. Rejected / cancelled never count; pieces without a weight count for nothing (listed). Tasks tab
    "Bonus" (`bonusInit`: the manager + the chosen worker only): this month, its receives, previous months, and
    "Previous purchase orders" (`bonusHistory`, from / to ≤ 93 days): the same sum from the accepted quantities Shopify
    keeps on each received shipment (dated `dateReceived`), with today's weights and rates; extras are not included.
  - Rejected and Cancelled counts per item; Rejected needs the item scanned.
  - Draft shipments are marked in transit, then received.
  - Every inventory mutation sends an `@idempotent` key.
- Supplies (owner, 2026-12-28; `orders/supplies.js`, "🧰 Receive supplies" above the purchase orders, permission `receive`): packing
  materials (Bosta / Amazon / Noon packaging, bags, flyers, tape, cartons, bubble wrap), not products. Nothing goes to Shopify, its
  stock or the unloading bonus. Server `supply*` actions: sheet `Supplies` (one row per material, `ReceiptId` = the app's
  `requestId`, saved once) and `SupplyItems` (materials added / removed in the app; the first list is `SUPPLY_FIRST`). Quantity +
  unit (`SUPPLY_UNITS`), supplier and note optional. A material is taken off the list only after "Edit the list". "Cancel this receive" keeps the rows, marked `Cancelled`. Save and cancel are
  told to the group (kind `receive`). What is used up is not recorded, so never show a stock balance.
  Types (owner, 2026-12-30): Bosta = small / L / XL / XXL flyer, small / large box (the owner's own list; Bosta publishes sizes in cm for
  Saudi Arabia only, so none are shown); Amazon = 3 bags + stickers (from its Egyptian seller forum), Noon = the series of its packing
  guide (no Egypt sizes published). `group` puts them under headings that open and close. The old general `bosta` / `amazon` / `noon`
  stay in `SUPPLY_FIRST` as `hidden`, so receives saved under them can still be read: never delete an id.
  `ORDER_ACTIONS` functions get `who` as their second argument.
- Receive cards (owner, 2026-12-23): Rejected, Cancelled, "Edit bin / expiry" and "＋ Barcode" are behind a "More" button on
  each item (`it.more`); counts above 0 stay in sight as tags ("1 rejected") when it is closed.
- Fulfill order of the page (owner, 2026-12-23): products first, the two OPTIONAL steps after them (`#stepsEnd`); a finished
  product goes to the end of the list (cards carry `data-idx`; find one with `rowOf(it)`, never by its place in the list) and
  the page does not scroll to it. "Save tracking" (required steps) keeps the steps at the top (`#stepsTop`).
- Open orders search (owner, 2026-12-23): `#findOrder` (Orders tab only) filters by customer name, city (English / Arabic
  names of the main cities match each other, `CITIES`), number or marketplace number; it is emptied when an order opens. The order box stays numeric.
- Marketplace orders (owner, 2026-12-23): typed into Shopify by hand for the customers "Noon FBP" and "Amazon FBM" (Partner SKU on
  Noon = our SKU). The open orders list has "Noon (n)" / "Amazon (n)" filters (shown only when there are any) and tags
  (`marketKind`); they are checked by barcode in Fulfill like any order, and are never flagged as possible duplicates
  (`custKeys_`, `marketName_`: one name, many real customers).
  - Their marketplace number is linked to the Shopify order, so the items follow from it: `setMarketNumber` (sheet
    `MarketOrders`, no Shopify permission) from "＋ Noon / Amazon number" on the open order, or by scanning the number while
    the order is open; a number written in the Shopify order's note or PO number counts too (`marketNotes_`). Typing or
    scanning it (order box, search box + Enter, camera) opens the order (`orderFor`, `findMarketOrder`: the sheet first,
    then the 250 newest orders' notes). Digits alone (8+) match too. An order can hold several numbers; a number is on one
    order only (moving it asks). Forms: Noon `NEGIA0030805541`, Amazon `405-1234567-1234567` (17 digits without dashes
    only when typed: scanned, they can be a waybill). The Noon AWB is not scanned (owner declined it).
- Shopify orders from Noon / Amazon (owner, 2026-12-23; `orders/market.js`, "＋ Noon / Amazon orders" above the
  open orders; own permission `market`): from the order E-MAILS only → review → create. No file upload and no pasting of
  e-mails or rows (owner, 2026-12-28: removed, with the "Usual Amazon amounts" box); don't bring them back.
  - Amazon's custom shipping ("Amazon Shipping", the e-mail's amount) and custom item ("COD fee") are added only when the
    e-mail shows them, or by hand in the review. **The COD fee is always 12** (`COD_FEE`, owner 2026-12-28): the amount read
    from an e-mail only says there is a fee (an e-mail once gave 425, probably the amount to collect counted as a fee).
  - `marketPreview` (SKUs matched exactly, numbers already in Shopify) changes nothing; `marketCreate` makes ONE order through the
    POS app (`posGql_`, `write_draft_orders`): marketplace price (`priceOverride`), number in the note and PO number, customer
    and address of the last order of that marketplace, tag `confirmed` + payment pending (so it goes on the pick list),
    then the link in `MarketOrders`. Never twice: lock, the number looked for first (Shopify not answering = nothing made),
    `MARKET_DRAFTS` finds an order whose answer was lost; a cancelled order can be made again. A Shopify total different
    from the reviewed one (taxes) is refused.
  - Orders from E-MAILS (owner, 2026-12-24): the window's "From e-mails" part. Nothing is made without a
    person tapping Create.
    - `mail-reader/` is a SEPARATE Apps Script project (gmail.readonly), copied by hand (README, "Orders from e-mails"), never
      deployed by the workflow. **Never add a mail permission to `apps-script/`**: it would stop the live app until authorized.
      Every 15 min it POSTs `mailOrders` (own key `MARKET_MAIL_KEY`): number, date, SKU,
      name, quantity and amounts only, never buyers' data. The key is pasted in Settings > "Order e-mail reader" (manager only;
      `mailKeySave`): the live script ("PFOP") is standalone, so a spreadsheet menu can never show; the old menu was removed 2026-12-24, never send the owner to one. Real senders only, by the address, not the display name.
    - `pfMailOrders` (reads one e-mail's text) is in `mail-reader/Code.gs`: after changing it, tell the owner to copy the reader
      again. Tests use made-up order numbers only.
    - Noon's e-mail has no price or quantity: 1 piece per row and the last price sold on Noon, both to be reviewed. Amazon's
      sample had no COD line: the review says so. Amounts that do not add up to "Your earnings" are flagged, not guessed.
    - SKUs: the product chosen in the review ("Choose the product", `setMarketSku`, sheet `MarketSkus`) wins, then the exact SKU,
      then the SKU without FBN- / FBP- / PF- (`guessed`). Amazon's SKUs are its own: chosen once each, then remembered.
      KittyCalm's (eyada00125457675 = our 4311011) is built in (`MARKET_SKU_ALIAS`, owner 2026-12-24).
    - Waiting e-mail orders: sheet `MarketMail` (shown 14 days, kept 60; "Take off the list" = `marketMailHide`). An order that
      looks like one typed by hand without its number shows "Maybe already made by hand: #…" and is not ticked.
  - Noon prices (owner, 2026-12-24; `orders/noon-prices.js`, "🏷 Noon prices" in the same window, permission `market`): Noon's price
    file (`noon_catalog_pricing_priceupdate.csv`) is uploaded there (`setNoonPrices`, sheet `NoonPrices`, the last file replaces all). `marketPreview` returns `prices`: Noon orders get the price of the order's day
    (`current_sale_price` on the days of the sale, else `current_price`), before the last order's price.
    - Changing prices: new price / sale / dates are typed and downloaded as the SAME file with only the changed products
      (`price`, `sale_price`, `sale_start`, `sale_end`; dates written like Noon's own `current_*` columns). Nothing changes on Noon until
      the owner uploads it in Seller Lab, then "Noon accepted it" makes them the app's prices. No Noon API (owner dropped it).
    - Noon's help says dates are YYYY-DD-MM, its file uses YYYY-MM-DD: not tried yet. It does not say what an empty sale price
      does, so a running sale is stopped by its last day, never by emptying it. Over 30% change = a warning.
  - Fee lines ("COD fee", `feeName_`) are not packed: Fulfill shows "A fee: nothing to pack" and sends them with the products.
- Bin locations (`custom.bin_location` on the variant and on the product) can be edited **only in Receive and Check**
  (Purchase orders tab and Check: "Edit bin / expiry"; the server only accepts bins with `where: 'receive'` or `'check'`,
  owner 2026-12-04). The product expiry date (`custom.expiry_date`) can be edited in Receive and Check. The expiry date
  of the previous batch (`custom.expiry_date_of_previous_batch`, product metafield, `EXPIRY_PREV_METAFIELD`) is shown
  but LOCKED (owner, 2026-12-04: `editable: false`, not in the edit windows, the server ignores it; edit it in Shopify). When the previous batch date is set (and differs
  from the current one), Fulfill and the Pick list show "Old batch first" (red "do not send it" when it has expired);
  clear the field (in Shopify) once the old batch is gone. Every edit is logged in the `Edits` sheet (time, where,
  product, SKU, field, old value, new value; kept 60 days). Bins are shown in Fulfill, Receive and the Pick list, and
  Fulfill and the Pick list sort by bin. Pick list cards (owner, 2026-12-23): the bin comes first and biggest ("Bin:", the
  variant's, else the product's; a different second one is "Other bin:").
- Tap targets (owner, 2026-12-23): + / − buttons and the Pick list's order buttons are at least 40px high. "Clear" is
  إفراغ in Arabic, never مسح (which means scanning here).
- Pick list: **no email**.
  - It is published in the app only, saved in the `PickLists` sheet.
  - Automatic: 10:00–14:00, not on Fridays. The 10:00 list collects everything waiting, then a new list whenever
    new orders qualify. A manual "Create pick list now" button also exists.
  - Quantities are `currentQuantity` (what is on the order now); `quantity` still counts pieces removed or refunded. Orders of
    more than 40 lines are read to the end (`pickMoreLines_`).
  - Eligible order: open, not cancelled, unfulfilled, and either paid, or tagged `confirmed` without `not confirmed yet`.
- POS: every sale carries a `saleId`, so a retried sale never creates a second order: the draft is remembered before
  it is completed (`POS_DRAFTS`, last 20) and a retry goes on with it. Once Shopify made the order the sale never fails: when closing
  it fails twice the reply has `open: true`, the POS says to fulfill it from Orders, and one Errors line is written. The POS logs in with its own app
  (`SHOP`, `CLIENT_ID`, `CLIENT_SECRET`; SHOP in any form); if Shopify refuses that login it uses the Orders app login for
  the same store (one Errors line, retried after an hour). Shopify web pages give a clear error, never "Unexpected token". POS search (`posSearch_`) looks numbers up in every stored form
  (`codeForms_`, like Check: with / without leading zeros, UPC-A 12 ↔ EAN-13; owner, 2026-12-14: label 0787269030978 found in
  Check, not in POS).
- POS (owner, 2026-12-23): "Clear" asks before emptying a cart with products; +100 / +200 / +500 add to the cash received, ✕
  empties that box.
- Usual prices in the POS (owner, 2026-12-29; `posPrices_`, POS action `prices`): items sold in 2+ POS sales (`USUAL_MIN`), with the price
  they are usually sold at THERE: the one of most of the last 10 sales (equal = the newest), worked out from the sales, never typed; Shopify
  prices are not touched. Scanning such an item puts its usual price in the cart ("Usual price" tag, the cashier can change it);
  "Usual prices in the POS" shows the list. A discount on the whole sale counts only when the sale has one product. When an item's Shopify
  price changes, its usual price is not used (`old`) until 2 sales were made under the new one. Shopify gives only 60 days of orders, so the
  sales read are kept in the sheet `PosSales`. The POS sells normally when the list cannot be read.
- Returns in the POS (owner, 2026-12-28): "Sale / Return" switch at the top of the POS (the cart is kept). In Return, scanning an item
  (`returnFind`, barcode or SKU, exact) lists the orders of the last 14 days (`POS_RETURN_DAYS`) it can still be returned from, POS
  sales (tagged) AND every other shipped order, newest first; the cashier picks one (a single one is picked at once), the pieces
  (scan again = one more) and the reason. `returnMake` → `processReturn_`: restocked, once per `requestId`, Activity `return` with
  `from: 'POS'`. No refund is recorded (as in Returns): the price paid after discounts is shown, with a warning when the order is
  not paid or already refunded. "Damaged piece" opens the same order in Returns (`pf-open-order` with `mode: 'return'`). Uses the Orders app login. An employee's own pass needs `pos` AND `returns`. Damaged pieces: Orders tab.
  Shopify refuses a query costing over 1000: `returnableFulfillments` is asked for 5 orders at a time (`RETURNABLE_BATCH`).
- Check (Orders tab): `lookupProduct` finds variants by barcode or SKU (numeric codes also with 12/13/14-digit
  zero padding, and with / without 1-2 leading zeros: the store's SKUs are 6-8 digit numbers, some stored as "0911062"),
  then SKUs that START with the text (4+ characters, `sku:<text>*`, `by: 'sku'`; owner, 2026-12-05), then by name; read-only except the bin locations and the expiry date. "＋ Barcode" on a Check card (owner,
  2026-12-05; `addBarcode`: `variantId`, `code`, `title`, `sku`) adds a barcode to that variant with the same rules as
  Purchase orders (scanned only, never typed: `armBarcode`; `addVariantBarcode_`, shared with `addPOBarcode_`: no code used by any variant in the store, max 20,
  Edits "Barcode (added)" with where Check, Activity `add barcode`). Shopify 2026 variants can have several
  barcodes (`barcodes`); `barcode` is deprecated but still returns the first one.
- Expiry report (Today): active products with `custom.expiry_date` past or within 90 days, cached 1 hour.
- Weekly expiry alert (Telegram group, kind `expiry`): `expiryWeeklyAlert`, every Saturday ~10:00 (daily trigger that sends
  only on Saturday, once a day: `EXPIRY_ALERT_LAST`; installed by itself from the hourly `syncBosta` via
  `ensureExpiryTrigger_`). Lists products IN STOCK that have expired or expire within `EXPIRY_ALERT_DAYS` (default 30),
  each with date, days, stock and bin, + a count of the rest within 90 days; split into several messages under
  Telegram's limit. `sendExpiryAlertNow` (editor) sends it at once.
- Bosta bulky check (`syncBosta`, hourly trigger from `installTrigger`): new shipments come into `Tracking` from
  shipment photos, the Bosta wallet feed (`BOSTA_FEES_URL`, up to `BOSTA_FEES_PAGES` pages, default 5) and Bosta
  numbers on Shopify fulfillments (last 7 days). Checked newest first; sizes matching `FLAG_REGEX` (default
  `bulky`) go to `Bulky`. Each run saves `BOSTA_LAST_SYNC` (shown in Today); failures give one Errors line per run.
  Bulky shipments of the last 14 days: Today section (`bulkyList`, read-only, + job status) and "Check with Bosta now" /
  `bulkyLast14Days` in the editor (`bulkyCheck` → `bulkyBackfill_` starts a BACKGROUND job `bulkyJob` (one-off triggers;
  a web request is stopped after 6 min): imports from Bosta's own list (`importFromBostaList_`, deliveries/search,
  newest first, `BOSTA_SEARCH_URL` to change it; the endpoint is not in Bosta's public docs, so a failure is reported,
  not guessed), the wallet feed (more pages) and Shopify fulfillments (paged), then checks in rounds of 4.5 min that go
  on where the last stopped (`from`), up to 8 rounds; state in `BULKY_JOB`; the result with what each source brought
  goes to the group). The long Bosta runs use their own cache flag `bosta_busy` (`bostaBusy_`), never the script lock for
  minutes (that blocked adding an employee: "Lock timeout"); the hourly run skips while the job runs. Found 2026-11-25: Tracking only got photographed shipments after 11/11 (wallet feed added nothing). Dated by Bosta's
  shipment date (`ShipmentDate`, column 15 of `Bulky`), else the day it was found.
  Key refused (2026-11-29): a 401 / 403 on a shipment lookup (`bosta_`) saves `BOSTA_KEY_BAD` ({since, last, code, told}),
  tells the group once a day (kind `errors`), stops the check at once (`st.keyBad`, no per-shipment failures, a fee-feed
  401 is not logged as a second problem) and the Dashboard shows a red bar + the Bosta tile says so (`bostaStatus_().keyBad`).
  The first accepted lookup clears it and tells the group.
- Possible duplicate orders (owner, 2026-12-16; `dupOrders_`): when the same customer orders more than once on the same
  day (Cairo time), EVERY one of those orders shows a red note "Possible duplicate order: the same customer also ordered
  #… on the same day" in the open-orders list (`listOrders` → `dup`) and in Fulfill (`getOrder` → `order.dup`, `#dupNote`,
  refreshed by `syncOrder`). Same customer = same Shopify customer id, phone (last 10 digits) or e-mail, also through a
  third order; cancelled orders do not count. One light separate query (`OrdersSameDay`, 250 newest, ≤14 days back); a
  failure never stops the list or Fulfill. Shown in the app only, nothing is written to Shopify.
- Fulfill: the waybill scan and the photo are OPTIONAL (owner, 2026-11-28): Fulfill works with neither; a scanned waybill
  is still checked and saved, a photo (only after a waybill) still saved. Panel shows "Optional: ..." (`optSteps()`).
- Fulfilled = paid (owner, 2027-01-02; `markPaid_`, `payOrder_`): once Fulfill has fulfilled the WHOLE order, the server records the
  payment, cash on delivery too, before the courier collects. Only `PENDING` / `PARTIALLY_PAID`; a failure never fails Fulfill (one
  Errors line). The gateway must be "manual", never "Cash on Delivery (COD)" (owner): `orderCreateManualPayment` (name `manual`, then
  Shopify's default), because `orderMarkAsPaid` keeps the order's own gateway; that one is only the last resort. Orders fulfilled
  straight in Shopify: `markPaidSweep_`, once a day in the 21:00 run of `syncBosta` (last 3 days; owner: save requests, so not hourly). The store's own hourly Shopify Flow marks orders with
  the COD name, so it must be off.
- Returns (Orders tab) are NOT tied to return shipments (owner, 2026-12-05): no shipment barcode, no shipment photo;
  `processReturn` ignores `shipment` / `carrier` / `photo` and saves nothing in `Shipments` (return shipments are saved
  in the Return shipments tab). The step panel shows in Returns only for the optional damaged-pieces photos.
- "Save tracking" (order already fulfilled) REQUIRES two steps (owner's rule), shown as a 2-step panel
  (`#trackLine.steps`): 1. scan the shipment barcode (Bosta waybill;
  another carrier's label → "Other carrier" asks the carrier name and keeps the code as typed), 2. take its photo
  (`#photoIn`, camera, shrunk to 1600 px JPEG). The action button stays disabled until both are done, and the server
  refuses without them (`needShipmentPhoto_`, "Step 1/2" messages, not logged). After Shopify accepts, `saveOrderPhoto_`
  saves the photo like a Shipments photo (Drive + `Shipments` sheet, note "Order #…"; carrier `Bosta` / `<carrier>` /
  `… return`; a Bosta fulfill photo also counts in `Tracking`). A photo that fails to save never fails the action.
- Today (home) shows the order search, then big buttons in three groups (owner, 2026-12-28), all in sight on a phone: Packing and
  shipping (Orders, Pick list, Shipments), Store and stock (POS, Purchase orders, Return shipments), Customers and team (Customer
  service, Shipment tracking, Tasks), and a full-width Dashboard, called "أرقام اليوم" in Arabic (`pf-go` message to the main page). The Dashboard is the same page with `?view=dashboard`
  (tab `dashboard`, no tab-bar button, Back returns home): today's tiles, errors, bulky shipments, expiry dates. Home
  makes no server calls until someone searches.
- Dashboard tiles are buttons with a small arrow (owner, 2026-12-23): `pf-go` with an optional `view` (`fulfill` / `return` for
  Orders, `log` for Shipments), which the main page passes on as `pf-view` (before `pf-show`, and as `#log` when the page is
  first opened, so the Shipments camera never starts and is then stopped half way, which leaves it stuck); Errors, Bulky and Expiring scroll to their section.
- Fulfill + Bosta waybill: a scanned code that is not an item and looks like a waybill (9-10 digits, or longer and not a
  GTIN) is checked with `checkWaybill` (exists in Bosta, and its businessReference order matches). It is sent with
  `fulfill` (checked again on the server) as trackingInfo company `Bosta` (+ `BOSTA_TRACK_URL` if set) and added
  to `Tracking` for the bulky check. An order already fulfilled opens in Fulfill (`getOrder` with `allowDone`) to add a
  Bosta number to its newest live shipment (`addOrderTracking`, `fulfillmentTrackingInfoUpdate`; existing numbers kept).
- Pick list finished mark: `setPickListDone` (sheet `PickListsDone`); finished lists are hidden in the app.
  Several at once (owner, 2026-11-29): "☑ Select" (shown with 2+ open lists) or a long press on a list starts choosing;
  tap to tick, "Select all", "Finish selected (n)" sends `setPickListDone` with `ids` (one request, one lock, duplicates and
  unknown ids skipped, reply `{ids, count}`); finished lists cannot be ticked.
  Automatic finish (owner, 2026-11-29; `plAutoFinish_`, every hour from `syncBosta`): an unfinished list of the last 7 days
  whose orders are ALL `FULFILLED` or cancelled in Shopify is finished (Activity `done` with `{auto: true}`), one group
  message (kind `picklist`). Left alone: a list opened again by hand (`PL_REOPENED`, 8 days), a list with no orders, an
  order Shopify did not answer for; a Shopify failure finishes nothing (one Errors line).
- "Create pick list now" made nothing (owner, 2026-11-30: "2 open orders, no new list"): the reply carries `waiting`
  (`pickWaiting_`, manual only): each open unfulfilled order with why it is not on a new list: `finished` (only on finished
  lists), `open` (on an open list), `held` (open cancel / change request), `unconfirmed` (not paid and no `confirmed` tag,
  or `not confirmed yet`). The Pick list screen shows them grouped (`#waitBox`); "Pick them again (n)" sends
  `createPickList` with `again` (`newPickOrders_(true)`: orders only on FINISHED lists count as new; held ones still out).
  The automatic run never picks finished-list orders again.
- Cancel / change requests and the pick list (owner, 2026-11-29; `plRevise_`, `plHeld_`): an order with an OPEN `cancel` /
  `edit` request is held: left out of every new pick list. Saving such a request (order not fulfilled / cancelled) makes the
  UNFINISHED pick lists of the last 7 days that have this order again without it (kind `revised`: their orders that still
  qualify, searched by `id:`, minus held ones); the old lists are marked finished; the new list's data is an object
  `{items, replaces, removed, note, held}` (older lists: a plain items array, `plData_` reads both). The app shows an
  "Updated" tag, a red note with the held order's items to put back (with bins), and copies the ticks of the replaced
  lists. Only the held order's own list(s) finished: no new list, the group is told to put the items back. The held order
  is taken off the old lists' OrderIds, so once the request is closed (change done or refused) it goes on the next list
  (the group is told); a cancelled order no longer qualifies. A failure never fails the request (Errors line).
- Updating a pick list after an order changed (owner, 2026-11-30; `plUpdateOrder_`, `plRefresh_`, `plRebuild_`): marking a
  change (`edit`) request "Carried out" in Customer service asks "Update the pick list with the changed order now?"
  (`reqStatus` with `updatePick`): the newest unfinished list (7 days) that has the order, or that it was taken off for
  this request (`held.order`), is made again from Shopify with the order as it is now; on no open list a new pick list is
  made (`createPickList_('manual')`). The Pick list screen has "↻ Update from Shopify" (`refreshPickList`, Orders pass, open
  lists only) for orders edited straight in Shopify. The new list (kind `revised`, `held.kind` `update` / `refresh`)
  replaces the old one (finished) and stores `added` (pick on top), `removed` (put back) and `carry` (keys whose ticks are
  copied: their quantity did not grow); the group gets both lists with bins. Nothing changed = no new list.
- An order changed while open in Fulfill (owner, 2026-11-30; `syncOrder`, orders/index.html): "↻ Update from Shopify"
  on the open order, a quiet check when the page is shown again (`pf-show`, app back to the foreground), and a check just
  before Fulfill when the order was opened more than 2 min ago (`ORDER_STALE_MS`). The order is read again (`getOrder`)
  and the scans of items still there are kept (by variant, never above the new quantity), with fresh line ids; a change
  stops Fulfill and shows "+n × item / −n × item"; an order fulfilled meanwhile is closed with a message.
- Bosta tracking numbers (owner, 2026-11-29): the tracking number is the LAST 10 digits of the label's barcode, but
  sometimes only the LAST 9. `bostaTn_` (server) tries the last 10, then the last 9: a number already in `Tracking` wins,
  else the one Bosta knows (only if Bosta refuses the 10 is the 9 tried); neither known = "not found in Bosta". Used by
  `saveShipment`, `saveReturn`, `checkWaybill_` (Fulfill / Save tracking) and `processReturn`; replies carry `tn` (the
  number really saved) and the Shipments screen shows it. 9 digits are the minimum; search matches the last 10 or 9.
- Several shipment photos (owner, 2026-11-29): Shipments / Return shipments: after a save, "📷 Another photo of this
  shipment" (`morePhoto` / `saveMore`) adds photos to the SAME number (force, so no "already saved" warning; other
  carriers: same ref with `saveOther`); the warning stays for the same label scanned again later. The button hides when a
  new number is typed or Other carrier is switched. Orders page (Fulfill, Save tracking): the photo step holds up
  to 5 photos (`state.photo` is a list; "＋ Photo", ✕ clears); the server takes `photo` as one data URL or a list of up
  to `ORDER_PHOTOS_MAX` (5) (`orderPhotos_`), one `Shipments` row each, `Tracking` counts them all.
- Two photos per new Bosta shipment (owner, 2026-11-30; since 2026-12-02 every carrier and returns, see below): the label (the camera frame
  when the barcode is read) and the whole shipment FROM A DISTANCE. After the scan the scanner camera stays open and a big
  "📷 Photo of the whole shipment (from a distance)" button (`#farBtn`, `farPhoto`) takes the second photo from it (or
  opens the phone camera); a typed number + one photo also asks for it (`held`, `askFar`). The server refuses fewer than
  `SHIP_MIN_PHOTOS` (2) in `saveShipment` / `saveReturn` unless `force` (more photos of a shipment already saved).
  Other carriers (`saveOther`) are unchanged.
- Carrier buttons (owner, 2026-12-28; `#cars`, `setCar`), Shipments and Return shipments: Bosta (chosen at first) · Aramex ·
  Amazon · Noon · Courier (مندوب); no typed carrier there any more. "Other carrier" in these notes = any of them but Bosta.
  Fulfill / Save tracking (Orders) still ask for the carrier's name.
- Colours: the selected Check mode and the Dashboard home button use the app red like the rest (owner, 2026-12-28), no own colour.
- Return shipments (own tab): `saveReturn` saves photos with carrier `Bosta return` (other carriers: `<carrier> return`),
  never touches `Tracking`; logged as `return photo`.
- Photos of a new shipment (owner, 2026-12-02), Shipments and Return shipments, EVERY carrier: the label (the camera
  frame when the barcode / reference is read) + the whole shipment FROM A DISTANCE (`SHIP_MIN_PHOTOS` 2; "📷 Photo of the
  whole shipment", `#farBtn`). Return shipments has two big buttons, "✅ Received return" / "⛔ Rejected return"; nothing is
  scanned or saved until one is chosen (`kindOk`; the choice stays for the next returns, not saved on the phone). A
  rejected return also needs its CONTENTS (3 photos, `REJECTED_MIN_PHOTOS`; step 3 "📷 Photo of the contents"). The
  server refuses fewer (`needShipPhotos_(photos, force, 'far' | 'rejected')`) unless `force` (more photos of a shipment
  already saved). `saveReturn(pin, tn, photos, note, force, kind)` / `saveOther(…, isReturn, kind, force)`; carrier
  `Bosta return` / `Bosta rejected return` (`RET_LABEL`; still ends in "return", so older code keeps treating it as a
  return); no kind = received. Log and Search tag them "Rejected return" (red) / "Received return".
- Photo steps (owner, 2026-12-23): `#steps` shows Label, Whole shipment (+ Contents for a rejected return) from the start, ✓ on
  those taken (`drawSteps`); nothing is marked in Return shipments until Received / Rejected is chosen.
- Photo log ("Log" in Shipments and Return shipments): `getShipmentLog(pin, period, kind, text)` reads the `Shipments`
  sheet: one entry per tracking number in the period (today / yesterday / 7 / 30 days; outgoing or returns), newest
  first, with first / last photo time (Cairo), carrier, notes ("Order #…"), photo count; search by number or note.
  Opening an entry loads small thumbnails (`getShipmentThumbs`, ≤12, Drive links).
- Telegram group notifications (server only): `tgNotify_` sends to `TELEGRAM_CHAT_ID` with `TELEGRAM_BOT_TOKEN` (Script
  Properties, never in code): new pick list, new bulky shipment, errors (once per part/action per 30 min; wrong passes
  excluded) and the 21:00 daily report (`dailyTelegramReport`, trigger from `installTelegramTrigger`). Setup helpers:
  `telegramFindChat`, `testTelegram`. `TELEGRAM_OFF` silences kinds (picklist, bulky, errors, daily, tasks, requests, expiry, returns, receive). A failed send
  never breaks an action and is never logged to Errors (it would notify again).
- Secrets: the Apps Script Project Settings page saves ALL Script Properties at once, so a stale page / second tab puts
  old secrets back (seen with CLIENT_SECRET, also in the owner's other projects; the live project only has Code.js and
  appsscript.json, and the code never writes secrets). Reload that page before changing anything on it.
  `watchSecrets_` (hourly in `syncBosta`, and when the POS login is refused) keeps fingerprints (never values) in
  `SECRET_WATCH` and logs to Errors (+ Telegram) when a watched secret changes or goes back to an older value.
  Secrets are always read fresh from Script Properties; saved Shopify tokens are keyed by a fingerprint of their
  Client ID + secret (`tokKey_`), so a changed secret never reuses a token made from the old one, and the POS leaves
  the Orders app fallback as soon as its own secret changes.
- Tasks (own tab, `tasks/index.html`; server `TASK_ACTIONS`, body `{action, tpin}`): staff tasks with Telegram.
  - "Tasks pass": the manager's (`MANAGER_PIN`, set in Script Properties) sees and edits everything; each employee has
    their own pass, set by the manager in the app and stored only as a salted SHA-256 hash (`TASK_SALT`), and sees only
    their own tasks. Typing mistakes (`uerr_`) are shown in the app, never logged to Errors / Telegram.
  - Sheets `TaskStaff`, `Tasks`, `TaskRepeats`. One-time tasks have a due date (+ optional time); recurring tasks are
    weekly (weekday 1 = Monday .. 7 = Sunday) or monthly (day 29-31 = last day in shorter months), made by
    `tasksMorning` (09:00) once a day each (`LastMade`), or at once when saved on their day.
  - Telegram: each employee links by opening `t.me/<bot>?start=<LinkCode>` (Staff: Send link). New / changed tasks
    are sent to them with a "✅ خلصت" button; every morning a summary of their open tasks with buttons. `tgPoll`
    (every minute, `getUpdates` with `TG_OFFSET`) handles /start, /tasks and the buttons (only the task's own employee
    can finish it); a finished task is announced in the group (kind `tasks`). Triggers: `installTasksTriggers`
    (editor). `tgPoll` reads the bot's messages, so group ids seen are kept in `TG_SEEN_GROUPS` for `telegramFindChat`.
  - Manual reminders (manager only, on top of the automatic notices): "🔔 Remind" on an open task (`taskRemind`, optional
    message, sent again with the done button, copy to the group, counted in `Reminders` / `LastReminder`) and
    "🔔 Remind about all tasks" on an employee (`staffRemind`, the open-task list with buttons). An employee who has not
    linked Telegram: only the group gets it (the app says so). The group copy (`tgRemindGroup_`) is sent even when
    `tasks` is in `TELEGRAM_OFF` (owner, 2026-12-04: reminders did not reach the group); replies carry `group` / `groupWhy`
    (`setup` | `refused`) and the app says what really happened. A group upgraded to a supergroup: Telegram's
    `migrate_to_chat_id` is saved as `TELEGRAM_CHAT_ID` and the message sent again (`tgMigrated_`, in `tgSend_` and `tgApi_`). Older sheets get new column headings automatically (`tSheet_`).
- Customer service (own tab, `customers/index.html`; actions `reqInit`, `reqSave`, `reqStatus`, same Tasks pass so each
  entry records who wrote it; sheet `Requests`): order cancel / change requests (open → done / rejected), inspection
  requests (pending → allowed / denied: two buttons in the Telegram group, `ia:` / `in:` callbacks handled by `tgPoll`,
  only from the store group, the first answer wins and the answerer's name is saved; in the app only the manager can
  answer) and customer complaints (open → working → resolved with a note; category + channel). The order number is
  checked in Shopify (`reqOrder_`) and its total / fulfillment status shown; a cancel / change on a fulfilled order is
  flagged. Every new entry and status change goes to the group (kind `requests`).
  Order requests also include RETURN (`ret`) and EXCHANGE (`exchange`) requests: pending → approval by the manager (app)
  or the group (Telegram buttons `rf:` free / `rp:` customer pays / `rr:` refuse, first answer wins, name saved) →
  `free` / `paid` / `rejected`; only an approved one can be marked `done` (anyone). An exchange needs details; a return /
  exchange on an order not fulfilled yet is flagged. The app has a "Waiting for approval" filter. Photos (camera or
  gallery, ≤5 per save, ≤10 per request, shrunk to 1600 px) for complaints, returns and exchanges: Drive folder
  "Customer Service Photos" (`COMPLAINT_FOLDER_ID`), ids in the `Photos` column, thumbnails read through the server
  (`reqPhotos`), more added later (`reqAddPhotos`), sent to the group as an album (`tgGroupPhotos_`).
- Customer service search and phone (owner, 2026-12-23): `#find` searches order number, name and phone in ALL sections, open and
  closed. A phone shows a call link and, for a mobile number, WhatsApp (`wa.me`). Order requests show the Shopify order's phone
  (`info.phone` from `reqOrder_`), in the app only, never in the group message. "Already fulfilled" is flagged only for
  `FULFILLED` / `PARTIALLY_FULFILLED` (`reqShipped_`): `UNFULFILLED` also contains the word.
- Paper copy of return / exchange requests (owner, 2026-12-28; `customers/slip.js`, `reqPrint`): saving one makes an A5 PDF (one
  page, Arabic, drawn by the browser) that the server saves in the Drive folder "Invoices" (`INVOICES_FOLDER_ID` for another).
  The store's computer prints every PDF there with SumatraPDF (`autoprint.ps1`, not in this repository, shared with the "Invoice
  Print" script) and moves it to Invoices/Printed, so never save straight in "Printed": it would not be printed. A copy that fails
  never fails the request; "🖨 Print a copy" on the card makes it again, with the current status.
- Customer service NOTES (owner, 2026-12-03; 4th section "Notes", kind `note` in `Requests`, topic in `Category`):
  customer service sends the Telegram group a note: address change, rush the shipment, change the delivery date (these 3
  need the order number), discount request, customer question, product photo request, other; optional order / customer /
  phone, + up to 5 photos or documents (PDF, Word, Excel, text; ≤10 MB; `noteCheckFiles_`) saved in the Customer Service
  Drive folder (`Files`). Answered by us from the app ("💬 Reply", `reqReply`: text and / or files, sent to the group as a
  reply to the note) or by REPLYING to the bot's message in the store group (`tgPoll` → `noteTgReply_`: text, photo or
  document downloaded from Telegram into Drive; name = linked employee or Telegram name; 👍 reaction = saved; other
  groups ignored; album photos kept as one reply). `TgMsg` = the note's group message ids (note + replies), so a reply
  to any of them counts. Every reply is kept in `Replies` (JSON: at, by, text, via app / telegram, files) = the log,
  + Activity (`note`, `note reply`). Status: open ("Waiting for a reply") → answered (someone else replied; the
  writer's own follow-up sets it back to open) → closed (by hand, no group message). Files: `reqFiles` (thumbnails,
  names) and `reqFile` (one file as data, only ids kept in that note). Closed notes stay in the list 90 days.
- Monthly evaluation (Tasks tab, "Evaluation"; owner, 2026-12-25; actions `evalInit`, `evalSave`, `evalSales`,
  `evalConfig`; sheet `Evaluations`, one row per month; settings in Script Property `EVAL_CONFIG`, version `v: 6`): the
  social media employee. On `day` (24) `tasksMorning` reads their sales from Shopify (`evalSales_`: orders whose note
  starts with `code` "Aya", from the 24th of the month before to the 23rd; paid, not cancelled, current subtotal; notes
  only "A" / "Ay" are listed, not counted; saved in `EVAL_SALES`) and makes the task to type the rest (Meta numbers, no
  source in the app): response rate (96, half 95, sanction below 95, 120 EGP), response time in minutes (90, half 135,
  sanction above 180, 120), conversations (50, half 40, 80), reach
  (21500, half 17000, sanction below 11000, 40), net follows (50, half 40, 40), post shares (from the 2027-01 evaluation; read from Meta: `shares.count` of the page's
  `published_posts` of the period, by ANYONE, because Meta gives neither who shared nor the group; 250, half 200, sanction below 150, 80; an item's `from` month keeps it out of earlier months). Commission 2% up to 12,000 and
  3% above (owner, 2026-12-25). A sanction costs 65 the first month (no warning month, owner 2026-12-26), then 130 for months in a row, at most 200. The basic
  salary is typed by the manager in the app (the repository is public: never write it in code). Money is shown in the
  app only (the manager and that employee); the group gets the scores.
  Meta (`evalMeta_`, Script Property `META_TOKEN`: a Page token or a
  business system-user token, `META_PAGE_ID` when it lists several pages; `graph.facebook.com`): conversations, response
  rate / mean time (Conversations API, needs Meta's Advanced Access; DMs only; replies under 10 s ignored; time = MEAN
  wait (owner, 2026-12-25) of the first message after 6 quiet hours, not of every line of a live chat; `detail` shows the counts for the
  latest month), follows,
  and reach from Page Insights (owner, 2026-12-25: `page_total_media_view_unique` 28 days + Instagram `reach`; ads and
  automatic posts are inside, Meta cannot take them out there). What Meta refuses is typed (values changed by hand are tagged); when every
  item of the month is read on day 24 the month is saved by itself. First real reading 2026-12-25. Result = the average of each item's value / target (response time: target / value),
  each capped at 150% (owner, 2026-12-25), `pass` 66%; the bonus is paid only
  when it is met (owner, 2026-12-25; `held` keeps what was not paid), commission and penalty do not depend on it.
  Target review (owner, 2026-12-25; `evalReview_`, action `evalReview`): every 3 saved months (current scheme) an item
  averaging 110%+ gets a target 10% harder, under 70% 10% easier but never past `EVAL_REVIEW.floor`; the response rate and
  the sanction limits stay, the half bonus moves with the target. Nothing changes until the manager approves it in the
  app; months already saved keep their old targets (`prev` in `EVAL_CONFIG`). The employee's targets page is updated by
  hand.
- Every employee notice also goes to the group: each new task (also before the employee links Telegram), linking,
  finished tasks, and one morning list of everyone's open tasks.
- Returns don't refund money; refunds are done in Shopify admin.
- Returns (owner, 2026-12-03): a PARTIAL return is fine (only the items scanned are returned; the rest stay on the
  order). Returned items are ALWAYS restocked (no Restock choice; the server ignores `restock`). The app sends a `requestId`: the
  same return sent again is made once, and one that stopped before restocking goes on from there (`returnMake_`). A DAMAGED piece is not
  returned at all: it stays on the order as if it never came back, never restocked. On each item, "Damaged" + / −
  (the item must be scanned first) moves a scanned piece from "to return" to "damaged" and back. `processReturn` takes
  `damaged` ([{fliId, qty, title, sku}]) and `damagedPhotos` (OPTIONAL, ≤5, never required): the group is told
  (`returnDamaged_`, kind `returns`, album with the photos or a text without). Only damaged pieces = no Shopify return,
  just the notice ("Report damaged"). No shipment barcode / photo (owner, 2026-12-05). Activity: `damaged`.
- Logs: the `Activity` sheet records fulfill / return / receive / pick list / photo actions, and the `Errors`
  sheet records server errors (wrong PIN or app key excluded; scanning / typing mistakes are `uerr_` in every API,
  Shipments too: short barcode, not in Bosta, no photo, unknown purchase order, nothing left to receive). Both are kept for 60 days and summed up in the Today tab.

## Fewer daily requests (owner, 2026-12-19)

Timed triggers slow themselves down in code (`saveOn_`; Script Property `SAVE_REQUESTS=off` turns it all off; direct calls and tests are never slowed): `tgPoll` asks Telegram every 5 min by day, every 15 min 23:00-08:00 Cairo; `scheduledPicklistCheck` every 20 min (inside 10:00-14:00); `syncBosta` runs only 08:00-23:00, reads 2 fee pages and 2 days of Shopify fulfillments, and re-asks Bosta about shipments it already answered for only every 3rd hour (`lazy`). Screens: Pick list refreshes every 3 min, Dashboard every 5 min, both through `pfAutoRefresh` (settings.js): nothing while hidden or untouched for 5 min, at once on return. The triggers themselves are unchanged (no reinstall needed).

Barcodes of an order's / PO's items are remembered 2 hours (`addBarcodes_`, `bc_<variant>`; never stock, orders or weights): not used when the first barcode changed, dropped when the app adds one, and a scan that matches nothing asks Shopify again (`itemCodes`, `recheckCodes`). The mail reader's timer skips 23:00-08:00 (only once its new `Code.gs` is pasted by hand).

## Security rules (review 2026-11-29)

- The web-app URL is public (config.js): every action checks its pass on the server. An unset pass never matches
  (also `null`). Wrong passes: `loginOk_` locks a login (POS / Orders / Shipments / Tasks) for 15 min after
  `LOGIN_MAX` (30) wrong tries and tells the group once.
- Never return a Drive file by an id the app sends unless that id is in our own sheet (`getShipmentThumbs` checks
  the `Shipments` FileId column; `reqPhotos` reads ids from `Requests`).
- Text typed in the app goes to sheets as text: `sheetText_` / `tCell_` (a leading ' so = + - @ never run as formulas).
- Server data shown with `innerHTML` must go through `esc` (or use textContent); image sources must be `data:image/`.
- Unknown actions / functions are answered "Bad request" without logging (no Errors / Telegram flood).
- A Telegram link code works once (a new code is made when it is used).
- No code is loaded from another site: html5-qrcode 2.3.8 (Apache-2.0) and jsPDF 2.5.1 (MIT) are shipped in `vendor/`
  (copied from the npm packages, checked by npm's integrity hash; licenses beside them) and cached by `sw.js`. To
  update one, replace the file from npm and bump `CACHE`; never point a `<script>` at a CDN.

## Checking UI changes

Use Playwright with the routes mocked (see the existing tests), in English and Arabic, at phone width (390px)
and desktop width. For camera changes, test with the real html5-qrcode library and a fake camera
(`--use-file-for-fake-video-capture`).
