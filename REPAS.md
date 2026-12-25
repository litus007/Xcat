## 1.261225.0002 — finestra recordada, «Torna a l'inici» al panell correcte i més proves reals

- **Mida i posició de la finestra del PC:** es desa a `windowBounds` (preferències) en moure, redimensionar o tancar, i
  es recupera en obrir l'app (`fitWindowBounds` a `cover-logic.mjs`, ajustada a les pantalles actuals; si la posició ja
  no és visible, la finestra es centra). Recorda també si estava maximitzada.
- **«Torna a l'inici» torna al panell d'on s'havia sortit:** després d'un error en un joc del Núvol obre la graella
  (`#games`); en una consola, una actualització o una lectura de catàleg, el panell de consoles. Igual a Android
  (`homeGames` a `MainActivity`).
- **Escape a la capa d'error:** en un error, `Esc` fa el mateix que «Torna a l'inici» (PC i `cover.html`).
- **Prova de fum ampliada (`npm run test:smoke`):** ara 7 comprovacions: afegeix l'error d'un joc amb tornada a la
  graella i el catàleg vell (més d'un dia) que es renova sol amb la capa pròpia.
- **Proves:** `test:desktop` 16/16 (nova prova de la geometria de la finestra), `test:smoke` 7/7, `compileDebugKotlin`
  correcte. Versions: Android 1.3.1 (versionCode 5), escriptori 1.3.1.
- No verificat: dispositiu Android real; l'app empaquetada no s'ha obert.

## 1.261225.0001 — web clàssica/nova, catàleg amb data, diagnòstic, accessibilitat i prova real d'Electron

- **Prova real d'Electron (`npm run test:smoke`):** `desktop/test/electron-smoke.mjs` aixeca un servidor local que fa
  d'xbox.com i engega l'app amb `XCAT_SMOKE=1` (preferències aïllades amb `XCAT_USERDATA`). `main.mjs` fa els fluxos
  reals dins d'Electron: actualitzar les consoles, preparar el catàleg del Núvol, error en un llançament fallit i els
  botons «Torna-ho a provar» (la segona vegada arrenca) i «Torna a l'inici». 5 comprovacions en verd.
- **Dos errors reals trobats per la prova i arreglats:**
  - Els enllaços `#retry`/`#home` de la pantalla d'error no funcionaven: Chromium bloqueja navegar el marc principal d'una
    URL `data:` (fins i tot a un hash). Ara són botons que criden el pont `XcatCover` (preload → IPC `cover:action`).
  - Electron peta (violació d'accés) si es carrega la pàgina d'error amb `loadURL` dins del gestor
    `did-start-navigation`. Ara es fa amb `setImmediate`, fora de l'event.
  - El preload injectava l'script també en pàgines `data:` (error de `localStorage`); ara només s'injecta en
    http/https d'xbox.com amb port estàndard.
- **Web clàssica o web nova:** selector **Web: Clàssica / Nova** al peu de `start.html` (PC i Android). Es desa a la
  preferència `webMode` (`classic`: `xbox.com/play` i `xbox.com/play/consoles`; `new`: `play.xbox.com/` i
  `play.xbox.com/remoteplay`). Funcions pures `normalizeWebMode`, `webUrls` i `WEB_MODES` a `cover-logic.mjs`.
- **Catàleg amb data i renovació automàtica:** es desa `catalogAt` (PC i Android). La graella mostra «Catàleg desat el
  dd/mm/aaaa». Si té més de 24 h (`catalogIsStale`, `CATALOG_MAX_AGE_MS`), en prémer Núvol es torna a llegir amb la capa
  pròpia; si la lectura falla o caduca el temps, es queda l'últim catàleg desat (PC) o la web oberta (Android). Botó
  **↻ Actualitza el catàleg** a la graella (`catalog:prepare` amb `force` al PC; mode `catalog` a Android, tornada a la
  graella amb `?games=1`).
- **Diagnòstic:** botó **Copiar diagnòstic** al peu (PC: IPC `xcat:diagnostic`; Android: `XcatAndroid.diagnostic()`).
  Copia versió, web, relé, consoles (nom/estat/lectura), catàleg (nombre i data) i últim error; sense testimonis. El PC
  desa `lastError` quan surt la pantalla d'error. Fallback de còpia per al WebView antic.
- **Accessibilitat i mides:** capa d'error del PC i `cover.html` amb text més gran (16 px), botons de 52 px d'alçada,
  contrast més alt, `focus-visible`, `role="alertdialog"`, `aria-live`, `prefers-reduced-motion` i ajust per a
  pantalles estretes. A `start.html`: botons i camps més grans (≥40–52 px), `focus-visible` en xips, botons d'icona,
  llistes i accions, i animacions desactivades amb `prefers-reduced-motion`.
- **Proves de les sondes (`npm run test:probes`):** les sondes exposen funcions pures (`window.__xcatProbeExports` /
  `__xcatProbeCatalogExports`) i es proven en un entorn `vm` simulat: estats reals/desconeguts, `seenAt`, lectures
  buides, testimoni GSSV (directe, `Auth.User.*` vàlid i caducat), slug deduït, validació i recollida d'enllaços.
  Total: 15/15 proves de `test:desktop`.
- **Versions:** Android 1.3.0 (versionCode 4); app d'escriptori 1.3.0.
- Proves: `test:desktop` 15/15, `test:smoke` 5/5, `test:relay` 56/56, `compileDebugKotlin` correcte. No verificat en
  dispositiu Android real.

## 1.261223.0003 — capa del PC més robusta, catàleg automàtic, proves i documentació

- **Corregit un error greu del PC:** en reescriure la capa visual havien desaparegut `showStart()` i `playXcloud()`, que
  la pantalla d'inici, el menú i la preferència «No tornis a mostrar aquesta pantalla» necessiten. Restaurats.
- **Lògica de la capa separada a `desktop/cover-logic.mjs`:** hosts, botons `#retry`/`#home`, errors de navegació i
  avís de sessió absent. Es prova amb `npm run test:cover` (7 proves) sense obrir Electron. Afegida a `build.files`.
- **Errors més ràpids i clars:** la navegació es comprova també a `did-start-navigation` (no cal esperar que carregui) i
  el missatge de la sonda «sense testimoni de sessió» obre de seguida «Cal iniciar sessió» en lloc d'esperar el temps
  màxim. Els textos de temps màxim recorden que cal tenir la sessió d'Xbox oberta.
- **Catàleg del Núvol al PC:** si no hi ha catàleg desat, prémer Núvol (o el menú) obre la capa pròpia «Preparant el
  catàleg de jocs…», executa la sonda amb la web amagada i torna a la pantalla d'inici amb la graella (`#games`). Si la
  sonda no troba res en 30 s, no és un error: es retira la capa i queda oberta la web del Núvol. IPC nou
  `catalog:prepare`, `XcatStart.prepareCatalog`; `start.html` amb `openGamesFromStore()`.
- **Proves i documentació:** `README.md` amb secció de l'app d'escriptori i capa pròpia a Android; versió d'Android
  apujada a 1.2.0 (versionCode 3).
- **Electron reparat en local:** `desktop/node_modules/electron/dist` estava incomplet; extret del zip de la memòria
  cau. `electron.exe --version` respon `v33.4.11`.
- Proves: `npm run test:cover` 7/7, `npm run test:relay` 56/56, `bun build.ts` i `compileDebugKotlin` correctes.

## 1.261223.0002 — revisió: actualitzar l'estat de les consoles, catàleg al PC i botons de l'error del PC

- **Botons de la capa d'error del PC arreglats:** abans eren enllaços `xcat-cover://` que depenien de `will-navigate` (poc
  fiable per a esquemes desconeguts). Ara són `#retry` / `#home` dins de la mateixa pàgina i es tracten amb
  `did-start-navigation` / `did-navigate` / `did-navigate-in-page` (amb un sol ús garantit).
- **Codi de la capa del PC simplificat:** un sol objecte `managed` per a llançament i actualització (abans `launchFlow`,
  `playingFlow` i `lastLaunchUrl` per separat).
- **Actualitzar l'estat de les consoles:** botó «↻ Actualitza l'estat» al panell. Android: `mode=refresh` a `MainActivity`
  (capa pròpia + sonda; en desar la llista torna al panell). PC: `consoles:refresh` fa el mateix amb la capa negra; la
  sonda desada torna a `start.html#consoles`. Temps màxim 30 s, amb error propi i reintent. A la tele, `maybeUseDeviceCode`
  no segresta aquest flux.
- **Graella de jocs del Núvol al PC:** `catalog-probe.js` també hi és (còpia a `desktop/`, afegida a `build.files`),
  envia el catàleg per `XcatDesktop.saveCatalog`, i el PC el desa i obre `/play/launch/<slug>/<id>` amb la mateixa capa
  pròpia. Si encara no hi ha catàleg desat, el botó Núvol segueix obrint la web com abans.
- **Prova intermitent del relé (trobada en revisar):** `lastCoOpToggle` començava a 0, i el primer segon de vida de la
  pàgina `performance.now() - 0 < 1000` impedia activar el cooperatiu (la prova passava o fallava segons el moment
  d'arrencada). Ara comença a `-Infinity`. Sense canvis al relé; 56/56 proves en verd.
- Proves i compilació: `bun build.ts` i `compileDebugKotlin` correctes; sintaxi de `main.mjs`, `preload.cjs` i sondes
  correcta; `start.html`/sondes/script sincronitzats entre PC i Android. **No verificat en marxa** (Electron del tot no
  s'ha pogut executar aquí perquè falta el binari complet; la capa d'Android no s'ha provat en dispositiu).

## 1.261223.0001 — capa visual pròpia (amaga la web oficial), estat honest de les consoles i UI més discreta

- **La web oficial ja no es veu durant les gestions (Android):** quan des de la pantalla d'inici s'engega una consola o un
  joc, `MainActivity` posa a sobre una capa pròpia (`assets/cover.html`) i deixa el WebView invisible mentre la web fa la
  gestió. Només es retira quan l'script avisa que el vídeo ja es reprodueix (`AppBridge.onStreamPlaying`, via
  `BxEventBus`). Si la connexió falla (temps exhaurit de 45 s, error de xarxa/HTTP, redirecció a la llista de consoles o
  al login, o la partida s'atura), surt la nostra pantalla d'error amb «Torna-ho a provar» i «Torna a l'inici»; mai la web
  oficial. `state.loading` ara avisa `onStreamLoading` (abans es confonia amb `onStreamPlaying`).
- **El mateix a l'app de PC:** `desktop/main.mjs` tapa la pàgina oficial amb una capa negra fins que el vídeo es
  reprodueix i, si el llançament falla o la partida s'atura, mostra la pàgina d'error pròpia (data URL) amb els dos botons.
- **Fora informació inventada:** la sonda desa `seenAt` i només accepta estats reals (`On`, `Off`, `ConnectedStandby`;
  la resta és `Unknown`). Si la lectura té més de 5 minuts, el panell diu «Desconeguda» amb «Últim estat conegut: … (fa X)».
  Al navegador (fora de l'app) es marca «Vista prèvia · dades d'exemple». `launch`/`launchGame` retornen error si
  l'identificador no és vàlid.
- **Píndola del relé:** estil Xbox més compacte (fosc translúcid, vora verda, 11,5 px). Surt uns segons en iniciar la
  partida, en unir-se algú o en canviar un mando i després queda en una bombolla petita (📡, 45 % d'opacitat) per obrir el
  tauler amb un toc; en aturar el relé desapareix. El bucle de diagnòstic ja no la torna a ensenyar.
- **Botó de play.xbox.com:** rodó de 34 px, fosc i translúcid (50 %), només la roda dentada; s'amaga del tot mentre es juga
  i torna en sortir. Abans era una barra verda gran sempre visible.
- **Cap canvi de lògica del relé.** Proves: 22/22 + 34/34 (`relay/test/integration.test.mjs` ara resol `typescript` del
  `node_modules` local en lloc d'una ruta fixa d'una altra màquina). `compileDebugKotlin` correcte amb JDK 17.
- **No verificat en dispositiu:** la capa de `MainActivity`/PC i l'amagada del botó en joc no s'han provat en marxa.

## 1.261129.0002 — la consola no es reprodueix a la tele i el vídeo es pausava al mòbil

- **La tele veu un fotograma i s'atura amb error:** el vídeo de la consola (xHome) arriba per WebRTC amb H.264 i el
decodifica el **WebView del sistema**. Amb un WebView antic (Chromium < 79 no té H.264 per WebRTC; a la pràctica cal una
versió recent) la partida no es pot reproduir, i no hi ha res a fer des de l'APK. **Afegit** a `MainActivity`: en obrir
l'app a la tele es llegeix la versió de WebView (`WebViewCompat.getCurrentWebViewPackage`), es desa al logcat i, si és
inferior a 120, surt un diàleg amb la versió instal·lada i un botó per obrir la Play Store. L'avís surt **un sol cop per
versió** (`webview_warned` a les preferències `xcat`); si la tele actualitza el WebView, no torna a sortir. Els flags de
composició de vídeo per a tele (`WebViewSurfaceControlForTV`, `WebViewThreadSafeMedia`…) no es poden activar des de
l'app en aparells de producció: s'expliquen a `GOOGLE_TV.md` amb l'eina WebView DevTools.
- **Adaptacions de tele a l'script:** a la tele s'injecta abans de l'script un petit `document-start` que li diu que
aquell WebView és una tele (`BX_FLAGS.DeviceInfo.deviceType = "android-tv"`) i li fixa els valors de qualitat i taxa de
bits de tele: 720p i 8 Mb/s (`stream.video.resolution`, `stream.video.maxBitrate`, `xhome.video.resolution`). Només
s'apliquen si l'usuari no ha triat res (es desen a `localStorage`) i es poden canviar al menú de l'script. És l'única
palanca que queda perquè el vídeo de la consola s'aguanti en maquinari de tele.
- **Diagnòstic:** la consola de la pàgina s'escriu al logcat amb l'etiqueta `xCloudCatala` (`onConsoleMessage`), que és
l'única manera de veure per què falla una partida en una tele sense `chrome://inspect` a mà.
- **Icones del HUD més discretes:** els botons que afegeix l'script al HUD del joc (configuració d'xCloud Català i
estadístiques) sortien amb el cercle verd d'Xbox, i a la tele el HUD és sempre visible. Ara porten la classe
`bx-hud-quiet` (`src/modules/stream/stream-ui.ts`): cercle negre translúcid amb una vora fina blanca i la icona al 85 %
(la primera versió, al 60 % i sense vora, no es trobava); plens amb el focus del comandament o el ratolí a sobre, i
l'estat activat de les estadístiques manté el verd (`src/assets/css/stream.styl`).
- **Sessions de consola repetides:** la sonda de consoles es tornava a executar a la pàgina de la partida i feia un
`/v2/login/user` d'xHome cada cop (un inici de sessió més). **Arreglat:** no s'injecta a les pàgines `/launch/`.
- **Sortir de l'app amb una partida oberta:** «Enrere» a l'arrel d'una partida carrega la pàgina de consoles (la web
desfà la sessió i tanca la connexió amb la consola) i tanca l'app 1,2 s després, en lloc de matar el WebView de cop amb
la connexió oberta. Hauria d'evitar que la consola acumuli sessions obertes i que el mando agafi un número de jugador
diferent a cada arrencada.
- **Mòbil: pantalla fosca amb «toca la pantalla per continuar»:** els diàlegs de permisos (micròfon, notificacions) fan
`onPause` a l'activitat, i allà es pausava el WebView; en reprendre, el vídeo de la partida quedava aturat. **Arreglat:**
el WebView es pausa a `onStop` (l'app queda de debò en segon pla) i es reprèn a `onStart`, no pas a `onPause`/`onResume`.
- **No verificat en dispositiu:** cal instal·lar l'APK a la tele i comprovar-ho; el motiu real de l'error de reproducció
només es pot confirmar amb el logcat de la tele.

## 1.261129.0001 — el login de la tele no es desava i no tornava a l'app

- **Causa 1 (la sessió no sobreviu):** el WebView d'Android rebutja les galetes de tercers des d'Android 5 (i el login
  d'Microsoft en fa servir) i no les escriu al disc si l'activitat es tanca tot just després del login. En obrir el núvol
  des de la pantalla d'inici, la sessió ja no hi era i tornava a demanar el login.
  **Arreglat** a `MainActivity`: el `CookieManager` accepta galetes (també de tercers) i es fa `flush()` en pausar, en
  destruir l'activitat i en tornar a l'inici.
- **Causa 2 (es quedava dins la web):** la tornada a la pantalla d'inici només passava si la sonda desava la llista de
  consoles (calia el testimoni GSSV i que xHome respongués). Si fallava, l'usuari es quedava a la web d'Xbox.
  **Arreglat:** en el flux de codi, sortir de les pàgines d'autenticació (`pastLogin`) o veure el testimoni (`signedIn`)
  programa una tornada de seguretat a l'inici amb el panell obert (12 s / 8 s); si la llista arriba abans, la tornada és
  immediata, com fins ara.
- **Causa 3 («Enrere» tornava al login):** amb la sessió oberta, «Enrere» recorria l'historial del login.
  **Arreglat:** si el flux de codi ja ha passat el login, «Enrere» tanca la web i obre la pantalla d'inici (amb «Les meves
  consoles») en lloc de retrocedir per les pàgines d'autenticació.
- El salt automàtic al codi tampoc no es repeteix després del login (`sessionSeen` / `pastLogin`).
- **No verificat en dispositiu:** cal instal·lar l'APK a la tele i comprovar que la sessió es manté en obrir el núvol i
  que «Enrere» i la tornada automàtica porten a la pantalla d'inici.

# Repàs general (versió 1.261117.0005)

> Vegeu també `DIAGNOSI.md`: eines per trobar la causa del problema d'Android (proves A/B sense recompilar).

Base: la versió que va confirmar l'usuari com a bona (1.261116.0001: cooperatiu local, mando digital amb botó,
visor amb el botó ⋯ i temps mínim de pulsació).

## Què s'ha desfet o corregit respecte a les versions posteriors
| Canvi posterior | Estat | Motiu |
|---|---|---|
| Mando neutre al jugador 1 de l'amfitrió en mode jugadors (1.261115.0003) | **Només a PC** (1.261117.0004) | Sense jugador 1 la consola tracta el primer mòbil com a jugador 1 (mando «compartit»). En un mòbil/tauleta no es posa: allà el jugador 1 és el mando digital. Abans de limitar-lo a PC, en un mòbil ocupava el jugador 1 amb un mando que no fa res, xCloud amagava el seu comandament tàctil i el mando digital no sortia: «no puc fer res». |
| El mando digital s'amagava sol quan entrava un mòbil (1.261115.0001) | **Desfet** (torna la regla original) | Deixava l'amfitrió tàctil sense controls. Ara el botó de la barra del joc el mostra o l'amaga a mà. |
| Optimització de FPS del relé (adaptació sempre activa, SDP x-google, prioritat) (1.261116.0002) | **Desfet** | Toca el camí de reproducció d'Android i no es pot verificar sense dispositiu. Es pot tornar a provar per separat. |
| Pantalla d'inici nova a Android (substituïa StartActivity) | **Opcional**: botó «Pantalla nova (prova)» | La pantalla clàssica (la que funcionava) és l'entrada per defecte; la nova va en una activitat apart (StartWebActivity). |

## 1.261117.0005 · l'error d'xCloud al començar l'emissió (Android)
- **Causa probable (meva):** el renderitzador WebGL2 que vaig portar de l'oficial crea el context amb `desynchronized: true`.
  A Android WebView això pot fer que `getContext` torni `null`; el codi llançava un error i el vídeo quedava amagat/en negre
  (estadístiques amb FPS absurds i xCloud mostrant «Se ha producido un error»).
- **Arreglat:** a Android no es fa servir `desynchronized`; si falla, es reintenta sense; i si el renderitzador no es pot
  posar en marxa, es torna al vídeo normal amb un avís (abans quedava en negre).
- L'avís d'inici d'Android mostra ara també el domini (`www.xbox.com` o `play.xbox.com`): l'oficial avisa que Microsoft està
  redirigint comptes a la web nova `play.xbox.com` i que cal sortir-ne («Exit preview») si hi ha problemes.

## Què es manté (verificat)
- Renderitzador WebGL2 nou, mando digital amb botó, cooperatiu local robust (detecta la funció buida d'xCloud),
  temps mínim de pulsació, visor amb botó ⋯, missatge d'error del relé clar a Android.
- Pantalla d'inici i «Joc remot» a l'app de PC.

## Proves
- `node --test relay/test/relay.test.mjs relay/test/integration.test.mjs` → 22 + 28 proves correctes
  (25 originals + 3 de noves: cooperatiu amb funció buida, temps mínim de pulsació, ranura 0 de l'amfitrió).
- L'script compilat es carrega sense errors simulant Android (amb `AppInterface`) i PC, i arrenca el relé al port correcte.
- `desktop/main.mjs` s'ha executat contra un Electron simulat (arrencada, relé, pantalla d'inici, cerca, unió, `Origin`).

## No verificat
- El Kotlin no s'ha pogut compilar aquí, ni res s'ha provat en un dispositiu real.

## 1.261119.0001 — web nova (mando tàctil) i FPS del relé

- **Web nova (play.xbox.com):** el comandament tàctil natiu sortia desplaçat ~mitja alçada cap amunt en entrar a la partida (es recol·locava només en obrir/tancar el seu editor). Ara no s'hi injecten les regles CSS del flux clàssic (`stripClassicStreamCss`), no es toca la mida del `<video>` (`resizePlayer` no fa res), el reproductor es manté en `<video>`, i s'envia `resize` a 0,3/1,2/3/6 s (`XCAT.relayout()` des de la consola). **Hipòtesi no verificada en dispositiu.**
- **Relé a ~25 fps / 73 ms:** `maintain-resolution` en mode «igual que l'amfitrió» feia caure els fotogrames si el PC no aguantava recodificar 1080p60. Ara sempre `maintain-framerate`, `maxFramerate` 60, i l'adaptació per CPU baixa resolució també sense límit d'alçada. La píndola del relé mostra alçada/fps/codificador/⚠CPU i el HUD del visor, font/còdec/descodificador/perdudes. Electron: `ignore-gpu-blocklist`, etc. (cal comprovar si el codificador passa a maquinari).
- Test d'integració actualitzat al nou contracte (50/50).
- Pendent: opció d'app per forçar web clàssica/nova (la decideix Microsoft; les dues pantalles d'inici obren la mateixa URL).
- Nota de build: `bun build.ts` es penja de manera intermitent en aquest entorn (reintentar). No cridar la macro `renderStylus()` des de més d'un lloc: Bun n'insereix el text a cada ús.

## 1.261120.0002 — mandos del relé: cada dispositiu tria el seu; GPU/CPU

- **Causa del «mòbil = jugador 1»:** en entrar un espectador es publicava el seu mando (índex 1) a xCloud abans que el cooperatiu local estigués actiu (i abans del jugador 1 de l'amfitrió), de manera que la consola el prenia per jugador 1 i sortia l'avís «encara no disponible». Ara el jugador 1 de l'amfitrió s'anuncia primer i els mandos d'espectador no s'anuncien fins que el cooperatiu és actiu; l'avís només surt si triga més de 8 s.
- **Cada dispositiu tria el seu mando** (visor ⚙ → «Quin mando sóc?» i tauler «Compartir partida» de l'amfitrió): Automàtic, Jugador 1..4 o Només mira. Diversos dispositius poden compartir jugador (es fusionen). Protocol: `pad-config` / `pad-state` / `identify` dins `signal` (cap canvi als relés ni a `RelayServer.kt`; vegeu PROTOCOL.md).
- **Mandos repetits:** botó «📳 Identifica» al tauler (el dispositiu vibra i mostra un avís), indicador 🟢 de qui envia ordres, insígnia «J2» al visor, i al visor es poden desmarcar les fonts d'entrada (mando físic / tàctil / teclat) del dispositiu.
- **Qualitat del vídeo:** es detecta si el PC codifica per GPU (`mediaCapabilities.powerEfficient`); el còdec amb maquinari passa primer. Si només hi ha CPU, es limita a 720p60 en lloc d'acabar baixant resolució a cops. La píndola i el tauler ho mostren (GPU/CPU). Electron: VAAPI a Linux i registre de l'estat de la GPU a la consola.
- Proves del relé: 51/51 (una de nova pel selector de mando; adaptades les que fixaven l'anunci immediat dels mandos).

## 1.261120.0003 — correcció de regressions de la 0002

- **Mandos remots que no es creaven:** esperar el cooperatiu local abans d'anunciar el mando bloquejava tot (xCloud no crea el seu gestor de mandos, i per tant `toggleLocalCoOp` queda buit, fins que veu un mando connectat). Es torna a anunciar de seguida; es manté que el jugador 1 de l'amfitrió s'anuncia primer.
- **Font a 320x180 (VP8, CPU):** a Electron no hi ha codificador per maquinari. `maintain-framerate` amb CPU deixava que Chromium degradés la resolució fins a 320x180. Ara, amb CPU (o encara desconegut): 720p màx., 30 fps, `maintain-resolution` i baixada per graons controlada. Amb GPU: 60 fps i `maintain-framerate`. El codificador es dedueix del nom real que dona Chromium (`libvpx`, `OpenH264` = CPU), no només de la sonda. La sonda ja no considera VP8.
- Proves: 52/52.

## 1.261120.0004 — resolució del relé (contentHint) i mando físic tardà

- **320x180 a 60 fps:** Chromium no fa cas de `RTCRtpSendParameters.degradationPreference`; la preferència real surt del `contentHint` de la pista, que el relé posava sempre a `'motion'` (= mantenir fotogrames, degradar resolució). Amb un codificador per CPU (VP8) la resolució s'enfonsava. Ara `'detail'` amb CPU (o encara desconegut) i `'motion'` només quan Chromium confirma un codificador no per programari. La sonda de `mediaCapabilities` només ordena còdecs; GPU/CPU ho decideix el nom real del codificador.
- **Retard dels botons tàctils:** l'entrada triga ~7 ms; el que es percep és que la vibració (immediata, va pel relé) arriba abans que la imatge (vídeo ≈ 70 ms, sobretot buffer). Baixa amb fotogrames regulars.
- **Mando físic que apareix tard** (p. ex. en entrar a la selecció de mandos): xCloud havia numerat els jugadors per ordre de connexió i el físic acabava de jugador 3. Quan apareix un mando físic i ja hi havia el jugador 1 buit o mandos d'espectador, s'apaga i s'encén el cooperatiu local perquè es renumerin. **No verificat en maquinari.**
- La píndola del relé mostra la versió de l'script (per saber quina s'està executant).

## 1.261120.0005 — el mòbil compartia el jugador 1; buffer de vídeo

- **Mòbil com a jugador 1 (compartint mando amb l'ordinador):** quan el cooperatiu local d'xCloud està apagat, tots els mandos van al jugador 1. Settings-manager, el ratolí/teclat i el nostre propi codi l'encenen i l'apaguen, i `enableCoOp()` només ho feia una vegada (`coOpForced`). Ara el parche `local-co-op-enable` publica l'estat real (`BX_EXPOSED.localCoOpActive`) i avisa amb l'esdeveniment `bx-coop-toggled`; l'adaptador el torna a activar si algú l'apaga (màx. una vegada per segon) i, cada vegada que s'activa, desconnecta i torna a connectar els mandos d'espectador per ordre de ranura. **No verificat amb xCloud real.**
- La renumeració del cooperatiu per un mando físic que apareix tard només es fa si el jugador 1 de l'amfitrió era el mando buit (abans també saltava en iniciar-se, i podia deixar el mòbil de jugador 1).
- **Buffer ~75 ms:** àudio i vídeo anaven al mateix MediaStream (mateix msid) i Chromium retarda el vídeo per sincronitzar-lo amb el buffer de l'àudio. Ara l'amfitrió els envia en fluxos separats; el visor els ajunta en un flux local només per reproduir-los.
- Ajustos del visor: cada canvi es desa a l'instant (localStorage); el botó «Tancar» només tanca el tauler.
- Proves: 52/52 (la 26 cobreix el reactivat i el reanunci).

## 1.261121.0001 — entrada tàctil sense pèrdues; fps i informe de codificadors del relé

- **Botons «premuts però sense efecte»:** l'entrada va per un canal de dades `ordered:false, maxRetransmits:0` (sense reintents): un paquet perdut deixava l'amfitrió amb l'estat vell fins al proper canvi o batec (250 ms). Ara el visor repeteix cada canvi 2 vegades més (a 8 i 16 ms; 26 bytes), el batec és de 80 ms, i un toc que comença i acaba entre dos mostrejos es manté (latch) almenys un fotograma. L'amfitrió fixa l'estat (no l'acumula), així que les repeticions són inofensives. Temps mínim de pulsació a l'amfitrió: 80 → 50 ms per no fondre pulsacions ràpides.
- **Nou ajust «Fotogrames del relé»:** Automàtic (60 amb GPU, 30 amb CPU), 60 o 30.
- **Informe de codificadors** (consola i tauler): què pot codificar el navegador i amb què (GPU/CPU) per a H264, VP9, AV1 i VP8, i quins còdecs pot enviar. Serveix per saber si a aquest PC hi ha H.264 per maquinari.
- Proves: 52/52.

## 1.261121.0002 — mandos «tots J1» (regressió dependent del moment)

- **Causa:** `enableCoOp()` només activava el cooperatiu local si `coOpForced` era fals, i aquest valor viu tant com la pàgina. En tornar a entrar a la partida xCloud crea un gestor de mandos nou amb el cooperatiu APAGAT (`localCoOpActive` sense definir) i el codi pensava que ja estava actiu; amb el cooperatiu apagat tots els mandos van al jugador 1, i triar jugador manualment no hi canvia res. A més, un mando d'espectador es podia anunciar abans d'activar-lo i quedava registrat com a jugador 1. Era una condició de carrera: la v6 anava bé o no segons el moment, i els canvis de la v7 (més paquets, més ràpid) només van fer que surtís.
- **Ara:** es mira sempre l'estat real (`BX_EXPOSED.localCoOpActive !== true` → activar, màx. 1/s); abans de commutar es desanuncien els mandos d'espectador anunciats amb el mode antic i després es reanuncia el mando buit de l'amfitrió; els mandos d'espectador NOMÉS s'anuncien amb el cooperatiu actiu (si el parche no existeix, passats 3 s s'anuncien igualment com a recurs, i a 8 s surt l'avís). `tick()` cada 2 s des del relé fa que no calgui esperar que xCloud sondegi els mandos; `keepsCoOp()` actualitza les ranures abans de respondre (settings-manager/ratolí/teclat l'apaguen en començar la partida).
- Proves: 54/54 (noves: nova partida i ordre d'anunci). No verificat amb xCloud real.

## 1.261121.0003 — només visual (ajustos del relé)

- Els desplegables «Resolució màxima» i «Fotogrames del relé» s'estiraven fins a l'alçada de la nota llarga (la fila d'ajustos és un flex amb estirament). Ara `align-self: center` dins de `.bx-settings-row` i les dues notes són més curtes. Cap canvi de lògica: mandos i relé idèntics a la 0002.

## 1.261121.0004 — Google TV / Android TV (APK 1.1.0)

- Mateix APK per a mòbil i tele (detecció `UiModeManager`/`FEATURE_LEANBACK`); al mòbil no canvia res. Vegeu GOOGLE_TV.md.
- Manifest: `android.software.leanback`, micròfon i mando com a no requerits, `LEANBACK_LAUNCHER`, bàner (`drawable-xhdpi/xxhdpi/tv_banner.png`).
- `UiKit`: botons amb estat de focus (vora blanca) i text ×1,3 a la tele; `StartActivity` envia a la pantalla nova a la tele (ja té navegació per fletxes i mando); «Enrere» ×2 per sortir; tecla Menú/Ajustos/Info → ajustos de l'script (`XCAT.openSettings`) o menú del visor (`__xcatMenu`).
- Script: `hostNeedsPad()` és fals a Android TV (`AppInterface.isTv()`), perquè el mando digital tàctil no es pot tocar.
- **Kotlin/XML NO compilat ni provat en cap tele** (aquest entorn no té SDK d'Android): només revisat (XML ben format, claus equilibrades). Proves del relé 54/54.

## 1.261122.0001 — control del jugador 1 amb permís de l'amfitrió

- Nou ajust «Control del jugador 1 dels espectadors»: **Lliure** (per defecte, tot igual que abans) o **Cal el permís de l'amfitrió (un alhora)**.
- Amb permís: un espectador que comparteix el jugador 1 (mode compartit, o triant-lo) queda en espera i les seves ordres s'ignoren. L'amfitrió rep un avís («X demana el control…») i al tauler del relé (Ctrl+Alt+R) té «✔ Dona el control del J1» / «✋ Retira el control». Donar-lo a un altre retira l'anterior; en marxar l'espectador es perd el permís. El visor mostra «J1 · ✋ espera» o «J1 · ✔».
- L'amfitrió sempre conserva el seu mando. Només afecta el jugador 1 compartit: els jugadors 2–4 no canvien.
- Proves: 56/56 (2 de noves: lliure i amb permís).

## 1.261124.0001 — renovació visual estil Xbox (només CSS)

- Nova identitat visual segons la guia d'Xbox.com: Segoe UI, verd #107c10, groc #ffd800 per a etiquetes, llima #9bf00b només a les accions principals, vores rectes (0 px), franja verda superior als diàlegs i fons blanc/negre.
- **Només s'ha tocat CSS**: fitxers `src/assets/css/*.styl`, el CSS incrustat de `relay-panel.ts` i del botó de `new-site-support.ts`, i el bloc `<style>` de `relay/viewer.html` i `desktop/start.html`. Cap línia de JS/lògica.
- `dist/xcloud-catala.user.js` s'ha generat substituint només el bloc CSS del fitxer anterior (el JS queda idèntic). Les còpies d'`android/app/src/main/assets/` estan sincronitzades.
- No verificat en pantalla real: cal revisar-ho al navegador/dispositiu.

## Repàs general (nov. 2026) — tres opcions a l'inici i fins on convé personalitzar

### On érem
- **Electron** (`desktop/main.mjs` + `desktop/start.html`) i **Android** (`StartActivity` nativa) obrien **dues** opcions:
  (1) *Xbox Cloud* → `xbox.com/play` amb l'script injectat a document-start, i (2) *Joc remot* → el relé de la xarxa local.
- A Android hi havia **dues pantalles d'inici**: la nativa (la que era l'entrada per defecte) i `start.html` (només tele o botó «Pantalla nova»).
  Per això el disseny no era el mateix a PC i a mòbil, i a mòbil la pantalla quedava amb tot apilat a baix.

### Què s'ha canviat en aquesta versió
- **Una sola pantalla d'inici** (`desktop/start.html`, còpia idèntica a `android/app/src/main/assets/start.html`) amb **tres opcions**:
  1. **Núvol** (Game Pass, sense consola) → `https://www.xbox.com/play`
  2. **Consoles** (les consoles vinculades / joc remot) → `https://www.xbox.com/play/consoles`
  3. **Xarxa local** (relé) → el panell de sempre (cerca + adreça + només mando)
- **Espai de pantalla:** al mòbil en vertical les tres targetes es reparteixen tota l'alçada (`grid-auto-rows: 1fr`); en pantalla ampla
  (PC, tauleta, tele apaïsada) passen a tres columnes d'alçada continguda i centrades. Icones i tipografia escalen amb `clamp()`.
- **Android:** `StartActivity` (l'activitat del llançador) ara **obre sempre `StartWebActivity`** i la pantalla nativa queda com a recurs
  (botó «Pantalla clàssica» al peu de `start.html`, que surt només quan la tele passa 12 s sense cap entrada, o
  `adb shell am start -n cat.xcloud.catala/cat.xcloud.StartActivity --ez classic true`).
  Per tornar enrere: treure el `startActivity(... StartWebActivity ...)` de `StartActivity.onCreate`.
- Pont nou: `XcatAndroid.play('cloud'|'consoles')` i `XcatAndroid.classic()`; a PC `xcloud:play` accepta `{ mode, skipStart }`
  (manté compatibilitat amb el booleà antic). `MainActivity` decideix la URL inicial amb l'extra `mode`.
- Menú de l'app de PC: «Núvol (Game Pass)» (Ctrl+Shift+X) i «Les meves consoles» (Ctrl+Shift+C).

### Login des del mòbil a una Android TV / Google TV (avaluació, nov. 2026)
Pregunta: que l'usuari iniciï sessió a la tele des de l'app del mòbil, com fan les apps oficials d'Xbox a les Smart TV.

**Què s'ha comprovat (28/11/2026)**
- **Sí que existeix** una pàgina oficial de codi per a tele: `https://play.xbox.com/auth/device-code` (200). S'hi arriba des de
  `https://www.xbox.com/<locale>/play/login/deviceCode` (la ruta distingeix **majúscules**; en minúscules torna a `/play`).
  Mostra: «1. Escanea el código QR o ve a: www.xbox.com/tvsetup» + «2. Escribe este código: XXXXXXXX» (8 caràcters) + un QR.
  Aprovat el codi des del mòbil, la **sessió queda a la tele**: la completa la mateixa web, sense tokens propis ni res a injectar.
- El formulari de Microsoft (`login.live.com`) **no** ofereix «inicia sessió des d'un altre dispositiu» (provat amb *user-agent* de
  TV i d'escriptori: mateix HTML), però ja no cal: Xbox té la seva pròpia pantalla de codi.
- Queda **descartat** (i no s'ha implementat) fer-ho amb tokens propis (device authorization grant + escriure la memòria d'MSAL)
  o copiant la sessió entre dispositius: no calen i són fràgils o poc respectuoses amb les condicions de Microsoft.

**Què s'ha fet**
- `MainActivity` (Android): `DEVICE_CODE_URL = https://play.xbox.com/auth/device-code` i `mode=login` per obrir-la directament.
- **A la tele, automàtic:** si el WebView cau en una pàgina de login de Microsoft (`login.live.com`, `login.microsoftonline.com`)
  o d'autenticació d'Xbox (`/auth/signin`, `/login…`), es passa sol a la pàgina de codi (`maybeUseDeviceCode`).
- **No segresta el login normal:** el salt és **un sol intent per sessió tancada** (`deviceCodeAttempted`). Si el codi caduca, si
  falla o si l'usuari en surt, es queda al login normal de Microsoft i no el torna a empènyer al codi. L'intent es rearma
  **en iniciar sessió**: `consoles-probe.js` mira el testimoni GSSV del `localStorage` (clau directa i, si canvia, `Auth.User.*`)
  i avisa l'app (`AppBridge.onSignedIn()` → `signedIn()`), així que no cal cap segona sonda ni pot quedar-se desarmat si
  Microsoft reanomena la clau directa. No s'hi passa mai des de la pàgina de codi: un testimoni vell hi rearmaria el salt
  i tornaria a fer codi → login → codi. El salt gastat també es desa a l'activitat, de manera que recrear-la (memòria,
  rotació) no el torna a armar. «Enrere» sempre surt: com que el salt ja s'ha gastat, tornar a la pantalla de login no hi
  torna a caure (abans eren 3 redireccions per sessió i «Enrere» podia quedar atrapat en bucle).
- **Panell «Les meves consoles»:** la llista desada es llegeix cada cop que s'obre el panell. Iniciar sessió tanca la
  pantalla d'inici (`finishAffinity`), així que en tornar-hi l'activity és nova i no hi ha cap represa de la vella (abans hi
  havia un hook a `StartWebActivity.onResume` que en aquest flux no s'arribava a veure mai; s'ha tret).
- **Tornada automàtica en iniciar sessió amb codi:** quan la sonda desa la llista de consoles (`AppBridge.saveConsoles()`),
  `MainActivity.consolesSaved()` tanca la web i obre la pantalla d'inici amb `consoles=true`, que carrega
  `start.html?consoles=1` i hi deixa el panell obert amb la llista nova. Es fa en desar la llista i no en detectar el
  testimoni (`signedIn()`) perquè el testimoni es veu abans que acabi la consulta a xHome: navegar-hi abans deixaria el
  panell amb la llista vella. Només passa si l'activitat és el flux de codi (`codeLoginFlow`: `mode=login` o el salt
  automàtic de la tele), un sol cop per activitat (`loginReturned`), i la pantalla d'inici és un asset local sense sonda,
  així que no hi ha bucle amb la pàgina de codi. Si la consulta a xHome falla i no es desa res, no es navega: «Enrere» des
  de l'arrel de la web també obre la pantalla d'inici amb el panell (`codeLoginFlow`).
- Pantalla d'inici: botó **«Inicia sessió des del mòbil»** al panell **Les meves consoles** (`XcatStart.login()` /
  `Bridge.login()`), que obre aquesta pantalla des de qualsevol dispositiu. A l'app de PC, menú *Inicia sessió des del
  mòbil (codi)* (Ctrl+Shift+L).
- **«Pantalla clàssica» amagada:** el botó del peu no es veu de sortida. `start.html` el mostra al cap de 12 s sense cap
  entrada (tecles, ratolí o mando). Si l'app s'ha penjat el temporitzador no corre i el botó no surt mai, així que mirar-lo
  també indica si la pantalla encara respon. Un cop surt es queda: si s'amagués en prémer una fletxa, amb el comandament
  no s'hi podria arribar mai.
- **Navegació amb comandament i mando:** `start.html` mou el focus per geometria (`moveFocus`, el més proper en aquella
  direcció i amb volta al final de la fila) en lloc de recórrer només les tres targetes. Chromium no fa navegació espacial
  al WebView, i sense això els botons del peu i els dels panells quedaven fora de l'abast; el botó A del mando activa
  l'element amb focus (no només les targetes) i les fletxes també funcionen dins dels panells, excepte als camps de text,
  on mouen el cursor.

### Es pot fer una capa pròpia de login i de consoles? (la pregunta de fons)
Resposta curta: **el login, no** (no val la pena i probablement incompleix les condicions); **la navegació i la llista de consoles, sí**.

- El login d'xbox.com és **Microsoft (MSA) + XSTS**. Els testimonis queden al `localStorage` de la pàgina
  (`Auth.User.*`, `xboxcom_xbl_user_info`); l'script ja en llegeix un (`http://gssv.xboxlive.com/`) per parlar amb
  `xhome.gssv-play-prod.xboxlive.com/v2/login/user` (`offeringId: "xhome"`) i obtenir la llista de consoles (`RemotePlayManager`).
- Fer el login "a la nostra manera" voldria dir: **client ID propi** a Microsoft, redirecció OAuth, bescanvi XSTS, i després
  les APIs de sessió/streaming d'xCloud (títols, `/sessions`, negociació WebRTC/ICE). Són APIs **no documentades**, canvien sense avís
  i el propi codi de la web negocia la sessió: l'script enganxa el `StreamSession` de la pàgina. Replicar-ho trencaria a cada canvi
  i, a més, fer servir credencials d'una altra aplicació incompleix les condicions de Microsoft. **Recomanació: no.**
- El que sí que és segur i ja és mig fet: **la web fa el login i nosaltres fem la resta**. La llista de consoles es pot mostrar en una
  pantalla pròpia (targetes amb nom, estat i «Engega / Connecta») i entrar directament a `play/consoles/launch/{serverId}`,
  que ja és el que fan `RemotePlayDialog` i `createConsoleShortcut`. Seria el següent pas natural, dins el WebView.
- **Game Pass com a opció pròpia:** fet, la targeta *Núvol* obre el catàleg; la de *Consoles*, el joc remot. Totes dues rutes són reals
  (comprovat per HTTP: `xbox.com/play` → `play.xbox.com/`, `xbox.com/play/consoles` → `play.xbox.com/remoteplay`).

### Pantalla pròpia de consoles (nov. 2026)
- **Què fa:** la targeta *Consoles* ja no obre la web, sinó un panell propi («Les meves consoles») amb una targeta per consola:
  nom, estat (**Encesa / En espera / Apagada / Desconeguda**) i botó **Connecta**, que entra directament a
  `https://www.xbox.com/play/consoles/launch/{serverId}` (sense passar per la llista de la web). A sota hi ha el botó
  «Obre la web d'Xbox (consoles)», per gestionar-les o afegir-ne.
- **D'on surt la llista:** de `desktop/consoles-probe.js` (còpia a `android/app/src/main/assets/`), una sonda petita que
  s'executa **dins de la pàgina d'xbox.com** quan ja hi ha la sessió. Fa el mateix camí que `RemotePlayManager` (testimoni GSSV
  del `localStorage` → `POST /v2/login/user` amb `offeringId: "xhome"` → `GET {baseUri}/v6/servers/home?mr=50`) i desa
  `{id, name, state, type}` a les preferències de l'app (`AppInterface.saveConsoles` a Android, `XcatDesktop.saveConsoles` a PC).
  Si la lectura surt buida **no esborra** la llista anterior (pot ser un error temporal d'xHome).
- **No depèn de l'script injectat** (el bundle no exposa `RemotePlayManager` a `window`), així que no cal tocar `src/` ni `dist/`.
- Pont nou: `XcatAndroid.consoles()` / `XcatAndroid.launch(id)` i, a PC, IPC `consoles:list` / `consoles:launch` /
  `consoles:save`. `MainActivity` accepta l'extra `consoleId` i `onPageFinished` hi injecta la sonda (només dominis `xbox.com`).
- Menú de PC: «Les meves consoles (llista pròpia)» (Ctrl+Shift+C, obre el panell) i «Obre les consoles a Xbox» (Ctrl+Shift+O).
- «Enrere» d'Android i tecles/mando: `Escape`/B tanquen el panell de consoles igual que el de xarxa local.

### Pantalla d'inici en pantalles grans i tornada a l'inici (nov. 2026)
- **Targetes compactes:** a partir de 780 px d'amplada, les tres opcions ja no ocupen mitja pantalla d'alçada: cada targeta és una
  fila ampla i baixa (icona a l'esquerra, títol i subtítol a la dreta) d'entre 150 i 230 px. Al mòbil en vertical no canvia res
  (les targetes segueixen repartint-se l'alçada). La regla `@media` va **després** de les regles base de `.pick`; si es torna a moure
  abans, el `flex-direction: row` no s'aplica (les regles base el sobreescriuen).
- **Tornar a les tres opcions des d'Android:** «Enrere» a l'arrel de la web (quan `webView.canGoBack()` és fals) ja no tanca l'app:
  obre `StartWebActivity` i acaba `MainActivity`. Des de la pantalla d'inici, «Enrere» sí que surt de l'app. S'ha tret el comptador
  `lastBackAt` i l'avís «Prem Enrere un altre cop» de la tele, que ja no s'assoleix.
- A l'app de PC ja hi era: menú «Pantalla d'inici» (Ctrl+Shift+H), i ara també «Les meves consoles» (Ctrl+Shift+C).

### Repàs general (29/11/2026) — l'app de PC no mostrava la consola del compte

- **Causa (l'app Windows/Electron):** `consoles-probe.js` no era a la llista `build.files` de `desktop/package.json`, així que
  no entrava a `app.asar`. En l'app empaquetada `loadConsolesProbe()` fallava sempre, la sonda no s'executava mai i el panell
  «Les meves consoles» quedava buit encara que la web d'Xbox sí que mostrés la consola. **Arreglat:** afegit el fitxer a
  `build.files`; cal tornar a fer `npm run pack` / `npm run dist` (els `.exe` de `desktop/release` ja s'han refet).
- **Una sola sonda per document:** la sonda es podia injectar més d'un cop (càrrega completa i canvis de ruta de la SPA) i cada
  passada fa un `/v2/login/user` a xHome, que la consola compta com un inici de sessió. Ara `window.__xcatConsolesProbe` la
  talla al segon intent, s'executa en acabar la càrrega, i a la ruta d'una partida (`/launch/`) no s'hi injecta gens.
- **La sonda reintenta i deixa rastre:** intents a 1, 3, 6 i 10 s (el testimoni pot apareixer una mica més tard), línies
  `[xcat] sonda: …` a la consola de la pàgina (que l'app recull al seu log) i `[desktop] Consoles desades: …` al procés principal.
- **Error de l'script (afecta les dues apps):** `window.fetch` està interceptat i `XhomeInterceptor.handle()` assumia que sempre
  rebia un `Request`; amb una URL en text (com la de la sonda) petava amb `request.clone is not a function`. **Arreglat** a
  `src/utils/network.ts`: si arriba text o `URL`, es converteix en `new Request(url, init)`.
- **Punt mort a la pantalla d'inici del PC:** «Pantalla clàssica» és una pantalla només d'Android. A l'escriptori sortia al cap
  de 12 s d'inactivitat i en prémer-la petava (`api.classic` no existeix). Ara, si l'API no ofereix `classic`, el botó no es crea.

### Verificat
- `desktop/start.html` carregat al navegador a 412×915 (vertical) i 1280×760: tres targetes, sense desbordament, el panell de
  *Xarxa local* obre i llista amfitrions.
- Sintaxi de `desktop/main.mjs`, `desktop/preload.cjs` i del `<script>` de `start.html` (`node --check`).
- `desktop/start.html` i la còpia d'`android/.../assets/start.html` són idèntiques (`diff`), igual que `consoles-probe.js`.
- Panell «Les meves consoles» provat al navegador (mode previsualització amb dades d'exemple): s'obre des de la targeta i amb
  `#consoles`, mostra nom + estat + «Connecta», `Escape` i `__xcatBack()` el tanquen.
- Pantalla d'inici mesurada en ample: 1280×760 → targetes de 380×167 px; 1024×700 → 324×154 px; cap desbordament i subtítols
  en una línia. Al mòbil (412×915) no s'ha tocat res.
- **Electron executat amb una sessió real (29/11/2026):** app empaquetada a `desktop/release/win-unpacked`, oberta a
  `xbox.com/play/consoles`: la sonda s'executa un sol cop, llegeix la consola del compte i la desa (`[desktop] Consoles desades: XBOX`).
  Pantalla d'inici comprovada per CDP (`--remote-debugging-port`): el panell mostra la consola amb el seu estat i el botó
  «Pantalla clàssica» ja no hi és.
- `asar list` de l'app empaquetada: `consoles-probe.js` ja hi és.
- Sintaxi de `desktop/consoles-probe.js`, `desktop/main.mjs` i del `<script>` de `start.html` (`node --check`); `bun build.ts` i
  `./gradlew assembleDebug` correctes.

### No verificat
- **Kotlin no provat en dispositiu** (només compilat): els canvis de `MainActivity` (sonda fora de `/launch/`, sortida neta de la
  partida) estan revisats i compilats, però no executats en una tele.
- La llista de consoles a l'Android depèn de la mateixa sonda; el reintent i el log nous no s'han vist en un dispositiu.
- El redireccionament a `play.xbox.com/remoteplay` es va comprovar el 28/11/2026; si Microsoft canvia la ruta, n'hi ha prou d'ajustar
  `CONSOLES_URL` (`desktop/main.mjs` i `MainActivity.CONSOLES_URL`).
- La connexió directa a la consola des del botó «Connecta» del panell no s'ha provat en marxa (sí que s'ha vist la consola i el
  seu estat a la llista).
- Si xHome canvia el camí del testimoni o la ruta `/v6/servers/home`, el panell quedarà buit (no trenca res) i caldrà ajustar
  `consoles-probe.js`; el que fa la web (`RemotePlayManager`) és la referència.
