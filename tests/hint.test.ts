import { describe, expect, it } from 'vitest';
import { walk, type Cell } from '../src/core/grid';
import { Random } from '../src/core/random';
import { ATTACKS } from '../src/game/attacks';
import { nightfall, run } from '../src/game/battle';
import { distances, goalLamps, isLit, reachable, terrain, unitById, wardOf } from '../src/game/board';
import { crewFor } from '../src/game/campaign';
import { CREW, FOES, WARDS, type CrewKind, type FoeKind } from '../src/game/kinds';
import { ALL_MISSIONS } from '../src/game/missions';
import type { Battle, Command, Event, Unit } from '../src/game/state';
import { atOnce, goodMove } from '../src/game/thinker';
import { hintOf, isDire, isHelp, plight, type Hint, type HintKind } from '../src/hint';
import { leading } from '../src/lead';
import { declare, find, scene } from './helpers';
import { createBattle } from '../src/game/setup';
import { typical } from './typical';

const createBattleOf = (mission: (typeof ALL_MISSIONS)[number], level: 'steady' | 'grim', seed: number): Battle => createBattle(mission, crewFor(typical(mission, level), mission), seed * 7 + 3, level);

const nameOf = ({ side, kind }: Unit): string => (side === 'crew' ? CREW[kind as CrewKind] : FOES[kind as FoeKind]).name;
const hpOf = (b: Battle, id: number): number => unitById(b, id)?.hp ?? b.props.find((prop) => prop.id === id)?.hp ?? 0;

/** All that the rules say of these orders, and of doing nothing. */
const played = (b: Battle, does: readonly Command[]) => {
  let last = b;
  const events: Event[] = [];
  for (const command of does) {
    const step = run(last, command);
    last = step.battle;
    events.push(...step.events);
  }
  const quiet = { battle: last, events: [] as readonly Event[] };
  return { last, events, now: nightfall(b), then: last.result === 'playing' ? nightfall(last) : quiet };
};

