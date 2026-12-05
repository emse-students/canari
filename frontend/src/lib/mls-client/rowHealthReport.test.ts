import {
  reportRowHealth,
  resetRowHealthReportForTests,
  setRowHealthReporter,
} from './rowHealthReport';

/**
 * The rows-before-ratchet events reach the server (`[ROW_HEALTH]`), fire-and-forget: a lost report
 * costs a count, never a row, and never throws into the path that reported it.
 */
describe('reportRowHealth', () => {
  afterEach(() => {
    setRowHealthReporter(null);
    resetRowHealthReportForTests();
    vi.restoreAllMocks();
  });

  it('hands the report to the wired reporter', () => {
    const reporter = vi.fn().mockResolvedValue(null);
    setRowHealthReporter(reporter);
    reportRowHealth({ kind: 'poison-row', count: 1, errorName: 'DataCloneError' });
    expect(reporter).toHaveBeenCalledExactlyOnceWith({
      kind: 'poison-row',
      count: 1,
      errorName: 'DataCloneError',
    });
  });

  it('a rejected or throwing reporter is said, never thrown into the caller', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRowHealthReporter(() => Promise.reject(new Error('offline')));
    reportRowHealth({ kind: 'acks-withheld', phase: 'opened', count: 2 });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    setRowHealthReporter(() => {
      throw new Error('torn down');
    });
    expect(() =>
      reportRowHealth({ kind: 'acks-withheld', phase: 'closed', count: 2 })
    ).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  // A THROTTLED OR OFFLINE SERVER IS SAID ONCE PER PAGE, then at debug: repeating it is noise.
  it('a second undelivered report goes to debug, not to WARN', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setRowHealthReporter(() => Promise.reject(new Error('429')));
    reportRowHealth({ kind: 'poison-row', count: 1, errorName: 'DataError' });
    reportRowHealth({ kind: 'poison-row', count: 1, errorName: 'DataError' });
    await vi.waitFor(() => expect(debug).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('with no reporter wired, says so at debug and does nothing else', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    reportRowHealth({ kind: 'poison-row', count: 1, errorName: 'DataError' });
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('no reporter is wired'));
  });
});
