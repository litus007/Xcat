import qrcode from "qrcode-generator";
import { CE } from "@utils/html";

export type PanelViewer = { id: number; name: string; padOnly: boolean };
export type PanelState = {
    pin: string;
    urls: string[];
    viewers: PanelViewer[];
    mode: string;                       // 'shared' | 'players'
    onKick: (id: number) => void;
    clip?: { enabled: boolean; save: () => void; seconds: () => number };
};

const STYLE_ID = 'bx-relay-panel-style';
const CSS = `
#bx-relay-panel{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.82);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:24px 12px;font:14px/1.45 "Segoe UI",Arial,sans-serif;color:#fff}
#bx-relay-panel .card{background:#161616;border:1px solid #fff3;border-radius:12px;max-width:640px;width:100%;padding:16px 18px}
#bx-relay-panel h2{margin:0 0 4px;font-size:20px}
#bx-relay-panel h3{margin:16px 0 6px;font-size:15px}
#bx-relay-panel .muted{opacity:.7}
#bx-relay-panel .pin{font:700 30px ui-monospace,Consolas,monospace;letter-spacing:6px;margin:6px 0}
#bx-relay-panel .qrs{display:flex;flex-wrap:wrap;gap:18px;margin-top:8px}
#bx-relay-panel .qr{background:#fff;color:#000;border-radius:10px;padding:10px;text-align:center;width:190px}
#bx-relay-panel .qr svg{width:100%;height:auto;display:block}
#bx-relay-panel .qr b{display:block;margin-bottom:4px}
#bx-relay-panel .qr small{display:block;opacity:.7;margin-top:4px}
#bx-relay-panel button{background:#107c10;color:#fff;border:0;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer}
#bx-relay-panel button.ghost{background:#333}
#bx-relay-panel .v{display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid #fff2}
#bx-relay-panel details{margin:8px 0}
#bx-relay-panel summary{cursor:pointer;font-weight:600}
#bx-relay-panel select{background:#222;color:#fff;border:1px solid #fff4;border-radius:6px;padding:4px}
#bx-relay-panel code{background:#0008;padding:1px 5px;border-radius:4px;word-break:break-all}
`;

/**
 * Tauler «Compartir partida»: PIN, adreces, codis QR (un per al vídeo + mando i un altre només per al mando),
 * llista d'espectadors amb botó d'expulsar i una guia curta. S'obre des de la bombolla del relé o amb Ctrl+Alt+R.
 */
export class RelayPanel {
    private static $root: HTMLElement | null = null;
    private static provider: (() => PanelState | null) | null = null;
    private static urlIndex = 0;

    static isOpen() {
        return !!RelayPanel.$root;
    }

    static toggle(provider: () => PanelState | null) {
        RelayPanel.isOpen() ? RelayPanel.close() : RelayPanel.open(provider);
    }

    static open(provider: () => PanelState | null) {
        RelayPanel.provider = provider;
        if (!document.getElementById(STYLE_ID)) {
            const $style = CE('style', { id: STYLE_ID }, CSS);
            document.documentElement.appendChild($style);
        }

        RelayPanel.close();
        RelayPanel.$root = CE('div', { id: 'bx-relay-panel' });
        RelayPanel.$root.addEventListener('click', e => e.target === RelayPanel.$root && RelayPanel.close());
        document.documentElement.appendChild(RelayPanel.$root);
        RelayPanel.render();
    }

    static close() {
        RelayPanel.$root?.remove();
        RelayPanel.$root = null;
    }

    /** Es crida quan canvia alguna cosa (entra/surt algú) per mantenir el tauler al dia. */
    static refresh() {
        RelayPanel.isOpen() && RelayPanel.render();
    }

    private static qr(text: string): string {
        const q = qrcode(0, 'M');
        q.addData(text);
        q.make();
        return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    }

