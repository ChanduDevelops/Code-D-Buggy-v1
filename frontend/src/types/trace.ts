export type SupportedLanguage =
  | 'python'
  | 'java'
  | 'javascript'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'go'
  | 'rust';

export interface SerializedValue {
  kind: 'none' | 'bool' | 'num' | 'str' | 'func' | 'ref';
  val?: string;
  id?: number;
}

export interface FrameVariable {
  name: string;
  val: SerializedValue;
}

export interface StackFrameSnapshot {
  frameId: string;
  funcName: string;
  parentFrameId: string | null;
  isGlobal: boolean;
  isActive: boolean;
  isExitedParent: boolean;
  line: number;
  vars: FrameVariable[];
  returnVal: SerializedValue | null;
}

export interface HeapObjectSnapshot {
  id: number;
  type: 'list' | 'tuple' | 'set' | 'dict' | 'instance' | 'class' | 'function' | 'module';
  subType?: string | null;
  elements?: SerializedValue[];
  entries?: Array<{ key: SerializedValue; val: SerializedValue }>;
  className?: string;
  attrs?: Array<{ key: string; val: SerializedValue }>;
  name?: string;
  methods?: Array<{ name: string; sig: string }>;
  signature?: string;
  parentFrameId?: string | null;
  defLine?: number;
}

export interface TraceStepSnapshot {
  step: number;
  line: number;
  prevLine: number;
  event: 'step_line' | 'call' | 'return' | 'exception' | 'finished';
  frames: StackFrameSnapshot[];
  heap: Record<string, HeapObjectSnapshot>;
  heapOrder: number[];
  stdout: string;
  exception: string | null;
}

export interface CompilerErrorItem {
  line: number;
  message: string;
}

export interface TraceResponse {
  syntaxError: {
    message: string;
    line: number;
    allErrors?: CompilerErrorItem[];
  } | null;
  totalSteps: number;
  maxSteps: number;
  truncatedAtLimit: boolean;
  limitErrorType: 'TLE' | 'MLE' | null;
  elapsedMs: number;
  exceptionInfo: {
    message: string;
    line: number;
    limitType?: 'TLE' | 'MLE' | null;
  } | null;
  lineExecCounts: Record<string, number>;
  steps: TraceStepSnapshot[];
  runtimeInfo?: {
    engine: string;
    version: string;
    mode: string;
  };
}

export interface ExecuteRequest {
  language: SupportedLanguage;
  code: string;
  stdin: string;
  maxSteps: number;
}

export interface RuntimeHealthResponse {
  status: string;
  runtimes: Record<string, { available: boolean; version: string | null }>;
}

export const LANGUAGE_META: Record<
  SupportedLanguage,
  { label: string; icon: string; editorTitle: string; nullLabel: string }
> = {
  python: { label: 'Python 3', icon: 'Py', editorTitle: 'Python 3 Code', nullLabel: 'None' },
  java: { label: 'Java (JDK 25 LTS)', icon: 'Jv', editorTitle: 'Java Code', nullLabel: 'null' },
  javascript: { label: 'JavaScript (Node 26 LTS)', icon: 'JS', editorTitle: 'JavaScript Code', nullLabel: 'null' },
  c: { label: 'C (C17)', icon: 'C', editorTitle: 'C (C17) Code', nullLabel: 'NULL' },
  cpp: { label: 'C++ (C++20)', icon: 'C+', editorTitle: 'C++ (C++20) Code', nullLabel: 'nullptr' },
  csharp: { label: 'C# (.NET)', icon: 'C#', editorTitle: 'C# (.NET) Code', nullLabel: 'null' },
  go: { label: 'Go (Golang)', icon: 'Go', editorTitle: 'Go (Golang) Code', nullLabel: 'nil' },
  rust: { label: 'Rust', icon: 'Rs', editorTitle: 'Rust Code', nullLabel: 'None' },
};
