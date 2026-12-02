# Contributing to Forever Magnet

Reports and patches that improve archive recovery, RPC compatibility, or the local demo are welcome. For a bug report, include the app version or commit, browser, Solana cluster, steps to reproduce, and expected and observed results. Use a small file you can share publicly and redact RPC credentials and wallet details before posting logs.

Read the affected [story and rules](spec/index.md) before editing behavior. Update the smallest relevant story and Quint rules when behavior changes. Use the pinned [Vibestack v0.3.0 workflow](https://github.com/lalalune/vibestack/tree/v0.3.0) and exercise the behavior in the [browser](forevermagnet/web/HOSTING.md) or [Surfpool demo](demo/surfpool/README.md). Include the checks you ran in your pull request and leave spec acceptance to the project reviewer. See [AGENTS.md](AGENTS.md) for the repository's development instructions.

Use disposable Surfpool wallets for write tests. Keep changes focused and preserve compatibility with published archives. Submit your original contributions under the [MIT License](LICENSE) and preserve the licenses and notices for any third-party material you include.

## TypeScript

Run `npm run typecheck` in both `forevermagnet/web` and `demo/surfpool`. The web production build also checks the app, Node scripts, and browser worker. Both packages extend the same strict TypeScript configuration.

Use type-only imports for types, discriminated unions for message and state variants, and `unknown` for untrusted JSON or decoded account data until it has been validated. Use `node --import tsx` for terminal entry points and Vite for the browser.

## Vibestack spec checks

Use Node 26, pnpm, and Dafny 4.11 on PATH for the vendored Vibestack v0.3.0 toolchain (`vendor/vibestack/`, configured in `vibestack.json` as `specs-only`). From the Forever Magnet repo root, run:

```sh
pnpm install
pnpm doctor
pnpm check
```

This runs the model, simulation, replay, proof, and review stages without interfering with `forevermagnet/web`, `demo/surfpool`, or the Rust workspace. Run the Rust tests, web typecheck/tests/build, and browser or Surfpool tests separately to verify the application. Leave spec acceptance to the project reviewer.
