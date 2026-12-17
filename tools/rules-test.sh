#!/usr/bin/env bash
# 파이어베이스 에뮬레이터로 database.rules.json (v2) 을 확인하는 시험.
# 먼저 에뮬레이터를 띄운다:  firebase emulators:start --only database,auth --project demo-classboard
# /v2 를 통째로 비우고 시작하므로 에뮬레이터에만 쓴다.
set -u
DB="http://127.0.0.1:9000"; NS="ns=demo-classboard-default-rtdb"; AUTH="http://127.0.0.1:9099"
C="rules-test1"     # 시험용 반 코드
PW=$(printf 'a%.0s' $(seq 64)); PW2=$(printf 'b%.0s' $(seq 64)); BADPW=$(printf 'c%.0s' $(seq 64))

signup() { # "uid 토큰" 을 돌려준다 (익명 로그인)
  curl -s "$AUTH/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake" -H 'Content-Type: application/json' \
    -d '{"returnSecureToken":true}' | python3 -c 'import sys,json;j=json.load(sys.stdin);print(j["localId"],j["idToken"])'
}
read -r U1 T1 < <(signup)   # 처음 비밀번호를 정하는 선생님
read -r U2 T2 < <(signup)   # 비밀번호를 받아 들어오는 선생님
read -r U3 T3 < <(signup)   # 비밀번호를 모르는 사람

