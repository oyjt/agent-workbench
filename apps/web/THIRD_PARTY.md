# 第三方 UI 组件
- shadcn/ui 官方 registry new-york-v4：Button、Dialog、Collapsible、Select、Input、Textarea、Checkbox、RadioGroup、Table、Badge、DropdownMenu、Popover、Tabs、Label，MIT。https://ui.shadcn.com/r/styles/new-york-v4/button.json ，其他组件使用同目录对应 kebab-case JSON。组件源码入库，沿用项目已有 Radix；本地适配 import、语义主题、尺寸与溢出边界。SelectField 是本项目对空值、分组和紧凑场景的薄适配层。
- Vercel AI Elements Task，官方 registry https://elements.ai-sdk.dev/api/registry/task.json ，基于上游 `3f8282d135ca36a51120a3400c9ff5e12bc1dc51`，Apache-2.0（见上游 LICENSE）；按实际 Workflow 计划/进度展示，不构造虚假工具调用。仅调整本地 import。
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Copyright 2023 Vercel, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.