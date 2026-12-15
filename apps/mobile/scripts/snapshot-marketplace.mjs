// Run manually with a reviewed 40-character marketplace commit. Android builds work offline.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const revision = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw new Error("Expected a full marketplace commit");
const repo = "Chinachani/567-agent-marketplace";
async function download(url) {
	const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(45_000) });
	if (!response.ok) throw new Error(`Marketplace request failed (${response.status})`);
	return Buffer.from(await response.arrayBuffer());
}
const [manifest, tree] = await Promise.all([
	download(`https://raw.githubusercontent.com/${repo}/${revision}/marketplace.json`),
	download(`https://api.github.com/repos/${repo}/git/trees/${revision}?recursive=1`),
]);
const catalog = JSON.parse(manifest);
const listing = JSON.parse(tree);
if (listing.truncated || listing.sha !== revision || catalog.schemaVersion !== 3 || catalog.name !== "567-official")
	throw new Error("Invalid marketplace snapshot");
const blobs = new Map(listing.tree.filter((file) => file.type === "blob").map((file) => [file.path, file]));
const digest = createHash("sha1").update(`blob ${manifest.length}\0`).update(manifest).digest("hex");
if (blobs.get("marketplace.json")?.sha !== digest) throw new Error("Marketplace index does not match the tree");

// Keep public search metadata and Git blob IDs only. No packages or executable content.
const abilities = [];
for (const item of catalog.abilities) {
	const { type, slug, source, name, description, version, category, categoryI18n, author, tags, mcpMetadata } = item;
	if (!["skill", "mcp"].includes(type)) continue;
	if (source.path !== `${type}s/${slug}`) throw new Error(`Unexpected source for ${slug}`);
	const skill = type === "skill" ? blobs.get(`${source.path}/SKILL.md`) : undefined;
	if (type === "skill") {
		if (!skill || !/^[0-9a-f]{40}$/.test(skill.sha) || !Number.isSafeInteger(skill.size) || skill.size < 1)
			throw new Error(`Invalid SKILL.md for ${slug}`);
		if (!/^[0-9a-f]{64}$/.test(source.contentSha256)) throw new Error(`Missing content digest for ${slug}`);
	}
	const { zh, en } = item.detail?.i18n ?? {};
	abilities.push({
		type, slug, name, description, version, category, categoryI18n, author, tags, mcpMetadata,
		skillBlob: skill?.sha, skillBytes: skill?.size,
		source: type === "skill" ? { path: source.path, contentSha256: source.contentSha256 } : source,
		detail: { i18n: { zh, en: { name: en?.name, tags: en?.tags } } },
	});
}
const { schemaVersion, name, marketplaceVersion } = catalog;
const encoded = JSON.stringify({ schemaVersion, name, marketplaceVersion, revision, abilities });
if (!abilities.length || Buffer.byteLength(encoded) > 4 * 1024 * 1024) throw new Error("Invalid marketplace size");
const directory = new URL("../shared/src/commonMain/composeResources/files/", import.meta.url);
await mkdir(directory, { recursive: true });
// Android's asset packager strips ".gz" and inflates it. Keep the same path on every target.
await writeFile(new URL("official-market.json.gzip", directory), gzipSync(encoded, { level: 9 }));
console.log(`Bundled ${abilities.length} entries from ${marketplaceVersion} (${revision})`);
