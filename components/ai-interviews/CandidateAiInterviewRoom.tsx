"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  BrainCircuit,
  Camera,
  CheckCircle2,
  Clock,
  Mic,
  MonitorUp,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import AudioWaveform from "./AudioWaveform";

const MonacoEditor = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[320px] items-center justify-center bg-slate-950 text-sm text-teal-200/80">
      Loading code editor…
    </div>
  ),
});

type Interview = {
  id: number;
  title: string;
  instructions: string;
  duration_minutes: number;
  question_count?: number;
  candidate_name: string;
  job_title: string;
  status: string;
  interview_mode?: "ADAPTIVE" | "FIXED";
  recording_enabled: boolean;
  screen_share_enabled: boolean;
  fullscreen_required: boolean;
  camera_required: boolean;
  microphone_required: boolean;
  face_monitoring_enabled: boolean;
  gaze_monitoring_enabled: boolean;
  face_missing_threshold_seconds?: number;
  answer_audio_enabled?: boolean;
};
type Question = {
  id: number;
  order_number: number;
  question_text: string;
  skill_name: string;
  difficulty: string;
  question_type?: "TECHNICAL" | "CODING";
  starter_code?: string | null;
  coding_language?: string;
  test_cases_json?: Array<{ input: string; expectedOutput: string }>;
};
type Step = "loading" | "intro" | "system" | "interview" | "thanks" | "cancelled" | "error";

declare global {
  interface Window {
    webkitSpeechRecognition?: new () => any;
    SpeechRecognition?: new () => any;
  }
}

