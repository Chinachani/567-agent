import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const suites = {
	entry: ["ui.EntryAndProfileScreenTest", "ui.AssistantSessionButtonTest"],
	connector: ["domain.conversation.RelayDesktopConnectorE2ETest"],
	full: [],
	remote: [
		"ui.RemoteDesktopPreviewTest",
		"ui.RemoteTouchScreenTest",
		"ui.remote.RemoteInputFlowTest",
		"ui.remote.RemoteTouchPreferenceTest",
		"domain.remote.RemotePointerInputTest",
		"domain.remote.RemoteViewportTest",
		"domain.remote.RemoteStreamStatsTest",
	],
	recovery: [
		"domain.remote.connection.RemoteConnectionTest",
		"domain.conversation.RelayRemoteConversationGatewayTest",
		"domain.conversation.RelayRemoteTurnGatewayTest",
		"ui.AppViewModelRemoteConversationTest",
		"ui.AppViewModelRemoteTurnRecoveryTest",
	],
	workspace: [
		"ui.WorkspaceInteractionTest",
		"ui.workspace.TermuxInstallPanelTest",
		"ui.workspace.TermuxInstallSourceUiTest",
		"ui.workspace.WorkspaceApkInstallTest",
		"ui.workspace.WorkspaceMediaTest",
		"domain.workspace.TermuxExecutionTest",
		"domain.workspace.TermuxInstallRecoveryTest",
		"domain.workspace.TermuxInstallSourceTest",
	],
};

const [serial, suite] = process.argv.slice(2);
if (process.argv.length !== 4 || !serial.trim() || !Object.hasOwn(suites, suite)) {
	throw new Error(`用法：bun scripts/test-device.mjs <ADB 设备序列号> <${Object.keys(suites).join("|")}>`);
}

const testPackage = "org.agent567.android.shared.test";
const output = new URL("../shared/build/outputs/apk/androidTest/", import.meta.url);
const metadata = JSON.parse(readFileSync(new URL("output-metadata.json", output), "utf8"));
if (metadata.applicationId !== testPackage || metadata.variantName !== "androidDeviceTest") {
	throw new Error("测试包标识不匹配，请重新运行 :shared:assembleAndroidDeviceTest。");
}

function adb(...args) {
	return execFileSync("adb", ["-s", serial, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
		timeout: 120_000,
	});
}

const cancellation = new AbortController();
const fixtures = [];
async function startFixture(script, port, ready) {
	const child = spawn("bun", [script], {
		cwd: fileURLToPath(new URL("../../../", import.meta.url)),
		env: { ...process.env, AGENT567_FAKE_RELAY_PORT: String(port) },
		stdio: ["ignore", "pipe", "inherit"],
	});
	fixtures.push(child);
	const lines = createInterface({ input: child.stdout });
	const timeout = setTimeout(() => lines.close(), 15_000);
	child.once("error", (error) => cancellation.abort(error));
	try {
		for await (const line of lines) {
			const match = ready.exec(line);
			if (match) return match;
		}
		throw new Error(`${script} 启动失败或超时`);
	} finally {
		clearTimeout(timeout);
	}
}

async function forwardLocalRelay() {
	const [, port] = await startFixture(
		"packages/remote-control/scripts/fake-relay-server.ts",
		0,
		/listening on http:\/\/127\.0\.0\.1:(\d+)/,
	);
	await startFixture("apps/desktop/scripts/remote-connector-harness.ts", port, /\[remote-connector-harness\] online/);
	cancellation.signal.throwIfAborted();
	// tcp:0 always allocates a new listener. Combining it with --no-rebind
	// caused the ADB 37.0.1 server to abort on the first device connection.
	const devicePort = adb("reverse", "tcp:0", `tcp:${port}`).trim();
	if (!/^\d+$/.test(devicePort) || Number(devicePort) < 1 || Number(devicePort) > 65535) {
		throw new Error("ADB 未返回设备端口，请检查设备是否支持动态端口转发。");
	}
	return devicePort;
}

