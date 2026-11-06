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
