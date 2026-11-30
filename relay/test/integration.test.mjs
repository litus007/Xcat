// Prova d'integració: el RelayHost real (TypeScript transpilat) parla amb el relé real,
// amb WebRTC simulat. Verifica el cicle sencer: unió -> oferta -> resposta -> entrada -> sortida.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createRelay } from '../relay.mjs';
import { connect, openSockets } from './helpers.mjs';

const require = createRequire(import.meta.url);
const ts = require('/home/claude/.npm-global/lib/node_modules/typescript');
afterEach(() => { for (const s of openSockets) s.destroy(); openSockets.clear(); });

const SRC = new URL('../../src/modules/', import.meta.url);
const transpile = file => ts.transpileModule(fs.readFileSync(new URL(file, SRC), 'utf8'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(10); } throw new Error('until: timeout'); };

function buildEnv(relayPort, prefsOverride = {}) {
    const prefs = { 'relay.enabled': true, 'relay.port': relayPort, 'relay.viewerMode': 'shared', 'relay.bitrate': 10, 'relay.maxHeight': '0',
        'gamepadAdapter.enabled': false, 'gamepadAdapter.swapFace': false, 'gamepadAdapter.deadzone': 8, ...prefsOverride };
    const events = [];            // gamepadconnected / disconnected
    const handlers = {};
    const rumbleHandler = { fn: null };
    const toasts = [];
    const pcs = [];

    class MockPC {
        constructor() { this.listeners = {}; this.tracks = []; this.calls = []; this.connectionState = 'new'; this.signalingState = 'stable'; pcs.push(this); }
        addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }
        addTrack(t) { this.tracks.push(t); return {}; }
        async createOffer() { return { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 1 3b7d0a1c-1111-4222-8333-444455556666.local 5000 typ host\r\n' }; }
        async setLocalDescription(d) { this.localDescription = d; this.signalingState = 'have-local-offer'; }
        async setRemoteDescription(d) { this.calls.push(['remote', d]); this.signalingState = 'stable'; }
        async addIceCandidate(c) { this.calls.push(['ice', c]); }
        getSenders() { return [{ track: { kind: 'video' }, getParameters: () => ({}), setParameters: async p => { this.params = p; } }]; }
        async getStats() { const m = new Map(); m.set('o', { type: 'outbound-rtp', kind: 'video', qualityLimitationReason: this.limit || 'none', ...(this.encoder ? { encoderImplementation: this.encoder } : {}) }); return m; }
        createDataChannel(label, opts) { const dc = { label, opts, listeners: {}, binaryType: null, addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }, emit(n, e) { (this.listeners[n] || []).forEach(f => f(e)); } }; (this.dcs ||= []).push(dc); return dc; }
        close() { this.closed = true; }
        fire(n) { (this.listeners[n] || []).forEach(f => f({})); }
    }
    class MockStream { constructor(tracks = []) { this.tracks = tracks; } getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); } }
    const coopCalls = [];
    const audioInfo = { sinkMuted: null, ctxCreated: 0 };
    class MockAudio { constructor() { audioInfo.sinkMuted = null; } set muted(v) { audioInfo.sinkMuted = v; } play() { return Promise.resolve(); } }
    class MockAudioContext {
        constructor() { audioInfo.ctxCreated++; }
        createMediaStreamSource() { return { connect() {} }; }
        createMediaStreamDestination() { return { stream: new MockStream([{ kind: 'audio', id: 'processed' }]) }; }
        resume() { return Promise.resolve(); }
        close() { audioInfo.closed = true; }
    }

    const source = { getReceivers: () => [{ track: { kind: 'video', readyState: 'live', id: 'v-orig' } }, { track: { kind: 'audio', readyState: 'live', id: 'a-orig' } }] };
    const pillEl = { addEventListener() {}, classList: { remove() {}, add() {} }, remove() { pillEl.removed = true; }, textContent: '' };

    const winListeners = {};
    const win = { addEventListener(n, f) { (winListeners[n] ||= []).push(f); }, setTimeout, clearTimeout, setInterval, clearInterval, performance, BX_EXPOSED: { toggleLocalCoOp: v => { coopCalls.push(v); win.BX_EXPOSED.localCoOpActive = !!v; (winListeners['bx-coop-toggled'] || []).forEach(f => f({ detail: !!v })); } }, navigator: { getGamepads: () => [null, null, null, null] }, localStorage: (() => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; })() };
    class XboxOriginWebSocket extends WebSocket {
        constructor(url) { super(url, { headers: { Origin: 'https://www.xbox.com' } }); }
    }
    Object.assign(globalThis, { window: win, document: { documentElement: { appendChild() {} }, createElement() { return {}; } }, RTCPeerConnection: MockPC, MediaStream: MockStream, Audio: MockAudio, AudioContext: MockAudioContext });
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true, writable: true });
    win.WebSocket = XboxOriginWebSocket;
    globalThis.WebSocket = XboxOriginWebSocket;

    const stubs = {
        '@/enums/pref-keys': { GlobalPref: new Proxy({}, { get: (_, k) => ({
            RELAY_ENABLED: 'relay.enabled', RELAY_PORT: 'relay.port', RELAY_VIEWER_MODE: 'relay.viewerMode', RELAY_P1_CONTROL: 'relay.p1Control', RELAY_BITRATE: 'relay.bitrate', RELAY_MAX_HEIGHT: 'relay.maxHeight',
            GAMEPAD_ADAPTER_ENABLED: 'gamepadAdapter.enabled', GAMEPAD_ADAPTER_SWAP_FACE: 'gamepadAdapter.swapFace', GAMEPAD_ADAPTER_DEADZONE: 'gamepadAdapter.deadzone' }[k]) }),
            StorageKey: { GAMEPAD_PROFILES: 'p' }, StreamPref: { LOCAL_CO_OP_ENABLED: 'localCoOp.enabled' } },
        '@utils/bx-event-bus': { BxEventBus: { Stream: { on: (e, f) => { handlers[e] = f; } } } },
        '@utils/bx-logger': { BxLogger: { info() {}, warning() {}, error(...a) { console.error('[ERR]', ...a); } } },
        '@utils/global': { AppInterface: null, STATES: { currentStream: { peerConnection: source } } },
        '@utils/html': { CE: () => pillEl },
        '@utils/pref-utils': { getGlobalPref: k => prefs[k], getStreamPref: () => false },
        '@utils/toast': { Toast: { show: (...a) => toasts.push(a) } },
        '@utils/translation': { t: (k, v) => k + (v ? ':' + JSON.stringify(v) : '') },
        '@utils/monkey-patches': { getNativeRTCPeerConnection: () => MockPC, getNativeAudioContext: () => MockAudioContext, getNativeSetLocalDescription: () => MockPC.prototype.setLocalDescription, getNativeCreateDataChannel: () => MockPC.prototype.createDataChannel },
        '@modules/relay/relay-panel': { RelayPanel: { toggle() {}, refresh() {}, open() {}, close() {}, isOpen: () => false } },
        '@modules/clip-recorder': { ClipRecorder: { isSupported: () => false, getInstance: () => ({ isActive: () => false }) } },
        '@modules/relay/rumble-tap': { RumbleTap: { setup(f) { rumbleHandler.fn = f; } } },
        '@utils/bx-event': { BxEvent: { dispatch: (_t, name, data) => events.push([name, data.gamepad.id, data.gamepad.index]) } },
    };

    const load = (file, name) => { const m = { exports: {} }; new Function('require', 'module', 'exports', transpile(file))(n => n === '@modules/gamepad-adapter' ? adapterMod : stubs[n], m, m.exports); return m.exports; };
    const adapterMod = load('gamepad-adapter.ts');
    const { RelayHost } = load('relay/relay-host.ts');
    const adapter = adapterMod.GamepadAdapter.getInstance();
    adapter.install();
    return { RelayHost, adapter, handlers, events, toasts, pcs, prefs, pillEl, coopCalls, audioInfo, rumbleHandler , winListeners };
}

