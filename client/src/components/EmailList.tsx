import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Table, Tag, Input, Select, Space, Button, Modal, TreeSelect, Tooltip, Popconfirm, message } from 'antd';
import {
  LoginOutlined, LinkOutlined,
  SearchOutlined,
  DeleteOutlined,
  ThunderboltOutlined,
  PlusOutlined,
  EditOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  RobotOutlined,
  WarningFilled,
  EyeOutlined,
} from '@ant-design/icons';
import ClaudeModal from './ClaudeModal';
import { matchEmailAction, updateCategory, applyArchiveRulesToEmail, moveEmailToFolder, forgetRecentFolder, revertApplication, acknowledgeAutoApplications, markEmailRead } from '../api';
import DefineActionModal from './DefineActionModal';
import { useSenderLogins, findSenderLogin, openLogin, SenderLoginModal } from '../senderLogins';
import type { EmailAction } from '../types';
import type { ColumnsType } from 'antd/es/table';
import { EmailCategory } from '../types';
import { useCategories, categoryName, ColoredTag } from '../categories';
import { TopicTag } from '../topics';
import type {
  Email,
  EmailAccount,
  EmailFolder,
  FoldersByAccount,
  Suggestion,
  EmailFilters,
} from '../types';

interface EmailListProps {
  emails: Email[];
  accounts: EmailAccount[];
  folders: EmailFolder[];
  suggestions: Suggestion[];
  total: number;
  filters: EmailFilters;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onFilterChange: (filters: Partial<EmailFilters>) => void;
  onDelete?: (id: string) => void;
  onSelectEmail?: (email: Email | null) => void;
  onOpenEmail?: (email: Email) => void; // double click
  selectedEmailId?: string | null;
  onRefresh?: () => void;
  onCategoryLocal?: (id: string, cat: EmailCategory) => void;
  onManageCategories?: () => void;
  onOpenTopic?: (topicId: string) => void;
  foldersByAccount?: FoldersByAccount;
  onMoved?: () => void;
  /** Phone: only sender, subject and date, no sideways scroll */
  compact?: boolean;
  loading?: boolean;
}

