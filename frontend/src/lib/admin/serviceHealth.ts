/**
 * THE PER-SERVICE STATUS TILES of `/admin/status` (observatory remainder): core-service probes the
 * other services' own liveness routes and answers one measured row each. A service that does not
 * answer is `ok: false` (measured); the whole read failing is `null` = NOT MEASURED. Never a green
 * tile for a service nobody asked, and never a hidden section.
 */
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/** The services a tile exists for, in display order. */
export const SERVICE_IDS = ['core', 'social', 'chat-delivery', 'media'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

/** One probe result: `ms` is the round trip when the service answered, else null. */
export interface ServiceHealthRow {
  id: ServiceId;
  ok: boolean;
  ms: number | null;
}

/** Whether `value` has the documented shape; anything else is "not measured", never a guess. */
export function isServiceHealth(value: unknown): value is { services: ServiceHealthRow[] } {
  const v = value as { services?: unknown } | null;
  return (
    Array.isArray(v?.services) &&
    v.services.every(
      (r: Partial<ServiceHealthRow> | null) =>
        typeof r?.id === 'string' &&
        (SERVICE_IDS as readonly string[]).includes(r.id) &&
        typeof r.ok === 'boolean' &&
        (r.ms === null || typeof r.ms === 'number')
    )
  );
}

/** The tile's name in the reader's language. */
export function serviceLabel(id: ServiceId): string {
  switch (id) {
    case 'core':
      return m.admin_status_service_core();
    case 'social':
      return m.admin_status_service_social();
    case 'chat-delivery':
      return m.admin_status_service_chat_delivery();
    case 'media':
      return m.admin_status_service_media();
  }
}

/**
 * Reads the rows, in {@link SERVICE_IDS} order. `null` means NOT MEASURED (the read failed or
 * answered something else); the failure is logged.
 */
export async function fetchServiceHealth(): Promise<ServiceHealthRow[] | null> {
  Log.d('admin.status.serviceHealth fetch');
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/admin/service-health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body: unknown = await res.json();
    if (!isServiceHealth(body)) throw new Error('unexpected shape');
    return SERVICE_IDS.flatMap((id) => body.services.filter((r) => r.id === id));
  } catch (e) {
    Log.w('admin.status.serviceHealth failed - the page says "not measured"', e);
    return null;
  }
}
