import { postJson, type Quota } from "@/lib/quota";
import { useState } from "react";

export function AccessForm({ quota, ar }: { quota: Quota; ar: boolean }) {
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const [step, setStep] = useState(quota.status === "pending" ? "sent" : quota.verified ? "form" : "email");
  const [value, setValue] = useState("");
  const [minutes, setMinutes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (step === "email") await postJson("/api/access/code", { email: value });
      else if (step === "code") await postJson("/api/access/verify", { code: value });
      else await postJson("/api/access/request", { reason: value, minutes: Number(minutes) });
      setStep(step === "email" ? "code" : step === "code" ? "form" : "sent");
      setValue("");
    } catch (failure) {
      const code = (failure as Error).message;
      setError(code === "code" ? t("Wrong or expired code.", "الرمز خاطئ أو منتهي الصلاحية.") : code === "wait" ? t("Please wait a minute and try again.", "انتظر دقيقة ثم أعد المحاولة.") : t("Could not send. Try again.", "تعذر الإرسال. أعد المحاولة."));
    } finally {
      setBusy(false);
    }
  };

  if (step === "sent") return <p className="g-sheet-text">{t("Your request was sent. We will answer by email.", "أُرسل طلبك، وسيصلك الرد على بريدك.")}</p>;
  return (
    <form className="g-contact" onSubmit={submit}>
      <p className="g-sheet-text">
        {quota.status === "deferred" && `${t("Extended access opens on", "يُفتح الاستعمال الموسع يوم")} ${new Date(quota.openAt).toLocaleDateString()}. `}
        {step === "email" ? t("You used today's 20 new videos. Enter your email to ask for more.", "استعملت 20 فيديو جديداً اليوم. أدخل بريدك لطلب المزيد.") : step === "code" ? t("Enter the code sent to your email.", "أدخل الرمز المرسل إلى بريدك.") : t("Tell the maker why you need more.", "أخبر صانع التطبيق لماذا تحتاج إلى المزيد.")}
      </p>
      {step === "form" ? (
        <>
          <textarea className="g-input" rows={4} required maxLength={1500} value={value} onChange={e => setValue(e.target.value)} placeholder={t("Reason", "السبب")} />
          <input className="g-input" type="number" min={1} required value={minutes} onChange={e => setMinutes(e.target.value)} placeholder={t("Total video duration (minutes)", "مجموع مدة الفيديوهات (بالدقائق)")} />
        </>
      ) : (
        <input className="g-input" dir="ltr" type={step === "email" ? "email" : "text"} inputMode={step === "code" ? "numeric" : "email"} required value={value} onChange={e => setValue(e.target.value)} placeholder={step === "email" ? "you@example.com" : "000000"} />
      )}
      {error && <p role="alert" className="g-sheet-text">{error}</p>}
      <button type="submit" className="g-btn" disabled={busy}>{busy ? "…" : t("Continue", "متابعة")}</button>
    </form>
  );
}
