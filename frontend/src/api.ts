// Типы зеркалят backend/app/models/schemas.py. Менять синхронно с бэкендом.

export type ChecklistItem = {
  item: string;
  where: string;
};

export type Source = {
  title: string;
  url?: string | null;
  point?: string | null;
};

export type Service = {
  id: string;
  title: string;
  situation: string;
  summary: string;
  who: string;
  amount: string;
  deadline: string;
  checklist: ChecklistItem[];
  sources: Source[];
};

export type Situation = {
  id: string;
  title: string;
  service_ids: string[];
};

export type Citation = {
  chunk_id: string;
  doc_title: string;
  doc_number?: string | null;
  doc_date?: string | null;
  location?: string | null;
  url?: string | null;
  quote: string;
};

export type ChatResponse = {
  answer: string;
  citations: Citation[];
  refusal: boolean;
  suggested_services: string[];
  latency_ms: number;
  source?: string;
  presentation?: ChatPresentation | null;
  context_services?: string[];
};

export type ChatOption = { service_id: string; title: string; question: string; plan_question?: string | null };

export type ChatPresentation =
  | { kind: 'checklist'; service_id: string; title: string; items: string[]; authority: string; cost: string }
  | { kind: 'plan'; service_id: string; title: string; items: string[]; authority: string; deadline: string; cost: string }
  | { kind: 'options'; intent: 'clarify' | 'services'; intro: string; options: ChatOption[] };

export type ChatRequest = {
  message: string;
  session_id?: string;
  service_id?: string;
  top_k?: number;
  effort?: 'quick' | 'standard' | 'deep';
  rich_ui?: boolean;
  context_services?: string[];
};

// Планы и необязательные аккаунты (backend/app/api/plan_routes.py).
export type PlanService = { service_id: string; done: number[] };
export type Plan = { id: string; title: string; created_at: string; services: PlanService[] };
export type AuthUser = { email: string };
export type AuthResult = { token: string; user: AuthUser };

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") return body.detail;
    if (typeof body?.detail?.reason === "string") return body.detail.reason;
  } catch {
    // тело не JSON — отдаём статус
  }
  return `API вернул ${res.status}`;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(await readError(res));
  return res.json() as Promise<T>;
}

export const fetchServices = () => getJson<Service[]>("/api/services");
export const fetchSituations = () => getJson<Situation[]>("/api/situations");

function portalAuthHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export type ChatQuota = { limit: number; remaining: number | null };

export async function fetchChatQuota(signal?: AbortSignal): Promise<ChatQuota> {
  const res = await fetch('/api/chat/quota', { headers: portalAuthHeaders(), signal, cache: 'no-store' });
  if (!res.ok) throw new ApiError(await readError(res), res.status);
  return res.json() as Promise<ChatQuota>;
}

export async function streamChat(
  body: ChatRequest, file: File | null, signal: AbortSignal, onChunk: (text: string) => void,
): Promise<ChatResponse> {
  const headers = portalAuthHeaders();
  let payload: BodyInit;
  if (file) {
    const form = new FormData();
    form.append('file', file);
    form.append('message', body.message);
    if (body.session_id) form.append('session_id', body.session_id);
    if (body.effort) form.append('effort', body.effort);
    payload = form;
  } else {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(file ? '/api/chat/attachment/stream' : '/api/chat/stream', {
    method: 'POST', headers, body: payload, signal,
  });
  if (!res.ok) throw new ApiError(await readError(res), res.status);
  if (!res.body) throw new Error('Не удалось открыть поток ответа.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'delta') onChunk(event.text);
        if (event.type === 'done') return event.response as ChatResponse;
        if (event.type === 'error') throw new Error(event.message);
      }
      if (done) throw new Error('Ответ прервался. Попробуйте ещё раз.');
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function postChat(body: ChatRequest): Promise<ChatResponse> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { ...portalAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.json() as Promise<ChatResponse>;
}

export async function transcribe(blob: Blob): Promise<string> {
  const form = new FormData();
  form.append("file", blob, "voice.webm");
  const res = await fetch("/api/voice/transcribe", { method: "POST", body: form });
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { text: string };
  return data.text;
}

// --- аккаунт и планы ---------------------------------------------------------

const TOKEN_KEY = "darechy:token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // приватный режим: токен не сохраняем
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(await readError(res), res.status);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const registerUser = (email: string, password: string) =>
  request<AuthResult>("POST", "/api/auth/register", { email, password });
export const loginUser = (email: string, password: string) =>
  request<AuthResult>("POST", "/api/auth/login", { email, password });
export const logoutUser = () => request<void>("POST", "/api/auth/logout");
export const fetchMe = () => request<AuthUser>("GET", "/api/auth/me");
export const listPlans = () => request<Plan[]>("GET", "/api/plans");
export const createPlanApi = (title: string, serviceIds: string[]) =>
  request<Plan>("POST", "/api/plans", { title, service_ids: serviceIds });
export const deletePlanApi = (id: string) => request<void>("DELETE", `/api/plans/${encodeURIComponent(id)}`);
export const setDoneApi = (id: string, serviceId: string, items: number[]) =>
  request<{ done: number[] }>(
    "PUT",
    `/api/plans/${encodeURIComponent(id)}/services/${encodeURIComponent(serviceId)}/done`,
    { items },
  );
