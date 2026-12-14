package app.classboard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** 게시된 알림판 화면을 앱의 코드 그대로 진짜로 받아 본다. 평소에는 돌지 않는다(-PpageLive=1 을 줄 때만). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PageLiveTest {
    @Test fun publishedPage_isFetchedAndAccepted() {
        assumeTrue(System.getProperty("pageLive").orEmpty().isNotBlank())
        val ctx = RuntimeEnvironment.getApplication()
        val prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        val url = PageSync.url(ctx)

        val first = PageSync.httpGet(url, null)
        assertEquals(200, first.code)
        assertNull("게시된 화면은 받아 쓸 수 있는 화면이어야 한다", PageSync.problem(first.body))
        assertTrue("게시된 때를 알려 준다", first.modified > 1_700_000_000_000L)
        assertTrue("다음에 견줄 표시를 준다", first.etag.isNotEmpty())
        println("게시된 화면: ${first.body.size}바이트, 게시된 때 ${java.time.Instant.ofEpochMilli(first.modified)}, 표시 ${first.etag}")

        // 바뀐 것이 없으면 내용 없이 304 만 온다
        assertEquals(304, PageSync.httpGet(url, first.etag).code)

        // 처음부터 끝까지: 받아서 적어 두고, 다시 확인하면 바뀐 것이 없다
        PageSync.http = PageSync::httpGet
        try {
            PageSync.sync(ctx, prefs)
            assertEquals("", prefs.screenError)
            assertEquals("", prefs.screenProblem)
            assertEquals(PageSync.sha256(first.body), prefs.screenHash)
            assertEquals(first.modified, prefs.screenModified)
            println("앱에 든 화면과 같은가: ${prefs.screenSame}, 쓸 화면: ${PageSync.usableHash(ctx, prefs).ifEmpty { "앱에 든 화면" }}")
            println(PageSync.state(ctx, prefs))
            assertEquals(false, PageSync.sync(ctx, prefs))
            assertEquals("", prefs.screenError)
        } finally {
            TestNet.block()
        }
    }
}
