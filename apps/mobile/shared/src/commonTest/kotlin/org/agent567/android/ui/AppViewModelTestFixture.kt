package org.agent567.android.ui

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.agent567.android.app.AppContainer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest

@OptIn(ExperimentalCoroutinesApi::class)
abstract class AppViewModelTestFixture {
    protected val dispatcher = StandardTestDispatcher()
    private val models = mutableListOf<AppViewModel>()
    private val containers = mutableSetOf<AppContainer>()

    @BeforeTest
    fun setUp() = Dispatchers.setMain(dispatcher)

    protected fun createViewModel(container: AppContainer): AppViewModel {
        containers.add(container)
        return AppViewModel(container).also(models::add)
    }

    @AfterTest
    fun tearDown() {
        // Restoring a sign-in launches profile and catalog requests outside the test scheduler.
        // Finish their callbacks before the next test replaces Dispatchers.Main.
        try {
            val jobs = models.map { it.viewModelScope.coroutineContext.job }
            jobs.forEach { it.cancel() }
            runTest(dispatcher) { jobs.joinAll() }
        } finally {
            Dispatchers.resetMain()
            containers.forEach { it.close() }
        }
    }
}
