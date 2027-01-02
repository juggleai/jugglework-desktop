import type { Draft, Mode } from "./project";
import type { Model, Voice } from "./form";
import type { readSample } from "./player";

export type Sample = Awaited<ReturnType<typeof readSample>> & { fileName:string; modelKey:string };
export type Ref = Model["ref"];
export type Job = {
  jobId:string; clientRequestId:string; mode:Mode; model:Ref; status:string; createdAt:number; expiresAt?:number;
  candidates?:{candidateId:string; status:string}[]; artifact?:{path:string}; error?:{message:string;code:string};
};
export type Asset = {path:string; bytes:number; createdAt:number; modelID:string};
export type AudioClient = {
  models(mode:Mode):Promise<{models:Model[]}>;
  voices(model:Ref,mode:Mode):Promise<{items:Voice[]}>;
  generate(input:Record<string,unknown>):Promise<{job:Job}>;
  jobs():Promise<{items:Job[]}>;
  job(id:string):Promise<{job:Job}>;
  cancel(id:string):Promise<{job:Job}>;
  assets():Promise<{items:Asset[]}>;
  preview(path:string):Promise<ArrayBuffer>;
  audition(jobId:string,candidateId?:string):Promise<ArrayBuffer>;
  saveVoice(input:Record<string,unknown>):Promise<{voiceRef:string;model:Ref}>;
  discardAudition(jobId:string):Promise<unknown>;
  removeVoice(ref:string):Promise<unknown>;
};
export const keyOf = (ref:Ref) => JSON.stringify([ref.providerID,ref.modelID]);
export const modes:Mode[] = ["text-to-speech","voice-clone","voice-design"];
export const names = {"text-to-speech":"语音合成","voice-clone":"声音克隆","voice-design":"声音设计"};
export const label:Record<string,string> = {queued:"等待处理",awaiting_approval:"等待授权",submitting:"正在生成",publishing:"保存音频",preview_ready:"可试听",saving:"保存中",succeeded:"已完成",cancelled:"已取消",stopped_locally:"已停止等待",failed:"失败",submission_unknown:"受理状态未知，请勿重复提交",expired:"已过期",ready:"可试听",running:"生成中"};
export const running = (j:Job) => ["queued","awaiting_approval","submitting","publishing","saving"].includes(j.status);
export const cancellable = (j:Job) => ["queued","awaiting_approval","submitting"].includes(j.status);
// Never rely on polling alone to release private audio: the bridge may go offline.
export function expireAuditions(jobs:Job[], now:number) {
  return jobs.map(j=>j.status==="preview_ready" && !(Number.isFinite(j.expiresAt) && j.expiresAt!>now)
    ? {...j,status:"expired"} : j);
}
export const letter = (index:number) => String.fromCharCode(65+index);
export function request(d:Draft,model:Model,clientRequestId:string,sample?:Sample,referenceText?:string) {
  if (!model.modes.includes(d.mode) || keyOf(model.ref)!==d.modelKey) throw Error("invalid_model");
  const common = {mode:d.mode,model:model.ref,clientRequestId,language:d.language};
  if (d.mode==="text-to-speech") return {...common,text:d.text,voiceRef:d.voiceRef,format:d.format,speed:d.speed};
  if (d.mode==="voice-design") return {...common,description:d.description,sampleText:d.sampleText,candidateCount:d.candidateCount};
  const remote=model.protocol==="bailian-cosyvoice" || model.protocol==="minimax-speech";
  if (!sample || sample.modelKey!==d.modelKey || (!remote && !referenceText?.trim())) throw Error("missing_sample");
  return {...common,sampleText:d.sampleText,...(!remote && {referenceText}),sample:{mime:sample.mime,base64:sample.base64}};
}
