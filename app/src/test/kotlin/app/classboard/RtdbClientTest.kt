package app.classboard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * 파이어베이스 에뮬레이터에 실제로 붙어서 칠판 쪽 통신을 확인한다.
 * 에뮬레이터가 떠 있을 때만 실행: gradle test -PrtdbTestUrl="http://127.0.0.1:9000/?ns=demo-classboard-default-rtdb"
 */
class RtdbClientTest {
    private val testUrl: String = System.getProperty("rtdbTestUrl") ?: ""

    /** 선생님(관리자) 역할로 쓰기: 에뮬레이터의 owner 토큰은 규칙을 건너뛴다. */
    private fun admin(method: String, path: String, body: String? = null): Int {
        val n = RtdbClient.normalize(testUrl)
        val q = n.indexOf('?')
        val c = URL(n.substring(0, q) + "/" + path + ".json?" + n.substring(q + 1)).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.setRequestProperty("Authorization", "Bearer owner")
        if (body != null) {
            c.doOutput = true
            c.outputStream.use { it.write(body.toByteArray()) }
        }
        return c.responseCode.also { c.disconnect() }
    }

    @Test fun boardReceivesNoticesInRealtime_andReportsBack() {
        assumeTrue("에뮬레이터 주소가 없으면 건너뜀", testUrl.isNotBlank())
        val code = "it" + System.nanoTime()
        val base = "v2/classes/$code"
        val now = System.currentTimeMillis()
        assertEquals(200, admin("PUT", "$base/name", "\"1학년 3반\""))
        assertEquals(200, admin("PUT", "$base/notices/first", """{"text":"처음부터 있던 공지","showAt":${now - 1000},"expireAt":${now + 60000}}"""))

        val client = RtdbClient(testUrl)
        val snapshots = CopyOnWriteArrayList<String>()
        val opened = CountDownLatch(1)
        val gotFirst = CountDownLatch(1)
        val gotSecond = CountDownLatch(1)
        val gotDelete = CountDownLatch(1)

        val t = Thread {
            try {
                client.stream(
                    "$base/notices",
                    onOpen = { opened.countDown() },
                    onEvent = { event, path, data ->
                        // BoardService 와 같은 방식: 통째로 온 것만 그대로 쓰고, 나머지는 다시 읽는다.
                        val json = if (event == "put" && path == "/") data else client.get("$base/notices").body
                        snapshots.add(json)
                        val ids = Notices.parse(json).map { it.id }.toSet()
                        if (ids == setOf("first")) { if (gotSecond.count == 1L) gotFirst.countDown() else gotDelete.countDown() }
                        if (ids == setOf("first", "second")) gotSecond.countDown()
                    },
                )
            } catch (_: Exception) {
            }
        }
        t.start()

        assertTrue("스트림 연결", opened.await(10, TimeUnit.SECONDS))
        assertTrue("연결하자마자 기존 공지를 받아야 함", gotFirst.await(10, TimeUnit.SECONDS))

        val sent = System.currentTimeMillis()
        assertEquals(200, admin("PUT", "$base/notices/second", """{"text":"철수 교무실로","urgent":true,"showAt":${now - 1000},"expireAt":${now + 60000},"bannerSec":60}"""))
        assertTrue("새 공지가 실시간으로 와야 함", gotSecond.await(10, TimeUnit.SECONDS))
        println("새 공지 도착까지 ${System.currentTimeMillis() - sent}ms")

        val active = Notices.active(Notices.parse(snapshots.last()), now)
        assertEquals(listOf("second", "first"), active.map { it.id })
        assertTrue(Notices.shouldBanner(active[0], now))

        assertEquals(200, admin("DELETE", "$base/notices/second"))
        assertTrue("공지 삭제도 실시간으로 와야 함", gotDelete.await(10, TimeUnit.SECONDS))

        // 칠판이 보내는 신호들 (로그인 없이, 규칙 통과)
        val hb = client.put("v2/presence/$code", """{"seen":{".sv":"timestamp"},"ver":"2.2"}""")
        assertEquals(200, hb.code)
        val seen = org.json.JSONObject(hb.body).getLong("seen")
        assertTrue("켜짐 신호의 응답으로 서버 시각을 받아야 함", Math.abs(seen - System.currentTimeMillis()) < 60_000)
        assertEquals(200, client.put("v2/acks/$code/first", """{".sv":"timestamp"}""").code)
        assertEquals("두 번째 전달 확인은 거부", 401, client.put("v2/acks/$code/first", """{".sv":"timestamp"}""").code)
        assertEquals("없는 공지의 전달 확인은 거부", 401, client.put("v2/acks/$code/nope", """{".sv":"timestamp"}""").code)
        // 긴급 공지 "확인": 긴급 공지에만, 한 번만
        assertEquals(200, admin("PUT", "$base/notices/urgent", """{"text":"영희 교무실로","urgent":true,"showAt":${now - 1000},"expireAt":${now + 60000},"bannerSec":60}"""))
        assertEquals(200, client.put("v2/seen/$code/urgent", """{".sv":"timestamp"}""").code)
        assertEquals("두 번째 확인은 거부", 401, client.put("v2/seen/$code/urgent", """{".sv":"timestamp"}""").code)
        assertEquals("긴급이 아닌 공지의 확인은 거부", 401, client.put("v2/seen/$code/first", """{".sv":"timestamp"}""").code)
        assertEquals("칠판은 확인 기록을 읽을 수 없음", 401, client.get("v2/seen/$code").code)
        assertEquals("없는 반의 켜짐 신호는 거부", 401, client.put("v2/presence/${code}x", """{"seen":{".sv":"timestamp"},"ver":"2.2"}""").code)
        assertEquals("칠판은 반 목록을 읽을 수 없음", 401, client.get("v2/classes").code)
        assertEquals("학교 공통 자료는 로그인 없이 읽는다", 200, client.get("v2/school").code)
        assertEquals("칠판은 학교 공통 자료를 쓸 수 없음", 401, client.put("v2/school/day", """{"date":"2026-12-14","mode":"short"}""").code)
        assertEquals("칠판은 공지를 쓸 수 없음", 401, client.put("$base/notices/x", """{"text":"x","showAt":1,"expireAt":2}""").code)

        client.cancelStream()
        t.join(5000)
        assertTrue("스트림을 끊으면 스레드가 끝나야 함", !t.isAlive)
        for (path in listOf(base, "v2/acks/$code", "v2/seen/$code", "v2/presence/$code")) admin("DELETE", path)
    }
}
