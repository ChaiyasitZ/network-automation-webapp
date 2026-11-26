from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(24), default="viewer", nullable=False)  # viewer | operator | admin
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)


class Device(Base):
    __tablename__ = "devices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    hostname_or_ip: Mapped[str] = mapped_column(String(128), nullable=False)
    port: Mapped[int] = mapped_column(Integer, default=22, nullable=False)
    transport: Mapped[str] = mapped_column(String(24), default="ssh", nullable=False)  # ssh | serial | telnet | simulator
    platform: Mapped[str] = mapped_column(String(32), default="cisco_ios", nullable=False)  # cisco_ios | cisco_xe
    hardware_model: Mapped[str] = mapped_column(String(100), default="Catalyst 9300", nullable=False)
    ios_version: Mapped[str] = mapped_column(String(64), default="17.9.4a", nullable=False)
    serial_port: Mapped[str] = mapped_column(String(64), default="", nullable=False)  # e.g. COM3 or /dev/ttyUSB0
    baudrate: Mapped[int] = mapped_column(Integer, default=9600, nullable=False)
    username: Mapped[str] = mapped_column(String(64), default="admin", nullable=False)
    encrypted_password: Mapped[str] = mapped_column(Text, default="", nullable=False)
    encrypted_enable_secret: Mapped[str] = mapped_column(Text, default="", nullable=False)
    legacy_ssh: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    archive_path: Mapped[str] = mapped_column(String(128), default="flash:netauto-backup.cfg", nullable=False)
    mgmt_interface: Mapped[str] = mapped_column(String(64), default="GigabitEthernet0/0", nullable=False)
    site: Mapped[str] = mapped_column(String(80), default="Main Campus", nullable=False)
    environment: Mapped[str] = mapped_column(String(32), default="production", nullable=False)  # production | eve-ng-lab | staging
    last_status: Mapped[str] = mapped_column(String(24), default="unknown", nullable=False)  # online | offline | unknown
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    sim_running_config: Mapped[str] = mapped_column(Text, default="", nullable=False)
    notes: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    backups: Mapped[list["ConfigBackup"]] = relationship(
        "ConfigBackup", back_populates="device", cascade="all, delete-orphan"
    )
    jobs: Mapped[list["JobRecord"]] = relationship(
        "JobRecord", back_populates="device", cascade="all, delete-orphan"
    )


class ConfigTemplate(Base):
    __tablename__ = "config_templates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    category: Mapped[str] = mapped_column(String(64), default="Switching / VLAN", nullable=False)
    platform: Mapped[str] = mapped_column(String(32), default="all_cisco", nullable=False)  # cisco_ios | cisco_xe | all_cisco
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    jinja2_body: Mapped[str] = mapped_column(Text, nullable=False)
    variables_schema_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    sample_check_commands: Mapped[str] = mapped_column(Text, default="show ip interface brief", nullable=False)
    is_ai_generated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_by: Mapped[str] = mapped_column(String(64), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)


class ConfigBackup(Base):
    __tablename__ = "config_backups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    device_id: Mapped[int] = mapped_column(Integer, ForeignKey("devices.id", ondelete="CASCADE"), index=True, nullable=False)
    config_text: Mapped[str] = mapped_column(Text, nullable=False)
    sha256_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    trigger_type: Mapped[str] = mapped_column(String(32), default="manual", nullable=False)  # manual | pre_push | pre_rollback | seed
    label: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    created_by: Mapped[str] = mapped_column(String(64), default="system", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    device: Mapped["Device"] = relationship("Device", back_populates="backups")


class JobRecord(Base):
    __tablename__ = "job_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    device_id: Mapped[int] = mapped_column(Integer, ForeignKey("devices.id", ondelete="CASCADE"), index=True, nullable=False)
    template_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("config_templates.id", ondelete="SET NULL"), nullable=True)
    job_type: Mapped[str] = mapped_column(String(32), nullable=False)  # show_command | config_push | backup | rollback | connectivity_test
    status: Mapped[str] = mapped_column(String(32), default="queued", nullable=False)  # queued | running | success | rolled_back | failed
    candidate_commands: Mapped[str] = mapped_column(Text, default="", nullable=False)
    diff_text: Mapped[str] = mapped_column(Text, default="", nullable=False)
    ai_risk_level: Mapped[str] = mapped_column(String(24), default="not_evaluated", nullable=False)
    ai_audit_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    pre_check_output: Mapped[str] = mapped_column(Text, default="", nullable=False)
    push_output: Mapped[str] = mapped_column(Text, default="", nullable=False)
    post_check_output: Mapped[str] = mapped_column(Text, default="", nullable=False)
    rollback_output: Mapped[str] = mapped_column(Text, default="", nullable=False)
    saved_to_startup: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    used_revert_timer: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    error_message: Mapped[str] = mapped_column(Text, default="", nullable=False)
    initiated_by: Mapped[str] = mapped_column(String(64), default="system", nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    device: Mapped["Device"] = relationship("Device", back_populates="jobs")


class AuditLog(Base):
    """Append-only SHA-256 hash-chained audit trail."""

    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    actor: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    actor_role: Mapped[str] = mapped_column(String(24), nullable=False)
    action: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    target_type: Mapped[str] = mapped_column(String(48), nullable=False)
    target_name: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="success", nullable=False)
    details_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    ip_address: Mapped[str] = mapped_column(String(64), default="127.0.0.1", nullable=False)
    prev_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    entry_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
