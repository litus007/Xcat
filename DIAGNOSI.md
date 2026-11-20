# Diagnòstic d'Android (versió 1.261117.0003)

Fins ara no he pogut reproduir el problema (pantalla estreta, error del relé, mando de Better xCloud). Aquesta versió
et deixa **veure la causa** i fer proves A/B **sense recompilar l'APK cada cop**.

## 1. Recompila l'APK una sola vegada (porta dues eines noves a `MainActivity`)
- **Script extern**: si existeix `Android/data/cat.xcloud/files/xcloud-catala.user.js`, l'app el fa servir en lloc del de
  l'APK i ho avisa amb el missatge «Script extern carregat (… KB)». La carpeta es crea en obrir l'app.
- **Depuració**: el WebView es pot inspeccionar des de l'ordinador (`chrome://inspect`) per veure la consola real.

## 2. Què veuràs ara
- Missatge d'inici (5 s) i en començar la partida: `xCloud Català <versió> · pàgina W×H · visor W×H · pantalla W×H · dpr`.
  Fes-hi una captura. Si «pàgina» és la meitat de «pantalla», la finestra del WebView s'està reduint (teclat/insets d'Android)
  i el problema no és de l'script.
- Si el relé falla, el missatge indica el motiu: «xbox.com bloqueja la connexió… (política de seguretat)» o
  «no s'ha pogut connectar amb el relé intern», amb l'adreça concreta.

## 3. Prova A/B (2 minuts)
1. **A – referència**: copia `xcloud-catala.referencia.user.js` a la carpeta de l'app com a `xcloud-catala.user.js`.
   És el teu original (1.261113.0501) amb només l'arreglo dels quadres blancs.
2. Tanca l'app del tot, obre-la i mira si hi ha la pantalla estreta o l'error del relé.
3. **B – actual**: substitueix-lo per `xcloud-catala.user.js` (1.261117.0003) i repeteix.
- Si **A també falla** → no és cosa de les meves modificacions (és del mòbil, del WebView o de l'APK).
- Si **A va bé i B falla** → el defecte és meu i el missatge d'inici + el motiu del relé em diuen on mirar.

## Nota sobre la «barreja amb Better xCloud»
`dist/xcloud-catala.user.js` ja no és un fitxer retocat a mà: és la sortida real de la compilació des de `src/`
(`bun build` amb les mateixes opcions que `build.ts`). Les 50 proves (relé + jugadors remots) passen, i el script es carrega
sense errors en un entorn simulat d'Android i de PC.
