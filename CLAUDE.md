# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

"Cephalon Ordis", the bot for the Warframe clan "The Rats Den 69" (TypeScript, ESM, Node 24, discord.js v14); since 2026-12-22 the clan's Ordis runs on its self-hosted Fluxer instance, before that he was on Discord. It also serves an MCP server over HTTP and is published as a Docker image (`flavio11113/rats-den-warframe-bot`) to Docker Hub by GitHub Actions. The program is written against discord.js and runs on Discord and on Fluxer, an open-source chat service with an API close to Discord's: `CHAT_PLATFORM` picks the service, one per process, and `src/fluxer/` puts Fluxer under discord.js (its notes say how; the guide for people is `docs/fluxer.md`).

This file holds what applies everywhere: the commands, the rules and how the parts fit together. The details of each feature are in a `CLAUDE.md` beside its code (listed at the end), which Claude Code loads on its own when a file in that folder is opened.

## Commands

```bash
npm run dev          # tsx watch, loads .env (copy .env.example first)
npm run typecheck    # tsc --noEmit over src + test
npm test             # node:test via tsx, all test/**/*.test.ts
npx tsx --test test/db.test.ts                         # one file
npx tsx --test --test-name-pattern="markSeen" test/db.test.ts   # one test
npm run build        # tsc -p tsconfig.build.json → dist/
npm start            # node dist/index.js
npx tsc --noEmit --noUnusedLocals   # unused imports and locals: the plain typecheck does not flag them, and there is no linter
```

TypeScript is v7 (native `tsc`). Relative imports must use `.js` extensions (NodeNext resolution).

Tests need no network and no Discord: `new Store(':memory:')` for the database (`new Store(path, { migrateTo })` stops at an older schema version, to test a migration), a fake clock and a fake `fetch` for the scheduler and the API client, and stub clients and guilds for Discord (`test/backup.test.ts` has a fake Guild, `test/admin.test.ts` drives the panel over HTTP). For Fluxer, `test/fluxer/server.ts` is a simulated Fluxer server and `test/fluxer/ordis.ts` starts the real bot against it (`src/fluxer/CLAUDE.md`).

## Rules

- **Never call a Digital Extremes host** (`api.warframe.com` or any other). The world state comes from warframestat.us only: calling DE's API yourself breaches their EULA, a blocked IP can't log in to the game either, and the clan's co-owner asked for it to be removed fully.
- **No model in the chat answers and no paid AI API.** Answers are exact lookups and wiki quotes (`src/answers/`). The only model is the screenshot roles' vision fallback (self-hosted, then a free tier). Ask before adding a model anywhere.
- **Removed at the owner's request, do not bring back without asking:** the model answers and everything around them (the list is in `src/answers/CLAUDE.md`), the `/ai` command with its panel page and switches, captcha verification, live code patches, the dojo research board, the starboard, the Arbitration Squad up button, and role pings.
- **Ordis pings no role.** Every notification is a DM a member asked for (a tracker). The client is created with `DEFAULT_MENTIONS` (`parse: ['users']`); the one role ping left is the role staff names by hand in an announcement.
- **Every outbound Warframe call goes through the one `ApiClient`** (`apiFetch` / `apiJson` in `src/warframe/fetch.ts`): the pacing, cooldowns, cache and User-Agent live there.
- **A recurring task is a job** in `registerJobs` (`src/jobs.ts`), never a `setInterval`.
- **Migrations are append-only:** never edit a shipped entry of `MIGRATIONS` (`src/db.ts`), add a new one. A new guild setting is a migration plus one line in `SETTINGS_COLUMNS`; one that holds a channel or a category also gets a line in `SETTING_USES` (`src/discord/broken-settings.ts`), so the staff are told when that channel is deleted.
- **A new environment variable** goes in `src/config.ts`, `.env.example` and the `bot.environment` block of `docker-compose.yml`, and the live Portainer stack has its values inline, so it has to be added there by hand too. One that should be changeable in the panel also gets an entry in `SETTINGS` (`src/runtime-config.ts`).
- **A channel that reads every message gets one job** (chat, honeypot, screenshot roles, riven scanning, each board): call `assertChannelFree` before saving such a setting.
- **Expected failures throw `UserError`** (`src/errors.ts`, re-exported by `services/clan.ts`): Discord shows it ephemerally, MCP returns it as an `isError` result. Anything else is logged and shown generically.
- **The data modules never import from the layers above them:** `src/warframe/`, `src/wiki/`, `src/imaging/`, `trackers.ts` and the small helpers load nothing from `discord/`, `services/`, `web/` or `mcp/` (what they need from above is handed in, or the shared piece moves down, as `UserError` did). An import circle through them once made the load order decide whether the bot starts; `test/layers.test.ts` checks this and loads the entry point's imports in their real order.
- **Outside data is never trusted to have its shape** (member text, wiki pages, the world state feed; the paragraph is below): `own()` for a table looked up with someone else's key, `escapeHtml` for every dynamic string on a page, `withTimeout` instead of a bare `Promise.race`.
- **A custom ID carries what its handler needs**, so buttons and menus keep working after a restart. Bump a board's `version` in `FEEDS` when its layout changes.
- **Everything works on Discord and on Fluxer.** Code outside `src/fluxer/` never assumes Discord: links, pictures and the service's name come from `src/platform.ts` (`linkTo(message)`, never `message.url`), permission names from `permissionLabel`, "button" in a text from `control()`, and what only one service has goes behind `onFluxer()`. A new command gets an example in `EXAMPLES` (`src/fluxer/help.ts`), which the Fluxer tests type. The rest is in `src/fluxer/CLAUDE.md`.
- **The notes follow the code:** a change to a feature updates the `CLAUDE.md` of its folder (or this file, for what applies everywhere), and the README when members or staff would notice it.

