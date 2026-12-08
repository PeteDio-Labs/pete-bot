/**
 * Toolkits: named groups of the media assistant's tools, switched with LAB_MEDIA_TOOLKITS so
 * Qwen can be tried with different tool sets and the routing metrics compared (Pedro,
 * 2026-11-12). Unset means every kit, which is the behaviour before toolkits existed.
 *
 *   LAB_MEDIA_TOOLKITS=core,health
 *
 * ⚠ A KIT NAME THAT IS NOT HERE STOPS STARTUP. A typo must not leave the assistant running
 * with a smaller tool set than the operator asked for and metrics that say nothing is wrong.
 * ⚠ EVERY TOOL BELONGS TO A KIT. A tool in no kit would vanish whenever a subset is chosen,
 * so a test fails when a media tool is added without one.
 */
import type { LabTool } from './tools/types.js';

export const MEDIA_TOOLKITS: Record<string, readonly string[]> = {
  core: ['find_in_library', 'trace_request', 'list_queue', 'list_queue_errors', 'diagnose_missing'],
  health: ['check_vpn', 'diagnose_dead_download', 'check_storage_pools', 'check_mounts', 'check_disk_space', 'check_indexers'],
  audit: ['check_seerr_drift', 'check_app_versions', 'list_partial_files', 'get_now_playing'],
  subtitles: ['check_subtitles', 'find_subtitles', 'request_action'],
  search: ['search_knowledge'],
  doctor: ['ask_doctor'],
};

export const ALL_TOOLKITS = Object.keys(MEDIA_TOOLKITS);

/** Unset or blank selects every kit. Throws on an unknown name, naming the valid ones. */
export function parseToolkits(raw: string | undefined): string[] {
  const names = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) return [...ALL_TOOLKITS];
  const unknown = names.filter((n) => !Object.hasOwn(MEDIA_TOOLKITS, n));
  if (unknown.length) throw new Error(`LAB_MEDIA_TOOLKITS names no such toolkit: ${unknown.join(', ')}. Valid: ${ALL_TOOLKITS.join(', ')}`);
  return [...new Set(names)].sort();
}

export function selectMediaTools(all: readonly LabTool[], kits: readonly string[]): Map<string, LabTool> {
  const wanted = new Set(kits.flatMap((k) => MEDIA_TOOLKITS[k] ?? []));
  return new Map(all.filter((t) => wanted.has(t.name)).map((t) => [t.name, t] as const));
}
