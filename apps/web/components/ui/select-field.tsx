import type { ComponentProps, ReactNode } from 'react'
import { cn } from '../../lib/utils.ts'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from './select.tsx'

// Radix reserves the empty string for clearing a selection. Prefix all actual
// option values so the app's existing "" (inherit/default) stays selectable.
const encode = (value: string | number) => 'option:' + value

export function SelectField({
  value,
  onValueChange,
  children,
  disabled,
  className,
  compact = false,
  placeholder = '请选择',
  leading,
  ...props
}: Omit<ComponentProps<typeof SelectTrigger>, 'value' | 'onChange' | 'size'> & {
  value: string | number | undefined
  onValueChange: (value: string) => void
  compact?: boolean
  placeholder?: string
  leading?: ReactNode
}) {
  return (
    <Select
      value={value === undefined ? '' : encode(value)}
      disabled={disabled}
      onValueChange={(next) => onValueChange(next.slice('option:'.length))}
    >
      <SelectTrigger
        {...props}
        type="button"
        data-value={value}
        size={compact ? 'sm' : 'default'}
        className={cn(
          'w-full min-w-0 max-w-full text-foreground',
          compact &&
            'w-auto gap-1 border-transparent bg-transparent px-2 text-xs shadow-none hover:bg-accent dark:bg-transparent dark:hover:bg-accent',
          className
        )}
      >
        {leading}
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        sideOffset={4}
        collisionPadding={12}
        className="max-w-[calc(100vw-24px)]"
      >
        {children}
      </SelectContent>
    </Select>
  )
}

export function SelectOption({
  value,
  ...props
}: Omit<ComponentProps<typeof SelectItem>, 'value'> & { value: string | number }) {
  return (
    <SelectItem
      {...props}
      value={encode(value)}
      data-value={value}
      className={cn('whitespace-normal wrap-anywhere', props.className)}
    />
  )
}

export function SelectOptionGroup({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <SelectGroup>
      <SelectLabel>{label}</SelectLabel>
      {children}
    </SelectGroup>
  )
}
