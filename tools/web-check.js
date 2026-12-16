// 입력 페이지(web/)를 파이어베이스 에뮬레이터에 붙여 처음부터 끝까지 눌러 보는 시험.
//
// 준비:
//   firebase emulators:start --only database,auth --project demo-classboard
//   python3 -m http.server 8765 --directory web --bind 127.0.0.1
// 실행:
//   NODE_PATH=$(npm root -g) node tools/web-check.js [스크린샷을 둘 폴더]
//
// /v2 를 통째로 비우고 시작하므로 에뮬레이터에만 쓴다.
process.env.TZ = "Asia/Seoul";
const { chromium } = require("playwright");
const crypto = require("crypto");
const fs = require("fs");

const BASE = process.env.WEB_URL || "http://127.0.0.1:8765";
const DB = "http://127.0.0.1:9000", NS = "ns=demo-classboard-default-rtdb";
const SHOTS = process.argv[2] || null;
// DUMP=파일 을 주면 페이지가 넣은 자료(/v2)를 두 시점에 떠서 그 파일에 남긴다.
// 칠판 앱이 같은 자료를 읽는지 볼 때 쓴다: ./gradlew :app:testDebugUnitTest --tests "*WebContractTest" -PwebDump=파일
const DUMP = process.env.DUMP || null;
const snaps = {};
const PW1 = "교무실비밀번호1", PW2 = "새로정한비밀번호2";
const LOOK = { locale: "ko-KR", timezoneId: "Asia/Seoul" };

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name}${detail === undefined ? "" : ` → ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const t = Date.now();
  for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(100); }
}
async function db(method, path, body) {
  const r = await fetch(`${DB}/${path}.json?${NS}`, {
    method, headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json();
}
/** 칠판이 하듯이 로그인 없이 쓴다. */
const board = (path, body) => fetch(`${DB}/${path}.json?${NS}`, { method: "PUT", body: JSON.stringify(body) }).then((r) => r.status);
const hash = (pw) => crypto.createHash("sha256").update(`classboard|${pw}`, "utf8").digest("hex");
const pad = (n) => String(n).padStart(2, "0");
const ymd = (n = 0) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const endOfDay = (n = 0) => { const d = new Date(Date.now() + n * 86_400_000); d.setHours(23, 59, 30, 0); return d.getTime(); };
const values = (o) => Object.values(o || {});
/** 시험용 PNG (한 가지 색) */
function png(w, h, rgb = [90, 140, 200]) {
  const zlib = require("zlib");
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const find = (o, pred) => Object.entries(o || {}).find(([, v]) => pred(v));

const problems = [];
function watch(page, name) {
  page.on("pageerror", (e) => problems.push(`${name}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 40[01]/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
}
const shown = (page, sel) => page.waitForSelector(sel, { state: "visible", timeout: 8000 }).then(() => true, () => false);
const text = (page, sel) => page.locator(sel).innerText();
const wake = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // 탭으로 돌아왔을 때처럼 다시 읽게 한다
const submit = (page, form) => page.click(`${form} button:not([type=button])`);
async function enter(page, pw) {
  await page.fill("#pw1", pw);
  await page.click("#btn-enter");
}
/** 화면 너비를 넘는 것이 있으면 무엇인지 돌려준다. */
const overflow = (page) => page.evaluate(() => {
  const w = document.documentElement.clientWidth, bad = [];
  if (document.documentElement.scrollWidth > w) bad.push(`page ${document.documentElement.scrollWidth} > ${w}`);
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("[hidden]") || e.classList.contains("sr") || e.tagName === "OPTION") continue;
    const r = e.getBoundingClientRect();
    if (r.width && (r.right > w + 0.5 || r.left < -0.5)) bad.push(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""} ${Math.round(r.left)}~${Math.round(r.right)}`);
  }
  return bad.slice(0, 6);
});

(async () => {
  const browser = await chromium.launch();
  await db("DELETE", "v2");

  // ------------------------------------------------------------ 처음 비밀번호 정하기
  console.log("비밀번호 정하기");
  const ctxA = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
  const A = await ctxA.newPage(); watch(A, "A");
  await A.goto(`${BASE}/?emu`);
  ok(await shown(A, "#view-password"), "처음 열면 비밀번호를 정하는 화면이 나온다");
  ok((await text(A, "#btn-enter")) === "비밀번호 정하기" && await A.isVisible("#pw2"), "정하기 화면에는 한 번 더 넣는 칸이 있다");
  ok(!(await A.isVisible("#demo-note")), "에뮬레이터에 붙으면 예시 안내가 없다");
  await A.fill("#pw1", "짧다"); await A.fill("#pw2", "짧다"); await A.click("#btn-enter");
  ok((await text(A, "#pw-msg")).includes("8자 이상"), "8자가 안 되는 비밀번호는 받지 않는다");
  await A.fill("#pw1", PW1); await A.fill("#pw2", "다른비밀번호123"); await A.click("#btn-enter");
  ok((await text(A, "#pw-msg")).includes("서로 다릅니다"), "두 번 넣은 것이 다르면 받지 않는다");
  ok((await db("GET", "v2/auth")) === null, "그때까지 아무것도 저장되지 않았다");
  await A.fill("#pw1", PW1); await A.fill("#pw2", PW1); await A.click("#btn-enter");
  ok(await shown(A, "#view-newclass"), "정하고 나면 첫 반을 만드는 화면이 나온다");
  let auth = await db("GET", "v2/auth");
  ok(auth.ready === true && auth.pw === hash(PW1), "비밀번호가 sha256 값으로 저장됐다", auth);
  ok(values(auth.members).length === 1 && values(auth.members)[0] === hash(PW1), "정한 사람이 들어온 선생님으로 올라갔다");
  ok(!JSON.stringify(auth).includes(PW1), "비밀번호 글자 그대로는 저장되지 않는다");
  const uidA = Object.keys(auth.members)[0];

  await A.fill("#first-class-name", "1학년 3반"); await submit(A, "#form-firstclass");
  ok(await shown(A, "#view-main"), "반을 만들면 입력 화면이 나온다");
  let v2 = await db("GET", "v2");
  const code = Object.keys(v2.index || {})[0];
  ok(/^[a-z2-9]{4}-[a-z2-9]{4}$/.test(code || ""), "반 코드는 abcd-efgh 꼴이다", code);
  ok(v2.index[code] === "1학년 3반" && v2.classes[code].name === "1학년 3반", "반 이름이 반 목록과 반 자료에 들어갔다");
  ok((await text(A, "#board-status")).includes("연결된 적 없습니다"), "칠판이 붙기 전에는 연결된 적 없다고 나온다");
  ok(v2.staff === undefined || !v2.staff.clock, "서버 시각을 받으려고 쓴 것은 남지 않는다", v2.staff);

  // ------------------------------------------------------------ 다른 기기에서 들어오기
  console.log("다른 기기에서 들어오기");
  const ctxB = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
  const B = await ctxB.newPage(); watch(B, "B");
  await B.goto(`${BASE}/?emu`);
  ok(await shown(B, "#view-password"), "다른 기기에서는 비밀번호를 묻는다");
  ok((await text(B, "#btn-enter")) === "들어가기" && !(await B.isVisible("#pw2")), "이미 정해져 있으면 한 번만 넣는다");
  await enter(B, "틀린비밀번호999");
  ok(await until(async () => (await text(B, "#pw-msg")).includes("맞지 않습니다")), "틀린 비밀번호는 그 자리에서 알려 준다");
  ok(await B.isVisible("#view-password") && values((await db("GET", "v2/auth/members"))).length === 1, "틀린 비밀번호로는 들어오지 못한다");
  await enter(B, PW1);
  ok(await shown(B, "#view-main"), "맞는 비밀번호로 들어온다");
  ok((await text(B, "#class-select")).includes("1학년 3반"), "들어오면 만들어 둔 반이 보인다");
  ok(values(await db("GET", "v2/auth/members")).length === 2, "들어온 선생님이 둘이 됐다");

  // ------------------------------------------------------------ 공지
  console.log("공지");
  const notices = async () => (await db("GET", `v2/classes/${code}/notices`)) || {};
  await A.click("#tabbtn-notice");
  ok(!(await A.isVisible("#to-row")) && !(await A.isVisible("#to-label")), "반이 하나뿐이면 받는 반 칸이 없다");
  await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("내용을 적어"), "빈 공지는 보내지 않는다");
  await A.fill("#text", "체육복 챙겨 오기"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")).startsWith("보냈습니다")), "공지를 보냈다고 알려 준다");
  let n1 = find(await notices(), (n) => n.text === "체육복 챙겨 오기");
  ok(n1 && n1[1].urgent === false && n1[1].showAt <= Date.now() && n1[1].expireAt === endOfDay(0) && typeof n1[1].createdAt === "number" && !("due" in n1[1]) && !("bannerSec" in n1[1]),
    "보통 공지: 지금부터 오늘 끝까지", n1 && n1[1]);
  ok((await A.inputValue("#text")) === "", "보낸 뒤 입력 칸이 비워진다");
  ok((await text(A, "#list-active")).includes("체육복 챙겨 오기") && (await text(A, "#list-active")).includes("꺼져 있음"), "목록에 나오고, 칠판이 꺼져 있다고 보인다");

  await A.fill("#text", "김철수 교무실로 와 주세요"); await A.check("#urgent");
  await A.selectOption("#banner-sec", "300"); await A.fill("#due", ymd(3));
  ok((await A.inputValue("#until")) === "due" && (await text(A, "#btn-send")) === "긴급으로 보내기", "마감일을 넣으면 내리는 때가 마감일 끝으로 바뀐다");
  await A.click("#btn-send");
  let n2 = await until(async () => find(await notices(), (n) => n.text === "김철수 교무실로 와 주세요"));
  ok(await until(async () => !(await A.isChecked("#urgent")) && (await A.inputValue("#due")) === "" && (await A.inputValue("#until")) === "today"), "보낸 뒤 긴급과 마감일 설정이 처음으로 돌아간다");
  ok(n2 && n2[1].urgent === true && n2[1].bannerSec === 300 && n2[1].due === ymd(3) && n2[1].expireAt === endOfDay(3), "긴급 공지: 띠 시간, 마감일, 마감일 끝까지", n2 && n2[1]);

  const at = new Date(`${ymd(1)}T08:00`).getTime();
  await A.fill("#text", "내일 1교시는 과학실"); await A.selectOption("#when", "later"); await A.fill("#when-at", `${ymd(1)}T08:00`);
  ok((await text(A, "#btn-send")) === "예약하기", "예약이면 단추가 ‘예약하기’로 바뀐다");
  await A.click("#btn-send");
  let n3 = await until(async () => find(await notices(), (n) => n.text === "내일 1교시는 과학실"));
  ok(n3 && n3[1].showAt === at && n3[1].expireAt === endOfDay(1), "예약 공지: 내일 8시부터 그날 끝까지", n3 && n3[1]);
  ok(await shown(A, "#sec-scheduled") && (await text(A, "#list-scheduled")).includes("내일 08:00부터"), "예약된 공지 표에 나온다");
  ok((await text(A, "#n-active")) === "(2건)", "칠판에 보이는 공지는 2건이다");

  ok((await board(`v2/presence/${code}`, { seen: { ".sv": "timestamp" }, ver: "2.2" })) === 200, "칠판이 켜짐 신호를 쓴다");
  ok((await board(`v2/acks/${code}/${n1[0]}`, { ".sv": "timestamp" })) === 200, "칠판이 전달 확인을 쓴다");
  await wake(A);
  ok(await until(async () => (await text(A, "#board-status")) === "칠판 켜짐"), "다시 읽으면 ‘칠판 켜짐’으로 바뀐다");
  ok((await text(A, `tr[data-id="${n1[0]}"]`)).includes("전달됨") && (await text(A, `tr[data-id="${n2[0]}"]`)).includes("전달 중"), "받은 공지는 ‘전달됨’, 아직인 공지는 ‘전달 중’");
  await B.click("#tabbtn-notice"); await wake(B);
  ok(await until(async () => (await text(B, "#list-active")).includes("김철수 교무실로")), "다른 선생님 화면에도 공지가 보인다");

  await A.click(`tr[data-id="${n1[0]}"] button`);
  ok(await until(async () => Math.abs(((await notices())[n1[0]] || {}).expireAt - Date.now()) < 5000), "내리기: 내리는 때가 지금으로 바뀐다");
  ok(await until(async () => (await A.locator("#list-past").innerText().catch(() => "")) !== "" || (await A.locator("#list-past tr").count()) === 1), "내린 공지는 지난 공지로 간다");
  await A.click("#sec-past summary");
  await A.click(`#list-past tr[data-id="${n1[0]}"] button:has-text("다시 쓰기")`);
  ok((await A.inputValue("#text")) === "체육복 챙겨 오기", "다시 쓰기: 내용이 입력 칸에 들어간다");
  await A.fill("#text", "");
  await A.click(`#list-past tr[data-id="${n1[0]}"] button:has-text("지우기")`);
  ok(await until(async () => !(await notices())[n1[0]] && !((await db("GET", `v2/acks/${code}`)) || {})[n1[0]]), "지우기: 공지와 전달 확인이 함께 지워진다");
  await A.click(`tr[data-id="${n3[0]}"] button:has-text("예약 취소")`);
  ok(await until(async () => !(await notices())[n3[0]]), "예약 취소: 지워진다");

  await A.selectOption("#preset-pick", { label: "○○ 교무실로 와 주세요" });
  ok((await A.inputValue("#text")) === "○○ 교무실로 와 주세요" && await A.evaluate(() => { const t = document.getElementById("text"); return t.selectionStart === 0 && t.selectionEnd === 2; }),
    "자주 쓰는 문구: 들어가고 이름 자리가 선택된다");
  await A.fill("#text", "");
  await A.click("#btn-preset-edit"); await A.fill("#preset-input", "급식실로 이동합니다"); await submit(A, "#preset-add");
  let presets = await until(async () => { const p = await db("GET", "v2/staff/presets"); return p && p.length === 6 ? p : null; });
  ok(presets && presets[5] === "급식실로 이동합니다", "문구 추가: 선생님끼리 쓰는 곳에 저장된다", presets);
  await A.click("#preset-list tr:first-child button");
  presets = await until(async () => { const p = await db("GET", "v2/staff/presets"); return p && p.length === 5 ? p : null; });
  ok(presets && !presets.includes("○○ 교무실로 와 주세요"), "문구 지우기", presets);
  await A.click("#btn-preset-edit");

  // ------------------------------------------------------------ 일정
  console.log("일정");
  const cls = () => db("GET", `v2/classes/${code}`);
  await A.click("#tabbtn-plan");
  await A.fill("#perf-subject", "국어"); await A.fill("#perf-text", "독서 보고서 제출"); await A.fill("#perf-date", ymd(2)); await submit(A, "#form-perf");
  let c = await until(async () => { const x = await cls(); return values(x.perfs).length === 1 ? x : null; });
  ok(c && JSON.stringify(values(c.perfs)[0]) === JSON.stringify({ date: ymd(2), subject: "국어", text: "독서 보고서 제출" }), "수행평가: 과목, 내용, 날짜", c && c.perfs);
  ok(await until(async () => (await A.inputValue("#perf-subject")) === "") && (await A.inputValue("#perf-date")) === ymd(2), "추가한 뒤 글 칸은 비우고 날짜는 남긴다");
  await A.fill("#perf-subject", "영어"); await A.fill("#perf-date", ymd(6)); await submit(A, "#form-perf");
  c = await until(async () => { const x = await cls(); return values(x.perfs).length === 2 ? x : null; });
  ok(c && values(c.perfs).some((p) => p.subject === "영어" && !("text" in p)), "내용 없는 수행평가도 들어간다", c && c.perfs);
  ok(await until(async () => { const t = await text(A, "#list-perf"); return t.includes("영어") && t.indexOf("국어") < t.indexOf("영어") && t.includes("D-2"); }), "가까운 날짜부터 D-day 와 함께 보인다", await text(A, "#list-perf"));
  await A.fill("#perf-subject", "수학"); await A.fill("#perf-date", ymd(-1)); await submit(A, "#form-perf"); await sleep(400);
  ok(values((await cls()).perfs).length === 2, "지난 날짜의 수행평가는 들어가지 않는다");
  await A.fill("#perf-subject", "");
  await A.click('#list-perf tr:has-text("영어") button');
  ok(await until(async () => values((await cls()).perfs).length === 1), "수행평가 지우기");
  await A.fill("#letter-text", "수학여행 참가 동의서"); await A.fill("#letter-date", ymd(4)); await submit(A, "#form-letter");
  c = await until(async () => { const x = await cls(); return values(x.letters).length === 1 ? x : null; });
  ok(c && JSON.stringify(values(c.letters)[0]) === JSON.stringify({ date: ymd(4), text: "수학여행 참가 동의서" }), "가정통신문: 낼 것, 내는 날", c && c.letters);

  // ------------------------------------------------------------ 우리 반
  console.log("우리 반");
  await A.click("#tabbtn-class");
  await A.fill("#bday-name", "김철수"); await A.selectOption("#bday-month", "03"); await A.selectOption("#bday-day", "14"); await submit(A, "#form-bday");
  c = await until(async () => { const x = await cls(); return values(x.birthdays).length === 1 ? x : null; });
  ok(c && JSON.stringify(values(c.birthdays)[0]) === JSON.stringify({ md: "03-14", name: "김철수" }), "생일: 이름과 월-일", c && c.birthdays);
  await until(async () => (await A.inputValue("#bday-name")) === "");
  await A.fill("#bday-name", "없는날"); await A.selectOption("#bday-month", "02"); await A.selectOption("#bday-day", "31"); await submit(A, "#form-bday");
  ok(await until(async () => (await text(A, "#bday-msg")).includes("2월에는 31일이 없습니다")) && values((await cls()).birthdays).length === 1, "없는 날짜의 생일은 받지 않는다");
  await A.fill("#bday-name", "");
  await A.click("#bday-bulk summary");
  await A.fill("#bday-lines", "이영희 2009.11.02\n박지호\t5월 21일\n3. 최민수 7/9\n김철수 3/14\n이름만 있는 줄");
  await A.click("#btn-bday-bulk");
  c = await until(async () => { const x = await cls(); return values(x.birthdays).length === 4 ? x : null; });
  const mds = c ? Object.fromEntries(values(c.birthdays).map((b) => [b.name, b.md])) : {};
  ok(mds["이영희"] === "11-02" && mds["박지호"] === "05-21" && mds["최민수"] === "07-09", "여러 줄 붙여넣기: 여러 날짜 꼴을 읽고, 이미 있는 사람은 다시 넣지 않는다", mds);
  ok((await A.inputValue("#bday-lines")) === "이름만 있는 줄" && (await text(A, "#bday-bulk-msg")).includes("3명"), "읽지 못한 줄은 남겨 두고 알려 준다", await text(A, "#bday-bulk-msg"));
  ok(!JSON.stringify(c.birthdays).includes("2009"), "태어난 해는 저장하지 않는다");
  // 넣은 생일 목록은 접혀 있고, 펼치기 단추로 연다
  ok(await until(async () => (await text(A, "#bday-toggle")) === "넣은 생일 보기 (4명)") && !(await A.isVisible("#tbl-bday")), "넣은 생일은 접혀 있고 몇 명인지만 보인다", await text(A, "#bday-toggle"));
  await A.click("#bday-toggle");
  ok(await until(async () => (await text(A, "#bday-toggle")) === "접기") && await A.isVisible("#tbl-bday") && (await A.locator("#list-bday tr").count()) === 4, "펼치면 목록이 나오고 단추는 접기가 된다");
  await A.click('#list-bday tr:has-text("최민수") button:has-text("지우기")');
  ok(await until(async () => values((await cls()).birthdays).length === 3) && await until(async () => (await A.locator("#list-bday tr").count()) === 3) && await A.isVisible("#tbl-bday"), "펼친 채로 지울 수 있고, 지운 뒤에도 펼쳐 둔다");
  await A.click("#bday-toggle");
  ok(await until(async () => (await text(A, "#bday-toggle")) === "넣은 생일 보기 (3명)") && !(await A.isVisible("#tbl-bday")), "다시 접는다", await text(A, "#bday-toggle"));

  await A.fill("#zones", "교실 쓸기: 1~5번\n\n  복도: 6~10번  \n"); await A.click("#btn-zones");
  ok(await until(async () => (await cls()).zones === "교실 쓸기: 1~5번\n복도: 6~10번"), "청소 구역: 빈 줄을 빼고 저장한다", (await cls()).zones);
  // 앨범 사진
  const photos = async () => ({ list: (await cls()).photoList || {}, data: (await db("GET", `v2/photos/${code}`)) || {} });
  await A.setInputFiles("#photo-file", [
    { name: "가로.png", mimeType: "image/png", buffer: png(1600, 1200) },
    { name: "세로.png", mimeType: "image/png", buffer: png(300, 500, [220, 180, 90]) },
    { name: "깨진.png", mimeType: "image/png", buffer: Buffer.from("사진이 아님") },
    { name: "메모.txt", mimeType: "text/plain", buffer: Buffer.from("글") },
  ]);
  ok(await until(async () => (await text(A, "#photo-msg")).includes("2장 올렸습니다"), 15000) && (await text(A, "#photo-msg")).includes("1장은 사진으로 읽지 못했습니다"),
    "사진 올리기: 사진만 올리고, 읽지 못한 것은 알려 준다", await text(A, "#photo-msg"));
  let ph = await photos();
  const sizes = values(ph.list).map((p) => `${p.w}x${p.h}`).sort();
  ok(JSON.stringify(sizes) === JSON.stringify(["1280x960", "300x500"]), "큰 사진은 긴 변 1280으로 줄이고, 작은 사진은 그대로 둔다", sizes);
  ok(Object.keys(ph.list).sort().join() === Object.keys(ph.data).sort().join() && values(ph.data).every((p) => /^data:image\/jpeg;base64,\/9j\//.test(p.data) && p.data.length <= 360000),
    "사진은 목록과 같은 이름으로 JPEG 로 저장된다", Object.keys(ph.data));
  ok(values(ph.list).every((p) => typeof p.at === "number" && Math.abs(p.at - Date.now()) < 120000), "올린 때를 서버 시각으로 적는다");
  ok(await until(async () => (await A.locator("#photo-list figure img[src^='data:image/jpeg']").count()) === 2) && (await text(A, "#n-photo")) === "(2/6장)", "올린 사진이 목록에 보인다");
  await A.setInputFiles("#photo-file", Array.from({ length: 5 }, (_, i) => ({ name: `더${i}.png`, mimeType: "image/png", buffer: png(400, 300, [40 * i, 100, 100]) })));
  ok(await until(async () => (await text(A, "#photo-msg")).includes("4장 올렸습니다"), 15000) && (await text(A, "#photo-msg")).includes("1장은 6장이 넘어"),
    "6장까지만 올리고 넘친 것은 알려 준다", await text(A, "#photo-msg"));
  ok(Object.keys((await photos()).list).length === 6 && (await A.isDisabled("#btn-photo")), "6장이면 올리기 버튼이 잠긴다");
  const firstId = Object.entries((await photos()).list).sort((a, b) => a[1].at - b[1].at || a[0].localeCompare(b[0]))[0][0];
  await A.click('#photo-list figure:first-child button');
  ph = await until(async () => { const x = await photos(); return Object.keys(x.list).length === 5 ? x : null; });
  ok(ph && !ph.list[firstId] && !ph.data[firstId] && Object.keys(ph.data).length === 5, "사진 지우기: 목록과 사진이 함께 지워진다");
  ok(await until(async () => !(await A.isDisabled("#btn-photo"))), "지우면 다시 올릴 수 있다");
  ok(await board(`v2/photos/${code}/zzzz-test`, { data: "data:image/jpeg;base64,/9j/" }) !== 200 && await board(`v2/classes/${code}/photoList/zzzz-test`, { w: 1, h: 1, at: 1 }) !== 200,
    "로그인하지 않은 칠판은 사진을 넣지 못한다");
  await db("PATCH", "v2", Object.fromEntries(Object.keys(ph.list).slice(1).flatMap((id) => [[`photos/${code}/${id}`, null], [`classes/${code}/photoList/${id}`, null]])));

  ok((await A.locator("#on-list input").count()) === 14 && (await A.locator("#on-list input:checked").count()) === 12 && !(await A.isChecked('input[data-on="play"]'))
    && !(await A.isChecked('input[data-on="playhide"]')), "칸 14개 가운데 놀이 칸과 수업 중 놀이 숨기기만 꺼져 있다");
  // 놀이 칸은 켜야 보인다: 켜면 true 로 적고, 끄면 지운다
  await A.check('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === true), "놀이 칸을 켜면 on/play 가 true");
  await until(async () => (await A.locator('input[data-on="play"]').count()) === 1 && (await A.isChecked('input[data-on="play"]')));
  await A.uncheck('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === null), "끄면 지운다");
  // 수업 시간에는 놀이 숨기기도 켜야 적힌다
  await A.check('input[data-on="playhide"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/playhide`)) === true), "수업 중 놀이 숨기기를 켜면 on/playhide 가 true");
  await until(async () => (await A.locator('input[data-on="playhide"]').count()) === 1 && (await A.isChecked('input[data-on="playhide"]')));
  await A.uncheck('input[data-on="playhide"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/playhide`)) === null), "수업 중 놀이 숨기기를 끄면 지운다");
  // 보일 놀이 고르기: 놀이 칸을 켜야 줄이 보인다. 뺀 것만 false 로 적고, 다시 넣으면 지운다
  ok(!(await A.isVisible("#game-box")), "놀이 칸이 꺼져 있으면 보일 놀이 줄이 없다");
  await A.check('input[data-on="play"]');
  ok(await until(async () => (await A.isVisible("#game-box")) && (await A.locator("#game-list input").count()) === 13 && (await A.locator("#game-list input:checked").count()) === 13),
    "놀이 칸을 켜면 놀이 13가지가 모두 체크된 채 보인다");
  ok((await A.locator("#on-list input").count()) === 14, "보일 놀이는 칸 목록과 따로 있다");
  await A.uncheck('input[data-on="gBlocks"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/gBlocks`)) === false), "블록 쌓기를 빼면 on/gBlocks 가 false");
  ok(await until(async () => (await A.locator('input[data-on="gBlocks"]').count()) === 1 && !(await A.isChecked('input[data-on="gBlocks"]')) && (await A.locator("#game-list input:checked").count()) === 12),
    "뺀 것만 체크가 빠져 있다");
  await A.check('input[data-on="gBlocks"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/gBlocks`)) === null), "다시 넣으면 지운다");
  await until(async () => (await A.locator('input[data-on="gBlocks"]').count()) === 1 && (await A.isChecked('input[data-on="gBlocks"]')));
  // 예전 보안 규칙(놀이 이름을 모름)이면 거절당한다: 체크를 되돌리고 규칙을 새로 붙여 넣으라고 알린다
  const noGame = (route) => route.request().method() === "PUT" ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue();
  await A.route(/\/on\/gCircle\.json/, noGame);
  await A.click('input[data-on="gCircle"]');
  ok(await until(async () => (await text(A, "#on-msg")).includes("보안 규칙이 예전 것")) && await until(async () => A.isChecked('input[data-on="gCircle"]')) && (await db("GET", `v2/classes/${code}/on/gCircle`)) === null,
    "예전 규칙이 놀이 고르기를 거절하면 체크가 되돌아가고 규칙을 새로 붙여 넣으라고 알린다", await text(A, "#on-msg"));
  await A.unroute(/\/on\/gCircle\.json/, noGame);
  await A.uncheck('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === null && !(await A.isVisible("#game-box"))), "놀이 칸을 끄면 보일 놀이 줄도 사라진다");
  await until(async () => (await A.locator('input[data-on="play"]').count()) === 1 && !(await A.isChecked('input[data-on="play"]')));
  // 예전 보안 규칙(놀이 칸을 모름)이면 거절당한다. 비밀번호를 다시 묻지 않고(넣어도 저장되지 않으므로) 규칙을 새로 붙여 넣으라고 알린다
  const noPlay = (route) => route.request().method() === "PUT" ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue();
  await A.route(/\/on\/play\.json/, noPlay);
  await A.click('input[data-on="play"]');
  ok(await until(async () => (await text(A, "#on-msg")).includes("보안 규칙이 예전 것")) && await shown(A, "#view-main") && !(await A.isVisible("#view-password")),
    "예전 규칙이 놀이 칸을 거절하면 비밀번호가 아니라 규칙을 새로 붙여 넣으라고 알린다", await text(A, "#on-msg"));
  ok(await until(async () => !(await A.isChecked('input[data-on="play"]'))) && (await db("GET", `v2/classes/${code}/on/play`)) === null, "그때 놀이 칸은 꺼진 채로 보인다");
  await A.unroute(/\/on\/play\.json/, noPlay);
  // 칠판 테마: 고른 것 하나만 true, 칠판이면 모두 지운다. 시기별 테마는 끈 것만 false
  ok((await A.inputValue("#theme-base")) === "chalk" && (await A.isChecked("#theme-auto")), "테마는 칠판, 시기별 테마는 켜져 있다");
  await A.selectOption("#theme-base", "jogakbo");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeWalnut === true && !("themeNight" in o) && !("themeInk" in o) && !("themeAuto" in o); }), "조각보를 고르면 themeWalnut 만 true (저장하는 이름은 예전 그대로)");
  await until(async () => (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeWalnut" in o); }), "밤하늘로 바꾸면 조각보(themeWalnut)는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.uncheck("#theme-auto");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeAuto === false && o.themeNight === true; }), "시기별 테마를 끄면 themeAuto 가 false, 고른 테마는 그대로");
  await A.check("#theme-auto");
  await A.selectOption("#theme-base", "xmas");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeXmas === true && !("themeNight" in o) && !("themeAuto" in o); }), "시기별 테마(크리스마스)를 고르면 themeXmas 만 true, 바탕 테마는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "xmas" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "snow");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSnow === true && !("themeXmas" in o); }), "눈 오는 날로 바꾸면 크리스마스(themeXmas)는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "snow" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "chalk");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return !Object.keys(o).some((k) => k.startsWith("theme")); }), "칠판·자동으로 돌리면 테마 값이 모두 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "chalk" && (await A.isChecked("#theme-auto")));
  // 예전 보안 규칙이 테마를 거절해도 비밀번호를 묻지 않고, 고른 테마는 저장된 것(칠판)으로 되돌린다
  const noTheme = (route) => route.request().method() === "PATCH" ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue();
  await A.route(/\/on\.json/, noTheme);
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => (await text(A, "#theme-msg")).includes("보안 규칙이 예전 것")) && (await A.inputValue("#theme-base")) === "chalk" && await shown(A, "#view-main"),
    "예전 규칙이 테마를 거절하면 규칙을 새로 붙여 넣으라고 알리고 칠판 테마로 되돌린다", await text(A, "#theme-msg"));
  await A.unroute(/\/on\.json/, noTheme);
  await A.uncheck('input[data-on="mealboth"]');
  ok(await until(async () => ((await cls()).on || {}).mealboth === false), "중식·석식 함께 보기 끄기: mealboth 를 false 로 적는다");
  await until(async () => (await A.locator('input[data-on="mealboth"]').count()) === 1 && !(await A.isChecked('input[data-on="mealboth"]')));
  await A.check('input[data-on="mealboth"]');
  await until(async () => (await cls()).on === undefined);
  ok(!(await A.locator('#on-list input[data-on="sched"]').count()) && (await A.locator('#on-list input[data-on="photo"]').count()) === 1, "학사일정 칸은 없고 앨범 사진 칸이 있다");
  await A.uncheck('input[data-on="meal"]');
  ok(await until(async () => ((await cls()).on || {}).meal === false), "칸 끄기: false 로 적는다");
  await until(async () => (await A.locator('input[data-on="meal"]').count()) === 1 && !(await A.isChecked('input[data-on="meal"]')));
  await A.check('input[data-on="meal"]');
  ok(await until(async () => (await cls()).on === undefined), "칸 다시 켜기: 적어 둔 것을 지운다", (await cls()).on);
  await A.fill("#rename-input", "1학년 3반 (본관)"); await submit(A, "#form-rename");
  ok(await until(async () => { const x = await db("GET", "v2"); return x.index[code] === "1학년 3반 (본관)" && x.classes[code].name === "1학년 3반 (본관)"; }), "반 이름 바꾸기: 반 목록과 반 자료가 함께 바뀐다");
  ok(await until(async () => (await text(A, "#class-select")).includes("1학년 3반 (본관)")), "위쪽 반 고르기에도 바뀐 이름이 나온다");
  await A.fill("#rename-input", "1학년 3반"); await submit(A, "#form-rename");
  await until(async () => (await db("GET", `v2/index/${code}`)) === "1학년 3반");
  ok((await text(A, "#show-code")) === code, "칠판에 넣을 반 코드가 보인다");

  // ------------------------------------------------------------ 학교 공통
  console.log("학교 공통");
  const school = async () => (await db("GET", "v2/school")) || {};
  await A.click("#tabbtn-school");
  ok((await text(A, "#day-now")).includes("평소 일과") && (await A.inputValue("#day-date")) === ymd(0), "오늘은 평소 일과이고, 날짜 칸은 오늘이다");
  await A.selectOption("#day-mode", "mock"); await submit(A, "#form-day");
  ok(await until(async () => (await text(A, "#day-msg")).includes("모의고사 시간표를 먼저")) && !(await school()).day, "모의고사 시간표가 없으면 모의고사 일과로 못 바꾼다");
  ok(await A.evaluate(() => document.getElementById("sec-mock").open) && await A.isVisible("#mock-note"), "그때 모의고사 시간표 칸이 펼쳐지고 예시라고 알려 준다");
  await A.fill('#list-mock tr:first-child input[aria-label="1째 줄 과목"]', ""); await A.click("#btn-mock");
  ok(await until(async () => (await text(A, "#mock-msg")).includes("1째 줄의 과목")) && !((await school()).bells || {}).mock, "과목이 빈 줄이 있으면 저장하지 않는다");
  await A.fill('#list-mock tr:first-child input[aria-label="1째 줄 과목"]', "국어"); await A.click("#btn-mock");
  let s = await until(async () => { const x = await school(); return x.bells && x.bells.mock ? x : null; });
  ok(s && s.bells.mock.items.length === 6 && s.bells.mock.items[0].sub === "국어" && s.bells.mock.items[2].rest === true && s.bells.mock.items[2].no === "" && !("rest" in s.bells.mock.items[0]) && s.bells.mock.clean === "16:40" && s.bells.mock.closingEnd === "17:00",
    "모의고사 시간표: 줄 6개, 점심은 쉬는 시간", s && s.bells.mock);
  ok(await until(async () => !(await A.isVisible("#mock-note"))), "저장하면 예시 안내가 사라진다");
  await submit(A, "#form-day");
  ok(await until(async () => JSON.stringify((await school()).day) === JSON.stringify({ date: ymd(0), mode: "mock" })), "오늘을 모의고사 일과로 정한다");
  ok(await until(async () => (await text(A, "#day-now")).includes("모의고사")), "정한 것이 화면에 나온다");
  await A.selectOption("#day-mode", "short"); await submit(A, "#form-day");
  ok(await until(async () => ((await school()).day || {}).mode === "short"), "단축수업으로 바꾼다");
  if (DUMP) snaps.short = await db("GET", "v2");
  await A.click("#btn-day-clear");
  ok(await until(async () => !(await school()).day), "평소로 되돌리기: 지운다");

  await A.fill("#after-name", "영어 회화"); await submit(A, "#form-after");
  s = await until(async () => { const x = await school(); return values(x.afterOff).length === 1 ? x : null; });
  ok(s && JSON.stringify(values(s.afterOff)[0]) === JSON.stringify({ date: ymd(0), name: "영어 회화" }), "방과후 휴강: 날짜는 오늘이 기본", s && s.afterOff);
  // 전체 휴강: 강좌 이름 칸이 "그래도 하는 강좌"로 바뀌고 비워 둬도 된다. 쉼표로 나눈 것을 고르게 이어 둔다
  await A.selectOption("#after-kind", "all");
  ok((await A.getAttribute("#after-name", "placeholder")).includes("그래도 하는 강좌") && !(await A.evaluate(() => document.getElementById("after-name").required)), "전체 휴강을 고르면 하는 강좌 칸으로 바뀐다");
  await A.fill("#after-date", ymd(2)); await A.fill("#after-name", " 수학 심화 ,코딩 기초,, "); await submit(A, "#form-after");
  s = await until(async () => { const x = await school(); return values(x.afterAll).length === 1 ? x : null; });
  ok(s && JSON.stringify(values(s.afterAll)[0]) === JSON.stringify({ date: ymd(2), keep: "수학 심화, 코딩 기초" }), "방과후 전체 휴강과 하는 강좌", s && s.afterAll);
  ok(await until(async () => (await text(A, "#list-after")).includes("전체 휴강 (하는 강좌: 수학 심화, 코딩 기초)")), "표에 전체 휴강이 나온다");
  await A.fill("#after-date", ymd(2)); await submit(A, "#form-after");
  ok(await until(async () => (await text(A, "#after-msg")).includes("이미 전체 휴강")) && values((await school()).afterAll).length === 1, "같은 날 전체 휴강은 두 번 넣지 않는다");
  await A.fill("#after-date", ymd(3)); await A.fill("#after-name", ""); await submit(A, "#form-after");
  s = await until(async () => { const x = await school(); return values(x.afterAll).length === 2 ? x : null; });
  ok(s && values(s.afterAll).some((a) => JSON.stringify(a) === JSON.stringify({ date: ymd(3) })), "하는 강좌 없이 전체 휴강", s && s.afterAll);
  const allRow = A.locator("#list-after tr", { hasText: "전체 휴강" }).last();
  await allRow.locator("button").click();
  ok(await until(async () => values((await school()).afterAll).length === 1), "전체 휴강 지우기");
  await A.selectOption("#after-kind", "one");
  ok((await A.getAttribute("#after-name", "placeholder")) === "휴강인 강좌 이름" && await A.evaluate(() => document.getElementById("after-name").required), "강좌 하나만으로 되돌리면 원래 칸");
  await A.fill("#event-name", "기말고사"); await A.fill("#event-date", ymd(9)); await submit(A, "#form-event");
  s = await until(async () => { const x = await school(); return values(x.events).length === 1 ? x : null; });
  ok(s && JSON.stringify(values(s.events)[0]) === JSON.stringify({ date: ymd(9), name: "기말고사" }) && await until(async () => (await text(A, "#list-event")).includes("D-9")), "시험 D-day", s && s.events);

  await A.click("#sec-bells summary");
  ok((await A.inputValue('[data-bell="normal-1교시 시작"]')) === "08:40" && (await A.inputValue('[data-bell="short-수업 시간"]')) === "40", "일과표: 저장한 것이 없으면 기본값이 채워져 있다");
  await A.fill('[data-bell="normal-수업 시간"]', "5"); await A.click("#btn-bells");
  ok(await until(async () => (await text(A, "#bells-msg")).includes("10분에서 120분")) && !((await school()).bells || {}).normal, "수업 시간 5분은 저장하지 않는다");
  await A.fill('[data-bell="normal-수업 시간"]', "50"); await A.fill('[data-bell="normal-1교시 시작"]', "08:50");
  await A.click("#btn-bell-add");
  ok((await A.inputValue('[data-bell="normal-8교시 시작"]')) === "16:20" && (await A.inputValue('[data-bell="normal-1교시 시작"]')) === "08:50", "교시 추가: 8교시가 생기고 고치던 값은 그대로다");
  await A.click("#btn-bells");
  s = await until(async () => { const x = await school(); return x.bells && x.bells.normal ? x : null; });
  ok(s && s.bells.normal.starts.length === 8 && s.bells.normal.starts[0] === "08:50" && s.bells.normal.classMin === 50 && s.bells.normal.clean === "16:10" && s.bells.short.starts.length === 8 && s.bells.short.classMin === 40 && s.bells.mock.items.length === 6,
    "일과표 저장: 평소와 단축수업이 들어가고 모의고사 시간표는 그대로다", s && s.bells);
  await A.click("#btn-bell-remove"); await A.fill('[data-bell="normal-1교시 시작"]', "08:40"); await A.click("#btn-bells");
  ok(await until(async () => { const b = (await school()).bells; return b.normal.starts.length === 7 && b.normal.starts[0] === "08:40"; }), "마지막 교시 빼기");

  if (DUMP) { snaps.full = await db("GET", "v2"); fs.writeFileSync(DUMP, JSON.stringify({ at: Date.now(), today: ymd(0), code, snaps })); }

  // ------------------------------------------------------------ 관리
  console.log("관리");
  await A.click("#tabbtn-admin");
  await A.fill("#newclass-input", "1학년 4반"); await submit(A, "#form-newclass");
  v2 = await until(async () => { const x = await db("GET", "v2"); return Object.keys(x.index).length === 2 ? x : null; });
  const code2 = v2 && Object.keys(v2.index).find((k) => k !== code);
  ok(code2 && v2.classes[code2].name === "1학년 4반", "반 추가");
  ok(await until(async () => (await A.locator("#class-select option").count()) === 2) && (await A.inputValue("#class-select")) === code, "반 고르기에 생기고, 보던 반은 그대로다");
  ok((await text(A, `tr[data-code="${code2}"]`)).includes(code2) && (await text(A, `tr[data-code="${code2}"]`)).includes("연결된 적 없음"), "표에 새 반의 코드와 칠판 상태가 나온다");
  await db("PUT", `v2/classes/${code2}/notices/x1`, { text: "x", showAt: 1, expireAt: Date.now() + 60_000 });
  await board(`v2/presence/${code2}`, { seen: { ".sv": "timestamp" }, ver: "2.2" });
  await board(`v2/acks/${code2}/x1`, { ".sv": "timestamp" });
  await A.selectOption("#class-select", code2);
  ok(await until(async () => (await text(A, "#board-status")) === "칠판 켜짐"), "반을 바꾸면 그 반의 칠판 상태가 나온다");
  await A.click("#tabbtn-notice");
  ok(await until(async () => (await text(A, "#list-active")).includes("전달됨")), "반을 바꾸면 그 반의 공지가 나온다");

  // 모든 반에 한 번에 보내기
  const both = async (t) => { const a = find((await db("GET", `v2/classes/${code}/notices`)) || {}, (n) => n.text === t), b = find((await db("GET", `v2/classes/${code2}/notices`)) || {}, (n) => n.text === t); return [a, b]; };
  ok(await A.isVisible("#to-row") && (await A.inputValue("#to")) === "one" && (await text(A, '#to option[value="one"]')) === "1학년 4반만" && (await text(A, '#to option[value="all"]')) === "모든 반 (2개)",
    "반이 둘이 되면 받는 반 칸이 생기고, 처음에는 보고 있는 반만이다");
  await A.selectOption("#to", "all");
  ok((await text(A, "#btn-send")) === "모든 반에 보내기" && await A.isVisible("#to-note"), "모든 반을 고르면 단추 이름이 바뀌고 설명이 나온다");
  await A.check("#urgent");
  ok((await text(A, "#btn-send")) === "모든 반에 긴급으로 보내기", "모든 반 + 긴급");
  await A.fill("#text", "오늘 6교시 뒤 전체 조회"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")) === "모든 반(2개)에 보냈습니다."), "모든 반에 보냈다고 알려 준다", await text(A, "#msg"));
  let [ga, gb] = await until(async () => { const r = await both("오늘 6교시 뒤 전체 조회"); return r[0] && r[1] ? r : null; }) || [];
  ok(ga && gb && ga[0] === gb[0] && ga[1].all === true && gb[1].all === true && ga[1].urgent === true && typeof ga[1].bannerSec === "number" && ga[1].bannerSec === gb[1].bannerSec && ga[1].expireAt === gb[1].expireAt && typeof gb[1].createdAt === "number",
    "모든 반에 같은 번호, 같은 내용으로 들어간다", [ga, gb]);
  ok((await A.inputValue("#to")) === "one" && !(await A.isChecked("#urgent")), "보낸 뒤 받는 반과 긴급은 처음으로 돌아간다");
  ok(await until(async () => (await text(A, "#list-active")).includes("긴급 모든 반 오늘 6교시 뒤 전체 조회")), "목록에 모든 반 공지로 표시된다");
  await A.click('tr.notice:has-text("전체 조회") button:has-text("내리기")');
  ok(await until(async () => { const [a, b] = await both("오늘 6교시 뒤 전체 조회"); return a && b && Math.abs(a[1].expireAt - Date.now()) < 5000 && Math.abs(b[1].expireAt - Date.now()) < 5000; }), "모든 반 공지를 내리면 모든 반에서 내려간다");
  ok(await until(async () => (await text(A, "#msg")) === "모든 반에서 내렸습니다."), "모든 반에서 내렸다고 알려 준다");
  await A.click('#list-past tr.notice:has-text("전체 조회") button:has-text("다시 쓰기")');
  ok((await A.inputValue("#to")) === "all" && (await A.inputValue("#text")) === "오늘 6교시 뒤 전체 조회", "다시 쓰기는 받는 반도 모든 반으로 둔다");
  await A.fill("#text", "");
  await A.click('#list-past tr.notice:has-text("전체 조회") button:has-text("지우기")');
  ok(await until(async () => { const [a, b] = await both("오늘 6교시 뒤 전체 조회"); return !a && !b; }), "모든 반 공지를 지우면 모든 반에서 지워진다");
  // 한 반에서 먼저 지운 뒤 다른 반에서 내려도, 지운 반에 조각이 생기지 않고 내리기가 된다
  await A.selectOption("#to", "all"); await A.fill("#text", "한 반에서 먼저 지운 공지"); await A.click("#btn-send");
  [ga, gb] = await until(async () => { const r = await both("한 반에서 먼저 지운 공지"); return r[0] && r[1] ? r : null; }) || [];
  await db("DELETE", `v2/classes/${code}/notices/${ga[0]}`);
  await A.click('tr.notice:has-text("한 반에서 먼저 지운 공지") button:has-text("내리기")');
  ok(await until(async () => { const [a, b] = await both("한 반에서 먼저 지운 공지"); return !a && b && Math.abs(b[1].expireAt - Date.now()) < 5000; }) && !(((await db("GET", `v2/classes/${code}/notices`)) || {})[ga[0]]),
    "이미 지운 반은 건드리지 않고 남은 반에서 내린다");
  await A.click('#list-past tr.notice:has-text("한 반에서 먼저 지운 공지") button:has-text("지우기")');
  await until(async () => !(await both("한 반에서 먼저 지운 공지"))[1]);

  // 학년 묶음으로 보내기: 반 이름 앞의 숫자로 학년을 읽는다
  await db("PATCH", "v2", { "index/grade-0002": "2학년 1반", "classes/grade-0002/name": "2학년 1반" });
  await wake(A); await until(async () => (await A.locator("#class-select option").count()) === 3);
  const opt = async (v) => [await text(A, `#to option[value="${v}"]`), await A.locator(`#to option[value="${v}"]`).isDisabled()];
  ok(await until(async () => (await opt("g12"))[0] === "1·2학년만 (3개 반)") && (await opt("g1"))[0] === "1학년만 (2개 반)" && (await opt("g2"))[0] === "2학년만 (1개 반)"
    && JSON.stringify(await opt("g3")) === '["3학년만 (0개 반)",true]' && (await opt("g23"))[0] === "2·3학년만 (1개 반)" && (await opt("g13"))[0] === "1·3학년만 (2개 반)" && (await opt("all"))[0] === "모든 반 (3개)",
    "받는 반에 학년 묶음이 생기고, 반이 없는 학년은 고를 수 없다", JSON.stringify(await Promise.all(["g1", "g2", "g3", "g12", "g23", "g13", "all"].map(opt))));
  const in3 = (t) => Promise.all([code, code2, "grade-0002"].map(async (c) => find((await db("GET", `v2/classes/${c}/notices`)) || {}, (n) => n.text === t)));
  await A.selectOption("#to", "g23");
  ok((await text(A, "#btn-send")) === "2·3학년에 보내기" && (await text(A, "#to-note")).includes("2·3학년 1개 반"), "학년 묶음을 고르면 단추와 설명이 바뀐다", await text(A, "#to-note"));
  await A.fill("#text", "2학년 강당으로"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")) === "2·3학년(1개 반)에 보냈습니다."), "학년 묶음에 보냈다고 알려 준다", await text(A, "#msg"));
  let g = await until(async () => { const r = await in3("2학년 강당으로"); return r[2] ? r : null; });
  ok(g && !g[0] && !g[1] && g[2][1].all === true && g[2][1].to === "2·3학년", "보고 있는 반이 묶음에 없으면 그 묶음의 반에만 간다", g);
  // 예전 보안 규칙(받는 반 이름을 모름)이면 이름 없이 다시 보낸다
  const oldRules = (route) => { const r = route.request(); return r.method() === "PATCH" && (r.postData() || "").includes('"to"') ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue(); };
  await A.route(/\/v2\.json/, oldRules);
  await A.selectOption("#to", "g13"); await A.fill("#text", "예전 규칙에서 보낸 공지"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")) === "1·3학년(2개 반)에 보냈습니다."), "예전 보안 규칙이어도 학년 묶음에 보내진다", await text(A, "#msg"));
  await A.unroute(/\/v2\.json/, oldRules);
  g = await until(async () => { const r = await in3("예전 규칙에서 보낸 공지"); return r[0] && r[1] ? r : null; });
  ok(g && !g[2] && g[0][1].all === true && !("to" in g[0][1]) && !(await A.isVisible("#top-error")), "그때는 받는 반 이름 없이 들어간다", g);
  await A.click('tr.notice:has-text("예전 규칙에서") button:has-text("내리기")');
  await A.click('#list-past tr.notice:has-text("예전 규칙에서") button:has-text("지우기")');
  await until(async () => (await in3("예전 규칙에서 보낸 공지")).every((x) => !x));
  await A.selectOption("#to", "g12"); await A.fill("#text", "1·2학년 자습 안내"); await A.click("#btn-send");
  g = await until(async () => { const r = await in3("1·2학년 자습 안내"); return r.every(Boolean) ? r : null; });
  ok(g && g[0][0] === g[2][0] && g.every((x) => x[1].to === "1·2학년" && x[1].all === true), "1·2학년 묶음: 세 반에 같은 번호로 들어간다", g);
  ok(await until(async () => (await text(A, "#list-active")).includes("1·2학년 1·2학년 자습 안내")), "목록에 받는 학년이 보인다");
  await A.click('tr.notice:has-text("자습 안내") button:has-text("내리기")');
  ok(await until(async () => (await text(A, "#msg")) === "1·2학년에서 내렸습니다.") && await until(async () => (await in3("1·2학년 자습 안내")).every((x) => x && Math.abs(x[1].expireAt - Date.now()) < 5000)), "학년 묶음 공지를 내리면 그 반들에서 함께 내린다");
  await A.click('#list-past tr.notice:has-text("자습 안내") button:has-text("다시 쓰기")');
  ok((await A.inputValue("#to")) === "g12", "다시 쓰기는 받는 학년도 그대로 둔다");
  await A.fill("#text", ""); await A.selectOption("#to", "one");
  await A.click('#list-past tr.notice:has-text("자습 안내") button:has-text("지우기")');
  ok(await until(async () => (await in3("1·2학년 자습 안내")).every((x) => !x)), "학년 묶음 공지를 지우면 그 반들에서 함께 지워진다");
  await db("PATCH", "v2", { "index/grade-0002": null, "classes/grade-0002": null });
  await wake(A); await until(async () => (await A.locator("#class-select option").count()) === 2);

  await A.selectOption("#class-select", code); await A.click("#tabbtn-admin");

  await db("PATCH", "v2", { "index/gone-0001": "1학년 5반", "classes/gone-0001/name": "1학년 5반" });
  await wake(A); await until(async () => (await A.locator("#class-select option").count()) === 3);
  await A.selectOption("#class-select", "gone-0001");
  await until(async () => (await text(A, "#rename-input").catch(() => "")) !== null && (await A.inputValue("#rename-input")) === "1학년 5반");
  await db("PATCH", "v2", { "index/gone-0001": null, "classes/gone-0001": null });
  await wake(A);
  ok(await until(async () => (await text(A, "#top-error")).includes("보던 반(1학년 5반)이 지워져")) && (await A.inputValue("#class-select")) !== "gone-0001" && (await A.locator("#class-select option").count()) === 2,
    "보던 반을 다른 선생님이 지우면 남은 반으로 옮기고 알려 준다", await text(A, "#top-error"));
  await A.click("#tabbtn-notice");
  ok((await text(A, "#top-error")) === "", "다른 탭을 누르면 그 안내는 사라진다");
  await A.click("#tabbtn-admin");

  await A.click(`tr[data-code="${code2}"] button`);
  ok((await text(A, `tr[data-code="${code2}"]`)).includes("정말 지우기") && Object.keys(await db("GET", "v2/index")).length === 2, "반 지우기는 한 번 더 묻는다");
  await A.click(`tr[data-code="${code2}"] button:has-text("취소")`);
  ok(!(await text(A, `tr[data-code="${code2}"]`)).includes("정말 지우기"), "취소하면 그대로 둔다");
  await db("PATCH", "v2", { [`photos/${code2}/gone-photo`]: { data: "data:image/jpeg;base64,/9j/" }, [`classes/${code2}/photoList/gone-photo`]: { w: 1, h: 1, at: 1 } });
  await A.click(`tr[data-code="${code2}"] button`); await A.click(`tr[data-code="${code2}"] button:has-text("정말 지우기")`);
  ok(await until(async () => { const x = await db("GET", "v2"); return !x.index[code2] && !x.classes[code2] && !(x.presence || {})[code2] && !(x.acks || {})[code2] && !(x.photos || {})[code2] && x.classes[code]; }), "반 지우기: 반 자료, 반 목록, 칠판 신호, 전달 확인, 사진이 모두 지워진다");

  await A.fill("#newpw1", PW2); await A.fill("#newpw2", "다르게넣음12345"); await submit(A, "#form-newpw");
  ok((await text(A, "#newpw-msg")).includes("서로 다릅니다") && (await db("GET", "v2/auth/pw")) === hash(PW1), "새 비밀번호 두 번이 다르면 바꾸지 않는다");
  await A.fill("#newpw1", PW2); await A.fill("#newpw2", PW2); await submit(A, "#form-newpw");
  ok(await until(async () => (await text(A, "#newpw-msg")).includes("바꿨습니다")), "비밀번호를 바꿨다고 알려 준다");
  auth = await db("GET", "v2/auth");
  ok(auth.pw === hash(PW2) && auth.members[uidA] === hash(PW2), "비밀번호가 바뀌고, 바꾼 사람은 그대로 들어와 있다");
  await A.click("#tabbtn-notice"); await A.fill("#text", "비밀번호 바꾼 뒤 공지"); await A.click("#btn-send");
  ok(await until(async () => find(await notices(), (n) => n.text === "비밀번호 바꾼 뒤 공지")), "바꾼 사람은 계속 쓸 수 있다");

  await wake(B);
  ok(await shown(B, "#view-password") && (await text(B, "#pw-msg")).includes("비밀번호가 바뀌었습니다"), "다른 기기는 비밀번호를 다시 묻는다");
  await enter(B, PW1);
  ok(await until(async () => (await text(B, "#pw-msg")).includes("맞지 않습니다")), "예전 비밀번호로는 못 들어온다");
  await enter(B, PW2);
  ok(await shown(B, "#view-main") && await until(async () => (await text(B, "#list-active")).includes("비밀번호 바꾼 뒤 공지")), "새 비밀번호로 다시 들어온다");
  await B.reload();
  ok(await shown(B, "#view-main") && !(await B.isVisible("#view-password")), "다시 열어도 비밀번호를 또 묻지 않는다");
  const kept = await B.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
  ok(Object.keys(kept).every((k) => /^classboard\.v2\.(code|pw|rt|tab)$/.test(k)) && kept["classboard.v2.pw"] === hash(PW2) && kept["classboard.v2.rt"] && !JSON.stringify(kept).includes(PW2),
    "기기에는 갱신 토큰과 비밀번호의 sha256 값만 남는다", Object.keys(kept));
  await B.click("#tabbtn-admin"); await B.click("#btn-leave");
  ok(await shown(B, "#view-password") && await until(async () => Object.keys(await db("GET", "v2/auth/members")).join() === uidA), "이 기기에서 나가기: 등록이 지워지고 비밀번호를 묻는다");
  await B.reload();
  ok(await shown(B, "#view-password"), "나간 뒤 다시 열면 비밀번호를 묻는다");

  // ------------------------------------------------------------ 열 때 지난 것 치우기
  console.log("지난 것 치우기");
  const old = Date.now() - 8 * 86_400_000;
  await db("PATCH", "v2", {
    [`classes/${code}/notices/old1`]: { text: "8일 전에 내린 공지", showAt: old - 1000, expireAt: old },
    [`classes/${code}/notices/keep1`]: { text: "어제 내린 공지", showAt: 1, expireAt: Date.now() - 86_400_000 },
    [`acks/${code}/old1`]: 1,
    [`classes/${code}/perfs/old2`]: { subject: "수학", date: ymd(-1) },
    [`classes/${code}/letters/old3`]: { text: "지난 통신문", date: ymd(-2) },
    [`classes/${code}/letters/keep2`]: { text: "오늘 내는 통신문", date: ymd(0) },
    "school/afterOff/old4": { date: ymd(-1), name: "어제 휴강" },
    "school/afterAll/old6": { date: ymd(-1) },
    "school/events/old5": { name: "지난 시험", date: ymd(-1) },
    "school/day": { date: ymd(-1), mode: "short" },
  });
  await A.reload();
  ok(await shown(A, "#view-main"), "쓰던 기기는 다시 열어도 비밀번호를 묻지 않는다");
  ok(Object.keys(await db("GET", "v2/auth/members")).join() === uidA, "다시 열 때 갱신 토큰으로 같은 사람으로 이어진다");
  v2 = await until(async () => { const x = await db("GET", "v2"); const k = x.classes[code]; return !k.notices.old1 && !(x.acks || {})[code]?.old1 && !k.perfs.old2 && !k.letters.old3 && !x.school.afterOff.old4 && !(x.school.afterAll || {}).old6 && !(x.school.events || {}).old5 && !x.school.day ? x : null; });
  ok(v2, "지난 수행평가·가정통신문·방과후 휴강·D-day·일과와 7일 넘은 공지가 지워진다");
  v2 = v2 || await db("GET", "v2");
  ok(v2.classes[code].notices.keep1 && v2.classes[code].letters.keep2 && values(v2.classes[code].perfs).length === 1 && values(v2.school.afterOff).length === 1 && values(v2.school.afterAll).length === 1 && values(v2.school.events).length === 1, "남아야 할 것은 남는다");

  // ------------------------------------------------------------ 기기 시계가 틀릴 때
  console.log("기기 시계가 이틀 빠를 때");
  {
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
    await ctx.addInitScript(() => {
      const Real = Date, skew = 2 * 86_400_000;
      window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + skew); } static now() { return Real.now() + skew; } };
    });
    const K = await ctx.newPage(); watch(K, "시계");
    await db("PUT", `v2/classes/${code}/perfs/today1`, { subject: "체육", date: ymd(0) });
    await K.goto(`${BASE}/?emu`); await shown(K, "#view-password"); await enter(K, PW2); await shown(K, "#view-main");
    await K.fill("#text", "시계가 틀린 PC에서 보낸 공지"); await K.click("#btn-send");
    const nk = await until(async () => find(await notices(), (n) => n.text === "시계가 틀린 PC에서 보낸 공지"));
    ok(nk && Math.abs(nk[1].showAt - Date.now()) < 20_000 && nk[1].expireAt === endOfDay(0), "공지의 띄우는 때와 내리는 때가 서버 시계로 맞춰진다", nk && nk[1]);
    ok(nk && await until(async () => (await text(K, `tr[data-id="${nk[0]}"]`).catch(() => "")).includes("오늘 끝")), "표에도 ‘오늘 끝’으로 나온다");
    await sleep(500);
    ok(((await cls()).perfs || {}).today1, "오늘 날짜의 일정을 지난 것으로 보고 지우지 않는다");
    await K.click("#tabbtn-plan");
    ok((await text(K, '#list-perf tr:has-text("체육")')).includes("D-DAY") && (await K.getAttribute("#perf-date", "min")) === ymd(0), "오늘 일정은 D-DAY 로 나오고, 날짜 칸은 진짜 오늘부터 고를 수 있다");
    await ctx.close();
    await db("DELETE", `v2/classes/${code}/perfs/today1`);
  }

  // ------------------------------------------------------------ 예시 화면
  console.log("예시 화면");
  for (const [name, url] of [["?demo", `${BASE}/?demo`], ["설정이 빈 채로", `${BASE}/`]]) {
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
    const outside = [];
    await ctx.route("**/*", (route) => {
      const u = route.request().url();
      // 실제 프로젝트 값이 들어 있어도, "설정이 빈 채로"는 값이 빈 config.js 를 준 것처럼 연다
      if (name === "설정이 빈 채로" && new URL(u).pathname.endsWith("/config.js")) return route.fulfill({ contentType: "text/javascript", body: 'window.CLASSBOARD_CONFIG = { apiKey: "", databaseURL: "" };' });
      if (u.startsWith(BASE)) return route.continue();
      outside.push(u); return route.abort();
    });
    const D = await ctx.newPage(); watch(D, `예시(${name})`);
    await D.goto(url);
    ok(await shown(D, "#view-main") && await D.isVisible("#demo-note") && !(await D.isVisible("#view-password")), `${name}: 비밀번호 없이 바로 열리고 예시라고 알려 준다`);
    ok((await text(D, "#n-active")) === "(3건)" && (await text(D, "#board-status")) === "칠판 켜짐" && (await text(D, "#list-active")).includes("전달됨"), `${name}: 예시 공지와 칠판 상태가 보인다`);
    await D.fill("#text", "예시로 보낸 공지"); await D.click("#btn-send");
    ok(await until(async () => (await text(D, "#list-active")).includes("예시로 보낸 공지")), `${name}: 공지 보내기`);
    await D.click('#list-active tr:has-text("예시로 보낸 공지") button');
    ok(await until(async () => !(await text(D, "#list-active")).includes("예시로 보낸 공지")), `${name}: 공지 내리기`);
    await D.click("#tabbtn-plan"); await D.fill("#perf-subject", "과학"); await D.fill("#perf-date", ymd(1)); await submit(D, "#form-perf");
    ok(await until(async () => (await text(D, "#list-perf")).includes("과학")), `${name}: 수행평가 추가`);
    await D.click("#tabbtn-class"); await D.uncheck('input[data-on="meal"]');
    ok(await until(async () => (await text(D, "#on-msg")).includes("저장했습니다")) && !(await D.isChecked('input[data-on="meal"]')), `${name}: 칸 끄기`);
    await D.click("#tabbtn-school"); await D.fill("#after-name", "바둑"); await submit(D, "#form-after");
    ok(await until(async () => (await text(D, "#list-after")).includes("바둑")), `${name}: 방과후 휴강 추가`);
    await D.click("#sec-mock summary"); await D.click("#btn-mock"); await D.selectOption("#day-mode", "mock"); await submit(D, "#form-day");
    ok(await until(async () => (await text(D, "#day-now")).includes("모의고사")), `${name}: 모의고사 일과로 바꾸기`);
    await D.click("#tabbtn-admin"); await D.fill("#newclass-input", "2학년 1반"); await submit(D, "#form-newclass");
    ok(await until(async () => (await D.locator("#list-classes tr").count()) === 3), `${name}: 반 추가`);
    await D.fill("#newpw1", "예시비밀번호123"); await D.fill("#newpw2", "예시비밀번호123"); await submit(D, "#form-newpw");
    ok(await until(async () => (await text(D, "#newpw-msg")).includes("바꿨습니다")), `${name}: 비밀번호 바꾸기`);
    await D.selectOption("#class-select", { label: "1학년 4반" }); await D.click("#tabbtn-notice");
    ok(await until(async () => (await text(D, "#board-status")).includes("연결된 적 없습니다")) && await D.isVisible("#empty-active"), `${name}: 반 바꾸기`);
    await D.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await sleep(300);
    ok(outside.length === 0, `${name}: 바깥으로 나간 요청이 없다`, outside);
    ok((await D.evaluate(() => Object.keys(localStorage).filter((k) => /\.(rt|pw)$/.test(k)).length)) === 0, `${name}: 기기에 토큰이나 비밀번호를 남기지 않는다`);
    await D.click("#tabbtn-admin"); await D.click("#btn-leave");
    ok(await shown(D, "#view-password"), `${name}: 이 기기에서 나가기`);
    await enter(D, "아무거나");
    ok(await shown(D, "#view-main"), `${name}: 아무 글자나 넣으면 다시 들어간다`);
    await D.reload();
    ok(await shown(D, "#view-main") && (await text(D, "#n-active")) === "(3건)" , `${name}: 다시 열면 처음 예시로 돌아온다`);
    await ctx.close();
  }

  // ------------------------------------------------------------ 휴대폰 너비
  console.log("휴대폰 너비 (390px)");
  const phone = { ...LOOK, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  {
    const ctx = await browser.newContext(phone);
    const P = await ctx.newPage(); watch(P, "휴대폰 예시");
    await P.goto(`${BASE}/?demo`); await shown(P, "#view-main");
    for (const t of ["notice", "plan", "class", "school", "admin"]) {
      await P.click(`#tabbtn-${t}`);
      await P.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
      if (t === "notice") { await P.check("#urgent"); await P.selectOption("#when", "later"); await P.selectOption("#until", "custom"); await P.click("#btn-preset-edit"); }
      if (t === "admin") await P.click("#list-classes tr:first-child button");
      const bad = await overflow(P);
      ok(bad.length === 0, `예시 자료, ‘${await text(P, `#tabbtn-${t}`)}’ 탭: 가로로 넘치지 않는다`, bad);
    }
    await ctx.close();
  }

  // ------------------------------------------------------------ 칠판 미리보기
  console.log("칠판 미리보기");
  const inBoard = (page) => page.frameLocator("#preview-board");
  {
    // 넓은 화면: 입력 칸 오른쪽에 늘 붙어 있고, 저장한 내용이 바로 비친다
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1500, height: 900 } });
    const W = await ctx.newPage(); watch(W, "미리보기(넓은 화면)");
    await W.goto(`${BASE}/?demo`); await shown(W, "#view-main");
    const B = inBoard(W);
    ok(await until(async () => (await B.locator("#rows li").count()) === 3), "넓은 화면: 미리보기에 지금 보이는 공지 세 건이 나온다", await B.locator("#rows li").allInnerTexts().catch(() => "틀이 뜨지 않음"));
    const box = await W.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const m = r("#tab-notice"), f = r(".preview-frame");
      return { beside: f.left >= m.right && f.top < 200, ratio: f.width / f.height, right: f.right, vw: innerWidth, open: getComputedStyle(document.querySelector("#btn-preview")).display, close: getComputedStyle(document.querySelector("#btn-preview-close")).display };
    });
    ok(box.beside && Math.abs(box.ratio - 16 / 9) < .03 && box.right <= box.vw && box.open === "none" && box.close === "none", "넓은 화면: 입력 칸 옆에 16:9 로 놓이고 여는 단추·닫기 단추는 없다", box);
    ok((await B.locator("#class-name").innerText()) === "1학년 3반" && (await B.locator("#rows li").first().innerText()).includes("김철수") && await B.locator("#frame").isVisible()
      && (await B.locator("#bday-names").innerText()) === "김민지" && !(await B.locator("#ac-box").isVisible()) && !(await B.locator("#btn-settings").isVisible()),
      "미리보기: 반 이름, 긴급 공지 먼저, 앨범 사진, 오늘 생일이 보이고 끈 칸(방과후 휴강)과 설정 단추는 없다");
    ok((await B.locator("#ddays").innerText()).includes("기말고사") && (await B.locator("#perf-rows li, #perf-box li").count()) >= 2 && (await B.locator("#tt li").count()) === 7, "미리보기: D-day, 수행평가, 예시 시간표");
    await W.fill("#text", "미리보기에 바로 뜨는 공지"); await W.click("#btn-send");
    ok(await until(async () => (await B.locator("#rows").innerText()).includes("미리보기에 바로 뜨는 공지")), "공지를 보내면 미리보기에 바로 나온다");
    await W.click("#tabbtn-class"); await W.uncheck('input[data-on="meal"]');
    ok(await until(async () => !(await B.locator("#meal-box").isVisible())), "칸을 끄면 미리보기에서도 사라진다");
    await W.check('input[data-on="meal"]');
    ok(await until(async () => B.locator("#meal-box").isVisible()), "다시 켜면 돌아온다");
    // 테마와 놀이 칸도 고르는 대로 미리보기에 비친다
    const themeOf = () => B.locator("html").evaluate((h) => h.dataset.theme || "chalk");
    ok((await themeOf()) === "chalk" && !(await B.locator("#play").isVisible()), "미리보기: 처음에는 칠판 테마이고 놀이 칸은 없다");
    await W.selectOption("#theme-base", "grid");
    ok(await until(async () => (await themeOf()) === "grid"), "테마를 모눈종이로 바꾸면 미리보기도 바뀐다 (themeInk)", await themeOf());
    await W.selectOption("#theme-base", "jogakbo");
    ok(await until(async () => (await themeOf()) === "jogakbo"), "조각보로 바꾸면 미리보기도 바뀐다 (themeWalnut)", await themeOf());
    await W.selectOption("#theme-base", "night");
    ok(await until(async () => (await themeOf()) === "night"), "테마를 밤하늘로 바꾸면 미리보기도 바뀐다", await themeOf());
    await W.selectOption("#theme-base", "blossom");
    ok(await until(async () => (await themeOf()) === "blossom"), "시기별 테마(벚꽃)를 고르면 미리보기도 바로 벚꽃이다", await themeOf());
    await W.selectOption("#theme-base", "night");
    ok(await until(async () => (await themeOf()) === "night"), "다시 밤하늘", await themeOf());
    await W.check('input[data-on="play"]');
    ok(await until(async () => B.locator("#play").isVisible()) && (await B.locator("#play-title").innerText()) === "앨범", "놀이 칸을 켜면 미리보기의 앨범 자리에 놓인다");
    await B.locator("#play-next").click();
    ok((await B.locator("#play-title").innerText()) === "낙서장" && await B.locator("#draw").isVisible(), "미리보기에서도 넘겨 볼 수 있다");
    await W.uncheck('input[data-on="play"]');
    ok(await until(async () => !(await B.locator("#play").isVisible())), "놀이 칸을 끄면 사라진다");
    await W.selectOption("#theme-base", "chalk");
    ok(await until(async () => (await themeOf()) === "chalk"), "칠판 테마로 되돌린다");
    await W.selectOption("#preview-sim", "clean");
    ok(await until(async () => B.locator("#view-clean").isVisible()) && (await B.locator("#view-clean").innerText()).includes("교실 쓸기"), "‘청소 시간’을 고르면 청소 구역 화면");
    await W.selectOption("#preview-sim", "class");
    ok(await until(async () => !(await B.locator("#view-normal").isVisible())), "‘수업 중’을 고르면 알림판이 가려진다");
    await W.selectOption("#preview-sim", "closing");
    ok(await until(async () => B.locator("#view-closing").isVisible()), "‘종례’를 고르면 종례 화면");
    await W.selectOption("#preview-sim", "break");
    await W.selectOption("#class-select", { label: "1학년 4반" });
    ok(await until(async () => (await B.locator("#class-name").innerText()) === "1학년 4반" && (await B.locator("#rows li").count()) <= 1 && !(await B.locator("#frame").isVisible())), "반을 바꾸면 그 반 칠판으로 바뀐다");
    ok((await overflow(W)).length === 0, "넓은 화면: 가로로 넘치지 않는다", await overflow(W));
    if (SHOTS) { await W.selectOption("#class-select", { label: "1학년 3반" }); await W.click("#tabbtn-notice"); await sleep(400); await W.screenshot({ path: `${SHOTS}/preview-wide.png` }); }
    await ctx.close();
  }
  {
    // 휴대폰: 단추를 눌러야 열리고, 그 전에는 알림판 화면을 받지 않는다
    const ctx = await browser.newContext(phone);
    const P = await ctx.newPage(); watch(P, "미리보기(휴대폰)");
    const asked = [];
    P.on("request", (r) => { if (new URL(r.url()).pathname.endsWith("/board.html")) asked.push(r.url()); });
    await P.goto(`${BASE}/?demo`); await shown(P, "#view-main");
    await sleep(400);
    ok(await P.isVisible("#btn-preview") && !(await P.isVisible("#preview")) && asked.length === 0, "휴대폰: ‘칠판 미리보기’ 단추만 보이고 알림판 화면은 아직 받지 않는다", asked);
    await P.click("#btn-preview");
    const B = inBoard(P);
    ok(await until(async () => (await B.locator("#rows li").count()) === 3) && await P.isVisible("#btn-preview-close"), "휴대폰: 단추를 누르면 화면 가득 열린다");
    const full = await P.evaluate(() => { const r = document.querySelector("#preview").getBoundingClientRect(), f = document.querySelector(".preview-frame").getBoundingClientRect(); return { covers: r.left <= 0 && r.top <= 0 && r.right >= innerWidth && r.bottom >= innerHeight, ratio: f.width / f.height, inside: f.left >= 0 && f.right <= innerWidth }; });
    ok(full.covers && full.inside && Math.abs(full.ratio - 16 / 9) < .03, "휴대폰: 창이 화면을 덮고 칠판은 16:9 로 너비에 맞는다", full);
    ok(await P.isVisible(".preview-turn"), "휴대폰(세로): 가로로 돌리면 크게 보인다고 알려 준다");
    if (SHOTS) await P.screenshot({ path: `${SHOTS}/preview-phone.png` });
    await P.click("#btn-preview-close");
    ok(!(await P.isVisible("#preview")) && await P.isVisible("#btn-preview"), "휴대폰: 닫기");
    await ctx.close();
  }
  {
    // 에뮬레이터 자료로: 실제로 저장된 공지와 반 이름이 미리보기에 나온다
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1500, height: 900 } });
    const E = await ctx.newPage(); watch(E, "미리보기(에뮬레이터)");
    await E.goto(`${BASE}/?emu`); await shown(E, "#view-password");
    await enter(E, PW2); await shown(E, "#view-main");
    const shownNow = await until(async () => { const t = await text(E, "#n-active"); return /^\(\d+건\)$/.test(t) ? +t.replace(/\D/g, "") : 0; });
    const B = inBoard(E);
    ok(shownNow > 0 && await until(async () => (await B.locator("#rows li").count()) === shownNow), "에뮬레이터: 칠판에 보이는 공지 수만큼 미리보기에 나온다", shownNow);
    ok((await B.locator("#class-name").innerText()) === await E.locator("#class-select option:checked").innerText(), "에뮬레이터: 미리보기의 반 이름이 고른 반과 같다");
    await ctx.close();
  }

  // ------------------------------------------------------------ 스크린샷 (에뮬레이터 자료로)
  const now = Date.now();
  await db("PUT", `v2/classes/${code}/notices`, {
    a: { text: "김철수 교무실로 와 주세요", urgent: true, bannerSec: 180, showAt: now - 300_000, expireAt: endOfDay(0), createdAt: now - 300_000 },
    b: { text: "체육복 챙겨 오기", urgent: false, showAt: now - 3_600_000, expireAt: endOfDay(0), createdAt: now - 3_600_000 },
    c: { text: "반티 사이즈 조사", urgent: false, due: ymd(3), showAt: now - 7_200_000, expireAt: endOfDay(3), createdAt: now - 7_200_000 },
    d: { text: "내일 1교시는 과학실에서 합니다", urgent: false, showAt: at, expireAt: endOfDay(1), createdAt: now - 600_000 },
    e: { text: "종례가 10분 늦어집니다", urgent: false, showAt: now - 90_000_000, expireAt: now - 86_400_000, createdAt: now - 90_000_000 },
  });
  await db("PUT", `v2/acks/${code}`, { a: now - 240_000, b: now - 3_500_000 });
  await board(`v2/presence/${code}`, { seen: { ".sv": "timestamp" }, ver: "2.2" });
  await db("PUT", "v2/school/day", { date: ymd(0), mode: "short" });

  for (const [label, opts, file] of [["넓은 화면", { ...LOOK, viewport: { width: 900, height: 1000 }, deviceScaleFactor: 2 }, "wide"], ["휴대폰", phone, "phone"]]) {
    const ctx = await browser.newContext(opts);
    const S = await ctx.newPage(); watch(S, label);
    await S.goto(`${BASE}/?emu`); await shown(S, "#view-password");
    if (SHOTS && file === "wide") await S.screenshot({ path: `${SHOTS}/password.png`, clip: { x: 0, y: 0, width: 900, height: 230 } });
    if (file === "phone") ok((await overflow(S)).length === 0, "휴대폰, 비밀번호 화면: 가로로 넘치지 않는다", await overflow(S));
    await enter(S, PW2); await shown(S, "#view-main");
    await until(async () => (await text(S, "#n-active")) === "(3건)");
    if (file === "phone") {
      for (const t of ["notice", "plan", "class", "school", "admin"]) {
        await S.click(`#tabbtn-${t}`);
        const bad = await overflow(S);
        ok(bad.length === 0, `휴대폰, 에뮬레이터 자료, ‘${await text(S, `#tabbtn-${t}`)}’ 탭: 가로로 넘치지 않는다`, bad);
      }
      await S.click("#tabbtn-notice");
    }
    if (SHOTS) {
      await S.screenshot({ path: `${SHOTS}/${file === "wide" ? "notice" : "phone-notice"}.png`, fullPage: true });
      if (file === "wide") { await S.click("#tabbtn-school"); await S.screenshot({ path: `${SHOTS}/school.png`, fullPage: true }); }
    }
    await ctx.close();
  }

  ok(problems.length === 0, "페이지에서 오류가 나지 않았다", problems);
  await db("DELETE", "v2");
  await browser.close();
  console.log(`통과 ${pass}, 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
