#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_FILE_PREVIEW_LIMIT = 12;
const GITHUB_COMPARE_FILE_LIMIT = 300;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const manifestPath = new URL("../docs/upstreams/sources.json", import.meta.url);

export function buildCommitApiUrl(repository, ref) {
	return `https://api.github.com/repos/${repository}/commits/${ref}`;
}

export function buildCompareApiUrl(repository, pinned, head) {
	return `https://api.github.com/repos/${repository}/compare/${pinned}...${head}`;
}

export function buildTreeApiUrl(repository, treeSha) {
	return `https://api.github.com/repos/${repository}/git/trees/${treeSha}?recursive=1`;
}

export function buildBrowserCompareUrl(repository, pinned, head) {
	return `https://github.com/${repository}/compare/${pinned}...${head}`;
}

function isFullSha(value) {
	return typeof value === "string" && FULL_SHA_PATTERN.test(value);
}

function isGitPath(path) {
	return (
		typeof path === "string" &&
		!(/^[a-z]:/i.test(path) || path.includes("\\") || /\p{Cc}/u.test(path)) &&
		path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
	);
}

export function classifyChangedFiles(files, highValuePaths) {
	const changedPathSet = new Set();
	const highValueFiles = [];
	for (const file of Array.isArray(files) ? files : []) {
		if (typeof file?.filename !== "string" || !file.filename) continue;
		const previous = typeof file.previous_filename === "string" ? file.previous_filename : undefined;
		changedPathSet.add(file.filename);
		if (previous) changedPathSet.add(previous);
		if (highValuePaths.some((prefix) => file.filename.startsWith(prefix) || previous?.startsWith(prefix))) {
			highValueFiles.push(file.filename);
		}
	}
	return {
		changedFiles: [...changedPathSet],
		highValueFiles,
		changedEntryCount: Array.isArray(files) ? files.length : 0,
	};
}

export function resolveResult({ comparison, headSha, source, classified, fileSource = "compare" }) {
	const isIdentical = comparison.status === "identical";
	const latestCommit = isIdentical ? source.pinned : headSha;
	const truncated =
		fileSource !== "git-trees" &&
		(comparison.truncated === true ||
			!Array.isArray(comparison.files) ||
			comparison.files.length >= GITHUB_COMPARE_FILE_LIMIT);
	const nonForward = !isIdentical && comparison.status !== "ahead";
	const status = isIdentical
		? "up-to-date"
		: truncated || nonForward
			? "partial-update"
			: classified.highValueFiles.length > 0
				? "high-value-update"
				: "update";
	const compareTarget = latestCommit ?? source.ref;
	const compareStatus = typeof comparison.status === "string" ? comparison.status : null;
	return {
		id: source.id,
		repository: source.repository,
		pinned: source.pinned,
		ref: source.ref,
		latest: latestCommit,
		status,
		changedEntryCount: classified.changedEntryCount,
		changedCount: classified.changedEntryCount,
		highValueCount: classified.highValueFiles.length,
		changedFiles: classified.changedFiles,
		highValueFiles: classified.highValueFiles,
		fileSource,
		truncated,
		nonForward,
		compareStatus,
		compareApiUrl: buildCompareApiUrl(source.repository, source.pinned, compareTarget),
		compareUrl: buildBrowserCompareUrl(source.repository, source.pinned, compareTarget),
	};
}

function unavailableResult(source, error) {
	return {
		id: source.id,
		repository: source.repository,
		pinned: source.pinned,
		ref: source.ref,
		latest: null,
		status: "unavailable",
		error: error instanceof Error ? error.message : String(error),
		truncated: false,
		compareApiUrl: buildCommitApiUrl(source.repository, source.ref),
		compareUrl: `https://github.com/${source.repository}/commits/${source.ref}`,
	};
}

function partialResultForKnownHead({ source, headSha, error }) {
	return {
		id: source.id,
		repository: source.repository,
		pinned: source.pinned,
		ref: source.ref,
		latest: headSha,
		status: "partial-update",
		changedEntryCount: null,
		changedCount: null,
		highValueCount: null,
		changedFiles: null,
		highValueFiles: null,
		truncated: true,
		nonForward: false,
		error: error instanceof Error ? error.message : String(error),
		compareApiUrl: buildCompareApiUrl(source.repository, source.pinned, headSha),
		compareUrl: buildBrowserCompareUrl(source.repository, source.pinned, headSha),
	};
}

async function readManifest() {
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	const ids = manifest.sources.map((source) => source.id);
	if (new Set(ids).size !== ids.length) throw new Error("Upstream source IDs must be unique");
	return manifest;
}

async function fetchJson(url, fetchImpl, timeoutMs, label) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetchImpl(url, {
			headers: {
				accept: "application/vnd.github+json",
				"user-agent": "567-agent-upstream-check",
			},
			redirect: "error",
			signal: controller.signal,
		});
		if (!response.ok || response.status === 206) throw new Error(`GitHub ${label} returned HTTP ${response.status}`);
		return await response.json();
	} finally {
		clearTimeout(timer);
	}
}

