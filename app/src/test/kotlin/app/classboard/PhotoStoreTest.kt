package app.classboard

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64

/** 액자 사진: 입력 페이지에서 올린 사진 받기, 칠판에서 고른 사진 담기, 알림판 화면에 넘기기. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhotoStoreTest {
    private lateinit var ctx: Context
    private lateinit var prefs: Prefs
    private val testUrl: String = System.getProperty("rtdbTestUrl") ?: ""

    @Before fun setUp() {
        ctx = RuntimeEnvironment.getApplication()
        prefs = Prefs(ctx)
        prefs.sp.edit().clear().commit()
        PhotoStore.dir(ctx).listFiles()?.forEach { it.delete() }
    }

    private fun jpeg(w: Int, h: Int, color: Int = Color.rgb(200, 120, 90)): ByteArray {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
        return ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
    }

    /** 칠판에서 고를 사진. (시험 환경은 JPEG 을 읽지 못해 PNG 로 만든다. 저장은 JPEG 으로 한다) */
    private fun png(w: Int, h: Int): ByteArray {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(90, 140, 200)) }
        return ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun isJpeg(f: File) = f.readBytes().let { it.size > 2 && it[0] == 0xFF.toByte() && it[1] == 0xD8.toByte() }

    private fun dataUrl(bytes: ByteArray) = "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(bytes)

    @Test fun decode_acceptsOnlyJpegDataUrls() {
        val bytes = jpeg(8, 6)
        assertArrayEquals(bytes, PhotoStore.decode(JSONObject.quote(dataUrl(bytes))))
        assertNull("JPEG 이 아닌 것", PhotoStore.decode(JSONObject.quote("data:image/jpeg;base64," + Base64.getEncoder().encodeToString("hello".toByteArray()))))
        assertNull("다른 종류", PhotoStore.decode(JSONObject.quote("data:image/png;base64,iVBORw0KGgo=")))
        assertNull("깨진 base64", PhotoStore.decode(JSONObject.quote("data:image/jpeg;base64,@@@")))
        assertNull("아직 없는 사진", PhotoStore.decode("null"))
        assertNull(PhotoStore.decode("깨진 글"))
    }

    @Test fun file_refusesStrangeNames() {
        File(PhotoStore.dir(ctx), "cloud-abcd.jpg").writeBytes(jpeg(4, 3))
        assertNotNull(PhotoStore.file(ctx, "cloud-abcd.jpg"))
        assertNull("없는 파일", PhotoStore.file(ctx, "cloud-zzzz.jpg"))
        for (bad in listOf("../shared_prefs/classboard.xml", "cloud-abcd.png", "other-abcd.jpg", "cloud-ab/cd.jpg", "")) {
            assertNull(bad, PhotoStore.file(ctx, bad))
        }
    }

    @Test fun pickedPhotos_areShrunkAndReplaceTheEarlierOnes() {
        val src = File(ctx.cacheDir, "big.png").apply { writeBytes(png(2000, 1000)) }
        val small = File(ctx.cacheDir, "small.png").apply { writeBytes(png(400, 300)) }
        val broken = File(ctx.cacheDir, "broken.jpg").apply { writeText("사진 아님") }

        assertEquals("읽지 못한 것은 빼고 담는다", 2, PhotoStore.setLocal(prefs, listOf(Uri.fromFile(src), Uri.fromFile(broken), Uri.fromFile(small))))
        val list = PhotoStore.list(prefs)
        assertEquals(listOf(1280 to 640, 400 to 300), list.map { it.w to it.h })
        assertTrue("JPEG 으로 담는다", list.all { isJpeg(PhotoStore.file(ctx, it.name)!!) })
        assertEquals(2, PhotoStore.localCount(prefs))

        // 다시 고르면 전에 고른 것은 지운다
        val first = list.map { it.name }
        assertEquals(1, PhotoStore.setLocal(prefs, listOf(Uri.fromFile(small))))
        assertEquals(1, PhotoStore.list(prefs).size)
        for (name in first) assertNull(PhotoStore.file(ctx, name))

        // 하나도 못 읽으면 전에 고른 것을 그대로 둔다
        val kept = PhotoStore.list(prefs)
        assertEquals(0, PhotoStore.setLocal(prefs, listOf(Uri.fromFile(broken))))
        assertEquals(kept, PhotoStore.list(prefs))

        PhotoStore.clearLocal(prefs)
        assertTrue(PhotoStore.list(prefs).isEmpty())
        assertTrue(PhotoStore.dir(ctx).listFiles().orEmpty().none { it.name.startsWith("local-") })
    }

    @Test fun boardData_listsCloudPhotosFirst_andTheBoardServesTheFiles() {
        File(PhotoStore.dir(ctx), "cloud-abcd.jpg").writeBytes(jpeg(40, 30))
        prefs.photosCloud = """[{"name":"cloud-abcd.jpg","w":40,"h":30},{"name":"cloud-gone.jpg","w":4,"h":3}]"""
        val local = File(ctx.cacheDir, "p.png").apply { writeBytes(png(30, 40)) }
        PhotoStore.setLocal(prefs, listOf(Uri.fromFile(local)))

        val photos = BoardData.build(prefs).getJSONArray("photos")
        assertEquals("파일이 없는 사진은 빠진다", 2, photos.length())
        assertEquals("https://classboard.local/photo/cloud-abcd.jpg", photos.getJSONObject(0).getString("src"))
        assertEquals(listOf(40, 30), listOf(photos.getJSONObject(0).getInt("w"), photos.getJSONObject(0).getInt("h")))
        assertTrue(photos.getJSONObject(1).getString("src").startsWith("https://classboard.local/photo/local-"))

        // 반을 바꾸면 이전 반에서 받은 사진은 지우고, 칠판에서 고른 사진은 남긴다
        prefs.clearClassData()
        assertEquals(1, BoardData.build(prefs).getJSONArray("photos").length())
        assertFalse(File(PhotoStore.dir(ctx), "cloud-abcd.jpg").exists())

        // 알림판 화면이 사진 주소를 열면 그 파일을 준다
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        val name = PhotoStore.list(prefs).single().name
        val ok = act.photoResponse(name)
        assertEquals("image/jpeg", ok.mimeType)
        assertEquals(PhotoStore.file(ctx, name)!!.length(), ok.data.readBytes().size.toLong())
        assertEquals(404, act.photoResponse("cloud-abcd.jpg").statusCode)
        assertEquals(404, act.photoResponse("../shared_prefs/classboard.xml").statusCode)
    }

    @Test fun posters_areFetchedForCurrentNotices_passedToTheBoard_andDroppedWithTheNotice() {
        assumeTrue("에뮬레이터 주소가 없으면 건너뜀", testUrl.isNotBlank())
        val code = "poster" + System.nanoTime()
        prefs.classCode = code
        val now = System.currentTimeMillis()
        val img = jpeg(60, 85, Color.GREEN)
        val pa = "pa" + System.nanoTime(); val pb = "pb" + System.nanoTime(); val pc = "pc" + System.nanoTime()
        admin("PUT", "v2/posters/$pa", JSONObject().put("data", dataUrl(img)).put("until", now + 3_600_000).toString())
        admin("PUT", "v2/posters/$pc", JSONObject().put("data", dataUrl(img)).put("until", now - 1000).toString())
        fun notice(id: String, pid: String, show: Long, expire: Long) = JSONObject().put("text", "포스터 $id").put("showAt", show).put("expireAt", expire)
            .put("poster", JSONObject().put("id", pid).put("w", 600).put("h", 850))
        val notices = JSONObject()
            .put("n1", notice("n1", pa, now - 1000, now + 3_600_000))   // 지금 보이는 공지
            .put("n2", notice("n2", pb, now - 1000, now + 3_600_000))   // 그림이 아직 없다(받지 못함)
            .put("n3", notice("n3", pc, now - 7_200_000, now - 1000))   // 이미 내려간 공지: 받지 않는다
            .put("n4", JSONObject().put("text", "포스터 번호가 이상함").put("showAt", now - 1000).put("expireAt", now + 3_600_000)
                .put("poster", JSONObject().put("id", "../x").put("w", 1).put("h", 1)))
        prefs.noticesJson = notices.toString()
        val client = RtdbClient(testUrl)

        assertTrue(PhotoStore.syncPosters(prefs, client, code, Notices.parse(prefs.noticesJson), now))
        assertTrue(PhotoStore.hasPoster(prefs, pa))
        assertArrayEquals(img, PhotoStore.file(ctx, "poster-$pa.jpg")!!.readBytes())
        assertFalse(PhotoStore.hasPoster(prefs, pb))
        assertFalse("내려간 공지의 포스터는 받지 않는다", PhotoStore.hasPoster(prefs, pc))

        // 알림판에는 받아 둔 포스터만 붙는다
        val board = BoardData.build(prefs, now).getJSONArray("notices")
        val byText = (0 until board.length()).associate { board.getJSONObject(it).getString("text") to board.getJSONObject(it) }
        val poster = byText.getValue("포스터 n1").getJSONObject("poster")
        assertEquals(PhotoStore.URL_PREFIX + "poster-$pa.jpg", poster.getString("src"))
        assertEquals(600 to 850, poster.getInt("w") to poster.getInt("h"))
        assertFalse(byText.getValue("포스터 n2").has("poster"))
        assertFalse(byText.getValue("포스터 번호가 이상함").has("poster"))
        // 알림판 화면이 그 주소를 열면 파일을 준다
        val act = Robolectric.buildActivity(BoardActivity::class.java).setup().get()
        assertEquals("image/jpeg", act.photoResponse("poster-$pa.jpg").mimeType)

        // 이미 받은 것은 다시 받지 않는다 (새로 받은 것이 없으면 false)
        assertFalse(PhotoStore.syncPosters(prefs, client, code, Notices.parse(prefs.noticesJson), now))

        // 공지가 지워지면 포스터도 지운다
        notices.remove("n1")
        prefs.noticesJson = notices.toString()
        PhotoStore.syncPosters(prefs, client, code, Notices.parse(prefs.noticesJson), now)
        assertFalse(PhotoStore.hasPoster(prefs, pa))
        admin("DELETE", "v2/posters/$pa"); admin("DELETE", "v2/posters/$pc")
    }

    @Test fun clearingTheClass_dropsPosters() {
        File(PhotoStore.dir(ctx), "poster-abcd1234.jpg").writeBytes(jpeg(8, 8))
        assertTrue(PhotoStore.hasPoster(prefs, "abcd1234"))
        prefs.clearClassData()
        assertFalse(PhotoStore.hasPoster(prefs, "abcd1234"))
    }

    private fun admin(method: String, path: String, body: String? = null) {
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
        c.inputStream.close()
        c.disconnect()
    }

    @Test fun cloudPhotos_areFetchedOnce_inUploadOrder_andRemovedWithTheList() {
        assumeTrue("에뮬레이터 주소가 없으면 건너뜀", testUrl.isNotBlank())
        val code = "photo" + System.nanoTime()
        prefs.classCode = code
        val a = jpeg(64, 48, Color.RED)
        val b = jpeg(48, 64, Color.BLUE)
        admin("PUT", "v2/photos/$code", JSONObject()
            .put("p2aaaa", JSONObject().put("data", dataUrl(a)))
            .put("p1bbbb", JSONObject().put("data", dataUrl(b)))
            .put("p3bad", JSONObject().put("data", "data:image/jpeg;base64," + Base64.getEncoder().encodeToString("nope".toByteArray())))
            .toString())
        val list = JSONObject()
            .put("p2aaaa", JSONObject().put("w", 64).put("h", 48).put("at", 2000))
            .put("p1bbbb", JSONObject().put("w", 48).put("h", 64).put("at", 1000))
            .put("p3bad", JSONObject().put("w", 4).put("h", 3).put("at", 3000))
            .put("p4none", JSONObject().put("w", 4).put("h", 3).put("at", 4000))
        val client = RtdbClient(testUrl)

        PhotoStore.syncCloud(prefs, client, code, JSONObject().put("photoList", list))
        assertEquals("올린 순서대로, 받지 못한 것은 빼고", listOf("cloud-p1bbbb.jpg", "cloud-p2aaaa.jpg"), PhotoStore.list(prefs).map { it.name })
        assertArrayEquals(a, PhotoStore.file(ctx, "cloud-p2aaaa.jpg")!!.readBytes())
        assertEquals(listOf(48 to 64, 64 to 48), PhotoStore.list(prefs).map { it.w to it.h })

        // 이미 받은 사진은 다시 받지 않는다 (데이터베이스에서 지워져도 목록에 있으면 그대로)
        admin("DELETE", "v2/photos/$code/p2aaaa")
        PhotoStore.syncCloud(prefs, client, code, JSONObject().put("photoList", list))
        assertEquals(2, PhotoStore.list(prefs).size)

        // 목록에서 빠진 사진은 지운다
        list.remove("p1bbbb")
        PhotoStore.syncCloud(prefs, client, code, JSONObject().put("photoList", list))
        assertEquals(listOf("cloud-p2aaaa.jpg"), PhotoStore.list(prefs).map { it.name })
        assertNull(PhotoStore.file(ctx, "cloud-p1bbbb.jpg"))

        // 사진 칸이 없어진 반
        PhotoStore.syncCloud(prefs, client, code, JSONObject())
        assertTrue(PhotoStore.list(prefs).isEmpty())
        admin("DELETE", "v2/photos/$code")
    }
}
