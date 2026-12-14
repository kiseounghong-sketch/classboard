package app.classboard

import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit

/**
 * 알림판 화면(assets/board.html)에 넘겨줄 자료를 기기에 저장된 것에서 모아 JSON 으로 만든다.
 * 화면은 여기에 없는 항목의 칸을 저절로 숨긴다. 항목의 모양은 board/board.html 의 normalize() 와 맞춘다.
 */
object BoardData {
    private val DAYS = arrayOf("월", "화", "수", "목", "금", "토", "일")
    /** 화면에 넘기는 학사일정의 수 (화면은 자리에 맞춰 이 가운데 앞의 몇 개만 보인다). */
    private const val SCHEDULE_ROWS = 8
    /** 머리줄에 보일 D-day 의 수. */
    private const val DDAYS = 3

    fun json(prefs: Prefs, now: Long = prefs.now()): String {
        if (prefs.demo) {
            return JSONObject().put("demo", true).put("status", "예시 자료를 보여 주는 중입니다. 설정에서 끌 수 있습니다.")
                .put("appsKey", prefs.apps).toString()
        }
        return build(prefs, now).toString()
    }

    /** 기기에 저장된 실제 자료로 만든 것 (예시 자료 설정과 상관없이). 위젯도 이것으로 그린다. */
    fun build(prefs: Prefs, now: Long = prefs.now()): JSONObject {
        val today = ZonedDateTime.ofInstant(Instant.ofEpochMilli(now), SchoolZone).toLocalDate()
        val selection = Timetable.selection(prefs)
        val o = JSONObject()
        o.put("className", prefs.className.ifBlank { selection?.label.orEmpty() })
        o.put("appsKey", prefs.apps) // 즐겨찾는 앱이 바뀌면 화면이 아이콘을 다시 받는다 (ClassBoard.apps())
        o.put("status", status(prefs))
        o.put("clockOffset", prefs.clockOffset) // 칠판 시계가 틀렸을 때 화면이 더할 값(밀리초)

        // 오늘 수업: 교시 번호 자리에 맞춰 넣는다 (가운데 빈 교시는 빈 글). 시간표를 아직 못 받았으면 null
        if (Timetable.snapshot(prefs) == null) {
            o.put("lessons", JSONObject.NULL)
        } else {
            val slots = Timetable.today(prefs, now)
            o.put("lessons", JSONArray().apply {
                for (period in 1..(slots.maxOfOrNull { it.period } ?: 0)) {
                    val slot = slots.firstOrNull { it.period == period }
                    put(JSONObject().put("sub", slot?.current?.subject.orEmpty()).put("changed", slot?.changed == true))
                }
            })
        }

        // 다음 수업일의 시간표 (종례 화면)
        Timetable.nextSchoolDay(prefs, now)?.let { (date, slots) ->
            val label = if (ChronoUnit.DAYS.between(today, date) == 1L) "내일" else "${DAYS[date.dayOfWeek.value - 1]}요일"
            o.put("next", JSONObject().put("label", label).put("lessons", JSONArray().apply {
                for (period in 1..slots.maxOf { it.period }) {
                    put(slots.firstOrNull { it.period == period }?.current?.subject.orEmpty())
                }
            }))
        }

        o.put("notices", JSONArray().apply {
            for (n in Notices.active(Notices.parse(prefs.noticesJson), now)) {
                put(JSONObject().put("text", n.text).put("urgent", n.urgent).put("due", n.due))
            }
        })

        Meals.today(prefs, now)?.let {
            o.put("meals", JSONObject().put("lunch", JSONArray(it.lunch)).put("dinner", JSONArray(it.dinner)))
        }

        // 학사일정(나이스): 우리 학년 것만
        val spans = Schedule.upcoming(prefs, today, selection?.grade)
        if (spans.isNotEmpty()) {
            o.put("schedule", JSONArray().apply {
                for (s in spans.take(SCHEDULE_ROWS)) {
                    put(JSONObject().put("name", s.name).put("from", s.from.toString()).put("to", s.to.toString()).put("open", s.open).put("off", s.off))
                }
            })
        }

        // 머리줄의 D-day: 입력 페이지에서 넣은 시험·방학이 먼저고, 나이스 학사일정의 가장 가까운 시험과 방학을 보탠다(같은 이름은 한 번만)
        val ddays = (Cloud.events(prefs, today) + Schedule.ddays(spans, today)).distinctBy { it.first }.sortedBy { it.second }.take(DDAYS)
        if (ddays.isNotEmpty()) {
            o.put("events", JSONArray().apply {
                for ((name, date) in ddays) put(JSONObject().put("name", name).put("date", date.toString()))
            })
        }

        // 수행평가: 칠판에서 등록한 것과 입력 페이지에서 넣은 것을 함께, 가까운 순으로
        o.put("perfs", JSONArray().apply {
            for (p in (Perfs.upcoming(prefs, today) + Cloud.perfs(prefs, today)).sortedWith(compareBy<Perfs.Item> { it.date }.thenBy { it.id })) {
                put(JSONObject().put("subject", p.subject).put("text", p.text).put("date", p.date))
            }
        })

        // ---- 입력 페이지에서 넣는 것들 (docs/data-v2.md). 없으면 그 칸은 화면에 나오지 않는다
        Cloud.day(prefs, today).takeIf { it != "normal" }?.let { o.put("day", it) }
        Cloud.bells(prefs)?.let { o.put("schedules", it) }
        // 방과후: { all: 전체 휴강인지, off: 휴강인 강좌, keep: 전체 휴강인 날에도 하는 강좌 }. 알릴 것이 없으면 넣지 않는다
        Cloud.after(prefs, today)?.let { a ->
            o.put("after", JSONObject().put("all", a.all).put("off", JSONArray(a.off)).put("keep", JSONArray(a.keep)))
        }
        Cloud.birthdays(prefs, today).takeIf { it.isNotEmpty() }?.let { list ->
            o.put("birthdays", JSONArray().apply { for ((name, date) in list) put(JSONObject().put("name", name).put("date", date.toString())) })
        }
        Cloud.letters(prefs, today).takeIf { it.isNotEmpty() }?.let { list ->
            o.put("letters", JSONArray().apply { for ((text, date) in list) put(JSONObject().put("text", text).put("date", date.toString())) })
        }
        Cloud.zones(prefs).takeIf { it.isNotEmpty() }?.let { list ->
            o.put("zones", JSONArray().apply { for ((zone, who) in list) put(JSONArray().put(zone).put(who)) })
        }
        Cloud.on(prefs)?.let { o.put("on", it) }
        return o
    }

    /** 화면 왼쪽 아래에 작게 보일 상태 글. 평소에는 비어 있다. */
    fun status(prefs: Prefs): String = when {
        !prefs.configured && Timetable.selection(prefs) == null ->
            "아직 연결한 것이 없습니다. 오른쪽 위 ‘설정’에서 시간표와 반을 연결해 주세요."
        prefs.configured && !prefs.connected -> "인터넷 연결을 확인하는 중입니다. 마지막으로 받은 공지를 보여 줍니다."
        else -> ""
    }
}
