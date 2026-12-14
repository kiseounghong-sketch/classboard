// 출처: mchany/comcigan-neo core/comcigan 시험 코드 (EncodedFieldsTest.kt), MIT 라이선스. 패키지 이름만 바꿨다.
package app.classboard.comcigan

import kotlin.test.*
import kotlinx.serialization.json.*
import java.net.URLDecoder
import java.util.Base64

class EncodedFieldsTest {
    private val decoder = """
        function QnmsbChange(value) {
            if(value==undefined || value==='') return '';
            var key=String.fromCharCode(75,101,121,49);
            var raw=atob(value);
            var bytes=new Uint8Array(raw.length);
            for(var i=0;i<bytes.length;i++) {
                bytes[i]=raw.charCodeAt(i)^key.charCodeAt(i%key.length);
            }
            return new TextDecoder('euc-kr',{fatal:true}).decode(bytes);
        }
        var start=new Date(QnmsbChange(자료.자료901));
        var time=자료.자료902[교시-1];
    """.trimIndent()
    /**
     * 역할: 운영 키를 포함하지 않는 새 필드 인코딩 페이지를 만든다.
     * 입력: 없음.
     * 출력: 고정된 합성 서비스 페이지.
     */
    private fun page() = TokenFixtures.page().replace("da1=H시간표.자료13;","da1=QnmsbChange(H시간표.자료13);") + decoder

    private val renamedFields = mapOf(
        "자료11" to "Teacher7", "자료12" to "Subject8", "자료13" to "Updated9",
        "자료14" to "Current4", "자료15" to "Original5", "자료901" to "Start6", "자료902" to "Times7",
    )
    private val timetableData = """{"자료901":"eVVLB2ZUSBx7XA==","자료902":["09:00"],"자료13":"eVVLB2ZUSBx6VFkAeV9KBXFQTw==",
        "학급수":[1,1],"분리":1000,"자료11":["","+tbC1mE="],"자료12":[0,"95O+4Q=="],
        "자료14":[[],[[],[1,[1,1001]]]],"자료15":[[],[[],[1,[1,1001]]]]}"""

    private fun renameFields(source: String) =
        renamedFields.entries.fold(source) { text, (old, new) -> text.replace(old, new) }

    private fun numericPage() = renameFields(page())
        .replace("QAjaxSchool", "findSchool7")
        .replace("QAjaxTimetable", "requestTable8")
        .replace("QnmsbChange", "decodeText9")
        .replace("sc_data", "loadTable1")
        .replace("_enc5", "_4317") + """

        function loadTable1(sc, sc2, r, nw) {
            var da1='0';
            requestTable8(sc, sc2, da1, r, function(data) {});
        }
        """.trimIndent()

    @Test fun `renamed numeric protocol builds requests and parses authenticated results`() {
        val codes = ComciganParser.serviceCodes(numericPage())
        assertEquals("4317", codes.responseFormat)
        assertEquals(TokenFixtures.TOKEN, codes.requestToken?.headerValue())
        fun payload(path: String) =
            Base64.getDecoder().decode(URLDecoder.decode(path.substringAfter('?'), "UTF-8")).decodeToString()
        assertEquals("321l%ED%95%99%EA%B5%90_4317", payload(codes.searchPath("학교")))
        assertEquals("98765_123_0_7_4317", payload(codes.timetableRequestPath(123, 7)))

        val search = """{"학교검색":[[12694,"ipPGmw==","ipPGmw==","ignored","eldK",0],
            [0,"알림","없으면 추가 검색하세요","ew=="]]}"""
        val school = ComciganParser.schools(TokenFixtures.encrypt(search, "4317"), codes).single()
        assertEquals(School(123, "지역", "지역"), school)
        assertTrue(ComciganParser.schools(TokenFixtures.encrypt("""{"학교검색":[]}""", "4317"), codes).isEmpty())
        val selection = ClassSelection(school, 1, 1)
        val snapshot = ComciganParser.timetable(TokenFixtures.encrypt(renameFields(timetableData), "4317"), codes, selection, 1)
        assertEquals("2026-11-09", snapshot.weekStart)
        val slot = snapshot.slots.single()
        assertEquals("수학", slot.current?.subject)
        assertEquals("교사*", slot.current?.teacher)
        assertEquals("09:00", slot.startTime)
    }

