/** Only built-in presets participate. Third-party ids and grants must remain exact. */
export const previousSystemPluginIds = new Map([
	["agent567-actions", "vetta-actions"],
	["agent567-ui-design", "vetta-ui-design"],
	["cowart-agent567", "cowart-vetta"],
]);

export const retiredSystemPluginIds = new Set(previousSystemPluginIds.values());
