const plugins = () => (window as any).Capacitor?.Plugins;

/** Links shared from YouTube arrive as understand://share?text=... (see scripts/android-patch.py). */
export const onSharedLink = (open: (url: string) => void) => {
  const app = plugins()?.App;
  if (!app) return () => undefined;
  const handle = (data?: { url?: string }) => {
    if (!data?.url?.startsWith("understand://share")) return;
    const text = new URL(data.url.replace("understand://", "https://x/")).searchParams.get("text") ?? "";
    const link = text.match(/https?:\/\/\S*youtu\S+/)?.[0];
    if (link) open(link);
  };
  void app.getLaunchUrl?.().then(handle);
  const listener = app.addListener("appUrlOpen", handle);
  return () => void Promise.resolve(listener).then((item: any) => item?.remove());
};

export const notifyReady = (title: string, body: string) => {
  if (!document.hidden) return;
  void plugins()?.LocalNotifications?.schedule({ notifications: [{ id: 2, title, body, smallIcon: "ic_stat_understand" }] })?.catch(() => undefined);
};
