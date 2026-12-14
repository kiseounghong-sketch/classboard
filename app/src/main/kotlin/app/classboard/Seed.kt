package app.classboard

import android.content.Context
import org.json.JSONObject
import java.time.LocalDate

/**
 * 앱에 함께 담아 둔 급식과 학사일정(assets/seed.json). 칠판이 나이스에 접속하지 못할 때 대신 보여 준다.
 * 빌드할 때 -PseedFile=파일 을 주면 담기고(tools/neis-seed.py 가 만든다), 주지 않으면 이 기능은 아무 일도 하지 않는다.
 * 나이스에서 받은 것이 있으면 언제나 그쪽이 먼저다.
 */
object Seed {
    /** address 는 학교의 도로명주소(없으면 빈 글): 날씨를 받을 시·군을 알아내는 데만 쓴다. */
    class Data(val madeAt: String, val school: Meals.School, val meals: Map<String, Meals.Day>, val schedule: Schedule.Stored?, val address: String = "")

    /** 담아 둔 파일의 글을 읽는 곳. 시험에서는 바꿔 끼운다. */
    @Volatile var source: (Context) -> String? = { ctx ->
        try { ctx.assets.open("seed.json").bufferedReader(Charsets.UTF_8).use { it.readText() } } catch (_: Exception) { null }
    }

    @Volatile private var loaded = false
    @Volatile private var data: Data? = null

    fun get(ctx: Context): Data? {
        if (!loaded) synchronized(this) {
            if (!loaded) {
                data = source(ctx)?.let(::parse)
                loaded = true
            }
        }
        return data
    }

    /** 시험용: 다음에 다시 읽게 한다. */
    fun reset() = synchronized(this) { loaded = false; data = null }

    /** 나이스가 준 줄을 그대로 담은 파일을 읽는다. 모양이 틀리면 없는 것으로 본다. */
    fun parse(json: String): Data? = try {
        val o = JSONObject(json)
        val s = o.getJSONObject("school")
        val school = Meals.School(s.getString("office"), s.getString("code"), s.optString("name"), s.optString("region"), s.optString("kind"))
        val meals = HashMap<String, Meals.Day>()
        o.optJSONObject("meals")?.let { m ->
            for (date in m.keys()) m.optJSONArray(date)?.let { meals[date] = Meals.dayFromRows(it, date) }
        }
        val schedule = o.optJSONObject("schedule")?.let { sc ->
            Schedule.Stored(LocalDate.parse(sc.getString("from")), LocalDate.parse(sc.getString("to")), Schedule.parse(sc.getJSONArray("rows")).sortedBy { it.date })
        }
        Data(o.optString("madeAt"), school, meals, schedule, s.optString("address"))
    } catch (_: Exception) {
        null
    }

    /** 학교를 아직 정하지 않은 칠판이면 담아 둔 학교로 정한다. 담아 둔 파일 하나에 한 번만 한다(사람이 연결을 끊으면 그대로 둔다). */
    fun applyOnce(prefs: Prefs) {
        val d = get(prefs.app) ?: return
        if (prefs.seedApplied == d.madeAt) return
        prefs.seedApplied = d.madeAt
        if (Meals.school(prefs) == null) Meals.saveSchool(prefs, d.school.copy(fromComci = Meals.MANUAL))
    }

    /** 지금 연결된 학교가 담아 둔 학교와 같을 때만 그 자료를 준다. */
    fun forSchool(prefs: Prefs): Data? {
        val d = get(prefs.app) ?: return null
        val s = Meals.school(prefs) ?: return null
        return d.takeIf { s.office == d.school.office && s.code == d.school.code }
    }
}
