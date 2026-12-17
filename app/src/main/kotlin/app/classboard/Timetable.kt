package app.classboard

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import app.classboard.comcigan.ClassSelection
import app.classboard.comcigan.ComciganClient
import app.classboard.comcigan.ComciganHttpException
import app.classboard.comcigan.ComciganRateLimited
import app.classboard.comcigan.ComciganRequestRejected
import app.classboard.comcigan.Lesson
import app.classboard.comcigan.LessonSlot
import app.classboard.comcigan.PublishedTimetableWeek
import app.classboard.comcigan.School
import app.classboard.comcigan.SchoolZone
import app.classboard.comcigan.StructureChanged
import app.classboard.comcigan.TimetablePeriodChanged
import app.classboard.comcigan.TimetableSnapshot
import app.classboard.comcigan.TimetableUnavailable
import app.classboard.comcigan.weekStart
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime

/**
 * 컴시간알리미에서 받은 우리 반 한 주 시간표.
 * 기기에 저장해 두고(인터넷이 끊겨도 보이게), 알림판 위쪽에 놓을 "오늘 시간표" 한 줄을 만든다.
 */
object Timetable {
    /** 수업 한 시간의 길이(분). */
    const val CLASS_MIN = 50

    /** 컴시간이 교시별 시작 시각을 주지 않을 때만 쓰는 기본 시작 시각(분). */
    internal val DEFAULT_STARTS = intArrayOf(520, 580, 640, 700, 800, 860, 920)

    /** 컴시간 접속기. 페이지에서 읽은 접속 정보를 한 시간 동안 기억하므로 앱 전체가 하나를 같이 쓴다. */
    @Volatile var client: ComciganClient = ComciganClient()

    enum class State { PAST, NOW, NEXT }

    // ---------------------------------------------------------------- 저장

    fun selectionToJson(s: ClassSelection): String = JSONObject()
        .put("code", s.school.code).put("name", s.school.name).put("region", s.school.region)
        .put("grade", s.grade).put("class", s.classNumber).toString()

    fun selectionFromJson(json: String): ClassSelection? = try {
        val o = JSONObject(json)
        ClassSelection(School(o.getInt("code"), o.getString("name"), o.optString("region")), o.getInt("grade"), o.getInt("class"))
    } catch (_: Exception) {
        null
    }

    private fun lessonJson(l: Lesson?): Any = if (l == null) JSONObject.NULL else JSONObject().put("s", l.subject).put("t", l.teacher)

    private fun lesson(o: JSONObject?): Lesson? = o?.let { Lesson(it.optString("s"), it.optString("t")) }

    fun toJson(s: TimetableSnapshot): String = JSONObject()
        .put("sel", JSONObject(selectionToJson(s.selection)))
        .put("weekStart", s.weekStart)
        .put("updated", s.serverUpdatedAt ?: JSONObject.NULL)
        .put("fetchedAt", s.fetchedAt)
        .put("counts", JSONArray(s.classCounts))
        .put("weeks", JSONArray().apply { s.publishedWeeks.forEach { put(JSONObject().put("r", it.request).put("s", it.start)) } })
        .put("slots", JSONArray().apply {
            s.slots.forEach {
                put(JSONObject().put("d", it.date).put("p", it.period).put("st", it.startTime ?: JSONObject.NULL)
                    .put("c", lessonJson(it.current)).put("o", lessonJson(it.original)).put("ch", it.changed))
            }
        }).toString()

    fun fromJson(json: String): TimetableSnapshot? = try {
        val o = JSONObject(json)
        val sel = selectionFromJson(o.getJSONObject("sel").toString())!!
        val counts = o.getJSONArray("counts").let { a -> List(a.length()) { a.getInt(it) } }
        val weeks = o.optJSONArray("weeks")?.let { a ->
            List(a.length()) { i -> a.getJSONObject(i).let { PublishedTimetableWeek(it.getInt("r"), it.getString("s")) } }
        } ?: emptyList()
        val slots = o.getJSONArray("slots").let { a ->
            List(a.length()) { i ->
                val s = a.getJSONObject(i)
                LessonSlot(
                    s.getString("d"), s.getInt("p"), if (s.isNull("st")) null else s.getString("st"),
                    lesson(s.optJSONObject("c")), lesson(s.optJSONObject("o")), s.optBoolean("ch"),
                )
            }
        }
        TimetableSnapshot(
            sel, o.getString("weekStart"), if (o.isNull("updated")) null else o.getString("updated"),
            o.getLong("fetchedAt"), counts, slots, publishedWeeks = weeks,
        )
    } catch (_: Exception) {
        null
    }

