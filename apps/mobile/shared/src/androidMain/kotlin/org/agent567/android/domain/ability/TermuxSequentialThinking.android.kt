package org.agent567.android.domain.ability

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.content.ContextCompat
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.io.encoding.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.*
import org.agent567.android.domain.workspace.LocalWorkspaceFileSystem
import org.agent567.android.domain.workspace.TERMUX_EXTERNAL_APPS_SETUP_HINT

internal actual fun platformSequentialThinking(): SequentialThinking = TermuxSequentialThinking(::runTermux)

private const val SETUP = "请打开 Termux，确认已安装 Node.js 24+ 和 npm，设置 allow-external-apps=true。$TERMUX_EXTERNAL_APPS_SETUP_HINT"
private const val INSTALL_FAILED = "顺序思考安装未完成。请检查 npm 官方源连接和版本校验。$SETUP"
private const val CALL_FAILED = "未收到有效的顺序思考结果。请确认 Termux 和 Node.js 24+ 可用。若已清除包或密钥，请在「插件与能力」移除连接后重新安装。"

/** A null stdin selects the installer. Only a sealed request can select the offline call program. */
internal class TermuxSequentialThinking(
    private val run: suspend (stdin: String?, allowed: () -> Boolean) -> String,
) : SequentialThinking {
    private val running = Mutex()

    private suspend fun <T> execute(failure: String, action: suspend () -> T): T {
        if (!running.tryLock()) throw SequentialFailure("顺序思考正在运行，请等待本次操作完成。")
        try {
            return action()
        } catch (error: CancellationException) {
            throw error
        } catch (error: SequentialFailure) {
            throw error
        } catch (_: Exception) {
            throw SequentialFailure(failure)
        } finally {
            running.unlock()
        }
    }

    override suspend fun install(allowed: () -> Boolean) = execute(INSTALL_FAILED) {
        val reply = Json.parseToJsonElement(run(null, allowed)).jsonObject
        val publicKey = reply.text("publicKey")
        readPublicKey(publicKey)
        val tool = reply.getValue("tools").jsonArray.single().jsonObject
        check(tool.text("name") == SEQUENTIAL_TOOL && tool.toString().length <= SKILL_LIMIT)
        val schema = tool.getValue("inputSchema").jsonObject
        check(schema.text("type") == "object")
        check(schema.getValue("required").jsonArray.map { it.jsonPrimitive.content }.toSet() ==
            setOf("thought", "thoughtNumber", "totalThoughts", "nextThoughtNeeded"))
        SequentialInstallation(listOf(tool), publicKey)
    }

    override suspend fun call(publicKey: String, arguments: JsonObject, allowed: () -> Boolean) = execute(CALL_FAILED) {
        val envelope = withContext(Dispatchers.Default) { SequentialEnvelope(publicKey) }
        val reply = run(envelope.seal(arguments), allowed)
        val result = envelope.open(reply)
        if (result["isError"] == JsonPrimitive(true)) {
            "顺序思考未能处理参数，请用 mobile_mcp_tools 查看格式。"
        } else {
            val output = result.getValue("structuredContent").jsonObject
            check(output["thoughtHistoryLength"] == JsonPrimitive(1))
            "MCP 工具结果（本次独立运行）\n$output"
        }
    }
}

private fun readPublicKey(value: String) = KeyFactory.getInstance("EC")
    .generatePublic(X509EncodedKeySpec(Base64.decode(value)))

// Termux verbose diagnostics can include Intent extras, stdin and stdout. Encrypt both directions
// with a fresh ephemeral P-256 key per approval. Only the installer returns a long-lived public key.
private class SequentialEnvelope(publicKey: String) {
    private val ephemeral = KeyPairGenerator.getInstance("EC").apply {
        initialize(ECGenParameterSpec("secp256r1"))
    }.generateKeyPair()
    private val key = KeyAgreement.getInstance("ECDH").run {
        init(ephemeral.private)
        doPhase(readPublicKey(publicKey), true)
        SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(generateSecret()), "AES")
    }

    fun seal(args: JsonObject): String {
        val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        return buildJsonObject {
            put("publicKey", Base64.encode(ephemeral.public.encoded))
            put("data", Base64.encode(iv + cipher.doFinal(args.toString().encodeToByteArray())))
        }.toString()
    }

    fun open(reply: String): JsonObject {
        val data = Base64.decode(reply.trim())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, data, 0, 12))
        return Json.parseToJsonElement(cipher.doFinal(data, 12, data.size - 12).decodeToString()).jsonObject
    }
}

internal fun checkedTermuxOutput(err: Int, exitCode: Int, stdout: String, originalLength: Int?): String {
    if (err != Activity.RESULT_OK || exitCode == 24) throw SequentialFailure(SETUP)
    check(exitCode == 0 && stdout.length in 1..65536 && originalLength == stdout.length)
    return stdout
}

private suspend fun runTermux(stdin: String?, allowed: () -> Boolean): String {
    val context = LocalWorkspaceFileSystem.context() ?: throw SequentialFailure(SETUP)
    if (ContextCompat.checkSelfPermission(context, "com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) {
        throw SequentialFailure(SETUP)
    }
    val action = "${context.packageName}.SEQUENTIAL_RESULT.${UUID.randomUUID()}"
    val result = CompletableDeferred<Bundle?>()
    val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == action) result.complete(intent.getBundleExtra("result"))
        }
    }
    ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    try {
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val callback = PendingIntent.getBroadcast(
            context, 0, Intent(action).setPackage(context.packageName), PendingIntent.FLAG_ONE_SHOT or mutable,
        )
        try {
            val script = if (stdin == null) sequentialInstallScript else sequentialCallScript
            val command = Intent("com.termux.RUN_COMMAND").apply {
                setClassName("com.termux", "com.termux.app.RunCommandService")
                putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/node")
                putExtra("com.termux.RUN_COMMAND_WORKDIR", "/data/data/com.termux/files/home")
                putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf("--input-type=module", "--eval", script))
                putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
                putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", callback)
                if (stdin != null) putExtra("com.termux.RUN_COMMAND_STDIN", stdin)
            }
            currentCoroutineContext().ensureActive()
            if (!allowed()) throw SequentialFailure("会话或授权已变更，已取消。")
            val started = if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(command) else context.startService(command)
            if (started == null) throw SequentialFailure(SETUP)
            val bundle = withTimeoutOrNull(if (stdin == null) 135_000L else 30_000L) { result.await() }
                ?: throw SequentialFailure("未收到 Termux 回调，请先核对执行情况。$SETUP")
            return checkedTermuxOutput(
                bundle.getInt("err", 0), bundle.getInt("exitCode", -1), bundle.getString("stdout").orEmpty(),
                bundle.getString("stdout_original_length")?.toIntOrNull(),
            )
        } finally {
            callback.cancel()
        }
    } finally {
        context.unregisterReceiver(receiver)
    }
}
