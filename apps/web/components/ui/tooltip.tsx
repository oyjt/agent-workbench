import type { ReactElement } from 'react'
import { Tooltip as TooltipPrimitive } from 'radix-ui'

/** 仅为需要解释的图标按钮补充鼠标与键盘提示；按钮自身仍保留可访问名称。 */
export function Tooltip({ text, children }: { text: string; children: ReactElement }) {
  return (
    <TooltipPrimitive.Provider delayDuration={300}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            sideOffset={5}
            className="z-50 rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground shadow-md"
          >
            {text}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  )
}
