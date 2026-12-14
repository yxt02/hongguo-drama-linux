'use strict';

// Limit each lookup to two active requests. A slow primary gets one hedge,
// not an expanding fan-out. After this pair the remaining routes run in order.
function firstUsable(routes, { delay = 1000, mayContinue, onFailure = () => {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const live = new Map();
    let next = 0, timer, done = false;
    function finish(settle, value) {
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      for (const controller of live.values()) controller.abort();
      settle(value);
    }
    function cancel() {
      finish(reject, Object.assign(new Error('已取消请求'), { code: 'ERR_CANCELED' }));
    }
    async function launch() {
      const index = next++;
      const controller = new AbortController();
      live.set(index, controller);
      try {
        const result = await routes[index](controller.signal);
        if (done) return;
        live.delete(index);
        finish(resolve, result);
      } catch (error) {
        if (done) return;
        live.delete(index);
        clearTimeout(timer);
        try {
          onFailure(error, index);
          if (!mayContinue(error, index)) return finish(reject, error);
        } catch (terminal) { return finish(reject, terminal); }
        if (live.size) return;
        if (next === routes.length) return finish(reject, error);
        launch();
      }
    }
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    if (routes.length > 1 && Number.isFinite(delay)) timer = setTimeout(launch, delay);
    launch();
  });
}

module.exports = { firstUsable };
