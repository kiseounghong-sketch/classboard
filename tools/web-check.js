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
// 내려받는 파일의 한글 이름을 브라우저가 그대로 쓰게 한다 (C 로캘에서는 이름이 "download"로 바뀐다)
process.env.LANG = process.env.LC_ALL = "C.UTF-8";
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
// 칠판 미리보기의 공지 줄 수: 금요일이 아니면 예시 자료의 내일 예약 공지가 "내일 공지" 칸에 하나 더 보인다
const ROWS = new Date().toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Seoul" }) === "Fri" ? 4 : 5;
/** 공지 쓰기의 "더 넣기"(긴급, 포스터, QR 링크, 마감일, 띄우는·내리는 때)를 모두 펼쳐 둔 기기로 만든다 (처음 한 번만) */
const OPEN_MORE = () => { try { if (!sessionStorage.getItem("moreSet")) { localStorage.setItem("classboard.v2.more", "urgent,poster,link,due,time"); sessionStorage.setItem("moreSet", "1"); } } catch (e) { /* 없으면 접힌 채로 */ } };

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
/** 시험용 PDF: 쪽마다 한 가지 색으로 칠한 300×424pt (A4 꼴) */
function pdf(colors) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${colors.map((_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${colors.length} >>`];
  for (const [i, c] of colors.entries()) {
    const body = `${c.map((v) => (v / 255).toFixed(3)).join(" ")} rg 0 0 300 424 re f`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 424] /Contents ${4 + 2 * i} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// 탭마다 그 안의 항목 (web/app.js 의 SUBS, index.html 의 항목 단추와 같아야 한다)
const TREE = {
  notice: [["send", "공지 쓰기"], ["sent", "공지 현황"], ["perf", "수행평가"], ["letter", "가정통신문"]],
  class: [["bday", "학생 생일"], ["zones", "청소 구역"], ["photo", "앨범 사진"], ["show", "칸 켜고 끄기"], ["games", "미니 게임"], ["theme", "테마"], ["info", "반 이름·코드"]],
  school: [["day", "단축수업·모의고사 날"], ["after", "방과후 휴강"], ["dday", "시험·방학 날짜"], ["bells", "수업 시각"], ["mock", "모의고사 시간표"]],
  admin: [["classes", "반 추가·삭제"], ["backup", "백업"], ["password", "비밀번호 바꾸기"], ["device", "로그아웃"]],
};
// 항목의 제목(내용 맨 위 h2)은 단추 이름과 같다
const PLACES = Object.entries(TREE).flatMap(([t, items]) => items.map(([it, label]) => [t, it, label]));
const TAB_NAMES = Object.keys(TREE);

const problems = [];
/** 고른 것(sel)이 든 탭과 항목이 닫혀 있으면 진짜 탭 단추와 항목 단추를 눌러 연다 (사람이 찾아 들어가는 것과 같다).
 *  탭 밖에 있는 것(반 고르기, 비밀번호 화면)이면 아무것도 하지 않는다. */
async function reveal(page, sel, click, wait) {
  const loc = page.locator(sel).first();
  if (wait) await loc.waitFor({ state: "attached", timeout: 8000 }).catch(() => {});
  if (!(await loc.count())) return;
  // 저장이 끝나 목록을 다시 그리는 사이에 잡은 것은 이미 떼어 낸 조각이다(그 조각에는 탭도 항목도 없다). 새로 그린 것으로 다시 본다
  let where = null;
  for (let i = 0; i < 20 && !where; i++) {
    where = await page.locator(sel).first().evaluate((e) => {
      if (!e.isConnected) return null;
      const panel = e.closest('[role="tabpanel"]'), item = e.closest(".item");
      return { tab: panel && panel.hidden ? panel.id.replace("tab-", "tabbtn-") : null, sub: item && item.hidden ? item.id.replace("item-", "sub-") : null };
    }).catch(() => null);
    if (!where) await sleep(50);
  }
  if (!where) return;
  if (where.tab) await click(`#${where.tab}`);
  if (where.sub) await click(`#${where.sub}`);
  // 보내는 사람 단추는 이 기기에서 이름을 고른 뒤로는 접혀 있다: 누르려면 사람처럼 "바꾸기"를 먼저 누른다 (보이는지 묻기만 할 때는 그대로 둔다)
  if (wait && /^#by-chips\b/.test(sel) && await page.locator("#by-chips").isHidden() && await page.locator("#btn-by-change").isVisible()) await click("#btn-by-change");
}
function watch(page, name) {
  page.on("pageerror", (e) => problems.push(`${name}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 40[01]/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
  // 누르고 채우는 일은 그 칸이 든 항목을 먼저 열고 한다. 보이는지 묻는 일도 그 항목을 열고 묻는다
  const raw = {};
  for (const m of ["click", "fill", "check", "uncheck", "selectOption", "setInputFiles"]) {
    raw[m] = page[m].bind(page);
    page[m] = async (sel, ...rest) => { await reveal(page, sel, raw.click, true); return raw[m](sel, ...rest); };
  }
  raw.isVisible = page.isVisible.bind(page);
  page.isVisible = async (sel, ...rest) => { await reveal(page, sel, raw.click, false); return raw.isVisible(sel, ...rest); };
  page.reveal = (sel) => reveal(page, sel, raw.click, false);
}
const shown = async (page, sel) => {
  // 처음 들어온 기기는 공지에 붙일 이름부터 고른다. 그 화면을 따로 보는 곳 밖에서는 "없음"을 고르고 넘어간다
  if (sel === "#view-main" && await page.waitForSelector("#view-who:not([hidden]), #view-main:not([hidden])", { timeout: 8000 }).then(() => true, () => false)
    && await page.locator("#view-who").isVisible()) await page.locator('#who-chips button[data-by=""]').click();
  await page.reveal(sel);
  return page.waitForSelector(sel, { state: "visible", timeout: 8000 }).then(() => true, () => false);
};
const text = async (page, sel) => { await page.reveal(sel); return page.locator(sel).innerText(); };
/** 항목을 찾아 들어가지 않고, 지금 보이는지만 본다 */
const sees = (page, sel) => page.locator(sel).first().isVisible();
/** 지금 열려 있는 곳: 탭, 그 탭에서 보이는 항목들, 고른 항목 단추, 주소 뒤 */
const place = (page) => page.evaluate(() => {
  const panel = [...document.querySelectorAll('[role="tabpanel"]')].filter((p) => !p.hidden);
  const vis = (e) => Boolean(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  return {
    tabs: panel.map((p) => p.id.slice(4)),
    picked: [...document.querySelectorAll('.tabs [aria-selected="true"]')].map((b) => b.dataset.tab),
    items: [...document.querySelectorAll(".item")].filter(vis).map((i) => i.id.slice(5)),
    current: [...document.querySelectorAll(".subnav [aria-current]")].filter(vis).map((b) => b.dataset.sub),
    hash: location.hash,
  };
});
/** 지금 열린 곳이 탭 tab 의 항목 item 하나뿐인지 */
async function isAt(page, tab, item) {
  const p = await place(page);
  return p.tabs.join() === tab && p.picked.join() === tab && p.items.join() === `${tab}-${item}` && p.current.join() === `${tab}/${item}` && p.hash === `#${tab}/${item}` ? true : p;
}
const wake = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // 탭으로 돌아왔을 때처럼 다시 읽게 한다
const submit = (page, form) => page.click(`${form} button:not([type=button])`);
async function enter(page, pw) {
  await page.fill("#pw1", pw);
  await page.click("#btn-enter");
}
/** 고른 항목 단추가 항목 줄 안에 다 보이고, 페이지가 옆으로 밀리지 않았는지 */
const chipSeen = (page, tab, item) => page.evaluate(([tab, item]) => {
  const nav = document.querySelector(`#tab-${tab} .subnav`).getBoundingClientRect(), b = document.getElementById(`sub-${tab}-${item}`).getBoundingClientRect();
  return b.width > 0 && b.left >= nav.left - 0.5 && b.right <= nav.right + 0.5 && scrollX === 0 ? true : { nav: [nav.left, nav.right], chip: [b.left, b.right], scrollX };
}, [tab, item]);
/** 40px 보다 낮은 탭 단추·항목 단추 */
const smallTargets = (page) => page.evaluate(() => [...document.querySelectorAll(".tabs button, .subnav button")].filter((b) => b.offsetHeight && b.getBoundingClientRect().height < 40).map((b) => b.id));
/** 화면 너비를 넘는 것이 있으면 무엇인지 돌려준다. 옆으로 미는 항목 줄(.subnav) 안에서 줄 밖으로 밀려나 있는 단추는 넘친 것이 아니다. */
const overflow = (page) => page.evaluate(() => {
  const w = document.documentElement.clientWidth, bad = [];
  if (document.documentElement.scrollWidth > w) bad.push(`page ${document.documentElement.scrollWidth} > ${w}`);
  const inScroller = (e) => {
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) continue;
      const r = a.getBoundingClientRect();
      if (r.left >= -0.5 && r.right <= w + 0.5) return true;
    }
    return false;
  };
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("[hidden]") || e.classList.contains("sr") || e.tagName === "OPTION") continue;
    const r = e.getBoundingClientRect();
    if (r.width && (r.right > w + 0.5 || r.left < -0.5) && !inScroller(e)) bad.push(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""} ${Math.round(r.left)}~${Math.round(r.right)}`);
  }
  return bad.slice(0, 6);
});

(async () => {
  const browser = await chromium.launch();
  // 미리보기(칠판 화면)가 같은 주소의 급식·학사일정 파일(neis.json)을 달라고 한다. 점검용 서버에는 그 파일이 없으므로 빈 파일로 답한다
  let feedBody = "{}";
  {
    const make = browser.newContext.bind(browser);
    browser.newContext = async (o) => {
      const c = await make(o);
      await c.route(/\/neis\.json(\?|$)/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: feedBody }));
      return c;
    };
  }
  await db("DELETE", "v2");

  // ------------------------------------------------------------ 처음 비밀번호 정하기
  console.log("비밀번호 정하기");
  const ctxA = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
  await ctxA.addInitScript(OPEN_MORE); // 공지 쓰기의 "더 넣기"를 모두 펼쳐 둔 기기 (접힌 처음 모습은 따로 본다)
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
  ok((await isAt(A, "class", "info")) === true && await sees(A, "#show-code") && (await A.locator("#show-code").innerText()) === code, "첫 반을 만들면 ‘우리 반 > 반 이름·코드’가 열려 칠판에 넣을 반 코드가 바로 보인다", await isAt(A, "class", "info"));
  ok(/^[a-z2-9]{4}-[a-z2-9]{4}$/.test(code || ""), "반 코드는 abcd-efgh 꼴이다", code);
  ok(v2.index[code] === "1학년 3반" && v2.classes[code].name === "1학년 3반", "반 이름이 반 목록과 반 자료에 들어갔다");
  ok((await text(A, "#board-status")).includes("연결된 적 없습니다"), "칠판이 붙기 전에는 연결된 적 없다고 나온다");
  ok(v2.staff === undefined || !v2.staff.clock, "서버 시각을 받으려고 쓴 것은 남지 않는다", v2.staff);

  // ------------------------------------------------------------ 다른 기기에서 들어오기
  console.log("다른 기기에서 들어오기");
  const ctxB = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
  await ctxB.addInitScript(OPEN_MORE);
  const B = await ctxB.newPage(); watch(B, "B");
  await B.goto(`${BASE}/?emu`);
  ok(await shown(B, "#view-password"), "다른 기기에서는 비밀번호를 묻는다");
  ok((await text(B, "#btn-enter")) === "들어가기" && !(await B.isVisible("#pw2")), "이미 정해져 있으면 한 번만 넣는다");
  await enter(B, "틀린비밀번호999");
  ok(await until(async () => (await text(B, "#pw-msg")).includes("맞지 않습니다")), "틀린 비밀번호는 그 자리에서 알려 준다");
  ok(await B.isVisible("#view-password") && values((await db("GET", "v2/auth/members"))).length === 1, "틀린 비밀번호로는 들어오지 못한다");
  await enter(B, PW1);
  // 처음 들어온 기기: 공지에 붙일 이름을 한 번 고른다 (담임쌤이 맨 앞, 없음이 맨 끝). 고른 것은 이 기기에 기억한다
  ok(await B.waitForSelector("#view-who:not([hidden])", { timeout: 8000 }).then(() => true, () => false) && !(await B.locator("#view-main").isVisible()), "처음 들어온 기기는 공지에 붙일 이름부터 묻는다");
  ok((await B.$$eval("#who-chips button", (bs) => bs.map((b) => b.textContent).join())) === "담임쌤,국어쌤,영어쌤,수학쌤,사회쌤,과학쌤,역사쌤,체육쌤,음악쌤,미술쌤,진로쌤,보건쌤,영양쌤,학생회,없음",
    "고를 이름: 담임쌤부터 학생회, 없음까지", await B.$$eval("#who-chips button", (bs) => bs.map((b) => b.textContent).join()));
  await B.locator('#who-chips button:has-text("담임쌤")').click();
  ok(await shown(B, "#view-main"), "맞는 비밀번호로 들어온다");
  ok(await B.evaluate(() => localStorage.getItem("classboard.v2.by")) === "담임쌤" && (await text(B, "#by-name")) === "담임쌤" && await B.locator("#by-now").isVisible() && await B.locator("#by-chips").isHidden(),
    "공지 쓰기에는 고른 이름 한 줄과 ‘바꾸기’만 보인다", await text(B, "#by-row"));
  await B.locator("#btn-by-change").click();
  ok(await B.locator("#by-chips").isVisible() && (await B.$eval('#by-chips [aria-checked="true"]', (b) => b.textContent)) === "담임쌤", "‘바꾸기’를 누르면 단추들이 펼쳐지고, 고른 이름에 표시가 있다");
  await B.reload();
  ok(await B.waitForSelector("#view-main:not([hidden])", { timeout: 8000 }).then(() => true, () => false) && !(await B.locator("#view-who").isVisible()) && await B.locator("#by-chips").isHidden(),
    "다시 열면 이름을 또 묻지 않고, 단추들은 다시 접혀 있다");
  ok((await isAt(B, "notice", "send")) === true, "처음 들어오면 ‘공지 > 공지 쓰기’가 열려 있다", await isAt(B, "notice", "send"));
  ok((await text(B, "#class-select")).includes("1학년 3반"), "들어오면 만들어 둔 반이 보인다");
  ok(values(await db("GET", "v2/auth/members")).length === 2, "들어온 선생님이 둘이 됐다");

  // ------------------------------------------------------------ 공지
  console.log("공지");
  const notices = async () => (await db("GET", `v2/classes/${code}/notices`)) || {};
  await A.click("#tabbtn-notice");
  ok(!(await A.isVisible("#to-row")) && !(await A.isVisible("#to-label")), "반이 하나뿐이면 받는 반 칸이 없다");
  await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("내용을 적어"), "빈 공지는 보내지 않는다");
  const chips = () => A.$$eval("#by-chips button", (bs) => bs.map((b) => `${b.textContent}${b.getAttribute("aria-checked") === "true" ? "*" : ""}`).join(","));
  ok(await A.isVisible("#by-chips") && (await text(A, "#by-label")) === "보내는 사람"
    && (await chips()) === "담임쌤,국어쌤,영어쌤,수학쌤,사회쌤,과학쌤,역사쌤,체육쌤,음악쌤,미술쌤,진로쌤,보건쌤,영양쌤,학생회,없음*",
    "공지 쓰기에 ‘보내는 사람’ 단추가 있다 (처음에는 ‘없음’)", await chips());
  await A.fill("#text", "체육복 챙겨 오기"); await A.click('#by-chips button:has-text("사회쌤")'); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")).startsWith("보냈습니다")), "공지를 보냈다고 알려 준다");
  let n1 = find(await notices(), (n) => n.text === "체육복 챙겨 오기");
  ok(n1 && n1[1].by === "사회쌤" && (await chips()).includes("사회쌤*") && await A.evaluate(() => localStorage.getItem("classboard.v2.by") === "사회쌤"),
    "보내는 사람이 공지에 들어가고, 이 기기에 기억해 둔다", n1 && n1[1]);
  ok(((await A.locator(`tr[data-id="${n1[0]}"] td.text`).textContent()) || "").replace(/\s+/g, " ") === "체육복 챙겨 오기 사회쌤", "보낸 공지 목록에 누가 보냈는지 보인다", await A.locator(`tr[data-id="${n1[0]}"] td.text`).textContent());
  ok(n1 && n1[1].urgent === false && n1[1].showAt <= Date.now() && n1[1].expireAt === endOfDay(0) && typeof n1[1].createdAt === "number" && !("due" in n1[1]) && !("bannerSec" in n1[1]),
    "보통 공지: 지금부터 오늘 끝까지", n1 && n1[1]);
  ok((await A.inputValue("#text")) === "", "보낸 뒤 입력 칸이 비워진다");
  ok((await isAt(A, "notice", "send")) === true && (await A.locator("#c-active").innerText()) === "1", "보낸 뒤에도 공지 쓰기에 머물고, ‘보낸 공지’ 단추 옆에 1이 붙는다", await isAt(A, "notice", "send"));
  ok((await text(A, "#list-active")).includes("체육복 챙겨 오기") && (await text(A, "#list-active")).includes("꺼져 있음"), "목록에 나오고, 칠판이 꺼져 있다고 보인다");

  await A.fill("#text", "김철수 교무실로 와 주세요"); await A.check("#urgent");
  await A.selectOption("#banner-sec", "300"); await A.fill("#due", ymd(3));
  ok((await A.inputValue("#until")) === "due" && (await text(A, "#btn-send")) === "긴급으로 보내기", "마감일을 넣으면 내리는 때가 마감일 끝으로 바뀐다");
  await A.click("#btn-send");
  let n2 = await until(async () => find(await notices(), (n) => n.text === "김철수 교무실로 와 주세요"));
  ok(n2 && n2[1].by === "사회쌤", "다음 공지에도 기억해 둔 보내는 사람이 들어간다", n2 && n2[1].by);
  await A.click('#by-chips button:has-text("없음")');
  ok(await until(async () => !(await A.isChecked("#urgent")) && (await A.inputValue("#due")) === "" && (await A.inputValue("#until")) === "today"), "보낸 뒤 긴급과 마감일 설정이 처음으로 돌아간다");
  ok(n2 && n2[1].urgent === true && n2[1].bannerSec === 300 && n2[1].due === ymd(3) && n2[1].expireAt === endOfDay(3), "긴급 공지: 띠 시간, 마감일, 마감일 끝까지", n2 && n2[1]);

  const at = new Date(`${ymd(1)}T08:00`).getTime();
  await A.fill("#text", "내일 1교시는 과학실"); await A.selectOption("#when", "later"); await A.fill("#when-at", `${ymd(1)}T08:00`);
  ok((await text(A, "#btn-send")) === "예약하기", "예약이면 단추가 ‘예약하기’로 바뀐다");
  await A.click("#btn-send");
  let n3 = await until(async () => find(await notices(), (n) => n.text === "내일 1교시는 과학실"));
  ok(n3 && !("by" in n3[1]) && await A.evaluate(() => localStorage.getItem("classboard.v2.by") === ""), "보내는 사람을 ‘없음’으로 고르면 공지에 넣지 않고, 이 기기에는 ‘없음’으로 기억한다", n3 && n3[1]);
  ok(n3 && n3[1].showAt === at && n3[1].expireAt === endOfDay(1), "예약 공지: 내일 8시부터 그날 끝까지", n3 && n3[1]);
  ok(await shown(A, "#sec-scheduled") && (await text(A, "#list-scheduled")).includes("내일 08:00부터"), "예약된 공지 표에 나온다");
  ok((await text(A, "#n-active")) === "(2건)", "칠판에 보이는 공지는 2건이다");

  ok((await board(`v2/presence/${code}`, { seen: { ".sv": "timestamp" }, ver: "2.2" })) === 200, "칠판이 켜짐 신호를 쓴다");
  ok((await board(`v2/acks/${code}/${n1[0]}`, { ".sv": "timestamp" })) === 200, "칠판이 전달 확인을 쓴다");
  await wake(A);
  ok(await until(async () => (await text(A, "#board-status")) === "칠판 켜짐 · 앱 2.2"), "다시 읽으면 ‘칠판 켜짐’과 칠판에 깔린 앱 버전이 나온다", await text(A, "#board-status"));
  ok((await text(A, `tr[data-id="${n1[0]}"]`)).includes("전달됨") && (await text(A, `tr[data-id="${n2[0]}"]`)).includes("전달 중"), "받은 공지는 ‘전달됨’, 아직인 공지는 ‘전달 중’");
  await B.click("#tabbtn-notice"); await wake(B);
  ok(await until(async () => (await text(B, "#list-active")).includes("김철수 교무실로")), "다른 선생님 화면에도 공지가 보인다");
  // 긴급 공지 확인: 칠판에서 사람이 "확인"을 누르면 칠판이 v2/seen 에 누른 시각을 남긴다
  ok((await board(`v2/seen/${code}/${n1[0]}`, { ".sv": "timestamp" })) === 401, "긴급이 아닌 공지에는 확인을 남길 수 없다");
  ok((await board(`v2/acks/${code}/${n2[0]}`, { ".sv": "timestamp" })) === 200 && (await board(`v2/seen/${code}/${n2[0]}`, { ".sv": "timestamp" })) === 200, "칠판이 긴급 공지의 확인을 쓴다");
  const seenAt = await db("GET", `v2/seen/${code}/${n2[0]}`), hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  await wake(A);
  ok(await until(async () => (await text(A, `tr[data-id="${n2[0]}"]`)).includes(`확인 ${hm(seenAt)}`)) && !(await text(A, `tr[data-id="${n2[0]}"]`)).includes("전달됨")
    && (await text(A, `tr[data-id="${n1[0]}"]`)).includes("전달됨"), "확인한 긴급 공지는 ‘전달됨’ 대신 ‘확인 시각’으로 보인다", await text(A, `tr[data-id="${n2[0]}"]`));
  ok((await board(`v2/seen/${code}/${n2[0]}`, { ".sv": "timestamp" })) === 401 && (await db("GET", `v2/seen/${code}/${n2[0]}`)) === seenAt, "확인은 한 번만 남는다 (처음 누른 시각)");

  // 고치기: 보낸 공지를 입력 칸으로 불러와 같은 공지를 고친다. 번호·띄운 때·보낸 사람·전달 확인은 그대로다(그래서 알림음이 다시 울리지 않는다)
  console.log("공지 고치기");
  {
    const row = (id) => `tr[data-id="${id}"]`, get = async (id) => (await notices())[id];
    const peek = (sel) => A.locator(sel).first().textContent(), editing = () => A.evaluate(() => !document.getElementById("edit-bar").hidden);
    const b1 = await get(n1[0]);
    await A.click(`#list-active ${row(n1[0])} button:has-text("고치기")`);
    ok((await isAt(A, "notice", "send")) === true && (await peek("#h-compose")) === "공지 고치기" && (await peek("#btn-send")) === "고친 내용 저장" && await sees(A, "#edit-bar") && await sees(A, "#btn-edit-cancel") && await sees(A, "#edit-urgent-note")
      && (await A.$eval('#by-chips [aria-checked="true"]', (b) => b.textContent)) === "사회쌤" && (await A.inputValue("#text")) === "체육복 챙겨 오기" && (await A.inputValue("#when")) === "now" && (await A.inputValue("#until")) === "custom" && await A.evaluate(() => document.activeElement.id === "text"),
      "고치기를 누르면 ‘공지 고치기’가 열리고 보낸 내용과 보내는 사람이 채워진다", [await isAt(A, "notice", "send"), await peek("#h-compose"), await peek("#btn-send"), await A.inputValue("#until"),
        await sees(A, "#edit-bar"), await sees(A, "#btn-edit-cancel"), await sees(A, "#edit-urgent-note"), await chips(), await A.inputValue("#text"), await A.inputValue("#when"), await A.evaluate(() => document.activeElement.id)]);
    ok((await A.locator(`#list-active ${row(n1[0])}.editing`).count()) === 1 && (await A.locator("tr.editing").count()) === 1, "표에서 고치는 줄이 표시된다");
    ok(await A.evaluate(() => document.getElementById("poster-week-note").hidden), "고치는 동안에는 포스터를 붙이면 내리는 때가 바뀐다는 말이 빠진다 (고칠 때는 내리는 때를 건드리지 않는다)");
    await A.check("#urgent");
    ok(await sees(A, "#edit-urgent-note") && (await peek("#edit-urgent-note")).includes("알림음이 다시 울리지 않습니다") && (await peek("#btn-send")) === "고친 내용 저장" && !(await A.evaluate(() => document.getElementById("btn-send").classList.contains("warn"))),
      "고치는 동안에는 알림음이 다시 울리지 않는다고 알려 주고, 긴급을 켜도 단추가 ‘긴급으로 보내기’로 바뀌지 않는다");
    await A.uncheck("#urgent");
    await A.fill("#text", "체육복 꼭 챙겨 오기"); await A.click("#btn-send");
    ok(await until(async () => (await peek("#sent-msg")).startsWith("고쳤습니다")) && (await isAt(A, "notice", "sent")) === true && await sees(A, "#sent-msg"), "저장하면 ‘보낸 공지’로 돌아가 고쳤다고 알려 준다", [await peek("#sent-msg"), await isAt(A, "notice", "sent")]);
    let a1 = await get(n1[0]);
    ok(a1 && a1.text === "체육복 꼭 챙겨 오기" && a1.showAt === b1.showAt && a1.expireAt === b1.expireAt && a1.createdAt === b1.createdAt && a1.by === "사회쌤" && a1.urgent === false && !("due" in a1) && !("bannerSec" in a1) && Object.keys(await notices()).length === 3,
      "같은 공지의 내용만 바뀐다 (번호, 띄운 때, 내리는 때, 보낸 사람은 그대로)", a1);
    ok((await db("GET", `v2/acks/${code}/${n1[0]}`)) != null && (await text(A, row(n1[0]))).includes("전달됨") && (await text(A, `${row(n1[0])} td.text`)).includes("체육복 꼭 챙겨 오기"), "전달 확인은 그대로 남고, 표의 글이 바뀐다", await text(A, row(n1[0])));
    ok((await peek("#h-compose")) === "공지 쓰기" && (await peek("#btn-send")) === "보내기" && (await A.inputValue("#text")) === "" && (await A.inputValue("#until")) === "today" && !(await editing()) && (await A.locator("tr.editing").count()) === 0, "저장한 뒤 입력 칸은 새 공지를 쓰는 모양으로 돌아간다");
    ok(!(await A.evaluate(() => document.getElementById("poster-week-note").hidden)), "새 공지를 쓸 때는 포스터를 붙이면 내리는 때가 ‘일주일 뒤’로 바뀐다는 말이 다시 보인다");
    await wake(B);
    ok(await until(async () => (await text(B, "#list-active")).includes("체육복 꼭 챙겨 오기")), "다른 선생님 화면에도 고친 글이 보인다");
    // 취소
    await A.click(`#list-active ${row(n1[0])} button:has-text("고치기")`);
    await A.fill("#text", "버릴 글"); await A.click("#btn-edit-cancel");
    ok((await isAt(A, "notice", "sent")) === true && (await A.inputValue("#text")) === "" && (await peek("#h-compose")) === "공지 쓰기" && !(await editing()) && (await get(n1[0])).text === "체육복 꼭 챙겨 오기" && (await A.locator("tr.editing").count()) === 0,
      "고치기 취소: 아무것도 바뀌지 않고 ‘공지 현황’으로 돌아간다", await isAt(A, "notice", "sent"));
    // QR 링크, 마감일, 긴급, 내리는 때
    await A.click(`#list-active ${row(n1[0])} button:has-text("고치기")`);
    await A.fill("#text", "체육복 챙겨 오기"); await A.fill("#n-link", "https://example.com/pe"); await A.fill("#due", ymd(2));
    ok((await A.inputValue("#until")) === "custom", "고치는 중에는 마감일을 넣어도 내리는 때를 저절로 바꾸지 않는다", await A.inputValue("#until"));
    await A.check("#urgent"); await A.selectOption("#banner-sec", "60"); await A.selectOption("#until", "tomorrow"); await A.click("#btn-send");
    a1 = await until(async () => { const n = await get(n1[0]); return n && n.due ? n : null; });
    ok(a1 && a1.text === "체육복 챙겨 오기 https://example.com/pe" && a1.due === ymd(2) && a1.urgent === true && a1.bannerSec === 60 && a1.expireAt === endOfDay(1) && a1.showAt === b1.showAt && a1.createdAt === b1.createdAt && a1.by === "사회쌤",
      "QR 링크·마감일·긴급을 덧붙이고 내리는 때를 바꿀 수 있다 (띄운 때는 그대로)", a1);
    ok(await until(async () => (await A.locator(`#list-active ${row(n1[0])} .qr`).count()) === 1) && (await text(A, row(n1[0]))).includes("긴급"), "표에도 QR 표시와 긴급이 붙는다", await text(A, row(n1[0])));
    await A.click(`#list-active ${row(n1[0])} button:has-text("고치기")`);
    ok((await A.inputValue("#text")) === "체육복 챙겨 오기" && (await A.inputValue("#n-link")) === "https://example.com/pe" && (await A.inputValue("#due")) === ymd(2) && await A.isChecked("#urgent") && (await A.inputValue("#banner-sec")) === "60",
      "다시 고치기를 누르면 주소는 QR 링크 칸에, 마감일·긴급·띠 시간도 그대로 채워진다", [await A.inputValue("#text"), await A.inputValue("#n-link"), await A.inputValue("#banner-sec")]);
    await A.fill("#n-link", ""); await A.fill("#due", ""); await A.uncheck("#urgent"); await A.selectOption("#until", "today"); await A.click("#btn-send");
    a1 = await until(async () => { const n = await get(n1[0]); return n && n.urgent === false ? n : null; });
    ok(a1 && JSON.stringify(a1) === JSON.stringify(b1), "덧붙인 것을 모두 빼면 처음 보낸 것과 똑같아진다 (마감일·띠 시간 칸도 남지 않는다)", [a1, b1]);
    // 예약된 공지: 손대지 않은 예약 시각은 그대로, 바꾸면 바뀐다
    const b3 = await get(n3[0]);
    await A.click(`#list-scheduled ${row(n3[0])} button:has-text("고치기")`);
    ok((await A.inputValue("#when")) === "later" && (await A.inputValue("#when-at")) === `${ymd(1)}T08:00` && (await A.inputValue("#text")) === "내일 1교시는 과학실" && (await peek("#btn-send")) === "고친 내용 저장", "예약된 공지도 고칠 수 있다: 예약 시각이 채워진다");
    await A.fill("#text", "내일 1교시는 과학실 (실험복)"); await A.click("#btn-send");
    let a3 = await until(async () => { const n = await get(n3[0]); return n && n.text.includes("실험복") ? n : null; });
    ok(a3 && a3.showAt === b3.showAt && a3.expireAt === b3.expireAt && !("by" in a3) && await until(async () => (await text(A, "#list-scheduled")).includes("실험복")), "예약 시각을 손대지 않으면 그대로 두고 글만 바뀐다", a3);
    await A.click(`#list-scheduled ${row(n3[0])} button:has-text("고치기")`);
    await A.fill("#text", "내일 1교시는 과학실"); await A.fill("#when-at", `${ymd(1)}T09:00`); await A.click("#btn-send");
    a3 = await until(async () => { const n = await get(n3[0]); return n && n.showAt !== b3.showAt ? n : null; });
    ok(a3 && a3.showAt === new Date(`${ymd(1)}T09:00`).getTime() && a3.expireAt === b3.expireAt && a3.text === "내일 1교시는 과학실" && await until(async () => (await text(A, "#list-scheduled")).includes("내일 09:00부터")), "예약 시각을 바꿀 수 있다", a3);
    // 고치는 사이에 지워진 공지는 되살리지 않는다
    await A.click("#sub-notice-send");
    await A.fill("#text", "곧 지워질 공지"); await A.click("#btn-send");
    const gone = await until(async () => find(await notices(), (n) => n.text === "곧 지워질 공지"));
    await A.click("#sub-notice-sent");
    await A.click(`#list-active ${row(gone[0])} button:has-text("고치기")`);
    await db("DELETE", `v2/classes/${code}/notices/${gone[0]}`);
    await A.fill("#text", "곧 지워질 공지 (고침)"); await A.click("#btn-send");
    ok(await until(async () => (await peek("#send-error")).includes("그사이 지워졌습니다")) && !(await get(gone[0])) && (await isAt(A, "notice", "send")) === true && (await peek("#h-compose")) === "공지 쓰기" && !(await editing())
      && (await A.inputValue("#text")) === "곧 지워질 공지 (고침)" && Object.keys(await notices()).length === 3, "고치는 사이에 지워진 공지는 되살리지 않고, 적어 둔 글은 남겨 둔다", [await peek("#send-error"), await isAt(A, "notice", "send")]);
    await A.fill("#text", ""); await A.selectOption("#until", "today");
    await A.click("#sub-notice-sent");
  }

  // 공지 현황 표 오른쪽 위 ‘공지 쓰기’: 공지 쓰기 칸이 창으로 열린다. 닫으면 적어 둔 것은 남고, 보내면 창이 닫히고 공지 현황에 알린다
  console.log("공지 쓰기 창");
  {
    const dlg = () => A.evaluate(() => { const d = document.querySelector("#dlg-compose"); return { open: d.open === true, has: d.contains(document.querySelector("#text")), modal: d.matches(":modal") }; });
    const [bt, tb] = [await A.locator("#btn-compose-pop").boundingBox(), await A.locator("#tbl-active").boundingBox()];
    ok((await isAt(A, "notice", "sent")) === true && await sees(A, "#btn-compose-pop") && bt.y + bt.height <= tb.y + 1 && bt.x + bt.width >= tb.x + tb.width - 2,
      "공지 현황 표 오른쪽 위에 ‘공지 쓰기’ 단추가 있다", JSON.stringify([bt, tb]));
    await A.click("#btn-compose-pop");
    let d = await dlg();
    const behind = () => A.evaluate(() => location.hash === "#notice/sent" && document.querySelector("#sub-notice-sent").getAttribute("aria-current") === "page" && !document.querySelector("#item-notice-sent").hidden);
    ok(d.open && d.has && d.modal && await sees(A, "#text") && await A.evaluate(() => document.activeElement.id === "text") && await behind(),
      "누르면 공지 쓰기 창이 열리고 입력 칸에 커서가 간다 (뒤는 공지 현황 그대로)", JSON.stringify([d, await A.evaluate(() => document.activeElement.id), await behind()]));
    await A.fill("#text", "창에서 쓴 공지");
    await A.keyboard.press("Escape");
    d = await until(async () => { const x = await dlg(); return !x.open && !x.has ? x : null; }) || await dlg();
    ok(!d.open && !d.has && (await isAt(A, "notice", "sent")) === true && !(await sees(A, "#text")), "Esc 로 닫으면 공지 쓰기 칸이 제자리로 돌아간다", JSON.stringify(d));
    await A.click("#btn-compose-pop");
    ok((await A.inputValue("#text")) === "창에서 쓴 공지", "다시 열면 적어 둔 글이 그대로 있다");
    await A.click("#btn-pop-close");
    ok(!(await dlg()).open, "닫기 단추로 닫는다");
    await A.click("#btn-compose-pop");
    const before = Object.keys(await notices()).length;
    await A.click("#btn-send");
    const np = await until(async () => find(await notices(), (n) => n.text === "창에서 쓴 공지"));
    d = await until(async () => { const x = await dlg(); return !x.open && !x.has ? x : null; }) || await dlg();
    ok(np && Object.keys(await notices()).length === before + 1 && !d.open && !d.has && (await isAt(A, "notice", "sent")) === true
      && await until(async () => (await text(A, "#sent-msg")).startsWith("보냈습니다")) && (await text(A, "#list-active")).includes("창에서 쓴 공지"),
      "창에서 보내면 창이 닫히고 공지 현황에 ‘보냈습니다’와 새 공지가 보인다", JSON.stringify([d, np && np[1]]));
    ok((await A.inputValue("#text")) === "", "보낸 뒤 입력 칸이 비워진다");
    await db("DELETE", `v2/classes/${code}/notices/${np[0]}`); // 아래 점검의 공지 수가 그대로이게
    await wake(A);
    ok(await until(async () => !(await text(A, "#list-active")).includes("창에서 쓴 공지")), "(시험용 공지를 지웠다)");
  }

  await A.click(`tr[data-id="${n1[0]}"] button:has-text("내리기")`);
  ok(await until(async () => Math.abs(((await notices())[n1[0]] || {}).expireAt - Date.now()) < 5000), "내리기: 내리는 때가 지금으로 바뀐다");
  ok(await until(async () => (await A.locator("#list-past").innerText().catch(() => "")) !== "" || (await A.locator("#list-past tr").count()) === 1), "내린 공지는 지난 공지로 간다");
  await A.click("#sec-past summary");
  await A.click(`#list-past tr[data-id="${n1[0]}"] button:has-text("다시 쓰기")`);
  ok((await A.inputValue("#text")) === "체육복 챙겨 오기", "다시 쓰기: 내용이 입력 칸에 들어간다");
  ok((await isAt(A, "notice", "send")) === true && await A.evaluate(() => document.activeElement.id === "text"), "다시 쓰기를 누르면 ‘공지 쓰기’가 열리고 입력 칸에 커서가 간다", await isAt(A, "notice", "send"));
  ok((await A.$eval('#by-chips [aria-checked="true"]', (b) => b.textContent)) === "사회쌤", "다시 쓰기는 보낸 사람도 그대로 가져온다");
  await A.fill("#text", ""); await A.click('#by-chips button:has-text("없음")');
  await A.click(`#list-past tr[data-id="${n1[0]}"] button:has-text("지우기")`);
  ok(await until(async () => !(await notices())[n1[0]] && !((await db("GET", `v2/acks/${code}`)) || {})[n1[0]]), "지우기: 공지와 전달 확인이 함께 지워진다");
  await A.click(`tr[data-id="${n3[0]}"] button:has-text("예약 취소")`);
  ok(await until(async () => !(await notices())[n3[0]]), "예약 취소: 지워진다");

  // QR 링크: 주소는 내용 뒤에 한 칸 띄우고 붙여 저장한다(칠판이 QR코드로 바꾼다). 목록에는 주소 대신 작은 QR 표시가 나온다
  await A.click("#sub-notice-send");
  const linkSpot = await A.evaluate(() => {
    const t = document.getElementById("text"), l = document.getElementById("n-link"), lab = document.querySelector('label[for="n-link"]');
    return { type: l.type, label: lab && lab.textContent, inMore: !!l.closest("#more-link"), chip: document.querySelector('[data-more="link"]').textContent,
      shown: !!l.offsetWidth, below: l.getBoundingClientRect().top >= t.getBoundingClientRect().bottom, note: l.parentElement.querySelector(".note").textContent };
  });
  ok(linkSpot.type === "url" && linkSpot.label === "QR 링크" && linkSpot.inMore && linkSpot.chip === "QR 링크" && linkSpot.shown && linkSpot.below && linkSpot.note.includes("QR코드"),
    "공지 쓰기: ‘더 넣기 > QR 링크’를 펼치면 내용 칸 아래에 ‘QR 링크’ 칸과 한 줄 설명이 있다", linkSpot);
  const countNow = async () => Object.keys(await notices()).length, before = await countNow();
  await A.fill("#text", "학교생활 설문에 참여해 주세요"); await A.fill("#n-link", "설문 주소"); await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("https://") && (await countNow()) === before && (await A.inputValue("#text")) === "학교생활 설문에 참여해 주세요", "QR 링크에 주소가 아닌 글을 넣으면 보내지 않고 알려 준다", await text(A, "#send-error"));
  await A.fill("#n-link", "https://example.com/a b"); await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("주소 하나만") && (await countNow()) === before, "빈칸이 낀 주소도 보내지 않는다", await text(A, "#send-error"));
  await A.fill("#n-link", "ftp://example.com/a"); await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("https://") && (await countNow()) === before, "http, https 가 아닌 주소(ftp://)는 보내지 않는다", await text(A, "#send-error"));
  await A.fill("#n-link", "  forms.example/abc  "); await A.click("#btn-send");
  let q1 = await until(async () => find(await notices(), (n) => n.text.startsWith("학교생활 설문")));
  ok(q1 && q1[1].text === "학교생활 설문에 참여해 주세요 https://forms.example/abc" && Object.keys(q1[1]).sort().join() === "createdAt,expireAt,showAt,text,urgent", "앞에 https:// 가 없으면 붙여서 ‘내용 + 빈칸 + 주소’로 저장한다 (새 칸은 생기지 않는다)", q1 && q1[1]);
  ok(await until(async () => (await A.inputValue("#n-link")) === "") && (await A.inputValue("#text")) === "" && (await text(A, "#send-error")) === "", "보낸 뒤 내용과 QR 링크 칸이 비워진다");
  const q1cell = `#list-active tr[data-id="${q1[0]}"]`;
  ok((await text(A, `${q1cell} td.text`)).replace(/\s+/g, " ") === "학교생활 설문에 참여해 주세요 QR" && (await A.getAttribute(`${q1cell} .qr`, "title")) === "https://forms.example/abc" && !(await text(A, "#list-active")).includes("forms.example"),
    "보낸 공지 목록에는 주소 대신 작은 ‘QR’ 표시가 나오고, 표시에 주소가 달려 있다(title)", await text(A, `${q1cell} td.text`));
  await A.fill("#text", "가".repeat(290)); await A.fill("#n-link", "https://example.com/long"); await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("300자") && (await text(A, "#send-error")).includes("315자") && (await countNow()) === before + 1 && (await A.inputValue("#n-link")) === "https://example.com/long" && (await A.inputValue("#text")).length === 290,
    "내용과 주소를 합쳐 300자를 넘으면 보내지 않고 몇 자인지 알려 주며, 적은 것은 그대로 둔다", await text(A, "#send-error"));
  await A.fill("#text", "나".repeat(300 - 1 - "https://example.com/x".length)); await A.fill("#n-link", "https://example.com/x."); await A.click("#btn-send");
  let q2 = await until(async () => find(await notices(), (n) => n.text.startsWith("나나")));
  ok(q2 && q2[1].text.length === 300 && q2[1].text.endsWith("나 https://example.com/x"), "합쳐서 꼭 300자면 보내진다. 주소 끝에 딸려 온 마침표는 뺀다", q2 && q2[1].text.length);
  await A.fill("#text", "신청은 https://example.com/apply에서 합니다"); await A.click("#btn-send");
  let q3 = await until(async () => find(await notices(), (n) => n.text.startsWith("신청은")));
  ok(q3 && q3[1].text === "신청은 https://example.com/apply에서 합니다", "내용에 주소를 직접 적고 QR 링크 칸을 비우면 적은 그대로 보낸다", q3 && q3[1]);
  ok(await until(async () => (await A.locator(`#list-active tr[data-id="${q3[0]}"] .qr`).count()) === 1) && (await A.getAttribute(`#list-active tr[data-id="${q3[0]}"] .qr`, "title")) === "https://example.com/apply"
    && (await text(A, `#list-active tr[data-id="${q3[0]}"] td.text`)).replace(/\s+/g, " ") === "신청은 에서 합니다 QR", "그 공지도 목록에서는 주소를 빼고 QR 표시로 보인다. 주소 뒤에 한글이 붙어 있어도 주소는 한글 앞에서 끝난다", await text(A, `#list-active tr[data-id="${q3[0]}"] td.text`));
  await A.fill("#text", "한글 주소"); await A.fill("#n-link", "Example.com/설문?반=3"); await A.click("#btn-send");
  let q4 = await until(async () => find(await notices(), (n) => n.text.startsWith("한글 주소")));
  ok(q4 && q4[1].text === "한글 주소 https://example.com/%EC%84%A4%EB%AC%B8?%EB%B0%98=3", "한글이 든 주소는 %로 바꿔 영문·숫자·기호만으로 저장한다 (칠판이 주소를 끝까지 읽는다)", q4 && q4[1].text);
  ok(await until(async () => (await A.locator(`#list-active tr[data-id="${q4[0]}"] .qr`).count()) === 1) && (await A.getAttribute(`#list-active tr[data-id="${q4[0]}"] .qr`, "title")) === "https://example.com/%EC%84%A4%EB%AC%B8?%EB%B0%98=3"
    && (await text(A, `#list-active tr[data-id="${q4[0]}"] td.text`)).replace(/\s+/g, " ") === "한글 주소 QR", "그 주소도 목록에서 통째로 QR 표시가 된다", await text(A, `#list-active tr[data-id="${q4[0]}"] td.text`));
  await A.fill("#text", "신청은 https://example.com/apply 에서"); await A.fill("#n-link", "https://example.com/other"); await A.click("#btn-send");
  ok((await text(A, "#send-error")).includes("QR 링크 칸에만") && (await countNow()) === before + 4, "내용과 QR 링크 칸 양쪽에 주소가 있으면 보내지 않는다 (칠판은 첫 주소만 QR코드로 만든다)", await text(A, "#send-error"));
  await A.fill("#text", ""); await A.fill("#n-link", "");
  await A.click(`${q1cell} button:has-text("내리기")`);
  await until(async () => (await A.locator(`#list-past tr[data-id="${q1[0]}"]`).count()) === 1);
  ok((await A.locator(`#list-past tr[data-id="${q1[0]}"] .qr`).count()) === 1 && !(await A.locator("#list-past").innerText()).includes("forms.example"), "지난 공지에서도 주소 대신 QR 표시가 나온다");
  await A.click(`#list-past tr[data-id="${q1[0]}"] button:has-text("다시 쓰기")`);
  ok((await A.inputValue("#text")) === "학교생활 설문에 참여해 주세요" && (await A.inputValue("#n-link")) === "https://forms.example/abc" && (await isAt(A, "notice", "send")) === true, "다시 쓰기: 내용은 내용 칸으로, 주소는 QR 링크 칸으로 나뉘어 들어간다", [await A.inputValue("#text"), await A.inputValue("#n-link")]);
  await A.fill("#text", ""); await A.fill("#n-link", "");
  for (const q of [q1, q2, q3, q4]) await db("DELETE", `v2/classes/${code}/notices/${q[0]}`);
  await wake(A); await until(async () => (await text(A, "#n-active")) === "(1건)");

  // 일정 공지: 날짜·교시를 넣으면 칠판에 "12월 28일 1교시"처럼 보이다가 "내일 1교시", "오늘 1교시", "지금!"으로 바뀌고 그 교시가 끝나면 내려간다(교시가 없으면 그날 끝).
  // 칠판에 보이는 공지의 차례는 보낸 공지 목록의 ↑↓로 바꾼다 (새로 보낸 공지는 맨 위)
  console.log("일정 공지·차례");
  {
    const md = (n) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getMonth() + 1}/${d.getDate()}(${"일월화수목금토"[d.getDay()]})`; };
    const ids = () => A.$$eval("#list-active tr", (trs) => trs.map((t) => t.dataset.id));
    const atT = (n, hm) => new Date(`${ymd(n)}T${hm}`).getTime(); // 평소 일과: 1교시 08:40~09:30, 2교시 09:40~10:30, 5교시 13:20~14:10
    await A.fill("#text", "한글타자챔피언십"); await A.fill("#n-date", ymd(5)); await A.selectOption("#n-period", "1");
    ok((await A.$eval('#until option[value="today"]', (o) => o.textContent)) === "1교시 끝날 때" && (await A.$$eval("#n-period option", (os) => os.length)) === 8,
      "일정 날짜·교시를 넣으면 내리는 때가 ‘1교시 끝날 때’가 된다 (교시는 평소 수업 수만큼 고른다)");
    await A.selectOption("#n-period", "");
    ok((await A.$eval('#until option[value="today"]', (o) => o.textContent)) === "일정 날 끝까지", "교시 없이 날짜만 넣으면 ‘일정 날 끝까지’");
    await A.selectOption("#n-period", "1");
    await A.click('#by-chips button:has-text("국어쌤")'); await A.click("#btn-send");
    const e1 = await until(async () => find(await notices(), (n) => n.text === "한글타자챔피언십"));
    ok(e1 && e1[1].date === ymd(5) && e1[1].period === 1 && e1[1].by === "국어쌤" && e1[1].expireAt === atT(5, "09:30"), "일정 공지: 날짜·교시·보내는 사람이 들어가고, 그 교시가 끝날 때 내려간다", e1 && e1[1]);
    ok(await until(async () => (await A.inputValue("#n-date")) === "" && (await A.inputValue("#n-period")) === ""), "보낸 뒤 날짜·교시는 비워진다");
    ok(await until(async () => ((await A.locator(`#list-active tr[data-id="${e1[0]}"] td.text`).textContent()) || "").replace(/\s+/g, " ") === `${md(5)} 1교시 한글타자챔피언십 국어쌤`),
      "보낸 공지 목록에 날짜·교시와 보내는 사람이 보인다", await A.locator(`#list-active tr[data-id="${e1[0]}"] td.text`).textContent());
    await A.fill("#text", "5교시 강당 모임"); await A.selectOption("#n-period", "5");
    ok((await A.inputValue("#n-date")) === ymd(0), "교시만 고르면 날짜는 오늘이 된다");
    // 오늘 이미 끝난 교시는 받지 않는다 (1교시는 09:30에 끝난다. 그 전에 돌리면 이 점검은 건너뛴다)
    if (Date.now() > atT(0, "09:31")) {
      const count1 = await countNow();
      await A.selectOption("#n-period", "1"); await A.click("#btn-send");
      ok((await text(A, "#send-error")).includes("이미 끝났습니다") && (await countNow()) === count1, "오늘 이미 끝난 교시는 보내지 않는다", await text(A, "#send-error"));
    } else ok(true, "(아직 1교시가 끝나지 않아 지난 교시 점검은 건너뜀)");
    await A.fill("#n-date", ymd(1)); await A.selectOption("#n-period", "5");
    await A.click("#btn-send");
    const e2 = await until(async () => find(await notices(), (n) => n.text === "5교시 강당 모임"));
    ok(e2 && e2[1].date === ymd(1) && e2[1].period === 5 && e2[1].expireAt === atT(1, "14:10") && e2[1].by === "국어쌤", "5교시 일정은 5교시가 끝날 때 내려가고, 고른 보내는 사람은 다음 공지에도 들어간다", e2 && e2[1]);
    const count0 = await countNow();
    await A.fill("#text", "지난 일정"); await A.fill("#n-date", ymd(-1)); await A.click("#btn-send");
    ok((await text(A, "#send-error")).includes("이미 지났습니다") && (await countNow()) === count0, "지난 날짜는 보내지 않는다", await text(A, "#send-error"));
    await A.fill("#text", ""); await A.fill("#n-date", ""); await A.click('#by-chips button:has-text("없음")');

    ok(await until(async () => JSON.stringify(await ids()) === JSON.stringify([n2[0], e2[0], e1[0]])), "칠판에 보이는 공지: 차례를 정하기 전에는 긴급 공지, 그다음 새것부터", await ids());
    ok(await A.locator(`#list-active tr[data-id="${n2[0]}"] .move[data-d="-1"]`).isDisabled() && await A.locator(`#list-active tr[data-id="${e1[0]}"] .move[data-d="1"]`).isDisabled(),
      "맨 위 공지는 더 올릴 수 없고 맨 아래 공지는 더 내릴 수 없다");
    await A.click(`#list-active tr[data-id="${e1[0]}"] .move[data-d="-1"]`);
    ok(await until(async () => JSON.stringify(await ids()) === JSON.stringify([n2[0], e1[0], e2[0]])), "↑를 누르면 한 칸 올라간다", await ids());
    const ord = await notices();
    ok(ord[n2[0]].order === 1 && ord[e1[0]].order === 2 && ord[e2[0]].order === 3, "차례를 바꾸면 보이는 공지 모두에 1부터 차례가 적힌다", [ord[n2[0]].order, ord[e1[0]].order, ord[e2[0]].order]);
    await A.fill("#text", "새로 온 공지"); await A.click("#btn-send");
    const e3 = await until(async () => find(await notices(), (n) => n.text === "새로 온 공지"));
    ok(await until(async () => (await ids())[0] === e3[0] && JSON.stringify((await ids()).slice(1)) === JSON.stringify([n2[0], e1[0], e2[0]])), "차례를 정한 뒤에 보낸 공지는 맨 위에 온다", await ids());

    await A.click(`#list-active tr[data-id="${e1[0]}"] button:has-text("고치기")`);
    ok((await A.inputValue("#n-date")) === ymd(5) && (await A.inputValue("#n-period")) === "1" && (await A.$eval('#by-chips [aria-checked="true"]', (b) => b.textContent)) === "국어쌤",
      "일정 공지를 고치면 날짜·교시·보내는 사람이 채워진다");
    await A.fill("#n-date", ymd(6)); await A.selectOption("#n-period", "2"); await A.click("#btn-send");
    const a1 = await until(async () => { const v = (await notices())[e1[0]]; return v && v.date === ymd(6) ? v : null; });
    ok(a1 && a1.period === 2 && a1.expireAt === atT(6, "10:30") && a1.order === 2 && a1.by === "국어쌤" && a1.showAt === e1[1].showAt,
      "날짜·교시를 바꾸면 내려가는 때도 새 날짜의 그 교시 끝으로 옮겨 가고, 차례·보내는 사람은 그대로다", a1);
    ok(await A.evaluate(() => localStorage.getItem("classboard.v2.by") === ""), "고치느라 고른 보내는 사람은 이 기기의 기억을 바꾸지 않는다");
    for (const e of [e1, e2, e3]) await db("DELETE", `v2/classes/${code}/notices/${e[0]}`);
    await db("DELETE", `v2/classes/${code}/notices/${n2[0]}/order`);
    await wake(A); await until(async () => (await text(A, "#n-active")) === "(1건)");
  }

  // 포스터: 사진이나 PDF 한 쪽을 그림(JPEG)으로 바꿔 공지와 함께 보낸다. 그림은 posters/<번호> 에 한 번만 둔다
  console.log("포스터 공지");
  const posterSpot = await A.evaluate(() => {
    const lab = document.querySelector('label[for="btn-poster"]'), l = document.getElementById("n-link"), b = document.getElementById("btn-poster");
    return { label: lab && lab.textContent, inMore: !!b.closest("#more-poster") && document.querySelector('[data-more="poster"]').textContent === "포스터", btn: b.textContent, note: b.closest("div").parentElement.querySelector(".note").textContent,
      accept: document.getElementById("poster-file").accept, off: document.getElementById("btn-poster-off").hidden, pic: document.getElementById("poster-preview").hidden };
  });
  ok(posterSpot.label === "포스터" && posterSpot.inMore && posterSpot.btn === "파일 고르기" && posterSpot.note.includes("PDF") && posterSpot.note.includes("한글 파일은 PDF로") && /\.pdf/.test(posterSpot.accept) && /image/.test(posterSpot.accept)
    && posterSpot.off && posterSpot.pic, "공지 쓰기: ‘더 넣기 > 포스터’에 파일 고르기 줄(사진·PDF, 한글은 PDF로)", posterSpot);
  await A.setInputFiles("#poster-file", { name: "안내문.hwp", mimeType: "application/x-hwp", buffer: Buffer.from("HWP Document File") });
  ok(await until(async () => (await text(A, "#poster-msg")).includes("PDF로 저장하기")) && await A.evaluate(() => document.getElementById("poster-msg").classList.contains("err")) && await A.locator("#poster-preview").isHidden(),
    "한글 파일을 고르면 붙이지 않고 PDF로 저장해서 붙이라고 알려 준다", await text(A, "#poster-msg"));
  await A.setInputFiles("#poster-file", { name: "2026._독서_골든벨_안내.png", mimeType: "image/png", buffer: png(400, 566, [200, 80, 60]) });
  ok(await until(async () => await A.locator("#poster-preview").isVisible()) && (await A.inputValue("#text")) === "2026. 독서 골든벨 안내" && (await text(A, "#btn-poster")) === "다른 파일" && await A.locator("#btn-poster-off").isVisible()
    && (await text(A, "#poster-msg")) === "", "사진을 고르면 미리 보이고, 비어 있던 내용 칸에 파일 이름이 들어간다", [await A.inputValue("#text"), await text(A, "#poster-msg")]);
  ok((await A.inputValue("#until")) === "week", "포스터를 붙이면 내리는 때가 ‘일주일 뒤’로 바뀐다", await A.inputValue("#until"));
  await A.click("#btn-poster-off");
  ok((await A.inputValue("#until")) === "today", "포스터를 빼면 ‘오늘 끝까지’로 돌아온다", await A.inputValue("#until"));
  await A.selectOption("#until", "tomorrow");
  await A.setInputFiles("#poster-file", { name: "2026._독서_골든벨_안내.png", mimeType: "image/png", buffer: png(400, 566, [200, 80, 60]) });
  await until(async () => await A.locator("#poster-preview").isVisible());
  ok((await A.inputValue("#until")) === "tomorrow", "내리는 때를 직접 골라 두었으면 포스터를 붙여도 바꾸지 않는다", await A.inputValue("#until"));
  await A.click("#btn-poster-off");
  ok((await A.inputValue("#until")) === "tomorrow", "직접 고른 것은 포스터를 빼도 그대로다");
  await A.selectOption("#until", "today");
  await A.setInputFiles("#poster-file", { name: "2026._독서_골든벨_안내.png", mimeType: "image/png", buffer: png(400, 566, [200, 80, 60]) });
  await until(async () => await A.locator("#poster-preview").isVisible());
  await A.fill("#due", ymd(3));
  ok((await A.inputValue("#until")) === "due", "포스터를 붙인 뒤 마감일을 넣으면 마감일 끝으로 바뀐다", await A.inputValue("#until"));
  await A.fill("#due", "");
  await A.selectOption("#until", "week");
  await A.fill("#text", "독서 골든벨 참가 신청"); await A.click("#btn-send");
  let ps1 = await until(async () => find(await notices(), (n) => n.text === "독서 골든벨 참가 신청"));
  const pid1 = ps1 && ps1[1].poster && ps1[1].poster.id;
  const pst1 = pid1 && await db("GET", `v2/posters/${pid1}`);
  ok(ps1 && ps1[1].poster.w === 400 && ps1[1].poster.h === 566 && pst1 && pst1.data.startsWith("data:image/jpeg;base64,") && pst1.until === ps1[1].expireAt && (await db("GET", `v2/posterList/${pid1}`)) === ps1[1].expireAt,
    "보내면 공지에 포스터 번호와 크기가, posters 에 그림(JPEG)이, posterList 에 내릴 때가 한 번에 들어간다", ps1 && ps1[1]);
  ok(await until(async () => await A.locator("#poster-preview").isHidden()) && (await text(A, "#btn-poster")) === "파일 고르기" && (await A.inputValue("#text")) === "", "보낸 뒤 포스터 칸도 비워진다");
  ok(Math.abs(ps1[1].expireAt - (Date.now() + 7 * 86_400_000)) < 60_000 && (await A.inputValue("#until")) === "today", "포스터 공지는 일주일 뒤에 내려가고, 보낸 뒤 내리는 때는 ‘오늘 끝까지’로 돌아온다", [ps1[1].expireAt - Date.now(), await A.inputValue("#until")]);
  ok(await until(async () => (await text(A, `#list-active tr[data-id="${ps1[0]}"] td.text`)).replace(/\s+/g, " ") === "독서 골든벨 참가 신청 포스터"), "보낸 공지 목록에 ‘포스터’ 표시가 붙는다");
  // 크게 찍은 사진은 긴 변을 1800 으로 줄인다
  await A.setInputFiles("#poster-file", { name: "큰 포스터.png", mimeType: "image/png", buffer: png(2480, 3508, [30, 120, 90]) });
  await until(async () => await A.locator("#poster-preview").isVisible(), 15000);
  ok((await A.inputValue("#text")) === "큰 포스터", "내용 칸이 비어 있으면 파일 이름");
  await A.fill("#text", "큰 포스터 공지"); await A.click("#btn-send");
  let ps2 = await until(async () => find(await notices(), (n) => n.text === "큰 포스터 공지"), 10000);
  ok(ps2 && Math.max(ps2[1].poster.w, ps2[1].poster.h) === 1800 && Math.abs(ps2[1].poster.w / ps2[1].poster.h - 2480 / 3508) < .01, "큰 그림은 긴 변 1800 으로 줄이고 비율은 그대로", ps2 && ps2[1].poster);
  // PDF: 여러 쪽이면 붙일 쪽을 고른다
  await A.fill("#text", "");
  await A.setInputFiles("#poster-file", { name: "방학 안내.pdf", mimeType: "application/pdf", buffer: pdf([[220, 40, 40], [40, 60, 220]]) });
  ok(await until(async () => await A.locator("#poster-preview").isVisible(), 20000) && await A.locator("#poster-page").isVisible()
    && (await A.evaluate(() => [...document.getElementById("poster-page").options].map((o) => o.text).join())) === "1쪽 / 2쪽,2쪽 / 2쪽" && (await A.inputValue("#text")) === "방학 안내",
    "PDF를 고르면 첫 쪽이 그림으로 미리 보이고, 여러 쪽이면 쪽을 고르는 칸이 나온다", [await text(A, "#poster-msg"), await A.inputValue("#text")]);
  const firstPage = await A.getAttribute("#poster-preview", "src");
  const color = (src) => A.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement("canvas"); c.width = c.height = 1; const g = c.getContext("2d"); g.drawImage(i, i.naturalWidth / 2, i.naturalHeight / 2, 1, 1, 0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }, src);
  const c1 = await color(firstPage);
  await A.selectOption("#poster-page", "2");
  ok(await until(async () => (await A.getAttribute("#poster-preview", "src")) !== firstPage && await A.locator("#poster-preview").isVisible(), 15000), "다른 쪽을 고르면 그 쪽으로 바뀐다");
  const c2 = await color(await A.getAttribute("#poster-preview", "src"));
  ok(c1[0] > 150 && c1[2] < 100 && c2[2] > 150 && c2[0] < 100, "PDF 쪽의 빛깔이 그대로 그려진다 (1쪽 빨강, 2쪽 파랑)", [c1, c2]);
  await A.click("#btn-send");
  let ps3 = await until(async () => find(await notices(), (n) => n.text === "방학 안내"), 10000);
  ok(ps3 && Math.max(ps3[1].poster.w, ps3[1].poster.h) === 1800 && Math.abs(ps3[1].poster.w / ps3[1].poster.h - 300 / 424) < .01, "PDF 쪽은 긴 변 1800 의 그림으로 보낸다", ps3 && ps3[1].poster);
  // 빼기
  await A.setInputFiles("#poster-file", { name: "뺄 것.png", mimeType: "image/png", buffer: png(100, 140) });
  await until(async () => await A.locator("#poster-preview").isVisible());
  await A.click("#btn-poster-off");
  await A.fill("#text", "포스터 없이"); await A.click("#btn-send");
  let ps4 = await until(async () => find(await notices(), (n) => n.text === "포스터 없이"));
  ok(ps4 && !ps4[1].poster && await A.locator("#poster-preview").isHidden(), "‘빼기’를 누르면 포스터 없이 보낸다");
  // 포스터 공지 고치기: 손대지 않은 포스터는 그대로(내리는 때만 맞춘다), 바꾸면 새 그림을 두고 예전 것은 지운다, 빼면 지운다
  {
    const row = (id) => `tr[data-id="${id}"]`, get = async (id) => (await notices())[id];
    const posterOf = async (id) => ({ pic: await db("GET", `v2/posters/${id}`), at: await db("GET", `v2/posterList/${id}`) });
    await A.click("#sub-notice-sent");
    await A.click(`#list-active ${row(ps1[0])} button:has-text("고치기")`);
    ok(await until(async () => (await A.getAttribute("#poster-preview", "src")) === pst1.data && await A.locator("#poster-preview").isVisible()) && (await A.inputValue("#text")) === "독서 골든벨 참가 신청" && (await A.inputValue("#until")) === "custom",
      "포스터 공지 고치기: 붙어 있던 포스터가 미리 보인다");
    await A.fill("#text", "독서 골든벨 참가 신청 (3학년 제외)"); await A.click("#btn-send");
    let e1 = await until(async () => { const n = await get(ps1[0]); return n && n.text.includes("제외") ? n : null; });
    let p1 = await posterOf(pid1);
    ok(e1 && JSON.stringify(e1.poster) === JSON.stringify(ps1[1].poster) && e1.expireAt === ps1[1].expireAt && p1.pic && p1.pic.data === pst1.data && p1.pic.until === ps1[1].expireAt && p1.at === ps1[1].expireAt && Object.keys(await db("GET", "v2/posters")).length === 3,
      "글만 고치면 포스터는 그대로다 (그림을 다시 올리지 않는다)", e1);
    await A.click(`#list-active ${row(ps1[0])} button:has-text("고치기")`);
    await until(async () => await A.locator("#poster-preview").isVisible());
    await A.fill("#text", "독서 골든벨 참가 신청"); await A.selectOption("#until", "tomorrow"); await A.click("#btn-send");
    e1 = await until(async () => { const n = await get(ps1[0]); return n && n.expireAt === endOfDay(1) ? n : null; });
    p1 = await posterOf(pid1);
    ok(e1 && e1.text === "독서 골든벨 참가 신청" && JSON.stringify(e1.poster) === JSON.stringify(ps1[1].poster) && p1.pic.until === endOfDay(1) && p1.at === endOfDay(1) && p1.pic.data === pst1.data, "내리는 때를 바꾸면 포스터가 지워질 때도 함께 바뀐다", [e1, p1.at]);
    // 포스터가 없던 공지에 붙이고, 다른 그림으로 바꾸고, 뺀다
    await A.click(`#list-active ${row(ps4[0])} button:has-text("고치기")`);
    ok(await A.locator("#poster-preview").isHidden() && (await A.inputValue("#text")) === "포스터 없이", "포스터 없는 공지를 고칠 때는 포스터 칸이 비어 있다");
    await A.setInputFiles("#poster-file", { name: "붙일 것.png", mimeType: "image/png", buffer: png(200, 280, [60, 160, 90]) });
    await until(async () => await A.locator("#poster-preview").isVisible());
    ok((await A.inputValue("#text")) === "포스터 없이" && (await A.inputValue("#until")) === "custom", "고치는 중에 포스터를 붙여도 내용과 내리는 때는 그대로 둔다", [await A.inputValue("#text"), await A.inputValue("#until")]);
    await A.click("#btn-send");
    let e4 = await until(async () => { const n = await get(ps4[0]); return n && n.poster ? n : null; });
    const pidA = e4 && e4.poster.id, pA = pidA && await posterOf(pidA);
    ok(e4 && e4.poster.w === 200 && e4.poster.h === 280 && e4.expireAt === ps4[1].expireAt && pA.pic && pA.pic.data.startsWith("data:image/jpeg;base64,") && pA.pic.until === e4.expireAt && pA.at === e4.expireAt
      && await until(async () => (await text(A, `#list-active ${row(ps4[0])} td.text`)).replace(/\s+/g, " ") === "포스터 없이 포스터"), "보낸 공지에 포스터를 붙일 수 있다", e4);
    await A.click(`#list-active ${row(ps4[0])} button:has-text("고치기")`);
    await until(async () => await A.locator("#poster-preview").isVisible());
    await A.setInputFiles("#poster-file", { name: "바꿀 것.png", mimeType: "image/png", buffer: png(300, 200, [160, 90, 200]) });
    await until(async () => (await A.getAttribute("#poster-preview", "src")) !== pA.pic.data);
    await A.click("#btn-send");
    e4 = await until(async () => { const n = await get(ps4[0]); return n && n.poster && n.poster.id !== pidA ? n : null; });
    const pidB = e4 && e4.poster.id, pB = pidB && await posterOf(pidB), oldA = await posterOf(pidA);
    ok(e4 && e4.poster.w === 300 && e4.poster.h === 200 && pB.pic && pB.at === e4.expireAt && oldA.pic === null && oldA.at === null, "다른 그림으로 바꾸면 새 그림이 들어가고 예전 그림은 지워진다", [e4, oldA]);
    await A.click(`#list-active ${row(ps4[0])} button:has-text("고치기")`);
    await until(async () => await A.locator("#poster-preview").isVisible());
    await A.click("#btn-poster-off"); await A.click("#btn-send");
    e4 = await until(async () => { const n = await get(ps4[0]); return n && !n.poster ? n : null; });
    const oldB = await posterOf(pidB);
    ok(e4 && JSON.stringify(e4) === JSON.stringify(ps4[1]) && oldB.pic === null && oldB.at === null && Object.keys(await db("GET", "v2/posters")).length === 3, "포스터를 빼면 그림도 지워지고 공지는 처음 모양으로 돌아간다", [e4, oldB]);
    ok(await until(async () => (await text(A, `#list-active ${row(ps4[0])} td.text`)).replace(/\s+/g, " ") === "포스터 없이"), "표에서도 ‘포스터’ 표시가 빠진다");
    await A.click("#sub-notice-send");
  }
  // 다시 쓰기: 지난 공지의 포스터를 다시 붙인다. 지우기: 그림도 함께 지운다
  await A.click("#sub-notice-sent"); // 보낸 공지 목록으로
  await A.click(`#list-active tr[data-id="${ps1[0]}"] button:has-text("내리기")`);
  await until(async () => (await A.locator(`#list-past tr[data-id="${ps1[0]}"]`).count()) === 1);
  await A.click(`#list-past tr[data-id="${ps1[0]}"] button:has-text("다시 쓰기")`);
  ok(await until(async () => (await A.getAttribute("#poster-preview", "src")) === pst1.data && await A.locator("#poster-preview").isVisible()) && (await A.inputValue("#text")) === "독서 골든벨 참가 신청",
    "다시 쓰기: 포스터도 다시 붙는다");
  await A.click("#btn-poster-off"); await A.fill("#text", "");
  await A.click("#sub-notice-sent");
  await A.click(`#list-past tr[data-id="${ps1[0]}"] button:has-text("지우기")`);
  ok(await until(async () => !(await notices())[ps1[0]] && (await db("GET", `v2/posters/${pid1}`)) === null && (await db("GET", `v2/posterList/${pid1}`)) === null), "지우기: 공지와 함께 포스터 그림도 지운다");
  for (const q of [ps2, ps3, ps4]) await db("DELETE", `v2/classes/${code}/notices/${q[0]}`);
  for (const q of [ps2, ps3]) { await db("DELETE", `v2/posters/${q[1].poster.id}`); await db("DELETE", `v2/posterList/${q[1].poster.id}`); }
  await wake(A); await until(async () => (await text(A, "#n-active")) === "(1건)");
  await A.click("#sub-notice-send");

  ok(!(await A.$("#preset-pick")) && !(await A.$("#btn-preset-edit")), "자주 쓰는 문구 줄은 없다");

  // ------------------------------------------------------------ 수행평가, 가정통신문 (공지 탭의 항목)
  console.log("수행평가, 가정통신문");
  const cls = () => db("GET", `v2/classes/${code}`);
  ok((await A.locator("#tabbtn-plan, #tab-plan").count()) === 0 && (await A.locator(".tabs button").allInnerTexts()).join() === "공지,우리 반,학교 공통,관리", "탭은 공지·우리 반·학교 공통·관리 넷이고 ‘일정’ 탭은 없다", await A.locator(".tabs button").allInnerTexts());
  await A.click("#sub-notice-perf");
  ok((await isAt(A, "notice", "perf")) === true && await sees(A, "#form-perf"), "수행평가는 공지 탭의 항목으로 열린다", await isAt(A, "notice", "perf"));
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
  await A.click('#list-perf tr:has-text("영어") button:has-text("지우기")');
  ok(await until(async () => values((await cls()).perfs).length === 1), "수행평가 지우기");
  // 교시: 고르면 내용 앞에 "3교시 "로 붙여 넣는다(자료 모양은 그대로). 같은 날은 교시 차례로, 교시가 없는 것은 그 뒤에 보인다
  ok((await A.locator("#perf-period option").allInnerTexts()).join() === "교시 없음,1교시,2교시,3교시,4교시,5교시,6교시,7교시" && (await A.inputValue("#perf-period")) === "", "교시는 평소 수업 수만큼 고르고, 처음에는 ‘교시 없음’");
  await A.fill("#perf-subject", "수학"); await A.fill("#perf-text", "단원 평가"); await A.fill("#perf-date", ymd(2)); await A.selectOption("#perf-period", "5"); await submit(A, "#form-perf");
  c = await until(async () => { const x = await cls(); return values(x.perfs).length === 2 ? x : null; });
  ok(c && values(c.perfs).some((p) => JSON.stringify(p) === JSON.stringify({ date: ymd(2), subject: "수학", text: "5교시 단원 평가" })), "교시를 고르면 내용 앞에 붙어 들어간다", c && c.perfs);
  ok(await until(async () => (await A.inputValue("#perf-period")) === ""), "추가한 뒤 교시는 ‘교시 없음’으로 돌아간다");
  await A.fill("#perf-subject", "영어"); await A.selectOption("#perf-period", "2"); await submit(A, "#form-perf");
  c = await until(async () => { const x = await cls(); return values(x.perfs).length === 3 ? x : null; });
  ok(c && values(c.perfs).some((p) => p.subject === "영어" && p.text === "2교시"), "내용 없이 교시만 넣을 수 있다", c && c.perfs);
  ok(await until(async () => { const t = await text(A, "#list-perf"); return t.indexOf("영어") >= 0 && t.indexOf("영어") < t.indexOf("수학") && t.indexOf("수학") < t.indexOf("국어"); }), "같은 날은 교시 차례로, 교시가 없는 것은 그 뒤에", await text(A, "#list-perf"));
  await A.fill("#perf-subject", "체육"); await A.fill("#perf-text", "가".repeat(38)); await A.selectOption("#perf-period", "3"); await submit(A, "#form-perf");
  ok(await until(async () => (await text(A, "#perf-msg")).includes("내용은 36자까지")) && values((await cls()).perfs).length === 3, "교시를 붙여 40자를 넘으면 넣지 않고 알려 준다", await text(A, "#perf-msg"));
  await A.fill("#perf-subject", ""); await A.fill("#perf-text", ""); await A.selectOption("#perf-period", "");
  await A.click('#list-perf tr:has-text("영어") button:has-text("지우기")');
  ok(await until(async () => values((await cls()).perfs).length === 2), "교시를 넣은 수행평가 지우기");
  await A.click('#list-perf tr:has-text("수학") button:has-text("지우기")');
  ok(await until(async () => values((await cls()).perfs).length === 1), "교시를 넣은 수행평가 지우기 (둘째)");
  await A.fill("#letter-text", "수학여행 참가 동의서"); await A.fill("#letter-date", ymd(4)); await submit(A, "#form-letter");
  c = await until(async () => { const x = await cls(); return values(x.letters).length === 1 ? x : null; });
  ok(c && JSON.stringify(values(c.letters)[0]) === JSON.stringify({ date: ymd(4), text: "수학여행 참가 동의서" }), "가정통신문: 낼 것, 내는 날", c && c.letters);

  // 고치기: 표의 줄을 위의 넣는 칸으로 불러와 같은 줄을 고친다 (지우고 다시 넣지 않아도 된다)
  console.log("수행평가·가정통신문 고치기");
  {
    const add = (form) => A.locator(`${form} button:not([type=button])`).textContent(), cancel = (form) => sees(A, `${form} .edit-cancel`);
    const pid = Object.keys((await cls()).perfs)[0], lid = Object.keys((await cls()).letters)[0];
    ok((await A.locator("#list-perf tr button").allInnerTexts()).join() === "고치기,지우기" && (await A.getAttribute('#list-perf tr button:has-text("고치기")', "aria-label")) === "국어 독서 보고서 제출 고치기", "표의 줄마다 ‘고치기’와 ‘지우기’가 있다");
    await A.click('#list-perf tr:has-text("국어") button:has-text("고치기")');
    ok((await A.inputValue("#perf-subject")) === "국어" && (await A.inputValue("#perf-text")) === "독서 보고서 제출" && (await A.inputValue("#perf-date")) === ymd(2) && (await A.inputValue("#perf-period")) === ""
      && (await add("#form-perf")) === "고친 내용 저장" && await cancel("#form-perf") && (await A.locator("#list-perf tr.editing").count()) === 1 && await A.evaluate(() => document.getElementById("form-perf").classList.contains("editing") && document.activeElement.id === "perf-subject"),
      "수행평가 고치기: 그 줄이 넣는 칸에 채워지고 단추가 ‘고친 내용 저장’으로 바뀐다", [await A.inputValue("#perf-subject"), await add("#form-perf")]);
    await A.fill("#perf-text", "독서 보고서 초안"); await A.selectOption("#perf-period", "3"); await A.fill("#perf-date", ymd(5)); await submit(A, "#form-perf");
    c = await until(async () => { const x = await cls(); return x.perfs[pid] && x.perfs[pid].date === ymd(5) ? x : null; });
    ok(c && Object.keys(c.perfs).join() === pid && JSON.stringify(c.perfs[pid]) === JSON.stringify({ date: ymd(5), subject: "국어", text: "3교시 독서 보고서 초안" }), "같은 줄이 바뀐다 (새 줄이 생기지 않는다)", c && c.perfs);
    ok(await until(async () => (await text(A, "#perf-msg")).includes("고쳤습니다")) && (await add("#form-perf")) === "추가" && !(await cancel("#form-perf")) && (await A.locator("#list-perf tr.editing").count()) === 0
      && (await A.inputValue("#perf-subject")) === "" && (await A.inputValue("#perf-period")) === "" && (await text(A, "#list-perf")).includes("D-5"), "저장하면 넣는 칸이 처음 모양으로 돌아가고 표가 바뀐다", [await text(A, "#perf-msg"), await add("#form-perf")]);
    // 다시 고치기: 내용 앞의 "3교시"는 교시 칸으로 돌아온다. 취소하면 그대로다
    await A.click('#list-perf tr:has-text("국어") button:has-text("고치기")');
    ok((await A.inputValue("#perf-period")) === "3" && (await A.inputValue("#perf-text")) === "독서 보고서 초안", "내용 앞의 교시는 교시 칸으로 나뉘어 채워진다", [await A.inputValue("#perf-period"), await A.inputValue("#perf-text")]);
    await A.fill("#perf-text", "버릴 글"); await A.click("#form-perf .edit-cancel");
    ok((await add("#form-perf")) === "추가" && !(await cancel("#form-perf")) && (await A.inputValue("#perf-subject")) === "" && (await A.inputValue("#perf-text")) === "" && (await A.inputValue("#perf-period")) === "" && (await A.locator("#list-perf tr.editing").count()) === 0
      && (await cls()).perfs[pid].text === "3교시 독서 보고서 초안", "고치기 취소: 넣는 칸을 비우고 아무것도 바꾸지 않는다");
    // 고치는 중에도 지난 날짜로는 옮길 수 없다. 과목을 비우면 저장하지 않는다
    await A.click('#list-perf tr:has-text("국어") button:has-text("고치기")');
    await A.fill("#perf-date", ymd(-1)); await submit(A, "#form-perf");
    await sleep(400);
    ok((await cls()).perfs[pid].date === ymd(5) && (await add("#form-perf")) === "고친 내용 저장" && (await A.getAttribute("#perf-date", "min")) === ymd(0), "고칠 때도 지난 날짜로는 옮길 수 없다", (await cls()).perfs);
    await A.fill("#perf-text", "독서 보고서 제출"); await A.selectOption("#perf-period", ""); await A.fill("#perf-date", ymd(2)); await submit(A, "#form-perf");
    c = await until(async () => { const x = await cls(); return x.perfs[pid].date === ymd(2) ? x : null; });
    ok(c && JSON.stringify(c.perfs) === JSON.stringify({ [pid]: { date: ymd(2), subject: "국어", text: "독서 보고서 제출" } }), "교시를 빼고 처음대로 되돌릴 수 있다", c && c.perfs);
    await until(async () => (await add("#form-perf")) === "추가");
    // 이미 지난 날짜의 줄: 날짜를 그대로 둔 채 글만 고칠 수 있다
    await db("PUT", `v2/classes/${code}/perfs/past1`, { subject: "미술", text: "어제 낸 것", date: ymd(-1) });
    await wake(A); await until(async () => (await text(A, "#list-perf")).includes("미술"));
    await A.click('#list-perf tr:has-text("미술") button:has-text("고치기")');
    ok((await A.getAttribute("#perf-date", "min")) === ymd(-1) && (await A.inputValue("#perf-date")) === ymd(-1), "지난 날짜의 줄을 고칠 때는 날짜 칸이 그 날짜까지 열린다", await A.getAttribute("#perf-date", "min"));
    await A.fill("#perf-text", "어제 낸 것 (늦게 내도 됨)"); await submit(A, "#form-perf");
    ok(await until(async () => ((await cls()).perfs.past1 || {}).text === "어제 낸 것 (늦게 내도 됨)") && (await cls()).perfs.past1.date === ymd(-1), "지난 날짜는 그대로 둔 채 글만 고칠 수 있다", (await cls()).perfs);
    ok(await until(async () => (await A.getAttribute("#perf-date", "min")) === ymd(0)), "저장한 뒤 날짜 칸은 다시 오늘부터다", await A.getAttribute("#perf-date", "min"));
    // 고치는 사이에 다른 선생님이 지운 줄: 고치기를 거두고 적어 둔 것은 남긴다
    await A.click('#list-perf tr:has-text("미술") button:has-text("고치기")');
    await db("DELETE", `v2/classes/${code}/perfs/past1`);
    await wake(A);
    ok(await until(async () => (await add("#form-perf")) === "추가") && !(await cancel("#form-perf")) && (await A.inputValue("#perf-subject")) === "미술" && !(await text(A, "#list-perf")).includes("미술"), "고치던 줄이 그사이 지워지면 고치기를 거둔다 (적어 둔 것은 남는다)", await add("#form-perf"));
    await A.fill("#perf-subject", ""); await A.fill("#perf-text", ""); await A.fill("#perf-date", ymd(2));
    // 가정통신문
    await A.click('#list-letter tr:has-text("수학여행") button:has-text("고치기")');
    ok((await A.inputValue("#letter-text")) === "수학여행 참가 동의서" && (await A.inputValue("#letter-date")) === ymd(4) && (await add("#form-letter")) === "고친 내용 저장" && (await add("#form-perf")) === "추가", "가정통신문 고치기: 그 줄이 채워진다 (수행평가 칸은 그대로)");
    await A.fill("#letter-text", "수학여행 참가 동의서와 여권 사본"); await A.fill("#letter-date", ymd(6)); await submit(A, "#form-letter");
    c = await until(async () => { const x = await cls(); return x.letters[lid].date === ymd(6) ? x : null; });
    ok(c && JSON.stringify(c.letters) === JSON.stringify({ [lid]: { date: ymd(6), text: "수학여행 참가 동의서와 여권 사본" } }) && await until(async () => (await add("#form-letter")) === "추가"), "가정통신문도 같은 줄이 바뀐다", c && c.letters);
    await A.click('#list-letter tr:has-text("수학여행") button:has-text("고치기")');
    await A.fill("#letter-text", "수학여행 참가 동의서"); await A.fill("#letter-date", ymd(4)); await submit(A, "#form-letter");
    ok(await until(async () => JSON.stringify((await cls()).letters) === JSON.stringify({ [lid]: { date: ymd(4), text: "수학여행 참가 동의서" } })) && await until(async () => (await add("#form-letter")) === "추가"), "가정통신문을 처음대로 되돌렸다");
  }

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
  // 생일 고치기: 이름과 날짜를 같은 줄에서 바꾼다
  {
    const bid = find((await cls()).birthdays, (b) => b.name === "박지호")[0];
    await A.click('#list-bday tr:has-text("박지호") button:has-text("고치기")');
    ok((await A.inputValue("#bday-name")) === "박지호" && (await A.inputValue("#bday-month")) === "05" && (await A.inputValue("#bday-day")) === "21" && (await A.locator("#form-bday button:not([type=button])").textContent()) === "고친 내용 저장"
      && (await A.locator("#list-bday tr.editing").count()) === 1 && await A.isVisible("#tbl-bday"), "생일 고치기: 이름과 월·일이 채워진다");
    await A.fill("#bday-name", "박지후"); await A.selectOption("#bday-day", "22"); await submit(A, "#form-bday");
    ok(await until(async () => JSON.stringify((await cls()).birthdays[bid]) === JSON.stringify({ md: "05-22", name: "박지후" })) && values((await cls()).birthdays).length === 4
      && await until(async () => (await A.locator('#list-bday tr:has-text("박지후")').innerText()).includes("5월 22일")) && await A.isVisible("#tbl-bday"), "같은 줄의 이름과 날짜가 바뀌고, 목록은 펼친 채로 둔다", (await cls()).birthdays);
    await A.click('#list-bday tr:has-text("박지후") button:has-text("고치기")');
    await A.selectOption("#bday-month", "02"); await A.selectOption("#bday-day", "31"); await submit(A, "#form-bday");
    ok(await until(async () => (await text(A, "#bday-msg")).includes("2월에는 31일이 없습니다")) && (await cls()).birthdays[bid].md === "05-22", "고칠 때도 없는 날짜는 받지 않는다");
    await A.fill("#bday-name", "박지호"); await A.selectOption("#bday-month", "05"); await A.selectOption("#bday-day", "21"); await submit(A, "#form-bday");
    ok(await until(async () => JSON.stringify((await cls()).birthdays[bid]) === JSON.stringify({ md: "05-21", name: "박지호" })) && await until(async () => (await A.locator("#form-bday button:not([type=button])").textContent()) === "추가") && values((await cls()).birthdays).length === 4, "생일을 처음대로 되돌렸다");
    await until(async () => (await A.inputValue("#bday-name")) === "");
  }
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

  ok((await A.locator("#on-list input").count()) === 14 && (await A.locator("#on-list input:checked").count()) === 13
    && (await A.locator('#on-list input[data-on="play"], #on-list input[data-on="playhide"]').count()) === 0, "칸 켜고 끄기: 칸 14개 가운데 점심·저녁 함께 보기만 꺼져 있고, 미니 게임은 여기에 없다");
  ok((await text(A, "#on-list")).includes("조회 화면") && await A.isChecked('#on-list input[data-on="morning"]'), "조회 화면 칸이 있고 처음에는 켜져 있다");
  ok((await text(A, "#on-list")).includes("D-day (시험·방학·기념일)"), "D-day 칸의 이름은 ‘D-day (시험·방학·기념일)’다");
  ok((await A.locator("#play-list input").count()) === 2 && !(await A.isChecked('input[data-on="play"]')) && !(await A.isChecked('input[data-on="playhide"]'))
    && (await text(A, "#play-list")).includes("미니 게임 단추 보이기") && (await text(A, "#play-list")).includes("수업 시간에는 미니 게임 숨기기"),
    "미니 게임: 단추 보이기와 수업 시간에 숨기기 둘이 있고 처음에는 꺼져 있다", await text(A, "#play-list"));
  ok((await A.locator("#c-games").innerText()) === "", "미니 게임이 꺼져 있으면 항목 단추에 ‘켜짐’이 없다");
  // 미니 게임 칸은 켜야 보인다: 켜면 true 로 적고, 끄면 지운다
  await A.check('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === true), "미니 게임 칸을 켜면 on/play 가 true");
  ok(await until(async () => (await A.locator("#game-msg").innerText()).includes("저장했습니다")) && await sees(A, "#game-msg") && (await A.locator("#on-msg").innerText()) === "",
    "저장했다는 말은 누른 항목(미니 게임) 안에 나온다");
  // 시간대별 강조: 처음에는 켜져 있고, 끄면 false 로 적는다
  ok((await text(A, "#on-list")).includes("시간대별 강조 (아침에는 시간표와 공지, 점심 전에는 급식 판에 테두리)"), "칸 켜고 끄기에 ‘시간대별 강조’가 있다");
  await A.uncheck('input[data-on="focus"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/focus`)) === false), "시간대별 강조를 끄면 on/focus 가 false");
  await A.check('input[data-on="focus"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/focus`)) !== false), "다시 켜면 꺼 둔 표시가 없어진다", await db("GET", `v2/classes/${code}/on`));
  ok(await until(async () => (await A.locator("#c-games").innerText()) === "켜짐"), "켜면 항목 단추 옆에 ‘켜짐’이 붙는다");
  await until(async () => (await A.locator('input[data-on="play"]').count()) === 1 && (await A.isChecked('input[data-on="play"]')));
  await A.uncheck('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === null), "끄면 지운다");
  // 수업 시간에는 놀이 숨기기도 켜야 적힌다
  await A.check('input[data-on="playhide"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/playhide`)) === true), "수업 시간에 미니 게임 숨기기를 켜면 on/playhide 가 true");
  await until(async () => (await A.locator('input[data-on="playhide"]').count()) === 1 && (await A.isChecked('input[data-on="playhide"]')));
  await A.uncheck('input[data-on="playhide"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/playhide`)) === null), "수업 시간에 미니 게임 숨기기를 끄면 지운다");
  // 보일 미니 게임 고르기: 미니 게임 칸을 켜야 줄이 보인다. 뺀 것만 false 로 적고, 다시 넣으면 지운다
  ok(!(await A.isVisible("#game-box")), "미니 게임 칸이 꺼져 있으면 보일 미니 게임 줄이 없다");
  await A.check('input[data-on="play"]');
  ok(await until(async () => (await A.isVisible("#game-box")) && (await A.locator("#game-list input").count()) === 13 && (await A.locator("#game-list input:checked").count()) === 13),
    "미니 게임 칸을 켜면 13가지가 모두 체크된 채 보인다");
  ok((await A.locator("#on-list input").count()) === 14 && (await A.locator("#item-class-games input[data-on]").count()) === 15, "미니 게임 항목에는 칸 보이기·숨기기와 13가지만 있다");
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
  ok(await until(async () => (await text(A, "#game-msg")).includes("보안 규칙이 예전 것")) && await until(async () => A.isChecked('input[data-on="gCircle"]')) && (await db("GET", `v2/classes/${code}/on/gCircle`)) === null,
    "예전 규칙이 미니 게임 고르기를 거절하면 체크가 되돌아가고 규칙을 새로 붙여 넣으라고 알린다", await text(A, "#game-msg"));
  await A.unroute(/\/on\/gCircle\.json/, noGame);
  await A.uncheck('input[data-on="play"]');
  ok(await until(async () => (await db("GET", `v2/classes/${code}/on/play`)) === null && !(await A.isVisible("#game-box"))), "미니 게임 칸을 끄면 보일 미니 게임 줄도 사라진다");
  await until(async () => (await A.locator('input[data-on="play"]').count()) === 1 && !(await A.isChecked('input[data-on="play"]')));
  // 예전 보안 규칙(미니 게임 칸을 모름)이면 거절당한다. 비밀번호를 다시 묻지 않고(넣어도 저장되지 않으므로) 규칙을 새로 붙여 넣으라고 알린다
  const noPlay = (route) => route.request().method() === "PUT" ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue();
  await A.route(/\/on\/play\.json/, noPlay);
  await A.click('input[data-on="play"]');
  ok(await until(async () => (await text(A, "#game-msg")).includes("보안 규칙이 예전 것")) && await shown(A, "#view-main") && !(await A.isVisible("#view-password")),
    "예전 규칙이 미니 게임 칸을 거절하면 비밀번호가 아니라 규칙을 새로 붙여 넣으라고 알린다", await text(A, "#game-msg"));
  ok(await until(async () => !(await A.isChecked('input[data-on="play"]'))) && (await db("GET", `v2/classes/${code}/on/play`)) === null, "그때 미니 게임 칸은 꺼진 채로 보인다");
  await A.unroute(/\/on\/play\.json/, noPlay);
  // 칠판 테마: 고른 것 하나만 true, 칠판이면 모두 지운다. 시기별 테마는 끈 것만 false
  ok((await A.inputValue("#theme-base")) === "chalk" && (await A.isChecked("#theme-auto")), "테마는 칠판, 시기별 테마는 켜져 있다");
  await A.selectOption("#theme-base", "jogakbo");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeWalnut === true && !("themeNight" in o) && !("themeInk" in o) && !("themeAuto" in o); }), "조각보를 고르면 themeWalnut 만 true (저장하는 이름은 예전 그대로)");
  await until(async () => (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeWalnut" in o); }), "밤하늘로 바꾸면 조각보(themeWalnut)는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  // 스티커(밝은 테마)는 새 이름 없이 밤하늘·모눈종이의 이름을 함께 참으로 적는다(보안 규칙을 다시 붙여 넣지 않게)
  await A.selectOption("#theme-base", "sticker");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && o.themeInk === true && !("themeWalnut" in o); }), "스티커를 고르면 themeNight 와 themeInk 가 함께 true");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "sticker" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 스티커로 보인다 (밤하늘이나 모눈종이가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeInk" in o); }), "스티커에서 밤하늘로 바꾸면 themeInk 는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  // 크레파스(밝은 테마)도 조각보·모눈종이의 이름을 함께 참으로 적는다
  await A.selectOption("#theme-base", "crayon");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeWalnut === true && o.themeInk === true && !("themeNight" in o); }), "크레파스를 고르면 themeWalnut 과 themeInk 가 함께 true, 밤하늘은 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "crayon" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 크레파스로 보인다 (조각보나 모눈종이가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeInk" in o) && !("themeWalnut" in o); }), "크레파스에서 밤하늘로 바꾸면 themeWalnut 과 themeInk 는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  // 상자 고양이는 밤하늘·조각보·모눈종이의 이름 셋을, 하늘은 밤하늘·조각보의 이름 둘을 함께 참으로 적는다
  await A.selectOption("#theme-base", "catbox");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && o.themeWalnut === true && o.themeInk === true; }), "상자 고양이를 고르면 themeNight, themeWalnut, themeInk 가 함께 true");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "catbox" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 상자 고양이로 보인다 (스티커나 크레파스가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "haneul");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && o.themeWalnut === true && !("themeInk" in o); }), "하늘을 고르면 themeNight 와 themeWalnut 이 함께 true, themeInk 는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "haneul" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 하늘로 보인다 (밤하늘이나 조각보가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeInk" in o) && !("themeWalnut" in o); }), "하늘에서 밤하늘로 바꾸면 themeWalnut 은 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  // 도트 게임: 참으로 적는 조합(일곱 가지)은 다 썼으므로 themeInk 는 참, themeNight 는 거짓으로 적는다. 예전 화면을 가진 칠판은 모눈종이로 보인다
  ok((await A.locator('#theme-base option[value="pixel"]').count()) === 1 && (await A.locator('#theme-base option[value="pixel"]').innerText()).includes("도트 게임"), "테마 목록에 도트 게임이 있다");
  await A.selectOption("#theme-base", "pixel");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeInk === true && o.themeNight === false && !("themeWalnut" in o); }), "도트 게임을 고르면 themeInk 는 true, themeNight 는 false", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "pixel" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 도트 게임으로 보인다 (모눈종이가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "grid");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeInk === true && !("themeNight" in o) && !("themeWalnut" in o); }), "도트 게임에서 모눈종이로 바꾸면 themeNight 의 false 는 지워지고 themeInk 만 남는다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "grid" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 모눈종이로 보인다 (도트 게임이 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "pixel");
  await until(async () => (await A.inputValue("#theme-base")) === "pixel" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "jogakbo");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeWalnut === true && !("themeNight" in o) && !("themeInk" in o); }), "도트 게임에서 조각보로 바꾸면 themeInk 와 themeNight 는 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  await until(async () => (await A.inputValue("#theme-base")) === "jogakbo" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "pixel");
  await until(async () => (await A.inputValue("#theme-base")) === "pixel" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.selectOption("#theme-base", "night");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNight === true && !("themeInk" in o) && !("themeWalnut" in o); }), "도트 게임에서 밤하늘로 바꾸면 themeNight 가 true 가 되고 themeInk 는 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  await until(async () => (await A.inputValue("#theme-base")) === "night" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  await A.uncheck("#theme-auto");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeAuto === false && o.themeNight === true; }), "시기별 테마를 끄면 themeAuto 가 false, 고른 테마는 그대로");
  await A.check("#theme-auto");
  await A.selectOption("#theme-base", "xmas");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeXmas === true && !("themeNight" in o) && !("themeAuto" in o); }), "시기별 테마(크리스마스)를 고르면 themeXmas 만 true, 바탕 테마는 지워진다");
  await until(async () => (await A.inputValue("#theme-base")) === "xmas" && (await text(A, "#theme-msg")).includes("저장했습니다"));
  // 학교 축제(시기별)는 새 학기와 감사의 이름을 함께 참으로 적는다
  await A.selectOption("#theme-base", "fest");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSprout === true && o.themeThanks === true && !("themeXmas" in o); }), "학교 축제를 고르면 themeSprout 와 themeThanks 가 함께 true, 크리스마스는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "fest" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 학교 축제로 보인다 (새 학기나 감사가 아니다)", await A.inputValue("#theme-base"));
  // 학교 축제 낮(밝은 테마)은 새 학기와 벚꽃의 이름을 함께 참으로 적는다. 밤에서 낮으로 바꾸면 감사(themeThanks)는 지워진다
  await A.selectOption("#theme-base", "festday");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSprout === true && o.themeBlossom === true && !("themeThanks" in o); }), "학교 축제 낮을 고르면 themeSprout 와 themeBlossom 이 함께 true, themeThanks 는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "festday" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 학교 축제 낮으로 보인다 (새 학기나 벚꽃이 아니다)", await A.inputValue("#theme-base"));
  // 독도는 졸업과 크리스마스의 이름을 함께 참으로 적는다. 낮 축제에서 바꾸면 새 학기와 벚꽃은 지워진다
  await A.selectOption("#theme-base", "dokdo");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeGrad === true && o.themeXmas === true && !("themeSprout" in o) && !("themeBlossom" in o); }), "독도를 고르면 themeGrad 와 themeXmas 가 함께 true, 새 학기·벚꽃은 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "dokdo" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 독도로 보인다 (졸업이나 크리스마스가 아니다)", await A.inputValue("#theme-base"));
  // 호국보훈은 감사와 새해의 이름을 함께 참으로 적는다. 독도에서 바꾸면 졸업과 크리스마스는 지워진다
  await A.selectOption("#theme-base", "memorial");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeThanks === true && o.themeNewyear === true && !("themeGrad" in o) && !("themeXmas" in o); }), "호국보훈을 고르면 themeThanks 와 themeNewyear 가 함께 true, 졸업·크리스마스는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "memorial" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 호국보훈으로 보인다 (감사나 새해가 아니다)", await A.inputValue("#theme-base"));
  // 비 오는 날은 눈 오는 날과 크리스마스의 이름을 함께 참으로 적는다. 호국보훈에서 바꾸면 감사와 새해는 지워진다
  await A.selectOption("#theme-base", "rain");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSnow === true && o.themeXmas === true && !("themeThanks" in o) && !("themeNewyear" in o) && !("themeGrad" in o); }), "비 오는 날을 고르면 themeSnow 와 themeXmas 가 함께 true, 감사·새해는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "rain" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 비 오는 날로 보인다 (눈 오는 날이나 크리스마스가 아니다)", await A.inputValue("#theme-base"));
  // 여름은 벚꽃과 눈 오는 날의 이름을 함께 참으로 적는다. 비 오는 날에서 바꾸면 크리스마스는 지워진다
  await A.selectOption("#theme-base", "summer");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeBlossom === true && o.themeSnow === true && !("themeXmas" in o) && !("themeSprout" in o) && !("themeThanks" in o); }), "여름을 고르면 themeBlossom 과 themeSnow 가 함께 true, 크리스마스는 지워진다");
  ok(await until(async () => (await A.inputValue("#theme-base")) === "summer" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 여름으로 보인다 (벚꽃이나 눈 오는 날이 아니다)", await A.inputValue("#theme-base"));
  // 광복은 새해와 눈 오는 날의 이름을 함께 참으로 적는다. 여름에서 바꾸면 벚꽃은 지워진다
  await A.selectOption("#theme-base", "liberty");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeNewyear === true && o.themeSnow === true && !("themeBlossom" in o) && !("themeXmas" in o) && !("themeThanks" in o); }), "광복을 고르면 themeNewyear 와 themeSnow 가 함께 true, 벚꽃은 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "liberty" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 광복으로 보인다 (새해나 눈 오는 날이 아니다)", await A.inputValue("#theme-base"));
  // 한가위는 감사와 눈 오는 날의 이름을 함께 참으로 적는다. 광복에서 바꾸면 새해는 지워진다
  await A.selectOption("#theme-base", "hangawi");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeThanks === true && o.themeSnow === true && !("themeNewyear" in o) && !("themeBlossom" in o) && !("themeXmas" in o); }), "한가위를 고르면 themeThanks 와 themeSnow 가 함께 true, 새해는 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "hangawi" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 한가위로 보인다 (감사나 눈 오는 날이 아니다)", await A.inputValue("#theme-base"));
  // 한글날은 새 학기와 새해의 이름을 함께 참으로 적는다. 한가위에서 바꾸면 감사와 눈 오는 날은 지워진다
  await A.selectOption("#theme-base", "hangul");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSprout === true && o.themeNewyear === true && !("themeThanks" in o) && !("themeSnow" in o) && !("themeBlossom" in o) && !("themeXmas" in o); }), "한글날을 고르면 themeSprout 와 themeNewyear 가 함께 true, 감사와 눈 오는 날은 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "hangul" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 한글날로 보인다 (새 학기나 새해가 아니다)", await A.inputValue("#theme-base"));
  // 단풍은 벚꽃과 감사의 이름을 함께 참으로 적는다. 한글날에서 바꾸면 새 학기와 새해는 지워진다
  await A.selectOption("#theme-base", "maple");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeBlossom === true && o.themeThanks === true && !("themeSprout" in o) && !("themeNewyear" in o) && !("themeSnow" in o) && !("themeXmas" in o); }), "단풍을 고르면 themeBlossom 과 themeThanks 가 함께 true, 새 학기와 새해는 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "maple" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 단풍으로 보인다 (벚꽃이나 감사가 아니다)", await A.inputValue("#theme-base"));
  // 수능 응원은 졸업과 눈 오는 날의 이름을 함께 참으로 적는다. 단풍에서 바꾸면 벚꽃과 감사는 지워진다
  await A.selectOption("#theme-base", "suneung");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeGrad === true && o.themeSnow === true && !("themeBlossom" in o) && !("themeThanks" in o) && !("themeXmas" in o) && !("themeNewyear" in o) && !("themeSprout" in o); }), "수능 응원을 고르면 themeGrad 와 themeSnow 가 함께 true, 벚꽃과 감사는 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "suneung" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 수능 응원으로 보인다 (졸업이나 눈 오는 날이 아니다)", await A.inputValue("#theme-base"));
  // 시험기간은 졸업과 새해의 이름을 함께 참으로 적는다. 수능 응원에서 바꾸면 눈 오는 날은 지워진다
  await A.selectOption("#theme-base", "exam");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeGrad === true && o.themeNewyear === true && !("themeSnow" in o) && !("themeBlossom" in o) && !("themeThanks" in o) && !("themeXmas" in o) && !("themeSprout" in o); }), "시험기간을 고르면 themeGrad 와 themeNewyear 가 함께 true, 눈 오는 날은 지워진다", JSON.stringify(await db("GET", `v2/classes/${code}/on`)));
  ok(await until(async () => (await A.inputValue("#theme-base")) === "exam" && (await text(A, "#theme-msg")).includes("저장했습니다")), "다시 읽어도 시험기간으로 보인다 (졸업이나 새해가 아니다)", await A.inputValue("#theme-base"));
  await A.selectOption("#theme-base", "snow");
  ok(await until(async () => { const o = (await db("GET", `v2/classes/${code}/on`)) || {}; return o.themeSnow === true && !("themeXmas" in o) && !("themeGrad" in o) && !("themeNewyear" in o) && !("themeSprout" in o) && !("themeThanks" in o) && !("themeBlossom" in o); }), "눈 오는 날로 바꾸면 themeSnow 만 남는다 (시험기간의 themeGrad·themeNewyear, 수능 응원의 themeGrad, 여름의 themeBlossom, 비 오는 날의 themeXmas 도 지워진다)");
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
  ok(!(await A.isChecked('input[data-on="mealboth"]')), "점심·저녁 함께 보기는 따로 켜지 않으면 꺼져 있다 (한 끼씩 보인다)");
  await A.check('input[data-on="mealboth"]');
  ok(await until(async () => ((await cls()).on || {}).mealboth === true), "점심·저녁 함께 보기 켜기: mealboth 를 true 로 적는다");
  await until(async () => (await A.locator('input[data-on="mealboth"]').count()) === 1 && (await A.isChecked('input[data-on="mealboth"]')));
  await A.uncheck('input[data-on="mealboth"]');
  await until(async () => (await cls()).on === undefined);
  ok(!(await A.locator('#on-list input[data-on="sched"]').count()) && (await A.locator('#on-list input[data-on="photo"]').count()) === 1, "학사일정 칸은 없고 앨범 사진 칸이 있다");
  await A.uncheck('input[data-on="meal"]');
  ok(await until(async () => ((await cls()).on || {}).meal === false), "칸 끄기: false 로 적는다");
  await until(async () => (await A.locator('input[data-on="meal"]').count()) === 1 && !(await A.isChecked('input[data-on="meal"]')));
  ok(await until(async () => (await A.locator("#on-msg").innerText()).includes("저장했습니다")) && await sees(A, "#on-msg"), "칸을 끈 뒤 저장했다는 말은 칸 켜고 끄기 항목 안에 나온다");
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
  ok((await isAt(A, "school", "day")) === true && await sees(A, "#btn-goto-mock") && await sees(A, "#day-msg"), "그 말은 ‘단축수업·모의고사 날’ 안에 나오고, 모의고사 시간표를 여는 단추가 생긴다", await isAt(A, "school", "day"));
  await A.click("#btn-goto-mock");
  ok((await isAt(A, "school", "mock")) === true && await sees(A, "#mock-note"), "그 단추를 누르면 ‘모의고사 시간표’가 열리고 예시라고 알려 준다", await isAt(A, "school", "mock"));
  await A.fill('#list-mock tr:first-child input[aria-label="1째 줄 과목"]', ""); await A.click("#btn-mock");
  ok(await until(async () => (await text(A, "#mock-msg")).includes("1째 줄의 과목")) && !((await school()).bells || {}).mock, "과목이 빈 줄이 있으면 저장하지 않는다");
  await A.fill('#list-mock tr:first-child input[aria-label="1째 줄 과목"]', "국어"); await A.click("#btn-mock");
  let s = await until(async () => { const x = await school(); return x.bells && x.bells.mock ? x : null; });
  ok(s && s.bells.mock.items.length === 6 && s.bells.mock.items[0].sub === "국어" && s.bells.mock.items[2].rest === true && s.bells.mock.items[2].no === "" && !("rest" in s.bells.mock.items[0]) && s.bells.mock.clean === "16:40" && s.bells.mock.closingEnd === "17:00",
    "모의고사 시간표: 줄 6개, 점심은 쉬는 시간", s && s.bells.mock);
  ok(await until(async () => !(await A.isVisible("#mock-note"))), "저장하면 예시 안내가 사라진다");
  await submit(A, "#form-day");
  ok(await until(async () => JSON.stringify((await school()).day) === JSON.stringify({ date: ymd(0), mode: "mock" })), "오늘을 모의고사 일과로 정한다");
  ok(!(await sees(A, "#btn-goto-mock")), "정해지면 모의고사 시간표를 여는 단추는 사라진다");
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
  await allRow.locator('button:has-text("지우기")').click();
  ok(await until(async () => values((await school()).afterAll).length === 1), "전체 휴강 지우기");
  await A.selectOption("#after-kind", "one");
  ok((await A.getAttribute("#after-name", "placeholder")) === "휴강인 강좌 이름" && await A.evaluate(() => document.getElementById("after-name").required), "강좌 하나만으로 되돌리면 원래 칸");
  // 기간으로 넣기: 끝나는 날까지 고르면 그 사이 날마다 하나씩 들어가고(자료 모양은 하루짜리와 같다), 표에는 한 줄로 묶인다
  {
    const md = (n) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getMonth() + 1}/${d.getDate()}(${"일월화수목금토"[d.getDay()]})`; };
    const offs = async (name) => values((await school()).afterOff).filter((a) => a.name === name).map((a) => a.date).sort();
    const rows = (name) => A.locator("#list-after tr", { hasText: name });
    ok((await A.inputValue("#after-end")) === "" && (await A.getAttribute("#after-end", "min")) === ymd(0) && !(await A.evaluate(() => document.getElementById("after-end").required)), "끝나는 날은 비어 있고, 비워 둬도 된다");
    await A.fill("#after-date", ymd(1)); await A.fill("#after-end", ymd(4)); await A.fill("#after-name", "바둑"); await submit(A, "#form-after");
    ok(await until(async () => (await offs("바둑")).join() === [1, 2, 3, 4].map(ymd).join()), "기간으로 넣으면 그 사이 날마다 들어간다", await offs("바둑"));
    ok(await until(async () => (await text(A, "#after-msg")).includes("4일을 추가했습니다")) && (await A.inputValue("#after-end")) === "" && (await A.inputValue("#after-name")) === "", "몇 날을 넣었는지 알리고, 끝나는 날과 이름 칸을 비운다", await text(A, "#after-msg"));
    ok(await until(async () => await rows("바둑").count() === 1 && (await rows("바둑").innerText()).replace(/\s+/g, " ").includes(`${md(1)} ~ ${md(4)}`)), "표에는 한 줄로 묶여 기간으로 보인다", await text(A, "#list-after"));
    ok(values((await school()).afterOff).every((a) => Object.keys(a).sort().join() === "date,name"), "기간으로 넣은 것도 날짜와 이름뿐이다 (예전 앱과 칠판이 그대로 읽는다)");
    // 겹치는 기간: 이미 있는 날은 건너뛰고 새 날만 넣는다. 이어지면 같은 줄로 묶인다
    await A.fill("#after-date", ymd(3)); await A.fill("#after-end", ymd(6)); await A.fill("#after-name", "바둑"); await submit(A, "#form-after");
    ok(await until(async () => (await offs("바둑")).join() === [1, 2, 3, 4, 5, 6].map(ymd).join()) && await until(async () => (await text(A, "#after-msg")).includes("2일을 추가했습니다. 이미 있던 2일은 그대로 두었습니다")), "겹치는 날은 건너뛰고 새 날만 넣는다", await text(A, "#after-msg"));
    ok(await until(async () => await rows("바둑").count() === 1 && (await rows("바둑").innerText()).replace(/\s+/g, " ").includes(`${md(1)} ~ ${md(6)}`)), "이어진 날은 한 줄로 늘어난다", await text(A, "#list-after"));
    await A.fill("#after-date", ymd(2)); await A.fill("#after-end", ymd(3)); await A.fill("#after-name", "바둑"); await submit(A, "#form-after");
    ok(await until(async () => (await text(A, "#after-msg")).includes("이미 모두 들어 있습니다")) && (await offs("바둑")).length === 6, "모두 들어 있는 기간은 넣지 않는다");
    await A.fill("#after-date", ymd(0)); await A.fill("#after-end", ""); await A.fill("#after-name", "영어 회화"); await submit(A, "#form-after");
    ok(await until(async () => (await text(A, "#after-msg")).includes("그날 그 강좌는 이미 들어 있습니다")) && (await offs("영어 회화")).length === 1, "같은 날 같은 강좌는 두 번 넣지 않는다");
    await A.fill("#after-date", ymd(5)); await A.fill("#after-end", ymd(4)); await A.fill("#after-name", "서예"); await submit(A, "#form-after");
    ok(await until(async () => (await text(A, "#after-msg")).includes("끝나는 날이 시작하는 날보다 앞")) && (await offs("서예")).length === 0, "끝나는 날이 앞이면 넣지 않는다");
    await A.fill("#after-date", ymd(1)); await A.fill("#after-end", ymd(40)); await submit(A, "#form-after");
    ok(await until(async () => (await text(A, "#after-msg")).includes("한 번에 31일까지")) && (await offs("서예")).length === 0, "너무 긴 기간은 넣지 않는다");
    await A.fill("#after-end", ymd(31)); await submit(A, "#form-after");
    ok(await until(async () => (await offs("서예")).length === 31) && await until(async () => await rows("서예").count() === 1), "31일까지는 한 번에 들어간다");
    // 하루 떨어진 것은 따로, 지우면 묶인 날이 모두 지워진다
    await A.fill("#after-date", ymd(8)); await A.fill("#after-end", ""); await A.fill("#after-name", "바둑"); await submit(A, "#form-after");
    ok(await until(async () => await rows("바둑").count() === 2) && (await offs("바둑")).length === 7, "하루 건너뛴 날은 다른 줄이다", await text(A, "#list-after"));
    await rows("바둑").first().locator('button:has-text("지우기")').click();
    ok(await until(async () => (await offs("바둑")).join() === ymd(8)) && await until(async () => await rows("바둑").count() === 1), "기간 줄을 지우면 그 기간의 날이 모두 지워진다", await offs("바둑"));
    await rows("바둑").locator('button:has-text("지우기")').click();
    await rows("서예").locator('button:has-text("지우기")').click();
    ok(await until(async () => values((await school()).afterOff).length === 1), "기간으로 넣은 것을 모두 지웠다", (await school()).afterOff);
    // 전체 휴강도 기간으로: 이미 전체 휴강인 날은 건너뛴다
    await A.selectOption("#after-kind", "all");
    await A.fill("#after-date", ymd(1)); await A.fill("#after-end", ymd(5)); await A.fill("#after-name", ""); await submit(A, "#form-after");
    s = await until(async () => { const x = await school(); return values(x.afterAll).length === 5 ? x : null; });
    ok(s && values(s.afterAll).map((a) => a.date).sort().join() === [1, 2, 3, 4, 5].map(ymd).join() && values(s.afterAll).filter((a) => a.keep).length === 1 && await until(async () => (await text(A, "#after-msg")).includes("4일을 추가했습니다. 이미 있던 1일")),
      "전체 휴강을 기간으로 넣는다 (이미 넣은 날은 그대로)", s && s.afterAll);
    // 하는 강좌가 다른 날(2일 뒤)이 사이에 끼어 있어 줄이 셋으로 나뉜다: 1일 뒤 / 2일 뒤(하는 강좌) / 3~5일 뒤
    const plain = A.locator("#list-after tr").filter({ has: A.locator('td.text:text-is("전체 휴강")') });
    ok(await until(async () => await plain.count() === 2) && (await plain.last().innerText()).replace(/\s+/g, " ").includes(`${md(3)} ~ ${md(5)}`), "글이 다른 날은 묶지 않는다", await text(A, "#list-after"));
    await plain.last().locator('button:has-text("지우기")').click();
    ok(await until(async () => values((await school()).afterAll).length === 2), "전체 휴강 기간 지우기");
    await plain.first().locator('button:has-text("지우기")').click();
    ok(await until(async () => values((await school()).afterAll).length === 1), "전체 휴강을 처음대로 되돌렸다");
    await A.selectOption("#after-kind", "one");
  }
  await A.fill("#event-name", "기말고사"); await A.fill("#event-date", ymd(9)); await submit(A, "#form-event");
  s = await until(async () => { const x = await school(); return values(x.events).length === 1 ? x : null; });
  ok(s && JSON.stringify(values(s.events)[0]) === JSON.stringify({ date: ymd(9), name: "기말고사" }) && await until(async () => (await text(A, "#list-event")).includes("D-9")), "시험 D-day", s && s.events);

  // 고치기: 방과후 휴강(하루, 기간, 전체 휴강)과 시험·방학 날짜
  console.log("방과후 휴강·시험 날짜 고치기");
  {
    const add = (form) => A.locator(`${form} button:not([type=button])`).textContent();
    const offs = async (name) => values((await school()).afterOff).filter((a) => a.name === name).map((a) => a.date).sort();
    const rows = (name) => A.locator("#list-after tr", { hasText: name });
    const before = JSON.stringify([values((await school()).afterOff), values((await school()).afterAll), (await school()).events]);
    // 하루짜리를 기간으로 늘리고 이름도 바꾼다
    await A.click("#sub-school-after");
    await rows("영어 회화").locator('button:has-text("고치기")').click();
    ok((await A.inputValue("#after-kind")) === "one" && (await A.inputValue("#after-name")) === "영어 회화" && (await A.inputValue("#after-date")) === ymd(0) && (await A.inputValue("#after-end")) === "" && (await add("#form-after")) === "고친 내용 저장"
      && (await A.locator("#list-after tr.editing").count()) === 1, "방과후 휴강 고치기: 그 줄이 넣는 칸에 채워진다");
    await A.fill("#after-name", "영어 회화반"); await A.fill("#after-end", ymd(2)); await submit(A, "#form-after");
    ok(await until(async () => (await offs("영어 회화반")).join() === [0, 1, 2].map(ymd).join()) && (await offs("영어 회화")).length === 0 && values((await school()).afterOff).length === 3
      && await until(async () => (await text(A, "#after-msg")).includes("고쳤습니다")) && await until(async () => (await add("#form-after")) === "추가") && await until(async () => await rows("영어 회화반").count() === 1),
      "하루짜리를 기간으로 늘리고 이름을 바꾼다 (예전 날은 지워지고 새 날이 들어간다)", (await school()).afterOff);
    ok(values((await school()).afterOff).every((a) => Object.keys(a).sort().join() === "date,name"), "고친 것도 날짜와 이름뿐이다");
    // 기간 줄을 고치면 끝나는 날이 채워진다. 전체 휴강으로 바꿀 수도 있다
    await rows("영어 회화반").locator('button:has-text("고치기")').click();
    ok((await A.inputValue("#after-date")) === ymd(0) && (await A.inputValue("#after-end")) === ymd(2) && (await A.inputValue("#after-name")) === "영어 회화반", "기간 줄을 고칠 때는 시작과 끝이 모두 채워진다");
    await A.selectOption("#after-kind", "all"); await A.fill("#after-date", ymd(6)); await A.fill("#after-end", ymd(7)); await A.fill("#after-name", "코딩 기초"); await submit(A, "#form-after");
    s = await until(async () => { const x = await school(); return values(x.afterAll).length === 3 ? x : null; });
    ok(s && !s.afterOff && values(s.afterAll).filter((a) => a.keep === "코딩 기초").map((a) => a.date).sort().join() === [6, 7].map(ymd).join(), "강좌 휴강을 전체 휴강으로 바꿔 고칠 수 있다 (예전 줄은 지워진다)", s);
    // 전체 휴강 줄을 강좌 하나의 하루짜리로 되돌린다
    await A.locator("#list-after tr", { hasText: "하는 강좌: 코딩 기초" }).locator('button:has-text("고치기")').click();
    ok((await A.inputValue("#after-kind")) === "all" && (await A.inputValue("#after-name")) === "코딩 기초" && (await A.inputValue("#after-date")) === ymd(6) && (await A.inputValue("#after-end")) === ymd(7)
      && (await A.getAttribute("#after-name", "placeholder")).includes("그래도 하는 강좌"), "전체 휴강 줄을 고칠 때는 ‘전체 휴강’과 하는 강좌가 채워진다");
    await A.selectOption("#after-kind", "one"); await A.fill("#after-date", ymd(0)); await A.fill("#after-end", ""); await A.fill("#after-name", "영어 회화"); await submit(A, "#form-after");
    ok(await until(async () => (await offs("영어 회화")).join() === ymd(0) && values((await school()).afterAll).length === 1) && await until(async () => (await add("#form-after")) === "추가"), "처음대로 되돌렸다 (강좌 하나, 오늘 하루)", [(await school()).afterOff, (await school()).afterAll]);
    // 취소: 넣는 칸을 비우고 ‘강좌 하나만’으로 돌려놓는다
    await A.locator("#list-after tr", { hasText: "하는 강좌: 수학 심화" }).locator('button:has-text("고치기")').click();
    await A.click("#form-after .edit-cancel");
    ok((await A.inputValue("#after-kind")) === "one" && (await A.inputValue("#after-name")) === "" && (await add("#form-after")) === "추가" && (await A.getAttribute("#after-name", "placeholder")) === "휴강인 강좌 이름" && (await A.locator("#list-after tr.editing").count()) === 0,
      "고치기 취소: 넣는 칸을 비우고 ‘강좌 하나만’으로 돌려놓는다");
    // 시험·방학 날짜
    const eid = Object.keys((await school()).events)[0];
    await A.click('#list-event tr:has-text("기말고사") button:has-text("고치기")');
    ok((await A.inputValue("#event-name")) === "기말고사" && (await A.inputValue("#event-date")) === ymd(9) && (await add("#form-event")) === "고친 내용 저장", "시험·방학 날짜 고치기: 그 줄이 채워진다");
    await A.fill("#event-name", "2학기 기말고사"); await A.fill("#event-date", ymd(12)); await submit(A, "#form-event");
    ok(await until(async () => JSON.stringify((await school()).events) === JSON.stringify({ [eid]: { date: ymd(12), name: "2학기 기말고사" } })) && await until(async () => (await text(A, "#list-event")).includes("D-12")) && await until(async () => (await add("#form-event")) === "추가"),
      "같은 줄의 이름과 날짜가 바뀐다", (await school()).events);
    await A.click('#list-event tr:has-text("기말고사") button:has-text("고치기")');
    await A.fill("#event-name", "기말고사"); await A.fill("#event-date", ymd(9)); await submit(A, "#form-event");
    ok(await until(async () => JSON.stringify((await school()).events) === JSON.stringify({ [eid]: { date: ymd(9), name: "기말고사" } })) && await until(async () => (await add("#form-event")) === "추가"), "시험 날짜를 처음대로 되돌렸다");
    await A.fill("#after-date", ymd(0));
    ok(JSON.stringify([values((await school()).afterOff), values((await school()).afterAll), (await school()).events]) === before, "고치기 시험 뒤의 자료는 시험 앞과 같다", [(await school()).afterOff, (await school()).afterAll]);
  }

  await A.click("#sub-school-bells");
  ok((await isAt(A, "school", "bells")) === true && await sees(A, "#tbl-bells") && (await A.locator("#tab-school details").count()) === 0, "수업 시각은 접어 둔 칸이 아니라 항목으로 열린다", await isAt(A, "school", "bells"));
  ok((await A.inputValue('[data-bell="normal-1교시 시작"]')) === "08:40" && (await A.inputValue('[data-bell="short-수업 시간"]')) === "40", "수업 시각: 저장한 것이 없으면 기본값이 채워져 있다");
  await A.fill('[data-bell="normal-수업 시간"]', "5"); await A.click("#btn-bells");
  ok(await until(async () => (await text(A, "#bells-msg")).includes("10분에서 120분")) && (await text(A, "#bells-msg")).startsWith("평소 칸의") && !((await school()).bells || {}).normal, "수업 시간 5분은 저장하지 않고, 어느 칸(평소)인지 알려 준다", await text(A, "#bells-msg"));
  await A.fill('[data-bell="normal-수업 시간"]', "50"); await A.fill('[data-bell="normal-1교시 시작"]', "08:50");
  await A.click("#btn-bell-add");
  ok((await A.inputValue('[data-bell="normal-8교시 시작"]')) === "16:20" && (await A.inputValue('[data-bell="normal-1교시 시작"]')) === "08:50", "교시 추가: 8교시가 생기고 고치던 값은 그대로다");
  await A.click("#btn-bells");
  s = await until(async () => { const x = await school(); return x.bells && x.bells.normal ? x : null; });
  ok(s && s.bells.normal.starts.length === 8 && s.bells.normal.starts[0] === "08:50" && s.bells.normal.classMin === 50 && s.bells.normal.clean === "16:10" && s.bells.short.starts.length === 8 && s.bells.short.classMin === 40 && s.bells.mock.items.length === 6,
    "수업 시각 저장: 평소와 단축수업이 들어가고 모의고사 시간표는 그대로다", s && s.bells);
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
  ok(await until(async () => (await text(A, "#board-status")) === "칠판 켜짐 · 앱 2.2"), "반을 바꾸면 그 반의 칠판 상태가 나온다", await text(A, "#board-status"));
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
  await A.fill("#text", "오늘 6교시 뒤 전체 조회");
  ok(await A.locator("#send-ask").isHidden() && await A.locator("#btn-send-cancel").isHidden(), "누르기 전에는 묻는 줄이 없다");
  await A.click("#btn-send");
  ok(await A.isVisible("#send-ask") && (await text(A, "#send-ask")) === "모든 반 2개 반 칠판에 긴급 공지로 바로 뜹니다. 반마다 알림음이 울립니다. 맞으면 한 번 더 눌러 주세요." && (await text(A, "#btn-send")) === "정말 보내기"
    && await A.isVisible("#btn-send-cancel") && !(await both("오늘 6교시 뒤 전체 조회")).some(Boolean), "두 반 넘게 보낼 때는 한 번 더 묻고, 아직 보내지 않는다", await text(A, "#send-ask"));
  await A.click("#btn-send-cancel");
  ok(await A.locator("#send-ask").isHidden() && (await text(A, "#btn-send")) === "모든 반에 긴급으로 보내기" && (await A.inputValue("#text")) === "오늘 6교시 뒤 전체 조회", "취소하면 묻던 줄이 사라지고 쓴 내용은 그대로다");
  await A.click("#btn-send");
  await A.uncheck("#urgent");
  ok(await A.locator("#send-ask").isHidden() && (await text(A, "#btn-send")) === "모든 반에 보내기", "묻는 사이에 공지를 고치면 처음부터 다시 묻는다");
  await A.check("#urgent");
  await A.click("#btn-send"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")) === "모든 반(2개)에 보냈습니다.") && await A.locator("#send-ask").isHidden(), "한 번 더 누르면 모든 반에 보내고 알려 준다", await text(A, "#msg"));
  let [ga, gb] = await until(async () => { const r = await both("오늘 6교시 뒤 전체 조회"); return r[0] && r[1] ? r : null; }) || [];
  ok(ga && gb && ga[0] === gb[0] && ga[1].all === true && gb[1].all === true && ga[1].urgent === true && typeof ga[1].bannerSec === "number" && ga[1].bannerSec === gb[1].bannerSec && ga[1].expireAt === gb[1].expireAt && typeof gb[1].createdAt === "number",
    "모든 반에 같은 번호, 같은 내용으로 들어간다", [ga, gb]);
  ok((await A.inputValue("#to")) === "one" && !(await A.isChecked("#urgent")), "보낸 뒤 받는 반과 긴급은 처음으로 돌아간다");
  ok(await until(async () => (await text(A, "#list-active")).includes("긴급 모든 반 오늘 6교시 뒤 전체 조회")), "목록에 모든 반 공지로 표시된다");
  // 모든 반 긴급 공지의 확인: 몇 반이 눌렀는지와 아직인 반
  const seenRow = 'tr.notice:has-text("전체 조회")';
  ok((await board(`v2/seen/${code}/${ga[0]}`, { ".sv": "timestamp" })) === 200, "한 반의 칠판이 확인을 쓴다");
  await wake(A);
  ok(await until(async () => (await text(A, seenRow)).includes("확인 1/2반")) && (await text(A, `${seenRow} .wait`)) === "아직: 1학년 4반", "모든 반 긴급 공지는 몇 반이 확인했는지와 아직인 반이 보인다", await text(A, seenRow));
  ok((await board(`v2/seen/${code2}/${ga[0]}`, { ".sv": "timestamp" })) === 200, "다른 반의 칠판도 확인을 쓴다");
  await wake(A);
  ok(await until(async () => (await text(A, seenRow)).includes("확인 2/2반")) && (await A.locator(`${seenRow} .wait`).count()) === 0, "모든 반이 확인하면 아직인 반 줄이 없다", await text(A, seenRow));
  // 모든 반 공지 고치기: 받은 반 모두에서 함께 바뀌고, 받는 반은 바꿀 수 없다. 확인 기록과 전달 확인은 그대로 남는다
  {
    const seenBefore = JSON.stringify(await db("GET", "v2/seen"));
    await A.click('#list-active tr.notice:has-text("전체 조회") button:has-text("고치기")');
    ok(await A.isDisabled("#to") && (await A.inputValue("#to")) === "all" && (await A.locator("#to-note").textContent()).includes("받는 반은 바꿀 수 없습니다") && (await A.locator("#to-note").textContent()).includes("모든 반")
      && await A.isChecked("#urgent") && (await A.locator("#btn-send").textContent()) === "고친 내용 저장" && await A.locator("#send-ask").isHidden(), "모든 반 공지를 고칠 때 받는 반은 잠겨 있다", await A.locator("#to-note").textContent());
    await A.fill("#text", "오늘 7교시 뒤 전체 조회"); await A.click("#btn-send");
    const [ea, eb] = await until(async () => { const r = await both("오늘 7교시 뒤 전체 조회"); return r[0] && r[1] ? r : null; }) || [];
    ok(ea && eb && ea[0] === ga[0] && eb[0] === ga[0] && ea[1].showAt === ga[1].showAt && eb[1].showAt === gb[1].showAt && ea[1].expireAt === ga[1].expireAt && ea[1].all === true && eb[1].all === true && ea[1].urgent === true && ea[1].bannerSec === ga[1].bannerSec
      && ea[1].createdAt === ga[1].createdAt, "한 번 눌러(다시 묻지 않고) 받은 반 모두에서 같은 공지가 바뀐다", [ea, eb]);
    ok(await until(async () => (await A.locator("#sent-msg").innerText()) === "모든 반(2개 반)에서 고쳤습니다.") && JSON.stringify(await db("GET", "v2/seen")) === seenBefore && await until(async () => (await text(A, seenRow)).includes("확인 2/2반")),
      "모든 반에서 고쳤다고 알려 주고, 칠판의 확인 기록은 그대로 남는다", await A.locator("#sent-msg").innerText());
    ok(!(await A.isDisabled("#to")) && (await A.inputValue("#to")) === "one", "저장한 뒤 받는 반은 다시 고를 수 있다");
    await A.click('#list-active tr.notice:has-text("전체 조회") button:has-text("고치기")');
    await A.fill("#text", "오늘 6교시 뒤 전체 조회"); await A.click("#btn-send");
    await until(async () => { const r = await both("오늘 6교시 뒤 전체 조회"); return r[0] && r[1]; });
    await until(async () => (await A.locator("#h-compose").textContent()) === "공지 쓰기");
  }
  await A.click('tr.notice:has-text("전체 조회") button:has-text("내리기")');
  ok(await until(async () => { const [a, b] = await both("오늘 6교시 뒤 전체 조회"); return a && b && Math.abs(a[1].expireAt - Date.now()) < 5000 && Math.abs(b[1].expireAt - Date.now()) < 5000; }), "모든 반 공지를 내리면 모든 반에서 내려간다");
  ok(await until(async () => (await A.locator("#sent-msg").innerText()) === "모든 반에서 내렸습니다.") && await sees(A, "#sent-msg"), "모든 반에서 내렸다고 그 자리(보낸 공지)에서 알려 준다");
  await A.click('#list-past tr.notice:has-text("전체 조회") button:has-text("다시 쓰기")');
  ok((await A.inputValue("#to")) === "all" && (await A.inputValue("#text")) === "오늘 6교시 뒤 전체 조회", "다시 쓰기는 받는 반도 모든 반으로 둔다");
  await A.fill("#text", "");
  await A.click('#list-past tr.notice:has-text("전체 조회") button:has-text("지우기")');
  ok(await until(async () => { const [a, b] = await both("오늘 6교시 뒤 전체 조회"); return !a && !b; }), "모든 반 공지를 지우면 모든 반에서 지워진다");
  ok(await until(async () => { const x = (await db("GET", "v2/seen")) || {}; return !(x[code] || {})[ga[0]] && !(x[code2] || {})[ga[0]]; }), "지우면 확인 기록도 모든 반에서 함께 지워진다", await db("GET", "v2/seen"));
  // 모든 반에 보낼 때도 QR 링크가 내용 뒤에 붙어 간다
  await A.uncheck("#urgent"); await A.selectOption("#to", "all"); await A.fill("#text", "전교생 설문"); await A.fill("#n-link", "https://example.com/all"); await A.click("#btn-send"); await A.click("#btn-send");
  [ga, gb] = await until(async () => { const r = await both("전교생 설문 https://example.com/all"); return r[0] && r[1] ? r : null; }) || [];
  ok(ga && gb && ga[0] === gb[0] && ga[1].all === true && gb[1].all === true && await until(async () => (await A.inputValue("#n-link")) === ""), "모든 반에 보낼 때도 ‘내용 + 빈칸 + 주소’가 모든 반에 같은 번호로 들어가고, QR 링크 칸이 비워진다", [ga, gb]);
  ok(await until(async () => (await text(A, '#list-active tr.notice:has-text("전교생 설문") td.text')).replace(/\s+/g, " ") === "모든 반 전교생 설문 QR"), "모든 반 공지도 목록에서는 주소 대신 QR 표시로 보인다", await text(A, '#list-active tr.notice:has-text("전교생 설문") td.text').catch(() => ""));
  await A.click('tr.notice:has-text("전교생 설문") button:has-text("내리기")');
  await A.click('#list-past tr.notice:has-text("전교생 설문") button:has-text("다시 쓰기")');
  ok((await A.inputValue("#to")) === "all" && (await A.inputValue("#text")) === "전교생 설문" && (await A.inputValue("#n-link")) === "https://example.com/all", "모든 반 공지 다시 쓰기: 받는 반, 내용, QR 링크가 나뉘어 들어간다", [await A.inputValue("#text"), await A.inputValue("#n-link")]);
  await A.fill("#text", ""); await A.fill("#n-link", ""); await A.selectOption("#to", "one");
  await A.click('#list-past tr.notice:has-text("전교생 설문") button:has-text("지우기")');
  await until(async () => { const [a, b] = await both("전교생 설문 https://example.com/all"); return !a && !b; });
  // 한 반에서 먼저 지운 뒤 다른 반에서 내려도, 지운 반에 조각이 생기지 않고 내리기가 된다
  await A.selectOption("#to", "all"); await A.fill("#text", "한 반에서 먼저 지운 공지"); await A.click("#btn-send"); await A.click("#btn-send");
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
  ok(await until(async () => (await text(A, "#msg")) === "2·3학년(1개 반)에 보냈습니다."), "학년 묶음에 보냈다고 알려 준다 (받는 반이 하나뿐이면 다시 묻지 않는다)", await text(A, "#msg"));
  let g = await until(async () => { const r = await in3("2학년 강당으로"); return r[2] ? r : null; });
  ok(g && !g[0] && !g[1] && g[2][1].all === true && g[2][1].to === "2·3학년", "보고 있는 반이 묶음에 없으면 그 묶음의 반에만 간다", g);
  // 예전 보안 규칙(받는 반 이름을 모름)이면 이름 없이 다시 보낸다
  const oldRules = (route) => { const r = route.request(); return r.method() === "PATCH" && (r.postData() || "").includes('"to"') ? route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }) : route.continue(); };
  await A.route(/\/v2\.json/, oldRules);
  await A.selectOption("#to", "g13"); await A.fill("#text", "예전 규칙에서 보낸 공지"); await A.click("#btn-send"); await A.click("#btn-send");
  ok(await until(async () => (await text(A, "#msg")) === "1·3학년(2개 반)에 보냈습니다."), "예전 보안 규칙이어도 학년 묶음에 보내진다", await text(A, "#msg"));
  await A.unroute(/\/v2\.json/, oldRules);
  g = await until(async () => { const r = await in3("예전 규칙에서 보낸 공지"); return r[0] && r[1] ? r : null; });
  ok(g && !g[2] && g[0][1].all === true && !("to" in g[0][1]) && !(await A.isVisible("#top-error")), "그때는 받는 반 이름 없이 들어간다", g);
  await A.click('tr.notice:has-text("예전 규칙에서") button:has-text("내리기")');
  await A.click('#list-past tr.notice:has-text("예전 규칙에서") button:has-text("지우기")');
  await until(async () => (await in3("예전 규칙에서 보낸 공지")).every((x) => !x));
  await A.selectOption("#to", "g12"); await A.fill("#text", "1·2학년 자습 안내"); await A.click("#btn-send");
  ok((await text(A, "#send-ask")) === "1·2학년 3개 반 칠판에 바로 뜹니다. 맞으면 한 번 더 눌러 주세요.", "긴급이 아니면 알림음 이야기는 하지 않는다", await text(A, "#send-ask"));
  await A.click("#btn-send");
  g = await until(async () => { const r = await in3("1·2학년 자습 안내"); return r.every(Boolean) ? r : null; });
  ok(g && g[0][0] === g[2][0] && g.every((x) => x[1].to === "1·2학년" && x[1].all === true), "1·2학년 묶음: 세 반에 같은 번호로 들어간다", g);
  ok(await until(async () => (await text(A, "#list-active")).includes("1·2학년 1·2학년 자습 안내")), "목록에 받는 학년이 보인다");
  await A.click('tr.notice:has-text("자습 안내") button:has-text("내리기")');
  ok(await until(async () => (await A.locator("#sent-msg").innerText()) === "1·2학년에서 내렸습니다.") && await until(async () => (await in3("1·2학년 자습 안내")).every((x) => x && Math.abs(x[1].expireAt - Date.now()) < 5000)), "학년 묶음 공지를 내리면 그 반들에서 함께 내린다");
  await A.click('#list-past tr.notice:has-text("자습 안내") button:has-text("다시 쓰기")');
  ok((await A.inputValue("#to")) === "g12", "다시 쓰기는 받는 학년도 그대로 둔다");
  await A.fill("#text", ""); await A.selectOption("#to", "one");
  await A.click('#list-past tr.notice:has-text("자습 안내") button:has-text("지우기")');
  ok(await until(async () => (await in3("1·2학년 자습 안내")).every((x) => !x)), "학년 묶음 공지를 지우면 그 반들에서 함께 지워진다");
  await A.selectOption("#to", "g2"); await A.fill("#text", "2학년 설문"); await A.fill("#n-link", "example.com/g2"); await A.click("#btn-send");
  g = await until(async () => { const r = await in3("2학년 설문 https://example.com/g2"); return r[2] ? r : null; });
  ok(g && !g[0] && !g[1] && g[2][1].all === true && g[2][1].to === "2학년", "학년 묶음에 보낼 때도 QR 링크가 내용 뒤에 붙어 간다", g);
  await A.selectOption("#to", "one");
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

  // 백업: 반 자료와 학교 공통 자료를 파일 하나로 내려받는다 (사진과 포스터 그림은 빼고)
  console.log("백업");
  const today0 = ymd(0);
  await db("PATCH", "v2", {
    [`classes/${code2}/birthdays/bk1`]: { name: "백업생", md: "03-02" }, [`classes/${code2}/zones`]: "교실: 1모둠", [`classes/${code2}/on/meal`]: false,
    [`classes/${code2}/perfs/bkp`]: { subject: "국어", text: "백업 수행", date: ymd(5) }, [`classes/${code2}/perfs/bkold`]: { subject: "수학", text: "지난 수행", date: ymd(-2) },
    [`classes/${code2}/letters/bkl`]: { text: "백업 가통", date: ymd(4) },
  });
  await A.click("#sub-admin-backup");
  ok(await A.isVisible("#btn-backup") && await A.locator("#restore-box").isHidden() && (await text(A, "#item-admin-backup")).includes("학생 이름과 생일이 들어 있으니"), "관리 > 백업: 내려받기 단추와 주의 글이 있고, 되돌리기 칸은 파일을 골라야 나온다");
  const [dl] = await Promise.all([A.waitForEvent("download"), A.click("#btn-backup")]);
  const backupFile = JSON.parse(fs.readFileSync(await dl.path(), "utf8")), backupText = JSON.stringify(backupFile);
  ok(dl.suggestedFilename() === `알림판-백업-${today0}.json` && backupFile.kind === "classboard-backup" && backupFile.version === 1 && Math.abs(backupFile.at - Date.now()) < 60_000
    && Object.keys(backupFile.classes).sort().join() === [code, code2].sort().join() && backupFile.index[code2] === "1학년 4반" && backupFile.classes[code2].birthdays.bk1.name === "백업생"
    && backupFile.school && typeof backupFile.school === "object" && !backupText.includes("data:image") && !("passHash" in backupFile) && !backupText.includes(hash(PW1)),
    "백업 파일: 반 목록, 반 자료, 학교 공통 자료가 들어 있고 사진·포스터 그림과 비밀번호는 없다", [dl.suggestedFilename(), Object.keys(backupFile)]);
  ok(await until(async () => (await text(A, "#backup-msg")) === "내려받았습니다 (반 2개)."), "내려받았다고 알려 준다", await text(A, "#backup-msg"));
  // 다른 파일은 받지 않는다
  await A.setInputFiles("#restore-file", { name: "아무거나.json", mimeType: "application/json", buffer: Buffer.from('{"hello":1}') });
  ok(await until(async () => (await text(A, "#restore-msg")).includes("알림판 백업 파일이 아닙니다")) && await A.locator("#restore-box").isHidden(), "백업 파일이 아니면 받지 않고 알려 준다", await text(A, "#restore-msg"));
  await A.setInputFiles("#restore-file", { name: "깨진.json", mimeType: "application/json", buffer: Buffer.from("{not json") });
  ok(await until(async () => (await text(A, "#restore-msg")).includes("알림판 백업 파일이 아닙니다")) && await A.locator("#restore-box").isHidden(), "깨진 파일도 받지 않는다");
  // 백업 뒤에 바뀐 것을 되돌린다
  await db("PATCH", "v2", {
    [`classes/${code2}/birthdays`]: { other: { name: "나중생", md: "05-05" } }, [`classes/${code2}/zones`]: null, [`classes/${code2}/on/meal`]: true,
    [`classes/${code2}/perfs`]: { later: { subject: "영어", text: "나중 수행", date: ymd(6) } }, [`classes/${code2}/letters`]: null,
    [`classes/${code2}/notices/keepme`]: { text: "백업 뒤에 보낸 공지", urgent: false, showAt: Date.now() - 1000, expireAt: endOfDay(0), createdAt: Date.now() },
    "school/events": { later: { name: "나중 넣은 날", date: ymd(9) } },
  });
  await A.setInputFiles("#restore-file", { name: dl.suggestedFilename(), mimeType: "application/json", buffer: Buffer.from(backupText) });
  ok(await until(async () => await A.isVisible("#restore-box")) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}에 받은 백업 \(반 2개\)$/.test(await text(A, "#restore-info")) && (await text(A, "#restore-msg")) === ""
    && (await A.locator("#restore-class option").allInnerTexts()).join() === "1학년 3반,1학년 4반" && await A.locator("#restore-ask").isHidden() && await A.locator("#btn-restore-go").isHidden(),
    "백업 파일을 고르면 받은 때와 반 목록이 나온다", [await text(A, "#restore-info"), await A.locator("#restore-class option").allInnerTexts()]);
  await A.selectOption("#restore-class", code2); await A.click("#btn-restore-class");
  ok((await text(A, "#restore-ask")) === "1학년 4반의 생일 1명, 청소 구역, 칸 설정, 수행평가 1건, 가정통신문 1건이 백업 때 것으로 바뀝니다. 그 뒤에 넣은 것은 사라집니다."
    && await A.isVisible("#btn-restore-go") && ((await db("GET", `v2/classes/${code2}/birthdays`)) || {}).other, "되돌리기는 무엇이 바뀌는지 알리고 한 번 더 묻는다 (지난 수행평가는 세지 않는다)", await text(A, "#restore-ask"));
  await A.click("#btn-restore-cancel");
  ok(await A.locator("#restore-ask").isHidden() && ((await db("GET", `v2/classes/${code2}/birthdays`)) || {}).other, "취소하면 그대로 둔다");
  await A.click("#btn-restore-class"); await A.click("#btn-restore-go");
  ok(await until(async () => (await text(A, "#restore-msg")) === "되돌렸습니다 (1학년 4반)."), "되돌렸다고 알려 준다", await text(A, "#restore-msg"));
  let rk = await db("GET", `v2/classes/${code2}`);
  ok(rk.birthdays.bk1 && !rk.birthdays.other && rk.zones === "교실: 1모둠" && rk.on.meal === false && rk.perfs.bkp && !rk.perfs.later && !rk.perfs.bkold && rk.letters.bkl
    && rk.notices.keepme && rk.name === "1학년 4반", "반 되돌리기: 생일·청소 구역·칸 설정·다가오는 수행평가·가정통신문이 백업 때 것으로, 공지와 반 이름은 그대로", rk);
  ok(((await db("GET", "v2/school/events")) || {}).later, "반만 되돌리면 학교 공통 자료는 건드리지 않는다");
  await A.click("#btn-restore-school");
  ok((await text(A, "#restore-ask")).startsWith("학교 공통 자료(") && await A.isVisible("#btn-restore-go"), "학교 공통 되돌리기도 한 번 더 묻는다", await text(A, "#restore-ask"));
  await A.click("#btn-restore-go");
  ok(await until(async () => (await text(A, "#restore-msg")) === "학교 공통 자료를 되돌렸습니다.") && JSON.stringify((await db("GET", "v2/school/events")) || null) === JSON.stringify(backupFile.school.events || null)
    && (await db("GET", `v2/classes/${code2}/notices/keepme`)), "학교 공통 되돌리기: 백업 때 것으로 바뀌고 반 자료는 그대로", await db("GET", "v2/school/events"));
  await db("DELETE", `v2/classes/${code2}/notices/keepme`);
  await A.click("#sub-admin-classes");

  await A.click(`tr[data-code="${code2}"] button`);
  ok((await text(A, `tr[data-code="${code2}"]`)).includes("정말 지우기") && Object.keys(await db("GET", "v2/index")).length === 2, "반 지우기는 한 번 더 묻는다");
  await A.click(`tr[data-code="${code2}"] button:has-text("취소")`);
  ok(!(await text(A, `tr[data-code="${code2}"]`)).includes("정말 지우기"), "취소하면 그대로 둔다");
  await db("PATCH", "v2", { [`photos/${code2}/gone-photo`]: { data: "data:image/jpeg;base64,/9j/" }, [`classes/${code2}/photoList/gone-photo`]: { w: 1, h: 1, at: 1 }, [`seen/${code2}/gone-seen`]: 1 });
  await A.click(`tr[data-code="${code2}"] button`); await A.click(`tr[data-code="${code2}"] button:has-text("정말 지우기")`);
  ok(await until(async () => { const x = await db("GET", "v2"); return !x.index[code2] && !x.classes[code2] && !(x.presence || {})[code2] && !(x.acks || {})[code2] && !(x.seen || {})[code2] && !(x.photos || {})[code2] && x.classes[code]; }), "반 지우기: 반 자료, 반 목록, 칠판 신호, 전달 확인, 사진이 모두 지워진다");
  // 지운 반을 백업 파일에서 되살린다 (같은 반 코드로. 칠판 앱의 반 코드를 다시 넣지 않아도 된다)
  await A.click("#sub-admin-backup");
  ok(await until(async () => (await A.locator("#restore-class option").allInnerTexts()).join() === "1학년 3반,1학년 4반 (지금은 없는 반)"), "지워진 반은 되돌릴 반 목록에 ‘지금은 없는 반’으로 나온다", await A.locator("#restore-class option").allInnerTexts());
  await A.selectOption("#restore-class", code2); await A.click("#btn-restore-class");
  ok((await text(A, "#restore-ask")).endsWith("지워진 반이라 같은 반 코드로 다시 만듭니다."), "지워진 반을 되돌릴 때는 다시 만든다고 알린다", await text(A, "#restore-ask"));
  await A.click("#btn-restore-go");
  ok(await until(async () => (await text(A, "#restore-msg")) === "되돌렸습니다 (1학년 4반).") && await until(async () => { const x = await db("GET", "v2"); return x.index[code2] === "1학년 4반" && x.classes[code2] && x.classes[code2].name === "1학년 4반" && x.classes[code2].birthdays.bk1 && !x.classes[code2].notices; })
    && await until(async () => (await A.locator("#class-select option").count()) === 2), "지운 반 되살리기: 반 목록과 반 자료가 같은 코드로 돌아온다 (공지는 되돌리지 않는다)", await db("GET", `v2/classes/${code2}`));
  await db("PATCH", "v2", { [`index/${code2}`]: null, [`classes/${code2}`]: null });
  await wake(A); await until(async () => (await A.locator("#class-select option").count()) === 1);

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
  ok(Object.keys(kept).every((k) => /^classboard\.v2\.(code|pw|rt|tab|sub|more|by)$/.test(k)) && kept["classboard.v2.pw"] === hash(PW2) && kept["classboard.v2.rt"] && !JSON.stringify(kept).includes(PW2),
    "기기에는 갱신 토큰과 비밀번호의 sha256 값만 남는다", Object.keys(kept));
  await B.click("#tabbtn-admin"); await B.click("#sub-admin-device");
  ok((await text(B, "#btn-leave")) === "로그아웃" && (await text(B, "#item-admin-device")).includes("다음에 열 때 비밀번호를 다시 묻습니다"), "관리 > 로그아웃: 단추 이름이 ‘로그아웃’이고, 다음에 비밀번호를 다시 묻는다고 적혀 있다", await text(B, "#item-admin-device"));
  await B.click("#btn-leave");
  ok(await shown(B, "#view-password") && await until(async () => Object.keys(await db("GET", "v2/auth/members")).join() === uidA), "로그아웃: 등록이 지워지고 비밀번호를 묻는다");
  await B.reload();
  ok(await shown(B, "#view-password"), "나간 뒤 다시 열면 비밀번호를 묻는다");

  // 마지막에 보던 탭과 항목은 기기에 남는다: 주소 뒤에 아무것도 없이 다시 열어도 거기가 열린다
  await A.click("#tabbtn-class"); await A.click("#sub-class-theme"); await A.click("#tabbtn-school"); await A.click("#sub-school-bells");
  await A.goto(`${BASE}/?emu`);
  ok(await shown(A, "#view-main") && (await isAt(A, "school", "bells")) === true, "주소 뒤 없이 다시 열면 마지막에 보던 탭과 항목(학교 공통 > 수업 시각)이 열린다", await isAt(A, "school", "bells"));
  await A.click("#tabbtn-class");
  ok((await isAt(A, "class", "theme")) === true && JSON.parse(await A.evaluate(() => localStorage.getItem("classboard.v2.sub"))).class === "theme", "다시 연 뒤에도 탭마다 보던 항목(우리 반 > 테마)을 기억한다", await isAt(A, "class", "theme"));
  await A.goto(`${BASE}/?emu#notice/letter`);
  ok(await until(async () => (await isAt(A, "notice", "letter")) === true), "주소 뒤에 적힌 곳(#notice/letter)이 기억보다 먼저다", await isAt(A, "notice", "letter"));
  // 예전 ‘일정’ 탭: 그때의 주소(즐겨찾기)와 기기에 남은 기억은 공지 탭의 같은 항목으로 간다
  await A.goto(`${BASE}/?emu#plan/perf`);
  ok(await until(async () => (await isAt(A, "notice", "perf")) === true) && await sees(A, "#form-perf"), "예전 주소 #plan/perf 는 ‘공지 > 수행평가’로 가고 주소 뒤도 #notice/perf 로 고쳐진다", await isAt(A, "notice", "perf"));
  await A.goto(`${BASE}/?emu#plan/letter`);
  ok(await until(async () => (await isAt(A, "notice", "letter")) === true) && await sees(A, "#form-letter"), "예전 주소 #plan/letter 는 ‘공지 > 가정통신문’으로 간다", await isAt(A, "notice", "letter"));
  await A.goto(`${BASE}/?emu#plan`);
  ok(await until(async () => (await isAt(A, "notice", "perf")) === true), "예전 주소 #plan (항목 없이)은 ‘공지 > 수행평가’로 간다", await isAt(A, "notice", "perf"));
  {
    const F = await ctxA.newPage(); watch(F, "예전 주소로 새로 열기");
    await F.goto(`${BASE}/?emu#plan/letter`);
    ok(await shown(F, "#view-main") && (await isAt(F, "notice", "letter")) === true, "예전 주소 #plan/letter 를 즐겨찾기로 새로 열어도 ‘공지 > 가정통신문’이 열린다", await isAt(F, "notice", "letter"));
    await F.evaluate(() => { localStorage.setItem("classboard.v2.tab", "plan"); localStorage.setItem("classboard.v2.sub", JSON.stringify({ notice: "sent", plan: "letter", class: "theme", school: "bells", admin: "classes" })); });
    await F.goto(`${BASE}/?emu`);
    ok(await shown(F, "#view-main") && (await isAt(F, "notice", "letter")) === true && (await F.evaluate(() => localStorage.getItem("classboard.v2.tab"))) === "notice",
      "예전에 ‘일정 > 가정통신문’을 보다 닫은 기기는 ‘공지 > 가정통신문’에서 열리고, 기억도 공지 탭으로 바뀐다", await isAt(F, "notice", "letter"));
    await F.evaluate(() => { localStorage.setItem("classboard.v2.tab", "plan"); localStorage.setItem("classboard.v2.sub", "{}"); });
    await F.goto(`${BASE}/?emu`);
    ok(await shown(F, "#view-main") && (await isAt(F, "notice", "perf")) === true, "예전 기억에 항목이 없으면 ‘공지 > 수행평가’에서 열린다", await isAt(F, "notice", "perf"));
    await F.close();
  }

  // ------------------------------------------------------------ 열 때 지난 것 치우기
  console.log("지난 것 치우기");
  const old = Date.now() - 8 * 86_400_000;
  await db("PATCH", "v2", {
    "posters/oldposter1": { data: "data:image/jpeg;base64,/9j/", until: old }, "posterList/oldposter1": old,
    "posters/keepposter1": { data: "data:image/jpeg;base64,/9j/", until: Date.now() - 86_400_000 }, "posterList/keepposter1": Date.now() - 86_400_000,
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
  ok(await until(async () => (await db("GET", "v2/posters/oldposter1")) === null && (await db("GET", "v2/posterList/oldposter1")) === null)
    && (await db("GET", "v2/posters/keepposter1/until")) && (await db("GET", "v2/posterList/keepposter1")), "7일 넘게 지난 포스터 그림은 지우고, 어제 내린 것은 둔다");
  await db("DELETE", "v2/posters/keepposter1"); await db("DELETE", "v2/posterList/keepposter1");
  v2 = v2 || await db("GET", "v2");
  ok(v2.classes[code].notices.keep1 && v2.classes[code].letters.keep2 && values(v2.classes[code].perfs).length === 1 && values(v2.school.afterOff).length === 1 && values(v2.school.afterAll).length === 1 && values(v2.school.events).length === 1, "남아야 할 것은 남는다");

  // ------------------------------------------------------------ 기기 시계가 틀릴 때
  // 새 보안 규칙을 아직 붙여 넣지 않은 학교: 확인 기록(v2/seen)을 읽지 못한다. 그때는 보내는 사람 칸을 숨기고 예전처럼 보낸다
  console.log("예전 보안 규칙 (확인 기록을 읽지 못할 때)");
  {
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
    await ctx.addInitScript(() => { try { localStorage.setItem("classboard.v2.by", "사회쌤"); } catch (e) { /* 없음 */ } }); // 다른 학교에서 쓰던 기억
    const O = await ctx.newPage();
    O.on("pageerror", (e) => problems.push(`예전 규칙: ${e}`));
    await O.route(/\/v2\/seen\.json/, (route) => route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"Permission denied"}' }));
    await O.goto(`${BASE}/?emu`); await O.waitForSelector("#view-password:not([hidden])"); await enter(O, PW2); await O.waitForSelector("#view-main:not([hidden])");
    ok(await O.locator("#by-chips").isHidden() && await O.locator("#by-label").isHidden() && !(await O.isVisible("#top-error")), "확인 기록을 읽지 못하면 ‘보내는 사람’ 칸이 없고, 오류 안내도 뜨지 않는다");
    // 처음 연 기기: 공지 쓰기에는 내용, 날짜·교시만 보이고 긴급·포스터·QR 링크·마감일·띄우는·내리는 때는 "더 넣기"에 접혀 있다
    await O.click("#tabbtn-notice");
    const pressed = () => O.$$eval("[data-more]", (bs) => bs.map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`).join(","));
    ok(await O.isVisible("#text") && await O.isVisible("#n-date") && await O.isVisible("#n-period") && !(await O.isVisible("#urgent")) && !(await O.isVisible("#btn-poster"))
      && !(await O.isVisible("#n-link")) && !(await O.isVisible("#due")) && !(await O.isVisible("#when")) && !(await O.isVisible("#until"))
      && (await pressed()) === "긴급,포스터,QR 링크,마감일,띄우는·내리는 때", "처음에는 공지 쓰기가 짧다: 나머지는 ‘더 넣기’에 접혀 있다", await pressed());
    await O.click('[data-more="urgent"]');
    ok(await O.isVisible("#urgent") && (await pressed()) === "긴급*,포스터,QR 링크,마감일,띄우는·내리는 때" && await O.evaluate(() => localStorage.getItem("classboard.v2.more") === "urgent"),
      "‘긴급’을 누르면 긴급 칸이 펼쳐지고, 펼친 것을 이 기기에 기억한다", await pressed());
    await O.fill("#text", "예전 규칙 학교의 긴급 공지"); await O.check("#urgent"); await O.click("#btn-send");
    const no = await until(async () => find(await notices(), (n) => n.text === "예전 규칙 학교의 긴급 공지"));
    ok(no && !("by" in no[1]) && no[1].urgent === true, "그때는 보내는 사람 없이 예전 모양으로 보낸다", no && no[1]);
    ok(await until(async () => await O.isVisible("#urgent") && !(await O.isChecked("#urgent"))), "보낸 뒤에도 펼친 칸은 그대로 두고, 넣은 것만 처음으로 돌린다");
    await O.click('[data-more="urgent"]');
    ok(!(await O.isVisible("#urgent")) && await O.evaluate(() => localStorage.getItem("classboard.v2.more") === null), "다시 누르면 접히고 기억도 지운다");
    await db("PUT", `v2/seen/${code}/${no[0]}`, Date.now());
    await db("PUT", `v2/acks/${code}/${no[0]}`, Date.now());
    await O.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    ok(await until(async () => ((await O.locator(`tr[data-id="${no[0]}"]`).textContent()) || "").includes("전달됨")) && !((await O.locator(`tr[data-id="${no[0]}"]`).textContent()) || "").includes("확인"), "확인 표시 없이 ‘전달됨’까지만 보인다");
    await db("PATCH", "v2", { [`classes/${code}/notices/${no[0]}`]: null, [`acks/${code}/${no[0]}`]: null, [`seen/${code}/${no[0]}`]: null });
    await ctx.close();
  }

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
    await K.click("#sub-notice-perf");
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
    ok((await text(D, "#n-active")) === "(4건)" && (await text(D, "#board-status")) === "칠판 켜짐 · 앱 2.9" && (await text(D, "#list-active")).includes("전달됨"), `${name}: 예시 공지와 칠판 상태가 보인다`);
    await D.fill("#text", "예시로 보낸 공지"); await D.click("#btn-send");
    ok(await until(async () => (await text(D, "#list-active")).includes("예시로 보낸 공지")), `${name}: 공지 보내기`);
    await D.click('#list-active tr:has-text("예시로 보낸 공지") button:has-text("내리기")');
    ok(await until(async () => !(await text(D, "#list-active")).includes("예시로 보낸 공지")), `${name}: 공지 내리기`);
    await D.click("#sub-notice-perf"); await D.fill("#perf-subject", "과학"); await D.fill("#perf-date", ymd(1)); await submit(D, "#form-perf");
    ok(await until(async () => (await text(D, "#list-perf")).includes("과학")), `${name}: 수행평가 추가`);
    await D.click("#tabbtn-class"); await D.uncheck('input[data-on="meal"]');
    ok(await until(async () => (await text(D, "#on-msg")).includes("저장했습니다")) && !(await D.isChecked('input[data-on="meal"]')), `${name}: 칸 끄기`);
    await D.check('input[data-on="play"]');
    ok(await until(async () => (await sees(D, "#game-box")) && (await D.locator("#game-list input:checked").count()) === 13), `${name}: 미니 게임 켜기`);
    await D.uncheck('input[data-on="play"]');
    await D.click("#tabbtn-school"); await D.fill("#after-name", "바둑"); await submit(D, "#form-after");
    ok(await until(async () => (await text(D, "#list-after")).includes("바둑")), `${name}: 방과후 휴강 추가`);
    await D.click("#btn-mock"); await D.selectOption("#day-mode", "mock"); await submit(D, "#form-day");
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
    ok(await shown(D, "#view-password"), `${name}: 로그아웃`);
    await enter(D, "아무거나");
    ok(await shown(D, "#view-main"), `${name}: 아무 글자나 넣으면 다시 들어간다`);
    await D.reload();
    ok(await shown(D, "#view-main") && (await text(D, "#n-active")) === "(4건)" , `${name}: 다시 열면 처음 예시로 돌아온다`);
    await ctx.close();
  }

  // ------------------------------------------------------------ 탭 안의 항목 고르기
  console.log("항목 고르기");
  {
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1000, height: 900 } });
    const N = await ctx.newPage(); watch(N, "항목 고르기");
    await N.goto(`${BASE}/?demo`); await shown(N, "#view-main");
    const tree = await N.evaluate(() => Object.fromEntries([...document.querySelectorAll('[role="tabpanel"]')].map((p) => [p.id.slice(4),
      [...p.querySelectorAll(".subnav [data-sub]")].map((b) => [b.dataset.sub.split("/")[1], b.firstChild.textContent.trim()])])));
    ok(JSON.stringify(tree) === JSON.stringify(TREE), "탭마다 항목 단추가 정한 차례와 이름으로 있다", tree);
    const made = await N.evaluate(() => [...document.querySelectorAll("[data-sub]")].every((b) => { const [t, i] = b.dataset.sub.split("/"); return b.id === `sub-${t}-${i}` && b.tagName === "BUTTON" && b.closest("nav.subnav") && document.getElementById(`item-${t}-${i}`); })
      && [...document.querySelectorAll(".item")].length === document.querySelectorAll("[data-sub]").length);
    ok(made, "항목 단추는 모두 nav 안의 button 이고, 단추마다 내용(item-탭-항목)이 하나씩 있다");
    const heads = await N.evaluate((places) => places.map(([t, it, label]) => {
      const item = document.getElementById(`item-${t}-${it}`), h = item.querySelector(":scope > h2:first-child"), nav = item.closest('[role="tabpanel"]').querySelector(".subnav");
      const named = item.getAttribute("aria-label") || (document.getElementById(item.getAttribute("aria-labelledby")) || {}).textContent;
      return h && h.firstChild.textContent.trim() === label && named === label && nav.getAttribute("aria-label") ? null : [t, it, h && h.firstChild.textContent.trim(), named];
    }).filter(Boolean), PLACES);
    ok(heads.length === 0, "항목마다 맨 위 제목과 읽어 주는 이름(aria)이 항목 단추의 이름과 같다 (19곳)", heads);
    const oldNames = await N.evaluate(() => { const all = document.getElementById("view-main").textContent; return ["일과 바꾸기", "일과표", "보일 칸", "반 정보", "반 관리", "이 기기에서 나가기", "공지 보내기"].filter((w) => all.includes(w)); });
    ok(oldNames.length === 0 && (await N.locator("#tabbtn-plan, #tab-plan, [id*='-plan-'], [data-sub^='plan/']").count()) === 0, "예전 항목 이름과 ‘일정’ 탭의 흔적이 화면 어디에도 남아 있지 않다", oldNames);
    ok((await isAt(N, "notice", "send")) === true, "처음 열면 ‘공지 > 공지 쓰기’가 열려 있다", await isAt(N, "notice", "send"));
    for (const t of TAB_NAMES) {
      await N.click(`#tabbtn-${t}`);
      const got = await isAt(N, t, TREE[t][0][0]);
      ok(got === true, `‘${await text(N, `#tabbtn-${t}`)}’ 탭을 처음 누르면 첫 항목(${TREE[t][0][1]})만 보인다`, got);
    }
    const wrong = [];
    for (const t of TAB_NAMES) {
      await N.click(`#tabbtn-${t}`);
      for (const [it] of TREE[t]) { await N.click(`#sub-${t}-${it}`); const got = await isAt(N, t, it); if (got !== true) wrong.push([t, it, got]); }
    }
    ok(wrong.length === 0, "항목 단추를 누르면 그 항목 하나만 보이고 나머지는 숨는다. 고른 단추(aria-current)와 주소 뒤(#탭/항목)도 따라 바뀐다 (19곳)", wrong);

    // 탭마다 마지막에 본 항목을 기억한다
    await N.click("#tabbtn-class"); await N.click("#sub-class-theme"); await N.click("#tabbtn-school"); await N.click("#sub-school-bells");
    await N.click("#tabbtn-class");
    ok((await isAt(N, "class", "theme")) === true, "다른 탭에 다녀와도 그 탭에서 보던 항목(우리 반 > 테마)이 열린다", await isAt(N, "class", "theme"));
    await N.click("#tabbtn-school");
    ok((await isAt(N, "school", "bells")) === true, "학교 공통도 보던 항목(수업 시각)이 열린다", await isAt(N, "school", "bells"));
    // 뒤로·앞으로 가기
    await N.goBack();
    ok(await until(async () => (await isAt(N, "class", "theme")) === true), "뒤로 가면 바로 앞에 보던 곳(우리 반 > 테마)이 열린다", await isAt(N, "class", "theme"));
    await N.goBack();
    ok(await until(async () => (await isAt(N, "school", "bells")) === true), "한 번 더 뒤로 가면 그 앞(학교 공통 > 수업 시각)", await isAt(N, "school", "bells"));
    await N.goForward();
    ok(await until(async () => (await isAt(N, "class", "theme")) === true), "앞으로 가면 다시 우리 반 > 테마", await isAt(N, "class", "theme"));
    // 새로 고침, 주소를 직접 고친 때
    await N.reload(); await shown(N, "#view-main");
    ok((await isAt(N, "class", "theme")) === true, "새로 고쳐도 주소 뒤에 적힌 곳(우리 반 > 테마)이 열린다", await isAt(N, "class", "theme"));
    await N.goto(`${BASE}/?demo#school/mock`);
    ok(await until(async () => (await isAt(N, "school", "mock")) === true), "주소 뒤를 #school/mock 으로 고치면 그곳이 열린다", await isAt(N, "school", "mock"));
    await N.goto(`${BASE}/?demo#class`);
    ok(await until(async () => (await isAt(N, "class", "theme")) === true), "탭만 적으면(#class) 그 탭에서 보던 항목이 열리고 주소 뒤가 채워진다", await isAt(N, "class", "theme"));
    await N.goto(`${BASE}/?demo#nope/x`);
    ok(await until(async () => (await isAt(N, "class", "theme")) === true), "없는 곳(#nope/x)을 적으면 보던 곳에 그대로 있고 주소 뒤를 되돌린다", await isAt(N, "class", "theme"));
    {
      const F = await ctx.newPage(); watch(F, "항목 고르기(주소로 열기)");
      await F.goto(`${BASE}/?demo#school/bells`); await shown(F, "#view-main");
      ok((await isAt(F, "school", "bells")) === true && await sees(F, "#tbl-bells"), "#school/bells 를 붙인 주소(즐겨찾기)로 열면 바로 수업 시각이 열린다", await isAt(F, "school", "bells"));
      await F.close();
      const G = await ctx.newPage(); watch(G, "항목 고르기(없는 주소로 열기)");
      await G.goto(`${BASE}/?demo#zzz/none`); await shown(G, "#view-main");
      ok((await isAt(G, "notice", "send")) === true, "없는 곳을 붙인 주소로 열면 공지 > 공지 쓰기가 열리고 주소 뒤도 고쳐진다", await isAt(G, "notice", "send"));
      await G.close();
    }

    // 개수: 항목 단추 옆의 숫자는 제목 옆 개수와 같고, 넣으면 바로 바뀐다
    const digits = async (sel) => (/\d+/.exec(await N.locator(sel).innerText()) || [""])[0];
    const pairs = [];
    for (const [c, n] of [["#c-active", "#n-active"], ["#c-perf", "#n-perf"], ["#c-letter", "#n-letter"], ["#c-bday", "#n-bday"], ["#c-photo", "#n-photo"], ["#c-after", "#n-after"], ["#c-event", "#n-event"]]) pairs.push([c, await digits(c), await digits(n)]);
    ok(pairs.every(([, a, b]) => a === b) && pairs[0][1] === "4" && pairs.filter(([, a]) => a !== "").length >= 5, "항목 단추 옆 숫자가 제목 옆 개수와 같다 (보낸 공지 4)", pairs);
    const perfBefore = Number(await digits("#c-perf"));
    await N.fill("#perf-subject", "기술"); await N.fill("#perf-date", ymd(5)); await submit(N, "#form-perf");
    ok(await until(async () => Number(await digits("#c-perf")) === perfBefore + 1) && (await isAt(N, "notice", "perf")) === true, "수행평가를 넣으면 항목 단추 옆 숫자가 하나 는다", await digits("#c-perf"));
    // 예시 화면에도 예전 주소가 통한다
    await N.goto(`${BASE}/?demo#plan/letter`);
    ok(await until(async () => (await isAt(N, "notice", "letter")) === true), "예시 화면: 예전 주소 #plan/letter 는 ‘공지 > 가정통신문’으로 간다", await isAt(N, "notice", "letter"));
    await N.fill("#text", "개수 확인용 공지"); await N.click("#btn-send");
    ok(await until(async () => (await digits("#c-active")) === "5") && (await isAt(N, "notice", "send")) === true, "공지를 보내면 ‘보낸 공지’ 옆 숫자가 5가 된다", await digits("#c-active"));
    await N.click("#sub-notice-sent");
    ok(await sees(N, "#tbl-active") && (await N.locator("#list-active tr").count()) === 5 && !(await sees(N, "#text")), "보낸 공지를 누르면 표가 보이고 공지 쓰기 칸은 숨는다");
    const tag = await N.evaluate(() => { const q = document.querySelector("#list-active .qr:not(.poster-tag)"), c = getComputedStyle(q), cell = getComputedStyle(q.closest("td")); return { text: q.textContent, title: q.title, row: q.closest("td").innerText.replace(/\s+/g, " "), small: parseFloat(c.fontSize) < parseFloat(cell.fontSize), boxed: parseFloat(c.borderTopWidth) >= 1, colour: c.color !== cell.color, n: document.querySelectorAll("#list-active .qr:not(.poster-tag)").length, poster: [...document.querySelectorAll("#list-active .poster-tag")].map((e) => e.closest("td").innerText.replace(/\s+/g, " ")) }; });
    ok(tag.n === 1 && tag.text === "QR" && tag.title === "https://example.com/class-tshirt" && tag.row === "반티 사이즈 조사 QR (D-3)" && tag.small && tag.boxed && tag.colour, "예시 자료: 주소가 든 공지는 주소 대신 테두리 두른 작은 ‘QR’ 표시로 보인다", tag);
    ok(tag.poster.join() === "독서 골든벨 참가 신청 포스터 (D-2)", "예시 자료: 포스터를 붙인 공지에는 같은 모양의 ‘포스터’ 표시", tag.poster);

    // 1000px: 항목 단추는 탭 아래에 한 줄로 놓이고, 묶음 이름은 보이지 않는다
    await N.click("#tabbtn-class");
    const flat = await N.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const nav = document.querySelector("#tab-class .subnav"), tops = new Set([...nav.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().top)));
      return { above: r("#tab-class .subnav").bottom <= r("#tab-class .items").top + 1, oneRow: tops.size === 1, fits: nav.scrollWidth <= nav.clientWidth, labels: [...nav.querySelectorAll(".grp > span")].filter((s) => s.offsetWidth).length, more: nav.classList.contains("more"),
        bars: [...nav.querySelectorAll(".grp + .grp")].map((g) => parseFloat(getComputedStyle(g).borderLeftWidth)) };
    });
    ok(flat.above && flat.oneRow && flat.fits && !flat.more, "1000px: 항목 단추가 내용 위에 한 줄로 다 들어간다", flat);
    ok(flat.labels === 0 && flat.bars.length === 2 && flat.bars.every((w) => w >= 1), "1000px: 묶음 이름은 숨기고(한 줄에 다 들어가게) 묶음 사이를 세로줄로 나눈다", flat);
    ok((await smallTargets(N)).length === 0, "1000px: 탭 단추와 항목 단추는 모두 높이 40px 이상이다", await smallTargets(N));

    // 자판만으로: 탭 단추 다음에 항목 단추가 차례로 잡히고, Enter 로 열리며, 그다음은 열린 항목 안이다
    await N.click("#sub-class-bday");
    await N.focus("#tabbtn-admin");
    const order = [];
    for (let i = 0; i < TREE.class.length; i++) { await N.keyboard.press("Tab"); order.push(await N.evaluate(() => document.activeElement.id)); }
    ok(order.join() === TREE.class.map(([it]) => `sub-class-${it}`).join(), "자판: 탭 단추 다음에 Tab 으로 항목 단추가 차례로 잡힌다", order);
    await N.keyboard.press("Shift+Tab");
    const ring = await N.evaluate(() => { const a = document.activeElement, c = getComputedStyle(a); return { id: a.id, seen: a.matches(":focus-visible"), outline: c.outlineStyle, width: parseFloat(c.outlineWidth) }; });
    ok(ring.id === "sub-class-theme" && ring.seen && ring.outline !== "none" && ring.width >= 2, "자판: 잡힌 항목 단추에 테두리가 보인다", ring);
    await N.keyboard.press("Enter");
    ok((await isAt(N, "class", "theme")) === true && await N.evaluate(() => document.activeElement.id === "sub-class-theme"), "자판: Enter 로 그 항목이 열리고 커서는 단추에 남는다", await isAt(N, "class", "theme"));
    await N.keyboard.press("Tab"); await N.keyboard.press("Tab");
    ok(await N.evaluate(() => { const i = document.activeElement.closest(".item"); return Boolean(i) && i.id === "item-class-theme"; }), "자판: 항목 단추를 지나면 열린 항목의 첫 칸으로 간다", await N.evaluate(() => document.activeElement.id));
    await ctx.close();
  }
  for (const width of [1280, 1500]) {
    // 넓은 화면: 항목 단추가 왼쪽에 세로로 서고, 그 오른쪽에 내용, 그 오른쪽에 미리보기
    const ctx = await browser.newContext({ ...LOOK, viewport: { width, height: 900 } });
    const V = await ctx.newPage(); watch(V, `항목 고르기(${width})`);
    await V.goto(`${BASE}/?demo`); await shown(V, "#view-main");
    await V.click("#tabbtn-class");
    const side = await V.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const nav = document.querySelector("#tab-class .subnav"), btns = [...nav.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
      const n = r("#tab-class .subnav"), it = r("#tab-class .items"), f = r(".preview-frame");
      return { left: n.right <= it.left, stacked: new Set(btns.map((b) => Math.round(b.left))).size === 1 && btns.every((b, i) => !i || b.top >= btns[i - 1].bottom - 0.5),
        labels: [...nav.querySelectorAll(".grp > span")].filter((s) => s.offsetWidth).map((s) => s.textContent), sticky: getComputedStyle(nav).position,
        content: Math.round(it.width), preview: Math.round(f.width), beside: f.left >= it.right, inside: f.right <= document.documentElement.clientWidth };
    });
    ok(side.left && side.stacked && side.labels.join() === "학생,칠판 화면,반" && side.sticky === "sticky", `${width}px: 항목 단추가 내용 왼쪽에 세로로 서고(스크롤해도 붙어 있음) 묶음 이름 ‘학생·칠판 화면·반’이 보인다`, side);
    const label = await V.evaluate(() => {
      const nav = document.querySelector("#tab-class .subnav"), lab = nav.querySelector(".grp > span"), btn = nav.querySelector("button:not([aria-current])"), a = getComputedStyle(lab), c = getComputedStyle(btn);
      return { tag: lab.tagName, tabIndex: lab.tabIndex, role: lab.getAttribute("role"), cursor: a.cursor, colour: a.color, btnColour: c.color, size: parseFloat(a.fontSize), btnSize: parseFloat(c.fontSize), bold: Number(a.fontWeight) >= 700, btnBold: Number(c.fontWeight) >= 700,
        box: [a.borderTopWidth, a.borderLeftWidth, a.backgroundColor].join(), height: Math.round(lab.getBoundingClientRect().height), btnHeight: Math.round(btn.getBoundingClientRect().height),
        rules: [...nav.querySelectorAll(".grp + .grp")].map((g) => parseFloat(getComputedStyle(g).borderTopWidth)),
        named: [...nav.querySelectorAll(".grp")].every((g) => g.getAttribute("role") === "group" && document.getElementById(g.getAttribute("aria-labelledby")) === g.querySelector(":scope > span")) };
    });
    ok(label.tag === "SPAN" && label.tabIndex === -1 && !label.role && label.cursor !== "pointer" && label.named, `${width}px: 묶음 이름은 단추가 아니다 (누르는 것처럼 보이지 않고 자판으로도 잡히지 않으며, 그 묶음의 이름으로 읽힌다)`, label);
    ok(label.colour !== label.btnColour && label.size < label.btnSize && label.bold && !label.btnBold && label.height < label.btnHeight && label.box === "0px,0px,rgba(0, 0, 0, 0)" && label.rules.length === 2 && label.rules.every((w) => w >= 1),
      `${width}px: 묶음 이름은 항목 단추와 다르게 보인다 (작고 굵고 빛깔이 다르며, 묶음 사이에 가는 줄이 있다)`, label);
    const before = await place(V);
    await V.locator("#grp-class-board").click();
    ok(JSON.stringify(await place(V)) === JSON.stringify(before), `${width}px: 묶음 이름을 눌러도 아무 일도 일어나지 않는다`, await place(V));
    ok(side.content >= 560 && side.preview >= 400 && side.beside && side.inside, `${width}px: 내용 칸은 560px 이상, 미리보기는 그 오른쪽에 400px 이상으로 놓인다`, side);
    // 항목을 바꿔도 탭 줄·항목 줄·내용 칸의 자리가 움직이지 않고, 어느 항목도 가로로 넘치지 않는다
    const spots = new Set(), over = [], cut = [];
    for (const t of TAB_NAMES) {
      await V.click(`#tabbtn-${t}`);
      cut.push(...await V.evaluate((t) => { const nav = document.querySelector(`#tab-${t} .subnav`); return [...nav.querySelectorAll("button")].filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().height > 44).map((b) => b.id).concat(nav.scrollWidth > nav.clientWidth + 1 ? [`${t}: 줄이 넘침`] : []); }, t));
      for (const [it] of TREE[t]) {
        await V.click(`#sub-${t}-${it}`);
        if (it === "games") { await V.check('input[data-on="play"]'); await until(() => sees(V, "#game-box")); }
        spots.add(await V.evaluate((t) => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.top, b.width].map(Math.round).join(); }; return [r(".tabs"), r(`#tab-${t} .subnav`).split(",")[0], r(`#tab-${t} .items`).split(",").filter((_, i) => i !== 1).join(), document.documentElement.clientWidth].join("|"); }, t));
        const bad = await overflow(V); if (bad.length) over.push([t, it, bad]);
      }
    }
    ok(spots.size === 1, `${width}px: 항목을 바꿔도 탭 줄, 항목 줄, 내용 칸의 자리와 너비가 그대로다 (19곳)`, [...spots]);
    ok(over.length === 0, `${width}px: 어느 항목도 가로로 넘치지 않는다 (19곳)`, over);
    ok(cut.length === 0, `${width}px: 긴 항목 이름(단축수업·모의고사 날 등)도 왼쪽 줄에서 잘리거나 두 줄로 꺾이지 않는다`, cut);
    ok((await smallTargets(V)).length === 0, `${width}px: 탭 단추와 항목 단추는 모두 높이 40px 이상이다`, await smallTargets(V));
    await ctx.close();
  }
  {
    // 1240px: 미리보기는 옆에 붙지만 세로 줄을 세울 자리는 없어, 항목 단추는 내용 위에 한 줄로 놓인다
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1240, height: 900 } });
    const M = await ctx.newPage(); watch(M, "항목 고르기(1240)");
    await M.goto(`${BASE}/?demo#class/games`); await shown(M, "#view-main");
    const mid = await M.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const n = r("#tab-class .subnav"), it = r("#tab-class .items"), f = r(".preview-frame"); return { above: n.bottom <= it.top + 1, content: Math.round(it.width), preview: Math.round(f.width), beside: f.left >= it.right }; });
    ok(mid.above && mid.content >= 700 && mid.preview >= 380 && mid.beside && (await overflow(M)).length === 0, "1240px: 항목 단추는 내용 위에 한 줄, 미리보기는 오른쪽에 그대로", mid);
    await ctx.close();
  }

  // ------------------------------------------------------------ 휴대폰 너비
  console.log("휴대폰 너비 (390px)");
  const phone = { ...LOOK, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  {
    const ctx = await browser.newContext(phone);
    const P = await ctx.newPage(); watch(P, "휴대폰 예시");
    await P.goto(`${BASE}/?demo`); await shown(P, "#view-main");
    for (const t of TAB_NAMES) {
      await P.click(`#tabbtn-${t}`);
      const tabName = await text(P, `#tabbtn-${t}`);
      for (const [it, label] of TREE[t]) {
        await P.click(`#sub-${t}-${it}`);
        await P.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
        if (it === "send") { for (const k of ["urgent", "poster", "link", "due", "time"]) if ((await P.getAttribute(`[data-more="${k}"]`, "aria-pressed")) !== "true") await P.click(`[data-more="${k}"]`); await P.check("#urgent"); await P.selectOption("#when", "later"); await P.selectOption("#until", "custom"); await P.fill("#n-link", `https://example.com/${"a".repeat(150)}`); }
        if (it === "games") { await P.check('input[data-on="play"]'); await until(() => sees(P, "#game-box")); }
        if (it === "classes") await P.click("#list-classes tr:first-child button");
        const bad = await overflow(P), chip = await chipSeen(P, t, it), here = await isAt(P, t, it);
        ok(bad.length === 0 && chip === true && here === true, `예시 자료, ‘${tabName} > ${label}’: 가로로 넘치지 않고, 고른 항목 단추가 줄 안에 보인다`, { bad, chip, here });
      }
    }
    // 항목이 많은 탭(우리 반)은 줄을 옆으로 민다: 끝 항목을 고르면 줄이 따라가고, 다른 탭에 다녀와도 고른 단추가 보인다
    await P.click("#tabbtn-class"); await P.click("#sub-class-bday");
    const rowOf = () => P.evaluate(() => { const n = document.querySelector("#tab-class .subnav"); return { scrolls: n.scrollWidth > n.clientWidth, left: n.scrollLeft, more: n.classList.contains("more"), back: n.classList.contains("back") }; });
    let row = await rowOf();
    ok(row.scrolls && row.left === 0 && row.more && !row.back, "휴대폰: 우리 반 항목 줄은 화면보다 길고, 오른쪽에 더 있다는 표시가 난다", row);
    const chips = await P.evaluate(() => {
      const nav = document.querySelector("#tab-class .subnav"), labs = [...nav.querySelectorAll(".grp > span")], btn = nav.querySelector("button:not([aria-current])"), c = getComputedStyle(btn);
      return { labels: labs.filter((s) => s.offsetWidth).map((s) => s.textContent), inRow: labs.every((s) => { const a = s.getBoundingClientRect(), b = s.nextElementSibling.getBoundingClientRect(); return a.right <= b.left && a.top >= b.top && a.bottom <= b.bottom; }),
        differs: labs.every((s) => { const a = getComputedStyle(s); return a.color !== c.color && parseFloat(a.fontSize) < parseFloat(c.fontSize) && a.borderTopWidth === "0px" && a.cursor !== "pointer"; }),
        bars: [...nav.querySelectorAll(".grp + .grp")].map((g) => parseFloat(getComputedStyle(g).borderLeftWidth)), rowHeight: Math.round(nav.getBoundingClientRect().height) };
    });
    ok(chips.labels.join() === "학생,칠판 화면,반" && chips.inRow && chips.differs && chips.bars.every((w) => w >= 1) && chips.rowHeight <= 44, "휴대폰: 옆으로 미는 항목 줄에서는 묶음 이름이 그 묶음 앞에 작은 이름표로 놓인다 (단추와 빛깔·크기가 다르고 테두리가 없다)", chips);
    await P.click("#sub-class-info");
    row = await until(async () => { const r = await rowOf(); return r.left > 0 && r.back && !r.more ? r : null; }) || await rowOf();
    ok(row.left > 0 && row.back && !row.more && (await chipSeen(P, "class", "info")) === true, "휴대폰: 끝 항목(반 이름·코드)을 고르면 줄이 따라 밀리고 왼쪽에 더 있다는 표시로 바뀐다", row);
    await P.click("#tabbtn-notice"); await P.click("#tabbtn-class");
    ok((await isAt(P, "class", "info")) === true && (await chipSeen(P, "class", "info")) === true, "휴대폰: 다른 탭에 다녀와도 고른 항목 단추가 줄 안에 보인다", await chipSeen(P, "class", "info"));
    ok((await smallTargets(P)).length === 0, "휴대폰: 탭 단추와 항목 단추는 모두 높이 40px 이상이다", await smallTargets(P));
    await ctx.close();
  }

  // ------------------------------------------------------------ 칠판 미리보기
  console.log("칠판 미리보기");
  const inBoard = (page) => page.frameLocator("#preview-board");
  {
    // 넓은 화면: 입력 칸 오른쪽에 늘 붙어 있고, 저장한 내용이 바로 비친다
    const ctx = await browser.newContext({ ...LOOK, viewport: { width: 1500, height: 900 } });
    const W = await ctx.newPage(); watch(W, "미리보기(넓은 화면)");
    // 같은 브라우저에 칠판에서 고른 공지 글자 단계가 남아 있어도 미리보기는 따르지 않는다
    await W.addInitScript(() => { try { localStorage.setItem("classboard.view", '{"notice":4}'); } catch (e) {} });
    await W.goto(`${BASE}/?demo`); await shown(W, "#view-main");
    const B = inBoard(W);
    // 예시 자료에는 내일 아침에 뜨는 예약 공지가 하나 있어 칠판의 "내일 공지" 칸에 미리 보인다. 금요일에는 그 칸이 다음 주 것만 보이므로 빠진다
    ok(await until(async () => (await B.locator("#view-normal .rows li").count()) === ROWS), `넓은 화면: 미리보기에 지금 보이는 공지 네 건${ROWS === 5 ? "과 내일 예약 공지" : ""}가 나온다`, await B.locator("#view-normal .rows li").allInnerTexts().catch(() => "틀이 뜨지 않음"));
    ok(await until(async () => await B.locator("#view-normal .rows .pmark").first().isVisible() && /^data:image\//.test(await B.locator("#view-normal .rows .pmark img").first().getAttribute("src") || "")), "미리보기: 포스터를 붙인 공지는 그 줄 끝에 작은 포스터 그림이 붙는다");
    // 앨범 칸은 자리가 있을 때만 선다(공지가 많은 날에는 접힌다). 서 있으면 포스터가 거기에도 걸린다
    // 실제 시각을 쓰므로: 수업 중에는 미리보기도 알림판을 가려 '포스터 크게'가 없고, 3분 가운데 마지막 1분은 앨범 사진 차례라 사진 한 장만 걸린다
    ok(await until(async () => (await B.locator("#widget").isHidden() && await B.locator("#btn-poster").isHidden())
      || (await B.locator("#btn-poster").isVisible() && (await B.locator("#album").isHidden() || (await B.locator("#frames .frame.sheet").count()) > 0
        || ((await B.locator("#frames figure.frame").count()) === 1 && new Date().getMinutes() % 3 === 2)))), "미리보기: 맨 아래 줄에 '포스터 크게' 단추가 있고, 앨범 칸이 서 있으면 포스터가 거기에도 걸린다 (수업 중에는 알림판과 함께 가려지고, 사진 차례에는 사진이 걸린다)",
      await B.locator("body").evaluate(() => JSON.stringify({ widget: !document.querySelector("#widget").hidden, poster: !document.querySelector("#btn-poster").hidden, album: document.querySelector("#album").hidden, frames: document.querySelectorAll("#frames .frame").length, sheets: document.querySelectorAll("#frames .frame.sheet").length, theme: document.documentElement.dataset.theme || "chalk" })).catch((e) => String(e)));
    const box = await W.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const m = r("#tab-notice"), f = r(".preview-frame");
      return { beside: f.left >= m.right && f.top < 200, ratio: f.width / f.height, right: f.right, vw: innerWidth, open: getComputedStyle(document.querySelector("#btn-preview")).display, close: getComputedStyle(document.querySelector("#btn-preview-close")).display };
    });
    ok(box.beside && Math.abs(box.ratio - 16 / 9) < .03 && box.right <= box.vw && box.open === "none" && box.close === "none", "넓은 화면: 입력 칸 옆에 16:9 로 놓이고 여는 단추·닫기 단추는 없다", box);
    ok((await B.locator("#class-name").innerText()) === "1학년 3반" && (await B.locator("#view-normal .rows li").first().innerText()).includes("김철수")
      && (await B.locator("#bday-names").innerText()) === "김민지" && !(await B.locator("#ac-box").isVisible()) && !(await B.locator("#btn-settings").isVisible()),
      "미리보기: 반 이름, 긴급 공지 먼저, 오늘 생일이 보이고 끈 칸(방과후 휴강)과 설정 단추는 없다");
    // 내일 띄울 예약 공지는 "내일 공지" 칸에 미리 보인다 (금요일에는 다음 주 공지만 모으므로 토요일에 띄울 것은 빠진다)
    if (new Date().getDay() !== 5) ok((await B.locator(".zone-notice .zone-title").innerText()) === "오늘 공지" && await B.locator("#next-box").isVisible() && (await B.locator("#next-label").innerText()) === "내일 공지"
      && (await B.locator("#next-rows").innerText()).includes("과학실"), "미리보기: 공지 칸이 오늘 공지와 내일 공지로 나뉜다", await B.locator("#next-box").innerText().catch(() => ""));
    const nf = await B.locator(".zone-notice").evaluate((z) => ({ nf: parseFloat(getComputedStyle(z).getPropertyValue("--nf")), kept: localStorage.getItem("classboard.view") }));
    ok(nf.kept === '{"notice":4}' && nf.nf > 1.7 && nf.nf <= 2.601 && !(await B.locator("#set-pop").isVisible()), "미리보기: 공지 글자는 늘 가운데 단계에서 시작한다(칠판에서 고른 단계를 따르지 않는다)", nf);
    ok((await B.locator("#ddays").innerText()).includes("기말고사") && (await B.locator("#perf-rows li, #perf-box li").count()) >= 2 && (await B.locator("#tt li").count()) === 7, "미리보기: D-day, 수행평가, 예시 시간표");
    await W.fill("#text", "미리보기에 바로 뜨는 공지"); await W.click("#btn-send");
    ok(await until(async () => (await B.locator("#col-main").innerText()).includes("미리보기에 바로 뜨는 공지")), "공지를 보내면 미리보기에 바로 나온다");
    // 새 공지 알림: 미리보기를 연 뒤에 올린 공지에만 표시가 붙는다(먼저 있던 공지와 내일 뜨는 예약 공지에는 붙지 않는다)
    const fresh = await until(async () => { const t = await B.locator("#view-normal .rows li.fresh").evaluateAll((l) => l.map((e) => e.textContent)); return t.length ? t : null; });
    ok(fresh && fresh.length === 1 && fresh[0].includes("미리보기에 바로 뜨는 공지") && (await B.locator("#view-normal .rows li.fresh .new-mark").count()) === 1 && (await B.locator("#next-rows .new-mark").count()) === 0,
      "미리보기: 방금 올린 공지에만 새 공지 표시가 붙는다", fresh);
    await W.click("#tabbtn-class"); await W.uncheck('input[data-on="meal"]');
    ok(await until(async () => !(await B.locator("#meal-box").isVisible())), "칸을 끄면 미리보기에서도 사라진다");
    await W.check('input[data-on="meal"]');
    ok(await until(async () => B.locator("#meal-box").isVisible()), "다시 켜면 돌아온다");
    // 급식·학사일정 파일이 같은 주소에 올라 있으면 미리보기도 예시 급식 대신 오늘 급식을 보이고, 시험과 방학 D-day 를 보탠다
    {
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
      const later = (n) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date(Date.now() + n * 86400000));
      feedBody = JSON.stringify({ v: 1, meals: { [today]: { lunch: ["보리밥", "된장찌개"], dinner: ["카레라이스"] } }, schedule: { events: [{ d: later(200), n: "점검용 방학식", o: false, g: [] }] } });
      const ctx2 = await browser.newContext({ ...LOOK, viewport: { width: 1500, height: 900 } });
      const F = await ctx2.newPage(); watch(F, "미리보기(급식 파일)");
      await F.goto(`${BASE}/?demo`); await shown(F, "#view-main");
      await F.selectOption("#preview-sim", "break");
      const FB = inBoard(F);
      ok(await until(async () => /보리밥/.test(await FB.locator("#meal-box").textContent())), "급식 파일이 있으면 미리보기가 예시 급식 대신 오늘 급식을 보인다", await FB.locator("#meal-box").textContent());
      // 예시 자료에는 넣어 둔 D-day 가 하나(기말고사)뿐이라, 파일의 방학이 남은 한 자리를 채운다 ("방학식"은 "방학"으로 줄여 보인다)
      ok(await until(async () => { const d = await FB.locator("#ddays").textContent(); return d.includes("기말고사") && d.includes("점검용 방학 D-200") && !d.includes("방학식"); }), "급식 파일의 학사일정이 D-day 의 빈자리를 채운다 (넣어 둔 것이 먼저)", await FB.locator("#ddays").textContent());
      feedBody = "{}";
      await ctx2.close();
    }
    // 테마와 놀이 칸도 고르는 대로 미리보기에 비친다
    const themeOf = () => B.locator("html").evaluate((h) => h.dataset.theme || "chalk");
    await W.uncheck("#theme-auto"); // 오늘 날짜에 따라 시기별 테마(크리스마스 등)가 저절로 나오지 않게 해 두고 본다
    ok(await until(async () => (await themeOf()) === "chalk") && !(await B.locator("#play").isVisible()) && !(await B.locator("#btn-play").isVisible()), "미리보기: 처음에는 칠판 테마이고 미니 게임 단추는 없다", await themeOf());
    await W.selectOption("#theme-base", "grid");
    ok(await until(async () => (await themeOf()) === "grid"), "테마를 모눈종이로 바꾸면 미리보기도 바뀐다 (themeInk)", await themeOf());
    await W.selectOption("#theme-base", "jogakbo");
    ok(await until(async () => (await themeOf()) === "jogakbo"), "조각보로 바꾸면 미리보기도 바뀐다 (themeWalnut)", await themeOf());
    await W.selectOption("#theme-base", "sticker");
    ok(await until(async () => (await themeOf()) === "sticker"), "스티커로 바꾸면 미리보기도 밝은 스티커 테마가 된다 (themeNight + themeInk)", await themeOf());
    await W.selectOption("#theme-base", "crayon");
    ok(await until(async () => (await themeOf()) === "crayon"), "크레파스로 바꾸면 미리보기도 크레파스 테마가 된다 (themeWalnut + themeInk)", await themeOf());
    await W.selectOption("#theme-base", "catbox");
    ok(await until(async () => (await themeOf()) === "catbox"), "상자 고양이로 바꾸면 미리보기도 상자 고양이 테마가 된다 (themeNight + themeWalnut + themeInk)", await themeOf());
    await W.selectOption("#theme-base", "haneul");
    ok(await until(async () => (await themeOf()) === "haneul" && /^(day|dusk|night)$/.test(await B.locator("html").evaluate((h) => h.dataset.sky || ""))), "하늘로 바꾸면 미리보기도 하늘 테마가 되고 지금 시각의 하늘빛이 칠해진다 (themeNight + themeWalnut)", await themeOf());
    await W.selectOption("#theme-base", "night");
    ok(await until(async () => (await themeOf()) === "night" && !(await B.locator("html").evaluate((h) => h.dataset.sky || h.style.getPropertyValue("--panel")))), "테마를 밤하늘로 바꾸면 미리보기도 바뀐다 (하늘 테마가 써 둔 빛깔은 지워진다)", await themeOf());
    await W.selectOption("#theme-base", "pixel");
    ok(await until(async () => (await themeOf()) === "pixel"), "도트 게임으로 바꾸면 미리보기도 도트 게임 테마가 된다 (themeInk 참 + themeNight 거짓)", await themeOf());
    await W.selectOption("#theme-base", "grid");
    ok(await until(async () => (await themeOf()) === "grid"), "도트 게임에서 모눈종이로 바꾸면 미리보기도 모눈종이로 돌아온다", await themeOf());
    await W.selectOption("#theme-base", "night");
    await until(async () => (await themeOf()) === "night");
    await W.selectOption("#theme-base", "blossom");
    ok(await until(async () => (await themeOf()) === "blossom"), "시기별 테마(벚꽃)를 고르면 미리보기도 바로 벚꽃이다", await themeOf());
    await W.selectOption("#theme-base", "fest");
    ok(await until(async () => (await themeOf()) === "fest"), "학교 축제를 고르면 미리보기도 축제 테마가 된다 (themeSprout + themeThanks)", await themeOf());
    await W.selectOption("#theme-base", "festday");
    ok(await until(async () => (await themeOf()) === "festday"), "학교 축제 낮을 고르면 미리보기도 밝은 축제 테마가 된다 (themeSprout + themeBlossom)", await themeOf());
    await W.selectOption("#theme-base", "dokdo");
    ok(await until(async () => (await themeOf()) === "dokdo"), "독도를 고르면 미리보기도 독도 테마가 된다 (themeGrad + themeXmas)", await themeOf());
    await W.selectOption("#theme-base", "memorial");
    ok(await until(async () => (await themeOf()) === "memorial"), "호국보훈을 고르면 미리보기도 호국보훈 테마가 된다 (themeThanks + themeNewyear)", await themeOf());
    await W.selectOption("#theme-base", "rain");
    ok(await until(async () => (await themeOf()) === "rain"), "비 오는 날을 고르면 미리보기도 비 오는 날 테마가 된다 (themeSnow + themeXmas)", await themeOf());
    await W.selectOption("#theme-base", "summer");
    ok(await until(async () => (await themeOf()) === "summer"), "여름을 고르면 미리보기도 여름 테마가 된다 (themeBlossom + themeSnow)", await themeOf());
    await W.selectOption("#theme-base", "liberty");
    ok(await until(async () => (await themeOf()) === "liberty"), "광복을 고르면 미리보기도 광복 테마가 된다 (themeNewyear + themeSnow)", await themeOf());
    await W.selectOption("#theme-base", "hangawi");
    ok(await until(async () => (await themeOf()) === "hangawi"), "한가위를 고르면 미리보기도 한가위 테마가 된다 (themeThanks + themeSnow)", await themeOf());
    await W.selectOption("#theme-base", "hangul");
    ok(await until(async () => (await themeOf()) === "hangul"), "한글날을 고르면 미리보기도 한글날 테마가 된다 (themeSprout + themeNewyear)", await themeOf());
    await W.selectOption("#theme-base", "maple");
    ok(await until(async () => (await themeOf()) === "maple"), "단풍을 고르면 미리보기도 단풍 테마가 된다 (themeBlossom + themeThanks)", await themeOf());
    await W.selectOption("#theme-base", "suneung");
    ok(await until(async () => (await themeOf()) === "suneung"), "수능 응원을 고르면 미리보기도 수능 응원 테마가 된다 (themeGrad + themeSnow)", await themeOf());
    await W.selectOption("#theme-base", "exam");
    ok(await until(async () => (await themeOf()) === "exam"), "시험기간을 고르면 미리보기도 시험기간 테마가 된다 (themeGrad + themeNewyear)", await themeOf());
    await W.selectOption("#theme-base", "night");
    ok(await until(async () => (await themeOf()) === "night"), "다시 밤하늘", await themeOf());
    await W.check('input[data-on="play"]');
    ok(await until(async () => B.locator("#btn-play").isVisible()) && !(await B.locator("#play").isVisible()), "미니 게임을 켜면 미리보기 맨 아래 줄에 단추가 생긴다(창은 닫혀 있다)");
    await B.locator("#btn-play").click();
    ok(await until(async () => B.locator("#play").isVisible()) && (await B.locator("#play-title").innerText()) === "낙서장" && await B.locator("#draw").isVisible(), "단추를 누르면 미리보기에서도 창이 열린다");
    await B.locator("#play-next").click();
    ok((await B.locator("#play-title").innerText()) === "뽑기", "미리보기에서도 넘겨 볼 수 있다");
    await W.uncheck('input[data-on="play"]');
    ok(await until(async () => !(await B.locator("#play").isVisible()) && !(await B.locator("#btn-play").isVisible())), "미니 게임을 끄면 창과 단추가 사라진다");
    await W.selectOption("#theme-base", "chalk");
    ok(await until(async () => (await themeOf()) === "chalk"), "칠판 테마로 되돌린다");
    await W.check("#theme-auto");
    await W.selectOption("#preview-sim", "clean");
    ok(await until(async () => B.locator("#view-clean").isVisible()) && (await B.locator("#view-clean").innerText()).includes("교실 쓸기"), "‘청소 시간’을 고르면 청소 구역 화면");
    await W.selectOption("#preview-sim", "class");
    ok(await until(async () => !(await B.locator("#view-normal").isVisible())), "‘수업 중’을 고르면 알림판이 가려진다");
    await W.selectOption("#preview-sim", "closing");
    ok(await until(async () => B.locator("#view-closing").isVisible()), "‘종례’를 고르면 종례 화면");
    await W.selectOption("#preview-sim", "break");
    await W.selectOption("#class-select", { label: "1학년 4반" });
    ok(await until(async () => (await B.locator("#class-name").innerText()) === "1학년 4반" && (await B.locator("#view-normal .rows li").count()) <= 1 && !(await B.locator("#frame").isVisible())), "반을 바꾸면 그 반 칠판으로 바뀐다");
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
    ok(await until(async () => (await B.locator("#view-normal .rows li").count()) === ROWS) && await P.isVisible("#btn-preview-close"), "휴대폰: 단추를 누르면 화면 가득 열린다");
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
    ok(shownNow > 0 && await until(async () => (await B.locator("#view-normal .rows li").count()) === shownNow), "에뮬레이터: 칠판에 보이는 공지 수만큼 미리보기에 나온다", shownNow);
    ok((await B.locator("#class-name").innerText()) === await E.locator("#class-select option:checked").innerText(), "에뮬레이터: 미리보기의 반 이름이 고른 반과 같다");
    await ctx.close();
  }

  // ------------------------------------------------------------ 스크린샷 (에뮬레이터 자료로)
  const now = Date.now();
  await db("PUT", `v2/classes/${code}/notices`, {
    a: { text: "김철수 교무실로 와 주세요", urgent: true, bannerSec: 180, showAt: now - 300_000, expireAt: endOfDay(0), createdAt: now - 300_000 },
    b: { text: "체육복 챙겨 오기", urgent: false, showAt: now - 3_600_000, expireAt: endOfDay(0), createdAt: now - 3_600_000 },
    c: { text: "반티 사이즈 조사 https://example.com/class-tshirt", urgent: false, due: ymd(3), showAt: now - 7_200_000, expireAt: endOfDay(3), createdAt: now - 7_200_000 },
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
      for (const t of TAB_NAMES) {
        await S.click(`#tabbtn-${t}`);
        const tabName = await text(S, `#tabbtn-${t}`);
        for (const [it, label] of TREE[t]) {
          await S.click(`#sub-${t}-${it}`);
          const bad = await overflow(S);
          ok(bad.length === 0, `휴대폰, 에뮬레이터 자료, ‘${tabName} > ${label}’: 가로로 넘치지 않는다`, bad);
        }
      }
      await S.click("#tabbtn-notice"); await S.click("#sub-notice-send");
    }
    if (SHOTS) {
      await S.screenshot({ path: `${SHOTS}/${file === "wide" ? "notice" : "phone-notice"}.png`, fullPage: true });
      if (file === "wide") { await S.click("#tabbtn-school"); await S.click("#sub-school-day"); await S.screenshot({ path: `${SHOTS}/school.png`, fullPage: true }); }
    }
    await ctx.close();
  }

  ok(problems.length === 0, "페이지에서 오류가 나지 않았다", problems);
  await db("DELETE", "v2");
  await browser.close();
  console.log(`통과 ${pass}, 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
