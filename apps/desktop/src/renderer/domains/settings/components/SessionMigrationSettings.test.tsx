// @vitest-environment jsdom
import { i18n, initI18n } from "@shared/i18n";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SessionMigrationSettings } from "./SessionMigrationSettings";

afterEach(() => vi.unstubAllGlobals());

it("shows the backup import failure without the private channel and allows retry", async () => {
	initI18n();
	await i18n.changeLanguage("en");
	const error = new Error("Error invoking remote method 'vetta:session:migration-import': Error: Wrong password");
	const importMigrationArchive = vi
		.fn()
		.mockRejectedValueOnce(error)
		.mockResolvedValueOnce({ canceled: false, importedSessions: 2 });
	vi.stubGlobal("agent567", { session: { importMigrationArchive } });
	const user = userEvent.setup();
	render(<SessionMigrationSettings />);
	await user.type(screen.getByLabelText(/Backup password/), "test-passphrase");
	const button = screen.getByRole("button", { name: "Import backup" });
	await user.click(button);
	expect((await screen.findByRole("status")).textContent).toBe("Wrong password");
	await user.click(button);
	expect(await screen.findByText("Imported 2 conversations.")).toBeTruthy();
});
