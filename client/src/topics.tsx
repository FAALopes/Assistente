import { useEffect, useState } from 'react';
import { Modal, Select, Input, Tag, Button, Dropdown, Tooltip, message } from 'antd';
import { TagOutlined, PlusOutlined, MoreOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import { createTopic, updateTopic, deleteTopic, type Topic } from './api';

export const TOPIC_COLOR = 'purple';

/** Tag of an Assunto in the list / open email; click opens the Assunto */
export function TopicTag({ name, onClick, onClose }: { name: string; onClick?: () => void; onClose?: () => void }) {
  return (
    <Tag
      color={TOPIC_COLOR}
      icon={<TagOutlined />}
      closable={!!onClose}
      onClose={(e) => { e.preventDefault(); e.stopPropagation(); onClose?.(); }}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      style={{ cursor: onClick ? 'pointer' : undefined, marginInlineEnd: 4, fontSize: 11 }}
    >
      {name}
    </Tag>
  );
}

/** Choose an Assunto (or create one) for some emails */
export function TopicPickerModal({ open, topics, count, onClose, onPick }: {
  open: boolean;
  topics: Topic[];
  count: number; // how many emails
  onClose: () => void;
  onPick: (topicId: string) => Promise<void>;
}) {
  const [value, setValue] = useState<string | undefined>(undefined);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setValue(undefined); setNewName(''); } }, [open]);

  const ok = async () => {
    setBusy(true);
    try {
      let id = value;
      if (!id && newName.trim()) id = (await createTopic(newName.trim())).id;
      if (!id) { message.warning('Escolhe um tópico ou escreve o nome de um novo'); return; }
      await onPick(id);
      onClose();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao pôr no tópico');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`Pôr ${count === 1 ? 'o email' : `${count} emails`} num tópico`}
      okText="Pôr no tópico"
      cancelText="Cancelar"
      onOk={ok}
      onCancel={onClose}
      confirmLoading={busy}
      destroyOnClose
    >
      <Select
        showSearch
        allowClear
        placeholder="Escolher um tópico"
        value={value}
        onChange={(v) => { setValue(v); if (v) setNewName(''); }}
        optionFilterProp="label"
        style={{ width: '100%', marginBottom: 12 }}
        options={topics.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name }))}
        notFoundContent="Ainda não há tópicos"
      />
      <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 4 }}>ou criar um novo:</div>
      <Input
        placeholder="Nome do tópico novo"
        value={newName}
        onChange={(e) => { setNewName(e.target.value); if (e.target.value) setValue(undefined); }}
        onPressEnter={ok}
      />
      <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 10 }}>
        As outras mensagens da mesma conversa entram também, agora e quando chegarem.
      </div>
    </Modal>
  );
}

/** "Tópicos" in the sidebar */
export function TopicsPanel({ topics, selectedId, onSelect, onChanged }: {
  topics: Topic[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onChanged: () => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [nameModal, setNameModal] = useState<{ topic: Topic | null } | null>(null); // null topic = new
  const [name, setName] = useState('');

  const open = topics.filter((t) => !t.archived);
  const archived = topics.filter((t) => t.archived);

  const saveName = async () => {
    const n = name.trim();
    if (!n) return;
    try {
      if (nameModal?.topic) await updateTopic(nameModal.topic.id, { name: n });
      else { const t = await createTopic(n); onSelect(t.id); }
      setNameModal(null);
      onChanged();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao guardar');
    }
  };

  const row = (t: Topic) => (
    <div
      key={t.id}
      onClick={() => onSelect(t.id)}
      style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px 3px 16px', cursor: 'pointer', borderRadius: 4,
        background: selectedId === t.id ? '#e6f4ff' : undefined, color: t.archived ? '#8c8c8c' : undefined, fontSize: 13,
      }}
    >
      <TagOutlined style={{ color: t.archived ? '#bfbfbf' : '#722ed1' }} />
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
      <span style={{ color: '#8c8c8c', fontSize: 12 }}>{t.count}</span>
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            { key: 'rename', label: 'Mudar o nome' },
            { key: 'archive', label: t.archived ? 'Reabrir' : 'Arquivar (terminado)' },
            { type: 'divider' },
            { key: 'delete', label: 'Apagar o tópico', danger: true },
          ],
          onClick: async ({ key, domEvent }) => {
            domEvent.stopPropagation();
            if (key === 'rename') { setName(t.name); setNameModal({ topic: t }); return; }
            if (key === 'archive') { await updateTopic(t.id, { archived: !t.archived }); onChanged(); return; }
            Modal.confirm({
              title: `Apagar o tópico "${t.name}"?`,
              content: 'Os emails ficam onde estão; só deixam de estar agrupados neste tópico.',
              okText: 'Apagar', okButtonProps: { danger: true }, cancelText: 'Cancelar',
              onOk: async () => { await deleteTopic(t.id); onChanged(); },
            });
          },
        }}
      >
        <Button type="text" size="small" icon={<MoreOutlined />} onClick={(e) => e.stopPropagation()} style={{ width: 20, height: 20 }} />
      </Dropdown>
    </div>
  );

  return (
    <div style={{ borderTop: '1px solid #f0f0f0', padding: '8px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '0 8px 4px 16px' }}>
        <span style={{ flex: 1, fontWeight: 600, fontSize: 13 }}>Tópicos</span>
        <Tooltip title="Novo tópico">
          <Button type="text" size="small" icon={<PlusOutlined />} onClick={() => { setName(''); setNameModal({ topic: null }); }} />
        </Tooltip>
      </div>
      {open.length === 0 && (
        <div style={{ padding: '2px 16px', fontSize: 12, color: '#bfbfbf' }}>Seleciona emails e carrega em "Tópico"</div>
      )}
      {open.map(row)}
      {archived.length > 0 && (
        <>
          <div onClick={() => setShowArchived((s) => !s)} style={{ padding: '4px 16px', fontSize: 12, color: '#8c8c8c', cursor: 'pointer' }}>
            {showArchived ? <DownOutlined /> : <RightOutlined />} Arquivados ({archived.length})
          </div>
          {showArchived && archived.map(row)}
        </>
      )}
      <Modal
        open={!!nameModal}
        title={nameModal?.topic ? 'Mudar o nome do tópico' : 'Novo tópico'}
        okText="Guardar"
        cancelText="Cancelar"
        onOk={saveName}
        onCancel={() => setNameModal(null)}
        destroyOnClose
      >
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onPressEnter={saveName} placeholder="Nome do tópico" />
      </Modal>
    </div>
  );
}
