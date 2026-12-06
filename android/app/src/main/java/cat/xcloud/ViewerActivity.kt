package cat.xcloud

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.KeyEvent
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader

/**
 * Mode espectador: cerca les partides compartides a la xarxa, i en tocar-ne una carrega la pàgina
 * d'espectador (inclosa a l'app) i demana accés a l'amfitrió, que ho aprova a la seva pantalla.
 *
 * La pàgina es serveix des d'un origen segur intern (https://appassets...) perquè el navegador deixi llegir
 * els mandos físics; la connexió al relé va per ws:// a la xarxa local.
 */
class ViewerActivity : AppCompatActivity() {

    private lateinit var root: FrameLayout
    private lateinit var listScreen: ScrollView
    private lateinit var hostsBox: LinearLayout
    private lateinit var status: android.widget.TextView
    private lateinit var padOnlyBox: CheckBox
    private var webView: WebView? = null
    @Volatile private var scanning = false
    /** true si s'ha obert des de la pantalla d'inici (que ja fa la cerca i l'elecció): en sortir, es torna allà. */
    private var directJoin = false
    private var deviceName: String? = null
    /** Partida a la qual s'està connectat: si el WebView mor, es torna a obrir el visor a la mateixa. */
    private var joinedIp: String? = null
    private var joinedPort = 8787
    private val wifiKeeper by lazy { WifiKeeper(this) }

    private val assetLoader by lazy {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#111111")) }
        setContentView(root)
        buildList()

        val ip = intent.getStringExtra("ip")
        if (ip != null) {
            directJoin = true
            deviceName = intent.getStringExtra("name")
            padOnlyBox.isChecked = intent.getBooleanExtra("padonly", false)
            join(ip, intent.getIntExtra("port", 8787))
        } else {
            scan()
        }
    }

    // ---------------------------------------------------------------- Llista de partides

    private fun buildList() {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(UiKit.dp(this@ViewerActivity, 24), UiKit.dp(this@ViewerActivity, 24), UiKit.dp(this@ViewerActivity, 24), UiKit.dp(this@ViewerActivity, 24))
        }

        column.addView(UiKit.text(this, "📺 Partides a la xarxa", 22f, bold = true))
        status = UiKit.text(this, "", 14f).apply { alpha = 0.8f }
        column.addView(status)

        // Mode «només mando»: el mòbil fa de mando virtual (o hi connectes un mando físic) sense rebre vídeo
        padOnlyBox = CheckBox(this).apply {
            text = "🎮 Només mando (sense vídeo)"
            setTextColor(Color.WHITE)
            isChecked = this@ViewerActivity.getSharedPreferences("xcat", MODE_PRIVATE).getBoolean("padonly", false)
            setOnCheckedChangeListener { _, checked ->
                this@ViewerActivity.getSharedPreferences("xcat", MODE_PRIVATE).edit().putBoolean("padonly", checked).apply()
            }
        }
        column.addView(padOnlyBox)

        hostsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(hostsBox)

        column.addView(UiKit.button(this, "🔄  Torna a buscar", Color.parseColor("#3A3B40")).apply { setOnClickListener { scan() } })

        column.addView(UiKit.text(this, "O escriu l'adreça de l'amfitrió", 14f).apply { alpha = 0.8f })
        val input = EditText(this).apply {
            hint = "192.168.1.20  (o 192.168.1.20:8787)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            setSingleLine()
        }
        column.addView(input)
        column.addView(UiKit.button(this, "Connecta", Color.parseColor("#2D6CDF")).apply {
            setOnClickListener { joinManual(input.text.toString().trim()) }
        })

