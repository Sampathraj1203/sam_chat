"""In-memory WebSocket connection manager for live delivery + presence."""
import asyncio
import json

from fastapi import WebSocket

from database import db_cursor, now


class ConnectionManager:
    def __init__(self):
        self.connections: dict[int, list[WebSocket]] = {}
        self.lock = asyncio.Lock()

    async def connect(self, user_id: int, ws: WebSocket):
        await ws.accept()
        async with self.lock:
            was_offline = user_id not in self.connections or not self.connections[user_id]
            self.connections.setdefault(user_id, []).append(ws)
        if was_offline:
            with db_cursor() as cur:
                cur.execute(
                    "UPDATE users SET is_online = 1, last_seen = ? WHERE id = ?",
                    (now(), user_id),
                )
            await self.broadcast_presence(user_id, True)

    async def disconnect(self, user_id: int, ws: WebSocket):
        went_offline = False
        async with self.lock:
            conns = self.connections.get(user_id, [])
            if ws in conns:
                conns.remove(ws)
            if not conns:
                self.connections.pop(user_id, None)
                went_offline = True
        if went_offline:
            with db_cursor() as cur:
                cur.execute(
                    "UPDATE users SET is_online = 0, last_seen = ? WHERE id = ?",
                    (now(), user_id),
                )
            await self.broadcast_presence(user_id, False)

    async def send_to_user(self, user_id: int, payload: dict):
        async with self.lock:
            targets = list(self.connections.get(user_id, []))
        dead = []
        for ws in targets:
            try:
                await ws.send_text(json.dumps(payload))
            except Exception:
                dead.append(ws)
        if dead:
            async with self.lock:
                for ws in dead:
                    if ws in self.connections.get(user_id, []):
                        self.connections[user_id].remove(ws)

    async def broadcast_presence(self, user_id: int, is_online: bool):
        with db_cursor() as cur:
            cur.execute("SELECT username, last_seen, avatar_url FROM users WHERE id = ?", (user_id,))
            row = cur.fetchone()
        if not row:
            return
        payload = {
            "type": "presence",
            "username": row["username"],
            "is_online": is_online,
            "last_seen": row["last_seen"],
            "avatar_url": row["avatar_url"],
        }
        async with self.lock:
            all_user_ids = list(self.connections.keys())
        for uid in all_user_ids:
            await self.send_to_user(uid, payload)


manager = ConnectionManager()
