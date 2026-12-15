package org.agent567.android.ui.chat

import org.agent567.android.domain.ability.InstalledAbility
import org.agent567.android.domain.ability.MobileAbility
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MobileSlashCommandTest {
    private fun query(text: String, cursor: Int = text.length) = assertNotNull(composerQuery(text, cursor))

    @Test
    fun directDrawingIsTheOnlyDedicatedRouteAndKeepsExistingPrompt() {
        val request = parseMobileSlashRequest("/绘图 一只戴耳机的橘猫")
        assertEquals("image", request?.command?.id)
        assertEquals("一只戴耳机的橘猫", request?.prompt)
        assertNull(request?.unknownName)
        val command = composerCommands(emptyList(), true, false, false).first()
        val draft = "/绘图 一只猫"
        assertEquals("/image 一只猫", query(draft, 3).insert(draft, command).first)
        assertEquals("/image " to 7, query("/").insert("/", command))
        assertNull(parseMobileSlashRequest("/mcp:time 当前时间")?.command)
        assertNull(parseMobileSlashRequest("/skill:image 测试")?.command)
        assertNull(parseMobileSlashRequest("请帮我画图"))
    }

    @Test
    fun menuClosesAfterSelectionAndIgnoresEmailsPathsAndImagePrompts() {
        for (draft in listOf("普通消息", "name@example.com", "https://a.b/", "/tmp/", "foo/bar", "/image ",
            "/image 猫 @", "@\"a.txt\"", "/skill:abc ", "@ ", "")) {
            assertNull(composerQuery(draft, draft.length), draft)
        }
    }

    @Test
    fun installedSelectionUsesOnlyEnabledCompatibleEntriesAndKeepsTheRestOfTheDraft() {
        val items = listOf(
            InstalledAbility(MobileAbility("skill:read", "阅读", "文档理解"), skill = "hidden text"),
            InstalledAbility(MobileAbility("skill:disabled", "停用", ""), enabled = false),
            InstalledAbility(MobileAbility("mcp:unknown", "失效", "")),
            InstalledAbility(MobileAbility("mcp:deepwiki", "DeepWiki", "查项目")),
        )
        val installed = installedCommands(items)
        assertEquals(listOf("skill:read", "mcp:deepwiki"), installed.map { it.id })
        assertTrue(installed.first().matches("理解"))
        assertTrue(installed.last().matches("deep"))
        val draft = "比较 /阅 并整理"
        val (text, cursor) = query(draft, 5).insert(draft, installed.first())
        assertEquals("比较 /skill:read 并整理", text)
        assertEquals(text.indexOf(" 并"), cursor)
        assertFalse(text.contains("hidden text"))
        val commands = composerCommands(installed, false, false, false)
        assertTrue(commands.none { it.id in setOf("workspace_list_files", "image") })
        assertTrue(commands.single { it.id == "web_search" }.description.contains("已关闭"))
        val search = composerCommands(installed, true, false, true).single { it.id == "web_search" }
        assertTrue(search.matches("联网"))
        assertEquals("请联网搜索： Kotlin", query("/搜 Kotlin", 2).insert("/搜 Kotlin", search).first)
        val unsupported = composerCommands(installed, true, false, true, supportsTools = false)
        assertTrue(unsupported.single { it.id == "web_search" }.description.contains("切换模型"))
    }

    @Test
    fun fileReferencesAreQuotedRelativePathsAndPreserveChineseAndSpaces() {
        val commands = fileCommands(listOf("../secret", "/root", "a\nb", ".567agent/runs/test.log", "文件/图 表.md", "文件/图 表.md"))
        val command = commands.single()
        assertTrue(command.matches("文件/图"))
        val text = "请看@文件/图"
        assertTrue(query(text).files)
        assertEquals("请看@\"文件/图 表.md\" ", query(text).insert(text, command).first)
        assertEquals("@\"a\\\"b.md\"", fileCommands(listOf("a\"b.md")).single().insertion)
    }
}
