import difflib
import ipaddress
import json
import re
from typing import Any
from jinja2 import StrictUndefined, TemplateError
from jinja2.sandbox import SandboxedEnvironment

_CISCO_INTERFACE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9/\-\.:]{1,60}$")
_SAFE_SINGLE_LINE_RE = re.compile(r"^[^\r\n\x00;`]+$")

# Destructive Cisco commands strictly blocked from automated push
HARD_BLOCKED_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^\s*write\s+erase\b", re.IGNORECASE), "Destructive command 'write erase' is prohibited."),
    (re.compile(r"^\s*erase\s+(?:startup-config|nvram:|flash:|bootflash:)", re.IGNORECASE), "NVRAM/Flash erase command is prohibited."),
    (re.compile(r"^\s*delete\s+(?:/force\s+|/recursive\s+)*(?:flash:|bootflash:|nvram:)?vlan\.dat\b", re.IGNORECASE), "Deleting vlan.dat is prohibited."),
    (re.compile(r"^\s*format\s+(?:flash:|bootflash:|disk0:)", re.IGNORECASE), "Filesystem format command is prohibited."),
    (re.compile(r"^\s*reload\b", re.IGNORECASE), "Direct device reload via config push is prohibited."),
    (re.compile(r"^\s*config-register\s+0x2142\b", re.IGNORECASE), "Bypassing startup-config via 0x2142 is prohibited."),
]

_JINJA_ENV = SandboxedEnvironment(
    undefined=StrictUndefined,
    trim_blocks=True,
    lstrip_blocks=True,
    autoescape=False,
)


def parse_variables_schema(schema_json: str) -> list[dict[str, Any]]:
    if not schema_json or not schema_json.strip():
        return []
    try:
        parsed = json.loads(schema_json)
        return parsed if isinstance(parsed, list) else []
    except json.JSONDecodeError:
        return []


def validate_and_coerce_variables(
    schema: list[dict[str, Any]],
    submitted: dict[str, Any],
) -> dict[str, Any]:
    """Validates template variables against type rules and prevents CLI newline/command injection."""
    clean: dict[str, Any] = {}

    for field in schema:
        name = str(field.get("name", "")).strip()
        if not name:
            continue
        label = field.get("label") or name
        var_type = field.get("type", "string")
        required = bool(field.get("required", True))
        default_val = field.get("default", "")

        raw_val = submitted.get(name, default_val)
        val_str = "" if raw_val is None else str(raw_val).strip()

        if not val_str:
            if required:
                raise ValueError(f"Required variable '{label}' ({name}) is missing.")
            clean[name] = ""
            continue

        if not _SAFE_SINGLE_LINE_RE.match(val_str):
            raise ValueError(f"Variable '{label}' contains illegal control characters, newlines, or semicolons.")

        if var_type == "vlan_id":
            if not val_str.isdigit() or not (1 <= int(val_str) <= 4094):
                raise ValueError(f"Variable '{label}' must be a valid VLAN ID (1-4094).")
            clean[name] = int(val_str)
        elif var_type == "int":
            try:
                clean[name] = int(val_str)
            except ValueError as exc:
                raise ValueError(f"Variable '{label}' must be an integer.") from exc
        elif var_type == "ipv4":
            try:
                ipaddress.IPv4Address(val_str)
                clean[name] = val_str
            except ValueError as exc:
                raise ValueError(f"Variable '{label}' must be a valid IPv4 address.") from exc
        elif var_type == "cidr":
            try:
                ipaddress.IPv4Network(val_str, strict=False)
                clean[name] = val_str
            except ValueError as exc:
                raise ValueError(f"Variable '{label}' must be a valid IPv4 CIDR prefix.") from exc
        elif var_type == "interface":
            if not _CISCO_INTERFACE_RE.match(val_str):
                raise ValueError(f"Variable '{label}' is not a valid Cisco interface identifier.")
            clean[name] = val_str
        else:
            regex_rule = field.get("regex")
            if regex_rule and not re.match(regex_rule, val_str):
                raise ValueError(f"Variable '{label}' failed format validation ({regex_rule}).")
            clean[name] = val_str

    # Also allow extra ad-hoc variables if single-line safe
    for key, val in submitted.items():
        if key not in clean and re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            val_str = str(val).strip()
            if val_str and not _SAFE_SINGLE_LINE_RE.match(val_str):
                raise ValueError(f"Variable '{key}' contains unsafe characters.")
            clean[key] = val_str

    return clean


def render_cisco_template(jinja2_body: str, variables: dict[str, Any]) -> str:
    try:
        tmpl = _JINJA_ENV.from_string(jinja2_body)
        rendered = tmpl.render(**variables)
    except TemplateError as exc:
        raise ValueError(f"Jinja2 template rendering error: {exc}") from exc

    lines = [line.rstrip() for line in rendered.splitlines() if line.strip()]
    candidate = "\n".join(lines)
    validate_candidate_commands(candidate)
    return candidate


def validate_candidate_commands(candidate_commands: str) -> list[str]:
    """Ensures candidate Cisco CLI commands contain no prohibited destructive directives."""
    lines = [line.rstrip() for line in candidate_commands.splitlines() if line.strip() and not line.strip().startswith("!")]
    if not lines:
        raise ValueError("Candidate configuration is empty.")

    for line in lines:
        for pattern, reason in HARD_BLOCKED_PATTERNS:
            if pattern.search(line):
                raise ValueError(f"Blocked unsafe command '{line.strip()}': {reason}")
    return lines


