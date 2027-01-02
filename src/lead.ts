import { walk } from './core/grid';
import { allowed, dusk, nightfall, run } from './game/battle';
import { unitById, wardOf } from './game/board';
import type { Battle, Command } from './game/state';
import { goodMove, type Heeds, type Idea } from './game/thinker';
import { hintOf, isDire, isHelp, isTold, opens, plight, strikers, type Haven, type Hint, type HintKind, type Rescue, type Told } from './hint';
import { howOf } from './how';
import { after } from './idea';

/**
 * Which order the light bulb speaks of. The thinker finds the best one, but what is said of it may be the second most important thing on
 * the board, or send somebody into harm. Then another good one among all that was thought about is taken, so that the hint and the move
 * that Calm shows are still about the same order.
 */

/** An order, and what everybody of ours, and what is guarded, has left when the turn ends after it. */
interface Note { id: number; does: readonly Command[]; score: number; left: readonly number[]; /** A creature is gone when the turn ends that would still be there. */ fells: boolean; after: Battle }

/** An order, and who has to do something after it where one alone is not enough. `rest`: who can save whom after it, where it saves only some of those who fall. */
export interface Lead extends Idea { with?: readonly number[]; rest?: readonly Rescue[] }

/** They decide the mission or save a life, and stay whatever else there is. */
const FIRST: readonly HintKind[] = ['wins', 'home', 'ward', 'falls'];
/** They say little: only where there is nothing better to say. */
const BLAND: readonly HintKind[] = ['reach', 'place', 'self', 'closer'];
/** About a walk, so that is what comes first. */
const WALKS: readonly HintKind[] = ['chest', 'toChest', 'toLamp', 'health', 'ring', 'sea', 'exit', 'closer', 'leave'];
/** So many orders are looked at for something better to say, and so much worse they may be. So many blows are tried for the way out that they open. */
const [LOOKS, LESS, BLOWS] = [8, 15, 10];
/** So many first orders are tried with so many pairs of them, where one alone does not save somebody. */
const [FIRSTS, PAIRS] = [10, 1500];
/** So many orders of others are tried for whoever still falls after the one that is spoken of. */
const SECONDS = 20;

/** What there is to say on this board, as an order to say it of. Nothing if it is best to end the turn. `told`: who has been told already that they get hurt where they stand. */
export function* leading(b: Battle, heeds?: Heeds, told?: readonly Told[]): Generator<undefined, Lead | null> {
  const ours = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()];
  const notes: Note[] = [];
  let stays: readonly number[] = [];
  const idea = yield* goodMove(b, heeds, ({ id, does, score, after: last }, night) => {
    const there = new Set(night.units.map((unit) => unit.id));
    if (notes.length === 0) stays = b.units.flatMap((unit) => (unit.side === 'foe' && there.has(unit.id) ? [unit.id] : []));
    notes.push({ id, does, score, left: ours.map((one) => ('side' in one ? unitById(night, one.id) : wardOf(night))?.hp ?? 0), fells: stays.some((foe) => !there.has(foe)), after: last });
  });
  const [idle, ...all] = notes;
  // Everybody can go home.
  if (!idle) return idea;
  // Whoever falls, or what is guarded and breaks. That decides the mission, so then nobody else counts.
  const victims = ours.flatMap(({ hp = 0 }, i) => (idle.left[i]! <= 0 && hp > 0 ? [i] : []));
  const guarded = victims.find((i) => !('side' in ours[i]!));
  const lost = guarded === undefined ? victims : [guarded];
  const isLost = lost.length > 0 && !all.some((note) => lost.some((i) => note.left[i]! > 0));
  const first = idea && hintOf(b, idea.does);
  if (first && FIRST.includes(first.kind) && !(isLost && first.kind === 'falls')) return yield* besides(b, simpler(b, tidy(b, idea, first, notes), ours, notes, told), ours, notes);
  // Nobody can prevent it alone.
  const joint = isLost ? yield* together(b, lost.map((i) => ours[i]!.id), idea, all, heeds) : null;
  if (joint) return joint;
  // With the mission lost there is nothing else worth saying.
  if (isLost && guarded !== undefined) return null;
  const pick = (known?: readonly Told[]): Generator<undefined, Idea | null> => choose(b, idea, ours, notes, known);
  const found = yield* pick(told);
  // With nothing else to say, it is said once more.
  const lead = found || !told?.length ? found : yield* pick();
  return lead && (yield* besides(b, simpler(b, lead, ours, notes, told), ours, notes));
}

