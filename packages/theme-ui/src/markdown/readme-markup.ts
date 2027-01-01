// A template parses HTML inertly. Only newly constructed, allowlisted HAST nodes
// enter React. The template and all its original attributes stay detached.
type Node = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[] };
const layout = new Set([
	"p",
	"div",
	"span",
	"br",
	"hr",
	"strong",
	"b",
	"em",
	"i",
	"s",
	"del",
	"sub",
	"sup",
	"kbd",
	"code",
	"pre",
	"blockquote",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"ul",
	"ol",
	"li",
	"details",
	"summary",
	"a",
	"img",
	"table",
	"thead",
	"tbody",
	"tr",
	"th",
	"td",
]);
const discard = new Set([
	"script",
	"style",
	"iframe",
	"object",
	"embed",
	"template",
	"svg",
	"math",
	"form",
	"textarea",
	"button",
	"noscript",
	"head",
]);

function webUrl(raw: string | null) {
	if (!raw || !/^https?:\/\//i.test(raw)) return;
	try {
		const url = new URL(raw);
		if (!url.username && !url.password) return url.href;
	} catch {
		return;
	}
}

function sanitize(element: Element, children: Node[]): Node[] {
	const tagName = element.localName;
	if (!layout.has(tagName)) return children;
	const properties: Record<string, unknown> = {};
	const align = element.getAttribute("align")?.toLowerCase();
	if (align && ["left", "right", "center"].includes(align)) properties.style = `text-align: ${align}`;
	if (tagName === "a") {
		const href = webUrl(element.getAttribute("href"));
		if (!href) return children;
		properties.href = href;
	}
	if (tagName === "img") {
		const alt = element.getAttribute("alt") ?? "";
		const src = webUrl(element.getAttribute("src"));
		if (!src) return [{ type: "text", value: alt }];
		properties.src = src;
		properties.alt = alt;
		const width = Number(element.getAttribute("width"));
		if (Number.isInteger(width) && width > 0) properties.width = Math.min(width, 1024);
	}
	if (tagName === "details" && element.hasAttribute("open")) properties.open = true;
	return [{ type: "element", tagName, properties, children }];
}

/** Preserve parsed Markdown between opening/closing HTML fragments (e.g. details). */
export function rehypeReadmeMarkup() {
	return (tree: Node) => {
		if (typeof document === "undefined") return;
		function visit(parent: Node) {
			const children = parent.children;
			if (!children) return;
			for (const child of children) visit(child);
			if (!children.some((child) => child.type === "raw")) return;
			const source = children.map((child) => (child.type === "raw" ? child.value : "")).join("");
			if (source.length > 256_000) return;
			const marker = "md-slot-";
			if (source.includes(marker)) return;
			const template = document.createElement("template");
			template.innerHTML = children
				.map((child, i) => (child.type === "raw" ? child.value : `<!--${marker}${i}-->`))
				.join("");
			function convert(container: ParentNode, depth: number): Node[] {
				if (depth > 48) return [];
				const output: Node[] = [];
				for (const child of Array.from(container.childNodes)) {
					if (child.nodeType === 8 && child.nodeValue?.startsWith(marker)) {
						const original = children?.[Number(child.nodeValue.slice(marker.length))];
						if (original && original.type !== "raw") output.push(original);
					} else if (child.nodeType === 3) {
						output.push({ type: "text", value: child.nodeValue ?? "" });
					} else if (child instanceof Element && !discard.has(child.localName)) {
						output.push(...sanitize(child, convert(child, depth + 1)));
					}
				}
				return output;
			}
			parent.children = convert(template.content, 0);
		}
		visit(tree);
	};
}
