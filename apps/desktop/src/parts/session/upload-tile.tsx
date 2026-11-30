import { useEffect, useRef, useState } from "react";
import type { Upload } from "../../stores/agents/mentions.ts";
import { RemoveChip } from "./composer-ui.tsx";
import { drawReveal, revealColors, TILE_HEIGHT, TILE_WIDTH } from "./upload-reveal.ts";

const stillImages = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/// A picture being uploaded, revealed as its bytes arrive. It redraws when the
/// upload's progress is pushed, never on a clock; under Reduce Motion it shows the
/// whole picture and only the percentage moves.
export function UploadTile({ upload, remove }: { upload: Upload; remove(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const p = upload.size ? Math.min(1, upload.done / upload.size) : 0;

  useEffect(() => {
    if (typeof createImageBitmap !== "function") return;
    let made: ImageBitmap | null = null, stale = false;
    createImageBitmap(upload.file).then(image => { if (stale) image.close(); else setBitmap(made = image); }, () => {});

    return () => { stale = true; made?.close(); };
  }, [upload.file]);

  useEffect(() => {
    const el = canvas.current, ctx = el?.getContext("2d");
    if (el && ctx && bitmap) drawReveal(ctx, bitmap, stillImages() ? 1 : p, revealColors(el));
  }, [bitmap, p]);

  return <span className="uptile" role="progressbar" aria-label={`Uploading ${upload.name}`} aria-valuenow={Math.round(p * 100)}>
    <canvas ref={canvas} width={TILE_WIDTH} height={TILE_HEIGHT} />
    <span className="meta"><span className="nm">{upload.name}</span><small>{upload.done ? `${Math.round(p * 100)}%` : "uploading"}</small></span>
    <RemoveChip name={upload.name} data="data-agupload" index={0} remove={remove} />
  </span>;
}
