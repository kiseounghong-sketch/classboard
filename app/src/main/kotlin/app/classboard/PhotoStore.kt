package app.classboard

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.util.Base64
import java.util.UUID

/**
 * 액자 사진. 알림판 공지 아래 빈자리에 3분마다 한 장씩 돌아가며 보인다(board.html).
 *
 * - cloud-*.jpg: 입력 페이지에서 올린 사진. 반 자료의 photoList 를 보고 /v2/photos/{반 코드}/{id} 에서 한 번만 받아 둔다.
 * - local-*.jpg: 칠판 앱 설정에서 고른 사진. 인터넷에 올라가지 않는다.
 * - poster-*.jpg: 공지에 붙인 포스터 그림. 공지가 내려가면 지운다.
 *
 * 사진은 앱 저장소(filesDir/photos)에 두고, 알림판 화면은 https://classboard.local/photo/<이름> 으로 읽는다
 * (BoardActivity 가 그 주소를 이 파일로 돌려준다).
 */
object PhotoStore {
    const val URL_PREFIX = "https://classboard.local/photo/"
    /** 칠판에서 고를 수 있는 사진 수. */
    const val LOCAL_MAX = 10
    /** 칠판에서 고른 사진을 줄일 긴 변의 길이. */
    const val SIDE = 1280
    private val NAME = Regex("^(cloud|local|poster)-[A-Za-z0-9_-]{1,40}\\.jpg$")
    /** 한 번에 받아 둘 포스터 수 (공지가 아무리 많아도). */
    const val POSTER_MAX = 12
    private val ID = Regex("^[A-Za-z0-9_-]{4,40}$")
    private const val DATA_PREFIX = "data:image/jpeg;base64,"
    private const val MAX_BYTES = 30 * 1024 * 1024

    data class Photo(val name: String, val w: Int, val h: Int)

    fun dir(ctx: Context): File = File(ctx.filesDir, "photos").apply { mkdirs() }

    /** 화면이 달라는 이름의 파일. 이름이 이상하거나 파일이 없으면 null. */
    fun file(ctx: Context, name: String): File? =
        if (NAME.matches(name)) File(dir(ctx), name).takeIf { it.isFile } else null

    /** 화면에 넘길 사진: 입력 페이지에서 올린 것이 먼저, 그다음 칠판에서 고른 것. 파일이 있는 것만. */
    fun list(prefs: Prefs): List<Photo> =
        (parse(prefs.photosCloud) + parse(prefs.photosLocal)).filter { file(prefs.app, it.name) != null }

    fun cloudCount(prefs: Prefs) = parse(prefs.photosCloud).size
    fun localCount(prefs: Prefs) = parse(prefs.photosLocal).size

    // ---------------------------------------------------------------- 입력 페이지에서 올린 사진

    /**
     * 반 자료의 photoList 에 맞춰 사진을 받아 두고, 목록에서 빠진 사진은 지운다. 인터넷을 쓰므로 백그라운드에서 부른다.
     * 받지 못한 사진은 목록에 넣지 않고 다음에 반 자료를 받을 때 다시 해 본다.
     */
    fun syncCloud(prefs: Prefs, client: RtdbClient, code: String, classNode: JSONObject) {
        val list = classNode.optJSONObject("photoList")
        val wanted = ArrayList<Triple<String, Photo, Long>>()
        list?.keys()?.forEach { id ->
            val o = list.optJSONObject(id) ?: return@forEach
            val w = o.optInt("w"); val h = o.optInt("h")
            if (!ID.matches(id) || w <= 0 || h <= 0) return@forEach
            wanted.add(Triple(id, Photo("cloud-$id.jpg", w, h), o.optLong("at")))
        }
        wanted.sortWith(compareBy<Triple<String, Photo, Long>> { it.third }.thenBy { it.first })

        val d = dir(prefs.app)
        val have = ArrayList<Photo>()
        for ((id, photo, _) in wanted) {
            if (code != prefs.classCode) return // 그사이 반을 바꿨다
            val f = File(d, photo.name)
            if (!f.isFile) {
                try {
                    val r = client.get("v2/photos/$code/$id/data")
                    val bytes = if (r.code == 200) decode(r.body) else null
                    if (bytes != null) write(f, bytes)
                } catch (_: Exception) {}
            }
            if (f.isFile) have.add(photo)
        }
        if (code != prefs.classCode) return
        val keep = wanted.map { it.second.name }.toSet()
        d.listFiles()?.forEach { if (it.name.startsWith("cloud-") && it.name !in keep) it.delete() }
        val json = toJson(have)
        if (json != prefs.photosCloud) prefs.photosCloud = json
    }

    /** 반을 바꾸면 이전 반의 사진을 지운다. */
    fun clearCloud(prefs: Prefs) {
        dir(prefs.app).listFiles()?.forEach { if (it.name.startsWith("cloud-")) it.delete() }
        prefs.photosCloud = "[]"
    }

    /** 데이터베이스에서 받은 값("data:image/jpeg;base64,..." 를 담은 JSON 글)을 jpg 바이트로. */
    internal fun decode(body: String): ByteArray? {
        val s = try { JSONTokener(body).nextValue() as? String } catch (_: Exception) { null } ?: return null
        if (!s.startsWith(DATA_PREFIX)) return null
        val bytes = try { Base64.getDecoder().decode(s.substring(DATA_PREFIX.length)) } catch (_: Exception) { return null }
        // JPEG 은 FF D8 로 시작한다. 다른 것이면 쓰지 않는다
        return if (bytes.size > 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte()) bytes else null
    }