const frame = (buttons = {}, axes = [0, 0, 0, 0]) => {
    const f = Buffer.alloc(26); f[0] = 1;
    for (const [i, v] of Object.entries(buttons)) f[1 + +i] = v;
    axes.forEach((a, i) => f.writeInt16BE(Math.round(a * 32767), 18 + i * 2));
    return f;
};

test('cicle complet: host + espectador, mode compartit', async () => {
    const relay = createRelay({ pin: '424242', urlsProvider: p => [`http://192.168.1.10:${p}`] });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();                       // comença la partida
    await until(() => relay.hostConnected);
    await until(() => env.pillEl.textContent.includes('424242'));   // el relé envia «hello» amb el PIN
    assert.ok(env.pillEl.textContent.includes('http://192.168.1.10:'), env.pillEl.textContent);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '424242', name: 'Tauleta' });
    assert.equal((await v.json('joined')).id, 1);

    // El host crea la connexió WebRTC amb vídeo+àudio i envia l'oferta (amb el candidat mDNS reescrit)
    const offer = await v.json('signal');
    assert.equal(offer.data.type, 'offer');
    assert.ok(/ 127\.0\.0\.1 5000 /.test(offer.data.sdp), offer.data.sdp);
    const pc = env.pcs[0];
    assert.equal(pc.tracks.length, 2);

    // L'espectador respon i envia un candidat
    v.sendJson({ type: 'signal', data: { type: 'answer', sdp: 'v=0\r\n' } });
    await until(() => pc.calls.some(c => c[0] === 'remote'));
    v.sendJson({ type: 'signal', data: { candidate: 'candidate:9 1 udp 1 10.0.0.9 6000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    await until(() => pc.calls.some(c => c[0] === 'ice'));

    // Quan connecta, es fixa la taxa de bits
    pc.connectionState = 'connected'; pc.fire('connectionstatechange');
    await until(() => pc.params);
    assert.equal(pc.params.encodings[0].maxBitrate, 10_000_000);

    // Entrada del mando de l'espectador: A premut + palanca esquerra a la dreta
    v.sendBinary(frame({ 0: 255 }, [1, 0, 0, 0]));
    await until(() => env.adapter.remotes.size === 1);
    const pads = navigator.getGamepads();
    assert.equal(pads[0].connected, true);
    assert.equal(pads[0].buttons[0].pressed, true);
    assert.ok(pads[0].axes[0] > 0.99);
    assert.equal(pads[0].mapping, 'standard');

    // L'espectador marxa: tot queda en repòs i la ranura s'allibera
    v.socket.destroy();
    await until(() => env.adapter.remotes.size === 0);
    assert.equal(navigator.getGamepads()[0], null);
    assert.equal(pc.closed, true);

    env.handlers['state.stopped']();
    await relay.close();
});

test('mode un jugador per espectador: ranures i esdeveniments de connexió', async () => {
    const relay = createRelay({ pin: '111111' });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port, { 'relay.viewerMode': 'players' });
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const origin = `http://127.0.0.1:${port}`;
    const mk = async name => { const c = await connect(port, { role: 'viewer', origin }); c.sendJson({ type: 'join', pin: '111111', name }); await c.json('joined'); return c; };
    const a = await mk('A'), b = await mk('B');
    a.sendBinary(frame({ 1: 255 }));      // B premut
    b.sendBinary(frame({ 2: 255 }));      // X premut
    await until(() => env.adapter.remotes.size === 2);

    const pads = navigator.getGamepads();
    // La ranura 0 és de l'amfitrió (un PC sense mando hi té un mando buit perquè la consola tingui jugador 1): els espectadors són els jugadors 2 i 3
    assert.ok(pads[0] && !pads[0].id.includes('Remote') && pads[0].connected, 'jugador 1: mando buit de l\'amfitrió');
    assert.equal(pads[1].id.endsWith('Remote 1'), true);
    assert.equal(pads[2].id.endsWith('Remote 2'), true);
    assert.equal(pads[1].buttons[1].pressed, true);
    assert.equal(pads[2].buttons[2].pressed, true);
    assert.deepEqual(env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).map(e => [e[1].slice(-8), e[2]]), [['Remote 1', 1], ['Remote 2', 2]]);

    a.socket.destroy();
    await until(() => env.adapter.remotes.size === 1);
    assert.ok(env.events.some(e => e[0] === 'gamepaddisconnected' && e[1].endsWith('Remote 1')));

    env.handlers['state.stopped']();
    await relay.close();
});

