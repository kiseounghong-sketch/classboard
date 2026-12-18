package app.classboard

import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.locks.ReentrantLock

/**
 * 알림판 화면(board.html)을 인터넷에서 새로 받아 온다. 화면 배치·글자·빛깔 같은 변경은 앱을 다시 설치하지 않아도 칠판에 반영된다.
 *
 * 받는 곳은 입력 페이지와 같은 주소에 게시된 board.html 이다(res/values/config.xml 의 page_url, https 만).
 * 그곳에서 받지 못하면(학교망이 막았거나 서버 오류) 예비 주소(page_url_backup, page_url_backup2)에서 차례로 받는다.
 * 받은 화면은 아래를 모두 지킬 때만 쓰고, 아니면 앱에 든 화면(assets/board.html)을 그대로 쓴다.
 *  - 알림판 화면 파일이 맞는지: 크기, 꼭 있어야 하는 표시들, 끝까지 받았는지
 *  - 이 앱으로 띄울 수 있는지: 화면이 요구하는 연결 단계(<meta name="classboard:needs">)가 이 앱의 BRIDGE 이하
 *  - 앱에 든 화면보다 새것인지: 게시된 때(Last-Modified)가 이 앱을 만든 때(assets/page-built.txt)보다 뒤
 *  - 띄워 보니 멀쩡한지: 띄운 뒤 화면이 뜨지 않거나 곧바로 오류를 내면 그 화면은 다시 쓰지 않는다(BoardActivity)
 */
object PageSync {
    /** 이 앱이 화면에 내주는 것(window.ClassBoard)의 단계. 화면이 더 높은 단계를 요구하면 쓰지 않는다. */
    const val BRIDGE = 1

    const val CHECK_MS = 3 * 3_600_000L // 평소 확인 간격
    const val RETRY_MS = 20 * 60_000L   // 받지 못했을 때 다시 해 보는 간격
    private const val MIN_BYTES = 20_000
    private const val MAX_BYTES = 1_000_000

    private val lock = ReentrantLock()
    private val queued = java.util.concurrent.atomic.AtomicInteger()

    /** 화면 파일을 받는 것. 시험에서 바꿔 끼운다. */
    @Volatile var http: (String, String?) -> Fetched = ::httpGet
    val busy: Boolean get() = lock.isLocked || queued.get() > 0

    /** 받은 화면: 내용(앱이 띄울 수 있게 길이 단위를 바꾼 것)과 지문. */
    class Page(val html: String, val hash: String)

    class Fetched(val code: Int, val body: ByteArray, val etag: String, val modified: Long)

    fun url(ctx: Context): String = urls(ctx).firstOrNull().orEmpty()

    /** 받아 볼 주소들: 먼저 해 볼 곳부터. https 가 아닌 것은 뺀다. */
    fun urls(ctx: Context): List<String> = listOf(R.string.page_url, R.string.page_url_backup, R.string.page_url_backup2)
        .map { ctx.getString(it).trim() }.filter { it.startsWith("https://") }.distinct()

    fun file(ctx: Context): File = File(File(ctx.filesDir, "page"), "board.html")

    /** 이 앱을 만든 때(밀리초). 모르면 받은 화면을 쓰지 않도록 아주 큰 값. */
    fun builtAt(ctx: Context): Long = built ?: (try {
        ctx.assets.open("page-built.txt").bufferedReader().use { it.readText().trim().toLong() }
    } catch (_: Exception) {
        Long.MAX_VALUE
    }).also { built = it }
    @Volatile private var built: Long? = null

    /**
     * 화면 파일의 길이 단위 cqw(칠판 그림 너비의 1%)를 오래된 화면 엔진도 아는 꼴로 바꾼다.
     * 앱에 넣을 때 app/build.gradle.kts 의 boardPage 가 하는 것과 똑같은 일이다(PageSyncTest 가 같은지 본다).
     */
    fun convert(html: String): String = CQW.replace(html.replace("\r\n", "\n")) { "calc(${it.groupValues[1]} * var(--u))" }
    private val CQW = Regex("""(-?\d*\.?\d+)cqw""")

    private val NEEDS = Regex("""<meta\s+name="classboard:needs"\s+content="(\d+)"\s*/?>""")
    private val MARKS = listOf("window.boardUpdate", "ClassBoard.data()", "id=\"rows\"", "</html>")

