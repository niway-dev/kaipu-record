// Recording schemas + pure rules
export {
  recordingKindSchema,
  recordingStatusSchema,
  recordingBaseSchema,
  extensionForContentType,
  buildStorageKey,
  type RecordingKind,
  type RecordingStatus,
  type RecordingBase,
} from "./recording";

// Subscription + entitlements (billing, kept apart from auth)
export {
  planSchema,
  subscriptionStatusSchema,
  subscriptionProviderSchema,
  subscriptionBaseSchema,
  entitlementsSchema,
  FREE_ENTITLEMENTS,
  isSubscriptionInForce,
  deriveEntitlements,
  manualGrantPeriod,
  ManualGrantPeriodError,
  type ManualGrantPeriod,
  type Plan,
  type SubscriptionStatus,
  type SubscriptionProvider,
  type SubscriptionBase,
  type Entitlements,
  type EnforcedLimits,
} from "./subscription";

// What a server offers, before sign-in
export {
  SERVER_DISCOVERY_PATH,
  SERVER_PROTOCOL_VERSION,
  serverDiscoverySchema,
  type ServerDiscovery,
} from "./server-discovery";

// Admin permission in /me/entitlements (features/admin-mode)
export { meEntitlementsSchema, parseAdminUserIds, isAdminUser, type MeEntitlements } from "./admin";

// Pagination schemas
export {
  paginationQuerySchema,
  paginationMetaSchema,
  type PaginationQuery,
  type PaginationMeta,
} from "./pagination";

// Cloud assets + revisions (optional cloud)
export {
  cloudAssetKindSchema,
  REVISION_STATUSES,
  revisionStatusSchema,
  cloudAssetSchema,
  cloudRevisionSchema,
  cloudAssetSummarySchema,
  createUploadIntentSchema,
  storageUsageSchema,
  SUPPORTED_CONTENT_TYPES,
  isSupportedContentType,
  isValidUploadSize,
  computeMissingBytes,
  downloadFileName,
  buildRevisionStorageKey,
  buildThumbnailStorageKey,
  accountPrefixes,
  toAssetSummary,
  QuotaExceededError,
  FileTooLargeError,
  UnsupportedContentTypeError,
  TooManyPendingUploadsError,
  UploadsDisabledError,
  assetCursorSchema,
  decodeAssetCursor,
  encodeAssetCursor,
  CloudAccessDeniedError,
  UploadVerificationError,
  AssetConflictError,
  RevisionNotReadyError,
  UploadIntentExpiredError,
  type RevisionStatus,
  type CloudAsset,
  type CloudRevision,
  type CloudAssetSummary,
  type CreateUploadIntent,
  type StorageUsage,
  type UploadVerificationReason,
} from "./cloud-asset";
// Text recognition port (features/image-text-recognition-warm-up)
export {
  recognizedWordSchema,
  recognizedWordsSchema,
  MAX_RECOGNIZED_WORDS,
  keepWords,
  wordsOutsideRects,
  wordsInReadingOrder,
  textOfWords,
  type RecognizedWord,
  type TextRecognizer,
} from "./text-recognition";

// Workspace directory (features/workspace-directory): the account's optional list of workspace references
export {
  DIRECTORY_MAX_ENTRIES,
  DIRECTORY_MAX_SEEN_ON,
  DIRECTORY_PROVIDERS,
  directoryConnectionSchema,
  directoryEntrySchema,
  directoryProviderSchema,
  installationIdSchema,
  publishEntrySchema,
  refreshEntrySchema,
  seenOnInputSchema,
  seenOnLineSchema,
  workspaceIdSchema,
  mergeSeenOn,
  DirectoryLimitError,
  type DirectoryConnection,
  type DirectoryEntry,
  type PublishEntryInput,
  type RefreshEntryInput,
  type SeenOnInput,
  type SeenOnLine,
} from "./workspace-directory";

// Ops switches as GET /flags answers them (features/ops-panel)
export {
  opsFlagDecisionSchema,
  opsFlagDecisionsSchema,
  opsFlagsSchema,
  type OpsFlagDecision,
  type OpsFlagDecisions,
  type OpsFlags,
} from "./ops-flags";

// Account deletion with a grace period (features/account-deletion)
export { accountDeletionStatusSchema, type AccountDeletionStatus } from "./account-deletion";
