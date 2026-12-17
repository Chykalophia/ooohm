import { randomUUID } from "node:crypto";

export interface IdGenerator {
  next(): string;
}

export function createUuidIdGenerator(): IdGenerator {
  return { next: randomUUID };
}

export function createSequenceIdGenerator(ids: readonly string[]): IdGenerator {
  let index = 0;
  return {
    next() {
      const id = ids[index++];
      if (id === undefined) throw new RangeError("ID sequence exhausted");
      return id;
    },
  };
}
