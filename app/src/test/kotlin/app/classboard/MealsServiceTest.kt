package app.classboard

import android.content.Context
import android.os.Looper
import app.classboard.comcigan.ComciganClient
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
import java.net.ServerSocket
import java.time.Duration
import java.util.Collections

/** 칠판 서비스가 급식과 학사일정을 알아서 받아 오는지. 나이스 대신 가짜 응답을 끼운다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MealsServiceTest {
    private lateinit var prefs: Prefs
    private val realClient = Timetable.client
    private val asked = Collections.synchronizedList(mutableListOf<String>())

    private fun waitFor(what: String, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (cond()) return
            Thread.sleep(30)
        }
        throw AssertionError("기다렸지만 일어나지 않음: $what")
    }

    /** 오늘 날짜로 답하는 가짜 나이스. 학사일정은 오늘부터 날마다 한 줄씩 있는 것으로 한다. */
    private fun fakeNeis(schools: String) {
        val today = java.time.LocalDate.now(app.classboard.comcigan.SchoolZone)
        val schedule = ScheduleTest.fakeNeis((0L..6L).map { Schedule.Event(today.plusDays(it * 3), "행사 $it", false, setOf(1, 2, 3)) })
        Meals.http = { url ->
            asked += url
            when {
                "schoolInfo" in url -> schools
                "SchoolSchedule" in url -> schedule(url)
                else -> MealsTest.MEALS
            }
        }
    }

    private fun mealCalls() = asked.toList().filter { "mealServiceDietInfo" in it }

    @Before fun setUp() {
        TestNet.block()
        Seed.reset()
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        // 컴시간 쪽은 닫힌 포트로 돌려 진짜 서버에 가지 않게 한다
        Timetable.client = ComciganClient("http://127.0.0.1:${ServerSocket(0).use { it.localPort }}")
    }

    @After fun tearDown() {
        TestNet.block()
        Timetable.client = realClient
    }

    @Test fun chosenSchool_getsTodaysMeals_once() {
        fakeNeis(MealsTest.NO_DATA)
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("오늘 급식을 받아 옴") { Meals.today(prefs) != null }
            assertEquals(listOf("혼합잡곡밥", "유부된장국", "돈육보쌈", "배추김치", "쥬스"), Meals.today(prefs)!!.lunch)
            assertEquals("", prefs.mealsError)
            // 다음 박자(10초 뒤)에 또 받지는 않는다
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(25))
            Thread.sleep(200)
            // 오늘 것 한 번, 넘겨 볼 다음 급식일(내일) 것 한 번
            val today = java.time.LocalDate.now(app.classboard.comcigan.SchoolZone)
            assertEquals(listOf(today, today.plusDays(1)).map { it.toString().replace("-", "") }, mealCalls().map { it.substringAfter("MLSV_YMD=") })
            assertTrue(mealCalls()[0].contains("SD_SCHUL_CODE=8000001"))
            assertEquals(today.plusDays(1).toString(), Meals.next(prefs)!!.date)
        } finally {
            controller.destroy()
        }
    }

    @Test fun withoutAChoice_theSchoolIsFoundFromTheComciganName() {
        fakeNeis(MealsTest.schools(Triple("M10", "8000001", "테스트고등학교")))
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"충북","grade":1,"class":3}"""
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("학교를 찾음") { Meals.school(prefs) != null }
            assertEquals(29318, Meals.school(prefs)!!.fromComci)
            assertTrue("충북 안에서만 찾는다", asked[0].contains("ATPT_OFCDC_SC_CODE=M10"))
            // 다음 박자에 그 학교의 급식을 받는다
            waitFor("급식을 받아 옴") {
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10))
                Meals.today(prefs) != null
            }
        } finally {
            controller.destroy()
        }
    }

    @Test fun chosenSchool_alsoGetsTheSchoolSchedule_once() {
        fakeNeis(MealsTest.NO_DATA)
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("학사일정을 받아 옴") {
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10))
                Schedule.stored(prefs) != null
            }
            val today = java.time.LocalDate.now(app.classboard.comcigan.SchoolZone)
            val got = Schedule.stored(prefs)!!
            assertEquals(today, got.from)
            assertEquals(today.plusDays(Schedule.HORIZON_DAYS), got.to)
            assertEquals(listOf("행사 0", "행사 1", "행사 2"), Schedule.upcoming(prefs, today, 1).take(3).map { it.name })
            assertEquals("", prefs.scheduleError)
            val calls = asked.count { "SchoolSchedule" in it }
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(25))
            Thread.sleep(200)
            assertEquals("다음 박자에 또 받지는 않는다", calls, asked.count { "SchoolSchedule" in it })
        } finally {
            controller.destroy()
        }
    }

    @Test fun whenTheSchoolCannotBeLookedUp_theReasonIsKept_andItTriesAgainSoon() {
        Meals.http = { throw java.io.IOException("나이스 서버가 오류를 돌려주었습니다(500)") }
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"충북","grade":1,"class":3}"""
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("학교를 못 찾은 까닭을 적어 둠") { prefs.mealSchoolError.isNotBlank() }
            assertEquals("나이스 서버가 오류를 돌려주었습니다(500)", prefs.mealSchoolError)
            val comci = Timetable.selection(prefs)!!.school
            val tried = prefs.mealSchoolTriedAt
            assertFalse(Meals.resolveDue(prefs, comci, tried + 9 * 60_000L))
            assertTrue("6시간이 아니라 10분 뒤에 다시 찾는다", Meals.resolveDue(prefs, comci, tried + 10 * 60_000L))
        } finally {
            controller.destroy()
        }
    }

    @Test fun newAppVersion_retriesAtOnce_whatTheOldOneGaveUpOn() {
        // 2.0 판이 학교를 못 찾고 6시간 뒤로 미뤄 둔 칠판에 새 판을 깔았을 때
        fakeNeis(MealsTest.schools(Triple("M10", "8000001", "테스트고등학교")))
        prefs.comciSelection = """{"code":29318,"name":"테스트고","region":"충북","grade":1,"class":3}"""
        prefs.appVersion = "2.0"
        prefs.mealSchoolTriedAt = prefs.now()
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("곧바로 학교를 다시 찾음") { Meals.school(prefs) != null }
            assertEquals(BuildConfigCompat.VERSION, prefs.appVersion)
        } finally {
            controller.destroy()
        }
    }

    @Test fun whenNeisFails_theReasonIsKeptForTheSettingsScreen() {
        Meals.http = { throw java.io.IOException("나이스 서버가 오류를 돌려주었습니다(503)") }
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        val controller = Robolectric.buildService(BoardService::class.java).create()
        try {
            waitFor("오류를 적어 둠") { prefs.mealsError.isNotBlank() }
            assertEquals("나이스 서버가 오류를 돌려주었습니다(503)", prefs.mealsError)
            assertNull(Meals.today(prefs))
        } finally {
            controller.destroy()
        }
    }
}
