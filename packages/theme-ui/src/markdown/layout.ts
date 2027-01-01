interface LayoutNode {
	type: string;
	tagName?: string;
	value?: string;
	children?: LayoutNode[];
	properties?: Record<string, unknown>;
}

// Derive cell positions from parsed rows. Whitespace between cells isn't a column.
export function rehypeMarkdownLayout() {
	return (tree: LayoutNode) => {
		function visit(node: LayoutNode, compact: boolean, linked: boolean) {
			if (!node.children) return;
			const inline =
				compact ||
				node.tagName === "td" ||
				node.tagName === "th" ||
				(node.tagName === "p" && node.children.length > 1);
			let column = 0;
			for (const child of node.children) {
				if (child.type === "raw" && /^<br\s*\/?>$/i.test(child.value ?? "")) {
					child.type = "element";
					child.tagName = "br";
					child.children = [];
					child.properties = {};
					delete child.value;
				}
				if (child.type !== "element") continue;
				if (node.tagName === "tr" && (child.tagName === "td" || child.tagName === "th"))
					child.properties = { ...child.properties, dataColumn: column++ };
				if (child.tagName === "img")
					child.properties = { ...child.properties, dataInlineImage: inline, dataLinked: linked };
				else visit(child, inline, linked || child.tagName === "a");
			}
		}
		visit(tree, false, false);
	};
}

export function tableColumn(value: unknown) {
	return typeof value === "number" ? value : undefined;
}
