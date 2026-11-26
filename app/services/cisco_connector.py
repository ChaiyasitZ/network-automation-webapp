import re
from typing import Any

from app.core.telnetlib_compat import ensure_telnetlib_compat

ensure_telnetlib_compat()

from netmiko import ConnectHandler  # noqa: E402

from app.core.config import settings
from app.core.security import vault
from app.models.entities import Device
from app.services.template_engine import simulate_cisco_config_merge

ALLOWED_READONLY_PREFIXES = (
    "show ",
    "ping ",
    "traceroute ",
    "dir",
)

DEFAULT_SIMULATOR_CONFIG = """!
version 17.9
service timestamps debug datetime msec
service timestamps log datetime msec
service password-encryption
!
hostname HQ-CORE-SW01
!
enable secret 9 $9$simHashValue998877665544332211
username admin privilege 15 secret 9 $9$simAdminSecretHash12345
!
vlan 10
 name MGMT_NET
vlan 20
 name CORP_USERS
vlan 30
 name VOICE_VLAN
!
interface GigabitEthernet1/0/1
 description CORP_ACCESS_FLOOR1
 switchport mode access
 switchport access vlan 20
 spanning-tree portfast
!
interface GigabitEthernet1/0/2
 description IP_PHONE_DESK12
 switchport mode access
 switchport access vlan 20
 switchport voice vlan 30
 spanning-tree portfast
!
interface GigabitEthernet1/0/48
 description UPLINK_TO_DIST_RTR01
 switchport mode trunk
 switchport trunk allowed vlan 10,20,30
!
interface Vlan10
 description OOB_MANAGEMENT_SVI
 ip address 10.10.10.2 255.255.255.0
!
router ospf 1
 router-id 10.10.10.2
 network 10.10.10.0 0.0.0.255 area 0
!
ip ssh version 2
snmp-server community CorpROSecret RO
!
line con 0
 logging synchronous
line vty 0 4
 transport input ssh
 login local
!
ntp server 10.10.10.1
end"""


def validate_readonly_show_command(command: str) -> str:
    cmd = command.strip()
    if not cmd:
        raise ValueError("Command cannot be empty.")
    if any(ch in cmd for ch in ("\n", "\r", ";", "| tee", "| redirect")):
        raise ValueError("Chained, multi-line, or file-redirect commands are not permitted in Show Runner.")
    lower = cmd.lower()
    if not any(lower == p.strip() or lower.startswith(p) for p in ALLOWED_READONLY_PREFIXES):
        raise ValueError("Only read-only Cisco diagnostic commands ('show ...', 'ping ...', 'traceroute ...') are allowed.")
    return cmd


