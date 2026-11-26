import json
import re
from typing import Literal, Optional
from pydantic import BaseModel, Field

from app.core.config import settings
from app.services.sanitizer import sanitize_cisco_config


class TemplateVariableSpec(BaseModel):
    name: str = Field(description="Snake_case Jinja2 variable name.")
    label: str = Field(description="Human-readable English field label.")
    type: Literal["string", "int", "vlan_id", "ipv4", "cidr", "interface"] = Field(
        default="string",
        description="Validation type for the variable.",
    )
    default: str = Field(default="", description="Example or default value.")
    required: bool = Field(default=True, description="Whether variable is mandatory.")


class GeneratedCiscoConfig(BaseModel):
    cli_commands: str = Field(description="Clean Cisco IOS/IOS-XE configuration commands ready for preview.")
    jinja2_template: str = Field(description="Reusable parameterized Jinja2 template version of the configuration.")
    variables: list[TemplateVariableSpec] = Field(description="Variables extracted for the Jinja2 template.")
    explanation: str = Field(description="Concise English technical summary of what these Cisco commands configure.")
    verification_commands: list[str] = Field(description="Read-only Cisco 'show' commands recommended for post-checks.")
    rollback_notes: str = Field(description="How to safely undo or verify rollback on Cisco IOS/IOS-XE.")
    engine_source: str = Field(default="gemini_api", description="Engine that generated this draft.")


class RiskFinding(BaseModel):
    severity: Literal["info", "low", "medium", "high", "critical"] = Field(description="Severity of the finding.")
    category: str = Field(description="Risk domain, e.g., Trunk VLAN Overwrite, Management Lockout, Syntax, Routing.")
    line_reference: str = Field(default="", description="Specific Cisco CLI command that triggered the finding.")
    message: str = Field(description="Clear English description of the issue.")
    remediation: str = Field(description="Recommended Cisco CLI correction.")


class CiscoConfigAuditResult(BaseModel):
    risk_level: Literal["low", "medium", "high", "critical"] = Field(description="Overall risk rating.")
    lockout_risk: bool = Field(description="True if change risks dropping SSH, VTY, or management connectivity.")
    syntax_valid: bool = Field(description="False if obvious Cisco IOS/IOS-XE CLI syntax or mask errors exist.")
    summary: str = Field(description="Concise executive summary of the pre-push audit.")
    findings: list[RiskFinding] = Field(default_factory=list, description="Detailed risk and syntax findings.")
    recommended_checks: list[str] = Field(default_factory=list, description="Suggested Cisco post-check commands.")
    sanitized_redactions: int = Field(default=0, description="Count of secrets redacted prior to AI inspection.")
    redacted_categories: list[str] = Field(default_factory=list, description="Types of secrets redacted.")
    engine_source: str = Field(default="local_guardrails", description="local_guardrails or local_guardrails+gemini")


class OutputExplanationResult(BaseModel):
    health_status: Literal["healthy", "warning", "critical"] = Field(description="Overall operational state.")
    summary: str = Field(description="Plain-English explanation of the Cisco show/check output.")
    key_observations: list[str] = Field(default_factory=list, description="Key operational facts extracted.")
    root_cause: str = Field(default="", description="Probable root cause if anomalies are present.")
    recommended_actions: list[str] = Field(default_factory=list, description="Safe next diagnostic or remediation steps.")
    engine_source: str = Field(default="gemini_api")


