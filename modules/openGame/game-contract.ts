// Type-only subset of OpenGame's shared/game-contract.ts at the revision in NOTICE.txt.
export type GameRemixAssetOverride = { src: string; fit?: "cover" | "contain" };
export type GameRemixState = {
  skinId: string;
  params: Record<string, number>;
  hero?: string;
  heroAsset?: string;
  assets?: Record<string, GameRemixAssetOverride>;
  agentHero?: boolean;
};
