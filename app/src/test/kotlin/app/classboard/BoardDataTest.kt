package app.classboard

import android.content.Context
import app.classboard.comcigan.ClassSelection
import app.classboard.comcigan.Lesson
import app.classboard.comcigan.LessonSlot
import app.classboard.comcigan.School
import app.classboard.comcigan.TimetableSnapshot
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
import java.io.File
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

/** 알림판 화면에 넘겨주는 자료: 기기에 저장된 시간표·공지·급식·수행평가가 화면이 읽는 모양으로 나오는지. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BoardDataTest {
    private lateinit var prefs: Prefs
    private val selection = ClassSelection(School(29318, "테스트고", "충북"), 1, 3)

    private fun at(text: String): Long = LocalDateTime.parse(text).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    private fun lesson(subject: String) = Lesson(subject, "김")

    /** 2026-12-07(월) 주. 목요일은 7교시(5교시가 바뀜, 6교시는 빈 시간), 금요일은 6교시. */
    private fun thisWeek(): TimetableSnapshot {
        val subjects = listOf("국어", "수학", "영어", "한국사", "음악", "", "창체")
        val thursday = subjects.mapIndexed { i, s ->
            LessonSlot("2026-12-10", i + 1, null, if (s.isEmpty()) null else lesson(s), lesson(if (i == 4) "체육" else s), i == 4)
        }
        val friday = listOf("수학", "국어", "통합과학", "영어", "체육", "한국사").mapIndexed { i, s ->
            LessonSlot("2026-12-11", i + 1, null, lesson(s), lesson(s))
        }
        // 컴시간은 수업이 없는 교시도 빈 칸으로 준다
        val empty = listOf(LessonSlot("2026-12-11", 7, null, null, null), LessonSlot("2026-12-12", 1, null, null, null))
        return TimetableSnapshot(selection, "2026-12-07", null, 1_000L, listOf(5), thursday + friday + empty)
    }

    private fun nextWeek() = TimetableSnapshot(
        selection, "2026-12-14", null, 2_000L, listOf(5),
        listOf("영어", "수학").mapIndexed { i, s -> LessonSlot("2026-12-14", i + 1, null, lesson(s), lesson(s)) },
    )

    private fun data(now: Long) = JSONObject(BoardData.json(prefs, now))

    private fun JSONObject.strings(key: String) = getJSONArray(key).let { a -> List(a.length()) { a.getString(it) } }

    @Before fun setUp() {
        TestNet.block()
        Seed.reset()
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
    }

    @Test fun nothingConnected_saysSo_andLeavesPanelsOut() {
        val d = data(at("2026-12-10T10:00:00"))
        assertTrue(d.getString("status").contains("아직 연결한 것이 없습니다"))
        assertTrue("시간표를 모르면 null (화면이 수업 중 가림을 하지 않는다)", d.isNull("lessons"))
        assertFalse(d.has("next"))
        assertFalse(d.has("meals"))
        assertFalse(d.has("schedule"))
        assertFalse(d.has("events"))
        assertFalse(d.has("grad"))
        assertEquals(0, d.getJSONArray("notices").length())
        assertEquals(0, d.getJSONArray("perfs").length())
        assertEquals("", d.getString("className"))
    }

    @Test fun everythingTheBoardKnows_isHandedToTheScreen() {
        val now = at("2026-12-10T10:00:00")
        Timetable.save(prefs, thisWeek())
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.connected = true
        prefs.noticesJson = """
            {
              "a": {"text": "체육복 챙겨 오기", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}},
              "b": {"text": "김철수 교무실로", "urgent": true, "showAt": ${now - 5_000}, "expireAt": ${now + 3_600_000}, "bannerSec": 60},
              "c": {"text": "아직 안 뜨는 공지", "showAt": ${now + 3_600_000}, "expireAt": ${now + 7_200_000}},
              "f": {"text": "반티 사이즈 조사", "showAt": ${now - 120_000}, "expireAt": ${now + 3_600_000}, "due": "2026-12-13"}
            }
        """.trimIndent()
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        Meals.save(prefs, Meals.parseDay(MealsTest.MEALS, "2026-12-10"))
        Meals.saveNext(prefs, LocalDate.parse("2026-12-10"), Meals.Day("2026-12-14", listOf("카레라이스", "유부장국"), emptyList()))
        val today = LocalDate.of(2026, 12, 10)
        Perfs.add(prefs, "국어", "독서 보고서 제출", today.plusDays(4), today, now = 1)
        Perfs.add(prefs, "수학", "", today.plusDays(1), today, now = 2)

        Schedule.save(prefs, Schedule.Stored(today, LocalDate.of(2027, 2, 28), ScheduleTest.WINTER))

        val d = data(now)
        assertEquals("반 이름을 아직 못 받았으면 컴시간의 학년·반", "1학년 3반", d.getString("className"))
        assertEquals("", d.getString("status"))

        val lessons = d.getJSONArray("lessons")
        assertEquals(7, lessons.length())
        assertEquals(listOf("국어", "수학", "영어", "한국사", "음악", "", "창체"), List(7) { lessons.getJSONObject(it).getString("sub") })
        assertEquals("5교시만 바뀜", listOf(4), (0 until 7).filter { lessons.getJSONObject(it).getBoolean("changed") })

        val next = d.getJSONObject("next")
        assertEquals("내일", next.getString("label"))
        assertEquals(listOf("수학", "국어", "통합과학", "영어", "체육", "한국사"), next.strings("lessons"))

        val notices = d.getJSONArray("notices")
        assertEquals("긴급이 먼저, 아직 안 뜨는 공지는 빠짐", listOf("김철수 교무실로", "체육복 챙겨 오기", "반티 사이즈 조사"), List(notices.length()) { notices.getJSONObject(it).getString("text") })
        assertTrue(notices.getJSONObject(0).getBoolean("urgent"))
        assertEquals("2026-12-13", notices.getJSONObject(2).getString("due"))

        assertEquals(listOf("혼합잡곡밥", "유부된장국", "돈육보쌈", "배추김치", "쥬스"), d.getJSONObject("meals").strings("lunch"))
        assertEquals(4, d.getJSONObject("meals").getJSONArray("dinner").length())
        // 급식 판에서 넘겨 볼 다음 급식일 (3.12): 내일이 아니면 요일로 부른다
        val nextMeal = d.getJSONObject("meals").getJSONObject("next")
        assertEquals("월요일", nextMeal.getString("label"))
        assertEquals(listOf("카레라이스", "유부장국"), nextMeal.strings("lunch"))
        assertEquals(0, nextMeal.getJSONArray("dinner").length())

        // 학사일정은 칸으로 넘기지 않고, 가장 가까운 시험과 방학만 머리줄 D-day 로 (두 개까지)
        assertFalse(d.has("schedule"))
        val events = d.getJSONArray("events").let { a -> List(a.length()) { a.getJSONObject(it) } }
        assertEquals(listOf("2학기 2차 지필평가 2026-12-14", "겨울방학 2026-12-30"), events.map { "${it.getString("name")} ${it.getString("date")}" })
        // 졸업식 날은 D-day 와 따로 넘긴다 (화면이 그 7일 전부터 졸업 테마로)
        assertEquals("2027-02-05", d.getString("grad"))

        val perfs = d.getJSONArray("perfs")
        assertEquals(listOf("수학", "국어"), List(2) { perfs.getJSONObject(it).getString("subject") })
        assertEquals("2026-12-11", perfs.getJSONObject(0).getString("date"))

        // 브라우저 시험에서 같은 자료로 화면을 그려 볼 수 있게 저장해 둔다
        System.getProperty("boardDataDir").orEmpty().takeIf { it.isNotBlank() }?.let { dir ->
            File(dir).mkdirs()
            File(dir, "board-data.json").writeText(d.toString(2))
        }

        // 반 이름을 받으면 그 이름을 쓰고, 연결이 끊기면 알린다
        prefs.className = "1-3 우리 반"
        prefs.connected = false
        val e = data(now)
        assertEquals("1-3 우리 반", e.getString("className"))
        assertTrue(e.getString("status").contains("인터넷 연결을 확인하는 중"))
    }

    @Test fun friday_looksIntoNextWeek_andWeekendHasNoLessons() {
        Timetable.save(prefs, thisWeek())
        val friday = at("2026-12-11T16:15:00")
        assertFalse("다음 주 시간표를 아직 못 받았으면 내일 시간표 칸이 없다", data(friday).has("next"))
        assertTrue(Timetable.nextWeekDue(prefs, friday))
        assertFalse("목요일에는 이번 주에 내일이 있으니 받지 않는다", Timetable.nextWeekDue(prefs, at("2026-12-10T16:15:00")))
        prefs.timetableNextTriedAt = friday
        assertFalse("3시간에 한 번만", Timetable.nextWeekDue(prefs, friday + 2 * 3_600_000L))
        assertTrue(Timetable.nextWeekDue(prefs, friday + 3 * 3_600_000L))

        prefs.timetableNextJson = Timetable.toJson(nextWeek())
        val next = data(friday).getJSONObject("next")
        assertEquals("월요일", next.getString("label"))
        assertEquals(listOf("영어", "수학"), next.strings("lessons"))
        assertFalse(Timetable.nextWeekDue(prefs, friday))

        // 토요일: 수업이 없으니 빈 목록 (화면이 수업 중 가림·청소·종례를 하지 않는다)
        val saturday = data(at("2026-12-12T10:00:00"))
        assertEquals(0, saturday.getJSONArray("lessons").length())
        assertEquals("월요일", saturday.getJSONObject("next").getString("label"))

        // 월요일 아침, 새 주 시간표를 아직 못 받았으면 지난주에 받아 둔 것으로 보여 준다
        val monday = data(at("2026-12-14T08:00:00"))
        assertEquals(2, monday.getJSONArray("lessons").length())
        assertEquals("영어", monday.getJSONArray("lessons").getJSONObject(0).getString("sub"))

        // 다른 반으로 바꾸면 예전 반의 다음 주 시간표는 쓰지 않는다
        Timetable.disconnect(prefs)
        assertNull(Timetable.nextSchoolDay(prefs, friday))
        assertEquals("", prefs.timetableNextJson)
    }

    @Test fun demoMode_tellsTheScreenToUseItsSampleData() {
        Timetable.save(prefs, thisWeek())
        prefs.demo = true
        val d = data(at("2026-12-10T10:00:00"))
        assertTrue(d.getBoolean("demo"))
        assertTrue(d.getString("status").contains("예시 자료"))
        assertFalse(d.has("lessons"))
    }

    @Test fun urgentNotice_confirmedByAPerson_isMarkedSeen() {
        val now = at("2026-12-10T10:00:00")
        prefs.clockOffset = now - System.currentTimeMillis()
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.noticesJson = """
            {
              "a": {"text": "체육복 챙겨 오기", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}},
              "b": {"text": "김철수 교무실로", "urgent": true, "showAt": ${now - 5_000}, "expireAt": ${now + 3_600_000}, "bannerSec": 60}
            }
        """.trimIndent()
        fun notices() = data(now).getJSONArray("notices").let { a -> List(a.length()) { a.getJSONObject(it) } }
        assertEquals(listOf("b", "a"), notices().map { it.getString("id") })
        assertEquals(listOf(false, false), notices().map { it.getBoolean("seen") })

        assertFalse("긴급이 아닌 공지는 확인할 것이 없다", Seen.mark(prefs, "a"))
        assertFalse("없는 공지", Seen.mark(prefs, "zzz"))
        assertFalse(Seen.mark(prefs, ""))
        assertTrue(Seen.mark(prefs, "b"))
        assertFalse("두 번 누르면 두 번째는 아무 일도 없다", Seen.mark(prefs, "b"))
        assertEquals(setOf("b"), prefs.seen)
        assertEquals("서버에 남길 것으로도 적어 둔다", setOf("b"), prefs.seenTodo)
        assertEquals(listOf(true, false), notices().map { it.getBoolean("seen") })

        // 공지가 내려가면 표시도 버린다. 반을 바꿔도 지운다
        Seen.prune(prefs, setOf("a", "b"))
        assertEquals(setOf("b"), prefs.seen)
        Seen.prune(prefs, setOf("a"))
        assertEquals(emptySet<String>(), prefs.seen)
        assertEquals(emptySet<String>(), prefs.seenTodo)
        assertTrue(Seen.mark(prefs, "b"))
        prefs.clearClassData()
        assertEquals(emptySet<String>(), prefs.seen)
        assertEquals(emptySet<String>(), prefs.seenTodo)
    }

    @Test fun wrongBoardClock_isPassedOnSoTheScreenCanCorrectIt() {
        prefs.clockOffset = -90_000L
        assertEquals(-90_000L, JSONObject(BoardData.json(prefs)).getLong("clockOffset"))
    }
}