pass=0; fail=0
check() { # 설명, 기대 코드, 메서드, 경로(쿼리 포함), [본문]
  local got
  if [ $# -ge 5 ]; then got=$(curl -s -o /dev/null -w '%{http_code}' -X "$3" "$DB/$4" -d "$5")
  else got=$(curl -s -o /dev/null -w '%{http_code}' -X "$3" "$DB/$4"); fi
  if [ "$got" = "$2" ]; then pass=$((pass+1)); echo "  ok   $1"; else fail=$((fail+1)); echo "  FAIL $1 (기대 $2, 실제 $got)"; fi
}
owner() { curl -s -o /dev/null -X "$1" "$DB/$2?$NS" -H 'Authorization: Bearer owner' ${3:+-d "$3"}; }
owner DELETE "v2.json"

echo "비밀번호 정하기"
check "정하기 전: 준비 여부는 누구나 읽음"               200 GET "v2/auth/ready.json?$NS"
check "로그인 없이 비밀번호 정하기는 막힘"               401 PATCH "v2/auth.json?$NS" "{\"ready\":true,\"pw\":\"$PW\"}"
check "비밀번호 없이 준비 표시만 쓰기는 거부"            401 PUT "v2/auth/ready.json?$NS&auth=$T1" 'true'
check "준비 표시 없이 비밀번호만 쓰기는 거부"            401 PUT "v2/auth/pw.json?$NS&auth=$T1" "\"$PW\""
check "64자 16진수가 아닌 비밀번호는 거부"               401 PATCH "v2/auth.json?$NS&auth=$T1" "{\"ready\":true,\"pw\":\"1234\",\"members/$U1\":\"1234\"}"
check "남의 이름으로 들어온 사람 등록은 막힘"            401 PATCH "v2/auth.json?$NS&auth=$T1" "{\"ready\":true,\"pw\":\"$PW\",\"members/$U2\":\"$PW\"}"
check "처음 연 사람이 비밀번호를 정함"                   200 PATCH "v2/auth.json?$NS&auth=$T1" "{\"ready\":true,\"pw\":\"$PW\",\"members/$U1\":\"$PW\"}"
check "정한 뒤: 준비 여부는 누구나 읽음"                 200 GET "v2/auth/ready.json?$NS"
check "비밀번호는 로그인 없이 못 읽음"                   401 GET "v2/auth/pw.json?$NS"
check "비밀번호는 들어온 선생님도 못 읽음"               401 GET "v2/auth/pw.json?$NS&auth=$T1"
check "들어온 사람 목록은 못 읽음"                       401 GET "v2/auth/members.json?$NS&auth=$T1"
check "auth 통째 읽기는 막힘"                            401 GET "v2/auth.json?$NS&auth=$T1"
check "남의 등록 값은 못 읽음"                           401 GET "v2/auth/members/$U1.json?$NS&auth=$T3"
check "자기 등록 값은 읽음"                              200 GET "v2/auth/members/$U1.json?$NS&auth=$T1"
check "정해진 뒤 모르는 사람이 다시 정하기는 막힘"       401 PATCH "v2/auth.json?$NS&auth=$T3" "{\"ready\":true,\"pw\":\"$BADPW\",\"members/$U3\":\"$BADPW\"}"
check "모르는 사람이 비밀번호만 덮어쓰기는 막힘"         401 PUT "v2/auth/pw.json?$NS&auth=$T3" "\"$BADPW\""
check "준비 표시는 지우지 못함"                          401 DELETE "v2/auth/ready.json?$NS&auth=$T1"
check "비밀번호는 지우지 못함"                           401 DELETE "v2/auth/pw.json?$NS&auth=$T1"
check "auth 에 다른 항목은 거부"                         401 PUT "v2/auth/memo.json?$NS&auth=$T1" '"x"'

echo "들어오기"
check "틀린 비밀번호로는 못 들어옴"                      401 PUT "v2/auth/members/$U3.json?$NS&auth=$T3" "\"$BADPW\""
check "로그인 없이는 못 들어옴"                          401 PUT "v2/auth/members/$U3.json?$NS" "\"$PW\""
check "남의 자리에 맞는 비밀번호를 써도 막힘"            401 PUT "v2/auth/members/$U2.json?$NS&auth=$T3" "\"$PW\""
check "못 들어온 사람은 반 목록을 못 읽음"               401 GET "v2/index.json?$NS&auth=$T3"
check "맞는 비밀번호로 들어옴"                           200 PUT "v2/auth/members/$U2.json?$NS&auth=$T2" "\"$PW\""
check "들어온 선생님은 반 목록을 읽음"                   200 GET "v2/index.json?$NS&auth=$T2"

echo "반"
N='{"text":"체육복 챙기기","urgent":false,"showAt":1,"expireAt":2,"bannerSec":180,"createdAt":1,"due":"2026-12-24"}'
check "로그인 없이 반 만들기는 막힘"                     401 PATCH "v2.json?$NS" "{\"index/$C\":\"1학년 3반\",\"classes/$C/name\":\"1학년 3반\"}"
check "못 들어온 사람의 반 만들기는 막힘"                401 PATCH "v2.json?$NS&auth=$T3" "{\"index/$C\":\"1학년 3반\",\"classes/$C/name\":\"1학년 3반\"}"
check "반이 없는 코드에는 켜짐 신호를 못 씀"             401 PUT "v2/presence/$C.json?$NS" '{"seen":{".sv":"timestamp"},"ver":"2.2"}'
check "들어온 선생님은 반을 만듦"                        200 PATCH "v2.json?$NS&auth=$T2" "{\"index/$C\":\"1학년 3반\",\"classes/$C/name\":\"1학년 3반\"}"
check "너무 짧은 반 코드는 거부"                        401 PUT "v2/classes/ab/name.json?$NS&auth=$T1" '"x"'
check "너무 짧은 반 코드는 반 목록에도 못 넣음"         401 PUT "v2/index/ab.json?$NS&auth=$T1" '"x"'
check "40자가 넘는 반 이름은 거부"                       401 PUT "v2/classes/$C/name.json?$NS&auth=$T1" "\"$(printf '가%.0s' $(seq 41))\""
check "반 목록은 로그인 없이 못 읽음"                    401 GET "v2/index.json?$NS"
check "모든 반 통째 읽기는 막힘"                         401 GET "v2/classes.json?$NS"
check "전체 통째 읽기는 막힘"                            401 GET ".json?$NS"
check "v2 통째 읽기는 들어온 선생님도 막힘"              401 GET "v2.json?$NS&auth=$T1"
check "반 코드를 알면 로그인 없이 읽음"                  200 GET "v2/classes/$C.json?$NS"
check "로그인 없이 공지 쓰기는 막힘"                     401 PUT "v2/classes/$C/notices/n1.json?$NS" "$N"
check "못 들어온 사람의 공지 쓰기는 막힘"                401 PUT "v2/classes/$C/notices/n1.json?$NS&auth=$T3" "$N"
check "들어온 선생님은 공지를 씀"                        200 PUT "v2/classes/$C/notices/n1.json?$NS&auth=$T1" "$N"
check "다른 선생님도 같은 반에 공지를 씀"                200 PUT "v2/classes/$C/notices/n2.json?$NS&auth=$T2" '{"text":"x","showAt":1,"expireAt":2}'
check "형식에 없는 항목이 섞인 공지는 거부"              401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"hack":1}'
check "빈 공지는 거부"                                   401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" '{"text":"","showAt":1,"expireAt":2}'
check "300자가 넘는 공지는 거부"                         401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" "{\"text\":\"$(printf '가%.0s' $(seq 301))\",\"showAt\":1,\"expireAt\":2}"
check "내리는 때가 없는 공지는 거부"                     401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" '{"text":"x","showAt":1}'
check "날짜 형식이 아닌 마감일은 거부"                   401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"due":"내일"}'
check "너무 긴 긴급 띠 시간은 거부"                      401 PUT "v2/classes/$C/notices/n3.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"bannerSec":99999}'
check "모든 반에 보낸 공지 표시는 참·거짓만"             200 PUT "v2/classes/$C/notices/n4.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"all":true}'
check "모든 반 표시가 참·거짓이 아니면 거부"             401 PUT "v2/classes/$C/notices/n5.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"all":"yes"}'
check "학년 묶음 공지에는 받는 반 이름을 적는다"        200 PUT "v2/classes/$C/notices/n6.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"all":true,"to":"1·2학년"}'
check "받는 반 이름이 너무 길면 거부"                    401 PUT "v2/classes/$C/notices/n7.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"all":true,"to":"가나다라마바사아자차카타파하가나다라마바사"}'
check "공지에 보낸 사람 이름을 적는다"                   200 PUT "v2/classes/$C/notices/n8.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"by":"홍길동"}'
check "보낸 사람 이름이 너무 길면 거부"                  401 PUT "v2/classes/$C/notices/n9.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"by":"가나다라마바사아자차카타파"}'
check "보낸 사람 이름이 글자가 아니면 거부"              401 PUT "v2/classes/$C/notices/n9.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"by":7}'
check "공지에 날짜와 교시를 적는다"                      200 PUT "v2/classes/$C/notices/n10.json?$NS&auth=$T1" '{"text":"한글타자챔피언십","showAt":1,"expireAt":2,"date":"2026-12-28","period":1,"by":"사회쌤"}'
check "날짜 형식이 아닌 일정 날짜는 거부"                 401 PUT "v2/classes/$C/notices/n11.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"date":"12월 28일"}'
check "11교시는 거부"                                     401 PUT "v2/classes/$C/notices/n11.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"period":11}'
check "교시가 숫자가 아니면 거부"                         401 PUT "v2/classes/$C/notices/n11.json?$NS&auth=$T1" '{"text":"x","showAt":1,"expireAt":2,"period":"1교시"}'
check "공지 차례를 한 번에 고친다"                        200 PATCH "v2/classes/$C/notices.json?$NS&auth=$T1" '{"n10/order":1,"n8/order":2}'
check "차례가 숫자가 아니면 거부"                         401 PATCH "v2/classes/$C/notices.json?$NS&auth=$T1" '{"n10/order":"첫째"}'
check "로그인 없이 차례 고치기는 막힘"                    401 PATCH "v2/classes/$C/notices.json?$NS" '{"n10/order":3}'
check "긴급 공지(확인 기록 시험용)"                      200 PUT "v2/classes/$C/notices/u1.json?$NS&auth=$T1" '{"text":"x","urgent":true,"showAt":1,"expireAt":2}'
check "긴급 공지 하나 더"                                200 PUT "v2/classes/$C/notices/u2.json?$NS&auth=$T1" '{"text":"x","urgent":true,"showAt":1,"expireAt":2}'
check "공지 내리기(내리는 때만 고치기)"                  200 PATCH "v2/classes/$C/notices/n2.json?$NS&auth=$T1" '{"expireAt":5}'
check "수행평가 쓰기"                                    200 PUT "v2/classes/$C/perfs/p1.json?$NS&auth=$T1" '{"subject":"국어","text":"독서 보고서","date":"2026-12-24"}'
check "내용 없는 수행평가도 됨"                          200 PUT "v2/classes/$C/perfs/p2.json?$NS&auth=$T1" '{"subject":"국어","date":"2026-12-24"}'
check "과목 없는 수행평가는 거부"                        401 PUT "v2/classes/$C/perfs/p3.json?$NS&auth=$T1" '{"text":"x","date":"2026-12-24"}'
check "12자가 넘는 과목은 거부"                          401 PUT "v2/classes/$C/perfs/p3.json?$NS&auth=$T1" '{"subject":"가나다라마바사아자차카타파","date":"2026-12-24"}'
check "없는 달의 날짜는 거부"                            401 PUT "v2/classes/$C/perfs/p3.json?$NS&auth=$T1" '{"subject":"국어","date":"2026-13-01"}'
check "로그인 없이 수행평가 쓰기는 막힘"                 401 PUT "v2/classes/$C/perfs/p3.json?$NS" '{"subject":"국어","date":"2026-12-24"}'
check "가정통신문 쓰기"                                  200 PUT "v2/classes/$C/letters/l1.json?$NS&auth=$T1" '{"text":"수학여행 참가 동의서","date":"2026-12-24"}'
check "60자가 넘는 가정통신문은 거부"                    401 PUT "v2/classes/$C/letters/l2.json?$NS&auth=$T1" "{\"text\":\"$(printf '가%.0s' $(seq 61))\",\"date\":\"2026-12-24\"}"
check "생일 쓰기"                                        200 PUT "v2/classes/$C/birthdays/b1.json?$NS&auth=$T1" '{"name":"김철수","md":"03-14"}'
check "13월 생일은 거부"                                 401 PUT "v2/classes/$C/birthdays/b2.json?$NS&auth=$T1" '{"name":"김철수","md":"13-14"}'
check "연도가 붙은 생일은 거부"                          401 PUT "v2/classes/$C/birthdays/b2.json?$NS&auth=$T1" '{"name":"김철수","md":"2009-03-14"}'
check "20자가 넘는 이름은 거부"                          401 PUT "v2/classes/$C/birthdays/b2.json?$NS&auth=$T1" "{\"name\":\"$(printf '가%.0s' $(seq 21))\",\"md\":\"03-14\"}"
check "청소 구역 쓰기"                                   200 PUT "v2/classes/$C/zones.json?$NS&auth=$T1" '"교실 쓸기: 1~5번\n복도: 6~10번"'
check "600자가 넘는 청소 구역은 거부"                    401 PUT "v2/classes/$C/zones.json?$NS&auth=$T1" "\"$(printf '가%.0s' $(seq 601))\""
check "칸 끄기"                                          200 PUT "v2/classes/$C/on/meal.json?$NS&auth=$T1" 'false'
check "없는 칸 이름은 거부"                              401 PUT "v2/classes/$C/on/weather.json?$NS&auth=$T1" 'false'
check "칸 값이 참·거짓이 아니면 거부"                    401 PUT "v2/classes/$C/on/meal.json?$NS&auth=$T1" '"off"'
check "반에 정해지지 않은 항목은 거부"                   401 PUT "v2/classes/$C/memo.json?$NS&auth=$T1" '"x"'
check "급식 함께 보기(점심·저녁 함께 켜기)"              200 PUT "v2/classes/$C/on/mealboth.json?$NS&auth=$T1" 'true'
check "앨범 사진 칸 끄기"                                200 PUT "v2/classes/$C/on/photo.json?$NS&auth=$T1" 'false'
check "시간대별 강조 끄기"                               200 PUT "v2/classes/$C/on/focus.json?$NS&auth=$T1" 'false'
check "놀이 칸 켜기"                                     200 PUT "v2/classes/$C/on/play.json?$NS&auth=$T1" 'true'
check "조회 화면 끄기"                                   200 PUT "v2/classes/$C/on/morning.json?$NS&auth=$T1" 'false'
check "수업 중 놀이 숨기기 켜기"                          200 PUT "v2/classes/$C/on/playhide.json?$NS&auth=$T1" 'true'
check "보일 놀이에서 블록 쌓기 빼기"                     200 PUT "v2/classes/$C/on/gBlocks.json?$NS&auth=$T1" 'false'
check "보일 놀이에서 원 그리기 빼기"                     200 PUT "v2/classes/$C/on/gCircle.json?$NS&auth=$T1" 'false'
check "없는 놀이 이름은 거부"                            401 PUT "v2/classes/$C/on/gPoker.json?$NS&auth=$T1" 'false'
check "바탕 테마 고르기 (밤하늘)"                        200 PATCH "v2/classes/$C/on.json?$NS&auth=$T1" '{"themeNight":true,"themeWalnut":null,"themeInk":null,"themeAuto":null}'
check "시기별 테마 고르기 (크리스마스)"                  200 PATCH "v2/classes/$C/on.json?$NS&auth=$T1" '{"themeXmas":true,"themeNight":null,"themeWalnut":null,"themeInk":null}'
check "시기별 테마 고르기 (눈 오는 날)"                  200 PUT "v2/classes/$C/on/themeSnow.json?$NS&auth=$T1" 'true'
check "시기별 테마 끄기"                                 200 PUT "v2/classes/$C/on/themeAuto.json?$NS&auth=$T1" 'false'
check "테마 값이 참·거짓이 아니면 거부"                  401 PUT "v2/classes/$C/on/themeNight.json?$NS&auth=$T1" '"night"'
check "없는 테마 이름은 거부"                            401 PUT "v2/classes/$C/on/themePink.json?$NS&auth=$T1" 'true'
check "반 코드를 모르는 사람은 테마를 못 바꾼다"         401 PUT "v2/classes/$C/on/themeInk.json?$NS" 'true'

