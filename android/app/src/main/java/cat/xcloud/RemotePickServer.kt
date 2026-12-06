package cat.xcloud

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

/**
 * Comandament del mòbil del televisor.
 *
 * El televisor escolta a la xarxa local i serveix `assets/remote.html`: des del telèfon (qualsevol navegador) es
 * veu el catàleg de jocs desat i, en triar-ne un, el televisor l'obre (`/play/launch/<slug>/<productId>`).
 *
 * És HTTP i prou (no cal WebSocket): la pàgina del mòbil demana `/api/catalog` i envia `/api/pick`; totes dues
 * rutes exigeixen el PIN. L'estat de l'espera (i el joc triat) el llegeix només la pàgina de la tele, pel pont del
 * WebView ([status]), així que el PIN i les adreces no surten mai per la xarxa sense autenticar.
 * El PIN de 6 xifres es compara en temps constant; cinc errors des de la mateixa IP bloquegen 60 s.
 *
 * Només funciona a la mateixa Wi-Fi: no s'exposa res a Internet.
 */
class RemotePickServer(
    private val html: () -> ByteArray,
    private val catalog: () -> String,
) {
    companion object {
        private const val MAX_FAILURES = 5
        private const val LOCK_MS = 60_000L
        /** El mòbil compta com a connectat si ha demanat el catàleg fa menys d'això. */
        private const val SEEN_MS = 20_000L
        private const val MAX_BODY = 4096
        private val GAME_ID = Regex("^[A-Za-z0-9]{1,32}$")
        private val GAME_SLUG = Regex("^[a-z0-9-]{1,64}$")
    }

    private class Fail(var count: Int = 0, var until: Long = 0L)

    private var server: ServerSocket? = null
    private val random = SecureRandom()
    private val failures = ConcurrentHashMap<String, Fail>()   // ip -> intents i fins quan és bloquejada

    @Volatile var pin: String = ""
        private set
    @Volatile var port: Int = 0
        private set

    @Volatile private var lastSeen = 0L
    @Volatile private var deviceName = ""
    @Volatile private var picked: JSONObject? = null

    // ---------------------------------------------------------------- Cicle de vida

    @Synchronized
    fun start(preferredPort: Int = 8790): Int {
        if (server != null) return port
        pin = "%06d".format(random.nextInt(1_000_000))

        val socket = try { ServerSocket(preferredPort, 8) } catch (e: IOException) { ServerSocket(0, 8) }
        server = socket
        port = socket.localPort

        Thread({
            while (!socket.isClosed) {
                try {
                    val client = socket.accept()
                    Thread({ handle(client) }, "remote-conn").apply { isDaemon = true }.start()
                } catch (e: IOException) {
                    break
                }
            }
        }, "remote-accept").apply { isDaemon = true }.start()

        return port
    }

    @Synchronized
    fun stop() {
        try { server?.close() } catch (e: IOException) {}
        server = null
        port = 0
        pin = ""
        picked = null
        deviceName = ""
        lastSeen = 0
        failures.clear()
    }

    /** Adreces per les quals el mòbil pot obrir el comandament. */
    fun lanUrls(): List<String> {
        val urls = ArrayList<String>()
        try {
            for (nic in NetworkInterface.getNetworkInterfaces()) {
                if (!nic.isUp || nic.isLoopback) continue
                for (addr in nic.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) urls.add("http://${addr.hostAddress}:$port")
                }
            }
        } catch (e: Exception) {}
        return urls
    }

    /**
     * Estat que la mateixa aplicació llegeix pel pont del WebView (no per HTTP) per pintar l'espera i el joc triat.
     * No hi ha cap ruta HTTP per a això: el PIN i les adreces només surten pel pont o amb el PIN correcte.
     */
    fun status(): JSONObject {
        val game = picked
        val state = when {
            game != null -> "picked"
            System.currentTimeMillis() - lastSeen < SEEN_MS -> "paired"
            else -> "waiting"
        }
        val json = JSONObject().put("state", state).put("device", deviceName)
        game?.let { json.put("game", it) }
        return json
    }

    // ---------------------------------------------------------------- HTTP

    private fun readLine(input: BufferedInputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return null
            if (b == '\n'.code) return sb.toString().trimEnd('\r')
            sb.append(b.toChar())
            if (sb.length > 8192) return null
        }
    }

    private fun respond(socket: Socket, status: String, contentType: String?, body: ByteArray) {
        val out = socket.getOutputStream()
        val head = StringBuilder("HTTP/1.1 $status\r\nContent-Length: ${body.size}\r\nConnection: close\r\n")
        head.append("Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n")
        head.append("X-Frame-Options: DENY\r\n")
        if (contentType != null) head.append("Content-Type: $contentType\r\n")
        if (contentType?.startsWith("text/html") == true) {
            head.append("Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; ")
            head.append("img-src https: data:; connect-src 'self'\r\n")
        }
        head.append("\r\n")
        out.write(head.toString().toByteArray())
        out.write(body)
        out.flush()
    }

    private fun parseQuery(query: String): Map<String, String> {
        if (query.isEmpty()) return emptyMap()
        val map = HashMap<String, String>()
        for (part in query.split("&")) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            try {
                map[part.substring(0, idx)] = URLDecoder.decode(part.substring(idx + 1), "UTF-8")
            } catch (e: Exception) {}
        }
        return map
    }

    /** Comparació en temps constant i bloqueig per força bruta, com al relé. */
    private fun checkPin(socket: Socket, supplied: String?): Boolean {
        val ip = socket.inetAddress?.hostAddress ?: "?"
        val now = System.currentTimeMillis()
        val fail = failures[ip]
        if (fail != null && fail.count >= MAX_FAILURES && now < fail.until) {
            respond(socket, "429 Too Many Requests", null, ByteArray(0))
            return false
        }

        val ok = supplied != null && MessageDigest.isEqual(supplied.toByteArray(), pin.toByteArray())
        if (!ok) {
            val count = if (fail != null && now < fail.until) fail.count + 1 else 1
            failures[ip] = Fail(count, now + LOCK_MS)
            respond(socket, "401 Unauthorized", null, ByteArray(0))
            return false
        }

        failures.remove(ip)
        return true
    }

    private fun handle(socket: Socket) {
        try {
            socket.soTimeout = 6000
            val input = BufferedInputStream(socket.getInputStream())

            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 3) { respond(socket, "400 Bad Request", null, ByteArray(0)); return }

            val method = parts[0]
            val target = parts[1]
            val path = target.substringBefore('?')
            val query = parseQuery(target.substringAfter('?', ""))

            var contentLength = 0
            while (true) {
                val line = readLine(input) ?: return
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx <= 0) continue
                if (line.substring(0, idx).trim().equals("Content-Length", ignoreCase = true)) {
                    contentLength = line.substring(idx + 1).trim().toIntOrNull() ?: 0
                }
            }

            val body = if (contentLength > 0) {
                if (contentLength > MAX_BODY) { respond(socket, "413 Payload Too Large", null, ByteArray(0)); return }
                val buf = ByteArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val n = input.read(buf, read, contentLength - read)
                    if (n == -1) break
                    read += n
                }
                String(buf, 0, read, Charsets.UTF_8)
            } else ""

            when {
                method == "GET" && (path == "/" || path == "/index.html") ->
                    respond(socket, "200 OK", "text/html; charset=utf-8", html())

                method == "GET" && path == "/api/catalog" -> {
                    if (!checkPin(socket, query["pin"])) return
                    lastSeen = System.currentTimeMillis()
                    query["device"]?.let { if (it.isNotBlank()) deviceName = it.take(32) }
                    val games = try { JSONArray(catalog()) } catch (e: Exception) { JSONArray() }
                    respond(socket, "200 OK", "application/json",
                        JSONObject().put("games", games).toString().toByteArray())
                }

                method == "POST" && path == "/api/pick" -> {
                    val json = try { JSONObject(body) } catch (e: Exception) { null }
                    if (json == null) { respond(socket, "400 Bad Request", null, ByteArray(0)); return }
                    if (!checkPin(socket, json.optString("pin"))) return

                    val id = json.optString("id")
                    val slug = json.optString("slug")
                    if (!GAME_ID.matches(id) || !GAME_SLUG.matches(slug)) {
                        respond(socket, "400 Bad Request", null, ByteArray(0)); return
                    }

                    lastSeen = System.currentTimeMillis()
                    json.optString("device").takeIf { it.isNotBlank() }?.let { deviceName = it.take(32) }
                    picked = JSONObject().put("id", id).put("slug", slug)
                    respond(socket, "200 OK", "application/json", "{\"ok\":true}".toByteArray())
                }

                else -> respond(socket, "404 Not Found", null, ByteArray(0))
            }
        } catch (e: Exception) {
            // connexió tancada o error de protocol
        } finally {
            try { socket.close() } catch (e: IOException) {}
        }
    }
}
