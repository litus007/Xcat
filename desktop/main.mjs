/**
 * xCloud Català — app d'escriptori
 *
 * 1. Engega el relé de xarxa local (el mateix que relay/relay.mjs)
 * 2. Pantalla d'inici: jugar (xbox.com/play) o unir-se com a jugador remot a la partida d'un altre dispositiu
 * 3. Injecta l'script a document-start (com l'APK) via preload
 *
 * Ús (des de la carpeta desktop/):
 *   # abans: bun build.ts  (des de l'arrel)
 *   npm install && npm start
 */

import { app, BrowserWindow, ipcMain, session, shell, Menu, nativeImage, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import dgram from 'node:dgram';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  LAUNCH_TIMEOUT_MS, REFRESH_TIMEOUT_MS, CATALOG_TIMEOUT_MS,
  isXboxHost, coverHashAction, navigationFailure, probeNeedsLogin,
  normalizeWebMode, webUrls, catalogIsStale, fitWindowBounds,
} from './cover-logic.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RELAY_PORT_DEFAULT = 8787;
// Web clàssica (xbox.com/play) o web nova (play.xbox.com): es tria a la pantalla d'inici
function webMode() { return normalizeWebMode(loadPrefs().webMode); }
function cloudUrl() { return process.env.XCAT_START_URL || webUrls(webMode()).cloud; }
function consolesUrl() { return process.env.XCAT_CONSOLES_URL || webUrls(webMode()).consoles; }
// Connexió directa a una consola concreta (el que fa servir el panell «Les meves consoles»)
const consoleUrl = (serverId) => `${consolesUrl()}/launch/${serverId}`;
// Inici de sessió amb codi: la pàgina oficial mostra un codi i un QR (www.xbox.com/tvsetup) i s'aprova des del mòbil
const DEVICE_CODE_URL = process.env.XCAT_DEVICE_CODE_URL || 'https://play.xbox.com/auth/device-code';
const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GAME_SLUG = /^[a-z0-9-]{1,64}$/;
const GAME_ID = /^[A-Za-z0-9]{1,32}$/;

// Rendiment: el relé recodifica la partida (1080p60) per a cada espectador. Sense GPU (llista de bloqueig, límits de
// segon pla) Chromium cau al codificador per programari i la imatge baixa a ~25 fps. Cal fixar-ho abans de «ready».
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
if (process.platform === 'linux') {
  // Sense això Chromium a Linux no codifica vídeo amb la gràfica
  app.commandLine.appendSwitch('enable-features', 'VaapiVideoEncoder,VaapiVideoDecodeLinuxGL');
}
const ICON_PATH = path.join(__dirname, 'icon.png');
// Aïllament per a les proves (no es barreja amb les preferències reals de l'usuari)
if (process.env.XCAT_USERDATA) app.setPath('userData', process.env.XCAT_USERDATA);

let mainWindow = null;
let relay = null;
let relayPort = 0;
let userScript = '';
let consolesProbe = '';
let catalogProbe = '';

// ---------------------------------------------------------------- Rutes

function findFile(...candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

// ---------------------------------------------------------------- Relé

async function loadRelayModule() {
  const p = findFile(
    path.join(__dirname, 'relay', 'relay.mjs'),
    path.join(ROOT, 'relay', 'relay.mjs'),
  );
  if (!p) throw new Error('No s\'ha trobat relay/relay.mjs');
  return import(pathToFileURL(p).href);
}

function loadUserScript() {
  const p = findFile(
    path.join(__dirname, 'dist', 'xcloud-catala.user.js'),
    path.join(ROOT, 'dist', 'xcloud-catala.user.js'),
  );
  if (!p) {
    console.error('[desktop] FALTA dist/xcloud-catala.user.js');
    console.error('[desktop] Compila abans des de l\'arrel:  bun build.ts');
    return '';
  }
  let code = fs.readFileSync(p, 'utf8');
  // Treu la capçalera UserScript (no és JS vàlid en alguns contexts, i no cal)
  code = code.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/m, '');
  console.log(`[desktop] Script carregat (${(code.length / 1024).toFixed(0)} KB) des de ${p}`);
  return code;
}

/**
 * Sondes (consoles-probe.js i catalog-probe.js): s'executen dins d'una pàgina d'Xbox, que és l'única que té el
 * testimoni de sessió. Desen el nom i l'estat de les consoles i el catàleg de jocs per a la pantalla d'inici.
 */
function loadProbe(name) {
  try {
    return fs.readFileSync(path.join(__dirname, name), 'utf8');
  } catch (e) {
    console.error(`[desktop] No s'ha pogut llegir ${name}:`, e && e.message);
    return '';
  }
}

