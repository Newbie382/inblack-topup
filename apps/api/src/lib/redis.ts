import Redis from 'ioredis';
import { Queue } from 'bullmq';

const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';

export const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
export const redisSub = new Redis(redisUrl, { maxRetriesPerRequest: null });

export const fulfillmentQueue = new Queue('fulfillment', {
  connection: { url: redisUrl },
  defaultJobOptions: {
    attempts: 6,
    backoff: { type: 'custom' },
    removeOnComplete: 1000,
    removeOnFail: false, // เก็บไว้ตรวจสอบใน DLQ
  },
});

type EventListener = (payload: string) => void;
const listeners = new Map<string, Set<EventListener>>();

redisSub.on('message', (channel, message) => {
  const subs = listeners.get(channel);
  if (!subs) return;
  for (const fn of subs) {
    fn(message);
  }
});

export async function subscribeOrderEvents(orderId: string, fn: EventListener): Promise<() => Promise<void>> {
  const channel = `order_events:${orderId}`;
  let subs = listeners.get(channel);
  if (!subs) {
    subs = new Set();
    listeners.set(channel, subs);
    await redisSub.subscribe(channel);
  }
  subs.add(fn);

  return async () => {
    const current = listeners.get(channel);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) {
      listeners.delete(channel);
      await redisSub.unsubscribe(channel);
    }
  };
}

export async function publishOrderEvent(orderId: string, event: Record<string, unknown>): Promise<void> {
  await redis.publish(`order_events:${orderId}`, JSON.stringify(event));
}