import { serialFlush } from './serialFlush';

/** The gate every native mirror writes through: never two tasks at once, FIFO, flush a no-op when nothing is owed. */
describe('serialFlush', () => {
  it('writes nothing when nothing is owed', async () => {
    const write = vi.fn(async () => {});
    await serialFlush(() => false, write).flush();
    expect(write).not.toHaveBeenCalled();
  });

  it('never runs two tasks at once, and a task queued behind another runs after it', async () => {
    const order: string[] = [];
    let open: () => void = () => {};
    const gate = serialFlush(
      () => true,
      async () => {
        order.push('write start');
        await new Promise<void>((r) => (open = r));
        order.push('write end');
      }
    );
    const first = gate.flush();
    const removal = gate.run(async () => {
      order.push('removal');
    });
    await Promise.resolve();
    expect(order).toEqual(['write start']);
    open();
    await first;
    await removal;
    expect(order).toEqual(['write start', 'write end', 'removal']);
  });

  it('a flush called while a write is in flight resolves only after it', async () => {
    let calls = 0;
    let owed = true;
    const gate = serialFlush(
      () => owed,
      async () => {
        calls++;
        owed = false;
      }
    );
    await Promise.all([gate.flush(), gate.flush()]);
    expect(calls).toBe(1);
  });

  it('a task that REJECTS is accused once, its caller sees the error, and the gate goes on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gate = serialFlush(
      () => true,
      async () => {}
    );
    let fail: (e: Error) => void = () => {};
    const failing = gate.run(() => new Promise<void>((_, rej) => (fail = rej)));
    const waiter = gate.run(async () => {});
    const flushed = gate.flush();
    fail(new Error('boom'));
    await expect(failing).rejects.toThrow('boom');
    await waiter;
    await flushed;
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[SERIAL_FLUSH]'));
    const after = vi.fn(async () => {});
    await gate.run(after);
    expect(after).toHaveBeenCalled();
    error.mockRestore();
  });
});
