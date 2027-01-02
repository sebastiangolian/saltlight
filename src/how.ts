import { same, spread, walk, type Cell } from './core/grid';
import { t } from './core/lang';
import { allowed, nightfall, run } from './game/battle';
import { at, attackOf, cellsOf, reachable, unitById } from './game/board';
import { FOES, type FoeKind } from './game/kinds';
import type { Battle, Command, Event, Prop, Unit } from './game/state';
import { strikers, type Hint, type Spot } from './hint';
import { after, nameOf } from './idea';
import { hunted, isMarked, redCells, waves } from './lessons';

const hpOf = (b: Battle, id: number): number => (unitById(b, id) ?? b.props.find((prop) => prop.id === id))?.hp ?? 0;

/** `blocks`: somebody takes the blow that is meant for somebody else. */
export type How = Pick<Hint, 'text' | 'lit' | 'foe'> & { blocks?: true };

/**
 * The second step of a hint, for whoever asks again about the same board: what kind of help it is that somebody can give. It is worked out
 * from the same order and still names no attack and no cell. Nothing where the first step has said all there is to say.
 */
export const howOf = (b: Battle, does: readonly Command[], { kind, who, lit, helps }: Hint): How | null => {
  const [first] = does;
  if (!first || !('id' in first)) return null;
  const me = unitById(b, first.id)!;
  const name = nameOf(me);
  const last = after(b, does);
  const blow = does.find((command) => command.do === 'attack');
  const walks = does.find((command) => command.do === 'move');
  const before = blow && blow !== first ? run(b, first).battle : b;
  const from = unitById(before, me.id) ?? me;
  const info = blow && attackOf(from, blow.attack);
  const said = (text: string, foe?: Unit): How => {
    const more: Spot[] = foe && !lit.some((cell) => same(cell, foe)) ? [{ x: foe.x, y: foe.y, size: foe.size }] : [];
    return { text, lit: [...lit, ...more], ...(foe ? { foe: foe.kind as FoeKind } : {}) };
  };
  const shown = (unit: Cell): boolean => lit.some((cell) => same(cell, unit));
  const subject = b.units.find((unit) => unit.side === 'foe' && shown(unit));

  /** Where the blow comes from. */
  const reach = (): ReturnType<typeof howOf> => {
    if (!blow || !info) return null;
    // A shot along a line is aimed at the first cell of it, and one through brine at the nearest brine, however far away whoever it hits is.
    const then = run(before, blow).battle;
    const hit = before.units.filter(({ id, side, hp }) => side === 'foe' && (unitById(then, id)?.hp ?? 0) < hp);
    const aimed = hit.find((foe) => cellsOf(foe).some((cell) => same(cell, blow.at)));
    const cells = aimed ? cellsOf(aimed) : hit.length > 0 ? hit.flatMap(cellsOf) : [blow.at];
    const near = ['around', 'sweep'].includes(info.shape) || (info.shape === 'touch' && !info.shock) || cells.some((cell) => walk(from, cell) <= 1);
    // Who it is stays the question where the first step has asked it.
    if (who === null) return said(blow !== first ? (near ? t('Somebody has to walk first, and then strike from close up.') : t('Somebody has to walk first, and then strike from afar.')) : near ? t('Somebody stands close enough already.') : t('It can be done from afar, without a step.'));
    if (blow !== first) return said(near ? t('First a few steps, then a blow from close up.') : t('First a few steps, then a blow from afar.'), subject);
    return said(t('{who} can do that without a step.', { who: name }), subject);
  };
  /** What becomes of this creature, so that it does not strike as it was going to. */
  const stopped = (foe: Unit): ReturnType<typeof howOf> => {
    const later = unitById(last, foe.id);
    if (!later) return said(t('{name} may fall before it strikes.', { name: FOES[foe.kind as FoeKind].name }), foe);
    if (same(later, foe)) return null;
    return said(info?.pull ? t('That creature can be dragged away.') : info?.push ? t('That creature can be pushed away.') : t('That creature can be moved out of there.'), foe);
  };
  /** How somebody is kept from harm. */
  const help = (id: number): ReturnType<typeof howOf> => {
    const [now, then] = [nightfall(b), last.result === 'playing' ? nightfall(last) : { battle: last, events: [] as readonly Event[] }];
    const one: Unit | Prop | undefined = unitById(b, id) ?? b.props.find((prop) => prop.id === id);
    const saved = unitById(last, id) ?? last.props.find((prop) => prop.id === id);
    if (!one || !saved) return null;
    if ((saved.hp ?? 0) > (one.hp ?? 0)) return said(t('{who} can give some health back.', { who: name }));
    const still = new Set(strikers(last, then.events, id).map((foe) => foe.id));
    const spared = strikers(b, now.events, id).filter((foe) => !still.has(foe.id));
    for (const foe of spared) {
      const how = stopped(foe);
      if (how) return how;
    }
    if (id !== me.id && !same(saved, one)) return said(t('Somebody can be taken out of there.'));
    if (!spared[0]) return null;
    if (last.result !== 'playing') return null;
    /** They would be worse off if this had not come to where it is now, so that is what helps them. */
    const needs = (without: Battle): boolean => hpOf(nightfall(without).battle, id) < hpOf(then.battle, id);
    const put = (thing: Unit | Prop): boolean => thing.id !== me.id && thing.id !== id && ![...b.units, ...b.props].some((was) => was.id === thing.id && same(was, thing));
    if ([...last.units, ...last.props].some(put) && needs({ ...last, units: last.units.filter((unit) => !put(unit)), props: last.props.filter((prop) => !put(prop)) })) return said(t('Something can come between them.'), spared[0]);
    return id !== me.id && walks && needs({ ...last, units: last.units.map((unit) => (unit.id === me.id ? { ...unit, x: me.x, y: me.y } : unit)) }) ? { ...said(t('{who} can stand in the way of the blow.', { who: name }), spared[0]), blocks: true } : null;
  };
  /** Where to is for the player to find. A walk shows nothing that was not there before, and the arrow undoes it, so looking costs nothing. */
  const seek = (before = ''): How => said([before, t('A walk can be undone, so try a few cells.')].filter(Boolean).join(' '));
  /** Whoever gets hurt where they stand, and walks away. */
  const away = (): ReturnType<typeof howOf> => {
    if (!walks) return null;
    if (blow) return blow === first ? said(t('There is time for a blow first, and then to walk away.')) : seek(t('There is still time for a blow from the new place.'));
    return does.length > 1 ? null : kind === 'leave' || kind === 'falls' ? anywhere() ?? seek() : seek();
  };
  /** Which cells are good enough, as far as the board shows it before the step. */
  const anywhere = (): ReturnType<typeof howOf> => {
    const red = redCells(b, nightfall(b).events).danger;
    const free = reachable(b, me).filter((cell) => cell.path.length > 0 && !red.has(at(b, cell)));
    /** Those of them that cost something all the same, and whether they are red once somebody stands there. */
    const sore = free.flatMap(({ x, y }) => {
      const { battle: there } = run(b, { do: 'move', id: me.id, to: { x, y } });
      const night = there.result === 'playing' ? nightfall(there) : { battle: there, events: [] };
      return hpOf(night.battle, me.id) < me.hp ? [{ x, y, follows: redCells(there, night.events).danger.has(at(b, { x, y })) }] : [];
    });
    if (sore.length === 0) return said(t('Any cell is enough that nobody aims at.'));
    // Fire, spikes, a ring, waves and a red cross are seen before the step.
    const crossed = hunted(b, me, sore);
    const clean = free.filter((cell) => !isMarked(b, cell) && cell.y !== waves(b) && !crossed.some((one) => same(one, cell)));
    const plain = sore.filter((cell) => clean.some((one) => same(one, cell)));
    if (clean.length === 0) return null;
    if (plain.length === 0) return said(t('Any cell is enough where nothing threatens.'));
    return plain.every(({ follows }) => follows) ? said(t('Look for red again after the step: a blow may reach further then.')) : null;
  };
  const thrown = (): ReturnType<typeof howOf> => {
    const later = subject && unitById(run(before, blow!).battle, subject.id);
    return subject && (!later || !same(later, subject)) ? (info?.pull ? said(t('That creature has to be dragged.'), subject) : info?.push ? said(t('That creature has to be pushed.'), subject) : reach()) : reach();
  };
  const crowd = (): ReturnType<typeof howOf> => said(info?.shock ? t('They stand in the same brine.') : ['line', 'beam'].includes(info!.shape) && !before.props.some((prop) => prop.kind === 'barrel' && !last.props.some(({ id }) => id === prop.id)) ? t('They stand in one line.') : t('Look for a blow that takes several at once.'));

  switch (kind) {
    case 'hurt': case 'falls': case 'ward': case 'stop': case 'self': case 'shield': case 'leave': {
      // Where it takes more than one, who comes first is what there is to know.
      if (helps === undefined) return said(t('Let {who} begin.', { who: name }));
      if (kind === 'leave') return away();
      if (kind === 'shield') return said(t('{who} can put something down.', { who: name }));
      return help(helps) ?? (helps === me.id && walks ? away() : reach());
    }
    case 'path': {
      const [foe] = b.units.filter((unit) => unit.side === 'foe' && (() => { const now = unitById(before === b || !blow ? last : run(before, blow).battle, unit.id); return !now || !same(now, unit); })());
      return foe ? said(t('{name} shuts the way.', { name: FOES[foe.kind as FoeKind].name }), foe) : reach();
    }
    case 'goalLamp': return (subject && stopped(subject)) ?? reach();
    case 'fells': return subject && unitById(last, subject.id) ? said(t('The blow need not finish it. The end of the turn does the rest.'), subject) : reach();
    case 'barrel': return spread(from, blow!.at) > 2 ? said(t('Better from afar: whoever stands beside it gets hurt as well.')) : reach();
    case 'water': case 'sharp': case 'crash': case 'own': return thrown();
    case 'fire': return info?.fire && info.splash ? said([blow !== first ? t('First a few steps.') : '', t('The fire takes the cells beside it too.')].filter(Boolean).join(' '), subject) : thrown();
    case 'several': return crowd();
    case 'dare': return !blow ? null : b.dare?.kind === 'many' ? crowd() : reach();
    case 'chest': case 'health': return blow && blow === first && walks && !allowed(b, walks) ? said(t('First the way there has to be cleared.')) : null;
    case 'wins': case 'light': case 'reach': case 'stuck': case 'help': return reach();
    case 'place': return walks && does.length === 1 ? seek() : null;
    default: return null;
  }
};
