import { BOUNTY_SYNDICATES } from '../src/discord/embeds.js';
import { type ArbitrationData, ArbitrationSchedule, arbitrationView, parseTiers } from '../src/warframe/arbitrations.js';
import type { WorldState } from '../src/warframe/worldstate.js';

/** The world state and the Arbitration schedule the tests of the boards draw from. */

export const MIN = 60_000;
export const HOUR = 60 * MIN;
/** Monday 2026-11-09 18:10 UTC; the Arbitration schedule below starts at 18:00. */
export const NOW = Date.UTC(2026, 10, 9, 18, 10);
export const T0 = Date.UTC(2026, 10, 9, 18);
export const iso = (ms: number): string => new Date(ms).toISOString();

// --- A busy world state: more of everything than a normal day has, to check the boards stay inside the limits of a message. ---

export const reward = (items: string[], credits = 0, countedItems: { type: string; count: number }[] = []) => ({ items, credits, countedItems });
const FACTIONS = ['Grineer', 'Corpus', 'Infested', 'Corrupted'];
const PLANETS = ['Earth', 'Venus', 'Mercury', 'Mars', 'Phobos', 'Ceres', 'Jupiter', 'Europa', 'Saturn', 'Uranus', 'Neptune', 'Pluto', 'Sedna', 'Eris', 'Void', 'Lua', 'Kuva Fortress', 'Zariman'];
const MISSIONS = ['Capture', 'Extermination', 'Survival', 'Defense', 'Disruption', 'Interception', 'Mobile Defense', 'Spy', 'Rescue', 'Sabotage', 'Excavation', 'Hijack'];
export const node = (i: number) => `Longnamednode${i} (${PLANETS[i % PLANETS.length]})`;

