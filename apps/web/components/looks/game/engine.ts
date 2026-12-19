import type { GameEvent, Progress } from "./progress";
import {
  type BigTreeSprite,
  BULB_COLORS,
  type BuildingSprite,
  C,
  canvas,
  drawStar,
  type Facing,
  facingRow,
  makeBigTree,
  makeBuilding,
  makeElf,
  makeFox,
  makeGuide,
  makeLamp,
  makeMailbox,
  makeNoticeBoard,
  makePlayerSheet,
  makePresent,
  makeReindeer,
  makeRock,
  makeSignpost,
  makeSnowman,
  makeTerminal,
  makeTree,
  px,
  renderGround,
  type Sprite,
} from "./sprites";
import {
  collides,
  feetBox,
  type Interactable,
  MAP_H,
  MAP_W,
  nearestInteractable,
  type Prop,
  T,
  TILE,
  tileAt,
  type World,
} from "./world";

export interface EngineHooks {
  onPrompt: (item: Interactable | null) => void;
  onInteract: (item: Interactable) => void;
  emit: (event: GameEvent) => void;
  sound: (name: "throw" | "hit" | "step" | "poof") => void;
  getProgress: () => Progress;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
  gravity: number;
}

interface Snowball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

interface Flake {
  x: number;
  y: number;
  speed: number;
  size: number;
  phase: number;
}

const WORLD_W = MAP_W * TILE;
const WORLD_H = MAP_H * TILE;
const WALK_SPEED = 78;
const ICE_ACCEL = 160;
const ICE_FRICTION = 0.6;

interface Sprites {
  ground: Sprite;
  player: Sprite;
  trees: Sprite[];
  smallTrees: Sprite[];
  bigTree: BigTreeSprite;
  buildings: Map<string, BuildingSprite>;
  lamp: Sprite;
  snowman: Sprite[];
  snowmanHatless: Sprite[];
  guide: Sprite;
  presents: Sprite[];
  presentsOpen: Sprite[];
  signpost: Sprite;
  noticeBoard: Sprite;
  terminal: Sprite;
  mailbox: Sprite;
  rocks: Sprite[];
  reindeer: Sprite[];
  elf: Sprite[];
  fox: Sprite[];
}

function buildSprites(world: World): Sprites {
  const buildings = new Map<string, BuildingSprite>();
  for (const b of world.buildings) buildings.set(b.kind, makeBuilding(b));
  return {
    ground: renderGround(world),
    player: makePlayerSheet(),
    trees: [0, 1, 2, 3].map((v) => makeTree(v)),
    smallTrees: [0, 1, 2, 3].map((v) => makeTree(v, true)),
    bigTree: makeBigTree(),
    buildings,
    lamp: makeLamp(),
    snowman: [0, 1, 2].map((v) => makeSnowman(v, false)),
    snowmanHatless: [0, 1, 2].map((v) => makeSnowman(v, true)),
    guide: makeGuide(),
    presents: [0, 1, 2, 3, 4].map((v) => makePresent(v, false)),
    presentsOpen: [0, 1, 2, 3, 4].map((v) => makePresent(v, true)),
    signpost: makeSignpost(),
    noticeBoard: makeNoticeBoard(),
    terminal: makeTerminal(),
    mailbox: makeMailbox(),
    rocks: [0, 1, 2].map((v) => makeRock(v)),
    reindeer: [0, 1].map((f) => makeReindeer(f)),
    elf: [0, 1].map((f) => makeElf(f)),
    fox: [0, 1].map((b) => makeFox(b)),
  };
}

type Drawable = { y: number; draw: () => void };

export class Engine {
  private ctx: CanvasRenderingContext2D;
  private sprites: Sprites;
  private light: HTMLCanvasElement;
  private lightCtx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private time = 0;
  private running = false;
  private paused = true;
  private viewW = 320;
  private viewH = 180;
  private scale = 3;
  private camX = 0;
  private camY = 0;

