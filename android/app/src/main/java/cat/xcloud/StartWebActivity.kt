package cat.xcloud

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pantalla d'inici NOVA (opcional, es prova des del botó «Pantalla nova» de la pantalla clàssica): Xbox Cloud (xCloud / consola) o Joc remot (unir-se a una partida que algú comparteix a la xarxa).
 *
 * El disseny és el mateix que el de l'app de PC (assets/start.html: fons verd animat, botons rodons i panell de
 * joc remot). Es mostra en un WebView que només carrega la pàgina inclosa a l'app; el pont `XcatAndroid` li deixa
 * cercar partides, entrar a xCloud o obrir el visor.
 */
class StartWebActivity : AppCompatActivity() {

    private var webView: WebView? = null
    @Volatile private var scanning = false
    private val wifiKeeper by lazy { WifiKeeper(this) }

    /** Comandament del mòbil: el televisor serveix el catàleg i el mòbil tria el joc. */
    private val remote by lazy {
        RemotePickServer(
            html = { assets.open("remote.html").use { it.readBytes() } },
            catalog = { getSharedPreferences("xcat", Context.MODE_PRIVATE).getString("catalog", "[]") ?: "[]" }
        )
    }

    private val assetLoader by lazy {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val wv = WebView(this).apply { setBackgroundColor(Color.parseColor("#04200A")) }
        webView = wv
        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            // Només es pot mostrar la pàgina inclosa a l'app
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.host != "appassets.androidplatform.net"

            // Pàgina d'error pròpia, en català, amb «Torna-ho a provar» (abans sortia la pàgina grisa de Chromium)
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                super.onReceivedError(view, request, error)
                if (!request.isForMainFrame) return
                ErrorPage.show(view, request.url.toString())
            }

            override fun onReceivedHttpError(
                view: WebView, request: WebResourceRequest, response: WebResourceResponse,
            ) {
                super.onReceivedHttpError(view, request, response)
                if (!request.isForMainFrame || response.statusCode < 500) return
                ErrorPage.show(view, request.url.toString())
            }

