package app.classboard

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews

/**
 * 칠판 홈 화면에 놓는 위젯(알림판 화면과 같은 칠판 빛깔. 글꼴은 기기 글꼴: 위젯에서는 앱에 든 글꼴을 쓸 수 없다).
 * 맨 위에 큰 시각과 날짜, 맨 아래에 즐겨찾는 앱. 그 사이에 칠판 앱 설정에서 고른 칸(WidgetParts)을 고른 차례대로 놓는다:
 * 시간표·D-day 는 한 줄 띠, 공지·급식·수행평가·가정통신문은 둘씩 나란히 놓는 판. 보일 것이 없는 칸은 빠진다.
 * 목록(ListView)을 쓰지 않는다: 밀어서 보는 것 없이 한눈에 보이게, 판마다 들어가는 줄 수만큼만 쓰고 넘치면 끝을 줄인다.
 */
class NoticeWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, mgr: AppWidgetManager, ids: IntArray) {
        for (id in ids) mgr.updateAppWidget(id, build(context, id))
        BoardService.start(context)
    }

    override fun onEnabled(context: Context) {
        BoardService.start(context)
    }

    /** 위젯 크기를 바꾸면 글자도 그 크기에 맞춰 다시 정한다. */
    override fun onAppWidgetOptionsChanged(context: Context, mgr: AppWidgetManager, id: Int, newOptions: Bundle?) {
        mgr.updateAppWidget(id, build(context, id))
    }

    companion object {
        private fun ids(ctx: Context, mgr: AppWidgetManager): IntArray =
            mgr.getAppWidgetIds(ComponentName(ctx, NoticeWidget::class.java))

        /** 위젯을 모두 다시 그린다. */
        fun updateAll(ctx: Context) {
            val mgr = AppWidgetManager.getInstance(ctx)
            for (id in ids(ctx, mgr)) mgr.updateAppWidget(id, build(ctx, id))
        }

        fun refreshAll(ctx: Context) = updateAll(ctx)

        /** 12시간제 시각의 모양: "오후"는 작고 흐리게, 숫자는 크게 ("오후 3:15"). */
        private fun time12(ctx: Context): CharSequence = SpannableString("a h:mm").apply {
            // "a" 와 그 뒤 빈칸까지 묶어야 글자가 "오후"로 바뀐 뒤에도 모양이 남는다
            setSpan(RelativeSizeSpan(0.45f), 0, 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(ForegroundColorSpan(ctx.getColor(R.color.chalk_soft)), 0, 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }

        /**
         * 위젯 하나를 그린다. 안드로이드 12부터는 크기별로 여러 벌을 만들어 주면 홈 화면이 지금 크기에 맞는 것을 고른다.
         * 그래서 위젯을 크게 늘릴수록 시각과 날짜, 글자도 따라 커지고, 판마다 들어가는 줄 수도 그 크기에 맞춘다.
         * 그보다 옛 기기에서는 설정의 글자 크기만 따른다.
         */
        internal fun build(ctx: Context, id: Int): RemoteViews {
            val prefs = Prefs(ctx)
            // 칸별 글과 즐겨찾는 앱의 아이콘은 한 번만 만들어서 크기별 위젯이 함께 쓴다
            val content = try { WidgetRows.build(ctx, prefs) } catch (_: Exception) { WidgetRows.Content.EMPTY }
            val apps = appIcons(ctx, prefs)
            if (Build.VERSION.SDK_INT < 31) return single(ctx, prefs, null, content, apps)
            // 홈 화면이 알려 준 지금 크기(가로·세로 놓임마다 하나)에 꼭 맞춰 그린다. 모르면 미리 정한 크기 묶음 가운데에서 홈 화면이 고른다
            val now = try {
                @Suppress("DEPRECATION")
                AppWidgetManager.getInstance(ctx).getAppWidgetOptions(id)?.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
            } catch (_: Exception) { null }
            val sizes = now.orEmpty().filter { it.width > 0f && it.height > 0f }.distinct().take(SIZES.size).ifEmpty { SIZES }
            return RemoteViews(sizes.associateWith { single(ctx, prefs, it, content, apps) })
        }

        /** 즐겨찾는 앱과 그 아이콘 그림. 읽지 못하면 빈 목록. */
        internal fun appIcons(ctx: Context, prefs: Prefs): List<Pair<FavApps.Shown, Bitmap>> =
            try { FavApps.shown(ctx, prefs).map { it to FavApps.bitmap(it.icon) } } catch (_: Exception) { emptyList() }

        private fun single(ctx: Context, prefs: Prefs, size: SizeF?, content: WidgetRows.Content, apps: List<Pair<FavApps.Shown, Bitmap>>): RemoteViews {
            val rv = RemoteViews(ctx.packageName, R.layout.widget)
            fill(ctx, prefs, rv, size, content, apps)
            // 어디를 눌러도 알림판이 열린다 (앱 아이콘은 그 앱을 연다)
            val open = PendingIntent.getActivity(
                ctx, 0, Intent(ctx, BoardActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            for (v in intArrayOf(R.id.widget_root, R.id.widget_header)) rv.setOnClickPendingIntent(v, open)
            return rv
        }

        /**
         * 위젯 안을 채운다. size 는 위젯 크기(dp). null 이면(크기를 모르는 옛 기기, 시험) 설정의 글자 크기(sp)에 맞추고 줄 수는 어림하지 않는다.
         * content 는 시험에서 미리 만든 것을 넘길 때 쓴다.
         */
        internal fun fill(
            ctx: Context, prefs: Prefs, rv: RemoteViews, size: SizeF? = null,
            content: WidgetRows.Content? = null, apps: List<Pair<FavApps.Shown, Bitmap>>? = null,
        ) {
            val c = content ?: try { WidgetRows.build(ctx, prefs) } catch (_: Exception) { WidgetRows.Content.EMPTY }
            // 글자 크기는 위젯 크기를 알면 dp 로, 모르면 설정의 글자 크기(sp)로 준다
            val unit = if (size != null) TypedValue.COMPLEX_UNIT_DIP else TypedValue.COMPLEX_UNIT_SP
            val time = size?.let { headerDp(it.width, it.height) } ?: (Prefs.ROW_SP[prefs.textScale] * TIME_SCALE)
            val body = size?.let { WidgetRows.bodyDp(it.width, prefs.textScale) } ?: WidgetRows.fallbackSp(prefs.textScale)
            val px = { v: Float -> TypedValue.applyDimension(unit, v, ctx.resources.displayMetrics).toInt() }

            // 머리줄: 큰 시각, 그 옆에 날짜 (반 이름은 두지 않는다)
            rv.setCharSequence(R.id.widget_time, "setFormat12Hour", time12(ctx))
            rv.setCharSequence(R.id.widget_time, "setFormat24Hour", "H:mm")
            rv.setCharSequence(R.id.widget_date, "setFormat12Hour", DATE_FORMAT)
            rv.setCharSequence(R.id.widget_date, "setFormat24Hour", DATE_FORMAT)
            rv.setTextViewTextSize(R.id.widget_time, unit, time)
            rv.setTextViewTextSize(R.id.widget_date, unit, time * DATE_RATIO)
            // 날짜의 밑선을 시각의 밑선에 맞춘다: 큰 글자는 밑선 아래 여백도 커서, 그 차이만큼 밀어 올린다
            rv.setViewPadding(R.id.widget_head_side, 0, 0, 0, px((time - time * DATE_RATIO) * DESCENT))

            // 글은 앱 안에서 실제로 놓아 재고(기기 글꼴), 잴 수 없으면 글자 수로 어림한다
            val ruler = WidgetRows.Ruler(ctx.resources.displayMetrics.density)

            // 날짜 옆 빈자리에 D-day: 칸을 따로 만들지 않고, 들어가는 만큼만 가까운 것부터 놓는다
            // (위젯 크기를 모르면 다 놓고 넘치면 끝을 줄인다). 가장 넓은 시각·날짜("오후 12:59", "12월 31일 수요일")로 자리를 잰다
            val ddaySize = time * DATE_RATIO * DDAY_RATIO
            val ddays = if (WidgetPart.DDAY in WidgetParts.shown(prefs)) c.ddays else emptyList()
            val fitted = if (size == null) ddays else {
                val room = size.width - 24f - 12f - ruler.width(timeSample(), time, bold = true) - 18f - ruler.width(DATE_SAMPLE, time * DATE_RATIO) - 24f
                var n = 0
                while (n < ddays.size && ruler.width(WidgetRows.joinDdays(ddays.take(n + 1)), ddaySize) <= room) n++
                ddays.take(n)
            }
            rv.setTextViewText(R.id.widget_dday, WidgetRows.joinDdays(fitted))
            rv.setTextViewTextSize(R.id.widget_dday, unit, ddaySize)
            rv.setViewVisibility(R.id.widget_dday, if (fitted.isEmpty()) View.GONE else View.VISIBLE)

            val status = if (prefs.configured && !prefs.connected) "인터넷 연결을 확인하는 중입니다" else ""
            rv.setTextViewText(R.id.widget_status, status)
            rv.setTextViewTextSize(R.id.widget_status, unit, body * 0.8f)
            rv.setViewVisibility(R.id.widget_status, if (status.isEmpty()) View.GONE else View.VISIBLE)

            // 맨 아래 가운데: 즐겨찾는 앱. 누르면 그 앱이 열린다. 고른 것이 없으면 줄째로 없다.
            // 이름까지 한 줄에 다 들어가면 아이콘 옆에 이름을 두고, 넘치면 아이콘만 둔다
            val shownApps = (apps ?: appIcons(ctx, prefs)).take(APP_SLOTS.size)
            rv.setViewVisibility(R.id.widget_apps, if (shownApps.isEmpty()) View.GONE else View.VISIBLE)
            val named = appLabelsFit(shownApps.map { it.first.label }, size?.width, body, ruler)
            val dp = { v: Float -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.resources.displayMetrics).toInt() }
            for (i in APP_SLOTS.indices) {
                val app = shownApps.getOrNull(i)
                val tap = app?.let { FavApps.pendingLaunch(ctx, prefs, it.first.pkg, APP_REQUEST + i) }
                rv.setViewVisibility(APP_SLOTS[i], if (app == null || tap == null) View.GONE else View.VISIBLE)
                if (app == null || tap == null) continue
                rv.setImageViewBitmap(APP_ICONS[i], app.second)
                rv.setTextViewText(APP_LABELS[i], app.first.label)
                rv.setTextViewTextSize(APP_LABELS[i], unit, body * 0.8f)
                rv.setViewVisibility(APP_LABELS[i], if (named) View.VISIBLE else View.GONE)
                rv.setViewPadding(APP_SLOTS[i], dp(4f), dp(2f), dp(if (named) APP_END_NAMED else 4f), dp(2f))
                rv.setContentDescription(APP_SLOTS[i], "${app.first.label} 열기")
                rv.setOnClickPendingIntent(APP_SLOTS[i], tap)
                if (Build.VERSION.SDK_INT >= 31) {
                    rv.setViewLayoutWidth(APP_ICONS[i], body * APP_ICON, unit)
                    rv.setViewLayoutHeight(APP_ICONS[i], body * APP_ICON, unit)
                }
            }

            // 가운데: 고른 칸 가운데 보일 것이 있는 것만, 고른 차례대로
            val texts = LinkedHashMap<WidgetPart, CharSequence>()
            val soft = ctx.getColor(R.color.chalk_soft)
            val nothing = !prefs.configured && Timetable.selection(prefs) == null && Meals.school(prefs) == null
            for (part in WidgetParts.shown(prefs)) {
                if (part.head) continue // D-day 는 위 머리줄에
                val text = c[part] ?: when {
                    // 반을 연결했는데 공지가 없으면 알림판처럼 "공지가 없습니다"
                    part == WidgetPart.NOTICE && prefs.configured -> SpannableString("공지가 없습니다").apply {
                        setSpan(ForegroundColorSpan(soft), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                    else -> null
                } ?: continue
                texts[part] = text
            }
            // 아직 아무것도 연결하지 않은 칠판에는 안내 글
            if (nothing && texts.isEmpty()) texts[WidgetPart.NOTICE] = "아직 연결한 것이 없습니다. 위쪽 시각을 눌러 설정해 주세요."

            // 줄 수 어림 (위젯 크기를 알 때만): 위젯 높이에서 머리줄, 띠, 글에 맞춘 판 줄, 앱 줄을 빼고 남는 것을 늘어나는 줄이 쓴다.
            // 자리가 모자라면 글에 맞춘 판의 줄 수를 4줄에서 1줄까지 줄여 보고, 그래도 모자라면 차례가 뒤인 칸부터 뺀다(공지는 빼지 않는다)
            val inner = size?.let { it.width - 24f } ?: 0f
            fun cardWidth(row: List<WidgetPart>, part: WidgetPart): Float {
                if (row.size == 1) return inner - 32f
                val wide = WidgetPart.NOTICE in row
                val share = if (!wide) 0.5f else if (part == WidgetPart.NOTICE) 1.25f / 2.25f else 1f / 2.25f
                return (inner - 6f) * share - 32f
            }
            fun lineH(part: WidgetPart) = ruler.line(body * WidgetRows.scale(part))
            fun textH(part: WidgetPart, row: List<WidgetPart>) = ruler.height(texts.getValue(part), body * WidgetRows.scale(part), cardWidth(row, part))
            // 판 이름 + 그 아래 틈(4) + 판 위아래 안쪽 여백(8+8)
            val labelH = ruler.label(body * WidgetRows.LABEL) + 4f + 16f
            var parts = texts.keys.toList()
            var cap = FIT_LINES
            var rows = WidgetParts.rows(parts)
            var fillAt = WidgetParts.fillRow(rows)
            var left = 0f
            fun measure() {
                rows = WidgetParts.rows(parts)
                fillAt = WidgetParts.fillRow(rows)
                left = size!!.height - 24f - (time * 1.25f + 4f)
                if (status.isNotEmpty()) left -= body * 0.8f * 1.45f + 2f
                if (shownApps.isNotEmpty()) left -= body * APP_ICON + 20f
                rows.forEachIndexed { i, row ->
                    left -= 6f
                    when {
                        row.first().strip -> left -= body * WidgetRows.scale(row.first()) * 1.45f + 18f
                        i != fillAt -> left -= labelH + row.maxOf { minOf(textH(it, row), cap * lineH(it)) }
                    }
                }
                if (fillAt >= 0) left -= labelH
            }
            /** 늘어나는 줄(공지)이 적어도 need 줄(글이 그보다 짧으면 글만큼)은 보여야 한다. */
            fun roomy(need: Int): Boolean = if (fillAt < 0) left >= 0f else rows[fillAt].all { left >= minOf(textH(it, rows[fillAt]), need * lineH(it)) }
            if (size != null) {
                // 공지 세 줄을 먼저 지키고(아래 판은 두 줄까지 줄인다), 안 되면 두 줄, 한 줄
                val tries = listOf(3 to (FIT_LINES downTo 2), 2 to (FIT_LINES downTo 1), 1 to (FIT_LINES downTo 1))
                plan@ while (true) {
                    for ((need, caps) in tries) for (c in caps) {
                        cap = c
                        measure()
                        if (roomy(need)) break@plan
                    }
                    val drop = parts.lastOrNull { it != WidgetPart.NOTICE } ?: break
                    if (parts.size <= 1) break
                    parts = parts - drop
                }
            }

            rv.removeAllViews(R.id.widget_body)
            rows.forEachIndexed { i, row ->
                if (row.first().strip) {
                    val part = row.first()
                    val strip = RemoteViews(ctx.packageName, R.layout.widget_strip)
                    strip.setTextViewText(R.id.strip_text, texts.getValue(part))
                    strip.setTextViewTextSize(R.id.strip_text, unit, body * WidgetRows.scale(part))
                    strip.setContentDescription(R.id.strip_text, part.title)
                    rv.addView(R.id.widget_body, strip)
                    return@forEachIndexed
                }
                val fills = i == fillAt
                val line = RemoteViews(ctx.packageName, if (fills) R.layout.widget_cards_fill else R.layout.widget_cards_fit)
                row.forEachIndexed { j, part ->
                    if (j > 0) line.addView(R.id.cards_row, RemoteViews(ctx.packageName, R.layout.widget_gap))
                    val wide = part == WidgetPart.NOTICE && row.size > 1
                    val card = RemoteViews(ctx.packageName, if (wide) R.layout.widget_card_wide else R.layout.widget_card)
                    card.setTextViewText(R.id.card_label, part.title)
                    card.setTextColor(R.id.card_label, ctx.getColor(part.tint))
                    card.setTextViewTextSize(R.id.card_label, unit, body * WidgetRows.LABEL)
                    card.setTextViewText(R.id.card_text, texts.getValue(part))
                    card.setTextViewTextSize(R.id.card_text, unit, body * WidgetRows.scale(part))
                    card.setContentDescription(R.id.card_root, part.title)
                    // 들어가는 줄 수만큼만 쓰고 넘치면 끝을 "…"으로 줄인다 (크기를 모르면 글에 맞춘 판만 줄 수를 묶는다)
                    val text = texts.getValue(part)
                    val max = when {
                        size == null -> if (fills) Int.MAX_VALUE else FIT_LINES
                        fills -> ruler.maxLines(text, body * WidgetRows.scale(part), cardWidth(row, part), left)
                        else -> ruler.maxLines(text, body * WidgetRows.scale(part), cardWidth(row, part), cap * lineH(part) + 1f)
                    }
                    card.setInt(R.id.card_text, "setMaxLines", max)
                    line.addView(R.id.cards_row, card)
                }
                rv.addView(R.id.widget_body, line)
            }
        }

        private val APP_SLOTS = intArrayOf(
            R.id.widget_app1, R.id.widget_app2, R.id.widget_app3, R.id.widget_app4, R.id.widget_app5,
            R.id.widget_app6, R.id.widget_app7, R.id.widget_app8, R.id.widget_app9, R.id.widget_app10,
        )
        private val APP_ICONS = intArrayOf(
            R.id.widget_app1_icon, R.id.widget_app2_icon, R.id.widget_app3_icon, R.id.widget_app4_icon, R.id.widget_app5_icon,
            R.id.widget_app6_icon, R.id.widget_app7_icon, R.id.widget_app8_icon, R.id.widget_app9_icon, R.id.widget_app10_icon,
        )
        private val APP_LABELS = intArrayOf(
            R.id.widget_app1_label, R.id.widget_app2_label, R.id.widget_app3_label, R.id.widget_app4_label, R.id.widget_app5_label,
            R.id.widget_app6_label, R.id.widget_app7_label, R.id.widget_app8_label, R.id.widget_app9_label, R.id.widget_app10_label,
        )
        /** 즐겨찾는 앱 아이콘은 줄글 글자의 몇 배인지. */
        private const val APP_ICON = 1.9f
        /** 이름이 있을 때 앱 하나의 오른쪽 여백(dp). 아이콘만 둘 때는 4dp. */
        private const val APP_END_NAMED = 14f
        /** 위젯 크기를 모를 때 이름을 함께 두는 앱 수의 한도 (예전처럼 6개까지는 이름이 보인다). */
        private const val APP_NAMED_MAX = 6

        /**
         * 즐겨찾는 앱 줄에 이름까지 한 줄로 다 들어가는지. width 는 위젯 너비(dp), 모르면 null.
         * 앱 하나는 왼쪽 여백 4 + 아이콘 + 8 + 이름(180dp까지) + 오른쪽 여백 14, 줄 둘레에 4씩, 위젯 둘레에 12씩.
         */
        internal fun appLabelsFit(labels: List<String>, width: Float?, body: Float, ruler: WidgetRows.Ruler): Boolean {
            if (width == null) return labels.size <= APP_NAMED_MAX
            val icon = if (Build.VERSION.SDK_INT >= 31) body * APP_ICON else 36f
            val need = 24f + 8f + labels.sumOf { (4f + icon + 8f + minOf(ruler.width(it, body * 0.8f), 180f) + APP_END_NAMED).toDouble() }
            return need <= width
        }
        /** 앱 아이콘을 누를 때 쓰는 PendingIntent 번호의 시작 (알림판 여는 것은 0과 1). */
        private const val APP_REQUEST = 100

        /** 글에 맞추는 판(늘어나지 않는 줄의 판)이 쓰는 줄 수의 한도. */
        const val FIT_LINES = 4
        /** 글자 밑선 아래 여백이 글자 크기의 몇 배쯤인지 (머리줄에서 크기가 다른 글자의 밑선을 맞추는 데 쓴다). */
        private const val DESCENT = 0.2f

        /**
         * 위젯 크기(dp)에 맞춘 머리줄 시각의 글자 크기(dp).
         * "오후 12:45"와 날짜가 한 줄에 다 들어가는 크기와, 위젯 높이의 6분의 1쯤 가운데 작은 쪽.
         * (가장 큰 글자이되 공지 글자의 두 배 반을 넘지 않게. 처음에는 높이의 5분의 1 남짓이었는데 칠판에서 보니 지나치게 컸다.)
         */
        internal fun headerDp(w: Float, h: Float): Float = minOf((w - 28f) / HEADER_EMS, h * HEADER_HEIGHT).coerceIn(22f, 320f)

        /** 머리줄 시각의 글자 크기가 위젯 높이의 몇 배까지인지. */
        const val HEADER_HEIGHT = 0.155f

        /** 홈 화면에 미리 만들어 주는 크기들 (가로를 15%씩 키운 16벌, 세로는 가로의 절반). 홈 화면은 이 가운데 위젯 안에 들어가는 가장 큰 것을 쓴다. */
        internal val SIZES: List<SizeF> = generateSequence(220f) { it * 1.155f }.take(16).map { SizeF(it, it / 2f) }.toList()

        private const val DATE_FORMAT = "M월 d일 EEEE"
        /** 자리를 잴 때 쓰는 가장 넓은 날짜. */
        private const val DATE_SAMPLE = "12월 31일 수요일"
        /** 자리를 잴 때 쓰는 가장 넓은 시각 (오전·오후는 작게, time12 와 같은 모양). */
        private fun timeSample(): CharSequence = SpannableString("오후 12:59").apply {
            setSpan(RelativeSizeSpan(0.45f), 0, 3, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        /** 머리줄 D-day 글자는 날짜 글자의 몇 배인지. */
        const val DDAY_RATIO = 0.85f
        /** 머리줄 한 줄(시각 + 날짜)의 너비가 시각 글자 크기의 몇 배쯤인지. */
        private const val HEADER_EMS = 7.6f
        /** 날짜 글자는 시각 글자의 몇 배인지. */
        const val DATE_RATIO = 0.4f

        /** 위젯 크기를 알 수 없는 옛 기기에서: 머리줄 시각이 공지 한 줄 크기의 몇 배인지. */
        const val TIME_SCALE = 2.3f
    }
}
