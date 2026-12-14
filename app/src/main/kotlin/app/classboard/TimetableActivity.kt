package app.classboard

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import app.classboard.comcigan.ClassSelection
import app.classboard.comcigan.School
import app.classboard.comcigan.SchoolZone
import app.classboard.comcigan.TimetableSnapshot
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

/** 설정에서 여는 화면: 컴시간알리미에서 학교를 찾아 우리 반 시간표를 연결하고, 받아 온 한 주 시간표를 보여 준다. */
class TimetableActivity : Activity() {
    private lateinit var prefs: Prefs
    private var schools: List<School> = emptyList()
    private var busy = false
    @Volatile private var alive = true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Bars.dark(window)
        prefs = Prefs(this)
        setContentView(R.layout.activity_timetable)

        findViewById<Button>(R.id.btn_back).setOnClickListener { finish() }
        findViewById<Button>(R.id.btn_search).setOnClickListener { search() }
        findViewById<Button>(R.id.btn_fetch).setOnClickListener { fetch() }
        findViewById<Button>(R.id.btn_disconnect).setOnClickListener { disconnect() }
        findViewById<Button>(R.id.btn_licenses).setOnClickListener { showLicenses() }
        findViewById<EditText>(R.id.in_school).setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_SEARCH) { search(); true } else false
        }

        val saved = Timetable.selection(prefs)
        if (saved != null) {
            findViewById<EditText>(R.id.in_school).setText(saved.school.name)
            findViewById<EditText>(R.id.in_grade).setText(saved.grade.toString())
            findViewById<EditText>(R.id.in_class).setText(saved.classNumber.toString())
            showSchools(listOf(saved.school))
            val snapshot = Timetable.snapshot(prefs)
            if (snapshot != null) {
                status("${saved.school.name} ${saved.label} 시간표가 연결되어 있습니다.")
                showTimetable(snapshot)
            } else {
                status("${saved.school.name} ${saved.label}이 연결되어 있지만 아직 받은 시간표가 없습니다. ‘시간표 불러오기’를 눌러 주세요.")
            }
            prefs.timetableError.takeIf { it.isNotBlank() }?.let { detail("마지막으로 받을 때 생긴 문제: $it") }
        }
        updateDisconnect()
    }

    override fun onDestroy() {
        alive = false
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 동작

    private fun search() {
        val name = findViewById<EditText>(R.id.in_school).text.toString().trim()
        if (name.length < 2) {
            status("학교 이름을 두 글자 이상 적어 주세요.")
            return
        }
        work("컴시간에서 학교를 찾는 중입니다…", { Timetable.client.searchSchools(name) }) { found ->
            showSchools(found)
            status(
                when (found.size) {
                    0 -> "그 이름으로 찾은 학교가 없습니다. 컴시간알리미에 나오는 학교 이름으로 다시 찾아 주세요."
                    1 -> "학교를 찾았습니다. 학년과 반을 적고 ‘시간표 불러오기’를 눌러 주세요."
                    else -> "학교가 ${found.size}곳 나왔습니다. 우리 학교를 고른 뒤 학년과 반을 적어 주세요."
                }
            )
        }
    }

    private fun fetch() {
        val group = findViewById<RadioGroup>(R.id.schools)
        val school = schools.getOrNull(group.indexOfChild(group.findViewById(group.checkedRadioButtonId)))
        if (school == null) {
            status(if (schools.isEmpty()) "먼저 학교 이름을 적고 ‘학교 찾기’를 눌러 주세요." else "학교를 골라 주세요.")
            return
        }
        val grade = findViewById<EditText>(R.id.in_grade).text.toString().toIntOrNull()
        val klass = findViewById<EditText>(R.id.in_class).text.toString().toIntOrNull()
        if (grade == null || klass == null || grade < 1 || klass < 1) {
            status("학년과 반을 숫자로 적어 주세요.")
            return
        }
        val selection = ClassSelection(school, grade, klass)
        work("${school.name} ${selection.label} 시간표를 불러오는 중입니다…", { Timetable.client.fetch(selection, 0) }) { snapshot ->
            Timetable.save(prefs, snapshot)
            NoticeWidget.updateAll(this)
            status("${school.name} ${selection.label} 시간표를 연결했습니다. 알림판 위쪽에 오늘 시간표가 나옵니다.")
            showTimetable(snapshot)
            updateDisconnect()
        }
    }

    private fun disconnect() {
        Timetable.disconnect(prefs)
        NoticeWidget.updateAll(this)
        findViewById<TableLayout>(R.id.tt_table).removeAllViews()
        findViewById<View>(R.id.tt_note).visibility = View.GONE
        detail(null)
        status("연결을 끊었습니다. 알림판에 시간표가 나오지 않습니다.")
        updateDisconnect()
    }

    /** 통신은 화면 스레드 밖에서 하고, 끝나면 화면 스레드에서 결과를 보여 준다. */
    private fun <T> work(message: String, task: () -> T, done: (T) -> Unit) {
        if (busy) return
        busy = true
        setEnabled(false)
        status(message)
        detail(null)
        Thread({
            val result = runCatching(task)
            runOnUiThread {
                busy = false
                if (!alive) return@runOnUiThread
                setEnabled(true)
                result.onSuccess(done).onFailure {
                    status(Timetable.describe(it))
                    detail(Timetable.detail(it))
                }
            }
        }, "classboard-comcigan").start()
    }

    /** 앱에 들어 있는 오픈소스의 저작권·라이선스 글을 보여 준다. */
    private fun showLicenses() {
        val text = try {
            assets.open("open_source_notices.txt").bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            "안내 글을 열지 못했습니다."
        }
        AlertDialog.Builder(this).setTitle("오픈소스 안내").setMessage(text).setPositiveButton("닫기", null).show()
    }

    // ---------------------------------------------------------------- 화면

    private fun setEnabled(on: Boolean) {
        for (id in intArrayOf(R.id.btn_search, R.id.btn_fetch, R.id.btn_disconnect)) findViewById<View>(id).isEnabled = on
    }

    private fun status(text: String) {
        findViewById<TextView>(R.id.tt_status).text = text
    }

    private fun detail(text: String?) {
        findViewById<TextView>(R.id.tt_detail).apply {
            this.text = text.orEmpty()
            visibility = if (text.isNullOrBlank()) View.GONE else View.VISIBLE
        }
    }

    private fun updateDisconnect() {
        findViewById<View>(R.id.btn_disconnect).visibility =
            if (Timetable.selection(prefs) != null) View.VISIBLE else View.GONE
    }

    private fun showSchools(found: List<School>) {
        schools = found
        val group = findViewById<RadioGroup>(R.id.schools)
        group.removeAllViews()
        for (school in found) {
            group.addView(RadioButton(this).apply {
                id = View.generateViewId()
                text = if (school.region.isBlank()) school.name else "${school.name} (${school.region})"
                textSize = 22f
                minHeight = (56 * resources.displayMetrics.density).toInt()
            })
        }
        if (found.size == 1) group.check(group.getChildAt(0).id)
    }

    private fun cell(text: CharSequence, bold: Boolean = false): TextView = TextView(this).apply {
        this.text = text
        textSize = 22f
        setTextColor(getColor(R.color.ink))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        val pad = (10 * resources.displayMetrics.density).toInt()
        setPadding(pad, pad / 2, pad * 2, pad / 2)
    }

    /** 한 주 시간표를 표로. 가로는 요일, 세로는 교시. */
    private fun showTimetable(s: TimetableSnapshot) {
        val table = findViewById<TableLayout>(R.id.tt_table)
        table.removeAllViews()
        val today = ZonedDateTime.ofInstant(Instant.ofEpochMilli(prefs.now()), SchoolZone).toLocalDate()
        val monday = LocalDate.parse(s.weekStart)
        val days = (0..4).map { monday.plusDays(it.toLong()) }
        val byDay = days.map { Timetable.day(s, it) }
        val names = arrayOf("월", "화", "수", "목", "금")
        val soft = getColor(R.color.ink_soft)

        table.addView(TableRow(this).apply {
            addView(cell(""))
            days.forEachIndexed { i, d -> addView(cell("${names[i]} ${d.monthValue}/${d.dayOfMonth}", bold = d == today)) }
        })
        var changed = false
        val periods = byDay.maxOfOrNull { it.size } ?: 0
        for (p in 1..periods) {
            table.addView(TableRow(this).apply {
                addView(cell(SpannableStringBuilder("$p").apply {
                    setSpan(ForegroundColorSpan(soft), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }))
                for (day in byDay) {
                    val slot = day.firstOrNull { it.period == p }
                    val lesson = slot?.current
                    val text = SpannableStringBuilder(lesson?.subject?.ifBlank { "–" } ?: "–")
                    if (slot?.changed == true) { text.append(" *"); changed = true }
                    if (lesson != null && lesson.teacher.isNotBlank()) {
                        val from = text.length
                        text.append("\n${lesson.teacher}")
                        text.setSpan(RelativeSizeSpan(0.7f), from, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                        text.setSpan(ForegroundColorSpan(soft), from, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                    addView(cell(text))
                }
            })
        }
        val fetched = ZonedDateTime.ofInstant(Instant.ofEpochMilli(s.fetchedAt), SchoolZone)
            .format(DateTimeFormatter.ofPattern("M월 d일 HH:mm"))
        val note = buildString {
            append("칠판이 받은 때: $fetched")
            s.serverUpdatedAt?.takeIf { it.isNotBlank() }?.let { append("   컴시간에서 고친 때: $it") }
            if (changed) append("\n* 표시는 원래 시간표에서 바뀐 수업입니다.")
            if (periods == 0) append("\n이 주에는 올라온 수업이 없습니다.")
        }
        findViewById<TextView>(R.id.tt_note).apply { text = note; visibility = View.VISIBLE }
    }
}
