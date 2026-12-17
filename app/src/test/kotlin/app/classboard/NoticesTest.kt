package app.classboard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class NoticesTest {
    private val kst = TimeZone.getTimeZone("Asia/Seoul")
    private fun at(y: Int, m: Int, d: Int, h: Int, min: Int = 0): Long =
        Calendar.getInstance(kst).apply { clear(); set(y, m - 1, d, h, min, 0) }.timeInMillis

    private val now = at(2026, 12, 3, 10)

    private val json = """
        {
          "a": {"text": "체육복 챙기기", "showAt": ${now - 60_000}, "expireAt": ${now + 3_600_000}},
          "b": {"text": "철수 교무실로", "urgent": true, "showAt": ${now - 5_000}, "expireAt": ${now + 3_600_000}, "bannerSec": 60},
          "c": {"text": "종례 때 뜨는 공지", "showAt": ${now + 3_600_000}, "expireAt": ${now + 7_200_000}},
          "d": {"text": "이미 끝난 공지", "showAt": ${now - 7_200_000}, "expireAt": ${now - 1}},
          "e": {"text": "  ", "showAt": 0},
          "f": {"text": "수행평가 제출", "showAt": ${now - 120_000}, "expireAt": 0, "due": "2026-12-05"},
          "g": "깨진 값"
        }
    """.trimIndent()

    @Test fun parse_skipsBrokenItems() {
        val ids = Notices.parse(json).map { it.id }.sorted()
        assertEquals(listOf("a", "b", "c", "d", "f"), ids)
        assertEquals(emptyList<Notice>(), Notices.parse("null"))
        assertEquals(emptyList<Notice>(), Notices.parse(""))
        assertEquals(emptyList<Notice>(), Notices.parse("not json"))
    }

    @Test fun parse_readsThePoster_andIgnoresABrokenOne() {
        val json = """{"a":{"text":"포스터","poster":{"id":"-Nabc_123","w":1200,"h":1697}},
            "b":{"text":"번호가 이상함","poster":{"id":"../x","w":10,"h":10}},
            "c":{"text":"크기가 없음","poster":{"id":"abcd1234","w":0,"h":5}},
            "d":{"text":"글만"}}"""
        val byId = Notices.parse(json).associateBy { it.id }
        assertEquals(Poster("-Nabc_123", 1200, 1697), byId.getValue("a").poster)
        assertNull(byId.getValue("b").poster)
        assertNull(byId.getValue("c").poster)
        assertNull(byId.getValue("d").poster)
    }

    @Test fun noticeSentToAllClasses_isAnOrdinaryNotice() {
        // 입력 페이지에서 "모든 반"으로 보낸 공지에는 all 이 붙는다. 칠판은 여느 공지처럼 보여 주고, 긴급이면 띠도 띄운다
        val n = Notices.parse("""{"-Pall0000000000000001":{"text":"오늘 6교시 뒤 전체 조회","urgent":true,"bannerSec":300,"showAt":1,"expireAt":${now + 60_000},"createdAt":1,"all":true}}""").single()
        assertEquals("오늘 6교시 뒤 전체 조회", n.text)
        assertEquals(true, n.urgent)
        assertEquals(300, n.bannerSec)
        assertEquals(listOf(n), Notices.active(listOf(n), now))
    }

    @Test fun active_hidesScheduledAndExpired_urgentFirstThenNewest() {
        val ids = Notices.active(Notices.parse(json), now).map { it.id }
        assertEquals(listOf("b", "a", "f"), ids)
    }

    @Test fun order_newOnesFirst_thenTheOrderTheTeacherSet() {
        // 입력 페이지에서 ↑↓로 차례를 정한 공지는 정한 차례대로, 그 뒤에 새로 온 공지는 맨 위에 (긴급 먼저, 최신순)
        val json = """{
            "x": {"text": "셋째로 정함", "showAt": ${now - 9_000}, "expireAt": 0, "order": 3},
            "y": {"text": "첫째로 정함", "showAt": ${now - 8_000}, "expireAt": 0, "order": 1},
            "z": {"text": "둘째로 정함 (긴급이어도 정한 차례)", "urgent": true, "showAt": ${now - 7_000}, "expireAt": 0, "order": 2},
            "n": {"text": "새로 온 공지", "showAt": ${now - 1_000}, "expireAt": 0},
            "u": {"text": "새로 온 긴급", "urgent": true, "showAt": ${now - 2_000}, "expireAt": 0},
            "o": {"text": "차례가 숫자가 아님", "showAt": ${now - 500}, "expireAt": 0, "order": "첫째"}
        }"""
        assertEquals(listOf("u", "o", "n", "y", "z", "x"), Notices.active(Notices.parse(json), now).map { it.id })
    }

    @Test fun parse_readsSenderDatePeriod_andPassesSimpleExtrasThrough() {
        val n = Notices.parse("""{"a":{"text":"한글타자챔피언십","showAt":1,"expireAt":0,"by":"  사회쌤 ","date":"2026-12-28","period":1,
            "order":2,"tag":"행사","count":3,"flag":true,"obj":{"x":1},"bad key":"x","long":"${"가".repeat(301)}"}}""").single()
        assertEquals("사회쌤", n.by)
        assertEquals("2026-12-28", n.date)
        assertEquals(1, n.period)
        assertEquals(2.0, n.order!!, 0.0)
        assertEquals("행사", n.extra["tag"])
        assertEquals(3, n.extra["count"])
        assertEquals(true, n.extra["flag"])
        assertFalse(n.extra.containsKey("obj")) // 묶음은 넘기지 않는다
        assertFalse(n.extra.containsKey("bad key"))
        assertFalse(n.extra.containsKey("long"))

        val bad = Notices.parse("""{"a":{"text":"x","showAt":1,"expireAt":0,"date":"12월 28일","period":11}}""").single()
        assertEquals("", bad.date)
        assertEquals(0, bad.period)
        assertNull(bad.order)
    }

    @Test fun whenLabel_followsTheDay() {
        val today = java.time.LocalDate.of(2026, 12, 3)
        assertEquals("12월 28일 1교시", Notices.whenLabel("2026-12-28", 1, today, null))
        assertEquals("12월 28일", Notices.whenLabel("2026-12-28", 0, today, null))
        assertEquals("1월 2일 3교시", Notices.whenLabel("2027-01-02", 3, today, null))
        assertEquals("내일 1교시", Notices.whenLabel("2026-12-04", 1, today, 1))
        assertEquals("내일", Notices.whenLabel("2026-12-04", 0, today, null))
        assertEquals("오늘 1교시", Notices.whenLabel("2026-12-03", 1, today, null))
        assertEquals("오늘 1교시", Notices.whenLabel("2026-12-03", 1, today, 2)) // 2교시 중에는 다시 "오늘 1교시"
        assertEquals("지금!", Notices.whenLabel("2026-12-03", 1, today, 1))
        assertEquals("오늘", Notices.whenLabel("2026-12-03", 0, today, 1)) // 교시가 없으면 "지금!"이 되지 않는다
        assertNull(Notices.whenLabel("", 1, today, null))
        assertNull(Notices.whenLabel("내일", 1, today, null))

        val n = Notices.parse("""{"a":{"text":"한글타자챔피언십 https://example.com/x","showAt":1,"expireAt":0,"date":"2026-12-04","period":1}}""").single()
        assertEquals("내일 1교시 한글타자챔피언십", Notices.shown(n, today))
        assertEquals("글만", Notices.shown(n.copy(text = "글만", date = ""), today))
    }

    @Test fun later_listsWhatShowsUpInTheNextDays() {
        val json = """{
            "soon": {"text": "내일 아침에 뜸", "showAt": ${now + 20 * 3_600_000L}, "expireAt": ${now + 30 * 3_600_000L}},
            "sooner": {"text": "한 시간 뒤에 뜸", "showAt": ${now + 3_600_000}, "expireAt": 0},
            "far": {"text": "보름 뒤", "showAt": ${now + 15 * 86_400_000L}, "expireAt": 0},
            "now": {"text": "지금 보임", "showAt": ${now - 1}, "expireAt": 0},
            "broken": {"text": "뜨기 전에 내려감", "showAt": ${now + 3_600_000}, "expireAt": ${now + 1_000}}
        }"""
        assertEquals(listOf("sooner", "soon"), Notices.later(Notices.parse(json), now).map { it.id })
    }

    @Test fun scheduledNoticeAppearsAtItsTime_andLeavesAtExpiry() {
        val all = Notices.parse(json)
        assertTrue(Notices.active(all, now + 3_600_000).any { it.id == "c" })
        assertFalse(Notices.active(all, now + 3_600_000).any { it.id == "a" })
        assertFalse(Notices.active(all, now + 7_200_000).any { it.id == "c" })
    }

    @Test fun banner_onlyForFreshUrgentNotices() {
        val all = Notices.parse(json).associateBy { it.id }
        assertTrue(Notices.shouldBanner(all.getValue("b"), now))
        assertFalse(Notices.shouldBanner(all.getValue("a"), now))
        // 긴급이어도 시작한 지 30분이 넘었으면 뒤늦게 띠를 띄우지 않는다.
        assertFalse(Notices.shouldBanner(all.getValue("b"), now + 31 * 60_000))
        // 예약된 긴급 공지는 시각이 되기 전에는 띄우지 않는다.
        val later = all.getValue("b").copy(showAt = now + 60_000)
        assertFalse(Notices.shouldBanner(later, now))
        assertTrue(Notices.shouldBanner(later, now + 60_000))
    }

    @Test fun link_takesTheFirstAddressOutOfTheText() {
        // 알림판 화면(board.html 의 linkOf)과 같은 규칙이어야 한다
        assertEquals("https://example.com/a?b=1" to "만족도 조사", Notices.link("만족도 조사 https://example.com/a?b=1"))
        assertEquals("http://example.com/x" to "설문 오늘까지", Notices.link("설문 http://example.com/x 오늘까지"))
        assertEquals("https://example.com/x" to "설문 ( )", Notices.link("설문 (https://example.com/x)")) // 닫는 괄호는 주소가 아니다
        assertEquals("https://example.com/x", Notices.link("설문 https://example.com/x.")!!.first) // 문장 끝 마침표는 주소가 아니다
        assertEquals("설문 .", Notices.link("설문 https://example.com/x.")!!.second)
        assertEquals("HTTPS://Example.com/A", Notices.link("HTTPS://Example.com/A 대문자")!!.first)
        // 한글이 붙어 있어도 주소는 영문·숫자·기호까지다
        assertEquals("https://example.com/x?a=1" to "설문( )에 참여", Notices.link("설문(https://example.com/x?a=1)에 참여"))
        assertEquals("https://example.com/x" to "로 접속", Notices.link("https://example.com/x로 접속"))
        assertEquals("https://example.com/%EA%B0%80" to "가 나", Notices.link("가 https://example.com/%EA%B0%80 나"))
        assertEquals("example.com", Notices.link("https://example.com/only")!!.second) // 주소뿐이면 사이트 이름
        assertEquals("첫째 둘째 https://b.example/2", Notices.link("첫째 https://a.example/1 둘째 https://b.example/2")!!.second)
        assertNull(Notices.link("체육복 챙기기"))
        assertNull(Notices.link("www.example.com 은 주소로 보지 않는다"))
        assertNull(Notices.link("깨진 주소 https://"))
        assertEquals("체육복 챙기기", Notices.plain("체육복 챙기기"))
        assertEquals("만족도 조사", Notices.plain("만족도 조사 https://example.com/a"))
    }

    @Test fun dday() {
        assertEquals("D-2", Notices.dday("2026-12-05", now, kst))
        assertEquals("D-DAY", Notices.dday("2026-12-03", now, kst))
        assertEquals("D-DAY", Notices.dday("2026-12-03", at(2026, 12, 3, 23, 59), kst))
        assertEquals("D-1", Notices.dday("2026-12-04", at(2026, 12, 3, 23, 59), kst))
        assertEquals("D-29", Notices.dday("2027-01-01", now, kst))
        assertEquals("마감 지남", Notices.dday("2026-12-02", now, kst))
        assertNull(Notices.dday("", now, kst))
        assertNull(Notices.dday("내일", now, kst))
    }

    @Test fun signature_changesWhenDdayRollsOver() {
        val list = Notices.active(Notices.parse(json), now)
        val today = Notices.signature(list, now)
        assertEquals(today, Notices.signature(list, now + 60_000))
        // 하루가 지나면 D-2 가 D-1 로 바뀌므로 다시 그려야 한다 (기기 시간대와 무관하게 24시간 뒤로 확인).
        assertFalse(today == Notices.signature(list, now + 86_400_000))
    }

    @Test fun normalizeUrl() {
        assertEquals("https://x-default-rtdb.firebaseio.com", RtdbClient.normalize(" x-default-rtdb.firebaseio.com/ "))
        assertEquals("https://x.firebasedatabase.app", RtdbClient.normalize("https://x.firebasedatabase.app//"))
        assertEquals("http://127.0.0.1:9000?ns=demo", RtdbClient.normalize("http://127.0.0.1:9000/?ns=demo"))
        assertEquals("", RtdbClient.normalize("   "))
    }
}
