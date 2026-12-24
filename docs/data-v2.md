# 자료 구조 (v2)

입력 페이지(`web/`)가 쓰고 칠판 앱(`app/`)이 읽는 파이어베이스 Realtime Database 구조. 보안 규칙은 `database.rules.json`.

학교 하나가 데이터베이스 하나를 쓴다. 선생님은 공용 비밀번호 하나로 들어오고, 들어온 선생님은 모든 반의 자료를 넣고 고칠 수 있다. 칠판은 로그인 없이 반 코드로 읽는다.

## 들어오기 (공용 비밀번호)

- 입력 페이지는 파이어베이스 익명 로그인으로 `uid` 를 받는다 (REST: Identity Toolkit `accounts:signUp`, 토큰 갱신은 `securetoken`)
- 비밀번호는 `sha256("classboard|" + 비밀번호)` 의 16진수 64자로만 주고받는다
- `/v2/auth/pw` 는 아무도 읽지 못한다. `/v2/auth/members/{uid}` 에 같은 값을 써 넣는 데 성공하면 그 `uid` 가 "들어온 선생님"이다
- 비밀번호를 바꾸면 `pw` 가 바뀌어, 예전 값을 써 둔 사람은 모두 다시 입력해야 한다
- `/v2/auth/ready` 가 `true` 가 아니면 아직 비밀번호를 정하지 않은 것이다. 처음 연 사람이 정한다

```
/v2/auth
  ready: true                      누구나 읽음. pw 와 함께만 쓸 수 있다
  pw: "<64자>"                     읽기 불가. 없을 때는 로그인한 누구나, 있을 때는 들어온 선생님만 쓴다
  members/{uid}: "<64자>"          본인만 읽고 쓴다. pw 와 같은 값만 쓸 수 있다 (지우기는 가능)
```

"들어온 선생님" 조건: `auth != null && members/{auth.uid} === pw`

## 반 (반 코드를 아는 사람은 읽는다, 들어온 선생님만 쓴다)

반 코드는 추측할 수 없는 8자(`abcd-efgh`, 소문자와 숫자). `/v2/classes` 를 통째로 읽을 수는 없다.

