package app.classboard

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.StaticLayout
import android.text.TextPaint
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.ceil

/**
 * 위젯에 놓을 수 있는 칸. 수업 중에 학생이 봐도 괜찮은 것만 둔다(방과후 휴강, 생일, 놀이는 알림판에만 있다).
 * strip 은 가로 한 줄을 다 쓰는 띠(시간표), 아니면 판(둘씩 나란히 놓인다). head 는 따로 칸을 만들지 않고 머리줄의 시각·날짜 옆 빈자리에 놓는 것(D-day).
 * tint 는 판 이름의 빛깔.
 */
enum class WidgetPart(val key: String, val title: String, val strip: Boolean, val tint: Int, val head: Boolean = false) {
    TT("tt", "시간표", true, R.color.chalk_soft),
    NOTICE("notice", "공지", false, R.color.chalk_lav),
    MEAL("meal", "급식", false, R.color.chalk_mint),
    PERF("perf", "수행평가", false, R.color.chalk_butter),
    LETTER("letter", "가정통신문", false, R.color.chalk_sky),
    DDAY("dday", "D-day", false, R.color.chalk_pink, head = true);

    companion object {
        fun of(key: String): WidgetPart? = values().firstOrNull { it.key == key }
    }
}

/** 칠판 앱 설정에서 고른 위젯 칸과 그 차례. prefs 에는 "tt,notice,-meal,…" 처럼 적는다(앞에 "-" 가 붙은 칸은 숨김). */
object WidgetParts {
    val DEFAULT = listOf(WidgetPart.TT, WidgetPart.NOTICE, WidgetPart.MEAL, WidgetPart.PERF, WidgetPart.LETTER, WidgetPart.DDAY)

    data class Choice(val part: WidgetPart, val on: Boolean)

    /** 적어 둔 것을 읽는다. 모르는 이름은 버리고, 빠진 칸은 기본 차례대로 뒤에 켠 채로 붙인다. */
    fun load(prefs: Prefs): List<Choice> {
        val seen = LinkedHashMap<WidgetPart, Boolean>()
        for (raw in prefs.widgetParts.split(',')) {
            val t = raw.trim()
            val part = WidgetPart.of(t.removePrefix("-")) ?: continue
            if (part !in seen) seen[part] = !t.startsWith("-")
        }
        for (p in DEFAULT) if (p !in seen) seen[p] = true
        return seen.map { Choice(it.key, it.value) }
    }

    fun save(prefs: Prefs, list: List<Choice>) {
        prefs.widgetParts = list.joinToString(",") { (if (it.on) "" else "-") + it.part.key }
    }

    /** 켠 칸만 차례대로. */
    fun shown(prefs: Prefs): List<WidgetPart> = load(prefs).filter { it.on }.map { it.part }

    /** 설정 화면에 적는 한 줄: "시간표, 공지, 급식". */
    fun summary(list: List<Choice>): String = list.filter { it.on }.joinToString(", ") { it.part.title }.ifEmpty { "없음" }

    /**
     * 보일 칸을 줄로 묶는다: 띠는 혼자 한 줄, 판은 차례대로 둘씩 나란히(다음 것이 띠이거나 끝이면 혼자 한 줄).
     * 머리줄에 놓는 것(D-day)은 줄을 만들지 않는다. 예: 시간표 / 공지·급식 / 수행평가·가정통신문
     */
    fun rows(all: List<WidgetPart>): List<List<WidgetPart>> {
        val parts = all.filter { !it.head }
        val out = ArrayList<List<WidgetPart>>()
        var i = 0
        while (i < parts.size) {
            val p = parts[i]
            val q = parts.getOrNull(i + 1)
            if (!p.strip && q != null && !q.strip) {
                out += listOf(p, q)
                i += 2
            } else {
                out += listOf(p)
                i++
            }
        }
        return out
    }

    /** 남는 높이를 받아 늘어나는 줄: 공지가 든 줄, 공지가 없으면 마지막 판 줄. 판이 없으면 -1. */
    fun fillRow(rows: List<List<WidgetPart>>): Int =
        rows.indexOfFirst { WidgetPart.NOTICE in it }.takeIf { it >= 0 } ?: rows.indexOfLast { !it.first().strip }
}

