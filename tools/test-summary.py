#!/usr/bin/env python3
"""gradle 시험 결과(XML)를 한눈에 요약한다."""
import glob, html, re, sys
bad = 0
for f in sorted(glob.glob('app/build/test-results/testDebugUnitTest/*.xml')):
    s = open(f, encoding='utf-8').read()
    name, tests, skipped, failures, errors = re.search(r'<testsuite name="([^"]+)" tests="(\d+)" skipped="(\d+)" failures="(\d+)" errors="(\d+)"', s).groups()
    bad += int(failures) + int(errors)
    print(f'{name}: {tests}개 중 실패 {failures}, 오류 {errors}, 건너뜀 {skipped}')
    for x in re.findall(r'(새 공지 도착까지 \d+ms|긴급 공지를 보낸 뒤 띠가 뜨기까지 \d+ms)', s): print('   ', x)
    for case, msg in re.findall(r'<testcase name="([^"]+)"[^>]*>\s*<(?:failure|error) message="([^"]{0,800})', s): print('    실패:', case, '-', html.unescape(msg)[:800])
sys.exit(1 if bad else 0)
