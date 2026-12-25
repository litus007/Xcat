/**
 * xCloud Català — catàleg de jocs del Núvol (Game Pass)
 *
 * S'executa DINS d'una pàgina d'xbox.com i desa a l'app els jocs de la portada (identificador, adreça, títol i
 * caràtula), perquè la pantalla d'inici els pugui mostrar en una graella i entrar-hi directament amb
 * `/play/launch/<slug>/<productId>`, sense passar per la portada de la web.
 *
 *   Android → AppInterface.saveCatalog(json)   (AppBridge.kt)
 *   PC      → window.XcatDesktop.saveCatalog() (preload.cjs → main.mjs)
 *
 * La portada és una SPA de React i el seu marcatge canvia: no es pot dependre només dels enllaços `/play/launch/`.
 * Per això es busquen els jocs en tres passades, de la pista més fiable a la més genèrica:
 *
 *   1. enllaços      `a[href*="/play/launch/"]` (i `/play/games/`, `/play/details/`, `?productId=` com a variants)
 *   2. atributs      `[data-product-id]`, `[data-productid]`, `[data-sku]`, `[data-content-id]`
 *   3. props React   les targetes porten el `productId` a les props (`__reactProps*`), encara que l'enllaç canviï
 *
 * Cada passada que troba jocs en deixa el compte al log (`[xcat] catàleg: …`), i quan no se'n troba cap s'hi diu
 * exactament què s'ha provat i quantes pistes hi havia. No es crida cap API ni es gasta cap inici de sessió.
 *
 * Si una targeta no porta `slug`, se'n dedueix un del títol i es compta al log (`N slugs deduïts`).
 */
