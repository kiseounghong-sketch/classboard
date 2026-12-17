package app.classboard

import org.json.JSONArray
import org.json.JSONObject
import app.classboard.comcigan.SchoolZone
import java.time.LocalDate

/**
 * 입력 페이지에서 넣은 자료(파이어베이스)를 기기에 저장해 둔 것에서 꺼낸다. 모양은 docs/data-v2.md.
 *  - 반 자료(/v2/classes/{code}): 공지, 수행평가, 가정통신문, 생일, 청소 구역, 칸 켜고 끄기
 *  - 학교 공통(/v2/school): 오늘 일과(단축수업·모의고사), 일과표, 방과후 휴강(강좌 하나 또는 전체), 시험·방학 D-day
 * 모양이 틀린 항목은 건너뛴다.
 */
object Cloud {
    private fun obj(s: String): JSONObject = try { JSONObject(s) } catch (_: Exception) { JSONObject() }

    fun klass(prefs: Prefs): JSONObject = obj(prefs.classJson)
    fun school(prefs: Prefs): JSONObject = obj(prefs.schoolJson)

    /** {id: {...}} 를 id 순으로 늘어놓는다. */
    private fun children(o: JSONObject?): List<Pair<String, JSONObject>> {
        if (o == null) return emptyList()
        return o.keys().asSequence().toList().sorted().mapNotNull { id -> o.optJSONObject(id)?.let { id to it } }
    }

    private fun date(s: String): LocalDate? = try { LocalDate.parse(s.trim()) } catch (_: Exception) { null }

    /** 입력 페이지에서 넣은 수행평가 가운데 오늘 이후의 것. */
    fun perfs(prefs: Prefs, today: LocalDate): List<Perfs.Item> = children(klass(prefs).optJSONObject("perfs")).mapNotNull { (id, o) ->
        val d = date(o.optString("date")) ?: return@mapNotNull null
        val subject = o.optString("subject").trim()
        if (subject.isEmpty() || d < today) null else Perfs.Item(id, subject, o.optString("text").trim(), d.toString())
    }

    /** 가정통신문: (내용, 내는 날). 오늘 이후의 것만. */
    fun letters(prefs: Prefs, today: LocalDate): List<Pair<String, LocalDate>> = children(klass(prefs).optJSONObject("letters")).mapNotNull { (_, o) ->
        val d = date(o.optString("date")) ?: return@mapNotNull null
        val text = o.optString("text").trim()
        if (text.isEmpty() || d < today) null else text to d
    }.sortedBy { it.second }

    /** 생일: (이름, 다가오는 생일 날짜). 오늘이 생일이면 오늘. */
    fun birthdays(prefs: Prefs, today: LocalDate): List<Pair<String, LocalDate>> = children(klass(prefs).optJSONObject("birthdays")).mapNotNull { (_, o) ->
        val name = o.optString("name").trim()
        val m = Regex("""^(\d{1,2})-(\d{1,2})$""").find(o.optString("md").trim()) ?: return@mapNotNull null
        if (name.isEmpty()) return@mapNotNull null
        fun on(year: Int): LocalDate? = try {
            LocalDate.of(year, m.groupValues[1].toInt(), m.groupValues[2].toInt())
        } catch (_: Exception) {
            // 2월 29일생은 평년에 2월 28일로 본다
            if (m.groupValues[1].toInt() == 2 && m.groupValues[2].toInt() == 29) LocalDate.of(year, 2, 28) else null
        }
        val thisYear = on(today.year) ?: return@mapNotNull null
        name to (if (thisYear >= today) thisYear else on(today.year + 1) ?: return@mapNotNull null)
    }.sortedBy { it.second }

