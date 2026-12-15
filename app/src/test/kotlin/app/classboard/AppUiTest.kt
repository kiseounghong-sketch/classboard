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
            assertTrue(state, state.contains("오늘 급식: 받았습니다 (중식 5가지, 석식 4가지)"))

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
        waitFor("설정을 열면 새 화면이 있는지 확인한다") { idle(); prefs.screenError.isNotEmpty() }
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
        val pick = body.getChildAt(2) as Button
        val message = body.getChildAt(3) as TextView
        val ok = dialog.getButton(AlertDialog.BUTTON_POSITIVE)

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
        ok.performClick()
        idle()
        assertFalse(dialog.isShowing)
        val saved = Perfs.all(prefs).single()
        assertEquals(listOf("국어", "독서 보고서 제출", day.toString()), listOf(saved.subject, saved.text, saved.date))
    }

    private fun widgetView(headerDp: Float? = null, bodyDp: Float? = null): View {
        val rv = android.widget.RemoteViews(ctx.packageName, R.layout.widget).also { NoticeWidget.fill(ctx, prefs, it, headerDp, bodyDp) }
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        return rv.apply(act, FrameLayout(act)).also { act.setContentView(it); idle() }
    }

    private fun texts(g: View): List<String> =
        if (g is ViewGroup) (0 until g.childCount).flatMap { texts(g.getChildAt(it)) }
        else listOfNotNull((g as? TextView)?.takeIf { it.visibility == View.VISIBLE }?.text?.toString())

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

        // 아무것도 연결하지 않았을 때만 목록 자리에 안내 글이 있다. "새 알림이 없습니다"도 띄우지 않는다
        assertTrue(v.findViewById<TextView>(R.id.widget_empty).text.contains("아직 연결한 것이 없습니다"))
        assertEquals(View.GONE, v.findViewById<View>(R.id.widget_status).visibility)

        // 시간표만 연결해 쓰는 칠판: 반 코드를 넣으라는 글이 없다
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"충북","grade":1,"class":3}"""
        v = widgetView()
        assertEquals(View.GONE, v.findViewById<View>(R.id.widget_status).visibility)
        assertEquals("", v.findViewById<TextView>(R.id.widget_empty).text.toString())

        // 반을 연결했는데 끊겨 있으면 알린다
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.className = "1학년 3반"
        v = widgetView()
        assertEquals("인터넷 연결을 확인하는 중입니다", v.findViewById<TextView>(R.id.widget_status).text.toString())
        assertEquals("공지가 없습니다", v.findViewById<TextView>(R.id.widget_empty).text.toString())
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
        val v = widgetView(NoticeWidget.headerDp(960f, 600f))
        assertEquals(NoticeWidget.HEADER_HEIGHT * 600f, v.findViewById<TextView>(R.id.widget_time).textSize / density, 0.5f)
        assertEquals(NoticeWidget.HEADER_HEIGHT * 600f * NoticeWidget.DATE_RATIO, v.findViewById<TextView>(R.id.widget_date).textSize / density, 0.5f)

        // 홈 화면에 주는 크기별 묶음: 16벌을 넘지 않고(안드로이드의 한도), 가로가 커질수록 머리줄도 커진다
        assertTrue(NoticeWidget.SIZES.size in 8..16)
        val sizes = NoticeWidget.SIZES.map { NoticeWidget.headerDp(it.width, it.height) }
        assertEquals(sizes.sorted(), sizes)
        assertTrue("칠판만 한 위젯까지 마련한다", NoticeWidget.SIZES.last().width >= 1800f && sizes.last() > 140f)
        // 시각은 가장 큰 글자이되 지나치게 크지 않다: 공지 글자의 두 배에서 두 배 반 사이, 날짜와 D-day 는 그 옆에 두 줄로 들어간다
        for (s in NoticeWidget.SIZES.filter { it.width >= 600f }) {
            val ratio = NoticeWidget.headerDp(s.width, s.height) / (WidgetRows.bodyDp(s.width, 1) * WidgetRows.BIG)
            assertTrue("너비 ${s.width}: 시각이 공지 글자의 ${ratio}배", ratio in 2.0f..2.6f)
        }
        assertTrue(NoticeWidget.DATE_RATIO + NoticeWidget.DDAY_RATIO <= 0.7f)
        // 묶음째로 만들어도 그려진다 (크기를 모르는 곳에서는 가장 작은 벌이 쓰인다)
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val built = NoticeWidget.build(ctx, 7).apply(act, FrameLayout(act))
        assertEquals(sizes.first(), built.findViewById<TextView>(R.id.widget_time).textSize / density, 0.5f)
    }

    /** 위젯 목록을 채우는 서비스가 만든 줄들을 (이름표, 내용) 으로 읽는다. part 는 왼쪽 공지 또는 오른쪽 칸. */
    private fun widgetRows(part: String, bodyDp: Float = -1f): List<Pair<String, TextView>> {
        val svc = Robolectric.buildService(NoticeWidgetService::class.java).create().get()
        val factory = svc.onGetViewFactory(Intent().putExtra(NoticeWidget.EXTRA_BODY_DP, bodyDp).putExtra(NoticeWidget.EXTRA_PART, part))
        factory.onCreate()
        factory.onDataSetChanged()
        assertNull(factory.getViewAt(factory.count))
        return List(factory.count) { i ->
            val row = factory.getViewAt(i)!!.apply(ctx, FrameLayout(ctx))
            val label = row.findViewById<TextView>(R.id.row_label)
            (if (label.visibility == View.VISIBLE) label.text.toString() else "") to row.findViewById<TextView>(R.id.row_body)
        }
    }

    private fun notices() = widgetRows(NoticeWidget.PART_NOTICES)
    private fun side() = widgetRows(NoticeWidget.PART_SIDE)
    private fun View.shown(id: Int) = findViewById<View>(id).visibility == View.VISIBLE
    private fun View.text(id: Int) = findViewById<TextView>(id).text.toString().replace('\u00A0', ' ')

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_showsEverythingTheBoardScreenShows() {
        assertEquals("연결한 것이 없으면 줄도 없다", 0, notices().size + side().size)
        var v = widgetView()
        assertFalse(v.shown(R.id.widget_side) || v.shown(R.id.widget_side_line) || v.shown(R.id.widget_bottom))

        val now = System.currentTimeMillis()
        val today = LocalDate.now(SchoolZone)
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
        // 입력 페이지에서 넣은 것: 가정통신문, 생일, 수행평가, 방과후 휴강
        val md = { d: LocalDate -> "%02d-%02d".format(d.monthValue, d.dayOfMonth) }
        prefs.classJson = JSONObject()
            .put("letters", JSONObject().put("l1", JSONObject().put("text", "체험학습 동의서").put("date", today.plusDays(1).toString())))
            .put("birthdays", JSONObject()
                .put("b1", JSONObject().put("name", "김민지").put("md", md(today)))
                .put("b2", JSONObject().put("name", "이서준").put("md", md(today.plusDays(3))))
                .put("b3", JSONObject().put("name", "박하늘").put("md", md(today.plusDays(30)))))
            .put("perfs", JSONObject().put("p1", JSONObject().put("subject", "수학").put("text", "단원 평가").put("date", today.plusDays(4).toString())))
            .toString()
        prefs.schoolJson = JSONObject()
            .put("afterOff", JSONObject().put("x", JSONObject().put("date", today.toString()).put("name", "영어 회화"))
                .put("y", JSONObject().put("date", today.plusDays(1).toString()).put("name", "내일 휴강인 강좌")))
            .toString()

        // 왼쪽: 공지 (이름표 없이 크게)
        val left = notices()
        assertEquals(
            listOf("" to "긴급 철수 교무실로", "" to "체육복 챙기기", "" to "수행평가 제출  ${Notices.dday("2999-01-01", now)}"),
            left.map { it.first to it.second.text.toString() },
        )
        val urgent = left[0].second.text as android.text.Spanned
        assertEquals("“긴급”은 분홍 분필 빛깔", ctx.getColor(R.color.chalk_pink), urgent.getSpans(0, 2, android.text.style.ForegroundColorSpan::class.java).single().foregroundColor)

        // 오른쪽: 방과후 휴강, 생일, 급식
        val right = side()
        assertEquals(
            listOf(
                "방과후" to "영어 회화 휴강",
                "생일" to "🎂 김민지 생일 축하해요 🎉\nD-3  이서준  ${Schedule.md(today.plusDays(3))}",
                "중식" to "혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스",
                "석식" to "흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치",
            ),
            right.map { it.first to it.second.text.toString() },
        )

        // 머리줄 날짜 아래에 D-day, 맨 아래에 수행평가(칠판에서 등록한 것과 입력 페이지에서 넣은 것)·가정통신문. 학사일정 줄은 없다
        v = widgetView()
        assertTrue(v.shown(R.id.widget_side) && v.shown(R.id.widget_side_line) && v.shown(R.id.widget_bottom))
        assertEquals("겨울방학 D-20", v.text(R.id.widget_dday))
        assertEquals("D-2 국어 독서 보고서 ${Schedule.md(today.plusDays(2))}       D-4 수학 단원 평가 ${Schedule.md(today.plusDays(4))}", v.text(R.id.widget_perf_text))
        assertEquals("D-1 체험학습 동의서 ${Schedule.md(today.plusDays(1))}", v.text(R.id.widget_letter_text))
        assertFalse(v.shown(R.id.widget_status))

        // 글자 크기: 위젯 크기를 모르면 설정의 글자 크기를 따르고, 공지는 다른 줄보다 크다
        val sd = ctx.resources.displayMetrics.scaledDensity
        assertEquals(WidgetRows.fallbackSp(1) * WidgetRows.BIG, left[0].second.textSize / sd, 0.5f)
        assertEquals(WidgetRows.fallbackSp(1), right[0].second.textSize / sd, 0.5f)
        assertEquals("급식 줄은 조금 작게", WidgetRows.fallbackSp(1) * WidgetRows.MEAL, right[2].second.textSize / sd, 0.5f)
        // 위젯 크기를 알면 그 크기에 맞춘다 (가로 1000dp 위젯의 줄글 20dp)
        val density = ctx.resources.displayMetrics.density
        assertEquals(20f, WidgetRows.bodyDp(1000f, 1), 0.01f)
        assertTrue(WidgetRows.bodyDp(1000f, 3) > WidgetRows.bodyDp(1000f, 1))
        assertEquals(20f, widgetRows(NoticeWidget.PART_SIDE, 20f)[0].second.textSize / density, 0.5f)
        assertEquals(20f, widgetView(100f, 20f).findViewById<TextView>(R.id.widget_perf_text).textSize / density, 0.5f)

        // "중식·석식 함께 보기"를 끈 반: 점심시간이 끝날 때까지는 중식만, 그 뒤에는 석식만
        val before = prefs.classJson
        prefs.classJson = JSONObject(prefs.classJson).put("on", JSONObject().put("mealboth", false)).toString()
        fun mealsAt(h: Int, m: Int) = WidgetRows.build(ctx, prefs, today.atTime(h, m).atZone(SchoolZone).toInstant().toEpochMilli())
            .side.map { it.label }.filter { it == "중식" || it == "석식" }
        assertEquals(listOf("중식"), mealsAt(13, 19))
        assertEquals(listOf("석식"), mealsAt(13, 20))
        prefs.classJson = before
        assertEquals(listOf("중식", "석식"), mealsAt(13, 20))

        // 입력 페이지에서 끈 칸은 위젯에서도 빠진다
        prefs.classJson = JSONObject(prefs.classJson).put("on", JSONObject().put("meal", false).put("bday", false).put("dday", false).put("letter", false)).toString()
        assertEquals(listOf("방과후"), side().map { it.first })
        v = widgetView()
        assertTrue(v.shown(R.id.widget_perf))
        assertFalse(v.shown(R.id.widget_letter) || v.shown(R.id.widget_dday))

        // 석식이 없는 날에는 그 줄만 빠진다. 아래에 둘 것이 없으면 아래 칸도 없다
        prefs.classJson = ""
        Perfs.remove(prefs, Perfs.all(prefs).map { it.id }.toSet())
        Meals.save(prefs, Meals.Day(today.toString(), listOf("카레라이스"), emptyList()))
        assertEquals(listOf("중식" to "카레라이스"), side().filter { it.first == "중식" || it.first == "석식" }.map { it.first to it.second.text.toString() })
        Schedule.clear(prefs)
        assertFalse(widgetView().shown(R.id.widget_bottom))

        // 공지가 없으면 알림판처럼 "공지가 없습니다"
        prefs.noticesJson = "{}"
        assertEquals(0, notices().size)
        assertEquals("공지가 없습니다", widgetView().text(R.id.widget_empty))
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_buildsForEverySize_andOpensTheBoardOnTap() {
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.noticesJson = sample(System.currentTimeMillis())
        val act = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val v = NoticeWidget.build(ctx, 7).apply(act, FrameLayout(act))
        // 머리줄을 누르면 알림판이 열린다
        v.findViewById<View>(R.id.widget_header).performClick()
        idle()
        assertEquals(BoardActivity::class.java.name, shadowOf(act.application).nextStartedActivity?.component?.className)
        // 줄글 크기도 가장 작은 벌의 것
        val density = ctx.resources.displayMetrics.density
        assertEquals(WidgetRows.bodyDp(NoticeWidget.SIZES.first().width, 1), v.findViewById<TextView>(R.id.widget_empty).textSize / density, 0.5f)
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

        // ✕ 를 누르면 바로 닫히고, 띠가 하나도 없으면 창도 없어진다
        box.getChildAt(0).findViewById<View>(R.id.banner_close).performClick()
        assertEquals(0, overlayViews(wm).size)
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
        val names = listOf("하마 그림판", "가나 브라우저", "다람 동영상", "라온 발표", "마루 문서", "바다 계산기", "사과 타이머")
        names.forEachIndexed { i, n -> install("com.example.app$i", n) }

        // 설정: 깔린 앱이 이름순으로 나오고(이 앱은 빠진다), 6개까지만 고를 수 있다
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        idle()
        assertTrue(act.findViewById<TextView>(R.id.apps_setting).text.contains("즐겨찾는 앱을 고르면"))
        act.findViewById<Button>(R.id.btn_apps).performClick()
        val dialog = act.appsDialog!!
        val list = dialog.listView
        assertEquals(names.sorted(), List(list.adapter.count) { list.adapter.getItem(it).toString() })
        for (i in 0 until 7) shadowOf(list).performItemClick(i)
        assertEquals("일곱째는 도로 꺼진다", 6, (0 until 7).count { list.isItemChecked(it) })
        assertEquals("${FavApps.MAX}개까지 고를 수 있습니다", ShadowToast.getTextOfLatestToast())
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        idle()
        val chosen = names.sorted().take(6).map { n -> "com.example.app${names.indexOf(n)}" }
        assertEquals(chosen.joinToString(","), prefs.apps)
        assertEquals("즐겨찾는 앱: ${names.sorted().take(6).joinToString(", ")}", act.findViewById<TextView>(R.id.apps_setting).text.toString())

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
        var v = widgetView(headerDp = 60f, bodyDp = 20f)
        assertTrue(v.shown(R.id.widget_apps))
        assertEquals(listOf(true, true, false), listOf(R.id.widget_app1, R.id.widget_app2, R.id.widget_app3).map { v.shown(it) })
        assertEquals("가나 브라우저", v.text(R.id.widget_app1_label))
        assertEquals("가나 브라우저 열기", v.findViewById<View>(R.id.widget_app1).contentDescription)
        prefs.apps = ""
        v = widgetView()
        assertFalse(v.shown(R.id.widget_apps))
        assertEquals("[]", bridge(board).apps())
    }

    @Test @Config(sdk = [34], qualifiers = "ko-rKR")
    fun widget_afterschoolAllCancelled_listsWhatStillRuns() {
        val today = LocalDate.now(SchoolZone)
        prefs.schoolJson = JSONObject()
            .put("afterOff", JSONObject().put("x", JSONObject().put("date", today.toString()).put("name", "영어 회화")))
            .put("afterAll", JSONObject().put("y", JSONObject().put("date", today.toString()).put("keep", "수학 심화, 코딩 기초")))
            .toString()
        assertEquals("방과후" to "오늘은 모두 휴강\n하는 강좌 수학 심화, 코딩 기초", side().first().let { it.first to it.second.text.toString() })
        prefs.schoolJson = JSONObject().put("afterAll", JSONObject().put("y", JSONObject().put("date", today.toString()))).toString()
        assertEquals("방과후" to "오늘은 모두 휴강", side().first().let { it.first to it.second.text.toString() })
    }
}
