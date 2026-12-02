import { vettaPluginFederation } from "@vetta-org/plugin-vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [vettaPluginFederation({ name: "agent_antigravity", entry: "./src/index.ts" })],
});
