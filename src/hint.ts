import { same, walk, type Cell } from './core/grid';
import { listed, t } from './core/lang';
import { shownBy } from './foretell';
import { allowed, dusk, floodIn, floodRow, nightfall, run } from './game/battle';
import { attackOf, distances, goalLamps, isLit, lightOf, reachable, targets, terrain, unitAt, unitById, wardOf } from './game/board';
import { isOpen } from './game/bold';
import { FOES, WARDS, type FoeKind } from './game/kinds';
import { home } from './game/sense';
import type { Battle, Command, Event, Prop, Unit } from './game/state';
import { after, blows, enough, falling, forDare, lost, nameOf, nears } from './idea';


/**
 * What the light bulb says: what matters most on this board now, and who can do something about it. It is worked out from a good order of
 * that person, so it is true, but it does not say which attack, which cell, or what comes of it in numbers: the player finds the move.
 */

/** What lights up on the board: as many cells from its corner on as it is wide. */
export interface Spot extends Cell { size: number }

export type HintKind =
  | 'end' | 'wins' | 'home' | 'ward' | 'falls' | 'dare' | 'goalLamp' | 'chest' | 'lamp' | 'pump' | 'health' | 'hurt' | 'toChest' | 'toLamp'
  | 'water' | 'own' | 'barrel' | 'fire' | 'sharp' | 'stuck' | 'several' | 'crash' | 'light' | 'fells' | 'reach' | 'keg' | 'help'
  | 'ring' | 'sea' | 'exit' | 'leave' | 'stop' | 'path' | 'shield' | 'self' | 'closer' | 'place';

/** What somebody has to get to, in the word that the goal of the mission uses. Elsewhere it is the way out. */
export type Haven = 'gate' | 'wreck' | 'tug';

export interface Hint {
  kind: HintKind;
  text: string;
  /** Who can do it, unless that is the question. */
  who: number | null;
  /** That person and what it is about. */
  lit: readonly Spot[];
  /** The creature that it speaks of, for a small picture: nobody knows all the names in the first missions. */
  foe?: FoeKind;
  /** Whom it says to be in danger. */
  hurts?: number;
  /** Who is better off for this order, where it is about that. */
  helps?: number;
  /** How it begins, where that can be left out on a phone that has no room for all of it. */
  spare?: string;
}

/** Somebody who has been told in this turn that they will get hurt where they stand, and for how much. */
export interface Told extends Cell { id: number; hp: number; left: number }

/** Somebody can keep somebody else, or themselves, from falling. */
export interface Rescue { who: number; whom: number }

/** What else is known to whoever says it. */
export interface Aside {
  /** Where several people fall and this order does not save them all: who can still save one of the others after it. */
  rest?: readonly Rescue[];
  /** Those who have to do something after this order, because it takes more than one of them. */
  with?: readonly number[];
  /** Whoever stands there as before for the same loss does not hear it again. */
  told?: readonly Told[];
}
/** More than that nobody reads in the middle of a turn. */
const SENTENCES = 4;
/** About somebody's own place, and nobody else can do anything about it. */
const OWN: readonly HintKind[] = ['leave', 'self', 'stop', 'shield', 'path'];
/** What to remember of this hint for the rest of the turn. Who would fall hears it every time. */
export const telling = (b: Battle, { kind, who, hurts }: Hint): Told | null => {
  const one = hurts !== undefined && hurts === who && OWN.includes(kind) ? unitById(b, hurts) : undefined;
  const left = one && (unitById(dusk(b), one.id)?.hp ?? 0);
  return one && left ? { id: one.id, x: one.x, y: one.y, hp: one.hp, left } : null;
};
/** That has been said, and nothing about it has changed. */
export const isTold = (told: readonly Told[] | undefined, one: Unit, left: number): boolean => left > 0 && (told ?? []).some((was) => was.id === one.id && same(was, one) && was.hp - was.left === one.hp - left);

/** So much is a lot to lose by the end of this turn: three, or half of what is left. */
export const isDire = (hp: number, left: number): boolean => hp - left >= 3 || (hp > left && (hp - left) * 2 >= hp);
/** That is a real help: nobody falls who would have, nothing is lost any more, or half of it, or two less. */
export const isHelp = (hp: number, idle: number, left: number): boolean => left > idle && (idle <= 0 || left >= hp || (hp - left) * 2 <= hp - idle || left - idle >= 2);
/** How badly off somebody is: whoever falls first, and then by the share of what they have left. */
export const plight = (hp: number, left: number): number => (left <= 0 ? 2 : Math.max(0, hp - left) / hp);

