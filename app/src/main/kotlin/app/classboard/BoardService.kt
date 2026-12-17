package app.classboard

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * 칠판이 켜져 있는 동안 계속 도는 서비스.
 *  - 공지를 실시간으로 받아 기기에 저장하고 위젯과 알림판 화면을 갱신한다.
 *  - 시간표(컴시간)와 급식(나이스)을 때맞춰 다시 받아 둔다.
 *  - 예약 시각/만료 시각이 되면 화면을 바꾼다.
 *  - 긴급 공지는 화면 위쪽 띠로 띄운다.
 *  - 1분마다 "칠판 켜져 있음" 신호를 보낸다 (입력 페이지에 표시됨).
 */
class BoardService : Service() {
    private lateinit var prefs: Prefs
    private lateinit var banner: BannerOverlay
    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    private val photos = Executors.newSingleThreadExecutor()

    @Volatile private var running = false
    @Volatile private var client: RtdbClient? = null
    @Volatile private var configVersion = 0
    private var streamThread: Thread? = null
    private var lastSignature: String? = null
    private var lastHeartbeat = 0L
    @Volatile private var timetableBusy = false
    @Volatile private var neisBusy = false

    private val tick = object : Runnable {
        override fun run() {
            refresh()
            if (System.currentTimeMillis() - lastHeartbeat >= HEARTBEAT_MS) heartbeat()
            refreshTimetableIfDue()
            refreshNeisIfDue()
            refreshPageIfDue()
            refreshPostersIfDue()
            if (prefs.homeReturn) runCatching { HomeReturn.check(this@BoardService, prefs) } // 칠판 회사 홈 화면에 오래 머물면 알림판으로
            main.postDelayed(this, TICK_MS)
        }
    }

