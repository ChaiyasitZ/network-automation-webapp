from typing import Optional
import bcrypt
from cryptography.fernet import Fernet, InvalidToken
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.core.config import DATA_DIR, settings


def _load_or_create_fernet_key() -> bytes:
    if settings.fernet_secret_key.strip():
        return settings.fernet_secret_key.strip().encode("utf-8")
    key_file = DATA_DIR / "fernet.key"
    if key_file.exists():
        return key_file.read_bytes().strip()
    generated = Fernet.generate_key()
    key_file.write_bytes(generated)
    return generated


class CredentialVault:
    """Encrypts and decrypts Cisco device SSH passwords and enable secrets at rest."""

    def __init__(self, key: Optional[bytes] = None) -> None:
        self._fernet = Fernet(key or _load_or_create_fernet_key())

    def encrypt(self, plaintext: Optional[str]) -> str:
        if not plaintext:
            return ""
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("utf-8")

    def decrypt(self, token: Optional[str]) -> str:
        if not token:
            return ""
        try:
            return self._fernet.decrypt(token.encode("utf-8")).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("Unable to decrypt stored device credential. Check FERNET_SECRET_KEY.") from exc


vault = CredentialVault()


def hash_password(password: str) -> str:
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    if not password or not password_hash:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


class SessionManager:
    """Signs and verifies HTTP-only session tokens."""

    def __init__(self, secret_key: str, max_age: int) -> None:
        self._serializer = URLSafeTimedSerializer(secret_key, salt="cisco-netauto-session")
        self._max_age = max_age

    def create_token(self, user_id: int, username: str, role: str) -> str:
        return self._serializer.dumps({"uid": user_id, "sub": username, "role": role})

    def verify_token(self, token: Optional[str]) -> Optional[dict]:
        if not token:
            return None
        try:
            return self._serializer.loads(token, max_age=self._max_age)
        except (BadSignature, SignatureExpired):
            return None


session_manager = SessionManager(
    secret_key=settings.session_secret_key,
    max_age=settings.session_max_age_seconds,
)

ROLE_HIERARCHY = {
    "viewer": 1,
    "operator": 2,
    "admin": 3,
}


def has_minimum_role(user_role: str, required_role: str) -> bool:
    return ROLE_HIERARCHY.get(user_role, 0) >= ROLE_HIERARCHY.get(required_role, 99)
