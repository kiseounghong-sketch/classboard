// 출처: mchany/comcigan-neo core/model (Models.kt, TimetableWeeks.kt), MIT 라이선스.
// 이 앱에 필요한 자료형만 옮겼고, 저장용 표시(@Serializable)는 뺐다. third_party/comcigan-neo 참고.
package app.classboard.comcigan

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

val SchoolZone: ZoneId = ZoneId.of("Asia/Seoul")

/** 한국 시간 기준 오늘 날짜. */
fun schoolToday(): LocalDate = LocalDate.now(SchoolZone)

/** 그 주 월요일. offset 은 몇 주 뒤인지. */
fun weekStart(date: LocalDate = schoolToday(), offset: Int = 0): LocalDate =
    date.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).plusWeeks(offset.toLong())

data class School(val code: Int, val name: String, val region: String)

data class ClassSelection(val school: School, val grade: Int, val classNumber: Int) {
    init { require(grade > 0 && classNumber > 0) }
    val label: String get() = "${grade}학년 ${classNumber}반"
}

data class Lesson(val subject: String, val teacher: String)

data class LessonSlot(
    val date: String,
    val period: Int,
    val startTime: String? = null,
    val current: Lesson? = null,
    val original: Lesson? = null,
    val changed: Boolean = false,
)

data class PublishedTimetableWeek(val request: Int, val start: String)

data class TimetableSnapshot(
    val selection: ClassSelection,
    val weekStart: String,
    val serverUpdatedAt: String? = null,
    val fetchedAt: Long,
    val classCounts: List<Int>,
    val slots: List<LessonSlot>,
    val parserVersion: Int = 1,
    val publishedWeeks: List<PublishedTimetableWeek> = emptyList(),
)

/** Available published periods, not an assumption that server requests 1/2 mean calendar weeks. */
fun TimetableSnapshot.publishedWeekStarts(date: LocalDate = schoolToday()): List<String> =
    if (publishedWeeks.isEmpty()) (0..1).map { weekStart(date, it).toString() }
    else publishedWeeks.map { it.start }.filter { it >= weekStart(date).toString() }.sorted().take(2)

fun TimetableSnapshot.matchesPublishedWeek(week: Int, date: LocalDate = schoolToday()): Boolean =
    weekStart == publishedWeekStarts(date).getOrNull(week)

fun TimetableSnapshot.isFreshTimetable(week: Int, now: Long = System.currentTimeMillis()): Boolean {
    val today = Instant.ofEpochMilli(now).atZone(SchoolZone).toLocalDate()
    return matchesPublishedWeek(week, today) && now - fetchedAt in 0L..299_999L &&
        Instant.ofEpochMilli(fetchedAt).atZone(SchoolZone).toLocalDate() == today
}

/** Use the newest catalog for both cache slots; never fall back to another period's snapshot. */
fun cachedTimetableSnapshot(
    snapshots: List<TimetableSnapshot>, selection: ClassSelection, week: Int, date: LocalDate = schoolToday(),
): TimetableSnapshot? {
    require(week in 0..1)
    val matching = snapshots.filter { it.selection == selection }
    val catalog = matching.maxByOrNull { it.fetchedAt } ?: return null
    val start = catalog.publishedWeekStarts(date).getOrNull(week) ?: return null
    return matching.filter { it.weekStart == start }.maxByOrNull { it.fetchedAt }
        ?.copy(publishedWeeks = catalog.publishedWeeks)
}
