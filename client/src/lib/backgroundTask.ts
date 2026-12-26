/** Keeps Android from freezing the app while a translation is running. No effect on the web. */
const plugin = () => (window as any).Capacitor?.Plugins?.ForegroundService;
let queue: Promise<unknown> = Promise.resolve();

export const setBackgroundWork = (active: boolean, body: string) => {
  const service = plugin();
  if (!service) return;
  queue = queue
    .then(async () => {
      if (!active) return service.stopForegroundService();
      await service.requestPermissions?.().catch(() => undefined);
      await service.startForegroundService({ id: 1, title: "Understand", body, smallIcon: "ic_stat_understand", silent: true });
    })
    .catch(error => console.warn("[Background] service:", error));
};
