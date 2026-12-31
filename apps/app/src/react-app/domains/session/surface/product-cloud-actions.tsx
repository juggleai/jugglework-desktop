import { useRef, useState } from "react";
import type { ProductSessionRouteScope } from "../../../shell/session-route-runtime-boundary";

type Entry = { id: string; label: string; schema?: string };
function entries(data: unknown): Entry[] {
  if (
    !Array.isArray(data) ||
    data.some(
      (item) =>
        typeof item?.id !== "string" ||
        typeof item.label !== "string" ||
        (item.schema !== undefined && typeof item.schema !== "string"),
    )
  )
    throw new Error();
  return data;
}

export function ProductCloudActions({
  sessionId,
  action,
  draft,
  insert,
}: {
  sessionId: string;
  action: NonNullable<ProductSessionRouteScope["cloudAction"]>;
  draft: string;
  insert(text: string): void;
}) {
  const [mode, setMode] = useState<"connections" | "images" | null>(null);
  const [catalog, setCatalog] = useState<Entry[]>([]);
  const [id, setId] = useState("");
  const [tools, setTools] = useState<Entry[]>([]);
  const [name, setName] = useState("");
  const [args, setArgs] = useState("{}");
  const [result, setResult] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const flight = useRef(false);
  async function run(task: () => Promise<void>) {
    if (flight.current) return;
    flight.current = true;
    setPending(true);
    setResult("");
    setError(false);
    try {
      await task();
    } catch {
      setError(true);
    } finally {
      setPending(false);
      flight.current = false;
    }
  }
  const reset = () => {
    setName("");
    setTools([]);
    setArgs("{}");
  };
  function open(panel: NonNullable<typeof mode>) {
    void run(async () => {
      setId("");
      reset();
      setCatalog([]);
      if (panel === mode) {
        setMode(null);
        return;
      }
      setMode(panel);
      setCatalog(entries(await action(sessionId, panel, {})));
    });
  }
  function execute() {
    void run(async () => {
      const requestId = crypto.randomUUID();
      const response =
        mode === "images"
          ? await action(sessionId, "generate", { id, prompt: draft, requestId })
          : await action(sessionId, "call", { id, name, args: JSON.parse(args), requestId });
      if (
        typeof response !== "string" ||
        (mode === "images" && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(response))
      )
        throw new Error();
      setResult(response);
    });
  }
  return (
    <fieldset className="mx-5 my-1 flex flex-wrap items-center gap-2 text-xs" disabled={pending}>
      <button type="button" aria-pressed={mode === "connections"} onClick={() => open("connections")}>
        MCP 工具
      </button>
      <button type="button" aria-pressed={mode === "images"} onClick={() => open("images")}>
        生成图片
      </button>
      {pending && <span role="status">正在处理…</span>}
      {error && <span role="alert">操作已取消或未能确认结果。请先核对执行记录。</span>}
      {mode && !pending && !error && !catalog.length && <span>当前组织暂无可用选项</span>}
      {catalog.length > 0 && (
        <select
          aria-label="选择服务"
          value={id}
          onChange={(e) => {
            const id = e.target.value;
            void run(async () => {
              setId(id);
              reset();
              if (id && mode === "connections") setTools(entries(await action(sessionId, "tools", { id })));
            });
          }}
        >
          <option value="">选择服务</option>
          {catalog.map((row) => (
            <option key={row.id} value={row.id}>
              {row.label}
            </option>
          ))}
        </select>
      )}
      {tools.length > 0 && (
        <select
          aria-label="选择工具"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setArgs("{}");
            setResult("");
          }}
        >
          <option value="">选择工具</option>
          {tools.map((row) => (
            <option key={row.id} value={row.id}>
              {row.label}
            </option>
          ))}
        </select>
      )}
      {name && (
        <>
          <pre className="max-h-20 w-full overflow-auto whitespace-pre-wrap">
            {tools.find((t) => t.id === name)?.schema}
          </pre>
          <textarea
            className="w-full rounded border p-2"
            aria-label="工具参数 JSON"
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
          <button
            type="button"
            disabled={!draft.trim()}
            onClick={() =>
              void run(async () => {
                const proposed = await action(sessionId, "suggest", { id, name, prompt: draft });
                if (typeof proposed !== "string") throw new Error();
                setArgs(proposed);
              })
            }
          >
            用当前模型根据草稿填写参数
          </button>
          <button type="button" onClick={execute}>
            确认工具参数
          </button>
        </>
      )}
      {mode === "images" && id && (
        <button type="button" disabled={!draft.trim()} onClick={execute}>
          用输入框内容生成图片
        </button>
      )}
      {result &&
        (mode === "images" ? (
          <a href={result} download="jugglework-image">
            <img className="max-h-48" alt="生成结果，点击下载" src={result} />
          </a>
        ) : (
          <>
            <pre className="max-h-36 w-full overflow-auto whitespace-pre-wrap">{result}</pre>
            <button type="button" onClick={() => insert(result)}>
              将结果插入草稿
            </button>
          </>
        ))}
    </fieldset>
  );
}
