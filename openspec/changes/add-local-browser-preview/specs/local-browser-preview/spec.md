## ADDED Requirements

### Requirement: 地址栏本地 HTML 预览
桌面内置浏览器 SHALL 支持通过工具面板启动页的网址框或浏览器标签页的地址栏，在本地会话打开授权范围内的 `file://` HTML 和同一授权根内的相对静态资源。

#### Scenario: 本地项目网页
- **WHEN** 用户在本地会话输入工作区内 HTML 的文件 URL
- **THEN** 同一标签显示 HTML，并加载符合授权的相对资源，无需额外服务器

#### Scenario: 越权或远程请求
- **WHEN** 远程会话、普通网页或越出授权根的路径试图打开本机文件
- **THEN** 拒绝，不向该页面或会话交付文件内容

#### Scenario: 桌面进程未加载本地预览
- **WHEN** 用户提交 `file://` URL，但桌面进程没有本地预览入口
- **THEN** 显示失败提示，不将文件 URL 转换成 HTTP 或 HTTPS 地址
