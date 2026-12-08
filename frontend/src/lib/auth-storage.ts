export interface SessionSnapshot {
  tenantName: string | null;
  subscriptionEnd: string | null;
}

const EMPTY_SESSION: SessionSnapshot = { tenantName: null, subscriptionEnd: null };

let snapshot: SessionSnapshot = EMPTY_SESSION;
const listeners = new Set<() => void>();

function publish(next: SessionSnapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSessionSnapshot(): SessionSnapshot {
  return snapshot;
}

export function getSessionServerSnapshot(): SessionSnapshot {
  return EMPTY_SESSION;
}

export function setSession(name: string | null, subscriptionEnd: string | null): void {
  publish({ tenantName: name, subscriptionEnd });
}

export function clearSession(): void {
  publish(EMPTY_SESSION);
}
