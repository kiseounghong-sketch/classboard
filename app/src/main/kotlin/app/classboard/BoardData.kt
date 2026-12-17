package app.classboard

import app.classboard.comcigan.SchoolZone
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZonedDateTime

/**
 * 알림판 화면(assets/board.html)에 넘겨줄 자료를 기기에 저장된 것에서 모아 JSON 으로 만든다.
 * 화면은 여기에 없는 항목의 칸을 저절로 숨긴다. 항목의 모양은 board/board.html 의 normalize() 와 맞춘다.
 */
object BoardData {
    /** 머리줄에 보일 D-day 의 수. */
    private const val DDAYS = 2

    /** [home]: 알림판이 칠판의 홈 화면으로 쓰이는 중(HomeMode). 화면이 칠판 회사 홈 화면으로 가는 단추를 둔다. */
    fun json(prefs: Prefs, now: Long = prefs.now(), home: Boolean = false): String {
        if (prefs.demo) {
            return JSONObject().put("demo", true).put("status", "예시 자료를 보여 주는 중입니다. 설정에서 끌 수 있습니다.")
                .put("appsKey", prefs.apps).apply { if (home) put("home", true) }.toString()
        }
        return build(prefs, now).apply { if (home) put("home", true) }.toString()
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
            val label = Timetable.dayLabel(today, date)
            o.put("next", JSONObject().put("label", label).put("lessons", JSONArray().apply {
                for (period in 1..slots.maxOf { it.period }) {
                    put(slots.firstOrNull { it.period == period }?.current?.subject.orEmpty())
                }
            }))
        }

        val seen = prefs.seen // 사람이 "확인"을 누른 긴급 공지 (Seen)
        fun notice(n: Notice): JSONObject {
            val o2 = JSONObject().put("id", n.id).put("text", n.text).put("urgent", n.urgent).put("seen", n.id in seen).put("due", n.due)
            // 포스터: 받아 둔 것만. 화면은 https://classboard.local/photo/poster-<번호>.jpg 로 읽는다
            n.poster?.takeIf { PhotoStore.hasPoster(prefs, it.id) }?.let {
                o2.put("poster", JSONObject().put("src", PhotoStore.URL_PREFIX + PhotoStore.posterName(it.id)).put("w", it.w).put("h", it.h))
            }
            // 3.13: 보낸 사람·날짜·교시·차례와 그 밖의 단순한 항목은 그대로 넘긴다 (화면만 고쳐서 새 항목을 쓸 수 있게)
            if (n.by.isNotEmpty()) o2.put("by", n.by)
            if (n.date.isNotEmpty()) o2.put("date", n.date)
            if (n.period > 0) o2.put("period", n.period)
            n.order?.let { o2.put("order", it) }
            for ((k, v) in n.extra) if (!o2.has(k)) o2.put(k, v)
            return o2
        }
        val all = Notices.parse(prefs.noticesJson)
        o.put("notices", JSONArray().apply { for (n in Notices.active(all, now)) put(notice(n)) })
        // 곧 뜰 예약 공지(10일 안): 종례 화면의 "내일"·"다음 주" 칸에 미리 보인다
        Notices.later(all, now).takeIf { it.isNotEmpty() }?.let { list -> o.put("later", JSONArray().apply { for (n in list) put(notice(n)) }) }

        Meals.today(prefs, now)?.let {
            val meals = JSONObject().put("lunch", JSONArray(it.lunch)).put("dinner", JSONArray(it.dinner))
            // 다음 급식일의 급식 (3.12): 급식 판을 넘기면 보인다
            Meals.next(prefs, now)?.let { n ->
                meals.put("next", JSONObject().put("label", Timetable.dayLabel(today, java.time.LocalDate.parse(n.date))).put("lunch", JSONArray(n.lunch)).put("dinner", JSONArray(n.dinner)))
            }
            o.put("meals", meals)
        }

        // 학사일정(나이스, 우리 학년 것만)은 칸으로 보이지 않고, 가장 가까운 시험과 방학만 머리줄 D-day 로 쓴다
        val spans = Schedule.upcoming(prefs, today, selection?.grade)

        // 머리줄의 D-day: 입력 페이지에서 넣은 시험·방학이 먼저고, 나이스 학사일정의 가장 가까운 시험과 방학을 보탠다(같은 이름은 한 번만)
        val ddays = (Cloud.events(prefs, today) + Schedule.ddays(spans, today)).distinctBy { it.first }.sortedBy { it.second }.take(DDAYS)
        if (ddays.isNotEmpty()) {
            o.put("events", JSONArray().apply {
                for ((name, date) in ddays) put(JSONObject().put("name", name).put("date", date.toString()))
            })
        }
        // 졸업식 날: 알림판이 그 7일 전부터 졸업 테마로 바뀐다
        Schedule.graduation(prefs, today)?.let { o.put("grad", it.toString()) }

        // 수행평가: 칠판에서 등록한 것과 입력 페이지에서 넣은 것을 함께, 가까운 순으로
        o.put("perfs", JSONArray().apply {
            for (p in (Perfs.upcoming(prefs, today) + Cloud.perfs(prefs, today)).sortedWith(Perfs.ORDER)) {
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
        // 날씨: 눈이나 비가 오면(또는 조금 전에 그쳤으면) { kind, now, at }. 화면이 이것으로 눈 오는 날 테마를 켠다
        Weather.forBoard(prefs, now)?.let { o.put("weather", it) }
        // 액자 사진: 화면은 https://classboard.local/photo/<이름> 으로 읽는다 (BoardActivity 가 파일을 돌려준다)
        PhotoStore.list(prefs).takeIf { it.isNotEmpty() }?.let { list ->
            o.put("photos", JSONArray().apply {
                for (p in list) put(JSONObject().put("src", PhotoStore.URL_PREFIX + p.name).put("w", p.w).put("h", p.h))
            })
        }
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
