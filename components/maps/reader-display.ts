import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { MapDisplayOptions } from "@arkaik/schema";
import type { Project } from "@/lib/data/types";

/**
 * The project as a reader of a shared one sees it: their own display choices
 * for this map laid over the stored ones, exactly where a save would put them
 * (`metadata.map_display[mapId]`), without saving anything. A reader cannot
 * write the project, but how a map is drawn for them is still theirs to pick,
 * and this browser keeps them (`useReaderDisplay` below). No choices → the project as it is.
 */
export function withReaderDisplay(
  project: Project | undefined,
  mapId: string,
  readerDisplay: MapDisplayOptions,
): Pick<Project, "metadata"> | undefined {
  if (!project || Object.keys(readerDisplay).length === 0) return project;
  const metadata = project.metadata ?? {};
  const overrides = metadata.map_display ?? {};
  return {
    metadata: { ...metadata, map_display: { ...overrides, [mapId]: { ...overrides[mapId], ...readerDisplay } } },
  };
}

/*
 * A reader's display choices, kept in this browser per project and map so a
 * reload does not throw them away. Shaped like lib/utils/product-scope-store.ts:
 * the snapshot is the stored JSON string — a primitive, so referentially stable
 * — and the parsed value is memoised on it. localStorage is best-effort: a
 * blocked or full store means the choice lasts the tab, as it did before.
 */
const READER_DISPLAY_PREFIX = "arkaik:reader-display:";
const readerCache = new Map<string, string>();
const readerListeners = new Set<() => void>();

function readerKey(projectId: string, mapId: string): string {
  return `${READER_DISPLAY_PREFIX}${projectId}:${mapId}`;
}

function readReaderDisplay(key: string): string {
  if (!readerCache.has(key)) {
    let stored = "";
    if (typeof window !== "undefined") {
      try {
        stored = window.localStorage.getItem(key) ?? "";
      } catch {
        stored = "";
      }
    }
    readerCache.set(key, stored);
  }
  return readerCache.get(key) ?? "";
}

function parseReaderDisplay(raw: string): MapDisplayOptions {
  if (raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as MapDisplayOptions) : {};
  } catch {
    return {};
  }
}

function subscribeReaderDisplay(listener: () => void): () => void {
  readerListeners.add(listener);
  return () => {
    readerListeners.delete(listener);
  };
}

/**
 * `[display, patch]` for a reader of this map: what they picked last time in
 * this browser, and a setter that merges a patch, persists it and notifies
 * every map reading the same key. Never touches the project.
 */
export function useReaderDisplay(
  projectId: string,
  mapId: string,
): [MapDisplayOptions, (patch: MapDisplayOptions) => void] {
  const key = readerKey(projectId, mapId);
  const raw = useSyncExternalStore(
    subscribeReaderDisplay,
    () => readReaderDisplay(key),
    () => "",
  );
  const display = useMemo(() => parseReaderDisplay(raw), [raw]);
  const patch = useCallback(
    (next: MapDisplayOptions) => {
      const merged = JSON.stringify({ ...parseReaderDisplay(readReaderDisplay(key)), ...next });
      readerCache.set(key, merged);
      try {
        window.localStorage.setItem(key, merged);
      } catch {
        // Best-effort: the choice still holds for this tab.
      }
      for (const listener of readerListeners) listener();
    },
    [key],
  );
  return [display, patch];
}
