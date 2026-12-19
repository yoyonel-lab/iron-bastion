// @ts-check
export const LIFE_STATE = Object.freeze({ FREE: 0, ACTIVE_IN_SCREEN: 1, ACTIVE_OFFSCREEN: 2, DYING: 3 });

export class ArenaPool {
  constructor(capacity, factory, { lazy = false, onHydrate = null } = {}) {
    this.capacity = capacity;
    this._factory = factory;
    this._onHydrate = onHydrate;
    this.hydrated = false;
    this.slots = [];
    this.freeStack = new Int16Array(capacity);
    this.activeIndices = new Int16Array(capacity);
    this.slotToActivePos = new Int16Array(capacity);
    this.activeCount = 0;
    this.freeTop = 0;
    if (!lazy) this.hydrate();
  }

  hydrate() {
    if (this.hydrated) return false;
    this.hydrated = true;
    const cap = this.capacity;
    this.slots = new Array(cap);
    this.freeTop = cap;
    for (let i = 0; i < cap; i++) {
      const slot = this._factory(i);
      slot.poolIdx = i;
      slot.genId = 0;
      slot.lifeState = LIFE_STATE.FREE;
      slot.alive = false;
      this.slots[i] = slot;
      this.freeStack[i] = cap - 1 - i;
      this.slotToActivePos[i] = -1;
    }
    this._onHydrate?.(this.slots);
    return true;
  }

  acquire() {
    if (!this.hydrated) this.hydrate();
    if (this.freeTop === 0) this.releaseSlotIndex(this.activeIndices[0]);
    const idx = this.freeStack[--this.freeTop];
    const pos = this.activeCount++;
    this.activeIndices[pos] = idx;
    this.slotToActivePos[idx] = pos;
    const slot = this.slots[idx];
    slot.genId++;
    slot.lifeState = LIFE_STATE.ACTIVE_OFFSCREEN;
    slot.alive = true;
    return slot;
  }

  releaseSlotIndex(idx) {
    const pos = this.slotToActivePos[idx];
    if (pos < 0) return;
    const lastPos = --this.activeCount;
    if (pos !== lastPos) {
      const moved = this.activeIndices[lastPos];
      this.activeIndices[pos] = moved;
      this.slotToActivePos[moved] = pos;
    }
    this.slotToActivePos[idx] = -1;
    this.freeStack[this.freeTop++] = idx;
    const slot = this.slots[idx];
    slot.lifeState = LIFE_STATE.FREE;
    slot.alive = false;
    if (slot.mesh) slot.mesh.visible = false;
    if (slot.group) slot.group.visible = false;
  }

  releaseAll() {
    while (this.activeCount > 0) this.releaseSlotIndex(this.activeIndices[this.activeCount - 1]);
  }

  resetDeterministic() {
    if (!this.hydrated) return;
    this.activeCount = 0;
    this.freeTop = this.capacity;
    for (let i = 0; i < this.capacity; i++) {
      const slot = this.slots[i];
      slot.genId = 0;
      slot.lifeState = LIFE_STATE.FREE;
      slot.alive = false;
      if (slot.mesh) slot.mesh.visible = false;
      if (slot.group) slot.group.visible = false;
      this.freeStack[i] = this.capacity - 1 - i;
      this.slotToActivePos[i] = -1;
    }
  }
}
