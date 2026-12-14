package app.classboard

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** 칠판 전원이 켜지면 자동으로 공지 받기를 시작한다. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        BoardService.start(context)
    }
}
