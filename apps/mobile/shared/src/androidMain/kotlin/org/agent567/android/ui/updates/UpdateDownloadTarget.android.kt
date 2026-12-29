package org.agent567.android.ui.updates

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import org.agent567.android.core.updates.RELEASE_PACKAGE

@Composable
actual fun canUseReleaseApk(): Boolean = LocalContext.current.packageName == RELEASE_PACKAGE
