# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Matjari (متجري)** is an Arabic-first POS (Point of Sale) system built with React + TypeScript + Vite. It runs on three platforms from the same codebase:
- **Web/PWA** — browser-based with Service Worker offline support
- **Linux AppImage / deb / rpm** — via Electron (`main.js` + `preload.js`)
- **Android APK** — via Capacitor (`src/capacitor-bridge.ts`)

## Build Commands

```bash
# Development server
npm run dev

# Type-check only (known pre-existing TS errors in Settings.tsx, Suppliers.tsx, App.tsx — ignore them)
npx tsc --noEmit --skipLibCheck

# Web build (skips TS errors) — use this for quick iteration
npm run build:web          # → dist/

# Full build with type check + web
npm run build              # tsc --noEmit --skipLibCheck && vite build

# Android APK (all-in-one script)
bash build-apk.sh          # → android/app/build/outputs/apk/debug/app-debug.apk

# Manual Android steps
npm run build:web && npx cap sync android
cd android && ./gradlew assembleDebug

# Linux AppImage / deb + rpm
npm run package:linux      # → dist_electron/
bash build-foss.sh pkgs    # deb + rpm → ../release/foss/{ver}/

# Electron dev mode
npm run electron:dev
```

## Architecture

### Data Flow
All state lives in `App.tsx`. There is **no backend** — everything is client-side. From v2.9.8 store data is persisted in a **Y.js document in IndexedDB** (`src/store/yjs-store.ts`), mirrored to `localStorage`; see "v2.9.8 Additions". State is loaded on startup via `loadFromStorage()` (→ `storeGet`) and auto-saved via `useEffect` hooks (→ `saveToStorage` → `storeSet`). Device-only keys (`currentUser`, `selectedItem`, license/tamper keys) stay in plain `localStorage`.

Key state slices: `products`, `sales`, `customers`, `suppliers`, `debts`, `zakatRecords`, `settings`, `users`, `cart`, `employeeSessions`.

### Platform Abstraction Layer
`src/capacitor-bridge.ts` is the single file that handles platform differences. It exports `printOrShare()`, `saveImage()`, `requestCameraPermission()`, `openExternalLink()`. Platform detection uses `window.Capacitor` (Android) and `window.electronAPI` (Electron). All components import only from this bridge, never from Capacitor/Electron directly.

On Android, `printOrShare()` converts the receipt DOM element to PNG via `html2canvas` then shares via `@capacitor/share`. On Electron, it sends HTML to `main.js` via IPC. On web/PWA it opens a Blob URL in a new window.

### Translations (`i18n.ts`)
Three languages: `Language.AR` (Arabic, RTL), `Language.EN`, `Language.FR`. The `translations` object is keyed by `Language` enum. Components receive the current language's translation object as prop `t`. The active translation is resolved in `App.tsx` as `translations[settings.interfaceLanguage]` and passed down.

**Critical:** All translation keys for a language must be inside their `[Language.XX]: { ... }` block. Keys placed outside these blocks appear as top-level properties of `translations` and are never resolved via `t.key`. All new string props use inline fallbacks (`t.my_key || 'Arabic fallback'`) so `i18n.ts` edits are optional.

### Routing
No router library. Navigation is a single `activeTab` string in `App.tsx`. The `Layout` component renders the nav and passes `setActiveTab`. Each page component is rendered conditionally based on `activeTab`.

### Sale Types (`SaleTypeKey`)
Products have four optional price fields: `price` (retail — always required), `priceWholesale?`, `priceHalfWholesale?`, `priceInstallment?`. The POS selects which price to use when adding to cart based on the current `saleType` state. `settings.enabledSaleTypes` controls which types are shown in POS.

**Price validation:** `addToCart()` and the HID scanner both check that the product has the corresponding price field set before adding to cart; if not, they show a `localError` and return without adding. This prevents cart items with `price = undefined` or price fallen back to retail when the user explicitly chose a non-retail type.

### CartItem Identity
Cart items are identified by `cartKey = "${product.id}_${saleType}"`, not just `id`. This enables mixed-type carts (same product at retail and wholesale simultaneously). All cart operations (`removeFromCart`, `removeOneFromCart`, quantity updates, price edits) must use `cartKey`, not `id`.

### Cart Price Editing
When `settings.allowCartPriceEdit` is `true` and `currentUser.role === 'admin'`, an ✏️ icon appears next to each cart item's price. Clicking it shows an inline `<input>` that updates the cart price live on every keystroke (so totals recalculate in real-time). `onBlur`/Enter confirms, Escape reverts. The setting is toggled in Settings → أنواع البيع section.

