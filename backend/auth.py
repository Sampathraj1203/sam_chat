"""Password hashing and session-token auth for sam_chat."""
import hashlib
import os
import secrets

from database import db_cursor, now

PBKDF2_ITERATIONS = 200_000


def hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    if salt is None:
        salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), PBKDF2_ITERATIONS
    )
    return digest.hex(), salt


def verify_password(password: str, salt: str, expected_hash: str) -> bool:
    computed, _ = hash_password(password, salt)
    return secrets.compare_digest(computed, expected_hash)


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
            (token, user_id, now()),
        )
    return token


def get_user_by_token(token: str):
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT users.* FROM sessions
            JOIN users ON users.id = sessions.user_id
            WHERE sessions.token = ?
            """,
            (token,),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def delete_session(token: str):
    with db_cursor() as cur:
        cur.execute("DELETE FROM sessions WHERE token = ?", (token,))
