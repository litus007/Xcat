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

import { app, BrowserWindow, ipcMain, session, shell, Menu, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import dgram from 'node:dgram';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RELAY_PORT_DEFAULT = 8787;
const START_URL = process.env.XCAT_START_URL || 'https://www.xbox.com/play';
// Llista de consoles vinculades / joc remot (xbox.com hi redirigeix a play.xbox.com/remoteplay)
const CONSOLES_URL = process.env.XCAT_CONSOLES_URL || 'https://www.xbox.com/play/consoles';
// Connexió directa a una consola concreta (el que fa servir el panell «Les meves consoles»)
const consoleUrl = (serverId) => `${CONSOLES_URL}/launch/${serverId}`;
// Inici de sessió amb codi: la pàgina oficial mostra un codi i un QR (www.xbox.com/tvsetup) i s'aprova des del mòbil
const DEVICE_CODE_URL = process.env.XCAT_DEVICE_CODE_URL || 'https://play.xbox.com/auth/device-code';
const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONSOLES_PROBE_PATH = path.join(__dirname, 'consoles-probe.js');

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

let mainWindow = null;
let relay = null;
let relayPort = 0;
let userScript = '';
let consolesProbe = '';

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
 * Sonda de consoles (consoles-probe.js): s'executa dins de la pàgina d'Xbox, que és l'única que té el testimoni
 * de sessió. Desa el nom i l'estat de cada consola a les preferències, i el panell «Les meves consoles» els llegeix.
 */
function loadConsolesProbe() {
  try {
    return fs.readFileSync(CONSOLES_PROBE_PATH, 'utf8');
  } catch (e) {
    console.error('[desktop] No s\'ha pogut llegir consoles-probe.js:', e && e.message);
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
  })).filter((c) => SERVER_ID.test(c.id));
  if (!clean.length) return;
  savePrefs({ consoles: clean });
  console.log(`[desktop] Consoles desades: ${clean.map((c) => c.name).join(', ')}`);
}

function refreshConsolesFromPage() {
  if (!mainWindow || !consolesProbe) return;
  let url = '';
  try { url = mainWindow.webContents.getURL(); } catch (_) { return; }
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { return; }
  if (!/(^|\.)xbox\.com$/.test(host)) return;
  // Amb una partida en marxa no es consulta xHome: la sonda no hi fa res i cada consulta és un inici de sessió més
  if (url.includes('/launch/')) return;
  console.log('[desktop] Sonda de consoles a', url);
  mainWindow.webContents.executeJavaScript(consolesProbe).catch((e) => {
    console.error('[desktop] La sonda de consoles no s\'ha executat:', e && e.message);
  });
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
  if (!p) { mainWindow?.loadURL(START_URL); return; }
  mainWindow?.loadFile(p, hash ? { hash } : undefined);
}

function playXcloud(mode) {
  mainWindow?.loadURL(mode === 'consoles' ? CONSOLES_URL : START_URL);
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

function createWindow() {
  const icon = appIcon();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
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

  mainWindow.setMenuBarVisibility(false);

  // Diagnòstic: si la càrrega falla es mostra el motiu en lloc d'una pantalla negra
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    console.error(`[desktop] Ha fallat la càrrega (${code} ${desc}): ${url}`);
    if (isMainFrame && code !== -3) {
      const html = `<body style="background:#0b0b0b;color:#eee;font:16px Segoe UI,Arial;padding:40px"><h2>No s'ha pogut carregar Xbox Cloud Gaming</h2><p>${desc} (${code})</p><p>${url}</p><p>Comprova la connexió i prem Ctrl+R per tornar-ho a provar.</p></body>`;
      mainWindow?.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[desktop] El procés de la pàgina ha caigut:', details.reason);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[desktop] Pàgina carregada:', mainWindow?.webContents.getURL());
    // A la web d'Xbox, aprofita la sessió per actualitzar la llista de consoles de la pantalla d'inici
    refreshConsolesFromPage();
  });
  // La web d'Xbox és una SPA: sense això, anar a «Consoles» sense recarregar no actualitza mai la llista
  mainWindow.webContents.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
    if (isMainFrame) refreshConsolesFromPage();
  });

  // Log d'errors de pàgina (ajuda a depurar)
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (typeof message === 'string' && (message.includes('[BxC]') || message.includes('[xcat]') || message.includes('Bx') || level >= 2)) {
      console.log(`[page] ${message}`);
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
  if (process.env.XCAT_START_URL || loadPrefs().skipStart) {
    mainWindow.loadURL(START_URL);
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
          click: () => playXcloud('cloud'),
        },
        {
          label: 'Les meves consoles (llista pròpia)',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => showStart('consoles'),
        },
        {
          label: 'Inicia sessió des del mòbil (codi)',
          accelerator: 'CmdOrCtrl+Shift+L',
          click: () => { mainWindow?.loadURL(DEVICE_CODE_URL); },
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
  ipcMain.handle('consoles:launch', (_event, id) => {
    const serverId = String(id || '');
    if (!SERVER_ID.test(serverId)) return { error: 'Identificador de consola no vàlid.' };
    mainWindow?.loadURL(consoleUrl(serverId));
    return { ok: true };
  });
  ipcMain.handle('xcat:login', () => {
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
  consolesProbe = loadConsolesProbe();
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

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopRelay();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => stopRelay());
