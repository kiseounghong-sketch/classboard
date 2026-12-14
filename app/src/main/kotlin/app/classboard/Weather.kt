package app.classboard

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * 지금 눈이나 비가 오는지 받아 온다. 알림판 화면이 이것으로 "눈 오는 날" 테마를 켠다.
 *
 * 받는 곳은 Open-Meteo(open-meteo.com)다. 가입도 인증키도 없고, 보내는 것은 좌표 하나뿐이다:
 * 학교가 있는 시·군·구의 중심점(Regions). 학교 이름과 주소는 보내지 않는다.
 * 자료는 관측값이 아니라 예보 모델의 값이라서 창밖과 조금 다를 수 있다.
 */
object Weather {
    /** kind 가 SNOW·RAIN 이면 falling 은 지금 내리는 중인지(거짓이면 지난 두 시간 안에 내리다 그침). at 은 받은 때. */
    data class Now(val kind: String, val falling: Boolean, val at: Long, val observed: String)

    const val SNOW = "snow"
    const val RAIN = "rain"
    const val NONE = "none"

    /** 받은 지 이만큼 지난 날씨는 화면에 넘기지 않는다 (받지 못하게 된 뒤로 눈이 계속 내리지 않게). */
    const val FRESH_MS = 90 * 60_000L
    private const val INTERVAL_MS = 30 * 60_000L
    private const val RETRY_MS = 10 * 60_000L
    private const val PLACE_RETRY_MS = 60 * 60_000L
    private const val HOST = "https://api.open-meteo.com/v1/forecast"

    // 세계기상기구(WMO) 날씨 코드
    private val SNOW_CODES = setOf(71, 73, 75, 77, 85, 86)
    private val RAIN_CODES = setOf(51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99)

    /** 주소를 받아 응답 글을 돌려주는 접속기. 시험에서는 바꿔 끼운다. */
    @Volatile var http: (String) -> String = ::httpGet

    /** 지금 값과, 15분 단위로 지난 두 시간(8칸)의 값을 한 번에 받는다. */
    fun url(p: Regions.Place): String =
        "$HOST?latitude=${p.lat}&longitude=${p.lon}&current=weather_code,snowfall" +
            "&minutely_15=weather_code,snowfall,rain&past_minutely_15=8&forecast_minutely_15=4&timezone=Asia%2FSeoul"

    private fun snow(code: Int, snowfall: Double) = code in SNOW_CODES || snowfall > 0.0
    private fun rain(code: Int, rain: Double) = code in RAIN_CODES || rain > 0.0

    /**
     * 응답을 읽는다. 지금 눈이 오면 눈, 지금 비가 오면 비.
     * 지금은 그쳤어도 지난 두 시간 안에 눈(없으면 비)이 왔으면 그것으로 두되 "그침"으로 적는다.
     */
    fun parse(json: String, at: Long): Now {
        val root = try { JSONObject(json) } catch (e: Exception) { throw IOException("날씨: 응답을 읽지 못했습니다") }
        if (root.optBoolean("error")) throw IOException("날씨: ${root.optString("reason").ifBlank { "알 수 없는 응답" }}")
        val cur = root.optJSONObject("current") ?: throw IOException("날씨: 응답에 지금 날씨가 없습니다")
        val time = cur.optString("time")
        val code = cur.optInt("weather_code", -1)
        var snowNow = snow(code, cur.optDouble("snowfall", 0.0))
        var rainNow = code in RAIN_CODES
        var snowBefore = false
        var rainBefore = false
        root.optJSONObject("minutely_15")?.let { m ->
            val times = m.optJSONArray("time") ?: return@let
            val codes = m.optJSONArray("weather_code")
            val snows = m.optJSONArray("snowfall")
            val rains = m.optJSONArray("rain")
            for (i in 0 until times.length()) {
                val t = times.optString(i)
                if (t.isEmpty() || t > time) continue // 앞으로의 예보는 보지 않는다 ("2026-12-14T22:30" 꼴이라 글자 순서가 곧 시간 순서다)
                val c = codes?.optInt(i, -1) ?: -1
                val s = snow(c, snows?.optDouble(i, 0.0) ?: 0.0)
                val r = rain(c, rains?.optDouble(i, 0.0) ?: 0.0)
                if (t == time) {
                    snowNow = snowNow || s
                    rainNow = rainNow || r
                } else {
                    snowBefore = snowBefore || s
                    rainBefore = rainBefore || r
                }
            }
        }
        if (snowNow) rainNow = false // 눈과 비가 섞여 오면 눈으로 본다
        return when {
            snowNow -> Now(SNOW, true, at, time)
            rainNow -> Now(RAIN, true, at, time)
            snowBefore -> Now(SNOW, false, at, time)
            rainBefore -> Now(RAIN, false, at, time)
            else -> Now(NONE, false, at, time)
        }
    }

