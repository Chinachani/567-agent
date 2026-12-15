package org.agent567.android.core.model

data class User(
    val id: Long,
    val username: String,
    val nickname: String,
    val phone: String? = null,
    val email: String? = null,
    val avatar: String = "",
    val isActive: Boolean = true,
    val createdAt: String? = null,
    val quota: Long = 0,
    val role: Int = 1,
) {
    val isAdmin: Boolean get() = role == 10 || role == 100
}
