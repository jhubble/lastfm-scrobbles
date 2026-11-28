(() => {
  const time = async (label, operation) => {
    const startedAt = performance.now();
    try {
      return await operation();
    } finally {
      console.info(`[Timing] ${label}: ${(performance.now() - startedAt).toFixed(1)} ms`);
    }
  };
  window.AppTiming = { time };
})();