echo "앨범 사진"
J='data:image/jpeg;base64,/9j/4AAQ'
check "사진과 목록을 한 번에 넣음"                       200 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p001\":{\"data\":\"$J\"},\"classes/$C/photoList/p001\":{\"w\":1280,\"h\":960,\"at\":{\".sv\":\"timestamp\"}}}"
check "목록 없이 사진만 넣기는 거부"                     401 PUT "v2/photos/$C/p002.json?$NS&auth=$T1" "{\"data\":\"$J\"}"
check "사진 없이 목록만 넣기는 거부"                     401 PUT "v2/classes/$C/photoList/p002.json?$NS&auth=$T1" '{"w":10,"h":10,"at":1}'
check "JPEG 가 아닌 사진은 거부"                         401 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p002\":{\"data\":\"data:image/png;base64,iVBO\"},\"classes/$C/photoList/p002\":{\"w\":10,\"h\":10,\"at\":1}}"
BIG=$(mktemp); printf '{"photos/%s/p002":{"data":"%s%s"},"classes/%s/photoList/p002":{"w":10,"h":10,"at":1}}' "$C" "$J" "$(head -c 360000 /dev/zero | tr '\0' 'A')" "$C" > "$BIG"
check "360000자가 넘는 사진은 거부"                      401 PATCH "v2.json?$NS&auth=$T1" "@$BIG"
rm -f "$BIG"
check "크기가 4000을 넘는 목록은 거부"                   401 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p002\":{\"data\":\"$J\"},\"classes/$C/photoList/p002\":{\"w\":5000,\"h\":10,\"at\":1}}"
check "너무 짧은 사진 이름은 거부"                       401 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/abc\":{\"data\":\"$J\"},\"classes/$C/photoList/abc\":{\"w\":10,\"h\":10,\"at\":1}}"
check "사진에 다른 항목은 거부"                          401 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p002\":{\"data\":\"$J\",\"memo\":\"x\"},\"classes/$C/photoList/p002\":{\"w\":10,\"h\":10,\"at\":1}}"
check "없는 반에는 사진을 못 넣음"                       401 PATCH "v2.json?$NS&auth=$T1" "{\"photos/nope-1234/p001\":{\"data\":\"$J\"},\"classes/nope-1234/photoList/p001\":{\"w\":10,\"h\":10,\"at\":1}}"
check "못 들어온 사람은 사진을 못 넣음"                  401 PATCH "v2.json?$NS&auth=$T3" "{\"photos/$C/p002\":{\"data\":\"$J\"},\"classes/$C/photoList/p002\":{\"w\":10,\"h\":10,\"at\":1}}"
check "칠판은 로그인 없이 사진을 읽음"                   200 GET "v2/photos/$C/p001.json?$NS"
check "사진 전체 목록(모든 반)은 못 읽음"                401 GET "v2/photos.json?$NS"
check "로그인 없이 사진 넣기는 막힘"                     401 PUT "v2/photos/$C/p001/data.json?$NS" "\"$J\""
check "로그인 없이 사진 지우기는 막힘"                   401 DELETE "v2/photos/$C/p001.json?$NS"
check "사진과 목록을 한 번에 넣어 둠(반 지우기 시험용)"  200 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p003\":{\"data\":\"$J\"},\"classes/$C/photoList/p003\":{\"w\":10,\"h\":10,\"at\":1}}"
check "사진과 목록을 한 번에 지움"                       200 PATCH "v2.json?$NS&auth=$T1" "{\"photos/$C/p001\":null,\"classes/$C/photoList/p001\":null}"