test('si el relé no existeix, avisa un sol cop i reintenta', async () => {
    const env = buildEnv(1);   // port 1: ningú escolta
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await sleep(300);
    assert.equal(env.toasts.filter(t => String(t[0]).includes('relay-unavailable')).length, 1);
    env.handlers['state.stopped']();
});

test('quan no hi ha espectadors no es toca la llista de mandos', async () => {
    const env = buildEnv(1, { 'relay.enabled': false });
    assert.deepEqual(navigator.getGamepads(), [null, null, null, null]);
    env.handlers['state.playing']?.();
});

// ---------------------------------------------------------------- Casos reals que han fallat

test('àudio: s\'envia la pista processada per WebAudio (no la remota directa) i el vídeo és el de la consola', async () => {
    const relay = createRelay({ pin: '222222', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '222222' });
    await v.json('joined');
    const offer = await v.json('signal');
    assert.ok(offer.data.sid, 'l\'oferta porta un identificador de sessió');

    const pc = env.pcs[0];
    assert.deepEqual(pc.tracks.map(t => t.id), ['v-orig', 'processed']);
    assert.equal(env.audioInfo.sinkMuted, true, 'el <audio> auxiliar està mut');

    env.handlers['state.stopped']();
    assert.equal(env.audioInfo.closed, true, 'en aturar, es tanca l\'AudioContext');
    await relay.close();
});

test('mando virtual/remot: l\'esdeveniment "gamepadconnected" surt de seguida, sense esperar cap sondeig', async () => {
    const relay = createRelay({ pin: '333333', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port, { 'relay.viewerMode': 'shared' });
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '333333' });
    await v.json('joined');
    v.sendBinary(frame({ 0: 255 }));

    // Important: NO es crida navigator.getGamepads(); xCloud no sondeja fins que veu un mando connectat
    await until(() => env.events.some(e => e[0] === 'gamepadconnected'));
    assert.ok(env.events[0][1].includes('xCloud Català Pad'));

    // Quan l'espectador marxa, el mando es desconnecta
    v.socket.destroy();
    await until(() => env.events.some(e => e[0] === 'gamepaddisconnected'));
    env.handlers['state.stopped']();
    await relay.close();
});

test('mode jugadors: s\'habilita el cooperatiu local abans de connectar i es restaura en marxar', async () => {
    const relay = createRelay({ pin: '444444', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port, { 'relay.viewerMode': 'players' });
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '444444' });
    await v.json('joined');
    v.sendBinary(frame({ 0: 255 }));
    await until(() => env.events.some(e => e[0] === 'gamepadconnected'));

    assert.deepEqual(env.coopCalls, [true], 'primer s\'activa el cooperatiu');
    const firstRemote = env.events.find(e => e[0] === 'gamepadconnected' && e[1].includes('Remote'));
    assert.equal(firstRemote[2], 1, 'primer espectador = jugador 2 (ranura 1): la 0 és de l\'amfitrió');
    assert.equal(env.events[0][2], 0, 'el jugador 1 de l\'amfitrió s\'anuncia ABANS del de l\'espectador (si no, la consola el prendria per jugador 1)');

    v.socket.destroy();
    await until(() => env.adapter.remotes.size === 0);
    assert.deepEqual(env.coopCalls, [true, false], 'en marxar el darrer, es torna al valor de l\'usuari');
    env.handlers['state.stopped']();
    await relay.close();
});

