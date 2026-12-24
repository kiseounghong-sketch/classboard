// 교실 알림판 - 입력 페이지 (교무실 PC / 휴대폰용)
// 파이어베이스 SDK 없이 REST 만 쓴다. 자료 구조는 docs/data-v2.md, 권한은 database.rules.json.
(function () {
"use strict";

// ------------------------------------------------------------------ 기본 도구

const $ = (id) => document.getElementById(id);
const cfg = window.CLASSBOARD_CONFIG || {};
const params = new URLSearchParams(location.search);
// 개발용: 내 컴퓨터의 파이어베이스 에뮬레이터에 붙는다 (http://localhost:xxxx/?emu).
const EMU = ["localhost", "127.0.0.1"].includes(location.hostname) && params.has("emu");
// 예시 화면: 설정을 넣지 않았거나 주소에 ?demo 가 있으면 아무 데도 접속하지 않고 메모리 속 자료로만 움직인다.
const DEMO = !EMU && (params.has("demo") || !(cfg.apiKey && cfg.databaseURL));

const DAY = 86_400_000;
const AFTER_SPAN = 31; // 방과후 휴강을 기간으로 넣을 때 한 번에 넣는 날 수
const BOARD_ON_MS = 150_000; // 칠판은 1분마다 신호를 보낸다. 2분 30초 안에 신호가 있으면 켜진 것으로 본다.
const KEEP_PAST_MS = 7 * DAY; // 내린 공지를 이만큼 두었다가 지운다
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
// 칠판 화면(board/board.html)의 기본 일과표와 같은 값
const DEFAULT_BELLS = {
  normal: { starts: ["08:40", "09:40", "10:40", "11:40", "13:20", "14:20", "15:20"], classMin: 50, clean: "16:10", closingEnd: "16:30" },
  short: { starts: ["08:40", "09:30", "10:20", "11:10", "12:50", "13:40", "14:30"], classMin: 40, clean: "15:10", closingEnd: "15:30" },
};
const DEFAULT_MOCK = {
  items: [
    { no: "1교시", sub: "국어", start: "08:40", end: "10:00" },
    { no: "2교시", sub: "수학", start: "10:30", end: "12:10" },
    { no: "", sub: "점심", start: "12:10", end: "13:00", rest: true },
    { no: "3교시", sub: "영어", start: "13:10", end: "14:20" },
    { no: "4교시", sub: "한국사", start: "14:50", end: "15:20" },
    { no: "5교시", sub: "탐구", start: "15:35", end: "16:37" },
  ],
  clean: "16:40", closingEnd: "17:00",
};
// ‘우리 반 > 칸 켜고 끄기’에 나오는 칸
const ON_KEYS = [
  ["tt", "시간표"], ["dday", "D-day (시험·방학·기념일)"], ["meal", "급식"], ["mealboth", "점심·저녁 함께 보기 (끄면 한 끼씩 보이고, 칠판에서 옆으로 넘겨 봅니다)"],
  ["ac", "방과후 휴강"], ["bday", "생일"], ["perf", "수행평가"], ["letter", "가정통신문"],
  ["hide", "수업 중 가림"], ["clean", "청소 구역 화면"], ["morning", "조회 화면 (1교시 전에 오늘·내일 공지와 오늘 시간표)"], ["closing", "종례 화면 (청소가 끝나면 오늘·내일 공지와 내일 시간표)"], ["photo", "앨범 사진"],
  ["focus", "시간대별 강조 (아침에는 시간표와 공지, 점심 전에는 급식 판에 테두리)"],
];
// ‘우리 반 > 미니 게임’에 나오는 것. 저장하는 이름(play, playhide, g…)은 처음 만든 때의 것 그대로다
const PLAY_KEYS = [
  ["play", "칠판에 미니 게임 단추 보이기"],
  ["playhide", "수업 시간에는 미니 게임 숨기기 (뽑기와 타이머는 남김)"],
];
const OFF_BY_DEFAULT = new Set(["mealboth", "play", "playhide"]); // 적혀 있지 않으면 꺼진 것으로 보는 칸
// 미니 게임 창에 보일 것: 뺀 것만 false 로 적는다(적혀 있지 않으면 보인다). 차례와 이름은 칠판 화면(board.html)의 GAMES 와 같다
const GAME_KEYS = [
  ["gDraw", "낙서장"], ["gPick", "뽑기"], ["gAsk", "오늘의 질문"], ["gOmok", "오목"], ["gChess", "체스"], ["gDots", "땅따먹기"], ["gQuiz", "오늘의 퀴즈"],
  ["gBall", "숫자 야구"], ["gSpeed", "순발력"], ["gCircle", "원 그리기"], ["gBlocks", "블록 쌓기"], ["gMerge", "숫자 합치기"], ["gTimer", "타이머"],
];
// 칠판 테마는 칸 켜고 끄기(on)에 참·거짓으로 적는다: 지금 깔린 칠판 앱이 on 의 참·거짓을 그대로 화면에 넘겨주기 때문이다
// 저장하는 이름은 처음 만든 테마(호두, 먹) 때의 것 그대로 둔다: 보안 규칙을 다시 붙여 넣지 않아도 되게 하려는 것
// 고를 수 있는 테마와 저장하는 이름. 시기별 테마와 바탕 테마(칠판 말고 셋). 칠판은 아무것도 적지 않는다.
// 둘 다 참으로 남아 있으면 칠판은 시기별 테마를 따르므로, 읽을 때도 시기별 테마를 먼저 찾는다(그래서 앞에 둔다)
// 스티커(밝은 테마)는 새 이름 없이 밤하늘과 모눈종이의 것을 함께 참으로 적는다(보안 규칙을 다시 붙여 넣지 않게). 그래서 이 둘보다 앞에 둔다
// 크레파스(밝은 테마)도 같은 식으로 조각보와 모눈종이의 것을 함께 참으로 적는다
// 상자 고양이는 밤하늘·조각보·모눈종이의 것 셋을, 하늘은 밤하늘과 조각보의 것 둘을 함께 참으로 적는다. 셋짜리가 둘짜리보다, 둘짜리가 하나짜리보다 앞에 와야 제 이름으로 읽힌다
// 도트 게임은 모눈종이의 것을 참으로, 밤하늘의 것을 거짓으로 적는다. 앞에 "!" 를 붙인 이름은 거짓으로 적고, 거짓일 때만 그 테마로 읽는다(다른 테마는 고르지 않은 이름을 지우기만 하고 거짓으로 적지 않는다).
// 모눈종이보다 앞에 와야 제 이름으로 읽힌다. 이것을 모르는 예전 칠판 화면에서는 모눈종이로 보인다
// 학교 축제 밤은 새 학기와 감사의 것을, 학교 축제 낮(밝은 테마)은 새 학기와 벚꽃의 것을, 독도는 졸업과 크리스마스의 것을, 호국보훈은 감사와 새해의 것을, 비 오는 날은 눈 오는 날과 크리스마스의 것을, 여름은 벚꽃과 눈 오는 날의 것을, 광복은 새해와 눈 오는 날의 것을, 한가위는 감사와 눈 오는 날의 것을, 한글날은 새 학기와 새해의 것을, 단풍은 벚꽃과 감사의 것을, 수능 응원은 졸업과 눈 오는 날의 것을, 시험기간은 졸업과 새해의 것을 함께 참으로 적는다. 그래서 맨 앞에 둔다
const THEME_KEYS = {
  fest: ["themeSprout", "themeThanks"], festday: ["themeSprout", "themeBlossom"], dokdo: ["themeGrad", "themeXmas"], memorial: ["themeThanks", "themeNewyear"], rain: ["themeSnow", "themeXmas"], summer: ["themeBlossom", "themeSnow"], liberty: ["themeNewyear", "themeSnow"], hangawi: ["themeThanks", "themeSnow"], hangul: ["themeSprout", "themeNewyear"], maple: ["themeBlossom", "themeThanks"], suneung: ["themeGrad", "themeSnow"], exam: ["themeGrad", "themeNewyear"],
  xmas: "themeXmas", newyear: "themeNewyear", grad: "themeGrad", sprout: "themeSprout", blossom: "themeBlossom", thanks: "themeThanks", snow: "themeSnow",
  catbox: ["themeNight", "themeWalnut", "themeInk"], haneul: ["themeNight", "themeWalnut"],
  sticker: ["themeNight", "themeInk"], crayon: ["themeWalnut", "themeInk"], pixel: ["themeInk", "!themeNight"], night: "themeNight", jogakbo: "themeWalnut", grid: "themeInk",
};
const themeKeys = (name) => [].concat(THEME_KEYS[name] || []);
const themeIn = (on) => Object.keys(THEME_KEYS).find((t) => themeKeys(t).every((k) => (k[0] === "!" ? on[k.slice(1)] === false : on[k] === true))) || "chalk";
const TEXT_MAX = 300;         // 공지 글자 수 상한 (보안 규칙과 같다). QR 링크를 붙인 뒤의 길이로 센다
const PHOTO_MAX = 6;          // 반마다 올릴 수 있는 사진 수
const PHOTO_SIDE = 1280;      // 긴 변을 이만큼으로 줄인다
const PHOTO_CHARS = 340_000;  // 사진 한 장의 글자 수 상한 (규칙은 360000). 무료 데이터베이스에 넣으려고 작게 줄인다
const POSTER_SIDE = 1800;     // 포스터는 칠판 가득 크게 보이므로 사진보다 크게 둔다 (긴 변)
const POSTER_CHARS = 950_000; // 포스터 한 장의 글자 수 상한 (규칙은 1000000)
const BY_MAX = 12;            // 보낸 사람 이름 길이 (규칙과 같다)
// 보내는 사람: 칠판 공지 줄 오른쪽 끝에 작게 보인다. 고른 것은 이 기기에 기억한다
const SENDERS = ["담임쌤", "국어쌤", "영어쌤", "수학쌤", "사회쌤", "과학쌤", "역사쌤", "체육쌤", "음악쌤", "미술쌤", "진로쌤", "보건쌤", "영양쌤", "학생회"];
// 공지 쓰기의 "더 넣기": 펼친 것은 이 기기에 기억한다(보낸 뒤에도 펼쳐 둔다)
const MORE = ["urgent", "poster", "link", "due", "time"];
const TABS = ["notice", "class", "school", "admin"];
// 탭 안의 항목. 한 번에 하나만 보인다. 이름은 index.html 의 sub-탭-항목(단추), item-탭-항목(내용)과 주소 뒤의 #탭/항목에 쓴다
const SUBS = {
  notice: ["send", "sent", "perf", "letter"],
  class: ["bday", "zones", "photo", "show", "games", "theme", "info"],
  school: ["day", "after", "dday", "bells", "mock"],
  admin: ["classes", "backup", "password", "device"],
};
// 예전에는 ‘일정’ 탭(plan)에 수행평가와 가정통신문이 있었다. 그때의 주소(#plan/…)와 기억해 둔 자리는 공지 탭의 같은 항목으로 보낸다
const movedPlace = (tab, item) => (tab === "plan" ? { tab: "notice", item: item === "letter" ? "letter" : "perf" } : { tab, item });

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "value") node.value = v;
    else if (k === "checked") node.checked = true;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

const pad = (n) => String(n).padStart(2, "0");
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
// "그날 끝" = 23:59:30. 서버 시계 보정값이 몇 밀리초씩 흔들려도 자정을 넘겨 표시되지 않도록 여유를 둔다.
const endOfDay = (ms) => { const d = new Date(ms); d.setHours(23, 59, 30, 0); return d.getTime(); };
const toLocalInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const parseLocal = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? t : null; };
const ymdToMs = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3], 12).getTime() : null; };
const msToYmd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v || "");
const toMin = (v) => +v.slice(0, 2) * 60 + +v.slice(3);
const fromMin = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
/** 그날 그 교시가 끝나는 때(ms). 그날을 단축수업·모의고사 날로 정해 두었으면 그 일과표를 따른다. 알 수 없으면 null */
function periodEnd(ymd, period) {
  const t = ymdToMs(ymd);
  if (t == null || !(period > 0)) return null;
  const school = state.school || {}, bells = school.bells || {}, day = school.day || {};
  const mode = day.date === ymd ? day.mode : "normal";
  let end = null;
  if (mode === "mock") {
    const it = ((bells.mock || DEFAULT_MOCK).items || []).find((x) => x && x.no === `${period}교시`);
    if (it && isTime(it.end)) end = toMin(it.end);
  } else {
    const kind = mode === "short" ? "short" : "normal", b = bells[kind] || DEFAULT_BELLS[kind], s = (b.starts || [])[period - 1];
    if (isTime(s)) end = toMin(s) + (Number(b.classMin) || DEFAULT_BELLS[kind].classMin);
  }
  return end == null ? null : startOfDay(t) + end * 60_000;
}
/** 일정 공지가 저절로 내려가는 때: 교시를 골랐으면 그 교시가 끝날 때, 날짜만 골랐으면 그날 끝 */
const eventEnd = (ymd, period) => periodEnd(ymd, period) ?? endOfDay(ymdToMs(ymd));

// 지금 시각은 언제나 서버 시계로 본다. 학교 PC 의 시계가 틀려도 예약·만료·"오늘"이 어긋나지 않는다.
let offset = 0; // 서버 시계 - 내 기기 시계
const serverNow = () => Date.now() + offset;
const today = () => msToYmd(serverNow());

function dayLabel(ms) {
  const diff = Math.round((startOfDay(ms) - startOfDay(serverNow())) / DAY);
  if (diff === 0) return "오늘";
  if (diff === 1) return "내일";
  if (diff === -1) return "어제";
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}
/** "오늘 15:30" */
function fmtTime(ms) {
  const d = new Date(ms);
  return `${dayLabel(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** 내리는 때: "오늘 끝" 또는 "내일 15:30" */
function fmtEnd(ms) {
  const d = new Date(ms);
  return d.getHours() === 23 && d.getMinutes() === 59 ? `${dayLabel(ms)} 끝` : fmtTime(ms);
}
/** "12/14(월)" */
function fmtYmd(ymd) {
  const t = ymdToMs(ymd);
  if (t == null) return ymd || "";
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
}
function daysTo(ymd) {
  const t = ymdToMs(ymd);
  return t == null ? null : Math.round((startOfDay(t) - startOfDay(serverNow())) / DAY);
}
function dday(ymd) {
  const days = daysTo(ymd);
  return days == null ? null : days > 0 ? `D-${days}` : days === 0 ? "D-DAY" : "지남";
}
function genCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"; // 헷갈리는 글자(0/o, 1/l/i) 제외
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const s = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** 방금 한 일의 결과를 그 버튼 옆에 글로 알린다. 잠시 뒤 지운다. */
const sayTimers = {};
const pop = { open: false }; // 공지 현황에서 연 공지 쓰기 창이 열려 있는지 (아래 openCompose)
function say(id, msg, bad) {
  const node = $(id);
  node.textContent = msg;
  node.classList.toggle("err", Boolean(bad));
  clearTimeout(sayTimers[id]);
  if (msg && !bad) sayTimers[id] = setTimeout(() => { node.textContent = ""; }, 6000);
}

const VIEWS = ["view-loading", "view-error", "view-password", "view-who", "view-newclass", "view-main"];
function show(view) {
  for (const v of VIEWS) $(v).hidden = v !== view;
  document.body.classList.toggle("side", view === "view-main"); // 넓은 화면에서 오른쪽에 미리보기 자리를 낸다
  if (view === "view-main") { renderPreview(); showChip(state.tab); }
}

// 이 기기에 남겨 두는 것(다시 열 때 비밀번호를 또 묻지 않게).
// 예시 화면이거나 저장소를 못 쓰는 곳에서는 열려 있는 동안만 기억한다.
const mem = {};
const store = {
  get(k) {
    if (!DEMO) try { const v = localStorage.getItem(`classboard.v2.${k}`); if (v != null) return v; } catch (e) { /* 메모리로 */ }
    return mem[k] ?? null;
  },
  set(k, v) {
    if (v == null) delete mem[k]; else mem[k] = v;
    if (DEMO) return;
    try { if (v == null) localStorage.removeItem(`classboard.v2.${k}`); else localStorage.setItem(`classboard.v2.${k}`, v); } catch (e) { /* 메모리로 */ }
  },
};

// ------------------------------------------------------------------ 비밀번호를 그대로 보내지 않기 위한 SHA-256

const SHA = (() => {
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  const frac = (x) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0;
  return { k: primes.map((p) => frac(Math.cbrt(p))), h: primes.slice(0, 8).map((p) => frac(Math.sqrt(p))) };
})();
function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const total = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(bytes.length / 536870912));
  view.setUint32(total - 4, (bytes.length << 3) >>> 0);
  const H = SHA.h.slice();
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA.k[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) >>> 0; });
  }
  return H.map((x) => x.toString(16).padStart(8, "0")).join("");
}
const pwHash = (pw) => sha256(`classboard|${pw}`);

// ------------------------------------------------------------------ 자료를 읽고 쓰는 곳 (파이어베이스 REST 또는 예시용 메모리)

const DB_URL = EMU ? "http://127.0.0.1:9000" : String(cfg.databaseURL || "").replace(/\/+$/, "");
const NS = EMU ? "demo-classboard-default-rtdb" : "";
const KEY = EMU ? "fake-key" : cfg.apiKey;
const AUTH_URL = `${EMU ? "http://127.0.0.1:9099/" : "https://"}identitytoolkit.googleapis.com/v1/accounts:signUp`;
const TOKEN_URL = `${EMU ? "http://127.0.0.1:9099/" : "https://"}securetoken.googleapis.com/v1/token`;

const session = { uid: DEMO ? "demo" : null, token: null, exp: 0 };
let signing = null;

function timed(url, init = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12_000);
  return fetch(url, { ...init, signal: ctl.signal }).finally(() => clearTimeout(timer));
}

/** 익명 로그인. 전에 받아 둔 갱신 토큰이 있으면 같은 사람으로 이어 간다. */
async function signIn() {
  const keep = (uid, token, refresh, sec) => {
    session.uid = uid; session.token = token; session.exp = Date.now() + (Number(sec) || 3600) * 1000;
    store.set("rt", refresh);
  };
  const rt = store.get("rt");
  if (rt) {
    const r = await timed(`${TOKEN_URL}?key=${encodeURIComponent(KEY)}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(rt)}`,
    });
    if (r.ok) { const j = await r.json(); keep(j.user_id, j.id_token, j.refresh_token, j.expires_in); return; }
    if (r.status >= 500) throw new Error("auth");
    store.set("rt", null); // 더 쓸 수 없는 토큰이다. 새로 받는다
  }
  const r = await timed(`${AUTH_URL}?key=${encodeURIComponent(KEY)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ returnSecureToken: true }),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw Object.assign(new Error("auth"), { anonOff: /ADMIN_ONLY_OPERATION|OPERATION_NOT_ALLOWED/.test(body), badKey: /API key not valid|API_KEY_INVALID/i.test(body) });
  }
  const j = await r.json();
  keep(j.localId, j.idToken, j.refreshToken, j.expiresIn);
}
async function idToken() {
  if (!session.token || Date.now() > session.exp - 5 * 60_000) {
    signing = signing || signIn().finally(() => { signing = null; });
    await signing;
  }
  return session.token;
}

function restUrl(path, tok) {
  const q = [];
  if (tok) q.push(`auth=${encodeURIComponent(tok)}`);
  if (NS) q.push(`ns=${NS}`);
  return `${DB_URL}/${path}.json${q.length ? `?${q.join("&")}` : ""}`;
}
async function rest(method, path, body, anon) {
  const init = { method };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers = { "Content-Type": "application/json" }; }
  let r = await timed(restUrl(path, anon ? null : await idToken()), init);
  if (r.status === 401 && !anon && !/permission denied/i.test(await r.clone().text().catch(() => ""))) {
    session.exp = 0; // 권한이 없는 것이 아니라 토큰이 낡았거나 못 쓰게 됐다. 새로 받아 한 번 더 해 본다
    r = await timed(restUrl(path, await idToken()), init);
  }
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("denied"), { denied: true });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return r.json();
}
const restApi = {
  get: (path, anon) => rest("GET", path, undefined, anon),
  put: (path, value) => rest("PUT", path, value),
  patch: (path, obj) => rest("PATCH", path, obj),
  post: async (path, value) => (await rest("POST", path, value)).name,
  del: (path) => rest("DELETE", path),
};

