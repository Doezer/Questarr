import { useLocalStorageState } from "./use-local-storage-state";

export type ViewMode = "grid" | "list";
/** The library also offers a shelf of cases. */
export type LibraryViewMode = ViewMode | "shelf";
export type ListDensity = "comfortable" | "compact";

const VALID_VIEW_MODES: readonly LibraryViewMode[] = ["grid", "list"];
const VALID_LIBRARY_VIEW_MODES: readonly LibraryViewMode[] = ["grid", "list", "shelf"];
const VALID_DENSITIES: ListDensity[] = ["comfortable", "compact"];

interface ViewControls<M extends LibraryViewMode> {
  viewMode: M;
  setViewMode: (mode: LibraryViewMode) => void;
  listDensity: ListDensity;
  setListDensity: (density: ListDensity) => void;
}

interface ViewControlsOptions {
  /** Accept the shelf view (library only). Without it a stored "shelf" falls back to grid. */
  allowShelf?: boolean;
}

export function useViewControls(
  pageKey: string,
  options: { allowShelf: true }
): ViewControls<LibraryViewMode>;
export function useViewControls(
  pageKey: string,
  options?: ViewControlsOptions
): ViewControls<ViewMode>;
export function useViewControls(pageKey: string, options: ViewControlsOptions = {}) {
  const [viewMode, setViewMode] = useLocalStorageState<string>(`${pageKey}ViewMode`, "grid");
  const [listDensity, setListDensity] = useLocalStorageState<string>(
    `${pageKey}ListDensity`,
    "comfortable"
  );
  const valid = options.allowShelf ? VALID_LIBRARY_VIEW_MODES : VALID_VIEW_MODES;

  return {
    viewMode: (valid.includes(viewMode as LibraryViewMode) ? viewMode : "grid") as LibraryViewMode,
    setViewMode: (mode: LibraryViewMode) => setViewMode(mode),
    listDensity: (VALID_DENSITIES.includes(listDensity as ListDensity)
      ? listDensity
      : "comfortable") as ListDensity,
    setListDensity: (density: ListDensity) => setListDensity(density),
  };
}
