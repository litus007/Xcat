package cat.xcloud

import android.content.Context

/**
 * Compta les morts seguides del procés de render del WebView perquè l'app no es recreï en bucle.
 *
 * Si el WebView mor (memòria baixa, error de Chromium…) es torna a obrir l'activitat, i una mort a l'arrencada la
 * podria tornar a matar: sense un límit, l'app es recrearia una i altra vegada sense parar. Es permeten unes quantes
 * recuperacions seguides ([MAX_RECOVERIES]) dins d'una estona curta ([WINDOW_MS]); a partir d'aquí es deixa de recrear
 * i l'activitat avisa i es tanca, perquè l'usuari la torni a obrir.
 *
 * El comptador es desa a les preferències (sobreviu a la recreació de l'activitat) i s'oblida quan una pàgina carrega
 * bé ([steady]), així que una mort esporàdica mai no arriba al límit.
 */
object RenderGuard {

    private const val PREFS = "xcat"
    private const val KEY_COUNT = "renderer_deaths"
    private const val KEY_SINCE = "renderer_deaths_since"

    /** Recuperacions seguides permeses abans de deixar de recrear. */
    private const val MAX_RECOVERIES = 2

    /** Finestra de temps: si la primera mort és més enrere, el comptador es comença de nou. */
    private const val WINDOW_MS = 120_000L

    /**
     * Ha mort el procés de render. Retorna true si encara es pot recrear l'activitat; false si el WebView mor en bucle
     * i cal parar de recrear (aleshores el comptador es neteja, perquè la propera obertura de l'app tingui marge).
     */
    fun allowRecovery(context: Context): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        var since = prefs.getLong(KEY_SINCE, 0L)
        var count = prefs.getInt(KEY_COUNT, 0)

        if (since == 0L || now - since > WINDOW_MS) {
            since = now
            count = 0
        }
        count++

        if (count > MAX_RECOVERIES) {
            // Mor massa cops seguits: no es recrea més en bucle
            prefs.edit().remove(KEY_COUNT).remove(KEY_SINCE).apply()
            return false
        }

        prefs.edit().putInt(KEY_COUNT, count).putLong(KEY_SINCE, since).apply()
        return true
    }

    /** Una pàgina ha carregat bé: el comptador de morts es reinicia (una mort esporàdica no acumula mai). */
    fun steady(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getInt(KEY_COUNT, 0) == 0 && prefs.getLong(KEY_SINCE, 0L) == 0L) return
        prefs.edit().remove(KEY_COUNT).remove(KEY_SINCE).apply()
    }
}
