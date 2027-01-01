import { extname } from "node:path";
import type { InstalledPlugin, PluginManifest } from "../../preload/api-types/plugins.js";
import { LEGACY_PLUGIN_PACKAGE_EXTENSION, PLUGIN_PACKAGE_EXTENSION } from "./plugin-archive-format.js";

export function isPluginPackagePath(filePath: string): boolean {
	const extension = extname(filePath).toLowerCase();
	return extension === PLUGIN_PACKAGE_EXTENSION || extension === LEGACY_PLUGIN_PACKAGE_EXTENSION;
}

export function findPluginPackagePath(argv: readonly string[]): string | undefined {
	return argv.find(isPluginPackagePath);
}

interface InspectedPackage {
	readonly archive: Buffer;
	readonly manifest: PluginManifest;
}

export interface PluginPackageOpenDependencies {
	inspect(filePath: string): Promise<InspectedPackage>;
	confirm(filePath: string, manifest: PluginManifest): Promise<boolean>;
	install(filePath: string, inspected: InspectedPackage): Promise<InstalledPlugin>;
	notifyInstalled(plugin: InstalledPlugin): Promise<void>;
	notifyError(filePath: string, error: unknown, manifest?: PluginManifest): Promise<void>;
	revealApp(): void;
}

/** Serializes OS file-open events and holds startup events until Desktop is ready. */
export class PluginPackageOpenService {
	private ready = false;
	private readonly pending: string[] = [];
	private processing: Promise<void> = Promise.resolve();

	constructor(private readonly dependencies: PluginPackageOpenDependencies) {}

	enqueue(filePath: string): boolean {
		if (!isPluginPackagePath(filePath)) return false;
		this.pending.push(filePath);
		this.flush();
		return true;
	}

	enqueueFromArgv(argv: readonly string[]): boolean {
		const filePath = findPluginPackagePath(argv);
		return filePath ? this.enqueue(filePath) : false;
	}

	markReady(): void {
		this.ready = true;
		this.flush();
	}

	async waitForIdle(): Promise<void> {
		await this.processing;
	}

	private flush(): void {
		if (!this.ready || this.pending.length === 0) return;
		const paths = this.pending.splice(0);
		for (const filePath of paths) {
			this.processing = this.processing.then(() => this.open(filePath));
		}
	}

	private async open(filePath: string): Promise<void> {
		this.dependencies.revealApp();
		let manifest: PluginManifest | undefined;
		try {
			const inspected = await this.dependencies.inspect(filePath);
			manifest = inspected.manifest;
			if (!(await this.dependencies.confirm(filePath, manifest))) return;
			const installed = await this.dependencies.install(filePath, inspected);
			await this.dependencies.notifyInstalled(installed);
		} catch (error) {
			await this.dependencies.notifyError(filePath, error, manifest);
		}
	}
}
