package app.classboard

import android.content.Context
import app.classboard.comcigan.SchoolZone
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.time.Instant
import java.time.LocalDate

/**
 * 입력 페이지(web/)가 실제로 넣은 자료를 칠판 앱이 그대로 읽는지 본다. 평소에는 건너뛴다.
 *   1) 에뮬레이터와 페이지를 띄우고  DUMP=/어떤/파일 node tools/web-check.js  로 자료를 뜬다
 *   2) ./gradlew :app:testDebugUnitTest --tests "app.classboard.WebContractTest" -PwebDump=/어떤/파일
 * 페이지와 앱은 docs/data-v2.md 만 보고 따로 만들었으므로, 둘이 어긋나면 여기서 드러난다.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WebContractTest {
    private val path = System.getProperty("webDump").orEmpty()
    private lateinit var prefs: Prefs

    @Before fun setUp() {
        TestNet.block()
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
    }

    /** 서비스가 받은 자료를 저장하는 것과 같은 방법으로 넣는다. */
    private fun store(v2: JSONObject, code: String) {
        val node = v2.getJSONObject("classes").getJSONObject(code)
        prefs.classJson = node.toString()
        prefs.noticesJson = node.optJSONObject("notices")?.toString() ?: "{}"
        prefs.schoolJson = v2.optJSONObject("school")?.toString() ?: ""
    }

    @Test fun whatThePageWrote_showsUpOnTheBoard() {
        assumeTrue("-PwebDump 가 없으면 건너뜀", path.isNotBlank())
        val dump = JSONObject(File(path).readText())
        val now = dump.getLong("at")
        val code = dump.getString("code")
        val today = Instant.ofEpochMilli(now).atZone(SchoolZone).toLocalDate()
        assertEquals("자료를 뜬 날", dump.getString("today"), today.toString())
        prefs.clockOffset = now - System.currentTimeMillis()
        fun day(n: Long): String = today.plusDays(n).toString()

        // ---- 단축수업으로 바꾼 직후
        store(dump.getJSONObject("snaps").getJSONObject("short"), code)
        assertEquals("short", Cloud.day(prefs, today))
        assertEquals("short", BoardData.build(prefs, now).optString("day"))
        assertEquals("다음 날에는 평소로 돌아온다", "normal", Cloud.day(prefs, today.plusDays(1)))

        // ---- 공지·일정·우리 반·학교 공통을 다 넣은 뒤
        store(dump.getJSONObject("snaps").getJSONObject("full"), code)
        val d = BoardData.build(prefs, now)
        println(d.toString(2))

        assertEquals("1학년 3반", Cloud.klass(prefs).optString("name"))

        val notices = d.getJSONArray("notices")
        assertEquals(1, notices.length())
        notices.getJSONObject(0).let {
            assertEquals("김철수 교무실로 와 주세요", it.getString("text"))
            assertTrue(it.getBoolean("urgent"))
            assertEquals(day(3), it.getString("due"))
        }
        val parsed = Notices.parse(prefs.noticesJson).single()
        assertEquals("띠를 띄워 둘 시간", 300, parsed.bannerSec)
        assertTrue("지금 보이는 공지", parsed.showAt <= now && now < parsed.expireAt)

        val perfs = d.getJSONArray("perfs")
        assertEquals(1, perfs.length())
        perfs.getJSONObject(0).let {
            assertEquals("국어", it.getString("subject"))
            assertEquals("독서 보고서 제출", it.getString("text"))
            assertEquals(day(2), it.getString("date"))
        }

        val letters = d.getJSONArray("letters")
        assertEquals(1, letters.length())
        assertEquals("수학여행 참가 동의서", letters.getJSONObject(0).getString("text"))
        assertEquals(day(4), letters.getJSONObject(0).getString("date"))

        val birthdays = Cloud.birthdays(prefs, today).toMap()
        // 입력 페이지 시험이 넣은 넷 가운데 최민수는 펼친 목록에서 지운다 (web-check.js 생일 목록)
        assertEquals(setOf("김철수", "이영희", "박지호"), birthdays.keys)
        fun next(month: Int, dayOfMonth: Int): LocalDate = LocalDate.of(today.year, month, dayOfMonth).let { if (it >= today) it else it.plusYears(1) }
        assertEquals(next(3, 14), birthdays["김철수"])
        assertEquals(next(11, 2), birthdays["이영희"])
        assertEquals(next(5, 21), birthdays["박지호"])
        assertEquals(3, d.getJSONArray("birthdays").length())

        val zones = d.getJSONArray("zones")
        assertEquals(2, zones.length())
        assertEquals("교실 쓸기", zones.getJSONArray(0).getString(0))
        assertEquals("1~5번", zones.getJSONArray(0).getString(1))
        assertEquals("복도", zones.getJSONArray(1).getString(0))
        assertEquals("6~10번", zones.getJSONArray(1).getString(1))

        assertFalse("칸을 다시 켜면 적어 둔 것이 없다", d.has("on"))
        assertTrue(Cloud.isOn(prefs, "meal"))

        // 학교 공통
        assertEquals("평소로 되돌린 뒤", "normal", Cloud.day(prefs, today))
        assertFalse(d.has("day"))
        val after = d.getJSONObject("after")
        assertFalse(after.getBoolean("all"))
        assertEquals("[\"영어 회화\"]", after.getJSONArray("off").toString())

        val events = d.getJSONArray("events")
        val exam = (0 until events.length()).map { events.getJSONObject(it) }.single { it.getString("name") == "기말고사" }
        assertEquals(day(9), exam.getString("date"))

        val bells = d.getJSONObject("schedules")
        bells.getJSONObject("normal").let {
            assertEquals(7, it.getJSONArray("starts").length())
            assertEquals("08:40", it.getJSONArray("starts").getString(0))
            assertEquals(50, it.getInt("classMin"))
            assertEquals("16:10", it.getString("clean"))
            assertEquals("16:30", it.getString("closingEnd"))
        }
        bells.getJSONObject("short").let {
            assertEquals(7, it.getJSONArray("starts").length())
            assertEquals(40, it.getInt("classMin"))
        }
        bells.getJSONObject("mock").let { mock ->
            val items = mock.getJSONArray("items")
            assertEquals(6, items.length())
            val rows = (0 until items.length()).map { items.getJSONObject(it) }
            assertEquals("국어", rows[0].getString("sub"))
            assertTrue("시작과 끝이 HH:MM", rows.all { Regex("""\d\d:\d\d""").matches(it.getString("start")) && Regex("""\d\d:\d\d""").matches(it.getString("end")) })
            assertTrue("점심은 쉬는 시간", rows[2].optBoolean("rest"))
            assertEquals("16:40", mock.getString("clean"))
        }

        // 위젯에도 같은 것이 나온다
        val ctx: Context = RuntimeEnvironment.getApplication()
        val w = WidgetRows.build(ctx, prefs, now)
        // 위젯은 한 항목 안의 빈칸을 줄이 안 바뀌는 빈칸으로 쓰고, 한글 낱말 안에는 줄바꿈 막는 글자(U+2060)를 넣는다
        fun plain(c: CharSequence?): String = c.toString().replace('\u00A0', ' ').replace("\u2060", "")
        assertTrue(plain(w[WidgetPart.NOTICE]).contains("김철수 교무실로 와 주세요"))
        assertFalse("방과후 휴강은 위젯에 없다", w.texts.values.any { plain(it).contains("영어 회화") })
        assertTrue(plain(w[WidgetPart.PERF]).contains("국어 독서 보고서 제출"))
        assertTrue(plain(w[WidgetPart.LETTER]).contains("수학여행 참가 동의서"))
        assertTrue(plain(w[WidgetPart.DDAY]).contains("기말고사"))
    }
}
