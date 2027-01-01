---
'omni-svelte': minor
---

feat: add cross-cutting queue/event/mail/notification adoption options

- Queue: support `id`, `dedupeKey`, `meta`, and `db`/`tx` enqueue options; persist metadata and add basic queue hooks
- Events: support emit options (`meta`, `afterCommit`) and forward queue/context options to queued listeners
- Mail: forward queue dedupe/meta/transaction options through `mail().later()`
- Notifications: accept delivery options (`id`, `dedupeKey`, `meta`, `scope`, `db`/`tx`) and support scoped reads/mark-read in the SQL store
