package app.classboard

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.widget.RemoteViews
import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** 위젯 목록의 한 줄: 왼쪽에 작은 이름표, 오른쪽에 내용. big 은 공지처럼 크게 보일 줄(이름표가 없다). tint 는 이름표의 빛깔. */
class WidgetRow(val label: String, val body: CharSequence, val big: Boolean = false, val tint: Int = R.color.chalk_soft)

/**
 * 위젯에 보일 것. 알림판 화면에 넘기는 것과 같은 자료(BoardData)로 만들어서, 앱을 열었을 때 나오는 것이 위젯에도 그대로 나온다.
 * 놓는 자리: 머리줄의 날짜 아래에 시험·방학 D-day, 왼쪽에 공지, 오른쪽에 방과후 휴강·생일·급식,
 * 맨 아래에 학사일정·수행평가·가정통신문(옆으로 이어 써서 자리를 아낀다).
 * (오늘 시간표는 머리줄 아래에 따로 한 줄로 둔다. 청소 구역과 종례 화면처럼 정해진 때에만 뜨는 화면은 위젯에 없다.)
 */
object WidgetRows {
    /** dday: 머리줄 날짜 아래, notices: 왼쪽 목록, side: 오른쪽 목록, sched·perf·letter: 맨 아래 세 줄. 없는 것은 null 이나 빈 목록. */
    class Content(
        val dday: CharSequence?, val notices: List<WidgetRow>, val side: List<WidgetRow>,
        val sched: CharSequence?, val perf: CharSequence?, val letter: CharSequence?,
    ) {
        companion object { val EMPTY = Content(null, emptyList(), emptyList(), null, null, null) }
    }

    /** 학사일정을 몇 개까지 보일지 (알림판과 같다). */
    private const val SCHEDULE_ROWS = 6
    /** 생일을 며칠 전부터 보일지 (알림판과 같다). */
    private const val BIRTHDAY_DAYS = 7L
    /** 아래 줄에서 일정과 일정 사이의 틈. 한 일정 안에서는 줄이 바뀌지 않게 붙는 빈칸을 쓴다. */
    private const val GAP = "       "
    private const val NBSP = '\u00A0'

    private fun list(a: JSONArray?): List<JSONObject> = if (a == null) emptyList() else List(a.length()) { a.optJSONObject(it) }.filterNotNull()
    private fun date(s: String): LocalDate? = try { LocalDate.parse(s) } catch (_: Exception) { null }
    private fun dday(d: LocalDate, today: LocalDate): String = ChronoUnit.DAYS.between(today, d).let { if (it == 0L) "D-DAY" else "D-$it" }

