import { CE } from "@utils/html";
import { BxLogger } from "@utils/bx-logger";
import { addCss } from "@utils/css";
import { STATES } from "@utils/global";
import { skipModule } from "@utils/site";
import { SettingsDialog } from "@modules/ui/dialog/settings-dialog";

/**
 * Suport (experimental) a play.xbox.com.
 *
 * La web nova no és la mateixa aplicació que la clàssica (React Router amb renderitzat al servidor, sense els
 * mòduls webpack ni la capçalera on l'script afegia el seu botó). Regles per no trencar-la:
 *  - No es toca el DOM ni els estils fins que la pàgina ha acabat d'hidratar-se (si no, React llança l'error #418
 *    i pot deixar botons sense funcionar).
 *  - No s'apliquen els parches pensats per a la web clàssica (webpack, Function.prototype.bind, xarxa, WebGL...).
 * Sí que funcionen els que s'enganxen a APIs del navegador (mandos, vídeo, WebRTC, relé, mando digital...).
 * Com que no hi ha capçalera, es dibuixa un botó flotant per obrir els ajustos.
 */
export class NewSiteSupport {
    private static readonly LOG_TAG = 'NewSiteSupport';
    private static readonly HYDRATION_WAIT_MS = 4000;

    static setup() {
        BxLogger.warning(NewSiteSupport.LOG_TAG, 'play.xbox.com: suport experimental (sense parches del codi del joc)');

        // El diàleg d'ajustos només dibuixa totes les opcions si l'usuari consta com a identificat. A la web clàssica
        // ho decidia xbcUser (que a la nova no existeix): només es veien 3-4 opcions. Aquí només s'hi entra amb sessió.
        STATES.isSignedIn = true;

        const run = () => window.setTimeout(NewSiteSupport.injectUi, NewSiteSupport.HYDRATION_WAIT_MS);
        if (document.readyState === 'complete') {
            run();
        } else {
            window.addEventListener('load', run, { once: true });
        }
    }

    private static injectUi() {
        if (!skipModule('css')) {
            addCss();
        }

        if (skipModule('button') || document.getElementById('bx-new-site-settings') || !document.body) {
            return;
        }

        const $button = CE('button', {
            id: 'bx-new-site-settings',
            type: 'button',
            title: 'xCloud Català',
            style: 'position:fixed;right:12px;bottom:12px;z-index:2147483000;padding:8px 12px;border:0;border-radius:20px;' +
                'background:#107c10;color:#fff;font:600 13px "Segoe UI",Arial,sans-serif;cursor:pointer;opacity:.85;',
        }, 'xCloud Català ⚙');

        $button.addEventListener('click', () => SettingsDialog.getInstance().show());
        document.body.appendChild($button);
    }
}