    fun selection(prefs: Prefs): ClassSelection? = selectionFromJson(prefs.comciSelection)

    private var cachedJson: String? = null
    private var cachedSnapshot: TimetableSnapshot? = null

    /** 저장해 둔 시간표. 지금 고른 학급의 것이 아니면 없는 것으로 본다. */
    @Synchronized fun snapshot(prefs: Prefs): TimetableSnapshot? {
        val json = prefs.timetableJson
        if (json != cachedJson) {
            cachedJson = json
            cachedSnapshot = if (json.isBlank()) null else fromJson(json)
        }
        val sel = selection(prefs) ?: return null
        return cachedSnapshot?.takeIf { it.selection == sel }
    }

    fun save(prefs: Prefs, s: TimetableSnapshot) {
        prefs.comciSelection = selectionToJson(s.selection)
        prefs.timetableJson = toJson(s)
        prefs.timetableTriedAt = System.currentTimeMillis()
        prefs.timetableError = ""
    }

    fun disconnect(prefs: Prefs) {
        prefs.comciSelection = ""
        prefs.timetableJson = ""
        prefs.timetableNextJson = ""
        prefs.timetableError = ""
    }

    // ---------------------------------------------------------------- 오늘 시간표

    /** 그날의 수업을 교시 순서로. 뒤쪽의 빈 교시는 뺀다. */
    fun day(s: TimetableSnapshot, date: LocalDate): List<LessonSlot> =
        s.slots.filter { it.date == date.toString() }.sortedBy { it.period }.dropLastWhile { it.current == null }

    /** 그 교시가 시작하는 시각(자정부터 몇 분). */
    fun startMinute(slot: LessonSlot): Int? {
        val m = slot.startTime?.let { Regex("""^(\d{1,2}):(\d{2})$""").find(it) }
        if (m != null) return m.groupValues[1].toInt() * 60 + m.groupValues[2].toInt()
        return DEFAULT_STARTS.getOrNull(slot.period - 1)
    }

    /** 끝난 교시 / 지금(시작 10분 전부터 끝날 때까지) / 아직 남은 교시. */
    fun state(slot: LessonSlot, nowMinute: Int): State {
        val start = startMinute(slot) ?: return State.NEXT
        return when {
            nowMinute >= start + CLASS_MIN -> State.PAST
            nowMinute >= start - 10 -> State.NOW
            else -> State.NEXT
        }
    }

    private fun seoul(millis: Long): ZonedDateTime = ZonedDateTime.ofInstant(Instant.ofEpochMilli(millis), SchoolZone)

    /**
     * 오늘의 수업. 주가 바뀌었는데 새 시간표를 아직 못 받았으면(월요일 아침에 인터넷이 늦을 때)
     * 지난주에 받아 둔 "다음 주 시간표"에서 찾는다.
     */
    fun today(prefs: Prefs, now: Long = prefs.now()): List<LessonSlot> {
        val date = seoul(now).toLocalDate()
        return snapshot(prefs)?.let { day(it, date) }?.takeIf { it.isNotEmpty() }
            ?: nextSnapshot(prefs)?.let { day(it, date) }
            ?: emptyList()
    }

    // ---------------------------------------------------------------- 다음 수업일

    private var cachedNextJson: String? = null
    private var cachedNext: TimetableSnapshot? = null

    /** 받아 둔 다음 주 시간표. 지금 고른 학급의 것이 아니면 없는 것으로 본다. */
    @Synchronized fun nextSnapshot(prefs: Prefs): TimetableSnapshot? {
        val json = prefs.timetableNextJson
        if (json != cachedNextJson) {
            cachedNextJson = json
            cachedNext = if (json.isBlank()) null else fromJson(json)
        }
        val sel = selection(prefs) ?: return null
        return cachedNext?.takeIf { it.selection == sel }
    }