```
/v2/classes/{code}
  name: "1학년 3반"                                  40자까지
  notices/{id}: { text, urgent?, showAt, expireAt, due?, bannerSec?, createdAt?, all?, to?, by?, date?, period?, order? }
    (all: 입력 페이지에서 여러 반("모든 반" 또는 학년 묶음)으로 보낸 공지. 그 반들에 같은 {id}로 들어가고, 내리기·지우기도 그 반들에서 함께 한다)
    (to: 학년 묶음으로 보낸 공지의 받는 반 이름, 예: "1·2학년". 20자까지. 없으면 "모든 반". 학년은 반 이름 앞의 숫자에서 읽는다("1학년 3반", "1-3").
     예전 보안 규칙이 to 를 거부하면 입력 페이지가 to 없이 다시 보낸다)
    (date: 일정 날 "YYYY-MM-DD", period: 그날 교시 1~10. 칠판은 "12월 28일 1교시"를 앞에 붙이고, 전날에는 "내일", 그날에는 "오늘", 그 교시 동안에는 "지금!"으로 쓴다)
    (order: 칠판에 보이는 차례 0~1000. 입력 페이지의 ↑↓가 보이는 공지 모두에 1부터 적는다. 없는 공지(새로 보낸 것)는 긴급, 띄운 때 늦은 차례로 맨 위에 온다)
    (by: 보내는 사람, 12자까지. 입력 페이지는 처음 들어올 때 담임쌤·국어쌤…학생회·없음 가운데 한 번 고르게 해 그 기기에 기억하고(localStorage classboard.v2.by, 없음은 ""), 그 이름을 적고, 칠판은 공지 줄 오른쪽 끝에 작게 쓴다. 입력 페이지는 /v2/seen 을 읽을 수 있을 때(= 최신 규칙)만 보낸다)
      text 300자까지, showAt·expireAt·createdAt 은 밀리초 시각, due 는 "YYYY-MM-DD", bannerSec 은 10~3600
  perfs/{id}:     { subject, text?, date }           수행평가. subject 12자, text 40자, date "YYYY-MM-DD"
  letters/{id}:   { text, date }                     가정통신문. text 60자, date 는 내는 날
  birthdays/{id}: { name, md }                       name 20자, md 는 "MM-DD"
  zones: "교실 쓸기: 1~5번\n복도: 6~10번"            청소 구역. 한 줄에 "구역: 맡은 사람". 600자까지
  photoList/{id}: { w, h, at }                      앨범 사진 목록 (크기와 올린 때). 사진 자체는 /v2/photos 에 같은 {id}로
  on: { tt, dday, meal, mealboth, ac, bday, perf, letter, hide, clean, morning, closing, photo, ... }
      칸 켜고 끄기. 끈 것만 false 로 적는다 (없으면 켜진 것)
      mealboth(2.7): 점심·저녁 함께 보기. true 로 적어야 켜진다(3.12부터. 그 전에는 없으면 켜진 것이었다).
        꺼져 있으면 한 끼씩 보인다: 점심시간이 끝날 때까지는 점심, 그 뒤에는 저녁이 먼저이고 칠판에서 옆으로 넘겨 다른 끼니와 다음 급식일을 본다
      sched(학사일정 판)는 2.6에서 판을 없애 쓰지 않는다. 규칙은 예전 자료를 위해 그대로 받아 준다
      play: 미니 게임(칠판 맨 아래 줄의 단추로 여는 창). true 로 적어야 켜진다 (없으면 꺼진 것)
      playhide(3.6): 수업 시간에는 놀이 숨기기. true 로 적어야 켜진다
      gDraw·gPick·gAsk·gOmok·gChess·gDots·gQuiz·gBall·gSpeed·gCircle·gBlocks·gMerge·gTimer: 미니 게임 창에 보일 놀이. 뺀 것만 false 로 적는다 (없으면 보인다)
      themeNight·themeWalnut·themeInk: 바탕 테마(밤하늘·조각보·모눈종이). 고른 것 하나만 true, 칠판이면 모두 없다.
        스티커(밝은 테마)는 새 이름 없이 themeNight 와 themeInk 를 함께 true 로 적는다(보안 규칙을 다시 붙여 넣지 않게). 이 짝을 모르는 예전 화면에서는 밤하늘로 보인다
        크레파스(밝은 테마)도 같은 식으로 themeWalnut 과 themeInk 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 조각보로 보인다
        상자 고양이(밝은 테마)는 themeNight·themeWalnut·themeInk 셋을 모두 true 로, 하늘은 themeNight 와 themeWalnut 둘을 true 로 적는다. 이것을 모르는 예전 화면에서는 스티커(상자 고양이)나 밤하늘(하늘)로 보인다
        도트 게임은 themeInk 는 true, themeNight 는 false 로 적는다(true 로 적는 조합 일곱 가지를 다 써서 거짓을 쓴다. 다른 테마로 바꾸면 false 는 지운다). 이것을 모르는 예전 화면에서는 모눈종이로 보인다
      themeXmas·themeNewyear·themeGrad·themeSprout·themeBlossom·themeThanks·themeSnow: 시기별 테마를 직접 고른 것. 하나만 true.
        학교 축제 밤은 새 이름 없이 themeSprout 와 themeThanks 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 새 학기로 보인다
        학교 축제 낮(밝은 테마)은 themeSprout 와 themeBlossom 을 함께 true 로 적는다. 셋 다 true 면 밤이다
        독도는 themeGrad 와 themeXmas 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 졸업으로 보인다
        호국보훈은 themeThanks 와 themeNewyear 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 감사로 보인다
        비 오는 날은 themeSnow 와 themeXmas 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 크리스마스로 보인다
        여름은 themeBlossom 과 themeSnow 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 벚꽃으로 보인다
        광복은 themeNewyear 와 themeSnow 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 새해로 보인다
        한가위는 themeThanks 와 themeSnow 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 감사로 보인다
        한글날은 themeSprout 와 themeNewyear 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 새 학기로 보인다
        단풍은 themeBlossom 과 themeThanks 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 벚꽃으로 보인다
        수능 응원은 themeGrad 와 themeSnow 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 졸업으로 보인다
        시험기간은 themeGrad 와 themeNewyear 를 함께 true 로 적는다. 이 짝을 모르는 예전 화면에서는 졸업으로 보인다
      focus(3.11 화면): false 면 시간대별 강조(아침의 공지·시간표, 점심 전후의 급식 판 노란 테두리)를 하지 않는다. 없으면 한다
      themeAuto: false 면 시기별 테마(크리스마스, 새해, 졸업, 학교 축제, 새 학기, 벚꽃, 감사, 호국보훈, 여름, 광복, 한가위, 한글날, 독도, 단풍, 수능 응원, 시험기간)와 날씨 테마(눈 오는 날, 비 오는 날)를 켜지 않는다. 칠판 앱(3.0부터)은 이 반의 날씨도 받지 않는다

/v2/photos/{code}/{id}: { data: "data:image/jpeg;base64,..." }
      앨범 사진. 긴 변 1280 이하로 줄인 JPEG, 360000자까지. 반 자료와 따로 두어 칠판이 공지를 받을 때마다 사진까지 받지 않게 한다.
      칠판은 photoList 에 새로 생긴 것만 한 번 받아 기기에 저장해 둔다. photoList 와 함께 쓰고 함께 지운다(넣을 때 규칙이 짝과 반 이름을 확인한다).
      입력 페이지는 반마다 6장까지만 올린다

/v2/index/{code}: "1학년 3반"        반 목록. 들어온 선생님만 읽고 쓴다
```

