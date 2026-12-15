import { expect, it } from "vitest";
import { toAgent567FileUrl } from "../src/cards/file-url";

it("converts a Windows path into a valid agent567-file URL", () => {
	const url = toAgent567FileUrl(String.raw`C:\Users\flowerwine\.vetta\conversation\frame 1.png`);

	expect(url).toBe("agent567-file://local/C:/Users/flowerwine/.vetta/conversation/frame%201.png");
	expect(new URL(url)).toMatchObject({ host: "local", pathname: "/C:/Users/flowerwine/.vetta/conversation/frame%201.png" });
});

it("preserves the leading separator of a POSIX path", () => {
	expect(toAgent567FileUrl("/home/user/frame.png")).toBe("agent567-file://local/home/user/frame.png");
});
