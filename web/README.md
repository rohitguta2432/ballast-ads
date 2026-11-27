# Ballast dashboard

Next.js 16 dashboard and AI planner for [Ballast](../README.md).

```bash
cp .env.example .env.local
pnpm install
pnpm dev          # needs the engine running: cd ../engine && cargo run --release
```

Scripts:

- `pnpm typecheck`, `pnpm lint`, `pnpm build`
- `pnpm meta:tools` prints the tools Meta's Ads MCP server exposes to your token
- `pnpm video` renders `/promo` to a 15-second 1080×1350 MP4 (needs `pnpm dev` running and ffmpeg)
