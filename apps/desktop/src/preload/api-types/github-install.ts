export interface GitHubRepositoryOrigin {
	kind: "github-repository";
	repository: string;
	repositoryId: number;
	directory: string;
	ref?: string;
	releaseTag?: string;
	commit?: string;
	fingerprint: string;
}

export interface GitHubCandidate {
	key: string;
	type: "skill" | "plugin";
	slug: string;
	title: string;
	description: string;
	version: string;
	directory: string;
	releaseTag?: string;
	permissions: string[];
	commands: string[];
	status: "available" | "update" | "installed" | "conflict" | "source" | "incompatible";
}

export interface GitHubInspection {
	repository: string;
	ref?: string;
	candidates: GitHubCandidate[];
}
