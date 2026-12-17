package app.classboard

import android.content.Context
import android.content.SharedPreferences

/** 설정과 마지막으로 받은 공지를 기기에 저장한다 (칠판이 꺼졌다 켜져도, 인터넷이 잠깐 끊겨도 보이게). */
class Prefs(ctx: Context) {
    val app: Context = ctx.applicationContext
    val sp: SharedPreferences = app.getSharedPreferences("classboard", Context.MODE_PRIVATE)
    private val defaultDbUrl: String = ctx.getString(R.string.default_db_url)

    var dbUrl: String
        get() = sp.getString("dbUrl", null)?.takeIf { it.isNotBlank() } ?: defaultDbUrl
        set(v) = sp.edit().putString("dbUrl", RtdbClient.normalize(v)).apply()

    var classCode: String
        get() = sp.getString("classCode", "") ?: ""
        set(v) = sp.edit().putString("classCode", v.trim()).apply()

    val configured: Boolean get() = dbUrl.isNotBlank() && classCode.isNotBlank()

    var className: String
        get() = sp.getString("className", "") ?: ""
        set(v) = sp.edit().putString("className", v).apply()

    /** 마지막으로 받은 반 자료 통째(/v2/classes/{code}, JSON). 공지는 따로 noticesJson 에도 꺼내 둔다. */
    var classJson: String
        get() = sp.getString("classData", "") ?: ""
        set(v) = sp.edit().putString("classData", v).apply()

    /** 마지막으로 받은 학교 공통 자료(/v2/school, JSON). */
    var schoolJson: String
        get() = sp.getString("schoolData", "") ?: ""
        set(v) { if (v != schoolJson) sp.edit().putString("schoolData", v).apply() }

    /** 앱에 담아 둔 급식·학사일정(Seed)의 학교를 이미 적용했는지: 적용한 파일의 만든 날. */
    var seedApplied: String
        get() = sp.getString("seedApplied", "") ?: ""
        set(v) = sp.edit().putString("seedApplied", v).apply()

    var noticesJson: String
        get() = sp.getString("notices", "{}") ?: "{}"
        set(v) = sp.edit().putString("notices", v).apply()

    var connected: Boolean
        get() = sp.getBoolean("connected", false)
        set(v) { if (v != connected) sp.edit().putBoolean("connected", v).apply() }

    /** 서버 시계 - 기기 시계 (밀리초). 칠판 시계가 틀려도 예약/만료가 맞게 동작하도록. */
    var clockOffset: Long
        get() = sp.getLong("clockOffset", 0L)
        set(v) = sp.edit().putLong("clockOffset", v).apply()

    fun now(): Long = System.currentTimeMillis() + clockOffset

    /** 글자 크기 단계 0(작게)~3(아주 크게). */
    var textScale: Int
        get() = sp.getInt("textScale", 1).coerceIn(0, 3)
        set(v) = sp.edit().putInt("textScale", v.coerceIn(0, 3)).apply()

    /** 위젯에 놓을 칸과 차례 (WidgetParts 가 읽고 쓴다). 비어 있으면 기본 차례. */
    var widgetParts: String
        get() = sp.getString("widgetParts", "") ?: ""
        set(v) = sp.edit().putString("widgetParts", v).apply()

    var soundOn: Boolean
        get() = sp.getBoolean("soundOn", true)
        set(v) = sp.edit().putBoolean("soundOn", v).apply()

    var bannered: Set<String>
        get() = sp.getStringSet("bannered", emptySet())?.toSet() ?: emptySet()
        set(v) = sp.edit().putStringSet("bannered", v).apply()

    var acked: Set<String>
        get() = sp.getStringSet("acked", emptySet())?.toSet() ?: emptySet()
        set(v) = sp.edit().putStringSet("acked", v).apply()

    /** 사람이 "확인"을 누른 긴급 공지, 그리고 그 가운데 아직 서버에 남기지 못한 것 (Seen). */
    var seen: Set<String>
        get() = sp.getStringSet("seen", emptySet())?.toSet() ?: emptySet()
        set(v) = sp.edit().putStringSet("seen", v).apply()

    var seenTodo: Set<String>
        get() = sp.getStringSet("seenTodo", emptySet())?.toSet() ?: emptySet()
        set(v) = sp.edit().putStringSet("seenTodo", v).apply()

    /** 컴시간에서 고른 학교·학년·반 (JSON). 비어 있으면 시간표를 쓰지 않는다. */
    var comciSelection: String
        get() = sp.getString("comci", "") ?: ""
        set(v) = sp.edit().putString("comci", v).apply()

    /** 마지막으로 받은 한 주 시간표 (JSON). */
    var timetableJson: String
        get() = sp.getString("timetable", "") ?: ""
        set(v) = sp.edit().putString("timetable", v).apply()

    /** 마지막으로 시간표를 받으려고 한 때. 너무 자주 받지 않게 한다. */
    var timetableTriedAt: Long
        get() = sp.getLong("timetableTriedAt", 0L)
        set(v) = sp.edit().putLong("timetableTriedAt", v).apply()