type Thing = Unit | Prop;
const spot = (one: Thing | Cell): Spot => ({ x: one.x, y: one.y, size: 'size' in one ? one.size : 1 });
const foeName = ({ kind }: Unit): string => FOES[kind as FoeKind].name;
const isCrew = ({ side }: Unit): boolean => side === 'crew';
const isFoe = ({ side }: Unit): boolean => side === 'foe';

/** The creatures that strike this person or this thing when the turn ends. */
export const strikers = (b: Battle, events: readonly Event[], id: number): Unit[] => {
  const ids = new Set(blows(events).flatMap(({ by, whom }) => (whom === id ? [by] : [])));
  let by = -1;
  for (const event of events) {
    if (event.t === 'attack') by = event.id;
    else if (event.t === 'prop' && event.prop.id === id) ids.add(by);
  }
  return b.units.filter((unit) => isFoe(unit) && ids.has(unit.id));
};

const inDark = (foe: Unit): string => t('{name} stands in the dark, where blows count half.', { name: foeName(foe) });

/** Why this creature and not another one. */
const whyThis = (b: Battle, me: Unit, foe: Unit, events: readonly Event[]): string => {
  const others = b.units.filter((one) => isFoe(one) && one.id !== foe.id);
  const name = foeName(foe);
  if (others.length === 0) return t('Only {name} is here right now.', { name });
  if (others.every(({ hp }) => hp > foe.hp)) return t('{name} has the least health of them now.', { name });
  if (blows(events).some(({ by, whom }) => by === foe.id && b.units.some((one) => isCrew(one) && one.id === whom))) return t('{name} is about to strike.', { name });
  const light = lightOf(b);
  if (isLit(b, foe, light) && others.some((one) => !isLit(b, one, light))) return t('{name} stands in the light, where blows count in full.', { name });
  if (others.every((one) => walk(one, me) >= walk(foe, me))) return t('{name} is the nearest.', { name });
  return t('{name} is within reach.', { name });
};

