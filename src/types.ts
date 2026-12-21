export type TraitKey =
  | 'profession'
  | 'biology'
  | 'health'
  | 'hobby'
  | 'baggage'
  | 'phobia'
  | 'fact';

export type SpecialActionType =
  | 'heal_self'
  | 'double_vote'
  | 'immunity'
  | 'reroll_profession'
  | 'steal_baggage'
  | 'swap_health'
  | 'reveal_random'
  | 'new_bunker_card';

export interface SpecialCard {
  id: string;
  title: string;
  description: string;
  actionType: SpecialActionType;
  needsTarget: boolean;
  used: boolean;
}

export interface TraitCard {
  value: string;
  revealed: boolean;
}

export interface PlayerCards {
  profession: TraitCard;
  biology: TraitCard;
  health: TraitCard;
  hobby: TraitCard;
  baggage: TraitCard;
  phobia: TraitCard;
  fact: TraitCard;
  special: SpecialCard;
}

export interface Player {
  id: string;
  socketId: string;
  name: string;
  isHost: boolean;
  connected: boolean;
  eliminated: boolean;
  cards: PlayerCards | null;
  revealedThisRound: number;
  hasImmunityThisRound: boolean;
  hasDoubleVoteThisRound: boolean;
}

export interface Catastrophe {
  id: string;
  title: string;
  description: string;
  duration: string;
  surfaceCondition: string;
}

export interface BunkerCard {
  id: string;
  title: string;
  description: string;
  isPositive: boolean;
  revealed: boolean;
}

export type GamePhase =
  | 'lobby'
  | 'reveal'
  | 'discussion'
  | 'voting'
  | 'vote_result'
  | 'gameover';

export interface VoteResult {
  eliminatedPlayerId: string | null;
  eliminatedPlayerName: string | null;
  isTie: boolean;
  tiedPlayerIds: string[];
  tally: Record<string, number>;
}

export interface GameLogEntry {
  id: string;
  text: string;
  timestamp: number;
}

export interface Room {
  code: string;
  phase: GamePhase;
  round: number;
  bunkerCapacity: number;
  cardsToRevealPerRound: number;
  discussionSeconds: number;
  discussionEndsAt: number | null;
  catastrophe: Catastrophe | null;
  bunkerCards: BunkerCard[];
  players: Player[];
  votes: Record<string, string>; // voterId -> targetId
  revoteCandidates: string[] | null;
  lastVoteResult: VoteResult | null;
  logs: GameLogEntry[];
}
