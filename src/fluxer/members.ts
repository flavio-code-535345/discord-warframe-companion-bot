import type { Collection, Guild, GuildMember } from 'discord.js';

/**
 * The whole member list, read anew into the cache: Discord sends it on its own, Fluxer only Ordis and the people in voice. Over HTTP and
 * not with `guild.members.fetch()`, which asks the gateway: a bot gets the whole list there only once in 30 seconds, for all its jobs and
 * tools together, and the next one to ask is refused.
 */
export async function loadMembers(guild: Guild): Promise<Collection<string, GuildMember>> {
  const before = new Set(guild.members.cache.keys());
  const found = new Set<string>();
  for (let after: string | undefined; ; ) {
    const page = await guild.members.list({ limit: 1000, ...(after ? { after } : {}) });
    for (const id of page.keys()) found.add(id);
    after = page.lastKey();
    if (page.size < 1000 || !after) break;
  }
  // Who left while Ordis was away is still remembered from before.
  guild.members.cache.sweep((m) => before.has(m.id) && !found.has(m.id));
  return guild.members.cache;
}
