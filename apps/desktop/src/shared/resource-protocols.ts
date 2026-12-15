/** Only the first scheme is used for new URLs. The second reads existing references. */
export const FILE_SCHEMES = ["agent567-file", "vetta-file"] as const;
export const MEDIA_SCHEMES = ["agent567-media", "vetta-media"] as const;
export const PLUGIN_SCHEMES = ["agent567-plugin", "vetta-plugin"] as const;
export const THEME_SCHEMES = ["agent567-theme", "vetta-theme"] as const;

export const MEDIA_STREAM_URL = `${MEDIA_SCHEMES[0]}://local/stream`;
export const PLUGIN_PROTOCOL_SCHEME = PLUGIN_SCHEMES[0];
export const THEME_PROTOCOL_SCHEME = THEME_SCHEMES[0];

export function isLocalResourceUrl(url: URL, schemes: readonly string[]): boolean {
	return (
		url.host === "local" && !url.username && !url.password && schemes.some((scheme) => url.protocol === `${scheme}:`)
	);
}
