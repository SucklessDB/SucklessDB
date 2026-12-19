# SucklessDB

![img](./public/web-app-manifest-192x192.png)

Lightweight, fast and easy to use database client.

> [!WARNING]  
> Development in progress

## Development

1. First install [prerequisites](https://v2.tauri.app/start/prerequisites/) for Tauri development specific fo your OS.
2. Install required `nodejs` version `v24.5.0` (just type `nvm install`).
3. Make sure you have available [pnpm](https://pnpm.io/installation) package manager.
4. Clone the repository

```bash
git clone git@github.com:SucklessDB/SucklessDB.git
cd SucklessDB
```

5. Install dependencies

```bash
pnpm install
```

6. Start development server

```bash
pnpm dev
```

Window with SucklessDB should appear.

On macOS the development build is signed with your Apple Development certificate, if you have one (Xcode creates it
under Settings → Accounts). Without it, macOS refuses to show saved passwords to the app after every Rust change.

## Tests

Tests that talk to a database need the servers from `src-tauri/tests/compose.yaml`, so start Docker first:

```bash
docker compose -p sdb-test -f src-tauri/tests/compose.yaml up -d --wait
```

| What | Command |
| --- | --- |
| Frontend logic | `pnpm fe:test --watch=false --browsers=ChromeHeadless` |
| Backend, with both databases and SSH | `cd src-tauri && cargo test -- --include-ignored` |
| The whole app in Chrome, with the real backend | `pnpm fe:build && pnpm e2e:bridge && pnpm e2e` |

A failed end-to-end step leaves a screenshot in `e2e/failures`.

---

### Join our [Discord](https://discord.gg/nXsZZ5wve9) server for support and discussions.

