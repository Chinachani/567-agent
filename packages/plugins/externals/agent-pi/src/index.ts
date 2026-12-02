import { definePlugin } from "@vetta-org/plugin-sdk";

export default definePlugin({
	activate() {
		// The host owns the Pi adapter. This package only declares the provider.
	},
});
