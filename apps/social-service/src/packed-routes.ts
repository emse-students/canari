import type { PackedRoute } from './packed-body';

/**
 * The routes of this app that may carry a packed body (packed-body.ts), and the most leaves each
 * unpacked body may hold. Ceilings: the availability and space creation use the DTO worst cases the
 * `request-body-leaves` baseline records (200 lines x 4 + 100 exceptions x 2, and 1930); the forms
 * DTOs have no `@ArrayMaxSize` on their items, so their cap is a policy number well above any real
 * form (the 15 MB body limit bounds the rest). Every entry is a route a client's
 * `packWhenOverBudget` calls (frontend `forms/api.ts`, `bookings/api.ts`).
 */
const FORMS_MAX_LEAVES = 20_000;
const id = '[^/]+';

export const PACKED_ROUTES: readonly PackedRoute[] = [
  { method: 'POST', path: /^\/api\/forms$/, maxLeaves: FORMS_MAX_LEAVES },
  { method: 'PATCH', path: new RegExp(`^/api/forms/${id}$`), maxLeaves: FORMS_MAX_LEAVES },
  { method: 'PUT', path: new RegExp(`^/api/forms/${id}/draft$`), maxLeaves: FORMS_MAX_LEAVES },
  { method: 'POST', path: new RegExp(`^/api/forms/${id}/submit$`), maxLeaves: FORMS_MAX_LEAVES },
  {
    method: 'PUT',
    path: new RegExp(`^/api/forms/${id}/submissions/${id}/answers$`),
    maxLeaves: FORMS_MAX_LEAVES,
  },
  {
    method: 'POST',
    path: new RegExp(`^/api/public/forms/${id}/submit$`),
    maxLeaves: FORMS_MAX_LEAVES,
  },
  { method: 'POST', path: /^\/api\/bookings\/spaces$/, maxLeaves: 1930 },
  {
    method: 'PUT',
    path: new RegExp(`^/api/bookings/resources/${id}/availability$`),
    maxLeaves: 1000,
  },
];
