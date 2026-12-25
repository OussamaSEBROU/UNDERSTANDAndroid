import { useLanguage } from "@/contexts/LanguageContext";
import { ChevronRight, CircleHelp, History, Languages, Mail, PlusCircle, Send, Share2, X } from "lucide-react";
import { useState } from "react";

const EMAIL = "oussama.sebrou@gmail.com";

const copy = {
  en: { menu: "Menu", add: "New video", history: "Your translations", help: "How it works", lang: "العربية", share: "Share Understand", contact: "Contact us", title: "Help shape the next version", name: "Your name", topic: "Topic", topics: ["New feature", "Improvement", "Problem report", "Partnership"], message: "What would you like to see next?", send: "Send by email", hint: "Opens your email app. Or write to", hello: "Hello Understand team,", regards: "Kind regards," },
  ar: { menu: "القائمة", add: "فيديو جديد", history: "ترجماتك السابقة", help: "طريقة الاستعمال", lang: "English", share: "شارك التطبيق", contact: "تواصل معنا", title: "ساهم في تطوير النسخة القادمة", name: "الاسم", topic: "الموضوع", topics: ["ميزة جديدة", "تحسين", "إبلاغ عن مشكلة", "شراكة"], message: "ما الذي تود رؤيته في النسخ القادمة؟", send: "إرسال بالبريد", hint: "سيُفتح تطبيق البريد. أو راسلنا على", hello: "السلام عليكم فريق Understand،", regards: "مع خالص التقدير،" },
};

type Props = { open: boolean; onClose: () => void; onNew: () => void; onHistory: () => void; onHelp: () => void };

export function AppSidebar({ open, onClose, onNew, onHistory, onHelp }: Props) {
  const { interfaceLanguage, direction, toggleLanguage } = useLanguage();
  const c = copy[interfaceLanguage];
  const [contact, setContact] = useState(false);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState(0);
  const [message, setMessage] = useState("");

  const close = () => { setContact(false); onClose(); };
  const run = (action: () => void) => () => { close(); action(); };
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const subject = `Understand | ${c.topics[topic]}`;
    const body = `${c.hello}\n\n${c.topic}: ${c.topics[topic]}\n\n${message.trim()}\n\n${c.regards}\n${name.trim()}`;
    window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };
  const share = () => {
    void navigator.share({ title: "Understand", text: `Understand: ${interfaceLanguage === "ar" ? "المعرفة بكل لغة" : "Knowledge in every language"}` }).catch(() => undefined);
  };

  const items = [
    { icon: PlusCircle, label: c.add, action: run(onNew) },
    { icon: History, label: c.history, action: run(onHistory) },
    { icon: CircleHelp, label: c.help, action: run(onHelp) },
    { icon: Languages, label: c.lang, action: toggleLanguage },
    ...("share" in navigator ? [{ icon: Share2, label: c.share, action: share }] : []),
    { icon: Mail, label: c.contact, action: () => setContact(true) },
  ];

  return (
    <div className={`g-drawer ${open ? "is-open" : ""}`} dir={direction} aria-hidden={!open}>
      <button type="button" className="g-drawer-shade" onClick={close} aria-label="close" tabIndex={-1} />
      <aside className="g-drawer-panel" role="dialog" aria-label={c.menu}>
        <div className="g-drawer-head">
          <strong className="g-wordmark" dir="ltr">Understand</strong>
          <button type="button" className="g-icon-btn" onClick={close} aria-label="close"><X className="size-4" /></button>
        </div>
        {!contact ? (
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
            <input className="g-input" placeholder={c.name} aria-label={c.name} value={name} onChange={e => setName(e.target.value)} required />
            <div className="g-topics">
              {c.topics.map((label, index) => (
                <button key={label} type="button" aria-pressed={topic === index} onClick={() => setTopic(index)}>{label}</button>
              ))}
            </div>
            <textarea className="g-input" rows={5} placeholder={c.message} aria-label={c.message} value={message} onChange={e => setMessage(e.target.value)} required />
            <button type="submit" className="g-btn"><Send className="size-4 g-flip" aria-hidden="true" />{c.send}</button>
            <p>{c.hint} <span dir="ltr">{EMAIL}</span></p>
          </form>
        )}
        <footer>© 2026 Understand</footer>
      </aside>
    </div>
  );
}
