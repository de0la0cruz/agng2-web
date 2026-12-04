# agng2-web

Local owner station web app for AGNG2.

## What it is

A Next.js app (with Better Auth sign-in) for the local owner station: chat, corpus, runs, synthesis, settings, an owner console, cloud-control views, and handshake-ops. API routes under `app/api` cover auth, chat, corpus, documents, Dropbox sync, runs, synthesis, health, and cloud-control commands and owner exports. `lib/` holds the server logic and its unit tests, and `scripts/` includes the owner-console generator scripts.

## Source and scope

This repository is a sanitized, single-folder extract of the `apps/web` sub-app from the private AGNG2 monorepo, published for peer review.

- It starts from a fresh git history; no history from the private repo is included.
- Workspace packages it depends on (`@agng/*`, declared as `workspace:*` in `package.json`) are **not** included, so it will not install or build on its own.
- Excluded on purpose: environment files, keys and credentials, build output, logs, local runner scripts and execution logs, ledger contents, and anything tied to a specific machine.
- Absolute host paths in the original were replaced with placeholders (`/Users/example-operator`). Paths under `/private/tmp` are the original app's fixed macOS runtime locations, kept as written.

## Status

Not green and not live. See [`STATUS.json`](./STATUS.json). Nothing here claims a green or live state.
