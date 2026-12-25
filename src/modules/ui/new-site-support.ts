import { CE } from "@utils/html";
import { BxLogger } from "@utils/bx-logger";
import { addCss } from "@utils/css";
import { STATES } from "@utils/global";
import { BxEventBus } from "@utils/bx-event-bus";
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
    /** Moments (ms després de començar la partida) en què s'avisa la pàgina que la mida ha canviat. */
    private static readonly RELAYOUT_AT_MS = [300, 1200, 3000, 6000];
    private static readonly BUTTON_ID = 'bx-new-site-settings';
    private static relayoutTimers: number[] = [];
    private static playing = false;

    static setup() {
        BxLogger.warning(NewSiteSupport.LOG_TAG, 'play.xbox.com: suport experimental (sense parches del codi del joc)');

        // El diàleg d'ajustos només dibuixa totes les opcions si l'usuari consta com a identificat. A la web clàssica
        // ho decidia xbcUser (que a la nova no existeix): només es veien 3-4 opcions. Aquí només s'hi entra amb sessió.
        STATES.isSignedIn = true;

        // El comandament tàctil natiu de la web nova es dibuixa amb la mida que té la pàgina en el moment d'entrar a la
        // partida (a Android, amb les barres del sistema i el visor encara canviant). Si després la mida es corregeix
        // sense cap esdeveniment, el comandament queda desplaçat (només es recol·loca en obrir i tancar el seu editor).
        // Es reenvia «resize» uns instants després perquè es torni a calcular sol.
        BxEventBus.Stream.on('state.playing', () => {
            NewSiteSupport.playing = true;
            NewSiteSupport.syncButton();
            NewSiteSupport.relayout();
        });
        BxEventBus.Stream.on('state.stopped', () => {
            NewSiteSupport.playing = false;
            NewSiteSupport.syncButton();
            NewSiteSupport.cancelRelayout();
        });
        window.addEventListener('orientationchange', () => window.setTimeout(NewSiteSupport.fireResize, 400));
        (window as any).XCAT && ((window as any).XCAT.relayout = () => NewSiteSupport.relayout());

        const run = () => window.setTimeout(NewSiteSupport.injectUi, NewSiteSupport.HYDRATION_WAIT_MS);
        if (document.readyState === 'complete') {
            run();
        } else {
            window.addEventListener('load', run, { once: true });
        }
    }

    private static fireResize() {
        window.dispatchEvent(new Event('resize'));
        try {
            window.visualViewport?.dispatchEvent(new Event('resize'));
        } catch (e) {}
    }

    private static cancelRelayout() {
        NewSiteSupport.relayoutTimers.forEach(id => window.clearTimeout(id));
        NewSiteSupport.relayoutTimers = [];
    }

    /** Fa que la pàgina torni a calcular la posició dels seus controls. També es pot cridar des de la consola: XCAT.relayout() */
    static relayout() {
        NewSiteSupport.cancelRelayout();
        NewSiteSupport.relayoutTimers = NewSiteSupport.RELAYOUT_AT_MS.map(ms => window.setTimeout(NewSiteSupport.fireResize, ms));
    }

    private static injectUi() {
        if (!skipModule('css')) {
            addCss();
        }

        if (skipModule('button') || document.getElementById(NewSiteSupport.BUTTON_ID) || !document.body) {
            return;
        }

        if (!document.getElementById('bx-new-site-style')) {
            // Botó discret (rodó, translúcid, només la roda dentada): abans era una barra verda gran que tapava
            // el joc. A dins de la partida s'amaga del tot i torna en sortir.
            document.documentElement.appendChild(CE('style', { id: 'bx-new-site-style' },
                `#${NewSiteSupport.BUTTON_ID}{position:fixed;right:10px;bottom:10px;z-index:2147483000;width:34px;height:34px;` +
                'padding:0;display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.22);' +
                'border-radius:50%;background:rgba(0,0,0,.5);color:#fff;font:400 16px/1 "Segoe UI",Arial,sans-serif;' +
                'cursor:pointer;opacity:.5;transition:opacity .15s ease,background .15s ease,box-shadow .15s ease;' +
                '-webkit-tap-highlight-color:transparent;}' +
                `#${NewSiteSupport.BUTTON_ID}:hover,#${NewSiteSupport.BUTTON_ID}:focus-visible{opacity:1;background:rgba(0,0,0,.85);` +
                'box-shadow:inset 0 0 0 2px rgba(255,255,255,.85);outline:none;}' +
                `#${NewSiteSupport.BUTTON_ID}.bx-new-site-hidden{opacity:0;pointer-events:none;}`,
            ));
        }

        const $button = CE('button', {
            id: NewSiteSupport.BUTTON_ID,
            type: 'button',
            title: 'xCloud Català',
            'aria-label': 'xCloud Català: ajustos',
        }, '⚙');

        $button.addEventListener('click', () => SettingsDialog.getInstance().show());
        document.body.appendChild($button);
        NewSiteSupport.syncButton();
    }

    /** Amaga el botó mentre es juga (la partida ocupa tota la pantalla) i el torna quan s'atura. */
    private static syncButton() {
        const $button = document.getElementById(NewSiteSupport.BUTTON_ID);
        if ($button) {
            $button.classList.toggle('bx-new-site-hidden', NewSiteSupport.playing);
        }
    }
}
