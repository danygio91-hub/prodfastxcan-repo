import type { JobOrder, WorkGroup, OverallStatus } from "@/types";
import { getDerivedJobStatus } from "./job-status";
import type { PhaseTypeConfig } from "./phase-utils";


/**
 * @deprecated Utilizzare getDerivedJobStatus da @/lib/job-status per coerenza SSoT.
 */
export function getOverallStatus(
    item: JobOrder | WorkGroup,
    phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): OverallStatus {
    return getDerivedJobStatus(item, phaseTypes);
}
