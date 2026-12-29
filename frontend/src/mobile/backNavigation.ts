/**
 * LIFO registry for Android hardware Back / gesture navigation inside the mobile shell.
 * Handlers return `true` when they consumed the Back event (e.g. closed a detail page
 * or returned to the overview tab) and `false` to let the shell fall through.
 */
export type MobileBackHandler = () => boolean;

interface BackHandlerEntry {
  token: number;
  handler: MobileBackHandler;
}

const backHandlers: BackHandlerEntry[] = [];
let nextBackToken = 1;

export function registerMobileBackHandler(handler: MobileBackHandler): () => void {
  const token = nextBackToken;
  nextBackToken += 1;
  backHandlers.push({ token, handler });

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const index = backHandlers.findIndex((entry) => entry.token === token);
    if (index !== -1) {
      backHandlers.splice(index, 1);
    }
  };
}

export function dispatchMobileBack(): boolean {
  for (let index = backHandlers.length - 1; index >= 0; index -= 1) {
    const entry = backHandlers[index];
    if (!entry) continue;
    try {
      if (entry.handler()) return true;
    } catch {
      // Isolate handler errors so Back navigation never deadlocks.
    }
  }
  return false;
}