## Architecture

`src/index.ts` builds one `AppContext` (`config`, `store`, discord `client`, see `src/context.ts`) and hands it to three consumers that run in the same process. Before that it claims the data folder for its service (`claimData`: a folder of the other service stops the start) and, on Fluxer, reads the instance's addresses and calls `usePlatform`; the client then gets Fluxer's addresses and `connectFluxer` its conversion layer.

1. **Discord** (`src/discord/bot.ts`): slash commands (`src/discord/commands/*`, each exporting a `Command`), autocomplete, buttons, menus and modals. Commands are registered **guild-scoped** to `DISCORD_GUILD_ID` on every `ClientReady` (and when Ordis is invited after his start): the bot deliberately serves only that one guild (the personal commands also work in a DM with Ordis, for members of that guild only: `src/discord/dm-commands.ts`). On Fluxer nothing is registered: commands are typed as messages and handed to the same handlers. Each message goes through the handlers in a fixed order (honeypot, on Fluxer the typed commands, screenshot roles, riven channel, then chat; the first one that takes it ends the chain), while the sticky keeper, the activity tracker and leveling see every message (a typed command earns no XP).
2. **Notifier** (`src/discord/notifier.ts`): every minute the `world-state` job reads the world state and the Arbitration schedule, redraws the seven World State boards (`src/discord/feeds/`), DMs what matches the members' trackers, their wishlists and their own relics, and DMs the Monday weekly.
3. **HTTP server** (`src/http.ts`): the public status page `/` with `/status.json` and `/logo.png` (`src/web/status.ts`), `/health` (no auth, used by the Docker HEALTHCHECK), the admin panel at `/admin` (`src/web/admin/`) and, only when `MCP_AUTH_TOKEN` is set, `POST /mcp`. MCP is **stateless Streamable HTTP**: a new `McpServer` (`src/mcp/server.ts`) and transport are built per request, so `createMcpServer` must not do I/O; bearer auth runs before body parsing, and `MCP_ALLOWED_HOSTS` adds DNS-rebinding Host checks. Every answer carries `securityHeaders`, and `errorHandler` is the last middleware: a failure is logged and answered with one line, never a stack. Express 5 reports listen errors through the `app.listen` callback, and the bot exits on them.

