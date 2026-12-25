package cat.xcloud

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.app.Activity
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * Embolcall mínim d'xbox.com/play: carrega la pàgina en un WebView i hi injecta
 * l'script "xCloud Català" abans que s'executi cap codi de la pàgina.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var pendingMicRequest: PermissionRequest? = null
    private var bridge: AppBridge? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    /**
     * Salt automàtic a la pàgina de codi ja gastat en aquesta sessió tancada. Es torna a armar només quan es
     * detecta sessió ([signedIn], avisada per `consoles-probe.js`), no a cada navegació: així «Enrere» no hi torna
     * a caure i el login normal continua disponible si el codi caduca o l'usuari el deixa estar.
     */
    @Volatile
    private var deviceCodeAttempted = false
    /**
     * Aquesta activitat és l'inici de sessió amb codi (des del botó «Inicia sessió des del mòbil» o pel salt automàtic
     * de la tele). Quan la sessió queda oberta i la sonda ha desat la llista, la tele torna sola a la pantalla d'inici
     * amb el panell «Les meves consoles» ([consolesSaved]).
     */
    @Volatile
    private var codeLoginFlow = false
    /** La tornada a la pantalla d'inici ja s'ha fet: un sol cop per activitat. */
    @Volatile
    private var loginReturned = false
    /** La sonda ha vist testimoni de sessió en aquesta activitat. */
    @Volatile
    private var sessionSeen = false
    /**
     * En el flux de codi, la web ja ha sortit de les pàgines d'autenticació (la sessió s'ha completat encara que la
     * sonda no ho pugui confirmar). Serveix per tornar a la pantalla d'inici i perquè «Enrere» no torni al login.
     */
    @Volatile
    private var pastLogin = false
    /** La tornada a l'inici ja té un temporitzador en marxa. */
    private var returnScheduled = false
    /** URL de la pàgina actual: serveix per saber si s'està jugant (pàgina de llançament de consola). */
    private var currentUrl = ""
    /**
     * URL que ha fallat i que s'està mostrant a la pàgina d'error pròpia (null si no s'hi és). Mentre hi és, no
     * s'hi injecten les sondes ni s'hi fa cap salt; navegar a una altra adreça el neteja ([errorShown] es manté),
     * així la pàgina d'error no bloqueja les sondes per sempre.
     */
    private var errorUrl: String? = null
    private val errorShown: Boolean get() = errorUrl != null
    /** S'està tancant la partida per sortir de l'app: no s'ha de repetir. */
    private var quittingStream = false
    private val ui = Handler(Looper.getMainLooper())
    private val wifiKeeper by lazy { WifiKeeper(this) }

    // Capa visual pròpia que tapa la web oficial mentre l'app fa les gestions (llançament de consola/joc)
    private var cover: WebView? = null
    private var coverReady = false
    private var coverData: CoverData? = null
    private var coverShown = false
    private var managedLaunch = false
    private var refreshFlow = false
    /** S'està actualitzant el catàleg de jocs amb la capa pròpia (mode «catalog»). */
    private var catalogFlow = false
    /** «Torna a l'inici» torna a la graella de jocs (true) o al panell de consoles (false). */
    private var homeGames = false
    private var launchUrl = ""
    private var streamPlaying = false
    private var launchTimeout: Runnable? = null

    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        fileCallback?.onReceiveValue(if (result.resultCode == Activity.RESULT_OK) uris else null)
        fileCallback = null
    }

    companion object {
        const val CLOUD_URL = "https://www.xbox.com/play"
        const val CONSOLES_URL = "https://www.xbox.com/play/consoles"
        /** Web nova (play.xbox.com): la portada i el joc remot. */
        const val NEW_CLOUD_URL = "https://play.xbox.com/"
        const val NEW_CONSOLES_URL = "https://play.xbox.com/remoteplay"
        /**
         * Inici de sessió amb codi (pàgina oficial d'Xbox per a tele): mostra un codi i un QR de `www.xbox.com/tvsetup`
         * i la sessió s'aprova des del mòbil. Microsoft hi enllaça des de `xbox.com/<locale>/play/login/deviceCode`.
         */
        const val DEVICE_CODE_URL = "https://play.xbox.com/auth/device-code"
        /** Estat desat en recrear l'activitat (rotació, pèrdua de memòria). */
        private const val STATE_DEVICE_CODE = "deviceCodeAttempted"
        private const val STATE_STREAM_PLAYING = "streamPlaying"
        /** Etiqueta dels missatges al logcat: `adb logcat -s xCloudCatala`. */
        const val TAG = "xCloudCatala"
        /** Orígens on s'injecta l'script (web clàssica i web nova d'xCloud). */
        private val SCRIPT_ORIGINS = setOf("https://www.xbox.com", "https://play.xbox.com")
        /** Preferència on es recorda quina versió de WebView massa antiga ja s'ha avisat. */
        private const val PREF_WEBVIEW_WARNED = "webview_warned"
        /**
         * Versió mínima del WebView del sistema per reproduir el vídeo de la consola a la tele. El flux arriba per
         * WebRTC amb H.264; els WebView antics (Chromium < 79) no el decodifiquen i la partida s'atura al primer
         * fotograma amb un error. Es recomana una versió recent, no només el mínim.
         */
        private const val MIN_TV_WEBVIEW = 120
        /** `serverId` que retorna xHome per a cada consola. */
        const val SERVER_ID = "^[A-Za-z0-9_\\-]{1,64}$"
        /** Temps màxim que la capa de connexió espera el vídeo abans de donar la connexió per fallida. */
        private const val LAUNCH_TIMEOUT_MS = 45000L
        private const val REFRESH_TIMEOUT_MS = 30000L
        private const val CATALOG_TIMEOUT_MS = 30000L
        /** `slug` i `productId` d'un joc del Núvol: la partida és `/play/launch/<slug>/<productId>`. */
        const val GAME_SLUG = "^[a-z0-9-]{1,64}$"
        const val GAME_ID = "^[A-Za-z0-9]{1,32}$"
    }

    /** Web triada a la pantalla d'inici: «classic» (xbox.com/play) o «new» (play.xbox.com). */
    private fun newWeb(): Boolean =
        getSharedPreferences("xcat", MODE_PRIVATE).getString("webmode", "classic") == "new"
    private fun cloudUrlNow() = if (newWeb()) NEW_CLOUD_URL else CLOUD_URL
    private fun consolesUrlNow() = if (newWeb()) NEW_CONSOLES_URL else CONSOLES_URL
    private fun consoleUrl(serverId: String) = "${consolesUrlNow()}/launch/$serverId"
    private fun gameUrl(slug: String, productId: String) =
        "${cloudUrlNow().trimEnd('/')}/launch/$slug/$productId"

    // Dominis que es poden obrir dins l'app (inici de sessió de Microsoft inclòs)
    private val allowedHosts = listOf(
        "xbox.com", "xboxlive.com", "microsoft.com", "live.com",
        "microsoftonline.com", "msauth.net", "msftauth.net", "office.com",
    )

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        // Permet inspeccionar la pàgina des de l'ordinador (chrome://inspect) per veure la consola real de l'app.
        // Només a les compilacions de debug: a l'APK que es distribueix no s'hi deixa la depuració oberta.
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        webView = WebView(this)
        // Contenidor: la web oficial va a sota i la capa visual pròpia (cover.html) es posa a sobre quan cal
        val root = FrameLayout(this)
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        hideSystemBars()

        // A la tele, el WebView del sistema és qui decodifica el vídeo de la consola: si és massa antic, cal avisar
        warnIfOldWebView()

        // La sessió de Microsoft viu en galetes. El WebView les rebutja si són de tercers des d'Android 5 (i el login
        // d'Xbox en fa servir), i no les escriu al disc si l'activitat es tanca de seguida: sense això, en tornar a
        // l'app la tele torna a demanar el login i el núvol surt sense usuari.
        acceptCookies()

        // Android 13+: sense aquest permís no es veu la notificació del servei del relé (el servei funciona igualment)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2)
        }

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // ws://127.0.0.1 (ratolí i relé locals) des de la pàgina https: el mode de compatibilitat l'accepta
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = userAgentString.replace("; wv", "").replace(Regex("Version/\\S+\\s"), "")
        }

        // Pont amb l'app: ratolí/teclat natius, captures, vibració, dreceres...
        webView.isFocusable = true
        webView.isFocusableInTouchMode = true
        bridge = AppBridge(this, webView).also { b ->
            webView.addJavascriptInterface(b, "AppInterface")
            webView.setOnCapturedPointerListener { _, event -> b.onCapturedPointer(event); true }
        }

        val script = loadUserScript()
        if (script == null) {
            Toast.makeText(this, R.string.script_missing, Toast.LENGTH_LONG).show()
        } else if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            // Primer les adaptacions de tele (l'script les llegeix només arrencar), després l'script. Els scripts
            // de document-start s'executen en l'ordre en què s'afegeixen.
            if (UiKit.isTv(this)) {
                WebViewCompat.addDocumentStartJavaScript(webView, tvDefaultsScript(), SCRIPT_ORIGINS)
            }
            // Injecció abans de qualsevol codi de la pàgina (equivalent a @run-at document-start)
            WebViewCompat.addDocumentStartJavaScript(webView, script, SCRIPT_ORIGINS)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val host = request.url.host ?: return true
                if (allowedHosts.any { host == it || host.endsWith(".$it") }) {
                    // Es torna a navegar de debò: si s'hi veia la pàgina d'error, ja no
                    errorUrl = null
                    return false
                }
                // La resta d'enllaços s'obren al navegador del sistema
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                currentUrl = url
                // Una altra adreça vol dir que la pàgina d'error ja no es mostra: les sondes hi tornen
                if (errorUrl != null && url != errorUrl) errorUrl = null
                // Durant un llançament directe la web oficial no es veu mai: es queda tapada per la capa pròpia.
                // Si la navegació surt de la pàgina de la partida (llista de consoles, login…), és un error i es diu.
                if ((managedLaunch || refreshFlow || catalogFlow) && !streamPlaying && !quittingStream) {
                    setCoverVisible(true)
                    val host = try { Uri.parse(url).host ?: "" } catch (e: Exception) { "" }
                    if (managedLaunch && isXboxHost(host) && !url.contains("/launch/")) {
                        showCoverError("No s'ha pogut connectar",
                            "Xbox ha tornat a la llista de consoles en lloc d'obrir la partida. Comprova que la consola està encesa (o en espera) i que el joc remot està activat.")
                    } else if (host.isNotEmpty() && !isXboxHost(host) &&
                        (isHost(host, "login.live.com") || isHost(host, "login.microsoftonline.com") ||
                            isHost(host, "msauth.net") || isHost(host, "msftauth.net"))) {
                        showCoverError("Cal iniciar sessió",
                            "Torna a l'inici i inicia sessió des del mòbil amb el codi, o obre la web d'Xbox des del panell de les consoles.")
                    }
                }
                maybeUseDeviceCode(view, url)
                if (codeLoginFlow) noteLoginProgress(url)
            }

            // Aprofita la sessió d'xbox.com per desar la llista de consoles de la pantalla d'inici
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                // La pàgina ha carregat bé: una mort esporàdica anterior ja no compta per al límit
                RenderGuard.steady(this@MainActivity)
                // La pàgina d'error pròpia no és xbox.com: les sondes no hi tenen res a fer
                if (errorShown) return
                val host = try { Uri.parse(url).host ?: "" } catch (e: Exception) { "" }
                if (!isHost(host, "xbox.com")) return
                // La sonda llegeix el testimoni GSSV: si n'hi ha, rearma el salt al codi (AppBridge.onSignedIn) i
                // actualitza la llista de consoles. A la pàgina de codi no s'hi passa: un testimoni vell dels que
                // hi queden rearmaria el salt i tornaria a fer codi → login → codi.
                if (url.startsWith(DEVICE_CODE_URL)) return
                // Mentre es juga no es consulta xHome: la sonda no hi fa res i cada consulta és un inici de sessió
                // més a la consola (és el que fa que en surtin de repetides i que el mando agafi un número nou).
                if (isPlayingPage(url)) return
                loadConsolesProbe()?.let { script -> view.evaluateJavascript(script, null) }
                loadCatalogProbe()?.let { script -> view.evaluateJavascript(script, null) }
            }

            /**
             * Pàgina d'error pròpia, en català: el WebView només mostrava la pàgina grisa de Chromium («No s'ha pogut
             * accedir al lloc web»), sense cap manera de tornar-ho a provar des del comandament.
             */
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                super.onReceivedError(view, request, error)
                if (!request.isForMainFrame) return
                Log.i(TAG, "Error de xarxa ${error.errorCode} (${error.description}) a ${request.url}")
                errorUrl = request.url.toString()
                if ((managedLaunch || refreshFlow || catalogFlow) && !streamPlaying) {
                    if (catalogFlow) finishCatalogFlow()
                    else showCoverError(errorTitle(),
                        "Error de xarxa (${error.errorCode}). Comprova la connexió a internet" +
                            if (refreshFlow) "." else " i que la consola està encesa (o en espera).")
                    return
                }
                ErrorPage.show(view, request.url.toString())
            }

            /** Error del servidor (5xx) a la pàgina: el WebView també queda en blanc. */
            override fun onReceivedHttpError(
                view: WebView, request: WebResourceRequest, response: WebResourceResponse,
            ) {
                super.onReceivedHttpError(view, request, response)
                if (!request.isForMainFrame || response.statusCode < 500) return
                Log.i(TAG, "Error HTTP ${response.statusCode} a ${request.url}")
                errorUrl = request.url.toString()
                if ((managedLaunch || refreshFlow || catalogFlow) && !streamPlaying) {
                    if (catalogFlow) finishCatalogFlow()
                    else showCoverError(errorTitle(),
                        "Xbox ha respost amb un error ($response.statusCode). Torna-ho a provar d'aquí una estona.")
                    return
                }
                ErrorPage.show(view, request.url.toString())
            }

            /**
             * El procés de render del WebView ha mort (memòria baixa, error de Chromium…). Sense això l'app es
             * tancava de cop: es recrea l'activitat i l'estat es restaura, així que la pàgina torna a obrir-se.
             */
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.i(TAG, "Procés de render del WebView mort (error=${detail.didCrash()})")
                errorUrl = null
                if (!RenderGuard.allowRecovery(this@MainActivity)) {
                    // Mor en bucle: no es recrea l'activitat un cop rere l'altre
                    Toast.makeText(this@MainActivity, R.string.error_render_loop, Toast.LENGTH_LONG).show()
                    ui.post { if (!isFinishing && !isDestroyed) finish() }
                    return true
                }
                Toast.makeText(this@MainActivity, R.string.error_render_gone, Toast.LENGTH_LONG).show()
                ui.post { if (!isFinishing && !isDestroyed) recreate() }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            // La consola de la pàgina va al logcat (`adb logcat -s xCloudCatala`): és l'única manera de veure-hi
            // per què falla una partida a la tele.
            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                Log.i(TAG, "JS ${msg.messageLevel()} · ${msg.message()} (${msg.sourceId()}:${msg.lineNumber()})")
                return false
            }

            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    fileChooser.launch(params.createIntent())
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.resources)
                    } else {
                        pendingMicRequest = request
                        ActivityCompat.requestPermissions(this@MainActivity, arrayOf(Manifest.permission.RECORD_AUDIO), 1)
                    }
                }
            }
        }

        // La pantalla d'inici tria el destí: núvol (Game Pass), un joc del núvol, les consoles vinculades o una consola concreta
        val serverId = intent?.getStringExtra("consoleId")?.takeIf { Regex(SERVER_ID).matches(it) }
        val gameSlug = intent?.getStringExtra("gameSlug")?.takeIf { Regex(GAME_SLUG).matches(it) }
        val gameId = intent?.getStringExtra("productId")?.takeIf { Regex(GAME_ID).matches(it) }
        val mode = intent?.getStringExtra("mode")
        val url = intent?.data?.toString()?.takeIf { it.startsWith("https://www.xbox.com/") || it.startsWith("https://play.xbox.com/") }
            ?: if (serverId != null) consoleUrl(serverId)
            else if (gameSlug != null && gameId != null) gameUrl(gameSlug, gameId)
            else when (mode) {
                "consoles", "refresh" -> consolesUrlNow()
                "login" -> DEVICE_CODE_URL
                else -> cloudUrlNow()
            }
        // Llançament directe d'una consola o d'un joc (o actualització de l'estat de les consoles o del catàleg): la
        // capa visual pròpia tapa la web oficial mentre aquesta fa la gestió. En un llançament només es retira quan
        // l'script avisa que el vídeo ja es reprodueix.
        managedLaunch = serverId != null || (gameSlug != null && gameId != null)
        refreshFlow = mode == "refresh"
        catalogFlow = mode == "catalog"
        homeGames = (gameSlug != null && gameId != null) || catalogFlow
        launchUrl = url
        if (managedLaunch || refreshFlow || catalogFlow) {
            // Recreada (rotació, memòria) amb la partida ja en marxa: no es torna a tapar
            streamPlaying = managedLaunch && savedInstanceState?.getBoolean(STATE_STREAM_PLAYING) == true
            if (!streamPlaying) {
                showCoverConnecting()
            }
        }
        // El salt ja gastat sobreviu a la recreació: en restaurar la mateixa pàgina de login (on l'usuari era
        // després de «Enrere») no hi ha de tornar a saltar.
        deviceCodeAttempted = savedInstanceState != null && savedInstanceState.getBoolean(STATE_DEVICE_CODE)
        // Recreada sobre la pàgina de codi (memòria, rotació): el flux continua obert
        codeLoginFlow = mode == "login" || deviceCodeAttempted
        // restoreState retorna null si no hi havia cap estat desat (p. ex. el procés ha mort sense que
        // onSaveInstanceState s'hagi executat): sense el fallback, la pantalla quedava en blanc.
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(url)
        }

        // «Enrere» (botó de l'app i fletxa del comandament): amb el dispatcher modern, com a la pantalla d'inici
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { handleBack() }
        })
    }

    /**
     * A la tele, quan la web demana iniciar sessió es passa a la pàgina de codi: la tele mostra el codi i el QR, i
     * l'usuari inicia sessió des del mòbil (o des del PC) sense teclejar res amb el comandament.
     *
     * És **un sol intent per sessió tancada** ([deviceCodeAttempted]): si el codi caduca o l'usuari en surt amb
     * «Enrere», es queda al login normal de Microsoft i no torna a saltar. L'intent es rearma quan la sessió s'inicia.
     */
    private fun maybeUseDeviceCode(view: WebView, url: String) {
        // En un llançament o una actualització gestionats, una redirecció al login és un error de la capa pròpia
        if (managedLaunch || refreshFlow || catalogFlow) return
        if (!UiKit.isTv(this) || errorShown || deviceCodeAttempted || sessionSeen || pastLogin) return
        // La pàgina de codi no es recarrega a si mateixa (seria un bucle de càrregues)
        if (url.startsWith(DEVICE_CODE_URL)) return

        val uri = try { Uri.parse(url) } catch (e: Exception) { return }
        val host = uri.host ?: return
        val path = uri.path ?: ""

        // Formulari de Microsoft i pantalles d'autenticació d'Xbox. Només les de login: les rutes de retorn
        // (`/auth/callback`...) es deixen passar.
        val microsoftLogin = isHost(host, "login.live.com") || isHost(host, "login.microsoftonline.com")
        val xboxAuth = isHost(host, "xbox.com") &&
            (path.contains("signin", true) || path.contains("login", true) || path.contains("device-code", true))
        if (!microsoftLogin && !xboxAuth) return

        codeLoginFlow = true
        deviceCodeAttempted = true
        view.loadUrl(DEVICE_CODE_URL)
    }

    private fun isHost(host: String, domain: String) = host == domain || host.endsWith(".$domain")

    /** Pàgina de llançament d'una consola (la partida en marxa). */
    private fun isPlayingPage(url: String) = url.contains("/launch/")

    /**
     * El vídeo de la consola arriba per WebRTC amb H.264 i el decodifica el WebView del sistema. Amb un WebView antic
     * (Chromium < 79) la partida es veu un fotograma i s'atura amb un error, i no hi ha res a fer des de l'app: cal
     * actualitzar «Android System WebView» des de la Play Store. A la tele s'avisa amb la versió que hi ha instal·lada.
     */
    private fun warnIfOldWebView() {
        if (!UiKit.isTv(this)) return

        val pkg = try { WebViewCompat.getCurrentWebViewPackage(this) } catch (e: Exception) { null } ?: return
        val version = pkg.versionName ?: return
        Log.i(TAG, "WebView: ${pkg.packageName} $version")

        val major = version.substringBefore('.').toIntOrNull() ?: return
        if (major >= MIN_TV_WEBVIEW) return

        // Un sol avís per versió: si ja s'ha avisat d'aquesta mateixa versió, no es torna a molestar a cada arrencada.
        val prefs = getSharedPreferences("xcat", MODE_PRIVATE)
        if (prefs.getString(PREF_WEBVIEW_WARNED, null) == version) return
        prefs.edit().putString(PREF_WEBVIEW_WARNED, version).apply()

        AlertDialog.Builder(this)
            .setTitle(R.string.webview_old_title)
            .setMessage(getString(R.string.webview_old_message, version))
            .setPositiveButton(R.string.webview_old_update) { _, _ ->
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.webview")))
                } catch (e: Exception) {
                    Toast.makeText(this, R.string.webview_old_no_store, Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /**
     * Adaptacions per a tele que es passen a l'script abans que arrenqui. Dues coses:
     *
     * 1. `BX_FLAGS.DeviceInfo.deviceType = "android-tv"` (només si no hi és): activa a l'script el que ja fa per a
     *    tele (interfície amb comandament, sense mando tàctil, vídeo sempre visible…) i fa que el seu perfil
     *    d'agent d'usuari per defecte sigui el de tele, com recomana el projecte original.
     * 2. Qualitat i taxa de bits de tele: 720p i 8 Mb/s per al núvol i per al joc remot, només si la clau no existeix
     *    a les preferències de l'script (`localStorage`); el que l'usuari hagi triat al seu menú no es toca mai.
     */
    private fun tvDefaultsScript(): String = """
        (function () {
          var flags = window.BX_FLAGS = window.BX_FLAGS || {};
          flags.DeviceInfo = flags.DeviceInfo || {};
          flags.DeviceInfo.deviceType = flags.DeviceInfo.deviceType || "android-tv";

          try {
            var KEY = "BetterXcloud";
            var prefs = JSON.parse(localStorage.getItem(KEY) || "{}");
            if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) prefs = {};
            function setDefault(key, value) { if (!(key in prefs)) prefs[key] = value; }
            setDefault("stream.video.resolution", "720p");
            setDefault("stream.video.maxBitrate", 8000000);
            setDefault("xhome.video.resolution", "720p");
            localStorage.setItem(KEY, JSON.stringify(prefs));
          } catch (e) {}
        })();
    """.trimIndent()

    /**
     * Sessió detectada a la pàgina ([AppBridge.onSignedIn]): el codi des del mòbil torna a estar disponible per a
     * la propera sessió tancada.
     */
    fun signedIn() {
        deviceCodeAttempted = false
        if (!codeLoginFlow) return
        sessionSeen = true
        // Xarxa de seguretat: si la consulta a xHome no arriba a desar la llista, es torna igualment a l'inici
        scheduleReturnHome(8000)
    }

    /**
     * La sessió de Microsoft viu en galetes: cal acceptar-les (també les de tercers, que el WebView bloqueja per
     * defecte) i desar-les al disc abans de tancar l'activitat, o la propera pantalla torna a demanar el login.
     */
    private fun acceptCookies() {
        try {
            CookieManager.getInstance().apply {
                setAcceptCookie(true)
                setAcceptThirdPartyCookies(webView, true)
            }
        } catch (e: Exception) {
            // si el WebView no ho admet, es queda el comportament per defecte
        }
    }

    private fun flushCookies() {
        try { CookieManager.getInstance().flush() } catch (e: Exception) {}
    }

    /**
     * En el flux de codi, arribar a una pàgina normal d'xbox.com vol dir que s'ha sortit de les d'autenticació: la
     * sessió s'ha completat encara que la sonda no trobi el testimoni o xHome falli.
     */
    private fun noteLoginProgress(url: String) {
        if (pastLogin) return
        val uri = try { Uri.parse(url) } catch (e: Exception) { return }
        val host = uri.host ?: return
        val path = uri.path ?: ""
        val authenticating = url.startsWith(DEVICE_CODE_URL) ||
            isHost(host, "login.live.com") || isHost(host, "login.microsoftonline.com") ||
            (isHost(host, "xbox.com") && (path.contains("signin", true) || path.contains("login", true)))
        if (authenticating || !isHost(host, "xbox.com")) return
        pastLogin = true
        scheduleReturnHome(12000)
    }

    /** Torna a la pantalla d'inici passat un temps, si abans no hi ha tornat [consolesSaved]. */
    private fun scheduleReturnHome(delayMs: Long) {
        ui.post {
            if (returnScheduled || loginReturned) return@post
            returnScheduled = true
            ui.postDelayed({ returnHome() }, delayMs)
        }
    }

    /**
     * Tanca la web i obre la pantalla d'inici amb el panell «Les meves consoles» obert (o la graella de jocs, si
     * `games`). Un sol cop per activitat.
     */
    private fun returnHome(games: Boolean = false) {
        if ((!codeLoginFlow && !refreshFlow && !catalogFlow) || loginReturned) return
        loginReturned = true
        flushCookies()
        startActivity(
            Intent(this, StartWebActivity::class.java)
                .putExtra("consoles", !games)
                .putExtra("games", games)
        )
        finish()
    }

    /**
     * La sonda ha desat la llista de consoles ([AppBridge.saveConsoles]) i, si la sessió s'ha iniciat amb codi, la tele
     * torna sola a la pantalla d'inici amb el panell «Les meves consoles», que ja llegeix la llista de la sessió nova.
     *
     * Es fa aquí i no a [signedIn] perquè el testimoni es detecta abans que acabi la consulta a xHome: tancar la pàgina
     * abans deixaria el panell amb la llista vella. És d'un sol cop per activitat ([loginReturned]) i la pantalla d'inici
     * és un asset local (la sonda no s'hi injecta), així que no pot encadenar-se amb la pàgina de codi.
     */
    fun consolesSaved() {
        if (refreshFlow && !loginReturned) {
            runOnUiThread { returnHome() }
            return
        }
        if (!codeLoginFlow || loginReturned) return
        runOnUiThread { returnHome() }
    }

    /** El catàleg s'ha desat ([AppBridge.saveCatalog]): si s'estava actualitzant, es torna a la graella de jocs. */
    fun catalogSaved() {
        if (!catalogFlow || loginReturned) return
        runOnUiThread { returnHome(games = true) }
    }

    /** Hi ha algun catàleg desat (per tornar-hi si la lectura nova no arriba a temps). */
    private fun hasCatalog(): Boolean =
        (getSharedPreferences("xcat", MODE_PRIVATE).getString("catalog", "[]") ?: "[]").trim().length > 4

    /**
     * L'script de l'APK (assets/xcloud-catala.user.js). Per fer proves sense recompilar l'APK, si existeix
     * `Android/data/cat.xcloud/files/xcloud-catala.user.js` (carpeta de l'app, visible des de l'explorador de fitxers
     * o per USB) té prioritat i s'avisa amb un missatge.
     */
    private fun loadUserScript(): String? {
        try {
            val external = java.io.File(getExternalFilesDir(null), "xcloud-catala.user.js")
            if (external.isFile && external.length() > 0) {
                Toast.makeText(this, "Script extern carregat (" + external.length() / 1024 + " KB)", Toast.LENGTH_LONG).show()
                return external.readText()
            }
        } catch (e: Exception) {
            // si no es pot llegir, es fa servir el de l'APK
        }

        return try {
            assets.open("xcloud-catala.user.js").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            null
        }
    }

    /** Sonda de consoles (assets/consoles-probe.js): llegeix el testimoni GSSV i desa nom i estat de les consoles. */
    private fun loadConsolesProbe(): String? = try {
        assets.open("consoles-probe.js").bufferedReader().use { it.readText() }
    } catch (e: Exception) {
        null
    }

    /** Sonda del catàleg (assets/catalog-probe.js): desa els jocs de la portada per a la graella de la pantalla d'inici. */
    private fun loadCatalogProbe(): String? = try {
        assets.open("catalog-probe.js").bufferedReader().use { it.readText() }
    } catch (e: Exception) {
        null
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 1) return   // el micròfon és el codi 1; el de notificacions no cal tractar-lo
        val request = pendingMicRequest ?: return
        pendingMicRequest = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.resources)
        } else {
            request.deny()
            Toast.makeText(this, R.string.mic_denied, Toast.LENGTH_LONG).show()
        }
    }

    private fun hideSystemBars() {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
        outState.putBoolean(STATE_DEVICE_CODE, deviceCodeAttempted)
        outState.putBoolean(STATE_STREAM_PLAYING, streamPlaying)
    }

    /**
     * «Enrere» del botó i de la fletxa del comandament. S'enllaça a l'[onCreate] amb l'[OnBackPressedDispatcher];
     * abans es feia amb `onBackPressed`, que està descontinuat i es podia saltar.
     */
    private fun handleBack() {
        // En el flux de codi, un cop la sessió ja és oberta, «Enrere» va a la pantalla d'inici de l'app: abans
        // recorre l'historial del login i tornava a la pantalla d'iniciar sessió.
        if (codeLoginFlow && (sessionSeen || pastLogin) && !loginReturned) {
            returnHome()
            return
        }

        // Amb la capa de connexió posada (encara no es juga), «Enrere» torna a la pantalla d'inici de l'app
        if ((managedLaunch || refreshFlow || catalogFlow) && coverShown && !streamPlaying) {
            goHomeFromCover(homeGames)
            return
        }

        if (webView.canGoBack()) {
            // «Enrere» sempre surt de la pàgina de codi: el salt automàtic ja s'ha gastat, així que tornar a la
            // pantalla de login no hi torna a caure i es pot iniciar sessió a mà si es vol.
            webView.goBack()
            return
        }

        // Amb una partida en marxa, primer es deixa la partida a la web i després es tanca l'app: si es mata la pàgina
        // de cop, la consola es queda amb la sessió oberta i cada arrencada en deixa una de nova (i el mando agafa un
        // número de jugador diferent cada cop).
        if (isPlayingPage(currentUrl)) {
            quitStreamThenFinish()
            return
        }

        // A l'arrel de la web, «Enrere» torna a la pantalla de les tres opcions (abans tancava l'app). Si és el flux
        // d'iniciar sessió, s'obre amb «Les meves consoles»: és la xarxa de seguretat si la tornada automàtica no hi és
        // (p. ex. la consulta a xHome ha fallat i la sonda no ha pogut desar la llista).
        startActivity(
            Intent(this, StartWebActivity::class.java).putExtra("consoles", codeLoginFlow)
        )
        finish()
    }

    /**
     * Deixa la partida des de la mateixa web (torna a la pàgina de consoles, que tanca la connexió amb la consola) i
     * tanca l'app un moment després, perquè la pàgina tingui temps de desconnectar abans que es destrueixi el WebView.
     */
    private fun quitStreamThenFinish() {
        if (quittingStream) return
        quittingStream = true
        webView.loadUrl(consolesUrlNow())
        ui.postDelayed({ finish() }, 1200)
    }

    /** Tecla de menú / ajustos / info del comandament de la tele: obre els ajustos d'xCloud Català. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_SETTINGS || keyCode == KeyEvent.KEYCODE_INFO) {
            webView.evaluateJavascript("window.XCAT && window.XCAT.openSettings && window.XCAT.openSettings()", null)
            return true
        }

        return super.onKeyDown(keyCode, event)
    }

    override fun onPointerCaptureChanged(hasCapture: Boolean) {
        super.onPointerCaptureChanged(hasCapture)
        bridge?.onCaptureChanged(hasCapture)
    }

    override fun onPause() {
        super.onPause()
        // Aquí NO es pausa el WebView: els diàlegs de permisos (micròfon, notificacions) i altres finestres que
        // s'obren a sobre de l'activitat també fan onPause, i pausar-hi el WebView aturava el vídeo de la partida
        // (pantalla fosca amb el missatge de tocar la pantalla per continuar). Es pausa a [onStop].
        // Les galetes pendents s'escriuen al disc ara: si el procés mor després, la sessió ja hi és
        flushCookies()
    }

    override fun onStart() {
        super.onStart()
        webView.onResume()
        wifiKeeper.acquire()
    }

    override fun onStop() {
        super.onStop()
        // Si el relé està actiu, no pausejem el WebView ni alliberem la Wi-Fi:
        // el servei en primer pla manté el procés viu i els espectadors necessiten el stream.
        if (!RelayService.isRunning) {
            webView.onPause()
            wifiKeeper.release()
        }
    }

    // ---------------------------------------------------------------- Capa visual pròpia (amaga la web oficial)

    private data class CoverData(val mode: String, val title: String, val detail: String, val canRetry: Boolean)

    private fun isXboxHost(host: String) = isHost(host, "xbox.com")

    /** Crea (o torna) la capa visual pròpia: una pàgina nostra que tapa completament la web oficial. */
    private fun ensureCover(): WebView? {
        cover?.let { return it }
        val html = try {
            assets.open("cover.html").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            return null
        }

        val wv = WebView(this)
        wv.setBackgroundColor(0xFF061A0D.toInt())
        with(wv.settings) {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
        }
        wv.addJavascriptInterface(CoverBridge(), "XcatCover")
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                coverReady = true
                applyCover()
            }
        }
        (webView.parent as? FrameLayout)?.addView(
            wv,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        wv.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        cover = wv
        return wv
    }

    /** Botons de la capa visual (tornar-ho a provar / tornar a l'inici). */
    inner class CoverBridge {
        @JavascriptInterface
        fun retry() {
            ui.post { retryManagedLaunch() }
        }

        @JavascriptInterface
        fun home() {
            ui.post { goHomeFromCover(homeGames) }
        }
    }

    private fun connectTitle(): String = when {
        catalogFlow -> if (hasCatalog()) "Actualitzant el catàleg de jocs…" else "Preparant el catàleg de jocs…"
        refreshFlow -> "Actualitzant les consoles…"
        launchUrl.contains("/consoles/launch/") -> "Connectant amb la consola…"
        else -> "Obrint el joc…"
    }

    private fun connectDetail(): String = when {
        catalogFlow -> "La web d'Xbox està llegint el catàleg en segon pla. Tornaràs a la graella de jocs."
        refreshFlow -> "La web d'Xbox està fent la consulta en segon pla. Tornaràs al panell amb la llista nova."
        else -> "La web d'Xbox està fent la gestió en segon pla. La partida apareixerà aquí mateix."
    }

    private fun applyCover() {
        if (!coverReady) return
        val d = coverData ?: return
        val js = "window.__xcatCover && window.__xcatCover.set(" + JSONObject.quote(d.mode) + "," +
            JSONObject.quote(d.title) + "," + JSONObject.quote(d.detail) + "," + d.canRetry + ")"
        cover?.evaluateJavascript(js, null)
    }

    private fun setCover(data: CoverData) {
        coverData = data
        applyCover()
    }

    private fun errorTitle(): String = when {
        catalogFlow -> "No s'ha pogut llegir el catàleg"
        refreshFlow -> "No s'ha pogut actualitzar"
        else -> "No s'ha pogut connectar"
    }

    /** Posa o treu la capa pròpia; mentre és posada, la web oficial queda invisible a sota. */
    private fun setCoverVisible(show: Boolean) {
        coverShown = show
        cover?.visibility = if (show) View.VISIBLE else View.GONE
        if (show) cover?.bringToFront()
        webView.visibility = if (show) View.INVISIBLE else View.VISIBLE
        if (!show) webView.bringToFront()
    }

    /** Ensenya la capa pròpia i amaga completament la web oficial (a sota, fent la feina). */
    private fun showCoverConnecting() {
        ensureCover() ?: return
        setCoverVisible(true)
        setCover(CoverData("connecting", connectTitle(), connectDetail(), false))
        startLaunchWatchdog()
    }

    private fun showCoverError(title: String, detail: String) {
        ensureCover() ?: return
        cancelLaunchWatchdog()
        setCoverVisible(true)
        setCover(CoverData("error", title, detail, true))
    }

    private fun startLaunchWatchdog() {
        cancelLaunchWatchdog()
        val r = Runnable {
            if ((managedLaunch || refreshFlow || catalogFlow) && !streamPlaying) {
                if (catalogFlow) {
                    // Igual que al PC: si el catàleg no arriba a temps no és un error; es queda l'últim o la web oberta
                    finishCatalogFlow()
                } else {
                    showCoverError(errorTitle(),
                        if (refreshFlow) "Xbox no ha respost a temps. Comprova que estàs connectat a internet i torna-ho a provar."
                        else "La consola no ha respost a temps. Comprova que està encesa (o en espera) i que el joc remot està activat.")
                }
            }
        }
        launchTimeout = r
        ui.postDelayed(r, when {
            catalogFlow -> CATALOG_TIMEOUT_MS
            refreshFlow -> REFRESH_TIMEOUT_MS
            else -> LAUNCH_TIMEOUT_MS
        })
    }

    /** El catàleg no ha arribat a temps: es torna a la graella amb l'últim desat o es retira la capa (web oberta). */
    private fun finishCatalogFlow() {
        if (!catalogFlow) return
        cancelLaunchWatchdog()
        catalogFlow = false
        if (hasCatalog()) { goHomeFromCover(games = true); return }
        setCoverVisible(false)
    }

    private fun cancelLaunchWatchdog() {
        launchTimeout?.let { ui.removeCallbacks(it) }
        launchTimeout = null
    }

    /** Torna a carregar la partida (o l'actualització) sense ensenyar mai la web oficial. */
    private fun retryManagedLaunch() {
        if (!managedLaunch && !refreshFlow && !catalogFlow) return
        streamPlaying = false
        errorUrl = null
        showCoverConnecting()
        webView.loadUrl(launchUrl)
    }

    /** Torna a la pantalla d'inici de l'app (les meves consoles, la graella o les tres opcions). */
    private fun goHomeFromCover(games: Boolean = false) {
        cancelLaunchWatchdog()
        startActivity(
            Intent(this, StartWebActivity::class.java)
                .putExtra("consoles", !games)
                .putExtra("games", games)
        )
        finish()
    }

    /** L'script avisa (BxEventBus) que el vídeo ja es reprodueix: es retira la capa i es veu la partida. */
    fun onStreamPlaying() {
        runOnUiThread {
            if (!managedLaunch || streamPlaying) return@runOnUiThread
            streamPlaying = true
            cancelLaunchWatchdog()
            setCoverVisible(false)
        }
    }

    /** L'script avisa que la partida s'ha aturat: si passava jugant, es torna a tapar la web oficial. */
    fun onStreamStopped() {
        runOnUiThread {
            if (!managedLaunch) return@runOnUiThread
            val wasPlaying = streamPlaying
            streamPlaying = false
            if (wasPlaying && !quittingStream) {
                showCoverError("La partida s'ha aturat",
                    "La connexió amb la consola s'ha tancat. Pots tornar-ho a provar o tornar a l'inici.")
            }
        }
    }

    override fun onDestroy() {
        flushCookies()
        wifiKeeper.release()
        cancelLaunchWatchdog()
        bridge?.destroy()
        // bridge.destroy() ja atura RelayService
        cover?.destroy()
        cover = null
        webView.destroy()
        super.onDestroy()
    }
}
