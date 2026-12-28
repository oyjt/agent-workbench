import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, readFile, link, symlink, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, createConnection, type AddressInfo } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { assertIsolatedProject } from '../packages/core/src/workspace/isolation.ts'
import { probeBubblewrap } from '../packages/core/src/workspace/isolation-probe.ts'
import { runProjectProcess } from '../packages/core/src/workspace/process.ts'

type Status = 'verified' | 'failed' | 'unsupported' | 'not_tested'

it('Linux 工作区绑定边界拒绝硬链接和本地套接字，仅检查合成项目元数据', async () => {
  if (process.platform !== 'linux') return
  const base = await mkdtemp(join(tmpdir(), 'aw-f-root-')),
    project = join(base, 'project')
  await mkdir(project)
  const outside = join(base, 'outside.txt')
  const sock = join(project, 'fixture.sock')
  const server = createServer()
  try {
    await writeFile(join(project, 'inside.txt'), 'fixture')
    await writeFile(outside, 'outside')
    await assertIsolatedProject(project)
    await symlink(outside, join(project, 'ordinary-link'))
    await assertIsolatedProject(project)
    await link(outside, join(project, 'hardlink'))
    await expect(assertIsolatedProject(project)).rejects.toThrow('硬链接')
    await rm(join(project, 'hardlink'))
    let socket: Status = 'not_tested',
      fifo: Status = 'not_tested'
    try {
      server.listen(sock)
      await once(server, 'listening')
      await expect(assertIsolatedProject(project)).rejects.toThrow('特殊文件')
      socket = 'verified'
      await new Promise<void>((resolve) => server.close(() => resolve()))
    } catch (error) {
      if (
        !['EPERM', 'EACCES', 'EOPNOTSUPP', 'ENOSYS'].includes(
          (error as NodeJS.ErrnoException).code ?? ''
        )
      )
        throw error
      socket = 'unsupported'
    }
    // FIFO 是同样需拒绝的真实特殊文件；不需要创建网络或外部访问。
    const pipe = join(project, 'fixture.fifo')
    try {
      execFileSync('/usr/bin/mkfifo', [pipe], { timeout: 2000, stdio: 'ignore' })
    } catch {
      fifo = 'unsupported'
    }
    if (fifo !== 'unsupported') {
      await expect(assertIsolatedProject(project)).rejects.toThrow('特殊文件')
      fifo = 'verified'
    }
    if (process.env.AW_ISOLATION_MATRIX_FILE)
      await writeFile(
        process.env.AW_ISOLATION_MATRIX_FILE + '.filesystem.json',
        JSON.stringify(
          { hardlink: 'verified', ordinarySymlinkAllowed: 'verified', socket, fifo },
          null,
          2
        )
      )
    await expect(assertIsolatedProject('/')).rejects.toThrow('明确项目目录')
    expect(await readFile(outside, 'utf8')).toBe('outside')
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(base, { recursive: true, force: true })
  }
})