class CiscoSimulatorSession:
    """Stateful in-memory/DB Cisco IOS/IOS-XE simulator for offline testing and safe drills."""

    def __init__(self, device: Device) -> None:
        self.device = device
        if not self.device.sim_running_config.strip():
            self.device.sim_running_config = DEFAULT_SIMULATOR_CONFIG

    def _parse_interfaces(self) -> list[dict[str, str]]:
        cfg = self.device.sim_running_config
        interfaces: list[dict[str, str]] = []
        blocks = re.split(r"(?=^interface\s+)", cfg, flags=re.MULTILINE)
        for blk in blocks:
            m = re.match(r"^interface\s+(\S+)", blk.strip())
            if not m:
                continue
            ifname = m.group(1)
            ip_match = re.search(r"^\s*ip address\s+(\S+)\s+(\S+)", blk, flags=re.MULTILINE)
            is_shut = bool(re.search(r"^\s*shutdown\b", blk, flags=re.MULTILINE))
            mode_m = re.search(r"^\s*switchport mode\s+(\S+)", blk, flags=re.MULTILINE)
            trunk_m = re.search(r"^\s*switchport trunk allowed vlan\s+(\S+)", blk, flags=re.MULTILINE)
            acc_m = re.search(r"^\s*switchport access vlan\s+(\S+)", blk, flags=re.MULTILINE)
            interfaces.append(
                {
                    "name": ifname,
                    "ip": ip_match.group(1) if ip_match else "unassigned",
                    "status": "administratively down" if is_shut else "up",
                    "proto": "down" if is_shut else "up",
                    "mode": mode_m.group(1) if mode_m else "routed",
                    "trunk_vlans": trunk_m.group(1) if trunk_m else "1-4094",
                    "access_vlan": acc_m.group(1) if acc_m else "1",
                }
            )
        return interfaces

    def send_show(self, command: str) -> str:
        lower = command.strip().lower()
        cfg = self.device.sim_running_config
        if lower in ("show running-config", "show run"):
            return f"Building configuration...\n\nCurrent configuration : {len(cfg)} bytes\n{cfg}"
        if lower.startswith("show version"):
            return (
                f"Cisco IOS XE Software, Version {self.device.ios_version}\n"
                f"Cisco {self.device.hardware_model} ({self.device.platform.upper()}) processor\n"
                f"{self.device.name} uptime is 42 days, 7 hours, 19 minutes\n"
                f"Configuration register is 0x102"
            )
        if lower.startswith("show ip interface brief") or lower.startswith("show ip int br"):
            rows = ["Interface              IP-Address      OK? Method Status                Protocol"]
            for iface in self._parse_interfaces():
                rows.append(
                    f"{iface['name']:<22} {iface['ip']:<15} YES NVRAM  {iface['status']:<21} {iface['proto']}"
                )
            return "\n".join(rows)
        if lower.startswith("show vlan brief"):
            rows = [
                "VLAN Name                             Status    Ports",
                "---- -------------------------------- --------- -------------------------------",
                "1    default                          active",
            ]
            for m in re.finditer(r"^vlan\s+(\d+)\s*(?:\n\s+name\s+(\S+))?", cfg, flags=re.MULTILINE):
                vid, vname = m.group(1), m.group(2) or f"VLAN{int(m.group(1)):04d}"
                ports = [
                    iface["name"]
                    for iface in self._parse_interfaces()
                    if iface["mode"] == "access" and iface["access_vlan"] == vid
                ]
                rows.append(f"{vid:<4} {vname:<32} active    {', '.join(ports)}")
            return "\n".join(rows)
        if lower.startswith("show interfaces trunk") or lower.startswith("show int trunk"):
            rows = [
                "Port        Mode             Encapsulation  Status        Native vlan",
            ]
            trunks = [i for i in self._parse_interfaces() if i["mode"] == "trunk"]
            for t in trunks:
                state = "trunking" if t["status"] == "up" else "not-trunking"
                rows.append(f"{t['name']:<11} on               802.1q         {state:<13} 1")
            rows.append("\nPort        Vlans allowed on trunk")
            for t in trunks:
                rows.append(f"{t['name']:<11} {t['trunk_vlans']}")
            return "\n".join(rows)
        if lower.startswith("show ip ospf neighbor"):
            mgmt_down = any(
                i["name"].lower() == self.device.mgmt_interface.lower() and i["status"] != "up"
                for i in self._parse_interfaces()
            )
            if mgmt_down:
                return "% OSPF: No active neighbors (management/routing interface is down)"
            return (
                "Neighbor ID     Pri   State           Dead Time   Address         Interface\n"
                "10.10.10.1        1   FULL/DR         00:00:36    10.10.10.1      Vlan10"
            )
        if lower.startswith("show cdp neighbors"):
            return (
                "Capability Codes: R - Router, T - Trans Bridge, S - Switch, I - IGMP\n"
                "Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID\n"
                "DIST-RTR01.corp  Gig 1/0/48        154              R S I  C8300     Gig 0/0/1"
            )
        if lower.startswith("ping "):
            target = command.strip().split()[1]
            mgmt_down = any(
                i["name"].lower() == self.device.mgmt_interface.lower() and i["status"] != "up"
                for i in self._parse_interfaces()
            )
            if mgmt_down:
                return f"Type escape sequence to abort.\nSending 5, 100-byte ICMP Echos to {target}:\n.....\nSuccess rate is 0 percent (0/5)"
            return f"Type escape sequence to abort.\nSending 5, 100-byte ICMP Echos to {target}:\n!!!!!\nSuccess rate is 100 percent (5/5), round-trip min/avg/max = 1/2/4 ms"
        return f"[{self.device.name}# {command}]\nCommand executed successfully on Cisco IOS Simulator."

    def push_config(self, candidate_commands: str) -> str:
        # Detect obvious Cisco CLI syntax error in simulator
        for line in candidate_commands.splitlines():
            s = line.strip()
            if s.lower().startswith("network ") and re.search(r"\b255\.255\.", s):
                return f"{self.device.name}(config-router)# {s}\n% Invalid input detected at '^' marker (OSPF expects wildcard mask)."
        self.device.sim_running_config = simulate_cisco_config_merge(
            self.device.sim_running_config,
            candidate_commands,
        )
        applied_lines = [ln.strip() for ln in candidate_commands.splitlines() if ln.strip()]
        transcript = [f"{self.device.name}# configure terminal", f"Enter configuration commands, one per line. End with CNTL/Z."]
        for ln in applied_lines:
            transcript.append(f"{self.device.name}(config)# {ln}")
        transcript.append(f"{self.device.name}(config)# end")
        return "\n".join(transcript)

    def replace_running_config(self, backup_config: str) -> str:
        self.device.sim_running_config = backup_config
        return (
            f"Total number of passes: 1\n"
            f"Rollback Done — running-config restored on {self.device.name} via Cisco Archive Replace."
        )


