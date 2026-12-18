// Uniform grid hash keyed by owner so a chunk's items load and retire together.
export class SpatialHash<T> {
  private cells = new Map<string, Set<T>>();
  private owners = new Map<string, { cell: string; item: T }[]>();
  constructor(readonly size = 32) {}
  insert(owner: string, item: T, minx: number, minz: number, maxx: number, maxz: number) {
    const s = this.size;
    let list = this.owners.get(owner);
    if (!list) this.owners.set(owner, (list = []));
    for (let i = Math.floor(minx / s); i <= Math.floor(maxx / s); i++)
      for (let j = Math.floor(minz / s); j <= Math.floor(maxz / s); j++) {
        const k = i + ',' + j;
        let c = this.cells.get(k);
        if (!c) this.cells.set(k, (c = new Set()));
        c.add(item); list.push({ cell: k, item });
      }
  }
  removeOwner(owner: string) {
    for (const { cell, item } of this.owners.get(owner) ?? []) {
      const c = this.cells.get(cell);
      if (c) { c.delete(item); if (!c.size) this.cells.delete(cell); }
    }
    this.owners.delete(owner);
  }
  query(minx: number, minz: number, maxx: number, maxz: number, out: Set<T> = new Set()) {
    const s = this.size;
    for (let i = Math.floor(minx / s); i <= Math.floor(maxx / s); i++)
      for (let j = Math.floor(minz / s); j <= Math.floor(maxz / s); j++) {
        const c = this.cells.get(i + ',' + j);
        if (c) for (const it of c) out.add(it);
      }
    return out;
  }
  get ownerCount() { return this.owners.size; }
  get itemCount() { let n = 0; for (const c of this.cells.values()) n += c.size; return n; }
}
