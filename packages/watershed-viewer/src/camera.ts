export const TILE_SIZE = 26;
export const MIN_ZOOM = 0.58;
export const MAX_ZOOM = 2.85;

export class Camera {
  // Current smoothed world center (in world px) and zoom
  x: number;
  y: number;
  zoom: number;

  // Target world center & zoom for smooth exponential damping
  targetX: number;
  targetY: number;
  targetZoom: number;

  readonly worldW: number;
  readonly worldH: number;

  constructor(gridW: number, gridH: number) {
    this.worldW = gridW * TILE_SIZE;
    this.worldH = gridH * TILE_SIZE;
    this.x = this.worldW * 0.5;
    this.y = this.worldH * 0.56;
    this.zoom = 1.0;
    this.targetX = this.x;
    this.targetY = this.y;
    this.targetZoom = this.zoom;
  }

  fitValley(viewW: number, viewH: number, immediate = false): void {
    const padX = 72;
    const padY = 126;
    const fitZoom = Math.min(
      (Math.max(320, viewW - padX)) / this.worldW,
      (Math.max(320, viewH - padY)) / this.worldH,
    );
    this.targetZoom = clamp(fitZoom, MIN_ZOOM, 1.35);
    this.targetX = this.worldW * 0.5;
    this.targetY = this.worldH * 0.5;
    if (immediate) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
    }
  }

  focusTile(tx: number, ty: number, desiredZoom?: number, immediate = false): void {
    this.targetX = (tx + 0.5) * TILE_SIZE;
    this.targetY = (ty + 0.5) * TILE_SIZE;
    if (desiredZoom !== undefined) {
      this.targetZoom = clamp(desiredZoom, MIN_ZOOM, MAX_ZOOM);
    }
    this.clampTargets();
    if (immediate) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
    }
  }

  zoomAtScreenPoint(
    screenX: number,
    screenY: number,
    viewW: number,
    viewH: number,
    factor: number,
  ): void {
    const before = this.screenToWorld(screenX, screenY, viewW, viewH, true);
    const nextZoom = clamp(this.targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.targetZoom = nextZoom;
    // Keep world point under cursor stable
    this.targetX = before.x - (screenX - viewW * 0.5) / nextZoom;
    this.targetY = before.y - (screenY - viewH * 0.5) / nextZoom;
    this.clampTargets();
  }

  panByScreenDelta(dx: number, dy: number): void {
    this.targetX -= dx / this.zoom;
    this.targetY -= dy / this.zoom;
    this.clampTargets();
  }

  clampTargets(): void {
    const marginX = this.worldW * 0.22;
    const marginY = this.worldH * 0.22;
    this.targetX = clamp(this.targetX, -marginX, this.worldW + marginX);
    this.targetY = clamp(this.targetY, -marginY, this.worldH + marginY);
  }

  update(dtSeconds: number): boolean {
    const k = 1 - Math.exp(-Math.min(0.1, dtSeconds) * 14);
    const dx = this.targetX - this.x;
    const dy = this.targetY - this.y;
    const dz = this.targetZoom - this.zoom;
    const moving = Math.abs(dx) > 0.08 || Math.abs(dy) > 0.08 || Math.abs(dz) > 0.0005;
    if (moving) {
      this.x += dx * k;
      this.y += dy * k;
      this.zoom += dz * k;
    } else {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
    }
    return moving;
  }

  worldToScreen(wx: number, wy: number, viewW: number, viewH: number): { x: number; y: number } {
    return {
      x: (wx - this.x) * this.zoom + viewW * 0.5,
      y: (wy - this.y) * this.zoom + viewH * 0.5,
    };
  }

  screenToWorld(
    sx: number,
    sy: number,
    viewW: number,
    viewH: number,
    useTarget = false,
  ): { x: number; y: number } {
    const cx = useTarget ? this.targetX : this.x;
    const cy = useTarget ? this.targetY : this.y;
    const z = useTarget ? this.targetZoom : this.zoom;
    return {
      x: (sx - viewW * 0.5) / z + cx,
      y: (sy - viewH * 0.5) / z + cy,
    };
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
