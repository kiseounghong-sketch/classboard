package app.classboard

import app.classboard.comcigan.SchoolZone
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/**
 * 공지 한 건. 시간은 모두 epoch 밀리초, due 는 "YYYY-MM-DD" (없으면 빈 문자열). poster 는 붙인 포스터 그림 (없으면 null).
 * 3.13: date·period 는 공지가 알리는 일의 날짜와 교시(없으면 ""·0), order 는 입력 페이지에서 정한 차례(없으면 null),
 * by 는 보낸 사람("사회쌤"). extra 는 그 밖의 단순한 항목(글·숫자·참거짓)으로, 알림판 화면에 그대로 넘긴다:
 * 화면에 새 항목을 보이게 할 때 앱을 다시 설치하지 않아도 되도록.
 */
data class Notice(
    val id: String,
    val text: String,
    val urgent: Boolean,
    val showAt: Long,
    val expireAt: Long,
    val due: String,
    val bannerSec: Int,
    val poster: Poster? = null,
    val by: String = "",
    val date: String = "",
    val period: Int = 0,
    val order: Double? = null,
    val extra: Map<String, Any> = emptyMap(),
)

/** 공지에 붙인 포스터 그림: /v2/posters/{id}/data 에 있다. w, h 는 그림의 크기(비율을 알려고 쓴다). */
data class Poster(val id: String, val w: Int, val h: Int)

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
    private val POSTER_ID = Regex("^[A-Za-z0-9_-]{4,40}$")

    private fun poster(o: JSONObject?): Poster? {
        o ?: return null
        val id = o.optString("id"); val w = o.optInt("w"); val h = o.optInt("h")
        return if (POSTER_ID.matches(id) && w > 0 && h > 0) Poster(id, w, h) else null
    }

    /** 화면에 그대로 넘기는 단순한 항목: 이름이 짧고, 값이 글(300자까지)·숫자·참거짓인 것. */
    private val EXTRA_KEY = Regex("^[A-Za-z][A-Za-z0-9_]{0,23}$")
    private const val EXTRA_MAX = 24
    private fun extras(o: JSONObject): Map<String, Any> {
        val out = LinkedHashMap<String, Any>()
        for (k in o.keys()) {
            if (out.size >= EXTRA_MAX) break
            if (!EXTRA_KEY.matches(k)) continue
            when (val v = o.opt(k)) {
                is String -> if (v.length <= 300) out[k] = v
                is Boolean -> out[k] = v
                is Number -> if (v.toDouble().isFinite()) out[k] = v
            }
        }
        return out
    }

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
                    poster = poster(o.optJSONObject("poster")),
                    by = o.optString("by", "").trim().take(12),
                    date = o.optString("date", "").trim().takeIf { DUE_FORMAT.matches(it) }.orEmpty(),
                    period = o.optInt("period", 0).takeIf { it in 1..10 } ?: 0,
                    order = (o.opt("order") as? Number)?.toDouble()?.takeIf { it.isFinite() },
                    extra = extras(o),
                )
            )
        }
        return out
    }

    // 주소에 쓰는 영문·숫자·기호까지만 주소로 본다: "…/abc)에 참여" 처럼 한글이 붙어 있어도 주소가 거기서 끝난다
    private val LINK = Regex("""https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+""", RegexOption.IGNORE_CASE)
    private val LINK_TAIL = Regex("""[.,;:!?)\]}>'"]+$""")
    private val SPACES = Regex("""\s+""")

    /**
     * 공지 글에 든 첫 주소(http, https)와, 주소를 뺀 나머지 글. 주소가 없으면 null.
     * 알림판 화면(board.html 의 linkOf)과 같은 규칙이다: 알림판은 주소 대신 QR코드를 그리고,
     * QR코드를 그릴 수 없는 위젯과 긴급 띠는 주소를 뺀 글만 보인다. 주소뿐인 공지는 사이트 이름을 글로 쓴다.
     */
    fun link(text: String): Pair<String, String>? {
        val m = LINK.find(text) ?: return null
        val raw = m.value.replace(LINK_TAIL, "") // 문장 끝의 마침표나 닫는 괄호는 주소가 아니다
        val host = try { java.net.URL(raw).host.orEmpty() } catch (e: Exception) { "" }
        if (host.isEmpty()) return null
        val rest = (text.substring(0, m.range.first) + " " + text.substring(m.range.first + raw.length)).replace(SPACES, " ").trim()
        return raw to rest.ifEmpty { host }
    }

    /** 주소를 뺀 공지 글 (주소가 없으면 그대로). */
    fun plain(text: String): String = link(text)?.second ?: text

    /** 긴급 띠에 쓰는 글: 날짜·교시가 있으면 앞에 "내일 1교시"처럼 붙이고, 주소는 뺀다. */
    fun shown(n: Notice, today: java.time.LocalDate = java.time.LocalDate.now(SchoolZone)): String =
        listOfNotNull(whenLabel(n.date, n.period, today, null), plain(n.text)).joinToString(" ")

    fun isActive(n: Notice, now: Long): Boolean =
        n.showAt <= now && (n.expireAt == 0L || now < n.expireAt)

    /**
     * 공지의 차례: 입력 페이지에서 차례를 정하지 않은 공지(새로 온 것)가 먼저, 그 안에서는 긴급 먼저·최신순.
     * 그다음 차례를 정한 공지가 정한 차례대로. 알림판 화면(board.html 의 byOrder)과 입력 페이지도 같은 차례다.
     */
    val ORDER: Comparator<Notice> = compareBy<Notice> { it.order != null }
        .thenBy { it.order ?: 0.0 }
        .thenByDescending { if (it.order == null) it.urgent else false }
        .thenByDescending { if (it.order == null) it.showAt else 0L }
        .thenBy { it.id }

    /** 지금 화면에 보여야 하는 공지 ([ORDER] 차례). */
    fun active(all: List<Notice>, now: Long): List<Notice> =
        all.filter { isActive(it, now) }.sortedWith(ORDER)

    /** 곧 뜰 예약 공지: [days] 일 안에 띄울 것, 띄우는 순서대로. 종례 화면의 "내일"·"다음 주" 칸에 쓴다. */
    fun later(all: List<Notice>, now: Long, days: Int = 10): List<Notice> =
        all.filter { it.showAt > now && it.showAt <= now + days * 86_400_000L && (it.expireAt == 0L || it.expireAt > it.showAt) }
            .sortedWith(compareBy<Notice> { it.showAt }.thenBy { it.id })

    /**
     * 공지가 알리는 일의 날짜·교시를 오늘에 맞춰 쓴 앞말: "지금!", "오늘 1교시", "내일", "12월 28일 1교시".
     * 날짜가 없으면 null. [periodNow] 는 지금 수업 중인 교시(없으면 null). 알림판 화면(board.html 의 whenLabel)과 같은 규칙이다.
     */
    fun whenLabel(date: String, period: Int, today: java.time.LocalDate, periodNow: Int?): String? {
        val d = try { java.time.LocalDate.parse(date) } catch (_: Exception) { return null }
        val p = if (period in 1..10) " ${period}교시" else ""
        return when {
            d == today && period in 1..10 && periodNow == period -> "지금!"
            d == today -> "오늘$p"
            d == today.plusDays(1) -> "내일$p"
            else -> "${d.monthValue}월 ${d.dayOfMonth}일$p"
        }
    }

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
        active.joinToString("|") { "${it.id}:${it.text.hashCode()}:${it.urgent}:${dday(it.due, now) ?: ""}:${it.date}:${it.period}:${it.order}:${it.by}" }
}
