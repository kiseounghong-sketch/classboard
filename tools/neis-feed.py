#!/usr/bin/env python3
"""급식과 학사일정을 나이스에서 받아, 입력 페이지 주소에 함께 올릴 파일(neis.json)로 만든다.

칠판은 학교 인터넷 때문에 나이스(open.neis.go.kr)에 직접 닿지 못하는 일이 많다. 그래서 깃허브(워크플로)가 날마다 대신 받아
입력 페이지와 같은 곳에 올려 두고, 칠판 화면(board.html)은 그 파일을 읽는다. 칠판은 화면 파일을 받는 주소만 닿으면 된다.

    NEIS_SCHOOL="교육청코드,학교코드" python3 tools/neis-feed.py --out web/neis.json --keep https://<주소>/neis.json

무엇으로 만드는지는 차례대로 본다.
  1. 워크플로를 손으로 돌리면서 넘긴 파일 내용(inputs.feed). 다른 곳에서 미리 받아 둔 것을 바로 올릴 때 쓴다.
  2. 환경 변수 NEIS_SCHOOL("B10,1234567"처럼 교육청 코드와 학교 코드)이 있으면 나이스에서 새로 받는다.
  3. 둘 다 없거나 받지 못했으면 --keep 주소에 지금 올라 있는 파일을 그대로 다시 쓴다(지난 날짜만 덜어 낸다).
어느 것도 안 되면 파일을 만들지 않는다. 어느 경우에도 실패로 끝나지 않는다(게시를 막지 않으려고).

- 만든 파일에는 학교 이름과 코드가 없다. 음식 이름과 일정 이름, 날짜만 있다.
- 학교 코드는 화면에 찍지 않는다(공개 저장소의 실행 기록에 남지 않게). NEIS_SCHOOL 은 저장소의 비밀값(Secrets)으로 둔다.
- 인증키 없이 받는다: 급식은 하루씩, 학사일정은 5줄 안에 들 때까지 기간을 나눠 묻는다(tools/neis-seed.py 와 같은 방법).
"""
import argparse
import datetime as dt
import importlib.util
import json
import os
import re
import sys
import urllib.request

KST = dt.timezone(dt.timedelta(hours=9))
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_BYTES = 300_000

_spec = importlib.util.spec_from_file_location("neis_seed", os.path.join(os.path.dirname(os.path.abspath(__file__)), "neis-seed.py"))
seed = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(seed)


def clean_dish(raw):
    """급식표의 표시를 떼고 음식 이름만 남긴다 (앱의 Meals.cleanDish 와 같다)."""
    s = re.sub(r"\(\s*\d+(\s*[.,]\s*\d+)*\s*[.,]?\s*\)", "", raw)                        # 알레르기 번호 (5.6.13)
    s = re.sub(r"\(\s*\d+(\.\d+)?\s*(g|kg|ml|l|개|입)\s*\)", "", s, flags=re.IGNORECASE)  # 양 (70g)
    s = re.sub(r"\(([가-힣]|급식|완제|완제품|자율|선택)\)", "", s)                         # 조리·배식 표시 (초) (급식)
    s = re.sub(r"(?<=\S)\[[^\]]{1,4}\]", "", s)                                          # 이름 뒤에 붙은 [완]
    s = re.sub(r"[①-⑳]", "", s)
    s = s.replace("[", "").replace("]", "")
    return re.sub(r"\s+", " ", s).strip().strip("*#@., ")


def day_from_rows(rows):
    """나이스의 급식 줄들(조식·중식·석식)에서 점심과 저녁을 꺼낸다."""
    out = {"lunch": [], "dinner": []}
    for r in rows:
        dishes = [d for d in (clean_dish(x) for x in re.split(r"<br\s*/?>", r.get("DDISH_NM", ""))) if d]
        kind = r.get("MMEAL_SC_NM", "").strip()
        if kind == "중식":
            out["lunch"] = dishes
        elif kind == "석식":
            out["dinner"] = dishes
    return out


def event_from_row(r):
    """나이스의 학사일정 한 줄을 앱이 저장하는 모양(d 날짜, n 이름, o 쉬는 날, g 해당 학년)으로 바꾼다."""
    raw = r.get("AA_YMD", "")
    if not re.match(r"^\d{8}$", raw):
        return None
    name = re.sub(r"\s+", " ", r.get("EVENT_NM", "")).strip()
    if not name:
        return None
    grades = [i + 1 for i, k in enumerate(["ONE", "TW", "THREE"]) if r.get(f"{k}_GRADE_EVENT_YN", "").strip() == "Y"]
    return {"d": f"{raw[:4]}-{raw[4:6]}-{raw[6:]}", "n": name, "o": r.get("SBTR_DD_SC_NM", "").strip() in ("휴업일", "공휴일"), "g": grades}


