export interface HostGameEvent {
  groupId: string;
  userId: string;
  text: string;
  nickname?: string;
  scope?: 'group' | 'c2c';
  targetIds?: readonly string[];
  excludedTargetIds?: readonly string[];
}

export type HostGameAction =
  | { type: 'game_action'; command: string; continue?: boolean }
  | { type: 'game_answer'; answer: string };

export interface HostParsedGameInput { text: string }
export interface HostGameChoice { label: string; command: string }

export interface HostGameReviewRequest {
  kind: string;
  requestId: string;
  revision: number;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  label: string;
  announce: boolean;
  failureMessage: string;
}

export interface HostGameSceneImage {
  sceneId: string;
  title: string;
  description: string;
  token: string;
  image: { system: string; prompt: string; width: number; height: number };
  progressMessage: string;
}

export interface HostGameResult {
  handled: boolean;
  message: string;
  choices?: HostGameChoice[];
  sceneImage?: HostGameSceneImage;
  reviewRequest?: HostGameReviewRequest;
  error?: 'invalid_review' | 'judge_failed';
}

export interface HostGameReviewEvent {
  groupId: string;
  userId: string;
  kind: string;
  requestId: string;
  revision: number;
  review: unknown;
}

export interface GameHost {
  protocol: { readonly version: string; readonly prompt: string };
  parseInput(event: HostGameEvent): HostParsedGameInput | null;
  handleMessage(event: HostGameEvent): Promise<HostGameResult>;
  executeAction(event: HostGameEvent, action: HostGameAction): Promise<HostGameResult>;
  context(event: HostGameEvent, results?: readonly HostGameResult[]): string;
  feedback(result: HostGameResult): string;
  resolveReview(event: HostGameReviewEvent): HostGameResult;
  getChoiceState(groupId: string, userId: string, choices?: readonly HostGameChoice[]): string;
  getSceneState(groupId: string, userId: string, scene: HostGameSceneImage): 'active' | 'pending' | 'obsolete';
  inspect(event: HostGameEvent): { parsed: HostParsedGameInput | null; player: unknown | null };
  close(): void;
}