def simulate_cisco_config_merge(running_config: str, candidate_commands: str) -> str:
    """Applies hierarchical Cisco IOS/IOS-XE config delta onto a running-config snapshot for realistic diffing."""
    base_lines = running_config.splitlines() if running_config else ["!", "hostname Switch", "!", "end"]
    # Remove trailing 'end' temporarily
    while base_lines and base_lines[-1].strip().lower() == "end":
        base_lines.pop()

    sections: list[list[str]] = []
    current_block: list[str] = []
    for line in base_lines:
        if line and not line.startswith(" ") and current_block:
            sections.append(current_block)
            current_block = [line]
        else:
            current_block.append(line)
    if current_block:
        sections.append(current_block)

    active_header: str | None = None
    INDENTED_HEADERS = ("interface ", "router ", "vlan ", "line ", "ip access-list ", "vrf definition ", "ip vrf ")

    for raw_cmd in candidate_commands.splitlines():
        stripped = raw_cmd.strip()
        if not stripped or stripped == "!" or stripped.lower() in ("configure terminal", "conf t", "end"):
            continue
        if stripped.lower() == "exit":
            active_header = None
            continue

        lower_cmd = stripped.lower()
        is_section_starter = any(lower_cmd.startswith(prefix) for prefix in INDENTED_HEADERS) and not raw_cmd.startswith(" ")

        if is_section_starter:
            active_header = stripped
            # Find or create section
            existing = next((sec for sec in sections if sec and sec[0].strip().lower() == active_header.lower()), None)
            if existing is None:
                sections.append([active_header])
            continue

        if active_header is not None:
            target_sec = next((sec for sec in sections if sec and sec[0].strip().lower() == active_header.lower()), None)
            if target_sec is None:
                target_sec = [active_header]
                sections.append(target_sec)
            sub_cmd = f" {stripped}"
            if lower_cmd.startswith("no "):
                negated_target = stripped[3:].strip().lower()
                target_sec[:] = [
                    ln for i, ln in enumerate(target_sec)
                    if i == 0 or not ln.strip().lower().startswith(negated_target)
                ]
                if negated_target == "shutdown":
                    # Remove ' shutdown' if present
                    target_sec[:] = [ln for i, ln in enumerate(target_sec) if i == 0 or ln.strip().lower() != "shutdown"]
            elif lower_cmd == "shutdown":
                if not any(ln.strip().lower() == "shutdown" for ln in target_sec[1:]):
                    target_sec.append(" shutdown")
            elif lower_cmd.startswith("switchport trunk allowed vlan add "):
                added = stripped.split("add", 1)[1].strip()
                replaced = False
                for idx in range(1, len(target_sec)):
                    if target_sec[idx].strip().lower().startswith("switchport trunk allowed vlan "):
                        curr = target_sec[idx].strip().split("vlan", 1)[1].strip()
                        vlans = sorted(
                            set(v.strip() for v in f"{curr},{added}".split(",") if v.strip()),
                            key=lambda x: int(x.split("-")[0]) if x.split("-")[0].isdigit() else 9999,
                        )
                        target_sec[idx] = f" switchport trunk allowed vlan {','.join(vlans)}"
                        replaced = True
                        break
                if not replaced:
                    target_sec.append(f" switchport trunk allowed vlan {added}")
            else:
                # Replace matching single-key directive (e.g. description, ip address, switchport access vlan, switchport trunk allowed vlan)
                key_tokens = lower_cmd.split()
                replace_prefix = None
                if lower_cmd.startswith(("description ", "ip address ", "switchport mode ", "switchport access vlan ", "switchport trunk allowed vlan ", "name ")):
                    for prefix in ("description ", "ip address ", "switchport mode ", "switchport access vlan ", "switchport trunk allowed vlan ", "name "):
                        if lower_cmd.startswith(prefix):
                            replace_prefix = prefix
                            break
                if replace_prefix:
                    found = False
                    for idx in range(1, len(target_sec)):
                        if target_sec[idx].strip().lower().startswith(replace_prefix):
                            target_sec[idx] = sub_cmd
                            found = True
                            break
                    if not found:
                        target_sec.append(sub_cmd)
                elif sub_cmd not in target_sec:
                    target_sec.append(sub_cmd)
        else:
            # Global configuration command
            if lower_cmd.startswith("no "):
                negated_global = stripped[3:].strip().lower()
                sections = [sec for sec in sections if not (sec and sec[0].strip().lower().startswith(negated_global))]
            elif lower_cmd.startswith("hostname "):
                replaced = False
                for sec in sections:
                    if sec and sec[0].strip().lower().startswith("hostname "):
                        sec[0] = stripped
                        replaced = True
                        break
                if not replaced:
                    sections.insert(0, [stripped])
            else:
                if not any(sec and sec[0].strip() == stripped for sec in sections):
                    sections.append([stripped])

    merged_lines: list[str] = []
    for sec in sections:
        merged_lines.extend(sec)
    merged_lines.append("end")
    return "\n".join(merged_lines)


def compute_config_diff(running_config: str, candidate_commands: str, device_name: str = "device") -> str:
    projected = simulate_cisco_config_merge(running_config, candidate_commands)
    diff_lines = list(
        difflib.unified_diff(
            running_config.splitlines(),
            projected.splitlines(),
            fromfile=f"{device_name}:running-config",
            tofile=f"{device_name}:candidate-config",
            lineterm="",
            n=2,
        )
    )
    if not diff_lines:
        return "--- No effective difference detected against current running-config ---"
    return "\n".join(diff_lines)
