package cat.xcloud

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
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
        val consoles = if (intent?.getBooleanExtra("consoles", false) == true) "&consoles=1" else ""
        wv.loadUrl("https://appassets.androidplatform.net/assets/start.html?platform=android$consoles")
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

        /** Consoles desades (JSON: id, name, state, type) per mostrar-les al panell «Les meves consoles». */
        @JavascriptInterface
        fun consoles(): String =
            getSharedPreferences("xcat", Context.MODE_PRIVATE).getString("consoles", "[]") ?: "[]"

        /** Connecta directament a una consola (play/consoles/launch/{serverId}). */
        @JavascriptInterface
        fun launch(serverId: String) {
            if (!Regex("^[A-Za-z0-9_\\-]{1,64}$").matches(serverId)) return
            runOnUiThread {
                startActivity(
                    Intent(this@StartWebActivity, MainActivity::class.java)
                        .putExtra("mode", "consoles")
                        .putExtra("consoleId", serverId)
                )
                finishAffinity()
            }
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
                .toString()
        }
    }

    override fun onPause() { super.onPause(); webView?.onPause(); wifiKeeper.release() }
    override fun onResume() { super.onResume(); webView?.onResume(); wifiKeeper.acquire() }
    override fun onDestroy() { wifiKeeper.release(); webView?.destroy(); webView = null; super.onDestroy() }
}
