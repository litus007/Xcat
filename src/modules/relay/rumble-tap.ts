import { BxEventBus } from "@utils/bx-event-bus";

/**
 * Vibració del joc tal com arriba d'xCloud pel canal d'entrada («input»): quin mando (gamepadIndex), la força dels
 * motors (0-100) i la durada. El format és el mateix que llegeix DeviceVibrationManager per fer vibrar el mòbil;
 * aquí només es llegeix per reenviar-la als espectadors (mòbil o mando) a través del relé.
 */
export type RumbleData = {
    gamepadIndex: number;
    leftMotorPercent: number;
    rightMotorPercent: number;
    leftTriggerMotorPercent: number;
    rightTriggerMotorPercent: number;
    durationMs: number;
};

const FIELDS: Array<[keyof RumbleData, 8 | 16]> = [
    ['gamepadIndex', 8],
    ['leftMotorPercent', 8],
    ['rightMotorPercent', 8],
    ['leftTriggerMotorPercent', 8],
    ['rightTriggerMotorPercent', 8],
    ['durationMs', 16],
];

/** Retorna les dades de vibració d'un missatge del canal d'entrada, o null si no és vibració. */
export function parseRumbleMessage(buffer: ArrayBuffer): RumbleData | null {
    const dv = new DataView(buffer);
    let offset = 0;

    let messageType: number;
    if (dv.byteLength === 13) { // versió >= 8
        messageType = dv.getUint16(offset, true);
        offset += 2;
    } else {
        messageType = dv.getUint8(offset);
        offset += 1;
    }

    if (!(messageType & 128)) { // no és vibració
        return null;
    }

    const vibrationType = dv.getUint8(offset);
    offset += 1;
    if (vibrationType !== 0) { // només FourMotorRumble
        return null;
    }

    const out: Partial<RumbleData> = {};
    for (const [key, bits] of FIELDS) {
        if (bits === 16) {
            out[key] = dv.getUint16(offset, true);
            offset += 2;
        } else {
            out[key] = dv.getUint8(offset);
            offset += 1;
        }
    }

    return out as RumbleData;
}

export class RumbleTap {
    private static dataChannel: RTCDataChannel | null = null;
    private static handler: ((data: RumbleData) => void) | null = null;
    private static readonly onMessage = (e: MessageEvent) => {
        if (!(e.data instanceof ArrayBuffer) || !RumbleTap.handler) {
            return;
        }

        try {
            const data = parseRumbleMessage(e.data);
            data && RumbleTap.handler(data);
        } catch (err) {}
    };

    static setup(handler: (data: RumbleData) => void) {
        RumbleTap.handler = handler;

        BxEventBus.Stream.on('dataChannelCreated', payload => {
            const { dataChannel } = payload;
            if (dataChannel?.label !== 'input') {
                return;
            }

            try { RumbleTap.dataChannel?.removeEventListener('message', RumbleTap.onMessage); } catch (e) {}
            RumbleTap.dataChannel = dataChannel;
            dataChannel.addEventListener('message', RumbleTap.onMessage);
        });
    }
}