(function () {
  'use strict';

  // Una sola sonda per document: la pàgina es pot injectar més d'un cop (càrrega i canvis de ruta de la SPA)
  if (window.__xcatCatalogProbe) return;
  window.__xcatCatalogProbe = true;

  var ATTEMPTS = [1000, 3000, 6000, 10000];
  var LATE_CHECK = 15000;      // segona ullada un cop desat: les files de la portada poden anar arribant
  var MAX = 60;
  // Menys de quatre targetes vol dir que la graella encara no hi és (o que som en una pàgina de detall)
  var MIN = 4;
  var MAX_IMAGES = 300;        // límit de la passada per props (no es recorre mitja web)
  var MAX_NODES = 40;          // nodes de props visitats per targeta
  var ID = /^[A-Za-z0-9]{6,32}$/;

  var LAUNCH = /\/play\/(?:launch|games|details)\/([a-z0-9-]+)\/([A-Za-z0-9]{6,32})/i;
  var QUERY_ID = /[?&](?:productId|productid|ProductId)=([A-Za-z0-9]{6,32})/;
  var ATTR_SELECTOR = '[data-product-id],[data-productid],[data-sku],[data-content-id]';
  var ATTR_NAMES = ['data-product-id', 'data-productid', 'data-sku', 'data-content-id'];

  function log(message) {
    try { console.log('[xcat] catàleg: ' + message); } catch (e) {}
  }

  function clean(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  /** Adreça absoluta i només https (l'app no accepta res més). */
  function webUrl(url) {
    if (!url) return '';
    try {
      var abs = new URL(url, location.href).href;
      return /^https:\/\//i.test(abs) ? abs : '';
    } catch (e) {
      return '';
    }
  }

  /** Caràtula de la targeta: la imatge (també si és difosa) o el fons del contenidor. */
  function artOf(root) {
    var img = root.querySelector && root.querySelector('img');
    if (img) {
      return webUrl(img.currentSrc || img.src || img.getAttribute('data-src') || img.getAttribute('data-original'));
    }
    var bg = root.querySelector && root.querySelector('[style*="background-image"]');
    var style = bg && bg.getAttribute('style');
    var match = style && /url\(["']?(.+?)["']?\)/.exec(style);
    return match ? webUrl(match[1]) : '';
  }

  /** Títol de la targeta: el text alternatiu de la imatge, l'etiqueta accessible o el text visible. */
  function titleOf(root) {
    var img = root.querySelector && root.querySelector('img');
    if (img && clean(img.alt)) return clean(img.alt).slice(0, 80);
    var label = clean(root.getAttribute && root.getAttribute('aria-label'));
    if (label) return label.slice(0, 80);
    return clean(root.textContent).slice(0, 80);
  }

  function propsOf(el) {
    try {
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactProps$') === 0 || keys[i] === '__reactProps') return el[keys[i]];
      }
    } catch (e) {}
    return null;
  }

  /**
   * Busca un `productId` dins les props de React d'un element. Les targetes del joc el porten a `props.productId`
   * (a vegades dins `children`/`item`/`data`), amb el `titleSlug` al costat.
   */
  function gameFromProps(el) {
    var root = propsOf(el);
    if (!root) return null;
    var visited = 0;

    function walk(obj, depth) {
      if (!obj || typeof obj !== 'object' || depth > 3 || visited > MAX_NODES) return null;
      visited++;

      if (typeof obj.productId === 'string' && ID.test(obj.productId)) {
        return {
          id: obj.productId,
          slug: typeof obj.titleSlug === 'string' ? obj.titleSlug : (typeof obj.slug === 'string' ? obj.slug : ''),
          title: typeof obj.title === 'string' ? obj.title : (typeof obj.productTitle === 'string' ? obj.productTitle : ''),
        };
      }

      var keys = ['children', 'item', 'data', 'props', 'game', 'content', 'product', 'title'];
      for (var i = 0; i < keys.length; i++) {
        var found = walk(obj[keys[i]], depth + 1);
        if (found) return found;
      }
      if (Array.isArray(obj)) {
        for (var j = 0; j < obj.length && j < 8; j++) {
          var hit = walk(obj[j], depth + 1);
          if (hit) return hit;
        }
      }
      return null;
    }

    return walk(root, 0);
  }

  function slugFromHref(href) {
    var match = href && LAUNCH.exec(href);
    return match ? match[1].toLowerCase() : '';
  }

  function kebab(text) {
    return String(text || '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2122\u00ae\u00a9]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }

  /** Una passada: recull els jocs de la portada amb les tres pistes i en compta l'origen. */
  function collect() {
    var list = [];
    var index = {};
    var stats = { links: 0, attrs: 0, props: 0, images: 0 };

    /** Afegeix o completa una targeta (la primera pista que hi troba el títol o la caràtula guanya). */
    function put(id, slug, title, art) {
      if (!ID.test(String(id || ''))) return false;
      if (index.hasOwnProperty(id)) {
        var known = list[index[id]];
        if (!known.slug && slug) known.slug = slug;
        if (!known.title && title) known.title = title;
        if (!known.art && art) known.art = art;
        return false;
      }
      if (list.length >= MAX) return false;
      index[id] = list.length;
      list.push({ id: id, slug: slug || '', title: title || '', art: art || '' });
      return true;
    }

    // 1) Enllaços (i variants de ruta)
    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var href = a.getAttribute('href') || '';
      var match = LAUNCH.exec(href);
      var queryId = match ? null : QUERY_ID.exec(href);
      var id = match ? match[2] : (queryId ? queryId[1] : '');
      if (!id) continue;
      if (put(id, match ? match[1].toLowerCase() : slugFromHref(a.getAttribute('data-href') || ''), titleOf(a), artOf(a))) stats.links++;
    }

    // 2) Atributs de dades a qualsevol element (targetes que ja no són enllaços)
    var tagged = document.querySelectorAll(ATTR_SELECTOR);
    for (var j = 0; j < tagged.length; j++) {
      var el = tagged[j];
      var value = '';
      for (var k = 0; k < ATTR_NAMES.length && !value; k++) value = el.getAttribute(ATTR_NAMES[k]) || '';
      if (!value) continue;
      var card = el.closest('a, button, li, [role="link"], [class*="card" i], [class*="tile" i]') || el;
      var slug = el.getAttribute('data-slug') || el.getAttribute('data-title-slug') || slugFromHref(el.getAttribute('href') || '');
      if (put(value, slug, titleOf(card), artOf(card))) stats.attrs++;
    }

    // 3) Props de React: només si les dues pistes anteriors no han donat prou jocs. Així una lectura de props
    //    massa generosa no embruta mai una llista que ja era bona.
    if (list.length < MIN) {
      var images = document.querySelectorAll('img');
      for (var m = 0; m < images.length && m < MAX_IMAGES; m++) {
        stats.images++;
        var node = images[m];
        for (var d = 0; d < 5 && node; d++) {
          var game = gameFromProps(node);
          if (game) {
            var art = artOf(node) || webUrl(images[m].currentSrc || images[m].src);
            if (put(game.id, game.slug, clean(game.title) || titleOf(node), art)) stats.props++;
            break;
          }
          node = node.parentElement;
        }
      }
    } else {
      stats.props = -1;   // no calia: les pistes anteriors ja han omplert la graella
    }

    return { list: list, stats: stats };
  }

  /** Deixa la llista a punt per a l'app: contesta el títol, dedueix el slug si cal i valida el format. */
  function finalize(list) {
    var out = [];
    var derived = 0;
    for (var i = 0; i < list.length && out.length < MAX; i++) {
      var game = list[i];
      var title = clean(game.title).slice(0, 80);
      if (!title) continue;

      var slug = String(game.slug || '').toLowerCase();
      if (!/^[a-z0-9-]{1,64}$/.test(slug)) {
        slug = kebab(title);
        derived++;
      }
      if (!/^[a-z0-9-]{1,64}$/.test(slug)) continue;

      out.push({ id: game.id, slug: slug, title: title, art: webUrl(game.art) });
    }
    return { games: out, derived: derived };
  }

  function sourceName(stats) {
    if (stats.props < 0) return stats.attrs > stats.links ? 'atributs data-*' : 'enllaços';
    if (stats.links >= stats.attrs && stats.links >= stats.props) return 'enllaços';
    return stats.attrs >= stats.props ? 'atributs data-*' : 'props de React';
  }

  var saved = 0;

  function run(tag) {
    var found = collect();
    var result = finalize(found.list);
    var where = location.pathname || '/';
    var counts = 'enllaços ' + found.stats.links + ', atributs ' + found.stats.attrs +
      ', props ' + (found.stats.props < 0 ? 'no calia' : found.stats.props) + ', imatges ' + found.stats.images;
    var suffix = tag ? ' (' + tag + ')' : '';

    if (result.games.length < MIN) {
      log('cap pista de jocs a ' + where + suffix + ': ' + counts);
      return false;
    }

    var json = JSON.stringify(result.games);
    var bridge = (window.AppInterface && typeof window.AppInterface.saveCatalog === 'function' && window.AppInterface)
      || (window.XcatDesktop && typeof window.XcatDesktop.saveCatalog === 'function' && window.XcatDesktop);
    try {
      if (bridge) {
        bridge.saveCatalog(json);
        saved = result.games.length;
        log(result.games.length + ' jocs desats' + suffix + ' · ' + sourceName(found.stats) + ' (' + counts + ')' +
          (result.derived ? ' · ' + result.derived + ' slugs deduïts del títol' : ''));
        return true;
      }
      log('no hi ha pont per desar (' + result.games.length + ' jocs llegits)');
    } catch (e) {
      log('error desant: ' + (e && e.message));
    }
    return false;
  }

  var attempt = 0;
  function schedule() {
    if (attempt >= ATTEMPTS.length) return;
    var wait = ATTEMPTS[attempt++];
    setTimeout(function () {
      if (run('')) {
        // La portada pot acabar de pintar files noves: una segona ullada, només si n'hi ha més
        setTimeout(function () {
          var found = collect();
          var result = finalize(found.list);
          if (result.games.length > saved) run('tardana');
        }, LATE_CHECK);
        return;
      }
      schedule();
    }, wait);
  }
  schedule();

  // Proves automàtiques (desktop/test/probes.test.mjs): funcions pures, sense efectes
  try {
    if (typeof window !== 'undefined' && typeof window.__xcatProbeCatalogExports === 'function') {
      window.__xcatProbeCatalogExports({
        kebab: kebab, slugFromHref: slugFromHref, finalize: finalize, sourceName: sourceName, collect: collect,
      });
    }
  } catch (e) {}
})();
