const AUTHORIZATION_PATTERN = /\b((?:bearer|basic)\s+)[a-z0-9._~+/=-]+/gi;
const URL_USERINFO = /\b((?:https?|wss?|socks5h?):\/\/)[^\s/?#@]+@/gi;
const EMAIL_PATTERN = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;
const JWT_PATTERN = /\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/gi;
const PRIVATE_KEY_BLOCK =
	/-{3,5} ?BEGIN (?:[A-Z0-9 ]{0,48}PRIVATE KEY|OpenVPN Static key V1) ?-{3,5}[\s\S]*?(?:-{3,5} ?END (?:[A-Z0-9 ]{0,48}PRIVATE KEY|OpenVPN Static key V1) ?-{3,5}|$)/gi;
// Treat each dump field independently. A truncated row can end on either key.
const WIREGUARD_CELL = /((?:^|\t) *)[A-Za-z0-9+/]{43}=(?= *(?:\t|\r?$))/gm;
const WIREGUARD_SECRET = /(\b(?:(?:private|pre[_-]?shared)[_-]?key|psk)\s*[=:]\s*)[A-Za-z0-9+/]{43}=/gi;

export function redactKeyMaterial(value: string): string {
	return value
		.replace(PRIVATE_KEY_BLOCK, "[redacted-key]")
		.replace(WIREGUARD_CELL, "$1[redacted-key]")
		.replace(WIREGUARD_SECRET, "$1[redacted]");
}

const SENSITIVE_QUERY_PATTERN =
	/([?&](?:access[_-]?token|api[_-]?key|authorization|refresh[_-]?token|secret|token|password|auth|key|code|sig(?:nature)?|x-(?:amz|goog)-(?:signature|credential|security-token)|key-pair-id|policy)=)[^&#\s"'<>]+/gi;

export function redactSensitiveText(value: string): string {
	return redactKeyMaterial(value)
		.replace(URL_USERINFO, "$1[redacted]@")
		.replace(AUTHORIZATION_PATTERN, "$1[redacted]")
		.replace(JWT_PATTERN, "[redacted-jwt]")
		.replace(SENSITIVE_QUERY_PATTERN, "$1[redacted]")
		.replace(EMAIL_PATTERN, "[redacted-email]");
}

export function redactUrl(value: string | undefined): string | undefined {
	if (!value) return value;
	try {
		const url = new URL(value);
		url.username = "";
		url.password = "";
		url.search = "";
		url.hash = "";
		return url.toString();
	} catch {
		return redactSensitiveText(value.split("?")[0] ?? value);
	}
}