/**
 * 위젯 칸마다 들어갈 글. 알림판 화면에 넘기는 것과 같은 자료(BoardData)로 만들어서, 알림판에 나오는 것과 어긋나지 않는다.
 * 입력 페이지에서 끈 칸은 위젯에서도 빠진다. 보일 것이 없는 칸은 글이 없다(위젯에서 칸째로 빠진다).
 */
object WidgetRows {
    /** 칸별 글. 없는 칸은 빠져 있다. */
    /** texts: 칸마다 글. ddays: 머리줄에 놓을 D-day 를 하나씩(학교 D-day 를 가까운 것부터, 그 뒤에 기념일 하나). 자리에 들어가는 만큼만 앞에서부터 놓는다. */
    class Content(val texts: Map<WidgetPart, CharSequence>, val ddays: List<CharSequence> = emptyList()) {
        operator fun get(part: WidgetPart): CharSequence? = texts[part]
        companion object { val EMPTY = Content(emptyMap()) }
    }

    /** 머리줄의 D-day 사이 빈칸. */
    const val DDAY_SEP = "      "

    fun joinDdays(items: List<CharSequence>): CharSequence = SpannableStringBuilder().apply {
        for (t in items) {
            if (isNotEmpty()) append(DDAY_SEP)
            append(t)
        }
    }

    private const val NBSP = '\u00A0'
    /** 글자 사이에 넣으면 그 사이에서 줄이 바뀌지 않는 보이지 않는 글자(WORD JOINER). */
    private const val WJ = '\u2060'

    /**
     * 한글 낱말 안에서 줄이 바뀌지 않게 한다("배추김 / 치" 대신 "배추김치"가 다음 줄로).
     * 안드로이드는 한글을 글자마다 끊을 수 있어서, 빈칸이 아닌 글자 사이(한쪽이 한글·한자일 때)에 WORD JOINER 를 넣는다.
     */
    fun words(text: String): String {
        val out = StringBuilder(text.length * 2)
        for ((i, c) in text.withIndex()) {
            if (i > 0) {
                val p = text[i - 1]
                if (!p.isWhitespace() && !c.isWhitespace() && (p.code >= 0x2E80 || c.code >= 0x2E80)) out.append(WJ)
            }
            out.append(c)
        }
        return out.toString()
    }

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
        val mint = ctx.getColor(R.color.chalk_mint)
        val out = LinkedHashMap<WidgetPart, CharSequence>()

