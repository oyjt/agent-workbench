# 开发约定

- 单包、模块化 TypeScript；Node.js 24、pnpm。
- 模型调用通过 Vercel AI SDK；Runtime 管控执行，Harness 提供工具和权限，CLI/Web 不直接调用 SDK。
- 中文文档、必要注释及用户提示；代码标识符使用英文。
- 不读取或提交真实密钥，测试使用 Mock 模型；本地 Web 不对外监听。
- 每阶段执行 pnpm check 后提交，不改写历史、不引入兼容层。
- 优先简单方案，未经实际需求不引入复杂框架。
