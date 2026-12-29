import { Badge } from '../ui/badge.tsx'
import { Input } from '../ui/input.tsx'
import { SelectField, SelectOption, SelectOptionGroup } from '../ui/select-field.tsx'
import { useState } from 'react'
import type { PublicProfile } from '@agent-workbench/protocol/api'

const providerNames: Record<string, string> = {
  openai: 'OpenAI Chat',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic',
  google: 'Google',
  compatible: 'OpenAI Compatible',
}
export function ModelPicker({
  profiles,
  value,
  disabled,
  onChange,
  label = '新会话模型',
  inputId = 'new-model',
}: {
  profiles: PublicProfile[]
  value: string
  disabled: boolean
  onChange: (id: string) => void
  label?: string
  inputId?: string
}) {
  const [query, setQuery] = useState('')
  const matches = profiles.filter((profile) =>
    [profile.label, profile.model, profile.provider, providerNames[profile.provider]].some(
      (field) => field?.toLowerCase().includes(query.trim().toLowerCase())
    )
  )
  const groups = new Map<string, PublicProfile[]>()
  for (const profile of profiles.filter(
    (profile) => profile.id === value || matches.includes(profile)
  )) {
    const group = groups.get(profile.provider) ?? []
    group.push(profile)
    groups.set(profile.provider, group)
  }
  const selected = profiles.find((profile) => profile.id === value)
  return (
    <div className="mb-2 text-xs text-muted-foreground">
      <label htmlFor={inputId}>{label}</label>
      {profiles.length > 1 && (
        <Input
          aria-label="搜索模型"
          placeholder="搜索名称、模型或 Provider..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="mt-1"
          disabled={disabled}
        />
      )}
      <SelectField
        id={inputId}
        aria-label={label}
        className="mt-1 text-foreground"
        value={value || undefined}
        placeholder="请选择模型"
        disabled={disabled}
        onValueChange={(nextValue) => onChange(nextValue)}
      >
        {[...groups.entries()].map(([provider, items]) => (
          <SelectOptionGroup key={provider} label={providerNames[provider] ?? provider}>
            {items.map((profile) => (
              <SelectOption key={profile.id} value={profile.id} disabled={!profile.available}>
                {profile.label}
                {profile.available ? '' : '（缺少凭据）'}
              </SelectOption>
            ))}
          </SelectOptionGroup>
        ))}
      </SelectField>
      {query && matches.length === 0 && <p className="mt-1">没有匹配模型</p>}
      {selected && (
        <div className="mt-1 flex flex-wrap gap-1" aria-label="模型能力">
          {selected.supportsImages && <Badge variant="outline">图片输入</Badge>}
          {selected.reasoning && <Badge variant="outline">推理档位</Badge>}
          {selected.contextWindow && (
            <Badge variant="outline">{selected.contextWindow.toLocaleString()} Token</Badge>
          )}
          {!selected.available && <span className="text-error">凭据缺失</span>}
        </div>
      )}
    </div>
  )
}
