// @vitest-environment happy-dom
/**
 * THE PLATFORM'S CHECKPOINT-SKIP BUDGET REALLY REACHES THE PERSISTER `setupMessageHandler` BUILDS.
 *
 * The persister's own tests inject a budget; this one drives the persister the pipeline actually
 * wires, with only the platform faked, so it fails if the wiring is hard-coded to either answer: a
 * phone defers a receive-only drain's checkpoint (no server switch since 2026-12-26), anything else
 * still checkpoints.
 */
import type { MlsStatePersister } from '../mlsStatePersister';

const fake = vi.hoisted(() => ({
  nativeMobile: true,
  persisters: [] as MlsStatePersister[],
}));

vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => fake.nativeMobile,
}));

vi.mock('../mlsStatePersister', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mlsStatePersister')>();
  return {
    ...actual,
    createMlsStatePersister: (config: Parameters<typeof actual.createMlsStatePersister>[0]) => {
      const persister = actual.createMlsStatePersister(config);
      fake.persisters.push(persister);
      return persister;
    },
  };
});

vi.mock('$lib/utils/hex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/hex')>()),
  saveMlsState: vi.fn().mockResolvedValue(undefined),
  saveMlsStateEncrypted: vi.fn().mockResolvedValue(undefined),
  purgeLegacyPlainMlsState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/utils/scheduling/yieldToMainThread', () => ({
  yieldToMainThread: vi.fn().mockResolvedValue(undefined),
}));

import { setupMessageHandler } from './setupMessageHandler';
import { unregisterMlsStatePersister } from '../mlsStatePersisterRegistry';
import { createMlsServiceStub } from '../test/fixtures/mlsServiceStub';
import {
  createTestConversations,
  createTestMessageReactions,
} from '../test/fixtures/conversationMap';
import { flushMacrotask } from '../../../test/flush';

const live = { bufferUi: true, showOverlay: false };

/** Builds the pipeline and returns the persister it wired, with its service's checkpoint spy. */
function wire() {
  const mlsService = createMlsServiceStub({});
  setupMessageHandler({
    mlsService,
    storage: null,
    userId: 'user-a',
    deviceKey: () => 'device-key',
    historyBaseUrl: 'https://hist',
    conversations: createTestConversations([]),
    messageReactions: createTestMessageReactions(),
    recoveryTimers: new Map(),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    addMessageToChat: vi.fn().mockResolvedValue(undefined),
    loadHistoryForConversation: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
  } as never);
  const persister = fake.persisters[fake.persisters.length - 1];
  return { persister, persistCheckpoint: mlsService.persistCheckpoint as ReturnType<typeof vi.fn> };
}

/** One live drain that only received one application frame. */
async function receiveOnlyDrain(persister: MlsStatePersister) {
  persister.onBulkIngestStart();
  persister.scheduleDeferred();
  await persister.onBulkIngestEnd(live);
  await flushMacrotask();
}

describe('setupMessageHandler wires the checkpoint-skip budget into its persister', () => {
  beforeEach(() => {
    fake.nativeMobile = true;
    fake.persisters.length = 0;
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });
  afterEach(() => {
    unregisterMlsStatePersister();
    vi.restoreAllMocks();
  });

  it('on a phone: a receive-only drain defers its checkpoint', async () => {
    const { persister, persistCheckpoint } = wire();
    persistCheckpoint.mockClear();
    await receiveOnlyDrain(persister);
    expect(persistCheckpoint).not.toHaveBeenCalled();
  });

  it('off native mobile: still checkpoints', async () => {
    fake.nativeMobile = false;
    const { persister, persistCheckpoint } = wire();
    persistCheckpoint.mockClear();
    await receiveOnlyDrain(persister);
    expect(persistCheckpoint).toHaveBeenCalledTimes(1);
  });
});
