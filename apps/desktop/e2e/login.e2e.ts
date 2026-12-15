describe("567 Agent sign-in window", () => {
	it("keeps registration reachable in a short window and returns to the filled account form", async () => {
		await browser.waitUntil(
			async () => {
				try {
					await browser.switchWindow("index.html");
					return true;
				} catch {
					return false;
				}
			},
			{ timeout: 60_000, timeoutMsg: "Main sign-in window did not open" },
		);
		await $("#login-token").waitForDisplayed({ timeout: 60_000 });
		await browser.electron.execute((electron) => {
			const main = electron.BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("index.html"));
			if (!main) throw new Error("Main renderer window missing");
			if (main.isMaximized()) main.unmaximize();
			main.setContentSize(1000, 650);
		});
		await $("//button[@aria-pressed and (normalize-space()='Account' or normalize-space()='账号登录')]").click();
		await $("#login-username").setValue("sample-user");
		await $("//button[@aria-pressed and (normalize-space()='Register' or normalize-space()='注册账号')]").click();
		await $("#login-new-username").waitForDisplayed();

		const fields = await browser.execute(() => {
			const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("form input"));
			return inputs.map((input) => {
				const rect = input.getBoundingClientRect();
				return { labeled: Boolean(input.labels?.length), fits: rect.left >= 0 && rect.right <= innerWidth };
			});
		});
		expect(fields).toHaveLength(6);
		expect(fields.every((field) => field.labeled && field.fits)).toBe(true);

		const submit = await $("form button[type='submit']");
		await submit.execute((element) => element.scrollIntoView({ block: "center" }));
		await expect(submit).toBeDisplayedInViewport();
		const back = await $("//button[normalize-space()='Back to sign in' or normalize-space()='返回登录']");
		await back.execute((element) => element.scrollIntoView({ block: "center" }));
		await back.click();
		await expect($("#login-username")).toHaveValue("sample-user");
	});
});
