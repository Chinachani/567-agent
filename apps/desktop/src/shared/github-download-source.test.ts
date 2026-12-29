import { describe, expect, it } from "vitest";
import { parseMoreToolsGitHubProxyPrefixes, resolveGitHubUpdateProxyPrefix } from "./github-download-source";

describe("GitHub download source discovery", () => {
	it("reads listed hosts across markup changes without treating scripts, links or local hosts as candidates", () => {
		expect(
			parseMoreToolsGitHubProxyPrefixes(
				'<script>"<span>https://ads.example/</span>"</script><!-- <span>https://hidden.example/</span> -->' +
					"<div><code>https://GHProxy.net/</code></div><td>https://github.cnxiaobai.com</td>" +
					'<span>https://ghproxy.net</span><a href="https://tracker.example/">Info</a>' +
					"<span>https://foo.internal</span><span>https://127.0.0.1</span><span>https://host.example/?key=test</span>",
			),
		).toEqual(["https://ghproxy.net/", "https://github.cnxiaobai.com/"]);
	});

	it("extracts safe HTTPS prefixes from MoreTools markup", () => {
		expect(
			parseMoreToolsGitHubProxyPrefixes(
				"<span>https://gh-proxy.net/</span><span>https://gh-proxy.net/</span><span>http://unsafe.example/</span>" +
					'<a href="https://www.moretools.app/zh-CN/">MoreTools</a>' +
					'<script src="https://www.googlesyndication.com/pagead/script.js"></script>' +
					'<script src="https://www.googletagmanager.com/script"></script>' +
					"<span>https://127.0.0.1/</span><span>https://a.local/</span>" +
					'<a href="https://github.com/example/">GitHub</a>',
			),
		).toEqual(["https://gh-proxy.net/"]);
	});

	it("leaves automatic discovery for the async resolver", () => {
		expect(resolveGitHubUpdateProxyPrefix("auto", undefined)).toBeNull();
	});
});
