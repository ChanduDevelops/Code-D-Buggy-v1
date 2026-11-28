import { ExecuteRequest, RuntimeHealthResponse, TraceResponse } from '../types/trace';

export async function executeCode(
  req: ExecuteRequest,
  apiBaseUrl = ''
): Promise<TraceResponse> {
  const res = await fetch(`${apiBaseUrl}/api/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Backend execution error (${res.status}): ${errText}`);
  }
  return (await res.json()) as TraceResponse;
}

export async function fetchRuntimeHealth(
  apiBaseUrl = ''
): Promise<RuntimeHealthResponse | null> {
  try {
    const res = await fetch(`${apiBaseUrl}/api/health`);
    if (!res.ok) return null;
    return (await res.json()) as RuntimeHealthResponse;
  } catch {
    return null;
  }
}
