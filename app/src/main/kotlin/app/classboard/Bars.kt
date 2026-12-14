package app.classboard

import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.Window
import android.view.WindowInsetsController
import android.view.WindowManager

/**
 * 화면 맨 위 상태 표시줄과 아래 내비게이션 줄을 어둡게 한다.
 * 밝은 테마 그대로 두면 칠판에서 상태 표시줄이 하얗게 떠서 시계와 아이콘이 보이지 않는다.
 */
object Bars {
    /** 칠판 테두리와 같은 거의 검은 빛깔 (board.html 의 예시 테두리 #10150f) */
    val COLOR = Color.rgb(0x10, 0x15, 0x0f)

    @Suppress("DEPRECATION")
    fun dark(window: Window) {
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS)
        window.statusBarColor = COLOR
        window.navigationBarColor = COLOR
        // 어두운 바탕이니 아이콘은 밝게: '밝은 표시줄' 표시를 지운다
        val view = window.decorView
        view.systemUiVisibility = view.systemUiVisibility and
            (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR).inv()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.setSystemBarsAppearance(
                0,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
            )
        }
    }
}
