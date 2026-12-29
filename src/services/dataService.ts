import { Platform } from 'react-native';
import { API_URL, authClient } from './authClient';

export type UserRole = 'penpal' | 'viewer' | 'penpal_coordinator' | 'analyst' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  role: UserRole;
  status?: 'active' | 'suspended';
  twoFactorEnabled?: boolean;
  passkeyCount?: number;
  mfaEnrolled?: boolean;
  mfaRequired?: boolean;
  sessionCreatedAt?: number;
  stepUpVerifiedAt?: number | null;
}

export class StepUpRequiredError extends Error {
  readonly code = 'STEP_UP_REQUIRED';
  constructor(message = 'Recent authentication required. Please confirm your identity to continue.') {
    super(message);
    this.name = 'StepUpRequiredError';
  }
}

function throwApiError(data: any, fallback: string): never {
  if (data?.code === 'STEP_UP_REQUIRED') {
    throw new StepUpRequiredError(data.error || fallback);
  }
  throw new Error(data?.error || fallback);
}

export interface DynamicRecord {
  id: string;
  category: string;
  dataJson: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface DetaineeSummary {
  id: string;
  jacket_number?: string;
  name?: string;
  age?: string;
  race?: string;
  sex?: string;
  country?: string;
  ice_case_number?: string;
  created_at?: string;
  updated_at?: string;
  detention_id?: string;
  book_date_gcj?: string;
  departure_date?: string;
  days_in_gcj?: number | null;
  cell?: string;
  days_prior_facility?: number | null;
  came_from?: string;
  came_from_note?: string;
  sent_to?: string;
  exit_outcome?: string;
  sent_to_note?: string;
  delivering_agency?: string;
  stay_count?: number;
  charge_count?: number;
  charges_summary?: string;
  judge_ordered?: string;
  decision_date?: string;
  day_wait?: number | null;
  habeas_notes?: string;
  penpal?: string;
  penpal_user_id?: string | null;
  loc_note?: string;
  note_count?: number;
  recent_notes?: {
    id: number;
    detainee_id: string;
    author_name?: string | null;
    author_email?: string | null;
    note: string;
    created_at: string;
    is_hidden?: number | boolean;
  }[];
  support_report_count?: number;
  recent_support_reports?: {
    id: number;
    detainee_id: string;
    product_type: string;
    product_other_detail?: string | null;
    amount_cents: number;
    report_date: string;
    notes?: string | null;
    submitted_by_name?: string | null;
  }[];
  my_match_active?: number | boolean;
  my_assigned_at?: string | null;
  my_ended_at?: string | null;
}

export interface CorrespondenceNote {
  id: number;
  detainee_id: string;
  correspondence_id?: number | null;
  author_user_id?: string | null;
  author_email?: string | null;
  author_name?: string | null;
  note: string;
  is_hidden?: number | boolean;
  hidden_at?: string | null;
  hidden_by_user_id?: string | null;
  hidden_by_email?: string | null;
  hidden_reason?: string | null;
  created_at: string;
}

export type ChangeReportField = 'ice_case_number' | 'country' | 'judge_ordered';
export type ChangeReportStatus = 'pending' | 'approved' | 'rejected';

export interface PenpalChangeReport {
  id: number;
  detainee_id: string;
  detention_id?: string | null;
  field_name: ChangeReportField;
  current_value?: string | null;
  live_current_value?: string | null;
  proposed_value: string;
  reporter_notes?: string | null;
  status: ChangeReportStatus;
  submitted_by_user_id?: string | null;
  submitted_by_email?: string | null;
  submitted_by_name?: string | null;
  submitted_at: string;
  reviewed_by_user_id?: string | null;
  reviewed_by_email?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  applied_value?: string | null;
  detainee_name?: string | null;
  jacket_number?: string | null;
  detainee_country?: string | null;
  detainee_ice_case_number?: string | null;
}

export interface ChangeReportListResponse {
  reports: PenpalChangeReport[];
  total: number;
  counts: {
    pending: number;
    approved: number;
    rejected: number;
    total: number;
  };
  limit: number;
  offset: number;
}

export type SupportProductType = 'Commissary' | 'IC Solutions' | 'Goldpass' | 'Other';

export interface PenpalSupportReport {
  id: number;
  detainee_id: string;
  detainee_name?: string | null;
  jacket_number?: string | null;
  detainee_country?: string | null;
  product_type: SupportProductType;
  product_other_detail?: string | null;
  amount_cents: number;
  amount: number;
  report_date: string;
  notes?: string | null;
  submitted_by_user_id?: string | null;
  submitted_by_email?: string | null;
  submitted_by_name?: string | null;
  created_at: string;
}

export interface SupportReportListResponse {
  reports: PenpalSupportReport[];
  total: number;
  summary: {
    totalCount: number;
    totalCents: number;
    byProductType: Record<SupportProductType, number>;
  };
  limit: number;
  offset: number;
}

export interface DetaineeDetail {
  detainee: Record<string, any>;
  detentions: Record<string, any>[];
  charges: Record<string, any>[];
  legalProceedings: Record<string, any>[];
  correspondence: Record<string, any>[];
  correspondenceNotes?: CorrespondenceNote[];
  canAddCorrespondenceNote?: boolean;
  canEditCorrespondence?: boolean;
  hasActivePenpalMatch?: boolean;
}

export interface PenpalVolunteer {
  id: string;
  name: string;
  email: string;
  role?: UserRole;
  groupIds?: number[];
  activeMatches: number;
  totalMatches: number;
  createdAt?: string | null;
}

export interface UnlinkedPenpalName {
  penpalName: string;
  activeCount: number;
  totalCount: number;
}

export interface PenpalDirectoryResponse {
  volunteers: PenpalVolunteer[];
  unlinkedNames: UnlinkedPenpalName[];
  summary: {
    inCustodyTotal: number;
    inCustodyWithPenpal: number;
    inCustodyUnassigned: number;
    activeVolunteerCount: number;
    unlinkedActiveCount: number;
  };
}

export interface DashboardStats {
  asOfDate?: string;
  homeFacility?: {
    id: number;
    name: string;
    maxCapacity: number | null;
  } | null;
  totalDynamic: number;
  counts: {
    detainees: number;
    detentions: number;
    charges: number;
    legal_proceedings: number;
    correspondence: number;
    correspondence_notes?: number;
    facilities: number;
    agencies: number;
    habeas: number;
  };
  currentCount: number;
  releasedCount: number;
  withPenpalCount: number;
  removedLast6Months?: number;
  removalsByMonth?: { month: string; count: number }[];
  intakeVelocity?: { month: string; total: number; avgPerDay: number }[];
  ageDistribution?: { group: string; count: number; percentage: number }[];
  ageDistributionCurrent?: { group: string; count: number; percentage: number }[];
  originDistribution?: { country: string; count: number; percentage: number }[];
  originDistributionCurrent?: { country: string; count: number; percentage: number }[];
  originMapAll?: { country: string; count: number; percentage: number }[];
  originMapCurrent?: { country: string; count: number; percentage: number }[];
  topCountries: [string, number][];
  topCountriesCurrent?: [string, number][];
  topAgencies: [string, number][];
  topAgenciesCurrent?: [string, number][];
  sexDistribution: [string, number][];
  sexDistributionCurrent?: [string, number][];
  rollups?: any[];
}

export interface AdminUser {
  id: string;
  name?: string;
  email: string;
  role: UserRole;
  status: 'active' | 'suspended';
  created_at: string;
  last_login?: string | null;
  invite_expires_at?: string | null;
  is_pending_invite: number | boolean;
  failed_attempts: number;
  locked_until?: string | null;
  is_locked: number | boolean;
  two_factor_enabled?: boolean | number;
  passkey_count?: number;
  has_google?: boolean | number;
  active_sessions?: number;
  active_penpal_matches?: number;
}

export interface AuditLogEntry {
  id: number;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  target_id: string | null;
  metadata: string | null;
  ip_address: string | null;
  created_at: string;
}

export interface FieldDiff {
  field: string;
  label: string;
  existing: string | null;
  incoming: string | null;
  status: 'identical' | 'added' | 'changed' | 'removed';
}

export interface ExistingDetaineeRef {
  id: string;
  jacket_number?: string | null;
  name: string | null;
  age: string | null;
  race: string | null;
  sex: string | null;
  country: string | null;
  ice_case_number: string | null;
}

export interface ExistingDetentionRef {
  id: string;
  detainee_id: string;
  jacket_number?: string | null;
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  days_in_gcj?: string | null;
  days_prior_facility?: number | string | null;
  came_from?: string | null;
  came_from_note?: string | null;
  sent_to?: string | null;
  exit_outcome?: string | null;
  sent_to_note?: string | null;
  delivering_agency: string | null;
  charges_summary?: string;
  judge_ordered?: string | null;
  decision_date?: string | null;
  habeas_notes?: string | null;
}

export interface ExistingCorrespondenceRef {
  id: number;
  detainee_id: string;
  penpal: string | null;
  loc_note: string | null;
}

export interface FlaggedRecord {
  id: string;
  rowIndex: number;
  matchType: 'EXACT_DUPLICATE' | 'STAY_UPDATE' | 'REPEAT_BOOKING' | 'AMBIGUOUS_MATCH' | 'KEY_CONFLICT';
  severity: 'info' | 'warning' | 'danger';
  reason: string;
  suggestedAction: 'skip' | 'merge' | 'create_new';
  existingDetainee: ExistingDetaineeRef;
  existingDetention?: ExistingDetentionRef | null;
  matchedStayId?: string | null;
  existingCharges: string[];
  existingCorrespondence?: ExistingCorrespondenceRef | null;
  incomingDetainee: Record<string, any>;
  incomingDetention: Record<string, any>;
  incomingCharges: string[];
  incomingLegal: Record<string, any>;
  incomingHabeas?: { notes?: string };
  incomingCorrespondence: Record<string, any>;
  rawJson: string;
  diffs: FieldDiff[];
}

export interface CleanRecord {
  rowIndex: number;
  normalized: any;
  rawJson: string;
}

export interface IngestionAnalysisResult {
  summary: {
    totalRows: number;
    cleanCount: number;
    flaggedCount: number;
    exactDuplicatesCount: number;
    stayUpdatesCount: number;
    repeatBookingsCount: number;
    ambiguousCount: number;
    conflictsCount: number;
  };
  cleanRows: CleanRecord[];
  flaggedItems: FlaggedRecord[];
}

export interface CuratedDecision {
  id: string;
  rowIndex: number;
  action: 'merge' | 'create_new' | 'skip';
  chosenSource: 'existing' | 'incoming' | 'custom';
  targetDetaineeId?: string;
  targetDetentionId?: string;
  matchType?: 'EXACT_DUPLICATE' | 'STAY_UPDATE' | 'REPEAT_BOOKING' | 'AMBIGUOUS_MATCH' | 'KEY_CONFLICT';
  matchReason?: string;
  detaineeOverrides?: Record<string, string | null>;
  detentionOverrides?: Record<string, string | null>;
  fieldOverrides?: Record<string, string | null>;
  incomingRow: Record<string, any>;
}

export interface IngestionCommitPayload {
  category: string;
  cleanRows: CleanRecord[];
  curatedDecisions: CuratedDecision[];
}

export interface IngestionCommitResult {
  success: boolean;
  importRunId?: string;
  insertedDetainees: number;
  updatedDetainees: number;
  insertedDetentions: number;
  updatedDetentions: number;
  skippedRows: number;
  totalProcessed: number;
  manualOverrideRecordsCount?: number;
  manualOverrideFieldsCount?: number;
}

// Session state is held in memory only; authentication uses HttpOnly cookies managed by Better Auth.
let cachedSessionUser: AuthUser | null = null;
let unauthorizedHandler: (() => void) | null = null;

function scrubLegacyAuthStorage(): void {
  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem('aildata_auth_token');
      localStorage.removeItem('aildata_user_email');
      localStorage.removeItem('aildata_user_role');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
}

export function setUnauthorizedCallback(callback: () => void) {
  unauthorizedHandler = callback;
}

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers || {});
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (response.status === 401) {
    cachedSessionUser = null;
    scrubLegacyAuthStorage();
    if (unauthorizedHandler) {
      unauthorizedHandler();
    }
  }

  return response;
}

