import { parseActionCommand, runActionCommand } from "./action-command.js";
import { parseDebugCommand, runDebugCommand } from "./debug-command.js";
import { type RunAgentCliOptions, runAgentCli } from "./run-agent-cli.js";

const HELP_TEXT = `Usage:
  567-agent [options] [@files...] [messages...]
  567-agent action <subcommand> [options]
  567-agent debug <subcommand> [options]
  567-agent agents <subcommand> [options]
  567-agent agent [options] [@files...] [messages...]

Options:
  -h, --help            Show this help text.
  --version, -v         Show agent version.

Commands:
  action search         Search GUI actions.
  action describe       Describe a GUI action.
  action run            Run a GUI action.
  debug search          Search development-only Debug capabilities.
  debug describe        Describe a Debug capability.
  debug run             Run a Debug capability.
  agents                Run, list, and resume local external agent tasks.
  agent                 Run the coding agent explicitly.

Run "567-agent agent --help" for coding-agent options.
Run "567-agent action --help" for GUI action options.
Run "567-agent debug --help" for development Debug options.
`;

function isTopLevelHelp(argv: string[]): boolean {
	return argv.length === 0 || argv[0] === "-h" || argv[0] === "--help";
}

export async function runCli(argv: string[], options: RunAgentCliOptions = {}): Promise<void> {
	if (isTopLevelHelp(argv)) {
		process.stdout.write(HELP_TEXT);
		return;
	}

	if (argv[0] === "agents") {
		const { runAgentBridgeCommand } = await import("./agent-bridge-command.js");
		process.exitCode = await runAgentBridgeCommand(argv.slice(1));
		return;
	}

	const actionCommand = parseActionCommand(argv);
	if (actionCommand) {
		process.exitCode = await runActionCommand(actionCommand);
		return;
	}

	const debugCommand = parseDebugCommand(argv);
	if (debugCommand) {
		process.exitCode = await runDebugCommand(debugCommand);
		return;
	}

	await runAgentCli(argv[0] === "agent" ? argv.slice(1) : argv, options);
}
