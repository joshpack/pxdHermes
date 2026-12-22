# pxd Hermes

Unofficial desktop (Windows, Electron) and Android (Flutter) clients for a
[Hermes Agent](https://github.com/NousResearch/hermes-agent) server. Not affiliated with Nous Research.

Both apps talk to Hermes's documented **API server** (default port 8642):

- Chats: list, open, rename, delete, start new
- Streaming replies with live tool activity, and a Stop button
- Approve or deny risky commands from the app (`Allow once`, `This chat`, `Always`, `Deny`)
- **Allow all** switch in the message bar: answers every approval in that chat for you (with `This chat`, never `Always`). It is kept per chat in this app; click it again to be asked again
- Dictation: the mic button turns your voice into text in the message box. Speech-to-text runs on your computer (Whisper `base.en`); the model (about 80 MB) downloads once, on first use. Nothing is sent until you press Send
- Scheduled jobs: list, add, run now, pause/resume, delete
- Skills and toolsets (read-only)
- Optional Cloudflare Access service-token headers, for reaching Hermes through a Cloudflare Tunnel

## Server setup

In `~/.hermes/.env` on the Hermes machine:

```
API_SERVER_ENABLED=true
API_SERVER_KEY=<long random key>
# Only if the apps connect over the network rather than through a tunnel on the same host:
# API_SERVER_HOST=0.0.0.0
```

Then restart the gateway (`hermes gateway restart`). Check it with `curl http://<host>:8642/health`.

**The API server can run terminal commands.** Never expose port 8642 to the internet directly.
To reach it from anywhere, use a Cloudflare Tunnel with a Cloudflare Access application in front of
the hostname, a **Service Auth** policy, and a service token. Enter the token's client ID and secret
in the apps' settings; they send `CF-Access-Client-Id` / `CF-Access-Client-Secret` on every request.

## Local Claude (desktop)

The desktop app's **Local Claude** section is the same chat, talking to [Claude Code](https://code.claude.com)
on one of your own machines instead of Hermes. Each message runs `claude -p` there over SSH (key sign-in, no
password); nothing else is installed or left running. It keeps the chat's features: streamed replies, tool
activity, approvals (`Allow once`, `This chat`, `Always`, `Deny`), the plan checklist, subagents, Stop, the
model and effort picker, and the plan's 5-hour and weekly usage. Chats are Claude Code's own sessions, so they
can also be resumed in a terminal on that machine.

The machine needs Claude Code signed in (`claude auth login`) and `python3`. Set its SSH host, user, key and
work folder in Settings → Local Claude.

## Desktop (Windows)

```
cd desktop
npm install
npm start          # run
npm test           # API tests against a mock Hermes server
node test/ui-check.js <dir>   # drives the real window against the mock, saves screenshots
npm run dist       # installer in desktop/dist
```

Keys are saved encrypted with Electron `safeStorage` (Windows DPAPI).

## Android

```
cd android
flutter test
flutter build apk --release
```

The APK is in `android/build/app/outputs/flutter-apk/`. Keys are kept in Android encrypted storage.

Tested against Hermes Agent v1.0.7.

## License

MIT
