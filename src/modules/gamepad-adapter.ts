import { GlobalPref, StorageKey } from "@/enums/pref-keys";
import { BxLogger } from "@utils/bx-logger";
import { getGlobalPref, getStreamPref } from "@utils/pref-utils";
import { StreamPref } from "@/enums/pref-keys";
import { Toast } from "@utils/toast";
import { t } from "@utils/translation";
import { BxEvent } from "@utils/bx-event";

/**
 * Adaptador de mandos ("mando virtual Xbox").
 *
 * xCloud només entén el layout "standard" del Gamepad API (el d'un mando Xbox). Molts mandos
 * (PlayStation, Nintendo, genèrics USB/Bluetooth) arriben amb `mapping === ''` i els botons i eixos
 * en un ordre arbitrari. Aquest mòdul intercepta `navigator.getGamepads()` i l'event `GamepadEvent`
 * i retorna, per a cada mando físic, un mando virtual amb layout estàndard Xbox.
 *
 * - Mandos ja estàndard: passen tal qual (amb opció d'intercanviar A↔B i X↔Y per a disposició Nintendo).
 * - Mandos no estàndard: es tradueixen amb un perfil (automàtic per fabricant o assignat per l'usuari).
 */

/** Índexs del layout estàndard del Gamepad API. */
export enum XKey {
    A = 0, B = 1, X = 2, Y = 3,
    LB = 4, RB = 5, LT = 6, RT = 7,
    SELECT = 8, START = 9, L3 = 10, R3 = 11,
    UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15,
    HOME = 16,
}

export enum XAxis { LX = 0, LY = 1, RX = 2, RY = 3 }

/** Origen d'un valor al mando físic. */
export type SourceRef =
    | { t: 'b'; i: number }                         // botó físic
    | { t: 'a'; i: number; d: 1 | -1 }              // eix físic, direcció positiva o negativa (valor 0..1)
    | { t: 'f'; i: number; inv?: boolean }          // eix físic complet, rang -1..1 (palanques)
    | { t: 'tr'; i: number }                        // eix de gallet amb rang -1..1 (repòs a -1)
    | { t: 'h'; i: number; d: 'u' | 'r' | 'd' | 'l' }; // D-pad codificat en un eix "hat"

export type AdapterProfile = {
    buttons: { [key: number]: SourceRef | null };
    axes: { [key: number]: SourceRef | null };
};

export type PhysicalInfo = {
    key: string;
    name: string;
    vendor: string;
    product: string;
};

export const VIRTUAL_PAD_ID = 'xCloud Català Pad';
const DEFAULT_DEADZONE = 0.08;
const CONFIG_REFRESH_MS = 500;

/** Valors típics d'un eix "hat" (D-pad en un eix) segons el navegador. */
const HAT_VALUES = {
    u: [-1],
    ur: [-0.7143],
    r: [-0.4286],
    dr: [-0.1429],
    d: [0.1429],
    dl: [0.4286],
    l: [0.7143],
    ul: [1],
} as const;

function hatDirections(value: number): { u: boolean; r: boolean; d: boolean; l: boolean } {
    const dirs = { u: false, r: false, d: false, l: false };
    // Valor de repòs: ~1.2857 (o fora del rang)
    if (value > 1.1 || value < -1.1 || Number.isNaN(value)) {
        return dirs;
    }

    let best: keyof typeof HAT_VALUES | null = null;
    let bestDiff = 0.08;
    for (const name in HAT_VALUES) {
        const diff = Math.abs(HAT_VALUES[name as keyof typeof HAT_VALUES][0] - value);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = name as keyof typeof HAT_VALUES;
        }
    }

    if (best) {
        dirs.u = best.includes('u');
        dirs.d = best.includes('d');
        dirs.l = best.includes('l');
        dirs.r = best.includes('r');
    }

    return dirs;
}

/** Perfil identitat: el mando ja segueix l'ordre estàndard (però amb mapping buit). */
function identityProfile(): AdapterProfile {
    const buttons: AdapterProfile['buttons'] = {};
    for (let i = 0; i <= 16; i++) {
        buttons[i] = { t: 'b', i };
    }

    return {
        buttons,
        axes: {
            0: { t: 'f', i: 0 },
            1: { t: 'f', i: 1 },
            2: { t: 'f', i: 2 },
            3: { t: 'f', i: 3 },
        },
    };
}

/** DualShock 4 / DualSense amb mapping no estàndard (Firefox/Linux i alguns Android antics). */
function sonyLegacyProfile(): AdapterProfile {
    const p = identityProfile();
    // Quadrat=0, Creu=1, Cercle=2, Triangle=3
    p.buttons[XKey.A] = { t: 'b', i: 1 };
    p.buttons[XKey.B] = { t: 'b', i: 2 };
    p.buttons[XKey.X] = { t: 'b', i: 0 };
    p.buttons[XKey.Y] = { t: 'b', i: 3 };
    p.buttons[XKey.SELECT] = { t: 'b', i: 8 };
    p.buttons[XKey.START] = { t: 'b', i: 9 };
    p.buttons[XKey.L3] = { t: 'b', i: 10 };
    p.buttons[XKey.R3] = { t: 'b', i: 11 };
    p.buttons[XKey.HOME] = { t: 'b', i: 12 };
    p.buttons[XKey.UP] = { t: 'h', i: 9, d: 'u' };
    p.buttons[XKey.RIGHT] = { t: 'h', i: 9, d: 'r' };
    p.buttons[XKey.DOWN] = { t: 'h', i: 9, d: 'd' };
    p.buttons[XKey.LEFT] = { t: 'h', i: 9, d: 'l' };
    p.axes[XAxis.RY] = { t: 'f', i: 5 };
    return p;
}

