import crypto from 'node:crypto';
import {
  BAGGAGE,
  BUNKER_CARDS_POOL,
  CATASTROPHES,
  FACTS,
  generateBiology,
  HEALTH_STATES,
  HOBBIES,
  PHOBIAS,
  PROFESSIONS,
  SPECIAL_CARDS_POOL,
} from './data/gameData.js';
import { Player, PlayerCards, Room, TraitKey } from './types.js';
import { loadRoomFromStore, recordGameOutcome, saveRoomToStore } from './store.js';

const rooms = new Map<string, Room>();

const TRAIT_LABELS: Record<TraitKey, string> = {
  profession: 'Профессия',
  biology: 'Биология',
  health: 'Здоровье',
  hobby: 'Хобби',
  baggage: 'Багаж',
  phobia: 'Фобия / Черта',
  fact: 'Факт',
};

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function addLog(room: Room, text: string) {
  room.logs.unshift({
    id: crypto.randomUUID(),
    text,
    timestamp: Date.now(),
  });
  if (room.logs.length > 40) {
    room.logs.pop();
  }
}

export function getRoom(code: string): Room | undefined {
  return rooms.get(code.toUpperCase());
}

export async function ensureRoomLoaded(code: string): Promise<Room | undefined> {
  const upper = code.trim().toUpperCase();
  const existing = rooms.get(upper);
  if (existing) return existing;
  const restored = await loadRoomFromStore(upper);
  if (restored) {
    rooms.set(upper, restored);
    return restored;
  }
  return undefined;
}

export function persistRoom(room: Room): void {
  saveRoomToStore(room);
}

export function createRoom(socketId: string, playerName: string): { room: Room; player: Player } {
  const code = generateRoomCode();
  const player: Player = {
    id: crypto.randomUUID(),
    socketId,
    name: playerName.trim() || 'Игрок 1',
    isHost: true,
    connected: true,
    eliminated: false,
    cards: null,
    revealedThisRound: 0,
    hasImmunityThisRound: false,
    hasDoubleVoteThisRound: false,
  };

  const room: Room = {
    code,
    phase: 'lobby',
    round: 0,
    bunkerCapacity: 2,
    cardsToRevealPerRound: 1,
    discussionSeconds: 90,
    discussionEndsAt: null,
    catastrophe: null,
    bunkerCards: [],
    players: [player],
    votes: {},
    revoteCandidates: null,
    lastVoteResult: null,
    logs: [],
  };

  addLog(room, `${player.name} создал(а) комнату ${code}`);
  rooms.set(code, room);
  return { room, player };
}

export function joinRoom(
  code: string,
  socketId: string,
  playerName: string,
  existingPlayerId?: string
): { room?: Room; player?: Player; error?: string } {
  const room = rooms.get(code.trim().toUpperCase());
  if (!room) {
    return { error: 'Комната не найдена. Проверьте код.' };
  }

  // Reconnect by playerId
  if (existingPlayerId) {
    const existing = room.players.find((p) => p.id === existingPlayerId);
    if (existing) {
      existing.socketId = socketId;
      existing.connected = true;
      return { room, player: existing };
    }
  }

  // Reconnect by exact name if disconnected
  const trimmedName = playerName.trim();
  const disconnectedMatch = room.players.find(
    (p) => !p.connected && p.name.toLowerCase() === trimmedName.toLowerCase()
  );
  if (disconnectedMatch) {
    disconnectedMatch.socketId = socketId;
    disconnectedMatch.connected = true;
    return { room, player: disconnectedMatch };
  }

  if (room.phase !== 'lobby') {
    return { error: 'Игра уже началась. Присоединиться можно только в лобби.' };
  }

  if (room.players.length >= 12) {
    return { error: 'В комнате максимум 12 игроков.' };
  }

  if (room.players.some((p) => p.name.toLowerCase() === trimmedName.toLowerCase())) {
    return { error: 'Игрок с таким именем уже есть в комнате.' };
  }

  const player: Player = {
    id: crypto.randomUUID(),
    socketId,
    name: trimmedName || `Игрок ${room.players.length + 1}`,
    isHost: false,
    connected: true,
    eliminated: false,
    cards: null,
    revealedThisRound: 0,
    hasImmunityThisRound: false,
    hasDoubleVoteThisRound: false,
  };

  room.players.push(player);
  room.bunkerCapacity = Math.max(1, Math.floor(room.players.length / 2));
  addLog(room, `${player.name} присоединился(лась) к комнате`);
  return { room, player };
}