/** Where several people fall and this order saves only some of them, who can save another one after it. All of it together holds, and nobody else falls for it. */
function* besides(b: Battle, lead: Idea, ours: readonly { id: number; side?: string }[], [idle, ...all]: readonly Note[]): Generator<undefined, Lead> {
  const lost = ours.filter(({ side }, i) => side !== undefined && idle!.left[i]! <= 0).map(({ id }) => id);
  const there = (night: Battle): number[] => ours.filter(({ id }) => unitById(night, id) !== undefined || (wardOf(night)?.id === id && (wardOf(night)?.hp ?? 0) > 0)).map(({ id }) => id);
  let now = after(b, lead.does);
  if (lost.length < 2 || now.result !== 'playing') return lead;
  let safe = there(dusk(now));
  if (!lost.some((id) => safe.includes(id))) return lead;
  const rest: Rescue[] = [];
  const busy = new Set([lead.id]);
  for (const whom of lost) {
    if (safe.includes(whom)) continue;
    const i = ours.findIndex(({ id }) => id === whom);
    for (const { id, does } of all.filter((note) => !busy.has(note.id) && note.left[i]! > 0).sort((one, two) => two.score - one.score).slice(0, SECONDS)) {
      yield;
      let then = now;
      const goes = does.every((command) => {
        if (then.result !== 'playing' || !allowed(then, command)) return false;
        then = run(then, command).battle;
        return true;
      });
      if (!goes || then.result !== 'playing') continue;
      const left = there(dusk(then));
      if (!left.includes(whom) || !safe.every((one) => left.includes(one))) continue;
      rest.push({ who: id, whom });
      busy.add(id);
      [now, safe] = [then, left];
      break;
    }
  }
  return rest.length > 0 ? { ...lead, rest } : lead;
}

/** The hint for what has been found. Whoever has heard already where they stand badly only hears it again where there is nothing else to say of this order. */
export const hintFor = (b: Battle, { does, with: others, rest }: Lead, haven?: Haven): Hint => {
  const aside = { ...(others ? { with: others } : {}), ...(rest ? { rest } : {}) };
  const told = b.shown?.turn === b.turn ? b.shown.told : undefined;
  const hint = hintOf(b, does, haven, { ...aside, ...(told ? { told } : {}) });
  return told && hint.kind === 'place' ? hintOf(b, does, haven, aside) : hint;
};

