// Built-in category keys (used by rules/bulk actions). Custom categories have other keys,
// so an email's category is just a string: the Category.key.
export const EmailCategory = {
  INBOX: 'INBOX',
  TODO: 'TODO',
  DELETE: 'DELETE',
  SAVE_LATER: 'SAVE_LATER',
  SAVE_ONEDRIVE: 'SAVE_ONEDRIVE',
  UNCATEGORIZED: 'UNCATEGORIZED',
} as const;
export type EmailCategory = string;

export interface Category {
  key: string;
  name: string;
  color: string | null;
  sortOrder: number;
  builtin: boolean;
  markRead?: boolean;
  emailCount?: number;
}

export interface CategoryEmail {
  id: string;
  from: string;
  subject: string | null;
  receivedAt: string;
  account?: { email: string };
}

export interface EmailAccount {
  id: string;
  email: string;
  provider: 'MICROSOFT' | 'GMAIL' | 'IMAP';
  displayName: string | null;
  color?: string | null;
  sortOrder?: number;
  autoSyncMinutes?: number | null;
  lastSyncAt?: string | null;
  createdAt: string;
  _count?: { emails: number };
}

export interface Email {
  id: string;
  accountId: string;
  externalId: string;
  from: string;
  to: string | null;
  subject: string | null;
  bodyPreview: string | null;
  folder: string;
  receivedAt: string;
  isRead: boolean;
  importance: string | null;
  hasAttachments: boolean;
  category: EmailCategory;
  categorySetAt: string | null;
  /** Phishing check: NONE | MEDIUM | HIGH | SAFE (the user said it is fine); null = not analysed yet */
  riskLevel?: string | null;
  riskReasons?: string[] | null;
  /** AGORA tratados view only: the automatic rule that treated it */
  autoRule?: { applicationId: string; rule: string; newCategory: string; markedRead: boolean; appliedAt: string };
  /** Assuntos the email is in */
  topics?: { id: string; name: string; color: string | null; archived: boolean }[];
  createdAt: string;
  account?: {
    id: string;
    email: string;
    displayName: string | null;
  };
}

export interface EmailFolder {
  id: string;
  label: string;
  count: number;
  unreadCount?: number;
  path?: string;
  depth?: number;
  wellKnownName?: string | null;
  parentId?: string | null;
  lastMovedToAt?: string | null; // last time an email was sent to this folder
}

export type FoldersByAccount = Record<string, EmailFolder[]>;

export interface SyncJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  phase: string | null;
  currentFolder: string | null;
  currentAccount: string | null;
  accountsTotal: number;
  accountsDone: number;
  foldersTotal: number;
  foldersDone: number;
  emailsSynced: number;
  emailsRemoved: number;
  errors: string[] | null;
  accountsProgress?: SyncAccountProgress[] | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SyncAccountProgress {
  email: string;
  done: number;
  total: number;
  folder: string | null;
  status: 'waiting' | 'running' | 'done' | 'error';
}

export interface Rule {
  id: string;
  field: 'FROM' | 'SUBJECT' | 'BODY';
  operator: 'CONTAINS' | 'EQUALS' | 'STARTS_WITH';
  value: string;
  action: 'DELETE' | 'TODO' | 'SAVE_LATER' | 'SAVE_ONEDRIVE';
  category?: string | null; // priority it gives; null = none
  markRead?: boolean;
  keepUnread?: boolean; // stays unread even if its priority marks as read
  accountId?: string | null;
  moveFolderId?: string | null;
  forwardTo?: string | null; // forwards the email to this address
  status?: 'ACTIVE' | 'SUGGESTED' | 'REJECTED';
  folderName?: string | null;
  accountName?: string | null;
  confidence: number;
  timesApplied: number;
  createdAt: string;
}

export interface Suggestion {
  emailId: string;
  suggestedCategory: EmailCategory;
  reason: string;
  confidence: number;
}

export interface EmailFilters {
  account?: string;
  folder?: string;
  category?: EmailCategory;
  search?: string;
  inboxes?: boolean; // all mail in the inbox of every mailbox
  agora?: boolean; // unread, uncategorised mail in the inbox of every mailbox
  tratar?: boolean; // categorised mail in the inbox of every mailbox
  agoraTratados?: boolean; // mail the automatic rules took out of AGORA
  spam?: boolean; // junk folder of every mailbox
  topic?: string; // an Assunto: all its emails, whatever the mailbox or folder
  page?: number;
  limit?: number;
  sortField?: string;
  sortOrder?: 'ascend' | 'descend';
}

export type TriageAction = 'DELETE' | 'MOVE_TO_INBOX' | 'REVIEW';

export interface TriageClassification {
  emailId: string;
  action: TriageAction;
  reason: string;
  confidence: number;
}

export interface TriageResult {
  classifications: TriageClassification[];
  total: number;
  fromCache?: number;
  newlyClassified?: number;
}

export interface TriageExecuteResult {
  deleted: number;
  moved: number;
  reviewed: number;
  errors: string[];
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

export interface RulePreviewMatch {
  rule: Rule;
  emails: Array<{ id: string; from: string; subject: string; receivedAt: string }>;
  action: string;
  count: number;
}

export interface RulePreviewResult {
  matches: RulePreviewMatch[];
  totalMatched: number;
}

export interface RuleApplicationRecord {
  id: string;
  emailId: string;
  ruleId: string;
  previousCategory: EmailCategory;
  newCategory: EmailCategory;
  appliedAt: string;
  email: { id: string; from: string; subject: string | null; receivedAt: string } | null;
  rule: Rule | null;
}

export interface RecentApplicationsResult {
  applications: RuleApplicationRecord[];
  total: number;
}

export interface EmailAction {
  id: string;
  name: string;
  accountId: string | null;
  senderPattern: string | null;
  subjectPattern: string | null;
  actionType: string;
  actionValue: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailActionMatch {
  action: EmailAction | null;
  score: number;
}

export interface ClaudeStep { at: string; kind: 'info' | 'tool' | 'error'; text: string; detail?: string }
export interface ClaudeOutboxItem {
  id: string; mode: 'reply' | 'replyAll' | 'forward'; to: string[]; cc: string[]; subject: string; body: string;
  files: { id: string; name: string }[]; status: 'pending' | 'sent' | 'error'; error?: string; sentAt?: string;
}
export interface ClaudeRequest {
  id: string;
  emailId: string;
  prompt: string;
  status: 'running' | 'done' | 'error';
  answer: string | null;
  error: string | null;
  steps: ClaudeStep[];
  outbox: ClaudeOutboxItem[];
  createdAt: string;
  finishedAt: string | null;
  files: { id: string; name: string }[];
}
