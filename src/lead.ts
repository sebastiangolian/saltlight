import { walk } from './core/grid';
import { unitById, wardOf } from './game/board';
import type { Battle, Command } from './game/state';
import { goodMove, type Heeds, type Idea } from './game/thinker';
import { hintOf, isDire, isHelp, opens, plight, type Hint, type HintKind } from './hint';
import { after } from './idea';

/**
 * Which order the light bulb speaks of. The thinker finds the best one, but what is said of it may be the second most important thing on
 * the board, or send somebody into harm. Then another good one among all that was thought about is taken, so that the hint and the move
 * that Calm shows are still about the same order.
 */

/** An order, and what everybody of ours, and what is guarded, has left when the turn ends after it. */
interface Note { id: number; does: readonly Command[]; score: number; left: readonly number[] }

/** They decide the mission or save a life, and stay whatever else there is. */
const FIRST: readonly HintKind[] = ['wins', 'home', 'ward', 'falls'];
/** They say little: only where there is nothing better to say. */
const BLAND: readonly HintKind[] = ['reach', 'place', 'self'];
/** About a walk, so that is what comes first. */
const WALKS: readonly HintKind[] = ['chest', 'toChest', 'toLamp', 'health', 'ring', 'sea', 'exit', 'closer', 'leave'];
/** So many orders are looked at for something better to say, and so much worse they may be. So many blows are tried for the way out that they open. */
const [LOOKS, LESS, BLOWS] = [8, 15, 10];

/** What there is to say on this board, as an order to say it of. Nothing if it is best to end the turn. */
export function* leading(b: Battle, heeds?: Heeds): Generator<undefined, Idea | null> {
  const ours = [...b.units.filter(({ side }) => side === 'crew'), ...[wardOf(b) ?? []].flat()];
  const notes: Note[] = [];
  const idea = yield* goodMove(b, heeds, ({ id, does, score }, night) => {
    notes.push({ id, does, score, left: ours.map((one) => ('side' in one ? unitById(night, one.id) : wardOf(night))?.hp ?? 0) });
  });
  const first = idea && hintOf(b, idea.does);
  if (first && FIRST.includes(first.kind)) return tidy(b, idea, first, notes);
  const [idle, ...all] = notes;
  // Everybody can go home.
  if (!idle) return idea;

  const at = (id: number): number => ours.findIndex((one) => one.id === id);
  const sad = (i: number, { left } = idle): boolean => isDire(ours[i]!.hp, left[i]!);
  const aids = (i: number, { left }: Note): boolean => isHelp(ours[i]!.hp, idle.left[i]!, left[i]!);
  /** It is better than nothing, nobody gets into danger by it, and nobody is sent to where they are in danger. */
  const isFair = (note: Note): boolean => note.score > idle.score && ours.every((_, i) => !sad(i, note) || note.left[i]! >= idle.left[i]!) && !(note.does.some((command) => command.do === 'move') && sad(at(note.id), note));
  const fair = all.filter(isFair).sort((one, two) => two.score - one.score);
  /** For whoever gets hurt everywhere, the place where it is a good deal less. */
  const less = (i: number): Note[] => all.filter((note) => at(note.id) === i && aids(i, note) && note.score > idle.score && ours.every((_, j) => !sad(j, note) || note.left[j]! > idle.left[j]! || (j !== i && note.left[j] === idle.left[j]))).sort((one, two) => two.score - one.score);

  // Who is worst off among those somebody can help, and how.
  const order = ours.map((_, i) => i).filter((i) => idle.left[i]! < ours[i]!.hp).sort((one, two) => plight(ours[two]!.hp, idle.left[two]!) - plight(ours[one]!.hp, idle.left[one]!));
  let worst: { i: number; by: readonly Note[] } | null = null;
  for (const i of order) {
    const by = fair.filter((note) => aids(i, note));
    const ways = by.length > 0 ? by : sad(i) ? yield* clears(b, ours[i]!.id, fair) : [];
    const last = ways.length > 0 ? ways : less(i);
    if (last.length > 0) {
      worst = { i, by: last };
      break;
    }
  }
  /** Nobody is named as in danger while somebody who can be helped is worse off. */
  const isRight = ({ hurts }: Hint): boolean => hurts === undefined || !worst || plight(ours[at(hurts)]!.hp, idle.left[at(hurts)]!) >= plight(ours[worst.i]!.hp, idle.left[worst.i]!);
  const found = idea && notes.find(({ does }) => does === idea.does);
  const isGood = first !== null && isRight(first) && (!found || isFair(found) || (worst?.by.includes(found) ?? false));
  if (isGood && !BLAND.includes(first.kind)) return tidy(b, idea!, first, notes);
  if (!isGood || first.hurts === undefined) {
    // Whoever needs it most, if what came first was about somebody else or sent somebody into harm, and then whatever says more.
    for (const note of worst?.by.slice(0, LOOKS) ?? []) {
      const hint = hintOf(b, note.does);
      yield;
      if (hint.hurts !== undefined && isRight(hint)) return tidy(b, note, hint, notes);
    }
    const best = found?.score ?? fair[0]?.score ?? 0;
    for (const note of fair.slice(0, LOOKS)) {
      if (note.score < best - LESS) break;
      const hint = hintOf(b, note.does);
      yield;
      if (isRight(hint) && !BLAND.includes(hint.kind)) return tidy(b, note, hint, notes);
    }
  }
  if (isGood && first.kind !== 'place') return tidy(b, idea!, first, notes);
  const blow = fair.slice(0, LOOKS).find(({ does }) => { const hint = hintOf(b, does); return isRight(hint) && hint.kind !== 'place'; });
  return blow ? { id: blow.id, does: blow.does } : null;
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

/** What is said to be a walk begins with it, if there is as good an order that does. */
const tidy = (b: Battle, { id, does }: Idea, hint: Hint, notes: readonly Note[]): Idea => {
  const walks = does.find((command) => command.do === 'move');
  if (!WALKS.includes(hint.kind) || does[0]!.do === 'move' || !walks) return { id, does };
  const same = notes.filter((note) => note.id === id && note.does[0]?.do === 'move' && JSON.stringify(note.does[0]) === JSON.stringify(walks)).sort((one, two) => two.score - one.score);
  const found = same.find((note) => hintOf(b, note.does).kind === hint.kind);
  return found ? { id, does: found.does } : { id, does };
};