  private x: number;
  private y: number;
  private vx = 0;
  private vy = 0;
  private facing: Facing = "down";
  private walkClock = 0;
  private moving = false;
  private travelled = 0;
  private stepDistance = 0;
  private iceTime = 0;
  private onIce = false;

  private keys = new Set<string>();
  touch = { x: 0, y: 0 };
  private snowballs: Snowball[] = [];
  private particles: Particle[] = [];
  private footprints: Array<{
    x: number;
    y: number;
    age: number;
    left: boolean;
  }> = [];
  private flakes: Flake[] = [];
  private hatless = new Set<string>();
  private prompt: Interactable | null = null;
  private smokeClock = 0;
  private reducedMotion: boolean;
  private emitted = new Set<string>();
  private frameDt = 1 / 60;

  constructor(
    private canvasEl: HTMLCanvasElement,
    private world: World,
    private hooks: EngineHooks,
  ) {
    const ctx = canvasEl.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    this.ctx = ctx;
    this.sprites = buildSprites(world);
    [this.light, this.lightCtx] = canvas(320, 180);
    this.x = world.spawn.x;
    this.y = world.spawn.y;
    this.reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    this.resize();
    this.camX = this.targetCamX();
    this.camY = this.targetCamY();
  }

  resize() {
    const rect = this.canvasEl.getBoundingClientRect();
    const cssW = Math.max(1, rect.width);
    const cssH = Math.max(1, rect.height);
    this.scale = Math.max(
      2,
      Math.min(5, Math.round(Math.min(cssW / 460, cssH / 290))),
    );
    this.viewW = Math.ceil(cssW / this.scale);
    this.viewH = Math.ceil(cssH / this.scale);
    this.canvasEl.width = this.viewW;
    this.canvasEl.height = this.viewH;
    this.ctx.imageSmoothingEnabled = false;
    this.light.width = this.viewW;
    this.light.height = this.viewH;
    const count = this.reducedMotion
      ? 40
      : Math.round((this.viewW * this.viewH) / 420);
    this.flakes = Array.from({ length: count }, () => ({
      x: Math.random() * this.viewW,
      y: Math.random() * this.viewH,
      speed: 8 + Math.random() * 22,
      size: Math.random() < 0.18 ? 2 : 1,
      phase: Math.random() * Math.PI * 2,
    }));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      const dt = Math.max(0, Math.min(0.05, (now - this.last) / 1000));
      this.last = now;
      this.update(dt);
      this.render();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.keys.clear();
      this.touch = { x: 0, y: 0 };
    }
  }

  keyDown(code: string) {
    this.keys.add(code);
  }

  keyUp(code: string) {
    this.keys.delete(code);
  }

  clearKeys() {
    this.keys.clear();
  }

  /** World position of the player, for the minimap. */
  get position() {
    return { x: this.x, y: this.y };
  }

  interact() {
    if (this.paused) return;
    const item = this.currentTarget();
    if (item) this.hooks.onInteract(item);
  }

  throwSnowball() {
    if (this.paused || this.snowballs.length >= 3) return;
    const dir = {
      down: [0, 1],
      up: [0, -1],
      left: [-1, 0],
      right: [1, 0],
    }[this.facing];
    this.snowballs.push({
      x: this.x + dir[0] * 6,
      y: this.y - 8 + dir[1] * 4,
      vx: dir[0] * 190 + this.vx * 0.3,
      vy: dir[1] * 190 + this.vy * 0.3,
      life: 0.7,
    });
    this.hooks.sound("throw");
  }

  private currentTarget(): Interactable | null {
    return nearestInteractable(this.world, this.x, this.y - 4);
  }

  private targetCamX() {
    return Math.max(0, Math.min(WORLD_W - this.viewW, this.x - this.viewW / 2));
  }

  private targetCamY() {
    return Math.max(
      0,
      Math.min(WORLD_H - this.viewH, this.y - 10 - this.viewH / 2),
    );
  }

  private input() {
    let ix = this.touch.x;
    let iy = this.touch.y;
    if (this.keys.has("ArrowLeft") || this.keys.has("KeyA")) ix -= 1;
    if (this.keys.has("ArrowRight") || this.keys.has("KeyD")) ix += 1;
    if (this.keys.has("ArrowUp") || this.keys.has("KeyW")) iy -= 1;
    if (this.keys.has("ArrowDown") || this.keys.has("KeyS")) iy += 1;
    const len = Math.hypot(ix, iy);
    if (len > 1) {
      ix /= len;
      iy /= len;
    }
    return { ix, iy };
  }

  private tryMove(dx: number, dy: number) {
    if (dx !== 0) {
      if (!collides(this.world, feetBox(this.x + dx, this.y))) this.x += dx;
      else this.vx = 0;
    }
    if (dy !== 0) {
      if (!collides(this.world, feetBox(this.x, this.y + dy))) this.y += dy;
      else this.vy = 0;
    }
  }

  private once(key: string, event: GameEvent) {
    if (this.emitted.has(key)) return;
    this.emitted.add(key);
    this.hooks.emit(event);
  }

  private update(dt: number) {
    this.time += dt;
    this.frameDt = dt;
    const { ix, iy } = this.paused ? { ix: 0, iy: 0 } : this.input();
    const tile = tileAt(
      this.world,
      Math.floor(this.x / TILE),
      Math.floor(this.y / TILE),
    );
    const wasOnIce = this.onIce;
    this.onIce = tile === T.ice;
    if (this.onIce && !wasOnIce)
      this.once("lake", { kind: "place", place: "lake" });

    if (this.onIce) {
      this.vx += ix * ICE_ACCEL * dt;
      this.vy += iy * ICE_ACCEL * dt;
      const damp = ICE_FRICTION ** dt;
      this.vx *= damp;
      this.vy *= damp;
      const speed = Math.hypot(this.vx, this.vy);
      const max = WALK_SPEED * 1.6;
      if (speed > max) {
        this.vx = (this.vx / speed) * max;
        this.vy = (this.vy / speed) * max;
      }
      if (speed > 40) {
        this.iceTime += dt;
        if (this.iceTime > 2.5)
          this.once("skated", { kind: "flag", flag: "skated" });
        if (Math.random() < dt * 20) {
          this.spawn(this.x, this.y, -this.vx * 0.1, -6, C.iceLight, 0.4, 1, 0);
        }
      }
    } else {
      this.vx = ix * WALK_SPEED;
      this.vy = iy * WALK_SPEED;
    }

    const beforeX = this.x;
    const beforeY = this.y;
    this.tryMove(this.vx * dt, this.vy * dt);
    const moved = Math.hypot(this.x - beforeX, this.y - beforeY);
    this.moving = ix !== 0 || iy !== 0 || (this.onIce && moved > 0.3);
    if (ix !== 0 || iy !== 0) {
      if (Math.abs(ix) > Math.abs(iy)) this.facing = ix > 0 ? "right" : "left";
      else this.facing = iy > 0 ? "down" : "up";
    }
    if (moved > 0) {
      this.travelled += moved;
      if (this.travelled > 40)
        this.once("moved", { kind: "flag", flag: "moved" });
      this.walkClock += moved;
      this.stepDistance += moved;
      if (this.stepDistance > 7 && !this.onIce) {
        this.stepDistance = 0;
        const left = this.footprints.length % 2 === 0;
        this.footprints.push({
          x: this.x + (left ? -2 : 1),
          y: this.y - 1,
          age: 0,
          left,
        });
        if (this.footprints.length > 220) this.footprints.shift();
        this.hooks.sound("step");
      }
    }
    for (const fp of this.footprints) fp.age += dt;
    while (this.footprints.length && this.footprints[0].age > 9)
      this.footprints.shift();

    this.updateSnowballs(dt);
    this.updateParticles(dt);
    this.emitAmbient(dt);

    const target = this.paused ? null : this.currentTarget();
    if (target?.id !== this.prompt?.id) {
      this.prompt = target;
      this.hooks.onPrompt(target);
    }

    const k = 1 - 0.0001 ** dt;
    this.camX += (this.targetCamX() - this.camX) * k;
    this.camY += (this.targetCamY() - this.camY) * k;
  }

  private updateSnowballs(dt: number) {
    for (const ball of this.snowballs) {
      ball.life -= dt;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;
      for (const prop of this.world.props) {
        if (prop.kind !== "snowman" || this.hatless.has(prop.id)) continue;
        if (Math.hypot(prop.x - ball.x, prop.y - 14 - ball.y) < 9) {
          this.hatless.add(prop.id);
          ball.life = 0;
          this.burst(ball.x, ball.y, C.snow, 14);
          for (let i = 0; i < 6; i += 1)
            this.spawn(
              prop.x,
              prop.y - 26,
              (Math.random() - 0.5) * 60,
              -60 - Math.random() * 40,
              C.ink,
              0.8,
              2,
              160,
            );
          this.hooks.sound("hit");
          this.hooks.emit({ kind: "flag", flag: "snowball-hit" });
          window.setTimeout(() => this.hatless.delete(prop.id), 8000);
        }
      }
      if (
        ball.life > 0 &&
        collides(this.world, { x: ball.x - 1, y: ball.y + 6, w: 2, h: 2 })
      ) {
        ball.life = 0;
        this.burst(ball.x, ball.y, C.snow, 8);
        this.hooks.sound("poof");
      }
      if (ball.life <= 0 && ball.life > -1) {
        this.burst(ball.x, ball.y, C.snow, 5);
        ball.life = -2;
      }
    }
    this.snowballs = this.snowballs.filter((ball) => ball.life > 0);
  }

  private spawn(
    x: number,
    y: number,
    vx: number,
    vy: number,
    color: string,
    life: number,
    size: number,
    gravity: number,
  ) {
    if (this.particles.length > 400) return;
    this.particles.push({
      x,
      y,
      vx,
      vy,
      life,
      max: life,
      color,
      size,
      gravity,
    });
  }

  private burst(x: number, y: number, color: string, n: number) {
    for (let i = 0; i < n; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const s = 20 + Math.random() * 50;
      this.spawn(
        x,
        y,
        Math.cos(a) * s,
        Math.sin(a) * s - 20,
        color,
        0.5 + Math.random() * 0.3,
        Math.random() < 0.3 ? 2 : 1,
        120,
      );
    }
  }

  /** Sparkle and confetti for an unwrapped present or a lit tree. */
  celebrate(x: number, y: number) {
    for (let i = 0; i < 40; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const s = 30 + Math.random() * 70;
      this.spawn(
        x,
        y,
        Math.cos(a) * s,
        Math.sin(a) * s - 50,
        BULB_COLORS[i % BULB_COLORS.length],
        1 + Math.random() * 0.6,
        Math.random() < 0.4 ? 2 : 1,
        90,
      );
    }
  }

  celebrateAt(id: string) {
    const item = this.world.interactables.find((entry) => entry.id === id);
    if (item) this.celebrate(item.x, item.y - 10);
  }

  private updateParticles(dt: number) {
    for (const p of this.particles) {
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  private emitAmbient(dt: number) {
    this.smokeClock += dt;
    if (this.smokeClock < 0.18) return;
    this.smokeClock = 0;
    for (const b of this.world.buildings) {
      const sprite = this.sprites.buildings.get(b.kind);
      if (!sprite?.chimney) continue;
      const bx = b.tx * TILE + sprite.ox;
      const by = (b.ty + b.th) * TILE - sprite.sprite.height;
      this.spawn(
        bx + sprite.chimney.x + 2 + Math.random() * 4,
        by + sprite.chimney.y,
        4 + Math.random() * 4,
        -10 - Math.random() * 6,
        "#cfc8c0",
        2.6,
        2,
        -1,
      );
    }
    const fire = this.world.props.find((p) => p.kind === "campfire");
    if (fire) {
      this.spawn(
        fire.x + (Math.random() - 0.5) * 6,
        fire.y - 8,
        (Math.random() - 0.5) * 8,
        -20 - Math.random() * 14,
        Math.random() < 0.5 ? "#ffb347" : "#ff7a3a",
        0.7,
        1,
        -10,
      );
    }
    const fox = this.world.props.find((p) => p.kind === "fox");
    if (fox && Math.random() < 0.12) {
      this.spawn(fox.x + 6, fox.y - 12, 4, -8, "#dfe9f5", 1.8, 1, 0);
    }
  }

  /* ------------------------------------------------------------ render */

  private render() {
    const g = this.ctx;
    const camX = Math.round(this.camX);
    const camY = Math.round(this.camY);
    const vw = this.viewW;
    const vh = this.viewH;
    g.fillStyle = C.forestFloor;
    g.fillRect(0, 0, vw, vh);
    g.drawImage(this.sprites.ground, camX, camY, vw, vh, 0, 0, vw, vh);

    g.save();
    g.translate(-camX, -camY);

    for (const fp of this.footprints) {
      g.globalAlpha = Math.max(0, 1 - fp.age / 9) * 0.7;
      px(g, fp.x, fp.y, 2, 1, C.snowDeep);
    }
    g.globalAlpha = 1;

    const progress = this.hooks.getProgress();
    const drawables: Drawable[] = [];
    const inView = (x: number, y: number, margin = 64) =>
      x > camX - margin &&
      x < camX + vw + margin &&
      y > camY - margin &&
      y < camY + vh + margin * 2;

    for (const b of this.world.buildings) {
      const sprite = this.sprites.buildings.get(b.kind);
      if (!sprite) continue;
      const bx = b.tx * TILE + sprite.ox;
      const bottom = (b.ty + b.th) * TILE;
      const by = bottom - sprite.sprite.height;
      if (
        bx > camX + vw ||
        bx + sprite.sprite.width < camX ||
        by > camY + vh ||
        bottom < camY
      )
        continue;
      drawables.push({
        y: bottom,
        draw: () => this.drawBuilding(sprite, bx, by),
      });
    }

    for (const prop of this.world.props) {
      if (!inView(prop.x, prop.y)) continue;
      drawables.push({ y: prop.y, draw: () => this.drawProp(prop, progress) });
    }

    drawables.push({ y: this.y, draw: () => this.drawPlayer() });

    for (const ball of this.snowballs) {
      drawables.push({
        y: ball.y + 8,
        draw: () => {
          px(g, ball.x - 1, ball.y + 7, 3, 1, "#00000033");
          px(g, ball.x - 1, ball.y - 1, 3, 3, C.sparkle);
          px(g, ball.x, ball.y + 1, 2, 1, C.snowShade);
        },
      });
    }

    drawables.sort((a, b) => a.y - b.y);
    for (const d of drawables) d.draw();

    for (const p of this.particles) {
      if (!inView(p.x, p.y, 8)) continue;
      g.globalAlpha = Math.min(1, (p.life / p.max) * 1.5);
      px(g, p.x, p.y, p.size, p.size, p.color);
    }
    g.globalAlpha = 1;
    g.restore();

    this.renderLighting(camX, camY, progress);
    this.renderSnow(camX, camY);

    if (this.prompt && !this.paused) {
      const bounce = Math.round(Math.sin(this.time * 6) * 1.5);
      const mx = Math.round(this.prompt.x - camX);
      const my = Math.round(this.prompt.y - camY - 34 + bounce);
      px(g, mx - 3, my - 1, 7, 11, C.ink);
      px(g, mx - 2, my, 5, 9, C.gold);
      px(g, mx - 1, my + 1, 3, 4, C.ink);
      px(g, mx - 1, my + 6, 3, 2, C.ink);
    }
  }

  private drawBuilding(sprite: BuildingSprite, bx: number, by: number) {
    const g = this.ctx;
    px(
      g,
      bx + 4,
      by + sprite.sprite.height - 3,
      sprite.sprite.width - 8,
      4,
      "#9fb0c866",
    );
    g.drawImage(sprite.sprite, bx, by);
    const phase = Math.floor(this.time * 2);
    sprite.bulbs.forEach((bulb, i) => {
      const on = (i + phase) % 3 !== 0;
      const color = BULB_COLORS[(bulb.color + phase) % BULB_COLORS.length];
      px(g, bx + bulb.x, by + bulb.y, 2, 2, on ? color : "#3a3040");
    });
    for (const w of sprite.windows) {
      if (Math.sin(this.time * 1.3 + w.x) > 0.96)
        px(g, bx + w.x + 1, by + w.y + 1, w.w - 2, 2, C.windowHot);
    }
    if (sprite.clock) {
      const now = new Date(
        new Date().toLocaleString("en-US", { timeZone: "Europe/Copenhagen" }),
      );
      const hour = ((now.getHours() % 12) + now.getMinutes() / 60) / 12;
      const minute = now.getMinutes() / 60;
      const cx = bx + sprite.clock.x;
      const cy = by + sprite.clock.y;
      for (const [frac, len, color] of [
        [hour, sprite.clock.r * 0.5, C.ink],
        [minute, sprite.clock.r * 0.8, C.red],
      ] as const) {
        const ang = frac * Math.PI * 2 - Math.PI / 2;
        for (let s = 0; s <= len; s += 1)
          px(
            g,
            cx + Math.round(Math.cos(ang) * s),
            cy + Math.round(Math.sin(ang) * s),
            1,
            1,
            color,
          );
      }
      px(g, cx, cy, 1, 1, C.gold);
    }
  }

  private drawProp(prop: Prop, progress: Progress) {
    const g = this.ctx;
    const s = this.sprites;
    const blit = (sprite: Sprite, dy = 0) =>
      g.drawImage(
        sprite,
        Math.round(prop.x - sprite.width / 2),
        Math.round(prop.y - sprite.height + dy),
      );
    const shadow = (w: number) =>
      px(g, prop.x - w / 2, prop.y - 2, w, 3, "#9fb0c855");
    switch (prop.kind) {
      case "tree":
        shadow(14);
        blit(s.trees[prop.variant % 4]);
        return;
      case "pine-small":
        shadow(10);
        blit(s.smallTrees[prop.variant % 4]);
        return;
      case "rock":
      case "bush":
        blit(
          prop.kind === "bush" ? s.rocks[1] : s.rocks[(prop.variant % 2) * 2],
        );
        return;
      case "lamp":
        blit(s.lamp);
        return;
      case "snowman":
        shadow(14);
        blit(
          (this.hatless.has(prop.id) ? s.snowmanHatless : s.snowman)[
            prop.variant % 3
          ],
        );
        return;
      case "guide":
        shadow(16);
        blit(s.guide, Math.sin(this.time * 2) > 0.7 ? -1 : 0);
        return;
      case "present": {
        const projectId = prop.id.slice("present:".length);
        const opened = progress.presents.includes(projectId);
        shadow(12);
        if (opened) {
          blit(s.presentsOpen[prop.variant % 5]);
          return;
        }
        const hop = Math.floor(this.time * 3 + prop.variant) % 6 === 0 ? -1 : 0;
        blit(s.presents[prop.variant % 5], hop);
        if (Math.sin(this.time * 3 + prop.variant * 1.7) > 0.85) {
          px(g, prop.x + 5, prop.y - 16, 1, 3, C.sparkle);
          px(g, prop.x + 4, prop.y - 15, 3, 1, C.sparkle);
        }
        return;
      }
      case "signpost": {
        const id = prop.id.slice("sign:".length);
        blit(s.signpost);
        if (progress.signposts.includes(id)) {
          px(g, prop.x + 4, prop.y - 24, 1, 8, C.ink);
          px(g, prop.x + 5, prop.y - 24, 4, 3, C.gold);
        }
        return;
      }
      case "notice-board":
        blit(s.noticeBoard);
        return;
      case "terminal": {
        blit(s.terminal);
        const tx = Math.round(prop.x - 9);
        const ty = Math.round(prop.y - 24);
        px(g, tx + 5, ty + 8, 3, 1, "#5be38a");
        px(g, tx + 5, ty + 10, 6, 1, "#5be38a");
        if (Math.floor(this.time * 2) % 2)
          px(g, tx + 5, ty + 12, 2, 2, "#5be38a");
        return;
      }
      case "mailbox":
        blit(s.mailbox);
        return;
      case "reindeer":
        shadow(18);
        blit(s.reindeer[Math.floor(this.time * 1.5) % 2]);
        if (Math.floor(this.time * 2) % 2)
          px(g, prop.x + 11, prop.y - 15, 2, 2, C.red);
        return;
      case "elf":
        shadow(8);
        blit(
          s.elf[Math.floor(this.time * 3) % 2],
          Math.floor(this.time * 3) % 2 ? -1 : 0,
        );
        return;
      case "fox":
        blit(s.fox[Math.floor(this.time * 0.8) % 2]);
        return;
      case "campfire": {
        px(g, prop.x - 7, prop.y - 3, 14, 3, C.trunkDark);
        px(g, prop.x - 6, prop.y - 5, 12, 2, C.trunk);
        for (let i = 0; i < 5; i += 1) {
          const h = 4 + Math.round((Math.sin(this.time * 9 + i * 1.9) + 1) * 3);
          const fx = prop.x - 5 + i * 2;
          px(g, fx, prop.y - 5 - h, 2, h, i % 2 ? "#ff7a3a" : "#ffb347");
          px(
            g,
            fx,
            prop.y - 5 - Math.floor(h / 2),
            2,
            Math.floor(h / 2),
            "#fff1b8",
          );
        }
        return;
      }
      case "big-tree": {
        const tree = s.bigTree;
        const ox = Math.round(prop.x - tree.sprite.width / 2);
        const oy = Math.round(prop.y - tree.sprite.height);
        px(g, ox + 8, prop.y - 3, tree.sprite.width - 16, 4, "#9fb0c866");
        g.drawImage(tree.sprite, ox, oy);
        const earned = progress.achievements.length;
        const lit = Math.ceil(
          (tree.ornaments.length * Math.max(earned, 2)) / 14,
        );
        tree.ornaments.forEach((o, i) => {
          const on = i < lit && Math.sin(this.time * 3 + i * 1.3) > -0.6;
          px(
            g,
            ox + o.x,
            oy + o.y,
            2,
            2,
            on ? BULB_COLORS[o.color] : "#4a3f52",
          );
        });
        drawStar(
          g,
          ox + tree.star.x,
          oy + tree.star.y,
          progress.achievements.includes("merry-christmas"),
          this.time,
        );
        return;
      }
      case "fence":
        return;
    }
  }

  private drawPlayer() {
    const g = this.ctx;
    const row = facingRow[this.facing];
    const frame =
      this.moving && !this.onIce ? 1 + (Math.floor(this.walkClock / 6) % 2) : 0;
    const bob = frame === 0 ? 0 : Math.floor(this.walkClock / 6) % 2 ? -1 : 0;
    px(g, this.x - 5, this.y - 2, 10, 3, "#7f90ab66");
    g.drawImage(
      this.sprites.player,
      frame * 12,
      row * 16,
      12,
      16,
      Math.round(this.x - 6),
      Math.round(this.y - 16 + bob),
      12,
      16,
    );
  }

  private renderLighting(camX: number, camY: number, progress: Progress) {
    const l = this.lightCtx;
    const vw = this.viewW;
    const vh = this.viewH;
    l.globalCompositeOperation = "source-over";
    l.clearRect(0, 0, vw, vh);
    l.fillStyle = "rgba(14, 20, 52, 0.58)";
    l.fillRect(0, 0, vw, vh);
    l.globalCompositeOperation = "destination-out";
    const hole = (x: number, y: number, r: number, strength = 1) => {
      if (x + r < 0 || y + r < 0 || x - r > vw || y - r > vh) return;
      for (const [f, a] of [
        [1, 0.3],
        [0.7, 0.35],
        [0.42, 0.45],
      ] as const) {
        l.fillStyle = `rgba(0,0,0,${a * strength})`;
        l.beginPath();
        l.arc(Math.round(x), Math.round(y), Math.round(r * f), 0, Math.PI * 2);
        l.fill();
      }
    };
    for (const light of this.world.lights) {
      const flicker = light.flicker
        ? 1 + Math.sin(this.time * 13) * 0.06 + Math.sin(this.time * 7.3) * 0.05
        : 1;
      hole(light.x - camX, light.y - camY, light.radius * flicker);
    }
    for (const b of this.world.buildings) {
      const sprite = this.sprites.buildings.get(b.kind);
      if (!sprite) continue;
      const bx = b.tx * TILE + sprite.ox - camX;
      const by = (b.ty + b.th) * TILE - sprite.sprite.height - camY;
      for (const w of sprite.windows)
        hole(bx + w.x + w.w / 2, by + w.y + w.h / 2 + 6, 26, 0.8);
    }
    hole(this.x - camX, this.y - 8 - camY, 44, 0.9);
    const merry = progress.achievements.includes("merry-christmas");
    if (merry) hole(WORLD_W / 2 - camX, 22 * TILE - camY - 60, 160, 0.6);

    l.globalCompositeOperation = "source-over";
    this.ctx.drawImage(this.light, 0, 0);

    const g = this.ctx;
    g.globalCompositeOperation = "lighter";
    for (const light of this.world.lights) {
      if (!light.warm) continue;
      const x = light.x - camX;
      const y = light.y - camY;
      if (x < -60 || y < -60 || x > vw + 60 || y > vh + 60) continue;
      g.fillStyle = "rgba(255, 170, 70, 0.07)";
      g.beginPath();
      g.arc(
        Math.round(x),
        Math.round(y),
        Math.round(light.radius * 0.55),
        0,
        Math.PI * 2,
      );
      g.fill();
    }
    g.globalCompositeOperation = "source-over";
  }

  private lastCam = { x: 0, y: 0 };

  private renderSnow(camX: number, camY: number) {
    const g = this.ctx;
    const dx = camX - this.lastCam.x;
    const dy = camY - this.lastCam.y;
    this.lastCam = { x: camX, y: camY };
    const vw = this.viewW;
    const vh = this.viewH;
    const wind = Math.sin(this.time * 0.3) * 8;
    const dt = this.frameDt;
    for (const f of this.flakes) {
      f.y += f.speed * dt - dy * (f.size === 2 ? 1.2 : 0.8);
      f.x +=
        (wind + Math.sin(this.time * 1.5 + f.phase) * 6) * dt -
        dx * (f.size === 2 ? 1.2 : 0.8);
      if (f.y > vh) f.y -= vh;
      if (f.y < 0) f.y += vh;
      if (f.x > vw) f.x -= vw;
      if (f.x < 0) f.x += vw;
      px(g, f.x, f.y, f.size, f.size, f.size === 2 ? C.sparkle : "#dfe7f2");
    }
  }

  /** Renders the static minimap image once: ground and buildings, scaled to 1px per tile. */
  renderMinimap(target: HTMLCanvasElement) {
    target.width = MAP_W;
    target.height = MAP_H;
    const g = target.getContext("2d");
    if (!g) return;
    for (let ty = 0; ty < MAP_H; ty += 1) {
      for (let tx = 0; tx < MAP_W; tx += 1) {
        const kind = tileAt(this.world, tx, ty);
        g.fillStyle =
          kind === T.forest
            ? "#1d4a33"
            : kind === T.path
              ? "#cdbfae"
              : kind === T.plaza
                ? "#8b8ea0"
                : kind === T.ice
                  ? "#9fd2e6"
                  : "#e6edf5";
        g.fillRect(tx, ty, 1, 1);
      }
    }
    for (const b of this.world.buildings) {
      g.fillStyle =
        b.kind === "library"
          ? "#41557e"
          : b.kind === "post-office"
            ? "#a3473b"
            : "#7b4e2c";
      g.fillRect(b.tx, b.ty, b.tw, b.th);
    }
    g.fillStyle = "#23613f";
    g.fillRect(31, 20, 2, 3);
  }
}