    /** 마지막으로 받을 때 생긴 문제 (없으면 빈 글). */
    var timetableError: String
        get() = sp.getString("timetableError", "") ?: ""
        set(v) = sp.edit().putString("timetableError", v).apply()

    /** 이번 주에 남은 수업일이 없을 때 받아 두는 다음 주 시간표 (JSON). 종례 화면의 "월요일 시간표"에 쓴다. */
    var timetableNextJson: String
        get() = sp.getString("timetableNext", "") ?: ""
        set(v) = sp.edit().putString("timetableNext", v).apply()

    var timetableNextTriedAt: Long
        get() = sp.getLong("timetableNextTriedAt", 0L)
        set(v) = sp.edit().putLong("timetableNextTriedAt", v).apply()

    /** 급식을 받아 올 나이스 학교 (JSON). 비어 있으면 급식을 쓰지 않는다. */
    var mealSchool: String
        get() = sp.getString("mealSchool", "") ?: ""
        set(v) = sp.edit().putString("mealSchool", v).apply()

    /** 마지막으로 받은 하루치 급식 (JSON). */
    var mealsJson: String
        get() = sp.getString("meals", "") ?: ""
        set(v) = sp.edit().putString("meals", v).apply()

    /** 오늘 다음으로 급식이 있는 날의 급식 (JSON). 알림판에서 급식을 넘겨 볼 때 쓴다. */
    var mealsNextJson: String
        get() = sp.getString("mealsNext", "") ?: ""
        set(v) = sp.edit().putString("mealsNext", v).apply()

    var mealsTriedAt: Long
        get() = sp.getLong("mealsTriedAt", 0L)
        set(v) = sp.edit().putLong("mealsTriedAt", v).apply()

    /** 급식 학교를 저절로 찾아보려고 한 때. */
    var mealSchoolTriedAt: Long
        get() = sp.getLong("mealSchoolTriedAt", 0L)
        set(v) = sp.edit().putLong("mealSchoolTriedAt", v).apply()

    // ---- 날씨 (Weather): 눈 오는 날 테마
    /** 날씨를 받을 곳(학교가 있는 시·군·구의 이름과 좌표, 어느 학교의 것인지). */
    var weatherPlace: String
        get() = sp.getString("weatherPlace", "") ?: ""
        set(v) = sp.edit().putString("weatherPlace", v).apply()

    var weatherPlaceTriedAt: Long
        get() = sp.getLong("weatherPlaceTriedAt", 0L)
        set(v) = sp.edit().putLong("weatherPlaceTriedAt", v).apply()

    /** 마지막으로 받은 날씨 (눈·비·없음, 지금 내리는지, 받은 때). */
    var weatherJson: String
        get() = sp.getString("weather", "") ?: ""
        set(v) = sp.edit().putString("weather", v).apply()

    var weatherTriedAt: Long
        get() = sp.getLong("weatherTriedAt", 0L)
        set(v) = sp.edit().putLong("weatherTriedAt", v).apply()

    var weatherError: String
        get() = sp.getString("weatherError", "") ?: ""
        set(v) = sp.edit().putString("weatherError", v).apply()

    /** 급식 학교를 저절로 찾다가 생긴 문제 (없으면 빈 글). */
    var mealSchoolError: String
        get() = sp.getString("mealSchoolError", "") ?: ""
        set(v) = sp.edit().putString("mealSchoolError", v).apply()

    /** 나이스에서 받아 둔 학사일정 (JSON). 급식 학교와 같은 학교의 것이다. */
    var scheduleJson: String
        get() = sp.getString("schedule", "") ?: ""
        set(v) = sp.edit().putString("schedule", v).apply()

    var scheduleTriedAt: Long
        get() = sp.getLong("scheduleTriedAt", 0L)
        set(v) = sp.edit().putLong("scheduleTriedAt", v).apply()

    var scheduleError: String
        get() = sp.getString("scheduleError", "") ?: ""
        set(v) = sp.edit().putString("scheduleError", v).apply()

    /** 마지막으로 돌린 앱의 판. 새 판을 처음 돌릴 때 "다음에 받을 때"를 지워 곧바로 다시 받게 한다. */
    var appVersion: String
        get() = sp.getString("appVersion", "") ?: ""
        set(v) = sp.edit().putString("appVersion", v).apply()

    /** 마지막으로 급식을 받을 때 생긴 문제 (없으면 빈 글). */
    var mealsError: String
        get() = sp.getString("mealsError", "") ?: ""
        set(v) = sp.edit().putString("mealsError", v).apply()

    /** 칠판에서 등록한 수행평가 (JSON 목록). */
    var perfsJson: String
        get() = sp.getString("perfs", "[]") ?: "[]"
        set(v) = sp.edit().putString("perfs", v).apply()