// 예시용: 같은 모양의 자료를 메모리에만 둔다
const demoApi = (() => {
  let tree = null, seq = 0;
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const stamp = (v) => {
    if (v && typeof v === "object") {
      if (v[".sv"] === "timestamp") return Date.now();
      for (const k of Object.keys(v)) v[k] = stamp(v[k]);
    }
    return v;
  };
  const read = (path) => path.split("/").reduce((n, k) => (n && typeof n === "object" ? n[k] : undefined), tree);
  const write = (path, value) => {
    const keys = path.split("/"), last = keys.pop();
    let n = tree;
    for (const k of keys) { if (!n[k] || typeof n[k] !== "object") n[k] = {}; n = n[k]; }
    if (value == null) delete n[last]; else n[last] = stamp(clone(value));
  };
  const init = () => { if (!tree) tree = { v2: demoData() }; };
  return {
    async get(path) { init(); return clone(read(path)); },
    async put(path, value) { init(); write(path, value); return clone(read(path)); },
    async patch(path, obj) { init(); for (const [k, v] of Object.entries(obj)) write(`${path}/${k}`, v); return null; },
    async post(path, value) { init(); const id = `-D${String(++seq).padStart(5, "0")}`; write(`${path}/${id}`, value); return id; },
    async del(path) { init(); write(path, null); return null; },
  };
})();
/** 예시 화면의 사진 대신 쓰는 그림 (하늘, 해, 언덕) */
function samplePhoto(i) {
  const [sky1, sky2, sun, hill1, hill2] = [["#9cc8de", "#e8dcc0", "#f6d38a", "#6f9a74", "#4f7a5a"], ["#f2b8a2", "#f7e2c4", "#fff1c9", "#8a9f78", "#5f7b5c"]][i % 2];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky1}"/><stop offset="1" stop-color="${sky2}"/></linearGradient></defs><rect width="320" height="240" fill="url(#s)"/><circle cx="${i % 2 ? 90 : 230}" cy="80" r="30" fill="${sun}"/><path d="M0 170 Q80 120 170 165 T320 150 V240 H0Z" fill="${hill1}"/><path d="M0 205 Q110 165 220 200 T320 195 V240 H0Z" fill="${hill2}"/></svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}
/** 예시 화면의 포스터 (세로 A4 꼴) */
function samplePoster() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 424" font-family="sans-serif"><rect width="300" height="424" fill="#f6efe0"/><rect width="300" height="128" fill="#2f5d62"/><circle cx="248" cy="34" r="54" fill="#f2c14e" opacity=".9"/><text x="24" y="62" font-size="15" fill="#f6efe0">1학년 학급 대항</text><text x="22" y="104" font-size="38" font-weight="bold" fill="#fff">독서 골든벨</text><g transform="translate(44 168)"><rect width="34" height="120" fill="#d1495b"/><rect x="38" y="16" width="28" height="104" fill="#edae49"/><rect x="70" y="-6" width="40" height="126" fill="#00798c"/><rect x="114" y="22" width="26" height="98" fill="#8e7dbe"/><rect x="144" y="8" width="36" height="112" fill="#30638e"/><rect x="-10" y="120" width="222" height="8" fill="#5b4636"/></g><text x="150" y="338" font-size="20" font-weight="bold" fill="#2b2b2b" text-anchor="middle">12월 23일(수) 7교시</text><text x="150" y="366" font-size="15" fill="#4a4a4a" text-anchor="middle">학교 도서관 · 반별 5명</text><rect x="70" y="386" width="160" height="24" rx="12" fill="#2f5d62"/><text x="150" y="403" font-size="12" fill="#fff" text-anchor="middle">신청은 담임 선생님께</text></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
function demoData() {
  const now = Date.now(), d = (n) => msToYmd(now + n * DAY);
  const md = (n) => d(n).slice(5);
  return {
    index: { "abcd-efgh": "1학년 3반", "jkmn-pqrs": "1학년 4반" },
    classes: {
      "abcd-efgh": {
        name: "1학년 3반",
        photoList: { "-D00p": { w: 1280, h: 960, at: now - 2 * DAY }, "-D00q": { w: 1280, h: 960, at: now - DAY } },
        notices: {
          "-D00a": { text: "김철수 교무실로 와 주세요", urgent: true, bannerSec: 180, by: "박선영", showAt: now - 5 * 60_000, expireAt: endOfDay(now), createdAt: now - 5 * 60_000 },
          "-D00b": { text: "체육복 챙겨 오기", showAt: now - 3_600_000, expireAt: endOfDay(now), createdAt: now - 3_600_000 },
          "-D00c": { text: "반티 사이즈 조사 https://example.com/class-tshirt", due: d(3), showAt: now - 2 * 3_600_000, expireAt: endOfDay(now + 3 * DAY), createdAt: now - 2 * 3_600_000 },
          "-D00d": { text: "내일 1교시는 과학실에서 합니다", showAt: startOfDay(now + DAY) + 8 * 3_600_000, expireAt: endOfDay(now + DAY), createdAt: now - 600_000 },
          "-D00e": { text: "종례가 10분 늦어집니다", showAt: now - DAY - 3_600_000, expireAt: now - DAY, createdAt: now - DAY - 3_600_000 },
          "-D00o": { text: "독서 골든벨 참가 신청", due: d(2), poster: { id: "-D00r", w: 1200, h: 1697 }, showAt: now - 30 * 60_000, expireAt: endOfDay(now + 2 * DAY), createdAt: now - 30 * 60_000 },
        },
        perfs: {
          "-D00f": { subject: "국어", text: "독서 보고서 제출", date: d(1) },
          "-D00g": { subject: "영어", text: "말하기 평가", date: d(6) },
        },
        letters: { "-D00h": { text: "수학여행 참가 동의서", date: d(2) } },
        birthdays: { "-D00i": { name: "김민지", md: md(0) }, "-D00j": { name: "이서준", md: md(3) }, "-D00k": { name: "박지호", md: "05-21" } },
        zones: "교실 쓸기: 1~5번\n교실 닦기: 6~10번\n복도: 11~14번\n칠판과 창틀: 15~17번\n분리수거: 18~20번",
        on: { ac: false },
      },
      "jkmn-pqrs": { name: "1학년 4반" },
    },
    school: {
      afterOff: { "-D00l": { date: d(0), name: "영어 회화" } },
      afterAll: { "-D00n": { date: d(4), keep: "코딩 기초" } },
      events: { "-D00m": { name: "기말고사", date: d(9) } },
    },
    photos: { "abcd-efgh": { "-D00p": { data: samplePhoto(0) }, "-D00q": { data: samplePhoto(1) } } },
    posters: { "-D00r": { data: samplePoster(), until: endOfDay(now + 2 * DAY) } },
    posterList: { "-D00r": endOfDay(now + 2 * DAY) },
    presence: { "abcd-efgh": { seen: now, ver: "2.9" } },
    acks: { "abcd-efgh": { "-D00a": now - 4 * 60_000, "-D00b": now - 3_500_000, "-D00c": now - 7_000_000 } },
    seen: { "abcd-efgh": { "-D00a": now - 3 * 60_000 } },
    staff: {},
  };
}
const api = DEMO ? demoApi : restApi;

// ------------------------------------------------------------------ 지금 화면에 든 것

const state = {
  tab: "notice",
  sub: (() => { // 탭마다 마지막에 본 항목
    let saved = {};
    try { saved = JSON.parse(store.get("sub") || "{}") || {}; } catch (e) { /* 처음 항목으로 */ }
    return Object.fromEntries(TABS.map((t) => [t, SUBS[t].includes(saved[t]) ? saved[t] : SUBS[t][0]]));
  })(),
  classes: {},     // { 반 코드: 반 이름 }
  code: null,      // 지금 보고 있는 반
  editNotice: null, // 고치는 중인 보낸 공지 { id, all, to, showAt, expireAt, pid, … }. 없으면 새 공지를 쓰는 중
  cls: {},         // 그 반의 자료
  acks: {},        // 그 반 공지의 전달 표시
  seen: null,      // 긴급 공지를 칠판에서 "확인"한 때 { 반 코드: { 공지 번호: 시각 } }. 예전 보안 규칙이면 읽히지 않아 null
  seenDenied: false, // 한 번 막혔으면 이번에 열어 둔 동안은 다시 묻지 않는다
  sendAsk: false,  // 여러 반에 보내려고 한 번 누른 상태 (한 번 더 눌러야 보낸다)
  backup: null,    // 고른 백업 파일의 내용
  restore: null,   // 되돌리려고 한 번 누른 것: { kind: "class" | "school", code }
  presence: null,  // 그 반 칠판의 마지막 신호
  allPresence: {}, // 모든 반 칠판의 마지막 신호 (관리 탭)
  school: {},
  bells: null, bellsDirty: false,
  mock: null, mockDirty: false,
  zonesDirty: false,
  confirmDelete: null, // 지우려고 한 번 누른 반
  moved: "",           // 보던 반이 사라져 다른 반으로 옮겼을 때 위쪽에 남겨 두는 안내
  cleaned: new Set(),
};
let entered = false;
let slowTick = 0;

/** 권한이 사라졌다(다른 선생님이 비밀번호를 바꿨다). 비밀번호를 다시 묻는다. */
function lostAccess() {
  entered = false;
  closeCompose();
  store.set("pw", null);
  askPassword(true, "비밀번호가 바뀌었습니다. 새 비밀번호를 넣어 주세요.");
}

const OLD_RULES = "저장하지 못했습니다. 파이어베이스의 보안 규칙이 예전 것이라 이 설정을 받지 않습니다. 파이어베이스 콘솔의 Realtime Database > 규칙에 새 보안 규칙(firebase-rules.json)을 통째로 붙여 넣고 게시한 뒤 다시 눌러 주세요.";

/** 쓰거나 읽다가 생긴 일을 한곳에서 처리한다. 성공하면 true.
 *  거절당했을 때: 아직 들어와 있는데 거절당했다면 비밀번호가 아니라 보안 규칙이 이 자료를 받지 않는 것이다(예전 규칙).
 *  그때 비밀번호를 다시 물으면 넣어도 저장되지 않아 같은 일이 되풀이되므로, 규칙을 새로 붙여 넣으라고 알린다 */
async function run(msgId, work, failText, deniedText) {
  try {
    await work();
    return true;
  } catch (e) {
    if (e && e.denied) {
      let member = false;
      try { member = await isMember(); } catch (_) { member = null; }
      if (member === false) lostAccess();
      else say(msgId, member ? (deniedText || OLD_RULES) : "저장하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.", true);
    } else say(msgId, failText || "저장하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.", true);
    return false;
  }
}

/** 폼이나 단추에 동작을 건다. 끝날 때까지 그 단추는 눌리지 않는다 (두 번 눌러 두 번 들어가는 일을 막는다). */
function on(id, work) {
  const node = $(id), isForm = node.tagName === "FORM";
  node.addEventListener(isForm ? "submit" : "click", async (e) => {
    e.preventDefault();
    const btn = isForm ? node.querySelector("button:not([type=button])") : node;
    if (btn.disabled) return;
    btn.disabled = true;
    try { await work(e); } finally { btn.disabled = false; }
  });
}

async function loadIndex() {
  const before = state.code, beforeName = state.classes[before];
  state.classes = (await api.get("v2/index")) || {};
  const codes = Object.keys(state.classes);
  if (!codes.length) { state.code = null; return; }
  const saved = store.get("code");
  if (!state.code || !state.classes[state.code]) state.code = state.classes[saved] ? saved : sortedClasses()[0][0];
  // 다른 선생님이 보던 반을 지웠다. 엉뚱한 반에 공지를 보내지 않도록 옮겼다고 알린다
  if (beforeName && state.code !== before) state.moved = `보던 반(${beforeName})이 지워져 ${state.classes[state.code]} 화면으로 옮겼습니다.`;
}
async function loadClass() {
  const code = state.code;
  if (!code) return;
  const [cls, presence, acks] = await Promise.all([
    api.get(`v2/classes/${code}`), api.get(`v2/presence/${code}`), api.get(`v2/acks/${code}`), loadSeen(),
  ]);
  if (code !== state.code) return; // 받는 사이에 다른 반으로 바꿨다
  if (!cls) { // 다른 선생님이 이 반을 지웠다. 반 목록을 다시 읽어 남은 반으로 옮긴다
    await loadIndex();
    if (state.code !== code) return loadClass();
  }
  state.cls = cls || {};
  state.presence = presence || null;
  state.acks = acks || {};
  cleanClass(code);
}
/** 긴급 공지의 "확인"(칠판에서 누른 것)은 모든 반 것을 한 번에 읽는다: 여러 반에 보낸 공지를 몇 반이 확인했는지 보이려고.
 *  이 자리를 모르는 예전 보안 규칙이면 막힌다(null). 그때는 확인 표시와 보낸 사람을 쓰지 않는다. */
async function loadSeen() {
  if (state.seenDenied) return;
  try { state.seen = (await api.get("v2/seen")) || {}; }
  catch (e) { state.seen = null; if (e && e.denied) state.seenDenied = true; }
}
/** 새 보안 규칙(보낸 사람, 확인 기록)을 붙여 넣은 뒤인지 */
const newRules = () => state.seen !== null;
/** 사진은 반 자료와 따로 둔다(칠판이 공지를 받을 때마다 사진까지 받지 않도록). 우리 반 탭을 열 때만 읽는다 */
async function loadPhotos() {
  const code = state.code;
  if (!code) return;
  const v = (await api.get(`v2/photos/${code}`)) || {};
  if (code !== state.code) return;
  state.photos = { code, map: Object.fromEntries(Object.entries(v).map(([id, p]) => [id, p && p.data])) };
}
async function loadSchool() {
  state.school = (await api.get("v2/school")) || {};
  cleanSchool();
}
async function loadAllPresence() {
  state.allPresence = (await api.get("v2/presence")) || {};
}

/** 지난 일정과 오래된 공지를 조용히 지운다 (반마다 열 때 한 번). */
function cleanClass(code) {
  if (state.cleaned.has(code)) return;
  state.cleaned.add(code);
  const now = serverNow(), day = today(), patch = {};
  for (const [id, n] of Object.entries(state.cls.notices || {})) {
    if (n.expireAt && n.expireAt < now - KEEP_PAST_MS) {
      patch[`classes/${code}/notices/${id}`] = null;
      if (state.acks[id]) patch[`acks/${code}/${id}`] = null;
      delete state.cls.notices[id]; delete state.acks[id];
    }
  }
  for (const id of Object.keys(state.acks)) {
    if (!(state.cls.notices || {})[id]) { patch[`acks/${code}/${id}`] = null; delete state.acks[id]; }
  }
  for (const id of Object.keys((state.seen || {})[code] || {})) {
    if (!(state.cls.notices || {})[id]) { patch[`seen/${code}/${id}`] = null; delete state.seen[code][id]; }
  }
  for (const kind of ["perfs", "letters"]) {
    for (const [id, v] of Object.entries(state.cls[kind] || {})) {
      if (v.date < day) { patch[`classes/${code}/${kind}/${id}`] = null; delete state.cls[kind][id]; }
    }
  }
  if (Object.keys(patch).length) api.patch("v2", patch).catch(() => {});
}
function cleanSchool() {
  if (state.cleaned.has("school")) return;
  state.cleaned.add("school");
  const day = today(), patch = {};
  for (const kind of ["afterOff", "afterAll", "events"]) {
    for (const [id, v] of Object.entries(state.school[kind] || {})) {
      if (v.date < day) { patch[`${kind}/${id}`] = null; delete state.school[kind][id]; }
    }
  }
  if (state.school.day && state.school.day.date < day) { patch.day = null; delete state.school.day; }
  if (Object.keys(patch).length) api.patch("v2/school", patch).catch(() => {});
}

const sortedClasses = () => Object.entries(state.classes).sort((a, b) => String(a[1]).localeCompare(String(b[1]), "ko", { numeric: true }));

/** 열려 있는 동안 가끔 다시 읽는다. 다른 선생님이 넣은 것과 칠판 상태가 보이도록. */
async function refresh(all) {
  if (!entered || document.hidden) return;
  try {
    if (all) await Promise.all([loadIndex(), loadSchool()]);
    await Promise.all([loadClass(), state.tab === "admin" ? loadAllPresence() : null]);
    if (!state.code) { show("view-newclass"); return; }
    renderAll();
    say("top-error", state.moved, Boolean(state.moved));
  } catch (e) {
    if (e && e.denied) lostAccess();
    else say("top-error", "인터넷 연결이 끊겼습니다. 화면의 내용이 최신이 아닐 수 있습니다.", true);
  }
}

// ------------------------------------------------------------------ 들어오기

let settingPassword = false;
function askPassword(isSet, message) {
  settingPassword = !isSet;
  $("pw-lead").textContent = isSet
    ? "선생님들이 함께 쓰는 비밀번호를 넣어 주세요."
    : "처음 여는 것이라 비밀번호를 정합니다. 선생님들이 함께 쓸 비밀번호를 8자 이상으로 정해 주세요.";
  $("pw2").hidden = isSet; $("pw2-label").hidden = isSet;
  $("btn-enter").textContent = isSet ? "들어가기" : "비밀번호 정하기";
  $("pw1").value = ""; $("pw2").value = "";
  say("pw-msg", message || "", true);
  show("view-password");
  $("pw1").focus();
}

async function boot() {
  show("view-loading");
  $("demo-note").hidden = !DEMO;
  if (DEMO) return enter();
  try {
    await idToken();
    const ready = (await api.get("v2/auth/ready", true)) === true;
    if (!ready) return askPassword(false);
    // 이미 들어와 있는 기기인지 본다. 아니면 저장해 둔 비밀번호로 한 번 들어가 본다
    if (await isMember()) return enter();
    const saved = store.get("pw");
    if (saved && await join(saved)) return enter();
    askPassword(true, saved ? "비밀번호가 바뀌었습니다. 새 비밀번호를 넣어 주세요." : "");
  } catch (e) {
    $("error-text").textContent = e && e.anonOff
      ? "파이어베이스 콘솔의 Authentication > 로그인 방법에서 ‘익명’을 켜 주세요."
      : e && e.badKey ? "web/config.js 의 apiKey 가 맞지 않습니다. 파이어베이스 콘솔의 값을 다시 붙여 넣어 주세요."
      : "연결하지 못했습니다. 인터넷 연결을 확인해 주세요.";
    show("view-error");
  }
}
async function isMember() {
  try { await api.get("v2/index"); return true; } catch (e) { if (e.denied) return false; throw e; }
}
/** 비밀번호(해시)가 맞으면 이 기기를 "들어온 선생님"으로 올린다. */
async function join(hash) {
  try { await api.put(`v2/auth/members/${session.uid}`, hash); return true; } catch (e) { if (e.denied) return false; throw e; }
}

async function submitPassword() {
  const pw = $("pw1").value;
  if (settingPassword) {
    if (pw.length < 8) return say("pw-msg", "비밀번호는 8자 이상으로 정해 주세요.", true);
    if (pw !== $("pw2").value) return say("pw-msg", "두 번 넣은 비밀번호가 서로 다릅니다.", true);
  } else if (!pw) return;
  const hash = pwHash(pw);
  $("btn-enter").disabled = true;
  try {
    if (settingPassword) {
      try {
        await api.patch("v2/auth", { ready: true, pw: hash, [`members/${session.uid}`]: hash });
      } catch (e) {
        if (!e.denied) throw e;
        // 그 사이에 다른 선생님이 먼저 정했다
        return askPassword(true, "방금 다른 선생님이 비밀번호를 정했습니다. 그 비밀번호를 넣어 주세요.");
      }
    } else if (!(await join(hash))) {
      $("pw1").select();
      return say("pw-msg", "비밀번호가 맞지 않습니다.", true);
    }
    store.set("pw", hash);
    await enter();
  } catch (e) {
    say("pw-msg", "연결하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.", true);
  } finally {
    $("btn-enter").disabled = false;
  }
}

async function enter() {
  show("view-loading");
  try {
    if (!DEMO) {
      // 서버 시계와 이 기기 시계의 차이. 기기 시계가 틀려도 예약한 시각이 맞게 한다
      const sent = Date.now();
      const server = await api.put(`v2/staff/clock/${session.uid}`, { ".sv": "timestamp" });
      const diff = Number(server) - (sent + Date.now()) / 2;
      offset = Math.abs(diff) > 5000 ? Math.round(diff) : 0;
      api.del(`v2/staff/clock/${session.uid}`).catch(() => {}); // 시각만 받으면 되므로 남기지 않는다
    }
    await Promise.all([loadIndex(), loadSchool()]);
    entered = true;
    cleanPosters(); // 기다리지 않는다
    if (!state.code) { show("view-newclass"); $("first-class-name").focus(); return; }
    await loadClass();
    if (newRules() && store.get("by") === null) await askWho(); // 이 기기에서 처음: 공지에 붙일 이름부터 고른다
    // 주소 뒤에 적힌 곳(#탭/항목)이 있으면 거기를, 없으면 마지막에 보던 곳을 연다
    const place = readPlace() || lastPlace();
    selectTab(place.tab, place.item, { replace: true });
    renderAll();
    show("view-main");
  } catch (e) {
    if (e && e.denied) return lostAccess();
    $("error-text").textContent = "불러오지 못했습니다. 인터넷 연결을 확인해 주세요.";
    show("view-error");
  }
}

// ------------------------------------------------------------------ 화면 그리기

function renderAll() {
  renderHead();
  syncForm(); // 받는 반 칸: 반 이름과 반 개수가 바뀌었을 수 있다
  renderNotices();
  renderPlan();
  renderClass();
  renderSchool();
  renderAdmin();
  renderPreview();
  tidyChips(state.tab);
}

// ------------------------------------------------------------------ 칠판 미리보기
// 알림판 화면 파일(board.html, 칠판 앱이 띄우는 것과 같은 파일)을 틀 안에 띄우고, 칠판 앱이 넘기는 것과 같은 모양의 자료를 넘긴다
// (app/…/BoardData.kt 와 Cloud.kt 가 하는 일과 같다). 시간표와 급식은 칠판이 직접 받아 오는 것이라 여기서는 예시를 쓴다.

const WIDE = window.matchMedia("(min-width: 76rem)");
const preview = { asked: false, ready: false, open: false, photosFor: null };
// 보내고 받을 곳은 내 주소(origin)로 못 박는다. 주소가 없는 곳(가두어 둔 틀 안의 예시 화면)에서는 그럴 수 없어 틀의 창만 확인한다
const HOME = !self.origin || self.origin === "null" ? "*" : self.origin;
const PREVIEW_LESSONS = ["국어", "수학", "영어", "한국사", "음악", "통합과학", "창체"];
const PREVIEW_NEXT = ["수학", "체육", "국어", "통합사회", "영어", "미술", "미술"];
const PREVIEW_MEALS = {
  lunch: ["현미밥", "쇠고기미역국", "닭갈비", "계란말이", "배추김치", "귤"],
  dinner: ["흰쌀밥", "김치찌개", "돈가스", "양배추샐러드", "깍두기"],
  next: { label: "내일", lunch: ["카레라이스", "유부장국", "새우튀김", "단무지무침", "깍두기", "요구르트"], dinner: ["보리밥", "순두부찌개", "제육볶음", "상추겉절이", "배추김치"] },
};

function previewBoard() {
  const now = serverNow(), cls = state.cls || {}, school = state.school || {};
  const str = (v) => String(v == null ? "" : v).trim();
  const kids = (o) => Object.keys(o || {}).sort().filter((id) => o[id] && typeof o[id] === "object").map((id) => ({ id, ...o[id] }));
  const left = (ymd) => daysTo(str(ymd)); // 오늘부터 며칠 뒤인지. 날짜가 아니면 null
  const coming = (ymd) => { const n = left(ymd); return n != null && n >= 0; };
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const board = {
    className: state.classes[state.code] || "",
    status: "미리보기",
    clockOffset: offset,
    lessons: PREVIEW_LESSONS.map((sub) => ({ sub, changed: false })),
    next: { label: "내일", lessons: PREVIEW_NEXT },
    meals: PREVIEW_MEALS,
    mealsExample: true, // 예시 급식이라는 표시: 같은 주소에 급식 파일(neis.json)이 올라 있으면 칠판 화면이 오늘 급식으로 바꿔 보인다
  };
  // 지금 보일 공지: 앱과 같은 차례(정하지 않은 것 먼저: 긴급, 최신순. 그 뒤에 정한 차례). 보낸 사람·일정 날짜·교시도 넘긴다
  const live = (n) => !Number(n.expireAt) || now < Number(n.expireAt);
  const boardNotice = (n) => {
    const pid = posterId(n), b = { id: n.id, text: str(n.text), urgent: n.urgent === true, due: str(n.due), showAt: Number(n.showAt) || 0 };
    if (Number(n.createdAt) > 0) b.createdAt = Number(n.createdAt); // 쓴 때: 미리보기를 연 뒤에 올린 공지는 칠판 화면이 새 공지로 알린다
    for (const k of ["by", "date"]) if (typeof n[k] === "string" && n[k]) b[k] = n[k];
    if (Number(n.period) > 0) b.period = Number(n.period);
    if (hasOrder(n)) b.order = n.order;
    if (b.urgent && state.seen && (state.seen[state.code] || {})[n.id]) b.seen = true;
    if (pid && posterData[pid]) b.poster = { src: posterData[pid], w: Number(n.poster.w) || 1, h: Number(n.poster.h) || 1 };
    return b;
  };
  board.notices = kids(cls.notices).filter((n) => (Number(n.showAt) || 0) <= now && live(n) && str(n.text)).sort(noticeOrder).map(boardNotice);
  // 열흘 안에 뜰 예약 공지: 종례 화면의 "내일" 판에 미리 보인다
  board.later = kids(cls.notices).filter((n) => (Number(n.showAt) || 0) > now && Number(n.showAt) <= now + 10 * DAY && live(n) && str(n.text))
    .sort((a, b) => a.showAt - b.showAt).map(boardNotice);
  board.perfs = kids(cls.perfs).filter((p) => str(p.subject) && coming(p.date))
    .map((p) => ({ subject: str(p.subject), text: str(p.text), date: str(p.date) })).sort(byDate);
  board.letters = kids(cls.letters).filter((l) => str(l.text) && coming(l.date))
    .map((l) => ({ text: str(l.text), date: str(l.date) })).sort(byDate);
  // 생일: 다가오는 생일 날짜로 바꾼다. 2월 29일생은 평년에 2월 28일
  const year = new Date(now).getFullYear();
  const birthday = (y, m, d) => {
    const t = new Date(y, m - 1, d, 12);
    if (t.getMonth() === m - 1 && t.getDate() === d) return msToYmd(t.getTime());
    return m === 2 && d === 29 ? `${y}-02-28` : null;
  };
  board.birthdays = kids(cls.birthdays).map((b) => {
    const m = /^(\d{1,2})-(\d{1,2})$/.exec(str(b.md));
    if (!m || !str(b.name)) return null;
    const first = birthday(year, +m[1], +m[2]);
    const date = first && coming(first) ? first : birthday(year + 1, +m[1], +m[2]);
    return date && first ? { name: str(b.name), date } : null;
  }).filter(Boolean).sort(byDate);
  // 청소 구역: 한 줄에 "구역: 맡은 사람"
  board.zones = String(cls.zones || "").split("\n").map((line) => {
    const i = line.search(/[:：]/);
    const zone = i > 0 ? line.slice(0, i).trim() : "", who = i > 0 ? line.slice(i + 1).trim() : "";
    return zone && who ? [zone, who] : null;
  }).filter(Boolean);
  if (cls.on && typeof cls.on === "object") board.on = Object.fromEntries(Object.entries(cls.on).filter(([, v]) => typeof v === "boolean"));
  // 학교 공통: 오늘 일과, 일과표, 방과후 휴강, 시험·방학 D-day(가까운 두 개)
  const day = school.day || {};
  if (left(day.date) === 0 && (day.mode === "short" || day.mode === "mock")) board.day = day.mode;
  if (school.bells && Object.keys(school.bells).length) board.schedules = school.bells;
  const uniq = (a) => [...new Set(a.map(str).filter(Boolean))];
  const allDay = kids(school.afterAll).filter((a) => left(a.date) === 0);
  const off = uniq(kids(school.afterOff).filter((a) => left(a.date) === 0).map((a) => a.name));
  if (allDay.length) board.after = { all: true, off: [], keep: uniq(allDay.flatMap((a) => String(a.keep || "").split(/[,，、\n]+/))) };
  else if (off.length) board.after = { all: false, off, keep: [] };
  const seen = new Set();
  board.events = kids(school.events).filter((e) => str(e.name) && coming(e.date)).map((e) => ({ name: str(e.name), date: str(e.date) }))
    .sort(byDate).filter((e) => !seen.has(e.name) && seen.add(e.name)).slice(0, 2);
  // 앨범 사진 (받아 둔 것만)
  const have = state.photos && state.photos.code === state.code ? state.photos.map : {};
  board.photos = photoEntries().filter((p) => have[p.id]).map((p) => ({ src: have[p.id], w: p.w, h: p.h }));
  return board;
}

function renderPreview() {
  if (!entered || $("view-main").hidden || !(WIDE.matches || preview.open)) return; // 보이지 않을 때는 아무것도 받지 않는다
  const frame = $("preview-board");
  if (!preview.asked) { preview.asked = true; frame.src = "board.html#embed"; }
  // 사진은 따로 둔 자료라 미리보기가 보일 때 한 번 읽는다
  if (photoEntries().length && !(state.photos && state.photos.code === state.code) && !state.photosLoading && preview.photosFor !== state.code) {
    preview.photosFor = state.code; // 반마다 한 번만 해 본다 (읽지 못해도 되풀이하지 않는다)
    state.photosLoading = true;
    loadPhotos().catch(() => {}).finally(() => { state.photosLoading = false; renderPreview(); if (state.tab === "class") renderPhotos(); });
  }
  fetchPosters();
  if (preview.ready) frame.contentWindow.postMessage({ type: "classboard-preview", board: previewBoard(), sim: $("preview-sim").value }, HOME);
}
function openPreview(open) {
  preview.open = open;
  $("preview").classList.toggle("open", open);
  if (open) { renderPreview(); $("btn-preview-close").focus(); } else $("btn-preview").focus();
}

// ---- 탭과 그 안의 항목
// 주소 뒤에 "#탭/항목"을 적어 둔다: 새로 고쳐도 그 자리가 열리고, 뒤로 가기와 즐겨찾기가 된다

function readPlace() {
  const m = /^#([a-z]+)(?:\/([a-z]+))?$/.exec(location.hash || "");
  if (!m) return null;
  const { tab, item } = movedPlace(m[1], m[2]);
  if (!TABS.includes(tab)) return null;
  return { tab, item: SUBS[tab].includes(item) ? item : null };
}
/** 주소 뒤에 적힌 곳이 없을 때: 마지막에 보던 탭 (그 안의 항목은 state.sub 가 기억한다) */
function lastPlace() {
  const tab = store.get("tab");
  if (tab === "plan") { // 예전 ‘일정’ 탭을 보다가 닫은 기기: 그때 보던 항목으로
    let saved = {};
    try { saved = JSON.parse(store.get("sub") || "{}") || {}; } catch (e) { /* 수행평가로 */ }
    return movedPlace("plan", saved.plan);
  }
  return { tab: TABS.includes(tab) ? tab : "notice", item: null };
}
function writePlace(replace) {
  const want = `#${state.tab}/${state.sub[state.tab]}`;
  if (location.hash === want) return;
  // 주소를 바꾸지 못하는 곳(가두어 둔 틀 안의 예시 화면)에서는 화면만 바꾼다
  try { if (replace) history.replaceState(history.state, "", want); else location.hash = want; } catch (e) { /* 그대로 둔다 */ }
}
const subNav = (tab) => $(`tab-${tab}`).querySelector(".subnav");
/** 가로로 놓인 항목 줄이 넘칠 때, 더 있는 쪽 끝을 흐리게 하는 표시를 켜고 끈다 */
function fadeChips(tab) {
  const nav = subNav(tab);
  nav.classList.toggle("back", nav.scrollLeft > 8);
  nav.classList.toggle("more", nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 8);
}
/** 고른 항목 단추가 줄 밖에 있으면 줄만 옆으로 밀어 보이게 한다 (페이지는 움직이지 않는다) */
function showChip(tab) {
  const nav = subNav(tab), btn = $(`sub-${tab}-${state.sub[tab]}`);
  if (nav.scrollWidth > nav.clientWidth + 1) {
    const left = btn.offsetLeft, right = left + btn.offsetWidth, pad = 28;
    if (left - pad < nav.scrollLeft) nav.scrollLeft = Math.max(0, left - pad);
    else if (right + pad > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right + pad - nav.clientWidth;
  }
  nav.dataset.w = nav.scrollWidth;
  fadeChips(tab);
}
/** 다시 그린 뒤: 개수가 붙어 줄 길이가 달라졌으면 고른 단추를 다시 보이게 하고, 그대로면 손으로 밀어 둔 자리를 건드리지 않는다 */
function tidyChips(tab) {
  const nav = subNav(tab);
  if (nav.dataset.w !== String(nav.scrollWidth)) showChip(tab); else fadeChips(tab);
}

/** 탭을 연다. item 을 주면 그 항목을, 안 주면 그 탭에서 마지막에 보던 항목을 보여 준다. */
function selectTab(tab, item, opt = {}) {
  if (state.moved) { state.moved = ""; say("top-error", ""); }
  state.tab = tab;
  store.set("tab", tab);
  if (item && SUBS[tab].includes(item) && state.sub[tab] !== item) {
    state.sub[tab] = item;
    store.set("sub", JSON.stringify(state.sub));
  }
  for (const t of TABS) {
    $(`tab-${t}`).hidden = t !== tab;
    $(`tabbtn-${t}`).setAttribute("aria-selected", String(t === tab));
  }
  showItem(tab);
  showChip(tab);
  writePlace(opt.replace === true);
  if (tab === "admin" && entered) loadAllPresence().then(renderAdmin).catch(() => {});
  if (tab === "class" && state.sub.class === "photo" && entered) renderPhotos(); // 사진은 앨범 사진 항목을 처음 열 때 읽는다
}
/** 그 탭에서 고른 항목 하나만 보이게 한다 */
function showItem(tab) {
  for (const it of SUBS[tab]) {
    const on = it === state.sub[tab], btn = $(`sub-${tab}-${it}`);
    $(`item-${tab}-${it}`).hidden = !on && !(pop.open && tab === "notice" && it === "send"); // 창 안으로 옮겨 쓰는 동안에는 늘 보인다
    if (on) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current");
  }
}

const isOn = (p) => Boolean(p && p.seen) && serverNow() - p.seen < BOARD_ON_MS;
function boardText(p) {
  if (!p || !p.seen) return "칠판이 아직 연결된 적 없습니다";
  // 칠판에 깔린 앱 버전도 함께 보인다: 칠판 앞에 가지 않고도 어느 앱이 깔려 있는지 안다 (화면이 반영되지 않을 때 먼저 볼 것)
  const ver = typeof p.ver === "string" && /^\d[\d.]{0,9}$/.test(p.ver) ? ` · 앱 ${p.ver}` : "";
  return isOn(p) ? `칠판 켜짐${ver}` : `칠판 꺼짐 (마지막 접속 ${fmtTime(p.seen)})${ver}`;
}

function renderHead() {
  const sel = $("class-select");
  sel.replaceChildren(...sortedClasses().map(([code, name]) => el("option", { value: code, text: name || code })));
  sel.value = state.code || "";
  const s = $("board-status");
  s.className = isOn(state.presence) ? "" : "note";
  s.textContent = boardText(state.presence);
}

/** 표 하나를 채운다. 줄이 없으면 표를 숨기고 제목 옆 개수도 지운다. */
function fillTable(name, rows) {
  $(`list-${name}`).replaceChildren(...rows);
  $(`tbl-${name}`).hidden = rows.length === 0;
  const count = $(`n-${name}`);
  if (count) count.textContent = rows.length ? `(${rows.length}건)` : "";
  navCount(name, rows.length);
}
/** 항목 단추 옆의 작은 개수 (없으면 비운다) */
function navCount(name, n) {
  const c = $(`c-${name}`);
  if (c) c.textContent = n ? String(n) : "";
}
const removeButton = (label, onclick) => el("button", { type: "button", text: "지우기", "aria-label": `${label} 지우기`, onclick });
const editButton = (label, onclick) => el("button", { type: "button", text: "고치기", "aria-label": `${label} 고치기`, onclick });

// ---- 고치기: 표의 한 줄을 위의 넣는 칸으로 불러와 고친 뒤 같은 자리에 저장한다 (지우고 다시 넣지 않아도 되게)
const edits = {}; // 넣는 칸(form) → 고치는 중인 줄 { id, … }
const isEditing = (formId, id) => Boolean(edits[formId] && edits[formId].id === id);
/** 넣는 칸의 단추를 "추가"와 "고친 내용 저장"으로 바꾸고, 고치는 동안에만 "고치기 취소"를 둔다 */
function syncEdit(formId) {
  const form = $(formId), on = Boolean(edits[formId]), btn = form.querySelector("button:not([type])");
  if (!btn.dataset.add) btn.dataset.add = btn.textContent;
  btn.textContent = on ? "고친 내용 저장" : btn.dataset.add;
  let cancel = form.querySelector(".edit-cancel");
  if (on && !cancel) {
    cancel = el("button", { type: "button", class: "edit-cancel", text: "고치기 취소", onclick: () => { editEnd(formId, true); renderAll(); } });
    btn.after(" ", cancel);
  }
  if (cancel) cancel.hidden = !on;
  form.classList.toggle("editing", on);
}
function editStart(formId, item, fill, msgId) {
  edits[formId] = item;
  fill(item);
  syncEdit(formId);
  say(msgId, "");
  renderAll(); // 표에서 고치는 줄을 표시한다
  const form = $(formId), first = form.querySelector('input:not([type="date"])');
  form.scrollIntoView({ block: "nearest" });
  if (first) { first.focus(); first.select(); }
}
/** 고치기를 끝낸다. clear: 넣는 칸도 비운다(취소했을 때) */
function editEnd(formId, clear) {
  if (!edits[formId]) return;
  delete edits[formId];
  if (clear) {
    const form = $(formId);
    for (const i of form.querySelectorAll("input")) i.value = "";
    for (const sel of form.querySelectorAll("select")) {
      if (sel.querySelector('option[value=""]')) sel.value = "";
      else if (sel.id === "after-kind") { sel.value = "one"; sel.dispatchEvent(new Event("change")); }
    }
    const msg = form.querySelector('[role="status"]');
    if (msg) say(msg.id, "");
  }
  syncEdit(formId);
}
/** 고치던 줄이 그사이 지워졌으면(다른 선생님이 지웠거나 반을 바꿨다) 고치기를 거둔다. 적어 둔 것은 새로 추가할 수 있게 남긴다 */
function editCheck(formId, obj) {
  const cur = edits[formId];
  if (cur && !(cur.ids || [cur.id]).some((id) => (obj || {})[id])) editEnd(formId);
}
/** 날짜가 붙은 목록의 첫 칸: "12/14(월) D-3". 사흘 안이면 굵게 */
function dateCell(label, ymd) {
  const days = daysTo(ymd);
  return el("td", { class: `when${days != null && days <= 3 ? " soon" : ""}`, "data-label": label, text: `${fmtYmd(ymd)} ${dday(ymd) || ""}` });
}
const byDate = (obj) => Object.entries(obj || {}).map(([id, v]) => ({ id, ...v })).sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
const PERF_TEXT_MAX = 40;
/** 수행평가 내용 앞에 적힌 교시("3교시 …"). 없으면 99 */
const perfPeriod = (p) => { const m = /^(\d{1,2})교시/.exec(p.text || ""); return m ? +m[1] : 99; };

// ---- 공지

/** 공지의 차례: 차례를 정하지 않은 공지(새로 온 것)가 먼저(긴급 먼저, 최신순), 그 뒤에 ↑↓로 정한 차례대로. 칠판과 같다 */
const hasOrder = (n) => typeof n.order === "number" && isFinite(n.order);
const noticeOrder = (a, b) => hasOrder(a) - hasOrder(b) || (hasOrder(a) ? a.order - b.order : (b.urgent === true) - (a.urgent === true) || (Number(b.showAt) || 0) - (Number(a.showAt) || 0)) || String(a.id).localeCompare(String(b.id));
/** 일정 날짜·교시: "12/28(월) 1교시" */
const eventText = (n) => (typeof n.date === "string" && ymdToMs(n.date) ? `${fmtYmd(n.date)}${Number(n.period) > 0 ? ` ${Number(n.period)}교시` : ""}` : "");
/** 칠판에 보이는 공지의 차례를 한 칸 옮긴다: 보이는 공지 모두에 1부터 차례를 적는다 (이 반에서만) */
async function moveNotice(list, i, d) {
  const j = i + d;
  if (j < 0 || j >= list.length) return;
  const ids = list.map((n) => n.id);
  [ids[i], ids[j]] = [ids[j], ids[i]];
  const patch = {};
  ids.forEach((id, k) => { patch[`${id}/order`] = k + 1; });
  say("sent-msg", "");
  try {
    await api.patch(`v2/classes/${state.code}/notices`, patch);
    await loadClass().catch(() => {});
    renderAll();
    const row = document.querySelector(`#list-active tr[data-id="${ids[j]}"] .move[data-d="${d}"]`);
    if (row && !row.disabled) row.focus(); // 같은 공지를 이어서 옮길 수 있게
  } catch (e) {
    if (e && e.denied && await api.get("v2/staff/presets").then(() => true, () => false)) {
      say("sent-msg", "차례를 바꾸려면 새 보안 규칙을 한 번 붙여 넣어야 합니다. 관리자에게 알려 주세요.");
    } else if (e && e.denied) lostAccess();
    else say("sent-msg", "차례를 바꾸지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.");
  }
}

function renderNotices() {
  const now = serverNow();
  const all = Object.entries(state.cls.notices || {}).map(([id, n]) => ({ id, ...n }));
  const live = (n) => !n.expireAt || now < n.expireAt;
  const active = all.filter((n) => n.showAt <= now && live(n)).sort(noticeOrder);
  const scheduled = all.filter((n) => n.showAt > now && live(n)).sort((a, b) => a.showAt - b.showAt);
  const past = all.filter((n) => !live(n)).sort((a, b) => b.expireAt - a.expireAt).slice(0, 20);

  $("n-active").textContent = active.length ? `(${active.length}건)` : "";
  navCount("active", active.length);
  $("empty-active").hidden = active.length > 0;
  $("tbl-active").hidden = active.length === 0;
  $("list-active").replaceChildren(...active.map((n, i) => noticeRow(n, "active", active, i)));

  $("sec-scheduled").hidden = scheduled.length === 0;
  $("n-scheduled").textContent = `(${scheduled.length}건)`;
  $("list-scheduled").replaceChildren(...scheduled.map((n) => noticeRow(n, "scheduled")));

  $("sec-past").hidden = past.length === 0;
  $("n-past").textContent = `(${past.length}건)`;
  $("list-past").replaceChildren(...past.map((n) => noticeRow(n, "past")));

  // 고치던 공지가 그사이 내려갔거나 지워졌으면 고치기를 거둔다. 적어 둔 내용은 새 공지로 보낼 수 있게 남긴다
  const ed = state.editNotice;
  if (ed && ![...active, ...scheduled].some((n) => n.id === ed.id)) {
    endNoticeEdit();
    $("send-error").textContent = "고치던 공지가 그사이 내려갔습니다. 적어 둔 내용은 새 공지로 보낼 수 있습니다.";
  }
}

/** 표의 한 줄: 내용 | 때 | (칠판 전달 여부) | 버튼 */
function noticeRow(n, kind, list, i) {
  const content = el("td", { class: "text" });
  if (n.urgent) content.append(el("b", { class: "warn", text: "긴급" }), " ");
  if (n.all) content.append(el("b", { class: "all", text: n.to || "모든 반" }), " ");
  const ev = eventText(n);
  if (ev) content.append(el("span", { class: "when-tag", text: ev }), " ");
  const { text, link } = splitLink(n.text);
  content.append(text);
  if (link) content.append(text ? " " : "", el("span", { class: "qr", title: link, text: "QR" })); // 칠판에는 주소 대신 QR코드가 보인다
  if (posterId(n)) content.append(" ", el("span", { class: "qr poster-tag", text: "포스터" })); // QR 표시와 같은 모양
  const d = dday(n.due);
  if (d && kind !== "past") content.append(" ", el("b", { text: d === "지남" ? "(마감 지남)" : `(${d})` }));
  if (typeof n.by === "string" && n.by.trim()) content.append(" ", el("span", { class: "by", text: n.by.trim() }));

  const when = el("td", {
    "data-label": kind === "active" ? "내리는 때" : kind === "scheduled" ? "기간" : "내려간 때",
    text: kind === "active" ? (n.expireAt ? fmtEnd(n.expireAt) : "계속")
      : kind === "scheduled" ? `${fmtTime(n.showAt)}부터 ${fmtEnd(n.expireAt)}까지`
      : fmtTime(n.expireAt),
  });

  const actions = el("td");
  if (kind === "active" && list.length > 1) { // 칠판에 보이는 차례 바꾸기
    actions.append(el("button", { type: "button", class: "move", "data-d": "-1", text: "↑", title: "위로", "aria-label": "위로 옮기기", disabled: i === 0, onclick: () => moveNotice(list, i, -1) }), " ",
      el("button", { type: "button", class: "move", "data-d": "1", text: "↓", title: "아래로", "aria-label": "아래로 옮기기", disabled: i === list.length - 1, onclick: () => moveNotice(list, i, 1) }), " ");
  }
  if (kind !== "past") actions.append(editButton("공지", () => editNotice(n)), " ");
  if (kind === "active") actions.append(el("button", { type: "button", text: "내리기", onclick: () => takeDown(n) }));
  if (kind === "scheduled") actions.append(el("button", { type: "button", text: "예약 취소", onclick: () => deleteNotice(n) }));
  if (kind === "past") {
    actions.append(el("button", { type: "button", text: "다시 쓰기", onclick: () => reuse(n) }), " ",
      el("button", { type: "button", text: "지우기", onclick: () => deleteNotice(n) }));
  }

  const row = el("tr", { class: `notice${kind === "past" ? " past" : ""}${state.editNotice && state.editNotice.id === n.id ? " editing" : ""}`, "data-id": n.id }, content, when);
  if (kind !== "past") {
    const got = Boolean(state.acks[n.id]);
    const cell = el("td", { "data-label": "칠판", text: got ? (kind === "scheduled" ? "받아 둠" : "전달됨") : isOn(state.presence) ? "전달 중" : "꺼져 있음" });
    // 긴급 공지: 칠판에서 "확인"을 누른 때. 여러 반에 보낸 것은 몇 반이 눌렀는지와 아직인 반
    if (n.urgent && kind === "active" && state.seen) {
      const at = (c) => Number((state.seen[c] || {})[n.id]) || 0;
      if (n.all) {
        const codes = targets(toValueOf(n)), wait = codes.filter((c) => !at(c)).map((c) => state.classes[c]);
        if (codes.length - wait.length > 0) {
          cell.textContent = `확인 ${codes.length - wait.length}/${codes.length}반`;
          cell.classList.add("seen");
          if (wait.length) cell.append(el("span", { class: "wait", text: `아직: ${wait.slice(0, 6).join(", ")}${wait.length > 6 ? ` 외 ${wait.length - 6}개 반` : ""}` }));
        }
      } else if (at(state.code)) {
        const t = new Date(at(state.code));
        cell.textContent = `확인 ${pad(t.getHours())}:${pad(t.getMinutes())}`;
        cell.classList.add("seen");
      }
    }
    row.append(cell);
  }
  row.append(actions);
  return row;
}

// ---- 수행평가, 가정통신문 (공지 탭의 항목)

function renderPlan() {
  // 교시는 그 학교의 평소 수업 수만큼 고른다
  const count = ((state.school.bells || {}).normal || DEFAULT_BELLS.normal).starts.length, pick = $("perf-period");
  if (pick.options.length !== count + 1) {
    const chosen = pick.value;
    pick.replaceChildren(el("option", { value: "", text: "교시 없음" }), ...Array.from({ length: count }, (_, i) => el("option", { value: String(i + 1), text: `${i + 1}교시` })));
    pick.value = +chosen <= count ? chosen : "";
  }
  editCheck("form-perf", state.cls.perfs);
  editCheck("form-letter", state.cls.letters);
  // 가까운 날부터, 같은 날은 교시 차례로(교시가 없는 것은 그 뒤에)
  const perfs = byDate(state.cls.perfs).sort((a, b) => String(a.date).localeCompare(String(b.date)) || perfPeriod(a) - perfPeriod(b));
  // 고치기: 내용 앞의 "3교시"는 교시 칸으로 돌려놓는다
  const fillPerf = (p) => {
    const m = /^(\d{1,2})교시\s*/.exec(p.text || ""), has = m && pick.querySelector(`option[value="${+m[1]}"]`);
    $("perf-subject").value = p.subject; $("perf-date").value = p.date;
    pick.value = has ? String(+m[1]) : "";
    $("perf-text").value = has ? p.text.slice(m[0].length) : p.text || "";
  };
  fillTable("perf", perfs.map((p) => el("tr", { class: isEditing("form-perf", p.id) && "editing" },
    dateCell("날짜", p.date), el("td", { text: p.subject }), el("td", { class: "text", text: p.text || "" }),
    el("td", {}, editButton(`${p.subject} ${p.text || ""}`, () => editStart("form-perf", p, fillPerf, "perf-msg")), " ",
      removeButton(`${p.subject} ${p.text || ""}`, () => removeItem(`v2/classes/${state.code}/perfs/${p.id}`, "perf-msg", loadClass))))));
  const fillLetter = (l) => { $("letter-text").value = l.text; $("letter-date").value = l.date; };
  fillTable("letter", byDate(state.cls.letters).map((l) => el("tr", { class: isEditing("form-letter", l.id) && "editing" },
    dateCell("내는 날", l.date), el("td", { class: "text", text: l.text }),
    el("td", {}, editButton(l.text, () => editStart("form-letter", l, fillLetter, "letter-msg")), " ",
      removeButton(l.text, () => removeItem(`v2/classes/${state.code}/letters/${l.id}`, "letter-msg", loadClass))))));
  // 지난 날짜는 새로 넣을 수 없다. 고치는 중에는 그 줄의 날짜(지난 날일 수 있다)까지는 둘 수 있다
  for (const [id, form] of [["perf-date", "form-perf"], ["letter-date", "form-letter"]]) $(id).min = edits[form] && edits[form].date < today() ? edits[form].date : today();
}

// ---- 우리 반

function foldLabel() {
  const n = Object.keys(state.cls.birthdays || {}).length;
  $("bday-toggle").textContent = $("bday-list").open ? "접기" : `넣은 생일 보기 (${n}명)`;
}

function renderClass() {
  editCheck("form-bday", state.cls.birthdays);
  const bdays = Object.entries(state.cls.birthdays || {}).map(([id, b]) => ({ id, ...b })).sort((a, b) => String(a.md).localeCompare(String(b.md)) || String(a.name).localeCompare(String(b.name), "ko"));
  const fillBday = (b) => { $("bday-name").value = b.name; $("bday-month").value = b.md.slice(0, 2); $("bday-day").value = b.md.slice(3); };
  fillTable("bday", bdays.map((b) => el("tr", { class: isEditing("form-bday", b.id) && "editing" },
    el("td", { class: "when", text: `${+b.md.slice(0, 2)}월 ${+b.md.slice(3)}일` }), el("td", { text: b.name }),
    el("td", {}, editButton(b.name, () => editStart("form-bday", b, fillBday, "bday-msg")), " ",
      removeButton(b.name, () => removeItem(`v2/classes/${state.code}/birthdays/${b.id}`, "bday-msg", loadClass))))));
  $("n-bday").textContent = bdays.length ? `(${bdays.length}명)` : "";
  // 넣은 생일은 접어 둔다(한 반이 다 들어가면 길다). 눌러서 펼친다
  $("bday-list").hidden = !bdays.length;
  foldLabel();

  if (!state.zonesDirty && document.activeElement !== $("zones")) $("zones").value = state.cls.zones || "";
  renderPhotos();

  const on = state.cls.on || {};
  const boxes = (keys) => keys.map(([key, label]) => el("label", {},
    el("input", { type: "checkbox", "data-on": key, checked: OFF_BY_DEFAULT.has(key) ? on[key] === true : on[key] !== false, onchange: (e) => setOn(key, e.target.checked) }), ` ${label}`));
  $("on-list").replaceChildren(...boxes(ON_KEYS));
  $("play-list").replaceChildren(...boxes(PLAY_KEYS));
  $("game-box").hidden = on.play !== true;
  $("game-list").replaceChildren(...boxes(GAME_KEYS));
  $("c-games").textContent = on.play === true ? "켜짐" : "";
  if (document.activeElement !== $("theme-base")) $("theme-base").value = themeIn(on);
  $("theme-auto").checked = on.themeAuto !== false;

  if (document.activeElement !== $("rename-input")) $("rename-input").value = state.classes[state.code] || "";
  $("show-code").textContent = state.code || "";
  $("show-db").textContent = DEMO ? "(예시 화면에는 없습니다)" : EMU ? "(에뮬레이터)" : DB_URL;
}

function photoEntries() {
  return Object.entries(state.cls.photoList || {}).map(([id, p]) => ({ id, ...p })).sort((a, b) => (a.at || 0) - (b.at || 0) || a.id.localeCompare(b.id));
}
function renderPhotos() {
  const list = photoEntries();
  const have = state.photos && state.photos.code === state.code ? state.photos.map : null;
  if (!have && state.tab === "class" && state.sub.class === "photo" && !state.photosLoading) { // 앨범 사진 항목을 처음 열 때 한 번 읽는다
    state.photosLoading = true;
    loadPhotos().catch(() => {}).finally(() => { state.photosLoading = false; renderPhotos(); renderPreview(); });
  }
  $("n-photo").textContent = list.length ? `(${list.length}/${PHOTO_MAX}장)` : "";
  navCount("photo", list.length);
  $("btn-photo").disabled = list.length >= PHOTO_MAX || state.photoBusy;
  $("photo-list").replaceChildren(...list.map((p, i) => el("figure", {},
    el("img", { src: (have && have[p.id]) || "", alt: `앨범 사진 ${i + 1}` }),
    el("figcaption", {}, el("span", { text: p.at ? fmtYmd(msToYmd(p.at)) : "" }),
      removeButton(`앨범 사진 ${i + 1}`, () => removePhoto(p.id))))));
}
const removePhoto = (id) => saveThen("photo-msg", () => api.patch("v2", { [`photos/${state.code}/${id}`]: null, [`classes/${state.code}/photoList/${id}`]: null }),
  async () => { await loadClass(); if (state.photos) delete state.photos.map[id]; }, "지웠습니다.");

/** 사진을 긴 변 1280 이하의 JPEG 로 줄인다. 글자 수가 넘치면 화질과 크기를 조금씩 낮춘다 */
/** 그림(사진이나 그려 둔 캔버스)을 흰 바탕 JPEG 로 바꾼다. 긴 변을 side 이하로, 글자 수를 chars 이하로 될 때까지 줄인다 */
function fitJpeg(src, srcW, srcH, side, chars) {
  for (;;) {
    const k = Math.min(1, side / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * k)), h = Math.max(1, Math.round(srcH * k));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(src, 0, 0, w, h);
    for (const q of [0.82, 0.72, 0.62]) {
      const data = c.toDataURL("image/jpeg", q);
      if (data.length <= chars) return { data, w, h };
    }
    side = Math.round(side * 0.8);
    if (side < 320) throw new Error("too big");
  }
}
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("not an image")); i.src = url; });
    await img.decode().catch(() => {});
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function shrinkPhoto(file) {
  const img = await loadImage(file);
  return fitJpeg(img, img.naturalWidth, img.naturalHeight, PHOTO_SIDE, PHOTO_CHARS);
}