### HID Barcode Scanner
`POS.tsx` has a `keydown` listener for USB/Bluetooth external scanners. It uses refs (`hidProductsRef`, `hidSaleTypeRef`, `hidSetCartRef`) to avoid stale closures — the effect has **empty deps** and reads all mutable values through refs. The scanner detects rapid key sequences (< 200ms between chars) as barcode input and handles both `Enter`/`Tab` terminators and no-terminator scanners (auto-processes after 100ms silence for codes ≥ 8 chars). The price-validation logic is duplicated inside the HID handler (same rules as `addToCart`).

### Receipt System
`generateReceiptHTML()` in `src/receipt-renderer.ts` produces size-aware HTML for printing. Four sizes are supported via `settings.receiptSize: ReceiptSize`:

| Value | Paper | Layout |
|---|---|---|
| `'thermal'` | 80mm roll | Compact 3-col table; sale type under product name |
| `'thermal58'` | 58mm roll | Same but tighter fonts/truncation |
| `'A5'` | A5 sheet | 5-col table with sale type badge column, info grid, totals block aligned right |
| `'A4'` | A4 sheet | Same as A5 but larger fonts and totals block |

**Preview = print (v2.9.7 fix):** there is no separate JSX preview anymore. `components/HtmlPreview.tsx` renders the exact print HTML inside a sandboxed `srcdoc` iframe (auto-fit to width, or `zoom`), measures its height, and exposes `getCaptureElement()` (`.c` for receipts, `.invoice` for the editor) + `whenReady()`. POS, ReprintModal and InvoiceEditor all use it; the same element is what `html2canvas` captures for "save PNG" and for Android share. QR codes come from `src/qr-util.tsx` → `qrSvgDataUrl(value)` (call from effects/handlers, not during render).

**Store colors:** `getInvoiceColors(settings)` in `receipt-renderer.ts` is the single source for `invoiceColors` (arc/title/table/footer) — used by POS receipts (all 4 sizes) and InvoiceEditor. Defaults: arc `#f59e0b`, others `#0284c7`. All user text in receipt HTML goes through `escapeHTML`. The receipt font uses an absolute URL (`receiptFontURL()`) so it loads in srcdoc/blob iframes.

### Android-specific
- `scripts/patch-android-manifest.js` (run by every build script after `cap sync`) copies `android-native/` (MainActivity + the `MatjariHub` plugin) into the generated `android/` and patches the manifest. `android-patches/MainActivity.java` is an old, unused copy.
- The camera scanner (`BarcodeScanner.tsx`) uses `Html5Qrcode.start()` which correctly handles Capacitor WebView camera permissions.

### Electron-specific
`main.js` handles IPC for print (writes HTML to temp file, opens with `xdg-open`/system browser) and file save dialogs. The preload script (`preload.js`) exposes `window.electronAPI`. Linux builds use SwiftShader to avoid GPU issues in AppImage.

## v2.9.10 Additions (first stable release; tag `matjari-2.9.10`, no `-beta`)

- **In-app updates:**
  - `updater.js` (Electron, IPC via `preload.js`) and `components/UpdateSection.tsx` check GitHub Releases. Pre-releases are opt-in through `localStorage['matjari_update_prerelease']`.
  - Linux: the download resumes with Range requests and is verified against the release's `SHA256SUMS.txt`. **That file must list the renamed release asset names.** It then installs in the same format the app was installed in: an AppImage replaces itself, deb/rpm go through pkexec.
  - Android: plugin `appInfo / fetchText / updateDownload / updateInstall / openUrl`, downloading to `cache/updates`.
  - The app version comes from `package.json` through the Vite define `__APP_VERSION__`.
- **Sync (`lan-sync.ts`):**
  - Approved devices are stored in `Y.Map 'approved'`; updates from unapproved devices are rejected.
  - Per-device modes in `Y.Map 'syncModes'` (`both` / `send` / `receive`), plus `MSG_MODES`.
  - A sync-supervisor role.
  - The join code / QR carries hub addresses only, never the key. Joining is always by admin approval.
  - `MSG_UPDATE_FROM` tags updates with the sending device; the old format is still sent for 2.9.9 peers.
  - `src/sync/sync-journal.ts` (IndexedDB, local only) + `components/SyncJournalPanel.tsx`: per-device sent/received log and undo (`UNDO_ORIGIN`).
