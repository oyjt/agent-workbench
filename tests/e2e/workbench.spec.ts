import {test,expect,type Page} from '@playwright/test'
import {builtInThemes} from '@agent-workbench/protocol/theme'
import {mkdirSync} from 'node:fs'
async function screen(page:Page,name:string){
 if(process.env.AW_SCREENSHOTS){mkdirSync(process.env.AW_SCREENSHOTS,{recursive:true});await page.screenshot({path:process.env.AW_SCREENSHOTS+'/'+name+'.png'})}
}
async function start(page:Page){
 await page.goto('/')
 await expect(page.getByRole('textbox',{name:'输入消息'})).toBeEnabled({timeout:30_000})
}
async function askTool(page:Page){
 await page.getByRole('textbox',{name:'输入消息'}).fill('使用工具修改文件')
 await page.getByRole('button',{name:'发送消息'}).click()
 await expect(page.getByText('工具审批：replace_text')).toBeVisible({timeout:15000})
}
test('真实流式审批、切换主题不中断会话、持久用量与刷新',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 await start(page);await askTool(page)
 const id=await page.evaluate(()=>localStorage.getItem('aw-session'))
 await page.getByRole('button',{name:'主题设置'}).click()
 await page.getByRole('button',{name:'Dracula',exact:true}).click()
 await expect(page.locator('html')).toHaveAttribute('data-theme','dracula')
 await page.getByRole('button',{name:'应用主题'}).click()
 await expect(page.getByText('工具审批：replace_text')).toBeVisible()
 expect(await page.evaluate(()=>localStorage.getItem('aw-session'))).toBe(id)
 await screen(page,'01-approval-dark')
 // 让会话列表请求保持未完成，验证流式消息切换到权威历史时不会重复展示。
 let listPending=false
 let releaseList!:()=>void
 const listGate=new Promise<void>(resolve=>{releaseList=resolve})
 await page.route('**/api/sessions',async route=>{
  if(route.request().method()!=='GET'){await route.continue();return}
  listPending=true
  await listGate
  await route.continue()
 })
 try{
  await page.getByRole('button',{name:'批准',exact:true}).click()
  await expect.poll(()=>listPending,{timeout:15000}).toBe(true)
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  await expect(page.getByText('任务完成：已处理',{exact:true})).toHaveCount(1)
 }finally{releaseList()}
 // 等待请求真正通过及会话恢复可输入，再移除路由。
 await expect(page.getByRole('textbox',{name:'输入消息'})).toBeEnabled()
 await page.unroute('**/api/sessions')
 await expect(page.getByText('任务完成：已处理',{exact:true})).toBeVisible({timeout:15000})
 await page.getByRole('button',{name:'Token 用量'}).click()
 await expect(page.getByRole('heading',{name:'Token 与缓存'})).toBeVisible()
 await expect(page.getByText('已返回用量 2/2 次',{exact:false})).toBeVisible()
 await expect(page.getByText('60.0%',{exact:true})).toBeVisible()
 await screen(page,'02-usage-metrics')
 await page.reload();await expect(page.getByText('任务完成：已处理',{exact:true})).toBeVisible()
 await expect(page.locator('html')).toHaveAttribute('data-theme','dracula')
 expect(errors).toEqual([])
})
test('自定义主题预览、JSON 导入导出、非法 CSS 拒绝与持久化',async({page})=>{
 await start(page)
 const id=await page.evaluate(()=>localStorage.getItem('aw-session'))
 await page.getByRole('button',{name:'主题设置'}).click()
 const valid={...builtInThemes[0],id:'custom-e2e',name:'E2E 自定义',tokens:{...builtInThemes[0].tokens,primary:'#123456'}}
 const input=page.getByLabel('导入主题文件')
 await input.setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...valid,tokens:{...valid.tokens,primary:'url(https://evil.test)'}}))})
 await expect(page.getByRole('alert')).toBeVisible()
 await input.setInputFiles({name:'theme.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(valid))})
 await expect(page.getByRole('textbox',{name:'自定义主题名称'})).toHaveValue(valid.name)
 await expect(page.locator('html')).toHaveAttribute('data-theme','custom-e2e')
 await page.getByRole('button',{name:'保存自定义主题'}).click()
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出当前'}).click()
 expect((await download).suggestedFilename()).toBe('custom-e2e.json')
 await screen(page,'03-theme-manager')
 await page.keyboard.press('Escape')
 await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','custom-e2e')
 expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--primary').trim())).toBe('#123456')
 expect(await page.evaluate(()=>localStorage.getItem('aw-session'))).toBe(id)
})
test('移动端统一会话计划，刷新后持久展示，无横向溢出',async({page})=>{
 await page.setViewportSize({width:390,height:844});await start(page)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 await page.getByRole('button',{name:'打开侧栏'}).click()
 await expect(page.getByRole('button',{name:'新对话'})).toBeVisible()
 await page.getByRole('button',{name:'关闭侧栏'}).click()
 await page.getByRole('textbox',{name:'输入消息'}).fill('生成执行计划')
 await page.getByRole('button',{name:'发送消息'}).click()
 await expect(page.getByRole('button',{name:/执行计划 · 1\/2/})).toBeVisible({timeout:20000})
 await page.reload()
 await expect(page.getByRole('button',{name:/执行计划 · 1\/2/})).toBeVisible()
 await screen(page,'04-mobile-plan')
})