/** What is wrong with this hint for this good order, or nothing. Only the rules are asked. */
const untrue = (b: Battle, does: readonly Command[], { kind, text: whole, who }: Hint): string | null => {
  const text = whole.replace(/^\w+ stands in a bad place\. (?!There is time)/, '');
  const { last, events, now, then } = played(b, does);
  const [idle, night] = [now.battle, then.battle];
  const all = [...events, ...then.events];
  const actor = does[0]!.do === 'end' ? undefined : unitById(b, (does[0] as Extract<Command, { do: 'move' }>).id)!;
  if (who !== null && who !== actor?.id) return 'somebody else does it';
  if (who !== null && !text.includes(nameOf(actor!))) return 'does not say who';
  if (whole.includes('in a bad place') && !isDire(actor!.hp, hpOf(idle, who!))) return 'is no bad place';
  if (/will get hurt( too)?\.$/.test(whole) && kind !== 'self' && !(hpOf(night, who!) < actor!.hp)) return 'whoever helps is not hurt';
  const strike = does.at(-1)!;
  const foes = b.units.filter(({ side }) => side === 'foe');
  /** The creatures whose name comes first. There may be several of a kind. */
  const named = foes.filter((foe) => text.startsWith(nameOf(foe)) || text.startsWith(`Only ${nameOf(foe)} `));
  const [subject] = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()].filter((one) => text.startsWith('side' in one ? nameOf(one) : WARDS[wardOf(b)!.kind].name));
  const less = (id: number): boolean => hpOf(night, id) > hpOf(idle, id);
  const happens = (what: (event: Event) => boolean, ids = named): boolean => ids.some(({ id }) => all.some((event) => 'id' in event && event.id === id && what(event)));
  const hurt = (...causes: string[]) => (event: Event): boolean => event.t === 'hurt' && causes.includes(event.cause ?? '');
  const beside = (from: Battle, cells: readonly Cell[]): number => Math.min(...cells.map((cell) => distances(b, actor!, [cell])).flatMap((far) => from.units.filter(({ side }) => side === 'crew').map(({ x, y }) => far[y * b.w + x]!)));
  const chests = (from: Battle) => from.props.filter((prop) => prop.kind === 'crate');
  const checks: Record<HintKind, () => boolean> = {
    end: () => strike.do === 'end' && (!text.startsWith('Nobody is in danger') || b.units.every(({ side, id, hp }) => side === 'foe' || hpOf(idle, id) >= hp)),
    wins: () => last.result === 'won' && text.includes({ attack: 'blow', kindle: 'lamp', move: chests(b).length > chests(last).length ? 'chest' : 'step', pump: 'step', gift: 'step', end: '-' }[strike.do]) && (text.includes('without the dare') === (b.dare?.state === 'open' && last.dare?.state !== 'won')),
    home: () => b.goal.kind === 'exit' && terrain(last, unitById(last, who!)!) === 'exit',
    ward: () => hpOf(idle, wardOf(b)!.id) === 0 && (text.includes('can begin') || hpOf(night, wardOf(b)!.id) > 0),
    falls: () => !unitById(idle, subject!.id) && (text.includes('can begin') ? foes.some(({ id, hp }) => hpOf(last, id) < hp) || happens(({ t }) => t === 'push', foes) : unitById(night, subject!.id) !== undefined) && (!/somebody will fall|Somebody else/.test(text) || b.units.some(({ side, id }) => side === 'crew' && !unitById(night, id))),
    dare: () => b.dare?.state === 'open' && last.result === 'playing' && night.dare?.state !== 'failed',
    goalLamp: () => b.props.some(({ id, lit }) => lit && !idle.props.some((prop) => prop.id === id && prop.lit) && night.props.some((prop) => prop.id === id && prop.lit)),
    chest: () => last.crates > b.crates,
    lamp: () => strike.do === 'kindle', pump: () => strike.do === 'pump',
    health: () => hpOf(last, who!) > actor!.hp,
    hurt: () => hpOf(idle, subject!.id) < hpOf(b, subject!.id) && less(subject!.id),
    toChest: () => beside(last, chests(b)) < beside(b, chests(b)) && (!text.startsWith('One') || chests(b).length === 1) && (!text.includes('nearest') || beside({ ...b, units: [actor!] }, chests(b)) <= beside(b, chests(b))),
    toLamp: () => { const dark = goalLamps(b).filter(({ lit }) => !lit); return beside(last, dark) < beside(b, dark) && (!text.startsWith('One') || dark.length === 1) && (!text.includes('nearest') || beside({ ...b, units: [actor!] }, dark) <= beside(b, dark)); },
    water: () => happens((event) => event.t === 'splash' || (event.t === 'die' && event.drowned)),
    own: () => then.events.some((event, i) => event.t === 'hurt' && event.cause === undefined && named.some(({ id }) => id === event.id) && foes.some(({ id }) => { const by = then.events.slice(0, i).reverse().find(({ t }) => t === 'attack'); return by?.t === 'attack' && by.id === id && id !== event.id; })),
    barrel: () => events.some(({ t }) => t === 'boom') && foes.some(({ id, hp }) => hpOf(last, id) < hp),
    fire: () => happens(hurt('fire')), sharp: () => happens(hurt('spikes')), stuck: () => happens(({ t }) => t === 'stuck'),
    several: () => foes.filter(({ id, hp }) => hpOf(last, id) < hp).length > 1,
    crash: () => happens(hurt('crash')),
    light: () => named.some((foe) => { const later = unitById(last, foe.id); return !isLit(b, foe) && later !== undefined && isLit(last, later); }),
    fells: () => named.some(({ id }) => !unitById(night, id) && unitById(idle, id)) || named.some(({ id }) => !unitById(last, id)),
    reach: () => named.some((foe) => {
      const others = foes.filter((one) => one !== foe);
      return hpOf(last, foe.id) < foe.hp && (text.startsWith('Only') ? others.length === 0 : text.includes('least health') ? others.every(({ hp }) => hp > foe.hp) : text.includes('about to strike') ? now.events.some((event) => event.t === 'attack' && event.id === foe.id) : text.includes('in the light') ? isLit(b, foe) : text.includes('nearest') ? others.every((one) => walk(one, actor!) >= walk(foe, actor!)) : true);
    }),
    keg: () => last.props.filter((prop) => prop.kind === 'barrel').length > b.props.filter((prop) => prop.kind === 'barrel').length,
    help: () => hpOf(last, subject!.id) > hpOf(b, subject!.id) || (unitById(b, subject!.id)?.held?.length ?? 0) > (unitById(last, subject!.id)?.held?.length ?? 0),
    ring: () => then.events.filter(({ t }) => t === 'emerge').length < now.events.filter(({ t }) => t === 'emerge').length,
    sea: () => unitById(last, who!)!.y !== actor!.y,
    self: () => hpOf(idle, who!) < actor!.hp && less(who!),
    leave: () => hpOf(idle, who!) < actor!.hp && hpOf(nightfall(run(b, does.find((command) => command.do === 'move')!).battle).battle, who!) > hpOf(idle, who!),
    stop: () => less(who!) && foes.some((foe) => now.events.some(({ t }, i) => t === 'attack' && (now.events[i] as { id: number }).id === foe.id) && (!unitById(last, foe.id) || JSON.stringify(unitById(last, foe.id)) !== JSON.stringify(foe) || JSON.stringify(unitById(last, who!)) !== JSON.stringify(actor))),
    shield: () => less(who!) && last.props.length > b.props.length,
    path: () => {
      const blown = run(b, does[does.length - 1]!.do === 'move' ? does[0]! : strike).battle;
      const board = does[does.length - 1]!.do === 'move' || does.length === 1 ? blown : last;
      const best = (from: Battle): number => Math.max(...reachable(from, unitById(from, subject!.id)!).filter(({ path }) => path.length > 0).map(({ x, y }) => hpOf(nightfall(run(from, { do: 'move', id: subject!.id, to: { x, y } }).battle).battle, subject!.id)), 0);
      return best(board) > hpOf(idle, subject!.id) && best(board) > best(b);
    },
    exit: () => { const gate = b.terrain.flatMap((ground, i): Cell[] => (ground === 'exit' ? [{ x: i % b.w, y: Math.floor(i / b.w) }] : [])); return beside({ ...last, units: [unitById(last, who!)!] }, gate) < beside({ ...b, units: [actor!] }, gate); },
    closer: () => { const least = (from: Cell): number => Math.min(...foes.map((foe) => walk(foe, from))); return least(actor!) > 2 && least(unitById(last, who!)!) < least(actor!); },
    place: () => unitById(last, who!) !== undefined,
  };
  return checks[kind]() ? null : 'not true';
};

