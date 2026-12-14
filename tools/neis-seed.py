#!/usr/bin/env python3
"""앱에 함께 담아 둘 급식과 학사일정 파일(seed.json)을 나이스에서 받아 만든다.

칠판이 학교 인터넷 때문에 나이스에 접속하지 못해도 급식과 학사일정이 보이게 하려는 것이다.
칠판이 나이스에서 직접 받으면 언제나 그쪽이 먼저이고, 이 파일은 받지 못한 날에만 쓰인다.

    python3 tools/neis-seed.py --office 교육청코드 --school 학교코드 --days 75 --out build/seed.json
    ./gradlew :app:assembleRelease -PseedFile="$PWD/build/seed.json"

- 교육청 코드(--office)와 학교 코드(--school)는 앱 설정의 "학교 찾기"나 나이스 교육정보 개방 포털에서 볼 수 있다.
- 인증키 없이 받는다. 그러면 한 번에 5줄까지만 주므로, 급식은 하루씩, 학사일정은 5줄 안에 들 때까지 기간을 반씩 나눠 묻는다.
- 만든 파일에는 학교 이름이 들어 있다. 저장소에는 올리지 않는다.
"""
import argparse
import datetime as dt
import json
import sys
import time
import urllib.parse
import urllib.request

HOST = "https://open.neis.go.kr/hub"
LIMIT = 5  # 인증키 없이 한 번에 받을 수 있는 줄 수


def ask(service, params):
    """(줄들, 전체 줄 수)를 돌려준다. 해당 자료가 없으면 ([], 0)."""
    q = {"Type": "json", "pIndex": "1", "pSize": str(LIMIT), **params}
    url = f"{HOST}/{service}?{urllib.parse.urlencode(q)}"
    last = None
    for attempt in range(4):
        try:
            # 나이스는 Accept: application/json 을 붙이면 500 을 돌려준다. 머리글을 따로 붙이지 않는다.
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "classboard-seed"}), timeout=30) as r:
                data = json.load(r)
            break
        except Exception as e:  # 잠깐씩 끊기는 일이 있어 몇 번 더 해 본다
            last = e
            time.sleep(1.5 * (attempt + 1))
    else:
        raise SystemExit(f"나이스에서 받지 못했습니다: {last}")
    if service in data:
        head, body = data[service][0]["head"], data[service][1]["row"]
        return body, int(head[0]["list_total_count"])
    code = data.get("RESULT", {}).get("CODE", "")
    if code == "INFO-200":  # 해당하는 자료가 없습니다
        return [], 0
    raise SystemExit(f"나이스가 오류를 돌려주었습니다: {data.get('RESULT')}")


def ymd(d):
    return d.strftime("%Y%m%d")


def school_info(office, code):
    rows, _ = ask("schoolInfo", {"ATPT_OFCDC_SC_CODE": office, "SD_SCHUL_CODE": code})
    if not rows:
        raise SystemExit("그 코드의 학교를 찾지 못했습니다.")
    r = rows[0]
    # address(도로명주소)는 앱이 날씨를 받을 시·군을 알아내는 데만 쓴다
    return {"office": office, "code": code, "name": r.get("SCHUL_NM", ""), "region": r.get("LCTN_SC_NM", ""), "kind": r.get("SCHUL_KND_SC_NM", ""),
            "address": r.get("ORG_RDNMA", "")}


def meals(office, code, start, end):
    out = {}
    d = start
    while d <= end:
        if d.weekday() < 5:  # 주말에는 급식이 없다
            rows, total = ask("mealServiceDietInfo", {"ATPT_OFCDC_SC_CODE": office, "SD_SCHUL_CODE": code, "MLSV_YMD": ymd(d)})
            if total > len(rows):
                print(f"  {d}: 급식이 {total}줄인데 {len(rows)}줄만 받았습니다", file=sys.stderr)
            if rows:
                # 앱이 쓰는 칸만 남긴다 (영양 정보처럼 긴 칸은 뺀다)
                out[d.isoformat()] = [{"MMEAL_SC_NM": r.get("MMEAL_SC_NM", ""), "DDISH_NM": r.get("DDISH_NM", "")} for r in rows]
            time.sleep(0.15)
        d += dt.timedelta(days=1)
    return out


SCHEDULE_KEYS = ["AA_YMD", "EVENT_NM", "SBTR_DD_SC_NM", "ONE_GRADE_EVENT_YN", "TW_GRADE_EVENT_YN", "THREE_GRADE_EVENT_YN"]


def schedule(office, code, start, end):
    """기간 안의 학사일정 줄들. 5줄을 넘으면 기간을 반으로 나눠 다시 묻는다."""
    rows, total = ask("SchoolSchedule", {"ATPT_OFCDC_SC_CODE": office, "SD_SCHUL_CODE": code, "AA_FROM_YMD": ymd(start), "AA_TO_YMD": ymd(end)})
    time.sleep(0.15)
    if total <= len(rows):
        return [{k: r.get(k, "") for k in SCHEDULE_KEYS} for r in rows]
    if start == end:
        print(f"  {start}: 학사일정이 {total}줄인데 {len(rows)}줄만 받았습니다", file=sys.stderr)
        return [{k: r.get(k, "") for k in SCHEDULE_KEYS} for r in rows]
    mid = start + (end - start) // 2
    return schedule(office, code, start, mid) + schedule(office, code, mid + dt.timedelta(days=1), end)


def main():
    p = argparse.ArgumentParser(description="앱에 담아 둘 급식·학사일정 파일을 나이스에서 받아 만든다")
    p.add_argument("--office", required=True, help="시도교육청 코드 (예: M10)")
    p.add_argument("--school", required=True, help="학교 코드 (7자리)")
    p.add_argument("--from", dest="start", default=None, help="시작일 YYYY-MM-DD (기본: 오늘)")
    p.add_argument("--days", type=int, default=75, help="며칠 치를 받을지 (기본 75)")
    p.add_argument("--out", required=True, help="만들 파일")
    a = p.parse_args()

    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date()
    start = dt.date.fromisoformat(a.start) if a.start else today
    end = start + dt.timedelta(days=a.days - 1)

    school = school_info(a.office, a.school)
    print(f"{school['name']} ({school['region']}) {start} ~ {end}")
    m = meals(a.office, a.school, start, end)
    print(f"  급식: {len(m)}일")
    rows = schedule(a.office, a.school, start, end)
    rows.sort(key=lambda r: r["AA_YMD"])
    print(f"  학사일정: {len(rows)}줄")

    seed = {"madeAt": today.isoformat(), "school": school, "meals": m,
            "schedule": {"from": start.isoformat(), "to": end.isoformat(), "rows": rows}}
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(seed, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  {a.out} ({len(json.dumps(seed, ensure_ascii=False).encode())}바이트)")


if __name__ == "__main__":
    main()
