package app.classboard

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * Firebase Realtime Database 를 REST 로만 쓰는 작은 클라이언트.
 * Firebase SDK 나 Google Play 서비스가 없는 전자칠판에서도 동작하도록 SDK 를 쓰지 않는다.
 */
class RtdbClient(dbUrl: String) {
    private val base: String
    private val query: String

    @Volatile private var streamConn: HttpURLConnection? = null

    init {
        val n = normalize(dbUrl)
        val q = n.indexOf('?')
        base = (if (q >= 0) n.substring(0, q) else n).trimEnd('/')
        query = if (q >= 0) n.substring(q + 1) else ""
    }

    data class Response(val code: Int, val body: String)

    private fun url(path: String): URL {
        val p = path.trim('/')
        return URL("$base/$p.json" + if (query.isEmpty()) "" else "?$query")
    }

    fun get(path: String): Response = request(path, null)

    /** PUT(덮어쓰기). 성공하면 본문에 서버가 저장한 값이 돌아온다 (서버 시각 표시는 실제 시각으로 바뀌어서). */
    fun put(path: String, json: String): Response = request(path, json)

    /**
     * 짧은 요청 하나. 끝나도 연결을 일부러 끊지 않는다: 기기가 같은 연결을 다시 써서,
     * 1분마다 보내는 신호가 매번 새로 접속(암호화 협상)하느라 데이터를 쓰지 않게 된다.
     */
    private fun request(path: String, putBody: String?): Response {
        val c = url(path).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 20_000
            if (putBody != null) {
                c.requestMethod = "PUT"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                c.outputStream.use { it.write(putBody.toByteArray(Charsets.UTF_8)) }
            }
            val code = c.responseCode
            val body = (if (code in 200..299) c.inputStream else c.errorStream)
                ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            return Response(code, body)
        } catch (e: Exception) {
            c.disconnect()
            throw e
        }
    }

    /**
     * 실시간 스트림(Server-Sent Events). 연결이 끊기거나 [cancelStream] 이 불릴 때까지 돌아오지 않는다.
     * onEvent(event, path, dataJson): event 는 "put" / "patch", dataJson 은 값의 JSON 문자열("null" 포함).
     */
    fun stream(
        path: String,
        onOpen: () -> Unit,
        onEvent: (event: String, path: String, dataJson: String) -> Unit,
    ) {
        val c = url(path).openConnection() as HttpURLConnection
        streamConn = c
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 75_000 // 서버가 30초마다 keep-alive 를 보낸다. 그보다 오래 조용하면 끊긴 것으로 본다.
            c.setRequestProperty("Accept", "text/event-stream")
            val code = c.responseCode
            if (code != 200) throw java.io.IOException("stream HTTP $code")
            onOpen()
            BufferedReader(InputStreamReader(c.inputStream, Charsets.UTF_8)).use { r ->
                var event = ""
                var data = StringBuilder()
                while (true) {
                    val line = r.readLine() ?: break
                    when {
                        line.startsWith("event:") -> event = line.substring(6).trim()
                        line.startsWith("data:") -> data.append(line.substring(5).trim())
                        line.isEmpty() -> {
                            if (event == "put" || event == "patch") {
                                val o = JSONObject(data.toString())
                                val v = o.opt("data")
                                onEvent(event, o.optString("path", "/"), if (v == null || v == JSONObject.NULL) "null" else v.toString())
                            } else if (event == "cancel" || event == "auth_revoked") {
                                throw java.io.IOException("stream $event")
                            }
                            event = ""
                            data = StringBuilder()
                        }
                    }
                }
            }
        } finally {
            streamConn = null
            c.disconnect()
        }
    }

    fun cancelStream() {
        val c = streamConn ?: return
        Thread { try { c.disconnect() } catch (_: Exception) {} }.start()
    }

    companion object {
        /** 사람이 손으로 친 주소를 정리한다: 앞뒤 공백, https:// 누락, 끝의 / 등. */
        fun normalize(raw: String): String {
            var s = raw.trim()
            if (s.isEmpty()) return s
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
            val q = s.indexOf('?')
            return if (q >= 0) s.substring(0, q).trimEnd('/') + "?" + s.substring(q + 1) else s.trimEnd('/')
        }
    }
}