// ---- 공지에 붙이는 포스터: 사진이나 PDF 한 쪽을 그림으로 바꿔 공지와 함께 보낸다
// 포스터 그림은 posters/<번호> 에 한 번만 두고(모든 반 공지도 같은 그림을 함께 쓴다), 공지에는 번호와 크기만 적는다.
// 칠판은 공지를 받을 때 그림을 한 번 내려받아 둔다. 공지가 내려가고 지난 공지에서도 지워질 때(7일 뒤) 그림도 지운다
const poster = { file: null, pdf: null, page: 1, made: null, busy: false, ticket: 0, had: false, week: false };
const posterData = {}; // 포스터 번호 → 그림 (미리보기, 다시 쓰기)
const isHwp = (f) => /\.(hwp|hwpx)$/i.test(f.name) || /hwp/i.test(f.type);
const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf";
const isImage = (f) => /^image\//.test(f.type) || /\.(jpe?g|png|gif|webp|heic|bmp)$/i.test(f.name);

let pdfLib = null;
async function loadPdfLib() {
  if (!pdfLib) {
    pdfLib = import(new URL("vendor/pdfjs/pdf.min.js", location.href).href).then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs/pdf.worker.min.js", location.href).href;
      return m;
    });
    pdfLib.catch(() => { pdfLib = null; }); // 받지 못했으면 다음에 다시
  }
  return pdfLib;
}
async function renderPdfPage(doc, n) {
  const page = await doc.getPage(n);
  const one = page.getViewport({ scale: 1 });
  const k = POSTER_SIDE / Math.max(one.width, one.height);
  const view = page.getViewport({ scale: k });
  const c = document.createElement("canvas");
  c.width = Math.round(view.width); c.height = Math.round(view.height);
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport: view, background: "#fff" }).promise;
  page.cleanup();
  return fitJpeg(c, c.width, c.height, POSTER_SIDE, POSTER_CHARS);
}
/** 파일 이름에서 공지 내용으로 쓸 만한 글: 확장자와 밑줄을 뺀다 */
function nameOf(file) {
  return file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}
