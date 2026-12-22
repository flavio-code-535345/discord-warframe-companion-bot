# Ordis on Fluxer

[Fluxer](https://fluxer.com) is an open-source chat app that works much like Discord. Ordis runs there with everything he does on
Discord: the same commands, World State boards, DMs, squads, moderation, backups, admin panel and MCP server. What Fluxer doesn't have
(slash commands, buttons, menus, forms, answers only you see, server events) he does with what it has; [the table below](#how-it-works-for-members)
says how. The Rats Den's own Ordis has lived on Fluxer since December 2026.

It is the same program and the same Docker image: `CHAT_PLATFORM` says which service it serves. One running bot serves one server on one
service. To have Ordis on Discord and on Fluxer, run two containers, each with a data volume of its own.

1. [Set it up](#set-it-up)
2. [How it works for members](#how-it-works-for-members)
3. [Move the Discord server over](#move-the-discord-server-over)
4. [Good to know](#good-to-know)
5. [When something doesn't work](#when-something-doesnt-work)

## Set it up

### 1. Create the bot

You need a Fluxer account with a confirmed email address, and a community you own or where you may *Manage community*.

1. **User Settings → Applications → Create application**, for example `Cephalon Ordis`.
2. **Secrets & tokens:** copy the **Bot token**, and the **Client secret** if you want the admin panel. Fluxer shows both only once; *Regenerate*
   makes a new one.
3. **Bot profile:** a username (letters, numbers and underscores, such as `Cephalon_Ordis`) and a picture (`assets/clan-logo.png`). In your
   community he gives himself the name from `BOT_NAME` and the clan logo.
4. For the admin panel, under **Redirect URIs → Add redirect**: `https://<address of this bot>/admin/callback`.
5. Turn **Public bot** off if nobody else should add him to a community. Leave **Require OAuth2 code grant** off.

### 2. Give him his settings

| Variable | Value |
| --- | --- |
| `CHAT_PLATFORM` | `fluxer` |
| `FLUXER_TOKEN` | the bot token |
| `FLUXER_GUILD_ID` | the ID of the community: right-click it → **Copy community ID** |
| `FLUXER_CLIENT_SECRET` | the client secret (admin panel only) |
| `PUBLIC_URL` | the address *this* bot is reached at, another one than the Discord bot's (for the admin panel and the example pictures of the screenshot channel) |
| `PANEL_OWNER_IDS` | your user ID on Fluxer: click your name at the bottom left → **Copy user ID**. It is another one than on Discord. Left out: the clan's owners on fluxer.chiavino.de (Flavio and Tumba) |
| `MCP_AUTH_TOKEN` | a new token for this bot's MCP server |
| `MCP_ALLOWED_HOSTS` | optional: the host name of *this* bot's address. Never the Discord bot's value: with it, this MCP server refuses every request |
| `FLUXER_URL` | only for a Fluxer you host yourself: its address |
| `FLUXER_ADMIN_KEY` | optional, only for a Fluxer you host yourself: an admin key, so the MCP server can manage the instance itself (step 5) |

Everything else (`WORLDSTATE_ENABLED`, the clan name and time zone, the screenshot models, …) means the same as for the Discord bot.
What you set on the Discord bot's **Config** page lives in its own database: set it again on this bot's panel, or as variables here.
`ENABLE_MESSAGE_CONTENT` and `ENABLE_MEMBER_LOGGING` are not needed: Fluxer has no switches for them. New members are greeted unless
`ENABLE_WELCOME` is `false`.

**In a stack that has its values written in the YAML** (Portainer), add a second service next to the Discord bot, and its volume to the
`volumes:` at the end:

```yaml
  ordis-fluxer:
    image: <the image of your Discord bot>
    restart: unless-stopped
    environment:
      CHAT_PLATFORM: fluxer
      FLUXER_TOKEN: "<bot token>"
      FLUXER_GUILD_ID: "<community ID>"
      FLUXER_CLIENT_SECRET: "<client secret>"
      PUBLIC_URL: "https://<address of this bot>"
      PANEL_OWNER_IDS: "<your user ID on Fluxer>"
      MCP_AUTH_TOKEN: "<a new long random text>"
      MCP_ALLOWED_HOSTS: "<host name of this bot's address>"
      WORLDSTATE_ENABLED: "true"
      # ... and what else your Discord bot has here (names, time zone, models), without the DISCORD_ lines
      # and with nothing of the Discord bot's PUBLIC_URL, MCP_AUTH_TOKEN or MCP_ALLOWED_HOSTS
    volumes:
      - fluxer-data:/app/data
    ports:
      - "3001:3000"
    labels:
      com.centurylinklabs.watchtower.enable: "true"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL

volumes:
  fluxer-data:
```

**With the `docker-compose.yml` of this repository**, copy `.env` to `.env.fluxer`, change the values from the table there, set
`BOT_LOCAL_PORT=3001`, and start only the bot a second time:

```bash
docker compose -p rats-den-fluxer --env-file .env.fluxer up -d bot
```

Watchtower updates both bots: they carry the same label.

### 3. Invite him

Start the container and look at its log. While Ordis isn't in the community, it says:

```
[fluxer] the bot is not in guild …; invite it: https://…
```

Open that link, pick the community and authorize. He settles in by himself; no restart is needed. The first time he adds his 77 Warframe icons
to the community's emojis (it has room for 500), which takes about four minutes.

Then open **Community settings → Roles** and drag his role above every role he hands out or takes away.

**Which permissions?** The link asks for what he has on Discord, Administrator included. You can untick that on the page: then he doesn't see
private categories, a restored backup lacks every permission he doesn't have himself, and the MCP's server tools reach only as far as his other
permissions. Without one of the others, only the feature it is for is missing.

### 4. Choose his channels

Type the commands as you know them, or use the admin panel or the MCP server:

```
/setup feed fissures #fissures
/setup chat #ask-ordis
/setup announcements #announcements
/setup modlog #mod-log
```

`/help` lists every command, `/help setup` explains one.

### 5. Connect the MCP server

The Fluxer bot has the same MCP tools for *its* community: channels, roles, permissions, messages, events, backups and settings. In Claude Code,
add it beside the Discord one:

```bash
claude mcp add --transport http --scope user cephalon-ordis-fluxer https://<address of this bot>/mcp --header "Authorization: Bearer <its MCP_AUTH_TOKEN>"
```

**The instance itself.** On a Fluxer you host yourself, the MCP server can also manage the instance: its settings (sign-ups, the single
community, direct messages, services), its limits (the largest upload, message length, screen sharing), the sign-ups that wait for
approval, people, their badges and reports. It needs an admin key:

1. In Fluxer's admin panel (`/admin` on your instance's address), open **Admin API Keys** and create a key for Ordis.
2. Tick `instance:config:view`, `instance:config:update`, `instance:limit_config:view`, `instance:limit_config:update`,
   `registration:review`, `user:lookup`, `user:update:traits`, `user:update:badges`, `badge:list`, `badge:create`, `badge:update`,
   `report:view` and `report:resolve`, and nothing else. An expiry date is optional.
3. Put the key (it starts with `fa_`) into the bot's `FLUXER_ADMIN_KEY` and restart him.

The tools are `get_fluxer_instance`, `update_fluxer_instance`, `get_fluxer_limits`, `update_fluxer_limits`, `sync_fluxer_admin_trait`,
`get_fluxer_badges`, `set_up_fluxer_badges`, `give_fluxer_badge`, `list_fluxer_signups`, `review_fluxer_signup`, `find_fluxer_user`,
`list_fluxer_reports` and `resolve_fluxer_report`. They never set a secret (passwords, client secrets, API keys: type those into the
admin panel yourself), never show an e-mail address, a birthday or an IP, and can't delete or ban anyone. A key can do only what is
ticked for it, and Fluxer lets no key make keys or hand out rights. Whoever has the bot's `MCP_AUTH_TOKEN` can use these tools, so keep
that token as safe as the key.

**Badges on profiles.** The clan has a set of 27 badges (`assets/badges`): one for each level role, from *Initiate* at level 1 to *Eternal*
at level 60, and 14 awards such as *Founder*, *Mentor* or *Event Champion*. `set_up_fluxer_badges` puts them on the instance, and nothing
happens before somebody runs it. A badge of the same name that is there already is used instead of making a second one. From then on:

- Every member wears the badge of the highest level they reached, and no other level badge. It changes when the level does, also after
  `/xp setlevel` and `/xp reset`, and once an hour Ordis makes up for what was missed.
- The awards are given by hand, with `give_fluxer_badge` or in Fluxer's admin panel. Ordis leaves them, and every other badge, as they are.
- To stop it, delete the level badges in the admin panel, or turn leveling off (`/setup off feature:Leveling`; what people wear then stays).
  A badge that was deleted comes back only when the tool is run again.
- For other artwork, replace the pictures (square WebP files of 128 to 1024 pixels) and run the tool with `update: true`.

**Uploads for the admins only.** A limit of the instance counts everywhere, direct messages included, and above a channel's permissions.
Fluxer applies a rule for a trait only to raise a limit above the default rule, so the admins keep uploads like this:

1. Add a rule `admins` for the trait `community_admin` with the normal values (`update_fluxer_limits` with `traits`), e.g.
   `max_attachments_per_message` 10 and `max_attachment_file_size` 26214400 (25 MiB).
2. Run `sync_fluxer_admin_trait`: Ordis gives the trait to the community's admins (the members whose roles give Administrator, the owner
   and himself) and, every 10 minutes after that, to whoever becomes one, and takes it from whoever stops being one. A trait someone was
   given by hand stays.
3. Only then set both limits to 0 in the rule `default`: everyone else can no longer upload, and Fluxer refuses a file before it is
   stored.
4. On a Fluxer before version 2026.1218, also set `max_favorite_memes` to 0 in `default`, and to its normal value (500) in `admins`: there
   a copy of everything a member adds to the saved media is stored, links included, without a look at the two limits above.

Two small things have no limit at all: a shared theme of the app (a text file of up to 8 MiB), and entrance sounds, which only Fluxer's app
hides when their switch is off, not its server (8 sounds of up to 1 MiB a person).

**Screenshots in some channels anyway.** Without uploads, members can't post screenshots for the screenshot roles and the riven channel. A
rule for a community feature brings them back, because it counts inside the community and never in direct messages:

1. Take *Attach files* from @everyone, and allow it only in those channels.
2. Add a rule `community` (`update_fluxer_limits` with `community_features` `["BANNER"]`: Fluxer gives every community this feature, and
   its staff can't take it away), e.g. `max_attachments_per_message` 3 and `max_attachment_file_size` 8388608 (8 MiB, the largest picture
   Ordis reads).

Setting both limits to 0 in that rule closes the channels again.

## How it works for members

| On Discord | On Fluxer |
| --- | --- |
| Slash commands | The same commands, written as a message: `/price nova prime set`, `/track fissure axi capture steel path`. The order doesn't matter, and anything can be named: `/track price item:nova prime set below:100`. `!price …` and `@Cephalon Ordis /price …` work too |
| The list of commands | `/help`, and `/help track` for one of them |
| Suggestions while typing | Ordis takes the name that fits, forgives a wrong letter, and asks when several fit |
| Buttons | Reactions under the message, with a line that says what each one does. Ordis takes your reaction back, so you can tap it again |
| Menus | A reaction opens the list as a private message. Answer with the number (`3`; in a list to tick also `1 3 5` or `2-4`), or tap it |
| Forms (`/sticky set`) | One question after the other in a private message; `skip` and `cancel` work |
| Answers only you see | A short one stands in the channel for a few seconds and deletes itself. A longer one comes as a private message, with 📬 on your command |
| Staff commands | The command disappears from the channel, and the answer comes as a private message |
| Server events | The post of a clan event is pinned while the event is ahead or running |
| `/kick`, `/ban` | Fluxer's app keeps these two for itself. `!kick` and `!ban` are the ones Ordis checks and logs |

Two things every member needs for that:

- **Private messages from Ordis:** in the community's **Privacy settings**, *Let bots in this community DM you* has to be on.
- **A confirmed email address:** without one, Fluxer doesn't let anyone react. Typed commands and answers by number work anyway.

## Move the Discord server over

A server backup taken on Discord can be loaded on Fluxer. It brings the roles with their colours, order and permissions, the categories and
channels with theirs, the emojis, the last 50 messages of each channel (when the backup has messages), the channels Ordis uses, the role
menu, the sticky messages, the squads' pictures and the channels without XP. Take a fresh backup for it: one from before 22 December 2026 has no cards (rules and
guides posted by Ordis), no role menu and no sticky messages.

1. On Discord: `/backup create`, then `/backup download` and save the file.
2. Give Ordis's role on Fluxer **Administrator**, at least for now. Nobody can hand out rights they don't have.
3. On Fluxer: write `/backup import` and attach the file to the same message.
4. `/backup load <id> missing`. Ordis first shows what he would do, and starts when you confirm.

Fluxer lets a bot make 10 roles and 10 channels a minute, so a server with 70 roles and 40 channels takes about a quarter of an hour. If it is
cut short, load the backup again: Ordis finds what is there already and goes on where he was. He never deletes anything.

**What can't come along:** a person has another ID on Fluxer than on Discord. So members and the roles they have, bans and permissions of
single people stay behind, and so does what Ordis knows about members: in-game names, trackers, wishlists, levels, birthdays, warnings and
reminders. Settings from the panel's Config page also have to be made again, because the new bot has its own data, and so does the clan
emblem for the screenshot roles (`/setup ssroles` with a screenshot of a profile). Posts in forums stay behind too. Pictures and files
people uploaded come along as links to Discord, which stop working after about a day: save what you want to keep.

## Good to know

- **Both bots ask for the Warframe data themselves**, each at the usual gentle pace.
- **The example pictures of the screenshot channel** need `PUBLIC_URL`, because Fluxer loads them from there.
- **The `/health` address** works the same, so what watches the Discord bot can watch this one too.
- **The data volume belongs to one service.** A bot started with the other one's volume stops at once and says so.
- **Not tried yet:** Fluxer's mobile apps. In the browser and on the desktop a text such as `/price …` is sent as a normal message, which is what
  the typed commands rest on.

## When something doesn't work

| What you see | What it means |
| --- | --- |
| `cannot start: this data folder belongs to the bot on Discord` | The container needs a volume of its own |
| `cannot start: Could not read the Fluxer instance at …` | Fluxer, or the address in `FLUXER_URL`, didn't answer. The container tries again by itself |
| `login failed — check FLUXER_TOKEN` | The token is wrong or was regenerated. It has a dot in it: `<application ID>.<secret>` |
| `the bot is not in guild …; invite it: …` | Open the link (step 3), or check `FLUXER_GUILD_ID` |
| `could not put … under a message in <#…>` | In that channel he may not read the history or add reactions, so its buttons are missing |
| `may not take reactions back in <#…>` | He lacks *Manage messages* there: a reaction has to be taken away by hand before it can be tapped again |
| `Ordis may not create emojis in the server` | He lacks *Create emoji & stickers* and writes with plain emojis until he has it |
| A moderation command says "Something went wrong", and the log shows `TWO_FACTOR_REQUIRED` | The community asks its moderators for two-factor authentication, and a bot counts as its owner: turn it on for the account that created the application |
| Answers never arrive | The member's private messages are off (see above). Ordis says so in the channel for a moment |
| Fluxer refuses the picture of a badge, in the admin panel too | A badge's picture counts as an upload by everyone: the limit `avatar_max_size` of the rule `default` has to be larger than the file |
