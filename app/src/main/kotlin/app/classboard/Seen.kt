package app.classboard

import android.util.Log

/**
 * 긴급 공지 "확인": 칠판 앞에 있는 사람이 띠의 "확인"이나 알림판의 "긴급 확인"을 눌렀다는 표시.
 * (칠판이 공지를 받았다는 "전달됨"은 앱이 저절로 남긴다. BoardService.ackNew)
 * 기기에 적어 두고, 서버의 v2/seen/<반 코드>/<공지>에 누른 시각을 한 번 남긴다. 입력 페이지가 "확인 09:12"로 보여 준다.
 */
object Seen {
    /** 지금 받아 둔 긴급 공지면 확인한 것으로 적는다. 새로 적었으면 true. */
    fun mark(prefs: Prefs, id: String): Boolean {
        if (id.isBlank() || id.length > 64 || id in prefs.seen) return false
        if (Notices.parse(prefs.noticesJson).none { it.id == id && it.urgent }) return false
        prefs.seen = prefs.seen + id
        prefs.seenTodo = prefs.seenTodo + id
        return true
    }

    /** 내려간 공지의 표시는 버린다. */
    fun prune(prefs: Prefs, ids: Set<String>) {
        val seen = prefs.seen
        if (!ids.containsAll(seen)) prefs.seen = seen.intersect(ids)
        val todo = prefs.seenTodo
        if (!ids.containsAll(todo)) prefs.seenTodo = todo.intersect(ids)
    }

    /** 아직 서버에 남기지 못한 것을 남긴다. 인터넷이 끊겨 못 남긴 것은 다음에 다시 한다. 화면을 그리는 스레드에서 부르지 않는다. */
    @Synchronized
    fun push(prefs: Prefs, client: RtdbClient? = null) {
        val todo = prefs.seenTodo
        if (todo.isEmpty() || !prefs.configured) return
        val code = prefs.classCode
        val c = client ?: RtdbClient(prefs.dbUrl)
        val done = HashSet<String>()
        for (id in todo) {
            try {
                val rc = c.put("v2/seen/$code/$id", """{".sv":"timestamp"}""").code
                // 200 = 기록됨. 401/403 = 이미 기록돼 있거나(한 번만 쓸 수 있다) 그 사이 공지가 내려갔거나, 보안 규칙이 예전 것이다
                if (rc == 200 || rc == 401 || rc == 403) done.add(id)
            } catch (e: Exception) {
                Log.w("Classboard", "seen failed: $e")
            }
        }
        if (done.isNotEmpty() && code == prefs.classCode) prefs.seenTodo = prefs.seenTodo - done
    }
}
