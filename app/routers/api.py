import json
from typing import Any
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import get_client_ip, require_operator, require_user
from app.models.entities import ConfigBackup, ConfigTemplate, Device, JobRecord, User
from app.services.ai_assistant import ai_assistant
from app.services.audit import record_audit_event, verify_audit_chain
from app.services.cisco_connector import connector
from app.services.sanitizer import sanitize_cisco_config
from app.services.template_engine import (
    compute_config_diff,
    parse_variables_schema,
    render_cisco_template,
    validate_and_coerce_variables,
    validate_candidate_commands,
)
from app.services.workflow import workflow_service

router = APIRouter(prefix="/api", tags=["api"])


class ShowCommandRequest(BaseModel):
    command: str = Field(..., min_length=2, max_length=256)


class DeployPreviewRequest(BaseModel):
    device_id: int
    template_id: int | None = None
    variables: dict[str, Any] = Field(default_factory=dict)
    raw_cli: str = ""


class DeployExecuteRequest(BaseModel):
    device_id: int
    template_id: int | None = None
    candidate_commands: str
    check_commands: list[str] = Field(default_factory=list)
    use_revert_timer: bool = True
    revert_minutes: int = 2
    auto_rollback_on_fail: bool = True
    save_to_startup: bool = True


class AIGenerateRequest(BaseModel):
    intent: str = Field(..., min_length=4, max_length=2000)
    device_id: int | None = None
    platform: str = "cisco_xe"
    hardware_model: str = "Catalyst 9300"
    ios_version: str = "17.9.4a"


class AIAuditRequest(BaseModel):
    candidate_commands: str = Field(..., min_length=2)
    running_config: str = ""
    platform: str = "cisco_xe"
    hardware_model: str = "Catalyst 9300"
    mgmt_interface: str = ""


class AIExplainRequest(BaseModel):
    command: str = "show ip interface brief"
    output_text: str = Field(..., min_length=1)
    platform: str = "cisco_xe"


class SaveTemplateRequest(BaseModel):
    name: str = Field(..., min_length=3, max_length=120)
    category: str = "Custom / AI Generated"
    platform: str = "all_cisco"
    description: str = ""
    jinja2_body: str = Field(..., min_length=3)
    variables: list[dict[str, Any]] = Field(default_factory=list)
    sample_check_commands: str = "show ip interface brief"
    is_ai_generated: bool = True


@router.get("/health")
def health_status(db: Session = Depends(get_db)):
    chain_ok, count, tampered_id = verify_audit_chain(db)
    gemini_ok, gemini_msg = ai_assistant.is_gemini_configured()
    return {
        "status": "ok",
        "gemini_ready": gemini_ok,
        "gemini_status": gemini_msg,
        "audit_chain_valid": chain_ok,
        "audit_entries": count,
        "first_tampered_id": tampered_id,
    }


