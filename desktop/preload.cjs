/**
 * Preload (s'executa abans del JS de la pàgina):
 *  1. Injecta l'userscript al món principal (equivalent a @run-at document-start).
 *  2. Exposa només el port del relé local integrat (XcatDesktop).
 *
 * IMPORTANT: no s'exposa "AppInterface". L'script l'interpreta com "som dins l'app d'Android" i activa
 * captura de ratolí per pont, servidor de punter (ws://localhost:9269)... que a l'escriptori no existeixen.
 */
const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('XcatDesktop', {
  /** Retorna el port del relé local (el de main.mjs). */
  startRelayServer() {
    return ipcRenderer.sendSync('relay:start');
  },
  /** Ho crida la sonda de consoles (desktop/consoles-probe.js) des de la pàgina d'Xbox. */
  saveConsoles(list) {
    ipcRenderer.send('consoles:save', typeof list === 'string' ? list : JSON.stringify(list));
  },
  /** Ho crida la sonda del catàleg (desktop/catalog-probe.js) des de la pàgina d'Xbox. */
  saveCatalog(list) {
    ipcRenderer.send('catalog:save', typeof list === 'string' ? list : JSON.stringify(list));
  },
});

// Pantalla d'error pròpia (data URL): els botons «Torna-ho a provar» i «Torna a l'inici»
contextBridge.exposeInMainWorld('XcatCover', {
  retry: () => ipcRenderer.send('cover:action', 'retry'),
  home: () => ipcRenderer.send('cover:action', 'home'),
});

// Pantalla d'inici (start.html, local): només ella pot cercar partides i obrir el visor
if (location.protocol === 'file:' && /\/start\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('XcatStart', {
    scan: () => ipcRenderer.invoke('hosts:scan'),
    join: (opts) => ipcRenderer.invoke('viewer:join', opts),
    play: (mode, skipNextTime) => ipcRenderer.invoke('xcloud:play', { mode: mode === 'consoles' ? 'consoles' : 'cloud', skipStart: !!skipNextTime }),
    consoles: () => ipcRenderer.invoke('consoles:list'),
    launchConsole: (id) => ipcRenderer.invoke('consoles:launch', id),
    refreshConsoles: () => ipcRenderer.invoke('consoles:refresh'),
    catalog: () => ipcRenderer.invoke('catalog:list'),
    prepareCatalog: (force) => ipcRenderer.invoke('catalog:prepare', !!force),
    launchGame: (slug, id) => ipcRenderer.invoke('catalog:launch', slug, id),
    login: () => ipcRenderer.invoke('xcat:login'),
    getPrefs: () => ipcRenderer.invoke('prefs:get'),
    setWebMode: (mode) => ipcRenderer.invoke('prefs:set', { webMode: mode === 'new' ? 'new' : 'classic' }),
    diagnostic: () => ipcRenderer.invoke('xcat:diagnostic'),
  });
}

function inject() {
  try {
    const code = ipcRenderer.sendSync('userscript:get');
    if (code) {
      webFrame.executeJavaScript(code).catch((e) => console.error('[desktop] Error de l\'script:', e && e.message));
    }
  } catch (e) {
    console.error('[desktop] No s\'ha pogut injectar l\'script:', e && e.message);
  }
}

// Només a pàgines web d'Xbox (http/https, port estàndard): mai a file:, data: ni al servidor de les proves.
if (/^https?:$/.test(location.protocol) && !location.port && (/(^|\.)xbox\.com$/.test(location.hostname) || process.env.XCAT_START_URL)) {
  // Quan el preload s'executa encara no existeix <html>, i l'script necessita document.documentElement (com amb
  // Tampermonkey a document-start). L'observador salta just quan es crea, abans que s'executi cap script de la pàgina.
  if (document.documentElement) {
    inject();
  } else {
    const observer = new MutationObserver(() => {
      if (document.documentElement) {
        observer.disconnect();
        inject();
      }
    });
    observer.observe(document, { childList: true });
  }
}
