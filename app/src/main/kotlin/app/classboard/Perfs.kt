package app.classboard

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

/** 학생들이 칠판에서 직접 등록한 수행평가 일정. 기기에 저장해 두고, 날짜가 지나면 저절로 버린다. */
object Perfs {
    data class Item(val id: String, val subject: String, val text: String, val date: String)

    const val SUBJECT_MAX = 12
    const val TEXT_MAX = 20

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
        all(prefs).filter { it.date >= today.toString() }.sortedWith(compareBy<Item> { it.date }.thenBy { it.id })

    /** 등록할 수 없는 까닭. 등록해도 되면 null. */
    fun problem(subject: String, date: LocalDate?, today: LocalDate): String? = when {
        subject.isBlank() -> "과목을 써 주세요."
        date == null -> "날짜를 골라 주세요."
        date < today -> "지난 날짜는 등록할 수 없습니다."
        else -> null
    }

    fun add(prefs: Prefs, subject: String, text: String, date: LocalDate, today: LocalDate, now: Long = System.currentTimeMillis()) {
        require(problem(subject, date, today) == null)
        val item = Item("p$now", subject.trim().take(SUBJECT_MAX), text.trim().take(TEXT_MAX), date.toString())
        save(prefs, upcoming(prefs, today) + item) // 지난 일정은 이때 함께 버린다
    }

    fun remove(prefs: Prefs, ids: Set<String>) = save(prefs, all(prefs).filterNot { it.id in ids })
}
