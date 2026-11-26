import json
from fastapi import APIRouter, Depends, Form, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import (
    SESSION_COOKIE_NAME,
    get_client_ip,
    get_current_user_optional,
    render_page,
)
from app.core.security import (
    has_minimum_role,
    hash_password,
    session_manager,
    vault,
    verify_password,
)
from app.models.entities import (
    AuditLog,
    ConfigBackup,
    ConfigTemplate,
    Device,
    JobRecord,
    User,
)
from app.services.audit import record_audit_event, verify_audit_chain

router = APIRouter(tags=["web"])


def _redirect(url: str) -> RedirectResponse:
    return RedirectResponse(url=url, status_code=status.HTTP_303_SEE_OTHER)


@router.get("/login")
def login_page(
    request: Request,
    error: str = "",
    user: User | None = Depends(get_current_user_optional),
):
    if user is not None:
        return _redirect("/")
    return render_page(request, "login.html", {"error": error})


@router.post("/login")
def login_submit(
    request: Request,
    username: str = Form(...),
    password: str = Form(...),
    db: Session = Depends(get_db),
):
    clean_user = username.strip()
    user = db.execute(select(User).where(User.username == clean_user)).scalar_one_or_none()
    if not user or not user.is_active or not verify_password(password, user.password_hash):
        record_audit_event(
            db,
            actor=clean_user or "anonymous",
            actor_role="unauthenticated",
            action="auth.login_failed",
            target_type="auth",
            target_name=clean_user or "unknown",
            status="failed",
            ip_address=get_client_ip(request),
        )
        return render_page(
            request,
            "login.html",
            {"error": "Invalid username, password, or inactive account."},
            status_code=401,
        )

    token = session_manager.create_token(user.id, user.username, user.role)
    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="auth.login_success",
        target_type="auth",
        target_name=user.username,
        status="success",
        ip_address=get_client_ip(request),
    )
    resp = _redirect("/")
    resp.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
    )
    return resp


