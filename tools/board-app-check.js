const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
// 앱에 들어가는 파일(길이 단위를 바꿔 넣은 것)을, 앱이 주는 것과 같은 모양의 자료로 띄워 본다.
// 먼저 파일과 자료를 만든다:
//   ./gradlew :app:boardPage :app:testDebugUnitTest --tests "app.classboard.BoardDataTest" -PboardDataDir="$PWD/build/board-check"
//   node tools/board-app-check.js [그림을 저장할 폴더] [board-data.json]
const FILE = 'file://' + path.join(ROOT, 'app/build/generated/boardPage/board.html');
const out = process.argv[2] || path.join(ROOT, 'build/board-check');
fs.mkdirSync(out, { recursive: true });
const real = JSON.parse(fs.readFileSync(process.argv[3] || path.join(out, 'board-data.json'), 'utf8')); // BoardDataTest 가 만든 자료 (2026-12-10 목요일)
// 이 자료에는 지필평가가 12/14 에 있어서 12/7~12/14 에는 시험기간 테마가 저절로 켜진다. 다른 테마를 보는 검사는 그 이름만 시험이 아닌 것으로 바꾼 자료를 쓴다(머리줄의 글자 수는 그대로)
const calm = Object.assign({}, real, { events: (real.events || []).map(e => Object.assign({}, e, { name: e.name.replace('지필평가', '학력평가') })) });
const EXAM_DATA = real;
let fails = 0, count = 0;
const ok = (c, name, extra = '') => { count++; if (!c) fails++; console.log(`${c ? '  ok' : 'FAIL'} ${name}${c ? '' : ' ' + extra}`); };
// 보이는 화면 안에서 넘치거나 잘리거나 겹친 것이 없는지
const fit = p => p.evaluate(() => {
  const bad = [];
  const w = document.querySelector('#widget');
  if (w.hidden) return bad;
  const W = w.getBoundingClientRect(), cqw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--u')) || document.querySelector('.board').clientWidth / 100;
  const shown = e => e.getClientRects().length > 0;
  for (const e of w.querySelectorAll('*')) {
    if (!shown(e) || e.closest('.deco')) continue; // 테마 장식은 일부러 칠판 끝까지 건다
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > W.right + 1 || r.bottom > W.bottom + 1 || r.left < W.left - 1 || r.top < W.top - 1) bad.push(`out:${e.tagName}.${e.className}#${e.id}`);
  }
  const head = w.querySelector('.head');
  if (head.scrollWidth > head.clientWidth + 1) bad.push('head overflow');
  // 시간표 칸: 글자가 칸의 안쪽(테두리와 안여백을 뺀 자리)을 넘지 않는지. 넘지 않으면 옆 칸 글자와 1.6cqw 넘게 떨어진다
  for (const li of w.querySelectorAll('.tt li')) {
    if (!shown(li)) continue;
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    let right = -Infinity; // 좁은 화면에서 옆으로 밀려 화면 왼쪽 밖에 있는 칸도 바르게 잰다
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      // 아주 긴 과목 이름은 칸 안에서 말줄임(…)으로 잘린다: 그때는 글자 대신 그 상자가 칸 안에 있는지 본다
      const sub = n.parentElement.closest('.sub');
      if (sub && sub.scrollWidth > sub.clientWidth) { right = Math.max(right, sub.getBoundingClientRect().right); continue; }
      const range = document.createRange(); range.selectNodeContents(n);
      for (const r of range.getClientRects()) right = Math.max(right, r.right);
    }
    const cs = getComputedStyle(li), inner = li.getBoundingClientRect().right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
    if (right > inner + .5) bad.push('tt cell too tight: ' + li.textContent);
    if (parseFloat(cs.borderRightWidth) + parseFloat(cs.paddingRight) < .7 * cqw) bad.push('tt cell inset too small');
  }
  // 말줄임으로 잘린 글이 없는지
  for (const e of w.querySelectorAll('.what')) if (shown(e) && e.scrollWidth > e.clientWidth + 1) bad.push('ellipsis: ' + e.textContent);
  // 판 안에서 글이 넘치지 않는지, 판끼리 겹치지 않는지
  const zones = [...w.querySelectorAll('.zone')].filter(shown);
  for (const z of zones) {
    if (z.scrollHeight > z.clientHeight + 1 || z.scrollWidth > z.clientWidth + 1) bad.push(`zone overflow: ${z.className}#${z.id} ${z.scrollHeight}>${z.clientHeight}`);
    const kids = [...z.querySelectorAll('*')].filter(shown);
    const Z = z.getBoundingClientRect();
    for (const k of kids) { const r = k.getBoundingClientRect(); if (r.bottom > Z.bottom + 1 || r.right > Z.right + 1) { bad.push(`content leaves zone: ${z.className}#${z.id} <${k.tagName}.${k.className}>`); break; } }
  }
  for (let i = 0; i < zones.length; i++) for (let j = i + 1; j < zones.length; j++) {
    if (zones[i].contains(zones[j]) || zones[j].contains(zones[i])) continue;
    const a = zones[i].getBoundingClientRect(), c = zones[j].getBoundingClientRect();
    if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) bad.push(`zones overlap: ${zones[i].className} / ${zones[j].className}`);
  }
  return bad;
});

const txt = async (p, s) => (await p.locator(s).innerText()).replace(/\s+/g, ' ').trim();
const vis = (p, s) => p.locator(s).first().isVisible();
// 평소 화면의 공지 세 칸(오늘·내일·공지)에 보이는 글을 위에서부터 이어 읽는다
const notes = p => p.evaluate(() => ['rows', 'next-rows', 'more-rows'].map(id => document.getElementById(id)).filter(e => !e.closest('section').hidden).map(e => e.innerText).join(' ').replace(/\s+/g, ' ').trim());

