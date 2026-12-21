import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import type { RivenCrawlRow, RivenListing, RivenStat } from './rivens/types.js';

export type RsvpStatus = 'going' | 'maybe' | 'declined';

export interface GuildSettings {
  guildId: string;
  /** The World State channels (src/discord/feeds): one live board each. Alerts, Gifts of the Lotus, events and Nightwave. */
  alertsChannelId: string | null;
  /** Now, the next 48 hours with tiers, and the week's best. */
  arbitrationsChannelId: string | null;
  fissuresChannelId: string | null;
  /** Sortie, Archon Hunt, Archimedea and the Steel Path honors. */
  sortieChannelId: string | null;
  /** Open worlds, Duviri and bounties. */
  cyclesChannelId: string | null;
  /** Baro, Darvo, Varzia and Teshin. */
  tradersChannelId: string | null;
  invasionsChannelId: string | null;
  announcementsChannelId: string | null;
  welcomeChannelId: string | null;
  /** Channel where Ordis answers every message (needs the Message Content intent). */
  chatChannelId: string | null;
  /** Channel where moderation actions are logged. */
  modLogChannelId: string | null;
  /** Honeypot: anyone without moderator powers who posts here is removed. Action is 'ban', 'softban' or 'kick'. */
  honeypotChannelId: string | null;
  honeypotAction: string | null;
  /** Category for auto-created squad voice channels (/lfg); null leaves squads without voice. */
  lfgVoiceCategoryId: string | null;
  /** Minutes a squad waits for its host to be in voice before closing (default 5). */
  lfgVoiceGraceMinutes: number | null;
  /** Join-to-create: joining this voice channel makes a personal room for the member. */
  autoVcHubChannelId: string | null;
  /** Screenshot roles: members post their profile card here to get the roles it earns. */
  ssRolesChannelId: string | null;
  /** Leveling is on unless this is 1. */
  levelingOff: number | null;
  /** Where level-ups are announced; null announces in the channel the member was talking in. */
  levelChannelId: string | null;
  /** Audit log: deleted/edited messages, role and channel changes, voice, joins. Falls back to the moderation log channel. */
  auditLogChannelId: string | null;
  /** Staff channel for the bot's start / shutdown / restart reports. */
  statusChannelId: string | null;
  /** Riven scanning: members post riven screenshots here and Ordis grades them. */
  rivenChannelId: string | null;
  /** Where a squad is posted when its activity has no channel of its own and it wasn't asked for in a channel. */
  lfgChannelId: string | null;
  /** Where birthdays are announced. */
  birthdayChannelId: string | null;
  /** Where the Monday reset post goes. */
  weeklyChannelId: string | null;
  /** Where the list of active promo codes is kept. */
  promoChannelId: string | null;
  /** Where new game news (in-game news and Steam announcements) is posted. */
  newsChannelId: string | null;
}

/** Where an answer came from: a quoted wiki sentence or a direct lookup (prices, drops, world state, wiki links...). Older rows may name removed sources ('local', 'cloud', 'correction'). */
export type AiSource = 'excerpt' | 'lookup';

export interface AiLogEntry {
  id: number;
  at: number;
  userId: string;
  userName: string;
  channelId: string | null;
  via: 'chat' | 'ask' | 'dm';
  question: string;
  intent: string | null;
  source: AiSource;
  model: string | null;
  found: boolean;
  ms: number;
  answer: string | null;
}

export type NewAiLogEntry = Omit<AiLogEntry, 'id'>;

/** One member's XP. The level is derived from it (see leveling/xp.ts). */
export interface MemberXp {
  userId: string;
  xp: number;
  messages: number;
  lastXpAt: number;
}

/** A message Ordis keeps at the bottom of a channel by deleting and reposting it after anyone else talks. */
export interface Sticky {
  channelId: string;
  guildId: string;
  title: string | null;
  content: string;
  /** The bot's current copy, so it can be deleted when the next one is posted. */
  messageId: string | null;
  /** Clean mode: everything other members post here is deleted, so the sticky is all that is ever in the channel. */
  deleteOthers: boolean;
  /** A picture shown under the text (an https URL). */
  imageUrl: string | null;
  createdBy: string;
  updatedAt: number;
}

export interface TempVoice {
  channelId: string;
  guildId: string;
  ownerId: string;
  createdAt: number;
}

/** GuildSettings field → guild_settings column. Adding a setting means a migration plus one line here. */
const SETTINGS_COLUMNS: [Exclude<keyof GuildSettings, 'guildId'>, string][] = [
  ['alertsChannelId', 'alerts_channel_id'],
  ['arbitrationsChannelId', 'arbitrations_channel_id'],
  ['fissuresChannelId', 'fissures_channel_id'],
  ['sortieChannelId', 'sortie_channel_id'],
  ['cyclesChannelId', 'cycles_channel_id'],
  ['tradersChannelId', 'traders_channel_id'],
  ['invasionsChannelId', 'invasions_channel_id'],
  ['announcementsChannelId', 'announcements_channel_id'],
  ['welcomeChannelId', 'welcome_channel_id'],
  ['chatChannelId', 'chat_channel_id'],
  ['modLogChannelId', 'mod_log_channel_id'],
  ['honeypotChannelId', 'honeypot_channel_id'],
  ['honeypotAction', 'honeypot_action'],
  ['lfgVoiceCategoryId', 'lfg_voice_category_id'],
  ['lfgVoiceGraceMinutes', 'lfg_voice_grace_minutes'],
  ['autoVcHubChannelId', 'auto_vc_hub_channel_id'],
  ['ssRolesChannelId', 'ss_roles_channel_id'],
  ['levelingOff', 'leveling_off'],
  ['levelChannelId', 'level_channel_id'],
  ['auditLogChannelId', 'audit_log_channel_id'],
  ['statusChannelId', 'status_channel_id'],
  ['rivenChannelId', 'riven_channel_id'],
  ['lfgChannelId', 'lfg_channel_id'],
  ['birthdayChannelId', 'birthday_channel_id'],
  ['weeklyChannelId', 'weekly_channel_id'],
  ['promoChannelId', 'promo_channel_id'],
  ['newsChannelId', 'news_channel_id'],
];
const NUMERIC_SETTINGS = new Set(['lfgVoiceGraceMinutes', 'levelingOff']);

/** One role in the self-assign menu (/roles), shown in its group's select menu. */
export interface SelfRole {
  roleId: string;
  group: string;
  label: string;
  emoji: string | null;
  description: string | null;
  position: number;
}

export interface Giveaway {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  hostId: string;
  prize: string;
  winners: number;
  endsAt: number;
  ended: boolean;
  winnerIds: string[];
}

export interface Birthday {
  userId: string;
  month: number;
  day: number;
}

export interface Reminder {
  id: number;
  guildId: string;
  userId: string;
  channelId: string | null;
  message: string;
  dueAt: number;
  createdAt: number;
  attempts: number;
}

/** When a member last wrote or was in voice (null: not since tracking began). */
export interface MemberActivity {
  userId: string;
  lastMessageAt: number | null;
  lastVoiceAt: number | null;
}

export interface Warning {
  id: number;
  guildId: string;
  userId: string;
  moderatorId: string;
  reason: string;
  createdAt: number;
}

export interface StoredBackup {
  id: number;
  guildId: string;
  createdAt: number;
  label: string | null;
  auto: boolean;
  /** JSON of BackupSummary (counts and size), so listings don't load the full snapshot. */
  summary: string;
}

export interface PanelAdmin {
  userId: string;
  addedBy: string;
  addedAt: number;
  note: string | null;
}

export interface PanelSession {
  id: string;
  userId: string;
  username: string;
  avatar: string | null;
  csrf: string;
  expiresAt: number;
}

/** What a channel's overwrite for one target said about sending before /lock, so /unlock can put it back. */
export type LockPrevious = 'allow' | 'deny' | 'neutral';

export interface AlecaLink {
  userId: string;
  /** AlecaFrame's public-link token: read-only, revocable in AlecaFrame. */
  token: string;
  username: string | null;
  /** What the link shares (AlecaFrame's PublicLinkParts flags). */
  parts: number;
  linkedAt: number;
}

export interface Tracker {
  id: number;
  guildId: string;
  userId: string;
  spec: string;
  createdAt: number;
}

/** A prime set a member is collecting (/wishlist). */
export interface Wish {
  id: number;
  guildId: string;
  userId: string;
  /** The set's name as the relic book has it ("Saryn Prime"). */
  item: string;
  /** The names of the parts the member already has. */
  have: string[];
  createdAt: number;
}

export interface Member {
  guildId: string;
  userId: string;
  ign: string;
  masteryRank: number | null;
  platform: string | null;
  registeredAt: number;
}

export interface ClanEvent {
  id: number;
  guildId: string;
  title: string;
  description: string | null;
  startsAt: number;
  /** When the event ends, or null for an event with no set end. */
  endsAt: number | null;
  createdBy: string;
  channelId: string | null;
  messageId: string | null;
  reminded: boolean;
  cancelled: boolean;
  /** True once the bot has re-rendered the event's post as ended. */
  ended: boolean;
  /** The matching native Discord scheduled event, if one could be created. */
  discordEventId: string | null;
  /** Posted again this many days later once it is over (1, 7, 14 or 28); null for an event that happens once. */
  repeatDays: number | null;
  /** The first event of the series this one belongs to (itself for the first); null for an event that never repeated. */
  seriesId: number | null;
  /** The round that was posted after this one. */
  nextId: number | null;
}

export interface LfgPost {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  hostId: string;
  activity: string;
  details: string | null;
  size: number;
  closed: boolean;
  createdAt: number;
  /** The squad's auto-created voice channel, until it is deleted. */
  voiceChannelId: string | null;
  /** When the squad ends by itself (epoch ms), or null for no limit. */
  expiresAt: number | null;
  /** Since when the host has been out of the squad's voice channel; null while they are in it. */
  hostAbsentSince: number | null;
}

