package app.classboard

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.os.Bundle
import android.text.InputFilter
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView
import android.widget.Toast
import app.classboard.comcigan.SchoolZone
import java.time.LocalDate

/**
 * 알림판 화면. 예시 화면과 같은 파일(assets/board.html)을 그대로 띄우고, 기기에 저장된 자료를 넘겨준다.
 * 화면이 바뀌는 때(수업 중 가림, 청소, 종례)는 그 파일 안에서 시각을 보고 정한다.
 */
class BoardActivity : Activity(), SharedPreferences.OnSharedPreferenceChangeListener {
    private lateinit var prefs: Prefs
    private var web: WebView? = null
    private var loaded = false
    /** 지금 띄운 화면이 인터넷에서 받은 것이면 그 지문, 앱에 든 화면이면 빈 글. */
    internal var shownHash = ""
    private var shownAt = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Bars.dark(window)
        prefs = Prefs(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        Seed.applyOnce(prefs)
        BoardService.start(this)

        val view = try {
            WebView(this)
        } catch (e: Throwable) {
            // 화면을 그리는 부품(Android System WebView)이 없거나 고장 난 칠판
            showNoWebView(e)
            return
        }
        view.settings.javaScriptEnabled = true
        view.settings.textZoom = 100 // 기기의 글자 크기 설정과 상관없이 화면 비율대로 그린다
        view.settings.allowContentAccess = false
        view.settings.domStorageEnabled = true // 모의고사 날 재적·응시·결시 칸에 쓴 글씨를 그날 동안 남겨 둔다
        view.setBackgroundColor(Color.rgb(0x26, 0x32, 0x2d)) // 화면이 뜨기 전에도 칠판 빛깔 (board.html 의 --bg)
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false
        view.overScrollMode = View.OVER_SCROLL_NEVER
        view.setOnLongClickListener { true } // 길게 눌러 글자를 고르는 메뉴가 뜨지 않게
        view.webViewClient = object : WebViewClient() {
            override fun onPageFinished(v: WebView, url: String) {
                loaded = true
                // 받은 화면은 제대로 떴는지 물어본다. 아니면 앱에 든 화면으로 돌아간다
                val hash = shownHash
                if (hash.isNotEmpty()) v.evaluateJavascript(HEALTH) { checkHealth(hash, it) }
            }
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest) = true // 다른 주소로는 가지 않는다
            // 액자 사진: https://classboard.local/photo/<이름> 을 앱 저장소의 사진 파일로 돌려준다 (PhotoStore)
            override fun shouldInterceptRequest(v: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url.toString()
                if (!url.startsWith(PhotoStore.URL_PREFIX)) return null
                return photoResponse(url.removePrefix(PhotoStore.URL_PREFIX).substringBefore('?'))
            }
        }
        view.addJavascriptInterface(Bridge(), "ClassBoard")
        setContentView(view)
        web = view
        loadPage()

