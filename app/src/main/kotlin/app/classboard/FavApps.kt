package app.classboard

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.text.Collator
import java.util.Locale

/**
 * 즐겨찾는 앱: 설정 화면에서 칠판에 깔린 앱을 몇 개 골라 두면, 알림판 화면과 위젯의 아래쪽에 아이콘이 놓이고 누르면 그 앱이 열린다.
 * 고른 것은 Prefs.apps 에 패키지 이름을 쉼표로 이어 저장한다(고른 순서대로).
 * (안드로이드 11부터는 다른 앱을 보려면 매니페스트의 <queries> 가 있어야 한다.)
 */
object FavApps {
    /** 몇 개까지 고를 수 있는지. */
    const val MAX = 10
    /** 아이콘 그림의 크기(픽셀). 알림판에서 칠판 너비의 3% 쯤으로 보인다. */
    const val ICON_PX = 96

    /** 칠판에 깔린 앱 하나. */
    data class App(val pkg: String, val label: String)

    /** 알림판에 놓일 앱 하나: 패키지, 이름, 아이콘. */
    class Shown(val pkg: String, val label: String, val icon: Drawable)

    private val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    /** 칠판에서 열 수 있는 앱(홈 화면에 아이콘이 있는 앱)을 이름순으로. 이 앱은 뺀다. */
    fun installed(ctx: Context): List<App> {
        val pm = ctx.packageManager
        val collator = Collator.getInstance(Locale.KOREAN)
        return pm.queryIntentActivities(home, 0)
            .map { App(it.activityInfo.packageName, it.loadLabel(pm).toString().trim()) }
            .filter { it.pkg != ctx.packageName && it.label.isNotEmpty() }
            .distinctBy { it.pkg }
            .sortedWith { a, b -> collator.compare(a.label, b.label) }
    }

    /** 고른 앱의 패키지 이름 (고른 순서대로). */
    fun chosen(prefs: Prefs): List<String> =
        prefs.apps.split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(MAX)

    /** 고른 순서를 지키며 새로 고른 것으로 바꾼다: 남아 있는 것은 원래 자리에, 새로 고른 것은 뒤에. */
    fun save(prefs: Prefs, picked: List<String>) {
        val before = chosen(prefs)
        val order = before.filter { it in picked } + picked.filter { it !in before }
        prefs.apps = order.distinct().take(MAX).joinToString(",")
    }

    /**
     * 알림판에서 끌어 바꾼 순서대로 다시 적는다. 고르지 않은 앱은 무시하고, 목록에 빠진 앱(지워져서 보이지 않던 앱)은 뒤에 그대로 둔다.
     * 순서가 바뀌었으면 true.
     */
    fun reorder(prefs: Prefs, order: List<String>): Boolean {
        val before = chosen(prefs)
        val moved = order.filter { it in before }.distinct()
        val after = moved + before.filter { it !in moved }
        if (after == before) return false
        prefs.apps = after.joinToString(",")
        return true
    }

    /** 고른 앱 가운데 지금 열 수 있는 것. 지워진 앱은 건너뛴다. */
    fun shown(ctx: Context, prefs: Prefs): List<Shown> {
        val pm = ctx.packageManager
        return chosen(prefs).mapNotNull { pkg ->
            val launch = pm.getLaunchIntentForPackage(pkg) ?: return@mapNotNull null
            val info = pm.resolveActivity(launch, 0) ?: return@mapNotNull null
            val label = info.loadLabel(pm).toString().trim().ifEmpty { return@mapNotNull null }
            Shown(pkg, label, info.loadIcon(pm))
        }
    }

    /** 아이콘을 정사각형 그림으로 (모양이 둥근 아이콘도 그대로). */
    fun bitmap(icon: Drawable, px: Int = ICON_PX): Bitmap {
        val b = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
        icon.setBounds(0, 0, px, px)
        icon.draw(Canvas(b))
        return b
    }

    /** 알림판 화면에 넘길 것: [{pkg, label, icon: "data:image/png;base64,..."}]. */
    fun json(ctx: Context, prefs: Prefs): String = JSONArray().apply {
        for (a in shown(ctx, prefs)) {
            val png = ByteArrayOutputStream().also { bitmap(a.icon).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
            put(JSONObject().put("pkg", a.pkg).put("label", a.label).put("icon", "data:image/png;base64," + Base64.encodeToString(png, Base64.NO_WRAP)))
        }
    }.toString()

    /** 그 앱을 여는 인텐트. 고른 앱이 아니거나 열 수 없으면 null. */
    fun launchIntent(ctx: Context, prefs: Prefs, pkg: String): Intent? {
        if (pkg !in chosen(prefs)) return null
        return ctx.packageManager.getLaunchIntentForPackage(pkg)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** 고른 앱을 연다. 열었으면 true. */
    fun launch(ctx: Context, prefs: Prefs, pkg: String): Boolean {
        val intent = launchIntent(ctx, prefs, pkg) ?: return false
        return try {
            ctx.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    /** 위젯의 아이콘을 눌렀을 때 그 앱을 여는 것. requestCode 는 칸마다 달라야 한다. */
    fun pendingLaunch(ctx: Context, prefs: Prefs, pkg: String, requestCode: Int): PendingIntent? {
        val intent = launchIntent(ctx, prefs, pkg) ?: return null
        return PendingIntent.getActivity(ctx, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