export function handleDisconnect(socketId: string): Room | null {
  for (const room of rooms.values()) {
    const player = room.players.find((p) => p.socketId === socketId);
    if (player) {
      player.connected = false;
      // If everyone disconnected in lobby, clean up later or keep for reconnect
      if (room.players.every((p) => !p.connected) && room.phase === 'lobby') {
        rooms.delete(room.code);
        return null;
      }
      return room;
    }
  }
  return null;
}

export function updateSettings(
  code: string,
  playerId: string,
  settings: { bunkerCapacity?: number; discussionSeconds?: number }
): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  const player = room.players.find((p) => p.id === playerId);
  if (!player?.isHost) return { error: 'Только хост может менять настройки' };
  if (room.phase !== 'lobby') return { error: 'Настройки доступны только в лобби' };

  if (typeof settings.bunkerCapacity === 'number') {
    const maxCap = Math.max(1, room.players.length - 1);
    room.bunkerCapacity = Math.min(Math.max(1, settings.bunkerCapacity), maxCap);
  }
  if (typeof settings.discussionSeconds === 'number') {
    room.discussionSeconds = Math.min(Math.max(30, settings.discussionSeconds), 300);
  }
  return { room };
}

export function startGame(code: string, playerId: string): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  const player = room.players.find((p) => p.id === playerId);
  if (!player?.isHost) return { error: 'Только хост может начать игру' };
  if (room.players.length < 3) {
    return { error: 'Для игры нужно минимум 3 игрока (рекомендуется 4–10).' };
  }

  const professions = shuffle(PROFESSIONS);
  const healths = shuffle(HEALTH_STATES);
  const hobbies = shuffle(HOBBIES);
  const baggages = shuffle(BAGGAGE);
  const phobias = shuffle(PHOBIAS);
  const facts = shuffle(FACTS);
  const specials = shuffle(SPECIAL_CARDS_POOL);

  room.catastrophe = CATASTROPHES[Math.floor(Math.random() * CATASTROPHES.length)];
  room.bunkerCards = shuffle(BUNKER_CARDS_POOL)
    .slice(0, 5)
    .map((c, idx) => ({ ...c, revealed: idx === 0 }));

  room.bunkerCapacity = Math.min(
    Math.max(1, room.bunkerCapacity),
    Math.max(1, room.players.length - 1)
  );
  room.round = 1;
  room.phase = 'reveal';
  room.cardsToRevealPerRound = 2; // In round 1, players reveal 2 cards (usually profession + 1 more)
  room.votes = {};
  room.revoteCandidates = null;
  room.lastVoteResult = null;
  room.discussionEndsAt = null;

  room.players.forEach((p, idx) => {
    const sp = specials[idx % specials.length];
    p.eliminated = false;
    p.revealedThisRound = 0;
    p.hasImmunityThisRound = false;
    p.hasDoubleVoteThisRound = false;
    p.cards = {
      profession: { value: professions[idx % professions.length], revealed: false },
      biology: { value: generateBiology(), revealed: false },
      health: { value: healths[idx % healths.length], revealed: false },
      hobby: { value: hobbies[idx % hobbies.length], revealed: false },
      baggage: { value: baggages[idx % baggages.length], revealed: false },
      phobia: { value: phobias[idx % phobias.length], revealed: false },
      fact: { value: facts[idx % facts.length], revealed: false },
      special: {
        id: crypto.randomUUID(),
        title: sp.title,
        description: sp.description,
        actionType: sp.actionType,
        needsTarget: sp.needsTarget,
        used: false,
      },
    };
  });

  addLog(room, `Игра началась! Катастрофа: «${room.catastrophe.title}». Мест в бункере: ${room.bunkerCapacity}.`);
  return { room };
}

