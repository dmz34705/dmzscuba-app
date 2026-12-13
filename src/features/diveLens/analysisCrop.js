import { cropFrameRatio, cropLayout } from '../divePhotoShare/photoOverlayOptions';

// Lens only exposes framing (no rotation/flip). Convert the preview back to
// decoded source pixels so the crop happens before the AI image is resized.
export function lensCropRect(crop, size) {
  const width = 1000;
  const height = width * cropFrameRatio(crop, size);
  const layout = cropLayout(crop, size, width, height);
  const scale = layout.imageWidth / size.width;
  const cropWidth = Math.max(1, Math.min(size.width, Math.round(width / scale)));
  const cropHeight = Math.max(1, Math.min(size.height, Math.round(height / scale)));
  return {
    originX: Math.max(0, Math.min(size.width - cropWidth, Math.round(-(layout.left + layout.offsetX) / scale))),
    originY: Math.max(0, Math.min(size.height - cropHeight, Math.round(-(layout.top + layout.offsetY) / scale))),
    width: cropWidth,
    height: cropHeight,
  };
}
