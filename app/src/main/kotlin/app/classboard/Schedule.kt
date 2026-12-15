package app.classboard

import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit

/**
 * 나이스 교육정보 개방 포털의 학사일정(SchoolSchedule). 급식과 같은 학교의 것을 받는다.
 *
 * 인증키 없이 부르면 조건에 맞는 줄이 몇 개든 앞의 5줄만 온다(쪽 번호를 바꿔도 같다).
 * 그래서 기간을 한 주씩 나눠 묻고, 한 주에 5줄이 넘으면 그 주를 반으로 쪼개 다시 묻는다.
 */
object Schedule {
    /** 나이스의 하루 한 줄. grades 는 해당하는 학년(비어 있으면 모든 학년). */
    data class Event(val date: LocalDate, val name: String, val off: Boolean, val grades: Set<Int> = emptySet())

    /** 이름이 같은 날들을 이은 것 ("겨울방학" 12/31~2/1). open 은 받아 둔 기간 끝까지 이어져서 끝나는 날을 모른다는 뜻. */
    data class Span(val from: LocalDate, val to: LocalDate, val name: String, val off: Boolean, val open: Boolean = false)

    class Stored(val from: LocalDate, val to: LocalDate, val events: List<Event>)

    /** 오늘부터 몇 날 치를 받아 둘지. */
    const val HORIZON_DAYS = 42L
    private const val WINDOW_DAYS = 7L
    /** 한 번 받을 때 나이스를 부르는 횟수의 한도 (방학처럼 날마다 줄이 있는 기간에는 한 주에 세 번쯤 부른다). */
    private const val MAX_REQUESTS = 40
    /** 같은 이름이 이만큼 떨어져 있어도 한 일정으로 잇는다 (주말과 공휴일을 건너뛰려고). */
    private const val JOIN_GAP_DAYS = 5L

    private fun ymd(d: LocalDate) = d.toString().replace("-", "")
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun today(now: Long): LocalDate = ZonedDateTime.ofInstant(Instant.ofEpochMilli(now), SchoolZone).toLocalDate()

    // ---------------------------------------------------------------- 나이스에서 받기

    /** from 부터 to 까지의 학사일정. 부르는 횟수가 한도를 넘으면 받은 데까지만 돌려준다(둘째 값이 받은 마지막 날). */
    fun fetch(school: Meals.School, from: LocalDate, to: LocalDate): Stored {
        val out = LinkedHashSet<Event>()
        var calls = 0
        var doneTo = from.minusDays(1)

        fun ask(a: LocalDate, b: LocalDate): Boolean {
            if (calls >= MAX_REQUESTS) return false
            calls++
            val url = "https://open.neis.go.kr/hub/SchoolSchedule?Type=json&pIndex=1&pSize=5" +
                "&ATPT_OFCDC_SC_CODE=${enc(school.office)}&SD_SCHUL_CODE=${enc(school.code)}" +
                "&AA_FROM_YMD=${ymd(a)}&AA_TO_YMD=${ymd(b)}"
            val page = Meals.page(Meals.http(url), "SchoolSchedule")
            val rows = parse(page.rows)
            if (page.total > page.rows.length() && a < b) {
                val mid = a.plusDays(ChronoUnit.DAYS.between(a, b) / 2)
                return ask(a, mid) && ask(mid.plusDays(1), b)
            }
            out += rows
            doneTo = b
            return true
        }

        var a = from
        while (a <= to) {
            val b = minOf(a.plusDays(WINDOW_DAYS - 1), to)
            if (!ask(a, b)) break
            a = b.plusDays(1)
        }
        return Stored(from, doneTo, out.filter { it.date <= doneTo }.sortedBy { it.date })
    }

    internal fun parse(rows: JSONArray): List<Event> = List(rows.length()) { rows.getJSONObject(it) }.mapNotNull { r ->
        val raw = r.optString("AA_YMD")
        val date = try { LocalDate.of(raw.substring(0, 4).toInt(), raw.substring(4, 6).toInt(), raw.substring(6, 8).toInt()) } catch (_: Exception) { return@mapNotNull null }
        val name = r.optString("EVENT_NM").replace(Regex("""\s+"""), " ").trim()
        if (name.isEmpty()) return@mapNotNull null
        val grades = listOf("ONE", "TW", "THREE").mapIndexedNotNull { i, k -> (i + 1).takeIf { r.optString("${k}_GRADE_EVENT_YN").trim() == "Y" } }.toSet()
        Event(date, name, r.optString("SBTR_DD_SC_NM").trim().let { it == "휴업일" || it == "공휴일" }, grades)
    }

    // ---------------------------------------------------------------- 저장

    fun save(prefs: Prefs, s: Stored) {
        prefs.scheduleJson = JSONObject().put("from", s.from.toString()).put("to", s.to.toString())
            .put("events", JSONArray().apply {
                for (e in s.events) put(JSONObject().put("d", e.date.toString()).put("n", e.name).put("o", e.off).put("g", JSONArray(e.grades.sorted())))
            }).toString()
        prefs.scheduleError = ""
    }

    fun clear(prefs: Prefs) {
        prefs.scheduleJson = ""
        prefs.scheduleTriedAt = 0L
        prefs.scheduleError = ""
    }

    /**
     * 알림판에 쓸 학사일정: 나이스에서 받은 것에, 그 기간 밖의 날은 앱에 담아 둔 것(Seed)으로 채운다.
     * 나이스에서 받은 것이 없으면 담아 둔 것만 쓴다.
     */
    fun stored(prefs: Prefs): Stored? {
        val live = live(prefs)
        val seed = Seed.forSchool(prefs)?.schedule
        return when {
            live == null -> seed
            seed == null -> live
            else -> Stored(
                minOf(live.from, seed.from), maxOf(live.to, seed.to),
                (live.events + seed.events.filter { it.date < live.from || it.date > live.to }).sortedBy { it.date },
            )
        }
    }

