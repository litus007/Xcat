import { GlobalPref } from "@/enums/pref-keys";
import { BxEventBus } from "@utils/bx-event-bus";
import { BxLogger } from "@utils/bx-logger";
import { AppInterface, SCRIPT_VERSION, STATES } from "@utils/global";
import { CE } from "@utils/html";
import { getGlobalPref } from "@utils/pref-utils";
import { Toast } from "@utils/toast";
import { t } from "@utils/translation";
import { GamepadAdapter } from "@modules/gamepad-adapter";
import { getNativeAudioContext, getNativeCreateDataChannel, getNativeRTCPeerConnection, getNativeSetLocalDescription } from "@utils/monkey-patches";
import { RumbleTap, type RumbleData } from "@modules/relay/rumble-tap";
import { RelayPanel, type PanelState } from "@modules/relay/relay-panel";
import { ClipRecorder } from "@modules/clip-recorder";

/** Mida d'un fotograma d'entrada de l'espectador (sense l'identificador que hi afegeix el relé). */
const INPUT_FRAME_SIZE = 26;
const RETRY_MS = 4000;
const HEARTBEAT_MS = 10000;
const PEER_GRACE_MS = 60000;      // temps que es mantenen els parells WebRTC si cau la senyalització
const PILL_VISIBLE_MS = 12000;
const DISCONNECT_GRACE_MS = 6000;   // temps que s'espera abans de refer la connexió d'un espectador "disconnected"
const MIN_REBUILD_GAP_MS = 2000;    // separació mínima entre dues reconstruccions del mateix espectador
const MAX_PEER_REBUILDS = 6;        // reconstruccions seguides sense arribar a connectar abans de rendir-se
const JOIN_RETRY_MS = 1000;         // reintents mentre encara no hi ha vídeo per reenviar
const JOIN_RETRIES = 15;
const RELAY_TOTAL_BITRATE = 12_000_000; // pressupost total cap als espectadors: la Wi-Fi de l'amfitrió també rep el vídeo d'xCloud
const RELAY_TOTAL_BITRATE_SAME_RES = 16_000_000; // amb «igual que l'amfitrió» (p. ex. 1080p) cal més taxa de bits perquè no es vegi pixelat
const RELAY_MIN_BITRATE = 3_000_000;
const RUMBLE_MIN_GAP_MS = 30;           // màxim ~33 ordres de vibració per segon cap a cada espectador
const ADAPT_INTERVAL_MS = 2500;        // cada quant es mira si el dispositiu que comparteix va just
const ADAPT_STEPS = [1, 1.5, 2];        // multiplicadors extra de reducció de resolució (0 = cap)
const ADAPT_BAD_TICKS = 2;              // mostrejos seguits "limitat per CPU" abans de baixar un graó
const ADAPT_GOOD_TICKS = 12;            // mostrejos seguits bons abans de tornar a pujar un graó
const TRUSTED_KEY = 'BetterXcloud.RelayTrusted';
const MAX_TRUSTED = 20;

type Peer = {
    id: number;
    name: string;
    sid: string;
    vsid: number;
    pc: RTCPeerConnection;
    pendingCandidates: RTCIceCandidateInit[];
    hasRemoteDescription: boolean;
    queue: Promise<void>;               // la senyalització es processa en ordre (evita candidats abans de l'oferta)
    adaptStep: number;                  // índex a ADAPT_STEPS (0 = sense reducció extra)
    badTicks: number;
    goodTicks: number;
    rebuilds: number;
    disconnectTimer: number | null;
    /** Última mostra del codificador d'aquest espectador (per al diagnòstic). */
    stat?: { fps: number; height: number; encoder: string; reason: string };
};

type JoinRequest = { rid: number; name: string; deviceId: string; ip: string };
export type ApprovalAnswer = 'allow' | 'always' | 'deny';

/**
 * Repetidor de la partida a altres dispositius de la xarxa local.
 *
 * Aquesta pàgina (l'"amfitrió") es connecta al relé local (programa del PC o servidor de l'app d'Android)
 * i, per cada espectador, obre una connexió WebRTC directa que reenvia el vídeo i l'àudio que ja rep de la
 * consola/núvol. Els mandos dels espectadors tornen pel relé i es converteixen en jugadors reals
 * (cooperatiu local) o es fusionen amb el jugador 1, segons la configuració.
 */
export class RelayHost {
    private static instance: RelayHost;
    public static getInstance = () => RelayHost.instance ?? (RelayHost.instance = new RelayHost());
    private readonly LOG_TAG = 'RelayHost';

    private ws: WebSocket | null = null;
    private active = false;
    private retryTimer: number | null = null;
    private heartbeatTimer: number | null = null;
    private graceTimer: number | null = null;
    private diagTimer: number | null = null;
    private warnedUnavailable = false;
    private peers = new Map<number, Peer>();
    // padOnly: espectador que només fa de mando (sense vídeo ni connexió WebRTC)
    private viewers = new Map<number, { name: string; vsid: number; padOnly: boolean }>();
    private lastRebuild = new Map<number, number>();
    private source: RTCPeerConnection | null = null;   // connexió d'xCloud d'on surt el vídeo (fixada en començar)
    /** true = el codificador és per maquinari (GPU); false = per programari (CPU); null = encara no es sap. */
    private hwEncoder: boolean | null = null;
    private hwCodecMime: string | null = null;
    private encoderProbe: Promise<void> | null = null;
    private encoderReport = '';
    private sourceHeight = 0;                          // alçada del vídeo de la partida (per calcular la reducció)
    private adaptTimer: number | null = null;
    private rumbleLast = new Map<number, { t: number; key: string }>();
    private info: { pin: string; urls: string[]; name?: string } | null = null;
    private audio: { ctx: AudioContext; sink: HTMLAudioElement; track: MediaStreamTrack } | null = null;

    private $pill: HTMLElement | null = null;
    private hidePillTimer: number | null = null;
    private promptQueue: JoinRequest[] = [];
    private $prompt: HTMLElement | null = null;
    private readonly adapter = GamepadAdapter.getInstance();

    /** Adreça que la política de seguretat (CSP) d'xbox.com ha bloquejat, si n'hi ha hagut cap. */
    private cspBlocked: string | null = null;