    private static render() {
        const root = RelayPanel.$root;
        const state = RelayPanel.provider?.();
        if (!root) {
            return;
        }

        root.textContent = '';
        const card = CE('div', { class: 'card' });
        root.appendChild(card);

        if (!state) {
            card.append(CE('h2', {}, '📡 Compartir partida'), CE('p', { class: 'muted' }, 'El relé encara no està connectat. Inicia una partida i activa «Relé» als ajustos.'));
            card.appendChild(RelayPanel.closeButton());
            return;
        }

        const base = state.urls[RelayPanel.urlIndex] ?? state.urls[0] ?? '';
        const join = (extra = '') => `${base.replace(/\/+$/, '')}/?pin=${encodeURIComponent(state.pin)}${extra}`;

        card.append(
            CE('h2', {}, '📡 Compartir partida'),
            CE('div', { class: 'muted' }, 'Altres dispositius de la mateixa Wi-Fi poden veure la teva partida i jugar-hi. Escaneja un codi QR o obre l\'adreça i escriu el PIN.'),
            CE('div', { class: 'pin' }, state.pin),
        );

        if (state.urls.length > 1) {
            const $sel = CE('select') as HTMLSelectElement;
            state.urls.forEach((u, i) => $sel.appendChild(CE('option', { value: String(i) }, u)));
            $sel.value = String(RelayPanel.urlIndex);
            $sel.addEventListener('change', () => { RelayPanel.urlIndex = parseInt($sel.value, 10) || 0; RelayPanel.render(); });
            card.append(CE('div', { class: 'muted' }, 'Adreça (si no funciona, prova-ne una altra):'), $sel);
        } else {
            card.appendChild(CE('div', {}, CE('code', {}, base || '(sense adreça: connecta\'t a una Wi-Fi)')));
        }

        if (base) {
            const mk = (title: string, sub: string, url: string) => {
                const $box = CE('div', { class: 'qr' });
                const $svg = CE('div');
                $svg.innerHTML = RelayPanel.qr(url);   // SVG generat per nosaltres, sense contingut extern
                $box.append(CE('b', {}, title), $svg, CE('small', {}, sub));
                return $box;
            };

            card.appendChild(CE('div', { class: 'qrs' },
                mk('📺 Vídeo + mando', 'Per a una tauleta, una TV amb navegador o un altre ordinador', join()),
                mk('🎮 Només mando', 'Per al mòbil: fa de mando, sense vídeo (poca latència)', join('&padonly=1')),
            ));
        }

        card.appendChild(CE('h3', {}, `👥 Connectats (${state.viewers.length})`));
        if (!state.viewers.length) {
            card.appendChild(CE('div', { class: 'muted' }, 'Ningú encara.'));
        }
        for (const v of state.viewers) {
            const $kick = CE('button', { class: 'ghost' }, 'Expulsa');
            $kick.addEventListener('click', () => state.onKick(v.id));
            card.appendChild(CE('div', { class: 'v' }, CE('span', {}, `${v.padOnly ? '🎮' : '📺'} ${v.name || 'Dispositiu ' + v.id}${v.padOnly ? ' · només mando' : ''}`), $kick));
        }

        if (state.clip) {
            card.appendChild(CE('h3', {}, '🎬 Repetició instantània'));
            const $clip = CE('button', {}, `Desa els últims ~${state.clip.seconds()} s`);
            $clip.addEventListener('click', () => state.clip!.save());
            card.append(
                CE('div', { class: 'muted' }, state.clip.enabled ? 'Es va gravant en segon pla un buffer de la partida. Prem per desar-ne un clip (també amb Ctrl+Alt+C).' : 'Desactivada. Activa-la a Ajustos → Relé → «Repetició instantània».'),
                state.clip.enabled ? $clip : CE('span'),
            );
        }

        const help = (q: string, a: string) => card.appendChild(CE('details', {}, CE('summary', {}, q), CE('div', {}, a)));
        card.appendChild(CE('h3', {}, '📖 Com funciona'));
        help('Què veuen i què poden fer?', 'Veuen el vídeo de la teva partida i envien les ordres del seu mando. Amb «Només mando» no reben vídeo: serveix el mòbil com a mando virtual (o un mando físic connectat al mòbil).');
        help(`Mode actual: ${state.mode === 'players' ? 'jugadors' : 'compartit'}`, 'Compartit: tots controleu el jugador 1 (qui prem un botó l\'activa). Jugadors: cadascú és un mando diferent (jugadors 2, 3, 4); el joc ha de permetre cooperatiu local. Es canvia a Ajustos → Relé.');
        help('Vibració i moviment', 'La vibració del joc arriba als dispositius que fan de mando. Als ajustos del visor (⚙) es pot usar el giroscopi com a palanca dreta i la inclinació com a volant.');
        help('Privacitat i seguretat', 'Tot va per la teva xarxa local: res passa per cap servidor extern. Cal el PIN (o que tu acceptis cada dispositiu) i pots expulsar qui vulguis. No exposis el port 8787 a Internet; per jugar lluny, fes servir una VPN (Tailscale, ZeroTier).');
        help('No es connecta', 'Comprova que tots esteu a la mateixa Wi-Fi, que el tallafoc permet el port 8787 i prova una altra adreça de la llista.');

        card.appendChild(RelayPanel.closeButton());
    }

    private static closeButton() {
        const $b = CE('button', { style: 'margin-top:14px' }, 'Tanca');
        $b.addEventListener('click', () => RelayPanel.close());
        return $b;
    }
}
