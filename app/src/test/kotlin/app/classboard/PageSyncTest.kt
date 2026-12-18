package app.classboard

import android.content.Context
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException

/** 알림판 화면을 인터넷에서 새로 받는 것(PageSync): 받아도 되는 화면만 쓰고, 아니면 앱에 든 화면을 그대로 쓰는지. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PageSyncTest {
    private lateinit var ctx: Context
    private lateinit var prefs: Prefs

    /** 게시되는 화면 파일 그대로 (저장소의 board/board.html). */
    private val published: String = File(System.getProperty("boardPageSrc")!!).readText(Charsets.UTF_8)

    /** 내용이 조금 다른 새 화면. */
    private fun newer(mark: String = "새 화면") = published.replace("</html>", "<!-- $mark -->\n</html>")

    private val later get() = System.currentTimeMillis() + 60_000

    private fun serve(body: String, modified: Long = later, etag: String = "\"e1\"", seen: MutableList<String?>? = null): (String, String?) -> PageSync.Fetched =
        { _, tag -> seen?.add(tag); PageSync.Fetched(200, body.toByteArray(Charsets.UTF_8), etag, modified) }

    @Before fun setUp() {
        TestNet.block()
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        PageSync.file(ctx).delete()
    }

    @After fun tearDown() = TestNet.block()

    @Test fun convert_isWhatTheBuildDoesToTheBundledPage() {
        val bundled = ctx.assets.open("board.html").bufferedReader(Charsets.UTF_8).use { it.readText() }
        assertEquals("칠판이 받아서 바꾼 화면은 앱에 넣을 때 바꾼 화면과 같아야 한다", bundled, PageSync.convert(published))
        assertFalse("바꾼 뒤에는 cqw 가 남지 않는다", Regex("""\dcqw""").containsMatchIn(PageSync.convert(published)))
        assertTrue(PageSync.builtAt(ctx) in 1 until Long.MAX_VALUE)
    }

    @Test fun problem_acceptsOnlyTheBoardPageThisAppCanShow() {
        assertNull("게시되는 화면은 그대로 받아 쓸 수 있다", PageSync.problem(published.toByteArray()))
        assertEquals("알림판 화면 파일이 아닙니다(크기 16)", PageSync.problem("<html>404</html>".toByteArray()))
        assertEquals("알림판 화면 파일이 아닙니다", PageSync.problem(("<!doctype html><title>로그인</title>" + "x".repeat(30_000) + "</html>").toByteArray()))
        assertEquals("화면 파일을 끝까지 받지 못했습니다", PageSync.problem((published.trimEnd().removeSuffix("</html>") + "<!-- </html> 잘림").toByteArray()))
        assertEquals("자동으로 받게 만든 화면이 아닙니다", PageSync.problem(published.replace("name=\"classboard:needs\"", "name=\"other\"").toByteArray()))
        val future = published.replace("name=\"classboard:needs\" content=\"${PageSync.BRIDGE}\"", "name=\"classboard:needs\" content=\"${PageSync.BRIDGE + 1}\"")
        assertTrue("시험이 화면의 표시를 제대로 바꿨는지", future != published)
        assertTrue(PageSync.problem(future.toByteArray())!!.startsWith("새 화면은 앱을 새로 설치해야 쓸 수 있습니다"))
    }

    @Test fun sync_takesANewerPage_andKeepsUsingItUntilTheAppIsNewer() {
        assertEquals("", PageSync.usableHash(ctx, prefs))
        assertNull(PageSync.load(ctx, prefs))
        assertTrue("처음에는 바로 확인한다", PageSync.due(ctx, prefs))

        val seen = ArrayList<String?>()
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer(), seen = seen)))
        assertEquals(listOf<String?>(null), seen)
        val hash = PageSync.usableHash(ctx, prefs)
        assertEquals(64, hash.length)
        val page = PageSync.load(ctx, prefs)!!
        assertEquals(hash, page.hash)
        assertTrue(page.html.contains("<!-- 새 화면 -->"))
        assertFalse("띄울 때 길이 단위를 바꾼다", Regex("""\dcqw""").containsMatchIn(page.html))
        assertTrue("받은 파일은 바꾸지 않은 그대로 둔다", PageSync.file(ctx).readText().contains("cqw"))
        assertFalse("방금 확인했으면 3시간 동안 다시 확인하지 않는다", PageSync.due(ctx, prefs))
        assertTrue(PageSync.due(ctx, prefs, System.currentTimeMillis() + PageSync.CHECK_MS + 1))
        assertTrue(PageSync.state(ctx, prefs).startsWith("알림판 화면: 인터넷에서 받은 새 화면을 씁니다("))

        // 다음부터는 마지막으로 본 것을 알려 주고, 바뀐 것이 없으면(304) 아무것도 받지 않는다
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, tag -> seen.add(tag); PageSync.Fetched(304, ByteArray(0), "", 0L) })
        assertEquals(listOf(null, "\"e1\""), seen)
        assertEquals(hash, PageSync.usableHash(ctx, prefs))

        // 내용은 같고 게시만 다시 된 것: 다시 띄울 필요가 없다
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer(), etag = "\"e2\"")))
        assertEquals(hash, PageSync.usableHash(ctx, prefs))

        // 받아 둔 파일이 상했으면 쓰지 않는다
        PageSync.file(ctx).appendText("<script>alert(1)</script>")
        assertNull(PageSync.load(ctx, prefs))

        // 꺼 두면 받은 화면을 쓰지 않고, 확인하러 가지도 않는다
        prefs.screenAuto = false
        assertEquals("", PageSync.usableHash(ctx, prefs))
        assertFalse(PageSync.due(ctx, prefs, System.currentTimeMillis() + PageSync.CHECK_MS + 1))
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, _ -> throw AssertionError("꺼 두었는데 받으러 갔다") })
        assertTrue(PageSync.state(ctx, prefs).contains("새 화면 받기를 꺼 두었습니다"))
    }

    @Test fun sync_ignoresPagesThatAreNotNewerThanTheApp() {
        // 앱에 든 화면과 내용이 같은 것
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(published)))
        assertTrue(prefs.screenSame)
        assertEquals("", PageSync.usableHash(ctx, prefs))
        assertTrue(PageSync.state(ctx, prefs).startsWith("알림판 화면: 앱에 든 화면이 최신입니다("))

        // 이 앱을 만들기 전에 게시된 것 (앱을 새로 설치한 뒤에 남아 있는 옛 화면)
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer("옛 화면"), modified = PageSync.builtAt(ctx) - 1_000, etag = "\"old\"")))
        assertFalse(prefs.screenSame)
        assertEquals("", PageSync.usableHash(ctx, prefs))
        assertNull(PageSync.load(ctx, prefs))

        // 언제 게시됐는지 알 수 없는 것
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer("때 모름"), modified = 0L, etag = "\"x\"")))
        assertEquals("언제 올라온 화면인지 알 수 없습니다", prefs.screenProblem)
    }

    @Test fun sync_keepsTheWorkingPage_whenTheNewOneIsBrokenOrUnreachable() {
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer())))
        val hash = PageSync.usableHash(ctx, prefs)

        // 알림판 화면이 아닌 것이 올라왔다
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve("<!doctype html><title>점검 중</title>", etag = "\"bad\"")))
        assertEquals(hash, PageSync.usableHash(ctx, prefs))
        assertTrue(PageSync.state(ctx, prefs).contains("올라온 새 화면은 쓰지 않습니다: 알림판 화면 파일이 아닙니다"))

        // 이 앱으로는 띄울 수 없는 새 화면
        val future = newer("앞선 화면").replace("name=\"classboard:needs\" content=\"${PageSync.BRIDGE}\"", "name=\"classboard:needs\" content=\"9\"")
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(future, etag = "\"future\"")))
        assertEquals(hash, PageSync.usableHash(ctx, prefs))
        assertTrue(prefs.screenProblem.contains("앱을 새로 설치해야"))
        // 같은 것이 그대로 올라와 있으면 다시 받지 않는다
        val seen = ArrayList<String?>()
        PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, tag -> seen.add(tag); PageSync.Fetched(304, ByteArray(0), "", 0L) }
        assertEquals(listOf<String?>("\"future\""), seen)

        // 인터넷이 안 된다: 쓰던 화면 그대로, 20분 뒤에 다시
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, _ -> throw IOException("연결이 끊겼습니다") })
        assertEquals(hash, PageSync.usableHash(ctx, prefs))
        assertTrue(prefs.screenError.contains("연결이 끊겼습니다"))
        assertFalse(PageSync.due(ctx, prefs, System.currentTimeMillis() + PageSync.RETRY_MS - 60_000))
        assertTrue(PageSync.due(ctx, prefs, System.currentTimeMillis() + PageSync.RETRY_MS + 1))
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html") { _, _ -> PageSync.Fetched(404, ByteArray(0), "", 0L) })
        assertTrue(prefs.screenError.contains("404"))
        assertTrue(PageSync.state(ctx, prefs).contains("새 화면이 있는지 확인하지 못했습니다"))
    }

    @Test fun reject_stopsUsingAPage_untilADifferentOneIsPublished() {
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer())))
        val hash = PageSync.usableHash(ctx, prefs)
        PageSync.reject(prefs, hash, "화면이 뜨지 않았습니다")
        assertEquals("", PageSync.usableHash(ctx, prefs))
        assertNull(PageSync.load(ctx, prefs))
        assertTrue(PageSync.state(ctx, prefs).contains("받은 새 화면에 문제가 있어 앱에 든 화면으로 돌아왔습니다(화면이 뜨지 않았습니다)"))

        // 같은 화면이 다시 게시되어도 쓰지 않는다
        assertFalse(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer(), etag = "\"again\"")))
        assertEquals("", PageSync.usableHash(ctx, prefs))

        // 고친 화면이 올라오면 그것을 쓴다
        assertTrue(PageSync.sync(ctx, prefs, "https://example.test/board.html", serve(newer("고친 화면"), etag = "\"fixed\"")))
        assertNotNull(PageSync.load(ctx, prefs))
        assertFalse(PageSync.state(ctx, prefs).contains("문제가 있어"))
    }

    @Test fun address_mustBeHttps() {
        assertTrue(PageSync.url(ctx).startsWith("https://"))
        assertTrue(PageSync.url(ctx).endsWith("/board.html"))
        assertFalse("주소가 없으면 아무것도 하지 않는다", PageSync.sync(ctx, prefs, "") { _, _ -> throw AssertionError("받으러 갔다") })
        assertFalse("주소가 없으면 아무것도 하지 않는다", PageSync.sync(ctx, prefs, emptyList<String>()) { _, _ -> throw AssertionError("받으러 갔다") })
    }

    // 학교망이 github.io 와 web.app 을 막아서 firebaseapp.com 을 먼저 쓰고, web.app 과 깃허브 페이지는 예비로 둔다
    @Test fun addresses_firebaseappFirst_thenWebApp_thenGithub() {
        val urls = PageSync.urls(ctx)
        assertEquals(3, urls.size)
        assertTrue(urls[0], urls[0].matches(Regex("https://[a-z0-9-]+\\.firebaseapp\\.com/board\\.html")))
        assertTrue(urls[1], urls[1].matches(Regex("https://[a-z0-9-]+\\.web\\.app/board\\.html")))
        assertTrue(urls[2], urls[2].matches(Regex("https://[a-z0-9-]+\\.github\\.io/[a-z0-9-]+/board\\.html")))
        assertEquals(urls[0], PageSync.url(ctx))
    }

    @Test fun sync_triesTheBackup_whenTheFirstAddressFails() {
        val main = "https://main.test/board.html"
        val backup = "https://backup.test/board.html"
        val asked = ArrayList<String>()
        // 첫 주소가 막혔다(연결이 끊김): 예비 주소에서 받는다
        assertTrue(PageSync.sync(ctx, prefs, listOf(main, backup)) { url, _ ->
            asked += url
            if (url == main) throw IOException("연결이 끊겼습니다")
            PageSync.Fetched(200, newer().toByteArray(Charsets.UTF_8), "\"b1\"", later)
        })
        assertEquals(listOf(main, backup), asked)
        assertEquals("", prefs.screenError)
        assertTrue(PageSync.usableHash(ctx, prefs).isNotEmpty())

        // 첫 주소가 답을 주면 예비 주소에는 가지 않는다(바뀐 것 없음 304 도 답이다)
        asked.clear()
        assertFalse(PageSync.sync(ctx, prefs, listOf(main, backup)) { url, _ -> asked += url; PageSync.Fetched(304, ByteArray(0), "", 0L) })
        assertEquals(listOf(main), asked)

        // 첫 주소가 아직 비어 있다(404): 예비 주소의 304 를 쓴다
        asked.clear()
        assertFalse(PageSync.sync(ctx, prefs, listOf(main, backup)) { url, _ -> asked += url; PageSync.Fetched(if (url == main) 404 else 304, ByteArray(0), "", 0L) })
        assertEquals(listOf(main, backup), asked)
        assertEquals("", prefs.screenError)

        // 둘 다 받지 못하면 쓰던 화면 그대로, 첫 주소의 까닭을 적어 둔다
        val hash = PageSync.usableHash(ctx, prefs)
        assertFalse(PageSync.sync(ctx, prefs, listOf(main, backup)) { url, _ -> if (url == main) throw IOException("첫 주소 막힘") else PageSync.Fetched(503, ByteArray(0), "", 0L) })
        assertEquals(hash, PageSync.usableHash(ctx, prefs))
        assertTrue(prefs.screenError, prefs.screenError.contains("첫 주소 막힘"))
    }
}