- **Settings as tiles:** `components/SettingsTiles.tsx` (`SETTINGS_TILES`, `SettingsGrid`, `useSettingsPage`). Settings edits are a draft until «حفظ التغييرات».
- **About and share:** `AboutSection` and `ShareAppSection` are in the same file. Android `shareApk` copies `ApplicationInfo.sourceDir` to `cache/share` and shares it through FileProvider.
- **Dialogs:** `components/PasswordDialog.tsx` provides `askPassword` / `askConfirm` / `askChoice` and replaces `window.alert`. Never use native `prompt()`/`confirm()`: Electron's `prompt()` returns null.
- **Branding:**
  - `Logo` accepts `image` (store logo) and `name` (store name).
  - `src/app-icon.ts` → `APP_ICON_DATA_URL` is the default logo on receipts and invoices.
  - Font Awesome is vendored in `vendor/fontawesome`.

## v2.9.9 Additions

### Android native sync layer (`android-native/` → APK)
- **Source location:** Java sources live in the tracked `android-native/java/com/matjari/pos/hub/`. `android/` is ignored and generated. `scripts/patch-android-manifest.js`, which both build scripts run after `cap sync`, does the following:
  - copies the sources and `android-native/MainActivity.java` (calls `registerPlugin(MatjariHubPlugin.class)` before `super.onCreate`);
  - adds the `HubService` `<service foregroundServiceType="connectedDevice">`;
  - adds these permissions: Wi-Fi state, multicast, wake lock, foreground service (+ connectedDevice), POST_NOTIFICATIONS, BLUETOOTH/ADMIN (≤30), BLUETOOTH_CONNECT.
- **Pure-Java core (no Android imports, testable on the PC):**

  | File | What it does |
  |---|---|
  | `Relay` | The blind relay. It speaks the `sync-relay.js` protocol exactly. It adds `{t:'info'}` → hubInfo for Bluetooth, where there is no HTTP. |
  | `HubServer` | WebSocket server, `GET /matjari-hub` with CORS `*`, serving of the app's static files from APK assets `public/` (single-page fallback), UDP beacon every 3 s, ping every 15 s (drops a connection after 40 s of silence), and `attach(conn)` for Bluetooth connections. |
  | `Conn` | Base class with a reader thread and a queued writer thread; a peer with more than 160 MB queued is dropped. |
  | `WsConn` | RFC 6455 server and client, with handshake, fragmentation and masking; 64 MB maximum message size. |
  | `FramedConn` | Bluetooth framing: `[op][len32][payload]` after a `MTJR1` hello. |
  | `Discovery` | UDP listen, HTTP probe, and a parallel /24 scan. |
  | `MiniJson` | Small JSON parser and writer (flat objects only). |
- **Android-only parts:**
  - `BtLink`: an *insecure* RFCOMM listener and client using the fixed UUID `6f1e8a62-3c55-4b9e-9d1a-4d6174a7a201`. Content is end-to-end encrypted and joining still needs admin approval. A 15 s guard limits connect + hello.
  - `HubService`: a foreground notification plus a Wi-Fi lock. It is `START_NOT_STICKY`, because the app restarts the hub when it opens.
  - `MatjariHubPlugin`: the Capacitor plugin `MatjariHub`. The hub instance is static, so it survives the Activity being recreated.
- **Plugin API (JS: `src/sync/native-hub.ts`):**
  - Hub: `hubStart/hubStop/hubInfo`.
  - Discovery: `discover` (UDP; holds a multicast lock), `probe`, and `scan` (emits `scanFound` / `scanProgress`), plus `scanStop`.
  - Sockets: `sockOpen/sockSend/sockClose`. They emit `sock {id, ev:'text'|'bin'|'close', data}`, with binary data in base64.
  - Bluetooth: `btState/btRequest/btDevices` (bonded devices), `btProbe` and `btSettings`.
  - `notifRequest`.
- **JS integration (`lan-sync.ts`):**
  - On Android, *every* socket goes through `openSocket(host)` → `NativeSock`, a WebSocket-shaped shim over the plugin. Reasons:
    - the https://localhost page may be blocked from `ws://IP` as mixed content (`allowMixedContent` in `capacitor.config.ts` stays on as a fallback);
    - Bluetooth is impossible from the page.
  - `getNative()` returns null on web, Electron, or an APK without the plugin, so those keep the 2.9.8 code paths.
  - `hubApi()` returns the Electron or native hub, so `isHubCapable()` is now true on Android too.
  - Host format `bt:AA:BB:CC:DD:EE:FF`, kept as-is by `normalizeHost` (it used to be mistaken for host:port). On Android, `probe` and the network sweep run in Java.
  - `discoverBtHubs()` probes the bonded devices one by one. `enableHubBluetooth()` asks for permission and turns on the adapter. `status.hub.bt` tells whether the hub listens over Bluetooth.
