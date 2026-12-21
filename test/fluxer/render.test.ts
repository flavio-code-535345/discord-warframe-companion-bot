import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MediaGalleryBuilder, MessageFlags, SectionBuilder, SeparatorBuilder, StringSelectMenuBuilder, TextDisplayBuilder, ThumbnailBuilder } from 'discord.js';
import { type Controls, type Json, type MenuControl, type RenderOptions, allowedMentions, controlFor, embedLength, emojiText, menuComponent, numberedOptions, plainEmoji, reactionsOf, render } from '../../src/fluxer/render.js';
import { readPick, valuesOf } from '../../src/fluxer/taps.js';

const ID = '1300000000000000001';
const channel: RenderOptions = { direct: false, standIn: (name) => (name === 'forma' ? '📐' : null) };
const direct: RenderOptions = { ...channel, direct: true };

const say = (text: string) => new TextDisplayBuilder().setContent(text);
const button = (id: string, label: string, emoji?: string) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Secondary);
  return emoji ? b.setEmoji(emoji) : b;
};
const link = (label: string, url: string) => new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url);
const buttons = (...b: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...b);
const menu = (id: string, label: string, options: string[], more: { min?: number; max?: number; ticked?: string[] } = {}) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(id)
      .setPlaceholder(label)
      .setMinValues(more.min ?? 1)
      .setMaxValues(more.max ?? 1)
      .addOptions(options.map((o) => ({ label: o, value: o.toLowerCase(), default: more.ticked?.includes(o) ?? false }))),
  );
/** A card as discord.js would send it. */
const v2 = (...components: { toJSON(): unknown }[]): Json => ({ flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: components.map((c) => c.toJSON()) as Json[] });
const embeds = (body: Json) => body.embeds as Json[];

