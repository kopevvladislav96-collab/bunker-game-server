import { Room } from './types.js';

const REST_URL = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL_SECONDS = 60 * 60 * 24; // 24 hours
const STATS_HASH_KEY = 'bunker:stats';

export const isPersistenceEnabled = Boolean(REST_URL && REST_TOKEN);

export interface PlayerStats {
  name: string;
  games: number;
  wins: number;
  losses: number;
  lastPlayedAt: number;
}

const memoryStats = new Map<string, PlayerStats>();

function keyFor(code: string): string {
  return `bunker:room:${code.toUpperCase()}`;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

async function redisCommand(command: (string | number)[]): Promise<unknown> {
  if (!REST_URL || !REST_TOKEN) return null;
  try {
    const res = await fetch(REST_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REST_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: unknown };
    return data.result ?? null;
  } catch {
    return null;
  }
}

export function saveRoomToStore(room: Room): void {
  if (!isPersistenceEnabled) return;
  const serialized = JSON.stringify(room);
  void redisCommand(['SET', keyFor(room.code), serialized, 'EX', TTL_SECONDS]);
}

export async function loadRoomFromStore(code: string): Promise<Room | null> {
  if (!isPersistenceEnabled) return null;
  const raw = await redisCommand(['GET', keyFor(code)]);
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const room = JSON.parse(raw) as Room;
    room.players.forEach((p) => {
      p.connected = false;
      p.socketId = '';
    });
    return room;
  } catch {
    return null;
  }
}

export async function getPlayerStats(name: string): Promise<PlayerStats> {
  const key = normalizeName(name);
  const empty: PlayerStats = { name: name.trim(), games: 0, wins: 0, losses: 0, lastPlayedAt: 0 };
  if (!key) return empty;

  if (isPersistenceEnabled) {
    const raw = await redisCommand(['HGET', STATS_HASH_KEY, key]);
    if (typeof raw === 'string' && raw) {
      try {
        return JSON.parse(raw) as PlayerStats;
      } catch {
        return empty;
      }
    }
    return empty;
  }

  return memoryStats.get(key) ?? empty;
}

export async function recordGameOutcome(
  players: { name: string; won: boolean }[]
): Promise<void> {
  for (const p of players) {
    const key = normalizeName(p.name);
    if (!key) continue;
    const current = await getPlayerStats(p.name);
    const updated: PlayerStats = {
      name: p.name.trim(),
      games: current.games + 1,
      wins: current.wins + (p.won ? 1 : 0),
      losses: current.losses + (p.won ? 0 : 1),
      lastPlayedAt: Date.now(),
    };
    memoryStats.set(key, updated);
    if (isPersistenceEnabled) {
      await redisCommand(['HSET', STATS_HASH_KEY, key, JSON.stringify(updated)]);
    }
  }
}

export async function getLeaderboard(limit = 20): Promise<PlayerStats[]> {
  let all: PlayerStats[] = [];

  if (isPersistenceEnabled) {
    const raw = await redisCommand(['HVALS', STATS_HASH_KEY]);
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          try {
            all.push(JSON.parse(item) as PlayerStats);
          } catch {
            // ignore malformed
          }
        }
      }
    }
  } else {
    all = Array.from(memoryStats.values());
  }

  return all
    .filter((s) => s.games > 0)
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      const rateA = a.wins / a.games;
      const rateB = b.wins / b.games;
      if (rateB !== rateA) return rateB - rateA;
      return b.games - a.games;
    })
    .slice(0, limit);
}
