import { createPortal } from "react-dom";
import { loadPosition, savePosition } from "@/lib/watchPosition";
import { useLanguage } from "@/contexts/LanguageContext";
import { useVideoSync } from "@/hooks/useVideoSync";
import { syncCopy } from "@/lib/i18nSync";
import { clampPlaybackTime, getDoubleTapSeekOffset, getSeekTarget } from "@/lib/playerControls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SubtitleCue } from "../../../shared/translation";
import { Focus, Maximize2, Minimize2, Pause, Play, Settings2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type PlayerInstance = {
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getPlaybackRate: () => number;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  destroy: () => void;
  playVideo: () => void;
  pauseVideo: () => void;
  unloadModule?: (name: string) => void;
  getVideoData?: () => { title?: string };
};

type PlayerReadyEvent = {
  target: PlayerInstance;
};

type YouTubeApi = {
  Player: new (target: HTMLElement, options: Record<string, unknown>) => PlayerInstance;
};

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const hideNativeCaptions = (player: PlayerInstance) => {
  player.unloadModule?.("captions");
  player.unloadModule?.("cc");
};

let apiReady: Promise<YouTubeApi> | null = null;

const loadYouTubeApi = () => {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiReady) return apiReady;

  apiReady = new Promise<YouTubeApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    const finish = () => {
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube player API did not initialize."));
    };
    const priorCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      priorCallback?.();
      finish();
    };

    if (!existing) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => reject(new Error("YouTube player API could not be loaded."));
      document.head.appendChild(script);
    }
  });
  return apiReady;
};

type YouTubeStageProps = {
  videoId: string | null;
  cues: SubtitleCue[];
  subtitleDirection: "rtl" | "ltr";
  isFocusMode: boolean;
  isLocked: boolean;
  onDurationChange: (duration: number) => void;
  onToggleFocusMode: () => void;
  syncOffsetMs: number;
  onSyncOffsetChange: (ms: number) => void;
  onPlayhead?: (seconds: number) => void;
};

type SubtitleSize = "tiny" | "small" | "medium" | "large";

const subtitleSizeClasses: Record<SubtitleSize, string> = {
  tiny: "text-[10px] sm:text-xs md:text-sm",
  small: "text-sm sm:text-base md:text-lg",
  medium: "text-base sm:text-lg md:text-xl",
  large: "text-lg sm:text-xl md:text-2xl",
};

