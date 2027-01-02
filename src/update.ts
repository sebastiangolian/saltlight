const HOUR = 3_600_000;
/** In the memory of this tab: this page is there because the one before made way for it. */
const RENEWED = 'saltlight-renewed';

let old = false;
/** Whether the page before this one has made way by itself. Nothing where that cannot be remembered. */
let second: boolean | null = null;

/** There is a newer version than the one on the screen. */
export const outdated = (): boolean => old;

/** A page that has just made way for a new version does not do it again on its own: a server that gives the old one all the same would never let anybody play. */
export const mayRenew = (): boolean => old && second === false;

/** The new version, now. */
export const renew = (): void => {
  try {
    sessionStorage.setItem(RENEWED, '1');
  } catch {
    // Then the next page does not do it on its own either.
  }
  location.reload();
};

/** Was this page opened by `renew`? That is asked once, and forgotten for the page after it. */
const remembered = (): boolean | null => {
  try {
    const was = sessionStorage.getItem(RENEWED) !== null;
    sessionStorage.removeItem(RENEWED);
    return was;
  } catch {
    return null;
  }
};

/** A worker takes over before it has cleared away what the one before it kept, and until then that is what is found. */
const settled = (worker: ServiceWorker | null): Promise<void> => new Promise((done) => {
  const look = (): void => {
    if (!worker || worker.state === 'activated') done();
  };
  worker?.addEventListener('statechange', look);
  look();
});

/**
 * An installed game can stay open for days, and nobody reloads it. So it looks for a new version whenever it comes back to the front.
 * `onOld` is called when there is one and this page is not it.
 */
export const keepFresh = async (onOld: () => void): Promise<void> => {
  second = remembered();
  const { serviceWorker } = navigator;
  // Also on the first visit, when the worker that takes over has as a rule kept this very version.
  serviceWorker.addEventListener('controllerchange', () => {
    // The page comes from the network, so it is often the new one already.
    void settled(serviceWorker.controller).then(() => caches.match('./')).then((page) => page?.text()).then((html) => {
      old = html !== undefined && !html.includes(import.meta.url.split('/').at(-1)!);
      if (old) onOld();
    }).catch(() => undefined);
  });
  const worker = await serviceWorker.register('./sw.js');
  let looked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || Date.now() - looked < HOUR) return;
    looked = Date.now();
    worker.update().catch(() => undefined);
  });
};
