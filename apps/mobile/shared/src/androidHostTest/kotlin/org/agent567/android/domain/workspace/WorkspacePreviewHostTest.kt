package org.agent567.android.domain.workspace

import kotlinx.coroutines.runBlocking
import org.agent567.android.ui.workspace.inlineProjectResources
import org.agent567.android.ui.workspace.parseTable
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertTrue

class WorkspacePreviewHostTest {
    @Test fun longLinesAndBlankLinesAreBoundedWithoutBreakingUnicodeOrLineEndings() {
        val text = "a".repeat(2047) + "🤖" + "x".repeat(2045) + "\r\n" + "\n".repeat(2000) + "中文"
        val chunks = previewTextBlocks(text)
        assertEquals(text, chunks.joinToString(""))
        for (chunk in chunks) {
            assertTrue(chunk.length in 1..2048 && chunk.count { it == '\n' } <= 64)
            assertTrue(!chunk.first().isLowSurrogate() && !chunk.last().isHighSurrogate() && !chunk.endsWith('\r'))
        }
    }

    @Test fun tablesKeepQuotedCellsLineBreaksAndEmptyColumnsAndLimitSparseRows() {
        val csv = "\uFEFF名字,位置,备注\r\n张三,\"上海,中国\",\"说\"\"好\"\"\n下一行\"\n王五,,"
        val result = parseTable(csv, ',')
        assertEquals(listOf("张三", "上海,中国", "说\"好\"\n下一行"), result.rows[1])
        assertEquals(listOf("王五", "", ""), result.rows[2])
        assertTrue(!result.shortened)
        val sparse = parseTable("\t".repeat(5000) + "\n".repeat(3000), '\t')
        assertTrue(sparse.shortened && sparse.rows.size == 2000 && sparse.rows[0].size == 32)
        assertEquals("\"价格\"", parseTable("\"价格\"\t1", '\t', office = true).rows.first().first())
    }

    @Test fun htmlUsesRelativeProjectFilesAndLimitsRepeatedResources() = runBlocking {
        val files = InMemoryLocalWorkspaceRepository()
        val id = files.createProject("页面", WorkspaceTemplate.Html).id
        files.writeFile(id, "pages/style.css", "body{color:red}")
        files.writeFile(id, "pages/script.js", "console.log(1)")
        val styles = "<link href='style.css'>"
        val scripts = "<script src=\"./script.js\"></script>"
        val external = "<script src='https://example.org/script.js'></script>"
        val preview = inlineProjectResources(id, "pages/index.html", styles + scripts + external, files)
        assertTrue("body{color:red}" in preview && "console.log(1)" in preview && external in preview)
        assertFails { inlineProjectResources(id, "pages/index.html", scripts.repeat(33), files) }
        files.writeFile(id, "pages/script.js", "b".repeat(60_000))
        assertFails { inlineProjectResources(id, "pages/index.html", scripts.repeat(10), files) }
        Unit
    }
}
