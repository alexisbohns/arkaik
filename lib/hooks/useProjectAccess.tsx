"use client";

import { createContext, useContext, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ProjectAccessInfo } from "@/lib/data/data-provider";
import { deriveProjectAccess, projectAccessQueryOptions } from "@/lib/data/project-queries";
import { isHostedProjectId } from "@/lib/data/remote-provider";

export type ProjectAccess = ProjectAccessInfo & { loading: boolean };

const ProjectAccessContext = createContext<ProjectAccess | null>(null);

/**
 * Reads what the user may do to the open project once, for the whole project
 * chrome, so every surface asks the same question of the same entry
 * (`projectAccessQueryOptions`). Only a hosted project has anything to ask: a
 * local or seed id never reaches the network and is always the owner.
 */
export function ProjectAccessProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const hosted = isHostedProjectId(projectId);
  const result = useQuery({ ...projectAccessQueryOptions(projectId), enabled: hosted });
  // `isPending`, not `isLoading`: a disabled query is pending forever, and the
  // pending flag only matters to a hosted project, which is the enabled case.
  const { data, isPending } = result;
  const value = useMemo(() => deriveProjectAccess(projectId, data, isPending), [projectId, data, isPending]);
  return <ProjectAccessContext.Provider value={value}>{children}</ProjectAccessContext.Provider>;
}

/** Outside a provider (a surface rendered on its own) the user owns what they see. */
const OWNER: ProjectAccess = { access: "owner", loading: false };

export function useProjectAccess(): ProjectAccess {
  return useContext(ProjectAccessContext) ?? OWNER;
}

/**
 * Whether the user may change the project. False for a reader and, for a
 * hosted project, until the server has answered — fail closed.
 */
export function useCanEdit(): boolean {
  return useProjectAccess().access === "owner";
}
