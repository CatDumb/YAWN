import { useSearchParams } from "next/navigation";

const FILTERS = [
  "search",
  "start_date",
  "end_date",
  "reconciliation_only",
  "outcome",
] as const;
export type FilterName = (typeof FILTERS)[number];
export type FilterValues = Partial<Record<FilterName, string>>;

/** Page number and filters from the address, so back and reload restore the same list. */
export function useQueryState() {
  const params = new URLSearchParams(useSearchParams()?.toString());
  const page = Math.max(1, Math.trunc(Number(params.get("page"))) || 1);
  const filters: FilterValues = {};
  for (const name of FILTERS) {
    const value = params.get(name);
    if (value) filters[name] = value;
  }

  function show(nextPage: number, nextFilters: FilterValues) {
    const next = new URLSearchParams(nextFilters);
    if (nextPage > 1) next.set("page", String(nextPage));
    // Next.js keeps useSearchParams in step with the native history API.
    window.history.pushState(
      null,
      "",
      `${window.location.pathname}${next.size ? `?${next}` : ""}`,
    );
  }

  return {
    page,
    filters,
    filtered: Object.keys(filters).length > 0,
    apiQuery: new URLSearchParams({
      page: String(page),
      ...filters,
    }).toString(),
    showPage: (nextPage: number) => show(nextPage, filters),
    applyFilters: (nextFilters: FilterValues) => show(1, nextFilters),
  };
}