def build_netmiko_params(device: Device) -> dict[str, Any]:
    """Constructs Netmiko connection kwargs for Cisco SSH, USB-Serial Console, or EVE-NG Telnet."""
    password = vault.decrypt(device.encrypted_password)
    enable_secret = vault.decrypt(device.encrypted_enable_secret) or password

    base: dict[str, Any] = {
        "username": device.username,
        "password": password,
        "secret": enable_secret,
        "conn_timeout": settings.netmiko_conn_timeout,
        "read_timeout_override": settings.netmiko_read_timeout,
        "fast_cli": False,
    }

    if device.transport == "serial":
        if not device.serial_port.strip():
            raise ValueError(f"Device '{device.name}' is set to Serial Console but no COM/tty port is configured.")
        base["device_type"] = "cisco_ios_serial"
        base["serial_settings"] = {
            "port": device.serial_port.strip(),
            "baudrate": device.baudrate or 9600,
            "bytesize": 8,
            "parity": "N",
            "stopbits": 1,
        }
        return base

    if device.transport == "telnet":
        base["device_type"] = "cisco_ios_telnet"
        base["host"] = device.hostname_or_ip
        base["port"] = device.port or 23
        return base

    # Default: SSH (cisco_ios or cisco_xe)
    base["device_type"] = device.platform if device.platform in ("cisco_ios", "cisco_xe") else "cisco_ios"
    base["host"] = device.hostname_or_ip
    base["port"] = device.port or 22
    base["use_keys"] = False
    base["allow_agent"] = False

    if device.legacy_ssh:
        # Support older physical Cisco Catalyst 2960/3560/3750 & ISR routers using SHA1 KEX / RSA
        base["disabled_algorithms"] = {"pubkeys": [], "kex": [], "ciphers": []}

    return base