/** An activity people can run; carries the picture on its LFG posts and, optionally, the channel its squads are posted in. */
export interface Activity {
  name: string;
  imageUrl: string | null;
  channelId: string | null;
}

type Row = Record<string, unknown>;

// Each entry upgrades the schema by one version; never edit a shipped migration, append a new one.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE guild_settings (
    guild_id TEXT PRIMARY KEY,
    alerts_channel_id TEXT,
    alerts_role_id TEXT,
    announcements_channel_id TEXT,
    welcome_channel_id TEXT
  );
  CREATE TABLE members (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    ign TEXT NOT NULL,
    mastery_rank INTEGER,
    platform TEXT,
    registered_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE UNIQUE INDEX members_ign ON members (guild_id, lower(ign));
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    starts_at INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    channel_id TEXT,
    message_id TEXT,
    reminded INTEGER NOT NULL DEFAULT 0,
    cancelled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE event_rsvps (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('going', 'maybe', 'declined')),
    PRIMARY KEY (event_id, user_id)
  );
  CREATE TABLE lfg_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT,
    host_id TEXT NOT NULL,
    activity TEXT NOT NULL,
    details TEXT,
    size INTEGER NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE lfg_members (
    post_id INTEGER NOT NULL REFERENCES lfg_posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE seen_worldstate (
    key TEXT PRIMARY KEY,
    seen_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE bot_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN chat_channel_id TEXT;
  CREATE TABLE trackers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    spec TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX trackers_user ON trackers (guild_id, user_id);
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN mod_log_channel_id TEXT;
  CREATE TABLE warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    moderator_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX warnings_user ON warnings (guild_id, user_id);
  CREATE TABLE channel_locks (
    channel_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    previous TEXT NOT NULL CHECK (previous IN ('allow', 'deny', 'neutral')),
    PRIMARY KEY (channel_id, target_id)
  );
  `,
  `
  CREATE TABLE backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    label TEXT,
    auto INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX backups_guild ON backups (guild_id, created_at);
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN verify_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN verify_panel_message_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN verify_role_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN verify_min_account_age_days INTEGER;
  `,
  `
  CREATE TABLE panel_admins (
    user_id TEXT PRIMARY KEY,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    note TEXT
  );
  CREATE TABLE panel_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    avatar TEXT,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN honeypot_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN honeypot_action TEXT;
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN lfg_voice_category_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN lfg_voice_grace_minutes INTEGER;
  ALTER TABLE lfg_posts ADD COLUMN voice_channel_id TEXT;
  ALTER TABLE lfg_posts ADD COLUMN expires_at INTEGER;
  ALTER TABLE lfg_posts ADD COLUMN host_absent_since INTEGER;
  CREATE TABLE activities (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    image_url TEXT,
    role_id TEXT,
    channel_id TEXT
  );
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN auto_vc_hub_channel_id TEXT;
  CREATE TABLE temp_voice (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN ss_roles_channel_id TEXT;
  CREATE TABLE ss_reference (
    guild_id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    image BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE ss_claims (
    guild_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, kind, key)
  );
  `,
  `
  -- Screenshots are never stored: the reference is a 256-byte thumbnail fingerprint of the clan emblem plus the clan's name line.
  DELETE FROM ss_reference;
  ALTER TABLE ss_reference ADD COLUMN fingerprint BLOB;
  ALTER TABLE ss_reference ADD COLUMN clan_text TEXT;
  `,
  `
  CREATE TABLE stickies (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    title TEXT,
    content TEXT NOT NULL,
    message_id TEXT,
    created_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE stickies ADD COLUMN delete_others INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE stickies ADD COLUMN image_url TEXT;
  `,
  `
  CREATE TABLE member_xp (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    last_xp_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE INDEX member_xp_rank ON member_xp (guild_id, xp DESC);
  CREATE TABLE xp_ignored_channels (
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );
  ALTER TABLE guild_settings ADD COLUMN leveling_off INTEGER;
  ALTER TABLE guild_settings ADD COLUMN level_channel_id TEXT;
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN audit_log_channel_id TEXT;
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN status_channel_id TEXT;
  `,
  `
  CREATE TABLE ai_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    channel_id TEXT,
    via TEXT NOT NULL,
    question TEXT NOT NULL,
    intent TEXT,
    source TEXT NOT NULL,
    model TEXT,
    found INTEGER NOT NULL,
    ms INTEGER NOT NULL,
    answer TEXT
  );
  CREATE INDEX ai_log_at ON ai_log (guild_id, at);
  `,
  `
  CREATE TABLE answer_cache (
    guild_id TEXT NOT NULL,
    key TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    model TEXT,
    tools TEXT NOT NULL DEFAULT '[]',
    verified_at INTEGER,
    refreshed_at INTEGER NOT NULL DEFAULT 0,
    hits INTEGER NOT NULL DEFAULT 0,
    last_asked_at INTEGER,
    fails INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_attempt_at INTEGER,
    PRIMARY KEY (guild_id, key)
  );
  `,
  `
  CREATE TABLE api_cache (
    key TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    status INTEGER NOT NULL,
    etag TEXT,
    last_modified TEXT,
    fetched_at INTEGER NOT NULL
  );
  CREATE INDEX api_cache_at ON api_cache (fetched_at);
  `,
  `
  CREATE TABLE riven_listings (
    auction_id TEXT PRIMARY KEY,
    weapon TEXT NOT NULL,
    price INTEGER NOT NULL,
    polarity TEXT NOT NULL,
    rerolls INTEGER NOT NULL,
    stats TEXT NOT NULL
  );
  CREATE INDEX riven_listings_weapon ON riven_listings (weapon);
  CREATE TABLE riven_crawl (
    weapon TEXT PRIMARY KEY,
    fetched_at INTEGER,
    attempted_at INTEGER NOT NULL,
    listings INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN riven_channel_id TEXT;
  `,
  `
  ALTER TABLE ai_log ADD COLUMN message_id TEXT;
  ALTER TABLE ai_log ADD COLUMN rating TEXT;
  ALTER TABLE ai_log ADD COLUMN rated_by TEXT;
  ALTER TABLE ai_log ADD COLUMN rated_at INTEGER;
  CREATE INDEX ai_log_message ON ai_log (guild_id, message_id);
  CREATE TABLE corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    question TEXT NOT NULL,
    key TEXT NOT NULL,
    bad_answer TEXT,
    correction TEXT NOT NULL,
    asker_id TEXT,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    log_id INTEGER,
    decided_by TEXT,
    decided_at INTEGER
  );
  CREATE INDEX corrections_status ON corrections (guild_id, status, created_at);
  CREATE INDEX corrections_key ON corrections (guild_id, key);
  `,
  `
  ALTER TABLE events ADD COLUMN ends_at INTEGER;
  ALTER TABLE events ADD COLUMN ended INTEGER NOT NULL DEFAULT 0;
  `,
  // The answer cache is gone (the facts pipeline answers a repeat question the same way): its table, its switch and its settings.
  `
  DROP TABLE IF EXISTS answer_cache;
  DELETE FROM bot_meta WHERE key IN ('answer_refresh_last', 'answer_refresh_day', 'ai_toggle_cache', 'cfg_ANSWER_REFRESH_ENABLED', 'cfg_ANSWER_REFRESH_MAX', 'cfg_ANSWER_REFRESH_HOUR_UTC');
  `,
  // Why a logged answer is worth a look (nothing found, links without a quote), empty when it is fine.
  `
  ALTER TABLE ai_log ADD COLUMN review TEXT;
  `,
  // Chat answers come from lookups and the wiki only: the agent's Brain settings, the operator-mode switch and the settings of
  // the removed Claude chat, embedding reranking and question queue go.
  `
  DELETE FROM bot_meta WHERE key IN ('brain_settings', 'ai_toggle_operators', 'cfg_AI_MODEL', 'cfg_AI_EFFORT', 'cfg_AI_WEB_SEARCH', 'cfg_AI_USER_HOURLY_LIMIT', 'cfg_AI_DAILY_LIMIT', 'cfg_EMBED_MODEL', 'cfg_QUEUE_QUESTIONS_CONCURRENCY', 'cfg_AGENT_LOCAL_MIN_TIMEOUT_SECONDS');
  `,
  // Answers are lookups and wiki links now, so the staff corrections, the answer ratings and the review notes go, with the
  // Discord message id that matched a reply back to its answer.
  `
  DROP TABLE IF EXISTS corrections;
  DROP INDEX IF EXISTS ai_log_message;
  ALTER TABLE ai_log DROP COLUMN message_id;
  ALTER TABLE ai_log DROP COLUMN rating;
  ALTER TABLE ai_log DROP COLUMN rated_by;
  ALTER TABLE ai_log DROP COLUMN rated_at;
  ALTER TABLE ai_log DROP COLUMN review;
  DELETE FROM bot_meta WHERE key = 'cfg_OPERATOR_IDS';
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN events_role_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN lfg_role_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN starboard_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN starboard_threshold INTEGER;
  ALTER TABLE guild_settings ADD COLUMN birthday_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN weekly_channel_id TEXT;
  ALTER TABLE events ADD COLUMN discord_event_id TEXT;
  CREATE TABLE self_roles (
    guild_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    grp TEXT NOT NULL,
    label TEXT NOT NULL,
    emoji TEXT,
    description TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, role_id)
  );
  CREATE TABLE starboard (
    message_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    star_message_id TEXT,
    stars INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE giveaways (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT,
    host_id TEXT NOT NULL,
    prize TEXT NOT NULL,
    winners INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0,
    winner_ids TEXT
  );
  CREATE TABLE giveaway_entries (
    giveaway_id INTEGER NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (giveaway_id, user_id)
  );
  CREATE TABLE birthdays (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    month INTEGER NOT NULL,
    day INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE research (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    name TEXT NOT NULL,
    lab TEXT,
    needs TEXT,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    done_at INTEGER
  );
  CREATE TABLE member_activity (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_message_at INTEGER,
    last_voice_at INTEGER,
    PRIMARY KEY (guild_id, user_id)
  );
  INSERT OR IGNORE INTO bot_meta (key, value) VALUES ('activity_since', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
  `,
  `
  DROP TABLE IF EXISTS research;
  DROP TABLE IF EXISTS starboard;
  ALTER TABLE guild_settings DROP COLUMN starboard_channel_id;
  ALTER TABLE guild_settings DROP COLUMN starboard_threshold;
  DELETE FROM bot_meta WHERE key = 'research_board';
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN weekly_role_id TEXT;
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN promo_channel_id TEXT;
  `,
  `
  ALTER TABLE guild_settings ADD COLUMN news_channel_id TEXT;
  `,
  // Captcha verification, the AI switches and the /ai model choice are gone. The chosen model was the one in use, so it becomes the
  // Config page's LOCAL_AI_MODEL; a WORLDSTATE_URL that points at the docs site (no JSON there) is dropped.
  `
  INSERT INTO bot_meta (key, value) SELECT 'cfg_LOCAL_AI_MODEL', 'v:' || value FROM bot_meta WHERE key = 'local_ai_model' AND value <> ''
    ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  DELETE FROM bot_meta WHERE key = 'local_ai_model' OR key LIKE 'ai\\_toggle\\_%' ESCAPE '\\';
  DELETE FROM bot_meta WHERE key = 'cfg_WORLDSTATE_URL' AND value LIKE 'v:https://docs.warframestat.us%';
  ALTER TABLE guild_settings DROP COLUMN verify_channel_id;
  ALTER TABLE guild_settings DROP COLUMN verify_panel_message_id;
  ALTER TABLE guild_settings DROP COLUMN verify_role_id;
  ALTER TABLE guild_settings DROP COLUMN verify_min_account_age_days;
  `,
  // The World State channels: one board per kind of information instead of one summary in the alerts channel.
  `
  ALTER TABLE guild_settings ADD COLUMN arbitrations_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN arbitrations_role_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN fissures_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN sortie_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN cycles_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN traders_channel_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN baro_role_id TEXT;
  ALTER TABLE guild_settings ADD COLUMN invasions_channel_id TEXT;
  `,
  // Members who linked their AlecaFrame stats (opt-in, /alecaframe link): the public-link token and what it shares.
  `
  CREATE TABLE alecaframe_links (
    user_id TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    username TEXT,
    parts INTEGER NOT NULL DEFAULT 0,
    linked_at INTEGER NOT NULL
  );
  `,
  // Ordis pings no role any more: every notification is a DM a member asked for. The roles that were pinged are kept in bot_meta
  // (`legacy_ping_roles:<guild>`) for the one-time move of their holders to DM subscriptions (discord/ping-roles.ts), then the six
  // settings and the activities' ping role go. `lfg_channel_id`: where a squad started from a board's button is posted.
  `
  INSERT INTO bot_meta (key, value)
    SELECT 'legacy_ping_roles:' || guild_id,
           json_object('alerts', alerts_role_id, 'arbitrations', arbitrations_role_id, 'baro', baro_role_id, 'weekly', weekly_role_id, 'events', events_role_id, 'squads', lfg_role_id)
    FROM guild_settings
    WHERE COALESCE(alerts_role_id, arbitrations_role_id, baro_role_id, weekly_role_id, events_role_id, lfg_role_id) IS NOT NULL
    ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  ALTER TABLE guild_settings DROP COLUMN alerts_role_id;
  ALTER TABLE guild_settings DROP COLUMN arbitrations_role_id;
  ALTER TABLE guild_settings DROP COLUMN baro_role_id;
  ALTER TABLE guild_settings DROP COLUMN weekly_role_id;
  ALTER TABLE guild_settings DROP COLUMN events_role_id;
  ALTER TABLE guild_settings DROP COLUMN lfg_role_id;
  ALTER TABLE activities DROP COLUMN role_id;
  ALTER TABLE guild_settings ADD COLUMN lfg_channel_id TEXT;
  `,
  // Repeating events: `repeat_days` (1, 7, 14 or 28; NULL = once) is carried from one round to the next, `series_id` is the first
  // event of the series (its start is what every later round is counted from) and `next_id` the round posted after this one, so a
  // round is never posted twice.
  `
  ALTER TABLE events ADD COLUMN repeat_days INTEGER;
  ALTER TABLE events ADD COLUMN series_id INTEGER;
  ALTER TABLE events ADD COLUMN next_id INTEGER;
  `,
  // The prime wishlist: the sets a member is collecting, each with the parts they already have (a JSON list of part names).
  `
  CREATE TABLE wishlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    item TEXT NOT NULL COLLATE NOCASE,
    have TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    UNIQUE (guild_id, user_id, item)
  );
  `,
  // /remindme: a member's own reminders (a DM at due_at; the channel is the fallback when DMs are closed).
  `
  CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel_id TEXT,
    message TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_reminders_due ON reminders (due_at);
  CREATE INDEX idx_reminders_user ON reminders (guild_id, user_id);
  `,
  // Promo codes: when Ordis first read each code on the wiki (the added date of a code whose row gives no start date). NULL = it was
  // already there on the first read, so the date is unknown. No earlier table held the codes, so there is nothing to fill in from.
  `
  CREATE TABLE promo_codes_seen (
    code TEXT PRIMARY KEY COLLATE NOCASE,
    first_seen INTEGER
  );
  `,
  // Fluxer (src/fluxer/, its statements are in state.ts): the buttons and menus of a message, worked with reactions and answers there;
  // the form a member is filling in, one question at a time; and the messages that delete themselves. Empty on Discord.
  `
  CREATE TABLE fluxer_controls (
    message_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    user_id TEXT,
    origin TEXT,
    source TEXT,
    layout TEXT NOT NULL,
    placed TEXT NOT NULL DEFAULT '[]',
    menus INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_fluxer_controls_channel ON fluxer_controls (channel_id, created_at);
  CREATE TABLE fluxer_forms (
    user_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE fluxer_notes (
    message_id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    delete_at INTEGER NOT NULL
  );
  `,
];

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toWish(r: Row): Wish {
  let have: string[] = [];
  try {
    const list = JSON.parse(String(r.have ?? '[]')) as unknown;
    if (Array.isArray(list)) have = list.filter((n): n is string => typeof n === 'string');
  } catch {
    // An unreadable list is an empty one.
  }
  return { id: Number(r.id), guildId: String(r.guild_id), userId: String(r.user_id), item: String(r.item), have, createdAt: Number(r.created_at) };
}

function toReminder(r: Row): Reminder {
  return {
    id: Number(r.id),
    guildId: String(r.guild_id),
    userId: String(r.user_id),
    channelId: str(r.channel_id),
    message: String(r.message),
    dueAt: Number(r.due_at),
    createdAt: Number(r.created_at),
    attempts: Number(r.attempts),
  };
}

function toCrawlRow(r: Row): RivenCrawlRow {
  return { weapon: String(r.weapon), fetchedAt: r.fetched_at === null ? null : Number(r.fetched_at), attemptedAt: Number(r.attempted_at), listings: Number(r.listings), error: str(r.error) };
}

function toSticky(r: Row): Sticky {
  return {
    channelId: String(r.channel_id),
    guildId: String(r.guild_id),
    title: str(r.title),
    content: String(r.content),
    messageId: str(r.message_id),
    deleteOthers: Number(r.delete_others) === 1,
    imageUrl: str(r.image_url),
    createdBy: String(r.created_by),
    updatedAt: Number(r.updated_at),
  };
}

function toEvent(r: Row): ClanEvent {
  return {
    id: Number(r.id),
    guildId: String(r.guild_id),
    title: String(r.title),
    description: str(r.description),
    startsAt: Number(r.starts_at),
    endsAt: r.ends_at === null || r.ends_at === undefined ? null : Number(r.ends_at),
    createdBy: String(r.created_by),
    channelId: str(r.channel_id),
    messageId: str(r.message_id),
    reminded: Boolean(r.reminded),
    cancelled: Boolean(r.cancelled),
    ended: Boolean(r.ended),
    discordEventId: str(r.discord_event_id),
    repeatDays: num(r.repeat_days),
    seriesId: num(r.series_id),
    nextId: num(r.next_id),
  };
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toGiveaway(r: Row): Giveaway {
  let winnerIds: string[] = [];
  try {
    const w: unknown = JSON.parse(String(r.winner_ids ?? '[]'));
    if (Array.isArray(w)) winnerIds = w.map(String);
  } catch {
    // Unreadable: treated as no winners drawn yet.
  }
  return {
    id: Number(r.id),
    guildId: String(r.guild_id),
    channelId: String(r.channel_id),
    messageId: str(r.message_id),
    hostId: String(r.host_id),
    prize: String(r.prize),
    winners: Number(r.winners),
    endsAt: Number(r.ends_at),
    ended: Number(r.ended) === 1,
    winnerIds,
  };
}

function toMember(r: Row): Member {
  return {
    guildId: String(r.guild_id),
    userId: String(r.user_id),
    ign: String(r.ign),
    masteryRank: r.mastery_rank === null ? null : Number(r.mastery_rank),
    platform: str(r.platform),
    registeredAt: Number(r.registered_at),
  };
}

function toLfg(r: Row): LfgPost {
  return {
    id: Number(r.id),
    guildId: String(r.guild_id),
    channelId: String(r.channel_id),
    messageId: str(r.message_id),
    hostId: String(r.host_id),
    activity: String(r.activity),
    details: str(r.details),
    size: Number(r.size),
    closed: Boolean(r.closed),
    createdAt: Number(r.created_at),
    voiceChannelId: str(r.voice_channel_id),
    expiresAt: r.expires_at === null || r.expires_at === undefined ? null : Number(r.expires_at),
    hostAbsentSince: r.host_absent_since === null || r.host_absent_since === undefined ? null : Number(r.host_absent_since),
  };
}

function toTempVoice(r: Row): TempVoice {
  return { channelId: String(r.channel_id), guildId: String(r.guild_id), ownerId: String(r.owner_id), createdAt: Number(r.created_at) };
}

function toActivity(r: Row): Activity {
  return { name: String(r.name), imageUrl: str(r.image_url), channelId: str(r.channel_id) };
}

export class Store {
  readonly db: DatabaseSync;

  /**
   * Pass ':memory:' for an ephemeral database (used by tests). `migrateTo` stops the schema at an earlier version: only for tests, which
   * build a database as it was back then, put old data in it and open it again to see what the later migrations make of it.
   */
  constructor(path: string, opts: { migrateTo?: number } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate(opts.migrateTo ?? MIGRATIONS.length);
  }

  private migrate(upTo: number): void {
    const { user_version: current } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = current; v < Math.min(upTo, MIGRATIONS.length); v++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  /**
   * Copies the whole database into a new file while the bot keeps working: SQLite's online backup, a few pages at a time, and what is
   * written here in the meantime lands in the copy too. Resolves with the number of pages. `src/backup/database.ts` makes the nightly
   * copy with it.
   */
  copyTo(path: string): Promise<number> {
    return backup(this.db, path);
  }

  // --- guild settings ---

  getSettings(guildId: string): GuildSettings {
    const r = this.db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId) as Row | undefined;
    const values = SETTINGS_COLUMNS.map(([key, col]) => {
      const v = r?.[col];
      return [key, NUMERIC_SETTINGS.has(key) ? (v === null || v === undefined ? null : Number(v)) : str(v)];
    });
    return { guildId, ...Object.fromEntries(values) } as GuildSettings;
  }

  updateSettings(guildId: string, patch: Partial<Omit<GuildSettings, 'guildId'>>): GuildSettings {
    const next = { ...this.getSettings(guildId), ...patch };
    const cols = SETTINGS_COLUMNS.map(([, col]) => col);
    this.db
      .prepare(
        `INSERT INTO guild_settings (guild_id, ${cols.join(', ')})
         VALUES (?, ${cols.map(() => '?').join(', ')})
         ON CONFLICT (guild_id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`,
      )
      .run(guildId, ...SETTINGS_COLUMNS.map(([key]) => next[key]));
    return next;
  }

  allSettings(): GuildSettings[] {
    const rows = this.db.prepare('SELECT guild_id FROM guild_settings').all() as Row[];
    return rows.map((r) => this.getSettings(String(r.guild_id)));
  }

  // --- members ---

  /** Inserts or updates a member. Throws if the IGN is already registered to someone else in this guild. */
  upsertMember(m: Omit<Member, 'registeredAt'>): Member {
    const clash = this.db
      .prepare('SELECT user_id FROM members WHERE guild_id = ? AND lower(ign) = lower(?) AND user_id <> ?')
      .get(m.guildId, m.ign, m.userId) as Row | undefined;
    if (clash) throw new Error(`The in-game name "${m.ign}" is already registered to <@${String(clash.user_id)}>.`);
    this.db
      .prepare(
        `INSERT INTO members (guild_id, user_id, ign, mastery_rank, platform, registered_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET
           ign = excluded.ign, mastery_rank = excluded.mastery_rank, platform = excluded.platform`,
      )
      .run(m.guildId, m.userId, m.ign, m.masteryRank, m.platform, Date.now());
    return this.getMember(m.guildId, m.userId)!;
  }

  getMember(guildId: string, userId: string): Member | null {
    const r = this.db.prepare('SELECT * FROM members WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as Row | undefined;
    return r ? toMember(r) : null;
  }

  findMemberByIgn(guildId: string, ign: string): Member | null {
    const r = this.db.prepare('SELECT * FROM members WHERE guild_id = ? AND lower(ign) = lower(?)').get(guildId, ign) as
      | Row
      | undefined;
    return r ? toMember(r) : null;
  }

  removeMember(guildId: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM members WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0;
  }

  listMembers(guildId: string): Member[] {
    const rows = this.db.prepare('SELECT * FROM members WHERE guild_id = ? ORDER BY lower(ign)').all(guildId) as Row[];
    return rows.map(toMember);
  }

  // --- events ---

  /**
   * `repeatDays` makes it a repeating event. `after` is the round it follows: that one then points at it (`nextId`) and it joins the
   * same series; without `after` a repeating event starts a series of its own. One transaction, so a round is linked or not there.
   */
  createEvent(
    e: Pick<ClanEvent, 'guildId' | 'title' | 'description' | 'startsAt' | 'createdBy'> & { endsAt?: number | null; repeatDays?: number | null; after?: Pick<ClanEvent, 'id' | 'seriesId'> | null },
  ): ClanEvent {
    this.db.exec('BEGIN');
    try {
      const res = this.db
        .prepare('INSERT INTO events (guild_id, title, description, starts_at, ends_at, created_by, repeat_days, series_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(e.guildId, e.title, e.description, e.startsAt, e.endsAt ?? null, e.createdBy, e.repeatDays ?? null, e.after ? (e.after.seriesId ?? e.after.id) : null);
      const id = Number(res.lastInsertRowid);
      if (e.after) this.db.prepare('UPDATE events SET next_id = ? WHERE id = ?').run(id, e.after.id);
      else if (e.repeatDays) this.db.prepare('UPDATE events SET series_id = id WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return this.getEvent(id)!;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Removes an event that could not be posted, with its RSVPs; the round before it is free to be followed again. */
  deleteEvent(id: number): void {
    this.db.prepare('UPDATE events SET next_id = NULL WHERE next_id = ?').run(id);
    this.db.prepare('DELETE FROM events WHERE id = ?').run(id);
  }

  /** Sets or clears (null) how often an event repeats. An event that starts repeating becomes the first of its own series. */
  setEventRepeat(id: number, days: number | null): void {
    this.db.prepare('UPDATE events SET repeat_days = ?, series_id = CASE WHEN ? IS NOT NULL THEN COALESCE(series_id, id) ELSE series_id END WHERE id = ?').run(days, days, id);
  }

  /**
   * Repeating events that are over (past their end, or an hour past their start without one) and have no next round yet. A cancelled
   * round counts too: cancelling one evening does not end the series.
   */
  eventsDueToRepeat(guildId: string, now: number): ClanEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE guild_id = ? AND repeat_days IS NOT NULL AND next_id IS NULL
         AND ((ends_at IS NOT NULL AND ends_at <= ?) OR (ends_at IS NULL AND starts_at < ?)) ORDER BY starts_at`,
      )
      .all(guildId, now, now - 3_600_000) as Row[];
    return rows.map(toEvent);
  }

  getEvent(id: number): ClanEvent | null {
    const r = this.db.prepare('SELECT * FROM events WHERE id = ?').get(id) as Row | undefined;
    return r ? toEvent(r) : null;
  }

  setEventMessage(id: number, channelId: string, messageId: string): void {
    this.db.prepare('UPDATE events SET channel_id = ?, message_id = ? WHERE id = ?').run(channelId, messageId, id);
  }

  setDiscordEventId(id: number, discordEventId: string | null): void {
    this.db.prepare('UPDATE events SET discord_event_id = ? WHERE id = ?').run(discordEventId, id);
  }

  /** Events whose `discordEventId` is this mark (on Fluxer: their post is pinned), cancelled ones too, soonest first. */
  eventsWithMark(guildId: string, mark: string): ClanEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE guild_id = ? AND discord_event_id = ? ORDER BY starts_at').all(guildId, mark) as Row[];
    return rows.map(toEvent);
  }

  cancelEvent(id: number): void {
    this.db.prepare('UPDATE events SET cancelled = 1 WHERE id = ?').run(id);
  }

  markEventReminded(id: number): void {
    this.db.prepare('UPDATE events SET reminded = 1 WHERE id = ?').run(id);
  }

  /** Active (not cancelled) events that start after `since` or are still running (they have an end time that has not passed), soonest first. */
  upcomingEvents(guildId: string, since = Date.now()): ClanEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE guild_id = ? AND cancelled = 0 AND (starts_at >= ? OR (ends_at IS NOT NULL AND ends_at > ?)) ORDER BY starts_at')
      .all(guildId, since, since) as Row[];
    return rows.map(toEvent);
  }

  /** Events with an end time that has passed and whose post has not been updated to "ended" yet. */
  eventsDueToEnd(now: number): ClanEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE cancelled = 0 AND ended = 0 AND ends_at IS NOT NULL AND ends_at <= ?').all(now) as Row[];
    return rows.map(toEvent);
  }

  markEventEnded(id: number): void {
    this.db.prepare('UPDATE events SET ended = 1 WHERE id = ?').run(id);
  }

  /** Events starting within the next `windowMs` that have not had their reminder sent yet. */
  eventsDueForReminder(now: number, windowMs: number): ClanEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE cancelled = 0 AND reminded = 0 AND starts_at > ? AND starts_at <= ?')
      .all(now, now + windowMs) as Row[];
    return rows.map(toEvent);
  }

  setRsvp(eventId: number, userId: string, status: RsvpStatus): void {
    this.db
      .prepare(
        `INSERT INTO event_rsvps (event_id, user_id, status) VALUES (?, ?, ?)
         ON CONFLICT (event_id, user_id) DO UPDATE SET status = excluded.status`,
      )
      .run(eventId, userId, status);
  }

  getRsvps(eventId: number): Record<RsvpStatus, string[]> {
    const rows = this.db.prepare('SELECT user_id, status FROM event_rsvps WHERE event_id = ?').all(eventId) as Row[];
    const out: Record<RsvpStatus, string[]> = { going: [], maybe: [], declined: [] };
    for (const r of rows) out[r.status as RsvpStatus].push(String(r.user_id));
    return out;
  }

  // --- LFG ---

  createLfg(p: Pick<LfgPost, 'guildId' | 'channelId' | 'hostId' | 'activity' | 'details' | 'size'>): LfgPost {
    const res = this.db
      .prepare('INSERT INTO lfg_posts (guild_id, channel_id, host_id, activity, details, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(p.guildId, p.channelId, p.hostId, p.activity, p.details, p.size, Date.now());
    const id = Number(res.lastInsertRowid);
    this.joinLfg(id, p.hostId);
    return this.getLfg(id)!;
  }

  getLfg(id: number): LfgPost | null {
    const r = this.db.prepare('SELECT * FROM lfg_posts WHERE id = ?').get(id) as Row | undefined;
    return r ? toLfg(r) : null;
  }

  setLfgMessage(id: number, messageId: string): void {
    this.db.prepare('UPDATE lfg_posts SET message_id = ? WHERE id = ?').run(messageId, id);
  }

  /** Squads that may need voice upkeep: open ones with a voice channel or expiry, and closed ones whose voice channel still exists. */
  lfgForSweep(): LfgPost[] {
    const rows = this.db
      .prepare('SELECT * FROM lfg_posts WHERE voice_channel_id IS NOT NULL OR (closed = 0 AND expires_at IS NOT NULL)')
      .all() as Row[];
    return rows.map(toLfg);
  }

  /** The host's open squad that has a voice channel, if any. */
  openVoiceLfgByHost(guildId: string, hostId: string): LfgPost | null {
    const r = this.db
      .prepare('SELECT * FROM lfg_posts WHERE guild_id = ? AND host_id = ? AND closed = 0 AND voice_channel_id IS NOT NULL')
      .get(guildId, hostId) as Row | undefined;
    return r ? toLfg(r) : null;
  }

  setLfgVoice(id: number, voiceChannelId: string | null, hostAbsentSince: number | null = null): void {
    this.db.prepare('UPDATE lfg_posts SET voice_channel_id = ?, host_absent_since = ? WHERE id = ?').run(voiceChannelId, hostAbsentSince, id);
  }

  setLfgHostAbsent(id: number, since: number | null): void {
    this.db.prepare('UPDATE lfg_posts SET host_absent_since = ? WHERE id = ?').run(since, id);
  }

  setLfgExpiry(id: number, expiresAt: number | null): void {
    this.db.prepare('UPDATE lfg_posts SET expires_at = ? WHERE id = ?').run(expiresAt, id);
  }

  closeLfg(id: number): void {
    this.db.prepare('UPDATE lfg_posts SET closed = 1 WHERE id = ?').run(id);
  }

  joinLfg(id: number, userId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO lfg_members (post_id, user_id) VALUES (?, ?)').run(id, userId);
  }

  leaveLfg(id: number, userId: string): void {
    this.db.prepare('DELETE FROM lfg_members WHERE post_id = ? AND user_id = ?').run(id, userId);
  }

  lfgMembers(id: number): string[] {
    const rows = this.db.prepare('SELECT user_id FROM lfg_members WHERE post_id = ? ORDER BY rowid').all(id) as Row[];
    return rows.map((r) => String(r.user_id));
  }

  // --- leveling ---

  private toXp(r: Row): MemberXp {
    return { userId: String(r.user_id), xp: Number(r.xp), messages: Number(r.messages), lastXpAt: Number(r.last_xp_at) };
  }

  getMemberXp(guildId: string, userId: string): MemberXp | null {
    const r = this.db.prepare('SELECT * FROM member_xp WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as Row | undefined;
    return r ? this.toXp(r) : null;
  }

  /** Adds XP (never below 0) and returns the total before and after. `countMessage` is false for voice XP. */
  addXp(guildId: string, userId: string, amount: number, now: number, countMessage = true): { before: number; after: number } {
    const existing = this.getMemberXp(guildId, userId);
    const before = existing?.xp ?? 0;
    const after = Math.max(0, before + amount);
    // Voice XP must not restart the message cooldown.
    const stamp = countMessage ? now : (existing?.lastXpAt ?? 0);
    this.db
      .prepare(
        `INSERT INTO member_xp (guild_id, user_id, xp, messages, last_xp_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp, messages = messages + ?, last_xp_at = excluded.last_xp_at`,
      )
      .run(guildId, userId, after, countMessage ? 1 : 0, stamp, countMessage ? 1 : 0);
    return { before, after };
  }

  setXp(guildId: string, userId: string, xp: number): void {
    this.db
      .prepare('INSERT INTO member_xp (guild_id, user_id, xp) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp')
      .run(guildId, userId, Math.max(0, xp));
  }

  resetXp(guildId: string, userId: string): boolean {
    return Number(this.db.prepare('DELETE FROM member_xp WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes) > 0;
  }

  /** 1-based position of a member by XP (ties share the better position). */
  xpPosition(guildId: string, userId: string): number | null {
    const mine = this.getMemberXp(guildId, userId);
    if (!mine) return null;
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM member_xp WHERE guild_id = ? AND xp > ?').get(guildId, mine.xp) as Row;
    return Number(r.n) + 1;
  }

  topXp(guildId: string, limit: number, offset = 0): MemberXp[] {
    return (this.db.prepare('SELECT * FROM member_xp WHERE guild_id = ? AND xp > 0 ORDER BY xp DESC, user_id LIMIT ? OFFSET ?').all(guildId, limit, offset) as Row[]).map((r) => this.toXp(r));
  }

  /** Records one answered question and drops entries older than the retention window. */
  addAiLog(guildId: string, e: NewAiLogEntry, retentionMs = 30 * 86_400_000): number {
    const r = this.db
      .prepare('INSERT INTO ai_log (guild_id, at, user_id, user_name, channel_id, via, question, intent, source, model, found, ms, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(guildId, e.at, e.userId, e.userName, e.channelId, e.via, e.question, e.intent, e.source, e.model, e.found ? 1 : 0, e.ms, e.answer);
    this.db.prepare('DELETE FROM ai_log WHERE guild_id = ? AND at < ?').run(guildId, e.at - retentionMs);
    return Number(r.lastInsertRowid);
  }

  private toAiLog(r: Row): AiLogEntry {
    return {
      id: Number(r.id),
      at: Number(r.at),
      userId: String(r.user_id),
      userName: String(r.user_name),
      channelId: str(r.channel_id),
      via: r.via as AiLogEntry['via'],
      question: String(r.question),
      intent: str(r.intent),
      source: r.source as AiSource,
      model: str(r.model),
      found: Number(r.found) === 1,
      ms: Number(r.ms),
      answer: str(r.answer),
    };
  }

  recentAiLog(guildId: string, limit: number, userId?: string): AiLogEntry[] {
    const rows = (userId
      ? this.db.prepare('SELECT * FROM ai_log WHERE guild_id = ? AND user_id = ? ORDER BY at DESC, id DESC LIMIT ?').all(guildId, userId, limit)
      : this.db.prepare('SELECT * FROM ai_log WHERE guild_id = ? ORDER BY at DESC, id DESC LIMIT ?').all(guildId, limit)) as Row[];
    return rows.map((r) => this.toAiLog(r));
  }

  /** Answers per source since a point in time. */
  aiLogStats(guildId: string, since: number): Record<string, number> {
    const rows = this.db.prepare('SELECT source, COUNT(*) AS n FROM ai_log WHERE guild_id = ? AND at >= ? GROUP BY source').all(guildId, since) as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.source), Number(r.n)]));
  }

  // --- third-party API response cache (see warframe/fetch.ts) ---

  getApiCache(key: string): { body: string; status: number; etag: string | null; lastModified: string | null; fetchedAt: number } | null {
    const r = this.db.prepare('SELECT * FROM api_cache WHERE key = ?').get(key) as Row | undefined;
    return r ? { body: String(r.body), status: Number(r.status), etag: str(r.etag), lastModified: str(r.last_modified), fetchedAt: Number(r.fetched_at) } : null;
  }

  putApiCache(key: string, e: { body: string; status: number; etag: string | null; lastModified: string | null; fetchedAt: number }): void {
    this.db
      .prepare(
        `INSERT INTO api_cache (key, body, status, etag, last_modified, fetched_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET body = excluded.body, status = excluded.status, etag = excluded.etag, last_modified = excluded.last_modified, fetched_at = excluded.fetched_at`,
      )
      .run(key, e.body, e.status, e.etag, e.lastModified, e.fetchedAt);
  }

  pruneApiCache(before: number): void {
    this.db.prepare('DELETE FROM api_cache WHERE fetched_at < ?').run(before);
  }

  apiCacheSize(): { entries: number; bytes: number } {
    const r = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(body)), 0) AS b FROM api_cache').get() as Row;
    return { entries: Number(r.n), bytes: Number(r.b) };
  }

  /**
   * Keeps the cache within a size: when it holds more than `maxBytes`, the oldest answers are removed until it fits. Every different
   * search is its own entry and stays 30 days, so without this a stream of different searches could fill the disk. Returns how many went.
   */
  trimApiCache(maxBytes: number): number {
    let over = this.apiCacheSize().bytes - maxBytes;
    if (over <= 0) return 0;
    const oldest = this.db.prepare('SELECT key, LENGTH(body) AS b FROM api_cache ORDER BY fetched_at ASC').all() as Row[];
    const drop: string[] = [];
    for (const r of oldest) {
      if (over <= 0) break;
      drop.push(String(r.key));
      over -= Number(r.b);
    }
    const remove = this.db.prepare('DELETE FROM api_cache WHERE key = ?');
    this.db.exec('BEGIN');
    try {
      for (const key of drop) remove.run(key);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return drop.length;
  }

  // --- riven listings (see rivens/) ---

  /** Replaces everything held for a weapon with what was just read (the market's current top listings), in one go. */
  replaceRivenListings(weapon: string, listings: RivenListing[], now: number): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM riven_listings WHERE weapon = ?').run(weapon);
      const insert = this.db.prepare('INSERT OR REPLACE INTO riven_listings (auction_id, weapon, price, polarity, rerolls, stats) VALUES (?, ?, ?, ?, ?, ?)');
      for (const l of listings) insert.run(l.id, weapon, l.price, l.polarity, l.rerolls, JSON.stringify(l.stats));
      this.db
        .prepare(
          `INSERT INTO riven_crawl (weapon, fetched_at, attempted_at, listings, error) VALUES (?, ?, ?, ?, NULL)
           ON CONFLICT (weapon) DO UPDATE SET fetched_at = excluded.fetched_at, attempted_at = excluded.attempted_at, listings = excluded.listings, error = NULL`,
        )
        .run(weapon, now, now, listings.length);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** A failed read: the old listings stay, the try is recorded so it is not repeated at once. */
  markRivenFailure(weapon: string, error: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO riven_crawl (weapon, fetched_at, attempted_at, listings, error) VALUES (?, NULL, ?, 0, ?)
         ON CONFLICT (weapon) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error`,
      )
      .run(weapon, now, error.slice(0, 300));
  }

  rivenListings(weapon: string): RivenListing[] {
    const rows = this.db.prepare('SELECT * FROM riven_listings WHERE weapon = ?').all(weapon) as Row[];
    return rows.map((r) => {
      let stats: RivenStat[] = [];
      try {
        const s: unknown = JSON.parse(String(r.stats));
        if (Array.isArray(s)) stats = s as RivenStat[];
      } catch {
        // Unreadable row: treated as having no stats.
      }
      return { id: String(r.auction_id), weapon: String(r.weapon), price: Number(r.price), polarity: String(r.polarity), rerolls: Number(r.rerolls), stats };
    });
  }

  rivenCrawlRow(weapon: string): RivenCrawlRow | null {
    const r = this.db.prepare('SELECT * FROM riven_crawl WHERE weapon = ?').get(weapon) as Row | undefined;
    return r ? toCrawlRow(r) : null;
  }

  rivenCrawlRows(): RivenCrawlRow[] {
    return (this.db.prepare('SELECT * FROM riven_crawl').all() as Row[]).map(toCrawlRow);
  }

  rivenTotals(): { weapons: number; listings: number } {
    const r = this.db.prepare('SELECT COUNT(DISTINCT weapon) AS w, COUNT(*) AS n FROM riven_listings').get() as Row;
    return { weapons: Number(r.w), listings: Number(r.n) };
  }

  countXpMembers(guildId: string): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM member_xp WHERE guild_id = ? AND xp > 0').get(guildId) as Row).n);
  }

  /** Turns XP gain off in a channel (or back on). Returns the new state: true = ignored. */
  toggleXpIgnored(guildId: string, channelId: string): boolean {
    const had = Number(this.db.prepare('DELETE FROM xp_ignored_channels WHERE guild_id = ? AND channel_id = ?').run(guildId, channelId).changes) > 0;
    if (!had) this.db.prepare('INSERT INTO xp_ignored_channels (guild_id, channel_id) VALUES (?, ?)').run(guildId, channelId);
    return !had;
  }

  xpIgnoredChannels(guildId: string): string[] {
    return (this.db.prepare('SELECT channel_id FROM xp_ignored_channels WHERE guild_id = ?').all(guildId) as Row[]).map((r) => String(r.channel_id));
  }

  // --- sticky messages ---

  setSticky(s: Omit<Sticky, 'messageId' | 'updatedAt'>): void {
    this.db
      .prepare(
        `INSERT INTO stickies (channel_id, guild_id, title, content, message_id, created_by, updated_at, delete_others, image_url) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
         ON CONFLICT (channel_id) DO UPDATE SET title = excluded.title, content = excluded.content, created_by = excluded.created_by, updated_at = excluded.updated_at, delete_others = excluded.delete_others, image_url = excluded.image_url`,
      )
      .run(s.channelId, s.guildId, s.title, s.content, s.createdBy, Date.now(), s.deleteOthers ? 1 : 0, s.imageUrl);
  }

  getSticky(channelId: string): Sticky | null {
    const r = this.db.prepare('SELECT * FROM stickies WHERE channel_id = ?').get(channelId) as Row | undefined;
    return r ? toSticky(r) : null;
  }

  listStickies(guildId: string): Sticky[] {
    return (this.db.prepare('SELECT * FROM stickies WHERE guild_id = ? ORDER BY updated_at').all(guildId) as Row[]).map(toSticky);
  }

  setStickyMessage(channelId: string, messageId: string | null): void {
    this.db.prepare('UPDATE stickies SET message_id = ? WHERE channel_id = ?').run(messageId, channelId);
  }

  removeSticky(channelId: string): boolean {
    return Number(this.db.prepare('DELETE FROM stickies WHERE channel_id = ?').run(channelId).changes) > 0;
  }

  // --- screenshot roles ---

  /** What a genuine clan card looks like: the emblem as a tiny grayscale fingerprint and the clan name line ("Name#043"). No image is kept. */
  setSsReference(guildId: string, fingerprint: Uint8Array, clanText: string): void {
    this.db
      .prepare("INSERT INTO ss_reference (guild_id, mime, image, updated_at, fingerprint, clan_text) VALUES (?, '', x'', ?, ?, ?) ON CONFLICT (guild_id) DO UPDATE SET fingerprint = excluded.fingerprint, clan_text = excluded.clan_text, updated_at = excluded.updated_at")
      .run(guildId, Date.now(), fingerprint, clanText);
  }

  getSsReference(guildId: string): { fingerprint: Uint8Array; clanText: string } | null {
    const r = this.db.prepare('SELECT fingerprint, clan_text FROM ss_reference WHERE guild_id = ?').get(guildId) as Row | undefined;
    return r?.fingerprint && r.clan_text ? { fingerprint: new Uint8Array(r.fingerprint as Uint8Array), clanText: String(r.clan_text) } : null;
  }

  /**
   * Binds something a screenshot proves (its in-game name, or the image itself) to the member who used it first.
   * Returns the other member's id when it already belongs to someone else, otherwise null (and keeps the claim).
   */
  claimSs(guildId: string, kind: 'ign' | 'image' | 'points', key: string, userId: string): string | null {
    const r = this.db.prepare('SELECT user_id FROM ss_claims WHERE guild_id = ? AND kind = ? AND key = ?').get(guildId, kind, key) as Row | undefined;
    if (r) return String(r.user_id) === userId ? null : String(r.user_id);
    this.db.prepare('INSERT INTO ss_claims (guild_id, kind, key, user_id, claimed_at) VALUES (?, ?, ?, ?, ?)').run(guildId, kind, key, userId, Date.now());
    return null;
  }

  /** The normalized in-game names ("name1234") a member has verified with a profile card. */
  ssNamesOf(guildId: string, userId: string): string[] {
    return (this.db.prepare("SELECT key FROM ss_claims WHERE guild_id = ? AND kind = 'ign' AND user_id = ?").all(guildId, userId) as Row[]).map((r) => String(r.key));
  }

  /** Forgets every claimed in-game name, screenshot and mastery total, so those cards can be used again. Returns how many were cleared. */
  resetSsClaims(guildId: string): number {
    return Number(this.db.prepare('DELETE FROM ss_claims WHERE guild_id = ?').run(guildId).changes);
  }

  // --- join-to-create voice rooms ---

  addTempVoice(v: TempVoice): void {
    this.db
      .prepare('INSERT OR REPLACE INTO temp_voice (channel_id, guild_id, owner_id, created_at) VALUES (?, ?, ?, ?)')
      .run(v.channelId, v.guildId, v.ownerId, v.createdAt);
  }

  getTempVoice(channelId: string): TempVoice | null {
    const r = this.db.prepare('SELECT * FROM temp_voice WHERE channel_id = ?').get(channelId) as Row | undefined;
    return r ? toTempVoice(r) : null;
  }

  tempVoiceByOwner(guildId: string, ownerId: string): TempVoice | null {
    const r = this.db.prepare('SELECT * FROM temp_voice WHERE guild_id = ? AND owner_id = ?').get(guildId, ownerId) as Row | undefined;
    return r ? toTempVoice(r) : null;
  }

  listTempVoice(): TempVoice[] {
    return (this.db.prepare('SELECT * FROM temp_voice').all() as Row[]).map(toTempVoice);
  }

  removeTempVoice(channelId: string): void {
    this.db.prepare('DELETE FROM temp_voice WHERE channel_id = ?').run(channelId);
  }

  // --- activities ---

  listActivities(): Activity[] {
    return (this.db.prepare('SELECT * FROM activities ORDER BY name COLLATE NOCASE').all() as Row[]).map(toActivity);
  }

  getActivity(name: string): Activity | null {
    const r = this.db.prepare('SELECT * FROM activities WHERE name = ?').get(name) as Row | undefined;
    return r ? toActivity(r) : null;
  }

  /** Creates or replaces an activity (names are case-insensitive); `replacesName` renames an existing one. */
  saveActivity(a: Activity, replacesName?: string): void {
    if (replacesName && replacesName.toLowerCase() !== a.name.toLowerCase()) this.removeActivity(replacesName);
    this.db
      .prepare(
        'INSERT INTO activities (name, image_url, channel_id) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET name = excluded.name, image_url = excluded.image_url, channel_id = excluded.channel_id',
      )
      .run(a.name, a.imageUrl, a.channelId);
  }

  removeActivity(name: string): boolean {
    return Number(this.db.prepare('DELETE FROM activities WHERE name = ?').run(name).changes) > 0;
  }

  // --- personal trackers ---

  createTracker(guildId: string, userId: string, spec: string): Tracker {
    const res = this.db
      .prepare('INSERT INTO trackers (guild_id, user_id, spec, created_at) VALUES (?, ?, ?, ?)')
      .run(guildId, userId, spec, Date.now());
    return this.listTrackers(guildId, userId).find((t) => t.id === Number(res.lastInsertRowid))!;
  }

  listTrackers(guildId: string, userId?: string): Tracker[] {
    const rows = (
      userId
        ? this.db.prepare('SELECT * FROM trackers WHERE guild_id = ? AND user_id = ? ORDER BY id').all(guildId, userId)
        : this.db.prepare('SELECT * FROM trackers WHERE guild_id = ? ORDER BY id').all(guildId)
    ) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      guildId: String(r.guild_id),
      userId: String(r.user_id),
      spec: String(r.spec),
      createdAt: Number(r.created_at),
    }));
  }

  /** Deletes one of the user's own trackers. */
  deleteTracker(guildId: string, userId: string, id: number): boolean {
    return this.db.prepare('DELETE FROM trackers WHERE guild_id = ? AND user_id = ? AND id = ?').run(guildId, userId, id).changes > 0;
  }

  // --- the prime wishlist ---

  /** Puts a set on a member's wishlist; the entry that is already there is returned as it is (the name is compared without case). */
  addWish(guildId: string, userId: string, item: string, now = Date.now()): Wish {
    this.db.prepare('INSERT OR IGNORE INTO wishlist (guild_id, user_id, item, created_at) VALUES (?, ?, ?, ?)').run(guildId, userId, item, now);
    return toWish(this.db.prepare('SELECT * FROM wishlist WHERE guild_id = ? AND user_id = ? AND item = ?').get(guildId, userId, item) as Row);
  }

  /** One member's wishlist, or everyone's, oldest first. */
  listWishes(guildId: string, userId?: string): Wish[] {
    const rows = (
      userId
        ? this.db.prepare('SELECT * FROM wishlist WHERE guild_id = ? AND user_id = ? ORDER BY id').all(guildId, userId)
        : this.db.prepare('SELECT * FROM wishlist WHERE guild_id = ? ORDER BY id').all(guildId)
    ) as Row[];
    return rows.map(toWish);
  }

  getWish(id: number): Wish | null {
    const r = this.db.prepare('SELECT * FROM wishlist WHERE id = ?').get(id) as Row | undefined;
    return r ? toWish(r) : null;
  }

  /** Which parts of a wished set the member already has. */
  setWishHave(id: number, have: string[]): void {
    this.db.prepare('UPDATE wishlist SET have = ? WHERE id = ?').run(JSON.stringify(have), id);
  }

  /** Takes a set off the member's own wishlist. */
  removeWish(guildId: string, userId: string, id: number): boolean {
    return this.db.prepare('DELETE FROM wishlist WHERE guild_id = ? AND user_id = ? AND id = ?').run(guildId, userId, id).changes > 0;
  }

  // --- moderation ---

  addWarning(w: Omit<Warning, 'id' | 'createdAt'>): Warning {
    const res = this.db
      .prepare('INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(w.guildId, w.userId, w.moderatorId, w.reason, Date.now());
    return this.listWarnings(w.guildId, w.userId).find((x) => x.id === Number(res.lastInsertRowid))!;
  }

  listWarnings(guildId: string, userId: string): Warning[] {
    const rows = this.db.prepare('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY id').all(guildId, userId) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      guildId: String(r.guild_id),
      userId: String(r.user_id),
      moderatorId: String(r.moderator_id),
      reason: String(r.reason),
      createdAt: Number(r.created_at),
    }));
  }

  listAllWarnings(guildId: string): Warning[] {
    const rows = this.db.prepare('SELECT * FROM warnings WHERE guild_id = ? ORDER BY created_at DESC').all(guildId) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      guildId: String(r.guild_id),
      userId: String(r.user_id),
      moderatorId: String(r.moderator_id),
      reason: String(r.reason),
      createdAt: Number(r.created_at),
    }));
  }

  clearWarnings(guildId: string, userId: string): number {
    return Number(this.db.prepare('DELETE FROM warnings WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes);
  }

  saveLock(channelId: string, previous: Record<string, LockPrevious>): void {
    const insert = this.db.prepare('INSERT OR REPLACE INTO channel_locks (channel_id, target_id, previous) VALUES (?, ?, ?)');
    for (const [targetId, state] of Object.entries(previous)) insert.run(channelId, targetId, state);
  }

  /** The saved pre-lock states for a channel, removed from storage; empty when the channel isn't locked. */
  takeLock(channelId: string): Record<string, LockPrevious> {
    const rows = this.db.prepare('SELECT target_id, previous FROM channel_locks WHERE channel_id = ?').all(channelId) as Row[];
    this.db.prepare('DELETE FROM channel_locks WHERE channel_id = ?').run(channelId);
    return Object.fromEntries(rows.map((r) => [String(r.target_id), r.previous as LockPrevious]));
  }

  isLocked(channelId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM channel_locks WHERE channel_id = ? LIMIT 1').get(channelId));
  }

  // --- server backups ---

  saveBackup(b: { guildId: string; label: string | null; auto: boolean; summary: string; data: string; createdAt?: number }): StoredBackup {
    const res = this.db
      .prepare('INSERT INTO backups (guild_id, created_at, label, auto, summary, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(b.guildId, b.createdAt ?? Date.now(), b.label, b.auto ? 1 : 0, b.summary, b.data);
    return this.listBackups(b.guildId).find((x) => x.id === Number(res.lastInsertRowid))!;
  }

  /** Newest first, without the snapshot data. */
  listBackups(guildId: string): StoredBackup[] {
    const rows = this.db
      .prepare('SELECT id, guild_id, created_at, label, auto, summary FROM backups WHERE guild_id = ? ORDER BY created_at DESC, id DESC')
      .all(guildId) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      guildId: String(r.guild_id),
      createdAt: Number(r.created_at),
      label: str(r.label),
      auto: Boolean(r.auto),
      summary: String(r.summary),
    }));
  }

  getBackupData(guildId: string, id: number): string | null {
    const r = this.db.prepare('SELECT data FROM backups WHERE guild_id = ? AND id = ?').get(guildId, id) as Row | undefined;
    return r ? String(r.data) : null;
  }

  deleteBackup(guildId: string, id: number): boolean {
    return this.db.prepare('DELETE FROM backups WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
  }

  /** Keeps the newest `keep` automatic backups; manual ones are never pruned. */
  pruneAutoBackups(guildId: string, keep: number): number {
    return Number(
      this.db
        .prepare(
          `DELETE FROM backups WHERE guild_id = ? AND auto = 1 AND id NOT IN (
             SELECT id FROM backups WHERE guild_id = ? AND auto = 1 ORDER BY created_at DESC, id DESC LIMIT ?
           )`,
        )
        .run(guildId, guildId, keep).changes,
    );
  }

  // --- web admin panel ---

  listPanelAdmins(): PanelAdmin[] {
    const rows = this.db.prepare('SELECT * FROM panel_admins ORDER BY added_at').all() as Row[];
    return rows.map((r) => ({ userId: String(r.user_id), addedBy: String(r.added_by), addedAt: Number(r.added_at), note: str(r.note) }));
  }

  isPanelAdmin(userId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM panel_admins WHERE user_id = ?').get(userId));
  }

  addPanelAdmin(userId: string, addedBy: string, note: string | null): void {
    this.db.prepare('INSERT OR IGNORE INTO panel_admins (user_id, added_by, added_at, note) VALUES (?, ?, ?, ?)').run(userId, addedBy, Date.now(), note);
  }

  /** Removes an admin and signs them out everywhere. */
  removePanelAdmin(userId: string): boolean {
    this.db.prepare('DELETE FROM panel_sessions WHERE user_id = ?').run(userId);
    return this.db.prepare('DELETE FROM panel_admins WHERE user_id = ?').run(userId).changes > 0;
  }

  createPanelSession(s: Omit<PanelSession, 'expiresAt'>, ttlMs: number): PanelSession {
    const now = Date.now();
    this.db.prepare('DELETE FROM panel_sessions WHERE expires_at < ?').run(now);
    this.db
      .prepare('INSERT INTO panel_sessions (id, user_id, username, avatar, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, s.userId, s.username, s.avatar, s.csrf, now, now + ttlMs);
    return { ...s, expiresAt: now + ttlMs };
  }

  getPanelSession(id: string, now = Date.now()): PanelSession | null {
    const r = this.db.prepare('SELECT * FROM panel_sessions WHERE id = ? AND expires_at > ?').get(id, now) as Row | undefined;
    return r ? { id: String(r.id), userId: String(r.user_id), username: String(r.username), avatar: str(r.avatar), csrf: String(r.csrf), expiresAt: Number(r.expires_at) } : null;
  }

  deletePanelSession(id: string): void {
    this.db.prepare('DELETE FROM panel_sessions WHERE id = ?').run(id);
  }

  // --- self-assign roles (see selfroles/) ---

  listSelfRoles(guildId: string): SelfRole[] {
    const rows = this.db.prepare('SELECT * FROM self_roles WHERE guild_id = ? ORDER BY position, lower(label)').all(guildId) as Row[];
    return rows.map((r) => ({ roleId: String(r.role_id), group: String(r.grp), label: String(r.label), emoji: str(r.emoji), description: str(r.description), position: Number(r.position) }));
  }

  upsertSelfRole(guildId: string, r: SelfRole): void {
    this.db
      .prepare(
        `INSERT INTO self_roles (guild_id, role_id, grp, label, emoji, description, position) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, role_id) DO UPDATE SET grp = excluded.grp, label = excluded.label, emoji = excluded.emoji, description = excluded.description, position = excluded.position`,
      )
      .run(guildId, r.roleId, r.group, r.label, r.emoji, r.description, r.position);
  }

  deleteSelfRole(guildId: string, roleId: string): boolean {
    return this.db.prepare('DELETE FROM self_roles WHERE guild_id = ? AND role_id = ?').run(guildId, roleId).changes > 0;
  }

  // --- giveaways ---

  createGiveaway(g: Pick<Giveaway, 'guildId' | 'channelId' | 'hostId' | 'prize' | 'winners' | 'endsAt'>): Giveaway {
    const res = this.db
      .prepare('INSERT INTO giveaways (guild_id, channel_id, host_id, prize, winners, ends_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(g.guildId, g.channelId, g.hostId, g.prize, g.winners, g.endsAt);
    return this.getGiveaway(Number(res.lastInsertRowid))!;
  }

  getGiveaway(id: number): Giveaway | null {
    const r = this.db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id) as Row | undefined;
    return r ? toGiveaway(r) : null;
  }

  setGiveawayMessage(id: number, messageId: string): void {
    this.db.prepare('UPDATE giveaways SET message_id = ? WHERE id = ?').run(messageId, id);
  }

  openGiveaways(guildId: string): Giveaway[] {
    return (this.db.prepare('SELECT * FROM giveaways WHERE guild_id = ? AND ended = 0 ORDER BY ends_at').all(guildId) as Row[]).map(toGiveaway);
  }

  giveawaysDue(now: number): Giveaway[] {
    return (this.db.prepare('SELECT * FROM giveaways WHERE ended = 0 AND ends_at <= ?').all(now) as Row[]).map(toGiveaway);
  }

  /** Enters a member, or takes them out again when they already entered. Returns true when they are now entered. */
  toggleGiveawayEntry(id: number, userId: string): boolean {
    if (this.db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, userId).changes > 0) return false;
    this.db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)').run(id, userId);
    return true;
  }

  giveawayEntries(id: number): string[] {
    return (this.db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ? ORDER BY rowid').all(id) as Row[]).map((r) => String(r.user_id));
  }

  endGiveaway(id: number, winnerIds: string[]): void {
    this.db.prepare('UPDATE giveaways SET ended = 1, winner_ids = ? WHERE id = ?').run(JSON.stringify(winnerIds), id);
  }

  // --- birthdays ---

  setBirthday(guildId: string, userId: string, month: number, day: number): void {
    this.db
      .prepare('INSERT INTO birthdays (guild_id, user_id, month, day) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET month = excluded.month, day = excluded.day')
      .run(guildId, userId, month, day);
  }

  removeBirthday(guildId: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM birthdays WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0;
  }

  listBirthdays(guildId: string): Birthday[] {
    return (this.db.prepare('SELECT * FROM birthdays WHERE guild_id = ? ORDER BY month, day').all(guildId) as Row[]).map((r) => ({ userId: String(r.user_id), month: Number(r.month), day: Number(r.day) }));
  }

  // --- reminders ---

  addReminder(r: { guildId: string; userId: string; channelId: string | null; message: string; dueAt: number; createdAt: number }): number {
    const res = this.db
      .prepare('INSERT INTO reminders (guild_id, user_id, channel_id, message, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(r.guildId, r.userId, r.channelId, r.message, r.dueAt, r.createdAt);
    return Number(res.lastInsertRowid);
  }

  /** A member's pending reminders, soonest first. */
  listReminders(guildId: string, userId: string): Reminder[] {
    return (this.db.prepare('SELECT * FROM reminders WHERE guild_id = ? AND user_id = ? ORDER BY due_at, id').all(guildId, userId) as Row[]).map(toReminder);
  }

  countReminders(guildId: string, userId: string): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE guild_id = ? AND user_id = ?').get(guildId, userId) as Row).n);
  }

  /** Reminders whose time has come, oldest first. */
  dueReminders(now: number, limit = 50): Reminder[] {
    return (this.db.prepare('SELECT * FROM reminders WHERE due_at <= ? ORDER BY due_at, id LIMIT ?').all(now, limit) as Row[]).map(toReminder);
  }

  /** The time of the next pending reminder, or null when there is none. */
  nextReminderAt(): number | null {
    const r = this.db.prepare('SELECT MIN(due_at) AS t FROM reminders').get() as Row;
    return r.t === null || r.t === undefined ? null : Number(r.t);
  }

  /** Only the owner can cancel: returns false when it is not theirs or not there. */
  removeReminder(id: number, guildId: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM reminders WHERE id = ? AND guild_id = ? AND user_id = ?').run(id, guildId, userId).changes > 0;
  }

  /** Deletes a reminder after delivery (or giving up). */
  deleteReminder(id: number): void {
    this.db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
  }

  /** Counts a failed delivery and returns the new count. */
  bumpReminderAttempts(id: number): number {
    this.db.prepare('UPDATE reminders SET attempts = attempts + 1 WHERE id = ?').run(id);
    const r = this.db.prepare('SELECT attempts FROM reminders WHERE id = ?').get(id) as Row | undefined;
    return r ? Number(r.attempts) : 0;
  }

  // --- member activity (for the inactivity report) ---

  touchActivity(guildId: string, userId: string, kind: 'message' | 'voice', now = Date.now()): void {
    const col = kind === 'message' ? 'last_message_at' : 'last_voice_at';
    this.db.prepare(`INSERT INTO member_activity (guild_id, user_id, ${col}) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET ${col} = excluded.${col}`).run(guildId, userId, now);
  }

  memberActivity(guildId: string): Map<string, MemberActivity> {
    const rows = this.db.prepare('SELECT * FROM member_activity WHERE guild_id = ?').all(guildId) as Row[];
    return new Map(rows.map((r) => [String(r.user_id), { userId: String(r.user_id), lastMessageAt: num(r.last_message_at), lastVoiceAt: num(r.last_voice_at) }]));
  }

  // --- AlecaFrame links (a member's own public stats token; never shown to anyone else) ---

  setAlecaLink(userId: string, link: { token: string; username: string | null; parts: number }, now = Date.now()): void {
    this.db
      .prepare(
        'INSERT INTO alecaframe_links (user_id, token, username, parts, linked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, username = excluded.username, parts = excluded.parts, linked_at = excluded.linked_at',
      )
      .run(userId, link.token, link.username, link.parts, now);
  }

  getAlecaLink(userId: string): AlecaLink | null {
    const r = this.db.prepare('SELECT * FROM alecaframe_links WHERE user_id = ?').get(userId) as Row | undefined;
    return r ? { userId: String(r.user_id), token: String(r.token), username: str(r.username), parts: Number(r.parts), linkedAt: Number(r.linked_at) } : null;
  }

  /** What AlecaFrame said on the latest read (the name and the shared parts can change in AlecaFrame without a new token). */
  updateAlecaLink(userId: string, username: string | null, parts: number): void {
    this.db.prepare('UPDATE alecaframe_links SET username = ?, parts = ? WHERE user_id = ?').run(username, parts, userId);
  }

  removeAlecaLink(userId: string): boolean {
    return this.db.prepare('DELETE FROM alecaframe_links WHERE user_id = ?').run(userId).changes > 0;
  }

  countAlecaLinks(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM alecaframe_links').get() as Row).n);
  }

  // --- bot-wide key/value state ---

  getMeta(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(key) as Row | undefined;
    return str(r?.value);
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO bot_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  // --- promo codes (see discord/promo-codes.ts) ---

  /**
   * When each of `codes` was first read. A code not seen before is recorded with `now`, except on the very first read (the table is
   * empty), when every code was already there and its date is unknown (null).
   */
  promoFirstSeen(codes: string[], now = Date.now()): Map<string, number | null> {
    const first = Number((this.db.prepare('SELECT count(*) AS n FROM promo_codes_seen').get() as Row).n) === 0;
    const insert = this.db.prepare('INSERT OR IGNORE INTO promo_codes_seen (code, first_seen) VALUES (?, ?)');
    const read = this.db.prepare('SELECT first_seen FROM promo_codes_seen WHERE code = ?');
    const out = new Map<string, number | null>();
    for (const code of codes) {
      insert.run(code, first ? null : now);
      out.set(code, num((read.get(code) as Row | undefined)?.first_seen));
    }
    return out;
  }

  // --- worldstate notification de-duplication ---

  /** Records `key` as seen. Returns true only the first time a key is seen. */
  markSeen(key: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO seen_worldstate (key, seen_at) VALUES (?, ?)').run(key, Date.now()).changes > 0;
  }

  /**
   * Like markSeen, but a key seen again has its time renewed, so something that stays (a riven listed for months) is never pruned and
   * announced a second time. True only the first time.
   */
  refreshSeen(key: string): boolean {
    const now = Date.now();
    if (this.db.prepare('UPDATE seen_worldstate SET seen_at = ? WHERE key = ?').run(now, key).changes > 0) return false;
    return this.db.prepare('INSERT OR IGNORE INTO seen_worldstate (key, seen_at) VALUES (?, ?)').run(key, now).changes > 0;
  }

  /** Whether `key` was recorded by markSeen (without recording it). */
  hasSeen(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM seen_worldstate WHERE key = ?').get(key) !== undefined;
  }

  seenCount(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM seen_worldstate').get() as Row).n);
  }

  pruneSeen(olderThanMs: number): void {
    this.db.prepare('DELETE FROM seen_worldstate WHERE seen_at < ?').run(Date.now() - olderThanMs);
  }
}
