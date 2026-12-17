/** What a fixture handler is given. */
export interface DemoRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

/** One answered endpoint: `:name` segments of {@link Route.path} are captured as params. */
export interface Route {
  method: string;
  path: string;
  handle: (req: DemoRequest, params: Record<string, string>) => unknown | Promise<unknown>;
}

const ROUTES: Route[] = [];

/** Declares a GET fixture. `T` is the app's own type of the answer, so a changed type breaks the demo at `bun run check`. */
export function get<T>(
  path: string,
  handle: (req: DemoRequest, params: Record<string, string>) => T
): void {
  ROUTES.push({ method: 'GET', path, handle });
}

/** Declares a POST fixture. */
export function post<T>(
  path: string,
  handle: (req: DemoRequest, params: Record<string, string>) => T
): void {
  ROUTES.push({ method: 'POST', path, handle });
}

/** Declares a fixture for every method (PUT, PATCH, DELETE, ...) of a path. */
export function any<T>(
  path: string,
  handle: (req: DemoRequest, params: Record<string, string>) => T
): void {
  ROUTES.push({ method: '*', path, handle });
}

function compile(path: string): RegExp {
  const source = path
    .split('/')
    .map((seg) =>
      seg.startsWith(':') ? `(?<${seg.slice(1)}>[^/]+)` : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    )
    .join('/');
  return new RegExp(`^${source}/?$`);
}

/** Finds the route answering a request, with its captured params, or `null`. */
export function matchRoute(
  req: DemoRequest
): { route: Route; params: Record<string, string> } | null {
  for (const route of ROUTES) {
    if (route.method !== '*' && route.method !== req.method) continue;
    const m = compile(route.path).exec(req.path);
    if (m) return { route, params: { ...m.groups } };
  }
  return null;
}
