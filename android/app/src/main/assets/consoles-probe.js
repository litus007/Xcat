/**
 * xCloud Català — llista de consoles vinculades (xHome)
 *
 * S'executa DINS d'una pàgina d'xbox.com (la que ja té la sessió iniciada) i desa a l'app el nom i l'estat
 * de cada consola, perquè la pantalla d'inici els pugui mostrar sense tornar a carregar tota la web.
 *
 *   Android → AppInterface.saveConsoles(json)   (AppBridge.kt)
 *             AppInterface.onSignedIn()          (hi ha sessió: rearma el salt al codi de la tele)
 *   PC      → window.XcatDesktop.saveConsoles() (preload.cjs → preload/main.mjs)
 *
 * No depèn de l'script injectat: fa el mateix camí que RemotePlayManager (testimoni GSSV del localStorage →
 * /v2/login/user → /v6/servers/home). Si alguna cosa falla, no envia res i no esborra la llista anterior.
 *
 * Es repeteix unes quantes vegades: la web és una SPA i el testimoni pot apareixer (o canviar) uns segons després
 * d'haver acabat la càrrega. Cada pas deixa una línia [xcat] a la consola, que l'app recull al log.
 */
(function () {
  'use strict';

  // Una sola sonda per document: es pot injectar més d'un cop (càrrega, canvis de ruta de la SPA) i cada passada és
  // un /v2/login/user més, que la consola compta com un inici de sessió.
  if (window.__xcatConsolesProbe) return;
  window.__xcatConsolesProbe = true;

  var XHOME_LOGIN = 'https://xhome.gssv-play-prod.xboxlive.com/v2/login/user';
  var ATTEMPTS = [1000, 3000, 6000, 10000];

  function log(message) {
    try { console.log('[xcat] sonda: ' + message); } catch (e) {}
  }

  /** Testimoni GSSV que la web desa en iniciar sessió (el mateix que llegeix RemotePlayManager). */
  function gssvToken() {
    try {
      var info = JSON.parse(localStorage.getItem('xboxcom_xbl_user_info') || 'null');
      var direct = info && info.tokens && info.tokens['http://gssv.xboxlive.com/'];
      if (direct && direct.token) return direct.token;
    } catch (e) {}

    var now = Date.now();
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i) || '';
      if (key.indexOf('Auth.User.') !== 0) continue;

      var user;
      try { user = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { continue; }

      var tokens = (user && user.tokens) || [];
      for (var j = 0; j < tokens.length; j++) {
        var t = tokens[j] || {};
        if (String(t.relyingParty || '').indexOf('gssv.xboxlive.com') === -1) continue;
        var data = t.tokenData || {};
        if (!data.token) continue;
        if (data.expiration && new Date(data.expiration).getTime() <= now) continue;
        return data.token;
      }
    }
    return null;
  }

  // Només es guarden els estats que la consola pot tenir de debò. Qualsevol altre valor (o buit) és «Unknown»:
  // abans qualsevol text desconegut podia acabar mostrat com si fos un estat real.
  var KNOWN_STATES = { On: 1, Off: 1, ConnectedStandby: 1 };

  function cleanState(value) {
    var s = String(value || '').trim();
    if (KNOWN_STATES[s]) return s;
    // Variants habituals de l'API (minúscules, «Active»…)
    var low = s.toLowerCase();
    if (low === 'on' || low === 'active' || low === 'online') return 'On';
    if (low === 'off' || low === 'offline') return 'Off';
    if (low === 'connectedstandby' || low === 'standby' || low === 'sleep') return 'ConnectedStandby';
    return 'Unknown';
  }

  function report(list) {
    var clean = [];
    var seenAt = Date.now();
    for (var i = 0; i < list.length && clean.length < 20; i++) {
      var c = list[i] || {};
      if (!c.serverId) continue;
      clean.push({
        id: String(c.serverId),
        name: String(c.deviceName || 'Consola').slice(0, 60),
        state: cleanState(c.powerState),
        type: String(c.consoleType || '').slice(0, 24),
        seenAt: seenAt,
      });
    }
    // Una lectura buida pot ser un error temporal: no esborra la llista que ja teníem
    if (!clean.length) return false;

    var json = JSON.stringify(clean);
    try {
      if (window.AppInterface && typeof window.AppInterface.saveConsoles === 'function') {
        window.AppInterface.saveConsoles(json);
        log(clean.length + ' consoles desades (app)');
        return true;
      }
      if (window.XcatDesktop && typeof window.XcatDesktop.saveConsoles === 'function') {
        window.XcatDesktop.saveConsoles(json);
        log(clean.length + ' consoles desades (escriptori)');
        return true;
      }
      log('no hi ha pont per desar (' + clean.length + ' consoles llegides)');
    } catch (e) {
      log('error desant: ' + (e && e.message));
    }
    return false;
  }

  /** Amb testimoni de sessió, l'app rearma el salt automàtic al codi per a la propera sessió tancada. */
  function notifySignedIn() {
    try {
      if (window.AppInterface && typeof window.AppInterface.onSignedIn === 'function') {
        window.AppInterface.onSignedIn();
      }
    } catch (e) {}
  }

  /** Una passada: true si la llista s'ha desat. */
  function run() {
    var token = gssvToken();
    if (!token) { log('sense testimoni de sessió a ' + location.host); return Promise.resolve(false); }

    return fetch(XHOME_LOGIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ offeringId: 'xhome', token: token }),
    }).then(function (resp) {
      if (!resp.ok) log('login xHome: HTTP ' + resp.status);
      return resp.json();
    }).then(function (login) {
      if (!login || !login.gsToken) { log('login xHome sense gsToken'); return false; }
      var settings = (login && login.offeringSettings) || {};
      var regions = (settings.regions || []).slice().sort(function (a, b) {
        return a && a.isDefault ? -1 : 0;
      });

      var next = function (index) {
        if (index >= regions.length) { log('cap regió ha tornat servidors'); return Promise.resolve(false); }
        var region = regions[index] || {};
        if (!region.baseUri) return next(index + 1);

        return fetch(region.baseUri + '/v6/servers/home?mr=50', {
          headers: { Authorization: 'Bearer ' + login.gsToken },
        }).then(function (resp) {
          if (!resp.ok) log('servidors: HTTP ' + resp.status);
          return resp.json();
        }).then(function (json) {
          if (json && Array.isArray(json.results)) return report(json.results);
          return next(index + 1);
        }).catch(function () { return next(index + 1); });
      };
      return next(0);
    }).catch(function (e) { log('error de xarxa: ' + (e && e.message)); return false; });
  }

  // El testimoni és local: es mira de seguida, així el salt al codi queda rearmat encara que l'usuari surti de la
  // pàgina abans que acabi la consulta. Aquesta sí que espera per no competir amb la càrrega inicial de la web.
  try { if (gssvToken()) notifySignedIn(); } catch (e) {}

  var attempt = 0;
  function schedule() {
    if (attempt >= ATTEMPTS.length) return;
    var wait = ATTEMPTS[attempt++];
    setTimeout(function () {
      run().then(function (ok) { if (!ok) schedule(); }).catch(function () { schedule(); });
    }, wait);
  }
  schedule();

  // Proves automàtiques (desktop/test/probes.test.mjs): funcions pures, sense efectes
  try {
    if (typeof window !== 'undefined' && typeof window.__xcatProbeExports === 'function') {
      window.__xcatProbeExports({ cleanState: cleanState, report: report, gssvToken: gssvToken });
    }
  } catch (e) {}
})();
