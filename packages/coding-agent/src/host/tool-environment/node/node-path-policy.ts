import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createNodePathBoundaryClassifier } from "@567agent/runtime-node/coding";
import type { CodingAgentPathPolicyBoundaries } from "../../../tool-policy/path/path-policy-boundaries.js";
import { getAgentDir, getKnowledgeDir, getProtectedSkillDirectories } from "../../node-config.js";

export interface CodingAgentNodePathPolicy {
	readonly boundaries: CodingAgentPathPolicyBoundaries;
	readonly protectedCommandDirectories: readonly string[];
}

/** @deprecated Compatibility path layout for Coding Agent's remaining embedded Node hosts. */
export function createCodingAgentNodePathPolicy(cwd: string): CodingAgentNodePathPolicy {
	const protectedCommandDirectories = getProtectedSkillDirectories(cwd, getAgentDir());
	return {
		protectedCommandDirectories,
		boundaries: adaptNodePathBoundaries(
			createNodePathBoundaryClassifier({
				readOnlyDirectories: [
					...protectedCommandDirectories,
					resolve(homedir(), ".agents", "skills"),
					resolve(cwd, ".agents", "skills"),
				],
				managedDirectory: join(getKnowledgeDir(), "wiki"),
			}),
		),
	};
}

function adaptNodePathBoundaries(
	classifier: ReturnType<typeof createNodePathBoundaryClassifier>,
): CodingAgentPathPolicyBoundaries {
	return {
		isProtectedSkillPath: classifier.isReadOnlyPath,
		isKnowledgeWikiPath: classifier.isManagedPath,
	};
}
