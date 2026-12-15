package app.classboard

import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings

/**
 * 알림판을 칠판의 홈 화면으로 쓰기. 켜면 홈 버튼을 눌렀을 때 칠판 회사 홈 화면 대신 알림판이 뜬다.
 * 홈 화면이 될 자격은 AndroidManifest 의 HomeAlias(처음에는 꺼져 있음)가 가진다. 켜고 끄는 것은 그 별칭을 켜고 끄는 것이고,
 * 기본 홈 앱으로 고르는 것은 안드로이드가 묻는다(RoleManager. 안 되면 기본 홈 앱 설정 화면).
 * 처음 설치한 칠판에서는 꺼져 있어서, 다른 반 칠판은 설정에서 켜기 전까지 아무것도 바뀌지 않는다.
 */
object HomeMode {
    private const val ALIAS = "app.classboard.HomeAlias"

    private fun alias(ctx: Context) = ComponentName(ctx.packageName, ALIAS)
    private fun homeIntent() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)

    /** 설정에서 "홈 버튼을 누르면 알림판"을 켰는지. */
    fun enabled(ctx: Context): Boolean =
        ctx.packageManager.getComponentEnabledSetting(alias(ctx)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

    fun setEnabled(ctx: Context, on: Boolean) {
        val state = if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        ctx.packageManager.setComponentEnabledSetting(alias(ctx), state, PackageManager.DONT_KILL_APP)
    }

    private fun roles(ctx: Context): RoleManager? =
        if (Build.VERSION.SDK_INT >= 29) ctx.getSystemService(RoleManager::class.java)?.takeIf { it.isRoleAvailable(RoleManager.ROLE_HOME) } else null

    /** 지금 홈 버튼을 누르면 알림판이 뜨는지 (켜 두었고, 기본 홈 앱으로 골랐다). */
    fun isDefault(ctx: Context): Boolean {
        if (!enabled(ctx)) return false
        roles(ctx)?.let { return it.isRoleHeld(RoleManager.ROLE_HOME) }
        return ctx.packageManager.resolveActivity(homeIntent(), PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName == ctx.packageName
    }

    /** 알림판을 기본 홈 앱으로 고르게 하는 창: 안드로이드가 "기본 홈 앱으로 쓸까요?"라고 묻는다. 못 물으면 기본 홈 앱 설정 화면. */
    fun chooser(ctx: Context): Intent =
        roles(ctx)?.createRequestRoleIntent(RoleManager.ROLE_HOME) ?: Intent(Settings.ACTION_HOME_SETTINGS)

    /** 알림판이 아닌 홈 화면들 (칠판 회사 것). 켜질 때 잠깐 뜨는 설정 앱의 빈 홈(FallbackHome)은 뺀다. */
    fun others(ctx: Context): List<ComponentName> =
        ctx.packageManager.queryIntentActivities(homeIntent(), 0)
            .filter { it.activityInfo.packageName != ctx.packageName && it.activityInfo.packageName != "com.android.settings" && !it.activityInfo.name.endsWith("FallbackHome") }
            .sortedByDescending { it.priority }
            .map { ComponentName(it.activityInfo.packageName, it.activityInfo.name) }

    /** 칠판 회사 홈 화면을 연다. 찾지 못하면 false. */
    fun openOther(ctx: Context): Boolean {
        val target = others(ctx).firstOrNull() ?: return false
        return try {
            ctx.startActivity(homeIntent().setComponent(target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: Exception) {
            false
        }
    }
}

/**
 * 칠판 회사 홈 화면에 1분 넘게 머물면 알림판을 다시 띄운다 (설정에서 켜야 하고, 처음에는 꺼져 있다).
 * 알림판을 홈 화면으로 고를 수 없게 막힌 칠판을 위한 것이다. 칠판에서 두 가지를 허용해야 한다:
 *  - 사용 정보 접근: 지금 앞에 떠 있는 앱이 홈 화면인지, 언제부터인지 알려면
 *  - 다른 앱 위에 표시: 뒤에서 도는 서비스가 알림판을 앞으로 띄우려면 (긴급 띠도 이 권한을 쓴다)
 * 서비스(BoardService)가 10초마다 [check] 를 부른다.
 */
object HomeReturn {
    /** 홈 화면에 이만큼 머물면 알림판을 띄운다. */
    const val AFTER_MS = 60_000L

    /** 띄우고 나서 이 시간 안에는 다시 띄우지 않는다 (띄우기가 막혔을 때 계속 되풀이하지 않게). */
    private const val AGAIN_MS = 60_000L

    /** 처음 볼 때 이만큼 거슬러 올라가 앞에 뜬 앱을 찾는다. */
    private const val LOOK_BACK_MS = 6 * 60 * 60_000L

    /** 지금 앞에 떠 있는 앱과 그때부터의 시각. 쓰는 사이에 받은 화면 기록을 이어서 읽는다. */
    class Tracker {
        var pkg: String? = null
            private set
        var since = 0L
            private set
        var readTo = 0L

        /** 화면 기록 하나: 앞으로 나온 것(front=true)과 뒤로 간 것. */
        fun feed(front: Boolean, pkg: String, time: Long) {
            if (front) {
                if (this.pkg != pkg) since = time
                this.pkg = pkg
            } else if (this.pkg == pkg) {
                this.pkg = null // 화면이 꺼졌거나 다른 것이 뜨는 중: 다음에 앞으로 나온 것부터 다시 센다
            }
        }
    }

    private var tracker = Tracker()
    private var openedAt = 0L

    /** 시험에서 처음 상태로 돌린다. */
    internal fun reset() { tracker = Tracker(); openedAt = 0L }

    /** 사용 정보 접근이 허용되었는지. */
    fun usageAllowed(ctx: Context): Boolean {
        val ops = ctx.getSystemService(AppOpsManager::class.java) ?: return false
        val mode = if (Build.VERSION.SDK_INT >= 29) {
            ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        } else {
            @Suppress("DEPRECATION") ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    fun overlayAllowed(ctx: Context): Boolean = Settings.canDrawOverlays(ctx)

    /** 지금 띄울 때인지: 앞에 뜬 것이 칠판 회사 홈 화면이고 [AFTER_MS] 넘게 머물렀다. */
    fun due(pkg: String?, since: Long, now: Long, homes: Collection<String>, own: String): Boolean =
        pkg != null && pkg != own && pkg in homes && now - since >= AFTER_MS

    /** 서비스가 10초마다 부른다. 켜 두었고 허용이 다 되어 있을 때만 일한다. */
    fun check(ctx: Context, prefs: Prefs, now: Long = System.currentTimeMillis()) {
        if (!prefs.homeReturn || !usageAllowed(ctx) || !overlayAllowed(ctx)) return
        val usage = ctx.getSystemService(UsageStatsManager::class.java) ?: return
        val from = if (tracker.readTo in 1..now) tracker.readTo else now - LOOK_BACK_MS
        val events = usage.queryEvents(from, now)
        val e = UsageEvents.Event()
        while (events.hasNextEvent()) {
            events.getNextEvent(e)
            @Suppress("DEPRECATION")
            when (e.eventType) {
                UsageEvents.Event.MOVE_TO_FOREGROUND -> tracker.feed(true, e.packageName, e.timeStamp)
                UsageEvents.Event.MOVE_TO_BACKGROUND -> tracker.feed(false, e.packageName, e.timeStamp)
            }
        }
        tracker.readTo = now
        if (now - openedAt in 0 until AGAIN_MS) return
        val pkg = tracker.pkg ?: return
        if (pkg == ctx.packageName || now - tracker.since < AFTER_MS) return
        // 홈 화면 목록은 띄울 때가 됐을 때만 찾는다
        if (!due(pkg, tracker.since, now, HomeMode.others(ctx).map { it.packageName }.toSet(), ctx.packageName)) return
        val power = ctx.getSystemService(PowerManager::class.java)
        val lock = ctx.getSystemService(KeyguardManager::class.java)
        if (power?.isInteractive == false || lock?.isKeyguardLocked == true) return
        openedAt = now
        try {
            ctx.startActivity(Intent(ctx, BoardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
        } catch (_: Exception) {
            // 칠판이 막았다: 1분 뒤에 다시 해 본다
        }
    }
}
