// Cinematic home hero backdrop: full-bleed artwork that crossfades to the
// focused title, an ambient glow sampled from the poster's dominant color,
// and a contrast-guaranteed scrim so hero text stays readable over any art.
//
// Color extraction draws the loaded image to a 32x32 canvas once per
// artwork change (never per frame) and hands the pixels to the pure
// dominantColorFromPixels in services/cinematicSkin. Tainted canvases
// (remote art without CORS) simply yield no color — the scrim falls back
// to its safe default.
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import {
  dominantColorFromPixels,
  glowCss,
  heroScrimGradient,
  type RgbColor,
} from "../../services/cinematicSkin";

interface Layer {
  src: string;
  key: number;
}

export default function CinematicBackdrop({
  imageSrc,
  onColor,
}: Readonly<{
  imageSrc?: string;
  onColor?: (color: RgbColor | null) => void;
}>): JSX.Element {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [activeKey, setActiveKey] = useState(0);
  const [color, setColor] = useState<RgbColor | null>(null);
  const keyRef = useRef(0);
  const colorCallbackRef = useRef(onColor);
  colorCallbackRef.current = onColor;

  // Crossfade: keep the outgoing layer mounted under the incoming one;
  // the CSS transition on opacity does the blend, then the old layer is
  // dropped after the transition window.
  useEffect(() => {
    if (!imageSrc) {
      setLayers([]);
      setActiveKey(0);
      setColor(null);
      colorCallbackRef.current?.(null);
      return;
    }
    keyRef.current += 1;
    const layer = { src: imageSrc, key: keyRef.current };
    setLayers((current) => [...current.slice(-1), layer]);
    // Activate the new layer only after the browser has painted it in
    // its inactive (opacity 0) state — activating in the same frame as
    // the mount leaves nothing for the opacity transition to animate,
    // and the artwork pops in instead of crossfading.
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setActiveKey(layer.key));
    });
    const timer = window.setTimeout(() => {
      setLayers((current) => current.filter((entry) => entry.key === layer.key));
    }, 950);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [imageSrc]);

  // Dominant color from the actual artwork pixels.
  useEffect(() => {
    if (!imageSrc) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 32, 32);
        const pixels = ctx.getImageData(0, 0, 32, 32).data;
        const dominant = dominantColorFromPixels(pixels, 1);
        if (!cancelled) {
          setColor(dominant);
          colorCallbackRef.current?.(dominant);
        }
      } catch {
        // Tainted canvas (remote art without CORS): no color, safe scrim.
        if (!cancelled) {
          setColor(null);
          colorCallbackRef.current?.(null);
        }
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setColor(null);
        colorCallbackRef.current?.(null);
      }
    };
    img.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [imageSrc]);

  return (
    <div className="cv-cine-backdrop" aria-hidden="true">
      {layers.map((layer) => (
        <div
          key={layer.key}
          className={`cv-cine-layer ${layer.key === activeKey ? "is-active" : ""}`}
          style={{ backgroundImage: `url(${layer.src})` }}
        />
      ))}
      <div
        className="cv-cine-glow"
        style={color ? { background: `radial-gradient(circle at 78% 20%, ${glowCss(color)}, transparent 62%)` } : undefined}
      />
      <div className="cv-cine-scrim" style={{ background: heroScrimGradient(color) }} />
    </div>
  );
}
