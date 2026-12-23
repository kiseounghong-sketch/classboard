package app.classboard

import android.content.Context
import android.content.Intent
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSettings
import org.robolectric.shadows.ShadowWindowManagerImpl
import java.net.HttpURLConnection
import java.net.URL

/**
 * 칠판 서비스 전체 흐름을 에뮬레이터에 붙여서 확인한다:
 * 공지 수신 → 저장 → 긴급 띠 → "전달됨"·"켜짐" 신호 → 새 공지 실시간 반영 → 내리기.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BoardServiceTest {
    /** 화면 위에 덮어 띄운 창(긴급 띠)의 목록. */
    private fun overlayViews(wm: WindowManager): List<View> = Shadow.extract<ShadowWindowManagerImpl>(wm).views

    private val testUrl: String = System.getProperty("rtdbTestUrl") ?: ""

    private fun admin(method: String, path: String, body: String? = null): String {
        val n = RtdbClient.normalize(testUrl)
        val q = n.indexOf('?')
        val c = URL(n.substring(0, q) + "/" + path + ".json?" + n.substring(q + 1)).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.setRequestProperty("Authorization", "Bearer owner")
        if (body != null) {
            c.doOutput = true
            c.outputStream.use { it.write(body.toByteArray()) }
        }
        assertEquals(200, c.responseCode)
        return c.inputStream.bufferedReader().use { it.readText() }.also { c.disconnect() }
    }

    /** 조건이 될 때까지 메인 루퍼를 돌리며 기다린다. */
    private fun waitFor(what: String, timeoutMs: Long = 15_000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (cond()) return
            Thread.sleep(50)
        }
        throw AssertionError("기다렸지만 일어나지 않음: $what")
    }

    @Test fun fullFlow() {
        assumeTrue("에뮬레이터 주소가 없으면 건너뜀", testUrl.isNotBlank())
        TestNet.block()
        val ctx: Context = RuntimeEnvironment.getApplication()
        val prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        ShadowSettings.setCanDrawOverlays(true)
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager

        val code = "svc" + System.nanoTime()
        val base = "v2/classes/$code"
        val now = System.currentTimeMillis()
        val today = java.time.LocalDate.now(app.classboard.comcigan.SchoolZone)
        admin("PUT", "$base/name", "\"1학년 3반\"")
        admin("PUT", "$base/letters/l1", """{"text":"체험학습 동의서","date":"${today.plusDays(2)}"}""")
        admin("PUT", "v2/school/afterOff/$code", """{"date":"$today","name":"영어 회화"}""")
        admin("PUT", "$base/notices/n1", """{"text":"체육복 챙기기","urgent":false,"showAt":${now - 10_000},"expireAt":${now + 600_000}}""")
        admin("PUT", "$base/notices/old", """{"text":"오래된 긴급","urgent":true,"showAt":${now - 3_600_000},"expireAt":${now + 600_000},"bannerSec":60}""")

        prefs.dbUrl = testUrl
        prefs.classCode = code
        prefs.soundOn = false

        val controller = Robolectric.buildService(BoardService::class.java).create()
        controller.startCommand(0, 1)
        try {
            waitFor("기존 공지 수신") { Notices.parse(prefs.noticesJson).map { it.id }.toSet() == setOf("n1", "old") }
            assertTrue(prefs.connected)
            waitFor("반 이름 수신") { prefs.className == "1학년 3반" }
            waitFor("전달 확인 기록") { JSONObject(admin("GET", "v2/acks/$code").ifBlank { "{}" }.let { if (it == "null") "{}" else it }).length() == 2 }
            waitFor("켜짐 신호 기록") { admin("GET", "v2/presence/$code/seen").trim() != "null" }
            assertTrue(Math.abs(admin("GET", "v2/presence/$code/seen").trim().toLong() - System.currentTimeMillis()) < 60_000)
            assertEquals("\"${BuildConfigCompat.VERSION}\"", admin("GET", "v2/presence/$code/ver").trim())
            // 입력 페이지에서 넣은 반 자료와 학교 공통 자료도 받아 알림판에 넘긴다
            waitFor("학교 공통 자료 수신") { Cloud.afterOff(prefs, today) == listOf("영어 회화") }
            val data = BoardData.build(prefs, prefs.now())
            assertEquals("체험학습 동의서", data.getJSONArray("letters").getJSONObject(0).getString("text"))
            assertEquals("영어 회화", data.getJSONObject("after").getJSONArray("off").getString(0))
            assertEquals("1시간 전에 시작된 긴급 공지는 뒤늦게 띠를 띄우지 않음", 0, overlayViews(wm).size)

            // 선생님이 긴급 공지를 보냄 → 띠가 뜬다
            val sent = System.currentTimeMillis()
            admin("PUT", "$base/notices/urgent1", """{"text":"철수 교무실로","urgent":true,"showAt":${sent - 10_000},"expireAt":${sent + 600_000},"bannerSec":60}""")
            waitFor("긴급 띠 표시") { overlayViews(wm).size == 1 }
            println("긴급 공지를 보낸 뒤 띠가 뜨기까지 ${System.currentTimeMillis() - sent}ms")
            val box = overlayViews(wm)[0] as LinearLayout
            assertEquals(1, box.childCount)
            assertEquals("철수 교무실로", box.getChildAt(0).findViewById<TextView>(R.id.banner_text).text.toString())
            assertTrue("urgent1" in prefs.bannered)
            waitFor("새 공지의 전달 확인") { admin("GET", "v2/acks/$code/urgent1").trim() != "null" }

            // 같은 공지로 띠가 두 번 뜨지 않는다 (다른 공지가 바뀌어 다시 받아도)
            admin("PUT", "$base/notices/n2", """{"text":"청소 당번 확인","showAt":${sent - 10_000},"expireAt":${sent + 600_000}}""")
            waitFor("일반 공지 수신") { Notices.parse(prefs.noticesJson).any { it.id == "n2" } }
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(1, box.childCount)

            // 띠의 "확인"을 누르면 닫히고, 사람이 봤다는 표시가 기기와 서버에 남는다 (입력 페이지에 "확인 09:12"로 보인다)
            assertEquals("null", admin("GET", "v2/seen/$code/urgent1").trim())
            box.getChildAt(0).findViewById<android.view.View>(R.id.banner_close).performClick()
            assertEquals(0, overlayViews(wm).size)
            assertTrue("urgent1" in prefs.seen)
            waitFor("확인 기록") { admin("GET", "v2/seen/$code/urgent1").trim() != "null" }
            assertTrue(Math.abs(admin("GET", "v2/seen/$code/urgent1").trim().toLong() - System.currentTimeMillis()) < 60_000)
            waitFor("남긴 것은 할 일에서 빠짐") { prefs.seenTodo.isEmpty() }
            assertTrue(BoardData.build(prefs, prefs.now()).getJSONArray("notices").let { a -> List(a.length()) { a.getJSONObject(it) } }.first { it.getString("id") == "urgent1" }.getBoolean("seen"))

            // 선생님이 "내리기"(만료 시각을 지금으로) → 목록에서 빠진다
            admin("PUT", "$base/notices/n1/expireAt", "${System.currentTimeMillis() - 1}")
            waitFor("내린 공지가 빠짐") { Notices.active(Notices.parse(prefs.noticesJson), prefs.now()).none { it.id == "n1" } }
            assertEquals(listOf("urgent1", "old", "n2"), Notices.active(Notices.parse(prefs.noticesJson), prefs.now()).map { it.id })

            // 삭제 → 기기에서도 사라진다
            admin("DELETE", "$base/notices/urgent1")
            waitFor("삭제 반영") { Notices.parse(prefs.noticesJson).none { it.id == "urgent1" } }
            // 목록을 적은 바로 뒤에 표시를 정리하므로, 그 사이에 들여다보지 않게 기다린다
            waitFor("확인 표시 정리") { "urgent1" !in prefs.acked && "urgent1" !in prefs.seen }

            // 반을 바꾸면(설정 변경) 이전 반 공지는 지워지고 새 반 것을 받는다
            val code2 = code + "b"
            admin("PUT", "v2/classes/$code2/notices/z1", """{"text":"다른 반 공지","showAt":${now - 10_000},"expireAt":${now + 600_000}}""")
            prefs.clearClassData()
            prefs.classCode = code2
            controller.get().onStartCommand(Intent().setAction(BoardService.ACTION_RECONFIG), 0, 2)
            waitFor("새 반 공지 수신") { Notices.parse(prefs.noticesJson).map { it.id } == listOf("z1") }
            assertEquals("앞 반의 가정통신문은 남지 않는다", 0, Cloud.letters(prefs, today).size)
            admin("DELETE", "v2/classes/$code2")
        } finally {
            controller.destroy()
            for (path in listOf(base, "v2/acks/$code", "v2/seen/$code", "v2/presence/$code", "v2/school/afterOff/$code")) admin("DELETE", path)
        }
    }
}
