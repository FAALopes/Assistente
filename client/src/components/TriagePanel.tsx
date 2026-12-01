import { useState, useEffect, useCallback } from 'react';
import {
  Drawer,
  Tabs,
  Table,
  Checkbox,
  Tag,
  Button,
  Space,
  Typography,
  Select,
  message,
  Spin,
  Badge,
  Alert,
  Segmented,
  Input,
} from 'antd';
import {
  DeleteOutlined,
  InboxOutlined,
  EyeOutlined,
  ThunderboltOutlined,
  CheckCircleOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  FilterOutlined,
} from '@ant-design/icons';
import type { Email, EmailAccount, TriageAction, TriageClassification } from '../types';
import { triageJunkEmails, executeTriageActions, recordTriageOverride } from '../api';

const { Text, Title } = Typography;

interface TriagePanelProps {
  open: boolean;
  onClose: () => void;
  emails: Email[];
  onComplete: () => void;
  accounts?: EmailAccount[];
}

interface TriageItem {
  emailId: string;
  email: Email;
  aiAction: TriageAction;
  currentAction: TriageAction;
  reason: string;
  confidence: number;
  checked: boolean;
}

type SortKey = 'date' | 'sender' | 'email' | 'subject' | 'account' | 'confidence';
const DEFAULT_DIR: Record<SortKey, 'asc' | 'desc'> = {
  date: 'desc', sender: 'asc', email: 'asc', subject: 'asc', account: 'asc', confidence: 'desc',
};
const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const senderName = (from?: string | null) => {
  const m = from?.match(/^(.+?)\s*<(.+)>$/);
  return (m ? m[1] : from || '').replace(/^"|"$/g, '');
};
const senderEmail = (from?: string | null) => {
  const m = from?.match(/^(.+?)\s*<(.+)>$/);
  return m ? m[2] : (from?.includes('@') ? from : '') || '';
};

