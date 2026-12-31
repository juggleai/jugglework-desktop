/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";

import { sourceLanguage } from "../domains/session/artifacts/source-language";
import { t } from "@/i18n";

/** The live editor is built once per file; a scroll position surviving a re-read is not a promise. */
function CodeMirrorReadOnly(props: { filename: string; value: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const view = new EditorView({
      parent: root,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          sourceLanguage(props.filename),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          EditorView.theme({
            "&": { height: "100%", background: "transparent" },
            ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" },
            ".cm-content": { minHeight: "100%", padding: "12px 0", fontSize: "12px", lineHeight: "20px" },
            ".cm-gutters": { background: "transparent", borderRight: "1px solid hsl(var(--border))" },
            ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px", color: "hsl(var(--muted-foreground))" },
            ".cm-activeLine": { backgroundColor: "transparent" },
            ".cm-activeLineGutter": { backgroundColor: "transparent" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [props.filename]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === props.value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: props.value } });
  }, [props.value]);

  return <div ref={rootRef} className="h-full min-h-0 overflow-hidden" />;
}

/**
 * One project file, read only. Binary content is named rather than decoded: a sprite sheet shown as
 * mojibake teaches nobody anything, and the file is not text to begin with.
 */
export function JuggleGameCodeView(props: { filename: string; value: string; binary: boolean }) {
  if (props.binary) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-sm text-dls-secondary" data-testid="jugglegame-file-binary">
        {t("jugglegame.file_binary")}
      </div>
    );
  }
  return <CodeMirrorReadOnly filename={props.filename} value={props.value} />;
}