        listScreen = ScrollView(this).apply {
            isFillViewport = true
            addView(column, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        root.addView(listScreen, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    private fun scan() {
        if (scanning) return
        scanning = true
        status.text = "Cercant partides a la xarxa…"
        hostsBox.removeAllViews()

        Thread({
            val hosts = try { Discovery.scan() } catch (e: Exception) { emptyList() }
            runOnUiThread {
                scanning = false
                if (isFinishing || webView != null) return@runOnUiThread
                renderHosts(hosts)
            }
        }, "viewer-scan").apply { isDaemon = true }.start()
    }

    private fun renderHosts(hosts: List<Discovery.Host>) {
        hostsBox.removeAllViews()
        if (hosts.isEmpty()) {
            status.text = "No s'ha trobat cap partida. Comprova que l'amfitrió té el repetidor activat i que sou a la mateixa Wi-Fi, o escriu-ne l'adreça."
            return
        }

        status.text = "Toca una partida per unir-t'hi:"
        hosts.forEach { h ->
            val label = "📺  ${h.name}  ·  ${h.ip}" + if (h.hostOnline) "" else "\n(encara no hi ha cap partida en marxa)"
            hostsBox.addView(UiKit.button(this, label).apply { setOnClickListener { join(h.ip, h.port) } })
        }
    }

    private fun joinManual(text: String) {
        val m = Regex("^([A-Za-z0-9.\\-]+)(?::(\\d{1,5}))?$").matchEntire(text)
        if (m == null) {
            Toast.makeText(this, "Adreça no vàlida", Toast.LENGTH_SHORT).show()
            return
        }
        join(m.groupValues[1], m.groupValues[2].ifEmpty { "8787" }.toInt())
    }

    // ---------------------------------------------------------------- Espectador (WebView)

    @SuppressLint("SetJavaScriptEnabled")
    private fun join(ip: String, port: Int) {
        if (webView != null) return
        joinedIp = ip
        joinedPort = port

        val wv = WebView(this)
        webView = wv
        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // La pàgina és https (origen intern de l'app) i es connecta a ws:// de la xarxa local
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            allowFileAccess = false
            allowContentAccess = false
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)

            // Aquest WebView només pot mostrar la pàgina inclosa a l'app
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.host != "appassets.androidplatform.net"

            // Pàgina d'error pròpia, en català, amb «Torna-ho a provar»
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

            /**
             * El procés del WebView ha mort: abans l'app es tancava o el visor quedava en negre. Es descarta el
             * WebView mort i es torna a obrir el visor a la mateixa partida (o es torna a la llista).
             */
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                val ip = joinedIp
                val port = joinedPort
                runOnUiThread {
                    if (webView === view) {
                        root.removeView(view)
                        view.destroy()
                        webView = null
                    }
                    if (!RenderGuard.allowRecovery(this@ViewerActivity)) {
                        // Mor en bucle: no s'hi torna a recrear indefinidament
                        Toast.makeText(this@ViewerActivity, R.string.error_render_loop, Toast.LENGTH_LONG).show()
                        leaveViewer()
                        return@runOnUiThread
                    }
                    Toast.makeText(this@ViewerActivity, R.string.error_render_gone, Toast.LENGTH_LONG).show()
                    if (ip != null) join(ip, port) else leaveViewer()
                }
                return true
            }

            /** La pàgina ha carregat bé: una mort esporàdica anterior ja no compta per al límit. */
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                RenderGuard.steady(this@ViewerActivity)
            }
        }

        val url = Uri.parse("https://appassets.androidplatform.net/assets/relay-viewer.html").buildUpon()
            .appendQueryParameter("host", "$ip:$port")
            .appendQueryParameter("auto", "1")
            .appendQueryParameter("padonly", if (padOnlyBox.isChecked) "1" else "0")
            .appendQueryParameter("name", deviceName ?: Build.MODEL ?: "Android")
            .build().toString()

        listScreen.visibility = android.view.View.GONE
        root.addView(wv, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        wv.loadUrl(url)
    }

    private fun leaveViewer() {
        if (directJoin) {
            finish() // torna a la pantalla d'inici
            return
        }
        webView?.let {
            root.removeView(it)
            it.destroy()
        }
        webView = null
        window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowInsetsControllerCompat(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        listScreen.visibility = android.view.View.VISIBLE
        scan()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView != null) leaveViewer() else super.onBackPressed()
    }

    /** Tecla de menú / ajustos / info del comandament de la tele: obre el menú del visor (⚙ 🎮 ✖). */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val wv = webView
        if (wv != null && (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_SETTINGS || keyCode == KeyEvent.KEYCODE_INFO)) {
            wv.evaluateJavascript("window.__xcatMenu && window.__xcatMenu()", null)
            return true
        }

        return super.onKeyDown(keyCode, event)
    }

    override fun onPause() { super.onPause(); webView?.onPause(); wifiKeeper.release() }
    override fun onResume() { super.onResume(); webView?.onResume(); wifiKeeper.acquire() }
    override fun onDestroy() { wifiKeeper.release(); webView?.destroy(); super.onDestroy() }
}
