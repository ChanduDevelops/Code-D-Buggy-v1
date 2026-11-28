'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MULTI_LANG_PRESETS } from '../data/presets';
import { fetchRuntimeHealth } from '../lib/api';
import {
  ExecuteRequest,
  HeapObjectSnapshot,
  LANGUAGE_META,
  RuntimeHealthResponse,
  SerializedValue,
  SupportedLanguage,
  TraceResponse,
} from '../types/trace';
import { HeapLayoutMode, VisualizerCanvas } from './VisualizerCanvas';

const STORAGE_KEY = 'code_d_buggy_persistent_state_v3';
const STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_STEPS = 2000;

const LANGUAGES: SupportedLanguage[] = [
  'python',
  'java',
  'javascript',
  'c',
  'cpp',
  'csharp',
  'go',
  'rust',
];

interface CodeDBuggyAppProps {
  apiBaseUrl?: string;
  backendLabel?: string;
}

export const CodeDBuggyApp: React.FC<CodeDBuggyAppProps> = ({
  apiBaseUrl = '',
}) => {
  const [language, setLanguage] = useState<SupportedLanguage>('python');
  const [presetKey, setPresetKey] = useState<string>('starter');
  const [code, setCode] = useState<string>(MULTI_LANG_PRESETS.starter.code.python);
  const [stdinText, setStdinText] = useState<string>('');
  const [maxSteps, setMaxSteps] = useState<number>(DEFAULT_MAX_STEPS);
  const [serverMaxSteps, setServerMaxSteps] = useState<number>(DEFAULT_MAX_STEPS);

  const [trace, setTrace] = useState<TraceResponse | null>(null);
  const [currentStepIdx, setCurrentStepIdx] = useState<number>(0);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [nextReadyGlow, setNextReadyGlow] = useState<boolean>(false);

  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());
  const [showHeatmapCounts, setShowHeatmapCounts] = useState<boolean>(true);
  const [watchExpressions, setWatchExpressions] = useState<string[]>([]);
  const [watchInput, setWatchInput] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'stdout' | 'watch' | 'stdin'>('stdout');

  const [layoutMode, setLayoutMode] = useState<'split' | 'editor' | 'viz'>('split');
  const [leftPanePct, setLeftPanePct] = useState<number>(42);
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false);

  const [themeMode] = useState<'dark' | 'light' | 'auto'>('dark');
  const [systemDark, setSystemDark] = useState<boolean>(true);

  const [heapLayout, setHeapLayout] = useState<HeapLayoutMode>('staggered');
  const [drawArrows, setDrawArrows] = useState<boolean>(true);
  const [inlinePrimitives, setInlinePrimitives] = useState<boolean>(true);

  const [playSpeed, setPlaySpeed] = useState<number>(25);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [jumpStepInput, setJumpStepInput] = useState<string>('1');
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [health, setHealth] = useState<RuntimeHealthResponse | null>(null);

  const workspaceGridRef = useRef<HTMLElement>(null);
  const codeTextareaRef = useRef<HTMLTextAreaElement>(null);
  const codeScrollRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement>(null);
  const playTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const isDarkMode = themeMode === 'dark' || (themeMode === 'auto' && systemDark);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemDark(mq.matches);
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, []);

  useEffect(() => {
    fetchRuntimeHealth(apiBaseUrl).then((h) => {
      if (h) {
        setHealth(h);
        const sMax = (h as any)?.limits?.maxSteps;
        if (typeof sMax === 'number' && sMax > 0) {
          setServerMaxSteps(sMax);
          setMaxSteps(sMax);
        }
      }
    });
  }, [apiBaseUrl]);

  const saveStateToStorage = useCallback(
    (langToSave: SupportedLanguage, codeToSave: string, presetToSave: string, stdinToSave: string) => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const existing = raw ? JSON.parse(raw) : { codesByLang: {} };
        const expiresAt = Date.now() + STORAGE_TTL_MS;
        existing.activeLang = langToSave;
        existing.activePreset = presetToSave;
        existing.stdin = stdinToSave;
        existing.expiresAt = expiresAt;
        if (!existing.codesByLang) existing.codesByLang = {};
        existing.codesByLang[langToSave] = { code: codeToSave, preset: presetToSave, expiresAt };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
      } catch {
        // ignore storage errors
      }
    },
    []
  );

  const stopPlayback = useCallback(() => {
    if (playTimerRef.current) {
      clearInterval(playTimerRef.current);
      playTimerRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  const cancelExecution = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsRunning(false);
    setBannerMsg('Execution cancelled by user.');
  }, []);

  const runVisualization = useCallback(
    async (
      fromUserCompile = false,
      overrideLang?: SupportedLanguage,
      overrideCode?: string,
      overrideStdin?: string
    ) => {
      if (isRunning) return;
      stopPlayback();
      const activeLang = overrideLang ?? language;
      const activeCode = overrideCode ?? code;
      const activeStdin = overrideStdin ?? stdinText;
      const clampedSteps = Math.min(serverMaxSteps, Math.max(10, Number(maxSteps) || serverMaxSteps));
      setMaxSteps(clampedSteps);

      if (!activeCode.trim()) {
        setBannerMsg('Code editor is empty. Type some code or select an example preset to visualize.');
        return;
      }

      saveStateToStorage(activeLang, activeCode, presetKey, activeStdin);
      setIsRunning(true);
      setNextReadyGlow(false);
      setBannerMsg(null);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const base = (apiBaseUrl || (import.meta as any).env?.VITE_BACKEND_URL || '').replace(/\/$/, '');
        const reqBody: ExecuteRequest = {
          language: activeLang,
          code: activeCode,
          stdin: activeStdin,
          maxSteps: clampedSteps,
        };

        const response = await fetch(`${base}/api/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody),
          signal: controller.signal,
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data?.error || `Execution failed (${response.status})`);
        }

        const res = data as TraceResponse;
        setTrace(res);
        if (res.syntaxError) {
          setCurrentStepIdx(0);
          return;
        }
        if (res.exceptionInfo && (res.limitErrorType === 'TLE' || res.limitErrorType === 'MLE')) {
          setBannerMsg(res.exceptionInfo.message);
          setCurrentStepIdx(Math.max(0, res.totalSteps - 1));
          return;
        }
        setCurrentStepIdx(0);
        setJumpStepInput('1');
        if (fromUserCompile && res.totalSteps > 1) {
          setNextReadyGlow(true);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
        setBannerMsg(err?.message || 'Failed to connect to backend execution API.');
      } finally {
        abortControllerRef.current = null;
        setIsRunning(false);
      }
    },
    [apiBaseUrl, code, isRunning, language, maxSteps, presetKey, saveStateToStorage, serverMaxSteps, stdinText, stopPlayback]
  );

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (!parsed.expiresAt || Date.now() < parsed.expiresAt)) {
          const savedLang: SupportedLanguage = LANGUAGES.includes(parsed.activeLang)
            ? parsed.activeLang
            : 'python';
          const entry = parsed.codesByLang?.[savedLang];
          if (entry && typeof entry.code === 'string') {
            setLanguage(savedLang);
            const pKey = entry.preset && MULTI_LANG_PRESETS[entry.preset] ? entry.preset : 'starter';
            setPresetKey(pKey);
            setCode(entry.code);
            setStdinText(parsed.stdin || '');
            setWatchExpressions([...(MULTI_LANG_PRESETS[pKey].watches || [])]);
            return;
          }
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const currentSnap = useMemo(() => {
    if (!trace || trace.steps.length === 0) return null;
    const clamped = Math.max(0, Math.min(trace.steps.length - 1, currentStepIdx));
    return trace.steps[clamped];
  }, [trace, currentStepIdx]);

  const prevSnap = useMemo(() => {
    if (!trace || currentStepIdx <= 0 || trace.steps.length === 0) return null;
    return trace.steps[Math.min(trace.steps.length - 1, currentStepIdx - 1)];
  }, [trace, currentStepIdx]);

  const goToStep = useCallback(
    (idx: number) => {
      if (!trace || trace.totalSteps === 0) return;
      const clamped = Math.max(0, Math.min(trace.totalSteps - 1, idx));
      setCurrentStepIdx(clamped);
      setJumpStepInput(String(clamped + 1));
    },
    [trace]
  );

  const togglePlayback = useCallback(() => {
    if (isRunning) return;
    if (isPlaying) {
      stopPlayback();
      return;
    }
    if (!trace || trace.totalSteps === 0) return;
    setIsPlaying(true);
    playTimerRef.current = setInterval(() => {
      setCurrentStepIdx((prev) => {
        const stride = playSpeed >= 150 ? Math.ceil(playSpeed / 15) : playSpeed >= 25 ? 2 : 1;
        if (prev + stride < trace.totalSteps) {
          setJumpStepInput(String(prev + stride + 1));
          return prev + stride;
        }
        stopPlayback();
        setJumpStepInput(String(trace.totalSteps));
        return trace.totalSteps - 1;
      });
    }, 55);
  }, [isPlaying, isRunning, playSpeed, stopPlayback, trace]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isRunning) {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelExecution();
        }
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'textarea' || tag === 'input' || tag === 'select') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        stopPlayback();
        goToStep(currentStepIdx + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stopPlayback();
        goToStep(currentStepIdx - 1);
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlayback();
      } else if (e.key === 'Home') {
        e.preventDefault();
        stopPlayback();
        goToStep(0);
      } else if (e.key === 'End' && trace) {
        e.preventDefault();
        stopPlayback();
        goToStep(trace.totalSteps - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelExecution, currentStepIdx, goToStep, isRunning, stopPlayback, togglePlayback, trace]);

  useEffect(() => {
    const canvas = minimapCanvasRef.current;
    if (!canvas || !canvas.parentElement) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    if (!trace || trace.steps.length === 0) return;
    const n = trace.steps.length;
    let maxD = 1;
    for (const s of trace.steps) {
      if (s.frames.length > maxD) maxD = s.frames.length;
    }

    ctx.fillStyle = isDarkMode ? 'rgba(59, 130, 246, 0.22)' : 'rgba(37, 99, 235, 0.18)';
    ctx.strokeStyle = isDarkMode ? 'rgba(59, 130, 246, 0.75)' : 'rgba(37, 99, 235, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h);
    const buckets = Math.min(w, n);
    for (let b = 0; b < buckets; b++) {
      const sIdx = Math.min(n - 1, Math.floor((b / buckets) * n));
      const d = trace.steps[sIdx]?.frames.length || 1;
      const x = (b / Math.max(1, buckets - 1)) * w;
      const y = h - Math.max(3, (d / (maxD + 0.5)) * (h - 3));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (breakpoints.size > 0) {
      ctx.fillStyle = '#dc2626';
      for (let i = 0; i < n; i++) {
        if (breakpoints.has(trace.steps[i].line)) {
          const bx = (i / Math.max(1, n - 1)) * w;
          ctx.fillRect(bx - 1, 0, 2, h);
        }
      }
    }

    const curX = n > 1 ? (currentStepIdx / (n - 1)) * w : 0;
    ctx.fillStyle = isDarkMode ? '#38bdf8' : '#1d4ed8';
    ctx.fillRect(Math.max(0, curX - 1), 0, 2.5, h);
  }, [trace, currentStepIdx, breakpoints, isDarkMode]);

  useEffect(() => {
    const activeLine = trace?.syntaxError ? trace.syntaxError.line : currentSnap?.line;
    const area = codeScrollRef.current;
    const gutter = gutterRef.current;
    if (!activeLine || !area) return;
    const targetTop = (activeLine - 1) * 21;
    const vh = area.clientHeight;
    if (vh > 0 && (targetTop < area.scrollTop + 21 || targetTop > area.scrollTop + vh - 42)) {
      area.scrollTop = Math.max(0, targetTop - vh / 2);
      if (gutter) gutter.scrollTop = area.scrollTop;
    }
  }, [currentSnap?.line, trace?.syntaxError]);

  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (clientX: number) => {
      const grid = workspaceGridRef.current;
      if (!grid) return;
      const rect = grid.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.max(22, Math.min(75, ((clientX - rect.left) / rect.width) * 100));
      setLeftPanePct(pct);
    };
    const handleMouseMove = (e: MouseEvent) => onMove(e.clientX);
    const handleTouchMove = (e: TouchEvent) => e.touches[0] && onMove(e.touches[0].clientX);
    const handleEnd = () => {
      setIsDraggingSplit(false);
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleEnd);
    window.addEventListener('touchmove', handleTouchMove);
    window.addEventListener('touchend', handleEnd);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleEnd);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleEnd);
    };
  }, [isDraggingSplit]);

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isRunning) {
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runVisualization(true);
      return;
    }
    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        const lineStart = code.lastIndexOf('\n', start - 1) + 1;
        const lineText = code.slice(lineStart);
        const remove = lineText.startsWith('    ') ? 4 : lineText.startsWith('\t') ? 1 : 0;
        if (remove > 0) {
          const nextCode = code.slice(0, lineStart) + lineText.slice(remove);
          setCode(nextCode);
          requestAnimationFrame(() => {
            ta.selectionStart = ta.selectionEnd = Math.max(lineStart, start - remove);
          });
        }
      } else {
        const nextCode = code.slice(0, start) + '    ' + code.slice(end);
        setCode(nextCode);
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = start + 4;
        });
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const lineStart = code.lastIndexOf('\n', start - 1) + 1;
      const before = code.slice(lineStart, start);
      const indentMatch = before.match(/^[ \t]*/);
      const curIndent = indentMatch ? indentMatch[0].replace(/\t/g, '    ') : '';
      const trimmed = before.replace(/#.*$/, '').replace(/\/\/.*$/, '').trimEnd();
      const extra =
        language === 'python'
          ? trimmed.endsWith(':')
            ? '    '
            : ''
          : trimmed.endsWith('{') || trimmed.endsWith('(') || trimmed.endsWith('[')
            ? '    '
            : '';
      const insert = '\n' + curIndent + extra;
      setCode(code.slice(0, start) + insert + code.slice(end));
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + insert.length;
      });
    }
  };

  // Switch language: if editor only has the default preset for the old language, swap to the new language's preset;
  // if the user wrote/pasted custom code, keep it so clicking Visualize tests it against the newly selected compiler!
  const handleLanguageChange = (nextLang: SupportedLanguage) => {
    if (isRunning) return;
    stopPlayback();
    const oldPresetCode = MULTI_LANG_PRESETS[presetKey]?.code[language]?.trim() || '';
    const isUsingUnmodifiedPreset = code.trim() === oldPresetCode || code.trim() === '';

    setLanguage(nextLang);
    if (isUsingUnmodifiedPreset) {
      const nextCode = MULTI_LANG_PRESETS[presetKey]?.code[nextLang] || MULTI_LANG_PRESETS.starter.code[nextLang];
      setCode(nextCode);
    }
    setTrace(null);
    setCurrentStepIdx(0);
    setBannerMsg(null);
    setNextReadyGlow(false);
    setBreakpoints(new Set());
  };

  const handlePresetChange = (nextPreset: string) => {
    if (isRunning) return;
    stopPlayback();
    const p = MULTI_LANG_PRESETS[nextPreset];
    if (!p) return;
    setPresetKey(nextPreset);
    const nextCode = p.code[language];
    setCode(nextCode);
    setStdinText(p.stdin || '');
    setWatchExpressions([...p.watches]);
    setTrace(null);
    setCurrentStepIdx(0);
    setBannerMsg(null);
    setNextReadyGlow(false);
    setBreakpoints(new Set());
  };

  const formatIndentation = () => {
    if (isRunning) return;
    const formatted = code
      .split('\n')
      .map((line) => {
        let indent = 0;
        let i = 0;
        while (i < line.length) {
          if (line[i] === ' ') indent += 1;
          else if (line[i] === '\t') indent += 4;
          else break;
          i++;
        }
        return ' '.repeat(Math.round(indent / 4) * 4) + line.slice(i).trimEnd();
      })
      .join('\n');
    setCode(formatted);
    setBannerMsg('Cleaned and standardized 4-space indentation across all code lines.');
  };

  const formatWatchVal = (v: SerializedValue, heapMap: Record<string, HeapObjectSnapshot>, depth = 0): string => {
    if (!v) return 'None';
    if (depth > 3) return '(nested)';
    if (v.kind !== 'ref') return v.kind === 'str' ? `'${v.val}'` : String(v.val ?? '');
    const o = v.id !== undefined ? heapMap[String(v.id)] : undefined;
    if (!o) return `<id${v.id}>`;
    if (o.type === 'list') return '[' + (o.elements || []).map((e) => formatWatchVal(e, heapMap, depth + 1)).join(', ') + ']';
    if (o.type === 'dict')
      return (
        '{' +
        (o.entries || [])
          .map((e) => `${formatWatchVal(e.key, heapMap, depth + 1)}: ${formatWatchVal(e.val, heapMap, depth + 1)}`)
          .join(', ') +
        '}'
      );
    if (o.type === 'instance') {
      const kvs = (o.attrs || []).map((a) => `${a.key}=${formatWatchVal(a.val, heapMap, depth + 1)}`).join(', ');
      return `${o.className}(${kvs})`;
    }
    return `<${o.type} id${v.id}>`;
  };

  const lines = code.split('\n');
  const errLinesSet = new Set<number>();
  if (trace?.syntaxError) {
    errLinesSet.add(trace.syntaxError.line);
    trace.syntaxError.allErrors?.forEach((e) => errLinesSet.add(e.line));
  }
  const nextLine = trace?.syntaxError ? trace.syntaxError.line : currentSnap?.line ?? -1;
  const prevLine = trace?.syntaxError ? -1 : currentSnap?.prevLine ?? -1;
  const counts = trace?.lineExecCounts || {};
  const meta = LANGUAGE_META[language];

  const outText = currentSnap?.stdout || '';
  const outLines = outText ? outText.trimEnd().split('\n').length : 0;

  const eventName = currentSnap?.event || 'step_line';
  const eventBadgeClass =
    eventName === 'call'
      ? 'bg-indigo-100 text-indigo-800'
      : eventName === 'return'
        ? 'bg-rose-100 text-rose-800'
        : eventName === 'exception'
          ? 'bg-red-600 text-white'
          : eventName === 'finished'
            ? 'bg-emerald-100 text-emerald-800'
            : 'bg-blue-100 text-blue-800';

  const topFrame = currentSnap?.frames[currentSnap.frames.length - 1];
  const langAvailable = health?.runtimes?.[language]?.available;

  return (
    <div className={`cdb-root relative ${isDarkMode ? 'dark-mode' : 'bg-slate-50 text-slate-900'}`}>
      {/* BLOCKING LOADING OVERLAY WITH CANCEL BUTTON */}
      {isRunning && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          aria-live="assertive"
          role="status"
        >
          <div className="bg-slate-900 border border-blue-500/40 rounded-xl shadow-2xl px-6 py-5 max-w-sm w-full flex flex-col items-center text-center gap-3.5">
            <div className="w-10 h-10 rounded-full border-4 border-blue-500/30 border-t-blue-400 animate-spin" />
            <div className="text-2xl font-bold text-white tracking-tight">
              {/* Compiling &amp; Tracing {meta.label}… */}
              Compiling, Please wait...
            </div>
            <p className="text-sm text-slate-400 leading-relaxed">
              {/* Editor and controls are locked until user code execution completes. TLE timer counts only user code runtime. */}
              (click cancel if took longer than usual)
            </p>
            <button
              type="button"
              onClick={cancelExecution}
              className="mt-1 px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-bold shadow transition cursor-pointer"
            >
              ✕ Cancel
            </button>
          </div>
        </div>
      )}

      {/* TOP NAVIGATION BAR */}
      <header className="bg-slate-900 text-white border-b border-slate-800 px-3 py-1.5 shadow-sm flex-shrink-0 z-30">
        <div className="max-w-[1800px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div
              id="langBrandIcon"
              className="w-7 h-7 rounded-md bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-bold text-xs shadow-inner mono"
            >
              {meta.icon}
            </div>
            <div className="flex items-center gap-2">
              <h1 className="font-bold text-sm tracking-tight leading-none">Code-D-Buggy</h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Language Selector */}
            <div className="flex items-center gap-1.5 bg-slate-800 border border-blue-500/60 rounded-md px-2 py-1">
              <label htmlFor="langSelect" className="text-[11px] font-semibold text-blue-300 whitespace-nowrap">
                Language:
              </label>
              <select
                id="langSelect"
                disabled={isRunning}
                value={language}
                onChange={(e) => handleLanguageChange(e.target.value as SupportedLanguage)}
                className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer pr-1 disabled:opacity-50"
              >
                {LANGUAGES.map((l) => (
                  <option key={l} value={l} className="bg-slate-900 text-white">
                    {LANGUAGE_META[l].label}
                  </option>
                ))}
              </select>
            </div>

            {/* Example Selector */}
            <div className="flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-md px-2 py-1">
              <label htmlFor="presetSelect" className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
                Example:
              </label>
              <select
                id="presetSelect"
                disabled={isRunning}
                value={presetKey}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none cursor-pointer pr-1 disabled:opacity-50"
              >
                {Object.entries(MULTI_LANG_PRESETS).map(([k, p]) => (
                  <option key={k} value={k} className="bg-slate-900 text-white">
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Max Steps */}
            <div className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-md px-2 py-1">
              <label htmlFor="maxStepsInput" className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
                Max Steps:
              </label>
              <input
                id="maxStepsInput"
                type="number"
                disabled={isRunning}
                min={10}
                max={serverMaxSteps}
                step={250}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Math.min(serverMaxSteps, Number(e.target.value)))}
                className="w-16 bg-slate-900 text-amber-300 mono text-xs font-bold px-1 py-0.5 rounded border border-slate-700 focus:outline-none focus:border-blue-400 text-right disabled:opacity-50"
              />
            </div>

            {/* View Mode Switcher */}
            <div className="hidden sm:flex items-center bg-slate-800 p-0.5 rounded-md border border-slate-700 text-[11px]">
              {(['split', 'editor', 'viz'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setLayoutMode(m)}
                  className={`px-2 py-0.5 rounded font-medium transition disabled:opacity-50 ${layoutMode === m ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                    }`}
                >
                  {m === 'split' ? 'Split Live' : m === 'editor' ? 'Code Only' : 'Visualizer Only'}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      {/* STATUS BANNER */}
      {bannerMsg && (
        <div className="bg-amber-50 border-b border-amber-200 px-3 py-1 text-xs text-amber-900 flex-shrink-0">
          <div className="max-w-[1800px] mx-auto flex items-center justify-between">
            <span className="font-medium">{bannerMsg}</span>
            <button type="button" onClick={() => setBannerMsg(null)} className="text-amber-700 font-bold px-2">
              ✕
            </button>
          </div>
        </div>
      )}

      {/* MAIN WORKSPACE GRID */}
      <main
        id="workspaceGrid"
        ref={workspaceGridRef}
        className={layoutMode === 'editor' ? 'mode-editor' : layoutMode === 'viz' ? 'mode-viz' : ''}
        style={{ ['--left-pane-pct' as any]: `${leftPanePct.toFixed(2)}%` }}
      >
        {/* LEFT PANE */}
        <section id="leftPane" className={layoutMode === 'viz' ? 'hidden' : ''}>
          <div className="bg-white rounded-lg border border-slate-300 shadow-sm flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Editor Subheader */}
            <div className="px-2.5 py-1.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] flex-shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="font-semibold text-slate-700 flex items-center gap-1">
                  <span className={`w-2 h-2 rounded-full ${langAvailable === false ? 'bg-amber-500' : 'bg-blue-600'}`} />
                  <span>{meta.editorTitle}</span>
                </span>
                <span className="inline-flex items-center gap-1 text-slate-600">
                  <span className="text-red-600 font-bold">➔</span> next line
                </span>
                <span className="inline-flex items-center gap-1 text-slate-600">
                  <span className="text-green-600 font-bold">➔</span> just executed
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => setShowHeatmapCounts((s) => !s)}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-white border border-slate-300 text-slate-700 disabled:opacity-50"
                >
                  Heatmap: {showHeatmapCounts ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => setBreakpoints(new Set())}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-white border border-slate-300 text-slate-700 disabled:opacity-50"
                >
                  Clear Breakpoints ({breakpoints.size})
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={formatIndentation}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-white border border-slate-300 text-slate-700 disabled:opacity-50"
                >
                  Format
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => handlePresetChange('starter')}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-amber-100 border border-amber-300 text-amber-900 disabled:opacity-50"
                >
                  Reset
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => {
                    stopPlayback();
                    setCode('');
                    setTrace(null);
                    setCurrentStepIdx(0);
                    setBreakpoints(new Set());
                  }}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-rose-50 border border-rose-200 text-rose-700 disabled:opacity-50"
                >
                  Clear Code
                </button>
              </div>
            </div>

            {/* Gutter + Textarea */}
            <div className="flex-1 min-h-0 p-1.5 bg-slate-50 flex flex-col overflow-hidden">
              <div className="editor-wrapper">
                <div ref={gutterRef} className="gutter-scroll mono" title="Click any line number to toggle a breakpoint">
                  {lines.map((_, idx) => {
                    const lineNum = idx + 1;
                    const isNext = lineNum === nextLine || errLinesSet.has(lineNum);
                    const isPrev = lineNum === prevLine && prevLine > 0;
                    const hasBp = breakpoints.has(lineNum);
                    return (
                      <div
                        key={lineNum}
                        className={`gutter-row ${hasBp ? 'has-bp' : ''}`}
                        onClick={() => {
                          if (isRunning) return;
                          setBreakpoints((prev) => {
                            const next = new Set(prev);
                            if (next.has(lineNum)) next.delete(lineNum);
                            else next.add(lineNum);
                            return next;
                          });
                        }}
                      >
                        <span className="bp-dot" />
                        <span className="flex-1 text-right pr-1">{lineNum}</span>
                        {isNext ? (
                          <span className="arrow-indicator arrow-next">➔</span>
                        ) : isPrev ? (
                          <span className="arrow-indicator arrow-prev">➔</span>
                        ) : (
                          <span className="arrow-indicator" />
                        )}
                      </div>
                    );
                  })}
                </div>
                <div
                  ref={codeScrollRef}
                  className="code-area-container"
                  onScroll={(e) => {
                    if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                  }}
                >
                  <div className="code-Backdrop mono">
                    {lines.map((lnText, idx) => {
                      const lineNum = idx + 1;
                      const isNext = lineNum === nextLine || errLinesSet.has(lineNum);
                      const isPrev = lineNum === prevLine && prevLine > 0;
                      const cls =
                        isNext && isPrev
                          ? 'backdrop-line line-both'
                          : isNext
                            ? 'backdrop-line line-next'
                            : isPrev
                              ? 'backdrop-line line-prev'
                              : 'backdrop-line';
                      const hitCount = counts[String(lineNum)] || 0;
                      const leading = (lnText.match(/^[ ]*/) || [''])[0].length;
                      const levels = Math.min(12, Math.floor(leading / 4));
                      return (
                        <div key={lineNum} className={cls}>
                          {Array.from({ length: Math.max(0, levels - 1) }).map((_, lvl) => (
                            <span
                              key={lvl}
                              className="indent-guide-bar"
                              style={{ left: `calc(10px + ${(lvl + 1) * 3}ch)` }}
                            />
                          ))}
                          {showHeatmapCounts && hitCount > 0 && (
                            <span className="exec-count-pill">×{hitCount.toLocaleString()}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <textarea
                    id="codeTextarea"
                    ref={codeTextareaRef}
                    disabled={isRunning}
                    readOnly={isRunning}
                    className="mono"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    value={code}
                    style={{ height: Math.max(360, lines.length * 21 + 24) }}
                    onChange={(e) => {
                      setCode(e.target.value);
                      setNextReadyGlow(false);
                    }}
                    onKeyDown={handleEditorKeyDown}
                  />
                </div>
              </div>
            </div>

            {/* Syntax / Runtime Exception Box */}
            {(trace?.syntaxError || currentSnap?.exception) && (
              <div className="mx-1.5 mb-1.5 p-2 rounded bg-red-50 border border-red-300 text-red-900 text-xs mono flex-shrink-0 max-h-32 overflow-auto">
                <div className="font-bold text-red-700 flex items-center justify-between">
                  <span>{trace?.syntaxError ? `${meta.label} Compiler / Syntax Error` : 'Runtime Exception'}</span>
                  <span className="px-1.5 py-0.5 rounded bg-red-200 text-red-900 text-[10px]">
                    Line {trace?.syntaxError ? trace.syntaxError.line : currentSnap?.line}
                  </span>
                </div>
                <div className="mt-0.5 whitespace-pre-wrap">
                  {trace?.syntaxError ? trace.syntaxError.message : currentSnap?.exception}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Console Tabs */}
          <div className="bg-white rounded-lg border border-slate-300 shadow-sm flex flex-col overflow-hidden h-36 flex-shrink-0">
            <div className="px-2.5 py-1 bg-slate-100 border-b border-slate-200 flex items-center justify-between flex-shrink-0">
              <div className="flex items-center gap-1">
                {(['stdout', 'watch', 'stdin'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setActiveTab(tab)}
                    className={
                      activeTab === tab
                        ? 'px-2 py-0.5 rounded text-[11px] font-semibold bg-blue-600 text-white shadow-sm'
                        : 'px-2 py-0.5 rounded text-[11px] font-medium text-slate-600 hover:text-slate-900'
                    }
                  >
                    {tab === 'stdout' ? `Print Output (${outLines})` : tab === 'watch' ? 'Watch & History' : 'input() Stdin'}
                  </button>
                ))}
              </div>
              <span className="text-[10.5px] mono text-slate-500">
                {isRunning
                  ? 'Compiling & tracing…'
                  : trace
                    ? `${trace.totalSteps.toLocaleString()} steps in ${trace.elapsedMs} ms${trace.runtimeInfo?.engine ? ` · ${trace.runtimeInfo.engine}` : ''}`
                    : 'Click Visualize to run'}
              </span>
            </div>

            {activeTab === 'stdout' && (
              <div className="flex-1 p-2 overflow-auto bg-slate-950 text-slate-100 mono text-xs leading-snug">
                <pre className={`m-0 whitespace-pre-wrap break-words ${outText ? 'text-emerald-300' : 'text-slate-500 italic'}`}>
                  {outText || '(No output printed yet — click Visualize to execute)'}
                </pre>
              </div>
            )}

            {activeTab === 'watch' && (
              <div className="flex-1 p-2 overflow-auto flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    disabled={isRunning}
                    value={watchInput}
                    onChange={(e) => setWatchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && watchInput.trim()) {
                        if (!watchExpressions.includes(watchInput.trim())) {
                          setWatchExpressions((w) => [...w, watchInput.trim()]);
                        }
                        setWatchInput('');
                      }
                    }}
                    placeholder="Enter variable name (e.g. curr, dp, head)..."
                    className="flex-1 text-xs mono px-2 py-1 rounded border border-slate-300 bg-transparent focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => {
                      if (watchInput.trim() && !watchExpressions.includes(watchInput.trim())) {
                        setWatchExpressions((w) => [...w, watchInput.trim()]);
                        setWatchInput('');
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                  >
                    + Watch
                  </button>
                </div>
                <div className="flex-1 overflow-auto divide-y divide-slate-200 text-xs mono">
                  {watchExpressions.length === 0 ? (
                    <div className="py-2 text-slate-400 text-center">No watched variables. Add one above!</div>
                  ) : (
                    watchExpressions.map((expr) => {
                      const activeF = currentSnap?.frames[currentSnap.frames.length - 1];
                      const globalF = currentSnap?.frames[0];
                      const found = activeF?.vars.find((v) => v.name === expr) || globalF?.vars.find((v) => v.name === expr);
                      const valStr = found && currentSnap ? formatWatchVal(found.val, currentSnap.heap) : '<not in scope>';
                      return (
                        <div key={expr} className="py-1 px-1 flex items-center justify-between gap-2">
                          <span className="font-bold">{expr}</span>
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-blue-400 truncate max-w-[240px]" title={valStr}>
                              {valStr}
                            </span>
                            <button
                              type="button"
                              onClick={() => setWatchExpressions((w) => w.filter((x) => x !== expr))}
                              className="text-slate-400 hover:text-red-500 font-bold px-1"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {activeTab === 'stdin' && (
              <div className="flex-1 p-2 flex flex-col gap-1">
                <label className="text-[10.5px] text-slate-500">One line per stdin / input() read:</label>
                <textarea
                  rows={3}
                  disabled={isRunning}
                  value={stdinText}
                  onChange={(e) => setStdinText(e.target.value)}
                  placeholder={'Alice\n42'}
                  className="flex-1 w-full mono text-xs p-1.5 rounded border border-slate-300 bg-transparent focus:outline-none focus:border-blue-500 resize-none"
                />
              </div>
            )}
          </div>
        </section>

        {/* VERTICAL SPLITTER */}
        <div
          id="paneResizer"
          className={`pane-resizer ${isDraggingSplit ? 'is-dragging' : ''} ${layoutMode !== 'split' ? 'hidden' : ''}`}
          role="separator"
          aria-orientation="vertical"
          onMouseDown={(e) => {
            e.preventDefault();
            setIsDraggingSplit(true);
            document.body.style.cursor = 'col-resize';
          }}
          onTouchStart={() => setIsDraggingSplit(true)}
          onDoubleClick={() => setLeftPanePct(42)}
        >
          <div className="pane-resizer-thumb">
            <span className="pane-resizer-dot" />
            <span className="pane-resizer-dot" />
            <span className="pane-resizer-dot" />
          </div>
          <div className="pane-resizer-tooltip mono">
            {Math.round(leftPanePct)}% · {100 - Math.round(leftPanePct)}%
          </div>
        </div>

        {/* RIGHT PANE */}
        <section id="rightPane" className={layoutMode === 'editor' ? 'hidden' : ''}>
          {/* PINNED STEP SCRUBBER & TRANSPORT CONTROLS */}
          <div className="bg-white rounded-lg border border-slate-300 shadow-sm px-3 py-2 flex flex-col gap-1.5 flex-shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-2">
                <div className="bg-slate-900 text-white px-2.5 py-0.5 rounded mono text-xs font-bold tracking-tight">
                  Step <span id="curStepNum" className="text-amber-300">{trace && trace.totalSteps > 0 ? (currentStepIdx + 1).toLocaleString() : 0}</span> of{' '}
                  <span>{trace ? trace.totalSteps.toLocaleString() : 0}</span>
                </div>
                <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold uppercase tracking-wider ${eventBadgeClass}`}>
                  {eventName.toUpperCase()}
                </span>
                <span className="text-xs text-slate-600 mono truncate max-w-[220px]">
                  {topFrame ? `${topFrame.funcName} (line ${currentSnap?.line})` : 'Ready'}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <label htmlFor="jumpStepInput" className="text-[11px] text-slate-500 font-medium">
                  Step #:
                </label>
                <input
                  id="jumpStepInput"
                  type="number"
                  disabled={isRunning || !trace}
                  min={1}
                  max={trace?.totalSteps || 1}
                  value={jumpStepInput}
                  onChange={(e) => setJumpStepInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && goToStep((parseInt(jumpStepInput, 10) || 1) - 1)}
                  className="w-20 px-1.5 py-0.5 text-xs mono font-semibold border border-slate-300 bg-transparent rounded focus:outline-none focus:border-blue-500 text-right disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={isRunning || !trace}
                  onClick={() => {
                    stopPlayback();
                    goToStep((parseInt(jumpStepInput, 10) || 1) - 1);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold disabled:opacity-50"
                >
                  Jump
                </button>
              </div>
            </div>

            {/* Minimap + Slider */}
            <div className="flex items-center gap-2">
              <div
                className="minimap-box"
                title="Call Stack Depth Minimap (Click to scrub)"
                onClick={(e) => {
                  if (isRunning || !trace || trace.totalSteps <= 1) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  goToStep(Math.round(ratio * (trace.totalSteps - 1)));
                }}
              >
                <canvas ref={minimapCanvasRef} className="w-full h-full block" />
              </div>
              <input
                type="range"
                disabled={isRunning || !trace}
                min={0}
                max={Math.max(0, (trace?.totalSteps || 1) - 1)}
                value={currentStepIdx}
                onChange={(e) => {
                  stopPlayback();
                  goToStep(parseInt(e.target.value, 10) || 0);
                }}
                className="pt-slider flex-1 disabled:opacity-50"
              />
            </div>

            {/* Transport Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  id="btnVisualize"
                  type="button"
                  disabled={isRunning}
                  onClick={() => runVisualization(true)}
                  className="min-w-20 inline-flex items-center justify-center gap-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold text-xs px-2.5 py-1 rounded-[10px] shadow-sm transition cursor-pointer"
                >
                  <span>{isRunning ? 'Tracing…' : 'Visualize'}</span>
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(0); }} className="px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold disabled:opacity-40">
                  |&lt;&lt; First
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(currentStepIdx - 100); }} className="px-1.5 py-1 rounded border border-slate-300 text-[11px] mono font-semibold disabled:opacity-40">
                  -100
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(currentStepIdx - 10); }} className="px-1.5 py-1 rounded border border-slate-300 text-[11px] mono font-semibold disabled:opacity-40">
                  -10
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(currentStepIdx - 1); }} className="px-3 py-1 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-40">
                  &lt; Prev
                </button>
                <button
                  type="button"
                  disabled={isRunning || !trace}
                  onClick={togglePlayback}
                  className={`px-2 py-1 rounded-full text-white text-xs font-bold disabled:opacity-40 ${isPlaying ? 'bg-amber-600' : 'bg-emerald-600 hover:bg-emerald-500'}`}
                >
                  {isPlaying ? '⏸' : '▶ Play'}
                </button>
                {/* <button
                  id="btnNext"
                  type="button"
                  disabled={isRunning || !trace}
                  onClick={() => {
                    setNextReadyGlow(false);
                    stopPlayback();
                    goToStep(currentStepIdx + 1);
                  }}
                  className={`px-3 py-1 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-40 ${nextReadyGlow ? 'next-ready-glow' : ''}`}
                >
                  Next &gt;
                </button> */}
                <div className="relative inline-flex items-center">
                  {nextReadyGlow && (
                    <div
                      onClick={() => {
                        setNextReadyGlow(false);
                        stopPlayback();
                        goToStep(currentStepIdx + 1);
                      }}
                      className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-30 cursor-pointer select-none"
                    >
                      <span className="relative block px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-bold whitespace-nowrap shadow-md animate-bounce">
                        Click here
                        <span className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-rose-600" />
                      </span>
                    </div>
                  )}
                  <button
                    id="btnNext"
                    type="button"
                    disabled={isRunning || !trace}
                    onClick={() => {
                      setNextReadyGlow(false);
                      stopPlayback();
                      goToStep(currentStepIdx + 1);
                    }}
                    className={`px-3 py-1 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-40 ${nextReadyGlow ? 'next-ready-glow' : ''}`}
                  >
                    Next &gt;
                  </button>
                </div>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(currentStepIdx + 10); }} className="px-1.5 py-1 rounded border border-slate-300 text-[11px] mono font-semibold disabled:opacity-40">
                  +10
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); goToStep(currentStepIdx + 100); }} className="px-1.5 py-1 rounded border border-slate-300 text-[11px] mono font-semibold disabled:opacity-40">
                  +100
                </button>
                <button type="button" disabled={isRunning || !trace} onClick={() => { stopPlayback(); if (trace) goToStep(trace.totalSteps - 1); }} className="px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold disabled:opacity-40">
                  Last &gt;&gt;|
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isRunning || !trace}
                  onClick={() => {
                    stopPlayback();
                    if (!trace || breakpoints.size === 0) return setBannerMsg('Click a line number in the gutter to set a breakpoint first.');
                    for (let s = currentStepIdx - 1; s >= 0; s--) {
                      if (breakpoints.has(trace.steps[s].line)) return goToStep(s);
                    }
                    setBannerMsg('No earlier breakpoint hit found.');
                  }}
                  className="px-1.5 py-1 rounded border border-red-400/40 bg-red-500/10 text-red-400 text-[11px] font-semibold disabled:opacity-40"
                >
                  ●&lt; BP
                </button>
                <button
                  type="button"
                  disabled={isRunning || !trace}
                  onClick={() => {
                    stopPlayback();
                    if (!trace || breakpoints.size === 0) return setBannerMsg('Click a line number in the gutter to set a breakpoint first.');
                    for (let s = currentStepIdx + 1; s < trace.totalSteps; s++) {
                      if (breakpoints.has(trace.steps[s].line)) return goToStep(s);
                    }
                    setBannerMsg('No further breakpoint hit found.');
                  }}
                  className="px-1.5 py-1 rounded border border-red-400/40 bg-red-500/10 text-red-400 text-[11px] font-semibold disabled:opacity-40"
                >
                  BP &gt;●
                </button>
                <select
                  disabled={isRunning}
                  value={playSpeed}
                  onChange={(e) => setPlaySpeed(Number(e.target.value))}
                  className="text-[11px] font-semibold bg-slate-800 border border-slate-700 rounded px-1.5 py-1 text-slate-200 disabled:opacity-40"
                >
                  <option value={1}>1x Speed</option>
                  <option value={5}>5x Speed</option>
                  <option value={25}>25x Speed</option>
                  <option value={150}>150x Fast</option>
                  <option value={1000}>1000x Turbo</option>
                </select>
              </div>
            </div>
          </div>

          {/* FRAMES & OBJECTS VISUALIZER */}
          <VisualizerCanvas
            snap={currentSnap}
            prevSnap={prevSnap}
            language={language}
            layoutMode={heapLayout}
            drawArrows={drawArrows}
            inlinePrimitives={inlinePrimitives}
            isDarkMode={isDarkMode}
            onLayoutModeChange={setHeapLayout}
            onDrawArrowsChange={setDrawArrows}
            onInlinePrimitivesChange={setInlinePrimitives}
          />
        </section>
      </main>
    </div>
  );
};