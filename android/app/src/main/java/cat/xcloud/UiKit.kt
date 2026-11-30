package cat.xcloud

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.ColorUtils

/** Petits ajudants per construir les pantalles natives sense fitxers de disseny. */
object UiKit {
    fun dp(context: Context, value: Int) = (value * context.resources.displayMetrics.density).toInt()

    /** Google TV / Android TV: es juga amb comandament (botons i creueta), a diversos metres de la pantalla. */
    fun isTv(context: Context): Boolean {
        val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        return uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    }

    /** Escala de text: a la tele es llegeix de lluny. */
    private fun scale(context: Context) = if (isTv(context)) 1.3f else 1f

    /** Fons arrodonit amb tres estats; el de «focus» (creueta del comandament) té una vora blanca ben visible. */
    private fun roundedBackground(context: Context, color: Int): StateListDrawable {
        fun shape(fill: Int, stroke: Int? = null) = GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(context, 28).toFloat()
            stroke?.let { setStroke(dp(context, 4), it) }
        }

        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), shape(ColorUtils.blendARGB(color, Color.WHITE, 0.22f), Color.WHITE))
            addState(intArrayOf(android.R.attr.state_pressed), shape(ColorUtils.blendARGB(color, Color.BLACK, 0.25f)))
            addState(intArrayOf(), shape(color))
        }
    }

    fun button(context: Context, text: String, color: Int = Color.parseColor("#107C10")): Button =
        Button(context).apply {
            this.text = text
            isAllCaps = false
            setTextColor(Color.WHITE)
            textSize = 17f * scale(context)
            isFocusable = true
            setPadding(dp(context, 20), dp(context, 14), dp(context, 20), dp(context, 14))
            background = roundedBackground(context, color)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(context, 10)
            }
        }

    fun text(context: Context, text: String, size: Float = 16f, bold: Boolean = false): TextView =
        TextView(context).apply {
            this.text = text
            textSize = size * scale(context)
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(context, 8)
            }
        }
}
