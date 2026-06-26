"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Stage = "idle" | "transcribing" | "summarizing" | "done" | "error";

type MeetingStatus = "processing" | "done" | "error";

type ResultData = {
  transcript: string;
  translation: string;
  summary: string;
  actionItems: string[];
  detectedLanguage?: string;
  notes: string;
};

type MeetingRecord = {
  id: string;
  createdAt: string;
  fileName: string | null;
  detectedLanguage: string | null;
  targetLanguage: string | null;
  transcript: string;
  translation: string | null;
  summary: string | null;
  actionItems: string[];
  notes: string;
  status: MeetingStatus;
  error: string | null;
};

const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "ar", label: "Arabic" },
  { code: "hi", label: "Hindi" },
  { code: "zh", label: "Chinese" },
  { code: "pt", label: "Portuguese" },
  { code: "ru", label: "Russian" },
  { code: "ja", label: "Japanese" },
];

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const s = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
}

export default function Home() {
  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState<string>("");
  const [result, setResult] = useState<ResultData | null>(null);
  const [targetLanguage, setTargetLanguage] = useState("en");
  const [activeTab, setActiveTab] = useState<"transcript" | "summary" | "notes">(
    "transcript"
  );

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioFileName, setAudioFileName] = useState<string>("");
  const [retranslating, setRetranslating] = useState(false);

  // Live (real-time) caption preview while recording, via the browser's
  // built-in SpeechRecognition. This is a fast preview only; the accurate
  // final transcript is still produced by the server (Groq Whisper) on stop.
  const [liveCaption, setLiveCaption] = useState("");
  const [liveSupported, setLiveSupported] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  const liveFinalRef = useRef<string>("");
  const recognizingRef = useRef(false);

  // History (persisted in SQLite via /api/meetings)
  const [history, setHistory] = useState<MeetingRecord[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);

  // Editing transcript + per-meeting notes.
  const [editing, setEditing] = useState(false);
  const [editTranscript, setEditTranscript] = useState("");
  const [editTranslation, setEditTranslation] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [notes, setNotes] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);

  // Background-processing poll bookkeeping.
  const watchedIdRef = useRef<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/meetings");
      if (!res.ok) return;
      const data = await res.json();
      setHistory(Array.isArray(data.meetings) ? data.meetings : []);
    } catch {
      /* ignore — history is non-critical */
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const busy = stage === "transcribing" || stage === "summarizing";

  const stageLabel = useMemo(() => {
    switch (stage) {
      case "transcribing":
        return "Transcribing audio…";
      case "summarizing":
        return "Translating & summarizing…";
      default:
        return "";
    }
  }, [stage]);

  const resetTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  // Load a meeting record into the results view + notes.
  const applyMeeting = useCallback((m: MeetingRecord) => {
    setResult({
      transcript: m.transcript,
      translation: m.translation || "",
      summary: m.summary || "",
      actionItems: m.actionItems || [],
      detectedLanguage: m.detectedLanguage || undefined,
      notes: m.notes || "",
    });
    setNotes(m.notes || "");
    setNotesDirty(false);
    setEditing(false);
    if (m.targetLanguage) setTargetLanguage(m.targetLanguage);
    setCurrentId(m.id);
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    watchedIdRef.current = null;
  }, []);

  // Poll a meeting until it finishes processing. Because the work runs on the
  // server, this keeps catching up even if the page was closed and reopened.
  const pollMeeting = useCallback(
    (id: string) => {
      watchedIdRef.current = id;
      const tick = async () => {
        if (watchedIdRef.current !== id) return;
        try {
          const res = await fetch(`/api/meetings/${id}`);
          if (res.ok) {
            const m: MeetingRecord = await res.json();
            if (watchedIdRef.current !== id) return;
            if (m.status === "processing") {
              setStage(m.transcript ? "summarizing" : "transcribing");
              void refreshHistory();
            } else if (m.status === "error") {
              setError(m.error || "Processing failed.");
              setStage("error");
              watchedIdRef.current = null;
              void refreshHistory();
              return;
            } else {
              applyMeeting(m);
              setActiveTab("transcript");
              setStage("done");
              watchedIdRef.current = null;
              void refreshHistory();
              return;
            }
          }
        } catch {
          /* transient — keep polling */
        }
        if (watchedIdRef.current === id) {
          pollTimerRef.current = setTimeout(tick, 2500);
        }
      };
      void tick();
    },
    [refreshHistory, applyMeeting]
  );

  const processAudio = useCallback(
    async (audio: Blob, fileName: string) => {
      setError("");
      setResult(null);
      setNotes("");
      setEditing(false);
      setActiveTab("transcript");
      setStage("transcribing");

      try {
        // Hand the audio to the server, which processes it in the background
        // and returns an id immediately. We then poll for the result.
        const form = new FormData();
        form.append("audio", audio, fileName);
        form.append("targetLanguage", targetLanguage);

        const res = await fetch("/api/process", { method: "POST", body: form });
        if (!res.ok) {
          throw new Error((await res.text()) || "Could not start processing.");
        }
        const data = await res.json();
        setCurrentId(data.id);
        void refreshHistory();
        pollMeeting(data.id);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
        setStage("error");
      }
    },
    [targetLanguage, refreshHistory, pollMeeting]
  );

  // Re-run translation + summary on the existing transcript for a new language.
  const changeLanguage = useCallback(
    async (lang: string) => {
      setTargetLanguage(lang);
      if (!result || stage !== "done") return;

      setRetranslating(true);
      setError("");
      try {
        const res = await fetch("/api/summarize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript: result.transcript,
            targetLanguage: lang,
          }),
        });
        if (!res.ok) {
          const msg = await res.text();
          throw new Error(msg || "Translation failed.");
        }
        const data = await res.json();
        const translation = data.translation || "";
        const summary = data.summary || "";
        const actionItems = Array.isArray(data.actionItems)
          ? data.actionItems
          : [];
        setResult((prev) =>
          prev ? { ...prev, translation, summary, actionItems } : prev
        );

        // Persist the new translation/summary for this meeting.
        if (currentId) {
          void fetch(`/api/meetings/${currentId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              translation,
              summary,
              actionItems,
              targetLanguage: lang,
            }),
          }).then(() => refreshHistory());
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Translation failed.");
      } finally {
        setRetranslating(false);
      }
    },
    [result, stage, currentId, refreshHistory]
  );

  // Detect browser support for live captions once on mount.
  useEffect(() => {
    const SR =
      (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown })
        .webkitSpeechRecognition;
    setLiveSupported(!!SR);
  }, []);

  const startLiveCaptions = useCallback(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const SR: any =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = navigator.language || "en-US";
      liveFinalRef.current = "";
      setLiveCaption("");

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rec.onresult = (e: any) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          const txt = res[0]?.transcript ?? "";
          if (res.isFinal) liveFinalRef.current += txt + " ";
          else interim += txt;
        }
        setLiveCaption((liveFinalRef.current + interim).trim());
      };
      rec.onerror = () => {
        /* ignore transient errors (no-speech, network, etc.) */
      };
      rec.onend = () => {
        // Chrome stops on silence; restart while we're still recording.
        if (recognizingRef.current) {
          try {
            rec.start();
          } catch {
            /* already starting */
          }
        }
      };

      recognitionRef.current = rec;
      recognizingRef.current = true;
      rec.start();
    } catch {
      /* live captions are best-effort only */
    }
  }, []);

  const stopLiveCaptions = useCallback(() => {
    recognizingRef.current = false;
    try {
      recognitionRef.current?.stop();
    } catch {
      /* ignore */
    }
    recognitionRef.current = null;
  }, []);

  const startRecording = useCallback(async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        stopLiveCaptions();
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        const name = `meeting-${Date.now()}.webm`;
        setAudioFileName(name);
        void processAudio(blob, name);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
      startLiveCaptions();
      setElapsed(0);
      timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
    } catch {
      setError(
        "Could not access the microphone. Please grant permission and try again."
      );
    }
  }, [processAudio, startLiveCaptions, stopLiveCaptions]);

  const stopRecording = useCallback(() => {
    resetTimer();
    setIsRecording(false);
    stopLiveCaptions();
    mediaRecorderRef.current?.stop();
  }, [stopLiveCaptions]);

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setAudioFileName(file.name);
      void processAudio(file, file.name);
      e.target.value = "";
    },
    [processAudio]
  );

  const reset = useCallback(() => {
    stopPolling();
    setResult(null);
    setError("");
    setStage("idle");
    setAudioFileName("");
    setElapsed(0);
    setCurrentId(null);
    setEditing(false);
    setNotes("");
    setNotesDirty(false);
    setLiveCaption("");
  }, [stopPolling]);

  // Load a saved meeting from history into the results view.
  const loadMeeting = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/meetings/${id}`);
        if (!res.ok) return;
        const m: MeetingRecord = await res.json();
        applyMeeting(m);
        setActiveTab("transcript");
        setError("");
        if (m.status === "processing") {
          setStage(m.transcript ? "summarizing" : "transcribing");
          pollMeeting(id);
        } else if (m.status === "error") {
          setError(m.error || "Processing failed.");
          setStage("error");
        } else {
          setStage("done");
        }
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      } catch {
        /* ignore */
      }
    },
    [applyMeeting, pollMeeting]
  );

  // Delete a saved meeting.
  const removeMeeting = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/meetings/${id}`, { method: "DELETE" });
        if (res.ok) {
          if (watchedIdRef.current === id) stopPolling();
          if (currentId === id) reset();
          void refreshHistory();
        }
      } catch {
        /* ignore */
      }
    },
    [currentId, refreshHistory, reset, stopPolling]
  );

  // Enter edit mode for the transcript (and translation).
  const startEditing = useCallback(() => {
    if (!result) return;
    setEditTranscript(result.transcript);
    setEditTranslation(result.translation);
    setEditing(true);
  }, [result]);

  // Save edited transcript / translation to the database.
  const saveEdit = useCallback(async () => {
    setSavingEdit(true);
    try {
      if (currentId) {
        const res = await fetch(`/api/meetings/${currentId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript: editTranscript,
            translation: editTranslation,
          }),
        });
        if (!res.ok) throw new Error(await res.text());
        void refreshHistory();
      }
      setResult((prev) =>
        prev
          ? { ...prev, transcript: editTranscript, translation: editTranslation }
          : prev
      );
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save edits.");
    } finally {
      setSavingEdit(false);
    }
  }, [currentId, editTranscript, editTranslation, refreshHistory]);

  // Save the per-meeting notes to the database.
  const saveNotes = useCallback(async () => {
    if (!currentId) return;
    setSavingNotes(true);
    try {
      const res = await fetch(`/api/meetings/${currentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes }),
      });
      if (res.ok) {
        setNotesDirty(false);
        setResult((prev) => (prev ? { ...prev, notes } : prev));
      }
    } finally {
      setSavingNotes(false);
    }
  }, [currentId, notes]);

  // If a meeting was left processing (e.g. the tab was closed), resume it.
  useEffect(() => {
    if (stage !== "idle" || watchedIdRef.current) return;
    const processing = history.find((m) => m.status === "processing");
    if (processing) {
      setCurrentId(processing.id);
      setStage(processing.transcript ? "summarizing" : "transcribing");
      pollMeeting(processing.id);
    }
  }, [history, stage, pollMeeting]);

  // Stop polling when the component unmounts.
  useEffect(() => stopPolling, [stopPolling]);

  return (
    <div className="flex min-h-screen w-full">
      {/* Sidebar */}
      <aside className="hidden w-80 shrink-0 flex-col border-r border-slate-200/70 bg-white/80 backdrop-blur lg:flex">
        {/* Brand */}
        <div className="flex items-center gap-3 border-b border-slate-200/70 px-5 py-5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white shadow-md shadow-brand-600/30">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5">
              <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Z" />
              <path d="M19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0 7 7 0 0 0 6 6.93V21a1 1 0 1 0 2 0v-3.07A7 7 0 0 0 19 11Z" />
            </svg>
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900">Meeting AI</p>
            <p className="text-xs text-slate-400">Transcribe · Translate · Summarize</p>
          </div>
        </div>

        {/* New meeting */}
        <div className="px-4 pt-4">
          <button
            onClick={reset}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </svg>
            New meeting
          </button>
        </div>

        {/* Past meetings */}
        <div className="mt-5 flex min-h-0 flex-1 flex-col px-3">
          <div className="flex items-center gap-2 px-2 pb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Past meetings
            </h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
              {history.length}
            </span>
          </div>
          <div className="nice-scroll flex-1 overflow-y-auto pb-4">
            {history.length > 0 ? (
              <ul className="space-y-1">
                {history.map((m) => {
                  const title =
                    (m.summary && m.summary.split(". ")[0]) ||
                    m.fileName ||
                    "Untitled meeting";
                  const isActive = currentId === m.id;
                  return (
                    <li
                      key={m.id}
                      className={`group flex items-center gap-1 rounded-xl px-2 py-2 transition ${
                        isActive ? "bg-brand-50" : "hover:bg-slate-100"
                      }`}
                    >
                      <button
                        onClick={() => loadMeeting(m.id)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span
                          className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg ${
                            m.status === "error"
                              ? "bg-red-50 text-red-500"
                              : isActive
                              ? "bg-brand-600 text-white"
                              : "bg-white text-brand-600 ring-1 ring-slate-200"
                          }`}
                        >
                          {m.status === "processing" ? (
                            <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
                          ) : m.status === "error" ? (
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
                              <path fillRule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25Zm-.75 5.25a.75.75 0 0 1 1.5 0v6a.75.75 0 0 1-1.5 0v-6Zm.75 10.5a1.125 1.125 0 1 0 0-2.25 1.125 1.125 0 0 0 0 2.25Z" clipRule="evenodd" />
                            </svg>
                          ) : (
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
                              <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Z" />
                              <path d="M19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0 7 7 0 0 0 6 6.93V21a1 1 0 1 0 2 0v-3.07A7 7 0 0 0 19 11Z" />
                            </svg>
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-sm font-medium ${
                              isActive ? "text-brand-700" : "text-slate-700"
                            }`}
                          >
                            {title}
                          </span>
                          <span className="block truncate text-xs text-slate-400">
                            {new Date(m.createdAt).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                            })}
                            {m.status === "processing"
                              ? " · Processing…"
                              : m.status === "error"
                              ? " · Failed"
                              : m.detectedLanguage
                              ? ` · ${m.detectedLanguage.toUpperCase()}`
                              : ""}
                          </span>
                        </span>
                      </button>
                      <button
                        onClick={() => removeMeeting(m.id)}
                        aria-label="Delete meeting"
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-slate-300 opacity-0 transition hover:bg-red-50 hover:text-red-500 group-hover:opacity-100"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                          <path d="M3 6h18" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-xl border border-dashed border-slate-200 px-3 py-8 text-center text-xs text-slate-400">
                No meetings yet. Record or upload audio and it will appear here.
              </p>
            )}
          </div>
        </div>

        <div className="border-t border-slate-200/70 px-5 py-3 text-[11px] text-slate-400">
          Built with Next.js, Tailwind &amp; a free AI API.
        </div>
      </aside>

      {/* Main work area */}
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-8 sm:py-12">
          {/* Top bar */}
          <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                {currentId ? "Meeting" : "New meeting"}
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                Record or upload audio to transcribe, translate and summarize.
              </p>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-slate-500">Output language</span>
              <select
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
                disabled={busy || isRecording}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm outline-none transition focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:opacity-50"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Capture card */}
          <section className="w-full rounded-2xl border border-slate-200/70 bg-white p-6 shadow-sm sm:p-8">

        {/* Controls */}
        {!busy && (
          <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Record */}
            <button
              onClick={isRecording ? stopRecording : startRecording}
              className={`group relative flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-10 transition sm:p-12 ${
                isRecording
                  ? "border-red-300 bg-red-50"
                  : "border-slate-200 bg-slate-50 hover:border-brand-300 hover:bg-brand-50"
              }`}
            >
              <span className="relative flex h-16 w-16 items-center justify-center">
                {isRecording && (
                  <span className="absolute inline-flex h-full w-full animate-pulse-ring rounded-full bg-red-400" />
                )}
                <span
                  className={`relative flex h-16 w-16 items-center justify-center rounded-full text-white shadow-lg transition ${
                    isRecording
                      ? "bg-red-500"
                      : "bg-brand-600 group-hover:bg-brand-700"
                  }`}
                >
                  {isRecording ? (
                    <span className="h-5 w-5 rounded-sm bg-white" />
                  ) : (
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      className="h-7 w-7"
                    >
                      <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Z" />
                      <path d="M19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0 7 7 0 0 0 6 6.93V21a1 1 0 1 0 2 0v-3.07A7 7 0 0 0 19 11Z" />
                    </svg>
                  )}
                </span>
              </span>
              <span className="text-sm font-semibold text-slate-700">
                {isRecording ? `Recording ${formatTime(elapsed)}` : "Record meeting"}
              </span>
              <span className="text-xs text-slate-400">
                {isRecording ? "Tap to stop & process" : "Use your microphone"}
              </span>
            </button>

            {/* Upload */}
            <label className="group flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 p-10 transition hover:border-brand-300 hover:bg-brand-50 sm:p-12">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white text-brand-600 shadow-md ring-1 ring-slate-100 transition group-hover:text-brand-700">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-7 w-7"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </span>
              <span className="text-sm font-semibold text-slate-700">
                Upload audio file
              </span>
              <span className="text-xs text-slate-400">
                MP3, WAV, M4A, WEBM…
              </span>
              <input
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={onFileChange}
                disabled={isRecording}
              />
            </label>
          </div>

          {/* Live caption preview while recording */}
          {isRecording && liveSupported && (
            <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 animate-fade-in">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-brand-600">
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                Live transcript (preview)
              </div>
              <p className="nice-scroll max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
                {liveCaption || "Listening…"}
              </p>
              <p className="mt-2 text-[11px] text-slate-400">
                Live preview only — the final, more accurate transcript (and
                translation) is generated when you stop.
              </p>
            </div>
          )}
          </>
        )}

        {/* Busy / progress */}
        {busy && (
          <div className="flex flex-col items-center justify-center gap-5 py-12">
            <div className="relative h-16 w-16">
              <span className="absolute inset-0 animate-spin rounded-full border-4 border-brand-100 border-t-brand-600" />
            </div>
            <div className="text-center">
              <p className="font-semibold text-slate-700">{stageLabel}</p>
              <p className="mt-1 text-sm text-slate-400">
                Running on the server — you can leave this page and it will keep
                going.
              </p>
            </div>
            <div className="flex w-full max-w-xs items-center gap-2">
              <StepDot active label="Transcribe" done={stage === "summarizing"} />
              <div className="h-px flex-1 bg-slate-200" />
              <StepDot active={stage === "summarizing"} label="Summarize" done={false} />
            </div>
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 animate-fade-in">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="mt-0.5 h-5 w-5 flex-shrink-0"
            >
              <path
                fillRule="evenodd"
                d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25Zm-.75 5.25a.75.75 0 0 1 1.5 0v6a.75.75 0 0 1-1.5 0v-6Zm.75 10.5a1.125 1.125 0 1 0 0-2.25 1.125 1.125 0 0 0 0 2.25Z"
                clipRule="evenodd"
              />
            </svg>
            <div>
              <p className="font-medium">{error}</p>
              <button
                onClick={reset}
                className="mt-2 text-xs font-semibold text-red-600 underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Results */}
      {result && stage === "done" && (
        <section className="mt-8 w-full animate-fade-in rounded-2xl border border-slate-200/70 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-6 flex items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-slate-900">Results</h2>
            <div className="flex items-center gap-2">
              {editing ? (
                <>
                  <button
                    onClick={saveEdit}
                    disabled={savingEdit}
                    className="inline-flex items-center gap-2 rounded-full bg-brand-600 px-4 py-1.5 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-60"
                  >
                    {savingEdit ? "Saving…" : "Save"}
                  </button>
                  <button
                    onClick={() => setEditing(false)}
                    disabled={savingEdit}
                    className="rounded-full border border-slate-200 px-4 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  onClick={startEditing}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-200 px-4 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                  Edit
                </button>
              )}
              <button
                onClick={reset}
                className="rounded-full border border-slate-200 px-4 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
              >
                New meeting
              </button>
            </div>
          </div>

          {/* Translate into — change language anytime */}
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-50 px-4 py-3">
            <span className="flex items-center gap-2 text-sm font-medium text-brand-700">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
              >
                <path d="m5 8 6 6" />
                <path d="m4 14 6-6 2-3" />
                <path d="M2 5h12" />
                <path d="M7 2h1" />
                <path d="m22 22-5-10-5 10" />
                <path d="M14 18h6" />
              </svg>
              Translate &amp; summarize into
            </span>
            <select
              value={targetLanguage}
              onChange={(e) => changeLanguage(e.target.value)}
              disabled={retranslating}
              className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm outline-none transition focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:opacity-50"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            {retranslating && (
              <span className="flex items-center gap-2 text-sm text-brand-600">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
                Translating…
              </span>
            )}
          </div>

          {/* Tabs */}
          <div className="mb-5 flex gap-1 rounded-xl bg-slate-100 p-1">
            {(
              [
                { id: "transcript", label: "Transcript & Translation" },
                { id: "summary", label: "Summary" },
                { id: "notes", label: "Notes" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  activeTab === tab.id
                    ? "bg-white text-brand-700 shadow-sm"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab content */}
          <div className="nice-scroll max-h-[600px] overflow-y-auto rounded-2xl bg-slate-50 p-5">
            {activeTab === "summary" && (
              <div className="space-y-5">
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-600">
                    Summary
                  </h3>
                  <p className="whitespace-pre-line leading-relaxed text-slate-700">
                    {result.summary || "No summary available."}
                  </p>
                </div>
                {result.actionItems.length > 0 && (
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-600">
                      Action items
                    </h3>
                    <ul className="space-y-2">
                      {result.actionItems.map((item, i) => (
                        <li
                          key={i}
                          className="flex items-start gap-2 text-slate-700"
                        >
                          <span className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-brand-500" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {activeTab === "transcript" &&
              (editing ? (
                <div className="space-y-5">
                  <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-700">
                    Tip: rename a speaker by editing its label (e.g. change
                    “Speaker 1:” to “Alice:”). Edits are saved to the database.
                  </p>
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-600">
                      Transcript
                    </h3>
                    <textarea
                      value={editTranscript}
                      onChange={(e) => setEditTranscript(e.target.value)}
                      rows={12}
                      className="nice-scroll w-full resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-700 shadow-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
                    />
                  </div>
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-600">
                      Translation
                    </h3>
                    <textarea
                      value={editTranslation}
                      onChange={(e) => setEditTranslation(e.target.value)}
                      rows={10}
                      className="nice-scroll w-full resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-700 shadow-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  {/* Original transcript */}
                  <div>
                    <div className="mb-3 flex items-center gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-600">
                        Transcript
                      </h3>
                      {result.detectedLanguage && (
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium uppercase text-slate-500">
                          {result.detectedLanguage}
                        </span>
                      )}
                    </div>
                    <TranscriptView text={result.transcript} />
                  </div>
                  {/* Translation */}
                  <div className="border-t border-slate-200 pt-5 md:border-l md:border-t-0 md:pl-6 md:pt-0">
                    <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-brand-600">
                      Translation
                    </h3>
                    <p className="whitespace-pre-line leading-relaxed text-slate-700">
                      {result.translation ||
                        (retranslating ? "Translating…" : "No translation available.")}
                    </p>
                  </div>
                </div>
              ))}
            {activeTab === "notes" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-600">
                    My notes
                  </h3>
                  <button
                    onClick={saveNotes}
                    disabled={savingNotes || !notesDirty || !currentId}
                    className="rounded-full bg-brand-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-brand-700 disabled:opacity-50"
                  >
                    {savingNotes ? "Saving…" : notesDirty ? "Save notes" : "Saved"}
                  </button>
                </div>
                <textarea
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setNotesDirty(true);
                  }}
                  rows={12}
                  placeholder="Write your own notes about this meeting…"
                  className="nice-scroll w-full resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-700 shadow-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
                />
              </div>
            )}
          </div>

          <div className="mt-4 flex justify-end">
            <CopyButton
              text={
                activeTab === "summary"
                  ? `${result.summary}\n\nAction items:\n${result.actionItems
                      .map((a) => `- ${a}`)
                      .join("\n")}`
                  : `TRANSCRIPT\n${result.transcript}\n\nTRANSLATION\n${result.translation}`
              }
            />
          </div>
        </section>
      )}
        </div>
      </main>
    </div>
  );
}

// Color palette per speaker (literal classes so Tailwind keeps them).
const SPEAKER_STYLES = [
  { avatar: "bg-brand-100 text-brand-700", name: "text-brand-700" },
  { avatar: "bg-emerald-100 text-emerald-700", name: "text-emerald-700" },
  { avatar: "bg-amber-100 text-amber-700", name: "text-amber-700" },
  { avatar: "bg-rose-100 text-rose-700", name: "text-rose-700" },
  { avatar: "bg-sky-100 text-sky-700", name: "text-sky-700" },
  { avatar: "bg-violet-100 text-violet-700", name: "text-violet-700" },
];

type Turn = { label: string | null; idx: number | null; text: string };

function parseTranscript(text: string): Turn[] | null {
  // Detect "Label: ..." style speaker turns (works for "Speaker 1" and renamed
  // labels such as "Alice").
  const LABEL = /^([A-Za-z0-9 ._'-]{1,30}):\s/m;
  if (!LABEL.test(text)) return null;

  const turns: Turn[] = [];
  const labelToIdx = new Map<string, number>();
  for (const part of text.split(/\n\n+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([A-Za-z0-9 ._'-]{1,30}):\s*([\s\S]*)$/);
    if (m) {
      const label = m[1].trim();
      if (!labelToIdx.has(label)) labelToIdx.set(label, labelToIdx.size);
      turns.push({ label, idx: labelToIdx.get(label)!, text: m[2].trim() });
    } else {
      turns.push({ label: null, idx: null, text: trimmed });
    }
  }
  return turns;
}

function TranscriptView({ text }: { text: string }) {
  const turns = parseTranscript(text);

  // Plain transcript (no speaker labels) — show as readable paragraph.
  if (!turns) {
    return (
      <p className="whitespace-pre-line leading-relaxed text-slate-700">{text}</p>
    );
  }

  // Diarized transcript — chat-style speaker bubbles.
  return (
    <div className="space-y-4">
      {turns.map((turn, i) => {
        const style =
          turn.idx != null
            ? SPEAKER_STYLES[turn.idx % SPEAKER_STYLES.length]
            : null;
        return (
          <div key={i} className="flex gap-3">
            <div
              className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-sm font-bold uppercase ${
                style ? style.avatar : "bg-slate-200 text-slate-500"
              }`}
            >
              {turn.label ? turn.label.charAt(0) : "•"}
            </div>
            <div className="flex-1 pt-0.5">
              {turn.label && (
                <p className={`mb-0.5 text-xs font-semibold ${style!.name}`}>
                  {turn.label}
                </p>
              )}
              <p className="leading-relaxed text-slate-700">{turn.text}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StepDot({
  active,
  done,
  label,
}: {
  active: boolean;
  done: boolean;
  label: string;
}) {
  return (
    <div className="flex flex-col items-center gap-1">
      <span
        className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold ${
          done
            ? "bg-brand-600 text-white"
            : active
            ? "bg-brand-100 text-brand-700 ring-2 ring-brand-300"
            : "bg-slate-200 text-slate-400"
        }`}
      >
        {done ? "✓" : "•"}
      </span>
      <span className="text-[10px] font-medium text-slate-400">{label}</span>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* ignore */
        }
      }}
      className="inline-flex items-center gap-2 rounded-full bg-brand-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-brand-700"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
      >
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
      {copied ? "Copied!" : "Copy"}
    </button>
  );
}
