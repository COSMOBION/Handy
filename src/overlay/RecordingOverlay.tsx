import { listen } from "@tauri-apps/api/event";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./RecordingOverlay.css";
import { commands, events } from "@/bindings";
import type {
  Notice,
  StreamPhase,
  StreamPhaseEvent,
  StreamTextEvent,
  StreamWorkKind,
} from "@/bindings";
import { NoticeBadgeIcon } from "@/components/icons/NoticeBadgeIcon";
import i18n, { syncLanguageFromSettings } from "@/i18n";
import { noticeDisplay } from "@/lib/notices";
import type { ModelStateEvent } from "@/lib/types/events";
import { getLanguageDirection } from "@/lib/utils/rtl";

type OverlayState =
  | "recording"
  | "streaming"
  | "transcribing"
  | "processing"
  | "notice"
  | "live_notice";

const isNoticeState = (state: OverlayState) =>
  state === "notice" || state === "live_notice";

const SLOW_MODEL_LOAD_MS = 2000;
const OVERLAY_FADE_MS = 300;
const NOTICE_PILL_CHROME = 49;

const DEFAULT_CARD_COLOR = "#14161b";
const DEFAULT_WAVE_COLOR = "#7dd3fc";

// 5 harmonic layers: quiet = 1 calm line; medium = 3 lines; loud = 5 interwoven translucent lines
const LAYER_CFG = [
  { freq: 11.0, speed: 1.15, ph: 0.0, ampMul: 1.0, threshold: 0.0, maxOp: 0.58 },
  { freq: 14.5, speed: 1.35, ph: 1.6, ampMul: 0.88, threshold: 0.1, maxOp: 0.36 },
  { freq: 8.5, speed: 0.95, ph: 3.1, ampMul: 0.94, threshold: 0.14, maxOp: 0.32 },
  { freq: 19.0, speed: 1.55, ph: 0.9, ampMul: 0.72, threshold: 0.32, maxOp: 0.22 },
  { freq: 24.0, speed: 1.8, ph: 4.2, ampMul: 0.62, threshold: 0.5, maxOp: 0.16 },
] as const;