/** Perfils automàtics per fabricant (best-effort; l'assistent manual té prioritat). */
function autoProfile(info: PhysicalInfo, gamepad: Gamepad): AdapterProfile {
    const vendor = info.vendor.toLowerCase();
    if (vendor === '054c' && gamepad.axes.length >= 6) {
        return sonyLegacyProfile();
    }

    return identityProfile();
}

function cloneProfile(p: AdapterProfile): AdapterProfile {
    return JSON.parse(JSON.stringify(p));
}

export function getPhysicalInfo(gamepad: Gamepad): PhysicalInfo {
    const id = gamepad.id || '';
    let vendor = '';
    let product = '';

    // Chrome: "Nom (Vendor: 054c Product: 09cc)"
    let m = id.match(/Vendor:\s*([0-9a-f]{4})\s+Product:\s*([0-9a-f]{4})/i);
    if (m) {
        vendor = m[1]!.toLowerCase();
        product = m[2]!.toLowerCase();
    } else {
        // Firefox: "054c-09cc-Nom"
        m = id.match(/^([0-9a-f]{4})-([0-9a-f]{4})-/i);
        if (m) {
            vendor = m[1]!.toLowerCase();
            product = m[2]!.toLowerCase();
        }
    }

    const name = id.replace(/\s*\(.*?\)\s*$/, '').replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').trim() || id;
    const key = vendor && product ? `${vendor}:${product}:${gamepad.axes.length}:${gamepad.buttons.length}` : `${name}:${gamepad.axes.length}:${gamepad.buttons.length}`;

    return { key, name, vendor, product };
}

type AdaptedGamepad = {
    id: string;
    index: number;
    connected: boolean;
    mapping: 'standard';
    timestamp: number;
    axes: number[];
    buttons: Array<{ pressed: boolean; touched: boolean; value: number }>;
    vibrationActuator: any;
    hapticActuators: any;
    _bxAdapted: true;
    _bxPhysicalIndex: number;
};

/** Quin jugador controla un dispositiu: automàtic, jugador 1..4 o només mirar. */
export type PadChoice = 'auto' | 'none' | 1 | 2 | 3 | 4;

export class GamepadAdapter {
    private static instance: GamepadAdapter;
    public static getInstance = () => GamepadAdapter.instance ?? (GamepadAdapter.instance = new GamepadAdapter());

    private readonly LOG_TAG = 'GamepadAdapter';

    private installed = false;
    private nativeGetGamepads!: Navigator['getGamepads'];

    private adapted: Array<AdaptedGamepad | null> = [];
    private profiles: Record<string, AdapterProfile> = {};
    private learningKeys = new Set<string>();

    private config = { enabled: false, swapFace: false, deadzone: DEFAULT_DEADZONE, remoteMode: 'players', p1Control: 'open' };
    private configTimestamp = 0;

    private constructor() {
        this.loadProfiles();
    }

    /** Instal·la els ganxos. Cal cridar-ho aviat (abans que el mòdul de ratolí i teclat). */
    install() {
        window.addEventListener('bx-coop-toggled', this.reannounceSlotPads);
        if (this.installed || !('getGamepads' in window.navigator)) {
            return;
        }

        this.installed = true;
        this.nativeGetGamepads = window.navigator.getGamepads.bind(window.navigator);
        window.navigator.getGamepads = this.patchedGetGamepads;

        // Els esdeveniments "gamepadconnected" també han de rebre el mando virtual
        try {
            const proto = window.GamepadEvent?.prototype;
            const desc = proto && Object.getOwnPropertyDescriptor(proto, 'gamepad');
            if (proto && desc?.get) {
                const nativeGetter = desc.get;
                const self = this;
                Object.defineProperty(proto, 'gamepad', {
                    configurable: true,
                    enumerable: desc.enumerable,
                    get(this: GamepadEvent) {
                        const original = nativeGetter.call(this) as Gamepad;
                        return self.adaptOne(original) ?? original;
                    },
                });
            }
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'No es pot parchejar GamepadEvent', e);
        }

