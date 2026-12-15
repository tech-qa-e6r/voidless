# Contributing to Voidless

Thanks for helping. A few rules keep the project healthy.

## Before you start
- **Bugs:** open an issue with steps to reproduce, your OS (macOS / Windows) and the Voidless version (Settings → About).
- **Features:** open an issue first and describe the use case — Voidless deliberately stays small, so not every feature fits.

## Setup
See "Build from source" in the [README](README.md). Read [`alt-text-editor/CLAUDE.md`](alt-text-editor/CLAUDE.md) — it lists the architecture and the pitfalls that already cost hours.

## Pull requests
- One change per pull request, with a clear description of what and why.
- Must pass, from `alt-text-editor/`: `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint`.
- New pure logic (parsers, utilities) comes with a test in `autotests/unit/`.
- Works on **both macOS and Windows** — paths, shortcuts, line endings.
- New UI text goes through `t()` with a Russian translation in `src/locales/ru.ts` (the i18n test checks it).
- Comments and commit messages in English.

## Dependencies
Every package ends up in the app or in the release build, so each one is a decision.
- **No new or updated dependencies without an issue first.** Say what it's for and why the code can't do without it.
- Pull requests don't touch `alt-text-editor/pnpm-lock.yaml`, `alt-text-editor/src-tauri/Cargo.lock` or `allowBuilds` in `alt-text-editor/pnpm-workspace.yaml` unless that was agreed in the issue — the maintainer regenerates them.
- Use **pnpm 11 or newer** and install with `pnpm install --frozen-lockfile`. Never npm or npx: run local tools with `pnpm exec <tool>`.
- Once a dependency change is agreed, regenerate the license list: `node scripts/third-party-licenses.mjs`.

## License
By contributing, you agree that your contribution is licensed under the [GPL-3.0](LICENSE), the same license as the project.
