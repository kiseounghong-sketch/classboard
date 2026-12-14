// 출처: mchany/comcigan-neo core/comcigan (ComciganClient.kt), MIT 라이선스.
// 조회 순서와 재시도 규칙은 원본 그대로이고, 통신만 바꿨다:
// OkHttp·코루틴 대신 안드로이드 기본 HttpURLConnection 으로, 부른 스레드에서 바로 읽는다.
// (화면 스레드에서 부르면 안 된다. 따로 만든 스레드에서 부를 것.)
package app.classboard.comcigan

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.Charset
import java.time.DayOfWeek
import java.time.LocalDate

class ComciganRequestRejected : IOException("자료 조회 요청이 거부됐어요. (403)")
class ComciganRateLimited : IOException("조회 요청이 너무 많아요. 잠시 후 다시 시도해 주세요. (429)")
class ComciganHttpException(val statusCode: Int) : IOException("서버 연결에 실패했어요. ($statusCode)")
class ComciganResponseException(message: String) : IOException(message)

class ComciganClient internal constructor(
    private val baseUrl: String, private val today: () -> LocalDate = ::schoolToday,
) {
    constructor() : this("http://comci.net:4082")

    private val lock = Any()
    private var cachedCodes: Pair<Long, ServiceCodes>? = null

    /** 서비스 페이지나 조회 요청을 보내고, 지정한 문자셋으로 응답을 읽는다. */
    private fun execute(lookup: ComciganRequest, charset: Charset, token: HourRequestToken? = null): String {
        val c = URL(baseUrl + lookup.path).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 20_000
            c.instanceFollowRedirects = false
            c.useCaches = false
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) ClassBoard")
            token?.let { c.setRequestProperty("X-Hour-Token", it.headerValue()) }
            lookup.body?.let { body ->
                val bytes = body.toByteArray(Charsets.UTF_8)
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "text/plain; charset=UTF-8")
                c.setFixedLengthStreamingMode(bytes.size)
                c.outputStream.use { it.write(bytes) }
            }
            val code = c.responseCode
            if (code == 403) throw ComciganRequestRejected()
            if (code == 429) throw ComciganRateLimited()
            if (code !in 200..299) throw ComciganHttpException(code)
            val out = ByteArrayOutputStream()
            c.inputStream.use { input ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > 16 * 1024 * 1024) throw ComciganResponseException("서버 응답이 너무 커요.")
                }
            }
            return String(out.toByteArray(), charset)
        } finally {
            c.disconnect()
        }
    }

    /** 서비스 코드를 읽거나, 한 시간 안에 읽어 둔 것을 돌려준다. */
    private fun codes(): ServiceCodes = synchronized(lock) {
        cachedCodes?.takeIf { System.currentTimeMillis() - it.first < 3_600_000 }?.second
            ?: ComciganParser.serviceCodes(execute(ComciganRequest("/st"), Charset.forName("MS949"))).also {
                cachedCodes = System.currentTimeMillis() to it
            }
    }

    private fun <T> withCodes(block: (ServiceCodes) -> T): T {
        repeat(2) { attempt ->
            val current = codes()
            try { return block(current) }
            catch (e: Exception) {
                if (e !is StructureChanged && e !is ComciganRequestRejected && e !is TimetablePeriodChanged) throw e
                // Re-read a rotated page or rejected/expired credential at most once. Never retry 429.
                synchronized(lock) { if (cachedCodes?.second == current) cachedCodes = null }
                if (attempt == 1) throw e
            }
        }
        error("Unreachable retry state")
    }

    /** 검색어에 맞는 학교 목록. */
    fun searchSchools(query: String): List<School> {
        require(query.trim().length >= 2) { "학교 이름을 두 글자 이상 입력해 주세요." }
        return withCodes { codes ->
            ComciganParser.schools(execute(codes.searchRequest(query.trim()), Charsets.UTF_8, codes.requestToken), codes)
        }
    }

    /** 고른 학급의 한 주 시간표. week 0 은 이번 주(게시된 첫 주), 1 은 그다음 주. */
    fun fetch(selection: ClassSelection, week: Int): TimetableSnapshot {
        require(week in 0..1)
        return withCodes { codes ->
            val date = today()
            fun read(request: Int) = ComciganParser.timetable(
                execute(codes.timetableRequest(selection.school.code, request), Charsets.UTF_8, codes.requestToken),
                codes, selection, System.currentTimeMillis())
            // Request 1 is the official school's initial load. Discover its date/selector catalog afresh.
            val initial = read(1)
            val result = if (initial.publishedWeeks.isEmpty()) {
                readObservedPeriod(initial, week, date, ::read)
            } else {
                readPublishedPeriod(initial, week, date, ::read)
            }
            if (today() != date) throw TimetablePeriodChanged()
            result
        }
    }

    private fun readPublishedPeriod(
        initial: TimetableSnapshot, week: Int, date: LocalDate, read: (Int) -> TimetableSnapshot,
    ): TimetableSnapshot {
        val start = initial.publishedWeekStarts(date).getOrNull(week)
            ?: throw TimetableUnavailable(UnpublishedEvidence.CATALOG_ABSENT)
        val period = initial.publishedWeeks.single { it.start == start }
        val result = if (period.request == 1) initial else read(period.request)
        if (result.weekStart != period.start) throw TimetablePeriodChanged()
        if (result.publishedWeeks.isEmpty()) return result.copy(publishedWeeks = initial.publishedWeeks)
        if (period !in result.publishedWeeks || !result.matchesPublishedWeek(week, date)) {
            throw TimetablePeriodChanged()
        }
        return result
    }

    private fun readObservedPeriod(
        initial: TimetableSnapshot, week: Int, date: LocalDate, read: (Int) -> TimetableSnapshot,
    ): TimetableSnapshot {
        val firstStart = LocalDate.parse(initial.weekStart)
        if (firstStart.dayOfWeek != DayOfWeek.MONDAY || firstStart < weekStart(date)) {
            throw TimetablePeriodChanged()
        }
        val first = PublishedTimetableWeek(1, initial.weekStart)
        // The newest snapshot supplies both cache slots. Preserve the second slot when it can be verified.
        val second = try {
            readObservedSecondPeriod(first, date, read)
        } catch (error: Exception) {
            if (week == 1 || (error !is IOException && error !is TimetableUnavailable &&
                    error !is StructureChanged && error !is TimetablePeriodChanged)) {
                throw error
            }
            return initial.copy(publishedWeeks = listOf(first))
        }
        return if (week == 1) second else initial.copy(publishedWeeks = second.publishedWeeks)
    }

    private fun readObservedSecondPeriod(
        first: PublishedTimetableWeek, date: LocalDate, read: (Int) -> TimetableSnapshot,
    ): TimetableSnapshot {
        val result = read(2)
        val secondStart = LocalDate.parse(result.weekStart)
        if (secondStart.dayOfWeek != DayOfWeek.MONDAY || secondStart <= LocalDate.parse(first.start)) {
            throw TimetablePeriodChanged()
        }
        val observed = listOf(first, PublishedTimetableWeek(2, result.weekStart))
        if (result.publishedWeeks.isEmpty()) return result.copy(publishedWeeks = observed)
        if (!result.publishedWeeks.containsAll(observed) || result.publishedWeekStarts(date) != observed.map { it.start }) {
            throw TimetablePeriodChanged()
        }
        return result
    }
}
