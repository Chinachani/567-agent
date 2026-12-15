// 生成 DMG 背景图 build/background.png (660×440) 和 build/background@2x.png (1320×880)。
//
// 思路：写一段 SVG → qlmanage 渲染成 PNG → sips 裁剪/缩放，全部用 macOS 自带工具，
// 不引入 sharp/canvas 类原生依赖。仅在 macOS host 上有效（与 mac 打包前提一致）。
//
// qlmanage 渲染 SVG 时会强制输出正方形（-s N 给出 N×N），所以这里把 SVG 外框
// 设成 1320×1320、viewBox 设成 0 0 1320 880、preserveAspectRatio="xMidYMid meet"，
// 让 1320×880 的设计稿垂直居中渲染到 1320×1320 PNG（顶/底各 220px 留白），
// 再用 sips -c 880 1320 把中间 1320×880 内容带裁出来作为 @2x；最后 sips -z 缩到 @1x。

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The DMG window uses 1x coordinates. Draw the background at twice these positions.
const ICON_Y = 200;

function iconPositions(twoIcons) {
	return twoIcons ? [180, 480] : [100, 330, 560];
}

export function dmgContents(twoIcons, buildDir) {
	const [app, applications, repair] = iconPositions(twoIcons);
	const contents = [
		{ x: app, y: ICON_Y, type: "file" },
		{ x: applications, y: ICON_Y, type: "link", path: "/Applications" },
	];
	if (!twoIcons) contents.push({ x: repair, y: ICON_Y, type: "file", path: join(buildDir, "修复已损坏.app") });
	return contents;
}

// 配色：warm off-white 背景 + 暖灰文字，贴合 Apple 自家 DMG 的极简调性。
const COLORS = {
	bg: "#fafaf9",
	text: "#292524",
	subtle: "#78716c",
	arrow: "#a8a29e",
};

function arrow(fromX, toX, y) {
	const headSize = 14;
	const shaftEnd = toX - headSize;
	return `
		<line x1="${fromX}" y1="${y}" x2="${shaftEnd}" y2="${y}" stroke="${COLORS.arrow}" stroke-width="3" stroke-linecap="round"/>
		<polygon points="${toX},${y} ${shaftEnd},${y - headSize / 2} ${shaftEnd},${y + headSize / 2}" fill="${COLORS.arrow}"/>
	`;
}

export function dmgBackgroundSvg(twoIcons) {
	const positions = iconPositions(twoIcons);
	const gap = 110;
	const arrows = positions.slice(1)
		.map((x, index) => arrow(positions[index] * 2 + gap, x * 2 - gap, ICON_Y * 2))
		.join("");

	const repairHint = twoIcons
		? ""
		: `<text x="660" y="744" font-family="-apple-system, Helvetica Neue, Helvetica" font-size="20" fill="${COLORS.subtle}" text-anchor="middle">
		若提示「已损坏」，请右键点击「修复已损坏」选「打开」
	</text>`;

	return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1320" height="1320" viewBox="0 0 1320 880" preserveAspectRatio="xMidYMid meet">
	<rect width="1320" height="880" fill="${COLORS.bg}"/>
	${arrows}
	<text x="660" y="700" font-family="-apple-system, Helvetica Neue, Helvetica" font-size="26" fill="${COLORS.text}" text-anchor="middle">
		拖动 567 Agent 到 Applications 完成安装
	</text>
	${repairHint}
</svg>
`;
}

export function generateDmgBackground(buildDir, twoIcons) {
	if (process.platform !== "darwin") {
		throw new Error(`generate-dmg-background: requires darwin host (current: ${process.platform})`);
	}
	mkdirSync(buildDir, { recursive: true });
	const stageDir = mkdtempSync(join(tmpdir(), "567-agent-dmg-bg-"));
	try {
		const svgPath = join(stageDir, "background.svg");
		writeFileSync(svgPath, dmgBackgroundSvg(twoIcons));
		const squarePng = join(stageDir, "background.svg.png");
		const bg2xPath = join(buildDir, "background@2x.png");
		const bgPath = join(buildDir, "background.png");
		execFileSync("/usr/bin/qlmanage", ["-t", "-s", "1320", "-o", stageDir, svgPath], { stdio: "ignore" });
		execFileSync("/usr/bin/sips", ["-c", "880", "1320", squarePng, "--out", bg2xPath], { stdio: "ignore" });
		execFileSync("/usr/bin/sips", ["-z", "440", "660", bg2xPath, "--out", bgPath], { stdio: "ignore" });
		console.log(`[generate-dmg-background] wrote ${bgPath} and ${bg2xPath}`);
	} finally {
		rmSync(stageDir, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	generateDmgBackground(join(import.meta.dirname, "..", "build"), process.argv.includes("--two-icons"));
}
