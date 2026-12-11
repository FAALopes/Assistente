import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Drawer, List, Button, Form, Input, Select, Tag, Space, Typography, Divider,
  Popconfirm, message, Empty, Switch, TreeSelect,
} from 'antd';
import { DeleteOutlined, PlusOutlined, ThunderboltOutlined, CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { getRules, createRule, deleteRule, getAutoRules, setAutoRules, setRuleStatus } from '../api';
import { useCategories, ColoredTag } from '../categories';
import type { Rule, EmailAccount, FoldersByAccount } from '../types';

const { Text } = Typography;

interface RulesPanelProps {
  open: boolean;
  onClose: () => void;
  accounts: EmailAccount[];
  foldersByAccount: FoldersByAccount;
}

const fieldLabels: Record<string, string> = { FROM: 'De', SUBJECT: 'Assunto', BODY: 'Corpo' };
const operatorLabels: Record<string, string> = { CONTAINS: 'contém', EQUALS: 'é igual a', STARTS_WITH: 'começa com' };
const SEP = '\u0001'; // between account id and folder id

function RulesPanel({ open, onClose, accounts, foldersByAccount }: RulesPanelProps) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form] = Form.useForm();
  const categories = useCategories();
  const [auto, setAuto] = useState<{ on: boolean; since: string | null } | null>(null);

  const fetchRules = useCallback(async () => {
    setLoading(true);
    try { setRules(await getRules()); }
    catch { message.error('Erro ao carregar regras'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!open) return;
    fetchRules();
    getAutoRules().then(setAuto).catch(() => message.error('Erro ao ler o tratamento automático'));
  }, [open, fetchRules]);

  const toggleAuto = async (on: boolean) => {
    try { setAuto(await setAutoRules(on)); }
    catch { message.error('Erro ao guardar'); }
  };

  // Folder tree of every mailbox (a rule that moves only acts on mail of that mailbox).
  // Thousands of folders: built only while the form is open, and only when they change.
  const needTree = open && showForm;
  const folderTree = useMemo(() => (!needTree ? [] : accounts
    .filter((acc) => (foldersByAccount[acc.id] || []).length > 0)
    .map((acc) => {
      const folders = foldersByAccount[acc.id] || [];
      const ids = new Set(folders.map((f) => f.id));
      const kids = new Map<string, typeof folders>();
      for (const f of folders) if (f.parentId) kids.set(f.parentId, [...(kids.get(f.parentId) || []), f]);
      const node = (f: (typeof folders)[number]): any => ({
        value: `${acc.id}${SEP}${f.id}`,
        title: f.label,
        search: `${acc.email} ${f.path || f.label}`,
        children: (kids.get(f.id) || [])
          .sort((x, y) => x.label.localeCompare(y.label, 'pt')).map(node),
      });
      return {
        value: `acc${SEP}${acc.id}`,
        title: <strong>{acc.displayName || acc.email}</strong>,
        search: acc.email,
        selectable: false,
        children: folders.filter((f) => !f.parentId || !ids.has(f.parentId))
          .sort((x, y) => x.label.localeCompare(y.label, 'pt')).map(node),
      };
    })), [needTree, accounts, foldersByAccount]);

  const handleCreate = async (values: any) => {
    const [accountId, moveFolderId] = values.folder ? String(values.folder).split(SEP) : [undefined, undefined];
    if (!values.category && values.read !== 'READ' && !moveFolderId && !values.forwardTo?.trim()) {
      message.warning('Escolhe pelo menos o que a regra faz');
      return;
    }
    try {
      await createRule({
        field: values.field, operator: values.operator, value: values.value,
        category: values.category || null, markRead: values.read === 'READ', keepUnread: values.read === 'UNREAD',
        accountId: accountId || null, moveFolderId: moveFolderId || null,
        forwardTo: values.forwardTo?.trim() || null,
      });
      message.success('Regra criada');
      form.resetFields();
      setShowForm(false);
      fetchRules();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao criar regra');
    }
  };

  const handleDelete = async (id: string) => {
    try { await deleteRule(id); fetchRules(); }
    catch { message.error('Erro ao apagar regra'); }
  };

  const handleStatus = async (id: string, status: 'ACTIVE' | 'REJECTED') => {
    try { await setRuleStatus(id, status); fetchRules(); }
    catch { message.error('Erro ao guardar'); }
  };

  // What the rule does
  const actionTags = (rule: Rule) => {
    const c = rule.category ? categories.find((x) => x.key === rule.category) : null;
    return (
      <Space size={4} wrap>
        {rule.category && (c ? <ColoredTag name={c.name} color={c.color} /> : <Tag>{rule.category}</Tag>)}
        {rule.markRead && <Tag>marcar como lido</Tag>}
        {rule.keepUnread && <Tag>deixar por ler</Tag>}
        {rule.forwardTo && <Tag color="purple">reencaminha para {rule.forwardTo}</Tag>}
        {rule.moveFolderId && <Tag color="blue">→ {rule.folderName}{rule.accountName ? ` (${rule.accountName})` : ''}</Tag>}
      </Space>
    );
  };

  const suggested = rules.filter((r) => r.status === 'SUGGESTED');
  const active = rules.filter((r) => r.status !== 'SUGGESTED');

  const ruleRow = (rule: Rule, isSuggestion: boolean) => (
    <List.Item
      style={{ padding: '10px 0' }}
      actions={isSuggestion ? [
        <Button key="ok" size="small" type="primary" icon={<CheckOutlined />} onClick={() => handleStatus(rule.id, 'ACTIVE')}>Aprovar</Button>,
        <Button key="no" size="small" icon={<CloseOutlined />} onClick={() => handleStatus(rule.id, 'REJECTED')}>Rejeitar</Button>,
      ] : [
        <Popconfirm key="delete" title="Apagar esta regra?" onConfirm={() => handleDelete(rule.id)} okText="Sim" cancelText="Não">
          <Button type="text" danger icon={<DeleteOutlined />} size="small" />
        </Popconfirm>,
      ]}
    >
      <div style={{ width: '100%' }}>
        <Text strong>{fieldLabels[rule.field]} {operatorLabels[rule.operator]} </Text>
        <Text code style={{ fontSize: 12 }}>{rule.value}</Text>
        <div style={{ marginTop: 4 }}>{actionTags(rule)}</div>
        {!isSuggestion && (
          <Text type="secondary" style={{ fontSize: 11 }}>
            Aplicada {rule.timesApplied} vez{rule.timesApplied !== 1 ? 'es' : ''}
          </Text>
        )}
      </div>
    </List.Item>
  );

  return (
    <Drawer
      title={<Space><ThunderboltOutlined /><span>Regras</span></Space>}
      open={open}
      onClose={onClose}
      width={560}
      extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setShowForm(!showForm)}>Nova Regra</Button>}
    >
      <div style={{ background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: '10px 12px', marginBottom: 16 }}>
        <Space align="start">
          <Switch checked={!!auto?.on} loading={auto === null} onChange={toggleAuto} />
          <div>
            <Text strong>Tratamento automático</Text>
            <div style={{ fontSize: 12, color: '#8c8c8c' }}>
              As regras aplicam-se sozinhas aos emails que chegam ao AGORA (não aos que já lá estavam).
              Os tratados ficam em <b>AGORA tratados</b>, onde se podem reverter.
              Emails com aviso de fraude nunca são tratados.
              {auto?.on && auto.since && <> Ligado desde {new Date(auto.since).toLocaleString('pt-PT')}.</>}
            </div>
          </div>
        </Space>
      </div>

      {showForm && (
        <div style={{ marginBottom: 16 }}>
          <Form form={form} layout="vertical" onFinish={handleCreate}>
            <Space.Compact style={{ width: '100%' }}>
              <Form.Item name="field" rules={[{ required: true, message: 'Campo' }]} style={{ width: 130, marginBottom: 12 }}>
                <Select placeholder="Campo" options={[
                  { value: 'FROM', label: 'De' }, { value: 'SUBJECT', label: 'Assunto' }, { value: 'BODY', label: 'Corpo' },
                ]} />
              </Form.Item>
              <Form.Item name="operator" rules={[{ required: true, message: 'Condição' }]} style={{ width: 140, marginBottom: 12 }}>
                <Select placeholder="Condição" options={[
                  { value: 'CONTAINS', label: 'contém' }, { value: 'EQUALS', label: 'é igual a' }, { value: 'STARTS_WITH', label: 'começa com' },
                ]} />
              </Form.Item>
              <Form.Item name="value" rules={[{ required: true, message: 'Texto' }]} style={{ flex: 1, marginBottom: 12 }}>
                <Input placeholder="ex.: newsletter@exemplo.pt" />
              </Form.Item>
            </Space.Compact>
            <Text type="secondary" style={{ fontSize: 12 }}>O que fazer (uma ou mais):</Text>
            <Form.Item name="category" label="Prioridade" style={{ marginBottom: 8, marginTop: 6 }}>
              <Select
                allowClear
                placeholder="Nenhuma"
                listHeight={400}
                options={categories.filter((c) => c.key !== 'UNCATEGORIZED').map((c) => ({
                  value: c.key, label: <ColoredTag name={c.name} color={c.color} />,
                }))}
              />
            </Form.Item>
            <Form.Item name="folder" label="Mover para a pasta (só emails dessa caixa)" style={{ marginBottom: 8 }}>
              <TreeSelect
                allowClear
                showSearch
                placeholder="Nenhuma"
                treeData={folderTree}
                treeNodeFilterProp="search"
                listHeight={400}
              />
            </Form.Item>
            <Form.Item name="forwardTo" label="Reencaminhar para (sai da própria caixa do email)" style={{ marginBottom: 8 }}>
              <Input placeholder="Ninguém" allowClear />
            </Form.Item>
            <Form.Item name="read" label="Lido / por ler" style={{ marginBottom: 12 }}>
              <Select allowClear placeholder="Conforme a prioridade" options={[
                { value: 'READ', label: 'Marcar como lido' },
                { value: 'UNREAD', label: 'Deixar por ler' },
              ]} />
            </Form.Item>
            <Space>
              <Button type="primary" htmlType="submit">Criar</Button>
              <Button onClick={() => { setShowForm(false); form.resetFields(); }}>Cancelar</Button>
            </Space>
          </Form>
          <Divider />
        </div>
      )}

      {suggested.length > 0 && (
        <>
          <Text strong>Sugeridas pela app</Text>
          <div style={{ fontSize: 12, color: '#8c8c8c' }}>
            Fizeste o mesmo a 3 emails do mesmo remetente. Só atuam se as aprovares.
          </div>
          <List dataSource={suggested} renderItem={(r) => ruleRow(r, true)} />
          <Divider style={{ margin: '8px 0 12px' }} />
        </>
      )}

      <List
        loading={loading}
        dataSource={active}
        locale={{ emptyText: <Empty description="Nenhuma regra" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        renderItem={(r) => ruleRow(r, false)}
      />
    </Drawer>
  );
}

export default RulesPanel;