export async function getSetupStatus(): Promise<{ googleEnabled: boolean }> {
  try {
    const res = await fetch(`${API_URL}/api/auth/setup-status`, { credentials: 'include' });
    if (!res.ok) return { googleEnabled: false };
    const data = await res.json();
    return {
      googleEnabled: Boolean(data.googleEnabled),
    };
  } catch {
    return { googleEnabled: false };
  }
}

export async function getCurrentSessionUser(): Promise<AuthUser | null> {
  scrubLegacyAuthStorage();
  try {
    const res = await fetch(`${API_URL}/api/auth/me`, { credentials: 'include' });
    if (!res.ok) {
      cachedSessionUser = null;
      return null;
    }
    const data = await res.json();
    if (data?.user?.id) {
      cachedSessionUser = data.user as AuthUser;
      return cachedSessionUser;
    }
    cachedSessionUser = null;
    return null;
  } catch {
    cachedSessionUser = null;
    return null;
  }
}

export async function inviteUser(email: string, role: string = 'viewer', name?: string): Promise<{ success: boolean; inviteToken: string; email: string; name?: string; role: string; expiresAt: string }> {
  const res = await apiFetch(`${API_URL}/api/auth/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.toLowerCase().trim(), role, ...(name?.trim() ? { name: name.trim() } : {}) })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to create invitation link');
  return data;
}

export async function validateInvite(token: string): Promise<{ valid: boolean; email?: string; name?: string; role?: string; error?: string }> {
  try {
    const res = await fetch(`${API_URL}/api/auth/invite/${encodeURIComponent(token)}`, { credentials: 'include' });
    const data = await res.json();
    return data;
  } catch {
    return { valid: false, error: 'Network error validating invitation link' };
  }
}

export async function activateAccount(token: string, password: string, name?: string): Promise<{ success: boolean; user: AuthUser }> {
  const res = await fetch(`${API_URL}/api/auth/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token, password, ...(name?.trim() ? { name: name.trim() } : {}) })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to activate account');
  if (data.user) {
    cachedSessionUser = data.user as AuthUser;
  }
  return data;
}

export async function updateMyDisplayName(name: string): Promise<{ success: boolean; user: AuthUser; syncedActiveMatches: number }> {
  const res = await apiFetch(`${API_URL}/api/auth/profile`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name.trim() })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update display name');
  if (data.user) {
    cachedSessionUser = data.user as AuthUser;
  }
  return data;
}

