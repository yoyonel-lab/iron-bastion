// @ts-check
/**
 * Intrusive slot lifecycle states managed by {@link ArenaPool} and gameplay systems.
 * @readonly
 * @enum {number}
 */
export const LIFE_STATE = Object.freeze({ FREE: 0, ACTIVE_IN_SCREEN: 1, ACTIVE_OFFSCREEN: 2, DYING: 3 });

/**
 * Fixed-capacity intrusive object pool with O(1) acquire/release and zero post-hydration allocations.
 * Uses `Int16Array` index tables, so `capacity` must not exceed 32767.
 * @template {{ poolIdx?: number, genId?: number, lifeState?: number, alive?: boolean, mesh?: { visible: boolean, matrixWorldAutoUpdate?: boolean } | null, group?: { visible: boolean, matrixWorldAutoUpdate?: boolean } | null }} TSlot
 */
export class ArenaPool {
  /**
   * @param {number} capacity Maximum number of pre-allocated slots (<= 32767).
   * @param {(index: number) => TSlot} factory Factory invoked once per slot during hydration.
   * @param {{ lazy?: boolean, onHydrate?: ((slots: TSlot[]) => void) | null }} [options]
   */
  constructor(capacity, factory, { lazy = false, onHydrate = null } = {}) {
    this.capacity = capacity;
    this._factory = factory;
    this._onHydrate = onHydrate;
    this.hydrated = false;
    /** @type {TSlot[]} */
    this.slots = [];
    this.freeStack = new Int16Array(capacity);
    this.activeIndices = new Int16Array(capacity);
    this.slotToActivePos = new Int16Array(capacity);
    this.activeCount = 0;
    this.freeTop = 0;
    if (!lazy) this.hydrate();
  }

  /**
   * Allocates all `capacity` slots once and initializes the free-list stack.
   * @returns {boolean} `true` if hydration ran, `false` if already hydrated.
   */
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

  /**
   * Acquires a free slot (hydrating lazily if needed), increments `genId`, and sets `LIFE_STATE.ACTIVE_OFFSCREEN`.
   * When exhausted, evicts `activeIndices[0]` (oldest unless reordered by swap-remove).
   * @returns {TSlot}
   */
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
    if (slot.mesh) slot.mesh.matrixWorldAutoUpdate = true;
    if (slot.group) slot.group.matrixWorldAutoUpdate = true;
    return slot;
  }

  /**
   * Releases an active slot by `poolIdx` in O(1) via swap-with-last and hides its `mesh`/`group`.
   * No-op if the slot is already free.
   * @param {number} idx Slot `poolIdx` in `[0, capacity - 1]`.
   * @returns {void}
   */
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
    if (slot.mesh) {
      slot.mesh.visible = false;
      slot.mesh.matrixWorldAutoUpdate = false;
    }
    if (slot.group) {
      slot.group.visible = false;
      slot.group.matrixWorldAutoUpdate = false;
    }
  }

  /**
   * Releases every currently active slot back to the free stack.
   * @returns {void}
   */
  releaseAll() {
    while (this.activeCount > 0) this.releaseSlotIndex(this.activeIndices[this.activeCount - 1]);
  }

  /**
   * Restores all slots to their initial free-list order and resets `genId` to `0` for deterministic replay/reset.
   * @returns {void}
   */
  resetDeterministic() {
    if (!this.hydrated) return;
    this.activeCount = 0;
    this.freeTop = this.capacity;
    for (let i = 0; i < this.capacity; i++) {
      const slot = this.slots[i];
      slot.genId = 0;
      slot.lifeState = LIFE_STATE.FREE;
      slot.alive = false;
      if (slot.mesh) {
        slot.mesh.visible = false;
        slot.mesh.matrixWorldAutoUpdate = false;
      }
      if (slot.group) {
        slot.group.visible = false;
        slot.group.matrixWorldAutoUpdate = false;
      }
      this.freeStack[i] = this.capacity - 1 - i;
      this.slotToActivePos[i] = -1;
    }
  }
}
