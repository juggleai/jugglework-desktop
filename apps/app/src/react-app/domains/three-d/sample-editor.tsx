import { useState } from "react";
import { t } from "./messages";
import LocalEditor from "./local-editor";
import { createSampleGlb } from "./sample";

// Deliberately takes no server client, workspace path, provider or session credentials.
export default function SampleEditor({ projectScope }: { projectScope?: string }) {
  const [data] = useState(createSampleGlb);
  const path = `${t("three_d.sample_name")}.glb`;
  return <LocalEditor sample projectScope={projectScope} model={{ data, name: path, format: "GLB", geometryOnly: false }} />;
}
