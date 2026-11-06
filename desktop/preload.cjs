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
});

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

if (/(^|\.)xbox\.com$/.test(location.hostname) || process.env.XCAT_START_URL) {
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