export async function registerUser(email: string, password: string, role: string = 'viewer', name?: string) {
  const res = await apiFetch(`${API_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.toLowerCase().trim(), password, role, ...(name?.trim() ? { name: name.trim() } : {}) })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Registration failed');
  return data;
}

export async function loginUser(
  email: string,
  password: string
): Promise<{ twoFactorRedirect: boolean; user: AuthUser | null }> {
  const res = await authClient.signIn.email({
    email: email.toLowerCase().trim(),
    password,
  });

  if (res.error) {
    throw new Error(res.error.message || 'Invalid email or password');
  }

  if ((res.data as any)?.twoFactorRedirect) {
    return { twoFactorRedirect: true, user: null };
  }

  const user = await getCurrentSessionUser();
  if (!user) {
    throw new Error('Session could not be verified after sign-in');
  }
  return { twoFactorRedirect: false, user };
}

export async function verifyTotpLogin(code: string, trustDevice: boolean = true): Promise<AuthUser> {
  const res = await authClient.twoFactor.verifyTotp({
    code: code.trim(),
    trustDevice,
  });
  if (res.error) {
    throw new Error(res.error.message || 'Invalid verification code');
  }
  const user = await getCurrentSessionUser();
  if (!user) {
    throw new Error('Two-factor verification succeeded, but session could not be loaded');
  }
  return user;
}

export async function verifyBackupCodeLogin(code: string, trustDevice: boolean = true): Promise<AuthUser> {
  const res = await authClient.twoFactor.verifyBackupCode({
    code: code.trim(),
    trustDevice,
  });
  if (res.error) {
    throw new Error(res.error.message || 'Invalid backup code');
  }
  const user = await getCurrentSessionUser();
  if (!user) {
    throw new Error('Backup code accepted, but session could not be loaded');
  }
  return user;
}

export async function signInWithPasskey(): Promise<AuthUser> {
  const res = await authClient.signIn.passkey();
  if (res?.error) {
    throw new Error(res.error.message || 'Passkey sign-in failed or was cancelled');
  }
  const user = await getCurrentSessionUser();
  if (!user) {
    throw new Error('Passkey authenticated, but session could not be loaded');
  }
  return user;
}

export async function signInWithGoogle(): Promise<void> {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://aildata-web.pages.dev';
  const res = await authClient.signIn.social({
    provider: 'google',
    callbackURL: `${origin}/`,
    errorCallbackURL: `${origin}/?authError=oauth_denied`,
  });
  if (res?.error) {
    throw new Error(res.error.message || 'Google sign-in failed');
  }
}

export function getAuthUser(): AuthUser | null {
  return cachedSessionUser;
}

export async function logoutUser(): Promise<void> {
  cachedSessionUser = null;
  scrubLegacyAuthStorage();
  try {
    await authClient.signOut();
  } catch {
    // Ignore network errors on sign-out so local UI always clears
  }
}

export interface AdminSessionItem {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: UserRole;
  userStatus: 'active' | 'suspended' | string;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  expiresAt?: string | null;
  stepUpVerifiedAt?: string | null;
  isCurrentSession: boolean;
}

export async function getAdminSessions(userId?: string): Promise<AdminSessionItem[]> {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await apiFetch(`${API_URL}/api/admin/sessions${qs}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to load active sessions');
  return data.sessions || [];
}

export async function terminateAdminSessions(
  sessionIds: string[]
): Promise<{ success: boolean; terminatedCount: number; terminatedOwnCurrentSession: boolean }> {
  const res = await apiFetch(`${API_URL}/api/admin/sessions/terminate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionIds })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to terminate session(s)');
  return data;
}

export async function getAdminUsers(): Promise<AdminUser[]> {
  const res = await apiFetch(`${API_URL}/api/admin/users`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to fetch user list');
  }
  const data = await res.json();
  return data.users || [];
}

export async function getAuditLogs(
  limit = 100,
  offset = 0,
  action?: string | string[]
): Promise<{
  logs: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
  availableActions?: string[];
  actionCounts?: Record<string, number>;
}> {
  let url = `${API_URL}/api/admin/audit-logs?limit=${limit}&offset=${offset}`;
  if (Array.isArray(action) && action.length > 0) {
    url += `&actions=${encodeURIComponent(action.join(','))}`;
  } else if (typeof action === 'string' && action.trim()) {
    url += `&action=${encodeURIComponent(action.trim())}`;
  }
  const res = await apiFetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to fetch audit logs');
  }
  return await res.json();
}

export type EntityTableName =
  | 'detainees'
  | 'detentions'
  | 'charges'
  | 'legal_proceedings'
  | 'correspondence'
  | 'correspondence_notes'
  | 'facilities'
  | 'agencies'
  | 'habeas';

export interface EntityInspectorColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface EntityInspectorResponse {
  table: EntityTableName;
  mode: 'grouped' | 'rows';
  groupBy: string;
  groupOptions: { key: string; label: string }[];
  repeatsOnly: boolean;
  sortBy: 'count' | 'label';
  sortOrder: 'asc' | 'desc';
  columns: EntityInspectorColumn[];
  rows: Record<string, string | number | null>[];
  total: number;
  totalTableRows: number;
  repeatGroupsCount: number;
  limit: number;
  offset: number;
}

export async function getAdminEntityInspection(params: {
  table: EntityTableName;
  mode?: 'grouped' | 'rows';
  groupBy?: string;
  repeatsOnly?: boolean;
  search?: string;
  sortBy?: 'count' | 'label';
  sortOrder?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}): Promise<EntityInspectorResponse> {
  const query = new URLSearchParams();
  if (params.mode) query.set('mode', params.mode);
  if (params.groupBy) query.set('groupBy', params.groupBy);
  if (params.repeatsOnly) query.set('repeatsOnly', 'true');
  if (params.search && params.search.trim()) query.set('search', params.search.trim());
  if (params.sortBy) query.set('sortBy', params.sortBy);
  if (params.sortOrder) query.set('sortOrder', params.sortOrder);
  if (params.limit) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));

  const qs = query.toString();
  const res = await apiFetch(`${API_URL}/api/admin/entities/${encodeURIComponent(params.table)}${qs ? '?' + qs : ''}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to inspect entity table');
  return data;
}

export type ImportReportOutcomeFilter =
  | 'ALL'
  | 'MERGED_ONLY'
  | 'INTRA_BATCH_ONLY'
  | 'CLEAN_INSERTED'
  | 'INTRA_BATCH_MERGED_STAY'
  | 'INTRA_BATCH_REPEAT_STAY'
  | 'CURATED_MERGED_STAY'
  | 'CURATED_REPEAT_STAY'
  | 'CURATED_CREATED_NEW'
  | 'SKIPPED'
  | 'BATCH_INSERTED'
  | 'LEGACY';

export interface ImportReportSnapshot {
  name: string | null;
  age: string | null;
  country: string | null;
  sex: string | null;
  race: string | null;
  ice_case_number: string | null;
  jacket_number: string | null;
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  hasStay?: boolean;
  matchedBatchRowIndex?: number;
}

export interface ImportReportRow {
  id: string;
  importRunId: string | null;
  sourceRowIndex: number | null;
  outcome: string;
  matchType: string | null;
  matchReason: string | null;
  targetDetaineeId: string | null;
  targetDetentionId: string | null;
  report: {
    incoming?: ImportReportSnapshot;
    existing?: ImportReportSnapshot | null;
    decision?: {
      action: 'merge' | 'create_new' | 'skip';
      chosenSource: 'existing' | 'incoming' | 'custom';
      hadManualOverrides: boolean;
    };
    fieldChanges?: Array<{ field: string; before: string | null; after: string | null }>;
  } | null;
  rawRow: Record<string, any> | null;
  createdAt: string | null;
}

export interface ImportReportRun {
  runId: string;
  startedAt: string | null;
  totalRows: number;
  intraBatchCount: number;
  curatedMergedCount: number;
  skippedCount: number;
}

export interface ImportReportResponse {
  category: string;
  runId: string | null;
  outcome: ImportReportOutcomeFilter;
  runs: ImportReportRun[];
  outcomeCounts: Record<string, number>;
  totalFiltered: number;
  limit: number;
  offset: number;
  rows: ImportReportRow[];
}

export async function getAdminImportReport(params: {
  category: string;
  runId?: string | null;
  outcome?: ImportReportOutcomeFilter;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<ImportReportResponse> {
  const query = new URLSearchParams();
  if (params.runId) query.set('runId', params.runId);
  if (params.outcome && params.outcome !== 'ALL') query.set('outcome', params.outcome);
  if (params.search && params.search.trim()) query.set('search', params.search.trim());
  if (params.limit) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));

  const qs = query.toString();
  const res = await apiFetch(
    `${API_URL}/api/admin/import-reports/${encodeURIComponent(params.category)}${qs ? '?' + qs : ''}`
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to load import report');
  return data;
}

export async function exportAdminImportReportCsv(params: {
  category: string;
  runId?: string | null;
  outcome?: ImportReportOutcomeFilter;
  search?: string;
}): Promise<{ success: boolean; filename: string; rowCount: number; csv: string }> {
  const query = new URLSearchParams();
  query.set('format', 'csv');
  if (params.runId) query.set('runId', params.runId);
  if (params.outcome && params.outcome !== 'ALL') query.set('outcome', params.outcome);
  if (params.search && params.search.trim()) query.set('search', params.search.trim());

  const res = await apiFetch(
    `${API_URL}/api/admin/import-reports/${encodeURIComponent(params.category)}?${query.toString()}`
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to export import report CSV');
  return data;
}

export async function verifyStepUp(password: string): Promise<{ success: boolean; stepUpVerifiedAt: number; expiresAt: string }> {
  const res = await fetch(`${API_URL}/api/auth/step-up`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ password })
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data?.code !== 'INVALID_STEP_UP_PASSWORD') {
    cachedSessionUser = null;
    scrubLegacyAuthStorage();
    if (unauthorizedHandler) {
      unauthorizedHandler();
    }
  }
  if (!res.ok) throw new Error(data.error || 'Identity confirmation failed');
  if (cachedSessionUser && typeof data.stepUpVerifiedAt === 'number') {
    cachedSessionUser = { ...cachedSessionUser, stepUpVerifiedAt: data.stepUpVerifiedAt };
  }
  return data;
}

export async function verifyStepUpWithPasskey(): Promise<AuthUser> {
  const res = await authClient.signIn.passkey();
  if (res?.error) {
    throw new Error(res.error.message || 'Passkey verification failed or was cancelled');
  }
  const user = await getCurrentSessionUser();
  if (!user) {
    throw new Error('Passkey verified, but refreshed session could not be loaded');
  }
  return user;
}

export async function updateUserDisplayName(
  userId: string,
  name: string
): Promise<{ id: string; email: string; name: string; syncedActiveMatches: number }> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${encodeURIComponent(userId)}/name`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name.trim() })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update display name');
  return { ...data.user, syncedActiveMatches: Number(data.syncedActiveMatches || 0) };
}

export async function updateUserRole(
  userId: string,
  role: UserRole
): Promise<{ id: string; email: string; role: string; autoEndedMatches?: number }> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}/role`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update user role');
  return { ...data.user, autoEndedMatches: data.autoEndedMatches };
}

export async function updateUserStatus(userId: string, status: 'active' | 'suspended'): Promise<{ id: string; email: string; status: string; autoEndedMatches?: number }> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update user status');
  return { ...data.user, autoEndedMatches: data.autoEndedMatches };
}