**Background jobs** (`src/scheduler.ts`, `src/jobs.ts`): every recurring task is one named job of the `jobs` scheduler, registered in `registerJobs` and started at ClientReady (`jobs.stop()` in `shutdown`): `events` (reminders, ended events, the next round of repeating events), `reminders` (30 s, `/remindme`), `giveaways`, `birthdays`, `promo-codes`, `news`, `price-alerts` (30 min), `riven-watch` (5 min), `world-state`, `baro-prices` (20 s while Baro is here, else asleep until he lands), `squad-voice`, `voice-xp`, `backups` (hourly check), `db-copy` (hourly check, the nightly copy of `bot.db`), `vault-watch` (hourly), `emojis` (30 min), `riven-crawl`, `wiki-index` and, on Fluxer only, `fluxer-tidy` (5 min: deletes short private answers when they are due), `fluxer-admin-trait` (10 min: keeps the trait `community_admin` on the community's admins once a limit rule of the instance uses it, `src/fluxer/admin-trait.ts`) and `fluxer-level-badges` (hourly: the badge of everyone's level on their profile, once the clan's badges are set up, `src/fluxer/badges.ts`). A job never runs twice at once, a throw is logged and counted but stops nothing else, and a job may return the delay until its next run. The jobs that work on the server or write to its members wait while Ordis isn't in it (`onServer`: a bot on Fluxer that nobody has invited yet would fail every round); `db-copy`, `riven-crawl`, `wiki-index` and `fluxer-tidy` go on. `get_bot_health.jobs` and the admin Overview show each job's runs, failures, whether the last round failed (`lastFailed`), the last error and the next run. Do not add a `setInterval` for a new recurring task: add a job. `test/scheduler.test.ts` uses a fake clock.

**Shared service layer:** `src/services/clan.ts` holds every operation that posts to Discord (events, announcements, LFG rendering, channel resolution). `assertChannelFree(ctx, patch)` is the one rule for channels that read every message (chat, honeypot, screenshot roles, riven scanning): a channel gets one job, and every place that assigns one (the `/setup` commands, the panel's settings form, MCP `update_bot_settings`) calls it before saving anything. `createClanEvent` refuses a start in the past or more than two years away. Slash commands and MCP tools both call it, so behaviour stays the same. Throw `UserError` for expected failures: Discord shows it ephemerally, and MCP returns it as an `isError` tool result. Any other error is logged and shown generically. `getSendableChannel` refuses channels outside the clan guild.

**Persistence:** `src/db.ts` uses the built-in `node:sqlite` (`DatabaseSync`, synchronous), so there are no native npm deps. That's also why the Dockerfile can build on `$BUILDPLATFORM` and copy `node_modules` into the arm64 image. The schema is versioned through `PRAGMA user_version` and the append-only `MIGRATIONS` array: never edit a shipped migration, add a new entry. Times are stored as epoch ms. Tests use `new Store(':memory:')`. Guild settings live in the `SETTINGS_COLUMNS` table in `db.ts`, so a new setting means a migration plus one line there. The database is copied every night into `<DATA_DIR>/backups` (`src/backup/database.ts`, the `db-copy` job; without the API cache and the panel logins).

**Settings** (`src/config.ts`, `src/runtime-config.ts`): the environment is validated once with zod. The settings in `SETTINGS` can also be changed on the panel's Config page without a redeploy: a panel value is stored in `bot_meta` as `cfg_<NAME>`, applied on top of the environment at every start and written into the shared `config` object, so every `ctx.config.X` read sees it at once (panel value, then environment, then built-in default). Secrets and tokens, `CHAT_PLATFORM`, `FLUXER_URL`, `DISCORD_GUILD_ID`, `DATA_DIR`, `HTTP_HOST`/`PORT`, `PUBLIC_URL`, `PANEL_OWNER_IDS`, `MCP_ALLOWED_HOSTS` and `WATCHTOWER_URL` are environment-only (`ENV_ONLY`). On Fluxer the token, the server and the panel's client secret are set as `FLUXER_TOKEN`, `FLUXER_GUILD_ID` and `FLUXER_CLIENT_SECRET` (`FLUXER_NAMES`); the code reads them under the `DISCORD_` names, and the switches for Discord's privileged intents are left out there. An admin key of a self-hosted instance, for the MCP tools that manage the instance itself and for the level badges, is `FLUXER_ADMIN_KEY` (`src/fluxer/admin.ts`). More in `src/web/CLAUDE.md`.

**Queue** (`src/queue.ts`; Config page group "Queues": `QUEUE_SCREENSHOTS_CONCURRENCY` (default 1, so a CPU reads one picture at a time), `QUEUE_MAX_WAITING` (20); one person may have 2 running or waiting): `WorkQueue` is an in-memory FIFO with `join(key, onPosition)` returning a ticket (`position()`, `ready`, `release()`; a stuck job is released after 6 min; `QueueFullError` when the person or the line is full). `screenshotQueue` is used by the screenshot roles and riven scans: `handleSsMessage` joins it first, REPLIES to the member's message with the queue message (or the usual "Reading your screenshot") and downloads the picture, then waits for its turn before reading; the 90 s limit only counts the reading. `get_bot_health.queues` and the Config page show the queue state. `test/queue.test.ts`.

**Status reports** (`src/lifecycle.ts`, `/setup status`): `reportStart` (on `clientReady`) and `reportStop` (first thing in `shutdown`, bounded by a 4 s timeout so it can't hold up Docker's stop; a restart from the panel or the MCP goes through the same `shutdown` because `index.ts` registers it with `onRestart` in `src/selfupdate.ts`, and `scheduleRestart` gives it 8 s before it exits anyway) post to the staff `statusChannelId`. `bot_meta` keeps `lifecycle_state` (`running`/`stopped`), so a start after `running` is reported as an unclean stop (crash/kill) and after `stopped` as a normal restart with the downtime.

**Outside data is never trusted to have its shape** (the audit of 2026-11-10, `test/security-audit.test.ts`): member text, wiki pages and the world state feed are someone else's input. Use `own()` for tables looked up with such a key, `escapeHtml` on the status page, `DEFAULT_MENTIONS` on the client, bounded API client reads and cache. The details are in `docs/hardening.md`; read it before touching any of those.

**Small guards** (each has a test): the image size guard `src/imaging/size.ts`, `withTimeout`, `own`, `apiJson` caching only JSON, a flat OCR pattern in `rivens/card.ts`. Details in `docs/hardening.md`.

Discord-facing formatting lives in `src/discord/embeds.ts`. MCP returns plain JSON built by `src/mcp/worldstate-summary.ts`, with no Discord markup and ISO times plus an "in 2h 5m" string.

## Deployment

`.github/workflows/docker-publish.yml` runs typecheck and tests, then buildx builds `linux/amd64,linux/arm64`. It pushes to Docker Hub (except on PRs) using the secrets `DOCKER_USERNAME`/`DOCKER_PASSWORD`. The image is `vars.DOCKERHUB_IMAGE`, or `<username>/rats-den-warframe-bot` when that variable is unset. Tags: `latest` on main, semver on `v*.*.*` tags, and `sha-<short>`. Runtime data goes in `/app/data` (a volume). `.mcp.json` points Claude Code at the running bot via `RATS_DEN_MCP_URL`/`RATS_DEN_MCP_TOKEN`.

`.github/workflows/dependency-check.yml` is the monthly `npm audit` check that opens a `dependency-check` issue; its notes are in `.github/CLAUDE.md`.

**The live bot is watched from outside** by the owner's Home Assistant, which reads `/health` (`{ status: 'ok' }` means connected to the chat service): keep that answer's shape. Details in `src/web/CLAUDE.md`.

`docker-compose.yml` is the production stack: `bot` plus `caddy` (`caddy reverse-proxy` CLI, automatic HTTPS for `BOT_DOMAIN`, so there's no Caddyfile) plus `watchtower`. Watchtower uses the maintained `nickfedor/watchtower` fork, since `containrrr/watchtower` is archived. It updates only containers labelled `com.centurylinklabs.watchtower.enable=true`, which means only `bot`. The `bot` service drops every capability and sets `no-new-privileges` (it runs as the unprivileged `node` user and needs neither). The bot's settings are passed one by one through `environment:` interpolation instead of `env_file`, so the same file works with a local `.env` and as a Portainer stack. A new bot env var therefore has to be added in `src/config.ts`, `.env.example` and the `bot.environment` block of the compose file. The live deployment runs as a Portainer stack with values inline (no Caddy: a Cloudflare Tunnel points at the bot's port), so new settings also need adding there.

**The live bot runs on Fluxer** (since 2026-12-22): the Portainer stack has one bot container with `CHAT_PLATFORM=fluxer`, on the port the Discord bot had, so the status page, `/health`, the panel and the MCP kept their address; the Discord bot was removed and its data volume kept as an archive. The defaults in this repo (`CHAT_PLATFORM=discord` in `.env.example` and the compose file) are unchanged. A second bot, for another server or service, is the same image in a second container with its own data volume, port, address and MCP token (`docs/fluxer.md`; with this compose file: `docker compose -p rats-den-fluxer --env-file .env.fluxer up -d bot`); Watchtower updates every container it watches, so a push restarts them all.

## Notes beside the code

Each folder below has a `CLAUDE.md` with the details of what lives there. It loads on its own when a file in that folder is opened; read it yourself first when you plan a change there without having opened one.

| Folder | What its notes cover |
|---|---|
| `src/fluxer/` | Ordis on Fluxer: Fluxer put under discord.js, what stands in for slash commands, buttons, menus, modals, ephemeral answers, events and app emojis, the rules for changes, Fluxer's own rules, the instance's admin API (limits, the admins' trait, badges), the simulated server and the schema check |
| `src/discord/` | interaction routing and custom IDs, the notifier, the `/now` card, a command answered with one card, "crack now", live boards (`board.ts`), trackers and DMs, notifications as DM subscriptions, emojis, embed style, identity, editing Ordis's messages, events (end times, repeating), a deleted channel or role, the vault watch, price alerts, the Monday weekly DM, promo codes, game news |
| `src/discord/feeds/` | the seven World State boards |
| `src/warframe/` | the world state (warframestat.us, polling), the API client, item and drop lookups, Arbitrations, relic values, quick fissures, Baro prices, web search |
| `src/wiki/` | the local wiki index: crawler, cleaning, FTS5 search |
| `src/answers/` | chat answers (the order in `smartAnswer`, intents, wiki quotes), what was removed with the model answers, the question log |
| `src/rivens/` | the riven analyzer: market crawl, grading, OCR scan, the picture, find and watch |
| `src/ssroles/` | screenshot roles (OCR, emblem, vision fallback) and the local Ollama model |
| `src/imaging/` | WebP decoding, the image size guard, drawing with pureimage |
| `src/web/` | the status page, the admin panel, the web theme, the Config page (runtime config) |
| `src/mcp/` | the MCP server, the insight tools, the server admin tools, the tools for a Fluxer instance |
| `src/alecaframe/` | AlecaFrame links, the stats chart, the relic planner, a member's relics for other features, "crack now" |
| `src/wishlist/` | the prime wishlist: missing parts, their relics and prices, the DMs about Varzia and the vault |
| `src/lfg/` | squads, squad voice, activities, join-to-create rooms |
| `src/selfroles/`, `src/activity/`, `src/giveaways/`, `src/birthdays/` | the roles panel, the inactivity report, giveaways, birthdays |
| `src/reminders/` | `/remindme`: the time parser, limits, DM delivery with a channel fallback, the `reminders` job |
| `src/moderation/`, `src/backup/`, `src/leveling/`, `src/sticky/`, `src/logging/` | purge, lock and honeypot; server backups and restore, the nightly database copy; XP and level roles; sticky messages; the audit log |

The files directly in `src/` are covered in this file, except `trackers.ts` (in `src/discord/CLAUDE.md`), `runtime-config.ts` (in `src/web/CLAUDE.md`) and `platform.ts` (in `src/fluxer/CLAUDE.md`).
