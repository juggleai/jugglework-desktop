import { useId, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { AudioLines, FileAudio, LoaderCircle, RefreshCw, RotateCcw, Search, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Player } from "./player";
import type { Draft, Editor, Mode } from "./project";

export type Model = {
  ref: { providerID: string; modelID: string };
  formats: string[];
  modes: Mode[];
  protocol: string;
  maxCandidates?: number;
  canSave?: boolean;
  synthesisModelID?: string;
};
export type Voice = { voiceRef: string; name: string; source: "preset" | "cloned" | "designed" };

type Props = {
  store: Editor;
  models: Model[];
  voices: Voice[];
  loading: boolean;
  sample?: { fileName: string; duration: number; bytes: ArrayBuffer };
  referenceText: string;
  setReference: (value: string) => void;
  pick: () => void;
  clearSample: () => void;
  submit: () => void;
  busy: boolean;
  reason: string;
  refresh: () => void;
};

const control = "min-w-0 w-full rounded-lg border bg-background p-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60";
const select = `${control} truncate`;
const hint = "text-xs leading-5 text-muted-foreground";
const warning = "text-xs leading-5 text-amber-800 dark:text-amber-300";
const modelLabels: Record<Mode, string> = { "text-to-speech": "配音模型", "voice-clone": "克隆模型", "voice-design": "设计模型" };
const languages: Record<string, string> = {
  zh: "中文", en: "英语", ja: "日语", ko: "韩语", de: "德语", fr: "法语", ru: "俄语", pt: "葡萄牙语", es: "西班牙语", it: "意大利语",
};
const examples = {
  纪录片旁白: "中低音，音色温暖沉稳，语速稍慢，在句末留出自然的停顿。",
  课程讲解: "中音区，声音清亮，吐字清楚，语速适中，讲到重点时略微放慢。",
  故事角色: "明亮的少年声，语气轻快好奇，节奏有起伏，问句的尾音轻轻上扬。",
};

function modelKey({ ref }: Model) {
  return JSON.stringify([ref.providerID, ref.modelID]);
}

function formats(model?: Model): string[] {
  return model?.formats.filter(format => format === "wav" || format === "mp3") ?? [];
}

function maxCandidates(model?: Model) {
  return Math.max(1, Math.min(3, Math.floor(model?.maxCandidates ?? 1)));
}

function formRules(model: Model | undefined, mode: Mode) {
  const bailian = model?.protocol === "bailian-cosyvoice";
  const miniMax = model?.protocol === "minimax-speech";
  const remote = bailian || miniMax;
  const bailianDesign = bailian && mode === "voice-design";
  return {
    remote, miniMax, bailianDesign,
    autoLanguage: remote && !bailianDesign,
    minSpeed: remote ? 0.5 : 0.25,
    maxSpeed: remote ? 2 : 4,
    descriptionLimit: bailianDesign ? 500 : 1000,
    previewLimit: bailianDesign ? 200 : miniMax && mode === "voice-design" ? 500 : 1000,
  };
}

function designLanguage(language: string) {
  return language === "zh" || language === "en";
}

function textError(label: string, value: string, limit = 1000) {
  if (value.length > limit) return `${label}超出 ${value.length - limit} 字`;
  if (!value.trim()) return `请填写${label}`;
  if (value.includes("\0")) return `${label}含有无效字符`;
  return "";
}

function validate(draft: Draft, model: Model | undefined, props: Props, rules: ReturnType<typeof formRules>) {
  if (props.loading) return "正在加载模型和音色…";
  if (!model) return `请选择${modelLabels[draft.mode]}`;
  if (draft.mode === "text-to-speech") {
    if (!props.voices.some(v => v.voiceRef === draft.voiceRef)) return "请选择当前模型的音色";
    if (!formats(model).includes(draft.format)) return "请在更多设置中选择可用的输出格式";
    if (rules.remote && !(draft.speed >= rules.minSpeed && draft.speed <= rules.maxSpeed)) return "请在更多设置中将语速调整至 0.5–2 倍";
    return textError("配音文案", draft.text, 4096) || (rules.autoLanguage || draft.language ? "" : "请在更多设置中选择语言");
  }
  if (draft.mode === "voice-clone") {
    if (!props.sample) return "请选择已获授权的录音";
    if (rules.remote) {
      const { duration } = props.sample;
      if (!(duration >= 10 && duration <= 30)) return "请选择 10–30 秒的录音";
    } else {
      const error = textError("录音原文", props.referenceText);
      if (error) return error;
    }
  } else {
    const error = textError("声音描述", draft.description, rules.descriptionLimit);
    if (error) return error;
    if (model.protocol === "voxcpm2-design" && /[()（）]/.test(draft.description)) return "请去掉声音描述中的括号";
    if (draft.candidateCount > maxCandidates(model)) return `当前模型最多支持 ${maxCandidates(model)} 个候选`;
  }
  const error = textError("试听文案", draft.sampleText, rules.previewLimit);
  if (error) return error;
  if (rules.bailianDesign && draft.sampleText.trim().length < 15) return "试听文案至少需要 15 字";
  if (rules.bailianDesign && !designLanguage(draft.language)) return "百炼音色设计仅支持中文和英语，请选择语言";
  return rules.autoLanguage || draft.language ? "" : "请选择语言";
}

function TextField({ label, value, placeholder, change, commit, limit = 1000, input }: {
  label: string; value: string; placeholder: string; change: (value: string) => void;
  commit?: () => void; limit?: number; input?: Ref<HTMLTextAreaElement>;
}) {
  const count = useId();
  const over = value.length > limit;
  return <label className="grid min-w-0 gap-2">
    <span className="flex flex-wrap items-center justify-between gap-x-2 font-medium">
      {label}
      <span id={count} className={`font-normal tabular-nums ${over ? warning : hint}`}>
        {over ? `超出 ${value.length - limit} 字` : `${value.length} / ${limit}`}
      </span>
    </span>
    <textarea ref={input} required aria-label={label} aria-describedby={count} aria-invalid={over}
      className={`${control} resize-y leading-5 placeholder:text-muted-foreground aria-invalid:border-amber-500`}
      rows={input || limit === 4096 ? 5 : 3} placeholder={placeholder} value={value}
      onChange={e => change(e.target.value)} onBlur={commit} />
  </label>;
}

function VoicePicker({ voices, value, choose, disabled }: {
  voices: Voice[]; value: string; choose: (voiceRef: string) => void; disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const current = voices.find(v => v.voiceRef === value);
  const matches = voices.filter(v => v.name.toLowerCase().includes(query.trim().toLowerCase()));
  const groups = [
    { label: "预设音色", items: matches.filter(v => v.source === "preset") },
    { label: "我的音色", items: matches.filter(v => v.source !== "preset") },
  ];
  return <div className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium">音色</span>
      {voices.length > 1 && <label className="flex min-w-0 items-center gap-1 rounded-md border px-2 focus-within:ring-2 focus-within:ring-ring/50">
        <Search className="size-3 text-muted-foreground" />
        <input type="search" aria-label="搜索音色" className="h-6 w-28 min-w-0 bg-transparent outline-none" placeholder="搜索音色"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>}
    </div>
    <select aria-label="音色" className={select} title={current?.name} disabled={disabled || !matches.length}
      value={current && matches.includes(current) ? value : ""} onChange={e => { choose(e.target.value); setQuery(""); }}>
      <option disabled value="">{!voices.length ? "暂无可用音色" : !matches.length ? "没有匹配的音色" : "请选择音色"}</option>
      {groups.map(({ label, items }) => items.length > 0 && <optgroup label={label} key={label}>
          {items.map(v => <option key={v.voiceRef} value={v.voiceRef}>
            {v.name}{v.source === "cloned" ? " · 录音克隆" : v.source === "designed" ? " · 文字设计" : ""}
          </option>)}
        </optgroup>)}
    </select>
    {current && !matches.includes(current) && <p className={hint}>当前音色：{current.name}</p>}
    {!disabled && voices.every(v => v.source === "preset") && <p className={hint}>也可以用文字设计或用录音克隆，保存后在「我的音色」中选择。</p>}
  </div>;
}

function Description({ value, store, limit }: { value: string; store: Editor; limit: number }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [example, setExample] = useState("");
  function apply(description: string, caret = description.length) {
    store.patch({ description });
    store.commit("修改声音描述");
    setExample("");
    input.current?.focus();
    queueMicrotask(() => input.current?.setSelectionRange(caret, caret));
  }
  function insert(word: string) {
    const pos = input.current?.selectionStart ?? value.length;
    const left = value.slice(0, pos), right = value.slice(pos);
    const start = left && !/[\s，。！？、,;；]$/.test(left) ? "，" : "";
    const end = right && !/^[\s，。！？、,;；]/.test(right) ? "，" : "";
    const prefix = left + start + word + end;
    apply(prefix + right, prefix.length);
  }
  return <div className="space-y-2">
    <p className={hint}>不用录音，描述你想要的声音。描述不会被朗读。</p>
    <TextField label="声音描述" input={input} value={value} limit={limit} change={description => store.patch({ description })}
      commit={() => store.commit("修改声音描述")} placeholder="描述音区、音质、语速和说话方式，例如：中低音，略带沙哑，吐字清楚，停顿自然。" />
    <div className="flex flex-wrap gap-1.5">
      {["温暖", "清亮", "沉稳", "轻快"].map(word => <Button key={word} type="button" size="xs" variant="secondary"
        disabled={value.includes(word)} onClick={() => insert(word)}>{word}</Button>)}
    </div>
    <select aria-label="使用示例" className={select} value={example} onChange={e => {
      const text = e.target.value;
      if (value.trim()) setExample(text);
      else apply(text);
    }}>
      <option value="" disabled>使用示例</option>
      {Object.entries(examples).map(([name, text]) => <option key={name} value={text}>{name}</option>)}
    </select>
    {example && <div className="space-y-2 rounded-lg bg-muted/50 p-2">
      <p className={hint}>{example}</p>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="secondary" onClick={() => apply(`${value}\n${example}`)}>追加</Button>
        <Button type="button" size="xs" variant="outline" onClick={() => apply(example)}>替换</Button>
        <Button type="button" size="xs" variant="ghost" onClick={() => setExample("")}>取消</Button>
      </div>
    </div>}
  </div>;
}

export function CreationForm(props: Props) {
  const { store, models, voices, loading, sample, busy, clearSample, pick } = props;
  const { draft } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const { mode, language, candidateCount, speed, format } = draft;
  const speech = mode === "text-to-speech", clone = mode === "voice-clone";
  const available = models.filter(m => m.modes.includes(mode));
  const model = available.find(m => modelKey(m) === draft.modelKey);
  const options = formats(model);
  const max = maxCandidates(model);
  const rules = formRules(model, mode);
  const reason = props.reason || validate(draft, model, props, rules);
  const reasonId = useId();
  const modelId = useId();
  const action = speech ? "生成配音" : clone ? "生成克隆试听" : candidateCount > 1 ? `生成 ${candidateCount} 个候选` : "生成试听";
  const example = language === "zh" ? "清晨六点，第一班车穿过薄雾，沿着河岸驶向山谷。" :
    language === "en" ? "At sunrise, the first bus follows the river into the valley." : "";

  function choose(patch: Partial<Draft>, label: string) {
    store.patch(patch);
    store.commit(label);
  }

  function changeModel(key: string) {
    const next = available.find(m => modelKey(m) === key);
    if (!next || key === draft.modelKey) return;
    if (clone) clearSample();
    const supported = formats(next);
    const nextRules = formRules(next, mode);
    // Voice references are scoped to the provider/model pair, including presets.
    choose({ modelKey: key, voiceRef: "", format: supported.includes(format) ? format : supported[0] ?? "",
      ...(speech && nextRules.remote && { speed: Math.min(nextRules.maxSpeed, Math.max(nextRules.minSpeed, speed)) }),
      ...(nextRules.bailianDesign && !designLanguage(language) && { language: "zh" }),
      ...(mode === "voice-design" && { candidateCount: Math.min(candidateCount, maxCandidates(next)) }) }, "切换模型");
  }

  const languageField = <label className="grid min-w-0 gap-2">语言
    <select className={select} aria-label="语言" required value={rules.bailianDesign && !designLanguage(language) ? "" : language}
      onChange={e => choose({ language: e.target.value }, "切换语言")}>
      <option value="" disabled>请选择语言</option>
      {!rules.bailianDesign && language && !Object.hasOwn(languages, language) && <option value={language}>{language}</option>}
      {Object.entries(languages).filter(([code]) => !rules.bailianDesign || designLanguage(code))
        .map(([code, label]) => <option key={code} value={code}>{label}</option>)}
    </select>
  </label>;
  const speechLanguage = !rules.autoLanguage && (!language || (model?.protocol !== "openai-speech" && model?.protocol !== "voicebox-native"));
  const summary = [rules.autoLanguage ? "自动识别语言" : speechLanguage && (languages[language] || language),
    `${speed}×`, options.includes(format) && format.toUpperCase()].filter(Boolean).join(" · ");

  return <>
    <div key={mode} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto bg-background p-4 text-xs text-foreground [overflow-wrap:anywhere] max-sm:p-3">
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label className="font-medium" htmlFor={modelId}>{modelLabels[mode]}</label>
        <Button type="button" size="xs" variant="ghost" disabled={loading || (clone && busy)} onClick={props.refresh}>
          <RefreshCw className={loading ? "animate-spin" : ""} />刷新
        </Button>
      </div>
      <select id={modelId} className={select} disabled={loading || !available.length || (clone && busy)}
        title={model && `${model.ref.modelID} · ${model.ref.providerID}`} value={model ? draft.modelKey : ""} onChange={e => changeModel(e.target.value)}>
        <option disabled value="">{loading ? "正在加载模型…" : !available.length ? "暂无可用模型" : draft.modelKey ? "原模型不可用，请重新选择" : "请选择模型"}</option>
        {available.map(m => <option key={modelKey(m)} value={modelKey(m)}>{m.ref.modelID} · {m.ref.providerID}</option>)}
      </select>
      {!loading && !available.length && <p className={hint}>请在「设置 → AI 提供商」配置{modelLabels[mode]}，然后刷新。</p>}
      {model && mode === "voice-design" && <p className={model.canSave ? hint : warning}>
        {model.canSave ? `可保存到当前服务 · 配音使用 ${model.synthesisModelID ?? model.ref.modelID}` : "仅试听 · 请在「设置 → AI 提供商」检查配音模型配置"}
      </p>}
    </div>

    {speech ? <>
      <VoicePicker key={draft.modelKey} voices={model && !loading ? voices : []} value={draft.voiceRef} disabled={!model || loading}
        choose={voiceRef => choose({ voiceRef }, "选择音色")} />
      <TextField label="配音文案" value={draft.text} limit={4096} placeholder="输入想让这个声音说的话"
        change={text => store.patch({ text })} commit={() => store.commit("修改配音文案")} />
      <details className="space-y-3 border-t pt-3">
        <summary className="cursor-pointer font-medium">更多设置 <span className="ms-1 font-normal text-muted-foreground">{summary}</span></summary>
        {speechLanguage && languageField}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span>语速 · 影响生成结果</span><span className="ms-auto tabular-nums">{speed}×</span>
            <Button type="button" variant="ghost" size="icon-xs" title="重置语速" aria-label="重置语速" disabled={speed === 1}
              onClick={() => choose({ speed: 1 }, "重置语速")}><RotateCcw /></Button>
          </div>
          <input type="range" className="w-full accent-teal-600" aria-label="语速" min={rules.minSpeed} max={rules.maxSpeed} step={0.01} value={speed}
            onChange={e => store.patch({ speed: e.target.valueAsNumber })}
            onPointerUp={() => store.commit("调整语速")} onBlur={() => store.commit("调整语速")} />
        </div>
        <label className="grid min-w-0 gap-2">输出格式
          <select aria-label="输出格式" className={select} value={options.includes(format) ? format : ""} disabled={!options.length}
            onChange={e => choose({ format: e.target.value }, "切换输出格式")}>
            <option disabled value="">请选择格式</option>
            {options.map(f => <option key={f} value={f}>{f.toUpperCase()}</option>)}
          </select>
        </label>
      </details>
    </> : <>
      {rules.remote && <p className={warning}>
        服务商会为每个候选创建一个远端音色，可能按个收费。系统会自动请求清理未保存的音色，清理失败时可能需要联系服务商核查。
        {rules.miniMax && (clone ? "MiniMax 克隆音色 7 天内未正式使用会被删除，首次正式配音会收取复刻费。" : "MiniMax 设计试听按量计费，首次正式使用前请核对服务商定价。")}
      </p>}
      {clone ? <div className="space-y-2">
        <p className="font-medium">原录音</p>
        <p className={hint}>请选择已获授权的单人清晰录音，建议无伴奏。WAV 或 MP3，{rules.remote ? "10–30" : "3–30"} 秒，不超过 10 MiB。</p>
        {rules.remote && <p className={hint}>确认授权后仅向服务商发送录音和试听文案，不发送录音原文。</p>}
        {sample && <>
          <Player data={sample.bytes} title={sample.fileName} />
          <p className={`${hint} tabular-nums`}>本地试听 · {sample.duration.toFixed(1)} 秒 · {sample.fileName.split(".").pop()?.toUpperCase()}</p>
        </>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" className="min-w-0 flex-1" disabled={!model || busy || loading} onClick={pick}>
            <FileAudio />{sample ? "更换录音" : "选择录音"}
          </Button>
          {sample && <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={clearSample}>移除</Button>}
        </div>
        {sample && !rules.remote && <>
          <p className={hint}>确认授权后才会向 {model?.ref.providerID ?? "当前服务"} 发送录音和原文，建立临时音色用于试听。</p>
          <TextField label="录音原文" value={props.referenceText} change={props.setReference} placeholder="逐字填写录音中说的内容" />
        </>}
      </div> : <Description value={draft.description} store={store} limit={rules.descriptionLimit} />}
      <div className="space-y-1">
        <TextField label="试听文案" value={draft.sampleText} limit={rules.previewLimit} change={sampleText => store.patch({ sampleText })}
          commit={() => store.commit("修改试听文案")} placeholder={example || "写一句让新声音朗读的话"} />
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className={hint}>{clone ? "用新内容测试克隆效果。" : rules.bailianDesign ? "请填写 15–200 字的中文或英语文案。" : "所有候选朗读同一句话。"}</span>
          {example && !draft.sampleText && <Button type="button" size="xs" variant="ghost" onClick={() => choose({ sampleText: example }, "使用试听示例")}>填入示例句</Button>}
        </div>
      </div>
      {!rules.autoLanguage && languageField}
      {!clone && model && (max > 1 || candidateCount > max) && <div className="space-y-2">
        <span>候选数</span>
        <div role="group" aria-label="候选数" className="flex rounded-lg bg-muted p-0.5">
          {Array.from({ length: max }, (_, i) => i + 1).map(count => <Button type="button" size="sm" variant="ghost" key={count}
            aria-pressed={candidateCount === count} aria-label={`${count} 个候选`} onClick={() => choose({ candidateCount: count }, "调整候选数")}
            className="flex-1 rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-teal-700 aria-pressed:shadow-sm dark:aria-pressed:text-teal-300">{count}</Button>)}
        </div>
        {candidateCount > 1 && candidateCount <= max && <p className={hint}>将分别生成 {candidateCount} 次。</p>}
      </div>}
    </>}

    </div>
    <div className="shrink-0 space-y-2 border-t bg-background px-4 py-3 [overflow-wrap:anywhere] max-sm:px-3">
      <Button type="button" className="h-auto min-h-9 w-full whitespace-normal bg-teal-700 text-white hover:bg-teal-800"
        disabled={busy || !!reason} aria-describedby={reason ? reasonId : undefined} onClick={props.submit}>
        {busy ? <LoaderCircle className="animate-spin" /> : speech ? <AudioLines /> : <Sparkles />}
        {busy ? "提交中…" : action}
      </Button>
      {reason && <p id={reasonId} role="status" className={hint}>{reason}</p>}
    </div>
  </>;
}