/** It gives away neither the attack nor a number, and it points at nothing but who and what it is about. */
const tells = ({ kind, text, lit, who }: Hint, b: Battle): string | null => {
  if (kind === 'end') return lit.length === 0 ? null : 'lights up something';
  const [attack] = Object.values(ATTACKS).filter(({ name }) => new RegExp(`\\b${name}\\b`, 'i').test(text));
  if (attack) return `names ${attack.name}`;
  if (/\d|−|undefined|\{/.test(text)) return 'has a number';
  if ((text.match(/[.?](?= |$)/g) ?? []).length > 3) return 'is too long';
  if (who !== null && !lit.some(({ x, y }) => x === unitById(b, who)!.x && y === unitById(b, who)!.y)) return 'does not light up who';
  // An empty cell would be where to go.
  const empty = lit.find((cell) => ![...b.units, ...b.props, ...b.marks].some((one) => one.x === cell.x && one.y === cell.y) && terrain(b, cell) !== 'exit');
  return empty ? 'lights up an empty cell' : null;
};

/** Whoever is named as in danger is the worst off of those whom one good order helps, and nobody is named for anything else who is in danger themselves, unless that is said. */
const careless = (b: Battle, does: readonly Command[], { kind, text, who, hurts }: Hint): string | null => {
  const ours = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()];
  const notes: { does: readonly Command[]; score: number; id: number; left: number[] }[] = [];
  atOnce(goodMove(b, undefined, ({ does: some, score, id }, night) => notes.push({ does: some, score, id, left: ours.map((one) => hpOf(night, one.id)) })));
  const [idle, ...all] = notes;
  if (!idle || kind === 'wins' || kind === 'home') return null;
  const at = (id: number): number => ours.findIndex((one) => one.id === id);
  const bad = (i: number, left: readonly number[]): boolean => isDire(ours[i]!.hp, left[i]!);
  const walks = (some: readonly Command[]): boolean => some.some((command) => command.do === 'move');
  if (hurts !== undefined && kind !== 'ward') {
    const sad = (i: number): number => plight(ours[i]!.hp, idle.left[i]!);
    const good = all.filter((one) => one.score > idle.score && ours.every((_, i) => !bad(i, one.left) || one.left[i]! >= idle.left[i]!) && !(walks(one.does) && bad(at(one.id), one.left)));
    if (ours.some((one, i) => sad(i) > sad(at(hurts)) && good.some(({ left }) => isHelp(one.hp, idle.left[i]!, left[i]!)))) return 'is not about the worst off';
  }
  if (who === null) return null;
  const done = all.find((one) => JSON.stringify(one.does) === JSON.stringify(does));
  if (bad(at(who), idle.left) && hurts !== who && !text.includes('too.') && !text.includes('but will get hurt')) return 'does not say that they are in danger';
  return done && walks(does) && bad(at(who), done.left) && !['self', 'ward', 'falls'].includes(kind) ? 'sends somebody into harm' : null;
};

