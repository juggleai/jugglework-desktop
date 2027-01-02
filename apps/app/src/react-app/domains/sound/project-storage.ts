import { openHistory } from "../workshops/private-history";

export const loadHistory = (scope: string) => openHistory("jugglework-sound-history", scope);
