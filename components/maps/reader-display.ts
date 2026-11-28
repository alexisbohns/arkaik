import type { MapDisplayOptions } from "@arkaik/schema";
import type { Project } from "@/lib/data/types";

/**
 * The project as a reader of a shared one sees it: their own display choices
 * for this map laid over the stored ones, exactly where a save would put them
 * (`metadata.map_display[mapId]`), without saving anything. A reader cannot
 * write the project, but how a map is drawn for them is still theirs to pick,
 * for as long as the tab lives. No choices → the project as it is.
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
