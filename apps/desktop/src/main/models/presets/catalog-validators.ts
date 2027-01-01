export interface CatalogValidators {
	etag?: string;
	lastModified?: string;
}

export function conditionalHeaders(cached?: CatalogValidators): Record<string, string> {
	const headers: Record<string, string> = {};
	if (typeof cached?.etag === "string" && /^(W\/)?"[^"\r\n]*"$/.test(cached.etag)) {
		headers["If-None-Match"] = cached.etag;
	}
	if (typeof cached?.lastModified === "string" && Number.isFinite(Date.parse(cached.lastModified))) {
		headers["If-Modified-Since"] = new Date(cached.lastModified).toUTCString();
	}
	return headers;
}

/** A 304 may omit the validators it confirms. A fresh response replaces both. */
export function readValidators(response: Response, cached?: CatalogValidators): CatalogValidators {
	const previous = response.status === 304 ? cached : undefined;
	const etag = response.headers?.get("etag") || previous?.etag;
	const lastModified = response.headers?.get("last-modified") || previous?.lastModified;
	return { ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) };
}
