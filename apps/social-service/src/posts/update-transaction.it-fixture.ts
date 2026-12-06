/**
 * An edit runs in ONE transaction (`PostsService.updatePost`): a unit spec that stubs the post
 * repository hands it a manager that runs the work on itself, reads and writes the post through the
 * same stub, and answers the row lock (`SELECT 1 FROM posts ... FOR UPDATE`) with nothing - the
 * lock's behaviour is the PostgreSQL integration spec's to prove, not a mock's.
 *
 * It only fills what the stub does not define, so a spec with its own `transaction` keeps it.
 */
export function withUpdateTransaction<R extends { manager?: Record<string, unknown> }>(
  postRepo: R
): R {
  const manager = (postRepo.manager ??= {});
  manager.transaction ??= (work: (m: unknown) => unknown) => work(manager);
  manager.getRepository ??= () => postRepo;
  manager.query ??= () => Promise.resolve([]);
  return postRepo;
}
