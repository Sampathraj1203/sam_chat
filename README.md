# sam_chat

A private, WhatsApp-styled chat app for you and your friends. Python (FastAPI + WebSockets) backend with SQLite storage, plain HTML/CSS/JS frontend — no Node.js or build step required.

## Features

- Sign up / log in with a username + password
- See every registered friend in a sidebar, with last message preview, unread count, and online / last-seen status
- Real-time 1:1 messaging over WebSockets, with live typing indicators
- Photo and file sharing — attach an image (shown inline) or any file (downloadable card) to a message
- Custom profile photos — click your own avatar to upload one
- Emoji picker built into the message composer
- Light/dark theme toggle (remembers your choice, also respects your OS preference on first visit)
- Sound + desktop notifications for new messages when the app isn't focused (browser will ask permission once)
- Chat history stored in SQLite (`sam_chat.db`) so it survives restarts
- Sent/seen ticks, date separators, entrance animations, responsive layout (usable on phones)

## Run it

```bash
cd D:\sam_chat
.venv\Scripts\python.exe run.py
```

Then open **http://localhost:8000** in your browser and create an account.

By default the server listens on `0.0.0.0:8000`, so anyone on the same Wi-Fi/LAN can reach it at `http://<your-computer's-LAN-IP>:8000`. To restrict it to just this machine, run:

```bash
.venv\Scripts\python.exe run.py --host 127.0.0.1
```

## Letting friends outside your network in

Running locally only works for people on the same network as your PC. To let friends chat with you from anywhere over the internet, you need to deploy this to a server (a small VPS, Render, Railway, Fly.io, etc.) and put it behind HTTPS — that's a separate step from this build. Ask when you're ready and we can set that up.

## How accounts work

- Anyone who has the app's URL can sign up with a username, display name, and password (open signup — no invite needed).
- Every registered user automatically appears in every other user's contact list — there's no separate "add friend" step.
- Passwords are hashed (PBKDF2-SHA256, salted) before being stored — never stored in plain text.

### Optional: a default account seeded on first run

If you want one account to already exist the moment the server starts (handy for your own personal account), copy `.env.example` to `.env` and fill in a username/password:

```
SAM_CHAT_DEFAULT_USERNAME=yourname
SAM_CHAT_DEFAULT_PASSWORD=a-real-password
SAM_CHAT_DEFAULT_DISPLAY_NAME=Your Name
```

`.env` is gitignored — it never gets committed, so your real credentials stay off GitHub even though this repo is public. Leave `.env` out entirely and no default account is created; everyone just signs up normally.

## Project layout

```
sam_chat/
  backend/
    main.py        FastAPI app: REST API + WebSocket endpoint + serves the frontend
    database.py     SQLite schema + connection helper
    auth.py         Password hashing + session tokens
    realtime.py      WebSocket connection manager (live delivery, presence, typing)
    requirements.txt
  frontend/
    index.html      Auth screen + chat shell
    css/style.css    WhatsApp-styled UI, light + dark themes
    js/app.js        All client-side logic (no framework, no build step)
  run.py            Entry point: python run.py [--host] [--port] [--reload]
  sam_chat.db       Created automatically on first run
  uploads/          Shared images/files (and uploads/avatars/ for profile photos)
```

## Current scope / not yet built

- 1:1 chats only — no group chats yet
- No voice notes
- No "forgot password" flow — if you lose a password, a new account is the only recovery for now
- No message search

Tell me if you want any of these added next.
