const labels: Record<string, string> = {
  web_fetch: '读取网页',
  web_search: '联网搜索',
  ask_user: '向你提问',
  update_plan: '更新任务计划',
  replace_text: '修改文件',
  create_file: '创建文件',
  read_file: '读取文件',
  list_files: '列出文件',
  search_files: '搜索文件',
  glob_files: '查找文件',
  git_status: '检查 Git 状态',
  git_diff: '查看 Git 变更',
  project_command: '执行项目命令',
  project_tests: '发现项目测试',
  start_job: '启动后台命令',
  cancel_job: '停止后台命令',
  job_status: '查询后台命令',
  artifact_create: '创建产物',
  artifact_generate_document: '生成文档',
  artifact_update: '更新产物',
  artifact_read: '读取产物',
  artifact_list: '查看产物',
  delegate: '委派子任务',
  load_skill: '加载技能',
  search_memory: '查询记忆',
  read_context: '读取归档上下文',
  search_tools: '查找工具',
  read_project_rules: '读取项目规则',
  current_time: '查询时间',
}
export function toolLabel(name: string) {
  return labels[name] ?? name
}
export function toolInput(name: string, input: unknown) {
  if (!input || typeof input !== 'object') return undefined
  const value = input as Record<string, unknown>
  const field =
    name === 'web_fetch'
      ? 'url'
      : name === 'web_search'
        ? 'query'
        : ['replace_text', 'create_file', 'read_file'].includes(name)
          ? 'path'
          : ['list_files', 'glob_files', 'search_files'].includes(name)
            ? 'directory'
            : [
                  'project_command',
                  'start_job',
                  'load_skill',
                  'artifact_create',
                  'artifact_generate_document',
                ].includes(name)
              ? 'name'
              : name === 'delegate'
                ? 'task'
                : name.startsWith('artifact_')
                  ? 'id'
                  : undefined
  return field && typeof value[field] === 'string' ? (value[field] as string) : undefined
}
export function toolOutput(value: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    'type' in value &&
    ['text', 'json', 'error-text', 'error-json'].includes(String(value.type)) &&
    'value' in value
  )
    return value.value
  return value
}
export function toolStatus(state?: string) {
  return (
    (
      {
        'input-streaming': '正在生成工具参数',
        'input-available': '参数已生成，等待执行或授权',
        'approval-requested': '等待审批',
        'approval-responded': '审批已记录',
        'output-available': '已完成',
        'output-error': '失败',
        'output-denied': '已拒绝',
        interrupted: '结果待核实',
      } as Record<string, string>
    )[state ?? ''] ?? ''
  )
}
