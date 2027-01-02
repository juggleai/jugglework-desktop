import { soundGrants, soundPluginId, soundVersion } from "./juggle3DDeclaration.mjs";

function confirmation(operation, mode, zh, count) {
  if (operation === "design-remote" && mode === "voice-design") {
    if (!Number.isInteger(count) || count < 1 || count > 3) return null;
    return zh ? {
      message: `在服务商处创建 ${count} 个候选音色？`,
      detail: `将向服务商发送声音描述和试听文本，创建 ${count} 个远端音色，每个候选都可能产生费用。系统会自动请求清理未保存的音色。若无法确认清理结果，音色可能仍被保留，需要联系服务商核查。`,
      action: "创建并试听",
    } : {
      message: `Create ${count} voice ${count === 1 ? "candidate" : "candidates"} with the provider?`,
      detail: `The provider will receive the voice description and preview text to create ${count} remote ${count === 1 ? "voice" : "voices"}. Each candidate may incur charges. The app will automatically request deletion of unsaved voices. If deletion is unconfirmed, voices may remain on the provider’s servers and you may need to check with the provider.`,
      action: "Create and preview",
    };
  }
  if (operation === "save-remote" && mode === "voice-design") return zh ? {
    message: "保留选中的远端音色？",
    detail: "本地仅保留所选音色的服务端 ID，不上传音频或文本。服务商会保留该音色，系统将请求删除其他候选音色。请确认你有权保存和使用该音色。",
    action: "已获授权，保留所选音色",
  } : {
    message: "Keep the selected remote voice?",
    detail: "Only the selected voice’s server ID will be kept locally. No audio or text will be uploaded. The provider will retain this voice and will be asked to delete the other candidates. Confirm you have permission to save and use this voice.",
    action: "I have permission — keep selected voice",
  };
  if (operation === "clone-remote" && mode === "voice-clone") return zh ? {
    message: "上传录音并在服务商处克隆音色？",
    detail: "将向服务商上传录音和试听文本，创建远端克隆音色并生成试听，可能产生费用。请确认这是你本人的声音，或已获得说话人明确授权用于上传和克隆。保存需另行确认。系统会自动请求清理未保存的音色，清理失败时音色可能仍由服务商留存，需联系服务商核查。",
    action: "已获授权，上传并克隆",
  } : {
    message: "Upload a recording and clone this voice with the provider?",
    detail: "The provider will receive the recording and preview text to create a remote clone and generate a preview. Charges may apply. Confirm this is your voice or you have the speaker’s explicit permission to upload and clone it. Saving requires separate confirmation. The app will automatically request deletion of an unsaved clone. If deletion fails, the provider may retain the voice and you may need to check with them.",
    action: "I have permission — upload and clone",
  };
  if (operation === "clone" && mode === "voice-clone") return zh ? {
    message: "上传声音样本并克隆音色？",
    detail: "将向服务商上传录音、参考文本和试听文本，创建临时音色并生成试听，可能产生费用。保存音色需另行确认。请确认这是你本人的声音，或已获得本人明确授权用于上传和克隆。",
    action: "已获授权，上传并克隆",
  } : {
    message: "Upload a recording and clone this voice?",
    detail: "The provider will receive the recording, transcript and preview text to create a temporary voice and generate a preview. Charges may apply. Saving requires separate confirmation. Confirm this is your voice or you have the speaker’s explicit permission to upload and clone it.",
    action: "I have permission — upload and clone",
  };
  if (operation === "save" && (mode === "voice-clone" || mode === "voice-design")) {
    const design = mode === "voice-design";
    return zh ? {
      message: design ? "上传并保存选中的设计音色？" : "保存克隆音色？",
      detail: (design ? "将向服务商上传选中的试听音频和文本以注册音色，可能产生费用。" : "将保留服务商已创建的克隆音色。") +
        "服务商会保存音色，本地会保存名称和音色引用，供后续语音合成。请确认你有权保存和使用该音色。",
      action: design ? "已获授权，上传并保存" : "已获授权，保存音色",
    } : {
      message: design ? "Upload and save the selected voice design?" : "Save this cloned voice?",
      detail: (design ? "The selected preview audio and text will be uploaded for enrollment. Charges may apply. " : "The existing clone will be retained. ") +
        "The provider will store the voice. Its name and reference will be saved locally for future speech synthesis. Confirm you have permission to save and use it.",
      action: design ? "I have permission — upload and save" : "I have permission — save voice",
    };
  }
  if (operation === "remove") return zh ? {
    message: "删除已保存的音色？",
    detail: "将停用本地音色并请求服务商删除该音色。删除后无法再用它合成语音，已生成的音频文件会保留。",
    action: "确认删除",
  } : {
    message: "Remove this saved voice?",
    detail: "The local voice will be disabled and the provider will be asked to delete it. It will no longer be available for speech synthesis. Existing audio files will be kept.",
    action: "Remove voice",
  };
  return null;
}

const validLabel = value => typeof value === "string" && value.trim() && value.length <= 256 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

export function createSoundConfirmation({ getOwner, workshopAllowed, getLocale, showMessageBox }) {
  return async (input, signal) => {
    try {
      const { operation, mode, model: { providerID, modelID } } = input;
      if (signal.aborted || !validLabel(providerID) || !validLabel(modelID) || !validLabel(mode)) return false;
      const zh = getLocale().startsWith("zh");
      const copy = confirmation(operation, mode, zh, input.count);
      const owner = getOwner();
      if (!copy || !owner || owner.isDestroyed()) return false;
      const frame = owner.webContents.mainFrame;
      // workshopAllowed checks the trusted URL, policy and verified installation.
      // A click is valid only in the same main frame and with both grants still live.
      const active = () => !signal.aborted && owner === getOwner() && !owner.isDestroyed() &&
        !owner.webContents.isDestroyed() && frame && frame === owner.webContents.mainFrame;
      const authorized = async () => {
        for (const grant of soundGrants) {
          if (!active() || await workshopAllowed(soundPluginId, soundVersion, grant) !== true) return false;
        }
        return active();
      };
      if (!await authorized() || !active()) return false;
      const { response } = await showMessageBox(owner, {
        type: "warning", signal, defaultId: 0, cancelId: 0,
        message: copy.message,
        detail: `${copy.detail}\n\n${zh ? "服务商 / 模型" : "Provider / model"}: ${JSON.stringify(providerID)} / ${JSON.stringify(modelID)}`,
        buttons: [zh ? "取消" : "Cancel", copy.action],
      });
      return response === 1 && await authorized() && active();
    } catch {
      return false;
    }
  };
}