function EmailList({
  emails,
  accounts,
  folders,
  suggestions,
  total,
  filters,
  selectedIds,
  onSelectionChange,
  onFilterChange,
  onDelete,
  onSelectEmail,
  onOpenEmail,
  selectedEmailId,
  onRefresh,
  onCategoryLocal,
  onManageCategories,
  onOpenTopic,
  foldersByAccount,
  onMoved,
  compact,
  loading,
}: EmailListProps) {
  const categories = useCategories();
  const suggestionMap = new Map(
    suggestions.map((s) => [s.emailId, s]),
  );

  const handleCategoryChange = async (id: string, cat: EmailCategory) => {
    onCategoryLocal?.(id, cat); // the list changes at once; the reload below confirms it
    try {
      await updateCategory(id, cat);
    } catch {
      message.error('Erro ao mudar prioridade');
    }
    onRefresh?.();
  };

  const [ctxMenu, setCtxMenu] = useState<{ email: Email; x: number; y: number } | null>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  // Keep the context menu inside the window (it grows after the action lookup loads):
  // near the bottom/right edge it opens upwards/leftwards, like a native menu.
  useLayoutEffect(() => {
    const el = ctxRef.current;
    if (!ctxMenu || !el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    const top = ctxMenu.y + h + 8 > window.innerHeight ? Math.max(8, ctxMenu.y - h) : ctxMenu.y;
    const left = ctxMenu.x + w + 8 > window.innerWidth ? Math.max(8, ctxMenu.x - w) : ctxMenu.x;
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
  });
  const [matchedAction, setMatchedAction] = useState<EmailAction | null>(null);
  const [matchLoading, setMatchLoading] = useState(false);
  const [defineModalEmail, setDefineModalEmail] = useState<Email | null>(null);
  const [editingAction, setEditingAction] = useState<EmailAction | null>(null);
  const [moveEmail, setMoveEmail] = useState<Email | null>(null);
  const senderLogins = useSenderLogins();
  const [claudeEmail, setClaudeEmail] = useState<Email | null>(null); // email open in "Enviar para Claude"
  const [loginFrom, setLoginFrom] = useState<string | null>(null); // sender being associated to a login site
  const [moving, setMoving] = useState(false);
  // Whole folder in one scrollable (virtualised) list, sized to the window
  const [tableHeight, setTableHeight] = useState(() => Math.max(300, window.innerHeight - 260));
  useEffect(() => {
    const onResize = () => setTableHeight(Math.max(300, window.innerHeight - 260));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [moveTarget, setMoveTarget] = useState<string | undefined>(undefined);

  // Folder tree of every mailbox: the email can go to any folder of this or another account
  const SEP = '';
  const moveTree = (() => {
    if (!moveEmail) return [];
    const ordered = [...accounts].sort((x, y) => (x.id === moveEmail.accountId ? -1 : y.id === moveEmail.accountId ? 1 : 0));
    return ordered
      .filter((acc) => (foldersByAccount?.[acc.id] || []).length > 0)
      .map((acc) => {
        const folders = foldersByAccount?.[acc.id] || [];
        const ids = new Set(folders.map((f) => f.id));
        const node = (f: (typeof folders)[number]): any => ({
          value: `${acc.id}${SEP}${f.id}`,
          title: f.label,
          search: `${acc.email} ${f.path || f.label}`,
          disabled: acc.id === moveEmail.accountId && f.id === moveEmail.folder,
          children: folders
            .filter((c) => c.parentId === f.id)
            .sort((x, y) => x.label.localeCompare(y.label, 'pt'))
            .map(node),
        });
        return {
          value: `acc${SEP}${acc.id}`,
          title: <strong>{acc.email}</strong>,
          search: acc.email,
          selectable: false,
          children: folders
            .filter((f) => !f.parentId || !ids.has(f.parentId))
            .sort((x, y) => x.label.localeCompare(y.label, 'pt'))
            .map(node),
        };
      });
  })();

  // The 30 folders most recently used as destination, newest first (kept in the database)
  // Folders taken out of the list: value -> the date they had then (using one again brings it back)
  const [forgotten, setForgotten] = useState<Record<string, string>>({});
  const forgetRecent = async (accountId: string, folderId: string, at: string) => {
    const value = `${accountId}${SEP}${folderId}`;
    setForgotten((m) => ({ ...m, [value]: at }));
    try {
      await forgetRecentFolder(accountId, folderId);
    } catch {
      setForgotten((m) => { const n = { ...m }; delete n[value]; return n; });
      message.error('Erro ao retirar a pasta da lista');
    }
  };
  const recentFolders = !moveEmail ? [] : accounts
    .flatMap((acc) => (foldersByAccount?.[acc.id] || [])
      .filter((f) => f.lastMovedToAt && forgotten[`${acc.id}${SEP}${f.id}`] !== f.lastMovedToAt)
      .map((f) => ({ acc, f })))
    .sort((x, y) => (y.f.lastMovedToAt! > x.f.lastMovedToAt! ? 1 : -1))
    .slice(0, 30);

  const handleMove = async (value: string) => {
    if (!moveEmail) return;
    const [accountId, folderId] = value.split(SEP);
    if (!folderId || accountId === 'acc') return;
    setMoving(true);
    try {
      const r = await moveEmailToFolder(moveEmail.id, folderId, accountId);
      if (r.warning) message.warning(r.warning, 8);
      else message.success(`Movido para "${r.folder}"`);
      setMoveEmail(null);
      onMoved?.();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao mover email', 8);
    } finally {
      setMoving(false);
    }
  };

  useEffect(() => {
    if (!ctxMenu) {
      setMatchedAction(null);
      return;
    }
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(null); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);

    // Fetch matching action
    setMatchLoading(true);
    matchEmailAction(ctxMenu.email.id)
      .then((res) => setMatchedAction(res.action))
      .catch(() => setMatchedAction(null))
      .finally(() => setMatchLoading(false));

    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  const handleRunAction = () => {
    if (!matchedAction) return;
    setCtxMenu(null);
    if (matchedAction.actionType === 'OPEN_URL') {
      window.open(matchedAction.actionValue, '_blank', 'noopener,noreferrer');
    } else {
      message.warning('Tipo de ação desconhecido');
    }
  };

  const handleDefineAction = () => {
    if (!ctxMenu) return;
    setDefineModalEmail(ctxMenu.email);
    setCtxMenu(null);
  };

  const handleEditAction = () => {
    if (!matchedAction) return;
    setEditingAction(matchedAction);
    setCtxMenu(null);
  };

  const folderRowColors: Record<string, string> = {
    junkemail: '#fff1f0',
    sentitems: '#f6ffed',
    drafts: '#fffbe6',
    deleteditems: '#f5f5f5',
  };

  const getRowStyle = (record: Email): React.CSSProperties => {
    const suggestion = suggestionMap.get(record.id);
    if (suggestion) {
      if (suggestion.suggestedCategory === EmailCategory.DELETE) {
        return { background: '#fff1f0' };
      }
      if (suggestion.suggestedCategory === EmailCategory.TODO) {
        return { background: '#e6f4ff' };
      }
      if (suggestion.suggestedCategory === EmailCategory.SAVE_ONEDRIVE) {
        return { background: '#f6ffed' };
      }
    }
    // Folder-based coloring
    const folderBg = folderRowColors[record.folder];
    if (folderBg) {
      return { background: folderBg, ...(record.isRead ? {} : { fontWeight: 600 }) };
    }
    if (!record.isRead) {
      return { fontWeight: 600 };
    }
    return {};
  };

  const actionsColumn = {
    title: '',
    key: 'actions',
    width: 36,
    render: (_: unknown, record: Email) => (
      <Button
        type="text"
        size="small"
        icon={<DeleteOutlined />}
        danger
        style={{ opacity: 0.4 }}
        onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
        onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.4'; }}
        onClick={(e) => { e.stopPropagation(); onDelete?.(record.id); }}
      />
    ),
  };

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  // The folder being shown (if any), for the "name — N emails, M por ler" header
  const openFolder = filters.folder && !filters.inboxes && !filters.spam && !filters.agora && !filters.tratar
    ? (filters.account
        ? (foldersByAccount?.[filters.account] || []).find((f) => f.id === filters.folder)
        : Object.values(foldersByAccount || {}).flat().find((f) => f.id === filters.folder)) || null
    : null;
  const allColumns: ColumnsType<Email> = [
    // AGORA mixes every mailbox, so each row says which one it belongs to
    ...(filters.inboxes || filters.spam || filters.agora || filters.tratar || filters.agoraTratados ? [{
      title: 'Caixa',
      key: 'account',
      width: 96,
      ellipsis: true,
      render: (_: unknown, record: Email) => {
        const acc = accountById.get(record.accountId);
        const name = acc?.displayName || acc?.email || record.account?.email || '';
        return (
          <span title={acc?.email || name} style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
            {acc?.color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: acc.color, flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          </span>
        );
      },
    }] as ColumnsType<Email> : []),
    {
      title: 'De',
      dataIndex: 'from',
      key: 'from',
      width: 165,
      ellipsis: true,
      sorter: true,
      sortOrder: filters.sortField === 'from' ? filters.sortOrder : undefined,
      render: (_: unknown, record: Email) => {
        // No sender at all: a note or draft the user wrote and filed, never sent
        if (record.from === 'unknown') {
          return <span style={{ fontSize: 12, color: '#8c8c8c', fontStyle: 'italic' }}>(sem remetente — nota/rascunho)</span>;
        }
        // Parse "Name <email>" format
        const match = record.from?.match(/^(.+?)\s*<(.+)>$/);
        if (match) {
          return (
            <div style={{ lineHeight: 1.3 }}>
              <div style={{ fontWeight: record.isRead ? 400 : 700, color: record.isRead ? '#737373' : '#000', fontSize: 13 }}>
                {match[1]}
              </div>
              <div style={{ fontSize: 11, color: '#8c8c8c' }}>
                {match[2]}
              </div>
            </div>
          );
        }
        return (
          <span style={{ fontWeight: record.isRead ? 400 : 700, color: record.isRead ? '#737373' : '#000' }}>
            {record.from}
          </span>
        );
      },
    },
    {
      title: 'Assunto',
      dataIndex: 'subject',
      key: 'subject',
      ellipsis: true,
      render: (subject: string, record: Email) => {
        const suggestion = suggestionMap.get(record.id);
        return (
          <Space>
            {(record.riskLevel === 'HIGH' || record.riskLevel === 'MEDIUM') && (
              <Tooltip title={
                <div>
                  <div style={{ fontWeight: 600 }}>{record.riskLevel === 'HIGH' ? 'Parece fraude' : 'Atenção aos links'}</div>
                  {(record.riskReasons || []).map((r, i) => <div key={i}>• {r}</div>)}
                </div>
              }>
                <WarningFilled style={{ color: record.riskLevel === 'HIGH' ? '#ff4d4f' : '#faad14' }} />
              </Tooltip>
            )}
            <span style={{ fontWeight: record.isRead ? 400 : 700, color: record.isRead ? '#737373' : '#000' }}>
              {subject || '(sem assunto)'}
            </span>
            {(record.topics || []).map((t) => (
              <TopicTag key={t.id} name={t.name} onClick={onOpenTopic ? () => onOpenTopic(t.id) : undefined} />
            ))}
            {suggestion && (
              <Tag color="orange" style={{ fontSize: 11 }}>
                Sugestao: {categoryName(categories, suggestion.suggestedCategory)}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: 'Prioridade',
      dataIndex: 'category',
      key: 'category',
      width: 150,
      sorter: true,
      sortDirections: ['ascend', 'descend', 'ascend'] as const, // every click swaps ASC/DESC
      sortOrder: filters.sortField === 'category' ? filters.sortOrder
        : filters.tratar && !filters.sortField ? 'ascend' as const : undefined,
      filters: categories.map((cat) => ({ value: cat.key, text: <ColoredTag name={cat.name} color={cat.color} /> })),
      filterMultiple: false,
      filteredValue: filters.category ? [filters.category] : null,
      render: (category: EmailCategory, record: Email) => (
        <Select
          size="small"
          variant="borderless"
          value={category}
          style={{ width: '100%' }}
          popupMatchSelectWidth={false}
          listHeight={520}
          virtual={false}
          onClick={(e) => e.stopPropagation()}
          onChange={(val) => handleCategoryChange(record.id, val as EmailCategory)}
          options={categories.map((cat) => ({
            value: cat.key,
            label: <ColoredTag name={cat.name} color={cat.color} />,
          }))}
          dropdownRender={(menu) => (
            <>
              {menu}
              {category !== 'UNCATEGORIZED' && (
                <div
                  style={{ borderTop: '1px solid #f0f0f0', marginTop: 4, padding: '6px 12px', fontSize: 12, color: '#cf1322', cursor: 'pointer' }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { handleCategoryChange(record.id, 'UNCATEGORIZED' as EmailCategory); (document.activeElement as HTMLElement | null)?.blur(); }}
                >
                  ✕ Limpar prioridade
                </div>
              )}
              {onManageCategories && (
                <div
                  style={{ borderTop: '1px solid #f0f0f0', marginTop: 4, padding: '6px 12px', fontSize: 12, color: '#1677ff', cursor: 'pointer' }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onManageCategories()}
                >
                  Gerir prioridades...
                </div>
              )}
            </>
          )}
        />
      ),
    },
    {
      title: 'Data',
      dataIndex: 'receivedAt',
      key: 'receivedAt',
      width: 128,
      sorter: true,
      sortOrder: filters.sortField === 'receivedAt' ? filters.sortOrder : undefined,
      defaultSortOrder: !filters.sortField && !filters.tratar ? 'descend' as const : undefined,
      render: (date: string) => {
        const d = new Date(date);
        const now = new Date();
        // Always the date AND the time; the year only when it is not the current one
        const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
        const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
        const wd = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][d.getDay()];
        const day = diffDays === 0 ? 'Hoje' : diffDays === 1 ? 'Ontem'
          : `${wd} ${d.toLocaleDateString('pt-PT', d.getFullYear() === now.getFullYear()
            ? { day: '2-digit', month: '2-digit' }
            : { day: '2-digit', month: '2-digit', year: '2-digit' })}`;
        const time = d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
        return (
          <span style={{ fontSize: 11, color: '#595959', whiteSpace: 'nowrap' }} title={d.toLocaleString('pt-PT')}>
            {day} {time}
          </span>
        );
      },
    },
    ...(filters.agoraTratados ? [{
      title: 'Tratado por',
      key: 'autoRule',
      width: 230,
      render: (_: unknown, record: Email) => {
        const a = record.autoRule;
        if (!a) return null;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 11, color: '#595959', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={`${a.rule}${a.markedRead ? ' · marcado como lido' : ''}`}>
              {a.rule}{a.markedRead ? ' · lido' : ''}
            </span>
            <Button
              size="small"
              onClick={async (e) => {
                e.stopPropagation();
                try {
                  const r = await revertApplication(a.applicationId);
                  if (r.moveFailed) message.warning('A caixa de correio não aceitou voltar a mover o email para a caixa de entrada');
                  else if (r.unreadFailed) message.warning('Voltou ao AGORA, mas a caixa de correio não aceitou marcar como não lido');
                  else message.success('Voltou ao AGORA');
                } catch { message.error('Erro ao reverter'); }
                onRefresh?.();
              }}
            >
              Reverter
            </Button>
          </div>
        );
      },
    }] as ColumnsType<Email> : []),
    actionsColumn,
  ];
  const columns: ColumnsType<Email> = !compact ? allColumns : allColumns
    .filter((c) => ['from', 'subject', 'receivedAt', 'autoRule'].includes(c.key as string))
    .map((c) => (c.key === 'from' ? { ...c, width: 100 } : c.key === 'receivedAt' ? { ...c, width: 92 } : c));

  const categoryOptions = categories.map((cat) => ({
    value: cat.key,
    label: cat.name,
  }));

  const folderOptions = useMemo(() => folders.map((f) => ({
    value: f.id,
    label: `${f.label} (${f.count})`,
  })), [folders]);

  const accountOptions = accounts.map((a) => ({
    value: a.id,
    label: a.email,
  }));

  return (
    <div>
      <div
        style={{
          background: '#fff',
          padding: '12px 16px',
          borderRadius: '8px 8px 0 0',
          display: 'flex',
          gap: 12,
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <Input
          placeholder="Pesquisar emails..."
          prefix={<SearchOutlined />}
          allowClear
          style={{ maxWidth: 300 }}
          onChange={(e) =>
            onFilterChange({ search: e.target.value || undefined })
          }
          value={filters.search}
        />
        {!compact && (<>
        <Select
          placeholder="Conta"
          allowClear
          style={{ minWidth: 200 }}
          options={accountOptions}
          value={filters.account}
          onChange={(val) => onFilterChange({ account: val })}
        />
        <Select
          placeholder="Pasta"
          allowClear
          style={{ minWidth: 160 }}
          options={folderOptions}
          value={filters.folder}
          onChange={(val) => onFilterChange({ folder: val })}
        />
        <Select
          placeholder="Prioridade"
          allowClear
          style={{ minWidth: 160 }}
          options={categoryOptions}
          value={filters.category}
          onChange={(val) => onFilterChange({ category: val })}
        />
        </>)}
        {(() => {
          // View indicator: name of the view + coloured balls with the totals
          const name = openFolder ? openFolder.label
            : filters.agoraTratados ? 'AGORA tratados' : filters.inboxes ? 'INBOXES' : filters.agora ? 'AGORA' : filters.tratar ? 'TRATAR' : filters.spam ? 'SPAM'
            : filters.account ? (accountById.get(filters.account)?.email || 'Conta') : 'Todas as caixas';
          const count = openFolder ? openFolder.count : total;
          const unread = openFolder ? (openFolder.unreadCount || 0)
            : emails.length >= total ? emails.filter((e) => !e.isRead).length : null;
          const ball = (n: number, bg: string, tip: string) => (
            <Tooltip title={tip}>
              <span style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 26, height: 26,
                padding: '0 7px', borderRadius: 13, background: bg, color: '#fff', fontWeight: 700, fontSize: 13,
              }}>{n}</span>
            </Tooltip>
          );
          return (
            <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', fontSize: 14 }}>
              <strong style={{ color: '#262626' }}>{name}</strong>
              {ball(count, '#8c8c8c', `${count} email${count !== 1 ? 's' : ''} nesta vista`)}
              {unread !== null && ball(unread, unread ? '#1677ff' : '#d9d9d9', `${unread} por ler`)}
              {openFolder && (filters.search || filters.category) && (
                <span style={{ color: '#8c8c8c', fontSize: 12 }}>{total} com este filtro</span>
              )}
              {filters.agoraTratados && total > 0 && (
                <Popconfirm
                  title="Tirar todos desta lista?"
                  description="Ficam tratados como estão; só deixam de aparecer aqui."
                  okText="Limpar"
                  cancelText="Cancelar"
                  onConfirm={async () => {
                    try { await acknowledgeAutoApplications(); } catch { message.error('Erro ao limpar a lista'); }
                    onRefresh?.();
                  }}
                >
                  <Button size="small">Limpar lista</Button>
                </Popconfirm>
              )}
            </span>
          );
        })()}
      </div>

      <Table
        dataSource={emails}
        columns={columns}
        rowKey="id"
        size="small"
        rowSelection={compact ? undefined : {
          columnWidth: 36,
          selectedRowKeys: selectedIds,
          onChange: (keys) => onSelectionChange(keys as string[]),
        }}
        onRow={(record) => ({
          style: {
            ...getRowStyle(record),
            cursor: 'pointer',
            ...(selectedEmailId === record.id ? { background: '#e6f4ff' } : {}),
          },
          onClick: (e) => {
            // Don't trigger on checkbox, button or select clicks
            const target = e.target as HTMLElement;
            if (target.closest('.ant-checkbox-wrapper') || target.closest('.ant-btn') || target.closest('.ant-select')) return;
            onSelectEmail?.(record);
          },
          onDoubleClick: (e) => {
            const target = e.target as HTMLElement;
            if (target.closest('.ant-checkbox-wrapper') || target.closest('.ant-btn') || target.closest('.ant-select')) return;
            onOpenEmail?.(record);
          },
          onContextMenu: (e) => {
            e.preventDefault();
            setCtxMenu({ email: record, x: e.clientX, y: e.clientY });
          },
        })}
        onChange={(_pagination, tableFilters, sorter, extra) => {
          if (extra.action === 'filter') {
            onFilterChange({ category: (tableFilters.category?.[0] as EmailCategory | undefined) || undefined });
            return;
          }
          // A third click on a column takes its sort away: antd then sends no column at all
          if (!Array.isArray(sorter)) {
            onFilterChange({
              sortField: sorter.order && sorter.columnKey ? (sorter.columnKey as string) : undefined,
              sortOrder: sorter.order && sorter.columnKey ? sorter.order : undefined,
            });
          }
        }}
        pagination={false}
        virtual
        // Fixed columns add up to ~570 px; x keeps at least ~300 px for the subject
        // (below that the table scrolls sideways instead of crushing it)
        scroll={compact ? { y: tableHeight } : { y: tableHeight, x: 870 }}
        style={{
          background: '#fff',
          borderRadius: '0 0 8px 8px',
        }}
        locale={{
          emptyText: loading ? ' ' : 'Nenhum email encontrado',
          selectionAll: 'Selecionar todos',
        }}
      />

      {ctxMenu && (
        <div
          ref={ctxRef}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'fixed',
            top: ctxMenu.y,
            left: ctxMenu.x,
            maxHeight: 'calc(100vh - 16px)',
            overflowY: 'auto',
            background: '#fff',
            borderRadius: 8,
            boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
            padding: 8,
            zIndex: 2000,
            minWidth: 260,
            border: '1px solid #f0f0f0',
          }}
        >
          {matchLoading ? (
            <div style={{ padding: '8px 12px', fontSize: 12, color: '#8c8c8c' }}>A procurar ação...</div>
          ) : matchedAction ? (
            <>
              <div
                style={{
                  padding: '8px 12px',
                  cursor: 'pointer',
                  borderRadius: 4,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                onClick={handleRunAction}
                title={matchedAction.actionValue}
              >
                <ThunderboltOutlined style={{ color: '#faad14' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>Executar ação</div>
                  <div style={{ fontSize: 11, color: '#8c8c8c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {matchedAction.name}
                  </div>
                </div>
              </div>
              <div
                style={{
                  padding: '8px 12px',
                  cursor: 'pointer',
                  borderRadius: 4,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                onClick={handleEditAction}
              >
                <EditOutlined /> Editar ação
              </div>
            </>
          ) : (
            <div style={{ padding: '8px 12px', fontSize: 11, color: '#8c8c8c' }}>
              Nenhuma ação definida para este email
            </div>
          )}
          <div style={{ height: 1, background: '#f0f0f0', margin: '4px 0' }} />
          <div
            style={{
              padding: '8px 12px',
              cursor: 'pointer',
              borderRadius: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            onClick={handleDefineAction}
          >
            <PlusOutlined /> {matchedAction ? 'Definir outra ação...' : 'Definir ação...'}
          </div>
          <div style={{ height: 1, background: '#f0f0f0', margin: '4px 0' }} />
          {(() => {
            const login = findSenderLogin(ctxMenu.email.from, senderLogins);
            let host = '';
            try { host = login ? new URL(login.url).hostname : ''; } catch { /* keep empty */ }
            return (
              <>
                {login && (
                  <div
            style={{ padding: '8px 12px', cursor: 'pointer', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                    onClick={() => { openLogin(login); setCtxMenu(null); }}
                  >
                    <LoginOutlined style={{ color: '#1677ff' }} /> <span><b>Login</b> — {host}</span>
                  </div>
                )}
                <div
            style={{ padding: '8px 12px', cursor: 'pointer', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  onClick={() => { setLoginFrom(ctxMenu.email.from); setCtxMenu(null); }}
                >
                  <LinkOutlined style={{ color: '#8c8c8c' }} /> {login ? 'Alterar site de login...' : 'Associar site de login...'}
                </div>
                <div style={{ height: 1, background: '#f0f0f0', margin: '4px 0' }} />
              </>
            );
          })()}
          <div
            style={{ padding: '8px 12px', cursor: 'pointer', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            onClick={() => { if (ctxMenu) setClaudeEmail(ctxMenu.email); setCtxMenu(null); }}
          >
            <RobotOutlined style={{ color: '#d4621a' }} /> Enviar para Claude...
          </div>
          {!ctxMenu.email.isRead && (
            <div
              style={{ padding: '8px 12px', cursor: 'pointer', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              onClick={async () => {
                const id = ctxMenu.email.id;
                setCtxMenu(null);
                try { await markEmailRead(id, true); } catch { message.error('Erro ao marcar como lido'); }
                onRefresh?.();
              }}
            >
              <EyeOutlined style={{ color: '#8c8c8c' }} /> Marcar como lido
            </div>
          )}
          <div
            style={{
              padding: '8px 12px',
              cursor: 'pointer',
              borderRadius: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            onClick={() => {
              if (!ctxMenu) return;
              setMoveTarget(undefined);
              setMoveEmail(ctxMenu.email);
              setCtxMenu(null);
            }}
          >
            <FolderOpenOutlined style={{ color: '#faad14' }} /> Enviar para pasta...
          </div>
          <div
            style={{
              padding: '8px 12px',
              cursor: 'pointer',
              borderRadius: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#f5f5f5'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            onClick={async () => {
              if (!ctxMenu) return;
              const emailId = ctxMenu.email.id;
              setCtxMenu(null);
              const key = 'apply-rules';
              message.loading({ content: 'A aplicar regras...', key });
              try {
                const r = await applyArchiveRulesToEmail(emailId);
                if (r.saved === 0 && r.ruleIds.length === 0) {
                  message.info({ content: 'Nenhuma regra corresponde a este email', key, duration: 3 });
                } else if (r.saved === 0) {
                  message.warning({ content: 'Regras combinaram, mas sem anexos para guardar', key, duration: 4 });
                } else {
                  message.success({ content: `${r.saved} ficheiro(s) guardado(s) no OneDrive`, key });
                }
              } catch (e: any) {
                message.error({ content: e?.response?.data?.error || e.message, key, duration: 5 });
              }
            }}
          >
            <FolderAddOutlined style={{ color: '#52c41a' }} /> Aplicar regras do OneDrive
          </div>
        </div>
      )}

      <SenderLoginModal from={loginFrom} onClose={() => setLoginFrom(null)} />
      <ClaudeModal email={claudeEmail} onClose={() => setClaudeEmail(null)} />

      <Modal
        title="Enviar para pasta"
        open={moveEmail !== null}
        onCancel={() => setMoveEmail(null)}
        okText="OK"
        cancelText="Cancelar"
        okButtonProps={{ disabled: !moveTarget, loading: moving }}
        cancelButtonProps={{ disabled: moving }}
        onOk={() => moveTarget && handleMove(moveTarget)}
        destroyOnClose
        width={860}
      >
        {moveEmail && (
          <div style={{ display: 'flex', gap: 16, alignItems: 'stretch' }}>
          <div style={{ flex: 1, minWidth: 0, minHeight: 470 }}>
            <div style={{ fontSize: 12, color: '#595959', marginBottom: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {moveEmail.subject || '(sem assunto)'}
            </div>
            <TreeSelect
              showSearch
              autoFocus
              defaultOpen
              style={{ width: '100%' }}
              placeholder="Escolher a pasta (desta ou doutra caixa) ou escrever para procurar..."
              treeData={moveTree}
              treeNodeFilterProp="search"
              treeDefaultExpandedKeys={[`acc${SEP}${moveEmail.accountId}`]}
              loading={moving}
              disabled={moving}
              value={moveTarget}
              onChange={(val) => setMoveTarget(val as string)}
              notFoundContent="Nenhuma pasta encontrada"
              listHeight={400}
            />
            <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 8 }}>
              Para outra caixa de email, o email é copiado (com anexos) e o original vai para o Lixo.
            </div>
          </div>
          <div style={{ width: 300, flexShrink: 0, borderLeft: '1px solid #f0f0f0', paddingLeft: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#595959', marginBottom: 6 }}>Últimas pastas usadas</div>
            {recentFolders.length === 0 ? (
              <div style={{ fontSize: 12, color: '#8c8c8c' }}>Ainda nenhuma. As pastas para onde enviares emails passam a aparecer aqui.</div>
            ) : (
              <div style={{ maxHeight: 440, overflowY: 'auto' }}>
                {recentFolders.map(({ acc, f }) => {
                  const value = `${acc.id}${SEP}${f.id}`;
                  const same = acc.id === moveEmail.accountId && f.id === moveEmail.folder;
                  const on = moveTarget === value;
                  return (
                    <div
                      key={value}
                      title={`${acc.email} / ${f.path || f.label}`}
                      onClick={() => { if (!same && !moving) setMoveTarget(value); }}
                      onDoubleClick={() => { if (!same && !moving) handleMove(value); }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 4,
                        padding: '4px 4px 4px 8px', borderRadius: 4, lineHeight: 1.3, marginBottom: 2,
                        cursor: same ? 'not-allowed' : 'pointer', opacity: same ? 0.45 : 1,
                        background: on ? '#e6f4ff' : 'transparent', border: `1px solid ${on ? '#91caff' : 'transparent'}`,
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.label}</div>
                        <div style={{ fontSize: 11, color: '#8c8c8c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {(acc.displayName || acc.email)}{(() => { const pp = f.path && f.path.endsWith(f.label) ? f.path.slice(0, -f.label.length).replace(/[./\s]+$/, '') : (f.path || ''); return pp ? ` · ${pp}` : ''; })()}
                        </div>
                      </div>
                      <Tooltip title="Retirar desta lista (a pasta não é apagada)">
                        <Button
                          type="text" size="small" style={{ color: '#bfbfbf', flexShrink: 0 }}
                          onClick={(e) => { e.stopPropagation(); if (on) setMoveTarget(undefined); forgetRecent(acc.id, f.id, f.lastMovedToAt!); }}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >✕</Button>
                      </Tooltip>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          </div>
        )}
      </Modal>

      <DefineActionModal
        open={defineModalEmail !== null}
        email={defineModalEmail}
        accounts={accounts}
        onClose={() => setDefineModalEmail(null)}
        onSaved={() => { /* refresh not strictly needed */ }}
      />
      <DefineActionModal
        open={editingAction !== null}
        action={editingAction}
        accounts={accounts}
        onClose={() => setEditingAction(null)}
        onSaved={() => { /* refresh not strictly needed */ }}
      />
    </div>
  );
}

export default EmailList;
