/**
 * Preload: exposa un AppInterface mínim perquè l'script tracti l'escriptori
 * com l'app Android (relé integrat, sense demanar bun relay/relay.mjs).
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('AppInterface', {
  /** Engega (o retorna) el port del relé local. */
  startRelayServer() {
    return ipcRenderer.sendSync('relay:start');
  },

  stopRelayServer() {
    ipcRenderer.send('relay:stop');
  },

  // Stubs: a l'escriptori no calen, però l'script les pot cridar
  startPointerServer() { return 0; },
  requestPointerCapture() {},
  releasePointerCapture() {},
  vibrate() {},
  saveScreenshot() { return false; },
  createShortcut() {},
  createConsoleShortcut() {},
  openTrueAchievementsLink(_o, _t, _i) {
    ipcRenderer.send('shell:open', 'https://www.trueachievements.com/');
  },
  openAppSettings() {},
  closeApp() { ipcRenderer.send('app:quit'); },
  getDeepLinkData() { return '{}'; },
  downloadWallpapers() {},
  updateLatestScript() {},
  onEvent() {},
  onEventBus() {},
  runShortcut() {},
});