        fun SpannableStringBuilder.paint(s: String, color: Int, bold: Boolean = false) = apply {
            val from = length
            append(s)
            setSpan(ForegroundColorSpan(color), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (bold) setSpan(StyleSpan(Typeface.BOLD), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        /** 다음 항목으로: 줄을 바꾸고, 항목 사이에 반 줄쯤 틈을 둔다. */
        fun SpannableStringBuilder.next(gap: Boolean) = apply {
            if (isEmpty()) return@apply
            append('\n')
            if (gap) {
                // 틈 줄에 작은 빈칸 하나를 둔다: 글자가 없는 빈 줄은 글자 크기를 줄여도 한 줄 높이를 거의 다 차지해서
                val from = length
                append(" \n")
                setSpan(RelativeSizeSpan(GAP), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        /** "D-3  국어 독서 보고서  12/11(금)" 을 한 줄에 하나씩. */
        fun dated(items: List<Pair<String, LocalDate>>): CharSequence = SpannableStringBuilder().apply {
            for ((text, day) in items.sortedBy { it.second }) {
                next(false)
                paint(dday(day, today), butter, bold = true).append("  ").append(words(text)).append("  ").paint(Schedule.md(day), soft)
            }
        }

        // 시간표: 오늘 시간표 한 줄 (7교시가 끝나면 내일 시간표)
        if (Cloud.isOn(prefs, "tt")) Timetable.todayLine(ctx, prefs, now)?.let { out[WidgetPart.TT] = it }

        // 공지: 한 건에 한 단락. 긴급은 앞에 분홍 "긴급", 마감이 있으면 뒤에 노란 D-숫자.
        // 주소가 든 공지는 주소를 빼고 "QR"을 붙인다 (QR코드는 알림판 화면에서 보인다)
        // 날짜·교시가 있는 공지(3.13)는 앞에 "내일 1교시"·"지금!"처럼, 보낸 사람은 뒤에 흐리게
        val notices = list(d.optJSONArray("notices"))
        val periodNow = Cloud.periodNow(prefs, now)
        if (notices.isNotEmpty()) out[WidgetPart.NOTICE] = SpannableStringBuilder().apply {
            for (n in notices) {
                next(true)
                if (n.optBoolean("urgent")) paint("긴급", pink, bold = true).append(" ")
                Notices.whenLabel(n.optString("date"), n.optInt("period"), today, periodNow)?.let {
                    paint(words(it), if (it == "지금!") butter else mint, bold = true).append(" ")
                }
                val text = n.optString("text").trim()
                append(words(Notices.plain(text)))
                if (Notices.link(text) != null) append(" ").paint("QR", mint, bold = true)
                Notices.dday(n.optString("due"), now)?.let { append("  ").paint(it, butter, bold = true) }
                n.optString("by").trim().takeIf { it.isNotEmpty() }?.let { append("  ").paint(words(it), soft) }
            }
        }

        // 급식: 점심시간이 끝날 때까지는 "점심 …", 그 뒤에는 "저녁 …". 점심·저녁 함께 보기를 켠 반은 둘 다
        if (shown("meal")) {
            val meals = d.optJSONObject("meals")
            val rows = listOf("점심" to "lunch", "저녁" to "dinner").mapNotNull { (label, key) ->
                val dishes = Cloud.strings(meals?.optJSONArray(key)).filter { it.isNotBlank() }
                if (dishes.isEmpty()) null else Triple(label, key, dishes.joinToString(", ") { words(it.trim()) })
            }
            val only = if (rows.size == 2) Cloud.mealNow(prefs, now) else null
            val pick = rows.filter { only == null || only == it.second }
            if (pick.isNotEmpty()) out[WidgetPart.MEAL] = SpannableStringBuilder().apply {
                for ((label, _, text) in pick) {
                    next(true)
                    // 한 끼뿐인 날에는 판 이름(급식)으로 충분하다
                    if (rows.size > 1) paint(label, mint, bold = true).append(NBSP).append(NBSP)
                    append(text)
                }
            }
        }

        // 수행평가, 가정통신문: 오늘부터 앞으로 있는 것, 날짜 차례로
        if (shown("perf")) {
            val perfs = list(d.optJSONArray("perfs")).mapNotNull { p ->
                date(p.optString("date"))?.takeIf { it >= today }?.let { listOf(p.optString("subject"), p.optString("text")).filter(String::isNotBlank).joinToString(" ") to it }
            }
            if (perfs.isNotEmpty()) out[WidgetPart.PERF] = dated(perfs)
        }
        if (shown("letter")) {
            val letters = list(d.optJSONArray("letters")).mapNotNull { l -> date(l.optString("date"))?.takeIf { it >= today }?.let { l.optString("text") to it } }
            if (letters.isNotEmpty()) out[WidgetPart.LETTER] = dated(letters)
        }

        // 시험·방학 D-day: 이름은 흐리게, D-숫자는 굵고 노랗게. 머리줄의 시각·날짜 옆에 놓는다
        // 두 주 안으로 다가온 기념일 하나를 맨 뒤에 붙인다(자리가 모자라면 뒤에서부터 빠지므로 기념일이 먼저 빠진다)
        val ddays = ArrayList<CharSequence>()
        if (shown("dday")) {
            val ahead = list(d.optJSONArray("events")).mapNotNull { e -> date(e.optString("date"))?.takeIf { it >= today }?.let { e.optString("name") to it } }
            val all = ahead + listOfNotNull(Anniversaries.near(today, ahead)?.let { it.name to it.date })
            for ((name, day) in all) ddays += SpannableStringBuilder().paint(name.replace(' ', NBSP), soft).append(NBSP).paint(dday(day, today), butter, bold = true)
            if (ddays.isNotEmpty()) out[WidgetPart.DDAY] = joinDdays(ddays)
        }
        return Content(out, ddays)
    }

    /** 위젯 크기를 알 때: 위젯 너비(dp)와 설정의 글자 크기에 맞춘 줄글 크기(dp). 두 판이 나란히 놓이므로 너비의 2%쯤. */
    fun bodyDp(widthDp: Float, scale: Int): Float = (widthDp * 0.02f * SCALE[scale.coerceIn(0, 3)]).coerceIn(11f, 72f)

    /** 위젯 크기를 모를 때(안드로이드 11 이하): 설정의 글자 크기에 맞춘 줄글 크기(sp). */
    fun fallbackSp(scale: Int): Float = Prefs.ROW_SP[scale.coerceIn(0, 3)] * 0.6f

    private val SCALE = floatArrayOf(0.8f, 1f, 1.2f, 1.4f)
    /** 공지 글자는 줄글의 몇 배인지. */
    const val BIG = 1.62f
    /** 급식 글자는 줄글의 몇 배인지. */
    const val MEAL = 0.9f
    /** 판 이름 글자는 줄글의 몇 배인지. */
    const val LABEL = 0.8f
    /** 시간표 띠 글자는 줄글의 몇 배인지. */
    const val TT = 1.15f
    /** D-day 띠 글자는 줄글의 몇 배인지. */
    const val DDAY = 1.05f
    /** 항목 사이 틈은 한 줄의 몇 배 높이인지. */
    const val GAP = 0.3f

    /** 칸마다 글자가 줄글의 몇 배인지. */
    fun scale(part: WidgetPart): Float = when (part) {
        WidgetPart.TT -> TT
        WidgetPart.NOTICE -> BIG
        WidgetPart.MEAL -> MEAL
        WidgetPart.PERF, WidgetPart.LETTER -> 1f
        WidgetPart.DDAY -> DDAY
    }

    /** 한 줄의 높이가 글자 크기의 몇 배쯤인지. 한글 글꼴은 위아래 여백이 커서 줄 간격 1.12 를 넣으면 1.55배쯤이다(조금 넉넉히 잡는다). */
    const val LINE = 1.6f

    /**
     * 한 단락이 판 너비에서 몇 줄이 될지: 글자 너비를 어림한다(한글은 한 글자, 영문·숫자·빈칸은 반 글자 남짓, 줄이 바뀌지 않는 글자는 0).
     * 낱말 단위로 줄이 바뀌어 줄 끝이 조금씩 비므로 너비를 10% 줄여 잡는다.
     */
    private fun wraps(para: CharSequence, size: Float, width: Float): Int {
        if (width <= 0f) return 1
        val w = para.sumOf { c -> if (c == WJ) 0.0 else if (c.code >= 0x2E80) 1.0 else 0.56 } * size
        return ceil(w / (width * 0.9f)).toInt().coerceAtLeast(1)
    }

    /** 판 글의 높이(dp): 단락마다 줄 수를 어림하고, 항목 사이 틈 줄은 반 줄쯤으로 센다. */
    fun height(text: CharSequence, size: Float, width: Float): Float =
        text.split('\n').sumOf { para -> (if (para.isBlank()) GAP.toDouble() else wraps(para, size, width).toDouble()) } .toFloat() * size * LINE

    /**
     * 판 글이 height(dp) 안에 들어가려면 글 칸(TextView)의 줄 수를 몇으로 묶어야 하는지. 틈 줄도 한 줄로 세어진다.
     * 틈 줄에서 끝나지 않게 한다(끝을 줄이는 "…"이 빈 줄에 혼자 찍히므로, 그 앞 항목의 끝에 붙게).
     * 다 들어가면 Int.MAX_VALUE(묶지 않음), 한 줄도 안 들어가도 1.
     */
    fun maxLines(text: CharSequence, size: Float, width: Float, height: Float): Int {
        var used = 0f
        var n = 0
        var lastGap = false
        for (para in text.split('\n')) {
            val gap = para.isBlank()
            val steps = if (gap) listOf(GAP) else List(wraps(para, size, width)) { 1f }
            for (f in steps) {
                used += f * size * LINE
                if (used > height) return (if (lastGap) n - 1 else n).coerceAtLeast(1)
                n++
                lastGap = gap
            }
        }
        return Int.MAX_VALUE
    }

    /** 글 칸의 줄 간격 (widget_card.xml 의 lineSpacingMultiplier 와 같게). */
    const val SPACING = 1.12f

    /**
     * 위젯 글을 앱 안에서 실제로 놓아 본다. 위젯은 홈 화면 앱이 기기 글꼴로 그리므로, 같은 글꼴(기기 기본)·크기·너비·줄 간격으로 놓으면
     * 홈 화면과 같은 자리에서 줄이 바뀐다. 글꼴을 잴 수 없는 곳(시험의 가짜 그림)에서는 글자 수로 어림한다. 길이는 모두 dp.
     */
    class Ruler(private val density: Float) {
        // TextPaint 에도 density 라는 이름의 값이 있어서, apply 안에서 헷갈리지 않게 밖에서 셈한다
        private fun paint(size: Float, bold: Boolean = false): TextPaint {
            val px = size * density
            return TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = px
                typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            }
        }

        private fun layout(text: CharSequence, size: Float, width: Float, label: Boolean = false): StaticLayout? {
            val p = paint(size, bold = label)
            if (p.fontSpacing <= 0f || width <= 0f) return null
            return StaticLayout.Builder.obtain(text, 0, text.length, p, (width * density).toInt().coerceAtLeast(1))
                .setLineSpacing(0f, if (label) 1f else SPACING)
                .setIncludePad(!label)
                .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY)
                .setUseLineSpacingFromFallbacks(true)
                .build()
        }

        /** 글 전체의 높이. */
        fun height(text: CharSequence, size: Float, width: Float): Float =
            layout(text, size, width)?.let { it.height / density } ?: WidgetRows.height(text, size, width)

        /** 한 줄로 놓았을 때의 너비. */
        fun width(text: CharSequence, size: Float, bold: Boolean = false): Float {
            val p = paint(size, bold)
            if (p.fontSpacing <= 0f) return text.sumOf { c -> if (c == WJ) 0.0 else if (c.code >= 0x2E80) 1.0 else 0.56 }.toFloat() * size
            return Layout.getDesiredWidth(text, p) / density
        }

        /** 한 줄의 높이. */
        fun line(size: Float): Float = layout("가", size, 1000f)?.let { it.height / density } ?: (size * LINE)

        /** 판 이름(굵은 한 줄, 글꼴 위아래 여백 없이)의 높이. */
        fun label(size: Float): Float = layout("공지", size, 1000f, label = true)?.let { it.height / density } ?: (size * 1.35f)

        /**
         * 글이 height 안에 들어가려면 글 칸의 줄 수를 몇으로 묶어야 하는지. 다 들어가면 Int.MAX_VALUE, 한 줄도 안 들어가도 1.
         * 틈 줄(빈 줄)에서 끝나지 않게 한다: 끝을 줄이는 "…"이 빈 줄에 혼자 찍히지 않고 앞 항목 끝에 붙게.
         */
        fun maxLines(text: CharSequence, size: Float, width: Float, height: Float): Int {
            val l = layout(text, size, width) ?: return WidgetRows.maxLines(text, size, width, height)
            val limit = height * density
            if (l.height <= limit) return Int.MAX_VALUE
            var k = 0
            while (k < l.lineCount && l.getLineBottom(k) <= limit) k++
            while (k > 1 && text.subSequence(l.getLineStart(k - 1), l.getLineEnd(k - 1)).isBlank()) k--
            return k.coerceAtLeast(1)
        }
    }

}