echo "포스터"
PN='{"text":"독서 골든벨","urgent":false,"showAt":1,"expireAt":2,"bannerSec":180,"createdAt":1,"poster":{"id":"pst001","w":1200,"h":1697}}'
check "포스터와 공지를 한 번에 넣음"                     200 PATCH "v2.json?$NS&auth=$T1" "{\"posters/pst001\":{\"data\":\"$J\",\"until\":2},\"posterList/pst001\":2,\"classes/$C/notices/n-pst1\":$PN}"
check "모든 반 공지는 같은 포스터를 함께 씀"             200 PATCH "v2.json?$NS&auth=$T1" "{\"classes/$C/notices/n-pst3\":$PN}"
check "칠판은 로그인 없이 포스터를 읽음"                 200 GET "v2/posters/pst001/data.json?$NS"
check "포스터 전체(모든 포스터)는 로그인 없이 못 읽음"   401 GET "v2/posters.json?$NS"
check "포스터 목록은 들어온 선생님이 읽음(지울 때)"      200 GET "v2/posterList.json?$NS&auth=$T1"
check "포스터 목록은 못 들어온 사람이 못 읽음"           401 GET "v2/posterList.json?$NS&auth=$T3"
check "없는 포스터를 가리키는 공지는 거부"               401 PUT "v2/classes/$C/notices/n-pst2.json?$NS&auth=$T1" "${PN/pst001/nope01}"
check "포스터 크기가 4000을 넘는 공지는 거부"            401 PUT "v2/classes/$C/notices/n-pst2.json?$NS&auth=$T1" "${PN/1697/5000}"
check "공지의 포스터에 다른 항목은 거부"                 401 PUT "v2/classes/$C/notices/n-pst2.json?$NS&auth=$T1" "${PN/\"h\":1697/\"h\":1697,\"memo\":1}"
check "JPEG 가 아닌 포스터는 거부"                       401 PUT "v2/posters/pst002.json?$NS&auth=$T1" '{"data":"data:image/png;base64,iVBO","until":2}'
check "내릴 때가 없는 포스터는 거부"                     401 PUT "v2/posters/pst002.json?$NS&auth=$T1" "{\"data\":\"$J\"}"
check "포스터에 다른 항목은 거부"                        401 PUT "v2/posters/pst002.json?$NS&auth=$T1" "{\"data\":\"$J\",\"until\":2,\"memo\":\"x\"}"
check "너무 짧은 포스터 이름은 거부"                     401 PUT "v2/posters/ab.json?$NS&auth=$T1" "{\"data\":\"$J\",\"until\":2}"
BIG=$(mktemp); printf '{"data":"%s%s","until":2}' "$J" "$(head -c 999000 /dev/zero | tr '\0' 'A')" > "$BIG"
check "1000000자 안쪽 포스터는 넣음"                     200 PUT "v2/posters/pst002.json?$NS&auth=$T1" "@$BIG"
printf '{"data":"%s%s","until":2}' "$J" "$(head -c 1000001 /dev/zero | tr '\0' 'A')" > "$BIG"
check "1000000자가 넘는 포스터는 거부"                   401 PUT "v2/posters/pst003.json?$NS&auth=$T1" "@$BIG"
rm -f "$BIG"
check "포스터 목록 값은 숫자만"                          401 PUT "v2/posterList/pst002.json?$NS&auth=$T1" '"x"'
check "못 들어온 사람은 포스터를 못 넣음"                401 PUT "v2/posters/pst004.json?$NS&auth=$T3" "{\"data\":\"$J\",\"until\":2}"
check "로그인 없이 포스터 넣기는 막힘"                   401 PUT "v2/posters/pst004.json?$NS" "{\"data\":\"$J\",\"until\":2}"
check "로그인 없이 포스터 지우기는 막힘"                 401 DELETE "v2/posters/pst001.json?$NS"
check "못 들어온 사람은 포스터를 못 지움"                401 DELETE "v2/posters/pst001.json?$NS&auth=$T3"
check "공지와 포스터를 한 번에 지움"                     200 PATCH "v2.json?$NS&auth=$T1" "{\"classes/$C/notices/n-pst1\":null,\"classes/$C/notices/n-pst3\":null,\"posters/pst001\":null,\"posterList/pst001\":null,\"posters/pst002\":null}"

