# Development

Use the [Vibestack spec workflow](https://github.com/lalalune/vibestack/tree/b7f1827be748d4a97aee094d9961371d553012a7) for new work. Record stories and reviewable Quint rules under [spec/](spec/index.md), validate them with Quint, and exercise the affected behavior through the Rust gateway or browser as appropriate. Run Vibestack's check pipeline when configured. Record exactly which checks ran and leave spec acceptance to the user.

Keep the archive format and IQ integration compatible with existing inscriptions. Use generated, local-only wallets for development.