function saveConsoles(list) {
  if (!Array.isArray(list) || !list.length) return;
  const clean = list.slice(0, 20).map((c) => ({
    id: String(c && c.id || ''),
    name: String(c && c.name || 'Consola').slice(0, 60),
    state: String(c && c.state || 'Unknown').slice(0, 24),
    type: String(c && c.type || '').slice(0, 24),
    // Quan es va llegir l'estat: la pantalla d'inici no el presenta com a actual si és vell
    seenAt: Number(c && c.seenAt) || 0,
  })).filter((c) => SERVER_ID.test(c.id));
  if (!clean.length) return;
  savePrefs({ consoles: clean });
  console.log(`[desktop] Consoles desades: ${clean.map((c) => c.name).join(', ')}`);
  // Si s'estava actualitzant l'estat des del panell, es torna a la pantalla d'inici amb la llista nova
  if (managed?.kind === 'refresh') {
    resetFlow();
    showStart('consoles');
  }
}

function saveCatalog(list) {
  if (!Array.isArray(list) || !list.length) return;
  const clean = list.slice(0, 60).map((g) => ({
    id: String(g && g.id || ''),
    slug: String(g && g.slug || ''),
    title: String(g && g.title || '').trim().slice(0, 80),
    art: (String(g && g.art || '').startsWith('https://') && String(g.art).length <= 400) ? String(g.art) : '',
  })).filter((g) => GAME_ID.test(g.id) && GAME_SLUG.test(g.slug) && g.title);
  if (!clean.length) return;
  savePrefs({ catalog: clean, catalogAt: Date.now() });
  console.log(`[desktop] Catàleg desat: ${clean.length} jocs`);
  // Si s'estava preparant el catàleg amb la capa pròpia, es torna a la pantalla d'inici amb la graella
  if (managed?.kind === 'catalog') {
    resetFlow();
    showStart('games');
  }
}

function runPageProbes() {
  if (!mainWindow) return;
  let url = '';
  try { url = mainWindow.webContents.getURL(); } catch (_) { return; }
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { return; }
  if (!/(^|\.)xbox\.com$/.test(host)) return;
  // Amb una partida en marxa o a la pàgina de codi no es consulta xHome: cada passada és un inici de sessió més
  if (url.includes('/launch/') || url.includes('/auth/device-code')) return;
  for (const script of [consolesProbe, catalogProbe]) {
    if (!script) continue;
    mainWindow.webContents.executeJavaScript(script).catch((e) => {
      console.error('[desktop] Una sonda no s\'ha executat:', e && e.message);
    });
  }
}

async function startRelay() {
  if (relayPort > 0) return relayPort;

  const { createRelay, lanUrls } = await loadRelayModule();
  const viewerPath = findFile(
    path.join(__dirname, 'relay', 'viewer.html'),
    path.join(ROOT, 'relay', 'viewer.html'),
  );
  const viewerHtml = viewerPath
    ? fs.readFileSync(viewerPath, 'utf8')
    : '<h1>Espectador no disponible</h1>';

  relay = createRelay({
    port: RELAY_PORT_DEFAULT,
    name: 'xCloud Català (PC)',
    viewerHtml,
    log: (...args) => console.log('[relay]', ...args),
  });

  relayPort = await relay.listen(RELAY_PORT_DEFAULT);
  const urls = typeof lanUrls === 'function' ? lanUrls(relayPort) : [];
  console.log(`[desktop] Relé actiu — http://127.0.0.1:${relayPort}` +
    (urls.length ? ` — LAN: ${urls.join(', ')}` : ''));
  return relayPort;
}

function stopRelay() {
  try { relay?.close?.(); } catch (_) {}
  relay = null;
  relayPort = 0;
}

// ---------------------------------------------------------------- Preferències (userData/prefs.json)

const prefsPath = () => path.join(app.getPath('userData'), 'prefs.json');

function loadPrefs() {
  try { return JSON.parse(fs.readFileSync(prefsPath(), 'utf8')) || {}; } catch (_) { return {}; }
}

function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify(next));
  } catch (e) { console.error('[desktop] No s\'han pogut desar les preferències:', e && e.message); }
  return next;
}

// ---------------------------------------------------------------- Jugador remot (visor)

const DISCOVERY_PORT = 8788;

/** Adreces IPv4 pròpies (per no llistar el relé d'aquest mateix ordinador) i adreces de difusió. */
function localNetwork() {
  const own = new Set(['127.0.0.1']);
  const broadcasts = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of list || []) {
      if (nic.family !== 'IPv4' || nic.internal) continue;
      own.add(nic.address);
      const ip = nic.address.split('.').map(Number);
      const mask = nic.netmask.split('.').map(Number);
      broadcasts.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
    }
  }
  return { own, broadcasts: [...broadcasts] };
}

