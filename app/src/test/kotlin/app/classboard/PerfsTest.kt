package app.classboard

import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.LocalDate

/** 칠판에서 등록한 수행평가: 넣기, 가까운 순서, 지난 일정 버리기, 지우기. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PerfsTest {
    private lateinit var prefs: Prefs
    private val today = LocalDate.of(2026, 12, 10)

    @Before fun setUp() {
        val ctx: Context = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
    }

    @Test fun refusesWhatCannotBeShown() {
        assertEquals("과목을 써 주세요.", Perfs.problem("  ", today, today))
        assertEquals("날짜를 골라 주세요.", Perfs.problem("국어", null, today))
        assertEquals("지난 날짜는 등록할 수 없습니다.", Perfs.problem("국어", today.minusDays(1), today))
        assertNull("오늘 날짜는 된다", Perfs.problem("국어", today, today))
        assertThrows(IllegalArgumentException::class.java) { Perfs.add(prefs, "", "x", today, today) }
        assertEquals(emptyList<Perfs.Item>(), Perfs.all(prefs))
    }

    @Test fun period_goesInFrontOfTheText_andOrdersTheDay() {
        Perfs.add(prefs, "수학", "단원 평가", today.plusDays(2), today, now = 1, period = 5)
        Perfs.add(prefs, "국어", "발표", today.plusDays(2), today, now = 2, period = 2)
        Perfs.add(prefs, "영어", "단어 시험", today.plusDays(2), today, now = 3)
        Perfs.add(prefs, "체육", "", today.plusDays(2), today, now = 4, period = 7)
        Perfs.add(prefs, "음악", "가창", today.plusDays(1), today, now = 5, period = 6)
        // 가까운 날부터, 같은 날은 교시 차례로, 교시가 없는 것은 그 뒤에
        assertEquals(listOf("음악 6교시 가창", "국어 2교시 발표", "수학 5교시 단원 평가", "체육 7교시", "영어 단어 시험"),
            Perfs.upcoming(prefs, today).map { "${it.subject} ${it.text}".trim() })
        assertEquals(listOf(0, 3, 0, 10), listOf("독서 보고서", " 3교시 발표", "발표 3교시", "10교시").map(Perfs::period))
        assertEquals("발표", Perfs.withPeriod(0, " 발표 "))
        assertEquals("고를 수 없는 교시는 붙이지 않는다", "발표", Perfs.withPeriod(Perfs.PERIODS + 1, "발표"))
    }

    @Test fun listsNearestFirst_andDropsPastOnes() {
        Perfs.add(prefs, "수학", "단원 평가", today.plusDays(5), today, now = 1)
        Perfs.add(prefs, " 국어 ", " 독서 보고서 제출 ", today.plusDays(2), today, now = 2)
        Perfs.add(prefs, "영어", "", today.plusDays(2), today, now = 3)
        assertEquals(listOf("국어", "영어", "수학"), Perfs.upcoming(prefs, today).map { it.subject })
        assertEquals("독서 보고서 제출", Perfs.upcoming(prefs, today)[0].text)
        assertEquals("2026-12-12", Perfs.upcoming(prefs, today)[0].date)

        // 사흘 뒤에는 앞의 둘이 지났다: 보이지 않고, 다음에 넣을 때 저장에서도 빠진다
        val later = today.plusDays(3)
        assertEquals(listOf("수학"), Perfs.upcoming(prefs, later).map { it.subject })
        assertEquals(3, Perfs.all(prefs).size)
        Perfs.add(prefs, "체육", "줄넘기", later, later, now = 4)
        assertEquals(listOf("체육", "수학"), Perfs.all(prefs).sortedBy { it.date }.map { it.subject })
    }

    @Test fun longTextIsCut_andItemsCanBeRemoved() {
        Perfs.add(prefs, "가".repeat(30), "나".repeat(50), today, today, now = 7)
        val item = Perfs.all(prefs).single()
        assertEquals(Perfs.SUBJECT_MAX, item.subject.length)
        assertEquals(Perfs.TEXT_MAX, item.text.length)
        Perfs.add(prefs, "국어", "", today, today, now = 8)
        Perfs.remove(prefs, setOf(item.id))
        assertEquals(listOf("국어"), Perfs.all(prefs).map { it.subject })
    }

    @Test fun brokenStorageIsTreatedAsEmpty() {
        prefs.perfsJson = "{oops"
        assertEquals(emptyList<Perfs.Item>(), Perfs.all(prefs))
        prefs.perfsJson = """[{"id":"p1","subject":"국어","text":"","date":"내일"},{"id":"","subject":"수학","date":"2026-12-11"}]"""
        assertEquals("날짜나 번호가 이상한 것은 버린다", emptyList<Perfs.Item>(), Perfs.all(prefs))
    }
}
