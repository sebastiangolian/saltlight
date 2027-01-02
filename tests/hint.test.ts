import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { walk, type Cell } from '../src/core/grid';
import { Random } from '../src/core/random';
import { ATTACKS } from '../src/game/attacks';
import { dusk, nightfall, run } from '../src/game/battle';
import { distances, goalLamps, isLit, reachable, terrain, unitById, wardOf } from '../src/game/board';
import { meaning } from '../src/game/advice';
import { crewFor } from '../src/game/campaign';
import { CREW, FOES, WARDS, type CrewKind, type FoeKind } from '../src/game/kinds';
import { ALL_MISSIONS } from '../src/game/missions';
import type { Battle, Command, Event, Unit } from '../src/game/state';
import { atOnce, goodMove } from '../src/game/thinker';
import { hintOf, isDire, isHelp, plight, telling, type Hint, type HintKind } from '../src/hint';
import { howOf } from '../src/how';
import { hintFor, leading, type Lead } from '../src/lead';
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

/** Can these people, in any order, still keep somebody alive, or whole, in this turn? */
const canSave = (b: Battle, id: number, others: readonly number[]): boolean => {
  if (b.result !== 'playing') return b.result === 'won';
  if (hpOf(dusk(b), id) > 0) return true;
  const orders: { id: number; after: Battle; score: number }[] = [];
  if (others.length > 0) atOnce(goodMove(b, undefined, (choice) => orders.push(choice)));
  const best = orders.filter((one) => others.includes(one.id)).sort((one, two) => two.score - one.score);
  return best.some(({ after }) => after.result === 'won' || (after.result === 'playing' && hpOf(dusk(after), id) > 0)) || (others.length > 1 && best.slice(0, 15).some((one) => canSave(one.after, id, others.filter((other) => other !== one.id))));
};

/** Can these people, each with one order, keep all of those alive in this turn? */
const canSaveAll = (b: Battle, ids: readonly number[], [who, ...others]: readonly number[]): boolean => {
  if (b.result !== 'playing') return b.result === 'won';
  if (who === undefined) return ids.every((id) => hpOf(dusk(b), id) > 0);
  const orders: Battle[] = [];
  atOnce(goodMove(b, undefined, ({ id, after }) => { if (id === who) orders.push(after); }));
  return orders.some((after) => canSaveAll(after, ids, others));
};