    private val renamedTimestamp = "da1=decodeText9(schedule7.Updated9) || '0';"
    private val renamedRenderer = """
        function render7(자료,학년,반) {
            var old7, current7;
            for (var 요일=1;요일<6;요일++) {
                if (visible) {
                    old7=cell9(자료.Original5[학년][반][요일][교시]);
                    current7=cell9(자료.Current4[학년][반][요일][교시]);
                    var room=자료.Room8[학년][반][요일][교시];
                    var result=baSplit(current7,old7,자료.변경알림);
                }
            }
        }
    """.trimIndent()

    private fun renamedRolePage() = numericPage()
        .replace("da1=decodeText9(H시간표.Updated9);", "")
        .replace("일일자료=Q자료(자료.Current4[g][c][d][p]); 원자료=Q자료(자료.Original5[g][c][d][p]);", "")
        .replace("var da1='0';", "var da1='0'; if (useCache) { $renamedTimestamp }")
        .plus("\n$renamedRenderer")

    @Test fun `extracts renamed timetable fields by role and preserves current and original lessons`() {
        val codes = ComciganParser.serviceCodes(renamedRolePage())
        assertEquals("Updated9", codes.updatedField)
        assertEquals("Current4", codes.currentField)
        assertEquals("Original5", codes.originalField)
        val data = renameFields(timetableData)
            .replace("\"95O+4Q==\"", "\"95O+4Q==\",\"+tzH3w==\"")
            .replace("\"Original5\":[[],[[],[1,[1,1001]]]]", "\"Original5\":[[],[[],[1,[1,2001]]]]")
        val selection = ClassSelection(School(123, "지역", "지역"), 1, 1)
        val snapshot = ComciganParser.timetable(TokenFixtures.encrypt(data, "4317"), codes, selection, 1)
        assertEquals("2026-11-11 12:34:56", snapshot.serverUpdatedAt)
        val slot = snapshot.slots.single()
        assertEquals("수학", slot.current?.subject)
        assertEquals("국어", slot.original?.subject)
        assertTrue(slot.changed)
    }

    @Test fun `ignores comments strings and unrelated timetable field references`() {
        val page = renamedRolePage()
        val decoys = """
            // da1=decodeText9(fake9.Wrong1) || '0';
            var quoted="da1=decodeText9(fake9.Wrong2) || '0';";
        """.trimIndent()
        val withDecoys = page
            .replace("var da1='0';", "var da1='0';\n$decoys\n")
            .replace("var old7, current7;", """
                var old7, current7;
                /* current7=cell9(자료.Wrong4[학년][반][요일][교시]); */
                var quoted="old7=cell9(자료.Wrong5[학년][반][요일][교시]);";
            """.trimIndent())
            .plus("\nfunction unrelated() { da1=decodeText9(fake9.Wrong3) || '0'; }")
            .plus("\n/* ${renamedRenderer.replace("Original5", "Wrong6")} */")
            .plus("\nvar example = `${renamedRenderer.replace("Original5", "Wrong7")}`;")
        val codes = ComciganParser.serviceCodes(withDecoys)
        assertEquals("Updated9", codes.updatedField)
        assertEquals("Current4", codes.currentField)
        assertEquals("Original5", codes.originalField)
    }