async function resolveTreeSha(repository, sha, metadata, fetchImpl, timeoutMs) {
	if (metadata !== undefined && metadata?.sha !== sha) throw new Error(`Commit SHA mismatch for ${sha}`);
	let tree = metadata?.commit?.tree;
	if (tree === undefined) {
		const commit = await fetchJson(buildCommitApiUrl(repository, sha), fetchImpl, timeoutMs, "commit tree lookup");
		if (commit?.sha !== sha) throw new Error(`Commit SHA mismatch for ${sha}`);
		tree = commit.commit?.tree;
	}
	if (!isFullSha(tree?.sha)) throw new Error(`Invalid tree SHA for commit ${sha}`);
	return tree.sha;
}

function validTreeMode({ type, mode }) {
	if (type === "tree") return mode === "040000";
	if (type === "commit") return mode === "160000";
	return type === "blob" && (mode === "100644" || mode === "100755" || mode === "120000");
}

async function fetchTree(repository, sha, fetchImpl, timeoutMs) {
	const response = await fetchJson(buildTreeApiUrl(repository, sha), fetchImpl, timeoutMs, "recursive tree");
	if (response?.sha !== sha || response.truncated !== false || !Array.isArray(response.tree)) {
		throw new Error(`Incomplete or mismatched recursive tree ${sha}`);
	}
	const entries = new Map();
	for (const entry of response.tree) {
		if (!isGitPath(entry?.path) || entries.has(entry.path) || !validTreeMode(entry) || !isFullSha(entry.sha)) {
			throw new Error(`Invalid or duplicate entry in recursive tree ${sha}`);
		}
		entries.set(entry.path, { type: entry.type, mode: entry.mode, sha: entry.sha });
	}
	// Recursive responses may list children before their parent directories.
	for (const path of entries.keys()) {
		const slash = path.lastIndexOf("/");
		if (slash >= 0 && entries.get(path.slice(0, slash))?.type !== "tree") {
			throw new Error(`Missing parent directory in recursive tree ${sha}`);
		}
	}
	for (const [path, entry] of entries) {
		if (entry.type === "tree") entries.delete(path);
	}
	return entries;
}

function treeChanges(before, after) {
	const changes = new Map();
	for (const [filename, entry] of before) {
		const next = after.get(filename);
		if (!next) {
			changes.set(filename, { filename, status: "removed", ...entry });
		} else if (entry.type !== next.type || entry.mode !== next.mode || entry.sha !== next.sha) {
			changes.set(filename, { filename, status: "modified", ...next });
		}
	}
	for (const [filename, entry] of after) {
		if (!before.has(filename)) changes.set(filename, { filename, status: "added", ...entry });
	}
	return changes;
}

function reconcileCompareFiles(changes, files) {
	const known = new Set();
	for (const file of files) {
		const change = changes.get(file?.filename);
		if (!change || known.has(file.filename) || (file.sha !== undefined && file.sha !== change.sha)) {
			throw new Error("Tree diff does not cover the known compare entries");
		}
		known.add(file.filename);
		const previous = file.previous_filename;
		if (previous !== undefined || file.status === "renamed") {
			if (
				(file.status !== undefined && file.status !== "renamed") ||
				change.status !== "added" ||
				changes.get(previous)?.status !== "removed" ||
				known.has(previous)
			) {
				throw new Error("Compare rename conflicts with the tree diff");
			}
			// Compare can identify a rename even if the contents also changed.
			change.previous_filename = previous;
			changes.delete(previous);
		} else if (file.status !== undefined && file.status !== change.status) {
			throw new Error("Compare file status conflicts with the tree diff");
		}
	}

	// Only infer one-to-one exact moves outside the reported portion of the diff.
	const moves = new Map();
	for (const change of changes.values()) {
		if (known.has(change.filename) || change.status === "modified") continue;
		const key = `${change.type}:${change.mode}:${change.sha}`;
		const move = moves.get(key) ?? {};
		move[change.status] = move[change.status] === undefined ? change : null;
		moves.set(key, move);
	}
	for (const { added, removed } of moves.values()) {
		if (!added || !removed) continue;
		added.previous_filename = removed.filename;
		changes.delete(removed.filename);
	}
	return [...changes.values()];
}