test('aprovació des de la pantalla de l\'amfitrió; "Permet sempre" recorda el dispositiu', async () => {
    const relay = createRelay({ discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    const asked = [];
    host.askApproval = async req => { asked.push(req); return 'always'; };
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const origin = `http://127.0.0.1:${port}`;
    const a = await connect(port, { role: 'viewer', origin });
    a.sendJson({ type: 'join', name: 'Tauleta', deviceId: 'dev-A' });
    assert.equal((await a.json('joined')).id, 1);
    assert.deepEqual([asked.length, asked[0].name, asked[0].deviceId], [1, 'Tauleta', 'dev-A']);

    // Segona vegada amb el mateix dispositiu: entra sense preguntar
    a.socket.destroy();
    await until(() => relay.viewerCount === 0);
    const b = await connect(port, { role: 'viewer', origin });
    b.sendJson({ type: 'join', name: 'Tauleta', deviceId: 'dev-A' });
    assert.equal((await b.json('joined')).id, 1);
    assert.equal(asked.length, 1, 'no s\'ha tornat a preguntar');

    // Dispositiu desconegut: sí que pregunta
    const c = await connect(port, { role: 'viewer', origin });
    c.sendJson({ type: 'join', name: 'Mòbil', deviceId: 'dev-B' });
    await c.json('joined');
    assert.equal(asked.length, 2);

    env.handlers['state.stopped']();
    await relay.close();
});

test('si cau la senyalització, la connexió WebRTC sana es conserva (no es perd la imatge)', async () => {
    const relay = createRelay({ pin: '555555', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '555555' });
    await v.json('joined');
    await v.json('signal');
    assert.equal(env.pcs.length, 1);
    env.pcs[0].connectionState = 'connected';           // el vídeo ja arriba a l'espectador

    // Cau només la connexió amb el relé (el WebRTC és directe)
    host.ws.close();
    await v.json('host-offline');
    await until(() => relay.hostConnected, 7000);       // reconnecta sol als 4 s
    await v.json('host-online');
    await sleep(100);

    assert.equal(env.pcs.length, 1, 'no s\'ha creat una connexió nova');
    assert.equal(env.pcs[0].closed, undefined, 'la connexió antiga segueix oberta');
    env.handlers['state.stopped']();
    await relay.close();
});

test('mando digital en pantalla: també es connecta de seguida, i no si ja hi ha un mando físic', async () => {
    const env = buildEnv(1, { 'relay.enabled': false });
    env.adapter.setVirtualActive(true);
    assert.deepEqual(env.events.map(e => e[0]), ['gamepadconnected']);
    env.adapter.setVirtualActive(false);
    assert.deepEqual(env.events.map(e => e[0]), ['gamepadconnected', 'gamepaddisconnected']);

    // Amb un mando físic estàndard ja connectat, es fusiona (no es crea un mando nou)
    const physical = { id: 'Xbox (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 1, axes: [0, 0, 0, 0], buttons: new Array(17).fill(null).map(() => ({ pressed: false, value: 0 })) };
    navigator.getGamepads = () => [physical, null, null, null];
    env.adapter.nativeGetGamepads = () => [physical, null, null, null];
    env.events.length = 0;
    env.adapter.setVirtualActive(true);
    assert.deepEqual(env.events, []);
    env.adapter.virtual.buttons[0] = 1;
    assert.equal(env.adapter.patchedGetGamepads()[0].buttons[0].pressed, true);
});

// ---------------------------------------------------------------- Ranures: l'amfitrió és sempre el jugador 1

const connectedRemotes = () => navigator.getGamepads().filter(g => g?.connected && g.id.includes('Remote'));
const idle = new Array(17).fill(0), noAxes = [0, 0, 0, 0];

test('mode jugadors: els espectadors són els jugadors 2, 3 i 4; la ranura 0 és de l\'amfitrió (mando digital)', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    env.adapter.setVirtualActive(true);                          // l'amfitrió juga amb el mando digital (ranura 0)
    env.adapter.virtual.buttons[0] = 1;

    env.adapter.setRemoteInput(1, idle, noAxes);
    env.adapter.setRemoteInput(2, idle, noAxes);
    env.adapter.setRemoteInput(3, idle, noAxes);

    const pads = navigator.getGamepads();
    assert.equal(pads[0].id, 'xCloud Català Pad', 'la ranura 0 segueix sent el mando de l\'amfitrió');
    assert.equal(pads[0].buttons[0].pressed, true, 'i no ha perdut els seus botons');
    assert.deepEqual([1, 2, 3].map(i => pads[i].id.slice(-8)), ['Remote 1', 'Remote 2', 'Remote 3']);
    assert.deepEqual([1, 2, 3].map(i => pads[i].index), [1, 2, 3]);
    assert.deepEqual(env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).map(e => e[2]), [1, 2, 3]);
});

test('mode jugadors: amb un mando físic a la ranura 0, l\'espectador no el trepitja', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    const physical = { id: 'Xbox Wireless Controller (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 5,
        axes: [0, 0, 0, 0], buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })) };
    physical.buttons[1] = { pressed: true, touched: true, value: 1 };
    env.adapter.nativeGetGamepads = () => [physical, null, null, null];
    navigator.getGamepads = env.adapter.patchedGetGamepads;

    env.adapter.setRemoteInput(1, idle, noAxes);
    const pads = navigator.getGamepads();
    assert.equal(pads[0], physical, 'el mando físic és exactament el mateix objecte');
    assert.equal(pads[1].id.endsWith('Remote 1'), true);
});

test('mode jugadors en un PC sense mando: l\'amfitrió té un jugador 1 buit i el primer espectador és el jugador 2 (no el 1)', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    env.adapter.setRemoteInput(1, idle, noAxes);
    const pads = navigator.getGamepads();
    assert.ok(pads[0] && pads[0].connected && pads[0].index === 0, 'sense jugador 1 la consola tractaria el mòbil com a jugador 1');
    assert.equal(pads[0].buttons.every(b => !b.pressed), true, 'el mando de l\'amfitrió està en repòs');
    assert.equal(pads[1].index, 1);
    assert.equal(pads[1].id.endsWith('Remote 1'), true);
});

test('mode jugadors: si un mando físic ocupa la ranura d\'un espectador, aquest es mou sense tocar la 0', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    env.adapter.setRemoteInput(1, idle, noAxes);                 // ranura 1
    assert.equal(navigator.getGamepads()[1].id.endsWith('Remote 1'), true);

    const physical = { id: 'Pad físic', index: 1, connected: true, mapping: 'standard', timestamp: 1,
        axes: [0, 0, 0, 0], buttons: new Array(17).fill(null).map(() => ({ pressed: false, touched: false, value: 0 })) };
    env.adapter.nativeGetGamepads = () => [null, physical, null, null];

    const pads = navigator.getGamepads();
    assert.equal(pads[1], physical);
    assert.equal(pads[2].id.endsWith('Remote 2'), true, 'l\'espectador passa a la ranura 2');
    assert.equal(pads[0], null, 'amb un mando físic l\'amfitrió ja té mando: no se li afegeix cap mando buit');
});