echo "학교 공통"
BELL='{"starts":["08:40","09:40"],"classMin":50,"clean":"16:10","closingEnd":"16:30"}'
MOCK='{"items":[{"no":"1교시","sub":"국어","start":"08:40","end":"10:00"},{"no":"","sub":"점심","start":"12:10","end":"13:00","rest":true}],"clean":"16:40","closingEnd":"17:00"}'
check "학교 공통은 로그인 없이 읽음"                     200 GET "v2/school.json?$NS"
check "로그인 없이 일과 바꾸기는 막힘"                   401 PUT "v2/school/day.json?$NS" '{"date":"2026-12-24","mode":"short"}'
check "못 들어온 사람의 일과 바꾸기는 막힘"              401 PUT "v2/school/day.json?$NS&auth=$T3" '{"date":"2026-12-24","mode":"short"}'
check "단축수업 정하기"                                  200 PUT "v2/school/day.json?$NS&auth=$T1" '{"date":"2026-12-24","mode":"short"}'
check "없는 일과 이름은 거부"                            401 PUT "v2/school/day.json?$NS&auth=$T1" '{"date":"2026-12-24","mode":"holiday"}'
check "날짜 없는 일과는 거부"                            401 PUT "v2/school/day.json?$NS&auth=$T1" '{"mode":"short"}'
check "평소로 되돌리기(지우기)"                          200 DELETE "v2/school/day.json?$NS&auth=$T2"
check "일과표 쓰기"                                      200 PATCH "v2/school/bells.json?$NS&auth=$T1" "{\"normal\":$BELL,\"short\":$BELL}"
check "시각 형식이 아닌 교시 시작은 거부"                401 PUT "v2/school/bells/normal.json?$NS&auth=$T1" '{"starts":["8시 40분"],"classMin":50,"clean":"16:10","closingEnd":"16:30"}'
check "25시는 거부"                                      401 PUT "v2/school/bells/normal/clean.json?$NS&auth=$T1" '"25:00"'
check "수업 시간 5분은 거부"                             401 PUT "v2/school/bells/normal/classMin.json?$NS&auth=$T1" '5'
check "청소 시작이 빠진 일과표는 거부"                   401 PUT "v2/school/bells/short.json?$NS&auth=$T1" '{"starts":["08:40"],"classMin":40,"closingEnd":"15:30"}'
check "모의고사 시간표 쓰기"                             200 PUT "v2/school/bells/mock.json?$NS&auth=$T1" "$MOCK"
check "과목이 빠진 모의고사 줄은 거부"                   401 PUT "v2/school/bells/mock/items/0.json?$NS&auth=$T1" '{"no":"1교시","start":"08:40","end":"10:00"}'
check "없는 일과표 이름은 거부"                          401 PUT "v2/school/bells/holiday.json?$NS&auth=$T1" "$BELL"
check "방과후 휴강 쓰기"                                 200 PUT "v2/school/afterOff/a1.json?$NS&auth=$T1" '{"date":"2026-12-24","name":"영어 회화"}'
check "30자가 넘는 강좌 이름은 거부"                     401 PUT "v2/school/afterOff/a2.json?$NS&auth=$T1" "{\"date\":\"2026-12-24\",\"name\":\"$(printf '가%.0s' $(seq 31))\"}"
check "방과후 전체 휴강 쓰기 (하는 강좌 없이)"            200 PUT "v2/school/afterAll/b1.json?$NS&auth=$T1" '{"date":"2026-12-24"}'
check "방과후 전체 휴강 쓰기 (하는 강좌와 함께)"          200 PUT "v2/school/afterAll/b2.json?$NS&auth=$T1" '{"date":"2026-12-24","keep":"수학 심화, 코딩 기초"}'
check "날짜가 빠진 전체 휴강은 거부"                     401 PUT "v2/school/afterAll/b3.json?$NS&auth=$T1" '{"keep":"수학 심화"}'
check "100자가 넘는 하는 강좌는 거부"                    401 PUT "v2/school/afterAll/b4.json?$NS&auth=$T1" "{\"date\":\"2026-12-24\",\"keep\":\"$(printf '가%.0s' $(seq 101))\"}"
check "전체 휴강에 정해지지 않은 항목은 거부"            401 PUT "v2/school/afterAll/b5.json?$NS&auth=$T1" '{"date":"2026-12-24","memo":"x"}'
check "로그인 없이 전체 휴강은 못 씀"                    401 PUT "v2/school/afterAll/b6.json?$NS" '{"date":"2026-12-24"}'
check "D-day 쓰기"                                       200 PUT "v2/school/events/e1.json?$NS&auth=$T1" '{"name":"기말고사","date":"2026-12-24"}'
check "20자가 넘는 D-day 이름은 거부"                    401 PUT "v2/school/events/e2.json?$NS&auth=$T1" "{\"name\":\"$(printf '가%.0s' $(seq 21))\",\"date\":\"2026-12-24\"}"
check "학교 공통에 정해지지 않은 항목은 거부"            401 PUT "v2/school/memo.json?$NS&auth=$T1" '"x"'