class CiscoConnectionManager:
    """Executes show, backup, config push, revert-timer, and configure-replace operations on Cisco devices."""

    def test_connection(self, device: Device) -> tuple[bool, str]:
        if device.transport == "simulator":
            sim = CiscoSimulatorSession(device)
            out = sim.send_show("show version")
            return True, f"Connected to Simulator ({device.name}) — {out.splitlines()[0]}"

        params = build_netmiko_params(device)
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()
            prompt = conn.find_prompt()
            ver = conn.send_command("show version | include Cisco IOS")
            summary = ver.strip().splitlines()[0] if ver.strip() else "Privileged EXEC verified"
            return True, f"Connected to {prompt} — {summary}"

    def execute_show(self, device: Device, command: str) -> str:
        safe_cmd = validate_readonly_show_command(command)
        if device.transport == "simulator":
            return CiscoSimulatorSession(device).send_show(safe_cmd)

        params = build_netmiko_params(device)
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()
            return conn.send_command(safe_cmd)

    def fetch_running_config(self, device: Device) -> str:
        if device.transport == "simulator":
            sim = CiscoSimulatorSession(device)
            return sim.device.sim_running_config

        params = build_netmiko_params(device)
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()
            output = conn.send_command("show running-config")
            # Strip Cisco header lines above first '!' or 'version '
            lines = output.splitlines()
            start_idx = 0
            for idx, ln in enumerate(lines):
                if ln.startswith("!") or ln.lower().startswith("version "):
                    start_idx = idx
                    break
            return "\n".join(lines[start_idx:])

    def push_configuration(
        self,
        device: Device,
        config_lines: list[str],
        *,
        use_revert_timer: bool = False,
        revert_minutes: int = 2,
        stage_archive_on_flash: bool = True,
    ) -> str:
        if device.transport == "simulator":
            sim = CiscoSimulatorSession(device)
            return sim.push_config("\n".join(config_lines))

        params = build_netmiko_params(device)
        transcript_parts: list[str] = []
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()

            if stage_archive_on_flash and device.archive_path.strip():
                arch_out = conn.send_command_timing(f"copy running-config {device.archive_path.strip()}")
                if "?" in arch_out or "[" in arch_out:
                    arch_out += conn.send_command_timing("\n")
                transcript_parts.append(f"[Flash Archive Snapshot]\n{arch_out.strip()}")

            if use_revert_timer:
                rev_out = conn.send_command_timing(f"configure terminal revert timer {max(1, min(revert_minutes, 15))}")
                transcript_parts.append(f"[Revert Timer Armed]\n{rev_out.strip()}")
                push_out = conn.send_config_set(config_lines, enter_config_mode=False)
            else:
                push_out = conn.send_config_set(config_lines)

            transcript_parts.append(push_out)
        return "\n".join(transcript_parts)

    def confirm_and_save(self, device: Device, *, used_revert_timer: bool, save_to_startup: bool) -> str:
        if device.transport == "simulator":
            notes = []
            if used_revert_timer:
                notes.append("configure confirm: Revert timer cleared.")
            if save_to_startup:
                notes.append("write memory: Building configuration... [OK]")
            return "\n".join(notes)

        params = build_netmiko_params(device)
        outputs: list[str] = []
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()
            if used_revert_timer:
                outputs.append(conn.send_command_timing("configure confirm"))
            if save_to_startup:
                outputs.append(conn.save_config())
        return "\n".join(outputs)

    def rollback_configuration(self, device: Device, backup_config_text: str, *, prefer_flash_replace: bool = True) -> str:
        if device.transport == "simulator":
            sim = CiscoSimulatorSession(device)
            return sim.replace_running_config(backup_config_text)

        params = build_netmiko_params(device)
        with ConnectHandler(**params) as conn:
            if params.get("secret") and not conn.check_enable_mode():
                conn.enable()
            if prefer_flash_replace and device.archive_path.strip():
                rep_out = conn.send_command_timing(
                    f"configure replace {device.archive_path.strip()} force"
                )
                if "Rollback Done" in rep_out or "Total number of passes" in rep_out:
                    save_out = conn.save_config()
                    return f"{rep_out}\n{save_out}"
            # Fallback: push clean lines from stored backup snapshot
            clean_lines = [
                ln for ln in backup_config_text.splitlines()
                if ln.strip() and not ln.strip().startswith("!") and ln.strip().lower() != "end"
            ]
            push_out = conn.send_config_set(clean_lines)
            save_out = conn.save_config()
            return f"[Fallback Snapshot Restore]\n{push_out}\n{save_out}"


connector = CiscoConnectionManager()