export async function unlockUserAccount(userId: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}/unlock`, {
    method: 'POST'
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to unlock user account');
}

export async function reissueUserInvite(userId: string): Promise<{ inviteToken: string; email: string; role: string; expiresAt: string }> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}/reset-invite`, {
    method: 'POST'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to re-issue invitation link');
  return data;
}

export async function resetUserPasswordDirect(userId: string, password: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to reset user password');
}

export async function deleteUserAccount(userId: string): Promise<{ autoEndedMatches?: number }> {
  const res = await apiFetch(`${API_URL}/api/admin/users/${userId}`, {
    method: 'DELETE'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to delete user');
  return { autoEndedMatches: data.autoEndedMatches };
}

export async function initializeDatabase() {
  // Connected to Cloudflare D1 Edge Worker API
}

export async function insertRecord(category: string, data: Record<string, any>): Promise<string> {
  const res = await apiFetch(`${API_URL}/api/records/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category, rows: [data] })
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Failed to insert record');
  return 'rec_api_' + Date.now();
}

export async function insertBatchRecords(category: string, rows: Record<string, any>[]): Promise<number> {
  const res = await apiFetch(`${API_URL}/api/records/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category, rows })
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Failed to batch insert records');
  return rows.length;
}

export async function analyzeBatchRecords(category: string, rows: Record<string, any>[]): Promise<IngestionAnalysisResult> {
  const res = await apiFetch(`${API_URL}/api/records/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category, rows })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to analyze records');
  return data;
}

export async function commitCuratedBatch(payload: IngestionCommitPayload): Promise<IngestionCommitResult> {
  const res = await apiFetch(`${API_URL}/api/records/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to commit curated records');
  return data;
}

export async function getRecords(category?: string, limit = 100, offset = 0): Promise<DynamicRecord[]> {
  const query = new URLSearchParams();
  if (category) query.set('category', category);
  query.set('limit', String(limit));
  query.set('offset', String(offset));
  const url = `${API_URL}/api/records?${query.toString()}`;
  const res = await apiFetch(url);
  if (!res.ok) throw new Error('Failed to fetch records from Cloudflare D1 API');
  const data = await res.json();
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.results)) return data.results;
  if (data && Array.isArray(data.data)) return data.data;
  return [];
}

export interface DetaineeListResponse {
  results: DetaineeSummary[];
  total: number;
}

export async function getDetainees(params?: {
  search?: string;
  limit?: number;
  offset?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  myMatches?: boolean;
  matchStatus?: 'active' | 'former' | 'all';
  custody?: 'active' | 'released' | 'all';
  penpalFilter?: 'unassigned' | 'assigned' | 'linked' | 'unlinked' | 'all';
  penpalUserId?: string;
  groupId?: number;
  includeRecent?: boolean;
}): Promise<DetaineeListResponse> {
  const query = new URLSearchParams();
  if (params?.search) query.set('search', params.search);
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.offset) query.set('offset', String(params.offset));
  if (params?.sortBy) query.set('sortBy', params.sortBy);
  if (params?.sortOrder) query.set('sortOrder', params.sortOrder);
  if (params?.myMatches) query.set('myMatches', 'true');
  if (params?.matchStatus && params.matchStatus !== 'all') query.set('matchStatus', params.matchStatus);
  if (params?.custody && params.custody !== 'all') query.set('custody', params.custody);
  if (params?.penpalFilter && params.penpalFilter !== 'all') query.set('penpalFilter', params.penpalFilter);
  if (params?.penpalUserId) query.set('penpalUserId', params.penpalUserId);
  if (params?.groupId && params.groupId > 0) query.set('groupId', String(params.groupId));
  if (params?.includeRecent === false) query.set('includeRecent', 'false');

  const url = `${API_URL}/api/detainees${query.toString() ? '?' + query.toString() : ''}`;
  const res = await apiFetch(url);
  if (!res.ok) {
    const errData = await res.json().catch(() => null);
    const detail = errData?.error
      ? `${errData.error} (HTTP ${res.status})`
      : `Failed to fetch normalized detainees (HTTP ${res.status})`;
    throw new Error(detail);
  }
  const data = await res.json();
  
  if (Array.isArray(data)) {
    return { results: data, total: data.length };
  }
  if (data && Array.isArray(data.results)) {
    return { results: data.results, total: typeof data.total === 'number' ? data.total : data.results.length };
  }
  if (data && Array.isArray(data.data)) {
    return { results: data.data, total: typeof data.total === 'number' ? data.total : data.data.length };
  }
  return { results: [], total: 0 };
}

