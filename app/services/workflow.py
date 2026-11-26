from datetime import datetime, timezone
import hashlib
import json
import re
from sqlalchemy.orm import Session

from app.models.entities import ConfigBackup, Device, JobRecord
from app.services.ai_assistant import ai_assistant
from app.services.audit import record_audit_event
from app.services.cisco_connector import connector
from app.services.template_engine import compute_config_diff, validate_candidate_commands


def _count_up_interfaces(show_ip_int_brief: str) -> tuple[int, dict[str, str]]:
    up_count = 0
    states: dict[str, str] = {}
    for line in show_ip_int_brief.splitlines():
        if not line.strip() or line.lower().startswith("interface"):
            continue
        parts = line.split()
        if len(parts) >= 6:
            if_name = parts[0]
            proto = parts[-1].lower()
            status = " ".join(parts[4:-1]).lower()
            states[if_name.lower()] = f"{status}/{proto}"
            if status == "up" and proto == "up":
                up_count += 1
    return up_count, states


def _run_check_suite(device: Device, extra_commands: list[str]) -> tuple[str, dict[str, object]]:
    cmds = ["show ip interface brief"]
    for c in extra_commands:
        c_clean = c.strip()
        if c_clean and c_clean.lower() not in [x.lower() for x in cmds]:
            cmds.append(c_clean)

    outputs: list[str] = []
    metrics: dict[str, object] = {"ping_failed": False, "ospf_down": False}

    for cmd in cmds:
        out = connector.execute_show(device, cmd)
        outputs.append(f"=== {device.name}# {cmd} ===\n{out}")
        if cmd.lower().startswith("show ip interface brief"):
            up_cnt, if_map = _count_up_interfaces(out)
            metrics["up_count"] = up_cnt
            metrics["interfaces"] = if_map
        if cmd.lower().startswith("ping ") and "success rate is 0 percent" in out.lower():
            metrics["ping_failed"] = True
        if cmd.lower().startswith("show ip ospf neighbor") and "no active neighbors" in out.lower():
            metrics["ospf_down"] = True

    return "\n\n".join(outputs), metrics


