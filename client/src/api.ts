import axios from 'axios';
import type {
  EmailAccount,
  Email,
  FoldersByAccount,
  Rule,
  Suggestion,
  EmailCategory,
  EmailFilters,
  PaginatedResponse,
  TriageAction,
  TriageResult,
  TriageExecuteResult,
  RulePreviewResult,
  RecentApplicationsResult,
  EmailAction,
  EmailActionMatch,
  Category,
  CategoryEmail,
  ClaudeRequest,
} from './types';

const api = axios.create({
  baseURL: '/',
  headers: {
    'Content-Type': 'application/json',
  },
});

// Session expired or missing: back to the login page (AuthGate shows the form).
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const url: string = error?.config?.url || '';
    if (status === 401 && !url.includes('/auth/login')) {
      window.location.href = '/?error=session_expired';
      return new Promise(() => {}); // never resolves; page is navigating away
    }
    return Promise.reject(error);
  },
);

// Session
export interface AuthMe {
  authenticated: boolean;
  user?: { username: string };
}

export async function login(username: string, password: string): Promise<AuthMe> {
  const { data } = await api.post<AuthMe>('/auth/login', { username, password });
  return data;
}

export async function getMe(): Promise<AuthMe> {
  const { data } = await api.get<AuthMe>('/auth/me');
  return data;
}

export async function logout(): Promise<void> {
  await api.post('/auth/logout');
}

// Accounts
export async function getAccounts(): Promise<EmailAccount[]> {
  const { data } = await api.get<EmailAccount[]>('/auth/accounts');
  return data;
}

export async function updateAccount(
  id: string,
  updates: { displayName?: string | null; color?: string | null; autoSyncMinutes?: number | null },
): Promise<EmailAccount> {
  const { data } = await api.patch<EmailAccount>(`/auth/accounts/${id}`, updates);
  return data;
}

export async function moveAccount(id: string, direction: 'up' | 'down'): Promise<void> {
  await api.post(`/auth/accounts/${id}/move`, { direction });
}

export interface ImapCreateParams {
  email: string;
  displayName?: string;
  host: string;
  port: number;
  user: string;
  password: string;
  tls: boolean;
}

export async function testImapAccount(p: Omit<ImapCreateParams, 'email' | 'displayName'>): Promise<{ ok: boolean; folders?: string[]; error?: string }> {
  const { data } = await api.post<{ ok: boolean; folders?: string[]; error?: string }>('/auth/accounts/imap/test', p);
  return data;
}

export async function createImapAccount(p: ImapCreateParams): Promise<EmailAccount> {
  const { data } = await api.post<EmailAccount>('/auth/accounts/imap', p);
  return data;
}

// Emails
export async function getEmails(
  params?: EmailFilters,
): Promise<PaginatedResponse<Email>> {
  const { inboxes, spam, agora, tratar, agoraTratados, ...rest0 } = params || {};
  const rest: Record<string, unknown> = { ...rest0, ...(agoraTratados ? { agoraTratados: 1 } : {}), ...(spam ? { spam: 1 } : {}), ...(agora ? { agora: 1 } : {}), ...(tratar ? { tratar: 1 } : {}) };
  const { data } = await api.get<PaginatedResponse<Email>>('/api/emails', {
    params: inboxes ? { ...rest, inboxes: 1 } : rest,
  });
  return data;
}

export type ViewCounts = { agora: number; agoraTratados: number; tratar: number; inboxes: number; spam: number };
export async function getViewCounts(): Promise<ViewCounts> {
  const { data } = await api.get<ViewCounts>('/api/emails/counts');
  return data;
}

export async function getFoldersByAccount(): Promise<FoldersByAccount> {
  const { data } = await api.get<FoldersByAccount>('/api/emails/folders');
  return data;
}

export async function syncEmails(accountIds?: string | string[]): Promise<{ jobId: string }> {
  const ids = accountIds === undefined ? [] : Array.isArray(accountIds) ? accountIds : [accountIds];
  const { data } = await api.post<{ jobId: string }>('/api/sync/start', ids.length ? { accountIds: ids } : {});
  return data;
}

export async function getSyncStatus(jobId: string): Promise<import('./types').SyncJob> {
  const { data } = await api.get<import('./types').SyncJob>(`/api/sync/status/${jobId}`);
  return data;
}

