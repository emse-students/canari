/**
 * `$lib/mls-client` - MLS runtime surface (types, queue policy, WASM load).
 * Import from `$lib/mls-client`; prefer not to deep-import internal paths from app code.
 */
export type {
  IMlsService,
  DismissedGroupsRead,
  EndedGroupsRead,
  GroupMeta,
  UserGroupRow,
  MlsInitOptions,
  MlsBatchProcessResult,
  BulkIngestHandle,
  BulkIngestPhase,
  BulkIngestObserver,
  StateLoadFailure,
  LocalStateOpenResult,
} from './IMlsService';
export {
  SavedStateUnopenedError,
  SavedStateOfAnotherAccountError,
  noPinOpensState,
  recoveryOfStateLoadFailure,
  isKeystoreKeyUnavailable,
  isKeystorePromptDismissed,
  isMlsManagerAbsent,
  isMlsReloadUnreadable,
  isMlsStateNotWritten,
  MlsReloadFailedError,
  MlsSessionVacantError,
  VaultOwnerUnprovenError,
  LocalStateNotReadyError,
  GroupDrainAbandonedError,
  MailboxListingIncompleteError,
  untilListedWhole,
  type VaultRefusal,
} from './IMlsService';
export {
  loadAndInitWasm,
  migrateLegacyMlsStateBlob,
  wasmGraineSignatureEngine,
  wasmHistorySealEngine,
} from './mlsWasmLoader';
export {
  shouldAckAfterSuccess,
  shouldAckAfterException,
  shouldAckGroupResetControl,
  type QueueMsgFlags,
} from './mlsQueueAckPolicy';
export { logMlsMetric, type MlsMetricEvent } from './mlsRecoveryMetrics';
export {
  isCatchupBenchEnabled,
  beginStartupCatchupBench,
  beginStartupCatchupPhase,
  endStartupCatchupPhase,
  updateStartupCatchupCounts,
  finishStartupCatchupBench,
  cancelStartupCatchupBench,
  beginQueueDrainBench,
  recordQueueDrainMessage,
  finishQueueDrainBench,
  recordPendingMessagesFetched,
  beginBulkUiFlushBench,
  finishBulkUiFlushBench,
  getCatchupBenchReports,
  getLatestCatchupBenchReport,
  clearCatchupBenchReports,
  summarizeConversationStats,
  formatCatchupBenchSummary,
  installCatchupBenchDevTools,
  type CatchupBenchReport,
  type CatchupBenchPhase,
} from './catchupBenchmark';

export {
  initTabLeadershipAsync,
  getIsTabLeader,
  setTabLeaderPromotedHandler,
  setTabLeaderDemotedHandler,
  setTabLeadEligibility,
  markPromotionReload,
} from './tabLeader';
export {
  setupMessageHandler,
  type MessageHandlerDeps,
} from './messagePipeline/setupMessageHandler';
export {
  initializeConnection,
  openGatewayConnection,
  startGatewayHandshake,
  syncConnectionAfterWsOpen,
  type ConnectionDeps,
  type SyncAfterConnectDeps,
  type StartedHandshake,
} from './initializeConnection';
export {
  resolveMlsPublicUrls,
  assertOkMlsDeliveryResponse,
  deliveryKeepalivePost,
  type MlsPublicUrls,
} from './mlsDeliveryHttp';
export {
  MlsDeliveryApi,
  type MlsDeliveryApiOptions,
  type MlsDeliveryFetch,
} from './mlsDeliveryApi';
export { detectRuntimeDeviceOs } from './mlsPlatform';