def tidy(obj, today):
    """파일의 모양을 확인하고 오늘 이전 날짜를 덜어 낸다. 모양이 틀리면 None."""
    if not isinstance(obj, dict):
        return None

    def names(v):
        return [s.strip()[:40] for s in v if isinstance(s, str) and s.strip()][:30] if isinstance(v, list) else []

    floor = today.isoformat()
    meals = {}
    src = obj.get("meals")
    for k in sorted(src if isinstance(src, dict) else {}):
        m = src[k]
        if isinstance(k, str) and DATE.match(k) and k >= floor and isinstance(m, dict):
            day = {"lunch": names(m.get("lunch")), "dinner": names(m.get("dinner"))}
            if day["lunch"] or day["dinner"]:
                meals[k] = day
    sc = obj.get("schedule") if isinstance(obj.get("schedule"), dict) else {}
    events = []
    for e in sc.get("events") if isinstance(sc.get("events"), list) else []:
        if not (isinstance(e, dict) and isinstance(e.get("d"), str) and DATE.match(e["d"]) and isinstance(e.get("n"), str) and e["n"].strip()):
            continue
        if e["d"] < floor:
            continue
        g = e.get("g") if isinstance(e.get("g"), list) else []
        events.append({"d": e["d"], "n": re.sub(r"\s+", " ", e["n"]).strip()[:60], "o": e.get("o") is True, "g": sorted({x for x in g if isinstance(x, int) and 1 <= x <= 6})})
    events.sort(key=lambda e: (e["d"], e["n"]))
    end = sc.get("to") if isinstance(sc.get("to"), str) and DATE.match(sc.get("to", "")) else floor
    made = obj.get("madeAt") if isinstance(obj.get("madeAt"), str) else ""
    return {"v": 1, "madeAt": made[:40], "meals": dict(list(meals.items())[:400]),
            "schedule": {"from": floor, "to": max(end, floor), "events": events[:1500]}}


def fresh(office, code, today, days):
    """나이스에서 새로 받는다."""
    end = today + dt.timedelta(days=days - 1)
    meals = {d: day_from_rows(rows) for d, rows in seed.meals(office, code, today, end).items()}
    rows = seed.schedule(office, code, today, end)
    events = [e for e in (event_from_row(r) for r in rows) if e]
    return tidy({"madeAt": dt.datetime.now(KST).isoformat(timespec="minutes"), "meals": meals,
                 "schedule": {"to": end.isoformat(), "events": events}}, today)


def given():
    """워크플로를 손으로 돌리면서 넘긴 파일 내용. 명령줄이나 실행 기록에 남지 않게 이벤트 파일에서 바로 읽는다."""
    path = os.environ.get("GITHUB_EVENT_PATH", "")
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            text = ((json.load(f).get("inputs") or {}).get("feed") or "").strip()
        return json.loads(text) if text else None
    except Exception:
        return None


def kept(urls):
    """지금 올라 있는 파일."""
    for u in urls:
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "classboard-feed"}), timeout=30) as r:
                body = r.read(MAX_BYTES + 1)
            if len(body) <= MAX_BYTES:
                return json.loads(body.decode("utf-8"))
        except Exception:
            continue
    return None


def reachable():
    """이 자리에서 나이스가 답하는지 (학교를 정하지 않은 물음 하나로 본다)."""
    url = "https://open.neis.go.kr/hub/schoolInfo?Type=json&pIndex=1&pSize=1"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "classboard-feed"}), timeout=20) as r:
            return isinstance(json.loads(r.read(200_000).decode("utf-8")), dict)
    except Exception:
        return False


def output(**kv):
    path = os.environ.get("GITHUB_OUTPUT", "")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for k, v in kv.items():
                f.write(f"{k}={v}\n")


