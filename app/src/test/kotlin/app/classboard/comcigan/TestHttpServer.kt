package app.classboard.comcigan

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI

/**
 * 시험용 작은 HTTP 서버. 원본 시험이 쓰는 JDK 내장 서버(com.sun.net.httpserver)가
 * 안드로이드 빌드에서는 보이지 않아, 같은 모양으로 필요한 만큼만 만들었다.
 */
internal class HttpServer private constructor(bind: InetSocketAddress) {
    class Headers(private val map: Map<String, String>) {
        fun getFirst(name: String): String? = map[name.lowercase()]
    }

    class Exchange(
        val requestMethod: String, val requestURI: URI, val requestHeaders: Headers,
        val requestBody: InputStream, private val out: OutputStream,
    ) {
        private val buffer = ByteArrayOutputStream()
        private var status = 200
        val responseBody: OutputStream get() = buffer
        @Suppress("UNUSED_PARAMETER")
        fun sendResponseHeaders(code: Int, length: Long) { status = code }
        fun close() {
            val body = buffer.toByteArray()
            out.write(("HTTP/1.1 $status X\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray(Charsets.ISO_8859_1))
            out.write(body)
            out.flush()
        }
    }

    private val socket = ServerSocket(bind.port, 50, bind.address)
    private var handler: (Exchange) -> Unit = {}
    val address: InetSocketAddress get() = InetSocketAddress(socket.inetAddress, socket.localPort)

    @Suppress("UNUSED_PARAMETER")
    fun createContext(path: String, handler: (Exchange) -> Unit) { this.handler = handler }

    fun start() {
        Thread {
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Exception) { break }
                Thread { client.use(::serve) }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
    }

    @Suppress("UNUSED_PARAMETER")
    fun stop(delay: Int) { socket.close() }

    private fun serve(client: Socket) {
        try {
            val input = client.getInputStream()
            fun line(): String? {
                val bytes = ByteArrayOutputStream()
                while (true) {
                    val b = input.read()
                    if (b < 0) return if (bytes.size() == 0) null else bytes.toString("ISO-8859-1")
                    if (b == '\n'.code) return bytes.toString("ISO-8859-1").trimEnd('\r')
                    bytes.write(b)
                }
            }
            val request = line()?.split(' ') ?: return
            val headers = mutableMapOf<String, String>()
            while (true) {
                val header = line() ?: break
                if (header.isEmpty()) break
                headers[header.substringBefore(':').trim().lowercase()] = header.substringAfter(':').trim()
            }
            val length = headers["content-length"]?.toIntOrNull() ?: 0
            val body = ByteArray(length)
            var read = 0
            while (read < length) {
                val n = input.read(body, read, length - read)
                if (n < 0) break
                read += n
            }
            handler(Exchange(request[0], URI(request[1]), Headers(headers), ByteArrayInputStream(body), client.getOutputStream()))
        } catch (_: Exception) {
        }
    }

    companion object {
        @Suppress("UNUSED_PARAMETER")
        fun create(bind: InetSocketAddress, backlog: Int): HttpServer = HttpServer(bind)
    }
}
