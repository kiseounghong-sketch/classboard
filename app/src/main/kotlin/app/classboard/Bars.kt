package app.classboard

import android.app.AlertDialog
import android.app.Dialog
import android.graphics.Color
import android.view.Gravity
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

/**
 * 고르기·등록 창을 화면 가운데가 아니라 아래쪽에 띄운다. 칠판이 커서 가운데 위로는 손이 잘 닿지 않는다.
 * 글을 쓸 때 화면 자판이 올라오면 창은 자판 위로 밀려 올라간다.
 */
internal fun Dialog.low(): Dialog = apply {
    window?.let { w ->
        w.setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
        w.attributes = w.attributes.apply { y = (context.resources.displayMetrics.heightPixels * 0.06f).toInt() }
    }
}

/** [low] 로 띄운다. */
internal fun AlertDialog.Builder.showLow(): AlertDialog = create().also { it.low(); it.show() }