    internal fun httpGet(url: String): String {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            val code = c.responseCode
            if (code == 200) return c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            // 오류일 때도 까닭을 적은 글이 온다: {"error":true,"reason":"…"}
            val reason = runCatching { JSONObject(c.errorStream.bufferedReader(Charsets.UTF_8).use { it.readText() }).optString("reason") }.getOrDefault("")
            throw IOException(
                when {
                    code == 429 -> "날씨: 같은 인터넷 주소에서 오늘 받을 수 있는 횟수를 넘었습니다(429)"
                    reason.isNotBlank() -> "날씨: $reason($code)"
                    else -> "날씨 서버가 오류를 돌려주었습니다($code)"
                }
            )
        } finally {
            c.disconnect()
        }
    }

    // ---------------------------------------------------------------- 어디 날씨를 받을지

    private fun key(s: Meals.School) = "${s.office}/${s.code}"

    /** 날씨를 받을 곳(시·군·구). 급식 학교가 바뀌면 다시 찾는다. */
    fun place(prefs: Prefs): Regions.Place? {
        val school = Meals.school(prefs) ?: return null
        return try {
            val o = JSONObject(prefs.weatherPlace)
            if (o.optString("school") != key(school)) null else Regions.Place(o.getString("name"), o.getDouble("lat"), o.getDouble("lon"))
        } catch (_: Exception) {
            null
        }
    }

    private fun savePlace(prefs: Prefs, school: Meals.School, p: Regions.Place) {
        prefs.weatherPlace = JSONObject().put("school", key(school)).put("name", p.name).put("lat", p.lat).put("lon", p.lon).toString()
    }

    /**
     * 학교가 있는 시·군·구를 알아낸다: 앱에 담아 둔 주소가 있으면 그것으로, 없으면 나이스의 학교 정보에서 주소를 받아서.
     * 주소에서 시·군·구를 찾지 못하면 그 시도의 가운데를 쓴다.
     */
    private fun resolvePlace(prefs: Prefs, school: Meals.School): Regions.Place? {
        val address = Seed.forSchool(prefs)?.address?.takeIf { it.isNotBlank() } ?: Meals.address(school)
        return Regions.find(address) ?: Regions.find(school.region)
    }

    // ---------------------------------------------------------------- 저장

    fun stored(prefs: Prefs): Now? = try {
        val o = JSONObject(prefs.weatherJson)
        Now(o.getString("kind"), o.optBoolean("now"), o.getLong("at"), o.optString("obs"))
    } catch (_: Exception) {
        null
    }

    private fun save(prefs: Prefs, n: Now) {
        prefs.weatherJson = JSONObject().put("kind", n.kind).put("now", n.falling).put("at", n.at).put("obs", n.observed).toString()
        prefs.weatherError = ""
    }

    /** 알림판 화면에 넘길 날씨: 눈이나 비이고 받은 지 오래되지 않았을 때만. */
    fun forBoard(prefs: Prefs, now: Long = prefs.now()): JSONObject? {
        val n = stored(prefs) ?: return null
        if (n.kind != SNOW && n.kind != RAIN) return null
        if (now - n.at !in -FRESH_MS..FRESH_MS) return null
        return JSONObject().put("kind", n.kind).put("now", n.falling).put("at", n.at)
    }

    // ---------------------------------------------------------------- 언제 받을지

    /** 날씨로 테마를 바꾸는 반인지. 입력 페이지에서 "저절로 바꾸기"를 끈 반은 날씨를 받지 않는다. */
    fun wanted(prefs: Prefs): Boolean = Cloud.on(prefs)?.optBoolean("themeAuto", true) != false

    private fun passed(tried: Long, now: Long, interval: Long) = now - tried >= interval || tried - now > 3_600_000L

    /** 지금 날씨를 받을 때인지: 받았으면 30분 뒤에, 받지 못했으면 10분 뒤에. 곳을 찾지 못했으면 한 시간 뒤에 다시 찾아본다. */
    fun due(prefs: Prefs, now: Long): Boolean {
        if (Meals.school(prefs) == null || !wanted(prefs)) return false
        if (place(prefs) == null) return passed(prefs.weatherPlaceTriedAt, now, PLACE_RETRY_MS)
        return passed(prefs.weatherTriedAt, now, if (prefs.weatherError.isNotBlank()) RETRY_MS else INTERVAL_MS)
    }

    /** 받을 때가 됐으면 받는다(force 면 지금). 네트워크를 쓰므로 화면 스레드에서 부르지 않는다. */
    fun sync(prefs: Prefs, now: Long, force: Boolean) {
        val school = Meals.school(prefs) ?: return
        if (!wanted(prefs) || !(force || due(prefs, now))) return
        var place = place(prefs)
        if (place == null) {
            prefs.weatherPlaceTriedAt = now
            place = try {
                resolvePlace(prefs, school)
            } catch (e: Exception) {
                prefs.weatherError = "학교가 있는 지역을 알아내지 못했습니다: ${NeisSync.describe(e)}"
                return
            }
            if (place == null) {
                prefs.weatherError = "학교 주소에서 지역을 찾지 못했습니다"
                return
            }
            if (Meals.school(prefs) == school) savePlace(prefs, school, place)
        }
        prefs.weatherTriedAt = now
        try {
            val got = parse(http(url(place)), now)
            if (Meals.school(prefs) == school) save(prefs, got)
        } catch (e: Exception) {
            prefs.weatherError = NeisSync.describe(e, "날씨")
        }
    }

    /** 급식 학교가 바뀌면 부른다: 옛 학교의 곳과 날씨를 지운다. */
    fun clear(prefs: Prefs) {
        prefs.weatherPlace = ""
        prefs.weatherPlaceTriedAt = 0L
        prefs.weatherJson = ""
        prefs.weatherTriedAt = 0L
        prefs.weatherError = ""
    }
}
