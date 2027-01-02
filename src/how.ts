import { same, spread, walk, type Cell } from './core/grid';
import { t } from './core/lang';
import { nightfall, run } from './game/battle';
import { attackOf, unitById } from './game/board';
import { FOES, type FoeKind } from './game/kinds';
import type { Battle, Command, Event, Prop, Unit } from './game/state';
import { strikers, type Hint, type Spot } from './hint';
import { after, nameOf } from './idea';

/**
 * The second step of a hint, for whoever asks again about the same board: what kind of help it is that somebody can give. It is worked out
 * from the same order and still names no attack and no cell. Nothing where the first step has said all there is to say.
 */
export const howOf = (b: Battle, does: readonly Command[], { kind, who, lit, helps }: Hint): Pick<Hint, 'text' | 'lit' | 'foe'> | null => {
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
  const said = (text: string, foe?: Unit): Pick<Hint, 'text' | 'lit' | 'foe'> => {
    const more: Spot[] = foe && !lit.some((cell) => same(cell, foe)) ? [{ x: foe.x, y: foe.y, size: foe.size }] : [];
    return { text, lit: [...lit, ...more], ...(foe ? { foe: foe.kind as FoeKind } : {}) };
  };
  const shown = (unit: Cell): boolean => lit.some((cell) => same(cell, unit));
  const subject = b.units.find((unit) => unit.side === 'foe' && shown(unit));

  /** Where the blow comes from. */
  const reach = (): ReturnType<typeof howOf> => {
    if (!blow || !info) return null;
    const near = ['touch', 'around', 'sweep'].includes(info.shape) || walk(from, blow.at) <= 1;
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
    const moved = [...last.units, ...last.props].some((thing) => thing.id !== me.id && ![...b.units, ...b.props].some((was) => was.id === thing.id && same(was, thing)));
    if (moved) return said(t('Something can come between them.'), spared[0]);
    return id !== me.id && walks ? said(t('{who} can stand in the way of the blow.', { who: name }), spared[0]) : null;
  };
  /** Whoever gets hurt where they stand, and walks away. */
  const away = (): ReturnType<typeof howOf> => {
    if (!walks) return null;
    if (blow) return said(blow === first ? t('There is time for a blow first, and then to walk away.') : t('There is still time for a blow from the new place.'));
    return does.length === 1 && kind === 'leave' ? said(t('Any cell is enough that nobody aims at.')) : null;
  };
  const thrown = (): ReturnType<typeof howOf> => {
    const later = subject && unitById(run(before, blow!).battle, subject.id);
    return subject && (!later || !same(later, subject)) ? (info?.pull ? said(t('That creature has to be dragged.'), subject) : info?.push ? said(t('That creature has to be pushed.'), subject) : reach()) : reach();
  };
  const crowd = (): ReturnType<typeof howOf> => said(info?.shock ? t('They stand in the same brine.') : ['line', 'beam'].includes(info!.shape) && !before.props.some((prop) => prop.kind === 'barrel' && !last.props.some(({ id }) => id === prop.id)) ? t('They stand in one line.') : t('They stand close together.'));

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
    case 'fire': return info?.fire ? said(t('{who} can set something on fire.', { who: name }), subject) : thrown();
    case 'several': return crowd();
    case 'dare': return !blow ? null : b.dare?.kind === 'many' ? crowd() : reach();
    case 'chest': case 'health': return blow && blow === first ? said(t('First the way there has to be cleared.')) : null;
    case 'wins': case 'light': case 'reach': case 'stuck': case 'help': return reach();
    default: return null;
  }
};
