import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ChannelMove, type OrderedChannel, channelMoves, positionsFor, restoreMoves, rolePositions } from '../../src/fluxer/order.js';

const TEXT = 0;
const VOICE = 2;
const CATEGORY = 4;
const kind = (t: number) => (t === CATEGORY ? 2 : t === VOICE ? 1 : 0);

/** Fluxer's side: applies the moves one after the other to the whole list, with the checks it makes, and numbers it again. */
function apply(channels: OrderedChannel[], moves: ChannelMove[]): OrderedChannel[] {
  const parentOf = (c: OrderedChannel) => c.parent_id ?? null;
  const sorted = (list: OrderedChannel[]): OrderedChannel[] => {
    const by = (a: OrderedChannel, b: OrderedChannel) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id);
    return list
      .filter((c) => parentOf(c) === null)
      .sort(by)
      .flatMap((root) => [root, ...list.filter((c) => parentOf(c) === root.id).sort((a, b) => kind(a.type) - kind(b.type) || by(a, b))]);
  };
  let all = sorted(channels.map((c) => ({ ...c })));
  for (const m of moves) {
    const target = all.find((c) => c.id === m.id)!;
    const block = all.filter((c) => c === target || (target.type === CATEGORY && parentOf(c) === target.id));
    const rest = all.filter((c) => !block.includes(c));
    let at: number;
    if (m.preceding_sibling_id) {
      const before = rest.find((c) => c.id === m.preceding_sibling_id)!;
      assert.ok(before, 'the neighbour exists');
      assert.equal(parentOf(before), m.parent_id, 'PRECEDING_CHANNEL_MUST_SHARE_PARENT');
      at = rest.indexOf(before) + 1;
      if (before.type === CATEGORY) while (rest[at] && parentOf(rest[at]!) === before.id) at++;
    } else at = m.parent_id ? rest.findIndex((c) => c.id === m.parent_id) + 1 : 0;
    target.parent_id = m.parent_id;
    rest.splice(at, 0, ...block);
    if (m.parent_id) {
      const siblings = rest.filter((c) => parentOf(c) === m.parent_id);
      const i = siblings.indexOf(target);
      if (target.type === VOICE) assert.ok(!siblings[i + 1] || siblings[i + 1]!.type === VOICE, 'VOICE_CHANNELS_CANNOT_BE_ABOVE_TEXT_CHANNELS');
      else assert.ok(!siblings[i - 1] || siblings[i - 1]!.type !== VOICE, 'VOICE_CHANNELS_CANNOT_BE_ABOVE_TEXT_CHANNELS');
    }
    all = rest.map((c, i) => ({ ...c, position: i + 1 }));
  }
  return all;
}

const c = (id: number, type: number, position: number, parent: number | null = null): OrderedChannel => ({ id: String(id), type, position, parent_id: parent === null ? null : String(parent) });
const ids = (list: OrderedChannel[]) => list.map((x) => Number(x.id));

