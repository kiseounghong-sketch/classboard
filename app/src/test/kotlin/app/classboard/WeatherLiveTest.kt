package app.classboard

import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** 진짜 날씨 서버(Open-Meteo)에서 앱의 코드 그대로 받아 본다. 평소에는 돌지 않는다(-PweatherLive=1 을 줄 때만). */
class WeatherLiveTest {
    @Test fun realServer_answersInTheShapeTheAppReads() {
        assumeTrue(System.getProperty("weatherLive").orEmpty().isNotBlank())
        // 아무 학교도 가리키지 않는 곳: 표에 있는 한 시도의 가운데
        val place = Regions.find("강원특별자치도")!!
        val url = Weather.url(place)
        println("주소: $url")
        val body = Weather.httpGet(url)
        val now = Weather.parse(body, 1_800_000_000_000L)
        println("받은 날씨: ${now.kind}, 지금 내리는 중 ${now.falling}, 기준 시각 ${now.observed}")
        assertTrue("기준 시각이 온다", Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}""").matches(now.observed))
        assertTrue(now.kind in setOf(Weather.SNOW, Weather.RAIN, Weather.NONE))
        assertTrue("15분 단위 값이 함께 온다", "\"minutely_15\"" in body && "\"weather_code\"" in body)
    }
}
