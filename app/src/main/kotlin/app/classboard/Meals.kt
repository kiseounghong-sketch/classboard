package app.classboard

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import app.classboard.comcigan.SchoolZone

/**
 * 나이스 교육정보 개방 포털(open.neis.go.kr)에서 오늘 급식을 받아 온다.
 * 인증키 없이 부르면 한 번에 5줄까지만 주는데, 학교 하나의 하루치 급식(조식·중식·석식)에는 충분하다.
 */
object Meals {
    data class School(val office: String, val code: String, val name: String, val region: String, val kind: String, val fromComci: Int = MANUAL)
    data class Day(val date: String, val lunch: List<String>, val dinner: List<String>) {
        val empty: Boolean get() = lunch.isEmpty() && dinner.isEmpty()
    }

    /** 사람이 직접 고른 학교라는 표시 (컴시간에서 저절로 찾은 학교는 그 컴시간 학교 번호를 적어 둔다). */
    const val MANUAL = -1
    private const val HOST = "https://open.neis.go.kr/hub"

    /** 주소를 받아 응답 글을 돌려주는 접속기. 시험에서는 바꿔 끼운다. */
    @Volatile var http: (String) -> String = ::httpGet

    /** 컴시간의 지역 이름(앞 두 글자) → 나이스 시도교육청 코드. */
    private val OFFICES = mapOf(
        "서울" to "B10", "부산" to "C10", "대구" to "D10", "인천" to "E10", "광주" to "F10", "대전" to "G10",
        "울산" to "H10", "세종" to "I10", "경기" to "J10", "강원" to "K10", "충북" to "M10", "충남" to "N10",
        "전북" to "P10", "전남" to "Q10", "경북" to "R10", "경남" to "S10", "제주" to "T10",
    )

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    // ---------------------------------------------------------------- 나이스에서 받기

    /** 이름에 검색어가 들어간 학교 (최대 5곳). 지역을 알면 그 시도 안에서만 찾는다. */
    fun searchSchools(name: String, region: String = ""): List<School> {
        val q = name.trim()
        require(q.length >= 2) { "학교 이름을 두 글자 이상 입력해 주세요." }
        val office = OFFICES[region.trim().take(2)]
        val url = "$HOST/schoolInfo?Type=json&pIndex=1&pSize=5&SCHUL_NM=${enc(q)}" +
            (if (office != null) "&ATPT_OFCDC_SC_CODE=$office" else "")
        return parseSchools(http(url))
    }

    /** 그 학교의 도로명주소("○○도 ○○군 …"). 날씨를 받을 시·군을 알아내는 데 쓴다. 찾지 못하면 빈 글. */
    fun address(school: School): String {
        val url = "$HOST/schoolInfo?Type=json&pIndex=1&pSize=5" +
            "&ATPT_OFCDC_SC_CODE=${enc(school.office)}&SD_SCHUL_CODE=${enc(school.code)}"
        val rows = rows(http(url), "schoolInfo")
        return if (rows.length() > 0) rows.getJSONObject(0).optString("ORG_RDNMA") else ""
    }

    /** 그 학교의 그날 급식. 급식이 없는 날이면 빈 목록. */
    fun fetch(school: School, date: LocalDate): Day {
        val ymd = date.toString().replace("-", "")
        val url = "$HOST/mealServiceDietInfo?Type=json&pIndex=1&pSize=5" +
            "&ATPT_OFCDC_SC_CODE=${enc(school.office)}&SD_SCHUL_CODE=${enc(school.code)}&MLSV_YMD=$ymd"
        return parseDay(http(url), date.toString())
    }

    /** 다음 급식일을 며칠 뒤까지 찾아볼지 (금요일에는 월요일까지 사흘). */
    const val NEXT_DAYS = 4

    /** 오늘 다음으로 급식이 있는 날의 급식(내일부터 NEXT_DAYS 일 안). 없으면 null. 급식이 있는 날을 만날 때까지 하루씩 물어본다. */
    fun fetchNext(school: School, today: LocalDate): Day? {
        for (d in 1..NEXT_DAYS) fetch(school, today.plusDays(d.toLong())).takeIf { !it.empty }?.let { return it }
        return null
    }

    /** 응답 한 장: 조건에 맞는 줄이 모두 몇 개인지(total)와 이번에 받은 줄. 인증키 없이는 5줄까지만 온다. */
    internal class Page(val total: Int, val rows: JSONArray)

