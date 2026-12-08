/** Hands pasted files from a terminal to the file-drop handler (FileDrop.svelte). */
export const dropbus: {
  pasteFiles: null | ((pane: { server: string; session_id: string; block_id: string }, paths: string[], tmp?: boolean) => Promise<unknown>);
} = { pasteFiles: null };