async function pickPoster(file) {
  if (isHwp(file)) { clearPoster(); say("poster-msg", "한글 파일은 바로 붙일 수 없습니다. 한글에서 파일 > PDF로 저장하기 한 뒤 그 PDF를 골라 주세요.", true); return; }
  if (!isPdf(file) && !isImage(file)) { clearPoster(); say("poster-msg", "사진(JPG, PNG)이나 PDF 파일을 골라 주세요.", true); return; }
  clearPoster(true);
  const ticket = ++poster.ticket;
  poster.file = file; poster.busy = true; syncPoster();
  try {
    if (isPdf(file)) {
      say("poster-msg", "PDF를 여는 중…");
      const lib = await loadPdfLib();
      const doc = await lib.getDocument({
        data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
        cMapUrl: new URL("vendor/pdfjs/cmaps/", location.href).href, cMapPacked: true,
        standardFontDataUrl: new URL("vendor/pdfjs/standard_fonts/", location.href).href,
      }).promise;
      if (ticket !== poster.ticket) { doc.destroy(); return; }
      poster.pdf = doc; poster.page = 1;
      await drawPosterPage(ticket);
    } else {
      say("poster-msg", "그림을 줄이는 중…");
      const img = await loadImage(file);
      const made = fitJpeg(img, img.naturalWidth, img.naturalHeight, POSTER_SIDE, POSTER_CHARS);
      if (ticket !== poster.ticket) return;
      poster.made = made;
    }
    if (!$("text").value.trim()) $("text").value = nameOf(file); // 내용이 비어 있으면 파일 이름을 넣어 둔다 (고쳐 써도 된다)
    say("poster-msg", "");
  } catch (e) {
    if (ticket !== poster.ticket) return;
    clearPoster(true);
    say("poster-msg", isPdf(file) ? "PDF를 열지 못했습니다. 암호가 걸린 PDF는 붙일 수 없습니다. 다른 파일을 골라 주세요." : "그림을 읽지 못했습니다. JPG나 PNG 파일을 골라 주세요.", true);
  } finally {
    if (ticket === poster.ticket) { poster.busy = false; syncPoster(); }
  }
}
async function drawPosterPage(ticket) {
  say("poster-msg", poster.pdf.numPages > 1 ? `${poster.page}쪽을 그림으로 바꾸는 중…` : "PDF를 그림으로 바꾸는 중…");
  const made = await renderPdfPage(poster.pdf, poster.page);
  if (ticket === poster.ticket) poster.made = made;
}
function clearPoster(quiet) {
  poster.ticket++;
  if (poster.pdf) poster.pdf.destroy();
  Object.assign(poster, { file: null, pdf: null, page: 1, made: null, busy: false });
  if (!quiet) say("poster-msg", "");
  syncPoster();
}
function syncPoster() {
  const has = Boolean(poster.file), img = $("poster-preview"), pages = poster.pdf ? poster.pdf.numPages : 0;
  $("btn-poster").textContent = has ? "다른 파일" : "파일 고르기";
  $("btn-poster").disabled = poster.busy;
  $("btn-poster-off").hidden = !has;
  const pick = $("poster-page");
  pick.hidden = pages < 2;
  pick.disabled = poster.busy;
  if (pages > 1 && pick.options.length !== pages) pick.replaceChildren(...Array.from({ length: pages }, (_, i) => el("option", { value: String(i + 1), text: `${i + 1}쪽 / ${pages}쪽` })));
  if (pages > 1) pick.value = String(poster.page);
  img.hidden = !poster.made;
  if (poster.made) img.src = poster.made.data; else img.removeAttribute("src");
  // 포스터는 며칠 걸어 두는 것이라, 내리는 때를 따로 고르지 않았으면 붙일 때 ‘일주일 뒤’로 맞춘다. 빼면 처음대로 돌린다
  if (has !== poster.had) {
    poster.had = has;
    const until = $("until");
    if (has && until.value === "today") { until.value = "week"; poster.week = true; }
    else if (!has && poster.week && until.value === "week") until.value = "today";
    if (!has) poster.week = false;
    state.sendAsk = false;
    syncForm();
  }
}
/** 지금 보이는 공지와 예약한 공지의 포스터 그림을 받아 둔다 (미리보기에 쓴다). 받은 것과 받는 중인 것은 다시 받지 않는다 */
const posterAsked = new Set();
function fetchPosters() {
  const now = serverNow(), want = Object.values(state.cls.notices || {})
    .filter((n) => n && (!Number(n.expireAt) || now < Number(n.expireAt))).map(posterId).filter((pid) => pid && !posterData[pid] && !posterAsked.has(pid));
  if (!want.length) return;
  for (const pid of want) posterAsked.add(pid);
  Promise.all(want.map((pid) => api.get(`v2/posters/${pid}/data`, true).then((d) => { if (typeof d === "string" && d.startsWith("data:image/")) posterData[pid] = d; }, () => {})))
    .then(() => renderPreview());
}
/** 다 쓴 포스터 그림을 지운다: 공지가 내려가고 지난 공지에서도 지워질 때(7일 뒤)쯤. 들어올 때 한 번 */
async function cleanPosters() {
  const list = await api.get("v2/posterList").catch(() => null);
  if (!list || typeof list !== "object") return;
  const old = serverNow() - KEEP_PAST_MS, patch = {};
  for (const [pid, until] of Object.entries(list)) if (!(Number(until) > old)) { patch[`posters/${pid}`] = null; patch[`posterList/${pid}`] = null; }
  if (Object.keys(patch).length) await api.patch("v2", patch).catch(() => {});
}
async function uploadPhotos(files) {
  const room = PHOTO_MAX - photoEntries().length;
  const picked = [...files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|gif|webp|heic|bmp)$/i.test(f.name));
  if (!picked.length) { say("photo-msg", "사진 파일을 골라 주세요.", true); return; }
  if (room <= 0) { say("photo-msg", `${PHOTO_MAX}장까지 올릴 수 있습니다. 먼저 지우고 올려 주세요.`, true); return; }
  const todo = picked.slice(0, room), code = state.code;
  state.photoBusy = true; renderPhotos();
  let done = 0, bad = 0;
  try {
    for (const f of todo) {
      say("photo-msg", `올리는 중… (${done + bad + 1}/${todo.length})`);
      let p;
      try { p = await shrinkPhoto(f); } catch (e) { bad++; continue; }
      const id = pushId();
      const ok = await run("photo-msg", () => api.patch("v2", {
        [`photos/${code}/${id}`]: { data: p.data },
        [`classes/${code}/photoList/${id}`]: { w: p.w, h: p.h, at: { ".sv": "timestamp" } },
      }));
      if (!ok) { state.photoBusy = false; renderPhotos(); return; }
      if (state.photos && state.photos.code === code) state.photos.map[id] = p.data;
      done++;
    }
    await loadClass().catch(() => {});
  } finally {
    state.photoBusy = false;
  }
  renderAll();
  const skipped = picked.length - todo.length;
  say("photo-msg", [done ? `${done}장 올렸습니다.` : "", bad ? `${bad}장은 사진으로 읽지 못했습니다.` : "", skipped ? `${skipped}장은 ${PHOTO_MAX}장이 넘어 올리지 않았습니다.` : ""].filter(Boolean).join(" "), !done);
}