    /** 오늘 다음으로 수업이 있는 날과 그날의 수업. 이번 주에 없으면 받아 둔 다음 주 시간표에서 찾는다. */
    fun nextSchoolDay(prefs: Prefs, now: Long = prefs.now()): Pair<LocalDate, List<LessonSlot>>? {
        val today = seoul(now).toLocalDate().toString()
        for (s in listOfNotNull(snapshot(prefs), nextSnapshot(prefs))) {
            for (d in s.slots.map { it.date }.filter { it > today }.distinct().sorted()) {
                val lessons = day(s, LocalDate.parse(d))
                if (lessons.isNotEmpty()) return LocalDate.parse(d) to lessons
            }
        }
        return null
    }

    /**
     * 다음 주 시간표를 받아 둘 때인지: 이번 주에 남은 수업일이 없고(금요일·주말),
     * 다음 수업일을 아직 모르면 3시간마다 받아 본다.
     */
    fun nextWeekDue(prefs: Prefs, now: Long): Boolean {
        if (snapshot(prefs) == null || nextSchoolDay(prefs, now) != null) return false
        val tried = prefs.timetableNextTriedAt
        return now - tried >= 3 * 3_600_000L || tried - now > 3_600_000L
    }

    private val DAY_NAMES = arrayOf("월", "화", "수", "목", "금", "토", "일")

    /** 다음 수업일을 부르는 말: 바로 다음 날이면 "내일", 아니면 "월요일"처럼. */
    fun dayLabel(today: LocalDate, date: LocalDate): String =
        if (java.time.temporal.ChronoUnit.DAYS.between(today, date) == 1L) "내일" else "${DAY_NAMES[date.dayOfWeek.value - 1]}요일"

    /** 오늘 수업이 다 끝났거나 오늘 수업이 없으면, 다음 수업일을 부르는 말과 그날 수업. 아니면 null. */
    fun upcoming(prefs: Prefs, now: Long = prefs.now()): Pair<String, List<LessonSlot>>? {
        val slots = today(prefs, now)
        val t = seoul(now)
        val minute = t.hour * 60 + t.minute
        if (slots.any { state(it, minute) != State.PAST }) return null
        val (date, next) = nextSchoolDay(prefs, now) ?: return null
        return dayLabel(t.toLocalDate(), date) to next
    }