/** What is wrong with this hint for this good order, or nothing. Only the rules are asked. */
const untrue = (b: Battle, does: readonly Command[], { kind, text: all1, who }: Hint, { with: others = [], rest: savers = [] }: Partial<Lead> = {}): string | null => {
  const warned = /^(.+?) will (?:fall|break) this turn\. /.exec(all1);
  if (warned) {
    const ours = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()].find((one) => ('side' in one ? nameOf(one) : WARDS[wardOf(b)!.kind].name) === warned[1])!;
    const { now, then } = played(b, does);
    if (hpOf(now.battle, ours.id) > 0 || hpOf(then.battle, ours.id) > 0) return 'does not fall this turn';
    const people = b.units.filter(({ side }) => side === 'crew');
    let can = false;
    atOnce(goodMove(b, undefined, ({ id }, night) => { can ||= id >= 0 && night.result !== 'lost' && hpOf(night, ours.id) > 0 && people.every((one) => hpOf(night, one.id) > 0 || hpOf(now.battle, one.id) <= 0); }));
    if (can) return 'could be saved';
  }
  const whole = all1.replace(warned?.[0] ?? '', '');
  const text = whole.replace(/^\w+ stands in a bad place\. (?!There is time)/, '');
  const { last, events, now, then } = played(b, does);
  const [idle, night] = [now.battle, then.battle];
  const all = [...events, ...then.events];
  const actor = does[0]!.do === 'end' ? undefined : unitById(b, (does[0] as Extract<Command, { do: 'move' }>).id)!;
  if (who !== null && who !== actor?.id) return 'somebody else does it';
  if (who !== null && !text.includes(nameOf(actor!)) && !text.includes('Each of them')) return 'does not say who';
  if (whole.includes('in a bad place') && !isDire(actor!.hp, hpOf(idle, who!))) return 'is no bad place';
  if (/(?<!somebody else )will get hurt( too)?\.$/.test(whole) && kind !== 'self' && !(hpOf(night, who!) < actor!.hp)) return 'whoever helps is not hurt';
  const strike = does.at(-1)!;
  const foes = b.units.filter(({ side }) => side === 'foe');
  /** The creatures whose name comes first. There may be several of a kind. */
  const named = foes.filter((foe) => text.startsWith(nameOf(foe)) || text.startsWith(`Only ${nameOf(foe)} `));
  const [subject] = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()].filter((one) => text.startsWith('side' in one ? nameOf(one) : WARDS[wardOf(b)!.kind].name));
  /** Where several fall, all of them are named, and who can save whom holds also when all of that is done one after the other. */
  const several = /^(.+?) will fall if nothing is done\. (.*)$/.exec(text);
  const people = b.units.filter(({ side }) => side === 'crew');
  const fallers = people.filter(({ id }) => !unitById(idle, id));
  if (several && / and |^All of you/.test(several[1]!)) {
    const [, called, rest] = several as unknown as [string, string, string];
    const names = called === 'All of you' && fallers.length > 2 && fallers.length === people.length ? fallers.map(nameOf).join(' and ') : called;
    const saved = fallers.filter(({ id }) => unitById(night, id));
    if (fallers.length < 2 || fallers.some((one) => !names.includes(nameOf(one))) || names.split(/, | and /).length !== fallers.length) return 'does not name all who fall';
    if (saved.length === 0) return 'saves nobody';
    if (rest.includes('can prevent it') !== (saved.length === fallers.length)) return 'does not say that it does not save all';
    const says = (one: Unit): boolean => rest.startsWith('Each of them') || new RegExp(`${nameOf(one)}[^.]* can still get out`).test(rest) || new RegExp(`can (save|help) [^.]*${nameOf(one)}`).test(rest);
    if (saved.length < fallers.length && saved.some((one) => !says(one))) return 'does not say whom it saves';
    const helpers = savers.map(({ who: one }) => one);
    // More than four sentences nobody reads.
    if ((text.match(/\.(?= |$)/g) ?? []).length < 4 && fallers.some((one) => !saved.includes(one) && says(one) !== (savers.some(({ whom }) => whom === one.id)))) return 'says something else of whoever is left';
    if (savers.length > 0 && !canSaveAll(last, fallers.filter((one) => saved.includes(one) || says(one)).map(({ id }) => id), helpers)) return 'promises too much';
    if (!/somebody (else )?will|will get hurt/.test(rest) && people.some(({ id }) => hpOf(night, id) < hpOf(idle, id))) return 'does not say that somebody else pays';
    return null;
  }
  if (kind === 'falls' && fallers.length > 1 && (unitById(night, subject!.id) || fallers.some(({ id }) => unitById(night, id)))) return 'passes over somebody who falls as well';
  const less = (id: number): boolean => hpOf(night, id) > hpOf(idle, id);
  const happens = (what: (event: Event) => boolean, ids = named): boolean => ids.some(({ id }) => all.some((event) => 'id' in event && event.id === id && what(event)));
  const hurt = (...causes: string[]) => (event: Event): boolean => event.t === 'hurt' && causes.includes(event.cause ?? '');
  const beside = (from: Battle, cells: readonly Cell[]): number => Math.min(...cells.map((cell) => distances(b, actor!, [cell])).flatMap((far) => from.units.filter(({ side }) => side === 'crew').map(({ x, y }) => far[y * b.w + x]!)));
  const chests = (from: Battle) => from.props.filter((prop) => prop.kind === 'crate');
  const checks: Record<HintKind, () => boolean> = {
    end: () => strike.do === 'end' && (!text.startsWith('Nobody is in danger') || b.units.every(({ side, id, hp }) => side === 'foe' || hpOf(idle, id) >= hp)),
    wins: () => last.result === 'won' && text.includes({ attack: 'blow', kindle: 'lamp', move: chests(b).length > chests(last).length ? 'chest' : 'step', pump: 'step', gift: 'step', end: '-' }[strike.do]) && (text.includes('without the dare') === (b.dare?.state === 'open' && last.dare?.state !== 'won')),
    home: () => b.goal.kind === 'exit' && terrain(last, unitById(last, who!)!) === 'exit',
    ward: () => hpOf(idle, wardOf(b)!.id) === 0 && (text.includes('Together') ? hpOf(night, wardOf(b)!.id) <= 0 && canSave(last, wardOf(b)!.id, others) : hpOf(night, wardOf(b)!.id) > 0),
    falls: () => !unitById(idle, subject!.id) && (text.includes('Together') ? !unitById(night, subject!.id) && canSave(last, subject!.id, others) : unitById(night, subject!.id) !== undefined) && (!/somebody will fall|Somebody else/.test(text) || b.units.some(({ side, id }) => side === 'crew' && !unitById(night, id))),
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
    stop: () => less(who!) && foes.some((foe) => now.events.some(({ t }, i) => t === 'attack' && (now.events[i] as { id: number }).id === foe.id) && (!unitById(last, foe.id) || JSON.stringify(unitById(last, foe.id)) !== JSON.stringify(foe))),
    shield: () => less(who!) && last.props.length > b.props.length,
    path: () => {
      const blown = run(b, does[does.length - 1]!.do === 'move' ? does[0]! : strike).battle;
      const board = does[does.length - 1]!.do === 'move' || does.length === 1 ? blown : last;
      const best = (from: Battle): number => Math.max(...reachable(from, unitById(from, subject!.id)!).filter(({ path }) => path.length > 0).map(({ x, y }) => hpOf(nightfall(run(from, { do: 'move', id: subject!.id, to: { x, y } }).battle).battle, subject!.id)), 0);
      return best(board) > hpOf(idle, subject!.id) && best(board) > best(b);
    },
    exit: () => { const gate = b.terrain.flatMap((ground, i): Cell[] => (ground === 'exit' ? [{ x: i % b.w, y: Math.floor(i / b.w) }] : [])); return beside({ ...last, units: [unitById(last, who!)!] }, gate) < beside({ ...b, units: [actor!] }, gate); },
    closer: () => strike.do === 'move' && named.some((foe) => walk(foe, unitById(last, who!)!) < walk(foe, actor!)),
    place: () => unitById(last, who!) !== undefined,
  };
  // Nothing is said of a creature that will be gone by itself.
  if (named.length > 0 && !['wins', 'hurt', 'falls', 'ward', 'leave', 'self', 'stop', 'goalLamp', 'own'].includes(kind) && named.every(({ id }) => !unitById(idle, id))) return 'is about somebody who falls anyway';
  // Whoever pays for it is not passed over.
  if (['falls', 'ward', 'hurt'].includes(kind) && !text.includes('Together') && !/hurt(?! if)|will fall\.|will fall then/.test(text) && b.units.some(({ side, id }) => side === 'crew' && id !== subject!.id && hpOf(night, id) < hpOf(idle, id) && id !== who)) return 'does not say that somebody else pays';
  return checks[kind]() ? null : 'not true';
};

