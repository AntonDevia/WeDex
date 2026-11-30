# WeDex development handoff

## PROJECT

WeDex/Sonora is an open-source native music player for Windows and Android. Yandex Music Wave supplies the primary recommendations; Last.fm is fallback. Search spans Yandex, Hitmo, SoundCloud and YouTube Music; playback resolves preferred audio to Hitmo when available, with local cache/offline playback. Includes microphone recognition, lyrics/Zen, equalizer, favorites, listening history, themes and device remote control.

## ARCHITECTURE

- Rust workspace root (`Cargo.toml`, currently app `0.12.1`). `src/app.rs` connects application state, providers, playback, storage and native UI.
- `src/providers/{wave,lastfm,external}.rs`: recommendation and catalog adapters. `src/audio/engine.rs` owns playback sinks/prefetch; `src/audio/focus.rs` and `ramp.rs` separate interruption fades from user volume and track crossfade.
- `src/glass/` renders the Figma-derived UI; key paths: `mod.rs`, `layout.rs`, `render.rs`, `ambient.rs`, `mobile_motion.rs`, `lyrics_view.rs`. `src/branding.rs` registers Medeo and fallback faces from `src/font_fallback.rs` / `assets/fonts/noto/`.
- Android lifecycle, JNI and diagnostic sharing: `src/android.rs`; Android audio focus, foreground playback and MediaSession: `android/app/src/main/java/app/wedex/music/{WeDexActivity,PlaybackService}.java`. FileProvider allowlist: `android/app/src/main/res/xml/update_paths.xml`.
- Local accounts, profiles and SQLite: `src/store.rs`, `src/store/`; desktop/mobile cloud sync: `src/cloud/`. Server-side account registry, per-account data, WebSocket control and HTTPS catalog proxy: `crates/wedex-cloud/`. Administrator VPS UI and SSH deployment: `crates/wedex-master/`; installer primitives: `crates/wedex-provision/`.
- Diagnostic log implementation: `src/diagnostics.rs`; Android log is private app data (`files/WeDex-errors.log`) and the share action exports a redacted snapshot.

## IMPLEMENTED

- Current app release is **0.12.1**, published for Windows and Android. Android universal APK contains ARM64 and x86_64 and retains the existing signing certificate. VPS service and WeDex Master remain **0.12.0**; this app update does not require VPS changes.
- Android notification ducking/focus handling: notification duck reduces audio smoothly over 0.2 s and restores it over 0.2 s; transient/permanent interruptions fade before pausing. Manual pause stays paused on focus return. Phone focus events do not change the remotely controlled PC volume.
- Forty-four embedded Noto fallback faces cover CJK, many other scripts, math/music/symbols and monochrome emoji; Medeo remains primary. The CJK face was converted/subset for the current Rust font parser while preserving its Unicode cmap. Source revisions, notices and hashes are in `assets/fonts/noto/SOURCES.json` and neighboring license files.
- Android diagnostics rotate at about 1 MiB, cap a record at 64 KiB and redact service keys. Rust panics and Java uncaught exceptions record bounded identifying details. Settings share an explicit snapshot via Android chooser; logs/accounts are not directly exposed by FileProvider.
- Recent release checks: workspace 165 passed / 17 ignored; muted audio-engine test passed; Android API 35 instrumentation 4/4; local Android APK signature, alignment and both ABIs checked; GitHub workflows succeeded. No physical phone was connected for this release.

## CURRENT TASK

The preceding code task is implemented and released as 0.12.1. The current request is documentation-only context transfer. Do not reopen the audio/font implementation unless user testing finds a regression. The last remaining product validation is real-device Android testing of notification ducking/focus transitions and visible CJK/symbol fallback.

## DECISIONS

- Primary recommendation is Yandex Wave; Last.fm is fallback. A search/favorite can seed Sonora, while audio resolution can choose Hitmo; keep recommendation identity separate from the chosen audio source.
- Keep app and administrator tool separate: regular accounts cannot provision or update the shared VPS. Shared server data is account-scoped; MP3/cache files remain on devices.
- Favorites and listening metadata sync; audio files and user playlists do not. Preserve the legacy local database and encrypted credential handling.
- Keep application error UI generic and detailed diagnostics local. Export only a redacted copy after an explicit user action.
- Font selection uses Medeo first and Noto fallback. “Many scripts” is accurate; complete Unicode coverage, complex-script shaping, bidirectional layout and composed/color emoji are not guaranteed.

## ISSUES

- Actual Android notification/call behavior was not exercised on a physical phone. Android API/device policies may differ; ask user to install 0.12.1 and reproduce before changing the focus logic.
- Physical-device rendering of the new fallback fonts is also unverified. Windows mobile-size preview showed CJK rendering; API 35 emulator cold-start/share path was checked, but did not establish every Android glyph visually.
- Noto coverage is finite; RTL/Indic shaping and all possible symbols/emoji remain unsupported or unverified.
- The repo has a pre-existing untracked `yandex-audio-replacer/` directory. It was not inspected or modified; preserve it and do not stage it.

## NEXT STEPS

1. Have the user install the already-published Android 0.12.1 and test music under a notification, then test a call/transient interruption, quick focus return, and a manually paused track.
2. Ask for the exported log if any case fails. Inspect timestamps/context first; never request credentials or the full application data directory.
3. On that phone, inspect Chinese/Japanese/Korean text, rare symbols and emoji. Record exact missing codepoints before adding fonts; avoid claiming complete Unicode coverage.
4. Only if reproduced, patch the narrow Android audio/font path, add focused regression coverage, update version/release notes and publish the affected platform.

## WARNINGS

- Do not rotate app/server signing keys, replace account databases, reset profiles or overwrite local user data during routine work.
- Do not bundle secrets or `.local/`, `.telegram-inbox/`, `dist/`, generated APK/license staging, or the pre-existing untracked folder. Check status and stage explicit paths.
- Do not edit Figma as part of ordinary implementation; current task does not request design work. Do not create ZIPs unless requested.
- Before publishing, check the component's version and workflow conditions. Android release needs the existing signing secrets; VPS/Master versions are independent of the root app.
- Detailed operational contracts live in `docs/ARCHITECTURE.md`, `docs/ACCOUNTS.md`, `docs/ANDROID.md`, `docs/ANDROID_VALIDATION.md`, `docs/VPS_SETUP.md`, `docs/LIBRARY_SYNC.md`, and `docs/UPDATES.md`.
