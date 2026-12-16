package app.classboard

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Looper
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSettings
import org.robolectric.shadows.ShadowWindowManagerImpl
import app.classboard.comcigan.ClassSelection
import app.classboard.comcigan.Lesson
import app.classboard.comcigan.LessonSlot
import app.classboard.comcigan.School
import app.classboard.comcigan.TimetableSnapshot
import app.classboard.comcigan.schoolToday
import app.classboard.comcigan.weekStart
import java.io.File
import java.time.ZoneId

/** 기기 없이 칠판 화면을 실제로 그려서 PNG 로 저장한다 (-PrenderDir=폴더 를 줄 때만). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "ko-rKR-w960dp-h540dp-land-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RenderTest {
    private val dir: String = System.getProperty("renderDir") ?: ""

    private fun save(v: View, w: Int, h: Int, name: String) {
        // 두 번 놓는다: 처음 놓은 크기를 보고 배치를 바꾸는 화면(설정 화면의 판 줄)이 있어서
        repeat(2) {
            v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
                if (h > 0) View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY) else View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
            v.layout(0, 0, v.measuredWidth, v.measuredHeight)
            shadowOf(Looper.getMainLooper()).idle()
        }
        val bmp = Bitmap.createBitmap(v.measuredWidth, v.measuredHeight, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.drawColor(Color.WHITE)
        v.draw(c)
        File(dir).mkdirs()
        File(dir, name).outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun renderBoardScreens() {
        assumeTrue("renderDir 가 없으면 건너뜀", dir.isNotBlank())
        TestNet.block()
        Seed.reset()
        val ctx: Context = RuntimeEnvironment.getApplication()
        val prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        // 그림 속 시각: 이번 주 목요일 10:50 (3교시 수업 중)
        val monday = weekStart(schoolToday())
        val now = monday.plusDays(3).atTime(10, 50).atZone(ZoneId.of("Asia/Seoul")).toInstant().toEpochMilli()
        prefs.clockOffset = now - System.currentTimeMillis()
        // 컴시간에서 받은 것처럼 한 주 시간표를 넣어 둔다 (예시 과목)
        val subjects = listOf("국어", "수학", "영어", "한국사", "체육", "통합과학", "창체")
        val slots = (0..4).flatMap { d ->
            (1..7).map { p ->
                val lesson = Lesson(subjects[(p + d + 3) % 7], "김*")
                LessonSlot(monday.plusDays(d.toLong()).toString(), p, null, lesson, lesson, d == 3 && p == 5)
            }
        }
        Timetable.save(prefs, TimetableSnapshot(ClassSelection(School(1, "예시고등학교", "예시"), 1, 3), monday.toString(), null, now, listOf(5), slots))
        // 예시 화면용 마감일: 오늘부터 3일 뒤
        val dueDate = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date(now + 3 * 86_400_000L))
        prefs.dbUrl = "https://example-default-rtdb.firebaseio.com"
        prefs.classCode = "abcd-efgh"
        prefs.className = "1학년 3반"
        prefs.connected = true
        prefs.noticesJson = """
            {
              "a": {"text": "체육복 챙겨 오기", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}},
              "b": {"text": "김철수 교무실로 와 주세요", "urgent": true, "showAt": ${now - 5_000}, "expireAt": ${now + 3_600_000}, "bannerSec": 60},
              "f": {"text": "수행평가 보고서 제출", "showAt": ${now - 120_000}, "expireAt": ${now + 3_600_000}, "due": "$dueDate"},
              "g": {"text": "종례가 10분 늦어집니다", "showAt": ${now - 180_000}, "expireAt": ${now + 3_600_000}}
            }
        """.trimIndent()
        // 나이스에서 받은 것처럼 오늘 급식과 학사일정을 넣어 둔다 (예시)
        val today = java.time.Instant.ofEpochMilli(now).atZone(ZoneId.of("Asia/Seoul")).toLocalDate()
        Meals.saveSchool(prefs, Meals.School("X10", "1", "예시고등학교", "예시", "고등학교"))
        Meals.save(prefs, Meals.Day(today.toString(), listOf("현미밥", "쇠고기미역국", "닭갈비", "계란말이", "배추김치", "귤"), listOf("흰쌀밥", "김치찌개", "돈가스", "양배추샐러드", "깍두기")))
        Schedule.save(prefs, Schedule.Stored(today, today.plusDays(42), listOf(
            Schedule.Event(today.plusDays(4), "기말고사", false), Schedule.Event(today.plusDays(5), "기말고사", false),
            Schedule.Event(today.plusDays(11), "동아리 발표회", false), Schedule.Event(today.plusDays(20), "겨울방학식", false),
        )))
        val dm = ctx.resources.displayMetrics
        val dp = dm.density

        // 1) 설정 화면 (알림판 화면은 board.html 이라 브라우저 시험에서 그린다)
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        shadowOf(Looper.getMainLooper()).idle()
        val content = act.findViewById<ViewGroup>(android.R.id.content)
        save(content.getChildAt(0), dm.widthPixels, dm.heightPixels, "board-settings.png") // 화면 크기 그대로 (판은 아래쪽에 붙는다)

        // 입력 페이지에서 넣은 것처럼 (예시)
        val md = { d: java.time.LocalDate -> "%02d-%02d".format(d.monthValue, d.dayOfMonth) }
        Perfs.add(prefs, "국어", "독서 보고서", today.plusDays(2), today)
        prefs.classJson = org.json.JSONObject()
            .put("letters", org.json.JSONObject().put("l1", org.json.JSONObject().put("text", "체험학습 동의서").put("date", today.plusDays(1).toString())))
            .put("birthdays", org.json.JSONObject()
                .put("b1", org.json.JSONObject().put("name", "김민지").put("md", md(today)))
                .put("b2", org.json.JSONObject().put("name", "이서준").put("md", md(today.plusDays(3)))))
            .put("perfs", org.json.JSONObject().put("p1", org.json.JSONObject().put("subject", "수학").put("text", "단원 평가").put("date", today.plusDays(6).toString())))
            .toString()
        prefs.schoolJson = org.json.JSONObject()
            .put("afterOff", org.json.JSONObject().put("x", org.json.JSONObject().put("date", today.toString()).put("name", "영어 회화")))
            .toString()

        // 3) 홈 화면 위젯: 위젯 크기에 따라 글자와 줄 수가 달라진다. 작게 놓았을 때, 칠판의 절반쯤일 때, 칠판을 거의 채웠을 때
        val items = Notices.active(Notices.parse(prefs.noticesJson), now)
        val wc = WidgetRows.build(ctx, prefs, now)
        for ((w, h, name) in listOf(Triple(620, 360, "board-widget.png"), Triple(960, 540, "board-widget-large.png"), Triple(1800, 1000, "board-widget-full.png"))) {
            val widget = android.widget.RemoteViews(ctx.packageName, R.layout.widget)
                .also { NoticeWidget.fill(ctx, prefs, it, android.util.SizeF(w.toFloat(), h.toFloat()), wc) }.apply(act, FrameLayout(act))
            save(widget, (w * dp).toInt(), (h * dp).toInt(), name)
        }

        // 3-1) 즐겨찾는 앱 10개를 놓은 위젯: 이름까지 한 줄에 다 들어가지 않으면 아이콘만
        val appNames = listOf("인터넷", "발표 자료", "동영상", "문서", "그림판", "계산기", "타이머", "사전", "지도", "음악")
        val appColors = listOf("#55bb88", "#ddbb55", "#ee8888", "#88aadd", "#bb99ee", "#99cc99", "#ccaa77", "#77bbcc", "#dd99aa", "#aaaa88")
        val pm = shadowOf(ctx.packageManager)
        val apps = appNames.mapIndexed { i, n ->
            val comp = android.content.ComponentName("com.example.a$i", "com.example.a$i.Main")
            pm.addActivityIfNotPresent(comp).nonLocalizedLabel = n
            pm.addIntentFilterForActivity(comp, android.content.IntentFilter(android.content.Intent.ACTION_MAIN).apply { addCategory(android.content.Intent.CATEGORY_LAUNCHER) })
            val bmp = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.parseColor(appColors[i])) }
            FavApps.Shown("com.example.a$i", n, android.graphics.drawable.BitmapDrawable(ctx.resources, bmp)) to bmp
        }
        prefs.apps = apps.joinToString(",") { it.first.pkg }
        for ((w, h, name) in listOf(Triple(960, 540, "board-widget-apps10.png"), Triple(1800, 1000, "board-widget-apps10-full.png"))) {
            val widget = android.widget.RemoteViews(ctx.packageName, R.layout.widget)
                .also { NoticeWidget.fill(ctx, prefs, it, android.util.SizeF(w.toFloat(), h.toFloat()), wc, apps) }.apply(act, FrameLayout(act))
            save(widget, (w * dp).toInt(), (h * dp).toInt(), name)
        }
        for ((w, h, name) in listOf(Triple(1800, 1000, "board-widget-apps4-full.png"))) {
            prefs.apps = apps.take(4).joinToString(",") { it.first.pkg }
            val widget = android.widget.RemoteViews(ctx.packageName, R.layout.widget)
                .also { NoticeWidget.fill(ctx, prefs, it, android.util.SizeF(w.toFloat(), h.toFloat()), wc, apps.take(4)) }.apply(act, FrameLayout(act))
            save(widget, (w * dp).toInt(), (h * dp).toInt(), name)
        }
        prefs.apps = ""

        // 4) 긴급 띠
        ShadowSettings.setCanDrawOverlays(true)
        BannerOverlay(ctx).show(items.first { it.urgent }, prefs.textScale, false)
        shadowOf(Looper.getMainLooper()).idle()
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        // 창 목록의 마지막이 방금 띄운 띠다 (앞쪽은 앱 화면의 창)
        save(Shadow.extract<ShadowWindowManagerImpl>(wm).views.last(), dm.widthPixels, 0, "board-banner.png")

        // 5) 컴시간 시간표 연결 화면
        val tt = Robolectric.buildActivity(TimetableActivity::class.java).setup().get()
        shadowOf(Looper.getMainLooper()).idle()
        save(tt.findViewById<ViewGroup>(android.R.id.content).getChildAt(0), dm.widthPixels, dm.heightPixels, "board-timetable.png")
    }

    /** 칠판처럼 넓은 화면의 설정 화면: 판이 세 줄로 놓인다. */
    @Config(qualifiers = "ko-rKR-w1920dp-h1080dp-land-mdpi")
    @Test fun renderSettingsWide() {
        assumeTrue("renderDir 가 없으면 건너뜀", dir.isNotBlank())
        TestNet.block()
        Seed.reset()
        val ctx: Context = RuntimeEnvironment.getApplication()
        Prefs(ctx).sp.edit().clear().commit()
        val act = Robolectric.buildActivity(MainActivity::class.java).setup().get()
        shadowOf(Looper.getMainLooper()).idle()
        val dm = ctx.resources.displayMetrics
        save(act.findViewById<ViewGroup>(android.R.id.content).getChildAt(0), dm.widthPixels, dm.heightPixels, "board-settings-wide.png")
    }
}