/** What is wrong with the second step of a hint, or nothing. */
const unhelpful = (b: Battle, does: readonly Command[], { text, lit }: Pick<Hint, 'text' | 'lit'>): string | null => {
  const { last, now, then } = played(b, does);
  const foes = b.units.filter(({ side }) => side === 'foe');
  const shown = foes.filter((foe) => lit.some((cell) => cell.x === foe.x && cell.y === foe.y));
  const blow = does.find(({ do: what }) => what === 'attack');
  const hit = foes.filter(({ id, hp }) => hpOf(last, id) < hp);
  const moves = ({ id, x, y }: Unit): boolean => { const later = unitById(last, id); return !later || later.x !== x || later.y !== y; };
  const says: readonly (readonly [RegExp, () => boolean])[] = [
    [/before it strikes/, () => shown.some(({ id }) => !unitById(last, id))],
    [/(pushed|dragged|moved)/, () => shown.some(moves)],
    [/health back/, () => b.units.some(({ side, id, hp }) => side === 'crew' && hpOf(last, id) > hp)],
    [/taken out of there/, () => b.units.some((one) => one.side === 'crew' && moves(one))],
    [/put something down/, () => last.props.length > b.props.length],
    [/without a step|close enough already/, () => does[0] === blow],
    [/^(First a few steps|Somebody has to walk)/, () => does[0]!.do === 'move' && blow !== undefined],
    [/a blow first/, () => does[0] === blow && does.length === 2],
    [/time for a blow from/, () => does[0]!.do === 'move' && blow !== undefined],
    [/nobody aims at/, () => hpOf(then.battle, (does[0] as { id: number }).id) >= hpOf(b, (does[0] as { id: number }).id)],
    [/does the rest/, () => shown.some(({ id }) => unitById(last, id) && !unitById(then.battle, id) && unitById(now.battle, id))],
    [/in one line/, () => hit.every((one) => hit.every((two) => one.size > 1 || two.size > 1 || one.x === two.x || one.y === two.y))],
    [/has to be cleared|shuts the way/, () => foes.some(moves)],
    [/way of the blow/, () => does.some(({ do: what }) => what === 'move')],
    [/Better from afar/, () => b.props.filter(({ kind }) => kind === 'barrel').length > last.props.filter(({ kind }) => kind === 'barrel').length],
  ];
  const wrong = says.find(([words, check]) => words.test(text) && !check());
  return wrong ? `not true: ${wrong[0]}` : null;
};

