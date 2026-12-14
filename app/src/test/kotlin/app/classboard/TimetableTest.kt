package app.classboard

import android.content.Context
import android.graphics.Typeface
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import app.classboard.comcigan.ClassSelection
import app.classboard.comcigan.ComciganRateLimited
import app.classboard.comcigan.Lesson
import app.classboard.comcigan.LessonSlot
import app.classboard.comcigan.PublishedTimetableWeek
import app.classboard.comcigan.School
import app.classboard.comcigan.StructureChanged
import app.classboard.comcigan.TimetableSnapshot
import app.classboard.comcigan.TimetableUnavailable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.net.ConnectException
import java.time.LocalDateTime
import java.time.ZoneId

/** 시간표 저장, 오늘 시간표 한 줄, 다시 받는 때를 확인한다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TimetableTest {
    private lateinit var ctx: Context
    private lateinit var prefs: Prefs
    private val seoul = ZoneId.of("Asia/Seoul")
    private val selection = ClassSelection(School(29318, "테스트고", "대전"), 1, 3)

    /** 2026-11-16(월) 주. 월요일은 4교시(뒤 두 교시는 비어 있음), 화요일은 2교시. */
    private val snapshot = TimetableSnapshot(
        selection, "2026-11-16", "2026-11-15 20:10:00", 1_000L, listOf(3),
        listOf(
            LessonSlot("2026-11-16", 1, "08:40", Lesson("국어", "김"), Lesson("영어", "박"), true),
            LessonSlot("2026-11-16", 2, "09:40", Lesson("수학", "이"), Lesson("수학", "이")),
            LessonSlot("2026-11-16", 3, "10:40", null, null),
            LessonSlot("2026-11-16", 4, null, Lesson("영어", "박"), Lesson("영어", "박")),
            LessonSlot("2026-11-16", 5, null, null, null),
            LessonSlot("2026-11-16", 6, null, null, null),
            LessonSlot("2026-11-17", 2, "09:40", Lesson("체육", "최"), null),
            LessonSlot("2026-11-17", 1, "08:40", Lesson("국어", "김"), null),
        ),
        publishedWeeks = listOf(PublishedTimetableWeek(1, "2026-11-16")),
    )

    private fun at(text: String): Long = LocalDateTime.parse(text).atZone(seoul).toInstant().toEpochMilli()

    @Before fun setUp() {
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
    }

    @Test fun savedTimetableComesBackTheSame() {
        assertEquals(snapshot, Timetable.fromJson(Timetable.toJson(snapshot)))
        assertEquals(selection, Timetable.selectionFromJson(Timetable.selectionToJson(selection)))
        assertNull(Timetable.fromJson("깨진 글"))
        assertNull(Timetable.selectionFromJson(""))
    }

    @Test fun snapshotIsIgnoredWhenAnotherClassIsSelected() {
        assertNull(Timetable.snapshot(prefs))
        Timetable.save(prefs, snapshot)
        assertEquals(snapshot, Timetable.snapshot(prefs))
        prefs.comciSelection = Timetable.selectionToJson(selection.copy(classNumber = 2))
        assertNull("다른 반을 고르면 예전 반 시간표는 쓰지 않음", Timetable.snapshot(prefs))
        Timetable.disconnect(prefs)
        assertNull(Timetable.selection(prefs))
        assertNull(Timetable.todayLine(ctx, prefs, at("2026-11-16T10:00:00")))
    }

    @Test fun dayIsInPeriodOrder_withoutTrailingEmptyPeriods() {
        assertEquals(listOf(1, 2, 3, 4), Timetable.day(snapshot, java.time.LocalDate.parse("2026-11-16")).map { it.period })
        assertEquals(listOf("국어", "체육"), Timetable.day(snapshot, java.time.LocalDate.parse("2026-11-17")).map { it.current?.subject })
        assertTrue(Timetable.day(snapshot, java.time.LocalDate.parse("2026-11-18")).isEmpty())
    }

    @Test fun periodState_followsTheBell() {
        val second = snapshot.slots[1] // 09:40 시작, 10:30 끝
        assertEquals(Timetable.State.NEXT, Timetable.state(second, 9 * 60 + 29))
        assertEquals("시작 10분 전부터 지금 교시", Timetable.State.NOW, Timetable.state(second, 9 * 60 + 30))
        assertEquals(Timetable.State.NOW, Timetable.state(second, 10 * 60 + 29))
        assertEquals(Timetable.State.PAST, Timetable.state(second, 10 * 60 + 30))
        // 컴시간이 시작 시각을 주지 않은 교시는 기본 일과표(4교시 11:40)를 쓴다.
        assertEquals(11 * 60 + 40, Timetable.startMinute(snapshot.slots[3]))
        assertEquals(13 * 60 + 20, Timetable.startMinute(LessonSlot("2026-11-16", 5)))
        assertNull(Timetable.startMinute(LessonSlot("2026-11-16", 9)))
    }

    @Test fun todayLine_marksPastAndCurrentPeriods() {
        Timetable.save(prefs, snapshot)
        val line = Timetable.todayLine(ctx, prefs, at("2026-11-16T10:00:00")) as Spanned
        assertEquals("바뀐 수업은 과목 뒤에 작게 적는다", "1 국어 바뀜    2 수학    3 –    4 영어", line.toString())

        val faint = ctx.getColor(R.color.chalk_past)
        fun colorAt(i: Int) = line.getSpans(i, i + 1, ForegroundColorSpan::class.java).map { it.foregroundColor }
        fun boldAt(i: Int) = line.getSpans(i, i + 1, StyleSpan::class.java).any { it.style == Typeface.BOLD }
        val first = line.indexOf("국어")
        val second = line.indexOf("수학")
        val fourth = line.indexOf("영어")
        assertEquals("끝난 1교시는 흐리게", listOf(faint), colorAt(first))
        assertFalse(boldAt(first))
        assertTrue("지금 2교시는 굵게", boldAt(second))
        assertEquals("지금 교시는 노란 분필 빛깔", listOf(ctx.getColor(R.color.chalk_butter)), colorAt(second))
        assertEquals("“바뀜”은 하늘빛(지난 교시에서는 흐리게)", listOf(faint), colorAt(line.indexOf("바뀜")))
        assertFalse("아직 남은 4교시는 보통 글씨", boldAt(fourth))
        assertTrue(colorAt(fourth).isEmpty())

        assertNull("수업이 없는 날에는 줄이 없음", Timetable.todayLine(ctx, prefs, at("2026-11-21T10:00:00")))
        assertEquals("", Timetable.signature(prefs, at("2026-11-21T10:00:00")))
    }

    @Test fun todayLine_turnsToTheNextSchoolDayAfterTheLastPeriod() {
        Timetable.save(prefs, snapshot)
        // 월요일 마지막 수업(4교시 11:40~12:30)이 끝나기 전에는 오늘 것
        assertEquals("1 국어 바뀜    2 수학    3 –    4 영어", Timetable.todayLine(ctx, prefs, at("2026-11-16T12:29:00")).toString())
        val before = Timetable.signature(prefs, at("2026-11-16T12:29:00"))
        // 끝나면 다음 수업일 것으로
        val line = Timetable.todayLine(ctx, prefs, at("2026-11-16T12:30:00")) as Spanned
        assertEquals("내일    1 국어    2 체육", line.toString())
        assertEquals(listOf(ctx.getColor(R.color.chalk_butter)), line.getSpans(0, 1, ForegroundColorSpan::class.java).map { it.foregroundColor })
        assertTrue(line.getSpans(0, 1, StyleSpan::class.java).any { it.style == Typeface.BOLD })
        assertTrue("위젯을 다시 그린다", before != Timetable.signature(prefs, at("2026-11-16T12:30:00")))
        assertEquals("내일", Timetable.upcoming(prefs, at("2026-11-16T20:00:00"))?.first)
        // 다음 수업일을 모르면 오늘 것을 그대로 (지난 교시라 흐리게)
        assertNull(Timetable.upcoming(prefs, at("2026-11-17T10:30:00")))
        assertEquals("1 국어    2 체육", Timetable.todayLine(ctx, prefs, at("2026-11-17T10:30:00")).toString())
        // 수업이 없는 날이라도 다음 수업일을 알면 그것을 보인다: 주말 사이에 받아 둔 다음 주 시간표
        assertEquals("월요일", Timetable.dayLabel(java.time.LocalDate.parse("2026-11-20"), java.time.LocalDate.parse("2026-11-23")))
        assertEquals("내일", Timetable.dayLabel(java.time.LocalDate.parse("2026-11-22"), java.time.LocalDate.parse("2026-11-23")))
    }

    @Test fun signatureChangesWhenAPeriodStartsOrEnds() {
        Timetable.save(prefs, snapshot)
        val a = Timetable.signature(prefs, at("2026-11-16T09:20:00"))
        assertEquals(a, Timetable.signature(prefs, at("2026-11-16T09:29:00")))
        val b = Timetable.signature(prefs, at("2026-11-16T09:30:00"))
        assertTrue("1교시가 끝나고 2교시가 지금이 됨", a != b)
        assertTrue(b != Timetable.signature(prefs, at("2026-11-16T10:30:00")))
    }

    @Test fun refreshDue_isPoliteToTheServer() {
        val monday10 = at("2026-11-16T10:00:00")
        val min = 60_000L
        // 수업 시간대: 30분마다
        assertFalse(Timetable.refreshDue(snapshot, selection, monday10 - 29 * min, monday10))
        assertTrue(Timetable.refreshDue(snapshot, selection, monday10 - 30 * min, monday10))
        // 저녁과 주말: 3시간마다
        val monday20 = at("2026-11-16T20:00:00")
        assertFalse(Timetable.refreshDue(snapshot, selection, monday20 - 179 * min, monday20))
        assertTrue(Timetable.refreshDue(snapshot, selection, monday20 - 180 * min, monday20))
        val saturday10 = at("2026-11-21T10:00:00")
        assertFalse(Timetable.refreshDue(snapshot, selection, saturday10 - 60 * min, saturday10))
        // 받은 것이 없거나, 다른 반 것이거나, 지난주 것이면 15분마다 다시 해 본다
        assertFalse(Timetable.refreshDue(null, selection, monday10 - 14 * min, monday10))
        assertTrue(Timetable.refreshDue(null, selection, monday10 - 15 * min, monday10))
        assertTrue(Timetable.refreshDue(snapshot, selection.copy(grade = 2), monday20 - 15 * min, monday20))
        val nextMonday20 = at("2026-11-23T20:00:00")
        assertTrue("주가 바뀌면 지난주 시간표는 다시 받아야 함", Timetable.refreshDue(snapshot, selection, nextMonday20 - 15 * min, nextMonday20))
        // 한 번도 받으려 한 적이 없으면 바로
        assertTrue(Timetable.refreshDue(null, selection, 0L, monday10))
        // 429 로 막혀 30분 쉬는 중에는 받지 않는다
        assertFalse(Timetable.refreshDue(null, selection, monday10 + 30 * min, monday10))
        assertFalse(Timetable.refreshDue(null, selection, monday10 + 16 * min, monday10 + 30 * min))
        assertTrue(Timetable.refreshDue(null, selection, monday10 + 30 * min, monday10 + 45 * min))
    }

    @Test fun problemsAreExplainedInPlainWords() {
        assertTrue(Timetable.describe(ConnectException("refused")).contains("연결하지 못했습니다"))
        assertTrue(Timetable.describe(ComciganRateLimited()).contains("30분"))
        assertTrue(Timetable.describe(TimetableUnavailable()).contains("아직 올라온 시간표가 없습니다"))
        assertTrue(Timetable.describe(StructureChanged("선택한 학급을 찾을 수 없어요. 학년과 반을 다시 선택해 주세요.")).contains("그 학년·반이 컴시간에 없습니다"))
        assertTrue(Timetable.describe(StructureChanged("컴시간 페이지의 요청 코드 형식이 변경됐어요.")).contains("앱을 고쳐야 합니다"))
        val detail = Timetable.detail(StructureChanged("겉", IllegalStateException("속")))
        assertEquals("StructureChanged: 겉 ← IllegalStateException: 속", detail)
    }
}