export async function getLatestSyncJob(): Promise<import('./types').SyncJob | null> {
  const { data } = await api.get<import('./types').SyncJob | null>('/api/sync/latest');
  return data;
}

export async function cancelSyncJob(jobId: string): Promise<void> {
  await api.post(`/api/sync/cancel/${jobId}`);
}

export async function resetStuckJobs(): Promise<{ reset: number }> {
  const { data } = await api.post<{ reset: number }>('/api/sync/reset-stuck');
  return data;
}

export async function updateCategory(
  id: string,
  category: EmailCategory,
): Promise<Email> {
  const { data } = await api.patch<Email>(`/api/emails/${id}/category`, {
    category,
  });
  return data;
}

export async function bulkUpdateCategory(
  ids: string[],
  category: EmailCategory,
): Promise<{ updated: number }> {
  const { data } = await api.patch<{ updated: number }>(
    '/api/emails/bulk/category',
    { ids, category },
  );
  return data;
}

export async function deleteEmail(id: string): Promise<void> {
  await api.delete(`/api/emails/${id}`);
}

export async function moveEmailToInbox(id: string): Promise<void> {
  await api.post(`/api/emails/${id}/move-to-inbox`);
}

export async function bulkDeleteEmails(
  ids: string[],
): Promise<{ deleted: number }> {
  const { data } = await api.post<{ deleted: number }>(
    '/api/emails/bulk/delete',
    { ids },
  );
  return data;
}

// Rules
export async function getRules(): Promise<Rule[]> {
  const { data } = await api.get<Rule[]>('/api/rules');
  return data;
}

export async function createRule(
  rule: Partial<Omit<Rule, 'id' | 'createdAt'>>,
): Promise<Rule> {
  const { data } = await api.post<Rule>('/api/rules', rule);
  return data;
}

export async function setRuleStatus(id: string, status: 'ACTIVE' | 'REJECTED'): Promise<void> {
  await api.patch(`/api/rules/${id}`, { status });
}

export async function deleteRule(id: string): Promise<void> {
  await api.delete(`/api/rules/${id}`);
}

// Suggestions
export async function getSuggestions(
  emailIds?: string[],
): Promise<Suggestion[]> {
  const { data } = await api.post<{ suggestions: Suggestion[] }>('/api/rules/suggest', {
    emailIds,
  });
  return data.suggestions || [];
}

// Triage
export async function triageJunkEmails(accountId?: string, forceReclassify?: boolean): Promise<TriageResult> {
  const { data } = await api.post<TriageResult>('/api/emails/triage', { accountId, forceReclassify });
  return data;
}

export async function executeTriageActions(
  actions: Array<{ emailId: string; action: TriageAction }>,
): Promise<TriageExecuteResult> {
  const { data } = await api.post<TriageExecuteResult>('/api/emails/triage/execute', { actions });
  return data;
}

export async function recordTriageOverride(
  emailId: string,
  aiDecision: TriageAction,
  userDecision: TriageAction,
): Promise<void> {
  await api.post('/api/emails/triage/override', { emailId, aiDecision, userDecision });
}

// Check if sender has a rule
export async function checkSenderRule(senderAddress: string): Promise<{ hasRule: boolean }> {
  const { data } = await api.post<{ hasRule: boolean; rules: Rule[] }>('/api/rules/check-sender', { senderAddress });
  return data;
}

// Preview rule application
export async function previewRuleApplication(): Promise<RulePreviewResult> {
  const { data } = await api.post<RulePreviewResult>('/api/rules/preview-apply');
  return data;
}

// Apply rules
export async function applyRules(): Promise<{ applied: number }> {
  const { data } = await api.post<{ applied: number }>('/api/rules/apply');
  return data;
}

// Recent rule applications (unacknowledged)
export async function getRecentApplications(): Promise<RecentApplicationsResult> {
  const { data } = await api.get<RecentApplicationsResult>('/api/rules/applications/recent');
  return data;
}

export async function revertApplication(id: string): Promise<{ unreadFailed?: boolean; moveFailed?: boolean }> {
  const { data } = await api.post(`/api/rules/applications/${id}/revert`);
  return data || {};
}

export async function acknowledgeAutoApplications(): Promise<{ acknowledged: number }> {
  const { data } = await api.post<{ acknowledged: number }>('/api/rules/applications/acknowledge-auto');
  return data;
}

