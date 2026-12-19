# pxd Hermes

Unofficial desktop (Windows, Electron) and Android (Flutter) clients for a
[Hermes Agent](https://github.com/NousResearch/hermes-agent) server. Not affiliated with Nous Research.

Both apps talk to Hermes's documented **API server** (default port 8642):

- Chats: list, open, rename, delete, start new
- Streaming replies with live tool activity, and a Stop button
- Approve or deny risky commands from the app (`Allow once`, `This chat`, `Always`, `Deny`)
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
