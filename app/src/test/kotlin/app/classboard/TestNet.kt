package app.classboard

import java.io.IOException

/** 시험이 진짜 나이스·날씨 서버에 가지 않게 막는다. 앞선 시험이 남긴 스레드가 뒤 시험을 붙잡는 일도 함께 막는다. */
object TestNet {
    val offline: (String) -> String = { throw IOException("시험에서는 나이스에 가지 않는다") }

    fun block() {
        Meals.http = offline
        Weather.http = { throw IOException("시험에서는 날씨를 받으러 가지 않는다") }
        PageSync.http = { _, _ -> throw IOException("시험에서는 알림판 화면을 받으러 가지 않는다") }
        // 앞선 시험에서 시작한 받기가 끝날 때까지 잠깐 기다린다 (막아 두었으니 곧 끝난다)
        val end = System.currentTimeMillis() + 5_000
        while ((NeisSync.busy || PageSync.busy) && System.currentTimeMillis() < end) Thread.sleep(20)
    }
}