/** Mateix protocol que Discovery.kt: difusió UDP «XCC-DISCOVER» i resposta JSON dels relés. */
function scanHosts(timeoutMs = 2000) {
  return new Promise((resolve) => {
    const found = new Map();
    const { own, broadcasts } = localNetwork();
    let socket;
    let timer;
    let finished = false;

    const done = () => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      try { socket?.close(); } catch (_) {}
      resolve([...found.values()]);
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      socket.on('error', done);
      socket.on('message', (data, rinfo) => {
        try {
          const json = JSON.parse(data.toString('utf8'));
          if (json.app !== 'xcloud-catala' || own.has(rinfo.address)) return;
          found.set(rinfo.address, {
            name: String(json.name || rinfo.address).slice(0, 32),
            ip: rinfo.address,
            port: Number.isInteger(json.port) ? json.port : 8787,
            hostOnline: !!json.hostOnline,
          });
        } catch (_) { /* resposta no vàlida */ }
      });
      socket.bind(0, () => {
        try { socket.setBroadcast(true); } catch (_) {}
        const ping = () => {
          const payload = Buffer.from('XCC-DISCOVER');
          for (const target of broadcasts) socket.send(payload, DISCOVERY_PORT, target, () => {});
        };
        ping();
        timer = setInterval(ping, 600); // UDP no és fiable: es repeteix
      });
    } catch (_) {
      return done();
    }
    setTimeout(done, timeoutMs);
  });
}

function showStart(hash) {
  const p = findFile(path.join(__dirname, 'start.html'));
  if (!p) { mainWindow?.loadURL(cloudUrl()); return; }
  mainWindow?.loadFile(p, hash ? { hash } : undefined);
}

function playXcloud(mode) {
  resetFlow();
  mainWindow?.loadURL(mode === 'consoles' ? consolesUrl() : cloudUrl());
}

/** Obre el Núvol: amb catàleg recent, la graella; sense catàleg o amb un de vell, el torna a llegir amb la capa pròpia. */
function openCloud() {
  const prefs = loadPrefs();
  if ((prefs.catalog || []).length && !catalogIsStale(prefs.catalogAt)) { resetFlow(); showStart('games'); return; }
  startCatalogPrep(false);
}

// ---------------------------------------------------------------- Capa visual de connexió (amaga la web oficial)

let managed = null;      // { kind, url, title, timeoutMs, timeoutTitle, timeoutDetail, cssKey, poll, watchdog }
let lastAttempt = null;  // dades per tornar-ho a provar des de la pantalla d'error
let playingFlow = null;  // { url } després d'entrar a la partida (per detectar aturades)
let coverOpen = false;   // s'està mostrant la pantalla d'error pròpia (data URL)

