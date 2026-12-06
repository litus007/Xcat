package cat.xcloud

import android.webkit.WebView

/**
 * Pàgina d'error pròpia (assets/error.html), en català i amb el mateix aspecte que la resta de l'app.
 *
 * Sense això, quan una pàgina no carregava (sense xarxa, servidor caigut…), el WebView mostrava la pàgina grisa de
 * Chromium («No s'ha pogut accedir al lloc web») i, amb el comandament de la tele, no hi havia cap manera de
 * tornar-ho a provar: calia sortir de l'app.
 *
 * El botó «Torna-ho a provar» és un enllaç a la mateixa adreça que ha fallat, així que cada WebView la torna a
 * carregar igual que si l'usuari l'hagués oberta (a la pàgina d'inici, el carregador d'assets la torna a servir).
 */
object ErrorPage {

    private const val ASSET = "error.html"

    /** Mostra la pàgina d'error en [view] amb el botó per tornar a carregar [failedUrl]. */
    fun show(view: WebView, failedUrl: String?) {
        val url = failedUrl?.takeIf { it.startsWith("http://") || it.startsWith("https://") }

        val template = try {
            view.context.assets.open(ASSET).bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            return // si al build li falta la pàgina, es queda el comportament per defecte del WebView
        }

        val html = template
            .replace("{{URL}}", escape(url ?: ""))
            .replace("{{RETRY_HREF}}", escape(url ?: "#"))
            .replace("{{RETRY_CLASS}}", if (url == null) "retry hidden" else "retry")

        // Base = l'adreça que ha fallat: el WebView el tracta com del mateix origen i l'enllaç de reintent hi pot
        // navegar (les galetes i la sessió de Microsoft, si s'escau, hi continuen disponibles).
        view.loadDataWithBaseURL(url, html, "text/html", "UTF-8", null)
    }

    private fun escape(text: String) = text
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&#39;")
}
