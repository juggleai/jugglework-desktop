# desktop-window-chrome Specification

## Purpose

Define how the Windows desktop workspace integrates native window controls, branding, and navigation while preserving native window behavior and keeping application controls interactive.

## Requirements

### Requirement: Windows system controls share the application toolbar
The Windows desktop main window SHALL render the native minimize, maximize/restore, and close controls within the same vertical chrome as the application top toolbar rather than in a separate title bar.

#### Scenario: Main session window on Windows
- **WHEN** the main desktop window is created on Windows
- **THEN** Electron uses a native title-bar overlay with the same 44-pixel height as the application toolbar
- **AND** the title row reserves the top-right area for native caption buttons
- **AND** the main workspace actions appear at the top-right of the chat pane, outside the scrolling transcript

#### Scenario: Opening a side panel in the Windows workspace
- **WHEN** a user opens a side panel alongside the conversation
- **THEN** the panel and its divider extend to the top of the work surface beside the chat toolbar
- **AND** the toolbar does not add a second row of spacing above the transcript

#### Scenario: Native window behavior
- **WHEN** a user invokes minimize, maximize/restore, close, or Windows Snap Layout from the integrated controls
- **THEN** the operating system and Electron handle those controls natively
- **AND** the existing close-to-tray and protected-document close flows remain in effect

#### Scenario: Application theme changes
- **WHEN** the application switches between light and dark themes
- **THEN** the Windows title-bar overlay background and symbol colors update to match the corresponding application chrome

#### Scenario: Other desktop platforms
- **WHEN** the desktop main window runs on macOS or Linux
- **THEN** its existing title-bar and window-decoration behavior remains unchanged

### Requirement: Workspace branding and navigation align in the Windows shell
The Windows desktop workspace shell SHALL display the full JuggleWork name in the upper-left title-bar area without truncation and SHALL reserve space so the name does not cover title-bar controls.

#### Scenario: Navigating within the workspace shell
- **WHEN** a user switches workspace destinations or collapses the workspace sidebar on Windows
- **THEN** the full product name remains visible

#### Scenario: Expanded workspace sidebar at desktop width
- **WHEN** the workspace sidebar is expanded at desktop width on Windows
- **THEN** the center of the first navigation rail icon aligns vertically with the center of the workspace heading

### Requirement: Windows packages include a default runtime icon
The Windows desktop package SHALL include the default runtime icon for the main window and notification-area tray, in addition to the icon embedded in the executable.

#### Scenario: Starting the installed app without an organization icon
- **WHEN** the installed Windows app starts without a cached organization icon
- **THEN** the default JuggleWork icon is available to the window and tray
- **AND** closing the main window hides it when the tray is available, preserving a way to reopen it

### Requirement: Windows interactive controls stay clickable under the hidden title bar
Because the hidden Windows title bar makes `app-region` effective, the desktop app SHALL mark drag and no-drag regions identically on Windows and macOS.

#### Scenario: Navigation rail on Windows
- **WHEN** a user clicks a navigation rail destination such as Tasks, Plugins, Messages, Calendar, or Meetings on Windows
- **THEN** the click reaches the button instead of starting a window drag

### Requirement: No native hover tooltips on navigation and session rows
Navigation rail buttons and session list rows SHALL NOT expose native `title` tooltips, so Windows does not show a system tooltip on hover. Accessible names SHALL remain available through `aria-label`.

#### Scenario: Hovering on Windows
- **WHEN** a user hovers a navigation rail button or a session row on Windows
- **THEN** only the application's own tooltip, if any, is shown
- **AND** the cloud-docs navigation entry retains the application's tooltip, consistent with dev's restored DOM tooltip behavior
