import { bindCapability, type CapabilityRegistry } from "@567agent/capability-runtime";
import { type Disposable, DOMAIN_MEDIA_CAPABILITIES } from "@vetta-org/capability-sdk";
import type { ArtifactStore } from "../artifacts/artifact-store.js";
import type { JobManager } from "../jobs/job-manager.js";
import { getAppLogger } from "../logger.js";
import { create567ApiImageProvider } from "../media-generation/567api-image-provider.js";
import { CustomImageProviderManager } from "../media-generation/custom-image-provider-manager.js";
import { MediaArtifactStore } from "../media-generation/media-artifact-store.js";
import { MediaProviderRegistry } from "../media-generation/media-provider-registry.js";

const DOMAIN_MEDIA_PROVIDER_OWNER = "agent567.domain.media";

export interface DesktopMediaRuntime {
	readonly providers: MediaProviderRegistry;
	readonly artifacts: MediaArtifactStore;
	readonly customImageProviders: CustomImageProviderManager;
}

let desktopMediaRuntime: DesktopMediaRuntime | undefined;

export function getDesktopMediaRuntime(): DesktopMediaRuntime {
	if (!desktopMediaRuntime) throw new Error("Desktop media runtime is not initialized");
	return desktopMediaRuntime;
}

export function registerDesktopMediaProviders(
	registry: CapabilityRegistry,
	artifactStore: ArtifactStore,
	jobs: JobManager,
): Disposable {
	const providers = new MediaProviderRegistry(jobs, getAppLogger("media-generation"));
	const artifacts = new MediaArtifactStore(artifactStore);
	const customImageProviders = new CustomImageProviderManager(providers, artifacts, {
		fetch: (url, init) => globalThis.fetch(url, init),
	});
	desktopMediaRuntime = { providers, artifacts, customImageProviders };
	// 注册 567 API 图像生成能力
	const api567ImageRegistration = providers.registerProvider(
		create567ApiImageProvider(artifacts, "desktop-app:api567"),
	);
	const capabilityRegistration = registry.registerOwner(DOMAIN_MEDIA_PROVIDER_OWNER, [
		bindCapability(DOMAIN_MEDIA_CAPABILITIES.LIST_PROVIDERS, {
			execute: async () => providers.listProviders(),
		}),
		bindCapability(DOMAIN_MEDIA_CAPABILITIES.SUBMIT, {
			execute: (input, context) => providers.submit(input, context.signal),
		}),
	]);
	return {
		dispose: () => {
			if (desktopMediaRuntime?.providers === providers) desktopMediaRuntime = undefined;
			capabilityRegistration.dispose();
			api567ImageRegistration.dispose();
			customImageProviders.dispose();
		},
	};
}
