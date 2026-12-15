package app.classboard

import android.content.Context
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.RemoteViews
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import app.classboard.comcigan.ComciganClient
import app.classboard.comcigan.HttpServer
import app.classboard.comcigan.TokenFixtures
import app.classboard.comcigan.schoolToday
import app.classboard.comcigan.weekStart
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URLDecoder
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.Collections

/**
 * 가짜 컴시간 서버(지금의 컴시간과 같은 방식: 요청 토큰, 암호화된 응답)를 띄워 놓고
 * 칠판 앱의 화면과 서비스를 실제로 돌려 본다. 진짜 컴시간 서버에 붙는 시험은 아니다.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TimetableUiTest {
    private lateinit var ctx: Context
    private lateinit var prefs: Prefs
    private lateinit var server: HttpServer
    private val monday: LocalDate = weekStart(schoolToday())
    private val seen = Collections.synchronizedList(mutableListOf<String>())
    @Volatile private var schools = TokenFixtures.SCHOOLS

    /** 1학년 3반 한 주: 날마다 4교시(국어·수학·영어·국어). 월요일 1교시만 원래 영어였다가 국어로 바뀜. */
    private fun week(start: LocalDate): String {
        val day = "[4,1001,2002,3003,1001]"
        val days = List(5) { day }.joinToString(",")
        val original = (listOf("[4,3003,2002,3003,1001]") + List(4) { day }).joinToString(",")
        return """{
            "시작일":"$start","학급수":[0,3],"분리":1000,
            "일과시간":["1(08:40)","2(09:40)","3(10:40)","4(11:40)","5(13:20)","6(14:20)","7(15:20)"],
            "자료11":["","김","이","박"],"자료12":["","국어","수학","영어"],"자료13":"2026-11-15 20:10:00",
            "자료14":[[],[[],[],[],[5,$days]]],"자료15":[[],[[],[],[],[5,$original]]]
        }"""
    }

    private fun waitFor(what: String, timeoutMs: Long = 15_000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (cond()) return
            Thread.sleep(30)
        }
        throw AssertionError("기다렸지만 일어나지 않음: $what")
    }

    @Before fun setUp() {
        TestNet.block()
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                val path = exchange.requestURI.path
                val text = if (path == "/st") TokenFixtures.page() else {
                    val query = exchange.requestURI.rawQuery.replace("+", "%2B")
                    val raw = String(Base64.getDecoder().decode(URLDecoder.decode(query, "UTF-8")), Charsets.UTF_8)
                    seen.add(raw)
                    if (exchange.requestHeaders.getFirst("X-Hour-Token") != TokenFixtures.TOKEN) null
                    else if (raw.startsWith("321l")) TokenFixtures.encrypt(schools)
                    else {
                        val request = Regex("""_(\d+)_enc5$""").find(raw)!!.groupValues[1].toInt()
                        TokenFixtures.encrypt(week(monday.plusWeeks((request - 1).toLong())))
                    }
                }
                val bytes = (text ?: "Forbidden").toByteArray(if (path == "/st") charset("MS949") else Charsets.UTF_8)
                exchange.sendResponseHeaders(if (text == null) 403 else 200, bytes.size.toLong())
                exchange.responseBody.write(bytes)
                exchange.close()
            }
            start()
        }
        Timetable.client = ComciganClient("http://127.0.0.1:${server.address.port}")
    }

    @After fun tearDown() {
        TestNet.block()
        server.stop(0)
    }

    private fun TimetableActivity.status() = findViewById<TextView>(R.id.tt_status).text.toString()
    private fun TimetableActivity.type(id: Int, text: String) = findViewById<EditText>(id).setText(text)
    private fun TimetableActivity.click(id: Int) = findViewById<Button>(id).performClick()
    private fun row(table: TableLayout, index: Int): List<String> =
        (table.getChildAt(index) as TableRow).let { r -> List(r.childCount) { (r.getChildAt(it) as TextView).text.toString() } }

    @Test fun connect_showsWeek_thenBoardShowsTodayLine() {
        val act = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        assertEquals(View.GONE, act.findViewById<View>(R.id.btn_disconnect).visibility)

        act.type(R.id.in_school, "테스트고")
        act.click(R.id.btn_search)
        waitFor("학교 검색 결과") { act.findViewById<RadioGroup>(R.id.schools).childCount == 1 }
        val group = act.findViewById<RadioGroup>(R.id.schools)
        assertEquals("테스트고 (대전)", (group.getChildAt(0) as RadioButton).text.toString())
        assertTrue("한 곳만 나오면 바로 골라 둠", (group.getChildAt(0) as RadioButton).isChecked)
        assertTrue(act.status().contains("학교를 찾았습니다"))
        assertTrue("검색어는 컴시간 방식(UTF-8 퍼센트 표기)으로 보냄", seen.any { it == "321l%ED%85%8C%EC%8A%A4%ED%8A%B8%EA%B3%A0_enc5" })

        act.type(R.id.in_grade, "1")
        act.type(R.id.in_class, "3")
        act.click(R.id.btn_fetch)
        waitFor("시간표 수신") { Timetable.snapshot(prefs) != null }
        waitFor("화면 표시") { act.status().contains("연결했습니다") }
        assertEquals("테스트고 1학년 3반 시간표를 연결했습니다. 알림판 위쪽에 오늘 시간표가 나옵니다.", act.status())
        assertEquals(View.GONE, act.findViewById<View>(R.id.tt_detail).visibility)
        assertEquals(View.VISIBLE, act.findViewById<View>(R.id.btn_disconnect).visibility)
        assertTrue("학교 코드 29318, 이번 주(1번) 자료를 요청함", seen.any { it == "98765_29318_0_1_enc5" })

        val table = act.findViewById<TableLayout>(R.id.tt_table)
        assertEquals("머리줄 + 4교시", 5, table.childCount)
        assertEquals(
            listOf("") + (0..4).map { monday.plusDays(it.toLong()) }.mapIndexed { i, d -> "${"월화수목금"[i]} ${d.monthValue}/${d.dayOfMonth}" },
            row(table, 0),
        )
        assertEquals(listOf("1", "국어 *\n김", "국어\n김", "국어\n김", "국어\n김", "국어\n김"), row(table, 1))
        assertEquals(listOf("2", "수학\n이", "수학\n이", "수학\n이", "수학\n이", "수학\n이"), row(table, 2))
        assertEquals(listOf("4", "국어\n김", "국어\n김", "국어\n김", "국어\n김", "국어\n김"), row(table, 4))
        val note = act.findViewById<TextView>(R.id.tt_note).text.toString()
        assertTrue(note.contains("컴시간에서 고친 때: 2026-11-15 20:10:00"))
        assertTrue(note.contains("* 표시는 원래 시간표에서 바뀐 수업입니다."))

        // 저장된 것: 고른 학급과 한 주 시간표
        val saved = Timetable.selection(prefs)!!
        assertEquals(listOf(29318, "테스트고", "대전", 1, 3), listOf(saved.school.code, saved.school.name, saved.school.region, saved.grade, saved.classNumber))
        assertEquals(20, Timetable.snapshot(prefs)!!.slots.size)

        // 칠판 시계를 이번 주 월요일 10:00 으로 맞추면, 알림판 화면에 넘기는 자료에 오늘 시간표가 들어 있다.
        val monday10 = monday.atTime(10, 0).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        prefs.clockOffset = monday10 - System.currentTimeMillis()
        val lessons = org.json.JSONObject(BoardData.json(prefs)).getJSONArray("lessons")
        assertEquals(listOf("국어", "수학", "영어", "국어"), List(lessons.length()) { lessons.getJSONObject(it).getString("sub") })
        assertEquals("월요일 1교시만 바뀜", listOf(true, false, false, false), List(lessons.length()) { lessons.getJSONObject(it).getBoolean("changed") })

        // 설정 화면은 연결 상태를 글로 보여 준다
        val main = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("테스트고 1학년 3반 시간표가 연결되어 있습니다.", main.findViewById<TextView>(R.id.tt_setting).text.toString())

        // 위젯의 시간표 띠도 같은 내용 (맨 위 줄)
        val rv = RemoteViews(ctx.packageName, R.layout.widget).also { NoticeWidget.fill(ctx, prefs, it) }
        val widget = rv.apply(ctx, FrameLayout(ctx))
        val strip = widget.findViewById<android.view.ViewGroup>(R.id.widget_body).getChildAt(0) as TextView
        assertEquals("시간표", strip.contentDescription)
        assertEquals("1 국어 바뀜    2 수학    3 영어    4 국어", strip.text.toString())

        // 다시 열면 연결된 내용이 채워져 있고, 끊으면 모두 사라진다
        val again = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        assertEquals("테스트고", again.findViewById<EditText>(R.id.in_school).text.toString())
        assertEquals("테스트고 1학년 3반 시간표가 연결되어 있습니다.", again.status())
        assertEquals(5, again.findViewById<TableLayout>(R.id.tt_table).childCount)
        again.click(R.id.btn_disconnect)
        assertNull(Timetable.selection(prefs))
        assertEquals("", prefs.timetableJson)
        assertEquals(0, again.findViewById<TableLayout>(R.id.tt_table).childCount)
        assertNull(Timetable.todayLine(ctx, prefs))
    }

    @Test fun mistakesAndProblems_areExplainedOnScreen() {
        val act = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        act.click(R.id.btn_fetch)
        assertEquals("먼저 학교 이름을 적고 ‘학교 찾기’를 눌러 주세요.", act.status())
        act.type(R.id.in_school, "고")
        act.click(R.id.btn_search)
        assertEquals("학교 이름을 두 글자 이상 적어 주세요.", act.status())
        assertTrue("잘못 적었을 때는 서버에 묻지 않음", seen.isEmpty())

        // 찾은 학교가 없음
        schools = """{"학교검색":[[0,"알림","없으면 추가 검색하세요",0]]}"""
        act.type(R.id.in_school, "없는학교")
        act.click(R.id.btn_search)
        waitFor("검색 끝") { act.status().contains("찾은 학교가 없습니다") }
        assertEquals(0, act.findViewById<RadioGroup>(R.id.schools).childCount)

        // 학교가 여러 곳이면 골라야 한다
        schools = """{"학교검색":[[12694,"대전","테스트고",99999,29318,88888],[12694,"충북","테스트고",99999,40001,88888]]}"""
        act.click(R.id.btn_search)
        waitFor("두 곳") { act.findViewById<RadioGroup>(R.id.schools).childCount == 2 }
        assertTrue(act.status().contains("학교가 2곳 나왔습니다"))
        act.type(R.id.in_grade, "1")
        act.type(R.id.in_class, "3")
        act.click(R.id.btn_fetch)
        assertEquals("학교를 골라 주세요.", act.status())
        val group = act.findViewById<RadioGroup>(R.id.schools)
        group.check(group.getChildAt(1).id)

        // 없는 학년
        act.type(R.id.in_grade, "2")
        act.click(R.id.btn_fetch)
        waitFor("없는 학급 안내") { act.status().contains("그 학년·반이 컴시간에 없습니다") }
        assertTrue("둘째 학교(코드 40001)로 물어봄", seen.any { it.startsWith("98765_40001_0_") })
        assertNull("받지 못했으면 연결하지 않음", Timetable.selection(prefs))
        assertEquals(View.VISIBLE, act.findViewById<View>(R.id.tt_detail).visibility)

        // 학년·반을 비워 둠
        act.type(R.id.in_class, "")
        act.click(R.id.btn_fetch)
        assertEquals("학년과 반을 숫자로 적어 주세요.", act.status())
    }

    @Test fun openSourceNotices_areInsideTheApp() {
        val act = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        act.click(R.id.btn_licenses)
        val dialog = org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog()
        val message = shadowOf(dialog).message.toString()
        assertTrue(message.contains("Copyright (c) 2026 mchany"))
        assertTrue(message.contains("Copyright (c) 2023 hegelty"))
        assertTrue(message.contains("Permission is hereby granted, free of charge"))
    }

    @Test fun unreachableServer_saysSo_andKeepsButtonsUsable() {
        val closed = ServerSocket(0).use { it.localPort }
        Timetable.client = ComciganClient("http://127.0.0.1:$closed")
        val act = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        act.type(R.id.in_school, "테스트고")
        act.click(R.id.btn_search)
        assertFalse("받는 동안에는 버튼을 잠금", act.findViewById<Button>(R.id.btn_search).isEnabled)
        waitFor("연결 실패 안내") { act.status().contains("컴시간 서버에 연결하지 못했습니다") }
        assertTrue(act.status().contains("4082번 포트"))
        assertTrue(act.findViewById<TextView>(R.id.tt_detail).text.toString().contains("ConnectException"))
        assertTrue(act.findViewById<Button>(R.id.btn_search).isEnabled)
    }

    @Test fun boardService_fetchesByItself_whenConnected() {
        // 학급만 골라 두고 받은 시간표는 없는 상태: 서비스가 켜지면 알아서 받아 온다.
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"대전","grade":1,"class":3}"""
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("서비스가 시간표를 받아 옴") { Timetable.snapshot(prefs) != null }
            assertEquals(monday.toString(), Timetable.snapshot(prefs)!!.weekStart)
            assertEquals("", prefs.timetableError)
            val requests = seen.size
            // 방금 받았으므로 곧바로 또 받지는 않는다
            Thread.sleep(300)
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(requests, seen.size)
            assertNotNull(Timetable.selection(prefs))
        } finally {
            controller.destroy()
        }
    }
}
