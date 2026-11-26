import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import pytest

# Isolate test database before importing app modules
_TMP_DIR = tempfile.mkdtemp(prefix="cisco_netauto_test_")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR, 'test_netauto.db').as_posix()}"
os.environ["SESSION_SECRET_KEY"] = "test-session-secret-key"

from fastapi.testclient import TestClient  # noqa: E402

from app.core.security import vault  # noqa: E402
from app.main import app  # noqa: E402
from app.models.entities import Device  # noqa: E402
from app.services.ai_assistant import (  # noqa: E402
    CiscoConfigAuditResult,
    CiscoGeminiAssistant,
    RiskFinding,
    run_static_cisco_audit,
)
from app.services.cisco_connector import build_netmiko_params, validate_readonly_show_command  # noqa: E402
from app.services.sanitizer import sanitize_cisco_config  # noqa: E402
from app.services.template_engine import (  # noqa: E402
    render_cisco_template,
    validate_and_coerce_variables,
    validate_candidate_commands,
)


def test_cisco_config_sanitizer_strips_all_secret_types():
    raw_cfg = """!
hostname CORP-C9300-01
enable secret 9 $9$superSecretEnableHash
username netadmin privilege 15 secret 8 $8$adminHashValue
snmp-server community MyPrivateROComm RO
tacacs-server key 7 094F471A1A0A
crypto isakmp key MyVPNPreSharedKey address 203.0.113.5
router bgp 65001
 neighbor 10.0.0.2 password 7 121A0C041104
line vty 0 4
 password 7 0822455D0A16
-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAtestKeyMaterial
-----END RSA PRIVATE KEY-----
end"""

    res = sanitize_cisco_config(raw_cfg)
    assert res.redaction_count >= 7
    assert "$9$superSecretEnableHash" not in res.sanitized_text
    assert "$8$adminHashValue" not in res.sanitized_text
    assert "MyPrivateROComm" not in res.sanitized_text
    assert "094F471A1A0A" not in res.sanitized_text
    assert "MyVPNPreSharedKey" not in res.sanitized_text
    assert "121A0C041104" not in res.sanitized_text
    assert "MIIEowIBAAKCAQEAtestKeyMaterial" not in res.sanitized_text
    assert "<REDACTED>" in res.sanitized_text
    assert "<REDACTED_PEM_BLOCK>" in res.sanitized_text


def test_netmiko_params_for_ssh_serial_and_eveng_telnet():
    ssh_dev = Device(
        name="SW-SSH",
        hostname_or_ip="10.10.10.20",
        port=22,
        transport="ssh",
        platform="cisco_ios",
        username="admin",
        encrypted_password=vault.encrypt("SshPass!"),
        encrypted_enable_secret=vault.encrypt("EnableSec!"),
        legacy_ssh=True,
    )
    ssh_params = build_netmiko_params(ssh_dev)
    assert ssh_params["device_type"] == "cisco_ios"
    assert ssh_params["password"] == "SshPass!"
    assert ssh_params["secret"] == "EnableSec!"
    assert "disabled_algorithms" in ssh_params

    serial_dev = Device(
        name="RTR-CONSOLE",
        hostname_or_ip="local",
        port=0,
        transport="serial",
        platform="cisco_xe",
        serial_port="COM4",
        baudrate=9600,
        username="admin",
        encrypted_password=vault.encrypt("ConPass!"),
        encrypted_enable_secret=vault.encrypt("ConEn!"),
    )
    serial_params = build_netmiko_params(serial_dev)
    assert serial_params["device_type"] == "cisco_ios_serial"
    assert serial_params["serial_settings"]["port"] == "COM4"
    assert serial_params["serial_settings"]["baudrate"] == 9600

    eveng_dev = Device(
        name="EVE-IOL-01",
        hostname_or_ip="192.168.100.50",
        port=32770,
        transport="telnet",
        platform="cisco_ios",
        username="admin",
    )
    telnet_params = build_netmiko_params(eveng_dev)
    assert telnet_params["device_type"] == "cisco_ios_telnet"
    assert telnet_params["port"] == 32770


