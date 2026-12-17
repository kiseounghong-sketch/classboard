package app.classboard

import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

/** 입력 페이지에서 넣은 자료(docs/data-v2.md 의 모양)가 알림판에 넘기는 자료로 바르게 옮겨지는지. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CloudTest {
    private lateinit var prefs: Prefs
    private val today = LocalDate.of(2026, 12, 10)
    private val now = LocalDateTime.of(2026, 12, 10, 12, 30).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    private fun o() = JSONObject()

    @Before fun setUp() {
        TestNet.block()
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        prefs.clockOffset = now - System.currentTimeMillis()
    }

    @Test fun nothingStored_meansNoExtraPanels() {
        val d = BoardData.build(prefs, now)
        for (key in listOf("after", "birthdays", "letters", "zones", "on", "schedules")) assertFalse(key, d.has(key))
        assertEquals("normal", d.optString("day", "normal"))
        assertEquals("normal", Cloud.day(prefs, today))
        assertNull(Cloud.bells(prefs))
        assertTrue(Cloud.isOn(prefs, "meal"))

        // 깨진 글이 저장돼 있어도 멈추지 않는다
        prefs.classJson = "{ 깨짐"
        prefs.schoolJson = "[]"
        assertEquals(0, BoardData.build(prefs, now).optJSONArray("letters")?.length() ?: 0)
    }

    @Test fun classData_becomesBoardPanels() {
        prefs.classJson = o()
            .put("name", "1학년 3반")
            .put("perfs", o()
                .put("p2", o().put("subject", "수학").put("text", "단원 평가").put("date", "2026-12-15"))
                .put("p1", o().put("subject", "영어").put("date", "2026-12-11"))
                .put("old", o().put("subject", "국어").put("text", "지난 것").put("date", "2026-12-09"))
                .put("bad", o().put("subject", "").put("date", "2026-12-20")))
            .put("letters", o()
                .put("l1", o().put("text", "체험학습 동의서").put("date", "2026-12-12"))
                .put("l0", o().put("text", "지난 통신문").put("date", "2026-12-01"))
                .put("l2", o().put("text", "방과후 신청서").put("date", "2026-12-10")))
            .put("birthdays", o()
                .put("b1", o().put("name", "김민지").put("md", "12-10"))
                .put("b2", o().put("name", "이서준").put("md", "12-13"))
                .put("b3", o().put("name", "박하늘").put("md", "03-02"))
                .put("b4", o().put("name", "윤이월").put("md", "02-29"))
                .put("b5", o().put("name", "틀린 날짜").put("md", "13-40")))
            .put("zones", "교실: 1~6번\n복도 ： 7~10번\n\n잘못 쓴 줄\n특별실:   11~14번  ")
            .put("on", o().put("meal", false).put("ac", true).put("이상한 값", "x"))
            .toString()
        // 칠판에서 등록한 수행평가도 함께 나온다
        Perfs.add(prefs, "국어", "독서 보고서", today.plusDays(3), today)

        val d = BoardData.build(prefs, now)
        val perfs = d.getJSONArray("perfs")
        assertEquals(
            listOf("영어||2026-12-11", "국어|독서 보고서|2026-12-13", "수학|단원 평가|2026-12-15"),
            List(perfs.length()) { perfs.getJSONObject(it) }.map { "${it.getString("subject")}|${it.optString("text")}|${it.getString("date")}" },
        )
        val letters = d.getJSONArray("letters")
        assertEquals(listOf("방과후 신청서 2026-12-10", "체험학습 동의서 2026-12-12"), List(letters.length()) { letters.getJSONObject(it) }.map { "${it.getString("text")} ${it.getString("date")}" })
        val bdays = d.getJSONArray("birthdays")
        assertEquals(
            // 올해 생일이 지났으면 내년 날짜로, 2월 29일생은 평년에 2월 28일로
            listOf("김민지 2026-12-10", "이서준 2026-12-13", "윤이월 2027-02-28", "박하늘 2027-03-02"),
            List(bdays.length()) { bdays.getJSONObject(it) }.map { "${it.getString("name")} ${it.getString("date")}" },
        )
        val zones = d.getJSONArray("zones")
        assertEquals(listOf("교실=1~6번", "복도=7~10번", "특별실=11~14번"), List(zones.length()) { zones.getJSONArray(it) }.map { "${it.getString(0)}=${it.getString(1)}" })
        val on = d.getJSONObject("on")
        assertEquals(false, on.getBoolean("meal"))
        assertEquals(true, on.getBoolean("ac"))
        assertFalse(on.has("이상한 값"))
        assertFalse(Cloud.isOn(prefs, "meal"))
        assertTrue(Cloud.isOn(prefs, "sched"))
    }

    @Test fun notices_passNewFieldsToTheBoard_andListWhatComesLater() {
        prefs.noticesJson = o()
            .put("a", o().put("text", "한글타자챔피언십").put("showAt", now - 1_000).put("expireAt", 0)
                .put("by", "사회쌤").put("date", "2026-12-28").put("period", 1).put("order", 2).put("tag", "행사"))
            .put("b", o().put("text", "내일 아침 공지").put("showAt", now + 20 * 3_600_000L).put("expireAt", 0).put("by", "학생회"))
            .toString()
        val d = BoardData.build(prefs, now)
        val n = d.getJSONArray("notices").getJSONObject(0)
        assertEquals("a", n.getString("id"))
        assertEquals("사회쌤", n.getString("by"))
        assertEquals("2026-12-28", n.getString("date"))
        assertEquals(1, n.getInt("period"))
        assertEquals(2, n.getInt("order"))
        assertEquals("화면이 새로 쓰는 항목도 그대로 넘긴다", "행사", n.getString("tag"))
        assertEquals("한글타자챔피언십", n.getString("text"))
        val later = d.getJSONArray("later")
        assertEquals(1, later.length())
        assertEquals("내일 아침 공지", later.getJSONObject(0).getString("text"))
        assertEquals("학생회", later.getJSONObject(0).getString("by"))
        assertEquals(now + 20 * 3_600_000L, later.getJSONObject(0).getLong("showAt"))

        prefs.noticesJson = "{}"
        assertFalse("예약 공지가 없으면 later 를 넣지 않는다", BoardData.build(prefs, now).has("later"))
    }

    @Test fun periodNow_followsTheBells() {
        fun at(h: Int, m: Int) = LocalDateTime.of(2026, 12, 10, h, m).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        // 기본 일과: 08:40부터 50분 수업, 5교시는 13:20
        assertNull(Cloud.periodNow(prefs, at(8, 39)))
        assertEquals(1, Cloud.periodNow(prefs, at(8, 40)))
        assertEquals(1, Cloud.periodNow(prefs, at(9, 29)))
        assertNull("쉬는 시간", Cloud.periodNow(prefs, at(9, 30)))
        assertEquals(5, Cloud.periodNow(prefs, at(13, 20)))
        assertEquals(7, Cloud.periodNow(prefs, at(15, 30)))
        assertNull(Cloud.periodNow(prefs, at(16, 10)))
        // 단축수업 날: 40분 수업
        prefs.schoolJson = o().put("day", o().put("date", today.toString()).put("mode", "short")).toString()
        assertEquals(2, Cloud.periodNow(prefs, at(9, 30)))
        assertNull(Cloud.periodNow(prefs, at(10, 10)))
        // 입력 페이지에서 고친 일과표
        prefs.schoolJson = o().put("bells", o().put("normal", o()
            .put("starts", org.json.JSONArray(listOf("09:00", "10:00"))).put("classMin", 45))).toString()
        assertNull(Cloud.periodNow(prefs, at(8, 50)))
        assertEquals(2, Cloud.periodNow(prefs, at(10, 44)))
        assertNull(Cloud.periodNow(prefs, at(10, 45)))
        // 모의고사 날에는 교시를 셈하지 않는다
        prefs.schoolJson = o().put("day", o().put("date", today.toString()).put("mode", "mock")).toString()
        assertNull(Cloud.periodNow(prefs, at(8, 40)))
    }

    @Test fun mealsOneAtATime_followTheLunchBreak() {
        fun at(h: Int, m: Int) = LocalDateTime.of(2026, 12, 10, h, m).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        assertEquals("따로 정하지 않은 반은 하나씩 보인다 (3.12)", "lunch", Cloud.mealNow(prefs, at(9, 0)))
        prefs.classJson = o().put("name", "1학년 3반").put("on", o().put("mealboth", true)).toString()
        assertNull("함께 보이는 반에서는 고르지 않는다", Cloud.mealNow(prefs, at(9, 0)))
        prefs.classJson = o().put("name", "1학년 3반").put("on", o().put("mealboth", false)).toString()
        assertEquals("평소 일과: 5교시가 시작할 때", 13 * 60 + 20, Cloud.lunchEnd(prefs, today))
        assertEquals("lunch", Cloud.mealNow(prefs, at(8, 0)))
        assertEquals("lunch", Cloud.mealNow(prefs, at(13, 19)))
        assertEquals("dinner", Cloud.mealNow(prefs, at(13, 20)))
        assertEquals("dinner", Cloud.mealNow(prefs, at(19, 0)))

        // 단축수업 날 (일과표를 고치지 않았을 때)
        prefs.schoolJson = o().put("day", o().put("date", today.toString()).put("mode", "short")).toString()
        assertEquals(12 * 60 + 50, Cloud.lunchEnd(prefs, today))
        assertEquals("다음 날에는 평소로", 13 * 60 + 20, Cloud.lunchEnd(prefs, today.plusDays(1)))

        // 입력 페이지에서 고친 일과표: 가장 긴 쉬는 시간 다음 교시
        val bells = o()
            .put("normal", o().put("starts", org.json.JSONArray(listOf("09:00", "10:00", "11:00", "12:00", "13:40", "14:40"))).put("classMin", 45))
            .put("mock", o().put("items", org.json.JSONArray()
                .put(o().put("no", "1교시").put("sub", "국어").put("start", "08:40").put("end", "10:00"))
                .put(o().put("no", "2교시").put("sub", "수학").put("start", "10:30").put("end", "12:10"))
                .put(o().put("no", "").put("sub", "점심").put("start", "12:10").put("end", "13:00").put("rest", true))
                .put(o().put("no", "3교시").put("sub", "영어").put("start", "13:10").put("end", "14:20"))))
        prefs.schoolJson = o().put("bells", bells).toString()
        assertEquals(13 * 60 + 40, Cloud.lunchEnd(prefs, today))
        prefs.schoolJson = o().put("bells", bells).put("day", o().put("date", today.toString()).put("mode", "mock")).toString()
        assertEquals("모의고사 날: 점심 뒤 교시가 시작할 때", 13 * 60 + 10, Cloud.lunchEnd(prefs, today))
        assertEquals("dinner", Cloud.mealNow(prefs, at(13, 10)))
    }

    @Test fun afterAll_overridesSingleCancellations() {
        prefs.schoolJson = o()
            .put("afterOff", o().put("a1", o().put("date", "2026-12-10").put("name", "영어 회화")))
            .put("afterAll", o()
                .put("b1", o().put("date", "2026-12-10").put("keep", "수학 심화, 코딩 기초"))
                .put("b2", o().put("date", "2026-12-10").put("keep", "코딩 기초,\n국어 논술"))
                .put("b3", o().put("date", "2026-12-11")))
            .toString()
        val after = BoardData.build(prefs, now).getJSONObject("after")
        assertTrue(after.getBoolean("all"))
        assertEquals("전체 휴강인 날에는 강좌 하나씩의 휴강을 보지 않는다", 0, after.getJSONArray("off").length())
        assertEquals("[\"수학 심화\",\"코딩 기초\",\"국어 논술\"]", after.getJSONArray("keep").toString())

        // 하는 강좌가 없는 전체 휴강
        prefs.schoolJson = o().put("afterAll", o().put("b1", o().put("date", "2026-12-10"))).toString()
        assertEquals(Cloud.After(true, emptyList(), emptyList()), Cloud.after(prefs, today))
        // 다른 날의 전체 휴강은 오늘과 상관없다
        prefs.schoolJson = o().put("afterAll", o().put("b1", o().put("date", "2026-12-11"))).toString()
        assertNull(Cloud.after(prefs, today))
        assertFalse(BoardData.build(prefs, now).has("after"))
    }

    @Test fun schoolData_setsTheDayAndCommonPanels() {
        val bells = o().put("normal", o().put("starts", org.json.JSONArray(listOf("08:30", "09:30"))).put("classMin", 50).put("clean", "16:10").put("closingEnd", "16:30"))
        prefs.schoolJson = o()
            .put("day", o().put("date", "2026-12-10").put("mode", "short"))
            .put("bells", bells)
            .put("afterOff", o()
                .put("a1", o().put("date", "2026-12-10").put("name", "영어 회화"))
                .put("a2", o().put("date", "2026-12-11").put("name", "내일 휴강"))
                .put("a3", o().put("date", "2026-12-10").put("name", "  ")))
            .put("events", o()
                .put("e1", o().put("name", "2학기 기말고사").put("date", "2026-12-14"))
                .put("e2", o().put("name", "지난 행사").put("date", "2026-12-01")))
            .toString()
        var d = BoardData.build(prefs, now)
        assertEquals("short", d.getString("day"))
        assertEquals(50, d.getJSONObject("schedules").getJSONObject("normal").getInt("classMin"))
        val after = d.getJSONObject("after")
        assertFalse(after.getBoolean("all"))
        assertEquals("[\"영어 회화\"]", after.getJSONArray("off").toString())
        assertEquals(0, after.getJSONArray("keep").length())
        val events = d.getJSONArray("events")
        assertEquals("2학기 기말고사 2026-12-14", events.getJSONObject(0).let { "${it.getString("name")} ${it.getString("date")}" })
        assertEquals(1, events.length())

        // 오늘 날짜가 아닌 "오늘 일과"는 따르지 않는다 (다음 날 저절로 평소로 돌아온다)
        prefs.schoolJson = o().put("day", o().put("date", "2026-12-09").put("mode", "mock")).toString()
        d = BoardData.build(prefs, now)
        assertEquals("normal", d.optString("day", "normal"))
        prefs.schoolJson = o().put("day", o().put("date", "2026-12-10").put("mode", "mock")).toString()
        assertEquals("mock", BoardData.build(prefs, now).getString("day"))
        prefs.schoolJson = o().put("day", o().put("date", "2026-12-10").put("mode", "이상한 값")).toString()
        assertEquals("normal", Cloud.day(prefs, today))
    }

    @Test fun ddays_mixWebEntriesWithNeis_withoutRepeats() {
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        Schedule.save(prefs, Schedule.Stored(today, today.plusDays(42), listOf(
            Schedule.Event(today.plusDays(4), "2학기 기말고사", false), Schedule.Event(today.plusDays(20), "겨울방학식", false),
        )))
        prefs.schoolJson = o().put("events", o()
            .put("e1", o().put("name", "2학기 기말고사").put("date", today.plusDays(4).toString()))
            .put("e2", o().put("name", "수능").put("date", today.plusDays(2).toString()))).toString()
        val events = BoardData.build(prefs, now).getJSONArray("events")
        assertEquals("가까운 두 개만 (겨울방학은 빠짐)", listOf("수능", "2학기 기말고사"), List(events.length()) { events.getJSONObject(it).getString("name") })
    }
}
