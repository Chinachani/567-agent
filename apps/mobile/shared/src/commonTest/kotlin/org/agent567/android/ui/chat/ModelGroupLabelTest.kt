package org.agent567.android.ui.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import org.agent567.android.core.net.Agent567Json
import org.agent567.android.domain.conversation.parseModelCatalog

class ModelGroupLabelTest {
    @Test
    fun legacyDesktopGatewayUsesCurrentLabelAndKeepsRouteAndCustomGroup() {
        val catalog = parseModelCatalog(Agent567Json.parseToJsonElement("""{
            "currentModelId":"vetta-go/chat",
            "models":[
                {"id":"vetta-go/chat"},
                {"id":"vetta-go/other","providerName":"Vetta Go","groupName":"自定义 Vetta 组"},
                {"id":"agent567-go/chat"},
                {"id":"vetta-go/named","providerName":"Vetta Go"}
            ]
        }"""))
        assertEquals(listOf("567 API", "自定义 Vetta 组", "567 API", "567 API"), catalog.models.map { it.displayGroupName() })
        val selected = catalog.models.single { it.id == catalog.currentModelId }
        assertEquals("vetta-go/chat", selected.id)
        assertEquals("vetta-go", selected.providerName)
        assertEquals("vetta-go", selected.groupName)
    }
}