/** What a blow does that can be found by looking at the board. The first of these that is true is said. `seen` is the board before the walk that leads to it. */
const way = (b: Battle, blow: Extract<Command, { do: 'attack' }>, last: Battle, seen: { b: Battle; events: readonly Event[]; live: ReadonlySet<number> }): { kind: HintKind; text: string; about: readonly (Thing | Cell)[] } | null => {
  const who = nameOf(unitById(b, blow.id)!);
  // Whoever will be gone by the end of this turn anyway is nobody to speak of.
  const there = b.units.filter((unit) => isFoe(unit) && seen.live.has(unit.id));
  const { battle: done, events } = run(b, blow);
  const [now, then] = [nightfall(b), last.result === 'playing' ? nightfall(last) : { battle: last, events: [] as readonly Event[] }];
  const foe = (of: (event: Event) => boolean, among: readonly Event[] = events): Unit | undefined => there.find(({ id }) => among.some((event) => 'id' in event && event.id === id && of(event)));
  const cause = (...causes: readonly string[]) => (event: Event): boolean => event.t === 'hurt' && causes.includes(event.cause ?? '');
  const is = (...kinds: readonly Event['t'][]) => (event: Event): boolean => kinds.includes(event.t);
  const wet = foe(is('splash')) ?? foe((event) => event.t === 'die' && event.drowned);
  if (wet) return { kind: 'water', text: t('{name} may end up in the water. Let {who} try.', { name: foeName(wet), who }), about: [wet] };
  const own = (among: readonly Event[], id: number): number => blows(among).reduce((sum, { by, whom, n }) => sum + (whom === id && by !== id && there.some((one) => one.id === by) ? n : 0), 0);
  const struck = there.find(({ id }) => unitById(last, id) && own(then.events, id) > own(now.events, id));
  if (struck) return { kind: 'own', text: t('{name} may get hit by its own. {who} can see to that.', { name: foeName(struck), who }), about: [struck] };
  const barrel = b.props.find((prop) => prop.kind === 'barrel' && !last.props.some(({ id }) => id === prop.id));
  if (barrel && foe(cause('explosion'))) return { kind: 'barrel', text: t('That barrel stands in a good place. Let {who} try.', { who }), about: [barrel] };
  const burns = (among: readonly Event[], id: number): boolean => among.some((event) => 'id' in event && event.id === id && cause('fire')(event));
  const hot = foe(cause('fire')) ?? there.find(({ id }) => burns(then.events, id) && !burns(now.events, id));
  if (hot) return { kind: 'fire', text: t('{name} may end up in the fire. Let {who} try.', { name: foeName(hot), who }), about: [hot] };
  const spiked = foe(cause('spikes'));
  if (spiked) return { kind: 'sharp', text: t('{name} may end up on the spikes. Let {who} try.', { name: foeName(spiked), who }), about: [spiked] };
  const stuck = foe(is('stuck'));
  if (stuck) return { kind: 'stuck', text: t('{name} may lose a turn. Let {who} try.', { name: foeName(stuck), who }), about: [stuck] };
  const freed = b.units.find((one) => isCrew(one) && one.id !== blow.id && one.held?.length && unitById(last, one.id) && !unitById(last, one.id)!.held?.length);
  if (freed) return { kind: 'help', text: t('{name} is held fast. {who} can help.', { name: nameOf(freed), who }), about: [freed] };
  const healed = b.units.find((one) => isCrew(one) && (unitById(last, one.id)?.hp ?? 0) > one.hp);
  if (healed) return { kind: 'help', text: healed.id === blow.id ? t('{who} can get some health back now.', { who }) : t('{name} could do with some care. {who} can help.', { name: nameOf(healed), who }), about: healed.id === blow.id ? [] : [healed] };
  // Only one of them lights up: which others there are is for the player to find.
  const hit = there.filter(({ id, hp }) => (unitById(last, id)?.hp ?? 0) < hp);
  if (hit.length > 1) return { kind: 'several', text: t('More than one creature can be hit at once. Let {who} try.', { who }), about: hit.slice(0, 1) };
  const bumped = foe(cause('crash'));
  if (bumped) return { kind: 'crash', text: t('{name} may be knocked into something. Let {who} try.', { name: foeName(bumped), who }), about: [bumped] };
  const gone = there.find(({ id }) => !unitById(last, id)) ?? there.find(({ id }) => unitById(now.battle, id) && !unitById(then.battle, id));
  if (gone) return { kind: 'fells', text: t('{name} may fall this very turn. Let {who} try.', { name: foeName(gone), who }), about: [gone] };
  // Whoever steps away takes the lantern along: that it is dark there only since is no news.
  const [shown] = [...shownBy(b, done)].filter((id) => seen.live.has(id) && !isLit(seen.b, unitById(seen.b, id)!)).map((id) => unitById(b, id)!);
  // How they bring light, in general words: not everybody has any.
  const { lamp, light } = attackOf(unitById(b, blow.id)!, blow.attack);
  const how = !shown ? '' : lamp ? t('Let {who} put up a lamp.', { who }) : light ? t('Let {who} throw some light there.', { who }) : events.some(is('fire')) ? t('Let {who} start a fire there.', { who }) : events.some((event) => event.t === 'push' && event.id === shown.id) ? t('Let {who} get that creature into the light.', { who }) : '';
  if (shown && how) return { kind: 'light', text: `${inDark(shown)} ${how}`, about: [shown] };
  if (hit[0]) return { kind: 'reach', text: `${whyThis(seen.b, unitById(seen.b, blow.id)!, unitById(seen.b, hit[0].id) ?? hit[0], seen.events)} ${t('Let {who} strike.', { who })}`, about: [hit[0]] };
  const put = last.props.find(({ id, kind }) => kind === 'barrel' && !b.props.some((prop) => prop.id === id));
  const [near] = put ? [...there].sort((one, two) => walk(one, put) - walk(two, put)) : [];
  if (near) return { kind: 'keg', text: t('{name} could walk into a trap. Let {who} set one.', { name: foeName(near), who }), about: [near] };
  return null;
};

/** The cells from which this person would be a good deal better off at the end of the turn than here. */
const havens = (b: Battle, one: Unit, idle: number, cells: readonly Cell[]): Cell[] =>
  cells.filter(({ x, y }) => {
    const { battle } = run(b, { do: 'move', id: one.id, to: { x, y } });
    const left = unitById(battle.result === 'playing' ? dusk(battle) : battle, one.id)?.hp ?? 0;
    return isHelp(one.hp, idle, left) && !isDire(one.hp, left);
  });

/** Nowhere to go from here helps this person, and after this blow there is such a cell. */
export const opens = (b: Battle, after: Battle, one: Unit): boolean => {
  const there = unitById(after, one.id);
  if (one.moved || !there || there.moved || after.result !== 'playing') return false;
  const goes = (board: Battle, who: Unit): Cell[] => reachable(board, who).filter(({ path }) => path.length > 0);
  const [old, now] = [goes(b, one), goes(after, there)];
  const fresh = now.filter((cell) => !old.some((known) => same(known, cell)));
  const idle = unitById(dusk(b), one.id)?.hp ?? 0;
  return fresh.length > 0 && havens(after, there, idle, fresh).length > 0 && havens(b, one, idle, old).length === 0;
};