            /** El procés del WebView ha mort: es torna a carregar la pantalla inclosa a l'app, sense bucle. */
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (!RenderGuard.allowRecovery(this@StartWebActivity)) {
                    // Mor en bucle: no es recrea l'activitat un cop rere l'altre
                    Toast.makeText(this@StartWebActivity, R.string.error_render_loop, Toast.LENGTH_LONG).show()
                    finish()
                    return true
                }
                Toast.makeText(this@StartWebActivity, R.string.error_render_gone, Toast.LENGTH_LONG).show()
                runOnUiThread { if (!isFinishing && !isDestroyed) recreate() }
                return true
            }

            /** La pàgina ha carregat bé: una mort esporàdica anterior ja no compta per al límit. */
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                RenderGuard.steady(this@StartWebActivity)
            }
        }
        wv.addJavascriptInterface(Bridge(), "XcatAndroid")
        setContentView(wv)
        // Amb comandament de tele, el focus ha de ser dins la pàgina perquè la creueta la mogui
        wv.isFocusable = true
        wv.isFocusableInTouchMode = true
        wv.requestFocus()

        // Pantalla completa immersiva (les barres surten en lliscar des de la vora)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }

        // «Enrere»: primer tanca el panell de joc remot; si no hi és, surt de l'app
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = webView
                if (view == null) {
                    finish()
                    return
                }
                view.evaluateJavascript("(window.__xcatBack && window.__xcatBack()) === true") { handled ->
                    if (handled != "true") finish()
                }
            }
        })

        // `consoles`: la pantalla s'obre amb el panell «Les meves consoles» ja obert (en tornar d'iniciar sessió)
        // `games`: s'obre amb la graella de jocs del Núvol (en tornar d'actualitzar el catàleg)
        val consoles = if (intent?.getBooleanExtra("consoles", false) == true) "&consoles=1" else ""
        val games = if (intent?.getBooleanExtra("games", false) == true) "&games=1" else ""
        wv.loadUrl("https://appassets.androidplatform.net/assets/start.html?platform=android$consoles$games")
    }

    /** Funcions que la pàgina pot cridar (s'executen en un fil de fons: tot el que toca la interfície va a l'UI). */
    inner class Bridge {
        /** `mode`: «cloud» (Game Pass, per defecte) o «consoles» (les consoles vinculades / joc remot). */
        @JavascriptInterface
        fun play(mode: String?) {
            val effective = if (mode == "consoles") "consoles" else "cloud"
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java).putExtra("mode", effective)
                )
                finishAffinity() // MainActivity queda com a arrel, igual que amb la pantalla d'inici clàssica
            }
        }

        /** Inicia sessió amb codi: la tele mostra un codi i un QR, i s'aprova des del mòbil (www.xbox.com/tvsetup). */
        @JavascriptInterface
        fun login() {
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java).putExtra("mode", "login")
                )
                finishAffinity()
            }
        }

        /** Torna a llegir l'estat de les consoles: la web oficial fa la consulta en segon pla i es torna al panell. */
        @JavascriptInterface
        fun refreshConsoles() {
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java).putExtra("mode", "refresh")
                )
                finishAffinity()
            }
        }

        /** Torna a llegir el catàleg de jocs amb la capa pròpia i torna a la graella. */
        @JavascriptInterface
        fun refreshCatalog() {
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java).putExtra("mode", "catalog")
                )
                finishAffinity()
            }
        }

        /** Tria la web: «new» (play.xbox.com) o «classic» (xbox.com/play). */
        @JavascriptInterface
        fun setWebMode(mode: String?) {
            getSharedPreferences("xcat", Context.MODE_PRIVATE).edit()
                .putString("webmode", if (mode == "new") "new" else "classic")
                .apply()
        }

        /** Text per al botó «Copiar diagnòstic» (cap dada personal: noms i estats, no testimonis). */
        @JavascriptInterface
        fun diagnostic(): String {
            val prefs = getSharedPreferences("xcat", Context.MODE_PRIVATE)
            val version = try {
                packageManager.getPackageInfo(packageName, 0).versionName
            } catch (e: Exception) { null } ?: "?"
            val consoles = try { JSONArray(prefs.getString("consoles", "[]") ?: "[]").length() } catch (e: Exception) { 0 }
            val catalog = try { JSONArray(prefs.getString("catalog", "[]") ?: "[]").length() } catch (e: Exception) { 0 }
            val catalogAt = prefs.getLong("catalogAt", 0L)
            return JSONObject()
                .put("app", "Android")
                .put("versio", version)
                .put("web", if (prefs.getString("webmode", "classic") == "new") "nova (play.xbox.com)" else "clàssica (xbox.com/play)")
                .put("consoles_desades", consoles)
                .put("cataleg", catalog.toString() + " jocs" + (if (catalogAt > 0L) " (desat " + java.util.Date(catalogAt).toString() + ")" else ""))
                .toString(2)
        }

        /** Consoles desades (JSON: id, name, state, type) per mostrar-les al panell «Les meves consoles». */
        @JavascriptInterface
        fun consoles(): String =
            getSharedPreferences("xcat", Context.MODE_PRIVATE).getString("consoles", "[]") ?: "[]"

        /** Jocs del Núvol desats (JSON: id, slug, title, art) per a la graella de la pantalla d'inici. */
        @JavascriptInterface
        fun catalog(): String =
            getSharedPreferences("xcat", Context.MODE_PRIVATE).getString("catalog", "[]") ?: "[]"

        /** Connecta directament a un joc del Núvol (play/launch/{slug}/{productId}). Retorna false si les dades no són vàlides. */
        @JavascriptInterface
        fun launchGame(slug: String, productId: String): Boolean {
            if (!Regex(MainActivity.GAME_SLUG).matches(slug) || !Regex(MainActivity.GAME_ID).matches(productId)) return false
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java)
                        .putExtra("mode", "cloud")
                        .putExtra("gameSlug", slug)
                        .putExtra("productId", productId)
                )
                finishAffinity()
            }
            return true
        }

        /** Obre el comandament del mòbil (el PIN el mostra la pàgina). Retorna {ok, pin, port, urls}. */
        @JavascriptInterface
        fun remoteStart(): String {
            return try {
                val port = remote.start(8790)
                JSONObject()
                    .put("ok", port > 0)
                    .put("pin", remote.pin)
                    .put("port", port)
                    .put("urls", JSONArray(remote.lanUrls()))
                    .toString()
            } catch (e: Exception) {
                JSONObject().put("ok", false).toString()
            }
        }

        /** Estat del comandament: {state: waiting|paired|picked, device, game{id,slug}}. */
        @JavascriptInterface
        fun remoteStatus(): String {
            return try { remote.status().toString() } catch (e: Exception) { "{}" }
        }

        @JavascriptInterface
        fun remoteStop() {
            try { remote.stop() } catch (e: Exception) {}
        }

        /** Connecta directament a una consola (play/consoles/launch/{serverId}). Retorna false si l'identificador no és vàlid. */
        @JavascriptInterface
        fun launch(serverId: String): Boolean {
            if (!Regex("^[A-Za-z0-9_\\-]{1,64}$").matches(serverId)) return false
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java)
                        .putExtra("mode", "consoles")
                        .putExtra("consoleId", serverId)
                )
                finishAffinity()
            }
            return true
        }

        /** Pantalla d'inici clàssica (nativa): es manté com a recurs si el WebView no va bé. */
        @JavascriptInterface
        fun classic() {
            runOnUiThread {
                startActivity(Intent(this@StartWebActivity, StartActivity::class.java).putExtra("classic", true))
                finish()
            }
        }

        @JavascriptInterface
        fun scan() {
            if (scanning) return
            scanning = true
            Thread({
                val hosts = try { Discovery.scan() } catch (e: Exception) { emptyList() }
                val json = JSONArray()
                hosts.forEach { h ->
                    json.put(JSONObject().put("name", h.name).put("ip", h.ip).put("port", h.port).put("hostOnline", h.hostOnline))
                }
                runOnUiThread {
                    scanning = false
                    webView?.evaluateJavascript("window.__xcatScanDone(${JSONObject.quote(json.toString())})", null)
                }
            }, "start-scan").apply { isDaemon = true }.start()
        }

        @JavascriptInterface
        fun join(ip: String, port: Int, padOnly: Boolean, name: String) {
            if (!Regex("^[A-Za-z0-9.\\-]{1,253}$").matches(ip) || port !in 1..65535) return
            val deviceName = name.trim().take(32).ifEmpty { Build.MODEL ?: "Android" }

            getSharedPreferences("xcat", Context.MODE_PRIVATE).edit()
                .putBoolean("padonly", padOnly)
                .putString("devicename", deviceName)
                .apply()

            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, ViewerActivity::class.java)
                        .putExtra("ip", ip)
                        .putExtra("port", port)
                        .putExtra("padonly", padOnly)
                        .putExtra("name", deviceName),
                )
            }
        }

        @JavascriptInterface
        fun getPrefs(): String {
            val prefs = getSharedPreferences("xcat", Context.MODE_PRIVATE)
            return JSONObject()
                .put("deviceName", prefs.getString("devicename", null) ?: Build.MODEL ?: "Android")
                .put("padOnly", prefs.getBoolean("padonly", false))
                .put("webMode", prefs.getString("webmode", "classic") ?: "classic")
                .put("catalogAt", prefs.getLong("catalogAt", 0L))
                .toString()
        }
    }

    override fun onPause() { super.onPause(); webView?.onPause(); wifiKeeper.release() }
    override fun onResume() { super.onResume(); webView?.onResume(); wifiKeeper.acquire() }
    override fun onDestroy() {
        wifiKeeper.release()
        try { remote.stop() } catch (e: Exception) {}
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