/** It gives away neither the attack nor a number, and it points at nothing but who and what it is about. */
const tells = ({ kind, text, lit, who }: Hint, b: Battle): string | null => {
  if (kind === 'end') return lit.length === 0 ? null : 'lights up something';
  const [attack] = Object.values(ATTACKS).filter(({ name }) => new RegExp(`\\b${name}\\b`, 'i').test(text));
  if (attack) return `names ${attack.name}`;
  if (/\d|−|undefined|\{/.test(text)) return 'has a number';
  if ((text.match(/[.?](?= |$)/g) ?? []).length > 4) return 'is too long';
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
  // Somebody can be saved, and nothing is said about it.
  if (hurts === undefined && ours.some((_, i) => idle.left[i]! <= 0 && all.some((one) => one.score > idle.score && one.left[i]! > 0 && ours.every((_, j) => !bad(j, one.left) || one.left[j]! >= idle.left[j]!) && !(walks(one.does) && bad(at(one.id), one.left))))) return 'passes over somebody who can be saved';
  if (who === null || new RegExp(`^${nameOf(unitById(b, who)!)} will fall this turn`).test(text)) return null;
  const done = all.find((one) => JSON.stringify(one.does) === JSON.stringify(does));
  if (bad(at(who), idle.left) && hurts !== who && !text.includes('too.') && !/but (somebody else )?will get hurt/.test(text) && !new RegExp(`${nameOf(unitById(b, who)!)} (stands in a bad place|will get hurt (here|then))|Together|^[^.]*${nameOf(unitById(b, who)!)}[^.]* will fall if|^All of you will fall`).test(text)) return 'does not say that they are in danger';
  return done && walks(does) && bad(at(who), done.left) && !['self', 'ward', 'falls'].includes(kind) ? 'sends somebody into harm' : null;
};

describe('what the light bulb says', () => {
  it('is true on many boards of all missions, and gives no attack, no cell and no number away', () => {
    const wrong: string[] = [];
    const kinds = new Map<HintKind, number>();
    const ways = new Set<string>();
    let boards = 0;
    for (const [m, mission] of ALL_MISSIONS.entries()) {
      for (const level of ['steady', 'grim'] as const) {
        const random = new Random(m * 31 + level.length);
        let b = createBattleOf(mission, level, m);
        for (let n = 0; n < 9 && b.result === 'playing'; n++) {
          const before = JSON.stringify(b);
          const lead: Lead = atOnce(leading(b)) ?? { id: -1, does: [{ do: 'end' }] };
          const { does } = lead;
          const hint = hintFor(b, lead);
          const how = howOf(b, does, hint);
          if (how) ways.add(how.text.replace(/^(Mara|Rook|Juno|Hessel|Edda|Tam) /, ''));
          boards++;
          kinds.set(hint.kind, (kinds.get(hint.kind) ?? 0) + 1);
          const fault = untrue(b, does, hint, lead) ?? (how && (unhelpful(b, does, how) ?? tells({ ...hint, ...how }, b) ?? (how.text === hint.text ? 'is the same again' : null))) ?? careless(b, does, hint) ?? tells(hint, b) ?? (JSON.stringify(b) === before ? null : 'changes the board') ?? (JSON.stringify(hintFor(b, lead)) === JSON.stringify(hint) ? null : 'is another one the next time');
          if (fault) wrong.push(`${mission.id} ${level} turn ${b.turn}: ${hint.kind} "${hint.text}" "${how?.text ?? ''}" ${fault}: ${JSON.stringify(does)}`);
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
    expect(ways.size).toBeGreaterThan(12);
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

describe('what whoever follows it can rely on', () => {
  const done = { moved: true, acted: true };
  const led = (b: Battle): { lead: Lead; hint: Hint; how: string | null } => {
    const lead: Lead = atOnce(leading(b, undefined, b.shown?.told)) ?? { id: -1, does: [{ do: 'end' }] };
    const hint = hintFor(b, lead);
    return { lead, hint, how: howOf(b, lead.does, hint)?.text ?? null };
  };
  const only = (b: Battle, ...kinds: string[]): Battle => { b.units = b.units.filter(({ kind }) => kinds.includes(kind)); return b; };

  /** Rook is aimed at by a Gaff, and a Shuck stands in between. With a blow from Rook as well it does not live to see the next turn. */
  const between = (): Battle => {
    const b = only(scene(['..g..', '.....', '..s..', '.....', '.....', '..R..'], { goal: { kind: 'clear' } }), 'rook', 'shuck', 'gaff');
    b.waves = { 9: ['shuck'] };
    find(b, 'rook').attacks = ['rivet'];
    return declare(b, 'gaff', 'quill', { who: find(b, 'rook').id });
  };

  it('speaks of a creature that one blow and the end of the turn fell, and not of a walk, also where the walk comes after the blow', () => {
    const b = between();
    const { hint, how } = led(b);
    expect(hint).toMatchObject({ kind: 'fells', text: 'Shuck may fall this very turn. Let Rook try.', foe: 'shuck' });
    expect(how).toBe('The blow need not finish it. The end of the turn does the rest.');
    const shuck = find(b, 'shuck').id;
    const both: (readonly Command[])[] = [];
    atOnce(goodMove(b, undefined, ({ does, after }, night) => { if (does[0]?.do === 'attack' && does.length === 2 && unitById(after, shuck) && !unitById(night, shuck)) both.push(does); }));
    expect(both.length).toBeGreaterThan(0);
    for (const does of both) expect(['fells', 'own']).toContain(hintOf(b, does).kind);
  });

  it('says nothing of a creature that will be gone by the end of the turn anyway', () => {
    const b = only(scene(['..s..', '.....', '..M..'], { goal: { kind: 'clear' } }), 'mara', 'shuck');
    b.waves = { 9: ['shuck'] };
    b.fire[2] = 2;
    find(b, 'shuck').hp = 1;
    expect(led(b).hint.text).toBe('Nobody is in danger here. You can end the turn.');
    b.fire[2] = 0;
    expect(led(b).hint.text).toContain('Shuck');
  });

  it('says which creature a walk leads to and what for, and sends nobody for a walk that gains nothing', () => {
    const far = (rows: number): Battle => {
      const b = only(scene([...Array.from({ length: rows }, (_, i) => (i === 0 ? '..s..' : '.....')), '..M..'], { goal: { kind: 'clear' } }), 'mara', 'shuck');
      b.waves = { 9: ['shuck'] };
      find(b, 'mara').attacks = ['hook'];
      return b;
    };
    const { hint } = led(far(7));
    expect(hint).toMatchObject({ kind: 'closer', text: 'Shuck is still out of reach. Let Mara go closer, to strike next turn.', foe: 'shuck', lit: [{ x: 2, y: 7 }, { x: 2, y: 0 }] });
    // Too far for two turns. It comes by itself.
    expect(led(far(14)).hint.text).toBe('Nobody is in danger here. You can end the turn.');
  });

  it('tells somebody once a turn that they stand badly, and then speaks of something else', () => {
    const b = only(scene(['.....', '..M..', '..s..', '.....', '....w'], { goal: { kind: 'survive', turns: 9 } }), 'mara', 'shuck', 'wheeze');
    declare(b, 'shuck', 'pinch', { dir: 0 });
    Object.assign(find(b, 'mara'), { hp: 9, maxHp: 9, acted: true });
    b.units.push({ ...find(b, 'mara'), id: 90, kind: 'rook', x: 4, y: 0, hp: 10, maxHp: 10, acted: false, moved: true, attacks: ['rivet'], charges: {} });
    const first = led(b);
    expect(first.hint.text).toBe('Mara will get hurt here, but can still walk away.');
    expect(first.how).toBe('Any cell is enough that nobody aims at.');
    const told = [telling(b, first.hint)!];
    expect(told).toEqual([{ id: find(b, 'mara').id, x: 2, y: 1, hp: 9, left: 7 }]);
    const next = { ...b, shown: { turn: b.turn, told } };
    expect(led(next).hint.text).toMatch(/^Wheeze .* Let /);
    // For another loss, or where there is nothing else, it is said again.
    expect(led({ ...next, units: next.units.map((one) => (one.kind === 'mara' ? { ...one, hp: 2 } : one)) }).hint.text).toMatch(/^Mara will fall/);
    expect(led({ ...next, units: next.units.filter(({ kind }) => !['rook', 'wheeze'].includes(kind)) }).hint.text).toBe(first.hint.text);
  });

  it('names all whom it takes where nobody can save somebody alone, and says so where they cannot be saved', () => {
    const b = only(scene(['M.s..', '.....', '..J..', '.....', 'R.s..'], { goal: { kind: 'survive', turns: 9 } }), 'mara', 'rook', 'juno', 'shuck');
    const [one, two] = b.units.filter(({ kind }) => kind === 'shuck') as [Unit, Unit];
    Object.assign(one, { x: 2, y: 1, hp: 1, intents: [{ attack: 'pinch', aim: { dir: 2 } }] });
    Object.assign(two, { x: 2, y: 3, hp: 1, intents: [{ attack: 'pinch', aim: { dir: 0 } }] });
    Object.assign(find(b, 'juno'), { hp: 2, ...done });
    Object.assign(find(b, 'mara'), { attacks: ['hook'] });
    Object.assign(find(b, 'rook'), { attacks: ['rivet'] });
    const { lead, hint, how } = led(b);
    expect(hint.text).toMatch(/^Juno will fall if nothing is done\. Together they can prevent it: (Mara and Rook|Rook and Mara)\.$/);
    expect(hint.lit).toHaveLength(3);
    expect(how).toMatch(/^Let (Mara|Rook) begin\.$/);
    expect(lead.with).toHaveLength(1);
    Object.assign(find(b, 'rook'), done);
    expect(led(b).hint.text).toMatch(/^Juno will fall this turn\. .*Mara/);
  });

  describe('where two people fall at once', () => {
    /** A Shuck beside each of them, and Mara far away. */
    const two = (rook: Partial<Unit> = {}, hessel: Partial<Unit> = {}, mara: Partial<Unit> = done): Battle => {
      const b = only(scene(['Rs...', '.....', '.M...', '.....', 'Hs...'], { goal: { kind: 'survive', turns: 9 } }), 'mara', 'rook', 'hessel', 'shuck');
      b.waves = { 9: ['shuck'] };
      for (const one of b.units) if (one.kind === 'shuck') one.intents = [{ attack: 'pinch', aim: { dir: 3 } }];
      Object.assign(find(b, 'rook'), { hp: 2, attacks: [], ...rook });
      Object.assign(find(b, 'hessel'), { hp: 2, attacks: [], ...hessel });
      Object.assign(find(b, 'mara'), { attacks: ['hook'], ...mara });
      return b;
    };
    const fault = (b: Battle): string | null => { const { lead, hint } = led(b); return untrue(b, lead.does, hint, lead) ?? tells(hint, b); };

    it('names both, and says that each of them can still walk away', () => {
      const b = two();
      const { hint, lead } = led(b);
      expect(hint).toMatchObject({ kind: 'falls', text: 'Rook and Hessel will fall if nothing is done. Each of them can still get out of it.' });
      for (const kind of ['rook', 'hessel'] as const) expect(hint.lit).toContainEqual({ x: find(b, kind).x, y: find(b, kind).y, size: 1 });
      expect(lead.rest).toHaveLength(1);
      expect(fault(b)).toBeNull();
    });

    it('says who can save whom, and promises nothing for whoever is left', () => {
      const walked = two({}, { moved: true }, {});
      expect(led(walked).hint.text).toMatch(/^Rook and Hessel will fall if nothing is done\. (Rook can still get out of it\. Mara can help Hessel|Mara can save one of them: Hessel\.( Mara will get hurt then\.)? Rook can still get out of it)\.$/);
      expect(fault(walked)).toBeNull();
      const held = two({}, done);
      expect(led(held).hint.text).toBe('Rook and Hessel will fall if nothing is done. Rook can still get out of it.');
      expect(led(held).lead.rest).toBeUndefined();
      const one = two(done, done, {});
      expect(led(one).hint.text).toMatch(/^Rook and Hessel will fall if nothing is done\. Mara can save one of them: (Rook|Hessel)\./);
      expect(fault(one)).toBeNull();
    });

    it('says it in one word where nobody would be left', () => {
      const b = two({}, {}, { hp: 2, attacks: [] });
      const mara = find(b, 'mara');
      b.units.push({ ...find(b, 'shuck'), id: b.nextId++, x: mara.x + 1, y: mara.y });
      expect(led(b).hint.text).toBe('All of you will fall if nothing is done. Each of them can still get out of it.');
      Object.assign(find(b, 'hessel'), done);
      expect(led(b).hint.text).toMatch(/^All of you will fall if nothing is done\. (Mara and Rook|Rook and Mara) can still get out of it\.$/);
      expect(fault(b)).toBeNull();
    });
  });

  /** Boards from games in which the light bulb was wrong (review 46). */
  const LIGHT = JSON.parse(readFileSync(new URL('./light.json', import.meta.url), 'utf8')) as Record<string, { mission: string; dared: boolean; battle: Battle }>;
  const onBoard = (name: string) => {
    const { battle: b, mission, dared } = LIGHT[name]!;
    const heeds = dared ? undefined : meaning(mission);
    const lead: Lead = atOnce(leading(b, heeds)) ?? { id: -1, does: [{ do: 'end' }] };
    const hint = hintFor(b, lead);
    const end = (does: readonly Command[]): Battle => { const last = does.reduce((now, command) => run(now, command).battle, b); return last.result === 'playing' ? dusk(last) : last; };
    return { b, lead, hint, fault: untrue(b, lead.does, hint, lead), crew: (kind: CrewKind, does = lead.does): number => hpOf(end(does), find(b, kind).id) };
  };

  const second = (name: string): string | null => { const { b, lead, hint } = onBoard(name); return howOf(b, lead.does, hint)?.text ?? null; };

  it('calls a shot along a line one from afar where whoever it hits stands far away (review 47)', () => {
    expect(second('near')).toBe('First a few steps, then a blow from afar.');
    expect(second('near2')).toBe('It can be done from afar, without a step.');
  });
  it('promises no cell where a blow follows along its line, and none that the board warns of', () => {
    expect(second('any')).toBe('Look for red again after the step: a blow may reach further then.');
    expect(second('anyKills')).toBe('Look for red again after the step: a blow may reach further then.');
    const b = only(scene(['.....', '.....', '..M..', '..s..', '.....'], { goal: { kind: 'survive', turns: 9 } }), 'mara', 'shuck');
    declare(b, 'shuck', 'pinch', { dir: 0 });
    const { id } = find(b, 'mara');
    const does = [{ do: 'move', id, to: { x: 2, y: 1 } }] as const;
    const says = (): string | undefined => howOf(b, does, hintOf(b, does))?.text;
    expect(says()).toBe('Any cell is enough that nobody aims at.');
    // A fire is no blow, and it is seen.
    b.fire[1 * b.w + 1] = 2;
    expect(says()).toBe('Any cell is enough where nothing threatens.');
  });
  it('says that something or somebody comes between only where that is what helps', () => {
    expect(second('between')).toBe('There is still time for a blow from the new place. A walk can be undone, so try a few cells.');
    expect(second('stand')).toBe('First a few steps, then a blow from close up.');
  });
  it('lets somebody walk away from a blow rather than somebody else take it for them (play 49)', () => {
    const { b, lead, hint, fault } = onBoard('aside');
    const mara = find(b, 'mara').id;
    expect(lead.does).toMatchObject([{ do: 'move', id: mara }]);
    expect(hint.text).toBe('Mara will fall if nothing is done, but can still get out of it.');
    expect(howOf(b, lead.does, hint)?.text).toBe('Any cell is enough where nothing threatens.');
    expect(fault).toBeNull();
    // Whoever has walked already needs somebody else.
    const late = { ...b, units: b.units.map((one) => (one.id === mara ? { ...one, moved: true } : one)) };
    const other = atOnce(leading(late))!;
    expect(other.id).not.toBe(mara);
  });
  it('says of fire, of a crowd and of a better place what one can do with it', () => {
    const b = only(scene(['.......', 'H...ss.', '.......'], { goal: { kind: 'survive', turns: 9 } }), 'hessel', 'shuck');
    const id = find(b, 'hessel').id;
    const oil = { do: 'attack', id, attack: 'oil', at: { x: 3, y: 1 } } as const;
    const says = (does: readonly Command[], kind: Hint['kind'], on = b): string | undefined => howOf(on, does, { ...hintOf(on, does), kind })?.text;
    expect(says([oil], 'fire')).toBe('The fire takes the cells beside it too.');
    expect(says([{ do: 'move', id, to: { x: 1, y: 1 } }, { ...oil, at: { x: 4, y: 1 } }], 'fire')).toBe('First a few steps. The fire takes the cells beside it too.');
    expect(says([oil], 'several')).toBe('Look for a blow that takes several at once.');
    const walk = [{ do: 'move', id, to: { x: 1, y: 1 } }] as const;
    for (const kind of ['self', 'place'] as const) expect(howOf(b, walk, { kind, text: '', who: id, lit: [], helps: id })?.text, kind).toBe('A walk can be undone, so try a few cells.');
  });
  it('speaks of a way that has to be cleared only where it is shut', () => {
    expect(second('way')).toBeNull();
  });

  it('calls a creature stopped only if something has happened to it', () => {
    expect(onBoard('stop').hint.text).toBe('Mara will get hurt here, but it need not be so bad.');
  });
  it('lets nobody pay for a walk that comes first', () => {
    expect(onBoard('tidyDeath').crew('edda')).toBe(3);
  });
  it('sees somebody who can be spared great harm although somebody else is worse off', () => {
    const { hint, crew } = onBoard('nothing');
    expect(hint.hurts).toBeDefined();
    expect(crew('mara')).toBe(10);
  });
  it('does not pass over what nobody can prevent alone', () => {
    expect(onBoard('bell').hint.text).toBe('The bell will break if nothing is done. Together they can prevent it: Rook and Hessel.');
    expect(onBoard('selfFalls').hint.text).toBe('Rook will fall if nothing is done. Together they can prevent it: Rook and Juno.');
    // Mara would fall as well and could save herself, but the mission goes with the stove.
    expect(onBoard('guarded').hint.text).toBe('The stove will break if nothing is done. Together they can prevent it: Mara and Hessel.');
    expect(onBoard('begin').hint.text).toBe('I see no way to stop it: The engine will break, and the mission is lost.');
  });
  it('gives nobody the credit for a dare that somebody else can win already', () => {
    expect(onBoard('dare').hint.text).not.toContain('further');
  });
  it('says that somebody else pays', () => {
    expect(onBoard('dire').hint.text).toBe('Mara will fall if nothing is done. Edda can prevent it, but somebody else will get hurt.');
  });
  it('does not call that the end of the turn costs nothing where the dare goes with it', () => {
    expect(onBoard('endDare').hint.text).toBe('Nobody is in danger here, but the dare is lost when this turn ends.');
  });
  it('does not say of a creature that it stands in the dark because somebody would take the light away', () => {
    const b = only(scene(['sR...', '.....']), 'rook', 'shuck');
    const { id } = Object.assign(find(b, 'rook'), { attacks: ['worklamp'], charges: { worklamp: 2 } });
    const does = [{ do: 'move', id, to: { x: 3, y: 0 } }, { do: 'attack', id, attack: 'worklamp', at: { x: 2, y: 0 } }] as const;
    expect([isLit(b, find(b, 'shuck')), isLit(played(b, does.slice(0, 1)).last, find(b, 'shuck')), isLit(played(b, does).last, find(b, 'shuck'))]).toEqual([true, false, true]);
    expect(hintOf(b, does).kind).not.toBe('light');
  });
  it('speaks of somebody who can be saved, also where it costs more than usual', () => {
    const { hint, crew, fault } = onBoard('saved');
    expect(hint).toMatchObject({ kind: 'falls', text: expect.stringContaining('Mara will fall if nothing is done') as string });
    expect(crew('mara')).toBeGreaterThan(0);
    expect(fault).toBeNull();
  });
});
