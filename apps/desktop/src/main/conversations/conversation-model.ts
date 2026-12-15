import type { RuntimeHost } from "@567agent/runtime-core";
import { isImageOnlyGroup, modelOutputKind } from "../../shared/model-output-kind.js";
import { mainT } from "../i18n/messages.js";
import { type ProviderConfig, readModelsConfigSync } from "../models/model-settings-service.js";

type ModelRuntime = Pick<RuntimeHost, "readSessionAvailableModels" | "readSessionCurrentModel">;
type ConversationModel = Pick<
	NonNullable<ReturnType<ModelRuntime["readSessionCurrentModel"]>>,
	"provider" | "id" | "headers"
> &
	NonNullable<Parameters<typeof modelOutputKind>[1]>;

function resolveGroupName(model: ConversationModel, provider?: ProviderConfig): string {
	const managed = model.provider === "567api" || model.provider.startsWith("567api_");
	if (managed) {
		const header = [provider?.headers, model.headers]
			.flatMap((headers) => Object.entries(headers ?? {}))
			.find(([key, value]) => key.toLowerCase() === "x-567-group" && value)?.[1];
		if (header) {
			try {
				const name = decodeURIComponent(header).trim();
				if (name) return name;
			} catch {
				// Older configs can have an invalid percent escape. Use their display label instead.
			}
		}
	}
	const label = provider?.displayName?.trim();
	if (!label) return model.provider;
	return managed ? (label.match(/^567\s*·\s*(.+?)\s*\([\d.]+x\)$/i)?.[1] ?? label) : label;
}

/** A model id is only unique within its provider. Keep the display group out of the key. */
export function conversationModelGroup(model: ConversationModel, provider?: ProviderConfig): string | undefined {
	const groupName = resolveGroupName(model, provider);
	if (isImageOnlyGroup(model.provider) || isImageOnlyGroup(groupName)) return undefined;
	const definition = provider?.models?.find((candidate) => candidate.id === model.id);
	if (
		modelOutputKind(model.id, model) === "image-only" ||
		(definition && modelOutputKind(model.id, definition) === "image-only")
	)
		return undefined;
	return groupName;
}

export function unavailableConversationModel(): Error {
	return Object.assign(new Error(mainT("api567Model.unavailable")), { code: "MODEL_UNAVAILABLE" });
}

export function assertConversationModelAllowed(runtime: ModelRuntime, sessionId: string, modelKey?: string): void {
	const current = runtime.readSessionCurrentModel(sessionId);
	const currentKey = current && `${current.provider}/${current.id}`;
	const key = modelKey || currentKey;
	if (!key) return;
	const available = runtime
		.readSessionAvailableModels(sessionId)
		.find((model) => `${model.provider}/${model.id}` === key);
	// The runtime can resolve a pinned key outside the currently listed models. Check that
	// key too, preserving slashes in vendor-qualified ids and the runtime's own lookup errors.
	const slash = key.indexOf("/");
	const model = available ?? { provider: slash < 0 ? "unknown" : key.slice(0, slash), id: key.slice(slash + 1) };
	const config = readModelsConfigSync();
	if (current && key === currentKey && !conversationModelGroup(current, config.providers[current.provider])) {
		throw unavailableConversationModel();
	}
	if ((available || modelKey) && !conversationModelGroup(model, config.providers[model.provider])) {
		throw unavailableConversationModel();
	}
}