- **UI (`SyncSection.tsx`):** adds a «البحث عبر البلوتوث» button (Android), a hint linking to Bluetooth settings for pairing, and the hub's Bluetooth state or an enable button. «إنشاء مجموعة» now shows on Android.
- **Limits:**
  - Bluetooth works Android ↔ Android only. The phones must be paired in system settings first, and the hub must be an Android phone with the app open or its service running.
  - If the OS kills the process, the hub stops until the app is reopened.
- **Tests (PC):**
  - `android-native/test/RelayMain.java` runs the Java hub like `node sync-relay.js`, and the browser sync tests pass against it.
  - `HubSelfTest.java` covers: beacon, scan, 5 MB messages, Bluetooth framing over TCP, and the native client against the Node relay.
  - Build with: `javac --release 8 -d OUT android-native/java/com/matjari/pos/hub/{MiniJson,Relay,Conn,WsConn,FramedConn,HubServer,Discovery}.java android-native/test/*.java`

### Linux packages
electron-builder `linux.target` = AppImage (x64 + arm64), deb (x64) and rpm (x64). The artifacts are `matjari_{v}_amd64.deb` and `matjari-{v}.x86_64.rpm`. rpm needs `rpmbuild`. `bash build-foss.sh pkgs` builds deb + rpm only; `all` includes them.

## v2.9.8 Additions

### Storage: localStorage → Y.js + IndexedDB (sync foundation)
`src/store/yjs-store.ts` — one `Y.Doc` persisted by `y-indexeddb` (DB `matjari-doc`).
- **Layout:** every collection in `COLLECTIONS` (products, customers, suppliers, sales, users, debts, zakatRecords, employeeSessions, supplierInvoices, supplierDebts, customInvoices) is a `Y.Map` keyed by record id → `{ v: record, o: orderKey }` (record-level merge for future sync; `o` = fractional order key so array order is preserved; duplicate ids get `id#2`, `#3`…; missing id → `__noid_i`). `settings` is a `Y.Map` keyed per field. `meta` holds `schemaVersion`, `migratedAt`, `migratedFrom`, `has:<collection>`.
- **API:** `initStore()` (awaited in `index.tsx` before render), `storeGet(key, fallback)` (sync), `storeSet({key: value})` (diffs arrays → only changed records written, one transaction, origin `LOCAL_ORIGIN`), `storeFlush()` (await pending IDB writes — used before `location.reload()`), `onRemoteChange(fn)` (fires for non-local transactions — App re-reads that slice; this is the hook P2P sync will use), `restoreMigrationBackup()`, `clearStore()` (system reset).
- **Migration (first 2.9.8 launch):** full snapshot of localStorage saved to IDB DB `matjari-backups` (`pre-migration-v1`) → fill Y.Doc → read back and deep-compare every collection + settings (key-order-insensitive). Any mismatch or IndexedDB failure ⇒ doc is cleared and the app runs in **legacy mode** (plain localStorage, exactly like 2.9.7). Never blocks startup.
- **Mirror:** every `storeSet` also writes localStorage, and `initStore` rewrites the whole mirror from the doc at boot ⇒ downgrading to 2.9.7 loses nothing. (Drop the mirror once sync is stable; it keeps the ~5 MB localStorage limit.)
- **UI:** `components/StorageSection.tsx` in Settings (before the maintenance zone): storage type, migration date, download pre-migration backup, rollback (admin password).
- **Tests:** a node harness (fake-indexeddb) over `fixtures/*.json` + a synthetic set (3000 sales, duplicate/missing ids, large images), and a Playwright run of the real app (migrate → login → edit → close → wipe localStorage → reopen). Rebuild them from this description if needed; they are not committed.
- **Device-only settings** (`DEVICE_SETTINGS`: language, interfaceLanguage, autoDetectLanguage, theme, receiptSize, printerConfig, enableCamera, enableHIDScanner) are kept in `localStorage['matjari_device_settings']`, never written to the doc; `readSettings()` overlays them. A doc value is only a fallback.
- The remote observer also rewrites the localStorage mirror for every changed key (no logged-in user needed). `onAnyChange(fn)` fires on any local or remote data change; `snapshotStore()` returns a full export-format snapshot (also used by manual export in Settings/Dashboard, which used to drop `customInvoices`).