test('reentrada: es neteja l\'estat antic i no queda cap mando repetit', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    env.adapter.setVirtualActive(true);
    env.adapter.setRemoteInput(1, idle, noAxes);
    env.adapter.setRemoteInput(2, idle, noAxes);
    assert.equal(connectedRemotes().length, 2);

    env.events.length = 0;
    env.adapter.removeRemote(1);                                 // l'espectador 1 marxa
    assert.deepEqual(env.events.map(e => e[0]), ['gamepaddisconnected']);
    assert.equal(connectedRemotes().length, 1);

    env.events.length = 0;
    env.adapter.setRemoteInput(1, idle, noAxes);                 // i torna a entrar
    assert.deepEqual(env.events.map(e => [e[0], e[2]]), [['gamepadconnected', 1]], 'una sola connexió, a la ranura 1');
    const remotes = connectedRemotes();
    assert.equal(remotes.length, 2, 'exactament 2 espectadors, sense duplicats');
    assert.equal(new Set(remotes.map(g => g.id)).size, 2);
    assert.equal(navigator.getGamepads()[0].id, 'xCloud Català Pad', 'l\'amfitrió intacte');
});

test('espectador que torna a entrar des del mateix dispositiu: un sol mando virtual, i l\'amfitrió no el perd', async () => {
    const relay = createRelay({ pin: '777777', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port, { 'relay.viewerMode': 'players' });
    env.adapter.setVirtualActive(true);                          // amfitrió amb mando digital
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const origin = `http://127.0.0.1:${port}`;
    const join = async () => {
        const v = await connect(port, { role: 'viewer', origin });
        v.sendJson({ type: 'join', pin: '777777', name: 'Mòbil', deviceId: 'dev-1' });
        await v.json('joined');
        v.sendBinary(frame({ 0: 255 }));
        return v;
    };

    const first = await join();
    await until(() => connectedRemotes().length === 1);

    // El primer es "congela" (sense tancar res) i el mateix dispositiu torna a entrar
    const second = await join();
    await until(() => env.events.some(e => e[0] === 'gamepaddisconnected' && e[1].includes('Remote')));
    await until(() => connectedRemotes().length === 1);
    await sleep(100);

    const remotes = connectedRemotes();
    assert.equal(remotes.length, 1, 'un sol mando remot, no dos');
    assert.equal(remotes[0].index, 1);
    assert.equal(env.adapter.remotes.size, 1);
    assert.equal(env.pcs.filter(p => !p.closed).length, 1, 'una sola connexió WebRTC activa');
    assert.equal(navigator.getGamepads()[0].id, 'xCloud Català Pad');

    env.handlers['state.stopped']();
    await relay.close();
});

test('el repetidor no fa servir el constructor parchejat d\'RTCPeerConnection (no trepitja la sessió d\'xCloud)', async () => {
    const relay = createRelay({ pin: '111222', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    let patchedCalls = 0;
    globalThis.RTCPeerConnection = function() { patchedCalls++; };   // el que posa monkey-patches.ts

    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    // Dos espectadors, un surt i torna a entrar: tots reben vídeo de la sessió d'origen
    const origin = `http://127.0.0.1:${port}`;
    const a = await connect(port, { role: 'viewer', origin });
    a.sendJson({ type: 'join', pin: '111222', deviceId: 'A' });
    await a.json('joined'); await a.json('signal');
    const b = await connect(port, { role: 'viewer', origin });
    b.sendJson({ type: 'join', pin: '111222', deviceId: 'B' });
    await b.json('joined'); await b.json('signal');
    a.socket.destroy();
    await until(() => env.pcs.length === 2 && env.pcs[0].closed);
    const a2 = await connect(port, { role: 'viewer', origin });
    a2.sendJson({ type: 'join', pin: '111222', deviceId: 'A' });
    await a2.json('joined'); await a2.json('signal');

    assert.equal(patchedCalls, 0);
    assert.equal(env.pcs.length, 3);
    assert.ok(env.pcs.every(pc => pc.tracks.some(t => t.id === 'v-orig')), 'cada connexió porta el vídeo de la consola');
    env.handlers['state.stopped']();
    await relay.close();
});

test('un segon "state.playing" de la mateixa sessió no tira avall els espectadors', async () => {
    const relay = createRelay({ pin: '333444', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '333444' });
    await v.json('joined'); await v.json('signal');
    env.pcs[0].connectionState = 'connected';

    env.handlers['state.playing']();
    await sleep(300);
    assert.equal(env.pcs.length, 1);
    assert.equal(env.pcs[0].closed, undefined);
    assert.equal(relay.viewerCount, 1);
    env.handlers['state.stopped']();
    await relay.close();
});

test('si la connexió d\'un espectador falla, o ell demana "resync", rep una oferta nova sense perdre el mando', async () => {
    const relay = createRelay({ pin: '555666', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '555666' });
    const joined = await v.json('joined');
    const nextOffer = async () => { for (;;) { const d = (await v.json('signal')).data; if (d.type === 'offer') return d; } };
    const offer1 = await nextOffer();
    v.sendBinary(frame({ 0: 255 }));
    await until(() => env.adapter.remotes.has(joined.id));

    // 1) La connexió WebRTC passa a "failed": nova oferta (altre sid) i la primera es tanca
    env.pcs[0].connectionState = 'failed';
    env.pcs[0].fire('connectionstatechange');
    const offer2 = await nextOffer();
    assert.equal(offer2.type, 'offer');
    assert.notEqual(offer2.sid, offer1.sid);
    assert.equal(env.pcs[0].closed, true);
    assert.equal(env.pcs.length, 2);
    assert.ok(env.adapter.remotes.has(joined.id), 'el mando virtual es manté');

    // 2) Una resposta de l'oferta antiga (altre sid) s'ignora
    v.sendJson({ type: 'signal', data: { type: 'answer', sid: offer1.sid, sdp: 'v=0\r\n' } });
    await sleep(100);
    assert.ok(!env.pcs[1].calls.some(c => c[0] === 'remote'));

    // 3) "resync" de l'espectador (passat el temps mínim entre reconstruccions)
    await sleep(2100);
    v.sendJson({ type: 'signal', data: { type: 'resync' } });
    const offer3 = await nextOffer();
    assert.notEqual(offer3.sid, offer2.sid);
    assert.equal(env.pcs.length, 3);
    env.handlers['state.stopped']();
    await relay.close();
});

test('quan entra un espectador, l\'amfitrió sense mando físic demana el mando digital (xCloud amaga el seu comandament tàctil)', async () => {
    const relay = createRelay({ pin: '777888', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    let changes = 0;
    env.adapter.onRemotesChanged = () => changes++;
    assert.equal(env.adapter.hostNeedsPad(), false);

    env.adapter.setRemoteInput(1, new Array(17).fill(0), [0, 0, 0, 0]);
    assert.equal(changes, 1);
    assert.equal(env.adapter.hostNeedsPad(), true);
    env.adapter.setRemoteInput(1, new Array(17).fill(0), [0, 0, 0, 0]);   // mateix espectador: no avisa de nou
    assert.equal(changes, 1);

    env.adapter.removeRemote(1);
    assert.equal(changes, 2);
    assert.equal(env.adapter.hostNeedsPad(), false);
    await relay.close();
});

test('espectador només-mando: no es crea cap connexió WebRTC, el mando virtual funciona i s\'oblida en marxar', async () => {
    const relay = createRelay({ pin: '999000', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '999000', name: 'Mando', padOnly: true });
    const joined = await v.json('joined');
    await sleep(300);
    assert.equal(env.pcs.length, 0, 'cap RTCPeerConnection per a un mando sense vídeo');

    v.sendBinary(frame({ 0: 255 }));
    await until(() => env.adapter.remotes.has(joined.id));

    // "resync" d'un només-mando no crea res
    v.sendJson({ type: 'signal', data: { type: 'resync' } });
    await sleep(200);
    assert.equal(env.pcs.length, 0);

    // En marxar, el seu mando virtual desapareix
    v.socket.destroy();
    await until(() => !env.adapter.remotes.has(joined.id));
    env.handlers['state.stopped']();
    await relay.close();
});

test('adaptació automàtica: si la codificació va limitada per CPU, es baixa la resolució d\'aquell espectador', async () => {
    const relay = createRelay({ pin: '444555', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    env.prefs['relay.maxHeight'] = '720';   // amb un límit configurat l'adaptació està activa
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '444555' });
    await v.json('joined'); await v.json('signal');
    const pc = env.pcs[0];
    pc.connectionState = 'connected';
    pc.fire('connectionstatechange');
    await until(() => pc.params);
    assert.equal(pc.params.encodings[0].scaleResolutionDownBy, 1, 'al principi, sense reducció extra');

    pc.limit = 'cpu';
    await until(() => pc.params.encodings[0].scaleResolutionDownBy > 1, 9000);
    assert.equal(pc.params.encodings[0].scaleResolutionDownBy, 1.5);
    assert.equal(pc.params.degradationPreference, 'maintain-resolution');
    env.handlers['state.stopped']();
    await relay.close();
});

test('codificador per CPU (o desconegut): 30 fps, sense deixar que Chromium degradi la resolució; si va just, baixa per graons', async () => {
    const relay = createRelay({ pin: '666777', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '666777' });
    await v.json('joined'); await v.json('signal');
    const pc = env.pcs[0];
    pc.encoder = 'libvpx';
    pc.connectionState = 'connected';
    pc.fire('connectionstatechange');
    await until(() => pc.params);
    assert.equal(pc.params.degradationPreference, 'maintain-resolution', 'amb CPU, Chromium no baixa la resolució pel seu compte (arribava a 320x180)');
    assert.equal(pc.params.encodings[0].maxFramerate, 30);
    pc.limit = 'cpu';                       // la CPU no aguanta recodificar...
    await until(() => pc.params.encodings[0].scaleResolutionDownBy > 1, 9000);
    assert.equal(pc.params.encodings[0].scaleResolutionDownBy, 1.5, '...i baixa un graó de resolució');
    env.handlers['state.stopped']();
    await relay.close();
});

test('vibració del joc → espectador (mòbil o mando), informació de la partida i ping de latència', async () => {
    const relay = createRelay({ pin: '121212', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '121212', name: 'Mòbil', padOnly: true });
    const joined = await v.json('joined');
    v.sendBinary(frame({ 0: 255 }));
    await until(() => env.adapter.remotes.has(joined.id));
    assert.equal((await v.json('info')).type, 'info');   // informació de la partida en entrar

    // El joc fa vibrar el mando 1: l'espectador (únic mando remot) ho rep
    env.rumbleHandler.fn({ gamepadIndex: 0, leftMotorPercent: 80, rightMotorPercent: 20, leftTriggerMotorPercent: 0, rightTriggerMotorPercent: 0, durationMs: 250 });
    const r = await v.json('rumble');
    assert.deepEqual([r.l, r.r, r.ms], [80, 20, 250]);

    // Un altre mando (índex 2) no és d'aquest espectador en mode compartit
    env.rumbleHandler.fn({ gamepadIndex: 2, leftMotorPercent: 100, rightMotorPercent: 100, leftTriggerMotorPercent: 0, rightTriggerMotorPercent: 0, durationMs: 100 });
    await sleep(150);

    // Ping de latència: l'amfitrió el retorna
    v.sendJson({ type: 'echo', t: 777 });
    assert.equal((await v.json('echo')).t, 777);
    env.handlers['state.stopped']();
    await relay.close();
});

test('canal de dades d\'entrada: el mando arriba pel canal WebRTC (sense passar pel relé) i s\'oblida en marxar', async () => {
    const relay = createRelay({ pin: '343434', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    const host = env.RelayHost.getInstance();
    host.setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '343434' });
    const joined = await v.json('joined'); await v.json('signal');
    const dc = env.pcs[0].dcs[0];
    assert.equal(dc.label, 'xcat-input');
    assert.deepEqual(dc.opts, { ordered: false, maxRetransmits: 0 });

    // Fotograma d'entrada sense identificador (el relé en posaria un; aquí el posa l'amfitrió pel canal)
    const raw = frame({ 0: 255 });
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    dc.emit('message', { data: ab });
    await until(() => env.adapter.remotes.has(joined.id));
    env.handlers['state.stopped']();
    await relay.close();
});

test('cooperatiu local: mentre xCloud no ha creat el gestor de mandos (funció buida) no es dona per activat; quan hi és, s\'activa i es tornen a anunciar els mandos remots', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    const stub = Object.assign(() => { env.coopCalls.push('stub'); }, { isStub: true });
    window.BX_EXPOSED.toggleLocalCoOp = stub;                       // abans que xCloud creï el gestor

    env.adapter.setRemoteInput(1, idle, noAxes);
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [], 'la funció buida no es crida ni compta com a cooperatiu activat');
    const announced = () => env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).length;
    const before = announced();

    // xCloud ja ha creat el gestor; el parche, en commutar, avisa amb 'bx-coop-toggled' (aquí se simula)
    window.BX_EXPOSED.toggleLocalCoOp = v => {
        env.coopCalls.push(v);
        window.BX_EXPOSED.localCoOpActive = !!v;
        (env.winListeners['bx-coop-toggled'] || []).forEach(f => f({ detail: !!v }));
    };
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [true], 'ara sí que s\'activa');
    assert.equal(announced(), before + 1, 'el mando remot es torna a anunciar perquè xCloud el tracti com a jugador 2');
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [true], 'amb el cooperatiu actiu no es torna a commutar a cada lectura');

    // Algú (ajustos, ratolí/teclat) l'apaga mentre hi ha jugadors: es torna a encendre i es reanuncien els mandos remots
    await new Promise(r => setTimeout(r, 1100));
    window.BX_EXPOSED.toggleLocalCoOp(false);
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [true, false, true], 'es torna a activar sol');
    assert.equal(announced(), before + 2, 'i es reanuncia el mando remot');
});

