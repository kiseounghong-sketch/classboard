package app.classboard

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.webkit.WebView
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.RadioGroup
import android.widget.TextView
import android.widget.Toast
import app.classboard.comcigan.SchoolZone
import java.time.Instant
import java.time.LocalDate

/** 설정 화면: 시간표·급식 연결, 공지 받을 반, 긴급 띠. 알림판 화면(BoardActivity)의 "설정"에서 연다. */
class MainActivity : Activity(), SharedPreferences.OnSharedPreferenceChangeListener {
    private lateinit var prefs: Prefs
    private val scaleIds = intArrayOf(R.id.scale0, R.id.scale1, R.id.scale2, R.id.scale3)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Bars.dark(window)
        prefs = Prefs(this)
        setContentView(R.layout.activity_main)
        arrangeColumns()

        findViewById<Button>(R.id.btn_board).setOnClickListener { openBoard() }
        findViewById<Button>(R.id.btn_save).setOnClickListener { save() }
        findViewById<Button>(R.id.btn_photos_clear).contentDescription = "칠판에서 고른 사진 지우기"
        findViewById<Button>(R.id.btn_test).setOnClickListener {
            applyDisplayOptions()
            BoardService.start(this, BoardService.ACTION_TEST_BANNER)
        }
        findViewById<Button>(R.id.btn_perm).setOnClickListener { requestOverlay() }
        findViewById<Button>(R.id.btn_timetable).setOnClickListener {
            startActivity(Intent(this, TimetableActivity::class.java))
        }
        findViewById<Button>(R.id.btn_meal).setOnClickListener { askMealSchool() }
        findViewById<Button>(R.id.btn_neis).setOnClickListener { fetchNeisNow() }
        findViewById<Button>(R.id.btn_perfs).setOnClickListener { choosePerfsToRemove() }
        findViewById<Button>(R.id.btn_apps).setOnClickListener { chooseApps() }
        findViewById<Button>(R.id.btn_widget_parts).setOnClickListener { chooseWidgetParts() }
        findViewById<Button>(R.id.btn_photos).setOnClickListener { pickPhotos() }
        findViewById<Button>(R.id.btn_photos_clear).setOnClickListener {
            PhotoStore.clearLocal(prefs)
            Toast.makeText(this, "칠판에서 고른 사진을 지웠습니다", Toast.LENGTH_SHORT).show()
        }
        findViewById<CheckBox>(R.id.in_home).apply {
            isChecked = HomeMode.enabled(this@MainActivity)
            setOnCheckedChangeListener { _, on ->
                HomeMode.setEnabled(this@MainActivity, on)
                if (on && !HomeMode.isDefault(this@MainActivity)) pickHome() // 켜면 바로 기본 홈 앱으로 고르게 한다
                showHomeState()
            }
        }
        findViewById<Button>(R.id.btn_home_pick).setOnClickListener { pickHome() }
        findViewById<CheckBox>(R.id.in_home_return).apply {
            isChecked = prefs.homeReturn
            setOnCheckedChangeListener { _, on ->
                prefs.homeReturn = on
                showHomeState()
                if (on) askHomeReturnPermission() // 켜면 아직 허용하지 않은 것부터 허용하게 한다
            }
        }
        findViewById<Button>(R.id.btn_home_perm).setOnClickListener { askHomeReturnPermission() }
        findViewById<CheckBox>(R.id.in_demo).apply {
            isChecked = prefs.demo
            setOnCheckedChangeListener { _, on -> prefs.demo = on }
        }
        findViewById<CheckBox>(R.id.in_screen_auto).apply {
            visibility = if (PageSync.url(this@MainActivity).isEmpty()) View.GONE else View.VISIBLE
            isChecked = prefs.screenAuto
            setOnCheckedChangeListener { _, on ->
                prefs.screenAuto = on
                showState()
                if (on) PageSync.start(this@MainActivity, prefs, "classboard-page-now") // 켜면 기다리지 않고 바로 확인한다
            }
        }

        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
        }

        findViewById<EditText>(R.id.in_code).setText(prefs.classCode)
        findViewById<EditText>(R.id.in_db).setText(prefs.dbUrl)
        // 글자 크기와 알림음은 고르는 즉시 저장한다 (저장 버튼은 반 코드만)
        findViewById<RadioGroup>(R.id.in_scale).apply {
            check(scaleIds[prefs.textScale])
            setOnCheckedChangeListener { _, _ -> applyDisplayOptions(); NoticeWidget.updateAll(this@MainActivity) }
        }
        findViewById<CheckBox>(R.id.in_sound).apply {
            isChecked = prefs.soundOn
            setOnCheckedChangeListener { _, _ -> applyDisplayOptions() }
        }
        Seed.applyOnce(prefs)
        BoardService.start(this)
    }

    override fun onResume() {
        super.onResume()
        prefs.sp.registerOnSharedPreferenceChangeListener(this)
        showState()
        showHomeState() // 기본 홈 앱 고르기나 권한 허용 화면에서 돌아왔을 때
        // 설정을 열면 새 알림판 화면이 올라왔는지 바로 본다 (방금 확인했으면 건너뛴다). 결과는 화면 아래쪽 글에 나온다
        if (prefs.screenAuto && PageSync.url(this).isNotEmpty() && System.currentTimeMillis() - prefs.screenTriedAt !in 0 until PAGE_RECHECK_MS) {
            PageSync.start(this, prefs, "classboard-page-now")
        }
    }

    override fun onPause() {
        prefs.sp.unregisterOnSharedPreferenceChangeListener(this)
        super.onPause()
    }

    override fun onSharedPreferenceChanged(sp: SharedPreferences?, key: String?) {
        runOnUiThread { showState() }
    }

    /** 판을 세 줄로 놓을 만큼 넓지 않으면(칠판보다 작은 화면) 셋째 줄의 판을 앞의 두 줄 끝으로 옮겨 두 줄로 놓는다. */
    private fun arrangeColumns() {
        // 판이 화면에 다 들어가면 아래쪽에 붙이고, 넘쳐서 굴려야 하면 위에서부터 놓는다 (위가 비어 보이지 않게)
        val scroll = findViewById<View>(R.id.settings)
        val row = findViewById<android.widget.LinearLayout>(R.id.columns)
        row.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            val tallest = (0 until row.childCount).map { row.getChildAt(it) }.filter { it.visibility == View.VISIBLE }.maxOfOrNull { it.height } ?: 0
            val g = if (tallest > scroll.height - scroll.paddingTop - scroll.paddingBottom) android.view.Gravity.TOP else android.view.Gravity.BOTTOM
            if (row.gravity and android.view.Gravity.VERTICAL_GRAVITY_MASK != g) row.post { row.gravity = g }
        }
        if (resources.configuration.screenWidthDp >= WIDE_DP) return
        val c = findViewById<android.widget.LinearLayout>(R.id.col_c)
        val cls = findViewById<View>(R.id.card_class)
        val banner = findViewById<View>(R.id.card_banner)
        c.removeView(cls)
        c.removeView(banner)
        findViewById<android.widget.LinearLayout>(R.id.col_a).addView(cls)
        findViewById<android.widget.LinearLayout>(R.id.col_b).addView(banner)
        c.visibility = View.GONE
    }

    /** 알림판 화면으로 간다. 그 화면에서 왔으면 돌아가고, 아니면 새로 연다. 반 코드를 고쳐 두고 저장을 잊었으면 먼저 저장한다. */
    private fun openBoard() {
        if (classChanged() && !save()) return
        startActivity(Intent(this, BoardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        finish()
    }

    // ---------------------------------------------------------------- 액자 사진

    /** 칠판에 저장된 사진이나 USB 의 사진을 고른다. 고른 사진은 앱 안에 줄여 담아 두고, 인터넷에는 올리지 않는다. */
    internal fun pickPhotos() {
        val open = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        val get = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        for (i in listOf(open, get)) {
            try { startActivityForResult(i, REQ_PHOTOS); return } catch (_: android.content.ActivityNotFoundException) {}
        }
        Toast.makeText(this, "이 칠판에는 사진을 고를 수 있는 앱이 없습니다", Toast.LENGTH_LONG).show()
    }

    @Deprecated("Activity 결과는 이 화면 하나뿐이라 그대로 쓴다")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PHOTOS || resultCode != RESULT_OK || data == null) return
        val uris = ArrayList<Uri>()
        data.clipData?.let { c -> for (i in 0 until c.itemCount) c.getItemAt(i).uri?.let { uris.add(it) } }
        if (uris.isEmpty()) data.data?.let { uris.add(it) }
        if (uris.isEmpty()) return
        Toast.makeText(this, "사진을 담는 중입니다", Toast.LENGTH_SHORT).show()
        Thread({
            val n = PhotoStore.setLocal(prefs, uris)
            runOnUiThread {
                val msg = when {
                    n == 0 -> "사진을 읽지 못했습니다. 다른 사진으로 해 주세요"
                    uris.size > PhotoStore.LOCAL_MAX -> "앞의 ${PhotoStore.LOCAL_MAX}장만 담았습니다"
                    n < uris.size -> "${uris.size}장 가운데 ${n}장을 담았습니다"
                    else -> "사진 ${n}장을 담았습니다"
                }
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
            }
        }, "classboard-photos").start()
    }

    // ---------------------------------------------------------------- 즐겨찾는 앱

    /** 칠판에 깔린 앱 목록에서 알림판 아래쪽에 놓을 앱을 고른다. */
    internal fun chooseApps() {
        val all = FavApps.installed(this)
        if (all.isEmpty()) {
            Toast.makeText(this, "고를 수 있는 앱을 찾지 못했습니다", Toast.LENGTH_LONG).show()
            return
        }
        val before = FavApps.chosen(prefs)
        val checked = BooleanArray(all.size) { all[it].pkg in before }
        val dialog = AlertDialog.Builder(this)
            .setTitle("즐겨찾는 앱 (${FavApps.MAX}개까지)")
            .setMultiChoiceItems(all.map { it.label }.toTypedArray(), checked) { d, which, on ->
                // 고른 수가 넘치면 방금 누른 것을 도로 끈다 (checked 는 창이 먼저 바꿔 둔다)
                if (on && checked.count { it } > FavApps.MAX) {
                    checked[which] = false
                    (d as AlertDialog).listView.setItemChecked(which, false)
                    Toast.makeText(this, "${FavApps.MAX}개까지 고를 수 있습니다", Toast.LENGTH_SHORT).show()
                }
            }
            .setPositiveButton("저장") { _, _ ->
                FavApps.save(prefs, all.filterIndexed { i, _ -> checked[i] }.map { it.pkg })
                NoticeWidget.updateAll(this)
                showState()
            }
            .setNegativeButton("취소", null)
            .create()
        dialog.low()
        dialog.show()
        appsDialog = dialog
    }

    /** 시험에서 열린 창을 찾을 수 있게 남겨 둔다. */
    internal var appsDialog: AlertDialog? = null

    // ---------------------------------------------------------------- 위젯 칸

    /**
     * 위젯에 놓을 칸을 켜고 끄고, ▲▼ 로 차례를 바꾼다. ‘저장’을 눌러야 위젯이 바뀐다.
     * 시간표·D-day 는 한 줄 띠, 나머지는 차례대로 둘씩 나란히 놓인다(WidgetParts.rows).
     */
    internal fun chooseWidgetParts() {
        // 날짜 옆에 놓는 것(D-day)은 차례가 없으므로 맨 아래에 두고 ▲▼ 없이 켜고 끄기만 한다
        val work = WidgetParts.load(prefs).sortedBy { it.part.head }.toMutableList()
        val px = { v: Int -> (v * resources.displayMetrics.density).toInt() }
        val list = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding(px(24), px(4), px(24), 0)
        }
        fun draw() {
            list.removeAllViews()
            list.addView(TextView(this).apply {
                text = "시간표는 가로 한 줄로, 나머지는 차례대로 둘씩 나란히 놓입니다. D-day 는 칸을 따로 만들지 않고 날짜 옆 빈자리에 들어가는 만큼 놓입니다. 그날 보일 것이 없는 칸은 저절로 빠집니다."
                setPadding(0, 0, 0, px(8))
            })
            work.forEachIndexed { i, choice ->
                val row = android.widget.LinearLayout(this).apply { gravity = android.view.Gravity.CENTER_VERTICAL }
                row.addView(CheckBox(this).apply {
                    text = if (choice.part.head) "${choice.part.title} (날짜 옆)" else choice.part.title
                    textSize = 20f
                    isChecked = choice.on
                    setOnCheckedChangeListener { _, on -> work[i] = work[i].copy(on = on) }
                }, android.widget.LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                if (!choice.part.head) for ((arrow, step) in listOf("▲" to -1, "▼" to 1)) {
                    row.addView(Button(this).apply {
                        text = arrow
                        isEnabled = i + step in work.indices && !work[i + step].part.head
                        contentDescription = "${choice.part.title} ${if (step < 0) "위로" else "아래로"}"
                        setOnClickListener {
                            val moved = work[i]
                            work[i] = work[i + step]
                            work[i + step] = moved
                            draw()
                        }
                    }, android.widget.LinearLayout.LayoutParams(px(72), android.view.ViewGroup.LayoutParams.WRAP_CONTENT))
                }
                list.addView(row)
            }
        }
        draw()
        val dialog = AlertDialog.Builder(this)
            .setTitle("위젯에 보일 칸")
            .setView(android.widget.ScrollView(this).apply { addView(list) })
            .setPositiveButton("저장") { _, _ ->
                WidgetParts.save(prefs, work)
                NoticeWidget.updateAll(this)
                showState()
            }
            .setNeutralButton("처음대로") { _, _ ->
                prefs.widgetParts = ""
                NoticeWidget.updateAll(this)
                showState()
            }
            .setNegativeButton("취소", null)
            .create()
        dialog.low()
        dialog.show()
        partsDialog = dialog
    }

    /** 시험에서 열린 창을 찾을 수 있게 남겨 둔다. */
    internal var partsDialog: AlertDialog? = null

    // ---------------------------------------------------------------- 지금 상태 보여 주기

    private fun showState() {
        val sel = Timetable.selection(prefs)
        findViewById<TextView>(R.id.tt_setting).text = when {
            sel == null -> "컴시간알리미를 연결하면 오늘 시간표와 바뀐 수업이 알림판에 나오고, 수업 중에는 알림판이 저절로 가려집니다."
            prefs.timetableError.isNotBlank() -> "${sel.school.name} ${sel.label} 시간표가 연결되어 있습니다. 마지막으로 받을 때 문제가 있었습니다: ${prefs.timetableError}"
            else -> "${sel.school.name} ${sel.label} 시간표가 연결되어 있습니다."
        }

        val school = Meals.school(prefs)
        findViewById<TextView>(R.id.meal_setting).text = when {
            school == null && sel != null && prefs.mealSchoolError.isNotBlank() ->
                "컴시간에서 고른 학교를 나이스에서 찾지 못했습니다(${prefs.mealSchoolError}). 10분 뒤에 다시 찾아봅니다. 아래에서 직접 찾아도 됩니다."
            school == null && sel != null -> "컴시간에서 고른 학교 이름으로 나이스에서 학교를 찾는 중입니다. 몇 분 뒤에도 연결되지 않으면 아래에서 직접 찾아 주세요."
            school == null -> "아직 학교를 정하지 않았습니다. 아래 ‘학교 찾기’로 학교를 고르면 오늘 급식과 학사일정이 알림판에 나옵니다 (나이스 교육정보 개방 포털)."
            else -> listOf(
                "${school.name}(${school.region})의 급식과 학사일정을 나이스에서 받아 옵니다.",
                mealState(),
                scheduleState(),
                weatherState(),
            ).joinToString("\n")
        }

        val perfs = Perfs.upcoming(prefs, LocalDate.now(SchoolZone)).size
        findViewById<TextView>(R.id.perf_setting).text =
            if (perfs == 0) "칠판에서 등록한 수행평가가 없습니다. 알림판의 ‘수행평가 등록’으로 넣습니다."
            else "칠판에서 등록한 수행평가가 ${perfs}개 있습니다. 잘못 넣은 것은 여기에서 지웁니다."
        findViewById<View>(R.id.btn_perfs).visibility = if (perfs == 0) View.GONE else View.VISIBLE

        val apps = FavApps.shown(this, prefs).map { it.label }
        findViewById<TextView>(R.id.apps_setting).text =
            if (apps.isEmpty()) "즐겨찾는 앱을 고르면 알림판과 위젯 맨 아래에 놓입니다 (${FavApps.MAX}개까지)."
            else "즐겨찾는 앱: ${apps.joinToString(", ")}"
        findViewById<TextView>(R.id.widget_setting).text = "위젯에 보일 칸: ${WidgetParts.summary(WidgetParts.load(prefs))}"

        val cloud = PhotoStore.cloudCount(prefs)
        val local = PhotoStore.localCount(prefs)
        findViewById<TextView>(R.id.photo_setting).text = listOf(
            if (cloud > 0) "입력 페이지에서 올린 사진 ${cloud}장" else "입력 페이지에서 올린 사진 없음",
            if (local > 0) "칠판에서 고른 사진 ${local}장 (${PhotoStore.LOCAL_MAX}장까지, 인터넷에 올라가지 않습니다)"
            else "칠판에서 고른 사진 없음 (${PhotoStore.LOCAL_MAX}장까지, 인터넷에 올라가지 않습니다)",
        ).joinToString("\n")
        findViewById<View>(R.id.btn_photos_clear).visibility = if (local == 0) View.GONE else View.VISIBLE

        findViewById<TextView>(R.id.status).text = when {
            !prefs.configured -> "아직 반이 연결되지 않았습니다. 입력 페이지를 만든 뒤 아래에 반 코드를 입력해 주세요. 반을 연결하지 않아도 시간표와 급식, 학사일정은 나옵니다."
            !prefs.connected -> "${prefs.className.ifBlank { "반" }} 연결을 확인하는 중입니다."
            else -> "${prefs.className.ifBlank { "반" }}에 연결되어 있습니다."
        }
        updatePermissionRow()

        val engine = try {
            if (Build.VERSION.SDK_INT >= 26) WebView.getCurrentWebViewPackage()?.versionName else null
        } catch (_: Throwable) {
            null
        }
        findViewById<TextView>(R.id.screen_state).text = PageSync.state(this, prefs)
        findViewById<TextView>(R.id.about).text = listOfNotNull(
            "교실 알림판 ${BuildConfigCompat.VERSION} · 안드로이드 ${Build.VERSION.RELEASE} · 화면 엔진 ${engine ?: "알 수 없음"}",
            prefs.pageError.takeIf { it.isNotBlank() }?.let { "알림판 화면 오류: $it" },
        ).joinToString("\n")
    }

    private fun mealState(): String {
        val day = Meals.live(prefs)
        val kept = Meals.today(prefs) // 나이스에서 못 받았을 때 앱에 담아 둔 자료
        val why = prefs.mealsError.takeIf { it.isNotBlank() }
        return when {
            day != null && !day.empty -> "오늘 급식: 받았습니다 (점심 ${day.lunch.size}가지, 저녁 ${day.dinner.size}가지)."
            day != null -> "오늘 급식: 나이스에 올라온 급식이 없습니다."
            kept != null && !kept.empty ->
                "오늘 급식: 앱에 담아 둔 자료를 보여 줍니다(${seedMade()}에 받은 것)." + (why?.let { " 나이스에서는 받지 못했습니다($it)." } ?: "")
            why != null -> "오늘 급식: 받지 못했습니다($why). 30분 뒤에 다시 받아 봅니다."
            else -> "오늘 급식: 받는 중입니다."
        }
    }

    private fun scheduleState(): String {
        val live = Schedule.live(prefs)
        val s = Schedule.stored(prefs)
        val problem = prefs.scheduleError.takeIf { it.isNotBlank() }?.let { " 마지막으로 받을 때 문제가 있었습니다($it)." }.orEmpty()
        val shown = Schedule.upcoming(prefs, LocalDate.now(SchoolZone), Timetable.selection(prefs)?.grade).size
        return when {
            live != null -> "학사일정: ${Schedule.md(live.to)}까지 받았습니다 (알림판에 보일 일정 ${shown}개).$problem"
            s != null -> "학사일정: 앱에 담아 둔 자료를 보여 줍니다(${seedMade()}에 받은 것, 일정 ${shown}개)." +
                (prefs.scheduleError.takeIf { it.isNotBlank() }?.let { " 나이스에서는 받지 못했습니다($it)." } ?: "")
            problem.isNotEmpty() -> "학사일정: 받지 못했습니다.$problem 30분 뒤에 다시 받아 봅니다."
            else -> "학사일정: 받는 중입니다."
        }
    }

    /** 날씨(눈 오는 날 테마)를 어디 기준으로, 언제, 무엇으로 받았는지. */
    private fun weatherState(): String {
        if (!Weather.wanted(prefs)) return "날씨: 이 반은 테마를 저절로 바꾸지 않게 해 두어서 받지 않습니다."
        val place = Weather.place(prefs)
        val why = prefs.weatherError.takeIf { it.isNotBlank() }
        val got = Weather.stored(prefs)
        if (place == null) return "날씨: " + (why ?: "학교가 있는 지역을 찾는 중입니다.")
        if (got == null) return "날씨(${place.name} 기준): " + (why?.let { "받지 못했습니다($it). 10분 뒤에 다시 받아 봅니다." } ?: "받는 중입니다.")
        val at = Instant.ofEpochMilli(got.at).atZone(SchoolZone)
        val what = when {
            got.kind == Weather.SNOW && got.falling -> "지금 눈이 옵니다"
            got.kind == Weather.SNOW -> "눈이 그쳤습니다(두 시간 동안 눈 쌓인 화면)"
            got.kind == Weather.RAIN && got.falling -> "지금 비가 옵니다"
            got.kind == Weather.RAIN -> "비가 그쳤습니다"
            else -> "눈·비 없음"
        }
        return "날씨(${place.name} 기준): $what. ${at.hour}시 ${at.minute}분에 받았습니다(Open-Meteo)." +
            (why?.let { " 그 뒤로는 받지 못했습니다($it)." } ?: "")
    }

    /** 앱에 담아 둔 자료를 받은 날: "12월 14일". */
    private fun seedMade(): String = runCatching { LocalDate.parse(Seed.get(this)?.madeAt.orEmpty()) }.getOrNull()
        ?.let { "${it.monthValue}월 ${it.dayOfMonth}일" } ?: "미리"

    /** 때를 기다리지 않고 지금 나이스에서 급식과 학사일정을 다시 받는다. 결과는 위의 글에 나온다. */
    private fun fetchNeisNow() {
        if (Meals.school(prefs) == null && Timetable.selection(prefs) == null) {
            toast("먼저 ‘학교 찾기’로 학교를 골라 주세요.")
            return
        }
        val button = findViewById<Button>(R.id.btn_neis)
        button.isEnabled = false
        button.text = "받는 중입니다"
        Thread({
            val ran = runCatching { NeisSync.sync(prefs, force = true) }.getOrDefault(true)
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                button.isEnabled = true
                button.text = "지금 다시 받기"
                showState()
                val failed = prefs.mealsError.isNotBlank() || prefs.scheduleError.isNotBlank() || prefs.mealSchoolError.isNotBlank() ||
                    prefs.weatherError.isNotBlank()
                toast(
                    when {
                        !ran -> "이미 받는 중입니다. 잠시 뒤 위의 글을 확인해 주세요."
                        failed -> "받지 못한 것이 있습니다. 위의 글에 까닭이 적혀 있습니다."
                        else -> "다시 받았습니다."
                    }
                )
            }
        }, "classboard-neis-now").start()
    }

    // ---------------------------------------------------------------- 공지 받을 반, 긴급 띠

    private fun applyDisplayOptions() {
        val idx = scaleIds.indexOf(findViewById<RadioGroup>(R.id.in_scale).checkedRadioButtonId)
        if (idx >= 0) prefs.textScale = idx
        prefs.soundOn = findViewById<CheckBox>(R.id.in_sound).isChecked
    }

    /** 반 코드나 데이터베이스 주소 칸을 고쳐 두고 아직 저장하지 않았는지. */
    private fun classChanged(): Boolean {
        val code = findViewById<EditText>(R.id.in_code).text.toString().trim()
        val db = RtdbClient.normalize(findViewById<EditText>(R.id.in_db).text.toString())
        return code != prefs.classCode || (code.isNotEmpty() && db != prefs.dbUrl)
    }

    /** 반 코드와 데이터베이스 주소를 저장한다. 잘못 넣었으면 까닭을 띄우고 false. */
    private fun save(): Boolean {
        val code = findViewById<EditText>(R.id.in_code).text.toString().trim()
        val db = RtdbClient.normalize(findViewById<EditText>(R.id.in_db).text.toString())
        applyDisplayOptions()
        NoticeWidget.updateAll(this)
        // 반 코드를 비워 두면 글자 크기와 알림음만 저장한다 (반을 아직 연결하지 않은 칠판)
        if (code.isEmpty() && !prefs.configured) {
            toast("저장했습니다.")
            return true
        }
        if (code.isEmpty() || db.isEmpty()) {
            toast("반 코드와 데이터베이스 주소를 모두 입력해 주세요.")
            return false
        }
        if (!Regex("^[A-Za-z0-9_-]{4,64}$").matches(code)) {
            toast("반 코드는 영문, 숫자, - 만 쓸 수 있습니다.")
            return false
        }
        if (code != prefs.classCode || db != prefs.dbUrl) {
            prefs.clearClassData()
            prefs.classCode = code
            prefs.dbUrl = db
        }
        BoardService.start(this, BoardService.ACTION_RECONFIG)
        NoticeWidget.updateAll(this)
        toast("저장했습니다.")
        return true
    }

    private fun canDrawOverlays() = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)

    // ---------------------------------------------------------------- 홈 화면

    /** 홈 화면 판의 글과 단추를 지금 상태에 맞춘다. */
    internal fun showHomeState() {
        val on = HomeMode.enabled(this)
        val home = HomeMode.isDefault(this)
        findViewById<TextView>(R.id.home_state).text = when {
            !on -> "켜면 다른 앱을 쓰다 홈 버튼을 누를 때 칠판 홈 화면 대신 알림판이 뜹니다. 칠판 홈 화면은 알림판 아래 ‘원래 홈’ 단추로 갑니다."
            home -> "홈 버튼을 누르면 알림판이 뜹니다. 칠판 홈 화면(위젯, 모든 앱)은 알림판 아래 ‘원래 홈’ 단추로 갑니다."
            else -> "아직 칠판 홈 화면이 기본입니다. 아래 단추를 눌러 ‘교실 알림판’을 기본 홈 앱으로 골라 주세요. 고를 수 없게 막혀 있으면 아래 ‘돌아오기’를 켜 주세요."
        }
        findViewById<View>(R.id.btn_home_pick).visibility = if (on && !home) View.VISIBLE else View.GONE
        val usage = HomeReturn.usageAllowed(this)
        val overlay = canDrawOverlays()
        val missing = listOfNotNull("‘사용 정보 접근’".takeIf { !usage }, "‘다른 앱 위에 표시’".takeIf { !overlay })
        findViewById<TextView>(R.id.home_return_state).text = when {
            !prefs.homeReturn -> "알림판을 기본 홈 앱으로 고를 수 없는 칠판에서 켜 주세요. 다른 앱을 쓰고 칠판 홈 화면으로 나온 뒤 1분이 지나면 알림판이 다시 뜹니다."
            missing.isNotEmpty() -> "${missing.joinToString("과 ")}${if (!overlay) "를" else "을"} 허용해야 알림판으로 돌아올 수 있습니다. 아래 단추를 누르고 목록에서 ‘교실 알림판’을 찾아 켜 주세요."
            else -> "칠판 홈 화면에 1분 넘게 머물면 알림판이 다시 뜹니다."
        }
        findViewById<Button>(R.id.btn_home_perm).apply {
            visibility = if (prefs.homeReturn && missing.isNotEmpty()) View.VISIBLE else View.GONE
            text = "${missing.firstOrNull().orEmpty()} 허용하기"
        }
    }

    /** 알림판을 기본 홈 앱으로 고르게 한다. 안드로이드가 묻고, 못 물으면 기본 홈 앱 설정 화면을 연다. */
    private fun pickHome() {
        try {
            @Suppress("DEPRECATION") startActivityForResult(HomeMode.chooser(this), REQ_HOME)
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
            } catch (e2: Exception) {
                toast("칠판 설정 > 앱 > 기본 앱 > 홈 앱에서 ‘교실 알림판’을 골라 주세요.")
            }
        }
    }

    /** 돌아오기에 필요한 것 가운데 아직 허용하지 않은 것의 설정 화면을 연다 (사용 정보 접근 먼저). */
    private fun askHomeReturnPermission() {
        if (!HomeReturn.usageAllowed(this)) {
            try {
                startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
            } catch (e: Exception) {
                toast("칠판 설정에서 ‘사용 정보 접근’을 찾아 ‘교실 알림판’을 켜 주세요.")
            }
        } else if (!canDrawOverlays()) {
            requestOverlay()
        }
    }

    private fun updatePermissionRow() {
        val ok = canDrawOverlays()
        findViewById<TextView>(R.id.perm_text).text =
            if (ok) "‘다른 앱 위에 표시’ 권한이 허용되어 있습니다. 다른 앱을 쓰는 중에도 긴급 공지가 화면 위에 뜹니다."
            else "‘다른 앱 위에 표시’ 권한이 아직 없습니다. 허용해야 다른 앱을 쓰는 중에도 긴급 공지가 화면 위에 뜹니다."
        findViewById<View>(R.id.btn_perm).visibility = if (ok) View.GONE else View.VISIBLE
    }

    private fun requestOverlay() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
            } catch (e2: Exception) {
                toast("칠판의 설정 > 앱 > 교실 알림판에서 ‘다른 앱 위에 표시’를 켜 주세요.")
            }
        }
    }

    // ---------------------------------------------------------------- 급식 학교

    /** 학교 이름을 받아 나이스에서 찾고, 여러 곳이면 고르게 한다. */
    private fun askMealSchool() {
        val input = EditText(this).apply {
            setSingleLine()
            textSize = 22f
            hint = "학교 이름 (예: ○○고등학교)"
            setText(Meals.school(prefs)?.name ?: Timetable.selection(prefs)?.school?.name.orEmpty())
        }
        val builder = AlertDialog.Builder(this).setTitle("급식·학사일정 학교 찾기").setView(input)
            .setPositiveButton("찾기") { _, _ -> searchMealSchool(input.text.toString()) }
            .setNegativeButton("취소", null)
        if (Meals.school(prefs) != null) {
            builder.setNeutralButton("연결 끊기") { _, _ ->
                Meals.saveSchool(prefs, null)
                prefs.mealSchoolTriedAt = prefs.now() // 곧바로 저절로 다시 연결되지 않게
            }
        }
        builder.showLow()
    }

    private fun searchMealSchool(name: String) {
        if (name.trim().length < 2) {
            toast("학교 이름을 두 글자 이상 입력해 주세요.")
            return
        }
        toast("나이스에서 학교를 찾는 중입니다.")
        Thread({
            val result = runCatching { Meals.searchSchools(name) }
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                val found = result.getOrNull()
                when {
                    found == null -> toast("학교를 찾지 못했습니다. (${result.exceptionOrNull()?.let(NeisSync::describe).orEmpty()})")
                    found.isEmpty() -> toast("그 이름의 학교가 없습니다. 이름을 다시 확인해 주세요.")
                    else -> AlertDialog.Builder(this).setTitle("학교를 골라 주세요")
                        .setItems(found.map { "${it.name} (${it.region})" }.toTypedArray()) { _, i ->
                            Meals.saveSchool(prefs, found[i].copy(fromComci = Meals.MANUAL))
                            BoardService.start(this)
                            toast("${found[i].name}의 급식과 학사일정을 연결했습니다.")
                            fetchNeisNow()
                        }
                        .setNegativeButton("취소", null).showLow()
                }
            }
        }, "classboard-meal-search").start()
    }

    // ---------------------------------------------------------------- 수행평가 지우기

    private fun choosePerfsToRemove() {
        val items = Perfs.upcoming(prefs, LocalDate.now(SchoolZone))
        if (items.isEmpty()) return
        val picked = HashSet<String>()
        AlertDialog.Builder(this).setTitle("지울 수행평가를 골라 주세요")
            .setMultiChoiceItems(items.map { "${it.date.substring(5).replace("-", "/")} ${it.subject} ${it.text}".trim() }.toTypedArray(), null) { _, i, on ->
                if (on) picked.add(items[i].id) else picked.remove(items[i].id)
            }
            .setPositiveButton("지우기") { _, _ -> if (picked.isNotEmpty()) Perfs.remove(prefs, picked) }
            .setNegativeButton("취소", null).showLow()
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()

    private companion object {
        const val REQ_PHOTOS = 7
        const val REQ_HOME = 8
        /** 설정 화면을 열 때, 새 알림판 화면을 이 시간 안에 이미 확인했으면 다시 확인하지 않는다. */
        const val PAGE_RECHECK_MS = 5 * 60_000L
        /** 이만큼 넓은 화면(칠판)에서는 설정 판을 세 줄로 놓는다. 좁으면 두 줄 */
        const val WIDE_DP = 1200
    }
}
