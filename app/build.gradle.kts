plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.classboard"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.classboard"
        // 컴시간 연동 코드가 날짜·Base64 등 안드로이드 8.0(26) 이상의 기능을 쓴다.
        minSdk = 26
        targetSdk = 34
        // 판 번호(versionName)를 따라 정한다: 3.9 → 3090. 깃허브가 만든 것과 여기서 만든 것이 같은 번호라
        // 어느 쪽을 깔아 두었든 덮어 설치된다 (예전에는 깃허브가 만든 것만 번호가 커서, 그것을 깐 칠판에는 여기서 만든 것이 깔리지 않았다)
        versionName = "3.14"
        versionCode = versionName!!.split('.').let { it[0].toInt() * 1000 + it[1].toInt() * 10 }
    }

    signingConfigs {
        // 비밀 키가 아니라 "항상 같은 서명"을 위한 고정 디버그 키 (비밀번호는 안드로이드 표준 디버그 값).
        create("fixed") {
            storeFile = file("classboard-debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        debug { signingConfig = signingConfigs.getByName("fixed") }
        release {
            // 쓰지 않는 코드와 리소스를 걷어 내 APK 를 작게 만든다.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("fixed")
        }
    }

    // 코틀린 라이브러리에 딸려 오지만 이 앱은 쓰지 않는 파일은 APK 에 넣지 않는다.
    packaging {
        resources.excludes += setOf("kotlin/**", "META-INF/*.version", "kotlin-tooling-metadata.json", "DebugProbesKt.bin")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.isIncludeAndroidResources = true
    }
}

// 알림판 화면: 예시 화면과 같은 파일(board/board.html)을 앱에 넣는다.
// 예시 화면은 길이를 cqw(칠판 그림 너비의 1%)로 적는데, 오래된 화면 엔진은 이 단위를 모른다.
// 그래서 넣을 때 "4.6cqw" 를 "calc(4.6 * var(--u))" 로 바꾸고, --u 는 화면 크기를 보고 파일 안의 스크립트가 정한다.
val boardPage by tasks.registering(Copy::class) {
    from(rootProject.file("board/board.html")) {
        filter { line -> line.replace(Regex("""(-?\d*\.?\d+)cqw""")) { "calc(${it.groupValues[1]} * var(--u))" } }
    }
    // 화면이 쓰는 글꼴(나눔스퀘어라운드 woff2). 글자를 바꾸는 위의 filter 가 닿지 않게 따로 옮긴다
    from(rootProject.file("board/fonts")) { into("fonts") }
    into(layout.buildDirectory.dir("generated/boardPage"))
}
android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/boardPage"))
tasks.named("preBuild") { dependsOn(boardPage) }

// 이 앱을 만든 때를 적어 둔다(assets/page-built.txt, 밀리초). 칠판이 인터넷에서 받은 알림판 화면이
// 앱에 든 화면보다 새것인지를 이 값으로 가린다(PageSync): 이 뒤에 게시된 화면만 받아 쓴다.
val pageStamp by tasks.registering {
    val out = layout.buildDirectory.dir("generated/pageStamp")
    outputs.dir(out)
    outputs.upToDateWhen { false }
    doLast { out.get().asFile.apply { mkdirs() }.resolve("page-built.txt").writeText(System.currentTimeMillis().toString()) }
}
android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/pageStamp"))
tasks.named("preBuild") { dependsOn(pageStamp) }

// 급식·학사일정을 앱에 담아 두기(선택): -PseedFile=파일 을 주면 그 파일을 assets/seed.json 으로 넣는다.
// 칠판이 나이스에 접속하지 못할 때 대신 보여 줄 자료다(tools/neis-seed.py 로 만든다). 주지 않으면 넣지 않는다.
// 학교 하나의 자료라서 저장소에는 두지 않는다.
val seedAsset by tasks.registering(Sync::class) {
    val seed = (project.findProperty("seedFile") as String?)?.takeIf { it.isNotBlank() }
    if (seed != null) from(seed) { rename { "seed.json" } }
    into(layout.buildDirectory.dir("generated/seedAsset"))
}
android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/seedAsset"))
tasks.named("preBuild") { dependsOn(seedAsset) }

dependencies {
    // 컴시간 응답(JSON) 해석용. 컴시간 연동 코드(app/classboard/comcigan)가 쓴다.
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation(kotlin("test-junit"))
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.13")
}

tasks.withType<Test>().configureEach {
    // 에뮬레이터 연동 시험용: -PrtdbTestUrl=http://127.0.0.1:9000/?ns=xxx
    systemProperty("rtdbTestUrl", (project.findProperty("rtdbTestUrl") ?: "").toString())
    // 화면 그림 저장용: -PrenderDir=/어떤/폴더 (기기 없이 칠판 화면 모양을 PNG 로 확인)
    systemProperty("renderDir", (project.findProperty("renderDir") ?: "").toString())
    // 알림판 화면에 넘길 자료 저장용: -PboardDataDir=/어떤/폴더 (브라우저 시험에서 같은 자료로 화면을 그려 본다)
    systemProperty("boardDataDir", (project.findProperty("boardDataDir") ?: "").toString())
    // 진짜 나이스 서버에 붙어 보는 시험은 학교를 줄 때만 돈다: -PneisLive=교육청코드:학교코드:학교이름
    systemProperty("neisLive", (project.findProperty("neisLive") ?: "").toString())
    // 입력 페이지가 실제로 넣은 자료를 앱이 읽는지 보는 시험: -PwebDump=파일 (tools/web-check.js 를 DUMP=파일 로 돌려 만든다)
    systemProperty("webDump", (project.findProperty("webDump") ?: "").toString())
    // 게시되는 알림판 화면(바꾸기 전의 것): 칠판이 받아서 바꾼 결과가 앱에 넣은 것과 같은지 본다 (PageSyncTest)
    systemProperty("boardPageSrc", rootProject.file("board/board.html").absolutePath)
    // 게시된 알림판 화면을 진짜로 받아 보는 시험은 달라고 할 때만 돈다: -PpageLive=1
    systemProperty("pageLive", (project.findProperty("pageLive") ?: "").toString())
    // 진짜 날씨 서버에서 받아 보는 시험은 달라고 할 때만 돈다: -PweatherLive=1
    systemProperty("weatherLive", (project.findProperty("weatherLive") ?: "").toString())
}