describe('the channels of a backup on Fluxer', () => {
  it('a server from Discord: channels without a category stand above them all, in a category the voice channels last', () => {
    // As created: categories first, every new channel last where it belongs. 5 was there before.
    const made = [c(5, TEXT, 1), c(10, CATEGORY, 2), c(20, CATEGORY, 3), c(1, TEXT, 4), c(2, VOICE, 5), c(11, TEXT, 6, 10), c(12, VOICE, 7, 10), c(13, TEXT, 8, 10), c(21, TEXT, 9, 20)];
    const saved = [c(20, CATEGORY, 0), c(10, CATEGORY, 1), c(1, TEXT, 7), c(2, VOICE, 0), c(13, TEXT, 0, 10), c(11, TEXT, 1, 10), c(12, VOICE, 0, 10), c(21, TEXT, 0, 20)];
    const created = new Set(saved.map((x) => x.id));
    assert.deepEqual(ids(apply(made, restoreMoves(made, saved, 'discord', created))), [5, 1, 2, 20, 21, 10, 13, 11, 12]);
  });

  it('what was deleted comes back next to its neighbours, and nothing else moves', () => {
    // 11 (first in its category), 20 (a category in the middle) and 3 (between two categories) were made again, each at the end.
    const now = [c(1, TEXT, 1), c(10, CATEGORY, 2), c(12, TEXT, 4, 10), c(13, VOICE, 6, 10), c(30, CATEGORY, 9), c(31, TEXT, 10, 30), c(11, TEXT, 5, 10), c(20, CATEGORY, 12), c(3, TEXT, 13), c(99, TEXT, 11, 30)];
    const saved = [c(1, TEXT, 1), c(10, CATEGORY, 2), c(11, TEXT, 3, 10), c(12, TEXT, 4, 10), c(13, VOICE, 5, 10), c(3, TEXT, 6), c(20, CATEGORY, 7), c(30, CATEGORY, 9), c(31, TEXT, 10, 30)];
    const moves = restoreMoves(now, saved, 'fluxer', new Set(['11', '20', '3']));
    assert.deepEqual(moves.map((m) => m.id).sort(), ['11', '20', '3'].sort());
    assert.deepEqual(ids(apply(now, moves)), [1, 10, 11, 12, 13, 3, 20, 30, 31, 99]);
    assert.deepEqual(restoreMoves(now, saved, 'fluxer', new Set()), [], 'nothing was made, so nothing moves');
  });

  it('a full reset gives the order of the backup, and what it does not know stays beside its neighbour', () => {
    const now = [c(30, CATEGORY, 1), c(77, TEXT, 2, 30), c(31, TEXT, 3, 30), c(10, CATEGORY, 4), c(12, TEXT, 5, 10), c(88, TEXT, 6, 10), c(11, TEXT, 7, 10), c(1, TEXT, 8)];
    const saved = [c(1, TEXT, 1), c(10, CATEGORY, 2), c(11, TEXT, 3, 10), c(12, TEXT, 4, 10), c(30, CATEGORY, 5), c(31, TEXT, 6, 30)];
    assert.deepEqual(ids(apply(now, restoreMoves(now, saved, 'fluxer', null))), [1, 10, 11, 12, 88, 30, 77, 31]);
  });

  it('always ends in the order of the backup, and never breaks a rule of Fluxer on the way', () => {
    let seed = 3;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 300; round++) {
      const categories = [100, 200, 300].slice(0, 1 + rand(3));
      const saved = [...categories.map((id) => c(id, CATEGORY, rand(40))), ...Array.from({ length: 3 + rand(9) }, (_, i) => c(400 + i, rand(3) ? TEXT : VOICE, rand(40), rand(4) ? categories[rand(categories.length)]! : null))];
      // What Fluxer has: the same channels in any order, some of them just made and so at the end, and some it has beside them.
      const created = new Set(saved.filter(() => rand(2)).map((x) => x.id));
      const extra = Array.from({ length: rand(4) }, (_, i) => c(900 + i, rand(2) ? TEXT : VOICE, rand(40), rand(3) ? categories[rand(categories.length)]! : null));
      const service = rand(2) ? 'discord' : 'fluxer';
      const shown = (list: OrderedChannel[]) => {
        const by = (a: OrderedChannel, b: OrderedChannel) => (service === 'discord' || a.parent_id ? kind(a.type) - kind(b.type) : 0) || a.position! - b.position! || Number(a.id) - Number(b.id);
        return list.filter((x) => !x.parent_id).sort(by).flatMap((root) => [root, ...list.filter((x) => x.parent_id === root.id).sort(by)]);
      };
      const want = shown(saved);
      // The ones that were not made again stand in the backup's order; everything counts from 1.
      const now = [...want.filter((x) => !created.has(x.id)), ...extra, ...want.filter((x) => created.has(x.id))].map((x, i) => ({ ...x, position: i + 1 }));
      const rebuilt = apply(now, restoreMoves(now, saved, service, created));
      assert.deepEqual(ids(rebuilt.filter((x) => Number(x.id) < 900)), ids(want), `round ${round}`);
      const reset = now.map((x) => ({ ...x, position: rand(99) }));
      assert.deepEqual(ids(apply(reset, restoreMoves(reset, saved, service, null)).filter((x) => Number(x.id) < 900)), ids(want), `round ${round}, reset`);
    }
  });
});

