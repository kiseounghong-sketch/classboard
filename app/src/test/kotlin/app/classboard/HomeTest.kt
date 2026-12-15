package app.classboard

import android.app.AppOpsManager
import android.app.role.RoleManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Looper
import android.os.Process
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.TextView
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSettings

/** 알림판을 홈 화면으로 쓰기(HomeMode)와 칠판 홈 화면에서 알림판으로 돌아오기(HomeReturn). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HomeTest {
    private lateinit var ctx: Context
    private lateinit var prefs: Prefs
    private val vendor = ComponentName("com.vendor.launcher", "com.vendor.launcher.Home")
    private val fallback = ComponentName("com.android.settings", "com.android.settings.FallbackHome")

    @Before fun setUp() {
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        HomeReturn.reset()
        // 칠판 회사 홈 화면과, 켜질 때 잠깐 뜨는 설정 앱의 빈 홈
        val pm = shadowOf(ctx.packageManager)
        for (c in listOf(vendor, fallback)) {
            pm.addActivityIfNotPresent(c)
            pm.addIntentFilterForActivity(c, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_HOME); addCategory(Intent.CATEGORY_DEFAULT) })
        }
    }

    @After fun tearDown() {
        HomeMode.setEnabled(ctx, false)
        ShadowSettings.setCanDrawOverlays(false)
    }

    private fun roles() = shadowOf(ctx.getSystemService(RoleManager::class.java))

    @Test fun homeAlias_isOffUntilTurnedOn() {
        assertFalse("새로 깐 칠판은 홈 화면 자격이 없다", HomeMode.enabled(ctx))
        assertFalse(HomeMode.isDefault(ctx))
        HomeMode.setEnabled(ctx, true)
        assertTrue(HomeMode.enabled(ctx))
        val alias = ComponentName(ctx, "app.classboard.HomeAlias")
        assertEquals(PackageManager.COMPONENT_ENABLED_STATE_ENABLED, ctx.packageManager.getComponentEnabledSetting(alias))
        HomeMode.setEnabled(ctx, false)
        assertFalse(HomeMode.enabled(ctx))
    }

    @Test fun isDefault_followsTheHomeRole() {
        roles().addAvailableRole(RoleManager.ROLE_HOME)
        HomeMode.setEnabled(ctx, true)
        assertFalse("기본 홈 앱으로 고르기 전", HomeMode.isDefault(ctx))
        assertEquals("안드로이드가 기본 홈 앱으로 쓸지 묻는다", "android.app.role.action.REQUEST_ROLE", HomeMode.chooser(ctx).action)
        roles().addHeldRole(RoleManager.ROLE_HOME)
        assertTrue(HomeMode.isDefault(ctx))
        HomeMode.setEnabled(ctx, false)
        assertFalse("끄면 홈 버튼에 알림판이 뜨지 않는다", HomeMode.isDefault(ctx))
        roles().removeHeldRole(RoleManager.ROLE_HOME)
    }

    @Test fun chooser_fallsBackToTheHomeSettings() {
        assertEquals(Settings.ACTION_HOME_SETTINGS, HomeMode.chooser(ctx).action)
    }

    @Test fun others_isTheVendorHome_notTheSettingsFallback() {
        assertEquals(listOf(vendor), HomeMode.others(ctx))
        assertTrue(HomeMode.openOther(ctx))
        val started = shadowOf(RuntimeEnvironment.getApplication()).nextStartedActivity
        assertEquals(vendor, started.component)
        assertTrue(started.hasCategory(Intent.CATEGORY_HOME))
    }

    @Test fun boardData_saysWhenTheBoardIsTheHome() {
        assertFalse(JSONObject(BoardData.json(prefs)).has("home"))
        assertTrue(JSONObject(BoardData.json(prefs, home = true)).getBoolean("home"))
        prefs.demo = true
        assertTrue("예시 자료로 볼 때도", JSONObject(BoardData.json(prefs, home = true)).getBoolean("home"))
    }

    @Test fun board_backDoesNotCloseTheHome() {
        roles().addAvailableRole(RoleManager.ROLE_HOME)
        roles().addHeldRole(RoleManager.ROLE_HOME)
        HomeMode.setEnabled(ctx, true)
        val a = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        @Suppress("DEPRECATION") a.onBackPressed()
        assertFalse("홈 화면일 때는 닫히지 않는다", a.isFinishing)
        HomeMode.setEnabled(ctx, false)
        @Suppress("DEPRECATION") a.onBackPressed()
        assertTrue("홈 화면이 아니면 전처럼 닫힌다", a.isFinishing)
        roles().removeHeldRole(RoleManager.ROLE_HOME)
    }

    @Test fun tracker_countsFromWhenAnAppCameToTheFront() {
        val t = HomeReturn.Tracker()
        val homes = setOf("com.vendor.launcher")
        fun due(now: Long) = HomeReturn.due(t.pkg, t.since, now, homes, "app.classboard")
        t.feed(true, "com.vendor.launcher", 1_000)
        assertFalse(due(1_000 + HomeReturn.AFTER_MS - 1))
        assertTrue("홈 화면에 1분", due(1_000 + HomeReturn.AFTER_MS))
        t.feed(true, "com.vendor.launcher", 30_000)
        assertEquals("홈 화면 안에서 화면이 바뀌어도 처음 나온 때부터 센다", 1_000L, t.since)
        t.feed(false, "com.vendor.launcher", 40_000)
        assertNull("화면이 꺼지면 세지 않는다", t.pkg)
        assertFalse(due(200_000))
        t.feed(true, "com.vendor.launcher", 300_000)
        assertFalse("다시 켜지면 처음부터 센다", due(300_000 + HomeReturn.AFTER_MS - 1))
        t.feed(true, "com.example.ppt", 310_000)
        t.feed(false, "com.vendor.launcher", 310_001) // 뒤로 가는 기록이 늦게 와도
        assertEquals("com.example.ppt", t.pkg)
        assertFalse("다른 앱을 쓰는 중에는 띄우지 않는다", due(1_000_000))
        t.feed(true, "app.classboard", 1_000_100)
        assertFalse("알림판이 떠 있으면 그대로", due(2_000_000))
    }

    private fun allow(usage: Boolean, overlay: Boolean) {
        shadowOf(ctx.getSystemService(AppOpsManager::class.java)).setMode(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName,
            if (usage) AppOpsManager.MODE_ALLOWED else AppOpsManager.MODE_IGNORED,
        )
        ShadowSettings.setCanDrawOverlays(overlay)
    }

    private fun event(pkg: String, at: Long, front: Boolean) {
        @Suppress("DEPRECATION")
        shadowOf(ctx.getSystemService(UsageStatsManager::class.java)).addEvent(pkg, at, if (front) UsageEvents.Event.MOVE_TO_FOREGROUND else UsageEvents.Event.MOVE_TO_BACKGROUND)
    }

    private fun startedBoard(): Boolean {
        val i = shadowOf(RuntimeEnvironment.getApplication()).nextStartedActivity ?: return false
        return i.component?.className == BoardActivity::class.java.name
    }

    @Test fun homeReturn_opensTheBoardAfterAMinuteOnTheVendorHome() {
        val t0 = 1_800_000_000_000L
        event("com.example.ppt", t0, true)
        event("com.example.ppt", t0 + 50_000, false)
        event("com.vendor.launcher", t0 + 50_001, true)
        allow(usage = true, overlay = true)
        HomeReturn.check(ctx, prefs, t0 + 200_000)
        assertFalse("꺼 두면 아무것도 하지 않는다", startedBoard())
        prefs.homeReturn = true
        HomeReturn.check(ctx, prefs, t0 + 50_001 + HomeReturn.AFTER_MS - 1_000)
        assertFalse("1분이 되기 전", startedBoard())
        HomeReturn.check(ctx, prefs, t0 + 50_001 + HomeReturn.AFTER_MS)
        assertTrue("홈 화면에 1분 머물면 알림판을 띄운다", startedBoard())
        HomeReturn.check(ctx, prefs, t0 + 50_001 + HomeReturn.AFTER_MS + 10_000)
        assertFalse("띄우고 나서 1분 안에는 다시 띄우지 않는다", startedBoard())
    }

    @Test fun homeReturn_needsBothPermissions() {
        val t0 = 1_800_000_000_000L
        prefs.homeReturn = true
        event("com.vendor.launcher", t0, true)
        allow(usage = false, overlay = true)
        HomeReturn.check(ctx, prefs, t0 + 120_000)
        assertFalse("사용 정보 접근이 없으면", startedBoard())
        allow(usage = true, overlay = false)
        HomeReturn.check(ctx, prefs, t0 + 130_000)
        assertFalse("다른 앱 위에 표시가 없으면", startedBoard())
        allow(usage = true, overlay = true)
        HomeReturn.check(ctx, prefs, t0 + 140_000)
        assertTrue(startedBoard())
    }

    @Test fun homeReturn_leavesOtherAppsAlone() {
        val t0 = 1_800_000_000_000L
        prefs.homeReturn = true
        allow(usage = true, overlay = true)
        event("com.example.ppt", t0, true)
        HomeReturn.check(ctx, prefs, t0 + 30 * 60_000)
        assertFalse("다른 앱을 오래 써도 그대로 둔다", startedBoard())
    }

    @Test fun settings_homeCard() {
        roles().addAvailableRole(RoleManager.ROLE_HOME)
        val a = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        shadowOf(Looper.getMainLooper()).idle()
        val box = a.findViewById<CheckBox>(R.id.in_home)
        assertFalse(box.isChecked)
        assertEquals(View.GONE, a.findViewById<View>(R.id.btn_home_pick).visibility)
        assertTrue(a.findViewById<TextView>(R.id.home_state).text.contains("켜면"))
        box.performClick()
        assertTrue("켜면 홈 화면 자격이 생긴다", HomeMode.enabled(ctx))
        val asked = shadowOf(a).nextStartedActivityForResult
        assertEquals("바로 기본 홈 앱으로 고르게 한다", "android.app.role.action.REQUEST_ROLE", asked.intent.action)
        assertEquals(View.VISIBLE, a.findViewById<View>(R.id.btn_home_pick).visibility)
        assertTrue(a.findViewById<TextView>(R.id.home_state).text.contains("아직 칠판 홈 화면이 기본"))
        roles().addHeldRole(RoleManager.ROLE_HOME)
        a.showHomeState()
        assertEquals(View.GONE, a.findViewById<View>(R.id.btn_home_pick).visibility)
        assertTrue(a.findViewById<TextView>(R.id.home_state).text.contains("홈 버튼을 누르면 알림판이 뜹니다"))
        box.performClick()
        assertFalse(HomeMode.enabled(ctx))
        roles().removeHeldRole(RoleManager.ROLE_HOME)

        // 돌아오기: 켜면 아직 허용하지 않은 것의 설정 화면을 연다
        allow(usage = false, overlay = false)
        a.findViewById<CheckBox>(R.id.in_home_return).performClick()
        assertTrue(prefs.homeReturn)
        assertEquals(Settings.ACTION_USAGE_ACCESS_SETTINGS, shadowOf(a).nextStartedActivity.action)
        val text = a.findViewById<TextView>(R.id.home_return_state).text.toString()
        assertTrue(text, text.contains("‘사용 정보 접근’과 ‘다른 앱 위에 표시’를 허용해야"))
        val perm = a.findViewById<Button>(R.id.btn_home_perm)
        assertEquals(View.VISIBLE, perm.visibility)
        assertEquals("‘사용 정보 접근’ 허용하기", perm.text.toString())
        allow(usage = true, overlay = false)
        a.showHomeState()
        assertEquals("‘다른 앱 위에 표시’ 허용하기", perm.text.toString())
        perm.performClick()
        assertEquals(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, shadowOf(a).nextStartedActivity.action)
        allow(usage = true, overlay = true)
        a.showHomeState()
        assertEquals(View.GONE, perm.visibility)
        assertTrue(a.findViewById<TextView>(R.id.home_return_state).text.contains("1분 넘게 머물면 알림판이 다시 뜹니다"))
    }
}
