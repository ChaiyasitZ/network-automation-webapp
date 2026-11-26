from datetime import datetime, timezone
import hashlib
import json
from typing import Any, Optional
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import AuditLog

GENESIS_HASH = "0" * 64


def _compute_entry_hash(
    prev_hash: str,
    ts_iso: str,
    actor: str,
    actor_role: str,
    action: str,
    target_type: str,
    target_name: str,
    status: str,
    details_json: str,
) -> str:
    payload = "|".join(
        [
            prev_hash,
            ts_iso,
            actor,
            actor_role,
            action,
            target_type,
            target_name,
            status,
            details_json,
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def record_audit_event(
    db: Session,
    *,
    actor: str,
    actor_role: str,
    action: str,
    target_type: str,
    target_name: str,
    status: str = "success",
    details: Optional[dict[str, Any]] = None,
    ip_address: str = "127.0.0.1",
) -> AuditLog:
    last_entry = db.execute(select(AuditLog).order_by(AuditLog.id.desc()).limit(1)).scalar_one_or_none()
    prev_hash = last_entry.entry_hash if last_entry else GENESIS_HASH
    now = datetime.now(timezone.utc)
    ts_iso = now.isoformat()
    details_str = json.dumps(details or {}, sort_keys=True, ensure_ascii=True)
    entry_hash = _compute_entry_hash(
        prev_hash=prev_hash,
        ts_iso=ts_iso,
        actor=actor,
        actor_role=actor_role,
        action=action,
        target_type=target_type,
        target_name=target_name,
        status=status,
        details_json=details_str,
    )
    log = AuditLog(
        timestamp=now,
        actor=actor,
        actor_role=actor_role,
        action=action,
        target_type=target_type,
        target_name=target_name,
        status=status,
        details_json=details_str,
        ip_address=ip_address,
        prev_hash=prev_hash,
        entry_hash=entry_hash,
    )
    db.add(log)
    db.commit()
    db.refresh(log)
    return log


def verify_audit_chain(db: Session) -> tuple[bool, int, Optional[int]]:
    """Verifies integrity of the append-only audit log chain.

    Returns (is_valid, total_checked, first_tampered_id).
    """
    entries = db.execute(select(AuditLog).order_by(AuditLog.id.asc())).scalars().all()
    expected_prev = GENESIS_HASH
    for entry in entries:
        ts = entry.timestamp
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        recomputed = _compute_entry_hash(
            prev_hash=entry.prev_hash,
            ts_iso=ts.isoformat(),
            actor=entry.actor,
            actor_role=entry.actor_role,
            action=entry.action,
            target_type=entry.target_type,
            target_name=entry.target_name,
            status=entry.status,
            details_json=entry.details_json,
        )
        if entry.prev_hash != expected_prev or entry.entry_hash != recomputed:
            return False, len(entries), entry.id
        expected_prev = entry.entry_hash
    return True, len(entries), None
