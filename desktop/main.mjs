/**
 * xCloud Català — app d'escriptori
 *
 * 1. Engega el relé de xarxa local (el mateix que relay/relay.mjs)
 * 2. Obre xbox.com/play en una finestra Electron
 * 3. Injecta l'script a document-start (com l'APK) via CDP
 *
 * Ús (des de la carpeta desktop/):
 *   # abans: bun build.ts  (des de l'arrel)
 *   npm install && npm start
 */

import { app, BrowserWindow, ipcMain, session, shell, Menu, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RELAY_PORT_DEFAULT = 8787;
const START_URL = process.env.XCAT_START_URL || 'https://www.xbox.com/play';
const ICON_PATH = path.join(__dirname, 'icon.png');

let mainWindow = null;
let relay = null;
let relayPort = 0;
let userScript = '';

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
  });

  // Log d'errors de pàgina (ajuda a depurar)
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (typeof message === 'string' && (message.includes('[BxC]') || message.includes('Bx') || level >= 2)) {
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

  mainWindow.loadURL(START_URL);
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
}

// ---------------------------------------------------------------- Arrencada

if (process.env.XCAT_NO_GPU) app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  // UA sense «Electron/x»: xbox.com no ha de veure un navegador desconegut
  session.defaultSession.setUserAgent(app.userAgentFallback.replace(/\s(Electron|xcloud-catala-desktop)\/\S+/g, ''));
  userScript = loadUserScript();
  setupIpc();
  stripCsp();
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