    @Test fun `rejects missing or conflicting renamed field mappings`() {
        val page = renamedRolePage()
        for (invalid in listOf(
            page.replace(renamedTimestamp, "// $renamedTimestamp\n"),
            page.replace(renamedTimestamp, "var text=\"$renamedTimestamp\";"),
            page.replace(renamedTimestamp, "da1=decodeText9(schedule7.Updated9) || other();"),
            page.replace(renamedTimestamp, "$renamedTimestamp da1=decodeText9(schedule7.Other9) || '0';"),
            page.replace(renamedTimestamp, "$renamedTimestamp da1=decodeText9(schedule7.Other9) || other();"),
            page.replace(renamedTimestamp, "$renamedTimestamp da1='0';"),
            page.replace("baSplit(current7,old7,", "baSplit(current7,current7,"),
            page.replace("old7=cell9(자료.Original5", "// old7=cell9(자료.Original5"),
            page.replace("Original5[학년]", "Original5[반]"),
            page.replace("Original5[학년]", "Current4[학년]"),
            page.replace("var room=", "current7=cell9(자료.Other4[학년][반][요일][교시]); var room="),
            page + "\n" + renamedRenderer.replace("render7", "render8").replace("Original5", "Other5"),
            page.replace(renamedRenderer, "/* $renamedRenderer */"),
            page + "\n일일자료=Q자료(자료.Other4[g][c][d][p]); 원자료=Q자료(자료.Original5[g][c][d][p]);",
        )) {
            assertEquals(StructureSource.PROTOCOL, assertFailsWith<StructureChanged> {
                ComciganParser.serviceCodes(invalid)
            }.source)
        }
    }

    @Test fun `rejects ambiguous or mismatched numeric request grammar`() {
        val source = numericPage()
        for (invalid in listOf(
            source.replace("r+'_4317'", "r+'_4318'"),
            source.replace("r+'_4317'", "r+'_4317'+extra"),
            source.replace("./765432?'+btoa", "./999999?'+btoa"),
            source.replace("loadTable1('98765_',", "unrelated('98765_',"),
            source + "\nloadTable1('98766_',sc,1,'0');",
            source.replace("fatal:true", "fatal:false"),
            source.replace("Start6)", "Start6())"),
            source + "\nvar other=new Date(decodeText9(자료.Other8));",
        )) {
            val error = assertFailsWith<StructureChanged> { ComciganParser.serviceCodes(invalid) }
            assertEquals(StructureSource.PROTOCOL, error.source)
        }
    }

    @Test fun `rejects numeric responses with a different version or an altered version tag`() {
        val source = numericPage()
        val codes = ComciganParser.serviceCodes(source)
        val empty = """{"학교검색":[]}"""
        assertFailsWith<StructureChanged> { ComciganParser.schools(TokenFixtures.encrypt(empty, "4318"), codes) }
        val spoofed = TokenFixtures.encrypt(empty, "4318").replaceFirst("4318:", "4317:")
        val error = assertFailsWith<StructureChanged> { ComciganParser.schools(spoofed, codes) }
        assertEquals(StructureSource.PARSE, error.source)
        assertTrue(error.message.orEmpty().contains("무결성"))
    }

    /**
     * 역할: 새 래퍼가 있는 서비스 페이지와 인코딩된 학교 코드의 호환을 검증한다.
     * 입력: 합성 서비스 페이지와 독립적인 고정 CP949 문자열 벡터.
     * 출력: 학교명·지역명·학교 코드가 복원되면 통과한다.
     */
    @Test fun encodedSchoolAndFooter() {
        val codes = ComciganParser.serviceCodes(page())
        val json = """{"학교검색":[[12694,"ipPGmw==","ipPGmw==","ignored-decoy","eldK",0],[0,"알림","없으면 추가 검색하세요","ew=="]]}"""
        val result = ComciganParser.schools(TokenFixtures.encrypt(json),codes).single()
        assertEquals("지역",result.name)
        assertEquals("지역",result.region)
        assertEquals(123,result.code)
    }

    /**
     * 역할: 독립 생성 벡터로 CP949 확장 문자와 잘못된 인코딩 거부를 검증한다.
     * 입력: Node.js·iconv 기반 pycomcigan PR 18의 합성 문자열 벡터.
     * 출력: 정상 문자열은 정확히 복원되고 비정상 값은 형식 오류다.
     */
    @Test fun fixedVectorsAndStrictDecoding() {
        val fields = ComciganParser.serviceCodes(page()).textFields!!
        for ((encoded,plain) in listOf("34s=" to "뷁","+tbC1mE=" to "교사*","95O+4Q==" to "수학","eVVLB2ZUSBx7XA==" to "2026-11-09")) {
            assertEquals(plain,fields.decode(JsonPrimitive(encoded)))
        }
        for (bad in listOf(JsonPrimitive("!"),JsonPrimitive("AB=="),JsonPrimitive("yg=="),JsonPrimitive("95O+4Q==\n"),JsonPrimitive(0),buildJsonObject {})) {
            val error = assertFailsWith<StructureChanged> { fields.decode(bad) }
            assertNull(error.cause)
        }
        assertFalse(ComciganParser.serviceCodes(page()).toString().contains("75,101,121,49"))
    }