### LAN sync (phase 2)
- `sync-relay.js` (CommonJS, uses `ws`): blind relay. Clients send `{t:'join', room}` then binary frames, which are forwarded to the other sockets in the room. It also serves `dist/` over HTTP so LAN browsers open `http://IP:47800/`. Started from Electron via IPC (`sync-hub-start/stop/status` in `main.js`, exposed in `preload.js`), or standalone with `node sync-relay.js [port] [staticDir]`.
- `src/sync/lan-sync.ts`: the engine.
  - **Encryption:** AES-128-GCM via `@noble/ciphers`, pure JS because `crypto.subtle` is missing on `http://IP`. Room = sha256 fingerprint of the key.
  - **Messages:** SV / SV_REPLY / UPDATE / PRESENCE. Doc updates whose origin is not `SYNC_ORIGIN` are broadcast.
  - **Reconnect:** backoff from 1 s to 30 s.
  - **Config:** `localStorage['matjari_sync']` holds `{role:'hub'|'member', key(base32 Crockford, 26 chars), hosts, port, groupName}`. The device id/name are in `matjari_device_id` / `matjari_device_name`.
  - **Pairing string:** `MATJARI-SYNC|1|KEY|host:port,…|groupName` (QR or paste), or address + key typed manually.
- **Join = replace, never merge.** Merging a fresh device's default records/settings into a store could override real data (Y.Map conflicts resolve by clientID, not time).
  1. `prepareJoin()` takes a `pre-join` backup, sets `matjari_join_pending` and clears the doc.
  2. On reload, `initStore` returns `joinPending`, and `index.tsx` renders `components/JoinScreen.tsx` instead of `<App/>`.
  3. That screen waits for meta `schemaVersion` from the hub, then calls `finishJoin()` and reloads. Cancel calls `cancelJoin()`, which restores the pre-join backup.
- **UI:** `components/SyncSection.tsx` in Settings. Creating a group (Electron only) and joining (QR scan via `BarcodeScanner`, or manual) both require the admin password.
- **Android:** `capacitor.config.ts` has `server.cleartext: true`, and `patch-android-manifest.js` adds `usesCleartextTraffic`, needed for `ws://` on the LAN.
- **Vite dev gotcha:** after editing a module while dev is running, `import('/src/...')` from a test can return a *different* instance than the app's (because of the HMR `?t=` URL). Restart Vite before Playwright tests that import store/sync modules.

### Hub auto-discovery & join-by-approval
- **Relay** (`sync-relay.js`): `GET /matjari-hub` → `{app:'matjari-hub', v, name, port, rooms, pairing}` with `access-control-allow-origin: *` (rooms = sha256 room ids only). A UDP beacon with the same JSON goes every 3 s to UDP 47801 (all interface broadcast addresses + 255.255.255.255). `discoverHubs(ms)` listens for it; Electron IPC `sync-discover` returns `{hubs, addresses}`. The hub's group name reaches the relay via `syncHubStart({port, name})` → `relay.setInfo`.
- **Engine** (`lan-sync.ts`): `discoverHubs({hints, nets, stopWhen, onFound, onProgress, signal})` checks, in order: the page's own host (browser opened from the hub), known hosts, UDP beacons (Electron), then an HTTP sweep of `/24` nets on port 47800 (own nets first, then common home/hotspot nets; 48 parallel, 1.2 s timeout). `canDiscover()` is false on an https web page (mixed content).
- **Join by approval:** the new device sends `{t:'pair-req', id, name, platform, pub}`. The relay forwards it with a `cid` only to sockets that sent `{t:'pair-listen'}`, which is accepted from loopback only (= the hub app). The hub shows `components/PairRequestPrompt.tsx` (mounted in App, also on the login screen) with a 6-digit code = sha256('matjari-pair-v1:' + pub) that both screens display. Accepting needs the admin password. `respondPairing` sends the v2 pairing string sealed with ECDH(hub, device), so the relay can't read it. The device checks `hubPub` and then runs the normal replace-join. Max 8 pending requests; a closed requester sends `pair-cancel`.
- **Auto-heal:** a member that fails twice (at most once per 2 min) sweeps the /24 of its known hosts for a hub whose `rooms` include its room. The new address is put first in `cfg.hosts`; a successful host is always moved first.

### Device management, revocation, audit log (phase 5)
- Each device has an X25519 identity (`localStorage['matjari_device_identity']`, `@noble/curves`). The registry lives in the doc as `Y.Map 'devices'` (id → `{name, platform, role, pub, firstSeen, lastSeen}`). Each device writes its own entry on connect, re-writing it at most hourly. Revocations go in a separate `Y.Map 'revoked'`, so a member's own entry write can never clobber a revocation.
- **Pairing v2:** `MATJARI-SYNC|2|KEY|hosts|name|hubPubHex`. Members store `hubPub` to authenticate rekeys; v1 pairings are still accepted.
- **`revokeDevice(id)` (hub only):**
  1. Marks the device in `revoked`. The device sees this and stops; this is UX only.
  2. Generates a new 16-byte group key and sends `MSG_REKEY {epoch, from, env}`. `env[deviceId]` is the new key sealed with sha256(ECDH(hub, device)), so the revoked device cannot read it.
  3. Saves `oldKeys` (last 5).
