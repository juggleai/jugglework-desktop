import { useWorkflowClient } from "./provider";
import { SessionWorkflowCard } from "./session-card";

/** 仅对已完成的工作流提案工具调用加载卡片，切换账号时隔离卡片状态。 */
export default function SessionProposal(props: { id: string; sessionId: string; workspaceId: string; newer: boolean }) {
  const connection = useWorkflowClient();
  const api = connection?.client;
  if (!api) return <small>{connection?.issue ?? "请登录后查看工作流方案"}</small>;
  return (
    <SessionWorkflowCard
      key={JSON.stringify([api.scope, props.workspaceId, props.sessionId, props.id])}
      api={api}
      {...props}
    />
  );
}