describe('cards as embeds', () => {
  it('writes the parts of a card below each other, with the colour and the small picture', () => {
    const { body, controls } = render(
      v2(
        new ContainerBuilder()
          .setAccentColor(0x123456)
          .addSectionComponents(new SectionBuilder().addTextDisplayComponents(say('## Title'), say('-# small')).setThumbnailAccessory(new ThumbnailBuilder().setURL('https://x.example/a.png')))
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(say('Text'))
          .addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: 'https://x.example/1.png' } }, { media: { url: 'attachment://2.png' } })),
      ),
      channel,
    );
    assert.deepEqual(body, {
      content: '',
      embeds: [
        { color: 0x123456, description: '## Title\n-# small\n\nText', thumbnail: { url: 'https://x.example/a.png' }, image: { url: 'https://x.example/1.png' } },
        { color: 0x123456, description: undefined, image: { url: 'attachment://2.png' } },
      ],
    });
    assert.deepEqual(controls, { items: [], numbered: false, legend: null });
  });

  it('names the buttons where they stand and makes links of link buttons', () => {
    const { body, controls } = render(
      v2(
        new ContainerBuilder()
          .addTextDisplayComponents(say('Board'))
          .addActionRowComponents(buttons(button('a', 'Plan ahead', '📅'), button('b', 'Mine', '📋'), link('Wiki [new]', 'https://wiki.example/w/Claws_(Beast)')))
          .addActionRowComponents(buttons(button('c', 'Off').setDisabled(true), button('d', 'Incarnon', `<:forma:${ID}>`))),
      ),
      channel,
    );
    assert.equal(embeds(body)[0]!.description, `Board\n[Wiki new](https://wiki.example/w/Claws_(Beast))\n-# Tap below: 📅 Plan ahead · 📋 Mine\n-# <:forma:${ID}> Incarnon`);
    assert.deepEqual(controls!.items.map((c) => [c.id, c.emoji]), [['a', '📅'], ['b', '📋'], ['d', `forma:${ID}`]]);
    assert.deepEqual(reactionsOf(controls!), ['📅', '📋', `forma:${ID}`]);
  });

  it('gives every button a reaction of its own', () => {
    const { controls } = render(v2(new ContainerBuilder().addTextDisplayComponents(say('x')).addActionRowComponents(buttons(button('1', 'Join'), button('2', 'Join too'), button('3', 'PC', '🎮'), button('4', 'Xbox', '🎮'), button('5', 'Close')))), channel);
    assert.deepEqual(controls!.items.map((c) => c.emoji), ['✅', '1️⃣', '🎮', '2️⃣', '🔒']);
  });

  it('opens a menu of a public card with a reaction', () => {
    const { body, controls } = render(v2(new ContainerBuilder().addTextDisplayComponents(say('Fissures')).addActionRowComponents(menu('m', '🔔 DM me when a fissure opens…', ['Lith', 'Meso'], { max: 2 }))), channel);
    assert.equal(embeds(body)[0]!.description, 'Fissures\n-# Tap below: 🔔 DM me when a fissure opens…');
    const [m] = controls!.items as MenuControl[];
    assert.deepEqual([m!.label, m!.emoji, m!.min, m!.max, m!.options.map((o) => o.value)], ['DM me when a fissure opens…', '🔔', 1, 2, ['lith', 'meso']]);
    assert.deepEqual(menuComponent(m!).options, [{ label: 'Lith', value: 'lith' }, { label: 'Meso', value: 'meso' }]);
  });

  it('writes the menus of a private card out, numbered from one to the end', () => {
    const { body, controls } = render(v2(new ContainerBuilder().addTextDisplayComponents(say('Pick')).addActionRowComponents(menu('a', 'First', ['A', 'B'])).addActionRowComponents(menu('b', 'Second', ['C'])).addActionRowComponents(buttons(button('x', 'Done')))), direct);
    assert.equal(embeds(body)[0]!.description, 'Pick\n\n**First**\n`1` A\n`2` B\n-# Send the number you want or tap it below.\n\n**Second**\n`3` C\n-# Send the number you want or tap it below.\n\n-# Tap below: 4️⃣ Done');
    assert.deepEqual(reactionsOf(controls!), ['4️⃣', '1️⃣', '2️⃣', '3️⃣']);
    assert.deepEqual(numberedOptions(controls!).map((o) => o.option.value), ['a', 'b', 'c']);
    const three = controlFor(controls!, '3️⃣')!;
    assert.deepEqual([three.control.id, three.option!.value], ['b', 'c']);
    assert.equal(controlFor(controls!, '4️⃣')!.control.id, 'x');
    assert.equal(controlFor(controls!, '9️⃣'), null);
  });

  it('shows what is ticked in a list to tick', () => {
    const { body, controls } = render(v2(new ContainerBuilder().addTextDisplayComponents(say('Nova Prime')).addActionRowComponents(menu('w', 'What I have', ['Chassis', 'Systems'], { min: 0, max: 2, ticked: ['Systems'] }))), direct);
    assert.equal(embeds(body)[0]!.description, 'Nova Prime\n\n**What I have**\n`1` ▫️ Chassis\n`2` ✅ Systems\n-# Send a number or tap it below to tick or untick it. Several work too: `1 3`.');
    const [m] = controls!.items as MenuControl[];
    assert.deepEqual(valuesOf(m!, [m!.options[0]!]), ['chassis', 'systems']);
    assert.deepEqual(valuesOf(m!, [m!.options[1]!]), []);
  });

  it('takes no reactions for a list that is too long for them', () => {
    const many = Array.from({ length: 25 }, (_, i) => `Option ${i + 1}`);
    const { body, controls } = render(v2(new ContainerBuilder().addTextDisplayComponents(say('Pick')).addActionRowComponents(menu('a', 'First', many, { max: 25 }))), direct);
    assert.match(String(embeds(body)[0]!.description), /`25` Option 25\n-# Send the numbers you want, like `1 3`\.$/);
    assert.deepEqual(reactionsOf(controls!), []);
    assert.equal(controlFor(controls!, '1️⃣'), null);
  });

  it('stays within the limits of a message', () => {
    const line = 'x'.repeat(99);
    const text = Array.from({ length: 90 }, () => line).join('\n');
    const { body } = render(v2(new ContainerBuilder().addTextDisplayComponents(say(text.slice(0, 4000))), new ContainerBuilder().addTextDisplayComponents(say(text.slice(0, 3900)))), channel);
    assert.ok(embeds(body).every((e) => String(e.description).length <= 4096));
    assert.ok(embeds(body).reduce((n, e) => n + embedLength(e), 0) <= 6000);
    assert.match(String(embeds(body)[0]!.description), /x\n?…$/, 'a text that is too long ends at a line');
  });
});

