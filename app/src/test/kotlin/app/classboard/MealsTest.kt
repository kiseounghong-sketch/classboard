package app.classboard

import android.content.Context
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException
import java.net.URLDecoder
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import app.classboard.comcigan.School as ComciSchool

/** 나이스 급식: 응답 읽기, 주소 만들기, 저장, 다시 받는 때. 진짜 나이스 서버에는 붙지 않는다(응답 모양은 실제 것을 본떴다). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MealsTest {
    private lateinit var prefs: Prefs
    private val realHttp = Meals.http
    private val asked = mutableListOf<String>()
    private val school = Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교")

    private fun at(text: String): Long = LocalDateTime.parse(text).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()

    companion object {
        const val NO_DATA = """{"RESULT":{"CODE":"INFO-200","MESSAGE":"해당하는 데이터가 없습니다."}}"""

        fun schools(vararg rows: Triple<String, String, String>) = """{"schoolInfo":[{"head":[{"list_total_count":${rows.size}},{"RESULT":{"CODE":"INFO-000","MESSAGE":"정상 처리되었습니다."}}]},{"row":[""" +
            rows.joinToString(",") { (office, code, name) ->
                """{"ATPT_OFCDC_SC_CODE":"$office","ATPT_OFCDC_SC_NM":"충청북도교육청","SD_SCHUL_CODE":"$code","SCHUL_NM":"$name","SCHUL_KND_SC_NM":"고등학교","LCTN_SC_NM":"충청북도"}"""
            } + "]}]}"

        /** 중식과 석식이 있는 날. 실제 응답처럼 알레르기 번호와 한 글자 표시가 붙어 있다. */
        const val MEALS = """{"mealServiceDietInfo":[{"head":[{"list_total_count":2},{"RESULT":{"CODE":"INFO-000","MESSAGE":"정상 처리되었습니다."}}]},{"row":[
            {"ATPT_OFCDC_SC_CODE":"M10","SD_SCHUL_CODE":"8000001","MMEAL_SC_CODE":"2","MMEAL_SC_NM":"중식","MLSV_YMD":"20261210","DDISH_NM":"혼합잡곡밥(덕) (5)<br/>유부된장국(덕) (5.6)<br/>돈육보쌈(덕) (9.10.13)<br/>배추김치 (9)<br/>쥬스 (13)","CAL_INFO":"1050.1 Kcal"},
            {"ATPT_OFCDC_SC_CODE":"M10","SD_SCHUL_CODE":"8000001","MMEAL_SC_CODE":"3","MMEAL_SC_NM":"석식","MLSV_YMD":"20261210","DDISH_NM":"흑향미밥 <br/>햄섞어찌개 (1.2.5.6.9.10.12.13.15.16)<br>스크램블드에그 (1.2.5.6.8.9.10.12)<br/>백김치(완) (9)","CAL_INFO":"900 Kcal"}
        ]}]}"""
    }

    @Before fun setUp() {
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        asked.clear()
    }

    @After fun tearDown() { Meals.http = realHttp }

    @Test fun readsLunchAndDinner_withoutAllergenNumbers() {
        val day = Meals.parseDay(MEALS, "2026-12-10")
        assertEquals(listOf("혼합잡곡밥", "유부된장국", "돈육보쌈", "배추김치", "쥬스"), day.lunch)
        assertEquals(listOf("흑향미밥", "햄섞어찌개", "스크램블드에그", "백김치"), day.dinner)
        assertFalse(day.empty)
    }

    @Test fun cleanDish_keepsRealNames() {
        assertEquals("돈육보쌈", Meals.cleanDish("돈육보쌈(덕) (9.10.13)"))
        assertEquals("닭갈비", Meals.cleanDish(" 닭갈비 (5. 6. 13.) "))
        assertEquals("비빔밥(셀프)", Meals.cleanDish("비빔밥(셀프) (1.5)"))
        assertEquals("우유", Meals.cleanDish("*우유(2)"))
        assertEquals("", Meals.cleanDish(" (13) "))
    }

    @Test fun cleanDish_dropsTheMarksRealMenusCarry() {
        assertEquals("혼합잡곡밥", Meals.cleanDish("혼합잡곡밥(초) (5)"))
        assertEquals("소고기샤브국*떡사리", Meals.cleanDish("소고기샤브국*떡사리(청) (16)"))
        assertEquals("들기름두부구이/양념간장", Meals.cleanDish("들기름두부구이/양념간장⑥ (5.6)"))
        assertEquals("우유", Meals.cleanDish("[우유(급식)] (2)"))
        assertEquals("사과주스", Meals.cleanDish("사과주스[완](초)"))
        assertEquals("맥적구이", Meals.cleanDish("맥적구이."))
        assertEquals("닭다리구이", Meals.cleanDish("닭다리구이(70g) (15)"))
        assertEquals("유부잔치국수", Meals.cleanDish("유부잔치국수(청)"))
        assertEquals("덮밥(제육)", Meals.cleanDish("덮밥(제육) (5.10)"))
    }

    /**
     * 나이스는 "Accept: application/json"이 붙은 요청에 500 오류를 돌려준다 (2.0 판에서 급식이 안 받아진 까닭).
     * 그 버릇을 흉내 낸 서버에 진짜 접속기로 붙어 본다.
     */
    @Test fun httpGet_doesNotSendTheAcceptHeaderNeisRejects() {
        val seen = java.util.Collections.synchronizedList(mutableListOf<String?>())
        var status = 200
        val server = java.net.ServerSocket(0, 10, java.net.InetAddress.getByName("127.0.0.1"))
        // 요청 하나에 답 하나만 하는 작은 서버: "Accept: application/json"이면 나이스처럼 500 으로 답한다
        val thread = Thread {
            try {
                while (true) server.accept().use { sock ->
                    val reader = sock.getInputStream().bufferedReader()
                    val lines = generateSequence { reader.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                    val accept = lines.firstOrNull { it.startsWith("Accept:", ignoreCase = true) }?.substringAfter(':')?.trim()
                    seen += accept
                    val refuse = accept.equals("application/json", ignoreCase = true)
                    val code = if (refuse) 500 else status
                    val body = (if (code == 200) NO_DATA else "<html>error</html>").toByteArray()
                    sock.getOutputStream().apply {
                        write("HTTP/1.1 $code X\r\nContent-Type: application/json;charset=UTF-8\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        write(body)
                        flush()
                    }
                }
            } catch (_: java.io.IOException) {
                // 시험이 끝나 서버를 닫았다
            }
        }.also { it.isDaemon = true; it.start() }
        try {
            val base = "http://127.0.0.1:${server.localPort}/hub/mealServiceDietInfo?Type=json"
            assertEquals(NO_DATA, Meals.httpGet(base))
            assertFalse("보낸 Accept: $seen", seen.single().equals("application/json", ignoreCase = true))
            // 오류 응답은 그 번호와 함께 알린다
            status = 503
            val e = assertThrows(IOException::class.java) { Meals.httpGet(base) }
            assertTrue(e.message!!.contains("503"))
        } finally {
            server.close()
            thread.join(2_000)
        }
    }

    @Test fun page_tellsHowManyRowsThereAreInAll() {
        val p = Meals.page(MEALS, "mealServiceDietInfo")
        assertEquals(2, p.total)
        assertEquals(2, p.rows.length())
        assertEquals(0, Meals.page(NO_DATA, "mealServiceDietInfo").total)
    }

    @Test fun dayWithoutMeals_isEmpty_andBrokenAnswersAreErrors() {
        assertTrue(Meals.parseDay(NO_DATA, "2026-12-12").empty)
        assertEquals(emptyList<Meals.School>(), Meals.parseSchools(NO_DATA))
        val e = assertThrows(IOException::class.java) {
            Meals.parseDay("""{"RESULT":{"CODE":"ERROR-337","MESSAGE":"일별 트래픽 제한을 넘은 호출입니다."}}""", "2026-12-10")
        }
        assertTrue(e.message!!.contains("트래픽"))
        assertThrows(IOException::class.java) { Meals.parseDay("<html>점검 중</html>", "2026-12-10") }
    }

    @Test fun search_asksOnlyInsideTheRegion_andFetchAsksForThatDay() {
        Meals.http = { url -> asked += URLDecoder.decode(url, "UTF-8"); if ("schoolInfo" in url) schools(Triple("M10", "8000001", "테스트고등학교")) else MEALS }
        val found = Meals.searchSchools(" 테스트고 ", "충북")
        assertEquals(listOf(school), found)
        assertEquals("https://open.neis.go.kr/hub/schoolInfo?Type=json&pIndex=1&pSize=5&SCHUL_NM=테스트고&ATPT_OFCDC_SC_CODE=M10", asked[0])

        Meals.searchSchools("테스트고")
        assertFalse("지역을 모르면 전국에서 찾는다", asked[1].contains("ATPT_OFCDC_SC_CODE"))
        assertThrows(IllegalArgumentException::class.java) { Meals.searchSchools("고") }

        val day = Meals.fetch(school, LocalDate.of(2026, 12, 10))
        assertEquals("2026-12-10", day.date)
        assertTrue(asked[2].endsWith("mealServiceDietInfo?Type=json&pIndex=1&pSize=5&ATPT_OFCDC_SC_CODE=M10&SD_SCHUL_CODE=8000001&MLSV_YMD=20261210"))
    }

    @Test fun savedMeals_areOnlyForToday() {
        Meals.saveSchool(prefs, school)
        assertEquals(school, Meals.school(prefs))
        Meals.save(prefs, Meals.parseDay(MEALS, "2026-12-10"))
        assertEquals(5, Meals.today(prefs, at("2026-12-10T12:00:00"))!!.lunch.size)
        assertNull("어제 급식은 보여 주지 않는다", Meals.today(prefs, at("2026-12-11T00:01:00")))

        // 학교를 바꾸면 받아 둔 급식을 버린다
        Meals.saveSchool(prefs, school.copy(code = "8000002"))
        assertNull(Meals.today(prefs, at("2026-12-10T12:00:00")))
        Meals.saveSchool(prefs, null)
        assertNull(Meals.school(prefs))
    }

    @Test fun nextMealDay_isTheFirstLaterDayWithMeals() {
        // 금요일에 물으면 토·일은 급식이 없고 월요일 것이 온다
        val asked = mutableListOf<String>()
        Meals.http = { url -> asked += url; if ("MLSV_YMD=20261214" in url) MEALS else NO_DATA }
        val friday = LocalDate.parse("2026-12-11")
        val got = Meals.fetchNext(school, friday)!!
        assertEquals("2026-12-14", got.date)
        assertEquals(listOf("20261212", "20261213", "20261214"), asked.map { it.substringAfter("MLSV_YMD=") })
        // 며칠 안에 급식이 없으면 null (방학)
        Meals.http = { NO_DATA }
        assertNull(Meals.fetchNext(school, friday))

        // 적어 둔 것은 그날에만 쓴다: 다음 날에는 (그것이 오늘 급식이 되므로) 다시 알아볼 때까지 없다
        Meals.saveSchool(prefs, school)
        assertNull(Meals.next(prefs, at("2026-12-11T12:00:00")))
        Meals.saveNext(prefs, friday, got)
        assertEquals(got, Meals.next(prefs, at("2026-12-11T12:00:00")))
        assertNull(Meals.next(prefs, at("2026-12-12T09:00:00")))
        Meals.saveNext(prefs, friday, null)
        assertNull("며칠 안에 급식이 없다고 적어 둔 날", Meals.next(prefs, at("2026-12-11T12:00:00")))
        // 학교를 바꾸면 지운다
        Meals.saveNext(prefs, friday, got)
        Meals.saveSchool(prefs, school.copy(code = "8000002"))
        assertNull(Meals.next(prefs, at("2026-12-11T12:00:00")))
    }

    @Test fun refresh_isMoreOftenUntilTodaysMealsArrive() {
        val noon = at("2026-12-10T12:00:00")
        assertFalse("학교를 정하지 않았으면 받지 않는다", Meals.refreshDue(prefs, noon))
        Meals.saveSchool(prefs, school)
        assertTrue("아직 받은 적이 없음", Meals.refreshDue(prefs, noon))

        prefs.mealsTriedAt = noon
        assertFalse(Meals.refreshDue(prefs, noon + 29 * 60_000L))
        assertTrue("오늘 것이 없으면 30분마다", Meals.refreshDue(prefs, noon + 30 * 60_000L))

        Meals.save(prefs, Meals.parseDay(NO_DATA, "2026-12-10"))
        assertFalse(Meals.refreshDue(prefs, noon + 2 * 3_600_000L))
        assertTrue("급식이 없는 날은 3시간마다", Meals.refreshDue(prefs, noon + 3 * 3_600_000L))

        Meals.save(prefs, Meals.parseDay(MEALS, "2026-12-10"))
        assertFalse(Meals.refreshDue(prefs, noon + 29 * 60_000L))
        assertTrue("오늘 것은 받았는데 다음 급식일을 아직 모르면 30분마다", Meals.refreshDue(prefs, noon + 30 * 60_000L))
        Meals.saveNext(prefs, LocalDate.parse("2026-12-10"), null)
        assertFalse(Meals.refreshDue(prefs, noon + 5 * 3_600_000L))
        assertTrue("받아 두었으면 6시간마다", Meals.refreshDue(prefs, noon + 6 * 3_600_000L))
        assertTrue("날짜가 바뀌면 다시 받는다", Meals.refreshDue(prefs, at("2026-12-11T00:31:00")))
        assertTrue("시계가 뒤로 돌아가도 멈추지 않는다", Meals.refreshDue(prefs, noon - 2 * 3_600_000L))
    }

    @Test fun schoolIsFoundFromComcigan_butNeverOverridesAChoiceMadeByHand() {
        val comci = ComciSchool(29318, "테스트고", "충북")
        val now = at("2026-12-10T08:00:00")
        assertFalse(Meals.resolveDue(prefs, null, now))
        assertTrue(Meals.resolveDue(prefs, comci, now))
        prefs.mealSchoolTriedAt = now
        assertFalse("못 찾았으면 6시간 뒤에 다시", Meals.resolveDue(prefs, comci, now + 5 * 3_600_000L))
        assertTrue(Meals.resolveDue(prefs, comci, now + 6 * 3_600_000L))

        // 이름이 똑같은 곳이 하나면 그곳, 아니면 하나만 나왔을 때 그곳
        val a = school
        val b = school.copy(code = "8000009", name = "테스트고등학교병설")
        assertEquals(a.copy(fromComci = 29318), Meals.pick(listOf(a), comci))
        assertNull("여러 곳이면 사람이 고른다", Meals.pick(listOf(a, b), comci))
        assertEquals("8000009", Meals.pick(listOf(a, b), comci.copy(name = "테스트고등학교병설"))!!.code)
        assertNull(Meals.pick(emptyList(), comci))

        Meals.saveSchool(prefs, Meals.pick(listOf(a), comci))
        prefs.mealSchoolTriedAt = 0L
        assertFalse("같은 컴시간 학교로 이미 찾았다", Meals.resolveDue(prefs, comci, now))
        assertTrue("컴시간 학교를 바꾸면 다시 찾는다", Meals.resolveDue(prefs, comci.copy(code = 40001), now))
        Meals.saveSchool(prefs, a)
        assertFalse("직접 고른 학교는 건드리지 않는다", Meals.resolveDue(prefs, comci.copy(code = 40001), now))
    }
}
