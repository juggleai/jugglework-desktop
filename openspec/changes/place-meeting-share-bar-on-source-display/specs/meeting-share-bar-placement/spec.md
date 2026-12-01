## ADDED Requirements

### Requirement: 按实际共享源摆放控制栏

Windows 和 macOS Desktop SHALL 在整屏或单窗共享发布成功后，将共享控制栏放在来源所在物理显示器工作区的底部居中，保留原有边距。对于横跨显示器的窗口，Desktop SHALL 选择交叠面积最大的显示器。该行为 SHALL NOT 改变白板、非共享小窗、Windows 虚拟桌面或 macOS Spaces 的行为。

#### Scenario: 会议和共享内容在不同屏幕

- **WHEN** 用户在 A 屏开会并成功共享 B 屏整屏或 B 屏上的窗口
- **THEN** 共享控制栏位于 B 屏工作区底部

#### Scenario: 定位不可用

- **WHEN** 无法可靠定位共享源，或控制栏所在屏幕断开
- **THEN** 控制栏回退至会议所在的可用屏幕，否则使用主屏幕，共享不中断

#### Scenario: 用户手动拖动控制栏

- **WHEN** 用户在一次共享期间移动控制栏
- **THEN** 焦点切换、源窗口移动和迟到的定位结果均不覆盖手动位置
- **AND** 下一次开始共享或切换来源时重新定位
