import { tool } from 'ai'
import { z } from 'zod'
import { defineExtension } from '@agent-workbench/core/extensions/index'
/** 本地可信扩展示例：工具默认需审批，绝不绕过现有权限。 */
export default defineExtension({
  id: 'example',
  setup(api) {
    api.addPromptSection({
      id: 'guide',
      order: 100,
      text: '可按需使用已登记的示例 echo 工具；工具执行仍遵守审批规则。',
    })
    api.registerTool(
      'example_echo',
      tool({
        description: '返回明确提供的文本',
        inputSchema: z.object({ text: z.string().max(500) }).strict(),
        deferLoading: true,
        execute: async ({ text }) => ({ text }),
      })
    )
    api.registerCommand('echo', (args) => args)
    api.addContext('mode', () => '本次运行启用了本地示例扩展')
    api.registerUI('badge', 'Example 扩展已注册')
  },
})
