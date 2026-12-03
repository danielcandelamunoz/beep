### Fixed

- Node: When an automatic `/compact` is stopped, fails, or leaves the conversation above the compaction limit, `beep-node` waits for 10% more tokens before retrying instead of compacting after every turn. It shows "Stopping" while a cancelled compaction ends.
