English | [中文](README.zh.md)

# agentgo

Use and manage multiple AI coding agents in one place — on desktop and mobile.

agentgo brings Claude Code, Codex, Gemini, opencode, Qwen, Kimi, DeepSeek, and more into a single workspace. Manage projects and sessions on your computer, switch models within a conversation, and continue the same work from your phone.

## Features

- **One workspace for every agent** — Chat with Claude Code, Codex, Gemini CLI, opencode, Qwen Code, Kimi CLI, and DeepSeek Harness through one interface, with streaming responses, permission prompts, interruption, and plan approval.
- **Switch agent CLIs mid-session** — Move from Claude Code to Codex or another installed agent without starting a new conversation. The conversation history is kept, context is carried over to the new agent, and an available model is chosen automatically if the current one is not supported.
- **Switch models per session** — Change the model and reasoning effort from one turn to the next without losing context. Add your own providers, or let the built-in model gateway translate between Anthropic, OpenAI, and Gemini protocols.
- **Projects, branches, and worktrees** — Register local projects, create and use Git branches or worktrees, and keep sessions tied to their project. Review changed files and Git status alongside the conversation.
- **Desktop and mobile, one workflow** — Use the Electron desktop app or the iOS and Android apps. Pair a phone by scanning a QR code or entering a credential, switch between multiple computers, and pick sessions back up after a disconnect. The relay only forwards encrypted traffic; pairing keys stay on your devices.
- **Agents and providers under control** — Detect, install, upgrade, and choose the default version of agent CLIs. Manage model providers and see token usage and turn statistics.
- **Self-hosted and ready to distribute** — Run your own Go + MySQL server with GitHub sign-in (optionally limited to organization members). Installers for desktop and mobile and online updates with integrity checks are included.

## Feedback and contributions

If you have a product suggestion or run into a bug, please open an issue to let us know. We genuinely welcome feedback from the community and take every suggestion and report seriously. If you'd like to improve agentgo yourself, pull requests are always welcome — we'd love to make it better together with you.

You're also welcome to scan the QR code below to join the discussion group and connect with the developers and other users:

<img src="assets/discussion-group.jpg" alt="Discussion group QR code" width="200">

## Self-hosting the server

You can also run the agentgo server (Go + MySQL) on your own server or locally. Docker Engine and Docker Compose v2.17+ are required.

1. **Create a GitHub OAuth App** — Under GitHub **Settings → Developer settings → OAuth Apps**, create an app and enable **Enable Device Flow**. Note the Client ID (no Client secret is needed, and the callback URL is not used for sign-in).
2. **Configure the server** — `deploy/.env` is not committed: copy the template with `cp deploy/.env.example deploy/.env` (or let `./deploy-server.sh` create it on first run), then edit `deploy/.env` and set `AGENTGO_GITHUB_CLIENT_ID`. For public deployments, set `AGENTGO_SERVER_PRODUCTION=1`, generate `AGENTGO_SERVER_JWT_SECRET` with `openssl rand -hex 32`, and change the MySQL passwords. See [`deploy/.env.example`](deploy/.env.example) for all settings, including organization restrictions, bind address, update checks, and COS file storage.
3. **Start** — From the repository root, run `./deploy-server.sh` to build the image and start the server and MySQL; use `./deploy-server.sh ps|logs|down` to manage them, and re-run the script after pulling updates. The server listens on `http://<host>:10000` by default (health check at `/healthz`).
4. **Connect clients** — In the desktop app, open **Settings → Server**, enter the server address, and sign in with GitHub. On mobile, scan the QR code or paste the login credential from **Settings → Mobile access** on the desktop; the credential includes the server address.

## Development

Prerequisites: Node.js 24 (see `.nvmrc`), pnpm, and Docker for the local server. Android and iOS builds also need the corresponding platform toolchains.

Install dependencies once:

```bash
nvm use
pnpm install
```

Before the first server start, copy `deploy/.env.example` to `deploy/.env` (or let `./deploy-server.sh` create it) and set `AGENTGO_GITHUB_CLIENT_ID`.

### Scripts

- `./deploy-server.sh` — Build and start the local Go server and MySQL; use `ps`, `logs`, or `down` to inspect or stop them.
- `./dev-desktop.sh` — Build the local daemon and start the desktop app in development mode; `--clear-data` resets local daemon data.
- `./dev-android.sh` — Build and launch the Android app on an emulator or connected device; supports `--release`, `--device <serial>`, and `--clear-data`.
- `./dev-ios.sh` — Build and launch the iOS app on a simulator or device; supports `--device` and `--clear-data`, with `./dev-ios-sim.sh` as a simulator shortcut.
- `./build-release.sh` — Build release artifacts: Android APK, macOS dmg, iOS IPA, and Windows and Linux desktop packages; use `--android`, `--macos`, `--ios`, or `--all` to select targets.
- `./install-tart-vm.sh`, `./dev-tart-vm.sh` — Install the desktop app into a Tart macOS virtual machine and fast-refresh it during development.

For full options, see the comment at the top of each script; scripts that support it also accept `--help`. Testing conventions live in [`docs/testing.md`](docs/testing.md), and behavior specifications live in [`openspec/specs/`](openspec/specs/).

## Privacy

### End-to-end encryption

Conversations relayed between desktop and mobile are end-to-end encrypted. Pairing keys stay on your devices, and the relay only forwards ciphertext.

## License

MIT — see [LICENSE](LICENSE).
