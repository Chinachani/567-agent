package org.agent567.android.app

import org.agent567.android.core.settings.Agent567Settings
import com.russhwolf.settings.Settings
import com.russhwolf.settings.set
import io.ktor.http.Url
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.agent567.android.core.model.PublicModelCatalog
import org.agent567.android.core.model.PublicModelSnapshot
import org.agent567.android.core.model.ModelContextMetadata
import org.agent567.android.core.model.CachedModelContext
import org.agent567.android.core.model.GroupModelKind
import org.agent567.android.core.model.validModelContext
import org.agent567.android.core.net.Agent567Json
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.agent567.android.core.auth.SecretStore
import org.agent567.android.core.auth.SettingsSecretStore
import org.agent567.android.data.session.MIGRATION_BACKUP_LIMIT_OPTIONS_MB
import org.agent567.android.domain.remote.PairedDesktopCredentials
import org.agent567.android.domain.remote.PairingInvite
import org.agent567.android.domain.remote.normalizePairingBaseUrl
import org.agent567.android.domain.workspace.TermuxInstallSource
import org.agent567.android.core.ServiceRoute
import org.agent567.android.core.ServiceRouteCatalog
import org.agent567.android.core.normalizeServiceOrigin
import org.agent567.android.core.serviceIdentity

enum class StartupPage(val key: String) {
    NewChat("new_chat"),
    Assistant("assistant"),
    Sessions("sessions"),
    Programming("programming"),
    Devices("devices"),
    LastSession("last_session"),
}

enum class ThemeMode {
    System,
    Light,
    Dark,
    ;

    companion object {
        fun fromStorage(value: String?): ThemeMode =
            entries.firstOrNull { it.name == value } ?: Light
    }
}

/**
 * 应用级偏好：服务器、主题、上次会话/模型和本地交互策略。
 * 与 TokenStore 分离，避免鉴权与产品偏好耦合。
 */
