import type { AppContext } from './context.js';
import { DB_COPY_CHECK_MS, databaseCopyIfDue } from './backup/database.js';
import { BACKUP_CHECK_MS, backupIfDue } from './backup/service.js';
import { postBirthdays } from './birthdays/service.js';
import { remindersJob } from './reminders/service.js';
import { refreshEmojis } from './discord/app-emojis.js';
import { eventsJob, newsJob, worldStateJob } from './discord/notifier.js';
import { PRICE_CHECK_MS, checkPriceTrackers } from './discord/price-alerts.js';
import { updatePromoCodes } from './discord/promo-codes.js';
import { VAULT_CHECK_MS, watchVault } from './discord/vault-watch.js';
import { endDueGiveaways } from './giveaways/service.js';
import { VOICE_XP_MS, awardVoiceXp, levelingOn } from './leveling/service.js';
import { SWEEP_INTERVAL_MS, sweepVoice } from './lfg/voice.js';
import { RIVEN_FIRST_MS, type RivenCrawler } from './rivens/crawler.js';
import { RIVEN_WATCH_MS, checkRivenWatches } from './rivens/watch.js';
import { adminTraitJob } from './fluxer/admin-trait.js';
import { levelBadgesJob } from './fluxer/badges.js';
import type { FluxerBot } from './fluxer/index.js';
import { type JobFn, Scheduler } from './scheduler.js';
import { BARO_PRICE_MS, priceBaroStock } from './warframe/baro.js';
import { WIKI_CHECK_MS, WIKI_FIRST_MS, type WikiCrawler } from './wiki/crawler.js';

const MIN = 60_000;

/** Every background job of the bot; `get_bot_health` and the admin panel read `jobs.stats()`. */
export const jobs = new Scheduler();

/**
 * Registers the jobs once; `jobs.start()` (at ClientReady) plans them and `jobs.stop()` (at shutdown) clears them. Each job is its own
 * failure: a broken birthday post never holds up the world state, and the error shows in the job's stats.
 */
export function registerJobs(ctx: AppContext, parts: { rivenCrawler: RivenCrawler; wikiCrawler: WikiCrawler | null; fluxer?: Pick<FluxerBot, 'tidy'> }): Scheduler {
  // What works on the clan's server or writes to its members waits until Ordis is in it: a bot on Fluxer that nobody has invited yet
  // would fail every round. The copy of the database and the crawls of the market and the wiki go on.
  const onServer =
    (fn: JobFn): JobFn =>
    () =>
      ctx.client.guilds.cache.has(ctx.config.DISCORD_GUILD_ID) ? fn() : undefined;
  jobs
    // Reminders don't depend on the world state, so they still go out when its source is down.
    .every('events', MIN, onServer(() => eventsJob(ctx)))
    .every('reminders', 30_000, onServer(() => remindersJob(ctx)), { firstMs: 20_000 })
    .every('giveaways', MIN, onServer(() => endDueGiveaways(ctx)))
    .every('birthdays', 5 * MIN, onServer(() => postBirthdays(ctx)), { firstMs: MIN })
    .every('promo-codes', MIN, onServer(() => updatePromoCodes(ctx)), { firstMs: MIN })
    .every('news', MIN, onServer(() => newsJob(ctx)), { firstMs: 30_000 })
    .every('price-alerts', PRICE_CHECK_MS, onServer(() => checkPriceTrackers(ctx)), { firstMs: 2 * MIN })
    .every('riven-watch', RIVEN_WATCH_MS, onServer(() => checkRivenWatches(ctx)), { firstMs: 3 * MIN })
    .every('world-state', MIN, onServer(() => worldStateJob(ctx)), { firstMs: 5_000 })
    // While Baro is here: one item's market price every 20 s for the traders board; between visits it sleeps until he lands.
    .every('baro-prices', BARO_PRICE_MS, onServer(() => priceBaroStock(ctx)), { firstMs: 90_000 })
    .every('squad-voice', SWEEP_INTERVAL_MS, onServer(() => sweepVoice(ctx)), { firstMs: SWEEP_INTERVAL_MS })
    .every('voice-xp', VOICE_XP_MS, onServer(() => awardVoiceXp(ctx)), { firstMs: VOICE_XP_MS })
    // Give the gateway a minute to settle before the first backup check.
    .every('backups', BACKUP_CHECK_MS, onServer(() => backupIfDue(ctx)), { firstMs: MIN })
    // The night's copy of the database itself (after 03:00 UTC), or the first one a few minutes after an update brought this job.
    .every(
      'db-copy',
      DB_COPY_CHECK_MS,
      async () => {
        await databaseCopyIfDue(ctx);
      },
      { firstMs: 3 * MIN },
    )
    // Prime sets and relics that were vaulted, came back or are new: read from the relic book, so no request of its own.
    .every(
      'vault-watch',
      VAULT_CHECK_MS,
      onServer(async () => {
        await watchVault(ctx);
      }),
      { firstMs: 4 * MIN },
    )
    .every('emojis', 30 * MIN, onServer(() => refreshEmojis(ctx)), { firstMs: 2_000 })
    // One weapon per interval; the setting can change at runtime, so the job says how long to wait after each read.
    .every(
      'riven-crawl',
      parts.rivenCrawler.intervalMs,
      async () => {
        await parts.rivenCrawler.tick();
        return parts.rivenCrawler.intervalMs;
      },
      { firstMs: RIVEN_FIRST_MS },
    );
  // On Fluxer: messages that were only for a moment, and the controls of old private answers (src/fluxer/).
  const { fluxer } = parts;
  if (fluxer) {
    jobs.every('fluxer-tidy', 5 * MIN, () => fluxer.tidy(), { firstMs: 10_000 });
    // The trait that gives the community's admins what the instance's limits take from everyone else (src/fluxer/admin-trait.ts).
    jobs.every('fluxer-admin-trait', 10 * MIN, onServer(() => adminTraitJob(ctx)), { firstMs: 45_000 });
    // The badge of everyone's level on their profile: a level-up gives it at once, this makes up for what was missed (src/fluxer/badges.ts).
    jobs.every('fluxer-level-badges', 60 * MIN, onServer(() => (levelingOn(ctx) ? levelBadgesJob(ctx) : undefined)), { firstMs: 75_000 });
  }
  const wiki = parts.wikiCrawler;
  if (wiki) jobs.every('wiki-index', WIKI_CHECK_MS, () => wiki.maybeRefresh(), { firstMs: WIKI_FIRST_MS });
  return jobs;
}
