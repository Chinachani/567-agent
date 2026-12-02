import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { repoRoot } from "./lib.mjs";
import { withTestReport } from "./vitest-report-args.mjs";

it("keeps local and caller supplied reporters unchanged", () => {
	expect(withTestReport(["--run"], {}, "/repo")).toEqual(["--run"]);
	expect(withTestReport(["--reporter=json"], { AGENT567_TEST_REPORTS: "1" }, "/repo")).toEqual(["--reporter=json"]);
	expect(withTestReport(["--run"], { AGENT567_TEST_REPORTS: "1" }, "/repo", "case")).toContain(
		`--outputFile.junit=${join("/repo", ".test-reports/case.xml")}`,
	);
});

it("the real wrapper writes a failing workspace test report to the shared CI directory and preserves its exit", () => {
	const root = mkdtempSync(join(repoRoot, ".tmp-report-"));
	try {
		const workspace = join(root, "package");
		const reportDir = join(root, ".test-reports");
		mkdirSync(workspace);
		writeFileSync(
			join(workspace, "vitest.config.mjs"),
			'export default {test:{include:["case.test.mjs"],pool:"forks",maxWorkers:1,fileParallelism:false}};',
		);
		writeFileSync(
			join(workspace, "case.test.mjs"),
			'import {test,expect} from "vitest";test("intentional-report-fixture",()=>expect(1).toBe(2));',
		);
		const result = spawnSync(
			process.execPath,
			[join(repoRoot, "scripts/quality/run-vitest.mjs"), "--run", "--config", "vitest.config.mjs"],
			{
				cwd: workspace,
				env: { ...process.env, AGENT567_TEST_REPORTS: "1", AGENT567_TEST_REPORT_DIR: reportDir },
				encoding: "utf8",
				timeout: 30_000,
			},
		);
		expect(result.error).toBeUndefined();
		expect(result.status).toBe(1);
		expect(existsSync(join(workspace, ".test-reports"))).toBe(false);
		const reports = readdirSync(reportDir);
		expect(reports).toHaveLength(1);
		const xml = readFileSync(join(reportDir, reports[0]), "utf8");
		expect(xml).toContain("intentional-report-fixture");
		expect(xml).toContain("<failure");
	} finally {
		rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
	}
}, 40_000);
