# Tab Sorter

Manifest V3 browser extension built with WXT, React, TypeScript, and Bun.

- Sort the current window A→Z by title or grouped by site
- Tidy tabs into domain groups with single-step undo
- Dedupe duplicate URLs with confirmation
- Extract matching tabs by domain or regex into a new window
- Export tabs as Markdown, JSON, HTML, or plain text

## Development

```bash
bun install
bun run dev
bun run build
```

Load `dist/chrome-mv3` as an unpacked extension at `chrome://extensions`.
