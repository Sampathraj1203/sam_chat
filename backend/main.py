"""sam_chat — a private WhatsApp-style chat app for you and your friends."""
import os
import uuid
from pathlib import Path

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.websockets import WebSocketState

import auth
from database import db_cursor, init_db, now
from realtime import manager

app = FastAPI(title="sam_chat")

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
UPLOADS_DIR = Path(__file__).resolve().parent.parent / "uploads"
AVATARS_DIR = UPLOADS_DIR / "avatars"
UPLOADS_DIR.mkdir(exist_ok=True)
AVATARS_DIR.mkdir(exist_ok=True)

USERNAME_MIN, USERNAME_MAX = 3, 24
PASSWORD_MIN = 4
NAME_MAX = 40
MESSAGE_MAX = 4000
MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB
ALLOWED_AVATAR_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}

# Optional convenience account, configured via environment variables (see
# .env.example) so real credentials never live in source control. If unset,
# no default account is created — everyone just registers normally.
DEFAULT_USERNAME = os.environ.get("SAM_CHAT_DEFAULT_USERNAME")
DEFAULT_PASSWORD = os.environ.get("SAM_CHAT_DEFAULT_PASSWORD")
DEFAULT_DISPLAY_NAME = os.environ.get("SAM_CHAT_DEFAULT_DISPLAY_NAME") or DEFAULT_USERNAME


def _seed_default_user():
    if not DEFAULT_USERNAME or not DEFAULT_PASSWORD:
        return
    with db_cursor() as cur:
        cur.execute("SELECT id FROM users WHERE username = ?", (DEFAULT_USERNAME,))
        if cur.fetchone():
            return
        password_hash, salt = auth.hash_password(DEFAULT_PASSWORD)
        ts = now()
        cur.execute(
            """INSERT INTO users (username, display_name, password_hash, salt, created_at, last_seen)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (DEFAULT_USERNAME, DEFAULT_DISPLAY_NAME, password_hash, salt, ts, ts),
        )


@app.on_event("startup")
def _startup():
    init_db()
    _seed_default_user()


# ---------------------------------------------------------------- schemas --
class RegisterBody(BaseModel):
    username: str = Field(..., min_length=USERNAME_MIN, max_length=USERNAME_MAX)
    password: str = Field(..., min_length=PASSWORD_MIN, max_length=200)
    display_name: str = Field(..., min_length=1, max_length=NAME_MAX)


class LoginBody(BaseModel):
    username: str
    password: str


# ------------------------------------------------------------------ auth ---
def get_token(authorization: str | None = Header(None), token: str | None = Query(None)) -> str:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:]
    if token:
        return token
    raise HTTPException(status_code=401, detail="Missing auth token")


def current_user(tok: str = Depends(get_token)) -> dict:
    user = auth.get_user_by_token(tok)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


def public_user(row: dict) -> dict:
    return {
        "username": row["username"],
        "display_name": row["display_name"],
        "avatar_url": row["avatar_url"],
        "is_online": bool(row["is_online"]),
        "last_seen": row["last_seen"],
    }


def attachment_payload(row: dict):
    if not row.get("attachment_url"):
        return None
    return {
        "url": row["attachment_url"],
        "name": row["attachment_name"],
        "type": row["attachment_type"],
        "size": row["attachment_size"],
    }


# -------------------------------------------------------------- api: auth --
@app.post("/api/register")
def register(body: RegisterBody):
    username = body.username.strip().lower()
    if not username.replace("_", "").replace(".", "").isalnum():
        raise HTTPException(400, "Username may only contain letters, numbers, '.' and '_'")

    with db_cursor() as cur:
        cur.execute("SELECT id FROM users WHERE username = ?", (username,))
        if cur.fetchone():
            raise HTTPException(400, "That username is already taken")

        password_hash, salt = auth.hash_password(body.password)
        ts = now()
        cur.execute(
            """INSERT INTO users (username, display_name, password_hash, salt, created_at, last_seen)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (username, body.display_name.strip(), password_hash, salt, ts, ts),
        )
        user_id = cur.lastrowid

    token = auth.create_session(user_id)
    return {"token": token, "user": {"username": username, "display_name": body.display_name.strip(), "avatar_url": None}}


@app.post("/api/login")
def login(body: LoginBody):
    username = body.username.strip().lower()
    with db_cursor() as cur:
        cur.execute("SELECT * FROM users WHERE username = ?", (username,))
        row = cur.fetchone()
    if not row or not auth.verify_password(body.password, row["salt"], row["password_hash"]):
        raise HTTPException(401, "Incorrect username or password")

    token = auth.create_session(row["id"])
    return {"token": token, "user": public_user(row)}


@app.post("/api/logout")
def logout(tok: str = Depends(get_token)):
    auth.delete_session(tok)
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return public_user(user)


@app.post("/api/me/avatar")
async def upload_avatar(file: UploadFile = File(...), user: dict = Depends(current_user)):
    contents = await file.read()
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, "Image is too large (max 15 MB)")
    if (file.content_type or "") not in ALLOWED_AVATAR_TYPES:
        raise HTTPException(400, "Please upload a PNG, JPEG, GIF or WEBP image")

    ext = Path(file.filename or "").suffix[:10] or ".png"
    stored_name = f"{user['id']}_{uuid.uuid4().hex}{ext}"
    (AVATARS_DIR / stored_name).write_bytes(contents)
    avatar_url = f"/uploads/avatars/{stored_name}"

    with db_cursor() as cur:
        cur.execute("UPDATE users SET avatar_url = ? WHERE id = ?", (avatar_url, user["id"]))

    return {"avatar_url": avatar_url}


