import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const consolesSrc = fs.readFileSync(path.join(root, 'desktop', 'consoles-probe.js'), 'utf8');
const catalogSrc = fs.readFileSync(path.join(root, 'desktop', 'catalog-probe.js'), 'utf8');

/** Executa la sonda de consoles en un entorn simulat (sense navegador). */
function runConsoles({ storage = {}, desktop = true } = {}) {
  const store = { ...storage };
  const saved = [];
  let exported = null;
  const localStorage = {
    get length() { return Object.keys(store).length; },
    key: (i) => Object.keys(store)[i],
    getItem: (k) => (k in store ? store[k] : null),
  };
  const window = { __xcatProbeExports: (api) => { exported = api; } };
  if (desktop) window.XcatDesktop = { saveConsoles: (json) => saved.push(JSON.parse(json)) };
  vm.runInNewContext(consolesSrc, {
    window, localStorage,
    location: { host: 'www.xbox.com' },
    console: { log() {} },
    setTimeout: () => 0,
  });
  return { exported, saved };
}

function runCatalog(anchors = []) {
  const saved = [];
  let exported = null;
  const fakeLink = (href, title) => ({
    getAttribute: (name) => (name === 'href' ? href : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    textContent: title || '',
  });
  const document = {
    querySelectorAll: (sel) => (sel === 'a[href]' ? anchors.map((a) => fakeLink(a.href, a.title)) : []),
  };
  const window = {
    __xcatProbeCatalogExports: (api) => { exported = api; },
    XcatDesktop: { saveCatalog: (json) => saved.push(JSON.parse(json)) },
  };
  vm.runInNewContext(catalogSrc, {
    window, document,
    location: { href: 'https://www.xbox.com/play', pathname: '/play' },
    console: { log() {} },
    setTimeout: () => 0,
    URL,
  });
  return { exported, saved };
}

test('sonda de consoles: estats reals i desconeguts', () => {
  const { exported } = runConsoles();
  const { cleanState } = exported;
  assert.equal(cleanState('On'), 'On');
  assert.equal(cleanState('ConnectedStandby'), 'ConnectedStandby');
  assert.equal(cleanState('offline'), 'Off');
  assert.equal(cleanState('standby'), 'ConnectedStandby');
  assert.equal(cleanState('Active'), 'On');
  assert.equal(cleanState('On but actually something else'), 'Unknown');
  assert.equal(cleanState(''), 'Unknown');
  assert.equal(cleanState(null), 'Unknown');
});

test('sonda de consoles: desa la llista amb l\'hora de lectura i ignora lectures buides', () => {
  const { exported, saved } = runConsoles();
  const { report } = exported;
  const before = Date.now();
  const ok = report([
    { serverId: 'FD0011223344556', deviceName: 'Xbox del menjador', powerState: 'On', consoleType: 'XboxSeriesX' },
    { serverId: 'FD00AABBCCDDEEF', powerState: 'ConnectedStandby' },
    { deviceName: 'Sense identificador', powerState: 'On' },
  ]);
  assert.equal(ok, true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].length, 2);
  assert.deepEqual(
    { id: saved[0][0].id, name: saved[0][0].name, state: saved[0][0].state, type: saved[0][0].type },
    { id: 'FD0011223344556', name: 'Xbox del menjador', state: 'On', type: 'XboxSeriesX' },
  );
  // Sense nom posa «Consola»; l'estat vàlid es conserva
  assert.equal(saved[0][1].name, 'Consola');
  assert.equal(saved[0][1].state, 'ConnectedStandby');
  assert.ok(saved[0][0].seenAt >= before && saved[0][0].seenAt <= Date.now());
  // Una lectura buida no esborra la llista anterior
  assert.equal(report([]), false);
  assert.equal(saved.length, 1);
});

test('sonda de consoles: sense pont no es desa res', () => {
  const { exported, saved } = runConsoles({ desktop: false });
  assert.equal(exported.report([{ serverId: 'FD0011223344556', powerState: 'On' }]), false);
  assert.equal(saved.length, 0);
});

