package app.classboard

import java.time.LocalDate

/**
 * 머리줄 D-day 에 함께 보일 기념일. 알림판 화면(board.html 의 ANNIV, LUNAR)과 같은 날들이다.
 * 두 주 안으로 다가온 것 가운데 가장 가까운 하나만 보인다. 테마가 걸린 날(크리스마스, 새해, 스승의 날…)도 여기서 센다.
 * 음력 명절은 해마다 날이 달라서 날짜표로 둔다(2045년까지. 그 뒤에는 양력 기념일만 센다).
 */
object Anniversaries {
    /** alt: 학사일정에 흔히 적히는 다른 이름. 선생님이 같은 날을 이미 D-day 로 넣었는지 볼 때 쓴다. */
    class Day(val name: String, val date: LocalDate, val alt: String? = null)

    const val DAYS = 14L

    private class Fixed(val month: Int, val day: Int, val name: String, val alt: String? = null)

    private val SOLAR = listOf(
        Fixed(1, 1, "새해 첫날", "신정"), Fixed(3, 1, "삼일절"), Fixed(5, 5, "어린이날"), Fixed(5, 8, "어버이날"), Fixed(5, 15, "스승의 날"),
        Fixed(6, 6, "현충일"), Fixed(7, 17, "제헌절"), Fixed(8, 15, "광복절"), Fixed(10, 3, "개천절"), Fixed(10, 9, "한글날"),
        Fixed(10, 25, "독도의 날"), Fixed(12, 25, "크리스마스", "성탄"),
    )

    private fun days(name: String, alt: String?, dates: String) = dates.split(' ').map { Day(name, LocalDate.parse(it), alt) }

    private val LUNAR: List<Day> =
        days("설날", null, "2026-02-17 2027-02-07 2028-01-27 2029-02-13 2030-02-03 2031-01-23 2032-02-11 2033-01-31 2034-02-19 2035-02-08 " +
            "2036-01-28 2037-02-15 2038-02-04 2039-01-24 2040-02-12 2041-02-01 2042-01-22 2043-02-10 2044-01-30 2045-02-17") +
        days("부처님 오신 날", "석가탄신", "2026-05-24 2027-05-13 2028-05-02 2029-05-20 2030-05-09 2031-05-28 2032-05-16 2033-05-06 2034-05-25 2035-05-15 " +
            "2036-05-03 2037-05-22 2038-05-11 2039-04-30 2040-05-18 2041-05-07 2042-05-26 2043-05-16 2044-05-05 2045-05-24") +
        days("추석", null, "2026-09-25 2027-09-15 2028-10-03 2029-09-22 2030-09-12 2031-10-01 2032-09-19 2033-09-08 2034-09-27 2035-09-16 " +
            "2036-10-04 2037-09-24 2038-09-13 2039-10-02 2040-09-21 2041-09-10 2042-09-28 2043-09-17 2044-10-05 2045-09-25")

    /** 오늘부터 두 주 안의 기념일. 가까운 것부터, 같은 날이면 양력 기념일 먼저. */
    fun within(today: LocalDate): List<Day> {
        val last = today.plusDays(DAYS)
        val solar = (today.year..last.year).flatMap { y -> SOLAR.map { Day(it.name, LocalDate.of(y, it.month, it.day), it.alt) } }
        return (solar + LUNAR).filter { it.date in today..last }.sortedBy { it.date }
    }

    /** 가장 가까운 기념일 하나. 이미 같은 날이 같은 이름(또는 다른 이름)으로 D-day 에 들어 있으면 그것은 건너뛴다. */
    fun near(today: LocalDate, taken: List<Pair<String, LocalDate>> = emptyList()): Day? = within(today).firstOrNull { a ->
        taken.none { (name, day) -> day == a.date && (name.contains(a.name) || a.name.contains(name) || (a.alt != null && name.contains(a.alt))) }
    }
}