    /** 받은 내용에 문제가 있으면 그 까닭, 없으면 null. */
    fun problem(body: ByteArray): String? {
        if (body.size < MIN_BYTES || body.size > MAX_BYTES) return "알림판 화면 파일이 아닙니다(크기 ${body.size})"
        val text = body.toString(Charsets.UTF_8)
        if (!text.trimStart().startsWith("<!doctype html", ignoreCase = true) || MARKS.any { it !in text }) return "알림판 화면 파일이 아닙니다"
        if (!text.trimEnd().endsWith("</html>")) return "화면 파일을 끝까지 받지 못했습니다"
        val needs = NEEDS.find(text)?.groupValues?.get(1)?.toIntOrNull() ?: return "자동으로 받게 만든 화면이 아닙니다"
        if (needs > BRIDGE) return "새 화면은 앱을 새로 설치해야 쓸 수 있습니다(화면 $needs 단계, 이 앱 $BRIDGE 단계)"
        return null
    }

    fun sha256(body: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }

    /** 확인할 때가 됐는지. */
    fun due(ctx: Context, prefs: Prefs, now: Long = System.currentTimeMillis()): Boolean {
        if (!prefs.screenAuto || url(ctx).isEmpty()) return false
        val since = now - prefs.screenTriedAt
        return since < 0 || since >= (if (prefs.screenError.isEmpty()) CHECK_MS else RETRY_MS)
    }

    /**
     * 새 화면이 올라왔는지 확인하고, 올라왔으면 받아 둔다. 네트워크를 쓰므로 화면 스레드에서 부르지 않는다.
     * 바뀐 것이 없으면(304) 몇백 바이트만 오간다. 새 화면을 받아 두었으면 true.
     */
    fun sync(ctx: Context, prefs: Prefs, source: String, fetch: (String, String?) -> Fetched = http): Boolean =
        sync(ctx, prefs, listOf(source).filter { it.isNotEmpty() }, fetch)