    /** 알림판 화면을 예시 자료로 채워 보여 줄지 (칠판에서 화면 모양을 먼저 확인할 때). */
    var demo: Boolean
        get() = sp.getBoolean("demo", false)
        set(v) = sp.edit().putBoolean("demo", v).apply()

    /** 즐겨찾는 앱: 패키지 이름을 쉼표로 이은 것(고른 순서대로). 알림판과 위젯 아래쪽에 놓인다 (FavApps). */
    var apps: String
        get() = sp.getString("apps", "") ?: ""
        set(v) = sp.edit().putString("apps", v).apply()

    /** 액자 사진: 입력 페이지에서 올려 받아 둔 사진 목록 (JSON, PhotoStore). */
    var photosCloud: String
        get() = sp.getString("photos", "[]") ?: "[]"
        set(v) = sp.edit().putString("photos", v).apply()

    /** 액자 사진: 칠판에서 고른 사진 목록 (JSON, PhotoStore). */
    var photosLocal: String
        get() = sp.getString("photosLocal", "[]") ?: "[]"
        set(v) = sp.edit().putString("photosLocal", v).apply()

    /** 알림판 화면(웹 화면)에서 마지막으로 난 오류. 설정 화면 아래에 보여 준다. */
    var pageError: String
        get() = sp.getString("pageError", "") ?: ""
        set(v) = sp.edit().putString("pageError", v).apply()

    /** 칠판 회사 홈 화면에 1분 넘게 머물면 알림판을 다시 띄울지 (HomeReturn). 처음에는 꺼져 있다. */
    var homeReturn: Boolean
        get() = sp.getBoolean("homeReturn", false)
        set(v) = sp.edit().putBoolean("homeReturn", v).apply()

    // ---- 알림판 화면을 인터넷에서 새로 받기 (PageSync)
    private fun text(key: String) = sp.getString(key, "") ?: ""
    private fun put(key: String, v: String) { if (v != text(key)) sp.edit().putString(key, v).apply() }

    /** 새 화면을 자동으로 받을지. 끄면 앱에 든 화면만 쓴다. */
    var screenAuto: Boolean
        get() = sp.getBoolean("screenAuto", true)
        set(v) = sp.edit().putBoolean("screenAuto", v).apply()
    /** 마지막으로 확인해 본 때(기기 시계)와, 서버에서 답을 받은 때. */
    var screenTriedAt: Long
        get() = sp.getLong("screenTriedAt", 0L)
        set(v) = sp.edit().putLong("screenTriedAt", v).apply()
    var screenCheckedAt: Long
        get() = sp.getLong("screenCheckedAt", 0L)
        set(v) = sp.edit().putLong("screenCheckedAt", v).apply()
    /** 마지막으로 본 화면 파일의 ETag (같으면 다시 받지 않는다). */
    var screenEtag: String get() = text("screenEtag"); set(v) = put("screenEtag", v)
    /** 받아 둔 화면이 게시된 때(서버 시계, 밀리초)와 내용의 지문. */
    var screenModified: Long
        get() = sp.getLong("screenModified", 0L)
        set(v) = sp.edit().putLong("screenModified", v).apply()
    var screenHash: String get() = text("screenHash"); set(v) = put("screenHash", v)
    /** 받아 둔 화면이 앱에 든 화면과 내용이 같은지. */
    var screenSame: Boolean
        get() = sp.getBoolean("screenSame", false)
        set(v) = sp.edit().putBoolean("screenSame", v).apply()
    /** 띄워 보니 문제가 있던 화면의 지문과 그 까닭. */
    var screenBad: String get() = text("screenBad"); set(v) = put("screenBad", v)
    var screenBadWhy: String get() = text("screenBadWhy"); set(v) = put("screenBadWhy", v)
    /** 마지막으로 올라온 화면을 쓰지 않는 까닭(화면 파일이 아니거나, 새 앱이 있어야 하는 화면). */
    var screenProblem: String get() = text("screenProblem"); set(v) = put("screenProblem", v)
    /** 확인하지 못한 까닭(인터넷 문제). */
    var screenError: String get() = text("screenError"); set(v) = put("screenError", v)

    /** 알림판 화면을 다시 그리라는 신호. 값이 바뀌면 열려 있는 화면이 자료를 다시 읽는다. */
    fun bumpRevision() = sp.edit().putInt("rev", sp.getInt("rev", 0) + 1).apply()

    /** 반을 바꾸면 이전 반의 공지·기록을 지운다. */
    fun clearClassData() {
        sp.edit().remove("notices").remove("classData").remove("schoolData").remove("bannered").remove("acked").remove("seen").remove("seenTodo").remove("className")
            .putBoolean("connected", false).apply()
        PhotoStore.clearCloud(this)
        PhotoStore.clearPosters(this)
    }

    companion object {
        val ROW_SP = floatArrayOf(22f, 32f, 44f, 60f)
        val BANNER_SP = floatArrayOf(36f, 52f, 68f, 88f)
        val SCALE_LABELS = arrayOf("작게", "보통", "크게", "아주 크게")
    }
}
