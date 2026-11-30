# Protocol del relé (PC `relay.mjs` i Android `RelayServer.kt`)

Tots dos relés implementen exactament el mateix protocol, de manera que l'script (`RelayHost`) i la pàgina d'espectador (`viewer.html`) no saben quin dels dos tenen al davant.

## Connexions
| Rol | URL | Requisits |
|---|---|---|
| Amfitrió | `ws://127.0.0.1:<port>/ws?role=host` | Només des del mateix dispositiu (loopback) i amb `Origin: https://www.xbox.com` |
| Espectador | `ws://<ip>:<port>/ws?role=viewer` | L'`Origin` ha de coincidir amb la capçalera `Host` (o ser `https://appassets.androidplatform.net`, la pàgina inclosa a l'app) |
| Pàgina | `GET /` | Serveix `viewer.html` (amb CSP restrictiva) |
| Detecció | UDP `8788`: paquet `XCC-DISCOVER` | Resposta JSON `{app:"xcloud-catala", v:1, name, port, hostOnline}` |

## Entrar com a espectador (dues maneres)
1. **Amb PIN:** `join {pin, name, deviceId}`. PIN aleatori de 6 xifres, comparació en temps constant, bloqueig per IP després de 5 errors (60 s).
2. **Amb aprovació (sense PIN):** `join {name, deviceId}`. El relé respon `waiting` i envia a l'amfitrió `join-request {rid, name, deviceId, ip}`.
   L'amfitrió contesta `approve {rid}` o `deny {rid}`; si no contesta en 30 s, l'espectador rep `error: timeout`.
   L'amfitrió recorda els `deviceId` marcats com a «Permet sempre» i els aprova sense preguntar.
   Límits: 2 sol·licituds pendents per IP i 5 en total.

## Missatges (text JSON)
**Relé → amfitrió:** `hello {name, pin, urls, maxViewers, viewers[{id,name,vsid}]}`, `viewer-joined {id, name, vsid}`, `viewer-left {id}`, `signal {from, data}`, `join-request`.
**Amfitrió → relé:** `signal {to, data}`, `approve`, `deny`, `kick {id}`, `ping` (batec).
**Relé → espectador:** `waiting`, `joined {id, hostOnline}`, `signal {data}`, `host-offline`, `host-online`, `error {reason: pin|locked|full|kicked|denied|timeout|no-host|busy|replaced}`.
**Espectador → relé:** `join`, `signal {data}`.

`vsid` és un identificador únic de cada unió: permet a l'amfitrió distingir un espectador que torna a entrar d'un que ja tenia connexió, i no duplicar la connexió WebRTC quan el relé es reconnecta.
`data` és un objecte WebRTC: `{type: 'offer'|'answer', sid, sdp}` o un candidat ICE (`toJSON()`).

## Entrada del mando (binari)
Espectador → relé, 26 bytes: `[1][17 botons u8 (0–255)][4 eixos i16 BE (LX LY RX RY)]`.
El relé el reenvia a l'amfitrió amb l'identificador de l'espectador al davant (27 bytes).

## Mode «només mando» (`padOnly`)
`join` accepta `padOnly: true`: l'espectador no vol vídeo, només fer de mando (mòbil com a mando virtual, o un mando físic connectat al mòbil). El relé guarda el flag i el reenvia a l'amfitrió a `viewer-joined` i a cada element de `hello.viewers`. L'amfitrió no crea cap connexió WebRTC per a aquest espectador (ni oferta, ni `resync`), però continua rebent els seus fotogrames d'entrada i li assigna el mando virtual igual que a un espectador normal. Només passen per la xarxa fotogrames de 26 bytes (uns 60 per segon): latència mínima i cap càrrega de codificació.

## Vibració, informació de la partida i latència
- **`rumble`** (amfitrió → relé, amb `to`): `{type:'rumble', to, l, r, lt, rt, ms}`. Són els percentatges (0-100) dels quatre motors i la durada en ms que el joc ha demanat. El relé els satura i els reenvia a l'espectador `to` (res més). L'amfitrió els treu del canal d'entrada d'xCloud i només els envia als espectadors que fan de mando d'aquell jugador (mode compartit: jugador 1; mode jugadors: la ranura de cadascú), com a màxim uns 33 per segon.
- **`info`** (amfitrió → relé): `{type:'info', title}`. El relé el reenvia a tots els espectadors i el recorda per als que entrin més tard. El visor hi lliga els ajustos del mando per joc.
- **`echo`** (ping de latència): l'espectador envia `{type:'echo', t}`; el relé el passa a l'amfitrió com `{type:'echo', from, t}`; l'amfitrió respon `{type:'echo', to, t}` i el relé el torna a l'espectador. L'espectador calcula el temps d'anada i tornada amb el seu propi rellotge.

## Canal de dades d'entrada (WebRTC)
Quan hi ha vídeo, l'amfitrió crea a cada connexió un `RTCDataChannel` anomenat `xcat-input` (`ordered:false`, `maxRetransmits:0`, és a dir, sense ordre ni reintents, com UDP). L'espectador hi envia els mateixos fotogrames de 26 bytes que pel relé (`[1][17 botons][4 eixos]`) i l'amfitrió hi afegeix l'identificador de l'espectador. Si el canal està obert, l'espectador l'usa per a l'entrada i només envia un batec cada segon pel relé; si no, tot va pel relé com abans. Els espectadors «només mando» no tenen connexió WebRTC i usen sempre el relé.

