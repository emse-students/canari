import { Log } from '$lib/utils/Log';

/**
 * The base permissions of every role, read from the roles the WORKSPACE read already carries
 * (`GET /api/channels/workspaces/by-slug/:slug` returns each role with its `permissions`), so the
 * permission grid costs no request of its own: it used to ask `GET /api/channels/roles/:id/permissions`
 * once per role (5 to 15 distinct addresses in a row, which the host's crawl protection counts).
 *
 * A ROLE WITH NO PERMISSION LIST IS NOT A ROLE THAT GRANTS NOTHING: it THROWS, and the load fails out
 * loud, exactly as a failed per-role read did (a Moderateur role drawn as emptied, production
 * 2026-11-10). Never defaulted to `[]`.
 *
 * @throws Error naming the role when its list is absent.
 */
export function rolePermissionsOf(
  roles: ReadonlyArray<{ id: string; permissions?: string[] }>
): Record<string, string[]> {
  Log.d('rolePermissionsOf', { roles: roles.length });
  const perms: Record<string, string[]> = {};
  for (const role of roles) {
    if (!Array.isArray(role.permissions)) {
      throw new Error(`role ${role.id.slice(0, 8)} came without its permission list`);
    }
    perms[role.id] = role.permissions;
  }
  return perms;
}
