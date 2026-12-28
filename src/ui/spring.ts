/** 臨界減衰のばね。途中で目標が変わっても、いまの速さのまま向きを変える */
export class Spring {
  value: number;
  target: number;
  #velocity = 0;
  readonly #speed: number;

  constructor(value: number, speed = 15) {
    this.value = value;
    this.target = value;
    this.#speed = speed;
  }

  jump(value: number): void {
    this.value = value;
    this.target = value;
    this.#velocity = 0;
  }

  /** 進めて、まだ動いているかを返す */
  step(seconds: number, precision = 0.0005): boolean {
    const distance = this.value - this.target;
    if (Math.abs(distance) < precision && Math.abs(this.#velocity) < precision * 10) {
      this.jump(this.target);
      return false;
    }
    const push = this.#velocity + this.#speed * distance;
    const fade = Math.exp(-this.#speed * seconds);
    this.value = this.target + (distance + push * seconds) * fade;
    this.#velocity = (push - this.#speed * (distance + push * seconds)) * fade;
    return true;
  }
}