/** Which of all these orders says what matters most. */
function* choose(b: Battle, idea: Idea | null, ours: readonly { id: number; hp?: number; side?: string }[], notes: readonly Note[], told?: readonly Told[]): Generator<undefined, Idea | null> {
  const [idle, ...all] = notes as [Note, ...Note[]];
  const hinted = (does: readonly Command[]): Hint => hintOf(b, does, undefined, told ? { told } : {});
  const first = idea && hinted(idea.does);
  const at = (id: number): number => ours.findIndex((one) => one.id === id);
  const hpOf = (i: number): number => ours[i]!.hp ?? 0;
  const sad = (i: number, { left } = idle): boolean => isDire(hpOf(i), left[i]!);
  const aids = (i: number, { left }: Note): boolean => isHelp(hpOf(i), idle.left[i]!, left[i]!);
  const heard = (i: number): boolean => { const one = unitById(b, ours[i]!.id); return one !== undefined && isTold(told, one, idle.left[i]!); };
  /** It is better than nothing, nobody gets into danger by it, and nobody is sent to where they are in danger. */
  const isFair = (note: Note): boolean => note.score > idle.score && ours.every((_, i) => !sad(i, note) || note.left[i]! >= idle.left[i]!) && !(note.does.some((command) => command.do === 'move') && sad(at(note.id), note));
  const fair = all.filter(isFair).sort((one, two) => two.score - one.score);
  /** For whoever gets hurt everywhere, the place where it is a good deal less. */
  const less = (i: number): Note[] => all.filter((note) => at(note.id) === i && aids(i, note) && note.score > idle.score && ours.every((_, j) => !sad(j, note) || note.left[j]! > idle.left[j]! || (j !== i && note.left[j] === idle.left[j]))).sort((one, two) => two.score - one.score);

  // Who is worst off among those somebody can help, and how.
  const order = ours.map((_, i) => i).filter((i) => idle.left[i]! < hpOf(i)).sort((one, two) => plight(hpOf(two), idle.left[two]!) - plight(hpOf(one), idle.left[one]!));
  let worst: { i: number; by: readonly Note[] } | null = null;
  for (const i of order) {
    // Whoever has been told that they can do something about it themselves only hears of what somebody else can do.
    const by = fair.filter((note) => aids(i, note) && !(heard(i) && at(note.id) === i));
    const ways = by.length > 0 || heard(i) ? by : sad(i) ? yield* clears(b, ours[i]!.id, fair) : [];
    const last = ways.length > 0 || heard(i) ? ways : less(i);
    if (last.length > 0) {
      worst = { i, by: last };
      break;
    }
  }
  /** Nobody is named as in danger while somebody who can be helped is worse off, and nothing else is spoken of while somebody can be saved. */
  const isRight = ({ hurts, helps }: Hint): boolean => {
    if (!worst) return true;
    if (idle.left[worst.i]! <= 0) return helps !== undefined && idle.left[at(helps)]! <= 0;
    return hurts === undefined || plight(hpOf(at(hurts)), idle.left[at(hurts)]!) >= plight(hpOf(worst.i), idle.left[worst.i]!);
  };
  const found = idea && notes.find(({ does }) => does === idea.does);
  const isGood = first !== null && isRight(first) && (!found || isFair(found) || (worst?.by.includes(found) ?? false));
  if (isGood && !BLAND.includes(first.kind)) return tidy(b, idea!, first, notes);
  if (!isGood || first.hurts === undefined) {
    // Whoever needs it most, if what came first was about somebody else or sent somebody into harm, and then whatever says more.
    for (const note of worst?.by.slice(0, LOOKS) ?? []) {
      const hint = hinted(note.does);
      yield;
      if (hint.hurts !== undefined && isRight(hint)) return tidy(b, note, hint, notes);
    }
    const best = found?.score ?? fair[0]?.score ?? 0;
    // A creature that can be gone by the end of this turn comes before the rest.
    const looks = [...fair.filter((note) => note.fells).slice(0, LOOKS), ...fair.slice(0, LOOKS).filter((note) => note.score >= best - LESS)];
    for (const note of new Set(looks)) {
      const hint = hinted(note.does);
      yield;
      if (isRight(hint) && !BLAND.includes(hint.kind)) return tidy(b, note, hint, notes);
    }
  }
  if (isGood && first.kind !== 'place') return tidy(b, idea!, first, notes);
  const some = [...fair.slice(0, LOOKS), ...(worst?.by.slice(0, 2) ?? [])].map((note) => ({ note, hint: hinted(note.does) })).filter(({ hint }) => hint.kind !== 'place');
  // Where somebody else is worse off and nobody can help them, whoever can be helped still is.
  const blow = some.find(({ hint }) => isRight(hint)) ?? (order.some((i) => !heard(i)) ? some[0] : undefined);
  return blow ? { id: blow.note.id, does: blow.note.does } : null;
}

/** What people have to do one after the other to save somebody whom no single order saves: the first order, and who comes after it. */
function* together(b: Battle, victims: readonly number[], idea: Idea | null, all: readonly Note[], heeds?: Heeds): Generator<undefined, Lead | null> {
  const idle = dusk(b);
  const falls = new Set(b.units.filter(({ side, id }) => side === 'crew' && !unitById(idle, id)).map(({ id }) => id));
  const ward = wardOf(b);
  // The one that the hint names.
  const [target] = victims as [number];
  const lasts = (then: Battle): boolean => {
    if (then.result === 'won') return true;
    if (then.result !== 'playing') return false;
    const night = dusk(then);
    const there = (id: number): boolean => unitById(night, id) !== undefined || (ward?.id === id && (wardOf(night)?.hp ?? 0) > 0);
    return night.result !== 'lost' && there(target) && b.units.every(({ side, id }) => side === 'foe' || falls.has(id) || there(id));
  };
  const played = (steps: readonly Idea[]): Battle | null => {
    let now = b;
    for (const command of steps.flatMap(({ does }) => does)) {
      if (now.result !== 'playing' || !allowed(now, command)) return null;
      now = run(now, command).battle;
    }
    return now;
  };
  const works = (steps: readonly Idea[]): boolean => { const then = played(steps); return then !== null && lasts(then); };
  // First whatever comes of it when everybody does what is best then, without those who add nothing to it.
  let steps: Idea[] = [];
  for (let next = idea; next && steps.length < 2 * falls.size + b.units.length; ) {
    steps.push({ id: next.id, does: next.does });
    const then = played(steps);
    if (then && lasts(then)) {
      for (const one of [...steps]) if (works(steps.filter((other) => other !== one))) steps = steps.filter((other) => other !== one);
      const [{ id, does }, ...rest] = steps as [Idea, ...Idea[]];
      const others = [...new Set(rest.map((one) => one.id))].filter((one) => one !== id);
      if (others.length > 0) return { id, does, with: others };
      break;
    }
    next = then?.result === 'playing' ? yield* goodMove(then, heeds) : null;
  }
  // And then any two that change something about it.
  const { events } = nightfall(b);
  const about = [...victims.flatMap((id) => strikers(b, events, id).map((foe) => foe.id)), ...victims];
  const state = (then: Battle): string => JSON.stringify([about.map((id) => { const now = unitById(then, id); return now && [now.x, now.y, now.hp]; }), then.props.length]);
  const was = state(b);
  const found = new Map<string, Note>();
  for (const note of [...all].sort((one, two) => two.score - one.score)) {
    const now = note.after.result === 'playing' ? state(note.after) : was;
    if (now !== was && !found.has(`${note.id} ${now}`)) found.set(`${note.id} ${now}`, note);
  }
  const some = [...found.values()];
  let tries = PAIRS;
  for (const one of some.slice(0, FIRSTS)) for (const two of some) {
    if (two.id === one.id) continue;
    if (tries-- <= 0) return null;
    yield;
    if (works([one, two])) return { id: one.id, does: one.does, with: [two.id] };
  }
  return null;
}