echo "칠판 (로그인 없이)"
check "켜짐 신호 쓰기"                                   200 PUT "v2/presence/$C.json?$NS" '{"seen":{".sv":"timestamp"},"ver":"2.2"}'
check "켜짐 신호에 가짜 시각은 거부"                     401 PUT "v2/presence/$C.json?$NS" '{"seen":123,"ver":"2.2"}'
check "켜짐 신호에 다른 내용은 거부"                     401 PUT "v2/presence/$C.json?$NS" '{"seen":{".sv":"timestamp"},"memo":"hi"}'
check "켜짐 신호는 로그인 없이 못 읽음"                  401 GET "v2/presence/$C.json?$NS"
check "켜짐 신호는 못 들어온 사람이 못 읽음"             401 GET "v2/presence/$C.json?$NS&auth=$T3"
check "켜짐 신호는 들어온 선생님이 읽음"                 200 GET "v2/presence/$C.json?$NS&auth=$T2"
check "로그인 없이 켜짐 신호 지우기는 막힘"              401 DELETE "v2/presence/$C.json?$NS"
check "전달 확인 쓰기"                                   200 PUT "v2/acks/$C/n1.json?$NS" '{".sv":"timestamp"}'
check "전달 확인은 한 번만 기록됨"                       401 PUT "v2/acks/$C/n1.json?$NS" '{".sv":"timestamp"}'
check "없는 공지의 전달 확인은 거부"                     401 PUT "v2/acks/$C/nope.json?$NS" '{".sv":"timestamp"}'
check "전달 확인에 가짜 시각은 거부"                     401 PUT "v2/acks/$C/n2.json?$NS" '123'
check "전달 확인은 로그인 없이 못 읽음"                  401 GET "v2/acks/$C.json?$NS"
check "전달 확인은 들어온 선생님이 읽음"                 200 GET "v2/acks/$C.json?$NS&auth=$T1"
check "로그인 없이 전달 확인 지우기는 막힘"              401 DELETE "v2/acks/$C/n1.json?$NS"
check "긴급 공지 확인 쓰기(칠판, 로그인 없이)"           200 PUT "v2/seen/$C/u1.json?$NS" '{".sv":"timestamp"}'
check "확인은 한 번만 기록됨"                            401 PUT "v2/seen/$C/u1.json?$NS" '{".sv":"timestamp"}'
check "긴급이 아닌 공지의 확인은 거부"                   401 PUT "v2/seen/$C/n2.json?$NS" '{".sv":"timestamp"}'
check "없는 공지의 확인은 거부"                          401 PUT "v2/seen/$C/nope.json?$NS" '{".sv":"timestamp"}'
check "확인에 가짜 시각은 거부"                          401 PUT "v2/seen/$C/u2.json?$NS" '123'
check "확인은 로그인 없이 못 읽음"                       401 GET "v2/seen.json?$NS"
check "확인은 못 들어온 사람이 못 읽음"                  401 GET "v2/seen.json?$NS&auth=$T3"
check "확인은 들어온 선생님이 모든 반 것을 읽음"         200 GET "v2/seen.json?$NS&auth=$T1"
check "로그인 없이 확인 지우기는 막힘"                   401 DELETE "v2/seen/$C/u1.json?$NS"
check "공지와 확인을 한 번에 지움"                       200 PATCH "v2.json?$NS&auth=$T1" "{\"classes/$C/notices/u1\":null,\"acks/$C/u1\":null,\"seen/$C/u1\":null}"
check "공지와 전달 확인을 한 번에 지움"                  200 PATCH "v2.json?$NS&auth=$T1" "{\"classes/$C/notices/n1\":null,\"acks/$C/n1\":null}"

