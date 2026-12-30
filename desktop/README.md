# dakiya-desktop

Desktop app for Dakiya, the API client. Rust and Tauri v2, targeting Windows and macOS.

## Status

Sign-in (server account or Local Mode), workspaces, collections and folders, requests with every body type (none, raw, x-www-form-urlencoded, form-data, binary), variables and environments, sharing, user admin, console, code snippet sidebar, and signed over-the-air update support are all implemented.

- **Servers:** click **Change…** on the sign-in screen (or **Servers…** in the menu) to add, test, and switch between live, self-hosted, or local backend servers without rebuilding. Saved server profiles are stored in `<app_local_data_dir>/servers.json` (`0o600` on Unix). `DAKIYA_API_URL` and `DAKIYA_AUTH_URL` still override the initial server on launch.
- **Local Mode:** click **Continue without account** on the sign-in screen, or launch with `DAKIYA_LOCAL=1` (`true` also accepted). Workspaces, collections, folders, requests, saved responses, environments, and variables are stored locally in `<app_local_data_dir>/local-data.json` without a backend server. Server-only features (feedback, sharing, workspace visibility, and password change) are hidden while in Local Mode.
- **Code snippets:** the `</>` button beside Send opens a sidebar with the request as cURL, Node.js (fetch), Python (requests) or Bash. Secret variables and Auth credentials show as `YOUR_...` placeholders unless "Include secret values" is ticked.
- **Settings modal (`⌘,` / `Ctrl+,`):** central modal consolidating Appearance (theme mode & colour palettes), Servers, MCP server, Certificate exceptions, Updates, and About.
- **Updates:** signed over-the-air updates (Windows `.exe` and macOS `.app.tar.gz`) are published via GitHub Releases (`latest.json`) using `TAURI_SIGNING_PRIVATE_KEY` in `.github/workflows/release.yml`. Users can toggle automatic startup checks, check manually, install & restart in-app, or download the latest installer manually from GitHub Releases. Dev builds never update.

## Layout

```
src/                 Frontend: plain HTML, CSS and JS (no bundler)
  app.js             Main UI logic
  editing.js         Editor helpers (pure functions, tested in Node)
  snippets.js        Code snippet generators (pure functions, tested in Node)
  xml.js             XML colouring, checker and Beautify (pure functions, tested in Node)
tests/               `node tests/editing.test.js`, `node tests/snippets.test.js`, `node tests/xml.test.js`
src-tauri/           Rust backend (Tauri v2)
  src/main.rs        Tauri commands, including send_request, sessions, and updates
  src/servers.rs     Saved server profiles (`servers.json`) and URL validation
  src/local.rs       Local Mode store (`local-data.json`)
  tauri.conf.json    App config, window, CSP, bundle
  capabilities/      Permissions for the webview
  icons/             App icons (regenerate with `cargo tauri icon <png>`)
```

The frontend is plain HTML, CSS, and JS files with no build step or bundler required.

## Prerequisites

- Rust (stable), installed with `rustup`.
- **Windows:** MSVC toolchain with the "Desktop development with C++" workload from Visual Studio Build Tools, and WebView2 runtime (preinstalled on Windows 11).
- **macOS:** Xcode Command Line Tools (`xcode-select --install`).
- Tauri CLI: `cargo install tauri-cli --version "^2" --locked`

## Run

```sh
cd desktop/src-tauri
cargo tauri dev
```

To start directly in Local Mode:

```sh
DAKIYA_LOCAL=1 cargo tauri dev
```

## Build

```sh
cd desktop/src-tauri
cargo tauri build
```

Bundles are written under `desktop/src-tauri/target/release/bundle/` (NSIS on Windows, `.app` / `.dmg` on macOS).

## Notes

- The app runs `send_request` in Rust, so requests are not limited by browser CORS rules.
- Remembered sign-in sessions are stored in the OS credential store (Windows Credential Manager / macOS Keychain) via `keyring`, never in plain text files.
- Secret values are masked in the UI and code snippet sidebar by default.
