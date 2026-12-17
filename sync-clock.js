// Anchor server time to a monotonic browser clock. Reject queueing outliers
// using the lowest RTT samples; subtract time spent processing on the server.
const serverClock = (() => {
  const samples = [];
  let delta = Date.now() - performance.now(),
    busy = false;
  return {
    now: () => performance.now() + delta,
    seed(now, start, end) {
      if (!samples.length) {
        delta = now - (start + end) / 2;
      }
    },
    async probe(s) {
      if (busy || !s) return;
      busy = true;
      const start = performance.now();
      try {
        const result = await post(s.api, {
          action: "clock",
          session: s.session,
        });
        const end = performance.now();
        if (
          session !== s ||
          !Number.isFinite(result.receivedAt) ||
          !Number.isFinite(result.sentAt)
        )
          return;
        const latency = Math.max(
          0,
          end - start - (result.sentAt - result.receivedAt),
        );
        samples.push({
          latency,
          offset: (result.receivedAt + result.sentAt - start - end) / 2,
        });
        if (samples.length > TIMING.clockSamples) samples.shift();
        const best = samples.reduce((a, b) => (a.latency < b.latency ? a : b));
        delta = best.offset;
      } catch {
      } finally {
        busy = false;
      }
    },
    reset() {
      samples.length = 0;
    },
  };
})();
