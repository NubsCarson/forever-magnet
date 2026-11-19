# Development

Use the [Vibestack spec workflow](https://github.com/lalalune/vibestack/tree/fbe50f6067c96c7179b53d92018ccf5abde2d24a) for new work. Record stories and reviewable Quint rules under [spec/](spec/index.md), validate them with Quint, and exercise the affected behavior through the Rust gateway or browser as appropriate. Run Vibestack's check pipeline when configured. Record exactly which checks ran and leave spec acceptance to the user.

Keep the archive format and IQ integration compatible with existing inscriptions. Use generated, local-only wallets for development.