/** Could this person strike this creature in the next turn, if both are still where this one ends? */
const gets = (b: Battle, id: number, foe: number): boolean => {
  const night = b.result === 'playing' ? dusk(b) : b;
  const one = unitById(night, id);
  if (night.result !== 'playing' || !one || !unitById(night, foe)) return false;
  const me = { ...one, moved: false, acted: false };
  const then = { ...night, units: night.units.map((unit) => (unit === one ? me : unit)) };
  const attacks = me.attacks.filter((attack) => attackOf(me, attack).damage > 0 && me.charges[attack] !== 0);
  return reachable(then, me).some(({ x, y }) => {
    const there = { ...me, x, y };
    const board = { ...then, units: then.units.map((unit) => (unit === me ? there : unit)) };
    return attacks.some((attack) => targets(board, there, attack).some((cell) => unitAt(board, cell)?.id === foe));
  });
};

/** What to say instead of this order. `does` is a good one, as `leading` finds it. */
export const hintOf = (b: Battle, does: readonly Command[], haven?: Haven, { with: others = [], told, rest: savers = [] }: Aside = {}): Hint => {
  const [first] = does;
  const quiet = (kind: HintKind, text: string): Hint => ({ kind, text, who: null, lit: [] });
  if (!first || !('id' in first)) {
    const night = dusk(b);
    const over = isOpen(b.dare) && night.dare?.state === 'failed';
    const safe = night.result === 'playing' && [...b.units.filter(isCrew), ...[wardOf(b) ?? []].flat()].every((one) => lost(one, night) <= 0);
    return quiet('end', !safe ? enough(b) : over ? t('Nobody is in danger here, but the dare is lost when this turn ends.') : t('Nobody is in danger here. You can end the turn.'));
  }
  const me = unitById(b, first.id)!;
  const who = nameOf(me);
  const last = after(b, does);
  const [now, then] = [nightfall(b), last.result === 'playing' ? nightfall(last) : { battle: last, events: [] as readonly Event[] }];
  const [idle, night] = [now.battle, then.battle];
  const said = (kind: HintKind, text: string, ...about: readonly (Thing | Cell)[]): Hint => {
    const foe = about.find((one): one is Unit => 'side' in one && one.side === 'foe');
    return { kind, text, who: me.id, lit: [me, ...about.filter((one) => one !== me)].map(spot), ...(foe && (kind === 'stop' || text.includes(foeName(foe))) ? { foe: foe.kind as FoeKind } : {}) };
  };
  const foes = b.units.filter(isFoe);
  // Those that will still be there when the turn has ended.
  const live = new Set(foes.filter(({ id }) => unitById(idle, id)).map(({ id }) => id));
  const strike = does.at(-1)!;
  const struck = foes.filter(({ id, hp }) => (unitById(last, id)?.hp ?? 0) < hp);
  const hit = struck.filter(({ id }) => live.has(id));

  if (last.result === 'won') {
    const wanted = b.goal.kind === 'hunt' ? b.goal.foe : null;
    const use = strike.do === 'kindle' ? b.props.filter(({ id }) => id === strike.lamp) : strike.do === 'attack' ? [...struck].sort((a, z) => Number(z.kind === wanted) - Number(a.kind === wanted)).slice(0, 1) : b.props.filter(({ id, kind }) => kind === 'crate' && !last.props.some((prop) => prop.id === id));
    const text = strike.do === 'attack' ? t('One blow wins this mission. Who strikes it?') : strike.do === 'kindle' ? t('One lamp wins this mission. Who lights it?') : use.length > 0 ? t('One chest wins this mission. Who opens it?') : t('One step wins this mission. Who takes it?');
    // Who it is would be the answer.
    return { ...quiet('wins', isOpen(b.dare) && last.dare?.state !== 'won' ? `${text} ${t('But without the dare.')}` : text), lit: use.map(spot) };
  }
  const start = home(b)?.does[0];
  if (start?.do === 'move' && start.id === me.id && first.do === 'move' && start.to.x === first.to.x && start.to.y === first.to.y) return said('home', t('All of you can be out this turn. Let {who} go first.', { who }));

  // Who or what does not get through this turn, and whether this order is enough, or only the first of several.
  const price = falling(b, does);
  const dear = price.me || price.others.length > 0;
  const ward = wardOf(b);
  /** What somebody, or what is guarded, has left when the turn ends. */
  const left = (one: Thing, end: Battle): number => (one.hp ?? 0) - lost(one, end);
  const dire = isDire(me.hp, left(me, idle));
  /** It costs whoever does it something, or leaves them where they lose a lot. */
  const still = isDire(me.hp, left(me, night)) || left(me, night) < left(me, idle);
  const people = b.units.filter(isCrew);
  /** Somebody else pays for it. */
  const pays = (saved: Thing): boolean => [...(ward ? [ward] : []), ...people].some((one) => one.id !== me.id && one.id !== saved.id && left(one, night) < left(one, idle));
  /** All who fall, and everybody in one word. */
  const fall = (all: readonly Unit[]): string => (all.length > 2 && all.length === people.length ? t('All of you will fall if nothing is done.') : t('{names} will fall if nothing is done.', { names: listed(all.map(nameOf)) }));
  const rescue = (kind: HintKind, name: string, one: Thing, breaks: boolean, all: readonly Unit[] = []): Hint => {
    const needs = breaks ? t('{name} will break if nothing is done.', { name }) : all.length > 1 ? fall(all) : t('{name} will fall if nothing is done.', { name });
    const helps = dear ? t('{who} can prevent it, but somebody will fall.', { who }) : still ? t('{who} can prevent it, but will get hurt.', { who }) : pays(one) ? t('{who} can prevent it, but somebody else will get hurt.', { who }) : dire && !(all.length > 1 && all.includes(me)) ? t('{who} can prevent it, and get out of harm too.', { who }) : t('{who} can prevent it.', { who });
    return { ...said(kind, `${needs} ${helps}`, one, ...all.filter((other) => other !== one)), hurts: one.id, helps: one.id };
  };
  /** Several people fall, and this order does not save them all. First all of them, then who can save whom. */
  const partly = (all: readonly Unit[], some: readonly Unit[]): Hint => {
    const itself = some.includes(me);
    const helped = some.filter((one) => one !== me);
    const rest = savers.flatMap(({ who: one, whom }) => {
      const [saver, other] = [unitById(b, one), all.find(({ id }) => id === whom)];
      return saver && other && !some.includes(other) ? [{ saver, other }] : [];
    });
    // Whoever looks after themselves is named together.
    const own = [...(itself ? [me] : []), ...rest.flatMap(({ saver, other }) => (saver === other ? [other] : []))];
    const names = listed((own.length > 0 ? all.filter((one) => own.includes(one)) : []).map(nameOf));
    const out = own.length === all.length ? t('Each of them can still get out of it.') : own.length > 1 ? t('{names} can still get out of it.|several', { names }) : own.length === 1 ? t('{who} can still get out of it.', { who: names }) : '';
    const mine = itself ? (helped.length > 0 ? t('{who} can help {name}.', { who, name: listed(helped.map(nameOf)) }) : '') : some.length === 1 ? t('{who} can save one of them: {name}.', { who, name: nameOf(some[0]!) }) : t('{who} can save {names}.', { who, names: listed(some.map(nameOf)) });
    // Who falls only then, or gets hurt then.
    const costs = price.others.length > 0 || (price.me && !all.includes(me)) ? t('But then somebody else will fall.') : some.some(pays) ? t('But then somebody else will get hurt.') : all.includes(me) ? '' : still ? t('{who} will get hurt then.', { who }) : dire ? t('{who} gets out of harm too.', { who }) : '';
    const others = rest.flatMap(({ saver, other }) => (saver === other ? [] : [t('{who} can help {name}.', { who: nameOf(saver), name: nameOf(other) })]));
    const text = [fall(all), ...(itself ? [out, mine, costs] : [mine, costs, out]), ...others].filter(Boolean).slice(0, SENTENCES).join(' ');
    return { ...said('falls', text, ...all, ...(itself && helped.length === 0 ? strikers(b, now.events, me.id).slice(0, 1) : [])), hurts: some[0]!.id, helps: some[0]!.id };
  };
  const breaks = ward !== undefined && wardOf(idle)?.hp === 0;
  if (breaks && (wardOf(night)?.hp ?? 0) > 0) return rescue('ward', WARDS[ward.kind].name, ward, true);
  const lostOnes = people.filter(({ id }) => !unitById(idle, id));
  const safe = lostOnes.filter(({ id }) => unitById(night, id));
  const [saved] = safe;
  if (saved && safe.length < lostOnes.length) return partly(lostOnes, safe.includes(me) ? [me, ...safe.filter((one) => one !== me)] : safe);
  if (saved && safe.length > 1) return rescue('falls', nameOf(saved), saved, false, safe);
  if (saved === me) return { ...said('falls', !dear && pays(me) ? t('{who} will fall if nothing is done, but can still get out of it. Somebody else will get hurt then.', { who }) : dear ? t('{who} will fall if nothing is done, but can still get out of it. Somebody else will fall then.', { who }) : t('{who} will fall if nothing is done, but can still get out of it.', { who }), ...strikers(b, now.events, me.id).slice(0, 1)), hurts: me.id, helps: me.id };
  if (saved) return rescue('falls', nameOf(saved), saved, false);
  // One order is not enough. It takes those who are named, or nobody knows how to prevent it, and then that is not passed over.
  const gone = breaks ? ward : lostOnes[0];
  const goneName = gone && ('side' in gone ? nameOf(gone) : WARDS[gone.kind as keyof typeof WARDS].name);
  if (gone && others.length > 0) {
    const all = [me, ...others.flatMap((id) => unitById(b, id) ?? [])];
    const needs = breaks ? t('{name} will break if nothing is done.', { name: goneName! }) : t('{name} will fall if nothing is done.', { name: goneName! });
    return { ...said(breaks ? 'ward' : 'falls', `${needs} ${t('Together they can prevent it: {names}.', { names: listed(all.map(nameOf)) })}`, gone, ...all.slice(1).filter((one) => one !== gone)), hurts: gone.id };
  }

  // Whom it keeps from harm, the worst off first. Before anything else if that is much, or if whoever would do something else is in danger themselves.
  const plights = [...(ward ? [ward] : []), ...people].map((one) => ({ one, worst: plight(one.hp, left(one, idle)) })).sort((a, z) => z.worst - a.worst);
  const heard = isTold(told, me, left(me, idle));
  const aided = plights.find(({ one, worst }) => worst > 0 && !(one === me && heard) && isHelp(one.hp, left(one, idle), left(one, night)))?.one;
  const bad = t('{who} stands in a bad place.', { who });
  const aid = (): Hint => {
    if (aided === me) return { ...lever(), hurts: me.id, helps: me.id };
    const name = 'side' in aided! ? nameOf(aided) : WARDS[ward!.kind].name;
    const worse = plight(me.hp, left(me, idle)) > plight(aided!.hp, left(aided!, idle));
    const helps = still || (worse && left(me, night) < me.hp) ? t('{who} can help, but will get hurt too.', { who }) : pays(aided!) ? t('{who} can help, but somebody else will get hurt.', { who }) : dire || worse ? t('{who} can help, and get out of harm too.', { who }) : t('{who} can help.', { who });
    return { ...said('hurt', `${t('{name} will get hurt if nothing is done.', { name })} ${helps}`, aided!), hurts: aided!.id, helps: aided!.id };
  };
  /** What can be done about the blow that is meant for whoever does this. */
  const lever = (): Hint => {
    const walks = does.find(({ do: what }) => what === 'move');
    const before = strikers(b, now.events, me.id);
    if (first.do === 'attack' && walks && opens(b, run(b, first).battle, me)) return said('path', t('{who} will get hurt here. A way out has to be made first.', { who }), ...foes.filter((foe) => { const later = unitById(last, foe.id); return !later || !same(later, foe); }).slice(0, 1));
    const alone = walks && allowed(b, walks) ? run(b, walks).battle : null;
    const safer = alone && (alone.result === 'playing' ? left(me, dusk(alone)) : me.hp);
    if (safer !== null && isHelp(me.hp, left(me, idle), safer)) {
      const use = leads();
      if (use) return { ...said('leave', `${bad} ${use.text}`, ...use.about), spare: bad };
      return safer >= me.hp ? said('leave', t('{who} will get hurt here, but can still walk away.', { who }), ...before.slice(0, 1)) : said('self', t('{who} will get hurt here. Elsewhere it is less.', { who }), ...before.slice(0, 1));
    }
    const spared = before.filter(({ id }) => !strikers(last, then.events, me.id).some((one) => one.id === id));
    const put = last.props.some(({ id }) => !b.props.some((prop) => prop.id === id));
    // Whoever only walks away from it has not stopped it: then it is still as it was, to the last field.
    const stopped = spared.find((foe) => put || JSON.stringify(unitById(last, foe.id)) !== JSON.stringify(foe));
    if (stopped && put) return said('shield', t('{who} will get hurt here. Something could stand in the way.', { who }), stopped);
    if (stopped) return said('stop', t('{who} will get hurt here. That creature can be stopped.', { who }), stopped);
    return said('self', t('{who} will get hurt here, but it need not be so bad.', { who }), ...before.slice(0, 1));
  };
  /** What walking away is good for besides. */
  const leads = (): { text: string; about: readonly (Thing | Cell)[] } | null => {
    if (strike.do === 'kindle') return { text: t('There is time to walk away and light that lamp.'), about: b.props.filter(({ id }) => id === strike.lamp) };
    if (strike.do === 'pump') return { text: t('There is time to walk away and work the pump.'), about: b.props.filter(({ id }) => id === strike.pump) };
    if (last.crates > b.crates) return { text: t('There is time to walk away to that chest.'), about: b.props.filter(({ id, kind }) => kind === 'crate' && !last.props.some((prop) => prop.id === id)).slice(0, 1) };
    return null;
  };
  /** What can be had all the same, after what nobody can prevent. */
  const warned = (rest: Hint): Hint => {
    if (!gone) return rest;
    const warning = breaks ? t('{name} will break this turn.', { name: goneName! }) : t('{name} will fall this turn.', { name: goneName! });
    return { ...rest, text: `${warning} ${rest.text}`, lit: [...rest.lit, ...(rest.lit.some((one) => same(one, gone)) ? [] : [spot(gone)])], hurts: gone.id };
  };
  if (aided && dire) return warned(aid());
  const freed = strike.do === 'attack' ? plights.find(({ one }) => one !== me && 'side' in one && isDire(one.hp, left(one, idle)) && opens(b, last, one))?.one : undefined;
  const opened = freed && { ...said('path', `${left(freed, idle) > 0 ? t('{name} will get hurt here.', { name: nameOf(freed as Unit) }) : t('{name} will fall if nothing is done.', { name: nameOf(freed as Unit) })} ${still ? t('{who} can make a way out, but will get hurt too.', { who }) : t('{who} can make a way out.', { who })}`, freed), hurts: freed.id };
  if (opened) return gone === freed ? opened : warned(opened);
  /** Everything else, the first of it that is true. */
  const chain = (): Hint => {
    const dared = forDare(b, does);
    if (dared) return said('dare', dared === t('Otherwise the dare is lost.') ? t('The dare is lost if nothing is done. {who} can prevent it.', { who }) : dared === t('And that is the dare.') ? t('{who} can win the dare now.', { who }) : t('{who} can get you further with the dare.', { who }), ...hit.slice(0, 1));

    if (aided && isDire(aided.hp, left(aided, idle))) return aid();

    // What the mission is about.
    const counted = goalLamps(b);
    const snuffed = b.props.find((prop) => prop.kind === 'lamp' && prop.lit && (b.goal.kind !== 'lamps' || counted.includes(prop)) && !idle.props.some(({ id, lit }) => id === prop.id && lit) && night.props.some(({ id, lit }) => id === prop.id && lit));
    const eater = snuffed && strikers(b, now.events, snuffed.id)[0];
    const dark = eater && said('goalLamp', t('{name} is about to put out a lamp. {who} can prevent it.', { name: foeName(eater), who }), eater);
    if (dark && b.goal.kind === 'lamps') return dark;
    const opened = last.crates > b.crates ? b.props.find(({ id, kind }) => kind === 'crate' && !last.props.some((prop) => prop.id === id)) : undefined;
    const fetched = opened && said('chest', t('That chest can be had this turn. {who} can get to it.', { who }), opened);
    if (fetched && b.goal.kind === 'gather') return fetched;
    const lamp = strike.do === 'kindle' ? b.props.find(({ id }) => id === strike.lamp) : undefined;
    if (lamp && b.goal.kind === 'lamps' && counted.includes(lamp)) return said('lamp', t('That lamp is still dark. {who} can light it this turn.', { who }), lamp);

    if (aided && aided !== me) return aid();
    if (dark) return dark;
    if (fetched) return fetched;
    if (lamp) return said('lamp', t('That lamp would help. {who} can light it this turn.', { who }), lamp);
    if (strike.do === 'pump') return said('pump', t('The pump holds the sea back for a turn. {who} can get to it.', { who }), b.props.find(({ id }) => id === strike.pump)!);

    const near = nears(b, last);
    if (near) {
      const things = near === 'chest' ? b.props.filter(({ kind }) => kind === 'crate') : counted.filter(({ lit }) => !lit);
      const end = unitById(last, me.id)!;
      const steps = things.map((thing) => ({ thing, far: distances(b, me, [thing]) })).sort((a, z) => a.far[end.y * b.w + end.x]! - z.far[end.y * b.w + end.x]!)[0]!;
      const from = (unit: Unit): number => steps.far[unit.y * b.w + unit.x]!;
      const nearest = people.every((other) => other === me || from(other) > from(me));
      const alone = things.length === 1;
      const what = near === 'chest' ? (alone ? t('One chest is left.') : t('It is time to set out for the next chest.')) : alone ? t('One lamp is still dark.') : t('It is time to set out for the next dark lamp.');
      return said(near === 'chest' ? 'toChest' : 'toLamp', `${what} ${nearest ? t('{who} is the nearest.', { who }) : t('Let {who} go there.', { who })}`, steps.thing);
    }

    // Also where somebody strikes first and walks on afterwards: what the blow is good for comes before the walk.
    const blow = does.find((command) => command.do === 'attack');
    if (blow) {
      const walked = blow === first ? b : run(b, first).battle;
      const found = way(walked, blow, last, { b, events: now.events, live });
      if (found && !(found.kind === 'reach' && aided)) return said(found.kind, found.text, ...found.about.map((thing) => ('id' in thing && (unitById(b, thing.id) ?? b.props.find(({ id }) => id === thing.id))) || thing));
    }

    // What is left is a walk, for its own sake.
    const end = unitById(last, me.id);
    const cure = end && end.hp > me.hp ? b.props.find(({ id, kind }) => kind !== 'barrel' && !last.props.some((prop) => prop.id === id)) : undefined;
    if (cure) return said('health', t('{who} can get some health back now.', { who }), cure);
    const emerges = (events: readonly Event[]): number => events.filter(({ t: what }) => what === 'emerge').length;
    const ring = b.marks.find((mark) => [...last.units.filter(isCrew), ...last.props].some((thing) => thing.x === mark.x && thing.y === mark.y) && ![...b.units, ...b.props].some((thing) => thing.x === mark.x && thing.y === mark.y));
    if (ring && emerges(then.events) < emerges(now.events)) return said('ring', t('Something is about to come up at the ring. {who} can prevent it.', { who }), ring);
    if (end && floodIn(b) <= 1 && floodRow(b) === me.y && end.y !== me.y) return said('sea', t('The sea takes this row next. Let {who} get away from it.', { who }));
    if (aided) return aid();
    const gate = b.goal.kind === 'exit' ? b.terrain.flatMap((kind, i): Cell[] => (kind === 'exit' ? [{ x: i % b.w, y: Math.floor(i / b.w) }] : [])) : [];
    if (end && gate.length > 0) {
      const far = distances(b, me, gate);
      if (terrain(b, me) !== 'exit' && far[end.y * b.w + end.x]! < far[me.y * b.w + me.x]!) return said('exit', `${haven === 'gate' ? t('Getting to the gate is what counts now.') : haven === 'wreck' ? t('Getting to the wreck is what counts now.') : haven === 'tug' ? t('Getting back to the Petrel is what counts now.') : t('The way out is what counts now.')} ${t('Let {who} go on.', { who })}`, ...gate);
    }
    // Which creature a walk leads to, and what for. One that comes by itself is not worth a walk that gains nothing.
    const [foe] = end ? foes.filter(({ id }) => live.has(id) && unitById(last, id)).sort((a, z) => walk(a, end) - walk(z, end)) : [];
    if (end && foe && !blow && first.do === 'move' && walk(foe, me) > 2 && walk(foe, end) < walk(foe, me)) {
      const name = foeName(foe);
      if (!gets(b, me.id, foe.id) && gets(last, me.id, foe.id)) return said('closer', t('{name} is still out of reach. Let {who} go closer, to strike next turn.', { name, who }), foe);
      if (FOES[foe.kind as FoeKind].move === 0 && !gets(b, me.id, foe.id)) return said('closer', t('{name} is still far away. Let {who} go closer.', { name, who }), foe);
    }
    const [shown] = [...shownBy(b, last)].filter((id) => live.has(id)).map((id) => unitById(b, id)!);
    if (shown) return said('light', `${inDark(shown)} ${t('Let {who} go and stand there, then it is lit.', { who })}`, shown);
    return said('place', t('{who} can find a better place.', { who }));
  };
  const rest = chain();
  // Whoever stands badly hears that first, whatever else there is to do.
  return dire && !heard && gone !== me && rest.who === me.id ? warned({ ...rest, text: `${bad} ${rest.text}`, hurts: me.id, spare: bad }) : warned(rest);
};