export function revealTrait(
  code: string,
  playerId: string,
  trait: TraitKey
): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  if (room.phase !== 'reveal' && room.phase !== 'discussion') {
    return { error: 'Открывать карты можно на этапе открытия или обсуждения.' };
  }

  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.eliminated || !player.cards) {
    return { error: 'Игрок не может открыть карту.' };
  }

  const card = player.cards[trait];
  if (card.revealed) {
    return { error: 'Эта карта уже открыта.' };
  }

  card.revealed = true;
  player.revealedThisRound += 1;
  addLog(room, `${player.name} открыл(а) карту «${TRAIT_LABELS[trait]}»: ${card.value}`);

  return { room };
}

export function useSpecialCard(
  code: string,
  playerId: string,
  targetPlayerId?: string
): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  if (room.phase === 'lobby' || room.phase === 'gameover') {
    return { error: 'Спецкарту нельзя использовать сейчас.' };
  }

  const player = room.players.find((p) => p.id === playerId);
  if (!player || player.eliminated || !player.cards) {
    return { error: 'Вы не можете использовать спецкарту.' };
  }

  const special = player.cards.special;
  if (special.used) {
    return { error: 'Вы уже использовали свою спецкарту.' };
  }

  const target = targetPlayerId
    ? room.players.find((p) => p.id === targetPlayerId && !p.eliminated)
    : undefined;

  if (special.needsTarget && (!target || target.id === player.id)) {
    return { error: 'Выберите другого живого игрока в качестве цели.' };
  }

  switch (special.actionType) {
    case 'heal_self': {
      player.cards.health.value = 'Идеально здоров (вылечен спецкартой)';
      addLog(room, `${player.name} использовал(а) «${special.title}» и полностью вылечился(лась)!`);
      break;
    }
    case 'double_vote': {
      player.hasDoubleVoteThisRound = true;
      addLog(room, `${player.name} активировал(а) «${special.title}» на этот раунд!`);
      break;
    }
    case 'immunity': {
      player.hasImmunityThisRound = true;
      addLog(room, `${player.name} активировал(а) «${special.title}» — в этом раунде его нельзя изгнать!`);
      break;
    }
    case 'reroll_profession': {
      const nextProf = PROFESSIONS[Math.floor(Math.random() * PROFESSIONS.length)];
      player.cards.profession.value = nextProf;
      addLog(room, `${player.name} использовал(а) «${special.title}» и получил(а) новую профессию!`);
      break;
    }
    case 'steal_baggage': {
      if (!target || !target.cards) return { error: 'Цель не найдена' };
      const stolen = target.cards.baggage.value;
      player.cards.baggage.value = stolen;
      player.cards.baggage.revealed = true;
      target.cards.baggage.value = 'Ничего (украдено спецкартой)';
      target.cards.baggage.revealed = true;
      addLog(room, `${player.name} украл(а) багаж у ${target.name}: «${stolen}»!`);
      break;
    }
    case 'swap_health': {
      if (!target || !target.cards) return { error: 'Цель не найдена' };
      const myHealth = player.cards.health.value;
      player.cards.health.value = target.cards.health.value;
      target.cards.health.value = myHealth;
      addLog(room, `${player.name} поменялся(лась) здоровьем с ${target.name}!`);
      break;
    }
    case 'reveal_random': {
      if (!target || !target.cards) return { error: 'Цель не найдена' };
      const keys: TraitKey[] = ['profession', 'biology', 'health', 'hobby', 'baggage', 'phobia', 'fact'];
      const hidden = keys.filter((k) => !target.cards![k].revealed);
      if (hidden.length === 0) {
        return { error: 'У выбранного игрока уже открыты все карты.' };
      }
      const chosen = hidden[Math.floor(Math.random() * hidden.length)];
      target.cards[chosen].revealed = true;
      addLog(
        room,
        `${player.name} провёл(а) «Допрос» игрока ${target.name} — открыто «${TRAIT_LABELS[chosen]}»: ${target.cards[chosen].value}`
      );
      break;
    }
    case 'new_bunker_card': {
      const nextHidden = room.bunkerCards.find((c) => !c.revealed);
      if (!nextHidden) {
        return { error: 'Все карты бункера уже открыты.' };
      }
      nextHidden.revealed = true;
      addLog(room, `${player.name} провёл(а) разведку бункера: открыта карта «${nextHidden.title}»!`);
      break;
    }
  }

  special.used = true;
  return { room };
}

