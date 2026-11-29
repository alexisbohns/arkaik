"use client";

import { useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Which settings group is active: `?section=<group id>`, else `fallback`
 * (an unknown id falls back too, so a stale link never lands on nothing).
 * Selecting REPLACES the URL entry — moving between groups is navigation
 * within one page, not history worth a back press each.
 */
export function useSettingsSection(groupIds: readonly string[], fallback?: string) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const asked = params.get("section");
  const first = fallback && groupIds.includes(fallback) ? fallback : (groupIds[0] ?? "");
  const activeGroupId = asked && groupIds.includes(asked) ? asked : first;

  const selectGroup = useCallback(
    (groupId: string) => {
      const next = new URLSearchParams(params.toString());
      next.set("section", groupId);
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  return { activeGroupId, selectGroup };
}