    /** 청소 구역: 한 줄에 "구역: 맡은 사람". */
    fun zones(prefs: Prefs): List<Pair<String, String>> = klass(prefs).optString("zones").lines().mapNotNull { line ->
        val i = line.indexOfFirst { it == ':' || it == '：' }
        if (i <= 0) return@mapNotNull null
        val zone = line.substring(0, i).trim()
        val who = line.substring(i + 1).trim()
        if (zone.isEmpty() || who.isEmpty()) null else zone to who
    }

    /** 칸 켜고 끄기. 적혀 있는 것만 들어 있다(없으면 켜진 것). */
    fun on(prefs: Prefs): JSONObject? = klass(prefs).optJSONObject("on")?.let { src ->
        JSONObject().apply { for (k in src.keys()) if (src.opt(k) is Boolean) put(k, src.getBoolean(k)) }
    }

    /** 그 칸이 켜져 있는지 (위젯용). */
    fun isOn(prefs: Prefs, key: String): Boolean = klass(prefs).optJSONObject("on")?.optBoolean(key, true) ?: true

    /** 오늘 방과후: 전체 휴강이면 all 이 참이고 keep 에 그래도 하는 강좌, 아니면 off 에 휴강인 강좌. */
    data class After(val all: Boolean, val off: List<String>, val keep: List<String>)

    /** 오늘 알릴 방과후 휴강. 전체 휴강인 날에는 강좌 하나씩 넣은 휴강을 보지 않는다. 알릴 것이 없으면 null. */
    fun after(prefs: Prefs, today: LocalDate): After? {
        afterAll(prefs, today)?.let { return After(true, emptyList(), it) }
        val off = afterOff(prefs, today).distinct()
        return if (off.isEmpty()) null else After(false, off, emptyList())
    }

    /** 오늘이 방과후 전체 휴강인 날이면 그래도 하는 강좌 이름(없으면 빈 목록), 아니면 null. */
    fun afterAll(prefs: Prefs, today: LocalDate): List<String>? {
        val days = children(school(prefs).optJSONObject("afterAll")).filter { (_, o) -> date(o.optString("date")) == today }
        if (days.isEmpty()) return null
        return days.flatMap { (_, o) -> o.optString("keep").split(Regex("[,，、\n]+")) }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    }

    /** 오늘 휴강인 방과후 강좌 이름. */
    fun afterOff(prefs: Prefs, today: LocalDate): List<String> = children(school(prefs).optJSONObject("afterOff")).mapNotNull { (_, o) ->
        o.optString("name").trim().takeIf { it.isNotEmpty() && date(o.optString("date")) == today }
    }

    /** 입력 페이지에서 넣은 시험·방학 D-day: (이름, 날짜). 오늘 이후의 것만. */
    fun events(prefs: Prefs, today: LocalDate): List<Pair<String, LocalDate>> = children(school(prefs).optJSONObject("events")).mapNotNull { (_, o) ->
        val d = date(o.optString("date")) ?: return@mapNotNull null
        val name = o.optString("name").trim()
        if (name.isEmpty() || d < today) null else name to d
    }.sortedBy { it.second }

    /** 오늘 일과: "normal", "short"(단축수업), "mock"(모의고사). 날짜가 오늘인 것만 따른다. */
    fun day(prefs: Prefs, today: LocalDate): String {
        val d = school(prefs).optJSONObject("day") ?: return "normal"
        if (date(d.optString("date")) != today) return "normal"
        return d.optString("mode").takeIf { it == "short" || it == "mock" } ?: "normal"
    }

    /** 입력 페이지에서 고친 일과표. 화면의 schedules 와 같은 모양이라 그대로 넘긴다. 없으면 null(화면의 기본값). */
    fun bells(prefs: Prefs): JSONObject? = school(prefs).optJSONObject("bells")?.takeIf { it.length() > 0 }

    private fun minute(s: String): Int? = Regex("""^(\d{1,2}):(\d{2})$""").find(s.trim())?.let { it.groupValues[1].toInt() * 60 + it.groupValues[2].toInt() }

