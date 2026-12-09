/** A request for the Files panel to show a folder (a project's), maybe just its changes.
 * The page sets it and opens the panel; the panel takes it once it shows that server. */
export type FilesNav = { server: string; path: string; changes: boolean };

export const filesNav = $state<{ seq: number; pending: FilesNav | null }>({ seq: 0, pending: null });

export function showFiles(n: FilesNav) {
  filesNav.pending = n;
  filesNav.seq++;
}
