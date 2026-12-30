import type { UnsavedGuard } from './unsaved-guard';

// Electron-free core of quitting without losing text: every page saves first, for a few seconds at
// most, and only then do the windows close. main.ts wires it to the app's own events.

export type QuitGuard = Pick<
  UnsavedGuard,
  'save' | 'ask' | 'release' | 'mayHoldText'
>;

export interface SafeQuitDeps {
  /** One for each window with a page that can hold text. */
  guards(): QuitGuard[];
  hasWindows(): boolean;
  quit(): void;
  closeWindows(): void;
  /** The app's own note that its windows really close now. Others may take it back, too. */
  markQuitting(): void;
  cancelQuit(): void;
  isQuitting(): boolean;
}

export function createSafeQuit(deps: SafeQuitDeps) {
  let isSaving = false;
  // Set once every page may go: what makes the windows close.
  let leave: (() => void) | undefined;

  const isLeaving = () => leave !== undefined && deps.isQuitting();

  function letGo(how: () => void): void {
    leave = how;
    deps.markQuitting();
  }

  function stay(): void {
    leave = undefined;
    deps.cancelQuit();
  }

  /** It fails only when the window has gone meanwhile, and then nothing is left to lose. */
  async function ask(guard: QuitGuard): Promise<boolean> {
    try {
      return await guard.ask();
    } catch {
      return true;
    }
  }

  async function mayQuit(): Promise<boolean> {
    // Together, because the user waits for the slowest of them.
    const pages = await Promise.all(
      deps.guards().map(async (guard) => ({
        guard,
        result: await guard.save(),
      })),
    );
    const unsaved: QuitGuard[] = [];
    for (const { guard, result } of pages) {
      if (result === 'saved') continue;
      if (result === 'unsaved' && !(await ask(guard))) return false;
      unsaved.push(guard);
    }
    // Not before the last answer. A page may go only for a few seconds, and only if all of them do.
    for (const guard of unsaved) guard.release();
    return true;
  }

  /** `go` ends the app. Anything but app.quit() cannot be stopped any more once it has begun. */
  async function saveAndQuit(go = deps.quit): Promise<void> {
    if (isSaving) return;
    isSaving = true;
    const may = await mayQuit().finally(() => {
      isSaving = false;
    });
    if (!may) {
      stay();
      return;
    }
    letGo(deps.quit);
    go();
  }

  return {
    /** For the app's 'before-quit', which comes before any window is closed. */
    beforeQuit(event: { preventDefault(): void }): void {
      if (isLeaving()) return;
      if (!deps.hasWindows()) {
        letGo(deps.quit);
        return;
      }
      event.preventDefault();
      void saveAndQuit();
    },

    /** For the updater. On Windows it starts a program that opens Notesploy again once it has quit. */
    leaveFor(action: () => void): void {
      void saveAndQuit(action);
    },

    /**
     * For the macOS updater, which closes the windows itself and cannot be stopped. A page with
     * unsaved text refuses that, saves, and is closed again (unsaved-guard.ts).
     */
    beforeUpdate(): void {
      letGo(deps.closeWindows);
    },

    /**
     * Windows is about to shut down or to log off. True when it has to wait, because something
     * was typed a moment ago. The app then quits by itself, and Windows goes on.
     */
    sessionEnding(reasons: readonly string[]): boolean {
      if (isLeaving()) return false;
      const guards = deps.guards().filter((guard) => guard.mayHoldText());
      if (guards.length === 0) return false;
      if (reasons.includes('critical')) {
        // Nothing can delay this one. The save is begun and may still arrive.
        for (const guard of guards) void guard.save();
        return false;
      }
      void saveAndQuit();
      return true;
    },

    isLeaving,
    /** A page had more to save when its window was closed, which stopped the quit. */
    again(): void {
      if (isLeaving()) leave?.();
    },
    stay,
  };
}

export type SafeQuit = ReturnType<typeof createSafeQuit>;
