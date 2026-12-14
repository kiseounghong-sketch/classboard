package app.classboard

import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/** 공지 한 건. 시간은 모두 epoch 밀리초, due 는 "YYYY-MM-DD" (없으면 빈 문자열). */
data class Notice(
    val id: String,
    val text: String,
    val urgent: Boolean,
    val showAt: Long,
    val expireAt: Long,
    val due: String,
    val bannerSec: Int,
)

object Notices {
    /** 긴급 공지가 시작된 뒤 이 시간이 지나면, 뒤늦게 켜진 칠판에는 띠를 다시 띄우지 않는다. */
    const val BANNER_FRESH_MS = 30 * 60 * 1000L

    /** RTDB 의 notices 노드({id: {...}}) JSON 을 목록으로 바꾼다. 형식이 틀린 항목은 건너뛴다. */
    fun parse(json: String?): List<Notice> {
        if (json.isNullOrBlank() || json == "null") return emptyList()
        val cached = cache
        if (cached != null && cached.first == json) return cached.second
        return parseNow(json).also { cache = json to it }
    }

    /** 마지막으로 푼 내용. 서비스가 10초마다 같은 내용을 확인하므로 매번 다시 풀지 않는다. */
    @Volatile private var cache: Pair<String, List<Notice>>? = null
    private val DUE_FORMAT = Regex("""^(\d{4})-(\d{1,2})-(\d{1,2})$""")

    private fun parseNow(json: String): List<Notice> {
        val root = try { JSONObject(json) } catch (e: Exception) { return emptyList() }
        val out = ArrayList<Notice>()
        for (id in root.keys()) {
            val o = root.optJSONObject(id) ?: continue
            val text = o.optString("text", "").trim()
            if (text.isEmpty()) continue
            out.add(
                Notice(
                    id = id,
                    text = text,
                    urgent = o.optBoolean("urgent", false),
                    showAt = o.optLong("showAt", 0L),
                    expireAt = o.optLong("expireAt", 0L),
                    due = o.optString("due", ""),
                    bannerSec = o.optInt("bannerSec", 180).coerceIn(10, 3600),
                )
            )
        }
        return out
    }

    fun isActive(n: Notice, now: Long): Boolean =
        n.showAt <= now && (n.expireAt == 0L || now < n.expireAt)

    /** 지금 화면에 보여야 하는 공지: 긴급 먼저, 그다음 최신순. */
    fun active(all: List<Notice>, now: Long): List<Notice> =
        all.filter { isActive(it, now) }
            .sortedWith(compareByDescending<Notice> { it.urgent }.thenByDescending { it.showAt }.thenBy { it.id })

    /** 지금 긴급 띠를 띄워야 하는 공지인지 (이미 띄운 적 있는지는 호출하는 쪽에서 확인). */
    fun shouldBanner(n: Notice, now: Long): Boolean =
        n.urgent && isActive(n, now) && now < n.showAt + maxOf(BANNER_FRESH_MS, n.bannerSec * 1000L)

    /** 마감일까지 남은 날: "D-3", "D-DAY", 지났으면 "마감 지남". 마감일이 없으면 null. */
    fun dday(due: String, now: Long, tz: TimeZone = TimeZone.getDefault()): String? {
        if (due.isEmpty()) return null
        val m = DUE_FORMAT.find(due.trim()) ?: return null
        val (y, mo, d) = m.destructured
        val target = Calendar.getInstance(tz).apply {
            clear(); set(y.toInt(), mo.toInt() - 1, d.toInt(), 12, 0, 0)
        }
        val today = Calendar.getInstance(tz).apply {
            timeInMillis = now
            set(Calendar.HOUR_OF_DAY, 12); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        val days = Math.round((target.timeInMillis - today.timeInMillis) / 86_400_000.0).toInt()
        return when {
            days > 0 -> "D-$days"
            days == 0 -> "D-DAY"
            else -> "마감 지남"
        }
    }

    /** 화면을 다시 그려야 하는지 판단하는 요약 문자열. */
    fun signature(active: List<Notice>, now: Long): String =
        active.joinToString("|") { "${it.id}:${it.text.hashCode()}:${it.urgent}:${dday(it.due, now) ?: ""}" }
}