        // 처음 설치해서 아직 아무것도 연결하지 않았으면 설정부터 연다
        if (savedInstanceState == null && !prefs.configured && Timetable.selection(prefs) == null && !prefs.demo) {
            startActivity(Intent(this, MainActivity::class.java))
        }
    }

    override fun onResume() {
        super.onResume()
        prefs.sp.registerOnSharedPreferenceChangeListener(this)
        web?.onResume()
        // 다른 앱을 열었다가 돌아오면 즐겨찾는 앱을 다시 읽는다 (그사이 지워졌거나 아이콘이 바뀐 앱)
        if (loaded) web?.evaluateJavascript("window.boardApps&&boardApps()", null) else update()
        // 화면을 떠나 있는 동안 새 화면을 받았으면 바꿔 띄우고, 확인할 때가 됐으면 새 화면이 올라왔는지 본다
        if (web != null && PageSync.usableHash(this, prefs) != shownHash) loadPage()
        if (PageSync.due(this, prefs)) PageSync.start(this, prefs, "classboard-page-open")
        // 칠판이 서비스를 꺼 두었더라도 화면을 열 때마다 급식과 학사일정을 받을 때가 됐는지 본다
        if (NeisSync.due(prefs) && !NeisSync.busy) Thread({ runCatching { NeisSync.sync(prefs) } }, "classboard-neis-open").start()
    }

    override fun onPause() {
        prefs.sp.unregisterOnSharedPreferenceChangeListener(this)
        web?.onPause()
        super.onPause()
    }

    /** 알림판이 홈 화면일 때는 뒤로 버튼으로 닫히지 않는다 (닫으면 다시 뜨느라 화면이 깜박인다). */
    @Deprecated("Activity.onBackPressed: 이 앱은 아직 뒤로 버튼을 이것으로 받는다")
    override fun onBackPressed() {
        if (HomeMode.isDefault(this)) return
        @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onDestroy() {
        web?.destroy()
        web = null
        super.onDestroy()
    }

    override fun onSharedPreferenceChanged(sp: SharedPreferences?, key: String?) {
        if (key in WATCHED) runOnUiThread { update() }
        // 새 화면을 받았거나, 받은 화면을 못 쓰게 됐으면 바꿔 띄운다
        if (key in PAGE_KEYS) runOnUiThread { if (web != null && PageSync.usableHash(this, prefs) != shownHash) loadPage() }
    }

    /** 알림판 화면을 띄운다: 인터넷에서 받은 새 화면이 있으면 그것을, 없으면 앱에 든 화면을. */
    private fun loadPage() {
        val view = web ?: return
        val page = PageSync.load(this, prefs)
        loaded = false
        shownHash = page?.hash.orEmpty()
        shownAt = android.os.SystemClock.elapsedRealtime()
        prefs.pageError = ""
        // 받은 화면도 앱에 든 화면의 주소를 바탕으로 띄운다: 글꼴은 앱에 든 것을 쓰고, 칠판에 남긴 글씨(모의고사 날)도 그대로 이어진다
        if (page == null) view.loadUrl(PAGE) else view.loadDataWithBaseURL(PAGE, page.html, "text/html", "UTF-8", null)
    }

    /** 받은 화면이 제대로 떴는지에 대한 답("true"가 아니면 뜨지 않은 것). 다른 화면으로 바뀐 뒤에 온 답은 버린다. */
    internal fun checkHealth(hash: String, answer: String?) {
        if (hash == shownHash && answer != "true") dropRemote("화면이 뜨지 않았습니다")
    }

    /** 지금 띄운 받은 화면을 버리고 앱에 든 화면으로 돌아간다. 같은 화면은 다시 받아 쓰지 않는다. */
    private fun dropRemote(why: String) {
        val hash = shownHash
        if (hash.isEmpty()) return
        PageSync.reject(prefs, hash, why)
        runOnUiThread { if (shownHash == hash) loadPage() }
    }

    /** 화면에 자료를 다시 읽어 그리라고 알린다. */
    private fun update() {
        if (loaded) web?.evaluateJavascript("window.boardUpdate&&boardUpdate()", null)
    }

    /** 화면(자바스크립트)에서 부르는 것들. 화면을 그리는 쪽 스레드에서 불린다. */
    inner class Bridge {
        @JavascriptInterface fun data(): String = BoardData.json(prefs, home = HomeMode.isDefault(this@BoardActivity))

        /** 알림판을 홈 화면으로 쓰는 중에 칠판 회사 홈 화면으로 간다 ("원래 홈" 단추). */
        @JavascriptInterface fun openHome() = runOnUiThread {
            if (!HomeMode.openOther(this@BoardActivity)) Toast.makeText(this@BoardActivity, "칠판의 원래 홈 화면을 찾지 못했습니다", Toast.LENGTH_LONG).show()
        }

        @JavascriptInterface fun addPerf() = runOnUiThread { showPerfDialog() }

        /** 알림판의 "긴급 확인": 그 긴급 공지를 사람이 봤다고 적고, 입력 페이지에 보이게 서버에도 남긴다. */
        @JavascriptInterface fun seen(id: String) {
            if (!Seen.mark(prefs, id)) return
            prefs.bumpRevision()
            Thread({ runCatching { Seen.push(prefs) } }, "classboard-seen").start()
        }

        @JavascriptInterface fun openSettings() = runOnUiThread {
            startActivity(Intent(this@BoardActivity, MainActivity::class.java))
        }

        @JavascriptInterface fun pageError(message: String) {
            prefs.pageError = message.take(300)
            // 받은 화면이 뜨자마자 오류를 내면 화면이 깨졌을 수 있다: 앱에 든 화면으로 돌아간다
            if (shownHash.isNotEmpty() && android.os.SystemClock.elapsedRealtime() - shownAt < SETTLE_MS) dropRemote(message)
        }

        /** 즐겨찾는 앱: [{pkg, label, icon}] (FavApps.json). */
        @JavascriptInterface fun apps(): String = try { FavApps.json(this@BoardActivity, prefs) } catch (_: Exception) { "[]" }

        /** 알림판에서 즐겨찾는 앱을 끌어 자리를 바꿨다: ["패키지", ...] 새 순서. 위젯도 같은 순서가 된다. */
        @JavascriptInterface fun reorder(json: String) {
            val order = try {
                org.json.JSONArray(json).let { a -> List(minOf(a.length(), FavApps.MAX * 2)) { a.optString(it) } }
            } catch (_: Exception) {
                return
            }
            if (FavApps.reorder(prefs, order)) runOnUiThread { NoticeWidget.updateAll(this@BoardActivity) }
        }

        /** 즐겨찾는 앱을 연다. 고른 앱만 열 수 있다. */
        @JavascriptInterface fun launch(pkg: String) = runOnUiThread {
            if (!FavApps.launch(this@BoardActivity, prefs, pkg)) Toast.makeText(this@BoardActivity, "이 앱을 열 수 없습니다", Toast.LENGTH_LONG).show()
        }
    }

    // ---------------------------------------------------------------- 수행평가 등록

    /** 기기 기본 입력 창으로 과목·내용·교시·날짜를 받는다 (화면 자판이 올라와도 가려지지 않는다). */
    private fun showPerfDialog() {
        if (isFinishing) return
        val today = LocalDate.now(SchoolZone)
        var date: LocalDate? = null
        val pad = (20 * resources.displayMetrics.density).toInt()
        fun field(hint: String, max: Int) = EditText(this).apply {
            this.hint = hint
            setSingleLine()
            textSize = 22f
            filters = arrayOf(InputFilter.LengthFilter(max))
        }
        val subject = field("과목 (예: 국어)", Perfs.SUBJECT_MAX)
        val text = field("내용 (예: 독서 보고서 제출)", Perfs.TEXT_MAX)
        // 교시: 고르지 않아도 된다. 고르면 내용 앞에 "3교시"가 붙는다
        val periodIds = (0..Perfs.PERIODS).map { View.generateViewId() }
        val periods = RadioGroup(this).apply {
            orientation = RadioGroup.HORIZONTAL
            for (n in 0..Perfs.PERIODS) addView(RadioButton(this@BoardActivity).apply {
                id = periodIds[n]
                this.text = if (n == 0) "교시 없음" else "$n"
                textSize = 20f
                minHeight = (48 * resources.displayMetrics.density).toInt()
                setPadding(0, 0, pad / 2, 0)
            })
            check(periodIds[0])
        }
        val periodRow = HorizontalScrollView(this).apply { addView(periods) } // 좁은 창에서는 옆으로 민다
        val message = TextView(this).apply { textSize = 18f; setTextColor(getColor(R.color.urgent)) }
        val pick = Button(this).apply { this.text = "날짜 고르기"; textSize = 22f; minHeight = (56 * resources.displayMetrics.density).toInt() }
        pick.setOnClickListener {
            val start = date ?: today
            DatePickerDialog(this, { _, y, m, d ->
                date = LocalDate.of(y, m + 1, d)
                pick.text = "${m + 1}월 ${d}일"
                message.text = ""
            }, start.year, start.monthValue - 1, start.dayOfMonth).apply {
                datePicker.minDate = today.atStartOfDay(SchoolZone).toInstant().toEpochMilli()
                low()
            }.show()
        }
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
            addView(subject)
            addView(text)
            addView(periodRow)
            addView(pick, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.START })
            addView(message)
        }
        val dialog = AlertDialog.Builder(this).setTitle("수행평가 등록").setView(body)
            .setPositiveButton("등록", null).setNegativeButton("취소", null).create()
        dialog.low()
        dialog.setOnShowListener {
            // 잘못 넣었을 때 창이 닫히지 않게, 누름을 직접 받는다
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val problem = Perfs.problem(subject.text.toString(), date, today)
                if (problem != null) {
                    message.text = problem
                } else {
                    Perfs.add(prefs, subject.text.toString(), text.text.toString(), date!!, today, period = periodIds.indexOf(periods.checkedRadioButtonId))
                    dialog.dismiss()
                }
            }
        }
        dialog.show()
        perfDialog = dialog
    }

    /** 시험에서 열린 창을 찾을 수 있게 남겨 둔다. */
    internal var perfDialog: AlertDialog? = null

    // ---------------------------------------------------------------- 화면 부품이 없을 때

    private fun showNoWebView(e: Throwable) {
        prefs.pageError = "WebView: ${e.javaClass.simpleName}: ${e.message.orEmpty()}".take(300)
        val pad = (32 * resources.displayMetrics.density).toInt()
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply {
                textSize = 24f
                setTextColor(getColor(R.color.ink))
                text = "이 칠판에서는 알림판 화면을 그릴 수 없습니다. 화면을 그리는 부품(Android System WebView)이 없거나 꺼져 있습니다. " +
                    "이 화면을 사진으로 찍어 보내 주세요.\n\n${prefs.pageError}"
            })
            addView(Button(context).apply {
                text = "설정 열기"
                textSize = 22f
                setOnClickListener { startActivity(Intent(context, MainActivity::class.java)) }
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        })
    }

    internal fun photoResponse(name: String): WebResourceResponse {
        val f = PhotoStore.file(this, name)
            ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
        return WebResourceResponse("image/jpeg", null, f.inputStream())
    }

    companion object {
        const val PAGE = "file:///android_asset/board.html"

        /** 받은 화면을 띄운 뒤 이 시간 안에 오류가 나면 그 화면을 버린다. */
        const val SETTLE_MS = 20_000L

        /** 화면이 제대로 떴는지: 앱이 부를 것(boardUpdate)이 있고, 공지 칸이 있고, 앱 안이라는 것을 알아챘는지. */
        const val HEALTH = "(function(){try{return typeof window.boardUpdate==='function'&&!!document.getElementById('rows')" +
            "&&document.documentElement.classList.contains('app')}catch(e){return false}})()"

        private val PAGE_KEYS = setOf("screenHash", "screenBad", "screenAuto")

        /** 이 값들이 바뀌면 화면을 다시 그린다. */
        private val WATCHED = setOf(
            "notices", "connected", "className", "classCode", "timetable", "timetableNext", "comci",
            "meals", "mealsNext", "schedule", "mealSchool", "classData", "schoolData", "perfs", "demo", "rev", "clockOffset", "apps",
            "photos", "photosLocal", "weather",
        )
    }
}