test('toc ràpid del mòbil: el botó es manté premut un temps mínim perquè la consola no se\'l perdi entre dues lectures', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    const pressed = Array(17).fill(0); pressed[0] = 1;

    env.adapter.setRemoteInput(1, pressed, noAxes);
    env.adapter.setRemoteInput(1, idle, noAxes);                      // s'aixeca el dit de seguida
    assert.equal(navigator.getGamepads()[1].buttons[0].pressed, true, 'encara es veu premut');

    await new Promise(r => setTimeout(r, 130));
    assert.equal(navigator.getGamepads()[1].buttons[0].pressed, false, 'passat el temps mínim, es deixa anar');
});

test('amfitrió tàctil (mòbil) amb espectadors en mode jugadors: conserva el mando digital i la ranura 0 NO s\'ocupa amb un mando buit', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    window.matchMedia = q => ({ matches: /coarse/.test(q) });          // sense ratolí: dispositiu només tàctil
    try {
        env.adapter.setRemoteInput(1, idle, noAxes);
        assert.equal(env.adapter.hostNeedsPad(), true, 'sense mando físic, l\'amfitrió necessita el digital');
        assert.equal(navigator.getGamepads()[0], null, 'un mando buit amagaria el comandament tàctil d\'xCloud i l\'amfitrió es quedaria sense controls');
        assert.equal(navigator.getGamepads()[1].id.endsWith('Remote 1'), true);
    } finally {
        delete window.matchMedia;
    }
});

