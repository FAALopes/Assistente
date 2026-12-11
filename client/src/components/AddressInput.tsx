import { useState } from 'react';
import { Select } from 'antd';
import { CloseOutlined } from '@ant-design/icons';

const FULL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

interface Props {
  value: string[];
  onChange: (v: string[]) => void;
  known: string[]; // addresses used before, most recent first
  exclude: string[]; // already in To / Cc
  onForget: (address: string) => void;
  placeholder?: string;
}

/** To / Cc field: free addresses, with the ones used before suggested while typing. */
export default function AddressInput({ value, onChange, known, exclude, onForget, placeholder }: Props) {
  const [search, setSearch] = useState('');
  const typed = search.trim().toLowerCase();
  const taken = new Set(exclude.map((a) => a.toLowerCase()));
  const matches = typed ? known.filter((a) => a.includes(typed) && !taken.has(a)).slice(0, 10) : [];

  return (
    <Select
      mode="tags"
      suffixIcon={null}
      style={{ flex: 1, minWidth: 0 }}
      value={value}
      onChange={(v) => { setSearch(''); onChange(v); }}
      onSearch={setSearch}
      onBlur={() => setSearch('')}
      open={matches.length > 0}
      onDropdownVisibleChange={(o) => { if (!o) setSearch(''); }}
      tokenSeparators={[',', ';', ' ']}
      placeholder={placeholder}
      options={matches.map((a) => ({ value: a, label: a }))}
      filterOption={(_input, opt) => matches.includes(String(opt?.value))}
      // What is being typed is also an option: it goes last, so that Enter picks the first
      // suggestion, unless it is already a complete address
      filterSort={(a, b) => {
        const rank = (o: { value?: unknown }) => {
          const i = matches.indexOf(String(o.value));
          return i >= 0 ? i : FULL.test(typed) ? -1 : matches.length;
        };
        return rank(a) - rank(b);
      }}
      optionRender={(o) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{String(o.value)}</span>
          {matches.includes(String(o.value)) && (
            <CloseOutlined
              title="Esquecer este endereço"
              style={{ fontSize: 11, color: '#8c8c8c' }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.stopPropagation(); onForget(String(o.value)); }}
            />
          )}
        </div>
      )}
    />
  );
}
