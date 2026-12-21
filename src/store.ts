import { Room } from './types.js';

const REST_URL = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL_SECONDS = 60 * 60 * 24; // 24 hours

export const isPersistenceEnabled = Boolean(REST_URL && REST_TOKEN);

function keyFor(code: string): string {
  return `bunker:room:${code.toUpperCase()}`;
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
    // After a server sleep/restart, mark everyone disconnected until they rejoin
    room.players.forEach((p) => {
      p.connected = false;
      p.socketId = '';
    });
    return room;
  } catch {
    return null;
  }
}
