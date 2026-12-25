/**
 * Lògica pura de la capa visual del PC (sense Electron): es pot provar amb `node --test`.
 * Decideix quan una navegació és un error propi i què fan els botons de la pantalla d'error.
 */

export const LAUNCH_TIMEOUT_MS = 45000;
export const REFRESH_TIMEOUT_MS = 30000;
export const CATALOG_TIMEOUT_MS = 30000;
/** El catàleg de jocs es renova sol passat aquest temps. */
export const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Les dues webs d'xCloud: la clàssica (xbox.com/play) i la nova (play.xbox.com). */
export const WEB_MODES = {
  classic: { cloud: 'https://www.xbox.com/play', consoles: 'https://www.xbox.com/play/consoles' },
  new: { cloud: 'https://play.xbox.com/', consoles: 'https://play.xbox.com/remoteplay' },
};

export function normalizeWebMode(mode) {
  return mode === 'new' ? 'new' : 'classic';
}

export function webUrls(mode) {
  return WEB_MODES[normalizeWebMode(mode)];
}

/** El catàleg desat és vell (o no té data): cal tornar-lo a llegir. */
export function catalogIsStale(catalogAt, now = Date.now()) {
  const at = Number(catalogAt) || 0;
  return !at || now - at > CATALOG_MAX_AGE_MS;
}

/** Mida mínima, mida per defecte i ajust de la finestra del PC a les pantalles disponibles. */
export const WINDOW_MIN = { width: 900, height: 600 };
export const WINDOW_DEFAULT = { width: 1280, height: 800 };

export function fitWindowBounds(saved, workAreas = []) {
  const area = workAreas[0] || null;
  const maxW = area ? area.width : 100000;
  const maxH = area ? area.height : 100000;
  let width = Number(saved && saved.width) || WINDOW_DEFAULT.width;
  let height = Number(saved && saved.height) || WINDOW_DEFAULT.height;
  width = Math.min(Math.max(width, Math.min(WINDOW_MIN.width, maxW)), maxW);
  height = Math.min(Math.max(height, Math.min(WINDOW_MIN.height, maxH)), maxH);
  const out = { width: Math.round(width), height: Math.round(height), maximized: !!(saved && saved.maximized) };
  // La posició només es recupera si la finestra cau dins d'algun monitor (almenys 60 px visibles)
  const x = Number(saved && saved.x);
  const y = Number(saved && saved.y);
  if (saved && Number.isFinite(x) && Number.isFinite(y)) {
    const visible = workAreas.some((a) => x + width > a.x + 60 && x < a.x + a.width - 60 &&
      y + height > a.y + 60 && y < a.y + a.height - 60);
    if (visible) { out.x = Math.round(x); out.y = Math.round(y); }
  }
  return out;
}

export function isXboxHost(url) {
  try { return /(^|\.)xbox\.com$/.test(new URL(url).hostname); } catch (_) { return false; }
}

export function isAuthHost(host) {
  return /(^|\.)(live\.com|microsoftonline\.com|msauth\.net|msftauth\.net)$/.test(host);
}

/** Acció dels botons de la pantalla d'error (`#retry` / `#home`), només en una pàgina d'error pròpia oberta. */
export function coverHashAction(url, coverOpen) {
  if (!coverOpen || typeof url !== 'string' || !url.startsWith('data:')) return '';
  if (url.endsWith('#retry')) return 'retry';
  if (url.endsWith('#home')) return 'home';
  return '';
}

const LOGIN_DETAIL = "Torna a l'inici i inicia sessió des del mòbil amb el codi, o obre la web d'Xbox des del panell de les consoles.";

/**
 * Si la navegació surt de la pàgina de la partida (llista de consoles, login…), retorna el títol i el detall de
 * l'error propi. Si no, retorna null.
 *   managed:     { kind: 'launch' | 'refresh' | 'catalog' } mentre l'app fa la gestió
 *   playingFlow: { url } després d'entrar a la partida
 */
export function navigationFailure(managed, playingFlow, url) {
  if (!url || url.startsWith('data:') || url === 'about:blank') return null;
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { return null; }

  if (managed && isAuthHost(host)) {
    return { title: 'Cal iniciar sessió', detail: LOGIN_DETAIL };
  }
  if (managed) {
    if (managed.kind === 'launch' && isXboxHost(url) && !url.includes('/launch/')) {
      return {
        title: "No s'ha pogut connectar",
        detail: "Xbox ha tornat a una altra pàgina en lloc d'obrir la partida. Comprova que la consola està encesa (o en espera) i que el joc remot està activat.",
      };
    }
    return null;
  }
  if (playingFlow && isXboxHost(url) && !url.includes('/launch/')) {
    return {
      title: "La partida s'ha aturat",
      detail: "La connexió amb la consola s'ha tancat. Pots tornar-ho a provar o tornar a l'inici.",
    };
  }
  return null;
}

/** Missatge de la sonda que diu que no hi ha sessió: amb una gestió en marxa, cal iniciar sessió. */
export function probeNeedsLogin(message) {
  return typeof message === 'string' && message.includes('[xcat] sonda: sense testimoni de sessió');
}

export { LOGIN_DETAIL };
