package app.classboard

import android.app.AlertDialog
import android.app.DatePickerDialog
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import app.classboard.comcigan.SchoolZone
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowAlertDialog
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowSettings
import org.robolectric.shadows.ShadowToast
import org.robolectric.shadows.ShadowWindowManagerImpl
import java.time.Duration
import java.time.LocalDate

/** 기기 없이(Robolectric) 칠판 앱의 화면 코드를 실제로 돌려 본다. 알림판 화면 속(board.html)은 브라우저 시험에서 따로 본다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppUiTest {
    /** 화면 위에 덮어 띄운 창(긴급 띠)의 목록. */
    private fun overlayViews(wm: WindowManager): List<View> = Shadow.extract<ShadowWindowManagerImpl>(wm).views

    private lateinit var ctx: Context
    private lateinit var prefs: Prefs

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** 다른 스레드의 일이 끝날 때까지 메인 루퍼를 돌리며 기다린다. */
    private fun waitFor(what: String, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (cond()) return
            Thread.sleep(30)
        }
        throw AssertionError("기다렸지만 일어나지 않음: $what")
    }

    private fun sample(now: Long) = """
        {
          "a": {"text": "체육복 챙기기", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}},
          "b": {"text": "철수 교무실로", "urgent": true, "showAt": ${now - 5_000}, "expireAt": ${now + 3_600_000}, "bannerSec": 60},
          "c": {"text": "나중에 뜨는 공지", "showAt": ${now + 3_600_000}, "expireAt": ${now + 7_200_000}},
          "f": {"text": "수행평가 제출", "showAt": ${now - 120_000}, "expireAt": ${now + 3_600_000}, "due": "2999-01-01"}
        }
    """.trimIndent()

    @Before fun setUp() {
        TestNet.block()
        Seed.reset()
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
    }

    @After fun tearDown() = TestNet.block()

    // ---------------------------------------------------------------- 설정 화면

    @Test fun settings_explainWhatIsConnected() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        fun text(id: Int) = act.findViewById<TextView>(id).text.toString()
        assertTrue(text(R.id.tt_setting).contains("컴시간알리미를 연결하면"))
        assertTrue(text(R.id.meal_setting).contains("아직 학교를 정하지 않았습니다"))
        assertTrue(text(R.id.perf_setting).contains("등록한 수행평가가 없습니다"))
        assertEquals(View.GONE, act.findViewById<View>(R.id.btn_perfs).visibility)
        assertTrue(text(R.id.status).contains("아직 반이 연결되지 않았습니다"))
        assertTrue(text(R.id.about).startsWith("교실 알림판 ${BuildConfigCompat.VERSION} · 안드로이드 "))
        assertTrue(text(R.id.photo_setting).contains("입력 페이지에서 올린 사진 없음"))
        assertTrue(text(R.id.photo_setting).contains("칠판에서 고른 사진 없음"))
        assertEquals(View.GONE, act.findViewById<View>(R.id.btn_photos_clear).visibility)

        // 열어 둔 채로 바뀌어도 따라 바뀐다
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        val today = LocalDate.now(SchoolZone)
        Perfs.add(prefs, "국어", "독서 보고서", today.plusDays(2), today)
        prefs.pageError = "ReferenceError: x is not defined"
        idle()
        assertEquals(
            "테스트고등학교(충청북도)의 급식과 학사일정을 나이스에서 받아 옵니다.\n오늘 급식: 받는 중입니다.\n학사일정: 받는 중입니다.\n날씨: 학교가 있는 지역을 찾는 중입니다.",
            text(R.id.meal_setting),
        )
        assertTrue(text(R.id.perf_setting).contains("수행평가가 1개 있습니다"))
        assertEquals(View.VISIBLE, act.findViewById<View>(R.id.btn_perfs).visibility)
        assertTrue(text(R.id.about).contains("알림판 화면 오류: ReferenceError"))

        // 앱을 열면 공지 받는 서비스가 시작된다
        assertEquals(BoardService::class.java.name, shadowOf(act.application).nextStartedService.component?.className)

        // "알림판 보기"는 알림판 화면으로 간다
        act.findViewById<Button>(R.id.btn_board).performClick()
        assertEquals(BoardActivity::class.java.name, shadowOf(act).nextStartedActivity.component?.className)
        assertTrue(act.isFinishing)
    }

    @Test fun settings_buttonsSitAtTheBottom_andDialogsOpenLow() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        // 큰 칠판에서 손이 닿는 맨 아래 줄: 알림판 보기, 긴급 띠 시험
        val root = act.findViewById<ViewGroup>(R.id.settings).parent as ViewGroup
        val bar = act.findViewById<ViewGroup>(R.id.action_bar)
        assertEquals("아래 줄은 화면의 맨 끝", root.childCount - 1, root.indexOfChild(bar))
        assertEquals(bar, act.findViewById<View>(R.id.btn_board).parent)
        assertEquals(bar, act.findViewById<View>(R.id.btn_test).parent)
        // 좁은 화면(기본 960dp)에서는 두 칸으로 접는다
        assertEquals(View.GONE, act.findViewById<View>(R.id.col_c).visibility)
        assertEquals(act.findViewById<View>(R.id.col_a), act.findViewById<View>(R.id.card_class).parent)
        // 묻는 창도 아래쪽에 뜬다
        act.findViewById<Button>(R.id.btn_meal).performClick()
        val ask = ShadowAlertDialog.getLatestAlertDialog()
        assertEquals(android.view.Gravity.BOTTOM, ask.window!!.attributes.gravity and android.view.Gravity.VERTICAL_GRAVITY_MASK)
        assertTrue(ask.window!!.attributes.y > 0)
        ask.dismiss()
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR-w1920dp-h1080dp-land-mdpi")
    fun settings_wideBoard_usesThreeColumns() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        assertEquals(View.VISIBLE, act.findViewById<View>(R.id.col_c).visibility)
        assertEquals(act.findViewById<View>(R.id.col_c), act.findViewById<View>(R.id.card_class).parent)
        assertEquals(act.findViewById<View>(R.id.col_c), act.findViewById<View>(R.id.card_banner).parent)
    }

    @Test fun settings_saveClassCode() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()

        // 잘못된 코드는 저장하지 않는다
        act.findViewById<EditText>(R.id.in_db).setText("example-default-rtdb.firebaseio.com/")
        act.findViewById<EditText>(R.id.in_code).setText("한글 코드")
        act.findViewById<Button>(R.id.btn_save).performClick()
        assertFalse(prefs.configured)

        act.findViewById<EditText>(R.id.in_code).setText(" abcd-efgh ")
        act.findViewById<android.widget.RadioGroup>(R.id.in_scale).check(R.id.scale3)
        act.findViewById<android.widget.CheckBox>(R.id.in_sound).isChecked = false
        act.findViewById<Button>(R.id.btn_save).performClick()
        idle()
        assertTrue(prefs.configured)
        assertEquals("abcd-efgh", prefs.classCode)
        assertEquals("https://example-default-rtdb.firebaseio.com", prefs.dbUrl)
        assertEquals(3, prefs.textScale)
        assertFalse(prefs.soundOn)

        // 저장하면 서비스에 "설정이 바뀌었다"고 알린다
        val shadowApp = shadowOf(act.application)
        var sawReconfig = false
        while (true) {
            val i: Intent = shadowApp.nextStartedService ?: break
            if (i.action == BoardService.ACTION_RECONFIG) sawReconfig = true
        }
        assertTrue(sawReconfig)
    }

    @Test fun settings_withoutClass_stillSaveBannerOptions() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        act.findViewById<android.widget.RadioGroup>(R.id.in_scale).check(R.id.scale0)
        act.findViewById<android.widget.CheckBox>(R.id.in_sound).isChecked = false
        act.findViewById<Button>(R.id.btn_save).performClick()
        idle()
        assertFalse("반 코드를 비워 두면 반은 연결하지 않는다", prefs.configured)
        assertEquals(0, prefs.textScale)
        assertFalse(prefs.soundOn)
        assertEquals("저장했습니다.", ShadowToast.getTextOfLatestToast())
    }

    @Test fun changingClass_clearsOldNotices() {
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.noticesJson = sample(System.currentTimeMillis())
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        act.findViewById<EditText>(R.id.in_code).setText("wxyz-2345")
        act.findViewById<Button>(R.id.btn_save).performClick()
        idle()
        assertEquals("wxyz-2345", prefs.classCode)
        assertEquals(emptyList<Notice>(), Notices.parse(prefs.noticesJson))
    }

    @Test fun demoSwitch_andRemovingPerfs() {
        val today = LocalDate.now(SchoolZone)
        Perfs.add(prefs, "국어", "독서 보고서", today.plusDays(2), today, now = 1)
        Perfs.add(prefs, "장난", "ㅋㅋㅋ", today.plusDays(1), today, now = 2)
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        act.findViewById<android.widget.CheckBox>(R.id.in_demo).isChecked = true
        assertTrue(prefs.demo)

        // 잘못 넣은 수행평가를 골라 지운다 (가까운 날짜가 위)
        act.findViewById<Button>(R.id.btn_perfs).performClick()
        val dialog = ShadowAlertDialog.getLatestAlertDialog()
        val list = dialog.listView
        assertEquals(2, list.adapter.count)
        assertTrue(list.adapter.getItem(0).toString().endsWith("장난 ㅋㅋㅋ"))
        shadowOf(list).performItemClick(0)
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        idle()
        assertEquals(listOf("국어"), Perfs.all(prefs).map { it.subject })
    }

    @Test fun mealSchool_isSearchedAndChosenOnTheBoard() {
        val asked = java.util.Collections.synchronizedList(mutableListOf<String>())
        val today = LocalDate.now(SchoolZone)
        val schedule = ScheduleTest.fakeNeis(listOf(Schedule.Event(today.plusDays(3), "동아리 발표회", false, setOf(1, 2, 3))))
        Meals.http = { url ->
            asked += url
            when {
                "schoolInfo" in url -> MealsTest.schools(Triple("M10", "8000001", "테스트고등학교"), Triple("B10", "7000001", "테스트고등학교"))
                "SchoolSchedule" in url -> schedule(url)
                else -> MealsTest.MEALS
            }
        }
        run {
            val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
            idle()
            act.findViewById<Button>(R.id.btn_meal).performClick()
            val ask = ShadowAlertDialog.getLatestAlertDialog()
            (shadowOf(ask).view as EditText).setText("테스트고")
            ask.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
            waitFor("찾은 학교 목록") { ShadowAlertDialog.getLatestAlertDialog() !== ask }
            val pick = ShadowAlertDialog.getLatestAlertDialog()
            assertEquals(2, pick.listView.adapter.count)
            assertEquals("테스트고등학교 (충청북도)", pick.listView.adapter.getItem(0).toString())
            shadowOf(pick.listView).performItemClick(0)
            idle()
            val saved = Meals.school(prefs)!!
            assertEquals(listOf("M10", "8000001", Meals.MANUAL), listOf(saved.office, saved.code, saved.fromComci))
            assertTrue(act.findViewById<TextView>(R.id.meal_setting).text.startsWith("테스트고등학교(충청북도)의 급식과 학사일정을 나이스에서 받아 옵니다."))
            assertEquals("학교 찾기는 한 번", 1, asked.count { "schoolInfo" in it && "SCHUL_NM=" in it })

            // 학교를 고르면 기다리지 않고 바로 급식과 학사일정을 받는다
            waitFor("고르자마자 받아 옴") { Meals.live(prefs) != null && Schedule.live(prefs) != null && !NeisSync.busy }
            idle()
            val state = act.findViewById<TextView>(R.id.meal_setting).text.toString()
            assertTrue(state, state.contains("오늘 급식: 받았습니다 (점심 5가지, 저녁 4가지)"))

            // "지금 다시 받기": 때가 아니어도 다시 받고, 받지 못하면 까닭이 글로 남는다
            val before = asked.size
            Meals.http = { url -> asked += url; throw javax.net.ssl.SSLHandshakeException("Trust anchor for certification path not found.") }
            val again = act.findViewById<Button>(R.id.btn_neis)
            assertEquals("지금 다시 받기", again.text.toString())
            again.performClick()
            waitFor("다시 받기를 마침") { asked.size > before && !NeisSync.busy && again.isEnabled }
            idle()
            val failed = act.findViewById<TextView>(R.id.meal_setting).text.toString()
            assertTrue(failed, failed.contains("보안 연결(인증서)") && failed.contains("SSLHandshakeException"))
            assertEquals("받지 못한 것이 있습니다. 위의 글에 까닭이 적혀 있습니다.", ShadowToast.getTextOfLatestToast())

            // 다시 열면 "연결 끊기"가 있다
            act.findViewById<Button>(R.id.btn_meal).performClick()
            ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_NEUTRAL).performClick()
            idle()
            assertNull(Meals.school(prefs))
        }
    }

    // ---------------------------------------------------------------- 알림판 화면

    private fun bridge(act: BoardActivity): BoardActivity.Bridge =
        shadowOf(act.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as WebView).getJavascriptInterface("ClassBoard") as BoardActivity.Bridge

    @Test fun settingsScreens_alsoHaveDarkSystemBars() {
        assertEquals(Bars.COLOR, Robolectric.buildActivity(MainActivity::class.java).setup().get().window.statusBarColor)
        assertEquals(Bars.COLOR, Robolectric.buildActivity(TimetableActivity::class.java).setup().get().window.statusBarColor)
    }

    @Test fun board_firstRun_opensSettings_andShowsThePage() {
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        idle()
        val web = act.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as WebView
        assertEquals("file:///android_asset/board.html", shadowOf(web).lastLoadedUrl)
        assertTrue(web.settings.javaScriptEnabled)
        assertTrue("모의고사 날 손글씨를 그날 동안 남긴다", web.settings.domStorageEnabled)
        assertTrue("화면이 꺼지지 않게 한다", act.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0)
        // 밝은 테마 그대로면 칠판에서 상태 표시줄이 하얗게 떠서 보이지 않는다: 어둡게 칠하고 아이콘은 밝게
        assertEquals("상태 표시줄은 어둡게", Bars.COLOR, act.window.statusBarColor)
        assertEquals(Bars.COLOR, act.window.navigationBarColor)
        @Suppress("DEPRECATION")
        assertEquals("밝은 표시줄 표시는 지운다", 0, act.window.decorView.systemUiVisibility and android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
        assertEquals("아무것도 연결하지 않았으면 설정부터", MainActivity::class.java.name, shadowOf(act).nextStartedActivity.component?.className)
        assertTrue(JSONObject(bridge(act).data()).getString("status").contains("아직 연결한 것이 없습니다"))

        // 예시 자료를 켜 두었으면 설정을 열지 않는다
        prefs.demo = true
        val again = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        assertNull(shadowOf(again).nextStartedActivity)
        assertTrue(JSONObject(bridge(again).data()).getBoolean("demo"))
    }

    /** 앱에 든 것과 조금 다른 새 화면이 게시된 것처럼 받아 둔다. 받은 화면의 지문을 돌려준다. */
    private fun publish(mark: String): String {
        val text = java.io.File(System.getProperty("boardPageSrc")!!).readText(Charsets.UTF_8).replace("</html>", "<!-- $mark -->\n</html>")
        PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, _ ->
            PageSync.Fetched(200, text.toByteArray(Charsets.UTF_8), "\"$mark\"", System.currentTimeMillis() + 60_000)
        }
        return PageSync.usableHash(ctx, prefs)
    }

    @Test fun board_showsTheDownloadedPage_andFallsBackWhenItIsBroken() {
        prefs.demo = true
        val first = publish("새 화면 1")
        assertEquals(64, first.length)
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        idle()
        val web = act.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as WebView
        // 받은 화면을 앱에 든 화면의 주소를 바탕으로 띄운다 (글꼴과 칠판에 남긴 글씨가 그대로 이어진다)
        val shown = shadowOf(web).lastLoadDataWithBaseURL
        assertEquals(BoardActivity.PAGE, shown.baseUrl)
        assertEquals("text/html", shown.mimeType)
        assertTrue(shown.data.contains("<!-- 새 화면 1 -->"))
        assertFalse(Regex("""\dcqw""").containsMatchIn(shown.data))
        assertNull("앱에 든 화면은 띄우지 않았다", shadowOf(web).lastLoadedUrl)
        assertEquals(first, act.shownHash)

        // 열어 둔 사이에 더 새 화면이 올라오면 바꿔 띄운다
        val second = publish("새 화면 2")
        idle()
        assertTrue(second != first)
        assertEquals(second, act.shownHash)
        assertTrue(shadowOf(web).lastLoadDataWithBaseURL.data.contains("<!-- 새 화면 2 -->"))

        // 띄워 보니 뜨지 않는 화면: 앱에 든 화면으로 돌아가고, 그 화면은 다시 쓰지 않는다
        act.checkHealth(first, "false") // 이미 바뀐 화면에 대한 늦은 답은 버린다
        idle()
        assertEquals(second, act.shownHash)
        act.checkHealth(second, "true")
        idle()
        assertEquals(second, act.shownHash)
        act.checkHealth(second, "false")
        idle()
        assertEquals("", act.shownHash)
        assertEquals(BoardActivity.PAGE, shadowOf(web).lastLoadedUrl)
        assertEquals(second, prefs.screenBad)
        assertEquals("", PageSync.usableHash(ctx, prefs))
        val again = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        assertEquals("다시 열어도 앱에 든 화면", "", again.shownHash)

        // 고친 화면이 올라오면 다시 받아 쓰고, 뜨자마자 오류를 내면 또 버린다
        val third = publish("새 화면 3")
        idle()
        assertEquals(third, act.shownHash)
        bridge(act).pageError("TypeError: x is not a function (1)")
        idle()
        assertEquals("", act.shownHash)
        assertEquals(third, prefs.screenBad)
        assertTrue(prefs.screenBadWhy.startsWith("TypeError"))

        // 앱에 든 화면이 내는 오류는 설정 화면에 적어 둘 뿐이다
        bridge(act).pageError("ReferenceError: y")
        idle()
        assertEquals("ReferenceError: y", prefs.pageError)
        assertEquals(third, prefs.screenBad)

        // 받기를 끄면 앱에 든 화면만 쓴다
        val fourth = publish("새 화면 4")
        idle()
        assertEquals(fourth, act.shownHash)
        prefs.screenAuto = false
        idle()
        assertEquals("", act.shownHash)
    }

    @Test fun settings_showWhichPageIsUsed_andCanTurnDownloadsOff() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        // 오류를 적은 뒤에도 잠깐 잠금을 쥐고 있으니, 확인이 다 끝날 때까지 기다린다(안 그러면 아래 publish 가 건너뛰어진다)
        waitFor("설정을 열면 새 화면이 있는지 확인한다") { idle(); prefs.screenError.isNotEmpty() && !PageSync.busy }
        val box = act.findViewById<android.widget.CheckBox>(R.id.in_screen_auto)
        val state = act.findViewById<TextView>(R.id.screen_state)
        assertEquals(View.VISIBLE, box.visibility)
        assertTrue(box.isChecked)
        assertTrue(state.text.toString(), state.text.contains("새 화면이 있는지 확인하지 못했습니다"))

        val hash = publish("새 화면")
        idle()
        assertTrue(hash.isNotEmpty())
        assertTrue(state.text.toString(), state.text.startsWith("알림판 화면: 인터넷에서 받은 새 화면을 씁니다("))

        box.performClick()
        idle()
        assertFalse(prefs.screenAuto)
        assertEquals("알림판 화면: 앱에 든 화면을 씁니다(새 화면 받기를 꺼 두었습니다).", state.text.toString())
        assertEquals("", PageSync.usableHash(ctx, prefs))
        box.performClick()
        idle()
        assertTrue(prefs.screenAuto)
        assertEquals(hash, PageSync.usableHash(ctx, prefs))
    }

    @Test fun board_redrawsWhenStoredDataChanges() {
        prefs.demo = true
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        val web = act.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as WebView
        prefs.noticesJson = "{}"
        idle()
        assertNull("화면을 다 읽기 전에는 부르지 않는다", shadowOf(web).lastEvaluatedJavascript)
        shadowOf(web).webViewClient.onPageFinished(web, BoardActivity.PAGE)

        prefs.noticesJson = sample(System.currentTimeMillis())
        idle()
        assertEquals("window.boardUpdate&&boardUpdate()", shadowOf(web).lastEvaluatedJavascript)

        // 화면과 상관없는 값이 바뀔 때는 다시 그리지 않는다
        web.evaluateJavascript("0", null)
        prefs.soundOn = false
        idle()
        assertEquals("0", shadowOf(web).lastEvaluatedJavascript)
        prefs.bumpRevision()
        idle()
        assertEquals("window.boardUpdate&&boardUpdate()", shadowOf(web).lastEvaluatedJavascript)

        // 화면에서 난 오류는 설정 화면에서 볼 수 있게 적어 둔다
        bridge(act).pageError("TypeError: boom")
        assertEquals("TypeError: boom", prefs.pageError)
        bridge(act).openSettings()
        idle()
        assertEquals(MainActivity::class.java.name, shadowOf(act).nextStartedActivity.component?.className)
    }

    @Test fun board_registersPerfFromTheNativeDialog() {
        prefs.demo = true
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        bridge(act).addPerf()
        idle()
        val dialog = act.perfDialog!!
        assertTrue(dialog.isShowing)
        val body = shadowOf(dialog).view as LinearLayout
        val subject = body.getChildAt(0) as EditText
        val text = body.getChildAt(1) as EditText
        val periods = (body.getChildAt(2) as ViewGroup).getChildAt(0) as android.widget.RadioGroup
        val pick = body.getChildAt(3) as Button
        val message = body.getChildAt(4) as TextView
        val ok = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        // 교시는 고르지 않아도 된다: "교시 없음"이 골라져 있고 1~7 가운데 하나를 고를 수 있다
        assertEquals(listOf("교시 없음", "1", "2", "3", "4", "5", "6", "7"), (0 until periods.childCount).map { (periods.getChildAt(it) as android.widget.RadioButton).text.toString() })
        assertEquals(periods.getChildAt(0).id, periods.checkedRadioButtonId)

        // 빠진 것이 있으면 창을 닫지 않고 알려 준다
        ok.performClick()
        assertEquals("과목을 써 주세요.", message.text.toString())
        subject.setText("국어")
        ok.performClick()
        assertEquals("날짜를 골라 주세요.", message.text.toString())
        assertTrue(dialog.isShowing)
        assertEquals(emptyList<Perfs.Item>(), Perfs.all(prefs))

        // 날짜를 고른다 (모레)
        val day = LocalDate.now(SchoolZone).plusDays(2)
        pick.performClick()
        val picker = ShadowDialog.getLatestDialog() as DatePickerDialog
        assertTrue("지난 날짜는 고를 수 없다", picker.datePicker.minDate > 0)
        picker.updateDate(day.year, day.monthValue - 1, day.dayOfMonth)
        picker.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        idle()
        assertEquals("${day.monthValue}월 ${day.dayOfMonth}일", pick.text.toString())
        assertEquals("", message.text.toString())

        text.setText("독서 보고서 제출")
        periods.check(periods.getChildAt(3).id)
        ok.performClick()
        idle()
        assertFalse(dialog.isShowing)
        val saved = Perfs.all(prefs).single()
        assertEquals("고른 교시는 내용 앞에 붙는다", listOf("국어", "3교시 독서 보고서 제출", day.toString()), listOf(saved.subject, saved.text, saved.date))
    }

    private fun widgetView(size: android.util.SizeF? = null): View {
        val rv = android.widget.RemoteViews(ctx.packageName, R.layout.widget).also { NoticeWidget.fill(ctx, prefs, it, size) }
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        return rv.apply(act, FrameLayout(act)).also { act.setContentView(it); idle() }
    }

    private fun texts(g: View): List<String> =
        if (g is ViewGroup) (0 until g.childCount).flatMap { texts(g.getChildAt(it)) }
        else listOfNotNull((g as? TextView)?.takeIf { it.visibility == View.VISIBLE }?.text?.toString())

    /** 위젯 가운데 칸들을 놓인 차례대로: 줄마다 (칸 이름, 글 칸). 띠는 이름 대신 읽어 주는 글(contentDescription)로. */
    private fun widgetLayout(v: View): List<List<Pair<String, TextView>>> {
        val body = v.findViewById<ViewGroup>(R.id.widget_body)
        return (0 until body.childCount).map { i ->
            val row = body.getChildAt(i)
            if (row is TextView) listOf(row.contentDescription.toString() to row)
            else (row as ViewGroup).let { g ->
                (0 until g.childCount).map { g.getChildAt(it) }.filter { it.id == R.id.card_root }
                    .map { c -> c.findViewById<TextView>(R.id.card_label).text.toString() to c.findViewById<TextView>(R.id.card_text) }
            }
        }
    }
    private fun widgetParts(v: View) = widgetLayout(v).map { r -> r.map { it.first } }
    private fun widgetText(v: View, title: String) = widgetLayout(v).flatten().firstOrNull { it.first == title }?.second

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widgetHeader_isOnlyABigClockAndDate() {
        var v = widgetView()
        val time = v.findViewById<TextView>(R.id.widget_time)
        val date = v.findViewById<TextView>(R.id.widget_date)
        assertTrue("시각: ${time.text}", Regex("""(오전|오후) \d{1,2}:\d{2}""").matches(time.text))
        assertTrue("날짜: ${date.text}", Regex("""\d{1,2}월 \d{1,2}일 .요일""").matches(date.text))

        // "오후"는 작게, 숫자는 크게
        val small = (time.text as android.text.Spanned).let { t -> t.getSpans(0, t.length, android.text.style.RelativeSizeSpan::class.java).single().let { t.subSequence(t.getSpanStart(it), t.getSpanEnd(it)).toString() } }
        assertTrue("작게 쓰는 부분: '$small'", small == "오전 " || small == "오후 ")

        // 위젯 크기를 모를 때: 시각은 공지 한 줄의 두 배 남짓
        val sd = ctx.resources.displayMetrics.scaledDensity
        assertEquals(Prefs.ROW_SP[1] * NoticeWidget.TIME_SCALE, time.textSize / sd, 0.5f)
        assertEquals(Prefs.ROW_SP[1] * NoticeWidget.TIME_SCALE * NoticeWidget.DATE_RATIO, date.textSize / sd, 0.5f)

        // 아무것도 연결하지 않았을 때만 안내 글이 있다
        assertEquals(listOf(listOf("공지")), widgetParts(v))
        assertTrue(widgetText(v, "공지")!!.text.contains("아직 연결한 것이 없습니다"))
        assertEquals(View.GONE, v.findViewById<View>(R.id.widget_status).visibility)

        // 시간표만 연결해 쓰는 칠판: 반 코드를 넣으라는 글이 없고, 보일 것이 없으면 칸도 없다
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"충북","grade":1,"class":3}"""
        v = widgetView()
        assertEquals(View.GONE, v.findViewById<View>(R.id.widget_status).visibility)
        assertEquals(emptyList<List<String>>(), widgetParts(v))

        // 반을 연결했는데 끊겨 있으면 알린다. 공지가 없으면 "공지가 없습니다"
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.className = "1학년 3반"
        v = widgetView()
        assertEquals("인터넷 연결을 확인하는 중입니다", v.findViewById<TextView>(R.id.widget_status).text.toString())
        assertEquals("공지가 없습니다", widgetText(v, "공지")!!.text.toString())
        assertFalse("머리줄에 반 이름이나 제목을 두지 않는다", texts(v).any { it.contains("1학년 3반") || it.contains("우리 반") })
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widgetHeader_growsWithTheWidget() {
        // 위젯이 클수록 시각도 크다. 한 줄에 들어가는 너비와 높이의 6분의 1쯤 가운데 작은 쪽
        assertEquals(NoticeWidget.HEADER_HEIGHT * 300f, NoticeWidget.headerDp(960f, 300f), 0.01f)
        assertEquals((500f - 28f) / 7.6f, NoticeWidget.headerDp(500f, 600f), 0.01f)
        assertTrue(NoticeWidget.headerDp(1900f, 1000f) > 3 * NoticeWidget.headerDp(600f, 320f))
        assertEquals("아주 작은 위젯에서도 읽을 수 있게", 22f, NoticeWidget.headerDp(120f, 60f), 0.01f)

        val density = ctx.resources.displayMetrics.density
        val v = widgetView(android.util.SizeF(960f, 600f))
        assertEquals(NoticeWidget.headerDp(960f, 600f), v.findViewById<TextView>(R.id.widget_time).textSize / density, 0.5f)
        assertEquals(NoticeWidget.headerDp(960f, 600f) * NoticeWidget.DATE_RATIO, v.findViewById<TextView>(R.id.widget_date).textSize / density, 0.5f)

        // 홈 화면에 주는 크기별 묶음: 16벌을 넘지 않고(안드로이드의 한도), 가로가 커질수록 머리줄도 커진다
        assertTrue(NoticeWidget.SIZES.size in 8..16)
        val sizes = NoticeWidget.SIZES.map { NoticeWidget.headerDp(it.width, it.height) }
        assertEquals(sizes.sorted(), sizes)
        assertTrue("칠판만 한 위젯까지 마련한다", NoticeWidget.SIZES.last().width >= 1800f && sizes.last() > 140f)
        // 시각은 가장 큰 글자이되 지나치게 크지 않다: 공지 글자의 두 배에서 두 배 반 사이
        for (s in NoticeWidget.SIZES.filter { it.width >= 600f }) {
            val ratio = NoticeWidget.headerDp(s.width, s.height) / (WidgetRows.bodyDp(s.width, 1) * WidgetRows.BIG)
            assertTrue("너비 ${s.width}: 시각이 공지 글자의 ${ratio}배", ratio in 2.0f..2.6f)
        }
        // 묶음째로 만들어도 그려진다 (크기를 모르는 곳에서는 가장 작은 벌이 쓰인다)
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val built = NoticeWidget.build(ctx, 7).apply(act, FrameLayout(act))
        assertEquals(sizes.first(), built.findViewById<TextView>(R.id.widget_time).textSize / density, 0.5f)
    }

    private fun View.shown(id: Int) = findViewById<View>(id).visibility == View.VISIBLE
    private fun View.text(id: Int) = findViewById<TextView>(id).text.toString().replace('\u00A0', ' ')
    private fun TextView.plain() = text.toString().replace('\u00A0', ' ').replace("\u2060", "").replace("\n \n", "\n\n")

    @Test fun widgetParts_orderAndRows() {
        // 고른 것이 없으면 기본 차례, 모두 켬
        assertEquals(WidgetParts.DEFAULT.map { WidgetParts.Choice(it, true) }, WidgetParts.load(prefs))
        // 적어 둔 차례대로. 모르는 이름과 겹친 것은 버리고, 빠진 칸은 뒤에 켠 채로
        prefs.widgetParts = "meal, -tt,bogus,meal,-x"
        assertEquals(
            listOf("meal" to true, "tt" to false, "notice" to true, "perf" to true, "letter" to true, "dday" to true),
            WidgetParts.load(prefs).map { it.part.key to it.on },
        )
        WidgetParts.save(prefs, WidgetParts.load(prefs))
        assertEquals("meal,-tt,notice,perf,letter,dday", prefs.widgetParts)
        assertEquals("급식, 공지, 수행평가, 가정통신문, D-day", WidgetParts.summary(WidgetParts.load(prefs)))
        assertEquals(listOf(WidgetPart.MEAL, WidgetPart.NOTICE, WidgetPart.PERF, WidgetPart.LETTER, WidgetPart.DDAY), WidgetParts.shown(prefs))

        // 띠는 혼자 한 줄, 판은 둘씩 (다음이 띠이거나 끝이면 혼자). D-day 는 머리줄에 놓으므로 줄을 만들지 않는다
        val p = WidgetPart.values().associateBy { it.key }
        fun rows(vararg k: String) = WidgetParts.rows(k.map { p.getValue(it) }).map { r -> r.joinToString("+") { it.key } }
        assertEquals(listOf("tt", "notice+meal", "perf+letter"), rows("tt", "notice", "meal", "perf", "letter", "dday"))
        assertEquals(listOf("notice", "tt", "meal+perf", "letter"), rows("notice", "tt", "meal", "perf", "dday", "letter"))
        assertEquals(emptyList<String>(), rows())
        // 남는 높이는 공지가 든 줄이, 공지가 없으면 마지막 판 줄이 받는다. 띠뿐이면 없다
        assertEquals(1, WidgetParts.fillRow(WidgetParts.rows(listOf(WidgetPart.TT, WidgetPart.MEAL, WidgetPart.NOTICE, WidgetPart.DDAY))))
        assertEquals(2, WidgetParts.fillRow(WidgetParts.rows(listOf(WidgetPart.MEAL, WidgetPart.TT, WidgetPart.PERF, WidgetPart.DDAY))))
        assertEquals(-1, WidgetParts.fillRow(WidgetParts.rows(listOf(WidgetPart.TT, WidgetPart.DDAY))))
    }

    /** 위젯 시험에 쓰는 자료: 공지 셋, 급식, 수행평가 둘, 가정통신문, 학사일정(겨울방학), 생일과 방과후 휴강(위젯에는 나오지 않는다). */
    private fun widgetSample(today: LocalDate, now: Long) {
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.connected = true
        prefs.noticesJson = sample(now)
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        Meals.save(prefs, Meals.parseDay(MealsTest.MEALS, today.toString()))
        Schedule.save(prefs, Schedule.Stored(today, today.plusDays(42), listOf(
            Schedule.Event(today, "학급 자치회", false),
            Schedule.Event(today.plusDays(2), "토요휴업일", true),
            Schedule.Event(today.plusDays(5), "동아리 발표회", false),
            Schedule.Event(today.plusDays(20), "겨울방학식", false),
        )))
        Perfs.add(prefs, "국어", "독서 보고서", today.plusDays(2), today)
        val md = { d: LocalDate -> "%02d-%02d".format(d.monthValue, d.dayOfMonth) }
        prefs.classJson = JSONObject()
            .put("letters", JSONObject().put("l1", JSONObject().put("text", "체험학습 동의서").put("date", today.plusDays(1).toString())))
            .put("birthdays", JSONObject().put("b1", JSONObject().put("name", "김민지").put("md", md(today))))
            .put("perfs", JSONObject().put("p1", JSONObject().put("subject", "수학").put("text", "단원 평가").put("date", today.plusDays(4).toString())))
            .put("on", JSONObject().put("mealboth", true)) // 점심·저녁 함께 보기를 켠 반 (시험이 도는 시각과 상관없게)
            .toString()
        prefs.schoolJson = JSONObject()
            .put("afterOff", JSONObject().put("x", JSONObject().put("date", today.toString()).put("name", "영어 회화")))
            .toString()
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_showsTheChosenParts_inPanelsAndStrips() {
        val now = System.currentTimeMillis()
        val today = LocalDate.now(SchoolZone)
        widgetSample(today, now)

        // 기본 차례: 공지·급식 / 수행평가·가정통신문 (시간표는 연결하지 않아서 빠진다). D-day 는 칸 없이 날짜 옆에
        var v = widgetView()
        assertEquals(listOf(listOf("공지", "급식"), listOf("수행평가", "가정통신문")), widgetParts(v))
        assertEquals("긴급 철수 교무실로\n\n체육복 챙기기\n\n수행평가 제출  ${Notices.dday("2999-01-01", now)}", widgetText(v, "공지")!!.plain())
        val urgent = widgetText(v, "공지")!!.text as android.text.Spanned
        assertEquals("“긴급”은 분홍 분필 빛깔", ctx.getColor(R.color.chalk_pink), urgent.getSpans(0, 2, android.text.style.ForegroundColorSpan::class.java).single().foregroundColor)
        assertEquals("점심  혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스\n\n저녁  흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치", widgetText(v, "급식")!!.plain())
        assertEquals("D-2  국어 독서 보고서  ${Schedule.md(today.plusDays(2))}\nD-4  수학 단원 평가  ${Schedule.md(today.plusDays(4))}", widgetText(v, "수행평가")!!.plain())
        assertEquals("D-1  체험학습 동의서  ${Schedule.md(today.plusDays(1))}", widgetText(v, "가정통신문")!!.plain())
        val dday = v.findViewById<TextView>(R.id.widget_dday)
        assertTrue(v.shown(R.id.widget_dday))
        // 두 주 안에 기념일이 있는 날에 돌리면 그 D-day 하나가 학교 D-day 뒤에 붙는다
        val near = Anniversaries.near(today)?.let { "${it.name} ${if (it.date == today) "D-DAY" else "D-${java.time.temporal.ChronoUnit.DAYS.between(today, it.date)}"}" }
        assertEquals(listOfNotNull("겨울방학 D-20", near).joinToString(WidgetRows.DDAY_SEP), dday.plain())
        assertEquals("D-day 는 날짜와 같은 머리줄에 있다", v.findViewById<View>(R.id.widget_head_side), dday.parent)
        // 수업 중에 보기에 맞지 않는 방과후 휴강, 생일은 위젯에 없다
        assertFalse(texts(v).any { it.contains("영어 회화") || it.contains("김민지") || it.contains("방과후") || it.contains("생일") })
        assertFalse(v.shown(R.id.widget_status))

        // 판 이름은 칸마다 다른 색분필 빛깔, 공지 판은 옆 판보다 넓고 남는 높이를 받는다
        val body = v.findViewById<ViewGroup>(R.id.widget_body)
        val first = body.getChildAt(0) as ViewGroup
        assertEquals(1f, (first.layoutParams as android.widget.LinearLayout.LayoutParams).weight)
        assertEquals(0f, (body.getChildAt(1).layoutParams as android.widget.LinearLayout.LayoutParams).weight)
        val cards = (0 until first.childCount).map { first.getChildAt(it) }.filter { it.id == R.id.card_root }
        assertTrue((cards[0].layoutParams as android.widget.LinearLayout.LayoutParams).weight > (cards[1].layoutParams as android.widget.LinearLayout.LayoutParams).weight)
        assertEquals(ctx.getColor(R.color.chalk_mint), cards[1].findViewById<TextView>(R.id.card_label).currentTextColor)

        // 글자 크기: 위젯 크기를 모르면 설정의 글자 크기를 따르고, 공지는 크게, 급식은 조금 작게
        val sd = ctx.resources.displayMetrics.scaledDensity
        assertEquals(WidgetRows.fallbackSp(1) * WidgetRows.BIG, widgetText(v, "공지")!!.textSize / sd, 0.5f)
        assertEquals(WidgetRows.fallbackSp(1) * WidgetRows.MEAL, widgetText(v, "급식")!!.textSize / sd, 0.5f)
        assertEquals(WidgetRows.fallbackSp(1), widgetText(v, "수행평가")!!.textSize / sd, 0.5f)
        // 위젯 크기를 알면 그 크기에 맞춘다 (가로 1000dp 위젯의 줄글 20dp)
        val density = ctx.resources.displayMetrics.density
        assertEquals(20f, WidgetRows.bodyDp(1000f, 1), 0.01f)
        assertTrue(WidgetRows.bodyDp(1000f, 3) > WidgetRows.bodyDp(1000f, 1))
        v = widgetView(android.util.SizeF(1000f, 640f))
        assertEquals(20f, widgetText(v, "수행평가")!!.textSize / density, 0.5f)
        assertEquals(20f * WidgetRows.BIG, widgetText(v, "공지")!!.textSize / density, 0.5f)
        // 넉넉하면 줄 수를 묶지 않고, 판이 작으면 들어가는 줄 수만큼만 쓰고 끝을 줄인다
        assertEquals(Int.MAX_VALUE, widgetText(v, "공지")!!.maxLines)
        assertTrue("글에 맞춘 판은 넷째 줄까지 다 들어가면 줄이지 않는다", widgetText(v, "수행평가")!!.maxLines >= NoticeWidget.FIT_LINES)
        v = widgetView(android.util.SizeF(560f, 260f))
        assertTrue("작은 위젯: ${widgetText(v, "공지")!!.maxLines}줄", widgetText(v, "공지")!!.maxLines in 1..4)
        assertEquals(android.text.TextUtils.TruncateAt.END, widgetText(v, "공지")!!.ellipsize)

        // 칠판 앱 설정에서 고른 차례: D-day 를 맨 위로, 급식은 끄고, 공지는 수행평가 뒤로
        WidgetParts.save(prefs, listOf("dday", "perf", "notice", "-meal", "letter", "tt").map { WidgetParts.Choice(WidgetPart.of(it.removePrefix("-"))!!, !it.startsWith("-")) })
        v = widgetView()
        assertEquals(listOf(listOf("수행평가", "공지"), listOf("가정통신문")), widgetParts(v))
        assertEquals("공지가 든 줄이 남는 높이를 받는다", 1f, (v.findViewById<ViewGroup>(R.id.widget_body).getChildAt(0).layoutParams as android.widget.LinearLayout.LayoutParams).weight)
        assertTrue(v.shown(R.id.widget_dday))
        // D-day 를 끄면 날짜 옆도 빈다
        WidgetParts.save(prefs, listOf("perf", "notice", "letter", "-dday").map { WidgetParts.Choice(WidgetPart.of(it.removePrefix("-"))!!, !it.startsWith("-")) })
        assertFalse(widgetView().shown(R.id.widget_dday))
        prefs.widgetParts = ""

        // 한 끼씩 보이는 반(3.12부터 기본): 점심시간이 끝날 때까지는 점심만, 그 뒤에는 저녁만 (어느 끼니인지 앞에 적는다)
        val before = prefs.classJson
        prefs.classJson = JSONObject(prefs.classJson).apply { remove("on") }.toString()
        fun mealAt(h: Int, m: Int) = WidgetRows.build(ctx, prefs, today.atTime(h, m).atZone(SchoolZone).toInstant().toEpochMilli())[WidgetPart.MEAL].toString()
        assertEquals("점심\u00a0\u00a0혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스", mealAt(13, 19).replace("\u2060", ""))
        assertEquals("저녁\u00a0\u00a0흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치", mealAt(13, 20).replace("\u2060", ""))
        assertEquals("낱말 안에서는 줄이 바뀌지 않는다", "혼\u2060합\u2060잡\u2060곡\u2060밥,", mealAt(13, 19).substringAfterLast('\u00a0').substringBefore(' '))
        prefs.classJson = before

        // 입력 페이지에서 끈 칸은 위젯에서도 빠진다
        prefs.classJson = JSONObject(prefs.classJson).put("on", JSONObject().put("meal", false).put("dday", false).put("letter", false)).toString()
        assertEquals(listOf(listOf("공지", "수행평가")), widgetParts(widgetView()))

        // 저녁이 없는 날에는 점심만, 이름 없이. 보일 것이 없는 칸은 칸째로 없다
        prefs.classJson = ""
        Perfs.remove(prefs, Perfs.all(prefs).map { it.id }.toSet())
        Meals.save(prefs, Meals.Day(today.toString(), listOf("카레라이스"), emptyList()))
        Schedule.clear(prefs)
        v = widgetView()
        assertEquals(listOf(listOf("공지", "급식")), widgetParts(v))
        assertEquals("카레라이스", widgetText(v, "급식")!!.plain())

        // 공지가 없으면 알림판처럼 "공지가 없습니다"
        prefs.noticesJson = "{}"
        assertEquals("공지가 없습니다", widgetText(widgetView(), "공지")!!.plain())
    }

    @Test fun widgetLines_fitTheHeight() {
        // 한글은 한 글자, 영문·숫자는 반 글자 남짓으로 어림한다 (낱말 단위로 줄이 바뀌므로 너비는 90%만 친다)
        assertEquals(20f * WidgetRows.LINE, WidgetRows.height("가나다라", 20f, 100f), 0.01f)
        assertEquals(2 * 20f * WidgetRows.LINE, WidgetRows.height("가나다라마", 20f, 100f), 0.01f)
        assertEquals(20f * WidgetRows.LINE, WidgetRows.height("ab cd", 20f, 100f), 0.01f)
        assertEquals("가\u2060나 다", WidgetRows.words("가나 다"))
        assertEquals("ab, 가\u2060나", WidgetRows.words("ab, 가나"))
        // 항목 사이 틈 줄은 반 줄쯤
        assertEquals((2 + WidgetRows.GAP) * 20f * WidgetRows.LINE, WidgetRows.height("가나\n\n다라", 20f, 100f), 0.01f)
        // 다 들어가면 묶지 않고, 아니면 들어가는 데까지 (틈 줄도 한 줄로 센다)
        assertEquals(Int.MAX_VALUE, WidgetRows.maxLines("가나\n\n다라", 20f, 100f, 200f))
        assertEquals(3, WidgetRows.maxLines("가나\n\n다라\n\n마바", 20f, 100f, (2 + WidgetRows.GAP) * 20f * WidgetRows.LINE + 5f))
        assertEquals("틈 줄에서 끝나지 않는다", 1, WidgetRows.maxLines("가나\n\n다라", 20f, 100f, (1 + WidgetRows.GAP) * 20f * WidgetRows.LINE + 5f))
        assertEquals("한 줄도 안 들어가도 한 줄은 쓴다", 1, WidgetRows.maxLines("가나다라", 20f, 100f, 3f))
    }

    // 위젯 글은 앱 안에서 기기 글꼴로 실제로 놓아 잰다: 같은 글을 같은 크기·너비로 놓은 위젯의 글 칸과 높이·줄이 같아야 한다
    @Test @Config(sdk = [34], qualifiers = "ko-rKR") @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun widgetRuler_measuresLikeTheWidgetText() {
        val d = ctx.resources.displayMetrics.density
        val ruler = WidgetRows.Ruler(d)
        val text = android.text.SpannableStringBuilder("긴급 김철수 교무실로 와 주세요\n").apply {
            val from = length
            append(" \n")
            setSpan(android.text.style.RelativeSizeSpan(WidgetRows.GAP), from, length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append("체육복 챙겨 오기, 실내화도 꼭 챙겨 오세요")
        }
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val card = android.view.LayoutInflater.from(act).inflate(R.layout.widget_card, FrameLayout(act), false)
        val tv = card.findViewById<TextView>(R.id.card_text)
        val label = card.findViewById<TextView>(R.id.card_label)
        tv.setTextSize(android.util.TypedValue.COMPLEX_UNIT_DIP, 24f)
        tv.text = text
        label.setTextSize(android.util.TypedValue.COMPLEX_UNIT_DIP, 15f)
        label.text = "공지"
        val width = 220f
        for (t in listOf(tv, label)) t.measure(View.MeasureSpec.makeMeasureSpec((width * d).toInt(), View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        assertEquals(tv.measuredHeight / d, ruler.height(text, 24f, width), 1f)
        assertEquals(label.measuredHeight / d, ruler.label(15f), 1f)
        assertTrue("시험 글은 여러 줄이다", tv.lineCount >= 4)
        // 다 들어가면 묶지 않는다
        assertEquals(Int.MAX_VALUE, ruler.maxLines(text, 24f, width, tv.measuredHeight / d + 1f))
        // 틈 줄까지만 들어가는 높이면 틈 줄이 아니라 그 앞 항목의 끝에서 묶는다 ("…"이 빈 줄에 혼자 찍히지 않게)
        val gap = (0 until tv.lineCount).first { tv.text.subSequence(tv.layout.getLineStart(it), tv.layout.getLineEnd(it)).isBlank() }
        assertEquals(gap, ruler.maxLines(text, 24f, width, tv.layout.getLineBottom(gap) / d + 0.5f))
        // 다음 항목의 첫 줄까지 들어가면 거기까지
        assertEquals(gap + 2, ruler.maxLines(text, 24f, width, tv.layout.getLineBottom(gap + 1) / d + 0.5f))
    }

    /** 위젯을 w×h(dp) 크기로 실제로 재고 놓아 본 뒤, 판마다 글이 판 안에 들어가는지(아래가 잘리지 않는지) 본다. */
    private fun assertFits(w: Float, h: Float) {
        val dm = ctx.resources.displayMetrics
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val rv = android.widget.RemoteViews(ctx.packageName, R.layout.widget).also { NoticeWidget.fill(ctx, prefs, it, android.util.SizeF(w, h)) }
        val v = rv.apply(act, FrameLayout(act))
        v.measure(View.MeasureSpec.makeMeasureSpec((w * dm.density).toInt(), View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec((h * dm.density).toInt(), View.MeasureSpec.EXACTLY))
        v.layout(0, 0, v.measuredWidth, v.measuredHeight)
        val body = v.findViewById<ViewGroup>(R.id.widget_body)
        assertTrue("${w}x$h: 칸들이 위젯 안에 있다 (${body.bottom} > ${v.height})", body.bottom <= v.height)
        // 날짜 옆 D-day: 놓은 것은 잘리지 않고 다 보인다 (들어가지 않는 것은 아예 놓지 않는다)
        val dday = v.findViewById<TextView>(R.id.widget_dday)
        if (dday.visibility == View.VISIBLE) {
            assertTrue("${w}x$h: D-day 가 날짜 옆에 들어간다 (${dday.text})", dday.layout.getEllipsisCount(0) == 0 && dday.lineCount == 1)
            assertTrue("${w}x$h: D-day 가 머리줄 안에 있다", dday.right <= (dday.parent as View).width)
        }
        for ((title, text) in widgetLayout(v).flatten()) {
            val card = text.parent as? ViewGroup ?: continue
            if (card.id != R.id.card_root) continue
            val need = text.layout.getLineBottom(minOf(text.lineCount, text.maxLines) - 1) + text.paddingTop + text.paddingBottom
            assertTrue("${w}x$h $title: 글 ${need}px 이 글 칸 ${text.height}px 에 들어간다", need <= text.height + 1)
            assertTrue("${w}x$h $title: 글 칸이 판 밖으로 나가지 않는다 (${text.bottom} > ${card.height - card.paddingBottom})", text.bottom <= card.height - card.paddingBottom + 1)
        }
    }

    // 글자를 실제 글꼴로 재야 하므로 그림 그리기를 진짜로 한다 (기본 모드에서는 글자 높이가 가짜다)
    @Test @Config(sdk = [34], qualifiers = "ko-rKR") @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun widget_textNeverOverflowsItsPanel() {
        val now = System.currentTimeMillis()
        val today = LocalDate.now(SchoolZone)
        widgetSample(today, now)
        // 공지가 많고 긴 날
        prefs.noticesJson = JSONObject().apply {
            for (i in 1..9) put("n$i", JSONObject().put("text", "${i}번째 공지입니다. 내일까지 가정통신문 회신서를 담임 선생님께 꼭 내 주세요").put("showAt", now - 60_000).put("expireAt", now + 3_600_000))
        }.toString()
        for ((w, h) in listOf(620f to 330f, 760f to 420f, 960f to 540f, 1300f to 700f, 1800f to 1000f, 1000f to 900f)) assertFits(w, h)
        // 차례를 바꾸어도
        prefs.widgetParts = "notice,dday,meal,tt,perf,letter"
        for ((w, h) in listOf(620f to 330f, 960f to 540f, 1800f to 1000f)) assertFits(w, h)
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_buildsForEverySize_andOpensTheBoardOnTap() {
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.noticesJson = sample(System.currentTimeMillis())
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val v = NoticeWidget.build(ctx, 7).apply(act, FrameLayout(act))
        // 머리줄을 누르면 알림판이 열린다. 판을 눌러도 (위젯 전체가 눌림을 받는다)
        v.findViewById<View>(R.id.widget_header).performClick()
        idle()
        assertEquals(BoardActivity::class.java.name, shadowOf(act.application).nextStartedActivity?.component?.className)
        v.findViewById<View>(R.id.widget_root).performClick()
        idle()
        assertEquals(BoardActivity::class.java.name, shadowOf(act.application).nextStartedActivity?.component?.className)
        // 줄글 크기도 가장 작은 벌의 것
        val density = ctx.resources.displayMetrics.density
        assertEquals(WidgetRows.bodyDp(NoticeWidget.SIZES.first().width, 1) * WidgetRows.BIG, widgetText(v, "공지")!!.textSize / density, 0.5f)
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun settings_widgetParts_toggleAndReorder() {
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        val state = act.findViewById<TextView>(R.id.widget_setting)
        assertEquals("위젯에 보일 칸: 시간표, 공지, 급식, 수행평가, 가정통신문, D-day", state.text.toString())
        act.findViewById<Button>(R.id.btn_widget_parts).performClick()
        idle()
        val dialog = act.partsDialog!!
        assertTrue(dialog.isShowing)
        fun root() = dialog.findViewById<ViewGroup>(android.R.id.content)
        fun all(g: View): List<View> = if (g is ViewGroup) listOf(g) + (0 until g.childCount).flatMap { all(g.getChildAt(it)) } else listOf(g)
        fun boxes() = all(root()).filterIsInstance<CheckBox>()
        fun button(desc: String) = all(root()).filterIsInstance<Button>().single { it.contentDescription == desc }
        assertEquals(listOf("시간표", "공지", "급식", "수행평가", "가정통신문", "D-day (날짜 옆)"), boxes().map { it.text.toString() })
        assertFalse("맨 위 칸은 더 올릴 수 없다", button("시간표 위로").isEnabled)
        assertFalse("날짜 옆에 놓는 D-day 아래로는 못 내린다", button("가정통신문 아래로").isEnabled)
        assertTrue("D-day 는 차례가 없어 ▲▼ 가 없다", all(root()).filterIsInstance<Button>().none { it.contentDescription?.startsWith("D-day") == true })
        // 가정통신문을 두 번 올리고, 급식을 끈다
        button("가정통신문 위로").performClick()
        button("가정통신문 위로").performClick()
        idle()
        boxes().single { it.text == "급식" }.performClick()
        assertEquals(listOf("시간표", "공지", "가정통신문", "급식", "수행평가", "D-day (날짜 옆)"), boxes().map { it.text.toString() })
        dialog.getButton(android.content.DialogInterface.BUTTON_POSITIVE).performClick()
        idle()
        assertEquals("tt,notice,letter,-meal,perf,dday", prefs.widgetParts)
        assertEquals("위젯에 보일 칸: 시간표, 공지, 가정통신문, 수행평가, D-day", state.text.toString())

        // 취소하면 그대로, 처음대로를 누르면 기본 차례
        act.findViewById<Button>(R.id.btn_widget_parts).performClick()
        idle()
        boxes().forEach { if (it.isChecked) it.performClick() }
        act.partsDialog!!.getButton(android.content.DialogInterface.BUTTON_NEGATIVE).performClick()
        idle()
        assertEquals("tt,notice,letter,-meal,perf,dday", prefs.widgetParts)
        act.findViewById<Button>(R.id.btn_widget_parts).performClick()
        idle()
        act.partsDialog!!.getButton(android.content.DialogInterface.BUTTON_NEUTRAL).performClick()
        idle()
        assertEquals("", prefs.widgetParts)
        assertEquals("위젯에 보일 칸: 시간표, 공지, 급식, 수행평가, 가정통신문, D-day", state.text.toString())
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_noticeWithAddress_showsQrMarkInsteadOfTheAddress() {
        val now = System.currentTimeMillis()
        widgetSample(LocalDate.now(SchoolZone), now)
        prefs.noticesJson = """{"q": {"text": "만족도 조사 https://example.com/s1", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}, "due": "2999-01-01"}}"""
        val text = widgetText(widgetView(), "공지")!!
        // 위젯은 QR코드를 그리지 못하니 주소를 빼고 "QR"만 붙인다 (QR코드는 알림판 화면에 있다)
        assertEquals("만족도 조사 QR  ${Notices.dday("2999-01-01", now)}", text.plain())
        val spans = text.text as android.text.Spanned
        val at = spans.toString().indexOf("QR")
        assertEquals(ctx.getColor(R.color.chalk_mint), spans.getSpans(at, at + 2, android.text.style.ForegroundColorSpan::class.java).single().foregroundColor)
    }

    @Test fun banner_noticeWithAddress_showsTheTextOnly() {
        ShadowSettings.setCanDrawOverlays(true)
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        BannerOverlay(ctx).show(Notice("u9", "설문 오늘까지 https://example.com/s1", true, 0, 0, "", 60), 1, true)
        idle()
        val box = overlayViews(wm)[0] as LinearLayout
        assertEquals("설문 오늘까지", box.getChildAt(0).findViewById<TextView>(R.id.banner_text).text.toString())
    }

    @Test fun banner_showsOnTop_thenDisappearsByItself() {
        ShadowSettings.setCanDrawOverlays(true)
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val overlay = BannerOverlay(ctx)
        overlay.show(Notice("u1", "철수 교무실로", true, 0, 0, "", 60), 1, true)
        overlay.show(Notice("u2", "영희도 교무실로", true, 0, 0, "", 120), 1, false)
        idle()
        val views = overlayViews(wm)
        assertEquals(1, views.size)
        val box = views[0] as LinearLayout
        assertEquals(2, box.childCount)
        assertEquals("철수 교무실로", box.getChildAt(0).findViewById<TextView>(R.id.banner_text).text.toString())
        val lp = box.layoutParams as WindowManager.LayoutParams
        assertEquals(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, lp.type)
        assertTrue(lp.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE != 0)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(61))
        assertEquals("첫 번째 띠는 60초 뒤 사라짐", 1, box.childCount)
        assertEquals("영희도 교무실로", box.getChildAt(0).findViewById<TextView>(R.id.banner_text).text.toString())

        // "확인"을 누르면 바로 닫히고, 띠가 하나도 없으면 창도 없어진다
        assertEquals("확인", box.getChildAt(0).findViewById<TextView>(R.id.banner_close).text.toString())
        box.getChildAt(0).findViewById<View>(R.id.banner_close).performClick()
        assertEquals(0, overlayViews(wm).size)
    }

    @Test fun banner_confirmButton_reportsTheNotice_butTimingOutDoesNot() {
        ShadowSettings.setCanDrawOverlays(true)
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val seen = ArrayList<String>()
        val overlay = BannerOverlay(ctx) { seen.add(it.id) }
        overlay.show(Notice("u1", "철수 교무실로", true, 0, 0, "", 60), 1, false)
        overlay.show(Notice("u2", "영희도 교무실로", true, 0, 0, "", 120), 1, false)
        idle()
        val box = overlayViews(wm)[0] as LinearLayout
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(61))
        assertEquals("저절로 사라진 띠는 확인이 아니다", emptyList<String>(), seen)
        box.getChildAt(0).findViewById<View>(R.id.banner_close).performClick()
        assertEquals(listOf("u2"), seen)
    }

    @Test fun board_urgentConfirm_fromTheScreen_isKeptOnTheBoard() {
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.noticesJson = sample(System.currentTimeMillis())
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        fun seenOf(id: String) = JSONObject(bridge(act).data()).getJSONArray("notices").let { a -> List(a.length()) { a.getJSONObject(it) } }.first { it.getString("id") == id }.getBoolean("seen")
        assertFalse(seenOf("b"))
        val rev = prefs.sp.getInt("rev", 0)
        bridge(act).seen("a") // 긴급이 아닌 공지는 받지 않는다
        bridge(act).seen("nope")
        assertEquals(emptySet<String>(), prefs.seen)
        assertEquals(rev, prefs.sp.getInt("rev", 0))
        bridge(act).seen("b")
        assertEquals(setOf("b"), prefs.seen)
        assertTrue("화면을 다시 그리게 알린다", prefs.sp.getInt("rev", 0) > rev)
        assertTrue(seenOf("b"))
        assertFalse(seenOf("a"))
    }

    @Test fun banner_withoutPermission_fallsBackToNotification() {
        ShadowSettings.setCanDrawOverlays(false)
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        BannerOverlay(ctx).show(Notice("u1", "철수 교무실로", true, 0, 0, "", 60), 1, false)
        idle()
        assertEquals(0, overlayViews(wm).size)
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        assertEquals(1, shadowOf(nm).allNotifications.size)
    }
    // ---------------------------------------------------------------- 즐겨찾는 앱

    /** 칠판에 앱 하나가 깔린 것처럼 한다 (홈 화면에 아이콘이 있는 앱). */
    private fun install(pkg: String, label: String) {
        val pm = shadowOf(ctx.packageManager)
        val comp = ComponentName(pkg, "$pkg.Main")
        pm.addActivityIfNotPresent(comp).nonLocalizedLabel = label
        pm.addIntentFilterForActivity(comp, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
    }

    @Test fun favoriteApps_areChosenInSettings_andOpenFromBoardAndWidget() {
        val names = listOf("하마 그림판", "가나 브라우저", "다람 동영상", "라온 발표", "마루 문서", "바다 계산기", "사과 타이머",
            "아라 사전", "자두 메모", "차차 지도", "카카 음악")
        names.forEachIndexed { i, n -> install("com.example.app$i", n) }

        // 설정: 깔린 앱이 이름순으로 나오고(이 앱은 빠진다), 10개까지만 고를 수 있다
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        assertTrue(act.findViewById<TextView>(R.id.apps_setting).text.contains("즐겨찾는 앱을 고르면"))
        act.findViewById<Button>(R.id.btn_apps).performClick()
        val dialog = act.appsDialog!!
        val list = dialog.listView
        assertEquals(names.sorted(), List(list.adapter.count) { list.adapter.getItem(it).toString() })
        assertEquals(10, FavApps.MAX)
        for (i in 0 until 11) shadowOf(list).performItemClick(i)
        assertEquals("열한째는 도로 꺼진다", 10, (0 until 11).count { list.isItemChecked(it) })
        assertEquals("${FavApps.MAX}개까지 고를 수 있습니다", ShadowToast.getTextOfLatestToast())
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        idle()
        val chosen = names.sorted().take(10).map { n -> "com.example.app${names.indexOf(n)}" }
        assertEquals(chosen.joinToString(","), prefs.apps)
        assertEquals("즐겨찾는 앱: ${names.sorted().take(10).joinToString(", ")}", act.findViewById<TextView>(R.id.apps_setting).text.toString())

        // 위젯: 10개가 다 놓인다. 이름까지 한 줄에 넘치면 아이콘만 (몇 개 안 되면 이름도: 아래에서 본다)
        val slots = listOf(R.id.widget_app1, R.id.widget_app2, R.id.widget_app3, R.id.widget_app4, R.id.widget_app5,
            R.id.widget_app6, R.id.widget_app7, R.id.widget_app8, R.id.widget_app9, R.id.widget_app10)
        var v = widgetView(android.util.SizeF(800f, 400f))
        assertTrue(slots.all { v.shown(it) })
        assertFalse("좁으면 이름 없이 아이콘만", v.shown(R.id.widget_app10_label) || v.shown(R.id.widget_app1_label))
        assertEquals("${names.sorted()[9]} 열기", v.findViewById<View>(R.id.widget_app10).contentDescription)
        val ruler = WidgetRows.Ruler(ctx.resources.displayMetrics.density)
        assertTrue("크기를 모르면 6개까지 이름", NoticeWidget.appLabelsFit(List(6) { "가나 브라우저" }, null, 16f, ruler))
        assertFalse(NoticeWidget.appLabelsFit(List(7) { "가나 브라우저" }, null, 16f, ruler))
        prefs.apps = chosen.take(6).joinToString(",")

        // 다시 고를 때: 남긴 것은 원래 자리에, 새로 고른 것은 뒤에
        FavApps.save(prefs, listOf("com.example.app6", chosen[2], chosen[0]))
        assertEquals(listOf(chosen[0], chosen[2], "com.example.app6"), FavApps.chosen(prefs))

        // 알림판 화면: 아이콘 그림과 이름을 넘기고, 누르면 그 앱이 열린다. 고르지 않은 앱은 열지 않는다
        val board = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        idle()
        assertEquals(prefs.apps, JSONObject(bridge(board).data()).getString("appsKey"))
        val apps = org.json.JSONArray(bridge(board).apps())
        assertEquals(listOf("가나 브라우저", "라온 발표", "사과 타이머"), List(apps.length()) { apps.getJSONObject(it).getString("label") })
        assertTrue(apps.getJSONObject(0).getString("icon").startsWith("data:image/png;base64,"))
        while (shadowOf(board).nextStartedActivity != null) Unit // 처음 열 때 띄운 것은 비운다
        bridge(board).launch("com.example.app6")
        idle()
        assertEquals("com.example.app6", shadowOf(board).nextStartedActivity?.component?.packageName)
        bridge(board).launch("com.example.app0") // 고르지 않은 앱
        idle()
        assertNull(shadowOf(board).nextStartedActivity)
        assertEquals("이 앱을 열 수 없습니다", ShadowToast.getTextOfLatestToast())

        // 알림판에서 끌어서 자리를 바꾸면 그 순서로 적는다. 고르지 않은 앱이나 엉뚱한 값은 무시한다
        bridge(board).reorder("""["com.example.app6","com.example.app0","${chosen[0]}","${chosen[2]}","com.example.app6"]""")
        idle()
        assertEquals(listOf("com.example.app6", chosen[0], chosen[2]), FavApps.chosen(prefs))
        assertEquals(prefs.apps, JSONObject(bridge(board).data()).getString("appsKey"))
        assertEquals(listOf("사과 타이머", "가나 브라우저", "라온 발표"), org.json.JSONArray(bridge(board).apps()).let { a -> List(a.length()) { a.getJSONObject(it).getString("label") } })
        bridge(board).reorder("끌다 만 것")
        bridge(board).reorder("""["${chosen[2]}"]""") // 일부만 오면 그것을 앞으로, 나머지는 그대로 뒤에
        idle()
        assertEquals(listOf(chosen[2], "com.example.app6", chosen[0]), FavApps.chosen(prefs))
        assertFalse("같은 순서면 바꾸지 않는다", FavApps.reorder(prefs, FavApps.chosen(prefs)))

        // 고른 뒤에 지워진 앱은 건너뛴다. 순서를 바꿔도 목록에서 사라지지 않는다
        prefs.apps = "com.example.gone,${chosen[0]},${chosen[2]}"
        assertEquals(listOf("가나 브라우저", "라온 발표"), FavApps.shown(ctx, prefs).map { it.label })
        assertTrue(FavApps.reorder(prefs, listOf(chosen[2], chosen[0])))
        assertEquals("${chosen[2]},${chosen[0]},com.example.gone", prefs.apps)
        prefs.apps = "com.example.gone,${chosen[0]},${chosen[2]}"

        // 위젯: 맨 아래에 아이콘과 이름. 고른 것이 없으면 줄째로 없다
        v = widgetView(android.util.SizeF(1000f, 500f))
        assertTrue(v.shown(R.id.widget_apps))
        assertEquals(listOf(true, true, false), listOf(R.id.widget_app1, R.id.widget_app2, R.id.widget_app3).map { v.shown(it) })
        assertEquals("가나 브라우저", v.text(R.id.widget_app1_label))
        assertTrue("둘뿐이면 이름도 보인다", v.shown(R.id.widget_app1_label) && v.shown(R.id.widget_app2_label))
        assertEquals("가나 브라우저 열기", v.findViewById<View>(R.id.widget_app1).contentDescription)
        prefs.apps = ""
        v = widgetView()
        assertFalse(v.shown(R.id.widget_apps))
        assertEquals("[]", bridge(board).apps())
    }

}