        BxLogger.info(this.LOG_TAG, 'Instal·lat');
    }

    // ---------------------------------------------------------------- Configuració

    private refreshConfig(force = false) {
        const now = performance.now();
        if (!force && now - this.configTimestamp < CONFIG_REFRESH_MS) {
            return;
        }

        this.configTimestamp = now;
        try {
            this.config.enabled = !!getGlobalPref(GlobalPref.GAMEPAD_ADAPTER_ENABLED);
            this.config.swapFace = !!getGlobalPref(GlobalPref.GAMEPAD_ADAPTER_SWAP_FACE);
            this.config.deadzone = (getGlobalPref(GlobalPref.GAMEPAD_ADAPTER_DEADZONE) as number) / 100;
            this.config.remoteMode = getGlobalPref(GlobalPref.RELAY_VIEWER_MODE) as string;
            this.config.p1Control = getGlobalPref(GlobalPref.RELAY_P1_CONTROL) as string;
        } catch (e) {}
    }

    isEnabled() {
        this.refreshConfig(true);
        return this.config.enabled;
    }

    // ---------------------------------------------------------------- Perfils

    private loadProfiles() {
        try {
            this.profiles = JSON.parse(window.localStorage.getItem(StorageKey.GAMEPAD_PROFILES) || '{}') || {};
        } catch (e) {
            this.profiles = {};
        }
    }

    private saveProfiles() {
        try {
            window.localStorage.setItem(StorageKey.GAMEPAD_PROFILES, JSON.stringify(this.profiles));
        } catch (e) {}
    }

    hasCustomProfile(key: string) {
        return key in this.profiles;
    }

    setProfile(key: string, profile: AdapterProfile) {
        this.profiles[key] = profile;
        this.saveProfiles();
    }

    resetProfile(key: string) {
        delete this.profiles[key];
        this.saveProfiles();
    }

    private getProfile(info: PhysicalInfo, gamepad: Gamepad): AdapterProfile {
        return this.profiles[info.key] || autoProfile(info, gamepad);
    }

    /** Evita traduir mentre l'assistent llegeix l'entrada crua. */
    setLearning(key: string, learning: boolean) {
        learning ? this.learningKeys.add(key) : this.learningKeys.delete(key);
    }

    // ---------------------------------------------------------------- Lectura del mando físic

    /** Mandos físics, sense adaptar (per a l'assistent d'assignació). */
    getPhysicalGamepads(): Gamepad[] {
        const list = (this.installed ? this.nativeGetGamepads() : window.navigator.getGamepads()) || [];
        const result: Gamepad[] = [];
        for (const gp of list) {
            if (gp?.connected) {
                result.push(gp);
            }
        }
        return result;
    }

    private static readSource(gp: Gamepad, src: SourceRef | null | undefined): number {
        if (!src) {
            return 0;
        }

        switch (src.t) {
            case 'b': {
                const b = gp.buttons[src.i];
                return b ? (b.value || (b.pressed ? 1 : 0)) : 0;
            }
            case 'a': {
                const v = gp.axes[src.i] ?? 0;
                return Math.max(0, v * src.d);
            }
            case 'tr': {
                const v = gp.axes[src.i];
                return v === undefined ? 0 : Math.max(0, Math.min(1, (v + 1) / 2));
            }
            case 'f': {
                const v = gp.axes[src.i] ?? 0;
                return src.inv ? -v : v;
            }
            case 'h': {
                const v = gp.axes[src.i];
                return v !== undefined && hatDirections(v)[src.d] ? 1 : 0;
            }
        }
    }

    // ---------------------------------------------------------------- Adaptació

    private patchedGetGamepads = (): ReturnType<Navigator['getGamepads']> => {
        const list = this.nativeGetGamepads();
        this.refreshConfig();

        const virtualOn = this.virtual.active;
        const remoteOn = this.remotes.size > 0;
        if ((!this.config.enabled && !virtualOn && !remoteOn) || !list) {
            return list;
        }

        remoteOn && this.updateRemoteSlots();

        const result: Array<Gamepad | null> = new Array(list.length);
        let mergeIndex = -1;
        for (let i = 0; i < list.length; i++) {
            const gp = this.config.enabled ? this.adaptOne(list[i] ?? null) : (list[i] ?? null);
            result[i] = gp as Gamepad | null;

            // Les fonts extra es fusionen amb el primer mando de layout estàndard
            if (mergeIndex < 0 && gp?.connected && gp.mapping === 'standard' && !gp.id.includes(VIRTUAL_PAD_ID)) {
                mergeIndex = i;
            }
        }

        // Un mando físic que apareix quan ja hi havia el jugador 1 buit de l'amfitrió o mandos d'espectador: xCloud ja ha
        // assignat els jugadors per ordre de connexió i el mando físic acabava de jugador 3. Es refà l'ordre.
        const physicalNow = mergeIndex >= 0;
        if (physicalNow && !this.hadPhysical && this.standaloneConnected) {
            this.scheduleCoOpRebuild();
        }
        this.hadPhysical = physicalNow;

        // Fonts del jugador 1: mando digital + espectadors que han triat (o tenen assignat) el jugador 1
        const sources: Array<{ buttons: number[]; axes: number[] }> = [];
        virtualOn && sources.push(this.virtual);
        sources.push(...this.activeRemoteStates(GamepadAdapter.HOST_SLOT));

        // Hi ha espectadors-jugador (2, 3, 4) en un ordinador sense mando físic: la consola necessita un jugador 1. Sense
        // ell, el primer mòbil que entra seria l'únic mando i la consola el tractaria com el jugador 1. En un mòbil o
        // tauleta no es fa: allà el jugador 1 és el mando digital, i un mando buit amagaria el comandament tàctil d'xCloud.
        const needsHostSlot = remoteOn && this.hasRemotePlayers() && mergeIndex < 0 && !result[0]?.connected && !this.isTouchOnlyHost();

        if (sources.length || needsHostSlot) {
            if (mergeIndex >= 0) {
                result[mergeIndex] = this.mergeSources(result[mergeIndex]!, mergeIndex, sources) as any;
                this.setStandalone(false);
            } else {
                this.fillFromSources(this.virtualGamepad, sources);
                this.virtualGamepad.timestamp = performance.now();
                result[0] = this.virtualGamepad as any;
                this.setStandalone(true);
            }
        } else {
            this.setStandalone(false);
        }

        // Espectadors que són els jugadors 2, 3 i 4
        remoteOn && this.assignRemotePlayers(result);

        return result as any;
    };

    // ---------------------------------------------------------------- Mando digital (en pantalla)

    /** Estat que actualitza el mando digital (components 0..1; palanques -1..1). */
    readonly virtual = {
        active: false,
        buttons: new Array<number>(17).fill(0),
        axes: [0, 0, 0, 0],
    };

    private virtualGamepad = {
        id: VIRTUAL_PAD_ID,
        index: 0,
        connected: true,
        mapping: 'standard',
        timestamp: 0,
        axes: [0, 0, 0, 0],
        buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })),
        vibrationActuator: null,
        hapticActuators: null,
        _bxAdapted: true,
    };

    private merged: Record<number, any> = {};
    private standaloneConnected = false;

    setVirtualActive(active: boolean) {
        this.virtual.active = active;
        if (!active) {
            this.virtual.buttons.fill(0);
            this.virtual.axes.fill(0);
        }

        this.syncStandalone();
    }

    /** Hi ha algun mando físic (de layout estàndard o adaptat) connectat? */
    private hasPhysicalPad(): boolean {
        if (!this.installed) {
            return false;
        }

        for (const gp of this.nativeGetGamepads() || []) {
            if (gp?.connected && !gp.id.includes(VIRTUAL_PAD_ID) && (gp.mapping === 'standard' || this.config.enabled)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Connecta/desconnecta de seguida el mando "extra" (digital + espectadors compartits). Cal fer-ho aquí i no
     * només dins getGamepads(): xCloud no sondeja cap mando fins que n'hi ha un de connectat, així que
     * l'esdeveniment "gamepadconnected" ha de sortir quan la font s'activa.
     */
    private syncStandalone() {
        this.refreshConfig(true);
        this.updateRemoteSlots();
        const sharesPlayer1 = Array.from(this.remoteSlots.entries()).some(([id, slot]) => slot === GamepadAdapter.HOST_SLOT && this.p1Status(id) !== 'pending');
        const hostNeedsSlot = this.hasRemotePlayers() && !this.isTouchOnlyHost();
        this.setStandalone((this.virtual.active || sharesPlayer1 || hostNeedsSlot) && !this.hasPhysicalPad());
    }

    /** Avisa xCloud quan el mando digital passa a ser l'únic mando connectat (i viceversa). */
    private setStandalone(value: boolean) {
        if (value === this.standaloneConnected) {
            return;
        }

        this.standaloneConnected = value;
        this.virtualGamepad.connected = value;
        this.virtualGamepad.timestamp = performance.now();
        BxEvent.dispatch(window, value ? 'gamepadconnected' : 'gamepaddisconnected', {
            gamepad: this.virtualGamepad,
        });
    }

    private fillFromSources(target: { buttons: any[]; axes: number[] }, sources: Array<{ buttons: number[]; axes: number[] }>, base?: { buttons: any[]; axes: number[] }) {
        for (let i = 0; i < 17; i++) {
            let value = base?.buttons[i]?.value ?? 0;
            for (const src of sources) {
                value = Math.max(value, src.buttons[i] ?? 0);
            }

            const btn = target.buttons[i];
            btn.value = value;
            btn.pressed = value > 0.5;
            btn.touched = value > 0;
        }

        for (let i = 0; i < 4; i++) {
            let axis = base?.axes[i] ?? 0;
            for (const src of sources) {
                const v = src.axes[i] ?? 0;
                if (Math.abs(v) > Math.abs(axis)) axis = v;
            }
            target.axes[i] = axis;
        }
    }

    private mergeSources(gp: any, index: number, sources: Array<{ buttons: number[]; axes: number[] }>) {
        let out = this.merged[index];
        if (!out || out.id !== gp.id) {
            out = this.merged[index] = {
                id: gp.id, index: gp.index, connected: true, mapping: 'standard',
                axes: [0, 0, 0, 0],
                buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })),
                hapticActuators: null, vibrationActuator: null, _bxAdapted: true,
            };
        }

        out.timestamp = gp.timestamp;
        out.vibrationActuator = gp.vibrationActuator ?? null;
        this.fillFromSources(out, sources, gp);
        return out;
    }

    // ---------------------------------------------------------------- Espectadors remots (relé)

    /** Estat dels mandos dels espectadors, indexat per l'identificador que dona el relé. */
    readonly remotes = new Map<number, { buttons: number[]; axes: number[]; lastSeen: number; press: number[] }>();

    /** Mòbil o tauleta sense ratolí: l'amfitrió hi juga amb el comandament tàctil o el mando digital. */
    private isTouchOnlyHost(): boolean {
        try {
            return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
        } catch (e) {
            return false;
        }
    }

    /** Un toc ràpid al mòbil es manté premut aquest temps (ms) perquè la consola no se'l perdi entre dues lectures. */
    private static readonly MIN_PRESS_MS = 50;

    // ---- Quin mando és cada dispositiu
    //
    // Cada espectador pot triar (visor o tauler de l'amfitrió): «auto», un jugador concret (1..4) o «none» (només mira:
    // les seves ordres s'ignoren). Diversos dispositius poden compartir jugador (es fusionen). En «auto», el mode del relé
    // decideix: compartit = jugador 1; jugadors = la primera ranura lliure (2, 3, 4).

    private remoteChoice = new Map<number, PadChoice>();
    /** Ranura efectiva de cada espectador: 0 = jugador 1 (comparteix amb l'amfitrió), 1..3 = jugadors 2..4, -1 = cap. */
    private remoteSlots = new Map<number, number>();
    /** Un mando virtual per ranura (1..3); tots els espectadors d'aquella ranura hi escriuen. */
    private slotPads = new Map<number, any>();

    static parseChoice(value: unknown): PadChoice {
        if (value === 'none' || value === 0 || value === '0') {
            return 'none';
        }

        const n = Number(value);
        return n >= 1 && n <= 4 ? (n as PadChoice) : 'auto';
    }

    setRemoteChoice(id: number, value: unknown) {
        const choice = GamepadAdapter.parseChoice(value);
        if ((this.remoteChoice.get(id) ?? 'auto') === choice) {
            return;
        }

        choice === 'auto' ? this.remoteChoice.delete(id) : this.remoteChoice.set(id, choice);
        this.diag(`espectador ${id} tria: ${choice === 'auto' ? 'automàtic' : choice === 'none' ? 'només mirar' : 'jugador ' + choice}`);
        this.refreshConfig(true);
        this.syncStandalone();
        this.syncSlotPads();
        this.onRemotesChanged?.();
    }

    // ---- Permís per controlar el jugador 1 (mode «cal el permís de l'amfitrió»)
    //
    // Amb la preferència en «ask», un espectador que comparteix el jugador 1 (mode compartit o triant-lo) no el controla fins
    // que l'amfitrió li ho concedeix, i només un alhora. Amb «open» (per defecte) tothom es fusiona amb el mando de l'amfitrió.

    private p1Granted: number | null = null;

    /** Estat de l'espectador respecte al jugador 1: null = no el comparteix; 'open' = lliure; 'pending' = espera permís; 'granted' = el controla. */
    p1Status(id: number): 'open' | 'pending' | 'granted' | null {
        if (this.remoteSlots.get(id) !== GamepadAdapter.HOST_SLOT) {
            return null;
        }

        this.refreshConfig();
        if (this.config.p1Control !== 'ask') {
            return 'open';
        }

        return this.p1Granted === id ? 'granted' : 'pending';
    }

    /** Dona el control del jugador 1 a un espectador (retirant-lo a l'anterior) o el retira (null). */
    grantP1(id: number | null) {
        this.p1Granted = id;
        this.diag(id === null ? 'control del jugador 1: retirat' : `control del jugador 1: concedit a l'espectador ${id}`);
        this.syncStandalone();
        this.onRemotesChanged?.();
    }

    getRemoteChoice(id: number): PadChoice {
        return this.remoteChoice.get(id) ?? 'auto';
    }

    /** Jugador (1..4) que controla l'espectador; 0 si només mira; undefined si encara no ha enviat dades. */
    playerOf(id: number): number | undefined {
        const slot = this.remoteSlots.get(id);
        return slot === undefined ? undefined : slot + 1;
    }

    /** Ha enviat dades fa menys de 2 s (per saber quin dispositiu «parla»). */
    isRemoteActive(id: number): boolean {
        const r = this.remotes.get(id);
        return !!r && performance.now() - r.lastSeen < 2000;
    }

    private hasRemotePlayers(): boolean {
        return Array.from(this.remoteSlots.values()).some(slot => slot > 0);
    }

    /** Calcula la ranura de cada espectador: primer les eleccions manuals, després els automàtics (que no es mouen si poden). */
    private updateRemoteSlots() {
        const taken = new Set<number>([GamepadAdapter.HOST_SLOT]);
        if (this.installed) {
            for (const gp of this.nativeGetGamepads() || []) {
                gp?.connected && !gp.id.includes(VIRTUAL_PAD_ID) && taken.add(gp.index);
            }
        }

        const ids = Array.from(this.remotes.keys()).sort((x, y) => x - y);
        const next = new Map<number, number>();

        for (const id of ids) {
            const choice = this.remoteChoice.get(id);
            if (choice === 'none') {
                next.set(id, -1);
            } else if (typeof choice === 'number') {
                next.set(id, choice - 1);
                choice > 1 && taken.add(choice - 1);
            }
        }

        const shared = this.config.remoteMode !== 'players';
        for (const id of ids) {
            if (next.has(id)) {
                continue;
            }

            if (shared) {
                next.set(id, GamepadAdapter.HOST_SLOT);
                continue;
            }

            const prev = this.remoteSlots.get(id);
            const slot = prev !== undefined && prev > 0 && !taken.has(prev) ? prev : [1, 2, 3].find(i => !taken.has(i)) ?? -1;
            slot > 0 && taken.add(slot);
            next.set(id, slot);
        }

        this.remoteSlots = next;
    }

    /**
     * Espectadors que fan de mando del jugador `index` (per reenviar-hi la vibració del joc).
     */
    viewersForGamepad(index: number): number[] {
        const ids: number[] = [];
        this.remoteSlots.forEach((slot, id) => slot === index && ids.push(id));
        return ids;
    }

    /** S'avisa quan entra o surt un espectador o canvia de jugador (el mando digital de l'amfitrió en depèn, vegeu VirtualPad). */
    onRemotesChanged: (() => void) | null = null;

    /**
     * Quan hi ha un espectador, xCloud veu un mando connectat i amaga el seu comandament tàctil. Si l'amfitrió
     * no té cap mando físic es queda sense controls: aleshores cal mostrar-li el mando digital.
     */
    hostNeedsPad(): boolean {
        // A Google TV / Android TV no hi ha pantalla tàctil: un mando digital no es pot tocar (es juga amb un mando físic)
        return this.remotes.size > 0 && !this.hasPhysicalPad() && !this.isAndroidTv();
    }

    private isAndroidTv(): boolean {
        try {
            return !!(window as any).AppInterface?.isTv?.();
        } catch (e) {
            return false;
        }
    }

    setRemoteInput(id: number, buttons: number[], axes: number[]) {
        const isNew = !this.remotes.has(id);
        const now = performance.now();
        const prev = this.remotes.get(id);
        const press = prev?.press ?? new Array<number>(17).fill(-1e9);
        for (let i = 0; i < 17; i++) {
            if (buttons[i] > 0.5 && !(prev && prev.buttons[i] > 0.5)) {
                press[i] = now; // instant en què es prem el botó
            }
        }

        this.remotes.set(id, { buttons, axes, lastSeen: now, press });

        if (isNew) {
            // Primer el jugador 1 (l'amfitrió) i després els altres: si la consola veiés abans el mòbil, el prendria per
            // jugador 1. syncSlotPads() no connecta cap mando d'espectador mentre el cooperatiu no estigui actiu.
            this.refreshConfig(true);
            this.syncStandalone();
            this.syncSlotPads();
            this.onRemotesChanged?.();
        }
    }

    removeRemote(id: number) {
        this.remotes.delete(id);
        this.remoteChoice.delete(id);
        this.remoteSlots.delete(id);
        this.p1Granted === id && (this.p1Granted = null);

        this.updateRemoteSlots();
        this.syncStandalone();
        this.syncSlotPads();
        this.onRemotesChanged?.();
    }

    // ---- Cooperatiu local: perquè la consola vegi els espectadors com a jugadors reals (2, 3 i 4)

    private coOpForced = false;
    private coOpWaitSince = 0;

    /** Traça sempre visible a la consola (BxLogger.info només surt en mode depuració). */
    private diag(...args: any[]) {
        console.log('%c[xCloud Català]%c Mandos', 'color:#4caf50;font-weight:bold', '', ...args);
    }

    private warnedCoOp = false;

    /** Mentre hi hagi espectadors-jugadors, el cooperatiu s'ha de mantenir actiu encara que l'opció estigui apagada. */
    keepsCoOp(): boolean {
        this.updateRemoteSlots();
        return this.hasRemotePlayers();
    }

    /** Batec (cada 2 s, des del relé): xCloud només sondeja els mandos quan en veu un, així que no es pot esperar la lectura. */
    tick() {
        if (this.remotes.size) {
            this.updateRemoteSlots();
            this.syncSlotPads();
        }
    }

    /**
     * Activa el cooperatiu local d'xCloud. Retorna false si encara no està disponible: abans que xCloud creï el
     * gestor de mandos, `toggleLocalCoOp` és una funció buida (marcada amb `isStub`) que no fa res. En aquest cas no
     * es dona per activat i es reintenta a cada lectura.
     */
    private enableCoOp(): boolean {
        const exposed = (window as any).BX_EXPOSED;
        const toggle = exposed?.toggleLocalCoOp;
        if (typeof toggle !== 'function' || toggle.isStub) {
            return false;
        }

        if (this.rebuilding) {
            return exposed.localCoOpActive === true;
        }

        // Es mira l'estat REAL, no si ho vam activar alguna vegada: en tornar a entrar a la partida xCloud crea un gestor de
        // mandos nou amb el cooperatiu apagat, i amb el cooperatiu apagat tots els mandos van al jugador 1.
        const now = performance.now();
        if (exposed.localCoOpActive !== true && now - this.lastCoOpToggle > 1000) {
            this.lastCoOpToggle = now;
            const first = !this.coOpForced;
            this.coOpForced = true;

            // Un mando d'espectador anunciat amb el mode antic queda registrat com a jugador 1: s'esborra abans de commutar
            this.slotPads.forEach(pad => {
                if (pad.connected) {
                    pad.connected = false;
                    BxEvent.dispatch(window, 'gamepaddisconnected', { gamepad: pad });
                }
            });

            toggle(true);

            // El parche no reconnecta el mando buit de l'amfitrió (és «virtual»): es reanuncia aquí, abans dels d'espectador
            if (this.standaloneConnected) {
                BxEvent.dispatch(window, 'gamepaddisconnected', { gamepad: this.virtualGamepad });
                BxEvent.dispatch(window, 'gamepadconnected', { gamepad: this.virtualGamepad });
            }

            this.diag('cooperatiu local activat');
            first && Toast.show(t('local-co-op'), t('enabled'), { instant: true });
        }

        return exposed.localCoOpActive === true;
    }

    private rebuilding = false;

    /** El parche ha creat el gestor de mandos (toggleLocalCoOp ja no és la funció buida)? */
    private coOpPatchAvailable(): boolean {
        const toggle = (window as any).BX_EXPOSED?.toggleLocalCoOp;
        return typeof toggle === 'function' && !toggle.isStub;
    }
    // -Infinity: encara no s'ha commutat mai. Amb 0, el primer segon des que arrenca la pàgina es prenia com a «fa poc»
    // i el cooperatiu no s'activava fins passat 1 s (provocava un comportament diferent segons el moment d'arrencada).
    private lastCoOpToggle = Number.NEGATIVE_INFINITY;

    /** xCloud ha canviat el mode de cooperatiu: els mandos d'espectador es desconnecten i es tornen a connectar per ordre de ranura. */
    private reannounceSlotPads = (e: Event) => {
        if (!(e as CustomEvent).detail) {
            return; // cooperatiu apagat: s'espera que es torni a activar (enableCoOp ho fa a la propera lectura)
        }

        const pads = Array.from(this.slotPads.entries()).filter(([, pad]) => pad.connected).sort((x, y) => x[0] - y[0]);
        for (const [, pad] of pads) {
            pad._noToast = true;
            BxEvent.dispatch(window, 'gamepaddisconnected', { gamepad: pad });
            BxEvent.dispatch(window, 'gamepadconnected', { gamepad: pad });
        }

        pads.length && this.diag(`mandos d'espectador reanunciats (${pads.map(([slot]) => 'J' + (slot + 1)).join(', ')})`);
    };

    /** Quan no queda cap espectador-jugador, es torna al valor que té configurat l'usuari. */
    private restoreCoOp() {
        if (!this.coOpForced || this.hasRemotePlayers()) {
            return;
        }

        this.coOpForced = false;
        this.coOpWaitSince = 0;
        (window as any).BX_EXPOSED?.toggleLocalCoOp?.(!!getStreamPref(StreamPref.LOCAL_CO_OP_ENABLED));
    }

    /** La ranura 0 (jugador 1 de la consola) és sempre de l'amfitrió: físic, digital, ratolí/teclat o fusionat. */
    private static readonly HOST_SLOT = 0;

    private makeSlotPad(slot: number) {
        return {
            id: `${VIRTUAL_PAD_ID} Remote ${slot}`, index: slot, connected: false, mapping: 'standard', timestamp: performance.now(),
            axes: [0, 0, 0, 0],
            buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })),
            vibrationActuator: null, hapticActuators: null, _bxAdapted: true,
        };
    }

    /**
     * Crea, connecta i desconnecta els mandos virtuals dels jugadors 2..4 segons les ranures actuals. El jugador 1 de
     * l'amfitrió s'ha anunciat abans (syncStandalone): així la consola no pren el primer mòbil per jugador 1.
     */
    private syncSlotPads() {
        const wanted = new Set<number>();
        this.remoteSlots.forEach(slot => slot > 0 && wanted.add(slot));

        let canAnnounce = false;
        if (wanted.size) {
            if (this.enableCoOp()) {
                this.coOpWaitSince = 0;
                canAnnounce = true;
            } else {
                // Cooperatiu encara no disponible (xCloud no ha creat el gestor): no s'anuncia res, perquè un mando anunciat amb el
                // mode antic queda registrat com a jugador 1. Si passa de 3 s (el parche no s'ha pogut aplicar), s'anuncia igualment
                // perquè almenys funcioni com a jugador 1.
                this.coOpWaitSince ||= performance.now();
                const waited = performance.now() - this.coOpWaitSince;
                canAnnounce = waited > 3000 && !this.coOpPatchAvailable();
                if (!this.warnedCoOp && waited > 8000) {
                    this.warnedCoOp = true;
                    Toast.show(t('local-co-op'), t('local-co-op-unavailable'), { instant: true });
                }
            }
        }

        wanted.forEach(slot => !this.slotPads.has(slot) && this.slotPads.set(slot, this.makeSlotPad(slot)));

        for (const [slot, pad] of Array.from(this.slotPads.entries())) {
            if (!wanted.has(slot)) {
                if (pad.connected) {
                    pad.connected = false;
                    BxEvent.dispatch(window, 'gamepaddisconnected', { gamepad: pad });
                }
                this.slotPads.delete(slot);
            } else if (!pad.connected && canAnnounce) {
                // Només s'arriba aquí amb el cooperatiu actiu (o, com a recurs, passats 3 s sense parche).
                pad.connected = true;
                pad.timestamp = performance.now();
                this.diag(`jugador ${slot + 1} connectat (cooperatiu local: ${this.coOpForced ? 'actiu' : 'encara no'}, mode: ${this.config.remoteMode})`);
                BxEvent.dispatch(window, 'gamepadconnected', { gamepad: pad });
            }
        }

        wanted.size || this.restoreCoOp();
    }

    private hadPhysical = false;
    private rebuildTimer: number | null = null;

    /** Torna a numerar els jugadors a xCloud (apaga i encén el cooperatiu local): els mandos es tornen a anunciar per índex. */
    private scheduleCoOpRebuild() {
        if (this.rebuildTimer !== null) {
            return;
        }

        this.rebuildTimer = window.setTimeout(() => {
            this.rebuildTimer = null;
            const toggle = (window as any).BX_EXPOSED?.toggleLocalCoOp;
            if (typeof toggle !== 'function' || toggle.isStub) {
                return;
            }

            this.diag('mando físic nou: es refà l\'ordre dels jugadors');
            this.rebuilding = true;
            toggle(false);
            window.setTimeout(() => {
                this.rebuilding = false;
                toggle(this.hasRemotePlayers() || !!getStreamPref(StreamPref.LOCAL_CO_OP_ENABLED)); // reanuncia els mandos (bx-coop-toggled)
            }, 250);
        }, 400);
    }

    clearRemotes() {
        Array.from(this.remotes.keys()).forEach(id => this.removeRemote(id));
    }

    private static readonly NEUTRAL = { buttons: new Array<number>(17).fill(0), axes: [0, 0, 0, 0] };

    /** Estat d'un espectador amb el temps mínim de pulsació aplicat (els tocs molt breus no es perden). */
    private heldState(r: { buttons: number[]; axes: number[]; press: number[] }) {
        const now = performance.now();
        const buttons = r.buttons.map((v, i) => (v <= 0.5 && now - r.press[i] < GamepadAdapter.MIN_PRESS_MS ? 1 : v));
        return { buttons, axes: r.axes };
    }

    /** Estat dels espectadors que controlen la ranura donada. Un en segon pla (sense dades > 3 s) es considera en repòs. */
    private activeRemoteStates(slot: number) {
        const now = performance.now();
        const out: Array<{ buttons: number[]; axes: number[] }> = [];
        this.remotes.forEach((r, id) => {
            if (this.remoteSlots.get(id) !== slot || (slot === GamepadAdapter.HOST_SLOT && this.p1Status(id) === 'pending')) {
                return;
            }

            out.push(now - r.lastSeen > 3000 ? GamepadAdapter.NEUTRAL : this.heldState(r));
        });
        return out;
    }

    private assignRemotePlayers(result: Array<Gamepad | null>) {
        this.syncSlotPads();

        const now = performance.now();
        const bySlot = new Map<number, number[]>();
        this.remoteSlots.forEach((slot, id) => {
            if (slot > 0) {
                const list = bySlot.get(slot) ?? [];
                list.push(id);
                bySlot.set(slot, list);
            }
        });

        bySlot.forEach((ids, slot) => {
            const pad = this.slotPads.get(slot);
            if (!pad) {
                return;
            }

            const states = this.activeRemoteStates(slot);
            const physical = result[slot];
            if (physical?.connected && physical !== pad) {
                // Un mando físic de l'amfitrió ocupa aquesta ranura: s'hi fusiona en lloc de tapar-lo
                result[slot] = this.mergeSources(physical, slot, states) as any;
                return;
            }

            pad.timestamp = now;
            this.fillFromSources(pad, states);
            result[slot] = pad;
        });
    }

    private adaptOne(gp: Gamepad | null): Gamepad | AdaptedGamepad | null {
        if (!gp) {
            return gp;
        }

        // Ja adaptat o mando virtual del mòdul de ratolí i teclat
        if ((gp as any)._bxAdapted || gp.id.includes('xCloud Català')) {
            return gp;
        }

        this.refreshConfig();
        if (!this.config.enabled || !gp.connected) {
            return gp;
        }

        const info = getPhysicalInfo(gp);
        if (this.learningKeys.has(info.key)) {
            return gp;
        }

        let out = this.adapted[gp.index];
        if (!out || out.id !== gp.id) {
            out = {
                id: gp.id,
                index: gp.index,
                connected: true,
                mapping: 'standard',
                timestamp: gp.timestamp,
                axes: [0, 0, 0, 0],
                buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })),
                vibrationActuator: (gp as any).vibrationActuator ?? null,
                hapticActuators: (gp as any).hapticActuators ?? null,
                _bxAdapted: true,
                _bxPhysicalIndex: gp.index,
            };
            this.adapted[gp.index] = out;
        }

        out.connected = gp.connected;
        out.timestamp = gp.timestamp;
        out.vibrationActuator = (gp as any).vibrationActuator ?? null;

        // Els mandos ja estàndard només necessiten l'opció Nintendo
        const profile = gp.mapping === 'standard' && !this.hasCustomProfile(info.key) ? null : this.getProfile(info, gp);
        this.convert(gp, profile, out);

        return out;
    }

    private convert(gp: Gamepad, profile: AdapterProfile | null, out: AdaptedGamepad) {
        const { swapFace, deadzone } = this.config;

        // Botons
        for (let i = 0; i <= 16; i++) {
            let value: number;
            if (profile) {
                value = GamepadAdapter.readSource(gp, profile.buttons[i]);
            } else {
                const b = gp.buttons[i];
                value = b ? (b.value || (b.pressed ? 1 : 0)) : 0;
            }

            let target = i;
            if (swapFace) {
                // Disposició Nintendo: A↔B, X↔Y
                if (i === XKey.A) target = XKey.B;
                else if (i === XKey.B) target = XKey.A;
                else if (i === XKey.X) target = XKey.Y;
                else if (i === XKey.Y) target = XKey.X;
            }

            const btn = out.buttons[target]!;
            btn.value = value;
            btn.pressed = value > 0.5;
            btn.touched = value > 0;
        }

        // Palanques amb zona morta radial
        for (let stick = 0; stick < 2; stick++) {
            const xi = stick * 2;
            const yi = xi + 1;
            let x = profile ? GamepadAdapter.readSource(gp, profile.axes[xi]) : (gp.axes[xi] ?? 0);
            let y = profile ? GamepadAdapter.readSource(gp, profile.axes[yi]) : (gp.axes[yi] ?? 0);

            const mag = Math.hypot(x, y);
            if (mag < deadzone) {
                x = 0;
                y = 0;
            } else if (deadzone > 0) {
                const scaled = Math.min(1, (mag - deadzone) / (1 - deadzone));
                x = (x / mag) * scaled;
                y = (y / mag) * scaled;
            }

            out.axes[xi] = x;
            out.axes[yi] = y;
        }

        // Gallets analògics: si la font és digital, el valor ja és 0/1
        // (ja inclòs a la lectura dels botons LT/RT).
    }
}

export { identityProfile, cloneProfile };
