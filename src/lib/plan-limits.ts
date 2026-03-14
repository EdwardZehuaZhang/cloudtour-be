import type { PlanLimitsMap } from "@cloudtour/types";

export const PLAN_LIMITS: PlanLimitsMap = {
  free: {
    tours: 2,
    scenes_per_tour: 3,
    storage_bytes: 1 * 1024 * 1024 * 1024,
    members: 1,
  },
  pro: {
    tours: null,
    scenes_per_tour: 20,
    storage_bytes: 50 * 1024 * 1024 * 1024,
    members: 10,
  },
  enterprise: {
    tours: null,
    scenes_per_tour: null,
    storage_bytes: 500 * 1024 * 1024 * 1024,
    members: null,
  },
};