describe('plain messages', () => {
  const rows = [buttons(button('go', 'Going', '✅'), button('no', "Can't", '❌'), link('Map', 'https://x.example'))].map((r) => r.toJSON()) as unknown as Json[];

  it('puts the legend into the last embed', () => {
    const { body, controls } = render({ embeds: [{ title: 'Event' }], components: rows }, channel);
    assert.deepEqual(embeds(body), [{ title: 'Event', fields: [{ name: 'Open', value: '[Map](https://x.example)', inline: false }, { name: 'Tap a reaction below', value: "✅ Going · ❌ Can't", inline: false }] }]);
    assert.ok(!('components' in body));
    assert.equal(controls!.legend!.at, 'embeds');
  });

  it('puts the legend under a text without embeds', () => {
    const { body } = render({ content: 'Sure?', components: rows }, channel);
    assert.equal(body.content, "Sure?\n[Map](https://x.example)\n-# Tap below: ✅ Going · ❌ Can't");
  });

  it('keeps the legend when only the embeds are changed, and the buttons with it', () => {
    const { controls } = render({ embeds: [{ title: 'Event' }], components: rows }, channel);
    const edit = render({ embeds: [{ title: 'Event', description: 'moved' }] }, channel, controls);
    assert.equal(edit.controls, null, 'the reactions stay as they are');
    assert.equal((embeds(edit.body)[0]!.fields as Json[]).length, 2);
    const gone = render({ embeds: [{ title: 'Event' }], components: [] }, channel, controls);
    assert.deepEqual(gone.controls!.items, []);
    assert.deepEqual(embeds(gone.body), [{ title: 'Event' }]);
    assert.deepEqual(render({ content: 'text only' }, channel, controls).body, { content: 'text only' }, 'an edit of the text leaves the embeds alone');
  });

  it('lists the menus of a private message in columns when there are several', () => {
    const { body, controls } = render({ content: 'Pick', components: [menu('a', 'Prime', ['A', 'B']), menu('b', 'Other', ['C'])].map((r) => r.toJSON()) as unknown as Json[] }, direct);
    assert.deepEqual(embeds(body), [{ description: '-# Send the number you want or tap it below.', fields: [{ name: 'Prime', value: '`1` A\n`2` B', inline: true }, { name: 'Other', value: '`3` C', inline: true }] }]);
    assert.equal(controls!.numbered, true);
  });

  it('writes the stand-in of a custom emoji where Fluxer shows none', () => {
    const text = `<:forma:${ID}> Forma and <a:sparkle:${ID}> nothing`;
    assert.equal(render({ content: text }, direct).body.content, '📐 Forma and nothing');
    assert.equal(render({ content: text }, channel).body.content, text);
    const { controls } = render({ content: 'x', components: [buttons(button('a', 'Forma', `<:forma:${ID}>`), button('b', 'Sparkle', `<a:sparkle:${ID}>`)).toJSON()] as unknown as Json[] }, direct);
    assert.deepEqual(controls!.items.map((c) => c.emoji), ['📐', '1️⃣'], 'and in private only Unicode emojis can be reactions');
  });

  it('sends only what Fluxer knows of a message', () => {
    const { body } = render({ content: 'x', tts: false, nonce: '1', enforce_nonce: true, flags: MessageFlags.Ephemeral | MessageFlags.SuppressEmbeds, sticker_ids: [], poll: undefined, attachments: [{ id: 1 }], message_reference: { message_id: '1' } }, channel);
    assert.deepEqual(body, { content: 'x', tts: false, nonce: '1', flags: MessageFlags.SuppressEmbeds, message_reference: { message_id: '1' } });
  });
});