function escapeHtml(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Pàgina pròpia (data URL) amb el mateix aspecte que la pantalla d'inici. Els botons són enllaços #retry / #home. */
function coverDataUrl(title, detail) {
  const css = [
    '*{box-sizing:border-box}',
    'html,body{height:100%;margin:0}',
    "body{display:flex;align-items:center;justify-content:center;padding:24px;color:#fff;font:16px/1.5 'Segoe UI',system-ui,-apple-system,Roboto,Arial,sans-serif;",
    'background:radial-gradient(ellipse at 50% 35%,#0d3b1b 0%,#061a0d 48%,#000 100%)}',
    '.card{width:100%;max-width:560px;text-align:center;padding:30px 22px 24px;background:rgba(10,10,10,.82);box-shadow:inset 0 0 0 1px #262626,0 24px 70px rgba(0,0,0,.55);border-top:4px solid #ffd800}',
    '.ico{width:84px;height:84px;margin:0 auto 18px;border-radius:50%;display:grid;align-items:center;justify-items:center;background:#ffd800;color:#000;font-size:26px;font-weight:900}',
    'h1{margin:0 0 8px;font-size:23px;line-height:1.2;letter-spacing:-.01em}',
    'p{margin:0 auto 22px;max-width:440px;color:#b7c3b7}',
    '.btns{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}',
    '.btn{flex:1 1 200px;display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:14px 20px;border:0;cursor:pointer;text-transform:uppercase;font-family:inherit;font-size:16px;font-weight:800;letter-spacing:.02em;background:rgba(255,255,255,.12);color:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}',
    '.btn.primary{background:#9bf00b;color:#000;box-shadow:none}',
    '.btn:focus-visible{outline:3px solid #fff;outline-offset:3px}',
    '@media (max-width:420px){body{padding:16px}.card{padding:24px 16px 20px}h1{font-size:20px}}',
  ].join('');

  // Botons (no enllaços): Chromium bloqueja navegar el marc principal d'una URL data:, fins i tot a un #hash.
  // Es prem el pont XcatCover (preload → IPC) i, si no hi és, es prova el hash.
  const html = '<!doctype html><html lang="ca"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>xCloud Català</title><style>' + css +
    '</style></head><body><div class="card" role="alertdialog" aria-labelledby="ct" aria-describedby="cd">' +
    '<div class="ico" aria-hidden="true">!</div>' +
    '<h1 id="ct">' + escapeHtml(title) + '</h1><p id="cd">' + escapeHtml(detail) + '</p><div class="btns">' +
    '<button type="button" class="btn primary" id="retry">Torna-ho a provar</button>' +
    '<button type="button" class="btn" id="home">Torna a l\'inici</button></div></div>' +
    '<script>(function(){' +
    'function go(name){try{if(window.XcatCover&&typeof window.XcatCover[name]==="function"){window.XcatCover[name]();return;}}catch(e){}' +
    'location.hash="#"+name;}' +
    'document.getElementById("retry").onclick=function(){go("retry");};' +
    'document.getElementById("home").onclick=function(){go("home");};' +
    'document.addEventListener("keydown",function(e){if(e.key==="Escape"){go("home");}});' +
    'try{document.getElementById("retry").focus();}catch(e){}' +
    '})();</script></body></html>';
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function clearTimers(flow = managed) {
  if (!flow) return;
  if (flow.poll) clearInterval(flow.poll);
  if (flow.watchdog) clearTimeout(flow.watchdog);
  flow.poll = 0;
  flow.watchdog = 0;
}

function resetFlow() {
  clearTimers(managed);
  managed = null;
  playingFlow = null;
  lastAttempt = null;
}

function showErrorCover(title, detail) {
  console.log('[desktop] Pantalla d\'error pròpia:', title);
  clearTimers(managed);
  managed = null;
  playingFlow = null;
  coverOpen = true;
  // Per al diagnòstic (botó «Copiar diagnòstic» de la pantalla d'inici)
  savePrefs({ lastError: { title: String(title || ''), detail: String(detail || ''), at: Date.now() } });
  // Fora del gestor de navegació (did-start-navigation): carregar-hi una adreça nova al mig de l'event fa petar Electron
  const coverUrl = coverDataUrl(title, detail);
  setImmediate(() => {
    if (coverOpen && mainWindow) mainWindow.loadURL(coverUrl);
  });
}

/** Tapa la web oficial amb una capa pròpia mentre l'app fa la gestió. */
function attachCover(flow) {
  if (!flow || managed !== flow || !mainWindow) return;
  const css = 'html{background:#000!important}body>*{visibility:hidden!important}' +
    'body::after{content:' + JSON.stringify(flow.title) + ';position:fixed;top:0;left:0;right:0;bottom:0;' +
    'display:flex;align-items:center;justify-content:center;visibility:visible!important;color:#fff;' +
    'background:radial-gradient(ellipse at 50% 35%,#0d3b1b 0%,#061a0d 48%,#000 100%);' +
    'font:700 22px "Segoe UI",system-ui,Arial,sans-serif;z-index:2147483647}';
  mainWindow.webContents.insertCSS(css).then((key) => {
    if (managed === flow) flow.cssKey = key;
  }).catch(() => {});

  if (flow.kind === 'launch' && !flow.poll) {
    flow.poll = setInterval(async () => {
      if (managed !== flow || !mainWindow) return;
      let playing = false;
      try {
        playing = await mainWindow.webContents.executeJavaScript(
          "(() => { const v = document.querySelector('video'); return !!(v && !v.paused && v.readyState >= 2 && v.videoWidth > 0); })()"
        );
      } catch (_) {}
      if (playing && managed === flow) onPlaying(flow);
    }, 500);
  }

  if (!flow.watchdog) {
    flow.watchdog = setTimeout(() => {
      if (managed !== flow) return;
      // Si el catàleg no arriba a temps, no és un error: es deixa la web del Núvol oberta i es pot jugar igualment
      if (flow.kind === 'catalog') abandonCatalogPrep(flow);
      else showErrorCover(flow.timeoutTitle, flow.timeoutDetail);
    }, flow.timeoutMs);
  }
}

function abandonCatalogPrep(flow) {
  clearTimers(flow);
  if (flow.cssKey && mainWindow) mainWindow.webContents.removeInsertedCSS(flow.cssKey).catch(() => {});
  managed = null;
  coverOpen = false;
  lastAttempt = null;
  // Si ja hi havia un catàleg desat, es mostra (encara que sigui vell) en lloc de deixar la web oberta
  if ((loadPrefs().catalog || []).length) {
    console.log('[desktop] Catàleg no actualitzat a temps: es mostra l\'últim catàleg desat');
    showStart('games');
    return;
  }
  console.log('[desktop] Catàleg no llegit a temps: es deixa la web del Núvol oberta');
}

function onPlaying(flow) {
  clearTimers(flow);
  if (flow.cssKey && mainWindow) {
    mainWindow.webContents.removeInsertedCSS(flow.cssKey).catch(() => {});
  }
  managed = null;
  playingFlow = { url: flow.url };
  console.log('[desktop] Partida en marxa:', flow.url);
}

function startManaged(attempt) {
  if (!mainWindow) return;
  clearTimers(managed);
  managed = null;
  playingFlow = null;
  coverOpen = false;
  lastAttempt = attempt;
  const flow = { ...attempt, cssKey: '', poll: 0, watchdog: 0 };
  managed = flow;
  mainWindow.loadURL(attempt.url);
}

function launchOfficial(url, title, home) {
  startManaged({
    kind: 'launch', url, title, home: home === 'games' ? 'games' : 'consoles', timeoutMs: LAUNCH_TIMEOUT_MS,
    timeoutTitle: "No s'ha pogut connectar",
    timeoutDetail: "La consola no ha respost a temps. Comprova que està encesa (o en espera), que el joc remot està activat i que la sessió d'Xbox és oberta.",
  });
}

function startConsoleLaunch(serverId) {
  const id = String(serverId || '');
  if (!SERVER_ID.test(id)) return { error: 'Identificador de consola no vàlid.' };
  if (!mainWindow) return { error: 'No hi ha cap finestra oberta.' };
  launchOfficial(consoleUrl(id), 'Connectant amb la consola…', 'consoles');
  return { ok: true };
}

function startGameLaunch(slug, productId) {
  const s = String(slug || '');
  const id = String(productId || '');
  if (!GAME_SLUG.test(s) || !GAME_ID.test(id)) return { error: 'Dades del joc no vàlides.' };
  if (!mainWindow) return { error: 'No hi ha cap finestra oberta.' };
  launchOfficial(cloudUrl().replace(/\/+$/, '') + '/launch/' + s + '/' + id, 'Obrint el joc…', 'games');
  return { ok: true };
}

function startConsoleRefresh() {
  if (!mainWindow) return { error: 'No hi ha cap finestra oberta.' };
  startManaged({
    kind: 'refresh', url: consolesUrl(), title: 'Actualitzant les consoles…', home: 'consoles', timeoutMs: REFRESH_TIMEOUT_MS,
    timeoutTitle: "No s'ha pogut actualitzar",
    timeoutDetail: "Xbox no ha respost a temps. Comprova la connexió a internet i que la sessió d'Xbox és oberta.",
  });
  return { ok: true };
}

/** Prepara el catàleg de jocs del Núvol amb la capa pròpia (primera obertura o catàleg vell) i torna a la graella. */
function startCatalogPrep(force) {
  const prefs = loadPrefs();
  const hasCatalog = (prefs.catalog || []).length > 0;
  if (hasCatalog && !force && !catalogIsStale(prefs.catalogAt)) {
    resetFlow();
    showStart('games');
    return { ok: true };
  }
  if (!mainWindow) return { error: 'No hi ha cap finestra oberta.' };
  startManaged({
    kind: 'catalog', url: cloudUrl(), timeoutMs: CATALOG_TIMEOUT_MS, home: 'games',
    title: hasCatalog ? 'Actualitzant el catàleg de jocs…' : 'Preparant el catàleg de jocs…',
    timeoutTitle: "No s'ha pogut llegir el catàleg",
    timeoutDetail: 'Xbox no ha respost a temps. Es torna a obrir la web del Núvol.',
  });
  return { ok: true };
}

/** Si la navegació surt de la pàgina de la partida (llista de consoles, login…), es tracta com una fallada. */
function checkNavigation(url) {
  const fail = navigationFailure(managed, playingFlow, url);
  if (fail) showErrorCover(fail.title, fail.detail);
}

/** Botons de la pantalla d'error: «retry» torna a provar el darrer intent i «home» torna a l'inici. */
function coverAction(action) {
  if (!coverOpen || (action !== 'retry' && action !== 'home')) return false;
  coverOpen = false;
  const attempt = lastAttempt;
  if (action === 'retry' && attempt) startManaged(attempt);
  else {
    // «Torna a l'inici» torna al panell d'on s'havia sortit: la graella (jocs) o les consoles
    const hash = attempt && attempt.home === 'games' ? 'games' : 'consoles';
    resetFlow();
    showStart(hash);
  }
  return true;
}

/** Botons de la pantalla d'error si arriben com a hash (#retry / #home dins de la mateixa pàgina). */
function handleCoverHash(url) {
  const action = coverHashAction(url, coverOpen);
  return action ? coverAction(action) : false;
}

/** Obre el visor (relay/viewer.html) connectat al relé d'un altre dispositiu, igual que ViewerActivity a Android. */
function openViewer({ ip, port, padOnly, name }) {
  if (!/^[A-Za-z0-9.\-]{1,253}$/.test(String(ip || ''))) return { error: 'Adreça no vàlida.' };
  const portNum = Number(port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return { error: 'Port no vàlid.' };

  const viewerPath = findFile(
    path.join(__dirname, 'relay', 'viewer.html'),
    path.join(ROOT, 'relay', 'viewer.html'),
  );
  if (!viewerPath) return { error: 'No s\'ha trobat el visor (relay/viewer.html).' };

  const deviceName = String(name || '').trim().slice(0, 32) || os.hostname().slice(0, 32) || 'PC';
  savePrefs({ deviceName: name ? deviceName : loadPrefs().deviceName, padOnly: !!padOnly });

  mainWindow?.loadFile(viewerPath, {
    query: { host: `${ip}:${portNum}`, auto: '1', padonly: padOnly ? '1' : '0', name: deviceName },
  });
  return { ok: true };
}

/**
 * El visor s'obre des de file:// (context segur: així funciona l'API de mandos) i el relé només accepta espectadors
 * del seu propi origen. Es reescriu l'Origin de la connexió WebSocket (només la que surt d'una pàgina local).
 */
function allowLocalViewerOrigin() {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://*/*'] }, (details, callback) => {
    const headers = { ...details.requestHeaders };
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'origin');
    const origin = key ? headers[key] : undefined;
    if (origin === 'null' || origin === 'file://') {
      try { headers[key] = 'http://' + new URL(details.url).host; } catch (_) {}
    }
    callback({ requestHeaders: headers });
  });
}