echo "선생님끼리 쓰는 것"
check "자주 쓰는 문구 쓰기"                              200 PUT "v2/staff/presets.json?$NS&auth=$T1" '["종례가 10분 늦어집니다","교무실로 와 주세요"]'
check "100자가 넘는 문구는 거부"                         401 PUT "v2/staff/presets.json?$NS&auth=$T1" "[\"$(printf '가%.0s' $(seq 101))\"]"
check "문구는 로그인 없이 못 읽음"                       401 GET "v2/staff/presets.json?$NS"
check "문구는 못 들어온 사람이 못 씀"                    401 PUT "v2/staff/presets.json?$NS&auth=$T3" '["x"]'
check "서버 시각 받기"                                   200 PUT "v2/staff/clock/$U1.json?$NS&auth=$T1" '{".sv":"timestamp"}'
check "남의 자리에 서버 시각 쓰기는 막힘"                401 PUT "v2/staff/clock/$U2.json?$NS&auth=$T1" '{".sv":"timestamp"}'
check "못 들어온 사람은 서버 시각을 못 받음"             401 PUT "v2/staff/clock/$U3.json?$NS&auth=$T3" '{".sv":"timestamp"}'
check "v2 에 정해지지 않은 항목은 거부"                  401 PUT "v2/memo.json?$NS&auth=$T1" '"x"'
check "v2 밖에는 쓰지 못함"                              401 PUT "classes/x/name.json?$NS&auth=$T1" '"x"'

