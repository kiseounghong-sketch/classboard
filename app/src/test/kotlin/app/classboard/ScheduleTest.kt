package app.classboard

import android.content.Context
import org.junit.After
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
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

/** 나이스 학사일정: 5줄씩만 주는 응답에서 빠짐없이 받기, 같은 이름 잇기, 보여 줄 모양. 진짜 나이스 서버에는 붙지 않는다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ScheduleTest {
    private lateinit var prefs: Prefs
    private val realHttp = Meals.http
    private val asked = mutableListOf<String>()
    private val school = Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교")

    private fun at(text: String): Long = LocalDateTime.parse(text).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    companion object {
        private fun d(text: String): LocalDate = LocalDate.parse(text)
        private fun ymd(d: LocalDate) = d.toString().replace("-", "")

        /**
         * 겨울 한 철의 학사일정 (실제 응답의 모양을 본떴다):
         * 토요일마다 "토요휴업일", 방학은 평일마다 한 줄씩, 졸업식과 학년말 방학식은 학년이 갈린다.
         */
        val WINTER: List<Schedule.Event> = buildList {
            var day = d("2026-12-10")
            while (day <= d("2027-02-28")) {
                val weekday = day.dayOfWeek != DayOfWeek.SATURDAY && day.dayOfWeek != DayOfWeek.SUNDAY
                when {
                    day.dayOfWeek == DayOfWeek.SATURDAY -> add(Schedule.Event(day, "토요휴업일", true, setOf(1, 2, 3)))
                    day == d("2027-01-01") -> add(Schedule.Event(day, "신정", true, setOf(1, 2, 3)))
                    weekday && day >= d("2026-12-31") && day <= d("2027-02-01") -> add(Schedule.Event(day, "겨울방학", true, setOf(1, 2, 3)))
                }
                day = day.plusDays(1)
            }
            for (k in 14..16) add(Schedule.Event(d("2026-12-$k"), "2학기 2차 지필평가", false, setOf(1, 2, 3)))
            add(Schedule.Event(d("2026-12-25"), "성탄절", true, setOf(1, 2, 3)))
            add(Schedule.Event(d("2026-12-30"), "겨울방학식", false, setOf(1, 2, 3)))
            add(Schedule.Event(d("2027-02-02"), "개학식", false, setOf(1, 2, 3)))
            add(Schedule.Event(d("2027-02-05"), "졸업식", false, setOf(3)))
            add(Schedule.Event(d("2027-02-05"), "학년말 방학식", false, setOf(1, 2)))
        }.sortedBy { it.date }

        private fun row(e: Schedule.Event) = """{"ATPT_OFCDC_SC_CODE":"M10","SD_SCHUL_CODE":"8000001","AY":"2026","AA_YMD":"${ymd(e.date)}","EVENT_NM":"${e.name}","EVENT_CNTNT":"",""" +
            """"SBTR_DD_SC_NM":"${if (e.off) "휴업일" else "해당없음"}","ONE_GRADE_EVENT_YN":"${if (1 in e.grades) "Y" else "N"}","TW_GRADE_EVENT_YN":"${if (2 in e.grades) "Y" else "N"}","THREE_GRADE_EVENT_YN":"${if (3 in e.grades) "Y" else "N"}"}"""

        /** 인증키 없는 나이스처럼 답한다: 기간 안의 줄이 몇 개든 앞의 5줄만 주고, 전체 개수는 따로 알려 준다. */
        fun fakeNeis(events: List<Schedule.Event>, asked: MutableList<String>? = null): (String) -> String = { url ->
            asked?.add(url)
            val q = url.substringAfter('?').split('&').associate { it.substringBefore('=') to it.substringAfter('=') }
            val hit = events.filter { ymd(it.date) >= q.getValue("AA_FROM_YMD") && ymd(it.date) <= q.getValue("AA_TO_YMD") }.sortedBy { it.date }
            if (hit.isEmpty()) MealsTest.NO_DATA
            else """{"SchoolSchedule":[{"head":[{"list_total_count":${hit.size}},{"RESULT":{"CODE":"INFO-000","MESSAGE":"정상 처리되었습니다."}}]},{"row":[""" +
                hit.take(5).joinToString(",") { row(it) } + "]}]}"
        }
    }

    @Before fun setUp() {
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        asked.clear()
    }

    @After fun tearDown() { Meals.http = realHttp }

    @Test fun fetch_getsEveryRow_evenThoughNeisGivesOnlyFiveAtATime() {
        Meals.http = fakeNeis(WINTER, asked)
        val from = d("2026-12-10")
        val to = from.plusDays(Schedule.HORIZON_DAYS)
        val got = Schedule.fetch(school, from, to)
        assertEquals(WINTER.filter { it.date <= to }, got.events)
        assertEquals(from, got.from)
        assertEquals(to, got.to)
        assertTrue("한 번 받는 데 ${asked.size}번 불렀다", asked.size in 7..20)
        assertTrue(asked.all { "SchoolSchedule" in it && "ATPT_OFCDC_SC_CODE=M10" in it && "SD_SCHUL_CODE=8000001" in it && "Type=json" in it })
        assertTrue(asked[0].contains("AA_FROM_YMD=20261210&AA_TO_YMD=20261216"))
    }

    @Test fun fetch_stopsAtTheCallLimit_andSaysHowFarItGot() {
        // 날마다 여섯 줄씩 있는 학교: 하루 단위까지 쪼개도 다 못 받는다
        val busy = (0L..60L).flatMap { n -> (1..6).map { k -> Schedule.Event(d("2026-12-10").plusDays(n), "행사 $k", false) } }
        Meals.http = fakeNeis(busy, asked)
        val got = Schedule.fetch(school, d("2026-12-10"), d("2027-01-21"))
        assertEquals(40, asked.size)
        assertTrue("받은 데까지만 적는다: ${got.to}", got.to >= d("2026-12-16") && got.to < d("2027-01-21"))
        assertTrue(got.events.isNotEmpty() && got.events.all { it.date <= got.to })
        assertEquals("하루에 다섯 줄까지만 온다", 5, got.events.count { it.date == d("2026-12-10") })
    }

    @Test fun rows_areRead_andBrokenOnesSkipped() {
        val page = Meals.page(
            """{"SchoolSchedule":[{"head":[{"list_total_count":7},{"RESULT":{"CODE":"INFO-000"}}]},{"row":[
                {"AA_YMD":"20270205","EVENT_NM":" 졸업식 ","SBTR_DD_SC_NM":"해당없음","ONE_GRADE_EVENT_YN":"N","TW_GRADE_EVENT_YN":"N","THREE_GRADE_EVENT_YN":"Y"},
                {"AA_YMD":"20270208","EVENT_NM":"설 연휴","SBTR_DD_SC_NM":"공휴일","ONE_GRADE_EVENT_YN":"Y","TW_GRADE_EVENT_YN":"Y","THREE_GRADE_EVENT_YN":"Y"},
                {"AA_YMD":"2027","EVENT_NM":"날짜가 깨진 줄"},
                {"AA_YMD":"20270210","EVENT_NM":"  "}
            ]}]}""", "SchoolSchedule",
        )
        assertEquals(7, page.total)
        assertEquals(
            listOf(Schedule.Event(d("2027-02-05"), "졸업식", false, setOf(3)), Schedule.Event(d("2027-02-08"), "설 연휴", true, setOf(1, 2, 3))),
            Schedule.parse(page.rows),
        )
    }

    @Test fun upcoming_joinsDays_dropsSaturdays_andKeepsOnlyOurGrade() {
        Schedule.save(prefs, Schedule.Stored(d("2026-12-10"), d("2027-02-28"), WINTER))
        val first = Schedule.upcoming(prefs, d("2026-12-10"), grade = 1)
        assertEquals(
            listOf(
                "2학기 2차 지필평가 12/14~16", "성탄절 12/25(금)", "겨울방학식 12/30(수)", "겨울방학 12/31~2/1",
                "신정 1/1(금)", "개학식 2/2(화)", "학년말 방학식 2/5(금)",
            ),
            first.map { "${it.name} ${Schedule.whenText(it)}" },
        )
        assertTrue("방학은 쉬는 날", first.first { it.name == "겨울방학" }.off)
        assertFalse(first.first { it.name == "겨울방학식" }.off)

        // 3학년 칠판에는 졸업식이 나오고 학년말 방학식은 빠진다. 학년을 모르면 다 나온다
        assertEquals(listOf("개학식", "졸업식"), Schedule.upcoming(prefs, d("2027-02-02"), grade = 3).map { it.name })
        assertEquals(listOf("개학식", "졸업식", "학년말 방학식"), Schedule.upcoming(prefs, d("2027-02-02")).map { it.name })

        // 지난 날은 빠지고, 이미 시작한 일정은 오늘부터로 보인다
        val mid = Schedule.upcoming(prefs, d("2026-12-15"), grade = 1)
        assertEquals("2학기 2차 지필평가 12/15~16", mid.first().let { "${it.name} ${Schedule.whenText(it)}" })
    }

    @Test fun rangeThatReachesTheEndOfWhatWeHave_hasNoEndDate() {
        Meals.http = fakeNeis(WINTER)
        Schedule.save(prefs, Schedule.fetch(school, d("2026-12-10"), d("2027-01-21")))
        val vacation = Schedule.upcoming(prefs, d("2026-12-10"), 1).first { it.name == "겨울방학" }
        assertTrue(vacation.open)
        assertEquals("12/31부터", Schedule.whenText(vacation))
        assertEquals("12/25(금)", Schedule.whenText(Schedule.Span(d("2026-12-25"), d("2026-12-25"), "성탄절", true)))
    }

    @Test fun anniversaries_theNearestOneWithinTwoWeeks() {
        fun near(today: String, vararg taken: Pair<String, String>) = Anniversaries.near(d(today), taken.map { it.first to d(it.second) })?.let { "${it.name} ${it.date}" }
        assertNull("보름 앞은 아직", near("2026-12-10"))
        assertEquals("크리스마스 2026-12-25", near("2026-12-11"))
        assertEquals("크리스마스 2026-12-25", near("2026-12-25"))
        assertEquals("해를 넘겨서도 센다", "새해 첫날 2027-01-01", near("2026-12-26"))
        assertNull(near("2027-01-23"))
        assertEquals("음력 명절은 날짜표로", "설날 2027-02-07", near("2027-01-24"))
        assertEquals("부처님 오신 날 2027-05-13", near("2027-05-09"))
        assertEquals("스승의 날 2027-05-15", near("2027-05-14"))
        assertEquals("추석 2027-09-15", near("2027-09-10"))
        assertEquals("광복절 2027-08-15", near("2027-08-03"))
        assertEquals("독도의 날 2027-10-25", near("2027-10-20"))
        assertEquals("음력이 양력과 하루 어긋나는 해", "설날 2028-01-27", near("2028-01-20"))
        // 선생님이 같은 날을 이미 D-day 로 넣었으면(다른 이름이어도) 겹쳐 보이지 않게 그다음 기념일로 넘어간다
        assertNull(near("2026-12-16", "성탄절" to "2026-12-25"))
        assertNull(near("2026-12-16", "크리스마스 행사" to "2026-12-25"))
        assertEquals("새해 첫날 2027-01-01", near("2026-12-20", "성탄절" to "2026-12-25"))
        assertEquals("날만 같고 이름이 다르면 그대로", "크리스마스 2026-12-25", near("2026-12-20", "겨울방학식" to "2026-12-25"))
        assertEquals("부처님 오신 날 2027-05-13", near("2027-05-07", "어버이날" to "2027-05-08"))
        assertEquals("같은 날이면 양력 기념일 먼저, 가까운 것부터", listOf("어린이날", "어버이날", "부처님 오신 날", "스승의 날"), Anniversaries.within(d("2027-05-03")).map { it.name })
        assertEquals("날짜표가 끝난 뒤에는 양력 기념일만", listOf("새해 첫날"), Anniversaries.within(d("2046-01-01")).map { it.name })
    }

    @Test fun ddays_areTheNextExamAndTheNextVacation() {
        Schedule.save(prefs, Schedule.Stored(d("2026-12-10"), d("2027-02-28"), WINTER))
        fun ddays(today: String) = Schedule.ddays(Schedule.upcoming(prefs, d(today), 1), d(today)).map { "${it.first} ${it.second}" }
        assertEquals(listOf("2학기 2차 지필평가 2026-12-14", "겨울방학 2026-12-30"), ddays("2026-12-10"))
        assertEquals("시험 기간에는 그날이 D-DAY", listOf("2학기 2차 지필평가 2026-12-15", "겨울방학 2026-12-30"), ddays("2026-12-15"))
        assertEquals("시험이 끝나면 방학만", listOf("겨울방학 2026-12-30"), ddays("2026-12-17"))
        assertEquals(listOf("학년말 방학 2027-02-05"), ddays("2027-02-02"))
        assertEquals(emptyList<String>(), Schedule.ddays(emptyList(), d("2026-12-10")))
    }

    @Test fun graduation_isTheNextGraduationDay_whateverTheGrade() {
        assertNull("받아 둔 학사일정이 없으면 모른다", Schedule.graduation(prefs, d("2026-12-10")))
        Schedule.save(prefs, Schedule.Stored(d("2026-12-10"), d("2027-02-28"), WINTER))
        assertEquals("3학년 행사여도 학교 전체로 본다", d("2027-02-05"), Schedule.graduation(prefs, d("2026-12-10")))
        assertEquals("당일까지", d("2027-02-05"), Schedule.graduation(prefs, d("2027-02-05")))
        assertNull("지나면 없다", Schedule.graduation(prefs, d("2027-02-06")))
        assertTrue(Schedule.isGraduation("졸업식"))
        assertTrue(Schedule.isGraduation("제45회 졸업식"))
        assertTrue(Schedule.isGraduation("졸업 식"))
        assertFalse(Schedule.isGraduation("졸업식 예행연습"))
        assertFalse(Schedule.isGraduation("졸업식예행연습"))
        assertFalse(Schedule.isGraduation("졸업사정회"))
        assertFalse(Schedule.isGraduation("학년말 방학식"))
    }

    @Test fun storedSchedule_survivesSaving_andIsDroppedWithTheSchool() {
        assertNull(Schedule.stored(prefs))
        assertEquals(emptyList<Schedule.Span>(), Schedule.upcoming(prefs, d("2026-12-10")))
        val s = Schedule.Stored(d("2026-12-10"), d("2027-01-21"), WINTER.take(9))
        Schedule.save(prefs, s)
        val back = Schedule.stored(prefs)!!
        assertEquals(listOf(s.from, s.to), listOf(back.from, back.to))
        assertEquals(s.events, back.events)

        // 학교를 바꾸면 받아 둔 학사일정을 버린다
        Meals.saveSchool(prefs, school.copy(code = "8000002"))
        assertNull(Schedule.stored(prefs))
    }

    @Test fun refresh_isOnceOrTwiceADay_andSoonerUntilTodayArrives() {
        val morning = at("2026-12-10T08:00:00")
        assertFalse("학교를 정하기 전에는 받지 않는다", Schedule.refreshDue(prefs, morning))
        Meals.saveSchool(prefs, school)
        assertTrue(Schedule.refreshDue(prefs, morning))

        prefs.scheduleTriedAt = morning
        assertFalse(Schedule.refreshDue(prefs, morning + 29 * 60_000L))
        assertTrue("못 받았으면 30분 뒤에 다시", Schedule.refreshDue(prefs, morning + 30 * 60_000L))

        Schedule.save(prefs, Schedule.Stored(d("2026-12-10"), d("2027-01-21"), WINTER.take(3)))
        assertFalse(Schedule.refreshDue(prefs, morning + 11 * 3_600_000L))
        assertTrue("오늘 받았으면 12시간 뒤에 한 번 더", Schedule.refreshDue(prefs, morning + 12 * 3_600_000L))
        prefs.scheduleTriedAt = at("2026-12-10T20:00:00")
        assertTrue("날이 바뀌면 30분 간격으로 돌아간다", Schedule.refreshDue(prefs, at("2026-12-11T00:10:00")))
    }
}
