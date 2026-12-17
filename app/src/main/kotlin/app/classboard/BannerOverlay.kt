package app.classboard

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.PixelFormat
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 긴급 공지 띠: 다른 앱을 쓰는 중에도 화면 맨 위에 뜨고, 정해진 시간이 지나면 저절로 사라진다.
 * "확인"을 누르면 바로 닫히고 [onSeen] 으로 알린다 (저절로 사라진 것은 알리지 않는다).
 */
class BannerOverlay(private val ctx: Context, private val onSeen: (Notice) -> Unit = {}) {
    private val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val main = Handler(Looper.getMainLooper())
    private var container: LinearLayout? = null

    fun canDraw(): Boolean = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(ctx)

    fun show(n: Notice, scale: Int, sound: Boolean) {
        main.post {
            if (sound) chime()
            if (!canDraw()) {
                fallbackNotification(n)
                return@post
            }
            try {
                val box = ensureContainer()
                val v = LayoutInflater.from(ctx).inflate(R.layout.banner, box, false)
                val text = v.findViewById<TextView>(R.id.banner_text)
                val sp = Prefs.BANNER_SP[scale.coerceIn(0, 3)]
                text.text = Notices.shown(n) // 주소는 알림판 화면에서 QR코드로 보인다. 날짜·교시가 있으면 "내일 1교시 …"
                text.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
                v.findViewById<TextView>(R.id.banner_label).setTextSize(TypedValue.COMPLEX_UNIT_SP, sp * 0.55f)
                v.findViewById<TextView>(R.id.banner_close).setTextSize(TypedValue.COMPLEX_UNIT_SP, sp * 0.55f)
                val remove = Runnable { removeView(v) }
                v.findViewById<View>(R.id.banner_close).setOnClickListener {
                    main.removeCallbacks(remove); removeView(v)
                    try { onSeen(n) } catch (e: Exception) { Log.w("Classboard", "seen failed: $e") }
                }
                box.addView(v)
                main.postDelayed(remove, n.bannerSec * 1000L)
            } catch (e: Exception) {
                Log.w("Classboard", "banner failed: $e")
                fallbackNotification(n)
            }
        }
    }

    fun clear() {
        main.post {
            container?.let { try { wm.removeView(it) } catch (_: Exception) {} }
            container = null
        }
    }

    private fun ensureContainer(): LinearLayout {
        container?.let { return it }
        val box = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        @Suppress("DEPRECATION")
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        else WindowManager.LayoutParams.TYPE_PHONE
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL }
        wm.addView(box, lp)
        container = box
        return box
    }

    private fun removeView(v: View) {
        val box = container ?: return
        box.removeView(v)
        if (box.childCount == 0) {
            try { wm.removeView(box) } catch (_: Exception) {}
            container = null
        }
    }

    private fun chime() {
        try {
            val mp = MediaPlayer.create(ctx, R.raw.chime) ?: return
            mp.setOnCompletionListener { it.release() }
            mp.start()
        } catch (e: Exception) {
            Log.w("Classboard", "chime failed: $e")
        }
    }

    /** "다른 앱 위에 표시" 권한이 없을 때: 최소한 시스템 알림으로라도 보여 준다. */
    private fun fallbackNotification(n: Notice) {
        try {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val b = if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(NotificationChannel("urgent", "긴급 공지", NotificationManager.IMPORTANCE_HIGH))
                Notification.Builder(ctx, "urgent")
            } else {
                @Suppress("DEPRECATION") Notification.Builder(ctx).setPriority(Notification.PRIORITY_MAX)
            }
            nm.notify(
                n.id.hashCode(),
                b.setSmallIcon(R.drawable.ic_stat_notice).setContentTitle("긴급 공지").setContentText(Notices.shown(n))
                    .setStyle(Notification.BigTextStyle().bigText(Notices.shown(n))).setAutoCancel(true).build(),
            )
        } catch (e: Exception) {
            Log.w("Classboard", "fallback notification failed: $e")
        }
    }
}
