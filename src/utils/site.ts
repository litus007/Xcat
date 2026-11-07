/** La web nova d'xCloud (nov. 2026) viu a play.xbox.com; la clàssica, a www.xbox.com/<idioma>/play. */
export const isNewXcloudSite = (): boolean => window.location.hostname === 'play.xbox.com';

/**
 * Per descobrir quin mòdul molesta a la web nova sense recompilar: a la consola,
 *   localStorage['xcat.skip'] = 'gamepad,relay'   i recarrega.
 * Valors: gamepad, virtualpad, relay, rtc, video, css, button, all (desactiva l'script sencer).
 * Només afecta play.xbox.com. Per desfer-ho: localStorage.removeItem('xcat.skip')
 */
const readSkips = (): Set<string> => {
    try {
        return new Set((window.localStorage.getItem('xcat.skip') || '').split(',').map(s => s.trim()).filter(Boolean));
    } catch (e) {
        return new Set();
    }
};

export const skipModule = (name: string): boolean => {
    if (!isNewXcloudSite()) {
        return false;
    }

    const skips = readSkips();
    return skips.has('all') || skips.has(name);
};
