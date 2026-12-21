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
import { VOICE_XP_MS, awardVoiceXp } from './leveling/service.js';
import { SWEEP_INTERVAL_MS, sweepVoice } from './lfg/voice.js';
import { RIVEN_FIRST_MS, type RivenCrawler } from './rivens/crawler.js';
import { RIVEN_WATCH_MS, checkRivenWatches } from './rivens/watch.js';
import type { FluxerBot } from './fluxer/index.js';
import { Scheduler } from './scheduler.js';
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
  jobs
    // Reminders don't depend on the world state, so they still go out when its source is down.
    .every('events', MIN, () => eventsJob(ctx))
    .every('reminders', 30_000, () => remindersJob(ctx), { firstMs: 20_000 })
    .every('giveaways', MIN, () => endDueGiveaways(ctx))
    .every('birthdays', 5 * MIN, () => postBirthdays(ctx), { firstMs: MIN })
    .every('promo-codes', MIN, () => updatePromoCodes(ctx), { firstMs: MIN })
    .every('news', MIN, () => newsJob(ctx), { firstMs: 30_000 })
    .every('price-alerts', PRICE_CHECK_MS, () => checkPriceTrackers(ctx), { firstMs: 2 * MIN })
    .every('riven-watch', RIVEN_WATCH_MS, () => checkRivenWatches(ctx), { firstMs: 3 * MIN })
    .every('world-state', MIN, () => worldStateJob(ctx), { firstMs: 5_000 })
    // While Baro is here: one item's market price every 20 s for the traders board; between visits it sleeps until he lands.
    .every('baro-prices', BARO_PRICE_MS, () => priceBaroStock(ctx), { firstMs: 90_000 })
    .every('squad-voice', SWEEP_INTERVAL_MS, () => sweepVoice(ctx), { firstMs: SWEEP_INTERVAL_MS })
    .every('voice-xp', VOICE_XP_MS, () => awardVoiceXp(ctx), { firstMs: VOICE_XP_MS })
    // Give the gateway a minute to settle before the first backup check.
    .every('backups', BACKUP_CHECK_MS, () => backupIfDue(ctx), { firstMs: MIN })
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
      async () => {
        await watchVault(ctx);
      },
      { firstMs: 4 * MIN },
    )
    .every('emojis', 30 * MIN, () => refreshEmojis(ctx), { firstMs: 2_000 })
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
  if (fluxer) jobs.every('fluxer-tidy', 5 * MIN, () => fluxer.tidy(), { firstMs: 10_000 });
  const wiki = parts.wikiCrawler;
  if (wiki) jobs.every('wiki-index', WIKI_CHECK_MS, () => wiki.maybeRefresh(), { firstMs: WIKI_FIRST_MS });
  return jobs;
}
