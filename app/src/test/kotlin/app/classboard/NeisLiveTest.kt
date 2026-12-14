package app.classboard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate
import app.classboard.comcigan.SchoolZone

/**
 * 진짜 나이스 서버에 앱의 접속 코드 그대로 붙어 본다. 평소에는 건너뛰고, 학교를 알려 줄 때만 돈다:
 *   ./gradlew :app:testDebugUnitTest --tests "app.classboard.NeisLiveTest" -PneisLive=교육청코드:학교코드:학교이름
 * 학교 이름은 주소에 쓰는 꼴(%EC%B2%AD…)로 적는다. 학교 코드는 저장소에 적지 않는다.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NeisLiveTest {
    private val arg = System.getProperty("neisLive").orEmpty().split(":")

    @Test fun mealsScheduleAndSchoolSearch_workAgainstTheRealServer() {
        assumeTrue("-PneisLive 가 없으면 건너뜀", arg.size == 3)
        val (office, code) = arg
        Meals.http = Meals::httpGet // 다른 시험이 막아 둔 것을 푼다
        val name = java.net.URLDecoder.decode(arg[2], "UTF-8") // 한글은 명령줄을 거치며 깨지기 쉬워 %EC%B2%AD… 꼴로 받는다
        val today = LocalDate.now(SchoolZone)

        val found = Meals.searchSchools(name)
        println("학교 찾기 '$name': ${found.map { "${it.name}(${it.region}) ${it.office}/${it.code}" }}")
        assertTrue(found.any { it.office == office && it.code == code })

        val school = found.first { it.code == code }
        val day = Meals.fetch(school, today)
        println("$today 중식: ${day.lunch}")
        println("$today 석식: ${day.dinner}")

        var calls = 0
        val real: (String) -> String = Meals::httpGet
        Meals.http = { calls++; real(it) }
        try {
            val got = Schedule.fetch(school, today, today.plusDays(Schedule.HORIZON_DAYS))
            println("학사일정 ${got.from}~${got.to}: 나이스를 ${calls}번 불러 ${got.events.size}줄")
            assertEquals(today.plusDays(Schedule.HORIZON_DAYS), got.to)
            assertEquals("날짜순", got.events.sortedBy { it.date }, got.events)
            // 받은 것을 저장했다가 보여 줄 모양으로 꺼내 본다
            val prefs = Prefs(org.robolectric.RuntimeEnvironment.getApplication())
            Meals.saveSchool(prefs, school)
            Schedule.save(prefs, got)
            for (s in Schedule.upcoming(prefs, today, 1)) println("  ${Schedule.whenText(s)} ${s.name}${if (s.off) " (쉬는 날)" else ""}")
            println("D-day: ${Schedule.ddays(Schedule.upcoming(prefs, today, 1), today)}")
        } finally {
            TestNet.block()
        }
    }
}