- **Hub legacy listeners:** the hub keeps one socket per old room and answers a PRESENCE from a non-revoked device with that device's envelope. No doc sync happens in old rooms. This is how devices that were offline at rotation catch up.
- **Engine robustness:** a `gen` counter makes stale connect loops exit. React StrictMode double-runs effects in dev, which used to start two loops.
- **Audit:** `Y.Array 'audit'`, synced to the group.
  - `storeSet` diffs each collection and appends `{t, dev, devName, user, col, add, upd, del}`, with labels from `name/username/customerName/...` and at most 20 names. Settings changes list the changed keys. Login, logout and sync events are logged too.
  - Migration and restore fills do not log. `pruneAudit()` keeps 10 000 entries and runs only on the hub or a device without sync.
  - UI: `components/AuditSection.tsx` (search, section/device filters, CSV export).
- **Known window:** two stale members that come back on the old key at the same time can exchange data in the old room until the hub hands them the new key (milliseconds).

### Service worker (PWA)
`public/sw.js` uses `CACHE_NAME = 'matjari-{version}'`. **Bump it on every release**: activate deletes older caches. Core files (navigation, `index.html`, `assets/index.js|css`) are network-first with a cache fallback; others are cache-first. Cross-origin and non-GET requests are not intercepted. Before 2.9.8 it was cache-first with a fixed name, so returning users kept the old build. `index.html` does not register it in the Capacitor app, and unregisters any old one and clears caches there, since assets are local.

### Auto backups
`src/backup/auto-backup.ts` + `components/BackupSection.tsx`. Each device keeps its own copies.
- **Storage:** IndexedDB DB `matjari-auto-backups`. A file copy goes to Electron `userData/backups` (IPC `backup-write/delete/dir/open-dir`, filename-guarded) or Android `Documents/Matjari/backups`.
- **Policy:** in `localStorage['matjari_backup_policy']`. Schedule is `change` (8 s quiet, max 60 s wait; skipped if the content hash is unchanged), `hourly`, `daily` or `off`.
- **Retention and trash:**
  - Retention is a week, month or year. Older backups go to the trash; a backup restored from the trash restarts its retention.
  - Thinning: auto backups older than 24 h keep only the last one per day.
  - The trash keeps backups for 7, 30 or 90 days, then purges them.
- **Restore:** writes a `pre-restore` backup first. With sync on, the restore propagates to the group.

## v2.9.7 Additions

### Dual Edition System (FOSS + Commercial)
Single codebase produces two distinct builds via `VITE_EDITION`:
- **FOSS** (default): GPL v3, no restrictions, free
- **Commercial**: 14-day / 50-invoice trial → unlock via 24-char license key

Core modules:
- `src/edition-guard.ts` — `Edition` + `LicenseStatus` types, `computeLicenseState()`, install-date tracking
- `src/license-verifier.ts` — Crockford base32, HMAC-SHA256 via Web Crypto, 24-char keys `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`
- `src/anti-tamper.ts` — AES-GCM encrypted last-seen-time, triple-storage (localStorage + IndexedDB + future Capacitor Filesystem)
- `src/watermark.ts` — diagonal "TRIAL" overlay at 15% opacity, applied in all printed HTML (POS receipt + InvoiceEditor + Inventory label)

UI components:
- `components/TrialBanner.tsx` — sticky top bar shows remaining days/invoices
- `components/LicenseActivation.tsx` — modal for entering 24-char key
- `components/EditionBadge.tsx` — FOSS/TRIAL/LICENSED badge in Settings
- `components/PrintFrame.tsx` ⭐ — in-app iframe-based print modal (replaces external browser/Share for Web+Electron)

App.tsx integration:
- Tamper check at boot (`checkAndUpdateLastSeen()`)
- Blocked-state screens (`tamperBlocked` / `licenseState.status === 'expired' | 'over-limit'`)
- `licenseState = useMemo()` recomputed when sales/customInvoices change
- Global hook `window.__matjariShowPrintModal(html, saleId)` → PrintFrame
- Global hook `window.__matjariSendToEditor(saleId)` (existing from v2.9.6)