def check():
    """다듬는 규칙이 앱과 같은지 (앱의 MealsTest 와 같은 보기)."""
    for raw, want in [("돈육보쌈(덕) (9.10.13)", "돈육보쌈"), ("양념간장⑥ (5.6)", "양념간장"), ("사과주스[완](초)", "사과주스"), ("[우유(급식)] (2)", "우유"),
                      ("현미밥", "현미밥"), ("닭갈비 (70g)(5.6.15)", "닭갈비")]:
        assert clean_dish(raw) == want, (raw, clean_dish(raw), want)
    day = day_from_rows([{"MMEAL_SC_NM": "중식", "DDISH_NM": "현미밥<br/>쇠고기미역국 (5.6.16)<br/> "}, {"MMEAL_SC_NM": "조식", "DDISH_NM": "빵"}])
    assert day == {"lunch": ["현미밥", "쇠고기미역국"], "dinner": []}, day
    e = event_from_row({"AA_YMD": "20270104", "EVENT_NM": " 겨울방학식 ", "SBTR_DD_SC_NM": "해당없음", "ONE_GRADE_EVENT_YN": "Y", "TW_GRADE_EVENT_YN": "Y", "THREE_GRADE_EVENT_YN": "N"})
    assert e == {"d": "2027-01-04", "n": "겨울방학식", "o": False, "g": [1, 2]}, e
    t = tidy({"meals": {"2027-01-03": {"lunch": ["밥"]}, "2027-01-04": {"lunch": ["밥", 3, " "], "dinner": "x"}, "bad": {}},
              "schedule": {"to": "2027-02-01", "events": [e, {"d": "2027-01-01", "n": "지난 일"}, {"d": "x"}, "y"]}}, dt.date(2027, 1, 4))
    assert t["meals"] == {"2027-01-04": {"lunch": ["밥"], "dinner": []}} and t["schedule"]["events"] == [e] and t["schedule"]["to"] == "2027-02-01", t
    assert tidy([], dt.date(2027, 1, 4)) is None
    print("ok")


def main():
    p = argparse.ArgumentParser(description="입력 페이지 주소에 함께 올릴 급식·학사일정 파일을 만든다")
    p.add_argument("--out", help="만들 파일")
    p.add_argument("--days", type=int, default=75, help="며칠 치를 받을지 (기본 75)")
    p.add_argument("--keep", action="append", default=[], help="새로 받지 못했을 때 그대로 다시 쓸, 지금 올라 있는 파일의 주소 (여러 번 줄 수 있다)")
    p.add_argument("--check", action="store_true", help="다듬는 규칙만 확인하고 끝낸다")
    a = p.parse_args()
    if a.check:
        return check()
    if not a.out:
        p.error("--out 이 필요합니다")

    today = dt.datetime.now(KST).date()
    school = [s.strip() for s in os.environ.get("NEIS_SCHOOL", "").split(",")]
    feed, how = None, ""

    g = given()
    if g is not None:
        feed, how = tidy(g, today), "넘겨받은 파일"
    if feed is None and len(school) == 2 and all(school):
        print(f"::add-mask::{school[1]}")  # 혹시 오류 글에 섞여도 실행 기록에 찍히지 않게
        try:
            feed, how = fresh(school[0], school[1], today, a.days), "나이스에서 새로 받음"
        except (SystemExit, Exception) as e:  # 받지 못해도 게시는 이어 간다
            print("나이스에서 받지 못했습니다:", str(e).replace(school[1], "…")[:200])
    elif feed is None:
        # 비밀값을 넣기 전에도, 넣으면 이 자리에서 받을 수 있는지 실행 기록으로 알 수 있게 적어 둔다
        print("NEIS_SCHOOL 이 없어 새로 받지 않습니다. 여기서 나이스 연결:", "됩니다" if reachable() else "안 됩니다")
    is_fresh = feed is not None
    if feed is None:
        k = kept(a.keep)
        if k is not None:
            feed, how = tidy(k, today), "올라 있던 파일을 그대로"

    if feed is None:
        print("급식·학사일정 파일을 만들지 않았습니다 (NEIS_SCHOOL 이 없고, 올라 있는 파일도 없습니다).")
        output(have="false", fresh="false")
        return
    body = json.dumps(feed, ensure_ascii=False, separators=(",", ":"))
    if len(body.encode("utf-8")) > MAX_BYTES:
        print("파일이 너무 커서 만들지 않았습니다.")
        output(have="false", fresh="false")
        return
    with open(a.out, "w", encoding="utf-8") as f:
        f.write(body)
    print(f"{how}: 급식 {len(feed['meals'])}일, 학사일정 {len(feed['schedule']['events'])}줄, {len(body.encode('utf-8'))}바이트")
    output(have="true", fresh="true" if is_fresh else "false")


if __name__ == "__main__":
    main()
