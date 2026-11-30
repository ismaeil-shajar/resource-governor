# governor — Claude Code plugin

Routes heavy Bash commands that agents run (test runners, builds, `docker compose up`, `docker build`)
through the local Resource Governor queue, so many parallel agents don't exhaust the Mac's RAM.

- A `PreToolUse` hook rewrites a heavy command to `~/.local/bin/gov run --session <id> -- '<command>'`
  and raises the Bash timeout to 10 minutes so a queued wait fits. Normal commands are untouched,
  and your usual permission prompts still apply.
- Fails open: if `gov` or the governor daemon is missing, the command runs as before.
- Shared test databases (Features → Shared test databases, or `gov testdb on`): when an e2e command's jest
  setup would start Postgres/Redis containers (Testcontainers), `gov run` instead leases a fresh database
  (cloned from the repo's seed SQL) and its own Redis database number on Governor's native servers, sets
  `DATABASE_URL`, `DB_*`, `REDIS_URL`, `REDIS_CACHE_URL`, `REDIS_QUEUE_URL`, and replaces the jest
  `globalSetup/globalTeardown` with a no-op for that run. Nothing in the repo changes; the lease is dropped
  when the command ends. The agent sees `🗄 governor: shared test database …` in the output.
  `gov testdb here` shows what a repo would redirect; `gov testdb repo <name> off` opts a repo out.

Setup (from the repo root): `scripts/install-daemon.sh`, `scripts/install-cli.sh`, then
`claude plugin marketplace add <repo>` and `claude plugin install governor@resource-governor --scope user`.