class AutomationWorkflowService:
    """Orchestrates Cisco connectivity tests, show commands, backups, safe push, pre/post checks, and rollback."""

    def test_connectivity(
        self,
        db: Session,
        *,
        device: Device,
        actor: str,
        actor_role: str,
        ip_address: str = "127.0.0.1",
    ) -> tuple[bool, str]:
        now = datetime.now(timezone.utc)
        try:
            ok, msg = connector.test_connection(device)
            device.last_status = "online" if ok else "offline"
            device.last_checked_at = now
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="device.connectivity_test",
                target_type="device",
                target_name=device.name,
                status="success" if ok else "failed",
                details={"transport": device.transport, "message": msg},
                ip_address=ip_address,
            )
            return ok, msg
        except Exception as exc:
            device.last_status = "offline"
            device.last_checked_at = now
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="device.connectivity_test",
                target_type="device",
                target_name=device.name,
                status="failed",
                details={"transport": device.transport, "error": str(exc)},
                ip_address=ip_address,
            )
            return False, str(exc)

    def run_show(
        self,
        db: Session,
        *,
        device: Device,
        command: str,
        actor: str,
        actor_role: str,
        ip_address: str = "127.0.0.1",
    ) -> JobRecord:
        job = JobRecord(
            device_id=device.id,
            job_type="show_command",
            status="running",
            candidate_commands=command.strip(),
            initiated_by=actor,
        )
        db.add(job)
        db.commit()

        try:
            output = connector.execute_show(device, command)
            device.last_status = "online"
            device.last_checked_at = datetime.now(timezone.utc)
            job.push_output = output
            job.status = "success"
            job.completed_at = datetime.now(timezone.utc)
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="device.run_show",
                target_type="device",
                target_name=device.name,
                status="success",
                details={"command": command.strip(), "job_id": job.id},
                ip_address=ip_address,
            )
        except Exception as exc:
            job.status = "failed"
            job.error_message = str(exc)
            job.completed_at = datetime.now(timezone.utc)
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="device.run_show",
                target_type="device",
                target_name=device.name,
                status="failed",
                details={"command": command.strip(), "error": str(exc)},
                ip_address=ip_address,
            )
        db.refresh(job)
        return job

    def create_backup(
        self,
        db: Session,
        *,
        device: Device,
        trigger_type: str,
        label: str,
        actor: str,
        actor_role: str,
        ip_address: str = "127.0.0.1",
    ) -> ConfigBackup:
        cfg_text = connector.fetch_running_config(device)
        digest = hashlib.sha256(cfg_text.encode("utf-8")).hexdigest()
        backup = ConfigBackup(
            device_id=device.id,
            config_text=cfg_text,
            sha256_hash=digest,
            trigger_type=trigger_type,
            label=label or f"{trigger_type} snapshot",
            created_by=actor,
        )
        device.last_status = "online"
        device.last_checked_at = datetime.now(timezone.utc)
        db.add(backup)
        db.commit()
        db.refresh(backup)

        record_audit_event(
            db,
            actor=actor,
            actor_role=actor_role,
            action="config.backup_created",
            target_type="device",
            target_name=device.name,
            status="success",
            details={"backup_id": backup.id, "trigger": trigger_type, "sha256": digest[:12]},
            ip_address=ip_address,
        )
        return backup

    def execute_safe_push(
        self,
        db: Session,
        *,
        device: Device,
        candidate_commands: str,
        template_id: int | None = None,
        check_commands: list[str] | None = None,
        use_revert_timer: bool = True,
        revert_minutes: int = 2,
        auto_rollback_on_fail: bool = True,
        save_to_startup: bool = True,
        actor: str,
        actor_role: str,
        ip_address: str = "127.0.0.1",
    ) -> JobRecord:
        config_lines = validate_candidate_commands(candidate_commands)
        extra_checks = check_commands or []

        job = JobRecord(
            device_id=device.id,
            template_id=template_id,
            job_type="config_push",
            status="running",
            candidate_commands="\n".join(config_lines),
            used_revert_timer=use_revert_timer,
            initiated_by=actor,
        )
        db.add(job)
        db.commit()

        pre_push_backup: ConfigBackup | None = None
        try:
            # 1. Backup current running-config BEFORE making any change
            pre_push_backup = self.create_backup(
                db,
                device=device,
                trigger_type="pre_push",
                label=f"Auto pre-push backup (Job #{job.id})",
                actor=actor,
                actor_role=actor_role,
                ip_address=ip_address,
            )

            # 2. Compute diff & AI/Static Risk Audit record for immutable traceability
            job.diff_text = compute_config_diff(pre_push_backup.config_text, job.candidate_commands, device.name)
            audit_res = ai_assistant.audit_cisco_config(
                candidate_commands=job.candidate_commands,
                running_config=pre_push_backup.config_text,
                platform=device.platform,
                hardware_model=device.hardware_model,
                mgmt_interface=device.mgmt_interface,
            )
            job.ai_risk_level = audit_res.risk_level
            job.ai_audit_json = audit_res.model_dump_json()

            # 3. Pre-Check baseline
            pre_out, pre_metrics = _run_check_suite(device, extra_checks)
            job.pre_check_output = pre_out

            # 4. Push configuration to Cisco device
            push_out = connector.push_configuration(
                device,
                config_lines,
                use_revert_timer=use_revert_timer,
                revert_minutes=revert_minutes,
            )
            job.push_output = push_out
            db.commit()

            # Check if Cisco CLI rejected any command (% Invalid input detected)
            cli_syntax_error = bool(re.search(r"%\s*(?:Invalid input|Incomplete command|Ambiguous command)", push_out, re.IGNORECASE))

            # 5. Post-Check verification
            post_out, post_metrics = _run_check_suite(device, extra_checks)
            job.post_check_output = post_out

            # Evaluate Post-Check regressions
            failure_reasons: list[str] = []
            if cli_syntax_error:
                failure_reasons.append("Cisco IOS CLI reported an invalid/incomplete command error during push.")

            mgmt_key = device.mgmt_interface.strip().lower()
            post_if_map: dict[str, str] = post_metrics.get("interfaces", {})  # type: ignore[assignment]
            pre_if_map: dict[str, str] = pre_metrics.get("interfaces", {})  # type: ignore[assignment]
            if mgmt_key and mgmt_key in post_if_map and not post_if_map[mgmt_key].startswith("up/up"):
                if pre_if_map.get(mgmt_key, "up/up").startswith("up/up"):
                    failure_reasons.append(
                        f"Management interface '{device.mgmt_interface}' dropped from up/up to {post_if_map[mgmt_key]}."
                    )

            if post_metrics.get("ping_failed") and not pre_metrics.get("ping_failed"):
                failure_reasons.append("Post-check ICMP ping verification failed (0% success rate).")
            if post_metrics.get("ospf_down") and not pre_metrics.get("ospf_down"):
                failure_reasons.append("OSPF neighbor adjacency dropped after configuration push.")

            if failure_reasons:
                err_summary = " | ".join(failure_reasons)
                job.error_message = err_summary
                if auto_rollback_on_fail and pre_push_backup is not None:
                    rb_out = connector.rollback_configuration(device, pre_push_backup.config_text)
                    job.rollback_output = rb_out
                    job.status = "rolled_back"
                else:
                    job.status = "failed"
                job.completed_at = datetime.now(timezone.utc)
                db.commit()
                record_audit_event(
                    db,
                    actor=actor,
                    actor_role=actor_role,
                    action="config.push_rolled_back" if job.status == "rolled_back" else "config.push_failed",
                    target_type="device",
                    target_name=device.name,
                    status=job.status,
                    details={
                        "job_id": job.id,
                        "ai_risk_level": job.ai_risk_level,
                        "reason": err_summary,
                    },
                    ip_address=ip_address,
                )
                db.refresh(job)
                return job

            # 6. Post-checks passed -> Confirm revert timer and 'write memory'
            confirm_out = connector.confirm_and_save(
                device,
                used_revert_timer=use_revert_timer,
                save_to_startup=save_to_startup,
            )
            if confirm_out:
                job.push_output = f"{job.push_output}\n\n[Post-Check Confirmed]\n{confirm_out}"
            job.saved_to_startup = save_to_startup
            job.status = "success"
            job.completed_at = datetime.now(timezone.utc)
            db.commit()

            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="config.push_succeeded",
                target_type="device",
                target_name=device.name,
                status="success",
                details={
                    "job_id": job.id,
                    "template_id": template_id,
                    "ai_risk_level": job.ai_risk_level,
                    "saved_to_startup": save_to_startup,
                    "used_revert_timer": use_revert_timer,
                },
                ip_address=ip_address,
            )
            db.refresh(job)
            return job

        except Exception as exc:
            job.error_message = str(exc)
            if auto_rollback_on_fail and pre_push_backup is not None:
                try:
                    rb_out = connector.rollback_configuration(device, pre_push_backup.config_text)
                    job.rollback_output = rb_out
                    job.status = "rolled_back"
                except Exception as rb_exc:
                    job.rollback_output = f"Rollback attempt also failed: {rb_exc}"
                    job.status = "failed"
            else:
                job.status = "failed"
            job.completed_at = datetime.now(timezone.utc)
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="config.push_exception",
                target_type="device",
                target_name=device.name,
                status=job.status,
                details={"job_id": job.id, "error": str(exc)},
                ip_address=ip_address,
            )
            db.refresh(job)
            return job

    def execute_manual_rollback(
        self,
        db: Session,
        *,
        device: Device,
        backup: ConfigBackup,
        actor: str,
        actor_role: str,
        ip_address: str = "127.0.0.1",
    ) -> JobRecord:
        job = JobRecord(
            device_id=device.id,
            job_type="rollback",
            status="running",
            candidate_commands=f"Rollback to Backup #{backup.id} ({backup.sha256_hash[:12]})",
            initiated_by=actor,
        )
        db.add(job)
        db.commit()

        try:
            self.create_backup(
                db,
                device=device,
                trigger_type="pre_rollback",
                label=f"Pre-rollback snapshot before restoring Backup #{backup.id}",
                actor=actor,
                actor_role=actor_role,
                ip_address=ip_address,
            )
            rb_out = connector.rollback_configuration(device, backup.config_text)
            job.rollback_output = rb_out
            job.saved_to_startup = True
            job.status = "success"
            job.completed_at = datetime.now(timezone.utc)
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="config.manual_rollback",
                target_type="device",
                target_name=device.name,
                status="success",
                details={"job_id": job.id, "restored_backup_id": backup.id},
                ip_address=ip_address,
            )
        except Exception as exc:
            job.status = "failed"
            job.error_message = str(exc)
            job.completed_at = datetime.now(timezone.utc)
            db.commit()
            record_audit_event(
                db,
                actor=actor,
                actor_role=actor_role,
                action="config.manual_rollback",
                target_type="device",
                target_name=device.name,
                status="failed",
                details={"job_id": job.id, "restored_backup_id": backup.id, "error": str(exc)},
                ip_address=ip_address,
            )
        db.refresh(job)
        return job


workflow_service = AutomationWorkflowService()