// ---- 학교 공통

function renderSchool() {
  const day = state.school.day, now = today();
  const modeName = (m) => (m === "mock" ? "모의고사 일과" : "단축수업");
  $("day-now").textContent = !day ? "오늘은 평소 일과입니다."
    : day.date === now ? `오늘은 ${modeName(day.mode)}로 정해져 있습니다.`
    : `${fmtYmd(day.date)}은 ${modeName(day.mode)}로 정해져 있습니다. 오늘은 평소 일과입니다.`;
  $("btn-day-clear").hidden = !day;
  if (!$("day-date").value) $("day-date").value = now;
  if (!$("after-date").value) $("after-date").value = now;
  for (const id of ["day-date", "after-end"]) $(id).min = now;
  for (const [id, form] of [["after-date", "form-after"], ["event-date", "form-event"]]) $(id).min = edits[form] && edits[form].date < now ? edits[form].date : now;
  editCheck("form-event", state.school.events);
  if (edits["form-after"]) editCheck("form-after", state.school[edits["form-after"].kind]);

  // 강좌 하나 휴강과 전체 휴강을 한 표에 날짜순으로. 전체 휴강인 날에는 그날도 하는 강좌를 함께 적는다
  const afters = [
    ...byDate(state.school.afterOff).map((a) => ({ ...a, kind: "afterOff", text: a.name, label: a.name })),
    ...byDate(state.school.afterAll).map((a) => ({ ...a, kind: "afterAll", text: a.keep ? `전체 휴강 (하는 강좌: ${a.keep})` : "전체 휴강", label: `${fmtYmd(a.date)} 전체 휴강` })),
  ].sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.kind === b.kind ? 0 : a.kind === "afterAll" ? -1 : 1) || a.id.localeCompare(b.id));
  // 같은 휴강이 날마다 이어지면(기간으로 넣은 것) 한 줄로 묶는다. 지우면 묶인 날이 모두 지워진다
  const runs = [], open = {};
  for (const a of afters) {
    const key = `${a.kind}|${a.text}`, run = open[key];
    if (run && (a.date === run.end || a.date === msToYmd(ymdToMs(run.end) + DAY))) { run.end = a.date; run.ids.push(a.id); continue; }
    runs.push(open[key] = { ...a, end: a.date, ids: [a.id] });
  }
  fillTable("after", runs.map((a) => {
    const span = a.end !== a.date, live = a.date <= now && now <= a.end;
    const when = span ? `${fmtYmd(a.date)} ~ ${fmtYmd(a.end)}` : fmtYmd(a.date);
    const remove = () => saveThen("after-msg", () => (a.ids.length === 1 ? api.del(`v2/school/${a.kind}/${a.ids[0]}`)
      : api.patch(`v2/school/${a.kind}`, Object.fromEntries(a.ids.map((id) => [id, null])))), loadSchool, "지웠습니다.");
    const label = span ? `${when} ${a.kind === "afterAll" ? "전체 휴강" : a.label}` : a.label;
    // 고치기: 묶인 날(기간)을 통째로 넣는 칸에 돌려놓는다
    const fill = () => {
      $("after-date").value = a.date; $("after-end").value = span ? a.end : "";
      $("after-kind").value = a.kind === "afterAll" ? "all" : "one";
      $("after-kind").dispatchEvent(new Event("change"));
      $("after-name").value = a.kind === "afterAll" ? a.keep || "" : a.name;
    };
    return el("tr", { class: isEditing("form-after", a.ids[0]) && "editing" },
      el("td", { class: `when${live ? " soon" : ""}`, "data-label": span ? "기간" : "날짜", text: live && !span ? `오늘 ${when}` : when }),
      el("td", { class: "text", text: a.text }),
      el("td", {}, editButton(label, () => editStart("form-after", { id: a.ids[0], ids: a.ids, kind: a.kind, date: a.date }, fill, "after-msg")), " ", removeButton(label, remove)));
  }));
  const fillEvent = (e) => { $("event-name").value = e.name; $("event-date").value = e.date; };
  fillTable("event", byDate(state.school.events).map((e) => el("tr", { class: isEditing("form-event", e.id) && "editing" },
    dateCell("날짜", e.date), el("td", { class: "text", text: e.name }),
    el("td", {}, editButton(e.name, () => editStart("form-event", e, fillEvent, "event-msg")), " ",
      removeButton(e.name, () => removeItem(`v2/school/events/${e.id}`, "event-msg", loadSchool))))));

  // 고치는 중인 표는 다시 그리지 않는다
  const editing = (id) => $(id).contains(document.activeElement);
  if (!state.bellsDirty && !editing("tbl-bells")) {
    const saved = state.school.bells || {};
    state.bells = JSON.parse(JSON.stringify({ normal: saved.normal || DEFAULT_BELLS.normal, short: saved.short || DEFAULT_BELLS.short }));
    renderBells();
  }
  if (!state.mockDirty && !editing("tbl-mock")) {
    const saved = (state.school.bells || {}).mock;
    state.mock = JSON.parse(JSON.stringify(saved && saved.items ? saved : DEFAULT_MOCK));
    renderMock();
    $("mock-note").hidden = Boolean(saved);
  }
}

function renderBells() {
  const b = state.bells, kinds = ["normal", "short"];
  const count = Math.max(b.normal.starts.length, b.short.starts.length);
  const input = (kind, type, value, set, label) => el("td", {}, el("input", {
    type, value: value == null ? "" : String(value), "aria-label": `${kind === "normal" ? "평소" : "단축수업"} ${label}`, "data-bell": `${kind}-${label}`,
    min: type === "number" ? 10 : null, max: type === "number" ? 120 : null,
    onchange: (e) => { set(e.target.value); state.bellsDirty = true; },
  }));
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push(el("tr", {}, el("th", { text: `${i + 1}교시 시작` }),
      ...kinds.map((k) => input(k, "time", b[k].starts[i], (v) => { b[k].starts[i] = v; }, `${i + 1}교시 시작`))));
  }
  rows.push(el("tr", {}, el("th", { text: "수업 시간(분)" }), ...kinds.map((k) => input(k, "number", b[k].classMin, (v) => { b[k].classMin = Number(v); }, "수업 시간"))));
  rows.push(el("tr", {}, el("th", { text: "청소 시작" }), ...kinds.map((k) => input(k, "time", b[k].clean, (v) => { b[k].clean = v; }, "청소 시작"))));
  rows.push(el("tr", {}, el("th", { text: "종례 끝" }), ...kinds.map((k) => input(k, "time", b[k].closingEnd, (v) => { b[k].closingEnd = v; }, "종례 끝"))));
  $("list-bells").replaceChildren(...rows);
  $("btn-bell-remove").disabled = count <= 1;
}

function renderMock() {
  const m = state.mock;
  const touch = () => { state.mockDirty = true; };
  $("list-mock").replaceChildren(...m.items.map((it, i) => el("tr", {},
    el("td", {}, el("input", { type: "text", maxlength: 8, value: it.rest ? "" : it.no || "", placeholder: it.rest ? "" : "1교시", disabled: it.rest === true, "aria-label": `${i + 1}째 줄 교시`, onchange: (e) => { it.no = e.target.value.trim(); touch(); } })),
    el("td", {}, el("input", { type: "text", maxlength: 12, value: it.sub || "", placeholder: "과목", "aria-label": `${i + 1}째 줄 과목`, onchange: (e) => { it.sub = e.target.value.trim(); touch(); } })),
    el("td", { "data-label": "시작" }, el("input", { type: "time", value: it.start || "", "aria-label": `${i + 1}째 줄 시작`, onchange: (e) => { it.start = e.target.value; touch(); } })),
    el("td", { "data-label": "끝" }, el("input", { type: "time", value: it.end || "", "aria-label": `${i + 1}째 줄 끝`, onchange: (e) => { it.end = e.target.value; touch(); } })),
    el("td", { class: "center", "data-label": "쉬는 시간" }, el("input", { type: "checkbox", checked: it.rest === true, "aria-label": `${i + 1}째 줄은 쉬는 시간`, onchange: (e) => { it.rest = e.target.checked; touch(); renderMock(); } })),
    el("td", {}, el("button", { type: "button", text: "빼기", "aria-label": `${i + 1}째 줄 빼기`, onclick: () => { m.items.splice(i, 1); touch(); renderMock(); } })))));
  $("mock-clean").value = m.clean || "";
  $("mock-close").value = m.closingEnd || "";
}

// ---- 관리

function renderAdmin() {
  $("list-classes").replaceChildren(...sortedClasses().map(([code, name]) => {
    const asking = state.confirmDelete === code;
    const actions = asking
      ? el("td", {}, el("button", { type: "button", class: "err", text: "정말 지우기", onclick: () => deleteClass(code) }), " ",
          el("button", { type: "button", text: "취소", onclick: () => { state.confirmDelete = null; renderAdmin(); } }))
      : el("td", {}, el("button", { type: "button", text: "지우기", "aria-label": `${name} 지우기`, onclick: () => { state.confirmDelete = code; renderAdmin(); } }));
    const p = code === state.code ? state.presence : state.allPresence[code];
    return el("tr", { "data-code": code },
      el("td", { text: name }), el("td", { "data-label": "반 코드" }, el("code", { text: code })),
      el("td", { "data-label": "칠판", text: !p || !p.seen ? "연결된 적 없음" : isOn(p) ? "켜짐" : "꺼짐" }), actions);
  }));
  if (state.confirmDelete) say("classes-msg", `${state.classes[state.confirmDelete] || ""}의 공지와 수행평가, 가정통신문, 생일이 모두 지워지고 그 칠판에는 더 이상 나오지 않습니다.`, true);
  renderBackup();
}

// ---- 백업: 모든 반과 학교 공통 자료를 파일 하나로 받아 두고, 그 파일에서 반 하나나 학교 공통을 되돌린다
// (공용 비밀번호를 아는 누구나 지울 수 있으므로, 실수로 지웠을 때 돌아갈 곳을 둔다. 사진과 포스터 그림은 커서 넣지 않는다)
const BACKUP_KIND = "classboard-backup";
// 되돌리는 것: 반의 설정과 일정. 공지(이미 지났고 포스터 그림이 없을 수 있다)와 사진은 되돌리지 않는다
const RESTORE_CLASS = ["birthdays", "zones", "on", "perfs", "letters"];
const RESTORE_SCHOOL = ["day", "bells", "afterOff", "afterAll", "events"];
const count = (o) => (o && typeof o === "object" ? Object.keys(o).length : 0);

async function downloadBackup() {
  const btn = $("btn-backup");
  btn.disabled = true;
  say("backup-msg", "모으는 중…");
  await run("backup-msg", async () => {
    const index = (await api.get("v2/index")) || {}, codes = Object.keys(index);
    const [school, presets, ...list] = await Promise.all([api.get("v2/school"), api.get("v2/staff/presets"), ...codes.map((c) => api.get(`v2/classes/${c}`))]);
    const file = {
      kind: BACKUP_KIND, version: 1, at: Math.round(serverNow()), index,
      classes: Object.fromEntries(codes.map((c, i) => [c, list[i] || {}])),
      school: school || {}, presets: Array.isArray(presets) ? presets : null,
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: "application/json" }));
    a.download = `알림판-백업-${today()}.json`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    say("backup-msg", `내려받았습니다 (반 ${codes.length}개).`);
  }, "내려받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.");
  btn.disabled = false;
}

async function pickBackup(file) {
  state.restore = null;
  try {
    if (file.size > 20_000_000) throw new Error("too big");
    const v = JSON.parse(await file.text());
    if (!v || v.kind !== BACKUP_KIND || !v.classes || typeof v.classes !== "object" || Array.isArray(v.classes)) throw new Error("not a backup");
    state.backup = v;
    say("restore-msg", "");
  } catch (e) {
    state.backup = null;
    say("restore-msg", "알림판 백업 파일이 아닙니다. ‘백업 파일 내려받기’로 받은 파일을 골라 주세요.", true);
  }
  renderBackup();
}
const backupName = (b, code) => String((b.index || {})[code] || (b.classes[code] || {}).name || code).slice(0, 40);

function renderBackup() {
  const b = state.backup;
  $("restore-box").hidden = !b;
  if (!b) { $("restore-info").textContent = ""; return; }
  const t = new Date(Number(b.at) || 0);
  $("restore-info").textContent = `${msToYmd(t.getTime())} ${pad(t.getHours())}:${pad(t.getMinutes())}에 받은 백업 (반 ${count(b.classes)}개)`;
  const pick = $("restore-class"), chosen = pick.value;
  const names = Object.keys(b.classes).map((code) => [code, backupName(b, code)]).sort((x, y) => x[1].localeCompare(y[1], "ko", { numeric: true }));
  pick.replaceChildren(...names.map(([code, name]) => el("option", { value: code, text: state.classes[code] ? name : `${name} (지금은 없는 반)` })));
  pick.value = names.some(([c]) => c === chosen) ? chosen : names.some(([c]) => c === state.code) ? state.code : (names[0] || [""])[0];
  $("btn-restore-class").disabled = !names.length;
  const r = state.restore;
  $("restore-ask").hidden = $("restore-confirm").hidden = !r;
  if (!r) return;
  if (r.kind === "school") {
    $("restore-ask").textContent = "학교 공통 자료(오늘 일과, 수업 시각, 방과후 휴강, 시험·방학 날짜, 자주 쓰는 문구)가 백업 때 것으로 바뀝니다. 그 뒤에 넣은 것은 사라집니다.";
  } else {
    const c = b.classes[r.code] || {};
    $("restore-ask").textContent = `${backupName(b, r.code)}의 생일 ${count(c.birthdays)}명, 청소 구역, 칸 설정, 수행평가 ${count(freshOnly(c.perfs))}건, 가정통신문 ${count(freshOnly(c.letters))}건이 백업 때 것으로 바뀝니다.`
      + (state.classes[r.code] ? " 그 뒤에 넣은 것은 사라집니다." : " 지워진 반이라 같은 반 코드로 다시 만듭니다.");
  }
}
/** 날짜가 지나지 않은 일정만 (지난 수행평가와 가정통신문은 되돌리지 않는다) */
function freshOnly(o) {
  const day = today();
  const out = Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).filter(([, v]) => v && typeof v === "object" && String(v.date) >= day));
  return count(out) ? out : null;
}

async function restoreBackup() {
  const b = state.backup, r = state.restore;
  if (!b || !r) return;
  state.restore = null;
  const patch = {};
  let done;
  if (r.kind === "school") {
    for (const k of RESTORE_SCHOOL) patch[`school/${k}`] = (b.school || {})[k] ?? null;
    if (Array.isArray(b.presets)) patch["staff/presets"] = b.presets;
    done = "학교 공통 자료를 되돌렸습니다.";
  } else {
    const c = b.classes[r.code], name = backupName(b, r.code);
    if (!c) { renderBackup(); return; }
    if (!state.classes[r.code]) { patch[`index/${r.code}`] = name; patch[`classes/${r.code}/name`] = name; }
    for (const k of RESTORE_CLASS) patch[`classes/${r.code}/${k}`] = (k === "perfs" || k === "letters" ? freshOnly(c[k]) : c[k]) ?? null;
    done = `되돌렸습니다 (${name}).`;
  }
  for (const id of ["btn-restore-class", "btn-restore-school"]) $(id).disabled = true;
  const ok = await run("restore-msg", async () => {
    await api.patch("v2", patch);
    await Promise.all([loadIndex(), loadSchool()]);
    state.bells = null; state.mock = null; state.bellsDirty = state.mockDirty = state.zonesDirty = false; // 고치던 일과표는 되돌린 것으로 다시 읽는다
    await loadClass();
  }, "되돌리지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.",
  "되돌리지 못했습니다. 백업 파일의 자료를 파이어베이스가 받지 않았습니다. 최신 보안 규칙(firebase-rules.json)을 붙여 넣었는지 확인한 뒤 다시 눌러 주세요.");
  for (const id of ["btn-restore-class", "btn-restore-school"]) $(id).disabled = false;
  renderAll();
  if (ok) say("restore-msg", done);
}

// ------------------------------------------------------------------ 동작

/** 쓰고 나서 그 부분을 다시 읽어 그린다. */
async function saveThen(msgId, work, reload, done) {
  const ok = await run(msgId, async () => { await work(); await reload(); });
  if (ok) { renderAll(); if (done) say(msgId, done); }
  return ok;
}
const removeItem = (path, msgId, reload) => saveThen(msgId, () => api.del(path), reload, "지웠습니다.");

// ---- 공지

