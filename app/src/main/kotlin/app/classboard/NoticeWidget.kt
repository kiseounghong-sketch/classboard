package app.classboard

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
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
import android.widget.RemoteViewsService

/**
 * 칠판 홈 화면에 놓는 위젯(알림판 화면과 같은 칠판 빛깔. 글꼴은 기기 글꼴: 위젯에서는 앱에 든 글꼴을 쓸 수 없다): 큰 시각과 날짜(그 아래 시험·방학 D-day), 오늘 시간표 한 줄, 그 아래에 알림판에 나오는 것 전부.
 * 왼쪽에 공지, 오른쪽에 방과후 휴강·생일·급식, 맨 아래에 학사일정·수행평가·가정통신문 (자료는 WidgetRows 가 만든다).
 */
class NoticeWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, mgr: AppWidgetManager, ids: IntArray) {
        for (id in ids) mgr.updateAppWidget(id, build(context, id))
        mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
        mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_side)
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
        /** 목록을 채우는 서비스에 넘기는 줄글 크기(dp). 0 이하이면 설정의 글자 크기(sp)를 쓴다. */
        const val EXTRA_BODY_DP = "bodyDp"
        /** 어느 목록인지: 왼쪽 공지(PART_NOTICES) 또는 오른쪽 칸(PART_SIDE). */
        const val EXTRA_PART = "part"
        const val PART_NOTICES = "notices"
        const val PART_SIDE = "side"

        private fun ids(ctx: Context, mgr: AppWidgetManager): IntArray =
            mgr.getAppWidgetIds(ComponentName(ctx, NoticeWidget::class.java))

        /** 머리줄, 시간표 줄, 목록까지 모두 다시 그린다. */
        fun updateAll(ctx: Context) {
            val mgr = AppWidgetManager.getInstance(ctx)
            val ids = ids(ctx, mgr)
            for (id in ids) mgr.updateAppWidget(id, build(ctx, id))
            if (ids.isNotEmpty()) {
                mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
                mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_side)
            }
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
         * 그래서 위젯을 크게 늘릴수록 시각과 날짜, 줄글도 따라 커진다. 그보다 옛 기기에서는 설정의 글자 크기만 따른다.
         */
        internal fun build(ctx: Context, id: Int): RemoteViews {
            val prefs = Prefs(ctx)
            // 즐겨찾는 앱의 아이콘은 한 번만 그려서 크기별 위젯이 함께 쓴다 (같은 그림은 한 번만 넘어간다)
            val apps = appIcons(ctx, prefs)
            if (Build.VERSION.SDK_INT < 31) return single(ctx, prefs, id, null, apps)
            return RemoteViews(SIZES.associateWith { single(ctx, prefs, id, it, apps) })
        }

        /** 즐겨찾는 앱과 그 아이콘 그림. 읽지 못하면 빈 목록. */
        internal fun appIcons(ctx: Context, prefs: Prefs): List<Pair<FavApps.Shown, Bitmap>> =
            try { FavApps.shown(ctx, prefs).map { it to FavApps.bitmap(it.icon) } } catch (_: Exception) { emptyList() }

        private fun single(ctx: Context, prefs: Prefs, id: Int, size: SizeF?, apps: List<Pair<FavApps.Shown, Bitmap>>): RemoteViews {
            val rv = RemoteViews(ctx.packageName, R.layout.widget)
            val bodyDp = size?.let { WidgetRows.bodyDp(it.width, prefs.textScale) }
            fill(ctx, prefs, rv, size?.let { headerDp(it.width, it.height) }, bodyDp, apps = apps)

            // 크기별로 글자 크기가 다르므로 목록을 채우는 쪽도 크기별·목록별로 따로 둔다 (주소가 다르면 따로 만들어진다)
            for ((list, part) in listOf(R.id.widget_list to PART_NOTICES, R.id.widget_side to PART_SIDE)) {
                val svc = Intent(ctx, NoticeWidgetService::class.java)
                    .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                    .putExtra(EXTRA_BODY_DP, bodyDp ?: -1f)
                    .putExtra(EXTRA_PART, part)
                svc.data = Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME))
                rv.setRemoteAdapter(list, svc)
                // 목록의 줄을 눌러도 알림판을 연다 (줄마다 채워 넣는 인텐트가 있어 여기서는 바꿀 수 있게 둔다)
                rv.setPendingIntentTemplate(
                    list,
                    PendingIntent.getActivity(
                        ctx, 1, Intent(ctx, BoardActivity::class.java),
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                    ),
                )
            }
            rv.setEmptyView(R.id.widget_list, R.id.widget_empty)

            val open = PendingIntent.getActivity(
                ctx, 0, Intent(ctx, BoardActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            for (v in intArrayOf(R.id.widget_header, R.id.widget_tt, R.id.widget_empty, R.id.widget_bottom)) rv.setOnClickPendingIntent(v, open)
            return rv
        }

        /**
         * 목록 둘을 뺀 나머지: 큰 시각과 날짜, 오늘 시간표 한 줄, 맨 아래 수행평가·가정통신문, 상태 글.
         * headerDp 는 머리줄 시각의 글자 크기(dp), bodyDp 는 줄글 크기(dp). null 이면 설정의 글자 크기(sp)에 맞춘다.
         * content 는 시험에서 미리 만든 것을 넘길 때 쓴다.
         */
        internal fun fill(
            ctx: Context, prefs: Prefs, rv: RemoteViews, headerDp: Float? = null, bodyDp: Float? = null,
            content: WidgetRows.Content? = null, apps: List<Pair<FavApps.Shown, Bitmap>>? = null,
        ) {
            val c = content ?: try { WidgetRows.build(ctx, prefs) } catch (_: Exception) { WidgetRows.Content.EMPTY }
            // 글자 크기는 위젯 크기를 알면 dp 로, 모르면 설정의 글자 크기(sp)로 준다
            val unit = if (headerDp != null) TypedValue.COMPLEX_UNIT_DIP else TypedValue.COMPLEX_UNIT_SP
            val time = headerDp ?: (Prefs.ROW_SP[prefs.textScale] * TIME_SCALE)
            val body = (if (headerDp != null) bodyDp else null) ?: WidgetRows.fallbackSp(prefs.textScale)

            // 머리줄: 큰 시각, 그 옆에 날짜, 날짜 아래에 시험·방학 D-day (반 이름은 두지 않는다)
            rv.setCharSequence(R.id.widget_time, "setFormat12Hour", time12(ctx))
            rv.setCharSequence(R.id.widget_time, "setFormat24Hour", "H:mm")
            rv.setCharSequence(R.id.widget_date, "setFormat12Hour", DATE_FORMAT)
            rv.setCharSequence(R.id.widget_date, "setFormat24Hour", DATE_FORMAT)
            rv.setTextViewTextSize(R.id.widget_time, unit, time)
            rv.setTextViewTextSize(R.id.widget_date, unit, time * DATE_RATIO)
            rv.setTextViewText(R.id.widget_dday, c.dday ?: "")
            rv.setTextViewTextSize(R.id.widget_dday, unit, time * DDAY_RATIO)
            rv.setViewVisibility(R.id.widget_dday, if (c.dday == null) View.GONE else View.VISIBLE)
            // 날짜 쪽 글자 밑선을 시각의 밑선에 맞춘다: 큰 글자는 밑선 아래 여백도 커서, 그 차이만큼 밀어 올린다
            val last = time * (if (c.dday == null) DATE_RATIO else DDAY_RATIO)
            val lift = TypedValue.applyDimension(unit, (time - last) * DESCENT, ctx.resources.displayMetrics).toInt()
            rv.setViewPadding(R.id.widget_head_side, 0, 0, 0, lift)

            // 오늘 시간표 (입력 페이지에서 이 칸을 껐으면 숨긴다)
            val line = if (Cloud.isOn(prefs, "tt")) Timetable.todayLine(ctx, prefs) else null
            rv.setTextViewText(R.id.widget_tt, line ?: "")
            rv.setTextViewTextSize(R.id.widget_tt, unit, body * TT_SCALE)
            rv.setViewVisibility(R.id.widget_tt, if (line == null) View.GONE else View.VISIBLE)

            // 오른쪽 칸: 보일 것이 없으면 칸째로 접어 공지가 너비를 다 쓴다
            val side = if (c.side.isEmpty()) View.GONE else View.VISIBLE
            rv.setViewVisibility(R.id.widget_side, side)
            rv.setViewVisibility(R.id.widget_side_line, side)

            // 맨 아래: 학사일정, 수행평가, 가정통신문. 없으면 줄째로 없다
            val bottom = listOf(
                Bottom(R.id.widget_sched, R.id.widget_sched_label, R.id.widget_sched_text, c.sched),
                Bottom(R.id.widget_perf, R.id.widget_perf_label, R.id.widget_perf_text, c.perf),
                Bottom(R.id.widget_letter, R.id.widget_letter_label, R.id.widget_letter_text, c.letter),
            )
            for ((row, label, text, value) in bottom) {
                rv.setViewVisibility(row, if (value == null) View.GONE else View.VISIBLE)
                rv.setTextViewText(text, value ?: "")
                rv.setTextViewTextSize(text, unit, body)
                rv.setTextViewTextSize(label, unit, body * WidgetRows.LABEL)
            }
            rv.setViewVisibility(R.id.widget_bottom, if (bottom.all { it.value == null }) View.GONE else View.VISIBLE)

            // 공지 자리가 비었을 때: 아직 아무것도 연결하지 않은 칠판에는 안내 글을, 그 밖에는 알림판처럼 "공지가 없습니다"
            val nothing = !prefs.configured && Timetable.selection(prefs) == null && Meals.school(prefs) == null
            rv.setTextViewText(R.id.widget_empty, when {
                nothing -> "아직 연결한 것이 없습니다. 위쪽 시각을 눌러 설정해 주세요."
                prefs.configured -> "공지가 없습니다"
                else -> ""
            })
            rv.setTextViewTextSize(R.id.widget_empty, unit, body)
            val status = if (prefs.configured && !prefs.connected) "인터넷 연결을 확인하는 중입니다" else ""
            rv.setTextViewText(R.id.widget_status, status)
            rv.setTextViewTextSize(R.id.widget_status, unit, body * 0.8f)
            rv.setViewVisibility(R.id.widget_status, if (status.isEmpty()) View.GONE else View.VISIBLE)

            // 맨 아래 가운데: 즐겨찾는 앱. 누르면 그 앱이 열린다. 고른 것이 없으면 줄째로 없다
            val shown = (apps ?: appIcons(ctx, prefs)).take(APP_SLOTS.size)
            rv.setViewVisibility(R.id.widget_apps, if (shown.isEmpty()) View.GONE else View.VISIBLE)
            for (i in APP_SLOTS.indices) {
                val app = shown.getOrNull(i)
                val tap = app?.let { FavApps.pendingLaunch(ctx, prefs, it.first.pkg, APP_REQUEST + i) }
                rv.setViewVisibility(APP_SLOTS[i], if (app == null || tap == null) View.GONE else View.VISIBLE)
                if (app == null || tap == null) continue
                rv.setImageViewBitmap(APP_ICONS[i], app.second)
                rv.setTextViewText(APP_LABELS[i], app.first.label)
                rv.setTextViewTextSize(APP_LABELS[i], unit, body * 0.8f)
                rv.setContentDescription(APP_SLOTS[i], "${app.first.label} 열기")
                rv.setOnClickPendingIntent(APP_SLOTS[i], tap)
                if (Build.VERSION.SDK_INT >= 31) {
                    rv.setViewLayoutWidth(APP_ICONS[i], body * APP_ICON, unit)
                    rv.setViewLayoutHeight(APP_ICONS[i], body * APP_ICON, unit)
                }
            }
        }

        private val APP_SLOTS = intArrayOf(R.id.widget_app1, R.id.widget_app2, R.id.widget_app3, R.id.widget_app4, R.id.widget_app5, R.id.widget_app6)
        private val APP_ICONS = intArrayOf(R.id.widget_app1_icon, R.id.widget_app2_icon, R.id.widget_app3_icon, R.id.widget_app4_icon, R.id.widget_app5_icon, R.id.widget_app6_icon)
        private val APP_LABELS = intArrayOf(R.id.widget_app1_label, R.id.widget_app2_label, R.id.widget_app3_label, R.id.widget_app4_label, R.id.widget_app5_label, R.id.widget_app6_label)
        /** 즐겨찾는 앱 아이콘은 줄글 글자의 몇 배인지. */
        private const val APP_ICON = 1.9f
        /** 앱 아이콘을 누를 때 쓰는 PendingIntent 번호의 시작 (알림판 여는 것은 0과 1). */
        private const val APP_REQUEST = 100

        private data class Bottom(val row: Int, val label: Int, val text: Int, val value: CharSequence?)

        /** 시간표 한 줄의 글자는 줄글의 몇 배인지. */
        const val TT_SCALE = 1.15f
        /** 머리줄 D-day 글자는 시각 글자의 몇 배인지. */
        const val DDAY_RATIO = 0.2f
        /** 글자 밑선 아래 여백이 글자 크기의 몇 배쯤인지 (머리줄에서 크기가 다른 글자의 밑선을 맞추는 데 쓴다). */
        private const val DESCENT = 0.2f

        /**
         * 위젯 크기(dp)에 맞춘 머리줄 시각의 글자 크기(dp).
         * "오후 12:45"와 날짜가 한 줄에 다 들어가는 크기와, 위젯 높이의 5분의 1 남짓 가운데 작은 쪽.
         * (그 아래로 시간표, 공지, 급식, 학사일정까지 한 화면에 들어가야 해서 높이의 5분의 1쯤으로 잡는다.)
         */
        internal fun headerDp(w: Float, h: Float): Float = minOf((w - 28f) / HEADER_EMS, h * HEADER_HEIGHT).coerceIn(22f, 320f)

        /** 머리줄 시각의 글자 크기가 위젯 높이의 몇 배까지인지. */
        const val HEADER_HEIGHT = 0.22f

        /** 홈 화면에 미리 만들어 주는 크기들 (가로를 15%씩 키운 16벌, 세로는 가로의 절반). 홈 화면은 이 가운데 위젯 안에 들어가는 가장 큰 것을 쓴다. */
        internal val SIZES: List<SizeF> = generateSequence(220f) { it * 1.155f }.take(16).map { SizeF(it, it / 2f) }.toList()

        private const val DATE_FORMAT = "M월 d일 EEEE"
        /** 머리줄 한 줄(시각 + 날짜)의 너비가 시각 글자 크기의 몇 배쯤인지. */
        private const val HEADER_EMS = 7.6f
        /** 날짜 글자는 시각 글자의 몇 배인지. */
        const val DATE_RATIO = 0.42f

        /** 위젯 크기를 알 수 없는 옛 기기에서: 머리줄 시각이 공지 한 줄 크기의 몇 배인지. */
        const val TIME_SCALE = 3f
    }
}

class NoticeWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Factory(
        applicationContext,
        intent.getFloatExtra(NoticeWidget.EXTRA_BODY_DP, -1f),
        intent.getStringExtra(NoticeWidget.EXTRA_PART) ?: NoticeWidget.PART_NOTICES,
    )

    private class Factory(private val ctx: Context, private val bodyDp: Float, private val part: String) : RemoteViewsFactory {
        private var rows: List<WidgetRow> = emptyList()
        private var scale = 1

        override fun onCreate() {}
        override fun onDestroy() {}

        override fun onDataSetChanged() {
            val prefs = Prefs(ctx)
            scale = prefs.textScale
            rows = try {
                WidgetRows.build(ctx, prefs).let { if (part == NoticeWidget.PART_SIDE) it.side else it.notices }
            } catch (_: Exception) {
                emptyList()
            }
        }

        override fun getCount(): Int = rows.size
        override fun getViewAt(position: Int): RemoteViews? = rows.getOrNull(position)?.let { WidgetRows.remote(ctx, it, bodyDp, scale) }
        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount(): Int = 1
        override fun getItemId(position: Int): Long = position.toLong()
        override fun hasStableIds(): Boolean = false
    }
}