    setup() {
        // Si la pàgina bloqueja la connexió amb el relé, ho sabem i ho diem (un WebSocket no explica per què falla)
        document.addEventListener?.('securitypolicyviolation', (e: any) => {
            if (/^wss?:/i.test(e.blockedURI || '')) {
                this.cspBlocked = e.blockedURI;
            }
        });

        BxEventBus.Stream.on('state.playing', () => this.start());
        BxEventBus.Stream.on('state.stopped', () => this.stop());

        // La vibració del joc arriba d'xCloud i es reenvia als espectadors (mòbil que vibra o mando amb motors)
        RumbleTap.setup(data => this.onRumble(data));

        // Tauler «Compartir partida» (QR, espectadors, guia): Ctrl+Alt+R o clic a la bombolla del relé
        window.addEventListener('keydown', e => {
            if (e.ctrlKey && e.altKey && e.code === 'KeyR') {
                e.preventDefault();
                this.togglePanel();
            }
        });
    }

    /** Vibració del joc → espectadors que fan de mando d'aquell jugador. */
    private onRumble(data: RumbleData) {
        if (!this.active || !this.ws) {
            return;
        }

        const now = performance.now();
        const stop = !data.leftMotorPercent && !data.rightMotorPercent && !data.leftTriggerMotorPercent && !data.rightTriggerMotorPercent;
        const key = `${data.leftMotorPercent}|${data.rightMotorPercent}|${data.leftTriggerMotorPercent}|${data.rightTriggerMotorPercent}`;

        for (const id of this.adapter.viewersForGamepad(data.gamepadIndex)) {
            const last = this.rumbleLast.get(id);
            // Sempre passa l'aturada; la resta, limitada en freqüència i sense repetir el mateix valor seguit
            if (!stop && last && (now - last.t < RUMBLE_MIN_GAP_MS || (last.key === key && now - last.t < 150))) {
                continue;
            }

            this.rumbleLast.set(id, { t: now, key: stop ? 'stop' : key });
            this.send({
                type: 'rumble', to: id,
                l: data.leftMotorPercent, r: data.rightMotorPercent,
                lt: data.leftTriggerMotorPercent, rt: data.rightTriggerMotorPercent,
                ms: data.durationMs,
            });
        }
    }

    togglePanel() {
        RelayPanel.toggle(() => this.panelState());
    }

    private panelState(): PanelState | null {
        if (!this.info || !this.active) {
            return null;
        }

        return {
            pin: this.info.pin,
            urls: this.info.urls,
            mode: String(getGlobalPref(GlobalPref.RELAY_VIEWER_MODE)),
            viewers: [...this.viewers.entries()].map(([id, v]) => ({
                id, name: v.name, padOnly: v.padOnly,
                choice: String(this.adapter.getRemoteChoice(id)),
                player: this.adapter.playerOf(id) ?? null,
                active: this.adapter.isRemoteActive(id),
                p1: this.adapter.p1Status(id),
            })),
            p1Mode: String(getGlobalPref(GlobalPref.RELAY_P1_CONTROL)),
            onGrantP1: id => {
                this.adapter.grantP1(id);
                this.pushPadStates();
                this.showPill(true);
            },
            encoderReport: this.encoderReport,
            encoder: this.hwEncoder === null ? '' : this.hwEncoder ? `GPU (${(this.hwCodecMime || '').replace('video/', '')})` : 'CPU',
            onKick: id => this.send({ type: 'kick', id }),
            onSetPad: (id, choice) => {
                this.adapter.setRemoteChoice(id, choice);
                this.pushPadStates();
                this.showPill(true);
            },
            onIdentify: id => this.send({ type: 'signal', to: id, data: { type: 'identify' } }),
            clip: ClipRecorder.isSupported() ? {
                enabled: ClipRecorder.getInstance().isActive(),
                save: () => ClipRecorder.getInstance().saveClip(),
                seconds: () => ClipRecorder.getInstance().availableSeconds(),
            } : undefined,
        };
    }

    private padStateSent = new Map<number, string>();

    /** «Jugador 1: PC · Jugador 2: Maria»: qui controla cada jugador (per mostrar-ho al visor i detectar mandos repetits). */
    private playersOverview(): string[] {
        const names: string[][] = [[], [], [], []];
        this.viewers.forEach((v, id) => {
            const player = this.adapter.playerOf(id);
            player && names[player - 1]!.push(v.name || `Dispositiu ${id}`);
        });
        names[0]!.unshift('Amfitrió');
        return names.map(list => list.join(' + '));
    }

    private p1Notified = new Set<number>();

    /** Avisa l'amfitrió (una sola vegada per espectador) que algú espera el permís per controlar el jugador 1. */
    private notifyP1Requests() {
        this.viewers.forEach((v, id) => {
            if (this.adapter.p1Status(id) === 'pending') {
                if (!this.p1Notified.has(id)) {
                    this.p1Notified.add(id);
                    Toast.show(t('relay-p1'), t('relay-p1-request', { name: v.name || `Dispositiu ${id}` }), { instant: true });
                }
            } else {
                this.p1Notified.delete(id);
            }
        });

        Array.from(this.p1Notified).forEach(id => !this.viewers.has(id) && this.p1Notified.delete(id));
    }

    /** Diu a cada espectador quin jugador és (només quan canvia): així el visor mostra «Jugador 2» i es veu si hi ha un error. */
    private pushPadStates(force = false) {
        if (!this.active || !this.ws) {
            return;
        }

        this.notifyP1Requests();
        const players = this.playersOverview();
        const mode = String(getGlobalPref(GlobalPref.RELAY_VIEWER_MODE));
        this.viewers.forEach((_v, id) => {
            const msg = { type: 'pad-state', choice: this.adapter.getRemoteChoice(id), player: this.adapter.playerOf(id) ?? null, p1: this.adapter.p1Status(id), mode, players };
            const key = JSON.stringify(msg);
            if (force || this.padStateSent.get(id) !== key) {
                this.padStateSent.set(id, key);
                this.send({ type: 'signal', to: id, data: msg });
            }
        });

        // Els que ja no hi són
        Array.from(this.padStateSent.keys()).forEach(id => !this.viewers.has(id) && this.padStateSent.delete(id));
    }

    /** Informa els espectadors de la partida en curs (el visor hi lliga els seus ajustos de mando). */
    private sendInfo() {
        const title = STATES.currentStream.titleInfo?.product?.title || '';
        this.send({ type: 'info', title });
    }

    // ---------------------------------------------------------------- Cicle de vida