export function busyWorld(now = NOW, opts: { baroHere?: boolean } = {}): WorldState {
  const baroHere = opts.baroHere ?? true;
  return {
    timestamp: iso(now),
    alerts: [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `gift${i}`,
        expiry: iso(now + (i + 1) * 20 * MIN),
        mission: {
          description: `Gift of the Lotus ${i}`,
          type: MISSIONS[i % MISSIONS.length],
          node: node(i),
          faction: FACTIONS[i % 4],
          reward: i % 3 === 0 ? reward([], 0, [{ type: 'Kuva', count: 200_000 }]) : reward([i % 2 ? 'Forma Blueprint' : 'Orokin Catalyst Blueprint'], 15_000),
          minEnemyLevel: 20 + i,
          maxEnemyLevel: 30 + i,
          archwingRequired: i === 4,
          nightmare: i === 5,
        },
      })),
      // An event's endless resource missions: the same placeholder title and reward, folded into one line.
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `ev${i}`,
        expiry: iso(now + (i + 1) * 30 * MIN),
        mission: { description: 'Event Alert Title', type: 'Survival', node: `Eventnode${i} (Eris)`, faction: 'Infested', reward: reward([], 0, [{ type: 'Rotting Tumor', count: 50 }]) },
      })),
    ],
    events: Array.from({ length: 3 }, (_, i) => ({
      id: `e${i}`,
      description: `Operation: Something Big ${i}`,
      node: `Relay ${i}`,
      tooltip: 'A long tooltip that says what to do in this event, with a few more words to make it longer than usual',
      maximumScore: 100,
      currentScore: 40 + i * 10,
      interimSteps: [
        { goal: 50, reward: reward(['Orokin Reactor']) },
        { goal: 90, reward: reward(['Umbra Forma Blueprint']) },
      ],
      rewards: [reward(['Some Sigil', 'Arcane Thing'])],
      expiry: iso(now + 5 * 24 * HOUR),
    })),
    nightwave: {
      season: 14,
      expiry: iso(now + 60 * 24 * HOUR),
      activeChallenges: Array.from({ length: 12 }, (_, i) => ({
        id: `nw${i}`,
        title: `Challenge number ${i}`,
        desc: 'Complete a long description of what the challenge asks you to do in the game',
        reputation: i < 3 ? 1000 : i < 9 ? 4500 : 7000,
        isDaily: i < 3,
        isElite: i >= 9,
        expiry: iso(now + (i < 3 ? 1 : 6) * 24 * HOUR),
      })),
    },
    invasions: Array.from({ length: 16 }, (_, i) => ({
      id: `inv${i}`,
      node: node(i + 3),
      desc: i % 4 === 0 ? 'Infested Outbreak' : 'Grineer Offensive',
      completion: (i * 7) % 100,
      completed: false,
      vsInfestation: i % 4 === 0,
      attacker: { faction: i % 4 === 0 ? 'Infested' : 'Grineer', reward: i % 4 === 0 ? undefined : reward(i % 2 ? ['Wraith Twin Vipers Barrel'] : [], 0, i % 2 ? [] : [{ type: 'Fieldron', count: 3 }]) },
      defender: { faction: 'Corpus', reward: i % 3 ? reward([], 0, [{ type: 'Detonite Injector', count: 3 }]) : reward(['Orokin Catalyst Blueprint']) },
    })),
    voidTrader: {
      id: 'baro1',
      activation: iso(baroHere ? now - HOUR : now + 3 * 24 * HOUR),
      expiry: iso(baroHere ? now + 47 * HOUR : now + 5 * 24 * HOUR),
      location: 'Strata Relay (Earth)',
      inventory: baroHere ? Array.from({ length: 60 }, (_, i) => ({ item: `Primed Very Long Mod Name ${i}`, ducats: 100 + i * 10, credits: 100_000 + i * 10_000 })) : [],
    },
    dailyDeals: [{ id: 'dd1', item: 'Some Prime Weapon', originalPrice: 200, salePrice: 120, discount: 40, total: 200, sold: 50, expiry: iso(now + 10 * HOUR) }],
    vaultTrader: {
      location: "Maroo's Bazaar (Mars)",
      expiry: iso(now + 6 * 24 * HOUR),
      inventory: Array.from({ length: 30 }, (_, i) =>
        i % 2
          ? { item: `T${(i % 4) + 1} Void Projection Nidus Saryn Vault ${String.fromCharCode(65 + (i % 3))} Bronze`, ducats: 0, credits: 150 }
          : { item: `M P V Prime Strun Weapon ${i}`, ducats: 3, credits: 0 },
      ),
    },
    steelPath: {
      activation: iso(now - 24 * HOUR),
      expiry: iso(now + 6 * 24 * HOUR),
      currentReward: { name: 'Umbra Forma Blueprint', cost: 150 },
      rotation: ['Umbra Forma Blueprint', '50,000 Kuva', 'Kitgun Riven Mod', '3x Forma', 'Zaw Riven Mod', '30,000 Endo', 'Rifle Riven Mod', 'Shotgun Riven Mod'].map((name) => ({ name, cost: 75 })),
    },
    sortie: {
      id: 's1',
      boss: 'Vay Hek',
      faction: 'Grineer',
      expiry: iso(now + 5 * HOUR),
      variants: [1, 2, 3].map((i) => ({ missionType: MISSIONS[i], node: node(i), modifier: 'Enemy Elemental Enhancement', modifierDescription: 'Enemies deal extra damage of one element, a long description of the modifier' })),
    },
    archonHunt: {
      id: 'a1',
      boss: 'Archon Amar',
      expiry: iso(now + 6 * 24 * HOUR),
      missions: [
        { type: 'Extermination', node: 'Hydron (Sedna)' },
        { type: 'Survival', node: 'Kappa (Sedna)' },
        { type: 'Assassination', node: 'Merrow (Sedna)' },
      ],
    },
    archimedeas: ['C T_ L A B', 'C T_ H E X'].map((type) => ({
      type,
      expiry: iso(now + 6 * 24 * HOUR),
      missions: Array.from({ length: 3 }, (_, i) => ({
        missionType: MISSIONS[i],
        faction: 'Grineer',
        deviation: { name: 'Fortified Foes' },
        risks: [
          { name: 'Ambush', isHard: false },
          { name: 'Deadly Elite Units', isHard: true },
        ],
      })),
      personalModifiers: [{ name: 'Secondary Wounds' }, { name: 'Untreatable' }],
    })),
    syndicateMissions: BOUNTY_SYNDICATES.map((syndicate) => ({
      syndicate,
      expiry: iso(now + 2 * HOUR),
      jobs: Array.from({ length: 5 }, (_, j) => ({ enemyLevels: [5 + j * 10, 15 + j * 10], standingStages: [500, 500, 500, 1000] })),
    })),
    fissures: Array.from({ length: 60 }, (_, i) => ({
      id: `f${i}`,
      node: node(i),
      missionType: MISSIONS[i % MISSIONS.length],
      enemy: FACTIONS[i % 4],
      tier: ['Lith', 'Meso', 'Neo', 'Axi', 'Requiem', 'Omnia'][i % 6],
      isHard: i % 3 === 1,
      isStorm: i % 3 === 2,
      expiry: iso(now + (i + 1) * 3 * MIN),
    })),
    cetusCycle: { isDay: true, expiry: iso(now + 40 * MIN) },
    vallisCycle: { isWarm: false, expiry: iso(now + 10 * MIN) },
    earthCycle: { isDay: true, expiry: iso(now + 2 * HOUR) },
    cambionCycle: { state: 'fass', expiry: iso(now + 40 * MIN) },
    zarimanCycle: { state: 'corpus', expiry: iso(now + 100 * MIN) },
    duviriCycle: {
      state: 'joy',
      expiry: iso(now + 90 * MIN),
      choices: [
        { category: 'normal', choices: ['Excalibur', 'Trinity', 'Ember', 'Loki', 'Mag'] },
        { category: 'hard', choices: ['Braton', 'Lato', 'Skana', 'Paris', 'Kunai'] },
      ],
    },
    arbitration: { node: 'SolNode000', expired: true, activation: '1970-01-01T00:00:00.000Z', expiry: '1970-01-01T00:00:00.000Z' },
    news: [],
  } as unknown as WorldState;
}

// --- The Arbitration schedule: S, A, B, C and an unranked (F) node in turn, every hour from 18:00 for two weeks. ---

export const NODES = ['SolNode23', 'SolNode195', 'ClanNode0', 'SolNode85', 'SolNode999'];
export const tiers = parseTiers('window.arbyTiers = {\nSolNode23: "S",\nSolNode195: "A",\nClanNode0: "B",\nSolNode85: "C",\n};\n');
const scheduleText = Array.from({ length: 14 * 24 }, (_, i) => `${(T0 + i * HOUR) / 1000},${NODES[i % NODES.length]}`).join('\n');
export const arbyData: ArbitrationData = { schedule: ArbitrationSchedule.parse(scheduleText), tiers, stale: false, fetchedAt: T0 };
export const view = (now: number, ws: WorldState | null = null) => arbitrationView(arbyData, ws, now, { hours: 48, bestDays: 7, bestTier: 'B' });