# ---------------------------------------------------------- api: uploads ---
@app.post("/api/upload")
async def upload_attachment(file: UploadFile = File(...), user: dict = Depends(current_user)):
    contents = await file.read()
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, "File is too large (max 15 MB)")
    if not contents:
        raise HTTPException(400, "File is empty")

    ext = Path(file.filename or "").suffix[:10]
    stored_name = f"{uuid.uuid4().hex}{ext}"
    (UPLOADS_DIR / stored_name).write_bytes(contents)

    kind = "image" if (file.content_type or "").startswith("image/") else "file"
    return {
        "url": f"/uploads/{stored_name}",
        "name": file.filename or stored_name,
        "type": kind,
        "mime": file.content_type,
        "size": len(contents),
    }


# ------------------------------------------------------------ api: users ---
@app.get("/api/users")
def list_users(user: dict = Depends(current_user)):
    with db_cursor() as cur:
        cur.execute("SELECT * FROM users WHERE id != ? ORDER BY display_name", (user["id"],))
        others = [dict(r) for r in cur.fetchall()]

        contacts = []
        for other in others:
            cur.execute(
                """SELECT text, created_at, sender_id, attachment_url, attachment_type FROM messages
                   WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
                   ORDER BY created_at DESC LIMIT 1""",
                (user["id"], other["id"], other["id"], user["id"]),
            )
            last = cur.fetchone()
            cur.execute(
                "SELECT COUNT(*) AS c FROM messages WHERE sender_id = ? AND recipient_id = ? AND seen = 0",
                (other["id"], user["id"]),
            )
            unread = cur.fetchone()["c"]

            if last and last["attachment_url"] and not last["text"]:
                preview = "Photo" if last["attachment_type"] == "image" else "File"
            else:
                preview = last["text"] if last else None

            contact = public_user(other)
            contact["unread"] = unread
            contact["last_message"] = preview
            contact["last_message_at"] = last["created_at"] if last else None
            contact["last_message_mine"] = bool(last and last["sender_id"] == user["id"])
            contacts.append(contact)

    contacts.sort(key=lambda c: c["last_message_at"] or 0, reverse=True)
    return contacts


# --------------------------------------------------------- api: messages ---
@app.get("/api/messages/{other_username}")
def get_messages(other_username: str, user: dict = Depends(current_user)):
    other_username = other_username.strip().lower()
    with db_cursor() as cur:
        cur.execute("SELECT * FROM users WHERE username = ?", (other_username,))
        other = cur.fetchone()
        if not other:
            raise HTTPException(404, "User not found")

        cur.execute(
            """SELECT * FROM messages
               WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
               ORDER BY created_at ASC""",
            (user["id"], other["id"], other["id"], user["id"]),
        )
        rows = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "UPDATE messages SET seen = 1 WHERE sender_id = ? AND recipient_id = ? AND seen = 0",
            (other["id"], user["id"]),
        )

    return [
        {
            "id": r["id"],
            "from": user["username"] if r["sender_id"] == user["id"] else other["username"],
            "text": r["text"],
            "created_at": r["created_at"],
            "mine": r["sender_id"] == user["id"],
            "seen": bool(r["seen"]),
            "attachment": attachment_payload(r),
        }
        for r in rows
    ]


# -------------------------------------------------------------- websocket --
@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket, token: str = Query(...)):
    user = auth.get_user_by_token(token)
    if not user:
        await websocket.close(code=4401)
        return

    await manager.connect(user["id"], websocket)
    try:
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type")

            if msg_type == "typing":
                to_username = str(data.get("to", "")).strip().lower()
                if not to_username:
                    continue
                with db_cursor() as cur:
                    cur.execute("SELECT id FROM users WHERE username = ?", (to_username,))
                    recipient = cur.fetchone()
                if recipient:
                    await manager.send_to_user(recipient["id"], {"type": "typing", "from": user["username"]})
                continue

            if msg_type != "message":
                continue

            to_username = str(data.get("to", "")).strip().lower()
            text = str(data.get("text", "")).strip()

            raw_attachment = data.get("attachment")
            attachment = None
            if isinstance(raw_attachment, dict) and str(raw_attachment.get("url", "")).startswith("/uploads/"):
                size = raw_attachment.get("size")
                attachment = {
                    "url": str(raw_attachment["url"])[:300],
                    "name": str(raw_attachment.get("name", ""))[:200],
                    "type": "image" if raw_attachment.get("type") == "image" else "file",
                    "size": int(size) if isinstance(size, (int, float)) else None,
                }

            if not to_username or (not text and not attachment) or len(text) > MESSAGE_MAX:
                continue

            with db_cursor() as cur:
                cur.execute("SELECT * FROM users WHERE username = ?", (to_username,))
                recipient = cur.fetchone()
                if not recipient:
                    continue
                ts = now()
                cur.execute(
                    """INSERT INTO messages
                       (sender_id, recipient_id, text, created_at, attachment_url, attachment_name, attachment_type, attachment_size)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        user["id"], recipient["id"], text, ts,
                        attachment["url"] if attachment else None,
                        attachment["name"] if attachment else None,
                        attachment["type"] if attachment else None,
                        attachment["size"] if attachment else None,
                    ),
                )
                msg_id = cur.lastrowid

            payload = {
                "type": "message",
                "id": msg_id,
                "from": user["username"],
                "to": to_username,
                "text": text,
                "created_at": ts,
                "attachment": attachment,
            }
            await manager.send_to_user(recipient["id"], payload)
            await manager.send_to_user(user["id"], payload)
    except WebSocketDisconnect:
        pass
    finally:
        if websocket.client_state != WebSocketState.DISCONNECTED:
            try:
                await websocket.close()
            except Exception:
                pass
        await manager.disconnect(user["id"], websocket)


# ------------------------------------------------------------ static site --
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")
app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