export default function CandidateAiInterviewRoom({
  secureToken,
}: {
  secureToken?: string;
}) {
  const [step, setStep] = useState<Step>("loading");
  const [interview, setInterview] = useState<Interview | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [current, setCurrent] = useState(0);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [browserWarning, setBrowserWarning] = useState("");
  const [consent, setConsent] = useState(false);
  const [timeLeft, setTimeLeft] = useState(0);
  const [warning, setWarning] = useState("");
  const [timeUp, setTimeUp] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [cameraLive, setCameraLive] = useState(true);
  const [micLive, setMicLive] = useState(true);
  const [mediaVersion, setMediaVersion] = useState(0);

  const [backgroundAnalyser, setBackgroundAnalyser] = useState<AnalyserNode | null>(null);
  const [scrambledWaveform, setScrambledWaveform] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmSkip, setConfirmSkip] = useState(false);
  // Code editor state for CODING questions
  const [codeAnswer, setCodeAnswer] = useState("");
  const [isRunningCode, setIsRunningCode] = useState(false);
  const [codeResults, setCodeResults] = useState<any[]>([]);
  const mediaRef = useRef<MediaStream | null>(null);
  const screenRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const answerAudioRecorderRef = useRef<MediaRecorder | null>(null);
  const answerAudioChunksRef = useRef<Blob[]>([]);
  const uploadIdRef = useRef("");
  const chunkRef = useRef(0);
  const uploadChain = useRef<Promise<unknown>>(Promise.resolve());
  const recognitionRef = useRef<any>(null);
  const snapshotCapturedRef = useRef(false);
  const resumeQuestionIndexRef = useRef(0);
  const startedAt = useRef<number | null>(null);
  const deadlineRef = useRef<number | null>(null);
  const questionStartedAt = useRef<number | null>(null);
  const captureDesktopSnapshotRef = useRef<() => Promise<void>>(async () => {});
  const hiddenAtRef = useRef<number | null>(null);
  const blurAtRef = useRef<number | null>(null);

  const captureIncidentSnapshot = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      fetch("/api/ai-interview/incident-snapshot", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      }).catch(console.error);
    }, "image/jpeg", 0.7);
  }, []);

  // Random snapshot interval
  useEffect(() => {
    if (step !== "interview") return;
    const interval = setInterval(() => {
      // randomly 20% chance every 15 seconds -> on avg once per ~75 seconds
      if (Math.random() < 0.20) {
        captureIncidentSnapshot();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [step, captureIncidentSnapshot]);

  const loadState = useCallback(async () => {
    const r = await fetch("/api/ai-interview/state", { cache: "no-store" });
    const text = await r.text();
    let d;
    try {
      d = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(r.status >= 400 ? `Error ${r.status}: ${text || r.statusText}` : "Invalid response from server");
    }
    if (!r.ok) throw new Error(d.error || "Unable to load interview");
    setInterview(d.interview);
    const loadedQuestions: Question[] = d.questions || [];
    const completedIds = new Set(
      (d.answers || [])
        .filter((item: any) => item.answer_completed_at)
        .map((item: any) => Number(item.question_id)),
    );
    const firstUnanswered = loadedQuestions.findIndex(
      (item) => !completedIds.has(Number(item.id)),
    );
    resumeQuestionIndexRef.current =
      firstUnanswered >= 0
        ? firstUnanswered
        : Math.max(0, loadedQuestions.length - 1);
    setCurrent(resumeQuestionIndexRef.current);
    setQuestions(loadedQuestions);
    const elapsed = d.interview.started_at
      ? Math.max(
          0,
          Math.floor(
            (Date.now() - new Date(d.interview.started_at).getTime()) / 1000,
          ),
        )
      : 0;
    setTimeLeft(
      Math.max(0, Number(d.interview.duration_minutes) * 60 - elapsed),
    );
    setStep(d.consented ? "system" : "intro");
  }, []);
  const initSession = useCallback(async () => {
    setError("");
    setStep("loading");
    try {
      if (secureToken) {
        const r = await fetch("/api/ai-interview/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: secureToken }),
        });
        const text = await r.text();
        let d;
        try {
          d = text ? JSON.parse(text) : {};
        } catch {
          throw new Error(r.status >= 400 ? `Error ${r.status}: ${text || r.statusText}` : "Invalid response from server");
        }
        if (!r.ok) throw new Error(d.error || "Unable to open interview");
        window.history.replaceState({}, "", "/ai-interview/session");
      }
      await loadState();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to open interview");
      setStep("error");
    }
  }, [secureToken, loadState]);

  useEffect(() => {
    void initSession();
  }, [initSession]);

  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const sendEvent = useCallback(
    (event_type: string, metadata: Record<string, unknown> = {}) => {
      void fetch("/api/ai-interview/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_type,
          occurred_at: new Date().toISOString(),
          evidence_timestamp_seconds: startedAt.current
            ? Math.round((Date.now() - startedAt.current) / 1000)
            : 0,
          question_id: questions[current]?.id || null,
          metadata,
        }),
      }).catch(() => {});
    },
    [questions, current],
  );
  const sendEventRef = useRef(sendEvent);
  sendEventRef.current = sendEvent;
  const captureIncidentSnapshotRef = useRef(captureIncidentSnapshot);
  captureIncidentSnapshotRef.current = captureIncidentSnapshot;
  const finishingRef = useRef(false);
  useEffect(() => {
    if (step !== "interview") return;
    const stopVoice = () => {
      recognitionRef.current?.stop?.();
      recognitionRef.current = null;
      setListening(false);
    };
    let blurTimeout: ReturnType<typeof setTimeout> | null = null;
    let hiddenTimeout: ReturnType<typeof setTimeout> | null = null;
    const hidden = () => {
      if (document.hidden) {
        if (blurTimeout) {
          clearTimeout(blurTimeout);
          blurTimeout = null;
        }
        if (hiddenTimeout) clearTimeout(hiddenTimeout);
        hiddenAtRef.current = Date.now();
        hiddenTimeout = setTimeout(() => {
          if (document.hidden) {
            stopVoice();
            sendEvent("TAB_HIDDEN");
            setWarning("Tab switching was detected and logged for human review.");
          }
        }, 1500);
      } else {
        if (hiddenTimeout) {
          clearTimeout(hiddenTimeout);
          hiddenTimeout = null;
        }
        if (hiddenAtRef.current) {
          const duration = Math.round((Date.now() - hiddenAtRef.current) / 1000);
          if (duration >= 2) sendEvent("TAB_RESTORED", { duration_seconds: duration });
          hiddenAtRef.current = null;
        }
      }
    };
    const blur = () => {
      if (document.hidden) return;
      blurAtRef.current = Date.now();
      if (blurTimeout) clearTimeout(blurTimeout);
      blurTimeout = setTimeout(() => {
        if (document.hidden) return;
        stopVoice();
        sendEvent("WINDOW_BLUR");
        setWarning("Window focus loss was detected and logged for human review.");
      }, 3500);
    };
    const focus = () => {
      if (blurTimeout) {
        clearTimeout(blurTimeout);
        blurTimeout = null;
      }
      if (blurAtRef.current) {
        const duration = Math.round((Date.now() - blurAtRef.current) / 1000);
        if (duration >= 3.5) {
          sendEvent("WINDOW_FOCUS", { duration_seconds: duration });
        }
        blurAtRef.current = null;
      }
    };
    const fullscreen = () => {
      if (interview?.fullscreen_required && !document.fullscreenElement) {
        stopVoice();
        sendEvent("FULLSCREEN_EXIT");
        setWarning(
          "Fullscreen was exited. Voice input has been paused. Return to fullscreen before continuing.",
        );
      }
    };
    const offline = () => sendEvent("CONNECTION_LOST");
    const online = () => sendEvent("CONNECTION_RESTORED");
    const isEditableTarget = (target: EventTarget | null) =>
      target instanceof Element &&
      Boolean(target.closest(".monaco-editor, textarea, input"));
    const copy = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      const text = document.getSelection()?.toString() || "";
      sendEvent("COPY_ATTEMPT", { text: text.substring(0, 1000) });
      setWarning("Copying text outside your answer box is flagged for human review.");
    };
    const paste = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text") || "";
      sendEvent("PASTE_ATTEMPT", { text: text.substring(0, 1000) });
      setWarning("Pasting text outside your answer box is flagged for human review.");
    };
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmSkip(false);
        setShowCancelConfirm(false);
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      // Block F12, Ctrl/Cmd+Shift+I/J, Ctrl/Cmd+U
      if (
        e.key === "F12" ||
        (mod && e.shiftKey && (e.key === "I" || e.key === "J" || e.key === "i" || e.key === "j")) ||
        (mod && (e.key === "U" || e.key === "u"))
      ) {
        e.preventDefault();
        setWarning("Developer tools are prohibited during the exam.");
      }
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    document.addEventListener("fullscreenchange", fullscreen);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    document.addEventListener("copy", copy);
    document.addEventListener("paste", paste);
    document.addEventListener("keydown", keydown);
    return () => {
      if (blurTimeout) clearTimeout(blurTimeout);
      if (hiddenTimeout) clearTimeout(hiddenTimeout);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      document.removeEventListener("fullscreenchange", fullscreen);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      document.removeEventListener("copy", copy);
      document.removeEventListener("paste", paste);
      document.removeEventListener("keydown", keydown);
    };
  }, [step, sendEvent, interview]);
  useEffect(() => {
    captureDesktopSnapshotRef.current = captureDesktopSnapshot;
  });
  useEffect(() => {
    if (step !== "interview") return;
    if (deadlineRef.current == null) {
      deadlineRef.current = Date.now() + timeLeft * 1000;
    }
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.round(((deadlineRef.current || Date.now()) - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        setTimeUp(true);
      }
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  useEffect(() => {
    if (step !== "interview" || !interview?.screen_share_enabled) return;
    const timer1 = setTimeout(() => void captureDesktopSnapshotRef.current(), 3000);
    const interval = setInterval(() => void captureDesktopSnapshotRef.current(), 45000 + Math.random() * 30000); // 45-75 seconds
    return () => {
      clearTimeout(timer1);
      clearInterval(interval);
    };
  }, [step, interview?.screen_share_enabled]);
  useEffect(() => {
    if (step !== "interview") return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    const heartbeat = setInterval(() => {
      void fetch("/api/ai-interview/heartbeat", { method: "POST" }).catch(
        () => {},
      );
    }, 15000);
    return () => {
      window.removeEventListener("beforeunload", warn);
      clearInterval(heartbeat);
    };
  }, [step]);
  useEffect(() => {
    if (videoRef.current && mediaRef.current) {
      videoRef.current.srcObject = mediaRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [step, preparing, mediaVersion]);
  useEffect(() => {
    if (
      step !== "interview" ||
      !interview?.face_monitoring_enabled ||
      !videoRef.current
    )
      return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    type FaceDetectorHandle = {
      detectForVideo: (
        video: HTMLVideoElement,
        time: number,
      ) => {
        faceLandmarks?: Array<Array<{ x: number; y: number; z?: number }>>;
      };
      close: () => void;
    };
    let detector: FaceDetectorHandle | null = null;
    let noFaceSince = 0,
      multipleSince = 0,
      awaySince = 0,
      lastAwayEvent = 0,
      noFaceLogged = false,
      multipleLogged = false;
    void (async () => {
      try {
        const vision = await import("@mediapipe/tasks-vision");
        if (cancelled) return;
        const files = await vision.FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm",
        );
        if (cancelled) return;
        const modelUrl =
          "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
        let created: FaceDetectorHandle | null = null;
        try {
          created = await vision.FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: modelUrl, delegate: "GPU" },
            runningMode: "VIDEO",
            numFaces: 2,
            minFaceDetectionConfidence: 0.55,
            minTrackingConfidence: 0.55,
          });
        } catch {
          if (cancelled) return;
          created = await vision.FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" },
            runningMode: "VIDEO",
            numFaces: 2,
            minFaceDetectionConfidence: 0.55,
            minTrackingConfidence: 0.55,
          });
        }
        if (cancelled) {
          created?.close();
          return;
        }
        detector = created;
        timer = setInterval(() => {
          const video = videoRef.current;
          if (cancelled || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || !detector) return;
          let faces: Array<Array<{ x: number; y: number; z?: number }>> = [];
          try {
            const now = performance.now();
            faces = detector.detectForVideo(video, now).faceLandmarks || [];
          } catch {
            return;
          }
          if (faces.length === 0) {
            if (!noFaceSince) noFaceSince = Date.now();
            if (
              !noFaceLogged &&
              Date.now() - noFaceSince >
                Math.max(3, interview.face_missing_threshold_seconds || 5) *
                  1000
            ) {
              sendEventRef.current("FACE_NOT_VISIBLE", { approximate: true });
              noFaceLogged = true;
            }
          } else {
            noFaceSince = 0;
            noFaceLogged = false;
          }
          if (faces.length > 1) {
            if (!multipleSince) multipleSince = Date.now();
            if (!multipleLogged && Date.now() - multipleSince > 2000) {
              sendEventRef.current("MULTIPLE_FACES", { approximate: true });
              multipleLogged = true;
              captureIncidentSnapshotRef.current();
              setWarning("Multiple faces detected and flagged for human review.");
            }
          } else {
            multipleSince = 0;
            multipleLogged = false;
          }
          if (faces.length === 1 && interview.gaze_monitoring_enabled) {
            const points = faces[0];
            const nose = points[1],
              left = points[33],
              right = points[263];
            if (nose && left && right) {
              const eyeWidth = Math.max(0.001, Math.abs(right.x - left.x));
              const offset =
                Math.abs(nose.x - (left.x + right.x) / 2) / eyeWidth;
              const away = offset > 0.22;
              if (away) {
                if (!awaySince) awaySince = Date.now();
                if (
                  Date.now() - awaySince > 2000 &&
                  Date.now() - lastAwayEvent > 5000
                ) {
                  sendEventRef.current("LOOKING_AWAY", {
                    approximate: true,
                    head_offset: Number(offset.toFixed(2)),
                  });
                  lastAwayEvent = Date.now();
                  awaySince = 0;
                }
              } else awaySince = 0;
            }
          }
        }, 500);
      } catch (error) {
        console.warn("Face monitoring unavailable", error);
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      detector?.close();
    };
  }, [
    step,
    interview?.face_monitoring_enabled,
    interview?.gaze_monitoring_enabled,
    interview?.face_missing_threshold_seconds,
  ]);

  // Audio level visualization (avoids falsely flagging normal candidate speech)
  useEffect(() => {
    if (step !== "interview" || !mediaRef.current) return;

    let cancelled = false;
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let checkInterval: ReturnType<typeof setInterval> | null = null;
    let loudCount = 0;

    try {
      const AudioCtor = window.AudioContext || (window as any).webkitAudioContext;
      audioCtx = new AudioCtor();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      source = audioCtx.createMediaStreamSource(mediaRef.current);
      source.connect(analyser);

      setBackgroundAnalyser(analyser);

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      checkInterval = setInterval(() => {
        if (cancelled || !analyser) return;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
        const avg = sum / bufferLength;

        if (avg > 85) {
          loudCount++;
          if (loudCount > 8) {
            setScrambledWaveform(true);
            loudCount = 0;
          }
        } else {
          loudCount = Math.max(0, loudCount - 1);
          if (loudCount === 0) setScrambledWaveform(false);
        }
      }, 500);
    } catch (e) {
      console.warn("Audio analysis unavailable", e);
    }

    return () => {
      cancelled = true;
      if (checkInterval) clearInterval(checkInterval);
      try { source?.disconnect(); } catch {}
      try { analyser?.disconnect(); } catch {}
      setBackgroundAnalyser(null);
      if (audioCtx && audioCtx.state !== "closed") void audioCtx.close().catch(() => {});
    };
  }, [step, mediaVersion]);

  useEffect(
    () => () => {
      if (answerAudioRecorderRef.current && answerAudioRecorderRef.current.state !== "inactive") {
        try { answerAudioRecorderRef.current.stop(); } catch {}
      }
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try { recorderRef.current.stop(); } catch {}
      }
      mediaRef.current?.getTracks().forEach((t) => t.stop());
      screenRef.current?.getTracks().forEach((t) => t.stop());
      try { recognitionRef.current?.stop?.(); } catch {}
      try { window.speechSynthesis?.cancel(); } catch {}
      if (typeof document !== "undefined" && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
    },
    [],
  );

  async function acceptConsent() {
    if (!consent) return;
    setChecking(true);
    setError("");
    try {
      const r = await fetch("/api/ai-interview/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          camera_consent: true,
          microphone_consent: true,
          recording_consent: true,
          screen_share_consent: Boolean(interview?.screen_share_enabled),
          monitoring_consent: true,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setStep("system");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Consent could not be saved");
    } finally {
      setChecking(false);
    }
  }
  async function runChecks() {
    setChecking(true);
    setError("");
    setBrowserWarning("");
    let stage: "media" | "screen" = "media";
    try {
      const ua = navigator.userAgent;
      const isPreferredBrowser = /Chrome|Edg|CriOS|EdgiOS/.test(ua);
      const hasMediaSupport =
        typeof navigator.mediaDevices?.getUserMedia === "function" &&
        typeof MediaRecorder !== "undefined";
      if (!isPreferredBrowser && hasMediaSupport) {
        setBrowserWarning(
          "Chrome or Edge is recommended for the best experience. Your browser supports media recording, so you may continue."
        );
      } else if (!hasMediaSupport) {
        setBrowserWarning(
          "Your browser does not fully support required camera/audio recording. Please switch to Chrome or Edge."
        );
      }
      const needVideo = interview?.camera_required !== false;
      const needAudio = interview?.microphone_required !== false;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: needVideo,
        audio: needAudio,
      });
      let screenStream: MediaStream | null = null;
      if (interview?.screen_share_enabled) {
        stage = "screen";
        try {
          screenStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
          });
        } catch (screenErr) {
          stream.getTracks().forEach((track) => track.stop());
          throw screenErr;
        }
      }
      mediaRef.current?.getTracks().forEach((track) => track.stop());
      mediaRef.current = stream;
      setMediaVersion((v) => v + 1);
      const vTrack = stream.getVideoTracks()[0];
      const aTrack = stream.getAudioTracks()[0];
      setCameraLive(needVideo ? Boolean(vTrack && vTrack.readyState === "live" && !vTrack.muted) : true);
      setMicLive(needAudio ? Boolean(aTrack && aTrack.readyState === "live" && !aTrack.muted) : true);
      if (vTrack) {
        vTrack.addEventListener("ended", () => { setCameraLive(false); sendEvent("CAMERA_DISABLED"); });
        vTrack.addEventListener("mute", () => { setCameraLive(false); sendEvent("CAMERA_MUTED"); });
        vTrack.addEventListener("unmute", () => setCameraLive(true));
      }
      if (aTrack) {
        aTrack.addEventListener("ended", () => { setMicLive(false); sendEvent("MICROPHONE_DISABLED"); });
        aTrack.addEventListener("mute", () => { setMicLive(false); sendEvent("MICROPHONE_MUTED"); });
        aTrack.addEventListener("unmute", () => setMicLive(true));
      }
      if (videoRef.current && needVideo) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      if (screenStream) {
        screenRef.current?.getTracks().forEach((track) => track.stop());
        screenRef.current = screenStream;
        screenStream
          .getVideoTracks()[0]
          ?.addEventListener("ended", () => sendEvent("SCREEN_SHARE_STOPPED"));
      }
      setChecks((value) => ({
        ...value,
        browser: hasMediaSupport,
        camera: needVideo ? stream.getVideoTracks().length > 0 : true,
        microphone: needAudio ? stream.getAudioTracks().length > 0 : true,
        network: navigator.onLine,
        screen: interview?.screen_share_enabled ? Boolean(screenStream) : true,
      }));
    } catch (e) {
      setError(
        stage === "screen"
          ? "Screen sharing permission was denied or cancelled. Please allow screen sharing and retry."
          : "Camera or microphone permission was denied. Allow access and retry the system check.",
      );
      sendEvent("PERMISSION_DENIED", {
        stage,
        message: e instanceof Error ? e.message : "permission denied",
      });
    } finally {
      setChecking(false);
    }
  }
  function playSpeakerTest() {
    try {
      const Context = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new Context();
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      let closed = false;
      const closeCtx = () => {
        if (closed) return;
        closed = true;
        if (ctx.state !== "closed") void ctx.close().catch(() => {});
      };
      oscillator.onended = closeCtx;
      oscillator.start();
      oscillator.stop(ctx.currentTime + 0.35);
      setTimeout(closeCtx, 1000);
      setChecks((value) => ({ ...value, speaker: true }));
    } catch {
      setError("Could not play speaker test tone. Check your audio output and retry.");
    }
  }
  async function captureSnapshot(attempt = 0): Promise<void> {
    if (snapshotCapturedRef.current) return;
    const video = videoRef.current;
    if (
      (!video ||
        video.readyState < 2 ||
        !video.videoWidth ||
        !video.videoHeight) &&
      attempt < 8
    ) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return captureSnapshot(attempt + 1);
    }
    if (!video) {
      sendEvent("SNAPSHOT_FAILED", { reason: "camera_not_ready" });
      return;
    }
    try {
      const maxWidth = 960;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas
        .getContext("2d")
        ?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.86),
      );
      if (!blob) throw new Error("Camera image could not be created");
      const response = await fetch("/api/ai-interview/snapshot", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      });
      if (!response.ok)
        throw new Error(
          (await response.json()).error || "Snapshot upload failed",
        );
      snapshotCapturedRef.current = true;
      sendEvent("SNAPSHOT_CAPTURED", {
        width: canvas.width,
        height: canvas.height,
      });
    } catch (error) {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 750));
        return captureSnapshot(attempt + 1);
      }
      sendEvent("SNAPSHOT_FAILED", {
        reason: error instanceof Error ? error.message : "capture_failed",
      });
    }
  }

  async function captureDesktopSnapshot() {
    if (!interview?.screen_share_enabled || !screenRef.current) return;
    try {
      const video = document.createElement("video");
      video.srcObject = screenRef.current;
      video.muted = true;
      video.playsInline = true;
      
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = reject;
        setTimeout(resolve, 2000); // fallback timeout
      });
      await video.play().catch(() => {});

      const maxWidth = 1920;
      const vWidth = video.videoWidth || 1920;
      const vHeight = video.videoHeight || 1080;
      const scale = Math.min(1, maxWidth / vWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vWidth * scale));
      canvas.height = Math.max(1, Math.round(vHeight * scale));
      
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      video.pause();
      video.srcObject = null;

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.70)
      );
      if (!blob) return;

      await fetch("/api/ai-interview/desktop-snapshot", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      });
    } catch (e) {
      console.warn("Desktop snapshot failed", e);
    }
  }

  function requiredChecksPassed() {
    return [
      "browser",
      "camera",
      "microphone",
      "speaker",
      "network",
      ...(interview?.screen_share_enabled ? ["screen"] : []),
    ].every((key) => checks[key] === true);
  }
  async function beginInterview() {
    if (starting) return;
    if (!requiredChecksPassed()) {
      setError("Run and complete every required system check before starting.");
      return;
    }
    setStarting(true);
    setError("");
    try {
      const checkResponse = await fetch("/api/ai-interview/system-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checks }),
      });
      const checkResult = await checkResponse.json();
      if (!checkResponse.ok)
        throw new Error(
          checkResult.error || "System check could not be verified",
        );
      if (interview?.fullscreen_required && !document.fullscreenElement)
        await document.documentElement.requestFullscreen();
      const r = await fetch("/api/ai-interview/start", { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Interview could not start");
      uploadIdRef.current = d.upload_id;
      startedAt.current = Date.now();
      deadlineRef.current = Date.now() + timeLeft * 1000;
      await beginQuestion(resumeQuestionIndexRef.current);
      setStep("interview");
      if (interview?.recording_enabled && mediaRef.current)
        startRecording(mediaRef.current);
      sendEvent("INTERVIEW_STARTED");
      void captureSnapshot();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Interview could not start");
    } finally {
      setStarting(false);
    }
  }
  function startRecording(stream: MediaStream) {
    if (typeof MediaRecorder === "undefined") {
      setWarning("Browser recording is unavailable. Answers will still be recorded.");
      return;
    }
    const preferred = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ].find((type) => {
      try { return MediaRecorder.isTypeSupported(type); } catch { return false; }
    });
    const recorder = preferred ? new MediaRecorder(stream, { mimeType: preferred }) : new MediaRecorder(stream);
    recorderRef.current = recorder;
    chunkRef.current = 0;
    recorder.onerror = () => {
      setRecording(false);
      sendEvent("RECORDING_INTERRUPTED", { scope: "video_recorder_error" });
    };
    const uploadChunkWithRetry = async (seq: number, blob: Blob) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = await fetch("/api/ai-interview/recording/chunk", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-upload-id": uploadIdRef.current,
            "x-chunk-sequence": String(seq),
          },
          body: blob,
        });
        if (res.ok) return;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
        else throw new Error("Recording upload failed");
      }
    };
    recorder.ondataavailable = (event) => {
      if (!event.data.size) return;
      const seq = chunkRef.current++;
      uploadChain.current = uploadChain.current
        .then(() => uploadChunkWithRetry(seq, event.data))
        .catch(() => {
          sendEvent("RECORDING_INTERRUPTED");
        });
    };
    recorder.start(5000);
    setRecording(true);
  }
  function startAnswerAudioRecording() {
    if (!interview?.answer_audio_enabled || !mediaRef.current) return;
    if (typeof MediaRecorder === "undefined") return;
    const tracks = mediaRef.current.getAudioTracks();
    if (!tracks.length) return;
    const preferred = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
    ].find((type) => {
      try { return MediaRecorder.isTypeSupported(type); } catch { return false; }
    });
    const recorder = preferred
      ? new MediaRecorder(new MediaStream(tracks), { mimeType: preferred })
      : new MediaRecorder(new MediaStream(tracks));
    answerAudioChunksRef.current = [];
    recorder.onerror = () => {
      sendEvent("RECORDING_INTERRUPTED", { scope: "answer_audio_error" });
    };
    recorder.ondataavailable = (event) => {
      if (event.data.size) answerAudioChunksRef.current.push(event.data);
    };
    recorder.start(1000);
    answerAudioRecorderRef.current = recorder;
  }
  async function stopAndUploadAnswerAudio(questionId: number) {
    const recorder = answerAudioRecorderRef.current;
    if (!recorder) return;
    answerAudioRecorderRef.current = null;
    if (recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 1500);
        recorder.addEventListener(
          "stop",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        try {
          recorder.stop();
        } catch {
          clearTimeout(timeout);
          resolve();
        }
      });
    }
    const chunks = answerAudioChunksRef.current.slice();
    answerAudioChunksRef.current = [];
    if (!chunks.length) return;
    const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
    try {
      const response = await fetch("/api/ai-interview/answer/audio", {
        method: "POST",
        headers: {
          "Content-Type": blob.type,
          "x-question-id": String(questionId),
        },
        body: blob,
      });
      if (!response.ok) throw new Error("Answer audio upload failed");
    } catch {
      sendEvent("RECORDING_INTERRUPTED", {
        scope: "answer_audio",
        question_id: questionId,
      });
    }
  }
  async function beginQuestion(index: number) {
    try { recognitionRef.current?.stop?.(); } catch {}
    recognitionRef.current = null;
    setListening(false);
    setCurrent(index);
    setAnswer("");
    // Pre-fill code editor with the question's starter code
    const q = questions[index];
    setCodeAnswer(q?.question_type === "CODING" ? (q.starter_code || "") : "");
    setCodeResults([]);
    questionStartedAt.current = Date.now();
    if (q) {
      const res = await fetch("/api/ai-interview/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          question_id: q.id,
          idempotency_key: `start-${q.id}`,
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || "Could not start question");
      }
      startAnswerAudioRecording();
    }
  }
  function speakQuestion() {
    const q = questions[current];
    if (!q || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(q.question_text);
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(utterance);
  }
  function startDictation() {
    if (listening) {
      try { recognitionRef.current?.stop?.(); } catch {}
      recognitionRef.current = null;
      setListening(false);
      return;
    }
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setError(
        "Live speech transcription is unavailable in this browser. You can type your answer.",
      );
      return;
    }
    setError("");
    const baseAnswer = answer.trim();
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = (typeof navigator !== "undefined" && navigator.language) || "en-US";
    recognition.onstart = () => setListening(true);
    recognition.onresult = (event: any) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++)
        text += `${event.results[i][0].transcript} `;
      setAnswer([baseAnswer, text.trim()].filter(Boolean).join(" "));
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognition.onerror = () => {
      recognitionRef.current = null;
      setListening(false);
      setError(
        "Voice transcription paused or could not hear you. Retry or continue by typing.",
      );
    };
    try {
      recognition.start();
      recognitionRef.current = recognition;
    } catch {
      setError("Could not start voice transcription. You can continue by typing.");
    }
  }
  async function submitAnswer() {
    if (submitting || preparing) return;
    const q = questions[current];
    if (!q) return;
    const isCoding = q.question_type === "CODING";
    const transcript = isCoding
      ? `[CANDIDATE CODE]\n${codeAnswer}\n\n[EXECUTION RESULTS]\n${JSON.stringify(codeResults, null, 2)}`
      : answer;
    try { recognitionRef.current?.stop?.(); } catch {}
    recognitionRef.current = null;
    setListening(false);
    setSubmitting(true);
    setPreparing(interview?.interview_mode === "ADAPTIVE");
    setError("");
    try {
      await stopAndUploadAnswerAudio(q.id).catch(() => {});
      const r = await fetch("/api/ai-interview/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          question_id: q.id,
          transcript,
          duration_seconds: Math.round(
            (Date.now() - (questionStartedAt.current || Date.now())) / 1000,
          ),
          idempotency_key: `complete-${q.id}`,
        }),
      });
      const d = await r.json().catch(() => ({ error: "Server error or connection lost" }));
      if (!r.ok) {
        setError(d.error || "Answer could not be saved");
        return;
      }
      if (d.interview_complete) {
        await finishInterview();
        return;
      }
      if (interview?.interview_mode === "ADAPTIVE" && d.next_question) {
        const next = d.next_question as Question;
        setQuestions((value) =>
          value.some((item) => item.id === next.id) ? value : [...value, next],
        );
        setCurrent(current + 1);
        setAnswer("");
        setCodeAnswer(next.starter_code || "");
        setCodeResults([]);
        questionStartedAt.current = Date.now();
        const startRes = await fetch("/api/ai-interview/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "start",
            question_id: next.id,
            idempotency_key: `start-${next.id}`,
          }),
        });
        if (!startRes.ok) {
          setWarning("Connection issue while starting next question. Please continue carefully.");
        }
        startAnswerAudioRecording();
        return;
      }
      if (current < questions.length - 1) await beginQuestion(current + 1);
      else await finishInterview();
    } catch {
      setError("Network error: Could not submit answer. Please try again.");
    } finally {
      setPreparing(false);
      setSubmitting(false);
    }
  }
  async function skipAnswer() {
    if (submitting || preparing) return;
    setConfirmSkip(false);
    const q = questions[current];
    if (!q) return;
    const transcript = "[Candidate skipped this question]";
    try { recognitionRef.current?.stop?.(); } catch {}
    recognitionRef.current = null;
    setListening(false);
    setSubmitting(true);
    setPreparing(interview?.interview_mode === "ADAPTIVE");
    setError("");
    try {
      await stopAndUploadAnswerAudio(q.id).catch(() => {});
      const r = await fetch("/api/ai-interview/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          question_id: q.id,
          transcript,
          duration_seconds: Math.round((Date.now() - (questionStartedAt.current || Date.now())) / 1000),
          idempotency_key: `skip-${q.id}`,
        }),
      });
      const d = await r.json().catch(() => ({ error: "Server error or connection lost" }));
      if (!r.ok) {
        setError(d.error || "Answer could not be saved");
        return;
      }
      if (d.interview_complete) {
        await finishInterview();
        return;
      }
      if (interview?.interview_mode === "ADAPTIVE" && d.next_question) {
        const next = d.next_question as Question;
        setQuestions((value) => value.some((item) => item.id === next.id) ? value : [...value, next]);
        setCurrent(current + 1);
        setAnswer("");
        setCodeAnswer(next.starter_code || "");
        setCodeResults([]);
        questionStartedAt.current = Date.now();
        const startRes = await fetch("/api/ai-interview/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start", question_id: next.id, idempotency_key: `start-${next.id}` }),
        });
        if (!startRes.ok) {
          setWarning("Connection issue while starting next question. Please continue carefully.");
        }
        startAnswerAudioRecording();
        return;
      }
      if (current < questions.length - 1) await beginQuestion(current + 1);
      else await finishInterview();
    } catch {
      setError("Network error: Could not save skip state.");
    } finally {
      setPreparing(false);
      setSubmitting(false);
    }
  }
  async function finishRecording() {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 3000);
        recorder.addEventListener(
          "stop",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        try {
          recorder.stop();
        } catch {
          clearTimeout(timeout);
          resolve();
        }
      });
    }
    await uploadChain.current.catch(() => {});
    setRecording(false);
    if (interview?.recording_enabled && uploadIdRef.current) {
      try {
        const res = await fetch("/api/ai-interview/recording/finalize", {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upload_id: uploadIdRef.current,
            mime_type: recorder?.mimeType || "video/webm",
            duration_seconds: Math.round((Date.now() - (startedAt.current || Date.now())) / 1000),
          }),
        });
        if (!res.ok) {
          setWarning("Recording finalization had an issue; your saved answers will still be reviewed.");
        }
      } catch {
        setWarning("Recording finalization had a network issue; your saved answers will still be reviewed.");
      }
    }
  }
  async function finishInterview() {
    if (step === "thanks" || finishingRef.current) return;
    finishingRef.current = true;
    try {
      const activeQuestion = questions[current];
      if (activeQuestion) await stopAndUploadAnswerAudio(activeQuestion.id).catch(() => {});
      await finishRecording();

      const completeRes = await fetch("/api/ai-interview/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        body: JSON.stringify({ idempotency_key: `complete-${interview?.id}` }),
      });
      if (!completeRes.ok) {
        const body = await completeRes.json().catch(() => ({}));
        setError(body.error || "Could not finalize interview submission. Please check your connection and retry.");
        return;
      }

      mediaRef.current?.getTracks().forEach((t) => t.stop());
      screenRef.current?.getTracks().forEach((t) => t.stop());
      if (document.fullscreenElement)
        await document.exitFullscreen().catch(() => {});
      setTimeUp(false);
      setStep("thanks");
    } catch {
      setError("Network error while submitting your interview. Please click Submit again.");
    } finally {
      finishingRef.current = false;
    }
  }
  async function cancelInterview(reason: string = "USER_EXIT") {
    if (cancelling || step === "cancelled") return;
    try {
      setCancelling(true);
      recognitionRef.current?.stop?.();
      recognitionRef.current = null;
      setListening(false);
      
      // Fire cancellation immediately so it reaches server even if user closes window during cleanup
      fetch("/api/ai-interview/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        body: JSON.stringify({ reason }),
      }).catch(() => {});

      const activeQuestion = questions[current];
      if (activeQuestion) await stopAndUploadAnswerAudio(activeQuestion.id).catch(() => {});
      await finishRecording().catch(() => {});
      
      mediaRef.current?.getTracks().forEach((t) => t.stop());
      screenRef.current?.getTracks().forEach((t) => t.stop());
      if (document.fullscreenElement)
        await document.exitFullscreen().catch(() => {});
      setStep("cancelled");
      if (reason !== "USER_EXIT") {
        setWarning(`Interview cancelled automatically. Reason: ${reason}`);
      }
    } catch {
      setWarning("Cancellation could not be completed. Please close this window.");
      setShowCancelConfirm(false);
    } finally {
      setCancelling(false);
    }
  }
  const card =
    "rounded-2xl border border-slate-700/70 bg-slate-900/80 p-5 shadow-xl shadow-black/10";
  if (step === "loading")
    return (
      <Shell>
        <div className={`${card} text-center text-slate-300`}>
          Opening your secure interview...
        </div>
      </Shell>
    );
  if (step === "error")
    return (
      <Shell>
        <div role="alert" className={`${card} text-center`}>
          <h1 className="text-xl font-bold text-white">
            Unable to open interview
          </h1>
          <p className="mt-3 text-slate-300">{error}</p>
          <button
            type="button"
            onClick={() => void initSession()}
            className="mt-5 rounded-xl bg-[#0f766e] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#14b8a6] hover:text-slate-950"
          >
            Retry
          </button>
        </div>
      </Shell>
    );
  if (step === "thanks")
    return (
      <Shell>
        <div className={`${card} text-center`}>
          <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-400" />
          <h1 className="mt-4 text-2xl font-bold text-white">
            Interview submitted successfully
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-slate-300">
            Thank you for completing the interview. Your responses have been
            recorded and our recruitment team will review them shortly.
          </p>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            This interview link has been deactivated and cannot be reopened.
          </p>
          {warning && <p className="mt-3 text-sm text-amber-300">{warning}</p>}
        </div>
      </Shell>
    );
  if (step === "cancelled")
    return (
      <Shell>
        <div className={`${card} text-center`}>
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border-2 border-slate-600 text-slate-400">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </div>
          <h1 className="mt-4 text-2xl font-bold text-white">
            Interview cancelled
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-slate-300">
            You have exited the interview. All responses recorded up to this
            point have been saved for review.
          </p>
          {warning && <p className="mx-auto mt-3 max-w-xl text-sm font-semibold text-rose-400">{warning}</p>}
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            This interview link has been deactivated. Please contact the
            recruitment team if you believe this was a mistake.
          </p>
        </div>
      </Shell>
    );
  if (step === "intro")
    return (
      <Shell>
        <div className={`${card} mx-auto max-w-3xl`}>
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-1 h-7 w-7 text-teal-400" />
            <div>
              <h1 className="text-2xl font-bold text-white">
                {interview?.title}
              </h1>
              <p className="mt-1 text-slate-300">
                {interview?.candidate_name} · {interview?.job_title} ·{" "}
                {interview?.duration_minutes} minutes
              </p>
            </div>
          </div>
          <p className="mt-5 whitespace-pre-wrap text-sm leading-6 text-slate-300">
            {interview?.instructions}
          </p>
          <div className="mt-5 rounded-xl border border-slate-700 bg-slate-950/60 p-4 text-sm leading-6 text-slate-300">
            This interview uses your camera and microphone, captures one camera
            snapshot, and may record audio/video. It monitors interview-tab
            visibility, focus, fullscreen, media interruptions, network state,
            face presence, and approximate head direction. These integrity
            signals are approximate and receive human review. No emotion or
            background-application detection is performed.
          </div>
          <label className="mt-5 flex items-start gap-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-1"
            />
            <span>
              I consent to the required camera snapshot, microphone, recording,
              and browser integrity monitoring described above.
            </span>
          </label>
          {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
          <button
            type="button"
            disabled={!consent || checking}
            onClick={() => void acceptConsent()}
            className="mt-5 w-full rounded-xl bg-[#14b8a6] px-5 py-3 font-bold text-slate-950 hover:bg-teal-300 disabled:opacity-40"
          >
            Continue to system check
          </button>
        </div>
      </Shell>
    );
  if (step === "system")
    return (
      <Shell>
        <div className="mx-auto grid max-w-5xl gap-5 lg:grid-cols-2">
          <div className={card}>
            <h1 className="text-xl font-bold text-white">
              Camera and microphone check
            </h1>
            <video
              ref={videoRef}
              aria-label="Camera preview"
              muted
              playsInline
              className="mt-4 aspect-video w-full rounded-xl bg-black object-cover"
            />
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => void runChecks()}
                disabled={checking}
                className="flex-1 rounded-xl bg-[#14b8a6] px-4 py-2.5 font-bold text-slate-950 hover:bg-teal-300 disabled:opacity-50"
              >
                {checking ? "Checking..." : "Run system check"}
              </button>
              <button
                type="button"
                onClick={playSpeakerTest}
                className="rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Test speaker
              </button>
            </div>
            {browserWarning && (
              <p role="status" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                {browserWarning}
              </p>
            )}
            {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
          </div>
          <div className={card}>
            <h2 className="text-xl font-bold text-white">System readiness</h2>
            <div className="mt-4 space-y-3">
              {[
                ["browser", "Browser media support", MonitorUp],
                ["camera", "Camera", Camera],
                ["microphone", "Microphone", Mic],
                ["speaker", "Speaker", Mic],
                ["network", "Network", Wifi],
                ...(interview?.screen_share_enabled
                  ? [["screen", "Screen share", MonitorUp] as any]
                  : []),
              ].map(([key, label, Icon]: any) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-xl border border-slate-700 p-3"
                >
                  <span className="flex items-center gap-2 text-slate-200">
                    <Icon className="h-4 w-4" />
                    {label}
                  </span>
                  <span
                    className={
                      checks[key] ? "text-emerald-400" : "text-slate-500"
                    }
                  >
                    {checks[key] ? "Ready" : "Pending"}
                  </span>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void beginInterview()}
              disabled={!requiredChecksPassed() || starting}
              className="mt-5 w-full rounded-xl bg-emerald-500 px-4 py-3 font-bold text-slate-950 disabled:opacity-40"
            >
              {starting ? "Starting interview..." : "Start interview"}
            </button>
            {!requiredChecksPassed() && (
              <p className="mt-2 text-center text-xs text-slate-400">
                Run the system check and speaker test to continue.
              </p>
            )}
          </div>
        </div>
      </Shell>
    );
  async function runCode() {
    const q = questions[current];
    if (!q || !codeAnswer) return;
    setIsRunningCode(true);
    try {
      const res = await fetch("/api/ai-interview/run-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: q.id,
          code: codeAnswer,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Execution failed");
      setCodeResults(data.results || []);
    } catch (err: any) {
      setCodeResults([{ passed: false, compileError: err.message, runOutput: "", runStdout: "", runStderr: "", exitCode: 1 }]);
    } finally {
      setIsRunningCode(false);
    }
  }

  const q = questions[current];
  const totalQuestions = Math.max(
    1,
    interview?.interview_mode === "ADAPTIVE"
      ? Number(interview.question_count || questions.length)
      : questions.length,
  );
  const progressPct = Math.min(100, Math.round(((current + 1) / totalQuestions) * 100));
  return (
    <Shell>
      {!isOnline && (
        <div role="alert" className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-center text-sm font-semibold text-rose-200">
          You appear to be offline. Reconnect to save your answers and recording.
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <main className={card} aria-busy={preparing || submitting}>
          {preparing ? (
            <div role="status" aria-live="polite" className="py-16 text-center">
              <BrainCircuit className="mx-auto h-12 w-12 animate-pulse text-teal-400" />
              <h1 className="mt-4 text-xl font-bold text-white">
                Analysing your response
              </h1>
              <p className="mt-2 text-slate-300">
                Preparing the next evidence-based question...
              </p>
              <p className="mt-4 text-xs text-slate-500">
                Please keep this interview window open.
              </p>
            </div>
          ) : (
          <>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-300">
            <span>
              {interview?.interview_mode === "ADAPTIVE" && interview?.question_count
                ? `Question ${current + 1} of ${interview.question_count}`
                : `Question ${current + 1} of ${questions.length}`}
            </span>
            <span className={`flex items-center gap-2 ${timeLeft <= 60 ? "font-bold text-rose-300" : ""}`} aria-live="off">
              <Clock className="h-4 w-4" />
              {Math.floor(timeLeft / 60)}:
              {String(timeLeft % 60).padStart(2, "0")}
            </span>
          </div>
          <div
            className="mt-3 h-2 rounded-full bg-slate-800"
            role="progressbar"
            aria-valuenow={current + 1}
            aria-valuemin={1}
            aria-valuemax={totalQuestions}
            aria-label="Interview progress"
          >
            <div
              className="h-full rounded-full bg-teal-400 transition-all"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="mt-6 text-xs font-bold uppercase tracking-[.18em] text-teal-400">
            {q?.skill_name || "Interview"} · {q?.difficulty}
          </div>
          <h1 className="mt-3 text-2xl font-bold leading-9 text-white">
            {q?.question_text}
          </h1>
          <button
            type="button"
            onClick={speakQuestion}
            disabled={speaking}
            className="mt-3 text-sm font-semibold text-teal-300 hover:text-teal-200 disabled:opacity-60"
          >
            {speaking ? "Reading question..." : "Read question aloud"}
          </button>
          {/* Answer area: Monaco for coding, textarea for text */}
          {q?.question_type === "CODING" ? (
            <div className="mt-6 overflow-hidden rounded-xl border border-slate-700">
              <div className="flex items-center justify-between bg-slate-800 px-4 py-2">
                <span className="text-xs font-semibold text-slate-300">
                  Code editor
                  <span className="ml-2 rounded bg-slate-700 px-1.5 py-0.5 font-mono text-teal-300">
                    {q.coding_language || "python"}
                  </span>
                </span>
                <span className="text-xs text-slate-500">Write your solution below</span>
              </div>
              <MonacoEditor
                height="320px"
                language={q.coding_language || "python"}
                value={codeAnswer}
                onChange={(val) => setCodeAnswer(val ?? "")}
                theme="vs-dark"
                options={{
                  fontSize: 14,
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  wordWrap: "on",
                  lineNumbers: "on",
                  automaticLayout: true,
                  tabSize: 4,
                }}
              />
              
              {/* Output Console for Code Execution */}
              {codeResults.length > 0 && (
                <div className="border-t border-slate-700 bg-slate-900 p-4" aria-live="polite">
                  <h3 className="text-xs font-bold text-slate-400 mb-2 uppercase tracking-wider">Execution Results</h3>
                  <div className="space-y-3">
                    {codeResults.map((res, i) => (
                      <div key={i} className={`rounded-lg border p-3 ${res.passed ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-rose-500/30 bg-rose-500/10'}`}>
                        <div className="flex items-center gap-2 mb-2">
                          <span className={`text-sm font-bold ${res.passed ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {res.passed ? "Passed" : "Failed"}
                          </span>
                          <span className="text-xs text-slate-500">
                            Test Case {i + 1}{res.hidden ? " (hidden)" : ""}
                          </span>
                        </div>
                        
                        {!res.hidden && q.test_cases_json && q.test_cases_json.length > 0 && (
                          <div className="grid grid-cols-2 gap-2 mb-2 text-xs font-mono">
                            <div className="bg-slate-950 p-2 rounded">
                              <span className="text-slate-500 block mb-1">Input:</span>
                              <span className="text-slate-300">{res.input || 'none'}</span>
                            </div>
                            <div className="bg-slate-950 p-2 rounded">
                              <span className="text-slate-500 block mb-1">Expected:</span>
                              <span className="text-slate-300">{res.expectedOutput || 'none'}</span>
                            </div>
                          </div>
                        )}
                        
                        {res.compileError && (
                          <div className="mt-2 text-xs font-mono bg-slate-950 p-2 rounded border border-rose-500/50 text-rose-300 overflow-x-auto whitespace-pre">
                            <span className="text-rose-500 block mb-1 font-bold">Compile Error:</span>
                            {res.compileError}
                          </div>
                        )}
                        
                        {(res.runStdout || res.runStderr) && (
                          <div className="mt-2 text-xs font-mono bg-slate-950 p-2 rounded border border-slate-700 text-slate-300 overflow-x-auto whitespace-pre">
                            <span className="text-slate-500 block mb-1 font-bold">Output:</span>
                            {res.runStdout}
                            {res.runStderr && <span className="text-rose-400">{res.runStderr}</span>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <textarea
              aria-label="Your interview answer"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={9}
              className="mt-6 w-full rounded-xl border border-slate-700 bg-slate-950/70 p-4 text-slate-100 outline-none focus:border-teal-400"
              placeholder="Speak or type your answer here..."
            />
          )}
          <div className="mt-3 flex flex-wrap justify-between gap-2">
            {q?.question_type !== "CODING" && (
              <button
                type="button"
                onClick={startDictation}
                aria-pressed={listening}
                className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold ${listening ? "border-rose-400 bg-rose-500/15 text-rose-200" : "border-slate-600 text-white"}`}
              >
                <Mic
                  className={`h-4 w-4 ${listening ? "animate-pulse text-rose-400" : ""}`}
                />
                {listening
                  ? "Listening... click to stop"
                  : "Start voice transcription"}
              </button>
            )}
            {q?.question_type === "CODING" ? (
              <button
                type="button"
                onClick={runCode}
                disabled={isRunningCode || !codeAnswer.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-800 border border-slate-600 px-5 py-2.5 font-bold text-slate-200 disabled:opacity-50 hover:bg-slate-700"
              >
                {isRunningCode ? "Running..." : "Run Code"}
              </button>
            ) : <div />}
            <div className="flex gap-2">
              {!confirmSkip ? (
                <button
                  type="button"
                  onClick={() => setConfirmSkip(true)}
                  disabled={preparing || submitting}
                  className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 disabled:opacity-50"
                >
                  Skip question
                </button>
              ) : (
                <div role="dialog" aria-label="Confirm skip question" className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1">
                  <span className="text-xs font-semibold text-amber-300 mr-2">Are you sure? Score will be 0.</span>
                  <button type="button" disabled={preparing || submitting} onClick={() => void skipAnswer()} className="rounded bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-500 disabled:opacity-50">Confirm Skip</button>
                  <button type="button" disabled={preparing || submitting} onClick={() => setConfirmSkip(false)} className="rounded border border-slate-500 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700 disabled:opacity-50">Cancel</button>
                </div>
              )}
              <button
                type="button"
                onClick={() => void submitAnswer()}
                disabled={preparing || submitting}
                className="rounded-xl bg-[#14b8a6] px-5 py-2.5 font-bold text-slate-950 hover:bg-teal-300 disabled:opacity-50"
              >
                {submitting
                  ? "Submitting..."
                  : interview?.interview_mode === "ADAPTIVE"
                    ? "Submit answer"
                    : current === questions.length - 1
                      ? "Submit interview"
                      : "Save and next"}
              </button>
            </div>
          </div>
          {/* Cancel & Exit — shown below the answer actions */}
          <div className="mt-4 border-t border-slate-800 pt-4">
            {!showCancelConfirm ? (
              <button
                type="button"
                onClick={() => setShowCancelConfirm(true)}
                className="text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-rose-400 transition-colors"
              >
                Cancel exam and exit
              </button>
            ) : (
              <div role="dialog" aria-label="Confirm cancel interview" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4">
                <p className="text-sm font-semibold text-rose-300">
                  Are you sure you want to cancel and exit?
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  All answers recorded so far will be saved, but this interview
                  link will be permanently deactivated.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => void cancelInterview()}
                    className="rounded-lg bg-rose-600 px-4 py-1.5 text-sm font-bold text-white disabled:opacity-50"
                  >
                    {cancelling ? "Exiting..." : "Yes, cancel interview"}
                  </button>
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => setShowCancelConfirm(false)}
                    className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm font-semibold text-slate-200 disabled:opacity-50"
                  >
                    Go back
                  </button>
                </div>
              </div>
            )}
          </div>
          {listening && (
            <p role="status" aria-live="polite" className="mt-2 text-sm font-semibold text-rose-300">
              Microphone is listening. Spoken words will appear in the answer
              box.
            </p>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
          </>
          )}
        </main>
        <aside className={card}>
          <video
            ref={videoRef}
            aria-label="Live candidate camera preview"
            muted
            autoPlay
            playsInline
            className="aspect-video w-full rounded-xl bg-black object-cover"
          />
          <AudioWaveform analyser={backgroundAnalyser} scrambled={scrambledWaveform} />
          <div className="mt-4 space-y-2 text-sm text-slate-300">
            <div className="flex justify-between">
              <span>Camera</span>
              <strong className={cameraLive ? "text-emerald-400" : "text-rose-400"}>
                {cameraLive ? "On" : "Off"}
              </strong>
            </div>
            <div className="flex justify-between">
              <span>Microphone</span>
              <strong className={micLive ? "text-emerald-400" : "text-rose-400"}>
                {micLive ? "On" : "Off"}
              </strong>
            </div>
            <div className="flex justify-between">
              <span>Voice input</span>
              <strong
                className={listening ? "text-rose-400" : "text-slate-500"}
              >
                {listening ? "Listening" : "Idle"}
              </strong>
            </div>
            <div className="flex justify-between">
              <span>Recording</span>
              <strong
                className={recording ? "text-rose-400" : "text-slate-500"}
              >
                {recording ? "Active" : "Off"}
              </strong>
            </div>
            <div className="flex justify-between">
              <span>Network</span>
              <strong className={isOnline ? "text-emerald-400" : "text-rose-400"}>
                {isOnline ? "Online" : "Offline"}
              </strong>
            </div>
          </div>
          {warning && (
            <div role="status" aria-live="polite" className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              {warning}
              <button
                type="button"
                onClick={() => setWarning("")}
                className="mt-2 block font-bold"
              >
                Dismiss
              </button>
            </div>
          )}
          <p className="mt-4 text-xs leading-5 text-slate-500">
            Window switching is recorded and pauses voice input. Browsers cannot
            block operating-system window switching. Face and head-direction
            checks are approximate and reviewed by a person.
          </p>
        </aside>
      </div>

      {/* Time Up Modal */}
      {timeUp && (
        <div role="dialog" aria-modal="true" aria-labelledby="time-up-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-8 shadow-2xl text-center">
            <h2 id="time-up-title" className="text-2xl font-bold text-rose-400 mb-3">Time is Up!</h2>
            <p className="text-slate-300 mb-6">
              The time limit for this exam has been reached. Please submit your answers to complete the interview.
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={async () => {
                if (submitting) return;
                setSubmitting(true);
                try {
                  try { recognitionRef.current?.stop?.(); } catch {}
                  recognitionRef.current = null;
                  setListening(false);
                  const q = questions[current];
                  if (q) {
                    await stopAndUploadAnswerAudio(q.id).catch(() => {});
                    const text =
                      q.question_type === "CODING"
                        ? `[CANDIDATE CODE]\n${codeAnswer}\n\n[EXECUTION RESULTS]\n${JSON.stringify(codeResults, null, 2)}`
                        : answer;
                    if (text.trim()) {
                      await fetch("/api/ai-interview/answer", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        keepalive: true,
                        body: JSON.stringify({
                          action: "complete",
                          question_id: q.id,
                          transcript: text,
                          duration_seconds: Math.round((Date.now() - (questionStartedAt.current || Date.now())) / 1000),
                          idempotency_key: `timeout-${q.id}`,
                        }),
                      }).catch(() => {});
                    }
                  }
                  await finishInterview();
                } finally {
                  setSubmitting(false);
                }
              }}
              className="w-full rounded-xl bg-[#14b8a6] py-3 font-bold text-slate-950 hover:bg-teal-300 transition-colors disabled:opacity-50"
            >
              {submitting ? "Submitting Exam..." : "Submit Exam"}
            </button>
          </div>
        </div>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_#0d3b38,_#041514_50%,_#020c0b)] px-4 py-8 text-white sm:px-6">
      <div className="mx-auto max-w-7xl">
        <div className="mb-7 flex items-center gap-3">
          <div className="rounded-xl bg-[#14b8a6] p-2 text-slate-950">
            <BrainCircuit className="h-6 w-6" />
          </div>
          <div>
            <div className="font-bold">AASTHIX AI Interview</div>
            <div className="text-xs text-teal-200/70">
              Secure candidate assessment
            </div>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