(async () => {
  const b = await chromium.launch();
  // feed: 급식·학사일정 파일(neis.json)을 달라는 요청에 답하는 함수. 주지 않으면 빈 파일로 답한다 (점검이 인터넷에 기대지 않게)
  const NO_FEED = route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
  const open = async (data, when, viewport = { width: 1920, height: 1080 }, dpr = 1, feed = NO_FEED) => {
    const ctx = await b.newContext({ viewport, deviceScaleFactor: dpr, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    await ctx.route(/\/neis\.json(\?|$)/, feed);
    const p = await ctx.newPage();
    p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); p.on('console', m => m.type() === 'error' && p.errs.push(m.text()));
    await p.clock.install({ time: new Date(when) });
    await p.addInitScript(d => {
      window.__data = d; window.__calls = []; window.__apps = []; window.__appsAsked = 0;
      window.ClassBoard = {
        apps: () => { window.__appsAsked++; return JSON.stringify(window.__apps); },
        launch: pkg => { window.__calls.push('launch:' + pkg); },
        reorder: json => { window.__calls.push('reorder:' + json); window.__apps = JSON.parse(json).map(k => window.__apps.find(a => a.pkg === k)); window.__data.appsKey = JSON.parse(json).join(','); },
        data: () => typeof window.__data === 'string' ? window.__data : JSON.stringify(window.__data),
        addPerf: () => { window.__calls.push('addPerf'); },
        openSettings: () => { window.__calls.push('openSettings'); },
        openHome: () => { window.__calls.push('openHome'); },
        seen: id => { window.__calls.push('seen:' + id); },
        pageError: m => { window.__calls.push('error:' + m); },
      };
    }, data);
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    if (!open.raw) await p.waitForFunction(() => document.getAnimations().every(a => a instanceof CSSAnimation || a instanceof CSSTransition), null, { timeout: 5000 }).catch(() => {});
    return p;
  };
  const fits = async (p, name) => { const bad = await fit(p); ok(bad.length === 0, `fits (${name})`, JSON.stringify(bad)); };
  const calls = p => p.evaluate(() => window.__calls);
  const shot = (p, n) => p.screenshot({ path: `${out}/app-${n}.png` });
  const T = t => `2026-12-10T${t}:00+09:00`;

  // ---------------------------------------------------------------- 실제 자료, 쉬는 시간
  {
    const p = await open(real, T('10:35'));
    console.log('[real data, break 10:35, 1920x1080]');
    ok(await p.evaluate(() => document.documentElement.classList.contains('app')), 'app mode is on');
    ok(!(await vis(p, 'h1')) && !(await vis(p, '.controls')) && !(await vis(p, '.notes')), 'example chrome is hidden');
    const box = await p.locator('.board').boundingBox();
    ok(box.x === 0 && box.y === 0 && box.width === 1920 && box.height === 1080, 'board fills the screen', JSON.stringify(box));
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), 'nothing to scroll');
    ok(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--u').trim() === '19.2px'), 'unit is 1% of the width');
    ok(await txt(p, '#time') === '10:35', 'clock', await txt(p, '#time'));
    ok((await txt(p, '#date')).includes('12월 10일') && (await txt(p, '#date')).includes('목'), 'date', await txt(p, '#date'));
    ok(await txt(p, '#class-name') === '1학년 3반', 'class name');
    const tt = await txt(p, '#tt');
    ok(tt === '1교시 국어 2교시 수학 3교시 영어 4교시 한국사 5교시 바뀜 음악 6교시 – 7교시 창체', 'timetable from the app data', tt);
    ok(await p.locator('#tt li.now').count() === 1 && (await txt(p, '#tt li.now')).includes('3교시'), 'next period is marked in the break');
    ok(await p.locator('#tt li.past').count() === 2, 'two periods are over');
    ok(await notes(p) === '긴급김철수 교무실로 체육복 챙겨 오기 반티 사이즈 조사D-3', 'notices', await notes(p));
    ok(await txt(p, '#lunch') === '혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스', 'lunch', await txt(p, '#lunch'));
    ok(await p.evaluate(() => document.querySelector('#dinner').textContent) === '흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치', 'dinner (on the next page)');
    // 급식: 한 끼씩(칸 설정이 없으면 함께 보기는 꺼져 있다). 오전에는 점심이 먼저, 넘기면 저녁, 그다음은 앱이 준 다음 급식일
    {
      const M = () => p.evaluate(() => {
        const on = document.querySelector('.meal-slide.on'), q = s => document.querySelector(s);
        return { title: q('#meal-title').textContent, n: document.querySelectorAll('.meal-slide').length, tags: [...on.querySelectorAll('.meal-tag')].map(e => e.textContent).join(), text: [...on.querySelectorAll('p')].map(e => e.textContent).join(' / '),
          hearts: on.querySelectorAll('.heart').length, today: !q('#meal-today').hidden, next: !q('#meal-next').hidden && !q('#meal-next').disabled, prev: !q('#meal-prev').hidden && !q('#meal-prev').disabled, h: q('#meal-box').getBoundingClientRect().height };
      });
      const still = () => p.evaluate(() => Promise.all([...document.querySelectorAll('.meal-slide')].flatMap(e => e.getAnimations()).map(a => a.finished)));
      let m = await M();
      const h0 = m.h;
      ok(m.title === '오늘의 급식메뉴' && m.n === 3 && m.tags === '점심' && m.text === '혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스' && m.hearts === 1 && !m.today && !m.prev && m.next, 'meal: lunch alone in the morning, three pages', JSON.stringify(m));
      ok((await txt(p, '#meal-box')).replace(/ \d+ /, ' ') === '오늘의 급식메뉴 점심 혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스', 'meal: only the page on screen is read', await txt(p, '#meal-box'));
      await p.click('#meal-next'); await still();
      m = await M();
      ok(m.title === '오늘의 급식메뉴' && m.tags === '저녁' && m.text === '흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치' && m.hearts === 1 && !m.today && Math.abs(m.h - h0) < 1, 'meal: › → dinner, same height', JSON.stringify(m));
      await fits(p, 'meal: dinner');
      await p.click('#meal-next'); await still();
      m = await M();
      ok(m.title === '월요일 급식메뉴' && m.tags === '점심' && m.text === '카레라이스, 유부장국' && m.hearts === 0 && m.today && !m.next && Math.abs(m.h - h0) < 1, 'meal: › → the next school day (no dinner that day: last page)', JSON.stringify(m));
      await fits(p, 'meal: next day');
      await shot(p, 'meal-next');
      await p.click('#meal-today'); await still();
      m = await M();
      ok(m.title === '오늘의 급식메뉴' && m.tags === '점심' && !m.today, 'meal: 오늘 → back to lunch', JSON.stringify(m));
      await p.click('#meal-next'); await p.click('#meal-next');
      await p.clock.runFor(61000);
      m = await M();
      ok(m.title === '오늘의 급식메뉴' && m.tags === '점심', 'meal: a minute untouched → back by itself', JSON.stringify(m));
      // 점심·저녁 함께 보기를 켠 반: 하루가 한 장
      await p.evaluate(() => { window.__data.on = { mealboth: true }; window.boardUpdate(); });
      m = await M();
      ok(m.n === 2 && m.tags === '점심,저녁' && m.text === '혼합잡곡밥, 유부된장국, 돈육보쌈, 배추김치, 쥬스 / 흑향미밥, 햄섞어찌개, 스크램블드에그, 백김치' && m.hearts === 2, 'meal: both together when the class turned it on', JSON.stringify(m));
      await fits(p, 'meal: both');
      await p.click('#meal-next'); await still();
      m = await M();
      ok(m.title === '월요일 급식메뉴' && m.tags === '점심' && m.today, 'meal: both → the next day has its lunch only', JSON.stringify(m));
      await p.click('#meal-today');
      await p.evaluate(() => { window.__data.on = null; window.boardUpdate(); });
      // 다음 급식일이 없는 자료(예전 앱)에서는 오늘 것만
      await p.evaluate(() => { window.__keepNext = window.__data.meals.next; delete window.__data.meals.next; window.boardUpdate(); });
      m = await M();
      ok(m.n === 2 && m.tags === '점심' && m.next, 'meal: without next-day data only today is listed', JSON.stringify(m));
      await p.evaluate(() => { window.__data.meals.next = window.__keepNext; window.boardUpdate(); });
      ok((await M()).n === 3, 'meal: next-day data again');
    }
    ok(!(await vis(p, '#ac-box')) && !(await vis(p, '#bday-box')) && !(await vis(p, '#letter-box')), 'panels without data are gone');
    // 학사일정(나이스)은 칸 없이, 가장 가까운 시험과 방학만 머리줄에
    ok(await p.locator('#sched-box, #sched').count() === 0, 'no school schedule panel');
    ok(await txt(p, '#ddays') === '2학기 2차 지필평가 D-4 겨울방학 D-20', 'next exam and vacation count down in the header', await txt(p, '#ddays'));
    ok(await txt(p, '#tt-title') === '오늘 시간표' && await vis(p, '#tt-box'), 'timetable column on the right');
    // 시간표 칸을 옆으로 밀면 다음 등교일 시간표가 보이고, 반대로 밀면 돌아온다 (단추는 없다)
    {
      const ttSwipe = async dx => { const r = await p.locator('#tt').boundingBox(), w = (await p.locator('.board').boundingBox()).width, x = r.x + r.width / 2, y = r.y + r.height / 2;
        await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx * w * .04, y, { steps: 3 }); await p.mouse.move(x + dx * w * .08, y, { steps: 3 }); await p.mouse.up(); };
      ok(await p.locator('#tt-box button').count() === 0, 'timetable: no buttons in the column');
      await ttSwipe(-1);
      ok(/^(내일|.요일) 시간표$/.test(await txt(p, '#tt-title')) && await p.locator('#tt-box.next').count() === 1 && await p.locator('#tt li.now, #tt li.past').count() === 0
        && !(await p.evaluate(() => document.querySelector('.board').classList.contains('on-cal'))), 'timetable: swipe left shows the next school day (the calendar stays shut)', await txt(p, '#tt-box'));
      await ttSwipe(1);
      ok(await txt(p, '#tt-title') === '오늘 시간표' && await p.locator('#tt li.now').count() === 1, 'timetable: swipe right → back to today');
    }
    ok(!(await vis(p, '#album')) && await p.locator('#col-side #ac-box').count() === 1, 'no photos → no album, original layout');
    const perf = await txt(p, '#perf');
    ok(perf.includes('D-1') && perf.includes('수학') && perf.includes('D-4') && perf.includes('국어 독서 보고서 제출'), 'perfs registered on the board', perf);
    ok(!(await vis(p, '#home-label')) || (await txt(p, '#home-label')) === '', 'no status text when all is well');
    ok(!(await vis(p, '#btn-show')) && await vis(p, '#widget'), 'shown in the break');
    await fits(p, 'real data');
    await shot(p, 'normal');

    // 버튼은 앱으로 넘어간다. 설정 버튼은 손이 닿는 맨 아래 줄에
    const sg = await p.locator('#btn-settings').boundingBox();
    ok(sg && sg.y + sg.height / 2 > 1080 * .93 && sg.x < 1920 * .3, 'settings button sits at the bottom left', JSON.stringify(sg));
    // "설정"을 누르면 그 위에 칸이 뜬다(공지 글자 크기와 "앱 설정"). 앱의 설정 화면은 "앱 설정"을 눌러야 열린다
    await p.click('#btn-settings');
    const sp = await p.evaluate(() => { const R = s => document.querySelector(s).getBoundingClientRect(), pop = R('#set-pop'), a = R('#btn-app-settings'), b = R('#btn-settings');
      return { shown: !document.getElementById('set-pop').hidden, above: pop.bottom <= b.top + 1 && pop.left >= 0, app: a.width > 0 && a.left < b.right + b.width && a.top > innerHeight * .8, steps: document.querySelectorAll('#size-pips i').length, calls: window.__calls.length }; });
    ok(sp.shown && sp.above && sp.app && sp.steps === 5 && sp.calls === 0, 'settings opens a small row just above the button (app settings, notice text size) and calls nothing yet', JSON.stringify(sp));
    await shot(p, 'settings-row');
    await p.click('#btn-app-settings');
    ok(!(await vis(p, '#set-pop')), 'opening the app settings closes the row');
    await p.click('#btn-add');
    ok(JSON.stringify(await calls(p)) === '["openSettings","addPerf"]', 'buttons call the app', JSON.stringify(await calls(p)));
    ok(!(await vis(p, '#form')), 'the example form stays closed in the app');

    // 알림판이 칠판의 홈 화면이면 "원래 홈" 단추가 설정 옆에 생기고, 누르면 앱이 칠판 회사 홈 화면을 연다
    ok(!(await vis(p, '#btn-home')), 'no home button unless the board is the home');
    await p.evaluate(() => { window.__data.home = true; window.boardUpdate(); });
    const hb = await p.locator('#btn-home').boundingBox();
    ok(await vis(p, '#btn-home') && await txt(p, '#btn-home') === '원래 홈' && hb.y + hb.height / 2 > 1080 * .93 && hb.x < 1920 * .3 && hb.x > sg.x,
      'home button sits next to the settings button at the bottom left', JSON.stringify([sg, hb]));
    await fits(p, 'home button');
    await p.click('#btn-home');
    ok((await calls(p)).includes('openHome'), 'home button calls the app');
    await p.evaluate(() => { delete window.ClassBoard.openHome; window.boardUpdate(); });
    ok(!(await vis(p, '#btn-home')), 'an older app without openHome: no home button');
    await p.evaluate(() => { window.__data.home = false; window.boardUpdate(); });

    // 앱이 자료가 바뀌었다고 알리면 바로 다시 그린다
    await p.evaluate(() => {
      window.__data.notices = [{ text: '종례가 10분 늦어집니다', urgent: false, due: '' }];
      window.__data.perfs = [];
      window.boardUpdate();
    });
    ok(await notes(p) === '종례가 10분 늦어집니다', 'redraws on boardUpdate()');
    ok(!(await vis(p, '#perf-box')) && await vis(p, '#btn-add-empty'), 'with no perfs only the small add button stays');
    await fits(p, 'after update');

    // QR 공지: 입력 페이지가 "내용 + 주소"로 저장한 공지를 앱이 그대로 주면, 주소 글자 대신 QR코드를 그린다. 여러 건이면 크게 볼 때 넘겨 본다
    ok(await p.locator('button.qr').count() === 0 && !(await vis(p, '#btn-qr')), 'no QR code without an address');
    {
      const asked = []; const note = r => asked.push(r.url()); p.on('request', note);
      await p.evaluate(() => {
        window.__data.notices = [
          { text: '만족도 조사 https://example.com/s1', urgent: true, due: '2026-12-11' },
          { text: '종례가 10분 늦어집니다', urgent: false, due: '' },
          { text: 'https://example.org/only', urgent: false, due: '' },
          { text: '수학여행 안내(https://example.net/trip?a=1&b=%EA%B0%80)를 보세요.', urgent: false, due: '' },
          { text: 'https://example.com/abc로 접속', urgent: false, due: '' },
          { text: '주소가 아닌 글 www.example.com 과 깨진 주소 https://', urgent: false, due: '' },
        ];
        window.boardUpdate();
      });
      const rows = await p.locator('#view-normal .rows li').evaluateAll(l => l.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
      ok(JSON.stringify(rows) === JSON.stringify(['긴급 만족도 조사 D-1', '종례가 10분 늦어집니다', 'example.org', '수학여행 안내( )를 보세요.', '로 접속', '주소가 아닌 글 www.example.com 과 깨진 주소 https://'].map((t, i) => i ? t : rows[0])) && /^긴급 ?만족도 조사 ?D-1$/.test(rows[0]),
        'the address is taken out of the text; an address alone shows the site name; a broken one stays as text', JSON.stringify(rows));
      ok(await p.locator('#view-normal .rows li.has-qr').count() === 4 && await p.locator('#view-normal .rows button.qr').count() === 4 && await vis(p, '#btn-qr'), 'four notices carry a QR code');
      const sizes = await p.locator('#view-normal .rows button.qr svg').evaluateAll(l => l.map(e => +e.getAttribute('viewBox').split(' ')[2] - 8));
      ok(sizes.every(n => n >= 21 && (n - 17) % 4 === 0) && sizes[2] > sizes[3], 'each address gets a code of its own size (a longer address, a larger one)', JSON.stringify(sizes));
      await fits(p, 'qr notices');
      await shot(p, 'qr');
      await p.locator('#view-normal .rows button.qr').nth(1).click();
      ok(await vis(p, '#qr-big') && await txt(p, '#qr-title') === 'example.org' && await txt(p, '#qr-n') === '2 / 4' && await vis(p, '#qr-prev') && await vis(p, '#qr-next'), 'the tapped one opens large, with paging for several', await txt(p, '#qr-n'));
      const code = await p.locator('#qr-code').boundingBox(), acts = await p.locator('#qr-close').boundingBox();
      ok(Math.abs(code.width - code.height) < 1.5 && Math.abs(code.width - 1920 * .36) < 2 && acts.y > 1080 * .6, 'the large code is 36% of the width; its buttons are low', JSON.stringify([code, acts]));
      await p.click('#qr-next');
      ok(await txt(p, '#qr-title') === '수학여행 안내( )를 보세요.' && await txt(p, '#qr-n') === '3 / 4' && await p.locator('#qr-code').getAttribute('data-url') === 'https://example.net/trip?a=1&b=%EA%B0%80', 'next: the third; the closing bracket and the Korean after it are not part of the address', await p.locator('#qr-code').getAttribute('data-url'));
      await p.click('#qr-next');
      ok(await txt(p, '#qr-title') === '로 접속' && await p.locator('#qr-code').getAttribute('data-url') === 'https://example.com/abc', 'Korean glued to the address ends it', await p.locator('#qr-code').getAttribute('data-url'));
      await p.click('#qr-next');
      ok(await txt(p, '#qr-n') === '1 / 4' && await txt(p, '#qr-title') === '만족도 조사', 'next wraps around to the first');
      await p.click('#qr-prev'); await p.click('#qr-prev');
      ok(await txt(p, '#qr-n') === '3 / 4', 'previous wraps around from the first');
      await shot(p, 'qr-big');
      // 크게 보는 동안 다른 공지가 올라와 차례가 바뀌어도 보던 것을 그대로 본다. 그 공지가 내려가면 닫힌다
      await p.evaluate(() => { window.__data.notices.splice(0, 1); window.boardUpdate(); });
      ok(await vis(p, '#qr-big') && await txt(p, '#qr-n') === '2 / 3' && await txt(p, '#qr-title') === '수학여행 안내( )를 보세요.', 'keeps showing the same code when the list changes', await txt(p, '#qr-n'));
      await p.evaluate(() => { window.__data.notices = window.__data.notices.filter(n => !n.text.includes('수학여행')); window.boardUpdate(); });
      ok(!(await vis(p, '#qr-big')) && await vis(p, '#btn-qr') && await p.locator('#view-normal .rows button.qr').count() === 2, 'closes when that notice is gone');
      await p.evaluate(() => { window.__data.notices = [{ text: '종례가 10분 늦어집니다', urgent: false, due: '' }]; window.boardUpdate(); });
      ok(!(await vis(p, '#btn-qr')) && await p.locator('button.qr').count() === 0 && await notes(p) === '종례가 10분 늦어집니다', 'back to plain notices');
      ok(asked.every(u => !/^https?:/.test(u)), 'the board never opens the addresses', JSON.stringify(asked));
      p.off('request', note);
    }

    // 즐겨찾는 앱: 고른 것이 없으면 줄도 없고 앱에 묻지도 않는다. 고르면 알림판 아래 가운데에 놓이고, 누르면 앱이 연다
    ok(!(await vis(p, '#dock')) && await p.evaluate(() => window.__appsAsked) === 0 && !(await p.evaluate(() => document.querySelector('.board').classList.contains('has-dock'))), 'no favourite apps → no dock, app not asked');
    const icon = color => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="${color}"/></svg>`).toString('base64');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web,com.example.slides'; window.boardUpdate(); },
      [{ pkg: 'com.example.web', label: '인터넷', icon: icon('#5b8') }, { pkg: 'com.example.slides', label: '발표 자료', icon: icon('#db5') }]);
    const dk = await p.evaluate(() => {
      const d = document.querySelector('#dock'), B = document.querySelector('.board').getBoundingClientRect(), r = d.getBoundingClientRect(), w = document.querySelector('#widget').getBoundingClientRect();
      return { n: d.querySelectorAll('button').length, names: [...d.querySelectorAll('.name')].map(e => e.textContent).join(), center: Math.abs((r.left + r.right) / 2 - B.width / 2), bottom: B.bottom - r.bottom, below: r.top >= w.bottom - 1, h: r.height / B.width * 100 };
    });
    ok(dk.n === 2 && dk.names === '인터넷,발표 자료' && dk.center < 2 && dk.bottom >= 0 && dk.below && dk.h > 2.5, 'favourite apps at the bottom centre, below the board', JSON.stringify(dk));
    // 10개(앱 3.9부터 고를 수 있는 만큼)도 한 줄에 들어가고, 왼쪽 단추들(설정, 원래 홈, 다시 가리기, QR 크게 등을 모두 띄워도)과 겹치지 않는다
    {
      const ten = Array.from({ length: 10 }, (_, i) => ({ pkg: 'com.example.t' + i, label: '앱 ' + i, icon: icon(['#5b8', '#db5', '#e88', '#8ad', '#b9e', '#9c9', '#ca7', '#7bc', '#d9a', '#aa8'][i]) }));
      await p.evaluate(a => { window.__keep = window.__apps; window.__apps = a; window.__data.appsKey = a.map(x => x.pkg).join(','); window.boardUpdate(); }, ten);
      const t = await p.evaluate(() => {
        for (const id of ['btn-settings', 'btn-home', 'btn-swap', 'btn-hide', 'btn-qr', 'btn-seen']) { const b = document.getElementById(id); b.dataset.was = b.hidden ? '1' : ''; b.hidden = false; }
        const swapText = document.getElementById('btn-swap').textContent;
        document.getElementById('btn-swap').textContent = '종례 화면 보기';
        const d = document.querySelector('#dock'), B = document.querySelector('.board').getBoundingClientRect(), r = d.getBoundingClientRect();
        const btns = [...document.querySelectorAll('.foot-start .small-btn')].map(b => b.getBoundingClientRect());
        const icons = [...d.querySelectorAll('img')].map(i => i.getBoundingClientRect());
        const sb = document.getElementById('btn-seen').getBoundingClientRect(); // 오른쪽 끝의 "긴급 확인"
        const cb = document.getElementById('btn-cal').getBoundingClientRect(); // 그 오른쪽의 학급 달력 단추
        const res = { n: icons.length, inBoard: r.left >= B.left && r.right <= B.right, clear: btns.every(b => b.right <= r.left), seenClear: sb.left >= r.right && sb.right <= cb.left && cb.right <= B.right && sb.width > 0 && cb.width > 0, oneRow: new Set(icons.map(i => Math.round(i.top))).size === 1,
          iconsInside: [...d.querySelectorAll('button')].every((b, i) => icons[i].right <= b.getBoundingClientRect().right + 1), size: icons[0].width / B.width * 100, square: icons.every(i => Math.abs(i.width - i.height) < 1) };
        for (const id of ['btn-settings', 'btn-home', 'btn-swap', 'btn-hide', 'btn-qr', 'btn-seen']) { const b = document.getElementById(id); b.hidden = b.dataset.was === '1'; }
        document.getElementById('btn-swap').textContent = swapText;
        return res;
      });
      // 모든 단추가 한꺼번에 뜨는 일은 없지만("종례 화면 보기"와 "다시 가리기"는 서로 다른 때에 뜬다), 그때에도 겹치지 않고 아이콘만 작아진다
      ok(t.n === 10 && t.inBoard && t.clear && t.seenClear && t.oneRow && t.iconsInside && t.size > 1.7 && t.square, 'ten favourite apps stay in one row between every left-hand button and the urgent-confirm and calendar buttons (icons shrink a little, nothing overlaps)', JSON.stringify(t));
      // 흔한 경우(설정, 원래 홈, QR 크게, 긴급 확인)에는 아이콘이 제 크기다
      const usual = await p.evaluate(() => {
        const ids = ['btn-settings', 'btn-home', 'btn-qr', 'btn-seen'];
        for (const id of ids) { const b = document.getElementById(id); b.dataset.was = b.hidden ? '1' : ''; b.hidden = false; }
        const d = document.querySelector('#dock'), B = document.querySelector('.board').getBoundingClientRect(), r = d.getBoundingClientRect(), i = d.querySelector('img').getBoundingClientRect();
        const sb = document.getElementById('btn-seen').getBoundingClientRect(), left = [...document.querySelectorAll('.foot-start .small-btn')].map(b => b.getBoundingClientRect()).filter(b => b.width);
        const cb = document.getElementById('btn-cal').getBoundingClientRect();
        const res = { size: i.width / B.width * 100, clear: left.every(b => b.right <= r.left) && sb.left >= r.right && sb.right <= cb.left && cb.width > 0 && cb.right <= B.right };
        for (const id of ids) { const b = document.getElementById(id); b.hidden = b.dataset.was === '1'; }
        return res;
      });
      ok(usual.size > 3.3 && usual.clear, 'with the usual buttons (settings, home, QR, urgent confirm, calendar) ten icons keep their full size', JSON.stringify(usual));
      // 실제로 가장 붐비는 때: 위의 단추에 "종례 화면 보기"나 "다시 가리기" 하나가 더 뜬다
      for (const extra of ['btn-swap', 'btn-hide']) {
        const busy = await p.evaluate(extra => {
          const ids = ['btn-settings', 'btn-home', 'btn-qr', 'btn-seen', extra];
          for (const id of ids) { const b = document.getElementById(id); b.dataset.was = b.hidden ? '1' : ''; b.hidden = false; }
          const sw = document.getElementById('btn-swap'), swapText = sw.textContent; sw.textContent = '종례 화면 보기';
          const d = document.querySelector('#dock'), B = document.querySelector('.board').getBoundingClientRect(), r = d.getBoundingClientRect(), i = d.querySelector('img').getBoundingClientRect();
          const sb = document.getElementById('btn-seen').getBoundingClientRect(), cb = document.getElementById('btn-cal').getBoundingClientRect(), left = [...document.querySelectorAll('.foot-start .small-btn')].map(b => b.getBoundingClientRect()).filter(b => b.width);
          const res = { size: i.width / B.width * 100, clear: left.every(b => b.right <= r.left) && sb.left >= r.right && sb.right <= cb.left && cb.right <= B.right };
          for (const id of ids) { const b = document.getElementById(id); b.hidden = b.dataset.was === '1'; }
          sw.textContent = swapText;
          return res;
        }, extra);
        ok(busy.size > 2.6 && busy.clear, `the busiest real row (usual buttons + ${extra}): ten icons stay a good size`, JSON.stringify(busy));
      }
      await p.evaluate(() => { window.__apps = window.__keep; window.__data.appsKey = window.__apps.map(x => x.pkg).join(','); window.boardUpdate(); });
    }
    await p.click('#dock button:has-text("발표 자료")');
    ok((await calls(p)).includes('launch:com.example.slides'), 'tapping an app asks the app to open it', JSON.stringify(await calls(p)));
    const asked = await p.evaluate(() => window.__appsAsked);
    await p.evaluate(() => window.boardUpdate());
    ok(await p.evaluate(() => window.__appsAsked) === asked, 'icons are not fetched again on every update');
    await p.evaluate(() => window.boardApps());
    ok(await p.evaluate(() => window.__appsAsked) === asked + 1, 'boardApps() (back from settings) fetches them again');
    await fits(p, 'with favourite apps');
    await shot(p, 'dock');

    // 즐겨찾는 앱은 옆으로 끌어 자리를 바꾼다. 끌다가 놓은 것은 누른 것이 아니다
    const dockNames = () => p.evaluate(() => [...document.querySelectorAll('#dock .name')].map(e => e.textContent).join());
    const dockBox = async name => (await p.locator(`#dock button:has-text("${name}")`).boundingBox());
    const dragApp = async (name, toName, side) => {
      await p.evaluate(() => document.querySelector('#dock').scrollIntoView({ block: 'center', inline: 'center' }));
      const a = await dockBox(name), t = await dockBox(toName);
      await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await p.mouse.down();
      const x = side === 'after' ? t.x + t.width * .85 : t.x + t.width * .15;
      await p.mouse.move((a.x + a.width / 2 + x) / 2, a.y + a.height / 2, { steps: 6 });
      await p.mouse.move(x, a.y + a.height / 2, { steps: 6 });
      const mid = await p.evaluate(n => { const b = [...document.querySelectorAll('#dock button')].find(x => x.textContent.includes(n)); const r = b.getBoundingClientRect(); return { drag: b.classList.contains('drag'), cx: r.left + r.width / 2 }; }, name);
      await p.mouse.up();
      return { mid, x };
    };
    {
      const before = (await calls(p)).length, askedBefore = await p.evaluate(() => window.__appsAsked);
      const g = await dragApp('인터넷', '발표 자료', 'after');
      const after = (await calls(p)).slice(before);
      ok(g.mid.drag && await dockNames() === '발표 자료,인터넷', 'dragging swaps the two apps', await dockNames());
      ok(after.join('|') === 'reorder:["com.example.slides","com.example.web"]', 'the new order is sent to the app, and the drop does not open the app', JSON.stringify(after));
      await p.evaluate(() => window.boardUpdate());
      ok(await dockNames() === '발표 자료,인터넷' && await p.evaluate(() => window.__appsAsked) === askedBefore, 'after the app stores the order nothing is fetched again');
      await p.waitForTimeout(450);
      await p.click('#dock button:has-text("인터넷")');
      ok((await calls(p)).slice(-1)[0] === 'launch:com.example.web', 'a tap still opens the app after a drag');
      // 칠판은 손가락으로 끈다
      const cdp = await p.context().newCDPSession(p);
      const a = await dockBox('인터넷'), t = await dockBox('발표 자료'), y = a.y + a.height / 2, x0 = a.x + a.width / 2, x1 = t.x + t.width * .15;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y: y + (i % 2) }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      ok(await dockNames() === '인터넷,발표 자료' && (await calls(p)).slice(-1)[0] === 'reorder:["com.example.web","com.example.slides"]', 'dragging with a finger works too', await dockNames() + ' ' + (await calls(p)).slice(-1)[0]);
      await cdp.detach();
    }
    // 방과후: 강좌 하나 휴강 / 모두 휴강 + 하는 강좌
    await p.evaluate(() => { window.__data.after = { all: false, off: ['영어 회화', '코딩 기초'], keep: [] }; window.boardUpdate(); });
    ok(await txt(p, '#ac-text') === '영어 회화, 코딩 기초' && !(await vis(p, '#ac-keep')), 'afterschool: cancelled courses', await txt(p, '#ac-box'));
    await p.evaluate(() => { window.__data.after = { all: true, off: [], keep: ['수학 심화'] }; window.boardUpdate(); });
    ok(await txt(p, '#ac-text') === '오늘은 수학 심화만 수업합니다' && await txt(p, '#ac-keep') === '다른 강좌는 모두 휴강입니다', 'afterschool: all cancelled, what still runs comes first', await txt(p, '#ac-box'));
    await p.evaluate(() => { window.__data.after = { all: true, off: [], keep: ['영어 회화', '코딩 기초'] }; window.boardUpdate(); });
    ok(await txt(p, '#ac-text') === '오늘은 영어 회화, 코딩 기초만 수업합니다', 'afterschool: two courses still run', await txt(p, '#ac-box'));
    await p.evaluate(() => { window.__data.after = { all: true, off: [], keep: [] }; window.boardUpdate(); });
    ok(await txt(p, '#ac-text') === '오늘은 모두 휴강입니다' && !(await vis(p, '#ac-keep')), 'afterschool: all cancelled, nothing runs');
    await fits(p, 'afterschool all cancelled');
    await p.evaluate(() => { delete window.__data.after; window.boardUpdate(); });
    ok(!(await vis(p, '#ac-box')), 'afterschool: nothing cancelled → panel gone');

    // 앨범: 앱이 주는 사진 주소(https://classboard.local/photo/...)를 읽으면 오른쪽 위에, 방과후·생일은 공지 아래로
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFElEQVR4nGP4z8DAwMDAxMDAwMAACQsBAqXHZ+IAAAAASUVORK5CYII=', 'base64');
    await p.route('https://classboard.local/photo/**', r => r.request().url().includes('missing') ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ status: 200, contentType: 'image/png', body: png }));
    await p.evaluate(() => {
      window.__data.after = { all: false, off: ['영어 회화'], keep: [] };
      window.__data.birthdays = [{ name: '김민지', date: '2026-12-10' }];
      window.__data.photos = [{ src: 'https://classboard.local/photo/cloud-abcd.jpg', w: 4, h: 3 }];
      window.boardUpdate();
    });
    await p.waitForFunction(() => document.querySelector('#frames .frame') && !document.querySelector('#frames').hidden, null, { timeout: 5000 }).catch(() => {});
    const al = await p.evaluate(() => {
      const f = document.querySelector('#frames .frame').getBoundingClientRect(), A = document.querySelector('#album').getBoundingClientRect();
      return { album: !document.querySelector('#album').hidden, frame: !document.querySelector('#frames').hidden && document.querySelectorAll('#frames .frame').length === 1, inside: f.left >= A.left && f.right <= A.right && f.top >= A.top && f.bottom <= A.bottom,
        main: [...document.querySelectorAll('#col-main > .zone')].filter(z => !z.hidden).map(z => z.id || 'notice').join(), side: [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id).join() };
    });
    ok(al.album && al.frame && al.inside && al.main === 'more-box,ac-box,bday-box' && al.side === 'album,meal-box', 'album top right, afterschool and birthday under the notices', JSON.stringify(al));
    await fits(p, 'with album');
    await shot(p, 'album');
    // 읽지 못하는 사진이면 앨범 없이 원래대로
    await p.evaluate(() => { window.__data.photos = [{ src: 'https://classboard.local/photo/cloud-missing.jpg', w: 4, h: 3 }]; window.boardUpdate(); });
    await p.waitForFunction(() => document.querySelector('#album').hidden, null, { timeout: 5000 }).catch(() => {});
    ok(!(await vis(p, '#album')) && await p.locator('#col-side #bday-box').count() === 1, 'a photo that does not load → original layout');
    p.errs = p.errs.filter(e => !/status of 404/.test(e)); // 일부러 없는 사진을 읽게 한 것
    await p.evaluate(() => { delete window.__data.photos; delete window.__data.after; delete window.__data.birthdays; window.boardUpdate(); });

    // 포스터 공지: 앱이 받아 둔 그림(https://classboard.local/photo/poster-…)이 그 공지 줄 끝에 작은 그림으로 붙고, 앨범 칸에 걸린다. 누르면 크게
    await p.evaluate(() => { window.__keepNotices = window.__data.notices; window.__data.notices = [{ id: 'n1', text: '반티 사이즈 조사' }, { id: 'n2', text: '체육복 챙겨 오기', poster: { src: 'https://classboard.local/photo/poster-7.jpg', w: 1200, h: 1697 } }]; window.boardUpdate(); });
    await p.waitForFunction(() => document.querySelector('#frames .frame.sheet img') && document.querySelector('#frames .frame.sheet img').complete, null, { timeout: 5000 }).catch(() => {});
    const po = await p.evaluate(() => {
      const r = e => e.getBoundingClientRect(), marks = [...document.querySelectorAll('#view-normal .rows .pmark')], li = marks[0] && marks[0].closest('li'), sheet = document.querySelector('#frames .frame.sheet');
      if (!li || !sheet) return { marks: marks.length, sheet: !!sheet };
      const m = r(marks[0]), L = r(li), f = r(sheet), A = r(document.querySelector('#album')), meal = r(document.querySelector('#meal-box'));
      return { marks: marks.length, line: li.textContent.trim(), inLine: m.top >= L.top - 1 && m.bottom <= L.bottom + 1 && m.right <= L.right + 1 && m.left > L.left + L.width / 2,
        hung: f.left >= A.left && f.right <= A.right && f.top >= A.top && f.bottom <= A.bottom, shape: +(f.width / f.height).toFixed(2), mealBelow: meal.top >= A.bottom - 1,
        side: [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id).join(), low: !document.querySelector('#btn-poster').hidden };
    });
    ok(po.marks === 1 && po.line === '체육복 챙겨 오기' && po.inLine && po.hung && Math.abs(po.shape - .71) < .03 && po.mealBelow && po.side === 'album,meal-box' && po.low,
      'poster: a small picture at the end of its line, the sheet hung in the album box above the meals, 포스터 크게 in the bottom row', JSON.stringify(po));
    await fits(p, 'with a poster');
    await shot(p, 'poster');
    await p.click('#view-normal .rows .pmark');
    ok(await vis(p, '#poster-big') && (await p.getAttribute('#poster-big-img', 'src')).endsWith('/photo/poster-7.jpg') && !(await vis(p, '#poster-n')), 'poster: the small picture opens it large (one poster: no paging)');
    await p.keyboard.press('Escape');
    ok(!(await vis(p, '#poster-big')), 'poster: Esc closes it');
    await p.click('#frames .frame.sheet');
    ok(await vis(p, '#poster-big'), 'poster: the hung sheet opens it too');
    await p.click('#poster-close');
    await p.click('#btn-poster');
    ok(await vis(p, '#poster-big'), 'poster: 포스터 크게 opens it');
    await p.click('#poster-close');
    ok(!(await vis(p, '#poster-big')), 'poster: 닫기');
    await p.evaluate(() => { delete window.__data.notices[1].poster; window.boardUpdate(); });
    await p.waitForFunction(() => document.querySelector('#album').hidden, null, { timeout: 5000 }).catch(() => {});
    ok(!(await vis(p, '#album')) && !(await vis(p, '#btn-poster')) && await p.locator('#view-normal .rows .pmark').count() === 0, 'poster gone → no album box, no button');
    await p.evaluate(() => { window.__data.notices = window.__keepNotices; window.boardUpdate(); });

    // 자료를 읽지 못하면 마지막 화면을 그대로 둔다
    await p.evaluate(() => { window.__data = '{broken'; window.boardUpdate(); });
    ok(await notes(p) === '종례가 10분 늦어집니다', 'keeps the last data when the app answers nonsense');
    ok(p.errs.length === 0, 'no page errors', JSON.stringify(p.errs));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 실제 자료, 수업 중 → 쉬는 시간 → 종례
  {
    const p = await open(real, T('10:44'));
    console.log('[real data, through the day]');
    ok(await vis(p, '#widget') && !(await vis(p, '#btn-show')), '10:44 still shown (class began 4 min ago)');
    await p.clock.runFor(60000);
    ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show'), '10:45 hidden by itself');
    const bb = await p.locator('#btn-show').boundingBox();
    ok(Math.abs(bb.x + bb.width / 2 - 960) < 2 && bb.y + bb.height / 2 > 1080 * .8, 'show button sits at the bottom centre (in reach)', JSON.stringify(bb));
    await shot(p, 'hidden');
    await p.click('#btn-show');
    ok(await vis(p, '#widget') && await vis(p, '#btn-hide'), 'tap shows it again');
    ok(await txt(p, '#tt li.now') === '3교시 영어', 'current period', await txt(p, '#tt li.now'));
    await p.clock.runFor(46 * 60000); // 11:31
    ok(await vis(p, '#widget') && !(await vis(p, '#btn-hide')), '11:31 break: shown, no hide button');
    await p.clock.runFor(15 * 60000); // 11:46
    ok(!(await vis(p, '#widget')), '11:46 next class hides it again');
    await p.context().close();

    const q = await open(real, T('16:09'));
    await q.clock.runFor(60000); // 16:10: 7교시 끝. 청소 구역 자료가 없으니 평소 화면
    ok(await vis(q, '#widget') && await vis(q, '#view-normal') && !(await vis(q, '#view-clean')), '16:10 no cleaning screen without zones');
    await q.clock.runFor(3 * 60000); // 16:13
    ok(await vis(q, '#view-closing') && !(await vis(q, '#view-normal')), '16:13 closing screen');
    ok(await txt(q, '#view-tag') === '종례', 'closing tag');
    ok((await txt(q, '#closing-rows')).includes('체육복 챙겨 오기'), 'closing shows the notices');
    ok(await txt(q, '#closing-tt-label') === '내일 시간표', 'closing label', await txt(q, '#closing-tt-label'));
    ok(await txt(q, '#closing-tt') === '1교시 수학 2교시 국어 3교시 통합과학 4교시 영어 5교시 체육 6교시 한국사', 'tomorrow from the app data', await txt(q, '#closing-tt'));
    const nextOn = await vis(q, '#closing-next-box');
    ok(nextOn ? !(await vis(q, '#bottom')) && /공지$/.test(await txt(q, '#closing-next-label')) : await vis(q, '#perf-box'),
      'closing: with a tomorrow panel the bottom strips step aside, otherwise they stay', JSON.stringify([nextOn, nextOn && await txt(q, '#closing-next')]));
    await fits(q, 'closing');
    await shot(q, 'closing');
    await q.clock.runFor(17 * 60000); // 16:30
    ok(await vis(q, '#view-normal') && !(await vis(q, '#view-closing')), '16:30 back to normal');
    ok(await txt(q, '#tt-title') === '내일 시간표' && await txt(q, '#tt') === '1교시 수학 2교시 국어 3교시 통합과학 4교시 영어 5교시 체육 6교시 한국사'
      && await q.locator('#tt li.past, #tt li.now').count() === 0, 'after the last period the timetable column shows tomorrow', await txt(q, '#tt-box'));
    { const r = await q.locator('#tt').boundingBox(), w = (await q.locator('.board').boundingBox()).width, x = r.x + r.width / 2, y = r.y + r.height / 2;
      await q.mouse.move(x, y); await q.mouse.down(); await q.mouse.move(x + w * .04, y, { steps: 3 }); await q.mouse.move(x + w * .08, y, { steps: 3 }); await q.mouse.up(); }
    ok(await txt(q, '#tt-title') === '오늘 시간표' && await q.locator('#tt li.past').count() > 0 && await q.locator('#tt li.now').count() === 0, 'after school: swipe right still shows today (all over)', await txt(q, '#tt-box'));
    await q.clock.runFor(61000);
    ok(await txt(q, '#tt-title') === '내일 시간표', 'after school: a minute later it is tomorrow again', await txt(q, '#tt-title'));
    ok(q.errs.length === 0, 'no page errors', JSON.stringify(q.errs));
    await q.context().close();
  }

  // ---------------------------------------------------------------- 아무것도 연결하지 않은 칠판
  {
    const empty = { className: '', status: '아직 연결한 것이 없습니다. 오른쪽 위 ‘설정’에서 시간표와 반을 연결해 주세요.', clockOffset: 0, lessons: null, notices: [], perfs: [] };
    const p = await open(empty, T('10:50'));
    console.log('[nothing connected, 10:50]');
    ok(await vis(p, '#widget') && !(await vis(p, '#btn-show')), 'no timetable: never hidden');
    ok(!(await vis(p, '#tt')) || (await txt(p, '#tt')) === '', 'no timetable strip');
    ok(await notes(p) === '공지가 없습니다', 'empty notice text', await notes(p));
    ok(!(await vis(p, '#col-side')) || !(await vis(p, '#meal-box')), 'no meal panel');
    ok(!(await vis(p, '#sched-box')) && !(await vis(p, '#ddays')), 'no schedule panel, no d-days');
    ok((await txt(p, '#home-label')).startsWith('아직 연결한 것이 없습니다'), 'status line tells what to do');
    ok(await vis(p, '#btn-settings') && await vis(p, '#btn-add-empty'), 'settings and add buttons are there');
    ok(await txt(p, '#time') === '10:50', 'clock runs');
    await fits(p, 'empty');
    await shot(p, 'empty');
    await p.clock.setFixedTime(new Date(T('16:15')));
    await p.evaluate(() => window.boardUpdate());
    ok(await vis(p, '#view-normal'), 'no closing screen when there is nothing to tell');
    ok(p.errs.length === 0, 'no page errors', JSON.stringify(p.errs));
    await p.context().close();

    // 앱이 아예 빈 것을 줘도 서 있다
    const q = await open({}, T('10:50'));
    ok(await notes(q) === '공지가 없습니다' && q.errs.length === 0, 'bare {} still draws', JSON.stringify(q.errs));
    await q.context().close();
  }

  // ---------------------------------------------------------------- 모의고사 날: 재적·응시·결시 손글씨
  {
    const mock = Object.assign({}, real, { day: 'mock', schedules: { mock: { items: [
      { no: '1교시', sub: '국어', start: '08:40', end: '10:00' }, { no: '2교시', sub: '수학', start: '10:30', end: '12:10' },
      { no: '', sub: '점심', start: '12:10', end: '13:00', rest: true }, { no: '3교시', sub: '영어', start: '13:10', end: '14:20' },
    ], clean: '16:10', closingEnd: '16:30' } } });
    const p = await open(mock, T('10:50'));
    console.log('[mock day, handwriting]');
    ok(await vis(p, '#view-mock') && (await p.locator('.tally-cell .zone-title').allInnerTexts()).join() === '재적,응시,결시', 'mock view with 재적, 응시, 결시');
    const cv = await p.locator('.tally-cell[data-key=total] canvas').boundingBox();
    ok(cv && cv.height / 1920 * 100 > 6, 'boxes are tall enough to write in', JSON.stringify(cv));
    // 펜으로 "1" 을 쓰듯이 (펜 입력)
    const cdp = await p.context().newCDPSession(p);
    const pen = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, radiusX: 1, radiusY: 1, force: .5 }] });
    await pen('touchStart', cv.x + cv.width / 2, cv.y + cv.height * .3);
    for (let i = 1; i <= 6; i++) await pen('touchMove', cv.x + cv.width / 2, cv.y + cv.height * (.3 + i * .08));
    await pen('touchEnd');
    const ink = await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.tally') || 'null'));
    ok(ink && ink.date === '2026-12-10' && (ink.ink.total || []).length === 1, 'a touch stroke is kept for today', JSON.stringify(ink).slice(0, 160));
    // 손바닥처럼 넓은 터치는 글씨가 아니다
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cv.x + cv.width * .7, y: cv.y + cv.height * .5, radiusX: 60, radiusY: 60 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cv.x + cv.width * .8, y: cv.y + cv.height * .6, radiusX: 60, radiusY: 60 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    ok((await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.tally')).ink.total.length)) === 1, 'a palm-sized touch does not write');
    await fits(p, 'mock with writing');
    await shot(p, 'mock-tally');
    // 다음 날이면 지난 글씨는 지워진다
    await p.clock.setFixedTime(new Date('2026-12-11T10:50:00+09:00'));
    await p.evaluate(() => window.boardUpdate());
    ok(!(await vis(p, '.tally-clear')) && (await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.tally')).date)) === '2026-12-11', 'yesterday’s writing is gone the next day');
    ok(p.errs.length === 0, 'no page errors', JSON.stringify(p.errs));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 토요일, 시계가 틀린 칠판, 예시 자료
  {
    const sat = Object.assign({}, real, { lessons: [], next: { label: '월요일', lessons: ['영어', '수학'] } });
    const p = await open(sat, '2026-12-12T16:15:00+09:00');
    console.log('[saturday / wrong clock / demo]');
    ok(await vis(p, '#view-normal') && await vis(p, '#widget'), 'saturday: no closing, no hiding');
    ok(await txt(p, '#tt-title') === '월요일 시간표' && await txt(p, '#tt') === '1교시 영어 2교시 수학', 'saturday: the timetable column shows Monday', await txt(p, '#tt-box'));
    await p.context().close();

    const off = Object.assign({}, real, { clockOffset: 3600000 });
    const q = await open(off, T('09:35'));
    ok(await txt(q, '#time') === '10:35', 'board clock one hour slow is corrected', await txt(q, '#time'));
    ok((await txt(q, '#tt li.now')).includes('3교시'), 'and the timetable follows the corrected time');
    await q.context().close();

    const d = await open({ demo: true, status: '예시 자료를 보여 주는 중입니다. 설정에서 끌 수 있습니다.' }, T('10:35'));
    ok(await vis(d, '#ac-box') && await vis(d, '#bday-box') && await vis(d, '#letter-box') && await vis(d, '#ddays'), 'demo shows every panel');
    ok((await txt(d, '#home-label')).startsWith('예시 자료'), 'demo says it is sample data');
    await fits(d, 'demo');
    await shot(d, 'demo');
    await d.clock.setFixedTime(new Date(T('16:11')));
    await d.evaluate(() => window.boardUpdate());
    ok(await vis(d, '#view-clean'), 'demo has the cleaning screen');
    await fits(d, 'demo clean');
    ok(d.errs.length === 0, 'no page errors', JSON.stringify(d.errs));
    await d.context().close();
  }

  // ---------------------------------------------------------------- 화면 크기, 많은 자료
  {
    const many = Object.assign({}, real, {
      className: '1학년 3반',
      lessons: ['국어', '통합사회', '영어', '한국사', '진로와 직업', '통합과학', '창의적 체험활동', '방과후'].map((sub, i) => ({ sub, changed: i === 1 || i === 6 })),
      notices: [
        { text: '김철수 교무실로 와 주세요', urgent: true, due: '' },
        { text: '내일 1교시 체육은 강당에서 합니다. 실내화를 꼭 챙겨 오세요', urgent: false, due: '' },
        { text: '수학여행 참가 동의서 제출', urgent: false, due: '2026-12-11' },
        { text: '반티 사이즈 조사', urgent: false, due: '2026-12-13' },
        { text: '도서관 책 반납', urgent: false, due: '2026-12-18' },
        { text: '종례가 10분 늦어집니다', urgent: false, due: '' },
        { text: '사물함 정리하기', urgent: false, due: '' },
        { text: '교과서 이름 쓰기', urgent: false, due: '' },
      ],
      meals: {
        lunch: ['차조밥', '쇠고기미역국', '춘천닭갈비', '감자채볶음', '깍두기', '요구르트', '귤', '모둠쌈'],
        dinner: ['김치볶음밥', '유부장국', '돈가스', '양배추샐러드', '배추김치', '단무지무침', '식혜'],
      },
      perfs: ['국어', '수학', '영어', '통합사회', '통합과학', '한국사'].map((subject, i) => ({ subject, text: '보고서 제출하기', date: `2026-12-${11 + i}` })),
      schedule: [
        { name: '전국연합학력평가(1, 2학년)', from: '2026-12-10', to: '2026-12-10' },
        { name: '2학기 2차 지필평가', from: '2026-12-14', to: '2026-12-17' },
        { name: '학교스포츠클럽 리그전 결승 및 시상식', from: '2026-12-21', to: '2026-12-21' },
        { name: '성탄절', from: '2026-12-25', to: '2026-12-25', off: true },
        { name: '겨울방학식', from: '2026-12-30', to: '2026-12-30' },
        { name: '겨울방학', from: '2026-12-31', to: '2027-01-21', open: true, off: true },
        { name: '신정', from: '2027-01-01', to: '2027-01-01', off: true },
      ],
      events: [{ name: '2학기 2차 지필평가', date: '2026-12-14' }, { name: '겨울방학', date: '2026-12-30' }],
    });
    console.log('[screen sizes]');
    for (const [w, h, dpr] of [[1920, 1080, 1], [3840, 2160, 1], [1920, 1080, 2], [1280, 720, 1], [960, 540, 2], [1920, 1008, 1], [1280, 800, 1], [1920, 1200, 1], [2560, 1080, 1], [1366, 768, 1]]) {
      for (const [name, data, when] of [['real', real, T('10:35')], ['many', many, T('10:35')], ['many closing', many, T('16:15')], ['demo', { demo: true }, T('10:35')]]) {
        const p = await open(data, when, { width: w, height: h }, dpr);
        const box = await p.locator('.board').boundingBox();
        const good = box.width === w && box.height === h && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight);
        const bad = await fit(p);
        ok(good && bad.length === 0 && p.errs.length === 0, `${w}x${h}@${dpr} ${name}`, JSON.stringify({ box, bad, errs: p.errs }));
        if (name === 'many' && (w === 1920 || w === 1280) && dpr === 1) await shot(p, `many-${w}x${h}`);
        if (name === 'many closing' && w === 1920 && h === 1080 && dpr === 1) await shot(p, 'many-closing');
        await p.context().close();
      }
    }

    // 시간표 칸(화면의 10.6%): 네 글자 과목은 보통 글자로 한 줄, 띄어쓰기 없이 다섯 글자가 넘으면 작은 글자로 한 줄, 띄어 쓴 이름은 낱말에서 줄을 바꾼다
    {
      const q = await open(Object.assign({}, many, { lessons: ['국어', '통합사회', 'English', '생활과윤리', '진로와 직업', '통합과학', '창의적 체험활동'].map(sub => ({ sub })) }), T('10:35'));
      const tt = await q.evaluate(() => {
        const u = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--u'));
        return { box: document.getElementById('tt-box').getBoundingClientRect().width / (u * 100),
          subs: [...document.querySelectorAll('#tt .sub')].map(e => {
            const g = document.createRange(); g.selectNodeContents(e);
            return [e.textContent, e.classList.contains('long'), new Set([...g.getClientRects()].map(r => Math.round(r.top))).size, +(parseFloat(getComputedStyle(e).fontSize) / u).toFixed(2)];
          }) };
      });
      ok(tt.box > .1 && tt.box < .11 && JSON.stringify(tt.subs) === JSON.stringify([['국어', false, 1, 1.9], ['통합사회', false, 1, 1.9], ['English', false, 1, 1.9], ['생활과윤리', true, 1, 1.5], ['진로와 직업', false, 2, 1.9], ['통합과학', false, 1, 1.9], ['창의적 체험활동', false, 2, 1.9]]),
        'narrower timetable column: four letters at full size, five unbroken letters smaller on one line', JSON.stringify(tt));
      await fits(q, 'long subjects in the narrow column');
      await q.context().close();
    }

    // 화면 자판이 올라와 높이만 줄어든 때에는 화면을 다시 짜지 않는다
    const p = await open(real, T('10:35'));
    const before = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--h').trim());
    await p.setViewportSize({ width: 1920, height: 600 });
    await p.waitForTimeout(50);
    ok(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--h').trim()) === before, 'keyboard does not squeeze the board');
    await p.setViewportSize({ width: 1280, height: 720 });
    await p.waitForTimeout(50);
    ok(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--u').trim()) === '12.8px', 'a real size change is followed');
    await fits(p, 'after resize');
    await p.context().close();
  }

  // ---------------------------------------------------------------- 테마: 앱에 넣은 화면에서도 날짜대로 켜지는지
  {
    console.log('[themes in the app page]');
    const real = calm; // 시험기간 테마가 끼어들지 않는 자료
    const D = (d, t = '10:35') => `2026-12-${d}T${t}:00+09:00`;
    const look = p => p.evaluate(() => {
      const deco = document.querySelector('#deco').getBoundingClientRect(), board = document.querySelector('.board').getBoundingClientRect(), foot = document.querySelector('#deco-foot');
      const low = [...document.querySelectorAll('#deco svg g path')].map(e => e.getBoundingClientRect().bottom).sort((a, c) => c - a)[0];
      return { theme: document.documentElement.dataset.theme || 'chalk', panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
        bulbs: document.querySelectorAll('#deco svg:not([data-live]) g').length, wide: Math.abs(deco.width - board.width) < 2 && Math.abs(deco.top - board.top) < 2,
        above: low ? low < document.querySelector('.body').getBoundingClientRect().top : null, tree: !foot.hidden && !foot.querySelector('.pat') };
    });
    const icon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="#5b8"/></svg>').toString('base64');
    let p = await open(real, D(17));
    let l = await look(p);
    ok(l.theme === 'chalk' && l.panel === '#32413a' && l.bulbs === 0 && !l.tree, '12/17: chalk, nothing hung', JSON.stringify(l));
    await p.context().close();

    p = await open(real, D(18));
    l = await look(p);
    ok(l.theme === 'xmas' && l.panel === '#24342f' && l.bulbs > 20 && l.wide && l.above, '12/18: xmas, lights span the board and stay in the header', JSON.stringify(l));
    ok(!l.tree, '12/18: no tree while there is no dock');
    await fits(p, 'xmas, real data');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
    l = await look(p);
    ok(l.tree && l.bulbs > 20, '12/18: with a dock the tree stands at the bottom right', JSON.stringify(l));
    await fits(p, 'xmas with dock');
    await shot(p, 'xmas');
    // 날이 바뀌면 다시 그릴 때 테마도 바뀐다
    await p.clock.setFixedTime(new Date('2026-12-26T10:35:00+09:00'));
    await p.evaluate(() => window.boardUpdate());
    l = await look(p);
    ok(l.theme === 'newyear' && l.panel === '#2c2536' && l.bulbs === 1 && l.tree && l.wide && l.above, '12/26: new year on the next redraw, the kite in the header and the pouch at the bottom right', JSON.stringify(l));
    const band = await p.evaluate(() => getComputedStyle(document.querySelector('#head'), '::after').backgroundImage);
    ok(band.startsWith('repeating-linear-gradient') && !/cqw/.test(band), '12/26: the 색동 band is drawn in app units', band.slice(0, 80));
    await fits(p, 'new year with dock');
    await shot(p, 'newyear');
    await p.clock.setFixedTime(new Date('2027-01-04T10:35:00+09:00'));
    await p.evaluate(() => window.boardUpdate());
    l = await look(p);
    ok(l.theme === 'chalk' && l.bulbs === 0 && !l.tree && l.panel === '#32413a', '1/4: back to chalk on the next redraw', JSON.stringify(l));
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'themes: no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();

    // 졸업: 앱이 넘긴 졸업식 날(grad)의 7일 전부터 당일까지. 다른 시기별 테마보다 먼저다
    const G = d => `${d}T10:35:00+09:00`;
    const grad = l => l.theme === 'grad' && l.panel === '#2d1f25' && l.bulbs === 1 && l.above;
    ok(real.grad === '2027-02-05', 'the app hands the graduation day over', String(real.grad));
    for (const [day, want] of [['2027-01-28', 'chalk'], ['2027-01-29', 'grad'], ['2027-02-05', 'grad'], ['2027-02-06', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(want === 'grad' ? grad(l) : l.theme === 'chalk' && l.bulbs === 0, `${day} (졸업식 2/5): ${want}`, JSON.stringify(l));
      if (day === '2027-01-29') {
        await fits(p, 'grad, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'grad: with a dock the bouquet stands at the bottom right', JSON.stringify(l));
        const frame = await p.evaluate(() => { const a = getComputedStyle(document.querySelector('.board'), '::before'); return a.borderTopWidth + ' ' + a.inset + ' ' + a.boxShadow; });
        ok(!/cqw/.test(frame) && parseFloat(frame) > 0, 'grad: the gold frame is drawn in app units', frame);
        await fits(p, 'grad with dock');
        await shot(p, 'grad');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 앱 3.2 처럼 grad 를 넘기지 않아도, 입력 페이지 D-day 에 "졸업식" 이 있으면 켜진다 (예행연습은 아니다)
    const noGrad = Object.assign({}, real); delete noGrad.grad;
    p = await open(Object.assign({}, noGrad, { events: [{ name: '제45회 졸업식', date: '2027-02-05' }] }), G('2027-02-01'));
    ok(grad(await look(p)), 'a D-day named 졸업식 also turns grad on', JSON.stringify(await look(p)));
    await p.context().close();
    p = await open(Object.assign({}, noGrad, { events: [{ name: '졸업식 예행연습', date: '2027-02-04' }] }), G('2027-02-01'));
    ok((await look(p)).theme === 'chalk', 'a rehearsal does not');
    await p.context().close();
    // 졸업식이 새해 기간에 겹치면 졸업이 먼저다. 자동을 끄면 졸업도 꺼진다
    p = await open(Object.assign({}, real, { grad: '2027-01-02' }), D(30));
    ok(grad(await look(p)), '12/30 with 졸업식 on 1/2: grad wins over new year', JSON.stringify(await look(p)));
    await p.context().close();
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-02-03'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no graduation theme either');
    await p.context().close();

    // 학교 축제: 앱이 넘긴 D-day(입력 페이지 학교 탭의 시험·방학 날짜)에 축제가 있으면 그 이틀 전부터 그날까지 밝은 낮 운동장(festday). 준비는 아니다.
    // 밤 무대(fest)는 반에서 고를 때만 나온다(아래 on 고르기)
    const fest = l => l.theme === 'festday' && l.panel === '#f1f3ee' && l.bulbs > 0 && l.above;
    const festOn = (name, date) => Object.assign({}, real, { events: (real.events || []).concat([{ name, date }]) });
    for (const [day, want] of [['2027-05-17', 'chalk'], ['2027-05-18', 'festday'], ['2027-05-20', 'festday'], ['2027-05-21', 'chalk']]) {
      p = await open(festOn('한마당 축제', '2027-05-20'), G(day));
      l = await look(p);
      ok(want === 'festday' ? fest(l) : l.theme === 'chalk' && l.bulbs === 0, `${day} (축제 5/20): ${want}`, JSON.stringify(l));
      if (day === '2027-05-18') {
        const art = await p.evaluate(() => {
          const z = getComputedStyle(document.querySelector('.zone-notice')), back = getComputedStyle(document.querySelector('.board'), '::before').backgroundImage;
          return { light: getComputedStyle(document.documentElement).colorScheme, edge: z.boxShadow, back, flags: document.querySelectorAll('#deco .flag').length,
            bals: document.querySelectorAll('#deco .bal').length, moving: document.getAnimations().length };
        });
        ok(art.light === 'light' && /rgb\(43, 49, 87\)/.test(art.edge) && !/cqw/.test(art.back) && art.back.includes('svg') && art.flags === 0 && art.bals >= 3 && art.moving === art.bals,
          'festival day: the bright daytime theme with navy edges, confetti and swaying balloons drawn in app units', JSON.stringify(art));
        await fits(p, 'festday, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'festival day: with a dock the popcorn box stands at the bottom right', JSON.stringify(l));
        await fits(p, 'festday with dock, real data');
        await shot(p, 'festday-auto');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    for (const [name, want] of [['가요제', 'festday'], ['예술제', 'festday'], ['축제 준비', 'chalk'], ['축제 예행연습', 'chalk'], ['기말고사', 'exam']]) { // 기말고사는 축제가 아니라 시험이다: 하루 전이니 시험기간 테마
      p = await open(festOn(name, '2027-05-20'), G('2027-05-19'));
      ok((await look(p)).theme === want, `a D-day named ${name}: ${want}`);
      await p.context().close();
    }
    // 축제가 크리스마스 주간에 겹치면 축제(낮)가 먼저다. 자동을 끄면 축제도 꺼진다
    p = await open(festOn('학교 축제', '2026-12-22'), D(20));
    ok(fest(await look(p)), '12/20 with a festival on 12/22: festday wins over xmas', JSON.stringify(await look(p)));
    await p.context().close();
    p = await open(Object.assign(festOn('학교 축제', '2027-05-20'), { theme: { base: 'night', auto: false } }), G('2027-05-19'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no festival theme either');
    await p.context().close();

    // 감사(5/8~5/15): 판의 톱니와 리본 끝은 길이를 앱 단위(--u)로 바꿔 넣은 화면에서도 그대로 그려져야 한다
    for (const [day, want] of [['2027-05-07', 'chalk'], ['2027-05-10', 'thanks'], ['2027-05-16', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      const card = await p.evaluate(() => {
        const z = document.querySelector('.zone'), c = getComputedStyle(z), u = document.querySelector('.board').clientWidth / 100;
        const size = (c.webkitMaskSize || c.maskSize || '').split(',')[0].trim().split(' ').map(parseFloat);
        return { image: c.webkitMaskImage || c.maskImage || '', tooth: size.map(v => +(v / u).toFixed(2)), back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
      });
      ok(l.theme === want && (want === 'thanks') === card.image.includes('svg'), `${day}: ${want}`, JSON.stringify([l.theme, card.image.slice(0, 30)]));
      if (want === 'thanks') {
        ok(l.panel === '#3f3230' && l.bulbs === 2 && l.wide && l.above, '5/10: thanks, the carnation in the header', JSON.stringify(l));
        ok(card.tooth[0] > .5 && card.tooth[0] < 1.2 && card.tooth[1] > .2 && card.tooth[1] < .6 && !/cqw/.test(card.back) && card.back.includes('repeating-linear-gradient'), '5/10: the teeth and the wrapping paper are drawn in app units', JSON.stringify(card));
        await fits(p, 'thanks, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'thanks: with a dock the letter lies at the bottom right', JSON.stringify(l));
        await fits(p, 'thanks with dock');
        await shot(p, 'thanks');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 독도(10/19~10/25): 눈금 테두리와 판 네 귀의 눈금, 등심선도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다
    for (const [day, want] of [['2027-10-18', 'chalk'], ['2027-10-19', 'dokdo'], ['2027-10-25', 'dokdo'], ['2027-10-26', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'dokdo' || (l.panel === '#243a44' && l.bulbs > 0 && l.above)), `${day}: ${want}`, JSON.stringify(l));
      if (day === '2027-10-19') {
        const art = await p.evaluate(() => {
          const z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(document.querySelector('.board'), '::before');
          return { back: bf.backgroundImage, strips: (bf.backgroundImage.match(/repeating-linear-gradient/g) || []).length, inner: bf.outlineStyle, edge: parseFloat(bf.borderTopWidth),
            ticks: (z.backgroundImage.match(/linear-gradient/g) || []).length, tick: parseFloat(z.backgroundSize.split(',')[0]) / document.querySelector('.board').clientWidth * 100,
            gulls: document.querySelectorAll('#deco .gull').length, moving: document.getAnimations().length };
        });
        ok(art.strips === 4 && art.inner === 'solid' && art.edge > 0 && art.back.includes('svg') && !/cqw/.test(art.back) && art.ticks === 8 && art.tick > .8 && art.tick < 1.4 && art.gulls >= 2 && art.moving === art.gulls,
          '10/19: the chart border, contours, corner ticks and gliding gulls are drawn in app units', JSON.stringify(art));
        await fits(p, 'dokdo, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'dokdo: with a dock the two islets lie at the bottom right', JSON.stringify(l));
        const mv = await p.evaluate(() => document.getAnimations().map(a => a.animationName));
        ok(mv.includes('tide') && mv.includes('beacon') && mv.filter(n => n === 'glide').length >= 2, 'dokdo: the foam lines drift and the lighthouse light glows under the islets', JSON.stringify(mv));
        await fits(p, 'dokdo with dock');
        await shot(p, 'dokdo');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-10-20'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no dokdo theme either');
    await p.context().close();
    // 호국보훈(6/1~6/6): 벽의 줄눈, 석판에 새긴 줄과 돌 알갱이, 명판의 못도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다
    for (const [day, want] of [['2027-05-31', 'chalk'], ['2027-06-01', 'memorial'], ['2027-06-06', 'memorial'], ['2027-06-07', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'memorial' || (l.panel === '#2b3344' && l.bulbs > 0 && l.above)), `${day}: ${want}`, JSON.stringify(l));
      if (day === '2027-06-01') {
        const art = await p.evaluate(() => {
          const z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(document.querySelector('.board'), '::before'), u = document.querySelector('.board').clientWidth / 100;
          const now = document.querySelector('.tt .now, .mock-list .now'), n = now && getComputedStyle(now);
          return { back: bf.backgroundImage, wall: parseFloat(bf.backgroundSize) / u, lines: (z.backgroundImage.match(/linear-gradient/g) || []).length, grain: z.backgroundImage.includes('svg'),
            cut: parseFloat(z.backgroundPosition) / u, zone: z.backgroundImage, nails: n ? (n.backgroundImage.match(/radial-gradient/g) || []).length : null, nail: n ? parseFloat(n.backgroundSize) / u : null,
            blooms: document.querySelectorAll('#deco .nod').length, moving: document.getAnimations().map(a => a.animationName) };
        });
        ok(art.back.includes('svg') && !/cqw/.test(art.back) && art.wall > 20 && art.wall < 34 && art.lines === 8 && art.grain && !/cqw/.test(art.zone) && art.cut > .2 && art.cut < .5
          && (art.nails === null || (art.nails === 4 && art.nail > .15 && art.nail < .4)) && art.blooms >= 1 && art.moving.filter(n => n === 'nod').length === art.blooms,
          '6/1: the stone wall, engraved tablets, brass nails and nodding blossoms are drawn in app units', JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60), zone: art.zone.slice(0, 60) })));
        await fits(p, 'memorial, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'memorial: with a dock the flame stands at the bottom right', JSON.stringify(l));
        const mv = await p.evaluate(() => document.getAnimations().map(a => a.animationName));
        ok(mv.includes('flame') && mv.includes('halo') && mv.includes('nod'), 'memorial: the flame wavers and its glow breathes', JSON.stringify(mv));
        await fits(p, 'memorial with dock');
        await shot(p, 'memorial');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-06-02'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no memorial theme either');
    await p.context().close();
    // 광복(8/9~8/15): 곧은 한지 여백, 먹판의 칼자국, 색판과 둘레의 가는 줄도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 하고, 깃발은 바른 태극기여야 한다
    for (const [day, want] of [['2027-08-08', 'chalk'], ['2027-08-09', 'liberty'], ['2027-08-15', 'liberty'], ['2027-08-16', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'liberty' || (l.panel === '#30333a' && l.bulbs > 0 && l.above)), `${day}: ${want}`, JSON.stringify(l));
      if (day === '2027-08-09') {
        const art = await p.evaluate(() => {
          const B = document.querySelector('.board'), z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(B, '::before'), u = B.clientWidth / 100;
          const now = document.querySelector('.tt .now, .mock-list .now'), n = now && getComputedStyle(now), sizes = bf.backgroundSize.split(',').map(s => s.trim().split(' ').map(x => parseFloat(x) / u));
          const flags = [...document.querySelectorAll('#deco .cloth')].map(c => [...c.querySelectorAll('g[fill="var(--meok)"]')].map(e => { const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(e.getAttribute('transform')); return [Math.sign(+m[1]), Math.sign(+m[2]), e.querySelectorAll('rect').length].join(); }).sort().join(' '));
          const bgOf = q => { const e = document.querySelector(q); return e && e.getBoundingClientRect().width > 0 && !e.closest('[hidden]') ? getComputedStyle(e).backgroundColor : null; };
          return { back: bf.backgroundImage, urls: (bf.backgroundImage.match(/url\(/g) || []).length, frame: bf.boxShadow, margin: (/ ([\d.]+)px inset$/.exec(bf.boxShadow) || [0, 0])[1] / u, gouge: sizes[0] && sizes[0][0],
            cuts: (z.backgroundImage.match(/url\(/g) || []).length, notice: z.backgroundColor, next: bgOf('.zone-next'), meal: bgOf('#meal-box'), tt: bgOf('#tt-box'),
            plate: z.boxShadow, line: (/ ([\d.]+)px inset$/.exec(z.boxShadow) || [0, 0])[1], now: n && n.borderLeftColor, flags, moving: document.getAnimations().map(a => a.animationName) };
        });
        ok(art.urls === 1 && !/cqw/.test(art.back) && art.frame.startsWith('rgb(214, 207, 189)') && art.margin > .3 && art.margin < .5 && art.gouge > 8.5 && art.gouge < 9.5 && art.cuts === 0
          && art.notice === 'rgb(123, 47, 56)' && (art.next === null || art.next === 'rgb(38, 70, 126)') && (art.meal === null || art.meal === 'rgb(38, 70, 126)') && art.tt === 'rgb(42, 45, 51)'
          && art.plate.startsWith('rgba(243, 238, 226, 0.2)') && +art.line >= 1 && (art.now === null || art.now === 'rgb(200, 70, 60)'),
          '8/9: the straight paper margin, gouged ink plate and colour plates (red, blue, ink) with one thin line are drawn in app units', JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60) })));
        ok(art.flags.length >= 1 && art.flags.every(f => f === '-1,-1,3 -1,1,4 1,-1,5 1,1,6') && art.moving.filter(n => n === 'manse').length === art.flags.length && art.moving.filter(n => n === 'flap').length === art.flags.length && art.moving.every(n => ['manse', 'flap'].includes(n)),
          '8/9: each marcher waves a true taegukgi; nothing else moves', JSON.stringify([art.flags, art.moving]));
        ok(/광복절/.test(await p.evaluate(() => document.querySelector('#ddays').textContent)), '8/9: the header counts down to 광복절');
        await fits(p, 'liberty, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree && await p.evaluate(() => [...document.querySelectorAll('#deco-foot text')].map(t => t.textContent).join('')) === '대한독립', 'liberty: with a dock the red seal sits at the bottom right', JSON.stringify(l));
        await fits(p, 'liberty with dock');
        await shot(p, 'theme-liberty');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 한가위(음력 8/8~8/15, 2027년에는 9/8~9/15): 밤하늘과 송편 빛깔 판, 차오르는 달도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다
    for (const [day, want, moon] of [['2027-09-07', 'chalk', 0], ['2027-09-08', 'hangawi', 8], ['2027-09-14', 'hangawi', 14], ['2027-09-15', 'hangawi', 15], ['2027-09-16', 'chalk', 0]]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'hangawi' || (l.panel === '#e9e3d5' && l.above !== false)), `${day}: ${want}`, JSON.stringify(l));
      if (want === 'hangawi') {
        const art = await p.evaluate(() => {
          const B = document.querySelector('.board'), z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(B, '::before'), u = B.clientWidth / 100, svg = document.querySelector('#deco svg');
          const now = document.querySelector('.tt .now, .mock-list .now'), n = now && getComputedStyle(now), head = getComputedStyle(document.querySelector('#time'));
          return { back: bf.backgroundImage, zone: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / u, shade: z.boxShadow, now: n && [n.backgroundColor, getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color].join('|'), head: head.color,
            moon: svg ? +svg.dataset.moon : null, lit: !!(svg && svg.querySelector('path.lit')), above: !svg || svg.querySelector('circle').getBoundingClientRect().bottom < document.querySelector('.body').getBoundingClientRect().top, rabbit: document.querySelectorAll('#deco .pound').length, x: B.style.getPropertyValue('--moon-x'),
            moving: document.getAnimations().map(a => a.animationName).filter(Boolean) };
        });
        ok(/radial-gradient/.test(art.back) && !/cqw/.test(art.back) && art.zone === 'rgb(233, 227, 213)' && art.r > 1.3 && art.r < 1.7 && /inset$/.test(art.shade) && (art.now === null || art.now === 'rgb(38, 45, 90)|rgb(246, 231, 173)') && art.head === 'rgb(244, 239, 226)',
          `${day}: the night sky, the round pale plates and the light header text are drawn in app units`, JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60) })));
        ok(art.moon === moon && art.lit && art.above && art.rabbit === (moon >= 14 ? 1 : 0) && /^[\d.]+%$/.test(art.x) && art.moving.every(n => ['drift', 'pound', 'steam'].includes(n)),
          `${day}: the moon is ${moon} days old${moon >= 14 ? ', with the rabbit pounding' : ''}; only clouds, the mallet and steam move`, JSON.stringify(art));
      }
      if (day === '2027-09-14') {
        ok(/추석/.test(await p.evaluate(() => document.querySelector('#ddays').textContent)), '9/14: the header counts down to 추석');
        await fits(p, 'hangawi, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree && await p.evaluate(() => document.querySelectorAll('#deco-foot .steam').length) === 3, 'hangawi: with a dock the songpyeon dish sits at the bottom right', JSON.stringify(l));
        await fits(p, 'hangawi with dock');
        await shot(p, 'theme-hangawi');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-09-10'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no hangawi theme either');
    await p.context().close();
    // 한글날(10/3~10/9): 청자 빛 한지(섬유 결), 붓으로 쓴 ㄱ(본문 위의 가로획과 시간표 왼쪽의 세로획), 지금 교시의 주홍 점도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다
    for (const [day, want] of [['2027-10-02', 'chalk'], ['2027-10-03', 'hangul'], ['2027-10-06', 'hangul'], ['2027-10-09', 'hangul'], ['2027-10-10', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'hangul' || (l.panel === '#eeeadd' && l.above !== false)), `${day}: ${want}`, JSON.stringify(l));
      if (want === 'hangul') {
        const art = await p.evaluate(() => {
          const B = document.querySelector('.board'), u = B.clientWidth / 100, seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
          const z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(B, '::before'), svg = document.querySelector('#deco svg');
          const main = document.querySelector('.main'), M = main.getBoundingClientRect(), tt = document.querySelector('#tt-box'), T = tt.getBoundingClientRect(), ttOn = seen(tt);
          const ga = getComputedStyle(main, '::before'), se = getComputedStyle(tt, '::before'), now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now), dot = now && getComputedStyle(now, '::before');
          const tiles = s => (s.backgroundImage.match(/url\("data:image\/svg\+xml/g) || []).length, head = getComputedStyle(document.querySelector('#time'));
          return { back: bf.backgroundImage, zone: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / u, shade: z.boxShadow, head: head.color, ttOn,
            now: n && [n.backgroundColor, getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color].join('|'),
            ga: [tiles(ga), +(parseFloat(ga.height) / u).toFixed(2), +(-parseFloat(ga.top) / u).toFixed(2), +(parseFloat(ga.width) / M.width).toFixed(3)],
            se: ttOn ? [tiles(se), +(parseFloat(se.width) / u).toFixed(2), +(parseFloat(se.height) / T.height).toFixed(2)] : null, gutter: ttOn ? +((T.left - M.right) / u).toFixed(2) : null,
            dot: dot && dot.content !== 'none' ? [dot.backgroundColor, +(parseFloat(dot.width) / u).toFixed(2), +(-parseFloat(dot.left) / u).toFixed(2)] : null,
            jamo: svg ? +svg.dataset.jamo : null, yet: document.querySelectorAll('#deco .yet').length, moving: document.getAnimations().map(a => a.animationName).filter(Boolean) };
        });
        ok(/radial-gradient/.test(art.back) && /linear-gradient/.test(art.back) && !/cqw/.test(art.back) && /url\("data:image\/svg\+xml/.test(art.back) && art.zone === 'rgb(238, 234, 221)' && art.r > .4 && art.r < .6 && /^rgba\(31, 42, 40, 0\.14\) 0px [\d.]+px 0px 0px$/.test(art.shade) && art.head === 'rgb(31, 42, 40)',
          `${day}: the celadon paper with its fibres, the plain paper sheets and the ink header text are drawn in app units`, JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60) })));
        ok(art.ga[0] === 3 && art.ga[1] === 1.2 && art.ga[2] === 1.85 && art.ga[3] > .99, `${day}: the brushed ㅡ runs above the main column in app units`, JSON.stringify(art.ga));
        ok(!art.ttOn || (art.se && art.se[0] === 3 && art.se[1] === 3.8 && art.se[2] > .98 && art.gutter > 3 && art.gutter < 3.4), `${day}: beside the timetable the stroke turns down the gutter (ㄱ)`, JSON.stringify([art.ttOn, art.se, art.gutter]));
        ok(!art.now || (art.now === 'rgb(31, 42, 40)|rgb(241, 236, 221)' && art.dot && art.dot[0] === 'rgb(184, 58, 34)' && art.dot[1] === 1 && art.dot[2] === 2.48), `${day}: the period now is an ink band with a vermilion dot beside the stroke`, JSON.stringify([art.now, art.dot]));
        ok((art.jamo === null ? art.yet === 0 : art.yet === { 28: 4, 17: 3, 8: 1 }[art.jamo]) && art.moving.every(n => ['araea', 'geut-ga', 'geut-se', 'yetgeul'].includes(n)),
          `${day}: ${art.jamo || 'no'} letters in the header; only the stroke, the dot and the lost letters move`, JSON.stringify([art.jamo, art.yet, art.moving]));
      }
      if (day === '2027-10-06') {
        ok(/한글날/.test(await p.evaluate(() => document.querySelector('#ddays').textContent)), '10/6: the header counts down to 한글날');
        await fits(p, 'hangul, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree && await p.evaluate(() => document.querySelectorAll('#deco-foot path[stroke="var(--bamboo)"]').length) === 1, 'hangul: with a dock the round inkstone and brush sit at the bottom right', JSON.stringify(l));
        await fits(p, 'hangul with dock');
        await shot(p, 'theme-hangul');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-10-06'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no hangul theme either');
    await p.context().close();
    // 단풍(11/1~11/10): 가을 하늘과 종이를 오려 겹친 산등성이 일곱 겹(#ridges), 머리줄 빈 곳의 봉우리와 케이블카, 미색 종이 카드도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다
    // (2027년의 수능은 11/18 이라 단풍이 끝난 다음 날인 11/11 부터는 수능 응원이다)
    for (const [day, want] of [['2027-10-31', 'chalk'], ['2027-11-01', 'maple'], ['2027-11-06', 'maple'], ['2027-11-10', 'maple'], ['2027-11-11', 'suneung']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'maple' || l.panel === '#f4ecdb'), `${day}: ${want}`, JSON.stringify(l));
      const art = await p.evaluate(() => {
        const B = document.querySelector('.board'), u = B.clientWidth / 100, O = B.getBoundingClientRect(), x0 = O.left + B.clientLeft, y0 = O.top + B.clientTop, seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
        const R = document.querySelector('#ridges'), svg = R.querySelector('svg'), rr = R.getBoundingClientRect(), bf = getComputedStyle(B, '::before'), z = getComputedStyle(document.querySelector('.zone-notice'));
        const head = document.querySelector('#head'), end = head.querySelector('.head-end'), layers = svg ? [...svg.querySelectorAll('[data-peak-alt]')].map(e => e.getBoundingClientRect()) : [];
        const texts = [...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)), now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now);
        return { shown: !R.hidden, cover: Math.abs(rr.left - x0) < 1 && Math.abs(rr.top - y0) < 1 && Math.abs(rr.width - B.clientWidth) < 2 && Math.abs(rr.height - B.clientHeight) < 2,
          box: svg ? svg.getAttribute('viewBox') : null, ratio: B.clientHeight / B.clientWidth * 100, day: svg ? +svg.dataset.day : null,
          ridges: svg ? [...svg.querySelectorAll('[data-ridge]')].map(e => [e.getAttribute('fill'), +e.dataset.stage, +((e.getBoundingClientRect().top - y0) / u).toFixed(2)]) : [],
          gap: [Math.max(...texts.map(e => e.getBoundingClientRect().right)), Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left))],
          textB: (Math.max(...texts.concat([...end.children].filter(seen)).map(e => e.getBoundingClientRect().bottom)) - y0) / u, bodyT: (document.querySelector('.body').getBoundingClientRect().top - y0) / u,
          peak: layers.length ? [Math.min(...layers.map(r => r.left)), Math.max(...layers.map(r => r.right)), (Math.min(...layers.map(r => r.top)) - y0) / u] : null,
          car: svg ? svg.querySelectorAll('[data-car] .gondola').length : 0, snow: svg ? svg.querySelectorAll('[data-snow]').length : 0, trees: svg ? svg.querySelectorAll('[data-tree]').length : 0,
          back: bf.backgroundImage, zone: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / u, shade: z.boxShadow, headInk: getComputedStyle(document.querySelector('#time')).color,
          now: n && [n.backgroundColor, getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color].join('|'), moving: document.getAnimations().map(a => a.animationName).filter(Boolean) };
      });
      if (want === 'maple') {
        const n = +day.slice(-2);
        ok(/^linear-gradient/.test(art.back) && !/cqw/.test(art.back) && !/url\(/.test(art.back) && art.zone === 'rgb(244, 236, 219)' && art.r > .6 && art.r < .8 && /^rgba\(43, 28, 21, 0\.24\) 0px [\d.]+px 0px 0px$/.test(art.shade) && art.headInk === 'rgb(43, 28, 21)',
          `${day}: the autumn sky, the plain paper cards and the dark header text are drawn in app units`, JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60), ridges: 0 })));
        ok(art.shown && art.cover && art.day === n - 1 && art.ridges.length === 7 && Math.abs(+art.box.split(' ')[3] - art.ratio) < .02
          && art.ridges.every((r, i) => !i || (r[1] < art.ridges[i - 1][1] && r[2] > art.ridges[i - 1][2])) && art.ridges[0][2] >= art.textB - .05 && art.ridges[1][2] < art.bodyT + .3 && art.trees === 0,
          `${day}: seven paper ridges cover the board in its own proportions, turning from the top; the far ridges sit under the header text`, JSON.stringify([art.shown, art.cover, art.box, art.ratio, art.day, art.ridges, art.textB, art.bodyT]));
        ok(art.peak && art.peak[0] >= art.gap[0] && art.peak[1] <= art.gap[1] && art.peak[2] >= 0 && art.peak[2] < art.ridges[0][2] - 1 && art.car === 1, `${day}: the peak and its cable car stand in the free gap of the header`, JSON.stringify([art.gap, art.peak, art.car]));
        ok(art.snow === (n >= 9 ? 1 : 0), `${day}: ${n >= 9 ? 'first snow on the peak' : 'no snow yet'}`, String(art.snow));
        ok(!art.now || art.now === 'rgb(143, 42, 31)|rgb(251, 243, 228)', `${day}: the period now is a maple-red band`, String(art.now));
        ok(art.moving.every(m => ['gondola', 'flit'].includes(m)) && art.moving.includes('gondola'), `${day}: only the cable car (and the leaf, with a dock) moves`, JSON.stringify(art.moving));
      } else ok(!art.shown && art.ridges.length === 0, `${day}: no mountain`, JSON.stringify([art.shown, art.ridges.length]));
      if (day === '2027-11-06') {
        await fits(p, 'maple, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree && await p.evaluate(() => document.querySelectorAll('#deco-foot .flit').length) === 1, 'maple: with a dock the broom and the leaf pile sit at the bottom right', JSON.stringify(l));
        await fits(p, 'maple with dock');
        await shot(p, 'theme-maple');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-11-06'));
    ok((await look(p)).theme === 'night' && await p.evaluate(() => document.querySelector('#ridges').hidden), 'theme.auto = false: no maple theme either, no mountain');
    await p.context().close();
    // 수능 응원(수능 7일 전~당일): 밤 남색 답안지. 왼쪽 가장자리의 타이밍 마크(#omr), 머리줄 빈 곳의 답란 한 줄, 서식의 칸 같은 판, 수능 시계도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다.
    // 앱이 수능 날을 넘기지 않으면 11월 달력 셋째 줄의 목요일(2026년은 11/19)
    const sheet = p => p.evaluate(() => {
      const B = document.querySelector('.board'), u = B.clientWidth / 100, O0 = B.getBoundingClientRect(), x0 = O0.left + B.clientLeft, y0 = O0.top + B.clientTop, seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const O = document.querySelector('#omr'), svg = O.querySelector('svg'), or = O.getBoundingClientRect(), track = svg && svg.querySelector('[data-track]'), tb = track && track.getBoundingClientRect();
      const row = document.querySelector('#deco svg.count'), slots = row ? [...row.querySelectorAll('[data-choice], [data-marked]')] : [], rb = slots.map(e => e.getBoundingClientRect());
      const head = document.querySelector('#head'), end = head.querySelector('.head-end'), texts = [...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e));
      const z = getComputedStyle(document.querySelector('.zone-notice')), now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now), foot = document.querySelector('#deco-foot');
      const marks = svg ? [...svg.querySelectorAll('[data-mark]')] : [], mb = marks.map(e => e.getBoundingClientRect()), keep = [document.querySelector('#btn-show'), document.querySelector('#dock')].filter(seen).map(e => e.getBoundingClientRect());
      const hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1, wordG = svg && svg.querySelector('[data-word]'), seal = svg && svg.querySelector('[data-seal]');
      const turn = q => { const e = foot.querySelector(q); if (!e) return null; const m = new DOMMatrix(getComputedStyle(e).transform); return Math.round((Math.atan2(m.b, m.a) * 180 / Math.PI + 360) % 360 * 10) / 10; };
      return { shown: !O.hidden, cover: Math.abs(or.left - x0) < 1 && Math.abs(or.top - y0) < 1 && Math.abs(or.width - B.clientWidth) < 2 && Math.abs(or.height - B.clientHeight) < 2,
        box: svg ? svg.getAttribute('viewBox') : null, ratio: B.clientHeight / B.clientWidth * 100, left: svg ? +svg.dataset.left : null,
        track: track ? +track.dataset.track : 0, trackBox: tb ? [(tb.left - x0) / u, (tb.right - x0) / u, (tb.top - y0) / u, (tb.bottom - y0) / u].map(v => +v.toFixed(2)) : null,
        bodyL: (document.querySelector('.body').getBoundingClientRect().left - x0) / u,
        row: row ? slots.map(e => e.dataset.marked ? '●' + e.dataset.marked : e.dataset.choice).join(' ') : null, ping: row ? row.querySelectorAll('.ping').length : 0,
        // 손글씨 "수능 대박": 머리줄의 답란 왼쪽과, 가려 둔 동안의 필적 확인란
        wish: (() => { const w = row && row.querySelector('[data-wish]'), r = w && w.getBoundingClientRect(); return w ? [w.dataset.wish, w.querySelectorAll('path').length, r.left, r.right, (r.bottom - y0) / u] : null; })(),
        wishBox: (() => { const w = svg && svg.querySelector('[data-wishbox] [data-wish]'), r = w && w.getBoundingClientRect(); return w ? [w.dataset.wish, keep.some(k => hit(r, k)), (r.top - y0) / u, (r.bottom - y0) / u] : null; })(),
        rowBox: rb.length ? [Math.min(...rb.map(r => r.left)), Math.max(...rb.map(r => r.right)), (Math.max(...rb.map(r => r.bottom)) - y0) / u] : null,
        gap: [Math.max(...texts.map(e => e.getBoundingClientRect().right)), Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left))], bodyT: (document.querySelector('.body').getBoundingClientRect().top - y0) / u,
        back: getComputedStyle(B, '::before').backgroundImage, zone: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / u, shade: z.boxShadow, headInk: getComputedStyle(document.querySelector('#time')).color,
        now: n && [n.backgroundColor, getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color].join('|'),
        sheets: svg ? svg.querySelectorAll('[data-sheet]').length : 0, word: wordG ? wordG.dataset.word : null, marks: marks.length, markHit: mb.filter(m => keep.some(k => hit(m, k))).length,
        markMid: mb.length ? [((Math.min(...mb.map(r => r.left)) + Math.max(...mb.map(r => r.right))) / 2 - x0) / u, ((Math.min(...mb.map(r => r.top)) + Math.max(...mb.map(r => r.bottom))) / 2 - y0) / u].map(v => +v.toFixed(2)) : null, seal: seal ? seal.textContent : null,
        watch: !foot.hidden && foot.querySelectorAll('.hand-h, .hand-m, .hand-s').length, hour: turn('.hand-h'), min: turn('.hand-m'), moving: document.getAnimations().map(a => a.animationName).filter(Boolean).sort() };
    });
    const LABELS = ['7', '6', '5', '4', '3', '2', '1', 'D'], rowOf = left => LABELS.map((s, i) => (i === 7 - left ? '●' : '') + s).join(' ');
    for (const [day, want, left] of [['2026-11-11', 'chalk'], ['2026-11-12', 'suneung', 7], ['2026-11-16', 'suneung', 3], ['2026-11-19', 'suneung', 0], ['2026-11-20', 'chalk']]) {
      p = await open(real, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'suneung' || l.panel === '#213051'), `${day}: ${want}`, JSON.stringify(l));
      let art = await sheet(p);
      if (want === 'suneung') {
        ok(/^linear-gradient/.test(art.back) && !/cqw/.test(art.back) && !/url\(/.test(art.back) && art.zone === 'rgb(33, 48, 81)' && art.r > .4 && art.r < .6 && /^rgba\(160, 182, 232, 0\.26\) 0px 0px 0px [\d.]+px inset$/.test(art.shade) && art.headInk === 'rgb(238, 240, 234)',
          `${day}: the navy sheet, the form-box cards with a thin printed line and the light header text are drawn in app units`, JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60) })));
        ok(art.shown && art.cover && art.left === left && Math.abs(+art.box.split(' ')[3] - art.ratio) < .02 && art.track === Math.floor((+art.ratio.toFixed(2) - 6.4) / 2) + 1 && art.trackBox[0] > .3 && art.trackBox[1] < 1.5 && art.trackBox[1] < art.bodyL
          && art.trackBox[2] > 2.9 && art.trackBox[3] < art.ratio - 2.4 && art.sheets === 0 && art.marks === 0 && art.word === null && art.seal === null,
          `${day}: timing marks run down the left edge of the board in its own proportions, outside the cards; no answer rows behind the cards`, JSON.stringify([art.shown, art.cover, art.box, art.ratio, art.left, art.track, art.trackBox, art.bodyL, art.sheets, art.marks]));
        ok(art.row === rowOf(left) && art.ping === 1 && art.rowBox[0] >= art.gap[0] && art.rowBox[1] <= art.gap[1] && art.rowBox[2] < art.bodyT + .3, `${day}: the answer row sits in the free gap of the header with "${left || 'D'}" filled in`, JSON.stringify([art.row, art.ping, art.rowBox, art.gap, art.bodyT]));
        ok(art.wish && art.wish[0] === '수능 대박' && art.wish[1] === 4 && art.wish[2] >= art.gap[0] && art.wish[3] < art.rowBox[0] && art.wish[4] < art.bodyT + .3 && art.wishBox === null,
          `${day}: "수능 대박" is hand-written in marker to the left of the answer row, inside the free gap of the header`, JSON.stringify([art.wish, art.gap, art.rowBox, art.bodyT, art.wishBox]));
        ok(!art.now || art.now === 'rgb(238, 240, 234)|rgb(22, 32, 58)', `${day}: the period now is a paper-white band`, String(art.now));
        ok(art.moving.join() === 'omr-ping', `${day}: only the ripple on the filled answer moves (no watch without a dock)`, JSON.stringify(art.moving));
      } else ok(!art.shown && art.track === 0 && art.row === null, `${day}: no answer sheet`, JSON.stringify([art.shown, art.track, art.row]));
      if (day === '2026-11-16') {
        await fits(p, 'suneung, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        art = await sheet(p);
        // 10:35 → 시침 317.5도, 분침 210도
        ok(l.tree && art.watch === 3 && Math.abs(art.hour - 317.5) < .6 && Math.abs(art.min - 210) < .6 && art.moving.join() === 'omr-ping,omr-sec', 'suneung: with a dock the exam watch sits at the bottom right, showing 10:35, its second hand ticking', JSON.stringify([l, art.watch, art.hour, art.min, art.moving]));
        await fits(p, 'suneung with dock');
        await shot(p, 'theme-suneung');
        // 수업 중(시작 5분 뒤부터): 알림판이 가려지면 답안지가 통째로 보이고 칠한 답들이 남은 날을 쓴다. 아무것도 움직이지 않는다
        await p.clock.runFor(10 * 60000 + 1000);
        art = await sheet(p);
        ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show') && art.sheets === 1 && art.word === 'D-3' && art.marks === 36 && art.markHit === 0 && art.seal === '합격' && art.track === Math.floor((+art.ratio.toFixed(2) - 16) / 2) + 1
          && Math.abs(art.markMid[0] - 50) < 1.6 && Math.abs(art.markMid[1] - art.ratio * .34) < 1.6 && art.moving.length === 0,
          'suneung class time: the whole answer sheet shows, its filled answers spell D-3 in the middle, clear of 알림판 보기 and the dock; nothing moves', JSON.stringify([art.sheets, art.word, art.marks, art.markHit, art.seal, art.track, art.markMid, art.ratio, art.moving]));
        ok(art.wishBox && art.wishBox[0] === '수능 대박' && art.wishBox[1] === false && art.wishBox[2] > art.ratio - 16 && art.wishBox[3] < art.ratio - 2,
          'suneung class time: "수능 대박" is written in the handwriting box under the answer rows, clear of 알림판 보기 and the dock', JSON.stringify([art.wishBox, art.ratio]));
        await shot(p, 'theme-suneung-class');
        await p.click('#btn-show');
        art = await sheet(p);
        ok(await vis(p, '#widget') && art.sheets === 0 && art.marks === 0 && art.row === rowOf(3), 'suneung: shown again, the answer rows are gone and the header row is back', JSON.stringify([art.sheets, art.marks, art.row]));
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 수능 날이 자료에 있으면 그날을 따른다: 앱이 넘긴 suneung, 입력 페이지 D-day 의 "수능"·"대학수학능력시험". 모의평가나 수능 뒤 행사는 아니다
    for (const [name, data] of [['a suneung day from the app', Object.assign({}, real, { suneung: '2026-11-26' })], ['a D-day named 대학수학능력시험', Object.assign({}, real, { events: (real.events || []).concat([{ name: '2027학년도 대학수학능력시험', date: '2026-11-26' }]) })],
      ['a D-day named 수능', Object.assign({}, real, { events: (real.events || []).concat([{ name: '수능', date: '2026-11-26' }]) })]]) {
      for (const [day, want, left] of [['2026-11-18', 'chalk'], ['2026-11-19', 'suneung', 7], ['2026-11-26', 'suneung', 0], ['2026-11-27', 'chalk']]) {
        p = await open(data, G(day));
        const art = await sheet(p);
        ok((await look(p)).theme === want && (want === 'chalk' ? !art.shown : art.left === left && art.row === rowOf(left)) && p.errs.length === 0, `${name} (11/26), ${day}: ${want}${want === 'chalk' ? '' : `, "${left || 'D'}" filled in`}`, JSON.stringify([(await look(p)).theme, art.left, art.row, p.errs]));
        await p.context().close();
      }
    }
    for (const n of ['수능 대비 모의평가', '수능 이후 프로그램', '수능 응원 행사', '수능 원서 접수']) {
      p = await open(Object.assign({}, real, { events: (real.events || []).concat([{ name: n, date: '2026-11-30' }]) }), G('2026-11-25'));
      ok((await look(p)).theme === 'chalk', `a D-day named ${n} is not the exam day`, (await look(p)).theme);
      await p.context().close();
    }
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2026-11-16'));
    ok((await look(p)).theme === 'night' && await p.evaluate(() => document.querySelector('#omr').hidden), 'theme.auto = false: no suneung theme either, no answer sheet');
    await p.context().close();
    // 시험기간(지필평가 7일 전~마지막 날): 갱지에 찍은 시험지. 왼쪽 위 귀퉁이의 스테이플러 심(#exam-sheet), 머리줄 빈 곳의 날짜 한 줄, 가는 잉크 줄을 두른 판, 머리줄 아래 두 줄도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 한다.
    // 앱 자료의 D-day 에는 2학기 2차 지필평가가 12/14 에 있다(끝나는 날은 모른다). 끝나는 날은 학사일정 파일이 알려 주면 그때까지 간다(자료의 exam)
    const paper = p => p.evaluate(() => {
      const B = document.querySelector('.board'), u = B.clientWidth / 100, O0 = B.getBoundingClientRect(), x0 = O0.left + B.clientLeft, y0 = O0.top + B.clientTop, seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const S = document.querySelector('#exam-sheet'), svg = S.querySelector('svg'), sr = S.getBoundingClientRect(), q = s => svg ? [...svg.querySelectorAll(s)] : [];
      const strip = document.querySelector('#deco svg.strip'), all = s => strip ? [...strip.querySelectorAll(s)] : [], sb = all('text, rect, path').map(e => e.getBoundingClientRect());
      const head = document.querySelector('#head'), end = head.querySelector('.head-end'), texts = [...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)), hr = getComputedStyle(head, '::after');
      const z = getComputedStyle(document.querySelector('.zone-notice')), now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now), foot = document.querySelector('#deco-foot');
      const keep = [document.querySelector('#btn-show'), document.querySelector('#dock')].filter(seen).map(e => e.getBoundingClientRect()), hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
      const rings = q('[data-ring]'), title = q('[data-title]')[0], word = q('[data-word]')[0], score = q('[data-score]')[0];
      return { shown: !S.hidden, cover: Math.abs(sr.left - x0) < 1 && Math.abs(sr.top - y0) < 1 && Math.abs(sr.width - B.clientWidth) < 2 && Math.abs(sr.height - B.clientHeight) < 2,
        box: svg ? svg.getAttribute('viewBox') : null, ratio: B.clientHeight / B.clientWidth * 100, left: svg ? svg.dataset.left : null, staple: q('[data-staple]').length,
        strip: strip ? [strip.dataset.days, all('[data-crossed]').map(e => e.dataset.crossed).join(), all('[data-today]').map(e => e.dataset.today).join(), all('[data-exam]').map(e => e.dataset.exam).join()].join(' | ') : null,
        cells: all('[data-day]').length, draw: all('.draw').length, hundred: all('[data-score]').length,
        stripBox: sb.length ? [Math.min(...sb.map(r => r.left)), Math.max(...sb.map(r => r.right)), (Math.max(...sb.map(r => r.bottom)) - y0) / u] : null,
        gap: [Math.max(...texts.map(e => e.getBoundingClientRect().right)), Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left))], bodyT: (document.querySelector('.body').getBoundingClientRect().top - y0) / u,
        back: getComputedStyle(B, '::before').backgroundImage, zone: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / u, shade: z.boxShadow, headInk: getComputedStyle(document.querySelector('#time')).color,
        lines: hr.content === 'none' ? null : [parseFloat(hr.borderTopWidth) / u, parseFloat(hr.borderBottomWidth) / u],
        now: n && [n.backgroundColor, getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color].join('|'),
        title: title ? title.dataset.title : null, word: word ? word.dataset.word : null, rings: rings.length, score: !!score, hits: [...rings, title, score].filter(Boolean).filter(e => keep.some(k => hit(e.getBoundingClientRect(), k))).length,
        pencils: !foot.hidden && !!foot.querySelector('svg'), moving: document.getAnimations().map(a => a.animationName).filter(Boolean).sort() };
    });
    const week = (from, n) => { const [y, m, d] = from.split('-').map(Number); return Array.from({ length: n }, (_, i) => { const t = new Date(y, m - 1, d + i); return `${t.getMonth() + 1}-${t.getDate()}`; }); };
    // 시험 전의 날짜 줄: 12/7~12/14 여드레. 지난 날은 빗금, 오늘은 동그라미, 시험 날(12/14)은 검은 칸
    const before = day => { const all = week('2026-12-07', 8), i = +day.slice(8) - 7; return [`12-7~12-14`, all.slice(0, i).join(), all[i], '12-14'].join(' | '); };
    for (const [day, want, left] of [['2026-12-06', 'chalk'], ['2026-12-07', 'exam', 7], ['2026-12-10', 'exam', 4], ['2026-12-13', 'exam', 1], ['2026-12-14', 'exam', 0], ['2026-12-15', 'chalk']]) {
      p = await open(EXAM_DATA, G(day));
      l = await look(p);
      ok(l.theme === want && (want !== 'exam' || l.panel === '#e2ded2'), `${day}: ${want}`, JSON.stringify(l));
      let art = await paper(p);
      if (want === 'exam') {
        ok(/^url\("data:image\/svg\+xml,/.test(art.back) && !/cqw/.test(art.back) && art.zone === 'rgb(226, 222, 210)' && art.r > .1 && art.r < .3 && /^rgba\(29, 28, 26, 0\.8\) 0px 0px 0px [\d.]+px inset$/.test(art.shade) && art.headInk === 'rgb(29, 28, 26)'
          && art.lines && art.lines[0] >= art.lines[1] * 1.9 && art.lines[1] > 0,
          `${day}: the newsprint, the printed boxes with a thin ink line, the two rules under the header and the dark header text are drawn in app units`, JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 40) })));
        ok(art.shown && art.cover && art.left === String(left) && Math.abs(+art.box.split(' ')[3] - art.ratio) < .02 && art.staple === 1 && art.rings === 0 && art.title === null && !art.score,
          `${day}: the sheet lies behind the boxes in the board's own proportions with a staple in its corner; no questions behind the boxes`, JSON.stringify([art.shown, art.cover, art.box, art.ratio, art.left, art.staple, art.rings]));
        ok(art.strip === before(day) && art.cells === 8 && art.draw === 1 && art.stripBox[0] >= art.gap[0] && art.stripBox[1] <= art.gap[1] && art.stripBox[2] < art.bodyT + .3,
          `${day}: the eight days up to 12/14 sit in the free gap of the header: the days gone crossed out, today ringed, the exam day printed black`, JSON.stringify([art.strip, art.cells, art.draw, art.stripBox, art.gap, art.bodyT]));
        ok(!art.now || art.now === 'rgb(230, 213, 106)|rgb(29, 28, 26)', `${day}: the period now is a highlighter band`, String(art.now));
        ok(art.moving.join() === 'exam-draw', `${day}: only the ring round today is redrawn (no pencils without a dock)`, JSON.stringify(art.moving));
      } else ok(!art.shown && art.staple === 0 && art.strip === null && art.lines === null, `${day}: no exam sheet`, JSON.stringify([art.shown, art.staple, art.strip, art.lines]));
      if (day === '2026-12-10') {
        ok(art.hundred === 1, 'exam: a wide header has room for the hand-written 100 beside the dates', String(art.hundred));
        await fits(p, 'exam, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        art = await paper(p);
        ok(l.tree && art.pencils && art.moving.join() === 'exam-draw', 'exam: with a dock the pencils and the eraser sit at the bottom right', JSON.stringify([l, art.pencils, art.moving]));
        await fits(p, 'exam with dock');
        await shot(p, 'theme-exam');
        // 수업 중(시작 5분 뒤부터): 알림판이 가려지면 채점한 시험지가 통째로 보인다. 아무것도 움직이지 않는다
        await p.clock.runFor(10 * 60000 + 1000);
        art = await paper(p);
        const rows = Math.max(1, Math.floor((+art.ratio.toFixed(2) - 23.2) / 7.4));
        ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show') && art.title === '2학기 2차 지필평가' && art.word === 'D-4' && art.rings === 2 * rows && art.score && art.hits === 0 && art.staple === 1 && art.moving.length === 0,
          'exam class time: the marked paper shows: the title box names the exam and says D-4, every question is ringed in red, a hand-written 100 in the corner, clear of 알림판 보기 and the dock; nothing moves', JSON.stringify([art.title, art.word, art.rings, rows, art.score, art.hits, art.moving]));
        await shot(p, 'theme-exam-class');
        await p.click('#btn-show');
        art = await paper(p);
        ok(await vis(p, '#widget') && art.rings === 0 && art.title === null && art.strip === before(day), 'exam: shown again, the questions are gone and the dates are back', JSON.stringify([art.rings, art.title, art.strip]));
      }
      if (day === '2026-12-14') {
        await p.clock.runFor(10 * 60000 + 1000);
        ok((await paper(p)).word === 'D-DAY', 'exam, the first day: the title box says D-DAY', (await paper(p)).word);
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 끝나는 날을 알면(자료의 exam: 12/14~12/17) 마지막 날까지 시험기간이다. 날짜 줄은 마지막 날까지의 여드레가 되고 시험 날은 모두 검은 칸. 끝나면 그날의 테마(12/18 은 크리스마스)
    const LONG = Object.assign({}, EXAM_DATA, { exam: { from: '2026-12-14', to: '2026-12-17', name: '2학기 2차 지필평가' } });
    for (const [day, want, strip] of [['2026-12-10', 'exam', before('2026-12-10')], ['2026-12-15', 'exam', '12-10~12-17 | 12-10,12-11,12-12,12-13,12-14 | 12-15 | 12-14,12-15,12-16,12-17'],
      ['2026-12-17', 'exam', '12-10~12-17 | 12-10,12-11,12-12,12-13,12-14,12-15,12-16 | 12-17 | 12-14,12-15,12-16,12-17'], ['2026-12-18', 'xmas']]) {
      p = await open(LONG, G(day));
      const art = await paper(p);
      ok((await look(p)).theme === want && (want !== 'exam' || (art.strip === strip && art.left === (day === '2026-12-10' ? '4' : '0'))) && p.errs.length === 0, `an exam that runs 12/14~12/17, ${day}: ${want}${want === 'exam' ? ', the dates run to the last day' : ''}`, JSON.stringify([(await look(p)).theme, art.left, art.strip, p.errs]));
      await p.context().close();
    }
    // 학교의 시험은 달력 테마보다 먼저다(12/22 시험, 12/19 는 크리스마스 주간). 수능 응원과 겹치면 수능 응원이 먼저다(수능 11/19, 시험 11/20)
    p = await open(Object.assign({}, calm, { events: calm.events.concat([{ name: '기말고사', date: '2026-12-22' }]) }), G('2026-12-19'));
    ok((await look(p)).theme === 'exam', 'an exam on 12/22 beats the Christmas week on 12/19', (await look(p)).theme);
    await p.context().close();
    p = await open(Object.assign({}, calm, { events: calm.events.concat([{ name: '기말고사', date: '2026-11-20' }]) }), G('2026-11-16'));
    ok((await look(p)).theme === 'suneung', 'the suneung week beats an exam on 11/20', (await look(p)).theme);
    await p.context().close();
    // 시험이 아닌 일정
    for (const n of ['모의고사', '전국연합학력평가', '지필평가 성적 확인', '기말고사 시험 범위 안내', '한국사능력검정시험']) {
      p = await open(Object.assign({}, calm, { events: calm.events.concat([{ name: n, date: '2026-12-14' }]) }), G('2026-12-10'));
      ok((await look(p)).theme === 'chalk', `a D-day named ${n} is not the exam`, (await look(p)).theme);
      await p.context().close();
    }
    p = await open(Object.assign({}, EXAM_DATA, { theme: { base: 'night', auto: false } }), G('2026-12-10'));
    ok((await look(p)).theme === 'night' && await p.evaluate(() => document.querySelector('#exam-sheet').hidden), 'theme.auto = false: no exam theme either, no exam sheet');
    await p.context().close();
    p = await open(Object.assign({}, real, { theme: { base: 'night', auto: false } }), G('2027-08-10'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no liberty theme either');
    await p.context().close();

    // 여름: 앱이 넘긴 D-day 에 여름방학이 있으면 그 7일 전부터 그날까지, 없으면 7/15~7/21. 레인 줄, 물빛 그물, 킥판도 앱 단위(--u)로 바꿔 넣은 화면에서 그대로 그려져야 하고,
    // 밝은 물 위에 놓이는 머리줄은 짙은 남색이어야 한다
    const pool = l => l.theme === 'summer' && l.panel === '#0f5270' && l.bulbs > 0 && l.above;
    const noBreak = Object.assign({}, real, { events: (real.events || []).filter(e => !String(e.name).includes('여름방학')) });
    for (const [day, want] of [['2027-07-14', 'chalk'], ['2027-07-15', 'summer'], ['2027-07-21', 'summer'], ['2027-07-22', 'chalk']]) {
      p = await open(noBreak, G(day));
      l = await look(p);
      ok(want === 'summer' ? pool(l) : l.theme === 'chalk' && l.bulbs === 0, `${day} (no summer break date): ${want}`, JSON.stringify(l));
      if (day === '2027-07-15') {
        const art = await p.evaluate(() => {
          const B = document.querySelector('.board'), z = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(B, '::before'), u = B.clientWidth / 100;
          const now = document.querySelector('.tt .now, .mock-list .now'), n = now && getComputedStyle(now), sizes = bf.backgroundSize.split(',').map(s => parseFloat(s) / u);
          return { back: bf.backgroundImage, urls: (bf.backgroundImage.match(/url\(/g) || []).length, rope: sizes[0], net: sizes[3], at: parseFloat(bf.backgroundPosition) / u, zone: z.backgroundImage, deep: parseFloat(z.backgroundSize) / u,
            edge: z.boxShadow, kick: n ? [parseFloat(n.borderTopLeftRadius) / u, parseFloat(n.borderBottomLeftRadius) / u] : null, toys: document.querySelectorAll('#deco .toy').length,
            moving: document.getAnimations().map(a => a.animationName).sort().join(), head: getComputedStyle(document.querySelector('#time, #date')).color };
        });
        ok(art.head === 'rgb(10, 51, 72)' || art.head === 'rgb(18, 74, 97)', '7/15: the header is written in deep navy on the bright water', art.head);
        ok(art.urls === 3 && !/cqw/.test(art.back) && art.rope > .6 && art.rope < .9 && art.at > .3 && art.at < .6 && art.net > 23 && art.net < 25 && art.zone.startsWith('url(') && !/cqw/.test(art.zone) && art.deep > 23 && art.deep < 25
          && /rgba\(255, 255, 255, 0\.62\)/.test(art.edge) && !/cqw/.test(art.edge) && (art.kick === null || (art.kick[0] > 1.3 && art.kick[1] < .7)) && art.toys >= 1 && art.moving.split(',').filter(n => n === 'afloat').length === art.toys,
          '7/15: the lane ropes, the net of light, the deep-water panels, the kickboard and the drifting toys are drawn in app units', JSON.stringify(Object.assign({}, art, { back: art.back.slice(0, 60), zone: art.zone.slice(0, 60) })));
        await fits(p, 'summer, real data');
        await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
        l = await look(p);
        ok(l.tree, 'summer: with a dock the duck floats at the bottom right', JSON.stringify(l));
        const mv = await p.evaluate(() => document.getAnimations().map(a => a.animationName));
        ok(mv.includes('bobber') && mv.includes('wake') && mv.includes('afloat') && mv.every(n => ['afloat', 'glint', 'bobber', 'wake'].includes(n)), 'summer: the duck bobs over its ripple; nothing else but the toys and glints moves', JSON.stringify(mv));
        await fits(p, 'summer with dock');
        await shot(p, 'theme-summer');
      }
      ok(p.errs.length === 0, `${day}: no page errors`, JSON.stringify(p.errs));
      await p.context().close();
    }
    // 여름방학 날짜가 있으면 그날을 따른다(7/23 이면 7/16~7/23). 개학은 아니다
    const breakOn = (name, date) => Object.assign({}, noBreak, { events: (noBreak.events || []).concat([{ name, date }]) });
    for (const [day, want] of [['2027-07-15', 'chalk'], ['2027-07-16', 'summer'], ['2027-07-23', 'summer'], ['2027-07-24', 'chalk']]) {
      p = await open(breakOn('여름방학식', '2027-07-23'), G(day));
      l = await look(p);
      ok(want === 'summer' ? pool(l) : l.theme === 'chalk', `${day} (여름방학식 7/23): ${want}`, JSON.stringify(l));
      await p.context().close();
    }
    p = await open(breakOn('여름 방학', '2027-07-10'), G('2027-07-05'));
    ok(pool(await look(p)), 'a D-day written "여름 방학" counts too', JSON.stringify(await look(p)));
    await p.context().close();
    p = await open(breakOn('여름방학 개학', '2027-08-16'), G('2027-08-12'));
    ok((await look(p)).theme === 'liberty', 'the day school starts again after the break does not turn summer on (8/12 is in the liberation week instead)', (await look(p)).theme);
    await p.context().close();
    p = await open(Object.assign({}, noBreak, { theme: { base: 'night', auto: false } }), G('2027-07-16'));
    ok((await look(p)).theme === 'night', 'theme.auto = false: no summer theme either');
    await p.context().close();

    // 자료에 theme 이 오면 따른다: 자동을 끄면 그 기간에도 바탕 테마다. 모르는 값은 칠판으로 본다
    p = await open(Object.assign({}, real, { theme: { base: 'chalk', auto: false } }), D(20));
    l = await look(p);
    ok(l.theme === 'chalk' && l.bulbs === 0, '12/20 with theme.auto = false: stays chalk', JSON.stringify(l));
    await p.context().close();
    p = await open(Object.assign({}, real, { theme: { base: 'no-such-theme' } }), D(20));
    l = await look(p);
    ok(l.theme === 'xmas' && p.errs.length === 0, '12/20 with an unknown base: season theme still on, no errors', JSON.stringify([l, p.errs]));
    await p.context().close();
    // 바탕 테마와 놀이 칸은 칸 켜고 끄기(on)의 참·거짓으로 온다 (지금 깔린 앱이 그대로 넘겨주는 값)
    const withOn = extra => Object.assign({}, real, { on: Object.assign({}, real.on, extra) });
    // 테마의 생김새가 앱에 넣은 화면(길이 단위를 바꾼 것)에서도 그대로 먹는지: 바탕 그림, 판의 모서리와 틈, 바늘땀·꺾쇠, 별
    const skinOf = p => p.evaluate(() => {
      const board = document.querySelector('.board'), before = getComputedStyle(board, '::before'), zones = [...document.querySelectorAll('#widget .zone')].filter(z => !z.closest('[hidden]'));
      const zs = getComputedStyle(document.querySelector('.zone-notice')), count = (t, w) => t === 'none' ? 0 : t.split(w).length - 1;
      const a = zs.backgroundColor.match(/[\d.]+/g);
      return {
        backdrop: before.content !== 'none' && before.backgroundImage !== 'none', layers: before.content === 'none' ? 0 : count(before.backgroundImage, 'linear-gradient('),
        radius: parseFloat(zs.borderTopLeftRadius), gap: parseFloat(getComputedStyle(document.querySelector('.body')).columnGap), alpha: a.length > 3 ? +a[3] : 1,
        stitches: count(zs.backgroundImage, 'repeating-linear-gradient('), brackets: count(zs.backgroundImage, 'linear-gradient(') - count(zs.backgroundImage, 'repeating-linear-gradient('),
        tones: new Set(zones.map(z => getComputedStyle(z).backgroundColor)).size, stars: document.querySelectorAll('#deco svg > circle, #deco svg > path[fill^="var"]').length,
      };
    });
    p = await open(withOn({ themeNight: true, play: true }), D(10));
    l = await look(p);
    ok(l.theme === 'night' && l.panel === '#222845' && l.bulbs === 0, 'on.themeNight → 밤하늘', JSON.stringify(l));
    let skin = await skinOf(p);
    ok(skin.backdrop && skin.stars === 7 && skin.radius > 15 && skin.alpha < 1, '밤하늘 in the app page: stars behind see-through round panels, Orion in the header', JSON.stringify(skin));
    // 미니 게임: 맨 아래 줄의 단추로 여는 창. 열기 전에는 알림판이 그대로다
    const low = await p.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(), a = r('#btn-play'), c = r('#btn-cal'), z = r('#view-normal .cols'); return a.top >= z.bottom - 1 && a.right <= c.left + 1 && Math.abs((a.top + a.bottom) - (c.top + c.bottom)) < 3; });
    ok(await vis(p, '#btn-play') && !(await vis(p, '#play')) && low && await p.getAttribute('#btn-play', 'aria-label') === '미니 게임', 'on.play → a mini-game button in the bottom row, left of the calendar button; the window is closed', String(low));
    await fits(p, 'night with the play button');
    await p.click('#btn-play');
    ok(await vis(p, '#play') && await txt(p, '#play-title') === '낙서장' && (await p.locator('#play-dots i').count()) === 13 && await p.getAttribute('#btn-play', 'aria-pressed') === 'true', 'the button opens the window on 낙서장, thirteen pages');
    await fits(p, 'night with the play window');
    for (let i = 0; i < 15 && await txt(p, '#play-title') !== '오목'; i++) await p.click('#play-next');
    const cb = await p.locator('#view-normal .cols').boundingBox(), pb = await p.locator('#play').boundingBox(), lb = await p.locator('#btn-play').boundingBox();
    ok(await txt(p, '#play-title') === '오목' && Math.abs(pb.width - cb.width) < 2 && Math.abs(pb.height - cb.height) < 2 && lb.y >= pb.y + pb.height - 1, 'the window covers the notices and leaves the bottom row', JSON.stringify([pb, cb, lb]));
    const ob = await p.locator('#omok').boundingBox();
    await p.mouse.click(ob.x + ob.width / 2, ob.y + ob.height / 2);
    ok(await p.locator('#omok circle[r=".43"]').count() === 1 && await txt(p, '#omok-turn') === '백 차례' && ob.width > 400, 'a stone is placed on the big board', JSON.stringify(ob));
    await fits(p, 'big omok in the app page');
    await shot(p, 'play-omok');
    // 체스: 오목 다음 장. 앱 화면에서도 판이 정사각형으로 크고, 말을 옮길 수 있다
    await p.click('#play-next');
    const kb = await p.locator('#chess').boundingBox(), sqc = n => [kb.x + (n.charCodeAt(0) - 96.5) * kb.width / 8, kb.y + (8.5 - +n[1]) * kb.height / 8];
    await p.mouse.click(...sqc('e2'));
    const to = await p.locator('#chess .chess-to').count();
    await p.mouse.click(...sqc('e4'));
    ok(await txt(p, '#play-title') === '체스' && Math.abs(kb.width - kb.height) < 1 && kb.width > 400 && to === 2 && await txt(p, '#chess-turn') === '흑 차례' && await p.locator('#chess text, #chess path').count() === 32, 'chess in the app page: a big square board, e2-e4 played', JSON.stringify([kb, to]));
    await fits(p, 'big chess in the app page');
    await shot(p, 'play-chess');
    // 블록 쌓기와 숫자 합치기도 앱 화면에서 판이 제 크기로 그려지고 움직인다
    for (let i = 0; i < 15 && await txt(p, '#play-title') !== '블록 쌓기'; i++) await p.click('#play-next');
    await p.click('#blocks-run');
    const bk = await p.locator('#blocks').boundingBox(), bst = await p.locator('#blocks-stage').boundingBox();
    ok(await txt(p, '#play-title') === '블록 쌓기' && Math.abs(bk.width * 2 - bk.height) < 2 && bk.height > bst.height - bst.height / 20 - 2 && await p.evaluate(() => window.boardPlay.blk.run), 'blocks in the app page: a tall board filling the stage, running', JSON.stringify([bk, bst]));
    await fits(p, 'big blocks in the app page');
    await shot(p, 'play-blocks');
    await p.click('#play-next');
    ok(await txt(p, '#play-title') === '숫자 합치기' && !(await p.evaluate(() => window.boardPlay.blk.run)) && await p.locator('#merge text').count() === 2, 'merge in the app page; leaving 블록 쌓기 paused it');
    await fits(p, 'big merge in the app page');
    // 원 그리기: 앱 화면에서도 큰 판에 한 붓으로 그리면 정확도가 나온다
    for (let i = 0; i < 15 && await txt(p, '#play-title') !== '원 그리기'; i++) await p.click('#play-next');
    const cc = await p.locator('#circle').boundingBox();
    for (let i = 0; i <= 80; i++) {
      const t = i / 80 * 2 * Math.PI, X = cc.x + cc.width * (.5 + .3 * Math.cos(t)), Y = cc.y + cc.height * (.5 + .3 * Math.sin(t));
      if (i === 0) { await p.mouse.move(X, Y); await p.mouse.down(); } else await p.mouse.move(X, Y);
    }
    await p.mouse.up();
    ok(await txt(p, '#play-title') === '원 그리기' && Math.abs(cc.width - cc.height) < 1.5 && await p.evaluate(() => window.boardPlay.circle.acc >= 985), 'circle in the app page: a drawn ring is scored', await txt(p, '#circle-score'));
    await fits(p, 'big circle in the app page');
    await shot(p, 'play-circle');
    // 닫았다 다시 열면 보던 놀이가 그대로 나온다
    await p.click('#play-close');
    ok(!(await vis(p, '#play')) && await vis(p, '#rows') && await p.getAttribute('#btn-play', 'aria-pressed') === 'false', '닫기 → the notices are back');
    await p.click('#btn-play');
    ok(await txt(p, '#play-title') === '원 그리기', 'opened again on the game that was on screen', await txt(p, '#play-title'));
    for (let i = 0; i < 15 && await txt(p, '#play-title') !== '낙서장'; i++) await p.click('#play-prev');
    const db = await p.locator('#draw').boundingBox();
    await p.mouse.move(db.x + 40, db.y + 40); await p.mouse.down(); await p.mouse.move(db.x + db.width / 2, db.y + db.height / 2, { steps: 4 }); await p.mouse.up();
    ok(await txt(p, '#play-title') === '낙서장' && Math.abs(db.width / db.height - 3) < .05 && !(await p.isDisabled('#draw-clear')), 'drawing works on the big 낙서장', JSON.stringify(db));
    // 큰 낙서장의 도구가 앱 화면에서도 다 보이고(판 안에 들어가고) 쓰인다
    ok(await p.locator('#draw-tools button:visible').count() === 9 && await p.locator('#draw-vars button:visible').count() === 5 && await p.locator('#draw-widths button:visible').count() === 5 && await p.locator('#draw-colors button:visible').count() === 10, 'the toolbox opens on the big 낙서장: tool groups, the kinds of the chosen group, widths, colours');
    await p.click('#draw-tools button[data-g=stamp]'); await p.click('#draw-vars button[data-t=flower]'); await p.click('#draw-widths button[data-w="3"]'); await p.click('#draw-colors button:nth-child(8)');
    await p.mouse.click(db.x + db.width * .7, db.y + db.height * .5);
    await p.click('#draw-tools button[data-g=fun]'); await p.click('#draw-vars button[data-t=neon]'); await p.click('#draw-tools button[data-t=mirror]');
    await p.mouse.move(db.x + db.width * .1, db.y + db.height * .7); await p.mouse.down(); await p.mouse.move(db.x + db.width * .3, db.y + db.height * .4, { steps: 5 }); await p.mouse.up();
    await p.click('#draw-tools button[data-paper]'); await p.click('#draw-tools button[data-paper]');
    const kept = await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('classboard.play')); return [s.ink.length, s.ink[1].t, s.ink[1].w, s.ink[1].c, s.ink[2].t, s.ink[2].m, s.paper, document.querySelector('#draw').className]; });
    ok(JSON.stringify(kept) === JSON.stringify([3, 'flower', 3, 7, 'neon', 1, 2, 'grid axis']), 'stamp, pen kind, width, colour, mirror and paper are kept', JSON.stringify(kept));
    // 만년필은 빠르기에 따라 굵기가 달라지고, 올가미로 고른 것은 옮겨진다
    await p.click('#draw-tools button[data-t=mirror]'); await p.click('#draw-tools button[data-g=pen]'); await p.click('#draw-vars button[data-t=fount]');
    await p.mouse.move(db.x + db.width * .45, db.y + db.height * .2); await p.mouse.down(); await p.mouse.move(db.x + db.width * .5, db.y + db.height * .25, { steps: 8 }); await p.mouse.move(db.x + db.width * .6, db.y + db.height * .2, { steps: 2 }); await p.mouse.up();
    const fo = await p.evaluate(() => { const k = JSON.parse(localStorage.getItem('classboard.play')).ink[3]; return [k.t, typeof k.v, k.v && k.v.length === k.p.length / 2, k.p[0]]; });
    ok(fo[0] === 'fount' && fo[1] === 'string' && fo[2], 'the fountain pen keeps a width for every point', JSON.stringify(fo));
    await p.click('#draw-tools button[data-g=lasso]');
    await p.mouse.click(db.x + db.width * .5, db.y + db.height * .25);
    ok(await p.evaluate(() => (window.boardPlay.inkPad.st.sel || { items: [] }).items.length) === 1 && await p.locator('#draw-vars button[data-act=del]:visible').count() === 1, 'the lasso picks the stroke that was tapped');
    await p.mouse.move(db.x + db.width * .5, db.y + db.height * .25); await p.mouse.down(); await p.mouse.move(db.x + db.width * .5, db.y + db.height * .45, { steps: 4 }); await p.mouse.up();
    ok(await p.evaluate(x0 => { const k = JSON.parse(localStorage.getItem('classboard.play')).ink[3]; return k.p[0] === x0 && k.p[1] > .3; }, fo[3]), 'dragging the picked stroke moves it', JSON.stringify(await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.play')).ink[3].p.slice(0, 4))));
    await p.click('#draw-undo'); await p.click('#draw-undo');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.play')).ink.length) === 3 && !(await p.isDisabled('#draw-redo')), 'two 무르기: the move and the fountain-pen stroke are taken back');
    await fits(p, 'big 낙서장 with its tools in the app page');
    await shot(p, 'play-draw');
    await p.click('#draw-undo');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.play')).ink.length) === 2, '무르기 takes back the last stroke');
    await p.evaluate(() => window.boardUpdate());
    ok(!(await p.isDisabled('#draw-clear')) && await txt(p, '#play-title') === '낙서장', 'a redraw keeps the page and the drawing');
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'play: no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();
    p = await open(withOn({ themeWalnut: true }), D(20));
    l = await look(p);
    ok(l.theme === 'xmas', '12/20 with on.themeWalnut: the season theme wins', JSON.stringify(l));
    await p.context().close();
    p = await open(withOn({ themeWalnut: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'jogakbo' && l.panel === '#35302c' && l.bulbs === 0 && !(await vis(p, '#play')) && !(await vis(p, '#btn-play')), '12/20 with on.themeAuto = false: stays 조각보(themeWalnut), and no mini-game button unless on.play', JSON.stringify(l));
    skin = await skinOf(p);
    ok(!skin.backdrop && skin.stitches === 4 && skin.tones >= 3 && skin.radius < 8 && skin.gap < 9, '조각보 in the app page: dyed pieces with stitches and narrow seams', JSON.stringify(skin));
    await fits(p, 'jogakbo, real data');
    await shot(p, 'theme-jogakbo');
    await p.context().close();
    p = await open(withOn({ themeInk: true, play: 'yes' }), D(10));
    l = await look(p);
    ok(l.theme === 'grid' && l.panel === '#1e2630' && !(await vis(p, '#play')) && !(await vis(p, '#btn-play')), 'on.themeInk → 모눈종이; a non-boolean play value does not bring the button', JSON.stringify(l));
    skin = await skinOf(p);
    ok(skin.backdrop && skin.layers === 5 && skin.brackets === 8 && skin.alpha < 1, '모눈종이 in the app page: grid and ruler behind bracketed panels', JSON.stringify(skin));
    await fits(p, 'grid, real data');
    await shot(p, 'theme-grid');
    await p.context().close();
    // 스티커(밝은 테마): 입력 페이지는 themeNight 와 themeInk 를 함께 참으로 적는다
    p = await open(withOn({ themeNight: true, themeInk: true }), D(10));
    l = await look(p);
    ok(l.theme === 'sticker' && l.panel === '#f4efef', 'on.themeNight + on.themeInk → 스티커 (밤하늘도 모눈종이도 아니다)', JSON.stringify(l));
    const lit = await p.evaluate(() => ({ scheme: getComputedStyle(document.documentElement).colorScheme, rim: getComputedStyle(document.querySelector('#today-box')).boxShadow, deco: document.querySelectorAll('#deco svg').length }));
    ok(lit.scheme === 'light' && /rgb\(247, 243, 241\) 0px 0px 0px/.test(lit.rim), 'sticker in the app page: light colours, cream die-cut rim round the panels', JSON.stringify(lit));
    await fits(p, 'sticker, real data');
    await shot(p, 'theme-sticker');
    await p.context().close();
    // 크레파스(밝은 테마): 입력 페이지는 themeWalnut 과 themeInk 를 함께 참으로 적는다
    p = await open(withOn({ themeWalnut: true, themeInk: true }), D(10));
    l = await look(p);
    ok(l.theme === 'crayon' && l.panel === '#ece8df', 'on.themeWalnut + on.themeInk → 크레파스 (조각보도 모눈종이도 아니다)', JSON.stringify(l));
    const wax = await p.evaluate(() => { const z = getComputedStyle(document.querySelector('#today-box')); return { scheme: getComputedStyle(document.documentElement).colorScheme, mask: (z.webkitMaskBoxImageSource || '').slice(0, 30), grain: z.backgroundImage.slice(0, 30) }; });
    ok(wax.scheme === 'light' && wax.mask.startsWith('url(') && wax.grain.startsWith('url('), 'crayon in the app page: light colours, rough crayon edges and wax grain on the panels', JSON.stringify(wax));
    await fits(p, 'crayon, real data');
    await shot(p, 'theme-crayon');
    await p.context().close();
    // 상자 고양이(밝은 테마): 입력 페이지는 themeNight, themeWalnut, themeInk 셋을 함께 참으로 적는다
    p = await open(withOn({ themeNight: true, themeWalnut: true, themeInk: true }), D(10));
    l = await look(p);
    ok(l.theme === 'catbox' && l.panel === '#d8bf99', 'on.themeNight + on.themeWalnut + on.themeInk → 상자 고양이 (스티커도 크레파스도 아니다)', JSON.stringify(l));
    const box = await p.evaluate(() => { const z = getComputedStyle(document.querySelector('#today-box')), cat = document.querySelector('#deco [data-cat]'), c = cat && cat.getBoundingClientRect(), B = document.querySelector('.board');
      const zones = [...document.querySelectorAll('#widget .zone')].filter(e => !e.closest('[hidden]')).map(e => e.getBoundingClientRect());
      return { scheme: getComputedStyle(document.documentElement).colorScheme, lid: /rgb\(236, 220, 188\) 0px -/.test(z.boxShadow), wall: getComputedStyle(B, '::before').backgroundImage.includes('gradient'),
        sits: !!c && zones.some(r => c.left >= r.left - 1 && c.right <= r.right + 1 && Math.abs(c.bottom - r.top) <= B.clientWidth * .006), moves: document.getAnimations().length }; });
    ok(box.scheme === 'light' && box.lid && box.wall && box.sits && box.moves >= 1 && box.moves <= 3, 'catbox in the app page: light colours, box panels with a lid edge on the wall, the cat sits right on a panel', JSON.stringify(box));
    await fits(p, 'catbox, real data');
    await shot(p, 'theme-catbox');
    await p.context().close();
    // 하늘: 입력 페이지는 themeNight 와 themeWalnut 을 함께 참으로 적는다. 하늘빛과 판 빛깔은 시각을 따라 바뀐다
    const skyOf = q => q.evaluate(() => { const root = document.documentElement, B = document.querySelector('.board'), before = getComputedStyle(B, '::before').backgroundImage, sun = document.querySelector('#deco [data-sun]');
      const dot = document.querySelector('#deco [data-periods] circle'), d = dot && dot.getBoundingClientRect(), head = document.querySelector('#head').getBoundingClientRect();
      return { sky: root.dataset.sky || '', top: root.style.getPropertyValue('--sky-top'), town: before.includes('url('), layers: before.split('gradient(').length - 1, sun: sun ? +sun.dataset.sun : null, moon: !!document.querySelector('#deco [data-moon]'),
        dots: document.querySelectorAll('#deco [data-periods] circle').length, inHead: !!d && d.top >= head.top - 2 && d.bottom <= head.bottom + B.clientWidth * .01, glow: B.style.getPropertyValue('--sun-x') }; });
    p = await open(withOn({ themeNight: true, themeWalnut: true }), D(10));
    l = await look(p);
    let sk = await skyOf(p);
    ok(l.theme === 'haneul' && /^#[0-9a-f]{6}$/.test(l.panel) && l.panel !== '#222845' && l.panel !== '#35302c', 'on.themeNight + on.themeWalnut → 하늘 (밤하늘도 조각보도 아니다)', JSON.stringify(l));
    ok(sk.sky === 'day' && /^#[0-9a-f]{6}$/.test(sk.top) && sk.town && sk.layers >= 3 && sk.sun > 15 && sk.sun < 50 && !sk.moon && sk.dots === calm.lessons.length && sk.inHead && /%$/.test(sk.glow),
      'haneul in the app page at 10:35: a daytime sky with the town strip, the sun on its path with a dot for each period', JSON.stringify(sk));
    await fits(p, 'haneul, real data');
    await shot(p, 'theme-haneul');
    const dayPanel = l.panel;
    await p.context().close();
    p = await open(withOn({ themeNight: true, themeWalnut: true }), D(10, '20:30'));
    l = await look(p); sk = await skyOf(p);
    ok(l.theme === 'haneul' && l.panel !== dayPanel && sk.sky === 'night' && sk.moon && sk.sun === null && sk.dots === 0, 'haneul in the app page at 20:30: night sky, the moon on the path, darker panels', JSON.stringify([l, sk]));
    await fits(p, 'haneul at night, real data');
    await shot(p, 'theme-haneul-night');
    await p.context().close();
    // 테마 속 살아 있는 장치: 앱에 넣은 화면에서도 실제 자료(시간표, 급식)를 따라 그려진다. 교시나 급식이 없는 날에는 장치 없이 그린다
    {
      const device = p => p.evaluate(() => {
        const q = s => document.querySelector(s), d = (s, k) => { const e = q(s); return e ? e.dataset[k] : null; };
        return { tally: d('#deco [data-tally]', 'tally'), week: d('#deco svg[data-week]', 'week'), flight: d('#deco svg[data-flight]', 'flight'), axis: d('#deco [data-axis]', 'axis'), subject: d('#deco [data-subject]', 'subject'), meal: d('#deco [data-meal]', 'meal'), cat: d('#deco [data-cat]', 'cat'),
          moon: q('#deco-foot').hidden ? null : d('#deco-foot svg', 'moon'), lit: d('#deco-foot svg', 'lit'), past: document.querySelectorAll('#tt li.past').length, svgs: document.querySelectorAll('#deco svg').length, marks: document.querySelectorAll('#deco svg > *').length,
          units: /cqw/.test(q('#deco').innerHTML + q('#deco-foot').innerHTML) };
      });
      const THEMES = { chalk: {}, night: { themeNight: true }, jogakbo: { themeWalnut: true }, grid: { themeInk: true }, sticker: { themeNight: true, themeInk: true }, crayon: { themeWalnut: true, themeInk: true }, catbox: { themeNight: true, themeWalnut: true, themeInk: true } };
      const dock = p => p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
      const seen = {}, later = {}, bare = {};
      for (const [name, on] of Object.entries(THEMES)) {
        p = await open(withOn(on), D(10));
        if (name === 'night') await dock(p); // 달은 아래 구석 그림이라 앱 줄이 있어야 놓인다
        seen[name] = Object.assign(await device(p), { theme: (await look(p)).theme, errs: p.errs.concat((await calls(p)).filter(c => c.startsWith('error:'))) });
        await fits(p, `${name} with its device, real data`);
        await p.context().close();
        // 14:40(6교시): 가려 둔 알림판을 열어 놓고 본다
        p = await open(withOn(on), D(10, '14:40'));
        if (await vis(p, '#btn-show')) await p.click('#btn-show');
        later[name] = Object.assign(await device(p), { errs: p.errs.concat((await calls(p)).filter(c => c.startsWith('error:'))) });
        await p.context().close();
        // 교시도 급식도 없는 날
        p = await open(Object.assign({}, withOn(on), { lessons: [], meals: { lunch: [], dinner: [] } }), D(10));
        bare[name] = Object.assign(await device(p), { errs: p.errs.concat((await calls(p)).filter(c => c.startsWith('error:'))) });
        await fits(p, `${name} on a day without lessons or meals`);
        await p.context().close();
      }
      const all = [seen, later, bare].flatMap(o => Object.values(o));
      ok(Object.entries(THEMES).every(([name]) => seen[name].theme === name) && all.every(d => d.errs.length === 0 && !d.units), 'devices in the app page: each base theme opens, drawn in app units, no page errors', JSON.stringify(all.filter(d => d.errs.length || d.units)));
      ok(seen.chalk.tally === '2' && seen.chalk.past === 2 && later.chalk.tally === '5' && bare.chalk.tally === null && bare.chalk.svgs === 0, 'chalk: a stroke of 正 for each period that is over (2 at 10:35, 5 at 14:40), nothing on a day without lessons', JSON.stringify([seen.chalk, later.chalk, bare.chalk]));
      ok(seen.night.moon !== null && +seen.night.lit <= 3 && bare.night.moon === null, 'night on 12/10/2026 with a dock: the new moon in the corner (no corner drawing without a dock)', JSON.stringify([seen.night, bare.night]));
      ok(seen.jogakbo.week === '3' && bare.jogakbo.week === '3', 'jogakbo on a Thursday: three patches sewn before today\'s, with or without lessons', JSON.stringify([seen.jogakbo, bare.jogakbo]));
      ok(+seen.grid.flight > 15 && +seen.grid.flight < 40 && +seen.grid.axis === calm.lessons.length && +later.grid.flight > +seen.grid.flight && bare.grid.flight === '100' && bare.grid.axis === null,
        'grid: the plane is further along at 14:40 than at 10:35, a tick for each period; on a day without lessons it has landed and there are no ticks', JSON.stringify([seen.grid, later.grid, bare.grid]));
      ok(seen.sticker.subject === 'abc' && later.sticker.subject === 'pencil' && bare.sticker.subject === null && bare.sticker.marks === 3, 'sticker: 영어 at 10:35, a pencil for the period without a subject at 14:40, and on a day without lessons the heart, star and sparkle', JSON.stringify([seen.sticker, later.sticker, bare.sticker]));
      ok(seen.crayon.meal === 'meat' && later.crayon.meal === 'egg' && bare.crayon.meal === null && bare.crayon.svgs === 1, 'crayon: 돈육보쌈 at lunch, 스크램블드에그 for dinner after lunch time, and the cloud on a day without meals', JSON.stringify([seen.crayon, later.crayon, bare.crayon]));
      ok(seen.catbox.cat === 'loaf' && later.catbox.cat === 'sleep' && bare.catbox.cat === 'loaf', 'catbox: a loaf in the morning, asleep in the afternoon, a loaf on a day without lessons', JSON.stringify([seen.catbox, later.catbox, bare.catbox]));
    }
    p = await open(Object.assign({}, real, { theme: 'broken' }), D(10));
    l = await look(p);
    ok(l.theme === 'chalk' && p.errs.length === 0, 'a broken theme value falls back to chalk', JSON.stringify([l, p.errs]));
    await p.context().close();
    // 입력 페이지에서 시기별 테마를 직접 고른 반: 날짜와 상관없이 그 테마다. 크리스마스 주간에 새해를 골라도 새해, 끈 자동도 상관없다
    for (const [key, name, day] of [['themeXmas', 'xmas', 10], ['themeNewyear', 'newyear', 20], ['themeSprout', 'sprout', 10], ['themeBlossom', 'blossom', 10], ['themeThanks', 'thanks', 10], ['themeGrad', 'grad', 10]]) {
      p = await open(withOn({ [key]: true, themeNight: true, themeAuto: false }), D(day));
      l = await look(p);
      ok(l.theme === name && p.errs.length === 0, `on.${key} on 12/${day}: ${name} (beats the base theme, the season and auto off)`, JSON.stringify([l.theme, p.errs]));
      await fits(p, `picked ${name}`);
      await p.context().close();
    }
    p = await open(withOn({ themeSprout: true, themeThanks: true, themeNight: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'fest' && p.errs.length === 0, 'on.themeSprout + on.themeThanks on 12/20: fest (beats the base theme, xmas and auto off)', JSON.stringify([l.theme, p.errs]));
    await fits(p, 'picked fest');
    await p.context().close();
    // 학교 축제 낮(밝은 테마): 새 학기와 벚꽃을 함께 참으로. 풍선이 머리줄에, 앱 줄이 있으면 팝콘 상자가 아래 구석에
    p = await open(withOn({ themeSprout: true, themeBlossom: true, themeAuto: false }), D(20));
    l = await look(p);
    const day = await p.evaluate(() => ({ light: getComputedStyle(document.documentElement).colorScheme, edge: getComputedStyle(document.querySelector('.zone-notice')).boxShadow,
      back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage, bals: document.querySelectorAll('#deco .bal').length, moving: document.getAnimations().length }));
    ok(l.theme === 'festday' && l.panel === '#f1f3ee' && day.light === 'light' && l.above && p.errs.length === 0, 'on.themeSprout + on.themeBlossom on 12/20: festday (beats xmas and auto off), balloons in the header', JSON.stringify([l, p.errs]));
    ok(/rgb\(43, 49, 87\)/.test(day.edge) && !/cqw/.test(day.back) && day.back.includes('svg') && day.bals >= 3 && day.moving === day.bals, 'festday: navy edges, confetti and swaying balloons drawn in app units', JSON.stringify(day));
    await fits(p, 'picked festday');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
    ok((await look(p)).tree, 'festday: with a dock the popcorn box stands at the bottom right');
    await fits(p, 'festday with dock');
    await shot(p, 'festday');
    await p.context().close();
    p = await open(withOn({ themeSprout: true, themeBlossom: true, themeThanks: true }), D(20));
    ok((await look(p)).theme === 'fest', 'all three true: the night festival wins');
    await p.context().close();
    // 독도: 졸업과 크리스마스를 함께 참으로
    p = await open(withOn({ themeGrad: true, themeXmas: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'dokdo' && l.panel === '#243a44' && p.errs.length === 0, 'on.themeGrad + on.themeXmas on 12/20: dokdo (beats xmas and auto off)', JSON.stringify([l, p.errs]));
    await fits(p, 'picked dokdo');
    await p.context().close();
    // 호국보훈: 감사와 새해를 함께 참으로
    p = await open(withOn({ themeThanks: true, themeNewyear: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'memorial' && l.panel === '#2b3344' && p.errs.length === 0, 'on.themeThanks + on.themeNewyear on 12/20: memorial (beats xmas and auto off)', JSON.stringify([l, p.errs]));
    await fits(p, 'picked memorial');
    await p.context().close();
    // 여름: 벚꽃과 눈 오는 날을 함께 참으로
    p = await open(withOn({ themeBlossom: true, themeSnow: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'summer' && l.panel === '#0f5270' && p.errs.length === 0 && await p.evaluate(() => document.querySelector('#snowfall').children.length + document.querySelectorAll('.petals i, #petals i').length) === 0,
      'on.themeBlossom + on.themeSnow on 12/20: summer (not blossom or snow; beats xmas and auto off), no flakes or petals', JSON.stringify([l, p.errs]));
    await fits(p, 'picked summer');
    await p.context().close();
    // 광복: 새해와 눈 오는 날을 함께 참으로
    p = await open(withOn({ themeNewyear: true, themeSnow: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'liberty' && l.panel === '#30333a' && p.errs.length === 0 && await p.evaluate(() => document.querySelector('#snowfall').children.length) === 0,
      'on.themeNewyear + on.themeSnow on 12/20: liberty (not new year or snow; beats xmas and auto off), no flakes', JSON.stringify([l, p.errs]));
    await fits(p, 'picked liberty');
    await p.context().close();
    // 한가위: 감사와 눈 오는 날을 함께 참으로. 한가위 주가 아닐 때 고르면 보름달을 그린다
    p = await open(withOn({ themeThanks: true, themeSnow: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'hangawi' && l.panel === '#e9e3d5' && p.errs.length === 0 && await p.evaluate(() => document.querySelector('#snowfall').children.length) === 0
      && await p.evaluate(() => { const s = document.querySelector('#deco svg'); return !s || s.dataset.moon === '15'; }),
      'on.themeThanks + on.themeSnow on 12/20: hangawi (not thanks or snow; beats xmas and auto off), a full moon, no flakes', JSON.stringify([l, p.errs]));
    await fits(p, 'picked hangawi');
    await p.context().close();
    // 한글날: 새 학기와 새해를 함께 참으로
    p = await open(withOn({ themeSprout: true, themeNewyear: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'hangul' && l.panel === '#eeeadd' && p.errs.length === 0 && await p.evaluate(() => getComputedStyle(document.querySelector('.main'), '::before').content !== 'none'),
      'on.themeSprout + on.themeNewyear on 12/20: hangul (not sprout or new year; beats xmas and auto off), the stroke is drawn', JSON.stringify([l, p.errs]));
    await fits(p, 'picked hangul');
    await p.context().close();
    // 단풍: 벚꽃과 감사를 함께 참으로. 11/1~11/10 이 아닌 날에 고르면 한창때(엿새째)의 산이다. 꽃잎은 날리지 않는다
    p = await open(withOn({ themeBlossom: true, themeThanks: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'maple' && l.panel === '#f4ecdb' && p.errs.length === 0
      && await p.evaluate(() => { const s = document.querySelector('#ridges svg'); return !!s && s.dataset.day === '5' && s.querySelectorAll('[data-ridge]').length === 7 && document.querySelector('#petals').children.length === 0; }),
      'on.themeBlossom + on.themeThanks on 12/20: maple (not blossom or thanks; beats xmas and auto off), the mountain of the sixth day, no petals', JSON.stringify([l, p.errs]));
    await fits(p, 'picked maple');
    await p.context().close();
    // 수능 응원: 졸업과 눈 오는 날을 함께 참으로. 그 주가 아니면 답란은 비워 두고, 눈송이는 내리지 않는다
    p = await open(withOn({ themeGrad: true, themeSnow: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'suneung' && l.panel === '#213051' && p.errs.length === 0
      && await p.evaluate(() => { const s = document.querySelector('#omr svg'), r = document.querySelector('#deco svg.count'); return !!s && s.dataset.left === '333' && !!r && r.querySelectorAll('[data-marked]').length === 0 && r.querySelectorAll('[data-choice]').length === 8 && document.querySelector('#snowfall').children.length === 0; }),
      'on.themeGrad + on.themeSnow on 12/20: suneung (not grad or snow; beats xmas and auto off), a blank answer row, no snowflakes', JSON.stringify([l, p.errs]));
    await fits(p, 'picked suneung');
    await p.context().close();
    // 시험기간: 졸업과 새해를 함께 참으로. 다가오는 시험을 모르면 이번 주(월~일)의 날짜가 놓이고 오늘에 동그라미. 가려 둔 시험지의 제목 칸에는 남은 날이 없다
    p = await open(withOn({ themeGrad: true, themeNewyear: true, themeAuto: false }), D(20));
    l = await look(p);
    ok(l.theme === 'exam' && l.panel === '#e2ded2' && p.errs.length === 0
      && await p.evaluate(() => { const s = document.querySelector('#exam-sheet svg'), r = document.querySelector('#deco svg.strip'); return !!s && s.dataset.left === '' && !!r && r.dataset.days === '12-14~12-20' && r.querySelectorAll('[data-day]').length === 7
        && r.querySelectorAll('[data-crossed]').length === 6 && r.querySelector('[data-today]').dataset.today === '12-20' && r.querySelectorAll('[data-exam]').length === 0 && document.querySelector('#snowfall').children.length === 0; }),
      'on.themeGrad + on.themeNewyear on 12/20: exam (not grad or newyear; beats xmas and auto off), this week with today ringed', JSON.stringify([l, p.errs]));
    await fits(p, 'picked exam');
    await p.context().close();
    p = await open(withOn({ themeXmas: 'yes' }), D(10));
    ok((await look(p)).theme === 'chalk', 'a non-boolean pick is ignored');
    await p.context().close();
  }

  // ---------------------------------------------------------------- 날씨: 앱(3.0부터)이 weather 를 주면 눈 오는 날, 비 오는 날 테마가 켜진다
  {
    console.log('[weather in the app page]');
    const real = calm; // 시험기간 테마가 끼어들지 않는 자료
    const D = (d, t = '10:35') => `2026-12-${d}T${t}:00+09:00`;
    const at = (d, min = 0) => Date.parse(D(d)) + min * 60000;
    const withOn = (extra, more) => Object.assign({}, real, { on: Object.assign({}, real.on, extra) }, more);
    const SNOW = '#2e3947', CHALK = '#32413a';
    const look = p => p.evaluate(() => {
      const box = document.querySelector('#snowfall'), flakes = [...box.children], board = document.querySelector('.board').getBoundingClientRect(), foot = document.querySelector('#deco-foot');
      const zone = getComputedStyle(document.querySelector('.zone-notice')), anims = document.getAnimations();
      const props = new Set();
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return {
        theme: document.documentElement.dataset.theme || 'chalk', panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
        flakes: flakes.length, shown: !box.hidden, running: anims.filter(a => a.playState === 'running').length, props: [...props].sort().join(),
        // 길이 단위를 바꾼 뒤에도 눈송이의 크기와 떨어지는 거리, 판 위에 쌓인 눈의 크기가 살아 있는지
        size: flakes.length ? Math.max(...flakes.map(f => f.getBoundingClientRect().width)) / board.width * 100 : 0,
        fall: parseFloat(box.style.getPropertyValue('--fall')) / board.height || 0,
        cap: zone.backgroundImage.includes('svg') ? zone.backgroundSize.split(' ').map(x => parseFloat(x) / board.width * 100).map(x => +x.toFixed(2)).join('x') : '',
        snowman: !foot.hidden && !foot.querySelector('.pat') && foot.querySelectorAll('svg circle').length >= 2, bulbs: document.querySelectorAll('#deco svg:not([data-live]) g').length,
      };
    });
    // 지금 눈이 온다: 눈 오는 날 테마와 눈송이
    let p = await open(Object.assign({}, real, { weather: { kind: 'snow', now: true, at: at(10) } }), D(10));
    let l = await look(p);
    ok(l.theme === 'snow' && l.panel === SNOW && !l.snowman, 'snow now → the snow theme (no corner drawing without the app row)', JSON.stringify(l));
    ok(l.shown && l.flakes === 26 && l.running === 26 && l.props === 'opacity,transform', 'snow now → 26 flakes fall, moving only transform and opacity', JSON.stringify(l));
    ok(l.size > .2 && l.size < 1 && l.fall > 1 && l.fall < 1.2 && l.cap === '9x0.72', 'the packaged page keeps the flake size, the fall distance and the snow caps', JSON.stringify(l));
    await fits(p, 'snow, real data');
    // 즐겨찾는 앱 줄이 있으면 아래 구석에 눈사람이 선다
    const icon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="#5b8"/></svg>').toString('base64');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
    l = await look(p);
    ok(l.snowman && l.flakes === 26, 'with the app row: the snowman stands in the corner', JSON.stringify(l));
    await fits(p, 'snow with the app row, real data');
    await shot(p, 'theme-snow');
    // 다음에 받은 날씨: 그쳤다 → 눈 쌓인 화면은 남고 눈송이는 없다
    await p.evaluate(a => { window.__data.weather = { kind: 'snow', now: false, at: a }; window.boardUpdate(); }, at(10));
    l = await look(p);
    ok(l.theme === 'snow' && l.flakes === 0 && !l.shown && l.running === 0, 'snow stopped within two hours → still the snow theme, no flakes', JSON.stringify(l));
    // 날씨가 더 오지 않는다(맑아졌거나 앱이 받지 못한다) → 바탕 테마로
    await p.evaluate(() => { delete window.__data.weather; window.boardUpdate(); });
    l = await look(p);
    ok(l.theme === 'chalk' && l.panel === CHALK && l.flakes === 0 && !l.snowman && l.cap === '', 'no weather → back to chalk, nothing left behind', JSON.stringify(l));
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'weather: no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();

    // 받은 지 90분이 넘은 날씨는 쓰지 않는다 (앱이 넘기지 않지만 화면도 한 번 더 본다). 켜 둔 채로 시간이 지나도 꺼진다
    p = await open(Object.assign({}, real, { weather: { kind: 'snow', now: true, at: at(10, -88) } }), D(10));
    l = await look(p);
    ok(l.theme === 'snow' && l.flakes === 26, 'weather 88 minutes old: still used', JSON.stringify(l));
    await p.clock.runFor(3 * 60000);
    l = await look(p);
    ok(l.theme === 'chalk' && l.flakes === 0 && l.running === 0, 'the same weather three minutes later (91 minutes old): no longer used', JSON.stringify(l));
    await p.context().close();
    for (const [name, weather] of [['91 minutes old', { kind: 'snow', now: true, at: at(10, -91) }], ['from two hours ahead (a wrong clock)', { kind: 'snow', now: true, at: at(10, 120) }],
      ['rain 91 minutes old', { kind: 'rain', now: true, at: at(10, -91) }], ['an unknown kind', { kind: 'hail', now: true, at: at(10) }],
      ['without a time', { kind: 'snow', now: true }], ['not an object', 'snow'], ['null', null]]) {
      p = await open(Object.assign({}, real, { weather }), D(10));
      l = await look(p);
      ok(l.theme === 'chalk' && l.flakes === 0 && l.running === 0 && p.errs.length === 0, `weather ${name}: stays chalk, nothing moves, no errors`, JSON.stringify([l, p.errs]));
      await p.context().close();
    }

    // 입력 페이지에서 "눈 오는 날"을 고른 반: 날씨가 없어도 눈 오는 날 테마이고 눈송이가 내린다
    p = await open(withOn({ themeSnow: true, themeAuto: false }), D(10));
    l = await look(p);
    ok(l.theme === 'snow' && l.flakes === 26 && l.running === 26, 'on.themeSnow without weather: the snow theme with falling flakes', JSON.stringify(l));
    await fits(p, 'picked snow');
    await p.context().close();

    // 저절로 바꾸기를 끈 반: 눈이 와도 고른 바탕 테마 그대로
    p = await open(withOn({ themeNight: true, themeAuto: false }, { weather: { kind: 'snow', now: true, at: at(10) } }), D(10));
    l = await look(p);
    ok(l.theme === 'night' && l.flakes === 0 && l.running === 0, 'on.themeAuto = false: snow does not change the theme', JSON.stringify(l));
    await p.context().close();
    // 바탕 테마를 고른 반: 눈이 오는 동안에는 눈 오는 날, 그치고 날씨가 사라지면 고른 테마
    p = await open(withOn({ themeNight: true }, { weather: { kind: 'snow', now: true, at: at(10) } }), D(10));
    l = await look(p);
    ok(l.theme === 'snow' && l.flakes === 26, 'on.themeNight while it snows: the snow theme', JSON.stringify(l));
    await p.evaluate(() => { delete window.__data.weather; window.boardUpdate(); });
    l = await look(p);
    ok(l.theme === 'night' && l.flakes === 0, 'on.themeNight after the snow: 밤하늘 again', JSON.stringify(l));
    await p.context().close();

    // 시기별 테마가 먼저다: 크리스마스 주간에는 크리스마스 테마 위에 눈송이만 내린다
    p = await open(Object.assign({}, real, { weather: { kind: 'snow', now: true, at: at(21) } }), D(21));
    l = await look(p);
    ok(l.theme === 'xmas' && l.bulbs > 20 && l.flakes === 26 && l.running === 26, '12/21 while it snows: xmas with flakes', JSON.stringify(l));
    await fits(p, 'xmas with snow, real data');
    await shot(p, 'theme-xmas-snow');
    await p.context().close();
    p = await open(Object.assign({}, real, { weather: { kind: 'snow', now: false, at: at(21) } }), D(21));
    l = await look(p);
    ok(l.theme === 'xmas' && l.flakes === 0 && l.running === 0, '12/21 after the snow stopped: xmas, nothing moves', JSON.stringify(l));
    await p.context().close();

    // 수업 중 가려 둔 동안에는 판 뒤로 내리던 눈송이를 지운다. 움직이는 것은 가림판 그림의 눈송이 열두 개뿐이다
    const coverMoves = q => q.evaluate(() => { const C = document.querySelector('#cover-art'), M = C.querySelector('.cv-move'), all = document.getAnimations();
      return { all: all.length, mine: all.filter(a => a.effect.target.parentElement === M).length, names: [...new Set(all.map(a => a.animationName))].sort().join(), pieces: M ? M.childElementCount : 0 }; });
    p = await open(Object.assign({}, real, { weather: { kind: 'snow', now: true, at: at(10, 20) } }), D(10, '10:55'));
    l = await look(p);
    let cm = await coverMoves(p);
    ok(!(await vis(p, '#widget')) && l.theme === 'snow' && l.flakes === 0 && l.props === 'opacity,transform' && cm.all === 12 && cm.mine === 12 && cm.names === 'cv-flake', 'class time while it snows: the falling layer is gone, only the twelve slow flakes of the cover move', JSON.stringify([l, cm]));
    await p.click('#btn-show');
    l = await look(p);
    ok(await vis(p, '#widget') && l.flakes === 26, 'shown again: the snow falls', JSON.stringify(l));
    await p.context().close();

    // ---- 비: 지금 비가 온다 → 비 오는 날 테마(김 서린 유리창)와 흘러내리는 빗방울
    const RAIN = '#2a383f';
    const wet = p => p.evaluate(() => {
      const box = document.querySelector('#rainfall'), drops = [...box.children], board = document.querySelector('.board').getBoundingClientRect(), foot = document.querySelector('#deco-foot');
      const zone = getComputedStyle(document.querySelector('.zone-notice')), bf = getComputedStyle(document.querySelector('.board'), '::before'), root = getComputedStyle(document.documentElement);
      const anims = document.getAnimations(), mine = anims.filter(a => a.effect.target && a.effect.target.parentElement === box), props = new Set();
      for (const a of mine) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      const u = board.width / 100, size = zone.backgroundImage.startsWith('url(') ? zone.backgroundSize.split(',')[0].trim().split(' ').map(x => +(parseFloat(x) / u).toFixed(2)).join('x') : '';
      return {
        theme: document.documentElement.dataset.theme || 'chalk', panel: root.getPropertyValue('--panel').trim(), drops: drops.length, shown: !box.hidden, running: mine.filter(a => a.playState === 'running').length,
        all: anims.length, props: [...props].sort().join(), size: drops.length ? Math.max(...drops.map(f => f.getBoundingClientRect().width)) / u : 0, fall: parseFloat(box.style.getPropertyValue('--fall')) / board.height || 0,
        // 길이 단위를 바꾼 뒤에도 판 아래 물방울 줄, 번진 가장자리, 김 서린 바탕이 살아 있는지
        row: size, edge: zone.boxShadow, back: bf.backgroundImage, fogTile: parseFloat(bf.backgroundSize) / u, flakes: document.querySelector('#snowfall').children.length,
        umbrella: !foot.hidden && !!foot.querySelector('.drip') && !!foot.querySelector('.ripple'), doodles: document.querySelectorAll('#deco .doodle').length,
      };
    });
    p = await open(Object.assign({}, real, { weather: { kind: 'rain', now: true, at: at(10) } }), D(10));
    let r = await wet(p);
    ok(r.theme === 'rain' && r.panel === RAIN && !r.umbrella && r.flakes === 0, 'rain now → the rain theme (no corner drawing without the app row)', JSON.stringify(r));
    ok(r.shown && r.drops === 12 && r.running === 12 && r.props === 'opacity,transform', 'rain now → 12 drops run down the glass, moving only transform and opacity', JSON.stringify(r));
    ok(r.size > .3 && r.size < 1 && r.fall > 1 && r.fall < 1.2 && r.row === '16x0.8' && !/cqw/.test(r.edge) && /rgba\(26, 38, 43, 0\.6\)/.test(r.edge) && r.back.includes('svg') && !/cqw/.test(r.back) && r.fogTile > 23 && r.fogTile < 25,
      'the packaged page keeps the drop size, the fall distance, the beads under the panels, the feathered edge and the fogged glass', JSON.stringify(r).slice(0, 600));
    ok(r.doodles >= 1, 'rain: finger doodles on the fogged header', String(r.doodles));
    await fits(p, 'rain, real data');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, [{ pkg: 'com.example.web', label: '인터넷', icon }]);
    r = await wet(p);
    ok(r.umbrella && r.drops === 12 && r.all === 14, 'with the app row: the umbrella stands in the corner, its drip and ripple the only other motion', JSON.stringify(r));
    await fits(p, 'rain with the app row, real data');
    await shot(p, 'theme-rain');
    // 그쳤다 → 김 서린 화면은 남고 흘러내리는 빗방울은 없다
    await p.evaluate(a => { window.__data.weather = { kind: 'rain', now: false, at: a }; window.boardUpdate(); }, at(10));
    r = await wet(p);
    ok(r.theme === 'rain' && r.drops === 0 && !r.shown && r.running === 0, 'rain stopped within two hours → still the rain theme, no running drops', JSON.stringify(r));
    // 비가 눈으로 바뀌었다 → 눈 오는 날
    await p.evaluate(a => { window.__data.weather = { kind: 'snow', now: true, at: a }; window.boardUpdate(); }, at(10));
    r = await wet(p);
    ok(r.theme === 'snow' && r.drops === 0 && r.flakes === 26, 'rain turned to snow → the snow theme, flakes instead of drops', JSON.stringify(r));
    await p.evaluate(() => { delete window.__data.weather; window.boardUpdate(); });
    r = await wet(p);
    ok(r.theme === 'chalk' && r.panel === CHALK && r.drops === 0 && r.flakes === 0 && r.row === '' && !r.umbrella && r.doodles === 0, 'no weather → back to chalk, nothing left behind', JSON.stringify(r));
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'rain: no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();
    // 입력 페이지에서 "비 오는 날"을 고른 반(눈 오는 날과 크리스마스의 이름을 함께 적는다): 날씨가 없어도, 저절로 바꾸기를 꺼도 비 오는 날이고 빗방울이 흐른다
    p = await open(withOn({ themeSnow: true, themeXmas: true, themeAuto: false }), D(10));
    r = await wet(p);
    ok(r.theme === 'rain' && r.drops === 12 && r.running === 12 && r.flakes === 0 && p.errs.length === 0, 'on.themeSnow + on.themeXmas without weather: the rain theme with running drops (not snow, not xmas)', JSON.stringify([r, p.errs]));
    await fits(p, 'picked rain');
    await p.context().close();
    // 저절로 바꾸기를 끈 반: 비가 와도 고른 바탕 테마 그대로
    p = await open(withOn({ themeNight: true, themeAuto: false }, { weather: { kind: 'rain', now: true, at: at(10) } }), D(10));
    r = await wet(p);
    ok(r.theme === 'night' && r.drops === 0 && r.running === 0, 'on.themeAuto = false: rain does not change the theme', JSON.stringify(r));
    await p.context().close();
    // 바탕 테마를 고른 반: 비가 오는 동안에는 비 오는 날, 날씨가 사라지면 고른 테마
    p = await open(withOn({ themeNight: true }, { weather: { kind: 'rain', now: true, at: at(10) } }), D(10));
    r = await wet(p);
    ok(r.theme === 'rain' && r.drops === 12, 'on.themeNight while it rains: the rain theme', JSON.stringify(r));
    await p.evaluate(() => { delete window.__data.weather; window.boardUpdate(); });
    r = await wet(p);
    ok(r.theme === 'night' && r.drops === 0, 'on.themeNight after the rain: 밤하늘 again', JSON.stringify(r));
    await p.context().close();
    // 시기별 테마가 먼저다: 크리스마스 주간에 비가 와도 크리스마스 테마 그대로이고, 눈과 달리 빗방울은 없다
    p = await open(Object.assign({}, real, { weather: { kind: 'rain', now: true, at: at(21) } }), D(21));
    r = await wet(p);
    ok(r.theme === 'xmas' && r.drops === 0 && !r.shown && r.flakes === 0, '12/21 while it rains: xmas, no drops over a season theme', JSON.stringify(r));
    await p.context().close();
    // 수업 중 가려 둔 동안에는 흘러내리던 빗방울을 지운다. 움직이는 것은 가림판 그림의 물결 셋과 물방울 넷뿐이다
    p = await open(Object.assign({}, real, { weather: { kind: 'rain', now: true, at: at(10, 20) } }), D(10, '10:55'));
    r = await wet(p);
    cm = await coverMoves(p);
    ok(!(await vis(p, '#widget')) && r.theme === 'rain' && r.drops === 0 && r.running === 0 && cm.all === 7 && cm.mine === 7 && cm.names === 'cv-bead,cv-ripple', 'class time while it rains: the running drops are gone, only the cover\'s three ripples and four beads move', JSON.stringify([r, cm]));
    await p.click('#btn-show');
    r = await wet(p);
    ok(await vis(p, '#widget') && r.drops === 12, 'shown again: the drops run', JSON.stringify(r));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 기념일 D-day: 앱이 준 학교 D-day 사이에 끼어든다
  {
    console.log('[anniversary d-days with app data]');
    const day = (d, t = '10:35') => `${d}T${t}:00+09:00`;
    let p = await open(real, day('2026-12-11'));
    ok(await txt(p, '#ddays') === '2학기 2차 지필평가 D-3 크리스마스 D-14 겨울방학 D-19', 'Christmas joins two weeks ahead, in date order', await txt(p, '#ddays'));
    await fits(p, 'three d-days in the header');
    await p.context().close();
    p = await open(real, day('2026-12-25'));
    ok(await txt(p, '#ddays') === '크리스마스 D-DAY 겨울방학 D-5', 'on the day it reads D-DAY and comes first', await txt(p, '#ddays'));
    await p.context().close();
    // 선생님이 같은 날을 다른 이름으로 이미 넣었으면 겹치지 않는다
    p = await open({ ...real, events: [{ name: '성탄절', date: '2026-12-25' }, { name: '겨울방학', date: '2026-12-30' }] }, day('2026-12-16'));
    ok(await txt(p, '#ddays') === '성탄절 D-9 겨울방학 D-14' && await p.locator('#ddays .anniv').count() === 0, 'a school D-day for the same day (성탄절) is not repeated', await txt(p, '#ddays'));
    await p.context().close();
    // D-day 를 끈 반에는 기념일도 없다
    p = await open({ ...real, on: { ...real.on, dday: false } }, day('2026-12-16'));
    ok(!(await vis(p, '#ddays')), 'D-day off: no anniversary either');
    await p.context().close();
    // 머리줄이 넘치면 기념일부터 빠진다 (학교 D-day 는 그대로)
    const long = [{ name: '2학기 2차 지필평가 및 수행평가 마감 주간', date: '2026-12-21' }, { name: '겨울방학식 및 학년말 생활기록부 점검', date: '2026-12-30' }];
    p = await open({ ...real, events: long }, day('2026-12-16'));
    const head = await p.evaluate(() => {
      const h = document.querySelector('.head'), a = document.querySelector('#ddays .anniv'), hidden = a.hidden, now = h.scrollWidth;
      a.hidden = false; const withIt = h.scrollWidth; a.hidden = hidden;
      return { room: h.clientWidth, now, withIt, hidden, shown: [...document.querySelectorAll('#ddays > span')].filter(e => !e.hidden).map(e => e.textContent).join(' / ') };
    });
    ok(head.withIt > head.room + 1 && head.hidden && head.now <= head.room + 1 && head.shown === `${long[0].name} D-5 / ${long[1].name} D-14`, 'when the header is full the anniversary gives way first, the school D-days stay', JSON.stringify(head));
    await fits(p, 'long d-days, anniversary dropped');
    await p.context().close();
    // 음력 달력을 모르는 기기: 양력 기념일만 센다 (오류 없이)
    p = await open(real, day('2027-02-01'));
    ok((await txt(p, '#ddays')).includes('설날 D-6'), 'lunar new year counts down (Korean lunar calendar)', await txt(p, '#ddays'));
    await p.context().close();
    const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(String(e)));
    await p.clock.install({ time: new Date(day('2027-02-01')) });
    await p.addInitScript(d => { const F = Intl.DateTimeFormat; Intl.DateTimeFormat = function (l, o) { if (String(l).includes('dangi')) throw new RangeError('no dangi'); return new F(l, o); }; Intl.DateTimeFormat.prototype = F.prototype;
      window.ClassBoard = { apps: () => '[]', launch() {}, data: () => JSON.stringify(d), addPerf() {}, openSettings() {}, pageError() {} }; }, real);
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    ok(!(await txt(p, '#ddays')).includes('설날') && p.errs.length === 0 && await vis(p, '#rows'), 'a device without the lunar calendar shows the page without lunar days', JSON.stringify([await txt(p, '#ddays'), p.errs]));
    await ctx.close();
  }

  // ---------------------------------------------------------------- 넣은 파일 자체
  {
    const html = fs.readFileSync(FILE.replace('file://', ''), 'utf8');
    ok(!/cqw/.test(html), 'no container units left in the packaged file');
    for (const name of ['NanumSquareRoundR', 'NanumSquareRoundB', 'NanumGothicR']) {
      const font = path.join(path.dirname(FILE.replace('file://', '')), `fonts/${name}.woff2`), src = path.join(ROOT, `board/fonts/${name}.woff2`);
      ok(fs.existsSync(font) && fs.readFileSync(font).subarray(0, 4).toString() === 'wOF2' && fs.readFileSync(font).equals(fs.readFileSync(src)), `the packaged page has its font (${name}), copied without being altered`);
    }
    // (https://classboard.local/ 은 앱이 기기 안의 사진 파일로 돌려주는 주소다.
    //  공지 글꼴의 둘째 주소는 이 글꼴이 들어 있지 않은 예전 앱이 받아 쓰는 길이다: 글꼴이 든 이 앱에서는 첫 주소에서 끝나 쓰이지 않는다.
    //  https://example.com/ 은 예시 공지의 QR코드에 담는 글자다: 칠판은 그 주소를 열지 않는다.
    //  급식·학사일정 파일(neis.json)을 받는 세 주소는 화면 파일을 받는 곳과 같다: 주소 뒤에 neis.json 만 붙여 읽는다)
    const FONT_BACKUP = 'https://classboard-82f65.firebaseapp.com/fonts/NanumGothicR.woff2';
    const FEED_LINE = 'const FEED_HOSTS = ["https://classboard-82f65.firebaseapp.com/", "https://classboard-82f65.web.app/", "https://kiseounghong-sketch.github.io/classboard/"];';
    ok(html.split(FONT_BACKUP).length === 2 && html.split(FEED_LINE).length === 2 && !/https?:\/\//.test(html.replace(FONT_BACKUP, '').replace(FEED_LINE, '').replace(/http:\/\/www\.w3\.org\/[^"']*/g, '').replace(/https:\/\/classboard\.local\//g, '').replace(/https:\/\/example\.com\/class-tshirt/g, '')),
      'the packaged file names no network address but the notice font’s backup and the three places the meals file is read from');
    const p = await open(real, T('10:35'));
    const asked = []; p.on('request', r => asked.push(r.url()));
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    ok((await p.evaluate(() => [...document.fonts].map(f => `${f.family.replace(/"/g, '')} ${f.status}`))).join() === 'Round loaded,Round loaded,Gothic loaded' && asked.every(u => !/^https?:/.test(u) || u.startsWith('https://classboard.local/')), 'the packaged page loads all three fonts from its own files, nothing from the network', JSON.stringify(asked.filter(u => /^https?:/.test(u))));
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('#view-normal .rows li')).fontFamily.startsWith('Gothic')), 'notices use the gothic in the app page');
    await p.context().close();
  }

  // ---------------------------------------------------------------- 평소 화면의 공지 세 칸: 오늘 공지 / 내일 공지 / 공지 (앱 3.13 자료)
  {
    console.log('[today, tomorrow and other notices, break 10:35]');
    // 실제 자료: 긴급 공지(날짜 없음) 하나와 날짜 없는 공지 둘. 여기에 내일 일정, 오늘 일정, 두 주 뒤 일정을 더한다
    const tmr = { id: 't1', text: '과학실에서 실험', urgent: false, seen: false, due: '', date: '2026-12-11', period: 1, by: '과학쌤' };
    const tdy = { id: 't0', text: '진로 특강', urgent: false, seen: false, due: '', date: '2026-12-10', period: 3, by: '진로쌤' };
    const far = { id: 't2', text: '한글타자 대회', urgent: false, seen: false, due: '', date: '2026-12-28', period: 1, by: '담임쌤' };
    const p = await open(Object.assign({}, real, { notices: real.notices.concat([tmr, tdy, far]) }), T('10:35'));
    const rowsOf = id => p.evaluate(i => [...document.querySelectorAll(`#${i} li`)].map(li => li.innerText.replace(/\s+/g, ' ').trim()), id);
    const [a, b, c] = [await rowsOf('rows'), await rowsOf('next-rows'), await rowsOf('more-rows')];
    ok(await txt(p, '.zone-notice .zone-title') === '오늘 공지' && a.length === 2 && /^긴급\s*김철수 교무실로$/.test(a[0]) && /^3교시\s*진로 특강 진로쌤$/.test(a[1]),
      'today panel: the urgent notice and today\'s dated one (without the word 오늘)', JSON.stringify(a));
    ok(await vis(p, '#next-box') && await txt(p, '#next-label') === '내일 공지' && b.length === 1 && /^1교시\s*과학실에서 실험 과학쌤$/.test(b[0]), 'tomorrow panel: the dated notice, without the word 내일', JSON.stringify(b));
    ok(await vis(p, '#more-box') && await txt(p, '#more-box .zone-title') === '공지' && c.length === 3 && /^체육복 챙겨 오기$/.test(c[0]) && /^반티 사이즈 조사\s*D-3$/.test(c[1]) && /^12월 28일 1교시\s*한글타자 대회 담임쌤$/.test(c[2]),
      'the other panel: notices without a date, then the later event with its date', JSON.stringify(c));
    await fits(p, 'three notice panels');
    await shot(p, 'today-tomorrow');
    await p.context().close();
    // 오늘 공지가 없는 날: 오늘 칸은 숨고, 내일 공지 아래 맨 아래 칸이 남는 높이를 쓴다
    const q = await open(Object.assign({}, real, { notices: [tmr, real.notices[1]] }), T('10:35'));
    const g = await q.evaluate(() => { const n = document.querySelector('#next-box'), m = document.querySelector('#more-box'); return { today: document.querySelector('#today-box').hidden, next: !n.hidden, fill: m.classList.contains('fill') && !n.classList.contains('fill'), taller: m.getBoundingClientRect().height > n.getBoundingClientRect().height * 2 }; });
    ok(g.today && g.next && g.fill && g.taller, 'no notice for today: the today panel goes away, the last panel takes the room', JSON.stringify(g));
    await q.context().close();
    // 공지가 하나도 없으면 "공지" 칸에 "공지가 없습니다" 한 줄
    const e = await open(Object.assign({}, real, { notices: [], later: [] }), T('10:35'));
    ok(await e.evaluate(() => document.querySelector('#today-box').hidden && document.querySelector('#next-box').hidden && !document.querySelector('#more-box').hidden) && await txt(e, '#more-rows') === '공지가 없습니다',
      'no notices at all: one panel saying so', await notes(e));
    await e.context().close();
    // 금요일: 다음 주 공지 (요일을 붙인다)
    const f = await open(Object.assign({}, real, { notices: [Object.assign({}, tmr, { date: '2026-12-14' })] }), '2026-12-11T10:35:00+09:00');
    ok(await txt(f, '#next-label') === '다음 주 공지' && /^월요일 1교시\s*과학실에서 실험/.test(await txt(f, '#next-rows')), 'friday: next week, with the weekday', await txt(f, '#next-box'));
    await f.context().close();
  }

  // ---------------------------------------------------------------- 긴급 확인 단추 (앱 3.11), 시간대별 강조
  {
    const notices = [{ id: 'u1', text: '김철수 교무실로', urgent: true, seen: false, due: '' }, { id: 'u2', text: '영희도 교무실로', urgent: true, seen: true, due: '' }, { id: 'n1', text: '체육복 챙겨 오기', urgent: false, seen: false, due: '' }];
    const p = await open(Object.assign({}, real, { notices }), T('10:35'));
    console.log('[urgent confirm, break 10:35]');
    const pills = () => p.evaluate(() => [...document.querySelectorAll('#view-normal .rows .urgent')].map(e => e.textContent + (e.classList.contains('seen') ? '*' : '')).join());
    const spot = await p.evaluate(() => { const b = document.getElementById('btn-seen').getBoundingClientRect(), B = document.querySelector('.board').getBoundingClientRect(), w = document.querySelector('#widget').getBoundingClientRect(), d = document.querySelector('#dock').getBoundingClientRect();
      return { low: b.top >= w.bottom - 1 && b.bottom <= B.bottom, right: b.left > B.width * .7 && b.right <= B.right, clear: d.width === 0 || b.left >= d.right, h: b.height / B.height }; });
    ok(await vis(p, '#btn-seen') && await txt(p, '#btn-seen') === '긴급 확인' && spot.low && spot.right && spot.clear, 'an unconfirmed urgent notice shows the confirm button at the bottom right, below the board', JSON.stringify(spot));
    ok(await pills() === '긴급,긴급 ✓*', 'confirmed urgent notices carry a tick, unconfirmed ones do not', await pills());
    await fits(p, 'urgent confirm button');
    await p.click('#btn-seen');
    ok((await calls(p)).join() === 'seen:u1' && !(await vis(p, '#btn-seen')) && await pills() === '긴급 ✓*,긴급 ✓*', 'pressing it tells the app once for each unconfirmed notice and ticks them at once', JSON.stringify([await calls(p), await pills()]));
    await p.evaluate(() => { window.__data.notices[0].seen = true; window.boardUpdate(); });
    ok(!(await vis(p, '#btn-seen')) && await pills() === '긴급 ✓*,긴급 ✓*' && (await calls(p)).length === 1, 'stays confirmed when the app sends the data again');
    // 새 긴급 공지가 오면 다시 나온다. 수업 중 가린 동안과 청소 화면에서는 숨긴다
    await p.evaluate(() => { window.__data.notices.unshift({ id: 'u3', text: '새 긴급', urgent: true, seen: false, due: '' }); window.boardUpdate(); });
    ok(await vis(p, '#btn-seen') && await pills() === '긴급,긴급 ✓*,긴급 ✓*', 'a new urgent notice brings the button back', await pills());
    await p.context().close();

    const c = await open(Object.assign({}, real, { notices }), T('10:55'));
    ok(!(await vis(c, '#widget')) && !(await vis(c, '#btn-seen')), 'hidden while the board is covered in class');
    await c.click('#btn-show');
    ok(await vis(c, '#btn-seen'), 'shown again once the board is uncovered');
    await c.context().close();

    // 예전 앱(3.10 까지)은 공지 번호를 주지 않는다: 단추가 나오지 않고 화면은 그대로다
    const old = await open(Object.assign({}, real, { notices: notices.map(({ id, seen, ...n }) => n) }), T('10:35'));
    ok(!(await vis(old, '#btn-seen')) && await old.evaluate(() => [...document.querySelectorAll('#view-normal .rows .urgent')].map(e => e.textContent).join()) === '긴급,긴급' && old.errs.length === 0, 'data from an older app (no notice ids): no confirm button, plain urgent marks', JSON.stringify(old.errs));
    await old.context().close();
  }
  {
    // 공지 글자 크기: 가운데 단계(2.6)에서 시작해 다 들어갈 때까지 조금씩 줄인다. 한두 낱말만 다음 줄로 넘어가면 두 단계 안쪽에서 한 줄에 넣는다.
    // 칠판에서 고른 단계는 그 칠판에 남고, 알 수 없는 값은 가운데 단계로 읽는다
    console.log('[notice text size in the app page]');
    const N = (i, text, urgent = false, due = '') => ({ id: 'n' + i, text, urgent, seen: false, due });
    const short = ['체육복 챙겨 오기', '반티 사이즈 조사', '종례가 10분 늦어집니다', '도서관 책 반납', '7교시 후 대청소', '내일 사복 등교 가능', '급식실 공사로 점심은 3층에서', '우산 챙기기', '교과서 반납', '사물함 비우기', '실내화 가져가기', '담임 면담 신청'];
    const some = n => short.slice(0, n).map((t, i) => N(i, t));
    const p = await open(real, T('10:35'));
    const put = async notices => { await p.evaluate(n => { window.__data.notices = n; window.boardUpdate(); }, notices); };
    const M = () => p.evaluate(() => {
      const z = document.querySelector('#more-box'), u = document.querySelector('.board').clientWidth / 100, lis = [...document.querySelectorAll('#more-rows li')]; // 날짜 없는 공지는 "공지" 칸에 든다
      const lines = li => { const t = li.querySelector('.row-text') || li, cs = getComputedStyle(li), pad = t === li ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 0; return Math.round((t.clientHeight - pad) / parseFloat(cs.lineHeight)); };
      return { size: +(parseFloat(getComputedStyle(lis[0]).fontSize) / u).toFixed(2), fits: z.scrollHeight <= z.clientHeight + 1, snug: z.classList.contains('snug'), lines: lis.map(lines).join(''),
        ruled: lis.slice(1).every(li => parseFloat(getComputedStyle(li).borderTopWidth) >= 1) && parseFloat(getComputedStyle(lis[0]).borderTopWidth) === 0, saved: localStorage.getItem('classboard.view') };
    });
    await put(some(3));
    let m = await M();
    ok(m.size === 2.6 && m.fits && !m.snug && m.lines === '111' && m.ruled && m.saved === null, 'three short notices: the middle size, a thin line between notices', JSON.stringify(m));
    await put([N(0, '내일 1교시 전까지 진로 희망 조사서를 꼭 제출하기'), ...some(3).map((n, i) => N(i + 1, n.text))]);
    m = await M();
    ok(m.size < 2.6 && m.size >= 2.24 && m.lines === '1111' && m.fits, 'a notice that runs over by a word: the text shrinks a step or two so every notice fits on one line', JSON.stringify(m));
    await put([N(0, '배움터지킴이 만족도 조사 아직 안 한 학생은 오늘까지 꼭 참여해 주세요'), ...some(3).map((n, i) => N(i + 1, n.text))]);
    m = await M();
    ok(m.size === 2.6 && m.lines === '2111' && m.fits, 'a long notice wraps at the chosen size instead of shrinking everything', JSON.stringify(m));
    await fits(p, 'long notice');
    await shot(p, 'notice-long');
    await put(some(12));
    m = await M();
    ok(m.size < 2.3 && m.size >= 1.8 && m.snug && m.fits && m.lines === '1'.repeat(12) && m.ruled, 'twelve notices: tighter rows and smaller text until all of them fit (never below 1.8)', JSON.stringify(m));
    await fits(p, 'twelve notices');
    await shot(p, 'notice-twelve');
    // 칠판에서 크게 고르면 그 단계에서 시작한다. 고른 단계는 다시 열어도 남는다
    await put(some(4));
    await p.click('#btn-settings'); await p.click('#size-up'); await p.click('#size-up');
    m = await M();
    ok(m.size === 3.2 && m.fits && m.saved === '{"notice":4}', 'the largest step on the board: 3.2, stored on this board', JSON.stringify(m));
    await fits(p, 'largest step');
    await shot(p, 'notice-largest');
    await put(some(12));
    m = await M();
    ok(m.size < 2.3 && m.size >= 1.8 && m.fits, 'the largest step with twelve notices still fits everything', JSON.stringify(m));
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await put(some(4));
    m = await M();
    ok(m.size === 3.2 && m.saved === '{"notice":4}', 'the step survives the page being loaded again', JSON.stringify(m));
    for (const bad of ['{"notice":9}', '{"notice":"big"}', 'nonsense', '{}']) {
      await p.evaluate(v => localStorage.setItem('classboard.view', v), bad);
      await p.reload(); await p.evaluate(() => document.fonts.ready);
      await put(some(4));
      m = await M();
      ok(m.size === 2.6 && m.fits, `an unreadable stored value (${bad}) falls back to the middle step`, JSON.stringify(m));
    }
    ok(p.errs.length === 0 && (await calls(p)).every(c => !c.startsWith('error')), 'no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();
  }
  {
    console.log('[time-of-day emphasis]');
    const focused = p => p.evaluate(() => [...document.querySelectorAll('.zone.focus')].filter(e => e.getClientRects().length).map(e => ['today-box', 'next-box', 'more-box'].includes(e.id) ? 'notice' : e.id || e.className).sort().join());
    // 조회 화면(처음에는 켜져 있다): 1교시 전에는 오늘 공지·내일 공지·오늘 시간표. 강조 테두리는 평소 화면에서만
    const mv = await open(real, T('08:20'));
    ok(await vis(mv, '#view-closing') && await txt(mv, '#view-tag') === '조회' && await txt(mv, '#closing-main-box .zone-title') === '공지' && await txt(mv, '#closing-tt-label') === '오늘 시간표'
      && await focused(mv) === '', 'before the first period: the morning view (today, tomorrow, today\'s timetable), no ring', JSON.stringify([await txt(mv, '#view-tag'), await txt(mv, '#closing-tt-label'), await focused(mv)]));
    await fits(mv, 'morning view');
    await shot(mv, 'morning');
    ok(mv.errs.length === 0, 'morning view: no page errors', JSON.stringify(mv.errs));
    await mv.context().close();
    const m = await open(Object.assign({}, real, { on: Object.assign({}, real.on, { morning: false }) }), T('08:20'));
    const ring = await m.evaluate(() => { const cs = getComputedStyle(document.querySelector('#tt-box')), probe = document.createElement('i'); probe.style.color = 'var(--butter)'; document.body.append(probe); const butter = getComputedStyle(probe).color; probe.remove(); return { same: cs.outlineColor === butter, style: cs.outlineStyle, w: parseFloat(cs.outlineWidth), off: parseFloat(cs.outlineOffset) }; });
    ok(await focused(m) === 'notice,tt-box' && ring.same && ring.style === 'solid' && ring.w >= 2 && ring.off === -ring.w, 'before the first period: the notice and timetable panels get a butter ring drawn inside the panel', JSON.stringify([await focused(m), ring]));
    await fits(m, 'morning emphasis');
    await shot(m, 'focus-morning');
    await m.evaluate(() => { window.__data.notices = []; window.boardUpdate(); });
    ok(await focused(m) === 'tt-box', 'no notices: only the timetable is ringed', await focused(m));
    await m.evaluate(() => { window.__data.on = Object.assign({}, window.__data.on, { focus: false }); window.boardUpdate(); });
    ok(await focused(m) === '', 'switched off from the input page (on.focus false): no ring', await focused(m));
    await m.context().close();
    for (const [t, want, why] of [['08:45', '', 'once the first period starts'], ['10:35', '', 'ordinary break'], ['11:25', '', 'still in the third period'], ['11:32', 'meal-box', 'break before the last morning period'], ['12:35', 'meal-box', 'lunch has just started'],
      ['12:50', '', '20 minutes into lunch'], ['04:30', '', 'before 5 am']]) {
      const p = await open(Object.assign({}, real, { on: Object.assign({}, real.on, { hide: false }) }), T(t));
      ok(await focused(p) === want, `${t} (${why}): ${want || 'no ring'}`, await focused(p));
      if (t === '12:35') { await fits(p, 'lunch emphasis'); await shot(p, 'focus-lunch'); }
      await p.context().close();
    }
    const sat = await open(Object.assign({}, real, { lessons: [] }), T('08:20'));
    ok(await focused(sat) === '', 'a day without lessons: no ring', await focused(sat));
    await sat.context().close();
  }

  // ---------------------------------------------------------------- 학급 달력: 옆으로 넘기면 나오고, 칠판 펜으로 쓴 것은 이 칠판에 남는다
  {
    const apps = [{ pkg: 'com.example.web', label: '인터넷', icon: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#8ad"/></svg>') }];
    const p = await open(real, T('10:35'));
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = 'com.example.web'; window.boardUpdate(); }, apps);
    console.log('[class calendar in the app page]');
    const onCal = () => p.evaluate(() => document.querySelector('.board').classList.contains('on-cal'));
    const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem('classboard.cal.2026-12')));
    const rect = s => p.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(); }, s);
    const spot = await p.evaluate(() => { const r = e => e.getBoundingClientRect(), c = r(document.getElementById('btn-cal')), B = r(document.querySelector('.board')), d = r(document.getElementById('dock')); return { low: c.top > B.height * .9, right: c.right <= B.right && c.left > B.width * .85, clear: c.left >= d.right, size: c.height / B.width * 100 }; });
    ok(await vis(p, '#btn-cal') && !(await onCal()) && spot.low && spot.right && spot.clear && spot.size > 2.4, 'the calendar button sits at the bottom right of the board, big enough for a finger', JSON.stringify(spot));
    const dock0 = await rect('#dock'), foot0 = await rect('.foot-start');
    // 손가락으로 왼쪽으로 민다
    const swipe = async (sel, dx) => { const r = await p.locator(sel).boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx, y, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(450); };
    await swipe('#head', -500);
    ok(await onCal() && await vis(p, '#cal') && await txt(p, '#cal-title') === '2026년 12월', 'swiping left opens this month');
    ok(await rect('#dock') === dock0 && await rect('.foot-start') === foot0 && await vis(p, '#dock'), 'the bottom row (settings, apps) does not move', JSON.stringify([dock0, await rect('#dock')]));
    const lay = await p.evaluate(() => { const r = e => e.getBoundingClientRect(), B = r(document.querySelector('.board')), c = r(document.getElementById('cal')), bar = r(document.querySelector('.cal-bar')), d = r(document.getElementById('dock')), wrap = r(document.getElementById('cal-wrap'));
      const kids = [...document.querySelectorAll('.cal-bar *')].map(r).filter(x => x.width), btn = [...document.querySelectorAll('.cal-bar button')].map(r).filter(x => x.width);
      return { inBoard: c.left >= 0 && c.right <= B.right && c.top >= 0, inside: kids.every(x => x.left >= bar.left - 1 && x.right <= bar.right + 1 && x.top >= bar.top - 1 && x.bottom <= bar.bottom + 1), above: bar.bottom <= d.top + 1, low: bar.top > B.height * .7, tall: wrap.height / B.height, finger: Math.min(...btn.map(x => Math.min(x.width, x.height))) / B.width * 100,
        days: document.querySelectorAll('.cal-day').length, today: (document.querySelector('.cal-day.today .num') || {}).textContent, clip: [...document.querySelectorAll('.cal-day')].every(x => x.scrollHeight <= x.clientHeight + 1) };
    });
    ok(lay.inBoard && lay.inside && lay.above && lay.low && lay.tall > .6 && lay.finger > 1.5 && lay.days === 35 && lay.today === '10' && lay.clip, 'the month fills the board; the tool bar sits low above the apps and nothing spills', JSON.stringify(lay));
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), 'the calendar adds nothing to scroll');
    const tags = await p.evaluate(() => [...document.querySelectorAll('.cal-day:not(.out) .tag')].map(t => t.className.replace('tag ', '')));
    ok(tags.length > 0, 'days are labelled from the app data', JSON.stringify(tags));
    const ink = await p.locator('#cal-ink').boundingBox();
    await p.mouse.move(ink.x + ink.width * .3, ink.y + ink.height * .3); await p.mouse.down(); await p.mouse.move(ink.x + ink.width * .36, ink.y + ink.height * .34, { steps: 6 }); await p.mouse.up();
    const s1 = await saved();
    ok(s1 && s1.ink.length === 1 && s1.ink[0].p.every(Number.isInteger), 'writing with the board pen is kept on this board, by month', JSON.stringify(s1).slice(0, 160));
    await shot(p, 'cal');
    // 새 자료가 와서 다시 그려져도 달력과 글씨는 그대로
    await p.evaluate(() => window.boardUpdate());
    ok(await onCal() && (await saved()).ink.length === 1 && await p.evaluate(() => { const c = document.getElementById('cal-ink'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }), 'a redraw keeps the calendar open with its writing');
    await p.click('#cal-next');
    ok(await txt(p, '#cal-title') === '2027년 1월' && await p.isDisabled('#cal-clear'), 'the next month is its own page');
    await p.click('#cal-today');
    await swipe('.cal-week', 500); await p.waitForTimeout(300); // 닫히고 조금 뒤에 그리는 판을 놓는다
    ok(!(await onCal()) && await vis(p, '#widget') && await p.evaluate(() => document.getElementById('cal-ink').width === 0), 'swiping right on the weekday row goes back (and frees the drawing layers)');
    await fits(p, 'notice board after the calendar');
    // 수업 중 가림: 달력도 닫히고 단추도 숨는다
    await p.click('#btn-cal'); await p.waitForTimeout(450);
    ok(await onCal(), 'the button opens it too');
    await p.clock.runFor(12 * 60000); await p.waitForTimeout(450); // 10:47: 3교시 시작 5분 뒤
    ok(!(await onCal()) && !(await vis(p, '#btn-cal')), 'covered in class: the calendar closes and its button hides', JSON.stringify([await onCal(), await vis(p, '#btn-cal')]));
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'calendar: no page errors', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 가림판 그림 (#cover-art)
  // 수업 중 알림판을 가려 둔 동안 칠판 한 장을 그 테마의 그림으로 채운다. 칠판 테마는 지금 교시와 과목을 분필로 쓴다.
  // 수능 응원·시험기간·단풍은 제 그림이 따로 있다
  {
    console.log('[cover art in the app page]');
    const look = p => p.evaluate(() => {
      const B = document.querySelector('.board'), C = document.querySelector('#cover-art'), svg = C.firstElementChild, R = e => e.getBoundingClientRect();
      const seen = e => e && !e.closest('[hidden]') && R(e).width > 0, u = B.clientWidth / 100, y0 = R(B).top + B.clientTop, x0 = R(B).left + B.clientLeft;
      const keep = [document.querySelector('#btn-show'), document.querySelector('#dock'), document.querySelector('#btn-settings')].filter(seen).map(R);
      const hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
      const mains = svg ? [...svg.querySelectorAll('[data-main]')].map(R).filter(r => r.width > 0) : [];
      const now = svg && svg.querySelector('[data-now]');
      return { theme: document.documentElement.dataset.theme || 'chalk', covered: document.querySelector('#widget').hidden, shown: !C.hidden && !!svg, name: svg ? svg.dataset.cover : null,
        box: svg ? svg.getAttribute('viewBox') : null, ratio: +(B.clientHeight / B.clientWidth * 100).toFixed(2), fills: Math.abs(R(C).width - B.clientWidth) < 2 && Math.abs(R(C).height - B.clientHeight) < 2 && Math.abs(R(C).left - x0) < 1,
        clear: mains.length > 0 && mains.every(r => keep.every(k => !hit(r, k))), moving: C.getAnimations({ subtree: true }).length, pass: getComputedStyle(C).pointerEvents,
        now: now ? now.dataset.now : null, words: now ? [...now.querySelectorAll('text')].map(t => t.textContent) : [], date: svg && svg.querySelector('[data-date]') ? svg.querySelector('[data-date]').textContent : null,
        advent: svg && svg.querySelector('[data-advent]') ? [svg.querySelector('[data-advent]').dataset.advent, svg.querySelectorAll('[data-door="open"]').length, svg.querySelectorAll('[data-door="today"]').length].join() : null };
    });
    // 3교시 수업 중(10:55), 칠판 테마
    let p = await open(calm, T('10:55'));
    let c = await look(p);
    ok(c.covered && c.shown && c.theme === 'chalk' && c.name === 'chalk' && c.box === `0 0 100 ${c.ratio}` && c.fills && c.pass === 'none' && c.moving === 0, 'class time: the covered board carries the chalk picture', JSON.stringify(c));
    ok(c.now === '3' && c.words.join() === '3교시,영어' && c.date === '12월 10일 목요일' && c.clear, 'the lesson now, its subject and the date are written in chalk, clear of the controls', JSON.stringify(c));
    // 알림판을 보면 그림이 걷히고, 다시 가리면 돌아온다
    await p.click('#btn-show'); await p.waitForTimeout(100);
    c = await look(p);
    ok(!c.covered && !c.shown && await p.evaluate(() => document.querySelector('#cover-art').childElementCount === 0), 'showing the board takes the picture away', JSON.stringify(c));
    ok(p.errs.length === 0, 'cover art (chalk): no page errors', p.errs.join(' | '));
    await p.context().close();
    // 과목이 비어 있는 교시는 교시만 쓴다 (6교시 14:35~)
    p = await open(calm, T('14:45'));
    c = await look(p);
    ok(c.shown && c.now === '6' && c.words.join() === '6교시', 'a lesson with no subject shows only its number', JSON.stringify(c));
    await p.context().close();
    // 시간표가 없는 반: 날짜 칸만
    p = await open(Object.assign({}, calm, { lessons: null }), T('10:55'));
    c = await look(p);
    ok((!c.covered && !c.shown) || (c.shown && c.now === null && c.date === '12월 10일 목요일'), 'no timetable: nothing but the date, or no cover at all', JSON.stringify(c));
    ok(p.errs.length === 0, 'cover art (no timetable): no page errors', p.errs.join(' | '));
    await p.context().close();
    // 고른 테마를 따른다. 크리스마스는 그날까지 문이 열린 대림절 달력
    p = await open(Object.assign({}, calm, { theme: { base: 'chalk', pick: 'xmas', auto: false } }), T('10:55'));
    c = await look(p);
    ok(c.shown && c.theme === 'xmas' && c.name === 'xmas' && c.advent === '10,9,1' && c.clear, 'a picked theme brings its own cover (advent doors open to yesterday)', JSON.stringify(c));
    // 움직이는 것은 오늘 문 둘레의 빛 하나. 길이 단위를 바꾼 앱 화면에서도 그 문에 꼭 맞는다
    const glow = await p.evaluate(() => { const C = document.querySelector('#cover-art'), g = C.querySelector('.cv-move .cv-glow'), d = C.querySelector('[data-door="today"] rect'), a = g && g.getBoundingClientRect(), r = d.getBoundingClientRect();
      return { moving: C.getAnimations({ subtree: true }).map(x => x.animationName).join(), fit: !!a && Math.abs(a.left - r.left) < 2 && Math.abs(a.top - r.top) < 2 && Math.abs(a.width - r.width) < 3 && Math.abs(a.height - r.height) < 3, day: g && g.dataset.glow }; });
    ok(glow.moving === 'cv-glow' && glow.fit && glow.day === '10', 'only the glow around today\'s door moves, and it sits on that door', JSON.stringify(glow));
    await p.context().close();
    // 하늘: 해길에 교시 숫자, 해와 해무리, 구름. 길이 단위를 바꾼 앱 화면에서도 해무리가 해에 꼭 맞는다
    p = await open(Object.assign({}, calm, { theme: { base: 'haneul', auto: false } }), T('10:55'));
    c = await look(p);
    const sunny = await p.evaluate(() => { const C = document.querySelector('#cover-art'), R = e => e.getBoundingClientRect(), sun = R(C.querySelector('[data-sun]')), halo = R(C.querySelector('.cv-move [data-halo]')), mid = r => [r.left + r.width / 2, r.top + r.height / 2];
      const nums = [...C.querySelectorAll('[data-sunpath] text')].map(R);
      return { mode: C.querySelector('[data-sunpath]').dataset.sunpath, nums: nums.length, now: (C.querySelector('[data-now]') || {}).textContent, on: Math.hypot(mid(sun)[0] - mid(halo)[0], mid(sun)[1] - mid(halo)[1]) < sun.width * .2 && halo.width > sun.width,
        free: nums.every(n => n.right <= sun.left || n.left >= sun.right || n.bottom <= sun.top || n.top >= sun.bottom), names: [...new Set(C.getAnimations({ subtree: true }).map(x => x.animationName))].sort().join() }; });
    ok(c.shown && c.theme === 'haneul' && c.name === 'haneul' && c.clear && c.fills && c.moving >= 2 && c.moving <= 4, 'haneul brings its own cover: the sun path over the town', JSON.stringify(c));
    ok(sunny.mode === 'day' && sunny.nums === calm.lessons.length && sunny.now === '3' && sunny.on && sunny.free && sunny.names === 'cv-drift,cv-sun', 'the periods are numbered along the path, the third is lit, the halo sits on the sun, only clouds and the halo move', JSON.stringify(sunny));
    ok(p.errs.length === 0, 'cover art (haneul): no page errors', p.errs.join(' | '));
    await p.context().close();
    // 상자 고양이: 큰 상자에서 자는 고양이. 숨 쉬는 몸과 꼬리 끝만 움직인다
    p = await open(Object.assign({}, calm, { theme: { base: 'catbox', auto: false } }), T('10:55'));
    c = await look(p);
    const nap = await p.evaluate(() => { const C = document.querySelector('#cover-art'), R = e => e.getBoundingClientRect(), box = R(C.querySelector('[data-box]')), cat = R(C.querySelector('.cv-move [data-cat="sleep"]'));
      return { inBox: cat.left >= box.left - 2 && cat.right <= box.right + 2 && cat.bottom <= box.bottom + 2 && cat.bottom >= box.top, names: [...new Set(C.getAnimations({ subtree: true }).map(x => x.animationName))].sort().join() }; });
    ok(c.shown && c.theme === 'catbox' && c.name === 'catbox' && c.clear && c.fills && c.moving === 2 && nap.inBox && nap.names === 'cv-breathe,cv-sway', 'catbox brings its own cover: the cat asleep inside the big box, breathing', JSON.stringify([c, nap]));
    ok(p.errs.length === 0, 'cover art (catbox): no page errors', p.errs.join(' | '));
    await p.context().close();
    // 제 그림이 따로 있는 테마는 이 층을 비운다
    p = await open(EXAM_DATA, T('10:55'));
    c = await look(p);
    ok(c.covered && c.theme === 'exam' && !c.shown && await vis(p, '#exam-sheet'), 'exam period keeps its own sheet and leaves this layer empty', JSON.stringify(c));
    ok(p.errs.length === 0, 'cover art (exam): no page errors', p.errs.join(' | '));
    await p.context().close();
    // 좁은 칠판 화면(입력 페이지 미리보기 크기)에서도 한 장으로 맞는다
    p = await open(Object.assign({}, calm, { theme: { base: 'jogakbo', auto: false } }), T('10:55'), { width: 960, height: 540 });
    c = await look(p);
    ok(c.shown && c.name === 'jogakbo' && c.fills && c.box === `0 0 100 ${c.ratio}`, 'a smaller board: the cover still fills it', JSON.stringify(c));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 급식과 학사일정 파일 (neis.json)
  // 칠판이 나이스에 닿지 못해 앱이 급식과 학사일정을 주지 못해도, 화면이 입력 페이지 주소에서 파일을 받아 채운다
  {
    console.log('[meals and calendar file]');
    const HOSTS = ['https://classboard-82f65.firebaseapp.com/neis.json', 'https://classboard-82f65.web.app/neis.json', 'https://kiseounghong-sketch.github.io/classboard/neis.json'];
    const bare = Object.assign({}, real); delete bare.meals; delete bare.events; delete bare.grad;
    const FEED = { v: 1, madeAt: '2026-12-10T04:40+09:00',
      meals: { '2026-12-09': { lunch: ['어제밥'], dinner: [] }, '2026-12-10': { lunch: ['보리밥', '된장찌개'], dinner: ['카레라이스'] }, '2026-12-11': { lunch: ['비빔밥'], dinner: [] }, '2026-12-14': { lunch: ['잡곡밥'], dinner: [] } },
      schedule: { from: '2026-12-10', to: '2027-02-20', events: [
        { d: '2026-12-12', n: '토요휴업일', o: true, g: [1, 2, 3] },
        { d: '2026-12-15', n: '전국연합학력평가', o: false, g: [2] },
        { d: '2026-12-16', n: '2학기 2차 지필평가(1,2학년)', o: false, g: [1, 2] },
        { d: '2026-12-17', n: '2학기 2차 지필평가(1,2학년)', o: false, g: [1, 2] },
        { d: '2026-12-30', n: '겨울방학식', o: false, g: [1, 2, 3] },
        { d: '2026-12-31', n: '겨울방학', o: true, g: [1, 2, 3] },
        { d: '2027-02-05', n: '제45회 졸업식', o: false, g: [3] },
      ] } };
    const give = (body, asked) => route => { if (asked) asked.push(route.request().url().split('?')[0]); return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); };
    const wait = async (p, fn, arg) => { for (let i = 0; i < 60; i++) { if (await p.evaluate(fn, arg)) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
    const meal = p => p.evaluate(() => { const b = document.querySelector('#meal-box'); return b.hidden ? '' : b.innerText.replace(/\s+/g, ' ').trim(); });
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    // 급식 판을 넘길 수 있는 데까지 넘기며 바라는 쪽(다음 급식일)을 찾는다
    const turn = async (p, want) => {
      let m = await meal(p);
      for (let i = 0; i < 4 && !want.test(m) && await p.evaluate(() => { const n = document.querySelector('#meal-next'); return !n.disabled && !n.hidden && n.getBoundingClientRect().width > 0; }); i++) {
        await p.click('#meal-next'); await p.waitForTimeout(450); m = await meal(p);
      }
      return m;
    };

    // 파일을 받지 못하면 예전과 같다: 급식 판도 시험·방학 D-day 도 없다
    // (끊긴 요청은 브라우저가 스스로 콘솔에 적는다. 화면이 낸 오류가 아니므로 그 줄은 빼고 본다)
    let p = await open(bare, T('10:35'), undefined, 1, route => route.abort());
    await new Promise(r => setTimeout(r, 400));
    ok(await meal(p) === '' && !/지필|방학/.test(await txt(p, '#head')), 'no file: no meal box, no exam or vacation in the header', await txt(p, '#head'));
    ok(p.errs.filter(e => !/Failed to load resource/.test(e)).length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'no file: a failed download is quiet (nothing reported to the app)', JSON.stringify([p.errs, await calls(p)]));
    await p.context().close();
    // 빈 파일도 마찬가지
    p = await open(bare, T('10:35'));
    await new Promise(r => setTimeout(r, 400));
    ok(await meal(p) === '' && !/지필|방학/.test(await txt(p, '#head')) && p.errs.length === 0, 'empty file: nothing changes, no errors', JSON.stringify(p.errs));
    await p.context().close();

    // 첫 주소에서 받는다: 오늘 급식, 다음 급식일, 가장 가까운 시험과 방학(우리 학년 것만)
    let asked = [];
    p = await open(bare, T('10:35'), undefined, 1, give(FEED, asked));
    ok(await wait(p, () => !document.querySelector('#meal-box').hidden), 'file: the meal box appears once the file arrives');
    let m = await meal(p);
    ok(/보리밥/.test(m) && /된장찌개/.test(m) && !/어제밥|비빔밥/.test(m), 'file: today\'s lunch from the file', m);
    ok(asked.length === 1 && asked[0] === HOSTS[0], 'file: asked the first address only', JSON.stringify(asked));
    const dd = await txt(p, '#ddays');
    ok(/2학기 2차 지필평가 D-6/.test(dd) && /겨울방학 D-20/.test(dd) && !/학력평가|토요휴업|졸업/.test(dd), 'file: the nearest exam and vacation of our grade count down in the header (names tidied, other grades left out)', dd);
    m = await turn(p, /내일의 급식메뉴/);
    ok(/내일의 급식메뉴/.test(m) && /비빔밥/.test(m), 'file: the next meal day (tomorrow) comes from the file too', m);
    await fits(p, 'meals from the file');
    ok(p.errs.length === 0 && !(await calls(p)).some(c => c.startsWith('error:')), 'file: no page errors', JSON.stringify([p.errs, await calls(p)]));
    // 인터넷이 끊겨도 받아 둔 것으로 그린다
    await p.context().unroute(/\/neis\.json(\?|$)/);
    await p.context().route(/\/neis\.json(\?|$)/, route => route.abort());
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    ok(/보리밥/.test(await meal(p)) && /지필평가/.test(await txt(p, '#ddays')), 'file: kept on the device, shown again without the network', await meal(p));
    await p.context().close();

    // 앱이 준 것이 있으면 그쪽이 먼저다 (급식, D-day)
    p = await open(real, T('10:35'), undefined, 1, give(FEED));
    await new Promise(r => setTimeout(r, 400));
    m = await meal(p);
    ok(m !== '' && !/보리밥/.test(m), 'app data wins: the app\'s own meals stay', m);
    ok(await txt(p, '#ddays') === '2학기 2차 지필평가 D-4 겨울방학 D-20', 'app data wins: the app\'s own d-days stay (same names are not doubled)', await txt(p, '#ddays'));
    await p.context().close();

    // 첫 주소가 막혀 있으면 다음 주소에서 받는다
    asked = [];
    p = await open(bare, T('10:35'), undefined, 1, route => { const u = route.request().url().split('?')[0]; asked.push(u); return u === HOSTS[0] ? route.abort() : give(FEED)(route); });
    ok(await wait(p, () => !document.querySelector('#meal-box').hidden) && asked.join() === HOSTS.slice(0, 2).join(), 'first address blocked: the second one answers', JSON.stringify(asked));
    await p.context().close();

    // 모양이 틀린 파일은 쓰지 않는다
    for (const [name, body] of [['not json', '<html>차단되었습니다</html>'], ['a list', '[1,2]'], ['wrong fields', JSON.stringify({ meals: { today: 'x', '2026-12-10': { lunch: 'rice' } }, schedule: { events: [{ d: 'soon', n: 3 }] } })]]) {
      p = await open(bare, T('10:35'), undefined, 1, give(body));
      await new Promise(r => setTimeout(r, 400));
      ok(await meal(p) === '' && !(await vis(p, '#ddays')) && p.errs.length === 0, `bad file (${name}): ignored quietly`, JSON.stringify([await meal(p), p.errs]));
      await p.context().close();
    }

    // 금요일: 다음 급식일은 월요일
    p = await open(bare, '2026-12-11T10:35:00+09:00', undefined, 1, give(FEED));
    ok(await wait(p, () => !document.querySelector('#meal-box').hidden), 'friday: the meal box appears');
    m = await meal(p);
    m = await turn(p, /월요일 급식메뉴/);
    ok(/월요일 급식메뉴/.test(m) && /잡곡밥/.test(m), 'friday: the next meal day is Monday', m);
    await p.context().close();

    // 급식이 없는 날(토요일)에는 판을 보이지 않는다
    p = await open(bare, '2026-12-12T10:35:00+09:00', undefined, 1, give(FEED));
    ok(await wait(p, () => /지필평가/.test(document.querySelector('#ddays').textContent)) && await meal(p) === '', 'no meal today: the box stays away, the d-days still come', await meal(p));
    await p.context().close();

    // 졸업식 날도 파일에서: 7일 전부터 졸업 테마
    p = await open(bare, '2027-02-01T10:35:00+09:00', undefined, 1, give(FEED));
    ok(await wait(p, () => document.documentElement.dataset.theme === 'grad'), 'graduation day from the file turns the graduation theme on', await theme(p));
    await p.context().close();

    // 수능 날도 파일에서: 학사일정에 대학수학능력시험이 있으면 그 7일 전부터 수능 응원 테마 (규칙으로 잡은 11/19 가 아니라 파일의 11/26)
    const EXAM = Object.assign({}, FEED, { schedule: { from: '2026-11-01', to: '2027-02-20', events: [{ d: '2026-11-25', n: '수능 예비소집', o: false, g: [3] }, { d: '2026-11-26', n: '대학수학능력시험', o: true, g: [1, 2, 3] }] } });
    p = await open(bare, '2026-11-20T10:35:00+09:00', undefined, 1, give(EXAM));
    ok(await wait(p, () => document.documentElement.dataset.theme === 'suneung' && (document.querySelector('#omr svg') || { dataset: {} }).dataset.left === '6'), 'the exam day from the file turns the suneung theme on (D-6 on 11/20)', await theme(p));
    await p.context().close();
    p = await open(bare, '2026-11-20T10:35:00+09:00', undefined, 1, route => route.abort());
    await new Promise(r => setTimeout(r, 400));
    ok(await theme(p) === 'chalk', 'no file on 11/20: the rule day (11/19) has passed, so chalk', await theme(p));
    await p.context().close();

    // 시험 기간도 파일에서: 우리 학년의 지필평가(12/16~12/17)가 있으면 그 7일 전부터 마지막 날까지 시험기간 테마. 2학년의 학력평가(12/15)는 시험으로 치지 않는다
    const stripOf = p => p.evaluate(() => { const r = document.querySelector('#deco svg.strip'), a = s => r ? [...r.querySelectorAll(s)] : []; return r ? [r.dataset.left, r.dataset.days, a('[data-today]').map(e => e.dataset.today).join(), a('[data-exam]').map(e => e.dataset.exam).join()].join(' | ') : null; });
    for (const [day, want, strip] of [['2026-12-08', 'chalk'], ['2026-12-09', 'exam', '7 | 12-9~12-16 | 12-9 | 12-16'], ['2026-12-16', 'exam', '0 | 12-10~12-17 | 12-16 | 12-16,12-17'], ['2026-12-17', 'exam', '0 | 12-10~12-17 | 12-17 | 12-17'], ['2026-12-18', 'xmas']]) {
      p = await open(bare, `${day}T10:35:00+09:00`, undefined, 1, give(FEED));
      ok(await wait(p, w => (document.documentElement.dataset.theme || 'chalk') === w && !!document.querySelector('#ddays').textContent, want) && (want !== 'exam' || await stripOf(p) === strip), `the exam days from the file, ${day}: ${want}`, JSON.stringify([await theme(p), await stripOf(p)]));
      await p.context().close();
    }

    // 예시 자료를 보이는 중(연결 전)에는 파일을 섞지 않는다
    p = await open({ demo: true, status: '', home: false }, T('10:35'), undefined, 1, give(FEED));
    await new Promise(r => setTimeout(r, 400));
    ok(!/보리밥/.test(await meal(p)), 'demo: the sample data stays as it is', await meal(p));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 새 공지 알림, 특별한 날, 구석 그림 누르기: 앱이 주는 자료로
  {
    console.log('[new notices, special days and corner taps in the app page]');
    const D = (d, hm) => Date.parse(`2026-12-${d}T${hm}:00+09:00`);
    const note = (id, text, createdAt, more = {}) => Object.assign({ id, text, urgent: false, seen: false, due: '' }, createdAt ? { createdAt } : {}, more);
    const marks = p => p.evaluate(() => [...document.querySelectorAll('.rows .new-mark')].filter(m => m.getClientRects().length).map(m => m.dataset.k).sort().join());
    const fx = p => p.evaluate(() => document.querySelectorAll('#news-fx .courier').length);
    const stored = p => p.evaluate(() => JSON.parse(localStorage.getItem('classboard.news') || 'null'));
    const push = (p, data) => p.evaluate(d => { window.__data = d; window.boardUpdate(); }, data);
    const withOn = (data, on) => Object.assign({}, data, { on: Object.assign({}, data.on || {}, on) });
    const give = body => route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    const wait = async (p, fn, arg) => { for (let i = 0; i < 60; i++) { if (await p.evaluate(fn, arg)) return true; await new Promise(r => setTimeout(r, 50)); } return false; };

    // ---- 새 공지: 공지를 쓴 때(createdAt)와 띄운 때(showAt)로 가린다 ----
    // 오늘 아침에 올린 공지, 어제 낮에 올린 공지, 어제 종례 뒤(저녁)에 올린 공지, 지난주에 써서 오늘 9시에 띄운 예약 공지, 쓴 때를 모르는 공지
    const list = [note('n-new', '오늘 아침에 올린 공지', D('10', '08:30')), note('n-old', '어제 낮에 올린 공지', D('09', '11:00')), note('n-eve', '어제 저녁에 올린 공지', D('09', '18:20')),
      note('n-sch', '지난주에 써서 오늘 띄운 공지', D('03', '09:00'), { showAt: D('10', '09:00') }), note('n-none', '쓴 때를 모르는 공지')];
    const base = withOn(Object.assign({}, calm, { notices: list }), { themeInk: true }); // 모눈종이: 종이비행기가 날아온다
    open.raw = true; // 화면을 열자마자 날아오는 종이비행기를 본다(다른 검사에서는 알림이 끝난 뒤의 화면을 받는다)
    let p = await open(base, T('12:35')); // 점심시간: 알림판이 오래 열려 있다
    open.raw = false;
    let s = await stored(p);
    ok(await marks(p) === 'n-eve,n-new,n-sch' && await fx(p) === 1, 'new notice: notices put up since school ended yesterday are new (this morning\'s, last evening\'s, one scheduled for today); one plane announces them', JSON.stringify([await marks(p), await fx(p)]));
    ok(s && s.d === '2026-12-10' && s.sent.slice().sort().join() === 'n-eve,n-new,n-sch', 'new notice: the board remembers which ones it has announced', JSON.stringify(s));
    await p.waitForTimeout(2300);
    await fits(p, 'new notices');
    // 화면이 켜져 있는 동안 공지가 하나 더 온다
    await push(p, Object.assign({}, base, { notices: list.concat([note('n-live', '방금 올린 공지', D('10', '12:35'))]) }));
    ok(await marks(p) === 'n-eve,n-live,n-new,n-sch' && await fx(p) === 1, 'new notice: one that arrives while the board is on is announced on its own', JSON.stringify([await marks(p), await fx(p)]));
    await p.waitForTimeout(2300);
    // 화면을 다시 열어도(앱을 다시 켜도) 또 알리지 않고, 표시는 남은 시간만큼 이어진다
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    ok(await marks(p) === 'n-eve,n-new,n-sch' && await fx(p) === 0, 'new notice: opening the board again does not announce them a second time, and the marks carry on', JSON.stringify([await marks(p), await fx(p)]));
    for (let i = 0; i < 12; i++) { await p.clock.fastForward(60000); await p.evaluate(() => render()); }
    s = await stored(p);
    ok(await marks(p) === '' && ['n-new', 'n-eve', 'n-sch'].every(k => s.seen.some(([key, v]) => key === k && v >= 600000)), 'new notice: after ten minutes of showing the marks come off', JSON.stringify([await marks(p), s && s.seen]));
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    ok(await marks(p) === '' && await fx(p) === 0 && p.errs.length === 0, 'new notice: and they stay off when the board is opened again', JSON.stringify([await marks(p), p.errs]));
    await p.context().close();
    // 수업 중 가려 둔 동안에는 알리지 않고 세지도 않는다. 열면 알린다
    p = await open(base, T('10:50'));
    s = await stored(p);
    ok(!(await vis(p, '#widget')) && await marks(p) === '' && await fx(p) === 0 && (!s || s.sent.length === 0), 'new notice: nothing is announced while the board is covered for class', JSON.stringify(s));
    await p.click('#btn-show');
    ok(await marks(p) === 'n-eve,n-new,n-sch' && await fx(p) === 1, 'new notice: it is announced when the board is opened', JSON.stringify([await marks(p), await fx(p)]));
    await p.context().close();
    // 다음 날 아침: 어제 낮까지의 공지는 새 공지가 아니다. 어제 종례 뒤에 올린 것만
    p = await open(Object.assign({}, base, { notices: list.concat([note('n-late', '어제 종례 뒤에 올린 공지', D('10', '17:00'))]) }), '2026-12-11T08:35:00+09:00');
    ok(await marks(p) === 'n-late', 'new notice: the next morning only what was put up after school is new', await marks(p));
    await p.context().close();
    // 월요일 아침: 금요일 종례 뒤와 주말에 올린 공지
    p = await open(Object.assign({}, base, { notices: [note('m-fri', '금요일 낮에 올린 공지', D('11', '15:00')), note('m-eve', '금요일 저녁에 올린 공지', D('11', '19:00')), note('m-sat', '토요일에 올린 공지', D('12', '10:00'))] }), '2026-12-14T08:35:00+09:00');
    ok(await marks(p) === 'm-eve,m-sat', 'new notice: on Monday morning, what was put up after school on Friday and over the weekend is new', await marks(p));
    await p.context().close();
    // 등교 전(1교시 40분 전까지)에는 알리지 않는다
    p = await open(base, T('07:30'));
    const early = [await marks(p), await fx(p)];
    await p.clock.setFixedTime(new Date(T('08:05'))); await p.evaluate(() => render());
    ok(early[0] === 'n-eve,n-new,n-sch' && early[1] === 0 && await fx(p) === 1, 'new notice: before school the marks wait quietly; the cue plays once students are in', JSON.stringify([early, await fx(p)]));
    await p.context().close();
    // 쓴 때를 넘겨주지 않는 앱(3.12 까지): 화면이 켜져 있는 동안 처음 본 공지가 새 공지다
    const bare = list.map(n => { const m = Object.assign({}, n); delete m.createdAt; delete m.showAt; return m; });
    p = await open(Object.assign({}, base, { notices: bare }), T('10:35'));
    const none = [await marks(p), await fx(p)];
    await push(p, Object.assign({}, base, { notices: bare.concat([note('n-live', '방금 올린 공지')]) }));
    ok(none[0] === '' && none[1] === 0 && await marks(p) === 'n-live' && await fx(p) === 1 && p.errs.length === 0, 'new notice: without the times, only a notice that arrives while the board is on is new', JSON.stringify([none, await marks(p), p.errs]));
    await p.context().close();

    // ---- 특별한 날 ----
    const days = p => p.evaluate(() => { const box = document.querySelector('#day-art'); return box.hidden ? '' : [...box.querySelectorAll('svg')].map(s => s.dataset.day).join(); });
    const bday = [{ name: '김하나', date: '2026-12-10' }, { name: '이두리', date: '2026-12-13' }];
    const plain = Object.assign({}, calm, { events: [{ name: '학력평가', date: '2026-12-21' }] });
    p = await open(plain, T('10:35'));
    ok(await days(p) === '', 'special day: an ordinary Thursday draws nothing', await days(p));
    await push(p, Object.assign({}, plain, { birthdays: bday }));
    ok(await days(p) === 'cake', 'special day: a cake on a classmate\'s birthday', await days(p));
    await fits(p, 'birthday');
    await push(p, withOn(Object.assign({}, plain, { birthdays: bday }), { bday: false }));
    ok(await days(p) === '', 'special day: no cake when the class has turned the birthday panel off', await days(p));
    // 방학식 날: 학사일정 파일을 받지 못한 칠판은 머리줄의 방학 D-day 가 오늘이 되는 날
    await push(p, Object.assign({}, plain, { events: [{ name: '겨울방학', date: '2026-12-10' }] }));
    ok(await days(p) === 'balloon', 'special day: balloons on the day the holiday D-day reaches today', await days(p));
    await push(p, Object.assign({}, plain, { events: [{ name: '겨울방학', date: '2026-12-11' }] }));
    const eve = await days(p);
    await push(p, Object.assign({}, plain, { events: [{ name: '개학식', date: '2026-12-10' }, { name: '방학 중 방과후', date: '2026-12-10' }] }));
    ok(eve === '' && await days(p) === '', 'special day: not the day before, and not for the first day back or other holiday entries', JSON.stringify([eve, await days(p)]));
    // 시험이 끝나는 날: 며칠짜리 시험의 마지막 날에만
    await push(p, Object.assign({}, plain, { exam: { from: '2026-12-08', to: '2026-12-10', name: '2학기 2차 지필평가' } }));
    const last = await days(p);
    await push(p, Object.assign({}, plain, { exam: { from: '2026-12-10', to: '2026-12-11', name: '2학기 2차 지필평가' } }));
    const first = await days(p);
    await push(p, Object.assign({}, plain, { events: [{ name: '기말고사', date: '2026-12-10' }] }));
    ok(last === 'stamp' && first === '' && await days(p) === '', 'special day: a flower stamp on the last day of an exam of several days (not on its first day, not for an exam known by one date)', JSON.stringify([last, first, await days(p)]));
    // 둘까지만 (생일이 먼저)
    await push(p, Object.assign({}, plain, { birthdays: bday, events: [{ name: '겨울방학', date: '2026-12-10' }], exam: { from: '2026-12-08', to: '2026-12-10', name: '2학기 2차 지필평가' } }));
    ok(await days(p) === 'cake,balloon', 'special day: at most two drawings', await days(p));
    await fits(p, 'two special days');
    ok(p.errs.length === 0, 'special day: no page errors', JSON.stringify(p.errs));
    await p.context().close();
    // 금요일의 음표, 수업이 없는 토요일
    p = await open(plain, '2026-12-11T10:35:00+09:00');
    ok(await days(p) === 'notes', 'special day: music notes on a Friday', await days(p));
    await p.context().close();
    p = await open(Object.assign({}, plain, { lessons: [], birthdays: [{ name: '김하나', date: '2026-12-12' }] }), '2026-12-12T10:35:00+09:00');
    ok(await days(p) === '', 'special day: nothing on a day without classes', await days(p));
    await p.context().close();
    // 학사일정 파일에 방학식이 적혀 있으면 바로 그날만 (머리줄의 D-day 는 방학 첫날을 세고 있어도)
    // (파일을 받았는지는 급식으로 안다: 자료에서 급식을 빼 두면 파일의 급식이 보인다)
    const noMeal = d => { const o = Object.assign({}, d); delete o.meals; return o; };
    const fed = p => wait(p, () => { const m = document.querySelector('#meal-box'); return !!m && !m.hidden && /보리밥/.test(m.innerText); });
    const FEED = (d, g = [1, 2, 3]) => ({ v: 1, madeAt: '2026-12-10T04:40+09:00', meals: { '2026-12-10': { lunch: ['보리밥'], dinner: [] }, '2026-12-11': { lunch: ['보리밥'], dinner: [] } },
      schedule: { from: '2026-12-10', to: '2027-02-20', events: [{ d, n: '겨울방학식', o: false, g }, { d: '2026-12-12', n: '겨울방학', o: true, g: [1, 2, 3] }] } });
    const near = Object.assign({}, plain, { events: [{ name: '겨울방학', date: '2026-12-10' }] });
    p = await open(noMeal(near), T('10:35'), undefined, 1, give(FEED('2026-12-11')));
    ok(await fed(p) && await days(p) === '', 'special day: when the calendar file names the closing ceremony on another day, no balloons today', await days(p));
    await p.context().close();
    p = await open(noMeal(plain), '2026-12-11T10:35:00+09:00', undefined, 1, give(FEED('2026-12-11')));
    ok(await fed(p) && await days(p) === 'balloon,notes', 'special day: balloons on the day of the closing ceremony in the calendar file', await days(p));
    await p.context().close();
    p = await open(noMeal(plain), '2026-12-11T10:35:00+09:00', undefined, 1, give(FEED('2026-12-11', [3])));
    ok(await fed(p) && await days(p) === 'notes', 'special day: a ceremony for another grade does not count', await days(p));
    await p.context().close();

    // ---- 구석 그림: 앱 줄과 설정 단추 사이에서도 눌린다 ----
    p = await open(Object.assign({}, calm, { home: true }), T('10:35'));
    const noFoot = !(await vis(p, '#deco-foot')); // 즐겨찾는 앱 줄이 없는 칠판에는 구석 그림도 없다(아래 줄이 없다)
    const icon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="#5b8"/></svg>').toString('base64');
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = a.map(x => x.pkg).join(','); window.boardUpdate(); }, ['web', 'slides', 'notes'].map(k => ({ pkg: 'com.example.' + k, label: k, icon })));
    await p.waitForTimeout(300);
    const tap = await p.evaluate(() => { const f = document.querySelector('#deco-foot'), r = f.getBoundingClientRect(); if (f.hidden || !r.width) return { shown: false };
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), btns = [...document.querySelectorAll('.foot-end > *, #dock button')].filter(e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0);
      const own = btns.every(e => { const q = e.getBoundingClientRect(), h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!h && (h === e || e.contains(h)); });
      f.click();
      return { shown: true, hit: !!hit && f.contains(hit), own, n: btns.length, taps: +f.dataset.taps, moving: f.querySelector('svg').getAnimations({ subtree: true }).filter(a => !a.animationName).length }; });
    ok(noFoot && tap.shown && tap.hit && tap.own && tap.n >= 4 && tap.taps === 1 && tap.moving >= 1 && (await calls(p)).every(c => !/^launch|^openSettings|^openHome/.test(c)), 'corner tap: the eraser can be pressed between the app row and the buttons, and they keep their own presses', JSON.stringify([tap, await calls(p)]));
    ok(p.errs.length === 0, 'corner tap: no page errors', JSON.stringify(p.errs));
    await p.context().close();
  }

  // ---------------------------------------------------------------- 도트 게임 바탕 테마: 앱이 주는 자료로
  {
    console.log('[pixel theme in the app page]');
    const on = (extra, more) => Object.assign({}, calm, { on: Object.assign({}, calm.on, extra) }, more);
    const at = (d, hm = '10:35') => `2026-12-${d}T${hm}:00+09:00`;
    const n = calm.lessons.length;
    const see = p => p.evaluate(() => {
      const root = document.documentElement, s = document.querySelector('#deco svg[data-live="hp"]'), f = document.querySelector('#deco-foot'), z = [...document.querySelectorAll('#widget .zone')].find(e => !e.closest('[hidden]'));
      const C = document.querySelector('#cover-art'), cv = C.querySelector('svg'), m = cv && cv.querySelector('[data-main]'), now = cv && cv.querySelector('[data-now]');
      return { theme: root.dataset.theme || 'chalk', panel: getComputedStyle(root).getPropertyValue('--panel').trim(), hp: s ? [s.dataset.hp, s.dataset.max, s.dataset.clear].join() : null, hearts: s ? s.querySelectorAll('[data-heart]').length : 0,
        svgs: document.querySelectorAll('#deco svg').length, chest: !f.hidden && !!f.querySelector('svg[data-chest]'), units: /cqw/.test(document.querySelector('#deco').innerHTML + f.innerHTML + C.innerHTML),
        edge: z ? (getComputedStyle(z).boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length : -1, radius: z ? parseFloat(getComputedStyle(z).borderTopLeftRadius) : -1,
        cover: cv && !C.hidden ? [cv.dataset.cover, m.dataset.quest, now ? [...now.querySelectorAll('tspan')].map(t => t.textContent).join(' ') : '', m.querySelectorAll('[data-heart="1"]').length].join('|') : null };
    });
    // 입력 페이지는 도트 게임을 themeInk 참, themeNight 거짓으로 적는다 (앱은 on 의 참·거짓을 그대로 넘긴다)
    let p = await open(on({ themeInk: true, themeNight: false }), at(10));
    let k = await see(p);
    ok(k.theme === 'pixel' && k.panel === '#2e2349' && k.edge === 4 && k.radius === 0, 'on.themeInk + on.themeNight = false → 도트 게임 (모눈종이가 아니다): pixel windows', JSON.stringify(k));
    ok(k.hp === [n - 2, n, 0].join() && k.hearts === n && k.svgs === 1 && !k.units, 'pixel in the app page at 10:35: a heart for each period of the real timetable, two of them empty; drawn in app units', JSON.stringify(k));
    await fits(p, 'pixel, real data');
    await shot(p, 'theme-pixel');
    // 앱 줄이 있으면 보물 상자가 놓이고, 누르면 열린다(앱을 띄우지 않는다)
    const icon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#5b8"/></svg>').toString('base64');
    const noChest = k.chest;
    await p.evaluate(a => { window.__apps = a; window.__data.appsKey = a.map(x => x.pkg).join(','); window.boardUpdate(); }, ['web', 'slides', 'notes'].map(q => ({ pkg: 'com.example.' + q, label: q, icon })));
    await p.waitForTimeout(300);
    k = await see(p);
    const tap = await p.evaluate(() => { const f = document.querySelector('#deco-foot'); f.click(); const s = f.querySelector('svg'); return [+f.dataset.taps, s.querySelector('.lid').getAnimations().length, s.querySelector('.coin').getAnimations().length].join(); });
    ok(!noChest && k.chest && !k.units && tap === '1,1,1' && (await calls(p)).every(c => !/^launch|^openSettings|^openHome/.test(c)), 'pixel in the app page: the treasure chest sits in the corner once there is an app row, and a press opens it without starting anything', JSON.stringify([noChest, k.chest, tap]));
    await fits(p, 'pixel with the app row');
    await shot(p, 'theme-pixel-dock');
    ok(p.errs.length === 0, 'pixel in the app page: no page errors', JSON.stringify(p.errs));
    await p.context().close();
    // 오후(6교시 중): 점심에 다시 찬 뒤 5교시만큼만 비어 있다. 가려 둔 화면에는 창과 하트가 있다
    p = await open(on({ themeInk: true, themeNight: false }), at(10, '14:40'));
    k = await see(p);
    ok(k.cover === `pixel|6|${('6교시 ' + (calm.lessons[5].sub || '')).trim()}|${n - 1}` && !k.units, 'pixel in the app page at 14:40: the covered board shows a game window with the 6th period and the hearts left after the lunch refill', JSON.stringify(k));
    if (await vis(p, '#btn-show')) await p.click('#btn-show');
    k = await see(p);
    ok(k.hp === [n - 1, n, 0].join() && k.cover === null, 'pixel in the app page at 14:40: lunch filled the hearts again and one afternoon period has emptied one', JSON.stringify(k));
    await p.context().close();
    // 마지막 교시가 끝난 뒤: 다 깬 표시
    p = await open(on({ themeInk: true, themeNight: false }), at(10, '17:30'));
    k = await see(p);
    ok(k.theme === 'pixel' && /^\d+,\d+,1$/.test(k.hp || '') && +k.hp.split(',')[0] < n && p.errs.length === 0, 'pixel in the app page after school: the day is marked cleared', JSON.stringify(k));
    await fits(p, 'pixel after school, real data');
    await p.context().close();
    // 교시가 없는 날: 하트 없이 그린다
    p = await open(on({ themeInk: true, themeNight: false }, { lessons: [], meals: { lunch: [], dinner: [] } }), at(10));
    k = await see(p);
    ok(k.theme === 'pixel' && k.hp === null && k.svgs === 0 && p.errs.length === 0, 'pixel on a day without lessons: no hearts, no errors', JSON.stringify([k, p.errs]));
    await fits(p, 'pixel on a day without lessons');
    await p.context().close();
    // 다른 조합과 헷갈리지 않는다: 밤하늘의 것이 거짓이 아니면(지워져 있으면) 모눈종이, 참이면 스티커, 조각보의 것이 함께 참이면 크레파스
    for (const [flags, want] of [[{ themeInk: true }, 'grid'], [{ themeInk: true, themeNight: true }, 'sticker'], [{ themeInk: true, themeNight: false, themeWalnut: true }, 'crayon'], [{ themeNight: false }, 'chalk'], [{ themeInk: false, themeNight: false }, 'chalk']]) {
      p = await open(on(flags), at(10));
      k = await see(p);
      ok(k.theme === want, `${JSON.stringify(flags)} → ${want}, not pixel`, JSON.stringify(k));
      await p.context().close();
    }
    // 시기별 테마가 먼저다. 저절로 바꾸기를 끄면 도트 게임 그대로
    p = await open(on({ themeInk: true, themeNight: false }), at(20));
    k = await see(p);
    ok(k.theme === 'xmas', '12/20 with the pixel flags: the season theme wins', JSON.stringify(k));
    await p.context().close();
    p = await open(on({ themeInk: true, themeNight: false, themeAuto: false }), at(20));
    k = await see(p);
    ok(k.theme === 'pixel' && k.panel === '#2e2349', '12/20 with on.themeAuto = false: stays 도트 게임', JSON.stringify(k));
    await p.context().close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED of ${count}` : `\nALL PASSED (${count})`);
  process.exit(fails ? 1 : 0);
})();