function TriagePanel({ open, onClose, emails, onComplete, accounts }: TriagePanelProps) {
  const [items, setItems] = useState<TriageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [activeTab, setActiveTab] = useState<TriageAction>('DELETE');
  const [done, setDone] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('sender');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [search, setSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const [confFilter, setConfFilter] = useState<'all' | 'high' | 'mid' | 'low'>('all');
  const [altOnly, setAltOnly] = useState(false);

  const emailMap = new Map(emails.map(e => [e.id, e]));

  const [cacheInfo, setCacheInfo] = useState<{ fromCache: number; newlyClassified: number } | null>(null);

  const runTriage = useCallback(async (forceReclassify = false) => {
    setLoading(true);
    setDone(false);
    setCacheInfo(null);
    try {
      const result = await triageJunkEmails(undefined, forceReclassify);
      const triageItems: TriageItem[] = result.classifications
        .map((c: TriageClassification) => {
          const email = emailMap.get(c.emailId);
          if (!email) return null;
          return {
            emailId: c.emailId,
            email,
            aiAction: c.action,
            currentAction: c.action,
            reason: c.reason,
            confidence: c.confidence,
            checked: true,
          };
        })
        .filter((item): item is TriageItem => item !== null);

      setItems(triageItems);
      setCacheInfo({
        fromCache: result.fromCache || 0,
        newlyClassified: result.newlyClassified || 0,
      });

      // Set active tab to the one with most items
      const counts = { DELETE: 0, MOVE_TO_INBOX: 0, REVIEW: 0 };
      triageItems.forEach(i => counts[i.currentAction]++);
      if (counts.DELETE >= counts.MOVE_TO_INBOX && counts.DELETE >= counts.REVIEW) {
        setActiveTab('DELETE');
      } else if (counts.MOVE_TO_INBOX >= counts.REVIEW) {
        setActiveTab('MOVE_TO_INBOX');
      } else {
        setActiveTab('REVIEW');
      }
    } catch {
      message.error('Erro ao classificar emails');
    } finally {
      setLoading(false);
    }
  }, [emails]);

  useEffect(() => {
    if (open && emails.length > 0) {
      runTriage();
    }
  }, [open]);

  const toggleCheck = (emailId: string) => {
    setItems(prev =>
      prev.map(item =>
        item.emailId === emailId ? { ...item, checked: !item.checked } : item,
      ),
    );
  };

  const changeAction = (emailId: string, newAction: TriageAction) => {
    setItems(prev =>
      prev.map(item => {
        if (item.emailId !== emailId) return item;

        // Record override if different from AI suggestion
        if (newAction !== item.aiAction) {
          recordTriageOverride(emailId, item.aiAction, newAction).catch(() => {});
          message.info(`Preferencia registada para ${item.email.from}`);
        }

        return { ...item, currentAction: newAction };
      }),
    );
  };

  const accountLabel = (item: TriageItem) => {
    const acc = (accounts || []).find(a => a.id === item.email.accountId);
    return acc?.displayName || acc?.email || item.email.account?.email || '';
  };

  const filterActive = !!search.trim() || accountFilter !== null || confFilter !== 'all' || altOnly;
  const matchesFilter = (i: TriageItem) => {
    if (accountFilter !== null && i.email.accountId !== accountFilter) return false;
    if (confFilter === 'high' && i.confidence < 85) return false;
    if (confFilter === 'mid' && (i.confidence < 60 || i.confidence >= 85)) return false;
    if (confFilter === 'low' && i.confidence >= 60) return false;
    if (altOnly && i.currentAction === i.aiAction) return false;
    const q = norm(search.trim());
    if (q) {
      const hay = norm([i.email.from, i.email.subject, i.reason, accountLabel(i)].join(' '));
      if (!q.split(/\s+/).every(w => hay.includes(w))) return false;
    }
    return true;
  };
  const visibleItems = items.filter(matchesFilter);

  const selectAllInTab = (action: TriageAction, checked: boolean) => {
    const ids = new Set(visibleItems.filter(i => i.currentAction === action).map(i => i.emailId));
    setItems(prev =>
      prev.map(item =>
        ids.has(item.emailId) ? { ...item, checked } : item,
      ),
    );
  };

  const changeSort = (key: SortKey) => {
    setSortBy(key);
    setSortDir(DEFAULT_DIR[key]);
  };

  const getItemsByAction = (action: TriageAction) => {
    const filtered = visibleItems.filter(i => i.currentAction === action);
    const sign = sortDir === 'asc' ? 1 : -1;
    const cmpStr = (a: string, b: string) => a.localeCompare(b, 'pt', { sensitivity: 'base' });
    return filtered.sort((a, b) => {
      let r = 0;
      if (sortBy === 'sender') r = cmpStr(senderName(a.email.from), senderName(b.email.from));
      else if (sortBy === 'email') r = cmpStr(senderEmail(a.email.from), senderEmail(b.email.from));
      else if (sortBy === 'subject') r = cmpStr(a.email.subject || '', b.email.subject || '');
      else if (sortBy === 'account') r = cmpStr(accountLabel(a), accountLabel(b));
      else if (sortBy === 'confidence') r = a.confidence - b.confidence;
      else r = new Date(a.email.receivedAt).getTime() - new Date(b.email.receivedAt).getTime();
      if (r === 0) r = new Date(a.email.receivedAt).getTime() - new Date(b.email.receivedAt).getTime();
      return r * sign;
    });
  };

  const getCheckedCount = (action: TriageAction) =>
    visibleItems.filter(i => i.currentAction === action && i.checked).length;

  const handleExecute = async () => {
    // Só executa o que está visível (respeita os filtros)
    const checkedItems = visibleItems.filter(i => i.checked);
    if (checkedItems.length === 0) {
      message.warning('Nenhum email selecionado');
      return;
    }

    setExecuting(true);
    try {
      const actions = checkedItems.map(i => ({
        emailId: i.emailId,
        action: i.currentAction,
      }));

      const result = await executeTriageActions(actions);

      const parts: string[] = [];
      if (result.deleted > 0) parts.push(`${result.deleted} apagados`);
      if (result.moved > 0) parts.push(`${result.moved} movidos para Inbox`);
      if (result.reviewed > 0) parts.push(`${result.reviewed} para rever`);

      message.success(`Triagem concluida: ${parts.join(', ')}`);

      if (result.errors.length > 0) {
        message.warning(`${result.errors.length} erro(s) durante execucao`);
      }

      setDone(true);
      onComplete();
    } catch {
      message.error('Erro ao executar triagem');
    } finally {
      setExecuting(false);
    }
  };

  const deleteCount = getItemsByAction('DELETE').length;
  const moveCount = getItemsByAction('MOVE_TO_INBOX').length;
  const reviewCount = getItemsByAction('REVIEW').length;



  const accountById = new Map((accounts || []).map((a) => [a.id, a]));
  const triageColumns = [
    {
      title: '',
      dataIndex: 'checked',
      key: 'checked',
      width: 40,
      render: (_: unknown, item: TriageItem) => (
        <Checkbox checked={item.checked} onChange={() => toggleCheck(item.emailId)} />
      ),
    },
    {
      title: 'Caixa',
      key: 'account',
      width: 130,
      ellipsis: true,
      render: (_: unknown, item: TriageItem) => {
        const acc = accountById.get(item.email.accountId);
        const name = acc?.displayName || acc?.email || item.email.account?.email || '';
        return (
          <span title={acc?.email || name} style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
            {acc?.color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: acc.color, flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          </span>
        );
      },
    },
    {
      title: 'Nome',
      key: 'name',
      width: 160,
      ellipsis: true,
      render: (_: unknown, item: TriageItem) => {
        const match = item.email.from?.match(/^(.+?)\s*<(.+)>$/);
        return <Text strong style={{ fontSize: 12 }}>{match ? match[1] : item.email.from}</Text>;
      },
    },
    {
      title: 'Email',
      key: 'email',
      width: 200,
      ellipsis: true,
      render: (_: unknown, item: TriageItem) => {
        const match = item.email.from?.match(/^(.+?)\s*<(.+)>$/);
        return <Text type="secondary" style={{ fontSize: 11 }}>{match ? match[2] : ''}</Text>;
      },
    },
    {
      title: 'Razão',
      key: 'reason',
      width: 340,
      render: (_: unknown, item: TriageItem) => (
        <span style={{ fontSize: 13, color: '#1f1f1f', lineHeight: 1.35, whiteSpace: 'normal', wordBreak: 'break-word' }}>{item.reason}</span>
      ),
    },
    {
      title: 'Assunto',
      key: 'subject',
      ellipsis: true,
      render: (_: unknown, item: TriageItem) => (
        <Text style={{ fontSize: 12 }}>{item.email.subject || '(sem assunto)'}</Text>
      ),
    },
    {
      title: '%',
      key: 'confidence',
      width: 50,
      align: 'center' as const,
      render: (_: unknown, item: TriageItem) => {
        const color = item.confidence >= 85 ? '#52c41a' : item.confidence >= 60 ? '#faad14' : '#ff4d4f';
        return <Text style={{ fontSize: 12, color, fontWeight: 600 }}>{item.confidence}</Text>;
      },
    },
    {
      title: 'Ação',
      key: 'action',
      width: 130,
      render: (_: unknown, item: TriageItem) => (
        <Space size={4}>
          <Select
            size="small"
            value={item.currentAction}
            onChange={(val) => changeAction(item.emailId, val)}
            style={{ width: 110 }}
            options={[
              { value: 'DELETE', label: 'Apagar' },
              { value: 'MOVE_TO_INBOX', label: 'Inbox' },
              { value: 'REVIEW', label: 'Rever' },
            ]}
          />
          {item.currentAction !== item.aiAction && (
            <Tag color="purple" style={{ fontSize: 10, margin: 0, padding: '0 4px' }}>Alt.</Tag>
          )}
        </Space>
      ),
    },
  ];

  const renderList = (action: TriageAction) => {
    const tabItems = getItemsByAction(action);
    const allChecked = tabItems.length > 0 && tabItems.every(i => i.checked);
    const someChecked = tabItems.some(i => i.checked);

    return (
      <div>
        {tabItems.length > 0 && (
          <div style={{ padding: '4px 0', marginBottom: 4 }}>
            <Checkbox
              checked={allChecked}
              indeterminate={someChecked && !allChecked}
              onChange={(e) => selectAllInTab(action, e.target.checked)}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                Selecionar todos ({tabItems.length})
              </Text>
            </Checkbox>
          </div>
        )}
        <Table
          dataSource={tabItems}
          columns={triageColumns}
          rowKey="emailId"
          size="small"
          pagination={false}
          showHeader={tabItems.length > 0}
          locale={{ emptyText: 'Nenhum email nesta categoria' }}
          rowClassName={(item) => item.checked ? '' : 'triage-row-unchecked'}
          style={{ fontSize: 12 }}
        />
        <style>{`.triage-row-unchecked { opacity: 0.5; }`}</style>
      </div>
    );
  };

  const tabItems = [
    {
      key: 'DELETE',
      label: (
        <Space>
          <DeleteOutlined style={{ color: '#ff4d4f' }} />
          <span>Apagar</span>
          <Badge count={deleteCount} style={{ backgroundColor: '#ff4d4f' }} />
        </Space>
      ),
      children: renderList('DELETE'),
    },
    {
      key: 'MOVE_TO_INBOX',
      label: (
        <Space>
          <InboxOutlined style={{ color: '#1677ff' }} />
          <span>Mover para Inbox</span>
          <Badge count={moveCount} style={{ backgroundColor: '#1677ff' }} />
        </Space>
      ),
      children: renderList('MOVE_TO_INBOX'),
    },
    {
      key: 'REVIEW',
      label: (
        <Space>
          <EyeOutlined style={{ color: '#faad14' }} />
          <span>Rever</span>
          <Badge count={reviewCount} style={{ backgroundColor: '#faad14' }} />
        </Space>
      ),
      children: renderList('REVIEW'),
    },
  ];

  return (
    <Drawer
      title={
        <Space>
          <ThunderboltOutlined style={{ color: '#faad14' }} />
          <span>Triagem Inteligente de Lixo</span>
        </Space>
      }
      open={open}
      onClose={onClose}
      width="90vw"
      footer={
        !done ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {getCheckedCount('DELETE')} apagar, {getCheckedCount('MOVE_TO_INBOX')} mover, {getCheckedCount('REVIEW')} rever
            </Text>
            <Space>
              <Button onClick={onClose}>Cancelar</Button>
              <Button
                type="primary"
                icon={<CheckCircleOutlined />}
                onClick={handleExecute}
                loading={executing}
                disabled={loading || visibleItems.filter(i => i.checked).length === 0}
              >
                Executar ({visibleItems.filter(i => i.checked).length})
              </Button>
            </Space>
          </div>
        ) : (
          <Button type="primary" onClick={onClose} block>
            Fechar
          </Button>
        )
      }
    >
      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px 0' }}>
          <Spin size="large" />
          <Title level={5} style={{ marginTop: 16, color: '#8c8c8c' }}>
            A analisar emails com IA...
          </Title>
          <Text type="secondary">Isto pode demorar alguns segundos</Text>
        </div>
      ) : done ? (
        <div style={{ textAlign: 'center', padding: '60px 0' }}>
          <CheckCircleOutlined style={{ fontSize: 48, color: '#52c41a' }} />
          <Title level={4} style={{ marginTop: 16 }}>
            Triagem concluida!
          </Title>
          <Text type="secondary">
            Os emails foram processados com sucesso
          </Text>
        </div>
      ) : items.length === 0 ? (
        <Alert
          type="info"
          message="Nenhum email de lixo para triar"
          description="A pasta de lixo esta vazia."
          showIcon
        />
      ) : (
        <>
          <Alert
            type="info"
            message={`${items.length} emails analisados`}
            description={
              cacheInfo
                ? cacheInfo.newlyClassified > 0
                  ? `${cacheInfo.fromCache} do cache, ${cacheInfo.newlyClassified} classificados agora pela IA. Reveja as classificações abaixo.`
                  : `Todos do cache (sem custo IA). Reveja as classificações abaixo.`
                : 'Reveja as classificações abaixo. Pode alterar a ação de cada email antes de executar.'
            }
            showIcon
            style={{ marginBottom: 16 }}
            action={
              cacheInfo && cacheInfo.fromCache > 0 ? (
                <Button
                  size="small"
                  type="link"
                  danger
                  onClick={() => runTriage(true)}
                >
                  Reclassificar tudo (usa IA)
                </Button>
              ) : undefined
            }
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <FilterOutlined style={{ color: '#8c8c8c' }} />
            <Text type="secondary" style={{ fontSize: 12 }}>Filtrar:</Text>
            <Input
              size="small"
              allowClear
              type="search"
              name="flt-triagem"
              autoComplete="off"
              placeholder="Nome, email, assunto ou razão"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 260 }}
            />
            {(accounts || []).length > 1 && (
              <Select
                size="small"
                allowClear
                placeholder="Caixa"
                value={accountFilter ?? undefined}
                onChange={(v) => setAccountFilter(v ?? null)}
                style={{ width: 200 }}
                options={(accounts || [])
                  .filter(a => items.some(i => i.email.accountId === a.id))
                  .map(a => ({ value: a.id, label: a.displayName || a.email }))}
              />
            )}
            <Segmented
              size="small"
              value={confFilter}
              onChange={(v) => setConfFilter(v as typeof confFilter)}
              options={[
                { value: 'all', label: 'Todas %' },
                { value: 'high', label: '≥ 85' },
                { value: 'mid', label: '60–84' },
                { value: 'low', label: '< 60' },
              ]}
            />
            <Checkbox checked={altOnly} onChange={(e) => setAltOnly(e.target.checked)}>
              <Text type="secondary" style={{ fontSize: 12 }}>Só alterados</Text>
            </Checkbox>
            {filterActive && (
              <>
                <Text type="secondary" style={{ fontSize: 12 }}>{visibleItems.length} de {items.length}</Text>
                <Button
                  size="small"
                  type="link"
                  onClick={() => { setSearch(''); setAccountFilter(null); setConfFilter('all'); setAltOnly(false); }}
                >
                  Limpar filtros
                </Button>
              </>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            {sortDir === 'asc'
              ? <SortAscendingOutlined style={{ color: '#8c8c8c' }} />
              : <SortDescendingOutlined style={{ color: '#8c8c8c' }} />}
            <Text type="secondary" style={{ fontSize: 12 }}>Ordenar:</Text>
            <Segmented
              size="small"
              value={sortBy}
              onChange={(val) => changeSort(val as SortKey)}
              options={[
                { value: 'date', label: 'Data' },
                { value: 'sender', label: 'Nome' },
                { value: 'email', label: 'Email' },
                { value: 'subject', label: 'Assunto' },
                ...((accounts || []).length > 1 ? [{ value: 'account', label: 'Caixa' }] : []),
                { value: 'confidence', label: 'Confiança' },
              ]}
            />
            <Button
              size="small"
              icon={sortDir === 'asc' ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
              onClick={() => setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))}
              title="Inverter ordem"
            >
              {sortDir === 'asc' ? 'ASC' : 'DESC'}
            </Button>
          </div>
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as TriageAction)}
            items={tabItems}
          />
        </>
      )}
    </Drawer>
  );
}

export default TriagePanel;