/** The blows after which somebody who has nowhere to go can walk out of danger. */
function* clears(b: Battle, id: number, fair: readonly Note[]): Generator<undefined, Note[]> {
  const one = unitById(b, id);
  if (!one || one.moved) return [];
  const seen = new Set<string>();
  for (const note of fair) {
    if (note.id === id && note.does.length > 1) continue;
    if (note.does.at(-1)!.do !== 'attack') continue;
    const then = after(b, note.does);
    const near = b.units.filter(({ side, x, y }) => side === 'foe' && walk({ x, y }, one) <= 3);
    const key = near.map((foe) => { const now = unitById(then, foe.id); return now ? `${now.x},${now.y}` : '-'; }).join(' ');
    if (key === near.map(({ x, y }) => `${x},${y}`).join(' ') || seen.has(key)) continue;
    seen.add(key);
    yield;
    if (opens(b, then, one)) return [note];
    if (seen.size >= BLOWS) break;
  }
  return [];
}

/** Nobody has to take a blow for somebody who can simply walk away from it, if that leaves everybody at least as well off. Whoever has heard that they can hears of the other way. */
const simpler = (b: Battle, lead: Idea, ours: readonly { id: number }[], notes: readonly Note[], told?: readonly Told[]): Idea => {
  const hint = hintOf(b, lead.does, undefined, told ? { told } : {});
  const was = notes.find(({ does }) => does === lead.does);
  const i = ours.findIndex(({ id }) => id === hint.helps);
  const one = hint.helps === lead.id ? undefined : unitById(b, hint.helps ?? -1);
  if (!was || !one || isTold(told, one, notes[0]!.left[i]!) || !howOf(b, lead.does, hint)?.blocks) return lead;
  const [own] = notes.filter(({ id, does, left }) => id === one.id && does.length === 1 && does[0]!.do === 'move' && left.every((n, j) => n >= was.left[j]!)).sort((a, z) => z.score - a.score);
  return own && hintOf(b, own.does).helps === one.id ? { id: own.id, does: own.does } : lead;
};

/** What is said to be a walk begins with it, if there is as good an order that does. */
const tidy = (b: Battle, { id, does }: Idea, hint: Hint, notes: readonly Note[]): Idea => {
  const walks = does.find((command) => command.do === 'move');
  if (!WALKS.includes(hint.kind) || does[0]!.do === 'move' || !walks) return { id, does };
  // Nobody pays for it: what comes of it at the end of the turn is at least as good for everybody.
  const was = notes.find((note) => note.does === does);
  const same = notes.filter((note) => (!was || note.left.every((n, i) => n >= was.left[i]!)) && note.id === id && note.does[0]?.do === 'move' && JSON.stringify(note.does[0]) === JSON.stringify(walks)).sort((one, two) => two.score - one.score);
  const found = same.find((note) => hintOf(b, note.does).kind === hint.kind);
  return found ? { id, does: found.does } : { id, does };
};
