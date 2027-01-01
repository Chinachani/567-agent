package org.agent567.android.diagnostics

private val urlUserInfo = Regex("""(?i)\b((?:https?|wss?|socks5h?)://)[^\s/?#@]+@""")
private val privateKeyBlock = Regex(
    """(?is)-{3,5} ?BEGIN (?:[A-Z0-9 ]{0,48}PRIVATE KEY|OpenVPN Static key V1) ?-{3,5}.*?(?:-{3,5} ?END (?:[A-Z0-9 ]{0,48}PRIVATE KEY|OpenVPN Static key V1) ?-{3,5}|\z)""",
)
private val vpnCell = Regex("""(?m)((?:^|\t) *)[A-Za-z0-9+/]{43}=(?= *(?:\t|\r?$))""")
private val authorization = Regex("""(?i)\b((?:bearer|basic)\s+)[a-z0-9._~+/=-]+""")
private val sensitiveHeader = Regex("""(?im)^(\s*(?:proxy-authorization|authorization|cookie|set-cookie)\s*:\s*)[^\r\n]*""")
private val sensitiveField = Regex(
    """(?i)(\b(?:authorization|cookie|set-cookie|access[_-]?token|refresh[_-]?token|password|secret|api[_-]?key|(?:private|pre[_-]?shared)[_-]?key|psk|sig(?:nature)?|x-(?:amz|goog)-(?:signature|credential|security-token))["']?\s*[=:]\s*)(?:"(?:[^"\\\r\n]++|\\.)*+"?|'(?:[^'\\\r\n]++|\\.)*+'?|[^\s,;&<>"']+)""",
)
private val sensitiveQuery = Regex("""(?i)([?&](?:token|key|secret|password|auth|code|key-pair-id|policy)=)[^&\s#"'<>]+""")

internal fun redactDiagnosticText(input: String): String = input
    .replace(privateKeyBlock, "[REDACTED]")
    .replace(vpnCell, "$1[REDACTED]")
    .replace(urlUserInfo, "$1[REDACTED]@")
    .replace(sensitiveHeader, "$1[REDACTED]")
    .replace(authorization, "$1[REDACTED]")
    .replace(sensitiveField, "$1[REDACTED]")
    .replace(sensitiveQuery, "$1[REDACTED]")
