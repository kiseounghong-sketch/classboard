package app.classboard

import app.classboard.comcigan.SchoolZone
import java.time.Instant
import java.util.concurrent.locks.ReentrantLock

/**
 * 나이스에서 받는 것(급식 학교 찾기, 오늘 급식, 학사일정)을 차례로 받고, 이어서 날씨(Weather)도 받는다.
 * 칠판 서비스가 때맞춰 부르고, 설정 화면의 "지금 다시 받기"와 알림판 화면을 열 때도 부른다.
 * 그래서 칠판이 서비스를 꺼 버려도 앱을 열면 받는다.
 */
object NeisSync {
    private val lock = ReentrantLock()

    val busy: Boolean get() = lock.isLocked

    /** 지금 받을 때가 된 것이 있는지. */
    fun due(prefs: Prefs, now: Long = prefs.now()): Boolean =
        Meals.resolveDue(prefs, Timetable.selection(prefs)?.school, now) || Meals.refreshDue(prefs, now) || Schedule.refreshDue(prefs, now) ||
            Weather.due(prefs, now)

    /**
     * 받을 때가 된 것을 차례로 받는다(force 면 때를 기다리지 않고 모두). 네트워크를 쓰므로 화면 스레드에서 부르지 않는다.
     * 다른 곳에서 이미 받는 중이면 아무것도 하지 않고 false.
     */
    fun sync(prefs: Prefs, force: Boolean = false): Boolean {
        if (!lock.tryLock()) return false
        try {
            Seed.applyOnce(prefs)
            val now = prefs.now() // 칠판 시계가 틀렸어도 오늘 날짜를 바로 알도록, 고친 시각을 쓴다

            // 학교를 정하지 않았으면 컴시간에서 고른 학교 이름으로 나이스에서 찾는다
            val comci = Timetable.selection(prefs)?.school
            if (comci != null && (Meals.resolveDue(prefs, comci, now) || (force && Meals.school(prefs) == null))) {
                prefs.mealSchoolTriedAt = now
                try {
                    val hit = Meals.pick(Meals.searchSchools(comci.name, comci.region), comci)
                    prefs.mealSchoolError = ""
                    // 찾는 사이에 사람이 직접 골랐으면 그대로 둔다
                    if (hit != null && Meals.school(prefs)?.fromComci != Meals.MANUAL) Meals.saveSchool(prefs, hit)
                } catch (e: Exception) {
                    prefs.mealSchoolError = describe(e)
                }
            }

            val school = Meals.school(prefs) ?: return true
            val today = Instant.ofEpochMilli(now).atZone(SchoolZone).toLocalDate()
            if (force || Meals.refreshDue(prefs, now)) {
                prefs.mealsTriedAt = now
                try {
                    val day = Meals.fetch(school, today)
                    if (Meals.school(prefs) == school) Meals.save(prefs, day)
                    // 급식 판에서 넘겨 볼 다음 급식일: 오늘 급식이 있는 날에만 알아본다 (급식이 없는 날에는 판이 보이지 않는다)
                    if (!day.empty) {
                        val next = Meals.fetchNext(school, today)
                        if (Meals.school(prefs) == school) Meals.saveNext(prefs, today, next)
                    }
                } catch (e: Exception) {
                    prefs.mealsError = describe(e)
                }
            }
            if (Meals.school(prefs) == school && (force || Schedule.refreshDue(prefs, now))) {
                prefs.scheduleTriedAt = now
                try {
                    val got = Schedule.fetch(school, today, today.plusDays(Schedule.HORIZON_DAYS))
                    if (Meals.school(prefs) == school) Schedule.save(prefs, got)
                } catch (e: Exception) {
                    prefs.scheduleError = describe(e)
                }
            }
            // 날씨(눈 오는 날 테마): 받을 때를 스스로 가리고, 받지 못한 까닭도 스스로 적는다
            if (Meals.school(prefs) == school) Weather.sync(prefs, now, force)
            return true
        } finally {
            lock.unlock()
        }
    }

    /**
     * 설정 화면에 보일 "받지 못한 까닭". 우리가 낸 오류("나이스: …", "날씨: …")는 그대로,
     * 접속 단계의 오류는 무엇이 문제인지 알 수 있게 풀어 쓰고 원래 오류 이름을 붙인다(사진으로 받아 원인을 찾기 위해).
     * who 는 받으려던 곳의 이름이다("나이스", "날씨").
     */
    fun describe(e: Throwable, who: String = "나이스"): String {
        val raw = e.message.orEmpty()
        val name = e.javaClass.simpleName
        val server = if (who == "나이스") "나이스" else "$who 서버"
        val text = when {
            e is java.net.UnknownHostException -> "$server 주소를 찾지 못했습니다. 칠판의 인터넷 연결을 확인해 주세요 ($name)"
            e is javax.net.ssl.SSLException -> "보안 연결(인증서) 문제로 ${server}에 접속하지 못했습니다 ($name: $raw)"
            e is java.net.SocketTimeoutException -> "${if (who == "나이스") "나이스가" else "$who 서버가"} 응답하지 않습니다 ($name)"
            e is java.net.ConnectException || e is java.net.SocketException -> "${server}에 연결하지 못했습니다 ($name: $raw)"
            raw.startsWith("나이스") || raw.startsWith("날씨") -> raw
            raw.isBlank() -> "${server}에서 받지 못했습니다 ($name)"
            else -> "$raw ($name)"
        }
        return text.take(200)
    }
}
