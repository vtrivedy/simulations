export const MIN_ZOOM = 0.65;
export const MAX_ZOOM = 3.2;

export class Camera {
  // Current smoothed world center (in basin units: 1000x650) and zoom (screen px per world unit)
  x: number;
  y: number;
  zoom: number;

  targetX: number;
  targetY: number;
  targetZoom: number;

  readonly worldW: number;
  readonly worldH: number;

  constructor(worldW = 1000, worldH = 650) {
    this.worldW = worldW;
    this.worldH = worldH;
    this.x = worldW * 0.5;
    this.y = worldH * 0.5;
    this.zoom = 1.2;
    this.targetX = this.x;
    this.targetY = this.y;
    this.targetZoom = this.zoom;
  }

  fitBasin(viewW: number, viewH: number, immediate = false): void {
    // Generous breathing room below top slim HUD pill and above bottom slim scrub bar
    const padX = 76;
    const padY = 128;
    const fitZoom = Math.min(
      Math.max(320, viewW - padX) / this.worldW,
      Math.max(260, viewH - padY) / this.worldH,
    );
    this.targetZoom = clamp(fitZoom, MIN_ZOOM, 1.8);
    this.targetX = this.worldW * 0.5;
    this.targetY = this.worldH * 0.505;
    if (immediate) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
    }
  }

  focusPoint(wx: number, wy: number, desiredZoom?: number, immediate = false): void {
    this.targetX = wx;
    this.targetY = wy;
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
    const marginX = this.worldW * 0.28;
    const marginY = this.worldH * 0.28;
    this.targetX = clamp(this.targetX, -marginX, this.worldW + marginX);
    this.targetY = clamp(this.targetY, -marginY, this.worldH + marginY);
  }

  update(dtSeconds: number): boolean {
    const k = 1 - Math.exp(-Math.min(0.1, dtSeconds) * 14);
    const dx = this.targetX - this.x;
    const dy = this.targetY - this.y;
    const dz = this.targetZoom - this.zoom;
    const moving = Math.abs(dx) > 0.06 || Math.abs(dy) > 0.06 || Math.abs(dz) > 0.0005;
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
