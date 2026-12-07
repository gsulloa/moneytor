# Publication and sample data

The development history has been rewritten to preserve commit chronology, authorship, and merge structure while removing private agent plans and replacing personal financial examples with synthetic fixtures. Commit hashes and signatures change as a result. Historical snapshots have not each been retested.

The sample amounts, dates, account identifiers, and scenarios are invented and must not be used as real account information. Fixture provenance notes describe structural assumptions and limitations.

Code is licensed under [MIT](../LICENSE). Dependency licenses remain applicable.

This public repository has a separate GitHub repository identity from the private original. Only sanitized branch and historical-tag references are imported. Original pull requests, issues, comments, edit revisions, caches, and GitHub-managed pull-request refs stay in the private repository and must not be transferred.

Historical PR-head commits that would otherwise be unreachable are retained through `history/pr-*` tags. Those tags contain sanitized Git history, not the original GitHub discussions.

The existing Vercel project connects to this public repository; no separate Vercel project is required. Do not merge or push from old private clones into the sanitized history.

Agent configuration is public: `AGENTS.md`, `CLAUDE.md`, `.claude/agents/`, `.claude/pipeline/`, `.claude/settings.json` and `.codex/agents/` are versioned. Agent plans (`.claude/plans/`), local settings and worktrees stay ignored and must never be committed. Issues, pull requests and comments on this repository are public, so findings use masked values.
