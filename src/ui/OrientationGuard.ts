/**
 * Landscape Orientation Guard & Fullscreen Helper for Mobile/Tablet Devices.
 * Gently encourages rotating to Landscape for the full 3D panorama, while offering
 * a "Tetap Lanjutkan" option if the user prefers.
 */
export class OrientationGuard {
  private el: HTMLElement;
  private dismissed = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'orientation-guard hidden';
    this.el.innerHTML = `
      <div class="rotate-phone-icon">📱</div>
      <h2 style="margin:0;font-family:var(--font-display);font-size:22px">Putar ke Mode Landscape</h2>
      <p style="margin:0;max-width:320px;color:var(--text-muted);font-size:13px">
        Horizon Pulse dirancang untuk layar horizontal (Landscape) agar panorama 3D dan 4 lajur note terasa luas & responsif.
      </p>
      <div style="display:flex;gap:10px;margin-top:6px">
        <button id="og-fullscreen" class="btn-primary btn-compact">Layar Penuh Landscape</button>
        <button id="og-dismiss" class="btn-glass btn-compact">Tetap Lanjutkan</button>
      </div>
    `;
    parent.appendChild(this.el);

    this.el.querySelector('#og-fullscreen')?.addEventListener('click', () => {
      void requestLandscapeFullscreen();
      this.dismissed = true;
      this.update();
    });
    this.el.querySelector('#og-dismiss')?.addEventListener('click', () => {
      this.dismissed = true;
      this.update();
    });

    window.addEventListener('resize', this.update);
    window.addEventListener('orientationchange', this.update);
    this.update();
  }

  private update = (): void => {
    const isPortraitPhone = window.innerHeight > window.innerWidth && window.innerWidth < 760;
    this.el.classList.toggle('hidden', this.dismissed || !isPortraitPhone);
  };
}

export async function requestLandscapeFullscreen(): Promise<void> {
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    }
    const orient = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    if (orient && typeof orient.lock === 'function') {
      await orient.lock('landscape').catch(() => undefined);
    }
  } catch {
    // Ignore on browsers that restrict fullscreen/orientation lock
  }
}
