import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { fluxerPlatform } from '../../src/fluxer/discovery.js';
import { DISCORD, channelLink, defaultAvatar, emojiFile, emojiPicture, linkTo, realPermissions, usePlatform } from '../../src/platform.js';
import { envOnly, settingDef, settingsHere } from '../../src/runtime-config.js';

const FLUXER = fluxerPlatform({ api_public: 'https://fluxer.com/api', gateway: 'wss://gateway.fluxer.com', media: 'https://fluxerusercontent.com', static_cdn: 'https://fluxerstatic.com', webapp: 'https://fluxer.com' });

/** One image and one set of settings, for a bot on either service. */
describe('choosing the service', () => {
  afterEach(() => usePlatform(DISCORD));

  const discord = { DISCORD_TOKEN: 'discord-token', DISCORD_GUILD_ID: '11', DISCORD_CLIENT_SECRET: 'discord-secret' };
  const fluxer = { FLUXER_TOKEN: '22.secret', FLUXER_GUILD_ID: '33', FLUXER_CLIENT_SECRET: 'fluxer-secret' };
  const three = (c: ReturnType<typeof loadConfig>) => [c.DISCORD_TOKEN, c.DISCORD_GUILD_ID, c.DISCORD_CLIENT_SECRET];

  it('is Discord unless told otherwise, with everything as it was', () => {
    const c = loadConfig({ ...discord, ...fluxer });
    assert.equal(c.CHAT_PLATFORM, 'discord');
    assert.deepEqual(three(c), ['discord-token', '11', 'discord-secret']);
    assert.deepEqual([c.ENABLE_MESSAGE_CONTENT, c.ENABLE_MEMBER_LOGGING, c.ENABLE_WELCOME], [false, false, false]);
    assert.deepEqual(c.PANEL_OWNER_IDS, [], 'the built-in owners are Fluxer accounts: on Discord the owner is named');
    assert.deepEqual(loadConfig({ ...discord, PANEL_OWNER_IDS: '603293720061935626' }).PANEL_OWNER_IDS, ['603293720061935626']);
  });

  it('reads the values of the Fluxer bot under their own names, and never those of Discord', () => {
    const c = loadConfig({ ...discord, ...fluxer, CHAT_PLATFORM: 'fluxer' });
    assert.deepEqual(three(c), ['22.secret', '33', 'fluxer-secret']);
    assert.equal(c.FLUXER_URL, 'https://fluxer.app');
    assert.equal(loadConfig({ ...fluxer, CHAT_PLATFORM: 'fluxer', FLUXER_URL: 'https://chat.example/' }).FLUXER_URL, 'https://chat.example');
    assert.throws(() => loadConfig({ ...discord, CHAT_PLATFORM: 'fluxer' }), (err: Error) => /FLUXER_TOKEN/.test(err.message) && /FLUXER_GUILD_ID/.test(err.message) && !/DISCORD_/.test(err.message));
  });

  it("has what Discord gives only with a privileged intent, and the clan's owners on Fluxer as the built-in owners", () => {
    const c = loadConfig({ ...fluxer, CHAT_PLATFORM: 'fluxer', ENABLE_MESSAGE_CONTENT: 'false' });
    assert.deepEqual([c.ENABLE_MESSAGE_CONTENT, c.ENABLE_MEMBER_LOGGING, c.ENABLE_WELCOME], [true, true, true]);
    assert.equal(loadConfig({ ...fluxer, CHAT_PLATFORM: 'fluxer', ENABLE_WELCOME: 'false' }).ENABLE_WELCOME, false);
    assert.deepEqual(c.PANEL_OWNER_IDS, ['1577042751994724352', '1577073991946862597'], 'Flavio and Tumba');
    assert.deepEqual(loadConfig({ ...fluxer, CHAT_PLATFORM: 'fluxer', PANEL_OWNER_IDS: '1584629822171123714' }).PANEL_OWNER_IDS, ['1584629822171123714']);
  });

  it('shows on the Config page only what the service has, by the names it has there', () => {
    assert.ok(settingsHere().some((s) => s.key === 'ENABLE_MESSAGE_CONTENT'));
    assert.ok(envOnly().some((o) => o.names.includes('DISCORD_TOKEN')));
    usePlatform(FLUXER);
    assert.ok(!settingsHere().some((s) => s.key === 'ENABLE_MESSAGE_CONTENT' || s.key === 'ENABLE_MEMBER_LOGGING'));
    assert.equal(settingDef('ENABLE_MEMBER_LOGGING'), undefined, 'and it can not be set either');
    assert.ok(settingDef('ENABLE_WELCOME'));
    const names = envOnly().flatMap((o) => o.names);
    assert.ok(names.includes('FLUXER_TOKEN') && names.includes('FLUXER_GUILD_ID') && !names.some((n) => n.startsWith('DISCORD_')));
  });

  it('links and shows pictures where the service has them', () => {
    const message = { guildId: '1', channelId: '2', id: '3' };
    assert.equal(linkTo(message), 'https://discord.com/channels/1/2/3');
    assert.equal(emojiPicture('5', true, 64), 'https://cdn.discordapp.com/emojis/5.gif?size=64');
    assert.match(defaultAvatar('603300676675829770'), /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
    usePlatform(FLUXER);
    assert.equal(linkTo(message), 'https://fluxer.com/channels/1/2/3');
    assert.equal(channelLink(null, '2'), 'https://fluxer.com/channels/@me/2');
    assert.equal(emojiPicture('5', true, 64), 'https://fluxerusercontent.com/emojis/5.webp?size=64&animated=true');
    assert.equal(emojiPicture('5', false, 64), 'https://fluxerusercontent.com/emojis/5.webp?size=64');
    assert.equal(emojiFile('5', true), 'https://fluxerusercontent.com/emojis/5.gif?animated=true');
    assert.equal(defaultAvatar('8'), 'https://fluxerstatic.com/avatars/2.png');
  });

  it('knows which permissions only Discord has', () => {
    const mixed = (1n << 10n) | (1n << 31n) | (1n << 46n);
    assert.equal(realPermissions(mixed), mixed);
    usePlatform(FLUXER);
    assert.equal(realPermissions(mixed), 1n << 10n);
  });
});