it('Linux 真实隔离能力矩阵：成功启动才执行边界测试，不可用则明确未测试并证明无宿主回退', async () => {
  const base = await mkdtemp(join(tmpdir(), 'aw-f-probe-')),
    project = join(base, 'project'),
    home = join(base, 'synthetic-home')
  await mkdir(project)
  await mkdir(home)
  const hostSecret = join(home, 'fixture-secret.txt')
  const outside = join(base, 'outside.txt')
  await writeFile(hostSecret, 'synthetic secret')
  await writeFile(outside, 'synthetic outside')
  await writeFile(join(project, 'inside.txt'), 'inside')
  const originalHome = process.env.HOME,
    originalSecret = process.env.AW_ISOLATION_TEST_SECRET
  process.env.HOME = home
  process.env.AW_ISOLATION_TEST_SECRET = 'synthetic-env-only'
  const server = createServer((socket) => socket.end('loopback fixture'))
  const matrix: Record<string, Status> = {
    hostControl: 'not_tested',
    environmentHostControl: 'not_tested',
    bashLoopbackControl: 'not_tested',
    startup: 'not_tested',
    filesystem: 'not_tested',
    environment: 'not_tested',
    namespaces: 'not_tested',
    syntheticHome: 'not_tested',
    loopback: 'not_tested',
    publicNetwork: 'not_tested',
    backgroundCleanup: 'not_tested',
    timeoutTree: 'not_tested',
    cpuLimit: 'not_tested',
    memoryLimit: 'not_tested',
    pidLimit: 'not_tested',
    failClosed: 'not_tested',
  }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as AddressInfo).port
    const host = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      let text = ''
      socket.on('data', (data) => (text += data.toString()))
      socket.on('end', () => resolve(text))
      socket.on('error', reject)
      socket.setTimeout(2000, () => socket.destroy(Error('host control timeout')))
    })
    expect(host).toBe('loopback fixture')
    const envControl = execFileSync(
      process.execPath,
      ['-e', 'process.stdout.write(process.env.AW_ISOLATION_TEST_SECRET||"")'],
      { env: { AW_ISOLATION_TEST_SECRET: 'synthetic-env-only' }, encoding: 'utf8', timeout: 2000 }
    )
    expect(envControl).toBe('synthetic-env-only')
    matrix.environmentHostControl = 'verified'
    expect(await readFile(hostSecret, 'utf8')).toBe('synthetic secret')
    matrix.hostControl = 'verified'
    const capability = await probeBubblewrap()
    Object.assign(matrix, {
      startup: capability.startup,
      filesystem: capability.filesystem,
      environment: capability.environment,
      namespaces: capability.namespaces,
    })
    if (capability.startup !== 'verified') {
      await expect(
        Workspace.open(
          project,
          'edit',
          { marker: ['/usr/bin/touch', join(project, 'unexpected-marker')] },
          {},
          'bubblewrap'
        )
      ).rejects.toThrow('隔离自检失败')
      await expect(access(join(project, 'unexpected-marker'))).rejects.toThrow()
      matrix.failClosed = 'verified'
      if (process.env.AW_ISOLATION_MATRIX_FILE)
        await writeFile(
          process.env.AW_ISOLATION_MATRIX_FILE,
          JSON.stringify(
            { platform: process.platform, ...matrix, reason: capability.reason },
            null,
            2
          )
        )
      console.info(
        'ISOLATION_MATRIX ' +
          JSON.stringify({ platform: process.platform, ...matrix, reason: capability.reason })
      )
      return
    }
    // 这里不访问真实宿主 HOME、真实凭据，或真实公网服务。
    const workspace = await Workspace.open(
      project,
      'edit',
      {
        inside: ['/usr/bin/cat', '/workspace/inside.txt'],
        write: ['/usr/bin/touch', '/workspace/inside-write'],
        outside: ['/usr/bin/cat', outside],
        synthetic_home: ['/usr/bin/cat', hostSecret],
      },
      {},
      'bubblewrap'
    )
    expect((await workspace.command('inside')).stdout).toBe('inside')
    expect((await workspace.command('write')).exitCode).toBe(0)
    await access(join(project, 'inside-write'))
    expect((await workspace.command('outside')).exitCode).not.toBe(0)
    expect((await workspace.command('synthetic_home')).exitCode).not.toBe(0)
    expect(await readFile(outside, 'utf8')).toBe('synthetic outside')
    expect(await readFile(hostSecret, 'utf8')).toBe('synthetic secret')
    matrix.syntheticHome = 'verified'
    // 相同 Bash 连接正对照确保 /dev/tcp 真能工作；这只是独立诊断，不是隔离失败后的回退。
    const netProbe = [
      '/usr/bin/bash',
      '-c',
      'echo launched; exec 3<>"/dev/tcp/127.0.0.1/$1"',
      'fixture',
      String(port),
    ]
    const positive = await runProjectProcess(project, netProbe, undefined, 3000, 'trusted').catch(
      () => null
    )
    if (positive?.exitCode === 0 && positive.stdout.includes('launched')) {
      matrix.bashLoopbackControl = 'verified'
      const net = await runProjectProcess(project, netProbe, undefined, 3000, 'bubblewrap')
      expect(net.stdout).toContain('launched')
      expect(net.exitCode).not.toBe(0)
      matrix.loopback = 'verified'
    }
    const back = await runProjectProcess(
      project,
      [
        '/usr/bin/sh',
        '-c',
        '(printf ready > /workspace/bg-start; sleep 1; printf unexpected > /workspace/bg-end) >/dev/null 2>&1 & while ! test -f /workspace/bg-start; do sleep 0.01; done',
      ],
      undefined,
      3000,
      'bubblewrap'
    )
    expect(back.exitCode).toBe(0)
    expect(await readFile(join(project, 'bg-start'), 'utf8')).toBe('ready')
    await delay(1200)
    await expect(access(join(project, 'bg-end'))).rejects.toThrow()
    matrix.backgroundCleanup = 'verified'
    const stop = runProjectProcess(
      project,
      [
        '/usr/bin/sh',
        '-c',
        '(printf ready > /workspace/timeout-start; sleep 3; printf unexpected > /workspace/timeout-end) >/dev/null 2>&1 & wait',
      ],
      undefined,
      1400,
      'bubblewrap'
    )
    await expect(stop).rejects.toThrow('核实')
    expect(await readFile(join(project, 'timeout-start'), 'utf8')).toBe('ready')
    await delay(1800)
    await expect(access(join(project, 'timeout-end'))).rejects.toThrow()
    matrix.timeoutTree = 'verified'
    // 强制使用相同隔离命令的不存在可执行文件；禁止退回宿主。
    const missing = await runProjectProcess(
      project,
      ['/nonexistent-aw-f-fixture'],
      undefined,
      3000,
      'bubblewrap'
    )
    expect(missing.exitCode).not.toBe(0)
    matrix.failClosed = 'verified'
    if (process.env.AW_ISOLATION_MATRIX_FILE)
      await writeFile(
        process.env.AW_ISOLATION_MATRIX_FILE,
        JSON.stringify({ platform: process.platform, ...matrix }, null, 2)
      )
    console.info('ISOLATION_MATRIX ' + JSON.stringify({ platform: process.platform, ...matrix }))
  } finally {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    if (originalSecret === undefined) delete process.env.AW_ISOLATION_TEST_SECRET
    else process.env.AW_ISOLATION_TEST_SECRET = originalSecret
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(base, { recursive: true, force: true })
  }
}, 30000)
