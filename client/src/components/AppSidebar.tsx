import { applyTheme, getTheme } from "@/lib/theme";
import { useLanguage } from "@/contexts/LanguageContext";
import { ArrowLeft, ChevronRight, CircleHelp, History, Languages, Mail, Moon, Sun, PlusCircle, Send, Share2, X } from "lucide-react";
import { useState } from "react";

const EMAIL = "oussama.sebrou@gmail.com";

const copy = {
  en: { menu: "Menu", add: "New video", history: "Your translations", help: "How it works", lang: "العربية", share: "Share Understand", contact: "Contact us", title: "Help shape the next version", name: "Your name", topic: "Topic", topics: ["New feature", "Improvement", "Problem report", "Partnership"], message: "What would you like to see next?", send: "Send by email", steps: [["Add a video", "Copy a YouTube link and paste it, or use the paste button."], ["Choose a language", "Pick the subtitle language, then tap Translate video."], ["Watch", "Playback unlocks when ready. Tap to show controls, double-tap the sides to skip 10 seconds."], ["Make it yours", "Adjust text size and timing from the settings icon, or use focus mode."], ["Come back anytime", "Saved translations open again from your list. Delete any of them with the bin icon."]], intro: "Ideas, problems or partnerships: we read every message.", back: "Back", hello: "Hello Understand team,", regards: "Kind regards," },
  ar: { menu: "القائمة", add: "فيديو جديد", history: "ترجماتك السابقة", help: "طريقة الاستعمال", lang: "English", share: "شارك التطبيق", contact: "تواصل معنا", title: "ساهم في تطوير النسخة القادمة", name: "الاسم", topic: "الموضوع", topics: ["ميزة جديدة", "تحسين", "إبلاغ عن مشكلة", "شراكة"], message: "ما الذي تود رؤيته في النسخ القادمة؟", send: "إرسال بالبريد", steps: [["أضف الفيديو", "انسخ رابط يوتيوب والصقه، أو استعمل زر اللصق."], ["اختر اللغة", "حدد لغة الترجمة ثم اضغط ترجم الفيديو."], ["شاهد", "يُفتح التشغيل عند الجاهزية. المس لإظهار الأزرار، وانقر مرتين على الجانبين لتخطي 10 ثوانٍ."], ["خصص المشاهدة", "عدل حجم الخط والتزامن من أيقونة التعديل، أو استعمل وضع التركيز."], ["ارجع متى شئت", "الترجمات المحفوظة تُفتح من قائمتك، ويمكنك حذف أي منها بأيقونة السلة."]], intro: "فكرة أو مشكلة أو شراكة: نقرأ كل رسالة.", back: "رجوع", hello: "السلام عليكم فريق Understand،", regards: "مع خالص التقدير،" },
};

type Props = { open: boolean; onClose: () => void; onNew: () => void; onHistory: () => void };

