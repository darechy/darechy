export type DemoStatus = 'submitted' | 'review' | 'ready' | 'booked' | 'cancelled';
export type DemoRequest = {
  id: string;
  kind: 'application' | 'appointment';
  topic: string;
  serviceId?: string;
  slot?: string;
  created: string;
  updated: string;
  status: DemoStatus;
};

export interface PortalGateway {
  list(): Promise<DemoRequest[]>;
  create(input: Pick<DemoRequest, 'kind' | 'topic' | 'serviceId' | 'slot'>): Promise<void>;
  changeStatus(id: string, status: DemoStatus): Promise<void>;
}

export function demoPortal(account: string): PortalGateway {
  const key = `darechy:demo-portal:v1:${account}`;
  const read = (): DemoRequest[] => JSON.parse(localStorage.getItem(key) ?? '[]');
  const write = (items: DemoRequest[]) => localStorage.setItem(key, JSON.stringify(items));
  return {
    async list() { return read(); },
    async create(input) {
      const items = read();
      if (input.kind === 'appointment' && items.some(item =>
        item.kind === 'appointment' && item.topic === input.topic && item.slot === input.slot && item.status === 'booked'
      )) throw new Error('Это время уже занято вашей записью.');
      const now = new Date().toISOString();
      write([{ ...input, id: crypto.randomUUID(), created: now, updated: now, status: input.kind === 'appointment' ? 'booked' : 'submitted' }, ...items]);
    },
    async changeStatus(id, status) {
      write(read().map(item => item.id === id ? { ...item, status, updated: new Date().toISOString() } : item));
    },
  };
}
