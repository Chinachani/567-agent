import { createHash } from "node:crypto";
import { posix } from "node:path";
import { listPluginManifestResources, type PluginManifest, parsePluginManifest } from "@vetta-org/plugin-sdk/manifest";
import AdmZip from "adm-zip";
import { parseFrontmatter } from "../../skills/skill-frontmatter.js";
import { assertValidSkillName } from "../../skills/skill-name.js";
import { safeSegment } from "./github-address.js";
import { GitHubInstallError } from "./github-client.js";

const MAX_ENTRIES = 50_000;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_PACKED_BYTES = 200 * 1024 * 1024;
/** 依赖与版本库数据里也会有别人的 plugin.json、SKILL.md。 */
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

export interface FoundPlugin {
	manifest: PluginManifest;
	/** 相对仓库根，仓库根为空字符串。 */
	directory: string;
	/** 清单引用的文件都在仓库里；否则只有源码，要构建后才能用。 */
	complete: boolean;
}

export interface FoundSkill {
	name: string;
	title?: string;
	description: string;
	version?: string;
	directory: string;
	/** 目录内容的指纹；技能大多不写版本号，靠它判断有没有更新。 */
	fingerprint: string;
}

type Entry = AdmZip.IZipEntry;

function isInside(path: string, directory: string): boolean {
	return directory === "" || path.startsWith(`${directory}/`);
}

function depth(directory: string): number {
	return directory === "" ? 0 : directory.split("/").length;
}

/** `.claude/skills` 这类目录常是同一份技能的副本，优先取正式目录里的那份。 */
function directoryRank(directory: string): number {
	return (directory.split("/").some((segment) => segment.startsWith(".")) ? 1000 : 0) + depth(directory);
}

/** 仓库压缩包的只读视图。全程在内存里按需读取，不把整个仓库解压到磁盘。 */
export class RepositoryArchive {
	/** GitHub 把提交号写在压缩包注释里。 */
	readonly commit?: string;
	private readonly files = new Map<string, Entry>();

	constructor(buffer: Buffer, release = false) {
		const zip = new AdmZip(buffer);
		const entries = zip.getEntries();
		if (entries.length > MAX_ENTRIES) throw new GitHubInstallError("large");
		const comment = zip.getZipComment();
		if (/^[a-f\d]{40}$/iu.test(comment)) this.commit = comment;
		const seen = new Set<string>();
		let total = 0;
		let root: string | undefined;
		for (const entry of entries) {
			const name = entry.entryName.replace(/\/$/u, "");
			const segments = name.split("/");
			if (
				name.length > 2048 ||
				segments.length > 64 ||
				!segments.every(safeSegment) ||
				(entry.header.flags & 1) !== 0
			)
				throw new GitHubInstallError("unsafe");
			const key = name.normalize("NFC").toLowerCase();
			if (seen.has(key)) throw new GitHubInstallError("unsafe");
			seen.add(key);
			if (!release) {
				root ??= segments[0];
				if (segments[0] !== root || (!entry.isDirectory && segments.length < 2))
					throw new GitHubInstallError("unsafe");
			}
			const mode = (entry.attr >>> 16) & 0o170000;
			if (mode === 0o120000) {
				if (release) throw new GitHubInstallError("unsafe");
				continue;
			}
			if (entry.isDirectory) continue;
			if (mode !== 0 && mode !== 0o100000) throw new GitHubInstallError("unsafe");
			const path = release ? name : segments.slice(1).join("/");
			if (!release && segments.some((segment) => SKIPPED_DIRECTORIES.has(segment))) continue;
			total += entry.header.size;
			if (!Number.isSafeInteger(total) || total > MAX_PACKED_BYTES || entry.header.size > 50 * 1024 * 1024)
				throw new GitHubInstallError("large");
			if (entry.header.size === 0 && entry.header.compressedSize > 2) throw new GitHubInstallError("unsafe");
			this.files.set(path, entry);
		}
	}

	hasDirectory(directory: string): boolean {
		return directory === "" || [...this.files.keys()].some((path) => isInside(path, directory));
	}