describe('moving channels on Fluxer', () => {
  // Fluxer numbers the whole list: two categories with their channels, one channel above them.
  const server = [c(1, TEXT, 1), c(10, CATEGORY, 2), c(11, TEXT, 3, 10), c(12, TEXT, 4, 10), c(13, TEXT, 5, 10), c(14, VOICE, 6, 10), c(20, CATEGORY, 7), c(21, TEXT, 8, 20), c(22, VOICE, 9, 20)];

  it('one moved channel is one move, and an order that already holds is none', () => {
    const down = channelMoves(server, [{ id: '12', position: 0 }, { id: '13', position: 1 }, { id: '11', position: 2 }]);
    assert.deepEqual(down, [{ id: '11', parent_id: '10', preceding_sibling_id: '13' }]);
    assert.deepEqual(ids(apply(server, down)), [1, 10, 12, 13, 11, 14, 20, 21, 22]);
    const up = channelMoves(server, [{ id: '13', position: 0 }, { id: '11', position: 1 }, { id: '12', position: 2 }]);
    assert.deepEqual(up, [{ id: '13', parent_id: '10', preceding_sibling_id: null }]);
    assert.deepEqual(channelMoves(server, [{ id: '11', position: 0 }, { id: '12', position: 1 }, { id: '13', position: 2 }]), []);
  });

  it('categories change places without disturbing what stands beside them', () => {
    const moves = channelMoves(server, [{ id: '20', position: 0 }, { id: '10', position: 1 }]);
    assert.equal(moves.length, 1);
    assert.deepEqual(ids(apply(server, moves)), [1, 20, 21, 22, 10, 11, 12, 13, 14]);
  });

  it('a channel moves into a category, with its permissions when asked, and out of one', () => {
    const into = channelMoves(server, [{ id: '1', parent_id: '20', position: 99, lock_permissions: true }]);
    assert.deepEqual(into, [{ id: '1', parent_id: '20', preceding_sibling_id: '21', lock_permissions: true }]);
    assert.deepEqual(ids(apply(server, into)), [10, 11, 12, 13, 14, 20, 21, 1, 22]);
    const out = channelMoves(server, [{ id: '14', parent_id: null, position: 3 }]);
    assert.deepEqual(ids(apply(server, out)), [1, 14, 10, 11, 12, 13, 20, 21, 22]);
    assert.deepEqual(channelMoves(server, [{ id: '11', parent_id: '10', lock_permissions: true }]), [], 'nothing moves, so nothing is sent');
  });

  it("a whole server's order from a Discord backup, where every kind is numbered on its own", () => {
    // As created: each new channel last in its category, categories last.
    const made = [c(30, CATEGORY, 1), c(40, CATEGORY, 2), c(50, CATEGORY, 3), c(31, VOICE, 4, 30), c(32, TEXT, 5, 30), c(33, TEXT, 6, 30), c(41, TEXT, 7, 40), c(42, VOICE, 8, 40), c(43, VOICE, 9, 40)];
    const backup = [
      { id: '50', position: 0 }, { id: '30', position: 1 }, { id: '40', position: 2 },
      { id: '33', position: 0, parent_id: '30' }, { id: '32', position: 1, parent_id: '30' }, { id: '31', position: 0, parent_id: '30' },
      { id: '41', position: 2, parent_id: '40' }, { id: '43', position: 1, parent_id: '40' }, { id: '42', position: 2, parent_id: '40' },
    ];
    assert.deepEqual(ids(apply(made, channelMoves(made, backup))), [50, 30, 33, 32, 31, 40, 41, 43, 42]);
  });

  it('any new order comes out as asked, and never breaks a rule of Fluxer on the way', () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 300; round++) {
      const categories = [100, 200, 300].slice(0, 1 + rand(3));
      const list = [
        ...categories.map((id) => c(id, CATEGORY, rand(40))),
        ...Array.from({ length: 3 + rand(9) }, (_, i) => c(400 + i, rand(3) ? TEXT : VOICE, rand(40), rand(4) ? categories[rand(categories.length)]! : null)),
      ];
      const start = apply(list, []).map((x, i) => ({ ...x, position: i + 1 }));
      const asked = start.filter(() => rand(2)).map((x) => ({ id: x.id, position: rand(20), ...(x.type !== CATEGORY && rand(2) ? { parent_id: rand(5) ? String(categories[rand(categories.length)]) : null } : {}) }));
      const after = apply(start, channelMoves(start, asked));
      const want = new Map(start.map((x) => [x.id, { ...x, ...asked.find((a) => a.id === x.id) }]));
      assert.deepEqual([...after].sort((a, b) => Number(a.id) - Number(b.id)).map((x) => [x.id, x.parent_id ?? null]), [...want.values()].sort((a, b) => Number(a.id) - Number(b.id)).map((x) => [x.id, x.parent_id ?? null]));
      for (const parent of new Set(asked.map((a) => want.get(a.id)!.parent_id ?? null))) {
        for (const k of [0, 1, 2]) {
          const expected = [...want.values()].filter((x) => (x.parent_id ?? null) === parent && kind(x.type) === k).sort((a, b) => a.position! - b.position! || Number(a.id) - Number(b.id)).map((x) => x.id);
          assert.deepEqual(after.filter((x) => (x.parent_id ?? null) === parent && kind(x.type) === k).map((x) => x.id), expected);
        }
      }
    }
  });

  it('a new channel goes to the index it asks for among the channels of its kind', () => {
    const withNew = [...server, c(99, TEXT, 10, 10)];
    assert.deepEqual(ids(apply(withNew, channelMoves(withNew, positionsFor(withNew, '99', 1)))), [1, 10, 11, 99, 12, 13, 14, 20, 21, 22]);
    const category = [...server, c(98, CATEGORY, 10)];
    assert.deepEqual(ids(apply(category, channelMoves(category, positionsFor(category, '98', 0)))), [1, 98, 10, 11, 12, 13, 14, 20, 21, 22]);
    assert.deepEqual(positionsFor(server, '404', 0), []);
  });
});

