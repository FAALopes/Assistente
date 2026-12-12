import SyncProgress from './components/SyncProgress';
import ComposeModal, { type ComposeMode } from './components/ComposeModal';
import { ReplyIcon, ReplyAllIcon, ForwardIcon } from './components/MailIcons';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Layout, Button, Typography, Space, message, Spin, Modal, Tooltip } from 'antd';
import {
  DeleteOutlined,
  StopOutlined,
  ClockCircleOutlined,
  InboxOutlined,
  SyncOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  FilterOutlined,
  AppstoreOutlined,
  KeyOutlined,
  LogoutOutlined,
  MenuOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import AccountList from './components/AccountList';
import Archive from './components/Archive';
import SaveAttachmentsSection from './components/SaveAttachmentsSection';
import EmailBody from './components/EmailBody';
import EmailList from './components/EmailList';
import EmailActions from './components/EmailActions';
import SuggestionBanner from './components/SuggestionBanner';
import RulesPanel from './components/RulesPanel';
import TriagePanel from './components/TriagePanel';
import RulePreviewModal from './components/RulePreviewModal';
import RecentApplicationsBanner from './components/RecentApplicationsBanner';
import EmailActionsPanel from './components/EmailActionsPanel';
import ConfigPanel from './components/ConfigPanel';
import CategoriesPanel from './components/CategoriesPanel';
import { reloadCategories } from './categories';
import { getViewCounts, type ViewCounts, getTopics, addToTopic, removeFromTopic, type Topic } from './api';
import { TopicTag, TopicPickerModal, TopicsPanel } from './topics';
import { getAccounts, getEmails, getFoldersByAccount, syncEmails, getSyncStatus, getLatestSyncJob, cancelSyncJob, getSuggestions, deleteEmail, markEmailRead, getEmailById, previewRuleApplication, applyRules, getRecentApplications, logout } from './api';
import type {
  EmailAccount,
  Email,
  FoldersByAccount,
  Suggestion,
  EmailCategory,
  EmailFilters,
  RulePreviewResult,
  RuleApplicationRecord,
} from './types';

const { Header, Sider, Content } = Layout;
const { Title } = Typography;

function App() {
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [emails, setEmails] = useState<Email[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [foldersByAccount, setFoldersByAccount] = useState<FoldersByAccount>({});
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'mail' | 'archive'>('mail');
  const [syncing, setSyncing] = useState(false);
  const [syncJob, setSyncJob] = useState<import('./types').SyncJob | null>(null);
  const [syncStartedAt, setSyncStartedAt] = useState<number>(0);
  const [syncJobId, setSyncJobId] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);
  const [rulePreviewOpen, setRulePreviewOpen] = useState(false);
  const [rulePreviewData, setRulePreviewData] = useState<RulePreviewResult | null>(null);
  const [rulePreviewLoading, setRulePreviewLoading] = useState(false);
  const [recentApplications, setRecentApplications] = useState<RuleApplicationRecord[]>([]);
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [filters, setFilters] = useState<EmailFilters>({
    page: 1,
    limit: 20000, // whole folder, no pagination
    agora: true, // the app opens on AGORA
  });
  // Junk view = the SPAM button, or a mailbox's own junk folder picked in the sidebar
  const isJunkFolder = !!filters.spam || (!!filters.folder
    && Object.values(foldersByAccount).flat().some((f) => f.id === filters.folder && f.wellKnownName === 'junkemail'));
  const [previewEmail, setPreviewEmail] = useState<Email | null>(null);
  // Full To/Cc of the open email (the list only knows the first To)
  const [recipients, setRecipients] = useState<{ id: string; to: string[]; cc: string[] } | null>(null);
  const [popupOpen, setPopupOpen] = useState(false); // open email shown in a maximised window (double click)
  const [syncAuto, setSyncAuto] = useState(false);
  const [composeMode, setComposeMode] = useState<ComposeMode | null>(null);
  // Phone: one panel at a time (list, or the open email), accounts in a slide-in menu
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 768);

  // Flatten folders for EmailList (unique by id)
  const allFolders = useMemo(() => {
    const seen = new Set<string>();
    return Object.values(foldersByAccount).flat().filter((f) => !seen.has(f.id) && !!seen.add(f.id));
  }, [foldersByAccount]);

  const fetchAccounts = useCallback(async () => {
    try {
      const data = await getAccounts();
      setAccounts(data);
    } catch {
      message.error('Erro ao carregar contas');
    }
  }, []);

  const fetchFolders = useCallback(async () => {
    try {
      const data = await getFoldersByAccount();
      setFoldersByAccount(data);
    } catch {
      // Silently fail
    }
  }, []);

  // How many emails each view button holds; refreshed with every list load and once a minute
  const [counts, setCounts] = useState<ViewCounts | null>(null);
  const refreshCounts = useCallback(() => { getViewCounts().then(setCounts).catch(() => {}); }, []);
  useEffect(() => {
    refreshCounts();
    const t = setInterval(refreshCounts, 60_000);
    return () => clearInterval(t);
  }, [refreshCounts]);
  // Assuntos: the list in the sidebar, and the emails waiting to be put in one (picker open)
  const [topics, setTopics] = useState<Topic[]>([]);
  const refreshTopics = useCallback(() => { getTopics().then(setTopics).catch(() => {}); }, []);
  useEffect(() => { refreshTopics(); }, [refreshTopics]);
  const [topicPick, setTopicPick] = useState<string[] | null>(null);

  const badge = (n?: number) => (n == null ? null : (
    <span style={{ marginLeft: 6, fontWeight: 400, opacity: 0.75 }}>{n.toLocaleString('pt-PT')}</span>
  ));

  const fetchSeq = useRef(0); // only the latest request may fill the list
  const fetchEmails = useCallback(async () => {
    const seq = ++fetchSeq.current;
    setLoading(true);
    try {
      const result = await getEmails(filters);
      if (seq !== fetchSeq.current) return;
      setEmails(result.data);
      setTotal(result.total);
      // The open email follows the list (its Assuntos may have changed)
      setPreviewEmail((p) => (p ? result.data.find((e) => e.id === p.id) ?? p : p));
      refreshCounts();
      refreshTopics();
    } catch {
      if (seq === fetchSeq.current) message.error('Erro ao carregar emails');
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  }, [filters, refreshCounts, refreshTopics]);

  // Changing view empties the list at once, with the click; the new mail fills it when it arrives
  const clearList = () => {
    fetchSeq.current++; // an answer still on its way belongs to the previous view
    setEmails([]);
    setTotal(0);
    setLoading(true);
  };

  // Categorising shows at once: the row changes (or leaves the view) before the server answers
  const handleCategoryLocal = useCallback((id: string, cat: EmailCategory) => {
    const uncategorised = cat === 'UNCATEGORIZED';
    const leaves = ((filters.agora || filters.inboxes) && !uncategorised) || (filters.tratar && uncategorised)
      || (!!filters.category && filters.category !== cat);
    setEmails((list) => leaves
      ? list.filter((e) => e.id !== id)
      : list.map((e) => (e.id === id ? { ...e, category: cat } : e)));
    if (leaves) setTotal((t) => Math.max(0, t - 1));
  }, [filters.agora, filters.inboxes, filters.tratar, filters.category]);

  // The phishing check of an email came back (or the user cleared it): keep the list in step
  const handleRisk = useCallback((id: string, level: string, reasons: string[]) => {
    setEmails((list) => list.map((e) => (e.id === id && e.riskLevel !== level ? { ...e, riskLevel: level, riskReasons: reasons } : e)));
  }, []);

  const fetchSuggestions = useCallback(async () => {
    try {
      const data = await getSuggestions();
      setSuggestions(data);
    } catch {
      // Silently fail - suggestions are optional
    }
  }, []);

  const fetchRecentApplications = useCallback(async () => {
    try {
      const data = await getRecentApplications();
      setRecentApplications(data.applications);
    } catch {
      // Silently fail
    }
  }, []);

  useEffect(() => {
    fetchAccounts();
    fetchFolders();
    fetchSuggestions();
    fetchRecentApplications();
    reloadCategories().catch(() => message.error('Erro ao carregar prioridades'));
  }, [fetchAccounts, fetchFolders, fetchSuggestions, fetchRecentApplications]);

  useEffect(() => {
    fetchEmails();
  }, [fetchEmails]);

  // Accounts that failed with re-auth error this session
  const brokenAccountsRef = useRef<Set<string>>(new Set());

  // When the email open on the right leaves the list (deleted, moved to a folder, bulk action,
  // triage...) show its neighbour: the next one that is still there, else the previous one.
  // Only within the same view: changing folder/filter keeps whatever is open.
  const prevListRef = useRef<{ emails: Email[]; view: string }>({ emails: [], view: '' });
  const keepOpenIdRef = useRef<string | null>(null);
  useEffect(() => {
    const view = JSON.stringify({ ...filters, page: undefined, limit: undefined });
    const prev = prevListRef.current;
    prevListRef.current = { emails, view };
    if (!previewEmail || prev.view !== view) return;
    if (emails.some((e) => e.id === previewEmail.id)) return;
    // Opened with a double click and so marked as read: it leaves the unread views, but stays open
    if (keepOpenIdRef.current === previewEmail.id) return;
    const i = prev.emails.findIndex((e) => e.id === previewEmail.id);
    if (i === -1) return;
    const still = new Set(emails.map((e) => e.id));
    const next = prev.emails.slice(i + 1).find((e) => still.has(e.id))
      || prev.emails.slice(0, i).reverse().find((e) => still.has(e.id))
      || null;
    setPreviewEmail(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emails]);
  // Automatic sync runs on the SERVER (even with the browser closed). The page only watches
  // for a newly finished job and quietly reloads the list when it brought changes.
  const lastSeenJobRef = useRef<string | null>(null);
  useEffect(() => {
    const check = async () => {
      if (document.hidden || syncing) return;
      try {
        const job = await getLatestSyncJob();
        if (!job || job.status === 'running' || job.status === 'queued') return;
        const first = lastSeenJobRef.current === null;
        if (lastSeenJobRef.current === job.id) return;
        lastSeenJobRef.current = job.id;
        if (first) return; // state at page load is already what the lists show
        fetchAccounts();
        if (job.emailsSynced > 0 || job.emailsRemoved > 0) {
          fetchEmails();
          fetchFolders();
        }
      } catch { /* next round */ }
    };
    const id = setInterval(check, 30_000);
    check();
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncing, fetchEmails, fetchFolders, fetchAccounts]);

  const handleSync = async (accountIds?: string | string[], auto = false) => {
    if (syncing) return;
    setSyncAuto(auto);
    setSyncing(true);
    setSyncStartedAt(Date.now());
    setSyncJob(null);
    try {
      const { jobId } = await syncEmails(accountIds);
      setSyncJobId(jobId);
      // Poll every 1500ms
      while (true) {
        await new Promise(r => setTimeout(r, 1500));
        const job = await getSyncStatus(jobId);
        if (!job) break;
        setSyncJob(job);
        if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
          if (job.status === 'done') {
            const removedTxt = job.emailsRemoved ? `, ${job.emailsRemoved} removidos` : '';
            message.success(`${job.emailsSynced} emails sincronizados${removedTxt}`);
          } else if (job.status === 'cancelled') {
            message.info(`Sync cancelada (${job.emailsSynced} emails processados antes)`);
          } else {
            message.error('Sync falhou');
          }
          if (job.errors && job.errors.length > 0) {
            const reauthOnly = job.errors.every((e) => /Token refresh failed|re-authenticate/i.test(e));
            if (reauthOnly) {
              // Mark the account as broken so auto-sync stops nagging this session
              // Mark the accounts named in the errors so auto-sync stops retrying them this session
              for (const acc of accounts) {
                if (job.errors.some((e) => e.startsWith(`${acc.email}:`))) brokenAccountsRef.current.add(acc.id);
              }
              if (typeof accountIds === 'string') brokenAccountsRef.current.add(accountIds);
              message.warning('Sessao expirou. Re-adiciona a conta Microsoft para continuar.', 6);
            } else {
              Modal.warning({
                title: `${job.errors.length} erro(s) durante sync`,
                content: (
                  <ul style={{ margin: 0, paddingLeft: 20, maxHeight: 300, overflow: 'auto' }}>
                    {job.errors.map((e, i) => (
                      <li key={i} style={{ fontSize: 12, marginBottom: 4 }}>{e}</li>
                    ))}
                  </ul>
                ),
                width: 600,
              });
            }
          }
          break;
        }
      }
      fetchEmails();
      fetchAccounts();
      fetchFolders();
      fetchSuggestions();
    } catch {
      message.error('Erro ao sincronizar emails');
    } finally {
      setSyncing(false);
      setSyncJob(null);
      setSyncJobId(null);
    }
  };

  const handleCancelSync = async () => {
    if (!syncJobId) return;
    try {
      await cancelSyncJob(syncJobId);
      message.info('A cancelar...');
    } catch {
      message.error('Nao foi possivel cancelar');
    }
  };

  const handleFilterChange = (newFilters: Partial<EmailFilters>) => {
    if (['agora', 'agoraTratados', 'tratar', 'inboxes', 'spam', 'account', 'folder', 'topic'].some((k) => k in newFilters)) clearList();
    // Any other view leaves the Assunto
    const leavesTopic = !('topic' in newFilters)
      && ['agora', 'agoraTratados', 'tratar', 'inboxes', 'spam', 'account', 'folder'].some((k) => k in newFilters);
    // Any other view (AGORA, a folder, an account...) leaves "AGORA tratados"
    const leavesAuto = !('agoraTratados' in newFilters)
      && ['agora', 'tratar', 'inboxes', 'spam', 'account', 'folder'].some((k) => k in newFilters);
    setFilters((prev) => ({ ...prev, ...newFilters, ...(leavesAuto ? { agoraTratados: undefined } : {}), ...(leavesTopic ? { topic: undefined } : {}), page: 1 }));
    setSelectedIds([]);
  };

  const openTopic = (id: string) => {
    setTab('mail');
    if (filters.topic === id) { clearList(); fetchEmails(); return; }
    handleFilterChange({ topic: id, agora: undefined, agoraTratados: undefined, tratar: undefined, inboxes: undefined, spam: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
    if (isMobile) setCollapsed(true);
  };
  const putInTopic = async (topicId: string) => {
    if (!topicPick) return;
    const r = await addToTopic(topicId, topicPick);
    message.success(`${r.added} email${r.added !== 1 ? 's' : ''} no tópico${r.joined ? ` · mais ${r.joined} da mesma conversa` : ''}`);
    setSelectedIds([]);
    fetchEmails();
  };
  const takeOutOfTopic = async (topicId: string, emailId: string) => {
    try { await removeFromTopic(topicId, emailId); fetchEmails(); }
    catch { message.error('Erro ao tirar do tópico'); }
  };

  const handleActionComplete = () => {
    setSelectedIds([]);
    fetchEmails();
    fetchSuggestions();
  };

  // Double click: open in the maximised window and mark as read (server + list)
  const handleOpenEmail = (e: Email) => {
    setPreviewEmail(e);
    setPopupOpen(true);
    if (e.isRead) return;
    keepOpenIdRef.current = e.id;
    markEmailRead(e.id)
      .then(() => {
        setEmails((cur) => cur.map((x) => (x.id === e.id ? { ...x, isRead: true } : x)));
        setPreviewEmail((cur) => (cur && cur.id === e.id ? { ...cur, isRead: true } : cur));
        fetchFolders();
      })
      .catch((err) => message.error(err?.response?.data?.error || 'Não ficou marcado como lido'));
  };

  const handleDeleteEmail = async (id: string) => {
    try {
      await deleteEmail(id);
      message.success('Email apagado');
      fetchEmails();
      fetchFolders();
    } catch {
      message.error('Erro ao apagar email');
    }
  };

  // Feature 3: Rule preview
  const handlePreviewRules = async () => {
    setRulePreviewLoading(true);
    try {
      const data = await previewRuleApplication();
      setRulePreviewData(data);
      setRulePreviewOpen(true);
    } catch {
      message.error('Erro ao pré-visualizar regras');
    } finally {
      setRulePreviewLoading(false);
    }
  };

  const handleApplyAllRules = async () => {
    setRulePreviewLoading(true);
    try {
      const result = await applyRules();
      message.success(`${result.applied} email${result.applied !== 1 ? 's' : ''} com prioridade atribuída`);
      setRulePreviewOpen(false);
      setRulePreviewData(null);
      fetchEmails();
      fetchSuggestions();
      fetchRecentApplications();
    } catch {
      message.error('Erro ao aplicar regras');
    } finally {
      setRulePreviewLoading(false);
    }
  };

  // Feature 2: Auto-sync every 30 minutes
  useEffect(() => {
    const autoSync = async () => {
      try {
        await syncEmails();
        fetchEmails();
        fetchAccounts();
        fetchFolders();
        fetchSuggestions();

        // After sync, AUTOMATICALLY apply rules (no popup)
        const result = await applyRules();
        if (result.applied > 0) {
          message.info(`Sincronização: ${result.applied} email${result.applied !== 1 ? 's' : ''} com prioridade atribuída automaticamente`);
          fetchEmails();
          fetchRecentApplications();
        }
      } catch {
        // Silent fail for auto-sync
      }
    };

    syncIntervalRef.current = setInterval(autoSync, 30 * 60 * 1000);

    return () => {
      if (syncIntervalRef.current) {
        clearInterval(syncIntervalRef.current);
      }
    };
  }, [fetchEmails, fetchAccounts, fetchFolders, fetchSuggestions, fetchRecentApplications]);

  const handleApplySuggestions = (
    appliedSuggestions: { emailId: string; category: EmailCategory }[],
  ) => {
    // After applying, refresh
    void appliedSuggestions;
    handleActionComplete();
  };

  // The open email (toolbar, headers, attachments, body): used by the side panel and by the
  // maximised window that a double click opens
  const emailView = previewEmail ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginBottom: 8, paddingBottom: 6, borderBottom: '1px solid #f0f0f0' }}>
                    <Tooltip title="Responder">
                      <Button type="text" size="small" icon={<ReplyIcon />} onClick={() => setComposeMode('reply')} />
                    </Tooltip>
                    <Tooltip title="Responder a todos">
                      <Button type="text" size="small" icon={<ReplyAllIcon />} onClick={() => setComposeMode('replyAll')} />
                    </Tooltip>
                    <Tooltip title="Reencaminhar">
                      <Button type="text" size="small" icon={<ForwardIcon />} onClick={() => setComposeMode('forward')} />
                    </Tooltip>
                    <Tooltip title="Apagar (vai para o Lixo)">
                      <Button
                        type="text" size="small" danger icon={<DeleteOutlined />}
                        onClick={() => handleDeleteEmail(previewEmail.id)}
                      />
                    </Tooltip>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                    <Title level={5} style={{ margin: 0, flex: 1, fontSize: 15, lineHeight: 1.3 }}>
                      {previewEmail.subject || '(sem assunto)'}
                    </Title>
                    <Button type="text" size="small" onClick={() => (popupOpen ? setPopupOpen(false) : setPreviewEmail(null))} style={{ marginLeft: 8 }}>✕</Button>
                  </div>
                  <div style={{ marginBottom: 8, fontSize: 12, color: '#595959', lineHeight: 1.5 }}>
                    <div><strong>De:</strong> {previewEmail.from === 'unknown' ? '(sem remetente — nota/rascunho)' : previewEmail.from}</div>
                    {(() => {
                      const r = recipients?.id === previewEmail.id ? recipients : null;
                      const to = r?.to.length ? r.to.join('; ') : previewEmail.to;
                      const box = { maxHeight: 72, overflowY: 'auto', overflowWrap: 'anywhere' } as const;
                      return (
                        <>
                          {to && <div style={box}><strong>Para:</strong> {to}</div>}
                          {!!r?.cc.length && <div style={box}><strong>Cc:</strong> {r.cc.join('; ')}</div>}
                        </>
                      );
                    })()}
                    <div><strong>Data:</strong> {new Date(previewEmail.receivedAt).toLocaleString('pt-PT')}</div>
                    <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
                      {(previewEmail.topics || []).map((t) => (
                        <TopicTag key={t.id} name={t.name} onClick={() => { setPopupOpen(false); openTopic(t.id); }}
                          onClose={() => takeOutOfTopic(t.id, previewEmail.id)} />
                      ))}
                      <Button type="link" size="small" style={{ padding: 0, height: 20, fontSize: 12 }}
                        onClick={() => setTopicPick([previewEmail.id])}>+ Tópico</Button>
                    </div>
                  </div>
                  {previewEmail.hasAttachments && (
                    <SaveAttachmentsSection key={previewEmail.id} email={previewEmail} />
                  )}
                  <div style={{ borderTop: '1px solid #f0f0f0', paddingTop: 10 }}>
                    <EmailBody emailId={previewEmail.id} fallbackPreview={previewEmail.bodyPreview} onRisk={handleRisk}
                      onRecipients={(id, to, cc) => setRecipients({ id, to, cc })} />
                  </div>
                </>
  ) : null;

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider
        width={280}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        {...(isMobile ? { collapsedWidth: 0, trigger: null } : {})}
        theme="light"
        style={{
          zIndex: isMobile ? 1000 : undefined,
          boxShadow: isMobile && !collapsed ? '4px 0 16px rgba(0,0,0,0.2)' : undefined,
          borderRight: '1px solid #f0f0f0',
          overflow: 'auto',
          height: '100vh',
          position: 'fixed',
          left: 0,
          top: 0,
          bottom: 0,
        }}
      >
        <div
          style={{
            padding: collapsed ? '16px 8px' : '16px',
            textAlign: 'center',
            borderBottom: '1px solid #f0f0f0',
          }}
        >
          <Title level={4} style={{ margin: 0, color: '#1677ff' }}>
            {collapsed ? 'A' : 'Assistente'}
          </Title>
        </div>
        {!collapsed && (
          <AccountList
            accounts={accounts}
            foldersByAccount={foldersByAccount}
            selectedAccountId={filters.account}
            selectedFolder={filters.folder}
            onSelectAccount={(accountId) =>
              handleFilterChange({ account: accountId, inboxes: undefined, spam: undefined, agora: undefined, tratar: undefined })
            }
            onSelectFolder={(folder) =>
              { handleFilterChange({ folder, inboxes: undefined, spam: undefined, agora: undefined, tratar: undefined }); if (isMobile) setCollapsed(true); }
            }
            onAccountUpdated={fetchAccounts}
            onSyncAccount={handleSync}
          />
        )}
        {!collapsed && (
          <TopicsPanel
            topics={topics}
            selectedId={tab === 'mail' ? filters.topic : undefined}
            onSelect={openTopic}
            onChanged={() => { refreshTopics(); if (filters.topic) fetchEmails(); }}
          />
        )}
      </Sider>

      <Layout style={{ marginLeft: isMobile ? 0 : collapsed ? 80 : 280, transition: 'all 0.2s', minWidth: 0 }}>
        <Header
          style={{
            background: '#fff',
            padding: isMobile ? '0 8px' : '0 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            ...(isMobile ? { overflowX: 'auto' as const, gap: 8 } : {}),
            borderBottom: '1px solid #f0f0f0',
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          <Space size={0}>
            {isMobile && (
              <Button type="text" icon={<MenuOutlined />} title="Contas e pastas" onClick={() => setCollapsed((c) => !c)} />
            )}
            <Tooltip title="Por ler e ainda sem prioridade, na caixa de entrada de todas as caixas">
              <Button
                type={tab === 'mail' && filters.agora ? 'primary' : 'text'}
                icon={<InboxOutlined />}
                style={{ fontWeight: 600 }}
                onClick={() => {
                  const on = tab === 'mail' && filters.agora;
                  setTab('mail');
                  if (on) { clearList(); fetchEmails(); return; }
                  handleFilterChange({ agora: true, tratar: undefined, inboxes: undefined, spam: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
                }}
              >
                AGORA{badge(counts?.agora)}
              </Button>
            </Tooltip>
            <Tooltip title="Emails que as regras tiraram sozinhas do AGORA; aqui podes reverter">
              <Button
                type={tab === 'mail' && filters.agoraTratados ? 'primary' : 'text'}
                style={{ fontWeight: 600 }}
                onClick={() => {
                  const on = tab === 'mail' && filters.agoraTratados;
                  setTab('mail');
                  if (on) { clearList(); fetchEmails(); return; }
                  handleFilterChange({ agoraTratados: true, agora: undefined, tratar: undefined, inboxes: undefined, spam: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
                }}
              >
                AGORA tratados{badge(counts?.agoraTratados)}
              </Button>
            </Tooltip>
            <Tooltip title="Já com prioridade, na caixa de entrada de todas as caixas">
              <Button
                type={tab === 'mail' && filters.tratar ? 'primary' : 'text'}
                style={{ fontWeight: 600 }}
                onClick={() => {
                  const on = tab === 'mail' && filters.tratar;
                  setTab('mail');
                  if (on) { clearList(); fetchEmails(); return; }
                  handleFilterChange({ tratar: true, agora: undefined, inboxes: undefined, spam: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
                }}
              >
                TRATAR{badge(counts?.tratar)}
              </Button>
            </Tooltip>
            <Tooltip title="Tudo o que ainda não tem prioridade, na caixa de entrada de todas as caixas">
              <Button
                type={tab === 'mail' && filters.inboxes ? 'primary' : 'text'}
                icon={<ClockCircleOutlined />}
                style={{ fontWeight: 600 }}
                onClick={() => {
                  const on = tab === 'mail' && filters.inboxes;
                  setTab('mail');
                  if (on) { clearList(); fetchEmails(); return; } // clicking again keeps the view and reloads it
                  handleFilterChange({ inboxes: true, spam: undefined, agora: undefined, tratar: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
                }}
              >
                INBOXES{badge(counts?.inboxes)}
              </Button>
            </Tooltip>
            <Button
              type={tab === 'mail' && !filters.inboxes && !filters.spam && !filters.agora && !filters.tratar && !filters.agoraTratados && !filters.topic ? 'primary' : 'text'}
              onClick={() => { setTab('mail'); if (filters.inboxes || filters.spam || filters.agora || filters.tratar || filters.agoraTratados || filters.topic) handleFilterChange({ inboxes: undefined, spam: undefined, agora: undefined, tratar: undefined, agoraTratados: undefined, topic: undefined }); }}
              style={{ fontWeight: 600 }}
            >
              Emails
            </Button>
            <Tooltip title="Tudo o que está no Lixo eletrónico de todas as caixas">
              <Button
                type={tab === 'mail' && filters.spam ? 'primary' : 'text'}
                icon={<StopOutlined />}
                style={{ fontWeight: 600 }}
                onClick={() => {
                  const on = tab === 'mail' && filters.spam;
                  setTab('mail');
                  if (on) { clearList(); fetchEmails(); return; } // clicking again keeps the view and reloads it
                  handleFilterChange({ spam: true, inboxes: undefined, agora: undefined, tratar: undefined, account: undefined, folder: undefined, category: undefined, search: undefined });
                }}
              >
                SPAM{badge(counts?.spam)}
              </Button>
            </Tooltip>
            <Button
              type={tab === 'archive' ? 'primary' : 'text'}
              onClick={() => setTab('archive')}
              style={{ fontWeight: 600 }}
            >
              OneDrive
            </Button>
          </Space>
          <Space>
            {isJunkFolder && (
              <Button
                type="primary"
                danger
                icon={<ThunderboltOutlined />}
                onClick={() => setTriageOpen(true)}
              >
                Triar Lixo
              </Button>
            )}
            <Button
              icon={<FilterOutlined />}
              onClick={handlePreviewRules}
              loading={rulePreviewLoading}
            >
              Aplicar Regras
            </Button>
            <Button
              icon={<AppstoreOutlined />}
              onClick={() => setActionsOpen(true)}
            >
              Ações
            </Button>
            <Button
              icon={<TagsOutlined />}
              onClick={() => setCategoriesOpen(true)}
            >
              Prioridades
            </Button>
            <Button
              icon={<SettingOutlined />}
              onClick={() => setRulesOpen(true)}
            >
              Regras
            </Button>
            <Button
              icon={<KeyOutlined />}
              onClick={() => setConfigOpen(true)}
            >
              Configurações
            </Button>
            <Button
              type="primary"
              icon={<SyncOutlined spin={syncing} />}
              onClick={() => handleSync()}
              loading={syncing}
              disabled={syncing}
            >
              Sincronizar
            </Button>
            <Button
              icon={<LogoutOutlined />}
              title="Terminar sessão"
              onClick={async () => {
                try { await logout(); } catch { /* ignore */ }
                window.location.href = '/';
              }}
            >
              Sair
            </Button>
          </Space>
        </Header>

        <Content
          style={{ padding: tab === 'archive' ? 0 : isMobile ? 8 : '16px 24px', background: '#f5f5f5' }}
          onClick={() => { if (isMobile && !collapsed) setCollapsed(true); }}
        >
          {tab === 'archive' ? <Archive /> : (
          <>

          <RecentApplicationsBanner
            applications={recentApplications}
            onRefresh={() => {
              fetchRecentApplications();
              fetchEmails();
            }}
            onOpenEmail={(id) => {
              getEmailById(id)
                .then(handleOpenEmail)
                .catch(() => message.error('Este email já não existe (foi apagado ou movido)'));
            }}
          />
          <SuggestionBanner
            suggestions={suggestions}
            emails={emails}
            onApply={handleApplySuggestions}
          />

          {filters.topic && (() => {
            const t = topics.find((x) => x.id === filters.topic);
            return (
              <div style={{ marginBottom: 12, padding: '8px 14px', background: '#f9f0ff', border: '1px solid #d3adf7', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <TagsOutlined style={{ color: '#722ed1' }} />
                <strong>Tópico: {t?.name || '…'}</strong>
                <span style={{ color: '#8c8c8c' }}>{total} email{total !== 1 ? 's' : ''}, de todas as caixas e pastas{t?.archived ? ' · arquivado' : ''}</span>
              </div>
            );
          })()}
          <TopicPickerModal
            open={!!topicPick}
            topics={topics}
            count={topicPick?.length || 0}
            onClose={() => setTopicPick(null)}
            onPick={putInTopic}
          />

          {selectedIds.length > 0 && (
            <EmailActions
              selectedIds={selectedIds}
              onActionComplete={handleActionComplete}
              onTopic={() => setTopicPick(selectedIds)}
            />
          )}

          <div style={{ display: 'flex', gap: 16 }}>
            <div style={{ flex: 2, minWidth: 0, display: isMobile && previewEmail ? 'none' : undefined }}>
              <Spin spinning={loading}>
                <EmailList
                  emails={emails}
                  accounts={accounts}
                  folders={allFolders}
                  suggestions={suggestions}
                  total={total}
                  filters={filters}
                  selectedIds={selectedIds}
                  onSelectionChange={setSelectedIds}
                  onFilterChange={handleFilterChange}
                  onDelete={handleDeleteEmail}
                  onSelectEmail={setPreviewEmail}
                  onOpenEmail={handleOpenEmail}
                  selectedEmailId={previewEmail?.id || null}
                  onRefresh={fetchEmails}
                  onCategoryLocal={handleCategoryLocal}
                  onOpenTopic={openTopic}
                  onManageCategories={() => setCategoriesOpen(true)}
                  foldersByAccount={foldersByAccount}
                  compact={isMobile}
                  loading={loading}
                  onMoved={() => {
                    fetchEmails();
                    fetchFolders();
                  }}
                />
              </Spin>
            </div>
            <div style={{
              display: isMobile && !previewEmail ? 'none' : undefined,
              flex: 1,
              minWidth: isMobile ? 0 : 320,
              background: '#fff',
              borderRadius: 8,
              padding: previewEmail ? 14 : 16,
              border: '1px solid #f0f0f0',
              overflow: 'auto',
              maxHeight: isMobile ? 'calc(100vh - 80px)' : 'calc(100vh - 140px)',
              position: 'sticky',
              top: 80,
            }}>
              {emailView || (
                <div style={{ textAlign: 'center', color: '#bfbfbf', paddingTop: 80, fontSize: 13 }}>
                  Selecciona um email para pre-visualizar
                </div>
              )}
            </div>
          </div>
          </>
          )}
        </Content>
      </Layout>

      <Modal
        open={popupOpen && !!previewEmail}
        onCancel={() => setPopupOpen(false)}
        footer={null}
        closable={false}
        width="100vw"
        style={{ top: 0, maxWidth: '100vw', margin: 0, paddingBottom: 0 }}
        styles={{ body: { height: 'calc(100vh - 40px)', overflow: 'auto' } }}
      >
        {popupOpen && emailView}
      </Modal>

      <RulesPanel open={rulesOpen} onClose={() => setRulesOpen(false)} accounts={accounts} foldersByAccount={foldersByAccount} />
      <EmailActionsPanel
        open={actionsOpen}
        onClose={() => setActionsOpen(false)}
        accounts={accounts}
      />
      <ConfigPanel open={configOpen} onClose={() => setConfigOpen(false)} onAccountUpdated={fetchAccounts} />
      <CategoriesPanel
        open={categoriesOpen}
        onClose={() => setCategoriesOpen(false)}
        onChanged={fetchEmails}
      />
      <TriagePanel
        open={triageOpen}
        accounts={accounts}
        onClose={() => setTriageOpen(false)}
        emails={emails}
        onComplete={() => {
          handleActionComplete();
          fetchFolders();
        }}
      />
      <RulePreviewModal
        open={rulePreviewOpen}
        data={rulePreviewData}
        loading={rulePreviewLoading}
        onApply={handleApplyAllRules}
        onCancel={() => {
          setRulePreviewOpen(false);
          setRulePreviewData(null);
        }}
      />

      <ComposeModal
        email={composeMode ? previewEmail : null}
        mode={composeMode}
        onClose={() => setComposeMode(null)}
        onSent={() => setComposeMode(null)}
      />

      {syncing && (() => {
        const elapsedSec = Math.round((Date.now() - syncStartedAt) / 1000);
        const elapsedStr = elapsedSec < 60 ? `${elapsedSec}s` : `${Math.floor(elapsedSec / 60)}m${String(elapsedSec % 60).padStart(2, '0')}s`;
        const pct = syncJob && syncJob.foldersTotal > 0
          ? Math.min(100, Math.round((syncJob.foldersDone / syncJob.foldersTotal) * 100))
          : 0;
        const accountLine = syncJob?.accountsTotal
          ? `${syncJob.accountsDone} de ${syncJob.accountsTotal} contas concluídas${syncJob.currentAccount ? ` — em curso: ${syncJob.currentAccount}` : ''}`
          : (syncJob?.currentFolder || syncJob?.phase || 'A iniciar...');
        const folderLine = syncJob?.currentFolder || '';
        return (
          <SyncProgress
            jobId={syncJobId}
            title={syncAuto ? 'Sincronização automática' : 'A sincronizar emails'}
            accountLine={accountLine}
            folderLine={folderLine}
            pct={pct}
            progressText={`${syncJob?.foldersDone || 0}/${syncJob?.foldersTotal || 0}`}
            footerLeft={`${syncJob?.emailsSynced || 0} novos/alterados${syncJob?.emailsRemoved ? ` · ${syncJob.emailsRemoved} removidos` : ''}`}
            elapsed={elapsedStr}
            onCancel={handleCancelSync}
            accounts={syncJob?.accountsProgress}
          />
        );
      })()}
    </Layout>
  );
}

export default App;