    /** 나이스에서 받아 저장해 둔 학사일정. */
    fun live(prefs: Prefs): Stored? = try {
        val o = JSONObject(prefs.scheduleJson)
        val a = o.getJSONArray("events")
        Stored(LocalDate.parse(o.getString("from")), LocalDate.parse(o.getString("to")), List(a.length()) { a.getJSONObject(it) }.map { e ->
            val g = e.optJSONArray("g")
            Event(LocalDate.parse(e.getString("d")), e.getString("n"), e.optBoolean("o"), if (g == null) emptySet() else List(g.length()) { g.getInt(it) }.toSet())
        })
    } catch (_: Exception) {
        null
    }

    // ---------------------------------------------------------------- 언제 받을지

    /** 오늘 받은 것이 없으면 30분마다 해 보고, 오늘 받아 두었으면 12시간 뒤에 한 번 더 확인한다. */
    fun refreshDue(prefs: Prefs, now: Long): Boolean {
        if (Meals.school(prefs) == null) return false
        val interval = if (live(prefs)?.from == today(now)) 12 * 3_600_000L else 30 * 60_000L
        val tried = prefs.scheduleTriedAt
        return now - tried >= interval || tried - now > 3_600_000L
    }

    // ---------------------------------------------------------------- 보여 줄 모양

    /** 매주 돌아와서 알릴 것이 없는 줄. */
    private fun noise(name: String) = name.contains("토요휴업")

    /**
     * 오늘 이후(오늘 포함)의 일정을 가까운 순으로. 같은 이름이 이어지는 날들은 하나로 묶는다.
     * grade 를 주면 그 학년에 해당하지 않는 일정은 뺀다.
     */
    fun upcoming(prefs: Prefs, today: LocalDate, grade: Int? = null): List<Span> {
        val s = stored(prefs) ?: return emptyList()
        val events = s.events.filter { it.date >= today && !noise(it.name) && (grade == null || it.grades.isEmpty() || grade in it.grades) }
        val spans = ArrayList<Span>()
        for ((name, days) in events.groupBy { it.name }) {
            var cur: Span? = null
            for (e in days.sortedBy { it.date }) {
                val c = cur
                cur = if (c != null && ChronoUnit.DAYS.between(c.to, e.date) <= JOIN_GAP_DAYS) c.copy(to = e.date, off = c.off && e.off)
                else { c?.let(spans::add); Span(e.date, e.date, name, e.off) }
            }
            cur?.let(spans::add)
        }
        // 받아 둔 기간의 끝에 닿은 여러 날짜리 일정은 더 이어질 수 있으니 끝나는 날을 적지 않는다
        return spans.map { if (it.from < it.to && ChronoUnit.DAYS.between(it.to, s.to) < JOIN_GAP_DAYS) it.copy(open = true) else it }
            .sortedWith(compareBy<Span> { it.from }.thenBy { it.to })
    }

    private val EXAM = Regex("고사|지필|시험|학력평가|모의평가|수능")

    /** 머리줄의 D-day 로 보일 것: 가장 가까운 시험 하나와 방학 하나 (이름, 날짜). */
    fun ddays(spans: List<Span>, today: LocalDate): List<Pair<String, LocalDate>> {
        val ahead = spans.filter { it.from >= today }
        val exam = ahead.firstOrNull { EXAM.containsMatchIn(it.name) }?.let { it.name.replace(Regex("""\s*\(.*?\)"""), "").trim() to it.from }
        val vacation = ahead.firstOrNull { it.name.endsWith("방학식") || it.name.endsWith("방학") }?.let { it.name.removeSuffix("식").trim() to it.from }
        return listOfNotNull(exam, vacation).sortedBy { it.second }
    }

    /** 졸업식인가: "졸업식", "제45회 졸업식" 은 맞고, "졸업식 예행연습", "졸업사정회" 는 아니다. */
    fun isGraduation(name: String): Boolean {
        val s = name.replace(Regex("""\s+"""), "")
        return s.endsWith("졸업식") && "예행" !in s
    }

    /**
     * 오늘(포함) 이후 가장 가까운 졸업식 날. 알림판의 졸업 테마가 이 날로 켜진다.
     * 졸업식은 3학년 행사로 올라오지만 학교 전체의 일이라 학년은 가리지 않는다.
     */
    fun graduation(prefs: Prefs, today: LocalDate): LocalDate? =
        stored(prefs)?.events?.filter { it.date >= today && isGraduation(it.name) }?.minOfOrNull { it.date }

    private val DAYS = arrayOf("월", "화", "수", "목", "금", "토", "일")
    fun md(d: LocalDate) = "${d.monthValue}/${d.dayOfMonth}(${DAYS[d.dayOfWeek.value - 1]})"

    private fun day(d: LocalDate) = "${d.monthValue}/${d.dayOfMonth}"

    /** 하루짜리는 요일까지 "12/25(금)". 여러 날은 짧게 "12/14~16", 달이 넘어가면 "12/31~2/1", 끝을 모르면 "12/31부터". */
    fun whenText(s: Span): String = when {
        s.from == s.to -> md(s.from)
        s.open -> "${day(s.from)}부터"
        s.from.month == s.to.month -> "${day(s.from)}~${s.to.dayOfMonth}"
        else -> "${day(s.from)}~${day(s.to)}"
    }
}
