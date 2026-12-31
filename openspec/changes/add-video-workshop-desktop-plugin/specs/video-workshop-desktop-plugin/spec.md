## Purpose
Allow desktop users to independently install and manage Video Workshop without tying their project data to a plugin installation.

## ADDED Requirements

### Requirement: Signed Video Workshop plugin
Desktop SHALL enable Video Workshop only from a valid, compatible local installation of the signed plugin.

#### Scenario: Video Workshop is installed
- **WHEN** the user installs and verifies a compatible Video Workshop package
- **THEN** the workshop and chat entry become available under the localized name 视频动效工坊

#### Scenario: Video Workshop is removed
- **WHEN** the user uninstalls the plugin
- **THEN** new operations are unavailable and existing project files are preserved

### Requirement: Shared workshop and editable animation cuts
Desktop SHALL support reference video recreation and standalone animation in one workshop.

#### Scenario: Insert or edit an animation within the same session
- **WHEN** the user inserts a verified HTML animation or double-clicks a linked cut
- **THEN** the editor uses the film timeline in the same tab and preserves the source revision without requiring an MP4 export

#### Scenario: Export a mixed storyboard
- **WHEN** the user confirms export of a film containing HTML cuts and existing media
- **THEN** the renderer resolves the pinned revisions, preserves cut timing and removes temporary renders after composition

#### Scenario: Open an existing project
- **WHEN** the storyboard contains previously imported MP4 animations
- **THEN** the user can preview and export those cuts without converting them to HTML