// 공지 글에 든 첫 주소(http, https). 칠판은 주소 글자 대신 QR코드를 보여 준다.
// 찾는 법은 칠판 화면(board/board.html 의 linkOf)과 같아야 한다: 주소에 쓰는 영문·숫자·기호까지만 주소로 보고
// ("…/abc)에 참여"처럼 한글이 붙어 있어도 거기서 끝난다), 끝에 붙은 문장 부호는 뺀다
const LINK = /https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/i;
const LINK_TAIL = /[.,;:!?)\]}>'"]+$/;
/** 글을 주소와 나머지 글로 나눈다. 주소가 없으면 link 가 "" */
function splitLink(value) {
  const all = String(value == null ? "" : value), m = LINK.exec(all);
  if (!m) return { text: all, link: "" };
  const link = m[0].replace(LINK_TAIL, "");
  try { new URL(link); } catch (e) { return { text: all, link: "" }; }
  const text = `${all.slice(0, m.index).replace(/[ \t]+$/, "")} ${all.slice(m.index + link.length).replace(/^[ \t]+/, "")}`.trim();
  return { text, link };
}
/** QR 링크 칸에 적은 것을 저장할 주소로 다듬는다. 주소가 아니면 null.
 *  앞에 https:// 가 빠진 주소(forms.gle/abc)에는 붙여 주고, 한글이 든 주소는 %로 바꿔 적는다(칠판이 주소 끝까지 읽도록 영문·숫자·기호로만 저장한다) */
