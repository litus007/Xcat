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
