# fiberline-desktop

Desktop app for Fiberline, the internal API client. Rust and Tauri v2, Windows first.

## Status

Scaffold only. The UI shell and the request command work. Sign-in, workspace sync and the updater are not built yet.

Working now:
- Request builder: method, URL, query params, headers, body (none, raw, x-www-form-urlencoded), auth (none, bearer, basic).
- Response viewer: body with JSON pretty-print, and headers.
- `send_request` command in Rust (http and https only, 30 s timeout).

Not yet:
- Form-data uploads, binary bodies, collection variables and environments.
- Login through Authelia, and sync with `fiberline-backend`.
- Auto-update (`tauri-plugin-updater`). Needs the signing key from `fiberline-release`.

## Layout

```
src/                 Frontend: plain HTML, CSS and JS (no bundler)
src-tauri/           Rust backend (Tauri v2)
  src/main.rs        Commands, including send_request
  tauri.conf.json    App config, window, CSP, bundle
  capabilities/      Permissions for the webview
  icons/             Placeholder icons. Replace with `cargo tauri icon <png>`
```

The frontend is plain files on purpose. This machine has Node 16, which is too old for current bundlers and the Tauri CLI. Add a bundler (Vite) when Node is upgraded or when the UI outgrows plain JS.

## Prerequisites (Windows)

- Rust (stable), installed with `rustup`. The MSVC toolchain and the "Desktop development with C++" workload from Visual Studio Build Tools.
- WebView2 runtime (already on Windows 11).
- Tauri CLI: `cargo install tauri-cli --version "^2" --locked`

## Run

```powershell
cd fiberline-desktop\src-tauri
cargo tauri dev
```

## Build

```powershell
cd fiberline-desktop\src-tauri
cargo tauri build
```

The installer goes to `src-tauri\target\release\bundle\nsis\`.

## Notes

- The app runs `send_request` in Rust, so requests are not limited by browser CORS rules.
- Secrets typed into auth fields live only in memory for now. Encrypted storage comes with persistence.