    /**
     * 역할: 변환 함수 또는 필드 참조가 알려진 문법에서 벗어나면 거부한다.
     * 입력: 연산·인코딩·키·필드 참조를 변조한 합성 페이지.
     * 출력: 모든 변조가 형식 오류로 중단된다.
     */
    @Test fun rejectsUnknownGrammarAndAmbiguousFields() {
        val source = page()
        for ((old,new) in listOf("fatal:true" to "fatal:false","'euc-kr'" to "'utf-8'","^key.charCodeAt" to "+key.charCodeAt","75,101,121,49" to "256","75,101,121,49" to "evil()","자료901" to "missing()")) {
            assertFailsWith<StructureChanged> { ComciganParser.serviceCodes(source.replace(old,new)) }
        }
        assertFailsWith<StructureChanged> { ComciganParser.serviceCodes(source+decoder) }
        assertFailsWith<StructureChanged> { ComciganParser.serviceCodes(source.replace("75,101,121,49",List(257){"1"}.joinToString(","))) }
        assertFailsWith<StructureChanged> { ComciganParser.serviceCodes(source+"new Date(QnmsbChange(자료.자료777));") }
        val changed = source.replace("자료901","자료777").replace("자료902","자료778").replace("75,101,121,49","51,52,53")
        assertNotNull(ComciganParser.serviceCodes(changed).textFields)
        val korean = source.replace("value","암호문").replace("var key=String","var 키=String")
            .replace("key.charCodeAt","키.charCodeAt").replace("key.length","키.length")
            .replace("raw","바이트문자열").replace("bytes","바이트")
        assertNotNull(ComciganParser.serviceCodes(korean).textFields)
    }

    /**
     * 역할: 인증된 시간표의 날짜·수업명·숫자 표식과 일과시간을 기존 모델로 복원한다.
     * 입력: 합성 AES 응답과 독립 고정 문자열 벡터.
     * 출력: 기존 시간표 모델에 날짜·수업·시작 시간이 채워지고 입력 JSON은 보존된다.
     */
    @Test fun restoresTimetableAndPreservesInput() {
        val codes = ComciganParser.serviceCodes(page())
        val data = timetableData
        val json = Json.parseToJsonElement(data).jsonObject
        val before = json.toString()
        val restored = codes.textFields!!.normalize(json,codes)
        assertEquals(before,json.toString())
        assertEquals("",restored.getValue("자료12").jsonArray[0].jsonPrimitive.content)
        val snapshot = ComciganParser.timetable(TokenFixtures.encrypt(data),codes,ClassSelection(School(123,"지역","지역"),1,1),1)
        assertEquals("2026-11-09",snapshot.weekStart)
        assertEquals("수학",snapshot.slots.single().current?.subject)
        assertEquals("교사*",snapshot.slots.single().current?.teacher)
        assertEquals("09:00",snapshot.slots.single().startTime)
        assertFailsWith<StructureChanged> { ComciganParser.timetable(TokenFixtures.encrypt("{}"),codes,snapshot.selection,1) }
        val encrypted = TokenFixtures.encrypt("{}")
        val head = encrypted.substringBeforeLast(':')
        val tag = encrypted.substringAfterLast(':')
        val tampered = head+":"+(if(tag[0]=='A') "B" else "A")+tag.drop(1)
        val error = assertFailsWith<StructureChanged> { ComciganParser.timetable(tampered,codes,snapshot.selection,1) }
        assertTrue(error.message!!.contains("무결성"))
    }
}
