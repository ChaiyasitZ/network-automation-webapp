# Cisco NetAuto & AI Guard

**Safety-First Network Automation Web Application for Physical Cisco Devices & EVE-NG Labs — Powered by FastAPI, Netmiko, Jinja2, and Gemini API.**

> Thai project proposal and architecture plan: [`docs/PROJECT_PLAN_TH.md`](docs/PROJECT_PLAN_TH.md)

## Overview

**Cisco NetAuto & AI Guard** is a web-based network configuration, auditing, and operations platform built primarily for **real Cisco IOS and Cisco IOS-XE routers and switches**, as well as virtualized **EVE-NG** lab topologies (Cisco IOL, IOSv, IOSvL2, Catalyst 8000V).

Every configuration workflow enforces **Human-in-the-Loop** safety:
1. **Deterministic Jinja2 Templates** or **AI-Assisted Drafts** (never direct autonomous execution).
2. **Unified Diff Preview & Pre-Push Risk Audit** (detecting Cisco-specific pitfalls like `switchport trunk allowed vlan` missing `add`, VTY ACL lockouts, management interface shutdowns, or wildcard/subnet mask inversions).
3. **Automatic Config Sanitization (`<REDACTED>`)** & `store=False` privacy controls before calling the **Gemini API**.
4. **Automatic Pre-Push Backup**, optional **Cisco Revert Timer** (`configure terminal revert timer`), **Pre/Post Health Checks**, **Automatic Rollback** (`configure replace`), and **`write memory`** only after verification passes.

---

## Key Features

- **Cisco Device Inventory**: Manage physical routers/switches and lab nodes across **SSH** (`cisco_ios`, `cisco_xe` with `enable secret` and optional Legacy SSH KEX/ciphers for older Catalyst/ISR models), **Physical Serial Console** (`cisco_ios_serial` via USB-to-Serial `COMx` / `/dev/ttyUSBx`), **EVE-NG / Terminal Server Telnet** (`cisco_ios_telnet`), and a built-in **Cisco IOS Lab Simulator** (`cisco_ios_sim`) for instant local testing.
- **Show Command Runner**: Execute read-only Cisco `show` presets or custom verification commands with one-click **Gemini AI Output Explanation**.
- **Template Library & Safe Config Push**: Strict Jinja2 rendering, CLI variable injection protection, unified diff against `running-config`, pre/post check comparison, Cisco Archive rollback, and `write memory` gating.
- **Gemini AI Studio (`google-genai` Interactions API)**:
  - **Cisco CLI & Jinja2 Generator**: Convert plain-English intent into platform-accurate Cisco IOS / IOS-XE CLI and reusable Jinja2 templates.
  - **Pre-Push Risk & Syntax Auditor**: Combines deterministic local Cisco guardrails (always active offline) with Gemini `gemini-4-hydrogen` structured JSON risk scoring.
  - **Cisco Secret Sanitizer**: Automatically redacts Type 0/5/7/8/9 passwords, `enable secret`, SNMP communities, TACACS+/RADIUS keys, BGP/OSPF MD5 keys, and private keys prior to external AI calls.
- **Encrypted Credentials & RBAC**: Fernet encryption at rest for passwords and enable secrets, `bcrypt` user password hashing, 3-tier RBAC (`viewer`, `operator`, `admin`), and hash-chained tamper-evident **Audit Logs**.

---

## Quick Start

### 1. Install Dependencies

```powershell
pip install -r requirements.txt
```

### 2. Configure Environment

Copy `.env.example` to `.env` and set your keys (a local development Fernet key is auto-generated in `.data/` if omitted):

```powershell
Copy-Item .env.example .env
```

To enable live **Gemini API** features (in addition to built-in offline Cisco guardrails), set `GEMINI_API_KEY` in `.env`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-4-hydrogen
```

### 3. Start the Web Application

```powershell
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000` in your browser.

### Default Seeded Lab Accounts

| Username | Password | Role | Permissions |
| --- | --- | --- | --- |
| `admin` | `admin123` | `admin` | Full system access, device credentials, templates, push/rollback, user management |
| `operator` | `operator123` | `operator` | Run `show`, AI generator/auditor, config push, backups & rollback |
| `viewer` | `viewer123` | `viewer` | Read-only inventory, safe `show` commands, backup & audit viewing |

> Change default passwords immediately via **Audit & Users** before connecting production Cisco infrastructure.

---

## Connecting Real Cisco Hardware & EVE-NG

| Target | Transport | Netmiko Platform | Host / Port Example | Notes |
| --- | --- | --- | --- | --- |
| Physical Switch / Router (Modern) | `ssh` | `cisco_ios` or `cisco_xe` | `10.10.0.10:22` | Provide SSH username, password, and `enable secret` |
| Legacy Catalyst / ISR (e.g., 2960/3750) | `ssh` | `cisco_ios` | `10.10.0.11:22` | Enable **Legacy SSH KEX/Ciphers** toggle on the device |
| Physical Console Cable (USB-Serial) | `serial` | `cisco_ios_serial` | `COM3` (Windows) or `/dev/ttyUSB0` (Linux), `9600` baud | Direct RS-232 / mini-USB console access |
| EVE-NG Node / Console Server | `telnet` | `cisco_ios_telnet` | `192.168.100.50:32769` | EVE-NG node console port |
| Local Demo / Dry-Run | `simulator` | `cisco_ios_sim` | `sim-core-sw01` | Stateful in-app Cisco IOS switch/router simulator |

---

## Running Automated Tests

```powershell
pytest -v
```
