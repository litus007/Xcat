package cat.xcloud

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build

/**
 * Manté la Wi-Fi en mode d'alt rendiment mentre l'app és visible. Sense això Android adorm la ràdio Wi-Fi
 * amb la pantalla activa però sense trànsit, i el repetidor (vídeo cap als espectadors i mandos de tornada)
 * va a batzegades o perd la connexió.
 */
class WifiKeeper(context: Context) {
    private val appContext = context.applicationContext
    private var lock: WifiManager.WifiLock? = null

    fun acquire() {
        try {
            if (lock == null) {
                val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                @Suppress("DEPRECATION")
                val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
                lock = wifi.createWifiLock(mode, "xcloud-catala").apply { setReferenceCounted(false) }
            }
            if (lock?.isHeld == false) lock?.acquire()
        } catch (e: Exception) {
            // sense permís o sense Wi-Fi: l'app funciona igualment
        }
    }

    fun release() {
        try {
            if (lock?.isHeld == true) lock?.release()
        } catch (e: Exception) {
        }
    }
}
