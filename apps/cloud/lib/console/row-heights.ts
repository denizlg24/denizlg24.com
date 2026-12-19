/**
 * Row heights for a virtual list whose rows can wrap: every row starts at an
 * estimate and is corrected once measured. Offsets are prefix sums kept in a
 * Fenwick tree, so a measurement, an offset lookup and a scroll-position
 * lookup are all O(log n) at tens of thousands of rows.
 */
export class RowHeights {
  #sizes: number[] = [];
  #tree: Float64Array = new Float64Array(1);

  constructor(readonly estimate: number) {}

  get count(): number {
    return this.#sizes.length;
  }

  #prefix(count: number): number {
    let sum = 0;
    for (let index = count; index > 0; index -= index & -index) {
      sum += this.#tree[index] ?? 0;
    }
    return sum;
  }

  #rebuild(capacity: number): void {
    const tree = new Float64Array(capacity + 1);
    for (let index = 1; index <= this.#sizes.length; index += 1) {
      tree[index] = (tree[index] ?? 0) + (this.#sizes[index - 1] ?? 0);
      const parent = index + (index & -index);
      if (parent <= capacity)
        tree[parent] = (tree[parent] ?? 0) + (tree[index] ?? 0);
    }
    this.#tree = tree;
  }

  /** Grows or shrinks to `count` rows; new rows take the estimate. */
  resize(count: number): void {
    if (count < this.#sizes.length) {
      this.#sizes.length = count;
      this.#rebuild(Math.max(1, this.#tree.length - 1));
      return;
    }
    const capacity = this.#tree.length - 1;
    if (count > capacity) {
      while (this.#sizes.length < count) this.#sizes.push(this.estimate);
      this.#rebuild(Math.max(count, capacity * 2));
      return;
    }
    while (this.#sizes.length < count) {
      this.#sizes.push(this.estimate);
      const index = this.#sizes.length;
      const low = index - (index & -index);
      this.#tree[index] =
        this.estimate + this.#prefix(index - 1) - this.#prefix(low);
    }
  }

  /** Drops every measurement; rows go back to the estimate. */
  reset(count: number): void {
    this.#sizes = [];
    this.#tree = new Float64Array(1);
    this.resize(count);
  }

  get(row: number): number {
    return this.#sizes[row] ?? this.estimate;
  }

  /** Records a measured height; returns whether it changed anything. */
  set(row: number, height: number): boolean {
    const current = this.#sizes[row];
    if (current === undefined || current === height) return false;
    this.#sizes[row] = height;
    const delta = height - current;
    for (
      let index = row + 1;
      index < this.#tree.length;
      index += index & -index
    ) {
      this.#tree[index] = (this.#tree[index] ?? 0) + delta;
    }
    return true;
  }

  /** Top of `row`: the summed height of every row before it. */
  offsetOf(row: number): number {
    return this.#prefix(Math.max(0, Math.min(row, this.#sizes.length)));
  }

  get total(): number {
    return this.#prefix(this.#sizes.length);
  }

  /** The row covering pixel `y`; clamped to the first and last row. */
  indexAt(y: number): number {
    const count = this.#sizes.length;
    if (count === 0) return 0;
    if (y <= 0) return 0;
    let position = 0;
    let remaining = y;
    let step = 1;
    while (step * 2 < this.#tree.length) step *= 2;
    for (; step > 0; step = Math.floor(step / 2)) {
      const next = position + step;
      if (
        next <= count &&
        next < this.#tree.length &&
        (this.#tree[next] ?? 0) <= remaining
      ) {
        position = next;
        remaining -= this.#tree[next] ?? 0;
      }
    }
    return Math.min(position, count - 1);
  }
}
