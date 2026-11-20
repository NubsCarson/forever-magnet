# Contributing to Forever Magnet

Reports and patches that improve archive recovery, workspace sharing, RPC compatibility, or the local demo are welcome. For a bug report, include the app version or commit, browser, Solana cluster, steps to reproduce, and expected and observed results. Use a small file you can share publicly and redact RPC credentials and wallet details before posting logs.

Read the affected [story and rules](spec/index.md) before editing behavior. Update the smallest relevant story and Quint rules when behavior changes. Use the pinned [Vibestack workflow](https://github.com/lalalune/vibestack/tree/fbe50f6067c96c7179b53d92018ccf5abde2d24a) and exercise the behavior in the [browser](forevermagnet/web/HOSTING.md) or [Surfpool demo](demo/surfpool/README.md). Include the checks you ran in your pull request and leave spec acceptance to the project reviewer. See [AGENTS.md](AGENTS.md) for the repository's development instructions.

Use disposable Surfpool wallets for write tests. Keep changes focused and preserve compatibility with published archives and workspace links. Submit your original contributions under the [MIT License](LICENSE) and preserve the licenses and notices for any third-party material you include.
