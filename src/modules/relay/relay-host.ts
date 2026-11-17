import { GlobalPref } from "@/enums/pref-keys";
import { BxEventBus } from "@utils/bx-event-bus";
import { BxLogger } from "@utils/bx-logger";
import { AppInterface, STATES } from "@utils/global";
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
const PILL_VISIBLE_MS = 20000;
const DISCONNECT_GRACE_MS = 6000;   // temps que s'espera abans de refer la connexió d'un espectador "disconnected"
const MIN_REBUILD_GAP_MS = 2000;    // separació mínima entre dues reconstruccions del mateix espectador
const MAX_PEER_REBUILDS = 6;        // reconstruccions seguides sense arribar a connectar abans de rendir-se
const JOIN_RETRY_MS = 1000;         // reintents mentre encara no hi ha vídeo per reenviar
const JOIN_RETRIES = 15;
const RELAY_TOTAL_BITRATE = 12_000_000; // pressupost total cap als espectadors: la Wi-Fi de l'amfitrió també rep el vídeo d'xCloud
const RELAY_TOTAL_BITRATE_SAME_RES = 16_000_000; // amb «igual que l'amfitrió» (p. ex. 1080p) cal més taxa de bits perquè no es vegi pixelat
const RELAY_MIN_BITRATE = 3_000_000;
const RUMBLE_MIN_GAP_MS = 30;           // màxim ~33 ordres de vibració per segon cap a cada espectador
const ADAPT_INTERVAL_MS = 1500;        // cada quant es mira si el dispositiu que comparteix (o la xarxa) va just
const ADAPT_STEPS = [1, 1.5, 2];        // multiplicadors extra de reducció de resolució (0 = cap)
const ADAPT_BAD_TICKS = 2;              // mostrejos seguits «va just» (CPU, xarxa o pocs fotogrames) abans de baixar un graó
const ADAPT_GOOD_TICKS = 20;            // mostrejos seguits bons abans de tornar a pujar un graó (evita pujar i baixar sense parar)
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
    private sourceHeight = 0;                          // alçada del vídeo de la partida (per calcular la reducció)
    private sourceFps = 0;                             // fotogrames per segon de la partida (per detectar que un espectador en perd)
    private adaptTimer: number | null = null;
    private rumbleLast = new Map<number, { t: number; key: string }>();
    private info: { pin: string; urls: string[]; name?: string } | null = null;
    private audio: { ctx: AudioContext; sink: HTMLAudioElement; track: MediaStreamTrack } | null = null;

    private $pill: HTMLElement | null = null;
    private hidePillTimer: number | null = null;
    private promptQueue: JoinRequest[] = [];
    private $prompt: HTMLElement | null = null;
    private readonly adapter = GamepadAdapter.getInstance();

    setup() {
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
            viewers: [...this.viewers.entries()].map(([id, v]) => ({ id, name: v.name, padOnly: v.padOnly })),
            onKick: id => this.send({ type: 'kick', id }),
            clip: ClipRecorder.isSupported() ? {
                enabled: ClipRecorder.getInstance().isActive(),
                save: () => ClipRecorder.getInstance().saveClip(),
                seconds: () => ClipRecorder.getInstance().availableSeconds(),
            } : undefined,
        };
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
            if (!this.warnedUnavailable) {
                this.warnedUnavailable = true;
                Toast.show(t('relay-unavailable'), '📡', { instant: true });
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
            (video as any).contentHint = 'motion';
        } catch (e) {}
        pc.addTrack(video, stream);

        const audio = this.getAudioTrack();
        audio && pc.addTrack(audio, stream);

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

    /**
     * Fixa la taxa de bits inicial i mínima del codificador (paràmetres x-google-* de la descripció remota). Sense això
     * el navegador comença a ~300 kbps i triga a pujar, i qualsevol petita pèrdua a la Wi-Fi el fa tornar a baix.
     */
    private tuneVideoSdp(sdp: string): string {
        const startKbps = Math.min(Math.round((getGlobalPref(GlobalPref.RELAY_BITRATE) as number) * 1000), 8000);
        const extra = `x-google-min-bitrate=${Math.min(2000, startKbps)};x-google-start-bitrate=${startKbps}`;
        const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
        const lines = sdp.split(/\r?\n/);

        // Payload types dels còdecs de vídeo i quins ja tenen línia fmtp
        const pts = new Set<string>();
        const hasFmtp = new Set<string>();
        let section = '';
        for (const line of lines) {
            if (line.startsWith('m=')) {
                section = line.startsWith('m=video') ? 'video' : 'other';
            }
            if (section !== 'video') {
                continue;
            }

            const codec = line.match(/^a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\//i);
            codec && pts.add(codec[1]!);
        }

        if (!pts.size) {
            return sdp;
        }

        section = '';
        for (const line of lines) {
            if (line.startsWith('m=')) {
                section = line.startsWith('m=video') ? 'video' : 'other';
            }
            const fmtp = section === 'video' && line.match(/^a=fmtp:(\d+) /);
            fmtp && pts.has(fmtp[1]!) && hasFmtp.add(fmtp[1]!);
        }

        const out: string[] = [];
        section = '';
        for (const line of lines) {
            if (line.startsWith('m=')) {
                section = line.startsWith('m=video') ? 'video' : 'other';
            }

            if (section !== 'video') {
                out.push(line);
                continue;
            }

            const fmtp = line.match(/^a=fmtp:(\d+) /);
            if (fmtp && pts.has(fmtp[1]!) && !line.includes('x-google-')) {
                out.push(`${line};${extra}`);
                continue;
            }

            out.push(line);
            const rtpmap = line.match(/^a=rtpmap:(\d+) /);
            if (rtpmap && pts.has(rtpmap[1]!) && !hasFmtp.has(rtpmap[1]!)) {
                out.push(`a=fmtp:${rtpmap[1]} ${extra}`);
            }
        }

        return out.join(eol);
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

                try {
                    await peer.pc.setRemoteDescription({ type: 'answer', sdp: this.tuneVideoSdp(data.sdp) });
                } catch (e) {
                    // Si el navegador no accepta els paràmetres afegits, es fa servir la resposta original
                    BxLogger.warning(this.LOG_TAG, 'SDP ajustat rebutjat, es fa servir l\'original', e);
                    await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
                }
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
                    this.sourceFps = r.framesPerSecond || this.sourceFps;
                }
            });
        } catch (e) {}
    }

    /** Factor de reducció de resolució d'un espectador: el límit d'alçada configurat i, a sobre, l'adaptació automàtica. */
    /** Límit d'alçada per espectador; 0 = igual que la partida de l'amfitrió (mode per defecte, sense reduccions). */
    private maxHeight(): number {
        return parseInt(String(getGlobalPref(GlobalPref.RELAY_MAX_HEIGHT)), 10) || 0;
    }

    private scaleFor(peer: Peer): number {
        // Sense límit d'alçada els espectadors comencen amb la resolució de l'amfitrió; l'adaptació automàtica
        // (graons d'ADAPT_STEPS) la baixa només si el dispositiu o la xarxa van justos
        const maxHeight = this.maxHeight();
        const base = maxHeight && this.sourceHeight ? Math.max(1, this.sourceHeight / maxHeight) : 1;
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
                const encoding = params.encodings[0] as any;
                encoding.maxBitrate = maxBitrate;
                encoding.scaleResolutionDownBy = Math.max(1, scale);
                encoding.priority = 'high';
                encoding.networkPriority = 'high';
                // La fluïdesa va primer: si el dispositiu o la xarxa van justos, baixa la resolució i no els fotogrames
                // (amb «maintain-resolution» els FPS s'ensorraven fins a ~20)
                (params as any).degradationPreference = 'maintain-framerate';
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
        void this.refreshSourceHeight(); // manté al dia els fotogrames de la partida
        this.peers.forEach(peer => this.adaptPeer(peer));
    }

    private async adaptPeer(peer: Peer) {
        if (peer.pc.connectionState !== 'connected' || typeof peer.pc.getStats !== 'function') {
            return;
        }

        let reason = 'none';
        let outFps = 0;
        try {
            const stats = await peer.pc.getStats();
            stats.forEach((r: any) => {
                if (r.type === 'outbound-rtp' && r.kind === 'video') {
                    reason = r.qualityLimitationReason || 'none';
                    outFps = r.framesPerSecond || 0;
                }
            });
        } catch (e) {
            return;
        }

        if (this.peers.get(peer.id) !== peer) {
            return;
        }

        // Va just si el navegador ho diu (CPU o xarxa) o si codifica molt per sota dels fotogrames de la partida
        const lowFps = this.sourceFps >= 50 && outFps > 0 && outFps < this.sourceFps * 0.8;
        const struggling = reason === 'cpu' || reason === 'bandwidth' || lowFps;

        if (struggling) {
            peer.goodTicks = 0;
            peer.badTicks++;
            if (peer.badTicks >= ADAPT_BAD_TICKS && peer.adaptStep < ADAPT_STEPS.length - 1) {
                peer.adaptStep++;
                peer.badTicks = 0;
                const why = reason !== 'none' ? reason : `${Math.round(outFps)} fps`;
                console.log('%c[xCloud Català]%c Relé', 'color:#4caf50;font-weight:bold', '', `espectador ${peer.id}: va just (${why}), es baixa la resolució (graó ${peer.adaptStep})`);
                this.applyBitrates();
            }
        } else {
            peer.badTicks = 0;
            peer.goodTicks++;
            if (peer.goodTicks >= ADAPT_GOOD_TICKS && peer.adaptStep > 0) {
                peer.adaptStep--;
                peer.goodTicks = 0;
                console.log('%c[xCloud Català]%c Relé', 'color:#4caf50;font-weight:bold', '', `espectador ${peer.id}: va bé, es puja la resolució (graó ${peer.adaptStep})`);
                this.applyBitrates();
            }
        }
    }

    /**
     * El mòbil amfitrió recodifica el vídeo per a cada espectador. H.264 té codificador per maquinari a gairebé
     * tots els Android; VP8/VP9 es codifiquen per programari i saturen la CPU (la imatge va a batzegades).
     */
    private preferHardwareCodec(pc: RTCPeerConnection) {
        try {
            const caps = RTCRtpSender.getCapabilities('video');
            if (!caps) {
                return;
            }

            const isH264 = (c: RTCRtpCodec) => c.mimeType.toLowerCase() === 'video/h264';
            const rank = (c: RTCRtpCodec) => (c.sdpFmtpLine?.includes('packetization-mode=1') ? 2 : 0) + (c.sdpFmtpLine?.includes('profile-level-id=42') ? 1 : 0);
            const h264 = caps.codecs.filter(isH264).sort((a, b) => rank(b) - rank(a));
            if (!h264.length) {
                return;
            }

            const others = caps.codecs.filter(c => !isH264(c));
            for (const transceiver of pc.getTransceivers()) {
                if (transceiver.sender.track?.kind === 'video') {
                    transceiver.setCodecPreferences([...h264, ...others]);
                }
            }
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'No es pot preferir H.264', e);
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
        // Mentre hi hagi espectadors, la píndola mostra quants mandos envien dades (útil per diagnosticar)
        this.diagTimer = window.setInterval(() => this.peers.size && this.$pill && this.showPill(false, true), 2000);
    }

    private activeRemotePads(): number {
        const now = performance.now();
        let count = 0;
        this.adapter.remotes.forEach(r => now - r.lastSeen < 2000 && count++);
        return count;
    }

    private showPill(autoHide: boolean, keepTimer = false) {
        if (!this.info) {
            return;
        }

        if (!this.$pill) {
            this.$pill = CE('div', { class: 'bx-relay-pill', title: 'Clic: codis QR, espectadors i guia (Ctrl+Alt+R)', style: 'pointer-events:auto;cursor:pointer' });
            this.$pill.addEventListener('click', () => this.togglePanel());
            document.documentElement.appendChild(this.$pill);
        }

        const url = this.info.urls[0] ?? '';
        const viewers = this.viewers.size ? ` · ${t('relay-viewers', { count: this.viewers.size })} · ${t('relay-diag-input', { count: this.activeRemotePads() })}` : '';
        this.$pill.textContent = `${t('relay-ready', { pin: this.info.pin })}${url ? ' · ' + url : ''}${viewers} · 📡 QR`;
        this.$pill.classList.remove('bx-gone');
        RelayPanel.refresh();

        if (keepTimer) {
            return;
        }

        this.hidePillTimer && window.clearTimeout(this.hidePillTimer);
        this.hidePillTimer = autoHide ? window.setTimeout(() => this.hidePill(), PILL_VISIBLE_MS) : null;
    }

    private hidePill() {
        this.hidePillTimer && window.clearTimeout(this.hidePillTimer);
        this.hidePillTimer = null;
        this.$pill?.remove();
        this.$pill = null;
    }
}
