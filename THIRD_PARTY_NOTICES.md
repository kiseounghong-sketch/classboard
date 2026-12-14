# 다른 곳에서 가져온 코드

## 컴시간 연동 (`app/src/main/kotlin/app/classboard/comcigan`, 같은 이름의 시험 코드)

[mchany/comcigan-neo](https://github.com/mchany/comcigan-neo) 의 `core/comcigan` 과 `core/model` 일부를 옮겨 왔습니다.
가져온 시점의 커밋은 `c7fd2736ac1376a060a3a806b846badeac708335` 입니다.
그 코드는 [hegelty/pycomcigan](https://github.com/hegelty/pycomcigan) 에서 나왔습니다.

- 라이선스: 둘 다 MIT. 전문은 `third_party/comcigan-neo/` 와 앱 안의 "오픈소스 안내"(`app/src/main/assets/open_source_notices.txt`)에 있습니다.
- 그대로 옮긴 파일: `ComciganServicePage.kt`, `ComciganParser.kt`, `ComciganResponseDecoder.kt`, `EncodedTextFields.kt`, `ComciganPublishedWeeks.kt` 와 시험 코드. 패키지 이름만 바꿨습니다.
- 고친 파일:
  - `ComciganClient.kt`: 조회 순서와 재시도 규칙은 그대로 두고, 통신을 OkHttp·코루틴에서 안드로이드 기본 `HttpURLConnection` 으로 바꿨습니다.
  - `Models.kt`: 필요한 자료형만 옮기고 저장용 표시(`@Serializable`)를 뺐습니다.
  - `RequestTokenTransportTest.kt`: 위 클라이언트에 맞게 서버 준비 부분만 바꿨습니다. `TestHttpServer.kt` 는 새로 썼습니다.

### 컴시간이 바뀌어 시간표가 안 나올 때

컴시간알리미는 공식 연동 방법을 제공하지 않고, 페이지와 응답 형식을 가끔 바꿉니다.
원본 저장소가 고쳐지면 위의 "그대로 옮긴 파일"을 다시 복사해 오면 됩니다
(첫 줄의 출처 주석을 남기고, `package` 줄과 `model` import 줄만 바꿉니다).
그런 다음 `./gradlew :app:testDebugUnitTest --tests "app.classboard.comcigan.*"` 로 확인합니다.

## 글꼴: 나눔스퀘어라운드 (`board/fonts`, `app/src/main/res/font`)

알림판 화면·입력 페이지·긴급 띠에 쓰는 둥근 글꼴입니다. (홈 화면 위젯은 기기 글꼴로 나옵니다. 안드로이드가 위젯에서는 앱에 든 글꼴을 읽지 않습니다.) 네이버가 만들어 배포하며(디자인: 산돌커뮤니케이션), [네이버 글꼴 모음](https://hangeul.naver.com/font)에서 받았습니다.

- 라이선스: SIL Open Font License 1.1. 전문은 `third_party/nanum-square-round/OFL.txt` 와 앱 안의 "오픈소스 안내"에 있습니다.
- 넣은 파일: 보통(R)과 굵게(B) 두 가지. `app/src/main/res/font` 의 OTF 는 배포 파일 그대로이고, `board/fonts` 의 WOFF2 는 같은 OTF 를 내용 변경 없이 압축만 다시 한 것입니다.
- 글꼴을 고치거나 일부 글자만 남긴 파일로 바꾸려면 글꼴 이름을 바꿔야 합니다(라이선스의 Reserved Font Name 조항). 그래서 글자를 덜어 내지 않고 통째로 넣었습니다.

## 라이브러리

- kotlinx.serialization (JSON), Kotlin 표준 라이브러리: Apache-2.0
