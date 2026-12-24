const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
// 예시 화면(board/board.html)을 브라우저 엔진으로 띄워 화면마다 동작과 글자 넘침을 확인한다.
//   node tools/board-example-check.js [그림을 저장할 폴더]
const FILE = 'file://' + path.join(ROOT, 'board/board.html');
const out = process.argv[2] || path.join(ROOT, 'build/board-check');
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const ok = (c, name, extra = '') => { if (!c) fails++; console.log(`${c ? '  ok' : 'FAIL'} ${name}${c ? '' : ' ' + extra}`); };
// 칠판 테마의 머리줄에는 끝난 교시를 세는 正 자만 있다(끝난 교시가 없으면 아무 그림도 없다)
const chalkOnly = p => p.evaluate(() => { const s = [...document.querySelectorAll('#deco svg')]; return s.length <= 1 && s.every(e => e.children.length === 2 && !!e.querySelector(':scope > [data-tally]')); });

// 보이는 화면 안에서 넘치거나 잘리거나 겹친 것이 없는지
const fit = p => p.evaluate(() => {
  const bad = [];
  const w = document.querySelector('#widget');
  if (w.hidden) return bad;
  const W = w.getBoundingClientRect(), cqw = document.querySelector('.board').clientWidth / 100;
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
const sim = (p, v) => p.locator(`input[name=sim][value=${v}]`).check();
const st = (p, k, on = true) => p.locator(`input[data-state=${k}]`).setChecked(on);
const sec = (p, k, on) => p.locator(`input[data-sec=${k}]`).setChecked(on);
const txt = async (p, s) => (await p.locator(s).innerText()).replace(/\s+/g, ' ').trim();
const vis = (p, s) => p.locator(s).isVisible();
const fits = async (p, name) => { const b = await fit(p); ok(b.length === 0, `fits (${name})`, JSON.stringify(b)); };
const addPerf = async (p, subj, text, inDays) => {
  await p.click(await vis(p, '#btn-add') ? '#btn-add' : '#btn-add-empty');
  await p.fill('#f-subj', subj); await p.fill('#f-text', text);
  const d = new Date(await p.evaluate(() => Date.now())); d.setDate(d.getDate() + inDays);
  await p.fill('#f-date', `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  await p.click('#form button[type=submit]');
};

(async () => {
  const b = await chromium.launch();
  for (const width of [1400, 760, 390]) {
    const p = await b.newPage({ viewport: { width, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    console.log(`[width ${width}]`);
    const shot = n => width === 1400 ? p.locator('.board').screenshot({ path: `${out}/w-${n}.png` }) : null;
    const body = async () => p.locator('.board').innerText();

    // 쉬는 시간: 평소 화면
    await sim(p, 'break');
    ok(await txt(p, '#time') === '10:35', 'break time 10:35', await txt(p, '#time'));
    ok(await vis(p, '#view-normal') && !(await vis(p, '#view-clean')) && !(await vis(p, '#view-closing')) && !(await vis(p, '#view-mock')), 'normal view');
    ok(await p.locator('#tt li').count() === 7, '7 periods');
    ok(await txt(p, '#tt li:nth-child(5)') === '5교시 바뀜 음악', 'changed mark next to period', await txt(p, '#tt li:nth-child(5)'));
    ok(await p.locator('#tt li.now').count() === 1 && (await txt(p, '#tt li.now')).includes('영어'), 'next period marked');
    ok(await p.locator('#tt li.past').count() === 2, 'two past periods');
    ok(!/감독|사감|날씨|미세먼지|시험 기간|시험 시간표|있습니다|그 밖에 \d+개|낼 것/.test(await body()), 'removed things are gone');
    // (오늘 날짜로 여는 화면이라, 두 주 안에 기념일이 있으면 그 D-day 하나가 날짜 차례로 끼어든다)
    ok(/^(\S.* D-(\d+|DAY) )?기말고사 D-\d+ (\S.* D-\d+ )?겨울방학 D-20$/.test(await txt(p, '#ddays')), 'ddays', await txt(p, '#ddays'));
    // 공지 칸은 세 칸: "오늘 공지"(오늘 일정과 긴급), "내일 공지"(금요일에는 "다음 주 공지": 그날 일정인 공지와 그날 띄울 예약 공지),
    // "공지"(날짜를 넣지 않은 공지와 그보다 뒤의 일정)
    const wk = await p.evaluate(() => new Date().getDay() === 5);
    ok(await txt(p, '.zone-notice .zone-title') === '오늘 공지' && await p.locator('#rows li').count() === 2
      && /김철수/.test(await txt(p, '#rows li:nth-child(1)')) && /진로 특강/.test(await txt(p, '#rows li:nth-child(2)')), 'today panel: the urgent notice and today\'s dated one', await p.locator('#rows').innerText());
    ok(await vis(p, '#next-box') && await txt(p, '#next-label') === (wk ? '다음 주 공지' : '내일 공지') && await p.locator('#next-rows li').count() === 2
      && /체육복 챙겨 오기/.test(await txt(p, '#next-rows li:nth-child(1)')) && /아침 방송 조회/.test(await txt(p, '#next-rows li:nth-child(2)')), 'tomorrow panel: the dated notice and the scheduled one', await p.locator('#next-box').innerText());
    ok(await vis(p, '#more-box') && await txt(p, '#more-box .zone-title') === '공지' && await p.locator('#more-rows li').count() === 2
      && /반티 사이즈 조사/.test(await txt(p, '#more-rows li:nth-child(1)')) && /한글타자 대회/.test(await txt(p, '#more-rows li:nth-child(2)')), 'the other panel: notices without a date and later dates', await p.locator('#more-box').innerText());
    // 일정 공지: 날짜·교시 앞말과 보낸 사람 (보낸 사람은 줄 오른쪽 끝에 작게). 칸 제목이 말해 주므로 "오늘"·"내일"은 빼고 쓴다
    const wb = sel => p.evaluate(s => [...document.querySelectorAll(s)].map(li => [li.querySelector('.when') ? li.querySelector('.when').textContent : '', li.querySelector('.by') ? li.querySelector('.by').textContent : '']), sel);
    const nrows = await wb('#rows li'), xrows = await wb('#next-rows li'), orows = await wb('#more-rows li');
    ok(nrows[1][0] === '3교시' && nrows[1][1] === '진로쌤' && nrows[0][1] === '' && orows[0][0] === '' && orows[0][1] === '학생회'
      && /^\d+월 \d+일 1교시$/.test(orows[1][0]) && orows[1][1] === '담임쌤'
      && xrows[0][0] === (wk ? '월요일 2교시' : '2교시') && xrows[0][1] === '체육쌤' && xrows[1][0] === (wk ? '월요일' : '') && xrows[1][1] === '학생회',
      'notices: date and period in front, sender small at the end', JSON.stringify([nrows, xrows, orows]));
    const panels = await p.evaluate(() => {
      const [n, x, m] = ['#today-box', '#next-box', '#more-box'].map(s => document.querySelector(s)), f = e => parseFloat(getComputedStyle(e.querySelector('li')).fontSize);
      const [a, b, c] = [n, x, m].map(e => e.getBoundingClientRect()), col = document.querySelector('#col-main').getBoundingClientRect(), tc = e => getComputedStyle(e.querySelector('.zone-title')).color;
      return { order: b.top >= a.bottom + 4 && c.top >= b.bottom + 4 && Math.abs(a.left - b.left) < 1 && Math.abs(a.left - c.left) < 1,
        smaller: f(x) <= f(n) * .91 && f(m) <= f(n) * .91, colours: new Set([tc(n), tc(x), tc(m)]).size === 3,
        fits: [n, x, m].every(e => e.scrollHeight <= e.clientHeight + 1), fill: m.classList.contains('fill') && Math.abs(c.bottom - col.bottom) < 2 };
    });
    ok(panels.order && panels.smaller && panels.colours && panels.fits && panels.fill, 'three panels, one under another: today, tomorrow, the rest; each title its own colour; the lower ones not bigger', JSON.stringify(panels));
    const byGeo = await p.evaluate(() => { const li = document.querySelectorAll('#rows li')[1], b = li.querySelector('.by').getBoundingClientRect(), r = li.getBoundingClientRect(), u = document.querySelector('.board').clientWidth / 100;
      return { right: r.right - b.right, small: parseFloat(getComputedStyle(li.querySelector('.by')).fontSize) < parseFloat(getComputedStyle(li).fontSize) * .7 }; });
    ok(byGeo.right < 2 && byGeo.small, 'sender sits at the right end in small type', JSON.stringify(byGeo));
    ok(await txt(p, '#ac-box .zone-title') === '방과후 휴강' && await txt(p, '#ac-text') === '영어 회화' && !(await vis(p, '#ac-keep')), 'afterschool: cancelled only', await txt(p, '#ac-box'));
    // 즐겨찾는 앱: 알림판 아래 가운데, 알림판과 겹치지 않는다
    const dock = await p.evaluate(() => {
      const d = document.querySelector('#dock'), B = document.querySelector('.board').getBoundingClientRect(), r = d.getBoundingClientRect(), w = document.querySelector('#widget').getBoundingClientRect();
      return { n: d.querySelectorAll('button').length, names: [...d.querySelectorAll('.name')].map(e => e.textContent), center: Math.abs((r.left + r.right) / 2 - (B.left + B.right) / 2), inside: r.left >= B.left - 1 && r.right <= B.right + 1 && r.bottom <= B.bottom + 1, below: r.top >= w.bottom - 1, lowHalf: r.top > B.top + B.height * .8, imgs: [...d.querySelectorAll('img')].every(i => i.complete && i.naturalWidth > 0) };
    });
    ok(dock.n === 4 && dock.names.join() === '인터넷,발표 자료,동영상,문서' && dock.center < 2 && dock.inside && dock.below && dock.lowHalf && dock.imgs, 'favourite apps sit at the bottom centre, below the board', JSON.stringify(dock));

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
      const g = await dragApp('인터넷', '동영상', 'after');
      ok(g.mid.drag && Math.abs(g.mid.cx - g.x) < 3, 'dragged app follows the pointer', JSON.stringify(g));
      ok(await dockNames() === '발표 자료,동영상,인터넷,문서', 'dragging an app past two others moves it there', await dockNames());
      ok(await p.evaluate(() => [...document.querySelectorAll('#dock button')].every(b => !b.style.transform && !b.classList.contains('drag'))), 'nothing left shifted after the drop');
      await dragApp('문서', '발표 자료', 'before');
      ok(await dockNames() === '문서,발표 자료,동영상,인터넷', 'dragging to the front', await dockNames());
      // 조금만 움직인 것은 끈 것이 아니다
      await p.evaluate(() => document.querySelector('#dock').scrollIntoView({ block: 'center', inline: 'center' }));
      const b = await dockBox('문서');
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.mouse.move(b.x + b.width / 2 + 3, b.y + b.height / 2); await p.mouse.up();
      ok(await dockNames() === '문서,발표 자료,동영상,인터넷', 'a small wobble does not reorder');
      // 다시 그려도 바꾼 순서가 남는다
      await p.evaluate(() => window.dispatchEvent(new Event('resize')));
      ok(await dockNames() === '문서,발표 자료,동영상,인터넷', 'order kept');
      const dk2 = await p.evaluate(() => { const d = document.querySelector('#dock').getBoundingClientRect(), B = document.querySelector('.board').getBoundingClientRect(); return Math.abs((d.left + d.right) / 2 - (B.left + B.right) / 2); });
      ok(dk2 < 2, 'dock still centred after reordering', String(dk2));
      await dragApp('문서', '인터넷', 'after'); await dragApp('발표 자료', '문서', 'after'); await dragApp('발표 자료', '동영상', 'before'); await dragApp('인터넷', '발표 자료', 'before');
      ok(await dockNames() === '인터넷,발표 자료,동영상,문서', 'back to the first order', await dockNames());
    }
    ok(await p.locator('#perf li').count() === 3 && await p.locator('#letter li').count() === 2, 'all perf and letters shown');
    const bord = await p.evaluate(() => [...document.querySelectorAll('#tt li')].map(li => { const c = getComputedStyle(li); return [li.classList.contains('now'), c.borderTopColor, parseFloat(c.borderTopWidth), c.backgroundColor]; }));
    ok(bord.filter(b => b[0]).length === 1 && bord.filter(b => b[0]).every(b => b[3] !== 'rgba(0, 0, 0, 0)' && b[1] === b[3] && b[2] >= 2) && bord.filter(b => !b[0]).every(b => b[1] === 'rgba(0, 0, 0, 0)' && b[3] === 'rgba(0, 0, 0, 0)' && b[2] >= 2), 'current period is a filled cell, others keep a transparent border', JSON.stringify(bord));
    ok((await p.evaluate(() => [...document.fonts].map(f => `${f.family.replace(/"/g, '')} ${f.weight} ${f.status}`))).join() === 'Round 400 loaded,Round 700 loaded,Gothic 400 loaded', 'the bundled fonts are loaded (round in two weights, and the notice gothic)');
    // 공지 줄글만 나눔고딕, "긴급"과 D-day 와 다른 판은 둥근 글꼴 그대로
    const fam = s => p.evaluate(s => getComputedStyle(document.querySelector(s)).fontFamily.split(',')[0].replace(/"/g, '').trim(), s);
    ok(await fam('#rows li') === 'Gothic' && await fam('#rows .urgent') === 'Round' && await fam('#more-rows .dday') === 'Round' && await fam('#lunch') === 'Round' && await fam('#time') === 'Round', 'notices are set in the calmer gothic, everything else stays round', JSON.stringify([await fam('#rows li'), await fam('#rows .urgent'), await fam('#lunch')]));
    ok(await p.evaluate(async () => { const t = document.querySelector('#rows li').lastChild.textContent || '가'; return document.fonts.check('3cqw Gothic', t); }), 'the gothic covers the notice text');
    const lefts = await p.evaluate(() => [...document.querySelectorAll('#tt .sub')].map(e => Math.round(e.getBoundingClientRect().left)));
    ok(new Set(lefts).size === 1, 'border does not shift the subject line', JSON.stringify(lefts));
    // 시간표: 오른쪽 끝에 세로로, 공지 판 위끝부터 맨 아래 판 아래끝까지
    const ttGeo = await p.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const box = r('#tt-box'), w = document.querySelector('#widget'), W = w.getBoundingClientRect(), pad = parseFloat(getComputedStyle(w).paddingRight);
      const lis = [...document.querySelectorAll('#tt li')].map(li => li.getBoundingClientRect());
      return { right: Math.abs(W.right - pad - box.right), top: Math.abs(box.top - r('.zone-notice').top), bottom: Math.abs(box.bottom - r('#bottom').bottom),
        side: box.left - r('#col-side').right, stacked: lis.every((b, i) => i === 0 || b.top >= lis[i - 1].bottom - 1), sameX: new Set(lis.map(b => Math.round(b.left))).size === 1,
        title: document.querySelector('#tt-title').textContent, narrow: box.width / document.querySelector('.board').clientWidth,
        centred: [...document.querySelectorAll('#tt .sub')].every(e => { const g = document.createRange(); g.selectNodeContents(e); const t = g.getBoundingClientRect(), c = e.getBoundingClientRect(); return Math.abs((t.left + t.right) / 2 - (c.left + c.right) / 2) < 1.5; }) };
    });
    ok(ttGeo.right < 2 && ttGeo.top < 2 && ttGeo.bottom < 2 && ttGeo.side > 0 && ttGeo.stacked && ttGeo.sameX && ttGeo.title === '오늘 시간표' && ttGeo.narrow > .1 && ttGeo.narrow < .11 && ttGeo.centred, 'timetable is a full-height column at the far right, a little under 11% of the board', JSON.stringify(ttGeo));
    const tc = s => p.evaluate(s => document.querySelector(s).textContent, s); // 넘겨 둔 장의 글은 보이지 않으므로 innerText 가 아니라 textContent 로 읽는다
    ok(/, /.test(await tc('#lunch')) && /, /.test(await tc('#dinner')) && await p.locator('#meal-box li').count() === 0, 'meals written inline', await tc('#meal-list'));
    // 급식 판: 가운데 정렬한 제목 "오늘의 급식메뉴", 한 끼씩(지금은 점심) 이름표 아래에 메뉴
    const mealGeo = await p.evaluate(() => {
      const box = document.querySelector('#meal-box').getBoundingClientRect(), mid = (box.left + box.right) / 2;
      const centre = e => { const g = document.createRange(); g.selectNodeContents(e); const t = g.getBoundingClientRect(); return Math.abs((t.left + t.right) / 2 - mid); };
      // 이름표와 하트: 하트 단추의 오른쪽 안쪽 여백은 비어 보이므로 수 글자 끝까지를 잰다
      const head = i => { const a = i.querySelector('.meal-tag').getBoundingClientRect(), z = i.querySelector('.heart b').getBoundingClientRect(); return Math.abs((a.left + z.right) / 2 - mid); };
      const shown = [...document.querySelectorAll('#meal-box .meal-slide.on .meal-item')];
      return { title: document.querySelector('#meal-title').textContent, titleOff: centre(document.querySelector('#meal-title')),
        tags: shown.map(i => i.querySelector('.meal-tag').textContent).join(), off: Math.max(...shown.flatMap(i => [head(i), centre(i.querySelector('p'))])),
        titleFirst: document.querySelector('#meal-title').getBoundingClientRect().bottom <= shown[0].getBoundingClientRect().top + 1,
        inside: shown.every(i => { const r = i.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; }),
        slides: document.querySelectorAll('#meal-box .meal-slide').length, visible: [...document.querySelectorAll('#meal-box .meal-slide')].filter(s => getComputedStyle(s).visibility === 'visible').length };
    });
    ok(mealGeo.title === '오늘의 급식메뉴' && mealGeo.titleOff < 2 && mealGeo.off < 2 && mealGeo.tags === '점심' && mealGeo.titleFirst && mealGeo.inside && mealGeo.slides === 4 && mealGeo.visible === 1,
      'meal panel: centred title, one meal at a time (lunch now)', JSON.stringify(mealGeo));
    {
      const was = await p.locator('input[name=sim]:checked').getAttribute('value');
      const tags = () => p.evaluate(() => [...document.querySelectorAll('#meal-box .meal-slide.on .meal-tag')].map(e => e.textContent).join());
      await sim(p, 'break');
      ok(await tags() === '점심' && await p.locator('#meal-box.one').count() === 1, 'one at a time by default: lunch before the lunch break ends', await tags());
      await sim(p, 'after');
      ok(await tags() === '저녁', 'one at a time: dinner afterwards', await tags());
      await sec(p, 'mealboth', true);
      ok(await tags() === '점심,저녁' && await p.locator('#meal-box.one').count() === 0 && await p.locator('#meal-box .meal-slide').count() === 2, 'both together when the class turns it on (one page a day)');
      await sec(p, 'mealboth', false);
      await sim(p, was);
    }
    // 급식 하트(오늘 급식에만): 누르면 채워지고 수가 오른다(같은 하트는 1초에 한 번), 메뉴를 두 번 누르면 큰 하트. 칠판에 남고 날이 바뀌면 0
    {
      await sec(p, 'mealboth', true); // 두 끼가 함께 보이게 해 두고 본다
      const n = k => txt(p, `#heart-${k} b`), on = k => p.evaluate(k => document.querySelector(`#heart-${k}`).classList.contains('on'), k);
      await p.evaluate(() => localStorage.removeItem('classboard.hearts'));
      await p.evaluate(() => window.boardUpdate && window.boardUpdate());
      ok(await n('lunch') === '0' && await n('dinner') === '0' && !(await on('lunch')), 'meal hearts start at 0, outlined', await n('lunch'));
      const hb = await p.evaluate(() => { const h = document.querySelector('#heart-lunch').getBoundingClientRect(), t = document.querySelector('#meal-box .meal-tag').getBoundingClientRect(), u = document.querySelector('.board').clientWidth / 100;
        return { sameRow: Math.abs((h.top + h.bottom) / 2 - (t.top + t.bottom) / 2) < 3, right: h.left >= t.right, tall: h.height / u }; });
      ok(hb.sameRow && hb.right && hb.tall > 1.8, 'the heart sits right of the 점심 tag, big enough to tap', JSON.stringify(hb));
      await p.click('#heart-lunch');
      ok(await n('lunch') === '1' && await on('lunch') && await p.evaluate(() => document.querySelector('#heart-lunch').classList.contains('pop')), 'tap: filled heart pops, count 1');
      await p.click('#heart-lunch');
      ok(await n('lunch') === '1', 'tapping again at once does not count twice', await n('lunch'));
      await p.waitForTimeout(1050); await p.click('#heart-lunch');
      ok(await n('lunch') === '2', 'a second later it counts', await n('lunch'));
      await p.locator('#dinner').scrollIntoViewIfNeeded(); // 좁은 화면에서는 저녁 메뉴가 화면 밖에 있을 수 있다
      const d = await p.locator('#dinner').boundingBox();
      await p.mouse.click(d.x + d.width / 2, d.y + d.height / 2); await p.waitForTimeout(60); await p.mouse.click(d.x + d.width / 2, d.y + d.height / 2);
      await p.waitForTimeout(400); // 커지는 움직임이 끝난 뒤에 잰다
      const big = await p.evaluate(() => { const h = document.querySelector('.heart-big'), b = document.querySelector('#meal-box').getBoundingClientRect(); if (!h) return null; const r = h.getBoundingClientRect();
        return { inside: r.width > 20 && r.width <= b.width && r.height <= b.height + 1 }; });
      ok(await n('dinner') === '1' && big && big.inside, 'double tap on the dinner menu: a big heart and +1', JSON.stringify(big));
      await p.waitForTimeout(1100);
      ok(await p.locator('.heart-big').count() === 0, 'the big heart goes away');
      ok(await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.hearts'))).then(v => v.lunch === 2 && v.dinner === 1), 'hearts are kept on the board');
      await fits(p, 'meal hearts');
      await sec(p, 'mealboth', false);
    }
    // 글자 크기: 공지는 가운데 단계인 2.6cqw 에서 시작해 자리가 모자란 만큼만 줄인다(예시는 세 칸에 6건이라 조금 준다). 급식 메뉴는 한 끼씩 보일 때 1.98cqw(함께 보일 때 1.71cqw)
    const sizes = await p.evaluate(() => { const u = document.querySelector('.board').clientWidth / 100, f = s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize) / u;
      return { notice: f('#rows li'), meal: f('#lunch'), title: f('#meal-title'), fits: document.querySelector('.zone-notice').scrollHeight <= document.querySelector('.zone-notice').clientHeight + 1 }; });
    ok(sizes.notice < 2.6 && sizes.notice > 2.6 * .8 && Math.abs(sizes.meal - 1.98) < .03 && Math.abs(sizes.title - 1.71) < .03 && sizes.fits, 'notice text from the middle step (2.6), shrunk a little for six notices in three panels; one meal at a time a little larger', JSON.stringify(sizes));
    // 공지가 많은 날(예시는 세 칸에 6건, 생일까지)에는 앨범 칸이 접힌다. 공지가 적은 날(내일 공지와 뒤의 일정이 없다)에는 앨범 칸이 선다
    ok(await p.evaluate(() => document.querySelector('#album').hidden && !!document.querySelector('#frames').dataset.small), 'busy day: the album folds', await p.evaluate(() => [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id).join()));
    await st(p, 'notmr', true);
    ok(!(await vis(p, '#next-box')) && await p.locator('#rows li').count() === 2 && await p.locator('#more-rows li').count() === 1
      && await p.evaluate(() => document.querySelector('#today-box').style.getPropertyValue('--nf')) === '2.600', 'few notices: the tomorrow panel goes away and the text keeps the middle step',
      JSON.stringify(await p.evaluate(() => [document.querySelectorAll('#rows li').length, document.querySelectorAll('#more-rows li').length, document.querySelector('#today-box').style.getPropertyValue('--nf')])));
    const order = await p.evaluate(() => [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id));
    const mainOrder = await p.evaluate(() => [...document.querySelectorAll('#col-main > .zone')].filter(z => !z.hidden).map(z => z.id || z.className));
    ok(order.join() === 'album,meal-box' && mainOrder.join() === 'today-box,more-box,ac-box,bday-box', 'with photos: album top right, afterschool and birthday under the notices', order.join() + ' | ' + mainOrder.join());
    ok(await p.locator('#sched-box, #sched').count() === 0 && !/학사일정/.test(await p.locator('#widget').innerText()), 'no school schedule panel (only the header D-days)');
    // 앨범: 오른쪽 위 판을 채우고, 그 안 가운데에 사진 비율 그대로 액자 (포스터가 없으면 사진 한 장)
    const fr = await p.evaluate(() => {
      const row = document.querySelector('#frames'), f = row.firstElementChild, A = document.querySelector('#album').getBoundingClientRect(), r = f.getBoundingClientRect();
      const img = f.querySelector('img').getBoundingClientRect(), N = document.querySelector('.zone-notice').getBoundingClientRect();
      return { shown: !row.hidden && row.children.length === 1 && f.tagName === 'FIGURE', fill: document.querySelector('#album').classList.contains('fill'), inside: r.left >= A.left && r.right <= A.right + .5 && r.top >= A.top && r.bottom <= A.bottom + .5,
        centred: Math.abs((r.left + r.right) / 2 - (A.left + A.right) / 2) < 2, top: Math.abs(A.top - N.top), ratio: img.width / img.height, big: r.width / document.querySelector('.board').clientWidth };
    });
    ok(fr.shown && fr.fill && fr.inside && fr.centred && fr.top < 2 && Math.abs(fr.ratio - 4 / 3) < .03 && fr.big > .12, 'album: framed photo top right', JSON.stringify(fr));
    const geo = await p.evaluate(() => { const n = document.querySelector('#col-main').getBoundingClientRect(), s = document.querySelector('#col-side').getBoundingClientRect(), b = document.querySelector('#bday-box').getBoundingClientRect(), m = document.querySelector('#meal-box').getBoundingClientRect(), bd = document.querySelector('.board').clientWidth; return { ratio: n.width / s.width, side: s.width / bd, bdayH: b.height / bd * 100, mealH: m.height / bd * 100, sameBottom: Math.abs(n.bottom - s.bottom) }; });
    ok(geo.ratio > 1.65 && geo.ratio < 2 && geo.sameBottom < 2, 'notices wider than the right column (about 1.8 : 1)', JSON.stringify(geo));
    ok(geo.bdayH < 9, 'birthday panel is compact', JSON.stringify(geo));
    const todayLine = await p.evaluate(() => { const e = document.querySelector('#bday-today'); return e.hidden ? null : e.getClientRects().length && Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)); });
    ok(todayLine === null || todayLine === 1, 'birthday greeting on one line', String(todayLine));
    await st(p, 'notmr', false);
    await fits(p, 'normal');
    await shot('normal');

    // 수업 중: 가림, 가운데 버튼
    await sim(p, 'class');
    ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show'), 'hidden in class');
    ok(await vis(p, '#dock'), 'favourite apps stay during class');
    // 누르는 것은 모두 아래쪽에 (칠판이 커서 위쪽은 손이 닿기 어렵다)
    const low = async s => { const r = await p.locator(s).boundingBox(), bd = await p.locator('.board').boundingBox(); return { mid: Math.abs(r.x + r.width / 2 - (bd.x + bd.width / 2)), y: (r.y + r.height / 2 - bd.y) / bd.height }; };
    const sb = await low('#btn-show'), dk = await p.locator('#dock').boundingBox(), sbb = await p.locator('#btn-show').boundingBox();
    ok(sb.mid < 2 && sb.y > .8 && sbb.y + sbb.height <= dk.y, 'show button: bottom centre, just above the apps', JSON.stringify([sb, sbb, dk]));
    await p.click('#btn-show');
    ok(await vis(p, '#widget') && await vis(p, '#btn-hide') && await txt(p, '#time') === '10:50', 'shown again');
    const hb = await low('#btn-hide');
    ok(hb.y > .9, 'hide-again button sits in the bottom row', JSON.stringify(hb));
    await fits(p, 'class shown');
    await p.click('#btn-hide');
    ok(!(await vis(p, '#widget')), 'hidden again');
    await sec(p, 'hide', false);
    ok(await vis(p, '#widget') && !(await vis(p, '#btn-show')) && !(await vis(p, '#btn-hide')), 'hide switched off');
    await sec(p, 'hide', true);

    // 청소 시간
    await sim(p, 'clean');
    ok(await txt(p, '#time') === '16:11' && await vis(p, '#view-clean') && !(await vis(p, '#bottom')), 'clean view at 16:11');
    ok(await txt(p, '#view-tag') === '청소 시간' && await p.locator('#zones div').count() === 6, 'clean tag, 6 zones');
    await fits(p, 'clean');
    await shot('clean');
    ok(await txt(p, '#btn-swap') === '평소 화면 보기', 'swap label');
    const swb = await p.locator('#btn-swap').boundingBox(), bdb = await p.locator('.board').boundingBox();
    ok((swb.y + swb.height / 2 - bdb.y) / bdb.height > .9 && swb.x - bdb.x < bdb.width * .3, 'swap button sits at the bottom left', JSON.stringify([swb, bdb]));
    await p.click('#btn-swap');
    ok(await vis(p, '#view-normal') && await vis(p, '#bottom') && await txt(p, '#btn-swap') === '청소 구역 보기' && !(await vis(p, '#view-tag')), 'swap to normal');
    await p.click('#btn-swap');
    ok(await vis(p, '#view-clean'), 'swap back');
    await sec(p, 'clean', false);
    ok(await vis(p, '#view-normal') && !(await vis(p, '#btn-swap')), 'clean switched off');
    await sec(p, 'clean', true);

    // 종례: 오늘 공지(오늘 일정이었던 공지는 뺀다) + 내일 공지(금요일에는 다음 주) + 다음 등교일 시간표. 아래 줄은 내일 공지 판에 든다
    await sim(p, 'closing');
    const friday = await p.evaluate(() => new Date().getDay() === 5);
    ok(await txt(p, '#time') === '16:20' && await vis(p, '#view-closing') && await txt(p, '#view-tag') === '종례', 'closing view at 16:20');
    ok(await txt(p, '#closing-main-box .zone-title') === '공지' && await p.locator('#closing-rows li').count() === 3 && !/진로 특강|체육복/.test(await txt(p, '#closing-rows')),
      "closing: notices still up, without today's finished event and without tomorrow's (titled 공지)", await txt(p, '#closing-rows'));
    ok(await vis(p, '#closing-next-box') && await txt(p, '#closing-next-label') === (friday ? '다음 주 공지' : '내일 공지') && /체육복 챙겨 오기/.test(await txt(p, '#closing-next')) && /아침 방송 조회/.test(await txt(p, '#closing-next')),
      'closing: tomorrow (next week on Friday) gets its own panel', await txt(p, '#closing-next'));
    const nextWhen = await p.evaluate(() => [...document.querySelectorAll('#closing-next li')].map(li => (li.querySelector('.when') || { textContent: '' }).textContent));
    ok(friday ? nextWhen.every(w => /^[월화수목금]요일/.test(w)) : nextWhen.every(w => !w.startsWith('내일')), 'closing: rows in the tomorrow panel drop the word 내일 (the title says it)', JSON.stringify(nextWhen));
    const titles = await p.evaluate(() => { const f = s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize), c = s => getComputedStyle(document.querySelector(s)).color;
      return { big: f('#closing-main-box .zone-title') > f('#closing-tt-label') * 1.2, apart: c('#closing-main-box .zone-title') !== c('#closing-next-label') }; });
    ok(titles.big && titles.apart, 'closing: the two notice panels have large titles in different colours', JSON.stringify(titles));
    ok(await p.locator('#due').count() === 0, 'no "due" list');
    ok(!(await vis(p, '#bottom')), 'closing: perfs and letters go to the tomorrow panel, so the bottom strips step aside');
    ok(/ 시간표$/.test(await txt(p, '#closing-tt-label')) && await p.locator('#closing-tt li').count() === 7, 'tomorrow timetable');
    await fits(p, 'closing');
    await shot('closing');
    await p.click('#btn-swap');
    ok(await vis(p, '#view-normal') && await txt(p, '#btn-swap') === '종례 화면 보기', 'closing → normal');
    await p.click('#btn-swap');
    await sec(p, 'tt', false);
    ok(!(await vis(p, '#closing-tt-box')), 'tomorrow timetable off');
    await fits(p, 'closing, no timetable');
    await sec(p, 'tt', true);
    await sec(p, 'closing', false);
    ok(await vis(p, '#view-normal'), 'closing switched off');
    await sec(p, 'closing', true);

    // 조회: 1교시 전에는 오늘 공지(오늘 일정 포함) + 내일 공지 + 오늘 시간표(바뀐 수업 표시)
    await sim(p, 'morning');
    ok(await txt(p, '#time') === '08:20' && await vis(p, '#view-closing') && await txt(p, '#view-tag') === '조회' && await txt(p, '#btn-swap') === '평소 화면 보기', 'morning view at 08:20');
    const mrows = await p.evaluate(() => [...document.querySelectorAll('#closing-rows li')].map(li => li.innerText.replace(/\s+/g, ' ')));
    ok(await txt(p, '#closing-main-box .zone-title') === '공지' && mrows.length === 4 && mrows.some(t => /^오늘 3교시\s*진로 특강/.test(t)) && !mrows.some(t => /체육복/.test(t)),
      "morning: notices with today's event marked 오늘", JSON.stringify(mrows));
    ok(await vis(p, '#closing-next-box') && /체육복 챙겨 오기/.test(await txt(p, '#closing-next')), 'morning: the tomorrow panel too');
    ok(await txt(p, '#closing-tt-label') === '오늘 시간표' && await p.locator('#closing-tt li').count() === 7 && (await txt(p, '#closing-tt li:nth-child(5)')).replace(/\s+/g, ' ') === '5교시 음악 바뀜', "morning: today's timetable with the changed lesson", await txt(p, '#closing-tt li:nth-child(5)'));
    await fits(p, 'morning');
    await shot('morning');
    await p.click('#btn-swap');
    ok(await vis(p, '#view-normal') && await txt(p, '#btn-swap') === '조회 화면 보기', 'morning → normal');
    await p.click('#btn-swap');
    await sec(p, 'morning', false);
    ok(await vis(p, '#view-normal'), 'morning switched off');
    await sec(p, 'morning', true);
    await sim(p, 'break');
    ok(await vis(p, '#view-normal'), 'after the first period begins: the normal view');
    await sim(p, 'closing');

    // 단축수업
    await st(p, 'short');
    ok(await txt(p, '#time') === '15:20' && await txt(p, '#day-tag') === '단축수업', 'short: closing at 15:20', await txt(p, '#time'));
    await sim(p, 'clean');
    ok(await txt(p, '#time') === '15:11' && await vis(p, '#view-clean'), 'short: clean at 15:11');
    await fits(p, 'short clean, widest head');
    await p.click('#btn-swap');
    await fits(p, 'short, swapped, widest head');
    await p.click('#btn-swap');
    await sim(p, 'break');
    ok(await txt(p, '#time') === '10:15', 'short: break 10:15', await txt(p, '#time'));
    ok(await txt(p, '#tt li:nth-child(5)') === '5교시 바뀜 음악 12:50', 'short: start times', await txt(p, '#tt li:nth-child(5)'));
    await fits(p, 'short normal');
    await shot('short');
    await sim(p, 'class');
    ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show'), 'short: hidden in class');
    await st(p, 'short', false);

    // 모의고사 날
    await st(p, 'mock');
    await sim(p, 'break');
    ok(await txt(p, '#mock-clock') === '10:25' && await vis(p, '#view-mock') && !(await vis(p, '#bottom')), 'mock view at 10:25', await txt(p, '#mock-clock'));
    ok(!(await vis(p, '#time')) && await vis(p, '#date'), 'mock: small header clock is gone, date stays');
    ok(await txt(p, '#day-tag') === '모의고사' && !(await vis(p, '#view-tag')), 'mock tag');
    ok(await txt(p, '.mock-now') === '10:25 다음 2교시 수학 10:30에 시작, 5분 뒤', 'mock: next', await txt(p, '.mock-now'));
    ok(await p.locator('#mock-list li').count() === 6 && await p.locator('#mock-list li.past').count() === 1 && await p.locator('#mock-list li.now').count() === 0, 'mock list');
    await fits(p, 'mock break');
    await sim(p, 'class');
    ok(await vis(p, '#widget') && !(await vis(p, '#btn-show')), 'mock: not hidden during the exam');
    ok(await txt(p, '.mock-now') === '10:40 지금 2교시 수학 12:10까지, 1시간 30분 남음', 'mock: now', await txt(p, '.mock-now'));
    const mc = await p.evaluate(() => {
      const z = document.querySelector('.mock-now').getBoundingClientRect(), mid = z.left + z.width / 2, bd = document.querySelector('.board').clientWidth;
      const box = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
      const off = ['#mock-clock', '.mock-what', '#mock-when'].map(q => { const r = box(document.querySelector(q)); return Math.round(Math.abs((r.left + r.right) / 2 - mid)); });
      const size = q => parseFloat(getComputedStyle(document.querySelector(q)).fontSize);
      const all = [...document.querySelectorAll('#widget *')].filter(e => e.getClientRects().length && e.id !== 'mock-clock').map(e => parseFloat(getComputedStyle(e).fontSize));
      const c = box(document.querySelector('#mock-clock')), w = box(document.querySelector('.mock-what'));
      return { off, clock: size('#mock-clock') / bd * 100, biggestOther: Math.max(...all) / bd * 100, clockAbove: c.bottom <= w.top + 1, vmid: Math.round(Math.abs((c.top + box(document.querySelector('#mock-when')).bottom) / 2 - (z.top + z.height / 2))) };
    });
    ok(mc.off.every(d => d <= 2), 'mock: clock, period and remaining time are centred', JSON.stringify(mc));
    ok(mc.clock > 10 && mc.clock > mc.biggestOther * 2 && mc.clockAbove, 'mock: clock is by far the biggest thing on the screen', JSON.stringify(mc));
    ok(mc.vmid <= 12, 'mock: the group sits in the middle of its panel', JSON.stringify(mc));
    ok(await txt(p, '#mock-list li.now') === '2교시 수학 10:30 ~ 12:10', 'mock: now row', await txt(p, '#mock-list li.now'));
    const mb = await p.evaluate(() => { const c = getComputedStyle(document.querySelector('#mock-list li.now')), z = document.querySelector('#mock-list').closest('.zone').getBoundingClientRect(), r = document.querySelector('#mock-list li.now').getBoundingClientRect(); return { color: c.borderTopColor, inside: r.left >= z.left - 1 && r.right <= z.right + 1 }; });
    ok(mb.color !== 'rgba(0, 0, 0, 0)' && mb.inside, 'mock: now row has a border inside its panel', JSON.stringify(mb));
    await fits(p, 'mock exam');
    await shot('mock');
    ok(await p.locator('.tally-cell').count() === 3 && (await p.locator('.tally-cell .zone-title').allInnerTexts()).join() === '재적,응시,결시', 'mock: 재적, 응시, 결시 boxes');
    ok(await p.locator('.tally-clear:visible').count() === 0, 'mock: nothing written yet');
    await p.locator('.tally-cell[data-key=present] canvas').scrollIntoViewIfNeeded(); // 좁은 화면에서는 위쪽 조작 줄이 길어져 칸이 화면 아래로 밀린다
    const cv = await p.locator('.tally-cell[data-key=present] canvas').boundingBox();
    await p.mouse.move(cv.x + cv.width * .3, cv.y + cv.height * .4); await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(cv.x + cv.width * (.3 + i * .04), cv.y + cv.height * (.4 + i * .04));
    await p.mouse.up();
    const ink = await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.tally')));
    ok(ink && ink.ink.present && ink.ink.present.length === 1 && ink.ink.present[0].length >= 10 && !(ink.ink.total || []).length, 'mock: pen stroke stored', JSON.stringify(ink).slice(0, 120));
    const painted = await p.evaluate(() => { const c = document.querySelector('.tally-cell[data-key=present] canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
    ok(painted > 50, 'mock: stroke drawn on the box', String(painted));
    ok(await vis(p, '.tally-cell[data-key=present] .tally-clear') && !(await vis(p, '.tally-cell[data-key=total] .tally-clear')), 'mock: clear button only on the written box');
    await fits(p, 'mock with tally');
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await st(p, 'mock'); await sim(p, 'class');
    ok(await vis(p, '.tally-cell[data-key=present] .tally-clear'), 'mock: writing survives a reload');
    await p.click('.tally-cell[data-key=present] .tally-clear');
    ok(await p.locator('.tally-clear:visible').count() === 0 && (await p.evaluate(() => JSON.parse(localStorage.getItem('classboard.tally')).ink.present.length)) === 0, 'mock: clear');
    ok(await vis(p, '#dock'), 'mock: favourite apps still at the bottom');
    await p.click('#btn-swap');
    ok(await vis(p, '#view-normal') && await txt(p, '#btn-swap') === '모의고사 화면 보기' && await txt(p, '#time') === '10:40', 'mock → normal (header clock back)');
    ok(await p.locator('#tt li').count() === 5 && await txt(p, '#tt li:nth-child(1)') === '1교시 국어 08:40' && await txt(p, '#tt li:nth-child(5)') === '탐구 15:35', 'mock timetable row', await txt(p, '#tt'));
    await fits(p, 'mock, normal view');
    await shot('mock-normal');
    await p.click('#btn-swap');
    ok(await vis(p, '#view-mock') && !(await vis(p, '#time')), 'back to mock');
    await sim(p, 'clean');
    ok(await txt(p, '#time') === '16:41' && await vis(p, '#view-clean'), 'mock day: cleaning after the last exam', await txt(p, '#time'));
    await sim(p, 'closing');
    ok(await txt(p, '#time') === '16:50' && await vis(p, '#view-closing'), 'mock day: closing');
    await fits(p, 'mock day closing');
    await st(p, 'mock', false);
    await sim(p, 'break');
    ok(await vis(p, '#view-normal') && !(await vis(p, '#day-tag')) && await p.locator('#tt li').count() === 7, 'mock off');

    // 앨범 칸을 끄면 원래 배치로: 방과후 휴강·생일이 오른쪽 위로 돌아간다 (앨범 칸이 서도록 내일 공지가 없는 날로 본다)
    await st(p, 'notmr', true);
    ok(await vis(p, '#album'), 'no tomorrow notices: the album stands');
    await sec(p, 'photo', false);
    ok(!(await vis(p, '#album')) && (await p.evaluate(() => [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id).join())) === 'ac-box,bday-box,meal-box'
      && await p.locator('#col-main > .zone').count() === 3 && await p.locator('#meal-box.fill').count() === 1, 'photo off → original layout');
    await fits(p, 'no photo');
    await sec(p, 'photo', true);
    ok(await vis(p, '#album') && await p.locator('#col-main #bday-box').count() === 1, 'photo on → album again');

    // 세로 사진: 앨범 칸은 그대로 오른쪽 위에 있고, 사진은 제 비율대로 칸 높이에 맞춰 걸린다
    await st(p, 'tallphoto');
    const tall = await p.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const a = r('#album'), f = r('#frames > *'), img = document.querySelector('#frames img');
      return {
        order: [...document.querySelector('#view-normal .cols').children].filter(e => !e.hidden).map(e => e.id).join(),
        side: [...document.querySelectorAll('#col-side > .zone')].filter(z => !z.hidden).map(z => z.id).join(), n: document.querySelectorAll('#frames > *').length,
        inside: f.left >= a.left && f.right <= a.right + 1 && f.top >= a.top && f.bottom <= a.bottom + 1,
        ratio: f.height / f.width, natural: img.naturalHeight / img.naturalWidth, scls: document.querySelector('#col-side').className,
      };
    });
    ok(tall.order === 'col-main,col-side' && tall.side === 'album,meal-box' && tall.n === 1 && tall.inside && tall.ratio > 1.15 && tall.natural > 1.15 && !/narrow/.test(tall.scls),
      'portrait photo: the same album box at the top right, the frame keeps its shape', JSON.stringify(tall));
    await fits(p, 'portrait photo');
    await shot('portrait-photo');
    await st(p, 'tallphoto', false);
    ok(await p.locator('#col-side > #album').count() === 1 && await p.locator('#col-main #bday-box').count() === 1 && (await p.locator('#album').getAttribute('style') || '') === '', 'landscape photo again: nothing moved');

    await st(p, 'notmr', false);
    // 칸 켜고 끄기 (사진 없는 배치에서)
    await st(p, 'nophoto');
    ok(!(await vis(p, '#album')) && await p.locator('#col-side #ac-box').count() === 1, 'no photos → original layout');
    const rowsW = () => p.locator('#rows').evaluate(e => e.getBoundingClientRect().width);
    const w0 = await rowsW();
    await sec(p, 'tt', false);
    ok(!(await vis(p, '#tt')), 'timetable off');
    await fits(p, 'no timetable');
    await sec(p, 'tt', true);
    await sec(p, 'meal', false);
    ok(!(await vis(p, '#meal-box')) && Math.abs(await rowsW() - w0) < 2, 'meal off → right column stays');
    ok(await p.locator('#bday-box.fill').count() === 1, 'meal off → the panel above fills the height');
    await fits(p, 'no meal');
    await sec(p, 'ac', false);
    ok(!(await vis(p, '#ac-box')) && await vis(p, '#bday-box'), 'ac off, birthday stays');
    const lab = await p.evaluate(() => Math.abs(document.querySelector('#bday-box').getBoundingClientRect().top - document.querySelector('.zone-notice').getBoundingClientRect().top));
    ok(lab < 3, 'birthday moves to the top of its column', String(lab));
    await sec(p, 'bday', false);
    ok(!(await vis(p, '#col-side')) && await rowsW() > w0 + 20, 'side column hidden → notices wider');
    await sec(p, 'dday', false);
    ok(!(await vis(p, '#ddays')), 'dday off');
    await sec(p, 'perf', false);
    ok(!(await vis(p, '#perf-box')) && !(await vis(p, '#btn-add-empty')), 'perf off (no register button)');
    await sec(p, 'letter', false);
    ok(!(await vis(p, '#letter-box')) && !(await vis(p, '#bottom')), 'letter off, bottom zone gone');
    await fits(p, 'only notices + timetable');
    for (const k of ['meal', 'ac', 'bday', 'dday', 'perf', 'letter']) await sec(p, k, true);
    await st(p, 'nophoto', false);
    ok(await vis(p, '#meal-box') && await vis(p, '#col-side') && await vis(p, '#perf-box'), 'all back on');

    // 상황 체크 상자
    await st(p, 'noac');
    ok(!(await vis(p, '#ac-box')) && await vis(p, '#bday-box'), 'no afterschool cancellations → panel gone');
    await st(p, 'noac', false);
    await st(p, 'acall');
    ok(await txt(p, '#ac-text') === '오늘은 수학 심화만 수업합니다' && await txt(p, '#ac-keep') === '다른 강좌는 모두 휴강입니다', 'all cancelled, what still runs comes first', await txt(p, '#ac-box'));
    ok(!(await txt(p, '#ac-text')).includes('모두 휴강') && await p.$eval('#ac-text .ac-run', e => getComputedStyle(e).color) !== await p.$eval('#ac-text', e => getComputedStyle(e).color), 'the running course stands out; the headline does not say all are cancelled');
    await fits(p, 'afterschool all cancelled');
    await shot('ac-all');
    await st(p, 'acall', false);
    ok(await txt(p, '#ac-text') === '영어 회화', 'back to one cancellation');
    await st(p, 'nobday');
    ok(!(await vis(p, '#bday-box')), 'no birthday');
    await st(p, 'nobday', false);
    await st(p, 'noletter');
    ok(!(await vis(p, '#letter-box')), 'no letters');
    await st(p, 'noletter', false);

    // 수행평가 등록
    await st(p, 'noperf');
    ok(!(await vis(p, '#perf-box')) && await vis(p, '#btn-add-empty'), 'no perf → empty register button');
    await fits(p, 'no perf');
    await p.click('#btn-add-empty');
    await p.click('#form button[type=submit]');
    ok(await txt(p, '#form-msg') === '과목을 써 주세요.', 'form needs subject');
    await p.fill('#f-subj', '음악'); await p.fill('#f-text', '가창 평가');
    await p.click('#form button[type=submit]');
    ok(await txt(p, '#form-msg') === '날짜를 골라 주세요.', 'form needs date');
    await p.keyboard.press('Escape');
    ok(!(await vis(p, '#form')), 'escape closes form');
    await addPerf(p, '음악', '가창 평가', 2);
    ok(!(await vis(p, '#form')) && (await txt(p, '#perf')).includes('가창 평가') && !(await p.locator('#chk-noperf').isChecked()), 'registered');
    // 교시: 고르면 내용 앞에 "3교시 "가 붙고, 같은 날은 교시 차례로(교시가 없는 것은 그 뒤에) 놓인다
    {
      const add = async (subj, text, period) => {
        await p.click('#btn-add');
        const start = await p.inputValue('#f-period');
        await p.fill('#f-subj', subj); await p.fill('#f-text', text); await p.selectOption('#f-period', period);
        const d = new Date(await p.evaluate(() => Date.now())); d.setDate(d.getDate() + 2);
        await p.fill('#f-date', `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
        await p.click('#form button[type=submit]');
        return start;
      };
      await p.click('#btn-add');
      ok((await p.locator('#f-period option').allInnerTexts()).join() === '교시 없음,1교시,2교시,3교시,4교시,5교시,6교시,7교시' && await p.inputValue('#f-period') === '', 'the form offers the period, none by default');
      const pb = await p.locator('#f-period').boundingBox(), tb = await p.locator('#f-text').boundingBox();
      ok(Math.abs(pb.width - tb.width) < 1 && Math.abs(pb.height - tb.height) < 6, 'the period box looks like the other fields', JSON.stringify([pb, tb]));
      await p.keyboard.press('Escape');
      await add('체육', '줄넘기', '5');
      ok(await add('미술', '', '2') === '', 'the period goes back to none for the next entry');
      const rows = (await p.locator('#perf li .what').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
      ok(rows.join('|') === '미술 2교시|체육 5교시 줄넘기|음악 가창 평가', 'the period is written before the text; the day is ordered by period, entries without one last', rows.join('|'));
      await fits(p, 'perfs with periods');
    }
    await st(p, 'noperf'); await st(p, 'noperf', false);
    ok(await p.locator('#perf li').count() === 3, 'sample perfs restored');
    // 일정이 많을 때: 전부 보이고, 화면도 넘치지 않는지 (수행평가 8개 = 4줄)
    const more = [['수학', '단원 평가'], ['한국사', '발표'], ['체육', '줄넘기'], ['미술', '소묘'], ['음악', '가창 평가']];
    for (let k = 0; k < more.length; k++) await addPerf(p, more[k][0], more[k][1], 3 + k);
    ok(await p.locator('#perf li').count() === 8, '8 perfs all shown');
    await fits(p, 'normal, 8 perfs');
    ok(!(await vis(p, '#album')) && await p.locator('#col-side #bday-box').count() === 1, 'too little room for notices → album folds, original layout');
    await shot('many');
    await sim(p, 'closing');
    await fits(p, 'closing, 8 perfs');
    await shot('many-closing');
    await sim(p, 'break');

    // 긴급 띠
    await sim(p, 'class');
    await p.click('#btn-urgent');
    ok(await vis(p, '#banner') && !(await vis(p, '#widget')), 'banner over hidden board');
    await p.click('#btn-close');
    ok(!(await vis(p, '#banner')), 'banner closed');

    ok(errs.length === 0, 'no page errors', JSON.stringify(errs));
    await p.close();
  }

  // 테마: 날짜에 따라 저절로 바뀌는지, 골라 보면 그대로인지, 장식이 글과 누름을 막지 않는지
  console.log('[themes]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const look = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement), foot = document.querySelector('#deco-foot');
      return { panel: cs.getPropertyValue('--panel').trim(), bulbs: document.querySelectorAll('#deco svg:not([data-live]) g').length, tree: !foot.hidden && foot.querySelectorAll('svg').length === 1 && !foot.querySelector('.pat'), eraser: !foot.hidden && !!foot.querySelector('.pat') };
    });
    // 본문 글자와 판의 밝기 대비 (WCAG)
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink') };
    });
    const CHALK = '#32413a', XMAS = '#24342f', NEWYEAR = '#2c2536';
    const PANEL = { chalk: CHALK, xmas: XMAS, newyear: NEWYEAR };
    // 장식이 맞는지: 크리스마스는 전구 스무 개 넘게와 전나무, 새해는 방패연 하나와 복주머니, 칠판은 머리줄에 아무것도 없고 구석에는 제 칠판지우개뿐이다
    const hung = (want, l) => want === 'xmas' ? l.bulbs > 20 && l.tree : want === 'newyear' ? l.bulbs === 1 && l.tree : l.bulbs === 0 && !l.tree && l.eraser;
    for (const [y, m, d, want] of [[2026, 11, 17, 'chalk'], [2026, 11, 18, 'xmas'], [2026, 11, 25, 'xmas'], [2026, 11, 26, 'newyear'], [2026, 11, 31, 'newyear'], [2027, 0, 1, 'newyear'], [2027, 0, 3, 'newyear'], [2027, 0, 4, 'chalk'], [2027, 0, 20, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(y, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const l = await look(p);
      ok(await theme(p) === want && l.panel === PANEL[want] && hung(want, l), `${m + 1}/${d}: ${want}`, JSON.stringify([await theme(p), l]));
      if (want !== 'chalk') {
        await fits(p, `${m + 1}/${d} ${want}`);
        await p.selectOption('#theme-pick', 'chalk');
        const c = await look(p);
        ok(await theme(p) === 'chalk' && c.panel === CHALK && c.bulbs === 0 && !c.tree && c.eraser, `${m + 1}/${d}: picking 칠판 turns the season theme off`, JSON.stringify(c));
        await p.selectOption('#theme-pick', '');
        ok(await theme(p) === want, `${m + 1}/${d}: 자동 follows the date again`);
      }
      ok(errs.length === 0, `${m + 1}/${d}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      ok(await theme(p) === 'chalk' && (await look(p)).bulbs === 0, `[${width}] 12/10: chalk, nothing hung`);
      await p.selectOption('#theme-pick', 'xmas');
      const l = await look(p), c = await contrast(p);
      ok(await theme(p) === 'xmas' && l.panel === XMAS && l.bulbs > 20 && l.tree, `[${width}] picked xmas`, JSON.stringify(l));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.now >= 7 && c.urgent >= 7 && c.ink >= base.ink && c.sub >= base.sub, `[${width}] xmas text contrast is no lower than chalk`, JSON.stringify([c, base]));
      ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] xmas: nothing moves`);
      await fits(p, 'xmas break');
      // 깊게 늘어진 곳(가장 낮은 전구)은 머리줄의 글자가 없는 가운데 빈 곳에 있다
      const gap = () => p.evaluate(() => {
        const head = document.querySelector('#head'), end = head.querySelector('.head-end');
        const seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
        const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
        const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
        const low = [...document.querySelectorAll('#deco svg g path')].map(e => e.getBoundingClientRect()).sort((a, c) => c.bottom - a.bottom)[0];
        return { left, right, x: low.left + low.width / 2, room: right - left, board: document.querySelector('.board').clientWidth };
      });
      let g = await gap();
      ok(g.room < g.board * .12 || (g.x > g.left && g.x < g.right), `[${width}] xmas: the deep swag hangs in the free gap`, JSON.stringify(g));
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-xmas.png` });
      await st(p, 'mock');
      await fits(p, 'xmas mock');
      ok(await vis(p, '#view-mock') && (await look(p)).bulbs > 20, `[${width}] xmas mock day`);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-xmas-mock.png` });
      await st(p, 'mock', false);
      await sim(p, 'clean');
      await fits(p, 'xmas clean');
      await sim(p, 'closing');
      await fits(p, 'xmas closing');
      g = await gap();
      ok(g.room < g.board * .12 || (g.x > g.left && g.x < g.right), `[${width}] xmas closing: the deep swag moved with the header`, JSON.stringify(g));
      // 전구 줄 아래의 버튼이 그대로 눌린다
      await p.click('#btn-swap');
      ok(await vis(p, '#view-normal'), `[${width}] xmas: a header button under the lights still works`);
      await p.click('#btn-swap');
      // 수업 중: 알림판과 함께 장식도 가려진다
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'xmas', `[${width}] xmas class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco') && (await look(p)).bulbs > 20, `[${width}] xmas: shown again with the board`);
      await sim(p, 'break');
      await p.click('#btn-urgent');
      const over = await p.evaluate(() => { const r = document.querySelector('#banner').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 3); return !!e.closest('#banner'); });
      ok(await vis(p, '#banner') && over, `[${width}] xmas: the urgent banner covers the lights`);
      await p.click('#btn-close');
      await p.selectOption('#theme-pick', 'chalk');
      ok(await theme(p) === 'chalk' && (await look(p)).bulbs === 0 && (await look(p)).panel === CHALK, `[${width}] back to chalk`);
      ok(errs.length === 0, `[${width}] themes: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }

  // 새해: 방패연은 머리줄의 빈 곳에, 색동띠는 머리줄과 판 사이에(판 제목 위의 끝동은 없다). 글과 누름을 막지 않는다
  console.log('[new year theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bg: lum('--bg') };
    });
    // 색동 장식이 놓인 자리: 머리줄 아래 띠(::after), 판의 끝동(없어야 한다), 지금 교시 칸, 연
    const saekdong = p => p.evaluate(() => {
      const head = document.querySelector('#head'), hr = head.getBoundingClientRect(), a = getComputedStyle(head, '::after');
      const u = document.querySelector('.board').clientWidth / 100;
      const band = { top: hr.bottom - parseFloat(a.bottom) - parseFloat(a.height), bottom: hr.bottom - parseFloat(a.bottom), grad: a.backgroundImage.startsWith('repeating-linear-gradient') };
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && getComputedStyle(z).display !== 'none' && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const cuffs = zones.filter(z => getComputedStyle(z).backgroundImage.startsWith('linear-gradient')).length;
      const now = document.querySelector('.tt .now');
      const kite = document.querySelector('#deco svg:not([data-live]) g');
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const k = kite && kite.getBoundingClientRect();
      return { band, top, u, zones: zones.length, cuffs, now: now ? getComputedStyle(now).backgroundImage.startsWith('linear-gradient') : null,
        kite: k ? { l: k.left, r: k.right, b: k.bottom } : null, left, right, headBottom: hr.bottom };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      await p.selectOption('#theme-pick', 'newyear');
      const c = await contrast(p);
      ok(await theme(p) === 'newyear' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#2c2536', `[${width}] picked newyear`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] newyear: text contrast`, JSON.stringify([c, base]));
      ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] newyear: nothing moves`);
      await fits(p, 'newyear break');
      let k = await saekdong(p);
      ok(k.band.grad && k.band.top > k.headBottom - 1 && k.band.bottom <= k.top + 1, `[${width}] newyear: the 색동 band sits between the header and the boards`, JSON.stringify(k.band) + ' top ' + k.top);
      ok(k.cuffs === 0 && k.zones >= 5 && k.now === true, `[${width}] newyear: no 끝동 over the board titles, the period now has its 색동`, JSON.stringify(k));
      ok(!k.kite || (k.kite.l >= k.left - 1 && k.kite.r <= k.right + 1 && k.kite.b <= k.band.top + 1), `[${width}] newyear: the kite stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || !!k.kite, `[${width}] newyear: a wide board has room for the kite`);
      ok(await vis(p, '#deco-foot') && await p.locator('#deco-foot svg').count() === 1, `[${width}] newyear: the lucky pouch in the corner`);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-newyear.png` });
      await st(p, 'mock');
      await fits(p, 'newyear mock');
      k = await saekdong(p);
      ok(await vis(p, '#view-mock') && k.cuffs === 0 && k.band.bottom <= k.top + 1, `[${width}] newyear mock day: 색동 band kept, nothing covered`, JSON.stringify(k));
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-newyear-mock.png` });
      await st(p, 'mock', false);
      await sim(p, 'clean');
      await fits(p, 'newyear clean');
      await sim(p, 'closing');
      await fits(p, 'newyear closing');
      k = await saekdong(p);
      ok(k.band.bottom <= k.top + 1 && (!k.kite || (k.kite.l >= k.left - 1 && k.kite.r <= k.right + 1)), `[${width}] newyear closing: band and kite moved with the header`, JSON.stringify(k));
      await p.click('#btn-swap');
      ok(await vis(p, '#view-normal'), `[${width}] newyear: a bottom button still works`);
      await p.click('#btn-swap');
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] newyear class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] newyear: shown again with the board`);
      await sim(p, 'break');
      await p.click('#btn-urgent');
      const over = await p.evaluate(() => { const r = document.querySelector('#banner').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 3); return !!e.closest('#banner'); });
      ok(await vis(p, '#banner') && over, `[${width}] newyear: the urgent banner covers the kite`);
      await p.click('#btn-close');
      await p.selectOption('#theme-pick', 'chalk');
      k = await saekdong(p);
      ok(await theme(p) === 'chalk' && !k.band.grad && k.cuffs === 0 && k.now === false && !k.kite, `[${width}] back to chalk: no 색동 left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] newyear: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }

  // 졸업: 금박 테두리는 칠판 가장자리에만, 졸업장은 머리줄의 빈 곳에, 꽃다발은 아래 구석에. 판 안에는 아무것도 두지 않는다
  console.log('[graduation theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bg: lum('--bg') };
    });
    // 졸업장(머리줄)과 꽃다발(아래 구석), 금박 테두리가 놓인 자리
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const g = document.querySelector('#deco svg:not([data-live]) g'), d = g && g.getBoundingClientRect();
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect();
      const frame = getComputedStyle(document.querySelector('.board'), '::before');
      const dock = document.querySelector('#dock').getBoundingClientRect();
      return { left, right, top, dip: d ? { l: d.left, r: d.right, b: d.bottom, t: d.top } : null, foot: !foot.hidden, footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { r: board.right, b: board.bottom, w: board.width },
        frame: frame.borderTopStyle === 'solid' && frame.backgroundImage.includes('svg'), inside: zones.filter(z => getComputedStyle(z).backgroundImage !== 'none').length };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      ok(await theme(p) === 'chalk', `[${width}] 12/10: no 졸업식 in the example data, so chalk`);
      await p.selectOption('#theme-pick', 'grad');
      const c = await contrast(p);
      ok(await theme(p) === 'grad' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#2d1f25', `[${width}] picked grad`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] grad: text contrast`, JSON.stringify([c, base]));
      ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] grad: nothing moves`);
      await fits(p, 'grad break');
      let k = await parts(p);
      ok(k.frame && k.inside === 0, `[${width}] grad: the gold frame is on the board edge, nothing drawn inside the panels`, JSON.stringify(k));
      ok(!k.dip || (k.dip.l >= k.left - 1 && k.dip.r <= k.right + 1 && k.dip.b <= k.top + 1), `[${width}] grad: the diploma stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || !!k.dip, `[${width}] grad: a wide board has room for the diploma`);
      ok(k.foot && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] grad: the bouquet in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-grad.png` });
      await st(p, 'mock');
      await fits(p, 'grad mock');
      k = await parts(p);
      ok(await vis(p, '#view-mock') && (!k.dip || k.dip.b <= k.top + 1), `[${width}] grad mock day: diploma kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      await sim(p, 'clean');
      await fits(p, 'grad clean');
      await sim(p, 'closing');
      await fits(p, 'grad closing');
      k = await parts(p);
      ok(!k.dip || (k.dip.l >= k.left - 1 && k.dip.r <= k.right + 1), `[${width}] grad closing: the diploma moved with the header`, JSON.stringify(k));
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] grad class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] grad: shown again with the board`);
      await sim(p, 'break');
      await p.click('#btn-urgent');
      const over = await p.evaluate(() => { const r = document.querySelector('#banner').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 3); return !!e.closest('#banner'); });
      ok(await vis(p, '#banner') && over, `[${width}] grad: the urgent banner covers the diploma`);
      await p.click('#btn-close');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && !k.frame && !k.dip, `[${width}] back to chalk: no frame or diploma left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] grad: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }

  // 시기별 테마의 뼈대: 빛깔만이 아니라 판의 모서리, 판 둘레, 판 사이, 칠판 바탕이 테마마다 다르다
  // 새 학기: 3/2~3/8 에 저절로 켜진다. 잎사귀 모양 판, 연두 지금 교시, 머리줄의 연필, 아래 구석의 새싹 화분
  console.log('[new term theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bday: r('--ink', '--rose'), bg: lum('--bg') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect(), u = board.width / 100;
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const svg = document.querySelector('#deco svg:not([data-live])'), g = svg && [...svg.children].map(e => e.getBoundingClientRect());
      const pen = g && g.length ? { l: Math.min(...g.map(r => r.left)), r: Math.max(...g.map(r => r.right)), b: Math.max(...g.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dock = document.querySelector('#dock').getBoundingClientRect();
      const z = getComputedStyle(document.querySelector('.zone-notice')), now = document.querySelector('.tt .now');
      return { left, right, top, pen, foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { r: board.right, b: board.bottom },
        tl: +(parseFloat(z.borderTopLeftRadius) / u).toFixed(2), tr: +(parseFloat(z.borderTopRightRadius) / u).toFixed(2), br: +(parseFloat(z.borderBottomRightRadius) / u).toFixed(2), bl: +(parseFloat(z.borderBottomLeftRadius) / u).toFixed(2),
        nowBg: now && getComputedStyle(now).backgroundColor, nowTl: now && parseFloat(getComputedStyle(now).borderTopLeftRadius), nowTr: now && parseFloat(getComputedStyle(now).borderTopRightRadius),
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
    });
    // 날짜: 3/1 은 아니고 3/2~3/8 만
    for (const [m, d, want] of [[1, 28, 'chalk'], [2, 1, 'chalk'], [2, 2, 'sprout'], [2, 5, 'sprout'], [2, 8, 'sprout'], [2, 9, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const k = await parts(p);
      ok(await theme(p) === want && (want === 'sprout') === k.foot, `${m + 1}/${d}: ${want}`, JSON.stringify([await theme(p), k.foot]));
      ok(errs.length === 0, `${m + 1}/${d}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      await p.selectOption('#theme-pick', 'sprout');
      const c = await contrast(p);
      ok(await theme(p) === 'sprout' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#2e3a31', `[${width}] picked sprout`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bday >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] sprout: text contrast`, JSON.stringify([c, base]));
      ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] sprout: nothing moves`);
      await fits(p, 'sprout break');
      let k = await parts(p);
      ok(k.tl > 1.5 && k.br === k.tl && k.tr < .5 && k.bl === k.tr, `[${width}] sprout: leaf panels (two round corners, two pointed)`, JSON.stringify(k));
      ok(k.nowBg === 'rgb(213, 227, 154)' && k.nowTl > k.nowTr * 3, `[${width}] sprout: the period now is a fresh green leaf`, JSON.stringify(k));
      ok(k.back.includes('svg') && k.back.includes('linear-gradient'), `[${width}] sprout: sprouts and morning light on the board`, k.back.slice(0, 80));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1), `[${width}] sprout: the pencil and its line stay in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || !!k.pen, `[${width}] sprout: a wide board has room for the pencil`);
      ok(k.foot && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] sprout: the sprout pot in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-sprout.png` });
      await st(p, 'mock');
      await fits(p, 'sprout mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] sprout mock day: pencil kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) { await sim(p, s); await fits(p, `sprout ${s}`); }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] sprout class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] sprout: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.tl === k.tr, `[${width}] back to chalk: no leaf corners, pencil or pot left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] sprout: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  // 벚꽃: 4/1~4/10 에 저절로 켜진다. 꽃등 같은 판, 연분홍 지금 교시, 머리줄의 벚나무 가지, 판 뒤로 천천히 흩날리는 꽃잎
  console.log('[cherry blossom theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bday: r('--ink', '--rose'), dday: r('--butter', '--panel'), bg: lum('--bg') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const svg = document.querySelector('#deco svg:not([data-live])'), g = svg && [...svg.children].map(e => e.getBoundingClientRect());
      const br = g && g.length ? { l: Math.min(...g.map(r => r.left)), r: Math.max(...g.map(r => r.right)), b: Math.max(...g.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const sky = document.querySelector('#petals'), widget = document.querySelector('#widget');
      const now = document.querySelector('.tt .now'), z = getComputedStyle(document.querySelector('.zone-notice'));
      return { left, right, top, br, petals: sky.hidden ? 0 : sky.children.length, moving: document.getAnimations().length,
        behind: !!(sky.compareDocumentPosition(widget) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(sky).zIndex === 'auto' && getComputedStyle(widget).zIndex === 'auto',
        inBoard: (() => { const r = sky.getBoundingClientRect(); return getComputedStyle(sky).overflow === 'hidden' && r.left >= board.left - 1 && r.right <= board.right + 1 && r.top >= board.top - 1 && r.bottom <= board.bottom + 1; })(), // 바깥에서 들어오는 꽃잎은 칠판 가장자리에서 잘린다
        foot: !document.querySelector('#deco-foot').hidden, nowBg: now && getComputedStyle(now).backgroundColor, shadow: z.boxShadow,
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
    });
    for (const [m, d, want] of [[2, 31, 'chalk'], [3, 1, 'blossom'], [3, 10, 'blossom'], [3, 11, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const k = await parts(p);
      ok(await theme(p) === want && (want === 'blossom' ? k.petals === 14 && !!k.br : k.petals === 0 && k.moving === 0), `${m + 1}/${d}: ${want}`, JSON.stringify([await theme(p), k.petals, k.moving]));
      ok(errs.length === 0, `${m + 1}/${d}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      await p.selectOption('#theme-pick', 'blossom');
      const c = await contrast(p);
      ok(await theme(p) === 'blossom' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#33282f', `[${width}] picked blossom`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bday >= 7 && c.dday >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] blossom: text contrast`, JSON.stringify([c, base]));
      await fits(p, 'blossom break');
      let k = await parts(p);
      ok(k.petals === 14 && k.moving === 14 && k.behind && k.inBoard, `[${width}] blossom: 14 petals drift behind the panels`, JSON.stringify(k));
      ok(k.nowBg === 'rgb(243, 207, 214)' && k.shadow.includes('rgba(243, 196, 206') && k.back.includes('svg') && !k.foot, `[${width}] blossom: lantern-lit panels, pink period now, fallen petals on the ground`, JSON.stringify(k));
      ok(!k.br || (k.br.l >= k.left - 1 && k.br.r <= k.right + 1 && k.br.b <= k.top + 1), `[${width}] blossom: the branch stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || !!k.br, `[${width}] blossom: a wide board has room for the branch`);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-blossom.png` });
      await st(p, 'mock');
      await fits(p, 'blossom mock');
      k = await parts(p);
      ok(!k.br || k.br.b <= k.top + 1, `[${width}] blossom mock day: branch kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) { await sim(p, s); await fits(p, `blossom ${s}`); }
      await sim(p, 'class');
      k = await parts(p);
      const fallen = await p.evaluate(() => document.getAnimations().map(a => a.animationName + ':' + (a.effect.target.parentElement.className || a.effect.target.parentElement.id)));
      ok(!(await vis(p, '#widget')) && k.petals === 0 && k.moving === 7 && fallen.every(n => n === 'cv-petal:cv-move') && !(await vis(p, '#deco')) && await vis(p, '#btn-show'),
        `[${width}] blossom class time: petals and branch hidden with the board, only the cover's seven slow petals move`, JSON.stringify([k, fallen]));
      await p.click('#btn-show');
      k = await parts(p);
      ok(await vis(p, '#deco') && k.petals === 14, `[${width}] blossom: back with the board`, JSON.stringify(k));
      await sim(p, 'break');
      await p.emulateMedia({ reducedMotion: 'reduce' });
      k = await parts(p);
      ok(k.petals === 14 && k.moving === 0, `[${width}] blossom: still petals when the device asks for less motion`, JSON.stringify(k));
      await p.emulateMedia({ reducedMotion: 'no-preference' });
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && k.petals === 0 && k.moving === 0 && !k.br, `[${width}] back to chalk: no petals or branch left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] blossom: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  // 감사: 5/8(어버이날)~5/15(스승의 날)에 저절로 켜진다. 핑킹가위로 자른 카드 같은 판, 리본 모양 지금 교시, 머리줄의 카네이션, 아래 구석의 편지
  console.log('[thanks theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bday: r('--ink', '--rose'), bg: lum('--bg') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect(), u = board.width / 100;
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const svg = document.querySelector('#deco svg:not([data-live])'), g = svg && [...svg.children].map(e => e.getBoundingClientRect());
      const pen = g && g.length ? { l: Math.min(...g.map(r => r.left)), r: Math.max(...g.map(r => r.right)), t: Math.min(...g.map(r => r.top)), b: Math.max(...g.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const mask = e => { const c = getComputedStyle(e); return { image: c.webkitMaskImage || c.maskImage || '', repeat: c.webkitMaskRepeat || c.maskRepeat || '', size: c.webkitMaskSize || c.maskSize || '' }; };
      const z = getComputedStyle(document.querySelector('.zone-notice')), now = document.querySelector('.tt .now, .mock-list .now');
      // 톱니가 판의 글자를 깎지 않는지: 보이는 판마다 맨 위·맨 아래 글자와 판 가장자리 사이가 톱니 높이보다 넓어야 한다
      const tooth = parseFloat(mask(document.querySelector('.zone-notice')).size.split(',')[0].trim().split(' ')[1]) || 0;
      let tight = null;
      for (const zone of zones) {
        const zr = zone.getBoundingClientRect();
        for (const e of zone.querySelectorAll('*')) {
          if (e.children.length || !e.textContent.trim() || e.closest('[hidden]')) continue;
          const r = e.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const d = Math.min(r.top - zr.top, zr.bottom - r.bottom);
          if (tight === null || d < tight.d) tight = { d: +d.toFixed(1), id: zone.id || zone.className, text: e.textContent.trim().slice(0, 12) };
        }
      }
      return { left, right, top, pen, foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom },
        tl: +(parseFloat(z.borderTopLeftRadius) / u).toFixed(2), mask: mask(document.querySelector('.zone-notice')), dockMask: mask(dockEl), dockR2: +(parseFloat(getComputedStyle(dockEl).borderTopLeftRadius) / u).toFixed(2),
        tooth: +(tooth / u).toFixed(2), tight, gap: +((document.querySelector('#tt-box').getBoundingClientRect().left - document.querySelector('.zone-notice').getBoundingClientRect().right) / u).toFixed(2),
        nowBg: now && getComputedStyle(now).backgroundColor, nowClip: now && getComputedStyle(now).clipPath,
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
    });
    // 날짜: 5/7 은 아니고 5/8~5/15 만
    for (const [m, d, want] of [[4, 7, 'chalk'], [4, 8, 'thanks'], [4, 12, 'thanks'], [4, 15, 'thanks'], [4, 16, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const k = await parts(p);
      ok(await theme(p) === want && (want === 'thanks') === k.foot && (want === 'thanks') === k.mask.image.includes('svg'), `${m + 1}/${d}: ${want}`, JSON.stringify([await theme(p), k.foot, k.mask.image.slice(0, 30)]));
      ok(errs.length === 0, `${m + 1}/${d}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p), plain = await parts(p);
      await p.selectOption('#theme-pick', 'thanks');
      const c = await contrast(p);
      ok(await theme(p) === 'thanks' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#3f3230', `[${width}] picked thanks`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bday >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] thanks: text contrast`, JSON.stringify([c, base]));
      ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] thanks: nothing moves`);
      await fits(p, 'thanks break');
      let k = await parts(p);
      ok(k.tl < .5 && k.mask.image.split('url(').length === 3 && k.mask.image.includes('linear-gradient') && k.mask.repeat.includes('round'), `[${width}] thanks: panels are cards cut with pinking shears (square corners, toothed top and bottom)`, JSON.stringify([k.tl, k.mask]));
      ok(k.tooth > .2 && k.tooth < .6 && k.tight && k.tight.d > k.tooth * width / 100 * .9, `[${width}] thanks: the teeth stay clear of the text in every panel`, JSON.stringify([k.tooth, k.tight]));
      ok(k.dockMask.image.includes('svg') && k.dockR2 < .5 && k.gap > plain.gap, `[${width}] thanks: the dock is the same card, wider gaps between panels`, JSON.stringify([k.dockMask.image.slice(0, 30), k.dockR2, k.gap, plain.gap]));
      ok(k.nowBg === 'rgb(240, 223, 186)' && /polygon/.test(k.nowClip), `[${width}] thanks: the period now is an ivory ribbon with notched ends`, JSON.stringify([k.nowBg, k.nowClip]));
      ok(k.back.includes('repeating-linear-gradient'), `[${width}] thanks: striped wrapping paper on the board`, k.back.slice(0, 80));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] thanks: the carnation stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || !!k.pen, `[${width}] thanks: a wide board has room for the carnation`);
      ok(k.foot && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] thanks: the letter in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-thanks.png` });
      // 미니 게임 창도 같은 카드
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'), c = e && getComputedStyle(e); return e ? (c.webkitMaskImage || c.maskImage || '') : null; });
      ok(big !== null && big.includes('svg'), `[${width}] thanks: the big play board is the same card`, String(big).slice(0, 40));
      await fits(p, 'thanks play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      await st(p, 'mock');
      await fits(p, 'thanks mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] thanks mock day: carnation kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) { await sim(p, s); await fits(p, `thanks ${s}`); }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] thanks class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] thanks: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.mask.image === 'none' && k.dockMask.image === 'none' && k.nowClip === 'none' && k.gap === plain.gap, `[${width}] back to chalk: no teeth, ribbon, carnation or letter left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] thanks: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[festival theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const contrast = p => p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lum = k => { const h = cs.getPropertyValue(k).trim().slice(1), c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
      const r = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      return { ink: r('--ink', '--panel'), inkBg: r('--ink', '--bg'), sub: r('--sub', '--panel'), past: r('--past', '--panel'), now: r('--on-butter', '--butter'), urgent: r('--on-pink', '--pink'), bday: r('--ink', '--rose'), bg: lum('--bg') };
    });
    // 깃발 줄(머리줄 빈 곳), 마이크(아래 구석), 판 네 모서리를 오려 낸 입장권 모양
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const flags = [...document.querySelectorAll('#deco .flag')].map(e => e.getBoundingClientRect());
      const pen = flags.length ? { l: Math.min(...flags.map(r => r.left)), r: Math.max(...flags.map(r => r.right)), t: Math.min(...flags.map(r => r.top)), b: Math.max(...flags.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const mask = e => { if (!e) return ''; const c = getComputedStyle(e); return c.webkitMaskImage || c.maskImage || ''; };
      const scoops = e => (mask(e).match(/radial-gradient/g) || []).length;
      const now = document.querySelector('.tt .now, .mock-list .now');
      return { left, right, top, pen, flags: flags.length, foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom },
        zone: scoops(document.querySelector('.zone-notice')), dock: scoops(dockEl), now: scoops(now), nowBg: now && getComputedStyle(now).backgroundColor,
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const base = await contrast(p);
      ok(await theme(p) === 'chalk', `[${width}] 12/10: no festival in the example data, so chalk`);
      await p.selectOption('#theme-pick', 'fest');
      const c = await contrast(p);
      ok(await theme(p) === 'fest' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#262241', `[${width}] picked fest`);
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bday >= 7 && c.bg < .03 && c.ink >= base.ink - .5, `[${width}] fest: text contrast`, JSON.stringify([c, base]));
      await fits(p, 'fest break');
      let k = await parts(p);
      ok(k.zone === 4 && k.dock === 4 && k.now === 4, `[${width}] fest: panels, the dock and the period now are tickets with four scooped corners`, JSON.stringify([k.zone, k.dock, k.now]));
      ok(k.nowBg === 'rgb(246, 200, 95)', `[${width}] fest: the period now is a gold ticket`, k.nowBg);
      ok(k.back.includes('conic-gradient'), `[${width}] fest: stage spotlights on the board`, k.back.slice(0, 80));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] fest: the bunting stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || k.flags > 0, `[${width}] fest: a wide board has room for the bunting`, String(k.flags));
      ok(await p.evaluate(() => document.getAnimations().length) === k.flags, `[${width}] fest: only the flags move`, JSON.stringify([await p.evaluate(() => document.getAnimations().length), k.flags]));
      ok(k.foot && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] fest: the microphone in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-fest.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] fest: the flags hold still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'), c = e && getComputedStyle(e); return e ? (c.webkitMaskImage || c.maskImage || '') : null; });
      ok(big !== null && (big.match(/radial-gradient/g) || []).length === 4, `[${width}] fest: the big play board is the same ticket`, String(big).slice(0, 40));
      await fits(p, 'fest play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      await st(p, 'mock');
      await fits(p, 'fest mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] fest mock day: bunting kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) { await sim(p, s); await fits(p, `fest ${s}`); }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] fest class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] fest: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.zone === 0 && k.dock === 0 && k.now === 0 && !k.back.includes('conic-gradient') && await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] back to chalk: no tickets, bunting, spotlights or microphone left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] fest: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[festival theme, daytime]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    // 밝은 테마: 보이는 판마다 글자와 빛깔 글자의 대비, 바탕의 밝기(눈부시지 않게), 판 빛깔의 가짓수
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), inkBg: ratio(rgb(v('--ink')), rgb(v('--bg'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bg: lum(rgb(v('--bg'))), light: root.colorScheme };
    });
    // 풍선 다발(머리줄의 빈 곳), 팝콘 상자(아래 구석), 판 둘레의 남색 테두리와 비껴 찍힌 그림자
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const bals = [...document.querySelectorAll('#deco .bal')].map(e => e.getBoundingClientRect());
      const pen = bals.length ? { l: Math.min(...bals.map(r => r.left)), r: Math.max(...bals.map(r => r.right)), t: Math.min(...bals.map(r => r.top)), b: Math.max(...bals.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now');
      return { left, right, top, pen, bals: bals.length, foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom },
        zone: getComputedStyle(document.querySelector('.zone-notice')).boxShadow, dock: getComputedStyle(dockEl).boxShadow, now: now && getComputedStyle(now).boxShadow, nowBg: now && getComputedStyle(now).backgroundColor,
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
    });
    const EDGE = /rgb\(43, 49, 87\) 0px 0px 0px [\d.]+px, rgb\(43, 49, 87\) [\d.]+px [\d.]+px 0px [\d.]+px/;
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'festday');
      const c = await tone(p);
      ok(await theme(p) === 'festday' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#f1f3ee' && c.light === 'light', `[${width}] picked festday, a light theme`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bg > .55 && c.bg < .8 && c.tones >= 6,
        `[${width}] festday: bright but not glaring, text and coloured text readable on every panel, panels coloured differently`, JSON.stringify(c));
      await fits(p, 'festday break');
      let k = await parts(p);
      ok(EDGE.test(k.zone) && EDGE.test(k.dock) && /rgb\(43, 49, 87\)/.test(k.now) && k.nowBg === 'rgb(255, 214, 90)', `[${width}] festday: panels and the dock are booth signs with a navy edge and a hard shadow, the period now is lemon`, JSON.stringify([k.zone, k.dock, k.now, k.nowBg]));
      ok(k.back.includes('svg') && k.back.startsWith('linear-gradient'), `[${width}] festday: confetti on the sky, the header kept clear`, k.back.slice(0, 60));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] festday: the balloons stay in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || k.bals >= 3, `[${width}] festday: a wide board has room for the balloons`, String(k.bals));
      ok(await p.evaluate(() => document.getAnimations().length) === k.bals, `[${width}] festday: only the balloons move`, JSON.stringify([await p.evaluate(() => document.getAnimations().length), k.bals]));
      ok(k.foot && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] festday: the popcorn box in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-festday.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] festday: the balloons hold still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? getComputedStyle(e).boxShadow : null; });
      ok(big !== null && EDGE.test(big), `[${width}] festday: the big play board is the same sign`, String(big));
      await fits(p, 'festday play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      await st(p, 'mock');
      await fits(p, 'festday mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] festday mock day: balloons kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) {
        await sim(p, s); await fits(p, `festday ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5, `[${width}] festday ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] festday class time: decoration hidden with the board`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] festday: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'fest');
      k = await parts(p);
      ok(await theme(p) === 'fest' && k.bals === 0 && !/43, 49, 87/.test(k.zone) && (width < 760 || await p.evaluate(() => document.querySelectorAll('#deco .flag').length) > 0), `[${width}] festday → fest (night): the night stage, no balloons or navy edges left`, JSON.stringify(k));
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.zone === 'none' && k.dock === 'none' && !k.back.includes('svg') && await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] back to chalk: no confetti, balloons, signs or popcorn left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] festday: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[dokdo theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    // 어두운 테마: 보이는 판마다 글자 대비, 지금 교시(땅빛), 긴급, 바탕 밝기
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), inkBg: ratio(rgb(v('--ink')), rgb(v('--bg'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))), bg: lum(rgb(v('--bg'))), light: root.colorScheme };
    });
    // 갈매기(머리줄 빈 곳), 두 섬(아래 구석), 눈금 테두리(칠판 가장자리), 판 네 귀의 ㄱ자 눈금
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const gulls = [...document.querySelectorAll('#deco .gull')].map(e => e.getBoundingClientRect());
      const pen = gulls.length ? { l: Math.min(...gulls.map(r => r.left)), r: Math.max(...gulls.map(r => r.right)), t: Math.min(...gulls.map(r => r.top)), b: Math.max(...gulls.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice'));
      const bf = getComputedStyle(document.querySelector('.board'), '::before');
      const today = document.querySelector('.zone-bday.today');
      return { left, right, top, pen, gulls: gulls.length, foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), light: !!foot.querySelector('path[fill="#f4d27a"]'), footR: f.right, footB: f.bottom, footL: f.left, footT: f.top, dockR: dock.right,
        board: { t: board.top, r: board.right, b: board.bottom }, ticks: (z.backgroundImage.match(/linear-gradient/g) || []).length, zoneBg: z.backgroundColor, r: parseFloat(z.borderTopLeftRadius) / board.width * 100,
        nowBg: now && getComputedStyle(now).backgroundColor, bday: today && getComputedStyle(today).backgroundColor,
        back: bf.backgroundImage, strips: (bf.backgroundImage.match(/repeating-linear-gradient/g) || []).length, edge: parseFloat(bf.borderTopWidth), inner: bf.outlineStyle, dock: getComputedStyle(dockEl).boxShadow };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'dokdo');
      const c = await tone(p);
      ok(await theme(p) === 'dokdo' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#243a44' && c.light !== 'light', `[${width}] picked dokdo, a dark theme`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.bg < .03 && c.tones >= 4,
        `[${width}] dokdo: text and coloured text readable on every panel, panels tinted like water depths`, JSON.stringify(c));
      await fits(p, 'dokdo break');
      let k = await parts(p);
      ok(k.strips === 4 && k.edge > 0 && k.inner === 'solid' && k.back.includes('svg'), `[${width}] dokdo: a chart border (outer line, graduated strips, inner line) and depth contours`, JSON.stringify([k.strips, k.edge, k.inner, k.back.slice(0, 60)]));
      ok(k.ticks === 8 && k.zoneBg === 'rgb(41, 67, 77)' && k.r < .5, `[${width}] dokdo: panels are near-square chart insets with corner ticks, the notice panel in shallow water`, JSON.stringify([k.ticks, k.zoneBg, k.r]));
      ok(k.nowBg === 'rgb(229, 205, 153)', `[${width}] dokdo: the period now is chart land buff`, k.nowBg);
      ok(k.bday === null || k.bday === 'rgb(76, 58, 64)', `[${width}] dokdo: a birthday today keeps its own panel colour under the ticks`, String(k.bday));
      ok(/rgba\(182, 207, 202, 0\.3\)/.test(k.dock), `[${width}] dokdo: the dock has a hairline edge`, k.dock);
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] dokdo: the gulls stay in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || k.gulls >= 3, `[${width}] dokdo: a wide board has room for three gulls`, String(k.gulls));
      const moving = await p.evaluate(() => document.getAnimations().map(a => a.animationName));
      ok(moving.length === k.gulls + (k.foot ? 2 : 0) && moving.filter(n => n === 'glide').length === k.gulls && (!k.foot || (moving.includes('tide') && moving.includes('beacon'))),
        `[${width}] dokdo: the gulls glide, the foam lines drift and the lighthouse light glows; nothing else moves`, JSON.stringify([moving, k.gulls, k.foot]));
      ok(k.foot && k.light && k.footR <= k.board.r && k.footB <= k.board.b - 2 && k.footL > k.dockR, `[${width}] dokdo: the two islets and the lighthouse in the corner, clear of the dock and the chart border`, JSON.stringify(k));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-dokdo.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] dokdo: the gulls, foam lines and light hold still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? (getComputedStyle(e).backgroundImage.match(/linear-gradient/g) || []).length : null; });
      ok(big === 8, `[${width}] dokdo: the big play board has the same corner ticks`, String(big));
      await fits(p, 'dokdo play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      await st(p, 'mock');
      await fits(p, 'dokdo mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] dokdo mock day: gulls kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) {
        await sim(p, s); await fits(p, `dokdo ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5, `[${width}] dokdo ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] dokdo class time: decoration hidden with the board`);
      ok(!(await p.evaluate(() => document.getAnimations().map(a => a.animationName))).some(n => ['glide', 'tide', 'beacon'].includes(n)), `[${width}] dokdo class time: nothing of the theme moves behind the cover`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] dokdo: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.ticks === 0 && k.strips === 0 && k.inner === 'none' && !k.back.includes('svg') && await p.evaluate(() => document.getAnimations().length) === 0,
        `[${width}] back to chalk: no chart border, contours, ticks, gulls or islets left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] dokdo: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 10/19~10/25 (10/25 독도의 날까지 한 주)
    for (const [m, d, want] of [[9, 18, 'chalk'], [9, 19, 'dokdo'], [9, 25, 'dokdo'], [9, 26, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2026, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${m + 1}/${d}: ${want}`, await theme(p));
      await p.close();
    }
  }
  console.log('[memorial theme]');
  {
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    // 어두운 테마: 보이는 판마다 글자 대비, 지금 교시(황동), 긴급, 바탕 밝기
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), inkBg: ratio(rgb(v('--ink')), rgb(v('--bg'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))), bg: lum(rgb(v('--bg'))), light: root.colorScheme };
    });
    // 무궁화 가지와 태극·네 괘(머리줄 빈 곳), 불꽃(아래 구석), 벽의 줄눈(칠판 바탕), 석판에 새긴 줄, 황동 명판의 못
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle, #deco svg rect')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice')), n = now && getComputedStyle(now);
      const bf = getComputedStyle(document.querySelector('.board'), '::before');
      const today = document.querySelector('.zone-bday.today');
      // 태극(파란 원 위에 빨간 반쪽)과 네 괘: 괘마다 막대 수, 태극에서 본 자리, 빛깔
      const tg = document.querySelector('#deco circle[fill="var(--eum)"]'), tc = tg && tg.getBoundingClientRect();
      const gwae = [...document.querySelectorAll('#deco [data-gwae]')].map(g => {
        const r = g.getBoundingClientRect(), inner = g.firstElementChild;
        return { name: g.dataset.gwae, bars: g.querySelectorAll('rect').length, tint: inner.getAttribute('fill'), turn: +(/rotate\(([-\d.]+)\)/.exec(inner.getAttribute('transform')) || [0, 0])[1],
          dx: tc ? (r.left + r.right) / 2 - (tc.left + tc.right) / 2 : 0, dy: tc ? (r.top + r.bottom) / 2 - (tc.top + tc.bottom) / 2 : 0 };
      });
      const silks = [...document.querySelectorAll('#deco .silk')].map(e => { const r = e.getBoundingClientRect(); return { fill: e.getAttribute('fill'), mid: (r.left + r.right) / 2 - (tc ? (tc.left + tc.right) / 2 : 0), w: r.width / board.width * 100 }; });
      return { left, right, top, pen, taegeuk: !!tg && !!tg.parentElement.querySelector('path[fill="var(--yang)"]'), gwae, silks, blooms: document.querySelectorAll('#deco .nod').length, petals: document.querySelectorAll('#deco .nod path[fill="var(--petal)"]').length,
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), fire: !!foot.querySelector('.flame') && !!foot.querySelector('.halo'), footR: f.right, footB: f.bottom, footL: f.left, footT: f.top, dockR: dock.right,
        board: { t: board.top, r: board.right, b: board.bottom }, lines: (z.backgroundImage.match(/linear-gradient/g) || []).length, grain: z.backgroundImage.includes('svg'), zoneBg: z.backgroundColor,
        r: parseFloat(z.borderTopLeftRadius) / board.width * 100, cut: parseFloat(z.backgroundPosition) / board.width * 100,
        nowBg: n && n.backgroundColor, nails: n ? (n.backgroundImage.match(/radial-gradient/g) || []).length : 0, bday: today && getComputedStyle(today).backgroundColor,
        back: bf.backgroundImage, dock: getComputedStyle(dockEl).boxShadow };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'memorial');
      const c = await tone(p);
      ok(await theme(p) === 'memorial' && await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()) === '#2b3344' && c.light !== 'light', `[${width}] picked memorial, a dark theme`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.bg < .03 && c.tones >= 4,
        `[${width}] memorial: text and coloured text readable on every panel, panels in slightly different stone tones`, JSON.stringify(c));
      await fits(p, 'memorial break');
      let k = await parts(p);
      ok(k.back.includes('svg') && k.back.includes('radial-gradient'), `[${width}] memorial: a wall of large stones (joints) with a faint glow by the flame`, k.back.slice(0, 80));
      ok(k.lines === 8 && k.grain && k.zoneBg === 'rgb(47, 56, 73)' && k.r < .5 && k.cut > .2 && k.cut < .5, `[${width}] memorial: panels are stone tablets with an engraved line just inside the edge`, JSON.stringify([k.lines, k.grain, k.zoneBg, k.r, k.cut]));
      ok(k.nowBg === 'rgb(217, 193, 136)' && k.nails === 4, `[${width}] memorial: the period now is a brass plate with four nails`, JSON.stringify([k.nowBg, k.nails]));
      ok(k.bday === null || k.bday === 'rgb(74, 51, 70)', `[${width}] memorial: a birthday today keeps its own panel colour under the engraved line`, String(k.bday));
      ok(/rgba\(5, 8, 15, 0\.55\)/.test(k.dock), `[${width}] memorial: the dock has an engraved edge`, k.dock);
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] memorial: the mugunghwa branch stays in the free gap of the header`, JSON.stringify(k));
      ok(width < 760 || (k.blooms >= 1 && k.petals === k.blooms * 5), `[${width}] memorial: five-petalled mugunghwa blossoms on the branch`, JSON.stringify([k.blooms, k.petals]));
      ok(width < 1400 || k.blooms === 2, `[${width}] memorial: a wide board has room for two blossoms`, String(k.blooms));
      // 태극과 네 괘: 태극기의 자리 그대로(왼쪽 위 건 ☰, 왼쪽 아래 리 ☲, 오른쪽 위 감 ☵, 오른쪽 아래 곤 ☷), 괘마다 빛깔이 다르다
      const G = Object.fromEntries(k.gwae.map(g => [g.name, g]));
      ok(width < 760 || (k.taegeuk && k.gwae.map(g => g.name).join() === 'geon,ri,gam,gon'), `[${width}] memorial: the taegeuk and the four trigrams beside the branch`, JSON.stringify([k.taegeuk, k.gwae.map(g => g.name)]));
      if (k.gwae.length) {
        ok(G.geon.bars === 3 && G.ri.bars === 4 && G.gam.bars === 5 && G.gon.bars === 6, `[${width}] memorial: geon three whole bars, ri whole-broken-whole, gam broken-whole-broken, gon three broken bars`, JSON.stringify(k.gwae.map(g => g.bars)));
        ok(G.geon.dx < 0 && G.geon.dy < 0 && G.ri.dx < 0 && G.ri.dy > 0 && G.gam.dx > 0 && G.gam.dy < 0 && G.gon.dx > 0 && G.gon.dy > 0, `[${width}] memorial: each trigram on its own side of the taegeuk, as on the flag`, JSON.stringify(k.gwae));
        ok(G.geon.turn === -56.31 && G.gon.turn === -56.31 && G.ri.turn === 56.31 && G.gam.turn === 56.31, `[${width}] memorial: the trigrams lean toward the taegeuk at the flag's angle`, JSON.stringify(k.gwae.map(g => g.turn)));
        ok(new Set(k.gwae.map(g => g.tint)).size === 4, `[${width}] memorial: every trigram in its own colour (sky, earth, water, fire)`, JSON.stringify(k.gwae.map(g => g.tint)));
      }
      // 넓으면 태극의 빨강은 왼쪽으로, 파랑은 오른쪽으로 비단 띠가 되어 흐르고, 먼 괘(건·곤)가 가까운 괘(리·감)보다 바깥에 놓인다
      ok(width < 1400 || (k.silks.length === 2 && k.silks[0].fill === 'var(--yang)' && k.silks[0].mid < 0 && k.silks[1].fill === 'var(--eum)' && k.silks[1].mid > 0 && k.silks.every(r => r.w > 5)
        && G.geon.dx < G.ri.dx && G.gon.dx > G.gam.dx), `[${width}] memorial: on a wide board the red and the blue flow out as two silk bands, the trigrams along their bends`, JSON.stringify([k.silks, k.gwae]));
      const moving = await p.evaluate(() => document.getAnimations().map(a => a.animationName));
      const own = k.gwae.length ? ['gwae-rise', 'gwae-ripple', 'gwae-flicker'] : [];
      ok(moving.length === k.blooms + own.length + k.silks.length + (k.foot ? 2 : 0) && moving.filter(n => n === 'nod').length === k.blooms && own.every(n => moving.filter(m => m === n).length === 1)
        && moving.filter(n => n === 'silk').length === k.silks.length && (!k.foot || (moving.includes('flame') && moving.includes('halo'))),
        `[${width}] memorial: blossoms nod, geon rises, gam ripples, ri flickers (gon and the taegeuk rest), the bands wave, the flame wavers; nothing else moves`, JSON.stringify([moving, k.blooms, k.foot]));
      ok(k.foot && k.fire && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] memorial: the flame and an offered blossom in the corner, clear of the dock`, JSON.stringify(k));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-memorial.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] memorial: blossoms, trigrams, bands, flame and glow hold still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? (getComputedStyle(e).backgroundImage.match(/linear-gradient/g) || []).length : null; });
      ok(big === 8, `[${width}] memorial: the big play board has the same engraved line`, String(big));
      await fits(p, 'memorial play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      await st(p, 'mock');
      await fits(p, 'memorial mock');
      k = await parts(p);
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] memorial mock day: the branch kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      for (const s of ['clean', 'closing']) {
        await sim(p, s); await fits(p, `memorial ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5, `[${width}] memorial ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show'), `[${width}] memorial class time: decoration hidden with the board`);
      ok(!(await p.evaluate(() => document.getAnimations().map(a => a.animationName))).some(n => ['nod', 'flame', 'halo', 'silk', 'gwae-rise', 'gwae-ripple', 'gwae-flicker'].includes(n)), `[${width}] memorial class time: nothing of the theme moves behind the cover`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco'), `[${width}] memorial: shown again with the board`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.lines === 0 && !k.grain && k.nails === 0 && !k.back.includes('svg') && await p.evaluate(() => document.getAnimations().length) === 0,
        `[${width}] back to chalk: no wall, engraved lines, nails, branch, taegeuk or flame left behind`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] memorial: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 6/1~6/6 (현충일까지 한 주)
    for (const [m, d, want] of [[4, 31, 'chalk'], [5, 1, 'memorial'], [5, 6, 'memorial'], [5, 7, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2026, m, d, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${m + 1}/${d}: ${want}`, await theme(p));
      await p.close();
    }
  }
  console.log('[rain theme]');
  {
    // 비 오는 날: 비가 내리는 동안 켜지는 테마. 김 서린 유리창(밝은 바탕)을 손으로 닦아 낸 자리(어두운 판), 손가락 낙서, 우산, 흘러내리는 빗방울
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), bg = rgb(v('--bg'));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), inkBg: ratio(rgb(v('--ink')), bg),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        // 머리줄의 글자(날짜, D-day, 기념일)는 판이 아니라 김 서린 바탕 위에 놓인다
        head: Math.min(...['--sub', '--butter', '--pink', '--sky', '--mint', '--lav'].map(k => ratio(rgb(v(k)), bg))),
        bg: lum(bg), darkest: Math.min(...zones.map(lum)), lightest: Math.max(...zones.map(lum)), light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), board = document.querySelector('.board').getBoundingClientRect();
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice')), n = now && getComputedStyle(now);
      const bf = getComputedStyle(document.querySelector('.board'), '::before'), today = document.querySelector('.zone-bday.today');
      return { left, right, top, pen, doodles: document.querySelectorAll('#deco .doodle').length, wiped: [...document.querySelectorAll('#deco .doodle > g > g:last-child')].every(g => g.getAttribute('stroke') === 'var(--wipe)'),
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), umbrella: !!foot.querySelector('path[fill="var(--umb)"]') && !!foot.querySelector('path[fill="var(--boot)"]') && !!foot.querySelector('.drip') && !!foot.querySelector('.ripple'),
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom },
        beads: z.backgroundImage.startsWith('url(') && z.backgroundImage.includes('linear-gradient'), row: parseFloat(z.backgroundSize) / board.width * 100, at: z.backgroundPosition.split(',')[0].trim(),
        zoneBg: z.backgroundColor, edge: z.boxShadow, r: parseFloat(z.borderTopLeftRadius) / board.width * 100,
        nowBg: n && n.backgroundColor, glow: n ? n.boxShadow : '', bday: today && getComputedStyle(today).backgroundColor,
        back: bf.backgroundImage, fog: (bf.backgroundImage.match(/radial-gradient/g) || []).length, dock: getComputedStyle(dockEl).boxShadow };
    });
    const glass = p => p.evaluate(() => {
      const box = document.querySelector('#rainfall'), drops = [...box.children], anims = document.getAnimations().filter(a => a.effect.target && a.effect.target.parentElement === box);
      const props = new Set();
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      const board = document.querySelector('.board').getBoundingClientRect();
      const sizes = drops.map(f => f.getBoundingClientRect().width / board.width * 100);
      return { shown: !box.hidden, drops: drops.length, running: anims.filter(a => a.playState === 'running').length, names: [...new Set(anims.map(a => a.animationName))].sort().join(), props: [...props].sort().join(),
        // 칠판 안의 차례: 산 그림(#ridges, 단풍 테마의 바탕. 다른 테마에서는 숨는다), 눈송이, 빗방울, 꽃잎, 그다음이 판이다
        behind: document.querySelector('.board').children[2] === box && document.querySelector('.board').firstElementChild.id === 'ridges', through: getComputedStyle(box).pointerEvents === 'none',
        biggest: sizes.length ? Math.max(...sizes) : 0, kept: drops.length ? drops[0].dataset.kept || '' : '',
        seconds: drops.map(f => parseFloat(getComputedStyle(f).animationDuration)).filter(x => x > 0), flakes: document.querySelector('#snowfall').children.length };
    });
    const moving = p => p.evaluate(() => document.getAnimations().map(a => a.animationName));
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      let g = await glass(p);
      ok(await theme(p) === 'chalk' && !g.shown && g.drops === 0 && g.running === 0, `[${width}] no rain: chalk, no drops made`, JSON.stringify(g));

      await p.selectOption('#theme-pick', 'rain');
      const c = await tone(p);
      ok(await theme(p) === 'rain' && c.panel === '#2a383f' && c.light !== 'light', `[${width}] picked rain, a dark theme`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.tones >= 4,
        `[${width}] rain: text and coloured text readable on every panel and on the fogged header`, JSON.stringify(c));
      ok(c.bg > c.lightest && c.bg > c.darkest * 3 && c.bg < .09, `[${width}] rain: the fogged glass is lighter than every wiped panel (the birthday panel the nearest), yet still dark`, JSON.stringify([c.bg, c.lightest, c.darkest]));
      await fits(p, 'rain break');
      let k = await parts(p);
      ok(k.back.includes('svg') && k.fog === 2, `[${width}] rain: fogged glass behind (uneven fog, small beads of water)`, k.back.slice(0, 80));
      ok(k.beads && k.at === '0% 100%' && k.row > 15 && k.row < 17 && k.zoneBg === 'rgb(29, 41, 47)' && /rgba\(26, 38, 43, 0\.6\)/.test(k.edge) && k.r > 1 && k.r < 1.4,
        `[${width}] rain: panels are patches wiped clear, edges feathered into the fog, beads of water along the bottom edge`, JSON.stringify([k.beads, k.at, k.row, k.zoneBg, k.edge, k.r]));
      ok(k.nowBg === 'rgb(241, 213, 140)' && /rgba\(241, 213, 140, 0\.28\)/.test(k.glow), `[${width}] rain: the period now glows like a lamp on wet glass`, JSON.stringify([k.nowBg, k.glow]));
      ok(k.bday === null || k.bday === 'rgb(76, 59, 74)', `[${width}] rain: a birthday today keeps its own panel colour under the beads`, String(k.bday));
      ok(/rgba\(26, 38, 43, 0\.55\)/.test(k.dock), `[${width}] rain: the dock is wiped clear too`, k.dock);
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] rain: the finger doodles stay in the free gap of the header`, JSON.stringify(k));
      ok(k.wiped && (width < 1400 || k.doodles === 4) && (width < 760 || k.doodles >= 1), `[${width}] rain: doodles drawn with a finger on the fog (umbrella, smile, heart, cloud on a wide board)`, JSON.stringify([k.doodles, k.wiped]));
      ok(k.foot && k.umbrella && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] rain: the yellow umbrella and red boots in the corner, clear of the dock`, JSON.stringify(k));
      g = await glass(p);
      ok(g.shown && g.drops === 12 && g.running === 12 && g.names === 'rain-a,rain-b' && g.props === 'opacity,transform', `[${width}] rain: 12 drops run down the glass, moving only transform and opacity`, JSON.stringify(g));
      ok(g.behind && g.through && g.flakes === 0, `[${width}] rain: the drops are behind the panels and let touches through; no snow`, JSON.stringify(g));
      ok(g.biggest < 1 && Math.min(...g.seconds) >= 17 && Math.max(...g.seconds) <= 31, `[${width}] rain: small drops, 17 to 31 seconds each`, JSON.stringify(g));
      let mv = await moving(p);
      ok(mv.length === 14 && mv.includes('drip') && mv.includes('ripple'), `[${width}] rain: besides the drops only the drip from the umbrella and its ripple move`, JSON.stringify(mv));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-rain.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok(await p.evaluate(() => document.getAnimations().length) === 0, `[${width}] rain: drops, drip and ripple hold still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      // 다시 그려도 빗방울은 그대로다
      await p.evaluate(() => { document.querySelector('#rainfall').firstElementChild.dataset.kept = 'yes'; });
      await st(p, 'mock');
      await fits(p, 'rain mock');
      g = await glass(p); k = await parts(p);
      ok(await vis(p, '#view-mock') && g.drops === 12 && g.kept === 'yes', `[${width}] rain mock day: the same drops kept across redraws`, JSON.stringify(g));
      ok(!k.pen || k.pen.b <= k.top + 1, `[${width}] rain mock day: the doodles kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? getComputedStyle(e).backgroundImage.startsWith('url(') : null; });
      ok(big === true, `[${width}] rain: the big play board has the same beads along its bottom edge`, String(big));
      await fits(p, 'rain play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `rain ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5, `[${width}] rain ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'break');
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] rain: the urgent banner shows`);
      await p.click('#btn-close');
      await sim(p, 'class');
      g = await glass(p);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && !g.shown && g.drops === 0 && await theme(p) === 'rain', `[${width}] rain class time: decoration and drops gone with the board`, JSON.stringify(g));
      ok((await moving(p)).every(n => n === 'cv-ripple' || n === 'cv-bead') && (await moving(p)).length === 7, `[${width}] rain class time: nothing of the theme moves behind the cover, only the cover's ripples and beads`, JSON.stringify(await moving(p)));
      await p.click('#btn-show');
      g = await glass(p);
      ok(await vis(p, '#deco') && g.shown && g.drops === 12 && g.running === 12, `[${width}] rain: drops run again when the board is shown`, JSON.stringify(g));
      await sim(p, 'break');

      // 자동: "비 오는 중"을 켜면 비 오는 날, 끄면 고른 바탕 테마
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && (await glass(p)).drops === 0 && await chalkOnly(p) && !k.foot && !k.beads && !k.back.includes('svg') && (await moving(p)).length === 0,
        `[${width}] 자동 without rain: chalk again; no fog, beads, doodles, umbrella or drops left behind`, JSON.stringify(k));
      await st(p, 'raining');
      g = await glass(p);
      ok(await theme(p) === 'rain' && g.drops === 12 && g.running === 12, `[${width}] 자동 while it rains: the rain theme with running drops`, JSON.stringify(g));
      await fits(p, 'rain by weather');
      // 눈과 비가 함께면 눈으로 본다
      await st(p, 'snowing');
      g = await glass(p);
      ok(await theme(p) === 'snow' && g.drops === 0 && g.flakes === 26, `[${width}] rain and snow together: the snow theme`, JSON.stringify(g));
      await st(p, 'snowing', false);
      // 바탕 테마나 시기별 테마를 골라 보는 동안에는 빗방울이 없다(눈과 달리 다른 테마 위에는 내리지 않는다)
      await p.selectOption('#theme-pick', 'night');
      g = await glass(p);
      ok(await theme(p) === 'night' && g.drops === 0 && g.running === 0, `[${width}] a picked base theme stays as it is even while it rains`, JSON.stringify(g));
      await p.selectOption('#theme-pick', 'xmas');
      g = await glass(p);
      ok(await theme(p) === 'xmas' && g.drops === 0 && g.running === 0, `[${width}] picked xmas while it rains: no drops over a season theme`, JSON.stringify(g));
      await p.selectOption('#theme-pick', '');
      await st(p, 'raining', false);
      g = await glass(p);
      ok(await theme(p) === 'chalk' && !g.shown && g.drops === 0 && (await moving(p)).length === 0, `[${width}] rain stopped: back to chalk, nothing moves`, JSON.stringify(g));
      ok(errs.length === 0, `[${width}] rain: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 시기별 테마가 먼저다: 크리스마스 주간에 비가 오면 크리스마스 테마 그대로이고 빗방울도 없다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 21, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await st(p, 'raining');
      const g = await glass(p);
      ok(await theme(p) === 'xmas' && g.drops === 0 && !g.shown, 'rain in christmas week: the season theme stays, no drops', JSON.stringify(g));
      ok(errs.length === 0, 'rain in christmas week: no page errors', JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[summer theme]');
  {
    // 여름: 칠판 한 장이 위에서 본 한낮의 수영장 레인. 양옆의 레인 줄, 맑은 하늘빛 물에 바닥 타일과 흰 물빛 그물(바탕), 파란 깊은 물(판), 노란 킥판(지금 교시), 물에 뜬 튜브와 공, 오리 튜브.
    // 머리줄의 글자는 밝은 물 위에 놓이므로 짙은 남색이다
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), bg = rgb(v('--water'));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), inkBg: ratio(rgb(v('--on-water')), bg),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        // 머리줄의 글자(시계, 날짜, D-day)는 판이 아니라 밝은 물 위에 놓인다: 머리줄에서 실제로 쓰이는 빛깔로 잰다
        head: Math.min(...['#time', '#date', '#class-name', '#ddays', '#ddays b'].map(q => document.querySelector(q)).filter(Boolean).map(e => ratio(rgb(getComputedStyle(e).color), bg))),
        headInk: getComputedStyle(document.querySelector('#time')).color, headPoint: (document.querySelector('#ddays b') ? getComputedStyle(document.querySelector('#ddays b')).color : null),
        label: getComputedStyle(document.querySelector('#home-label')).color,
        bg: lum(bg), lightest: Math.max(...zones.map(lum)), darkest: Math.min(...zones.map(lum)), light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), B = document.querySelector('.board'), board = B.getBoundingClientRect(), u = B.clientWidth / 100;
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle, #deco svg rect')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top)), side = Math.min(...zones.map(z => z.getBoundingClientRect().left)) - board.left - B.clientLeft;
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice')), n = now && getComputedStyle(now);
      const bf = getComputedStyle(B, '::before'), today = document.querySelector('.zone-bday.today'), sizes = bf.backgroundSize.split(',').map(s => parseFloat(s) / u), spots = bf.backgroundPosition.split(',').map(s => s.trim());
      return { left, right, top, pen, toys: document.querySelectorAll('#deco .toy').length, glints: document.querySelectorAll('#deco .glint').length,
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), duck: !!foot.querySelector('.bobber path[fill="var(--duck)"]') && !!foot.querySelector('.bobber rect') && !!foot.querySelector('.wake'),
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom },
        // 바탕: 레인 줄 둘(왼쪽·오른쪽, 위아래로 되풀이), 물빛 그물
        urls: (bf.backgroundImage.match(/url\(/g) || []).length, ropeW: sizes[0], ropeAt: [parseFloat(spots[0].split(' ')[0]) / u, /^calc\(100% - [\d.]+px\)/.test(spots[1] || '')], ropeEnd: parseFloat(spots[0].split(' ')[0]) / u + sizes[0], side: side / u,
        repeat: bf.backgroundRepeat.split(',').map(s => s.trim()), net: sizes[3], veil: bf.backgroundImage.includes('rgba(111, 198, 217, 0.5)'),
        deep: z.backgroundImage.startsWith('url(') && z.backgroundImage.includes('linear-gradient'), deepNet: parseFloat(z.backgroundSize) / u, zoneBg: z.backgroundColor, edge: z.boxShadow, r: parseFloat(z.borderTopLeftRadius) / u,
        nowBg: n && n.backgroundColor, board1: n && [parseFloat(n.borderTopLeftRadius) / u, parseFloat(n.borderBottomLeftRadius) / u], thick: n ? n.boxShadow : '', bday: today && getComputedStyle(today).backgroundColor,
        dock: getComputedStyle(dockEl).boxShadow };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName); // 달력을 넘기는 전환(transition)은 세지 않는다
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk', `[${width}] 12/10: chalk before picking summer`);

      await p.selectOption('#theme-pick', 'summer');
      const c = await tone(p);
      ok(await theme(p) === 'summer' && c.panel === '#0f5270' && c.light !== 'light', `[${width}] picked summer; the panels stay dark`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 6 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.tones >= 4,
        `[${width}] summer: text and coloured text readable on every panel; the header text readable on the bright water`, JSON.stringify(c));
      ok(c.headInk === 'rgb(10, 51, 72)' && (c.headPoint === null || c.headPoint === 'rgb(138, 35, 30)') && c.label === 'rgb(18, 74, 97)',
        `[${width}] summer: the header and the status line are written in deep navy (D-day numbers in deep buoy red)`, JSON.stringify([c.headInk, c.headPoint, c.label]));
      ok(c.bg > c.lightest * 4 && c.bg > .4 && c.bg < .6, `[${width}] summer: the sunlit pool is far lighter than every deep-water panel`, JSON.stringify([c.bg, c.lightest, c.darkest]));
      await fits(p, 'summer break');
      let k = await parts(p);
      ok(k.urls === 3 && k.repeat[0] === 'repeat-y' && k.repeat[1] === 'repeat-y' && k.ropeW > .6 && k.ropeW < .9 && k.ropeAt[0] > .3 && k.ropeAt[1] === true && k.ropeEnd < k.side - .25,
        `[${width}] summer: a lane rope runs down each side of the board, clear of the panels`, JSON.stringify([k.urls, k.repeat, k.ropeW, k.ropeAt, k.ropeEnd, k.side]));
      ok(k.net > 23 && k.net < 25 && k.veil, `[${width}] summer: pool tiles and the white net of light behind, calmer behind the header text`, JSON.stringify([k.net, k.veil]));
      ok(k.deep && k.deepNet > 23 && k.deepNet < 25 && k.zoneBg === 'rgb(17, 88, 117)' && /rgba\(255, 255, 255, 0\.62\)/.test(k.edge) && k.r > .8 && k.r < 1,
        `[${width}] summer: panels are deep blue water, the net faint in them, a white line round the edge`, JSON.stringify([k.deep, k.deepNet, k.zoneBg, k.edge, k.r]));
      ok(k.nowBg === 'rgb(248, 220, 120)' && k.board1[0] > 1.3 && k.board1[1] < .7 && /inset/.test(k.thick), `[${width}] summer: the period now is a yellow kickboard (round top, square bottom)`, JSON.stringify([k.nowBg, k.board1, k.thick]));
      ok(k.bday === null || k.bday === 'rgb(74, 61, 107)', `[${width}] summer: a birthday today keeps its own panel colour`, String(k.bday));
      ok(/rgba\(255, 255, 255, 0\.62\)/.test(k.dock), `[${width}] summer: the dock has the same white line`, k.dock);
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] summer: the floating toys and their ripples stay in the free gap of the header`, JSON.stringify(k));
      ok((width < 1400 || k.toys === 4) && (width < 760 || k.toys >= 1) && k.glints === Math.max(0, k.toys - 1), `[${width}] summer: tube, ball, tube and kickboard on a wide board, a glint between each two`, JSON.stringify([k.toys, k.glints]));
      ok(k.foot && k.duck && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] summer: the duck in sunglasses floats in the corner, clear of the dock`, JSON.stringify(k));
      let mv = await moving(p);
      const want = [...Array(k.toys).fill('afloat'), 'bobber', ...Array(k.glints).fill('glint'), 'wake'].sort();
      ok(mv.names.join() === want.join() && mv.props === 'opacity,transform', `[${width}] summer: only the floating things move (toys drift, glints, the duck bobs over its ripple), with transform and opacity alone`, JSON.stringify(mv));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-summer.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] summer: everything holds still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'summer mock');
      k = await parts(p);
      ok(await vis(p, '#view-mock') && (!k.pen || k.pen.b <= k.top + 1), `[${width}] summer mock day: the toys kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? getComputedStyle(e).backgroundImage.startsWith('url(') : null; });
      ok(big === true, `[${width}] summer: the big play board is deep water too`, String(big));
      await fits(p, 'summer play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `summer ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5, `[${width}] summer ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        const week = await p.evaluate(() => { const rgb = c => c.match(/[\d.]+/g).map(Number), lum = c => { const [r, g, b] = c.map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
          const water = lum([0, 2, 4].map(i => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--water').trim().slice(1 + i, 3 + i), 16)));
          return [...document.querySelectorAll('.cal-week span')].map(e => (water + .05) / (lum(rgb(getComputedStyle(e).color)) + .05)); });
        ok(week.length === 7 && Math.min(...week) >= 4.5, `[${width}] summer calendar: the weekday names are readable on the bright water`, JSON.stringify(week.map(v => +v.toFixed(2))));
        await fits(p, 'summer calendar');
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] summer: the urgent banner shows`);
      await p.click('#btn-close');
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'summer', `[${width}] summer class time: the toys and the duck go with the board, the pool stays`);
      ok([...new Set((await moving(p)).names)].join() === 'cv-bob,cv-ripple' && (await moving(p)).names.length === 3, `[${width}] summer class time: nothing of the theme moves behind the cover, only the cover's tube, duck and ripple`, JSON.stringify(await moving(p)));
      const calm = () => p.evaluate(() => { const B = document.querySelector('.board'); return [B.classList.contains('covered'), getComputedStyle(B, '::before').backgroundImage.includes('rgba(9, 62, 88, 0.92)'), getComputedStyle(document.querySelector('#home-label')).color]; });
      ok((await calm()).join() === 'true,true,rgb(141, 186, 203)', `[${width}] summer class time: deep water covers the whole board (the status line turns light again)`, String(await calm()));
      await p.click('#btn-show');
      ok(await vis(p, '#deco') && (await moving(p)).names.length === want.length, `[${width}] summer: the toys float again when the board is shown`);
      ok((await calm()).join() === 'false,false,rgb(18, 74, 97)', `[${width}] summer: the bright water is back with the board`, String(await calm()));
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && !k.deep && k.urls === 0 && (await moving(p)).names.length === 0, `[${width}] 자동 on 12/10: chalk again; no ropes, net, toys or duck left behind`, JSON.stringify([k.urls, k.deep, k.foot]));
      ok(errs.length === 0, `[${width}] summer: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 자동: 예시 자료에는 여름방학 날짜가 없으므로 7/15~7/21 에 켜진다
    for (const [mo, day, want] of [[6, 14, 'chalk'], [6, 15, 'summer'], [6, 21, 'summer'], [6, 22, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${mo + 1}/${day} without a summer break date: ${want}`, await theme(p));
      if (want === 'summer' && day === 15) {
        await fits(p, 'summer by date');
        // 바탕 테마를 골라 보는 동안에는 여름이 아니다. 비가 와도 시기별 테마가 먼저다
        await p.selectOption('#theme-pick', 'night');
        ok(await theme(p) === 'night', '7/15: a picked base theme stays as it is');
        await p.selectOption('#theme-pick', '');
        await st(p, 'raining');
        const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
        ok(await theme(p) === 'summer' && drops === 0, '7/15 while it rains: the season theme stays, no drops', String(drops));
      }
      ok(errs.length === 0, `${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[liberty theme]');
  {
    // 광복: 칠판 한 장이 한지에 찍은 다색 목판화. 곧은 한지 여백, 칼자국이 남은 먹판(바탕), 빨강·파랑·무궁화·먹 색판(판, 둘레는 가는 줄 하나), 한지 빛 지금 교시, 손태극기 만세 행렬, '대한독립' 낙관
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), bg = rgb(v('--bg'));
      const tt = rgb(getComputedStyle(document.querySelector('#tt-box')).backgroundColor);
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: ratio(rgb(v('--past')), tt), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        head: Math.min(...['#time', '#date', '#class-name', '#ddays', '#ddays b'].map(q => document.querySelector(q)).filter(Boolean).map(e => ratio(rgb(getComputedStyle(e).color), bg))),
        bg: lum(bg), lightest: Math.max(...zones.map(lum)), darkest: Math.min(...zones.map(lum)), light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), B = document.querySelector('.board'), board = B.getBoundingClientRect(), u = B.clientWidth / 100;
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle, #deco svg rect')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top)), side = Math.min(...zones.map(z => z.getBoundingClientRect().left)) - board.left - B.clientLeft;
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice')), n = now && getComputedStyle(now);
      const bf = getComputedStyle(B, '::before'), today = document.querySelector('.zone-bday.today'), sizes = bf.backgroundSize.split(',').map(s => s.trim().split(' ').map(x => parseFloat(x) / u));
      const ttBox = document.querySelector('#tt-box, #mock-tt');
      // 깃발 한 장씩: 태극(파랑 원 위에 빨강), 괘 넷의 자리와 막대 수(이어진 막대는 하나, 끊어진 막대는 둘로 센다), 뒤집어 그리지 않았는지
      const flags = [...document.querySelectorAll('#deco .cloth')].map(c => {
        const g = [...c.querySelectorAll('g[fill="var(--meok)"]')].map(e => { const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(e.getAttribute('transform')); return [Math.sign(+m[1]), Math.sign(+m[2]), e.querySelectorAll('rect').length].join(); });
        const cloth = c.getBoundingClientRect(), stick = c.closest('.manse').querySelector('path').getBoundingClientRect();
        return { gwae: g.sort().join(' '), taegeuk: !!c.querySelector('circle[fill="var(--eum)"]') && !!c.querySelector('path[fill="var(--yang)"]'), cloth: !!c.querySelector('path[fill="var(--hanji)"]'),
          hoistLeft: stick.left < cloth.left + cloth.width * .2, top: cloth.top - board.top - B.clientTop };
      });
      return { left, right, top, pen, people: document.querySelectorAll('#deco .manse').length, flags, flipped: [...document.querySelectorAll('#deco [transform]')].some(e => /scale\(\s*-/.test(e.getAttribute('transform'))),
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), seal: [...foot.querySelectorAll('text')].map(t => t.textContent).join(''), sealRed: !!foot.querySelector('path[fill="var(--seal)"]'), knife: !!foot.querySelector('[fill="var(--steel)"]'),
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { t: board.top, r: board.right, b: board.bottom }, u,
        // 바탕: 곧은 한지 여백(안쪽 그림자 한 줄), 칼자국
        urls: (bf.backgroundImage.match(/url\(/g) || []).length, frame: bf.boxShadow, margin: (/ ([\d.]+)px inset$/.exec(bf.boxShadow) || [0, 0])[1] / u, gouge: sizes[0] && sizes[0][0], side: side / u,
        // 판: 그림 없이 바탕빛만 다른 색판(오늘 공지 빨강, 내일 공지·급식 파랑, 생일 무궁화, 시간표 먹), 둘레는 가는 줄 하나
        zoneUrls: (z.backgroundImage.match(/url\(/g) || []).length, zoneBg: z.backgroundColor, plate: z.boxShadow, plate2: ttBox ? getComputedStyle(ttBox).boxShadow : '', r: parseFloat(z.borderTopLeftRadius) / u,
        plates: ['.zone-next', '#meal-box', '#bday-box', '#tt-box', '.zone-more', '#bottom'].map(q => { const e = document.querySelector(q); return e && e.getBoundingClientRect().width > 0 && !e.closest('[hidden]') ? getComputedStyle(e).backgroundColor : null; }),
        nowBg: n && n.backgroundColor, nowBar: n && n.borderLeftColor, bday: today && getComputedStyle(today).backgroundColor, dock: getComputedStyle(dockEl).boxShadow };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName); // 달력을 넘기는 전환(transition)은 세지 않는다
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    // 태극기의 괘: 왼쪽 위 건(이어진 막대 셋), 왼쪽 아래 리(막대 넷), 오른쪽 위 감(막대 다섯), 오른쪽 아래 곤(막대 여섯)
    const GWAE = ['-1,-1,3', '-1,1,4', '1,-1,5', '1,1,6'].sort().join(' ');
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk', `[${width}] 12/10: chalk before picking liberty`);

      await p.selectOption('#theme-pick', 'liberty');
      const c = await tone(p);
      ok(await theme(p) === 'liberty' && c.panel === '#30333a' && c.light !== 'light', `[${width}] picked liberty; the board stays dark`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.tones >= 4,
        `[${width}] liberty: text and coloured text readable on every panel and in the header`, JSON.stringify(c));
      ok(c.bg < c.darkest && c.lightest < .09, `[${width}] liberty: the ink plate is darker than every block; no block is bright`, JSON.stringify([c.bg, c.darkest, c.lightest]));
      await fits(p, 'liberty break');
      let k = await parts(p);
      ok(k.urls === 1 && /^rgb\(214, 207, 189\) 0px 0px 0px [\d.]+px inset$/.test(k.frame) && k.margin > .3 && k.margin < .5 && k.side > k.margin + .5,
        `[${width}] liberty: a straight paper margin runs round the board, clear of the panels`, JSON.stringify([k.urls, k.frame, k.margin, k.side]));
      ok(k.gouge > 8.5 && k.gouge < 9.5, `[${width}] liberty: gouge marks on the ink plate`, String(k.gouge));
      ok(k.zoneUrls === 0 && k.zoneBg === 'rgb(123, 47, 56)' && k.r > .2 && k.r < .36, `[${width}] liberty: panels are plain colour plates (today's notices in taegeuk red), nothing drawn on them`, JSON.stringify([k.zoneUrls, k.zoneBg, k.r]));
      {
        const [next, meal, bday, tt, more, bottom] = k.plates, BLUE = 'rgb(38, 70, 126)', inky = c => { if (!c) return true; const [r, g, bl] = c.match(/\d+/g).map(Number); return Math.max(r, g, bl) - Math.min(r, g, bl) < 16 && Math.max(r, g, bl) < 70; };
        ok((!next || next === BLUE) && (!meal || meal === BLUE) && (!bday || bday === 'rgb(94, 59, 96)' || bday === 'rgb(122, 51, 89)') && inky(tt) && inky(more) && inky(bottom),
          `[${width}] liberty: tomorrow's notices and the meal are taegeuk blue, the birthday mugunghwa, the rest ink`, JSON.stringify(k.plates));
      }
      ok(/^rgba\(243, 238, 226, 0\.2\) 0px 0px 0px [\d.]+px inset$/.test(k.plate) && k.plate2 === k.plate,
        `[${width}] liberty: one thin paper line round every plate, the same on each (no hand-cut edge, no plate off register)`, JSON.stringify([k.plate, k.plate2]));
      ok(k.nowBg === 'rgb(232, 226, 210)' && k.nowBar === 'rgb(200, 70, 60)', `[${width}] liberty: the period now is bare paper with a seal-red bar on the left`, JSON.stringify([k.nowBg, k.nowBar]));
      ok(k.bday === null || k.bday === 'rgb(122, 51, 89)', `[${width}] liberty: a birthday today keeps its own panel colour`, String(k.bday));
      ok(/rgba\(232, 226, 210, 0\.72\)/.test(k.dock), `[${width}] liberty: the dock has a paper line round it`, k.dock);
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] liberty: the march stays in the free gap of the header`, JSON.stringify(k));
      ok((width < 1400 || k.people === 5) && k.people >= 1 && k.flags.length === k.people, `[${width}] liberty: one flag for each marcher (five on a wide board)`, JSON.stringify([k.people, k.flags.length]));
      ok(k.flags.every(f => f.cloth && f.taegeuk && f.gwae === GWAE && f.hoistLeft) && !k.flipped,
        `[${width}] liberty: every flag is a true taegukgi (geon top-left, ri bottom-left, gam top-right, gon bottom-right; hoist on the left, never mirrored)`, JSON.stringify(k.flags));
      ok(k.flags.every(f => f.top > k.margin * k.u), `[${width}] liberty: the flags stay inside the ink plate, below the paper margin`, JSON.stringify(k.flags.map(f => f.top / k.u)));
      ok(k.foot && k.seal === '대한독립' && k.sealRed && k.knife && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] liberty: the red seal and the carving knife sit in the corner, clear of the dock`, JSON.stringify(k));
      let mv = await moving(p);
      const want = [...Array(k.people).fill('flap'), ...Array(k.people).fill('manse')].sort();
      ok(mv.names.join() === want.join() && mv.props === 'transform', `[${width}] liberty: only the flags move (the stick sways, the cloth flaps), with transform alone`, JSON.stringify(mv));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-liberty.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] liberty: everything holds still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'liberty mock');
      k = await parts(p);
      ok(await vis(p, '#view-mock') && (!k.pen || k.pen.b <= k.top + 1), `[${width}] liberty mock day: the march kept clear of the boards`, JSON.stringify(k));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const big = await p.evaluate(() => { const e = document.querySelector('#play.big'); return e ? (getComputedStyle(e).backgroundImage.match(/url\(/g) || []).length : null; });
      ok(big === 0, `[${width}] liberty: nothing is drawn on the big play board`, String(big));
      await fits(p, 'liberty play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `liberty ${s}`);
        const m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5, `[${width}] liberty ${s}: text readable on every panel`, JSON.stringify(m));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await fits(p, 'liberty calendar');
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] liberty: the urgent banner shows`);
      await p.click('#btn-close');
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'liberty', `[${width}] liberty class time: the march and the seal go with the board, the print stays`);
      ok((await moving(p)).names.length === 0, `[${width}] liberty class time: nothing moves behind the cover`);
      await p.click('#btn-show');
      ok(await vis(p, '#deco') && (await moving(p)).names.length === want.length, `[${width}] liberty: the flags wave again when the board is shown`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.urls === 0 && k.frame === 'none' && k.zoneUrls === 0 && k.plate === 'none' && k.zoneBg !== 'rgb(123, 47, 56)' && (await moving(p)).names.length === 0, `[${width}] 자동 on 12/10: chalk again; no margin, plates, flags or seal left behind`, JSON.stringify([k.urls, k.zoneUrls, k.plate, k.foot]));
      ok(errs.length === 0, `[${width}] liberty: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 8/9~8/15 (광복절까지 한 주). 그 주에는 머리줄 D-day 에 광복절이 함께 보인다
    for (const [mo, day, want] of [[7, 8, 'chalk'], [7, 9, 'liberty'], [7, 15, 'liberty'], [7, 16, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${mo + 1}/${day}: ${want}`, await theme(p));
      if (day === 9) {
        const dd = await p.evaluate(() => document.querySelector('#ddays').textContent);
        ok(/광복절\s*D-6/.test(dd), '8/9: the header counts down to 광복절', dd);
        await fits(p, 'liberty by date');
        // 바탕 테마를 골라 보는 동안에는 광복이 아니다. 비가 와도 시기별 테마가 먼저다
        await p.selectOption('#theme-pick', 'night');
        ok(await theme(p) === 'night', '8/9: a picked base theme stays as it is');
        await p.selectOption('#theme-pick', '');
        await st(p, 'raining');
        const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
        ok(await theme(p) === 'liberty' && drops === 0, '8/9 while it rains: the season theme stays, no drops', String(drops));
      }
      ok(errs.length === 0, `${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[hangawi theme]');
  {
    // 한가위: 달빛 아래 빚어 놓은 오색 송편. 쪽빛 밤하늘(바탕), 송편 다섯 빛깔의 밝고 둥근 판(글자는 짙은 남색), 밤하늘 빛 지금 교시, 날마다 차오르는 달과 방아 찧는 토끼, 솔잎 위의 송편
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), night = rgb(v('--night'));
      const tt = document.querySelector('#tt-box'), on = q => [...document.querySelectorAll(q)].filter(shown).map(e => ratio(rgb(getComputedStyle(e).color), night));
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: tt ? ratio(rgb(v('--past')), rgb(getComputedStyle(tt).backgroundColor)) : 9, now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        // 밤하늘 위의 글자: 머리줄, 맨 아래 줄의 상태 글, 달력의 요일 줄
        head: Math.min(...on('#time, #date, #class-name, #ddays, #ddays b, #view-tag, .home-label, .cal-week span')),
        night: lum(night), darkest: Math.min(...zones.map(lum)), light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), B = document.querySelector('.board'), board = B.getBoundingClientRect(), u = B.clientWidth / 100;
      const end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle, #deco svg rect, #deco svg ellipse')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(z => z.getBoundingClientRect().width > 0 && !z.closest('[hidden]'));
      const top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dockEl = document.querySelector('#dock'), dock = dockEl.getBoundingClientRect();
      const now = document.querySelector('.tt .now, .mock-list .now'), z = getComputedStyle(document.querySelector('.zone-notice')), n = now && getComputedStyle(now);
      const bf = getComputedStyle(B, '::before'), today = document.querySelector('.zone-bday.today'), svg = document.querySelector('#deco svg'), lit = svg && svg.querySelector('path.lit');
      const bgOf = q => { const e = document.querySelector(q); return e && e.getBoundingClientRect().width > 0 && !e.closest('[hidden]') ? getComputedStyle(e).backgroundColor : null; };
      const disc = svg && svg.querySelector('circle[fill="var(--moon-dark)"]'), mx = parseFloat(B.style.getPropertyValue('--moon-x'));
      return { left, right, top, pen, u, board: { t: board.top, r: board.right, b: board.bottom },
        // 바탕: 그림 없이 달무리(radial-gradient)와 쪽빛(linear-gradient). 달무리는 달이 뜬 자리를 따라간다
        back: bf.backgroundImage, urls: (bf.backgroundImage.match(/url\(/g) || []).length, glowAt: mx, moonAt: disc ? (disc.getBoundingClientRect().left + disc.getBoundingClientRect().width / 2 - board.left - B.clientLeft) / B.clientWidth * 100 : null,
        // 판: 송편 빛깔, 둥근 모서리, 아래쪽 그늘 한 줄
        zoneBg: z.backgroundColor, zoneImg: z.backgroundImage, shade: z.boxShadow, r: parseFloat(z.borderTopLeftRadius) / u,
        plates: ['.zone-next', '.zone-more', '#ac-box', '#bday-box', '#meal-box', '#bottom', '#tt-box'].map(bgOf),
        nowBg: n && n.backgroundColor, nowInk: n && getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color, bday: today && getComputedStyle(today).backgroundColor,
        // 달: 음력 날짜, 밝은 쪽의 반타원 너비, 토끼(방아공이), 구름
        moon: svg ? +svg.dataset.moon : null, rx: lit ? +(/A([\d.]+) [\d.]+ 0 0 1 [\d.]+ [\d.]+Z$/.exec(lit.getAttribute('d')) || [0, -1])[1] : null,
        rabbit: document.querySelectorAll('#deco .pound').length, clouds: document.querySelectorAll('#deco .drift').length,
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), steam: foot.querySelectorAll('.steam').length, cakes: foot.querySelectorAll('path[fill^="var(--s-"]').length,
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName);
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    const WHITE = 'rgb(233, 227, 213)', SSUK = 'rgb(195, 210, 173)', PINK = 'rgb(235, 198, 200)', CHIJA = 'rgb(232, 215, 160)', JASAEK = 'rgb(205, 194, 222)';
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk', `[${width}] 12/10: chalk before picking hangawi`);

      await p.selectOption('#theme-pick', 'hangawi');
      const c = await tone(p);
      ok(await theme(p) === 'hangawi' && c.panel === '#e9e3d5' && c.light === 'light', `[${width}] picked hangawi; pale plates (a light theme)`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.tones >= 4,
        `[${width}] hangawi: dark text readable on every plate, light text readable on the night sky`, JSON.stringify(c));
      ok(c.night < .03 && c.darkest > .5, `[${width}] hangawi: a dark night sky behind pale plates`, JSON.stringify([c.night, c.darkest]));
      await fits(p, 'hangawi break');
      let k = await parts(p);
      ok(k.urls === 0 && /radial-gradient/.test(k.back) && /linear-gradient/.test(k.back), `[${width}] hangawi: the night sky is two gradients, nothing drawn`, k.back.slice(0, 120));
      ok(k.zoneBg === WHITE && k.zoneImg === 'none' && k.r > 1.3 && k.r < 1.7 && /^rgba\(39, 36, 64, 0\.09\) 0px -[\d.]+px 0px 0px inset$/.test(k.shade),
        `[${width}] hangawi: plates are round and plain, with one soft shade along the bottom (no line round them)`, JSON.stringify([k.zoneBg, k.zoneImg, k.r, k.shade]));
      {
        const [next, more, ac, bday, meal, bottom, tt] = k.plates, is = (c, want) => !c || want.includes(c);
        ok(is(next, [SSUK]) && is(more, [JASAEK]) && is(ac, [CHIJA]) && is(bday, [PINK, 'rgb(240, 181, 192)']) && is(meal, [WHITE]) && is(bottom, [SSUK]) && is(tt, [JASAEK]),
          `[${width}] hangawi: the five songpyeon colours (white, mugwort, pink, gardenia, purple) on their plates`, JSON.stringify(k.plates));
      }
      ok(k.nowBg === 'rgb(38, 45, 90)' && k.nowInk === 'rgb(246, 231, 173)', `[${width}] hangawi: the period now is a night-sky band with moonlight text`, JSON.stringify([k.nowBg, k.nowInk]));
      ok(k.bday === null || k.bday === 'rgb(240, 181, 192)', `[${width}] hangawi: a birthday today keeps its own plate colour`, String(k.bday));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] hangawi: the moon and clouds stay in the free gap of the header`, JSON.stringify(k));
      ok(k.moon === null || (k.moon === 15 && k.rx === 2.05 && k.rabbit === 1), `[${width}] hangawi picked outside the week: a full moon with the rabbit`, JSON.stringify([k.moon, k.rx, k.rabbit]));
      ok((width < 1400 || (k.moon === 15 && k.clouds === 2)) && (k.moon === null || Math.abs(k.glowAt - k.moonAt) < 1.5), `[${width}] hangawi: the glow in the sky sits behind the moon (two clouds on a wide board)`, JSON.stringify([k.moon, k.clouds, k.glowAt, k.moonAt]));
      ok(k.foot && k.steam === 3 && k.cakes === 3 && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] hangawi: three songpyeon on a dish sit in the corner, clear of the dock`, JSON.stringify(k));
      let mv = await moving(p);
      const want = [...Array(k.clouds).fill('drift'), ...Array(k.rabbit).fill('pound'), ...Array(k.steam).fill('steam')].sort();
      ok(mv.names.join() === want.join() && ['opacity,transform', 'transform,opacity'].includes(mv.props), `[${width}] hangawi: only the clouds, the mallet and the steam move, with transform and opacity alone`, JSON.stringify(mv));
      if (width === 1400) {
        await p.locator('.board').screenshot({ path: `${out}/w-hangawi.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] hangawi: everything holds still when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'hangawi mock');
      k = await parts(p);
      ok(await vis(p, '#view-mock') && (!k.pen || k.pen.b <= k.top + 1), `[${width}] hangawi mock day: the moon kept clear of the boards`, JSON.stringify(k));
      let m = await tone(p);
      ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] hangawi mock day: text readable`, JSON.stringify(m));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      await fits(p, 'hangawi play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `hangawi ${s}`);
        m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] hangawi ${s}: text readable on every plate and in the header`, JSON.stringify(m));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await fits(p, 'hangawi calendar');
        m = await tone(p);
        ok(m.head >= 4.5, `[${width}] hangawi calendar: the weekday row is readable on the night sky`, JSON.stringify(m.head));
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] hangawi: the urgent banner shows`);
      await p.click('#btn-close');
      await sim(p, 'class');
      const cover = await p.evaluate(() => getComputedStyle(document.querySelector('.board'), '::before').backgroundImage);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'hangawi' && !/radial-gradient/.test(cover),
        `[${width}] hangawi class time: the moon, its glow and the dish go with the board, the night sky stays`, cover.slice(0, 80));
      ok([...new Set((await moving(p)).names)].join() === 'cv-drift' && (await moving(p)).names.length === 2, `[${width}] hangawi class time: nothing of the theme moves behind the cover, only the cover's two clouds`, JSON.stringify(await moving(p)));
      await p.click('#btn-show');
      ok(await vis(p, '#deco') && (await moving(p)).names.length === want.length, `[${width}] hangawi: the clouds drift again when the board is shown`);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.back === 'none' && k.shade === 'none' && k.zoneBg !== WHITE && (await moving(p)).names.length === 0, `[${width}] 자동 on 12/10: chalk again; no sky, plates, moon or dish left behind`, JSON.stringify([k.back, k.shade, k.zoneBg]));
      ok(errs.length === 0, `[${width}] hangawi: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 음력 8/8~8/15. 2027년에는 9/8~9/15(추석 9/15), 2028년에는 9/26~10/3(추석이 개천절과 겹친다). 달은 날마다 차오른다
    const rx = {};
    for (const [y, mo, day, want, moon] of [[2027, 8, 7, 'chalk', 0], [2027, 8, 8, 'hangawi', 8], [2027, 8, 11, 'hangawi', 11], [2027, 8, 14, 'hangawi', 14], [2027, 8, 15, 'hangawi', 15], [2027, 8, 16, 'chalk', 0],
      [2028, 8, 25, 'chalk', 0], [2028, 8, 26, 'hangawi', 8], [2028, 9, 3, 'hangawi', 15], [2028, 9, 4, 'hangul', 0]]) { // 2028년에는 추석 다음 날부터 한글날 테마다
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(y, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${y}/${mo + 1}/${day}: ${want}`, await theme(p));
      if (want === 'hangawi') {
        const k = await parts(p);
        ok(k.moon === moon && k.rabbit === (moon >= 14 ? 1 : 0), `${y}/${mo + 1}/${day}: the moon is ${moon} days old${moon >= 14 ? ', the rabbit is out' : ', no rabbit yet'}`, JSON.stringify([k.moon, k.rx, k.rabbit]));
        if (y === 2027) rx[moon] = k.rx;
        await fits(p, `hangawi ${y}/${mo + 1}/${day}`);
      }
      if (y === 2027 && day === 14) {
        const dd = await p.evaluate(() => document.querySelector('#ddays').textContent);
        ok(/추석\s*D-1/.test(dd), '9/14: the header counts down to 추석', dd);
        // 바탕 테마를 골라 보는 동안에는 한가위가 아니다. 비가 와도 시기별 테마가 먼저다
        await p.selectOption('#theme-pick', 'night');
        ok(await theme(p) === 'night', '9/14: a picked base theme stays as it is');
        await p.selectOption('#theme-pick', '');
        await st(p, 'raining');
        const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
        ok(await theme(p) === 'hangawi' && drops === 0, '9/14 while it rains: the season theme stays, no drops', String(drops));
      }
      ok(errs.length === 0, `${y}/${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    ok(rx[8] < .1 && rx[8] < rx[11] && rx[11] < rx[14] && rx[14] < rx[15] && rx[15] === 2.05, 'the moon fills day by day: a half moon on the 8th, full on the 15th', JSON.stringify(rx));
    // 음력 달력을 모르는 기기: 추석 날짜 표에서 거꾸로 센다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.addInitScript(() => { const F = Intl.DateTimeFormat; const G = function (l, o) { if (String(l).includes('dangi')) throw new RangeError('no dangi'); return new F(l, o); }; G.supportedLocalesOf = F.supportedLocalesOf; G.prototype = F.prototype; Intl.DateTimeFormat = G; });
      await p.clock.install({ time: new Date(2027, 8, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const k = await parts(p);
      ok(await theme(p) === 'hangawi' && k.moon === 10, 'without a lunar calendar: 9/10/2027 is still hangawi, the moon 10 days old (counted back from the table)', JSON.stringify([await theme(p), k.moon]));
      await p.close();
    }
  }
  console.log('[hangul theme]');
  {
    // 한글날: 청자 빛 한지에 붓으로 쓴 큰 ㄱ. 가로획은 본문 위, 세로획은 본문과 시간표 사이, 지금 교시는 세로획 곁의 주홍 점(ㆍ). 빛깔은 청자·미색·먹·주홍 넷:
    // 판은 종이 낱장(가까운 날의 공지일수록 밝다. 방과후 휴강만 치자, 생일만 홍화), 머리줄에는 상감처럼 박은 훈민정음 글자(지금은 쓰지 않는 글자만 주홍), 아래 구석에는 둥근 벼루와 붓
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), paper = rgb('#a4b9ad'); // 한지의 가장 짙은 자리(아래쪽)
      const tt = document.querySelector('#tt-box'), on = q => [...document.querySelectorAll(q)].filter(shown).map(e => ratio(rgb(getComputedStyle(e).color), paper));
      return { zones: zones.length, tones: new Set(zones.map(z => z.join())).size, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: tt ? ratio(rgb(v('--past')), rgb(getComputedStyle(tt).backgroundColor)) : 9, now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        // 한지 위의 글자: 머리줄, 맨 아래 줄의 상태 글, 달력의 요일 줄
        head: Math.min(...on('#time, #date, #class-name, #ddays, #ddays b, #view-tag, .home-label, .cal-week span')),
        paper: lum(rgb(v('--jade'))), darkest: Math.min(...zones.map(lum)), light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      const head = document.querySelector('#head'), B = document.querySelector('.board'), board = B.getBoundingClientRect(), u = B.clientWidth / 100;
      const end = head.querySelector('.head-end'), seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const drawn = [...document.querySelectorAll('#deco svg path, #deco svg circle')].map(e => e.getBoundingClientRect());
      const pen = drawn.length ? { l: Math.min(...drawn.map(r => r.left)), r: Math.max(...drawn.map(r => r.right)), t: Math.min(...drawn.map(r => r.top)), b: Math.max(...drawn.map(r => r.bottom)) } : null;
      const zones = [...document.querySelectorAll('.zone')].filter(seen), top = Math.min(...zones.map(z => z.getBoundingClientRect().top));
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dock = document.querySelector('#dock').getBoundingClientRect();
      const main = document.querySelector('.main'), M = main.getBoundingClientRect(), tt = document.querySelector('#tt-box'), T = tt.getBoundingClientRect(), ttOn = seen(tt);
      const ga = getComputedStyle(main, '::before'), se = getComputedStyle(tt, '::before');
      const now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now), dot = now && getComputedStyle(now, '::before'), N = now && now.getBoundingClientRect();
      const z0 = [...document.querySelectorAll('.zone-notice, .closing-main, .mock-now, .zones > .zone')].filter(seen)[0], z = getComputedStyle(z0);
      const bf = getComputedStyle(B, '::before'), today = document.querySelector('.zone-bday.today'), svg = document.querySelector('#deco svg');
      const bgOf = q => { const e = document.querySelector(q); return seen(e) ? getComputedStyle(e).backgroundColor : null; };
      const tiles = s => (s.backgroundImage.match(/url\("data:image\/svg\+xml/g) || []).length;
      return { left, right, top, pen, u, board: { t: board.top, r: board.right, b: board.bottom },
        // 바탕: 청자 빛 한지. 닥 섬유의 결 한 장(되풀이), 볕 든 자리, 위아래의 옅은 짙기 차이
        back: bf.backgroundImage, urls: (bf.backgroundImage.match(/url\(/g) || []).length, grain: (bf.backgroundImage.match(/url\("data:image\/svg\+xml/g) || []).length,
        // 판: 물들인 종이 낱장. 모서리가 거의 모나고, 아래에 종이 두께만큼의 그늘 한 줄
        zoneBg: z.backgroundColor, zoneImg: z.backgroundImage, shade: z.boxShadow, r: parseFloat(z.borderTopLeftRadius) / u,
        plates: ['.zone-next', '.zone-more', '#ac-box', '#bday-box', '#meal-box', '#bottom', '#tt-box'].map(bgOf),
        // 제목은 그 종이를 물들인 물감의 짙은 빛: 치자 종이에는 황토빛, 홍화 종이에는 주홍
        titles: ['#ac-box .zone-title', '#bday-box .zone-title'].map(q => { const e = document.querySelector(q); return seen(e) ? getComputedStyle(e).color : null; }),
        nowBg: n && n.backgroundColor, nowInk: n && getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color, bday: today && seen(today) ? getComputedStyle(today).backgroundColor : null,
        // ㄱ: 가로획(본문 위)은 늘 있고, 꺾임과 세로획(시간표 왼쪽)은 시간표가 보일 때만 있다
        ttOn, ga: ga.content !== 'none' && ga.content !== 'normal' ? { tiles: tiles(ga), h: parseFloat(ga.height) / u, above: -parseFloat(ga.top) / u, w: parseFloat(ga.width) / M.width, turn: ga.transform !== 'none' } : null,
        se: ttOn && se.content !== 'none' && se.content !== 'normal' ? { tiles: tiles(se), w: parseFloat(se.width) / u, h: parseFloat(se.height) / T.height, l: T.left + parseFloat(se.left) } : null,
        gutter: ttOn ? (T.left - M.right) / u : null, mainR: M.right, ttL: T.left,
        // 주홍 점: 세로획 곁, 본문과 시간표 사이
        dot: dot && dot.content !== 'none' && dot.content !== 'normal' ? { bg: dot.backgroundColor, w: parseFloat(dot.width) / u, round: dot.borderTopLeftRadius, l: N.left + now.clientLeft + parseFloat(dot.left), r: N.left + now.clientLeft + parseFloat(dot.left) + parseFloat(dot.width),
          mid: parseFloat(dot.top) + parseFloat(dot.marginTop) + parseFloat(dot.height) / 2, rowMid: now.clientHeight / 2 } : null,
        // 훈민정음 글자: 스물여덟 자, 좁으면 닿소리 열일곱 자, 더 좁으면 홀소리 열한 자. 지금은 쓰지 않는 글자(ㆁ ㆆ ㅿ ㆍ)만 주홍
        jamo: svg ? +svg.dataset.jamo : null, letters: svg ? svg.querySelectorAll(':scope > g').length : 0, yet: document.querySelectorAll('#deco .yet').length,
        yetInk: [...new Set([...document.querySelectorAll('#deco .yet [stroke], #deco .yet [fill]:not([fill=none])')].map(e => e.getAttribute('stroke') || e.getAttribute('fill')))].join(),
        inlay: [...new Set([...document.querySelectorAll('#deco svg > g > g:not(.yet) [stroke], #deco svg > g > g:not(.yet) [fill]:not([fill=none])')].map(e => e.getAttribute('stroke') || e.getAttribute('fill')))].join(),
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), brush: foot.querySelectorAll('path[stroke="var(--bamboo)"]').length, stone: foot.querySelectorAll('ellipse[fill="var(--stone)"]').length,
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName);
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    const DAK = 'rgb(238, 234, 221)', OK = 'rgb(220, 231, 222)', BI = 'rgb(203, 219, 208)', CHIJA = 'rgb(235, 227, 196)', HONG = 'rgb(237, 220, 212)', ROSE = 'rgb(239, 208, 196)';
    const OCHRE = 'rgb(111, 71, 9)', JUHONG = 'rgb(154, 47, 23)';
    const YET = { 28: 4, 17: 3, 8: 1 }; // 스물여덟 자, 닿소리 열일곱 자, 기본자 여덟(ㄱ ㄴ ㅁ ㅅ ㅇ ㆍ ㅡ ㅣ)
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk', `[${width}] 12/10: chalk before picking hangul`);

      await p.selectOption('#theme-pick', 'hangul');
      const c = await tone(p);
      ok(await theme(p) === 'hangul' && c.panel === '#eeeadd' && c.light === 'light', `[${width}] picked hangul; paper panels (a light theme)`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.tones >= 4,
        `[${width}] hangul: ink text readable on every sheet and on the celadon paper`, JSON.stringify(c));
      ok(c.paper > .4 && c.paper < .55 && c.darkest > .6, `[${width}] hangul: celadon paper behind paler sheets`, JSON.stringify([c.paper, c.darkest]));
      await fits(p, 'hangul break');
      let k = await parts(p);
      ok(k.urls === 1 && k.grain === 1 && /radial-gradient/.test(k.back) && /linear-gradient/.test(k.back), `[${width}] hangul: the celadon paper is one tile of paper fibres over two gradients`, k.back.slice(0, 60) + ' … ' + k.back.slice(-160));
      ok(k.zoneBg === DAK && k.zoneImg === 'none' && k.r > .4 && k.r < .6 && /^rgba\(31, 42, 40, 0\.14\) 0px [\d.]+px 0px 0px$/.test(k.shade),
        `[${width}] hangul: sheets are nearly square and plain, with one thin shade under them (no line round them)`, JSON.stringify([k.zoneBg, k.zoneImg, k.r, k.shade]));
      {
        const [next, more, ac, bday, meal, bottom, tt] = k.plates, is = (c, want) => !c || want.includes(c);
        ok(is(next, [OK]) && is(more, [BI]) && is(ac, [CHIJA]) && is(bday, [HONG, ROSE]) && is(meal, [DAK]) && is(bottom, [OK]) && is(tt, [DAK]),
          `[${width}] hangul: notices go from ivory to pale jade to jade (nearer days are brighter); only the no-class sheet is gardenia and the birthday sheet safflower`, JSON.stringify(k.plates));
        ok((!ac || k.titles[0] === OCHRE) && (!bday || k.titles[1] === JUHONG), `[${width}] hangul: a title is written in the deep tone of its sheet's dye (ochre on gardenia, vermilion on safflower)`, JSON.stringify(k.titles));
      }
      ok(k.nowBg === 'rgb(31, 42, 40)' && k.nowInk === 'rgb(241, 236, 221)', `[${width}] hangul: the period now is an ink band with paper-coloured text`, JSON.stringify([k.nowBg, k.nowInk]));
      ok(k.bday === null || k.bday === ROSE, `[${width}] hangul: a birthday today keeps its own sheet colour`, String(k.bday));
      // 붓으로 쓴 ㄱ: 가로획은 본문 너비만큼, 세로획은 시간표 높이만큼. 저마다 머리·몸·끝 세 토막
      ok(k.ga && k.ga.tiles === 3 && k.ga.h > 1.1 && k.ga.h < 1.3 && k.ga.above > 1.7 && k.ga.above < 2.1 && k.ga.w > .99 && k.ga.turn,
        `[${width}] hangul: the brushed ㅡ runs above the whole main column, a touch raised to the right`, JSON.stringify(k.ga));
      ok(k.ttOn && k.se && k.se.tiles === 3 && k.se.w > 3.6 && k.se.w < 4 && k.se.h > .98 && k.se.l > k.mainR - 2.2 * k.u && k.se.l < k.mainR + 1,
        `[${width}] hangul: with the timetable the stroke turns down the gutter and makes ㄱ`, JSON.stringify([k.ttOn, k.se, k.mainR]));
      ok(k.gutter > 3 && k.gutter < 3.4, `[${width}] hangul: the gutter between the main column and the timetable is wide enough for the stroke and the dot`, String(k.gutter));
      ok(k.dot && k.dot.bg === 'rgb(184, 58, 34)' && k.dot.w > .9 && k.dot.w < 1.1 && k.dot.round === '50%' && k.dot.l >= k.mainR && k.dot.r <= k.ttL + 1 && Math.abs(k.dot.mid - k.dot.rowMid) < 1.5,
        `[${width}] hangul: a vermilion dot beside the stroke marks the period now (in the gutter, level with the row)`, JSON.stringify([k.dot, k.mainR, k.ttL]));
      ok(!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1 && k.pen.b <= k.top + 1 && k.pen.t >= k.board.t), `[${width}] hangul: the letters stay in the free gap of the header`, JSON.stringify(k));
      ok(k.jamo === null ? k.letters === 0 && k.yet === 0 : YET[k.jamo] === k.yet && k.letters === k.jamo && k.yetInk === 'var(--juhong)' && k.inlay === 'var(--inlay)',
        `[${width}] hangul: ${k.jamo || 'no'} letters of Hunminjeongeum inlaid in ivory; only the lost ones are vermilion`, JSON.stringify([k.jamo, k.letters, k.yet, k.yetInk, k.inlay]));
      ok(k.foot && k.brush === 1 && k.stone === 1 && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] hangul: a round inkstone and a brush sit in the corner, clear of the dock`, JSON.stringify(k));
      let mv = await moving(p);
      const want = ['araea', 'geut-ga', 'geut-se', ...Array(k.yet).fill('yetgeul')].sort();
      ok(mv.names.join() === want.join() && mv.props.split(',').every(n => ['clipPath', 'opacity', 'transform'].includes(n)),
        `[${width}] hangul: only the stroke (once), the dot and the lost letters move, with clip-path, transform and opacity alone`, JSON.stringify(mv));
      if (width === 1400) {
        ok(k.jamo >= 17, '[1400] hangul: a wide board has room for at least the seventeen consonants', String(k.jamo));
        await p.locator('.board').screenshot({ path: `${out}/w-hangul.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] hangul: everything holds still when motion is reduced`);
        k = await parts(p);
        ok(k.ga && k.se && k.dot, `[${width}] hangul: the stroke and the dot are still drawn when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      // 시간표를 옆으로 넘겨 내일 것을 보면 지금 교시가 없으니 점도 없다 (획은 그대로)
      await st(p, 'mock');
      await fits(p, 'hangul mock');
      k = await parts(p);
      ok(await vis(p, '#view-mock') && (!k.pen || k.pen.b <= k.top + 1) && k.ga && !k.ttOn && !k.se && !k.dot, `[${width}] hangul mock day: only ㅡ is left (no timetable column, so no ㄱ and no dot)`, JSON.stringify([k.ttOn, k.ga, k.se, k.dot]));
      let m = await tone(p);
      ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5 && m.now >= 7, `[${width}] hangul mock day: text readable`, JSON.stringify(m));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      await fits(p, 'hangul play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `hangul ${s}`);
        m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] hangul ${s}: text readable on every sheet and in the header`, JSON.stringify(m));
        k = await parts(p);
        // 머리줄의 빈 곳이 좁아지면 글자 수를 줄인다. 가장 적을 때도 닿소리가 있어 글자로 읽힌다(기본자 여덟)
        ok(k.jamo === null || (YET[k.jamo] === k.yet && k.letters === k.jamo && (!k.pen || (k.pen.l >= k.left - 1 && k.pen.r <= k.right + 1))), `[${width}] hangul ${s}: ${k.jamo || 'no'} letters fit the gap left in the header`, JSON.stringify([k.jamo, k.letters, k.yet, k.left, k.right, k.pen]));
        ok(k.ga && (k.ttOn ? k.se : !k.se && !k.dot), `[${width}] hangul ${s}: ${k.ttOn ? 'ㄱ beside the timetable' : 'ㅡ alone, without the timetable'}`, JSON.stringify([k.ttOn, k.ga, k.se, k.dot]));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await fits(p, 'hangul calendar');
        m = await tone(p);
        ok(m.head >= 4.5, `[${width}] hangul calendar: the weekday row is readable on the celadon paper`, JSON.stringify(m.head));
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] hangul: the urgent banner shows`);
      await p.click('#btn-close');
      await sim(p, 'class');
      const cover = await p.evaluate(() => getComputedStyle(document.querySelector('.board'), '::before').backgroundImage);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'hangul' && /linear-gradient/.test(cover),
        `[${width}] hangul class time: the stroke, the letters and the inkstone go with the board, the celadon paper stays`, cover.slice(0, 80));
      ok((await moving(p)).names.length === 0, `[${width}] hangul class time: nothing moves behind the cover`);
      await p.click('#btn-show');
      mv = await moving(p);
      ok(await vis(p, '#deco') && mv.names.includes('geut-ga') && mv.names.includes('geut-se') && mv.names.includes('araea'), `[${width}] hangul: ㄱ is written again when the board is shown`, JSON.stringify(mv.names));
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && await chalkOnly(p) && !k.foot && k.back === 'none' && k.shade === 'none' && !k.ga && !k.se && !k.dot && k.gutter < 1.2 && k.zoneBg !== DAK && (await moving(p)).names.length === 0,
        `[${width}] 자동 on 12/10: chalk again; no paper, stroke, dot, letters or inkstone left behind`, JSON.stringify([k.back, k.shade, k.zoneBg, k.ga, k.se, k.dot, k.gutter]));
      ok(errs.length === 0, `[${width}] hangul: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 10/3~10/9(한글날까지 한 주). 추석이 10/3 인 2028년에는 그날까지 한가위가 먼저고, 10/4 부터 한글날이다
    for (const [y, mo, day, want] of [[2027, 9, 2, 'chalk'], [2027, 9, 3, 'hangul'], [2027, 9, 6, 'hangul'], [2027, 9, 9, 'hangul'], [2027, 9, 10, 'chalk'], [2028, 9, 3, 'hangawi'], [2028, 9, 4, 'hangul'], [2028, 9, 9, 'hangul'], [2028, 9, 10, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(y, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${y}/${mo + 1}/${day}: ${want}`, await theme(p));
      if (want === 'hangul') {
        const k = await parts(p);
        ok(k.ga && k.se && k.dot && k.foot, `${y}/${mo + 1}/${day}: ㄱ, the dot and the inkstone are drawn`, JSON.stringify([k.ga, k.se, k.dot, k.foot]));
        await fits(p, `hangul ${y}/${mo + 1}/${day}`);
      }
      if (y === 2027 && day === 6) {
        const dd = await p.evaluate(() => document.querySelector('#ddays').textContent);
        ok(/한글날\s*D-3/.test(dd), '10/6: the header counts down to 한글날', dd);
        // 바탕 테마를 골라 보는 동안에는 한글날이 아니다. 비가 와도 시기별 테마가 먼저다
        await p.selectOption('#theme-pick', 'night');
        ok(await theme(p) === 'night', '10/6: a picked base theme stays as it is');
        await p.selectOption('#theme-pick', '');
        await st(p, 'raining');
        const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
        ok(await theme(p) === 'hangul' && drops === 0, '10/6 while it rains: the season theme stays, no drops', String(drops));
        await st(p, 'raining', false);
        // 방과 후에는 다음 날 시간표라 지금 교시가 없다: 획은 그대로, 점은 없다
        await sim(p, 'after');
        const a = await parts(p);
        ok(a.ga && (!a.ttOn || (a.se && !a.dot)), '10/6 after school: the stroke stays, no dot without a period now', JSON.stringify([a.ttOn, a.se, a.dot]));
      }
      ok(errs.length === 0, `${y}/${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[maple theme]');
  {
    // 단풍: 칠판 한 장이 종이를 오려 겹친 가을 산. 단풍은 산꼭대기에서부터 내려오므로 높은 겹일수록 먼저 물들고, 열흘 동안 날마다 조금씩 더 물든다.
    // 바탕은 가을 하늘과 산등성이 일곱 겹(#ridges), 머리줄의 빈 곳에는 가장 높은 봉우리와 케이블카, 판은 줄도 그림도 없는 미색 종이 카드, 아래 구석에는 대빗자루와 낙엽 더미
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    // 물드는 차례(board.html 의 LEAF_TONES)와 높이·날에 따른 물든 정도(leafStage)
    const TONES = ['#7f9a66', '#a7ab67', '#d8b65c', '#d49154', '#c5704a', '#ae4c3b', '#8b3b31', '#8b5f4c', '#93827a'];
    const toneAt = stage => {
      const t = Math.max(0, Math.min(TONES.length - 1, stage)), i = Math.min(TONES.length - 2, Math.floor(t)), f = t - i, at = (c, k) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
      return '#' + [0, 1, 2].map(k => Math.round(at(TONES[i], k) + (at(TONES[i + 1], k) - at(TONES[i], k)) * f).toString(16).padStart(2, '0')).join('');
    };
    const stageOf = (alt, day) => 3.2 + day * .33 - (1 - alt) * 5;
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), tt = document.querySelector('#tt-box');
      // 판 밖의 글자: 머리줄과 달력의 요일 줄은 하늘 위(가장 짙은 자리는 맨 위), 맨 아래 줄의 상태 글은 가장 가까운 산 위
      const sky = rgb('#b3cedb'), low = document.querySelector('#ridges [data-ridge="6"]'), ground = low ? rgb(low.getAttribute('fill')) : sky;
      const on = (q, bg) => [...document.querySelectorAll(q)].filter(shown).map(e => ratio(rgb(getComputedStyle(e).color), bg));
      return { zones: zones.length, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: tt ? ratio(rgb(v('--past')), rgb(getComputedStyle(tt).backgroundColor)) : 9, now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        head: Math.min(9, ...on('#time, #date, #class-name, #ddays, #ddays b, #view-tag, .cal-week span', sky), ...on('.home-label', ground)),
        darkest: zones.length ? Math.min(...zones.map(lum)) : 1, light: root.colorScheme, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      // 길이는 칠판의 테두리 안쪽을 기준으로 잰다(산이 놓이는 자리. 단위는 그 너비의 1%)
      const head = document.querySelector('#head'), B = document.querySelector('.board'), outer = B.getBoundingClientRect(), u = B.clientWidth / 100;
      const board = { left: outer.left + B.clientLeft, top: outer.top + B.clientTop, width: B.clientWidth, height: B.clientHeight, right: outer.left + B.clientLeft + B.clientWidth, bottom: outer.top + B.clientTop + B.clientHeight };
      const end = head.querySelector('.head-end'), seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const texts = [...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).concat([...end.children].filter(seen));
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const zones = [...document.querySelectorAll('.zone')].filter(seen), top = zones.length ? Math.min(...zones.map(z => z.getBoundingClientRect().top)) : null;
      const box = e => { const r = e.getBoundingClientRect(); return { l: (r.left - board.left) / u, r: (r.right - board.left) / u, t: (r.top - board.top) / u, b: (r.bottom - board.top) / u }; };
      const union = list => list.length ? list.map(box).reduce((a, c) => ({ l: Math.min(a.l, c.l), r: Math.max(a.r, c.r), t: Math.min(a.t, c.t), b: Math.max(a.b, c.b) })) : null;
      const R = document.querySelector('#ridges'), svg = R.querySelector('svg'), rr = R.getBoundingClientRect();
      const ridges = svg ? [...svg.querySelectorAll('[data-ridge]')].map(e => ({ i: +e.dataset.ridge, fill: e.getAttribute('fill'), stage: +e.dataset.stage, t: box(e).t })) : [];
      const peakG = svg && svg.querySelector('[data-peak]'), layers = peakG ? [...peakG.querySelectorAll('[data-peak-alt]')] : [], car = svg && svg.querySelector('[data-car]');
      const z0 = [...document.querySelectorAll('.zone-notice, .closing-main, .mock-now, .zones > .zone')].filter(seen)[0], z = z0 && getComputedStyle(z0);
      const now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now);
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dock = document.querySelector('#dock').getBoundingClientRect(), bf = getComputedStyle(B, '::before');
      const trees = svg ? [...svg.querySelectorAll('[data-tree]')] : [], keep = [document.querySelector('#btn-show'), document.querySelector('#dock')].filter(seen).map(e => e.getBoundingClientRect());
      const hit = (a, c) => a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top, label = document.querySelector('.home-label'), timer = getComputedStyle(document.querySelector('#cover-timer'));
      return { u, gapL: (left - board.left) / u, gapR: (right - board.left) / u, top: top === null ? null : (top - board.top) / u, textB: (Math.max(...texts.map(e => e.getBoundingClientRect().bottom)) - board.top) / u,
        // 산: 칠판을 다 덮는 한 장. 길이의 단위는 칠판 너비의 1%
        shown: !R.hidden, under: B.firstElementChild === R && getComputedStyle(R).pointerEvents === 'none', cover: Math.abs(rr.left - board.left) < 1 && Math.abs(rr.top - board.top) < 1 && Math.abs(rr.width - board.width) < 2 && Math.abs(rr.height - board.height) < 2,
        box: svg ? svg.getAttribute('viewBox') : null, ratio: B.clientHeight / B.clientWidth * 100, day: svg ? +svg.dataset.day : null, ridges,
        // 봉우리: 종이 세 겹. 케이블카는 자리가 넉넉할 때만
        peak: union(layers), peakH: peakG ? +peakG.dataset.peak : null, peakStages: layers.map(e => +e.dataset.stage), peakFills: layers.map(e => e.getAttribute('fill')), peakSeen: peakG ? getComputedStyle(peakG).opacity : null,
        car: !!car, carSeen: car ? getComputedStyle(car).opacity : null, gondola: svg ? svg.querySelectorAll('.gondola').length : 0, snow: svg ? svg.querySelectorAll('[data-snow]').length : 0,
        trees: trees.length, pines: trees.filter(t => t.dataset.tree === 'pine').length, treeHit: trees.filter(t => keep.some(k => hit(t.getBoundingClientRect(), k))).length,
        deco: document.querySelector('#deco').children.length, back: bf.backgroundImage,
        // 판: 미색 종이 카드. 줄 없이, 아래에 종이 두께만큼의 그늘 한 줄
        zoneBg: z ? z.backgroundColor : null, zoneImg: z ? z.backgroundImage : null, shade: z ? z.boxShadow : null, r: z ? parseFloat(z.borderTopLeftRadius) / u : null,
        nowBg: n && n.backgroundColor, nowInk: n && getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color,
        labelT: seen(label) ? box(label).t : null, timerBg: timer.backgroundColor,
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), flit: foot.querySelectorAll('.flit').length, broom: foot.querySelectorAll('path[stroke="#b08a4e"]').length,
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { r: board.right, b: board.bottom } };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName);
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    // 달력을 펼치고 접을 때 봉우리가 스르르 사라지고 나타난다: 그 바뀜을 끝까지 돌린 뒤에 본다
    const settle = p => p.evaluate(() => document.getAnimations().filter(a => !a.animationName).forEach(a => a.finish()));
    const PAPER = 'rgb(244, 236, 219)';
    // 산등성이 일곱 겹이 그날의 빛깔로 그려졌는가: 위에서 아래로 덜 물들고, 겹마다 고른 한 빛깔
    const mountain = (k, day) => k.shown && k.cover && k.ridges.length === 7 && k.day === day && Math.abs(+k.box.split(' ')[3] - k.ratio) < .02 && k.box.startsWith('0 0 100 ')
      && k.ridges.every((r, i) => r.i === i && Math.abs(r.stage - stageOf(1 - i / 6, day)) < .006 && r.fill === toneAt(+stageOf(1 - i / 6, day).toFixed(6)) && (!i || (r.stage < k.ridges[i - 1].stage && r.t > k.ridges[i - 1].t)));
    // 봉우리는 머리줄의 빈 곳에: 글자를 가리지 않고, 먼 산보다 높이 솟고, 산등성이보다 먼저 물든다
    const summit = k => {
      const room = k.gapR - k.gapL - 3;
      if (room < 7) return !k.peak && !k.car;
      return !!k.peak && k.peak.l >= k.gapL && k.peak.r <= k.gapR && k.peak.t >= 0 && k.peak.t < k.ridges[0].t - 1 && Math.abs(k.peakH - Math.min(room / 2, 15.5)) < .3
        && k.peakStages.length === 3 && k.peakStages[0] > k.peakStages[1] && k.peakStages[1] > k.peakStages[2] && k.peakStages[2] > k.ridges[0].stage
        && k.peakFills.every((f, i) => f === toneAt(k.peakStages[i]) || f === toneAt(+stageOf([1.34, 1.18, 1.06][i], k.day).toFixed(6)))
        && k.car === (k.peakH >= 9) && k.gondola === (k.car ? 1 : 0);
    };
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk', `[${width}] 12/10: chalk before picking maple`);
      let k = await parts(p);
      ok(!k.shown && k.ridges.length === 0, `[${width}] 12/10: no mountain outside the theme`, JSON.stringify([k.shown, k.ridges.length]));

      await p.selectOption('#theme-pick', 'maple');
      const c = await tone(p);
      ok(await theme(p) === 'maple' && c.panel === '#f4ecdb' && c.light === 'light', `[${width}] picked maple; paper cards (a light theme)`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.darkest > .65,
        `[${width}] maple: text readable on every card, on the sky and on the nearest hill`, JSON.stringify(c));
      await fits(p, 'maple break');
      k = await parts(p);
      // 11/1~11/10 이 아닌 날에 고르면 한창때(엿새째)의 산
      ok(mountain(k, 5) && k.under && /^linear-gradient/.test(k.back) && !/url\(/.test(k.back), `[${width}] maple: an autumn sky and seven paper ridges behind everything else, each one flat colour, turning from the top (picked off-season: the sixth day)`, JSON.stringify([k.shown, k.cover, k.box, k.ratio, k.day, k.ridges, k.back.slice(0, 60)]));
      ok(k.ridges[0].t >= k.textB - .05 && k.ridges[1].t < k.top && k.ridges[6].t > k.top + 20 && (k.labelT === null || k.ridges[6].t < k.labelT),
        `[${width}] maple: the far ridges sit between the header text and the cards; the nearest hill lies behind the bottom row`, JSON.stringify([k.textB, k.top, k.labelT, k.ridges.map(r => +r.t.toFixed(2))]));
      ok(summit(k), `[${width}] maple: the highest peak stands in the free gap of the header, three paper layers that turned before the ridges${k.car ? ', with a cable car' : ''}`, JSON.stringify([k.gapL, k.gapR, k.peak, k.peakH, k.peakStages, k.peakFills, k.car, k.gondola]));
      ok(k.snow === 0 && k.trees === 0 && k.deco === 0, `[${width}] maple: no snow cap on the sixth day, no trees between the cards, nothing else in the header`, JSON.stringify([k.snow, k.trees, k.deco]));
      ok(k.zoneBg === PAPER && k.zoneImg === 'none' && k.r > .6 && k.r < .8 && /^rgba\(43, 28, 21, 0\.24\) 0px [\d.]+px 0px 0px$/.test(k.shade),
        `[${width}] maple: cards are plain cream paper with one thin shade under them (no line round them, nothing drawn on them)`, JSON.stringify([k.zoneBg, k.zoneImg, k.r, k.shade]));
      ok(k.nowBg === 'rgb(143, 42, 31)' && k.nowInk === 'rgb(251, 243, 228)', `[${width}] maple: the period now is a deep maple-red band with paper-coloured text`, JSON.stringify([k.nowBg, k.nowInk]));
      ok(k.foot && k.flit === 1 && k.broom === 1 && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR, `[${width}] maple: a bamboo broom and a swept pile of leaves sit in the corner, clear of the dock`, JSON.stringify([k.foot, k.flit, k.broom, k.footL, k.dockR]));
      let mv = await moving(p);
      ok(mv.names.join() === [...(k.car ? ['gondola'] : []), 'flit'].sort().join() && mv.props === 'transform',
        `[${width}] maple: only the cable car and one leaf on the pile move, with transform alone`, JSON.stringify(mv));
      if (width === 1400) {
        ok(k.car && k.peakH > 12, '[1400] maple: a wide board has room for the cable car', JSON.stringify([k.car, k.peakH]));
        await p.locator('.board').screenshot({ path: `${out}/w-maple.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] maple: everything holds still when motion is reduced`);
        k = await parts(p);
        ok(mountain(k, 5) && summit(k) && k.foot, `[${width}] maple: the mountain, the peak and the leaf pile are still drawn when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'maple mock');
      k = await parts(p);
      let m = await tone(p);
      ok(await vis(p, '#view-mock') && mountain(k, 5) && summit(k) && m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5 && m.now >= 7, `[${width}] maple mock day: the mountain stays, text readable`, JSON.stringify([m, k.peak, k.gapL, k.gapR]));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      await fits(p, 'maple play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `maple ${s}`);
        m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] maple ${s}: text readable on every card, on the sky and on the nearest hill`, JSON.stringify(m));
        k = await parts(p);
        // 머리줄의 빈 곳이 좁아지면 봉우리도 작아지고, 케이블카는 자리가 넉넉할 때만 걸린다
        ok(mountain(k, 5) && summit(k) && k.ridges[0].t >= k.textB - .05, `[${width}] maple ${s}: the peak ${k.peak ? 'fits the gap left in the header' : 'is left out of a narrow header'}${k.car ? ' (with the cable car)' : ''}`, JSON.stringify([k.gapL, k.gapR, k.peak, k.peakH, k.car, k.textB, k.ridges[0].t]));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await settle(p);
        await fits(p, 'maple calendar');
        m = await tone(p);
        k = await parts(p);
        ok(m.head >= 4.5 && k.ridges.length === 7 && (!k.peak || (k.peakSeen === '0' && (!k.car || k.carSeen === '0'))), `[${width}] maple calendar: the weekday row is readable on the sky; the peak steps aside so it does not poke out behind the row`, JSON.stringify([m.head, k.peakSeen, k.carSeen]));
        await p.click('#btn-cal');
        await settle(p);
        k = await parts(p);
        ok(!k.peak || k.peakSeen === '1', `[${width}] maple: back on the board the peak is there again`, String(k.peakSeen));
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] maple: the urgent banner shows`);
      await p.click('#btn-close');
      // 수업 중: 알림판을 가려 두면 산이 통째로 보인다. 봉우리는 가운데로 오고, 이때만 산등성이에 나무가 선다. 아무것도 움직이지 않는다
      await sim(p, 'class');
      k = await parts(p);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'maple' && k.shown && k.ridges.length === 7 && k.day === 5,
        `[${width}] maple class time: the cards and the leaf pile go with the board, the whole mountain stays`, JSON.stringify([k.shown, k.ridges.length, k.day]));
      ok(k.peak && Math.abs((k.peak.l + k.peak.r) / 2 - 50) < 1.2 && k.car && k.peakH > 15 && k.trees >= 12 && k.pines >= 2 && k.pines < k.trees && k.treeHit === 0,
        `[${width}] maple class time: the peak moves to the middle and trees stand on the ridges, clear of 알림판 보기 and the dock`, JSON.stringify([k.peak, k.peakH, k.car, k.trees, k.pines, k.treeHit]));
      ok((await moving(p)).names.length === 0, `[${width}] maple class time: nothing moves behind the cover`);
      ok(k.timerBg === PAPER, `[${width}] maple class time: the big timer would sit on a paper card, not straight on the hills`, k.timerBg);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-maple-class.png` });
      await p.click('#btn-show');
      k = await parts(p);
      mv = await moving(p);
      ok(await vis(p, '#widget') && k.trees === 0 && summit(k) && (!k.car || mv.names.includes('gondola')), `[${width}] maple: shown again, the trees are gone, the peak is back in the header gap and the cable car runs`, JSON.stringify([k.trees, k.peak, k.gapL, k.gapR, mv.names]));
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.ridges.length === 0 && !k.peak && !k.foot && k.back === 'none' && k.shade === 'none' && k.zoneBg !== PAPER && k.timerBg !== PAPER && (await moving(p)).names.length === 0,
        `[${width}] 자동 on 12/10: chalk again; no sky, mountain, peak, paper cards or leaf pile left behind`, JSON.stringify([k.shown, k.ridges.length, k.back, k.shade, k.zoneBg, k.timerBg]));
      ok(errs.length === 0, `[${width}] maple: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 11/1~11/10. 날마다 모든 겹이 조금씩 더 물든다. 첫날에는 봉우리와 먼 산만 물들고 가까운 산은 아직 풀빛, 막바지(11/9~10)에는 봉우리에 첫눈
    let before = null;
    // (2027년의 수능은 11/18 이라 단풍이 끝난 다음 날인 11/11 부터는 수능 응원이다)
    for (const [mo, day, want] of [[9, 31, 'chalk'], [10, 1, 'maple'], [10, 2, 'maple'], [10, 5, 'maple'], [10, 8, 'maple'], [10, 9, 'maple'], [10, 10, 'maple'], [10, 11, 'suneung']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2027, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `2027/${mo + 1}/${day}: ${want}`, await theme(p));
      const k = await parts(p);
      if (want === 'maple') {
        ok(mountain(k, day - 1) && summit(k) && k.foot, `11/${day}: the mountain of day ${day}, the peak and the leaf pile are drawn`, JSON.stringify([k.day, k.ridges.map(r => r.fill), k.peak, k.foot]));
        ok(k.snow === (day >= 9 ? 1 : 0), `11/${day}: ${day >= 9 ? 'first snow on the peak' : 'no snow yet'}`, String(k.snow));
        ok(!before || k.ridges.every((r, i) => r.stage > before.ridges[i].stage) && k.peakStages.every((s, i) => s > before.peakStages[i]), `11/${day}: every layer has turned further than on the day before`, JSON.stringify([k.ridges.map(r => r.stage), before && before.ridges.map(r => r.stage)]));
        const c = await tone(p);
        ok(c.ink >= 7 && c.sub >= 4.5 && c.accent >= 4.5 && c.head >= 4.5, `11/${day}: text readable on the cards, the sky and the nearest hill of that day`, JSON.stringify(c));
        await fits(p, `maple 11/${day}`);
        before = k;
      } else ok(!k.shown && k.ridges.length === 0, `2027/${mo + 1}/${day}: no mountain`, JSON.stringify([k.shown, k.ridges.length]));
      if (day === 1 && want === 'maple') {
        // 첫날: 가까운 산 셋은 아직 풀빛 그대로, 맨 위 겹은 주황으로 넘어가는 참, 봉우리는 벌써 단풍 빨강에 가깝다
        ok(k.ridges.slice(4).every(r => r.fill === TONES[0]) && k.ridges[0].stage > 3 && k.ridges[0].stage < 4 && k.peakStages[0] > 4.5 && k.peakStages[0] < 5.5, '11/1: the near hills are still green, the far ridge is orange, the peak is nearly red', JSON.stringify([k.ridges.map(r => r.fill), k.peakStages]));
      }
      if (day === 10 && want === 'maple') {
        // 마지막 날: 가장 가까운 산도 물들기 시작했고(풀빛이 아니다), 봉우리는 잎이 졌다
        ok(k.ridges[6].fill !== TONES[0] && k.ridges[6].stage > 1 && k.ridges[0].stage > 6 && k.peakStages[0] > 7, '11/10: even the nearest hill has begun to turn; the peak has shed its leaves', JSON.stringify([k.ridges.map(r => r.stage), k.peakStages]));
        await p.locator('.board').screenshot({ path: `${out}/w-maple-last.png` });
      }
      if (day === 5) {
        // 바탕 테마를 골라 보는 동안에는 단풍이 아니다. 비가 와도 시기별 테마가 먼저다
        await p.selectOption('#theme-pick', 'night');
        ok(await theme(p) === 'night' && !(await parts(p)).shown, '11/5: a picked base theme stays as it is, without the mountain');
        await p.selectOption('#theme-pick', '');
        await st(p, 'raining');
        const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
        ok(await theme(p) === 'maple' && drops === 0, '11/5 while it rains: the season theme stays, no drops', String(drops));
        await st(p, 'raining', false);
        // 방과 후에도 산은 그대로다
        await sim(p, 'after');
        const a = await parts(p);
        ok(mountain(a, 4) && summit(a), '11/5 after school: the mountain and the peak stay', JSON.stringify([a.day, a.peak]));
        await fits(p, 'maple after');
      }
      ok(errs.length === 0, `2027/${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[suneung theme]');
  {
    // 수능 응원(수능 7일 전~당일): 칠판 한 장이 밤 남색으로 찍은 수능 답안지(OMR 카드). 왼쪽 가장자리에 타이밍 마크(#omr), 머리줄의 빈 곳에 답란 한 줄(7 6 5 4 3 2 1 D)이 놓이고
    // 오늘 남은 날의 칸 하나만 칠해진다. 판은 가는 줄을 두른 서식의 칸, 지금 교시는 칠한 답 같은 종이 빛 띠, 아래 구석에는 수능 시계와 컴퓨터용 사인펜.
    // 수업 중 가려 둔 동안에는 답안지가 통째로 보이고 칠한 답들이 "D-3" 같은 남은 날이 된다. 수능 날은 D-day 나 학사일정에 없으면 11월 달력 셋째 줄의 목요일(2026년 11/19, 2025년 11/13)
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), tt = document.querySelector('#tt-box');
      // 판 밖의 글자(머리줄, 달력의 요일 줄, 맨 아래 줄의 상태 글)는 밤 남색 바탕 위(가장 밝은 자리는 맨 위)
      const page = rgb('#19253f'), on = q => [...document.querySelectorAll(q)].filter(shown).map(e => ratio(rgb(getComputedStyle(e).color), page));
      return { zones: zones.length, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: tt ? ratio(rgb(v('--past')), rgb(getComputedStyle(tt).backgroundColor)) : 9, now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        banner: ratio(rgb('#fff8ee'), rgb(v('--red'))), accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        head: Math.min(9, ...on('#time, #date, #class-name, #ddays, #ddays b, #view-tag, .cal-week span, .home-label')),
        lightest: zones.length ? Math.max(...zones.map(lum)) : 0, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      // 길이는 칠판의 테두리 안쪽을 기준으로 잰다(답안지가 놓이는 자리. 단위는 그 너비의 1%)
      const B = document.querySelector('.board'), outer = B.getBoundingClientRect(), u = B.clientWidth / 100, x0 = outer.left + B.clientLeft, y0 = outer.top + B.clientTop;
      const seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const box = e => { const r = e.getBoundingClientRect(); return { l: (r.left - x0) / u, r: (r.right - x0) / u, t: (r.top - y0) / u, b: (r.bottom - y0) / u }; };
      const union = list => list.length ? list.map(box).reduce((a, c) => ({ l: Math.min(a.l, c.l), r: Math.max(a.r, c.r), t: Math.min(a.t, c.t), b: Math.max(a.b, c.b) })) : null;
      const head = document.querySelector('#head'), end = head.querySelector('.head-end');
      const gapL = (Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right)) - x0) / u;
      const gapR = (Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left)) - x0) / u;
      const zones = [...document.querySelectorAll('.zone')].filter(seen), top = zones.length ? (Math.min(...zones.map(z => z.getBoundingClientRect().top)) - y0) / u : null;
      const O = document.querySelector('#omr'), svg = O.querySelector('svg'), or = O.getBoundingClientRect();
      const track = svg && svg.querySelector('[data-track]'), marks = svg ? [...svg.querySelectorAll('[data-mark]')] : [], wordG = svg && svg.querySelector('[data-word]'), seal = svg && svg.querySelector('[data-seal]');
      const sheets = svg ? [...svg.querySelectorAll('[data-sheet]')] : [], groups = svg && svg.querySelector('[data-groups]');
      const ys = track ? [...track.getAttribute('d').matchAll(/M[\d.]+ ([\d.]+)H/g)].map(m => +m[1]) : [];
      const row = document.querySelector('#deco svg.count'), slots = row ? [...row.querySelectorAll('[data-choice], [data-marked]')] : [];
      const z0 = [...document.querySelectorAll('.zone-notice, .closing-main, .mock-now, .zones > .zone')].filter(seen)[0], z = z0 && getComputedStyle(z0);
      const now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now);
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dock = document.querySelector('#dock').getBoundingClientRect();
      const keep = [document.querySelector('#btn-show'), document.querySelector('#dock'), document.querySelector('#cover-timer')].filter(seen).map(e => e.getBoundingClientRect());
      const hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
      // 시계 바늘이 가리키는 각도(12시에서 시계 방향으로)
      const turn = q => { const e = foot.querySelector(q); if (!e) return null; const m = new DOMMatrix(getComputedStyle(e).transform); return (Math.atan2(m.b, m.a) * 180 / Math.PI + 360) % 360; };
      const [hh, mm] = document.querySelector('#time').textContent.trim().split(':').map(Number);
      return { u, gapL, gapR, top, ratio: B.clientHeight / B.clientWidth * 100,
        // 답안지: 칠판을 다 덮는 한 장. 판 바로 뒤에 놓이고 누르기를 가로채지 않는다
        shown: !O.hidden, under: document.querySelector('#widget').previousElementSibling === O && getComputedStyle(O).pointerEvents === 'none',
        cover: Math.abs(or.left - x0) < 1 && Math.abs(or.top - y0) < 1 && Math.abs(or.width - B.clientWidth) < 2 && Math.abs(or.height - B.clientHeight) < 2,
        box: svg ? svg.getAttribute('viewBox') : null, left: svg ? +svg.dataset.left : null,
        track: track ? +track.dataset.track : 0, trackBox: track ? box(track) : null, ys,
        sheets: sheets.length, sheetHit: sheets.filter(s => keep.some(k => hit(s.getBoundingClientRect(), k))).length, groups: groups ? +groups.dataset.groups : 0, numbers: groups ? groups.children.length : 0,
        word: wordG ? wordG.dataset.word : null, marks: marks.map(m => [m.dataset.mark, +m.getAttribute('cx'), +m.getAttribute('cy')]), markBox: union(marks), markHit: marks.filter(m => keep.some(k => hit(m.getBoundingClientRect(), k))).length,
        markFill: wordG ? getComputedStyle(marks[0]).fill : null, seal: seal ? seal.textContent : null, sealBox: seal ? box(seal) : null,
        // 머리줄의 답란 한 줄
        row: row ? { left: +row.dataset.left, slots: slots.map(e => e.dataset.marked ? '●' + e.dataset.marked : e.dataset.choice), dim: slots.filter(e => e.getAttribute('opacity') === '.45').map(e => e.dataset.choice),
          ping: row.querySelectorAll('.ping').length, box: union(slots) } : null,
        // 손글씨 "수능 대박": 머리줄의 답란 왼쪽(네 글자, 사인펜 빛)과, 가려 둔 동안 답란 아래의 필적 확인란
        wish: (() => { const w = row && row.querySelector('[data-wish]'); return w ? { text: w.dataset.wish, glyphs: w.querySelectorAll('path').length, ink: getComputedStyle(w).stroke, box: box(w) } : null; })(),
        wishBox: (() => { const g = svg && svg.querySelector('[data-wishbox]'), w = g && g.querySelector('[data-wish]'); return g ? { text: w ? w.dataset.wish : null, label: [...g.querySelectorAll('text')].map(t => t.textContent).join(''), box: box(g), hand: w ? box(w) : null,
          hit: keep.some(k => hit(g.getBoundingClientRect(), k)) } : null; })(),
        btnL: seen(document.querySelector('#btn-show')) ? (document.querySelector('#btn-show').getBoundingClientRect().left - x0) / u : null,
        deco: document.querySelector('#deco').children.length, back: getComputedStyle(B, '::before').backgroundImage,
        // 판: 가는 인쇄 줄을 두른 서식의 칸
        zoneBg: z ? z.backgroundColor : null, zoneImg: z ? z.backgroundImage : null, shade: z ? z.boxShadow : null, r: z ? parseFloat(z.borderTopLeftRadius) / u : null,
        nowBg: n && n.backgroundColor, nowInk: n && getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color,
        // 아래 구석: 수능 시계와 컴퓨터용 사인펜
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), hands: ['.hand-h', '.hand-m', '.hand-s'].map(q => foot.querySelectorAll(q).length).join(), hour: turn('.hand-h'), min: turn('.hand-m'),
        wantHour: ((hh % 12) * 30 + mm / 2) % 360, wantMin: mm * 6, sec: parseFloat(foot.style.getPropertyValue('--sec')),
        footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { r: x0 + B.clientWidth, b: y0 + B.clientHeight } };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName);
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    const PANEL = 'rgb(33, 48, 81)', MARK = 'rgb(238, 240, 234)', LABELS = ['7', '6', '5', '4', '3', '2', '1', 'D'];
    const DOTS = { 'D-7': 32, 'D-4': 35, 'D-3': 36, 'D-1': 31, 'D-DAY': 67, 'D-343': 65 }; // 칠한 칸의 수(board.html 의 OMR_FONT)
    const near = (a, c, d = .6) => Math.abs(((a - c + 540) % 360) - 180) < d;
    // 타이밍 마크: 왼쪽 가장자리, 판 바깥에 줄지어 있다. 평소에는 칠판 아래까지, 가려 둔 동안에는 답란의 줄마다
    const trackOk = (k, covered) => k.shown && k.cover && k.under && k.box.startsWith('0 0 100 ') && Math.abs(+k.box.split(' ')[3] - k.ratio) < .02
      && k.track === Math.floor((+k.ratio.toFixed(2) - (covered ? 12.6 : 3) - 3.4) / 2) + 1 && k.ys.length === k.track && k.ys.every((y, i) => Math.abs(y - (3.4 + 2 * i)) < .011)
      && k.trackBox.l > .3 && k.trackBox.r < 1.5 && k.trackBox.t > 2.9 && k.trackBox.b < k.ratio - (covered ? 12 : 2.4);
    // 머리줄의 답란 한 줄: 빈 곳 안에, 여덟 칸. 남은 날의 칸 하나만 칠하고 지나간 칸은 흐리다. 빈 곳이 좁으면 두지 않는다
    const rowOk = (k, left) => {
      const f = Math.min(1, (k.gapR - k.gapL - 3) / (8 * 2.7)); // board.html 의 countRow 는 .72 보다 좁으면 그리지 않는다
      if (!k.row) return f < .78;
      if (f < .66) return false;
      const at = left >= 0 && left <= 7 ? 7 - left : -1;
      return !!k.row && k.row.left === left && k.row.slots.length === 8 && k.row.slots.every((s, i) => s === (i === at ? '●' : '') + LABELS[i]) && k.row.ping === (at >= 0 ? 1 : 0)
        && k.row.dim.join() === LABELS.slice(0, Math.max(0, at)).join() && k.row.box.l >= k.gapL && k.row.box.r <= k.gapR && k.row.box.t > 0 && (k.top === null || k.row.box.b < k.top) && wishOk(k);
    };
    // 손글씨 "수능 대박": 답란과 함께 8할까지 줄여 빈 곳에 들어가면 답란 왼쪽에 놓인다(네 글자, 사인펜 빛). 그보다 좁으면 답란만
    const wishOk = k => {
      const fw = (k.gapR - k.gapL - 3) / (8 * 2.7 + 1.5 + 11.35); // board.html 의 countRow 는 .8 보다 좁으면 손글씨를 두지 않는다
      if (!k.wish) return fw < .84;
      return fw > .76 && k.wish.text === '수능 대박' && k.wish.glyphs === 4 && k.wish.ink === MARK && k.wish.box.l >= k.gapL && k.wish.box.r < k.row.box.l && k.wish.box.t > 0 && (k.top === null || k.wish.box.b < k.top);
    };
    // 필적 확인란: 가려 둔 동안 답란 아래 왼쪽, "알림판 보기" 단추와 앱 줄을 피해서. 단추 왼쪽에 자리가 없으면 두지 않는다
    const wishBoxOk = k => {
      const room = (k.btnL === null ? 100 : k.btnL) - (2.6 + 6.2 + 2.6 + 45.4 * .26 + 1.5); // board.html 의 OMR_SIDE, 필적 확인란의 너비
      if (!k.wishBox) return room < .4;
      return room > -.4 && k.wishBox.text === '수능 대박' && k.wishBox.label === '필적확인란' && !k.wishBox.hit && k.wishBox.box.l > 2.4 && k.wishBox.box.r < k.btnL && k.wishBox.box.t > k.ratio - 12.6 && k.wishBox.box.b < k.ratio - 6
        && k.wishBox.hand.l > k.wishBox.box.l + 6 && k.wishBox.hand.r < k.wishBox.box.r && k.wishBox.hand.t > k.wishBox.box.t && k.wishBox.hand.b < k.wishBox.box.b;
    };
    // 가려 둔 동안의 답안지: 답란이 깔리고, 칠한 답들이 남은 날을 쓴다(다섯 칸이 글자 하나, 일곱 줄). 가운데에, 답란의 줄에 맞춰, 단추와 앱 줄을 피해서
    const sheetOk = (k, word) => {
      const cols = new Set(k.marks.map(m => m[1])), rows = [...new Set(k.marks.map(m => m[2]))].sort((a, c) => a - c);
      return trackOk(k, true) && k.sheets === 1 && k.sheetHit === 0 && k.groups === (word.length % 2 ? 11 : 12) && k.numbers === k.groups * k.track
        && k.word === word && k.marks.length === (DOTS[word] || k.marks.length) && k.marks.length > 20 && k.marks.map(m => m[0]).filter((c, i, a) => a.indexOf(c) === i).join('') === [...new Set(word)].join('')
        && rows.length === 7 && rows.every(y => k.ys.some(t => Math.abs(t - y) < .011)) && Math.abs(rows[6] - rows[0] - 12) < .02 && cols.size <= word.length * 5
        && Math.abs((k.markBox.l + k.markBox.r) / 2 - 50) < 1.6 && Math.abs((k.markBox.t + k.markBox.b) / 2 - k.ratio * .34) < 1.6 && k.markHit === 0 && k.markFill === MARK
        && k.seal === '합격' && k.sealBox.r < 100 && k.sealBox.b < k.ratio - 9 && wishBoxOk(k);
    };
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 10, 16, 10, 35, 20) }); // 수능(11/19) 사흘 전
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const c = await tone(p);
      ok(await theme(p) === 'suneung' && c.panel === '#213051', `[${width}] 2026/11/16: suneung by itself, three days before the exam (night-navy cards)`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.banner >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.lightest < .12,
        `[${width}] suneung: text readable on every card and on the navy sheet`, JSON.stringify(c));
      await fits(p, 'suneung break');
      let k = await parts(p);
      ok(trackOk(k, false) && k.left === 3 && /^linear-gradient/.test(k.back) && !/url\(/.test(k.back), `[${width}] suneung: a navy sheet with timing marks down the left edge, outside the cards`, JSON.stringify([k.shown, k.cover, k.under, k.box, k.ratio, k.track, k.trackBox, k.left, k.back.slice(0, 60)]));
      ok(k.sheets === 0 && k.marks.length === 0 && k.word === null && k.seal === null && k.numbers === 0, `[${width}] suneung: no answer rows, marks or seal behind the cards`, JSON.stringify([k.sheets, k.marks.length, k.word, k.seal]));
      ok(rowOk(k, 3), `[${width}] suneung: ${k.row ? 'one answer row in the free gap of the header, only "3" filled in, the days gone by dimmed' : 'a narrow header leaves the answer row out'}`, JSON.stringify([k.gapL, k.gapR, k.top, k.row]));
      ok(k.zoneBg === PANEL && k.zoneImg === 'none' && k.r > .4 && k.r < .6 && /^rgba\(160, 182, 232, 0\.26\) 0px 0px 0px [\d.]+px inset$/.test(k.shade),
        `[${width}] suneung: cards are form boxes, a thin printed line round them and nothing drawn on them`, JSON.stringify([k.zoneBg, k.zoneImg, k.r, k.shade]));
      ok(k.nowBg === MARK && k.nowInk === 'rgb(22, 32, 58)', `[${width}] suneung: the period now is filled in like a marked answer (paper-white band, navy text)`, JSON.stringify([k.nowBg, k.nowInk]));
      ok(!k.foot || (k.hands === '1,1,1' && near(k.hour, k.wantHour) && near(k.min, k.wantMin) && k.sec >= 0 && k.sec < 60 && k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR),
        `[${width}] suneung: ${k.foot ? 'an exam watch showing the time now and a marker pen sit in the corner, clear of the dock' : 'no room for the watch'}`, JSON.stringify([k.foot, k.hands, k.hour, k.wantHour, k.min, k.wantMin, k.sec, k.footL, k.dockR]));
      const want = k => [...(k.row && k.row.ping ? ['omr-ping'] : []), ...(k.foot ? ['omr-sec'] : [])];
      let mv = await moving(p);
      ok(mv.names.join() === want(k).join() && ['', 'transform', 'opacity,transform'].includes(mv.props), `[${width}] suneung: only a ripple on the filled answer and the second hand move`, JSON.stringify(mv));
      ok(k.wishBox === null, `[${width}] suneung: no handwriting box behind the cards`, JSON.stringify(k.wishBox));
      if (width === 1400) {
        ok(k.row && k.foot, '[1400] suneung: a wide board has room for the answer row and the watch', JSON.stringify([k.row, k.foot]));
        ok(k.wish && k.wish.box.r < k.row.box.l, '[1400] suneung: "수능 대박" is hand-written in marker to the left of the answer row', JSON.stringify([k.wish, k.row.box, k.gapL, k.gapR]));
        await p.locator('.board').screenshot({ path: `${out}/w-suneung.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] suneung: everything holds still when motion is reduced`);
        k = await parts(p);
        ok(trackOk(k, false) && rowOk(k, 3) && k.foot, `[${width}] suneung: the timing marks, the answer row and the watch are still drawn when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'suneung mock');
      k = await parts(p);
      let m = await tone(p);
      ok(await vis(p, '#view-mock') && trackOk(k, false) && rowOk(k, 3) && m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5 && m.now >= 7, `[${width}] suneung mock day: the sheet stays, text readable`, JSON.stringify([m, k.row, k.gapL, k.gapR]));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      await fits(p, 'suneung play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `suneung ${s}`);
        m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] suneung ${s}: text readable on every card and on the sheet`, JSON.stringify(m));
        k = await parts(p);
        ok(trackOk(k, false) && rowOk(k, 3) && (!k.foot || (near(k.hour, k.wantHour) && near(k.min, k.wantMin))), `[${width}] suneung ${s}: the answer row ${k.row ? 'fits the gap left in the header' : 'is left out of a narrow header'}; the watch follows the time on the board`, JSON.stringify([k.gapL, k.gapR, k.row, k.hour, k.wantHour, k.min, k.wantMin]));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await fits(p, 'suneung calendar');
        m = await tone(p);
        k = await parts(p);
        ok(m.head >= 4.5 && trackOk(k, false) && k.sheets === 0, `[${width}] suneung calendar: the weekday row is readable on the sheet; the timing marks stay`, JSON.stringify([m.head, k.track]));
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] suneung: the urgent banner shows`);
      await p.click('#btn-close');
      // 수업 중: 알림판을 가려 두면 답안지가 통째로 보이고, 칠한 답들이 남은 날을 쓴다. 구석에는 붉은 "합격" 도장. 아무것도 움직이지 않는다
      await sim(p, 'class');
      k = await parts(p);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'suneung', `[${width}] suneung class time: the cards, the answer row and the watch go with the board`);
      ok(sheetOk(k, 'D-3'), `[${width}] suneung class time: the whole answer sheet shows and its filled answers spell D-3 in the middle, clear of 알림판 보기 and the dock, with a red 합격 seal`,
        JSON.stringify([k.track, k.sheets, k.sheetHit, k.groups, k.numbers, k.word, k.marks.length, k.markBox, k.markHit, k.markFill, k.seal, k.sealBox, k.ratio]));
      ok(wishBoxOk(k) && (width !== 1400 || !!k.wishBox), `[${width}] suneung class time: ${k.wishBox ? '"수능 대박" is written in the handwriting box (필적 확인란) under the answer rows, left of 알림판 보기' : 'no room for the handwriting box beside 알림판 보기'}`, JSON.stringify([k.wishBox, k.btnL, k.ratio]));
      ok((await moving(p)).names.length === 0, `[${width}] suneung class time: nothing moves behind the cover`);
      // 큰 타이머가 뜨면 그 높이의 줄은 비우고 남은 날도 쓰지 않는다
      await p.evaluate(() => { const t = document.querySelector('#cover-timer'); t.hidden = false; t.textContent = '05:58'; renderOmr(); });
      k = await parts(p);
      ok(k.sheets === 2 && k.sheetHit === 0 && k.marks.length === 0 && k.word === null && k.seal === null && k.numbers < k.groups * k.track && k.numbers > 0 && wishBoxOk(k), `[${width}] suneung class time: with the big timer up, the rows behind it are cleared and the count is not spelled`, JSON.stringify([k.sheets, k.sheetHit, k.marks.length, k.word, k.seal, k.numbers]));
      await p.evaluate(() => { document.querySelector('#cover-timer').hidden = true; renderOmr(); });
      ok(sheetOk(await parts(p), 'D-3'), `[${width}] suneung class time: the timer gone, the count is back`);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-suneung-class.png` });
      await p.click('#btn-show');
      k = await parts(p);
      mv = await moving(p);
      ok(await vis(p, '#widget') && trackOk(k, false) && k.sheets === 0 && k.marks.length === 0 && rowOk(k, 3) && mv.names.join() === want(k).join(), `[${width}] suneung: shown again, the answer rows are gone and the header row is back`, JSON.stringify([k.sheets, k.marks.length, k.row, mv.names]));
      // 바탕 테마를 골라 보는 동안에는 수능 응원이 아니다. 답안지도 시계도 남지 않는다
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.track === 0 && k.row === null && k.hands === '0,0,0' && k.back === 'none' && k.shade === 'none' && k.zoneBg !== PANEL && (await moving(p)).names.length === 0,
        `[${width}] a picked base theme stays as it is: no sheet, answer row, form boxes or watch left behind`, JSON.stringify([k.shown, k.track, k.row, k.hands, k.back, k.shade, k.zoneBg]));
      await p.selectOption('#theme-pick', '');
      ok(await theme(p) === 'suneung' && rowOk(await parts(p), 3), `[${width}] 자동 again: suneung is back`);
      // 비가 와도 시기별 테마가 먼저다
      await st(p, 'raining');
      const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
      ok(await theme(p) === 'suneung' && drops === 0, `[${width}] suneung while it rains: the season theme stays, no drops`, String(drops));
      await st(p, 'raining', false);
      ok(errs.length === 0, `[${width}] suneung: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 저절로: 수능 7일 전부터 그날까지. 2026년의 수능은 11/19(목), 2025년은 11/13(목). 단풍(11/1~11/10)과 겹치는 날에는 수능 응원이 먼저다
    for (const [y, mo, day, want, left] of [[2026, 10, 10, 'maple'], [2026, 10, 11, 'chalk'], [2026, 10, 12, 'suneung', 7], [2026, 10, 15, 'suneung', 4], [2026, 10, 18, 'suneung', 1], [2026, 10, 19, 'suneung', 0], [2026, 10, 20, 'chalk'],
      [2025, 10, 5, 'maple'], [2025, 10, 6, 'suneung', 7], [2025, 10, 13, 'suneung', 0], [2025, 10, 14, 'chalk']]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(y, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === want, `${y}/${mo + 1}/${day}: ${want}`, await theme(p));
      let k = await parts(p);
      if (want === 'suneung') {
        const word = left ? `D-${left}` : 'D-DAY';
        ok(trackOk(k, false) && k.left === left && rowOk(k, left) && k.row && k.foot, `${y}/11/${day}: ${left ? `"${left}" is filled in on the answer row` : 'on the day itself "D" is filled in'}`, JSON.stringify([k.left, k.row]));
        const c = await tone(p);
        ok(c.ink >= 7 && c.sub >= 4.5 && c.accent >= 4.5 && c.head >= 4.5, `${y}/11/${day}: text readable`, JSON.stringify(c));
        await fits(p, `suneung ${y}/11/${day}`);
        await sim(p, 'class');
        k = await parts(p);
        ok(sheetOk(k, word) && DOTS[word] === k.marks.length, `${y}/11/${day} class time: the sheet spells ${word}`, JSON.stringify([k.word, k.marks.length, k.groups, k.markBox]));
        if (!left && y === 2026) await p.locator('.board').screenshot({ path: `${out}/w-suneung-day.png` });
        // 방과 후에도 그대로다
        await sim(p, 'after');
        k = await parts(p);
        ok(await theme(p) === 'suneung' && trackOk(k, !(await vis(p, '#widget'))), `${y}/11/${day} after school: the sheet stays`, JSON.stringify([k.track, k.shown]));
      } else ok(!k.shown && k.track === 0 && k.row === null, `${y}/${mo + 1}/${day}: no answer sheet`, JSON.stringify([k.shown, k.track, k.row]));
      ok(errs.length === 0, `${y}/${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 그 주가 아닌 날에 고르면: 답란은 비어 있고(아무것도 칠하지 않는다), 가려 둔 화면에는 다음 수능까지 남은 날이 그대로 나온다(2026/12/10 → 2027/11/18 까지 343일)
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk' && !(await parts(p)).shown, '12/10: chalk and no answer sheet before picking suneung');
      await p.selectOption('#theme-pick', 'suneung');
      let k = await parts(p);
      ok(await theme(p) === 'suneung' && trackOk(k, false) && k.left === 343 && rowOk(k, 343) && k.row.ping === 0 && k.row.dim.length === 0, 'picked off-season: the answer row is left blank', JSON.stringify([k.left, k.row]));
      ok((await moving(p)).names.join() === 'omr-sec', 'picked off-season: only the second hand moves', JSON.stringify(await moving(p)));
      await fits(p, 'suneung picked off-season');
      await sim(p, 'class');
      k = await parts(p);
      ok(sheetOk(k, 'D-343') && k.groups === 11, 'picked off-season, class time: the sheet spells the days left until the next exam (D-343)', JSON.stringify([k.word, k.marks.length, k.groups, k.markBox]));
      await p.click('#btn-show');
      await sim(p, 'break');
      await p.selectOption('#theme-pick', '');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.track === 0 && k.row === null && k.hands === '0,0,0' && k.back === 'none' && k.shade === 'none', '자동 on 12/10: chalk again; nothing of the answer sheet left behind', JSON.stringify([k.shown, k.track, k.row, k.hands, k.back, k.shade]));
      ok(errs.length === 0, 'suneung picked off-season: no page errors', JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[exam theme]');
  {
    // 시험기간(지필평가 7일 전~마지막 날): 칠판 한 장이 갱지에 찍은 시험지. 머리줄 아래 굵고 가는 두 줄, 판은 가는 잉크 줄을 두른 <보기> 칸, 지금 교시는 형광펜.
    // 머리줄의 빈 곳에는 시험 첫날까지의 날짜가 한 줄로 놓여 지난 날은 연필 빗금, 오늘은 빨간 동그라미, 시험 날은 검은 칸. 왼쪽 위 귀퉁이에 스테이플러 심(#exam-sheet).
    // 수업 중 가려 둔 동안에는 채점한 시험지가 통째로 보인다: 제목 칸의 시험 이름과 남은 날, 문항마다 빨간 동그라미, 손으로 쓴 100점.
    // 예시 화면의 시험은 평소 열이틀 뒤라 저절로 켜지지 않고, 위쪽 '테마'에서 고르면 사흘 뒤(등교일)로 당겨진다
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => rgb(getComputedStyle(z).backgroundColor));
      const worst = f => Math.min(...zones.map(f)), tt = document.querySelector('#tt-box');
      // 판 밖의 글자(머리줄, 달력의 요일 줄, 맨 아래 줄의 상태 글)는 갱지 바탕 위(가장 어두운 자리는 맨 아래)
      const page = rgb('#c7c2b3'), on = q => [...document.querySelectorAll(q)].filter(shown).map(e => ratio(rgb(getComputedStyle(e).color), page));
      return { zones: zones.length, ink: worst(z => ratio(rgb(v('--ink')), z)), sub: worst(z => ratio(rgb(v('--sub')), z)),
        past: tt ? ratio(rgb(v('--past')), rgb(getComputedStyle(tt).backgroundColor)) : 9, now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))),
        banner: ratio(rgb('#fff8ee'), rgb(v('--red'))), accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))), bday: ratio(rgb(v('--ink')), rgb(v('--rose'))),
        head: Math.min(9, ...on('#time, #date, #class-name, #ddays, #ddays b, #view-tag, .cal-week span, .home-label')),
        pens: [...new Set(['--butter', '--pink', '--sky', '--mint'].map(v))].length, darkest: zones.length ? Math.min(...zones.map(lum)) : 1, panel: v('--panel') };
    });
    const parts = p => p.evaluate(() => {
      // 길이는 칠판의 테두리 안쪽을 기준으로 잰다(시험지가 놓이는 자리. 단위는 그 너비의 1%)
      const B = document.querySelector('.board'), outer = B.getBoundingClientRect(), u = B.clientWidth / 100, x0 = outer.left + B.clientLeft, y0 = outer.top + B.clientTop;
      const seen = e => !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const box = e => { const r = e.getBoundingClientRect(); return { l: (r.left - x0) / u, r: (r.right - x0) / u, t: (r.top - y0) / u, b: (r.bottom - y0) / u }; };
      const union = list => list.length ? list.map(box).reduce((a, c) => ({ l: Math.min(a.l, c.l), r: Math.max(a.r, c.r), t: Math.min(a.t, c.t), b: Math.max(a.b, c.b) })) : null;
      const head = document.querySelector('#head'), end = head.querySelector('.head-end');
      const gapL = (Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right)) - x0) / u;
      const gapR = (Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left)) - x0) / u;
      const zones = [...document.querySelectorAll('.zone')].filter(seen), top = zones.length ? (Math.min(...zones.map(z => z.getBoundingClientRect().top)) - y0) / u : null;
      const S = document.querySelector('#exam-sheet'), svg = S.querySelector('svg'), sr = S.getBoundingClientRect(), W = document.querySelector('#widget'), q = s => svg ? [...svg.querySelectorAll(s)] : [];
      const title = q('[data-title]')[0], word = q('[data-word]')[0], rings = q('[data-ring]'), rule = q('[data-rule]')[0], score = q('[data-score]')[0], staple = q('[data-staple]')[0];
      const strip = document.querySelector('#deco svg.strip'), all = s => strip ? [...strip.querySelectorAll(s)] : [];
      const z0 = [...document.querySelectorAll('.zone-notice, .closing-main, .mock-now, .zones > .zone')].filter(seen)[0], z = z0 && getComputedStyle(z0);
      const now = [...document.querySelectorAll('.tt .now')].filter(seen)[0], n = now && getComputedStyle(now), hr = getComputedStyle(head, '::after');
      const foot = document.querySelector('#deco-foot'), f = foot.getBoundingClientRect(), dock = document.querySelector('#dock').getBoundingClientRect();
      const keep = [document.querySelector('#btn-show'), document.querySelector('#dock'), document.querySelector('#cover-timer')].filter(seen).map(e => e.getBoundingClientRect());
      const hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1, hits = list => list.filter(e => keep.some(k => hit(e.getBoundingClientRect(), k))).length;
      return { u, gapL, gapR, top, ratio: B.clientHeight / B.clientWidth * 100,
        // 시험지: 칠판을 다 덮는 한 장. 판 뒤에 놓이고 누르기를 가로채지 않는다
        shown: !S.hidden, under: !!(S.compareDocumentPosition(W) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(S).pointerEvents === 'none',
        cover: Math.abs(sr.left - x0) < 1 && Math.abs(sr.top - y0) < 1 && Math.abs(sr.width - B.clientWidth) < 2 && Math.abs(sr.height - B.clientHeight) < 2,
        box: svg ? svg.getAttribute('viewBox') : null, left: svg ? svg.dataset.left : null, staple: staple ? box(staple) : null,
        title: title ? title.dataset.title : null, titleBox: title ? box(title) : null, word: word ? word.dataset.word : null,
        rings: rings.map(r => +r.dataset.ring), ringBox: union(rings), ringInk: rings[0] ? getComputedStyle(rings[0]).stroke : null, rule: rule ? +rule.dataset.rule : 0,
        score: score ? box(score) : null, hits: hits([...rings, ...(title ? [title] : []), ...(score ? [score] : []), ...(rule ? [rule] : [])]),
        // 머리줄의 날짜 한 줄
        strip: strip ? { left: strip.dataset.left, days: strip.dataset.days, cells: all('[data-day]').map(e => e.dataset.day).join(), crossed: all('[data-crossed]').map(e => e.dataset.crossed).join(), today: all('[data-today]').map(e => e.dataset.today).join(),
          exam: all('[data-exam]').map(e => e.dataset.exam).join(), draw: all('.draw').length, score: all('[data-score]').length, week: all('text:not([data-day])').map(e => e.textContent).join(''), box: union(all('text, rect, path')) } : null,
        deco: document.querySelector('#deco').children.length, back: getComputedStyle(B, '::before').backgroundImage,
        // 판: 가는 잉크 줄을 두른 칸. 머리줄 아래에는 굵고 가는 두 줄
        zoneBg: z ? z.backgroundColor : null, zoneImg: z ? z.backgroundImage : null, shade: z ? z.boxShadow : null, r: z ? parseFloat(z.borderTopLeftRadius) / u : null,
        lines: hr.content === 'none' ? null : [parseFloat(hr.borderTopWidth) / u, parseFloat(hr.borderBottomWidth) / u],
        nowBg: n && n.backgroundColor, nowInk: n && getComputedStyle(now.querySelector('.subj, .name, span, b') || now).color,
        foot: !foot.hidden && !!foot.querySelector('svg') && !foot.querySelector('.pat'), footR: f.right, footB: f.bottom, footL: f.left, dockR: dock.right, board: { r: x0 + B.clientWidth, b: y0 + B.clientHeight } };
    });
    const moving = p => p.evaluate(() => {
      const props = new Set(), anims = document.getAnimations().filter(a => a.animationName);
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      return { names: anims.map(a => a.animationName).sort(), props: [...props].sort().join() };
    });
    const PANEL = 'rgb(226, 222, 210)', HL = 'rgb(230, 213, 106)', INK = 'rgb(29, 28, 26)', RED = 'rgb(194, 55, 45)';
    // 시험지 한 장과 귀퉁이의 스테이플러 심
    const paperOk = k => k.shown && k.cover && k.under && k.box.startsWith('0 0 100 ') && Math.abs(+k.box.split(' ')[3] - k.ratio) < .02 && !!k.staple && k.staple.l > .2 && k.staple.r < 2.2 && k.staple.t > .2 && k.staple.b < 2.2
      && /^url\("data:image\/svg\+xml,/.test(k.back) && /linear-gradient/.test(k.back);
    // 머리줄의 날짜 한 줄: 빈 곳 안에. 지난 날은 빗금, 오늘은 동그라미 하나, 시험 날은 검은 칸. 자리가 넉넉하면 100점도 함께. 빈 곳이 좁으면 두지 않는다
    const stripOk = (k, w) => {
      const n = w.days.length, wide = k.gapR - k.gapL - 3, f = Math.min(1, wide / (n * 2.75)); // board.html 의 dateStrip 은 .72 보다 좁으면 그리지 않는다
      if (!k.strip) return f < .78;
      if (f < .66) return false;
      const room = wide - (n * 2.75 + 1.7 + 4.32 + .8); // 100점까지 놓을 자리
      return k.strip.left === String(w.left) && k.strip.cells === w.days.join() && k.strip.days === `${w.days[0]}~${w.days[n - 1]}` && k.strip.crossed === w.crossed.join() && k.strip.today === w.today.join()
        && k.strip.draw === w.today.length && k.strip.exam === w.exam.join() && k.strip.week.length === n && (k.strip.score ? room > -.3 : room < .3)
        && k.strip.box.l >= k.gapL && k.strip.box.r <= k.gapR && k.strip.box.t > 0 && (k.top === null || k.strip.box.b < k.top);
    };
    // 가려 둔 동안의 시험지: 제목 칸(시험 이름과 남은 날), 두 단의 문항과 가운데 줄, 문항마다 빨간 동그라미, 100점. 단추와 앱 줄을 피해서
    const rowsOf = k => Math.max(1, Math.floor((+k.ratio.toFixed(2) - 12.6 - 10.6) / 7.4));
    const coverOk = (k, w) => paperOk(k) && k.title === w.title && k.word === w.word && k.left === String(w.left) && k.rule === rowsOf(k) && k.rings.length === 2 * rowsOf(k) && k.rings.every((n, i) => n === i + 1)
      && k.ringInk === RED && k.hits === 0 && k.titleBox.t > 2.5 && k.titleBox.l > 3 && k.titleBox.b < 9 && !!k.score && k.score.l > k.titleBox.r && k.score.r < 100 && k.score.t > 0 && k.ringBox.l > 2 && k.ringBox.b < k.ratio - 12.6;
    const md = d => `${d.getMonth() + 1}-${d.getDate()}`, span = (y, m, d, n) => Array.from({ length: n }, (_, i) => md(new Date(y, m, d + i)));
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 20) }); // 목요일. 예시의 시험은 고르면 12/14(월)
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      ok(await theme(p) === 'chalk' && !(await parts(p)).shown && /기말고사 D-12/.test(await txt(p, '#ddays')), `[${width}] 12/10: the example exam is twelve days off, so chalk and no exam sheet`, await txt(p, '#ddays'));
      await p.selectOption('#theme-pick', 'exam');
      const W4 = { left: 4, days: span(2026, 11, 7, 8), crossed: span(2026, 11, 7, 3), today: ['12-10'], exam: ['12-14'] };
      const c = await tone(p);
      ok(await theme(p) === 'exam' && c.panel === '#e2ded2' && /기말고사 D-4/.test(await txt(p, '#ddays')), `[${width}] picked: the exam theme, and the example exam moves to four days off`, JSON.stringify(c));
      ok(c.ink >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.banner >= 7 && c.accent >= 4.5 && c.bday >= 7 && c.head >= 4.5 && c.darkest > .6,
        `[${width}] exam: text readable on every box and on the newsprint`, JSON.stringify(c));
      ok(c.pens === 2, `[${width}] exam: accents come from two pens only, red and blue (black is the print)`, String(c.pens));
      await fits(p, 'exam break');
      let k = await parts(p);
      ok(paperOk(k) && k.left === '4', `[${width}] exam: a newsprint sheet with a staple in the top-left corner, behind the boxes`, JSON.stringify([k.shown, k.cover, k.under, k.box, k.ratio, k.staple, k.left, k.back.slice(0, 40)]));
      ok(k.title === null && k.word === null && k.rings.length === 0 && k.score === null && k.rule === 0, `[${width}] exam: no questions, rings or score behind the boxes`, JSON.stringify([k.title, k.word, k.rings.length, k.score, k.rule]));
      ok(stripOk(k, W4), `[${width}] exam: ${k.strip ? 'the eight days up to the exam sit in the free gap of the header: three crossed out, today ringed, the exam day printed black' : 'a narrow header leaves the dates out'}`, JSON.stringify([k.gapL, k.gapR, k.top, k.strip]));
      ok(k.zoneBg === PANEL && k.zoneImg === 'none' && k.r > .1 && k.r < .3 && /^rgba\(29, 28, 26, 0\.8\) 0px 0px 0px [\d.]+px inset$/.test(k.shade) && k.lines && k.lines[0] >= k.lines[1] && k.lines[1] > 0,
        `[${width}] exam: boxes are printed boxes with a thin ink line and nothing drawn on them; a thick and a thin rule run under the header`, JSON.stringify([k.zoneBg, k.zoneImg, k.r, k.shade, k.lines]));
      ok(k.nowBg === HL && k.nowInk === INK, `[${width}] exam: the period now is marked with a highlighter (yellow band, black text)`, JSON.stringify([k.nowBg, k.nowInk]));
      ok(!k.foot || (k.footR <= k.board.r && k.footB <= k.board.b && k.footL > k.dockR), `[${width}] exam: ${k.foot ? 'pencils and an eraser sit in the corner, clear of the dock' : 'no room for the pencils'}`, JSON.stringify([k.foot, k.footL, k.dockR]));
      const want = k => k.strip && k.strip.draw ? ['exam-draw'] : [];
      let mv = await moving(p);
      ok(mv.names.join() === want(k).join() && ['', 'opacity,strokeDashoffset'].includes(mv.props), `[${width}] exam: only the red ring round today is redrawn now and then`, JSON.stringify(mv));
      if (width === 1400) {
        ok(k.strip && k.strip.score === 1 && k.foot, '[1400] exam: a wide board has room for the dates, the hand-written 100 and the pencils', JSON.stringify([k.strip, k.foot]));
        await p.locator('.board').screenshot({ path: `${out}/w-exam.png` });
        await p.emulateMedia({ reducedMotion: 'reduce' });
        ok((await moving(p)).names.length === 0, `[${width}] exam: everything holds still when motion is reduced`);
        k = await parts(p);
        ok(paperOk(k) && stripOk(k, W4) && k.foot, `[${width}] exam: the staple, the dates with today's ring and the pencils are still drawn when motion is reduced`);
        await p.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await st(p, 'mock');
      await fits(p, 'exam mock');
      k = await parts(p);
      let m = await tone(p);
      ok(await vis(p, '#view-mock') && paperOk(k) && stripOk(k, W4) && m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5 && m.now >= 7, `[${width}] exam mock day: the sheet stays, text readable`, JSON.stringify([m, k.strip, k.gapL, k.gapR]));
      await st(p, 'mock', false);
      await sec(p, 'play', true);
      await p.click('#btn-play');
      await fits(p, 'exam play big');
      await p.click('#play-close');
      await sec(p, 'play', false);
      for (const s of ['clean', 'morning', 'closing']) {
        await sim(p, s); await fits(p, `exam ${s}`);
        m = await tone(p);
        ok(m.ink >= 7 && m.sub >= 4.5 && m.accent >= 4.5 && m.head >= 4.5, `[${width}] exam ${s}: text readable on every box and on the sheet`, JSON.stringify(m));
        k = await parts(p);
        ok(paperOk(k) && stripOk(k, W4), `[${width}] exam ${s}: the dates ${k.strip ? 'fit the gap left in the header' : 'are left out of a narrow header'}`, JSON.stringify([k.gapL, k.gapR, k.strip]));
      }
      await sim(p, 'break');
      if (await vis(p, '#btn-cal')) {
        await p.click('#btn-cal');
        await fits(p, 'exam calendar');
        m = await tone(p);
        k = await parts(p);
        ok(m.head >= 4.5 && paperOk(k) && k.rings.length === 0, `[${width}] exam calendar: the weekday row is readable on the newsprint; the sheet stays plain`, JSON.stringify([m.head, k.rings.length]));
        await p.click('#btn-cal');
      }
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] exam: the urgent banner shows`);
      await p.click('#btn-close');
      // 포스터와 앨범은 그대로 눌린다(시험지 층이 누르기를 가로채지 않는다)
      ok(await p.evaluate(() => { const f = document.querySelector('#frames .frame'); if (!f) return true; const r = f.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && !!e.closest('#frames'); }),
        `[${width}] exam: the album frame still takes the touch`);
      // 수업 중: 알림판을 가려 두면 채점한 시험지가 통째로 보인다. 아무것도 움직이지 않는다
      await sim(p, 'class');
      k = await parts(p);
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#deco-foot')) && await vis(p, '#btn-show') && await theme(p) === 'exam', `[${width}] exam class time: the boxes, the dates and the pencils go with the board`);
      ok(coverOk(k, { title: '기말고사', word: 'D-4', left: 4 }), `[${width}] exam class time: the marked paper shows: the title box says 기말고사 and D-4, every question has a red ring, a hand-written 100 sits in the corner, all clear of 알림판 보기 and the dock`,
        JSON.stringify([k.title, k.word, k.left, k.rule, k.rings.length, k.ringInk, k.hits, k.titleBox, k.score, k.ringBox, k.ratio]));
      ok((await moving(p)).names.length === 0, `[${width}] exam class time: nothing moves behind the cover`);
      // 큰 타이머가 뜨면 그 높이의 문항은 비운다
      await p.evaluate(() => { const t = document.querySelector('#cover-timer'); t.hidden = false; t.textContent = '05:58'; renderSheet(); });
      k = await parts(p);
      ok(paperOk(k) && k.rings.length > 0 && k.rings.length < 2 * rowsOf(k) && k.rings.length % 2 === 0 && k.hits === 0 && k.word === 'D-4' && !!k.score, `[${width}] exam class time: with the big timer up, the questions behind it are cleared`, JSON.stringify([k.rings, k.hits, k.rule]));
      await p.evaluate(() => { document.querySelector('#cover-timer').hidden = true; renderSheet(); });
      ok(coverOk(await parts(p), { title: '기말고사', word: 'D-4', left: 4 }), `[${width}] exam class time: the timer gone, the questions are back`);
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-exam-class.png` });
      await p.click('#btn-show');
      k = await parts(p);
      mv = await moving(p);
      ok(await vis(p, '#widget') && paperOk(k) && k.rings.length === 0 && k.title === null && stripOk(k, W4) && mv.names.join() === want(k).join(), `[${width}] exam: shown again, the questions are gone and the dates are back`, JSON.stringify([k.rings.length, k.title, k.strip, mv.names]));
      // 바탕 테마를 골라 보는 동안에는 시험기간이 아니다. 시험지도 날짜 줄도 남지 않고, 예시의 시험은 다시 열이틀 뒤다
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'chalk');
      k = await parts(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.staple === null && k.strip === null && k.back === 'none' && k.shade === 'none' && k.lines === null && k.zoneBg !== PANEL && !k.foot && (await moving(p)).names.length === 0 && /기말고사 D-12/.test(await txt(p, '#ddays')),
        `[${width}] a picked base theme stays as it is: no sheet, dates, printed boxes, rules or pencils left behind`, JSON.stringify([k.shown, k.staple, k.strip, k.back, k.shade, k.lines, k.zoneBg, k.foot]));
      await p.selectOption('#theme-pick', 'exam');
      ok(await theme(p) === 'exam' && stripOk(await parts(p), W4), `[${width}] picked again: exam is back`);
      // 비가 와도 고른 테마가 먼저다
      await st(p, 'raining');
      const drops = await p.evaluate(() => document.querySelector('#rainfall').children.length);
      ok(await theme(p) === 'exam' && drops === 0, `[${width}] exam while it rains: the picked theme stays, no drops`, String(drops));
      await st(p, 'raining', false);
      ok(errs.length === 0, `[${width}] exam: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 날짜 줄은 날마다 한 칸씩 나아간다. 예시의 시험은 고른 날에서 사흘 뒤의 등교일: 월요일(12/7)이면 목요일, 수요일(12/9)과 금요일(12/11)이면 다음 월요일, 달이 바뀌는 11/30(월)이면 12/3(목)
    for (const [mo, day, left, first] of [[11, 7, 3, [11, 3]], [11, 9, 5, [11, 7]], [11, 11, 3, [11, 7]], [10, 30, 3, [10, 26]]]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, mo, day, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const was = await theme(p);
      await p.selectOption('#theme-pick', 'exam');
      const days = span(2026, first[0], first[1], 8), w = { left, days, crossed: days.slice(0, 7 - left), today: [days[7 - left]], exam: [days[7]] };
      let k = await parts(p);
      ok(was !== 'exam' && await theme(p) === 'exam' && paperOk(k) && k.left === String(left) && stripOk(k, w) && k.strip && k.strip.cells.split(',').length === 8,
        `2026/${mo + 1}/${day}: ${7 - left} days crossed out, today ringed, ${left} to go until ${days[7]}`, JSON.stringify([was, k.left, k.strip]));
      const c = await tone(p);
      ok(c.ink >= 7 && c.sub >= 4.5 && c.accent >= 4.5 && c.head >= 4.5, `2026/${mo + 1}/${day}: text readable`, JSON.stringify(c));
      await fits(p, `exam 2026/${mo + 1}/${day}`);
      await sim(p, 'class');
      k = await parts(p);
      ok(coverOk(k, { title: '기말고사', word: `D-${left}`, left }), `2026/${mo + 1}/${day} class time: the title box says D-${left}`, JSON.stringify([k.title, k.word, k.rings.length, k.hits]));
      await sim(p, 'after');
      k = await parts(p);
      ok(await theme(p) === 'exam' && paperOk(k), `2026/${mo + 1}/${day} after school: the sheet stays`, JSON.stringify([k.shown, k.staple]));
      ok(errs.length === 0, `2026/${mo + 1}/${day}: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 어떤 일정을 시험으로 치는지(화면 안의 함수를 바로 불러 본다). 시험 기간을 자료에서 읽는 것은 앱 화면 검사(board-app-check.js)에서 본다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      const names = await p.evaluate(() => [['1학기 1차 지필평가', '2학기 2차 지필평가(1,2학년)', '중간고사', '기말고사', '기말 시험'],
        ['모의고사', '전국연합학력평가', '대학수학능력시험', '수능', '지필평가 성적 확인', '시험 범위 안내', '한국사능력검정시험', '영어듣기평가', '지필평가 문항 출제 마감', '수능 대비 모의평가', '겨울방학', '']].map(l => l.map(isExam).join()).join('|'));
      ok(names === 'true,true,true,true,true|false,false,false,false,false,false,false,false,false,false,false,false', '지필평가·중간고사·기말고사 count as the exam; mock exams, the suneung and notices about an exam do not', names);
      ok(errs.length === 0, 'exam reading: no page errors', JSON.stringify(errs));
      await p.close();
    }
  }
  console.log('[meals and calendar file]');
  {
    // 예시 화면에서는 급식·학사일정 파일(neis.json)을 받지 않는다 (예시 자료만 보인다)
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const asked = []; p.on('request', r => { if (/neis\.json/.test(r.url())) asked.push(r.url()); });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await p.waitForTimeout(300);
    ok(asked.length === 0, 'the example page never asks for the meals file', JSON.stringify(asked));
    await p.close();
  }
  console.log('[season theme structure]');
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    const shape = () => p.evaluate(() => {
      const z = getComputedStyle(document.querySelector('.zone-notice')), u = document.querySelector('.board').clientWidth / 100;
      const now = document.querySelector('.tt .now'), head = getComputedStyle(document.querySelector('#head'), '::after');
      const a = document.querySelector('.zone-notice').getBoundingClientRect(), c = document.querySelector('#tt-box').getBoundingClientRect();
      return { r: +(parseFloat(z.borderTopLeftRadius) / u).toFixed(2), shadow: z.boxShadow, gap: +((c.left - a.right) / u).toFixed(2),
        back: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage, nowBg: now && getComputedStyle(now).backgroundColor,
        nowInk: now && getComputedStyle(now.querySelector('.sub')).color, ink: getComputedStyle(document.querySelector('.board')).color, rule: head.content !== 'none' && head.content !== 'normal' };
    });
    await p.selectOption('#theme-pick', 'chalk');
    const chalk = await shape();
    ok(chalk.shadow === 'none' && chalk.r === 1.3, 'chalk: plain rounded panels', JSON.stringify(chalk));
    await p.selectOption('#theme-pick', 'xmas');
    let k = await shape();
    ok(k.r === 1.7 && k.shadow.includes('rgba(0, 0, 0') && k.back.includes('repeating-linear-gradient') && k.gap > chalk.gap, 'xmas: gift-box panels on tartan paper, wider gaps', JSON.stringify(k));
    ok(k.nowBg === 'rgb(126, 41, 48)' && k.nowInk === k.ink, 'xmas: the period now is cranberry with white text', JSON.stringify(k));
    await fits(p, 'xmas structure');
    await p.selectOption('#theme-pick', 'newyear');
    k = await shape();
    ok(k.r === .2 && k.shadow.includes('rgb(75, 56, 44)') && k.gap > chalk.gap, 'newyear: square paper panes with wooden muntins', JSON.stringify(k));
    await fits(p, 'newyear structure');
    await p.selectOption('#theme-pick', 'grad');
    k = await shape();
    ok(k.r === .45 && k.shadow.includes('inset') && k.shadow.includes('rgba(207, 166, 90') && k.rule, 'grad: certificate panels with a gold line, a gold rule under the header', JSON.stringify(k));
    await fits(p, 'grad structure');
    await p.selectOption('#theme-pick', 'chalk');
    k = await shape();
    ok(k.shadow === 'none' && k.r === 1.3 && k.gap === chalk.gap && !k.rule, 'back to chalk: nothing left behind', JSON.stringify(k));
    ok(errs.length === 0, 'season structure: no page errors', JSON.stringify(errs));
    await p.close();
  }

  // 바탕 테마 여덟: 골라 보기, 대비, 테마마다 다른 판의 생김새와 그림. 스티커·크레파스·상자 고양이는 밝은 테마다
  // 상자 고양이는 머리줄의 고양이가, 하늘은 머리줄의 구름과 전깃줄의 새가 아주 조금 움직인다. 나머지는 움직이지 않는다
  // 테마마다 시간표나 날짜를 따라 바뀌는 장치가 하나씩 있다(아래 [living devices] 에서 시각·날짜별로 본다)
  console.log('[base themes]');
  {
    // 보이는 판마다 바탕 빛깔(속이 비치면 칠판 바탕에 겹친 빛깔)과 글자의 밝기 대비를 잰다
    const tone = p => p.evaluate(() => {
      const root = getComputedStyle(document.documentElement), v = k => root.getPropertyValue(k).trim();
      const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
      const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
      const over = (top, under) => top.slice(0, 3).map((x, i) => under[i] + (x - under[i]) * (top.length > 3 ? top[3] : 1));
      const bg = rgb(v('--bg')), ink = rgb(v('--ink')), sub = rgb(v('--sub')), past = rgb(v('--past')), panel = rgb(v('--panel'));
      const shown = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
      const zones = [...document.querySelectorAll('#widget .zone')].filter(shown).map(z => over(rgb(getComputedStyle(z).backgroundColor), bg));
      const worst = f => Math.min(...zones.map(f));
      // 흐린 글자(지난 교시)는 시간표 판에만 쓴다
      const tt = [...document.querySelectorAll('#tt-box, #mock-tt, #closing-tt-box')].filter(shown).map(z => over(rgb(getComputedStyle(z).backgroundColor), bg))[0] || panel;
      const board = document.querySelector('.board'), zone = document.querySelector('.zone-notice, .closing-main, .mock-now, .zones > .zone'), zs = getComputedStyle(zone);
      return {
        zones: zones.length, tones: new Set(zones.map(z => z.map(Math.round).join())).size,
        ink: worst(z => ratio(ink, z)), sub: worst(z => ratio(sub, z)), past: ratio(past, tt), inkBg: ratio(ink, bg), inkPanel: ratio(ink, panel),
        now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))), urgent: ratio(rgb(v('--on-pink')), rgb(v('--pink'))), bg: lum(bg),
        // 판 제목·D-day·교시에 쓰는 빛깔 글자도 판 위에서 읽히는지 (밝은 테마에서 본다)
        accent: Math.min(...['--butter', '--pink', '--sky', '--mint', '--lav'].map(k => worst(z => ratio(rgb(v(k)), z)))),
        // 속이 비치는 판을 바탕에 겹친 빛깔이 --panel 과 같은지 (비치면 안 되는 곳에 --panel 을 쓰므로)
        off: Math.max(...over(rgb(v('--zone').startsWith('var') ? v('--panel') : v('--zone')), bg).map((x, i) => Math.abs(x - panel[i]))),
        panel: v('--panel'),
        // 판의 생김새: 모서리, 판에 그린 것(바늘땀·꺾쇠), 칠판 바탕에 깐 그림, 판 사이 틈
        shape: [Math.round(parseFloat(zs.borderTopLeftRadius) / board.clientWidth * 1000), zs.backgroundImage === 'none' ? '' : zs.backgroundImage.split('gradient').length - 1,
          getComputedStyle(board, '::before').backgroundImage === 'none' || getComputedStyle(board, '::before').content === 'none' ? '' : 'backdrop',
          Math.round(parseFloat(getComputedStyle(document.querySelector('.body')).columnGap) / board.clientWidth * 1000)].join('/'),
        moves: document.getAnimations().length,
      };
    });
    // 머리줄에 그린 그림이 글자가 없는 가운데 빈 곳 안에 있는지
    const art = p => p.evaluate(() => {
      const head = document.querySelector('#head'), end = head.querySelector('.head-end'), foot = document.querySelector('#deco-foot');
      const seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const marks = [...document.querySelectorAll('#deco svg > *')], boxes = marks.map(e => e.getBoundingClientRect()).filter(r => r.width > 0);
      const widget = document.querySelector('#widget').getBoundingClientRect(), body = document.querySelector('.body').getBoundingClientRect();
      return {
        svgs: document.querySelectorAll('#deco svg').length, marks: marks.length, stars: document.querySelectorAll('#deco svg > circle, #deco svg > path[fill^="var"]').length,
        inside: boxes.every(r => r.left >= left - 1 && r.right <= right + 1 && r.bottom <= body.top + 1 && r.top >= widget.top - widget.height * .03),
        room: (right - left) / document.querySelector('.board').clientWidth * 100, foot: !foot.hidden && foot.querySelectorAll('svg').length === 1, corner: foot.hidden || !foot.querySelector('svg') ? '' : foot.querySelector('svg').getAttribute('viewBox'),
        deco: !!document.querySelector('#deco').getBoundingClientRect().width,
        // 아래 구석 그림이 오른쪽 아래 단추(긴급 확인·미니 게임·달력)와 겹치지 않는지
        clear: foot.hidden || [...document.querySelectorAll('.foot-end > *')].filter(seen).map(e => e.getBoundingClientRect())
          .every(b => { const f = foot.getBoundingClientRect(); return b.right <= f.left || b.left >= f.right || b.bottom <= f.top || b.top >= f.bottom; }),
      };
    });
    // 움직이는 것: 어디에 있는지(머리줄·아래 구석), 무엇이 바뀌는지, 한 번에 몇 초인지
    const motion = p => p.evaluate(() => document.getAnimations().map(a => {
      const e = a.effect.target, own = k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k);
      return { where: e.closest('#deco') ? 'head' : e.closest('#deco-foot') ? 'foot' : 'else', props: [...new Set(a.effect.getKeyframes().flatMap(f => Object.keys(f).filter(own)))].join(), secs: a.effect.getComputedTiming().duration / 1000,
        size: (r => Math.round(r.width * r.height / (document.querySelector('.board').clientWidth ** 2 * 9 / 16) * 10000) / 100)(e.getBoundingClientRect()) };
    }));
    // 하늘 테마의 판 빛깔은 시각을 따라 바뀐다: 10:35(쉬는 시간)의 빛깔
    const WANT = [['chalk', '#32413a'], ['night', '#222845'], ['jogakbo', '#35302c'], ['grid', '#1e2630'], ['sticker', '#f4efef'], ['crayon', '#ece8df'], ['catbox', '#d8bf99'], ['haneul', '#2d3d5c'], ['pixel', '#2e2349']];
    const LIGHT = ['sticker', 'crayon', 'catbox'], TONED = ['jogakbo', 'sticker', 'crayon', 'catbox'], MOVING = { catbox: [3, 4], haneul: [3, 7] }; // [많아야 몇 개, 한 번에 적어도 몇 초]
    for (const width of [1400, 760]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const shapes = new Set(), panels = new Set();
      for (const [name, panel] of WANT) {
        await p.selectOption('#theme-pick', name);
        const c = await tone(p), a = await art(p);
        shapes.add(c.shape); panels.add(c.panel);
        ok(await p.evaluate(() => document.documentElement.dataset.theme || 'chalk') === name && c.panel === panel, `[${width}] ${name}: picked`, JSON.stringify(c));
        if (LIGHT.includes(name)) ok(c.ink >= 7 && c.inkBg >= 7 && c.inkPanel >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.accent >= 4.5 && c.bg > .55 && c.bg < .8 && c.zones >= 6,
          `[${width}] ${name}: light but toned down (not glaring), text and coloured text contrast high enough on every panel`, JSON.stringify(c));
        else ok(c.ink >= 7 && c.inkBg >= 7 && c.inkPanel >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bg < .03 && c.zones >= 6,
          `[${width}] ${name}: dark, text contrast high enough on every panel`, JSON.stringify(c));
        ok(c.off <= 3, `[${width}] ${name}: --panel matches the see-through panel over the board`, JSON.stringify(c));
        if (MOVING[name]) {
          const mv = await motion(p);
          ok(mv.length >= 1 && mv.length <= MOVING[name][0] && mv.every(m => m.where !== 'else' && m.props === 'transform' && m.secs >= MOVING[name][1] && m.size < 1),
            `[${width}] ${name}: only a few small things in the header and corner drawings move, slowly (transform only)`, JSON.stringify(mv));
        } else ok(c.moves === 0, `[${width}] ${name}: nothing moves`);
        if (name === 'chalk') {
          const t = await p.evaluate(() => { const g = document.querySelector('#deco [data-tally]'); return g ? [g.dataset.tally, g.querySelectorAll('path').length] : null; });
          ok(a.svgs === 1 && a.inside && a.foot && a.corner === '0 0 40 30' && t && t[0] === '2' && t[1] === 2, `[${width}] chalk at 10:35: two chalk strokes of 正 for the two periods done, the felt eraser and chalk in the corner`, JSON.stringify([a, t]));
        }
        if (name === 'jogakbo') {
          const w = await p.evaluate(() => { const s = document.querySelector('#deco svg'); return s ? [s.dataset.week, s.dataset.today, s.querySelectorAll(':scope > path[fill-opacity]').length] : null; });
          ok(a.foot && a.corner === '0 0 38 34' && (a.room < 15.5 ? a.svgs <= 1 : a.svgs === 1 && a.inside && w[0] === '3' && w[1] === '3' && w[2] === 4),
            `[${width}] jogakbo on a Thursday: four patches sewn (today's has the needle), the spool of thread in the corner`, JSON.stringify([a, w]));
        }
        if (TONED.includes(name)) ok(c.tones >= 6, `[${width}] ${name}: the panels are coloured differently`, JSON.stringify(c));
        else ok(c.tones <= 2, `[${width}] ${name}: one panel tone (and the birthday panel)`, JSON.stringify(c));
        if (name === 'night') ok(a.svgs === 1 && a.stars === 7 && a.inside && a.foot, `[${width}] night in December: Orion in the free gap of the header, the moon in the corner`, JSON.stringify(a));
        if (name === 'night') { const m = await p.evaluate(() => { const s = document.querySelector('#deco-foot svg'); return [s.dataset.moon, +s.dataset.lit, s.querySelectorAll('path[fill="var(--butter)"]').length]; });
          ok(/^\d+$/.test(m[0]) && m[1] <= 6 && m[2] === 0, `[${width}] night on 12/10/2026: the moon in the corner is new (only its rim)`, JSON.stringify(m)); }
        if (name === 'grid') { const f = await p.evaluate(() => { const s = document.querySelector('#deco svg'); return s ? [+s.dataset.flight, s.querySelectorAll('[data-axis] path').length, !!s.querySelector('[data-trail]'), !!s.querySelector('[data-plane]')] : null; });
          ok(a.room < 17 ? a.svgs <= 1 : a.svgs === 1 && a.marks === 3 && a.inside && f[0] > 15 && f[0] < 40 && f[1] === 8 && f[2] && f[3], `[${width}] grid at 10:35: the paper plane is part of the way across the free gap of the header, its trail behind, a tick for each period`, JSON.stringify([a, f])); }
        if (name === 'grid') ok(a.foot && a.corner === '0 0 36 36', `[${width}] grid: the compass in the corner`, JSON.stringify(a.corner));
        if (name === 'pixel') {
          const k = await p.evaluate(() => {
            const z = getComputedStyle(document.querySelector('#today-box')), s = document.querySelector('#deco svg[data-live="hp"]');
            return { edge: (z.boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length, rims: z.backgroundImage.split('gradient').length - 1, scheme: getComputedStyle(document.documentElement).colorScheme,
              hp: s ? [s.dataset.hp, s.dataset.max, s.dataset.clear, s.querySelectorAll('[data-heart="1"]').length, s.querySelectorAll('[data-heart="0"]').length].join() : '' };
          });
          ok(k.edge === 4 && k.rims === 8, `[${width}] pixel: every panel is a pixel window (a dark outline with notched corners, a light rim inside)`, JSON.stringify(k));
          ok((a.room < 12.8 ? a.svgs === 0 : a.svgs === 1 && a.inside && k.hp === '5,7,0,5,2') && a.foot && a.corner === '0 -6 16 18',
            `[${width}] pixel at 10:35: five of seven hearts are left after two periods (in the free gap of the header), the treasure chest in the corner`, JSON.stringify([a, k]));
        }
        ok(a.clear, `[${width}] ${name}: the corner drawing keeps clear of the buttons at the bottom right`, JSON.stringify(a));
        if (name === 'sticker') {
          const sub = await p.evaluate(() => { const g = document.querySelector('#deco [data-subject]'); return g ? g.dataset.subject : null; });
          ok(a.svgs === 1 && a.marks >= 1 && a.marks <= 3 && (a.room < 14.9 || a.marks === 3) && (a.room > 11.3 || a.marks === 1) && a.inside && a.foot && sub === 'abc', `[${width}] sticker at 10:35: the sticker of the coming subject (영어) with a heart and a star in the free gap of the header, the rainbow in the corner`, JSON.stringify([a, sub]));
          const k = await p.evaluate(() => {
            const z = getComputedStyle(document.querySelector('#today-box')), r = e => document.querySelector(e).getBoundingClientRect();
              return { rim: /rgb\(247, 243, 241\) 0px 0px 0px/.test(z.boxShadow), scheme: getComputedStyle(document.documentElement).colorScheme, now: getComputedStyle(document.querySelector('.tt .now')).backgroundImage };
          });
          ok(k.rim && k.scheme === 'light' && k.now.includes('gradient'), `[${width}] sticker: cream die-cut rim round each panel, light colour scheme, highlighter on the current period`, JSON.stringify(k));
        }
        if (name === 'crayon') {
          const dish = await p.evaluate(() => { const g = document.querySelector('#deco [data-meal]'); return g ? g.dataset.meal : null; });
          ok((a.room < 8 ? a.svgs <= 1 : a.svgs === 1 && a.inside) && (a.room < 13 ? true : dish === 'chicken'), `[${width}] crayon: the crayon sun in the free gap of the header, and beside it a drawing of today's lunch (닭갈비 → a drumstick)`, JSON.stringify([a, dish]));
          ok(a.foot, `[${width}] crayon: three crayons in the corner`, JSON.stringify(a));
          const k = await p.evaluate(() => {
            const z = getComputedStyle(document.querySelector('#today-box')), n = getComputedStyle(document.querySelector('.tt .now'));
            return { mask: z.webkitMaskBoxImageSource || '', grain: z.backgroundImage, shadow: z.boxShadow, scheme: getComputedStyle(document.documentElement).colorScheme, now: n.backgroundImage, paper: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage };
          });
          ok(k.mask.startsWith('url(') && k.grain.startsWith('url(') && k.shadow === 'none' && k.scheme === 'light' && k.now.startsWith('url(') && k.paper.startsWith('url('),
            `[${width}] crayon: rough crayon edges and wax grain on each panel, no shadow, paper grain behind, the current period scribbled in yellow crayon`, JSON.stringify(k).slice(0, 300));
        }
        if (name === 'catbox') {
          ok(a.svgs === 1 && a.inside && a.foot, `[${width}] catbox: a cat sits on a box in the free gap of the header, a kitten in a box in the corner`, JSON.stringify(a));
          const k = await p.evaluate(() => {
            const z = getComputedStyle(document.querySelector('#today-box')), n = getComputedStyle(document.querySelector('.tt .now')), cat = document.querySelector('#deco [data-cat]');
            const zone = [...document.querySelectorAll('#widget .zone')].filter(e => !e.closest('[hidden]')).map(e => e.getBoundingClientRect()), c = cat && cat.getBoundingClientRect();
            return { lid: /rgb\(236, 220, 188\) 0px -/.test(z.boxShadow), scheme: getComputedStyle(document.documentElement).colorScheme, now: n.backgroundColor, wall: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage.includes('gradient'),
              sits: !!c && zone.some(r => c.left >= r.left - 1 && c.right <= r.right + 1 && Math.abs(c.bottom - r.top) <= document.querySelector('.board').clientWidth * .006) };
          });
          ok(k.lid && k.scheme === 'light' && k.now === 'rgb(253, 248, 238)' && k.wall && k.sits,
            `[${width}] catbox: every panel is a box with a pale lid edge, the wall and floor behind, a white label on the current period, the cat sits right on the top edge of a panel`, JSON.stringify(k));
        }
        if (name === 'haneul') {
          ok(a.room < 9 ? a.svgs === 0 : a.svgs === 1 && a.inside, `[${width}] haneul: the path of the sun in the free gap of the header`, JSON.stringify(a));
          ok(a.foot, `[${width}] haneul: birds on a wire in the corner`, JSON.stringify(a));
          const k = await p.evaluate(() => {
            const root = document.documentElement, v = n => getComputedStyle(root).getPropertyValue(n).trim(), before = getComputedStyle(document.querySelector('.board'), '::before').backgroundImage;
            const z = getComputedStyle(document.querySelector('#today-box')), n = getComputedStyle(document.querySelector('.tt .now'));
            return { sky: root.dataset.sky, top: v('--sky-top'), layers: before.split('gradient(').length - 1, town: before.includes('url('), glass: z.backgroundImage.includes('gradient'), pill: parseFloat(n.borderTopLeftRadius) > parseFloat(z.borderTopLeftRadius),
              dots: document.querySelectorAll('#deco [data-periods] circle').length, on: document.querySelectorAll('#deco [data-periods] [data-on]').length, sun: !!document.querySelector('#deco [data-sun]') };
          });
          ok(k.sky === 'day' && /^#[0-9a-f]{6}$/.test(k.top) && k.layers >= 3 && k.town && k.glass && k.pill && k.sun && k.dots === 7 && k.on === 2,
            `[${width}] haneul at 10:35: a daytime sky gradient with the town along the bottom, glassy panels, the current period as a pill, the sun on its path with a dot for each period (2 begun)`, JSON.stringify(k));
        }
        await fits(p, `${name} break`);
        if (width === 1400 && name !== 'chalk') await p.locator('.board').screenshot({ path: `${out}/w-theme-${name}.png` });
        if (name === 'chalk') continue;
        // 다른 화면에서도: 모의고사, 청소, 종례, 긴 자료, 큰 놀이 판
        await st(p, 'mock');
        let m = await tone(p), ma = await art(p);
        ok(await vis(p, '#view-mock') && m.ink >= 7 && m.sub >= 4.5 && ma.inside, `[${width}] ${name} mock: readable, the drawing keeps clear of the header text`, JSON.stringify([m, ma]));
        await fits(p, `${name} mock`);
        await st(p, 'mock', false);
        await sim(p, 'clean');
        m = await tone(p); ma = await art(p);
        ok(await vis(p, '#view-clean') && m.ink >= 7 && m.sub >= 4.5 && ma.inside && (!TONED.includes(name) || m.tones >= 6), `[${width}] ${name} clean`, JSON.stringify([m, ma]));
        await fits(p, `${name} clean`);
        await sim(p, 'closing');
        m = await tone(p); ma = await art(p);
        ok(await vis(p, '#view-closing') && m.ink >= 7 && m.sub >= 4.5 && ma.inside, `[${width}] ${name} closing`, JSON.stringify([m, ma]));
        await fits(p, `${name} closing`);
        // 수업 중: 알림판과 함께 그림도 가려진다. 바탕은 남는다
        await sim(p, 'class');
        ma = await art(p);
        ok(!(await vis(p, '#widget')) && !ma.deco && !ma.foot && await vis(p, '#btn-show'), `[${width}] ${name} class time: the drawings are hidden with the board`, JSON.stringify(ma));
        await p.click('#btn-show');
        ma = await art(p);
        ok(await vis(p, '#widget') && ma.inside && (!['night', 'sticker', 'crayon', 'catbox', 'haneul'].includes(name) || ma.foot), `[${width}] ${name}: shown again with the board`, JSON.stringify(ma));
        await sim(p, 'break');
        await st(p, 'short'); await st(p, 'acall');
        await fits(p, `${name} short day, all 방과후 off`);
        await st(p, 'short', false); await st(p, 'acall', false);
        await sec(p, 'play', true);
        await p.click('#btn-play');
        const big = await p.evaluate(() => { const cs = getComputedStyle(document.querySelector('#play')); return { big: document.querySelector('#play').classList.contains('big'), alpha: (cs.backgroundColor.match(/[\d.]+/g) || []).length > 3 ? +cs.backgroundColor.match(/[\d.]+/g)[3] : 1 }; });
        ok(big.big && big.alpha === 1, `[${width}] ${name}: the big play panel is not see-through`, JSON.stringify(big));
        await fits(p, `${name} big play panel`);
        await p.click('#play-close');
        await sec(p, 'play', false);
        await p.click('#btn-urgent');
        const over = await p.evaluate(() => { const r = document.querySelector('#banner').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 3); return !!e.closest('#banner'); });
        ok(await vis(p, '#banner') && over, `[${width}] ${name}: the urgent banner covers the top edge`);
        await p.click('#btn-close');
      }
      ok(shapes.size === WANT.length && panels.size === WANT.length, `[${width}] ${WANT.length} base themes, each with its own panel shape`, JSON.stringify([...shapes]));
      await p.selectOption('#theme-pick', 'chalk');
      const left = await p.evaluate(() => ({ sky: document.documentElement.dataset.sky || '', vars: ['--panel', '--hl', '--sky-top', '--sun'].map(k => document.documentElement.style.getPropertyValue(k)).join(''), moves: document.getAnimations().length }));
      ok((await tone(p)).panel === '#32413a' && await chalkOnly(p) && !left.sky && !left.vars && left.moves === 0, `[${width}] back to chalk: nothing left behind but the chalk tally (the sky colours the sky theme wrote are gone)`, JSON.stringify(left));
      ok(errs.length === 0, `[${width}] base themes: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 밤하늘의 별자리는 계절마다 다르다: 겨울 오리온(7), 봄 북두칠성(7), 여름 백조(6), 가을 카시오페이아(5)
    for (const [month, stars, lines] of [[0, 7, 7], [3, 7, 7], [6, 6, 5], [9, 5, 4], [11, 7, 7]]) {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2027, month, 15, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'night');
      const a = await art(p), n = await p.evaluate(() => (document.querySelector('#deco svg > path[fill="none"]').getAttribute('d').match(/M/g) || []).length);
      ok(a.stars === stars && n === lines && a.inside, `night in month ${month + 1}: ${stars} stars, ${lines} lines`, JSON.stringify([a, n]));
      await p.close();
    }

    // 하늘 테마는 하루를 따라 바뀐다: 동틀 녘(1교시 70분 전) → 낮 → 해 질 녘 → 밤. 어느 때에도 하늘 위 글자와 판 위 글자가 읽히고, 해(밤에는 달)는 길을 따라 앞으로만 간다
    {
      const seen = { panels: new Set(), tops: new Set(), suns: [] };
      for (const [at, mode] of [['06:30', 'night'], ['07:40', 'dusk'], ['09:20', 'day'], ['10:35', 'day'], ['12:50', 'day'], ['15:15', 'day'], ['17:10', 'dusk'], ['18:30', 'night'], ['23:30', 'night'], ['03:00', 'night']]) {
        const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
        const errs = []; p.on('pageerror', e => errs.push(String(e)));
        await p.clock.install({ time: new Date(2026, 11, 10, +at.slice(0, 2), +at.slice(3), 20) });
        await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
        await p.selectOption('#theme-pick', 'haneul');
        if (await vis(p, '#btn-show')) await p.click('#btn-show'); // 수업 중이면 알림판을 열어 놓고 본다
        const a = await art(p), k = await p.evaluate(() => {
          const root = document.documentElement, cs = getComputedStyle(root), v = n => cs.getPropertyValue(n).trim();
          const rgb = c => c.startsWith('#') ? [0, 2, 4].map(i => parseInt(c.slice(1 + i, 3 + i), 16)) : c.match(/[\d.]+/g).map(Number);
          const lum = c => { const [r, g, b] = c.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
          const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
          const top = rgb(v('--sky-top')), mid = rgb(v('--sky-mid')), low = rgb(v('--sky-low')), panel = rgb(v('--panel')), near = top.map((x, i) => x + (mid[i] - x) * .2); // 머리줄 높이의 하늘빛
          const col = q => rgb(getComputedStyle(document.querySelector(q)).color), on = (q, ...under) => Math.min(...under.map(u => ratio(col(q), u)));
          const sun = document.querySelector('#deco [data-sun]'), moon = document.querySelector('#deco [data-moon]'), dday = document.querySelector('#ddays b');
          return { sky: root.dataset.sky, panel: v('--panel'), top: v('--sky-top'),
            time: on('#time', top, near), date: on('#date', top, near), cls: on('#class-name', top, near), dday: dday ? Math.min(ratio(rgb(getComputedStyle(dday).color), top), ratio(rgb(getComputedStyle(dday).color), near)) : 9, label: on('#home-label', low),
            ink: ratio(rgb(v('--ink')), panel), sub: ratio(rgb(v('--sub')), panel), past: ratio(rgb(v('--past')), panel), now: ratio(rgb(v('--on-hl')), rgb(v('--hl'))),
            sun: sun ? +sun.dataset.sun : null, moon: !!moon, stars: document.querySelectorAll('#deco svg path[d*="Q"], #deco svg circle').length,
            dots: document.querySelectorAll('#deco [data-periods] circle').length, moving: document.getAnimations().length };
        });
        ok(k.sky === mode && /^#[0-9a-f]{6}$/.test(k.panel), `haneul at ${at}: the sky is ${mode}`, JSON.stringify(k));
        ok(k.time >= 7 && k.date >= 4.5 && k.cls >= 4.5 && k.dday >= 4.5 && k.label >= 4.5, `haneul at ${at}: the header text and the label at the bottom read on the sky`, JSON.stringify(k));
        ok(k.ink >= 7 && k.sub >= 4.5 && k.past >= 3 && k.now >= 7, `haneul at ${at}: the text reads on the panels and on the current period`, JSON.stringify(k));
        ok(a.svgs === 1 && a.inside && a.foot && a.clear && (mode === 'night' ? k.moon && k.sun === null && k.dots === 0 : !k.moon && k.sun !== null && k.dots === 7),
          `haneul at ${at}: ${mode === 'night' ? 'the moon and stars' : 'the sun and a dot for each period'} on the path, inside the free gap of the header`, JSON.stringify([a, k]));
        ok(k.moving <= 3, `haneul at ${at}: at most two clouds and one bird move`, JSON.stringify(k));
        await fits(p, `haneul ${at}`);
        if (mode !== 'night') seen.suns.push(k.sun);
        seen.panels.add(k.panel); seen.tops.add(k.top);
        ok(errs.length === 0, `haneul at ${at}: no page errors`, JSON.stringify(errs));
        await p.close();
      }
      ok(seen.suns.every((x, i) => i === 0 || x > seen.suns[i - 1]) && seen.suns[0] < 10 && seen.suns[seen.suns.length - 1] > 90, 'haneul: the sun only moves forward along its path through the day, from one end to the other', JSON.stringify(seen.suns));
      ok(seen.tops.size >= 8 && seen.panels.size >= 6, 'haneul: the sky and the panels take a different colour through the day', JSON.stringify([[...seen.tops], [...seen.panels]]));
      // 1분이 지나면 해가 그만큼 가고, 판 빛깔도 따라 바뀐다. 다른 테마로 바꾸면 써 둔 하늘빛이 지워진다
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2026, 11, 10, 16, 40, 20) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', 'haneul');
      if (await vis(p, '#btn-show')) await p.click('#btn-show');
      const read = () => p.evaluate(() => ({ sun: +(document.querySelector('#deco [data-sun]') || { dataset: { sun: -1 } }).dataset.sun, top: document.documentElement.style.getPropertyValue('--sky-top'), sky: document.documentElement.dataset.sky || '' }));
      const before = await read();
      await p.clock.runFor(20 * 60 * 1000);
      const after = await read();
      ok(before.sun >= 0 && after.sun > before.sun && after.top !== before.top, 'haneul: twenty minutes later the sun has moved on and the sky has changed', JSON.stringify([before, after]));
      await p.selectOption('#theme-pick', 'night');
      const gone = await read();
      ok(!gone.top && !gone.sky && (await tone(p)).panel === '#222845', 'haneul → night: the sky colours it wrote are removed', JSON.stringify(gone));
      await p.close();
    }

    // 눈 오는 날: 눈이 내리는 동안 켜지는 테마. 눈송이만 조금 움직인다
    console.log('[snow]');
    const SNOW = '#2e3947';
    const theme = p => p.evaluate(() => document.documentElement.dataset.theme || 'chalk');
    const sky = p => p.evaluate(() => {
      const box = document.querySelector('#snowfall'), flakes = [...box.children], anims = document.getAnimations();
      const props = new Set();
      for (const a of anims) for (const k of a.effect.getKeyframes()) for (const key of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) props.add(key);
      const board = document.querySelector('.board').getBoundingClientRect();
      const sizes = flakes.map(f => f.getBoundingClientRect().width / board.width * 100);
      return {
        shown: !box.hidden, flakes: flakes.length, running: anims.filter(a => a.playState === 'running').length,
        onlyFlakes: anims.every(a => a.effect.target && a.effect.target.parentElement === box), props: [...props].sort().join(),
        // 눈송이는 산 그림(#ridges, 단풍 테마의 바탕. 다른 테마에서는 숨는다) 바로 다음이고 판보다 앞이다: 단풍 테마에서 눈이 와도 산 앞, 판 뒤로 내린다
        first: document.querySelector('.board').children[1] === box && document.querySelector('.board').firstElementChild.id === 'ridges', through: getComputedStyle(box).pointerEvents === 'none',
        biggest: sizes.length ? Math.max(...sizes) : 0, kept: flakes.length ? flakes[0].dataset.kept || '' : '',
        seconds: flakes.map(f => parseFloat(getComputedStyle(f).animationDuration)).filter(x => x > 0),
      };
    });
    for (const width of [1400, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      let k = await sky(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.flakes === 0 && k.running === 0, `[${width}] no snow: chalk, no flakes made`, JSON.stringify(k));

      await p.selectOption('#theme-pick', 'snow');
      k = await sky(p);
      const c = await tone(p), a = await art(p);
      ok(await theme(p) === 'snow' && c.panel === SNOW, `[${width}] picked snow`, JSON.stringify(c));
      ok(c.ink >= 7 && c.inkBg >= 7 && c.inkPanel >= 7 && c.sub >= 4.5 && c.past >= 3 && c.now >= 7 && c.urgent >= 7 && c.bg < .03 && c.zones >= 6,
        `[${width}] snow: dark, text contrast high enough on every panel`, JSON.stringify(c));
      ok(c.off <= 3, `[${width}] snow: --panel matches the see-through panel over the board`, JSON.stringify(c));
      ok(a.svgs === 0 && a.foot, `[${width}] snow: nothing in the header, the snowman in the corner`, JSON.stringify(a));
      ok(k.shown && k.flakes === 26 && k.running === 26 && k.onlyFlakes && k.props === 'opacity,transform', `[${width}] snow: 26 flakes fall, moving only transform and opacity`, JSON.stringify(k));
      ok(k.first && k.through, `[${width}] snow: the flakes are behind the panels and let touches through`, JSON.stringify(k));
      ok(k.biggest < 1 && Math.min(...k.seconds) >= 24 && Math.max(...k.seconds) <= 40, `[${width}] snow: small flakes, 24 to 40 seconds each`, JSON.stringify(k));
      await fits(p, 'snow break');
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-snow.png` });

      // 다시 그려도 눈송이를 새로 만들지 않는다 (만들면 처음부터 다시 떨어진다)
      await p.evaluate(() => { document.querySelector('#snowfall').firstElementChild.dataset.kept = 'yes'; });
      await p.clock.runFor(61000);
      k = await sky(p);
      ok(k.flakes === 26 && k.kept === 'yes', `[${width}] snow: flakes are kept across redraws`, JSON.stringify(k));

      await st(p, 'mock');
      await fits(p, 'snow mock');
      ok(await vis(p, '#view-mock') && (await sky(p)).flakes === 26, `[${width}] snow mock day`);
      await st(p, 'mock', false);
      await sim(p, 'clean');
      await fits(p, 'snow clean');
      await sim(p, 'closing');
      await fits(p, 'snow closing');
      await p.click('#btn-swap');
      ok(await vis(p, '#view-normal'), `[${width}] snow: a header button under the falling snow still works`);
      await p.click('#btn-swap');

      // 수업 중: 알림판과 함께 눈도 멈춘다 (가려 둔 화면에서 움직이는 것이 없게)
      await sim(p, 'class');
      k = await sky(p);
      const slow = await p.evaluate(() => document.getAnimations().map(a => a.animationName + ':' + a.effect.target.parentElement.className));
      ok(!(await vis(p, '#widget')) && !k.shown && k.flakes === 0 && slow.length === 12 && slow.every(n => n === 'cv-flake:cv-move') && await theme(p) === 'snow', `[${width}] snow class time: the falling layer is empty while the board is covered, only the cover's twelve slow flakes move`, JSON.stringify([k, slow]));
      await p.click('#btn-show');
      k = await sky(p);
      ok(k.shown && k.flakes === 26 && k.running === 26, `[${width}] snow: falls again when the board is shown`, JSON.stringify(k));
      await sim(p, 'break');
      await p.click('#btn-urgent');
      ok(await vis(p, '#banner'), `[${width}] snow: the urgent banner shows`);
      await p.click('#btn-close');

      // 자동: "눈 오는 중"을 켜면 눈 오는 날, 끄면 고른 바탕 테마
      await p.selectOption('#theme-pick', '');
      ok(await theme(p) === 'chalk' && (await sky(p)).flakes === 0, `[${width}] 자동 without snow: chalk again, flakes removed`);
      await st(p, 'snowing');
      k = await sky(p);
      ok(await theme(p) === 'snow' && k.flakes === 26 && k.running === 26, `[${width}] 자동 while it snows: the snow theme with flakes`, JSON.stringify(k));
      // 바탕 테마를 골라 보는 동안에는 눈이 내리지 않는다 (고른 테마를 그대로 보여 준다)
      await p.selectOption('#theme-pick', 'night');
      k = await sky(p);
      ok(await theme(p) === 'night' && k.flakes === 0 && k.running === 0, `[${width}] a picked base theme stays still even while it snows`, JSON.stringify(k));
      await p.selectOption('#theme-pick', 'xmas');
      k = await sky(p);
      ok(await theme(p) === 'xmas' && k.flakes === 26, `[${width}] picked xmas while it snows: flakes over the season theme`, JSON.stringify(k));
      await fits(p, 'xmas with snow');
      await p.selectOption('#theme-pick', '');
      await st(p, 'snowing', false);
      k = await sky(p);
      ok(await theme(p) === 'chalk' && !k.shown && k.flakes === 0 && k.running === 0, `[${width}] snow stopped: back to chalk, nothing moves`, JSON.stringify(k));
      ok(errs.length === 0, `[${width}] snow: no page errors`, JSON.stringify(errs));
      await p.close();
    }
    // 시기별 테마가 먼저다: 크리스마스 주간에 눈이 오면 크리스마스 테마 위에 눈송이만 내린다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2026, 11, 21, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await st(p, 'snowing');
      const k = await sky(p);
      ok(await theme(p) === 'xmas' && k.flakes === 26 && k.running === 26 && k.props === 'opacity,transform' && await p.evaluate(() => document.querySelectorAll('#deco svg g').length > 20),
        '12/21 while it snows: xmas theme, lights kept, flakes fall', JSON.stringify(k));
      await fits(p, '12/21 xmas with snow');
      await p.locator('.board').screenshot({ path: `${out}/w-xmas-snow.png` });
      await p.close();
    }
    // 움직임을 줄이라고 한 기기: 눈송이는 있되 멈춰 있다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, reducedMotion: 'reduce' });
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      await p.selectOption('#theme-pick', 'snow');
      const k = await sky(p);
      const spread = await p.evaluate(() => { const b = document.querySelector('.board').getBoundingClientRect(); const ys = [...document.querySelectorAll('#snowfall i')].map(f => (f.getBoundingClientRect().top - b.top) / b.height); return [Math.min(...ys), Math.max(...ys)]; });
      ok(k.flakes === 26 && k.running === 0 && spread[0] >= 0 && spread[1] <= 1 && spread[1] - spread[0] > .5, 'reduced motion: flakes stand still, spread over the board', JSON.stringify([k, spread]));
      await p.close();
    }
  }

  // 테마 속 살아 있는 장치: 바탕 테마마다 하나씩, 시간표나 날짜를 따라 스스로 바뀐다
  // 칠판(끝난 교시를 세는 正 자), 밤하늘(실제 달 모양), 조각보(이번 주 조각), 모눈종이(일과만큼 날아가는 종이비행기), 스티커(지금 과목), 크레파스(오늘 급식), 상자 고양이(시간대마다 다른 자세)
  // 예시 화면의 시간표: 08:40부터 50분씩 일곱 교시(국어 수학 영어 한국사 음악 통합과학 창체), 점심시간 12:30~13:20. 2026-12-10은 목요일이다
  console.log('[living devices]');
  {
    const T = (hm, day = 10, month = 11, year = 2026) => new Date(year, month, day, +hm.slice(0, 2), +hm.slice(3), 20);
    const open = async (when, name, width = 1400) => {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); p.on('console', m => m.type() === 'error' && p.errs.push(m.text()));
      await p.clock.install({ time: when });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', name);
      if (await vis(p, '#btn-show')) await p.click('#btn-show'); // 수업 중이면 알림판을 열어 놓고 본다
      return p;
    };
    // 같은 화면에서 시계만 옮기고 다시 그린다
    const move = async (p, when) => {
      await p.clock.setFixedTime(when);
      await p.evaluate(() => render());
      if (await vis(p, '#btn-show')) await p.click('#btn-show');
    };
    // 머리줄 그림이 글자(시각·날짜, D-day·반 이름)와 겹치지 않고 머리줄 안에 있는지, 움직이는 것은 몇인지
    const gap = p => p.evaluate(() => {
      const head = document.querySelector('#head'), end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right));
      const right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const boxes = [...document.querySelectorAll('#deco svg > *')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0);
      const widget = document.querySelector('#widget').getBoundingClientRect(), body = document.querySelector('.body').getBoundingClientRect();
      return { svgs: document.querySelectorAll('#deco svg').length, inside: boxes.every(r => r.left >= left - 1 && r.right <= right + 1 && r.bottom <= body.top + 1 && r.top >= widget.top - widget.height * .03),
        room: +((right - left) / document.querySelector('.board').clientWidth * 100).toFixed(1), moves: document.getAnimations().length };
    });

    // 1) 셈: 한 화면에서 시계만 옮겨 가며 장치마다 무엇을 그릴지 물어본다
    {
      const p = await open(T('10:35'), 'chalk');
      const at = async hm => { await p.clock.setFixedTime(T(hm)); return p.evaluate(() => {
        const attr = (s, k) => (String(s).match(new RegExp(k + '="([^"]*)"')) || [])[1], t = jeongTally(0, 40);
        return [t ? +attr(t, 'data-tally') : 0, (t.match(/<path /g) || []).length, stickerNow(), catPose(), mealKind(), +attr(plane(0, 40), 'data-flight')];
      }); };
      const DAY = [ // 시각, 끝난 교시(= 正 자의 획), 스티커, 고양이, 급식 그림
        ['03:00', 0, 'sun', 'sleep', 'chicken'], ['07:05', 0, 'sun', 'sleep', 'chicken'], ['07:10', 0, 'sun', 'awake', 'chicken'], ['08:29', 0, 'sun', 'awake', 'chicken'], ['08:30', 0, 'book', 'awake', 'chicken'],
        ['08:40', 0, 'book', 'loaf', 'chicken'], ['09:30', 1, 'math', 'loaf', 'chicken'], ['10:35', 2, 'abc', 'loaf', 'chicken'], ['11:45', 3, 'tower', 'loaf', 'chicken'],
        ['12:30', 4, 'bowl', 'eat', 'chicken'], ['13:09', 4, 'bowl', 'eat', 'chicken'], ['13:10', 4, 'note', 'eat', 'chicken'], ['13:20', 4, 'note', 'sleep', 'meat'],
        ['14:15', 5, 'flask', 'sleep', 'meat'], ['15:25', 6, 'compass', 'sleep', 'meat'], ['16:10', 7, 'house', 'wave', 'meat'], ['18:59', 7, 'house', 'wave', 'meat'], ['19:00', 7, 'house', 'sleep', 'meat'], ['23:30', 7, 'house', 'sleep', 'meat'],
      ];
      const got = [];
      for (const [hm] of DAY) got.push(await at(hm));
      const bad = DAY.map(([hm, done, sticker, cat, meal], i) => got[i][0] === done && got[i][1] === done && got[i][2] === sticker && got[i][3] === cat && got[i][4] === meal ? null : [hm, ...got[i]]).filter(Boolean);
      ok(bad.length === 0, `through the day: the chalk tally counts the periods done, the sticker follows the subject (sun before school, a rice bowl at lunch, a house after), the cat changes pose, the meal drawing turns from lunch to dinner at 13:20`, JSON.stringify(bad));
      const fly = got.map(g => g[5]);
      ok(fly.every((v, i) => i === 0 || v >= fly[i - 1]) && fly[0] === 0 && fly[5] === 0 && fly[7] === 26 && fly[15] === 100 && fly[18] === 100 && fly[9] > 45 && fly[12] < 70,
        'the paper plane: on the ground before the first period, 26% of the way at 10:35, never backwards, landed after the last period', JSON.stringify(fly));
      // 과목 이름 → 스티커
      const SUBS = ['국어', '문학', '화법과 작문', '언어와 매체', '수학', '미적분', '확률과 통계', '영어', '영어 독해와 작문', '통합과학', '생명과학Ⅰ', '지구과학', '한국사', '세계사', '통합사회', '한국지리', '정치와 법', '생활과 윤리',
        '체육', '음악', '미술', '정보', '기술·가정', '중국어Ⅰ', '일본어', '한문', '진로와 직업', '창체', '자율', '동아리', '보건', ''];
      const kinds = await p.evaluate(list => list.map(stickerOf).join(' '), SUBS);
      ok(kinds === 'book book book book math math math abc abc flask flask flask tower tower globe globe globe globe ball note palette screen screen talk talk talk compass compass compass compass pencil pencil',
        'subject names → stickers (영어 작문 is English, 중국어 is not 국어, an unknown subject gets the pencil)', kinds);
      // 급식 차림 → 그림 (먼저 눈에 띄는 음식, 없으면 밥그릇, 급식이 없으면 그리지 않는다)
      const MENUS = [[['현미밥', '쇠고기미역국', '닭갈비'], 'chicken'], [['흰쌀밥', '김치찌개', '돈가스'], 'meat'], [['치즈피자', '스프'], 'pizza'], [['불고기버거', '감자튀김'], 'burger'], [['잔치국수', '김치'], 'noodle'], [['떡볶이', '순대'], 'tteok'],
        [['카레라이스', '단무지'], 'curry'], [['물만두', '쌀밥'], 'dumpling'], [['고등어구이', '된장국'], 'fish'], [['계란말이', '시금치나물'], 'egg'], [['프렌치토스트', '우유'], 'bread'], [['보리밥', '된장국', '시금치나물'], 'rice'], [[], '']];
      const dishes = await p.evaluate(menus => menus.map(mealOf), MENUS.map(m => m[0]));
      ok(JSON.stringify(dishes) === JSON.stringify(MENUS.map(m => m[1])), 'menus → the dish that is drawn', JSON.stringify(dishes));
      // 달: 삭망월로 세는 달의 나이. 일식이 있던 날은 삭, 월식이 있던 날은 보름이다
      const moon = async (y, m, d) => { await p.clock.setFixedTime(new Date(y, m, d, 20, 0, 0)); return p.evaluate(() => { const s = moonShape(12, new Date()); return [Math.round(s.lit * 100), s.wax, s.step, s.tilt, /^M0 -12A12 12 0 0 [01] 0 12A[\d.]+ 12 0 0 [01] 0 -12Z$/.test(s.d)]; }); };
      const MOONS = [[2024, 3, 8, 'new'], [2026, 7, 12, 'new'], [2025, 2, 14, 'full'], [2026, 2, 3, 'full'], [2026, 11, 13, 'waxing'], [2026, 11, 17, 'first'], [2026, 11, 24, 'full'], [2026, 11, 31, 'last'], [2027, 0, 4, 'waning']];
      const phases = [];
      for (const [y, m, d, want] of MOONS) {
        const [lit, wax, step, tilt, shape] = await moon(y, m, d);
        const fine = shape && step >= 0 && step < 30 && tilt === (wax ? 20 : -20) && (want === 'new' ? lit <= 3 : want === 'full' ? lit >= 97 : want === 'waxing' ? wax && lit > 8 && lit < 35 : want === 'waning' ? !wax && lit > 3 && lit < 35 : want === 'first' ? wax && lit > 35 && lit < 70 : !wax && lit > 35 && lit < 70);
        if (!fine) phases.push([y, m + 1, d, want, lit, wax, step]);
      }
      ok(phases.length === 0, 'the moon: new on the days of solar eclipses (2024-04-08, 2026-08-12), full on the days of lunar eclipses (2025-03-14, 2026-03-03), and through December 2026 it waxes, is full on the 24th and wanes', JSON.stringify(phases));
      ok(p.errs.length === 0, 'devices, asked directly: no page errors', JSON.stringify(p.errs));
      await p.close();
    }

    // 2) 칠판: 正 자가 머리줄의 빈 곳에 그려진다. 다섯 획이면 한 글자, 여섯째 획부터는 다음 글자
    {
      const p = await open(T('08:20'), 'chalk');
      const tally = () => p.evaluate(() => { const g = document.querySelector('#deco [data-tally]'); return g ? [+g.dataset.tally, g.querySelectorAll('path').length, new Set([...g.querySelectorAll('path')].map(e => e.getAttribute('transform').split(' ')[0])).size, getComputedStyle(g).filter !== 'none'] : null; });
      let g = await gap(p);
      ok(await tally() === null && g.svgs === 0 && g.moves === 0, 'chalk at 08:20: nothing drawn before a period has ended', JSON.stringify(g));
      const seen = [];
      for (const [hm, n, glyphs] of [['09:35', 1, 1], ['12:40', 4, 1], ['14:40', 5, 1], ['15:15', 6, 2], ['16:45', 7, 2]]) {
        await move(p, T(hm));
        const t = await tally(); g = await gap(p);
        if (!(t && t[0] === n && t[1] === n && t[2] === glyphs && t[3] && g.svgs === 1 && g.inside && g.moves === 0)) seen.push([hm, t, g]);
      }
      ok(seen.length === 0, 'chalk: one more stroke when a period ends without reloading (1 → 4 → 5 strokes = one 正 → a second 正 begun), drawn with a chalk texture, clear of the header text, nothing moves', JSON.stringify(seen));
      await p.locator('.board').screenshot({ path: `${out}/w-device-chalk.png` });
      // 모의고사 날에는 모의고사 시간표의 교시를 센다
      await st(p, 'mock');
      const m = await p.evaluate(() => { render(); const g = document.querySelector('#deco [data-tally]'); return [g ? +g.dataset.tally : 0, document.querySelectorAll('#mock-list li.past:not(.rest)').length, document.querySelectorAll('#mock-list li:not(.rest)').length]; });
      ok(m[0] === m[1] && m[1] >= 1 && m[2] >= 4 && (await gap(p)).inside, 'chalk on a mock exam day: counts the exam periods that are over', JSON.stringify(m));
      await st(p, 'mock', false);
      ok(p.errs.length === 0, 'chalk tally: no page errors', JSON.stringify(p.errs));
      await p.close();
      // 좁은 화면: 빈 곳이 모자라면 그리지 않는다(글자를 가리지 않는다)
      const q = await open(T('16:45'), 'chalk', 390);
      const n = await gap(q);
      ok(n.inside && n.svgs <= 1, '[390] chalk: the tally never covers the header text', JSON.stringify(n));
      await q.close();
    }

    // 3) 밤하늘: 아래 구석의 달이 그 날의 달 모양이다. 날이 바뀌면 다시 그린다
    {
      const p = await open(T('20:30', 24), 'night');
      const moon = () => p.evaluate(() => {
        const f = document.querySelector('#deco-foot'), s = f.querySelector('svg'), lit = s && s.querySelector('g > path[fill="var(--butter)"]'), g = s && s.querySelector('g[transform]');
        return s ? { shown: !f.hidden, step: +s.dataset.moon, lit: +s.dataset.lit, bright: !!lit, rim: !!s.querySelector('circle[fill="none"]'), tilt: +(g.getAttribute('transform').match(/rotate\((-?\d+)\)/) || [])[1], seas: s.querySelectorAll('[clip-path] circle').length, key: f.dataset.art } : null;
      });
      let m = await moon();
      ok(m && m.shown && m.lit >= 97 && m.bright && !m.rim && m.seas === 3 && m.key === 'night|' + m.step, 'night on 12/24/2026: a full moon in the corner, its seas showing faintly', JSON.stringify(m));
      await p.locator('.board').screenshot({ path: `${out}/w-device-night-full.png` });
      const seenMoons = [];
      for (const [day, month, year, want] of [[17, 11, 2026, 'first'], [31, 11, 2026, 'last'], [4, 0, 2027, 'waning'], [8, 0, 2027, 'new']]) {
        await move(p, T('20:30', day, month, year));
        m = await moon();
        const fine = m && m.shown && m.key === 'night|' + m.step && (want === 'new' ? m.lit <= 3 && m.rim && !m.bright : m.bright && !m.rim && (want === 'first' ? m.tilt === 20 && m.lit > 35 && m.lit < 70 : want === 'last' ? m.tilt === -20 && m.lit > 35 && m.lit < 70 : m.tilt === -20 && m.lit < 35));
        if (!fine) seenMoons.push([year, month + 1, day, want, m]);
      }
      ok(seenMoons.length === 0, 'night: the moon is redrawn as the days pass without reloading: first quarter lit on the right, last quarter lit on the left, a thin waning moon, then only a rim at new moon', JSON.stringify(seenMoons));
      const still = await gap(p);
      ok(still.moves === 0 && p.errs.length === 0, 'night moon: nothing moves, no page errors', JSON.stringify([still, p.errs]));
      await p.close();
      // 하늘 테마의 밤 달도 같은 모양을 쓴다
      const h = await open(T('20:30', 17), 'haneul');
      const hm = await h.evaluate(() => { const g = document.querySelector('#deco [data-moon]'); return g ? [!!g.querySelector('path'), g.querySelectorAll('ellipse').length] : null; });
      ok(hm && hm[0] && hm[1] >= 1 && h.errs.length === 0, 'haneul at night on 12/17: the moon on the path is the half moon of that night, over its dark disc', JSON.stringify([hm, h.errs]));
      await h.close();
    }

    // 4) 조각보: 이번 주 조각 다섯. 지난 요일은 꿰맨 조각, 오늘은 바늘이 꽂힌 조각, 남은 요일은 본만 뜬 자리
    {
      const p = await open(T('10:35', 7), 'jogakbo'); // 월요일
      const week = () => p.evaluate(() => {
        const s = document.querySelector('#deco svg[data-week]');
        return s ? { done: +s.dataset.week, today: +s.dataset.today, cloth: s.querySelectorAll(':scope > path[fill-opacity]').length, stitched: s.querySelectorAll(':scope > g:nth-of-type(1) > path').length, drawn: s.querySelectorAll(':scope > g:nth-of-type(2) > path').length,
          needle: s.querySelectorAll(':scope > path[stroke="#e9e4da"]').length, thread: s.querySelectorAll(':scope > path[stroke="var(--pink)"]').length, tones: new Set([...s.querySelectorAll(':scope > path[fill-opacity]')].map(e => e.getAttribute('fill'))).size } : null;
      });
      const seen = [];
      for (const [day, name, done, today] of [[7, 'Mon', 0, 0], [9, 'Wed', 2, 2], [11, 'Fri', 4, 4], [12, 'Sat', 5, -1], [13, 'Sun', 5, -1]]) {
        await move(p, T('10:35', day));
        const w = await week(), g = await gap(p), cloth = today < 0 ? 5 : today + 1;
        if (!(w && w.done === done && w.today === today && w.cloth === cloth && w.stitched === cloth && w.drawn === 5 - cloth && w.tones === cloth && w.needle === (today < 0 ? 0 : 1) && w.thread === w.needle && g.svgs === 1 && g.inside && g.moves === 0)) seen.push([name, w, g]);
        if (name === 'Wed') await p.locator('.board').screenshot({ path: `${out}/w-device-jogakbo.png` });
      }
      ok(seen.length === 0, 'jogakbo: Monday one patch with the needle in it and four chalk outlines, Wednesday three, Friday all five, at the weekend five sewn patches and no needle; redrawn as the days pass, clear of the header text', JSON.stringify(seen));
      ok(p.errs.length === 0, 'jogakbo week: no page errors', JSON.stringify(p.errs));
      await p.close();
    }

    // 5) 모눈종이: 종이비행기가 하루 일과만큼 날아간다. 지나온 길은 점선, 점심시간에는 한 바퀴 돈다
    {
      const p = await open(T('08:20'), 'grid');
      const flight = () => p.evaluate(() => {
        const s = document.querySelector('#deco svg[data-flight]'), u = document.querySelector('.board').clientWidth / 100;
        if (!s) return null;
        const pl = s.querySelector('[data-plane]').getBoundingClientRect(), ax = s.querySelector('[data-axis] path').getBoundingClientRect(), tr = s.querySelector('[data-trail]'), tb = tr && tr.getBoundingClientRect();
        const ticks = [...s.querySelectorAll('[data-axis] path')].slice(1);
        return { pct: +s.dataset.flight, x: +((pl.left + pl.right) / 2 / u).toFixed(2), rel: +(((pl.left + pl.right) / 2 - ax.left) / ax.width).toFixed(3), up: +((ax.bottom - (pl.top + pl.bottom) / 2) / u).toFixed(2), from: +(ax.left / u).toFixed(2), to: +(ax.right / u).toFixed(2), trail: tb ? +(tb.width / u).toFixed(2) : 0, tall: tb ? +(tb.height / u).toFixed(2) : 0,
          ticks: ticks.length, passed: ticks.filter(e => +e.getAttribute('stroke-opacity') > .5).length, turn: (s.querySelector('[data-plane]').getAttribute('transform').match(/rotate\((-?[\d.]+)\)/) || [])[1] };
      });
      let f = await flight(), g = await gap(p);
      ok(f && f.pct === 0 && f.trail === 0 && f.ticks === 7 && f.passed === 0 && f.turn === '0' && f.up < 1 && f.rel < .06 && g.inside && g.moves === 0, 'grid at 08:20: the plane waits on the line at the left, no trail, seven ticks for the periods', JSON.stringify([f, g]));
      const xs = [f.rel], seen = []; // 가로줄에서의 자리(0 왼쪽 끝 ~ 1 오른쪽 끝): 머리줄의 빈 곳은 화면에 따라 넓이가 달라진다
      for (const [hm, passed] of [['09:10', 1], ['10:35', 2], ['12:28', 4], ['12:55', 4], ['13:22', 5], ['15:00', 6]]) {
        await move(p, T(hm));
        f = await flight(); g = await gap(p);
        if (!(f && f.pct > 0 && f.pct < 100 && f.trail > 0 && f.passed === passed && f.up > .2 && f.rel > xs[xs.length - 1] - (hm === '12:55' ? .05 : 0) && g.inside && g.moves === 0)) seen.push([hm, f, g]);
        xs.push(f.rel);
        if (hm === '12:55') await p.locator('.board').screenshot({ path: `${out}/w-device-grid.png` });
      }
      ok(seen.length === 0, 'grid: the plane moves to the right as the day goes on (redrawn without reloading), in the air with its dashed trail behind, the ticks it has passed drawn darker; at lunch it loops on the spot', JSON.stringify([seen, xs]));
      await move(p, T('16:45'));
      f = await flight(); g = await gap(p);
      ok(f.pct === 100 && f.passed === 7 && f.turn === '0' && f.up < 1 && f.rel > .94 && f.trail > 5 && g.inside, 'grid at 16:45: landed on the line at the right, the whole trail behind it', JSON.stringify([f, g]));
      ok(p.errs.length === 0, 'grid flight: no page errors', JSON.stringify(p.errs));
      await p.close();
    }

    // 6) 스티커: 맨 오른쪽 큰 스티커가 지금 과목. 왼쪽의 하트와 별은 그대로다
    {
      const p = await open(T('08:20'), 'sticker');
      const stuck = () => p.evaluate(() => {
        const s = document.querySelector('#deco svg'), g = s && s.querySelector('[data-subject]'), all = s ? [...s.children] : [], u = document.querySelector('.board').clientWidth / 100;
        return g ? { kind: g.dataset.subject, last: all[all.length - 1] === g, marks: all.length, rim: g.querySelectorAll('path[stroke="#f7f3f1"]').length, w: +(g.getBoundingClientRect().width / u).toFixed(2), right: +(Math.max(...all.map(e => e.getBoundingClientRect().right)) / u).toFixed(2), mine: +(g.getBoundingClientRect().right / u).toFixed(2) } : null;
      });
      const seen = [], kinds = [];
      for (const [hm, kind] of [['08:20', 'sun'], ['08:45', 'book'], ['09:50', 'math'], ['11:50', 'tower'], ['12:40', 'bowl'], ['13:30', 'note'], ['14:30', 'flask'], ['15:30', 'compass'], ['16:45', 'house']]) {
        await move(p, T(hm));
        const k = await stuck(), g = await gap(p);
        kinds.push(k && k.kind);
        if (!(k && k.kind === kind && k.last && k.marks === 3 && k.rim === 1 && k.w > 2.2 && k.w < 4.2 && k.mine === k.right && g.svgs === 1 && g.inside && g.moves === 0)) seen.push([hm, k, g]);
        if (hm === '14:30') await p.locator('.board').screenshot({ path: `${out}/w-device-sticker.png` });
      }
      ok(seen.length === 0, 'sticker: the big sticker at the right end is the subject of the period (sun before school, rice bowl at lunch, house after), with a die-cut white rim like the others; redrawn as the periods change', JSON.stringify([seen, kinds]));
      ok(p.errs.length === 0, 'sticker of the subject: no page errors', JSON.stringify(p.errs));
      await p.close();
    }

    // 7) 크레파스: 해 왼쪽에 오늘 급식의 대표 음식. 점심시간이 지나면 저녁 급식의 것
    {
      const p = await open(T('10:35'), 'crayon');
      const dish = () => p.evaluate(() => {
        const s = document.querySelector('#deco svg'), g = s && s.querySelector('[data-meal]'), sun = s && s.querySelector('circle[stroke="#e0963a"]'), u = document.querySelector('.board').clientWidth / 100;
        const a = g && g.getBoundingClientRect(), c = sun && sun.getBoundingClientRect();
        return g ? { kind: g.dataset.meal, w: +(a.width / u).toFixed(2), h: +(a.height / u).toFixed(2), leftOfSun: a.right <= c.left + u * .2, crayon: !!g.closest('g[filter]'), parts: g.children.length } : null;
      });
      let d = await dish(), g = await gap(p);
      ok(d && d.kind === 'chicken' && d.leftOfSun && d.crayon && d.parts >= 2 && d.w > 2 && d.w < 5 && d.h > 1.6 && d.h < 4 && g.svgs === 1 && g.inside && g.moves === 0, 'crayon at 10:35: a crayon drawing of today\'s lunch (닭갈비 → a drumstick) left of the sun, clear of the header text', JSON.stringify([d, g]));
      await move(p, T('14:40'));
      d = await dish(); g = await gap(p);
      ok(d && d.kind === 'meat' && d.leftOfSun && g.inside, 'crayon at 14:40: now the dinner (돈가스 → a cutlet), redrawn without reloading', JSON.stringify([d, g]));
      await p.locator('.board').screenshot({ path: `${out}/w-device-crayon.png` });
      ok(p.errs.length === 0, 'crayon meal: no page errors', JSON.stringify(p.errs));
      await p.close();
    }

    // 8) 상자 고양이: 시간대마다 자세가 바뀐다. 어느 자세든 판의 윗선에 앉아 있고, 움직임은 아주 작다
    {
      const p = await open(T('08:20'), 'catbox');
      const cat = () => p.evaluate(() => {
        const c = document.querySelector('#deco [data-cat]'), r = c && c.getBoundingClientRect(), board = document.querySelector('.board').clientWidth;
        const zone = [...document.querySelectorAll('#widget .zone')].filter(e => !e.closest('[hidden]')).map(e => e.getBoundingClientRect());
        const own = k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k);
        const anims = document.getAnimations().filter(a => a.effect.target.closest('#deco')).map(a => ({ name: a.animationName, props: [...new Set(a.effect.getKeyframes().flatMap(f => Object.keys(f).filter(own)))].join(), secs: a.effect.getComputedTiming().duration / 1000,
          size: (q => Math.round(q.width * q.height / (board ** 2 * 9 / 16) * 10000) / 100)(a.effect.target.getBoundingClientRect()) }));
        return c ? { pose: c.dataset.cat, sits: zone.some(z => r.left >= z.left - 1 && r.right <= z.right + 1 && Math.abs(r.bottom - z.top) <= board * .006), w: +(r.width / board * 100).toFixed(2),
          bowl: c.querySelectorAll('path[fill="#a5503f"]').length, paw: c.querySelectorAll('.cat-paw').length, nod: c.querySelectorAll('.cat-nod').length, breathe: c.querySelectorAll('.cat-breathe').length, anims } : null;
      });
      const seen = [], poses = [];
      for (const [hm, pose] of [['08:20', 'awake'], ['10:35', 'loaf'], ['12:40', 'eat'], ['14:40', 'sleep'], ['16:45', 'wave'], ['21:30', 'sleep']]) {
        await move(p, T(hm));
        const c = await cat(), g = await gap(p);
        poses.push(c && c.pose);
        const calm = c && c.anims.length >= 1 && c.anims.length <= 3 && c.anims.every(a => a.props === 'transform' && a.secs >= 4 && a.size < 1);
        if (!(c && c.pose === pose && c.sits && calm && c.bowl === (pose === 'eat' ? 1 : 0) && c.paw === (pose === 'wave' ? 1 : 0) && c.nod === (pose === 'eat' ? 1 : 0) && c.breathe === (pose === 'sleep' ? 1 : 0) && g.svgs === 1 && g.inside)) seen.push([hm, c, g]);
        if (hm === '12:40') await p.locator('.board').screenshot({ path: `${out}/w-device-catbox.png` });
      }
      ok(seen.length === 0, 'catbox: wide awake before school, a loaf in the morning, eating from a bowl at lunch, asleep in the afternoon, a raised paw after the last period, asleep at night; always right on the top edge of a panel, one to three small slow movements (transform only, 4 s or longer)', JSON.stringify([seen, poses]));
      ok(p.errs.length === 0, 'cat poses: no page errors', JSON.stringify(p.errs));
      await p.close();
      for (const width of [760, 390]) {
        const q = await open(T('12:40'), 'catbox', width);
        const c = await q.evaluate(() => { const e = document.querySelector('#deco [data-cat]'); return e ? e.dataset.cat : null; }), g = await gap(q);
        ok(g.inside && (c === null || c === 'eat') && q.errs.length === 0, `[${width}] catbox at lunch: the cat and its bowl fit on a panel or are left out`, JSON.stringify([c, g, q.errs]));
        await q.close();
      }
    }
  }

  // 미니 게임: 켠 반에만 맨 아래 줄에 단추가 생기고, 누르면 창으로 뜬다. 넘기기, 닫기, 놀이들
  console.log('[play panel]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await st(p, 'notmr'); // 앨범 칸이 서 있는 날 (내일 공지 칸이 없다)
    const title = () => txt(p, '#play-title');
    const dots = () => p.evaluate(() => [...document.querySelectorAll('#play-dots i')].map(i => i.classList.contains('on') ? 'o' : '.').join(''));
    const box = s => p.locator(s).boundingBox();
    const swipe = async (s, dx, dy = 0) => { const r = await box(s); const x = r.x + r.width / 2, y = r.y + r.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 }); await p.mouse.move(x + dx, y + dy, { steps: 3 }); await p.mouse.up(); };
    const inkCount = () => p.evaluate(() => { const c = document.querySelector('#draw'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
    const far = (await box('.board')).width * .1;
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')) && await vis(p, '#frames'), `[${width}] off by default: no button, no window`);
    await sec(p, 'play', true);
    ok(await vis(p, '#btn-play') && !(await vis(p, '#play')) && await vis(p, '#frames') && await p.getAttribute('#btn-play', 'aria-pressed') === 'false' && await p.getAttribute('#btn-play', 'aria-label') === '미니 게임',
      `[${width}] on: a button in the bottom row, the window stays closed`);
    // 손이 닿는 아래쪽: 단추는 맨 아래 줄에, 달력 단추 앞에
    const bd = await box('.board'), bp = await box('#btn-play'), bc0 = await box('#btn-cal');
    ok(bp.y > bd.y + bd.height * .85 && bp.x + bp.width <= bc0.x + 1 && Math.abs((bp.y + bp.height / 2) - (bc0.y + bc0.height / 2)) < bp.height / 2, `[${width}] the button sits in the bottom row, just before the calendar button`, JSON.stringify([bp, bc0, bd]));
    await fits(p, 'play button shown');
    await p.click('#btn-play');
    ok(await vis(p, '#play') && await title() === '낙서장' && await dots() === 'o............' && await vis(p, '#play-close') && await p.getAttribute('#btn-play', 'aria-pressed') === 'true' && await p.getAttribute('#play', 'role') === 'dialog',
      `[${width}] the button opens the window on the first page`, await title() + ' ' + await dots());
    // 창은 판들을 덮고 맨 아래 줄(앱·단추)은 그대로 둔다. 넘기기 단추는 창의 아래쪽에
    const cols = await box('#view-normal .cols'), win = await box('#play'), hd = await box('#play-head');
    ok(Math.abs(win.width - cols.width) < 2 && Math.abs(win.height - cols.height) < 2 && win.y + win.height <= bp.y + 1, `[${width}] the window covers the panels and leaves the bottom row`, JSON.stringify([win, cols, bp]));
    ok(hd.y + hd.height >= win.y + win.height * .8, `[${width}] the page buttons sit at the bottom of the window`, JSON.stringify([hd, win]));
    ok(await p.evaluate(() => { const r = document.querySelector('#btn-play').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!(e && e.closest('#btn-play')); }), `[${width}] the button can still be pressed while the window is open`);
    await fits(p, 'play window open');

    // 낙서장이 첫 장이다. 넘겨도 ‹ › 와 닫기는 제자리다
    const nav0 = [await box('#play-prev'), await box('#play-next'), await box('#play-close')];
    await p.click('#play-next');
    const nav1 = [await box('#play-prev'), await box('#play-next'), await box('#play-close')];
    await p.click('#play-prev');
    ok(nav0.every((b, i) => Math.abs(b.x - nav1[i].x) < 1 && Math.abs(b.y - nav1[i].y) < 1), `[${width}] ‹ › and 닫기 stay put when the page turns`, JSON.stringify([nav0, nav1]));
    const cv = await box('#draw');
    ok(await title() === '낙서장' && await dots() === 'o............' && Math.abs(cv.width / cv.height - 3) < .05, `[${width}] 낙서장: a 3:1 canvas`, JSON.stringify(cv));
    ok(await inkCount() === 0 && await p.isDisabled('#draw-clear'), `[${width}] 낙서장 starts empty`);
    { const tl = await box('#play-title'); ok(tl.y + tl.height <= cv.y + 1 && tl.x < win.x + win.width * .25, `[${width}] 낙서장: the name sits above the canvas, top left`, JSON.stringify([tl, cv])); }
    await swipe('#draw', cv.width * .5, cv.height * .3);
    const one = await inkCount();
    ok(one > 20 && await title() === '낙서장' && !(await p.isDisabled('#draw-clear')), `[${width}] dragging on the canvas draws (and does not turn the page)`, String(one));
    await p.click('#draw-colors button:nth-child(3)');
    ok(await p.getAttribute('#draw-colors button:nth-child(3)', 'aria-pressed') === 'true' && await p.getAttribute('#draw-colors button:nth-child(1)', 'aria-pressed') === 'false', `[${width}] chalk colour picked`);
    await swipe('#draw', -cv.width * .3, -cv.height * .3);
    const hues = await p.evaluate(() => { const c = document.querySelector('#draw'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set(); for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255) s.add(`${d[i]},${d[i + 1]},${d[i + 2]}`); return s.size; });
    ok(await inkCount() > one && hues >= 2, `[${width}] second stroke in another colour`, String(hues));
    await fits(p, 'play draw');

    // 뽑기
    await swipe('#play-head', -far);
    ok(await title() === '뽑기' && await txt(p, '#pick-num') === '?' && await txt(p, '#pick-n') === '30' && await p.isDisabled('#pick-reset'), `[${width}] swipe left on the head → 뽑기`, await title());
    // 뽑기를 누르면 돌고(멈추기), 멈추기를 누르면 느려지다 두근두근 떨린 뒤 뽑힌 번호가 나온다. 돌 때 보인 숫자를 모두 모아 둔다
    await p.evaluate(() => {
      window.__seen = [];
      new MutationObserver(() => window.__seen.push(document.querySelector('#pick-num').textContent)).observe(document.querySelector('#pick-num'), { childList: true, characterData: true, subtree: true });
    });
    const pickDone = () => p.waitForFunction(() => !document.querySelector('#pick-stage').classList.contains('rolling'), null, { timeout: 8000 });
    const t1 = Date.now();
    await p.click('#pick-go');
    await p.waitForTimeout(250);
    ok(await p.evaluate(() => document.querySelector('#pick-stage').classList.contains('rolling')) && await txt(p, '#pick-go') === '멈추기' && !(await p.isDisabled('#pick-go')) &&
      await p.isDisabled('#pick-reset') && await p.isDisabled('#pick-less') && await p.isDisabled('#pick-more'), `[${width}] 뽑기: spinning, the button turns into 멈추기 and the others wait`, await txt(p, '#pick-go'));
    await p.click('#pick-go');
    ok(await p.isDisabled('#pick-go') && await txt(p, '#pick-go') === '뽑기', `[${width}] 멈추기: slowing down, the button waits`);
    await p.waitForFunction(() => document.querySelector('#pick-stage').classList.contains('hold'), null, { timeout: 5000 });
    const tease = +(await txt(p, '#pick-num'));
    await pickDone();
    const took1 = Date.now() - t1;
    const n1 = +(await txt(p, '#pick-num'));
    ok(n1 >= 1 && n1 <= 30 && await txt(p, '#pick-list') === `뽑은 번호 ${n1}` && await txt(p, '#pick-list b') === String(n1) && await txt(p, '#pick-go') === '뽑기',
      `[${width}] a number is drawn and shown in yellow in the list`, await txt(p, '#pick-list'));
    ok(tease !== n1 && tease >= 1 && tease <= 30, `[${width}] it trembles on another number before landing`, `${tease} → ${n1}`);
    ok(took1 > 1800 && took1 < 3800, `[${width}] stopped early: about two and a half seconds`, String(took1));
    ok(await p.evaluate(() => document.querySelector('#pick-num').classList.contains('hit')), `[${width}] the drawn number pops`);
    await p.evaluate(() => { window.__seen = []; });
    const t2 = Date.now();
    await p.click('#pick-go');
    await pickDone();
    const took2 = Date.now() - t2;
    const n2 = +(await txt(p, '#pick-num'));
    const seen = await p.evaluate(() => window.__seen.map(Number));
    ok(n2 >= 1 && n2 <= 30 && n2 !== n1 && await txt(p, '#pick-list') === `뽑은 번호 ${n1}, ${n2}` && await txt(p, '#pick-list b') === String(n2), `[${width}] the next one is different`, await txt(p, '#pick-list'));
    ok(took2 > 3200 && took2 < 5000, `[${width}] left alone it stops by itself in under four seconds`, String(took2));
    ok(seen.length > 25 && !seen.includes(n1) && seen.every(v => v >= 1 && v <= 30) && seen.every((v, i) => !i || v !== seen[i - 1]),
      `[${width}] while it spins it only shows numbers not drawn yet, never the same twice in a row`, JSON.stringify(seen.slice(0, 40)));
    await fits(p, 'play pick');
    await p.click('#pick-reset');
    ok(await txt(p, '#pick-num') === '?' && await txt(p, '#pick-list') === '', `[${width}] 처음부터`);
    await p.evaluate(() => { for (let i = 0; i < 40; i++) document.querySelector('#pick-less').click(); });
    ok(await txt(p, '#pick-n') === '2' && await p.isDisabled('#pick-less'), `[${width}] class size goes down to 2`);
    await p.click('#pick-go'); await pickDone();
    ok(await p.isDisabled('#pick-go') === false && await txt(p, '#pick-list b') !== '', `[${width}] two left: one is drawn`);
    await p.click('#pick-go');
    ok(!(await p.evaluate(() => document.querySelector('#pick-stage').classList.contains('rolling'))), `[${width}] the last one comes out at once`);
    ok(await txt(p, '#pick-list') === '모두 뽑았습니다' && await p.isDisabled('#pick-go'), `[${width}] all drawn`, await txt(p, '#pick-list'));
    await p.evaluate(() => { for (let i = 0; i < 28; i++) document.querySelector('#pick-more').click(); });
    ok(await txt(p, '#pick-n') === '30' && !(await p.isDisabled('#pick-go')), `[${width}] class size back to 30`);

    // 오늘의 질문
    await p.click('#play-next');
    ok(await title() === '오늘의 질문' && (await txt(p, '#ask-q')).length > 5 && await txt(p, '#ask-a b') === '0' && await txt(p, '#ask-b b') === '0', `[${width}] 오늘의 질문`, await txt(p, '#ask-q'));
    const [qt, qq] = [await box('#play-title'), await box('#ask-q')];
    ok(qq.y >= qt.y + qt.height - 1, `[${width}] 오늘의 질문: the question starts below the name`, JSON.stringify([qt, qq]));
    await p.click('#ask-a'); await p.click('#ask-a'); await p.click('#ask-b');
    const bar = await p.evaluate(() => [...document.querySelectorAll('#ask-bar i')].map(i => i.getBoundingClientRect().width));
    ok(await txt(p, '#ask-a b') === '2' && await txt(p, '#ask-b b') === '1' && Math.abs(bar[0] / bar[1] - 2) < .1, `[${width}] taps are counted, the bar follows`, JSON.stringify(bar));
    await fits(p, 'play ask');

    // 버튼 위에서 밀면 넘어가기만 하고 그 버튼은 눌리지 않는다
    await swipe('#ask-a', far);
    ok(await title() === '뽑기', `[${width}] swipe starting on a button turns the page`, await title());
    await p.click('#play-next');
    ok(await title() === '오늘의 질문' && await txt(p, '#ask-a b') === '2', `[${width}] …and does not press that button`, await txt(p, '#ask-a b'));
    // 오목
    await swipe('.ask-q', -far);
    ok(await title() === '오목' && await dots() === '...o.........' && await txt(p, '#omok-turn') === '흑 차례' && await p.evaluate(() => document.querySelectorAll('#omok circle[r=".43"]').length) === 0, `[${width}] swipe on the page → 오목`, await title() + ' ' + await dots());
    await fits(p, 'play omok');
    const place = async (x, y) => { const r = await box('#omok'), c = r.width / 14; await p.mouse.click(r.x + x * c, r.y + y * c); };
    const stones = () => p.evaluate(() => document.querySelectorAll('#omok circle[r=".43"]').length);
    await place(7, 7);
    ok(await stones() === 1 && await txt(p, '#omok-turn') === '백 차례', `[${width}] 흑 first, then 백`);
    await place(7, 7);
    ok(await stones() === 1, `[${width}] a taken point is refused`);
    for (const [x, y] of [[7, 8], [8, 7], [8, 8], [9, 7], [9, 8], [10, 7], [10, 8]]) await place(x, y);
    ok(await stones() === 8 && await txt(p, '#omok-turn') === '흑 차례', `[${width}] four each`);
    await place(11, 7);
    ok(await txt(p, '#omok-turn') === '흑 승' && await p.evaluate(() => document.querySelectorAll('#omok circle[stroke="var(--butter)"]').length) === 5, `[${width}] five in a row wins`, await txt(p, '#omok-turn'));
    await place(1, 1);
    ok(await stones() === 9, `[${width}] no more stones after a win`);
    await fits(p, 'play omok big');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-omok.png` });
    await p.click('#omok-undo');
    ok(await stones() === 8 && await txt(p, '#omok-turn') === '흑 차례', `[${width}] 무르기`);
    await p.click('#omok-reset');
    ok(await stones() === 0 && await p.isDisabled('#omok-undo'), `[${width}] 다시`);
    // 백이 대각선으로
    for (const [x, y] of [[1, 13], [3, 3], [2, 13], [4, 4], [3, 13], [5, 5], [5, 13], [6, 6], [6, 13], [7, 7]]) await place(x, y);
    ok(await txt(p, '#omok-turn') === '백 승', `[${width}] diagonal five for 백`, await txt(p, '#omok-turn'));

    // 체스: 오목 다음 장. 말을 누르면 갈 칸에 점, 그 칸을 누르면 옮긴다
    await p.click('#play-next');
    ok(await title() === '체스' && await dots() === '....o........' && await txt(p, '#chess-turn') === '백 차례' && await p.isDisabled('#chess-undo') && await p.isDisabled('#chess-reset'), `[${width}] 체스 comes after 오목`, await title() + ' ' + await dots());
    const cboard = () => p.evaluate(() => {
      const g = { '\u265a': 'k', '\u265b': 'q', '\u265c': 'r', '\u265d': 'b', '\u265e': 'n' }, out = Array(64).fill('.');
      for (const t of document.querySelectorAll('#chess text')) { const i = Math.floor(+t.getAttribute('y')) * 8 + Math.floor(+t.getAttribute('x')), l = g[t.textContent]; out[i] = t.getAttribute('fill') === '#f6f1e4' ? l.toUpperCase() : l; }
      for (const e of document.querySelectorAll('#chess path')) { const [c, r] = e.getAttribute('transform').match(/[\d.]+/g).map(Number); out[r * 8 + c] = e.getAttribute('fill') === '#f6f1e4' ? 'P' : 'p'; }
      return out.join('');
    });
    const START = 'rnbqkbnrpppppppp' + '.'.repeat(32) + 'PPPPPPPPRNBQKBNR';
    const at = async n => (await cboard())[(8 - +n[1]) * 8 + n.charCodeAt(0) - 97];
    const sq = async n => { const r = await box('#chess'); await p.mouse.click(r.x + (n.charCodeAt(0) - 96.5) * r.width / 8, r.y + (8.5 - +n[1]) * r.height / 8); };
    const moves = async list => { for (const m of list.split(' ')) { await sq(m.slice(0, 2)); await sq(m.slice(2)); } };
    const dotsOn = () => p.locator('#chess .chess-to').count();
    ok(await cboard() === START, `[${width}] 체스: the opening position, 백 at the bottom`, await cboard());
    const sb = await box('#chess'), sst = await box('#chess-stage');
    ok(Math.abs(sb.width - sb.height) < 1 && sb.width >= Math.min(sst.width, sst.height) - 2, `[${width}] 체스: a square board filling the stage`, JSON.stringify([sb, sst]));
    await fits(p, 'play chess big');
    await sq('e7');
    ok(await dotsOn() === 0, `[${width}] 체스: 흑 cannot move first`);
    await sq('e2');
    ok(await dotsOn() === 2, `[${width}] 체스: a pawn shows two squares`, String(await dotsOn()));
    await sq('e2');
    ok(await dotsOn() === 0, `[${width}] 체스: tapping it again lets go`);
    await sq('g1');
    ok(await dotsOn() === 2, `[${width}] 체스: a knight shows f3 and h3`);
    await sq('g4');
    ok(await dotsOn() === 0 && await at('g1') === 'N' && await txt(p, '#chess-turn') === '백 차례', `[${width}] 체스: a wrong square moves nothing`);
    // 바보의 메이트
    await moves('f2f3 e7e5 g2g4');
    ok(await txt(p, '#chess-turn') === '흑 차례' && !(await p.isDisabled('#chess-undo')), `[${width}] 체스: turns alternate`);
    await moves('d8h4');
    ok(await txt(p, '#chess-turn') === '체크메이트, 흑 승' && await p.locator('#chess rect[fill="var(--red)"]').count() === 1, `[${width}] 체스: fool's mate`, await txt(p, '#chess-turn'));
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-chess.png` });
    await sq('a2'); await sq('a3');
    ok(await at('a2') === 'P', `[${width}] 체스: no moves after the game ends`);
    await p.click('#chess-undo');
    ok(await txt(p, '#chess-turn') === '흑 차례' && await at('d8') === 'q', `[${width}] 체스: 무르기 takes back one move`);
    await p.click('#chess-reset');
    ok(await cboard() === START && await txt(p, '#chess-turn') === '백 차례' && await p.isDisabled('#chess-undo'), `[${width}] 체스: 다시`);
    // 캐슬링
    await moves('e2e4 e7e5 g1f3 b8c6 f1c4 g8f6');
    await sq('e1');
    ok(await dotsOn() === 3, `[${width}] 체스: the king can castle (e2, f1, g1)`, String(await dotsOn()));
    await sq('g1');
    ok(await at('g1') === 'K' && await at('f1') === 'R' && await at('h1') === '.' && await at('e1') === '.', `[${width}] 체스: castling moves the rook too`, await cboard());
    // 앙파상
    await p.click('#chess-reset');
    await moves('e2e4 a7a6 e4e5 d7d5 e5d6');
    ok(await at('d6') === 'P' && await at('d5') === '.' && await at('e5') === '.', `[${width}] 체스: en passant`, await cboard());
    // 끝줄에 닿은 폰은 퀸
    await p.click('#chess-reset');
    await moves('a2a4 b7b5 a4b5 a7a6 b5a6 c8b7 a6b7 b8c6 b7a8');
    ok(await at('a8') === 'Q' && await txt(p, '#chess-turn') === '흑 차례', `[${width}] 체스: a pawn on the last row becomes a queen`, await cboard());
    // 스테일메이트 (샘 로이드의 열 수)
    await p.click('#chess-reset');
    await moves('e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6');
    ok(await txt(p, '#chess-turn') === '비김 (스테일메이트)', `[${width}] 체스: stalemate`, await txt(p, '#chess-turn') + ' ' + await cboard());
    await p.click('#chess-reset');
    await p.click('#play-prev');
    ok(await title() === '오목', `[${width}] 체스 → back to 오목`);

    // 넘겨도 누른 수와 그림은 그대로 남는다
    await swipe('#play-head', far);
    ok(await title() === '오늘의 질문' && await txt(p, '#ask-a b') === '2', `[${width}] swipe right → previous page, counts kept`);
    await fits(p, 'play ask again');
    await p.click('#play-prev'); await p.click('#play-prev');
    const bc = await box('#draw');
    ok(await title() === '낙서장' && Math.abs(bc.width / bc.height - 3) < .05 && Math.abs(bc.width - cv.width) < 2 && await inkCount() > one, `[${width}] 낙서장 keeps the drawing`, JSON.stringify(bc));
    await fits(p, 'play draw again');
    // 큰 낙서장의 도구: 묶음 일곱(펜, 꾸미기 펜, 지우개, 도형, 도장, 올가미, 레이저)과 거울·바탕 / 고른 묶음의 종류 / 굵기 다섯 / 빛깔 열 / 무르기·다시·지우기
    {
      const GROUP = { chalk: 'pen', fount: 'pen', brush: 'pen', pencil: 'pen', mark: 'pen', rain: 'fun', neon: 'fun', dash: 'fun', erase: 'rub', wipe: 'rub', line: 'shape', arrow: 'shape', rect: 'shape', oval: 'shape', tri: 'shape',
        star: 'stamp', heart: 'stamp', flower: 'stamp', smile: 'stamp', spark: 'stamp', lasso: 'lasso', laser: 'laser' };
      const pressed = s => p.getAttribute(s, 'aria-pressed');
      const tool = async t => { if (t === 'mirror') return p.click('#draw-tools button[data-t=mirror]'); await p.click(`#draw-tools button[data-g=${GROUP[t]}]`); if (t !== 'lasso' && t !== 'laser') await p.click(`#draw-vars button[data-t=${t}]`); };
      const now = () => p.evaluate(() => window.boardPlay.inkPad.st.tool);
      const drag = async (pts, hold = 0) => { const r = await box('#draw'); await p.mouse.move(r.x + r.width * pts[0][0], r.y + r.height * pts[0][1]); await p.mouse.down(); for (const [x, y] of pts.slice(1)) await p.mouse.move(r.x + r.width * x, r.y + r.height * y, { steps: 6 }); if (hold) await p.waitForTimeout(hold); await p.mouse.up(); };
      // 칸의 (x, y) 둘레에 그려진 것이 있는지 (비율 자리). 겹(top)에 그려진 것은 sel 로 본다
      const inked = (x, y, sel = '#draw') => p.evaluate(([x, y, sel]) => { const c = document.querySelector(sel), g = c.getContext('2d'), r = Math.max(2, Math.round(c.width * .004)); const d = g.getImageData(Math.round(x * c.width) - r, Math.round(y * c.height) - r, 2 * r + 1, 2 * r + 1).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) return true; return false; }, [x, y, sel]);
      const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem('classboard.play')));
      const count = async () => (await saved()).ink.length;
      ok(await p.locator('#draw-tools button:visible').count() === 9 && await p.locator('#draw-vars button:visible').count() === 5 && await p.locator('#draw-widths button:visible').count() === 5 && await p.locator('#draw-colors button:visible').count() === 10
        && await vis(p, '#draw-undo') && await vis(p, '#draw-redo'), `[${width}] big 낙서장 opens the toolbox`);
      ok(await now() === 'chalk' && await pressed('#draw-tools button[data-g=pen]') === 'true' && await pressed('#draw-vars button[data-t=chalk]') === 'true' && await pressed('#draw-widths button[data-w="1"]') === 'true' && await pressed('#draw-tools button[data-t=mirror]') === 'false',
        `[${width}] starts with the chalk at the usual width`);
      ok(await p.evaluate(() => [...document.querySelectorAll('#draw-tools button, #draw-vars button, #draw-widths button, #draw-colors button, .draw-acts button')].every(b => (b.getAttribute('aria-label') || b.textContent || '').length > 1)), `[${width}] every tool has a name for screen readers`);
      const side = await box('.draw-side'), dr = await box('#draw'), hd2 = await box('#play-head');
      ok(side.x >= dr.x + dr.width && side.y + side.height <= hd2.y + 1 && (await box('.draw-acts')).y > (await box('#draw-tools')).y, `[${width}] tools stand beside the canvas, the buttons at the bottom`, JSON.stringify([side, dr]));
      const topBox = await box('#draw-top');
      ok(Math.abs(topBox.x - dr.x) < 1 && Math.abs(topBox.y - dr.y) < 1 && Math.abs(topBox.width - dr.width) < 1 && Math.abs(topBox.height - dr.height) < 1, `[${width}] the live layer lies exactly over the canvas`, JSON.stringify([topBox, dr]));
      await p.click('#draw-clear');
      // 펜 종류마다 그려진다. 묶음 단추를 누르면 둘째 줄에 그 묶음의 종류가 펼쳐지고, 묶음 단추는 마지막에 쓴 것의 그림이 된다
      const pens = ['chalk', 'fount', 'brush', 'pencil', 'mark', 'rain', 'neon', 'dash'];
      for (const [i, t] of pens.entries()) {
        const before = await inkCount(), y = .07 + i * .12;
        await tool(t); await drag([[.05, y], [.3, y]]);
        ok(await now() === t && await pressed(`#draw-vars button[data-t=${t}]`) === 'true' && await inkCount() > before + 20 && (t === 'dash' || await inked(.18, y)), `[${width}] pen ${t} draws`);
      }
      const ink0 = (await saved()).ink, kinds = ink0.map(k => k.t || 'chalk').join();
      ok(kinds === pens.join(), `[${width}] strokes remember their pen`, kinds);
      ok(ink0[1].v.length === ink0[1].p.length / 2 && ink0[2].v.length === ink0[2].p.length / 2 && /^[1-9]+$/.test(ink0[1].v) && ink0[0].v === undefined, `[${width}] 만년필 and 붓 keep a width for every point`, JSON.stringify([ink0[1].v, ink0[2].v]));
      ok(await p.getAttribute('#draw-tools button[data-g=fun]', 'data-now') === 'dash' && await p.getAttribute('#draw-tools button[data-g=pen]', 'data-now') === 'mark' && await p.locator('#draw-vars button:visible').count() === 3,
        `[${width}] a group button shows the kind used last; the second row lists that group's kinds`);
      // 굵기: 무르기와 다시 하기
      await tool('chalk');
      await p.click('#draw-widths button[data-w="4"]'); await drag([[.36, .1], [.36, .3]]); const thin = await inkCount();
      await p.click('#draw-undo'); const base = await inkCount();
      ok(base < thin && !(await p.isDisabled('#draw-redo')), `[${width}] 무르기 takes the last stroke back`);
      await p.click('#draw-redo');
      ok(await inkCount() === thin && await p.isDisabled('#draw-redo'), `[${width}] 다시 하기 brings it back`);
      await p.click('#draw-undo');
      await p.click('#draw-widths button[data-w="3"]'); await drag([[.36, .1], [.36, .3]]); const thick = await inkCount();
      ok(thick - base > (thin - base) * 4 && (await saved()).ink.slice(-1)[0].w === 3 && await p.isDisabled('#draw-redo'), `[${width}] thicker pen leaves more ink (and a new stroke forgets what was undone)`, JSON.stringify([base, thin, thick]));
      await p.click('#draw-widths button[data-w="1"]');
      // 도형: 네모는 테두리만, 직선은 두 점 사이
      await tool('rect'); await drag([[.42, .1], [.5, .22], [.56, .5]]);
      ok(await inked(.49, .1) && await inked(.42, .3) && await inked(.56, .3) && await inked(.49, .5) && !(await inked(.49, .3)), `[${width}] 네모 is an outline from the first point to the last`);
      await tool('line'); await drag([[.42, .6], [.5, .9], [.56, .6]]);
      ok(await inked(.49, .6) && !(await inked(.5, .9)), `[${width}] 직선 runs straight between the ends`);
      await tool('oval'); await drag([[.6, .1], [.7, .5]]);
      ok(await inked(.65, .1) && await inked(.6, .3) && !(await inked(.65, .3)) && !(await inked(.6, .1)), `[${width}] 동그라미 is an outline inside its box`);
      await tool('tri'); await drag([[.6, .6], [.7, .92]]);
      ok(await inked(.65, .6) && await inked(.65, .92) && !(await inked(.6, .6)) && !(await inked(.65, .8)), `[${width}] 세모 stands on its base with the point at the top`);
      await tool('arrow'); await drag([[.74, .92], [.74, .62]]);
      ok(await inked(.74, .78) && (await inked(.728, .68) || await inked(.722, .7)), `[${width}] 화살표 has a head at the far end`);
      const n0 = await count();
      await p.mouse.click(dr.x + dr.width * .5, dr.y + dr.height * .35);
      ok(await count() === n0 && !(await inked(.5, .35)), `[${width}] a tap with a shape tool leaves nothing behind`);
      // 도장: 누른 자리에 하나, 굵기를 키우면 도장도 커진다
      const b0 = await inkCount();
      await tool('heart'); await p.mouse.click(dr.x + dr.width * .82, dr.y + dr.height * .22);
      const b1 = await inkCount();
      await p.click('#draw-widths button[data-w="3"]'); await tool('star'); await p.mouse.click(dr.x + dr.width * .92, dr.y + dr.height * .3);
      const b2 = await inkCount();
      ok(b1 > b0 && await inked(.82, .22) && b2 - b1 > (b1 - b0) * 2 && await inked(.92, .3), `[${width}] stamps land where tapped, bigger at a bigger width`, JSON.stringify([b0, b1, b2]));
      for (const t of ['flower', 'smile', 'spark']) { await tool(t); await p.mouse.click(dr.x + dr.width * .84, dr.y + dr.height * .75); }
      await p.click('#draw-widths button[data-w="1"]');
      await fits(p, 'play draw big, full toolbox');
      if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-draw.png` });
      await p.click('#draw-clear');
      ok(await inkCount() === 0 && !(await p.isDisabled('#draw-undo')), `[${width}] 지우기 empties the pad but can be undone`);
      await p.click('#draw-undo');
      ok(await inkCount() === b2 + 0 || await inkCount() > b2, `[${width}] …무르기 brings the whole drawing back`);
      await p.click('#draw-clear');
      // 거울: 왼쪽에 그으면 오른쪽에도
      await tool('chalk'); await tool('mirror');
      ok(await pressed('#draw-tools button[data-t=mirror]') === 'true' && await now() === 'chalk' && await p.evaluate(() => document.querySelector('#draw').classList.contains('axis')), `[${width}] 거울 is a switch beside the pens, with a centre line`);
      ok(!(await inked(.955, .75)), `[${width}] (nothing at the mirrored spot yet)`);
      await drag([[.045, .7], [.045, .8]]);
      ok(await inked(.045, .75) && await inked(.955, .75) && (await saved()).ink.slice(-1)[0].m === 1, `[${width}] a mirrored stroke shows on both sides`);
      await tool('mirror');
      // 부분 지우개: 지나간 자리만 비고, 빛깔을 고르면 펜으로 돌아온다
      await tool('erase'); await drag([[.045, .6], [.045, .9]]);
      ok(!(await inked(.045, .75)) && await inked(.955, .75) && (await saved()).ink.slice(-1)[0].t === 'erase', `[${width}] 부분 지우개 clears what it passes over (only this side: the mirror is off)`);
      await p.click('#draw-colors button:nth-child(7)');
      ok(await now() === 'chalk' && await pressed('#draw-colors button:nth-child(7)') === 'true', `[${width}] picking a colour puts the eraser down`);
      await p.click('#draw-colors button:nth-child(1)');
      // 획 지우개: 닿은 줄을 통째로 지운다 (지우개 줄을 남기지 않는다)
      await p.click('#draw-clear');
      await drag([[.1, .2], [.3, .2]]); await drag([[.1, .5], [.3, .5]]);
      await tool('wipe'); await drag([[.2, .1], [.2, .3]]);
      const w1 = (await saved()).ink;
      ok(w1.length === 1 && !w1.some(k => k.t === 'erase' || k.t === 'wipe') && !(await inked(.12, .2)) && !(await inked(.28, .2)) && await inked(.2, .5), `[${width}] 획 지우개 removes the whole stroke it touches and nothing else`, JSON.stringify(w1.map(k => k.t || 'chalk')));
      await p.click('#draw-undo');
      ok(await count() === 2 && await inked(.12, .2), `[${width}] …and 무르기 brings that stroke back`);
      // 올가미: 둘러서 고르고, 끌어서 옮기고, 손잡이로 키우고, 빛깔·굵기를 바꾸고, 하나 더 만들고, 지운다
      await tool('lasso');
      ok(await p.locator('#draw-vars button:visible').count() === 2 && await p.isDisabled('#draw-vars button[data-act=copy]') && await p.isDisabled('#draw-vars button[data-act=del]'), `[${width}] 올가미: 하나 더·지우기 wait until something is picked`);
      await drag([[.06, .1], [.34, .1], [.34, .32], [.06, .32], [.06, .1]]);
      const sel = () => p.evaluate(() => { const s = window.boardPlay.inkPad.st.sel; return s ? { n: s.items.length, box: s.box.map(v => +v.toFixed(3)) } : null; });
      const s1 = await sel();
      ok(s1 && s1.n === 1 && Math.abs(s1.box[0] - .1) < .01 && Math.abs(s1.box[2] - .3) < .01 && !(await p.isDisabled('#draw-vars button[data-act=copy]')) && await inked(.2, .2, '#draw-top') && !(await inked(.2, .2)) && await inked(.2, .5),
        `[${width}] 올가미 picks the stroke it circles (lifted onto the live layer), not the one outside`, JSON.stringify(s1));
      await drag([[.2, .2], [.5, .75]]);
      const s2 = await sel(), moved = (await saved()).ink;
      ok(s2 && Math.abs(s2.box[0] - .4) < .012 && moved.length === 2 && Math.abs(moved.find(k => k.p[1] > .6).p[0] - .4) < .012 && await inked(.5, .75, '#draw-top') && !(await inked(.2, .2, '#draw-top')), `[${width}] dragging inside the frame moves it (saved at the new place)`, JSON.stringify(s2));
      await drag([[s2.box[2], s2.box[3]], [Math.min(.98, s2.box[2] + .2), s2.box[3] + .02]]);
      const s3 = await sel();
      ok(s3 && s3.box[2] - s3.box[0] > (s2.box[2] - s2.box[0]) * 1.5, `[${width}] dragging the corner handle makes it bigger`, JSON.stringify([s2, s3]));
      await p.click('#draw-colors button:nth-child(3)'); await p.click('#draw-widths button[data-w="2"]');
      const picked = (await saved()).ink.find(k => k.p[1] > .6);
      ok(picked.c === 2 && picked.w === 2 && await now() === 'lasso' && (await sel()).n === 1, `[${width}] a colour or width pressed while something is picked changes what is picked`, JSON.stringify(picked));
      await p.click('#draw-vars button[data-act=copy]');
      ok(await count() === 3 && (await sel()).n === 1, `[${width}] 하나 더 makes a copy and picks the copy`);
      await p.click('#draw-vars button[data-act=del]');
      ok(await count() === 2 && await sel() === null && await p.isDisabled('#draw-vars button[data-act=del]'), `[${width}] 지우기 removes what is picked`);
      await p.mouse.click(dr.x + dr.width * .2, dr.y + dr.height * .5);
      ok((await sel()) && (await sel()).n === 1, `[${width}] a tap with the 올가미 picks the stroke under it`);
      await p.mouse.click(dr.x + dr.width * .8, dr.y + dr.height * .15);
      ok(await sel() === null && await inked(.2, .5), `[${width}] a tap on nothing puts it back down`);
      await p.click('#draw-colors button:nth-child(1)'); await p.click('#draw-widths button[data-w="1"]');
      // 긋고 그대로 멈추면 반듯해진다: 조금 흔들린 줄은 직선으로, 닫힌 꼴은 동그라미로
      await p.click('#draw-clear'); await tool('chalk');
      await drag([[.1, .2], [.16, .215], [.22, .19], [.28, .21], [.34, .2], [.4, .205]], 900);
      const h1 = (await saved()).ink[0];
      ok(h1.p.length === 4 && !h1.t && Math.abs(h1.p[0] - .1) < .01 && Math.abs(h1.p[2] - .4) < .01, `[${width}] holding still at the end of a wobbly line straightens it (same pen)`, JSON.stringify(h1));
      const ringPts = []; for (let i = 0; i <= 20; i++) ringPts.push([.7 + .08 * Math.cos(i / 20 * Math.PI * 2), .5 + .24 * Math.sin(i / 20 * Math.PI * 2)]);
      await drag(ringPts, 900);
      const h2 = (await saved()).ink[1];
      ok(h2.t === 'oval' && h2.p.length === 4 && Math.abs(h2.p[0] - .62) < .015 && Math.abs(h2.p[2] - .78) < .015, `[${width}] holding still after closing a loop makes a clean 동그라미`, JSON.stringify(h2));
      await drag([[.1, .6], [.16, .615], [.22, .59], [.28, .61], [.34, .6], [.4, .605]]);
      ok((await saved()).ink[2].p.length > 4, `[${width}] without the pause a stroke stays as drawn`);
      // 레이저 포인터: 지나간 자리가 잠깐 빛나고 사라진다. 아무것도 남기지 않는다
      await tool('laser');
      const n1 = await count(), i1 = await inkCount();
      { const r = await box('#draw'); await p.mouse.move(r.x + r.width * .5, r.y + r.height * .3); await p.mouse.down(); await p.mouse.move(r.x + r.width * .6, r.y + r.height * .3, { steps: 5 }); await p.waitForTimeout(80); }
      const lit = await inked(.6, .3, '#draw-top');
      await p.mouse.up(); await p.waitForTimeout(1300);
      ok(lit && !(await inked(.6, .3, '#draw-top')) && !(await inked(.55, .3, '#draw-top')) && await count() === n1 && await inkCount() === i1, `[${width}] 레이저 glows where it points, fades, and saves nothing`, String(lit));
      // 바탕: 민무늬 → 줄 → 모눈 → 민무늬. 그림이 아니라 칸의 바탕이라 지우기와 상관없다
      const paperBtn = '#draw-tools button[data-paper]';
      const paper = () => p.evaluate(sel => [document.querySelector('#draw').className, document.querySelector(sel).getAttribute('aria-label'), getComputedStyle(document.querySelector('#draw')).backgroundImage.includes('gradient')].join('|'), paperBtn);
      const p0 = await paper(); await p.click(paperBtn);
      const p1 = await paper(); await p.click(paperBtn);
      const p2 = await paper();
      ok(p0 === '|바탕: 민무늬|false' && p1 === 'lines|바탕: 줄|true' && p2 === 'grid|바탕: 모눈|true' && (await saved()).paper === 2, `[${width}] 바탕 turns from plain to lines to a grid`, JSON.stringify([p0, p1, p2]));
      await p.click(paperBtn);
      ok(await paper() === '|바탕: 민무늬|false', `[${width}] …and back to plain`);
      // 닫았다 열면 도구는 분필로 돌아간다
      await tool('erase'); await tool('mirror'); await p.click('#draw-widths button[data-w="3"]');
      await p.click('#play-close'); await p.click('#btn-play');
      ok(await now() === 'chalk' && await pressed('#draw-tools button[data-t=mirror]') === 'false' && await pressed('#draw-widths button[data-w="1"]') === 'true', `[${width}] closing puts the chalk back`);
    }
    await p.click('#draw-clear');
    ok(await inkCount() === 0 && await p.isDisabled('#draw-clear'), `[${width}] 지우기`);
    // 닫는 길 셋: 닫기, 맨 아래 단추를 다시 누르기, Esc
    await p.click('#play-close');
    ok(!(await vis(p, '#play')) && await vis(p, '#frames') && await p.getAttribute('#btn-play', 'aria-pressed') === 'false', `[${width}] 닫기 → the board is back`);
    await fits(p, 'play closed');
    await p.click('#btn-play');
    ok(await vis(p, '#play') && await title() === '낙서장' && await p.getAttribute('#btn-play', 'aria-pressed') === 'true', `[${width}] the button opens it on the page it was left on`, await title());
    await p.click('#btn-play');
    ok(!(await vis(p, '#play')), `[${width}] pressing the button again closes it`);
    await p.click('#btn-play'); await p.keyboard.press('Escape');
    ok(!(await vis(p, '#play')), `[${width}] Esc closes it`);
    // 달력을 열면 창은 닫힌다. 달력에서 단추를 누르면 알림판으로 돌아와 뜬다
    const onCal = () => p.evaluate(() => document.querySelector('.board').classList.contains('on-cal'));
    await p.click('#btn-play'); await p.click('#btn-cal'); await p.waitForTimeout(450);
    ok(!(await vis(p, '#play')) && await onCal(), `[${width}] opening the calendar closes the window`);
    await p.click('#btn-play'); await p.waitForTimeout(450);
    ok(await vis(p, '#play') && !(await onCal()), `[${width}] the button brings the board back and opens the window`);
    await p.click('#play-close');

    // 다른 화면으로 바뀌면 창은 닫히고 단추도 알림판과 함께 사라진다. 돌아오면 단추만 다시 보인다
    await p.click('#btn-play');
    ok(await vis(p, '#play'), `[${width}] open again before the view changes`);
    await sim(p, 'clean');
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')), `[${width}] clean view: no window, no button`);
    await sim(p, 'class');
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')), `[${width}] class time: hidden with the board`);
    await sim(p, 'break');
    ok(!(await vis(p, '#play')) && await vis(p, '#btn-play'), `[${width}] break again: the button is back, the window stays closed`);
    await st(p, 'mock');
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')), `[${width}] mock day: no window, no button`);
    await st(p, 'mock', false);

    // 사진이 있든 없든 창은 같다 (앨범 칸과 상관없이 뜬다)
    await p.click('#btn-play');
    await st(p, 'nophoto');
    ok(await vis(p, '#play') && (await dots()).length === 13 && await title() === '낙서장', `[${width}] no photo: the window is the same`, await dots());
    await fits(p, 'play without photo');
    await st(p, 'nophoto', false);
    await sec(p, 'photo', false);
    ok(await vis(p, '#play') && (await dots()).length === 13, `[${width}] photo section off: the window is the same`);
    await sec(p, 'photo', true);
    await p.selectOption('#theme-pick', 'xmas');
    await fits(p, 'play in xmas');
    await p.selectOption('#theme-pick', 'night');
    await fits(p, 'play in night');
    await p.selectOption('#theme-pick', '');
    // 끄면 창도 단추도 사라지고, 다시 켜도 누르기 전에는 닫혀 있다
    await sec(p, 'play', false);
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')) && await vis(p, '#frames'), `[${width}] turned off: the window closes and the button goes`);
    await fits(p, 'play off again');
    await sec(p, 'play', true);
    ok(await vis(p, '#btn-play') && !(await vis(p, '#play')), `[${width}] turned on again: closed until the button is pressed`);
    for (let i = 0; i < 5; i++) await addPerf(p, '국어', `독서 보고서 ${i + 1}`, i + 2);
    await fits(p, 'play button with many perfs');
    await p.click('#btn-play');
    await fits(p, 'play window with many perfs');
    ok(errs.length === 0, `[${width}] play: no page errors`, JSON.stringify(errs));
    await p.close();
  }
  // 미니 게임 창과 시계: 3분 동안 건드리지 않으면 저절로 닫힌다. 날이 바뀌면 질문과 누른 수가 새로 시작한다
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 23, 55, 10) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await st(p, 'notmr'); // 앨범 칸이 서 있는 날 (내일 공지 칸이 없다)
    await sec(p, 'play', true);
    await p.click('#btn-play');
    await p.click('#play-next'); await p.click('#play-next');
    const q1 = await txt(p, '#ask-q');
    await p.click('#ask-b');
    ok(await vis(p, '#play') && await txt(p, '#play-title') === '오늘의 질문' && await txt(p, '#ask-b b') === '1', 'idle test: 오늘의 질문 with one vote');
    await p.clock.runFor(2 * 60000);
    ok(await vis(p, '#play') && await txt(p, '#play-title') === '오늘의 질문', 'two minutes later: unchanged');
    await p.clock.runFor(2 * 60000);
    ok(!(await vis(p, '#play')) && await vis(p, '#btn-play') && await p.getAttribute('#btn-play', 'aria-pressed') === 'false' && await vis(p, '#frames'), 'after three idle minutes: the window closes by itself');
    await p.clock.runFor(2 * 60000); // 00:01 다음 날
    await p.click('#btn-play');
    ok(await txt(p, '#play-title') === '오늘의 질문', 'opened again on the page it was left on', await txt(p, '#play-title'));
    ok(await txt(p, '#ask-b b') === '0' && await txt(p, '#ask-q') !== q1, 'next day: a new question, counts start over', await txt(p, '#ask-q'));
    ok(errs.length === 0, 'play clock: no page errors', JSON.stringify(errs));
    await p.close();
  }
  // 수업 시간에는 놀이 숨기기(on.playhide): 수업 중에는 뽑기·타이머만(단추 그림도 초시계로), 쉬는 시간에는 모두. 기본은 꺼짐
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    // 창을 열고(닫혀 있으면) 지금 장부터 한 바퀴 넘기며 이름을 모은다. 첫 장부터 읽은 차례로 돌려 놓는다
    const label = () => p.getAttribute('#btn-play', 'aria-label');
    const names = async () => {
      const out = [];
      if (!(await vis(p, '#play'))) await p.click('#btn-play');
      for (let i = 0; i < 16; i++) { const t = await txt(p, '#play-title'); if (out.includes(t)) break; out.push(t); await p.click('#play-next'); }
      const first = out.includes('낙서장') ? '낙서장' : '뽑기', k = Math.max(0, out.indexOf(first));
      return out.slice(k).concat(out.slice(0, k)).join(',');
    };
    const ALL = '낙서장,뽑기,오늘의 질문,오목,체스,땅따먹기,오늘의 퀴즈,숫자 야구,순발력,원 그리기,블록 쌓기,숫자 합치기,타이머';
    await sim(p, 'break'); await sec(p, 'play', true);
    ok(!(await p.isChecked('input[data-sec=playhide]')), 'playhide is off by default');
    await sim(p, 'class'); await p.click('#btn-show');
    ok(await names() === ALL, 'playhide off: every page during class', await names());
    await sim(p, 'break'); await sec(p, 'playhide', true);
    ok(await names() === ALL && await label() === '미니 게임', 'playhide on, break: every page');
    for (let i = 0; i < 15 && await txt(p, '#play-title') !== '낙서장'; i++) await p.click('#play-next');
    ok(await txt(p, '#play-title') === '낙서장' && await vis(p, '#play'), '낙서장 open at break');
    const icon0 = await p.evaluate(() => document.querySelector('#btn-play svg').outerHTML);
    await sim(p, 'class'); await p.click('#btn-show');
    const icon1 = await p.evaluate(() => document.querySelector('#btn-play svg').outerHTML);
    ok(!(await vis(p, '#play')) && await vis(p, '#btn-play') && await label() === '뽑기와 타이머' && icon1 !== icon0, 'class starts: the window closes and the button becomes the tools button', await label());
    ok(await names() === '뽑기,타이머' && await p.locator('#play-dots i').count() === 2 && await p.getAttribute('#play', 'aria-label') === '뽑기와 타이머', 'playhide on, class: only 뽑기 and 타이머', await names());
    await fits(p, 'playhide in class');
    await st(p, 'nophoto');
    ok(await names() === '뽑기,타이머', 'no photo: the same two', await names());
    await st(p, 'nophoto', false);
    await sec(p, 'playhide', false);
    ok(await names() === ALL && await label() === '미니 게임', 'turned off again: every page during class');
    await sec(p, 'playhide', true); await st(p, 'mock');
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')), 'mock day: the mock view, no window and no button');
    await st(p, 'mock', false);
    ok(errs.length === 0, 'playhide: no page errors', JSON.stringify(errs));
    await p.close();
  }

  // 미니 게임 창의 오늘의 퀴즈, 순발력, 타이머 (시각을 마음대로 돌리려고 따로 연다)
  console.log('[play: quiz, speed, timer]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 15, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await sec(p, 'play', true);
    await p.click('#btn-play');
    const title = () => txt(p, '#play-title');
    for (let i = 0; i < 15 && await title() !== '오늘의 퀴즈'; i++) await p.click('#play-next');
    // 오늘의 퀴즈
    const kind = await txt(p, '#quiz-kind');
    ok(await title() === '오늘의 퀴즈' && ['사자성어', '영단어', '상식'].includes(kind) && (await txt(p, '#quiz-q')).length > 4 && !(await vis(p, '#quiz-a')) && await vis(p, '#quiz-show'), `[${width}] 오늘의 퀴즈: a question, the answer hidden`, kind);
    await fits(p, 'quiz');
    const [qs, nav] = [await p.locator('#quiz-show').boundingBox(), await p.locator('.play-nav').boundingBox()];
    ok(qs.y + qs.height <= nav.y + 1 && qs.y > (await p.locator('#quiz-q').boundingBox()).y, `[${width}] 정답 보기 sits under the question, above the page row`, JSON.stringify([qs, nav]));
    await p.click('#quiz-show');
    ok(await vis(p, '#quiz-a') && !(await vis(p, '#quiz-show')) && (await txt(p, '#quiz-a')).length > 1, `[${width}] 정답 보기 shows the answer`, await txt(p, '#quiz-a'));
    await fits(p, 'quiz, answer shown');
    await p.click('#play-close'); await p.click('#btn-play');
    ok(await title() === '오늘의 퀴즈' && await vis(p, '#quiz-a'), `[${width}] closing and opening keeps the answer open`);
    // 순발력: 불 켜지면 누르기 (숫자 야구 다음)
    for (let i = 0; i < 15 && await title() !== '순발력'; i++) await p.click('#play-next');
    ok(await title() === '순발력' && await vis(p, '#speed-menu') && await txt(p, '#speed-react-rec') === '아직 기록이 없어요', `[${width}] 순발력: two games, no records yet`);
    await fits(p, 'speed menu');
    await p.click('#speed-react');
    const light = () => txt(p, '#speed-light'), tap = s => p.locator(s).dispatchEvent('pointerdown');
    ok(await vis(p, '#speed-light') && (await light()).startsWith('불이 켜지면'), `[${width}] started: waiting for the light`, await light());
    await tap('#speed-light');
    ok((await light()).startsWith('너무 빨랐어요'), `[${width}] pressing before the light is too early`, await light());
    await tap('#speed-light');
    await p.clock.runFor(5000);
    ok(await light() === '지금!' && await p.evaluate(() => document.querySelector('#speed-light').classList.contains('go')), `[${width}] the light comes on`, await light());
    await fits(p, 'speed light on');
    await p.clock.runFor(400);
    await tap('#speed-light');
    const r1 = await light();
    ok(/^\d\.\d{3}초 우리 반 최고 기록!$/.test(r1), `[${width}] reaction time and a class record`, r1);
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-speed.png` });
    // 1~25
    await p.click('#speed-back');
    ok(/^오늘 \d\.\d{3}초 · 우리 반 \d\.\d{3}초$/.test(await txt(p, '#speed-react-rec')), `[${width}] the menu shows today's and the class's best`, await txt(p, '#speed-react-rec'));
    await p.click('#speed-order');
    ok(await p.locator('#speed-grid button').count() === 25 && await vis(p, '#speed-side'), `[${width}] 1~25: a 5×5 grid`);
    await tap('#speed-grid button[data-n="2"]');
    ok(await p.evaluate(() => document.querySelector('#speed-grid button[data-n="2"]').classList.contains('miss')) && (await txt(p, '#speed-clock')).endsWith('다음 1'), `[${width}] a wrong number is refused`);
    for (let n = 1; n <= 25; n++) { await p.clock.runFor(300); await tap(`#speed-grid button[data-n="${n}"]`); }
    const r2 = await txt(p, '#speed-clock');
    ok(/^\d+\.\d{2}초 우리 반 최고 기록!$/.test(r2) && await p.locator('#speed-grid button.hit').count() === 25, `[${width}] all 25 in order: time and a class record`, r2);
    const g = await p.locator('#speed-grid').boundingBox();
    ok(Math.abs(g.width - g.height) < 2 && g.height > (await p.locator('.board').boundingBox()).width * .2, `[${width}] the grid is square and big`, JSON.stringify(g));
    await fits(p, 'speed 1~25');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-order.png` });
    await p.click('#speed-back');
    // 타이머 (맨 끝 장)
    for (let i = 0; i < 15 && await title() !== '타이머'; i++) await p.click('#play-next');
    const num = () => txt(p, '#timer-num');
    ok(await title() === '타이머' && await num() === '00:00' && await p.isDisabled('#timer-run') && await p.isDisabled('#timer-reset'), `[${width}] 타이머: nothing running`);
    await fits(p, 'timer');
    ok(await txt(p, '.timer-side [data-min="1"]') === '+1분' && await txt(p, '.timer-side [data-min="5"]') === '+5분', `[${width}] the buttons add 1 and 5 minutes`);
    await p.click('.timer-side [data-min="5"]');
    ok(await num() === '05:00' && await txt(p, '#timer-run') === '멈춤', `[${width}] +5분 starts at once`, await num());
    await p.clock.runFor(61000);
    ok(await num() === '03:59', `[${width}] it counts down`, await num());
    await p.click('.timer-side [data-min="1"]');
    ok(await num() === '04:59' && await txt(p, '#timer-run') === '멈춤', `[${width}] +1분 while running adds a minute and keeps going`, await num());
    await p.click('#timer-run');
    await p.clock.runFor(10000);
    ok(await num() === '04:59' && await txt(p, '#timer-run') === '계속', `[${width}] 멈춤 holds it`, await num());
    await p.click('.timer-side [data-min="1"]');
    await p.clock.runFor(2000);
    ok(await num() === '05:59' && await txt(p, '#timer-run') === '계속', `[${width}] +1분 while paused adds a minute and stays paused`, await num());
    await p.click('#timer-run');
    await p.clock.runFor(1000);
    ok(await num() === '05:58', `[${width}] 계속 goes on`, await num());
    // 수업 중 가려 둔 화면에도 크게. 끝나면 "끝"
    await sim(p, 'class');
    await p.clock.runFor(300);
    ok(await vis(p, '#cover-timer') && await txt(p, '#cover-timer') === '05:58' && !(await vis(p, '#play')), `[${width}] class time: the timer shows big on the covered board`, await txt(p, '#cover-timer'));
    const ct = await p.locator('#cover-timer').boundingBox(), sb = await p.locator('#btn-show').boundingBox();
    ok(ct.y + ct.height < sb.y, `[${width}] the big timer sits above 알림판 보기`, JSON.stringify([ct, sb]));
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-cover-timer.png` });
    await p.clock.runFor(6 * 60000);
    ok(await txt(p, '#cover-timer') === '끝', `[${width}] time is up`, await txt(p, '#cover-timer'));
    await sim(p, 'break');
    const mark = () => txt(p, '#btn-play-time');
    ok(!(await vis(p, '#play')) && await mark() === '끝', `[${width}] back to the board: the window is closed and the button says 끝`, await mark());
    await p.click('#btn-play');
    ok(await title() === '타이머' && await num() === '끝' && await mark() === '', `[${width}] the button opens the timer page, which says 끝`, await title());
    await p.clock.runFor(61000);
    ok(await num() === '00:00' && !(await vis(p, '#cover-timer')), `[${width}] a minute later it is cleared`, await num());
    // 타이머가 가는 동안에는 3분이 지나도 창이 닫히지 않는다
    await p.click('.timer-side [data-min="5"]');
    await p.click('.timer-side [data-min="5"]');
    ok(await num() === '10:00', `[${width}] +5분 twice makes 10 minutes`, await num());
    await p.clock.runFor(4 * 60000);
    ok(await vis(p, '#play') && await title() === '타이머' && await num() === '06:00', `[${width}] a running timer keeps the window open past the idle time`, await num());
    for (let i = 0; i < 25; i++) await p.click('.timer-side [data-min="5"]');
    ok(await num() === '99:00', `[${width}] it stops at 99 minutes`, await num());
    await fits(p, 'timer, 99 minutes');
    // 창을 닫아 두면 남은 시간이 맨 아래 단추 옆에 보인다. 다른 놀이를 보다 닫았어도 단추는 타이머부터 연다
    await p.click('#play-prev'); await p.click('#play-close');
    await p.clock.runFor(2000);
    ok(/^98:5\d$/.test(await mark()) && !(await vis(p, '#play')), `[${width}] closed: the time left shows beside the button`, await mark());
    await fits(p, 'timer on the button');
    { const bt = await p.locator('#btn-play').boundingBox(), cl = await p.locator('#btn-cal').boundingBox(); ok(bt.x + bt.width <= cl.x + 1, `[${width}] the wider button does not push into the calendar button`, JSON.stringify([bt, cl])); }
    await p.click('#btn-play');
    ok(await title() === '타이머' && /^98:5\d$/.test(await num()) && await mark() === '', `[${width}] a running timer: the button opens the timer page`, await title() + ' ' + await num());
    await p.click('#timer-reset');
    await p.clock.runFor(4 * 60000);
    ok(!(await vis(p, '#play')) && await mark() === '', `[${width}] once stopped, the window closes after the idle time`);
    // 기록은 이 칠판에 남는다
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await sec(p, 'play', true);
    await p.click('#btn-play');
    for (let i = 0; i < 15 && await title() !== '순발력'; i++) await p.click('#play-next');
    ok(/우리 반 \d+\.\d{2}초$/.test(await txt(p, '#speed-order-rec')), `[${width}] records are kept after reopening`, await txt(p, '#speed-order-rec'));
    ok(errs.length === 0, `[${width}] quiz, speed, timer: no page errors`, JSON.stringify(errs));
    await p.close();
  }

  // 미니 게임 창의 땅따먹기, 숫자 야구, 블록 쌓기, 숫자 합치기. 우연(Math.random)은 정해 두거나 판을 직접 꾸며서 확인한다
  console.log('[play: dots, baseball, blocks, merge]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 15, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await p.evaluate(() => localStorage.removeItem('classboard.records'));
    await sim(p, 'break');
    await sec(p, 'play', true);
    await p.click('#btn-play');
    const title = () => txt(p, '#play-title');
    const go = async t => { for (let i = 0; i < 15 && await title() !== t; i++) await p.click('#play-next'); return title(); };
    const box = s => p.locator(s).boundingBox();
    const fixRandom = () => p.evaluate(() => { window.realRandom = window.realRandom || Math.random; Math.random = () => 0; });
    const realRandom = () => p.evaluate(() => { if (window.realRandom) Math.random = window.realRandom; });
    const G = f => p.evaluate(f);

    // 땅따먹기: 체스 다음 장
    ok(await go('땅따먹기') === '땅따먹기' && await txt(p, '#dots-turn') === '노랑 차례', `[${width}] 땅따먹기: 노랑 first`, await txt(p, '#dots-turn'));
    await fits(p, 'dots');
    await p.click('#play-prev');
    ok(await title() === '체스', `[${width}] 땅따먹기 comes after 체스`);
    await p.click('#play-next');
    const lines = () => p.locator('#dots .dots-line').count(), boxes = () => p.locator('#dots .dots-box').count();
    const score = () => G(() => [...document.querySelectorAll('#dots-score span')].map(s => s.textContent).join(','));
    ok(await lines() === 0, `[${width}] 땅따먹기: an empty board to begin with`);
    const db = await box('#dots'), dst = await box('#dots-stage');
    const at = (x, y) => p.mouse.click(db.x + (x + .4) / 6.8 * db.width, db.y + (y + .4) / 4.8 * db.height);
    ok(Math.abs(db.width / db.height - 6.8 / 4.8) < .02 && (Math.abs(db.width - dst.width) < 2 || Math.abs(db.height - dst.height) < 2), `[${width}] 땅따먹기: the board fills the stage`, JSON.stringify([db, dst]));
    await fits(p, 'dots big');
    await at(.5, 0);
    ok(await lines() === 1 && await txt(p, '#dots-turn') === '분홍 차례' && await p.isDisabled('#dots-people'), `[${width}] 땅따먹기: a line, then 분홍; the number of players is locked`);
    await at(.5, .03); await at(.5, .5);
    ok(await lines() === 1 && await txt(p, '#dots-turn') === '분홍 차례', `[${width}] 땅따먹기: a drawn line and the middle of a square draw nothing`);
    await at(0, .5); await at(1, .5); await at(.45, 1);
    ok(await boxes() === 1 && await txt(p, '#dots-turn') === '분홍 차례' && await score() === '0,1', `[${width}] 땅따먹기: closing a square takes it and draws again`, await score());
    await p.click('#dots-undo');
    ok(await boxes() === 0 && await lines() === 3 && await txt(p, '#dots-turn') === '분홍 차례' && await score() === '0,0', `[${width}] 땅따먹기: 무르기 takes back the line and the square`);
    await p.click('#dots-reset');
    ok(await lines() === 0 && !(await p.isDisabled('#dots-people')) && await p.isDisabled('#dots-undo'), `[${width}] 땅따먹기: 다시`);
    await p.click('#dots-people');
    ok(await txt(p, '#dots-people') === '3명' && await score() === '0,0,0', `[${width}] 땅따먹기: 3명`);
    for (let r = 0; r <= 4; r++) for (let c = 0; c < 6; c++) await at(c + .5, r);
    for (let r = 0; r < 4; r++) for (let c = 0; c <= 6; c++) await at(c, r + .5);
    const final = (await score()).split(',').map(Number);
    ok(await boxes() === 24 && final.reduce((a, v) => a + v, 0) === 24 && /^(노랑|분홍|하늘) 승$|^비김$/.test(await txt(p, '#dots-turn')) && !(await p.isDisabled('#dots-people')), `[${width}] 땅따먹기: the full board ends the game`, await txt(p, '#dots-turn') + ' ' + final);
    await fits(p, 'dots done');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-dots.png` });
    await p.click('#dots-people'); await p.click('#dots-people');
    ok(await txt(p, '#dots-people') === '2명' && await lines() === 0, `[${width}] 땅따먹기: 4명 → 2명, each a new board`);

    // 숫자 야구: 오늘의 퀴즈 다음 장
    ok(await go('숫자 야구') === '숫자 야구', `[${width}] 숫자 야구 page`);
    await p.click('#play-prev');
    ok(await title() === '오늘의 퀴즈', `[${width}] 숫자 야구 comes after 오늘의 퀴즈`);
    await p.click('#play-next');
    const slots = () => G(() => [...document.querySelectorAll('#ball-slots span')].map(s => s.textContent || '_').join(''));
    ok(await vis(p, '#ball-pad') && await slots() === '___' && await txt(p, '#ball-say') === '남은 기회 10', `[${width}] 숫자 야구: three slots and the keypad`, await slots());
    await fits(p, 'ball');
    await fixRandom(); await p.click('#ball-new'); await realRandom(); // 숨긴 수는 123
    const key = d => p.click(`#ball-pad [data-d="${d}"]`), okBtn = '#ball-pad [data-act="ok"]', delBtn = '#ball-pad [data-act="del"]';
    const guess = async g => { for (const d of g) await key(d); await p.click(okBtn); };
    const lastLog = () => G(() => { const li = document.querySelector('#ball-log li:last-child'); return li ? li.textContent : ''; });
    ok(await p.isDisabled(okBtn) && await p.isDisabled(delBtn), `[${width}] 숫자 야구: nothing typed, 확인 and 지우기 are off`);
    await key('4');
    ok(await p.isDisabled('#ball-pad [data-d="4"]') && await slots() === '4__', `[${width}] 숫자 야구: a digit is used once`);
    await p.click(delBtn);
    ok(await slots() === '___', `[${width}] 숫자 야구: 지우기`);
    await guess('456');
    ok(await lastLog() === '456아웃' && await txt(p, '#ball-say') === '남은 기회 9', `[${width}] 숫자 야구: 아웃`, await lastLog());
    await guess('132');
    ok(await lastLog() === '1321스트라이크 2볼', `[${width}] 숫자 야구: 1스트라이크 2볼`, await lastLog());
    await guess('312');
    ok(await lastLog() === '3123볼', `[${width}] 숫자 야구: 3볼`, await lastLog());
    await guess('123');
    ok(await txt(p, '#ball-say') === '정답! 4번 만에' && await slots() === '123' && await G(() => document.querySelector('#ball-slots').classList.contains('won'))
      && await p.isDisabled('#ball-pad [data-d="9"]'), `[${width}] 숫자 야구: 정답 in four`, await txt(p, '#ball-say'));
    await fits(p, 'ball big');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-ball.png` });
    await fixRandom(); await p.click('#ball-new'); await realRandom();
    for (let i = 0; i < 10; i++) await guess('789');
    ok(await txt(p, '#ball-say') === '기회를 다 썼어요' && await slots() === '123' && await G(() => document.querySelector('#ball-slots').classList.contains('lost')) && await p.isDisabled('#ball-pad [data-d="1"]'),
      `[${width}] 숫자 야구: ten misses show the number`);
    await fits(p, 'ball lost');

    // 블록 쌓기: 순발력 다음 장
    ok(await go('블록 쌓기') === '블록 쌓기', `[${width}] 블록 쌓기 page`);
    await p.click('#play-prev');
    ok(await title() === '원 그리기', `[${width}] 블록 쌓기 comes after 원 그리기`);
    await p.click('#play-next');
    await p.clock.pauseAt(await p.evaluate(() => Date.now() + 500)); // 여기부터 시간은 runFor 로만 간다
    const B = () => G(() => { const b = window.boardPlay.blk; return { run: b.run, over: b.over, k: b.cur && b.cur.k, x: b.cur && b.cur.x, y: b.cur && b.cur.y, next: b.next, score: b.score, lines: b.lines }; });
    ok(await txt(p, '#blocks-run') === '시작' && await p.isDisabled('#blocks-pad [data-act="left"]') && await p.isDisabled('#blocks-reset'), `[${width}] 블록 쌓기: waiting to start, keys off`);
    await fixRandom(); await p.click('#blocks-run'); await realRandom(); // 차례: O, T, S, Z, J, L, I
    let k = await B();
    ok(k.run && k.k === 'O' && k.next === 'T' && k.x === 4 && k.y === 0 && await txt(p, '#blocks-run') === '멈춤' && !(await p.isDisabled('#blocks-pad [data-act="left"]')), `[${width}] 블록 쌓기: starts with a block at the top`, JSON.stringify(k));
    await p.clock.runFor(2500);
    k = await B();
    ok(k.y === 3, `[${width}] 블록 쌓기: the block falls a row every 0.8 s`, JSON.stringify(k));
    await p.click('#blocks-pad [data-act="left"]');
    ok((await B()).x === 3, `[${width}] 블록 쌓기: ◀ moves left`);
    const lb = await box('#blocks-pad [data-act="left"]');
    await p.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2); await p.mouse.down();
    await p.clock.runFor(450); await p.mouse.up();
    k = await B();
    ok(k.x === 0, `[${width}] 블록 쌓기: holding ◀ keeps moving to the wall`, JSON.stringify(k));
    await p.click('#blocks-pad [data-act="drop"]');
    k = await B();
    ok(k.k === 'T' && k.y === 0 && k.score === 2 * 15 && await G(() => { const g = window.boardPlay.blk.grid; return g[180] === 'O' && g[181] === 'O' && g[190] === 'O' && g[191] === 'O'; }), `[${width}] 블록 쌓기: 바로 내리기 lands it in the corner (2 points a row)`, JSON.stringify(k));
    const cells = () => G(() => JSON.stringify(window.boardPlay.blk.cur.cells));
    const c0 = await cells();
    await p.click('#blocks-pad [data-act="turn"]');
    const c1 = await cells();
    ok(c1 !== c0, `[${width}] 블록 쌓기: 돌리기 turns the block`);
    const cb = await box('#blocks');
    await p.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2);
    ok(await cells() !== c1 && (await B()).run, `[${width}] 블록 쌓기: tapping the board turns it too`);
    const x0 = (await B()).x;
    await p.keyboard.press('ArrowRight');
    ok((await B()).x === x0 + 1, `[${width}] 블록 쌓기: arrow keys move it`);
    // 한 줄을 꾸며 두고 I 를 떨어뜨리면 그 줄이 사라진다
    await G(() => { const b = window.boardPlay.blk; b.grid = Array(200).fill(''); for (let c = 0; c < 10; c++) if (c < 3 || c > 6) b.grid[190 + c] = 'L'; b.grid[180] = 'J'; b.cur = { k: 'I', cells: [[0, 1], [1, 1], [2, 1], [3, 1]], x: 3, y: 0 }; });
    const s0 = (await B()).score;
    await p.click('#blocks-pad [data-act="drop"]');
    k = await B();
    ok(k.lines === 1 && k.score === s0 + 100 + 2 * 18 && await G(() => { const g = window.boardPlay.blk.grid; return g[190] === 'J' && g.filter(Boolean).length === 1; }), `[${width}] 블록 쌓기: a full row clears and what is above comes down`, JSON.stringify(k));
    await fits(p, 'blocks big');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-blocks.png` });
    // 멈추는 때: 다른 장으로 넘길 때, 작게 할 때, 수업이 시작될 때
    await p.click('#play-next');
    ok(await title() === '숫자 합치기' && !(await B()).run, `[${width}] 블록 쌓기: turning the page pauses it`);
    await p.click('#play-prev');
    ok(await txt(p, '#blocks-run') === '계속' && await txt(p, '#blocks-say') === '멈춤' && await p.isDisabled('#blocks-pad [data-act="left"]'), `[${width}] 블록 쌓기: back to the page, paused`);
    const y0 = (await B()).y;
    await p.clock.runFor(2000);
    ok((await B()).y === y0, `[${width}] 블록 쌓기: a paused block does not fall`);
    await p.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2);
    ok((await B()).run && await txt(p, '#blocks-run') === '멈춤', `[${width}] 블록 쌓기: tapping the board goes on`);
    await p.click('#play-close');
    ok(!(await vis(p, '#play')) && !(await B()).run, `[${width}] 블록 쌓기: closing the window pauses it`);
    await p.clock.runFor(2000);
    await p.click('#btn-play');
    ok(await title() === '블록 쌓기' && !(await B()).run && await txt(p, '#blocks-run') === '계속', `[${width}] 블록 쌓기: opened again, still paused`, await title());
    await fits(p, 'blocks paused');
    await p.click('#blocks-run');
    await sim(p, 'class');
    ok(!(await B()).run, `[${width}] 블록 쌓기: class starts (board covered), it pauses`);
    await sim(p, 'break');
    // 판 끝까지 쌓이면 끝. 우리 반 최고 기록이 남는다
    ok(!(await vis(p, '#play')) && !(await B()).run, `[${width}] break again: the window stays closed, the game paused`);
    await p.click('#btn-play');
    ok(await title() === '블록 쌓기', `[${width}] opened again on 블록 쌓기`, await title());
    await p.click('#blocks-run');
    await G(() => { const b = window.boardPlay.blk; b.grid = Array(200).fill('S').map((v, i) => i % 10 === 9 ? '' : v); b.score = 1234; b.cur = { k: 'O', cells: [[0, 0], [1, 0], [0, 1], [1, 1]], x: 4, y: -2 }; });
    await p.click('#blocks-pad [data-act="drop"]');
    k = await B();
    ok(k.over && !k.run && await txt(p, '#blocks-say') === '끝 우리 반 최고 기록!' && await txt(p, '#blocks-run') === '새 판', `[${width}] 블록 쌓기: piled to the top, the game ends with a record`, await txt(p, '#blocks-say'));
    ok(await G(() => JSON.parse(localStorage.getItem('classboard.records')).blocks) === 1234, `[${width}] 블록 쌓기: the record is kept on this board`);
    await fits(p, 'blocks over');
    await p.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2);
    ok((await B()).over, `[${width}] 블록 쌓기: tapping a finished board does not start again`);
    await p.click('#blocks-run');
    k = await B();
    ok(k.run && !k.over && k.score === 0 && k.y === 0, `[${width}] 블록 쌓기: 새 판`, JSON.stringify(k));
    await p.click('#blocks-reset');
    ok(!(await B()).run && await txt(p, '#blocks-run') === '시작', `[${width}] 블록 쌓기: 다시 empties the board`);

    // 숫자 합치기: 블록 쌓기 다음 장, 타이머 앞
    await p.click('#play-next');
    ok(await title() === '숫자 합치기', `[${width}] 숫자 합치기 comes after 블록 쌓기`);
    await p.click('#play-next');
    ok(await title() === '타이머', `[${width}] 타이머 is the last page`);
    await p.click('#play-prev');
    const tiles = () => G(() => window.boardPlay.merge.cells.join(','));
    const mb = await box('#merge');
    const push = async (dx, dy) => { const x = mb.x + mb.width / 2, y = mb.y + mb.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx * mb.width * .3, y + dy * mb.width * .3, { steps: 4 }); await p.mouse.up(); };
    await fixRandom(); await p.click('#merge-reset');
    ok(await tiles() === '2,2' + ',0'.repeat(14) && await p.locator('#merge text').count() === 2, `[${width}] 숫자 합치기: two tiles to start`, await tiles());
    await push(-1, 0);
    ok(await tiles() === '4,2' + ',0'.repeat(14) && (await txt(p, '#merge-score')).startsWith('점수 4') && await title() === '숫자 합치기', `[${width}] 숫자 합치기: pushing left joins 2 and 2 (and does not turn the page)`, await tiles());
    await push(-1, 0);
    ok(await tiles() === '4,2' + ',0'.repeat(14), `[${width}] 숫자 합치기: a push that moves nothing adds nothing`);
    await push(1, 0);
    ok(await tiles() === '2,0,4,2' + ',0'.repeat(12), `[${width}] 숫자 합치기: pushing right`, await tiles());
    await p.keyboard.press('ArrowDown');
    ok(await tiles() === '2,0,0,0' + ',0'.repeat(8) + ',2,0,4,2', `[${width}] 숫자 합치기: arrow keys push too`, await tiles());
    await fits(p, 'merge big');
    await G(() => { const m = window.boardPlay.merge; m.cells = [8, 16, 8, 16, 16, 8, 16, 8, 8, 16, 8, 16, 4, 2, 4, 0]; m.score = 1000; });
    await push(1, 0);
    ok(await txt(p, '#merge-say') === '끝 우리 반 최고 기록!' && await tiles() === '8,16,8,16,16,8,16,8,8,16,8,16,2,4,2,4', `[${width}] 숫자 합치기: nowhere to push, the game ends with a record`, await txt(p, '#merge-say'));
    await push(-1, 0);
    ok(await tiles() === '8,16,8,16,16,8,16,8,8,16,8,16,2,4,2,4', `[${width}] 숫자 합치기: a finished board does not move`);
    if (width === 1400) {
      await G(() => { const m = window.boardPlay.merge; m.cells = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 0, 2, 0, 4]; m.over = false; m.mark = ''; });
      await p.keyboard.press('ArrowDown');
      await p.locator('.board').screenshot({ path: `${out}/w-play-merge.png` });
    }
    await realRandom();
    await p.click('#merge-reset');
    ok(await p.locator('#merge text').count() === 2 && await txt(p, '#merge-say') === '', `[${width}] 숫자 합치기: 다시`);
    await fits(p, 'merge after 다시');
    // 기록은 다시 열어도 남는다
    await p.clock.resume();
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break'); await sec(p, 'play', true);
    await p.click('#btn-play');
    await go('숫자 합치기');
    ok((await txt(p, '#merge-score')).includes('최고 1,000'), `[${width}] 숫자 합치기: the record is still there after reopening`, await txt(p, '#merge-score'));
    await go('블록 쌓기');
    ok((await txt(p, '#blocks-score')).includes('최고 1,234'), `[${width}] 블록 쌓기: the record is still there after reopening`, await txt(p, '#blocks-score'));
    ok(errs.length === 0, `[${width}] dots, baseball, blocks, merge: no page errors`, JSON.stringify(errs));
    await p.close();
  }

  // 원 그리기: 순발력 다음 장. 한 번에 원을 그리면 가장 잘 맞는 원을 찾아 정확도를 잰다
  console.log('[play: circle]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await p.evaluate(() => { localStorage.removeItem('classboard.records'); localStorage.removeItem('classboard.play'); });
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break'); await sec(p, 'play', true);
    await p.click('#btn-play');
    const title = () => txt(p, '#play-title');
    const go = async t => { for (let i = 0; i < 15 && await title() !== t; i++) await p.click('#play-next'); return title(); };
    const C = () => p.evaluate(() => { const c = window.boardPlay.circle; return { n: c.pts.length, acc: c.acc, fit: c.fit, say: document.querySelector('#circle-say').textContent, score: document.querySelector('#circle-score').textContent }; });
    ok(await go('원 그리기') === '원 그리기' && await txt(p, '#circle-score') === '정확도 – 오늘 – 우리 반 –' && await p.isDisabled('#circle-reset'), `[${width}] 원 그리기: nothing drawn`, await txt(p, '#circle-score'));
    await fits(p, 'circle');
    await p.click('#play-prev');
    ok(await title() === '순발력', `[${width}] 원 그리기 comes after 순발력`);
    await p.click('#play-next');
    ok((await C()).n === 0, `[${width}] 원 그리기: an empty board to begin with`);
    const cb = await p.locator('#circle').boundingBox(), cst = await p.locator('#circle-stage').boundingBox();
    ok(Math.abs(cb.width - cb.height) < 1.5 && Math.abs(cb.height - Math.min(cst.width, cst.height)) < 2, `[${width}] 원 그리기: a square board that fills the stage`, JSON.stringify([cb, cst]));
    // 판 위에서 한 붓으로 그린다. f(t) 는 판 안의 자리(0~1)
    const draw = async (f, n = 90, turns = 1) => {
      const bb = await p.locator('#circle').boundingBox();
      for (let i = 0; i <= n; i++) {
        const [x, y] = f(i / n * 2 * Math.PI * turns), X = bb.x + bb.width * x, Y = bb.y + bb.height * y;
        if (i === 0) { await p.mouse.move(X, Y); await p.mouse.down(); } else await p.mouse.move(X, Y);
      }
      await p.mouse.up();
    };
    const ring = (r, wob = 0, k = 5) => t => { const q = r * (1 + wob * Math.sin(k * t)); return [.5 + q * Math.cos(t), .5 + q * Math.sin(t)]; };
    await draw(ring(.3, .04));
    let c = await C();
    ok(c.fit && c.acc > 850 && c.acc < 950 && Math.abs(c.fit.x - .5) < .02 && Math.abs(c.fit.y - .5) < .02 && Math.abs(c.fit.r - .3) < .02, `[${width}] a slightly wobbly ring: around 90%, the fitted circle sits on the stroke`, JSON.stringify(c));
    ok(c.score.startsWith(`정확도${(c.acc / 10).toFixed(1)}%`) && c.score.includes(`우리 반${(c.acc / 10).toFixed(1)}%`) && c.say === '우리 반 최고 기록!', `[${width}] the first score is the class record`, c.score + ' ' + c.say);
    await fits(p, 'circle big');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-play-circle.png` });
    const first = c.acc;
    await draw(t => [.5 + .34 * Math.cos(t), .5 + .24 * Math.sin(t)]);
    c = await C();
    ok(c.fit && c.acc < first - 150 && c.acc > 300 && c.say === '' && c.score.includes(`오늘${(first / 10).toFixed(1)}%`), `[${width}] an oval scores clearly lower, the record stays`, JSON.stringify(c));
    await draw(t => { const x = Math.cos(t), y = Math.sin(t), m = Math.max(Math.abs(x), Math.abs(y)); return [.5 + .3 * x / m, .5 + .3 * y / m]; }, 160);
    c = await C();
    ok(c.fit && c.acc < 700, `[${width}] a square is far from a circle`, JSON.stringify(c));
    await draw(ring(.3));
    c = await C();
    ok(c.acc >= 990 && c.say === '우리 반 최고 기록!', `[${width}] a true circle: 99% or more, a new record`, JSON.stringify(c));
    await draw(ring(.3), 60, .7);
    c = await C();
    ok(!c.fit && c.say === '한 바퀴를 다 돌려 주세요' && c.score.startsWith('정확도–'), `[${width}] an open arc is not scored`, JSON.stringify(c));
    await draw(ring(.06), 60);
    ok((await C()).say === '더 크게 그려 주세요', `[${width}] too small is not scored`);
    await draw(ring(.3), 160, 1.6);
    ok((await C()).say === '한 바퀴만 그려 주세요', `[${width}] going round twice is not scored`);
    await draw(t => [.2 + .09 * t, .5], 30);
    ok((await C()).say === '한 바퀴를 다 돌려 주세요', `[${width}] a straight line is not scored`);
    await fits(p, 'circle message');
    await p.click('#circle-reset');
    c = await C();
    ok(c.n === 0 && c.say === '' && await p.isDisabled('#circle-reset'), `[${width}] 지우기 clears the board`);
    // 넘기기: 판을 밀면 그리기다. 창의 아래쪽 줄을 밀면 넘어간다
    const bb = await p.locator('#circle').boundingBox();
    await p.mouse.move(bb.x + bb.width * .2, bb.y + bb.height * .5); await p.mouse.down(); await p.mouse.move(bb.x + bb.width * .8, bb.y + bb.height * .5, { steps: 5 }); await p.mouse.up();
    ok(await title() === '원 그리기' && (await C()).n > 0, `[${width}] dragging across the board draws, it does not turn the page`);
    { const hb = await p.locator('#play-head').boundingBox(), x = hb.x + hb.width * .3, y = hb.y + hb.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - hb.width * .15, y, { steps: 5 }); await p.mouse.up(); }
    ok(await title() === '블록 쌓기', `[${width}] swiping along the bottom row of the window turns the page`, await title());
    // 기록은 이 칠판에 남는다
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break'); await sec(p, 'play', true);
    await p.click('#btn-play');
    await go('원 그리기');
    ok(/우리 반 (99|100)\.\d%/.test(await txt(p, '#circle-score')), `[${width}] 원 그리기: the record is still there after reopening`, await txt(p, '#circle-score'));
    ok(errs.length === 0, `[${width}] circle: no page errors`, JSON.stringify(errs));
    await p.close();
  }

  // 보일 놀이 고르기(on.gDraw …): 뺀 놀이는 넘겨도 나오지 않는다. 하나도 없으면 놀이 칸을 끈 것과 같다
  console.log('[play: picking games]');
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await st(p, 'notmr'); // 앨범 칸이 서 있는 날 (내일 공지 칸이 없다)
    // 창을 열고(닫혀 있으면) 한 바퀴 넘기며 이름을 모은다
    const names = async () => {
      const out = [];
      if (!(await vis(p, '#play'))) await p.click('#btn-play');
      for (let i = 0; i < 16; i++) { const t = await txt(p, '#play-title'); if (out.includes(t)) break; out.push(t); await p.click('#play-next'); }
      const first = out.includes('낙서장') ? '낙서장' : out[0], k = Math.max(0, out.indexOf(first));
      return out.slice(k).concat(out.slice(0, k));
    };
    const KEYS = ['gDraw', 'gPick', 'gAsk', 'gOmok', 'gChess', 'gDots', 'gQuiz', 'gBall', 'gSpeed', 'gCircle', 'gBlocks', 'gMerge', 'gTimer'];
    await sim(p, 'break');
    ok(!(await vis(p, '#game-picks')), 'the game row is hidden while mini games are off');
    await sec(p, 'play', true);
    ok(await vis(p, '#game-picks') && await p.locator('#game-picks input').count() === 13 && await p.locator('#game-picks input:checked').count() === 13
      && (await p.evaluate(() => [...document.querySelectorAll('#game-picks input')].map(i => i.dataset.sec))).join() === KEYS.join(), 'play on: 13 games, all checked, keys in page order');
    ok((await names()).length === 13, 'every game is shown at first');
    for (const k of KEYS) if (!['gChess', 'gDots'].includes(k)) await sec(p, k, false);
    ok(!(await vis(p, '#play')), 'taking away the game on screen (낙서장) closes the window');
    ok((await names()).join() === '체스,땅따먹기' && await p.locator('#play-dots i').count() === 2, 'only 체스 and 땅따먹기 are left', (await names()).join());
    await fits(p, 'picked two games');
    ok(await txt(p, '#play-title') === '체스', 'on 체스');
    await sec(p, 'gChess', false);
    ok(!(await vis(p, '#play')) && await vis(p, '#btn-play'), 'taking away the game being played closes the window, the button stays');
    await p.click('#btn-play');
    ok(await txt(p, '#play-title') === '땅따먹기' && await p.locator('#play-dots i').count() === 1, 'the button opens the one that is left', await txt(p, '#play-title'));
    await sec(p, 'gDots', false);
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')) && await vis(p, '#album') && await vis(p, '#frames'), 'no game left: no window and no button, the album is untouched');
    await fits(p, 'no game left');
    await st(p, 'nophoto');
    ok(!(await vis(p, '#album')) && !(await vis(p, '#btn-play')), 'no game and no photo: no album box, no button');
    await st(p, 'nophoto', false);
    // 타이머를 빼면 가던 타이머도 멈춘다
    await sec(p, 'gTimer', true);
    ok((await names()).join() === '타이머' && await p.getAttribute('#btn-play', 'aria-label') === '뽑기와 타이머', 'back with only 타이머');
    await p.click('.timer-side [data-min="5"]');
    ok(await p.evaluate(() => /^0[45]:\d\d$/.test(document.querySelector('#timer-num').textContent)), 'timer started');
    await sec(p, 'gTimer', false);
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')), 'taking 타이머 away closes the window and the button goes');
    await sec(p, 'gTimer', true);
    ok(!(await vis(p, '#play')) && await txt(p, '#btn-play-time') === '', 'back again: closed, nothing running beside the button');
    await p.click('#btn-play');
    ok(await txt(p, '#timer-num') === '00:00' && await p.isDisabled('#timer-reset'), 'taking 타이머 away stops it', await txt(p, '#timer-num'));
    // 수업 시간에 숨기기와 함께: 뽑기·타이머 가운데 고른 것만 남고, 둘 다 뺐으면 수업 시간에는 단추가 없다
    for (const k of KEYS) await sec(p, k, true);
    await sec(p, 'gPick', false); await sec(p, 'playhide', true);
    await sim(p, 'class'); await p.click('#btn-show');
    ok((await names()).join() === '타이머', 'class with playhide: only 타이머 (뽑기 was taken away)', (await names()).join());
    await sec(p, 'gTimer', false);
    ok(!(await vis(p, '#play')) && !(await vis(p, '#btn-play')) && await vis(p, '#frames'), 'class with playhide, no tools picked: no button');
    await sim(p, 'break');
    ok(await vis(p, '#btn-play') && (await names()).length === 11, 'break: the other eleven games are back', (await names()).join());
    await sec(p, 'play', false);
    ok(!(await vis(p, '#game-picks')) && !(await vis(p, '#play')) && !(await vis(p, '#btn-play')), 'play off: the game row hides again');
    ok(errs.length === 0, 'picking games: no page errors', JSON.stringify(errs));
    await p.close();
  }

  // 실제 시각으로: 7교시 → 청소 → 종례 → 평소
  console.log('[real clock]');
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 16, 9, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show'), '16:09 hidden (7교시)');
    await p.clock.runFor(60000);
    ok(await vis(p, '#view-clean') && await txt(p, '#time') === '16:10', '16:10 clean', await txt(p, '#time'));
    await p.click('#btn-swap');
    ok(await vis(p, '#view-normal'), '16:10 swapped to normal');
    await p.clock.runFor(120000);
    ok(await vis(p, '#view-normal') && await txt(p, '#time') === '16:12', '16:12 still normal (swapped)');
    await p.clock.runFor(60000);
    ok(await vis(p, '#view-closing') && await txt(p, '#time') === '16:13', '16:13 closing (swap released)');
    await p.clock.runFor(16 * 60000);
    ok(await vis(p, '#view-closing') && await txt(p, '#time') === '16:29', '16:29 closing');
    await p.clock.runFor(60000);
    ok(await vis(p, '#view-normal') && !(await vis(p, '#btn-swap')) && await txt(p, '#time') === '16:30', '16:30 normal');
    ok(await txt(p, '#tt-title') === '내일 시간표' && await p.locator('#tt-box.next').count() === 1 && await p.locator('#tt li').count() === 7
      && await p.locator('#tt li.past, #tt li.now').count() === 0 && await txt(p, '#tt li:nth-child(1)') === '1교시 수학', 'after the last period: tomorrow timetable', await txt(p, '#tt-box'));
    await p.click('#btn-urgent');
    ok(await vis(p, '#banner'), 'banner shown');
    await p.clock.runFor(10000);
    ok(!(await vis(p, '#banner')), 'banner gone after 10 s');
    ok(errs.length === 0, 'no page errors', JSON.stringify(errs));
    await p.close();
  }
  // 모의고사 날을 실제 시각으로: 마지막 교시 → 평소 → 청소 → 종례 → 평소
  {
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 12, 30, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await st(p, 'mock');
    ok(await vis(p, '#view-mock') && await txt(p, '.mock-now') === '12:30 다음 3교시 영어 13:10에 시작, 40분 뒤', 'mock 12:30 lunch → next', await txt(p, '.mock-now'));
    ok(await p.locator('#mock-list li.past').count() === 2 && await p.locator('#mock-list li.now').count() === 0, 'mock lunch: two past rows');
    await p.clock.runFor((4 * 60 + 6) * 60000);
    {
      const q = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await q.clock.install({ time: new Date(2026, 11, 10, 10, 58, 47) });
      await q.goto(FILE); await q.evaluate(() => document.fonts.ready);
      await st(q, 'mock');
      const a = await txt(q, '#mock-clock');
      await q.clock.runFor(12000);
      const c = await txt(q, '#mock-clock');
      await q.clock.runFor(1000);
      const d = await txt(q, '#mock-clock');
      await q.clock.runFor(60000);
      ok(a === '10:58' && c === '10:58' && d === '10:59' && await txt(q, '#mock-clock') === '11:00', 'clock flips exactly on the minute', [a, c, d, await txt(q, '#mock-clock')].join());
      ok((await txt(q, '#mock-when')) === '12:10까지, 1시간 10분 남음', 'remaining time follows', await txt(q, '#mock-when'));
      await q.close();
    }
    ok(await txt(p, '.mock-now') === '16:36 지금 탐구 16:37까지, 1분 남음', 'mock 16:36 last minute', await txt(p, '.mock-now'));
    await p.clock.runFor(60000);
    ok(await vis(p, '#view-normal') && !(await vis(p, '#btn-swap')), 'mock 16:37 → normal');
    await p.clock.runFor(3 * 60000);
    ok(await vis(p, '#view-clean'), 'mock day 16:40 clean');
    await p.clock.runFor(3 * 60000);
    ok(await vis(p, '#view-closing'), 'mock day 16:43 closing');
    await p.clock.runFor(17 * 60000);
    ok(await vis(p, '#view-normal') && await txt(p, '#time') === '17:00', 'mock day 17:00 normal');
    ok(errs.length === 0, 'no page errors', JSON.stringify(errs));
    await p.close();
  }
  // 기념일 D-day: 두 주 안으로 다가온 가장 가까운 하나가 머리줄의 학교 D-day 사이에 날짜 차례로 끼어든다 (음력 명절도 센다)
  console.log('[anniversary d-days]');
  for (const [y, m, d, want, first] of [[2026, 11, 10, null], [2026, 11, 11, '크리스마스 D-14', false], [2026, 11, 25, '크리스마스 D-DAY', true], [2026, 11, 26, '새해 첫날 D-6'], [2027, 0, 1, '새해 첫날 D-DAY', true],
    [2027, 0, 23, null], [2027, 0, 24, '설날 D-14'], [2027, 1, 7, '설날 D-DAY', true], [2027, 1, 20, '삼일절 D-9'], [2027, 4, 1, '어린이날 D-4'], [2027, 4, 6, '어버이날 D-2', true], [2027, 4, 9, '부처님 오신 날 D-4'],
    [2027, 4, 14, '스승의 날 D-1', true], [2027, 5, 1, '현충일 D-5'], [2027, 6, 10, '제헌절 D-7'], [2027, 7, 3, '광복절 D-12'], [2027, 8, 10, '추석 D-5'], [2027, 9, 1, '개천절 D-2', true], [2027, 9, 5, '한글날 D-4'], [2027, 9, 20, '독도의 날 D-5']]) {
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(y, m, d, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    const got = await p.locator('#ddays .anniv').count() ? await txt(p, '#ddays .anniv') : null, all = await txt(p, '#ddays');
    ok(got === want && await p.locator('#ddays > span').count() === (want ? 3 : 2) && errs.length === 0, `${y}-${m + 1}-${d}: ${want || 'no anniversary within two weeks'}`, all);
    if (first !== undefined) ok((first ? all.startsWith(want) : !all.startsWith(want)) && /겨울방학 D-20$/.test(all), `${y}-${m + 1}-${d}: sorted by date among the school D-days`, all);
    if (want) await fits(p, `anniversary ${want}`);
    if (m === 11 && d === 25) { await sec(p, 'dday', false); ok(!(await vis(p, '#ddays')), 'the D-day switch turns the anniversary off too'); }
    await p.close();
  }
  // QR 공지: 주소가 든 공지는 주소 글자 대신 QR코드를 그린다. 누르면 크게, 5분 뒤 저절로 닫히고, 수업 중에는 함께 가린다
  console.log('[qr notices]');
  {
    const LINK = 'https://example.com/class-tshirt';
    let jsQR = null, PNG = null; // 있으면 화면을 찍어 실제로 읽어 본다 (npm i jsqr pngjs). 없으면 생김새만 본다
    try { jsQR = require('jsqr'); PNG = require('pngjs').PNG; } catch (_) { console.log('  (jsqr, pngjs 가 없어 QR코드를 읽어 보지는 않는다)'); }
    const read = async loc => { const png = PNG.sync.read(await loc.screenshot()); const got = jsQR(new Uint8ClampedArray(png.data), png.width, png.height); return got ? got.data : null; };
    const grid = loc => loc.evaluate(e => { // 그림에서 칸을 되읽는다
      const svg = e.querySelector('svg'), box = svg.getAttribute('viewBox').split(' ').map(Number), n = box[2] - 8;
      const g = Array.from({ length: n }, () => Array(n).fill(0));
      for (const m of svg.querySelector('path').getAttribute('d').matchAll(/M(\d+) (\d+)h(\d+)/g)) for (let i = 0; i < +m[3]; i++) g[+m[2]][+m[1] + i] = 1;
      return { g, quiet: -box[0], fill: svg.querySelector('path').getAttribute('fill') };
    });
    const eye = (g, x, y) => [0, 1, 2, 3, 4, 5, 6].every(i => [0, 1, 2, 3, 4, 5, 6].every(j => g[y + i][x + j] === (i === 0 || i === 6 || j === 0 || j === 6 || (i > 1 && i < 5 && j > 1 && j < 5) ? 1 : 0)));
    for (const width of [1920, 760, 390]) {
      const p = await b.newPage({ viewport: { width, height: 1200 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      const asked = []; p.on('request', r => asked.push(r.url()));
      await p.clock.install({ time: new Date(2026, 11, 14, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      const row = p.locator('#view-normal .rows li', { hasText: '반티 사이즈 조사' });
      ok(await p.locator('#view-normal .rows button.qr').count() === 0 && !(await vis(p, '#btn-qr')) && !(await vis(p, '#qr-big')), `${width}: no QR code without an address`);
      const before = { h: (await row.boundingBox()).height, zone: await p.locator('#more-box').getAttribute('class'), size: await p.locator('#more-rows li').first().evaluate(e => getComputedStyle(e).fontSize), text: await txt(p, '#view-normal .rows li >> nth=0') };
      await st(p, 'qr');
      const btn = row.locator('button.qr');
      ok(await p.locator('#view-normal .rows button.qr').count() === 1 && await btn.count() === 1, `${width}: a notice with an address gets one QR code`);
      const rowText = await txt(p, '#view-normal .rows li.has-qr');
      ok(/^반티 사이즈 조사 ?D-\d+ 학생회$/.test(rowText) && !/http|example/.test(await txt(p, '#col-main')), `${width}: the address itself is not written out`, rowText);
      const bb = await btn.boundingBox(), after = { h: (await row.boundingBox()).height, zone: await p.locator('#more-box').getAttribute('class'), size: await p.locator('#more-rows li').first().evaluate(e => getComputedStyle(e).fontSize), text: await txt(p, '#view-normal .rows li >> nth=0') };
      ok(Math.abs(bb.width - bb.height) < 1.5 && bb.width > 0, `${width}: the QR code is square`, JSON.stringify(bb));
      ok(Math.abs(after.h - before.h) < 1 && after.zone === before.zone && after.size === before.size && after.text === before.text, `${width}: the QR code fits in the line and does not shrink the other notices`, JSON.stringify([before, after]));
      ok(await btn.getAttribute('aria-label') === 'QR코드 크게 보기' && await btn.getAttribute('type') === 'button', `${width}: the QR code is a labelled button`);
      const { g, quiet, fill } = await grid(btn), n = g.length;
      ok(n === 29 && quiet === 4 && eye(g, 0, 0) && eye(g, n - 7, 0) && eye(g, 0, n - 7) && g[6].slice(8, n - 8).every((v, i) => v === (i + 1) % 2) && g[n - 8][8] === 1,
        `${width}: finder patterns, timing line, dark module and a four-module quiet zone`, `n=${n} quiet=${quiet}`);
      const light = await btn.evaluate(e => getComputedStyle(e).backgroundColor);
      ok(fill === '#16201c' && light === 'rgb(244, 241, 230)', `${width}: dark modules on a light ground in every theme`, `${fill} ${light}`);
      if (jsQR && width === 1920) ok(await read(btn) === LINK, `${width}: a camera reads the small QR code`, String(await read(btn)));
      ok(await vis(p, '#btn-qr') && await txt(p, '#btn-qr') === 'QR 크게', `${width}: a low button opens it large`);
      const low = await p.locator('#btn-qr').boundingBox(), board = await p.locator('.board').boundingBox();
      ok(low.y + low.height / 2 > board.y + board.height * .9, `${width}: that button sits in the bottom line`, JSON.stringify([low, board]));
      await fits(p, `qr notice ${width}`);
      if (width === 1920) await p.locator('.board').screenshot({ path: `${out}/w-qr.png` });

      // 크게 보기: QR코드를 누르거나 아래 단추로 연다
      await btn.click();
      const code = await p.locator('#qr-code').boundingBox();
      ok(await vis(p, '#qr-big') && await txt(p, '#qr-title') === '반티 사이즈 조사', `${width}: tapping the QR code shows it large with the notice text`, await txt(p, '#qr-title'));
      ok(Math.abs(code.width - code.height) < 1.5 && code.width > board.width * .3 && code.x >= board.x && code.y >= board.y && code.x + code.width <= board.x + board.width && code.y + code.height <= board.y + board.height,
        `${width}: the large code is a third of the board wide and inside it`, JSON.stringify([code, board]));
      ok(!(await vis(p, '#qr-prev')) && !(await vis(p, '#qr-next')) && !(await vis(p, '#qr-n')), `${width}: no paging for a single code`);
      if (jsQR) ok(await read(p.locator('#qr-code')) === LINK, `${width}: a camera reads the large QR code`);
      const close = await p.locator('#qr-close').boundingBox();
      ok(close.y > code.y + code.height && await txt(p, '#qr-close') === '닫기', `${width}: the close button is below the code`);
      if (width === 1920) await p.locator('.board').screenshot({ path: `${out}/w-qr-big.png` });
      await p.click('#qr-close');
      ok(!(await vis(p, '#qr-big')), `${width}: closes with the button`);
      await p.click('#btn-qr');
      ok(await vis(p, '#qr-big'), `${width}: opens from the low button`);
      await p.keyboard.press('Escape');
      ok(!(await vis(p, '#qr-big')), `${width}: closes with Escape`);
      await p.click('#btn-qr');
      await p.locator('#qr-big').click({ position: { x: 6, y: 6 } });
      ok(!(await vis(p, '#qr-big')), `${width}: closes when the dark surround is tapped`);
      await p.click('#btn-qr'); await p.locator('#qr-code').click();
      ok(await vis(p, '#qr-big'), `${width}: tapping the code itself keeps it open`);

      // 5분 동안 그대로 두면 저절로 닫힌다. 매 분 다시 그려도 그 전에는 닫히지 않는다
      await p.clock.runFor(4 * 60000);
      ok(await vis(p, '#qr-big') && await p.locator('#view-normal .rows button.qr').count() === 1, `${width}: still open after four minutes`);
      await p.clock.runFor(2 * 60000);
      ok(!(await vis(p, '#qr-big')) && await vis(p, '#btn-qr'), `${width}: closes by itself after five minutes`);

      // 수업 중에 가려 둔 동안에는 QR코드도 단추도 없다. 알림판을 다시 보면 단추만 돌아온다
      await p.click('#btn-qr');
      await sim(p, 'class');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#qr-big')) && !(await vis(p, '#btn-qr')), `${width}: hidden with the board in class`);
      await p.click('#btn-show');
      ok(await vis(p, '#widget') && await vis(p, '#btn-qr') && !(await vis(p, '#qr-big')), `${width}: showing the board brings the button back, not the large code`);
      await p.click('#btn-qr');
      ok(await vis(p, '#qr-big'), `${width}: can be opened during class once the board is shown`);
      // 크게 뜬 동안에는 어두운 바탕이 알림판을 덮어, 닫기 전에는 아래 단추가 눌리지 않는다
      ok(await p.evaluate(() => { const hide = document.querySelector('#btn-hide'); hide.scrollIntoView({ block: 'center' }); const r = hide.getBoundingClientRect(); return document.querySelector('#qr-big').contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), `${width}: the large code covers the board`);
      await p.click('#qr-close');
      await p.click('#btn-qr'); await p.click('#qr-close');
      await p.click('#btn-hide');
      ok(!(await vis(p, '#widget')) && !(await vis(p, '#qr-big')) && !(await vis(p, '#btn-qr')), `${width}: hiding the board again takes the button away`);

      // 종례 화면의 전달사항에도 같은 QR코드가 있다
      await sim(p, 'closing');
      ok(await vis(p, '#view-closing') && await p.locator('#closing-rows button.qr').count() === 1 && !/http|example/.test(await txt(p, '#closing-rows')), `${width}: closing view has the QR code too`);
      await fits(p, `qr closing ${width}`);
      await p.locator('#closing-rows button.qr').click();
      ok(await vis(p, '#qr-big') && await txt(p, '#qr-title') === '반티 사이즈 조사', `${width}: opens from the closing view`);

      // 공지가 내려가면 크게 보던 것도 닫힌다
      await st(p, 'qr', false);
      ok(!(await vis(p, '#qr-big')) && !(await vis(p, '#btn-qr')) && await p.locator('button.qr').count() === 0, `${width}: gone when the notice loses its address`);
      ok(errs.length === 0 && asked.every(u => !/^https?:/.test(u)), `${width}: no page errors, and the address is never requested`, JSON.stringify([errs, asked.filter(u => /^https?:/.test(u))]));
      await p.close();
    }
  }
  // 포스터: 그 공지 줄 끝에 작은 그림으로 붙고(공지 자리를 차지하지 않는다), 오른쪽 위 앨범 칸에 앨범 사진과 한 줄로 걸린다.
  // 작은 그림이나 걸린 포스터를 누르거나 아래 단추를 누르면 칠판 가득 본다
  console.log('[poster notices]');
  for (const width of [1920, 1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1300 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    const asked = []; p.on('request', r => asked.push(r.url()));
    await p.clock.install({ time: new Date(2026, 11, 14, 10, 36, 0) }); // 포스터가 걸리는 분 (세 분에 한 번은 앨범 사진 차례)
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await st(p, 'nobday'); // 공지 여섯 줄 아래에 방과후 휴강만 있는 날: 앨범 칸이 설 자리가 있다
    await st(p, 'notmr'); // 내일 공지 칸이 없는 날
    const SHAPES = [1200 / 1697, 1600 / 1200];
    // 공지 줄과 앨범 칸의 모양
    const geo = () => p.evaluate(() => {
      const R = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
      const lis = [...document.querySelectorAll('#view-normal .rows > li')], album = document.querySelector('#album'), meal = document.querySelector('#meal-box'), zone = document.querySelector('#more-box');
      const cs = getComputedStyle(album), ab = R(album);
      return {
        rows: lis.map(li => { const m = li.querySelector('.pmark'), i = m && m.querySelector('img'); return { li: R(li), mark: m && R(m), src: i && i.getAttribute('src'), loaded: !!i && i.complete && i.naturalWidth > 0, shape: i && i.naturalWidth / i.naturalHeight, n: m && m.dataset.poster }; }),
        zone: R(zone), album: album.getClientRects().length ? ab : null, meal: meal.getClientRects().length ? R(meal) : null,
        inner: { l: ab.l + parseFloat(cs.paddingLeft), r: ab.r - parseFloat(cs.paddingRight), t: ab.t + parseFloat(cs.paddingTop), b: ab.b - parseFloat(cs.paddingBottom) },
        frames: [...document.querySelectorAll('#frames > *')].map(f => { const i = f.querySelector('img'); return { box: R(f), sheet: f.classList.contains('sheet'), n: f.dataset.poster, src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0, img: R(i) }; }),
        shown: !document.querySelector('#frames').hidden,
      };
    });
    const g0 = await geo();
    ok(g0.rows.every(r => !r.mark) && !(await vis(p, '#btn-poster')) && g0.frames.length === 1 && !g0.frames[0].sheet && await p.locator('#view-normal .rows li.has-pic').count() === 0, `${width}: no poster: no small pictures, only the photo in the album box`, JSON.stringify(g0.frames));
    await st(p, 'poster');
    let g = await geo();
    const marks = g.rows.filter(r => r.mark);
    // 작은 그림: 그 공지 줄의 오른쪽 끝에, 줄 높이 안에. 줄의 높이도 공지 판의 너비도 그대로다
    ok(marks.length === 2 && marks.every(r => r.loaded && r.mark.t >= r.li.t - 1 && r.mark.b <= r.li.b + 1 && r.mark.r <= r.li.r + 1 && r.mark.l > r.li.l + r.li.w * .5 && r.mark.h > 8 && r.mark.w > 5), `${width}: each poster notice carries a small picture at the end of its line`, JSON.stringify(marks));
    // 작은 그림을 잠깐 숨겨 보아도 줄 높이가 같다(그림이 줄을 키우지 않는다)
    const bare = await p.evaluate(() => { const ms = [...document.querySelectorAll('#view-normal .rows .pmark')]; ms.forEach(m => { m.style.display = 'none'; }); const h = [...document.querySelectorAll('#view-normal .rows > li')].map(li => li.getBoundingClientRect().height); ms.forEach(m => { m.style.display = ''; }); return h; });
    ok(g.rows.every((r, i) => !i || r.li.t >= g.rows[i - 1].li.b - 1) && g.rows.every((r, i) => Math.abs(r.li.h - bare[i]) < 1.5) && Math.abs(g.zone.w - g0.zone.w) < 1,
      `${width}: the lines keep their height and the notice panel its width`, JSON.stringify([g.rows.map(r => r.li.h), bare, g.zone.w, g0.zone.w]));
    ok(marks.every(r => { const k = r.mark.w / r.mark.h; return k > .55 && k < 1.75; }) && marks[0].src !== marks[1].src, `${width}: the small pictures are near the posters' own shapes`, JSON.stringify(marks.map(r => r.mark.w / r.mark.h)));
    // 앨범 칸: 포스터 두 장이 같은 높이로 한 줄에, 제 모양대로. 급식은 그 아래
    const sheets = g.frames.filter(f => f.sheet);
    ok(g.shown && sheets.length === 2 && sheets.map(f => f.n).join() === '0,1' && sheets.every(f => f.loaded && SHAPES.some(k => Math.abs(f.box.w / f.box.h - k) < .03)), `${width}: both posters hang in the album box at their own shapes`, JSON.stringify(g.frames));
    ok(g.frames.every(f => Math.abs(f.box.h - g.frames[0].box.h) < 1 && f.box.l >= g.inner.l - 1 && f.box.r <= g.inner.r + 1 && f.box.t >= g.inner.t - 1 && f.box.b <= g.inner.b + 1) && g.frames.every((f, i) => !i || f.box.l >= g.frames[i - 1].box.r),
      `${width}: one row, one height, inside the box, side by side`, JSON.stringify([g.frames.map(f => f.box), g.inner]));
    ok(sheets.every((f, i) => f.src === marks[i].src), `${width}: the hung posters are the ones marked in the notices, in order`);
    ok(g.album && g.meal && g.meal.t >= g.album.b - 1 && Math.abs(g.album.l - g.meal.l) < 2, `${width}: the meal panel sits below the album box`, JSON.stringify([g.album, g.meal]));
    ok(await p.evaluate(() => document.querySelector('#col-main').contains(document.querySelector('#ac-box'))), `${width}: 방과후 휴강 goes under the notices while the album box is up`);
    ok(await vis(p, '#btn-poster') && await txt(p, '#btn-poster') === '포스터 크게', `${width}: a low button opens posters large`);
    const low = await p.locator('#btn-poster').boundingBox(), board = await p.locator('.board').boundingBox();
    ok(low.y + low.height / 2 > board.y + board.height * .9, `${width}: that button sits in the bottom line`);
    await fits(p, `poster ${width}`);
    if (width === 1920) await p.locator('.board').screenshot({ path: `${out}/w-poster.png` });
    // 크게 보기: 공지 줄의 작은 그림을 누르면 그 포스터가 뜬다
    const big = () => p.evaluate(() => ({ src: document.querySelector('#poster-big-img').getAttribute('src'), n: document.querySelector('#poster-n').textContent, alt: document.querySelector('#poster-big-img').alt }));
    await p.locator('#view-normal .rows .pmark').nth(1).click();
    let k = await big();
    ok(await vis(p, '#poster-big') && k.src === marks[1].src && k.n === '2 / 2' && k.alt.length > 2 && await vis(p, '#poster-prev') && await vis(p, '#poster-next'), `${width}: tapping a small picture shows that poster large, with paging`, JSON.stringify(k));
    const pb = await p.locator('#poster-big').boundingBox(), shown = await p.locator('#poster-big-img').evaluate(e => { const r = e.getBoundingClientRect(), k = Math.min(r.width / e.naturalWidth, r.height / e.naturalHeight); return { w: e.naturalWidth * k, h: e.naturalHeight * k, r }; });
    const inside = await p.locator('.board').evaluate(e => ({ width: e.clientWidth, height: e.clientHeight })); // 칠판 테두리 안쪽
    ok(Math.abs(pb.width - inside.width) < 2 && Math.abs(pb.height - inside.height) < 2 && (shown.h > inside.height * .7 || shown.w > inside.width * .9), `${width}: the large poster fills the board`, JSON.stringify([pb, inside, shown]));
    const close = await p.locator('#poster-close').boundingBox();
    ok(close.y > pb.y + pb.height * .85 && await txt(p, '#poster-close') === '닫기', `${width}: the close button is at the bottom`, JSON.stringify(close));
    if (width === 1920) await p.locator('.board').screenshot({ path: `${out}/w-poster-big.png` });
    await p.click('#poster-prev');
    const k2 = await big();
    ok(k2.src === marks[0].src && k2.n === '1 / 2', `${width}: ‹ shows the other poster`, JSON.stringify([k.n, k2.n]));
    await p.click('#poster-next');
    ok((await big()).src === k.src, `${width}: › goes back`);
    await p.keyboard.press('Escape');
    ok(!(await vis(p, '#poster-big')), `${width}: closes with Escape`);
    // 걸린 포스터를 눌러도, 아래 단추를 눌러도 뜬다
    await p.locator('#frames .sheet').nth(1).click();
    ok(await vis(p, '#poster-big') && (await big()).src === marks[1].src, `${width}: tapping a hung poster shows that one large`);
    await p.locator('#poster-big-img').click();
    ok(!(await vis(p, '#poster-big')), `${width}: tapping the picture closes it`);
    await p.click('#btn-poster');
    ok(await vis(p, '#poster-big') && (await big()).src === marks[0].src, `${width}: the low button opens the first hung poster`);
    await p.click('#poster-close');
    ok(!(await vis(p, '#poster-big')), `${width}: 닫기 closes it`);
    // 세 분을 지켜본다: 포스터가 걸린 분이 있고, 앨범 사진이 걸리는 분도 있다(사진이 함께 들어갈 자리가 없으면 3분에 한 번 사진 차례). 작은 그림과 단추는 내내 그대로다
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const m = await geo();
      seen.push(m.frames.map(f => f.sheet ? 'P' : 'A').join(''));
      ok(m.shown && m.frames.length > 0 && m.frames.every(f => f.loaded) && m.rows.filter(r => r.mark).length === 2 && await vis(p, '#btn-poster'), `${width}: minute ${i}: something hangs, the small pictures and the button stay`, seen[i]);
      await fits(p, `poster minute ${i} ${width}`);
      if (!m.frames.some(f => f.sheet)) { await p.click('#btn-poster'); ok((await big()).src === marks[0].src, `${width}: photo's turn: the low button still opens the first poster`); await p.keyboard.press('Escape'); }
      await p.clock.runFor(60000);
    }
    ok(seen.some(v => v.includes('P')) && seen.some(v => v.includes('A')), `${width}: over three minutes both the posters and the album photo get shown`, seen.join(' '));
    // QR코드와 포스터는 하나만 크게
    await st(p, 'qr');
    await p.click('#btn-qr');
    // 크게 띄운 것은 아래 줄까지 덮는다(닫아야 다른 단추가 눌린다). 그래도 둘이 함께 뜨는 일은 없어야 하므로 단추의 동작을 직접 부른다
    const covered = await p.evaluate(() => { const r = document.getElementById('btn-poster').getBoundingClientRect(); return document.getElementById('qr-big').contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)); });
    ok(covered, `${width}: the large QR code covers the bottom line as well`);
    const tap = id => p.evaluate(id => document.getElementById(id).click(), id);
    await tap('btn-poster');
    ok(await vis(p, '#poster-big') && !(await vis(p, '#qr-big')), `${width}: opening a poster closes the large QR code`);
    await tap('btn-qr');
    ok(await vis(p, '#qr-big') && !(await vis(p, '#poster-big')), `${width}: and the other way round`);
    await p.click('#qr-close');
    // QR 단추가 있는 줄에도 작은 그림은 줄 안에 붙는다
    { const m = await geo(); ok(m.rows.filter(r => r.mark).every(r => r.mark.t >= r.li.t - 1 && r.mark.b <= r.li.b + 1 && r.mark.r <= r.li.r + 1), `${width}: with QR notices too, the small pictures stay inside their lines`); await fits(p, `poster with qr ${width}`); }
    await st(p, 'qr', false);
    // 미니 게임 창이 떠 있어도 포스터는 그 위에 가득 뜬다
    await sec(p, 'play', true); await p.click('#btn-play'); await tap('btn-poster');
    ok(await vis(p, '#poster-big') && await p.evaluate(() => { const b = document.querySelector('#poster-big').getBoundingClientRect(); return document.querySelector('#poster-big').contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height * .3)); }), `${width}: a large poster covers the mini game window`);
    await p.keyboard.press('Escape');
    ok(!(await vis(p, '#poster-big')), `${width}: Escape closes the poster first`);
    if (await vis(p, '#play')) await p.click('#play-close');
    await sec(p, 'play', false);
    // 5분 동안 그대로 두면 저절로 닫힌다
    await p.click('#btn-poster');
    await p.clock.runFor(6 * 60000);
    ok(!(await vis(p, '#poster-big')) && await vis(p, '#btn-poster'), `${width}: closes by itself after five minutes`);
    // 수업 중에 가려 둔 동안에는 포스터도 단추도 없다
    await p.click('#btn-poster');
    await sim(p, 'class');
    ok(!(await vis(p, '#widget')) && !(await vis(p, '#poster-big')) && !(await vis(p, '#btn-poster')), `${width}: hidden with the board in class`);
    await p.click('#btn-show');
    ok(await p.locator('#view-normal .rows .pmark:visible').count() === 2 && await vis(p, '#btn-poster') && !(await vis(p, '#poster-big')), `${width}: showing the board brings the small pictures back, not the large view`);
    await sim(p, 'break');
    // 사진이 없는 반: 포스터만 걸린다. 사진 칸을 끈 반도 포스터는 걸린다
    await st(p, 'nophoto');
    { const m = await geo(); ok(m.shown && m.frames.length === 2 && m.frames.every(f => f.sheet), `${width}: no album photo: the posters hang every minute`, JSON.stringify(m.frames.map(f => f.sheet))); await fits(p, `poster without photo ${width}`); }
    await st(p, 'nophoto', false);
    // 공지가 많아 앨범 칸이 설 자리가 없는 날(공지 여섯 줄 아래에 방과후 휴강과 생일): 앨범 칸은 접히고, 작은 그림과 아래 단추로 본다
    await st(p, 'nobday', false);
    { const m = await geo(); ok(!m.album && m.rows.filter(r => r.mark && r.loaded).length === 2 && await vis(p, '#btn-poster') && await p.evaluate(() => document.querySelector('#col-side').contains(document.querySelector('#bday-box')) && document.querySelector('#col-side').contains(document.querySelector('#ac-box'))),
      `${width}: a full day: the album box folds, the small pictures and the button stay`, JSON.stringify(m.album)); }
    await fits(p, `poster on a full day ${width}`);
    await p.locator('#view-normal .rows .pmark').first().click();
    ok(await vis(p, '#poster-big') && (await big()).src === marks[0].src, `${width}: full day: a small picture still opens its poster`);
    await p.keyboard.press('Escape');
    await p.click('#btn-poster');
    ok(await vis(p, '#poster-big') && (await big()).src === marks[0].src, `${width}: full day: the low button opens the first poster`);
    await p.keyboard.press('Escape');
    if (width === 1920) await p.locator('.board').screenshot({ path: `${out}/w-poster-full-day.png` });
    // 포스터 공지가 내려가면 작은 그림도 걸린 것도 사라지고 앨범 사진만 남는다
    await st(p, 'poster', false);
    g = await geo();
    ok(g.rows.every(r => !r.mark) && !(await vis(p, '#btn-poster')) && g.frames.length === 1 && !g.frames[0].sheet, `${width}: gone with the notice, the album photo alone again`, JSON.stringify(g.frames));
    await fits(p, `poster gone ${width}`);
    ok(errs.length === 0 && asked.every(u => !/^https?:/.test(u)), `${width}: no page errors, nothing fetched`, JSON.stringify([errs, asked.filter(u => /^https?:/.test(u))]));
    await p.close();
  }
  // 공지 글자 크기: 가운데 단계(2.6)에서 시작하고, 공지 사이에는 가는 줄이 있다. 맨 아래 "설정"을 누르면 그 위에 조절 칸이 뜨고(5단계),
  // 고른 단계는 이 칠판에 남는다. 다 들어가지 않으면 글자가 조금씩 줄고, 앨범 칸이 있을 때는 한 단계까지만 줄인 뒤 앨범 칸을 접는다
  console.log('[notice text size]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await st(p, 'notmr'); // 공지 적은 날: 오늘 공지 두 줄, 공지 한 줄과 앨범 칸
    const N = () => p.evaluate(() => {
      const q = s => document.querySelector(s), B = q('.board').getBoundingClientRect(), u = q('.board').clientWidth / 100;
      const zs = ['today-box', 'next-box', 'more-box'].map(id => document.getElementById(id)).filter(e => !e.hidden), lis = zs.flatMap(z => [...z.querySelectorAll('.rows li')]);
      const pop = q('#set-pop'), R = e => e.getBoundingClientRect(), btn = q('#btn-settings');
      return { size: +(parseFloat(getComputedStyle(lis[0]).fontSize) / u).toFixed(2), fits: zs.every(z => z.scrollHeight <= z.clientHeight + 1), snug: zs.some(z => z.classList.contains('snug')), album: !q('#album').hidden,
        lines: zs.map(z => [...z.querySelectorAll('.rows li')].map(li => parseFloat(getComputedStyle(li).borderTopWidth) >= 1).join()).join('|'), rows: lis.length,
        pop: !pop.hidden, open: btn.getAttribute('aria-expanded'), on: [...document.querySelectorAll('#size-pips i')].map(i => i.classList.contains('on') ? 1 : 0).join(''),
        down: q('#size-down').disabled, up: q('#size-up').disabled, app: q('#btn-app-settings').getClientRects().length > 0, say: q('#size-say').textContent,
        above: pop.hidden || (R(pop).bottom <= R(btn).top + 1 && R(pop).left >= B.left && R(pop).right <= B.right && R(pop).top > B.top + B.height * .6),
        low: R(btn).top > B.top + B.height * .9 && R(btn).left < B.left + B.width * .2, saved: localStorage.getItem('classboard.view') };
    });
    let n = await N();
    ok(n.size === 2.6 && n.fits && n.album && n.rows === 3 && n.lines === 'false,true|false', `[${width}] notices start at the middle size with a thin line between them (none above the first in each panel)`, JSON.stringify(n));
    ok(!n.pop && n.open === 'false' && n.low && n.saved === null, `[${width}] the settings button sits at the bottom left, nothing open, nothing stored`, JSON.stringify(n));
    await p.click('#btn-settings');
    n = await N();
    ok(n.pop && n.open === 'true' && n.above && n.on === '00100' && !n.down && !n.up && !n.app && /3단계/.test(n.say), `[${width}] settings opens the size steps just above the button: five steps, the middle one lit, no app-settings button in the example`, JSON.stringify(n));
    await fits(p, `size steps open ${width}`);
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/size-open.png` });
    // 크게 한 번: 앨범 칸이 있는 예시에서는 한 단계까지만 줄여 넣는다(2.9 → 2.70). 고른 단계는 저장된다
    await p.click('#size-up');
    n = await N();
    ok(n.on === '00010' && n.size > 2.6 && n.size <= 2.9 && n.fits && (n.album || width < 1000) && n.saved === '{"notice":3}' && n.pop, `[${width}] one step larger: bigger text, the album box stays (on a narrow screen it may fold), the choice is stored`, JSON.stringify(n));
    // 크게 한 번 더: 가장 큰 단계. 고른 크기 그대로 보인다(자리가 모자라면 앨범 칸을 접는다)
    await p.click('#size-up');
    n = await N();
    ok(n.on === '00001' && n.size === 3.2 && n.fits && n.up && !n.down && n.saved === '{"notice":4}', `[${width}] the largest step keeps the chosen size`, JSON.stringify(n));
    await fits(p, `largest notices ${width}`);
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/size-largest.png` });
    ok(!(await p.locator('#size-up').isEnabled()), `[${width}] no step past the largest`);
    for (let i = 0; i < 4; i++) await p.click('#size-down');
    n = await N();
    ok(n.on === '10000' && n.size === 2 && n.fits && n.album && !n.snug && n.down && !n.up && n.saved === '{"notice":0}', `[${width}] the smallest step: 2.0, the album box is back`, JSON.stringify(n));
    await fits(p, `smallest notices ${width}`);
    // 누를 때마다 닫히는 때를 다시 센다: 마지막으로 누르고 8초 뒤에 닫힌다
    await p.clock.fastForward(5000);
    await p.click('#size-up');
    await p.clock.fastForward(5000);
    ok((await N()).pop, `[${width}] pressing a step keeps the steps open`);
    await p.clock.fastForward(3500);
    n = await N();
    ok(!n.pop && n.open === 'false' && n.say === '', `[${width}] left alone for 8 seconds, the steps close`, JSON.stringify(n));
    // 바깥을 누르거나 Esc, 단추를 다시 눌러도 닫힌다
    await p.click('#btn-settings');
    await p.locator('.zone-notice .zone-title').click();
    ok(!(await N()).pop, `[${width}] a tap outside closes the steps`);
    await p.click('#btn-settings');
    await p.keyboard.press('Escape');
    ok(!(await N()).pop, `[${width}] Escape closes the steps`);
    await p.click('#btn-settings');
    await p.click('#btn-settings');
    ok(!(await N()).pop, `[${width}] the button itself closes them again`);
    // 다시 열어도 고른 단계가 남아 있다 (이 칠판에만)
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await st(p, 'notmr');
    n = await N();
    ok(n.size === 2.3 && n.saved === '{"notice":1}' && !n.pop, `[${width}] the chosen step survives a reload`, JSON.stringify(n));
    await p.click('#btn-settings');
    ok((await N()).on === '01000', `[${width}] and the steps show it`);
    await p.click('#size-up');
    await p.locator('.zone-notice .zone-title').click();
    n = await N();
    ok(n.size === 2.6 && n.saved === '{"notice":2}', `[${width}] back to the middle step`, JSON.stringify(n));
    // 공지가 다섯(QR·포스터 공지): 앨범 칸을 접고 가운데 크기 그대로. 줄 끝의 QR코드와 작은 그림은 줄 안에 있다
    await st(p, 'qr'); await st(p, 'poster');
    n = await N();
    const inRow = await p.evaluate(() => [...document.querySelectorAll('#view-normal .rows .qr, #view-normal .rows .pmark')].filter(m => m.getClientRects().length).map(m => { const a = m.getBoundingClientRect(), l = m.closest('li').getBoundingClientRect(); return a.top >= l.top - 1 && a.bottom <= l.bottom + 1 ? '' : `${m.className}:${Math.round(a.top)}-${Math.round(a.bottom)} in ${Math.round(l.top)}-${Math.round(l.bottom)}`; }).filter(Boolean).join() || true);
    ok(n.rows === 5 && n.size === 2.6 && n.fits && !n.album && inRow === true, `[${width}] five notices: the album box folds, the text keeps its size, marks stay inside their rows`, JSON.stringify([n, inRow]));
    await fits(p, `five notices ${width}`);
    // 종례 화면의 전달사항은 같은 단계에서 조금 더 크다(1.12배)
    await p.clock.setFixedTime(new Date(2026, 11, 10, 16, 20, 0)); await sim(p, 'closing');
    const closing = await p.evaluate(() => { const u = document.querySelector('.board').clientWidth / 100, z = document.querySelector('.closing-main'); return { shown: !document.getElementById('view-closing').hidden, size: +(parseFloat(getComputedStyle(z.querySelector('.rows li')).fontSize) / u).toFixed(2), fits: z.scrollHeight <= z.clientHeight + 1 }; });
    ok(closing.shown && closing.size > 2.65 && closing.size <= 2.92 && closing.fits, `[${width}] closing view: the same step, a little larger (it gives a little back when the tomorrow panel sits beside it)`, JSON.stringify(closing));
    await fits(p, `closing notices ${width}`);
    // 수업 중 가려진 동안에도 설정 단추는 남는다
    await sim(p, 'class');
    ok(await vis(p, '#btn-settings') && !(await vis(p, '#widget')), `[${width}] the settings button stays while the board is covered`);
    ok(errs.length === 0, `[${width}] no page errors`, JSON.stringify(errs));
    await p.close();
  }
  // 급식: 한 끼씩 보이고(오전에는 점심, 점심이 지나면 저녁) 옆으로 넘긴다. 내일 급식까지 이어지고, 내일로 가면 오늘 단추가 생기며,
  // 1분 동안 건드리지 않으면 지금 끼니로 돌아온다. 넘겨도 판의 높이는 그대로다
  console.log('[meal slides]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    const M = () => p.evaluate(() => {
      const on = document.querySelector('.meal-slide.on'), q = s => document.querySelector(s), nav = s => q(s).hidden ? 'none' : q(s).disabled ? 'off' : 'on';
      return { title: q('#meal-title').textContent, n: document.querySelectorAll('.meal-slide').length, seen: [...document.querySelectorAll('.meal-slide')].filter(e => getComputedStyle(e).visibility === 'visible').length,
        tags: on ? [...on.querySelectorAll('.meal-tag')].map(e => e.textContent).join() : '', hearts: on ? on.querySelectorAll('.heart').length : -1, text: on ? [...on.querySelectorAll('p')].map(e => e.textContent).join(' / ') : '',
        today: !q('#meal-today').hidden, prev: nav('#meal-prev'), next: nav('#meal-next'), h: q('#meal-box').getBoundingClientRect().height, cal: q('.board').classList.contains('on-cal') };
    });
    const box = s => p.locator(s).boundingBox();
    // 넘길 때 새 장이 0.2초 동안 옆에서 들어온다. 그 움직임이 끝난 뒤에 잰다
    const mfits = async n => { await p.evaluate(() => Promise.all([...document.querySelectorAll('.meal-slide')].flatMap(e => e.getAnimations()).map(a => a.finished))); await fits(p, n); };
    const swipe = async dx => { const r = await box('#meal-list'), x = r.x + r.width / 2, y = r.y + r.height * .7; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y, { steps: 3 }); await p.mouse.move(x + dx, y, { steps: 3 }); await p.mouse.up(); };
    const far = (await box('.board')).width * .08;
    let m = await M();
    const h0 = m.h, lunch = m.text, same = v => Math.abs(v - h0) < 1;
    ok(m.title === '오늘의 급식메뉴' && m.n === 4 && m.seen === 1 && m.tags === '점심' && m.hearts === 1 && !m.today && m.prev === 'off' && m.next === 'on' && lunch.includes(', ') && !lunch.includes(' / '),
      `[${width}] morning: today's lunch alone, more to the right`, JSON.stringify(m));
    // ‹ › 는 제목 양옆에, 제목과 같은 줄에
    const [pv, nx, tt, mb] = [await box('#meal-prev'), await box('#meal-next'), await box('#meal-title'), await box('#meal-box')];
    ok(pv.x + pv.width <= tt.x + 1 && nx.x >= tt.x + tt.width - 1 && Math.abs((nx.y + nx.height / 2) - (tt.y + tt.height / 2)) < tt.height / 2 && pv.x >= mb.x && nx.x + nx.width <= mb.x + mb.width,
      `[${width}] ‹ › sit either side of the title, inside the panel`, JSON.stringify([pv, tt, nx]));
    ok(nx.width >= (await box('.board')).width * .017, `[${width}] the page buttons are big enough to tap`, String(nx.width));
    await mfits('meal: lunch');
    await p.click('#meal-next');
    m = await M();
    ok(m.title === '오늘의 급식메뉴' && m.tags === '저녁' && m.hearts === 1 && m.text !== lunch && !m.today && m.prev === 'on' && m.next === 'on' && m.seen === 1 && same(m.h), `[${width}] › → tonight's dinner; the panel keeps its height`, JSON.stringify(m));
    await mfits('meal: dinner');
    await swipe(-far);
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '점심' && m.hearts === 0 && m.today && !m.cal && same(m.h), `[${width}] swipe left → tomorrow's lunch: an 오늘 button, no heart, and the calendar stays shut`, JSON.stringify(m));
    const td = await box('#meal-today');
    ok(td.x >= mb.x && td.x + td.width <= mb.x + mb.width && td.y >= mb.y && td.y + td.height <= mb.y + mb.height, `[${width}] 오늘 sits inside the meal panel`, JSON.stringify([td, mb]));
    await mfits('meal: tomorrow');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-meal-tomorrow.png` });
    await p.click('#meal-next');
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '저녁' && m.next === 'off' && m.today, `[${width}] the last page is tomorrow's dinner`, JSON.stringify(m));
    await swipe(-far);
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '저녁' && !m.cal, `[${width}] swiping past the end stays there (and still does not open the calendar)`);
    await swipe(far);
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '점심', `[${width}] swipe right → one back`);
    await p.click('#meal-today');
    m = await M();
    ok(m.title === '오늘의 급식메뉴' && m.tags === '점심' && !m.today && m.prev === 'off' && m.text === lunch, `[${width}] 오늘 → back to the meal of the hour`, JSON.stringify(m));
    // 1분 동안 건드리지 않으면 돌아온다. 판을 건드리면 1분을 다시 센다
    await p.click('#meal-next'); await p.click('#meal-next');
    await p.clock.runFor(40000);
    ok((await M()).title === '내일의 급식메뉴', `[${width}] 40 seconds later: still on tomorrow`);
    await p.mouse.click(tt.x + tt.width / 2, tt.y + tt.height / 2);
    await p.clock.runFor(40000);
    ok((await M()).title === '내일의 급식메뉴', `[${width}] touching the panel starts the minute again`);
    await st(p, 'noac'); await st(p, 'noac', false);
    ok((await M()).title === '내일의 급식메뉴', `[${width}] a redraw keeps the page it was turned to`);
    await p.clock.runFor(25000);
    m = await M();
    ok(m.title === '오늘의 급식메뉴' && m.tags === '점심' && !m.today, `[${width}] a minute untouched → back by itself`, JSON.stringify(m));
    // 하트는 넘겼다 와도 남는다
    await p.click('#heart-lunch');
    await p.click('#meal-next'); await p.click('#meal-prev');
    ok(await p.evaluate(() => document.querySelector('#heart-lunch b').textContent) === '1' && (await M()).tags === '점심', `[${width}] the heart count stays after turning away and back`);
    // 방과 후: 저녁이 먼저. 넘기면 내일 점심, 앞으로 넘기면 오늘 점심도 아직 볼 수 있다
    await sim(p, 'after');
    m = await M();
    ok(m.title === '오늘의 급식메뉴' && m.tags === '저녁' && !m.today && m.prev === 'on' && m.next === 'on' && same(m.h), `[${width}] after lunch: dinner comes first`, JSON.stringify(m));
    await p.click('#meal-next');
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '점심' && m.today, `[${width}] after lunch: › → tomorrow's lunch`, JSON.stringify(m));
    await p.click('#meal-today');
    ok((await M()).tags === '저녁' && (await M()).title === '오늘의 급식메뉴', `[${width}] after lunch: 오늘 → dinner again`);
    await p.click('#meal-prev');
    m = await M();
    ok(m.title === '오늘의 급식메뉴' && m.tags === '점심' && m.prev === 'off' && !m.today, `[${width}] after lunch: ‹ → today's lunch can still be seen`, JSON.stringify(m));
    await p.clock.runFor(61000);
    ok((await M()).tags === '저녁', `[${width}] …and it goes back to dinner after a minute`);
    await mfits('meal: after school');
    // 점심·저녁 함께 보기(on.mealboth): 하루가 한 장
    await sec(p, 'mealboth', true);
    m = await M();
    const hb = m.h;
    ok(m.n === 2 && m.tags === '점심,저녁' && m.hearts === 2 && m.title === '오늘의 급식메뉴' && m.prev === 'off' && m.next === 'on' && !m.today, `[${width}] both together: one page a day`, JSON.stringify(m));
    await p.click('#meal-next');
    m = await M();
    ok(m.title === '내일의 급식메뉴' && m.tags === '점심,저녁' && m.hearts === 0 && m.today && Math.abs(m.h - hb) < 1, `[${width}] both together: tomorrow's page, same height`, JSON.stringify(m));
    await mfits('meal: both, tomorrow');
    await p.click('#meal-today');
    await sec(p, 'mealboth', false);
    ok((await M()).n === 4 && (await M()).tags === '저녁', `[${width}] back to one at a time`);
    // 급식 칸을 끈 반에는 판이 없다
    await sec(p, 'meal', false);
    ok(!(await vis(p, '#meal-box')), `[${width}] meal section off: no panel`);
    await sec(p, 'meal', true);
    ok(await vis(p, '#meal-box'), `[${width}] meal section on again`);
    // 급식 판 밖에서 밀면 달력이 열린다(급식 판에서 민 것만 급식이 받는다)
    { const z = await box('#view-normal .zone-notice'), x = z.x + z.width * .7, y = z.y + z.height * .5; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - far * 2, y, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(450); }
    ok((await M()).cal, `[${width}] a swipe outside the meal panel still opens the calendar`);
    ok(errs.length === 0, `[${width}] meal slides: no page errors`, JSON.stringify(errs));
    await p.close();
  }
  // 시간표: 칸을 옆으로 밀어 다음 등교일 시간표를 넘겨 본다(단추는 없다. 달력은 열리지 않는다).
  // 1분 동안 시간표 칸을 건드리지 않으면 먼저 보이는 장(마지막 교시 전에는 오늘, 뒤에는 다음 등교일)으로 돌아온다. 넘겨도 칸은 제자리다
  console.log('[cover art]');
  {
    // 가림판 그림(#cover-art): 수업 중 알림판을 가려 둔 동안 칠판 한 장을 그 테마의 물건으로 채운다. 누르기를 가로채지 않는다.
    // 몇몇 테마만 작은 조각 몇 개가 아주 천천히 움직인다(.cv-move: 별, 오늘 문의 빛, 조명, 풍선, 꽃잎, 구름, 등대 불빛, 눈송이, 물결과 물방울, 튜브와 오리). transform·opacity 만 바꾼다.
    // 가운데 그림(data-main)은 "알림판 보기"·앱 줄과 겹치지 않고, 큰 타이머가 뜨면 그 숫자를 피해 위아래 가운데 넓은 쪽으로 옮겨 간다. 흩어 그린 것(data-scatter)은 타이머 자리를 비운다.
    // 수능 응원·시험기간·단풍은 제 그림이 따로 있어서 이 층을 쓰지 않는다
    const COVERED = { chalk: '[data-now]', night: '[data-sky]', jogakbo: '[data-patches]', grid: '[data-axes]', sticker: '[data-sheet]', crayon: '[data-scene]', catbox: '[data-box]', haneul: '[data-sunpath]', pixel: '[data-quest]', xmas: '[data-advent]', newyear: '[data-yut]',
      grad: '[data-diploma]', fest: '[data-stage]', festday: '[data-bunting]', sprout: '[data-growth]', blossom: '[data-bough]', thanks: '[data-envelope]', memorial: '[data-wall]', liberty: '[data-taegeuk]',
      hangawi: '[data-moon]', hangul: '[data-chart]', dokdo: '[data-isles]', snow: '[data-flakes]', rain: '[data-drops]', summer: '[data-tube]' };
    const OWN = ['maple', 'suneung', 'exam'];
    // 움직이는 조각의 수(12월 10일: 겨울 별자리의 별 일곱, 대림절 달력의 오늘 문 하나). 여기에 없는 테마는 움직이지 않는다
    const MOVES = { night: 7, catbox: 2, haneul: 4, xmas: 1, fest: 4, festday: 2, blossom: 7, hangawi: 2, dokdo: 1, snow: 12, rain: 7, summer: 3 };
    // 움직임을 줄이라고 한 기기에서 그대로 보이는 조각(별, 풍선, 구름, 튜브와 오리). 떨어지거나 깜빡이는 조각은 숨는다
    const STILL = { night: 7, catbox: 2, haneul: 3, xmas: 0, fest: 0, festday: 2, blossom: 0, hangawi: 2, dokdo: 0, snow: 0, rain: 0, summer: 2 };
    const look = (p, sel) => p.evaluate(sel => {
      const B = document.querySelector('.board'), C = document.querySelector('#cover-art'), svg = C.firstElementChild, W = document.querySelector('#widget');
      const seen = e => e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0, R = e => e.getBoundingClientRect();
      const x0 = R(B).left + B.clientLeft, y0 = R(B).top + B.clientTop, cr = R(C), u = B.clientWidth / 100;
      const timer = document.querySelector('#cover-timer'), range = document.createRange();
      let digits = null;
      if (seen(timer)) { range.selectNodeContents(timer); digits = range.getBoundingClientRect(); }
      const keep = [document.querySelector('#btn-show'), document.querySelector('#dock'), document.querySelector('#btn-settings'), document.querySelector('#home-label')].filter(seen).map(R);
      const hit = (a, c) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
      const mains = svg ? [...C.querySelectorAll('[data-main]')].map(R).filter(r => r.width > 0) : [];
      const bits = svg ? [...svg.querySelectorAll('[data-scatter] > *')].map(R).filter(r => r.width > 0) : [];
      // 움직이는 조각: 큰 그림 위에 따로 올린 작은 조각들
      const M = C.querySelector('.cv-move'), pieces = M ? [...M.children] : [], anims = C.getAnimations({ subtree: true }), props = new Set();
      anims.forEach(a => a.effect.getKeyframes().forEach(f => Object.keys(f).forEach(q => { if (!['offset', 'easing', 'composite', 'computedOffset'].includes(q)) props.add(q); })));
      const before = [];
      for (let e = W.previousElementSibling; e; e = e.previousElementSibling) before.push(e.id);
      return { theme: document.documentElement.dataset.theme || 'chalk', shown: !C.hidden && !!svg, covered: W.hidden, empty: C.childElementCount === 0,
        name: svg ? svg.dataset.cover : null, own: svg && sel ? C.querySelectorAll(sel).length : 0, box: svg ? svg.getAttribute('viewBox') : null, ratio: +(B.clientHeight / B.clientWidth * 100).toFixed(2),
        room: svg ? svg.dataset.room.split(' ').map(Number) : null, H: B.clientHeight / u,
        under: before.includes('cover-art') && getComputedStyle(C).pointerEvents === 'none',
        fills: Math.abs(cr.left - x0) < 1 && Math.abs(cr.top - y0) < 1 && Math.abs(cr.width - B.clientWidth) < 2 && Math.abs(cr.height - B.clientHeight) < 2,
        moving: anims.length, mains: mains.length, bits: bits.length, first: C.firstElementChild === svg && (!M || M === svg.nextElementSibling) && C.childElementCount === (M ? 2 : 1),
        pieces: pieces.length, seen: pieces.filter(e => getComputedStyle(e).display !== 'none' && R(e).width > 0).length, props: [...props].sort().join(), onPieces: anims.every(a => a.effect.target.parentElement === M),
        slow: Math.min(99, ...anims.map(a => a.effect.getTiming().duration / 1000)), forever: anims.every(a => a.effect.getTiming().iterations === Infinity),
        big: Math.max(0, ...pieces.map(e => R(e).width * R(e).height / (B.clientWidth * B.clientHeight) * 100)), pass: M ? getComputedStyle(M).pointerEvents : 'none', move: M ? M.dataset.move : null,
        // 가지와 만국기 줄처럼 칠판 밖에서 들어오는 그림은 가장자리를 조금 넘는다
        inside: mains.every(r => r.left >= x0 - 6 * u && r.right <= x0 + B.clientWidth + 6 * u && r.top >= y0 - 6 * u && r.bottom <= y0 + B.clientHeight + 2),
        clear: mains.every(r => keep.every(k => !hit(r, k))),
        timer: digits ? [digits.top, digits.bottom].map(v => +((v - y0) / u).toFixed(1)) : null,
        offDigits: !digits || mains.every(r => !hit(r, digits)), bitsOff: !digits || bits.every(r => !hit(r, digits)),
        text: svg ? [...svg.querySelectorAll('text')].map(t => t.textContent).join('|') : '' };
    }, sel || '');
    const timerOn = (p, on) => p.evaluate(on => { const t = document.querySelector('#cover-timer'); t.hidden = !on; t.textContent = on ? '05:58' : ''; renderCover(); }, on);
    for (const width of [1400, 760]) {
      const p = await b.newPage({ viewport: { width, height: 1000 } });
      const errs = []; p.on('pageerror', e => errs.push(String(e)));
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await sim(p, 'break');
      let k = await look(p);
      ok(!k.shown && k.empty && !k.covered, `[${width}] break: no cover art while the board shows`, JSON.stringify(k));
      for (const [name, sel] of Object.entries(COVERED)) {
        await p.selectOption('#theme-pick', name); await sim(p, 'class'); await p.waitForTimeout(120);
        k = await look(p, sel);
        ok(k.covered && k.shown && k.theme === name && k.name === name && k.own > 0, `[${width}] ${name}: the covered board carries its own picture`, JSON.stringify(k));
        ok(k.box === `0 0 100 ${k.ratio}` && k.fills && k.under && k.first, `[${width}] ${name}: one sheet under the controls`, JSON.stringify(k));
        if (MOVES[name]) ok(k.moving === MOVES[name] && k.pieces === MOVES[name] && k.seen === k.pieces && k.move === name && k.onPieces && /^(opacity|transform|opacity,transform)$/.test(k.props) && k.slow >= 2 && k.forever && k.big < 7 && k.pass === 'none',
          `[${width}] ${name}: a few small pieces move slowly (transform and opacity only)`, JSON.stringify(k));
        else ok(k.moving === 0 && k.pieces === 0, `[${width}] ${name}: nothing moves`, JSON.stringify(k));
        ok(k.inside && k.clear && Math.abs(k.room[0] - 3) < .1 && Math.abs(k.room[1] - (k.H - 12.6)) < .1, `[${width}] ${name}: the picture keeps off the button and the app row`, JSON.stringify(k));
        // 큰 타이머가 뜨면 숫자를 피한다
        await timerOn(p, true); await p.waitForTimeout(60);
        const t = await look(p, sel);
        ok(t.shown && t.timer && t.offDigits && t.bitsOff && t.clear && t.inside && (t.room[0] >= t.timer[1] - .1 || t.room[1] <= t.timer[0] + .1) && t.room[1] - t.room[0] < k.room[1] - k.room[0] - 8,
          `[${width}] ${name}: with the big timer up the picture moves off the digits`, JSON.stringify(t));
        await timerOn(p, false); await p.waitForTimeout(60);
        const back = await look(p, sel);
        ok(back.room.join() === k.room.join() && back.mains === k.mains && back.moving === k.moving, `[${width}] ${name}: and comes back when the timer goes`, JSON.stringify(back));
        if (name === 'chalk') {
          // 칠판: 지금 교시와 과목, 날짜 칸
          const c = await p.evaluate(() => { const s = document.querySelector('#cover-art svg'), n = s.querySelector('[data-now]'); return { now: n && n.dataset.now, words: n ? [...n.querySelectorAll('text')].map(t => t.textContent) : [], date: (s.querySelector('[data-date]') || {}).textContent }; });
          ok(c.now === '3' && c.words[0] === '3교시' && c.words[1] === '영어' && c.date === '12월 10일 목요일', `[${width}] chalk: the lesson now and the date are written in chalk`, JSON.stringify(c));
        }
        if (name === 'pixel') {
          // 도트 게임: 창에 지금 교시와 과목, 그 위에 체력 하트
          const c = await p.evaluate(() => { const s = document.querySelector('#cover-art svg'), n = s.querySelector('[data-now]'), m = s.querySelector('[data-main]');
            return { now: n && n.dataset.now, words: n ? [...n.querySelectorAll('tspan')].map(t => t.textContent) : [], quest: m.dataset.quest, full: m.querySelectorAll('[data-heart="1"]').length, empty: m.querySelectorAll('[data-heart="0"]').length, land: !!s.querySelector('[data-land]') }; });
          ok(c.now === '3' && c.words[0] === '3교시' && c.words[1] === '영어' && c.quest === '3' && c.full === 5 && c.empty === 2 && c.land, `[${width}] pixel: a game window with the lesson now, the hearts left above it, hills and ground below`, JSON.stringify(c));
        }
        if (name === 'night') ok(await p.evaluate(() => document.querySelector('#cover-art [data-sky]').dataset.sky) === '0' && await p.evaluate(() => !!document.querySelector('#cover-art [data-rings]')), `[${width}] night: the winter constellation inside the star-chart rings`);
        if (name === 'xmas') {
          const d = await p.evaluate(() => { const s = document.querySelector('#cover-art svg'), n = q => s.querySelectorAll(`[data-door="${q}"]`).length; return { day: s.querySelector('[data-advent]').dataset.advent, open: n('open'), today: n('today'), shut: n('shut'), rows: s.querySelector('[data-advent]').dataset.rows }; });
          ok(d.day === '10' && d.open === 9 && d.today === 1 && d.shut === 15, `[${width}] xmas: advent doors are open up to yesterday and today is marked`, JSON.stringify(d));
          await timerOn(p, true);
          const rows = await p.evaluate(() => document.querySelector('#cover-art [data-advent]').dataset.rows);
          ok(+rows < +d.rows && +rows >= 2, `[${width}] xmas: fewer rows beside the timer`, rows);
          await timerOn(p, false);
        }
        if (name === 'catbox') {
          const c = await p.evaluate(() => { const a = document.querySelector('#cover-art'), q = s => a.querySelectorAll(s).length; return { box: q('[data-box]'), cat: q('.cv-move [data-cat="sleep"]'), tail: q('.cv-move [data-cat="tail"]'), steps: q('[data-step]') }; });
          ok(c.box === 1 && c.cat === 1 && c.tail === 1 && c.steps >= 2, `[${width}] catbox: a cat asleep in one big box (it breathes, the tail tip stirs), shelves on the wall`, JSON.stringify(c));
        }
        if (name === 'haneul') {
          // 10:50 은 3교시: 해가 3교시 눈금을 조금 지나 있고, 그 숫자가 밝게 켜진다
          const c = await p.evaluate(() => { const a = document.querySelector('#cover-art'), q = s => a.querySelectorAll(s).length, main = a.querySelector('[data-sunpath]'), now = a.querySelector('[data-now]');
            const sun = a.querySelector('[data-sun]').getBoundingClientRect(), nums = [...main.querySelectorAll('text')].map(t => t.getBoundingClientRect());
            return { mode: main.dataset.sunpath, nums: nums.length, now: now && now.textContent, sun: +a.querySelector('[data-sun]').dataset.sun, clouds: q('.cv-move [data-cloud]'), halo: q('.cv-move [data-halo]'), town: q('[data-town]'), moon: q('[data-moon]'),
              // 해가 교시 숫자를 가리지 않는다
              free: nums.every(n => n.right <= sun.left || n.left >= sun.right || n.bottom <= sun.top || n.top >= sun.bottom), dim: getComputedStyle(document.querySelector('.board'), '::before').backgroundImage.split('gradient(').length - 1 };
          });
          ok(c.mode === 'day' && c.nums === 7 && c.now === '3' && c.sun > 20 && c.sun < 45 && c.halo === 1 && c.town === 1 && c.moon === 0 && c.free && c.dim >= 2,
            `[${width}] haneul: today's sun path with the seven periods numbered, the sun a little past the third, a dimmed sky over the town`, JSON.stringify(c));
          await timerOn(p, true); await p.waitForTimeout(60);
          const low = await p.evaluate(() => { const a = document.querySelector('#cover-art'), t = document.querySelector('#cover-timer').getBoundingClientRect(); return { nums: a.querySelectorAll('[data-sunpath] text').length, clouds: [...a.querySelectorAll('.cv-move [data-cloud]')].every(e => { const r = e.getBoundingClientRect(); return r.bottom <= t.top || r.top >= t.bottom; }) }; });
          ok(low.nums === 7 && low.clouds, `[${width}] haneul: beside the timer the path is lower and no cloud drifts across the digits`, JSON.stringify(low));
          await timerOn(p, false); await p.waitForTimeout(60);
        }
        if (name === 'newyear') ok(await p.evaluate(() => document.querySelector('#cover-art [data-yut]').dataset.yut === '29' && document.querySelectorAll('#cover-art [data-stick]').length === 4 && document.querySelectorAll('#cover-art [data-mal]').length === 4), `[${width}] newyear: 29 stations, four sticks, four pieces`);
        if (name === 'sticker') { const s = await p.evaluate(() => [document.querySelectorAll('#cover-art [data-sticker]').length, document.querySelectorAll('#cover-art [data-gone]').length, +document.querySelector('#cover-art [data-sheet]').dataset.sheet]); ok(s[0] + s[1] === s[2] * 11 && s[1] > 0 && s[0] > s[1] * 3, `[${width}] sticker: a full sheet with a few peeled off`, JSON.stringify(s)); }
        if (name === 'hangul') {
          const cols = () => p.evaluate(() => [document.querySelector('#cover-art [data-chart]').dataset.chart, document.querySelectorAll('#cover-art [data-jamo]').length].join());
          const wide = await cols(); await timerOn(p, true); const flat = await cols(); await timerOn(p, false);
          ok(wide === '7,28' && flat === '14,28', `[${width}] hangul: twenty-eight letters, seven a row or fourteen beside the timer`, wide + ' ' + flat);
        }
        if (name === 'liberty') ok(await p.evaluate(() => document.querySelectorAll('#cover-art [data-gwae]').length === 4 && !!document.querySelector('#cover-art [data-taegeuk]') && !!document.querySelector('#cover-art [data-flag]')), `[${width}] liberty: the taegeuk and four gwae`);
        if (name === 'memorial') ok(await p.evaluate(() => document.querySelectorAll('#cover-art [data-names]').length === 1 && !!document.querySelector('#cover-art [data-plaque]')), `[${width}] memorial: one wall of names and the plaque`);
        // "알림판 보기"를 누르면 그림이 걷힌다
        await p.click('#btn-show'); await p.waitForTimeout(120);
        const shownAgain = await look(p);
        ok(!shownAgain.covered && !shownAgain.shown && shownAgain.empty, `[${width}] ${name}: showing the board takes the picture away`, JSON.stringify(shownAgain));
        await sim(p, 'break');
      }
      for (const name of OWN) {
        await p.selectOption('#theme-pick', name); await sim(p, 'class'); await p.waitForTimeout(120);
        k = await look(p);
        ok(k.covered && !k.shown && k.empty && k.theme === name, `[${width}] ${name}: keeps its own cover and leaves this layer empty`, JSON.stringify(k));
        await sim(p, 'break');
      }
      ok(errs.length === 0, `[${width}] cover art: no page errors`, errs.join(' | '));
      await p.close();
    }
    // 움직임을 줄이라고 한 기기: 아무것도 움직이지 않는다. 별·풍선·구름·튜브와 오리는 제자리에 그대로 보이고, 떨어지거나 깜빡이는 조각은 숨는다
    {
      const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 }, reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      for (const name of Object.keys(MOVES)) {
        await p.selectOption('#theme-pick', name); await sim(p, 'class'); await p.waitForTimeout(120);
        const k = await look(p, COVERED[name]);
        ok(k.shown && k.moving === 0 && k.pieces === MOVES[name] && k.seen === STILL[name] && k.own > 0 && k.clear, `${name}: holds still when motion is reduced`, JSON.stringify(k));
        await sim(p, 'break');
      }
      await ctx.close();
    }
    // 철과 날짜를 따르는 그림: 봄에는 봄 별자리, 12월이 아니면 대림절 문이 다 닫혀 있다
    {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      await p.clock.install({ time: new Date(2026, 4, 12, 10, 35, 0) });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', 'night'); await sim(p, 'class'); await p.waitForTimeout(120);
      ok(await p.evaluate(() => document.querySelector('#cover-art [data-sky]').dataset.sky) === '1', 'night in May: the spring constellation');
      ok(await p.evaluate(() => document.querySelectorAll('#cover-art .cv-move [data-star]').length === 7 && document.querySelectorAll('#cover-art .cv-move [data-star="2"]').length === 1), 'night in May: its seven stars twinkle, one of them the bright one');
      await p.selectOption('#theme-pick', 'xmas'); await p.waitForTimeout(120);
      const d = await p.evaluate(() => [document.querySelector('#cover-art [data-advent]').dataset.advent, document.querySelectorAll('#cover-art [data-door="shut"]').length].join());
      ok(d === '0,25', 'xmas outside December: every door is shut', d);
      ok(await p.evaluate(() => !document.querySelector('#cover-art .cv-move') && document.querySelector('#cover-art').getAnimations({ subtree: true }).length === 0), 'xmas outside December: no door glows');
      await p.selectOption('#theme-pick', 'chalk'); await p.waitForTimeout(120);
      ok(await p.evaluate(() => document.querySelector('#cover-art [data-date]').textContent) === '5월 12일 화요일', 'chalk: the date follows the day');
      await p.close();
    }
  }

  console.log('[timetable pages]');
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1200 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    const T = () => p.evaluate(() => {
      const q = s => document.querySelector(s), r = s => q(s).getBoundingClientRect();
      const lis = [...document.querySelectorAll('#tt li')];
      return { title: q('#tt-title').textContent, buttons: q('#tt-box').querySelectorAll('button').length,
        first: lis[0] ? lis[0].innerText.replace(/\s+/g, ' ') : '', n: lis.length, now: lis.filter(l => l.classList.contains('now')).length, past: lis.filter(l => l.classList.contains('past')).length,
        next: q('#tt-box').classList.contains('next'), box: [r('#tt-box').left, r('#tt-box').top, r('#tt-box').width, r('#tt-box').height].map(Math.round),
        cal: q('.board').classList.contains('on-cal') };
    });
    const box = s => p.locator(s).boundingBox();
    const settle = () => p.evaluate(() => Promise.all(document.querySelector('#tt').getAnimations().map(a => a.finished)));
    const swipe = async dx => { const r = await box('#tt'), x = r.x + r.width / 2, y = r.y + r.height * .5; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y, { steps: 3 }); await p.mouse.move(x + dx, y, { steps: 3 }); await p.mouse.up(); await settle(); };
    const far = (await box('.board')).width * .08;
    let t = await T();
    const t0 = t;
    ok(t.title === '오늘 시간표' && t.buttons === 0 && t.n === 7 && t.now === 1 && !t.next, `[${width}] in the day: today's timetable, no buttons`, JSON.stringify(t));
    await swipe(-far);
    t = await T();
    ok(t.title === '내일 시간표' && t.next && t.first === '1교시 수학' && t.now === 0 && t.past === 0 && t.box.join() === t0.box.join() && !t.cal,
      `[${width}] swipe left → tomorrow's timetable; the column stays put and the calendar stays shut`, JSON.stringify(t));
    await fits(p, 'timetable: tomorrow');
    if (width === 1400) await p.locator('#tt-box').screenshot({ path: `${out}/w-tt-tomorrow.png` });
    await swipe(-far);
    ok((await T()).title === '내일 시간표' && !(await T()).cal, `[${width}] swiping past the end stays there`);
    await swipe(far);
    t = await T();
    ok(t.title === '오늘 시간표' && t.now === 1 && !t.cal, `[${width}] swipe right → today`, JSON.stringify(t));
    // 짧게 밀거나 위아래로 민 것은 넘기지 않는다
    { const r = await box('#tt'), x = r.x + r.width / 2, y = r.y + r.height * .5; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - 4, y + far, { steps: 4 }); await p.mouse.up(); }
    ok((await T()).title === '오늘 시간표', `[${width}] a mostly vertical drag does not turn the page`);
    // 1분 동안 건드리지 않으면 돌아온다. 칸을 건드리면 1분을 다시 센다. 다시 그려도 넘겨 둔 장은 그대로다
    await swipe(-far);
    await p.clock.runFor(40000);
    ok((await T()).title === '내일 시간표', `[${width}] 40 seconds later: still tomorrow`);
    { const r = await box('#tt-title'); await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2); }
    await p.clock.runFor(40000);
    ok((await T()).title === '내일 시간표', `[${width}] touching the column starts the minute again`);
    await st(p, 'noac'); await st(p, 'noac', false);
    ok((await T()).title === '내일 시간표', `[${width}] a redraw keeps the page it was turned to`);
    await p.clock.runFor(25000);
    t = await T();
    ok(t.title === '오늘 시간표' && t.now === 1, `[${width}] a minute untouched → back to today`, JSON.stringify(t));
    // 방과 후: 내일이 먼저. 오른쪽으로 밀면 지난 오늘 시간표도 볼 수 있고, 1분 뒤 내일로 돌아온다
    await sim(p, 'after');
    t = await T();
    ok(t.title === '내일 시간표' && t.next, `[${width}] after the last period: tomorrow comes first`, JSON.stringify(t));
    await swipe(far);
    t = await T();
    ok(t.title === '오늘 시간표' && t.past === 7 && t.now === 0, `[${width}] after school: swipe right shows today, all over`, JSON.stringify(t));
    await p.clock.runFor(61000);
    ok((await T()).title === '내일 시간표', `[${width}] …and goes back to tomorrow after a minute`);
    // 시간표 칸 밖에서 밀면 달력이 열린다
    { const z = await box('#view-normal .zone-notice'), x = z.x + z.width * .7, y = z.y + z.height * .5; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - far * 2, y, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(450); }
    ok((await T()).cal, `[${width}] a swipe outside the timetable still opens the calendar`);
    ok(errs.length === 0, `[${width}] timetable pages: no page errors`, JSON.stringify(errs));
    await p.close();
  }
  // 금요일과 주말에도 오류 없이 열리는지
  for (const [y, m, d, h, name] of [[2026, 11, 12, 11, 'Saturday'], [2026, 11, 11, 16, 'Friday closing']]) {
    const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(y, m, d, h, 20, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    if (name === 'Friday closing') ok(await vis(p, '#view-closing') && await txt(p, '#closing-tt-label') === '월요일 시간표', 'Friday: label says 월요일', await txt(p, '#closing-tt-label'));
    await sim(p, 'break'); await st(p, 'mock');
    const bad = await fit(p);
    ok(errs.length === 0 && bad.length === 0, `${name}: opens and fits`, JSON.stringify([errs, bad]));
    await p.close();
  }
  // ---- 긴급 확인 단추와 시간대별 강조 ----
  for (const width of [1400, 760, 390]) {
    const p = await b.newPage({ viewport: { width, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    console.log(`[urgent confirm and emphasis, width ${width}]`);
    const pills = id => p.evaluate(id => [...document.querySelectorAll(`#${id} .urgent`)].map(e => e.textContent + (e.classList.contains('seen') ? '*' : '')).join(), id);
    const focused = () => p.evaluate(() => [...document.querySelectorAll('.zone.focus')].filter(e => e.getClientRects().length).map(e => /^(today|next|more)-box$/.test(e.id) ? 'notice' : e.id || e.className).sort().join());
    await sim(p, 'break');
    const spot = await p.evaluate(() => {
      const r = e => e.getBoundingClientRect(), b = r(document.getElementById('btn-seen')), B = r(document.querySelector('.board')), w = r(document.querySelector('#widget')), d = r(document.querySelector('#dock'));
      const left = [...document.querySelectorAll('.foot-start > *')].map(r).filter(x => x.width);
      return { low: b.top >= w.bottom - 1 && b.bottom <= B.bottom + 1, right: b.right <= B.right && b.right > B.left + B.width * .75, clear: b.left >= d.right - 1 && left.every(x => x.right <= d.left + 1), lowHalf: b.top > B.top + B.height * .8 };
    });
    ok(await vis(p, '#btn-seen') && await txt(p, '#btn-seen') === '긴급 확인' && spot.low && spot.right && spot.clear && spot.lowHalf && await pills('rows') === '긴급',
      `[${width}] an unconfirmed urgent notice: "긴급 확인" sits at the bottom right, clear of the apps`, JSON.stringify(spot));
    await fits(p, 'urgent confirm shown');
    await sim(p, 'class');
    ok(!(await vis(p, '#btn-seen')), `[${width}] hidden while the board is covered in class`);
    await sim(p, 'clean');
    ok(!(await vis(p, '#btn-seen')), `[${width}] hidden on the cleaning view (no notices there)`);
    await sim(p, 'closing');
    ok(await vis(p, '#btn-seen') && await pills('closing-rows') === '긴급', `[${width}] shown on the closing view, which lists the notices`, await pills('closing-rows'));
    await p.click('#btn-seen');
    ok(!(await vis(p, '#btn-seen')) && await pills('closing-rows') === '긴급 ✓*', `[${width}] pressing it ticks the urgent mark and the button goes away`, await pills('closing-rows'));
    await fits(p, 'closing, confirmed');
    await sim(p, 'break');
    ok(await pills('rows') === '긴급 ✓*' && !(await vis(p, '#btn-seen')), `[${width}] the tick shows on the normal view too`, await pills('rows'));
    const tick = await p.evaluate(() => { const e = document.querySelector('#rows .urgent.seen'), cs = getComputedStyle(e); return { bg: cs.backgroundColor, color: cs.color, ring: cs.boxShadow !== 'none' }; });
    ok(/rgba\(0, 0, 0, 0\)|transparent/.test(tick.bg) && tick.ring, `[${width}] a confirmed mark is an outline, not a filled pill`, JSON.stringify(tick));
    await fits(p, 'normal, confirmed');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-seen.png` });
    // 띠의 "확인"도 같은 표시를 남긴다 (새로 연 화면에서)
    await p.reload(); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    ok(await pills('rows') === '긴급' && await vis(p, '#btn-seen'), `[${width}] a freshly opened example starts unconfirmed`);
    await p.click('#btn-urgent');
    ok(await txt(p, '#btn-close') === '확인', `[${width}] the banner button says 확인`);
    await p.click('#btn-close');
    ok(!(await vis(p, '#banner')) && await pills('rows') === '긴급 ✓*' && !(await vis(p, '#btn-seen')), `[${width}] confirming on the banner ticks the notice as well`, await pills('rows'));

    // 시간대별 강조 (아침 강조는 조회 화면을 끈 반의 평소 화면에서 본다)
    ok(await focused() === '', `[${width}] an ordinary break: no panel is ringed`, await focused());
    await sim(p, 'morning');
    ok(await vis(p, '#view-closing') && await focused() === '', `[${width}] before the first period the morning view shows, with no ring`, await focused());
    await sec(p, 'morning', false);
    ok(await txt(p, '#time') === '08:20' && await focused() === 'notice,tt-box', `[${width}] before the first period: notices and timetable are ringed`, JSON.stringify([await txt(p, '#time'), await focused()]));
    await fits(p, 'morning emphasis');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-focus-morning.png` });
    await sim(p, 'lunch');
    ok(await txt(p, '#time') === '12:35' && await focused() === 'meal-box', `[${width}] lunch time: the meal panel is ringed`, JSON.stringify([await txt(p, '#time'), await focused()]));
    await fits(p, 'lunch emphasis');
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-focus-lunch.png` });
    await sec(p, 'focus', false);
    ok(await focused() === '', `[${width}] switched off: no ring`, await focused());
    await sec(p, 'focus', true);
    await sec(p, 'meal', false);
    ok(await focused() === '', `[${width}] meal panel switched off: nothing to ring`, await focused());
    await sec(p, 'meal', true);
    await st(p, 'short');
    ok(await focused() === 'meal-box' && await txt(p, '#time') !== '12:35', `[${width}] short day: the lunch emphasis follows the shortened timetable`, JSON.stringify([await txt(p, '#time'), await focused()]));
    await st(p, 'short', false);
    await st(p, 'mock'); await sim(p, 'morning');
    ok(await focused() === '', `[${width}] mock exam day: no emphasis`, await focused());
    await st(p, 'mock', false);
    for (const theme of ['night', 'jogakbo', 'grid', 'xmas', 'newyear', 'grad', 'sprout', 'blossom', 'thanks', 'snow']) {
      await p.selectOption('#theme-pick', theme);
      await sim(p, 'morning');
      const ring = await p.evaluate(() => { const cs = getComputedStyle(document.querySelector('#tt-box')), probe = document.createElement('i'); probe.style.color = 'var(--butter)'; document.querySelector('.board').append(probe); const butter = getComputedStyle(probe).color; probe.remove(); return { same: cs.outlineColor === butter, style: cs.outlineStyle, w: parseFloat(cs.outlineWidth) }; });
      ok(await focused() === 'notice,tt-box' && ring.same && ring.style === 'solid' && ring.w >= 2, `[${width}] ${theme}: the ring is drawn in that theme's butter`, JSON.stringify([await focused(), ring]));
      await fits(p, `${theme}, morning emphasis`);
    }
    await sec(p, 'morning', true);
    ok(errs.length === 0, `[${width}] urgent confirm and emphasis: no page errors`, JSON.stringify(errs));
    await p.close();
  }

  // ---- 학급 달력: 알림판을 옆으로 밀거나 맨 아래 줄 오른쪽의 달력 단추로 연다. 맨 아래 줄(설정·앱)은 그대로 ----
  for (const width of [1400, 760]) {
    const p = await b.newPage({ viewport: { width, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    console.log(`[class calendar, width ${width}]`);
    await sim(p, 'break');
    const box = s => p.locator(s).boundingBox();
    const onCal = () => p.evaluate(() => document.querySelector('.board').classList.contains('on-cal'));
    const settle = () => p.waitForTimeout(450); // 옆으로 밀려 들어오는 동안
    const view = () => p.evaluate(() => document.querySelector('.board').scrollIntoView({ block: 'center' })); // 마우스로 누를 자리가 화면 안에 있게
    const rel = s => p.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(), B = document.querySelector('.board').getBoundingClientRect(); return [r.left - B.left, r.top - B.top, r.width, r.height].map(v => Math.round(v * 10) / 10).join(); }, s); // 칠판 안에서의 자리
    // 그 장이 칠판 안에 다 들어와 보이는지
    const seen = s => p.evaluate(s => { const e = document.querySelector(s), r = e.getBoundingClientRect(), B = document.querySelector('.board').getBoundingClientRect(); return getComputedStyle(e).visibility === 'visible' && r.left >= B.left - 1 && r.right <= B.right + 1; }, s);
    const saved = (key = 'classboard.cal.2026-12') => p.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    const inkCount = () => p.evaluate(() => { const c = document.querySelector('#cal-ink'); if (!c.width) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
    const drag = async (sel, pts, hold = 0) => { await view(); const r = await box(sel); await p.mouse.move(r.x + r.width * pts[0][0], r.y + r.height * pts[0][1]); await p.mouse.down(); for (const [x, y] of pts.slice(1)) await p.mouse.move(r.x + r.width * x, r.y + r.height * y, { steps: 6 }); if (hold) await p.waitForTimeout(hold); await p.mouse.up(); };
    const spot = await p.evaluate(() => { const r = e => e.getBoundingClientRect(), c = r(document.getElementById('btn-cal')), B = r(document.querySelector('.board')), w = r(document.getElementById('widget')), d = r(document.getElementById('dock')); return { low: c.top >= w.bottom - 1 && c.bottom <= B.bottom + 1, right: c.right <= B.right && c.left > B.left + B.width * .8, clear: c.left >= d.right - 1 }; });
    ok(await vis(p, '#btn-cal') && await p.getAttribute('#btn-cal', 'aria-label') === '학급 달력' && !(await onCal()) && !(await seen('#cal')) && await seen('#widget') && spot.low && spot.right && spot.clear,
      `[${width}] starts on the notice board; the calendar button sits at the bottom right, clear of the apps`, JSON.stringify(spot));
    await fits(p, 'notice board with the calendar button');
    const dock0 = await rel('#dock'), set0 = await rel('.foot-start');
    await p.click('#btn-cal'); await settle();
    const dock1 = await rel('#dock'), set1 = await rel('.foot-start');
    ok(await onCal() && await seen('#cal') && !(await seen('#widget')) && await p.getAttribute('#btn-cal', 'aria-label') === '알림판으로 돌아가기', `[${width}] the button slides the calendar in and the notice board out`);
    ok(await vis(p, '#dock') && dock0 === dock1 && set0 === set1, `[${width}] the bottom row (apps) stays exactly where it was`, JSON.stringify([dock0, dock1]));
    // 달력 칸: 월요일부터, 토·일은 좁게, 오늘 표시
    const grid = await p.evaluate(() => { const c = [...document.querySelectorAll('.cal-day')], w = i => c[i].getBoundingClientRect().width; return { n: c.length, first: c[0].textContent, out: c[0].classList.contains('out'), sat: c[5].classList.contains('sat'), sun: c[6].classList.contains('sun'), wide: w(0), narrow: w(5), today: (document.querySelector('.cal-day.today .num') || {}).textContent, week: document.querySelector('.cal-week').textContent }; });
    ok(await txt(p, '#cal-title') === '2026년 12월' && grid.n === 35 && grid.first === '30' && grid.out && grid.sat && grid.sun && grid.today === '10' && grid.week === '월화수목금토일' && grid.wide > grid.narrow * 1.5,
      `[${width}] December 2026: five weeks from Monday, weekends narrower, today marked`, JSON.stringify(grid));
    const tags = await p.evaluate(() => { const o = {}; for (const c of document.querySelectorAll('.cal-day:not(.out)')) for (const t of c.querySelectorAll('.tag')) o[`${c.querySelector('.num').textContent} ${t.className.replace('tag ', '')}`] = t.textContent; return o; });
    ok(tags['10 bday'] === '김민지 생일' && tags['13 bday'] === '이서준 생일' && tags['25 anniv'] === '크리스마스' && tags['30 event'] === '겨울방학' && Object.keys(tags).some(k => k.endsWith(' perf')) && Object.keys(tags).some(k => k.endsWith(' letter')),
      `[${width}] the day cells name what the board knows (birthdays, an anniversary, a school event, 수행평가, 가정통신문)`, JSON.stringify(tags));
    const lay = await p.evaluate(() => { const r = e => e.getBoundingClientRect(), B = r(document.querySelector('.board')), bar = r(document.querySelector('.cal-bar')), d = r(document.getElementById('dock')), wrap = r(document.getElementById('cal-wrap')), ink = r(document.getElementById('cal-ink')), top = r(document.getElementById('cal-top'));
      const kids = [...document.querySelectorAll('.cal-bar *')].map(r).filter(x => x.width);
      return { inside: kids.every(x => x.left >= bar.left - 1 && x.right <= bar.right + 1 && x.top >= bar.top - 1 && x.bottom <= bar.bottom + 1), above: bar.bottom <= d.top + 1, low: bar.top > B.top + B.height * .7, over: [ink, top].every(c => Math.abs(c.left - wrap.left) < 1 && Math.abs(c.top - wrap.top) < 1 && Math.abs(c.width - wrap.width) < 1 && Math.abs(c.height - wrap.height) < 1), tall: wrap.height / B.height };
    });
    ok(lay.inside && lay.above && lay.low && lay.over && lay.tall > .6, `[${width}] the tool bar sits low, above the apps, nothing spilling; the writing layers cover the grid`, JSON.stringify(lay));
    ok(await p.locator('#cal-tools button').count() === 6 && await p.locator('#cal-vars button').count() === 5 && await p.locator('#cal-widths button').count() === 5 && await p.locator('#cal-colors button').count() === 10
      && await p.getAttribute('#cal-widths button[data-w="0"]', 'aria-pressed') === 'true' && await p.locator('#cal-tools button[data-g=fun]').count() === 0, `[${width}] the same writing tools as the 낙서장 (without the party pens), starting with a fine pen`);
    ok(await p.evaluate(() => [...document.querySelectorAll('.cal-bar button')].every(b => (b.getAttribute('aria-label') || b.textContent || '').length > 1)), `[${width}] every calendar button has a name`);
    // 글씨: 쓰면 그 달의 것으로 이 칠판에 남는다
    ok(await inkCount() === 0 && await saved() === null && await p.isDisabled('#cal-clear'), `[${width}] an empty calendar to begin with`);
    await drag('#cal-ink', [[.3, .3], [.33, .26], [.36, .32], [.39, .27]]);
    const one = await inkCount(), s1 = await saved();
    ok(one > 20 && s1.ink.length === 1 && s1.ink[0].p.every(Number.isInteger) && s1.ink[0].p.every(v => v >= 0 && v <= 10000) && s1.ink[0].w === 0, `[${width}] writing on the calendar is saved for that month in whole numbers`, JSON.stringify(s1).slice(0, 200));
    await p.click('#cal-tools button[data-g=shape]'); await p.click('#cal-vars button[data-t=oval]'); await drag('#cal-ink', [[.5, .45], [.6, .6]]);
    await p.click('#cal-tools button[data-g=pen]'); await p.click('#cal-vars button[data-t=mark]'); await p.click('#cal-colors button[data-c="1"]'); await p.click('#cal-widths button[data-w="1"]'); await drag('#cal-ink', [[.1, .72], [.25, .72]]);
    await p.click('#cal-tools button[data-g=stamp]'); await drag('#cal-ink', [[.8, .5], [.8, .5]]);
    await p.click('#cal-tools button[data-g=pen]'); await p.click('#cal-vars button[data-t=chalk]'); await p.click('#cal-colors button[data-c="0"]'); await p.click('#cal-widths button[data-w="0"]');
    await drag('#cal-ink', [[.1, .15], [.14, .16], [.18, .145], [.22, .155], [.26, .15]], 900);
    const s2 = await saved();
    ok(s2.ink.map(k => k.t || 'chalk').join() === 'chalk,oval,mark,star,chalk' && s2.ink[4].p.length === 4 && await inkCount() > one, `[${width}] shapes, the highlighter, stamps and hold-to-straighten work on the calendar too`, s2.ink.map(k => `${k.t || 'chalk'}:${k.p.length}`).join());
    if (width === 1400) await p.locator('.board').screenshot({ path: `${out}/w-cal.png` });
    await p.click('#cal-undo');
    ok((await saved()).ink.length === 4 && !(await p.isDisabled('#cal-redo')), `[${width}] 무르기 on the calendar`);
    await p.click('#cal-redo');
    const full = await inkCount();
    ok((await saved()).ink.length === 5, `[${width}] 다시 하기 on the calendar`);
    // 달 넘기기: 글씨는 달마다 따로
    await p.click('#cal-next');
    ok(await txt(p, '#cal-title') === '2027년 1월' && await inkCount() === 0 && await p.locator('.cal-day').count() === 35 && await p.locator('.cal-day.today').count() === 0 && await p.isDisabled('#cal-undo') && !(await p.isDisabled('#cal-today')), `[${width}] next month: its own empty page (and nothing to undo from the other month)`);
    await drag('#cal-ink', [[.5, .5], [.6, .55]]);
    ok((await saved('classboard.cal.2027-01')).ink.length === 1 && (await saved()).ink.length === 5, `[${width}] January's writing is kept apart from December's`);
    await p.click('#cal-today');
    ok(await txt(p, '#cal-title') === '2026년 12월' && await inkCount() === full && await p.isDisabled('#cal-today'), `[${width}] "이번 달" comes back to this month with its writing`);
    for (let i = 0; i < 6; i++) await p.click('#cal-prev');
    ok(await txt(p, '#cal-title') === '2026년 6월' && await p.isDisabled('#cal-prev') && await p.locator('.cal-day').count() === 35, `[${width}] back as far as six months`, await txt(p, '#cal-title'));
    await p.click('#cal-today');
    // 모두 지우기는 한 번 더 눌러야 지운다
    await p.click('#cal-clear');
    ok(await txt(p, '#cal-clear') === '한 번 더' && (await saved()).ink.length === 5, `[${width}] 모두 지우기 asks once more first`);
    await p.clock.runFor(3200);
    ok(await txt(p, '#cal-clear') === '모두 지우기' && (await saved()).ink.length === 5, `[${width}] …and forgets the question after a moment`);
    await p.click('#cal-clear'); await p.click('#cal-clear');
    ok(await inkCount() === 0 && await saved() === null && await p.isDisabled('#cal-clear'), `[${width}] pressed twice, the month's writing is gone (and its storage with it)`);
    await p.click('#cal-undo');
    ok((await saved()).ink.length === 5 && await inkCount() === full, `[${width}] …and 무르기 still brings it back`);
    // 다시 열어도 남아 있다. 여섯 달보다 오래된 달의 글씨는 지운다
    await p.evaluate(() => { localStorage.setItem('classboard.cal.2026-01', '{"ink":[{"c":0,"p":[1,1,2,2]}]}'); localStorage.setItem('classboard.cal.2026-08', '{"ink":[{"c":0,"p":[1,1,2,2]}]}'); });
    await p.click('#btn-cal'); await settle(); await p.waitForTimeout(300);
    ok(!(await onCal()) && await seen('#widget') && !(await seen('#cal')) && await p.evaluate(() => document.querySelector('#cal-ink').width === 0 && document.querySelector('#cal-top').width === 0), `[${width}] back on the notice board the calendar's drawing layers are released`);
    await p.reload(); await p.evaluate(() => document.fonts.ready); await sim(p, 'break');
    await p.click('#btn-cal'); await settle();
    ok(await inkCount() === full && await saved('classboard.cal.2026-01') === null && (await saved('classboard.cal.2026-08')).ink.length === 1, `[${width}] after a reload the writing is still there; months older than six are dropped`);
    await p.click('#btn-cal'); await settle();
    // 옆으로 밀기: 알림판에서 왼쪽으로 밀면 달력, 달력의 요일 줄에서 오른쪽으로 밀면 알림판
    const B = await box('.board'), far = B.width * .2;
    const swipe = async (sel, dx, dy = 0) => { await view(); const r = await box(sel), x = r.x + r.width / 2, y = r.y + r.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 }); await p.mouse.move(x + dx, y + dy, { steps: 3 }); await p.mouse.up(); };
    await swipe('#head', -B.width * .06);
    ok(!(await onCal()), `[${width}] a short nudge does not turn the page`);
    await swipe('#head', far);
    ok(!(await onCal()), `[${width}] swiping right on the notice board does nothing (the calendar is to the right)`);
    await swipe('#head', -far, far * .8);
    ok(!(await onCal()), `[${width}] a slanted drag is not a swipe`);
    await swipe('#head', -far); await settle();
    ok(await onCal() && await seen('#cal'), `[${width}] swiping left on the notice board opens the calendar`);
    await swipe('#cal-ink', far);
    ok(await onCal(), `[${width}] dragging on the grid writes; it does not turn the page`);
    await p.click('#cal-undo');
    await swipe('.cal-week', far); await settle();
    ok(!(await onCal()) && await seen('#widget'), `[${width}] swiping right on the weekday row goes back`);
    // 수업 중 가림이 켜지면 달력도 닫히고 단추도 숨는다. 오래 건드리지 않으면 알림판으로 돌아간다
    await p.click('#btn-cal'); await settle();
    await sim(p, 'class'); await settle();
    ok(!(await onCal()) && !(await vis(p, '#btn-cal')) && await vis(p, '#btn-show'), `[${width}] covered in class: the calendar closes and its button hides`);
    await p.click('#btn-show');
    ok(await vis(p, '#btn-cal'), `[${width}] shown again: the calendar button is back`);
    await sim(p, 'break');
    await p.click('#btn-cal'); await settle();
    await p.evaluate(() => { window.boardPlay.cal.touched = Date.now() - 9 * 60000; });
    await sim(p, 'lunch');
    ok(await onCal(), `[${width}] nine minutes untouched: still on the calendar`);
    await p.evaluate(() => { window.boardPlay.cal.touched = Date.now() - 11 * 60000; });
    await sim(p, 'break'); await settle();
    ok(!(await onCal()), `[${width}] ten minutes untouched: back to the notice board`);
    // 테마마다 열린다
    for (const theme of ['night', 'jogakbo', 'grid', 'xmas', 'newyear']) {
      await p.selectOption('#theme-pick', theme);
      await p.click('#btn-cal'); await settle();
      const look = await p.evaluate(() => { const g = getComputedStyle(document.querySelector('.cal-grid')), probe = document.createElement('i'); probe.style.color = 'var(--panel)'; document.querySelector('.board').append(probe); const panel = getComputedStyle(probe).color; probe.remove(); return { same: g.backgroundColor === panel, n: document.querySelectorAll('.cal-day').length }; });
      ok(await onCal() && look.same && look.n === 35 && await inkCount() === full, `[${width}] ${theme}: the calendar wears the theme and keeps the writing`, JSON.stringify(look));
      if (width === 1400 && theme === 'night') await p.locator('.board').screenshot({ path: `${out}/w-cal-night.png` });
      await p.click('#btn-cal'); await settle();
    }
    ok(errs.length === 0, `[${width}] class calendar: no page errors`, JSON.stringify(errs));
    await p.close();
  }
  {
    // 좁은 화면(390): 칠판이 옆으로 밀리는 화면이라 누르기는 화면 안에서 직접 한다. 열리고, 도구 줄이 들어맞는지만 본다
    const p = await b.newPage({ viewport: { width: 390, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.clock.install({ time: new Date(2026, 11, 10, 10, 35, 0) });
    await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
    await sim(p, 'break');
    await p.evaluate(() => document.getElementById('btn-cal').click()); await p.waitForTimeout(450);
    const lay = await p.evaluate(() => { const r = e => e.getBoundingClientRect(), bar = r(document.querySelector('.cal-bar')), d = r(document.getElementById('dock')), B = r(document.querySelector('.board')), c = r(document.getElementById('cal'));
      const kids = [...document.querySelectorAll('.cal-bar *')].map(r).filter(x => x.width);
      return { on: document.querySelector('.board').classList.contains('on-cal'), inside: kids.every(x => x.left >= bar.left - 1 && x.right <= bar.right + 1 && x.top >= bar.top - 1 && x.bottom <= bar.bottom + 1), above: bar.bottom <= d.top + 1, in: c.left >= B.left && c.right <= B.right, n: document.querySelectorAll('.cal-day').length, ink: document.getElementById('cal-ink').width };
    });
    ok(lay.on && lay.inside && lay.above && lay.in && lay.n === 35 && lay.ink > 0 && errs.length === 0, '[390] the calendar opens and its tool bar fits', JSON.stringify([lay, errs]));
    await p.close();
  }

  console.log('[new notices, special days, corner taps]');
  {
    const T = (hm, day = 10, month = 11, year = 2026) => new Date(year, month, day, +hm.slice(0, 2), +hm.slice(3), 20);
    const open = async (when, name, opts = {}) => {
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, ...opts });
      p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); p.on('console', m => m.type() === 'error' && p.errs.push(m.text()));
      await p.clock.install({ time: when });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', name);
      return p;
    };
    // 화면에 보이는 새 공지 표시들: 어느 공지에, 줄 맨 앞에 붙었는지, 크기(칠판 너비의 %), 그림. 크기와 자리는 움직임이 끝난 뒤에 잰다
    const marks = p => p.evaluate(() => [...document.querySelectorAll('.rows .new-mark')].filter(m => m.getClientRects().length).map(m => {
      const li = m.closest('li'), r = m.getBoundingClientRect(), row = li.getBoundingClientRect(), box = m.parentElement;
      return { k: m.dataset.k, text: li.textContent.replace(/\s+/g, ' ').trim(), zone: li.closest('ul, ol').id, first: box.firstElementChild === m, fresh: li.classList.contains('fresh'), name: m.getAttribute('aria-label'),
        w: +(r.width / document.querySelector('.board').clientWidth * 100).toFixed(2), inRow: r.left >= row.left - 1 && r.right <= row.right + 1 && r.top >= row.top - 2 && r.bottom <= row.bottom + 2, art: m.querySelector('svg').innerHTML };
    }));
    const fx = p => p.evaluate(() => document.querySelectorAll('#news-fx .courier').length);
    const moving = p => p.evaluate(() => document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.new-mark, #news-fx')).length);

    // ---- 1) 새 공지 알림 ----
    {
      const p = await open(T('12:35'), 'grid'); // 점심시간: 알림판이 열려 있다
      ok((await marks(p)).length === 0 && await fx(p) === 0 && await p.locator('#news-fx').count() === 1, 'new notice: nothing is marked when the page opens (the notices already there are not new)', JSON.stringify(await marks(p)));
      // 다른 예시 단추로 켠 공지(QR코드, 포스터)는 새 공지가 아니다
      await st(p, 'qr'); await st(p, 'poster');
      ok((await marks(p)).length === 0 && await fx(p) === 0, 'new notice: notices switched on by the other example boxes are not new', JSON.stringify(await marks(p)));
      await st(p, 'qr', false); await st(p, 'poster', false);
      const before = await p.evaluate(() => document.querySelectorAll('#rows li, #next-rows li, #more-rows li').length);
      await p.click('#btn-news');
      const flying = await fx(p), anim = await moving(p);
      const from = await p.evaluate(() => { const c = document.querySelector('#news-fx .courier'), a = c.getAnimations()[0], k = a.effect.getKeyframes(), plane = document.querySelector('#deco [data-plane]');
        return { last: k[k.length - 1].transform, props: [...new Set(k.flatMap(f => Object.keys(f).filter(x => !['offset', 'easing', 'composite', 'computedOffset'].includes(x))))].sort().join(), plane: !!plane, pe: getComputedStyle(document.querySelector('#news-fx')).pointerEvents }; });
      ok(await p.evaluate(() => document.querySelectorAll('#rows li, #next-rows li, #more-rows li').length) === before + 1, 'new notice: the example button adds one notice', '');
      ok(flying === 1 && anim >= 2, 'new notice (grid): a paper plane flies to the row and the mark lands with it', JSON.stringify([flying, anim]));
      ok(from.plane && from.props === 'opacity,transform' && /translate\(0(px)?, 0(px)?\) scale\(1\) rotate\(0deg\)/.test(from.last) && from.pe === 'none', 'new notice (grid): the flight only moves and fades (transform, opacity), ends on the mark, and never takes a tap', JSON.stringify(from));
      await p.waitForTimeout(2300);
      const m1 = await marks(p);
      ok(m1.length === 1 && /음악은 음악실에서 합니다/.test(m1[0].text) && m1[0].zone === 'rows' && m1[0].first && m1[0].fresh && m1[0].name === '새 공지' && m1[0].inRow && m1[0].w > .9 && m1[0].w < 2.8,
        'new notice: a notice that arrives gets a small mark at the start of its row (today\'s list, because it is for the 5th period today)', JSON.stringify(m1));
      ok(await fx(p) === 0 && await moving(p) === 0, 'new notice: when the plane has landed nothing keeps moving, and the mark stays', JSON.stringify([await fx(p), await moving(p)]));
      // 다시 그려도(분마다, 자료가 바뀔 때) 또 알리지 않는다
      await p.evaluate(() => render());
      ok(await fx(p) === 0 && (await marks(p)).length === 1, 'new notice: drawing the board again does not announce it a second time');
      // 하나 더 오면 그것만 알린다. 표시는 둘 다 남는다
      await p.click('#btn-news');
      const m2 = await marks(p);
      ok(m2.length === 2 && await fx(p) === 1 && m2.some(m => /방과후 수학 심화/.test(m.text) && m.zone === 'more-rows'), 'new notice: a second one is announced on its own, and both rows keep their marks (an undated one goes to the general list)', JSON.stringify(m2.map(m => [m.zone, m.text])));
      await p.waitForTimeout(2300);
      await fits(p, 'two new notices');
      // 표시는 공지가 10분 동안 보이고 나면 뗀다
      for (let i = 0; i < 9; i++) { await p.clock.fastForward(60000); await p.evaluate(() => render()); }
      const kept = (await marks(p)).length;
      for (let i = 0; i < 3; i++) { await p.clock.fastForward(60000); await p.evaluate(() => render()); }
      ok(kept === 2 && (await marks(p)).length === 0 && await p.evaluate(() => document.querySelectorAll('.rows li.fresh').length) === 0, 'new notice: the marks stay for ten minutes of showing, then come off', JSON.stringify([kept, (await marks(p)).length]));
      ok(p.errs.length === 0, 'new notice: no page errors', JSON.stringify(p.errs));
      await p.close();
    }
    // 테마마다 표시의 그림이 다르다. 시기별 테마는 점
    {
      const arts = {};
      for (const name of ['chalk', 'night', 'jogakbo', 'grid', 'sticker', 'crayon', 'catbox', 'haneul', 'pixel', 'xmas', 'newyear']) {
        const p = await open(T('12:35'), name);
        await p.click('#btn-news');
        await p.waitForTimeout(name === 'catbox' ? 2700 : 2300);
        const m = await marks(p), cs = await p.evaluate(() => { const e = document.querySelector('.rows .new-mark'), c = getComputedStyle(e).color.match(/[\d.]+/g).map(Number), li = e.closest('li');
          let bg = null; for (let n = li; n && !bg; n = n.parentElement) { const v = getComputedStyle(n).backgroundColor.match(/[\d.]+/g).map(Number); if (v.length < 4 || v[3] > .5) bg = v; }
          const lum = v => { const c = v.slice(0, 3).map(x => x / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
          const a = lum(c), b2 = lum(bg || [38, 50, 45]); return +((Math.max(a, b2) + .05) / (Math.min(a, b2) + .05)).toFixed(2); });
        arts[name] = m[0] && m[0].art;
        ok(m.length === 1 && m[0].first && m[0].inRow && m[0].w > .9 && m[0].w < 2.8 && p.errs.length === 0, `new notice (${name}): the mark sits inside its row`, JSON.stringify([m, p.errs]));
        if (name !== 'sticker') ok(cs >= 3, `new notice (${name}): the mark stands out from its panel`, String(cs)); // 스티커는 제 빛깔(노랑)에 흰 테두리를 두른다
        ok(await fx(p) === 0 && await moving(p) === 0, `new notice (${name}): nothing is left over the board after the cue`, String(await fx(p)));
        await fits(p, `new notice ${name}`);
        await p.close();
      }
      const base = ['chalk', 'night', 'jogakbo', 'grid', 'sticker', 'crayon', 'catbox', 'haneul', 'pixel'].map(n => arts[n]);
      ok(new Set(base).size === 9 && arts.xmas === arts.newyear && !base.includes(arts.xmas) && /<circle/.test(arts.xmas), 'new notice: each base theme draws its own mark (star, sparkle, patch, paper plane, sticker, crayon star, paw print, bird, pixel exclamation mark); season themes use a dot', JSON.stringify(Object.keys(arts).filter(k => !arts[k])));
    }
    // 알리는 방식: 고양이는 발자국이 걸어가고, 밤하늘은 별똥별, 칠판은 그 자리에 그린다
    {
      const p = await open(T('12:35'), 'catbox');
      const cat0 = await p.evaluate(() => { const c = document.querySelector('#deco [data-cat]'); return c ? [c.dataset.cat, Math.round(c.getBoundingClientRect().width)] : null; });
      await p.click('#btn-news');
      const walk = await p.evaluate(() => { const cs = [...document.querySelectorAll('#news-fx .courier')], cat = document.querySelector('#deco [data-cat]'), art = cat.ownerSVGElement;
        return { prints: cs.length, delays: cs.map(c => c.getAnimations()[0].effect.getTiming().delay), hop: art.getAnimations().filter(a => !a.animationName).length, catW: Math.round(cat.getBoundingClientRect().width) }; });
      ok(cat0 && cat0[0] === 'eat' && walk.prints >= 1 && walk.prints <= 7 && walk.delays.every((d, i) => i === 0 || d > walk.delays[i - 1]) && walk.hop === 1 && Math.abs(walk.catW - cat0[1]) <= 1,
        'new notice (catbox): the cat hops in place (it keeps its size and seat) and paw prints walk from it to the row one after another', JSON.stringify([cat0, walk]));
      await p.waitForTimeout(2700);
      ok(await fx(p) === 0 && (await marks(p)).length === 1, 'new notice (catbox): the prints fade, the paw mark stays on the row');
      await p.close();
      const q = await open(T('12:35'), 'night');
      await q.click('#btn-news');
      const star = await q.evaluate(() => { const c = document.querySelector('#news-fx .courier'); return c ? { tail: c.querySelectorAll('linearGradient').length, ms: c.getAnimations()[0].effect.getTiming().duration } : null; });
      ok(star && star.tail === 1 && star.ms < 1000, 'new notice (night): a shooting star with a fading tail falls to the row in under a second', JSON.stringify(star));
      await q.close();
      const x = await open(T('12:35'), 'pixel');
      await x.click('#btn-news');
      const blink = await x.evaluate(() => { const m = document.querySelector('.rows .new-mark'), a = m && m.getAnimations().filter(v => !v.animationName)[0]; if (!a) return null; const k = a.effect.getKeyframes();
        return { props: [...new Set(k.flatMap(f => Object.keys(f).filter(v => !['offset', 'easing', 'composite', 'computedOffset'].includes(v))))].join(), ease: a.effect.getTiming().easing, ms: a.effect.getTiming().duration, last: k[k.length - 1].opacity, flying: document.querySelectorAll('#news-fx .courier').length }; });
      ok(blink && blink.props === 'opacity' && /^steps\(/.test(blink.ease) && blink.ms <= 1000 && blink.last === '1' && blink.flying === 0, 'new notice (pixel): the exclamation mark blinks on in steps, nothing flies over the board', JSON.stringify(blink));
      await x.close();
      const r = await open(T('12:35'), 'chalk');
      await r.click('#btn-news');
      const drawn = await r.evaluate(() => { const m = document.querySelector('.rows .new-mark'), ink = m.querySelector('.ink'); return { fx: document.querySelectorAll('#news-fx .courier').length, ink: ink.getAnimations().length, props: Object.keys(ink.getAnimations()[0].effect.getKeyframes()[0]).filter(k => /stroke/.test(k)).sort().join() }; });
      ok(drawn.fx === 0 && drawn.ink === 1 && drawn.props === 'strokeDasharray,strokeDashoffset', 'new notice (chalk): the star is drawn in place with chalk, nothing flies', JSON.stringify(drawn));
      await r.close();
    }
    // 수업 중 가려 둔 동안에 온 공지는 알림판이 열릴 때 알린다. 등교 전에도 미룬다
    {
      const p = await open(T('10:50'), 'grid');
      ok(!(await vis(p, '#widget')) && await vis(p, '#btn-show'), 'new notice: (class time, the board is covered)');
      await p.click('#btn-news');
      await p.waitForTimeout(200);
      ok(await fx(p) === 0 && (await marks(p)).length === 0, 'new notice: nothing is announced while the board is covered', String(await fx(p)));
      await p.click('#btn-show');
      const shown = await fx(p), m = await marks(p);
      ok(shown === 1 && m.length === 1, 'new notice: it is announced when the board is opened', JSON.stringify([shown, m.length]));
      await p.waitForTimeout(2300);
      await p.close();
      const q = await open(T('07:30'), 'grid');
      await q.click('#btn-news');
      const early = [await fx(q), (await marks(q)).length];
      await q.clock.setFixedTime(T('08:05')); await q.evaluate(() => render());
      ok(early[0] === 0 && early[1] === 1 && await fx(q) === 1, 'new notice: before school (more than 40 minutes before the 1st period) the mark waits quietly; the cue plays once students are in', JSON.stringify([early, await fx(q)]));
      await q.close();
      // 큰 창(학급 달력)이 덮고 있는 동안에도 미룬다
      const c = await open(T('12:35'), 'grid');
      await c.evaluate(() => document.getElementById('btn-cal').click()); await c.waitForTimeout(450);
      await c.click('#btn-news');
      const under = await fx(c);
      await c.evaluate(() => document.getElementById('btn-cal').click()); await c.waitForTimeout(600);
      await c.evaluate(() => render());
      ok(under === 0 && await fx(c) === 1, 'new notice: it waits while the class calendar covers the notices, and plays when the board is back', JSON.stringify([under, await fx(c)]));
      await c.close();
    }
    // 움직임을 줄이라고 한 기기: 표시만 두고 아무것도 움직이지 않는다
    {
      const p = await open(T('12:35'), 'grid', { reducedMotion: 'reduce' });
      await p.click('#btn-news');
      ok((await marks(p)).length === 1 && await fx(p) === 0 && await moving(p) === 0, 'new notice: with reduced motion only the mark appears', JSON.stringify([await fx(p), await moving(p)]));
      await p.close();
    }

    // ---- 2) 특별한 날 (예시 자료: 오늘 생일인 친구가 있다. 방학식과 시험 끝나는 날은 앱 화면 검사에서 자료를 넣어 본다) ----
    const days = p => p.evaluate(() => { const box = document.querySelector('#day-art'), head = document.querySelector('#head').getBoundingClientRect(), date = document.querySelector('#date').getBoundingClientRect(), r = box.getBoundingClientRect();
      return { shown: !box.hidden && r.width > 0, kinds: [...box.querySelectorAll('svg')].map(s => s.dataset.day).join(), names: [...box.querySelectorAll('svg')].map(s => s.getAttribute('aria-label')).join(),
        after: r.left >= date.right - 1, inHead: r.top >= head.top - 1 && r.bottom <= head.bottom + 1, gap: +((r.left - date.right) / head.width * 100).toFixed(2), size: +(r.height / head.width * 100).toFixed(2), moves: box.getAnimations({ subtree: true }).length }; });
    {
      const p = await open(T('12:35'), 'chalk'); // 12월 10일 목요일
      const d1 = await days(p);
      ok(d1.shown && d1.kinds === 'cake' && d1.names === '생일' && d1.after && d1.inHead && d1.gap < 2.5 && d1.size > 1.6 && d1.size < 2.6 && d1.moves === 0, 'special day: on a classmate\'s birthday a cake is drawn right after the date (it does not move)', JSON.stringify(d1));
      // 머리줄의 그림(正 자)은 그날의 그림을 피해 그린다
      const clear = await p.evaluate(() => { const a = document.querySelector('#day-art').getBoundingClientRect(), boxes = [...document.querySelectorAll('#deco svg > *')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0); return boxes.length > 0 && boxes.every(r => r.left >= a.right - 1); });
      ok(clear, 'special day: the header drawing of the theme keeps clear of it');
      await st(p, 'nobday');
      const d2 = await days(p);
      ok(!d2.shown && d2.kinds === '', 'special day: an ordinary Thursday with no birthday draws nothing', JSON.stringify(d2));
      await fits(p, 'special day, Thursday');
      await p.close();
      const f = await open(T('12:35', 11), 'chalk'); // 12월 11일 금요일
      const d3 = await days(f);
      ok(d3.kinds === 'cake,notes' && d3.names === '생일,금요일' && d3.inHead, 'special day: on a Friday music notes join the cake', JSON.stringify(d3));
      await st(f, 'nobday');
      ok((await days(f)).kinds === 'notes', 'special day: a Friday alone draws the notes', JSON.stringify(await days(f)));
      await fits(f, 'special day, Friday');
      ok(f.errs.length === 0, 'special day: no page errors', JSON.stringify(f.errs));
      await f.close();
      // 고양이는 생일에 고깔모자를 쓴다. 다른 자세에서도 머리 위에 있다
      const c = await open(T('12:35'), 'catbox');
      const hat = () => c.evaluate(() => { const h = document.querySelector('#deco [data-hat]'), cat = document.querySelector('#deco [data-cat]'), board = document.querySelector('.board').getBoundingClientRect();
        if (!h) return { pose: cat && cat.dataset.cat };
        const r = h.getBoundingClientRect(), cr = cat.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        return { pose: cat.dataset.cat, in: r.top >= board.top, onCat: cat.contains(h), above: y < cr.top + cr.height * .45 && x > cr.left && x < cr.right }; });
      const h1 = await hat();
      await c.clock.setFixedTime(T('10:35')); await c.evaluate(() => render());
      const h2 = await hat();
      await st(c, 'nobday');
      const h3 = await hat();
      ok(h1.pose === 'eat' && h1.in && h1.onCat && h1.above && h2.pose === 'loaf' && h2.in && h2.above && h3.pose === 'loaf' && h3.in === undefined, 'special day (catbox): the cat wears a party hat on a birthday, whatever it is doing, and takes it off on other days', JSON.stringify([h1, h2, h3]));
      ok(c.errs.length === 0, 'special day (catbox): no page errors', JSON.stringify(c.errs));
      await c.close();
      // 모든 테마에서 머리줄 안에 들고 글자와 겹치지 않는다. 빛깔은 머리줄의 D-day 숫자 빛깔
      for (const name of ['night', 'jogakbo', 'grid', 'sticker', 'crayon', 'catbox', 'haneul', 'pixel', 'xmas', 'exam', 'summer', 'hangawi']) {
        const q = await open(T('12:35', 11), name);
        const d = await days(q);
        const tone = await q.evaluate(() => { const s = document.querySelector('#day-art .a'), d = document.querySelector('#ddays b'); return [getComputedStyle(s).stroke, d ? getComputedStyle(d).color : '']; });
        ok(d.kinds === 'cake,notes' && d.after && d.inHead && tone[0] === tone[1] && q.errs.length === 0, `special day (${name}): two drawings sit in the header in the header's own accent colour`, JSON.stringify([d, tone, q.errs]));
        await fits(q, `special day ${name}`);
        await q.close();
      }
      // 좁은 화면에서 머리줄이 넘치면 그림부터 뺀다
      for (const width of [760, 390]) {
        const n = await b.newPage({ viewport: { width, height: 1000 } });
        await n.clock.install({ time: T('12:35', 11) });
        await n.goto(FILE); await n.evaluate(() => document.fonts.ready);
        const over = await n.evaluate(() => { const h = document.querySelector('#head'); return h.scrollWidth > h.clientWidth + 1; });
        ok(!over, `[${width}] special day: the header never overflows (the drawings give way first)`, JSON.stringify(await days(n)));
        await fits(n, `special day ${width}`);
        await n.close();
      }
    }

    // ---- 3) 구석 그림 누르기 ----
    {
      const foot = p => p.evaluate(() => { const f = document.querySelector('#deco-foot'); f.scrollIntoView({ block: 'center' }); const r = f.getBoundingClientRect(), s = f.querySelector('svg');
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), dock = document.querySelector('#dock').getBoundingClientRect();
        const btns = [...document.querySelectorAll('.foot-end > *')].filter(e => !e.hidden && e.getBoundingClientRect().width > 0);
        const pad = Math.abs(parseFloat(getComputedStyle(f, '::after').left)) || 0; // 누르는 자리는 그림보다 조금 넓다
        // 단추 한가운데를 누르면 그 단추가 받는다(그림의 누르는 자리가 덮지 않는다)
        const own = btns.every(e => { const q = e.getBoundingClientRect(), h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!h && (h === e || e.contains(h)); });
        return { shown: !f.hidden && r.width > 0, svg: !!s, hit: !!hit && f.contains(hit), taps: +(f.dataset.taps || 0), moves: s ? s.getAnimations({ subtree: true }).filter(a => !a.animationName).length + (s.getAnimations().filter(a => !a.animationName).length ? 0 : 0) : 0,
          clear: btns.every(e => e.getBoundingClientRect().left >= r.right + pad - 1) && (dock.width === 0 || dock.right <= r.left - pad + 1), own, pad: +pad.toFixed(1), w: +(r.width / document.querySelector('.board').clientWidth * 100).toFixed(1) }; });
      const press = async p => { await p.locator('#deco-foot').scrollIntoViewIfNeeded(); const r = await p.locator('#deco-foot').boundingBox(); await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2); };
      // 제 움직임이 있는 그림 넷 (칠판과 모눈종이에는 구석 그림이 새로 놓였다)
      for (const [name, part, what] of [['chalk', '.pat', 'the eraser pats and chalk dust rises'], ['grid', '.cmp', 'the compass swings on its needle and draws an arc'], ['catbox', '.kit-head', 'the kitten ducks into the box and looks out again'], ['haneul', '.sky-fly', 'one sparrow flies up and comes back'], ['pixel', '.lid', 'the lid of the treasure chest lifts and a coin pops out']]) {
        const p = await open(T('12:35'), name);
        const f0 = await foot(p);
        ok(f0.shown && f0.svg && f0.hit && f0.clear && f0.own && f0.taps === 0 && f0.moves === 0, `corner tap (${name}): the corner drawing is there, can be pressed, and its press area keeps off the buttons and the app row`, JSON.stringify(f0));
        await press(p);
        const f1 = await foot(p), own = await p.evaluate(s => { const e = document.querySelector('#deco-foot ' + s); return e ? e.getAnimations().filter(a => !a.animationName).map(a => [...new Set(a.effect.getKeyframes().flatMap(f => Object.keys(f).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k))))].sort().join()) : null; }, part);
        ok(f1.taps === 1 && own && own.length === 1 && own[0] === 'transform' && f1.moves >= 1, `corner tap (${name}): ${what}`, JSON.stringify([f1, own]));
        await press(p); // 움직이는 동안에는 다시 눌러도 겹치지 않는다
        const f2 = await foot(p);
        ok(f2.taps === 1 && f2.moves === f1.moves, `corner tap (${name}): pressing again while it moves does nothing`, JSON.stringify(f2));
        await p.waitForTimeout(1900);
        const f3 = await foot(p);
        await press(p);
        ok(f3.moves === 0 && (await foot(p)).taps === 2, `corner tap (${name}): it comes to rest, and can be pressed again`, JSON.stringify(f3));
        ok(p.errs.length === 0, `corner tap (${name}): no page errors`, JSON.stringify(p.errs));
        await p.close();
      }
      // 그 밖의 그림은 통째로 살짝 들썩인다 (조각보에는 실패가 새로 놓였다)
      for (const name of ['jogakbo', 'night', 'sticker', 'crayon', 'xmas', 'newyear', 'dokdo', 'exam']) {
        const p = await open(T('12:35'), name);
        const f0 = await foot(p);
        await press(p);
        const f1 = await foot(p), whole = await p.evaluate(() => { const s = document.querySelector('#deco-foot svg'), a = s.getAnimations().filter(x => !x.animationName)[0]; if (!a) return null; const k = a.effect.getKeyframes();
          return { ms: a.effect.getTiming().duration, back: k[k.length - 1].transform, props: [...new Set(k.flatMap(f => Object.keys(f).filter(x => !['offset', 'easing', 'composite', 'computedOffset'].includes(x))))].join() }; });
        ok(f0.shown && f0.hit && f0.clear && f0.own && f1.taps === 1 && whole && whole.ms <= 800 && whole.props === 'transform' && /^translateY\(0(px)?\) rotate\(0deg\)$/.test(whole.back), `corner tap (${name}): the drawing gives a small hop and settles where it was`, JSON.stringify([f0, f1, whole]));
        await p.waitForTimeout(900);
        ok((await foot(p)).moves === 0 && p.errs.length === 0, `corner tap (${name}): it comes to rest`, JSON.stringify(p.errs));
        await p.close();
      }
      // 수업 중 가려 둔 동안에는 그림이 없다. 움직임을 줄이라고 한 기기에서는 눌러도 움직이지 않는다
      const c = await open(T('10:50'), 'chalk');
      ok(!(await vis(c, '#deco-foot')), 'corner tap: no corner drawing while the board is covered');
      await c.close();
      const r = await open(T('12:35'), 'chalk', { reducedMotion: 'reduce' });
      await press(r);
      const fr = await foot(r);
      ok(fr.shown && fr.taps === 0 && fr.moves === 0, 'corner tap: with reduced motion a press moves nothing', JSON.stringify(fr));
      await r.close();
    }
  }

  console.log('[pixel theme]');
  {
    // 도트 게임 바탕 테마: 판은 도트 창이고, 머리줄의 체력 하트는 교시가 끝날 때마다 하나씩 비었다가 점심시간에 다시 찬다. 아래 구석에는 보물 상자
    // 시간표(12월 10일 목요일): 1교시 08:40, 2교시 09:40, 3교시 10:40, 4교시 11:40, 점심 12:30~13:20, 5교시 13:20, 6교시 14:20, 7교시 15:20(16:10 끝). 한 교시는 50분
    const T = (hm, day = 10) => new Date(2026, 11, day, +hm.slice(0, 2), +hm.slice(3), 20);
    const open = async (when, width = 1400, opts = {}) => {
      const p = await b.newPage({ viewport: { width, height: 1000 }, ...opts });
      p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); p.on('console', m => m.type() === 'error' && p.errs.push(m.text()));
      await p.clock.install({ time: when });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', 'pixel');
      if (await vis(p, '#btn-show')) await p.click('#btn-show'); // 수업 중이면 알림판을 열어 놓고 본다
      return p;
    };
    const move = async (p, when) => { await p.clock.setFixedTime(when); await p.evaluate(() => render()); if (await vis(p, '#btn-show')) await p.click('#btn-show'); };
    const hp = p => p.evaluate(() => {
      const s = document.querySelector('#deco svg[data-live="hp"]');
      if (!s) return null;
      const hs = [...s.querySelectorAll('[data-heart]')], B = document.querySelector('.board'), u = B.clientWidth / 100, cell = +s.querySelector('[data-heart] rect').getAttribute('height');
      const head = document.querySelector('#head'), end = head.querySelector('.head-end'), seen = e => !e.hidden && e.getBoundingClientRect().width > 0;
      const left = Math.max(...[...head.children].filter(e => e !== end && e.id !== 'deco' && seen(e)).map(e => e.getBoundingClientRect().right)), right = Math.min(...[...end.children].filter(seen).map(e => e.getBoundingClientRect().left));
      const boxes = [...s.children].map(e => e.getBoundingClientRect());
      return { hp: +s.dataset.hp, max: +s.dataset.max, clear: +s.dataset.clear, order: hs.map(h => h.dataset.heart).join(''), star: s.querySelectorAll('[data-star]').length, cell: Math.round(cell * 19.2 * 20) / 20,
        inside: boxes.every(r => r.left >= left - 1 && r.right <= right + 1), starLeft: !s.querySelector('[data-star]') || s.querySelector('[data-star]').getBoundingClientRect().right <= hs[0].getBoundingClientRect().left + 1,
        crisp: s.getAttribute('shape-rendering'), svgs: document.querySelectorAll('#deco svg').length, moves: document.getAnimations().length };
    });
    {
      const p = await open(T('08:20'));
      for (const [tm, left, clear, why] of [['08:20', 7, 0, 'before the first period every heart is full'], ['09:29', 7, 0, 'still full one minute before the first period ends'], ['09:31', 6, 0, 'one heart empties when the first period ends'],
        ['10:35', 5, 0, 'two are empty after two periods'], ['12:29', 4, 0, 'three are empty by the end of the morning (the fourth period is still on)'], ['12:31', 7, 0, 'lunch fills them all again'],
        ['13:25', 7, 0, 'still full while the fifth period is on'], ['14:11', 6, 0, 'one empties after the first afternoon period'], ['15:11', 5, 0, 'two are empty after two afternoon periods'],
        ['16:11', 4, 1, 'after the last period a star marks the day cleared, and the hearts left stay as they are'], ['18:30', 4, 1, 'and it stays so in the evening']]) {
        await move(p, T(tm));
        const h = await hp(p);
        ok(h && h.max === 7 && h.hp === left && h.order === '1'.repeat(left) + '0'.repeat(7 - left) && h.clear === clear && h.star === clear && h.starLeft && h.inside && h.svgs === 1 && h.moves === 0,
          `pixel hearts at ${tm}: ${why}`, JSON.stringify(h));
      }
      const h = await hp(p);
      ok(h.crisp === 'crispEdges' && [2, 3, 4].includes(h.cell), 'pixel hearts: drawn in whole dots (a cell is 2, 3 or 4 px on a 1920 px board) with crisp edges', JSON.stringify(h));
      await fits(p, 'pixel after school');
      ok(p.errs.length === 0, 'pixel hearts: no page errors through the day', JSON.stringify(p.errs));
      await p.close();
    }
    {
      // 시계가 가면 다시 열지 않아도 바뀐다
      const p = await open(T('09:29'));
      const a = await hp(p);
      await p.clock.runFor(2 * 60000);
      if (await vis(p, '#btn-show')) await p.click('#btn-show');
      const c = await hp(p);
      ok(a && a.hp === 7 && c && c.hp === 6, 'pixel hearts: a heart empties by itself when the period ends (no reload)', JSON.stringify([a, c]));
      await p.close();
      // 단축수업 날과 모의고사 날에도 그날의 교시 수만큼
      const s = await open(T('10:35'));
      await st(s, 'short');
      const sh = await hp(s);
      ok(sh && sh.max === 7 && sh.order.length === 7 && sh.inside, 'pixel on a short day: one heart for each period of that day', JSON.stringify(sh));
      await st(s, 'short', false); await st(s, 'mock');
      const mk = await hp(s);
      const rows = await s.evaluate(() => document.querySelectorAll('#mock-tt li').length);
      ok(mk === null || (mk.max >= 1 && mk.order.length === mk.max && mk.inside), 'pixel on a mock-exam day: hearts follow that day\'s periods (or none)', JSON.stringify([mk, rows]));
      await fits(s, 'pixel mock exam');
      ok(s.errs.length === 0, 'pixel: no page errors on a short day and a mock-exam day', JSON.stringify(s.errs));
      await s.close();
    }
    {
      // 판과 단추: 각지고, 바깥의 검은 줄(네 쪽으로 한 칸씩 민 그림자)과 안쪽의 밝은 줄(바탕에 그린 여덟 겹)이 있다
      const p = await open(T('10:35'));
      const look = () => p.evaluate(() => {
        const B = document.querySelector('.board'), seen = e => !e.closest('[hidden]') && e.getBoundingClientRect().width > 0;
        const all = [...B.querySelectorAll('.zone, .dock, .small-btn, button, .urgent, .meal-tag, .frame, .set-pop, .form, .play.big, input, select')].filter(seen);
        const round = all.filter(e => parseFloat(getComputedStyle(e).borderTopLeftRadius) > 0).map(e => e.id || e.className || e.tagName);
        const win = e => { const z = getComputedStyle(e); return [(z.boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length, z.backgroundImage === 'none' ? 0 : z.backgroundImage.split('gradient').length - 1, z.backgroundRepeat.split(',')[0].trim()].join(); };
        const zones = [...B.querySelectorAll('#widget .zone')].filter(seen), now = B.querySelector('.tt .now'), no = now && now.querySelector('.no'), before = no && getComputedStyle(no, '::before');
        return { n: all.length, round, zones: zones.length, wins: [...new Set(zones.map(win))].join('|'), dock: (getComputedStyle(B.querySelector('#dock')).boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length,
          btn: (getComputedStyle(B.querySelector('#btn-settings')).boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length, now: now ? (getComputedStyle(now).boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length : -1,
          cursor: before ? [before.backgroundImage.startsWith('url("data:image/svg+xml'), before.display, parseFloat(before.width) > 0 && parseFloat(before.height) > parseFloat(before.width)].join() : '',
          others: [...B.querySelectorAll('.tt li:not(.now) .no')].filter(seen).every(e => getComputedStyle(e, '::before').content === 'none'),
          back: getComputedStyle(B, '::before').backgroundImage.split('gradient').length - 1, px: getComputedStyle(document.documentElement).getPropertyValue('--px').trim() };
      });
      const k = await look();
      ok(k.n > 15 && k.round.length === 0, 'pixel: nothing on the board is rounded (panels, app row, buttons, tags)', JSON.stringify(k.round));
      ok(k.zones >= 6 && k.wins === '4,8,no-repeat' && k.dock === 4 && k.btn === 4, 'pixel: every panel is a pixel window (a dark outline of four hard shadows that leaves the corners notched, a light rim of eight background layers); the app row and buttons carry the same outline', JSON.stringify(k));
      ok(k.now === 4 && k.cursor === 'true,inline-block,true' && k.others, 'pixel: a small arrow cursor stands before the name of the current period only', JSON.stringify(k));
      ok(k.back === 2, 'pixel: a faint checker of dots behind the panels', JSON.stringify(k.back));
      // 창으로 뜨는 것들도 같은 생김새
      await p.click('#btn-settings');
      const set = await p.evaluate(() => { const e = document.querySelector('.set-pop'), z = getComputedStyle(e); return [parseFloat(z.borderTopLeftRadius), (z.boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length, [...e.querySelectorAll('button')].every(b => parseFloat(getComputedStyle(b).borderTopLeftRadius) === 0)]; });
      ok(set[0] === 0 && set[1] === 4 && set[2], 'pixel: the settings pop-up is a pixel window too', JSON.stringify(set));
      await p.click('#btn-settings');
      await sec(p, 'play', true);
      await p.click('#btn-play');
      const play = await p.evaluate(() => { const e = document.querySelector('.play.big'); if (!e) return null; const z = getComputedStyle(e); return [parseFloat(z.borderTopLeftRadius), (z.boxShadow.match(/rgb\(10, 6, 19\)/g) || []).length, z.backgroundImage.split('gradient').length - 1,
        [...e.querySelectorAll('button, canvas')].filter(b => b.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(b).borderTopLeftRadius) > 0).length]; });
      ok(play && play[0] === 0 && play[1] === 4 && play[2] === 8 && play[3] === 0, 'pixel: the mini-game window is a pixel window, and nothing inside it is rounded', JSON.stringify(play));
      await fits(p, 'pixel with the game window');
      ok(p.errs.length === 0, 'pixel windows: no page errors', JSON.stringify(p.errs));
      await p.close();
    }
    {
      // 보물 상자: 쉬는 동안에는 금화가 보이지 않고, 누르면 뚜껑이 뚝뚝 끊어 올라가고 금화가 튀어 올랐다가 들어간다
      const p = await open(T('12:35'));
      const chest = () => p.evaluate(() => { const s = document.querySelector('#deco-foot svg'), lid = s.querySelector('.lid'), coin = s.querySelector('.coin'), own = e => e.getAnimations().filter(a => !a.animationName);
        const ease = e => own(e).flatMap(a => a.effect.getKeyframes().map(f => f.easing)).filter(v => /^steps\(/.test(v)).length;
        return { coin: getComputedStyle(coin).opacity, lid: own(lid).length, coins: own(coin).length, steps: ease(lid) + ease(coin), ms: Math.max(0, ...own(lid).map(a => a.effect.getTiming().duration)), crisp: s.getAttribute('shape-rendering'), rects: s.querySelectorAll('rect').length, text: s.querySelectorAll('text').length }; });
      const c0 = await chest();
      ok(c0.coin === '0' && c0.lid === 0 && c0.coins === 0 && c0.crisp === 'crispEdges' && c0.rects > 30 && c0.text === 0, 'pixel chest: a small treasure chest of square dots, shut, with no coin showing', JSON.stringify(c0));
      await p.locator('#deco-foot').scrollIntoViewIfNeeded();
      const r = await p.locator('#deco-foot').boundingBox();
      await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
      const c1 = await chest();
      ok(c1.lid === 1 && c1.coins === 1 && c1.steps >= 3 && c1.ms <= 1500, 'pixel chest: pressed, the lid lifts and a coin pops out, moving in steps like a sprite', JSON.stringify(c1));
      await p.waitForTimeout(1700);
      const c2 = await chest();
      ok(c2.coin === '0' && c2.lid === 0 && c2.coins === 0, 'pixel chest: the coin drops back in and the lid shuts', JSON.stringify(c2));
      ok(p.errs.length === 0, 'pixel chest: no page errors', JSON.stringify(p.errs));
      await p.close();
    }
    {
      // 가림판: 밤의 언덕 위에 뜬 창에 지금 교시와 과목, 그 위에 체력 하트. 교시가 바뀌면 따라 바뀐다
      const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
      p.errs = []; p.on('pageerror', e => p.errs.push(String(e)));
      await p.clock.install({ time: T('10:50') });
      await p.goto(FILE); await p.evaluate(() => document.fonts.ready);
      await p.selectOption('#theme-pick', 'pixel');
      const cover = () => p.evaluate(() => { const C = document.querySelector('#cover-art'), s = C.querySelector('svg'); if (!s || C.hidden) return null; const m = s.querySelector('[data-main]'), n = s.querySelector('[data-now]'), B = document.querySelector('.board'), u = B.clientWidth / 100;
        const R = e => e.getBoundingClientRect(), mr = R(m), top = R(B).top + B.clientTop, room = s.dataset.room.split(' ').map(Number), stars = [...s.querySelectorAll('[data-scatter] > *')].map(R);
        return { name: s.dataset.cover, quest: m.dataset.quest, words: n ? [...n.querySelectorAll('tspan')].map(t => t.textContent).join(' ') : '', full: m.querySelectorAll('[data-heart="1"]').length, empty: m.querySelectorAll('[data-heart="0"]').length,
          inRoom: (mr.top - top) / u >= room[0] - .1 && (mr.bottom - top) / u <= room[1] + .1, centred: Math.abs((mr.left + mr.right) / 2 - (R(B).left + B.clientLeft + B.clientWidth / 2)) < u,
          stars: stars.length, starsOff: stars.every(r => r.right < mr.left || r.left > mr.right || r.bottom < mr.top || r.top > mr.bottom), land: !!s.querySelector('[data-land]'), moves: C.getAnimations({ subtree: true }).length,
          fits: n ? R(n).left >= mr.left && R(n).right <= mr.right : true }; });
      const c3 = await cover();
      ok(c3 && c3.name === 'pixel' && c3.quest === '3' && c3.words === '3교시 영어' && c3.full === 5 && c3.empty === 2 && c3.inRoom && c3.centred && c3.fits && c3.land && c3.moves === 0,
        'pixel cover in the 3rd period: a game window names the period and subject, five of seven hearts above it, hills and ground below; nothing moves', JSON.stringify(c3));
      ok(c3.stars >= 8 && c3.starsOff, 'pixel cover: pixel stars are scattered round the window, none behind it', JSON.stringify([c3.stars, c3.starsOff]));
      await p.clock.setFixedTime(T('11:50')); await p.evaluate(() => render());
      const c4 = await cover();
      ok(c4 && c4.quest === '4' && c4.words === '4교시 한국사' && c4.full === 4 && c4.empty === 3, 'pixel cover in the 4th period: the window and the hearts follow the period', JSON.stringify(c4));
      // 과목 이름이 길어도 창 안에 든다
      await p.clock.setFixedTime(T('14:30')); await p.evaluate(() => render());
      const c6 = await cover();
      ok(c6 && c6.quest === '6' && /^6교시 /.test(c6.words) && c6.fits && c6.full === 6, 'pixel cover in the 6th period (a four-letter subject): the words stay inside the window, six hearts after the lunch refill', JSON.stringify(c6));
      ok(p.errs.length === 0, 'pixel cover: no page errors', JSON.stringify(p.errs));
      await p.close();
    }
    {
      // 움직임을 줄이라고 한 기기: 상자를 눌러도 움직이지 않고, 새 공지 표시는 깜빡임 없이 붙는다
      const p = await open(T('12:35'), 1400, { reducedMotion: 'reduce' });
      await p.locator('#deco-foot').scrollIntoViewIfNeeded();
      const r = await p.locator('#deco-foot').boundingBox();
      await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
      await p.click('#btn-news');
      const q = await p.evaluate(() => ({ foot: document.querySelector('#deco-foot svg').getAnimations({ subtree: true }).length, marks: document.querySelectorAll('.rows .new-mark').length, anim: document.getAnimations().length }));
      ok(q.foot === 0 && q.marks === 1 && q.anim === 0, 'pixel with reduced motion: the chest stays shut and the new-notice mark appears without blinking', JSON.stringify(q));
      await p.close();
    }
    // 좁은 화면: 하트가 작아지거나 빠지고, 글자와 겹치지 않는다
    for (const width of [760, 1000]) {
      const p = await open(T('10:35'), width);
      const h = await hp(p);
      ok(h === null ? await p.evaluate(() => document.querySelectorAll('#deco svg').length) === 0 : h.inside && [2, 3, 4].includes(h.cell) && h.order === '1111100', `[${width}] pixel: the hearts shrink by whole dots to fit the header gap, or are left out`, JSON.stringify(h));
      await fits(p, `pixel ${width}`);
      await p.close();
    }
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
})();