class AppPreferences(
    settings: Settings = Settings(),
    private val secretStore: SecretStore = SettingsSecretStore(settings),
) {
    // Earlier versions allowed a manually entered server without route history.
    private val legacyServerWasSaved = settings.hasKey("vetta.prefs.server_url")
    private val storage = Agent567Settings(settings)

    internal fun mobileAbilities(source: org.agent567.android.domain.ability.MobileAbilitySource) =
        org.agent567.android.domain.ability.MobileAbilities(storage, { "${serviceIdentity(serverUrl.value)}:$authUserId" }, source, secrets = secretStore)

    var welcomed: Boolean
        get() = storage.getBoolean("agent567.onboarding.seen", false)
        set(value) { storage["agent567.onboarding.seen"] = value }

    internal var tourPending: Boolean
        get() = storage.getBoolean("agent567.tour.pending", false)
        set(value) { storage["agent567.tour.pending"] = value }

    var availableUpdateVersion: String
        get() = storage.getString("agent567.update.available.v1", "")
        set(value) { storage["agent567.update.available.v1"] = value }
    var updateCheckedForVersion: String
        get() = storage.getString("agent567.update.current.v1", "")
        set(value) { storage["agent567.update.current.v1"] = value }
    var lastUpdateCheckAt: Long
        get() = storage.getLong("agent567.update.last-check.v1", 0L)
        set(value) { storage["agent567.update.last-check.v1"] = value }
    var notifiedUpdateVersion: String
        get() = storage.getString("agent567.update.notified.v1", "")
        set(value) { storage["agent567.update.notified.v1"] = value }

    /** GitHub Release download routing: auto (MoreTools), direct, legacy proxy, or custom. */
    var downloadSource: String
        get() = storage.getStringOrNull(KEY_DOWNLOAD_SOURCE)
            ?.takeIf { source ->
                source == DOWNLOAD_SOURCE_AUTO || source == DOWNLOAD_SOURCE_GITHUB || source == DOWNLOAD_SOURCE_GH_PROXY ||
                    (source == DOWNLOAD_SOURCE_CUSTOM && customPrefix.isNotBlank())
            }
            ?: DOWNLOAD_SOURCE_AUTO
        set(value) {
            require(value == DOWNLOAD_SOURCE_AUTO || value == DOWNLOAD_SOURCE_GITHUB || value == DOWNLOAD_SOURCE_GH_PROXY || value == DOWNLOAD_SOURCE_CUSTOM) {
                "Unsupported GitHub download source"
            }
            storage[KEY_DOWNLOAD_SOURCE] = value
        }

    /** Validated HTTPS URL prefix for custom GitHub Release downloads; empty when unset/invalid. */
    var customPrefix: String
        get() = normalizeGitHubDownloadPrefix(storage.getStringOrNull(KEY_DOWNLOAD_CUSTOM_PREFIX)).orEmpty()
        set(value) {
            if (value.isBlank()) {
                storage.remove(KEY_DOWNLOAD_CUSTOM_PREFIX)
                return
            }
            val normalized = normalizeGitHubDownloadPrefix(value)
                ?: throw IllegalArgumentException("Custom download prefix must be a valid HTTPS URL without credentials, query, or fragment")
            storage[KEY_DOWNLOAD_CUSTOM_PREFIX] = normalized
        }

    private fun cachedServiceRoutes(): ServiceRouteCatalog? = runCatching {
        Agent567Json.decodeFromString<ServiceRouteCatalog>(storage.getStringOrNull("567agent.service-routes.catalog.v1") ?: return null)
            .takeIf { it.routes.isNotEmpty() && it.routes.size <= 50 && it.routes.all { route -> normalizeServiceOrigin(route.origin) == route.origin } && it.updatedAt != null && it.updatedAt > 0 }
    }.getOrNull()

    private fun knownServiceRoutes(): List<ServiceRoute> = runCatching {
        Agent567Json.decodeFromString<List<String>>(storage.getString("567agent.service-routes.known.v1", "[]"))
            .filter { normalizeServiceOrigin(it) == it }.takeLast(200).map { ServiceRoute(it) }
    }.getOrDefault(emptyList())

    private val trustedServiceRoutes: List<ServiceRoute>
        get() = (cachedServiceRoutes()?.routes.orEmpty() + ServiceRoute.entries + knownServiceRoutes()).distinctBy { it.origin }

    fun findServiceRoute(server: String): ServiceRoute? = ServiceRoute.fromServer(server, trustedServiceRoutes)

    fun serviceIdentity(server: String): String = serviceIdentity(server, trustedServiceRoutes)

    fun serviceRouteCatalog(): ServiceRouteCatalog {
        val cached = cachedServiceRoutes()
        val routes = (cached?.routes ?: ServiceRoute.entries).toMutableList()
        findServiceRoute(serverUrl.value)?.let { current -> if (routes.none { it.origin == current.origin }) routes.add(current) }
        return (cached ?: ServiceRouteCatalog()).copy(routes = routes, source = if (cached == null) "builtin" else "cache", refreshFailed = false)
    }

    fun cacheServiceRoutes(routes: List<ServiceRoute>) {
        require(routes.isNotEmpty() && routes.size <= 50 && routes.all { normalizeServiceOrigin(it.origin) == it.origin })
        storage["567agent.service-routes.catalog.v1"] = Agent567Json.encodeToString(ServiceRouteCatalog(routes, System.currentTimeMillis(), "cache"))
    }

    fun rememberServiceRoute(route: ServiceRoute) {
        val known = (knownServiceRoutes() + listOfNotNull(findServiceRoute(serverUrl.value)) + route).map { it.origin }.distinct().takeLast(200)
        storage["567agent.service-routes.known.v1"] = Agent567Json.encodeToString(known)
    }

    private val _serverUrl = MutableStateFlow(readServerUrl())
    val serverUrl: StateFlow<String> = _serverUrl.asStateFlow()

    init {
        // Canonicalize the two exact built-in endpoints, keeping custom overrides isolated.
        val prefix = "567agent.model-context.v1."
        storage.keys.filter { it.startsWith(prefix) }.forEach { key ->
            runCatching {
                val parts = Agent567Json.parseToJsonElement(key.removePrefix(prefix)) as? JsonArray ?: return@runCatching
                val server = (parts.firstOrNull() as? JsonPrimitive)?.content ?: return@runCatching
                if (findServiceRoute(server) == null) return@runCatching
                val canonical = prefix + JsonArray(listOf(JsonPrimitive(serviceIdentity(server))) + parts.drop(1)).toString()
                if (canonical != key) {
                    if (!storage.hasKey(canonical)) storage.getStringOrNull(key)?.let { storage[canonical] = it }
                    storage.remove(key)
                }
            }
        }
    }

    private val _themeMode = MutableStateFlow(ThemeMode.fromStorage(storage.getStringOrNull(KEY_THEME)))
    val themeMode: StateFlow<ThemeMode> = _themeMode.asStateFlow()

    private val _startupPage = MutableStateFlow(readStartupPage())
    val startupPage: StateFlow<StartupPage> = _startupPage.asStateFlow()

    private val _motionEnabled = MutableStateFlow(readBoolean(KEY_MOTION_ENABLED, true))
    val motionEnabled: StateFlow<Boolean> = _motionEnabled.asStateFlow()

    private val _inputPredictionEnabled = MutableStateFlow(readBoolean(KEY_INPUT_PREDICTION_ENABLED, true))
    val inputPredictionEnabled: StateFlow<Boolean> = _inputPredictionEnabled.asStateFlow()

    private val _toolRoundLimit = MutableStateFlow(
        storage.getStringOrNull(KEY_TOOL_ROUND_LIMIT)?.toIntOrNull()?.takeIf { it > 0 },
    )
    val toolRoundLimit: StateFlow<Int?> = _toolRoundLimit.asStateFlow()
    val suggestedToolRounds: Int
        get() = toolRoundLimit.value ?: storage.getStringOrNull(KEY_PREVIOUS_TOOL_ROUND_LIMIT)?.toIntOrNull()?.takeIf { it > 0 } ?: 8

    private val _workspaceAiWriteEnabled = MutableStateFlow(readBoolean(KEY_WORKSPACE_AI_WRITE, false))
    val workspaceAiWriteEnabled: StateFlow<Boolean> = _workspaceAiWriteEnabled.asStateFlow()

    private val _workspaceAiExecuteEnabled = MutableStateFlow(readBoolean(KEY_WORKSPACE_AI_EXECUTE, false))
    val workspaceAiExecuteEnabled: StateFlow<Boolean> = _workspaceAiExecuteEnabled.asStateFlow()

    private val _termuxInstallSource = MutableStateFlow(
        storage.getStringOrNull(KEY_TERMUX_INSTALL_SOURCE)?.let { saved ->
            TermuxInstallSource.entries.firstOrNull { it.name == saved }
        } ?: TermuxInstallSource.Current,
    )
    val termuxInstallSource: StateFlow<TermuxInstallSource> = _termuxInstallSource.asStateFlow()

    private val _workspaceWebSearchEnabled = MutableStateFlow(readBoolean(KEY_WORKSPACE_WEB_SEARCH, false))
    val workspaceWebSearchEnabled: StateFlow<Boolean> = _workspaceWebSearchEnabled.asStateFlow()

    private val _workspaceProjectId = MutableStateFlow(storage.getStringOrNull(KEY_WORKSPACE_PROJECT_ID)?.takeIf { it.isNotBlank() })
    val workspaceProjectId: StateFlow<String?> = _workspaceProjectId.asStateFlow()

    // Commands may contain private arguments. Keep them off the shared project tree.
    internal var workspaceCommandDrafts: Map<String, String>
        get() = runCatching {
            Agent567Json.decodeFromString<Map<String, String>>(secretStore.get(KEY_WORKSPACE_COMMANDS) ?: return emptyMap())
        }.getOrDefault(emptyMap())
        set(value) {
            if (value.isEmpty()) secretStore.remove(KEY_WORKSPACE_COMMANDS)
            else secretStore.put(KEY_WORKSPACE_COMMANDS, Agent567Json.encodeToString(value))
        }

    private val _autoRequestDesktopScreen = MutableStateFlow(readBoolean(KEY_AUTO_REQUEST_DESKTOP_SCREEN, false))
    val autoRequestDesktopScreen: StateFlow<Boolean> = _autoRequestDesktopScreen.asStateFlow()

    private val _showBottomNavLabels = MutableStateFlow(readBoolean(KEY_SHOW_BOTTOM_NAV_LABELS, true))
    val showBottomNavLabels: StateFlow<Boolean> = _showBottomNavLabels.asStateFlow()

    private val _confirmBeforeDelete = MutableStateFlow(readBoolean(KEY_CONFIRM_DELETE, true))
    val confirmBeforeDelete: StateFlow<Boolean> = _confirmBeforeDelete.asStateFlow()

    private val _migrationBackupLimitMb = MutableStateFlow(readMigrationBackupLimitMb())
    val migrationBackupLimitMb: StateFlow<Int> = _migrationBackupLimitMb.asStateFlow()

    var lastSessionId: String?
        get() = storage.getStringOrNull(KEY_LAST_SESSION)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_LAST_SESSION) else storage[KEY_LAST_SESSION] = value
        }

    var lastModelId: String?
        get() = storage.getStringOrNull(KEY_LAST_MODEL)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_LAST_MODEL) else storage[KEY_LAST_MODEL] = value
        }

    val remotePairingId: String?
        get() = storage.getStringOrNull(KEY_REMOTE_PAIRING_ID)

    // Keep existing phone drafts readable while any of the paired computers remain.
    internal val pairedDraftOwnerId: String?
        get() = storage.getStringOrNull(KEY_PAIRED_DRAFT_OWNER) ?: remotePairingId

    internal val pairedDesktop: PairedDesktopCredentials? get() = pairedDesktops.firstOrNull()

    internal val pairedDesktops: List<PairedDesktopCredentials>
        get() {
            val saved = secretStore.get(KEY_PAIRED_DESKTOPS) ?: return listOfNotNull(legacyPairedDesktop())
            return decodePairings(saved).orEmpty()
        }

    private fun decodePairings(saved: String): List<PairedDesktopCredentials>? =
        runCatching { Agent567Json.decodeFromString<List<PairedDesktopCredentials>>(saved) }.getOrNull()

    internal fun pairingRecordsReadable(): Boolean =
        listOf(KEY_PAIRED_DESKTOPS, KEY_PENDING_DESKTOP_PAIRINGS).all { key ->
            val saved = secretStore.get(key)
            saved == null || decodePairings(saved) != null
        }

    private fun legacyPairedDesktop(): PairedDesktopCredentials? {
        val protected = secretStore.get(KEY_PAIRED_DESKTOP)
        if (protected != null) return runCatching { Agent567Json.decodeFromString<PairedDesktopCredentials>(protected) }.getOrNull()
        val id = remotePairingId ?: return null
        val secret = secretStore.get(KEY_REMOTE_RESUME)?.takeIf(String::isNotBlank) ?: return null
        val relay = storage.getStringOrNull(KEY_REMOTE_RELAY_URL)?.let(::normalizePairingBaseUrl) ?: return null
        val pin = storage.getStringOrNull(KEY_REMOTE_LAN_FINGERPRINT)?.lowercase()?.takeIf { it.matches(Regex("[a-f0-9]{64}")) }
        val lan = storage.getStringOrNull(KEY_REMOTE_LAN_URL)?.let(::normalizePairingBaseUrl)?.takeIf { pin != null }
        return PairedDesktopCredentials.fromLegacy(PairingInvite(relay, id, lanBaseUrl = lan, lanCertificateFingerprint = pin), secret)
    }

    internal fun rememberDesktop(value: PairedDesktopCredentials) {
        val others = pairedDesktops.filterNot { it.invite.pairingId == value.invite.pairingId }
        saveDesktops(listOf(value) + others)
    }

    internal fun forgetDesktop(deviceId: String) {
        val saved = pairedDesktops
        val removed = saved.filter { it.deviceId == deviceId }
        if (removed.isEmpty()) return
        saveDesktops(saved - removed.toSet())
        removed.forEach { clearPendingPairing(it.mobileDeviceId) }
    }

    private fun saveDesktops(devices: List<PairedDesktopCredentials>) {
        check(pairingRecordsReadable()) { "无法读取设备配对记录" }
        // An empty list is authoritative even if cleanup of a v1/v2 record is interrupted.
        secretStore.put(KEY_PAIRED_DESKTOPS, Agent567Json.encodeToString(devices))
        if (devices.isEmpty()) {
            storage.remove(KEY_REMOTE_PAIRING_ID)
            storage.remove(KEY_PAIRED_DRAFT_OWNER)
        } else {
            storage[KEY_PAIRED_DRAFT_OWNER] = pairedDraftOwnerId ?: devices.first().invite.pairingId
            if (devices.none { it.invite.pairingId == remotePairingId }) {
                storage[KEY_REMOTE_PAIRING_ID] = devices.first().invite.pairingId
            }
        }
        secretStore.remove(KEY_PAIRED_DESKTOP)
        secretStore.remove(KEY_REMOTE_RESUME)
        storage.remove(KEY_REMOTE_RELAY_URL)
        storage.remove(KEY_REMOTE_LAN_URL)
        storage.remove(KEY_REMOTE_LAN_FINGERPRINT)
    }

    internal val pendingDesktopPairing: PairedDesktopCredentials? get() = pendingDesktopPairings.firstOrNull()

    internal val pendingDesktopPairings: List<PairedDesktopCredentials>
        get() {
            val saved = secretStore.get(KEY_PENDING_DESKTOP_PAIRINGS)
            if (saved != null) return decodePairings(saved).orEmpty()
            val legacy = secretStore.get(KEY_PENDING_DESKTOP_PAIRING) ?: return emptyList()
            return listOfNotNull(runCatching { Agent567Json.decodeFromString<PairedDesktopCredentials>(legacy) }.getOrNull())
        }

    internal fun addPendingPairing(value: PairedDesktopCredentials) {
        val others = pendingDesktopPairings.filterNot { it.invite.pairingId == value.invite.pairingId }
        savePendingPairings(listOf(value) + others)
    }

    internal fun clearPendingPairing(mobileDeviceId: String) {
        val pending = pendingDesktopPairings
        if (pending.any { it.mobileDeviceId == mobileDeviceId }) {
            savePendingPairings(pending.filterNot { it.mobileDeviceId == mobileDeviceId })
        }
    }

    private fun savePendingPairings(pending: List<PairedDesktopCredentials>) {
        check(pairingRecordsReadable()) { "无法读取设备配对记录" }
        secretStore.put(KEY_PENDING_DESKTOP_PAIRINGS, Agent567Json.encodeToString(pending))
        secretStore.remove(KEY_PENDING_DESKTOP_PAIRING)
    }

    // Missing means not selected. An empty server key is a real, explicitly selected default group.
    var active567Group: String?
        get() = storage.getStringOrNull(KEY_ACTIVE_567_GROUP)
        set(value) {
            if (value == null) storage.remove(KEY_ACTIVE_567_GROUP) else storage[KEY_ACTIVE_567_GROUP] = value
        }

    var activeImageGroup: String?
        get() = storage.getStringOrNull(KEY_ACTIVE_IMAGE_GROUP)
        set(value) {
            if (value == null) storage.remove(KEY_ACTIVE_IMAGE_GROUP) else storage[KEY_ACTIVE_IMAGE_GROUP] = value
        }

    var activeImageModel: String?
        get() = storage.getStringOrNull(KEY_ACTIVE_IMAGE_MODEL)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_ACTIVE_IMAGE_MODEL) else storage[KEY_ACTIVE_IMAGE_MODEL] = value
        }

    var authToken: String?
        get() = secretStore.get(KEY_AUTH_TOKEN)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) secretStore.remove(KEY_AUTH_TOKEN) else secretStore.put(KEY_AUTH_TOKEN, value)
        }

    var authRefreshToken: String?
        get() = secretStore.get(KEY_AUTH_REFRESH_TOKEN)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) secretStore.remove(KEY_AUTH_REFRESH_TOKEN) else secretStore.put(KEY_AUTH_REFRESH_TOKEN, value)
        }

    var authUsername: String?
        get() = storage.getStringOrNull(KEY_AUTH_USERNAME)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_AUTH_USERNAME) else storage[KEY_AUTH_USERNAME] = value
        }

    // Older builds persisted a synthetic USD value using exactly 500,000 units per dollar.
    var authQuota: Long
        get() = storage.getStringOrNull(KEY_AUTH_QUOTA)?.toLongOrNull()
            ?: storage.getStringOrNull(KEY_AUTH_QUOTA_USD)?.takeIf { it.length <= 32 }
                ?.toBigDecimalOrNull()?.takeIf { it.scale() in -20..40 }?.let { value ->
                    val units = value.multiply(java.math.BigDecimal("500000"))
                    units.setScale(0, java.math.RoundingMode.HALF_UP).toPlainString().toLongOrNull()
                }
            ?: 0L
        set(value) {
            storage[KEY_AUTH_QUOTA] = value.toString()
            storage.remove(KEY_AUTH_QUOTA_USD)
        }

    var authUserId: Long
        get() = storage.getStringOrNull(KEY_AUTH_USER_ID)?.toLongOrNull() ?: 0L
        set(value) {
            storage[KEY_AUTH_USER_ID] = value.toString()
        }

    var authLoginType: String?
        get() = storage.getStringOrNull(KEY_AUTH_LOGIN_TYPE)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_AUTH_LOGIN_TYPE) else storage[KEY_AUTH_LOGIN_TYPE] = value
        }

    var authAccount: String?
        get() = storage.getStringOrNull(KEY_AUTH_ACCOUNT)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) storage.remove(KEY_AUTH_ACCOUNT) else storage[KEY_AUTH_ACCOUNT] = value
        }

    var authPassword: String?
        get() = secretStore.get(KEY_AUTH_PASSWORD)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) secretStore.remove(KEY_AUTH_PASSWORD) else secretStore.put(KEY_AUTH_PASSWORD, value)
        }

    private val groupDirectoryKey get() = KEY_CACHE_GROUP_MODELS_PREFIX + ":directory:" + serviceIdentity(serverUrl.value) + ":" + authUserId

    var cachedGroups: Map<String, org.agent567.android.core.api.ApiGroupInfoDto>
        get() = runCatching { Agent567Json.decodeFromString<Map<String, org.agent567.android.core.api.ApiGroupInfoDto>>(storage.getString(groupDirectoryKey, "{}")) }.getOrDefault(emptyMap())
        set(value) { storage[groupDirectoryKey] = Agent567Json.encodeToString(value) }

    fun catalogChange(image: Boolean): String? = storage.getStringOrNull("$groupDirectoryKey:removed:$image")

    fun setCatalogChange(image: Boolean, removed: String?) {
        val key = "$groupDirectoryKey:removed:$image"
        if (removed == null) storage.remove(key) else storage[key] = removed
    }

    private fun modelListKey(group: String?, server: String) = KEY_CACHE_GROUP_MODELS_PREFIX + JsonArray(listOf(
        JsonPrimitive(serviceIdentity(server)), JsonPrimitive(authUserId), group?.let(::JsonPrimitive) ?: JsonNull,
    ))

    fun getCachedGroupModels(group: String?, server: String = serverUrl.value): List<String> = runCatching {
        Agent567Json.decodeFromString<List<String>>(storage.getString(modelListKey(group, server), "[]"))
    }.getOrDefault(emptyList())

    // Keep opaque aliases classified even if the entire group is filtered out of both pickers.
    internal fun cachedOutputKinds(group: String?, server: String): Map<String, GroupModelKind> = runCatching {
        Agent567Json.decodeFromString<Map<String, GroupModelKind>>(storage.getString(modelListKey(group, server) + ":outputs", "{}"))
    }.getOrDefault(emptyMap())

    internal fun cacheOutputKinds(group: String?, server: String, kinds: Map<String, GroupModelKind>) {
        val key = modelListKey(group, server) + ":outputs"
        if (kinds.isEmpty()) storage.remove(key) else storage[key] = Agent567Json.encodeToString(kinds)
    }

    internal suspend fun restoreCachedModelCatalog() {
        if (storage.hasKey(KEY_PUBLIC_MODELS)) publicModels.restore()
    }

    internal val publicModels = PublicModelCatalog(
        load = { storage.getStringOrNull(KEY_PUBLIC_MODELS)?.let { raw ->
            runCatching { Agent567Json.decodeFromString<PublicModelSnapshot>(raw) }.getOrNull()
        } },
        save = { storage[KEY_PUBLIC_MODELS] = Agent567Json.encodeToString(it) },
    )

    internal fun reasoningLevel(group: String?, model: String, server: String = serverUrl.value): String? =
        storage.getStringOrNull(modelListKey(group, server) + ":effort:" + model)

    internal fun setReasoningLevel(group: String?, model: String, level: String?) {
        val key = modelListKey(group, serverUrl.value) + ":effort:" + model
        if (level == null) storage.remove(key) else storage[key] = level
    }

    private fun modelContextKey(group: String?, model: String, kind: String = "override", server: String = serverUrl.value): String = "567agent.model-context.v1." + JsonArray(listOf(
        JsonPrimitive(serviceIdentity(server)), group?.let(::JsonPrimitive) ?: JsonNull, JsonPrimitive(kind), JsonPrimitive(model),
    )).toString()

    fun getModelContextOverride(group: String?, model: String, server: String = serverUrl.value): Long? = validModelContext(storage.getStringOrNull(modelContextKey(group, model, server = server))?.toLongOrNull())

    fun setModelContextOverride(group: String?, model: String, capacity: Long?) {
        require(capacity == null || validModelContext(capacity) != null)
        val key = modelContextKey(group, model)
        if (capacity == null) storage.remove(key) else storage[key] = capacity.toString()
    }

    fun getModelInferenceApi(group: String?, model: String, server: String = serverUrl.value): org.agent567.android.core.chat.InferenceApi? =
        org.agent567.android.core.chat.InferenceApi.fromWire(storage.getStringOrNull(modelContextKey(group, model, "api", server)))

    fun setModelInferenceApi(group: String?, model: String, api: org.agent567.android.core.chat.InferenceApi?) {
        val key = modelContextKey(group, model, "api")
        if (api == null) storage.remove(key) else storage[key] = api.wireValue
    }

    internal fun getCachedModelContexts(group: String?, server: String): Map<String, CachedModelContext> = runCatching {
        Agent567Json.decodeFromString<Map<String, CachedModelContext>>(storage.getString(modelListKey(group, server) + ":metadata", "{}"))
    }.getOrDefault(emptyMap()).filterValues { it.isFresh(System.currentTimeMillis()) }

    fun setCachedModelContexts(group: String?, metadata: Map<String, ModelContextMetadata>, server: String = serverUrl.value) {
        val now = System.currentTimeMillis()
        val merged = getCachedModelContexts(group, server) + metadata.mapValues { CachedModelContext(it.value, now) }
        storage[modelListKey(group, server) + ":metadata"] = Agent567Json.encodeToString(merged)
    }

    fun setCachedGroupModels(group: String?, models: List<String>, server: String = serverUrl.value) {
        val key = modelListKey(group, server)
        if (models.isEmpty()) {
            storage.remove(key)
        } else {
            storage[key] = Agent567Json.encodeToString(models)
        }
    }

    internal fun removeCachedGroup(group: String) {
        val key = modelListKey(group, serverUrl.value)
        storage.remove(key)
        storage.remove("$key:outputs")
    }

    fun getCachedGroupKey(group: String?, namespace: String = "legacy"): String? {
        val key = KEY_CACHE_GROUP_KEY_PREFIX + namespace + "." + (group ?: "default")
        return secretStore.get(key)?.takeIf { it.isNotBlank() }
    }

    fun setCachedGroupKey(group: String?, apiKey: String?, namespace: String = "legacy") {
        val key = KEY_CACHE_GROUP_KEY_PREFIX + namespace + "." + (group ?: "default")
        if (apiKey.isNullOrBlank()) {
            secretStore.remove(key)
        } else {
            secretStore.put(key, apiKey)
        }
    }

    fun clearAuthSnapshot() {
        active567Group = null
        activeImageGroup = null
        activeImageModel = null
        lastModelId = null
        storage.keys.filter { it.startsWith(KEY_CACHE_GROUP_MODELS_PREFIX) }.forEach(storage::remove)
        authToken = null
        authRefreshToken = null
        authUsername = null
        authLoginType = null
        authAccount = null
        authPassword = null
        storage.remove(KEY_AUTH_QUOTA)
        storage.remove(KEY_AUTH_QUOTA_USD)
        storage.remove(KEY_AUTH_USER_ID)
    }

    var imageGenEnabled: Boolean
        get() = storage.getBoolean(KEY_IMAGE_GEN_ENABLED, defaultValue = true)
        set(value) {
            storage.putBoolean(KEY_IMAGE_GEN_ENABLED, value)
        }

    fun setServerUrl(url: String) {
        val normalized = url.trim().trimEnd('/')
        require(normalized.isNotBlank()) { "serverUrl blank" }
        storage[KEY_SERVER_USER_SELECTED] = true
        storage[KEY_SERVER_URL] = normalized
        _serverUrl.value = normalized
    }

    fun setThemeMode(mode: ThemeMode) {
        storage[KEY_THEME] = mode.name
        _themeMode.value = mode
    }

    private fun readStartupPage(): StartupPage {
        if (!storage.hasKey(KEY_STARTUP_PAGE)) {
            return if (readBoolean(KEY_AUTO_RESUME, false)) StartupPage.LastSession else StartupPage.NewChat
        }
        val key = runCatching { storage.getStringOrNull(KEY_STARTUP_PAGE) }.getOrNull()
        return StartupPage.entries.firstOrNull { it.key == key } ?: StartupPage.NewChat
    }

    fun setStartupPage(page: StartupPage) {
        storage[KEY_STARTUP_PAGE] = page.key
        _startupPage.value = page
    }

    fun setMotionEnabled(enabled: Boolean) {
        storage[KEY_MOTION_ENABLED] = enabled
        _motionEnabled.value = enabled
    }

    fun setInputPredictionEnabled(enabled: Boolean) {
        storage[KEY_INPUT_PREDICTION_ENABLED] = enabled
        _inputPredictionEnabled.value = enabled
    }

    fun setToolRoundLimit(rounds: Int?) {
        require(rounds == null || rounds > 0)
        if (rounds == null) {
            toolRoundLimit.value?.let { storage[KEY_PREVIOUS_TOOL_ROUND_LIMIT] = it.toString() }
            storage.remove(KEY_TOOL_ROUND_LIMIT)
        } else storage[KEY_TOOL_ROUND_LIMIT] = rounds.toString()
        _toolRoundLimit.value = rounds
    }

    fun setWorkspaceAiWriteEnabled(enabled: Boolean) {
        storage[KEY_WORKSPACE_AI_WRITE] = enabled
        _workspaceAiWriteEnabled.value = enabled
    }

    fun setWorkspaceAiExecuteEnabled(enabled: Boolean) {
        storage[KEY_WORKSPACE_AI_EXECUTE] = enabled
        _workspaceAiExecuteEnabled.value = enabled
    }

    fun setTermuxInstallSource(source: TermuxInstallSource) {
        storage[KEY_TERMUX_INSTALL_SOURCE] = source.name
        _termuxInstallSource.value = source
    }

    fun setWorkspaceWebSearchEnabled(enabled: Boolean) {
        storage[KEY_WORKSPACE_WEB_SEARCH] = enabled
        _workspaceWebSearchEnabled.value = enabled
    }

    fun setWorkspaceProjectId(projectId: String?) {
        if (projectId.isNullOrBlank()) storage.remove(KEY_WORKSPACE_PROJECT_ID) else storage[KEY_WORKSPACE_PROJECT_ID] = projectId
        _workspaceProjectId.value = projectId?.takeIf { it.isNotBlank() }
    }

    fun setAutoRequestDesktopScreen(enabled: Boolean) {
        storage[KEY_AUTO_REQUEST_DESKTOP_SCREEN] = enabled
        _autoRequestDesktopScreen.value = enabled
    }

    fun setShowBottomNavLabels(enabled: Boolean) {
        storage[KEY_SHOW_BOTTOM_NAV_LABELS] = enabled
        _showBottomNavLabels.value = enabled
    }

    fun setConfirmBeforeDelete(enabled: Boolean) {
        storage[KEY_CONFIRM_DELETE] = enabled
        _confirmBeforeDelete.value = enabled
    }

    fun setMigrationBackupLimitMb(limitMb: Int) {
        require(limitMb in MIGRATION_BACKUP_LIMIT_OPTIONS_MB)
        storage[KEY_MIGRATION_BACKUP_LIMIT_MB] = limitMb.toString()
        _migrationBackupLimitMb.value = limitMb
    }

    private fun readBoolean(key: String, default: Boolean): Boolean =
        runCatching { storage.getBooleanOrNull(key) }.getOrNull()
            ?: runCatching { storage.getStringOrNull(key)?.toBooleanStrictOrNull() }.getOrNull()
            ?: default

    private fun readServerUrl(): String {
        storage.getStringOrNull(KEY_SERVER_URL)?.takeIf { it.isNotBlank() }?.let { saved ->
            // Only the old canonical startup default lacked all choice records.
            // Preserve legacy/manual and ambiguous records, including custom URLs.
            if (saved == ServiceRoute.Mainland.origin && !legacyServerWasSaved &&
                !storage.hasKey(KEY_SERVER_USER_SELECTED) && !storage.hasKey("567agent.service-routes.known.v1")) {
                storage[KEY_SERVER_URL] = DEFAULT_SERVER_URL
                return DEFAULT_SERVER_URL
            }
            return saved
        }
        // Use the bootstrap until another ingress is explicitly selected.
        val server = DEFAULT_SERVER_URL
        storage[KEY_SERVER_URL] = server
        return server
    }

    private fun readMigrationBackupLimitMb(): Int =
        storage.getStringOrNull(KEY_MIGRATION_BACKUP_LIMIT_MB)?.toIntOrNull()
            ?.takeIf { it in MIGRATION_BACKUP_LIMIT_OPTIONS_MB }
            ?: MIGRATION_BACKUP_LIMIT_OPTIONS_MB.first()

    companion object {
        const val DOWNLOAD_SOURCE_GITHUB = "github"
        const val DOWNLOAD_SOURCE_GH_PROXY = "gh-proxy"
        const val DOWNLOAD_SOURCE_AUTO = "auto"
        const val DOWNLOAD_SOURCE_CUSTOM = "custom"

        private const val KEY_DOWNLOAD_SOURCE = "567agent.prefs.github_download_source"
        private const val KEY_DOWNLOAD_CUSTOM_PREFIX = "567agent.prefs.github_download_custom_prefix"

        /** 与桌面首次安装和节点发现入口一致；已有选择仍由持久化配置恢复。 */
        const val DEFAULT_SERVER_URL = "https://api.567.wiki"

        private const val KEY_SERVER_URL = "agent567.prefs.server_url"
        private const val KEY_SERVER_USER_SELECTED = "agent567.prefs.server_url_selected"
        private const val KEY_THEME = "agent567.prefs.theme"
        private const val KEY_PUBLIC_MODELS = "567agent.public-models.v1"
        private const val KEY_STARTUP_PAGE = "agent567.prefs.startup_page"
        private const val KEY_AUTO_RESUME = "agent567.prefs.auto_resume"
        private const val KEY_MOTION_ENABLED = "agent567.prefs.motion_enabled"
        private const val KEY_INPUT_PREDICTION_ENABLED = "agent567.prefs.input_prediction_enabled"
        private const val KEY_TOOL_ROUND_LIMIT = "agent567.prefs.tool_round_limit"
        private const val KEY_PREVIOUS_TOOL_ROUND_LIMIT = "agent567.prefs.previous_tool_round_limit"
        private const val KEY_WORKSPACE_AI_WRITE = "agent567.prefs.workspace_ai_write"
        private const val KEY_WORKSPACE_AI_EXECUTE = "agent567.prefs.workspace_ai_execute"
        private const val KEY_TERMUX_INSTALL_SOURCE = "agent567.prefs.termux_install_source"
        private const val KEY_WORKSPACE_WEB_SEARCH = "agent567.prefs.workspace_web_search"
        private const val KEY_WORKSPACE_PROJECT_ID = "agent567.prefs.workspace_project_id"
        private const val KEY_WORKSPACE_COMMANDS = "agent567.local.workspace_commands.v1"
        private const val KEY_AUTO_REQUEST_DESKTOP_SCREEN = "567agent.prefs.auto_request_desktop_screen"
        private const val KEY_SHOW_BOTTOM_NAV_LABELS = "567agent.prefs.show_bottom_nav_labels"
        private const val KEY_CONFIRM_DELETE = "agent567.prefs.confirm_delete"
        private const val KEY_MIGRATION_BACKUP_LIMIT_MB = "agent567.prefs.migration_backup_limit_mb"
        private const val KEY_LAST_SESSION = "agent567.prefs.last_session"
        private const val KEY_LAST_MODEL = "agent567.prefs.last_model"
        private const val KEY_PAIRED_DESKTOPS = "agent567.prefs.remote_pairings.v3"
        private const val KEY_PENDING_DESKTOP_PAIRINGS = "agent567.prefs.pending_remote_pairings.v3"
        private const val KEY_PAIRED_DESKTOP = "agent567.prefs.remote_pairing.v2"
        private const val KEY_PENDING_DESKTOP_PAIRING = "agent567.prefs.pending_remote_pairing.v2"
        private const val KEY_REMOTE_RESUME = "agent567.prefs.remote_resume"
        private const val KEY_PAIRED_DRAFT_OWNER = "agent567.prefs.paired_draft_owner"
        private const val KEY_REMOTE_PAIRING_ID = "agent567.prefs.remote_pairing_id"
        private const val KEY_REMOTE_RELAY_URL = "agent567.prefs.remote_relay_url"
        private const val KEY_REMOTE_LAN_URL = "agent567.prefs.remote_lan_url"
        private const val KEY_REMOTE_LAN_FINGERPRINT = "agent567.prefs.remote_lan_fingerprint"
        private const val KEY_ACTIVE_567_GROUP = "agent567.prefs.active_567_group"
        private const val KEY_ACTIVE_IMAGE_GROUP = "agent567.prefs.active_image_group"
        private const val KEY_ACTIVE_IMAGE_MODEL = "agent567.prefs.active_image_model"
        private const val KEY_IMAGE_GEN_ENABLED = "agent567.prefs.image_gen_enabled"
        private const val KEY_AUTH_TOKEN = "agent567.prefs.auth_token"
        private const val KEY_AUTH_REFRESH_TOKEN = "agent567.prefs.auth_refresh_token"
        private const val KEY_AUTH_USERNAME = "agent567.prefs.auth_username"
        private const val KEY_AUTH_QUOTA = "agent567.prefs.auth_quota"
        private const val KEY_AUTH_QUOTA_USD = "agent567.prefs.auth_quota_usd"
        private const val KEY_AUTH_USER_ID = "agent567.prefs.auth_user_id"
        private const val KEY_AUTH_LOGIN_TYPE = "agent567.prefs.auth_login_type"
        private const val KEY_AUTH_ACCOUNT = "agent567.prefs.auth_account"
        private const val KEY_AUTH_PASSWORD = "agent567.prefs.auth_password"
        private const val KEY_CACHE_GROUP_MODELS_PREFIX = "agent567.cache.models."
        private const val KEY_CACHE_GROUP_KEY_PREFIX = "agent567.cache.key."
    }
}

/** Normalize a user supplied HTTPS URL prefix or return null when it is invalid. */
fun normalizeGitHubDownloadPrefix(value: String?): String? {
    val trimmed = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    if ('?' in trimmed || '#' in trimmed) return null
    return runCatching {
        val url = Url(trimmed)
        require(url.protocol.name == "https")
        require(url.host.isNotBlank())
        require(url.user == null && url.password == null)
        val withoutTrailingSlashes = trimmed.trimEnd('/')
        "$withoutTrailingSlashes/"
    }.getOrNull()
}