### Receipt Renderer (Shared Utility) ⭐
`src/receipt-renderer.ts` (~350 lines) is the single source of truth for printed receipt HTML.
- Consumed by both `POS.tsx` and `ReprintModal.tsx` → identical formatting (logo + store name)
- `RECEIPT_I18N` dictionary in 3 languages (AR/EN/FR)
- Reads `settings.receiptLanguage` to translate **all** static text (invoice #, date, customer, items table, total, etc.)
- `getReceiptStrings(lang)` exported for use in JSX previews to keep them in sync
- CSS optimized for Android Print Framework: `body { display:flex; justify-content:center }` + `.c { max-width: pageW }` — thermal 80mm content renders centered on A5/A4 paper without distortion

### Print Architecture (Fix #9, #11 — final)
Web + Electron flow:
1. `printOrShare(html)` checks `window.__matjariShowPrintModal` → calls it directly
2. `App.tsx` renders `<PrintFrame html={...} onClose={...}>` modal
3. iframe loads HTML via Blob URL, auto-triggers `iframe.contentWindow.print()` after 300ms
4. User stays inside the app — no external browser tabs

Android flow (Fix #1, #10, #14):
- HTML → `html2canvas` → PNG → `Share.share` with sanitized filename `invoice-{id}.png`
- File written to `Directory.Documents` (with Cache fallback)
- Share dialog now correctly shows Android Print Service in suggestions
- InvoiceEditor passes `pageContentRef.current` to enable PNG conversion (avoids HTML share)

The bridge function `printOrShare` no longer has an Electron-specific branch — Electron uses the same path as Web.

### InvoiceEditor Mobile Cards (Fix #4)
On `md+` screens: original 12-col grid layout (unchanged).
On mobile: each item renders as a **collapsible card**:
- Collapsed: numbered avatar + product name + qty × price + total + chevron
- Expanded: stacked form (product picker, details, qty, unit price, discount, tax%) + Done button
- State: `expandedItemIdx: number | null` — auto-opens new items when added via `addItem`

### Translations
`i18n.ts` grew from 1494 → 1675 lines. 53 new keys per language for InvoiceEditor (28 of 94 keys it uses were already defined in other sections). 7 duplicates avoided (keys like `invoice_number`, `customer_name`, `sale`, `filter`, `active`, `remaining`, `no_customers` exist elsewhere).

### Settings — Invoice Customization Section
Already from v2.9.6 but extended with 4 new security toggles:
- `confirmDeleteSupplierInvoice`, `confirmDeleteSupplierDebt`, `confirmRecordSupplierPayment`, `confirmDeleteCustomInvoice`

### Bug Fixes
- **POS Checkout reset**: `useEffect(() => { if (isCheckoutOpen) setPaymentMethod('cash'); }, [isCheckoutOpen])` — prevents "debt" persisting from previous sale (especially for installment).
- **Suppliers handleDelete**: was checking `confirmDeleteInventory` instead of `confirmDeleteSuppliers` (typo from v2.9.6).
- **Filename sanitization**: `sanitizeFilename()` strips Arabic chars to ASCII for cross-platform compatibility.

### Build Scripts
- `build-foss.sh` — VITE_EDITION=foss → `release/foss/{ver}/` (handles "Text file busy" via `safe_copy` helper)
- `build-commercial.sh` — VITE_EDITION=commercial (local notes: `docs-local/commercial-notes.md`)
- Both produce AppImage + APK + web/ with SHA256SUMS
- Targets: `all` / `web` / `appimage` / `apk`

---

## v2.9.6 Additions

### Supplier Invoices & Debts (`components/Suppliers.tsx`)
3-tab layout (suppliers / purchase invoices / debts). Invoice form has dynamic items, paper invoice photo (compressed to 1200×1200 JPEG 0.7), tax as **percentage** + separate discount, auto-creates `SupplierDebt` on partial/credit payment. Debt payments tracked in `payments[]` array with running totals + progress bar. Stats bar at top (suppliers / invoices / active debts / total debt).

### Custom Invoice Editor (`components/InvoiceEditor.tsx`)
New admin-only tab. **Independent from POS sales** but can import from any record. Pro design: small decorative arc in corner + logo card + side title + horizontal meta bar + horizontal customer card + 7-col table (large area) + summary card + thin footer with QR centered. Records list with preview/edit/duplicate/print/delete.

**Customization** via `AppSettings.invoiceColors` (`arc/title/table/footer`) + `invoiceArcPosition` (`left/right`) + `invoicePaperSize` (`A4/A5`) + `invoiceTerms` (default terms).

**Import sources**: `sale`, `supplierInvoice`, `debt` (via pickers) + QR scan (camera or HID) — uses `BarcodeScanner` for camera, global window keydown for HID (ignores active inputs).

**Page count**: actual measurement from DOM (`pageContentRef.scrollHeight / pageHeightMm`), updates on every render. NOT an estimate.

**Print improvements**: `thead { display: table-header-group }` repeats table header on every page, `tr { page-break-inside: avoid }`, `print-color-adjust: exact`.

### Product Label Printing (`components/Inventory.tsx`)
Tag icon button per product (only if `barcode` OR `localBarcode`). Generates 50×30mm thermal label HTML with QR + name + price. Uses `XMLSerializer` to capture hidden `QRCodeSVG` as base64 data URL (same pattern as `POS.captureQRDataUrl`). Goes through `printOrShare` for cross-platform.

### Global window hooks
- `window.__matjariReprintSale(sale)` — opens reprint modal (existing from earlier)
- `window.__matjariSendToEditor(saleId)` — switches to `invoice-editor` tab + populates form (v2.9.6)
- `window.__matjariValidateAdminPass(input)` — used by Settings security toggles and Suppliers/InvoiceEditor protection modals

### Security extension
`AppSettings.security` extended with optional fields: `confirmDeleteSupplierInvoice`, `confirmDeleteSupplierDebt`, `confirmRecordSupplierPayment`, `confirmDeleteCustomInvoice`. **Critical bug fix**: `confirmSecurityAction` previously used `key in settings.security` check which fails for optional keys not yet defined — now reads value directly via `(settings.security as any)[key]`.

### Undo toast
5-second toast on delete operations in `InvoiceEditor` (full invoice + single item) and `Suppliers` (existing pattern). Restore button replaces deleted item at original index.

## Key Files

| File | Purpose |
|------|---------|
| `App.tsx` | Root: all state (+supplierInvoices/Debts/customInvoices/editorInitialSaleId), persistence, auth, window hooks, route to invoice-editor |
| `types.ts` | All interfaces including SupplierInvoice, SupplierDebt, SupplierDebtPayment, CustomInvoice, CustomInvoiceItem |
| `i18n.ts` | AR/EN/FR (new keys use inline fallbacks; explicit translations optional) |
| `components/POS.tsx` | POS: cart, sale types, HID scanner, checkout, receipt (4 sizes) |
| `components/InvoiceEditor.tsx` | **NEW** Custom invoice editor + records (~1230 lines) |
| `components/Suppliers.tsx` | Rebuilt with tabs + invoices + debts (~825 lines) |
| `components/Settings.tsx` | All settings + 4 new security toggles + invoice customization section |
| `components/Inventory.tsx` | Inventory + product label printing |
| `components/Dashboard.tsx` | Stats + full backup export (now includes ALL state) |
| `components/SearchHub.tsx` | Search + "send to invoice editor" button |
| `src/capacitor-bridge.ts` | Platform abstraction (Android/Electron/Web) |
| `build-all.sh` | APK + AppImage build (existing from v2.9.5) |

## AppSettings Notable Fields

Fields that are not obvious from their name:
- `enabledSaleTypes` — which of the 4 sale type buttons appear in POS
- `allowCartPriceEdit` — enables admin inline price editing per cart item
- `receiptSize` — `'thermal' | 'thermal58' | 'A5' | 'A4'`; for POS receipts (different from invoicePaperSize)
- `invoicePaperSize` — `'A4' | 'A5'`; for InvoiceEditor only
- `invoiceColors.{arc,title,table,footer}` — 4 separate colors for invoice editor
- `invoiceArcPosition` — `'left' | 'right'` for decorative arc and store logo position
- `invoiceTerms` — default terms shown on every new custom invoice
- `interfaceLanguage` — drives `isRTL` flag in components (separate from `receiptLanguage`)
- `loyaltyRate` — points earned per 100 currency units spent
- `security.confirmDelete{SupplierInvoice,SupplierDebt,CustomInvoice}` + `confirmRecordSupplierPayment` — optional v2.9.6 locks

## Backup format

Full backup (Settings/Dashboard export + reset auto-backup) now includes:
`products, customers, suppliers, sales, settings, users, debts, zakatRecords, employeeSessions, supplierInvoices, supplierDebts, customInvoices` + `timestamp`.

Older backups missing the new keys still import correctly (each key is `if (d.X)` guarded in `handleDataImport`).

## Known Pre-existing TypeScript Errors

Always use `npm run build:web` (skips TS check) for verification:
- `App.tsx` — `INITIAL_SETTINGS` shape mismatch with `AppSettings` interface
- `components/Settings.tsx` — `UserRole` narrowing issues
- `components/Suppliers.tsx` — `Supplier` type missing optional fields
- `components/BarcodeScanner.tsx` — `formatsToSupport` not in html5-qrcode types
- `components/fonts.ts` — missing font asset type declarations