    /**
     * "1 국어   2 수학 …" 한 줄. 끝난 교시는 흐리게, 지금 교시는 굵게.
     * 오늘 수업이 다 끝나면 "내일  1 수학   2 영어 …"처럼 다음 수업일 것으로 바뀐다. 보일 수업이 없으면 null.
     */
    fun todayLine(ctx: Context, prefs: Prefs, now: Long = prefs.now()): CharSequence? {
        upcoming(prefs, now)?.let { (label, next) -> return nextLine(ctx, label, next) }
        val slots = today(prefs, now)
        if (slots.isEmpty()) return null
        val t = seoul(now)
        val minute = t.hour * 60 + t.minute
        val soft = ctx.getColor(R.color.chalk_soft)
        val faint = ctx.getColor(R.color.chalk_past)
        val now = ctx.getColor(R.color.chalk_butter)
        val changed = ctx.getColor(R.color.chalk_sky)
        val out = SpannableStringBuilder()
        for (slot in slots) {
            if (out.isNotEmpty()) out.append("    ")
            val state = state(slot, minute)
            var from = out.length
            out.append("${slot.period} ")
            out.setSpan(ForegroundColorSpan(if (state == State.PAST) faint else soft), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            from = out.length
            out.append(slot.current?.subject?.ifBlank { "–" } ?: "–")
            when (state) {
                State.PAST -> out.setSpan(ForegroundColorSpan(faint), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                State.NOW -> {
                    out.setSpan(StyleSpan(Typeface.BOLD), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    out.setSpan(ForegroundColorSpan(now), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
                State.NEXT -> {}
            }
            // 오늘 바뀐 수업은 과목 뒤에 작게 "바뀜"
            if (slot.changed) {
                from = out.length
                out.append(" 바뀜")
                out.setSpan(android.text.style.RelativeSizeSpan(0.7f), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                out.setSpan(ForegroundColorSpan(if (state == State.PAST) faint else changed), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        return out
    }

    /** "내일  1 수학   2 영어 …": 머리의 "내일"은 노랗게, 교시 번호는 흐리게. */
    private fun nextLine(ctx: Context, label: String, slots: List<LessonSlot>): CharSequence {
        val out = SpannableStringBuilder(label)
        out.setSpan(StyleSpan(Typeface.BOLD), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        out.setSpan(ForegroundColorSpan(ctx.getColor(R.color.chalk_butter)), 0, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        val soft = ctx.getColor(R.color.chalk_soft)
        for (slot in slots) {
            out.append("    ")
            val from = out.length
            out.append("${slot.period} ")
            out.setSpan(ForegroundColorSpan(soft), from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            out.append(slot.current?.subject?.ifBlank { "–" } ?: "–")
        }
        return out
    }

    /** 오늘 시간표 한 줄의 모양이 바뀌었는지 알아보는 값 (바뀌면 위젯을 다시 그린다). */
    fun signature(prefs: Prefs, now: Long = prefs.now()): String {
        upcoming(prefs, now)?.let { (label, next) -> return label + ":" + next.joinToString(",") { "${it.period}${it.current?.subject.orEmpty()}" } }
        val slots = today(prefs, now)
        if (slots.isEmpty()) return ""
        val t = seoul(now)
        val minute = t.hour * 60 + t.minute
        return slots.joinToString(",") { "${it.period}${it.current?.subject.orEmpty()}${state(it, minute).ordinal}${if (it.changed) "c" else ""}" }
    }

    // ---------------------------------------------------------------- 다시 받기

    /**
     * 지금 컴시간에서 다시 받아 올 때인지.
     * 수업이 있는 시간대(평일 7~17시)에는 30분마다, 그 밖에는 3시간마다 받는다.
     * 쓸 수 있는 시간표가 없으면(처음이거나 주가 바뀜) 15분마다 다시 해 본다.
     */
    fun refreshDue(snapshot: TimetableSnapshot?, selection: ClassSelection, triedAt: Long, now: Long): Boolean {
        val t = seoul(now)
        val usable = snapshot != null && snapshot.selection == selection &&
            snapshot.weekStart >= weekStart(t.toLocalDate()).toString()
        val schoolHours = t.dayOfWeek <= DayOfWeek.FRIDAY && t.hour in 7..16
        val interval = when {
            !usable -> 15 * 60_000L
            schoolHours -> 30 * 60_000L
            else -> 3 * 3_600_000L
        }
        // 시계가 뒤로 돌아간 경우에도 멈춰 있지 않게 한다.
        return now - triedAt >= interval || triedAt - now > 3_600_000L
    }

    /** 사람에게 보여 줄 설명. */
    fun describe(e: Throwable): String = when (e) {
        is ComciganRequestRejected -> "컴시간 서버가 요청을 받아 주지 않았습니다(403). 잠시 뒤 다시 해 주세요."
        is ComciganRateLimited -> "조회가 너무 잦다고 컴시간 서버가 막았습니다(429). 30분쯤 뒤에 다시 해 주세요."
        is ComciganHttpException -> "컴시간 서버가 오류를 돌려주었습니다(${e.statusCode}). 잠시 뒤 다시 해 주세요."
        is TimetableUnavailable -> "컴시간에 아직 올라온 시간표가 없습니다."
        is TimetablePeriodChanged -> "컴시간의 시간표 주차가 바뀌는 중입니다. 잠시 뒤 다시 불러와 주세요."
        is StructureChanged -> {
            val msg = e.message.orEmpty()
            if (msg.contains("학급을 찾을 수 없")) "그 학년·반이 컴시간에 없습니다. 학년과 반을 다시 확인해 주세요."
            else "컴시간 페이지 형식이 바뀌어 읽지 못했습니다. 앱을 고쳐야 합니다. 이 화면을 사진으로 찍어 보내 주세요."
        }
        is IllegalArgumentException -> e.message ?: "입력한 내용을 다시 확인해 주세요."
        is IOException -> "컴시간 서버에 연결하지 못했습니다. 칠판의 인터넷 연결을 확인해 주세요. " +
            "학교 인터넷에서 comci.net 의 4082번 포트가 막혀 있으면 연결되지 않습니다."
        else -> "시간표를 불러오지 못했습니다."
    }

    /** 고칠 때 필요한 자세한 내용 (화면 아래에 작게 보여 준다). */
    fun detail(e: Throwable): String {
        val parts = ArrayList<String>()
        var cur: Throwable? = e
        while (cur != null && parts.size < 4) {
            parts.add("${cur.javaClass.simpleName}: ${cur.message.orEmpty()}".take(200))
            cur = cur.cause
        }
        return parts.joinToString(" ← ")
    }
}
