import crypto from 'node:crypto';
import { CODE_ALPHABET, CODE_LENGTH } from '../shared/protocol';
import { Room, type RoomDeps } from './room';

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  /** `makeDeps` builds the per-room dependencies; `onExpire` is wired by the manager itself. */
  constructor(private readonly makeDeps: (onExpire: (code: string) => void) => RoomDeps) {}

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  create(): Room {
    const room = new Room(this.newCode(), crypto.randomBytes(24).toString('base64url'), this.makeDeps((c) => this.delete(c)));
    this.rooms.set(room.code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.trim().toUpperCase());
  }

  delete(code: string): void {
    this.rooms.get(code)?.dispose();
    this.rooms.delete(code);
  }

  /** An uploaded background was deleted: rooms showing it fall back to the default theme. */
  dropBackground(id: string): void {
    for (const room of this.rooms.values()) room.dropBackground(id);
  }

  size(): number {
    return this.rooms.size;
  }

  dispose(): void {
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
  }
}
