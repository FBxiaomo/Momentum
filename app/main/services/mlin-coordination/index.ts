/**
 * Mlin 协调层薄装配入口（P2 只读协调）。
 */

export {
  MLIN_COORDINATION_TOOLS,
  MLIN_FORBIDDEN_TOOLS,
  MLIN_P2_READONLY_TOOLS,
  MLIN_P3_CLOSED_TOOLS,
  MLIN_READ_CAPABILITIES,
  isMlinCoordinationToolName,
} from "../../../shared/mlin-coordination";
export {
  MLIN_COORDINATION_DB_FILENAME,
  MlinAuditUnavailableError,
  MlinCoordinationStore,
  defaultMlinCoordinationDbPath,
} from "./store";
export {
  MlinCoordinationProjection,
  makeProjectRef,
  makeSessionRef,
  type MlinCoordinationProjectionOptions,
  type ProjectionProjectRecord,
  type ProjectionRuntimeState,
  type ProjectionTestReceipt,
} from "./projection";
export {
  createMlinGrantWithPolicy,
  decideMlinApprovalWithPolicy,
  evaluateMlinToolAccess,
  hasBarePathValue,
  hasForgedMlinParams,
  isMlinToolAllowed,
  isPrivilegedMlinPrincipal,
  revokeAllMlinGrantsWithPolicy,
  revokeMlinGrantWithPolicy,
  validateMlinPrincipal,
} from "./policy";
export {
  createMlinCoordinationToolset,
  createMlinIsolatedCanUseTool,
  getMlinSkeletonToolSpecs,
} from "./toolset";
export {
  registerMlinCoordination,
  type MlinCoordinationHandle,
  type RegisterMlinCoordinationOptions,
} from "./ipc";