export async function getAutoRules(): Promise<{ on: boolean; since: string | null }> {
  const { data } = await api.get('/api/rules/auto');
  return data;
}

export async function setAutoRules(on: boolean): Promise<{ on: boolean; since: string | null }> {
  const { data } = await api.put('/api/rules/auto', { on });
  return data;
}

export async function acknowledgeApplications(): Promise<{ acknowledged: number }> {
  const { data } = await api.post<{ acknowledged: number }>('/api/rules/applications/acknowledge');
  return data;
}

// Email Actions
export async function getEmailActions(): Promise<EmailAction[]> {
  const { data } = await api.get<EmailAction[]>('/api/email-actions');
  return data;
}

export async function createEmailAction(
  action: Omit<EmailAction, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<EmailAction> {
  const { data } = await api.post<EmailAction>('/api/email-actions', action);
  return data;
}

export async function deleteEmailAction(id: string): Promise<void> {
  await api.delete(`/api/email-actions/${id}`);
}

export async function updateEmailAction(
  id: string,
  updates: Partial<Omit<EmailAction, 'id' | 'createdAt' | 'updatedAt'>>,
): Promise<EmailAction> {
  const { data } = await api.patch<EmailAction>(`/api/email-actions/${id}`, updates);
  return data;
}

export async function matchEmailAction(emailId: string): Promise<EmailActionMatch> {
  const { data } = await api.get<EmailActionMatch>(`/api/email-actions/match/${emailId}`);
  return data;
}

// Auto-cleanup
export async function triggerAutoCleanup(): Promise<{ message: string }> {
  const { data } = await api.post<{ message: string }>('/api/auto-cleanup/run');
  return data;
}

// Config (Azure client secret rotation)
export interface AppConfig {
  azureClientId: string | null;
  azureClientSecretSource: 'database' | 'environment' | 'none';
  azureClientSecretMasked: string | null;
  azureClientSecretUpdatedAt: string | null;
}

export async function getAppConfig(): Promise<AppConfig> {
  const { data } = await api.get<AppConfig>('/api/config');
  return data;
}

export async function updateAppConfig(azureClientSecret: string): Promise<void> {
  await api.patch('/api/config', { azureClientSecret });
}

export async function testAzureConfig(): Promise<{
  success: boolean;
  testedAccount?: string;
  errorMessage?: string;
  errorCode?: string;
  reason?: string;
}> {
  const { data } = await api.post('/api/config/test-azure');
  return data;
}

// =============== Archive ===============

export interface ArchiveItem {
  id: string;
  name: string;
  isFolder: boolean;
  size?: number;
  mimeType?: string;
  webUrl?: string;
  lastModifiedDateTime?: string;
  meta?: {
    id: string;
    tags: string[];
    notes: string | null;
    entityId: string | null;
    expiresAt: string | null;
    entity?: { id: string; name: string; color: string | null } | null;
  } | null;
}

export interface ArchiveEntity {
  id: string;
  name: string;
  aliases: string[];
  color: string | null;
}

export interface ArchiveRule {
  id: string;
  name: string;
  accountId: string | null;
  senderPattern: string | null;
  subjectPattern: string | null;
  attachmentOnly: boolean;
  targetFolder: string;
  filenamePattern: string | null;
  entityId: string | null;
  entity?: ArchiveEntity | null;
  enabled: boolean;
  timesApplied: number;
  lastAppliedAt: string | null;
}

export interface MailAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
  canSave?: boolean; // false for IMAP mailboxes (saving to OneDrive reads the attachment through Microsoft)
}

export async function getArchiveRoot(): Promise<{ accountId: string; rootId: string }> {
  const { data } = await api.get('/api/archive/root');
  return data;
}

export async function listArchiveFolder(folderId: string): Promise<ArchiveItem[]> {
  const { data } = await api.get<ArchiveItem[]>(`/api/archive/folder/${folderId}`);
  return data;
}

export async function createArchiveFolder(parentId: string, name: string): Promise<ArchiveItem> {
  const { data } = await api.post('/api/archive/folder', { parentId, name });
  return data;
}

