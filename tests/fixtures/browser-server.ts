import { mkdtemp, mkdir, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { startWebModel, fixtureText } from './web-model.ts'
const dir = await mkdtemp(join(tmpdir(), 'aw-browser-'))
await writeFile(join(dir, 'sample.txt'), fixtureText)
await mkdir(join(dir, 'reference-fixture'), { recursive: true })
await writeFile(
  join(dir, 'reference-fixture', 'index.ts'),
  'export const fixture = "reference-browser-v1"\n'
)
await writeFile(join(dir, 'reference-fixture', 'queue.txt'), 'reference-queue-v1')

await writeFile(
  join(dir, 'history-large.txt'),
  '真实工具输出标记\n' + 'history payload line\n'.repeat(3000) + '真实归档尾部标记'
)
const provider = await startWebModel()
const profiles = join(dir, 'models.json')
await writeFile(
  profiles,
  JSON.stringify({
    default: 'browser',
    profiles: [
      {
        id: 'browser',
        provider: 'compatible',
        model: 'browser-mock',
        contextWindow: 128000,
        supportsImages: true,
        reasoning: { style: 'deepseek', levels: ['none', 'high', 'max'] },
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_BROWSER_KEY',
      },
      {
        id: 'secondary',
        provider: 'compatible',
        model: 'browser-secondary',
        contextWindow: 128000,
        supportsImages: true,
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_BROWSER_KEY',
      },
      {
        id: 'tiny-window',
        provider: 'compatible',
        model: 'small-window-fixture',
        contextWindow: 1024,
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_BROWSER_KEY',
      },
      {
        id: 'unknown-window',
        provider: 'compatible',
        model: 'unknown-window-fixture',
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_BROWSER_KEY',
      },
      {
        id: 'native-fixture',
        label: '原生搜索测试模型',
        provider: 'openai-responses',
        model: 'gpt-5',
        contextWindow: 128000,
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_BROWSER_KEY',
      },
    ],
  })
)
const skills = join(dir, 'skills'),
  mcpConfig = join(dir, 'mcp.json'),
  mcpInstall = join(dir, 'mcp-install.json')
await mkdir(join(skills, 'browser-skill'), { recursive: true })
await mkdir(join(skills, 'invalid-skill'), { recursive: true })
await mkdir(join(skills, 'document-generation'), { recursive: true })
await copyFile(
  'skills/document-generation/SKILL.md',
  join(skills, 'document-generation', 'SKILL.md')
)
await writeFile(
  join(skills, 'browser-skill', 'SKILL.md'),
  '---\nname: browser-skill\ndescription: 浏览器技能校验\n---\n技能正文 <script>doNotExecute()</script>'
)
await writeFile(join(skills, 'invalid-skill', 'SKILL.md'), '无元数据')
await writeFile(
  mcpConfig,
  JSON.stringify({
    servers: [
      {
        name: 'fixture',
        transport: 'stdio',
        command: process.execPath,
        args: [fileURLToPath(new URL('./management-mcp.ts', import.meta.url))],
        env: {},
      },
      {
        name: 'reference-fixture',
        transport: 'stdio',
        command: process.execPath,
        args: [fileURLToPath(new URL('./reference-mcp.ts', import.meta.url))],
        env: {},
      },
      // 真实缺失的可信外部命令：浏览器应显示不可用，不得阻塞服务。
      { name: 'broken-fixture', transport: 'stdio', command: join(dir, 'missing-mcp'), env: {} },
    ],
  })
)
// 管理安装候选仅来自此本地可信清单；未暂存/重启前不会启动。
await writeFile(
  mcpInstall,
  JSON.stringify({
    servers: [
      {
        name: 'managed-fixture',
        transport: 'stdio',
        command: process.execPath,
        args: [fileURLToPath(new URL('./management-mcp.ts', import.meta.url))],
        env: {},
      },
    ],
  })
)
const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
  env: {
    ...process.env,
    AGENT_PROFILES_FILE: profiles,
    DUMMY_BROWSER_KEY: 'MOCK_KEY_ONLY',
    AGENT_PROFILE: '',
    AGENT_PORT: process.env.AW_E2E_PORT ?? '3218',
    AGENT_DATA_DIR: dir,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'browser-mock',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_KEY_ONLY',
    AGENT_PERMISSIONS: '',
    AGENT_WORKSPACE: dir,
    AGENT_WORKSPACE_MODE: 'edit',
    AGENT_TRUST_WORKSPACE_COMMANDS: '1',
    AGENT_COMMAND_ISOLATION: 'trusted',
    AGENT_WORKSPACE_COMMANDS: JSON.stringify({
      check: [process.execPath, '-e', 'setTimeout(()=>console.log("browser-job-ok"),700)'],
      progress_probe: [
        process.execPath,
        '-e',
        'setTimeout(()=>console.log("progress-probe-ok"),2000)',
      ],
    }),
    AGENT_SEARCH_PROVIDER: 'native',
    AGENT_MCP_CONFIG: mcpConfig,
    AGENT_MCP_INSTALL_FILE: mcpInstall,
    AGENT_SKILLS_DIR: skills,
    AGENT_EXTENSIONS: '',
    AGENT_TRUST_LOCAL_EXTENSIONS: '',
    AGENT_PRESET: 'general',
    AGENT_CONTEXT_WINDOW: '',
  },
  stdio: 'inherit',
})
let stopping = false
async function close() {
  if (stopping) return
  stopping = true
  if (child.exitCode === null) child.kill('SIGTERM')
  await provider.close()
  await rm(dir, { recursive: true, force: true })
  process.exit(0)
}
child.on('exit', (code) => {
  if (!stopping) {
    process.exitCode = code ?? 1
    void close()
  }
})
process.on('SIGINT', () => void close())
process.on('SIGTERM', () => void close())
