## ADDED Requirements

### Requirement: Per-model image generation modes
The desktop SHALL let members choose image as a custom model ID's exclusive model type, configure text-to-image, image-to-image, and multi-image-to-image through a mode multi-select, and preserve those capabilities across edits.

#### Scenario: Provider mixes text and image models
- **WHEN** a custom provider contains an ordinary text model and a separate image model
- **THEN** only the image model receives image-generation metadata and a generation-only image model is omitted from the session chat picker

#### Scenario: Member configures multiple image modes
- **WHEN** the member enables one or more image modes for a model
- **THEN** the model list displays each enabled mode and the saved model contains matching explicit capability flags

#### Scenario: Member creates an image model
- **WHEN** the member changes a new model from the default text type to image
- **THEN** text-to-image, image-to-image, and multi-image-to-image are all selected by default and text/video-only configuration fields are hidden

### Requirement: Provider-neutral configured image invocation
The image-generation extension SHALL discover configured ready image models and SHALL support text-to-image, image-to-image, and multi-image-to-image without silently ignoring reference images.

#### Scenario: Text-to-image uses the generations route
- **WHEN** a ready OpenAI-style model receives a text-to-image request
- **THEN** JuggleWork calls `/images/generations` with the configured provider base URL, credential, model ID, and prompt

#### Scenario: Single or multiple references use the edits route
- **WHEN** a ready model receives image-to-image or multi-image-to-image input
- **THEN** JuggleWork validates every workspace image and submits all references to `/images/edits`

#### Scenario: No compatible model exists
- **WHEN** no configured ready model supports the requested image mode
- **THEN** JuggleWork returns an explicit no-model result and does not fall back to text generation or ignore references

#### Scenario: Local model group lives in global OpenCode config
- **WHEN** a member configures an image model in the desktop global `opencode.jsonc` and no runtime provider patch duplicates it
- **THEN** image discovery merges global and runtime configuration and reports that local model

#### Scenario: Organization image model uses a reserved gateway declaration
- **WHEN** an image model declares its cloud-row `JUGGLEWORK_GATEWAY_KEY_*` reference and the active workspace owns a matching current import baseline and mirror
- **THEN** image discovery reports the model ready and invocation re-resolves the workspace-owned mirror for that request

#### Scenario: Organization image mirror has no matching baseline
- **WHEN** the same mirror is visible in the user credential store but the active workspace has no matching import baseline
- **THEN** image discovery reports no ready model and does not use the mirror

#### Scenario: Image model status is returned publicly
- **WHEN** status or model listing returns configured image descriptors
- **THEN** every descriptor contains only explicitly allowed public identity, capability, and availability fields
- **AND** raw provider configuration, private fingerprints, and inline secrets are absent

### Requirement: Secure image artifacts
Generated images SHALL be validated by MIME type, file signature, size, workspace containment, and atomic-write rules before being returned as workspace artifacts.

#### Scenario: Provider returns base64 image data
- **WHEN** a provider returns a valid base64 PNG, JPEG, or WebP image
- **THEN** JuggleWork validates and writes it under the current workspace `artifacts/` directory

#### Scenario: Provider returns an unsafe URL or malformed image
- **WHEN** the result URL is non-HTTPS or the bytes do not match an allowed image signature
- **THEN** JuggleWork rejects the result without publishing an artifact

### Requirement: Composer image-generation mode
The desktop SHALL scope the explicit image-generation selection to one draft in the active conversation and leave the selected chat model unchanged.

#### Scenario: Ready image model enables the menu entry
- **WHEN** discovery returns a credential-ready image model, including an edit-only model
- **THEN** the add menu offers Image generation with model, aspect-ratio and style controls
- **AND** an edit-only selection requires compatible source images before submission

#### Scenario: Provider state changes while image generation is selected
- **WHEN** discovery is pending, failed or no longer contains the selected model
- **THEN** the composer preserves the draft and blocks generation until the selection is valid
- **AND** it never silently switches models or sends the prompt as ordinary chat

#### Scenario: Existing and new attachments
- **WHEN** a member enters image mode with attachments
- **THEN** existing images require confirmation and newly added images are selected by default
- **AND** the member can remove or reorder references before sending
- **AND** invalid, unconfirmed or incompatible attachments block submission

#### Scenario: Submit one draft
- **WHEN** the host accepts the request or the member queues the draft
- **THEN** the composer consumes that draft's image chip and restores ordinary chat without waiting for generation
- **AND** a subsequent completion cannot replace new draft content
- **AND** a validation failure before admission preserves the original draft

#### Scenario: Member exits image generation
- **WHEN** the member closes the chip before sending
- **THEN** the composer keeps the text and visible attachments, hides the controls and makes no request
- **AND** previous images remain available for edits in the conversation

### Requirement: Conversation image jobs
A capable workspace service SHALL persist an explicit image prompt as a user message without requesting a chat response and execute the validated image request independently of the chat run.

#### Scenario: Selected parameters are submitted deterministically
- **WHEN** the member submits zero, one or multiple ordered references
- **THEN** the service selects text generation, single-image editing or multi-image editing respectively, validates the selected model and reference content, maps the aspect ratio and applies style once
- **AND** a legacy host may use the existing tool instruction for text-only generation but cannot silently omit references

#### Scenario: Duplicate or interrupted submission
- **WHEN** a submission is replayed with the same request identifier and unchanged payload
- **THEN** at most one image generation is dispatched and one user message is persisted
- **AND** conflicting payloads are rejected
- **AND** after interruption the service reconciles a saved image by digest or reports an uncertain result without automatically resubmitting

#### Scenario: Continue an edit in ordinary chat
- **WHEN** the member requests an edit after explicit mode has ended
- **THEN** the agent receives ordered visible conversation image history and instructions to use the requested source or ask for clarification
- **AND** questions and critiques are to be answered without generating an image
- **AND** missing or changed references cannot be silently replaced by text generation

#### Scenario: Restore an edit or redo
- **WHEN** the member chooses Edit on a result or Redo on a previous task
- **THEN** Edit selects the result as the new reference and Redo restores the original prompt, parameters and ordered sources
- **AND** neither action submits until the member sends the draft

### Requirement: Generated image result presentation
The desktop SHALL present a successfully generated workspace image as a persistent inline transcript preview and SHALL let the member download it or save a copy to a chosen location.

#### Scenario: Image generation completes successfully
- **WHEN** a conversation job or `jugglework_image_generate` returns a validated image artifact
- **THEN** the completed task displays a thumbnail with the generated filename and model, clicking the thumbnail opens a larger preview, and the image also appears in the task artifact list

#### Scenario: Member exports a generated image
- **WHEN** the member chooses Download or Save as from the generated-image result
- **THEN** the desktop downloads the original artifact bytes or opens a native save dialog and writes an identical copy to the selected location

#### Scenario: Persisted artifact can no longer be loaded
- **WHEN** a transcript references a generated image that is missing or unreadable
- **THEN** the result shows a bounded load error without breaking the rest of the conversation
