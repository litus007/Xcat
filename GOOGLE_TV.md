# xCloud Català per a Google TV / Android TV

És el **mateix APK** que al mòbil: en una tele surt a la pantalla d'inici (icona amb bàner) i s'adapta sol. Al mòbil no canvia res.

## Què canvia a la tele
- **Pantalla d'inici:** s'obre la pantalla nova (fons verd), que es mou amb la **creueta** del comandament o amb un **mando**. Botons grans i amb vora blanca al que té el focus.
- **Xbox Cloud (Jugar):** es juga amb un **mando Bluetooth/USB** connectat a la tele. Amb la creueta del comandament es naveguen els menús d'Xbox.
- **Jocs del Núvol:** en prémer *Jugar* no s'obre la portada de la web, sinó una **graella de caràtules** amb els jocs de Game Pass; en triar-ne un s'entra directe a la partida (`/play/launch/…`). La llista es desa quan obres el Núvol des de l'app (sonda `assets/catalog-probe.js`, que busca els jocs pels enllaços, pels atributs `data-*` o per les props de React, i ho deixa dit al log); si encara no n'hi ha cap, *Jugar* obre la web com sempre, i el botó *Obre la web d'Xbox* hi dona accés en qualsevol moment.
- **Tria el joc des del mòbil:** a *Jocs del Núvol*, el botó *Tria el joc des del mòbil* obre un panell amb un **codi QR**, l'adreça de la tele (`http://192.168.x.x:8790`) i un **PIN de 6 xifres**. Amb el mòbil (qualsevol navegador, a la mateixa Wi-Fi) s'escaneja el QR i ja surt la graella, sense escriure res; si no es pot escanejar, s'obre l'adreça i s'escriu el PIN. En tocar un joc, la tele mostra la caràtula i obre la partida. El PIN caduca en tancar el panell i cinc intents dolents bloquegen un minut.
- **Inici de sessió des del mòbil:** la primera vegada, Xbox demana sessió i l'app passa sola a la pàgina oficial de codi: la tele mostra un **codi de 8 caràcters i un QR** de `www.xbox.com/tvsetup`; al mòbil (o al PC) obres aquesta adreça o escaneja el QR, escrius el codi i inicies sessió allà. La tele queda identificada sense teclejar res amb el comandament. També s'hi pot anar a mà des del panell **Les meves consoles** (botó *Inicia sessió des del mòbil*) o, a l'app de PC, menú *Inicia sessió des del mòbil (codi)* (Ctrl+Shift+L). El salt automàtic és **un sol cop per sessió tancada**: si el codi caduca o prems **Enrere**, tornes al login normal d'Xbox (no et torna a portar al codi) i, un cop iniciada la sessió, el codi des del mòbil torna a estar disponible per a la propera vegada. Quan la sonda desa la llista de consoles (just després d'aprovar el codi), la tele torna sola a la pantalla d'inici amb el panell **Les meves consoles** ja obert i la llista de la sessió nova; si la consulta a xHome no arriba a desar res, la tornada es fa igualment uns segons després d'haver sortit de les pàgines d'autenticació. La sessió queda desada al WebView (galetes, incloses les de tercers), així que el núvol, les consoles i les properes obertures de l'app no tornen a demanar el login. Amb la sessió ja oberta, **Enrere** des de la web torna a la pantalla d'inici de l'app, no a la pàgina d'iniciar sessió.
- **Tecla Menú / Ajustos / Info** del comandament: obre els ajustos de xCloud Català.
- **Unir-me a una partida de la xarxa:** la tele fa de pantalla gran d'una partida d'un altre dispositiu (PC o mòbil amb el repetidor), i el mando de la tele hi juga. **Menú/Ajustos/Info** obre el menú del visor (⚙ 🎮 ✖).
- No es mostra el mando digital tàctil (la tele no té pantalla tàctil).

## Si el vídeo de la consola s'atura al primer fotograma

Símptoma: la partida es connecta, es veu un instant la consola i de cop surt un error de reproducció; la resta de l'app
funciona i al mòbil el mateix compte juga bé. El vídeo d'xCloud i del joc remot arriba per **WebRTC amb H.264** i qui el
decodifica és el **WebView del sistema** de la tele; si és vell o el compositor de la tele no pot, la partida s'atura.

1. **Actualitza el WebView** (el més important). Play Store → cerca «Android System WebView» → Actualitza (també
   «Chrome», si hi és). Cal la **versió 120 o superior** (per sota de la 79 no hi ha H.264 per WebRTC). L'app ho comprova
   en obrir-se i, si és massa antic, ho diu amb la versió instal·lada i un botó per anar a la Play Store.
2. **Activa les funcions de vídeo de WebView per a tele** (una sola vegada, no cal root). Des del PC, amb la tele
   connectada per ADB:
   ```
   adb shell am start -a "com.android.webview.SHOW_DEV_UI"
   ```
   A la tele, a **Flags**, posa **Enabled** a: `WebViewSurfaceControlForTV`, `WebViewSurfaceControl`,
   `WebViewThreadSafeMedia` i `ignore-gpu-blocklist`; i **Disabled** a `WebRtcCombinedNetworkAndWorkerThread`. Després,
   tanca del tot l'app i torna-la a obrir (els flags només s'apliquen en arrencar).