async function resolveComparison({ source, refCommit, comparison, fetchImpl, timeoutMs }) {
	const { repository, pinned, highValuePaths } = source;
	const headSha = refCommit.sha;
	const classified = classifyChangedFiles(comparison.files, highValuePaths);
	const result = resolveResult({ comparison, headSha, source, classified });
	if (comparison.status !== "ahead" || !result.truncated) return result;

	try {
		if (
			(comparison.ahead_by !== undefined &&
				(!Number.isSafeInteger(comparison.ahead_by) || comparison.ahead_by < 1)) ||
			(comparison.behind_by !== undefined && comparison.behind_by !== 0) ||
			(comparison.merge_base_commit !== undefined && comparison.merge_base_commit?.sha !== pinned)
		) {
			throw new Error("Forward comparison conflicts with the pinned base");
		}
		const base = await resolveTreeSha(repository, pinned, comparison.base_commit, fetchImpl, timeoutMs);
		const mergeTree = comparison.merge_base_commit?.commit?.tree;
		if (mergeTree !== undefined && mergeTree?.sha !== base) {
			throw new Error("Merge base tree conflicts with the pinned tree");
		}
		const head = await resolveTreeSha(repository, headSha, refCommit, fetchImpl, timeoutMs);
		const before = await fetchTree(repository, base, fetchImpl, timeoutMs);
		const after = base === head ? before : await fetchTree(repository, head, fetchImpl, timeoutMs);
		const files = reconcileCompareFiles(treeChanges(before, after), comparison.files ?? []);
		return resolveResult({
			comparison,
			headSha,
			source,
			classified: classifyChangedFiles(files, highValuePaths),
			fileSource: "git-trees",
		});
	} catch (error) {
		return { ...result, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function checkUpstreams({
	fetchImpl = globalThis.fetch,
	manifest,
	timeoutMs = DEFAULT_TIMEOUT_MS,
	fromPin = false,
} = {}) {
	const resolvedManifest = manifest ?? (await readManifest());
	const results = [];
	for (const entry of resolvedManifest.sources) {
		const source = !fromPin && entry.reviewed !== undefined ? { ...entry, pinned: entry.reviewed } : entry;
		try {
			if (!isFullSha(entry.pinned)) throw new Error("Manifest pin must be a full 40-character SHA");
			if (!isFullSha(source.pinned)) throw new Error("Review checkpoint must be a full 40-character SHA");
			const refCommit = await fetchJson(
				buildCommitApiUrl(source.repository, source.ref),
				fetchImpl,
				timeoutMs,
				"commits request",
			);
			const headSha = refCommit?.sha;
			if (!isFullSha(headSha)) throw new Error("GitHub commits request did not return a full 40-character SHA");
			if (headSha === source.pinned) {
				results.push(
					resolveResult({
						comparison: { status: "identical", files: [] },
						headSha,
						source,
						classified: { changedFiles: [], highValueFiles: [], changedEntryCount: 0 },
					}),
				);
				continue;
			}
			try {
				const comparison = await fetchJson(
					buildCompareApiUrl(source.repository, source.pinned, headSha),
					fetchImpl,
					timeoutMs,
					"compare",
				);
				results.push(await resolveComparison({ source, refCommit, comparison, fetchImpl, timeoutMs }));
			} catch (error) {
				results.push(partialResultForKnownHead({ source, headSha, error }));
			}
		} catch (error) {
			results.push(unavailableResult(source, error));
		}
	}
	return results.map((result, index) => {
		const entry = resolvedManifest.sources[index];
		if (entry.reviewed === undefined) return result;
		return { ...result, pinned: entry.pinned, reviewed: entry.reviewed, comparedFrom: result.pinned };
	});
}

function printResults(results, filePreviewLimit) {
	for (const result of results) {
		const detail =
			result.status === "unavailable"
				? ` · ${result.error}`
				: ` · latest ${result.latest}${result.changedCount == null ? ` · compare failed: ${result.error}` : ` · ${result.changedCount} changed entries`}`;
		const baseline = result.comparedFrom ? ` · comparing from ${result.comparedFrom}` : "";
		console.log(`[upstream:${result.id}] ${result.status}${detail}${baseline}`);
		console.log(`  compare ${result.compareUrl}`);
		if (result.nonForward)
			console.log(
				`  notice compare returned ${result.compareStatus ?? "a non-forward state"}; it is not a complete forward diff; review ${result.compareApiUrl}`,
			);
		else if (result.fileSource === "git-trees")
			console.log("  notice completed the comparison using recursive Git trees");
		else if (result.truncated && result.error && result.changedCount != null)
			console.log(`  notice incomplete compare, tree check failed: ${result.error}; review ${result.compareApiUrl}`);
		else if (result.truncated)
			console.log(`  notice compare response did not include a usable file list; review ${result.compareApiUrl}`);
		for (const file of (result.highValueFiles ?? []).slice(0, filePreviewLimit)) console.log(`  high-value ${file}`);
		if ((result.highValueCount ?? 0) > filePreviewLimit)
			console.log(`  high-value ... ${result.highValueCount - filePreviewLimit} more`);
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const strict = process.argv.includes("--strict");
	const filePreviewLimit = Number(process.env.UPSTREAM_FILE_PREVIEW_LIMIT ?? DEFAULT_FILE_PREVIEW_LIMIT);
	const results = await checkUpstreams({ fromPin: process.argv.includes("--from-pin") });
	printResults(results, Number.isFinite(filePreviewLimit) ? filePreviewLimit : DEFAULT_FILE_PREVIEW_LIMIT);
	if (strict && results.some((result) => result.status !== "up-to-date")) process.exitCode = 1;
}