    private currentSource(): RTCPeerConnection | null {
        const pc = STATES.currentStream.peerConnection;
        return pc && pc.connectionState !== 'closed' ? pc : null;
    }

    private start() {
        if (!getGlobalPref(GlobalPref.RELAY_ENABLED)) {
            this.stop();
            return;
        }

        // Un segon "state.playing" de la mateixa sessió no ha de tirar avall els espectadors
        const source = this.currentSource();
        if (this.active && source && source === this.source) {
            if (!this.ws && !this.retryTimer) {
                this.connect();
            }
            return;
        }

        this.stop();
        this.active = true;
        this.source = source;
        this.warnedUnavailable = false;
        this.adaptTimer = window.setInterval(() => this.adaptPeers(), ADAPT_INTERVAL_MS);
        this.connect();
    }

    private stop() {
        this.active = false;
        this.retryTimer && window.clearTimeout(this.retryTimer);
        this.heartbeatTimer && window.clearInterval(this.heartbeatTimer);
        this.graceTimer && window.clearTimeout(this.graceTimer);
        this.diagTimer && window.clearInterval(this.diagTimer);
        this.adaptTimer && window.clearInterval(this.adaptTimer);
        this.retryTimer = this.heartbeatTimer = this.graceTimer = this.diagTimer = this.adaptTimer = null;

        const ws = this.ws;
        this.ws = null;
        try { ws?.close(); } catch (e) {}

        this.closeAllPeers();
        this.viewers.clear();
        this.lastRebuild.clear();
        this.source = null;
        this.releaseAudio();
        this.closePrompt(true);
        this.hidePill();
    }

    private closeAllPeers() {
        this.peers.forEach(peer => this.closePeer(peer));
        this.peers.clear();
        this.adapter.clearRemotes();
    }

    /** L'app d'Android porta el relé incorporat; al PC cal executar-lo (bun relay/relay.mjs). */
    private resolveUrl(): string | null {
        try {
            // App d'escriptori (Electron): té el relé integrat. No s'hi exposa AppInterface perquè l'script no es
            // pensi que és l'app d'Android (captura de ratolí, servidor de punter, etc.)
            const desktop = (window as any).XcatDesktop;
            if (desktop && desktop.startRelayServer) {
                const port = desktop.startRelayServer();
                return port ? `ws://127.0.0.1:${port}/ws?role=host` : null;
            }

            if (AppInterface && (AppInterface as any).startRelayServer) {
                const port = (AppInterface as any).startRelayServer();
                return port ? `ws://127.0.0.1:${port}/ws?role=host` : null;
            }
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'startRelayServer', e);
        }