// ---------------------------------------------------------------- CSP + injecció document-start

function stripCsp() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    for (const key of Object.keys(headers)) {
      const low = key.toLowerCase();
      if (low === 'content-security-policy' || low === 'content-security-policy-report-only') {
        delete headers[key];
      }
    }
    callback({ responseHeaders: headers });
  });
}

/**
 * La injecció a document-start la fa preload.cjs (webFrame.executeJavaScript, abans del JS de la pàgina).
 * Abans es feia per CDP (webContents.debugger) i es quedava esperant sense resoldre's: loadURL no s'executava mai
 * i la finestra restava negra.
 */

// ---------------------------------------------------------------- Finestra

function appIcon() {
  if (fs.existsSync(ICON_PATH)) {
    return nativeImage.createFromPath(ICON_PATH);
  }
  return undefined;
}

/** Text per al botó «Copiar diagnòstic» de la pantalla d'inici (cap dada personal: noms i estats, no testimonis). */
function diagnosticText() {
  const prefs = loadPrefs();
  let version = '?';
  try { version = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || version; } catch (_) {}
  const at = (ms) => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : null);
  const info = {
    app: 'escriptori (Electron)',
    versio: version,
    electron: process.versions.electron,
    web: webMode() === 'new' ? 'nova (play.xbox.com)' : 'clàssica (xbox.com/play)',
    rele: relayPort ? `actiu al port ${relayPort}` : 'aturat',
    consoles: (prefs.consoles || []).map((c) => ({ nom: c.name, estat: c.state, lectura: at(c.seenAt) })),
    cataleg: (prefs.catalog || []).length + ' jocs' + (prefs.catalogAt ? ' (desat ' + at(prefs.catalogAt) + ')' : ''),
    ultimError: prefs.lastError ? { titol: prefs.lastError.title, detall: prefs.lastError.detail, quan: at(prefs.lastError.at) } : null,
    pantallaInici: prefs.skipStart ? 'amagada' : 'visible',
  };
  return JSON.stringify(info, null, 2);
}

