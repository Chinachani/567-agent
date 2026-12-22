import { atom } from "jotai";
import type { DesktopAgentScope } from "@/shared/agent-bridge-ipc";
import { readPreference, writePreference } from "../lib/local-preferences";

const EXTERNAL_AGENT_MODELS_KEY = "agent567-external-agent-models-v1";
const MAX_MODEL_ENTRIES = 512;

type PersistedModels = Record<string, string | null>;

function readModels(storageKey = EXTERNAL_AGENT_MODELS_KEY): PersistedModels {
	try {
		const parsed: unknown = JSON.parse(readPreference(storageKey) ?? "null");
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed)
				.slice(0, MAX_MODEL_ENTRIES)
				.filter(
					([key, value]) =>
						key.length <= 2048 &&
						(value === null || (typeof value === "string" && value.length > 0 && value.length <= 512)),
				),
		);
	} catch {
		return {};
	}
}

export function externalAgentModelKey(scope: DesktopAgentScope, externalSessionId: string): string {
	return JSON.stringify([scope.hostId, scope.project, scope.client, externalSessionId]);
}

const externalAgentModelsBaseAtom = atom<PersistedModels>(readModels());

export const externalAgentModelsAtom = atom(
	(get) => get(externalAgentModelsBaseAtom),
	(get, set, update: { readonly key: string; readonly model?: string }) => {
		const next = { ...get(externalAgentModelsBaseAtom), [update.key]: update.model ?? null };
		set(externalAgentModelsBaseAtom, next);
		writePreference(EXTERNAL_AGENT_MODELS_KEY, JSON.stringify(next));
	},
);

const EXTERNAL_AGENT_REASONING_KEY = "agent567-external-agent-reasoning-v1";
const externalAgentReasoningBaseAtom = atom<PersistedModels>(readModels(EXTERNAL_AGENT_REASONING_KEY));

export const externalAgentReasoningAtom = atom(
	(get) => get(externalAgentReasoningBaseAtom),
	(get, set, update: { readonly key: string; readonly effort?: string }) => {
		const next = Object.fromEntries(
			[
				...Object.entries(get(externalAgentReasoningBaseAtom)).filter(([key]) => key !== update.key),
				[update.key, update.effort ?? null],
			].slice(-MAX_MODEL_ENTRIES),
		);
		set(externalAgentReasoningBaseAtom, next);
		writePreference(EXTERNAL_AGENT_REASONING_KEY, JSON.stringify(next));
	},
);
