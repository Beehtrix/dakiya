# fiberline-desktop

Desktop app for Fiberline, the internal API client. Rust and Tauri v2, Windows first.

## Status

The MVP is built: sign-in through Authelia, workspaces, collections and folders, requests with every body type (none, raw, x-www-form-urlencoded, form-data, binary), variables and environments, sharing, user admin, console, a code snippet sidebar and over-the-air updates. See [HANDOFF.md](../HANDOFF.md) for details and what is not yet checked.

- **Code snippets:** the `</>` button beside Send opens a sidebar with the request as cURL, Node.js (fetch), Python (requests) or Bash. Secret variables and Auth credentials show as `YOUR_...` placeholders unless "Include secret values" is ticked.
- **Updates:** release builds check the signed feed in the public `fiberline-downloads` repo after sign-in. Menu > Check for updates. Dev builds never update. Releases are made by `fiberline-release`.

## Layout

```
src/                 Frontend: plain HTML, CSS and JS (no bundler)
  snippets.js        Code snippet generators (pure functions, tested in Node)
  xml.js             XML colouring, checker and Beautify (pure functions, tested in Node)
tests/               `node tests/snippets.test.js`, `node tests/xml.test.js`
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
