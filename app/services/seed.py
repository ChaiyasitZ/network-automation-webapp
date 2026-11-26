import hashlib
import json
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import hash_password, vault
from app.models.entities import ConfigBackup, ConfigTemplate, Device, User
from app.services.audit import record_audit_event
from app.services.cisco_connector import DEFAULT_SIMULATOR_CONFIG


def seed_initial_data(db: Session) -> None:
    """Seeds default RBAC accounts, sample Cisco devices, and Cisco Jinja2 templates if DB is empty."""
    existing_user = db.execute(select(User).limit(1)).scalar_one_or_none()
    if existing_user is not None:
        return

    users = [
        User(
            username="admin",
            full_name="Network Administrator",
            password_hash=hash_password("admin123"),
            role="admin",
            is_active=True,
        ),
        User(
            username="operator",
            full_name="NOC Cisco Operator",
            password_hash=hash_password("operator123"),
            role="operator",
            is_active=True,
        ),
        User(
            username="viewer",
            full_name="Audit & Read-Only Viewer",
            password_hash=hash_password("viewer123"),
            role="viewer",
            is_active=True,
        ),
    ]
    db.add_all(users)
    db.commit()

    sim_device = Device(
        name="HQ-CORE-SW01",
        hostname_or_ip="10.10.10.2",
        port=22,
        transport="simulator",
        platform="cisco_xe",
        hardware_model="Catalyst 9300-48P",
        ios_version="17.9.4a",
        username="admin",
        encrypted_password=vault.encrypt("CiscoLab123!"),
        encrypted_enable_secret=vault.encrypt("CiscoEnable123!"),
        legacy_ssh=False,
        archive_path="flash:netauto-backup.cfg",
        mgmt_interface="Vlan10",
        site="HQ Core Room",
        environment="staging",
        last_status="online",
        sim_running_config=DEFAULT_SIMULATOR_CONFIG,
        notes="Built-in stateful Cisco IOS-XE Simulator for instant dry-run testing of templates, AI Risk Audit, and Auto-Rollback.",
    )

    real_switch = Device(
        name="BRANCH-ACC-SW01",
        hostname_or_ip="10.10.20.11",
        port=22,
        transport="ssh",
        platform="cisco_ios",
        hardware_model="Catalyst 2960-X",
        ios_version="15.2(7)E7",
        username="admin",
        encrypted_password=vault.encrypt("ChangeMeSSH!"),
        encrypted_enable_secret=vault.encrypt("ChangeMeEnable!"),
        legacy_ssh=True,
        archive_path="flash:netauto-backup.cfg",
        mgmt_interface="Vlan10",
        site="Branch Floor 1",
        environment="production",
        last_status="unknown",
        notes="Physical Cisco Catalyst access switch profile (SSH + Enable Secret + Legacy SSH KEX enabled). Edit IP/credentials for your hardware.",
    )

    eveng_router = Device(
        name="EVE-LAB-RTR01",
        hostname_or_ip="192.168.100.50",
        port=32769,
        transport="telnet",
        platform="cisco_ios",
        hardware_model="Cisco IOL / IOSv",
        ios_version="15.9(3)M6",
        username="admin",
        encrypted_password=vault.encrypt("cisco"),
        encrypted_enable_secret=vault.encrypt("cisco"),
        legacy_ssh=False,
        archive_path="unix:netauto-backup.cfg",
        mgmt_interface="GigabitEthernet0/0",
        site="EVE-NG Ubuntu Lab",
        environment="eve-ng-lab",
        last_status="unknown",
        notes="EVE-NG Console Telnet profile. Update host IP and console port to match your EVE-NG topology node.",
    )

    db.add_all([sim_device, real_switch, eveng_router])
    db.commit()
    db.refresh(sim_device)

    initial_backup = ConfigBackup(
        device_id=sim_device.id,
        config_text=DEFAULT_SIMULATOR_CONFIG,
        sha256_hash=hashlib.sha256(DEFAULT_SIMULATOR_CONFIG.encode("utf-8")).hexdigest(),
        trigger_type="seed",
        label="Baseline Golden Running-Config",
        created_by="system",
    )
    db.add(initial_backup)

    templates = [
        ConfigTemplate(
            name="Cisco Trunk Allowed VLAN (Safe Append)",
            category="Switching / VLAN",
            platform="all_cisco",
            description="Creates a Layer 2 VLAN and safely appends it to an 802.1Q trunk port using 'allowed vlan add' so existing VLANs are never overwritten.",
            jinja2_body=(
                "vlan {{ vlan_id }}\n"
                " name {{ vlan_name }}\n"
                "interface {{ trunk_interface }}\n"
                " switchport mode trunk\n"
                " switchport trunk allowed vlan add {{ vlan_id }}"
            ),
            variables_schema_json=json.dumps(
                [
                    {"name": "vlan_id", "label": "VLAN ID (1-4094)", "type": "vlan_id", "default": "40", "required": True},
                    {"name": "vlan_name", "label": "VLAN Name", "type": "string", "default": "SERVER_NET", "required": True},
                    {"name": "trunk_interface", "label": "Trunk Interface", "type": "interface", "default": "GigabitEthernet1/0/48", "required": True},
                ]
            ),
            sample_check_commands="show vlan brief\nshow interfaces trunk",
            created_by="system",
        ),
        ConfigTemplate(
            name="Cisco Access Port + PortFast & BPDU Guard",
            category="Switching / VLAN",
            platform="all_cisco",
            description="Provisions an end-host Cisco Catalyst switchport with access VLAN, description, Rapid-PVST PortFast, and BPDU Guard.",
            jinja2_body=(
                "interface {{ interface_name }}\n"
                " description {{ description }}\n"
                " switchport mode access\n"
                " switchport access vlan {{ access_vlan }}\n"
                " spanning-tree portfast\n"
                " spanning-tree bpduguard enable\n"
                " no shutdown"
            ),
            variables_schema_json=json.dumps(
                [
                    {"name": "interface_name", "label": "Access Interface", "type": "interface", "default": "GigabitEthernet1/0/1", "required": True},
                    {"name": "access_vlan", "label": "Access VLAN ID", "type": "vlan_id", "default": "20", "required": True},
                    {"name": "description", "label": "Port Description", "type": "string", "default": "CORP_WORKSTATION_01", "required": True},
                ]
            ),
            sample_check_commands="show ip interface brief\nshow vlan brief",
            created_by="system",
        ),
        ConfigTemplate(
            name="Cisco VLAN + SVI L3 Gateway",
            category="Switching / VLAN",
            platform="cisco_xe",
            description="Creates a Layer 2 VLAN and configures its Layer 3 Switched Virtual Interface (SVI) IPv4 gateway.",
            jinja2_body=(
                "vlan {{ vlan_id }}\n"
                " name {{ vlan_name }}\n"
                "interface Vlan{{ vlan_id }}\n"
                " description {{ vlan_name }}_GATEWAY\n"
                " ip address {{ gateway_ip }} {{ subnet_mask }}\n"
                " no shutdown"
            ),
            variables_schema_json=json.dumps(
                [
                    {"name": "vlan_id", "label": "VLAN ID", "type": "vlan_id", "default": "50", "required": True},
                    {"name": "vlan_name", "label": "VLAN Name", "type": "string", "default": "IOT_SENSORS", "required": True},
                    {"name": "gateway_ip", "label": "SVI IPv4 Address", "type": "ipv4", "default": "10.10.50.1", "required": True},
                    {"name": "subnet_mask", "label": "Subnet Mask", "type": "ipv4", "default": "255.255.255.0", "required": True},
                ]
            ),
            sample_check_commands="show ip interface brief\nshow vlan brief",
            created_by="system",
        ),
        ConfigTemplate(
            name="Cisco Single-Area OSPF Network Statement",
            category="Routing / OSPF & BGP",
            platform="all_cisco",
            description="Advertises an IPv4 subnet into Cisco OSPF using a proper inverse wildcard mask.",
            jinja2_body=(
                "router ospf {{ process_id }}\n"
                " network {{ network_address }} {{ wildcard_mask }} area {{ area_id }}"
            ),
            variables_schema_json=json.dumps(
                [
                    {"name": "process_id", "label": "OSPF Process ID", "type": "int", "default": "1", "required": True},
                    {"name": "network_address", "label": "Network Address", "type": "ipv4", "default": "10.10.20.0", "required": True},
                    {"name": "wildcard_mask", "label": "Cisco Wildcard Mask", "type": "ipv4", "default": "0.0.0.255", "required": True},
                    {"name": "area_id", "label": "OSPF Area ID", "type": "int", "default": "0", "required": True},
                ]
            ),
            sample_check_commands="show ip ospf neighbor\nping 10.10.10.1",
            created_by="system",
        ),
        ConfigTemplate(
            name="Cisco NTP, Syslog & SSHv2 Baseline Hardening",
            category="System / Hardening",
            platform="all_cisco",
            description="Applies enterprise baseline services: password-encryption, SSHv2, NTP time sync, and central syslog server.",
            jinja2_body=(
                "service timestamps log datetime msec\n"
                "service password-encryption\n"
                "ip ssh version 2\n"
                "ntp server {{ ntp_server }}\n"
                "logging host {{ syslog_server }}\n"
                "logging trap informational"
            ),
            variables_schema_json=json.dumps(
                [
                    {"name": "ntp_server", "label": "NTP Server IPv4", "type": "ipv4", "default": "10.10.10.1", "required": True},
                    {"name": "syslog_server", "label": "Syslog Server IPv4", "type": "ipv4", "default": "10.10.10.5", "required": True},
                ]
            ),
            sample_check_commands="show ip interface brief",
            created_by="system",
        ),
    ]
    db.add_all(templates)
    db.commit()

    record_audit_event(
        db,
        actor="system",
        actor_role="admin",
        action="system.bootstrap",
        target_type="system",
        target_name="Cisco NetAuto & AI Guard",
        status="success",
        details={"seeded_devices": 3, "seeded_templates": len(templates), "seeded_users": 3},
    )
