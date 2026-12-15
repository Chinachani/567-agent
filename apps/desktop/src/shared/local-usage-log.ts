import type { BillingRate } from "./billing-rate.js";

export interface LocalUsageRow {
	id: string;
	sessionId: string;
	sessionName: string;
	provider: string;
	model: string;
	group?: string;
	timestamp: number;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	total?: number;
	/** Positive model-price estimate from stored usage, independent of site billing. */
	estimatedCostUsd?: number;
	durationMs?: number;
	firstTextMs?: number;
	status: "success" | "error" | "aborted";
}

export interface LocalUsageSnapshot {
	rows: LocalUsageRow[];
	partial: boolean;
}

export interface LocalUsageCallText {
	text: string;
	truncated: boolean;
}

export interface LocalUsageCallDetail {
	userMessage?: LocalUsageCallText;
	reply?: LocalUsageCallText;
	error?: string;
}

export interface Api567BilledSnapshot {
	status: "ready" | "stale" | "unavailable" | "signed-out" | "restricted";
	checkedAt?: number;
	quota?: number;
	usd?: number;
	billing?: BillingRate;
	retryAt?: number;
}

export interface SiteUsageQuery {
	page: number;
	days: 1 | 7 | 30;
	type: 2 | 5 | 6;
	model?: string;
	group?: string;
	requestId?: string;
	until: number;
}

export interface SiteUsageEntry {
	time: number;
	model: string;
	group: string;
	requestId: string;
	quota: number;
	input?: number;
	output?: number;
	duration?: number;
	stream?: boolean;
}

export type Api567SiteUsage =
	| { status: "ready"; rows: SiteUsageEntry[]; total: number; pageSize: number; billing?: BillingRate }
	| { status: "unavailable" | "restricted" | "signed-out" | "limited"; retryAt?: number };
