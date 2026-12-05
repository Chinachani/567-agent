/** Convert the HTML form emitted by electron-updater to the Markdown form used by all update views. */
export function htmlToMarkdown(html: string): string {
	if (!html || !/<[a-z][\s\S]*>/i.test(html)) return html;
	let md = html;
	md = md.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "# $1\n\n");
	md = md.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "## $1\n\n");
	md = md.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "### $1\n\n");
	md = md.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "#### $1\n\n");
	md = md.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**");
	md = md.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*");
	md = md.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");
	md = md.replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
	md = md.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n");
	md = md.replace(/<\/?(ul|ol)[^>]*>/gi, "\n");
	md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1\n\n");
	md = md.replace(/<br\s*\/?>/gi, "\n");
	md = md.replace(/<[^>]+>/g, "");
	md = md
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&nbsp;/g, " ");
	return md.replace(/\n{3,}/g, "\n\n").trim();
}

/** Only the conventional leading product title and its adjacent ISO date are metadata. */
export function parseReleaseNote(source: string, version?: string): { body: string; date?: string } {
	const lines = source.replace(/\r\n?/g, "\n").trim().split("\n");
	const title = /^#\s+(?:567 Agent\s+v?|v)(\d+\.\d+\.\d+)\s*$/i.exec(lines[0] ?? "");
	if (!title || (version && title[1] !== version.replace(/^v/, ""))) return { body: source };
	lines.shift();
	while (lines[0]?.trim() === "") lines.shift();
	const date = lines[0]?.trim();
	if (
		date &&
		/^\d{4}-\d{2}-\d{2}$/.test(date) &&
		!Number.isNaN(Date.parse(date)) &&
		new Date(date).toISOString().slice(0, 10) === date
	) {
		lines.shift();
		return { body: lines.join("\n").trim(), date };
	}
	return { body: lines.join("\n").trim() };
}