    /** 응답에서 줄 목록을 꺼낸다. "자료 없음"은 빈 목록, 그 밖의 오류 응답은 예외. */
    internal fun page(json: String, service: String): Page {
        val root = try { JSONObject(json) } catch (e: Exception) { throw IOException("나이스 응답을 읽지 못했습니다") }
        val parts = root.optJSONArray(service)
        if (parts == null) {
            val result = root.optJSONObject("RESULT")
            if (result?.optString("CODE") == "INFO-200") return Page(0, JSONArray())
            throw IOException("나이스: ${result?.optString("MESSAGE").orEmpty().ifBlank { "알 수 없는 응답" }}")
        }
        var total = -1
        var rows = JSONArray()
        for (i in 0 until parts.length()) {
            val part = parts.optJSONObject(i) ?: continue
            part.optJSONArray("row")?.let { rows = it }
            val head = part.optJSONArray("head") ?: continue
            for (k in 0 until head.length()) head.optJSONObject(k)?.takeIf { it.has("list_total_count") }?.let { total = it.optInt("list_total_count", -1) }
        }
        return Page(if (total < 0) rows.length() else total, rows)
    }

    private fun rows(json: String, service: String): JSONArray = page(json, service).rows

    fun parseSchools(json: String): List<School> {
        val rows = rows(json, "schoolInfo")
        return List(rows.length()) { rows.getJSONObject(it) }.map {
            School(
                it.optString("ATPT_OFCDC_SC_CODE"), it.optString("SD_SCHUL_CODE"), it.optString("SCHUL_NM"),
                it.optString("LCTN_SC_NM"), it.optString("SCHUL_KND_SC_NM"),
            )
        }.filter { it.office.isNotBlank() && it.code.isNotBlank() }
    }

    fun parseDay(json: String, date: String): Day = dayFromRows(rows(json, "mealServiceDietInfo"), date)

    /** 나이스의 급식 줄들(조식·중식·석식)에서 그날의 중식과 석식을 꺼낸다. */
    fun dayFromRows(rows: JSONArray, date: String): Day {
        var lunch = emptyList<String>()
        var dinner = emptyList<String>()
        for (i in 0 until rows.length()) {
            val r = rows.getJSONObject(i)
            val dishes = r.optString("DDISH_NM").split(Regex("""<br\s*/?>""")).map(::cleanDish).filter { it.isNotEmpty() }
            when (r.optString("MMEAL_SC_NM").trim()) {
                "중식" -> lunch = dishes
                "석식" -> dinner = dishes
            }
        }
        return Day(date, lunch, dinner)
    }

    /**
     * 급식표의 표시를 떼고 음식 이름만 남긴다.
     * "돈육보쌈(덕) (9.10.13)" → "돈육보쌈", "양념간장⑥ (5.6)" → "양념간장", "사과주스[완](초)" → "사과주스", "[우유(급식)] (2)" → "우유"
     */
    fun cleanDish(raw: String): String = raw
        .replace(Regex("""\(\s*\d+(\s*[.,]\s*\d+)*\s*[.,]?\s*\)"""), "")            // 알레르기 번호 (5.6.13)
        .replace(Regex("""\(\s*\d+(\.\d+)?\s*(g|kg|ml|l|개|입)\s*\)""", RegexOption.IGNORE_CASE), "") // 양 (70g)
        .replace(Regex("""\(([가-힣]|급식|완제|완제품|자율|선택)\)"""), "")                     // 조리·배식 표시 (초) (급식)
        .replace(Regex("""(?<=\S)\[[^\]]{1,4}\]"""), "")                                 // 이름 뒤에 붙은 [완]
        .replace(Regex("""[①-⑳]"""), "")
        .replace("[", "").replace("]", "")
        .replace(Regex("""\s+"""), " ")
        .trim().trim('*', '#', '@', '.', ',', ' ')