def test_template_validation_and_destructive_command_blocking():
    schema = [
        {"name": "vlan_id", "label": "VLAN ID", "type": "vlan_id", "required": True},
        {"name": "iface", "label": "Interface", "type": "interface", "required": True},
    ]
    # Reject invalid VLAN ID
    with pytest.raises(ValueError, match="VLAN ID"):
        validate_and_coerce_variables(schema, {"vlan_id": "5000", "iface": "Gi1/0/1"})

    # Reject CLI newline injection
    with pytest.raises(ValueError, match="illegal control characters"):
        validate_and_coerce_variables(schema, {"vlan_id": "20", "iface": "Gi1/0/1\nwrite erase"})

    # Block destructive Cisco commands
    for bad_cmd in ("write erase", "erase startup-config", "delete /force flash:vlan.dat", "reload"):
        with pytest.raises(ValueError, match="Blocked unsafe command"):
            validate_candidate_commands(bad_cmd)

    # Reject non-readonly commands in Show Runner
    with pytest.raises(ValueError, match="read-only"):
        validate_readonly_show_command("configure terminal")

    rendered = render_cisco_template(
        "interface {{ iface }}\n switchport trunk allowed vlan add {{ vlan_id }}",
        {"iface": "GigabitEthernet1/0/48", "vlan_id": 40},
    )
    assert "switchport trunk allowed vlan add 40" in rendered


def test_static_and_mocked_gemini_cisco_auditor(monkeypatch):
    risky_cli = (
        "enable secret 9 $9$SecretInCandidate\n"
        "interface GigabitEthernet1/0/48\n"
        " switchport trunk allowed vlan 99\n"
        "router ospf 1\n"
        " network 10.20.0.0 255.255.255.0 area 0"
    )
    static_res = run_static_cisco_audit(risky_cli, mgmt_interface="Vlan10")
    assert static_res.risk_level == "critical"
    assert static_res.lockout_risk is True
    assert static_res.syntax_valid is False
    categories = {f.category for f in static_res.findings}
    assert "Trunk VLAN Overwrite" in categories
    assert "Cisco OSPF Wildcard Mask Error" in categories

    # Verify Gemini Interactions API integration (store=False + sanitized input + JSON schema)
    captured_call: dict = {}

    class FakeInteractions:
        def create(self, **kwargs):
            captured_call.update(kwargs)
            mock_payload = CiscoConfigAuditResult(
                risk_level="high",
                lockout_risk=False,
                syntax_valid=True,
                summary="Gemini reviewed candidate Cisco CLI.",
                findings=[
                    RiskFinding(
                        severity="medium",
                        category="OSPF Passive Default",
                        line_reference="router ospf 1",
                        message="Consider passive-interface default on access switches.",
                        remediation="passive-interface default",
                    )
                ],
                recommended_checks=["show ip ospf neighbor"],
            )
            return SimpleNamespace(output_text=mock_payload.model_dump_json())

    fake_client = SimpleNamespace(interactions=FakeInteractions())
    assistant = CiscoGeminiAssistant()
    monkeypatch.setattr(assistant, "_get_client", lambda api_key_override=None: fake_client)

    merged = assistant.audit_cisco_config(
        candidate_commands=risky_cli,
        running_config="snmp-server community SecretComm RO",
        platform="cisco_xe",
        hardware_model="Catalyst 9300",
        mgmt_interface="Vlan10",
    )
    assert captured_call["store"] is False
    assert captured_call["response_format"]["mime_type"] == "application/json"
    assert "$9$SecretInCandidate" not in captured_call["input"]
    assert "SecretComm" not in captured_call["input"]
    # Static critical Trunk VLAN Overwrite must NEVER be downgraded by AI
    assert merged.risk_level == "critical"
    assert merged.lockout_risk is True
    assert merged.sanitized_redactions == 2
    assert any(f.category == "OSPF Passive Default" for f in merged.findings)


