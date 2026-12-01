import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import kea from "./assets/kea.svg?raw";
import { luminance } from "./colour";
import { accent, DEFAULT_ACCENT, neon } from "./theme";

/** Transparent cutouts let the host background show through the kea. */
export function iconUrl(cutouts: "transparent" | "contrast" = "contrast"): string {
  const colour = accent() ?? DEFAULT_ACCENT;
  const channel = (i: number) => parseInt(colour.slice(i, i + 2), 16);
  const contrast = luminance(channel(1), channel(3), channel(5)) > 0.35 ? "#222" : "white";
  const svg = kea.replace("<svg ", `<svg style="color:${colour};--feather:${cutouts === "transparent" ? "transparent" : contrast}" `);
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

/** Keep the native window and taskbar cutouts transparent for every accent. */
export function followWindowIcon(platform: string): void {
  const contrast = window.matchMedia("(forced-colors: active)");
  const [forcedColors, setForcedColors] = createSignal(contrast.matches);
  contrast.addEventListener("change", e => setForcedColors(e.matches));
  createRoot(() => createEffect(() => {
    const image = new Image();
    image.src = iconUrl("transparent");
    const glow = platform === "windows" && neon() && !forcedColors();
    const colour = accent() ?? DEFAULT_ACCENT;
    // A native picker can stream colour changes as the pointer moves.
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        await image.decode();
        if (!current) return;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 64;
        const context = canvas.getContext("2d")!;
        if (glow) {
          // Leave six pixels around the badge. Only its outer rim emits light,
          // so the feathers, eye and beak still show the taskbar background.
          const halo = context.createRadialGradient(32, 32, 24, 32, 32, 32);
          halo.addColorStop(0, "transparent");
          halo.addColorStop(0.2, colour + "bb");
          halo.addColorStop(1, colour + "00");
          context.fillStyle = halo;
          context.fillRect(0, 0, 64, 64);
          context.drawImage(image, 6, 6, 52, 52);
        } else {
          context.drawImage(image, 0, 0, 64, 64);
        }
        const rgba = context.getImageData(0, 0, 64, 64).data;
        await invoke("set_accent_icon", new Uint8Array(rgba.buffer));
      } catch (error) {
        console.warn("Could not update Familiar's window icon", error);
      }
    }, 120);
    onCleanup(() => { current = false; clearTimeout(timer); });
  }));
}