echo "비밀번호 바꾸기"
check "못 들어온 사람은 못 바꿈"                         401 PATCH "v2/auth.json?$NS&auth=$T3" "{\"pw\":\"$BADPW\",\"members/$U3\":\"$BADPW\"}"
check "들어온 선생님이 바꿈"                             200 PATCH "v2/auth.json?$NS&auth=$T1" "{\"pw\":\"$PW2\",\"members/$U1\":\"$PW2\"}"
check "바꾼 선생님은 계속 씀"                            200 PUT "v2/classes/$C/zones.json?$NS&auth=$T1" '"복도: 1~5번"'
check "예전 비밀번호로 들어온 선생님은 반 목록을 못 읽음" 401 GET "v2/index.json?$NS&auth=$T2"
check "예전 비밀번호로 들어온 선생님은 공지를 못 씀"     401 PUT "v2/classes/$C/notices/n9.json?$NS&auth=$T2" '{"text":"x","showAt":1,"expireAt":2}'
check "예전 비밀번호로 들어온 선생님은 다시 못 바꿈"     401 PATCH "v2/auth.json?$NS&auth=$T2" "{\"pw\":\"$PW\",\"members/$U2\":\"$PW\"}"
check "예전 비밀번호로는 다시 못 들어옴"                 401 PUT "v2/auth/members/$U2.json?$NS&auth=$T2" "\"$PW\""
check "새 비밀번호로 다시 들어옴"                        200 PUT "v2/auth/members/$U2.json?$NS&auth=$T2" "\"$PW2\""
check "다시 들어온 선생님은 반 목록을 읽음"              200 GET "v2/index.json?$NS&auth=$T2"
check "이 기기에서 나가기(자기 등록 지우기)"             200 DELETE "v2/auth/members/$U2.json?$NS&auth=$T2"
check "나간 뒤에는 반 목록을 못 읽음"                    401 GET "v2/index.json?$NS&auth=$T2"
check "칠판은 비밀번호가 바뀌어도 계속 읽음"             200 GET "v2/classes/$C.json?$NS"

echo "반 지우기"
check "못 들어온 사람은 반을 못 지움"                    401 PATCH "v2.json?$NS&auth=$T3" "{\"classes/$C\":null,\"index/$C\":null,\"presence/$C\":null,\"acks/$C\":null}"
check "들어온 선생님이 반을 통째로 지움(사진도 함께)"    200 PATCH "v2.json?$NS&auth=$T1" "{\"classes/$C\":null,\"index/$C\":null,\"presence/$C\":null,\"acks/$C\":null,\"photos/$C\":null}"
check "지운 반에는 켜짐 신호를 못 씀"                    401 PUT "v2/presence/$C.json?$NS" '{"seen":{".sv":"timestamp"},"ver":"2.2"}'

owner DELETE "v2.json"
echo "통과 $pass, 실패 $fail"; [ "$fail" = 0 ]
