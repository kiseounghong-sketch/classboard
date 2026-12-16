package app.classboard

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

/** 학생들이 칠판에서 직접 등록한 수행평가 일정. 기기에 저장해 두고, 날짜가 지나면 저절로 버린다. */
object Perfs {
    data class Item(val id: String, val subject: String, val text: String, val date: String)

    const val SUBJECT_MAX = 12
    const val TEXT_MAX = 20
    const val PERIODS = 7 // 등록 창에서 고를 수 있는 교시

    fun all(prefs: Prefs): List<Item> = try {
        val a = JSONArray(prefs.perfsJson)
        List(a.length()) { a.getJSONObject(it) }.map {
            Item(it.optString("id"), it.optString("subject"), it.optString("text"), it.optString("date"))
        }.filter { it.id.isNotBlank() && it.subject.isNotBlank() && runCatching { LocalDate.parse(it.date) }.isSuccess }
    } catch (_: Exception) {
        emptyList()
    }

    private fun save(prefs: Prefs, items: List<Item>) {
        prefs.perfsJson = JSONArray().apply {
            items.forEach { put(JSONObject().put("id", it.id).put("subject", it.subject).put("text", it.text).put("date", it.date)) }
        }.toString()
    }

    /** 오늘 이후의 일정을 가까운 순으로. */
    fun upcoming(prefs: Prefs, today: LocalDate): List<Item> =
        all(prefs).filter { it.date >= today.toString() }.sortedWith(ORDER)

    /** 등록할 수 없는 까닭. 등록해도 되면 null. */
    fun problem(subject: String, date: LocalDate?, today: LocalDate): String? = when {
        subject.isBlank() -> "과목을 써 주세요."
        date == null -> "날짜를 골라 주세요."
        date < today -> "지난 날짜는 등록할 수 없습니다."
        else -> null
    }

    private val PERIOD = Regex("""^(\d{1,2})교시""")

    /** 내용 앞에 적힌 교시. 없으면 0. */
    fun period(text: String): Int = PERIOD.find(text.trim())?.groupValues?.get(1)?.toIntOrNull() ?: 0

    /** 보이는 차례: 가까운 날부터, 같은 날은 교시 차례로(교시가 없는 것은 그 뒤에), 그다음은 넣은 차례. */
    val ORDER: Comparator<Item> = compareBy<Item> { it.date }.thenBy { period(it.text).let { p -> if (p == 0) Int.MAX_VALUE else p } }.thenBy { it.id }

    /** 교시를 고르면 내용 앞에 "3교시 "로 붙인다. 입력 페이지도 같은 모양으로 저장해서, 칠판과 위젯은 내용을 그대로 보이면 된다. */
    fun withPeriod(period: Int, text: String): String =
        if (period in 1..PERIODS) "${period}교시 ${text.trim()}".trim() else text.trim()

    fun add(prefs: Prefs, subject: String, text: String, date: LocalDate, today: LocalDate, now: Long = System.currentTimeMillis(), period: Int = 0) {
        require(problem(subject, date, today) == null)
        val item = Item("p$now", subject.trim().take(SUBJECT_MAX), withPeriod(period, text.trim().take(TEXT_MAX)), date.toString())
        save(prefs, upcoming(prefs, today) + item) // 지난 일정은 이때 함께 버린다
    }

    fun remove(prefs: Prefs, ids: Set<String>) = save(prefs, all(prefs).filterNot { it.id in ids })
}