export function YouTubeStage({ videoId, cues, subtitleDirection, isFocusMode, isLocked, onDurationChange, onToggleFocusMode, syncOffsetMs, onSyncOffsetChange, onPlayhead }: YouTubeStageProps) {
  const { t, interfaceLanguage } = useLanguage();
  const sc = syncCopy[interfaceLanguage];
  const playheadRef = useRef(onPlayhead);
  playheadRef.current = onPlayhead;
  const stageRef = useRef<HTMLElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<PlayerInstance | null>(null);
  const lastTouchRef = useRef<{ side: "back" | "forward"; timestamp: number } | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const [subtitleSize, setSubtitleSize] = useState<SubtitleSize>("tiny");
  const [isPlaying, setIsPlaying] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [touchedAt, setTouchedAt] = useState(0);
  const showControls = controlsOpen || !isPlaying || menuOpen;
  const [barHidden, setBarHidden] = useState(false);
  const [focusHost, setFocusHost] = useState<Element | null>(null);
  const reveal = () => { setBarHidden(false); setControlsOpen(true); setTouchedAt(Date.now()); };
  const tapStage = () => {
    if (!showControls) return reveal();
    if (isPlaying) playerRef.current?.pauseVideo();
    else playerRef.current?.playVideo();
    reveal();
  };
  const [isStageFullscreen, setIsStageFullscreen] = useState(false);
  const [playbackTime, setPlaybackTime] = useState(0);
  const [duration, setDuration] = useState(0);
  // Focus mode: subtitles sit under the video, and a double tap on the backdrop hides the progress bar.
  useEffect(() => {
    const host = isFocusMode ? stageRef.current?.closest(".g-focus") ?? null : null;
    setFocusHost(host);
    setBarHidden(false);
    if (!host) return;
    let last = 0;
    const onTap = (event: Event) => {
      const target = event.target as Element;
      if (stageRef.current?.contains(target) || target.closest("button")) return;
      const now = Date.now();
      if (now - last < 350) {
        setBarHidden(value => !value);
        last = 0;
      } else last = now;
    };
    host.addEventListener("pointerup", onTap);
    return () => host.removeEventListener("pointerup", onTap);
  }, [isFocusMode]);

  // Pinch to zoom the picture in focus mode and full screen. Controls and subtitles keep their size.
  const canZoom = isFocusMode || isStageFullscreen;
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pinchedRef = useRef(false);
  useEffect(() => {
    setZoom({ scale: 1, x: 0, y: 0 });
    const stage = stageRef.current;
    if (!stage || !canZoom) return;
    let start: { gap: number; x: number; y: number; zoom: typeof zoom } | null = null;
    const read = (touches: TouchList) => ({
      gap: Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) || 1,
      x: (touches[0].clientX + touches[1].clientX) / 2,
      y: (touches[0].clientY + touches[1].clientY) / 2,
    });
    const down = (event: TouchEvent) => {
      if (event.touches.length === 1) pinchedRef.current = false;
      if (event.touches.length !== 2) return;
      pinchedRef.current = true;
      start = { ...read(event.touches), zoom: zoomRef.current };
    };
    const move = (event: TouchEvent) => {
      if (!start || event.touches.length !== 2) return;
      event.preventDefault();
      const now = read(event.touches);
      const scale = Math.min(4, Math.max(1, (start.zoom.scale * now.gap) / start.gap));
      // two fingers also drag the enlarged picture, never past its edges
      const limit = (value: number, size: number) => Math.max(-(size * (scale - 1)) / 2, Math.min((size * (scale - 1)) / 2, value));
      setZoom({ scale, x: limit(start.zoom.x + now.x - start.x, stage.clientWidth), y: limit(start.zoom.y + now.y - start.y, stage.clientHeight) });
    };
    const up = (event: TouchEvent) => {
      if (event.touches.length < 2) start = null;
    };
    // the fingers leaving after a pinch must not count as a tap
    const swallow = (event: Event) => {
      if (pinchedRef.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    stage.addEventListener("touchstart", down, { passive: true });
    stage.addEventListener("touchmove", move, { passive: false });
    stage.addEventListener("touchend", up);
    stage.addEventListener("touchend", swallow, true);
    stage.addEventListener("click", swallow, true);
    return () => {
      stage.removeEventListener("touchstart", down);
      stage.removeEventListener("touchmove", move);
      stage.removeEventListener("touchend", up);
      stage.removeEventListener("touchend", swallow, true);
      stage.removeEventListener("click", swallow, true);
    };
  }, [canZoom, videoId]);

  const activeCue = useVideoSync(playerRef, cues, { offsetMs: syncOffsetMs });

  const [scrub, setScrub] = useState<number | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const releaseScrub = (value: number) => {
    seekTo(value);
    window.setTimeout(() => setScrub(null), 600);
  };
  const skip = (side: "back" | "forward") => {
    seekBy(getDoubleTapSeekOffset(side));
    setFlash(side === "back" ? "−10" : "+10");
    window.setTimeout(() => setFlash(null), 500);
    reveal();
  };

  // Zen mode: controls fade out shortly after the last touch while playing.
  useEffect(() => {
    if (!isPlaying || menuOpen) return;
    const timer = window.setTimeout(() => setControlsOpen(false), 2500);
    return () => window.clearTimeout(timer);
  }, [isPlaying, menuOpen, touchedAt]);

  useEffect(() => {
    if (isLocked && isPlayerReady) playerRef.current?.pauseVideo();
  }, [isLocked, isPlayerReady]);

  const seekTo = (seconds: number) => {
    const player = playerRef.current;
    if (!player) return;
    const target = clampPlaybackTime(seconds, player.getDuration());
    player.seekTo(target, true);
    setPlaybackTime(target);
  };

  const seekBy = (offsetSeconds: number) => {
    const player = playerRef.current;
    if (!player) return;
    seekTo(getSeekTarget(player.getCurrentTime(), player.getDuration(), offsetSeconds));
  };

  const handleSeekZoneTap = (side: "back" | "forward") => {
    const now = Date.now();
    const lastTap = lastTouchRef.current;
    if (lastTap?.side === side && now - lastTap.timestamp < 320) {
      skip(side);
      lastTouchRef.current = null;
      return;
    }
    lastTouchRef.current = { side, timestamp: now };
  };

  const toggleFullscreen = async () => {
    if (document.fullscreenElement === stageRef.current) {
      await document.exitFullscreen();
      return;
    }
    await stageRef.current?.requestFullscreen();
  };

  useEffect(() => {
    const syncFullscreenState = () => setIsStageFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", syncFullscreenState);
    return () => document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, []);

  useEffect(() => {
    if (!isPlayerReady) return;
    let frame = 0;
    let lastRenderedAt = 0;
    let lastDuration = 0;
    const syncTimeline = (timestamp: number) => {
      const player = playerRef.current;
      if (player && timestamp - lastRenderedAt > 120) {
        const currentTime = player.getCurrentTime();
        const nextDuration = player.getDuration();
        setIsPlaying(player.getPlayerState() === 1);
        if (videoId && player.getPlayerState() === 1) savePosition(videoId, player.getCurrentTime(), nextDuration);
        if (Number.isFinite(currentTime)) {
          setPlaybackTime(currentTime);
          playheadRef.current?.(currentTime);
        }
        if (Number.isFinite(nextDuration) && nextDuration > 0) {
          setDuration(nextDuration);
          if (Math.abs(nextDuration - lastDuration) > 0.01) {
            lastDuration = nextDuration;
            onDurationChange(nextDuration);
          }
        }
        lastRenderedAt = timestamp;
      }
      frame = window.requestAnimationFrame(syncTimeline);
    };
    frame = window.requestAnimationFrame(syncTimeline);
    return () => window.cancelAnimationFrame(frame);
  }, [isPlayerReady, onDurationChange]);

  useEffect(() => {
    if (!videoId || !mountRef.current) return;
    let disposed = false;
    let player: PlayerInstance | null = null;
    setPlayerError(null);
    setIsPlayerReady(false);
    setIsPlaying(false);
    setPlaybackTime(0);
    setDuration(0);
    mountRef.current.replaceChildren();

    void loadYouTubeApi()
      .then(YT => {
        if (disposed || !mountRef.current) return;
        player = new YT.Player(mountRef.current, {
          videoId,
          playerVars: {
            autoplay: 0,
            controls: 0,
            start: loadPosition(videoId)?.time ?? 0,
            disablekb: 1,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            cc_load_policy: 0,
            fs: 0,
            origin: window.location.origin,
            widget_referrer: window.location.origin,
          },
          events: {
            onReady: (event: PlayerReadyEvent) => {
              if (disposed) return;
              playerRef.current = event.target;
              setIsPlayerReady(true);
              hideNativeCaptions(event.target);
            },
            onStateChange: (event: PlayerReadyEvent) => {
              hideNativeCaptions(event.target);
              const title = event.target.getVideoData?.().title;
              if (title) localStorage.setItem(`understand:title:${videoId}`, title);
            },
          },
        });
      })
      .catch(() => {
        if (!disposed) setPlayerError(t.playerLoadError);
      });

    return () => {
      disposed = true;
      player?.destroy();
      playerRef.current = null;
    };
  }, [t.playerLoadError, videoId]);

  return (
    <section ref={stageRef} className={`youtube-stage g-stage relative aspect-video w-full overflow-hidden ${canZoom ? "touch-none [&_button]:touch-none" : "touch-manipulation"}`} aria-label={t.playerLabel} aria-busy={videoId ? !isPlayerReady : undefined}>
      {videoId ? (
        <div className="h-full w-full" style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`, touchAction: canZoom ? "none" : undefined }}>
          <div ref={mountRef} className="h-full w-full [&_iframe]:h-full [&_iframe]:w-full" />
        </div>
      ) : (
        <div className="flex h-full items-center justify-center px-8 text-center">
          <div className="w-full max-w-xl g-empty py-6">
            <div className="flex items-center justify-between font-mono text-[10px] font-bold tracking-[0.22em] text-[#9ec1ff]" dir="ltr">
              <span>00:00:00.000</span>
              <span>{t.captionsReady}</span>
            </div>
            <p className="mt-5 text-2xl font-black leading-tight tracking-tight text-white sm:text-4xl">{t.emptyPlayerTitle}</p>
            <p className="mt-3 text-xs font-semibold leading-relaxed text-white/50">{t.emptyPlayerBody}</p>
            <div className="mt-6 flex items-center gap-2" dir="ltr" aria-hidden="true">
              <span className="h-px w-10 bg-[#9ec1ff]" />
              <span className="h-px flex-1 bg-white/25" />
              <span className="font-mono text-[10px] text-white/45">SUB / 01</span>
            </div>
          </div>
        </div>
      )}
      {playerError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/90 px-8 text-center" role="alert">
          <p className="border-s-2 border-[#9ec1ff] ps-3 text-sm font-semibold leading-relaxed text-white">{playerError}</p>
        </div>
      )}
      {videoId && isPlayerReady && !isLocked && (
        <>
          <button type="button" className="absolute inset-0 z-10 bg-transparent" aria-label={t.playerLabel} onClick={tapStage} />
          {showControls && (
            <button type="button" className="g-chip-btn absolute left-1/2 top-1/2 z-30 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-white" aria-label={isPlaying ? "Pause" : "Play"} onClick={tapStage}>
              {isPlaying ? <Pause className="size-6" /> : <Play className="size-6" />}
            </button>
          )}
          {showControls && (["back", "forward"] as const).map(side => (
            <button key={side} type="button" dir="ltr" className={`g-chip-btn absolute top-1/2 z-30 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-xs font-black text-white ${side === "back" ? "left-[22%]" : "right-[22%]"}`} aria-label={side === "back" ? t.seekBack : t.seekForward} onClick={() => skip(side)}>
              {side === "back" ? "−10" : "+10"}
            </button>
          ))}
          {flash && <span dir="ltr" className={`pointer-events-none absolute top-[28%] z-30 text-lg font-black text-white ${flash === "+10" ? "right-[12%]" : "left-[12%]"}`}>{flash}</span>}
          <div onPointerDown={reveal} onInput={reveal} className={`g-zen ${showControls && !barHidden ? "" : "is-hidden"} absolute inset-x-3 ${isStageFullscreen ? "bottom-20" : "bottom-3"} z-30 flex items-center gap-2 rounded-full bg-black/40 px-3 py-1 backdrop-blur-md sm:inset-x-4`} dir="ltr">
            <input
              type="range"
              min="0"
              max={Math.max(0, duration)}
              step="0.1"
              value={Math.min(scrub ?? playbackTime, Math.max(0, duration))}
              disabled={duration <= 0}
              aria-label={t.videoTimeline}
              className="h-8 touch-none min-w-0 flex-1 cursor-pointer accent-[#9ec1ff] disabled:cursor-not-allowed"
              onChange={event => { const value = Number(event.currentTarget.value); setScrub(value); playerRef.current?.seekTo(value, false); }}
              onPointerUp={event => releaseScrub(Number(event.currentTarget.value))}
              onPointerCancel={event => releaseScrub(Number(event.currentTarget.value))}
              onKeyUp={event => releaseScrub(Number(event.currentTarget.value))}
            />
          </div>
          <div className={`g-zen ${showControls ? "" : "is-hidden"} absolute ${isStageFullscreen ? "top-10" : "top-3"} z-30 ${isStageFullscreen ? "left-3" : "end-3"}`}>
            <DropdownMenu onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button type="button" className="g-chip-btn flex size-11 items-center justify-center rounded-full text-white sm:size-10" aria-label={t.subtitleSettings} title={t.subtitleSettings}>
                  <Settings2 className="size-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 rounded-2xl border-white/25 bg-[#101a33]/90 p-1.5 text-white backdrop-blur-xl">
                <div dir={subtitleDirection}>
                <DropdownMenuLabel className="px-2 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-white/50">{t.subtitleControls}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => seekBy(-10)} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <Undo2 className="size-4" /> {t.seekBack}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => seekBy(10)} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <span className="flex size-4 items-center justify-center text-xs font-black">+10</span> {t.seekForward}
                </DropdownMenuItem>
                <DropdownMenuSeparator className="bg-white/20" />
                <DropdownMenuLabel className="px-2 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-white/50">{sc.syncTitle}: {syncOffsetMs > 0 ? "+" : ""}{syncOffsetMs} {sc.syncMs}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={event => { event.preventDefault(); onSyncOffsetChange(Math.min(3000, syncOffsetMs + 100)); }} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <span className="flex size-4 items-center justify-center text-xs font-black">+</span> {sc.syncLater} (0.1s)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={event => { event.preventDefault(); onSyncOffsetChange(Math.max(-3000, syncOffsetMs - 100)); }} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <span className="flex size-4 items-center justify-center text-xs font-black">−</span> {sc.syncEarlier} (0.1s)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={event => { event.preventDefault(); onSyncOffsetChange(0); }} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <Undo2 className="size-4" /> {sc.syncReset}
                </DropdownMenuItem>
                <DropdownMenuSeparator className="bg-white/20" />
                <DropdownMenuLabel className="px-2 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-white/50">{t.subtitleSizeLabel}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={subtitleSize} onValueChange={value => setSubtitleSize(value as SubtitleSize)}>
                  {([
                    ["tiny", t.subtitleSizeTiny],
                    ["small", t.subtitleSizeSmall],
                    ["medium", t.subtitleSizeMedium],
                    ["large", t.subtitleSizeLarge],
                  ] as const).map(([size, label]) => (
                    <DropdownMenuRadioItem key={size} value={size} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator className="bg-white/20" />
                <DropdownMenuItem onSelect={() => void toggleFullscreen()} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <Maximize2 className="size-4" /> {t.fullscreen}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onToggleFocusMode} className="cursor-pointer text-white focus:bg-white/15 focus:text-white">
                  <Focus className="size-4" /> {isFocusMode ? t.exitFocusMode : t.focusMode}
                </DropdownMenuItem>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <button type="button" className="absolute inset-y-0 start-0 z-20 w-[27%] cursor-default bg-transparent" onClick={reveal} aria-label={t.seekBack} onPointerUp={event => { if (event.pointerType === "touch") handleSeekZoneTap("back"); }} onDoubleClick={() => skip("back")} />
          <button type="button" className="absolute inset-y-0 end-0 z-20 w-[27%] cursor-default bg-transparent" onClick={reveal} aria-label={t.seekForward} onPointerUp={event => { if (event.pointerType === "touch") handleSeekZoneTap("forward"); }} onDoubleClick={() => skip("forward")} />
        </>
      )}
      {isStageFullscreen && (
        <button type="button" className={`g-zen ${showControls ? "" : "is-hidden"} g-chip-btn absolute right-3 top-10 z-40 flex size-11 items-center justify-center rounded-full text-white sm:right-4 sm:size-10`} onClick={() => void toggleFullscreen()} aria-label={t.exitFullscreen} title={t.exitFullscreen}>
          <Minimize2 className="size-4" aria-hidden="true" />
        </button>
      )}
      {activeCue?.translated && (() => {
        const below = !!focusHost && !isStageFullscreen;
        const layer = (
        <div className={below ? "g-focus-subtitle" : "subtitle-layer pointer-events-none absolute inset-x-0 bottom-[13%] z-25 px-3 text-center sm:bottom-[11%] sm:px-14"} dir={subtitleDirection}>
          <p className={`inline rounded-xl bg-black/15 px-3 py-1.5 font-bold leading-snug tracking-normal text-white [text-shadow:0_0_2px_#000,0_1px_3px_#000,0_0_8px_rgba(0,0,0,0.85)] ${subtitleSizeClasses[subtitleSize]}`}>
            {activeCue.translated}
          </p>
        </div>
        );
        return below ? createPortal(layer, focusHost) : layer;
      })()}
      {videoId && isLocked && (
        <div className="absolute inset-0 z-40 bg-cover bg-center" style={{ backgroundImage: `url(https://i.ytimg.com/vi/${videoId}/hqdefault.jpg)` }} />
      )}
    </section>
  );
}