@router.post("/devices/{device_id}/test")
def api_test_device(
    device_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_user),
):
    device = db.get(Device, device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Device not found.")
    ok, message = workflow_service.test_connectivity(
        db,
        device=device,
        actor=user.username,
        actor_role=user.role,
        ip_address=get_client_ip(request),
    )
    return {"ok": ok, "status": device.last_status, "message": message}


@router.post("/devices/{device_id}/show")
def api_run_show(
    device_id: int,
    payload: ShowCommandRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_user),
):
    device = db.get(Device, device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Device not found.")
    job = workflow_service.run_show(
        db,
        device=device,
        command=payload.command,
        actor=user.username,
        actor_role=user.role,
        ip_address=get_client_ip(request),
    )
    if job.status == "failed":
        raise HTTPException(status_code=400, detail=job.error_message or "Show command failed.")
    sanitized = sanitize_cisco_config(job.push_output)
    output_to_return = sanitized.sanitized_text if user.role == "viewer" else job.push_output
    return {
        "job_id": job.id,
        "device": device.name,
        "command": payload.command.strip(),
        "output": output_to_return,
        "redacted_for_viewer": user.role == "viewer",
    }


@router.post("/devices/{device_id}/backup")
def api_backup_device(
    device_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    device = db.get(Device, device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Device not found.")
    try:
        backup = workflow_service.create_backup(
            db,
            device=device,
            trigger_type="manual",
            label="Manual operator snapshot",
            actor=user.username,
            actor_role=user.role,
            ip_address=get_client_ip(request),
        )
        return {
            "backup_id": backup.id,
            "device": device.name,
            "sha256": backup.sha256_hash,
            "created_at": backup.created_at.isoformat(),
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/backups/{backup_id}")
def api_get_backup_detail(
    backup_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_user),
):
    backup = db.get(ConfigBackup, backup_id)
    if not backup:
        raise HTTPException(status_code=404, detail="Backup not found.")
    device = db.get(Device, backup.device_id)
    sanitized = sanitize_cisco_config(backup.config_text)
    current_diff = ""
    if device and device.transport == "simulator":
        import difflib
        diff_lines = list(
            difflib.unified_diff(
                backup.config_text.splitlines(),
                device.sim_running_config.splitlines(),
                fromfile=f"backup-#{backup.id}",
                tofile=f"{device.name}:current-running",
                lineterm="",
            )
        )
        current_diff = "\n".join(diff_lines) if diff_lines else "--- Identical to current running-config ---"

    return {
        "id": backup.id,
        "device_name": device.name if device else "Unknown",
        "trigger_type": backup.trigger_type,
        "label": backup.label,
        "sha256": backup.sha256_hash,
        "created_by": backup.created_by,
        "created_at": backup.created_at.isoformat(),
        "config_text": sanitized.sanitized_text if user.role == "viewer" else backup.config_text,
        "sanitized_text": sanitized.sanitized_text,
        "diff_against_current": current_diff,
    }


@router.post("/backups/{backup_id}/rollback")
def api_rollback_to_backup(
    backup_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    backup = db.get(ConfigBackup, backup_id)
    if not backup:
        raise HTTPException(status_code=404, detail="Backup not found.")
    device = db.get(Device, backup.device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Device not found.")

    job = workflow_service.execute_manual_rollback(
        db,
        device=device,
        backup=backup,
        actor=user.username,
        actor_role=user.role,
        ip_address=get_client_ip(request),
    )
    if job.status == "failed":
        raise HTTPException(status_code=400, detail=job.error_message or "Rollback failed.")
    return {
        "job_id": job.id,
        "status": job.status,
        "output": job.rollback_output,
    }


@router.post("/deploy/preview")
def api_preview_deployment(
    payload: DeployPreviewRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    device = db.get(Device, payload.device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Target Cisco device not found.")

    check_commands: list[str] = ["show ip interface brief"]
    try:
        if payload.template_id:
            tmpl = db.get(ConfigTemplate, payload.template_id)
            if not tmpl:
                raise HTTPException(status_code=404, detail="Template not found.")
            schema = parse_variables_schema(tmpl.variables_schema_json)
            clean_vars = validate_and_coerce_variables(schema, payload.variables)
            candidate = render_cisco_template(tmpl.jinja2_body, clean_vars)
            check_commands = [c.strip() for c in tmpl.sample_check_commands.splitlines() if c.strip()]
        else:
            validate_candidate_commands(payload.raw_cli)
            candidate = "\n".join(ln.rstrip() for ln in payload.raw_cli.splitlines() if ln.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Obtain current running-config (live fetch for simulator/online, or latest backup fallback if unreachable)
    running_cfg = ""
    config_source = "live_device"
    try:
        running_cfg = connector.fetch_running_config(device)
    except Exception:
        latest_bkp = (
            db.execute(
                select(ConfigBackup)
                .where(ConfigBackup.device_id == device.id)
                .order_by(ConfigBackup.id.desc())
                .limit(1)
            )
            .scalar_one_or_none()
        )
        if latest_bkp:
            running_cfg = latest_bkp.config_text
            config_source = f"latest_backup_#{latest_bkp.id} (device currently offline)"
        else:
            config_source = "empty_baseline (device offline, no prior backup)"

    diff_text = compute_config_diff(running_cfg, candidate, device.name)
    audit = ai_assistant.audit_cisco_config(
        candidate_commands=candidate,
        running_config=running_cfg,
        platform=device.platform,
        hardware_model=device.hardware_model,
        mgmt_interface=device.mgmt_interface,
    )

    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="config.preview_and_audit",
        target_type="device",
        target_name=device.name,
        status="success",
        details={
            "template_id": payload.template_id,
            "risk_level": audit.risk_level,
            "lockout_risk": audit.lockout_risk,
            "redactions": audit.sanitized_redactions,
        },
        ip_address=get_client_ip(request),
    )

    return {
        "device_name": device.name,
        "config_source": config_source,
        "candidate_commands": candidate,
        "diff_text": diff_text,
        "recommended_checks": check_commands or audit.recommended_checks,
        "audit": audit.model_dump(),
    }


@router.post("/deploy/execute")
def api_execute_deployment(
    payload: DeployExecuteRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    device = db.get(Device, payload.device_id)
    if not device:
        raise HTTPException(status_code=404, detail="Target Cisco device not found.")
    try:
        job = workflow_service.execute_safe_push(
            db,
            device=device,
            candidate_commands=payload.candidate_commands,
            template_id=payload.template_id,
            check_commands=payload.check_commands,
            use_revert_timer=payload.use_revert_timer,
            revert_minutes=payload.revert_minutes,
            auto_rollback_on_fail=payload.auto_rollback_on_fail,
            save_to_startup=payload.save_to_startup,
            actor=user.username,
            actor_role=user.role,
            ip_address=get_client_ip(request),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "job_id": job.id,
        "status": job.status,
        "ai_risk_level": job.ai_risk_level,
        "saved_to_startup": job.saved_to_startup,
        "error_message": job.error_message,
        "diff_text": job.diff_text,
        "pre_check_output": job.pre_check_output,
        "push_output": job.push_output,
        "post_check_output": job.post_check_output,
        "rollback_output": job.rollback_output,
    }


@router.post("/ai/generate")
def api_ai_generate_config(
    payload: AIGenerateRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    platform = payload.platform
    hw_model = payload.hardware_model
    ios_ver = payload.ios_version
    ctx = ""

    if payload.device_id:
        dev = db.get(Device, payload.device_id)
        if dev:
            platform = dev.platform
            hw_model = dev.hardware_model
            ios_ver = dev.ios_version
            if dev.transport == "simulator":
                ctx = dev.sim_running_config

    draft = ai_assistant.generate_cisco_config(
        intent=payload.intent,
        platform=platform,
        hardware_model=hw_model,
        ios_version=ios_ver,
        existing_context=ctx,
    )
    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="ai.generate_config",
        target_type="ai_assistant",
        target_name=f"{platform}:{hw_model}",
        status="success",
        details={"engine": draft.engine_source, "intent_preview": payload.intent[:80]},
        ip_address=get_client_ip(request),
    )
    return draft.model_dump()


@router.post("/ai/audit")
def api_ai_standalone_audit(
    payload: AIAuditRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_user),
):
    san_cand = sanitize_cisco_config(payload.candidate_commands)
    san_run = sanitize_cisco_config(payload.running_config)
    audit = ai_assistant.audit_cisco_config(
        candidate_commands=payload.candidate_commands,
        running_config=payload.running_config,
        platform=payload.platform,
        hardware_model=payload.hardware_model,
        mgmt_interface=payload.mgmt_interface,
    )
    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="ai.standalone_audit",
        target_type="ai_assistant",
        target_name=payload.platform,
        status="success",
        details={"risk_level": audit.risk_level, "redactions": audit.sanitized_redactions},
        ip_address=get_client_ip(request),
    )
    return {
        "sanitized_candidate": san_cand.sanitized_text,
        "sanitized_running": san_run.sanitized_text,
        "audit": audit.model_dump(),
    }


@router.post("/ai/explain")
def api_ai_explain_output(
    payload: AIExplainRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_user),
):
    res = ai_assistant.explain_cisco_output(
        command=payload.command,
        output_text=payload.output_text,
        platform=payload.platform,
    )
    return res.model_dump()


@router.post("/templates")
def api_save_template(
    payload: SaveTemplateRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(require_operator),
):
    existing = db.execute(select(ConfigTemplate).where(ConfigTemplate.name == payload.name.strip())).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=400, detail=f"A template named '{payload.name}' already exists.")
    tmpl = ConfigTemplate(
        name=payload.name.strip(),
        category=payload.category.strip(),
        platform=payload.platform.strip(),
        description=payload.description.strip(),
        jinja2_body=payload.jinja2_body.strip(),
        variables_schema_json=json.dumps(payload.variables),
        sample_check_commands=payload.sample_check_commands.strip(),
        is_ai_generated=payload.is_ai_generated,
        created_by=user.username,
    )
    db.add(tmpl)
    db.commit()
    db.refresh(tmpl)

    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="template.created",
        target_type="template",
        target_name=tmpl.name,
        status="success",
        details={"template_id": tmpl.id, "is_ai_generated": tmpl.is_ai_generated},
        ip_address=get_client_ip(request),
    )
    return {"id": tmpl.id, "name": tmpl.name}
