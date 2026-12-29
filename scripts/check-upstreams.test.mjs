import { describe, expect, it } from "vitest";
import {
	buildBrowserCompareUrl,
	buildCommitApiUrl,
	buildCompareApiUrl,
	buildTreeApiUrl,
	checkUpstreams,
	classifyChangedFiles,
	resolveResult,
} from "./check-upstreams.mjs";

const source = {
	id: "zcode",
	repository: "zai-org/ZCode",
	ref: "main",
	pinned: "a".repeat(40),
	highValuePaths: ["packages/runtime-core/"],
};

function jsonResponse(body, status = 200) {
	return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("check-upstreams", () => {
	it("builds verified API URLs and a browser comparison URL", () => {
		expect(buildCommitApiUrl("zai-org/ZCode", "main")).toBe(
			"https://api.github.com/repos/zai-org/ZCode/commits/main",
		);
		expect(buildCompareApiUrl("zai-org/ZCode", "a".repeat(40), "b".repeat(40))).toBe(
			`https://api.github.com/repos/zai-org/ZCode/compare/${"a".repeat(40)}...${"b".repeat(40)}`,
		);
		expect(buildBrowserCompareUrl("zai-org/ZCode", "a".repeat(40), "b".repeat(40))).toBe(
			`https://github.com/zai-org/ZCode/compare/${"a".repeat(40)}...${"b".repeat(40)}`,
		);
		expect(buildTreeApiUrl(source.repository, headTree)).toBe(treeUrl(headTree));
	});

	const manifest = { sources: [source] };

	it("counts one diff entry once while keeping rename source and target", () => {
		expect(
			classifyChangedFiles(
				[
					{ filename: "packages/design-runtime/src/sourceEdit.ts" },
					{ filename: "README.md" },
					{
						filename: "apps/desktop/src/new/name.ts",
						previous_filename: "packages/runtime-core/src/old-name.ts",
					},
				],
				["packages/design-runtime/src/", "packages/runtime-core/"],
			),
		).toEqual({
			changedFiles: [
				"packages/design-runtime/src/sourceEdit.ts",
				"README.md",
				"apps/desktop/src/new/name.ts",
				"packages/runtime-core/src/old-name.ts",
			],
			highValueFiles: ["packages/design-runtime/src/sourceEdit.ts", "apps/desktop/src/new/name.ts"],
			changedEntryCount: 3,
		});
	});

	it("reports an exact verified commit for an identical source", () => {
		const result = resolveResult({
			comparison: { status: "identical", files: [] },
			headSha: "a".repeat(40),
			source,
			classified: { changedFiles: [], highValueFiles: [], changedEntryCount: 0 },
		});
		expect(result.status).toBe("up-to-date");
		expect(result.latest).toBe("a".repeat(40));
		expect(result.compareUrl).toBe(`https://github.com/zai-org/ZCode/compare/${"a".repeat(40)}...${"a".repeat(40)}`);
		expect(result.truncated).toBe(false);
	});

	it("reports the verified head commit for an update", () => {
		const result = resolveResult({
			comparison: { status: "ahead", files: [{ filename: "README.md" }] },
			headSha: "b".repeat(40),
			source,
			classified: { changedFiles: ["README.md"], highValueFiles: [], changedEntryCount: 1 },
		});
		expect(result.status).toBe("update");
		expect(result.latest).toBe("b".repeat(40));
		expect(result.changedCount).toBe(1);
		expect(result.changedEntryCount).toBe(1);
		expect(result.truncated).toBe(false);
	});

	it("marks the GitHub compare file cutoff as partial", () => {
		const files = Array.from({ length: 300 }, (_, index) => ({ filename: `file-${index}.ts` }));
		const result = resolveResult({
			comparison: { status: "ahead", files },
			headSha: "b".repeat(40),
			source,
			classified: {
				changedFiles: files.map((file) => file.filename),
				highValueFiles: [],
				changedEntryCount: files.length,
			},
		});
		expect(result.status).toBe("partial-update");
		expect(result.truncated).toBe(true);
		expect(result.changedEntryCount).toBe(300);
	});

	it("marks missing files as partial and does not assume rename count", () => {
		const result = resolveResult({
			comparison: { status: "ahead" },
			headSha: "b".repeat(40),
			source,
			classified: { changedFiles: [], highValueFiles: [], changedEntryCount: 0 },
		});
		expect(result.status).toBe("partial-update");
		expect(result.truncated).toBe(true);
	});

	it("marks behind and diverged comparisons as partial", () => {
		for (const status of ["behind", "diverged"]) {
			const result = resolveResult({
				comparison: { status, files: [{ filename: "README.md" }] },
				headSha: "b".repeat(40),
				source,
				classified: { changedFiles: ["README.md"], highValueFiles: [], changedEntryCount: 1 },
			});
			expect(result.status).toBe("partial-update");
			expect(result.nonForward).toBe(true);
			expect(result.latest).toBe("b".repeat(40));
			expect(result.compareStatus).toBe(status);
		}
	});

	it("retains the exact head and browser compare link when compare fails", async () => {
		const fetchImpl = async (url) => {
			if (url === buildCommitApiUrl(source.repository, source.ref)) return jsonResponse({ sha: "b".repeat(40) });
			throw new Error("GitHub compare returned HTTP 500");
		};
		const results = await checkUpstreams({ fetchImpl, manifest, timeoutMs: 100 });
		expect(results[0]).toMatchObject({
			status: "partial-update",
			latest: "b".repeat(40),
			error: "GitHub compare returned HTTP 500",
			compareApiUrl: buildCompareApiUrl(source.repository, source.pinned, "b".repeat(40)),
			compareUrl: buildBrowserCompareUrl(source.repository, source.pinned, "b".repeat(40)),
			changedCount: null,
		});
	});

	it("rejects short or non-hex commit SHAs", async () => {
		const fetchImpl = async () => jsonResponse({ sha: "def456" });
		const results = await checkUpstreams({ fetchImpl, manifest, timeoutMs: 100 });
		expect(results[0]).toMatchObject({
			status: "unavailable",
			latest: null,
			error: "GitHub commits request did not return a full 40-character SHA",
		});
	});

	it("checks only new commits after manual review and keeps the original pin available", async () => {
		const reviewed = "d".repeat(40);
		const entry = { ...source, reviewed };
		const manifest = { sources: [entry] };
		const calls = [];
		const fetchImpl = async (url) => {
			calls.push(url);
			if (url === buildCommitApiUrl(entry.repository, entry.ref)) return jsonResponse({ sha: reviewed });
			return jsonResponse({ status: "ahead", files: [{ filename: "packages/runtime-core/example.ts" }] });
		};
		const [incremental] = await checkUpstreams({ fetchImpl, manifest });
		expect(calls).toHaveLength(1);
		expect(incremental).toMatchObject({ pinned: source.pinned, comparedFrom: reviewed, status: "up-to-date" });
		const [full] = await checkUpstreams({ fetchImpl, manifest, fromPin: true });
		expect(full).toMatchObject({ pinned: source.pinned, comparedFrom: source.pinned, status: "high-value-update" });
		expect(calls.at(-1)).toBe(buildCompareApiUrl(source.repository, source.pinned, reviewed));
	});

	it("rejects a malformed review checkpoint before making a comparison", async () => {
		const manifest = { sources: [{ ...source, reviewed: "main" }] };
		const [result] = await checkUpstreams({
			manifest,
			fetchImpl: () => {
				throw new Error("Unexpected request");
			},
		});
		expect(result.status).toBe("unavailable");
		expect(result.error).toContain("Review checkpoint");
	});

	it("rejects a short manifest pin", async () => {
		const shortPinManifest = { sources: [{ ...source, pinned: "a".repeat(39) }] };
		const fetchImpl = async () => jsonResponse({ sha: "b".repeat(40) });
		const results = await checkUpstreams({ fetchImpl, manifest: shortPinManifest, timeoutMs: 100 });
		expect(results[0]).toMatchObject({
			status: "unavailable",
			latest: null,
			error: "Manifest pin must be a full 40-character SHA",
		});
	});

	it("verifies head before compare, pins compare to that head, and skips compare when identical", async () => {
		const calls = [];
		const fetchImpl = async (url) => {
			calls.push(url);
			if (url === buildCommitApiUrl(source.repository, source.ref)) return jsonResponse({ sha: "b".repeat(40) });
			if (url === buildCompareApiUrl(source.repository, source.pinned, "b".repeat(40))) {
				return jsonResponse({ status: "ahead", files: [{ filename: "packages/runtime-core/new.ts" }] });
			}
			throw new Error(`unexpected URL ${url}`);
		};
		const results = await checkUpstreams({ fetchImpl, manifest, timeoutMs: 100 });
		expect(calls).toEqual([
			buildCommitApiUrl(source.repository, source.ref),
			buildCompareApiUrl(source.repository, source.pinned, "b".repeat(40)),
		]);
		expect(results).toHaveLength(1);
		expect(results[0].status).toBe("high-value-update");
		expect(results[0].latest).toBe("b".repeat(40));
	});

	it("skips compare when the verified head matches the pin", async () => {
		const calls = [];
		const fetchImpl = async (url) => {
			calls.push(url);
			return jsonResponse({ sha: "a".repeat(40) });
		};
		const results = await checkUpstreams({ fetchImpl, manifest, timeoutMs: 100 });
		expect(calls).toEqual([buildCommitApiUrl(source.repository, source.ref)]);
		expect(results[0]).toMatchObject({ status: "up-to-date", latest: "a".repeat(40), truncated: false });
	});

	it("reports unavailable results safely for commit and compare failures", async () => {
		const fetchImpl = async () => jsonResponse({ message: "Not Found" }, 404);
		const results = await checkUpstreams({ fetchImpl, manifest, timeoutMs: 100 });
		expect(results[0]).toMatchObject({
			status: "unavailable",
			latest: null,
			error: "GitHub commits request returned HTTP 404",
		});
		expect(() => `${results[0].compareUrl}`).not.toThrow();
	});
});

const head = "b".repeat(40);
const baseTree = "c".repeat(40);
const headTree = "d".repeat(40);
const blobSha = "e".repeat(40);
const otherSha = "f".repeat(40);
const baseUrl = `https://api.github.com/repos/${source.repository}`;
const treeUrl = (sha) => `${baseUrl}/git/trees/${sha}?recursive=1`;
const commit = (sha, tree) => ({ sha, commit: { tree: { sha: tree } } });
const blob = (path, sha = blobSha, mode = "100644") => ({ path, sha, mode, type: "blob" });
const directory = (path, sha = otherSha) => ({ path, sha, mode: "040000", type: "tree" });
const submodule = (path, sha) => ({ path, sha, mode: "160000", type: "commit" });
const runtimeDirs = [directory("packages"), directory("packages/runtime-core", "1".repeat(40))];
const cutoff = Array.from({ length: 300 }, (_, i) => ({ filename: `file-${i}.ts`, status: "added" }));

async function checkTrees({
	comparison = { status: "ahead" },
	before = [],
	after = [],
	baseResponse = { sha: baseTree, truncated: false, tree: before },
	headResponse = { sha: headTree, truncated: false, tree: after },
	refCommit = commit(head, headTree),
	headCommit = commit(head, headTree),
	pinnedCommit = commit(source.pinned, baseTree),
	failUrl,
	failStatus = 503,
} = {}) {
	const responses = new Map([
		[`${baseUrl}/commits/main`, refCommit],
		[`${baseUrl}/compare/${source.pinned}...${head}`, comparison],
		[`${baseUrl}/commits/${source.pinned}`, pinnedCommit],
		[`${baseUrl}/commits/${head}`, headCommit],
		[treeUrl(baseTree), baseResponse],
		[treeUrl(headTree), headResponse],
	]);
	const calls = [];
	const fetchImpl = async (url) => {
		calls.push(url);
		if (!responses.has(url)) throw new Error(`unexpected URL ${url}`);
		return jsonResponse(responses.get(url), url === failUrl ? failStatus : 200);
	};
	const [result] = await checkUpstreams({ fetchImpl, manifest: { sources: [source] }, timeoutMs: 100 });
	return { result, calls };
}

describe("forward comparisons with incomplete file lists", () => {
	it("recovers high-value paths beyond 300 with the exact trees of the compared commits", async () => {
		const extra = "packages/runtime-core/新增.ts";
		const { result, calls } = await checkTrees({
			comparison: { status: "ahead", files: cutoff, base_commit: commit(source.pinned, baseTree) },
			after: [...cutoff.map(({ filename }) => blob(filename)), ...runtimeDirs, blob(extra)],
		});
		expect(calls).toEqual([
			`${baseUrl}/commits/main`,
			`${baseUrl}/compare/${source.pinned}...${head}`,
			treeUrl(baseTree),
			treeUrl(headTree),
		]);
		expect(result).toMatchObject({
			status: "high-value-update",
			compareStatus: "ahead",
			truncated: false,
			nonForward: false,
			fileSource: "git-trees",
			latest: head,
			changedCount: 301,
			changedEntryCount: 301,
			highValueCount: 1,
			highValueFiles: [extra],
		});
		expect(new Set(result.changedFiles)).toEqual(new Set([...cutoff.map(({ filename }) => filename), extra]));
	});

	it("accepts exactly 300 proven entries and resolves missing metadata by immutable commit SHA", async () => {
		const { result, calls } = await checkTrees({
			refCommit: { sha: head },
			comparison: { status: "ahead", files: cutoff },
			after: cutoff.map(({ filename }) => blob(filename)),
		});
		expect(calls).toContain(`${baseUrl}/commits/${source.pinned}`);
		expect(calls).toContain(`${baseUrl}/commits/${head}`);
		expect(result).toMatchObject({ status: "update", changedCount: 300, truncated: false });
	});

	it("recovers missing files including mode-only changes, symlinks, submodules and file/directory swaps", async () => {
		const { result } = await checkTrees({
			before: [blob("run"), blob("same"), blob("link"), submodule("lib", blobSha), blob("dir"), blob("deleted")],
			after: [
				blob("run", blobSha, "100755"),
				blob("same"),
				blob("link", blobSha, "120000"),
				submodule("lib", otherSha),
				directory("dir"),
				blob("dir/new", otherSha),
			],
		});
		expect(result).toMatchObject({ status: "update", changedCount: 6, truncated: false });
		expect(result.changedFiles.sort()).toEqual(["deleted", "dir", "dir/new", "lib", "link", "run"]);
	});

	it("counts explicit edited renames and unique exact moves once, with both paths used for classification", async () => {
		const old = "packages/runtime-core/old.ts";
		const moved = "packages/runtime-core/moved.ts";
		const { result } = await checkTrees({
			comparison: {
				status: "ahead",
				truncated: true,
				files: [{ filename: "edited.ts", previous_filename: old, status: "renamed", sha: otherSha }],
			},
			before: [...runtimeDirs, blob(old), blob(moved)],
			after: [blob("edited.ts", otherSha), blob("new.ts")],
		});
		expect(result).toMatchObject({
			status: "high-value-update",
			changedCount: 2,
			highValueCount: 2,
			truncated: false,
		});
		expect(result.highValueFiles.sort()).toEqual(["edited.ts", "new.ts"]);
		expect(result.changedFiles.sort()).toEqual(["edited.ts", "new.ts", moved, old]);
	});

	it("leaves ambiguous identical blobs as separate removals and additions", async () => {
		const { result } = await checkTrees({ before: [blob("a"), blob("b")], after: [blob("c"), blob("d")] });
		expect(result.changedEntryCount).toBe(4);
	});

	it("ignores directory changes and extra metadata, and counts a copied file only at its new path", async () => {
		const old = "packages/runtime-core/source.ts";
		const { result } = await checkTrees({
			before: [...runtimeDirs, blob(old), blob("edit.ts")],
			after: [
				blob(old),
				...runtimeDirs,
				blob("edit.ts", otherSha),
				{ ...blob("copy.ts"), filename: "fake", previous_filename: old, status: "renamed" },
			],
		});
		expect(result).toMatchObject({ status: "update", changedCount: 2, highValueCount: 0 });
		expect(result.changedFiles.sort()).toEqual(["copy.ts", "edit.ts"]);
	});

	it("accepts an empty diff when two successive commits point to the same tree", async () => {
		const { result } = await checkTrees({ refCommit: commit(head, baseTree) });
		expect(result).toMatchObject({ status: "update", changedCount: 0, truncated: false, fileSource: "git-trees" });
	});

	it("keeps compare additions and removals separate even for the same blob", async () => {
		const { result } = await checkTrees({
			comparison: {
				status: "ahead",
				truncated: true,
				files: [
					{ filename: "old", status: "removed" },
					{ filename: "new", status: "added" },
				],
			},
			before: [blob("old")],
			after: [blob("new")],
		});
		expect(result).toMatchObject({ status: "update", changedCount: 2, truncated: false });
	});

	it.each(["behind", "diverged", "identical", "unknown", undefined])("skips trees for %s", async (status) => {
		const { calls, result } = await checkTrees({ comparison: { status, files: cutoff } });
		expect(calls).toHaveLength(2);
		expect(result.status).toBe(status === "identical" ? "up-to-date" : "partial-update");
	});

	it.each([
		{ sha: headTree, truncated: true, tree: [] },
		{ sha: headTree, tree: [] },
		{ sha: headTree, truncated: false },
		{ sha: baseTree, truncated: false, tree: [] },
		{ sha: "abc", truncated: false, tree: [] },
	])("retains compare evidence for a partial or mismatched tree %#", async (headResponse) => {
		const { result } = await checkTrees({ comparison: { status: "ahead", files: cutoff }, headResponse });
		expect(result).toMatchObject({ status: "partial-update", truncated: true, latest: head, changedCount: 300 });
		expect(result.changedFiles).toEqual(cutoff.map(({ filename }) => filename));
		expect(result.compareUrl).toBe(buildBrowserCompareUrl(source.repository, source.pinned, head));
	});

	it.each(
		[
			[null],
			[blob(42)],
			[blob("")],
			[blob("../file")],
			[blob("/absolute")],
			[blob("C:/bad")],
			[blob("a\\b")],
			[blob("a//b")],
			[blob("a/./b")],
			[blob("a\0b")],
			[blob("a/")],
			[blob("a", "short")],
			[blob("a", "z".repeat(40))],
			[blob("a", null)],
			[blob("a", blobSha, 100644)],
			[blob("a", blobSha, "160000")],
			[{ ...blob("a"), type: "tag" }],
			[directory("dir", "invalid")],
			[{ ...directory("dir"), mode: "100644" }],
			[{ ...submodule("a", blobSha), mode: "040000" }],
			[blob("a"), blob("a")],
			[directory("a"), blob("a")],
			[blob("a"), blob("a/b")],
			[blob("missing/child")],
		].map((tree) => ({ tree })),
	)("rejects malformed recursive tree entries %#", async ({ tree }) => {
		const { result } = await checkTrees({ after: tree });
		expect(result).toMatchObject({ status: "partial-update", truncated: true, latest: head });
	});

	it.each([
		{ pinnedCommit: commit(head, baseTree) },
		{ pinnedCommit: commit(source.pinned, "short") },
		{ refCommit: { sha: head }, headCommit: commit(source.pinned, headTree) },
		{ refCommit: commit(head, "bad") },
		{ comparison: { status: "ahead", base_commit: commit(head, baseTree) } },
		{ comparison: { status: "ahead", merge_base_commit: { sha: head } } },
		{ comparison: { status: "ahead", merge_base_commit: commit(source.pinned, headTree) } },
		{ comparison: { status: "ahead", ahead_by: 0 } },
		{ comparison: { status: "ahead", behind_by: 1 } },
		{ failUrl: treeUrl(baseTree) },
		{ failUrl: treeUrl(headTree) },
		{ baseResponse: { sha: baseTree, tree: [], truncated: true } },
	])("fails closed when resolving either endpoint %#", async (options) => {
		const { result } = await checkTrees(options);
		expect(result).toMatchObject({ status: "partial-update", latest: head, truncated: true, compareStatus: "ahead" });
		expect(result.error).toBeTruthy();
	});

	it("keeps known high-value rename evidence and comparison links on HTTP 206", async () => {
		const old = "packages/runtime-core/old";
		const { result } = await checkTrees({
			comparison: {
				status: "ahead",
				truncated: true,
				files: [{ status: "renamed", filename: "new", previous_filename: old }],
			},
			before: [...runtimeDirs, blob(old)],
			after: [blob("new"), blob("extra")],
			failUrl: treeUrl(headTree),
			failStatus: 206,
		});
		expect(result).toMatchObject({
			status: "partial-update",
			latest: head,
			compareStatus: "ahead",
			truncated: true,
			changedCount: 1,
			changedFiles: ["new", old],
			highValueFiles: ["new"],
			highValueCount: 1,
			compareApiUrl: buildCompareApiUrl(source.repository, source.pinned, head),
			compareUrl: buildBrowserCompareUrl(source.repository, source.pinned, head),
			error: expect.stringContaining("HTTP 206"),
		});
	});

	it.each([
		{ filename: "new", status: "added", sha: otherSha },
		{ filename: "new", status: "modified" },
		{ filename: "new", status: "renamed" },
		{ filename: "new", status: "renamed", previous_filename: "stable" },
		{ filename: "new", previous_filename: "../old" },
		{ filename: "new", previous_filename: 42 },
	])("keeps partial results for conflicting compare evidence %#", async (file) => {
		const { result } = await checkTrees({
			comparison: { status: "ahead", truncated: true, files: [file] },
			before: [blob("old"), blob("stable")],
			after: [blob("new"), blob("stable")],
		});
		expect(result).toMatchObject({ status: "partial-update", truncated: true, changedCount: 1 });
	});

	it("rejects apparently complete trees that omit known comparison changes", async () => {
		const { result } = await checkTrees({
			comparison: { status: "ahead", files: cutoff },
			after: [...cutoff.slice(1).map(({ filename }) => blob(filename)), blob("another")],
		});
		expect(result).toMatchObject({ status: "partial-update", truncated: true, changedCount: 300 });
		expect(result.changedFiles).toContain("file-0.ts");
	});
});