        return `ws://127.0.0.1:${getGlobalPref(GlobalPref.RELAY_PORT)}/ws?role=host`;
    }

    private connect() {
        if (!this.active) {
            return;
        }

        const url = this.resolveUrl();
        if (!url) {
            return;
        }

        let ws: WebSocket;
        try {
            ws = new WebSocket(url);
        } catch (e) {
            this.scheduleRetry();
            return;
        }

        ws.binaryType = 'arraybuffer';
        this.ws = ws;

        ws.addEventListener('open', () => {
            // Batec: manté viva la connexió encara que no hi hagi res a dir
            this.heartbeatTimer && window.clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = window.setInterval(() => this.send({ type: 'ping' }), HEARTBEAT_MS);
        });

        ws.addEventListener('message', e => {
            if (typeof e.data === 'string') {
                try {
                    this.onMessage(JSON.parse(e.data));
                } catch (err) {
                    BxLogger.warning(this.LOG_TAG, 'Missatge no vàlid', err);
                }
            } else {
                this.onInput(e.data as ArrayBuffer);
            }
        });

        ws.addEventListener('error', () => {
            console.log('%c[xCloud Català]%c Relé', 'color:#4caf50;font-weight:bold', '', `error de connexió amb ${url}`);
            if (!this.warnedUnavailable) {
                this.warnedUnavailable = true;
                // A Android el relé va dins de l'app: no té sentit dir que s'executi al PC
                const reason = this.cspBlocked ? t('relay-blocked-csp') : t(AppInterface ? 'relay-unavailable-app' : 'relay-unavailable');
                Toast.show(`${reason} (${url})`, '📡', { instant: true });
            }
        });

        ws.addEventListener('close', () => {
            if (this.ws !== ws) {
                return;
            }

            this.ws = null;
            this.heartbeatTimer && window.clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
            this.closePrompt(true);

            // Les connexions WebRTC són directes: no depenen del relé. Es conserven una estona
            // per si el relé torna (es reconcilien en rebre el nou "hello").
            this.graceTimer && window.clearTimeout(this.graceTimer);
            this.graceTimer = window.setTimeout(() => this.closeAllPeers(), PEER_GRACE_MS);

            this.scheduleRetry();
        });
    }

    private scheduleRetry() {
        if (!this.active || this.retryTimer) {
            return;
        }

        this.retryTimer = window.setTimeout(() => {
            this.retryTimer = null;
            this.connect();
        }, RETRY_MS);
    }

    private send(obj: any) {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(obj));
        }
    }

    // ---------------------------------------------------------------- Missatges del relé

    private onMessage(msg: any) {
        switch (msg.type) {
            case 'hello':
                this.onHello(msg);
                break;
            case 'viewer-joined':
                this.onViewerJoined(msg.id, msg.name, msg.vsid, 0, !!msg.padOnly);
                break;
            case 'viewer-left':
                this.onViewerLeft(msg.id);
                break;
            case 'signal':
                this.onSignal(msg.from, msg.data);
                break;
            case 'echo':
                // Ping de latència d'un espectador: es retorna tal qual
                this.send({ type: 'echo', to: msg.from, t: msg.t });
                break;
            case 'join-request':
                this.onJoinRequest({ rid: msg.rid, name: String(msg.name || '?'), deviceId: String(msg.deviceId || ''), ip: String(msg.ip || '') });
                break;
        }
    }

    private onHello(msg: any) {
        this.info = { pin: String(msg.pin), urls: Array.isArray(msg.urls) ? msg.urls : [], name: msg.name };
        this.graceTimer && window.clearTimeout(this.graceTimer);
        this.graceTimer = null;

        // Reconciliació: s'eliminen els parells d'espectadors que ja no hi són i es mantenen els que van bé
        const listed = new Map<number, { name: string; vsid: number; padOnly: boolean }>(
            (msg.viewers || []).map((v: any) => [v.id, { name: v.name, vsid: v.vsid, padOnly: !!v.padOnly }]),
        );
        const previous = this.viewers;
        this.viewers = new Map(listed);

        // Els espectadors només-mando no tenen parell WebRTC: el seu mando virtual també s'ha d'oblidar si ja no hi són
        previous.forEach((v, id) => {
            if (!this.peers.has(id) && (!listed.has(id) || listed.get(id)!.vsid !== v.vsid)) {
                this.adapter.removeRemote(id);
            }
        });
        this.sendInfo();
        for (const [id, peer] of Array.from(this.peers.entries())) {
            if (!listed.has(id) || listed.get(id)!.vsid !== peer.vsid) {
                this.closePeer(peer);
                this.peers.delete(id);
                this.adapter.removeRemote(id);   // també el mando virtual: evita mandos repetits
            }
        }

        listed.forEach((v, id) => this.onViewerJoined(id, v.name, v.vsid));

        this.showPill(true);
        this.startDiagnostics();
    }

    /** [id][1][17 botons u8][4 eixos i16 BE] */
    private onInput(buffer: ArrayBuffer) {
        if (buffer.byteLength !== INPUT_FRAME_SIZE + 1) {
            return;
        }

        const dv = new DataView(buffer);
        if (dv.getUint8(1) !== 1) {
            return;
        }

        const id = dv.getUint8(0);
        const buttons: number[] = new Array(17);
        for (let i = 0; i < 17; i++) {
            buttons[i] = dv.getUint8(2 + i) / 255;
        }

        const axes: number[] = new Array(4);
        for (let i = 0; i < 4; i++) {
            axes[i] = dv.getInt16(19 + i * 2) / 32767;
        }

        this.adapter.setRemoteInput(id, buttons, axes);

        // El primer cop que parla (o mentre encara no té jugador), se li diu quin mando és sense esperar el batec de 2 s
        const sent = this.padStateSent.get(id);
        if (!sent || sent.includes('"player":null')) {
            this.pushPadStates();
        }
    }

    // ---------------------------------------------------------------- Aprovació d'espectadors (sense PIN)

    private loadTrusted(): string[] {
        try {
            const list = JSON.parse(window.localStorage.getItem(TRUSTED_KEY) || '[]');
            return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
        } catch (e) {
            return [];
        }
    }

    private saveTrusted(deviceId: string) {
        if (!deviceId) {
            return;
        }

        const list = this.loadTrusted().filter(id => id !== deviceId);
        list.push(deviceId);
        try {
            window.localStorage.setItem(TRUSTED_KEY, JSON.stringify(list.slice(-MAX_TRUSTED)));
        } catch (e) {}
    }

    /** Pregunta a la persona davant la pantalla. És un mètode a part perquè es pugui substituir (proves). */
    protected askApproval(req: JoinRequest): Promise<ApprovalAnswer> {
        return new Promise(resolve => {
            const answer = (a: ApprovalAnswer) => { this.closePrompt(false); resolve(a); };
            const mk = (label: string, cls: string, a: ApprovalAnswer) => {
                const $b = CE('button', { class: `bx-relay-btn ${cls}`, type: 'button' }, label);
                $b.addEventListener('click', () => answer(a));
                return $b;
            };

            this.$prompt?.remove();
            this.$prompt = CE('div', { class: 'bx-relay-prompt', role: 'alertdialog' },
                CE('div', { class: 'bx-relay-prompt-title' }, t('relay-request', { name: req.name })),
                CE('div', { class: 'bx-relay-prompt-note' }, req.ip),
                CE('div', { class: 'bx-relay-prompt-buttons' },
                    mk(t('relay-allow'), 'bx-relay-allow', 'allow'),
                    req.deviceId ? mk(t('relay-allow-always'), 'bx-relay-allow', 'always') : null,
                    mk(t('relay-deny'), 'bx-relay-deny', 'deny'),
                ),
            );
            document.documentElement.appendChild(this.$prompt);
            (this.$prompt as any).__resolve = () => resolve('deny');
        });
    }

    private closePrompt(denyPending: boolean) {
        const $p = this.$prompt as any;
        this.$prompt = null;
        $p?.remove();
        denyPending && $p?.__resolve?.();
    }

    private async onJoinRequest(req: JoinRequest) {
        // Dispositius ja aprovats abans: entren sols
        if (req.deviceId && this.loadTrusted().includes(req.deviceId)) {
            this.send({ type: 'approve', rid: req.rid });
            return;
        }

        this.promptQueue.push(req);
        if (this.promptQueue.length > 1) {
            return; // ja hi ha un diàleg obert: les altres esperen el seu torn
        }

        while (this.promptQueue.length) {
            const current = this.promptQueue[0]!;
            const answer = await this.askApproval(current);
            this.promptQueue.shift();

            if (answer === 'deny') {
                this.send({ type: 'deny', rid: current.rid });
            } else {
                answer === 'always' && this.saveTrusted(current.deviceId);
                this.send({ type: 'approve', rid: current.rid });
            }
        }
    }

    // ---------------------------------------------------------------- Àudio

    /**
     * L'àudio es passa per WebAudio: és més fiable que reenviar directament una pista remota d'àudio,
     * que a Chrome pot arribar en silenci. El <audio> mut manté la pista "activa" (error conegut de Chrome).
     * Es fa servir l'AudioContext original: el parchejat sobreescriuria STATES.currentStream.audioContext
     * i trencaria el control de volum del joc.
     */
    private getAudioTrack(): MediaStreamTrack | null {
        if (this.audio && this.audio.track.readyState === 'live') {
            return this.audio.track;
        }

        this.releaseAudio();

        const original = this.source?.getReceivers().map(r => r.track).find(tr => tr?.kind === 'audio' && tr.readyState === 'live') || null;
        if (!original) {
            return null;
        }

        try {
            const sink = new Audio();
            sink.muted = true;
            sink.srcObject = new MediaStream([original]);
            sink.play().catch(() => {});

            const NativeAudioContext = getNativeAudioContext();
            const ctx = new NativeAudioContext({ latencyHint: 'interactive' });
            const node = ctx.createMediaStreamSource(new MediaStream([original]));
            const dest = ctx.createMediaStreamDestination();
            node.connect(dest);
            ctx.resume().catch(() => {});

            const track = dest.stream.getAudioTracks()[0]!;
            this.audio = { ctx, sink, track };
            return track;
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'WebAudio no disponible: es reenvia la pista directament', e);
            return original;
        }
    }

    private releaseAudio() {
        if (!this.audio) {
            return;
        }

        try { this.audio.sink.srcObject = null; } catch (e) {}
        try { this.audio.ctx.close(); } catch (e) {}
        this.audio = null;
    }

    // ---------------------------------------------------------------- WebRTC cap als espectadors

    private getSourceVideo(): MediaStreamTrack | null {
        const track = this.source?.getReceivers().map(r => r.track).find(tr => tr?.kind === 'video' && tr.readyState === 'live');
        return track || null;
    }

    private onViewerJoined(id: number, name: string, vsid: number, attempt = 0, padOnly?: boolean) {
        const previous = this.viewers.get(id);
        const only = padOnly ?? (previous && previous.vsid === vsid ? previous.padOnly : false);

        // Mateixa id amb una altra unió: l'estat antic (inclòs el mando virtual) s'oblida del tot
        if (previous && previous.vsid !== vsid && !this.peers.has(id)) {
            this.adapter.removeRemote(id);
        }

        this.viewers.set(id, { name, vsid, padOnly: only });
        this.padStateSent.delete(id);

        // Mateixa unió i la connexió va bé: no es fa res (el relé informa dues vegades en tornar el host)
        const existing = this.peers.get(id);
        if (existing && existing.vsid === vsid && ['new', 'connecting', 'connected'].includes(existing.pc.connectionState)) {
            return;
        }

        if (existing) {
            this.closePeer(existing);
            this.peers.delete(id);
            if (existing.vsid !== vsid) {
                // Un espectador que torna a entrar (mateix id, altra unió): s'oblida del tot l'estat antic,
                // inclòs el mando virtual, perquè no en quedi un de repetit
                this.adapter.removeRemote(id);
            }
        }

        // Només mando: no hi ha vídeo ni WebRTC, el relé ja porta les ordres del mando
        if (only) {
            this.showPill(true);
            return;
        }

        this.createPeer(id, name, vsid, attempt, existing && existing.vsid === vsid ? existing.rebuilds : 0);
    }

    private async createPeer(id: number, name: string, vsid: number, attempt: number, rebuilds: number) {
        if (!this.source) {
            this.source = this.currentSource();
        }

        const video = this.getSourceVideo();
        if (!video) {
            // Encara no hi ha vídeo per reenviar: es reintenta uns segons en lloc de deixar l'espectador sense imatge
            if (attempt < JOIN_RETRIES) {
                window.setTimeout(() => {
                    const v = this.viewers.get(id);
                    if (this.active && v && v.vsid === vsid && !this.peers.has(id)) {
                        this.onViewerJoined(id, name, vsid, attempt + 1);
                    }
                }, JOIN_RETRY_MS);
            } else {
                BxLogger.warning(this.LOG_TAG, `Espectador ${id}: no hi ha pista de vídeo per reenviar`);
            }
            return;
        }

        // Constructor original: el parchejat sobreescriuria STATES.currentStream.peerConnection amb aquesta connexió
        const NativePeerConnection = getNativeRTCPeerConnection();
        const pc = new NativePeerConnection({ iceServers: [] }); // només xarxa local
        const sid = Math.random().toString(36).slice(2, 10);
        const peer: Peer = {
            id, name, sid, vsid, pc,
            pendingCandidates: [], hasRemoteDescription: false,
            queue: Promise.resolve(), adaptStep: 0, badTicks: 0, goodTicks: 0, rebuilds, disconnectTimer: null,
        };
        this.peers.set(id, peer);

        // Canal de dades d'entrada (sense ordre ni reintents, com UDP): les ordres del mando arriben amb menys latència
        // que pel WebSocket (TCP) quan la Wi-Fi perd paquets. Si no s'obre, l'espectador continua enviant pel relé.
        try {
            const dc = getNativeCreateDataChannel().call(pc, 'xcat-input', { ordered: false, maxRetransmits: 0 });
            dc.binaryType = 'arraybuffer';
            dc.addEventListener('message', e => {
                if (!(e.data instanceof ArrayBuffer) || this.peers.get(id) !== peer) {
                    return;
                }

                // Mateix fotograma que pel relé ([1][17 botons][4 eixos]) amb el prefix de l'identificador de l'espectador
                const framed = new Uint8Array(e.data.byteLength + 1);
                framed[0] = id;
                framed.set(new Uint8Array(e.data), 1);
                this.onInput(framed.buffer);
            });
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'No es pot crear el canal d\'entrada', e);
        }

        const stream = new MediaStream();
        try {
            (video as any).contentHint = this.hwEncoder === true ? 'motion' : 'detail';
        } catch (e) {}
        pc.addTrack(video, stream);

        const audio = this.getAudioTrack();
        // Flux separat: amb el mateix msid Chromium sincronitza àudio i vídeo al receptor i el vídeo s'espera l'àudio
        audio && pc.addTrack(audio, new MediaStream());

        pc.addEventListener('icecandidate', e => {
            e.candidate && this.send({ type: 'signal', to: id, data: { ...e.candidate.toJSON(), sid } });
        });

        pc.addEventListener('connectionstatechange', () => {
            const state = pc.connectionState;
            BxLogger.info(this.LOG_TAG, `Espectador ${id}`, state);

            if (this.peers.get(id) !== peer) {
                return; // connexió antiga (ja substituïda)
            }

            peer.disconnectTimer && window.clearTimeout(peer.disconnectTimer);
            peer.disconnectTimer = null;

            if (state === 'connected') {
                peer.rebuilds = 0;
                this.applyBitrates();
            } else if (state === 'disconnected') {
                peer.disconnectTimer = window.setTimeout(() => this.rebuildPeer(id, 'disconnected'), DISCONNECT_GRACE_MS);
            } else if (state === 'failed') {
                this.rebuildPeer(id, 'failed');
            }
        });

        this.probeEncoder();
        this.preferHardwareCodec(pc);

        try {
            const offer = await pc.createOffer();
            // Sense el parche d'xCloud: el còdec i el límit de taxa de bits del joc no s'han d'aplicar al repetidor
            await (getNativeSetLocalDescription() as any).call(pc, offer);
            this.send({ type: 'signal', to: id, data: { type: 'offer', sid, sdp: pc.localDescription!.sdp } });
        } catch (e) {
            BxLogger.error(this.LOG_TAG, 'Oferta', e);
        }

        this.showPill(true);
    }

    /** Refà la connexió WebRTC d'un espectador (nova oferta) sense tocar el seu mando virtual. */
    private rebuildPeer(id: number, reason: string) {
        const peer = this.peers.get(id);
        const viewer = this.viewers.get(id);
        if (!this.active || !peer || !viewer) {
            return;
        }

        const now = performance.now();
        if (now - (this.lastRebuild.get(id) ?? -Infinity) < MIN_REBUILD_GAP_MS) {
            return;
        }

        if (peer.rebuilds >= MAX_PEER_REBUILDS) {
            BxLogger.warning(this.LOG_TAG, `Espectador ${id}: massa reconstruccions, es deixa estar`);
            return;
        }

        this.lastRebuild.set(id, now);
        BxLogger.info(this.LOG_TAG, `Espectador ${id}: es refà la connexió`, reason);

        this.closePeer(peer);
        this.peers.delete(id);
        this.createPeer(id, viewer.name, viewer.vsid, 0, peer.rebuilds + 1);
    }

    private onViewerLeft(id: number) {
        const peer = this.peers.get(id);
        peer && this.closePeer(peer);
        this.peers.delete(id);
        this.viewers.delete(id);
        this.padStateSent.delete(id);
        this.lastRebuild.delete(id);
        this.rumbleLast.delete(id);
        this.adapter.removeRemote(id);
        this.applyBitrates();
        this.showPill(true);
    }

    private onSignal(from: number, data: any) {
        if (!data) {
            return;
        }

        // L'espectador tria quin mando vol ser: «auto», jugador 1..4 o «none» (només mira)
        if (data.type === 'pad-config') {
            if (this.viewers.has(from)) {
                this.adapter.setRemoteChoice(from, data.slot);
                this.pushPadStates();
                this.showPill(true);
            }
            return;
        }

        // L'espectador demana una connexió nova (vídeo aturat, canvi de xarxa...)
        if (data.type === 'resync') {
            const viewer = this.viewers.get(from);
            if (viewer?.padOnly) {
                return; // sense vídeo no hi ha res a refer
            }

            if (this.peers.has(from)) {
                this.rebuildPeer(from, 'resync');
            } else if (viewer) {
                this.onViewerJoined(from, viewer.name, viewer.vsid);
            }
            return;
        }

        const peer = this.peers.get(from);
        if (!peer) {
            return;
        }

        // Cua per espectador: un candidat no pot passar al davant de la resposta
        peer.queue = peer.queue.then(() => this.processSignal(peer, data)).catch(() => {});
    }

    private async processSignal(peer: Peer, data: any) {
        // Senyal d'una connexió anterior (ja substituïda): s'ignora
        if (this.peers.get(peer.id) !== peer || (data.sid && data.sid !== peer.sid)) {
            return;
        }

        try {
            if (data.type === 'answer' && data.sdp) {
                if (peer.pc.signalingState !== 'have-local-offer') {
                    return;
                }

                await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
                peer.hasRemoteDescription = true;

                const pending = peer.pendingCandidates;
                peer.pendingCandidates = [];
                for (const c of pending) {
                    try {
                        await peer.pc.addIceCandidate(c);
                    } catch (e) {
                        BxLogger.warning(this.LOG_TAG, 'Candidat', e);
                    }
                }
            } else if (data.candidate !== undefined) {
                if (peer.hasRemoteDescription) {
                    await peer.pc.addIceCandidate(data);
                } else {
                    peer.pendingCandidates.push(data);
                }
            }
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'Senyal', e);
        }
    }

    /** A la xarxa local es permet més taxa de bits que el valor per defecte de WebRTC. */
    /** Alçada actual del vídeo de la partida (de les estadístiques de recepció d'xCloud). */
    private async refreshSourceHeight() {
        try {
            const stats = await this.source?.getStats();
            stats?.forEach((r: any) => {
                if (r.type === 'inbound-rtp' && r.kind === 'video' && r.frameHeight) {
                    this.sourceHeight = r.frameHeight;
                }
            });
        } catch (e) {}
    }

    /** Factor de reducció de resolució d'un espectador: el límit d'alçada configurat i, a sobre, l'adaptació automàtica. */
    /** Límit d'alçada per espectador; 0 = igual que la partida de l'amfitrió (mode per defecte, sense reduccions). */
    /** Fotogrames màxims: «auto» = 60 amb GPU i 30 amb CPU; l'usuari pot forçar-ne 60 o 30. */
    private fpsCap(): number {
        const pref = parseInt(String(getGlobalPref(GlobalPref.RELAY_FPS)), 10);
        return pref === 60 || pref === 30 ? pref : this.hwEncoder === true ? 60 : 30;
    }

    private maxHeight(): number {
        return parseInt(String(getGlobalPref(GlobalPref.RELAY_MAX_HEIGHT)), 10) || 0;
    }

    private scaleFor(peer: Peer): number {
        const maxHeight = this.maxHeight();

        // Sense límit («igual que l'amfitrió») la base és 1, però l'adaptació per CPU continua baixant graons si cal
        // Sense límit i amb codificador per programari (o encara desconegut): 720p. Recodificar 1080p60 amb la CPU no hi arriba.
        // Amb la GPU no hi ha límit.
        const SOFTWARE_CAP = 720;
        const limit = maxHeight || (this.hwEncoder !== true ? SOFTWARE_CAP : 0);
        const base = limit && this.sourceHeight ? Math.max(1, this.sourceHeight / limit) : 1;
        return Math.round(base * ADAPT_STEPS[peer.adaptStep]! * 100) / 100;
    }

    /** El pressupost de taxa de bits es reparteix entre els espectadors: amb dos, cadascun en rep la meitat. */
    private async applyBitrates() {
        await this.refreshSourceHeight();

        const perViewer = (getGlobalPref(GlobalPref.RELAY_BITRATE) as number) * 1_000_000;
        const count = Math.max(1, this.peers.size);
        const keepResolution = !this.maxHeight();
        const total = keepResolution ? RELAY_TOTAL_BITRATE_SAME_RES : RELAY_TOTAL_BITRATE;
        const each = Math.round(Math.min(perViewer, Math.max(RELAY_MIN_BITRATE, total / count)));
        this.peers.forEach(peer => this.limitBitrate(peer.pc, each, this.scaleFor(peer)));
    }

    private async limitBitrate(pc: RTCPeerConnection, maxBitrate: number, scale = 1) {
        for (const sender of pc.getSenders()) {
            if (sender.track?.kind !== 'video') {
                continue;
            }

            try {
                const params = sender.getParameters();
                if (!params.encodings || !params.encodings.length) {
                    params.encodings = [{}];
                }
                params.encodings[0]!.maxBitrate = maxBitrate;
                params.encodings[0]!.scaleResolutionDownBy = Math.max(1, scale);
                // Amb GPU: 60 fps i, si va just, baixa resolució abans que fotogrames. Amb CPU (a Electron només hi ha VP8 per
                // programari): 30 fps fixos i mai deixar que Chromium degradi sol la resolució (arribava a 320x180). Si encara
                // no n'hi ha prou, l'adaptació de més avall baixa la resolució per graons controlats.
                const hardware = this.hwEncoder === true;
                params.encodings[0]!.maxFramerate = this.fpsCap();
                (params.encodings[0] as any).priority = 'high';
                (params.encodings[0] as any).networkPriority = 'high';
                (params as any).degradationPreference = hardware ? 'maintain-framerate' : 'maintain-resolution';
                // Chromium no fa cas de degradationPreference: la preferència real surt del contentHint de la pista.
                // 'motion' = manté els fotogrames i degrada la resolució (amb CPU arribava a 320x180 a 60 fps);
                // 'detail' = manté la resolució i, si cal, baixa fotogrames.
                try {
                    (sender.track as any).contentHint = hardware ? 'motion' : 'detail';
                } catch (e) {}
                await sender.setParameters(params);
            } catch (e) {
                BxLogger.warning(this.LOG_TAG, 'No es pot fixar la taxa de bits', e);
            }
        }
    }

    /**
     * Adaptació automàtica: si el navegador diu que la codificació va limitada per la CPU del dispositiu que comparteix,
     * es baixa la resolució d'aquell espectador un graó; quan fa estona que va bé, es torna a pujar.
     */
    private adaptPeers() {
        this.peers.forEach(peer => this.adaptPeer(peer));
    }

    private async adaptPeer(peer: Peer) {
        if (peer.pc.connectionState !== 'connected' || typeof peer.pc.getStats !== 'function') {
            return;
        }

        let reason = 'none';
        try {
            const stats = await peer.pc.getStats();
            stats.forEach((r: any) => {
                if (r.type === 'outbound-rtp' && r.kind === 'video') {
                    reason = r.qualityLimitationReason || 'none';
                    this.learnEncoder(String(r.encoderImplementation || ''));
                    peer.stat = {
                        fps: Math.round(r.framesPerSecond || 0),
                        height: r.frameHeight || 0,
                        encoder: String(r.encoderImplementation || ''),
                        reason,
                    };
                }
            });
        } catch (e) {
            return;
        }

        if (this.peers.get(peer.id) !== peer) {
            return;
        }

        if (reason === 'cpu') {
            peer.goodTicks = 0;
            peer.badTicks++;
            if (peer.badTicks >= ADAPT_BAD_TICKS && peer.adaptStep < ADAPT_STEPS.length - 1) {
                peer.adaptStep++;
                peer.badTicks = 0;
                BxLogger.info(this.LOG_TAG, `Espectador ${peer.id}: CPU justa, es baixa la resolució (graó ${peer.adaptStep})`);
                this.applyBitrates();
            }
        } else if (reason === 'none') {
            peer.badTicks = 0;
            peer.goodTicks++;
            if (peer.goodTicks >= ADAPT_GOOD_TICKS && peer.adaptStep > 0) {
                peer.adaptStep--;
                peer.goodTicks = 0;
                BxLogger.info(this.LOG_TAG, `Espectador ${peer.id}: va bé, es puja la resolució (graó ${peer.adaptStep})`);
                this.applyBitrates();
            }
        } else {
            // "bandwidth": ja ho gestiona l'estimació de xarxa del navegador
            peer.badTicks = 0;
            peer.goodTicks = 0;
        }
    }

    /**
     * El mòbil amfitrió recodifica el vídeo per a cada espectador. H.264 té codificador per maquinari a gairebé
     * tots els Android; VP8/VP9 es codifiquen per programari i saturen la CPU (la imatge va a batzegades).
     */
    /**
     * Mira quin còdec pot codificar per maquinari (GPU). Chromium ho diu amb `powerEfficient` de mediaCapabilities.
     * Es fa una sola vegada; el resultat decideix l'ordre dels còdecs i si cal limitar la resolució.
     */
    private probeEncoder() {
        if (this.encoderProbe) {
            return;
        }

        this.encoderProbe = (async () => {
            const mc = (navigator as any).mediaCapabilities;
            const sendable = (RTCRtpSender.getCapabilities?.('video')?.codecs ?? []).map(c => c.mimeType.replace('video/', ''));
            const report: string[] = [];

            const candidates: Array<[string, string, boolean]> = [
                ['H264', 'video/H264;profile-level-id=42e01f;packetization-mode=1', true],
                ['VP9', 'video/VP9;profile-id=0', true],
                ['AV1', 'video/AV1', true],
                ['VP8', 'video/VP8', false],   // només s'informa: no té codificador per maquinari a l'escriptori
            ];

            for (const [name, contentType, canPrefer] of candidates) {
                if (!mc?.encodingInfo) {
                    break;
                }

                try {
                    const info = await mc.encodingInfo({ type: 'webrtc', video: { contentType, width: 1920, height: 1080, bitrate: 10_000_000, framerate: 60 } });
                    report.push(`${name}: ${info.supported ? (info.powerEfficient ? 'GPU' : 'CPU') : 'no'}`);
                    // Només serveix per ordenar els còdecs: que sigui GPU o CPU ho diu el nom real del codificador (learnEncoder)
                    if (canPrefer && info.supported && info.powerEfficient && !this.hwCodecMime) {
                        this.hwCodecMime = 'video/' + name;
                    }
                } catch (e) {
                    report.push(`${name}: ?`);
                }
            }

            this.encoderReport = `${report.join(' · ') || 'sense dades'} — el navegador pot enviar: ${Array.from(new Set(sendable)).join(', ') || '?'}`;
            console.log('%c[xCloud Català]%c Codificadors del relé:', 'color:#4caf50;font-weight:bold', '', this.encoderReport);
            this.applyBitrates();
            this.showPill(true);
        })().catch(() => {});
    }

    /** El nom real del codificador que fa servir Chromium (libvpx, OpenH264 = programari) val més que la sonda. */
    private learnEncoder(impl: string) {
        if (!impl) {
            return;
        }

        const software = /libvpx|openh264|libaom|svt|software|SimulcastEncoderAdapter\s*\(lib/i.test(impl);
        const now = !software;
        if (this.hwEncoder === now) {
            return;
        }

        this.hwEncoder = now;
        now || (this.hwCodecMime = null);
        console.log('%c[xCloud Català]%c Codificador real del relé:', 'color:#4caf50;font-weight:bold', '', impl, software ? '→ CPU (programari)' : '→ GPU');
        this.applyBitrates();
    }

    private preferHardwareCodec(pc: RTCPeerConnection) {
        try {
            const caps = RTCRtpSender.getCapabilities('video');
            if (!caps) {
                return;
            }

            // Primer el còdec que la GPU sap codificar (si se sap); si no, H.264 (és el que més PC/mòbils fan per maquinari)
            const first = (this.hwCodecMime ?? 'video/H264').toLowerCase();
            const isFirst = (c: RTCRtpCodec) => c.mimeType.toLowerCase() === first;
            const rank = (c: RTCRtpCodec) => (c.sdpFmtpLine?.includes('packetization-mode=1') ? 2 : 0) + (c.sdpFmtpLine?.includes('profile-level-id=42') ? 1 : 0);
            const preferred = caps.codecs.filter(isFirst).sort((a, b) => rank(b) - rank(a));
            if (!preferred.length) {
                return;
            }

            const others = caps.codecs.filter(c => !isFirst(c));
            for (const transceiver of pc.getTransceivers()) {
                if (transceiver.sender.track?.kind === 'video') {
                    transceiver.setCodecPreferences([...preferred, ...others]);
                }
            }
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'No es pot preferir el còdec per maquinari', e);
        }
    }

    private closePeer(peer: Peer) {
        peer.disconnectTimer && window.clearTimeout(peer.disconnectTimer);
        peer.disconnectTimer = null;
        try { peer.pc.close(); } catch (e) {}
    }

    // ---------------------------------------------------------------- Indicador (PIN, adreça i estat)

    private startDiagnostics() {
        this.diagTimer && window.clearInterval(this.diagTimer);
        // Mentre hi hagi espectadors, la píndola (si es veu) actualitza quants mandos envien dades. No es torna a
        // ensenyar si ja s'havia amagat: només surt en esdeveniments (inici, unió, canvis de mando) i al clic.
        this.diagTimer = window.setInterval(() => {
            this.adapter.tick();
            this.pushPadStates();
            this.peers.size && this.$pill && this.showPill(false, true);
        }, 2000);
    }

    /** «🎞 720p 60 fps · MediaFoundation»: el pitjor dels espectadors. Diu a l'instant si el codificador va just (limitat per CPU). */
    private encoderSummary(): string {
        let worst: Peer['stat'] | undefined;
        this.peers.forEach(peer => {
            if (peer.stat && peer.stat.height && (!worst || peer.stat.fps < worst.fps)) {
                worst = peer.stat;
            }
        });

        if (!worst) {
            return '';
        }

        const engine = this.hwEncoder === true ? ' · GPU' : this.hwEncoder === false ? ' · CPU' : '';
        const limited = worst.reason === 'cpu' ? ' ⚠ CPU' : worst.reason === 'bandwidth' ? ' ⚠ xarxa' : '';
        return ` · 🎞 ${worst.height}p ${worst.fps} fps${engine}${worst.encoder ? ' · ' + worst.encoder : ''}${limited}`;
    }

    private activeRemotePads(): number {
        const now = performance.now();
        let count = 0;
        this.adapter.remotes.forEach(r => now - r.lastSeen < 2000 && count++);
        return count;
    }

    /**
     * Retoc «Xbox» de la píndola: surt uns segons amb el PIN i l'estat i després es queda en una bombolla petita
     * (📡, discreta) per poder obrir el tauler amb el toc. En entrar a la partida o rebre un espectador torna a
     * sortir uns segons; en aturar el relé desapareix del tot.
     */
    private showPill(autoHide: boolean, refreshOnly = false) {
        if (!this.info) {
            return;
        }

        // refreshOnly: només actualitza el text si la píndola ja hi és (no la torna a ensenyar)
        if (!this.$pill) {
            if (refreshOnly) {
                return;
            }

            this.$pill = CE('div', { class: 'bx-relay-pill', title: 'Clic: codis QR, espectadors i guia (Ctrl+Alt+R)', style: 'pointer-events:auto;cursor:pointer' });
            this.$pill.addEventListener('click', () => this.togglePanel());
            this.$pill.addEventListener('mouseenter', () => this.showPill(true));
            this.$pill.addEventListener('focus', () => this.showPill(true));
            document.documentElement.appendChild(this.$pill);
        }

        const url = this.info.urls[0] ?? '';
        const viewers = this.viewers.size ? ` · ${t('relay-viewers', { count: this.viewers.size })} · ${t('relay-diag-input', { count: this.activeRemotePads() })}` : '';
        this.$pill.textContent = `${t('relay-ready', { pin: this.info.pin })}${url ? ' · ' + url : ''}${viewers}${this.encoderSummary()} · 📡 QR · v${SCRIPT_VERSION}`;
        this.$pill.classList.remove('bx-gone', 'bx-relay-mini');
        RelayPanel.refresh();

        if (refreshOnly) {
            return;
        }

        this.hidePillTimer && window.clearTimeout(this.hidePillTimer);
        this.hidePillTimer = autoHide ? window.setTimeout(() => this.minimizePill(), PILL_VISIBLE_MS) : null;
    }

    /** Passa la píndola a la bombolla petita; el tauler es continua obrint amb un toc o amb Ctrl+Alt+R. */
    private minimizePill() {
        this.hidePillTimer && window.clearTimeout(this.hidePillTimer);
        this.hidePillTimer = null;
        this.$pill?.classList.add('bx-relay-mini');
    }

    private hidePill() {
        this.hidePillTimer && window.clearTimeout(this.hidePillTimer);
        this.hidePillTimer = null;
        this.$pill?.remove();
        this.$pill = null;
    }
}