export function advancePhase(code: string, playerId: string): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  const player = room.players.find((p) => p.id === playerId);
  if (!player?.isHost) return { error: 'Только хост может переключать фазы' };

  if (room.phase === 'reveal') {
    room.phase = 'discussion';
    room.discussionEndsAt = Date.now() + room.discussionSeconds * 1000;
    addLog(room, `Началось обсуждение (${room.discussionSeconds} сек).`);
  } else if (room.phase === 'discussion') {
    room.phase = 'voting';
    room.discussionEndsAt = null;
    room.votes = {};
    room.revoteCandidates = null;
    addLog(room, `Раунд ${room.round}: началось голосование за изгнание!`);
  } else if (room.phase === 'vote_result') {
    // Start next round or revote
    if (room.lastVoteResult?.isTie && room.revoteCandidates && room.revoteCandidates.length > 1) {
      room.phase = 'voting';
      room.votes = {};
      addLog(room, 'Повторное голосование среди кандидатов с равным числом голосов!');
    } else {
      const aliveCount = room.players.filter((p) => !p.eliminated).length;
      if (aliveCount <= room.bunkerCapacity) {
        room.phase = 'gameover';
        addLog(room, 'Игра окончена! Состав бункера сформирован.');
        void recordGameOutcome(room.players.map((p) => ({ name: p.name, won: !p.eliminated })));
      } else {
        room.round += 1;
        room.phase = 'reveal';
        room.cardsToRevealPerRound = 1;
        room.votes = {};
        room.revoteCandidates = null;
        room.lastVoteResult = null;
        room.players.forEach((p) => {
          p.revealedThisRound = 0;
          p.hasImmunityThisRound = false;
          p.hasDoubleVoteThisRound = false;
        });
        const nextBunker = room.bunkerCards.find((c) => !c.revealed);
        if (nextBunker) {
          nextBunker.revealed = true;
          addLog(room, `Раунд ${room.round}: открыта карта бункера «${nextBunker.title}».`);
        } else {
          addLog(room, `Начался раунд ${room.round}.`);
        }
      }
    }
  } else if (room.phase === 'gameover') {
    // Return to lobby
    room.phase = 'lobby';
    room.round = 0;
    room.catastrophe = null;
    room.bunkerCards = [];
    room.votes = {};
    room.revoteCandidates = null;
    room.lastVoteResult = null;
    room.players.forEach((p) => {
      p.eliminated = false;
      p.cards = null;
      p.revealedThisRound = 0;
      p.hasImmunityThisRound = false;
      p.hasDoubleVoteThisRound = false;
    });
    addLog(room, 'Возврат в лобби для новой партии.');
  }

  return { room };
}

export function castVote(
  code: string,
  voterId: string,
  targetId: string
): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  if (room.phase !== 'voting') return { error: 'Сейчас не этап голосования.' };

  const voter = room.players.find((p) => p.id === voterId && !p.eliminated);
  if (!voter) return { error: 'Вы не можете голосовать.' };

  const target = room.players.find((p) => p.id === targetId && !p.eliminated);
  if (!target) return { error: 'Недопустимая цель голосования.' };
  if (target.id === voter.id) return { error: 'Нельзя голосовать против самого себя.' };
  if (target.hasImmunityThisRound) {
    return { error: `У игрока ${target.name} иммунитет в этом раунде!` };
  }
  if (room.revoteCandidates && !room.revoteCandidates.includes(target.id)) {
    return { error: 'В повторном голосовании можно выбирать только из кандидатов с ничьей.' };
  }

  room.votes[voter.id] = target.id;

  const aliveVoters = room.players.filter((p) => !p.eliminated && p.connected);
  const allVoted = aliveVoters.every((p) => Boolean(room.votes[p.id]));
  if (allVoted) {
    finalizeVoting(room);
  }

  return { room };
}

export function forceFinalizeVoting(code: string, playerId: string): { room?: Room; error?: string } {
  const room = getRoom(code);
  if (!room) return { error: 'Комната не найдена' };
  const player = room.players.find((p) => p.id === playerId);
  if (!player?.isHost) return { error: 'Только хост может завершить голосование досрочно' };
  if (room.phase !== 'voting') return { error: 'Сейчас не этап голосования' };

  finalizeVoting(room);
  return { room };
}

