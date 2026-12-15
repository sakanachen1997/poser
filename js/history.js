/**
 * 60-step Undo/Redo state history manager for poses, root transforms, and lighting.
 */
export class HistoryManager {
  constructor(maxSteps = 60) {
    this.maxSteps = maxSteps;
    this.stack = [];
    this.index = -1;
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    for (const fn of this.listeners) {
      fn({
        canUndo: this.canUndo(),
        canRedo: this.canRedo(),
        index: this.index,
        length: this.stack.length,
      });
    }
  }

  canUndo() {
    return this.index > 0;
  }

  canRedo() {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  reset(initialSnapshot) {
    this.stack = [structuredClone(initialSnapshot)];
    this.index = 0;
    this._emit();
  }

  push(snapshot) {
    const serialized = JSON.stringify(snapshot);
    if (this.index >= 0 && JSON.stringify(this.stack[this.index]) === serialized) {
      return false;
    }
    if (this.index < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.index + 1);
    }
    this.stack.push(JSON.parse(serialized));
    if (this.stack.length > this.maxSteps) {
      this.stack.shift();
    }
    this.index = this.stack.length - 1;
    this._emit();
    return true;
  }

  undo() {
    if (!this.canUndo()) return null;
    this.index -= 1;
    this._emit();
    return structuredClone(this.stack[this.index]);
  }

  redo() {
    if (!this.canRedo()) return null;
    this.index += 1;
    this._emit();
    return structuredClone(this.stack[this.index]);
  }
}