    // ---------------------------------------------------------------- 공지에 붙인 포스터

    fun posterName(id: String) = "poster-$id.jpg"

    /** 받아 둔 포스터인지. 알림판에는 받아 둔 것만 넘긴다. */
    fun hasPoster(prefs: Prefs, id: String): Boolean = file(prefs.app, posterName(id)) != null

    /**
     * 지금 보이거나 곧 보일 공지(내려가지 않은 것)의 포스터를 받아 두고, 그 밖의 포스터는 지운다. 인터넷을 쓰므로 백그라운드에서 부른다.
     * 받지 못한 것은 다음에 반 자료를 받을 때 다시 해 본다. 새로 받은 것이 있으면 true.
     */
    fun syncPosters(prefs: Prefs, client: RtdbClient, code: String, notices: List<Notice>, now: Long): Boolean {
        val ids = notices.filter { it.poster != null && (it.expireAt == 0L || now < it.expireAt) }
            .sortedBy { it.showAt }.mapNotNull { it.poster?.id }.distinct().take(POSTER_MAX)
        val d = dir(prefs.app)
        var got = false
        for (id in ids) {
            if (code != prefs.classCode) return got // 그사이 반을 바꿨다
            val f = File(d, posterName(id))
            if (f.isFile) continue
            try {
                val r = client.get("v2/posters/$id/data")
                val bytes = if (r.code == 200) decode(r.body) else null
                if (bytes != null) { write(f, bytes); got = got || f.isFile }
            } catch (_: Exception) {}
        }
        if (code != prefs.classCode) return got
        val keep = ids.map { posterName(it) }.toSet()
        d.listFiles()?.forEach { if (it.name.startsWith("poster-") && it.name !in keep) it.delete() }
        return got
    }

    fun clearPosters(prefs: Prefs) {
        dir(prefs.app).listFiles()?.forEach { if (it.name.startsWith("poster-")) it.delete() }
    }

    // ---------------------------------------------------------------- 칠판에서 고른 사진

    /**
     * 고른 사진들로 칠판 사진을 바꾼다(전에 고른 것은 지운다). 긴 변을 [SIDE] 로 줄이고 돌아간 사진은 바로 세운다.
     * 저장한 수를 돌려준다. 시간이 걸리므로 백그라운드에서 부른다.
     */
    fun setLocal(prefs: Prefs, uris: List<Uri>): Int {
        val ctx = prefs.app
        val d = dir(ctx)
        val saved = ArrayList<Photo>()
        for (uri in uris.take(LOCAL_MAX)) {
            val bmp = try { load(ctx, uri) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null } ?: continue
            val name = "local-${UUID.randomUUID().toString().replace("-", "").take(16)}.jpg"
            try {
                val tmp = File(d, "$name.tmp")
                tmp.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }
                if (tmp.renameTo(File(d, name))) saved.add(Photo(name, bmp.width, bmp.height)) else tmp.delete()
            } catch (_: Exception) {
            } finally {
                bmp.recycle()
            }
        }
        if (saved.isEmpty()) return 0
        val keep = saved.map { it.name }.toSet()
        d.listFiles()?.forEach { if (it.name.startsWith("local-") && it.name !in keep) it.delete() }
        prefs.photosLocal = toJson(saved)
        return saved.size
    }

    fun clearLocal(prefs: Prefs) {
        dir(prefs.app).listFiles()?.forEach { if (it.name.startsWith("local-")) it.delete() }
        prefs.photosLocal = "[]"
    }

    /** 사진을 읽고, 긴 변을 SIDE 이하로 줄이고, 사진에 적힌 방향대로 세운다. 너무 큰 파일(30MB 넘음)은 읽지 않는다. */
    private fun load(ctx: Context, uri: Uri): Bitmap? {
        val bytes = ctx.contentResolver.openInputStream(uri)?.use { input ->
            val out = java.io.ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                if (out.size() > MAX_BYTES) return null
            }
            out.toByteArray()
        } ?: return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= SIDE) sample *= 2
        val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
        val rotate = try {
            when (ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } catch (_: Exception) { 0f }
        val k = minOf(1f, SIDE.toFloat() / maxOf(raw.width, raw.height))
        if (rotate == 0f && k == 1f) return raw
        val m = Matrix().apply { postScale(k, k); postRotate(rotate) }
        val out = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true)
        if (out !== raw) raw.recycle()
        return out
    }

    // ---------------------------------------------------------------- 목록 저장

    private fun write(f: File, bytes: ByteArray) {
        val tmp = File(f.parentFile, f.name + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(f)) tmp.delete()
    }

    private fun toJson(list: List<Photo>) = JSONArray().apply {
        for (p in list) put(JSONObject().put("name", p.name).put("w", p.w).put("h", p.h))
    }.toString()

    private fun parse(json: String): List<Photo> = try {
        val a = JSONArray(json)
        (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val name = o.optString("name")
            if (NAME.matches(name) && o.optInt("w") > 0 && o.optInt("h") > 0) Photo(name, o.optInt("w"), o.optInt("h")) else null
        }
    } catch (_: Exception) { emptyList() }
}