function createWindow() {
  const icon = appIcon();

  // Mida i posició recordades de l'última vegada (ajustades a les pantalles actuals)
  let workAreas = [];
  try { workAreas = screen.getAllDisplays().map((d) => d.workArea); } catch (_) {}
  const bounds = fitWindowBounds(loadPrefs().windowBounds, workAreas);
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: 'xCloud Català',
    backgroundColor: '#0b0b0b',
    icon: icon || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  if (process.platform === 'darwin' && icon) {
    app.dock?.setIcon(icon);
  }
  if (bounds.maximized) mainWindow.maximize();

  mainWindow.setMenuBarVisibility(false);

  // Desa la mida i la posició quan es mou, es redimensiona o es tanca
  let boundsTimer = 0;
  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    const b = mainWindow.getBounds();
    savePrefs({ windowBounds: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: mainWindow.isMaximized() } });
  };
  const scheduleBounds = () => { clearTimeout(boundsTimer); boundsTimer = setTimeout(saveBounds, 400); };
  mainWindow.on('resize', scheduleBounds);
  mainWindow.on('move', scheduleBounds);
  mainWindow.on('close', () => { clearTimeout(boundsTimer); saveBounds(); });

  // Diagnòstic: si la càrrega falla es mostra el motiu en lloc d'una pantalla negra
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    console.error(`[desktop] Ha fallat la càrrega (${code} ${desc}): ${url}`);
    if (isMainFrame && code !== -3) {
      if (managed) {
        const refresh = managed.kind === 'refresh';
        showErrorCover(refresh ? "No s'ha pogut actualitzar" : "No s'ha pogut connectar",
          `Error de xarxa (${code}): ${desc}. Comprova la connexió a internet.`);
        return;
      }
      const html = `<body style="background:#0b0b0b;color:#eee;font:16px Segoe UI,Arial;padding:40px"><h2>No s'ha pogut carregar Xbox Cloud Gaming</h2><p>${desc} (${code})</p><p>${url}</p><p>Comprova la connexió i prem Ctrl+R per tornar-ho a provar.</p></body>`;
      mainWindow?.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    }
  });
  // La web oficial no es veu durant la gestió: es tapa fins que el vídeo ja es reprodueix
  mainWindow.webContents.on('dom-ready', () => {
    if (managed) attachCover(managed);
  });
  mainWindow.webContents.on('did-start-navigation', (_e, url, isInPlace, isMainFrame) => {
    if (!isMainFrame) return;
    if (handleCoverHash(url)) return;
    // Avisa de seguida si la navegació surt de la partida o va al login (no cal esperar que carregui)
    if (!isInPlace) checkNavigation(url);
  });
  mainWindow.webContents.on('did-navigate', (_e, url) => {
    if (handleCoverHash(url)) return;
    checkNavigation(url);
    runPageProbes();
  });
  mainWindow.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (handleCoverHash(url)) return;
    runPageProbes();
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[desktop] El procés de la pàgina ha caigut:', details.reason);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[desktop] Pàgina carregada:', mainWindow?.webContents.getURL());
    // A la web d'Xbox, aprofita la sessió per actualitzar la llista de consoles i el catàleg
    runPageProbes();
    checkNavigation(mainWindow?.webContents.getURL() || '');
  });

  // Log d'errors de pàgina (ajuda a depurar)
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (typeof message === 'string' && (message.includes('[BxC]') || message.includes('[xcat]') || message.includes('Bx') || level >= 2)) {
      console.log(`[page] ${message}`);
    }
    // La sonda no ha trobat sessió: millor dir-ho de seguida que esperar el temps màxim
    if (managed && probeNeedsLogin(message)) {
      showErrorCover('Cal iniciar sessió',
        "Torna a l'inici i inicia sessió des del mòbil amb el codi, o obre la web d'Xbox des del panell de les consoles.");
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    const ok = ['xbox.com', 'microsoft.com', 'live.com', 'microsoftonline.com', 'msauth.net', 'msftauth.net']
      .some((h) => host === h || host.endsWith('.' + h));
    if (!ok) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  // Pantalla d'inici (jugar o unir-se com a jugador remot), tret que s'hagi demanat anar directe a xCloud
  if (process.env.XCAT_SMOKE === '1') {
    showStart();
  } else if (process.env.XCAT_START_URL || loadPrefs().skipStart) {
    mainWindow.loadURL(cloudUrl());
  } else {
    showStart();
  }
}

