# Desktop organization branding

## Purpose

Apply organization branding without interrupting entry to the desktop workspace.

## Requirements

### Requirement: Organization branding does not require an onboarding restart on Windows or macOS
The desktop app SHALL apply organization branding to the running application where possible and SHALL use saved branding settings to apply deferred changes at the next normal launch.

#### Scenario: Brand settings cannot be fully applied live
- **WHEN** a user completes organization onboarding on Windows or macOS and some branding cannot be applied to the running app
- **THEN** the user enters the workspace without a branding restart prompt
- **AND** software update restart prompts remain available through the updater