export async function getDetaineeDetail(id: string): Promise<DetaineeDetail> {
  const res = await apiFetch(`${API_URL}/api/detainees/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Failed to fetch detainee detail');
  return await res.json();
}

export async function addCorrespondenceNote(detaineeId: string, note: string): Promise<CorrespondenceNote> {
  const res = await apiFetch(`${API_URL}/api/detainees/${encodeURIComponent(detaineeId)}/correspondence-notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to add correspondence note');
  return data.note;
}

export async function setCorrespondenceNoteVisibility(
  noteId: number,
  hidden: boolean,
  reason?: string | null,
  detaineeId?: string
): Promise<CorrespondenceNote> {
  const res = await apiFetch(`${API_URL}/api/admin/correspondence-notes/${encodeURIComponent(String(noteId))}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hidden,
      ...(hidden && reason && reason.trim() ? { reason: reason.trim() } : {}),
      ...(detaineeId ? { detaineeId } : {}),
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, hidden ? 'Failed to hide correspondence note' : 'Failed to unhide correspondence note');
  return data.note;
}

export async function submitChangeReport(
  detaineeId: string,
  payload: {
    fieldName: ChangeReportField;
    proposedValue: string;
    reporterNotes?: string;
    detentionId?: string;
  }
): Promise<PenpalChangeReport> {
  const res = await apiFetch(`${API_URL}/api/detainees/${encodeURIComponent(detaineeId)}/change-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fieldName: payload.fieldName,
      proposedValue: payload.proposedValue.trim(),
      ...(payload.reporterNotes && payload.reporterNotes.trim()
        ? { reporterNotes: payload.reporterNotes.trim() }
        : {}),
      ...(payload.detentionId ? { detentionId: payload.detentionId } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to submit change report');
  return data.report;
}

export async function getChangeReports(params?: {
  status?: ChangeReportStatus | 'all';
  field?: ChangeReportField | 'all';
  detaineeId?: string;
  search?: string;
  mineOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<ChangeReportListResponse> {
  const query = new URLSearchParams();
  if (params?.status) query.set('status', params.status);
  if (params?.field && params.field !== 'all') query.set('field', params.field);
  if (params?.detaineeId) query.set('detaineeId', params.detaineeId);
  if (params?.search && params.search.trim()) query.set('search', params.search.trim());
  if (params?.mineOnly) query.set('mineOnly', 'true');
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.offset !== undefined) query.set('offset', String(params.offset));

  const qs = query.toString();
  const res = await apiFetch(`${API_URL}/api/change-reports${qs ? '?' + qs : ''}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load change reports');
  return data;
}

export async function reviewChangeReport(
  reportId: number,
  payload: {
    decision: 'approve' | 'reject';
    appliedValue?: string;
    reviewNote?: string;
  }
): Promise<{
  success: boolean;
  report: PenpalChangeReport;
  appliedValue?: string;
  previousValue?: string | null;
}> {
  const res = await apiFetch(`${API_URL}/api/change-reports/${encodeURIComponent(String(reportId))}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      decision: payload.decision,
      ...(payload.appliedValue !== undefined && payload.appliedValue.trim()
        ? { appliedValue: payload.appliedValue.trim() }
        : {}),
      ...(payload.reviewNote !== undefined && payload.reviewNote.trim()
        ? { reviewNote: payload.reviewNote.trim() }
        : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to review change report');
  return data;
}

export async function submitSupportReport(
  detaineeId: string,
  payload: {
    productType: SupportProductType;
    productOtherDetail?: string;
    amount: string | number;
    reportDate: string;
    notes?: string;
  }
): Promise<PenpalSupportReport> {
  const res = await apiFetch(`${API_URL}/api/detainees/${encodeURIComponent(detaineeId)}/support-reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      productType: payload.productType,
      ...(payload.productType === 'Other' && payload.productOtherDetail?.trim()
        ? { productOtherDetail: payload.productOtherDetail.trim() }
        : {}),
      amount: payload.amount,
      reportDate: payload.reportDate.trim(),
      ...(payload.notes?.trim() ? { notes: payload.notes.trim() } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to submit support report');
  return data.report;
}

export async function getSupportReports(params?: {
  productType?: SupportProductType | 'all';
  detaineeId?: string;
  groupId?: number;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  mineOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<SupportReportListResponse> {
  const query = new URLSearchParams();
  if (params?.productType && params.productType !== 'all') query.set('productType', params.productType);
  if (params?.detaineeId) query.set('detaineeId', params.detaineeId);
  if (params?.groupId && params.groupId > 0) query.set('groupId', String(params.groupId));
  if (params?.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params?.dateTo) query.set('dateTo', params.dateTo);
  if (params?.search && params.search.trim()) query.set('search', params.search.trim());
  if (params?.mineOnly) query.set('mineOnly', 'true');
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.offset !== undefined) query.set('offset', String(params.offset));

  const qs = query.toString();
  const res = await apiFetch(`${API_URL}/api/support-reports${qs ? '?' + qs : ''}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load support reports');
  return data;
}

export async function deleteSupportReport(reportId: number): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/support-reports/${encodeURIComponent(String(reportId))}`, {
    method: 'DELETE',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to delete support report');
}

export interface PenpalGroupMember {
  userId: string;
  name: string;
  email: string;
  role: UserRole;
  status: string;
}

export interface PenpalGroup {
  id: number;
  name: string;
  color: string;
  createdAt?: string | null;
  memberCount: number;
  /** Empty for penpal accounts (they only see their own group's name/color). */
  members: PenpalGroupMember[];
}

export interface PenpalGroupListResponse {
  groups: PenpalGroup[];
  colors: string[];
  canManage: boolean;
}

export async function getPenpalGroups(): Promise<PenpalGroupListResponse> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load penpal groups');
  return data;
}

export async function createPenpalGroup(name: string, color: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, color }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to create group');
}

export async function updatePenpalGroup(id: number, patch: { name?: string; color?: string }): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update group');
}

export async function deletePenpalGroup(id: number): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups/${id}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to delete group');
}

export async function addPenpalGroupMember(groupId: number, userId: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups/${groupId}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to add group member');
}

export async function removePenpalGroupMember(groupId: number, userId: string): Promise<void> {
  const res = await apiFetch(`${API_URL}/api/penpal-groups/${groupId}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to remove group member');
}

export async function getPenpalVolunteers(): Promise<PenpalDirectoryResponse> {
  const res = await apiFetch(`${API_URL}/api/penpals/volunteers`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to load penpal volunteers');
  return data;
}

export async function linkLegacyPenpal(
  penpalName: string,
  penpalUserId: string,
  includeHistory: boolean = true
): Promise<{ success: boolean; updatedRows: number; linkedDisplayName: string }> {
  const res = await apiFetch(`${API_URL}/api/penpals/link-legacy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ penpalName, penpalUserId, includeHistory })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to link legacy penpal name');
  return data;
}

export async function exportPenpalRosterCsv(
  scope: 'active_matches' | 'unassigned_in_custody' | 'all_in_custody' | 'all_matches' = 'active_matches',
  penpalUserId?: string,
  groupId?: number
): Promise<{ success: boolean; filename: string; rowCount: number; csv: string }> {
  const res = await apiFetch(`${API_URL}/api/penpals/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope,
      ...(penpalUserId ? { penpalUserId } : {}),
      ...(groupId && groupId > 0 ? { groupId } : {}),
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to export penpal roster');
  return data;
}

export async function updateDetainee(id: string, updates: Record<string, any>): Promise<any> {
  const res = await apiFetch(`${API_URL}/api/detainees/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to update detainee record');
  return data;
}

export const EXIT_OUTCOMES = [
  'Transferred',
  'Released / Bond',
  'Removed / Deported',
  'Voluntary Departure',
  'Other',
] as const;

export type ExitOutcome = (typeof EXIT_OUTCOMES)[number];

export interface UnmappedDestinationItem {
  rawText: string;
  normText: string;
  stayCount: number;
  detaineeCount: number;
}

export interface CanonicalFacilitySummary {
  id: number;
  name: string;
  maxCapacity?: number | null;
  isHome?: boolean;
  cameFromCount: number;
  sentToCount: number;
  aliases: string[];
}

export interface CanonicalFacilityOption {
  id: number;
  name: string;
  maxCapacity: number | null;
  isHome: boolean;
  aliases: string[];
}

export async function getCanonicalFacilities(): Promise<CanonicalFacilityOption[]> {
  const res = await apiFetch(`${API_URL}/api/facilities`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load canonical facilities');
  return Array.isArray(data.facilities) ? data.facilities : [];
}

const CUSTODY_DATE_WORDS = new Set(['present', 'today', 'ongoing', 'in custody', 'active', 'current']);

export function isValidCalendarYMD(raw: string): boolean {
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number.parseInt(m[1], 10);
  const mo = Number.parseInt(m[2], 10);
  const d = Number.parseInt(m[3], 10);
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() + 1 === mo && probe.getUTCDate() === d;
}

export function validateDirectEditDate(
  raw: string,
  fieldLabel: string,
  opts?: { allowCustodyWords?: boolean }
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (opts?.allowCustodyWords && CUSTODY_DATE_WORDS.has(trimmed.toLowerCase())) return null;
  if (isValidCalendarYMD(trimmed)) return null;
  return opts?.allowCustodyWords
    ? `${fieldLabel} must be a valid calendar date (YYYY-MM-DD) or blank for In Custody.`
    : `${fieldLabel} must be a valid calendar date (YYYY-MM-DD) or blank.`;
}

export function validateDirectEditAge(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return 'Age must be a whole number between 1 and 120 (or blank).';
  const n = Number.parseInt(trimmed, 10);
  if (n < 1 || n > 120) return 'Age must be a whole number between 1 and 120 (or blank).';
  return null;
}

export function validateDirectEditDaysPrior(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return 'Days Prior Facility must be a whole number (0 or greater, or blank).';
  const n = Number.parseInt(trimmed, 10);
  if (n < 0 || n > 36500) return 'Days Prior Facility must be between 0 and 36,500.';
  return null;
}

export interface UnmappedDestinationsResponse {
  unmapped: UnmappedDestinationItem[];
  totalUnmappedStays: number;
  totalDistinctUnmapped: number;
  unmappedOrigins?: UnmappedDestinationItem[];
  totalUnmappedOriginStays?: number;
  totalDistinctUnmappedOrigins?: number;
  facilities: CanonicalFacilitySummary[];
  exitOutcomes: string[];
}

export async function getUnmappedDestinations(params?: {
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<UnmappedDestinationsResponse> {
  const query = new URLSearchParams();
  if (params?.search && params.search.trim()) query.set('search', params.search.trim());
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.offset !== undefined) query.set('offset', String(params.offset));
  const qs = query.toString();
  const res = await apiFetch(`${API_URL}/api/facilities/unmapped${qs ? '?' + qs : ''}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load unmapped destinations');
  return data;
}

export async function resolveUnmappedDestination(payload: {
  rawText: string;
  direction?: 'sent_to' | 'came_from';
  mode?: 'resolve' | 'map_alias' | 'create_facility' | 'set_outcome';
  targetFacilityId?: number | null;
  newFacilityName?: string | null;
  maxCapacity?: number | string | null;
  exitOutcome?: string | null;
  note?: string | null;
  keepNote?: boolean;
  saveAlias?: boolean;
  aliasText?: string | null;
}): Promise<{
  success: boolean;
  direction?: 'sent_to' | 'came_from';
  updatedStays: number;
  facilityId?: number | null;
  facilityName?: string | null;
  exitOutcome?: string | null;
  savedNote?: string | null;
  savedAlias?: string | null;
  autoMatchedDistinct?: number;
  autoMatchedStays?: number;
}> {
  const res = await apiFetch(`${API_URL}/api/facilities/resolve-unmapped`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to resolve destination');
  return data;
}

export async function reapplyUnmappedDestinations(): Promise<{
  success: boolean;
  autoMatchedDistinct: number;
  autoMatchedStays: number;
}> {
  const res = await apiFetch(`${API_URL}/api/facilities/reapply-unmapped`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to re-scan unmapped destinations');
  return data;
}

export async function mergeFacilities(
  sourceFacilityId: number,
  targetFacilityId: number,
  options?: {
    extractedNote?: string | null;
    exitOutcome?: string | null;
    saveAlias?: boolean;
    aliasText?: string | null;
  }
): Promise<{
  success: boolean;
  sourceName: string;
  targetName: string;
  extractedNote?: string | null;
  savedAlias?: string | null;
  updatedCameFrom: number;
  updatedSentTo: number;
  autoMatchedDistinct?: number;
  autoMatchedStays?: number;
}> {
  const res = await apiFetch(`${API_URL}/api/facilities/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceFacilityId,
      targetFacilityId,
      ...(options || {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to merge facilities');
  return data;
}

export async function convertFacilityToOutcome(
  facilityId: number,
  exitOutcome: string,
  note?: string | null
): Promise<{
  success: boolean;
  facilityName: string;
  exitOutcome: string;
  savedNote?: string | null;
  updatedStays: number;
  deletedFacilityRow: boolean;
}> {
  const res = await apiFetch(`${API_URL}/api/facilities/${encodeURIComponent(String(facilityId))}/convert-to-outcome`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exitOutcome, ...(note !== undefined ? { note } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to convert facility to outcome');
  return data;
}

export async function unmapFacility(
  facilityId: number,
  options?: { unmapSentTo?: boolean; unmapCameFrom?: boolean; includeCameFrom?: boolean }
): Promise<{
  success: boolean;
  facilityName: string;
  unmappedSentToStays: number;
  unmappedCameFromStays?: number;
  removedAliases: number;
  deletedFacilityRow: boolean;
  keptForCameFromCount: number;
  keptForSentToCount?: number;
}> {
  const res = await apiFetch(`${API_URL}/api/facilities/${encodeURIComponent(String(facilityId))}/unmap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      confirm: true,
      ...(options?.unmapSentTo !== undefined ? { unmapSentTo: options.unmapSentTo } : {}),
      ...(options?.unmapCameFrom !== undefined ? { unmapCameFrom: options.unmapCameFrom } : {}),
      ...(options?.includeCameFrom !== undefined ? { includeCameFrom: options.includeCameFrom } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to unmap facility');
  return data;
}

export async function removeFacilityAlias(
  facilityId: number,
  alias: string
): Promise<{ success: boolean; facilityName: string; alias: string }> {
  const res = await apiFetch(`${API_URL}/api/facilities/${encodeURIComponent(String(facilityId))}/aliases/remove`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to remove facility alias');
  return data;
}

export async function updateFacilityCapacity(
  facilityId: number,
  maxCapacity: number | null
): Promise<{ success: boolean; facility: { id: number; name: string; maxCapacity: number | null } }> {
  const res = await apiFetch(`${API_URL}/api/facilities/${encodeURIComponent(String(facilityId))}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maxCapacity }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update facility maximum capacity');
  return data;
}

export async function updateHomeFacility(payload: {
  name?: string;
  maxCapacity?: number | string | null;
  existingFacilityId?: number;
}): Promise<{
  success: boolean;
  mode: 'created' | 'renamed' | 'designated';
  facility: { id: number; name: string; maxCapacity: number | null; isHome: boolean };
}> {
  const res = await apiFetch(`${API_URL}/api/admin/home-facility`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to update tracked facility');
  return data;
}

export async function getDashboardStats(asOfDate?: string): Promise<DashboardStats> {
  const qs = asOfDate && asOfDate.trim() ? `?asOf=${encodeURIComponent(asOfDate.trim())}` : '';
  const res = await apiFetch(`${API_URL}/api/stats${qs}`);
  if (!res.ok) throw new Error('Failed to fetch dashboard stats');
  return await res.json();
}

export interface AnalyticsFilter {
  custodyStatus?: 'current' | 'departed' | 'all';
  asOfDate?: string;
  bookDateFrom?: string;
  bookDateTo?: string;
  country?: string;
  agency?: string;
  cameFrom?: string;
  sentTo?: string;
  exitOutcome?: string;
  judgeOrdered?: string;
  chargedStatus?: 'all' | 'charged' | 'uncharged';
  sex?: string;
  ageGroup?: string;
  penpalStatus?: 'all' | 'yes' | 'no';
  habeasStatus?: 'all' | 'yes' | 'no';
}

export type PivotDimension =
  | 'country'
  | 'agency'
  | 'came_from'
  | 'sent_to'
  | 'exit_outcome'
  | 'judge_ordered'
  | 'charged_status'
  | 'age_group'
  | 'sex'
  | 'custody_status'
  | 'los_bucket'
  | 'penpal_status'
  | 'habeas_status';

export interface AnalyticsDrilldownSlice {
  rowDim?: PivotDimension;
  rowVal?: string;
  colDim?: PivotDimension;
  colVal?: string;
  losBucket?: string;
  cameFrom?: string;
  sentTo?: string;
  exitOutcome?: string;
  unmappedDestination?: boolean;
  unmappedOrigin?: boolean;
  hasCameFromNote?: boolean;
  hasSentToNote?: boolean;
  postDecisionWaitBucket?: string;
  missingIceNumber?: boolean;
  missingCountry?: boolean;
  missingExitAttribution?: boolean;
  unmatchedDeparture?: boolean;
  outreachFreshness?: '0-14d' | '15-30d' | '31-60d' | '60d+';
  penpalGroupId?: number | 'ungrouped';
  charge?: string;
  judgeOrdered?: string;
  chargedStatus?: 'charged' | 'uncharged';
  habeasStatus?: 'yes' | 'no';
  agency?: string;
  bookRangeStart?: string;
  bookRangeEnd?: string;
  departRangeStart?: string;
  departRangeEnd?: string;
  repeatOnly?: boolean;
}

export interface AnalyticsOptions {
  countries: string[];
  agencies: string[];
  cameFromFacilities: string[];
  sentToFacilities: string[];
  exitOutcomes?: string[];
  judgeOrders: string[];
  sexes: string[];
  ageGroups: string[];
}

export interface PercentileStats {
  count: number;
  mean: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
}

export interface AnalyticsSummary {
  asOfDate: string;
  cohort: {
    detentionCount: number;
    detaineeCount: number;
    activeCount: number;
    departedCount: number;
    chargedCount: number;
    unchargedCount: number;
    habeasCount: number;
    penpalCount: number;
  };
  pivot: {
    rowDim: PivotDimension;
    colDim: PivotDimension;
    rowLabels: string[];
    colLabels: string[];
    cells: Record<string, Record<string, number>>;
    rowTotals: Record<string, number>;
    colTotals: Record<string, number>;
    grandTotal: number;
  };
  lengthOfStay: {
    daysInGcj: PercentileStats;
    daysPriorFacility: PercentileStats;
    totalCombinedDays: PercentileStats;
    decisionWaitDays: PercentileStats;
    buckets: { label: string; count: number; percentage: number }[];
    byJudgeOrder: { label: string; count: number; meanDays: number; medianDays: number }[];
    byChargedStatus: { label: string; count: number; meanDays: number; medianDays: number }[];
  };
  facilityFlows: {
    exitOutcomes?: { outcome: string; count: number; percentage: number }[];
    attributedExitCount?: number;
    unmappedDestinationCount?: number;
    unmappedOriginCount?: number;
    capacityCoverage?: {
      originsWithCapacity: number;
      originsTotal: number;
      destinationsWithCapacity: number;
      destinationsTotal: number;
    };
    topOrigins: { facility: string; count: number; avgDaysPrior: number | null; withNoteCount?: number; maxCapacity?: number | null }[];
    topDestinations: { facility: string; count: number; withNoteCount?: number; maxCapacity?: number | null }[];
    topPairs: { from: string; to: string; count: number }[];
  };
  legalAndCharges: {
    chargedSplit: {
      charged: number;
      uncharged: number;
      chargedPct: number;
      unchargedPct: number;
    };
    chargedByAgency: { agency: string; charged: number; uncharged: number; total: number; unchargedPct: number }[];
    topCharges: { charge: string; count: number }[];
    judgeOutcomes: { outcome: string; count: number; percentage: number; avgStayDays: number | null; avgWaitDays: number | null }[];
    habeasImpact: {
      withHabeas: { count: number; percentage: number; meanStayDays: number; medianStayDays: number; activePct: number };
      withoutHabeas: { count: number; percentage: number; meanStayDays: number; medianStayDays: number; activePct: number };
    };
    postDecisionBottleneck?: {
      totalWaiting: number;
      over30DaysCount: number;
      over60DaysCount: number;
      over180DaysCount?: number;
      over365DaysCount?: number;
      buckets: { label: string; count: number; percentage: number }[];
      byJudgeOrder: { outcome: string; count: number; over30Days: number; avgWaitDays: number }[];
    };
  };
  dataQuality?: {
    activeMissingIceCount: number;
    activeMissingCountryCount: number;
    departedMissingExitCount: number;
    canonicalFacilitiesTotal: number;
    facilitiesMissingCapacityCount: number;
  };
}

export async function getAnalyticsOptions(): Promise<AnalyticsOptions> {
  const res = await apiFetch(`${API_URL}/api/analytics/options`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load analytics options');
  return data;
}

export async function queryAnalyticsSummary(
  filter: AnalyticsFilter,
  rowDim: PivotDimension,
  colDim: PivotDimension
): Promise<AnalyticsSummary> {
  const res = await apiFetch(`${API_URL}/api/analytics/summary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter, rowDim, colDim })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to query analytics summary');
  return data;
}

export type AnalyticsDrilldownSortBy =
  | 'name'
  | 'jacket_number'
  | 'country'
  | 'book_date_gcj'
  | 'departure_date'
  | 'days_in_gcj'
  | 'came_from'
  | 'came_from_note'
  | 'sent_to'
  | 'sent_to_note'
  | 'exit_outcome'
  | 'judge_ordered';

export type AnalyticsDrilldownSortOrder = 'asc' | 'desc';

export async function queryAnalyticsDrilldown(
  filter: AnalyticsFilter,
  slice: AnalyticsDrilldownSlice,
  limit = 50,
  offset = 0,
  sortBy: AnalyticsDrilldownSortBy = 'book_date_gcj',
  sortOrder: AnalyticsDrilldownSortOrder = 'desc'
): Promise<{
  results: DetaineeSummary[];
  total: number;
  asOfDate: string;
  sortBy?: AnalyticsDrilldownSortBy;
  sortOrder?: AnalyticsDrilldownSortOrder;
}> {
  const res = await apiFetch(`${API_URL}/api/analytics/drilldown`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter, slice, limit, offset, sortBy, sortOrder })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load analytics drill-down');
  return data;
}

export type TimeSeriesGranularity = 'day' | 'week' | 'month';

export interface TimeSeriesPoint {
  bucketKey: string;
  label: string;
  bucketStart: string;
  bucketEnd: string;
  activeCensus: number;
  bookings: number;
  departures: number;
  netFlow: number;
  repeatBookings: number;
  exitOutcomes?: Record<string, number>;
  source: 'live' | 'rollup';
}

export interface AnalyticsTimeSeriesResult {
  startDate: string;
  endDate: string;
  granularity: TimeSeriesGranularity;
  summary: {
    peakCensus: number;
    peakBucketLabel: string;
    avgCensus: number;
    totalBookings: number;
    totalDepartures: number;
    totalNetFlow: number;
    repeatBookingsCount: number;
    repeatBookingRatePct: number;
    distinctReturnees: number;
    medianDaysBetweenStays: number | null;
    homeFacilityCapacity?: {
      facilityId?: number;
      facilityName: string;
      maxCapacity: number;
      peakUtilizationPct: number;
      overCapacityBucketCount?: number;
      peakOverCapacityBy?: number;
    } | null;
  };
  sourceBreakdown: {
    liveBuckets: number;
    rollupBuckets: number;
  };
  series: TimeSeriesPoint[];
}

export interface PeriodMetrics {
  startDate: string;
  endDate: string;
  totalBookings: number;
  totalDepartures: number;
  netFlow: number;
  avgCensus: number;
  peakCensus: number;
  medianStayDays: number;
  unchargedPct: number;
  topCountry: string;
  topAgency: string;
}

export interface AnalyticsCompareResult {
  periodA: PeriodMetrics;
  periodB: PeriodMetrics;
  deltas: {
    bookingsDiff: number;
    bookingsPct: number | null;
    departuresDiff: number;
    departuresPct: number | null;
    netFlowDiff: number;
    avgCensusDiff: number;
    avgCensusPct: number | null;
    peakCensusDiff: number;
    medianStayDiff: number;
    unchargedPctDiff: number;
  };
}

export async function queryAnalyticsTimeSeries(
  filter: AnalyticsFilter,
  startDate?: string,
  endDate?: string,
  granularity: TimeSeriesGranularity = 'month'
): Promise<AnalyticsTimeSeriesResult> {
  const res = await apiFetch(`${API_URL}/api/analytics/timeseries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter, startDate, endDate, granularity })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load historical census time series');
  return data;
}

export async function queryAnalyticsCompare(
  filter: AnalyticsFilter,
  periodA: { start: string; end: string },
  periodB: { start: string; end: string }
): Promise<AnalyticsCompareResult> {
  const res = await apiFetch(`${API_URL}/api/analytics/compare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter, periodA, periodB })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to compare time periods');
  return data;
}

export interface OutreachFreshnessBucket {
  key: '0-14d' | '15-30d' | '31-60d' | '60d+';
  label: string;
  count: number;
  percentage: number;
}

export interface OutreachGroupCoverageRow {
  groupId: number | 'ungrouped';
  name: string;
  color: string;
  volunteerCount: number;
  activeMatches: number;
  avgMatchesPerVolunteer: number | null;
  supportCents: number;
}

export interface MonthlySupportPoint {
  monthKey: string;
  label: string;
  totalCents: number;
  commissaryCents: number;
  icSolutionsCents: number;
  goldpassCents: number;
  otherCents: number;
  reportCount: number;
}

export interface AnalyticsOutreachResult {
  asOfDate: string;
  matchSpeed: PercentileStats;
  unmatchedDepartures: {
    departedTotal: number;
    unmatchedCount: number;
    unmatchedPct: number;
  };
  activeFreshness: {
    activeMatchedCount: number;
    staleOver30Count: number;
    staleOver60Count: number;
    buckets: OutreachFreshnessBucket[];
  };
  groupCoverage: OutreachGroupCoverageRow[];
  supportTrends: {
    totalCents: number;
    reportCount: number;
    distinctDetaineesSupported: number;
    avgCentsPerSupportedDetainee: number;
    byProduct: { productType: string; totalCents: number; reportCount: number; percentage: number }[];
    monthly: MonthlySupportPoint[];
  };
}

export async function queryAnalyticsOutreach(filter: AnalyticsFilter): Promise<AnalyticsOutreachResult> {
  const res = await apiFetch(`${API_URL}/api/analytics/outreach`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filter }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load outreach analytics');
  return data;
}

export async function exportAnalyticsAggregate(params: {
  filter: AnalyticsFilter;
  rowDim: PivotDimension;
  colDim: PivotDimension;
  format: 'csv' | 'json';
  suppressSmallCells: boolean;
}): Promise<{ content: string; filename: string; contentType: string }> {
  const res = await apiFetch(`${API_URL}/api/analytics/export/aggregate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any)?.error || 'Failed to export aggregate analytics');
  }
  const content = await res.text();
  const disp = res.headers.get('Content-Disposition') || '';
  const match = disp.match(/filename="([^"]+)"/i);
  const ext = params.format === 'json' ? 'json' : 'csv';
  const filename = match?.[1] || `aildata_aggregate_${new Date().toISOString().split('T')[0]}.${ext}`;
  const contentType =
    res.headers.get('Content-Type') ||
    (params.format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8');
  return { content, filename, contentType };
}

export async function exportAnalyticsCohort(params: {
  filter: AnalyticsFilter;
  slice?: AnalyticsDrilldownSlice;
  format: 'csv' | 'json';
  redactionMode: 'pseudonymized' | 'full';
  sortBy?: AnalyticsDrilldownSortBy;
  sortOrder?: AnalyticsDrilldownSortOrder;
  reason?: string;
}): Promise<{ content: string; filename: string; contentType: string; rowCount: number; truncated: boolean }> {
  const res = await apiFetch(`${API_URL}/api/analytics/export/cohort`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any)?.error || 'Failed to export cohort records');
  }
  const content = await res.text();
  const disp = res.headers.get('Content-Disposition') || '';
  const match = disp.match(/filename="([^"]+)"/i);
  const ext = params.format === 'json' ? 'json' : 'csv';
  const filename = match?.[1] || `aildata_cohort_${params.redactionMode}_${new Date().toISOString().split('T')[0]}.${ext}`;
  const contentType =
    res.headers.get('Content-Type') ||
    (params.format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8');
  const rowCount = Number(res.headers.get('X-Export-Row-Count') || 0);
  const truncated = res.headers.get('X-Export-Truncated') === 'true';
  return { content, filename, contentType, rowCount, truncated };
}

export interface RollupArchiveStatus {
  dailyCount: number;
  oldestDaily: string | null;
  latestDaily: string | null;
  monthlyCount: number;
  oldestMonth: string | null;
  latestMonth: string | null;
}

export async function getAdminRollupStatus(): Promise<RollupArchiveStatus> {
  const res = await apiFetch(`${API_URL}/api/admin/rollups/status`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, 'Failed to load rollup archive status');
  return data;
}

export async function runRetentionPurge(): Promise<any> {
  const res = await apiFetch(`${API_URL}/api/maintenance/purge`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to run retention purge');
  return data;
}

export interface CategoryRunSummary {
  runId: string;
  startedAt: string | null;
  stagingCount: number;
  detentionCount: number;
}

export interface CategoryBreakdown {
  category: string;
  stagingCount: number;
  detentionCount: number;
  latestImportedAt?: string | null;
  runCount?: number;
  runs?: CategoryRunSummary[];
}

export async function getSpreadsheetCategories(): Promise<CategoryBreakdown[]> {
  const res = await apiFetch(`${API_URL}/api/records/categories`);
  if (!res.ok) throw new Error('Failed to fetch imported batches');
  const data = await res.json();
  if (Array.isArray(data)) {
    return data.map((r: any) => ({
      category: r.category,
      stagingCount: Number(r.stagingCount || 0),
      detentionCount: Number(r.detentionCount || 0),
      latestImportedAt: r.latestImportedAt || null,
      runCount: Number(r.runCount || (Array.isArray(r.runs) ? r.runs.length : 1) || 1),
      runs: Array.isArray(r.runs)
        ? r.runs.map((run: any) => ({
            runId: String(run.runId || 'legacy'),
            startedAt: run.startedAt || null,
            stagingCount: Number(run.stagingCount || 0),
            detentionCount: Number(run.detentionCount || 0)
          }))
        : []
    }));
  }
  return [];
}

export async function clearDatabase(
  scope: 'all' | 'staging' | 'relational' = 'all',
  options?: { includeRollups?: boolean }
): Promise<void> {
  const includeRollupsQs = options?.includeRollups ? '&includeRollups=true' : '';
  const res = await apiFetch(`${API_URL}/api/records?scope=${encodeURIComponent(scope)}${includeRollupsQs}`, {
    method: 'DELETE',
    headers: { 'X-Confirm-Destructive': 'true' }
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throwApiError(data, 'Failed to clear database via Cloudflare D1 API');
  }
}

export async function deleteCategoryRecords(
  category: string,
  scope: 'staging' | 'relational' | 'all' = 'all',
  runId?: string
): Promise<void> {
  const query = new URLSearchParams({ scope });
  if (runId && runId.trim()) {
    query.set('runId', runId.trim());
  }
  const res = await apiFetch(`${API_URL}/api/records/category/${encodeURIComponent(category)}?${query.toString()}`, {
    method: 'DELETE',
    headers: { 'X-Confirm-Destructive': 'true' }
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throwApiError(data, 'Failed to delete import batch records via Cloudflare D1 API');
  }
}

export async function getTableNames(): Promise<string[]> {
  return ['dynamic_records', 'users', 'detainees', 'detentions', 'charges', 'legal_proceedings', 'correspondence', 'aggregate_rollups'];
}

export function getStorageMode(): string {
  return 'Cloudflare D1 (Serverless Edge)';
}
