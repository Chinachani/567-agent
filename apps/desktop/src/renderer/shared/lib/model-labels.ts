interface NamedModel {
	readonly key: string;
	readonly displayName: string;
	readonly provider: string;
	readonly modelId: string;
}

/** 只为展示生成标签，选择、收藏与配置仍使用原始模型。 */
export function modelLabels(
	models: readonly NamedModel[],
	labelFor: (provider: string) => string,
	includeProvider = false,
): Map<string, string> {
	const names = new Map<string, number>();
	const qualified = new Map<string, number>();
	const providers = new Map<string, string>();
	const entries = models.map((model) => {
		const name = model.displayName.normalize("NFKC").trim().toLowerCase();
		const provider = providers.get(model.provider) ?? labelFor(model.provider);
		providers.set(model.provider, provider);
		const fullName = `${name} · ${provider.normalize("NFKC").trim().toLowerCase()}`;
		names.set(name, (names.get(name) ?? 0) + 1);
		qualified.set(fullName, (qualified.get(fullName) ?? 0) + 1);
		return { model, name, provider, fullName };
	});
	const labels = new Map<string, string>();
	for (const { model, name, provider, fullName } of entries) {
		if (!includeProvider && names.get(name) === 1) {
			labels.set(model.key, model.displayName);
			continue;
		}
		const useId = qualified.get(fullName) !== 1 || names.has(fullName);
		const detail = useId ? `${model.provider}/${model.modelId}` : provider;
		labels.set(model.key, `${model.displayName} · ${detail}`);
	}
	return labels;
}
