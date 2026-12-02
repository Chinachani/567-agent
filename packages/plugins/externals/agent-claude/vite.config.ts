import { vettaPluginFederation } from "@vetta-org/plugin-vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [vettaPluginFederation({ name: "agent_claude", entry: "./src/index.ts" })],
});