def test_end_to_end_webapp_rbac_safe_push_and_auto_rollback():
    with TestClient(app) as client:
        # 1. Public health check & seeded audit chain
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["audit_chain_valid"] is True

        # 2. Viewer RBAC enforcement
        login_v = client.post("/login", data={"username": "viewer", "password": "viewer123"}, follow_redirects=False)
        assert login_v.status_code == 303

        # Viewer can load English UI pages and run read-only show (with secrets redacted!)
        for page in ("/", "/devices", "/commands", "/deploy", "/templates", "/ai", "/backups", "/audit"):
            r = client.get(page)
            assert r.status_code == 200

        show_res = client.post("/api/devices/1/show", json={"command": "show running-config"})
        assert show_res.status_code == 200
        assert show_res.json()["redacted_for_viewer"] is True
        assert "<REDACTED>" in show_res.json()["output"]

        # Viewer MUST be blocked from config push & backup
        forbidden_push = client.post(
            "/api/deploy/execute",
            json={"device_id": 1, "candidate_commands": "vlan 40\n name TEST"},
        )
        assert forbidden_push.status_code == 403
        client.post("/logout")

        # 3. Operator Safe Config Push (VLAN 40 + Trunk Safe Append)
        login_op = client.post("/login", data={"username": "operator", "password": "operator123"}, follow_redirects=False)
        assert login_op.status_code == 303

        preview = client.post(
            "/api/deploy/preview",
            json={
                "device_id": 1,
                "template_id": 1,
                "variables": {
                    "vlan_id": "40",
                    "vlan_name": "PROD_APP",
                    "trunk_interface": "GigabitEthernet1/0/48",
                },
            },
        )
        assert preview.status_code == 200
        pdata = preview.json()
        assert pdata["audit"]["risk_level"] == "low"
        assert "+ switchport trunk allowed vlan 10,20,30,40" in pdata["diff_text"]

        exec_ok = client.post(
            "/api/deploy/execute",
            json={
                "device_id": 1,
                "template_id": 1,
                "candidate_commands": pdata["candidate_commands"],
                "check_commands": ["show vlan brief", "show interfaces trunk"],
                "use_revert_timer": True,
                "auto_rollback_on_fail": True,
                "save_to_startup": True,
            },
        )
        assert exec_ok.status_code == 200
        edata = exec_ok.json()
        assert edata["status"] == "success"
        assert edata["saved_to_startup"] is True

        # Verify VLAN 40 is now active on HQ-CORE-SW01
        vlan_check = client.post("/api/devices/1/show", json={"command": "show vlan brief"}).json()
        assert "PROD_APP" in vlan_check["output"]

        # 4. Simulate dangerous management interface shutdown -> Post-Check catches & Auto-Rollbacks!
        bad_push = client.post(
            "/api/deploy/execute",
            json={
                "device_id": 1,
                "candidate_commands": "interface Vlan10\n shutdown",
                "check_commands": ["show ip interface brief", "ping 10.10.10.1"],
                "use_revert_timer": True,
                "auto_rollback_on_fail": True,
                "save_to_startup": True,
            },
        )
        assert bad_push.status_code == 200
        bdata = bad_push.json()
        assert bdata["status"] == "rolled_back"
        assert "Rollback Done" in bdata["rollback_output"]

        # Verify Vlan10 was automatically restored to up/up after rollback!
        post_rb = client.post("/api/devices/1/show", json={"command": "show ip interface brief"}).json()
        assert "Vlan10" in post_rb["output"]
        assert "administratively down" not in post_rb["output"]

        # 5. Verify hash-chained audit log integrity after full lifecycle
        final_health = client.get("/api/health").json()
        assert final_health["audit_chain_valid"] is True
        assert final_health["audit_entries"] >= 8