test('sonda de consoles: testimoni GSSV del localStorage', () => {
  const direct = JSON.stringify({ tokens: { 'http://gssv.xboxlive.com/': { token: 'TOKEN-DIRECTE' } } });
  assert.equal(runConsoles({ storage: { xboxcom_xbl_user_info: direct } }).exported.gssvToken(), 'TOKEN-DIRECTE');

  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = new Date(Date.now() - 3600_000).toISOString();
  const auth = (expiration) => JSON.stringify({
    tokens: [{ relyingParty: 'http://gssv.xboxlive.com/', tokenData: { token: 'TOKEN-AUTH', expiration } }],
  });
  assert.equal(runConsoles({ storage: { 'Auth.User.abc': auth(future) } }).exported.gssvToken(), 'TOKEN-AUTH');
  assert.equal(runConsoles({ storage: { 'Auth.User.abc': auth(past) } }).exported.gssvToken(), null);
  assert.equal(runConsoles({ storage: {} }).exported.gssvToken(), null);
});

test('sonda del catàleg: slug deduït i validació dels jocs', () => {
  const { exported } = runCatalog();
  const { kebab, slugFromHref, finalize, sourceName } = exported;
  assert.equal(kebab('Forza Horizon 5™'), 'forza-horizon-5');
  assert.equal(kebab('  Ori and the Will of the Wisps  '), 'ori-and-the-will-of-the-wisps');
  assert.equal(slugFromHref('/play/launch/halo-infinite/9NBLGGH4R0GS'), 'halo-infinite');
  assert.equal(slugFromHref('https://www.xbox.com/play'), '');

  const out = finalize([
    { id: '9NBLGGH4R0GS', slug: 'halo-infinite', title: 'Halo Infinite', art: 'https://example.com/halo.jpg' },
    { id: '9NBLGGH5F2LJ', slug: '', title: 'Forza Horizon 5', art: 'http://insegura.example/x.jpg' },
    { id: '9NBLGGH43GPF', slug: 'sea-of-thieves', title: '', art: '' },
    { id: '9NBLGGH4LWZJ', slug: 'bad slug!', title: 'Minecraft', art: '' },
  ]);
  assert.equal(out.derived, 2);
  assert.equal(out.games.length, 3);
  // (Els objectes venen d'un altre context de vm: es comparen com a JSON)
  assert.deepEqual(JSON.parse(JSON.stringify(out.games[0])), {
    id: '9NBLGGH4R0GS', slug: 'halo-infinite', title: 'Halo Infinite', art: 'https://example.com/halo.jpg',
  });
  assert.equal(out.games[1].slug, 'forza-horizon-5');
  assert.equal(out.games[1].art, '');
  assert.equal(out.games[2].slug, 'minecraft');

  assert.equal(sourceName({ links: 4, attrs: 0, props: -1 }), 'enllaços');
  assert.equal(sourceName({ links: 1, attrs: 5, props: -1 }), 'atributs data-*');
  assert.equal(sourceName({ links: 0, attrs: 0, props: 4 }), 'props de React');
});

test('sonda del catàleg: recull enllaços de la portada i desa la graella', () => {
  const { exported, saved } = runCatalog([
    { href: '/play/launch/halo-infinite/9NBLGGH4R0GS', title: 'Halo Infinite' },
    { href: '/play/launch/forza-horizon-5/9NBLGGH5F2LJ', title: 'Forza Horizon 5' },
    { href: '/play/games/sea-of-thieves/9NBLGGH43GPF', title: 'Sea of Thieves' },
    { href: '/play/details/minecraft/9NBLGGH4LWZJ', title: 'Minecraft' },
    { href: '/play/launch/halo-infinite/9NBLGGH4R0GS', title: 'Halo Infinite' },
    { href: 'https://www.xbox.com/play/settings', title: 'Ajustos' },
  ]);
  const found = exported.collect();
  assert.equal(found.list.length, 4);
  assert.equal(found.stats.links, 4);
  const result = exported.finalize(found.list);
  assert.equal(result.games.length, 4);
  assert.equal(result.derived, 0);

  // Menys de 4 jocs no es desa res (la portada encara no ha acabat de pintar)
  const { exported: few, saved: fewSaved } = runCatalog([
    { href: '/play/launch/halo-infinite/9NBLGGH4R0GS', title: 'Halo Infinite' },
  ]);
  assert.equal(few.finalize(few.collect().list).games.length, 1);
  assert.equal(fewSaved.length, 0);
  assert.equal(saved.length, 0);
});