function buildMenu() {
  const template = [
    {
      label: 'xCloud Català',
      submenu: [
        {
          label: 'Recarrega',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        {
          label: 'Pantalla d\'inici (jugar o unir-me com a jugador remot)',
          accelerator: 'CmdOrCtrl+Shift+H',
          click: () => { savePrefs({ skipStart: false }); showStart(); },
        },
        {
          label: 'Núvol (Game Pass)',
          accelerator: 'CmdOrCtrl+Shift+X',
          click: () => openCloud(),
        },
        {
          label: 'Les meves consoles (llista pròpia)',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => showStart('consoles'),
        },
        {
          label: 'Inicia sessió des del mòbil (codi)',
          accelerator: 'CmdOrCtrl+Shift+L',
          click: () => { resetFlow(); mainWindow?.loadURL(DEVICE_CODE_URL); },
        },
        {
          label: 'Obre les consoles a Xbox',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => playXcloud('consoles'),
        },
        { role: 'togglefullscreen', label: 'Pantalla completa', accelerator: 'F11' },
        { type: 'separator' },
        {
          label: 'Eines de desenvolupament',
          accelerator: 'F12',
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: 'separator' },
        {
          label: 'Estat del relé',
          click: async () => {
            let urls = [];
            try {
              const mod = await loadRelayModule();
              urls = mod.lanUrls?.(relayPort) || [];
            } catch (_) {}
            const msg = relayPort
              ? `Relé actiu al port ${relayPort}\n${urls.join('\n') || ('http://127.0.0.1:' + relayPort)}`
              : 'Relé aturat';
            mainWindow?.webContents.executeJavaScript(`alert(${JSON.stringify(msg)})`);
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Surt' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- IPC

function setupIpc() {
  ipcMain.on('userscript:get', (event) => {
    event.returnValue = userScript;
  });
  ipcMain.on('relay:start', (event) => {
    event.returnValue = relayPort || RELAY_PORT_DEFAULT;
  });

  // Pantalla d'inici (només hi té accés start.html: vegeu preload.cjs)
  ipcMain.handle('hosts:scan', () => scanHosts());
  ipcMain.handle('viewer:join', (_event, opts) => openViewer(opts || {}));
  ipcMain.handle('prefs:get', () => loadPrefs());
  ipcMain.handle('consoles:list', () => loadPrefs().consoles || []);
  ipcMain.on('consoles:save', (_event, json) => {
    try { saveConsoles(typeof json === 'string' ? JSON.parse(json) : json); } catch (_) {}
  });
  ipcMain.handle('consoles:launch', (_event, id) => startConsoleLaunch(id));
  ipcMain.handle('consoles:refresh', () => startConsoleRefresh());
  ipcMain.on('catalog:save', (_event, json) => {
    try { saveCatalog(typeof json === 'string' ? JSON.parse(json) : json); } catch (_) {}
  });
  ipcMain.handle('catalog:list', () => loadPrefs().catalog || []);
  ipcMain.handle('catalog:prepare', (_event, force) => startCatalogPrep(!!force));
  ipcMain.handle('catalog:launch', (_event, slug, id) => startGameLaunch(slug, id));
  ipcMain.handle('prefs:set', (_event, patch) => {
    if (patch && typeof patch === 'object' && 'webMode' in patch) {
      savePrefs({ webMode: normalizeWebMode(patch.webMode) });
    }
    return loadPrefs();
  });
  ipcMain.handle('xcat:diagnostic', () => diagnosticText());
  ipcMain.on('cover:action', (_event, action) => coverAction(String(action || '')));
  ipcMain.handle('xcat:login', () => {
    resetFlow();
    mainWindow?.loadURL(DEVICE_CODE_URL);
    return { ok: true };
  });
  ipcMain.handle('xcloud:play', (_event, opts) => {
    // Compatibilitat: abans l'argument era un booleà («no tornis a mostrar»)
    const o = typeof opts === 'object' && opts ? opts : { skipStart: !!opts };
    savePrefs({ skipStart: !!o.skipStart });
    playXcloud(o.mode);
  });
}

// ---------------------------------------------------------------- Prova de fum real (XCAT_SMOKE=1)
// La llança desktop/test/electron-smoke.mjs contra un servidor local que fa d'xbox.com. Comprova els fluxos
// reals dins d'Electron: actualitzar consoles, preparar el catàleg i els botons #retry/#home de l'error.

function smokeFail(message) {
  const err = new Error(message);
  err.smoke = true;
  return err;
}

function waitFor(check, timeoutMs = 25000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      let value = false;
      try { value = await check(); } catch (_) {}
      if (value) return resolve(true);
      if (Date.now() - start > timeoutMs) return reject(smokeFail('temps exhaurit'));
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function runSmoke() {
  const url = () => { try { return mainWindow?.webContents.getURL() || ''; } catch (_) { return ''; } };
  const ok = (msg) => console.log('[smoke] OK ' + msg);
  try {
    await waitFor(() => /\/start\.html(\?.*)?$/.test(url()));
    ok('pantalla d\'inici carregada');

    // 1. Actualitzar l'estat de les consoles: la sonda desa la llista i es torna al panell
    startConsoleRefresh();
    await waitFor(() => /\/start\.html#consoles$/.test(url()));
    ok('actualitzar les consoles amb la capa pròpia');

    // 2. Núvol sense catàleg: es prepara amb la capa pròpia i torna a la graella
    openCloud();
    await waitFor(() => /\/start\.html#games$/.test(url()));
    if ((loadPrefs().catalog || []).length !== 4) throw smokeFail('el catàleg no s\'ha desat');
    ok('preparar el catàleg del Núvol i obrir la graella');

    // 3. Llançament que torna a la llista de consoles: error propi i «Torna-ho a provar» (la segona vegada arrenca)
    startConsoleLaunch('FD0011223344556');
    await waitFor(() => url().startsWith('data:') && coverOpen);
    ok('pantalla d\'error pròpia en un llançament fallit');
    await mainWindow.webContents.executeJavaScript("document.getElementById('retry').click()");
    await waitFor(() => url().includes('/play/consoles/launch/FD0011223344556'));
    await waitFor(() => managed === null && !!playingFlow);
    ok('botó «Torna-ho a provar»: la partida arrenca i la capa es retira');

    // 4. Error propi i «Torna a l'inici» (torna al panell d'on s'havia sortit)
    startConsoleLaunch('FD00HOMETEST');
    await waitFor(() => url().startsWith('data:') && coverOpen);
    await mainWindow.webContents.executeJavaScript("document.getElementById('home').click()");
    await waitFor(() => /\/start\.html#consoles$/.test(url()));
    ok('botó «Torna a l\'inici» des d\'una consola: panell de consoles');

    startGameLaunch('halo-infinite', '9NBLGGH4R0GS');
    await waitFor(() => url().startsWith('data:') && coverOpen);
    await mainWindow.webContents.executeJavaScript("document.getElementById('home').click()");
    await waitFor(() => /\/start\.html#games$/.test(url()));
    ok('botó «Torna a l\'inici» des d\'un joc: graella de jocs');

    // 5. Catàleg vell (més d'un dia): el Núvol el torna a llegir amb la capa pròpia
    savePrefs({ catalogAt: Date.now() - 25 * 60 * 60 * 1000 });
    openCloud();
    await waitFor(() => url() === cloudUrl());
    await waitFor(() => /\/start\.html#games$/.test(url()));
    ok('catàleg vell: es renova sol i torna a la graella');

    console.log('[smoke] TOT OK');
    resetFlow();
    app.exit(0);
  } catch (e) {
    console.error('[smoke] FALLA:', (e && e.message) || e, '· adreça:', url());
    app.exit(1);
  }
}

// ---------------------------------------------------------------- Arrencada

if (process.env.XCAT_NO_GPU) app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    // Diagnòstic: si «video_encode» no diu «enabled», el relé codifica amb la CPU (vegeu chrome://gpu)
    console.log('[desktop] Estat de la GPU:', JSON.stringify(app.getGPUFeatureStatus()));
  } catch (e) {}
  // UA sense «Electron/x»: xbox.com no ha de veure un navegador desconegut
  session.defaultSession.setUserAgent(app.userAgentFallback.replace(/\s(Electron|xcloud-catala-desktop)\/\S+/g, ''));
  userScript = loadUserScript();
  consolesProbe = loadProbe('consoles-probe.js');
  catalogProbe = loadProbe('catalog-probe.js');
  setupIpc();
  stripCsp();
  allowLocalViewerOrigin();
  buildMenu();

  try {
    await startRelay();
  } catch (e) {
    console.error('[desktop] No s\'ha pogut engegar el relé:', e);
  }

  createWindow();
  if (process.env.XCAT_SMOKE === '1') runSmoke();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopRelay();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => stopRelay());
