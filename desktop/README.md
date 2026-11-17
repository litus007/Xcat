# xCloud Català — app d’escriptori

Aplicació Electron que **engega el relé local i obre xbox.com/play** amb l’script injectat a *document-start* (com a l’APK). Al PC ja no cal executar `bun relay/relay.mjs` a part.

## Requisits

- [Node.js](https://nodejs.org/) 18+ o [Bun](https://bun.sh/)
- L’script compilat a `dist/xcloud-catala.user.js`

## Primer cop

Des de l’arrel del projecte:

```bash
# 1. Compila l'script
bun build.ts

# 2. Instal·la dependències de l'app d'escriptori
cd desktop
npm install
```

## Executar

```bash
cd desktop
npm start
```

S’obrirà una finestra amb Xbox Cloud Gaming (icona del mando verd, com l’APK) i el relé al port **8787**.

### Si no es veu l’script (interfície en anglès / sense opcions catalanes)

1. Comprova que existeix `../dist/xcloud-catala.user.js` (compila des de l’arrel).
2. A la **terminal** d’`npm start` has de veure:
   - `Script carregat (... KB)`
   - `Injecció document-start registrada (CDP)`
3. Prem **F12** → consola del navegador: logs `[BxC]`.
4. Menú → **Reinjecta l'script**, després Ctrl+R.

### Menú

- **Recarrega** (Ctrl+R)
- **Eines de desenvolupament** (F12)
- **Estat del relé** — port i URL de la LAN
- **Reinjecta l'script** — si la injecció ha fallat
- **Surt**

## Generar instal·lable

```bash
cd desktop
npm run dist
```

Sortida a `desktop/release/` (NSIS / portable a Windows). Usa `icon.ico` / `icon.png` (mando verd com l’APK).

## Com funciona

| Component | Funció |
|-----------|--------|
| `main.mjs` | Relé + finestra + injecció CDP (`Page.addScriptToEvaluateOnNewDocument`) |
| `preload.cjs` | `window.AppInterface.startRelayServer()` com a l’APK |
| `icon.png` / `icon.ico` | Icona de l’app (fons verd Xbox + mando) |
| `dist/*.user.js` | Script injectat abans del JS de xbox.com |

## Si es queda en negre
- Es mostra una pàgina d'error amb el motiu si la càrrega falla (Ctrl+R per reintentar).
- Si la finestra és negra per la GPU: `XCAT_NO_GPU=1 npm start` (Windows PowerShell: `$env:XCAT_NO_GPU=1; npm start`).
- Les traces es veuen al terminal des d'on has fet `npm start` (línies `[desktop]` i `[page]`).
- L'script s'injecta des de `preload.cjs` (no per CDP); `XCAT_START_URL` permet provar amb una altra URL.

## Pantalla d'inici i jugador remot

En obrir l'app surt una pantalla d'inici (com la de l'app d'Android), amb fons verd animat i dos botons rodons:

- **Xbox Cloud**: obre xbox.com/play amb l'script i el relé integrat.
- **Joc remot**: obre un panell que cerca amb una difusió UDP (port 8788) els relés d'altres dispositius de casa (app d'Android o altre PC) i s'hi connecta com a **jugador remot**, amb vídeo o només mando (checkbox «Només mando»). També es pot escriure l'adreça a mà (`192.168.1.20` o `192.168.1.20:8787`). Els mandos físics del PC (USB o Bluetooth) es fan servir directament.

Es pot navegar amb el teclat (fletxes, Esc) i amb un mando (creueta/palanca, A per triar, B per tancar el panell).

Notes:

- «No tornis a mostrar aquesta pantalla» desa la preferència a `prefs.json` (carpeta de dades de l'app) i obre xCloud directament. Es recupera des del menú **xCloud Català → Pantalla d'inici** (Ctrl+Maj+H). **Jugar a xCloud**: Ctrl+Maj+X. **Pantalla completa**: F11.
- El visor (`relay/viewer.html`) s'obre des d'un fitxer local perquè l'API de mandos hi funcioni; l'app reescriu l'`Origin` de la connexió WebSocket perquè el relé de l'amfitrió l'accepti, sense canviar cap servidor.
- El relé d'aquest ordinador no apareix a la llista (no té sentit unir-s'hi a un mateix).

