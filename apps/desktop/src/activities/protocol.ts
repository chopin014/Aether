import type { DesktopActivitiesConfig, DesktopActivitiesState, DesktopGameSearchResult } from "shared-types";

/** Messages from the main process to the detection process. */
export type ActivitiesHostRequest =
    | { type: "configure"; config: DesktopActivitiesConfig }
    | { type: "search"; id: number; query: string; limit: number };

/** Messages from the detection process to the main process. */
export type ActivitiesHostResponse =
    | { type: "state"; state: DesktopActivitiesState }
    | { type: "search-result"; id: number; results: DesktopGameSearchResult[] };