export async function uploadArchiveFile(parentId: string, file: File): Promise<ArchiveItem> {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('parentId', parentId);
  const { data } = await api.post('/api/archive/upload', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function deleteArchiveItem(id: string): Promise<void> {
  await api.delete(`/api/archive/item/${id}`);
}

export async function renameArchiveItem(id: string, newName: string): Promise<void> {
  await api.patch(`/api/archive/item/${id}`, { newName });
}

export async function updateArchiveMeta(id: string, patch: { tags?: string[]; notes?: string | null; entityId?: string | null; expiresAt?: string | null; newName?: string }): Promise<void> {
  await api.patch(`/api/archive/item/${id}`, patch);
}

export function archiveDownloadUrl(id: string): string {
  return `/api/archive/download/${id}`;
}

export async function searchArchive(query: string): Promise<{ drive: ArchiveItem[]; meta: any[] }> {
  const { data } = await api.get('/api/archive/search', { params: { q: query } });
  return data;
}

export async function getArchiveEntities(): Promise<ArchiveEntity[]> {
  const { data } = await api.get('/api/archive/entities');
  return data;
}

export async function createArchiveEntity(input: { name: string; aliases?: string[]; color?: string | null }): Promise<ArchiveEntity> {
  const { data } = await api.post('/api/archive/entities', input);
  return data;
}

export async function updateArchiveEntity(id: string, patch: Partial<Pick<ArchiveEntity, 'name' | 'aliases' | 'color'>>): Promise<ArchiveEntity> {
  const { data } = await api.patch(`/api/archive/entities/${id}`, patch);
  return data;
}

export async function deleteArchiveEntity(id: string): Promise<void> {
  await api.delete(`/api/archive/entities/${id}`);
}

export async function getArchiveRules(): Promise<ArchiveRule[]> {
  const { data } = await api.get('/api/archive/rules');
  return data;
}

export async function createArchiveRule(input: Partial<ArchiveRule>): Promise<ArchiveRule> {
  const { data } = await api.post('/api/archive/rules', input);
  return data;
}

export async function updateArchiveRule(id: string, patch: Partial<ArchiveRule>): Promise<ArchiveRule> {
  const { data } = await api.patch(`/api/archive/rules/${id}`, patch);
  return data;
}

export async function deleteArchiveRule(id: string): Promise<void> {
  await api.delete(`/api/archive/rules/${id}`);
}

export interface EmailRisk { level: string; reasons: string[] }

export async function getEmailBody(emailId: string): Promise<{ contentType: 'html' | 'text'; content: string; risk?: EmailRisk | null; to?: string[]; cc?: string[] }> {
  const { data } = await api.get(`/api/emails/${emailId}/body`);
  return data;
}

/** The user's verdict on a phishing warning: safe = true clears it for this email */
export async function setEmailRisk(emailId: string, safe: boolean): Promise<void> {
  await api.post(`/api/emails/${emailId}/risk`, { safe });
}

export async function getEmailAttachments(emailId: string): Promise<MailAttachment[]> {
  const { data } = await api.get(`/api/archive/attachments/${emailId}`);
  return data;
}

export async function saveAttachmentsToArchive(emailId: string, parentId: string): Promise<{ saved: number; items: ArchiveItem[] }> {
  const { data } = await api.post('/api/archive/save-attachments', { emailId, parentId });
  return data;
}

export async function applyArchiveRulesToEmail(emailId: string): Promise<{ saved: number; ruleIds: string[] }> {
  const { data } = await api.post(`/api/archive/apply-rules/${emailId}`);
  return data;
}

// ---- Categories (definitions) ----
export async function getCategories(): Promise<Category[]> {
  const { data } = await api.get<Category[]>('/api/categories');
  return data;
}

export async function createCategory(body: { name: string; color: string | null }): Promise<Category> {
  const { data } = await api.post<Category>('/api/categories', body);
  return data;
}

export async function updateCategoryDef(
  key: string,
  body: { name?: string; color?: string | null; markRead?: boolean },
): Promise<Category> {
  const { data } = await api.put<Category>(`/api/categories/${encodeURIComponent(key)}`, body);
  return data;
}

export async function reorderCategories(keys: string[]): Promise<void> {
  await api.put('/api/categories/order', { keys });
}

export async function getCategoryEmails(key: string): Promise<{ total: number; emails: CategoryEmail[] }> {
  const { data } = await api.get(`/api/categories/${encodeURIComponent(key)}/emails`);
  return data;
}

export async function deleteCategory(key: string): Promise<{ deleted: boolean; emailsReset: number }> {
  const { data } = await api.delete(`/api/categories/${encodeURIComponent(key)}`);
  return data;
}

export async function moveEmailToFolder(
  id: string, folderId: string, accountId?: string,
): Promise<{ moved: boolean; folder: string; warning?: string }> {
  const { data } = await api.post(`/api/emails/${id}/move`, { folderId, accountId });
  return data;
}

// "Enviar para Claude"
export async function getClaudeSources(): Promise<{ key: string; label: string }[]> {
  return (await api.get('/api/claude/sources')).data;
}
export async function getClaudeRequests(emailId: string): Promise<ClaudeRequest[]> {
  return (await api.get(`/api/claude/email/${emailId}`)).data;
}
export async function sendClaudeRequest(emailId: string, prompt: string): Promise<{ id: string }> {
  return (await api.post(`/api/claude/email/${emailId}`, { prompt })).data;
}
export async function sendClaudeOutbox(requestId: string, itemId: string): Promise<void> {
  await api.post(`/api/claude/request/${requestId}/outbox/${itemId}/send`);
}
export async function getClaudeRequest(id: string): Promise<ClaudeRequest> {
  return (await api.get(`/api/claude/request/${id}`)).data;
}

export async function forgetRecentFolder(accountId: string, folderId: string): Promise<void> {
  await api.post('/api/emails/folders/forget-recent', { accountId, folderId });
}

export async function getComposeDefaults(
  id: string, mode: 'reply' | 'replyAll' | 'forward',
): Promise<{ to: string[]; cc: string[]; subject: string; from: string }> {
  const { data } = await api.get(`/api/emails/${id}/compose`, { params: { mode } });
  return data;
}

export async function sendComposed(
  id: string,
  body: { mode: 'reply' | 'replyAll' | 'forward'; to: string[]; cc: string[]; subject: string; html: string },
): Promise<{ sent: boolean }> {
  const { data } = await api.post(`/api/emails/${id}/send`, body);
  return data;
}

// ---- Login site per sender ----
export interface SenderLogin { id: string; pattern: string; url: string }

export async function getSenderLogins(): Promise<SenderLogin[]> {
  const { data } = await api.get('/api/sender-logins');
  return data;
}

export async function saveSenderLogin(pattern: string, url: string): Promise<SenderLogin> {
  const { data } = await api.put('/api/sender-logins', { pattern, url });
  return data;
}

export async function deleteSenderLogin(id: string): Promise<void> {
  await api.delete(`/api/sender-logins/${id}`);
}

export async function getEmailById(id: string): Promise<Email> {
  const { data } = await api.get<Email>(`/api/emails/${id}`);
  return data;
}

export async function markEmailRead(id: string, manual = false): Promise<void> {
  await api.post(`/api/emails/${id}/read`, manual ? { manual: true } : {});
}

// Addresses mail was sent to before (suggested in To / Cc)
export async function getUsedAddresses(): Promise<string[]> {
  const { data } = await api.get<string[]>('/api/emails/used-addresses');
  return data;
}

export async function forgetUsedAddress(address: string): Promise<void> {
  await api.delete(`/api/emails/used-addresses/${encodeURIComponent(address)}`);
}

// ---- Assuntos (topics) ----
export interface Topic { id: string; name: string; color: string | null; archived: boolean; count: number }
export async function getTopics(): Promise<Topic[]> {
  const { data } = await api.get<Topic[]>('/api/topics');
  return data;
}
/** Creates the topic; if one with that name exists, returns that one */
export async function createTopic(name: string): Promise<Topic> {
  try {
    const { data } = await api.post<Topic>('/api/topics', { name });
    return data;
  } catch (e: any) {
    if (e?.response?.status === 409 && e.response.data?.topic) return e.response.data.topic;
    throw e;
  }
}
export async function updateTopic(id: string, body: { name?: string; archived?: boolean }): Promise<void> {
  await api.patch(`/api/topics/${id}`, body);
}
export async function deleteTopic(id: string): Promise<void> {
  await api.delete(`/api/topics/${id}`);
}
export async function addToTopic(id: string, ids: string[]): Promise<{ added: number; joined: number }> {
  const { data } = await api.post<{ added: number; joined: number }>(`/api/topics/${id}/emails`, { ids });
  return data;
}
export async function removeFromTopic(id: string, emailId: string): Promise<void> {
  await api.delete(`/api/topics/${id}/emails/${emailId}`);
}
