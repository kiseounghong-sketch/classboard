# 컴시간 연동 코드는 이름 바꾸기·걷어 내기에서 뺀다 (기기 없이 확인한 코드와 같은 모양으로 넣기 위해).
-keep class app.classboard.comcigan.** { *; }

# 알림판 화면(자바스크립트)에서 이름으로 부르는 것들: 이름을 바꾸거나 걷어 내면 화면이 자료를 받지 못한다.
-keepclassmembers class app.classboard.BoardActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