test('选择新会话模型、刷新后保留原会话模型',async({page})=>{
 await start(page)
 const original=await page.evaluate(()=>localStorage.getItem('aw-session'))
 await page.getByRole('combobox',{name:'新会话模型'}).selectOption('secondary')
 await page.getByRole('button',{name:'新对话'}).click()
 await expect(page.locator('#model')).toContainText('compatible / browser-secondary')
 const selected=await page.evaluate(()=>localStorage.getItem('aw-session'))
 expect(selected).not.toBe(original)
 await page.reload()
 await expect(page.locator('#model')).toContainText('compatible / browser-secondary')
 expect(await page.evaluate(()=>localStorage.getItem('aw-session'))).toBe(selected)
})

test('真实后台命令审批、状态刷新及输出持久化',async({page})=>{
 await start(page)
 await page.getByRole('textbox',{name:'输入消息'}).fill('后台检查')
 await page.getByRole('button',{name:'发送消息'}).click()
 await expect(page.getByText('工具审批：start_job')).toBeVisible({timeout:15000})
 await page.getByRole('button',{name:'批准',exact:true}).click()
 await expect(page.getByText('check · succeeded',{exact:true})).toBeVisible({timeout:15000})
 await page.getByText('check · succeeded',{exact:true}).click()
 await expect(page.getByText(/browser-job-ok/)).toBeVisible()
 await page.reload()
 await expect(page.getByText('check · succeeded',{exact:true})).toBeVisible()
})

test('内置风格与模式独立切换，真实流式 Markdown 与安全渲染',async({page})=>{
 const errors:string[]=[]; const remote:string[]=[]
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().includes('evil.example'))remote.push(r.url())})
 await start(page)
 await page.getByRole('button',{name:'主题设置'}).click()
 await page.getByRole('button',{name:'Claude 风格',exact:true}).click()
 await page.getByRole('button',{name:'深色',exact:true}).click()
 await expect(page.locator('html')).toHaveAttribute('data-theme','claude-dark')
 await page.getByRole('button',{name:'应用主题'}).click()
 await page.getByRole('textbox',{name:'输入消息'}).fill('展示 Markdown')
 await page.getByRole('button',{name:'发送消息'}).click()
 await expect(page.getByRole('heading',{name:'Markdown 验证'})).toBeVisible({timeout:20000})
 await expect(page.getByRole('table')).toBeVisible()
 await expect(page.getByText('const result = 42',{exact:false})).toBeVisible()
 await expect(page.locator('.katex')).toBeVisible({timeout:20000})
 await expect(page.getByRole('img',{name:'Mermaid chart'})).toBeVisible({timeout:20000})
 await expect(page.getByText('远程图片',{exact:false})).toBeVisible()
 expect(remote).toEqual([])
 expect(errors).toEqual([])
 await screen(page,'05-markdown-claude')
 await page.reload()
 await expect(page.getByRole('heading',{name:'Markdown 验证'})).toBeVisible()
 await expect(page.locator('html')).toHaveAttribute('data-theme','claude-dark')
})