	/** 按内容认：很多项目都有叫 plugin.json 的文件，解析不成 Vetta 清单的直接跳过。 */
	findPlugins(scope = ""): FoundPlugin[] {
		const byId = new Map<string, FoundPlugin>();
		for (const directory of this.directoriesOf("plugin.json", scope)) {
			let manifest: PluginManifest;
			try {
				manifest = parsePluginManifest(JSON.parse(this.readText(directory, "plugin.json")) as unknown);
			} catch {
				continue;
			}
			if (!safeSegment(manifest.id) || manifest.id in Object.prototype) continue;
			const found: FoundPlugin = { manifest, directory, complete: this.hasResources(directory, manifest) };
			const current = byId.get(manifest.id);
			// 构建产物目录里常有同一份清单的副本：能装的那份优先，其次取更浅的。
			if (
				!current ||
				Number(found.complete) > Number(current.complete) ||
				(found.complete === current.complete && directoryRank(directory) < directoryRank(current.directory))
			)
				byId.set(manifest.id, found);
		}
		return [...byId.values()];
	}

	/** 插件自带的技能随插件安装，不单独列出。 */
	findSkills(plugins: readonly FoundPlugin[], scope = ""): FoundSkill[] {
		const byName = new Map<string, FoundSkill>();
		for (const directory of this.directoriesOf("SKILL.md", scope)) {
			if (plugins.some((plugin) => plugin.directory !== "" && isInside(`${directory}/`, plugin.directory))) continue;
			if (plugins.some((plugin) => plugin.directory === "" && this.belongsToRootPlugin(plugin, directory))) continue;
			const { name, alias, description, version } = parseFrontmatter(this.readText(directory, "SKILL.md"));
			if (!name || !description || !safeSegment(name) || name in Object.prototype) continue;
			try {
				assertValidSkillName(name);
			} catch {
				continue;
			}
			const current = byName.get(name);
			if (current && directoryRank(current.directory) <= directoryRank(directory)) continue;
			byName.set(name, {
				name,
				...(alias ? { title: alias } : {}),
				description,
				...(version ? { version } : {}),
				directory,
				fingerprint: this.fingerprint(directory),
			});
		}
		return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	/** 把一个目录重新打成安装包，目录本身成为包的根。 */
	pack(directory: string): Buffer {
		const archive = new AdmZip();
		let size = 0;
		for (const [path, entry] of this.filesIn(directory)) {
			const data = entry.getData();
			size += data.byteLength;
			if (size > MAX_PACKED_BYTES) throw new GitHubInstallError("large");
			archive.addFile(directory ? path.slice(directory.length + 1) : path, data);
		}
		return archive.toBuffer();
	}

	private belongsToRootPlugin(plugin: FoundPlugin, directory: string): boolean {
		return (plugin.manifest.agent?.skillPaths ?? []).some((path) => {
			const root = posix.normalize(path).replace(/\/$/u, "");
			return root === "." || directory === root || isInside(directory, root);
		});
	}

	private directoriesOf(fileName: string, scope: string): string[] {
		const directories = [...this.files.keys()].flatMap((path) => {
			if (posix.basename(path) !== fileName || !isInside(path, scope)) return [];
			const directory = posix.dirname(path);
			return [directory === "." ? "" : directory];
		});
		if (directories.length > 300) throw new GitHubInstallError("large");
		return directories;
	}

	private filesIn(directory: string): Array<[string, Entry]> {
		return [...this.files].filter(([path]) => isInside(path, directory)).sort(([a], [b]) => (a < b ? -1 : 1));
	}

	hasResources(directory: string, manifest: PluginManifest): boolean {
		return listPluginManifestResources(manifest).every(({ path, kind }) => {
			const target = posix.join(directory, path);
			if (this.files.has(target)) return true;
			return kind === "file-or-directory" && [...this.files.keys()].some((file) => isInside(file, target));
		});
	}

	private readText(directory: string, fileName: string): string {
		const entry = this.files.get(posix.join(directory, fileName));
		if (!entry || entry.header.size > MAX_METADATA_BYTES) return "";
		return entry
			.getData()
			.toString("utf-8")
			.replace(/^\uFEFF/u, "");
	}

	fingerprint(directory: string): string {
		const hash = createHash("sha256");
		for (const [path, entry] of this.filesIn(directory)) {
			hash.update(JSON.stringify([path.slice(directory.length), entry.header.size]));
			hash.update(entry.getData());
		}
		return hash.digest("hex");
	}
}