    /**
     * 점심시간이 끝나는 때(자정부터 몇 분): 그날 일과표에서 가장 긴 쉬는 시간(30분 이상) 다음 교시가 시작하는 시각.
     * 알림판 화면(board.html 의 lunchEnd)과 같은 셈이다. 일과표를 고치지 않았으면 기본 일과(평소 13:20, 단축수업 12:50).
     */
    fun lunchEnd(prefs: Prefs, today: LocalDate): Int {
        val mode = day(prefs, today)
        val fallback = if (mode == "short") 12 * 60 + 50 else 13 * 60 + 20
        val s = bells(prefs)?.optJSONObject(mode) ?: return fallback
        val periods = ArrayList<Pair<Int, Int>>()
        if (mode == "mock") {
            val items = s.optJSONArray("items") ?: return fallback
            for (i in 0 until items.length()) {
                val it = items.optJSONObject(i) ?: continue
                if (it.optBoolean("rest")) continue
                periods += (minute(it.optString("start")) ?: continue) to (minute(it.optString("end")) ?: continue)
            }
        } else {
            val len = s.optInt("classMin", Timetable.CLASS_MIN)
            for (t in strings(s.optJSONArray("starts"))) minute(t)?.let { periods += it to it + len }
        }
        var gap = 29
        var at = fallback
        for (k in 1 until periods.size) {
            val g = periods[k].first - periods[k - 1].second
            if (g > gap) { gap = g; at = periods[k].first }
        }
        return at
    }

    /** 단축수업 날의 기본 시작 시각(알림판 화면의 기본 일과표와 같다). */
    private val SHORT_STARTS = intArrayOf(520, 570, 620, 670, 770, 820, 870)

    /**
     * 지금 수업 중인 교시(1부터). 쉬는 시간·수업 전후·모의고사 날에는 null.
     * 입력 페이지에서 고친 일과표를 따르고, 없으면 기본 일과(평소 50분, 단축수업 40분). 알림판 화면의 교시 셈과 같다.
     */
    fun periodNow(prefs: Prefs, now: Long): Int? {
        val t = java.time.Instant.ofEpochMilli(now).atZone(SchoolZone)
        val mode = day(prefs, t.toLocalDate())
        if (mode == "mock") return null
        val m = t.hour * 60 + t.minute
        val s = bells(prefs)?.optJSONObject(mode)
        val starts = s?.optJSONArray("starts")?.let { a -> strings(a).mapNotNull { minute(it) } }?.takeIf { it.isNotEmpty() }
            ?: (if (mode == "short") SHORT_STARTS else Timetable.DEFAULT_STARTS).toList()
        val len = s?.optInt("classMin", 0)?.takeIf { it > 0 } ?: if (mode == "short") 40 else Timetable.CLASS_MIN
        val k = starts.indexOfFirst { m >= it && m < it + len }
        return if (k >= 0) k + 1 else null
    }

    /**
     * 급식을 하나씩 보일 때 지금 보일 쪽: "lunch" 또는 "dinner". 함께 보이는 반이면 null.
     * 3.12부터는 하나씩 보이는 것이 기본이고, 입력 페이지에서 "점심·저녁 함께 보기"를 켠 반만 함께 보인다.
     */
    fun mealNow(prefs: Prefs, now: Long): String? {
        if (klass(prefs).optJSONObject("on")?.optBoolean("mealboth", false) == true) return null
        val t = java.time.Instant.ofEpochMilli(now).atZone(SchoolZone)
        return if (t.hour * 60 + t.minute < lunchEnd(prefs, t.toLocalDate())) "lunch" else "dinner"
    }

    /** 받아 둔 자료가 바뀌었는지 알아보는 값. */
    fun signature(prefs: Prefs): String = "${prefs.classJson.hashCode()}:${prefs.schoolJson.hashCode()}"

    internal fun strings(a: JSONArray?): List<String> = if (a == null) emptyList() else List(a.length()) { a.optString(it) }
}
