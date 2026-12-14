"""앱에 넣는 시·군·구 좌표표(app/src/main/kotlin/app/classboard/Regions.kt 의 TABLE)를 만든다.

통계청 센서스용 행정구역경계(시군구, 2018)의 경계에서 넓이 중심점을 계산해 "시도 시군구,위도,경도" 줄로 적는다.
구가 있는 시(수원시 등)는 시 하나로 묶는다. 좌표는 소수 둘째 자리(약 1km)까지만 쓴다.

    python3 tools/regions.py 시군구경계.geojson 결과.txt

경계 파일은 github.com/southkorea/southkorea-maps 의 kostat/2018/json/skorea-municipalities-2018-geo.json 을 썼다.
"""
import json, sys, re
src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src, encoding='utf-8'))
SIDO = {'11': '서울', '21': '부산', '22': '대구', '23': '인천', '24': '광주', '25': '대전', '26': '울산', '29': '세종',
        '31': '경기', '32': '강원', '33': '충북', '34': '충남', '35': '전북', '36': '전남', '37': '경북', '38': '경남', '39': '제주'}
def rings(g):
    if g['type'] == 'Polygon': yield g['coordinates'][0]
    elif g['type'] == 'MultiPolygon':
        for p in g['coordinates']: yield p[0]
def area_centroid(g):
    A = cx = cy = 0.0
    for r in rings(g):
        a = x = y = 0.0
        for (x1, y1), (x2, y2) in zip(r, r[1:] + r[:1]):
            c = x1 * y2 - x2 * y1
            a += c; x += (x1 + x2) * c; y += (y1 + y2) * c
        a /= 2
        if a == 0: continue
        x /= 6 * a; y /= 6 * a
        A += abs(a); cx += x * abs(a); cy += y * abs(a)
    return A, cx / A, cy / A
acc = {}
print(d['features'][0]['properties'], len(d['features']))
for f in d['features']:
    p = f['properties']; code = str(p['code']); name = p['name']
    sido = SIDO[code[:2]]
    m = re.match(r'^(.+?시)(.+구)$', name)   # 수원시장안구 → 수원시
    if m and sido not in ('서울', '부산', '대구', '인천', '광주', '대전', '울산'): name = m.group(1)
    A, x, y = area_centroid(f['geometry'])
    k = (sido, name)
    a0, x0, y0 = acc.get(k, (0, 0, 0))
    acc[k] = (a0 + A, x0 + x * A, y0 + y * A)
rows = []
for (sido, name), (A, x, y) in sorted(acc.items()):
    rows.append((sido, name, round(y / A, 2), round(x / A, 2)))
# 2018년 뒤에 이름이 바뀌었거나 새로 생긴 곳은 가장 가까운 옛 구역의 자리를 쓴다
at = {(r[0], r[1]): (r[2], r[3]) for r in rows}
for (sido, name), (osido, oname) in {
    ('인천', '미추홀구'): ('인천', '남구'), ('대구', '군위군'): ('경북', '군위군'),
    ('인천', '제물포구'): ('인천', '동구'), ('인천', '영종구'): ('인천', '중구'), ('인천', '검단구'): ('인천', '서구'),
}.items():
    rows.append((sido, name) + at[(osido, oname)])
rows.sort()
open(out, 'w', encoding='utf-8').write('\n'.join('%s %s,%s,%s' % r for r in rows) + '\n')
print(len(rows), 'rows')
for r in rows:
    if r[1] in ('단양군', '청주시', '종로구', '세종시', '제주시', '울릉군', '수원시', '군위군', '여주시', '당진시', '고성군', '중구', '남구'): print(r)
bad = [r for r in rows if not (33 <= r[2] <= 38.7 and 124.5 <= r[3] <= 131)]
print('out of range:', bad)
