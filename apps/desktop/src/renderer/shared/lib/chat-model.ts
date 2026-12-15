import type { ModelsConfigData } from "@preload/api-types/models";
import { isImageOnlyGroup, modelOutputKind } from "../../../shared/model-output-kind";

type Provider = ModelsConfigData["providers"][string];

export function isDrawingProvider(id: string, provider?: Provider): boolean {
	if (isImageOnlyGroup(id)) return true;
	const group = provider?.headers?.["X-567-Group"];
	if (group && (id === "567api" || id.startsWith("567api_"))) {
		try {
			const name = decodeURIComponent(group).trim();
			if (name) return isImageOnlyGroup(name);
		} catch {
			// Older settings may contain an invalid escape. Fall back to the stored label.
		}
	}
	return !!provider?.displayName && isImageOnlyGroup(provider.displayName);
}

/** Old selections can outlive their catalog entry. Preserve the full path after the provider. */
export function isDrawingModelKey(
	key: string,
	config?: ModelsConfigData | null,
	remote?: Record<string, unknown>,
): boolean {
	const slash = key.indexOf("/");
	if (slash < 1) return modelOutputKind(key) === "image-only";
	const providerId = key.slice(0, slash);
	const id = key.slice(slash + 1);
	const local = config?.providers[providerId];
	const provider = remote?.[providerId] as Provider | undefined;
	const model = local?.models?.find((entry) => entry.id === id);
	return (
		isDrawingProvider(providerId, local) ||
		(!model && isDrawingProvider(providerId, provider)) ||
		modelOutputKind(id, model ?? provider?.models?.find((entry) => entry.id === id)) === "image-only"
	);
}