## Reconnexió sense permís
Un dispositiu admès (amb PIN o amb aprovació) queda «recordat» 2 minuts, lligat al seu `deviceId` i a la seva IP, també després de desconnectar-se. Si torna a enviar `join {name, deviceId}` sense PIN durant aquest temps, el relé l'admet directament (sense `waiting` ni `join-request`), fins i tot si l'amfitrió no hi és en aquell moment (`joined {hostOnline:false}`). Un espectador expulsat (`kick`) s'oblida i torna a necessitar permís.

## Sessions de connexió (`sid`) i `resync`
Cada oferta de l'amfitrió porta un `sid`. La resposta de l'espectador (`{type:'answer', sid, sdp}`) i tots els candidats ICE (en tots dos sentits) hi afegeixen el mateix `sid`; qui el rep ignora el que no coincideix amb la connexió actual, perquè una resposta o un candidat d'una connexió anterior no trenqui la nova. Els relés reenvien `data` tal qual, no cal que hi entenguin.

L'espectador pot demanar una connexió de vídeo nova enviant `signal {data:{type:'resync'}}` (vídeo aturat, connexió `failed`, mai no ha arribat l'oferta). L'amfitrió respon amb una oferta nova (nou `sid`) sense tocar el mando virtual de l'espectador. L'amfitrió fa el mateix pel seu compte si la seva connexió amb l'espectador passa a `failed`, o es queda en `disconnected` més de 6 s.

## Un dispositiu = una sessió
Si un `deviceId` torna a entrar mentre el relé encara té viva una sessió anterior (Wi-Fi caigut, pestanya congelada), la sessió antiga se substitueix: l'espectador antic rep `error: replaced`, l'amfitrió rep `viewer-left` i després `viewer-joined` amb un `vsid` nou, i l'identificador es reutilitza. Així no queden jugadors ni mandos repetits.

## Ranures dels mandos (mode «un jugador per espectador»)
La ranura 0 (jugador 1 de la consola) és sempre de l'amfitrió. En «auto», els espectadors ocupen les ranures 1, 2 i 3; cadascú pot triar-ne una altra (vegeu `pad-config`).

## Quin mando és cada dispositiu (`pad-config`, `pad-state`, `identify`)
Tot viatja dins `signal {data}`, que els relés reenvien tal qual (no cal tocar `relay.mjs` ni `RelayServer.kt`).
- **Espectador → amfitrió:** `{type:'pad-config', slot}` amb `slot` = `'auto'` | `'1'`..`'4'` | `'none'` (només mira: s'ignoren les seves ordres). L'espectador l'envia en entrar (`joined`), en tornar l'amfitrió (`host-online`) i quan l'usuari ho canvia. L'amfitrió també ho pot canviar des del tauler.
- **Amfitrió → espectador:** `{type:'pad-state', choice, player, p1, players[4], mode}`: `p1` és `'open'` | `'pending'` | `'granted'` | `null` (permís del jugador 1, vegeu més avall); `player` és 1..4, 0 (només mira) o `null` (encara sense assignar); `players` diu qui controla cada jugador (el jugador 1 sempre inclou l'amfitrió). S'envia només quan canvia.
- **Amfitrió → espectador:** `{type:'identify'}`: el dispositiu vibra i mostra un avís (per saber quin dispositiu és quin).
- Diversos dispositius poden triar el mateix jugador: les seves ordres es fusionen. El jugador 1 es fusiona amb l'amfitrió; els jugadors 2..4 només s'anuncien a la consola quan el cooperatiu local d'xCloud està actiu (si no, la consola els veuria com el primer mando).

## Connexió viva
El relé envia un ping WebSocket cada 5 s a tothom i tanca els espectadors que no responen en 15 s (l'amfitrió, en 30 s). Els navegadors responen sols amb un pong, així que l'amfitrió no es desconnecta encara que no enviï res. L'amfitrió, a més, envia un missatge `ping` cada 10 s.

## Seguretat
- Màxim 3 espectadors; fotogrames màxims de 64 KB.
- Els noms mDNS (`xxxx.local`) dels candidats ICE es substitueixen per l'IP real que veu el relé, perquè la connexió funcioni sense resolució mDNS.
- El vídeo **no** passa pel relé: va directament de l'amfitrió a cada espectador (WebRTC).

## Permís per al jugador 1 (`relay.p1Control = 'ask'`)
Només és una preferència de l'amfitrió; el protocol no canvia (el visor només mostra `p1` del `pad-state`). Amb `ask`, un espectador que comparteix el jugador 1 queda en `'pending'`: les seves ordres s'ignoren fins que l'amfitrió li dona el control des del tauler (`'granted'`), i només un espectador alhora el té. Amb `open` (per defecte) tothom que el comparteix es fusiona amb el mando de l'amfitrió, com sempre.