    /** 주소들을 차례로 해 보고, 처음으로 답을 준 곳(200 이나 304)의 것을 쓴다. 모두 받지 못하면 첫 주소의 까닭을 적어 둔다. */
    fun sync(ctx: Context, prefs: Prefs, sources: List<String> = urls(ctx), fetch: (String, String?) -> Fetched = http): Boolean {
        if (sources.isEmpty() || !prefs.screenAuto) return false
        if (!lock.tryLock()) return false
        try {
            prefs.screenTriedAt = System.currentTimeMillis()
            val file = file(ctx)
            // 마지막으로 본 것과 같으면 다시 받지 않는다. 받아 둔 파일이 사라졌으면 처음부터 받는다
            val seen = prefs.screenEtag.takeIf { it.isNotEmpty() && (file.exists() || prefs.screenProblem.isNotEmpty()) }
            var r: Fetched? = null
            val failed = ArrayList<Exception>()
            for (source in sources) {
                try {
                    val got = fetch(source, seen)
                    if (got.code == 200 || got.code == 304) { r = got; break }
                    failed += IOException("서버가 오류를 돌려주었습니다(${got.code})")
                } catch (e: Exception) {
                    failed += e
                }
            }
            if (r == null) throw failed.first()
            if (r.code == 304) { prefs.screenError = ""; prefs.screenCheckedAt = prefs.screenTriedAt; return false }
            prefs.screenError = ""
            prefs.screenCheckedAt = prefs.screenTriedAt
            prefs.screenEtag = r.etag
            val problem = problem(r.body) ?: if (r.modified <= 0L) "언제 올라온 화면인지 알 수 없습니다" else null
            prefs.screenProblem = problem.orEmpty()
            if (problem != null) return false // 쓰던 화면을 그대로 둔다
            val hash = sha256(r.body)
            if (hash == prefs.screenHash && file.exists()) { prefs.screenModified = r.modified; return false }
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "board.html.tmp")
            tmp.writeBytes(r.body)
            if (!tmp.renameTo(file)) { tmp.copyTo(file, overwrite = true); tmp.delete() }
            // 앱에 든 화면과 내용이 같으면 굳이 받은 것을 쓰지 않는다
            prefs.screenSame = same(ctx, r.body.toString(Charsets.UTF_8))
            prefs.screenModified = r.modified
            prefs.screenHash = hash // 알림판 화면이 이 값을 보고 다시 띄운다. 맨 나중에 적는다
            return true
        } catch (e: Exception) {
            prefs.screenError = describe(e)
            return false
        } finally {
            lock.unlock()
        }
    }

    /** 다른 스레드에서 [sync] 를 돌린다. 이미 돌고 있으면 아무것도 하지 않는다. */
    fun start(ctx: Context, prefs: Prefs, name: String) {
        if (busy) return
        val app = ctx.applicationContext
        queued.incrementAndGet()
        Thread({
            try { sync(app, prefs) } catch (_: Exception) {} finally { queued.decrementAndGet() }
        }, name).start()
    }

    private fun same(ctx: Context, text: String): Boolean = try {
        ctx.assets.open("board.html").bufferedReader(Charsets.UTF_8).use { it.readText() }.replace("\r\n", "\n").trim() == convert(text).trim()
    } catch (_: Exception) {
        false
    }

    /** 지금 쓸 받은 화면의 지문. 앱에 든 화면을 쓸 때는 빈 글. */
    fun usableHash(ctx: Context, prefs: Prefs): String {
        val hash = prefs.screenHash
        return if (prefs.screenAuto && hash.isNotEmpty() && !prefs.screenSame && hash != prefs.screenBad &&
            prefs.screenModified > builtAt(ctx) && file(ctx).exists()
        ) hash else ""
    }

    /** 지금 띄울 받은 화면. 앱에 든 화면을 써야 하면 null. 받아 둔 파일이 상했으면(지문이 다르면) 쓰지 않는다. */
    fun load(ctx: Context, prefs: Prefs): Page? {
        val hash = usableHash(ctx, prefs).takeIf { it.isNotEmpty() } ?: return null
        return try {
            val body = file(ctx).readBytes()
            if (sha256(body) != hash || problem(body) != null) null else Page(convert(body.toString(Charsets.UTF_8)), hash)
        } catch (_: Exception) {
            null
        }
    }

    /** 띄워 보니 문제가 있는 화면: 다시 쓰지 않는다. 새 화면이 올라오면 그때 다시 해 본다. */
    fun reject(prefs: Prefs, hash: String, why: String) {
        prefs.screenBadWhy = why.take(200)
        prefs.screenBad = hash
    }

    /** 설정 화면에 보일 글: 지금 어느 화면을 쓰는지와, 받지 못했으면 그 까닭. */
    fun state(ctx: Context, prefs: Prefs): String {
        if (url(ctx).isEmpty()) return "알림판 화면: 앱에 든 화면을 씁니다."
        if (!prefs.screenAuto) return "알림판 화면: 앱에 든 화면을 씁니다(새 화면 받기를 꺼 두었습니다)."
        val using = usableHash(ctx, prefs).isNotEmpty()
        val lines = ArrayList<String>()
        lines += when {
            using -> "알림판 화면: 인터넷에서 받은 새 화면을 씁니다(${stamp(prefs.screenModified)}에 올라온 것)."
            prefs.screenCheckedAt > 0L -> "알림판 화면: 앱에 든 화면이 최신입니다(${stamp(prefs.screenCheckedAt)}에 확인)."
            else -> "알림판 화면: 앱에 든 화면을 씁니다(새 화면이 있는지 아직 확인하지 못했습니다)."
        }
        if (!using && prefs.screenHash.isNotEmpty() && prefs.screenHash == prefs.screenBad) {
            lines += "받은 새 화면에 문제가 있어 앱에 든 화면으로 돌아왔습니다(${prefs.screenBadWhy})."
        }
        if (prefs.screenProblem.isNotEmpty()) lines += "올라온 새 화면은 쓰지 않습니다: ${prefs.screenProblem}."
        if (prefs.screenError.isNotEmpty()) lines += "새 화면이 있는지 확인하지 못했습니다(${prefs.screenError}). 20분 뒤에 다시 해 봅니다."
        return lines.joinToString("\n")
    }

    private fun stamp(ms: Long): String {
        val t = java.time.Instant.ofEpochMilli(ms).atZone(app.classboard.comcigan.SchoolZone)
        return "%d월 %d일 %02d:%02d".format(t.monthValue, t.dayOfMonth, t.hour, t.minute)
    }

    fun describe(e: Throwable): String {
        val name = e.javaClass.simpleName
        return when (e) {
            is java.net.UnknownHostException -> "주소를 찾지 못했습니다. 칠판의 인터넷 연결을 확인해 주세요 ($name)"
            is javax.net.ssl.SSLException -> "보안 연결(인증서) 문제 ($name: ${e.message.orEmpty()})"
            is java.net.SocketTimeoutException -> "응답이 없습니다 ($name)"
            else -> "${e.message.orEmpty().ifBlank { "받지 못했습니다" }} ($name)"
        }.take(200)
    }

    /** 화면 파일을 받는다. etag 를 주면 그때와 같을 때 내용 없이 304 만 온다. */
    internal fun httpGet(url: String, etag: String?): Fetched {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 20_000
            c.instanceFollowRedirects = false // 다른 주소로 돌려보내면 받지 않는다
            if (etag != null) c.setRequestProperty("If-None-Match", etag)
            val code = c.responseCode
            if (code != 200) return Fetched(code, ByteArray(0), "", 0L)
            val out = ByteArrayOutputStream()
            c.inputStream.use { input ->
                val buf = ByteArray(16_384)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_BYTES) throw IOException("화면 파일이 너무 큽니다")
                }
            }
            return Fetched(200, out.toByteArray(), c.getHeaderField("ETag").orEmpty(), c.lastModified)
        } finally {
            c.disconnect()
        }
    }
}