3. **Qualitat de tele ja aplicada:** l'app passa a l'script que corre en una tele (`android-tv`) i, si no hi ha res
triat, deixa **720p i 8 Mb/s** per al núvol (`stream.video.resolution`, `stream.video.maxBitrate`) i **720p** per al joc
remot (`xhome.video.resolution`). Es pot canviar al menú de configuració de l'script; si el vídeo encara no s'aguanta,
baixa la taxa de bits a 5–6 Mb/s. Amb aquesta detecció, a la tele l'script també fa servir per defecte el perfil d'agent
d'usuari de tele (*Global → Agent d'usuari*), com recomana el projecte original; si algun dia la web es queixa o no
carrega bé, posa-hi *Per defecte*.
4. **Per veure què falla de debò:** `adb logcat -s xCloudCatala` mentre intentes connectar. L'app hi escriu la consola de
   la pàgina i la versió del WebView; el motiu concret (còdec, `MediaCodec`, error de la sessió) hi surt.

## Sortir d'una partida

Amb una partida en marxa, **Enrere** deixa la partida a la web (torna a la pàgina de consoles, que tanca la connexió amb
la consola) i tot seguit tanca l'app. Sortir així evita que la consola es quedi amb la sessió oberta: si es mata l'app de
cop (des del commutador d'aplicacions), la consola pot trigar una estona a veure-la tancada i el mando pot agafar un
número de jugador diferent la propera vegada.

## Instal·lació (carregar l'APK)
1. A la tele: Ajustos → Sistema → Quant a → toca 7 cops «Compilació» (mode desenvolupador) → Opcions de desenvolupador → activa **Depuració per USB / ADB sobre la xarxa** (o instal·la «Downloader» i obre l'APK des d'una URL).
2. Des del PC: `adb connect IP_DE_LA_TELE:5555` i `adb install -r app-debug.apk`.
3. Compilar l'APK (cal Android Studio o l'SDK): des de `android/` → `./gradlew assembleDebug` → `app/build/outputs/apk/debug/app-debug.apk`. (Primer cal `bun build.ts` per generar `dist/xcloud-catala.user.js`; Gradle el copia a l'app.)

## Notes
- Cal una Google TV amb **Android 9 o superior** (minSdk 26).
- Si instal·les l'APK a la tele i la icona no surt a la pantalla d'inici, obre «Aplicacions» → «Mostra totes».
- Els canvis d'aquesta versió: `AndroidManifest.xml` (leanback, `LEANBACK_LAUNCHER`, bàner `tv_banner`), `UiKit.kt` (focus visible, detecció de tele), `StartActivity.kt`, `StartWebActivity.kt`, `MainActivity.kt`, `ViewerActivity.kt`, `AppBridge.kt` (`isTv()`), i a l'script `XCAT.openSettings` + sense mando digital a la tele.
