# Codex instructions

- WeDex/Sonora is a native music player for Windows and Android, written in Rust with `eframe`/`egui`; audio uses `rodio`/Symphonia and CPAL. Android uses a small Java `GameActivity`/MediaSession adapter.
- Read [docs/HANDOFF.md](docs/HANDOFF.md) for the current development snapshot before continuing work across chats.
- Main app: `src/`; Android adapter/build: `android/`; multi-account VPS service and protocol: `crates/wedex-cloud/`; Windows VPS administrator: `crates/wedex-master/`; SSH provisioning: `crates/wedex-provision/`; updater: `crates/wedex-update/`.
- UI screens and interaction: `src/glass/`; providers: `src/providers/`; playback: `src/audio/`; local state and profiles: `src/store.rs`, `src/store/`; sync clients: `src/cloud/`.

## Constraints

- Treat the current code and user data as authoritative; inspect relevant paths and `git status` before editing. Never bulk-stage, overwrite, or remove existing user changes or untracked files.
- Never commit credentials, signing keys, `.local/`, generated `dist/`, or personal app data. Do not repeat secrets from previous chats. Stage named files explicitly.
- Keep service credentials in the platform credential store/encrypted account vault. Redact errors before logging/exporting; share only an explicit diagnostic snapshot.
- The root package is the music app. VPS server, WeDex Master, and Android have separate release versions; update only the components required by a change.
- Preserve account isolation and existing local databases. MP3/cache files are device-local; library sync sends metadata/favorites, not audio files.
- Keep Medeo first in UI font families; Noto is fallback. Current CJK font outlines must remain parser-compatible and every derived font hash must match `assets/fonts/noto/SOURCES.json`.
- Android audio focus, user volume, track crossfade, and remote-PC playback are distinct paths; preserve manual-pause semantics and do not duck the remote PC when the phone gets a notification.
- Use `docs/ANDROID.md`, `docs/ACCOUNTS.md`, `docs/VPS_SETUP.md`, and `docs/ARCHITECTURE.md` for their detailed subsystem behavior instead of copying it into this file.

## Commands (PowerShell)

- Run Windows app: `cargo run --bin sonora`
- Build app and Master: `cargo build --release --locked --workspace --bin sonora --bin wedex-master`
- Tests: `cargo test --workspace --locked`
- Lint/format: `cargo clippy --workspace --all-targets --locked -- -D warnings`; `cargo fmt --all -- --check`
- Build Android universal APK: `python tools/build_android.py` (toolchain setup and requirements are in `docs/ANDROID.md`)
- Package local Windows release: `./scripts/package.ps1`
- Build Linux VPS service: `python tools/build_server.py` (see tool prerequisites in its header and `docs/VPS_SETUP.md`)
- GitHub release workflows are tag-triggered; inspect `.github/workflows/` before publishing. Android publishing also depends on repository variables/secrets.
