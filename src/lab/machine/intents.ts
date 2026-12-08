/**
 * Intents: what the plan state may pick, and the read tools each intent may use.
 *
 * ⚠ CODE OWNS THIS TABLE, NOT THE PROMPT. The model names an intent; the table decides which
 * tools may run for it and which one must. A tool outside an intent's list is dropped in
 * validate, so a small model that forgets a prompt rule cannot reach a tool it was not given.
 * ⚠ NO WRITE TOOL APPEARS HERE. A write intent (download, replace, subtitles, update) is handed
 * back to the original loop until the propose state ships, so writes keep the dry run and the
 * Confirm tap they have today.
 */
export const READ_INTENTS: Record<string, { tools: readonly string[]; required: readonly string[]; defaults: readonly string[]; hint: string }> = {
  missing: {
    hint: 'why a title or the stack is missing things, or nothing is downloading',
    tools: ['ask_doctor', 'trace_request', 'list_queue_errors', 'check_vpn', 'check_indexers', 'check_storage_pools', 'check_mounts', 'check_disk_space', 'diagnose_dead_download', 'find_in_library'],
    required: ['ask_doctor'],
    defaults: ['ask_doctor', 'trace_request'],
  },
  status: {
    hint: 'where one title is, who requested it, is it in the library',
    tools: ['trace_request', 'find_in_library', 'list_queue', 'get_now_playing'],
    required: [],
    defaults: ['trace_request'],
  },
  queue: {
    hint: 'download progress, speed, ETA, what is downloading, latest downloads',
    tools: ['list_queue', 'list_queue_errors', 'diagnose_dead_download'],
    required: [],
    defaults: ['list_queue'],
  },
  health: {
    hint: 'is the VPN, storage, indexers or an app healthy, versions, seerr drift',
    tools: ['check_vpn', 'check_storage_pools', 'check_mounts', 'check_disk_space', 'check_indexers', 'check_app_versions', 'check_seerr_drift', 'list_partial_files', 'get_now_playing', 'ask_doctor'],
    required: [],
    defaults: ['check_vpn', 'check_storage_pools', 'check_indexers'],
  },
};

/** Intents that change something. The machine hands these back and runs no tool for them. */
export const HANDOFF_INTENTS = ['download', 'replace', 'subtitles', 'update'] as const;

export const ALL_INTENTS = ['missing', 'status', 'queue', 'health', 'download', 'replace', 'subtitles', 'update', 'unclear'] as const;
export type Intent = (typeof ALL_INTENTS)[number];

export const isReadIntent = (i: string): boolean => Object.hasOwn(READ_INTENTS, i);

/** Tools whose only inputs are a title and a season. Code fills them from the plan's title, so the model never writes an argument. */
export const TITLE_TOOLS: readonly string[] = ['ask_doctor', 'trace_request', 'find_in_library'];
export const SEASON_TOOLS: readonly string[] = ['ask_doctor', 'trace_request'];
