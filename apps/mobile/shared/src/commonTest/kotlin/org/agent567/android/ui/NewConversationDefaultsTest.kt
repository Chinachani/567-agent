package org.agent567.android.ui

import kotlin.test.Test
import kotlin.test.assertEquals

class NewConversationDefaultsTest {
    @Test
    fun newConversationStartsWithPhoneDirectChannel() {
        assertEquals(1, AppUiState().newConversationChannelIndex)
    }
}
