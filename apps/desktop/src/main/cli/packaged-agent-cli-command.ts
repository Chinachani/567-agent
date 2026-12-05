/**
 * The Linux and Windows launchers expose the Electron executable as
 * `567-agent`. The packaged standalone CLI is stored beside the app and must
 * receive external-agent bridge commands instead of opening the GUI.
 */
export function parsePackagedAgentCliCommand(argv: readonly string[], isPackaged: boolean): string[] | null {
	if (!isPackaged) return null;
	const command = argv[1];
	if (command !== "agents") return null;
	return [...argv.slice(1)];
}