    fun build(ctx: Context, prefs: Prefs, now: Long = prefs.now()): Content {
        val d = BoardData.build(prefs, now)
        val today = Instant.ofEpochMilli(now).atZone(SchoolZone).toLocalDate()
        val on = d.optJSONObject("on")
        fun shown(key: String) = on?.optBoolean(key, true) ?: true
        val soft = ctx.getColor(R.color.chalk_soft)
        val pink = ctx.getColor(R.color.chalk_pink)
        val butter = ctx.getColor(R.color.chalk_butter)
        val notices = ArrayList<WidgetRow>()
        val side = ArrayList<WidgetRow>()

        fun SpannableStringBuilder.bold(s: String) = apply {
            val from = length
            append(s)
            setSpan(StyleSpan(Typeface.BOLD), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        /** D-숫자: 굵게, 노란 분필 빛깔 */
        fun SpannableStringBuilder.due(s: String) = apply {
            val from = length
            bold(s)
            setSpan(ForegroundColorSpan(butter), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        fun SpannableStringBuilder.soft(s: String) = apply {
            val from = length
            append(s)
            setSpan(ForegroundColorSpan(soft), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        /** "D-3 수학 독서 보고서 12/11(금)" 들을 옆으로 이어 쓴다. 자리가 모자라면 일정 사이에서 줄이 바뀐다. */
        fun dated(items: List<Pair<String, LocalDate>>): CharSequence = SpannableStringBuilder().apply {
            for ((text, day) in items) {
                if (isNotEmpty()) append(GAP)
                due(dday(day, today)).append(NBSP).append(text.replace(' ', NBSP)).append(NBSP).soft(Schedule.md(day))
            }
        }

        // 공지: 한 건에 한 줄, 크게. 긴급은 앞에 분홍 "긴급"
        for (n in list(d.optJSONArray("notices"))) {
            val body = SpannableStringBuilder()
            if (n.optBoolean("urgent")) {
                body.append("긴급")
                body.setSpan(ForegroundColorSpan(pink), 0, body.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                body.setSpan(StyleSpan(Typeface.BOLD), 0, body.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                body.append(" ")
            }
            body.append(n.optString("text"))
            Notices.dday(n.optString("due"), now)?.let { body.append("  ").due(it) }
            notices += WidgetRow("", body, big = true)
        }

        // 시험·방학 D-day: 이름은 흐리게, D-숫자는 굵고 노랗게
        var ddayLine: CharSequence? = null
        if (shown("dday")) {
            val ahead = list(d.optJSONArray("events")).mapNotNull { e -> date(e.optString("date"))?.takeIf { it >= today }?.let { e.optString("name") to it } }
            if (ahead.isNotEmpty()) {
                ddayLine = SpannableStringBuilder().apply {
                    for ((name, day) in ahead) {
                        if (isNotEmpty()) append("     ")
                        soft(name.replace(' ', NBSP)).append(NBSP).due(dday(day, today))
                    }
                }
            }
        }

        // 방과후 휴강: 휴강인 강좌 이름만. 전체 휴강인 날에는 "오늘은 모두 휴강"과 그래도 하는 강좌
        if (shown("ac")) d.optJSONObject("after")?.let { a ->
            fun names(key: String) = a.optJSONArray(key)?.let { arr -> List(arr.length()) { arr.optString(it).trim() } }.orEmpty().filter { it.isNotEmpty() }
            val keep = names("keep")
            val off = names("off")
            if (a.optBoolean("all")) {
                side += WidgetRow("방과후", SpannableStringBuilder().bold("오늘은 모두 휴강").apply {
                    if (keep.isNotEmpty()) append("\n").soft("하는 강좌 ").append(keep.joinToString(", "))
                }, tint = R.color.chalk_sky)
            } else if (off.isNotEmpty()) {
                side += WidgetRow("방과후", off.joinToString(", ") + " 휴강", tint = R.color.chalk_sky)
            }
        }

        // 생일: 일주일 전부터. 당일에는 축하 글
        if (shown("bday")) {
            val soon = list(d.optJSONArray("birthdays")).mapNotNull { b -> date(b.optString("date"))?.let { b.optString("name") to it } }
                .filter { ChronoUnit.DAYS.between(today, it.second) in 0..BIRTHDAY_DAYS }.sortedBy { it.second }
            if (soon.isNotEmpty()) {
                side += WidgetRow("생일", SpannableStringBuilder().apply {
                    for ((name, day) in soon) {
                        if (isNotEmpty()) append("\n")
                        if (day == today) append("🎂 ").bold(name).append(" 생일 축하해요 🎉")
                        else due(dday(day, today)).append("  ").append(name).append("  ").soft(Schedule.md(day))
                    }
                }, tint = R.color.chalk_butter)
            }
        }

        // 급식
        if (shown("meal")) {
            val meals = d.optJSONObject("meals")
            for ((label, key) in listOf("중식" to "lunch", "석식" to "dinner")) {
                val dishes = Cloud.strings(meals?.optJSONArray(key)).filter { it.isNotBlank() }
                if (dishes.isNotEmpty()) side += WidgetRow(label, dishes.joinToString(", "), tint = R.color.chalk_mint)
            }
        }

        // 학사일정: 날짜는 흐리게. 맨 아래에 옆으로 이어 쓴다
        var sched: CharSequence? = null
        if (shown("sched")) {
            val spans = list(d.optJSONArray("schedule")).mapNotNull { e ->
                val from = date(e.optString("from")) ?: return@mapNotNull null
                Schedule.Span(from, date(e.optString("to")) ?: from, e.optString("name"), e.optBoolean("off"), e.optBoolean("open"))
            }.take(SCHEDULE_ROWS)
            if (spans.isNotEmpty()) {
                sched = SpannableStringBuilder().apply {
                    for (sp in spans) {
                        if (isNotEmpty()) append(GAP)
                        soft(if (sp.from == today && sp.to == today) "오늘" else Schedule.whenText(sp)).append(NBSP).append(sp.name.replace(' ', NBSP))
                    }
                }
            }
        }

        // 수행평가, 가정통신문: 학사일정 아래에 같은 꼴로
        var perf: CharSequence? = null
        var letter: CharSequence? = null
        if (shown("perf")) {
            val perfs = list(d.optJSONArray("perfs")).mapNotNull { p ->
                date(p.optString("date"))?.takeIf { it >= today }?.let { listOf(p.optString("subject"), p.optString("text")).filter(String::isNotBlank).joinToString(" ") to it }
            }
            if (perfs.isNotEmpty()) perf = dated(perfs)
        }
        if (shown("letter")) {
            val letters = list(d.optJSONArray("letters")).mapNotNull { l -> date(l.optString("date"))?.takeIf { it >= today }?.let { l.optString("text") to it } }
            if (letters.isNotEmpty()) letter = dated(letters)
        }
        return Content(ddayLine, notices, side, sched, perf, letter)
    }

    /** 위젯 크기를 알 때: 위젯 너비(dp)와 설정의 글자 크기에 맞춘 줄글 크기(dp). 두 칸으로 나눠 쓰므로 너비의 2%쯤. */
    fun bodyDp(widthDp: Float, scale: Int): Float = (widthDp * 0.02f * SCALE[scale.coerceIn(0, 3)]).coerceIn(11f, 72f)

    /** 위젯 크기를 모를 때(안드로이드 11 이하): 설정의 글자 크기에 맞춘 줄글 크기(sp). */
    fun fallbackSp(scale: Int): Float = Prefs.ROW_SP[scale.coerceIn(0, 3)] * 0.6f

    private val SCALE = floatArrayOf(0.8f, 1f, 1.2f, 1.4f)
    /** 공지 글자는 줄글의 몇 배인지. */
    const val BIG = 1.35f
    /** 이름표 글자는 줄글의 몇 배인지. */
    const val LABEL = 0.8f

    /**
     * 목록의 한 줄을 그린다. bodyDp 가 0보다 크면 그 크기(dp)로, 아니면(위젯 크기를 모르는 옛 기기) 설정의 글자 크기(sp)로.
     */
    fun remote(ctx: Context, row: WidgetRow, bodyDp: Float, scale: Int): RemoteViews {
        val rv = RemoteViews(ctx.packageName, R.layout.widget_row)
        val unit = if (bodyDp > 0) TypedValue.COMPLEX_UNIT_DIP else TypedValue.COMPLEX_UNIT_SP
        val body = if (bodyDp > 0) bodyDp else fallbackSp(scale)
        rv.setViewVisibility(R.id.row_label, if (row.big) android.view.View.GONE else android.view.View.VISIBLE)
        rv.setTextViewText(R.id.row_label, row.label)
        rv.setTextColor(R.id.row_label, ctx.getColor(row.tint))
        rv.setTextViewTextSize(R.id.row_label, unit, body * LABEL)
        rv.setTextViewText(R.id.row_body, row.body)
        rv.setTextViewTextSize(R.id.row_body, unit, body * (if (row.big) BIG else 1f))
        // 줄 사이 여백도 글자 크기를 따라간다
        val pad = TypedValue.applyDimension(unit, body * (if (row.big) 0.32f else 0.18f), ctx.resources.displayMetrics).toInt()
        rv.setViewPadding(R.id.row_root, 0, pad, 0, pad)
        // 줄을 눌러도 알림판이 열리게 (위젯이 정해 둔 동작을 그대로 쓴다)
        rv.setOnClickFillInIntent(R.id.row_root, android.content.Intent())
        return rv
    }
}
