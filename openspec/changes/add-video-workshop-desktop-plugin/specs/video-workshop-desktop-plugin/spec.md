## Purpose
Allow desktop users to independently install and manage Video Workshop without tying their project data to a plugin installation.

## ADDED Requirements

### Requirement: Signed Video Workshop plugin
Desktop SHALL enable Video Workshop only from a valid, compatible local installation of the signed plugin.

#### Scenario: Video Workshop is installed
- **WHEN** the user installs and verifies a compatible Video Workshop package
- **THEN** the workshop and chat entry become available under the localized name 视频工坊

#### Scenario: Video Workshop is removed
- **WHEN** the user uninstalls the plugin
- **THEN** new operations are unavailable and existing project files are preserved
