/**
 * xCloud Català — app d'escriptori
 *
 * 1. Engega el relé de xarxa local (el mateix que relay/relay.mjs)
 * 2. Obre xbox.com/play en una finestra Electron
 * 3. Injecta l'script a document-start (com l'APK) via CDP
 *
 * Ús (des de la carpeta desktop/):
 *   # abans: bun build.ts --version 1.0.0  (des de l'arrel)
 *   npm install && npm start
 */

import { app, BrowserWindow, ipcMain, session, shell, Menu, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RELAY_PORT_DEFAULT = 8787;
const START_URL = 'https://www.xbox.com/play';
const ICON_PATH = path.join(__dirname, 'icon.png');

let mainWindow = null;
let relay = null;
let relayPort = 0;
let userScript = '';
let earlyInjectionReady = false;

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
    console.error('[desktop] Compila abans des de l\'arrel:  bun build.ts --version 1.0.0');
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
 * Equivalent a WebViewCompat.addDocumentStartJavaScript / @run-at document-start.
 * Registra l'script perquè s'executi a CADA document nou abans del JS de la pàgina.
 */
async function setupEarlyInjection(webContents) {
  if (!userScript) {
    console.warn('[desktop] Sense script: no es fa injecció');
    return;
  }

  try {
    if (!webContents.debugger.isAttached()) {
      webContents.debugger.attach('1.3');
    }
    await webContents.debugger.sendCommand('Page.enable');
    await webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: userScript,
      runImmediately: true,
    });
    earlyInjectionReady = true;
    console.log('[desktop] Injecció document-start registrada (CDP)');
  } catch (e) {
    console.error('[desktop] CDP no disponible, es farà servir fallback dom-ready:', e.message);
    earlyInjectionReady = false;
  }
}

/** Fallback si CDP falla: injecta quan el DOM és a punt (més tard, però millor que res). */
async function injectFallback(webContents) {
  if (!userScript || earlyInjectionReady) return;
  const url = webContents.getURL();
  if (!url.includes('xbox.com')) return;
  try {
    await webContents.executeJavaScript(userScript, true);
    console.log('[desktop] Script injectat (fallback) a', url);
  } catch (e) {
    console.error('[desktop] Error injectant (fallback):', e.message);
  }
}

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

  // Registra la injecció ABANS de carregar la URL
  mainWindow.webContents.on('did-attach-webview', () => {});

  // Fallback per si CDP no ha funcionat
  mainWindow.webContents.on('dom-ready', () => {
    injectFallback(mainWindow.webContents);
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

  // setupEarlyInjection és async: cal esperar abans de loadURL
  setupEarlyInjection(mainWindow.webContents).then(() => {
    mainWindow.loadURL(START_URL);
  });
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
        {
          label: 'Reinjecta l\'script',
          click: async () => {
            if (!mainWindow || !userScript) return;
            try {
              await mainWindow.webContents.executeJavaScript(userScript, true);
              console.log('[desktop] Reinjecció manual OK');
            } catch (e) {
              console.error('[desktop] Reinjecció fallida:', e.message);
            }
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
  ipcMain.on('relay:start', (event) => {
    event.returnValue = relayPort || RELAY_PORT_DEFAULT;
  });
  ipcMain.on('relay:stop', () => {});
  ipcMain.on('shell:open', (_e, url) => {
    if (typeof url === 'string' && /^https?:/i.test(url)) shell.openExternal(url);
  });
  ipcMain.on('app:quit', () => app.quit());
}

// ---------------------------------------------------------------- Arrencada

app.whenReady().then(async () => {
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
