# Spec Delta

## REMOVED Requirements

### Requirement: 工作区游戏入口

**Reason**: 该能力编号含有上游产品名，本变更把内部命名统一为 `jugglegame`，同一可观察行为由 `desktop-jugglegame` 承接。

**Migration**: 用户可见行为不变；路由 `/workspace/:id/opengame` 重定向到 `/workspace/:id/jugglegame`，本地保存的导航固定项与扩展开关按值映射迁移。

### Requirement: 隔离试玩与离线交互

**Reason**: 同上，能力编号随命名迁移，试玩与导出行为由 `desktop-jugglegame` 承载并扩展为手动试玩、自动试玩、规则模拟与校验后导出。

**Migration**: 原有「保存船速后重新打开并导出」场景在 `desktop-jugglegame` 中保留，工程目录从 `<workspace>/OpenGame/` 迁移到 `<workspace>/JuggleGame/`。
