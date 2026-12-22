<p align="center"><img src="assets/clan-logo.png" width="128" alt="Cephalon Ordis logo"></p>

# Cephalon Ordis — The Rats Den 69 clan bot

**Cephalon Ordis** is the companion bot for the Warframe clan **The Rats Den 69**. It keeps a live World State
board in each alert channel, answers Warframe questions in chat (from live game data and the wiki, with no AI model and
nothing to pay), looks up items and what relics are worth, grades rivens from a screenshot, shows market prices, DMs
members about what they track, runs clan events, LFG squads, giveaways and levels, and serves an **MCP server** so AI
assistants (Claude Code, Claude Desktop, …) can read Warframe data and manage the clan.

Since December 2026 he lives on the clan's own [Fluxer](https://fluxer.com) server, the open-source chat app: the same bot
and the same commands as on Discord, typed as messages, with reactions where Discord has buttons
([Ordis on Fluxer](#ordis-on-fluxer)). The program still runs on Discord too (`CHAT_PLATFORM`).

## Features

### Ask Ordis

Mention the bot (`@Cephalon Ordis where does Neo N16 drop?`), use `/ask`, DM it (clan members only), or write in the
`/setup chat` channel. No language model is involved: Ordis works out what you're asking with fixed rules and answers
from live data and his local copy of the wiki, so he never makes anything up.

| You ask | Ordis answers with |
| --- | --- |
| "price of Arcane Energize", "how much is Wisp Prime set worth?" | warframe.market sellers and buyers |
| "when can I get the Torid Incarnon?", "what's in the Steel Path Circuit this week?" | the exact week and date, counted from the wiki's rotation table and the live world state |
| "where does Neo N16 drop?", "what's in Axi A1?", "Kuva Bramma stats" | the drop tables, or the item or relic card (a relic with each reward's price and what a run is worth) |
| "when is Baro coming?", "is it night on Cetus?", "today's sortie", "Entrati bounties", "steel path axi fissures" | the live world state |
| "when is our next clan event?" | the clan's upcoming events |
| "how many points for MR 25?", "how do I make Corrosive?", "what is 9 x 2", "the square root of 144", "15% of 240" | the mastery thresholds, the element recipe, the sum (also `sqrt()`, `pi`, "12 squared") |
| anything else, like "how do archon shards work?" | the sentence of the wiki page the question names that fits it best, quoted word for word, and links to the 1–3 most relevant pages |

In the chat channel Ordis answers anything written there without a mention, but stays out of replies between members and
of chatter that names no wiki page. It needs the Message Content intent: enable it in the Developer Portal first, then set
`ENABLE_MESSAGE_CONTENT=true`. `/ailog` shows staff what was asked and how it was answered.

### Commands

| Command | What it does |
| --- | --- |
| `/now [share]` | One card with what is worth doing right now: the Arbitration and its tier, the quick fissure of each relic tier, alerts and invasions that pay something good, night on the Plains, Baro and Darvo, running events, and when the sortie resets. With AlecaFrame linked it also says which of your own relics are worth cracking in those fissures. Only you see it unless you share it (a shared card never shows your relics) |
| `/ask question` | Ask Ordis anything about Warframe |
| `/item name` | Stats for a Warframe (abilities, polarities), weapon (damage, crit, status, riven disposition), mod or arcane (max-rank effect, best drop sources) or relic (contents with intact → radiant chances, each reward's price, what a run is worth, vaulted status) |
| `/relics [refinement] [squad] [vaulted] [tier]` | The relics worth the most plat per run, alone or in a radshare |
| `/price item` | warframe.market cheapest online sellers and top buyers, with a ready-to-paste whisper |
| `/drops item` | Where an item, mod or relic drops, with chances |
| `/wiki query` | Wiki article summary and link |
| `/wf cycles · fissures · sortie · archon · baro · steelpath · invasions · nightwave · deals · events · archimedea · bounties · resurgence` | Live world state, including Darvo's deal, events, Deep/Temporal Archimedea, syndicate bounties and Varzia's Prime Resurgence |
| `/riven grade · scan · find · watch · top · status` | Grade a riven from its stats or a screenshot, list the cheapest matching rivens for sale, get a DM when one is listed below your price |
| `/wishlist add · show · list · remove` | The prime sets you are collecting: which parts are still missing, what they cost, which relics hold them (the ones that still drop first) and, with AlecaFrame linked, which of those relics you own. Tick the parts you have in the menu on the card. Ordis DMs you when Varzia sells a set on your list and when one leaves or re-enters the drop tables |
| `/alecaframe link · stats · relics · unlink` | Link your own AlecaFrame stats (opt-in, see below) |
| `/track reward · notable · fissure · cycle · baro · incarnon · pick · arbitration · sortie · archon · weekly · events · squads · price · crack · list · remove` | Personal DM notifications (Ordis pings no role): a reward containing a word (invasions, alerts, events, Darvo, Baro, Varzia, Steel Path), any alert or invasion worth running, fissures matching tier/mission/Steel Path/Void Storm, a cycle starting (e.g. Cetus night), Baro arriving, an Arbitration of a tier or mission type, a sortie or Archon Hunt, the weekly reset, a new clan event, a new squad (all of them or one activity), a market price dropping, and "crack now": a quick fissure for relics of your own that are worth opening (needs AlecaFrame, see below). `pick` (or `incarnon` without a weapon) gives a dropdown for the Incarnon weapon, squad activity, sortie mission or Arbitration type. The same DMs can be set up from each World State board's menu and the roles panel |
| `/clan info · register · unregister · whois · roster` | Link Discord members to in-game names, MR and platform |
| `/event create · list · cancel · repeat` | Clan events with ✅ / 🤔 / ❌ RSVP buttons, an optional end, a matching Discord scheduled event, a DM to the members who asked for new events and a reminder ping 15 min before start. `repeat:` makes it a clan night: every day, week, 2 weeks or 4 weeks it is posted again with fresh RSVP buttons once the last round is over, at the same time of day in the clan time zone. `/event cancel` takes one round off, `/event cancel series:True` or `/event repeat every:Never` ends the series |
| `/lfg activity [details] [size] [expires]` | Squad post with Join / Leave / Close buttons; the members who asked for squads get a DM with a link, and the squad's own members are pinged when it is full. With squad voice on, it also gets its own voice channel |
| `/activity set · clear · list` | (Manage Server) a picture and a fixed channel for each LFG activity |
| `/giveaway start · end · reroll · list` | A giveaway with an Enter button and 1–10 winners, drawn when it ends |
| `/remindme set · list · cancel` | Ordis DMs you a note at a time you pick (`2h`, `3 days`, `tomorrow 9am`, `2026-12-01 18:00` or `24.12.2026 20 Uhr` in the clan time zone); max 25 waiting; if your DMs are closed he answers in the channel; the personal commands (`/now`, `/wf`, `/item`, `/price`, `/relics`, `/wishlist`, `/riven`, `/alecaframe`, `/drops`, `/wiki`, `/ask`, `/track`, `/clan`, `/remindme`) also work in a DM with Ordis, for members of the clan server only |
| `/birthday set · remove · list` | Ordis wishes you a happy birthday on the day (only day and month are stored) |
| `/rank` · `/leaderboard` · `/xp` | Levels from chat and voice, with Level roles (on a Fluxer of your own also a badge for the level on the profile); staff can give XP, set levels and ignore channels |
| `/roles add · remove · post · list` | (Manage Roles) a self-assign panel with one button per role (platform, region, …); its last row switches the clan event, squad and weekly DMs on and off |
| `/sticky set · edit · remove · list` | (Manage Messages) a message Ordis keeps at the bottom of a channel |
| `/vc rename · limit · lock · unlock` | Change your own join-to-create voice room |
| `/inactive [days]` | (Kick Members) members who haven't written or talked in a while |
| `/ailog [count] [member]` | (Manage Messages) the latest questions Ordis answered |
| `/setup …` | (Manage Server) choose channels: `feed board: channel:` puts one World State board in a channel; also chat, announcements, welcome, modlog, auditlog, status, honeypot, ssroles, rivens, levels, weekly, news, promos, birthdays, lfg, autovc and lfgvoice, plus `off` and `show` |

### Moderation

| Command | Who can use it | What it does |
| --- | --- | --- |
| `/purge amount [user] [bots_only] [include_pinned]` | Manage Messages | Deletes the last 1–1000 messages, or `all`, in the current channel. Pinned messages are kept unless asked. More than 100, or `all`, asks for confirmation first. Messages older than 14 days can't be bulk-deleted by Discord, so they're removed one by one (up to 300 per run) |
| `/warn user reason` · `/warnings user [clear]` | Timeout Members | Recorded warnings, DMed to the member |
| `/timeout user duration [reason]` · `/untimeout user` | Timeout Members | Discord timeout, e.g. `10m`, `1h`, `1d` (max 28 days) |
| `/kick user [reason]` | Kick Members | Removes the member (DMed first) |
| `/ban user [reason] [delete_messages]` · `/unban user` | Ban Members | Bans by user (even if they've left); unban picks from the ban list |
| `/slowmode interval [channel]` | Manage Channels | `off` or e.g. `10s`, `2m` (max 6h) |
| `/lock [channel] [reason]` · `/unlock [channel]` | Manage Channels | Members can't post; roles with Manage Messages still can. Unlock restores the exact previous permissions |

Commands are hidden from members without the permission. Nobody can act on themselves, the owner, Ordis, or anyone
whose top role is at or above theirs or Ordis's. Every action is posted to the `/setup modlog` channel and recorded
in Discord's audit log with the moderator's name.

### LFG squads: voice channels and pictures

`/setup lfgvoice category [grace_minutes]` gives every `/lfg` squad its own temporary voice channel in that category. Everyone
can see it, but only the host and squad members can connect: pressing **Join** unlocks it, **Leave** locks it again, and the
size of the squad is the channel's user limit. The squad ends (and its post is closed) when the host has not been in the voice
channel for the grace period (default 5 minutes, counted from creation, so a host who never joins doesn't leave an empty
channel behind), when `expires` runs out (like `30m`, `2h`, `1d`), or when someone presses Close or the host leaves. A closed
squad's voice channel is deleted as soon as it is empty, so nobody is kicked mid-conversation. Each host can have one open
squad with voice at a time. The upkeep runs once a minute and survives restarts. `/setup off feature:Squad voice channels`
turns it off.

`/activity set name [image] [channel]` gives an activity (any name, the suggestions in `/lfg` are only hints) a
**picture** shown on its squad posts and a **fixed channel** to post in. Nobody is pinged: the members who asked for squads (`/track squads`, or the button on the roles panel) get a DM with a link to the post. Use a
direct `https` link to an image. `/activity clear` removes a setting, and `/activity list` shows everything. The same
settings are in the admin panel (Settings page) and the `set_activity`, `list_activities` and `remove_activity` MCP tools.

### The wiki index

Ordis keeps a local, searchable copy of the whole Warframe wiki (about 11,000 articles) in `wiki.db` in the data volume.
Questions that aren't about prices, drops, items or live game data ("how do Archon Shards work?", "what does Iron Skin do?")
are answered from it, and it also feeds `/wiki`, the Circuit rotation, the promo codes post and the `search_wiki` MCP tool.
The first build starts about 90 seconds after startup and takes about a quarter of an hour (one request every 2.5 seconds,
so it is gentle on the wiki). Until then, the live wiki is used. After that Ordis checks every hour and refreshes once the
last refresh is 6 hours old, downloading only pages whose revision changed. The index is rebuildable, is not part of
backups, and takes about 50 MB. Set `WIKI_INDEX=false` to turn it off. Wiki text is available under CC BY-SA.

### Rivens

Post a riven screenshot in the `/setup rivens` channel, or use `/riven scan`, and Ordis answers with a picture: the card,
and next to it a grade for every roll (where the value sits in its 90–110% range, from the wiki's riven tables), the
weapon's most wanted stats among its expensive listings on warframe.market, and what rivens with the same bonuses are
listed for. When a value read from the picture fits none of the weapon's ranges, the answer carries a ⚠️ asking you to
check the values (it was probably misread), instead of grading it silently. Two or three screenshots of one weapon's rivens in one message are compared, to say which one to keep.
`/riven find` lists the cheapest matching rivens for sale and `/riven watch` DMs you when one is listed below your price.
Screenshots are read with OCR only and never stored; the market's riven listings are read slowly in the background (one
weapon every 45 seconds).

### Relic values

`/relics`, the relic card and the `relic_values` MCP tool value a relic by what is in it: each reward's price from WFInfo's
price table (served by warframestat.us, read every 6 hours) times its chance at each refinement. Alone that is the plat you
can expect from one reward; in a radshare it is the best of four. Forma counts as nothing, and a reward without a price
too (the answer says so). What relics themselves sell for isn't used: warframe.market has too few live orders per
refinement for that to be reliable.

### Prime wishlist

`/wishlist add item:Saryn Prime` puts a prime set on your list (up to 20) and shows its card, which only you see: every part
you still need with its price, its ducats and the relics that hold it. Relics that still drop are in bold and come first,
vaulted ones carry a 🔒. With AlecaFrame linked (and **Relics** shared) the card also says which of those relics you own,
at which refinement. The menu under the card ticks the parts you already have, so the list and the price shrink to what is
really missing; `/wishlist list` shows all your sets in a line each, `/wishlist show` works for any prime set, on your list
or not, and `/wishlist remove` takes one off.

Ordis sends you a DM when Varzia starts selling a set on your list (the set itself, a pack with it, or the relics of its
Prime Resurgence), once per visit, and when a set on your list leaves the drop tables or comes back to them. Prices are
WFInfo's averages from warframe.market, the same ones `/relics` uses.

### AlecaFrame (opt-in)

A member can link their own [AlecaFrame](https://alecaframe.com) stats: in AlecaFrame open **Stats**, press **Create
Public Link**, tick what to share (tick **Relics** for the relic planner), press **Generate token**, then run
`/alecaframe link token:` with the token or the whole link. Ordis keeps only that read-only token, which can be revoked
in AlecaFrame at any time, and reads AlecaFrame at most once a second.

- `/alecaframe stats [period] [share]` draws platinum, ducats, endo, credits, aya and Vitus Essence over time, with relics
  opened and trading totals (never trade partners' names). Only you see it unless you choose `share`.
- `/alecaframe relics` lists your most valuable relics to open and the ones worth refining to Radiant, using the relic
  values above.
- `/track crack [worth] [quiet]` ("crack now", also in the Fissures board's menu) sends you a DM when a quick fissure
  (Capture, Extermination, Sabotage, Rescue, Spy; normal mode, at least 20 minutes left) is open for relics you own that
  are expected to pay `worth` platinum or more a run (default 10): per relic tier the fissure, how many such relics you
  have and the best three. Some quick fissure is open most of the day, so `quiet` sets how often Ordis may tell you: at
  most once in 3, 6, 12 (default), 24 or 48 hours. `/now` shows the same for the moment you ask.
- `/wishlist` marks which relics you own for the prime parts you are still missing.
- `/alecaframe unlink` forgets the token (and switches "crack now" off, which cannot work without it).

AlecaFrame's overlays and anything its public link doesn't share (riven data, the rest of the inventory) are out of
reach for a bot.

### Join-to-create voice rooms

`/setup autovc lobby` marks a voice channel as the lobby. Whoever joins it gets their own room (`🎧 Name's room`) created
next to the lobby, in the same category, and is moved into it automatically. The room is deleted as soon as it is empty.
Each member has one room at a time (joining the lobby again takes them back to it). The owner can change it with
`/vc rename`, `/vc limit` and `/vc lock` / `/vc unlock` while sitting in it. Upkeep also runs once a minute, so a restart
can't leave empty rooms behind. `/setup off feature:Join-to-create voice` turns it off.

### Honeypot

`/setup honeypot channel [action]` turns a channel into a trap for spam bots and hacked accounts. It posts a "do not post
here" notice, and anyone who then writes in the channel has their message deleted, gets a DM explaining why, and is
removed. `action` is `softban` (default: ban that clears the last hour of their messages in every channel, then unban, so
a real member can rejoin), `ban`, or `kick`. Staff (Administrator, Manage Server, Manage Messages, Moderate, Kick or Ban
Members), the owner and anyone at or above Ordis's role are never trapped. Every catch goes to the mod log. Make the
channel visible to everyone, or bots that can't see it won't fall in. It works without the
Message Content intent. `/setup off feature:Honeypot` turns it off.

### Server backups (Xenon-style)

Ordis snapshots the server: roles (permissions, colors, order), categories and channels (permissions, topics,
slowmode, voice settings), emojis, bans, server settings and its own setup: which channel is for what, the role menu,
sticky messages, squad pictures, the channels without XP and the clan emblem for the screenshot roles. Message history is included too when `ENABLE_MESSAGE_CONTENT=true`, with the last 50
messages per channel and the cards Ordis posted (rules, guides, notices). Posts in forums are not included.

| Command (Administrator) | What it does |
| --- | --- |
| `/backup create [label]` | Take a backup now |
| `/backup list` · `/backup info id` | Stored backups and what's in them |
| `/backup download id` | Get the backup as a `.json` file to keep somewhere safe |
| `/backup import file` | Load a downloaded file back into Ordis, even on a brand-new server |
| `/backup load id [mode] [bans] [messages]` | Restore. Shows a preview of every change and waits for confirmation |
| `/backup delete id` | Remove a stored backup |

- **Automatic:** a backup is taken every day, and the newest 14 are kept. Manual backups stay until you delete them.
- **Restore modes:**
  - **Missing only** (the default) recreates what was deleted and touches nothing that still exists, so it's safe to run on a damaged server.
  - **Full sync** also resets existing roles, channels and server settings to how they were in the backup.
- **Safety:** a restore never deletes anything, and it takes a fresh backup first so it can be undone.
- **Recovery:** recreated channels get their old position, category and permissions. Saved messages are re-posted into recreated channels through a webhook under the original author names; Ordis posts his own again himself. His own channels are re-pointed automatically, and the role menu and sticky messages are posted again where they stood.
- **If the whole server is deleted:** create a new server, invite Ordis, set `DISCORD_GUILD_ID` to the new server and redeploy. Then run `/backup import` with a downloaded file (or use a stored backup) and `/backup load`. Bot roles from other bots come back when you re-invite those bots.
- **Where backups live:** in Ordis's database volume on your server. Download one now and then so a copy also survives your host going down.

### Database copies

The server backups above are stored inside Ordis's database, together with everything else he remembers (members,
trackers, levels, settings, the riven and relic data). So the database itself is copied too: every night after 03:00 UTC
Ordis writes a gzipped copy of `bot.db` into the `backups` folder of his data volume and keeps the newest 7. A copy leaves
out the API cache (it fills up again on its own) and the panel logins. If a nightly copy fails, Ordis says so in the staff
channel, once a night.

The panel's **Backups** page lists the copies, makes one on request ("Copy now", the newest 3 of those are kept) and lets
an owner (`PANEL_OWNER_IDS`) download one. Do that now and then: a copy on the same disk does not survive the disk.

To put a copy back, stop the bot, replace the database and start the bot again (`docker volume ls` shows the volume's
full name, `<file>` is a name from the Backups page):

```bash
docker run --rm -v <stack>_bot-data:/data alpine sh -c "gunzip -c /data/backups/<file> > /data/bot.db && rm -f /data/bot.db-wal /data/bot.db-shm && chown 1000:1000 /data/bot.db"
```

Everything that happened after the copy was taken is gone, and everyone has to log in to the panel again (the key that
signs its cookies is not part of a copy).

### World State boards

Each World State channel holds one live board that Ordis keeps up to date (`/setup feed`, or the admin panel's Settings
page). Only the messages that changed are edited, so the channels stay quiet:

| Board | What it shows | DMs its menu offers |
| --- | --- | --- |
| Alerts | Alerts with reward, node and levels; events with progress and interim rewards; the daily Nightwave challenges | Anything worth running (Forma, Catalysts, Reactors, Wraith/Vandal parts, Nitain, 100,000+ Kuva, …), or one reward by name |
| Arbitrations | The one running now, the next 48 hours and the best of the week, each with its S–F tier; "Plan ahead" lists S/A tier hours two weeks ahead | A tier or better (S, A, B) or a mission type, 10 minutes before the hour starts |
| Fissures | Normal, Steel Path and Void Storms, by relic tier | Steel Path by tier, Void Storms, Omnia and Requiem, quick missions (Capture, Extermination, …), and "crack now" for your own relics (with AlecaFrame linked) |
| Weeklies | The sortie, the Archon Hunt and its shard, Deep/Temporal Archimedea, Steel Path honors, the Duviri Circuit (with the Incarnon weapon button), the weekly and elite Nightwave challenges | The daily sortie (or only one with a mission type), the Archon Hunt, the weekly reset summary by DM |
| Cycles | Every open world with its next changes (Eidolon nights, warm Orb Vallis), Duviri, bounties | A state starting: Cetus night, a warm Orb Vallis, Fass or Vome, … |
| Traders | Baro Ki'Teer's whole inventory with ducats and credits and, within minutes of his arrival, what each item sells for on warframe.market (plat per ducat, the best resale); Darvo's deal, Varzia's Prime Resurgence, Teshin | Baro's arrival, Umbra Forma |
| Invasions | Every invasion with both rewards and its progress | Anything worth running, or one reward by name |

**Ordis pings no role.** Every notification is a DM a member asked for: from a board's **🔔 DM me when…** menu, with `/track`, or with the buttons on the roles panel (clan events, squads, the weekly reset, an Incarnon weapon dropdown). **My notifications** lists and removes them, so members can set up their own DMs without
typing a command. The Arbitration schedule and tiers come from [browse.wf](https://browse.wf) (the world state itself from
warframestat.us); Digital Extremes' servers are never called.

Every Monday the weekly reset summary is DM'd to whoever asked for it ("Weeklies by DM"). A few more channels can be set up the same way:
game news from the in-game news panel and Warframe's Steam announcements, plus a post whenever prime sets and their relics
are vaulted, come back or are new (`/setup news`), the active promo codes from the
wiki, newest first: each code is a link that fills it in on warframe.com, with a short line of what it gives, the date it
was added and when it ends, and the codes with no known date under "Older codes" (`/setup promos`) and birthday wishes (`/setup birthdays`).

**When a channel Ordis uses is deleted**, he says so in the staff channel (`/setup status`, else the mod log): which
channel or category went, which features are off because of it and the `/setup` command that gives each a new home. The
same goes for a role of the self-assign menu, of leveling or of the screenshot roles. What was deleted while Ordis was
offline is found at his next start, and the panel's Overview keeps a warning until the feature has a channel again.

Feature ideas borrowed from community tools: Genesis/WFCD (world-state commands, trackers), Warframe Hub (personal
notifications), warframestat.us (item and drop data) and the wiki.

## 1. Create the Discord application

For a bot on Fluxer, follow [docs/fluxer.md](docs/fluxer.md) instead.

1. Go to <https://discord.com/developers/applications> → **New Application**.
2. **Bot** tab → **Reset Token** → copy it into `DISCORD_TOKEN`.
   Only if you want welcome messages: enable **Server Members Intent** there and set `ENABLE_WELCOME=true`.
3. Invite it to the clan server (replace `APP_ID` with the Application ID from **General Information**):
   `https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=84992`
   (View Channels, Send Messages, Embed Links, Read Message History). To let an announcement ping a role that isn't
   "mentionable", also give the bot **Mention @everyone, @here, and All Roles**.
4. Copy the server ID (Discord settings → Advanced → Developer Mode, then right-click the server) into `DISCORD_GUILD_ID`.

Slash commands are registered to that server automatically on startup. Then run `/setup feed` for each World State board and `/setup announcements`.

**Name and avatar:** on startup the bot renames itself to `BOT_NAME` (default `Cephalon Ordis`) and uploads
`assets/clan-logo.png` as its avatar. It only sends a change when something differs, because Discord allows just
a couple of changes per hour. To change the logo, replace that file and ship a new image. The application name in
the Developer Portal (General Information → Name) is separate: set it to `Cephalon Ordis` there too.

**Clan time zone:** `CLAN_TIMEZONE` (default `Europe/Berlin`, German time with the summer-time change; also on the panel's Config page, under Identity) is a zone name such as
`Europe/Berlin`. A repeating event keeps its time of day in that zone when the clocks change; with `UTC` it would move by
an hour for everyone twice a year. Event times themselves are still typed in UTC.

## 2. Configure

Copy `.env.example` to `.env` and fill it in. Required: `DISCORD_TOKEN`, `DISCORD_GUILD_ID` (for Fluxer: `CHAT_PLATFORM=fluxer`,
`FLUXER_TOKEN`, `FLUXER_GUILD_ID`).
Set `MCP_AUTH_TOKEN` (24+ characters) to enable the MCP endpoint:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## 3. Run

### Docker stack (recommended)

`docker-compose.yml` is the full production stack:

| Service | Image | Role |
| --- | --- | --- |
| `bot` | `$DOCKERHUB_IMAGE:$BOT_TAG` | The bot and MCP server. SQLite database in the `bot-data` volume |
| `caddy` | `caddy:2-alpine` | Public HTTPS for `https://$BOT_DOMAIN/mcp` with automatic Let's Encrypt certificates |
| `watchtower` | `nickfedor/watchtower:1` | Checks Docker Hub every `WATCHTOWER_POLL_INTERVAL` seconds and restarts the bot on a new image |

The bot image is built by GitHub Actions for `linux/amd64` and `linux/arm64`, so a Raspberry Pi works.

1. Point a DNS record (`BOT_DOMAIN`) at the server and open ports **80** and **443**.
2. Next to `docker-compose.yml`, copy `.env.example` to `.env` and fill it in. Required: `DISCORD_TOKEN`,
   `DISCORD_GUILD_ID`, `DOCKERHUB_IMAGE` and `BOT_DOMAIN`. Also set `MCP_AUTH_TOKEN` and
   `MCP_ALLOWED_HOSTS=<BOT_DOMAIN>,localhost,127.0.0.1`.
3. Start it:

   ```bash
   docker compose up -d
   ```

**Portainer:** create a stack from this repository (compose path `docker-compose.yml`) or paste the file. Then
enter the same variables under *Environment variables*. Nothing else needs to be on the host.

**Release flow:** merging to `main` publishes `:latest`, and Watchtower rolls it out within a few minutes.
Set `BOT_TAG` to a version such as `1.2.0` to stay on that release. Watchtower only touches the `bot` container,
because it is the only one with the `com.centurylinklabs.watchtower.enable` label. If the Docker Hub
repository is private, mount a `config.json` with registry credentials into Watchtower.

The bot also listens on `127.0.0.1:3000` on the host itself, for health checks and a Claude Code running on the
server. Watchtower needs the Docker socket, which gives root-level access to the host. Remove the service if
you'd rather update with `docker compose pull && docker compose up -d`.

### Watching it from outside

The bot's own status reports (`/setup status`) cannot say that the bot is down, because they come from the bot. `GET /health` needs
no login and answers `{"status":"ok","discord":true}` with HTTP 200 while the bot is connected (to Discord, or to Fluxer for a bot there: the field keeps its name), and
`{"status":"starting","discord":false}` with HTTP 503 while it is not, so anything that can fetch an address can watch it. The live
deployment is watched by a Home Assistant in the same house, set up without a line of YAML:

- a **Scrape** sensor on `https://<your address>/health`, selector `body`, value template
  `{{ 'up' if value_json is defined and value_json.status == 'ok' else 'down' }}`;
- an automation that refreshes that sensor once a minute (`homeassistant.update_entity`; Scrape on its own asks every 10 minutes);
- a **Template** binary sensor on top (`{{ is_state('sensor.<that sensor>', 'up') }}`, device class *connectivity*, *delay off* 5
  minutes), so a restart during an update says nothing;
- an automation that sends a phone notification when the binary sensor turns off and another one when it turns on again.

Asking the public address also tests the tunnel or proxy in front of the bot, not only the container.

### Locally

Requires Node.js 24+.

```bash
npm ci
npm run dev
```

## Ordis on Fluxer

[Fluxer](https://fluxer.com) is an open-source chat app much like Discord, and the clan's Ordis has lived there since December
2026. He does everything there that he does on Discord: it is the same image, started with `CHAT_PLATFORM=fluxer`. Fluxer has no slash commands, buttons, menus, forms or answers
only one person sees, so there:

- commands are written as messages: `/price nova prime set`, and `!price …` or `@Cephalon Ordis /price …` work too.
  `/help` lists them all and `/help track` explains one;
- buttons are reactions under the message, a menu is a numbered list in a private message, and a form asks its questions
  in a private message;
- an answer only for you stands in the channel for a few seconds, or comes as a private message;
- a clan event's post is pinned instead of a server event.

One bot serves one server. For both, run a second container with a data volume of its own. [docs/fluxer.md](docs/fluxer.md)
has the setup, the lines for a Portainer stack, how to move the Discord server over with a backup, and what can't come
along (people have other IDs on Fluxer).

## Admin panel

`https://<PUBLIC_URL>/admin` is a web panel for clan admins. You log in with Discord (on Fluxer, with your Fluxer account), and only whitelisted IDs get in.

| Page | What you can do |
| --- | --- |
| Overview | Health at a glance: the bot, every background job, the world state, each World State board, members, the next event, the latest backup and database copy, where every feature posts, and a warning when a feature lost its channel |
| Settings | Every channel (World State boards, chat, mod and audit logs, welcome, weekly, news, …) and the LFG activities |
| Announce | Write and post an announcement, optionally pinging a role |
| Messages | Edit the text of any message Ordis wrote |
| Events | Create clan events (posted with RSVP buttons), make them repeat, cancel a round or stop a series |
| Members | Roster and warnings: remove members, clear warnings |
| Backups | Take, download and delete server backups (restoring stays in Discord with `/backup load`); the nightly copies of Ordis's database, "Copy now", and a download for owners |
| Screenshots | Try the screenshot-roles readers (OCR, the local model, the cloud model) on a picture, without giving any roles |
| Rivens | The riven scan channel, the background market read, a screenshot test and the latest scans |
| Config | Change settings (world state, models, queues, the riven reader, …) without a redeploy |
| Admins | Add or remove panel admins by Discord ID |

**Setup:**
1. In the Discord Developer Portal, open OAuth2 → Redirects and add `https://<PUBLIC_URL>/admin/callback`.
2. Copy the OAuth2 Client Secret.
3. Set `DISCORD_CLIENT_SECRET`, `PUBLIC_URL`, and optionally `PANEL_OWNER_IDS` in the stack. `PANEL_OWNER_IDS` defaults to the clan's owners on Fluxer (Flavio and Tumba); on Discord nobody is built in, so name yours. Owners can't be removed from the panel.

On Fluxer the address goes under your application's **Redirect URIs**, the secret is `FLUXER_CLIENT_SECRET`, and
`PANEL_OWNER_IDS` is your user ID on Fluxer (left empty: the clan's owners; [docs/fluxer.md](docs/fluxer.md)).

**Security:**
- **Login:** Discord OAuth asks only for the `identify` scope, and Discord's access token is used once and never stored.
- **Sessions:** kept in the database behind an HMAC-signed cookie that is HttpOnly, Secure and SameSite=Lax, scoped to `/admin`, and valid for 7 days.
- **Every request** re-checks the whitelist, so removing an admin signs them out immediately.
- **Forms** carry a CSRF token. Destructive buttons need a "sure" tick.
- **Logging:** every change is posted to the mod log.
- **Every web answer** (panel, status page, MCP) is sent with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and a `Referrer-Policy`, plus `Strict-Transport-Security` when `PUBLIC_URL` is an `https://` address. A failed request is logged and answered with one short line, never a stack trace.

## Web endpoints

The bot's HTTP port (3000 in the container) serves:

| Path | What |
| --- | --- |
| `/admin` | Admin panel (see above) |
| `/` | The public status page: one line on the bot, a strip with the next cycle change, Baro, the Arbitration and the sortie, then four sections of tiles (open worlds; the Void, with every open fissure and filters; resets; events and trading, where Baro's stock is listed with what each item sells for, best plat per ducat first) that open and close. Countdowns tick every second and the page updates itself every minute without reloading |
| `/status.json` | The same data as JSON |
| `/logo.png` | The clan logo |
| `/health` | `{"status":"ok","discord":true}` once connected to Discord, or to Fluxer for a bot there (used by the Docker health check) |
| `/mcp` | MCP endpoint (below), only when `MCP_AUTH_TOKEN` is set |

The status page shows no member names or Discord IDs. Anyone who can reach the URL can see it, so keep it behind
Cloudflare Access if your event titles are private.

## MCP server

`POST /mcp` speaks MCP over Streamable HTTP and requires `Authorization: Bearer <MCP_AUTH_TOKEN>`.

| Tool | Kind |
| --- | --- |
| `get_worldstate`, `get_fissures`, `lookup_item`, `price_check`, `relic_values`, `search_drops`, `search_wiki`, `search_web` | Warframe data (read-only; `search_web` needs a SearXNG) |
| `grade_riven`, `find_rivens`, `riven_top_rolls`, `riven_status`, `riven_table_check` | Rivens (read-only) |
| `get_clan_overview`, `list_clan_members`, `list_channels_and_roles`, `get_server_structure`, `read_messages`, `list_events`, `list_self_roles`, `list_activities`, `list_inactive_members`, `list_member_levels`, `list_backups` | Clan & server info (read-only) |
| `get_bot_health`, `get_ai_log`, `test_answer` | Ordis's health and answers (read-only) |
| `create_event`, `cancel_event`, `set_event_repeat`, `send_announcement`, `post_message`, `edit_message`, `delete_message`, `clear_messages`, `post_roles_panel`, `send_weekly_now`, `test_welcome` | Post to the server |
| `register_member`, `remove_member`, `set_member_level`, `set_self_role`, `set_activity`, `remove_activity`, `update_bot_settings` | Clan roster and settings |
| `create_category`, `create_channel`, `edit_channel`, `set_channel_permissions`, `archive_channel`, `create_role`, `edit_role`, `delete_role`, `edit_server`, `create_backup` | Server admin (channels are archived, never deleted) |
| `update_bot`, `restart_bot` | Pull a new image now, or restart |
| `get_fluxer_instance`, `update_fluxer_instance`, `get_fluxer_limits`, `update_fluxer_limits`, `sync_fluxer_admin_trait`, `get_fluxer_badges`, `set_up_fluxer_badges`, `give_fluxer_badge`, `list_fluxer_signups`, `review_fluxer_signup`, `find_fluxer_user`, `list_fluxer_reports`, `resolve_fluxer_report` | Only on Fluxer, with `FLUXER_ADMIN_KEY`: the instance itself (settings, limits such as the largest upload, rules that give the community's admins or its channels more, the clan's badges on profiles, sign-ups, people, reports; `docs/fluxer.md`) |

**Claude Code** — this repo ships a project `.mcp.json`, which points at the clan's live bot. Export the token before
starting Claude Code, and for a bot of your own also its public URL `https://<BOT_DOMAIN>/mcp`. Then approve the
`cephalon-ordis` server when prompted:

```bash
export RATS_DEN_MCP_TOKEN=<your MCP_AUTH_TOKEN>
```

```bash
export RATS_DEN_MCP_URL=https://bot.example.com/mcp
```

Or add it to any project/user scope by hand:

```bash
claude mcp add --transport http cephalon-ordis https://bot.example.com/mcp --header "Authorization: Bearer <token>"
```

A second bot, say one on Fluxer beside one on Discord, has an MCP server of its own, with the same tools for its server:

```bash
claude mcp add --transport http --scope user cephalon-ordis-fluxer https://fluxer-bot.example.com/mcp --header "Authorization: Bearer <its token>"
```

## CI/CD

`.github/workflows/docker-publish.yml` runs typecheck + tests, then builds the multi-arch image:

- push to `main` → `:latest` and `:sha-<short>`
- tag `v1.2.3` → `:1.2.3`, `:1.2` and `:sha-<short>`
- pull requests → build only, nothing pushed

It uses the repository secrets `DOCKER_USERNAME` and `DOCKER_PASSWORD` (preferably a Docker Hub access token with
read/write scope rather than the account password). The image name defaults to `<DOCKER_USERNAME>/rats-den-warframe-bot`; set a repository
**variable** `DOCKERHUB_IMAGE` to override it.

`.github/workflows/dependency-check.yml` asks npm on the 1st of every month whether a package in `package-lock.json` has a known
vulnerability (`npm audit`; nothing is installed for it). What it finds is kept in one issue with the label `dependency-check`: each
package with its severity, the advisories, the dependency that brings it in, how to fix it, and whether it is in the bot's image or
only among the build and test tools. A later run rewrites the issue and adds a comment, and the first run that finds nothing closes
it, so an open issue always means there is something to update. A run that could not ask npm fails instead of reporting nothing. Run
it by hand under **Actions → Dependency check → Run workflow**. Usually the fix is `npm audit fix`, then `npm run typecheck`,
`npm test`, commit `package-lock.json` and push. GitHub switches a schedule off after 60 days without a commit in a public
repository (it sends a mail first); the workflow's page has a button to switch it on again.

## Data sources

- World state: the community [warframestat.us](https://docs.warframestat.us) API (`api.warframestat.us/<platform>`). The bot does not
  call Digital Extremes' own `api.warframe.com`, which their terms don't allow and which can get an IP blocked from logging in to the game
- Arbitration schedule and tiers: [browse.wf](https://browse.wf) (calamity-inc, MIT)
- Prices and riven listings: [warframe.market](https://warframe.market) API v2
- Relic values: WFInfo's price and relic tables, served by [warframestat.us](https://docs.warframestat.us)
- Drop tables and item data: [warframestat.us](https://docs.warframestat.us)
- Wiki: [wiki.warframe.com](https://wiki.warframe.com) (MediaWiki API, kept as a local index)
- Game news: the world state's news and Warframe's official Steam announcements
- AlecaFrame stats: [stats.alecaframe.com](https://alecaframe.com), only for members who link their own public token

Not affiliated with Digital Extremes.