@router.post("/logout")
def logout_submit(
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if user:
        record_audit_event(
            db,
            actor=user.username,
            actor_role=user.role,
            action="auth.logout",
            target_type="auth",
            target_name=user.username,
            status="success",
            ip_address=get_client_ip(request),
        )
    resp = _redirect("/login")
    resp.delete_cookie(SESSION_COOKIE_NAME)
    return resp


@router.get("/")
def dashboard_page(
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")

    devices = db.execute(select(Device).order_by(Device.name.asc())).scalars().all()
    total_templates = db.execute(select(func.count(ConfigTemplate.id))).scalar_one()
    total_backups = db.execute(select(func.count(ConfigBackup.id))).scalar_one()
    recent_jobs = (
        db.execute(select(JobRecord).order_by(JobRecord.id.desc()).limit(8))
        .scalars()
        .all()
    )
    chain_ok, audit_count, _ = verify_audit_chain(db)

    device_map = {d.id: d.name for d in devices}
    online_count = sum(1 for d in devices if d.last_status == "online")

    return render_page(
        request,
        "dashboard.html",
        {
            "user": user,
            "active_nav": "dashboard",
            "devices": devices,
            "device_map": device_map,
            "online_count": online_count,
            "total_templates": total_templates,
            "total_backups": total_backups,
            "recent_jobs": recent_jobs,
            "audit_chain_ok": chain_ok,
            "audit_count": audit_count,
        },
    )


@router.get("/devices")
def devices_page(
    request: Request,
    msg: str = "",
    err: str = "",
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    devices = db.execute(select(Device).order_by(Device.id.asc())).scalars().all()
    return render_page(
        request,
        "devices.html",
        {
            "user": user,
            "active_nav": "devices",
            "devices": devices,
            "msg": msg,
            "err": err,
            "can_manage_devices": has_minimum_role(user.role, "admin"),
            "can_operate": has_minimum_role(user.role, "operator"),
        },
    )


@router.post("/devices/create")
def create_device_submit(
    request: Request,
    name: str = Form(...),
    hostname_or_ip: str = Form(...),
    port: int = Form(22),
    transport: str = Form("ssh"),
    platform: str = Form("cisco_ios"),
    hardware_model: str = Form("Catalyst 9300"),
    ios_version: str = Form("17.9.4a"),
    serial_port: str = Form(""),
    baudrate: int = Form(9600),
    username: str = Form("admin"),
    password: str = Form(""),
    enable_secret: str = Form(""),
    legacy_ssh: bool = Form(False),
    archive_path: str = Form("flash:netauto-backup.cfg"),
    mgmt_interface: str = Form("GigabitEthernet0/0"),
    site: str = Form("Main Campus"),
    environment: str = Form("production"),
    notes: str = Form(""),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user or not has_minimum_role(user.role, "admin"):
        return _redirect("/devices?err=Admin+privileges+required+to+modify+inventory")

    clean_name = name.strip()
    if db.execute(select(Device).where(Device.name == clean_name)).scalar_one_or_none():
        return _redirect("/devices?err=Device+name+already+exists")

    dev = Device(
        name=clean_name,
        hostname_or_ip=hostname_or_ip.strip(),
        port=port,
        transport=transport.strip(),
        platform=platform.strip(),
        hardware_model=hardware_model.strip(),
        ios_version=ios_version.strip(),
        serial_port=serial_port.strip(),
        baudrate=baudrate,
        username=username.strip(),
        encrypted_password=vault.encrypt(password),
        encrypted_enable_secret=vault.encrypt(enable_secret),
        legacy_ssh=legacy_ssh,
        archive_path=archive_path.strip(),
        mgmt_interface=mgmt_interface.strip(),
        site=site.strip(),
        environment=environment.strip(),
        notes=notes.strip(),
        last_status="online" if transport.strip() == "simulator" else "unknown",
    )
    db.add(dev)
    db.commit()

    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="device.created",
        target_type="device",
        target_name=dev.name,
        status="success",
        details={"transport": dev.transport, "platform": dev.platform, "host": dev.hostname_or_ip},
        ip_address=get_client_ip(request),
    )
    return _redirect("/devices?msg=Cisco+device+added+to+inventory")


@router.post("/devices/{device_id}/delete")
def delete_device_submit(
    device_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user or not has_minimum_role(user.role, "admin"):
        return _redirect("/devices?err=Admin+privileges+required")
    dev = db.get(Device, device_id)
    if dev:
        dev_name = dev.name
        db.delete(dev)
        db.commit()
        record_audit_event(
            db,
            actor=user.username,
            actor_role=user.role,
            action="device.deleted",
            target_type="device",
            target_name=dev_name,
            status="success",
            ip_address=get_client_ip(request),
        )
    return _redirect("/devices?msg=Device+removed")


@router.get("/commands")
def show_commands_page(
    request: Request,
    device_id: int | None = None,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    devices = db.execute(select(Device).order_by(Device.name.asc())).scalars().all()
    return render_page(
        request,
        "commands.html",
        {
            "user": user,
            "active_nav": "commands",
            "devices": devices,
            "selected_device_id": device_id or (devices[0].id if devices else None),
        },
    )


@router.get("/deploy")
def deploy_page(
    request: Request,
    device_id: int | None = None,
    template_id: int | None = None,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    devices = db.execute(select(Device).order_by(Device.name.asc())).scalars().all()
    templates_list = db.execute(select(ConfigTemplate).order_by(ConfigTemplate.category.asc(), ConfigTemplate.name.asc())).scalars().all()
    templates_payload = [
        {
            "id": t.id,
            "name": t.name,
            "category": t.category,
            "platform": t.platform,
            "description": t.description,
            "jinja2_body": t.jinja2_body,
            "variables": json.loads(t.variables_schema_json or "[]"),
            "sample_check_commands": t.sample_check_commands,
        }
        for t in templates_list
    ]
    return render_page(
        request,
        "deploy.html",
        {
            "user": user,
            "active_nav": "deploy",
            "devices": devices,
            "templates_list": templates_list,
            "templates_json": json.dumps(templates_payload),
            "selected_device_id": device_id or (devices[0].id if devices else None),
            "selected_template_id": template_id or (templates_list[0].id if templates_list else None),
            "can_operate": has_minimum_role(user.role, "operator"),
        },
    )


@router.get("/templates")
def templates_page(
    request: Request,
    msg: str = "",
    err: str = "",
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    templates_list = db.execute(select(ConfigTemplate).order_by(ConfigTemplate.id.desc())).scalars().all()
    return render_page(
        request,
        "templates.html",
        {
            "user": user,
            "active_nav": "templates",
            "templates_list": templates_list,
            "msg": msg,
            "err": err,
            "can_operate": has_minimum_role(user.role, "operator"),
            "can_admin": has_minimum_role(user.role, "admin"),
        },
    )


@router.post("/templates/{template_id}/delete")
def delete_template_submit(
    template_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user or not has_minimum_role(user.role, "admin"):
        return _redirect("/templates?err=Admin+privileges+required")
    tmpl = db.get(ConfigTemplate, template_id)
    if tmpl:
        t_name = tmpl.name
        db.delete(tmpl)
        db.commit()
        record_audit_event(
            db,
            actor=user.username,
            actor_role=user.role,
            action="template.deleted",
            target_type="template",
            target_name=t_name,
            status="success",
            ip_address=get_client_ip(request),
        )
    return _redirect("/templates?msg=Template+deleted")


@router.get("/ai")
def ai_studio_page(
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    devices = db.execute(select(Device).order_by(Device.name.asc())).scalars().all()
    return render_page(
        request,
        "ai_studio.html",
        {
            "user": user,
            "active_nav": "ai",
            "devices": devices,
            "can_operate": has_minimum_role(user.role, "operator"),
        },
    )


@router.get("/backups")
def backups_page(
    request: Request,
    device_id: int | None = None,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    devices = db.execute(select(Device).order_by(Device.name.asc())).scalars().all()
    stmt = select(ConfigBackup).order_by(ConfigBackup.id.desc())
    if device_id:
        stmt = stmt.where(ConfigBackup.device_id == device_id)
    backups = db.execute(stmt.limit(50)).scalars().all()
    device_map = {d.id: d.name for d in devices}
    return render_page(
        request,
        "backups.html",
        {
            "user": user,
            "active_nav": "backups",
            "devices": devices,
            "backups": backups,
            "device_map": device_map,
            "selected_device_id": device_id,
            "can_operate": has_minimum_role(user.role, "operator"),
        },
    )


@router.get("/audit")
def audit_page(
    request: Request,
    msg: str = "",
    err: str = "",
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user:
        return _redirect("/login")
    audit_logs = db.execute(select(AuditLog).order_by(AuditLog.id.desc()).limit(60)).scalars().all()
    jobs = db.execute(select(JobRecord).order_by(JobRecord.id.desc()).limit(30)).scalars().all()
    devices = db.execute(select(Device)).scalars().all()
    device_map = {d.id: d.name for d in devices}
    chain_ok, total_checked, tampered_id = verify_audit_chain(db)

    users_list = []
    if has_minimum_role(user.role, "admin"):
        users_list = db.execute(select(User).order_by(User.id.asc())).scalars().all()

    return render_page(
        request,
        "audit.html",
        {
            "user": user,
            "active_nav": "audit",
            "audit_logs": audit_logs,
            "jobs": jobs,
            "device_map": device_map,
            "chain_ok": chain_ok,
            "total_checked": total_checked,
            "tampered_id": tampered_id,
            "users_list": users_list,
            "can_admin": has_minimum_role(user.role, "admin"),
            "msg": msg,
            "err": err,
        },
    )


@router.post("/users/create")
def create_user_submit(
    request: Request,
    username: str = Form(...),
    full_name: str = Form(...),
    password: str = Form(...),
    role: str = Form("viewer"),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    if not user or not has_minimum_role(user.role, "admin"):
        return _redirect("/audit?err=Admin+privileges+required")
    uname = username.strip()
    if role not in ("viewer", "operator", "admin"):
        return _redirect("/audit?err=Invalid+role")
    if len(password) < 6:
        return _redirect("/audit?err=Password+must+be+at+least+6+characters")
    if db.execute(select(User).where(User.username == uname)).scalar_one_or_none():
        return _redirect("/audit?err=Username+already+exists")

    new_user = User(
        username=uname,
        full_name=full_name.strip(),
        password_hash=hash_password(password),
        role=role,
        is_active=True,
    )
    db.add(new_user)
    db.commit()
    record_audit_event(
        db,
        actor=user.username,
        actor_role=user.role,
        action="rbac.user_created",
        target_type="user",
        target_name=uname,
        status="success",
        details={"role": role},
        ip_address=get_client_ip(request),
    )
    return _redirect("/audit?msg=User+account+created")
