package app.classboard

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.Collections

/** 날씨(눈 오는 날 테마): 응답 읽기, 학교가 있는 시·군 찾기, 언제 받고 화면에 무엇을 넘기는지. 날씨 서버 대신 가짜 응답을 끼운다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WeatherTest {
    private lateinit var prefs: Prefs
    private val asked = Collections.synchronizedList(mutableListOf<String>())
    private val school = Meals.School("M10", "8000001", "테스트고등학교", "충청북도", "고등학교")

    companion object {
        /**
         * Open-Meteo 가 주는 모양 그대로의 응답. now 는 지금의 [날씨 코드, 눈(cm)], past 는 15분 단위로 지난 것부터의 [코드, 눈, 비(mm)].
         * 지금 시각 뒤로 예보 두 칸(눈)을 붙여, 앞으로의 예보는 보지 않는지도 함께 본다.
         */
        fun reply(now: Pair<Int, Double>, past: List<Triple<Int, Double, Double>> = List(8) { Triple(3, 0.0, 0.0) }): String {
            val times = JSONArray(); val codes = JSONArray(); val snows = JSONArray(); val rains = JSONArray()
            fun hm(i: Int) = "2026-12-14T%02d:%02d".format(10 + i / 4, i % 4 * 15)
            past.forEachIndexed { i, (c, s, r) -> times.put(hm(i)); codes.put(c); snows.put(s); rains.put(r) }
            times.put(hm(past.size)); codes.put(now.first); snows.put(now.second); rains.put(0.0)
            for (k in 1..2) { times.put(hm(past.size + k)); codes.put(73); snows.put(0.4); rains.put(0.0) }
            return JSONObject()
                .put("latitude", 36.3).put("longitude", 127.625).put("timezone", "Asia/Seoul")
                .put("current", JSONObject().put("time", hm(past.size)).put("interval", 900).put("weather_code", now.first).put("snowfall", now.second))
                .put("minutely_15", JSONObject().put("time", times).put("weather_code", codes).put("snowfall", snows).put("rain", rains))
                .toString()
        }

        /** 나이스 학교 정보 한 줄 (주소 포함). */
        fun schoolRow(address: String) = JSONObject().put("schoolInfo", JSONArray()
            .put(JSONObject().put("head", JSONArray().put(JSONObject().put("list_total_count", 1))))
            .put(JSONObject().put("row", JSONArray().put(JSONObject()
                .put("ATPT_OFCDC_SC_CODE", "M10").put("SD_SCHUL_CODE", "8000001").put("SCHUL_NM", "테스트고등학교")
                .put("LCTN_SC_NM", "충청북도").put("SCHUL_KND_SC_NM", "고등학교").put("ORG_RDNMA", address))))).toString()
    }

    @Before fun setUp() {
        TestNet.block()
        Seed.reset()
        Seed.source = { null }
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        asked.clear()
    }

    @After fun tearDown() {
        TestNet.block()
        Seed.reset()
    }

    private fun fake(weather: () -> String, address: String = "충청북도 단양군 어느읍 어느로 1") {
        Meals.http = { url -> asked += url; if ("schoolInfo" in url) schoolRow(address) else throw IOException("나이스: 시험에서 부르지 않는 주소") }
        Weather.http = { url -> asked += url; weather() }
    }

    // ---------------------------------------------------------------- 응답 읽기

    @Test fun parse_snowNow_snowBefore_rain_none() {
        val calm = List(8) { Triple(3, 0.0, 0.0) }
        // 지금 눈: 코드로도, 쌓이는 양으로도 안다
        assertEquals(Weather.Now(Weather.SNOW, true, 5L, "2026-12-14T12:00"), Weather.parse(reply(73 to 0.2, calm), 5L))
        assertEquals(Weather.SNOW to true, Weather.parse(reply(3 to 0.07, calm), 0L).let { it.kind to it.falling })
        for (code in listOf(71, 75, 77, 85, 86)) assertEquals("코드 $code", Weather.SNOW, Weather.parse(reply(code to 0.0, calm), 0L).kind)

        // 지금은 그쳤지만 지난 두 시간 안에 눈이 왔다
        val stopped = Weather.parse(reply(3 to 0.0, calm.take(5) + Triple(71, 0.1, 0.0) + calm.take(2)), 0L)
        assertEquals(Weather.SNOW to false, stopped.kind to stopped.falling)

        // 비: 지금 오면 비, 조금 전에 눈이 왔어도 지금 비가 오면 비
        assertEquals(Weather.RAIN to true, Weather.parse(reply(61 to 0.0, calm), 0L).let { it.kind to it.falling })
        assertEquals(Weather.RAIN to true, Weather.parse(reply(63 to 0.0, calm.take(7) + Triple(71, 0.1, 0.0)), 0L).let { it.kind to it.falling })
        assertEquals(Weather.RAIN to false, Weather.parse(reply(2 to 0.0, calm.take(7) + Triple(3, 0.0, 0.3)), 0L).let { it.kind to it.falling })
        // 눈과 비가 섞여 오면 눈
        assertEquals(Weather.SNOW to true, Weather.parse(reply(61 to 0.1, calm), 0L).let { it.kind to it.falling })

        // 맑거나 흐림: 앞으로 눈이 온다는 예보(응답 끝의 두 칸)는 보지 않는다
        assertEquals(Weather.Now(Weather.NONE, false, 9L, "2026-12-14T12:00"), Weather.parse(reply(2 to 0.0, calm), 9L))
    }

    @Test fun parse_realReply_andErrors() {
        // 2026-12-14 에 실제로 받은 응답 (흐림)
        val real = """{"latitude":36.3,"longitude":127.625,"generationtime_ms":0.11,"utc_offset_seconds":32400,"timezone":"Asia/Seoul","timezone_abbreviation":"GMT+9","elevation":130.0,"current_units":{"time":"iso8601","interval":"seconds","weather_code":"wmo code","snowfall":"cm"},"current":{"time":"2026-12-14T22:30","interval":900,"weather_code":2,"snowfall":0.00},"minutely_15_units":{"time":"iso8601","weather_code":"wmo code","snowfall":"cm","rain":"mm"},"minutely_15":{"time":["2026-12-14T20:30","2026-12-14T20:45","2026-12-14T21:00","2026-12-14T21:15","2026-12-14T21:30","2026-12-14T21:45","2026-12-14T22:00","2026-12-14T22:15","2026-12-14T22:30","2026-12-14T22:45","2026-12-14T23:00","2026-12-14T23:15"],"weather_code":[2,2,2,2,2,2,2,2,2,2,2,2],"snowfall":[0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00],"rain":[0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00]}}"""
        assertEquals(Weather.Now(Weather.NONE, false, 1L, "2026-12-14T22:30"), Weather.parse(real, 1L))

        fun fails(json: String): String = try { Weather.parse(json, 0L); "" } catch (e: IOException) { e.message.orEmpty() }
        assertEquals("날씨: Daily API request limit exceeded. Please try again tomorrow.", fails("""{"error":true,"reason":"Daily API request limit exceeded. Please try again tomorrow."}"""))
        assertEquals("날씨: 응답을 읽지 못했습니다", fails("<html>"))
        assertEquals("날씨: 응답에 지금 날씨가 없습니다", fails("{}"))
    }

    @Test fun url_sendsOnlyTheCountyCentre() {
        val url = Weather.url(Regions.find("충청북도 단양군 어느읍 어느로 1")!!)
        assertTrue(url, url.startsWith("https://api.open-meteo.com/v1/forecast?latitude=36.99&longitude=128.39&"))
        assertTrue(url, "current=weather_code,snowfall" in url && "past_minutely_15=8" in url && "timezone=Asia%2FSeoul" in url)
        assertFalse("학교 이름도 주소도 보내지 않는다", "테스트" in url || "단양" in url || "8000001" in url)
    }

    // ---------------------------------------------------------------- 시·군 찾기

    @Test fun regions_findTheCountyFromAnAddress() {
        fun at(address: String) = Regions.find(address)?.let { "${it.name} ${it.lat} ${it.lon}" }
        assertEquals("충북 단양군 36.99 128.39", at("충청북도 단양군 어느읍 어느로 1"))
        assertEquals("서울 종로구 37.59 126.98", at("서울특별시 종로구 어느길 2"))
        assertEquals("구가 있는 시는 시 하나로", "경기 수원시 37.28 127.01", at("경기도 수원시 영통구 어느로 3"))
        assertEquals("강원 강릉시 37.71 128.83", at("강원특별자치도 강릉시 어느로 4"))
        assertEquals("전북 전주시", at("전북특별자치도 전주시 완산구 어느로 5")!!.substringBeforeLast(' ').substringBeforeLast(' '))
        assertEquals("전남 여수시", at("전라남도 여수시 어느로 6")!!.substringBeforeLast(' ').substringBeforeLast(' '))
        assertEquals("경북 포항시", at("경상북도 포항시 남구 어느로 7")!!.substringBeforeLast(' ').substringBeforeLast(' '))
        assertEquals("같은 이름의 구는 시도로 가린다", "부산 중구", at("부산광역시 중구 어느로 8")!!.substringBeforeLast(' ').substringBeforeLast(' '))
        assertEquals("2018년 뒤에 옮긴 곳", "대구 군위군 36.17 128.65", at("대구광역시 군위군 군위읍 어느로 9"))
        assertEquals("이름이 바뀐 구", "인천 미추홀구 37.45 126.66", at("인천광역시 미추홀구 어느로 10"))
        // 시·군·구가 없는 주소(세종)나 표에 없는 이름이면 그 시도의 가운데
        assertEquals("세종 세종시 36.56 127.26", at("세종특별자치시 세종시 어느로 11"))
        assertEquals("세종 36.56 127.26", at("세종특별자치시 한누리대로 12"))
        assertEquals("충북", at("충청북도")!!.substringBefore(' '))
        assertEquals("제주 제주시", at("제주특별자치도 제주시 어느로 13")!!.substringBeforeLast(' ').substringBeforeLast(' '))
        assertNull(at(""))
        assertNull(at("화성 올림푸스산 1"))
        assertEquals(listOf("충북", "충남", "전북", "전남", "경북", "경남", "전북", "강원", "서울", "제주"),
            listOf("충청북도", "충청남도", "전라북도", "전라남도", "경상북도", "경상남도", "전북특별자치도", "강원특별자치도", "서울특별시", "제주특별자치도").map(Regions::sido))
    }

    // ---------------------------------------------------------------- 받기

    @Test fun sync_findsThePlaceOnce_thenFetchesEveryHalfHour() {
        Meals.saveSchool(prefs, school)
        val t0 = 1_800_000_000_000L
        assertTrue("학교를 정했으면 받을 때다", Weather.due(prefs, t0))
        var snowing = true
        fake({ if (snowing) reply(73 to 0.3) else reply(3 to 0.0) })

        Weather.sync(prefs, t0, force = false)
        assertEquals("충북 단양군", Weather.place(prefs)!!.name)
        assertEquals(Weather.Now(Weather.SNOW, true, t0, "2026-12-14T12:00"), Weather.stored(prefs))
        assertEquals("", prefs.weatherError)
        assertEquals("학교 주소는 나이스에 한 번, 날씨는 날씨 서버에 한 번", listOf(1, 1), listOf(asked.count { "schoolInfo" in it }, asked.count { "open-meteo" in it }))

        // 화면에는 눈일 때만, 받은 지 90분 안일 때만 넘긴다
        val board = Weather.forBoard(prefs, t0 + 60_000)!!
        assertEquals(listOf("snow", true, t0), listOf(board.getString("kind"), board.getBoolean("now"), board.getLong("at")))
        assertNotNull(Weather.forBoard(prefs, t0 + Weather.FRESH_MS))
        assertNull("오래된 날씨는 넘기지 않는다", Weather.forBoard(prefs, t0 + Weather.FRESH_MS + 1))
        assertTrue("알림판 자료에도 들어간다", BoardData.build(prefs, t0 + 60_000).getJSONObject("weather").getBoolean("now"))
        assertFalse(BoardData.build(prefs, t0 + 3 * 3_600_000L).has("weather"))

        // 30분이 지나야 다시 받는다. 곳은 다시 찾지 않는다
        assertFalse(Weather.due(prefs, t0 + 29 * 60_000L))
        Weather.sync(prefs, t0 + 29 * 60_000L, force = false)
        assertEquals(1, asked.count { "open-meteo" in it })
        snowing = false
        assertTrue(Weather.due(prefs, t0 + 30 * 60_000L))
        Weather.sync(prefs, t0 + 30 * 60_000L, force = false)
        assertEquals(listOf(1, 2), listOf(asked.count { "schoolInfo" in it }, asked.count { "open-meteo" in it }))
        assertEquals(Weather.NONE, Weather.stored(prefs)!!.kind)
        assertNull("눈도 비도 아니면 넘기지 않는다", Weather.forBoard(prefs, t0 + 31 * 60_000L))
        assertFalse(BoardData.build(prefs, t0 + 31 * 60_000L).has("weather"))
    }

    @Test fun sync_keepsTheReasonWhenItFails_andRetriesSooner() {
        Meals.saveSchool(prefs, school)
        val t0 = 1_800_000_000_000L
        fake({ throw IOException("날씨: 같은 인터넷 주소에서 오늘 받을 수 있는 횟수를 넘었습니다(429)") })
        Weather.sync(prefs, t0, force = false)
        assertEquals("날씨: 같은 인터넷 주소에서 오늘 받을 수 있는 횟수를 넘었습니다(429)", prefs.weatherError)
        assertNull(Weather.stored(prefs))
        assertFalse(Weather.due(prefs, t0 + 9 * 60_000L))
        assertTrue("받지 못했으면 10분 뒤에 다시", Weather.due(prefs, t0 + 10 * 60_000L))

        // 접속 단계의 오류는 풀어 쓴다
        fake({ throw java.net.UnknownHostException("api.open-meteo.com") })
        Weather.sync(prefs, t0 + 10 * 60_000L, force = false)
        assertEquals("날씨 서버 주소를 찾지 못했습니다. 칠판의 인터넷 연결을 확인해 주세요 (UnknownHostException)", prefs.weatherError)

        // 다시 받으면 까닭이 지워진다
        fake({ reply(71 to 0.1) })
        Weather.sync(prefs, t0 + 20 * 60_000L, force = false)
        assertEquals("", prefs.weatherError)
        assertEquals(Weather.SNOW, Weather.stored(prefs)!!.kind)
    }

    @Test fun sync_placeFromBundledAddress_orTheProvince_andNotWhenTurnedOff() {
        val t0 = 1_800_000_000_000L
        // 앱에 담아 둔 주소가 있으면 나이스에 묻지 않는다
        Seed.source = { JSONObject().put("madeAt", "2026-12-14")
            .put("school", JSONObject().put("office", "M10").put("code", "8000001").put("name", "테스트고등학교").put("region", "충청북도").put("address", "충청북도 청주시 서원구 어느로 1"))
            .toString() }
        Seed.reset()
        Meals.saveSchool(prefs, school)
        fake({ reply(3 to 0.0) })
        Weather.sync(prefs, t0, force = false)
        assertEquals("충북 청주시", Weather.place(prefs)!!.name)
        assertEquals(0, asked.count { "schoolInfo" in it })

        // 학교가 바뀌면 곳도 다시 찾는다. 주소를 못 받으면(빈 글) 그 시도의 가운데
        Seed.source = { null }
        Seed.reset()
        Meals.saveSchool(prefs, school.copy(code = "8000002"))
        assertNull(Weather.place(prefs))
        fake({ reply(3 to 0.0) }, address = "")
        Weather.sync(prefs, t0, force = false)
        assertEquals("충북", Weather.place(prefs)!!.name)

        // 나이스에 닿지 못하면 곳을 한 시간 뒤에 다시 찾는다
        Meals.saveSchool(prefs, school.copy(code = "8000003"))
        Meals.http = { throw java.net.SocketTimeoutException("timeout") }
        Weather.sync(prefs, t0, force = false)
        assertNull(Weather.place(prefs))
        assertTrue(prefs.weatherError, prefs.weatherError.startsWith("학교가 있는 지역을 알아내지 못했습니다: 나이스가 응답하지 않습니다"))
        assertFalse(Weather.due(prefs, t0 + 59 * 60_000L))
        assertTrue(Weather.due(prefs, t0 + 60 * 60_000L))

        // 입력 페이지에서 "저절로 바꾸기"를 끈 반은 날씨를 받지 않는다
        Meals.saveSchool(prefs, school)
        prefs.classJson = JSONObject().put("on", JSONObject().put("themeAuto", false)).toString()
        asked.clear()
        fake({ reply(73 to 0.3) })
        assertFalse(Weather.wanted(prefs))
        assertFalse(Weather.due(prefs, t0))
        Weather.sync(prefs, t0, force = true)
        assertEquals(0, asked.size)

        // 학교를 정하지 않았으면 아무것도 하지 않는다
        prefs.classJson = ""
        Meals.saveSchool(prefs, null)
        assertFalse(Weather.due(prefs, t0))
        Weather.sync(prefs, t0, force = true)
        assertEquals(0, asked.size)
    }

    @Test fun neisSync_alsoFetchesTheWeather() {
        Meals.saveSchool(prefs, school)
        Meals.http = { url -> asked += url; if ("schoolInfo" in url) schoolRow("충청북도 단양군 어느읍 어느로 1") else MealsTest.NO_DATA }
        Weather.http = { url -> asked += url; reply(3 to 0.0, List(7) { Triple(3, 0.0, 0.0) } + Triple(73, 0.2, 0.0)) }
        assertTrue(NeisSync.due(prefs))
        assertTrue(NeisSync.sync(prefs))
        val got = Weather.stored(prefs)!!
        assertEquals("눈이 그친 뒤", Weather.SNOW to false, got.kind to got.falling)
        assertFalse(BoardData.build(prefs).getJSONObject("weather").getBoolean("now"))
    }
}
