# Tomorrow React 组件

在页面引入 system.css，在根节点添加 tm 类。变量仅作用于该容器，品牌与间距沿用旧版色板，文字按钮使用深蓝保证对比度。原生页面无需加载 React。

- Button 默认为普通按钮，提交表单传 type="submit"，tone 可选 quiet 或 danger。
- Card 是 article，需要提供有意义的标题。
- Input 传 label、error 及标准输入属性，自动关联错误描述。
- Modal 通过条件渲染打开，传 title 和 onClose。使用原生 dialog 管理焦点、Esc 和背景隔离。
- Tabs 传 label、items（key、name、content）、value 和 onChange。方向键、Home、End 可切换。非活动面板卸载，保留草稿时将状态放到上层。
- Toast 常驻页面，传 message 和稳定的 onDismiss（如 useState 的 setter）。四秒后清空，重要错误请放在表单内。

运行 npm run e2e -- system.spec 可独立验证，无需服务端。
