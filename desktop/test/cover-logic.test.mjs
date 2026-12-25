import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isXboxHost, coverHashAction, navigationFailure, probeNeedsLogin, LOGIN_DETAIL,
  LAUNCH_TIMEOUT_MS, REFRESH_TIMEOUT_MS, CATALOG_TIMEOUT_MS,
  CATALOG_MAX_AGE_MS, WEB_MODES, normalizeWebMode, webUrls, catalogIsStale,
  fitWindowBounds, WINDOW_MIN, WINDOW_DEFAULT,
} from '../cover-logic.mjs';

const DATA_COVER = 'data:text/html;charset=utf-8,%3Chtml%3E%3C%2Fhtml%3E';

test('botons de la pantalla d\'error (#retry / #home)', () => {
  assert.equal(coverHashAction(DATA_COVER + '#retry', true), 'retry');
  assert.equal(coverHashAction(DATA_COVER + '#home', true), 'home');
  assert.equal(coverHashAction(DATA_COVER, true), '');
  assert.equal(coverHashAction(DATA_COVER + '#other', true), '');
  // Amb la capa tancada no es fa res (evita dobles accions)
  assert.equal(coverHashAction(DATA_COVER + '#retry', false), '');
  // Un enllaç normal de la web no és cap acció de la capa
  assert.equal(coverHashAction('https://www.xbox.com/play#retry', true), '');
  assert.equal(coverHashAction(null, true), '');
});

test('navegació durant un llançament: login, tornada a la llista i pàgina de la partida', () => {
  const launch = { kind: 'launch' };
  assert.deepEqual(navigationFailure(launch, null, 'https://login.live.com/oauth20_authorize'),
    { title: 'Cal iniciar sessió', detail: LOGIN_DETAIL });
  assert.equal(navigationFailure(launch, null, 'https://www.xbox.com/play/consoles').title, "No s'ha pogut connectar");
  assert.equal(navigationFailure(launch, null, 'https://www.xbox.com/play/launch/halo-infinite/ABC123'), null);
  assert.equal(navigationFailure(launch, null, DATA_COVER), null);
  assert.equal(navigationFailure(launch, null, 'about:blank'), null);
});

test('navegació durant actualització i preparació del catàleg', () => {
  const refresh = { kind: 'refresh' };
  const catalog = { kind: 'catalog' };
  // El login és error en qualsevol gestió
  assert.equal(navigationFailure(refresh, null, 'https://login.microsoftonline.com/common').title, 'Cal iniciar sessió');
  assert.equal(navigationFailure(catalog, null, 'https://msauth.net/x').title, 'Cal iniciar sessió');
  // Tornar a una altra pàgina d'Xbox només és error en un llançament
  assert.equal(navigationFailure(refresh, null, 'https://www.xbox.com/play'), null);
  assert.equal(navigationFailure(catalog, null, 'https://www.xbox.com/play'), null);
  // Un altre host no és cap error de navegació
  assert.equal(navigationFailure(refresh, null, 'https://example.com/'), null);
});

test('partida aturada: sortir de /launch/ després de jugar', () => {
  const playing = { url: 'https://www.xbox.com/play/launch/halo-infinite/ABC123' };
  assert.equal(navigationFailure(null, playing, 'https://www.xbox.com/play').title, "La partida s'ha aturat");
  assert.equal(navigationFailure(null, playing, 'https://www.xbox.com/play/launch/halo-infinite/ABC123'), null);
  assert.equal(navigationFailure(null, null, 'https://www.xbox.com/play'), null);
});

test('missatge de la sonda sense sessió', () => {
  assert.equal(probeNeedsLogin('[xcat] sonda: sense testimoni de sessió a www.xbox.com'), true);
  assert.equal(probeNeedsLogin('[xcat] sonda: 2 consoles desades (escriptori)'), false);
  assert.equal(probeNeedsLogin(null), false);
});

test('hosts d\'Xbox', () => {
  assert.equal(isXboxHost('https://www.xbox.com/play/consoles'), true);
  assert.equal(isXboxHost('https://play.xbox.com/play'), true);
  assert.equal(isXboxHost('https://xbox.com.evil.example/'), false);
  assert.equal(isXboxHost('no és una adreça'), false);
});

test('temps màxim raonables i ordenats', () => {
  assert.equal(LAUNCH_TIMEOUT_MS, 45000);
  assert.equal(REFRESH_TIMEOUT_MS, 30000);
  assert.equal(CATALOG_TIMEOUT_MS, 30000);
});

test('web clàssica i web nova', () => {
  assert.equal(normalizeWebMode('new'), 'new');
  assert.equal(normalizeWebMode('classic'), 'classic');
  assert.equal(normalizeWebMode('altra cosa'), 'classic');
  assert.equal(normalizeWebMode(undefined), 'classic');
  assert.deepEqual(webUrls('classic'), WEB_MODES.classic);
  assert.equal(webUrls('classic').cloud, 'https://www.xbox.com/play');
  assert.equal(webUrls('classic').consoles, 'https://www.xbox.com/play/consoles');
  assert.equal(webUrls('new').cloud, 'https://play.xbox.com/');
  assert.equal(webUrls('new').consoles, 'https://play.xbox.com/remoteplay');
});

test('mida i posició de la finestra del PC', () => {
  const screen = [{ x: 0, y: 0, width: 1920, height: 1080 }];
  // Sense dades desades: mida per defecte i centrada
  assert.deepEqual(fitWindowBounds(undefined, screen), { width: WINDOW_DEFAULT.width, height: WINDOW_DEFAULT.height, maximized: false });
  // Dins de la pantalla: es recupera tota la geometria
  assert.deepEqual(fitWindowBounds({ x: 100, y: 80, width: 1400, height: 900 }, screen),
    { x: 100, y: 80, width: 1400, height: 900, maximized: false });
  // D'una pantalla que ja no hi és: no es posiciona fora de vista
  const other = fitWindowBounds({ x: 5000, y: 5000, width: 1200, height: 700 }, screen);
  assert.equal(other.x, undefined);
  assert.equal(other.y, undefined);
  // Massa petita o massa gran: s'ajusta als límits
  const small = fitWindowBounds({ width: 300, height: 200 }, screen);
  assert.deepEqual({ w: small.width, h: small.height }, { w: WINDOW_MIN.width, h: WINDOW_MIN.height });
  const big = fitWindowBounds({ width: 5000, height: 4000 }, screen);
  assert.deepEqual({ w: big.width, h: big.height }, { w: 1920, h: 1080 });
  // Maximitzada
  assert.equal(fitWindowBounds({ width: 1200, height: 700, maximized: true }, screen).maximized, true);
});

test('el catàleg es renova passat un dia', () => {
  const now = 10_000_000_000;
  assert.equal(CATALOG_MAX_AGE_MS, 24 * 60 * 60 * 1000);
  assert.equal(catalogIsStale(0, now), true);
  assert.equal(catalogIsStale(undefined, now), true);
  assert.equal(catalogIsStale(now - 1000, now), false);
  assert.equal(catalogIsStale(now - CATALOG_MAX_AGE_MS, now), false);
  assert.equal(catalogIsStale(now - CATALOG_MAX_AGE_MS - 1, now), true);
});