export function AppSidebar({ open, onClose, onNew, onHistory }: Props) {
  const { interfaceLanguage, direction, toggleLanguage } = useLanguage();
  const c = copy[interfaceLanguage];
  const [view, setView] = useState<"menu" | "help" | "contact">("menu");
  const [name, setName] = useState("");
  const [topic, setTopic] = useState(0);
  const [message, setMessage] = useState("");

  const [theme, setTheme] = useState(getTheme);
  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  };
  const close = () => { setView("menu"); onClose(); };
  const run = (action: () => void) => () => { close(); action(); };
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const subject = `Understand | ${c.topics[topic]}`;
    const line = "────────────────────";
    const text = message.trim();
    const sender = name.trim();
    const sections = interfaceLanguage === "ar"
      ? [c.hello, `تحية طيبة وبعد،`, `أنا ${sender}، أستعمل تطبيق Understand وأود أن أشارككم رأيي للمساهمة في تطوير النسخ القادمة.`, line, `${c.topic}: ${c.topics[topic]}`, line, `التفاصيل:\n${text}`, `ما الذي سيتحسن في تجربتي:\n• `, `مدى أهمية الأمر بالنسبة لي (عادي / مهم / عاجل):\n• `, `معلومات إضافية (الهاتف، إصدار أندرويد، رابط الفيديو إن وجد):\n• `, line, `شكراً لكم على وقتكم وجهودكم في تطوير التطبيق، ويسعدني تلقي ردكم.`, `${c.regards}\n${sender}`]
      : [c.hello, `I hope this message finds you well.`, `My name is ${sender}. I use Understand and would like to share feedback to help shape its upcoming versions.`, line, `${c.topic}: ${c.topics[topic]}`, line, `Details:\n${text}`, `How this would improve my experience:\n• `, `Importance to me (nice to have / important / urgent):\n• `, `Additional information (phone model, Android version, video link if relevant):\n• `, line, `Thank you for your time and for the work you put into the app. I look forward to hearing from you.`, `${c.regards}\n${sender}`];
    const body = sections.join("\n\n");
    window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };
  const share = () => {
    void navigator.share({ title: "Understand", text: `Understand: ${interfaceLanguage === "ar" ? "المعرفة بكل لغة" : "Knowledge in every language"}` }).catch(() => undefined);
  };

  const items = [
    { icon: PlusCircle, label: c.add, action: run(onNew) },
    { icon: History, label: c.history, action: run(onHistory) },
    { icon: CircleHelp, label: c.help, action: () => setView("help") },
    { icon: theme === "dark" ? Sun : Moon, label: theme === "dark" ? (interfaceLanguage === "ar" ? "الوضع الفاتح" : "Light mode") : interfaceLanguage === "ar" ? "الوضع الداكن" : "Dark mode", action: toggleTheme },
    { icon: Languages, label: c.lang, action: toggleLanguage },
    ...("share" in navigator ? [{ icon: Share2, label: c.share, action: share }] : []),
    { icon: Mail, label: c.contact, action: () => setView("contact") },
  ];

  return (
    <div className={`g-drawer ${open ? "is-open" : ""}`} dir={direction} aria-hidden={!open}>
      <button type="button" className="g-drawer-shade" onClick={close} aria-label="close" tabIndex={-1} />
      <aside className="g-drawer-panel" role="dialog" aria-label={c.menu}>
        <div className="g-drawer-head">
          <strong className="g-wordmark" dir="ltr">Understand</strong>
          <button type="button" className="g-icon-btn" onClick={close} aria-label="close"><X className="size-4" /></button>
        </div>
        {view !== "menu" && (
          <button type="button" className="g-drawer-back" onClick={() => setView("menu")}><ArrowLeft className="size-4 g-flip" aria-hidden="true" />{c.back}</button>
        )}
        {view === "help" ? (
          <ol className="g-guide">
            {c.steps.map(([title, body]) => <li key={title}><div><strong>{title}</strong>{body}</div></li>)}
          </ol>
        ) : view === "menu" ? (
          <nav>
            {items.map(({ icon: Icon, label, action }) => (
              <button key={label} type="button" className="g-drawer-item" onClick={action}>
                <Icon className="size-5" aria-hidden="true" /><span>{label}</span><ChevronRight className="size-4 g-flip" aria-hidden="true" />
              </button>
            ))}
          </nav>
        ) : (
          <form className="g-contact" onSubmit={send}>
            <h2>{c.title}</h2>
            <p>{c.intro}</p>
            <input className="g-input" placeholder={c.name} aria-label={c.name} value={name} onChange={e => setName(e.target.value)} required />
            <div className="g-topics">
              {c.topics.map((label, index) => (
                <button key={label} type="button" aria-pressed={topic === index} onClick={() => setTopic(index)}>{label}</button>
              ))}
            </div>
            <textarea className="g-input" rows={5} placeholder={c.message} aria-label={c.message} value={message} onChange={e => setMessage(e.target.value)} required maxLength={1000} />
            <label><small dir="ltr">{message.length}/1000</small></label>
            <button type="submit" className="g-btn"><Send className="size-4 g-flip" aria-hidden="true" />{c.send}</button>
          </form>
        )}
        <footer>© 2026 Understand</footer>
      </aside>
    </div>
  );
}
