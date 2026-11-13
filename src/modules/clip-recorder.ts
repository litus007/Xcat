import { BxEventBus } from "@utils/bx-event-bus";
import { BxLogger } from "@utils/bx-logger";
import { GlobalPref } from "@/enums/pref-keys";
import { getGlobalPref } from "@utils/pref-utils";
import { AppInterface } from "@utils/global";
import { Toast } from "@utils/toast";

type Rec = { mr: MediaRecorder; chunks: Blob[]; startedAt: number; mime: string };

/**
 * Repetició instantània: grava en segon pla la partida i, amb un botó, en desa els últims segons.
 *
 * Funcionament: dos gravadors desfasats mig cicle (un arrenca ara i l'altre 30 s després) i cadascun es reinicia
 * cada 60 s. Així sempre n'hi ha un amb entre 30 i 60 s d'imatge que comença en un fotograma clau (un fitxer vàlid).
 * En desar, es baixa el més llarg com a .webm. Tot passa al teu dispositiu: res es puja enlloc.
 * Cost: uns 5 Mb/s de recodificació i uns 70 MB de memòria mentre juguem. No disponible a l'app d'Android (WebView).
 */
export class ClipRecorder {
    private static instance: ClipRecorder;
    static getInstance = () => ClipRecorder.instance ?? (ClipRecorder.instance = new ClipRecorder());
    private readonly LOG_TAG = 'ClipRecorder';

    private static readonly CYCLE_MS = 60_000;
    private slots: Array<Rec | null> = [null, null];
    private timers: number[] = [];
    private stream: MediaStream | null = null;
    private active = false;

    private constructor() {}

    /** Es pot fer servir en aquest dispositiu? (navegador amb MediaRecorder i que no sigui l'app d'Android) */
    static isSupported(): boolean {
        return typeof MediaRecorder !== 'undefined' && !AppInterface;
    }

    isActive() {
        return this.active;
    }

    setup() {
        BxEventBus.Stream.on('state.playing', payload => this.start(payload.$video));
        BxEventBus.Stream.on('state.stopped', () => this.stop());

        window.addEventListener('keydown', e => {
            if (e.ctrlKey && e.altKey && e.code === 'KeyC') {
                e.preventDefault();
                this.saveClip();
            }
        });
    }

    private pickMime(): string {
        for (const m of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']) {
            if (MediaRecorder.isTypeSupported(m)) {
                return m;
            }
        }
        return '';
    }

    private makeRec(): Rec | null {
        if (!this.stream) {
            return null;
        }

        try {
            const mime = this.pickMime();
            const mr = new MediaRecorder(this.stream, { mimeType: mime || undefined, videoBitsPerSecond: 5_000_000 });
            const rec: Rec = { mr, chunks: [], startedAt: Date.now(), mime: mime || 'video/webm' };
            mr.ondataavailable = e => e.data && e.data.size && rec.chunks.push(e.data);
            mr.start(1000);
            return rec;
        } catch (e) {
            BxLogger.warning(this.LOG_TAG, 'No es pot gravar', e);
            return null;
        }
    }

    private cycle(slot: number) {
        const old = this.slots[slot];
        this.slots[slot] = this.makeRec();
        try { old?.mr.state !== 'inactive' && old?.mr.stop(); } catch (e) {}
        if (old) {
            old.chunks = []; // allibera memòria
        }
    }

    start($video?: HTMLVideoElement) {
        this.stop();
        if (!getGlobalPref(GlobalPref.CLIP_RECORDER_ENABLED) || !ClipRecorder.isSupported()) {
            return;
        }

        const video = $video as any;
        const capture = video?.captureStream ?? video?.mozCaptureStream;
        if (!video || !capture) {
            return;
        }

        try {
            this.stream = capture.call(video) as MediaStream;
        } catch (e) {
            return;
        }

        this.active = true;
        this.cycle(0);
        this.timers.push(window.setTimeout(() => this.cycle(1), ClipRecorder.CYCLE_MS / 2));
        this.timers.push(window.setInterval(() => this.cycle(0), ClipRecorder.CYCLE_MS));
        this.timers.push(window.setTimeout(() => {
            this.timers.push(window.setInterval(() => this.cycle(1), ClipRecorder.CYCLE_MS));
        }, ClipRecorder.CYCLE_MS / 2));
        BxLogger.info(this.LOG_TAG, 'Gravant el buffer de repetició');
    }

    stop() {
        this.timers.forEach(id => { window.clearTimeout(id); window.clearInterval(id); });
        this.timers = [];
        for (const rec of this.slots) {
            try { rec && rec.mr.state !== 'inactive' && rec.mr.stop(); } catch (e) {}
            rec && (rec.chunks = []);
        }
        this.slots = [null, null];
        this.stream = null;
        this.active = false;
    }

    private longest(): Rec | null {
        const recs = this.slots.filter((r): r is Rec => !!r);
        return recs.sort((a, b) => a.startedAt - b.startedAt)[0] ?? null;
    }

    /** Segons de partida que hi ha ara mateix al buffer (entre 30 i 60 en règim). */
    availableSeconds(): number {
        const rec = this.longest();
        return rec ? Math.min(60, Math.round((Date.now() - rec.startedAt) / 1000)) : 0;
    }

    async saveClip() {
        const rec = this.longest();
        if (!this.active || !rec) {
            Toast.show('Repetició instantània desactivada o sense imatge encara', '🎬', { instant: true });
            return;
        }

        // Es demana l'últim tros pendent abans de muntar el fitxer
        await new Promise<void>(resolve => {
            const done = () => resolve();
            rec.mr.addEventListener('dataavailable', done, { once: true });
            try { rec.mr.requestData(); } catch (e) { resolve(); }
            window.setTimeout(resolve, 600);
        });

        const blob = new Blob(rec.chunks, { type: rec.mime });
        const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
        const $a = document.createElement('a');
        $a.href = URL.createObjectURL(blob);
        $a.download = `xcloud-clip-${stamp}.webm`;
        document.body.appendChild($a);
        $a.click();
        window.setTimeout(() => { URL.revokeObjectURL($a.href); $a.remove(); }, 4000);

        Toast.show(`Clip desat (~${this.availableSeconds()} s)`, '🎬', { instant: true });
    }
}
