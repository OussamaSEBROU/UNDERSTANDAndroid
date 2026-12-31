import { deviceId } from "@/lib/api";
import { GlassSheet } from "@/components/GlassSheet";
import { setBackgroundWork } from "@/lib/backgroundTask";
import { DailyMeter } from "@/components/DailyMeter";
import { transcribeVideo } from "@/lib/segments";
import { notifyReady, onSharedLink } from "@/lib/device";
import { setTranslateAgain } from "@/lib/api";
import { AccessForm } from "@/components/AccessForm";
import { checkQuota, postJson, type Quota } from "@/lib/quota";
import { loadPosition } from "@/lib/watchPosition";
import { AppSidebar } from "@/components/AppSidebar";
import { ProcessingSteps } from "@/components/ProcessingSteps";
import { YouTubeStage } from "@/components/YouTubeStage";
import { useLanguage } from "@/contexts/LanguageContext";
import { apiUrl, wakeServer } from "@/lib/api";
import { fetchCaptionUnits, NoCaptionsError } from "@/lib/captions";
import { loadCachedCues, listCachedVideos, removeCachedVideo, saveCachedCues } from "@/lib/cueCache";
import { syncCopy } from "@/lib/i18nSync";
import { mergeProgressiveCues } from "@/lib/progressiveCues";
import { parseSubtitleFile } from "@/lib/subtitleFile";
import { buildCues, runTranslation, type EngineStatus } from "@/lib/translateEngine";
import { getYouTubeVideoId } from "@/lib/youtubeUrl";
import {
  TRANSLATION_LANGUAGES,
  type CaptionUnit,
  type SubtitleCue,
  type TargetLanguageCode,
} from "../../../shared/translation";
import { ArrowRight, ClipboardPaste, FileText, Languages, Loader2, RotateCcw, Focus, Menu, X, ArrowLeft, Trash2, Check, RefreshCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "@/glass.css";

type Phase = "idle" | "fetching" | "translating" | "done" | "official" | "cached" | "legacy" | "queue" | "daily" | "failed";
type Origin = "auto" | "manual" | "server" | "file" | null;

const OFFSET_KEY = "understand:syncOffsetMs";
const INTRO_KEY = "understand:intro:v1";

const readOffset = () => {
  const value = Number(localStorage.getItem(OFFSET_KEY));
  return Number.isFinite(value) ? value : 0;
};

export default function Home() {
  const { direction, interfaceLanguage, t, toggleLanguage } = useLanguage();
  const sc = syncCopy[interfaceLanguage];
  const [url, setUrl] = useState("");
  const [language, setLanguage] = useState<TargetLanguageCode>("en");
  const [videoId, setVideoId] = useState<string | null>(null);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [toDelete, setToDelete] = useState<{ id: string; language: string; title: string } | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [origin, setOrigin] = useState<Origin>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [syncOffsetMs, setSyncOffsetMs] = useState(readOffset);
  const [showIntro, setShowIntro] = useState(() => localStorage.getItem(INTRO_KEY) !== "1");
  const abortRef = useRef<AbortController | null>(null);
  const streamRef = useRef<EventSource | null>(null);
  const playheadMsRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const jobRef = useRef({ id: "", language: "" });
  const selectedLanguage = TRANSLATION_LANGUAGES.find(item => item.code === language) ?? TRANSLATION_LANGUAGES[0];

  useEffect(() => {
    wakeServer();
    return () => {
      abortRef.current?.abort();
      streamRef.current?.close();
    };
  }, []);

  const changeOffset = (value: number) => {
    setSyncOffsetMs(value);
    localStorage.setItem(OFFSET_KEY, String(value));
  };

  const stopAll = () => {
    abortRef.current?.abort();
    streamRef.current?.close();
    abortRef.current = new AbortController();
    return abortRef.current;
  };

  // a video with a missing part stays in the list and only that part is retried next time
  const partialRef = useRef(false);
  const durationRef = useRef({ id: "", seconds: 0 });

  /** No captions anywhere: subtitle the video itself, part by part. */
  const startSegments = async (controller: AbortController, id: string, target: string) => {
    setOrigin(null);
    setPhase("translating");
    setProgress({ done: 0, total: 1 });
    partialRef.current = false;
    try {
      // the player reports the length shortly after it loads
      for (let waited = 0; waited < 40 && !(durationRef.current.id === id && durationRef.current.seconds > 0); waited++) {
        await new Promise(resolve => window.setTimeout(resolve, 500));
      }
      if (controller.signal.aborted) return;
      if (durationRef.current.id !== id) throw new Error("duration");
      const failed = await transcribeVideo({
        videoId: id,
        targetLanguage: target,
        seconds: durationRef.current.seconds,
        signal: controller.signal,
        onCues: (next, done, total) => {
          setCues(next);
          setProgress({ done, total });
        },
      });
      if (controller.signal.aborted) return;
      partialRef.current = failed > 0;
      setPhase("done");
    } catch (error) {
      if (!controller.signal.aborted) setPhase("failed");
    }
  };

  const translateUnits = async (units: CaptionUnit[], id: string, controller: AbortController, sourceOrigin: Origin, target = language) => {
    setOrigin(sourceOrigin);
    setPhase("translating");
    setProgress({ done: 0, total: 1 });
    let latest: SubtitleCue[] = [];
    await runTranslation({
      videoId: id,
      targetLanguage: target,
      units,
      signal: controller.signal,
      getPlayheadMs: () => playheadMsRef.current,
      onCues: (next, done, total) => {
        latest = next;
        setCues(next);
        setProgress({ done, total });
      },
      onStatus: (status: EngineStatus) => {
        if (controller.signal.aborted) return;
        if (status === "complete") {
          setPhase("done");
          saveCachedCues(id, target, latest, true);
        } else if (status === "daily") setPhase("daily");
        else if (status === "failed") setPhase("failed");
        else setPhase("translating");
      },
    });
  };

  const startLegacyStream = (controller: AbortController, id: string, target = language) => {
    setPhase("legacy");
    const endpoint = new URL(apiUrl("/api/video/translate-stream"), window.location.origin);
    endpoint.searchParams.set("youtubeUrl", `https://www.youtube.com/watch?v=${id}`);
    endpoint.searchParams.set("targetLanguage", target);
    endpoint.searchParams.set("device", deviceId());
    const stream = new EventSource(endpoint);
    streamRef.current = stream;
    let terminal = false;
    stream.addEventListener("cue", event => {
      if (controller.signal.aborted) return;
      try {
        const cue = (JSON.parse((event as MessageEvent<string>).data) as { cue?: SubtitleCue }).cue;
        if (cue) setCues(previous => mergeProgressiveCues(previous, [cue]));
      } catch {
        // Ignore a partial event.
      }
    });
    stream.addEventListener("complete", () => {
      terminal = true;
      if (!controller.signal.aborted) setPhase("done");
      stream.close();
    });
    stream.addEventListener("waiting", event => {
      terminal = true;
      try {
        const reason = (JSON.parse((event as MessageEvent<string>).data) as { reason?: string }).reason;
        setPhase(reason === "daily" ? "daily" : "queue");
      } catch {
        setPhase("queue");
      }
      stream.close();
    });
    stream.onerror = () => {
      if (terminal || controller.signal.aborted) return;
      setPhase("failed");
      stream.close();
    };
  };

  const [toRedo, setToRedo] = useState<{ id: string; language: string; title: string } | null>(null);
  const redo = () => {
    if (!toRedo) return;
    const target = toRedo.language as TargetLanguageCode;
    setToRedo(null);
    setLanguage(target);
    void begin(`https://youtu.be/${toRedo.id}`, target, true);
  };
  const ownRef = useRef(false);
  const [offer, setOffer] = useState<{ id: string; language: string; cues: typeof cues } | null>(null);
  const takeReady = () => {
    if (!offer) return;
    stopAll();
    jobRef.current = { id: offer.id, language: offer.language };
    localStorage.setItem(`understand:orig:${offer.id}:${offer.language}`, "1");
    partialRef.current = false;
    setLocalError(null);
    setOrigin(null);
    setVideoId(offer.id);
    setCues(offer.cues);
    setPhase("cached");
    setOffer(null);
  };
  const translateNew = () => {
    if (!offer) return;
    const { id, language: target } = offer;
    setOffer(null);
    void begin(`https://youtu.be/${id}`, target as TargetLanguageCode, true);
  };
  const [access, setAccess] = useState<Quota | null>(null);
  const isPaused = async (video: string) => {
    const quota = await checkQuota(video);
    if (quota && !quota.allowed) setAccess(quota);
    return quota?.allowed === false;
  };

  // The server can take seconds to wake up: answer the tap at once and ignore repeats.
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const wakeServer = () => void fetch(apiUrl("/health")).catch(() => undefined);
  useEffect(wakeServer, []);

  const begin = async (rawUrl = url, target = language, again = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      await startTranslation(rawUrl, target, again);
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  };

  const startTranslation = async (rawUrl: string, target: TargetLanguageCode, again: boolean) => {
    const id = getYouTubeVideoId(rawUrl);
    if (!id) {
      setVideoId(null);
      setLocalError(t.invalidLink);
      return;
    }
    // someone already translated it: let the user choose before anything is spent
    if (!again && !loadCachedCues(id, target)) {
      const found = await postJson("/api/original", { videoId: id, language: target }).catch(() => null);
      if (found?.cues) return void setOffer({ id, language: target, cues: found.cues });
    }
    ownRef.current = again;
    setTranslateAgain(again);
    partialRef.current = false;
    const quotaKey = again ? `${id}~${new Date().toISOString().slice(5, 10)}` : id;
    if ((again || !loadCachedCues(id, target)) && (await isPaused(quotaKey))) return;
    const controller = stopAll();
    jobRef.current = { id, language: target };
    setLocalError(null);
    setCues([]);
    setVideoId(id);
    setOrigin(null);
    setProgress({ done: 0, total: 0 });

    const cached = loadCachedCues(id, target);
    if (!again && cached?.complete && cached.cues.length > 0) {
      setCues(cached.cues);
      setPhase("cached");
      return;
    }

    setPhase("fetching");
    try {
      const result = await fetchCaptionUnits(id, target, controller.signal);
      if (controller.signal.aborted) return;
      if (result.alreadyInTarget) {
        setCues(buildCues(result.units, new Map(result.units.map(unit => [unit.id, unit.text]))));
        setOrigin("manual");
        setPhase("official");
        return;
      }
      await translateUnits(result.units, id, controller, result.origin, target);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof NoCaptionsError) void startSegments(controller, id, target);
      else setPhase("failed");
    }
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void begin();
  };

  const showVideo = (value: string) => {
    setUrl(value);
    const id = getYouTubeVideoId(value);
    if (!id || id === videoId) return;
    stopAll();
    setVideoId(id);
    setCues([]);
    setPhase("idle");
    setOrigin(null);
    setLocalError(null);
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) showVideo(text.trim());
    } catch {
      // Clipboard permission denied: the user can paste manually.
    }
  };

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const id = getYouTubeVideoId(url) ?? videoId;
    if (id && (await isPaused(id))) return;
    if (!id) return setLocalError(sc.needVideoFirst);
    const units = parseSubtitleFile(await file.text());
    if (units.length === 0) return setLocalError(sc.fileError);
    const controller = stopAll();
    setLocalError(null);
    setCues([]);
    setVideoId(id);
    jobRef.current = { id, language };
    ownRef.current = true; // an uploaded file stays on this phone, never the shared original
    await translateUnits(units, id, controller, "file");
  };

  const busy = phase === "fetching" || phase === "translating" || phase === "legacy";
  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  const ready = phase === "done" || phase === "official" || phase === "cached";
  useEffect(() => {
    if (!ready) return;
    setUrl(""); // free the field for the next video
    const { id, language: target } = jobRef.current;
    if (phase === "done") notifyReady("Understand", interfaceLanguage === "ar" ? "ترجمتك جاهزة، اضغط للمشاهدة" : "Your translation is ready. Tap to watch.");
    // the first complete translation becomes the original for everyone
    // the phone remembers whether it holds the original: only that copy may go back to the server
    const holds = `understand:orig:${id}:${target}`;
    if (phase === "done") {
      if (!ownRef.current && !partialRef.current) localStorage.setItem(holds, "1");
      else localStorage.removeItem(holds);
    }
    if (id && cues.length > 0 && localStorage.getItem(holds)) void postJson("/api/original/publish", { videoId: id, language: target, cues }).catch(() => undefined);
    if (phase === "done" && id) void postJson("/api/video-info", { video: id, title: localStorage.getItem(`understand:title:${id}`) ?? "", seconds: (cues[cues.length - 1]?.endMs ?? 0) / 1000 }).catch(() => undefined);
    if (id && cues.length > 0) saveCachedCues(id, target, cues, !partialRef.current);
  }, [ready, videoId]);

  useEffect(() => {
    if (videoId) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [videoId]);

  const openSaved = (id: string, target: string) => {
    setLanguage(target as TargetLanguageCode);
    void begin(`https://youtu.be/${id}`, target as TargetLanguageCode);
  };
  const history = listCachedVideos().filter(item => item.id !== videoId);

  const removeSaved = () => {
    if (toDelete) {
      removeCachedVideo(toDelete.id, toDelete.language);
      localStorage.removeItem(`understand:orig:${toDelete.id}:${toDelete.language}`);
      void postJson("/api/removed", { video: toDelete.id, language: toDelete.language }).catch(() => undefined);
    }
    setToDelete(null);
  };

  const goHome = () => {
    stopAll();
    setVideoId(null);
    setCues([]);
    setPhase("idle");
    setUrl("");
    setLocalError(null);
  };

  const sharedRef = useRef((_link: string) => {});
  sharedRef.current = link => {
    setMenuOpen(false);
    setShowIntro(false);
    showVideo(link);
    wakeServer();
  };
  useEffect(() => onSharedLink(link => sharedRef.current(link)), []);

  // Android back button: close what is open, then go home, and only then leave the app.
  const backRef = useRef(() => {});
  backRef.current = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (pickerOpen) setPickerOpen(false);
    else if (offer) setOffer(null);
    else if (toRedo) setToRedo(null);
    else if (access) setAccess(null);
    else if (toDelete) setToDelete(null);
    else if (menuOpen) setMenuOpen(false);
    else if (showIntro) setShowIntro(false);
    else if (isFocusMode) setIsFocusMode(false);
    else if (videoId) goHome();
    else (window as any).Capacitor?.Plugins?.App?.exitApp();
  };
  useEffect(() => {
    const handle = (window as any).Capacitor?.Plugins?.App?.addListener("backButton", () => backRef.current());
    return () => { void Promise.resolve(handle).then((listener: any) => listener?.remove()); };
  }, []);

  useEffect(() => {
    setBackgroundWork(busy, interfaceLanguage === "ar" ? "الترجمة قيد المعالجة…" : "Your translation is being prepared…");
  }, [busy]);

  const stopTranslation = () => {
    stopAll();
    setCues([]);
    setProgress({ done: 0, total: 0 });
    setPhase("idle");
  };

  const statusText: Record<Phase, string | null> = {
    idle: null,
    fetching: sc.stepFetching,
    translating: `${sc.stepTranslating} ${percent}%`,
    done: sc.stepDone,
    official: sc.stepOfficial,
    cached: sc.stepCached,
    legacy: `${sc.stepFallbackAudio} ${t.streamingTranslation}`,
    queue: t.capacityPaused,
    daily: t.dailyCapacity,
    failed: progress.total > 0 ? sc.stepFailedSome : t.translationFailed,
  };

  return (
    <div dir={direction} className="g-app min-h-screen w-full max-w-full overflow-x-clip">
      <div className="g-wallpaper" aria-hidden="true" />

      {showIntro && (
        <div className="g-intro" role="dialog" aria-modal="true">
          <div className="g-glass g-rings g-intro-card">
            <div className="g-logo g-logo-lg" aria-hidden="true"><Languages className="size-9" /></div>
            <h2 className="g-title-sm">{sc.introTitle}</h2>
            <p className="g-muted">{sc.introBody}</p>
            <button type="button" className="g-btn" onClick={() => { localStorage.setItem(INTRO_KEY, "1"); setShowIntro(false); }}>{sc.start}</button>
          </div>
        </div>
      )}

      {pickerOpen && (
        <GlassSheet title={sc.language} dir={interfaceLanguage === "ar" ? "rtl" : "ltr"} onClose={() => setPickerOpen(false)}>
          <div className="g-options" role="radiogroup">
            {TRANSLATION_LANGUAGES.map(item => (
              <button key={item.code} type="button" role="radio" aria-checked={item.code === language} onClick={() => { setLanguage(item.code); setPickerOpen(false); }}>
                <span dir="auto">{item.label}</span>
                {item.code === language && <Check className="size-4" aria-hidden="true" />}
              </button>
            ))}
          </div>
        </GlassSheet>
      )}
      {access && (
        <GlassSheet title={interfaceLanguage === "ar" ? "طلب استعمال إضافي" : "Request more access"} dir={interfaceLanguage === "ar" ? "rtl" : "ltr"} onClose={() => setAccess(null)}>
          <AccessForm quota={access} ar={interfaceLanguage === "ar"} />
        </GlassSheet>
      )}
      {offer && (
        <GlassSheet title={interfaceLanguage === "ar" ? "توجد ترجمة جاهزة" : "A translation is ready"} dir={interfaceLanguage === "ar" ? "rtl" : "ltr"} onClose={() => setOffer(null)}>
          <p className="g-sheet-text">{interfaceLanguage === "ar" ? "استعمالها لا يُحسب من رصيدك اليومي. الترجمة الجديدة تُخصم من رصيدك وتبقى في هاتفك فقط." : "Using it does not count against your daily videos. A new translation counts and stays on your phone only."}</p>
          <div className="g-sheet-actions">
            <button type="button" onClick={translateNew}>{interfaceLanguage === "ar" ? "ترجمة جديدة" : "New translation"}</button>
            <button type="button" onClick={takeReady}>{interfaceLanguage === "ar" ? "استعمال الجاهزة" : "Use ready one"}</button>
          </div>
        </GlassSheet>
      )}
      {toRedo && (
        <GlassSheet title={interfaceLanguage === "ar" ? "إعادة الترجمة" : "Translate again"} dir={interfaceLanguage === "ar" ? "rtl" : "ltr"} onClose={() => setToRedo(null)}>
          <p dir="auto" className="g-sheet-text">{toRedo.title}</p>
          <p className="g-sheet-text">{interfaceLanguage === "ar" ? "ستُترجم من جديد وتُحسب ضمن فيديوهات اليوم العشرين، وتبقى في هاتفك فقط." : "A new translation will be made. It counts as one of today's 20 videos and stays on your phone only."}</p>
          <div className="g-sheet-actions">
            <button type="button" onClick={() => setToRedo(null)}>{interfaceLanguage === "ar" ? "إلغاء" : "Cancel"}</button>
            <button type="button" onClick={redo}><RefreshCw className="size-4" aria-hidden="true" />{interfaceLanguage === "ar" ? "أعد الترجمة" : "Translate"}</button>
          </div>
        </GlassSheet>
      )}
      {toDelete && (
        <GlassSheet title={interfaceLanguage === "ar" ? "حذف الترجمة" : "Delete translation"} dir={interfaceLanguage === "ar" ? "rtl" : "ltr"} onClose={() => setToDelete(null)}>
          <p dir="auto" className="g-sheet-text">{toDelete.title}</p>
          <p className="g-sheet-text">{interfaceLanguage === "ar" ? "ستُحذف من هذا الهاتف فقط." : "It will be removed from this phone only."}</p>
          <div className="g-sheet-actions">
            <button type="button" onClick={() => setToDelete(null)}>{interfaceLanguage === "ar" ? "إلغاء" : "Cancel"}</button>
            <button type="button" className="is-danger" onClick={removeSaved}><Trash2 className="size-4" aria-hidden="true" />{interfaceLanguage === "ar" ? "حذف" : "Delete"}</button>
          </div>
        </GlassSheet>
      )}

      <AppSidebar
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onNew={() => { setUrl(""); window.scrollTo({ top: 0 }); document.getElementById("youtube-url")?.focus(); }}
        onHistory={() => document.querySelector(".g-history")?.scrollIntoView({ behavior: "smooth" })}
      />

      <div className={`g-container ${videoId ? "has-video" : ""}`}>
        {!isFocusMode && (
          <header className="g-hero">
            <DailyMeter ar={interfaceLanguage === "ar"} refresh={`${videoId}:${phase === "done" || phase === "cached"}`} />
            <button type="button" className="g-icon-btn g-hero-menu" onClick={() => setMenuOpen(true)} aria-label="Menu"><Menu className="size-4" aria-hidden="true" /></button>
            {videoId && <button type="button" className="g-icon-btn g-back" onClick={goHome} aria-label={interfaceLanguage === "ar" ? "رجوع" : "Back"}><ArrowLeft className="size-4 g-flip" aria-hidden="true" /></button>}
            <h1 className="g-wordmark" dir="ltr">Understand</h1>
            <p className="g-tagline">{interfaceLanguage === "ar" ? "المعرفة بكل لغة" : "Knowledge in every language"}</p>
            <button type="button" onClick={toggleLanguage} aria-label={t.switchLanguage} title={t.switchLanguage} className="g-icon-btn g-hero-lang">
              <Languages className="size-4" aria-hidden="true" />
              <span className="sr-only">{interfaceLanguage === "ar" ? "EN" : "ع"}</span>
            </button>
          </header>
        )}

        {!isFocusMode && (
          <section className="g-glass g-rings g-card">
            <h2 className="g-title">{sc.pasteTitle}</h2>
            <p className="g-muted">{sc.pasteBody}</p>
            <form onSubmit={submit} className="g-form">
              <label className="sr-only" htmlFor="youtube-url">{t.youtubeUrlLabel}</label>
              <div className="g-input-wrap">
                <input id="youtube-url" value={url} onChange={event => showVideo(event.target.value)} placeholder={t.youtubeUrlPlaceholder} inputMode="url" required className="g-input" dir="ltr" />
                <button type="button" onClick={() => void pasteFromClipboard()} className="g-icon-btn g-input-btn" aria-label={sc.fromClipboard} title={sc.fromClipboard}>
                  <ClipboardPaste className="size-4" aria-hidden="true" />
                </button>
              </div>
              <label className="g-field-label" htmlFor="target-language">{sc.language}</label>
              <button type="button" id="target-language" className="g-input g-select text-start" aria-haspopup="dialog" onClick={() => setPickerOpen(true)}>
                {TRANSLATION_LANGUAGES.find(item => item.code === language)?.label}
              </button>
              <div className="g-actions">
                <button type="submit" disabled={!url.trim() || busy || checking} className="g-btn">
                  {busy || checking ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <ArrowRight className="size-4 g-flip" aria-hidden="true" />}
                  {busy || checking ? t.prepare : t.translate}
                </button>
                <button type="button" className="g-link" onClick={() => fileRef.current?.click()}>
                  <FileText className="size-4" aria-hidden="true" /> {sc.uploadSubtitles}
                </button>
                <input ref={fileRef} type="file" accept=".srt,.vtt,text/vtt,application/x-subrip,text/plain" className="hidden" onChange={event => void onFile(event)} />
              </div>
            </form>
            {localError && <p role="alert" className="g-error">{localError}</p>}
          </section>
        )}

        {!isFocusMode && busy && (
          <section className="g-glass g-card g-status">
            <ProcessingSteps steps={[sc.stepFetching, phase === "legacy" ? sc.stepFallbackAudio : sc.stepTranslating, t.preparingNextSegment]} active={phase === "fetching" ? 0 : phase === "translating" && percent >= 90 ? 2 : 1} detail={phase === "translating" ? `${percent}%` : undefined} />
            <button type="button" className="g-stop" onClick={stopTranslation}><Square className="size-3" aria-hidden="true" />{interfaceLanguage === "ar" ? "إيقاف المعالجة" : "Stop processing"}</button>
          </section>
        )}

        {!isFocusMode && (phase === "failed" || phase === "daily" || phase === "queue") && (
          <section className="g-glass g-card g-status" role="alert">
            <div className="g-status-row">
              <p className="g-status-text">{statusText[phase]}</p>
              {videoId && <button type="button" className="g-icon-btn" onClick={() => void begin(`https://youtu.be/${videoId}`)} aria-label={sc.retry} title={sc.retry}><RotateCcw className="size-4" /></button>}
            </div>
          </section>
        )}

        <section className={isFocusMode ? "g-focus" : "g-glass g-card g-player-card"}>
          <div className="g-player-bar">
            {isFocusMode ? <span className="g-wordmark" dir="ltr">Understand</span> : <p className="g-eyebrow g-eyebrow-dark">{sc.playerTitle}</p>}
            {(videoId || isFocusMode) && (
              <button type="button" className="g-focus-btn" onClick={() => setIsFocusMode(value => !value)}>
                {isFocusMode ? <X className="size-4" aria-hidden="true" /> : <Focus className="size-4" aria-hidden="true" />}
                {isFocusMode ? t.exitFocusMode : t.focusMode}
              </button>
            )}
          </div>
          <YouTubeStage
            videoId={videoId}
            cues={cues}
            subtitleDirection={selectedLanguage.dir}
            isFocusMode={isFocusMode}
            isLocked={!(phase === "done" || phase === "official" || phase === "cached" || (!busy && cues.length > 0))}
            onDurationChange={seconds => { if (videoId && seconds > 0) durationRef.current = { id: videoId, seconds }; }}
            onToggleFocusMode={() => setIsFocusMode(value => !value)}
            syncOffsetMs={syncOffsetMs}
            onSyncOffsetChange={changeOffset}
            onPlayhead={seconds => { playheadMsRef.current = seconds * 1000; }}
          />
        </section>

        {!isFocusMode && history.length > 0 && (
          <section className="g-history">
            <h2>{interfaceLanguage === "ar" ? "ترجماتك السابقة" : "Your translations"}</h2>
            {history.map(item => (
              <div key={`${item.id}:${item.language}`} className="g-glass g-item">
              <button type="button" onClick={() => openSaved(item.id, item.language)}>
                <em className="g-thumb">
                  <img src={`https://i.ytimg.com/vi/${item.id}/maxresdefault.jpg`} onLoad={e => { if (e.currentTarget.naturalWidth <= 120) e.currentTarget.src = `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`; }} alt="" loading="lazy" />
                  {(() => { const seen = loadPosition(item.id); return seen && seen.duration > 0 ? <i style={{ width: `${(seen.time / seen.duration) * 100}%` }} /> : null; })()}
                </em>
                <span dir="auto">{item.title}<small>{TRANSLATION_LANGUAGES.find(l => l.code === item.language)?.label}</small></span>
              </button>
              <button type="button" className="g-icon-btn g-redo" onClick={() => setToRedo(item)} aria-label={interfaceLanguage === "ar" ? "إعادة الترجمة" : "Translate again"}><RefreshCw className="size-4" aria-hidden="true" /></button>
              <button type="button" className="g-icon-btn" onClick={() => setToDelete(item)} aria-label={interfaceLanguage === "ar" ? "حذف" : "Delete"}><Trash2 className="size-4" aria-hidden="true" /></button>
              </div>
            ))}
          </section>
        )}

        {!isFocusMode && <footer className="g-footer" dir="ltr">© 2026 Understand</footer>}
      </div>
    </div>
  );
}