test('cada dispositiu tria el seu mando (pad-config): auto, jugador N o només mira; l\'amfitrió li ho confirma (pad-state)', async () => {
    const relay = createRelay({ pin: '909090', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port, { 'relay.viewerMode': 'players' });
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const padState = async (v, pred) => { for (;;) { const d = (await v.json('signal')).data; if (d.type === 'pad-state' && pred(d)) return d; } };
    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '909090', name: 'Maria', padOnly: true });
    const joined = await v.json('joined');
    v.sendBinary(frame({ 0: 255 }));
    await until(() => env.adapter.remotes.has(joined.id));

    // Automàtic en mode jugadors: el primer jugador lliure (2)
    let st = await padState(v, d => d.player === 2);
    assert.equal(st.choice, 'auto');
    assert.equal(st.players[0], 'Amfitrió');
    assert.equal(st.players[1], 'Maria');

    // Tria el jugador 4
    v.sendJson({ type: 'signal', data: { type: 'pad-config', slot: '4' } });
    st = await padState(v, d => d.player === 4);
    assert.equal(st.choice, 4);
    assert.equal(env.adapter.playerOf(joined.id), 4);

    // Només mira: les seves ordres no controlen cap jugador
    v.sendJson({ type: 'signal', data: { type: 'pad-config', slot: 'none' } });
    st = await padState(v, d => d.player === 0);
    assert.equal(env.adapter.viewersForGamepad(1).length + env.adapter.viewersForGamepad(2).length + env.adapter.viewersForGamepad(3).length, 0);

    // Valors absurds tornen a automàtic
    v.sendJson({ type: 'signal', data: { type: 'pad-config', slot: '99' } });
    st = await padState(v, d => d.choice === 'auto' && d.player === 2);
    assert.equal(st.player, 2);

    // Dos dispositius poden compartir el mateix jugador (es fusionen)
    const w = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    w.sendJson({ type: 'join', pin: '909090', name: 'Pau', padOnly: true });
    const joinedW = await w.json('joined');
    w.sendBinary(frame({ 0: 255 }));
    await until(() => env.adapter.remotes.has(joinedW.id));
    v.sendJson({ type: 'signal', data: { type: 'pad-config', slot: '3' } });
    w.sendJson({ type: 'signal', data: { type: 'pad-config', slot: '3' } });
    await until(() => env.adapter.playerOf(joined.id) === 3 && env.adapter.playerOf(joinedW.id) === 3);
    assert.deepEqual(env.adapter.viewersForGamepad(2).sort(), [joined.id, joinedW.id].sort());

    env.handlers['state.stopped']();
    await relay.close();
});

