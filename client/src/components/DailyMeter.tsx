import { postJson } from "@/lib/quota";
import { useEffect, useState } from "react";

type Usage = { used: number; limit: number; bonus: number; unlimited: boolean };

export function DailyMeter({ ar, refresh }: { ar: boolean; refresh: string }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    // the short delay lets the server record the video first
    const timer = window.setTimeout(() => void postJson("/api/usage", {}).then(setUsage).catch(() => undefined), 800);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  if (!usage) return null;
  const left = Math.max(0, usage.limit - usage.used) + usage.bonus;
  return (
    <div className="g-meter" dir={ar ? "rtl" : "ltr"}>
      <span>{usage.unlimited ? (ar ? "استعمال غير محدود" : "Unlimited access") : ar ? `المتبقي اليوم: ${left}` : `${left} new videos left today`}</span>
      {!usage.unlimited && <i><b style={{ width: `${Math.min(100, (usage.used / usage.limit) * 100)}%` }} /></i>}
    </div>
  );
}

