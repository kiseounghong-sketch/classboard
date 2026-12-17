package app.classboard

import android.content.Context
import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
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
import java.io.IOException
import java.time.LocalDate

/**
 * 나이스에 접속하지 못하는 칠판: 앱에 담아 둔 자료(Seed)로 급식과 학사일정이 나오는지,
 * 접속이 되면 나이스에서 받은 것이 먼저인지, 받지 못한 까닭이 남는지.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SeedTest {
    private lateinit var prefs: Prefs
    private val realSource = Seed.source
    private val today: LocalDate = LocalDate.now(SchoolZone)

    private fun ymd(d: LocalDate) = "%04d%02d%02d".format(d.year, d.monthValue, d.dayOfMonth)

    /** tools/neis-seed.py 가 만드는 것과 같은 모양. */
    private fun seedJson(office: String = "M10", code: String = "8000001"): String {
        fun meal(kind: String, dishes: String) = JSONObject().put("MMEAL_SC_NM", kind).put("DDISH_NM", dishes)
        fun event(d: LocalDate, name: String, off: Boolean = false) = JSONObject().put("AA_YMD", ymd(d)).put("EVENT_NM", name)
            .put("SBTR_DD_SC_NM", if (off) "휴업일" else "해당없음").put("ONE_GRADE_EVENT_YN", "Y").put("TW_GRADE_EVENT_YN", "Y").put("THREE_GRADE_EVENT_YN", "Y")
        return JSONObject()
            .put("madeAt", today.toString())
            .put("school", JSONObject().put("office", office).put("code", code).put("name", "테스트고등학교").put("region", "충청북도").put("kind", "고등학교"))
            .put("meals", JSONObject()
                .put(today.toString(), JSONArray().put(meal("중식", "보리밥 (5)<br/>된장국 (5.6)<br/>불고기 (5.6.16)")).put(meal("석식", "쌀밥<br/>떡국 (1.5)")))
                .put(today.plusDays(1).toString(), JSONArray().put(meal("중식", "카레라이스 (2.5)"))))
            .put("schedule", JSONObject().put("from", today.toString()).put("to", today.plusDays(80).toString())
                .put("rows", JSONArray().put(event(today.plusDays(3), "동아리 발표회")).put(event(today.plusDays(60), "개학식"))))
            .toString()
    }

    @Before fun setUp() {
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        TestNet.block()
        prefs.sp.edit().clear().commit()
        Seed.reset()
        Meals.http = { throw IOException("칠판에서 나이스에 접속하지 못함") }
    }

    @After fun tearDown() {
        TestNet.block()
        Seed.source = realSource
        Seed.reset()
    }

    @Test fun noSeedFile_changesNothing() {
        Seed.source = { null }
        Seed.applyOnce(prefs)
        assertNull(Meals.school(prefs))
        assertNull(Meals.today(prefs))
        assertNull(Schedule.stored(prefs))

        // 깨진 파일도 없는 것으로 본다
        Seed.reset()
        Seed.source = { "{ 깨진 파일" }
        Seed.applyOnce(prefs)
        assertNull(Meals.school(prefs))
    }

    @Test fun boardThatCannotReachNeis_showsTheBundledData() {
        Seed.source = { seedJson() }
        Seed.applyOnce(prefs)
        // 학교가 저절로 정해진다
        val school = Meals.school(prefs)!!
        assertEquals("M10" to "8000001", school.office to school.code)
        assertEquals("테스트고등학교", school.name)

        // 나이스에서는 받지 못하지만, 담아 둔 자료로 오늘 급식과 학사일정이 나온다
        assertTrue(NeisSync.sync(prefs, force = true))
        assertNull("나이스에서 받은 것은 없다", Meals.live(prefs))
        assertEquals(listOf("보리밥", "된장국", "불고기"), Meals.today(prefs)!!.lunch)
        assertEquals(listOf("쌀밥", "떡국"), Meals.today(prefs)!!.dinner)
        assertEquals(listOf("동아리 발표회", "개학식"), Schedule.upcoming(prefs, today).map { it.name })
        // 받지 못한 까닭이 남아 설정 화면에 나온다
        assertTrue(prefs.mealsError, prefs.mealsError.contains("칠판에서 나이스에 접속하지 못함") && prefs.mealsError.contains("IOException"))
        assertTrue(prefs.scheduleError, prefs.scheduleError.contains("IOException"))

        // 알림판 화면과 위젯에 넘기는 자료에도 들어간다
        val data = BoardData.build(prefs, prefs.now())
        assertEquals("보리밥", data.getJSONObject("meals").getJSONArray("lunch").getString(0))
        // 담아 둔 자료에 내일 급식이 있으면 급식 판에서 넘겨 볼 수 있다
        val next = data.getJSONObject("meals").getJSONObject("next")
        assertEquals("내일", next.getString("label"))
        assertEquals("카레라이스", next.getJSONArray("lunch").getString(0))
        assertEquals(0, next.getJSONArray("dinner").length())
        assertFalse("학사일정은 칸으로 넘기지 않는다 (머리줄 D-day 만)", data.has("schedule"))
    }

    @Test fun liveNeisData_winsOverTheBundle() {
        Seed.source = { seedJson() }
        Seed.applyOnce(prefs)
        val soon = today.plusDays(5)
        val schedule = ScheduleTest.fakeNeis(listOf(Schedule.Event(soon, "나이스에서 받은 행사", false, setOf(1, 2, 3))))
        Meals.http = { url -> if ("SchoolSchedule" in url) schedule(url) else MealsTest.MEALS }
        assertTrue(NeisSync.sync(prefs, force = true))
        assertEquals("", prefs.mealsError)
        assertEquals(listOf("혼합잡곡밥", "유부된장국", "돈육보쌈", "배추김치", "쥬스"), Meals.today(prefs)!!.lunch)
        // 학사일정: 나이스가 준 기간(6주)은 나이스 것으로, 그 뒤는 담아 둔 것으로 잇는다
        assertEquals(listOf("나이스에서 받은 행사", "개학식"), Schedule.upcoming(prefs, today).map { it.name })
    }

    @Test fun bundleForAnotherSchool_isNotUsed_andManualChoiceStays() {
        // 이미 다른 학교를 골라 둔 칠판: 학교를 바꾸지 않고, 담아 둔 자료도 쓰지 않는다
        Meals.saveSchool(prefs, Meals.School("B10", "7000001", "다른고등학교", "서울특별시", "고등학교", Meals.MANUAL))
        Seed.source = { seedJson() }
        Seed.applyOnce(prefs)
        assertEquals("다른고등학교", Meals.school(prefs)!!.name)
        assertNull(Meals.today(prefs))
        assertNull(Schedule.stored(prefs))

        // 사람이 연결을 끊으면 다시 저절로 정하지 않는다 (담아 둔 파일 하나에 한 번만)
        Meals.saveSchool(prefs, null)
        Seed.applyOnce(prefs)
        assertNull(Meals.school(prefs))
    }

    @Test fun forcedSync_runsEvenWhenNotDue_andOnlyOneAtATime() {
        var calls = 0
        Meals.saveSchool(prefs, Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교"))
        Seed.source = { null }
        val schedule = ScheduleTest.fakeNeis(emptyList())
        Meals.http = { url -> calls++; if ("SchoolSchedule" in url) schedule(url) else MealsTest.MEALS }
        assertTrue(NeisSync.due(prefs))
        assertTrue(NeisSync.sync(prefs))
        val first = calls
        assertTrue(first > 0)
        assertFalse("방금 받았으면 때가 아니다", NeisSync.due(prefs))
        NeisSync.sync(prefs)
        assertEquals("때가 아니면 다시 묻지 않는다", first, calls)
        NeisSync.sync(prefs, force = true)
        assertTrue("‘지금 다시 받기’는 때를 기다리지 않는다", calls > first)
        assertFalse(NeisSync.busy)
    }

    @Test fun describe_saysWhatWentWrongOnTheBoard() {
        assertEquals("나이스 서버가 오류를 돌려주었습니다(500)", NeisSync.describe(IOException("나이스 서버가 오류를 돌려주었습니다(500)")))
        assertTrue(NeisSync.describe(java.net.UnknownHostException("open.neis.go.kr")).contains("인터넷 연결"))
        val ssl = NeisSync.describe(javax.net.ssl.SSLHandshakeException("java.security.cert.CertPathValidatorException: Trust anchor for certification path not found."))
        assertTrue(ssl, ssl.contains("보안 연결(인증서)") && ssl.contains("SSLHandshakeException") && ssl.contains("Trust anchor"))
        assertTrue(NeisSync.describe(java.net.SocketTimeoutException("timeout")).contains("응답하지 않습니다"))
        assertTrue(NeisSync.describe(java.net.ConnectException("Connection refused")).contains("연결하지 못했습니다"))
        assertTrue(NeisSync.describe(RuntimeException("x".repeat(500))).length <= 200)
    }
}
