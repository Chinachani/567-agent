import { i18n } from "@shared/i18n";
import { showToast } from "@shared/store/toast-atoms";

export async function openSessionWindow(cwd: string, path: string): Promise<void> {
	try {
		await window.agent567.window.openSession(cwd, path);
	} catch {
		showToast({ variant: "error", message: i18n.t("chat:workbenchLayout.openFailed") });
	}
}