describe('what the light bulb says', () => {
  it('is true on many boards of all missions, and gives no attack, no cell and no number away', () => {
    const wrong: string[] = [];
    const kinds = new Map<HintKind, number>();
    let boards = 0;
    for (const [m, mission] of ALL_MISSIONS.entries()) {
      for (const level of ['steady', 'grim'] as const) {
        const random = new Random(m * 31 + level.length);
        let b = createBattleOf(mission, level, m);
        for (let n = 0; n < 9 && b.result === 'playing'; n++) {
          const before = JSON.stringify(b);
          const does = atOnce(leading(b))?.does ?? [{ do: 'end' } as const];
          const hint = hintOf(b, does);
          boards++;
          kinds.set(hint.kind, (kinds.get(hint.kind) ?? 0) + 1);
          const fault = untrue(b, does, hint) ?? careless(b, does, hint) ?? tells(hint, b) ?? (JSON.stringify(b) === before ? null : 'changes the board') ?? (JSON.stringify(hintOf(b, does)) === JSON.stringify(hint) ? null : 'is another one the next time');
          if (fault) wrong.push(`${mission.id} ${level} turn ${b.turn}: ${hint.kind} "${hint.text}" ${fault}: ${JSON.stringify(does)}`);
          // Sometimes somebody walks anywhere, so that people get into trouble.
          const free = b.units.filter(({ side, moved }) => side === 'crew' && !moved);
          const cells = free[0] && random.int(0, 2) === 0 ? reachable(b, free[0]).filter(({ path }) => path.length > 0) : [];
          b = run(b, cells.length > 0 ? { do: 'move', id: free[0]!.id, to: (({ x, y }) => ({ x, y }))(random.pick(cells)) } : random.int(0, 3) === 0 ? { do: 'end' } : does[0]!).battle;
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(boards).toBeGreaterThan(300);
    expect(kinds.size).toBeGreaterThan(14);
  }, 180_000);

  const said = (b: Battle): Hint => hintOf(b, atOnce(leading(b))?.does ?? [{ do: 'end' }]);

  it('puts whoever falls first, and lights up the two whom it is about', () => {
    const b = declare(scene(['M....', '.s...', 'J...H']), 'shuck', 'pinch', { dir: 2 });
    Object.assign(find(b, 'juno'), { x: 1, y: 2, hp: 1, moved: true, acted: true });
    find(b, 'shuck').hp = 1;
    Object.assign(find(b, 'hessel'), { moved: true, acted: true });
    expect(said(b)).toMatchObject({ kind: 'falls', text: 'Juno will fall if nothing is done. Mara can prevent it.', who: find(b, 'mara').id, lit: [{ x: 0, y: 0, size: 1 }, { x: 1, y: 2, size: 1 }] });
  });

  it('asks who it is when one blow wins, and lights up only the creature', () => {
    const b = scene(['M...', '.s..'], { goal: { kind: 'clear' } });
    find(b, 'shuck').hp = 1;
    b.waves = {};
    expect(said(b)).toEqual({ kind: 'wins', text: 'One blow wins this mission. Who strikes it?', who: null, lit: [{ x: 1, y: 1, size: 1 }] });
  });

  it('says that the turn can end where nobody is in danger, and that there is no way out where there is none', () => {
    const b = scene(['M....', '.....', '....s']);
    expect(hintOf(b, [{ do: 'end' }])).toEqual({ kind: 'end', text: 'Nobody is in danger here. You can end the turn.', who: null, lit: [] });
    Object.assign(declare(b, 'shuck', 'pinch', { dir: 3 }).units.find(({ kind }) => kind === 'mara')!, { x: 3, y: 2, hp: 1 });
    expect(hintOf(b, [{ do: 'end' }]).text).toBe('I see no way out. This turn will be the end of: Mara.');
  });
});

describe('the danger comes first', () => {
  const idea = (b: Battle) => atOnce(leading(b));
  const said = (b: Battle): Hint => hintOf(b, idea(b)?.does ?? [{ do: 'end' }]);
  const done = { moved: true, acted: true };

  it('names the worst off of two whom somebody can help', () => {
    // Both are struck. Rook loses little of a lot, Juno half of what is left.
    const b = scene(['.R.s..', '......', '.J.s..', '......', 'M.....'], { goal: { kind: 'survive', turns: 9 } });
    b.units = b.units.filter(({ kind }) => ['rook', 'juno', 'mara', 'shuck'].includes(kind));
    const [one, two] = b.units.filter(({ kind }) => kind === 'shuck') as [Unit, Unit];
    Object.assign(one, { x: 2, y: 0, intents: [{ attack: 'pinch', aim: { dir: 3 } }] });
    Object.assign(two, { x: 2, y: 2, intents: [{ attack: 'pinch', aim: { dir: 3 } }] });
    Object.assign(find(b, 'juno'), { hp: 4, ...done });
    Object.assign(find(b, 'rook'), { hp: 10, maxHp: 10, ...done });
    Object.assign(find(b, 'mara'), { attacks: ['hook'] });
    expect(said(b)).toMatchObject({ kind: 'hurt', text: 'Juno will get hurt if nothing is done. Mara can help.', hurts: find(b, 'juno').id });
  });

  /** Mara alone with a Shuck that is about to strike her from below, and three health left. */
  const alone = (map: string[], goal: Battle['goal'] = { kind: 'survive', turns: 9 }): { b: Battle; id: number } => {
    const b = scene(map, { goal });
    b.units = b.units.filter(({ side, kind }) => side === 'foe' || kind === 'mara');
    declare(b, 'shuck', 'pinch', { dir: 0 });
    Object.assign(find(b, 'mara'), { hp: 4, attacks: ['hook'] });
    return { b, id: find(b, 'mara').id };
  };

  it('says that somebody stands in a bad place before it speaks of a lamp', () => {
    const { b, id } = alone(['l....', '.....', '..M..', '..s..', 'l....'], { kind: 'lamps' });
    const lamp = b.props.find(({ kind, y }) => kind === 'lamp' && y === 0)!.id;
    // The lamp can be lit from a safe cell, so both can be had. Where the danger stays, it is said all the same.
    expect(hintOf(b, [{ do: 'move', id, to: { x: 1, y: 0 } }, { do: 'kindle', id, lamp }]).text).toBe('Mara stands in a bad place. There is time to walk away and light that lamp.');
    const there = { ...b, units: b.units.map((one) => ({ ...one, x: one.x - 1, y: one.y - 2 })) };
    Object.assign(there.units.find((one) => one.id === id)!, { x: 1, y: 0 });
    Object.assign(there.units.find(({ side }) => side === 'foe')!, { x: 1, y: 1 });
    expect(hintOf(there, [{ do: 'kindle', id, lamp }]).text).toMatch(/^Mara stands in a bad place\. That lamp is still dark/);
    expect(said(b)).toMatchObject({ hurts: id });
  });

  it('names what can be done about it: to walk away, to stop the creature, to make a way out first', () => {
    const { b, id } = alone(['.....', '.....', '..M..', '..s..']);
    expect(hintOf(b, [{ do: 'move', id, to: { x: 2, y: 1 } }]).text).toBe('Mara will get hurt here, but can still walk away.');
    find(b, 'shuck').hp = 1;
    b.units.push({ ...find(b, 'shuck'), id: 90, x: 4, y: 0, intents: [] });
    expect(hintOf(b, [{ do: 'attack', id, attack: 'hook', at: { x: 2, y: 3 } }])).toMatchObject({ kind: 'stop', text: 'Mara will get hurt here. That creature can be stopped.', foe: 'shuck', lit: [{ x: 2, y: 2 }, { x: 2, y: 3 }] });
    // A dead end, with one of them in its mouth and another that strikes from afar.
    const shut = alone(['#####', '#Ms..', '#####']);
    declare(shut.b, 'shuck', 'pinch', { dir: 3 });
    find(shut.b, 'shuck').hp = 1;
    shut.b.units.push({ ...scene(['a']).units.find(({ side }) => side === 'foe')!, id: 91, x: 4, y: 1, intents: [] });
    const blow = { do: 'attack', id: shut.id, attack: 'hook', at: { x: 2, y: 1 } } as const;
    expect(hintOf(shut.b, [blow, { do: 'move', id: shut.id, to: { x: 2, y: 1 } }]).text).toBe('Mara will get hurt here. A way out has to be made first.');
  });

  it('says how somebody brings light, and why this creature is struck', () => {
    const b = scene(['.......', '.......', '.......', 'J.....s', '.......', '.......', 'M......'], { goal: { kind: 'survive', turns: 9 } });
    b.units = b.units.filter(({ kind }) => ['juno', 'mara', 'shuck'].includes(kind));
    const juno = find(b, 'juno').id;
    expect(hintOf(b, [{ do: 'move', id: juno, to: { x: 2, y: 3 } }, { do: 'attack', id: juno, attack: 'flare', at: { x: 5, y: 3 } }]).text).toBe('Shuck stands in the dark, where blows count half. Let Juno throw some light there.');
    const near = alone(['.....', '..M..', '..s..', '.....', '.....']);
    near.b.units.find(({ kind }) => kind === 'shuck')!.intents = [];
    find(near.b, 'shuck').hp = 9;
    expect(hintOf(near.b, [{ do: 'attack', id: near.id, attack: 'hook', at: { x: 2, y: 2 } }])).toMatchObject({ kind: 'reach', text: 'Only Shuck is here right now. Let Mara strike.', foe: 'shuck' });
  });

  it('speaks of the place that the goal speaks of', () => {
    const { b, id } = alone(['..E..', '.....', '.....', '.....', '..M..', '....s'], { kind: 'exit' });
    find(b, 'shuck').intents = [];
    b.terrain[2] = 'exit';
    b.units.push({ ...find(b, 'mara'), id: 90, kind: 'rook', x: 0, y: 5 });
    const does = [{ do: 'move', id, to: { x: 2, y: 2 } }] as const;
    expect(hintOf(b, does, 'gate').text).toBe('Getting to the gate is what counts now. Let Mara go on.');
    expect(hintOf(b, does).text).toBe('The way out is what counts now. Let Mara go on.');
  });

  it('means a walk where it speaks of one: what Calm shows begins with it', () => {
    const wrong: string[] = [];
    let walks = 0;
    for (const mission of ALL_MISSIONS.slice(0, 12)) for (let seed = 1; seed < 4; seed++) {
      let b = createBattleOf(mission, 'steady', seed);
      for (let n = 0; n < 12 && b.result === 'playing'; n++) {
        const does = idea(b)?.does ?? [{ do: 'end' } as const];
        const { kind, text } = hintOf(b, does);
        const move = does.find((command) => command.do === 'move');
        if (kind === 'chest' && move) {
          walks++;
          // A blow comes before it only where there is no way without one.
          if (does[0]!.do !== 'move' && run(b, move).battle.crates > b.crates) wrong.push(`${mission.id} ${seed}: ${text} ${JSON.stringify(does)}`);
        }
        b = run(b, does[0]!).battle;
      }
    }
    expect(wrong).toEqual([]);
    expect(walks).toBeGreaterThan(5);
  }, 120_000);
});
