import { parseProjectLocation } from "@567agent/ssh-transport/project-uri";
import { useSshHosts } from "@shared/hooks/useSshHost";
import { useTranslation } from "react-i18next";

/** Resolve labels once per surface. Navigation and filesystem actions always retain the project URI. */
export function useProjectLocationLabel(enabled: boolean) {
	const { t } = useTranslation("project");
	const { hosts, loaded } = useSshHosts(enabled);
	return (cwd: string): string => {
		const location = parseProjectLocation(cwd);
		if (location.kind === "local") return cwd;
		const host = hosts.find((entry) => entry.id === location.hostId);
		const label = host?.label || t(loaded ? "detail.unknownHost" : "detail.remoteHost");
		return t("detail.remoteLocation", { host: label, directory: location.remotePath });
	};
}