describe('ranking roles on Fluxer', () => {
  const GUILD = '1';
  const role = (id: number, position: number) => ({ id: String(id), position });
  // 5 is Ordis's own; 6 and 7 stand above it. 9 is new: Fluxer gives it the lowest number, which 2 has too.
  const roles = [role(1, 0), role(2, 1), role(9, 1), role(3, 2), role(4, 3), role(5, 4), role(6, 5), role(7, 6)];
  const mine = new Set(['5']);
  const order = (list: { id: string }[]) => list.map((r) => Number(r.id));

  it('names every role below its own, never @everyone and none above', () => {
    assert.deepEqual(rolePositions(roles, [], GUILD, mine), [
      { id: '9', position: 1 }, { id: '2', position: 2 }, { id: '3', position: 3 }, { id: '4', position: 4 },
    ]);
  });

  it('one role moves up or down past the one that stands there', () => {
    assert.deepEqual(order(rolePositions(roles, [{ id: '9', position: 3 }], GUILD, mine)), [2, 3, 9, 4]);
    assert.deepEqual(order(rolePositions(roles, [{ id: '4', position: 2 }], GUILD, mine)), [9, 4, 2, 3]);
    assert.deepEqual(order(rolePositions(roles, [{ id: '4', position: 1 }], GUILD, mine)), [4, 9, 2, 3]);
  });

  it("the full list discord.js sends (with @everyone and the roles above) sorts Ordis's part of it", () => {
    const all = [role(1, 0), role(3, 1), role(9, 2), role(2, 3), role(4, 4), role(5, 5), role(6, 6), role(7, 7)];
    assert.deepEqual(order(rolePositions(roles, all, GUILD, mine)), [3, 9, 2, 4]);
  });

  it('an owner may move all of them, a bot without a role none', () => {
    assert.equal(rolePositions(roles, [], GUILD, null).length, 7);
    assert.deepEqual(rolePositions(roles, [], GUILD, new Set()), []);
  });
});