describe('mentions', () => {
  it('never mixes "parse" with lists', () => {
    assert.equal(allowedMentions(undefined, ''), undefined);
    assert.deepEqual(allowedMentions({ parse: ['users'], replied_user: false }, '<@1>'), { parse: ['users'], replied_user: false });
    assert.deepEqual(allowedMentions({ parse: ['users'], roles: ['5'], replied_user: true }, '<@12> and <@!34>, <@&5>'), { users: ['12', '34'], roles: ['5'], replied_user: true });
  });

  it('pings the author of an answered message only when asked to, which Fluxer does unasked', () => {
    assert.deepEqual(allowedMentions({ parse: [] }, '@everyone'), { parse: [], replied_user: false });
    assert.deepEqual(allowedMentions({ users: ['7', '7'] }, '<@8>'), { users: ['7'], roles: [], replied_user: false });
  });
});

describe('emojis', () => {
  it('are the same with and without the mark that shows them as a picture', () => {
    assert.equal(plainEmoji('1️⃣'), plainEmoji('1⃣'));
    assert.equal(plainEmoji(`forma:${ID}`), ID);
    assert.equal(emojiText(`forma:${ID}`), `<:forma:${ID}>`);
    assert.equal(emojiText(`forma:${ID}`, true), `<a:forma:${ID}>`);
    assert.equal(emojiText('✅'), '✅');
  });
});

describe('an answer to a list', () => {
  const options = (min: number, max: number, names: string[], ticked: string[] = []): Controls =>
    render({ content: 'x', components: [menu('m', 'Pick', names, { min, max, ticked }).toJSON()] as unknown as Json[] }, direct).controls!;
  const picks = (text: string, c: Controls, isReply = false) => {
    const p = readPick(text, c, isReply);
    return p === null ? null : 'problem' in p ? p.problem : p.options.map((o) => o.option.value).join(' ');
  };
  const five = options(1, 5, ['A', 'B', 'C', 'D', 'E']);

  it('reads numbers the ways people write them', () => {
    for (const [text, wanted] of [['1', 'a'], ['#2', 'b'], ['1 3', 'a c'], ['1,3', 'a c'], ['1, 3 and 5', 'a c e'], ['2-4', 'b c d'], ['2 - 4', 'b c d'], ['3 3', 'c'], [' 5 ', 'e']] as const) assert.equal(picks(text, five), wanted, text);
  });

  it('is not one when somebody just talks', () => {
    for (const text of ['hello', '1 of these', 'what is 5?', '', '12:30', '1.5']) assert.equal(picks(text, five), null, text);
    assert.equal(picks('a', five), null, 'a name counts only as a reply to the list');
    assert.equal(picks('B', five, true), 'b');
  });

  it('says what is wrong with a number', () => {
    assert.match(picks('6', five)!, /There is no 6 in the list: it goes from 1 to 5/);
    assert.match(picks('0', five)!, /There is no 0/);
    assert.match(picks('1 2', options(1, 1, ['A', 'B']))!, /Pick one of them/);
    assert.match(picks('1 2 3', options(1, 2, ['A', 'B', 'C']))!, /Pick at most 2/);
    const two = render({ content: 'x', components: [menu('a', 'First', ['A', 'B'], { max: 2 }), menu('b', 'Second', ['C', 'D'], { max: 2 })].map((r) => r.toJSON()) as unknown as Json[] }, direct).controls!;
    assert.match(picks('1 3', two)!, /Pick from one list at a time/);
    assert.equal(picks('3 4', two), 'c d');
  });

  it('unticks everything on "none", where nothing may be ticked', () => {
    assert.equal(picks('none', five), null);
    assert.equal(picks('none', options(0, 2, ['A', 'B'], ['A'])), '');
  });
});
