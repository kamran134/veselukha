import crypto from 'node:crypto';
import type { Lang } from '../shared/i18n';
import { CODE_ALPHABET, CODE_GROUPS, CODE_LENGTH } from '../shared/protocol';
import { Room, type RoomDeps } from './room';

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  private draining = false;
  private onEmpty: (() => void) | null = null;
  /** Letters a new code may start with: the group of the instance slot, or any letter. */
  private readonly firstLetters: string;

  /** `makeDeps` builds the per-room dependencies; `onExpire` is wired by the manager itself. */
  constructor(
    private readonly makeDeps: (onExpire: (code: string) => void) => RoomDeps,
    slot?: number,
  ) {
    const letters = slot === undefined ? CODE_ALPHABET : CODE_GROUPS[slot];
    if (!letters) throw new Error(`INSTANCE_SLOT must be between 0 and ${CODE_GROUPS.length - 1}`);
    this.firstLetters = letters;
  }

  private newCode(): string {
    for (;;) {
      let code = this.firstLetters[crypto.randomInt(this.firstLetters.length)]!;
      for (let i = 1; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  create(lang?: Lang): Room {
    const room = new Room(this.newCode(), crypto.randomBytes(24).toString('base64url'), this.makeDeps((c) => this.delete(c)), lang);
    this.rooms.set(room.code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.trim().toUpperCase());
  }

  delete(code: string): void {
    const room = this.rooms.get(code);
    if (!room) return;
    room.dispose();
    this.rooms.delete(code);
    this.checkEmpty();
  }

  get isDraining(): boolean {
    return this.draining;
  }

  /** Lets running games finish and closes every other room; `onEmpty` is called once, when none is left. */
  drain(onEmpty: () => void): void {
    if (this.draining) return;
    this.draining = true;
    this.onEmpty = onEmpty;
    for (const room of [...this.rooms.values()]) room.drain();
    this.checkEmpty();
  }

  /** Closes every room now, running games included, telling the clients why. */
  closeAll(): void {
    for (const room of [...this.rooms.values()]) room.close();
  }

  private checkEmpty(): void {
    if (this.rooms.size > 0 || !this.onEmpty) return;
    const done = this.onEmpty;
    this.onEmpty = null;
    done();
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