function report(result, expectedClasses) {
	const passedClasses = new Set();
	let passed = 0;
	let skipped = 0;
	let failed = 0;
	// AndroidJUnitRunner includes ignored tests and failed assumptions in its OK count.
	let start = 0;
	for (const match of result.matchAll(/^INSTRUMENTATION_STATUS_CODE: (-?\d+)$/gm)) {
		const status = result.slice(start, match.index);
		start = match.index + match[0].length;
		const code = match[1];
		if (code === "1") continue;
		const name = /^INSTRUMENTATION_STATUS: class=(.+)$/m.exec(status)?.[1];
		const test = /^INSTRUMENTATION_STATUS: test=(.+)$/m.exec(status)?.[1];
		if (code === "0") {
			passedClasses.add(name);
			passed++;
		} else if (code === "-3" || code === "-4") {
			console.info(`跳过 ${name}.${test}`);
			skipped++;
		} else {
			console.error(`失败 ${name}.${test}`);
			failed++;
		}
	}
	console.info(`${suite} 通过 ${passed}，跳过 ${skipped}，失败 ${failed}`);
	const missing = expectedClasses.filter((name) => !passedClasses.has(name));
	if (missing.length) console.error(`缺少成功用例的测试类 ${missing.join(", ")}`);
	const total = Number(/^OK \((\d+) tests?\)$/m.exec(result)?.[1]);
	if (!passed || failed || missing.length || passed + skipped !== total || !/^INSTRUMENTATION_CODE: -1$/m.test(result)) {
		const summary = result.lastIndexOf("INSTRUMENTATION_RESULT: stream=");
		console.error(result.slice(summary >= 0 ? summary : -2000));
		process.exitCode = 1;
	}
}

if (adb("shell", "getprop", "sys.boot_completed").trim() !== "1") {
	throw new Error("请等待选定的设备完成启动。");
}
const apk = fileURLToPath(new URL("shared-androidTest.apk", output));
// Some devices require an on-screen approval even for a byte-identical reinstall.
function hasMatchingTestApk() {
	try {
		const packagePath = adb("shell", "pm", "path", testPackage).trim();
		const base = /^package:(\/data\/app\/[\w=./~+-]+\/base\.apk)$/.exec(packagePath)?.[1];
		if (!base) return false;
		const [installed] = adb("shell", "sha256sum", base).split(/\s+/);
		return installed === createHash("sha256").update(readFileSync(apk)).digest("hex");
	} catch {
		return false;
	}
}
if (!hasMatchingTestApk()) {
	const installation = adb("install", "-r", "-t", apk);
	if (!installation.includes("Success")) throw new Error(installation);
}

const expectedClasses = (suite === "full" ? suites.connector : suites[suite]).map((name) => `org.agent567.android.${name}`);
const args = ["-s", serial, "shell", "am", "instrument", "-w", "-r"];
if (suite !== "full") args.push("-e", "class", expectedClasses.join(","));
let devicePort;
process.once("SIGINT", () => cancellation.abort());
process.once("SIGTERM", () => cancellation.abort());
try {
	if (suite === "connector" || suite === "full") {
		devicePort = await forwardLocalRelay();
		args.push("-e", "agent567RelayPort", devicePort);
	}
	args.push(`${testPackage}/androidx.test.runner.AndroidJUnitRunner`);
	const { stdout } = await promisify(execFile)("adb", args, {
		signal: cancellation.signal,
		timeout: 15 * 60_000,
		maxBuffer: 8 * 1024 * 1024,
	});
	report(stdout, expectedClasses);
} finally {
	for (const child of fixtures.reverse()) child.kill();
	if (devicePort) {
		try {
			adb("reverse", "--remove", `tcp:${devicePort}`);
		} catch {
			console.error(`无法确认设备转发已清理，请核对 adb -s ${serial} reverse --list`);
			process.exitCode = 1;
		}
	}
}