## 학교 공통 (누구나 읽는다, 들어온 선생님만 쓴다. 학생 이름을 넣지 않는다)

```
/v2/school
  day: { date: "YYYY-MM-DD", mode: "short" | "mock" }     그 날짜에만 적용. 다음 날에는 저절로 평소로 돌아간다
  bells:
    normal: { starts: ["08:40", ...], classMin: 50, clean: "16:10", closingEnd: "16:30" }
    short:  { starts: [...], classMin: 40, clean: "15:10", closingEnd: "15:30" }
    mock:   { items: [{ no: "1교시", sub: "국어", start: "08:40", end: "10:00", rest?: true }], clean: "16:40", closingEnd: "17:00" }
      없는 것은 화면의 기본값을 쓴다 (board/board.html 의 SCHEDULES)
  afterOff/{id}: { date: "YYYY-MM-DD", name }             그날 휴강인 방과후 강좌. name 30자
  afterAll/{id}: { date: "YYYY-MM-DD", keep? }            그날 방과후 전체 휴강. keep 은 그래도 하는 강좌를 쉼표로 이은 것(100자까지).
                                                          전체 휴강인 날에는 afterOff 를 보지 않는다
  events/{id}:   { name, date }                           머리줄 D-day 로 보일 시험·방학. name 20자
```

## 칠판이 쓰는 것 (로그인 없이)

```
/v2/presence/{code}: { seen: <서버 시각>, ver: "3.2" }    1분마다. 들어온 선생님만 읽는다
/v2/acks/{code}/{noticeId}: <서버 시각>                   공지를 받았다는 표시. 한 번만 쓸 수 있고, 들어온 선생님만 읽고 지운다
/v2/seen/{code}/{noticeId}: <서버 시각>                   교실에서 누가 긴급 공지의 "확인"을 눌렀다는 표시(앱 3.11). 한 번만 쓸 수 있고, 들어온 선생님만 읽고 지운다
```

## 선생님끼리 쓰는 것 (들어온 선생님만 읽고 쓴다. 칠판은 읽지 않는다)

```
/v2/staff
  presets: ["종례가 10분 늦어집니다", ...]     예전 입력 페이지의 "자주 쓰는 문구". 30개까지, 하나에 100자까지. 지금 입력 페이지는 이 문구 줄을 보이지 않고, 백업·되돌리기와 보안 규칙 확인에만 읽는다
  clock/{uid}: <서버 시각>                     입력 페이지가 들어올 때 서버 시각을 받으려고 잠깐 썼다가 지운다 (본인 것만 쓴다)
```

## 규칙이 더 막는 것

- 반 코드는 `A-Z a-z 0-9 _ -` 로 된 4~64자만 받는다 (칠판 앱의 설정 화면이 받는 꼴과 같다). 입력 페이지는 `abcd-efgh` 꼴만 만든다
- `/v2/presence/{code}` 는 그 반의 `name` 이 있을 때만 로그인 없이 쓸 수 있다 (없는 코드로 신호를 쌓지 못하게)
- `/v2/acks/{code}/{noticeId}` 는 그 공지가 있을 때만 쓸 수 있다
- `/v2/seen/{code}/{noticeId}` 는 그 공지가 있고 긴급(`urgent === true`)일 때만 쓸 수 있다. 값은 서버 시각(`now`)이어야 한다. 입력 페이지는 공지나 반을 지울 때 함께 지운다
- `bells.normal`, `bells.short` 는 `starts`, `classMin`(10~120), `clean`, `closingEnd` 가 모두 있어야 하고, `bells.mock` 은 `items`, `clean`, `closingEnd` 가 모두 있어야 한다. 시각은 `HH:MM`
- 정해지지 않은 항목은 어디에도 쓸 수 없다

## 칠판 앱이 읽는 방법

- `/v2/classes/{code}` 를 실시간(SSE)으로 받는다
- `/v2/school` 은 1분마다 읽는다
- 둘 다 기기에 저장해 두어, 인터넷이 끊겨도 마지막으로 받은 것을 보여 준다
- 급식과 학사일정은 데이터베이스를 거치지 않고 칠판이 나이스에서 직접 받는다. 시간표는 컴시간에서 받는다