    internal fun httpGet(url: String): String {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            // Accept 머리글을 붙이지 않는다: "Accept: application/json"을 보내면 나이스가 500 오류를 돌려준다 (JSON 은 주소의 Type=json 으로 고른다).
            if (c.responseCode != 200) throw IOException("나이스 서버가 오류를 돌려주었습니다(${c.responseCode})")
            return c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            c.disconnect()
        }
    }

    // ---------------------------------------------------------------- 저장

    fun school(prefs: Prefs): School? = try {
        val o = JSONObject(prefs.mealSchool)
        School(o.getString("office"), o.getString("code"), o.optString("name"), o.optString("region"), o.optString("kind"), o.optInt("from", MANUAL))
    } catch (_: Exception) {
        null
    }

    fun saveSchool(prefs: Prefs, s: School?) {
        prefs.mealSchool = if (s == null) "" else JSONObject()
            .put("office", s.office).put("code", s.code).put("name", s.name).put("region", s.region)
            .put("kind", s.kind).put("from", s.fromComci).toString()
        prefs.mealsJson = ""
        prefs.mealsNextJson = ""
        prefs.mealsTriedAt = 0L
        prefs.mealsError = ""
        prefs.mealSchoolError = ""
        Schedule.clear(prefs)
        Weather.clear(prefs)
    }

    fun save(prefs: Prefs, d: Day) {
        prefs.mealsJson = JSONObject().put("date", d.date).put("lunch", JSONArray(d.lunch)).put("dinner", JSONArray(d.dinner)).toString()
        prefs.mealsError = ""
    }

    /** 오늘(today) 알아본 다음 급식일의 급식을 적어 둔다. 며칠 안에 급식이 없으면 d 는 null (알아보았다는 것만 남는다). */
    fun saveNext(prefs: Prefs, today: LocalDate, d: Day?) {
        val o = JSONObject().put("for", today.toString())
        if (d != null) o.put("date", d.date).put("lunch", JSONArray(d.lunch)).put("dinner", JSONArray(d.dinner))
        prefs.mealsNextJson = o.toString()
    }

    private fun nextStored(prefs: Prefs, today: LocalDate): JSONObject? = try {
        JSONObject(prefs.mealsNextJson).takeIf { it.optString("for") == today.toString() }
    } catch (_: Exception) {
        null
    }

    /** 다음 급식일의 급식: 오늘 나이스에서 알아본 것이 먼저고, 없으면 앱에 담아 둔 것. 없으면 null. */
    fun next(prefs: Prefs, now: Long = prefs.now()): Day? {
        val today = today(now)
        nextStored(prefs, today)?.takeIf { it.has("date") }?.let { o ->
            Day(o.optString("date"), strings(o.optJSONArray("lunch")), strings(o.optJSONArray("dinner")))
                .takeIf { it.date > today.toString() && !it.empty }?.let { return it }
        }
        val kept = Seed.forSchool(prefs)?.meals ?: return null
        return (1..NEXT_DAYS).firstNotNullOfOrNull { d -> kept[today.plusDays(d.toLong()).toString()]?.takeIf { !it.empty } }
    }

    private fun strings(a: JSONArray?): List<String> = if (a == null) emptyList() else List(a.length()) { a.optString(it) }

    private fun today(now: Long): LocalDate = ZonedDateTime.ofInstant(Instant.ofEpochMilli(now), SchoolZone).toLocalDate()

    /** 알림판에 보일 오늘 급식: 나이스에서 받은 것이 먼저고, 없으면 앱에 담아 둔 것. */
    fun today(prefs: Prefs, now: Long = prefs.now()): Day? =
        live(prefs, now) ?: Seed.forSchool(prefs)?.meals?.get(today(now).toString())

    /** 나이스에서 받아 저장해 둔 오늘 급식. 어제 것이면 없는 것으로 본다. */
    fun live(prefs: Prefs, now: Long = prefs.now()): Day? = try {
        val o = JSONObject(prefs.mealsJson)
        Day(o.getString("date"), strings(o.optJSONArray("lunch")), strings(o.optJSONArray("dinner")))
            .takeIf { it.date == today(now).toString() }
    } catch (_: Exception) {
        null
    }

    // ---------------------------------------------------------------- 언제 받을지

    /**
     * 지금 급식을 다시 받을 때인지.
     * 오늘 것이 없으면 30분마다 해 보고, 받았는데 급식이 없는 날이면 3시간마다, 받아 두었으면 6시간마다 한 번 더 확인한다.
     * 오늘 것은 받았는데 다음 급식일을 아직 알아보지 못했으면(받다가 끊긴 때) 30분마다 다시 해 본다.
     */
    fun refreshDue(prefs: Prefs, now: Long): Boolean {
        if (school(prefs) == null) return false
        val day = live(prefs, now)
        val interval = when {
            day == null -> 30 * 60_000L
            day.empty -> 3 * 3_600_000L
            nextStored(prefs, today(now)) == null -> 30 * 60_000L
            else -> 6 * 3_600_000L
        }
        val tried = prefs.mealsTriedAt
        return now - tried >= interval || tried - now > 3_600_000L
    }

    /** 급식 학교를 컴시간에서 고른 학교 이름으로 저절로 찾아볼 때인지 (직접 고른 학교는 건드리지 않는다). */
    fun resolveDue(prefs: Prefs, comci: app.classboard.comcigan.School?, now: Long): Boolean {
        if (comci == null) return false
        val cur = school(prefs)
        if (cur != null && (cur.fromComci == MANUAL || cur.fromComci == comci.code)) return false
        // 찾다가 접속이 안 됐으면 10분 뒤에, 찾았는데 하나로 정하지 못했으면 6시간 뒤에 다시 해 본다
        val interval = if (prefs.mealSchoolError.isNotBlank()) 10 * 60_000L else 6 * 3_600_000L
        val tried = prefs.mealSchoolTriedAt
        return now - tried >= interval || tried - now > 3_600_000L
    }

    /** 찾은 학교 가운데 컴시간 학교와 같은 곳. 하나로 정할 수 없으면 null (그때는 설정에서 직접 고른다). */
    fun pick(found: List<School>, comci: app.classboard.comcigan.School): School? {
        val exact = found.filter { it.name == comci.name }
        val hit = when {
            exact.size == 1 -> exact[0]
            found.size == 1 -> found[0]
            else -> null
        }
        return hit?.copy(fromComci = comci.code)
    }
}