_SEVERITY_RANK = {"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}


def run_static_cisco_audit(
    candidate_commands: str,
    *,
    mgmt_interface: str = "",
    running_config: str = "",
) -> CiscoConfigAuditResult:
    """Deterministic local Cisco IOS/IOS-XE safety analyzer. Always runs even offline."""
    findings: list[RiskFinding] = []
    lockout_risk = False
    syntax_valid = True

    active_section = ""
    mgmt_if_lower = mgmt_interface.strip().lower()

    # Check uplink interfaces from running_config descriptions
    uplink_interfaces: set[str] = set()
    if running_config:
        for blk in re.split(r"(?=^interface\s+)", running_config, flags=re.MULTILINE):
            m = re.match(r"^interface\s+(\S+)", blk.strip())
            if m and re.search(r"uplink|core|trunk|mgmt|management", blk, re.IGNORECASE):
                uplink_interfaces.add(m.group(1).lower())

    for raw_line in candidate_commands.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("!"):
            continue
        lower = line.lower()

        if lower.startswith(("interface ", "router ", "line ", "vlan ", "ip access-list ")):
            active_section = line

        # 1. Classic Cisco trunk VLAN overwrite disaster (missing 'add'/'remove'/'all'/'except'/'none')
        trunk_match = re.match(r"^switchport\s+trunk\s+allowed\s+vlan\s+(.+)$", lower)
        if trunk_match:
            arg = trunk_match.group(1).strip()
            if not arg.startswith(("add ", "remove ", "except ", "all", "none")):
                findings.append(
                    RiskFinding(
                        severity="critical",
                        category="Trunk VLAN Overwrite",
                        line_reference=line,
                        message=(
                            "Command overwrites the entire allowed VLAN list on this trunk port instead of appending, "
                            "which can drop existing production/management VLANs across downstream switches."
                        ),
                        remediation=f"switchport trunk allowed vlan add {arg}",
                    )
                )
                lockout_risk = True

        # 2. Shutdown on management or uplink interface
        if lower == "shutdown" and active_section.lower().startswith("interface "):
            if_name = active_section.split(None, 1)[1].strip().lower()
            if (mgmt_if_lower and if_name == mgmt_if_lower) or if_name in uplink_interfaces:
                findings.append(
                    RiskFinding(
                        severity="critical",
                        category="Management / Uplink Lockout",
                        line_reference=f"{active_section} -> shutdown",
                        message=(
                            f"Interface '{active_section.split(None, 1)[1]}' is marked as a management or uplink port. "
                            "Shutting it down will sever SSH reachability to the device."
                        ),
                        remediation="Remove 'shutdown' or verify out-of-band console access + revert timer before proceeding.",
                    )
                )
                lockout_risk = True
            else:
                findings.append(
                    RiskFinding(
                        severity="medium",
                        category="Interface Admin Down",
                        line_reference=f"{active_section} -> shutdown",
                        message=f"Administratively disables {active_section}. Confirm connected host impact.",
                        remediation=f"no shutdown (under {active_section})",
                    )
                )

        # 3. VTY line lockout hazards
        if active_section.lower().startswith("line vty"):
            if lower.startswith("transport input none"):
                findings.append(
                    RiskFinding(
                        severity="critical",
                        category="VTY SSH Lockout",
                        line_reference=line,
                        message="Disables all remote VTY protocols (SSH/Telnet), locking out remote automation.",
                        remediation="transport input ssh",
                    )
                )
                lockout_risk = True
            elif lower.startswith("transport input telnet"):
                findings.append(
                    RiskFinding(
                        severity="high",
                        category="Insecure Management Transport",
                        line_reference=line,
                        message="Enables unencrypted Telnet-only on VTY lines and disables SSH.",
                        remediation="transport input ssh",
                    )
                )
            elif lower.startswith("access-class "):
                findings.append(
                    RiskFinding(
                        severity="high",
                        category="VTY ACL Lockout Risk",
                        line_reference=line,
                        message="Modifies VTY access-class ACL. Ensure the automation server IP is explicitly permitted.",
                        remediation="Verify ACL entries with 'show ip access-lists' and arm Cisco Revert Timer.",
                    )
                )
                lockout_risk = True

        # 4. OSPF network statement using subnet mask instead of wildcard mask
        if active_section.lower().startswith("router ospf") and lower.startswith("network "):
            parts = lower.split()
            if len(parts) >= 4 and parts[2].startswith("255."):
                octets = parts[2].split(".")
                wildcard = ".".join(str(255 - int(o)) for o in octets if o.isdigit()) if len(octets) == 4 else "0.0.0.255"
                findings.append(
                    RiskFinding(
                        severity="high",
                        category="Cisco OSPF Wildcard Mask Error",
                        line_reference=line,
                        message="Cisco IOS OSPF 'network' statement expects an inverse wildcard mask (e.g., 0.0.0.255), not a subnet mask.",
                        remediation=f"network {parts[1]} {wildcard} {' '.join(parts[3:])}",
                    )
                )
                syntax_valid = False

        # 5. Global routing / STP hazards
        if lower == "no ip routing":
            findings.append(
                RiskFinding(
                    severity="critical",
                    category="Layer 3 Outage",
                    line_reference=line,
                    message="Disables IPv4 routing globally across the router/L3 switch.",
                    remediation="ip routing",
                )
            )
            lockout_risk = True

        if lower.startswith("spanning-tree vlan ") and "priority 0" in lower:
            findings.append(
                RiskFinding(
                    severity="medium",
                    category="Spanning-Tree Root Shift",
                    line_reference=line,
                    message="Setting STP priority to 0 forces root bridge election and may trigger topology recalculation.",
                    remediation="Use 'spanning-tree vlan <id> root primary' or priority 4096 on intended core switch only.",
                )
            )

        if re.match(r"^(?:enable\s+password|username\s+\S+\s+password)\s+[^7]", lower):
            findings.append(
                RiskFinding(
                    severity="medium",
                    category="Cleartext Credential",
                    line_reference=line.split()[0] + " ...",
                    message="Uses weak/cleartext 'password' instead of Type 8/9 'secret' hashing on Cisco IOS.",
                    remediation="Use 'enable secret' or 'username <name> privilege 15 secret <password>'.",
                )
            )

    max_sev = "low"
    for f in findings:
        if _SEVERITY_RANK[f.severity] > _SEVERITY_RANK[max_sev]:
            max_sev = f.severity

    summary = (
        f"Static Cisco guardrails detected {len(findings)} finding(s) (highest severity: {max_sev.upper()})."
        if findings
        else "No dangerous Cisco CLI anti-patterns, lockout triggers, or mask inversions detected by static guardrails."
    )

    return CiscoConfigAuditResult(
        risk_level=max_sev,  # type: ignore[arg-type]
        lockout_risk=lockout_risk,
        syntax_valid=syntax_valid,
        summary=summary,
        findings=findings,
        recommended_checks=["show ip interface brief", "show interfaces trunk", "show ip ospf neighbor"],
        engine_source="local_guardrails",
    )


class CiscoGeminiAssistant:
    """Integrates Gemini Interactions API (google-genai) with Cisco Config Sanitizer & static guardrails."""

    def _get_client(self, api_key_override: Optional[str] = None):
        api_key = (api_key_override or settings.gemini_api_key or "").strip()
        if not api_key:
            return None
        try:
            from google import genai  # type: ignore
            return genai.Client(api_key=api_key)
        except Exception:
            return None

    def is_gemini_configured(self) -> tuple[bool, str]:
        if not settings.gemini_api_key.strip():
            return False, "GEMINI_API_KEY not set (running in Local Cisco Guardrails + Template Assist mode)"
        try:
            import google.genai  # noqa: F401
            return True, f"Connected ({settings.gemini_model}, store={settings.gemini_store_interactions})"
        except ImportError:
            return False, "google-genai package not installed (pip install -U google-genai)"

    def generate_cisco_config(
        self,
        *,
        intent: str,
        platform: str = "cisco_xe",
        hardware_model: str = "Catalyst 9300",
        ios_version: str = "17.9.4a",
        existing_context: str = "",
    ) -> GeneratedCiscoConfig:
        sanitized_ctx = sanitize_cisco_config(existing_context)
        client = self._get_client()

        if client is not None:
            system_instruction = (
                "You are a CCIE-level Senior Cisco Network Automation Engineer. "
                "Generate safe, production-grade Cisco IOS / IOS-XE configuration commands and a reusable Jinja2 template. "
                "CRITICAL RULES:\n"
                "1. Match exact syntax for the specified Cisco platform, hardware model, and IOS version.\n"
                "2. On trunk ports, ALWAYS use 'switchport trunk allowed vlan add <vlan>' unless explicitly asked to replace all VLANs.\n"
                "3. Never output destructive commands (write erase, reload, delete vlan.dat).\n"
                "4. Output ONLY valid JSON matching the requested schema."
            )
            user_prompt = (
                f"Target Platform: {platform}\n"
                f"Hardware Model: {hardware_model}\n"
                f"IOS Version: {ios_version}\n"
                f"Operator Request: {intent}\n"
            )
            if sanitized_ctx.sanitized_text:
                user_prompt += f"\nSanitized Device Context:\n{sanitized_ctx.sanitized_text[:6000]}\n"

            try:
                interaction = client.interactions.create(
                    model=settings.gemini_model,
                    input=user_prompt,
                    system_instruction=system_instruction,
                    store=settings.gemini_store_interactions,
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": GeneratedCiscoConfig.model_json_schema(),
                    },
                )
                parsed = GeneratedCiscoConfig.model_validate_json(interaction.output_text)
                parsed.engine_source = f"gemini ({settings.gemini_model})"
                return parsed
            except Exception as exc:
                fallback = self._offline_config_draft(intent, platform, hardware_model)
                fallback.engine_source = f"offline_fallback (Gemini error: {type(exc).__name__})"
                return fallback

        return self._offline_config_draft(intent, platform, hardware_model)

    def audit_cisco_config(
        self,
        *,
        candidate_commands: str,
        running_config: str = "",
        platform: str = "cisco_xe",
        hardware_model: str = "Catalyst 9300",
        mgmt_interface: str = "",
    ) -> CiscoConfigAuditResult:
        san_cand = sanitize_cisco_config(candidate_commands)
        san_run = sanitize_cisco_config(running_config)
        total_redactions = san_cand.redaction_count + san_run.redaction_count
        redacted_cats = sorted(set(san_cand.categories_redacted + san_run.categories_redacted))

        static_audit = run_static_cisco_audit(
            san_cand.sanitized_text,
            mgmt_interface=mgmt_interface,
            running_config=san_run.sanitized_text,
        )
        static_audit.sanitized_redactions = total_redactions
        static_audit.redacted_categories = redacted_cats

        client = self._get_client()
        if client is None:
            return static_audit

        system_instruction = (
            "You are a Principal Cisco Network Reliability & Security Auditor. "
            "Inspect the proposed Cisco CLI candidate configuration against the sanitized running-config. "
            "Check for: trunk allowed VLAN overwrite (missing 'add'), SSH/VTY/management interface lockout, "
            "OSPF/ACL wildcard vs subnet mask mistakes, wrong sub-mode commands, STP root bridges, and security weaknesses. "
            "Return strict JSON matching the schema."
        )
        prompt = (
            f"Platform: {platform} ({hardware_model})\n"
            f"Management Interface: {mgmt_interface or 'unspecified'}\n\n"
            f"--- CANDIDATE CISCO CLI ---\n{san_cand.sanitized_text}\n\n"
            f"--- SANITIZED RUNNING-CONFIG EXCERPT ---\n{san_run.sanitized_text[:8000]}"
        )

        try:
            interaction = client.interactions.create(
                model=settings.gemini_model,
                input=prompt,
                system_instruction=system_instruction,
                store=settings.gemini_store_interactions,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": CiscoConfigAuditResult.model_json_schema(),
                },
            )
            ai_audit = CiscoConfigAuditResult.model_validate_json(interaction.output_text)
            # Merge static deterministic findings so critical Cisco safety rules can never be missed
            existing_msgs = {f.line_reference.lower() + ":" + f.category.lower() for f in ai_audit.findings}
            merged_findings = list(static_audit.findings)
            for f in ai_audit.findings:
                sig = f.line_reference.lower() + ":" + f.category.lower()
                if sig not in existing_msgs or f not in merged_findings:
                    merged_findings.append(f)

            final_risk = (
                static_audit.risk_level
                if _SEVERITY_RANK[static_audit.risk_level] > _SEVERITY_RANK[ai_audit.risk_level]
                else ai_audit.risk_level
            )
            return CiscoConfigAuditResult(
                risk_level=final_risk,
                lockout_risk=static_audit.lockout_risk or ai_audit.lockout_risk,
                syntax_valid=static_audit.syntax_valid and ai_audit.syntax_valid,
                summary=ai_audit.summary,
                findings=merged_findings,
                recommended_checks=list(dict.fromkeys(static_audit.recommended_checks + ai_audit.recommended_checks)),
                sanitized_redactions=total_redactions,
                redacted_categories=redacted_cats,
                engine_source=f"local_guardrails + gemini ({settings.gemini_model})",
            )
        except Exception:
            return static_audit

    def explain_cisco_output(
        self,
        *,
        command: str,
        output_text: str,
        platform: str = "cisco_xe",
    ) -> OutputExplanationResult:
        san = sanitize_cisco_config(output_text)
        client = self._get_client()
        if client is not None:
            try:
                interaction = client.interactions.create(
                    model=settings.gemini_model,
                    input=f"Platform: {platform}\nCommand: {command}\n\nSanitized Output:\n{san.sanitized_text[:8000]}",
                    system_instruction=(
                        "You are a Cisco TAC Escalation Engineer. Summarize the Cisco CLI output clearly in English, "
                        "highlight down interfaces, flapping/stuck OSPF/BGP states, VLAN mismatches, or packet loss, "
                        "and recommend safe read-only next checks."
                    ),
                    store=settings.gemini_store_interactions,
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": OutputExplanationResult.model_json_schema(),
                    },
                )
                res = OutputExplanationResult.model_validate_json(interaction.output_text)
                res.engine_source = f"gemini ({settings.gemini_model})"
                return res
            except Exception:
                pass

        # Clean heuristic analyzer when offline / no API key
        lower = san.sanitized_text.lower()
        observations: list[str] = []
        status: Literal["healthy", "warning", "critical"] = "healthy"
        root_cause = ""
        actions = ["Run 'show logging | tail 25' to inspect recent syslog events."]

        if "success rate is 0 percent" in lower or "administratively down" in lower or "not-trunking" in lower:
            status = "warning"
            if "success rate is 0 percent" in lower:
                status = "critical"
                observations.append("ICMP reachability failed (0% success rate).")
                root_cause = "Target host is unreachable, blocked by ACL, or local egress/management interface is down."
                actions.append("Verify egress interface status with 'show ip interface brief' and route lookup via 'show ip route'.")
            if "administratively down" in lower:
                observations.append("One or more interfaces are administratively shut down.")
                actions.append("Verify whether shut interfaces are unused access ports or unintended disabled uplinks.")
        else:
            observations.append(f"Command '{command}' returned normal operational output ({len(san.sanitized_text.splitlines())} lines).")
            if "full/" in lower:
                observations.append("OSPF adjacency is established in FULL state.")

        return OutputExplanationResult(
            health_status=status,
            summary=f"Automated Cisco diagnostic analysis for '{command}'.",
            key_observations=observations,
            root_cause=root_cause,
            recommended_actions=actions,
            engine_source="local_diagnostic_heuristics",
        )

    def _offline_config_draft(self, intent: str, platform: str, hardware_model: str) -> GeneratedCiscoConfig:
        lower = intent.lower()
        if "ospf" in lower:
            cli = (
                "router ospf 1\n"
                " network 10.20.0.0 0.0.0.255 area 0\n"
                " passive-interface default\n"
                " no passive-interface GigabitEthernet1/0/48"
            )
            j2 = (
                "router ospf {{ process_id }}\n"
                " network {{ network_ip }} {{ wildcard_mask }} area {{ area_id }}\n"
                " no passive-interface {{ uplink_interface }}"
            )
            vars_spec = [
                TemplateVariableSpec(name="process_id", label="OSPF Process ID", type="int", default="1"),
                TemplateVariableSpec(name="network_ip", label="Network Address", type="ipv4", default="10.20.0.0"),
                TemplateVariableSpec(name="wildcard_mask", label="Wildcard Mask", type="ipv4", default="0.0.0.255"),
                TemplateVariableSpec(name="area_id", label="OSPF Area", type="int", default="0"),
                TemplateVariableSpec(name="uplink_interface", label="Active OSPF Interface", type="interface", default="GigabitEthernet1/0/48"),
            ]
            checks = ["show ip ospf neighbor", "show ip protocols"]
        elif "trunk" in lower:
            cli = (
                "vlan 40\n"
                " nameGUEST_WIFI\n"
                "interface GigabitEthernet1/0/48\n"
                " switchport mode trunk\n"
                " switchport trunk allowed vlan add 40"
            ).replace("nameGUEST_WIFI", "name GUEST_WIFI")
            j2 = (
                "vlan {{ vlan_id }}\n"
                " name {{ vlan_name }}\n"
                "interface {{ trunk_interface }}\n"
                " switchport mode trunk\n"
                " switchport trunk allowed vlan add {{ vlan_id }}"
            )
            vars_spec = [
                TemplateVariableSpec(name="vlan_id", label="VLAN ID", type="vlan_id", default="40"),
                TemplateVariableSpec(name="vlan_name", label="VLAN Name", type="string", default="GUEST_WIFI"),
                TemplateVariableSpec(name="trunk_interface", label="Trunk Interface", type="interface", default="GigabitEthernet1/0/48"),
            ]
            checks = ["show vlan brief", "show interfaces trunk"]
        else:
            if_prefix = "GigabitEthernet1/0/10" if platform == "cisco_xe" else "GigabitEthernet0/10"
            cli = (
                f"vlan 50\n"
                f" name ENGINEERING\n"
                f"interface {if_prefix}\n"
                f" description ENG_WORKSTATION\n"
                f" switchport mode access\n"
                f" switchport access vlan 50\n"
                f" spanning-tree portfast\n"
                f" spanning-tree bpduguard enable\n"
                f" no shutdown"
            )
            j2 = (
                "vlan {{ vlan_id }}\n"
                " name {{ vlan_name }}\n"
                "interface {{ interface_name }}\n"
                " description {{ port_description }}\n"
                " switchport mode access\n"
                " switchport access vlan {{ vlan_id }}\n"
                " spanning-tree portfast\n"
                " spanning-tree bpduguard enable\n"
                " no shutdown"
            )
            vars_spec = [
                TemplateVariableSpec(name="vlan_id", label="Access VLAN ID", type="vlan_id", default="50"),
                TemplateVariableSpec(name="vlan_name", label="VLAN Name", type="string", default="ENGINEERING"),
                TemplateVariableSpec(name="interface_name", label="Switch Interface", type="interface", default=if_prefix),
                TemplateVariableSpec(name="port_description", label="Port Description", type="string", default="ENG_WORKSTATION"),
            ]
            checks = ["show ip interface brief", "show vlan brief"]

        return GeneratedCiscoConfig(
            cli_commands=cli,
            jinja2_template=j2,
            variables=vars_spec,
            explanation=(
                f"Generated Cisco {platform.upper()} ({hardware_model}) configuration draft using built-in Cisco template heuristics. "
                "Set GEMINI_API_KEY in .env to unlock full free-form Gemini 4 generation."
            ),
            verification_commands=checks,
            rollback_notes="Use Cisco Archive 'configure replace' or restore the automatic pre-push backup snapshot.",
            engine_source="offline_cisco_template_helper",
        )


ai_assistant = CiscoGeminiAssistant()