    /** 예약 시각·만료 시각에 딱 맞춰 화면을 바꾸기 위한 일회성 갱신. */
    private val refreshAtTransition = Runnable { refresh() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        banner = BannerOverlay(this) { n ->
            // 띠의 "확인": 알림판 화면의 "긴급 확인"과 같다
            if (Seen.mark(prefs, n.id)) { prefs.bumpRevision(); submit { Seen.push(prefs) } }
        }
        prefs.connected = false
        if (prefs.appVersion != BuildConfigCompat.VERSION) {
            // 새 판을 처음 돌릴 때: 예전 판이 못 받고 미뤄 둔 것을 기다리지 않고 곧바로 다시 받는다
            prefs.appVersion = BuildConfigCompat.VERSION
            prefs.mealSchoolTriedAt = 0L
            prefs.mealsTriedAt = 0L
            prefs.scheduleTriedAt = 0L
        }
        Seed.applyOnce(prefs)
        startInForeground()
        running = true
        streamThread = Thread({ streamLoop() }, "classboard-stream").also { it.start() }
        main.post(tick)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_RECONFIG -> {
                configVersion++
                lastSignature = null
                client?.cancelStream()
                refresh()
            }
            ACTION_TEST_BANNER -> banner.show(
                Notice("test-${System.currentTimeMillis()}", "긴급 띠 시험입니다. 10초 뒤 저절로 사라집니다.", true, 0, 0, "", 10),
                prefs.textScale, prefs.soundOn,
            )
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        main.removeCallbacksAndMessages(null)
        client?.cancelStream()
        streamThread?.interrupt()
        writer.shutdownNow()
        photos.shutdownNow()
        banner.clear()
        prefs.connected = false
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 실시간 수신

    private fun streamLoop() {
        var backoff = 2_000L
        while (running) {
            if (!prefs.configured) {
                sleep(3_000); continue
            }
            val version = configVersion
            val code = prefs.classCode
            val c = RtdbClient(prefs.dbUrl)
            client = c
            try {
                c.stream(
                    "v2/classes/$code",
                    onOpen = {
                        backoff = 2_000L
                        prefs.connected = true
                        main.post { heartbeat() }
                    },
                    onEvent = { event, path, data ->
                        if (version != configVersion) throw java.io.IOException("config changed")
                        if (event == "put" && path == "/") {
                            onClassData(c, code, data)
                        } else {
                            // 일부만 바뀐 경우: 데이터가 작으므로 통째로 다시 읽는 편이 단순하고 안전하다.
                            val r = c.get("v2/classes/$code")
                            if (r.code == 200) onClassData(c, code, r.body)
                        }
                    },
                )
            } catch (e: Exception) {
                Log.w(TAG, "stream ended: $e")
            }
            client = null
            prefs.connected = false
            main.post { NoticeWidget.refreshAll(this) }
            if (!running) break
            if (version != configVersion) continue
            sleep(backoff)
            backoff = (backoff * 2).coerceAtMost(30_000L)
        }
    }

    @Volatile private var postersBusy = false
    private var postersTriedAt = 0L
    private var postersWait = POSTER_RETRY_MS

    /**
     * 받지 못한 포스터가 있으면 1분 뒤에 다시 받아 본다 (3.13). 또 못 받으면 2분, 4분 … 30분까지 늘려 데이터를 아낀다.
     * 전에는 반 자료가 다시 바뀔 때까지 기다려서, 처음 받을 때 인터넷이 잠깐 끊기면 그 포스터가 칠판에 끝내 붙지 않았다.
     */
    private fun refreshPostersIfDue() {
        if (!prefs.configured || postersBusy) return
        val now = System.currentTimeMillis()
        val wanted = Notices.parse(prefs.noticesJson).filter { it.poster != null && (it.expireAt == 0L || now < it.expireAt) }
            .sortedBy { it.showAt }.take(PhotoStore.POSTER_MAX)
        if (wanted.none { !PhotoStore.hasPoster(prefs, it.poster!!.id) }) { postersTriedAt = now; postersWait = POSTER_RETRY_MS; return }
        if (now - postersTriedAt < postersWait) return
        if (postersTriedAt != 0L) postersWait = (postersWait * 2).coerceAtMost(30 * 60_000L)
        postersTriedAt = now
        postersBusy = true
        val code = prefs.classCode
        val c = RtdbClient(prefs.dbUrl)
        try {
            photos.execute {
                try {
                    if (PhotoStore.syncPosters(prefs, c, code, Notices.parse(prefs.noticesJson), System.currentTimeMillis())) prefs.bumpRevision()
                } finally { postersBusy = false }
            }
        } catch (_: Exception) { postersBusy = false }
    }

    /** 반 자료(공지, 수행평가, 가정통신문, 생일, 청소 구역, 칸 켜고 끄기)를 통째로 받아 저장한다. */
    private fun onClassData(c: RtdbClient, code: String, json: String) {
        if (code != prefs.classCode) return
        val node = try { JSONObject(json) } catch (_: Exception) { JSONObject() } // 아직 아무것도 없는 반은 "null"
        prefs.classJson = node.toString()
        prefs.noticesJson = node.optJSONObject("notices")?.toString() ?: "{}"
        prefs.className = node.optString("name")
        ackNew(c, code)
        main.post { refresh() }
        // 액자 사진과 포스터 그림은 따로 받는다 (공지보다 크고, 한 번 받으면 그만이다). 포스터를 새로 받으면 화면을 다시 그린다
        try {
            photos.execute {
                PhotoStore.syncCloud(prefs, c, code, node)
                if (PhotoStore.syncPosters(prefs, c, code, Notices.parse(prefs.noticesJson), System.currentTimeMillis())) prefs.bumpRevision()
            }
        } catch (_: Exception) {}
    }

    /** 새로 받은 공지마다 "칠판에 전달됨" 표시를 남긴다. */
    private fun ackNew(c: RtdbClient, code: String) {
        val ids = Notices.parse(prefs.noticesJson).map { it.id }.toSet()
        Seen.prune(prefs, ids)
        submit { Seen.push(prefs, c) } // 인터넷이 끊겨 못 남긴 "확인"이 있으면 지금 남긴다
        val acked = prefs.acked.intersect(ids).toMutableSet()
        val todo = ids - acked
        prefs.acked = acked
        if (todo.isEmpty()) return
        submit {
            val done = HashSet<String>()
            for (id in todo) {
                try {
                    val rc = c.put("v2/acks/$code/$id", """{".sv":"timestamp"}""").code
                    // 200 = 기록됨, 401/403 = 이미 기록돼 있음(규칙상 한 번만 쓸 수 있다).
                    if (rc == 200 || rc == 401 || rc == 403) done.add(id)
                } catch (e: Exception) {
                    Log.w(TAG, "ack failed: $e")
                }
            }
            if (done.isNotEmpty()) prefs.acked = prefs.acked + done
        }
    }

    private fun heartbeat() {
        lastHeartbeat = System.currentTimeMillis()
        if (!prefs.configured) return
        val c = RtdbClient(prefs.dbUrl)
        val code = prefs.classCode
        submit {
            try {
                val sent = System.currentTimeMillis()
                val r = c.put("v2/presence/$code", """{"seen":{".sv":"timestamp"},"ver":"${BuildConfigCompat.VERSION}"}""")
                if (r.code == 200) {
                    // 응답에 서버가 기록한 실제 시각이 담겨 온다. 칠판 시계가 틀려도 예약/만료가 맞도록 차이를 저장한다.
                    val server = JSONObject(r.body).optLong("seen", 0L)
                    if (server > 0) {
                        val local = (sent + System.currentTimeMillis()) / 2
                        val off = server - local
                        prefs.clockOffset = if (Math.abs(off) > 5_000) off else 0L
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "heartbeat failed: $e")
            }
            // 학교 공통 자료(오늘 일과, 일과표, 방과후 휴강, 시험·방학)도 이때 함께 읽어 둔다
            try {
                val r = c.get("v2/school")
                if (r.code == 200 && code == prefs.classCode) {
                    val before = prefs.schoolJson
                    prefs.schoolJson = if (r.body.trim().startsWith("{")) r.body.trim() else ""
                    if (prefs.schoolJson != before) main.post { refresh() }
                }
            } catch (e: Exception) {
                Log.w(TAG, "school data fetch failed: $e")
            }
        }
    }

    // ---------------------------------------------------------------- 화면 갱신

    /** 지금 보여야 할 공지를 계산해서, 바뀌었으면 위젯을 갱신하고 새 긴급 공지는 띠로 띄운다. */
    private fun refresh() {
        val now = prefs.now()
        val all = Notices.parse(prefs.noticesJson)
        val active = Notices.active(all, now)

        // 위젯에 보이는 것이 하나라도 바뀌면 다시 그린다 (날짜가 넘어가면 급식과 학사일정 줄도 바뀐다)
        val sig = Notices.signature(active, now) + "#" + prefs.connected + "#" + prefs.configured +
            "#" + Timetable.signature(prefs, now) + "#" + (now + 9 * 3_600_000L) / 86_400_000L +
            "#" + prefs.mealsJson.hashCode() + "#" + prefs.scheduleJson.hashCode() + "#" + Cloud.signature(prefs) +
            "#" + prefs.perfsJson.hashCode() + "#" + prefs.textScale + "#" + Cloud.mealNow(prefs, now) +
            "#" + Cloud.periodNow(prefs, now) // "1교시" 공지가 수업 시작에 "지금!"으로 바뀐다
        if (sig != lastSignature) {
            lastSignature = sig
            NoticeWidget.refreshAll(this)
            prefs.bumpRevision() // 열려 있는 알림판 화면도 다시 그린다 (예약한 공지가 뜨거나 내려갈 때)
        }

        val ids = all.map { it.id }.toSet()
        val bannered = prefs.bannered.intersect(ids).toMutableSet()
        var changed = bannered.size != prefs.bannered.size
        for (n in active) {
            if (n.id in bannered || !Notices.shouldBanner(n, now)) continue
            banner.show(n, prefs.textScale, prefs.soundOn)
            bannered.add(n.id)
            changed = true
        }
        if (changed) prefs.bannered = bannered

        // 다음 예약/만료 시각이 10초 주기 점검보다 먼저 오면 그 시각에 맞춰 한 번 더 갱신한다.
        main.removeCallbacks(refreshAtTransition)
        val next = all.flatMap { listOf(it.showAt, it.expireAt) }.filter { it > now }.minOrNull()
        if (next != null && next - now < TICK_MS) main.postDelayed(refreshAtTransition, next - now + 100)
    }

    // ---------------------------------------------------------------- 시간표

    /** 컴시간을 연결해 두었으면 때맞춰 시간표를 다시 받아 온다 (받는 간격은 Timetable.refreshDue 참고). */
    private fun refreshTimetableIfDue() {
        if (timetableBusy) return
        val selection = Timetable.selection(prefs) ?: return
        val now = System.currentTimeMillis()
        val thisWeek = Timetable.refreshDue(Timetable.snapshot(prefs), selection, prefs.timetableTriedAt, now)
        // 이번 주에 남은 수업일이 없으면(금요일·주말) 종례 화면에 보일 다음 주 시간표도 받아 둔다.
        val nextWeek = !thisWeek && Timetable.nextWeekDue(prefs, prefs.now())
        if (!thisWeek && !nextWeek) return
        timetableBusy = true
        if (thisWeek) prefs.timetableTriedAt = now else prefs.timetableNextTriedAt = prefs.now()
        Thread({
            try {
                val snapshot = Timetable.client.fetch(selection, if (thisWeek) 0 else 1)
                // 받는 사이에 다른 반으로 바꿨으면 버린다.
                if (Timetable.selection(prefs) == selection) {
                    if (thisWeek) {
                        prefs.timetableJson = Timetable.toJson(snapshot)
                        prefs.timetableError = ""
                    } else {
                        prefs.timetableNextJson = Timetable.toJson(snapshot)
                    }
                }
            } catch (e: Exception) {
                if (!thisWeek) {
                    // 다음 주 시간표는 아직 안 올라왔을 수 있다. 3시간 뒤에 다시 해 본다.
                    Log.w(TAG, "next week timetable not available: $e")
                    return@Thread
                }
                Log.w(TAG, "timetable fetch failed: $e")
                prefs.timetableError = Timetable.describe(e)
                // 너무 잦다고 막힌 경우에는 더 오래 쉰다.
                if (e is app.classboard.comcigan.ComciganRateLimited) prefs.timetableTriedAt = now + 30 * 60_000L
            } finally {
                timetableBusy = false
                main.post { if (running) refresh() }
            }
        }, "classboard-timetable").start()
    }

    // ---------------------------------------------------------------- 급식과 학사일정

    /** 나이스에서 받을 때가 된 것(급식 학교 찾기, 오늘 급식, 학사일정)이 있으면 받아 온다. 받는 차례와 간격은 NeisSync 참고. */
    private fun refreshNeisIfDue() {
        if (neisBusy || !NeisSync.due(prefs)) return
        neisBusy = true
        Thread({
            try {
                NeisSync.sync(prefs)
            } catch (e: Exception) {
                Log.w(TAG, "neis sync failed: $e")
            } finally {
                neisBusy = false
                main.post { if (running) refresh() }
            }
        }, "classboard-neis").start()
    }

    // ---------------------------------------------------------------- 알림판 화면

    /** 새 알림판 화면이 올라왔는지 때맞춰 확인한다 (PageSync). 받으면 열려 있는 알림판 화면이 바꿔 띄운다. */
    private fun refreshPageIfDue() {
        if (PageSync.due(this, prefs)) PageSync.start(this, prefs, "classboard-page")
    }

    // ---------------------------------------------------------------- 기타

    private fun submit(block: () -> Unit) {
        try { writer.execute(block) } catch (_: Exception) {}
    }

    private fun sleep(ms: Long) {
        try { Thread.sleep(ms) } catch (_: InterruptedException) {}
    }

    private fun startInForeground() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, BoardActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "교실 알림판 실행", NotificationManager.IMPORTANCE_MIN)
            )
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION") Notification.Builder(this)
        }
        val n = builder.setSmallIcon(R.drawable.ic_stat_notice)
            .setContentTitle("교실 알림판")
            .setContentText("알림판이 켜져 있습니다")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(1, n)
        }
    }

    companion object {
        private const val TAG = "Classboard"
        private const val CHANNEL = "running"
        private const val TICK_MS = 10_000L
        private const val POSTER_RETRY_MS = 60_000L
        private const val HEARTBEAT_MS = 60_000L
        const val ACTION_RECONFIG = "app.classboard.RECONFIG"
        const val ACTION_TEST_BANNER = "app.classboard.TEST_BANNER"

        fun start(ctx: Context, action: String? = null) {
            val i = Intent(ctx, BoardService::class.java).setAction(action)
            try {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            } catch (e: Exception) {
                // 백그라운드에서 시작이 막힌 경우: 앱을 한 번 열면 다시 시작된다.
                Log.w(TAG, "service start blocked: $e")
            }
        }
    }
}

object BuildConfigCompat {
    const val VERSION = "3.13"
}
