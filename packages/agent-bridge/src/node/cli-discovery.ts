import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const CLIENT_PATHS: Record<string, readonly string[]> = {
	agy: [".local/bin", ".agy/bin", ".gemini/antigravity-cli/bin", "bin"],
	opencode: [".opencode/bin", ".local/bin", "bin", "go/bin"],
	codex: [".local/bin", ".codex/bin", "bin"],
	claude: [".local/bin", ".claude/local", "bin"],
	pi: [".local/bin", ".bun/bin", "bin"],
	dsh: [".local/bin", ".bun/bin", "bin"],
};

const COMMON_USER_PATHS = [
	".local/bin",
	".npm-global/bin",
	".npm/bin",
	".bun/bin",
	".volta/bin",
	".asdf/shims",
	".local/share/mise/shims",
	".cargo/bin",
	".deno/bin",
	".local/share/pnpm",
	".local/share/fnm",
	"Library/pnpm",
	"bin",
] as const;

function desktopClientExecutables(command: string, home: string, env: NodeJS.ProcessEnv): readonly string[] {
	if (command !== "opencode") return [];
	if (process.platform === "darwin") {
		return [
			"/Applications/OpenCode.app/Contents/Resources/opencode-cli",
			join(home, "Applications", "OpenCode.app", "Contents", "Resources", "opencode-cli"),
			"/Applications/OpenCode (Rune).app/Contents/Resources/opencode-cli",
			join(home, "Applications", "OpenCode (Rune).app", "Contents", "Resources", "opencode-cli"),
		];
	}
	if (process.platform === "win32") {
		const base = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs") : undefined;
		return [
			...(base
				? [
						join(base, "OpenCode", "resources", "opencode-cli.exe"),
						join(base, "OpenCode Beta", "resources", "opencode-cli.exe"),
						join(base, "OpenCode Dev", "resources", "opencode-cli.exe"),
						join(base, "OpenCode Rune", "resources", "opencode-cli.exe"),
						join(base, "OpenCode Rune Stable", "resources", "opencode-cli.exe"),
						join(base, "OpenCode Rune Beta", "resources", "opencode-cli.exe"),
					]
				: []),
		];
	}
	return [
		"/opt/OpenCode/resources/opencode-cli",
		"/opt/OpenCode Beta/resources/opencode-cli",
		"/opt/OpenCode Dev/resources/opencode-cli",
		"/usr/share/opencode-rune/opencode-cli",
	];
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values.filter(Boolean))];
}

/**
 * Common user-level CLI locations used when a GUI process has a reduced PATH.
 * The returned paths are candidates only. The caller still verifies executable
 * permissions before starting a client.
 */
export function agentCliFallbacks(command: string): readonly string[] {
	const home = homedir();
	const env = process.env;
	const baseNames = [command];
	const names = baseNames.flatMap((name) =>
		process.platform === "win32" ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name],
	);
	const environmentDirectories = [
		...(command === "opencode" ? [env.OPENCODE_INSTALL_DIR, env.XDG_BIN_DIR] : []),
		...(command === "agy" ? [env.AGY_INSTALL_DIR, env.XDG_BIN_DIR] : []),
	].filter((directory): directory is string => typeof directory === "string" && directory.length > 0);
	const directories = [
		...environmentDirectories,
		...COMMON_USER_PATHS.map((path) => join(home, path)),
		...(CLIENT_PATHS[command] ?? []).map((path) => join(home, path)),
		...(env.BUN_INSTALL ? [join(env.BUN_INSTALL, "bin")] : []),
		...(env.GOPATH ?? "")
			.split(delimiter)
			.filter(Boolean)
			.map((path) => join(path, "bin")),
		...(process.platform === "win32"
			? [
					env.APPDATA && join(env.APPDATA, "npm"),
					env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"),
					env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Volta", "bin"),
					env.LOCALAPPDATA && join(env.LOCALAPPDATA, "pnpm"),
					env.LOCALAPPDATA && join(env.LOCALAPPDATA, "mise", "shims"),
					env.USERPROFILE && join(env.USERPROFILE, ".local", "bin"),
					env.USERPROFILE && join(env.USERPROFILE, ".gemini", "antigravity-cli", "bin"),
				]
			: ["/opt/homebrew/bin", "/usr/local/bin"]),
		...(command === "codex" && process.platform === "linux" ? ["/usr/lib/chatgpt/resources"] : []),
	].filter((directory): directory is string => typeof directory === "string" && directory.length > 0);
	return unique([
		...directories.flatMap((directory) => names.map((name) => join(directory, name))),
		...desktopClientExecutables(command, home, env),
	]);
}
