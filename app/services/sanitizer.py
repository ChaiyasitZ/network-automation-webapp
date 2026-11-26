from dataclasses import dataclass
import re


@dataclass
class SanitizationResult:
    sanitized_text: str
    redaction_count: int
    categories_redacted: list[str]


# Ordered patterns covering Cisco IOS & IOS-XE secret constructs
_BLOCK_PATTERNS: list[tuple[str, re.Pattern[str], str]] = [
    (
        "private_key_or_cert",
        re.compile(
            r"-----BEGIN [A-Z0-9 ]+-----.*?-----END [A-Z0-9 ]+-----",
            re.DOTALL,
        ),
        "<REDACTED_PEM_BLOCK>",
    ),
    (
        "cisco_pki_hex_cert",
        re.compile(
            r"(certificate\s+(?:self-signed|ca)?\s*\S+\s*\n)(?:\s+[0-9A-Fa-f ]+\n)+(\s+quit)",
            re.MULTILINE,
        ),
        r"\1  <REDACTED_CERT_HEX>\n\2",
    ),
]

_LINE_PATTERNS: list[tuple[str, re.Pattern[str], str]] = [
    (
        "enable_secret",
        re.compile(r"^(\s*enable\s+(?:algorithm-type\s+\S+\s+)?(?:secret|password)(?:\s+[045789])?\s+)\S+", re.IGNORECASE),
        r"\1<REDACTED>",
    ),
    (
        "local_user_secret",
        re.compile(
            r"^(\s*username\s+\S+(?:.*?\s+)?(?:secret|password)(?:\s+[045789])?\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
    (
        "snmp_community",
        re.compile(r"^(\s*snmp-server\s+community\s+)\S+", re.IGNORECASE),
        r"\1<REDACTED>",
    ),
    (
        "snmp_host_community",
        re.compile(
            r"^(\s*snmp-server\s+host\s+\S+(?:\s+vrf\s+\S+)?(?:\s+traps|\s+informs)?(?:\s+version\s+(?:1|2c|3\s+\S+))?\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
    (
        "aaa_radius_tacacs_key",
        re.compile(
            r"^(\s*(?:tacacs-server|radius-server|server-private\s+\S+).*?\bkey(?:\s+[07])?\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
    (
        "key_string",
        re.compile(r"^(\s*key-string(?:\s+[07])?\s+)\S+", re.IGNORECASE),
        r"\1<REDACTED>",
    ),
    (
        "crypto_psk",
        re.compile(
            r"^(\s*(?:crypto\s+isakmp\s+key|pre-shared-key(?:\s+local|\s+remote)?(?:\s+hex|\s+ascii)?)\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
    (
        "routing_auth_md5",
        re.compile(
            r"^(\s*(?:ip\s+ospf\s+message-digest-key\s+\d+\s+md5|ip\s+ospf\s+authentication-key|neighbor\s+\S+\s+password)(?:\s+[07])?\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
    (
        "line_or_wpa_password",
        re.compile(
            r"^(\s*(?:password|wpa-psk\s+(?:ascii|hex))(?:\s+[07])?\s+)\S+",
            re.IGNORECASE,
        ),
        r"\1<REDACTED>",
    ),
]


def sanitize_cisco_config(raw_text: str) -> SanitizationResult:
    """Strips Cisco passwords, hashes, SNMP communities, AAA keys, and PEM keys before AI processing."""
    if not raw_text:
        return SanitizationResult(sanitized_text="", redaction_count=0, categories_redacted=[])

    text = raw_text
    total_redactions = 0
    categories: set[str] = set()

    for category, pattern, replacement in _BLOCK_PATTERNS:
        text, count = pattern.subn(replacement, text)
        if count > 0:
            total_redactions += count
            categories.add(category)

    sanitized_lines: list[str] = []
    for line in text.splitlines():
        updated_line = line
        for category, pattern, replacement in _LINE_PATTERNS:
            updated_line, count = pattern.subn(replacement, updated_line)
            if count > 0:
                total_redactions += count
                categories.add(category)
        sanitized_lines.append(updated_line)

    return SanitizationResult(
        sanitized_text="\n".join(sanitized_lines),
        redaction_count=total_redactions,
        categories_redacted=sorted(categories),
    )
