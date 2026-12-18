# Changelog

## Unreleased: Mustard Workspace, Phase 1

### Added
- **Mustard Workspace** at `/w/{workspaceId}`: pages, a nested page tree, the BlockNote editor with Yjs content, databases (table, board and list views) and sharing. See `docs/phase-1-report.md`.
- **Server routes** `app/api/ws/*`:
  - bootstrap;
  - page create and actions (move, duplicate, trash, restore, archive, purge, permissions);
  - content save and load;
  - bulk row creation, search, backlinks and trash.
- **Rules and indexes.** Firestore rules for the `ws_*` collections, Storage rules for `uploads/`, `ydocs/` and `versions/`, and composite indexes for `ws_pages` and `ws_recents`. All are added after the CRM's.
- **Functions.** A separate Functions codebase, `workspace` (`functions-workspace/`), with `wsPurgeTrash`, a daily purge of anything trashed over 30 days ago.
- **Tests.** Query engine unit tests (`npm test`) and rules tests (`npm run test:rules`).
- **Docs.** `docs/`: Firebase audit, decisions (ADRs), open questions, CRM integration, phase 1 report.

### Changed (CRM)
- The CRM sidebar has a **Docs & wiki** link to the workspace.
- `proxy.ts` also gates `/workspace` and `/w/*`.

### Dependencies
- `@blocknote/core`, `@blocknote/react`, `@blocknote/mantine`, `@mantine/core`, `@mantine/hooks`;
- `yjs`, `y-indexeddb`, `y-protocols`, `y-prosemirror`;
- `@dnd-kit/*`, `@tanstack/react-virtual`, `fractional-indexing`, `zod`, `server-only`;
- dev: `vitest`.