function finalizeVoting(room: Room) {
  const tally: Record<string, number> = {};
  for (const [voterId, targetId] of Object.entries(room.votes)) {
    const voter = room.players.find((p) => p.id === voterId);
    const weight = voter?.hasDoubleVoteThisRound ? 2 : 1;
    tally[targetId] = (tally[targetId] || 0) + weight;
  }

  let maxVotes = 0;
  for (const count of Object.values(tally)) {
    if (count > maxVotes) maxVotes = count;
  }

  const topIds = Object.entries(tally)
    .filter(([, count]) => count === maxVotes && maxVotes > 0)
    .map(([id]) => id);

  if (topIds.length === 1) {
    const eliminated = room.players.find((p) => p.id === topIds[0])!;
    eliminated.eliminated = true;
    room.revoteCandidates = null;
    room.lastVoteResult = {
      eliminatedPlayerId: eliminated.id,
      eliminatedPlayerName: eliminated.name,
      isTie: false,
      tiedPlayerIds: [],
      tally,
    };
    addLog(room, `По итогам голосования изгнан(а): ${eliminated.name} (${maxVotes} гол.).`);

    const aliveCount = room.players.filter((p) => !p.eliminated).length;
    if (aliveCount <= room.bunkerCapacity) {
      room.phase = 'gameover';
      addLog(room, 'Места в бункере распределены! Игра окончена.');
      void recordGameOutcome(room.players.map((p) => ({ name: p.name, won: !p.eliminated })));
    } else {
      room.phase = 'vote_result';
    }
  } else {
    room.revoteCandidates = topIds.length > 1 ? topIds : null;
    room.lastVoteResult = {
      eliminatedPlayerId: null,
      eliminatedPlayerName: null,
      isTie: true,
      tiedPlayerIds: topIds,
      tally,
    };
    room.phase = 'vote_result';
    addLog(room, 'Голосование завершилось ничьей! Потребуется переголосование.');
  }
}

export function serializeRoomForPlayer(room: Room, viewerId: string) {
  const showAll = room.phase === 'gameover';

  return {
    code: room.code,
    phase: room.phase,
    round: room.round,
    bunkerCapacity: room.bunkerCapacity,
    cardsToRevealPerRound: room.cardsToRevealPerRound,
    discussionSeconds: room.discussionSeconds,
    discussionEndsAt: room.discussionEndsAt,
    catastrophe: room.catastrophe,
    bunkerCards: room.bunkerCards.map((c) =>
      c.revealed || showAll
        ? c
        : { id: c.id, title: 'Скрытая карта бункера', description: 'Откроется в следующих раундах', isPositive: true, revealed: false }
    ),
    votesCount: Object.keys(room.votes).length,
    myVote: room.votes[viewerId] ?? null,
    revoteCandidates: room.revoteCandidates,
    lastVoteResult: room.lastVoteResult,
    logs: room.logs.slice(0, 15),
    players: room.players.map((p) => {
      const isSelf = p.id === viewerId;
      let visibleCards: Record<string, { value: string | null; revealed: boolean }> | null = null;
      let visibleSpecial = null;

      if (p.cards) {
        const keys: TraitKey[] = ['profession', 'biology', 'health', 'hobby', 'baggage', 'phobia', 'fact'];
        visibleCards = {};
        for (const k of keys) {
          const c = p.cards[k];
          visibleCards[k] = {
            value: isSelf || c.revealed || showAll ? c.value : null,
            revealed: c.revealed,
          };
        }
        visibleSpecial = isSelf || p.cards.special.used || showAll ? p.cards.special : null;
      }

      return {
        id: p.id,
        name: p.name,
        isHost: p.isHost,
        connected: p.connected,
        eliminated: p.eliminated,
        revealedThisRound: p.revealedThisRound,
        hasImmunityThisRound: p.hasImmunityThisRound,
        hasDoubleVoteThisRound: p.hasDoubleVoteThisRound,
        hasVoted: Boolean(room.votes[p.id]),
        cards: visibleCards,
        special: visibleSpecial,
      };
    }),
  };
}