function cleanLink(value) {
  let v = value.trim().replace(LINK_TAIL, ""); // 문장에서 긁어 온 주소 끝의 마침표 같은 것은 뺀다 (칠판도 뺀다)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && /^[^\s/?#@]+\.[^\s/?#@.]+(?:[/?#]\S*)?$/.test(v)) v = `https://${v}`;
  if (!/^https?:\/\/\S+$/i.test(v)) return null;
  let url;
  try { url = new URL(v); } catch (e) { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const found = splitLink(url.href);
  return found.link === url.href && !found.text ? url.href : null; // 칠판이 읽을 주소와 한 글자도 다르지 않을 때만 받는다
}

// ---- 받는 반: 이 반, 학년 묶음, 모든 반. 학년은 반 이름 앞의 숫자에서 읽는다("1학년 3반", "1-3")
const GRADE_GROUPS = [["g1", [1], "1학년"], ["g2", [2], "2학년"], ["g3", [3], "3학년"], ["g12", [1, 2], "1·2학년"], ["g23", [2, 3], "2·3학년"], ["g13", [1, 3], "1·3학년"]];
const gradeOf = (name) => { const m = /^\s*([1-3])\s*(?:학년|-|\.)/.exec(String(name || "")); return m ? Number(m[1]) : 0; };
function targets(to) {
  const all = Object.keys(state.classes || {});
  if (to === "all") return all;
  const g = GRADE_GROUPS.find(([v]) => v === to);
  if (g) return all.filter((c) => g[1].includes(gradeOf(state.classes[c])));
  return state.code ? [state.code] : [];
}
const targetName = (to) => (to === "all" ? "모든 반" : (GRADE_GROUPS.find(([v]) => v === to) || [])[2] || "");
const toValueOf = (n) => (!n.all ? "one" : (GRADE_GROUPS.find((g) => g[2] === n.to) || ["all"])[0]);

function syncTargets() {
  const sel = $("to"), total = Object.keys(state.classes || {}).length;
  const opts = [["one", state.code && state.classes[state.code] ? `${state.classes[state.code]}만` : "이 반만", false],
    ...GRADE_GROUPS.map(([v, , name]) => { const n = targets(v).length; return [v, `${name}만 (${n}개 반)`, n === 0]; }),
    ["all", `모든 반 (${total}개)`, false]];
  const key = JSON.stringify(opts);
  if (sel.dataset.key !== key) { // 바뀐 때만 다시 만든다 (열어 둔 목록이 닫히지 않게)
    const keep = sel.value || "one";
    sel.replaceChildren(...opts.map(([value, text, disabled]) => el("option", { value, text, disabled })));
    sel.dataset.key = key;
    sel.value = opts.some(([v, , off]) => v === keep && !off) ? keep : "one";
  }
  if (total <= 1) sel.value = "one";
  $("to-label").hidden = $("to-row").hidden = total <= 1;
  // 보낸 공지를 고치는 중: 받는 반은 그대로다 (바꾸려면 내리고 새로 보낸다)
  const ed = state.editNotice;
  sel.disabled = Boolean(ed);
  if (ed) {
    const want = toValueOf(ed);
    sel.value = sel.querySelector(`option[value="${want}"]`) ? want : "one";
    $("to-note").hidden = false;
    $("to-note").textContent = ed.all ? `받는 반은 바꿀 수 없습니다. 고친 내용은 이 공지를 받은 반(${ed.to || "모든 반"}) 모두에 반영됩니다.` : "받는 반은 바꿀 수 없습니다.";
    return;
  }
  const to = sel.value, n = targets(to).length;
  const unknown = Object.values(state.classes || {}).filter((name) => !gradeOf(name)).length;
  $("to-note").hidden = to === "one";
  $("to-note").textContent = to === "all" ? "같은 공지가 모든 반 칠판에 한꺼번에 뜹니다. 내리거나 지울 때도 모든 반에서 함께 처리됩니다."
    : `같은 공지가 ${targetName(to)} ${n}개 반 칠판에 한꺼번에 뜹니다. 내리거나 지울 때도 그 반들에서 함께 처리됩니다.`
      + (unknown ? ` 반 이름에서 학년을 읽지 못한 반(${unknown}개)은 빠집니다.` : "");
}

/** 보내는 사람 단추 (없음 포함). 고른 것은 state.by.
 *  이 기기에서 이름을 고른 적이 있으면 그 이름 한 줄과 "바꾸기"만 보이고, 누르면 단추들이 펼쳐진다 */
function renderSenders() {
  const box = $("by-chips");
  if (!box.childElementCount) {
    box.replaceChildren(...[...SENDERS, ""].map((v) => el("button", { type: "button", role: "radio", "data-by": v, text: v || "없음",
      onclick: () => { state.by = v; if (!state.editNotice) store.set("by", v); renderSenders(); unask(); } })));
  }
  for (const b of box.children) b.setAttribute("aria-checked", String(b.dataset.by === (state.by || "")));
  const open = state.byOpen || store.get("by") === null;
  $("by-now").hidden = open;
  box.hidden = !open;
  $("by-name").textContent = state.by || "없음";
}
/** 처음 들어온 기기: 공지에 붙일 이름을 한 번 고른다. 고른 것은 이 기기에 기억한다("없음"도 고른 것으로 친다) */
function askWho() {
  return new Promise((done) => {
    $("who-chips").replaceChildren(...[...SENDERS, ""].map((v) => el("button", { type: "button", "data-by": v, text: v || "없음",
      onclick: () => { store.set("by", v); state.by = v; state.byOpen = false; done(); } })));
    show("view-who");
    $("who-chips").firstElementChild.focus();
  });
}
/** "더 넣기": 펼친 칸. 기억해 둔 것(store)에, 고치는 공지에 값이 있는 칸을 더해 펼친다 */
const moreStored = () => new Set(String(store.get("more") || "").split(",").filter((k) => MORE.includes(k)));
function syncMore() {
  for (const k of MORE) {
    const open = state.more.has(k);
    $(`more-${k}`).hidden = !open;
    document.querySelector(`[data-more="${k}"]`).setAttribute("aria-pressed", String(open));
  }
}
/** 펼친 칸을 접으면 그 칸에 넣은 것도 뺀다 (보이지 않는 것이 함께 보내지지 않게) */
function toggleMore(k) {
  const open = !state.more.has(k);
  if (open) state.more.add(k); else state.more.delete(k);
  if (!state.editNotice) {
    const kept = moreStored();
    if (open) kept.add(k); else kept.delete(k);
    store.set("more", MORE.filter((x) => kept.has(x)).join(",") || null);
  }
  if (!open) {
    if (k === "urgent") $("urgent").checked = false;
    if (k === "poster") clearPoster();
    if (k === "link") $("n-link").value = "";
    if (k === "due") { $("due").value = ""; if ($("until").value === "due") $("until").value = "today"; }
    if (k === "time") { $("when").value = "now"; $("when-at").value = ""; if (!state.editNotice) { $("until").value = "today"; $("until-at").value = ""; } }
  }
  syncMore();
  syncForm();
  if (open) { const f = $(`more-${k}`).querySelector("input:not([type=file]), select, button"); if (f) f.focus(); }
}
/** 교시 고르기: 그 학교 평소 수업 수만큼 */
function syncPeriods() {
  const count = ((state.school.bells || {}).normal || DEFAULT_BELLS.normal).starts.length, pick = $("n-period");
  if (pick.options.length === count + 1) return;
  const chosen = pick.value;
  pick.replaceChildren(el("option", { value: "", text: "교시 없음" }), ...Array.from({ length: count }, (_, i) => el("option", { value: String(i + 1), text: `${i + 1}교시` })));
  pick.value = +chosen <= count ? chosen : "";
}

function syncForm() {
  syncTargets();
  syncPeriods();
  renderSenders();
  const to = $("to").value, toMany = to !== "one";
  const urgent = $("urgent").checked;
  const later = $("when").value === "later";
  $("urgent-opts").hidden = !urgent;
  $("when-at").hidden = !later;
  if (later && !$("when-at").value) $("when-at").value = toLocalInput(Math.ceil((serverNow() + 5 * 60_000) / 600_000) * 600_000);
  // 일정 날짜·교시를 넣었으면 "오늘 끝까지" 대신 그 교시가 끝날 때, 교시가 없으면 그 날 끝까지
  const eventDay = $("n-date").value && daysTo($("n-date").value) > 0, eventPeriod = $("n-date").value && Number($("n-period").value) > 0;
  $("until").querySelector('option[value="today"]').textContent = eventPeriod ? `${$("n-period").value}교시 끝날 때` : eventDay ? "일정 날 끝까지" : later ? "그날 끝까지" : "오늘 끝까지";
  $("until").querySelector('option[value="tomorrow"]').textContent = later ? "그다음 날 끝까지" : "내일 끝까지";

  const dueOpt = $("until").querySelector('option[value="due"]');
  const hasDue = Boolean($("due").value);
  dueOpt.disabled = !hasDue;
  if (!hasDue && $("until").value === "due") $("until").value = "today";

  const custom = $("until").value === "custom";
  $("until-at").hidden = !custom;
  if (custom && !$("until-at").value) $("until-at").value = toLocalInput(endOfDay(serverNow()));

  // 보낸 공지를 고치는 중인지: 제목과 단추가 바뀌고, 고치기 취소가 보인다
  const ed = state.editNotice;
  $("h-compose").textContent = ed ? "공지 고치기" : "공지 쓰기";
  $("edit-bar").hidden = $("edit-urgent-note").hidden = !ed;
  $("poster-week-note").hidden = Boolean(ed); // 고칠 때는 포스터를 붙여도 내리는 때를 건드리지 않는다

  // 보내는 사람: 보낸 사람을 받는 보안 규칙(긴급 확인과 같은 때 넣었다)을 붙여 넣은 뒤에만 보인다
  $("by-label").hidden = $("by-row").hidden = !newRules();

  // 두 반 넘게 보낼 때는 한 번 더 묻는다 (고치는 것은 받는 반이 정해져 있어 묻지 않는다)
  const count = targets(to).length;
  if (count < 2 || ed) state.sendAsk = false;
  const ask = state.sendAsk;
  $("send-ask").hidden = $("btn-send-cancel").hidden = !ask;
  if (ask) {
    $("send-ask").textContent = `${targetName(to)} ${count}개 반 칠판에 ${urgent ? "긴급 공지로 " : ""}${later ? "예약됩니다." : "바로 뜹니다."}`
      + `${urgent ? " 반마다 알림음이 울립니다." : ""} 맞으면 한 번 더 눌러 주세요.`;
  }
  const btn = $("btn-send");
  btn.textContent = ed ? "고친 내용 저장" : ask ? (later ? "정말 예약하기" : "정말 보내기")
    : (toMany ? `${targetName(to)}에 ` : "") + (later ? "예약하기" : urgent ? "긴급으로 보내기" : "보내기");
  btn.classList.toggle("warn", urgent && !ed);
}
/** 한 번 더 묻던 것을 거둔다 (취소했거나, 묻는 사이에 공지를 고쳤다) */
function unask() {
  if (!state.sendAsk) return;
  state.sendAsk = false;
  syncForm();
}

async function send() {
  const err = $("send-error");
  err.textContent = "";
  say("msg", "");
  let text = $("text").value.trim();
  if (!text) { err.textContent = "칠판에 보일 내용을 적어 주세요."; $("text").focus(); return; }
  // QR 링크: 내용 뒤에 한 칸 띄우고 붙여 보낸다 (칠판이 글에서 주소를 찾아 QR코드로 바꾼다)
  const typedLink = $("n-link").value;
  if (typedLink.trim()) {
    const link = cleanLink(typedLink);
    if (!link) { err.textContent = "QR 링크는 https:// 로 시작하는 주소 하나만 넣어 주세요."; $("n-link").focus(); return; }
    if (splitLink(text).link) { err.textContent = "내용에도 주소가 들어 있습니다. 주소는 QR 링크 칸에만 넣어 주세요."; $("text").focus(); return; }
    text = `${text} ${link}`;
    if (text.length > TEXT_MAX) { err.textContent = `내용과 주소를 합쳐 ${TEXT_MAX}자까지 보낼 수 있습니다 (지금 ${text.length}자). 내용을 줄이거나 짧은 주소를 넣어 주세요.`; $("text").focus(); return; }
  }

  const ed = state.editNotice; // 보낸 공지를 고치는 중이면 그 공지
  const now = serverNow();
  // "지금 바로": 칠판 시계가 몇 초 느려도 곧바로 뜨도록 살짝 과거로 둔다. 이미 떠 있는 공지를 고칠 때는 띄운 때를 그대로 둔다(순서가 바뀌지 않게)
  let showAt = ed && ed.showAt <= now ? ed.showAt : now - 10_000;
  if ($("when").value === "later") {
    const t = parseLocal($("when-at").value);
    if (t == null) { err.textContent = "띄울 시각을 정해 주세요."; return; }
    if (ed && ed.showAt > now && $("when-at").value === ed.whenAt) showAt = ed.showAt; // 손대지 않은 예약 시각은 그대로
    else if (t > now) showAt = t;
  }
  const base = Math.max(showAt, now);
  const due = $("due").value;
  // 일정 날짜·교시: 날짜 없이 교시만 고르면 오늘로 본다. 지난 날은 받지 않는다
  const period = Number($("n-period").value) || 0;
  let date = $("n-date").value;
  if (!date && period) date = msToYmd(now);
  if (date && !ymdToMs(date)) { err.textContent = "일정 날짜를 다시 골라 주세요."; $("n-date").focus(); return; }
  if (date && daysTo(date) < 0 && !(ed && ed.date === date)) { err.textContent = "일정 날짜가 이미 지났습니다. 날짜를 다시 골라 주세요."; $("n-date").focus(); return; }
  let until;
  switch ($("until").value) {
    case "1h": until = base + 3_600_000; break;
    case "tomorrow": until = endOfDay(base + DAY); break;
    case "week": until = base + 7 * DAY; break;
    case "due": until = endOfDay(ymdToMs(due)); break;
    case "custom": until = parseLocal($("until-at").value); break;
    default: // 교시를 고르면 그 교시가 끝날 때, 날짜만 고르면 그날 끝까지
      if (date && period && periodEnd(date, period) != null) until = periodEnd(date, period);
      else until = endOfDay(date && daysTo(date) > 0 ? ymdToMs(date) : base);
  }
  if (ed && $("until").value === "custom" && $("until-at").value === ed.untilAt) {
    until = ed.expireAt; // 손대지 않은 내리는 때는 그대로
    // 다만 저절로 내려가던 일정 공지(그날 끝, 그 교시 끝)의 날짜·교시를 바꾸면 새 날짜·교시에 맞춰 옮긴다
    const auto = ed.date && (ed.expireAt === endOfDay(ymdToMs(ed.date)) || ed.expireAt === periodEnd(ed.date, ed.period));
    if (auto && date && (date !== ed.date || period !== ed.period)) until = eventEnd(date, period);
  }
  if (date && period && until === periodEnd(date, period) && until <= base) { err.textContent = "고른 교시가 이미 끝났습니다. 날짜나 교시를 다시 골라 주세요."; $("n-period").focus(); return; }
  if (until == null) { err.textContent = "내릴 시각을 정해 주세요."; return; }
  if (until <= base) { err.textContent = "내리는 때가 띄우는 때보다 뒤여야 합니다."; return; }

  if (poster.busy) { err.textContent = "포스터를 그림으로 바꾸는 중입니다. 잠시 뒤에 다시 눌러 주세요."; return; }
  const urgent = $("urgent").checked;
  const by = newRules() ? String(state.by || "").slice(0, BY_MAX) : "";
  if (ed) {
    const fields = { text, urgent, showAt: Math.round(showAt), expireAt: Math.round(until), bannerSec: urgent ? Number($("banner-sec").value) : null, due: due || null };
    if (date !== (ed.date || "")) fields.date = date || null; // 바꾼 것만 쓴다 (예전 보안 규칙에서도 다른 것은 고칠 수 있게)
    if (period !== (ed.period || 0)) fields.period = period || null;
    if (newRules() && by !== (ed.by || "")) fields.by = by || null;
    return saveNoticeEdit(ed, fields);
  }
  const notice = { text, urgent, showAt: Math.round(showAt), expireAt: Math.round(until), createdAt: { ".sv": "timestamp" } };
  if (urgent) notice.bannerSec = Number($("banner-sec").value);
  if (due) notice.due = due;
  if (date) notice.date = date;
  if (period) notice.period = period;
  // 보낸 사람: 칠판 공지 줄 끝에 작게 보이고, 보낸 공지 목록에도 남는다
  if (by) notice.by = by;
  // 포스터: 그림은 한 번만 두고 공지(여러 반이면 모든 반의 공지)가 번호로 가리킨다. 공지와 한꺼번에 쓰므로 하나만 쓰이는 일이 없다
  const made = poster.made, pid = made ? pushId() : null, extra = {};
  if (made) {
    notice.poster = { id: pid, w: made.w, h: made.h };
    extra[`posters/${pid}`] = { data: made.data, until: notice.expireAt };
    extra[`posterList/${pid}`] = notice.expireAt;
  }

  const btn = $("btn-send");
  const typed = $("text").value;
  const scheduled = showAt > now;
  const to = $("to").value, codes = targets(to), toMany = to !== "one";
  if (!codes.length) { err.textContent = "받을 반이 없습니다. 받는 반을 다시 골라 주세요."; return; }
  // 두 반 넘게 보내는 것은 한 번 더 묻는다 (실수로 모든 반 칠판에 뜨거나 알림음이 울리지 않게)
  if (codes.length > 1 && !state.sendAsk) { state.sendAsk = true; syncForm(); return; }
  state.sendAsk = false;
  btn.disabled = true;
  try {
    if (toMany) {
      // 여러 반(학년 묶음, 모든 반): 같은 번호로 한 번에 쓴다. 하나라도 막히면 아무 반에도 쓰이지 않는다
      const id = pushId(), patch = { ...extra };
      for (const c of codes) patch[`classes/${c}/notices/${id}`] = { ...notice, all: true, ...(to === "all" ? {} : { to: targetName(to) }) };
      try {
        await api.patch("v2", patch);
      } catch (e) {
        if (!(e && e.denied) || to === "all" || made) throw e;
        // 받는 반 이름(to)을 모르는 예전 보안 규칙: 이름 없이 다시 쓴다(목록에는 "모든 반"으로 보인다)
        for (const k of Object.keys(patch)) delete patch[k].to;
        await api.patch("v2", patch);
      }
    } else if (made) {
      await api.patch("v2", { ...extra, [`classes/${state.code}/notices/${pushId()}`]: notice });
    } else {
      await api.post(`v2/classes/${state.code}/notices`, notice);
    }
    if (made) posterData[pid] = made.data;
    // 보내는 사이에 다음 공지를 쓰기 시작했다면 글은 지우지 않는다. 긴급·예약·받는 반 같은 설정은 언제나 처음으로 돌려, 다음 공지가 실수로 긴급이나 전체 공지가 되지 않게 한다
    resetForm($("text").value !== typed, $("n-link").value !== typedLink, made && poster.made !== made);
    const done = toMany ? `${to === "all" ? `모든 반(${codes.length}개)` : `${targetName(to)}(${codes.length}개 반)`}에 ${scheduled ? "예약했습니다." : "보냈습니다."}`
      : scheduled ? "예약했습니다." : isOn(state.presence) ? "보냈습니다." : "보냈습니다. 칠판이 켜지면 전달됩니다.";
    const inPop = pop.open; // 공지 현황에서 연 창으로 보냈으면 창을 닫고 공지 현황에 알린다
    if (inPop) closeCompose();
    say(inPop ? "sent-msg" : "msg", done);
    await loadClass().catch(() => {});
    renderAll();
  } catch (e) {
    // 포스터·일정 날짜를 모르는 예전 보안 규칙이면 막힌다. 아직 들어와 있는지(다른 것은 읽히는지) 보고 규칙 때문인지 가린다
    const rulesOld = e && e.denied && (made || date || period) && await api.get("v2/staff/presets").then(() => true, () => false);
    if (rulesOld && !made) {
      err.textContent = "날짜·교시를 넣은 공지는 새 보안 규칙을 한 번 붙여 넣어야 보낼 수 있습니다. 관리자에게 알려 주시거나, 날짜·교시를 비우고 보내 주세요.";
    } else if (rulesOld) {
      err.textContent = "포스터를 붙인 공지는 새 보안 규칙을 한 번 붙여 넣어야 보낼 수 있습니다. 관리자에게 알려 주시거나, 포스터를 빼고 보내 주세요.";
    } else if (e && e.denied) lostAccess();
    else err.textContent = made ? "보내지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 포스터가 크면 조금 오래 걸릴 수 있습니다." : "보내지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.";
  } finally {
    btn.disabled = false;
  }
}

function resetForm(keepText, keepLink, keepPoster) {
  if (!keepText) $("text").value = "";
  if (!keepLink) $("n-link").value = "";
  if (!keepPoster) clearPoster();
  $("urgent").checked = false; $("when").value = "now"; $("when-at").value = ""; $("to").value = "one";
  $("until").value = "today"; $("until-at").value = ""; $("due").value = "";
  $("n-date").value = ""; $("n-period").value = "";
  state.by = store.get("by") || "";
  state.byOpen = false;
  state.more = moreStored(); // 고치느라 더 펼친 칸은 접는다
  poster.week = false;
  if (poster.file) { $("until").value = "week"; poster.week = true; state.more.add("poster"); } // 보내는 사이에 다음 포스터를 붙였다
  state.sendAsk = false;
  syncMore();
  syncForm();
}

/** 내리기: 만료 시각을 지금으로 바꾼다. 지난 공지로 옮겨 가므로 다시 쓸 수 있다. */
// 모든 반에 보낸 공지는 모든 반에서 함께 내리고 지운다. 그 반에서 이미 지운 것은 건드리지 않는다
async function copiesOf(n) {
  if (!n.all) return [state.code];
  const has = await Promise.all(Object.keys(state.classes).map(async (c) => (c === state.code || (await api.get(`v2/classes/${c}/notices/${n.id}/showAt`)) != null ? c : null)));
  return has.filter(Boolean);
}
const takeDown = (n) => saveThen("sent-msg", async () => {
  const at = Math.round(serverNow()), patch = {};
  for (const c of await copiesOf(n)) patch[`classes/${c}/notices/${n.id}/expireAt`] = at;
  await api.patch("v2", patch);
}, loadClass, n.all ? `${n.to || "모든 반"}에서 내렸습니다.` : undefined);
const posterId = (n) => (n.poster && typeof n.poster === "object" && /^[A-Za-z0-9_-]{4,40}$/.test(String(n.poster.id)) ? String(n.poster.id) : "");
const deleteNotice = (n) => saveThen("sent-msg", async () => {
  const patch = {}, pid = posterId(n);
  for (const c of await copiesOf(n)) {
    patch[`classes/${c}/notices/${n.id}`] = null; patch[`acks/${c}/${n.id}`] = null;
    if (newRules() && n.urgent) patch[`seen/${c}/${n.id}`] = null;
  }
  if (pid) { patch[`posters/${pid}`] = null; patch[`posterList/${pid}`] = null; }
  await api.patch("v2", patch);
}, loadClass, n.all ? `${n.to || "모든 반"}에서 지웠습니다.` : undefined);
/** 파이어베이스와 같은 꼴의 번호: 시각 8자 + 무작위 12자. 시간 순으로 정렬된다 */
function pushId() {
  const C = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
  let t = Math.round(serverNow()), head = "";
  for (let i = 0; i < 8; i++) { head = C[t % 64] + head; t = Math.floor(t / 64); }
  const r = crypto.getRandomValues(new Uint8Array(12));
  return head + [...r].map((x) => C[x % 64]).join("");
}
async function reusePoster(n) {
  const pid = posterId(n);
  clearPoster();
  if (!pid) return;
  const ticket = poster.ticket;
  let data = posterData[pid];
  if (!data) {
    say("poster-msg", "포스터를 불러오는 중…");
    data = await api.get(`v2/posters/${pid}/data`, true).catch(() => null);
  }
  if (ticket !== poster.ticket) return; // 그사이 다른 파일을 골랐다
  if (typeof data !== "string" || !data.startsWith("data:image/")) { say("poster-msg", "포스터 그림은 이미 지워져서 다시 붙일 수 없습니다. 파일을 다시 골라 주세요.", true); return; }
  posterData[pid] = data;
  poster.file = { name: "포스터" };
  poster.made = { data, w: Number(n.poster.w) || 1, h: Number(n.poster.h) || 1 };
  say("poster-msg", "");
  syncPoster();
}
// ---- 공지 현황에서 여는 공지 쓰기 창: 공지 쓰기 칸을 통째로 창 안으로 옮겨 쓰고(적어 둔 것과 고르던 것이 그대로다), 닫으면 제자리로 돌려놓는다
function openCompose() {
  if (pop.open) return;
  const dlg = $("dlg-compose"), item = $("item-notice-send");
  $("pop-body").append(item);
  item.hidden = false;
  pop.open = true;
  if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
  $("text").focus();
}
function closeCompose() {
  const dlg = $("dlg-compose");
  if (!pop.open) return;
  if (typeof dlg.close === "function" && dlg.open) dlg.close(); // close 가 아래 putBack 을 부른다
  else { dlg.removeAttribute("open"); putBack(); }
}
function putBack() {
  if (!pop.open) return;
  pop.open = false;
  $("item-notice-sent").before($("item-notice-send"));
  showItem("notice");
  if ($("btn-compose-pop").getClientRects().length) $("btn-compose-pop").focus();
}

// ---- 보낸 공지 고치기: 공지 쓰기 칸으로 불러와 고친 뒤 같은 공지에 덮어쓴다.
// 칠판에서는 그 자리에서 내용만 바뀐다(번호가 같아 긴급 알림음이 다시 울리거나 "전달됨"이 지워지지 않는다)
function editNotice(n) {
  const now = serverNow(), later = n.showAt > now;
  state.editNotice = null;
  const { text, link } = splitLink(n.text); // 주소는 QR 링크 칸으로 돌려놓는다
  $("text").value = text;
  $("n-link").value = link;
  $("urgent").checked = n.urgent === true;
  if (n.urgent && $("banner-sec").querySelector(`option[value="${Number(n.bannerSec)}"]`)) $("banner-sec").value = String(Number(n.bannerSec));
  $("when").value = later ? "later" : "now";
  $("when-at").value = later ? toLocalInput(n.showAt) : "";
  $("until").value = "custom";
  $("until-at").value = toLocalInput(n.expireAt);
  $("due").value = n.due || "";
  $("n-date").value = typeof n.date === "string" ? n.date : "";
  syncPeriods();
  $("n-period").value = Number(n.period) > 0 && $("n-period").querySelector(`option[value="${Number(n.period)}"]`) ? String(Number(n.period)) : "";
  state.by = typeof n.by === "string" ? n.by : "";
  state.byOpen = false;
  $("send-error").textContent = "";
  say("msg", "");
  reusePoster(n); // 붙어 있던 포스터를 불러온다 (없으면 비운다)
  poster.week = false;
  // 넣어 둔 것이 있는 칸은 펼친다 (이 기기에 기억해 둔 펼침은 바꾸지 않는다)
  state.more = moreStored();
  if (n.urgent) state.more.add("urgent");
  if (link) state.more.add("link");
  if (posterId(n)) state.more.add("poster");
  if (n.due) state.more.add("due");
  if (later) state.more.add("time");
  syncMore();
  // ticket: 이 뒤로 포스터를 바꾸거나 뺐는지 알아보는 표. whenAt·untilAt: 손대지 않은 시각은 초까지 그대로 두려고 적어 둔다
  state.editNotice = { id: n.id, all: n.all === true, to: n.to, showAt: n.showAt, expireAt: n.expireAt, pid: posterId(n), ticket: poster.ticket, whenAt: $("when-at").value, untilAt: $("until-at").value,
    date: $("n-date").value, period: Number($("n-period").value) || 0, by: state.by };
  state.sendAsk = false;
  syncForm();
  selectTab("notice", "send");
  renderNotices(); // 표에서 고치는 줄을 표시한다
  $("text").focus();
  window.scrollTo(0, 0);
}
/** 고치기를 끝낸다 (저장했거나, 취소했거나, 고치던 공지가 사라졌다). 적어 둔 것은 건드리지 않는다 */
function endNoticeEdit() {
  if (!state.editNotice) return;
  state.editNotice = null;
  syncForm();
}
function cancelNoticeEdit() {
  if (!state.editNotice) return;
  if (pop.open) closeCompose();
  endNoticeEdit();
  resetForm();
  $("send-error").textContent = "";
  selectTab("notice", "sent");
  renderNotices();
}
async function saveNoticeEdit(ed, fields) {
  const err = $("send-error"), btn = $("btn-send"), extra = {};
  // 포스터: 손대지 않았으면 그대로(내리는 때만 맞춘다), 바꿨으면 새 그림을 두고 예전 것은 지운다, 뺐으면 지운다
  const touched = poster.ticket !== ed.ticket, made = touched ? poster.made : null, pid = made ? pushId() : null;
  if (touched) {
    fields.poster = made ? { id: pid, w: made.w, h: made.h } : null;
    if (made) { extra[`posters/${pid}`] = { data: made.data, until: fields.expireAt }; extra[`posterList/${pid}`] = fields.expireAt; }
    if (ed.pid) { extra[`posters/${ed.pid}`] = null; extra[`posterList/${ed.pid}`] = null; }
  } else if (ed.pid && fields.expireAt !== ed.expireAt) {
    extra[`posters/${ed.pid}/until`] = fields.expireAt; extra[`posterList/${ed.pid}`] = fields.expireAt;
  }
  btn.disabled = true;
  try {
    // 그사이 지워진 공지를 되살리지 않는다
    if ((await api.get(`v2/classes/${state.code}/notices/${ed.id}/showAt`)) == null) {
      endNoticeEdit();
      await loadClass().catch(() => {});
      renderAll();
      err.textContent = "고치던 공지가 그사이 지워졌습니다. 적어 둔 내용은 새 공지로 보낼 수 있습니다.";
      return;
    }
    // 여러 반에 보낸 공지는 받은 반 모두에서 함께 고친다. 하나라도 막히면 아무 반에도 쓰이지 않는다
    const codes = await copiesOf(ed), patch = { ...extra };
    for (const c of codes) for (const [k, v] of Object.entries(fields)) patch[`classes/${c}/notices/${ed.id}/${k}`] = v;
    await api.patch("v2", patch);
    if (made) posterData[pid] = made.data;
    endNoticeEdit();
    resetForm();
    if (pop.open) closeCompose();
    await loadClass().catch(() => {});
    selectTab("notice", "sent");
    renderAll();
    say("sent-msg", ed.all ? `${ed.to || "모든 반"}(${codes.length}개 반)에서 고쳤습니다.` : isOn(state.presence) ? "고쳤습니다." : "고쳤습니다. 칠판이 켜지면 반영됩니다.");
  } catch (e) {
    const rulesOld = e && e.denied && (made || fields.date || fields.period) && await api.get("v2/staff/presets").then(() => true, () => false);
    if (rulesOld && !made) {
      err.textContent = "날짜·교시는 새 보안 규칙을 한 번 붙여 넣어야 저장할 수 있습니다. 관리자에게 알려 주시거나, 날짜·교시를 비우고 저장해 주세요.";
    } else if (rulesOld) {
      err.textContent = "포스터를 붙인 공지는 새 보안 규칙을 한 번 붙여 넣어야 저장할 수 있습니다. 관리자에게 알려 주시거나, 포스터를 빼고 저장해 주세요.";
    } else if (e && e.denied) lostAccess();
    else err.textContent = "고치지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.";
  } finally {
    btn.disabled = false;
  }
}
function reuse(n) {
  endNoticeEdit(); // 다시 쓰기는 새 공지다
  const { text, link } = splitLink(n.text); // 주소는 QR 링크 칸으로 돌려놓는다
  $("text").value = text;
  $("n-link").value = link;
  reusePoster(n);
  $("urgent").checked = Boolean(n.urgent);
  if (typeof n.by === "string" && n.by) state.by = n.by;
  if (n.urgent) state.more.add("urgent");
  if (link) state.more.add("link");
  if (posterId(n)) state.more.add("poster");
  syncMore();
  syncTargets();
  const want = Object.keys(state.classes).length > 1 ? toValueOf(n) : "one";
  $("to").value = $("to").querySelector(`option[value="${want}"]:not(:disabled)`) ? want : "one";
  syncForm();
  selectTab("notice", "send");
  $("text").focus();
  window.scrollTo(0, 0);
}

// ---- 일정, 생일, 학교 공통의 "추가"

/** 이름과 날짜를 받아 목록에 한 줄 넣는 꼴이 같아서 한곳에서 처리한다. */
function addDated(formId, msgId, path, build, reload, done) {
  on(formId, async () => {
    const cur = edits[formId]; // 고치는 중이면 그 줄
    const item = build(cur);
    if (typeof item === "string") return say(msgId, item, true);
    const inputs = [...$(formId).querySelectorAll('input:not([type="date"])')], typed = inputs.map((i) => i.value);
    const ok = await saveThen(msgId, () => (cur ? api.put(`${path()}/${cur.id}`, item) : api.post(path(), item)), reload, cur ? "고쳤습니다." : "추가했습니다.");
    // 글 칸을 비운다. 저장하는 사이에 다음 것을 쓰기 시작한 칸은 그대로 둔다
    if (ok) inputs.forEach((input, i) => { if (input.value === typed[i]) input.value = ""; });
    if (ok && cur && edits[formId] === cur) { editEnd(formId); renderAll(); }
    if (ok && done) done();
  });
}
// keep: 고치는 줄의 원래 날짜. 지난 날이어도 그대로 둘 수는 있다
const futureDate = (id, keep) => { const v = $(id).value; return !ymdToMs(v) ? "날짜를 골라 주세요." : v < today() && v !== keep ? "지난 날짜는 넣을 수 없습니다." : null; };

/** "김철수 3/14", "이영희 2009.11.02", "박지호\t5월 21일" 같은 줄에서 이름과 월-일을 꺼낸다. */
function parseBirthdayLine(line) {
  const m = /(?:\d{4}\s*[.\-/년]\s*)?(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?\s*$/.exec(line.trim());
  if (!m) return null;
  const month = +m[1], day = +m[2];
  const name = line.trim().slice(0, m.index).replace(/[\s,;:]+$/, "").replace(/^\d+[\s.)]+/, "").trim().slice(0, 20);
  if (!name || month < 1 || month > 12 || day < 1 || day > new Date(2024, month, 0).getDate()) return null;
  return { name, md: `${pad(month)}-${pad(day)}` };
}

async function addBirthdays() {
  const lines = $("bday-lines").value.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return say("bday-bulk-msg", "이름과 생일을 한 줄에 한 명씩 적어 주세요.", true);
  const good = [], bad = [];
  for (const l of lines) { const b = parseBirthdayLine(l); if (b) good.push(b); else bad.push(l); }
  if (!good.length) return say("bday-bulk-msg", "읽을 수 있는 줄이 없습니다. ‘김철수 3/14’처럼 적어 주세요.", true);
  const have = new Set(Object.values(state.cls.birthdays || {}).map((b) => `${b.name}|${b.md}`));
  const fresh = good.filter((b) => !have.has(`${b.name}|${b.md}`));
  const ok = await saveThen("bday-bulk-msg", async () => { for (const b of fresh) await api.post(`v2/classes/${state.code}/birthdays`, b); }, loadClass);
  if (!ok) return;
  $("bday-lines").value = bad.join("\n");
  say("bday-bulk-msg", bad.length ? `${fresh.length}명을 추가했습니다. 읽지 못한 ${bad.length}줄은 남겨 두었습니다.` : `${fresh.length}명을 추가했습니다.`, bad.length > 0);
}

async function setOn(key, on) {
  // 켠 것은 지우고, 끈 것만 false 로 적어 둔다. 기본이 꺼짐인 칸은 거꾸로 켠 것만 true 로 적는다
  const off = OFF_BY_DEFAULT.has(key);
  const msg = ON_KEYS.some(([k]) => k === key) ? "on-msg" : "game-msg"; // 누른 항목 안에서 알린다
  const ok = await saveThen(msg, () => (on === !off ? api.del(`v2/classes/${state.code}/on/${key}`) : api.put(`v2/classes/${state.code}/on/${key}`, on)), loadClass, "저장했습니다.");
  // 저장되지 않았으면 체크도 되돌린다. 칠판에 보이는 것과 다르게 체크된 채로 두지 않는다
  if (!ok) { const box = document.querySelector(`input[data-on="${key}"]`); if (box) box.checked = !on; }
}
// 테마: 고른 것 하나만 true 로 적고 나머지는 지운다(칠판이면 모두 지운다). 시기별 테마를 저절로 바꾸기는 끈 것만 false 로 적는다
async function setTheme() {
  const base = $("theme-base").value, patch = { themeAuto: $("theme-auto").checked ? null : false };
  const want = themeKeys(base);
  for (const key of new Set(Object.keys(THEME_KEYS).flatMap(themeKeys).map((k) => k.replace("!", "")))) patch[key] = want.includes(key) ? true : want.includes("!" + key) ? false : null;
  const ok = await saveThen("theme-msg", () => api.patch(`v2/classes/${state.code}/on`, patch), loadClass, "저장했습니다.");
  if (!ok) {
    const on = (state.cls && state.cls.on) || {};
    $("theme-base").value = themeIn(on);
    $("theme-auto").checked = on.themeAuto !== false;
  }
}

function checkBells(b, name) {
  if (!b.starts.length || !b.starts.every(isTime)) return `${name} 칸의 교시 시작 시각을 모두 넣어 주세요.`;
  for (let i = 1; i < b.starts.length; i++) if (toMin(b.starts[i]) <= toMin(b.starts[i - 1])) return `${name} 칸의 ${i + 1}교시가 앞 교시보다 빠릅니다.`;
  if (!(b.classMin >= 10 && b.classMin <= 120)) return `${name} 칸의 수업 시간은 10분에서 120분 사이로 넣어 주세요.`;
  if (!isTime(b.clean) || !isTime(b.closingEnd)) return `${name} 칸의 청소 시작과 종례 끝을 넣어 주세요.`;
  if (toMin(b.closingEnd) <= toMin(b.clean)) return `${name} 칸의 종례 끝이 청소 시작보다 뒤여야 합니다.`;
  return null;
}
async function saveBells() {
  const b = state.bells;
  const problem = checkBells(b.normal, "평소") || checkBells(b.short, "단축수업");
  if (problem) return say("bells-msg", problem, true);
  const clean = (x) => ({ starts: x.starts.slice(), classMin: Math.round(x.classMin), clean: x.clean, closingEnd: x.closingEnd });
  const ok = await saveThen("bells-msg", () => api.patch("v2/school/bells", { normal: clean(b.normal), short: clean(b.short) }), async () => { state.bellsDirty = false; await loadSchool(); });
  if (ok) say("bells-msg", "저장했습니다. 모든 반 칠판에 적용됩니다.");
}
function mockProblem(m) {
  if (!m.items.length) return "시험 줄을 하나 이상 넣어 주세요.";
  for (const [i, it] of m.items.entries()) {
    if (!it.sub) return `${i + 1}째 줄의 과목을 넣어 주세요.`;
    if (!isTime(it.start) || !isTime(it.end)) return `${i + 1}째 줄의 시작과 끝을 넣어 주세요.`;
    if (toMin(it.end) <= toMin(it.start)) return `${i + 1}째 줄의 끝이 시작보다 뒤여야 합니다.`;
  }
  if (!m.items.some((it) => !it.rest)) return "쉬는 시간이 아닌 줄이 하나는 있어야 합니다.";
  if (!isTime(m.clean) || !isTime(m.closingEnd)) return "청소 시작과 종례 끝을 넣어 주세요.";
  if (toMin(m.closingEnd) <= toMin(m.clean)) return "종례 끝이 청소 시작보다 뒤여야 합니다.";
  return null;
}
async function saveMock() {
  const m = state.mock;
  m.clean = $("mock-clean").value; m.closingEnd = $("mock-close").value;
  const problem = mockProblem(m);
  if (problem) return say("mock-msg", problem, true);
  const items = m.items.map((it) => {
    const o = { no: it.rest ? "" : (it.no || ""), sub: it.sub, start: it.start, end: it.end };
    if (it.rest) o.rest = true;
    return o;
  }).sort((a, b) => toMin(a.start) - toMin(b.start));
  const ok = await saveThen("mock-msg", () => api.put("v2/school/bells/mock", { items, clean: m.clean, closingEnd: m.closingEnd }), async () => { state.mockDirty = false; await loadSchool(); });
  if (ok) say("mock-msg", "저장했습니다.");
}

// ---- 반, 비밀번호

/** 반을 만든다. 첫 반이면 그 반으로 들어가고, 관리 탭에서 추가한 반은 보던 반을 그대로 둔다. */
async function createClass(name, msgId, switchTo) {
  const code = genCode();
  const ok = await run(msgId, async () => {
    await api.patch("v2", { [`index/${code}`]: name, [`classes/${code}/name`]: name });
    if (switchTo) { state.code = code; store.set("code", code); }
    await Promise.all([loadIndex(), switchTo ? loadClass() : null]);
  });
  return ok ? code : null;
}
async function deleteClass(code) {
  const name = state.classes[code] || "";
  state.confirmDelete = null;
  const ok = await run("classes-msg", async () => {
    await api.patch("v2", { [`classes/${code}`]: null, [`index/${code}`]: null, [`presence/${code}`]: null, [`acks/${code}`]: null, [`photos/${code}`]: null,
      ...(newRules() ? { [`seen/${code}`]: null } : {}) });
    if (state.code === code) { state.code = null; state.cls = {}; state.acks = {}; state.presence = null; }
    await loadIndex();
    if (state.code) await loadClass();
  });
  if (!ok) return;
  if (!state.code) { show("view-newclass"); return; }
  renderAll();
  say("classes-msg", `반을 지웠습니다(${name}).`);
}

function bindUi() {
  $("btn-retry").addEventListener("click", boot);
  $("form-password").addEventListener("submit", (e) => { e.preventDefault(); submitPassword(); });

  on("form-firstclass", async () => {
    const name = $("first-class-name").value.trim();
    if (!name || !(await createClass(name, "first-msg", true))) return;
    $("first-class-name").value = "";
    selectTab("class", "info", { replace: true }); // 칠판에 넣을 반 코드가 있는 곳
    renderAll();
    show("view-main");
  });

  for (const t of TABS) { showItem(t); $(`tabbtn-${t}`).addEventListener("click", () => selectTab(t)); } // 탭마다 지난번에 보던 항목을 펴 둔다
  for (const btn of document.querySelectorAll("[data-sub]")) {
    btn.addEventListener("click", () => {
      const [tab, item] = btn.dataset.sub.split("/");
      selectTab(tab, item);
      // 긴 항목을 내려 보다가 바꿨으면 새 항목의 처음이 보이게 올린다
      const top = $(`tab-${tab}`).querySelector(".place").getBoundingClientRect().top;
      if (top < 0) window.scrollBy(0, top - 8);
    });
  }
  for (const t of TABS) subNav(t).addEventListener("scroll", () => fadeChips(t), { passive: true });
  window.addEventListener("resize", () => showChip(state.tab));
  window.addEventListener("hashchange", () => { // 뒤로·앞으로 가기, 주소를 직접 고친 때
    const place = readPlace();
    if (!entered || $("view-main").hidden) return;
    if (!place) return writePlace(true); // 없는 곳이면 보던 곳의 주소로 되돌린다
    if (place.tab === state.tab && (place.item || state.sub[place.tab]) === state.sub[place.tab]) return writePlace(true);
    selectTab(place.tab, place.item, { replace: true });
  });

  // 칠판 미리보기
  $("btn-preview").addEventListener("click", () => openPreview(true));
  $("btn-preview-close").addEventListener("click", () => openPreview(false));
  $("preview").addEventListener("keydown", (e) => { if (e.key === "Escape" && preview.open) openPreview(false); });
  $("preview-sim").addEventListener("change", renderPreview);
  WIDE.addEventListener("change", renderPreview);
  window.addEventListener("message", (e) => { // 알림판 화면이 다 떴다고 알리면 자료를 넘긴다
    if ((HOME !== "*" && e.origin !== HOME) || e.source !== $("preview-board").contentWindow || !e.data || e.data.type !== "classboard-preview-ready") return;
    preview.ready = true;
    renderPreview();
  });
  $("class-select").addEventListener("change", async (e) => {
    state.code = e.target.value;
    store.set("code", state.code);
    state.cls = {}; state.acks = {}; state.presence = null; state.zonesDirty = false; state.moved = "";
    // 다른 반으로 옮기면 고치던 것은 거둔다 (그 반의 공지·일정이 아니다)
    for (const f of ["form-perf", "form-letter", "form-bday"]) editEnd(f, true);
    if (state.editNotice) { endNoticeEdit(); resetForm(); $("send-error").textContent = ""; }
    renderAll();
    await run("top-error", loadClass, "불러오지 못했습니다. 인터넷 연결을 확인해 주세요.");
    renderAll();
  });

  // 공지
  $("text").addEventListener("input", () => { $("send-error").textContent = ""; });
  for (const id of ["to", "urgent", "when", "until", "due", "when-at", "until-at"]) {
    $(id).addEventListener("change", () => {
      $("send-error").textContent = "";
      if (id === "until") poster.week = false; // 직접 골랐다: 포스터를 빼도 그대로 둔다
      // 마감일을 넣으면 내리는 때를 마감일 끝으로 (직접 고른 것이 없을 때만)
      if (id === "due" && $("due").value && ($("until").value === "today" || ($("until").value === "week" && poster.week))) {
        $("until").querySelector('option[value="due"]').disabled = false;
        $("until").value = "due";
        poster.week = false;
      }
      syncForm();
    });
  }
  $("btn-send").addEventListener("click", send);
  $("btn-compose-pop").addEventListener("click", openCompose);
  $("btn-pop-close").addEventListener("click", closeCompose);
  $("dlg-compose").addEventListener("close", putBack); // Esc 로 닫아도 제자리로
  $("btn-by-change").addEventListener("click", () => {
    state.byOpen = true; renderSenders();
    ($("by-chips").querySelector('[aria-checked="true"]') || $("by-chips").firstElementChild).focus();
  });
  $("btn-edit-cancel").addEventListener("click", cancelNoticeEdit);
  $("btn-send-cancel").addEventListener("click", () => { unask(); $("btn-send").focus(); });
  // 묻는 사이에 공지를 고치면 처음부터 다시 묻는다
  for (const type of ["input", "change"]) $("item-notice-send").addEventListener(type, unask);
  state.by = store.get("by") || "";
  state.more = moreStored();
  for (const b of document.querySelectorAll("[data-more]")) b.addEventListener("click", () => toggleMore(b.dataset.more));
  for (const id of ["n-date", "n-period"]) $(id).addEventListener("change", () => {
    $("send-error").textContent = "";
    if (id === "n-period" && $("n-period").value && !$("n-date").value) $("n-date").value = msToYmd(serverNow()); // 교시만 고르면 오늘
    syncForm();
  });
  syncMore();
  // 백업
  $("btn-backup").addEventListener("click", downloadBackup);
  $("btn-restore-pick").addEventListener("click", () => $("restore-file").click());
  $("restore-file").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) pickBackup(f); });
  $("restore-class").addEventListener("change", () => { state.restore = null; renderBackup(); });
  $("btn-restore-class").addEventListener("click", () => { state.restore = { kind: "class", code: $("restore-class").value }; renderBackup(); $("btn-restore-go").focus(); });
  $("btn-restore-school").addEventListener("click", () => { state.restore = { kind: "school" }; renderBackup(); $("btn-restore-go").focus(); });
  $("btn-restore-cancel").addEventListener("click", () => { state.restore = null; renderBackup(); });
  $("btn-restore-go").addEventListener("click", restoreBackup);
  $("btn-poster").addEventListener("click", () => $("poster-file").click());
  $("poster-file").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) { $("send-error").textContent = ""; pickPoster(f); } });
  $("btn-poster-off").addEventListener("click", () => { clearPoster(); $("btn-poster").focus(); });
  $("poster-page").addEventListener("change", async (e) => {
    if (!poster.pdf) return;
    const ticket = ++poster.ticket;
    poster.page = Number(e.target.value) || 1; poster.busy = true; poster.made = null; syncPoster();
    try { await drawPosterPage(ticket); if (ticket === poster.ticket) say("poster-msg", ""); }
    catch (err) { if (ticket === poster.ticket) say("poster-msg", "이 쪽을 그림으로 바꾸지 못했습니다. 다른 쪽을 골라 주세요.", true); }
    finally { if (ticket === poster.ticket) { poster.busy = false; syncPoster(); } }
  });
  $("btn-photo").addEventListener("click", () => $("photo-file").click());
  $("photo-file").addEventListener("change", async (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) await uploadPhotos(files); });
  $("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send(); });

  // 일정
  addDated("form-perf", "perf-msg", () => `v2/classes/${state.code}/perfs`, (cur) => {
    // 교시를 고르면 내용 앞에 "3교시 "로 붙여 넣는다. 칠판과 위젯은 내용을 그대로 보이면 되고, 칠판의 등록 창도 같은 모양으로 넣는다
    const subject = $("perf-subject").value.trim(), lead = $("perf-period").value ? `${$("perf-period").value}교시 ` : "";
    const text = `${lead}${$("perf-text").value.trim()}`.trim();
    if (!subject) return "과목을 적어 주세요.";
    if (text.length > PERF_TEXT_MAX) return `교시를 넣으면 내용은 ${PERF_TEXT_MAX - lead.length}자까지 적을 수 있습니다.`;
    return futureDate("perf-date", cur && cur.date) || (text ? { subject, text, date: $("perf-date").value } : { subject, date: $("perf-date").value });
  }, loadClass, () => { $("perf-period").value = ""; });
  addDated("form-letter", "letter-msg", () => `v2/classes/${state.code}/letters`, (cur) => {
    const text = $("letter-text").value.trim();
    if (!text) return "낼 것을 적어 주세요.";
    return futureDate("letter-date", cur && cur.date) || { text, date: $("letter-date").value };
  }, loadClass);

  // 우리 반
  $("bday-month").replaceChildren(...Array.from({ length: 12 }, (_, i) => el("option", { value: pad(i + 1), text: `${i + 1}월` })));
  $("bday-day").replaceChildren(...Array.from({ length: 31 }, (_, i) => el("option", { value: pad(i + 1), text: `${i + 1}일` })));
  addDated("form-bday", "bday-msg", () => `v2/classes/${state.code}/birthdays`, () => {
    const name = $("bday-name").value.trim(), month = $("bday-month").value, day = $("bday-day").value;
    if (!name) return "이름을 적어 주세요.";
    if (+day > new Date(2024, +month, 0).getDate()) return `${+month}월에는 ${+day}일이 없습니다.`;
    return { name, md: `${month}-${day}` };
  }, loadClass);
  on("btn-bday-bulk", addBirthdays);
  $("bday-list").addEventListener("toggle", foldLabel);
  $("zones").addEventListener("input", () => { state.zonesDirty = true; });
  on("btn-zones", async () => {
    const text = $("zones").value.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
    if (text.length > 600) return say("zones-msg", "600자까지 넣을 수 있습니다.", true);
    const path = `v2/classes/${state.code}/zones`;
    const ok = await saveThen("zones-msg", () => (text ? api.put(path, text) : api.del(path)), async () => { state.zonesDirty = false; await loadClass(); });
    if (ok) say("zones-msg", text ? "저장했습니다." : "청소 구역을 비웠습니다.");
  });
  $("theme-base").addEventListener("change", setTheme);
  $("theme-auto").addEventListener("change", setTheme);
  on("form-rename", async () => {
    const name = $("rename-input").value.trim();
    if (!name || !state.code) return;
    $("rename-input").blur();
    await saveThen("rename-msg", () => api.patch("v2", { [`index/${state.code}`]: name, [`classes/${state.code}/name`]: name }),
      () => Promise.all([loadIndex(), loadClass()]), "이름을 바꿨습니다. 칠판에는 잠시 뒤 반영됩니다.");
  });

  // 학교 공통
  on("form-day", async () => {
    const date = $("day-date").value, mode = $("day-mode").value;
    const problem = futureDate("day-date");
    if (problem) return say("day-msg", problem, true);
    const noMock = mode === "mock" && !((state.school.bells || {}).mock || {}).items;
    $("btn-goto-mock").hidden = !noMock;
    if (noMock) return say("day-msg", "모의고사 시간표를 먼저 저장해 주세요.", true);
    await saveThen("day-msg", () => api.put("v2/school/day", { date, mode }), loadSchool, "정했습니다. 모든 반 칠판에 적용됩니다.");
  });
  $("btn-goto-mock").addEventListener("click", () => { $("btn-goto-mock").hidden = true; say("day-msg", ""); selectTab("school", "mock"); });
  on("btn-day-clear", () => saveThen("day-msg", () => api.del("v2/school/day"), loadSchool, "평소 일과로 되돌렸습니다."));
  // 방과후: "강좌 하나만"은 휴강인 강좌 이름을, "전체 휴강"은 그래도 하는 강좌(없으면 비움)를 받는다
  const afterAll = () => $("after-kind").value === "all";
  $("after-kind").addEventListener("change", () => {
    const all = afterAll(), name = $("after-name");
    name.placeholder = all ? "그래도 하는 강좌 (없으면 비워 둡니다)" : "휴강인 강좌 이름";
    name.setAttribute("aria-label", name.placeholder);
    name.maxLength = all ? 100 : 30;
    name.required = !all;
    say("after-msg", "");
  });
  // 끝나는 날까지 고르면 그 사이 날마다 하나씩 넣는다(자료 모양은 하루짜리와 같다). 이미 들어 있는 날은 건너뛴다
  on("form-after", async () => {
    const fail = (t) => say("after-msg", t, true);
    const cur = edits["form-after"]; // 고치는 중이면 그 줄(묶인 날 모두)
    const start = $("after-date").value, end = $("after-end").value || start, all = afterAll();
    const problem = futureDate("after-date", cur && cur.date);
    if (problem) return fail(problem);
    if (end < start) return fail("끝나는 날이 시작하는 날보다 앞입니다.");
    const days = [];
    for (let t = ymdToMs(start); t <= ymdToMs(end) && days.length <= AFTER_SPAN; t += DAY) days.push(msToYmd(t));
    if (days.length > AFTER_SPAN) return fail(`한 번에 ${AFTER_SPAN}일까지 넣을 수 있습니다.`);
    const typed = $("after-name").value, kind = all ? "afterAll" : "afterOff";
    let item;
    if (all) {
      const keep = typed.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean).join(", ");
      if (keep.length > 100) return fail("하는 강좌는 100자까지 적을 수 있습니다.");
      item = keep ? { keep } : {};
    } else {
      if (!typed.trim()) return fail("휴강인 강좌 이름을 적어 주세요.");
      item = { name: typed.trim() };
    }
    // 이미 들어 있는 날은 건너뛴다. 고치는 줄 자신의 날은 지우고 다시 넣으므로 세지 않는다
    const mine = new Set(cur && cur.kind === kind ? cur.ids : []);
    const have = new Set(Object.entries(state.school[kind] || {}).filter(([id, a]) => !mine.has(id) && (all || a.name === item.name)).map(([, a]) => a.date));
    const fresh = days.filter((d) => !have.has(d));
    if (!fresh.length) {
      return fail(days.length > 1 ? "그 기간은 이미 모두 들어 있습니다."
        : all ? "그날은 이미 전체 휴강으로 넣었습니다. 아래 표에서 그 줄의 고치기를 눌러 주세요." : "그날 그 강좌는 이미 들어 있습니다.");
    }
    const stamp = Date.now().toString(36); // 여러 날은 한 번에 적는다 (중간에 끊겨 일부만 들어가지 않게)
    const many = Object.fromEntries(fresh.map((date, i) => [`-R${stamp}${pad(i)}`, { date, ...item }]));
    const skipped = days.length - fresh.length;
    const ok = await saveThen("after-msg", () => {
      if (cur) { // 예전 날을 지우는 것과 새로 넣는 것을 한 번에: 하나만 되는 일이 없다
        const patch = Object.fromEntries(cur.ids.map((id) => [`${cur.kind}/${id}`, null]));
        for (const [id, v] of Object.entries(many)) patch[`${kind}/${id}`] = v;
        return api.patch("v2/school", patch);
      }
      return fresh.length === 1 ? api.post(`v2/school/${kind}`, { date: fresh[0], ...item }) : api.patch(`v2/school/${kind}`, many);
    }, loadSchool, cur ? `고쳤습니다.${skipped ? ` 이미 있던 ${skipped}일은 그대로 두었습니다.` : ""}`
      : fresh.length === 1 && !skipped ? "추가했습니다." : `${fresh.length}일을 추가했습니다.${skipped ? ` 이미 있던 ${skipped}일은 그대로 두었습니다.` : ""}`);
    if (!ok) return;
    if (cur && edits["form-after"] === cur) { editEnd("form-after"); renderAll(); }
    if ($("after-name").value === typed) $("after-name").value = "";
    $("after-end").value = "";
  });
  addDated("form-event", "event-msg", () => "v2/school/events", (cur) => {
    const name = $("event-name").value.trim();
    if (!name) return "이름을 적어 주세요.";
    return futureDate("event-date", cur && cur.date) || { name, date: $("event-date").value };
  }, loadSchool);
  $("btn-bell-add").addEventListener("click", () => {
    for (const k of ["normal", "short"]) {
      const s = state.bells[k].starts, last = s[s.length - 1];
      s.push(isTime(last) ? fromMin(toMin(last) + (Number(state.bells[k].classMin) || 50) + 10) : "");
    }
    state.bellsDirty = true;
    renderBells();
  });
  $("btn-bell-remove").addEventListener("click", () => {
    for (const k of ["normal", "short"]) if (state.bells[k].starts.length > 1) state.bells[k].starts.pop();
    state.bellsDirty = true;
    renderBells();
  });
  on("btn-bells", saveBells);
  $("btn-mock-add").addEventListener("click", () => {
    const items = state.mock.items, last = items[items.length - 1];
    const count = items.filter((it) => !it.rest).length;
    items.push({ no: `${count + 1}교시`, sub: "", start: last && isTime(last.end) ? last.end : "", end: "" });
    state.mockDirty = true;
    renderMock();
  });
  for (const id of ["mock-clean", "mock-close"]) $(id).addEventListener("change", () => { state.mockDirty = true; });
  on("btn-mock", saveMock);

  // 관리
  on("form-newclass", async () => {
    const name = $("newclass-input").value.trim();
    if (!name || !(await createClass(name, "classes-msg", false))) return;
    $("newclass-input").value = "";
    renderAll();
    say("classes-msg", `반을 만들었습니다(${name}). 위 표의 반 코드를 그 반 칠판에 넣어 주세요.`);
  });
  on("form-newpw", async () => {
    const pw = $("newpw1").value;
    if (pw.length < 8) return say("newpw-msg", "비밀번호는 8자 이상으로 정해 주세요.", true);
    if (pw !== $("newpw2").value) return say("newpw-msg", "두 번 넣은 비밀번호가 서로 다릅니다.", true);
    const hash = pwHash(pw);
    const ok = await run("newpw-msg", () => api.patch("v2/auth", { pw: hash, [`members/${session.uid}`]: hash }));
    if (!ok) return;
    store.set("pw", hash);
    $("newpw1").value = ""; $("newpw2").value = "";
    say("newpw-msg", "바꿨습니다. 다른 선생님들께 새 비밀번호를 알려 주세요.");
  });
  $("btn-leave").addEventListener("click", async () => {
    entered = false;
    store.set("pw", null);
    if (DEMO) return askPassword(true, "예시 화면에서는 아무 글자나 넣으면 들어갑니다.");
    await api.del(`v2/auth/members/${session.uid}`).catch(() => {});
    askPassword(true);
  });

  syncForm();

  // 예약 시각·만료 시각·칠판 상태는 시간이 지나면 바뀐다. 30초마다 다시 읽고, 다른 반·학교 공통은 2분마다 읽는다.
  setInterval(() => { slowTick = (slowTick + 1) % 4; refresh(slowTick === 0); }, 30_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(true); });
}

bindUi();
boot();
})();