const RecordingOverlay: React.FC = () => {
  const { t } = useTranslation();
  const [isVisible, setIsVisible] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [state, setState] = useState<OverlayState>("recording");
  const [captureReady, setCaptureReady] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelLoadSlow, setModelLoadSlow] = useState(false);
  const modelLoadTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const [loadNoticeShown, setLoadNoticeShown] = useState(false);
  const [cardColor, setCardColor] = useState(DEFAULT_CARD_COLOR);
  const [waveColor, setWaveColor] = useState(DEFAULT_WAVE_COLOR);
  const [shimmerActive, setShimmerActive] = useState(false);
  const shimmerTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const cancelTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const [streamText, setStreamText] = useState<StreamTextEvent>({
    committed: "",
    tentative: "",
  });
  const [phase, setPhase] = useState<StreamPhase>("listening");
  const [workKind, setWorkKind] = useState<StreamWorkKind>("transcribing");
  const [elapsed, setElapsed] = useState(0);
  const [session, setSession] = useState(0);
  const [position, setPosition] = useState<"top" | "bottom">("bottom");
  const [overflowing, setOverflowing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [noticeWidth, setNoticeWidth] = useState<number>();
  const noticeProbeRef = useRef<HTMLSpanElement>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout>>();

  // Audio / 5-layer spring-coupled wave refs
  const targetEnergyRef = useRef(0.03);
  const targetRichnessRef = useRef(0);
  const smoothEnergyRef = useRef(0.03);
  const springPosRef = useRef(0.03);
  const springVelRef = useRef(0);
  const smoothRichnessRef = useRef(0);
  const phaseRef = useRef(0);
  const captureReadyRef = useRef(false);
  const waveLayerRefs = useRef<(SVGPathElement | null)[]>([]);

  const capRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const direction = getLanguageDirection(i18n.language);

  useEffect(() => {
    captureReadyRef.current = captureReady;
  }, [captureReady]);

  useEffect(() => {
    const setupEventListeners = async () => {
      // Load initial custom colors
      try {
        const settings = await commands.getAppSettings();
        if (settings.status === "ok") {
          setPosition(
            settings.data.overlay_position === "top" ? "top" : "bottom",
          );
          if (settings.data.overlay_card_color) {
            setCardColor(settings.data.overlay_card_color);
          }
          if (settings.data.overlay_wave_color) {
            setWaveColor(settings.data.overlay_wave_color);
          }
        }
      } catch {
        // Use defaults
      }

      const unlistenColors = await listen<{
        cardColor: string;
        waveColor: string;
      }>("overlay-colors-changed", (event) => {
        if (event.payload.cardColor) setCardColor(event.payload.cardColor);
        if (event.payload.waveColor) setWaveColor(event.payload.waveColor);
      });

      const unlistenNotice = await listen<Notice>("overlay-notice", (event) => {
        clearTimeout(fadeTimerRef.current);
        setNotice(event.payload);
      });

      const unlistenShow = await listen("show-overlay", async (event) => {
        const overlayState = event.payload as OverlayState;
        clearTimeout(fadeTimerRef.current);
        clearTimeout(cancelTimerRef.current);
        setCanceling(false);
        if (!isNoticeState(overlayState)) setNotice(null);

        if (overlayState === "recording" || overlayState === "streaming") {
          setCaptureReady(false);
          targetEnergyRef.current = 0.03;
          targetRichnessRef.current = 0;
          smoothEnergyRef.current = 0.03;
          springPosRef.current = 0.03;
          springVelRef.current = 0;
          setStreamText({ committed: "", tentative: "" });
        }

        await syncLanguageFromSettings();
        try {
          const settings = await commands.getAppSettings();
          if (settings.status === "ok") {
            setPosition(
              settings.data.overlay_position === "top" ? "top" : "bottom",
            );
            if (settings.data.overlay_card_color) {
              setCardColor(settings.data.overlay_card_color);
            }
            if (settings.data.overlay_wave_color) {
              setWaveColor(settings.data.overlay_wave_color);
            }
          }
        } catch {
          // Keep previous settings
        }
        setState(overlayState);
        if (overlayState === "streaming") {
          setPhase("listening");
          setWorkKind("transcribing");
          setElapsed(0);
          setLoadNoticeShown(false);
          setSession((s) => s + 1);
        }
        setIsVisible(true);
      });

      const unlistenHide = await listen("hide-overlay", () => {
        setIsVisible(false);
        setCaptureReady(false);
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = setTimeout(() => {
          setNotice(null);
          setCanceling(false);
          setStreamText({ committed: "", tentative: "" });
        }, OVERLAY_FADE_MS);
      });

      const unlistenReady = await listen("recording-ready", () => {
        setElapsed(0);
        setCaptureReady(true);
      });

      const unlistenLevel = await listen<number[]>("mic-level", (event) => {
        const buckets = event.payload as number[];
        if (!buckets || buckets.length === 0) return;
        let total = 0;
        let high = 0;
        const count = Math.min(16, buckets.length);
        for (let i = 0; i < count; i++) {
          const val = buckets[i] || 0;
          total += val;
          if (i >= 6) high += val;
        }
        const avg = total / count;
        const highAvg = count > 6 ? high / (count - 6) : 0;
        targetEnergyRef.current = Math.min(1, 0.035 + Math.pow(avg, 0.65) * 0.965);
        targetRichnessRef.current = Math.min(1, Math.pow(highAvg, 0.7));
      });

      const unlistenStream = await events.streamTextEvent.listen((event) => {
        setStreamText(event.payload);
      });

      const unlistenPhase = await events.streamPhaseEvent.listen((event) => {
        const payload: StreamPhaseEvent = event.payload;
        setPhase(payload.phase);
        if (payload.kind) setWorkKind(payload.kind);
      });

      const unlistenModel = await listen<ModelStateEvent>(
        "model-state-changed",
        (event) => {
          const type = event.payload.event_type;
          if (type === "loading_started") {
            clearTimeout(modelLoadTimerRef.current);
            setModelLoading(true);
            setModelLoadSlow(false);
            modelLoadTimerRef.current = setTimeout(
              () => setModelLoadSlow(true),
              SLOW_MODEL_LOAD_MS,
            );
          } else if (
            type === "loading_completed" ||
            type === "loading_failed"
          ) {
            clearTimeout(modelLoadTimerRef.current);
            setModelLoading(false);
            setModelLoadSlow(false);
          }
        },
      );

      return () => {
        unlistenColors();
        unlistenNotice();
        unlistenShow();
        unlistenHide();
        unlistenReady();
        unlistenLevel();
        unlistenStream();
        unlistenPhase();
        unlistenModel();
        clearTimeout(modelLoadTimerRef.current);
        clearTimeout(fadeTimerRef.current);
        clearTimeout(shimmerTimerRef.current);
        clearTimeout(cancelTimerRef.current);
      };
    };

    setupEventListeners();
  }, []);

  // 60FPS 5-layer spring-coupled fluid wave engine
  useEffect(() => {
    if (!isVisible) return;
    let rafId = 0;

    const renderWave = () => {
      const targetEnergy = captureReadyRef.current ? targetEnergyRef.current : 0.03;
      const targetRichness = captureReadyRef.current ? targetRichnessRef.current : 0;

      const atkRate = targetEnergy > smoothEnergyRef.current ? 0.5 : 0.16;
      smoothEnergyRef.current =
        smoothEnergyRef.current * (1 - atkRate) + targetEnergy * atkRate;
      smoothRichnessRef.current =
        smoothRichnessRef.current * 0.85 + targetRichness * 0.15;

      const stiffness = 0.24;
      const damping = 0.74;
      springVelRef.current =
        (springVelRef.current +
          (smoothEnergyRef.current - springPosRef.current) * stiffness) *
        damping;
      springPosRef.current = Math.max(
        0.015,
        springPosRef.current + springVelRef.current,
      );

      phaseRef.current += 0.07 + smoothEnergyRef.current * 0.22;

      const W = 180;
      const midY = 11;
      const steps = 68;
      const compressedAmp = Math.pow(springPosRef.current, 0.85) * 8.4;

      for (let l = 0; l < LAYER_CFG.length; l++) {
        const el = waveLayerRefs.current[l];
        if (!el) continue;
        const cfg = LAYER_CFG[l];
        const bloom = Math.max(
          0,
          Math.min(1, (smoothEnergyRef.current - cfg.threshold) / 0.22),
        );
        const op =
          l === 0 ? 0.32 + smoothEnergyRef.current * 0.34 : bloom * cfg.maxOp;
        el.style.opacity = op.toFixed(3);

        if (op < 0.005) {
          el.setAttribute("d", "");
          continue;
        }

        const pts: string[] = [];
        const layerAmp =
          compressedAmp * cfg.ampMul * (l === 0 ? 1 : 0.4 + 0.6 * bloom);

        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = t * W;
          const env = Math.sin(Math.PI * t);
          const bell = Math.pow(env, 1.4);

          const wave =
            Math.sin(t * cfg.freq - phaseRef.current * cfg.speed + cfg.ph) * 0.72 +
            Math.sin(
              t * (cfg.freq * 1.75) -
                phaseRef.current * (cfg.speed * 1.25) +
                cfg.ph * 1.3,
            ) *
              (0.28 * (0.25 + smoothEnergyRef.current * 0.75));

          const y = midY + wave * layerAmp * bell;
          pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(2)}`);
        }
        el.setAttribute("d", pts.join(" "));
      }

      rafId = requestAnimationFrame(renderWave);
    };

    rafId = requestAnimationFrame(renderWave);
    return () => cancelAnimationFrame(rafId);
  }, [isVisible]);

  // Trigger blur-in wave then shimmer on working label
  const transcribingLabel = modelLoading
    ? t("overlay.loadingModel")
    : t("overlay.transcribing");
  const isWorking =
    state === "transcribing" ||
    state === "processing" ||
    (state === "streaming" && phase === "working");
  const activeWorkLabel =
    state === "processing" || (state === "streaming" && workKind === "polishing")
      ? t("overlay.processing")
      : transcribingLabel;

  useEffect(() => {
    clearTimeout(shimmerTimerRef.current);
    setShimmerActive(false);
    if (!isVisible || !isWorking) return;

    const revealMs = activeWorkLabel.length * 24 + 320;
    shimmerTimerRef.current = setTimeout(() => {
      setShimmerActive(true);
    }, revealMs);

    return () => clearTimeout(shimmerTimerRef.current);
  }, [isVisible, isWorking, activeWorkLabel]);

  useEffect(() => {
    if (state !== "streaming" || !isVisible || !captureReady) return;
    const id = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(id);
  }, [state, isVisible, captureReady]);

  useLayoutEffect(() => {
    const el = capRef.current;
    if (!el) return;
    setOverflowing(el.scrollHeight > el.clientHeight + 1);
    if (pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [streamText]);

  useEffect(() => {
    if (modelLoadSlow && state === "streaming") setLoadNoticeShown(true);
  }, [modelLoadSlow, state, session]);

  useEffect(() => {
    pinnedRef.current = true;
    setOverflowing(false);
  }, [session]);

  const shownNotice = notice && isNoticeState(state) ? notice : null;
  const noticeTitle = shownNotice
    ? t(noticeDisplay(shownNotice.code).title)
    : "";

  useLayoutEffect(() => {
    const probe = noticeProbeRef.current;
    if (!probe) return;
    setNoticeWidth(
      Math.ceil(probe.getBoundingClientRect().width) + NOTICE_PILL_CHROME,
    );
  }, [noticeTitle, isVisible]);

  if (!isVisible && !shownNotice && !canceling) return null;

  const handleStreamScroll = () => {
    const el = capRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 16;
  };

  const fmtTime = (s: number) =>
    `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

  const handleCancel = () => {
    if (canceling) return;
    setCanceling(true);
    clearTimeout(cancelTimerRef.current);
    cancelTimerRef.current = setTimeout(() => {
      commands.cancelOperation();
    }, 180);
  };

  const waveform = (
    <div className="sbase-center">
      <svg
        className="sh-wave-svg"
        viewBox="0 0 180 22"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="shWaveGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--s-accent)" stopOpacity="0.05" />
            <stop offset="18%" stopColor="var(--s-accent)" stopOpacity="0.75" />
            <stop offset="50%" stopColor="var(--s-accent-bright)" stopOpacity="1" />
            <stop offset="82%" stopColor="var(--s-accent)" stopOpacity="0.75" />
            <stop offset="100%" stopColor="var(--s-accent)" stopOpacity="0.05" />
          </linearGradient>
          <linearGradient id="shWaveGradGlow" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--s-accent)" stopOpacity="0" />
            <stop offset="25%" stopColor="var(--s-accent)" stopOpacity="0.35" />
            <stop offset="50%" stopColor="var(--s-accent)" stopOpacity="0.5" />
            <stop offset="75%" stopColor="var(--s-accent)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--s-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          ref={(el) => {
            waveLayerRefs.current[4] = el;
          }}
          fill="none"
          stroke="url(#shWaveGradGlow)"
          strokeWidth="0.95"
          strokeLinecap="round"
        />
        <path
          ref={(el) => {
            waveLayerRefs.current[3] = el;
          }}
          fill="none"
          stroke="url(#shWaveGradGlow)"
          strokeWidth="1.05"
          strokeLinecap="round"
        />
        <path
          ref={(el) => {
            waveLayerRefs.current[2] = el;
          }}
          fill="none"
          stroke="url(#shWaveGrad)"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          ref={(el) => {
            waveLayerRefs.current[1] = el;
          }}
          fill="none"
          stroke="url(#shWaveGrad)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          ref={(el) => {
            waveLayerRefs.current[0] = el;
          }}
          fill="none"
          stroke="url(#shWaveGrad)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );

  const cancelBtn = (
    <button
      className={`sx ${canceling ? "clicked" : ""}`}
      aria-label={t("tray.cancel")}
      onClick={handleCancel}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M4 4 L12 12 M12 4 L4 12"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );

  const listeningRow = (showTimer: boolean, showCancel: boolean) => (
    <div className="sbase">
      <div className="sbase-l" />
      {waveform}
      <div className="sbase-r">
        {showTimer && <span className="stimer">{fmtTime(elapsed)}</span>}
        {showCancel && cancelBtn}
      </div>
    </div>
  );

  const workingRow = (label: string, showCancel: boolean) => (
    <div className="sbase">
      <div className="sbase-l" />
      <div className="sbase-center">
        <span className={`swork-label ${shimmerActive ? "shimmer" : ""}`}>
          {shimmerActive
            ? label
            : [...label].map((ch, idx) => (
                <span
                  key={`${label}-${idx}`}
                  className="sh-char"
                  style={{ "--i": idx } as React.CSSProperties}
                >
                  {ch === " " ? "\u00A0" : ch}
                </span>
              ))}
        </span>
      </div>
      <div className="sbase-r">{showCancel && cancelBtn}</div>
    </div>
  );

  const noticeRow = (
    <div className="sbase snotice">
      <NoticeBadgeIcon className="nglyph" />
      <span className="nlabel">{noticeTitle}</span>
    </div>
  );
  const noticeProbe = shownNotice && (
    <span ref={noticeProbeRef} className="nlabel nprobe" aria-hidden="true">
      {noticeTitle}
    </span>
  );
  const noticeClass = shownNotice ? `cnotice level-${shownNotice.level}` : "";
  const dismissNotice = shownNotice
    ? () => commands.dismissOverlayNotice()
    : undefined;

  const stageStyle = {
    "--sh-card-color": cardColor,
    "--sh-wave-color": waveColor,
  } as React.CSSProperties;

  // ---- Live overlay ----
  const liveNotice = state === "live_notice" ? shownNotice : null;
  if (state === "streaming" || liveNotice) {
    const hasText =
      streamText.committed.length > 0 || streamText.tentative.length > 0;
    const working = !liveNotice && phase === "working";
    const noticeText =
      liveNotice && !hasText
        ? (noticeDisplay(liveNotice.code).explanation?.(t) ?? liveNotice.detail)
        : null;
    const loadingNotice = !liveNotice && modelLoadSlow && !working && !hasText;
    const open = liveNotice
      ? hasText || !!noticeText
      : hasText || loadingNotice || (loadNoticeShown && !working);
    const collapsed = working && !hasText;

    return (
      <div dir={direction} className={`ov-stage ${position}`} style={stageStyle}>
        {noticeProbe}
        <div
          key={session}
          className={`scard ${open ? "open" : ""} ${collapsed ? "working" : ""} ${
            !isVisible && !canceling ? "leaving" : ""
          } ${canceling ? "canceling" : ""} ${noticeClass}`}
          style={liveNotice && !open ? { width: noticeWidth } : undefined}
          onClick={dismissNotice}
        >
          <div className="stext">
            <div className="stext-clip">
              <div
                className={`stext-cap ${overflowing ? "overflowing" : ""}`}
                ref={capRef}
                onScroll={handleStreamScroll}
              >
                <p>
                  {loadingNotice && (
                    <span className="sloading">
                      {t("overlay.loadingModel")}
                    </span>
                  )}
                  {noticeText && <span className="ndetail">{noticeText}</span>}
                  <span className="committed">
                    {streamText.committed ? streamText.committed + " " : ""}
                  </span>
                  <span className="tentative">{streamText.tentative}</span>
                  {!working && !loadingNotice && !liveNotice && (
                    <span className="scaret" />
                  )}
                </p>
              </div>
            </div>
          </div>
          {liveNotice
            ? noticeRow
            : working
              ? workingRow(activeWorkLabel, true)
              : listeningRow(open, true)}
        </div>
      </div>
    );
  }

  // ---- Minimal overlay ----
  const working = state === "transcribing" || state === "processing";

  return (
    <div
      dir={direction}
      className={`ov-stage ${position} ov-fade ${isVisible ? "show" : ""}`}
      style={stageStyle}
    >
      {noticeProbe}
      <div
        className={`scard compact ${working && isVisible ? "cworking" : ""} ${
          canceling ? "canceling" : ""
        } ${noticeClass}`}
        style={shownNotice ? { width: noticeWidth } : undefined}
        onClick={dismissNotice}
      >
        {shownNotice
          ? noticeRow
          : working
            ? workingRow(activeWorkLabel, true)
            : listeningRow(false, true)}
      </div>
    </div>
  );
};

export default RecordingOverlay;
