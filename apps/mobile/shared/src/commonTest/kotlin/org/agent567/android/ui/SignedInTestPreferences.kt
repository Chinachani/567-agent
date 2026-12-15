package org.agent567.android.ui

import org.agent567.android.app.AppPreferences

/** Restore a saved sign-in without sending test credentials to any external service. */
internal fun AppPreferences.withTestLogin() = apply {
    setServerUrl("http://127.0.0.1:1")
    authToken = "local-test-session"
    welcomed = true
}
