# xCloud Català

Millora l'experiència d'**Xbox Cloud Gaming (xCloud)** a [xbox.com/play](https://www.xbox.com/play), totalment en català i amb un **adaptador de mandos** per jugar amb qualsevol mando (PlayStation, Nintendo, genèrics Bluetooth/USB…), no només amb un d'Xbox.

> Aquest projecte és un derivat (fork) d'un projecte de codi obert amb llicència MIT. Consulta [`LICENSE`](LICENSE).
> No està afiliat a Xbox ni a Microsoft. Totes les marques pertanyen als seus propietaris.

## Què inclou

- Interfície 100 % en català. No es descarrega cap traducció d'internet.
- **Cap connexió a servidors de tercers**: sense comprovació d'actualitzacions, sense llistes remotes, sense fonts externes.
- **Adaptador de mandos** (mando virtual Xbox): tradueix qualsevol mando a un mando Xbox estàndard.
  - Perfils automàtics per a DualShock 4, DualSense, Switch Pro Controller, Joy-Con, 8BitDo i mandos genèrics.
  - Assistent d'assignació manual: prem cada botó i es desa el perfil per a aquell mando.
  - Disposició Nintendo (A↔B, X↔Y) i zona morta de palanques configurables.
- **Mando digital en pantalla**: mando Xbox virtual tàctil (palanques, botons, gallets, creueta). Es fusiona amb el mando físic o el substitueix. Doble toc a una palanca = L3/R3.
- **Millores del joc remot i de la xarxa** (Configuració → Transmissió → Xarxa i connexió):
  - **Indicador de connexió**: mostra si la partida va per la xarxa local, per internet o per un relay, amb el ping.
  - **Reconnexió automàtica**: si la sessió cau o s'encalla, reintenta fins a 3 cops (3, 6 i 12 s) amb botó per cancel·lar.
  - **Perfils per tipus de xarxa**: resolució i taxa de bits diferents amb Wi-Fi/cable o amb dades mòbils. No modifica la teva configuració guardada.
  - **Mode de baixa latència**: buffer de vídeo mínim.
  - **Perfil de xarxa per joc**: a la configuració, durant una partida, pots assignar un perfil (Wi-Fi, mòbil, cap) només a aquell joc.
  - La pantalla no s'apaga durant la partida.
- **Web clàssica o web nova:** a la pantalla d'inici de l'app es pot triar entre `xbox.com/play` (clàssica) i `play.xbox.com` (nova).
- **Catàleg de jocs del Núvol:** graella pròpia amb caràtules; es desa amb data i es renova sola cada dia.
- **Repetidor a la xarxa local**: reenvia la partida a altres dispositius (navegador) amb els seus mandos, des del PC (`relay/`) o des de l'APK.
- **Còpia de seguretat** de la configuració, els perfils de mando i els presets (exporta/importa un fitxer JSON).
- **Prova de freqüència del mando**: mesura quants informes per segon arriben del mando (Bluetooth, cable, adaptador).
- Renderitzadors WebGL2/WebGPU, millora de nitidesa, estadístiques, ratolí i teclat, mando tàctil, dreceres, captures de pantalla…

## Com compilar

Necessites [Bun](https://bun.sh).

```bash
bun install
bun build.ts --variant full          # genera dist/xcloud-catala.user.js
bun build.ts --variant full --pretty # versió llegible (per depurar)
```

Instal·la el fitxer `dist/xcloud-catala.user.js` amb Tampermonkey o Violentmonkey.

## Guia ràpida: executar-ho des del PC (Windows)

L'script és un *userscript*: no és un programa que s'obre sol, sinó codi que una extensió del navegador (Tampermonkey o Violentmonkey) injecta dins de la pàgina `xbox.com/play`.

1. **Instal·la Bun** (només cal per compilar). A PowerShell: `powershell -c "irm bun.sh/install.ps1 | iex"` i tanca i torna a obrir la terminal.
2. **Compila l'script.** Des de la carpeta del projecte (p. ex. `D:\git\xcloud-catala`):
   ```powershell
   bun install
   bun build.ts --variant full
   ```
   Això crea `dist\xcloud-catala.user.js`. Si la primera vegada falla amb «Could not resolve ./patches/...», torna-ho a executar (ja està corregit, però és el primer indici si es fa servir una còpia antiga).
3. **Instal·la Tampermonkey** al navegador (Chrome, Edge o Firefox).
   - A Chrome/Edge recents, a `chrome://extensions` → Tampermonkey → *Detalls*, activa **«Permet scripts d'usuari»** (o el mode de desenvolupador) si l'script no s'executa.
   > **Actualitzacions:** cada compilació genera un `@version` més alt automàticament (`1.AAMMDD.HHMM`). Tampermonkey només ofereix actualitzar si el número puja; amb una versió fixa (`1.0.0`) sempre diu «reinstal·lar». Si l'instal·les des d'un enllaç *raw* de GitHub, fes *commit* de `dist/xcloud-catala.user.js` i espera uns minuts (GitHub cacheja el *raw*) abans de comprovar actualitzacions.
   > **Si la pàgina d'Xbox es queda en blanc o penjada:** l'script ha d'executar-se a *document-start*. Si Tampermonkey l'injecta tard ara l'script se salta i es veu un avís «massa tard»: recarrega amb Ctrl+F5 i comprova que a Tampermonkey l'script té «Executa a: document-start» i que cap altre script d'Xbox (o la mateixa extensió «better-xcloud») no es carrega a la vegada.
   > **Web nova d'Xbox (play.xbox.com, nov. 2026):** Microsoft està passant tothom a `https://play.xbox.com` (una aplicació diferent de `xbox.com/play`). L'script ara també s'hi activa (`@match https://play.xbox.com/*`) en **mode experimental**: funcionen les parts que no depenen del codi del joc (mandos, relé, mando digital, vídeo/WebRTC) i apareix un botó flotant «xCloud Català ⚙» per obrir els ajustos. Els parches del codi d'xCloud (resolució forçada, Remote Play, etc.) estan fets per a la web clàssica i encara no s'hi apliquen. Per usar-los tot, entra a `https://www.xbox.com/ca-ES/play` (si et redirigeix: Ajustos → «Funcions de previsualització» desactivat, o «Exit preview»).
   > **A play.xbox.com l'script va en «mode prudent»:** no toca res fins que la pàgina s'ha hidratat (uns 4 s després de carregar) i no aplica els parches de la web clàssica (`Function.prototype.bind`, historial, xarxa, WebGL, comandament tàctil, telemetria). Si encara hi ha alguna cosa que no va, pots desactivar mòduls un a un sense recompilar: a la consola `localStorage['xcat.skip']='gamepad'` i recarrega (valors: `gamepad`, `virtualpad`, `relay`, `rtc`, `video`, `css`, `button`; separats per comes; `all` desactiva tot l'script). Per desfer-ho: `localStorage.removeItem('xcat.skip')`.
   > **Com saber si l'script s'ha executat:** obre la consola (F12). Ha de sortir la línia `[xCloud Català] v… carregat a …` i, si escrius `XCAT`, ha de respondre amb la versió. Si no surt res, Tampermonkey no l'ha executat: reinstal·la l'script (cal perquè Tampermonkey apliqui el nou `@match`) i revisa «Permet scripts d'usuari».
   > **Tampermonkey no executa res:** a Chrome/Edge actuals cal activar **«Permet scripts d'usuari»** (o el mode desenvolupador) a la pàgina d'extensions → Tampermonkey → Detalls.
4. **Afegeix l'script:** Tampermonkey → *Crea un script nou*, esborra el contingut, enganxa-hi tot el fitxer `dist\xcloud-catala.user.js` i desa (Ctrl+S). També pots arrossegar el fitxer a la finestra del navegador i acceptar la instal·lació.
5. **Obre** [xbox.com/play](https://www.xbox.com/play) i inicia sessió. L'script afegeix el seu botó de configuració a la capçalera i la pàgina queda en català.
6. **Cada vegada que canviïs el codi**, torna a compilar i enganxa el nou fitxer (o activa a Tampermonkey l'actualització des de fitxer local).
7. **Mandos:** connecta el mando al PC (USB o Bluetooth), prem un botó i activa l'adaptador a Configuració → Mando → *Adaptador de mandos*.

> Des del PC no es poden fer servir les funcions que necessiten l'app d'Android (ratolí natiu a mòbil, desar captures a la galeria…); a l'escriptori el ratolí i teclat ja funcionen amb l'API del navegador.

## Aplicació Android (APK)

El directori `android/` conté una app mínima (WebView) que carrega `xbox.com/play` i hi injecta l'script abans que s'executi la pàgina.

L'app implementa el pont `AppInterface`: ratolí i teclat natius (amb un servidor local només accessible des de l'app), captures a *Imatges/xCloud Català*, còpies a *Descàrregues*, vibració del dispositiu i dreceres a la pantalla d'inici.

L'app té una sola pantalla d'inici (la mateixa que la de PC) amb tres opcions: **Núvol** (Game Pass, sense consola), **Consoles** (les consoles vinculades i el joc remot) i **Xarxa local** (unir-se a la partida d'un altre dispositiu). A Android ocupa tota la pantalla; la pantalla d'inici nativa queda com a recurs («Pantalla clàssica», que surt al peu quan la tele passa una estona sense cap entrada).

Mentre l'app llança una consola o un joc, o actualitza l'estat de les consoles, la web oficial d'Xbox queda tapada per una capa pròpia (connecting/error) i no es veu mai. Si alguna cosa falla, surt un error en català amb **Torna-ho a provar** i **Torna a l'inici**. L'estat de cada consola surt de l'última lectura real: si és vell o desconegut, diu «Desconeguda» amb l'hora de l'última lectura. El botó **↻ Actualitza l'estat** fa la consulta en segon pla i torna al panell amb la llista nova. La graella de jocs del Núvol es desa amb data, es renova sola cada dia i permet entrar directament a cada joc (també té **↻ Actualitza el catàleg**).

Al peu de la pantalla d'inici hi ha el selector **Web: Clàssica / Nova** (tria `xbox.com/play` o `play.xbox.com`) i el botó **Copiar diagnòstic** (versió, web triada, relé, nombre de consoles i de jocs, última lectura i últim error; sense testimonis ni dades personals).

**Opció A, sense instal·lar l'SDK:** puja el projecte a un repositori teu de GitHub i executa l'acció *Construeix l'APK* (pestanya Actions). Descarrega l'APK de l'artefacte `xcloud-catala-apk` i instal·la'l al mòbil (cal permetre fonts desconegudes).

**Opció B, en local:** compila primer l'script (`bun build.ts --variant full`), obre la carpeta `android/` amb Android Studio i fes *Build → Build APK(s)*.

## Aplicació d'escriptori (PC)

La carpeta `desktop/` conté una app Electron amb el mateix relé local integrat i la mateixa pantalla d'inici que l'app d'Android.

```bash
bun build.ts --variant full          # genera dist/xcloud-catala.user.js
cd desktop
npm install
npm start                            # obre l'app
npm run dist                         # crea l'instal·lador (release/)
```

- **Capa pròpia:** en llançar una consola, un joc o actualitzar l'estat de les consoles, la web oficial d'Xbox no es veu: es tapa amb una capa pròpia fins que el vídeo ja es reprodueix (o fins que la sonda desa la llista). Si falla, surt una pantalla d'error en català amb **Torna-ho a provar** i **Torna a l'inici**.
- **Consoles:** llista amb nom i estat honest (si la lectura és vella, «Desconeguda» i quan es va veure). El botó **↻ Actualitza l'estat** llegeix l'estat ara mateix amb la web amagada.
- **Núvol (Game Pass):** graella de jocs desada per la sonda del catàleg. En triar un joc s'entra directament a `/play/launch/<slug>/<productId>`. El primer cop, si encara no hi ha catàleg, l'app el prepara amb la capa pròpia i torna a la graella; si no es pot llegir a temps, deixa oberta la web del Núvol perquè puguis jugar igualment. El catàleg es renova sol passat un dia (o amb **↻ Actualitza el catàleg**); si la lectura nova falla, es queda l'últim catàleg desat.
- **Web clàssica o nova:** selector **Web: Clàssica / Nova** al peu de la pantalla d'inici (es desa a les preferències).
- **Finestra:** l'app recorda la mida i la posició de la finestra (i si estava maximitzada).
- **Tornar de l'error:** **Torna a l'inici** (o `Esc`) torna al panell d'on s'havia sortit: la graella de jocs o les consoles.
- **Diagnòstic:** botó **Copiar diagnòstic** al peu (copia un text amb versió, relé, web, consoles, catàleg i últim error).
- Proves: `npm run test:cover` (lògica de la capa i dels botons), `npm run test:probes` (sondes de consoles i catàleg) i `npm run test:smoke` (engega Electron de debò contra un servidor local que fa d'xbox.com i comprova els fluxos reals: actualitzar consoles, preparar el catàleg, error i botons «Torna-ho a provar» i «Torna a l'inici»). `npm run test:desktop` executa les dues primeres.

## Repetidor: veure la partida en més dispositius

Un dispositiu (l'**amfitrió**) rep la partida de la consola o del núvol i la reenvia, per la xarxa local, a altres dispositius (**espectadors**). Cada espectador pot jugar amb el seu mando, amb el mando tàctil o amb el teclat, i la consola els veu com a **jugadors reals** (2, 3 i 4) mentre l'amfitrió juga en remot.

> Fes-ho servir amb la teva pròpia consola i amb persones de casa. Reenviar una sessió de Game Pass Cloud a altres persones pot incomplir les condicions de Microsoft.

### Com s'hi entra
- **Amb aprovació (recomanat):** l'espectador demana accés i a la pantalla de l'amfitrió apareix «Permet / Permet sempre / Rebutja». Amb «Permet sempre» aquell dispositiu entra sol la propera vegada.
- **Amb PIN:** el PIN es veu a la píndola de sota a l'esquerra de la partida (i a la finestra del relé al PC).

### Amfitrió al PC
1. Obre una terminal a la carpeta del projecte i executa `bun relay/relay.mjs` (o `bun run relay`). Mostra el **PIN** i l'adreça. Si Windows pregunta pel tallafoc, permet-ho a *Xarxes privades* (necessita TCP 8787 i UDP 8788).
2. A xbox.com/play, a Configuració → Transmissió → **Repetidor**, activa *Comparteix la partida amb altres dispositius*.
3. Inicia la partida. Veuràs el PIN, l'adreça i, quan hi hagi espectadors, quants mandos envien dades (🎮).

### Amfitrió a Android (APK)
No cal cap programa: el relé va dins de l'app. A la pantalla d'inici tria *Jugar*, activa el repetidor a la configuració i inicia la partida.

### Espectador
- **App d'Android:** a la pantalla d'inici tria **«Unir-me a una partida de la xarxa»**. Les partides apareixen soles (PC o mòbil amb el repetidor actiu); toca'n una i espera que l'amfitrió t'accepti. Els mandos físics funcionen directament.
- **Qualsevol navegador:** obre l'adreça (p. ex. `http://192.168.1.20:8787`) i escriu el PIN, o prem *Demana accés*.

### Mandos dels espectadors
- **Comparteixen el jugador 1** (per defecte): els mandos dels espectadors se sumen al del jugador 1.
- **Un jugador per espectador**: cada espectador és un mando independent. **La ranura 0 (jugador 1) és sempre de l'amfitrió**; els espectadors són els jugadors 2, 3 i 4. L'script activa sol el *cooperatiu local* mentre hi ha espectadors i el torna a deixar com el tenies quan marxen. Que la consola ho accepti depèn del joc i de la consola: alguns jocs només admeten un mando en joc remot.
- Als **navegadors** només es llegeixen mandos físics en pàgines segures (HTTPS); com que l'adreça local és HTTP, poden no funcionar. A Chrome/Edge es soluciona amb `chrome://flags/#unsafely-treat-insecure-origin-as-secure` (afegeix-hi l'adreça i reinicia). El mando tàctil i el teclat funcionen sempre, i a l'app d'Android els mandos físics funcionen sense res més.

### Funcions avançades del relé (guia)
El relé deixa que altres dispositius de la mateixa Wi-Fi vegin la teva partida i hi juguin. S'activa a *Ajustos → Relé*. Mentre hi ha partida, **Ctrl+Alt+R** (o un clic a la bombolla del relé) obre el tauler «📡 Compartir partida».

| Funció | Què fa | On es configura |
| --- | --- | --- |
| **Codis QR** | El tauler mostra un QR per al vídeo + mando i un altre per al mode «només mando». L'enllaç porta el PIN i entra directament. | Tauler (Ctrl+Alt+R) |
| **Només mando** | El dispositiu no rep vídeo: és un mando virtual (o hi connectes un mando físic). Latència mínima. Ideal: partida a la TV/ordinador i mòbil de mando. | Casella a la pantalla d'entrada del visor |
| **Vibració** | La vibració del joc arriba al dispositiu que fa de mando (vibra el mòbil, o els motors d'un mando físic). | Visor ⚙ → Vibració |
| **Giroscopi** | Gira el mòbil per apuntar (palanca dreta); opcionalment només mentre prems LT. | Visor ⚙ → Moviment |
| **Volant** | Inclina el mòbil com un volant (palanca esquerra X), amb calibratge. | Visor ⚙ → Moviment |
| **Disposicions del mando** | Estàndard, una mà o cursa; mirall (esquerrans), mida, opacitat i botons que es queden premuts (accessibilitat). Es poden desar **per joc**. | Visor ⚙ → Disposició |
| **Latència** | El visor mostra la latència d'entrada i una estimació del vídeo (xarxa + buffer + descodificació) i ajusta sol un petit buffer per evitar talls. | Visor ⏱ / ⚙ |
| **Canal d'entrada ràpid** | Les ordres del mando surten per un canal WebRTC sense reintents (com UDP) quan hi ha vídeo, amb el relé de reserva. | Automàtic |
| **Resolució per espectador** | Per defecte igual que l'amfitrió; es pot limitar (720p…) per alleugerir. | Ajustos → Relé |
| **Repetició instantània** | Grava en segon pla uns 30-60 s de la partida i els desa com a clip (.webm) amb **Ctrl+Alt+C**. Només a l'ordinador (no a l'app d'Android). | Ajustos → Relé |

*Privacitat:* tot passa per la teva xarxa local; no hi ha cap servidor extern. Cal el PIN (o aprovar cada dispositiu) i pots expulsar qualsevol espectador des del tauler. No exposis el port 8787 a Internet; per jugar lluny, fes servir una VPN (Tailscale, ZeroTier).

*Dependència nova:* els codis QR fan servir `qrcode-generator` (MIT). Executa `bun install` abans de compilar.

### Si no va
- *L'amfitrió es desconnecta cada mig minut:* ja està corregit (el relé envia pings i l'amfitrió un batec). Si passa, mira que no tinguis una versió antiga del relé en marxa.
- *Vull fer servir el mòbil només com a mando:* a la pantalla d'entrada de l'espectador (navegador o app) marca «🎮 Només mando (sense vídeo)». No rep vídeo: mostra el mando tàctil a pantalla completa (o fes servir un mando físic connectat al mòbil) i la partida es veu a la pantalla de l'amfitrió.
- *El vídeo dels espectadors va a batzegades:* a Ajustos → Relé hi ha «Resolució màxima per espectador»: per defecte «Igual que l'amfitrió» (si l'amfitrió demana 1080p, tots els espectadors reben 1080p i mai es baixa). Amb un límit (720p, 540p…) el vídeo és més lleuger i l'script baixa la resolució sol quan la CPU del dispositiu que comparteix va justa.
- *Es perd la imatge o la connexió:* l'espectador reintenta sol (la pantalla d'inici/PIN només torna a sortir si l'amfitrió el rebutja o l'expulsa). Si el vídeo s'atura, demana una connexió nova a l'amfitrió; un dispositiu que ja havia entrat torna a entrar sense demanar permís durant 2 minuts. A Android l'app manté la Wi-Fi en alt rendiment mentre és visible.
- *Es veu però no se sent:* a l'espectador apareix un avís si l'àudio no arriba o arriba en silenci. Comprova que el joc té volum a l'amfitrió.
- *No apareixen partides a l'app:* han d'estar a la mateixa Wi-Fi (sense «aïllament de clients») i el tallafoc ha de permetre UDP 8788; sempre pots escriure l'adreça.
- *Un espectador surt repetit o es veu gris en tornar a entrar:* un dispositiu només pot tenir una sessió; si torna a entrar, substitueix l'antiga. Si el vídeo no arrenca amb so, es reprodueix mut i apareix un botó 🔊.
- *Els mandos no fan res:* a la píndola de l'amfitrió, 🎮 indica quants espectadors estan enviant dades. Si és 0, el problema és a l'espectador (permisos del navegador, vegeu dalt).

### Limitacions
- L'amfitrió ha de tornar a codificar el vídeo per cada espectador: gasta CPU i bateria i afegeix una mica de latència. Al PC va bé; al mòbil, millor amb un o dos espectadors.
- Només xarxa local (sense STUN/TURN).
- Si la pàgina d'xbox.com bloqueja la connexió a `ws://127.0.0.1` (CSP del navegador), la consola del navegador ho mostrarà. A l'APK no passa.
- Protocol i mesures de seguretat: [`relay/PROTOCOL.md`](relay/PROTOCOL.md). Proves automàtiques: `npm run test:relay` i `npm run test:cover`.

## Com utilitzar l'adaptador de mandos

1. Connecta el mando al dispositiu i prem-hi qualsevol botó.
2. Obre **Configuració → Mando → Adaptador de mandos** i activa'l.
3. Si els botons no coincideixen, prem **Assigna els botons del mando** i segueix l'assistent.

## Personalitzacions locals

- Disposicions tàctils pròpies: clau `BetterXcloud.CustomTouchLayouts` del `localStorage` (`{ "<titleId>": { "default_layout": "...", "layouts": { ... } } }`).
- Icones dels botons (PromptFont): si tens la font instal·lada al sistema, es fa servir automàticament.

## Crèdits i llicència

Llicència MIT. Es conserven els avisos de copyright originals tal com exigeix la llicència.
Inspirat en el mode de ratolí de l'emulador Yuzu, icones de [Phosphor Icons](https://phosphoricons.com) i [PromptFont](https://shinmera.com/promptfont).