test('codificador per GPU: 60 fps i resolució original; si va just baixa resolució abans que fotogrames', async () => {
    const relay = createRelay({ pin: '676767', discoveryPort: null });
    const port = await relay.listen(0, '127.0.0.1');
    const env = buildEnv(port);
    env.RelayHost.getInstance().setup();
    env.handlers['state.playing']();
    await until(() => relay.hostConnected);

    const v = await connect(port, { role: 'viewer', origin: `http://127.0.0.1:${port}` });
    v.sendJson({ type: 'join', pin: '676767' });
    await v.json('joined'); await v.json('signal');
    const pc = env.pcs[0];
    pc.encoder = 'MediaFoundationVideoEncodeAccelerator';
    pc.connectionState = 'connected';
    pc.fire('connectionstatechange');
    await until(() => pc.params && pc.params.degradationPreference === 'maintain-framerate', 6000);
    assert.equal(pc.params.encodings[0].maxFramerate, 60);
    assert.equal(pc.params.encodings[0].scaleResolutionDownBy, 1);
    env.handlers['state.stopped']();
    await relay.close();
});

test('nova partida: xCloud crea un gestor de mandos nou amb el cooperatiu apagat i es torna a activar encara que ja s\'hagués activat abans (si no, tots els mandos són el jugador 1)', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    env.adapter.setRemoteInput(1, idle, noAxes);
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [true]);
    assert.equal(env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).length, 1);

    // Gestor nou: torna a començar sense estat de cooperatiu (el valor antic no val)
    window.BX_EXPOSED.localCoOpActive = undefined;
    await new Promise(r => setTimeout(r, 1100));
    navigator.getGamepads();
    assert.deepEqual(env.coopCalls, [true, true], 'es torna a activar');
    assert.equal(navigator.getGamepads()[1].index, 1, 'el segon jugador és el 2 (ranura 1), no el 1');
});

test('el mando d\'un espectador no s\'anuncia a xCloud abans d\'activar el cooperatiu (quedaria registrat com a jugador 1)', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'players' });
    const calls = [];
    const orig = window.BX_EXPOSED.toggleLocalCoOp;
    window.BX_EXPOSED.toggleLocalCoOp = v => { calls.push(env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).length); orig(v); };
    env.adapter.setRemoteInput(1, idle, noAxes);
    navigator.getGamepads();
    assert.deepEqual(calls, [0], 'en el moment d\'activar el cooperatiu encara no hi havia cap mando d\'espectador anunciat');
    assert.equal(env.events.filter(e => e[0] === 'gamepadconnected' && e[1].includes('Remote')).length, 1, 'i després sí');
});

test('control del jugador 1 amb permís: ningú el controla fins que l\'amfitrió el dona, només un alhora, i es retira en marxar', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'shared', 'relay.p1Control': 'ask' });
    const press = i => idle.map((_, k) => (k === i ? 1 : 0));
    const pad = () => navigator.getGamepads()[0];
    const pressed = i => !!pad()?.buttons[i]?.pressed;

    env.adapter.setRemoteInput(1, press(0), noAxes);   // A
    env.adapter.setRemoteInput(2, press(1), noAxes);   // B
    navigator.getGamepads();
    assert.equal(env.adapter.p1Status(1), 'pending');
    assert.equal(env.adapter.p1Status(2), 'pending');
    assert.equal(pressed(0) || pressed(1), false, 'sense permís no controlen res');

    env.adapter.grantP1(1);
    navigator.getGamepads();
    assert.equal(env.adapter.p1Status(1), 'granted');
    assert.equal(pressed(0), true, 'l\'espectador 1 controla el jugador 1');
    assert.equal(pressed(1), false, 'el 2 continua esperant');

    env.adapter.grantP1(2);                            // en triar-ne un altre, es retira l'anterior
    navigator.getGamepads();
    assert.equal(env.adapter.p1Status(1), 'pending');
    assert.equal(pressed(0), false);
    assert.equal(pressed(1), true);

    env.adapter.grantP1(null);
    navigator.getGamepads();
    assert.equal(pressed(1), false, 'retirat');

    env.adapter.grantP1(2);
    env.adapter.removeRemote(2);                       // en marxar es perd el permís
    env.adapter.setRemoteInput(2, press(1), noAxes);   // torna a entrar
    assert.equal(env.adapter.p1Status(2), 'pending');
});

test('control del jugador 1 «lliure» (per defecte): tothom que el comparteix el controla, com sempre', async () => {
    const env = buildEnv(1, { 'relay.enabled': false, 'relay.viewerMode': 'shared' });
    const press = i => idle.map((_, k) => (k === i ? 1 : 0));
    env.adapter.setRemoteInput(1, press(0), noAxes);
    env.adapter.setRemoteInput(2, press(1), noAxes);
    const pad = navigator.getGamepads()[0];
    assert.equal(env.adapter.p1Status(1), 'open');
    assert.equal(pad.buttons[0].pressed && pad.buttons[1].pressed, true);
});
