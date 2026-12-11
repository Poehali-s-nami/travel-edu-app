export type ActivityMetric = "active" | "views" | "completed";
export type ActivityTotals = Record<ActivityMetric, number>;
export type ActivityFilters = { from: string; to: string; trackId: string };
export type ActivityPerson = { id: string; name: string; views: number; completed: number };
export type ActivityLesson = { id: string; title: string; views: number; completedAt: string | null };
export type ActivityPage<T> = { rows: T[]; hasMore: boolean };
