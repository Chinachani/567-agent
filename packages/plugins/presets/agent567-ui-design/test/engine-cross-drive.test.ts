/**
 * Windows 上引擎在 C:（用户数据目录），设计文件可以在 D:。Vite 会把
 * `import.meta.glob` 的命中路径改写成相对 main.tsx 的路径，跨盘符时拼出
 * `../../../D:/…`，入口直接 500，画布整片空白。frame 表改由 `virtual:vetd-frames`
 * 生成，并且每个 frame 都经由 `@design` 别名导入，不计算跨目录的相对路径。
 */
import { expect, it } from "vitest";
import { ENGINE_FILES } from "../src/engine/engine-files";

it("入口不再对设计目录做 import.meta.glob，frame 表来自静态可解析的虚拟模块", () => {
	const main = ENGINE_FILES["src/main.tsx"];
	expect(main).not.toMatch(/import\.meta\.glob[^(]*\(\s*["'`]@design/);
	expect(main).toContain('from "virtual:vetd-frames"');
});

it("虚拟 frame 索引经由 @design 别名导入，保留 Vite 的 fs 白名单", () => {
	const config = ENGINE_FILES["vite.config.mjs"];
	expect(config).toContain("vetdFrames(),");
	expect(config).toContain("JSON.stringify(`@design/frames/${name}`)");
	expect(config).toContain("fs: { allow: [process.cwd(), designRoot] }");
});

it("新增或删除 frame 时精确失效虚拟模块", () => {
	const config = ENGINE_FILES["vite.config.mjs"];
	expect(config).toContain("getModuleById(framesModuleId)");
	expect(config).not.toContain("getModuleById(mainId)");
});
